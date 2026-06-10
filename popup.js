'use strict';

// ─── CRC32 ────────────────────────────────────────────────────────────────────
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) { let c = i; for (let j = 0; j < 8; j++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); t[i] = c; }
  return t;
})();
function crc32(buf) { let c = 0xFFFFFFFF; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }

// ─── ZIP ──────────────────────────────────────────────────────────────────────
function createZIP(files) {
  const enc = new TextEncoder(); const locs = [], cens = []; let off = 0;
  for (const { name, data } of files) {
    const nb = enc.encode(name), db = typeof data === 'string' ? enc.encode(data) : data, crc = crc32(db);
    const lh = new Uint8Array(30 + nb.length), lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034B50, true); lv.setUint16(4, 20, true); lv.setUint32(14, crc, true);
    lv.setUint32(18, db.length, true); lv.setUint32(22, db.length, true); lv.setUint16(26, nb.length, true); lh.set(nb, 30);
    const ch = new Uint8Array(46 + nb.length), cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014B50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint32(16, crc, true);
    cv.setUint32(20, db.length, true); cv.setUint32(24, db.length, true); cv.setUint16(28, nb.length, true); cv.setUint32(42, off, true); ch.set(nb, 46);
    locs.push(lh, db); cens.push(ch); off += lh.length + db.length;
  }
  const cds = cens.reduce((s, c) => s + c.length, 0), eo = new Uint8Array(22), ev = new DataView(eo.buffer);
  ev.setUint32(0, 0x06054B50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true); ev.setUint32(12, cds, true); ev.setUint32(16, off, true);
  const parts = [...locs, ...cens, eo], tot = parts.reduce((s, p) => s + p.length, 0), out = new Uint8Array(tot); let pos = 0;
  for (const p of parts) { out.set(p, pos); pos += p.length; } return out;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
function xmlEsc(s) { return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function colLetter(i) { return i < 26 ? String.fromCharCode(65 + i) : String.fromCharCode(64 + Math.floor(i / 26)) + String.fromCharCode(65 + (i % 26)); }
function b64ToBytes(s) { const b = atob(s), o = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) o[i] = b.charCodeAt(i); return o; }

// ─── Styles XML ───────────────────────────────────────────────────────────────
// xf style indices: 0=default 1=top+left 2=top 3=top+right
//                   4=bot+left 5=bottom  6=bot+right
//                   7=bottom+wrap  8=bot+right+wrap
function buildStylesXml() {
  const BL = 'FF1155CC', W = 'medium';
  const bdr = (l, r, t, b) => {
    const s = (tag, on) => on ? `<${tag} style="${W}"><color rgb="${BL}"/></${tag}>` : `<${tag}/>`;
    return `<border>${s('left', l)}${s('right', r)}${s('top', t)}${s('bottom', b)}<diagonal/></border>`;
  };
  const borders = [
    bdr(0,0,0,0), bdr(1,0,1,0), bdr(0,0,1,0), bdr(0,1,1,0),
    bdr(1,0,0,0), bdr(0,1,0,0), bdr(1,0,0,1), bdr(0,0,0,1), bdr(0,1,0,1),
  ].join('');
  const xf = (bid, wrap = false) => {
    const a = `numFmtId="0" fontId="0" fillId="0" borderId="${bid}" xfId="0"${bid > 0 ? ' applyBorder="1"' : ''}${wrap ? ' applyAlignment="1"' : ''}`;
    return wrap ? `<xf ${a}><alignment wrapText="1" vertical="top"/></xf>` : `<xf ${a}/>`;
  };
  const xfs = [xf(0), xf(1), xf(2), xf(3), xf(6), xf(7), xf(8), xf(7, true), xf(8, true)].join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>` +
    `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>` +
    `<borders count="9">${borders}</borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="9">${xfs}</cellXfs>` +
    `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
    `</styleSheet>`;
}

