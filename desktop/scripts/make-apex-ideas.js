#!/usr/bin/env node
// Design exploration, not used by the app: eight variations of the Apex mark (docs/desktop/logo/apex/).
// For each: the bare mark (SVG), the app icon (SVG), a lockup with a monoline "AXA" wordmark whose A's echo
// the mark (light and dark SVG), and HTML pages that headless Edge renders to PNG (512 px icon on dark and
// on light, lockup). Also apex-variations.html: the original Apex and all eight at 512, 32 and 16 px, light
// and dark, with the tray states. The app's own logo stays in lib/logo.js (package.json "axa.logo").
//
//   node scripts/make-apex-ideas.js [outDir]
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { png } = require("../lib/icons.js");
const { LOGOS } = require("../lib/logo.js");

const INK = { light: "#1c1c1f", dark: "#ececef" };
const ACC = { light: "#0f7490", dark: "#62b9d1" };
const TILE = "#1d1d21", GLYPH = "#f4f4f5", ACCENT = "#5ec2dc";
const BADGE = { needs: "#e3a857", working: ACCENT, failed: "#e2766d", offline: "#8b8b94" };

/**
 * @typedef {{ line: number[][], w: number, c: "g" | "a", sharp?: boolean } | { dot: number[], r: number, c: "g" | "a" }} Shape
 * @typedef {{ id: string, name: string, why: string, shapes: Shape[], tile?: "square" | "circle", inverse?: boolean, word: { w: number, sharp?: boolean } }} Variant
 */
/** @type {Variant[]} */
const VARIANTS = [
  { id: "apex", name: "Apex (current)", why: "The current default: one rounded stroke and an accent point in the counter.",
    shapes: [{ line: [[26.5, 74.5], [50, 25.5], [73.5, 74.5]], w: 11.8, c: "g" }, { dot: [50, 62.8], r: 6.4, c: "a" }], word: { w: 7.5 } },
  { id: "apex-1", name: "Apex Light", why: "A thinner, quieter stroke for a more editorial feel; the dot carries more of the weight.",
    shapes: [{ line: [[27, 74], [50, 26], [73, 74]], w: 8, c: "g" }, { dot: [50, 63], r: 5.4, c: "a" }], word: { w: 5.5 } },
  { id: "apex-2", name: "Apex Bold", why: "A heavy stroke that stays legible on busy taskbars and at 16 px; confident, almost signage.",
    shapes: [{ line: [[27, 74], [50, 27.5], [73, 74]], w: 16, c: "g" }, { dot: [50, 65.5], r: 6, c: "a" }], word: { w: 10 } },
  { id: "apex-3", name: "Apex Sharp", why: "Mitred peak and cut feet: more engineered and precise, still one stroke and one dot.",
    shapes: [{ line: [[25, 76], [50, 24], [75, 76]], w: 12, c: "g", sharp: true }, { dot: [50, 64], r: 6.4, c: "a" }], word: { w: 7.5, sharp: true } },
  { id: "apex-4", name: "Apex Peak", why: "The dot rises above the peak: a lower chevron with the point floating on top, like the commander overseeing the work.",
    shapes: [{ line: [[27.5, 76], [50, 40], [72.5, 76]], w: 11.5, c: "g" }, { dot: [50, 22.5], r: 7.2, c: "a" }], word: { w: 7.5 } },
  { id: "apex-5", name: "Apex Bar", why: "The dot stretches into a short accent crossbar: the most literal A, still airy and unmistakably Apex.",
    shapes: [{ line: [[26.5, 74.5], [50, 25.5], [73.5, 74.5]], w: 11.8, c: "g" }, { line: [[44, 61.5], [56, 61.5]], w: 9, c: "a" }], word: { w: 7.5 } },
  { id: "apex-6", name: "Apex Handoff", why: "One leg stops short and the dot finishes it: the stroke hands off to the accent, as AXA hands off to you.",
    shapes: [{ line: [[26.5, 74.5], [50, 25.5], [64.5, 55.7]], w: 11.8, c: "g" }, { dot: [71.6, 70.6], r: 6.4, c: "a" }], word: { w: 7.5 } },
  { id: "apex-7", name: "Apex Round", why: "The same mark in a circle instead of a rounded square: softer, and distinct among square app icons.",
    shapes: [{ line: [[29, 72.5], [50, 29], [71, 72.5]], w: 10.6, c: "g" }, { dot: [50, 61.5], r: 5.8, c: "a" }], tile: "circle", word: { w: 7.5 } },
  { id: "apex-8", name: "Apex Inverse", why: "Accent-colour tile with a graphite A and a white dot: the brand colour does the work, ideal for the taskbar.",
    shapes: [{ line: [[26.5, 74.5], [50, 25.5], [73.5, 74.5]], w: 11.8, c: "g" }, { dot: [50, 62.8], r: 6.4, c: "a" }], inverse: true, word: { w: 7.5 } },
];

