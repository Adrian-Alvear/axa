#!/usr/bin/env node
// Writes the app's icons from the chosen logo (package.json "axa.logo", or --logo=<name>):
//   build/icon.ico (exe, window, installer), build/icon.png (512 px, macOS and Linux later), build/logo.svg,
//   build/tray-*.png (previews of the tray states, for the docs and a look by eye).
// With --docs it also writes docs/desktop/logo/: each option as SVG (tile and bare mark) and options.html, a
// side-by-side sheet (large, on light and dark, and the real 16/32 px rasters).
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { ico, iconPng, defaultLogo } = require("../lib/icons.js");
const LOGO = require("../lib/logo.js");

const arg = process.argv.find((a) => a.startsWith("--logo="))?.slice(7);
const logo = arg || defaultLogo();
if (!LOGO.LOGOS[logo]) { console.error(`no logo called "${logo}" (have: ${Object.keys(LOGO.LOGOS).join(", ")})`); process.exit(1); }

const out = path.join(__dirname, "..", "build");
fs.mkdirSync(out, { recursive: true });
const sizes = [16, 20, 24, 32, 48, 64, 128, 256];
fs.writeFileSync(path.join(out, "icon.ico"), ico(sizes.map((size) => ({ size, data: iconPng(size, { logo }) }))));
fs.writeFileSync(path.join(out, "icon.png"), iconPng(512, { logo }));
fs.writeFileSync(path.join(out, "logo.svg"), LOGO.svg(logo, { title: "AXA" }) + "\n");
fs.writeFileSync(path.join(__dirname, "..", "pages", "favicon.svg"), LOGO.svg(logo, { title: "AXA" }) + "\n"); // the pages' favicon
for (const [name, o] of Object.entries({ idle: {}, needs: { badge: "needs", count: 2 }, working: { badge: "working", count: 3 }, failed: { badge: "failed", count: 1 }, offline: { badge: "offline" } })) {
  fs.writeFileSync(path.join(out, `tray-${name}.png`), iconPng(64, /** @type {any} */ ({ ...o, logo })));
}
console.log(`icons (${logo}) written to ${out}`);

if (process.argv.includes("--docs")) {
  const docs = path.join(__dirname, "..", "..", "docs", "desktop", "logo");
  fs.mkdirSync(docs, { recursive: true });
  const b64 = (/** @type {Buffer} */ b) => `data:image/png;base64,${b.toString("base64")}`;
  const cards = Object.entries(LOGO.LOGOS).map(([key, l], k) => {
    fs.writeFileSync(path.join(docs, `${k + 1}-${key}.svg`), LOGO.svg(key, { title: `AXA (${l.name})` }) + "\n");
    fs.writeFileSync(path.join(docs, `${k + 1}-${key}-mark.svg`), LOGO.svg(key, { tile: false, title: `AXA (${l.name})` }) + "\n");
    const small = [16, 20, 32].map((s) => `<img src="${b64(iconPng(s, { logo: key }))}" width="${s}" height="${s}" alt="">`).join("");
    const tray = ["needs", "working", "failed"].map((b, i) => `<img src="${b64(iconPng(32, { logo: key, badge: /** @type {any} */ (b), count: [2, 3, 1][i] }))}" width="16" height="16" alt="">`).join("");
    return `<section class="${key === logo ? "pick" : ""}"><div class="big">${LOGO.svg(key, { size: 168 })}</div>
<div class="pair"><div class="light">${LOGO.svg(key, { tile: false, size: 44 })}<b>AXA</b></div><div class="dark">${LOGO.svg(key, { tile: false, size: 44, glyph: "#ececef", accent: "#62b9d1" })}<b>AXA</b></div></div>
<div class="sizes"><span>16 · 20 · 32 px</span>${small}<span>tray</span>${tray}</div>
<h2>${k + 1}. ${l.name}${key === logo ? ' <em>default</em>' : ""}</h2><p>${l.why}</p></section>`;
  }).join("\n");
  fs.writeFileSync(path.join(docs, "options.html"), `<!DOCTYPE html><html lang="en"><meta charset="utf-8"><title>AXA logo options</title>
<style>
body{margin:0;padding:40px 44px;background:#f5f5f6;font:15px/1.5 "Segoe UI Variable Text","Segoe UI",system-ui,sans-serif;color:#1c1c1f}
h1{font-size:20px;font-weight:600;margin:0 0 24px}main{display:grid;grid-template-columns:repeat(3,1fr);gap:22px}
section{background:#fff;border:1px solid #e7e7ea;border-radius:16px;padding:26px 24px}section.pick{border-color:#0f7490;box-shadow:0 0 0 1px #0f7490}
.big{display:grid;place-items:center;padding:6px 0 22px}.pair{display:grid;grid-template-columns:1fr 1fr;border-radius:12px;overflow:hidden;border:1px solid #e7e7ea}
.pair div{display:flex;align-items:center;gap:10px;padding:14px 16px}.pair b{font-size:22px;letter-spacing:.12em;font-weight:650}.light{background:#fff}.dark{background:#18181b;color:#ececef}
.sizes{display:flex;align-items:center;gap:10px;margin:16px 0 4px;color:#5c5c66;font-size:12.5px}.sizes span:nth-of-type(2){margin-left:10px}
.sizes img{image-rendering:pixelated}h2{font-size:16px;margin:14px 0 4px;font-weight:600}h2 em{font-style:normal;font-size:12px;font-weight:600;color:#fff;background:#0f7490;border-radius:999px;padding:2px 9px;margin-left:6px;vertical-align:2px}p{margin:0;color:#5c5c66;font-size:14px}
</style><h1>AXA logo: three options</h1><main>
${cards}
</main></html>
`);
  console.log(`logo sheet written to ${docs}`);
}