// ─── XLSX ─────────────────────────────────────────────────────────────────────
// entries[0] = header {cells:[...], imgs:[]}
// entries[1..] = {cells:[url,name,file,triggers], imgs:[{b64,ext,genInfo},...]}
// Layout: 2 Excel rows per model — (1) data + images row  (2) auto-height gen-info row
function createXLSX(entries) {
  const NCOLS = 10; // A-D text, E-J images (6 images max)
  const st = [], sm = new Map();
  function gi(v) { const s = String(v ?? ''); if (!sm.has(s)) { sm.set(s, st.length); st.push(s); } return sm.get(s); }

  function C(ref, strIdx, sty) {
    const sa = (sty !== undefined && sty > 0) ? ` s="${sty}"` : '';
    return strIdx !== undefined
      ? `<c r="${ref}" t="s"${sa}><v>${strIdx}</v></c>`
      : `<c r="${ref}"${sa}/>`;
  }

  let sd = '<sheetData>';

  // Header row
  sd += `<row r="1">`;
  entries[0].cells.forEach((v, ci) => { sd += C(`${colLetter(ci)}1`, gi(v)); });
  sd += `</row>`;

  const dataEntries = entries.slice(1);
  for (let k = 0; k < dataEntries.length; k++) {
    const e = dataEntries[k];
    const dr = 2 + k * 2;   // data + images row (Excel 1-indexed)
    const pr = 3 + k * 2;   // gen-info row (auto-height via wrapText, no ht set)

    // ── Data row (130pt, images float above E-J) ──────────────────────
    sd += `<row r="${dr}" ht="130" customHeight="1">`;
    for (let ci = 0; ci < NCOLS; ci++) {
      const sty = ci === 0 ? 1 : (ci === NCOLS - 1 ? 3 : 2);
      if (ci < 4) sd += C(`${colLetter(ci)}${dr}`, gi(e.cells[ci] ?? ''), sty);
      else        sd += C(`${colLetter(ci)}${dr}`, undefined, sty);
    }
    sd += `</row>`;

    // ── Gen-info row (auto-height via Excel wrap) ─────────────────────
    // No ht/customHeight — Excel auto-sizes based on wrapped content
    sd += `<row r="${pr}">`;
    for (let ci = 0; ci < NCOLS; ci++) {
      const isLast = ci === NCOLS - 1;
      if (ci < 4) {
        sd += C(`${colLetter(ci)}${pr}`, undefined, ci === 0 ? 4 : 5);
      } else {
        const imgIdx = ci - 4;
        // backward compat: check genInfo first, fall back to prompt
        const info = e.imgs?.[imgIdx]?.genInfo ?? e.imgs?.[imgIdx]?.prompt ?? '';
        if (info) sd += C(`${colLetter(ci)}${pr}`, gi(info), isLast ? 8 : 7);
        else      sd += C(`${colLetter(ci)}${pr}`, undefined, isLast ? 6 : 5);
      }
    }
    sd += `</row>`;
  }
  sd += '</sheetData>';

  // Column widths
  const cols =
    `<cols>` +
    `<col min="1" max="1" width="50" customWidth="1"/>` +
    `<col min="2" max="2" width="28" customWidth="1"/>` +
    `<col min="3" max="3" width="35" customWidth="1"/>` +
    `<col min="4" max="4" width="38" customWidth="1"/>` +
    `<col min="5" max="10" width="22" customWidth="1"/>` +
    `</cols>`;

  // Collect images — model k row starts at rowIdx 1+k*2 (0-based)
  const allImgs = [];
  dataEntries.forEach((e, k) => {
    (e.imgs || []).slice(0, 6).forEach((img, ci) => {
      if (img?.b64) allImgs.push({ ...img, rowIdx: 1 + k * 2, colIdx: 4 + ci });
    });
  });
  const hasImgs = allImgs.length > 0;

  const rNS = hasImgs ? ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"' : '';
  const drawTag = hasImgs ? '<drawing r:id="rId1"/>' : '';

  const sheet =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"${rNS}>` +
    `<sheetViews><sheetView tabSelected="1" workbookViewId="0"/></sheetViews>` +
    `${cols}${sd}${drawTag}</worksheet>`;

  const ssXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${st.length}" uniqueCount="${st.length}">` +
    st.map(s => `<si><t xml:space="preserve">${xmlEsc(s)}</t></si>`).join('') + `</sst>`;

  const wb =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets><sheet name="Models" sheetId="1" r:id="rId1"/></sheets></workbook>`;

  const wbRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>` +
    `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `</Relationships>`;

  const appRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`;

  const ctImg  = hasImgs ? `<Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="png" ContentType="image/png"/>` : '';
  const ctDraw = hasImgs ? `<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>` : '';
  const ct =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `${ctImg}` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    `${ctDraw}` +
    `</Types>`;

  const zipFiles = [
    { name: '[Content_Types].xml',        data: ct },
    { name: '_rels/.rels',                data: appRels },
    { name: 'xl/workbook.xml',            data: wb },
    { name: 'xl/_rels/workbook.xml.rels', data: wbRels },
    { name: 'xl/styles.xml',              data: buildStylesXml() },
    { name: 'xl/worksheets/sheet1.xml',   data: sheet },
    { name: 'xl/sharedStrings.xml',       data: ssXml },
  ];

  if (hasImgs) {
    const IREL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';
    let anchors = '', drawRels = '';
    for (let i = 0; i < allImgs.length; i++) {
      const { ext, rowIdx, colIdx } = allImgs[i];
      const rId = `rId${i + 1}`;
      anchors +=
        `<xdr:twoCellAnchor editAs="oneCell">` +
        `<xdr:from><xdr:col>${colIdx}</xdr:col><xdr:colOff>57150</xdr:colOff><xdr:row>${rowIdx}</xdr:row><xdr:rowOff>57150</xdr:rowOff></xdr:from>` +
        `<xdr:to><xdr:col>${colIdx+1}</xdr:col><xdr:colOff>-57150</xdr:colOff><xdr:row>${rowIdx+1}</xdr:row><xdr:rowOff>-57150</xdr:rowOff></xdr:to>` +
        `<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${2+i}" name="img${i+1}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>` +
        `<xdr:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>` +
        `<xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1905000" cy="1905000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr>` +
        `</xdr:pic><xdr:clientData/></xdr:twoCellAnchor>`;
      drawRels += `<Relationship Id="${rId}" Type="${IREL}" Target="../media/image${i+1}.${ext}"/>`;
      zipFiles.push({ name: `xl/media/image${i+1}.${ext}`, data: b64ToBytes(allImgs[i].b64) });
    }
    const drawXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"` +
      ` xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"` +
      ` xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${anchors}</xdr:wsDr>`;
    zipFiles.push({ name: 'xl/drawings/drawing1.xml',            data: drawXml });
    zipFiles.push({ name: 'xl/drawings/_rels/drawing1.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${drawRels}</Relationships>` });
    zipFiles.push({ name: 'xl/worksheets/_rels/sheet1.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>` });
  }

  return createZIP(zipFiles);
}

// ─── Storage helpers ──────────────────────────────────────────────────────────
async function getStore() { const { store } = await chrome.storage.local.get({ store: { rows: [] } }); return store; }
async function saveStore(s) { await chrome.storage.local.set({ store: s }); }

// ─── UI ───────────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', async () => {
  let currentTabId = null;
  const statusEl   = document.getElementById('status');
  const countEl    = document.getElementById('count');
  const extractBtn = document.getElementById('extractBtn');
  const downloadBtn= document.getElementById('downloadBtn');
  const clearBtn   = document.getElementById('clearBtn');
  const rowsListEl = document.getElementById('rowsList');

  function setStatus(msg, type) { statusEl.textContent = msg; statusEl.className = `status ${type}`; }
  function escH(s) { return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

  async function refresh() {
    const store = await getStore();
    const data = store.rows.slice(1);
    const n = data.length;
    countEl.textContent = `${n} model${n !== 1 ? 's' : ''} saved`;
    downloadBtn.disabled = n === 0;
    rowsListEl.innerHTML = n === 0
      ? '<div class="empty-hint">No models saved yet</div>'
      : data.slice(-8).reverse().map(r =>
          `<div class="row-item"><b>${escH(r.cells[1])}</b> — ${escH(r.cells[2])}</div>`
        ).join('');
  }

  // ── Apply per-tab extraction state ──────────────────────────────────────────
  async function applyTabState(state, tabUrl) {
    if (!state) return;

    if (state.s === 'extracting') {
      // Check for stale state (> 45s since start, background likely died)
      const stale = state.t && (Date.now() - state.t > 45000);
      if (stale) {
        setStatus('⚠ Previous extraction stalled — try again', 'warn');
        extractBtn.disabled = false;
        extractBtn.textContent = '＋ Extract Current Page';
        // Clear stale state
        if (currentTabId) chrome.storage.local.remove(`ts_${currentTabId}`);
      } else {
        setStatus('⏳ Extracting in background…', 'neutral');
        extractBtn.disabled = true;
        extractBtn.textContent = '⏳ Extracting…';
      }
    } else if (state.s === 'done') {
      // Verify the entry is still in the store (may have been cleared)
      const store = await getStore();
      const stillPresent = state.pageUrl && store.rows.slice(1).some(r => r.cells[0] === state.pageUrl);
      if (!stillPresent) {
        // Store was cleared — reset this tab's state and allow re-extract
        if (currentTabId) await chrome.storage.local.remove(`ts_${currentTabId}`);
        setStatus('✓ Model page ready', 'ok');
        extractBtn.disabled = false;
        extractBtn.textContent = '＋ Extract Current Page';
      } else if (state.isDup) {
        setStatus('✓ Already saved — clear to re-extract', 'ok');
        extractBtn.disabled = true;
        extractBtn.textContent = '✓ Already Saved';
      } else {
        setStatus(`✓ Saved: ${state.modelName} (${state.imgCount} img${state.imgCount !== 1 ? 's' : ''})`, 'ok');
        extractBtn.disabled = true;
        extractBtn.textContent = '✓ Extracted';
      }
    } else if (state.s === 'error') {
      setStatus('✗ ' + state.msg, 'err');
      extractBtn.disabled = false;
      extractBtn.textContent = '＋ Retry Extract';
    }
  }

  // ── Check URL against existing store (no tab state yet) ─────────────────────
  async function checkDuplicateUrl(url) {
    const store = await getStore();
    const isDup = store.rows.slice(1).some(r => r.cells[0] === url);
    if (isDup) {
      setStatus('✓ Already saved — clear to re-extract', 'ok');
      extractBtn.disabled = true;
      extractBtn.textContent = '✓ Already Saved';
    } else {
      setStatus('✓ Model page detected — ready to extract', 'ok');
      extractBtn.disabled = false;
      extractBtn.textContent = '＋ Extract Current Page';
    }
  }

  // ── Init: run on every popup open ───────────────────────────────────────────
  async function init() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab) { setStatus('Could not detect tab', 'neutral'); return; }
      currentTabId = tab.id;

      if (!tab.url?.match(/civitai\.red\/models\/\d+/)) {
        setStatus('✗ Navigate to a civitai.red model page first', 'err');
        extractBtn.disabled = true;
        return;
      }

      // Read per-tab state saved by background worker
      const key = `ts_${currentTabId}`;
      const result = await chrome.storage.local.get({ [key]: null });
      const state = result[key];

      if (state) {
        await applyTabState(state, tab.url);
      } else {
        await checkDuplicateUrl(tab.url);
      }
    } catch (e) {
      setStatus('Init error: ' + e.message, 'err');
    }
  }

  // ── Live updates via storage change listener ─────────────────────────────────
  // Fires even when popup was closed during extraction — perfect for our use case
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (currentTabId && changes[`ts_${currentTabId}`]) {
      applyTabState(changes[`ts_${currentTabId}`].newValue);
    }
    if (changes['store']) {
      refresh();
    }
  });

  // ── Extract button — delegate to background service worker ──────────────────
  extractBtn.addEventListener('click', async () => {
    if (!currentTabId) return;
    extractBtn.disabled = true;
    extractBtn.textContent = '⏳ Extracting…';
    setStatus('⏳ Extracting in background…', 'neutral');
    try {
      await chrome.runtime.sendMessage({ action: 'extract', tabId: currentTabId });
      // Background has acknowledged; it will update ts_${tabId} when done
      // Storage listener above will update UI automatically
    } catch (e) {
      setStatus('✗ Could not reach background: ' + e.message, 'err');
      extractBtn.disabled = false;
      extractBtn.textContent = '＋ Extract Current Page';
    }
  });

  // ── Download ─────────────────────────────────────────────────────────────────
  downloadBtn.addEventListener('click', async () => {
    const store = await getStore();
    if (store.rows.length <= 1) return;
    downloadBtn.disabled = true; downloadBtn.textContent = '⏳ Building…';
    try {
      const xlsx = createXLSX(store.rows);
      const blob = new Blob([xlsx], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = 'civitai_models.xlsx';
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      setStatus('✓ XLSX downloaded', 'ok');
    } catch (e) { setStatus('✗ ' + e.message, 'err'); }
    finally { downloadBtn.textContent = '⬇ Download XLSX'; downloadBtn.disabled = false; }
  });

  // ── Clear ────────────────────────────────────────────────────────────────────
  clearBtn.addEventListener('click', async () => {
    const store = await getStore();
    if (store.rows.length <= 1) { setStatus('Nothing to clear', 'neutral'); return; }

    if (clearBtn.dataset.confirm !== '1') {
      clearBtn.dataset.confirm = '1'; clearBtn.textContent = '⚠ Sure?';
      setTimeout(() => { if (clearBtn.dataset.confirm === '1') { clearBtn.dataset.confirm = ''; clearBtn.textContent = '✕ Clear'; } }, 3000);
      return;
    }
    clearBtn.dataset.confirm = ''; clearBtn.textContent = '✕ Clear';

    // Wipe store + all per-tab states so extract buttons reset correctly
    await saveStore({ rows: [] });
    const all = await chrome.storage.local.get(null);
    const tsKeys = Object.keys(all).filter(k => k.startsWith('ts_'));
    if (tsKeys.length) await chrome.storage.local.remove(tsKeys);

    await refresh();

    // Reset current tab UI
    if (currentTabId) {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab?.url?.match(/civitai\.red\/models\/\d+/)) {
        setStatus('✓ Model page ready', 'ok');
        extractBtn.disabled = false;
        extractBtn.textContent = '＋ Extract Current Page';
        return;
      }
    }
    setStatus('Cleared', 'neutral');
  });

  await init();
  await refresh();
});