const f = (/** @type {number} */ n) => +n.toFixed(2);
/** The glyph's shapes. @param {Variant} v @param {string} g @param {string} a @param {number} [k] scale about the centre */
function glyph(v, g, a, k = 1) {
  const at = (/** @type {number} */ x) => f(50 + (x - 50) * k);
  return v.shapes.map((s) => {
    const col = s.c === "a" ? a : g;
    if ("dot" in s) return `<circle cx="${at(s.dot[0])}" cy="${at(s.dot[1])}" r="${f(s.r * k)}" fill="${col}"/>`;
    const cap = s.sharp ? `stroke-linecap="butt" stroke-linejoin="miter" stroke-miterlimit="10"` : `stroke-linecap="round" stroke-linejoin="round"`;
    return `<polyline points="${s.line.map((p) => `${at(p[0])},${at(p[1])}`).join(" ")}" fill="none" stroke="${col}" stroke-width="${f(s.w * k)}" ${cap}/>`;
  }).join("");
}
/** Colours for the icon. @param {Variant} v */
const iconColours = (v) => (v.inverse ? { tile: ACCENT, g: "#141416", a: "#ffffff" } : { tile: TILE, g: GLYPH, a: ACCENT });
/** Colours for the bare mark. @param {Variant} v @param {"light" | "dark"} t */
const markColours = (v, t) => (v.inverse ? { g: ACC[t], a: INK[t] } : { g: INK[t], a: ACC[t] });

/** The app icon. @param {Variant} v @param {number} [size] @param {string} [badge] @param {number} [count] */
function iconSvg(v, size, badge, count) {
  const c = iconColours(v);
  const tile = v.tile === "circle" ? `<circle cx="50" cy="50" r="50" fill="${c.tile}"/>` : `<rect width="100" height="100" rx="22" fill="${c.tile}"/>`;
  const id = `m${Math.random().toString(36).slice(2, 8)}`;
  const body = `${tile}${glyph(v, c.g, c.a)}`;
  const sz = size ? ` width="${size}" height="${size}"` : "";
  if (!badge) return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"${sz}>${body}</svg>`;
  // the tray: a status badge with a clear ring, cut out of the icon
  const digit = count ? `<text x="74" y="74" text-anchor="middle" dominant-baseline="central" font-family="Segoe UI, sans-serif" font-weight="800" font-size="36" fill="#141416">${count}</text>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"${sz}><mask id="${id}"><rect width="100" height="100" fill="#fff"/><circle cx="74" cy="74" r="32" fill="#000"/></mask><g mask="url(#${id})">${body}</g><circle cx="74" cy="74" r="26" fill="${/** @type {any} */ (BADGE)[badge]}"/>${digit}</svg>`;
}
/** The bare mark, a little larger than in the tile. @param {Variant} v @param {"light" | "dark"} t @param {number} [size] */
function markSvg(v, t, size) {
  const c = markColours(v, t);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"${size ? ` width="${size}" height="${size}"` : ""}>${glyph(v, c.g, c.a, 1.32)}</svg>`;
}
/**
 * @typedef {{ line: number[][], w: number, sharp?: boolean, col: string } | { dot: number[], r: number, col: string }} Drawn
 * The lockup as absolute shapes in a 360x200 box: the mark, then a monoline "AXA" whose A's are the mark's
 * chevron (no crossbar), in the same stroke style. The SVG and the PNG are both drawn from this list.
 * @param {Variant} v @param {"light" | "dark"} t @returns {Drawn[]}
 */
