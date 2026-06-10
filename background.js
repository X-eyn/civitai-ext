'use strict';

// ─── Dynamic toolbar icon via OffscreenCanvas ─────────────────────────────────
// Renders the CivitAI-style hexagon icon at runtime — no PNG files required.
function drawHexIcon(ctx, s) {
  const cx = s / 2, cy = s / 2, hr = s * 0.46;
  ctx.clearRect(0, 0, s, s);

  // Pointy-top hexagon clip (vertices at top + bottom)
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 3) * i - Math.PI / 6;
    i === 0 ? ctx.moveTo(cx + hr * Math.cos(a), cy + hr * Math.sin(a))
             : ctx.lineTo(cx + hr * Math.cos(a), cy + hr * Math.sin(a));
  }
  ctx.closePath();

  // Radial gradient: bright blue centre → mid blue → dark navy edge
  const g = ctx.createRadialGradient(cx, cy * 0.85, 0, cx, cy, hr);
  g.addColorStop(0,   '#5B9AFF');
  g.addColorStop(0.4, '#1D4ED8');
  g.addColorStop(1,   '#0C0D3A');
  ctx.fillStyle = g;
  ctx.fill();
  ctx.save();
  ctx.clip(); // constrain the C to inside the hex

  // White "C" — drawn as a filled arc ring with a right-side gap
  const aCx = cx + s * 0.04, aCy = cy;
  const rOut = hr * 0.57, rIn = rOut * 0.57;
  const gap  = 0.68; // radians (~39°) — gap opens to the right
  ctx.beginPath();
  ctx.arc(aCx, aCy, rOut,  gap,              Math.PI * 2 - gap, false); // outer clockwise
  ctx.arc(aCx, aCy, rIn,   Math.PI * 2 - gap, gap,             true);  // inner counter-clockwise
  ctx.closePath();
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();
}

async function setDynamicIcon() {
  try {
    const imageData = {};
    for (const sz of [16, 32, 48, 128]) {
      const osc = new OffscreenCanvas(sz, sz);
      const ctx = osc.getContext('2d');
      drawHexIcon(ctx, sz);
      imageData[sz] = ctx.getImageData(0, 0, sz, sz);
    }
    await chrome.action.setIcon({ imageData });
  } catch (e) {
    console.warn('[BG] setIcon failed:', e.message);
  }
}

// Set icon immediately on install and every time browser starts
chrome.runtime.onInstalled.addListener(setDynamicIcon);
chrome.runtime.onStartup.addListener(setDynamicIcon);

