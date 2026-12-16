#!/usr/bin/env node
// Writes build/icon.ico (Windows exe and window) and build/icon.png (512 px, for macOS and Linux later).
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { ico, iconPng } = require("../lib/icons.js");

const out = path.join(__dirname, "..", "build");
fs.mkdirSync(out, { recursive: true });
const sizes = [16, 24, 32, 48, 64, 128, 256];
fs.writeFileSync(path.join(out, "icon.ico"), ico(sizes.map((size) => ({ size, data: iconPng(size) }))));
fs.writeFileSync(path.join(out, "icon.png"), iconPng(512));
// previews of the tray variants (for the docs and a look by eye)
for (const [name, o] of Object.entries({ idle: {}, needs: { badge: "needs", count: 2 }, working: { badge: "working", count: 3 }, failed: { badge: "failed", count: 1 }, offline: { badge: "offline" } })) {
  fs.writeFileSync(path.join(out, `tray-${name}.png`), iconPng(64, /** @type {any} */ (o)));
}
console.log(`icons written to ${out}`);