function lockupShapes(v, t) {
  const c = markColours(v, t), ink = INK[t], w = v.word.w, sharp = !!v.word.sharp;
  const k = 1.32, at = (/** @type {number[]} */ p) => [50 + (p[0] - 50) * k, 50 + (p[1] - 50) * k + 50];
  /** @type {Drawn[]} */
  const mark = v.shapes.map((s) => ("dot" in s
    ? { dot: at(s.dot), r: s.r * k, col: s.c === "a" ? c.a : c.g }
    : { line: s.line.map(at), w: s.w * k, sharp: s.sharp, col: s.c === "a" ? c.a : c.g }));
  const top = 72, bot = 128, x0 = 150;
  const A = (/** @type {number} */ x) => ({ line: [[x, bot], [x + 24, top], [x + 48, bot]], w, sharp, col: ink });
  const X1 = { line: [[x0 + 70, top], [x0 + 114, bot]], w, sharp, col: ink }, X2 = { line: [[x0 + 114, top], [x0 + 70, bot]], w, sharp, col: ink };
  return [...mark, A(x0), X1, X2, A(x0 + 136)];
}
/** @param {Drawn[]} list */
const drawnSvg = (list) => list.map((s) => ("dot" in s
  ? `<circle cx="${f(s.dot[0])}" cy="${f(s.dot[1])}" r="${f(s.r)}" fill="${s.col}"/>`
  : `<polyline points="${s.line.map((p) => `${f(p[0])},${f(p[1])}`).join(" ")}" fill="none" stroke="${s.col}" stroke-width="${f(s.w)}" ${s.sharp ? `stroke-linecap="butt" stroke-linejoin="miter" stroke-miterlimit="10"` : `stroke-linecap="round" stroke-linejoin="round"`}/>`)).join("");
/** @param {Variant} v @param {"light" | "dark"} t @param {boolean} [bg] */
function lockupSvg(v, t, bg = false) {
  const back = bg ? `<rect width="360" height="200" fill="${t === "dark" ? "#18181b" : "#fbfbfb"}"/>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 200">${back}${drawnSvg(lockupShapes(v, t))}</svg>`;
}

