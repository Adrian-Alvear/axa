"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createBridge, followEvents, readable } = require("../lib/bridge.js");
const { createDemoHub } = require("../scripts/demo-hub.js");

test("the page may read only the allowlisted, read-only paths", () => {
  for (const p of ["/api/terms", "/api/projects", "/api/usage", "/api/terms/t3/diff", "/api/terms/t3/screen?lines=60", "/api/terms/t3/transcript", "/api/chats/0f9c2c1e-aaaa-4bbb-8ccc-123456789abc/messages?limit=50", "/api/notifications?since=123"]) assert.ok(readable(p), p);
  for (const p of ["/api/terms/t3/input", "/api/notifications/clear", "/api/terms/../x", "/events", "http://evil/api/terms", "/api/terms?x=1", "/api/terms/t3/screen?lines=60&x=1", "/roster", 42, null]) assert.ok(!readable(p), String(p));
});

test("bad ids, texts and answers are refused before anything is sent", async () => {
  let calls = 0;
  const b = createBridge({ hub: () => "http://localhost:1", token: () => "t".repeat(48), fetch: /** @type {any} */ (async () => { calls++; return { ok: true, status: 200, json: async () => ({}) }; }) });
  assert.equal((await b.send("../x", "hi")).status, 400);
  assert.equal((await b.send("t1", "   ")).status, 400);
  assert.equal((await b.send("t1", "x".repeat(100_001))).status, 400);
  assert.equal((await b.answer("t1", 0, "Yes")).status, 400);
  assert.equal((await b.answer("t1", 1.5, "Yes")).status, 400);
  assert.equal((await b.start({ mode: "shell" })).status, 400);
  assert.equal((await b.get("/api/terms/t1/input")).status, 400);
  assert.equal(calls, 0);
});

test("against the demo hub: read, send to the commander, answer a needs-you prompt", async () => {
  const h = await createDemoHub();
  const b = createBridge({ hub: () => `http://localhost:${h.port}`, token: () => h.token });
  try {
    const terms = await b.get("/api/terms");
    assert.ok(terms.ok && terms.data.length === 6);
    const t3 = terms.data.find((/** @type {any} */ s) => s.id === "t3");
    assert.equal(t3.status, "waiting");
    // a message can't go to a session that waits on a prompt
    assert.equal((await b.send("t3", "hello")).status, 409);
    // a stale option is refused; the right one is accepted
    assert.equal((await b.answer("t3", 1, "Sure")).status, 409);
    const a = await b.answer("t3", 1, "Yes");
    assert.ok(a.ok, JSON.stringify(a));
    const after = await b.get("/api/terms");
    assert.equal(after.data.find((/** @type {any} */ s) => s.id === "t3").status, "working");
    // the commander gets the message and starts working on it
    assert.ok((await b.send("t1", "start a fix session for billing")).ok);
    const tr = await b.get("/api/terms/t1/transcript");
    assert.equal(tr.data.at(-1).text, "start a fix session for billing");
    // a wrong token is "locked", with the hub's words and no token in it
    const bad = createBridge({ hub: () => `http://localhost:${h.port}`, token: () => "z".repeat(48) });
    const r = await bad.get("/api/terms");
    assert.deepEqual(r, { ok: false, status: 401, error: "locked" });
  } finally { await h.close(); }
});

test("answering needs the user-client header: the demo hub refuses an answer without it", async () => {
  const h = await createDemoHub();
  try {
    const r = await fetch(`http://localhost:${h.port}/api/terms/t3/answer`, { method: "POST", headers: { cookie: `axa_token=${h.token}`, "content-type": "application/json" }, body: JSON.stringify({ n: 1, label: "Yes" }) });
    assert.equal(r.status, 403);
  } finally { await h.close(); }
});

test("followEvents delivers the history, then live events", async () => {
  const h = await createDemoHub();
  const b = createBridge({ hub: () => `http://localhost:${h.port}`, token: () => h.token });
  /** @type {any[]} */
  const got = [];
  let history = null;
  const stop = followEvents({ hub: () => `http://localhost:${h.port}`, token: () => h.token, onEvent: (e) => got.push(e), onHistory: (l) => { history = l; } });
  try {
    for (let i = 0; i < 40 && history === null; i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(Array.isArray(history));
    await b.send("t4", "one more thing");
    for (let i = 0; i < 60 && !got.some((e) => e.event === "PreToolUse" && e.terminal === "t4"); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(got.some((e) => e.event === "PreToolUse" && e.terminal === "t4"));
  } finally { stop(); await h.close(); }
});
