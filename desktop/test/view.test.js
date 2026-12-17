"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const V = require("../lib/view.js");

const projects = [{ name: "api", path: "/h/p/api" }, { name: "web", path: "/h/p/web" }];

test("status words and dots", () => {
  assert.deepEqual(V.statusInfo({ id: "a", status: "waiting" }), { key: "needs", label: "Needs you" });
  assert.deepEqual(V.statusInfo({ id: "a", status: "working" }), { key: "working", label: "Working" });
  assert.deepEqual(V.statusInfo({ id: "a", status: "failed" }), { key: "failed", label: "Failed" });
  assert.deepEqual(V.statusInfo({ id: "a", status: "working", alive: false }), { key: "exited", label: "Ended" });
});

test("relative times", () => {
  const now = 1_000_000_000_000;
  assert.equal(V.relTime(now - 10_000, now), "now");
  assert.equal(V.relTime(now - 5 * 60_000, now), "5m");
  assert.equal(V.relTime(now - 3 * 3600_000, now), "3h");
  assert.equal(V.relTime(now - 2 * 86400_000, now), "2d");
  assert.equal(V.relTime(undefined, now), "");
});

test("a session's project: a known project (worktrees count), else its folder", () => {
  assert.equal(V.projectOf({ id: "a", cwd: "/h/p/api" }, projects), "api");
  assert.equal(V.projectOf({ id: "a", cwd: "/h/p/api/.claude/worktrees/x", worktree: { repo: "/h/p/web" } }, projects), "web");
  assert.equal(V.projectOf({ id: "a", cwd: "/h/p/api/sub" }, projects), "api");
  assert.equal(V.projectOf({ id: "a", cwd: "/h/other" }, projects), "other");
  assert.equal(V.projectOf({ id: "a", cwd: "/h", mode: "axa" }, projects), "");
});

test("recents: no commander, needs-you first, then newest; search and project filters", () => {
  const ss = [
    { id: "c", mode: "axa", name: "AXA", last_event_at: 9 },
    { id: "a", name: "old", cwd: "/h/p/api", status: "done", last_event_at: 1 },
    { id: "b", name: "new", cwd: "/h/p/web", status: "working", last_event_at: 5 },
    { id: "w", name: "waits", cwd: "/h/p/api", status: "waiting", last_event_at: 2 },
  ];
  assert.deepEqual(V.recents(ss, { projects }).map((s) => s.id), ["w", "b", "a"]);
  assert.deepEqual(V.recents(ss, { projects, project: "api" }).map((s) => s.id), ["w", "a"]);
  assert.deepEqual(V.recents(ss, { projects, q: "NEW" }).map((s) => s.id), ["b"]);
  assert.equal(V.commander(ss)?.id, "c");
  assert.equal(V.commander([{ id: "c", mode: "axa", alive: false }]), null);
});

test("the proposed transcript becomes messages, thinking, and grouped tool steps", () => {
  const items = V.fromTranscript([
    { type: "user", text: "hi", at: 1 },
    { type: "thinking", text: "hmm", at: 2 },
    { type: "tool", tool: "Read", summary: "a.ts", at: 3 },
    { type: "tool", tool: "Read", summary: "b.ts", at: 4 },
    { type: "tool", tool: "Bash", summary: "npm test", result: "ok", at: 5 },
    { type: "assistant", text: "done", at: 6 },
    { type: "assistant", text: "   " },
    { type: "weird" }, null,
  ]);
  assert.deepEqual(items.map((i) => i.kind), ["user", "thinking", "tools", "assistant"]);
  const tools = /** @type {any} */ (items[2]);
  assert.equal(tools.steps.length, 3);
  assert.equal(V.stepsSummary(tools.steps), "Read 2 files · Ran 1 command");
});

test("today's hub: chat messages merged with this session's tool events, by time", () => {
  const items = V.fromMessagesAndEvents(
    [{ role: "you", text: "go", at: 10 }, { role: "claude", text: "done", at: 40 }],
    [
      { ts: 20, event: "PreToolUse", terminal: "t1", tool: "Edit", summary: "x.ts" },
      { ts: 25, event: "PreToolUse", terminal: "t2", tool: "Edit", summary: "other session" },
      { ts: 30, event: "PostToolUse", terminal: "t1", tool: "Edit" },
      { ts: 35, event: "PreToolUse", terminal: "t1", tool: "Bash", summary: "npm test" },
    ],
    "t1",
  );
  assert.deepEqual(items.map((i) => i.kind), ["user", "tools", "assistant"]);
  assert.deepEqual(/** @type {any} */ (items[1]).steps.map((/** @type {any} */ s) => s.summary), ["x.ts", "npm test"]);
});

test("mergeMessages keeps every message seen once, in time order, the newest when capped", () => {
  const a = [{ role: "you", text: "one", at: 1 }, { role: "claude", text: "two", at: 2 }];
  const b = [{ role: "claude", text: "two", at: 2 }, { role: "you", text: "three", at: 3 }];
  assert.deepEqual(V.mergeMessages(a, b).map((m) => m.text), ["one", "two", "three"]);
  assert.deepEqual(V.mergeMessages(b, a).map((m) => m.text), ["one", "two", "three"]);
  assert.deepEqual(V.mergeMessages(a, b, 2).map((m) => m.text), ["two", "three"]);
  assert.deepEqual(V.mergeMessages(null, [null, { text: "x" }]).map((m) => m.text), ["x"]);
});
