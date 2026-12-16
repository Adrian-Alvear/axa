"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const hubApi = require("../lib/hub.js");
const { createDemoHub } = require("../scripts/demo-hub.js");

test("only plain http loopback URLs are accepted as the hub", () => {
  assert.equal(hubApi.hubUrl(undefined), "http://localhost:4747");
  assert.equal(hubApi.hubUrl("http://127.0.0.1:4798/"), "http://127.0.0.1:4798");
  assert.equal(hubApi.hubUrl("http://example.com:4747"), null);
  assert.equal(hubApi.hubUrl("http://192.168.1.10:4747"), null);
  assert.equal(hubApi.hubUrl("https://localhost:4747"), null);
  assert.equal(hubApi.hubUrl("http://user:pw@localhost:4747"), null);
  assert.equal(hubApi.hubUrl("file:///etc/passwd"), null);
  assert.equal(hubApi.hubUrl("not a url"), null);
});

test("pages outside the hub's origin aren't kept in the app", () => {
  assert.equal(hubApi.isHubPage("http://localhost:4747/?x=1", "http://localhost:4747"), true);
  assert.equal(hubApi.isHubPage("http://localhost:4748/", "http://localhost:4747"), false);
  assert.equal(hubApi.isHubPage("https://github.com/", "http://localhost:4747"), false);
});

test("token places: WSL home through \\\\wsl.localhost on Windows; AXA_HOME elsewhere; overrides first", () => {
  assert.deepEqual(hubApi.tokenCandidates({ env: {}, platform: "win32", wsl: { distro: "Ubuntu", home: "/home/me" } }), ["\\\\wsl.localhost\\Ubuntu\\home\\me\\.axa\\console-token"]);
  assert.deepEqual(hubApi.tokenCandidates({ env: {}, platform: "win32", wsl: null }), []);
  assert.deepEqual(hubApi.tokenCandidates({ env: { AXA_HOME: "/x/axa" }, platform: "linux" }), ["/x/axa/console-token"]);
  assert.deepEqual(hubApi.tokenCandidates({ env: { AXA_DESKTOP_TOKEN_FILE: "/a" }, platform: "linux", config: { tokenFile: "/b" } }).slice(0, 2), ["/a", "/b"]);
});

test("findWsl reads the distro and home from wsl.exe (and gives up quietly)", async () => {
  assert.deepEqual(await hubApi.findWsl((_c, _a, cb) => cb(null, "Ubuntu\r\n/home/me\r\n")), { distro: "Ubuntu", home: "/home/me" });
  assert.equal(await hubApi.findWsl((_c, _a, cb) => cb(new Error("no wsl"), "")), null);
  assert.equal(await hubApi.findWsl((_c, _a, cb) => cb(null, "\n")), null);
});

test("readToken takes the first well-formed token and skips junk", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "axa-desktop-test-"));
  const junk = path.join(dir, "junk"), good = path.join(dir, "good");
  fs.writeFileSync(junk, "<html>not a token</html>");
  fs.writeFileSync(good, "a".repeat(48) + "\n");
  assert.equal(hubApi.readToken([path.join(dir, "missing"), junk, good]), "a".repeat(48));
  assert.equal(hubApi.readToken([junk]), "");
});

test("against a hub with the real access rules: online with the token, locked without, offline when down", async () => {
  const h = await createDemoHub();
  const url = `http://localhost:${h.port}`;
  try {
    const ok = await hubApi.readSessions(url, h.token);
    assert.equal(ok.state, "online");
    assert.equal(ok.state === "online" && ok.sessions.length, 6);
    const bad = await hubApi.readSessions(url, "b".repeat(48));
    assert.deepEqual(bad, { state: "locked", reason: "http-401" });
    assert.deepEqual(await hubApi.readSessions(url, ""), { state: "locked", reason: "no-token" });
    // what the client sent: GETs only
    assert.ok(h.requests.every((/** @type {any} */ r) => r.method === "GET"));
  } finally { await h.close(); }
  const down = await hubApi.readSessions(url, h.token);
  assert.deepEqual(down, { state: "offline", reason: "unreachable" });
});

test("the token never shows in what readSessions returns, even on failure", async () => {
  const secret = "s".repeat(48);
  const results = [
    await hubApi.readSessions("http://localhost:1", secret),
    await hubApi.readSessions("http://localhost:4747", secret, /** @type {any} */ (async () => { throw new Error(`boom ${secret}`); })),
    await hubApi.readSessions("http://localhost:4747", secret, /** @type {any} */ (async () => ({ status: 500, ok: false }))),
  ];
  for (const r of results) assert.ok(!JSON.stringify(r).includes(secret));
});