// ─── extractPageData — runs INSIDE the civitai.red tab via executeScript ──────
// Must be fully self-contained (no closure over background variables).
async function extractPageData() {
  function T(ms, p) {
    return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`Timeout ${ms / 1000}s`)), ms))]);
  }

  // Reconstruct A1111-style "Copy All" generation info from image meta object
  function formatGenInfo(meta) {
    if (!meta || typeof meta !== 'object') return '';
    const lines = [];

    // 1. Positive prompt
    if (meta.prompt) lines.push(meta.prompt);

    // 2. Negative prompt
    const neg = meta.negativePrompt || meta['Negative prompt'] || meta.negative_prompt || '';
    if (neg) lines.push('Negative prompt: ' + neg);

    // 3. Parameter key:value pairs
    const skip = new Set([
      'prompt', 'negativePrompt', 'Negative prompt', 'negative_prompt',
      'resources', 'extra', 'hashes', 'civitaiResources', 'comfy', 'external',
    ]);
    // Map camelCase API keys → display labels used by A1111
    const lm = {
      steps: 'Steps', cfgScale: 'CFG scale', sampler: 'Sampler',
      scheduler: 'Schedule type', seed: 'Seed', clipSkip: 'Clip skip',
      denoisingStrength: 'Denoising strength',
    };
    // Priority order for parameters line
    const prio = ['steps', 'cfgScale', 'sampler', 'scheduler', 'seed'];
    const seen = new Set(skip);
    const params = [];

    for (const k of prio) {
      if (k in meta && meta[k] != null) {
        params.push(`${lm[k]}: ${meta[k]}`);
        seen.add(k);
      }
    }
    // All remaining scalar fields
    for (const [k, v] of Object.entries(meta)) {
      if (seen.has(k) || v == null || v === '' || typeof v === 'object') continue;
      params.push(`${lm[k] || k}: ${v}`);
    }
    if (params.length) lines.push(params.join(', '));

    return lines.join('\n');
  }

  try {
    return await T(30000, (async () => {
      const url = window.location.href;
      const mM = url.match(/civitai\.red\/models\/(\d+)/);
      const vM = url.match(/[?&]modelVersionId=(\d+)/);
      if (!mM) return { error: 'Not a civitai.red model page' };

      const modelId = mM[1];
      let versionId = vM ? vM[1] : null;

      if (!versionId) {
        const r = await T(12000, fetch(`/api/v1/models/${modelId}`));
        if (!r.ok) throw new Error(`Model API ${r.status}`);
        const md = await r.json();
        versionId = md.modelVersions?.[0]?.id;
      }
      if (!versionId) throw new Error('No version found');

      const r = await T(15000, fetch(`/api/v1/model-versions/${versionId}`));
      if (!r.ok) throw new Error(`Version API ${r.status}`);
      const d = await r.json();

      const mf = d.files?.find(f => f.type === 'Model' || f.type === 'Pruned Model') || d.files?.[0];

      // Up to 6 images, no NSFW filter
      const imgs = [];
      for (const entry of (d.images || []).slice(0, 6)) {
        try {
          const tu = entry.url.replace(/\/original=true\//, '/width=300/');
          const resp = await T(8000, fetch(tu));
          if (!resp.ok) continue;
          const blob = await resp.blob();
          const bmp = await T(6000, createImageBitmap(blob));
          const MAX = 260, sc = Math.min(1, MAX / Math.max(bmp.width, bmp.height));
          const cv = document.createElement('canvas');
          cv.width = Math.round(bmp.width * sc);
          cv.height = Math.round(bmp.height * sc);
          cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
          imgs.push({
            b64: cv.toDataURL('image/jpeg', 0.82).split(',')[1],
            ext: 'jpeg',
            genInfo: formatGenInfo(entry.meta),
          });
        } catch (_) { /* skip failed image */ }
      }

      return {
        pageUrl: url,
        modelName: d.model?.name || document.title.split(' - ')[0].trim() || 'Unknown',
        downloadFile: mf?.name || '',
        triggerWords: (d.trainedWords || []).join(', '),
        imgs,
      };
    })());
  } catch (e) {
    return { error: e.message };
  }
}

// ─── Storage helper ───────────────────────────────────────────────────────────
async function setTabState(tabId, state) {
  await chrome.storage.local.set({ [`ts_${tabId}`]: state });
}

// ─── Main extraction routine (runs in background, survives popup close) ───────
async function doExtract(tabId) {
  await setTabState(tabId, { s: 'extracting', msg: 'Fetching data & images…', t: Date.now() });
  try {
    const results = await chrome.scripting.executeScript({ target: { tabId }, func: extractPageData });
    const data = results?.[0]?.result;

    if (!data || data.error) {
      await setTabState(tabId, { s: 'error', msg: data?.error || 'Script returned nothing' });
      return;
    }

    const { store } = await chrome.storage.local.get({ store: { rows: [] } });
    if (store.rows.length === 0) {
      store.rows.push({ cells: ['Page URL', 'Model Name', 'Download Filename', 'Trigger Words'], imgs: [] });
    }

    const isDup = store.rows.slice(1).some(r => r.cells[0] === data.pageUrl);
    if (!isDup) {
      store.rows.push({
        cells: [data.pageUrl, data.modelName, data.downloadFile, data.triggerWords],
        imgs: data.imgs || [],
      });
      await chrome.storage.local.set({ store });
    }

    await setTabState(tabId, {
      s: 'done',
      isDup,
      modelName: data.modelName,
      imgCount: (data.imgs || []).length,
      pageUrl: data.pageUrl,
    });
  } catch (e) {
    await setTabState(tabId, { s: 'error', msg: e.message });
  }
}

// ─── Message listener ─────────────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.action === 'extract') {
    doExtract(msg.tabId).catch(e => console.error('[BG] Extract failed:', e));
    sendResponse({ ack: true });
  }
  return true; // keep channel open for async
});
