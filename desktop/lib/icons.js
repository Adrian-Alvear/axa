// AXA's icon, rasterised in code from the mark's geometry (lib/logo.js), so no image tools are needed to build:
// the graphite rounded tile with the light glyph and its accent; for the tray, a status badge (amber: needs you,
// accent: working, red: failed, grey: daemon down) that can carry a count. Renders RGBA pixels, encodes PNG, and
// packs a Windows .ico. The logo option comes from package.json ("axa.logo"), or the `logo` argument.
"use strict";

const zlib = require("node:zlib");
const LOGO = require("./logo.js");

/** The logo option this build uses (package.json "axa": { "logo": ... }). */
const defaultLogo = () => { try { return String(require("../package.json").axa?.logo || LOGO.DEFAULT); } catch { return LOGO.DEFAULT; } };

const hex = (/** @type {string} */ h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const C = {
  tile: hex(LOGO.COLORS.tile), glyph: hex(LOGO.COLORS.glyph), accent: hex(LOGO.COLORS.accent),
  needs: hex("#e3a857"), working: hex(LOGO.COLORS.accent), failed: hex("#e2766d"), offline: hex("#8b8b94"), ink: hex("#141416"),
};

// distance from point p to segment ab
const segDist = (/** @type {number} */ px, /** @type {number} */ py, /** @type {number} */ ax, /** @type {number} */ ay, /** @type {number} */ bx, /** @type {number} */ by) => {
  const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};
// inside a rounded square centred in the unit square, half its side `half`, corner radius r
const inRoundRect = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ r, half = 0.5) => {
  const qx = Math.max(Math.abs(x - 0.5) - (half - r), 0), qy = Math.max(Math.abs(y - 0.5) - (half - r), 0);
  return Math.hypot(qx, qy) <= r;
};

// 3x5 digits for the badge
const DIGITS = ["111101101101111", "010110010010111", "111001111100111", "111001111001111", "101101111001001", "111100111001111", "111100111101111", "111001001001001", "111101111101111", "111101111001111"];

/** @typedef {{ badge?: "needs" | "working" | "failed" | "offline" | null, count?: number, logo?: string }} IconOptions */

/**
 * One sample: the colour at (x, y) in the unit square, or null (transparent).
 * @param {number} x @param {number} y @param {IconOptions & { small?: boolean }} o
 * @returns {number[] | null}
 */
function sample(x, y, { badge = null, count = 0, small = false, logo }) {
  if (badge) {
    const bx = 0.74, by = 0.74, br = 0.26, d = Math.hypot(x - bx, y - by);
    if (d <= br) {
      if (count > 0 && count < 10) {
        // the digit, in a 3x5 grid centred in the badge
        const cw = 0.075, gx = Math.floor((x - (bx - 1.5 * cw)) / cw), gy = Math.floor((y - (by - 2.5 * cw)) / cw);
        if (gx >= 0 && gx < 3 && gy >= 0 && gy < 5 && DIGITS[count][gy * 3 + gx] === "1") return C.ink;
      }
      return C[/** @type {"needs" | "working" | "failed" | "offline"} */ (badge)];
    }
    if (d <= br + 0.06) return null; // a clear ring around the badge
  }
  if (!inRoundRect(x, y, 0.22)) return null;
  // small sizes get slightly heavier strokes so the mark holds up at 16 px
  const heavy = small ? 1.14 : 1;
  const shapes = LOGO.pick(logo || defaultLogo()).shapes;
  for (let i = shapes.length - 1; i >= 0; i--) {
    const s = shapes[i];
    let hit = false;
    if ("dot" in s) hit = Math.hypot(x - s.dot[0], y - s.dot[1]) <= s.r * heavy;
    else for (let k = 1; k < s.line.length && !hit; k++) hit = segDist(x, y, s.line[k - 1][0], s.line[k - 1][1], s.line[k][0], s.line[k][1]) <= (s.w / 2) * heavy;
    if (hit) return s.c === "accent" ? C.accent : C.glyph;
  }
  return C.tile;
}

/**
 * Pixels of the icon at size px, RGBA, 4x4 supersampled.
 * @param {number} size @param {IconOptions} [o]
 */
function render(size, o = {}) {
  const px = Buffer.alloc(size * size * 4), N = 4, small = size <= 24;
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < N; sy++) for (let sx = 0; sx < N; sx++) {
        const c = sample((i + (sx + 0.5) / N) / size, (j + (sy + 0.5) / N) / size, { ...o, small });
        if (c) { r += c[0]; g += c[1]; b += c[2]; a++; }
      }
      const k = (j * size + i) * 4;
      if (a) { px[k] = Math.round(r / a); px[k + 1] = Math.round(g / a); px[k + 2] = Math.round(b / a); px[k + 3] = Math.round((255 * a) / (N * N)); }
    }
  }
  return px;
}

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (/** @type {Buffer} */ buf) => { let c = 0xffffffff; for (const x of buf) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (/** @type {string} */ type, /** @type {Buffer} */ data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};

/** PNG bytes of RGBA pixels. @param {Buffer} rgba @param {number} w @param {number} [h] */
function png(rgba, w, h = w) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  const raw = Buffer.alloc(h * (w * 4 + 1));
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

/** A Windows .ico holding PNG images (Vista and later read these). @param {{ size: number, data: Buffer }[]} images */
function ico(images) {
  const head = Buffer.alloc(6); head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(images.length, 4);
  let offset = 6 + 16 * images.length;
  const dir = images.map(({ size, data }) => {
    const e = Buffer.alloc(16);
    e[0] = size >= 256 ? 0 : size; e[1] = size >= 256 ? 0 : size; e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
    e.writeUInt32LE(data.length, 8); e.writeUInt32LE(offset, 12); offset += data.length;
    return e;
  });
  return Buffer.concat([head, ...dir, ...images.map((i) => i.data)]);
}

/** PNG of the icon. @param {number} size @param {IconOptions} [o] */
const iconPng = (size, o) => png(render(size, o), size);

module.exports = { render, png, ico, iconPng, crc32, defaultLogo };
