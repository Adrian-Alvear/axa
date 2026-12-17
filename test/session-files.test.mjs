// A session's screenshots and artifacts (session-files.mjs): what's listed, pairing, and the path-safety
// rules every read goes through.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inside, kindOf, listedFile, pairOf, pathsIn, sessionFiles } from "../src/core/session-files.mjs";

// a 1x1 PNG header is enough for imageSize
const png = (w, h) => { const b = Buffer.alloc(33); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b); b.writeUInt32BE(13, 8); b.write("IHDR", 12, "ascii"); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b; };
function project() {
  const base = mkdtempSync(join(tmpdir(), "axa-sf-")), root = join(base, "proj"), outside = join(base, "secret");
  for (const d of ["shots", "dist", "src", ".git", "node_modules/x", "docs"]) mkdirSync(join(root, d), { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(root, "shots/home-before.png"), png(1280, 800));
  writeFileSync(join(root, "shots/home-after.png"), png(1280, 800));
  writeFileSync(join(root, "shots/lonely-before.png"), png(390, 844));
  writeFileSync(join(root, "dist/report.html"), "<h1>hi</h1>");
  writeFileSync(join(root, "docs/NOTES.md"), "# notes");
  writeFileSync(join(root, "src/app.ts"), "export {}");
  writeFileSync(join(root, ".git/x.md"), "no");
  writeFileSync(join(root, "node_modules/x/readme.md"), "no");
  writeFileSync(join(outside, "passwords.md"), "secret");
  symlinkSync(join(outside, "passwords.md"), join(root, "docs/escape.md"));
  symlinkSync(outside, join(root, "dist/outside"));
  return { root, outside };
}

test("inside: only regular files within the session's folder, by real path", () => {
  const { root, outside } = project();
  assert.equal(inside(root, "dist/report.html").rel, "dist/report.html");
  assert.equal(inside(root, join(root, "docs/NOTES.md")).rel, "docs/NOTES.md");
  for (const bad of ["../secret/passwords.md", join(outside, "passwords.md"), "docs/escape.md", "dist/outside/passwords.md", ".git/x.md", "node_modules/x/readme.md", "dist", "", "dist/report.html\0.png", "/etc/passwd", "docs/../../secret/passwords.md"]) {
    assert.equal(inside(root, bad), null, bad);
  }
  assert.equal(inside(null, "dist/report.html"), null);
});

test("sessionFiles lists what the session wrote, named or saved in output folders, and pairs before/after", () => {
  const { root } = project();
  const s = { id: "a1", cwd: root };
  const items = [
    { type: "tool", tool: "Write", file: join(root, "docs/NOTES.md"), at: 1 },
    { type: "tool", tool: "Write", file: join(root, "src/app.ts"), at: 2 },
    { type: "assistant", text: "The report is in dist/report.html and the old one was ../secret/passwords.md", at: 3 },
    { type: "tool", tool: "Bash", command: "cat docs/escape.md", result: "", at: 4 },
  ];
  const { images, artifacts } = sessionFiles(s, items);
  const rels = artifacts.map((a) => a.rel).sort();
  assert.deepEqual(rels, ["dist/report.html", "docs/NOTES.md", "shots/home-after.png", "shots/home-before.png", "shots/lonely-before.png"]);
  assert.equal(artifacts.find((a) => a.rel === "docs/NOTES.md").note, "written by the session");
  const before = images.find((i) => i.name === "home-before.png");
  assert.deepEqual([before.pair, before.side, before.w, before.h], ["home", "before", 1280, 800]);
  assert.equal(images.find((i) => i.name === "lonely-before.png").pair, undefined, "half a pair is no pair");
  // a worktree wins over the cwd
  assert.equal(sessionFiles({ cwd: "/nowhere", worktree: { path: root } }, []).artifacts.length, 4);
});

test("listedFile: a read is allowed only for a listed path, re-checked", () => {
  const { root, outside } = project();
  const s = { id: "a1", cwd: root };
  assert.ok(listedFile(s, [], "dist/report.html"));
  assert.equal(listedFile(s, [], "src/app.ts"), null, "not a kind that's listed");
  assert.equal(listedFile(s, [], join(outside, "passwords.md")), null);
  assert.equal(listedFile(s, [], "docs/escape.md"), null);
  assert.equal(listedFile(s, [{ type: "assistant", text: "see docs/escape.md" }], "docs/escape.md"), null, "naming a symlink out doesn't make it readable");
});

test("pairOf, kindOf and pathsIn", () => {
  assert.deepEqual(pairOf("pricing-after.png"), { pair: "pricing", side: "after" });
  assert.deepEqual(pairOf("Room_old.webp"), { pair: "room", side: "before" });
  assert.equal(pairOf("after.png"), null);
  assert.equal(pairOf("afternoon.png"), null);
  assert.equal(kindOf("AXA-Setup-x64.exe"), "installer");
  assert.equal(kindOf("x.ts"), null);
  assert.deepEqual(pathsIn("Saved `shots/a.png` and /tmp/b.pdf; see ./dist/c.html, not d.png."), ["shots/a.png", "/tmp/b.pdf", "./dist/c.html"]);
});
