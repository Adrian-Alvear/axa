"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const P = require("../lib/picker.js");

test("sessionPath: a Windows path as a WSL session reads it; others unchanged", () => {
  assert.equal(P.sessionPath("C:\\Users\\me\\AppData\\Roaming\\AXA\\picks\\pick-1.png", "win32"), "/mnt/c/Users/me/AppData/Roaming/AXA/picks/pick-1.png");
  assert.equal(P.sessionPath("D:/x/y.png", "win32"), "/mnt/d/x/y.png");
  assert.equal(P.sessionPath("/Users/me/Library/AXA/picks/p.png", "darwin"), "/Users/me/Library/AXA/picks/p.png");
  assert.equal(P.sessionPath("C:\\x.png", "linux"), "C:\\x.png");
});

test("loopbackUrl: only pages on this computer", () => {
  assert.equal(P.loopbackUrl("http://localhost:3320/room"), true);
  assert.equal(P.loopbackUrl("http://127.0.0.1:3391/"), true);
  for (const u of ["https://localhost:3320/", "http://example.com:3320/", "http://localhost/", "javascript:alert(1)", "http://localhost:3320/\"><x>", null]) assert.equal(P.loopbackUrl(u), false, String(u));
});

test("the picker source is one self-running expression", () => {
  assert.match(P.PICKER_SOURCE, /^\(function picker\(\) \{[\s\S]*\}\)\(\)$/);
  assert.doesNotThrow(() => new Function(`return ${P.PICKER_SOURCE.slice(0, -2)}`));
  assert.match(P.CANCEL_SOURCE, /__axaPickCancel/);
});
