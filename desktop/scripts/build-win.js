#!/usr/bin/env node
// Builds AXA's Windows installer (dist/AXA-Setup-x64.exe: NSIS, per user, no admin) from Linux/WSL without wine.
//
// electron-builder makes the uninstaller by running a special installer under wine. It also knows a pure
// JavaScript way, reading the uninstaller out of that installer (nsisUtil.UninstallerReader), which it uses only
// on macOS Catalina; this script turns that path on. The exe's icon and version info are set by after-pack.js
// (resedit), so wine isn't needed for that either.
//
//   node scripts/build-win.js [--portable]   (--portable: the old self-unpacking AXA.exe instead)
"use strict";
const macos = require("app-builder-lib/out/util/macosVersion");
/** @type {any} */ (macos).isMacOsCatalina = () => true;
const builder = require("electron-builder");

const target = process.argv.includes("--portable") ? "portable" : "nsis";
builder.build({ win: [`${target}:x64`] }).then(
  (files) => { for (const f of files) console.log(`  built ${f}`); },
  (e) => { console.error(e && e.message ? e.message : e); process.exit(1); },
);
