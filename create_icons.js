/**
 * Generates icons/icon16.png, icons/icon48.png, icons/icon128.png
 * Run once from the extension directory: node create_icons.js
 * Uses ONLY Node.js built-ins — no npm install required.
 */
'use strict';

const zlib = require('zlib');
const fs   = require('fs');
const path = require('path');

// ─── PNG writer (pure Node.js, no external deps) ─────────────────────────────
const CRC_T = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) { let c = i; for (let j = 0; j < 8; j++) c = (c&1)?(0xEDB88320^(c>>>1)):(c>>>1); t[i]=c; }
  return t;
})();
function crc32b(buf) { let c=0xFFFFFFFF; for (let i=0;i<buf.length;i++) c=CRC_T[(c^buf[i])&0xFF]^(c>>>8); return (c^0xFFFFFFFF)>>>0; }

function pngChunk(type, data) {
  const tb = Buffer.from(type,'ascii');
  const db = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const lenB = Buffer.alloc(4); lenB.writeUInt32BE(db.length, 0);
  const crcB = Buffer.alloc(4); crcB.writeUInt32BE(crc32b(Buffer.concat([tb,db])), 0);
  return Buffer.concat([lenB, tb, db, crcB]);
}

function writePNG(pixels, w, h, filePath) {
  // pixels: Buffer of RGBA (4 bytes per pixel, row-major)
  const rowBytes = w * 4;
  const raw = Buffer.alloc((rowBytes + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (rowBytes + 1)] = 0; // filter: None
    for (let x = 0; x < w; x++) {
      const src = (y * w + x) * 4;
      const dst = y * (rowBytes + 1) + 1 + x * 4;
      raw[dst]   = pixels[src];
      raw[dst+1] = pixels[src+1];
      raw[dst+2] = pixels[src+2];
      raw[dst+3] = pixels[src+3];
    }
  }
  const comp = zlib.deflateSync(raw, { level: 9 });
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', comp),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  fs.writeFileSync(filePath, png);
}

// ─── Icon renderer ────────────────────────────────────────────────────────────
function lerp(a, b, t) { return Math.round(a + (b - a) * Math.max(0, Math.min(1, t))); }

function renderIcon(size) {
  const buf = Buffer.alloc(size * size * 4, 0);
  const cx = size / 2, cy = size / 2;
  const hr = size * 0.46;        // hexagon circumradius
  const sq3 = Math.sqrt(3);

  // ── Pointy-top hexagon test (vertex at top + bottom) ──────────────────────
  // Vertices: (0,±hr), (±hr*√3/2, ±hr/2)
  function inHex(px, py) {
    const ax = Math.abs(px - cx), ay = Math.abs(py - cy);
    return ax <= hr * 0.866 && ay <= hr && ay + ax / sq3 <= hr;
  }

  // ── Radial gradient: bright blue centre → mid blue → dark navy edge ───────
  function hexColor(px, py) {
    const d = Math.hypot(px - cx, py - cy) / hr;
    if (d < 0.45) {
      const t = d / 0.45;
      return [lerp(0x5B, 0x1D, t), lerp(0x9A, 0x4E, t), lerp(0xFF, 0xD8, t)];
    } else {
      const t = (d - 0.45) / 0.55;
      return [lerp(0x1D, 0x0C, t), lerp(0x4E, 0x0D, t), lerp(0xD8, 0x3A, t)];
    }
  }

  // ── "C" arc parameters ────────────────────────────────────────────────────
  // Arc centred slightly right of icon centre so the C looks visually centred
  const aCx   = cx + size * 0.04;
  const aCy   = cy;
  const rOut  = hr * 0.57;          // outer radius of C stroke
  const rIn   = rOut * 0.57;        // inner radius → stroke thickness ~43%
  const gap   = 0.68;               // radians gap at angle 0 (opens to the right)

  function inC(px, py) {
    const dx = px - aCx, dy = py - aCy;
    const r = Math.hypot(dx, dy);
    if (r < rIn || r > rOut) return false;
    const angle = Math.atan2(dy, dx); // −π .. π, 0 = right
    return Math.abs(angle) > gap;     // gap on right → letter C orientation
  }

  // ── Per-pixel fill ────────────────────────────────────────────────────────
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const px = x + 0.5, py = y + 0.5; // sample centre

      if (!inHex(px, py)) { buf[i+3] = 0; continue; } // transparent outside hex

      const [r, g, b] = hexColor(px, py);
      buf[i] = r; buf[i+1] = g; buf[i+2] = b; buf[i+3] = 255;

      if (inC(px, py)) {
        buf[i] = 255; buf[i+1] = 255; buf[i+2] = 255; buf[i+3] = 255; // white C
      }
    }
  }

  // ── Anti-alias the hex edge (soften the hard boundary, 1-pixel blend) ─────
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      if (buf[i+3] === 0) continue;
      // Check if any neighbouring pixel is transparent
      const hasTranspNeighbour =
        (x > 0        && buf[((y)*size+(x-1))*4+3] === 0) ||
        (x < size-1   && buf[((y)*size+(x+1))*4+3] === 0) ||
        (y > 0        && buf[((y-1)*size+x)*4+3] === 0)   ||
        (y < size-1   && buf[((y+1)*size+x)*4+3] === 0);
      if (hasTranspNeighbour) buf[i+3] = 200; // partial transparency on edge
    }
  }

  return buf;
}

// ─── Run ──────────────────────────────────────────────────────────────────────
const iconsDir = path.join(__dirname, 'icons');
if (!fs.existsSync(iconsDir)) fs.mkdirSync(iconsDir);

for (const size of [16, 48, 128]) {
  const filePath = path.join(iconsDir, `icon${size}.png`);
  writePNG(renderIcon(size), size, size, filePath);
  console.log(`✓  icons/icon${size}.png`);
}
console.log('\nDone! Run once — icons are in the icons/ folder.');
console.log('Reload the extension in chrome://extensions afterwards.');
