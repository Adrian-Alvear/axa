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

test("parseStatusLine reads the model, effort, context and limits from a session's status line", () => {
  const screen = "> fix it\n\n  ◆ Opus 5.5 medium · ctx ▰▰▱▱▱▱▱▱ 31% 125k/1.0M · 5h 22% used · week 71% used · resets 11:00 PM";
  const l = /** @type {any} */ (V.parseStatusLine(screen));
  assert.equal(l.model.id, "claude-opus-5-5");
  assert.equal(l.effort, "medium");
  assert.deepEqual(l.context, { pct: 31, used: 125000, max: 1000000 });
  assert.equal(l.five, 22); assert.equal(l.week, 71); assert.equal(l.resets, "11:00 PM");
  const w = /** @type {any} */ (V.parseStatusLine("  ◆ Sonnet 5.5 · ctx ▱▱▱▱▱▱▱▱ 0% 0/1.0M · week 38% used…"));
  assert.equal(w.model.name, "Sonnet 5.5"); assert.equal(w.effort, ""); assert.equal(w.five, null); assert.equal(w.week, 38);
  assert.equal(V.parseStatusLine("switch: Opus, Sonnet, Haiku, Fable, and effort"), null);
  assert.equal(V.parseStatusLine(""), null);
});

test("limitsOf fills the bars from the live hub's shape, the proposed one, the text, or a status line", () => {
  const live = { limits: { five_hour: { pct: 23, resets_at: 1797553800000 }, seven_day: { pct: 71, resets_at: 1797652800000 }, age_ms: 100 } };
  assert.deepEqual(V.limitsOf(live).map((x) => [x.key, x.used, x.resets]), [["five", 0.23, 1797553800000], ["week", 0.71, 1797652800000]]);
  assert.deepEqual(V.limitsOf({ limits: [{ label: "This 5-hour session", used: 0.41, resets: "in 2 h" }] }).map((x) => [x.key, x.used]), [["five", 0.41]]);
  assert.deepEqual(V.limitsOf({ limits: null, limits_text: "5h 23% · wk 71%" }).map((x) => x.used), [0.23, 0.71]);
  // stale (older than 6 h) and nothing else: no bars rather than empty ones
  assert.deepEqual(V.limitsOf({ limits: { five_hour: { pct: 5 }, age_ms: 7 * 3600_000 } }), []);
  assert.deepEqual(V.limitsOf(null), []);
  const line = V.parseStatusLine("◆ Opus 5.5 high · 5h 22% used · resets 11:00 PM");
  assert.deepEqual(V.limitsOf({}, line).map((x) => [x.key, x.used, x.resets]), [["five", 0.22, "11:00 PM"]]);
});

test("modelInfo knows the models the CLI accepts and names others readably", () => {
  assert.equal((/** @type {any} */ (V.modelInfo("claude-sonnet-5-5"))).name, "Sonnet 5.5");
  assert.equal((/** @type {any} */ (V.modelInfo("Fable 5.2"))).id, "claude-fable-5-2");
  assert.equal((/** @type {any} */ (V.modelInfo("claude-opus-4-1"))).name, "Opus 4.1");
  assert.equal((/** @type {any} */ (V.modelInfo("claude-haiku-5-5"))).effort, false);
  assert.equal(V.modelInfo(""), null);
});

test("teamGroups orders needs you, working, failed, done, idle, ended, and counts them", () => {
  const now = Date.UTC(2026, 11, 17, 12);
  const ss = [
    { id: "a", status: "working", cwd: "/p/web", last_event_at: now - 1000 },
    { id: "b", status: "waiting", cwd: "/p/web", last_event_at: now - 5000 },
    { id: "c", status: "done", cwd: "/p/api", last_report: "Shipped", last_event_at: now - 60_000 },
    { id: "d", status: "done", cwd: "/p/api", last_report: "old", last_event_at: now - 5 * 3600_000 },
    { id: "e", status: "working", cwd: "/p/api", last_event_at: now - 2000 },
    { id: "f", alive: false, status: "exited", cwd: "/p/api" },
  ];
  const { groups, counts } = /** @type {any} */ (V.teamGroups(ss, { now }));
  assert.deepEqual(groups.map((/** @type {any} */ g) => [g.key, g.sessions.map((/** @type {any} */ s) => s.id).join("")]), [["needs", "b"], ["working", "ae"], ["done", "c"], ["idle", "d"], ["exited", "f"]]);
  assert.equal(counts, "2 working · 1 needs you · 1 done · 1 idle");
  const web = /** @type {any} */ (V.teamGroups(ss, { now, project: "web" }));
  assert.equal(web.counts, "1 working · 1 needs you");
  assert.equal(V.dur(42_000), "42s"); assert.equal(V.dur(65 * 60_000), "1h 5m"); assert.equal(V.dur(4 * 60_000), "4m");
  assert.equal(V.tokensToday({ id: "x", usage: { days: { "2026-12-17": { input: 100, output: 20 } } } }, new Date(2026, 11, 17)), 120);
});

test("pickMessage puts the request first, then a precise reference to the element", () => {
  const m = V.pickMessage({ url: "http://localhost:3320/room", title: "Studio room", selector: "main > section.stage > button.cta", tag: "button", text: " Enter  the room ", role: "button", rect: { x: 24.4, y: 212, width: 189.6, height: 46 }, viewport: { width: 1280, height: 800 } }, "make this bigger", "/mnt/c/Users/me/AppData/Roaming/AXA/picks/p1.png");
  assert.deepEqual(m.split("\n"), [
    "make this bigger", "", "The element I mean (picked in AXA's preview):",
    '- Page: http://localhost:3320/room ("Studio room")', "- CSS selector: main > section.stage > button.cta",
    '- Element: <button> "Enter the room" (role: button)', "- Box: 190×46 px at x 24, y 212 in a 1280×800 viewport",
    "- Screenshot of it: /mnt/c/Users/me/AppData/Roaming/AXA/picks/p1.png",
  ]);
  assert.equal(V.pickMessage({ url: "u", selector: "s", tag: "div", rect: { x: 0, y: 0, width: 1, height: 1 } }, "").split("\n")[0], "Change this element.");
});
