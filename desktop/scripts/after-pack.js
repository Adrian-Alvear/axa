// electron-builder afterPack hook: puts AXA's icon and name into AXA.exe with resedit (pure JavaScript),
// so a Windows build from Linux/WSL needs no wine (electron-builder's own rcedit step is turned off).
"use strict";
const fs = require("node:fs");
const path = require("node:path");

/** @param {{ electronPlatformName: string, appOutDir: string, packager: { appInfo: { productFilename: string, version: string } } }} ctx */
module.exports = async function afterPack(ctx) {
  if (ctx.electronPlatformName !== "win32") return;
  const ResEdit = await import("resedit");
  const exe = path.join(ctx.appOutDir, `${ctx.packager.appInfo.productFilename}.exe`);
  const icoFile = path.join(__dirname, "..", "build", "icon.ico");
  const image = ResEdit.NtExecutable.from(fs.readFileSync(exe), { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(image);
  const iconFile = ResEdit.Data.IconFile.from(fs.readFileSync(icoFile));
  // replace Electron's icon group (id 1) with AXA's
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, 1, 1033, iconFile.icons.map((i) => i.data));
  const [vi] = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
  if (vi) {
    const v = ctx.packager.appInfo.version.split(".").map(Number);
    const lang = { lang: 1033, codepage: 1200 };
    vi.setStringValues(lang, { FileDescription: "AXA", ProductName: "AXA", InternalName: "AXA", OriginalFilename: "AXA.exe", CompanyName: "AXA", LegalCopyright: "" });
    vi.setFileVersion(v[0] || 0, v[1] || 0, v[2] || 0, 0, 1033);
    vi.setProductVersion(v[0] || 0, v[1] || 0, v[2] || 0, 0, 1033);
    vi.outputToResourceEntries(res.entries);
  }
  res.outputResource(image);
  fs.writeFileSync(exe, Buffer.from(image.generate()));
  console.log(`  • AXA icon and version info set on ${path.basename(exe)}`);
};