// ---- a small anti-aliased rasteriser (signed distances), so the PNGs need no browser ----
const hex = (/** @type {string} */ h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
/** Distance from p to segment ab. @param {number} px @param {number} py @param {number[]} a @param {number[]} b */
function segDist(px, py, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - a[0] - t * dx, py - a[1] - t * dy);
}
/** The outline of a polyline stroked with butt caps and mitred joins. @param {number[][]} pts @param {number} h half width */
function strokeOutline(pts, h) {
  const nrm = pts.slice(1).map((p, i) => { const dx = p[0] - pts[i][0], dy = p[1] - pts[i][1], l = Math.hypot(dx, dy); return [-dy / l, dx / l]; });
  const side = (/** @type {number} */ s) => pts.map((p, i) => {
    if (i === 0 || i === pts.length - 1) { const n = nrm[Math.min(i, nrm.length - 1)]; return [p[0] + s * h * n[0], p[1] + s * h * n[1]]; }
    const a = nrm[i - 1], b = nrm[i], m = [a[0] + b[0], a[1] + b[1]], dot = m[0] * a[0] + m[1] * a[1];
    return [p[0] + (s * h * m[0]) / dot, p[1] + (s * h * m[1]) / dot];
  });
  return [...side(1), ...side(-1).reverse()];
}
/** Signed distance to a polygon. @param {number} px @param {number} py @param {number[][]} poly */
function polyDist(px, py, poly) {
  let d = Infinity, inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    d = Math.min(d, segDist(px, py, a, b));
    if ((a[1] > py) !== (b[1] > py) && px < ((b[0] - a[0]) * (py - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside ? -d : d;
}
/** @typedef {(x: number, y: number) => number} Sdf */
/** A signed-distance function for a drawn shape, in its own units. @param {Drawn} s @returns {Sdf} */
function sdfOf(s) {
  if ("dot" in s) return (x, y) => Math.hypot(x - s.dot[0], y - s.dot[1]) - s.r;
  if (s.sharp) { const poly = strokeOutline(s.line, s.w / 2); return (x, y) => polyDist(x, y, poly); }
  return (x, y) => {
    let d = Infinity;
    for (let i = 1; i < s.line.length; i++) d = Math.min(d, segDist(x, y, s.line[i - 1], s.line[i]));
    return d - s.w / 2;
  };
}
/**
 * Rasterise layers onto a background. @param {number} W @param {number} H @param {string} bg
 * @param {{ sdf: Sdf, col: string }[]} layers in user units @param {number} scale px per unit
 * @param {number} ox @param {number} oy pixel offset of the user origin
 */
function raster(W, H, bg, layers, scale, ox, oy) {
  const buf = Buffer.alloc(W * H * 4), base = hex(bg), cols = layers.map((l) => hex(l.col));
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let [r, g, b] = base;
    const ux = (x + 0.5 - ox) / scale, uy = (y + 0.5 - oy) / scale;
    layers.forEach((l, i) => {
      const cov = Math.max(0, Math.min(1, 0.5 - l.sdf(ux, uy) * scale));
      if (!cov) return;
      const c = cols[i];
      r = c[0] * cov + r * (1 - cov); g = c[1] * cov + g * (1 - cov); b = c[2] * cov + b * (1 - cov);
    });
    const o = (y * W + x) * 4; buf[o] = Math.round(r); buf[o + 1] = Math.round(g); buf[o + 2] = Math.round(b); buf[o + 3] = 255;
  }
  return png(buf, W, H);
}
/** The app icon at 512 px, centred on a 640 px background. @param {Variant} v @param {string} bg */
function iconPng(v, bg) {
  const c = iconColours(v);
  /** @type {Sdf} */
  const tile = v.tile === "circle"
    ? (x, y) => Math.hypot(x - 50, y - 50) - 50
    : (x, y) => { const qx = Math.abs(x - 50) - 28, qy = Math.abs(y - 50) - 28; return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - 22; };
  const shapes = v.shapes.map((s) => /** @type {Drawn} */ ({ ...s, col: s.c === "a" ? c.a : c.g }));
  return raster(640, 640, bg, [{ sdf: tile, col: c.tile }, ...shapes.map((s) => ({ sdf: sdfOf(s), col: s.col }))], 5.12, 64, 64);
}
/** The lockup at 3x (1080 x 600). @param {Variant} v @param {"light" | "dark"} t */
const lockupPng = (v, t) => raster(1080, 600, t === "dark" ? "#18181b" : "#fbfbfb", lockupShapes(v, t).map((s) => ({ sdf: sdfOf(s), col: s.col })), 3, 0, 0);

const out = process.argv.slice(2).find((a) => !a.startsWith("--")) || path.join(__dirname, "..", "..", "docs", "desktop", "logo", "apex");
fs.mkdirSync(out, { recursive: true });
for (const v of VARIANTS.slice(1)) {
  fs.writeFileSync(path.join(out, `${v.id}.svg`), markSvg(v, "light") + "\n");
  fs.writeFileSync(path.join(out, `${v.id}-icon.svg`), iconSvg(v) + "\n");
  fs.writeFileSync(path.join(out, `${v.id}-lockup.svg`), lockupSvg(v, "light") + "\n");
  fs.writeFileSync(path.join(out, `${v.id}-lockup-dark.svg`), lockupSvg(v, "dark", true) + "\n");
  fs.writeFileSync(path.join(out, `${v.id}-icon-dark.png`), iconPng(v, "#18181b"));
  fs.writeFileSync(path.join(out, `${v.id}-icon-light.png`), iconPng(v, "#fbfbfb"));
  fs.writeFileSync(path.join(out, `${v.id}-lockup.png`), lockupPng(v, "light"));
  fs.writeFileSync(path.join(out, `${v.id}-lockup-dark.png`), lockupPng(v, "dark"));
}

// the comparison sheet
const SANS = `"Segoe UI Variable Text","Segoe UI",system-ui,sans-serif`;
const cards = VARIANTS.map((v) => {
  const small = (/** @type {"light" | "dark"} */ t) => `<div class="strip ${t}">${iconSvg(v, 32)}${iconSvg(v, 16)}<span class="gap"></span>${markSvg(v, t, 32)}${markSvg(v, t, 16)}<span class="lbl">tray</span>${["needs", "working", "failed", "offline"].map((b, i) => iconSvg(v, 16, b, [2, 3, 1, 0][i])).join("")}</div>`;
  return `<section class="${v.id === "apex" ? "orig" : ""}"><h2>${v.id === "apex" ? "Original" : v.id} · ${v.name}</h2><div class="big">${iconSvg(v, 512)}</div>${small("light")}${small("dark")}<div class="locks"><div class="light">${lockupSvg(v, "light")}</div><div class="dark">${lockupSvg(v, "dark")}</div></div><p>${v.why}</p></section>`;
}).join("\n");
fs.writeFileSync(path.join(out, "apex-variations.html"), `<!DOCTYPE html><html lang="en"><meta charset="utf-8"><title>AXA: Apex variations</title><style>
body{margin:0;padding:36px 40px;background:#f4f4f5;font:15px/1.5 ${SANS};color:#1c1c1f}h1{margin:0 0 4px;font-size:22px;font-weight:600}.sub{margin:0 0 24px;color:#5d5d66}
main{display:grid;grid-template-columns:repeat(3,580px);gap:22px}section{background:#fff;border:1px solid #e6e6e9;border-radius:18px;padding:20px 22px}section.orig{box-shadow:0 0 0 2px #0f7490}
h2{margin:0 0 12px;font-size:16px;font-weight:600}.big{display:grid;place-items:center;background:#fbfbfb;border:1px solid #e6e6e9;border-radius:14px;padding:12px 0}.big svg{display:block}
.strip{display:flex;align-items:center;gap:12px;margin-top:10px;padding:10px 14px;border-radius:10px;border:1px solid #e6e6e9}.strip.dark{background:#18181b;border-color:#18181b;color:#a1a1aa}.strip.light{color:#5d5d66}
.strip .gap{width:14px}.strip .lbl{margin-left:auto;font-size:12px}.locks{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px}.locks div{border-radius:10px;border:1px solid #e6e6e9;padding:4px}.locks .dark{background:#18181b;border-color:#18181b}.locks svg{display:block;width:100%;height:auto}
p{margin:12px 0 0;color:#5d5d66;font-size:14px}</style>
<h1>Apex: eight variations</h1><p class="sub">Each: the 512 px app icon; 32 and 16 px icon and bare mark on light and dark; the tray states (needs you, working, failed, down); the lockup with a monoline wordmark.</p>
<main>
${cards}
</main></html>
`);
fs.writeFileSync(path.join(out, "README.md"), `# Apex: eight variations

Same DNA as Apex: an A from one confident stroke plus a single accent dot. Each has the bare mark
(\`apex-N.svg\`), the app icon (\`apex-N-icon.svg\`), lockups with a monoline "AXA" whose A's echo the
mark (\`apex-N-lockup.svg\`, \`apex-N-lockup-dark.svg\`), and PNGs: the 512 px icon on dark and on light,
and the lockup on light and dark. \`apex-variations.png\` compares them all with the original at 512, 32
and 16 px, in light and dark, with the tray states.

${VARIANTS.slice(1).map((v) => `- **${v.id}, ${v.name}**: ${v.why}`).join("\n")}

These are explorations only; the app's default is unchanged (\`"axa.logo"\` in desktop/package.json).
Regenerate with \`node desktop/scripts/make-apex-ideas.js\`: the script writes the SVGs and rasterises the
PNGs itself. \`apex-variations.html\` is rendered to \`apex-variations.png\` in a browser, 1840 px wide.
`);

// --originals=<dir>: the same PNGs for the three original options (lib/logo.js), for browsing
const origArg = process.argv.find((a) => a.startsWith("--originals="));
if (origArg) {
  const dir = origArg.slice("--originals=".length);
  fs.mkdirSync(dir, { recursive: true });
  Object.entries(LOGOS).forEach(([id, l], i) => {
    /** @type {Variant} */
    const v = { id, name: l.name, why: l.why, word: { w: 7.5 }, shapes: l.shapes.map((s) => /** @type {Shape} */ ("dot" in s
      ? { dot: [s.dot[0] * 100, s.dot[1] * 100], r: s.r * 100, c: s.c === "accent" ? "a" : "g" }
      : { line: s.line.map((p) => [p[0] * 100, p[1] * 100]), w: s.w * 100, c: s.c === "accent" ? "a" : "g" })) };
    const n = `${i + 1}-${id}`;
    fs.writeFileSync(path.join(dir, `${n}-icon-dark.png`), iconPng(v, "#18181b"));
    fs.writeFileSync(path.join(dir, `${n}-icon-light.png`), iconPng(v, "#fbfbfb"));
    fs.writeFileSync(path.join(dir, `${n}-lockup.png`), lockupPng(v, "light"));
    fs.writeFileSync(path.join(dir, `${n}-lockup-dark.png`), lockupPng(v, "dark"));
  });
}
console.log(`apex variations written to ${out}`);
