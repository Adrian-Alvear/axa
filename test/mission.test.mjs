// The Control map, laid out like the web console's mission view (docs: the web-style task): AXA at the head,
// a line to each session's card, idle ones collapsed, the room filled; and the motion along those lines.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ARC_MS, END_MS, HOP_MS, REPORT_MS, SEND_MS, STAGGER_MS, createAlive, feedEvents, observeSessions } from "../src/tui/alive.mjs";
import { CARD_MIN_W, between, cardParts, isIdle, missionRows, partsFor, planMission, stepLabel, trunk } from "../src/tui/mission.mjs";
import { graphemes } from "../src/tui/width.mjs";
import { width } from "../src/tui/draw.mjs";

const plain = (s) => s.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "");
const T0 = 1_800_000_000_000, M = 60_000;
const S = (id, status, o = {}) => ({ id, name: id, mode: "claude", alive: true, status, cwd: `/p/${id}`, created: T0 - 30 * M, last_event_at: T0 - 3 * M, ...o });
const cmd = (o = {}) => ({ ...S("cmd", "ready"), mode: "axa", ...o });
const H = (id, type, o = {}) => ({ id, type, status: "running", start: T0 - 1000, ...o });
const col = (row, i) => graphemes(row)[i];
const ctxOf = (sessions, o = {}) => ({ sessions, selId: o.selId ?? null, motion: o.motion || "full", question: (c) => c.question, mapHits: [], alive: o.alive ?? null, links: o.links, act: o.act || { lanes: {}, events: [] } });
const draw = (sessions, cols, rows, now = T0, o = {}) => { const ctx = ctxOf(sessions, o); return { rows: missionRows(ctx, cols, rows, now).map(plain), ctx }; };
// a primed hub state (what was there at start doesn't animate)
function primed(sessions, at = T0) {
  const A = createAlive();
  missionRows(ctxOf(sessions, { alive: A }), 120, 30, at - 10_000);
  feedEvents(A, [], at - 10_000);
  return A;
}

test("layout: columns by width, cards to the shortest column, grown into the room, idle ones as rows or chips", () => {
  const card = (id, min, max, keep = false) => ({ id, min, max, keep });
  // a 60-wide panel (100x30): one column; 124 wide (200x55): two; never more columns than cards
  assert.equal(planMission([card("a", 2, 5), card("b", 2, 5)], [], 60, 20).ncol, 1);
  assert.equal(planMission([card("a", 2, 5), card("b", 2, 5)], [], 124, 30).ncol, 2);
  assert.equal(planMission([card("a", 2, 5)], [], 124, 30).ncol, 1);
  assert.equal(planMission(Array.from({ length: 6 }, (_, i) => card(`c${i}`, 2, 3)), [], 200, 40).ncol, 3, "at most 3");
  assert.ok(CARD_MIN_W * 2 <= 123);
  // cards go to the shortest column; they grow, in turn, into the room there is
  const p = planMission([card("a", 2, 10), card("b", 2, 3), card("c", 2, 3)], [], 124, 14);
  assert.deepEqual(p.columns.map((c) => c.map((x) => x.id)), [["a"], ["b", "c"]]);
  assert.equal(p.hubH, 2, "a hub row and the bus");
  assert.equal(p.columns[0][0].h, 10, "all it wants (room enough)");
  assert.deepEqual(p.columns[1].map((x) => x.h), [3, 3]);
  // short of rows: later cards shrink to their header first, then leave ("+N more"); the kept one never does
  const tight = planMission([card("a", 2, 6), card("b", 2, 6, true), card("c", 2, 6), card("d", 2, 6)], [], 60, 4);
  assert.ok(tight.columns[0].some((x) => x.id === "b"), "the selected card stays");
  assert.ok(tight.hidden.length >= 1 && tight.more[0] === tight.hidden.length);
  const used = tight.columns[0].reduce((n, x) => n + x.h, 0) + 1 + tight.hubH;
  assert.ok(used <= 4, `fits: ${used}`);
  assert.deepEqual(planMission([card("a", 2, 6), card("b", 2, 6)], [], 60, 5).columns[0].map((x) => x.h), [2, 2], "both stay, at their minimum");
  // idle sessions: a row each when they fit, else packed chips (at most a third of the panel)
  const roomy = planMission([card("a", 2, 3)], [{ id: "i1", w: 10 }, { id: "i2", w: 10 }], 60, 20);
  assert.deepEqual(roomy.shelf.list.map((x) => x.id), ["i1", "i2"]);
  const packed = planMission([card("a", 2, 30)], Array.from({ length: 8 }, (_, i) => ({ id: `i${i}`, w: 9 })), 60, 12);
  assert.equal(packed.shelf.list, null);
  assert.ok(packed.shelf.rows.length >= 1 && packed.shelf.rows.flat().every((c) => c.x + c.w <= 59));
  // what's left over (3 rows or more) is the activity feed: no big empty space below
  assert.ok(roomy.feed && roomy.feed.y + roomy.feed.h === 20);
  assert.equal(planMission([card("a", 2, 30)], [], 60, 12).feed, null, "a card that fills it all: no feed");
  // the parts of a card: what it's doing first, then agents, then the meta line, then recent steps
  const parts = cardParts({ agents: 2, meta: true, steps: 3 });
  assert.deepEqual(partsFor(parts, 3).map((x) => x.kind), ["doing", "agent"], "header + 2: doing and an agent");
  assert.deepEqual(partsFor(parts, 5).map((x) => x.kind), ["doing", "meta", "agent", "agent"]);
  assert.deepEqual(partsFor(parts, 1), []);
  assert.ok(isIdle(S("x", "done"), null) && !isIdle(S("x", "done"), "x") && !isIdle(S("x", "working"), null));
});

test("paths: from AXA along the bus and down the column into the card; card to card meets where the lines join", () => {
  const p = planMission([{ id: "a", min: 2, max: 2 }, { id: "b", min: 2, max: 2 }], [], 124, 20);
  const ta = trunk(p, 0, 2), tb = trunk(p, 1, 2);
  assert.deepEqual(ta, [[1, 1], [2, 1], [2, 2]], "down the first spine, into the card");
  assert.deepEqual(tb.slice(0, 3), [[1, 1], [1, 2], [1, 3]], "along the bus");
  assert.deepEqual(tb.at(-1), [2, p.colX[1] + 1]);
  const ab = between(ta, tb);
  assert.deepEqual(ab[0], [2, 2]); assert.deepEqual(ab.at(-1), tb.at(-1));
  assert.ok(!ab.slice(1).some(([y, x], i) => ab[i][0] === y && ab[i][1] === x), "no cell twice in a row");
});

test("drawn: AXA at the head, a card per active session, idle ones collapsed; every row exactly the panel's width", () => {
  const ss = [cmd({ status: "working", doing: "send to session" }), S("api", "working", { doing: "Edit · src/app.tsx", helpers: [H("b1", "axa:builder", { doing: "Edit · src/login.tsx" }), H("r1", "axa:reviewer")] }),
    S("billing", "waiting", { choices: { question: "deploy:preview?" }, wait_since: T0 - 2 * M }), S("etl", "failed", { error: "API Error: 529" }),
    S("docs", "done", { last_report: "Updated the README." }), S("golf", "ready")];
  for (const [w, h] of [[60, 16], [97, 24], [124, 33], [40, 10]]) {
    const { rows, ctx } = draw(ss, w, h, T0, { selId: "billing" });
    assert.equal(rows.length, h);
    for (const r of rows) assert.equal(width(r), w, `${w}x${h}: ${r}`);
    if (w >= 60) assert.match(rows[0], /AXA {2}WORKING {2}send to session/);
    assert.ok(ctx.mapHits.some((x) => x.id === "cmd") && ctx.mapHits.some((x) => x.id === "billing"));
  }
  const { rows, ctx } = draw(ss, 60, 20, T0, { selId: "billing" });
  const all = rows.join("\n");
  assert.match(all, /[├╰]─▲ billing .*NEEDS YOU/); assert.match(all, /deploy:preview\? {2}y yes · x no/, "the selected card's hint");
  assert.match(all, /[├╰]─. api .*WORKING/); assert.match(all, /Edit · src\/app\.tsx/);
  assert.match(all, /[├╰]─+ \S builder {2}Edit · src\/login\.tsx/, "its agents as branches in its card");
  assert.match(all, /[├╰]─ ✓ docs +Updated the README\./, "a finished one: a row of its own");
  assert.match(all, /[├╰]─ \S golf/);
  assert.ok(ctx.mapHits.some((x) => x.agent === "r1" && x.id === "api"), "each agent is clickable");
  // the order: what needs you first (the keyboard walks the same order)
  assert.ok(all.indexOf("billing") < all.indexOf("etl") && all.indexOf("etl") < all.indexOf("api"));
  // the lines: a spine from AXA down column 0 with rounded corners
  assert.equal(col(rows[1], 1), "├");
  // no sessions
  assert.match(draw([], 60, 6).rows[0], /No sessions yet/);
  assert.match(draw([cmd()], 60, 6).rows.join("\n"), /No sessions yet/);
});

test("drawn: few sessions fill the panel (idle rows and the latest activity); many collapse to chips and +N more", () => {
  const events = Array.from({ length: 30 }, (_, i) => ({ ts: T0 - (30 - i) * 10_000, terminal: i % 2 ? "api" : "docs", event: "PreToolUse", tool: "Read", summary: `f${i}.mjs` }));
  const quiet = [cmd(), S("api", "working", { doing: "npm test" }), S("docs", "done"), S("kiosk", "done"), S("golf", "ready")];
  const q = draw(quiet, 97, 24, T0, { act: { lanes: {}, events } }).rows;
  const empty = q.filter((r) => !r.trim()).length;
  assert.ok(empty <= 2, `quiet: ${empty} empty rows\n${q.join("\n")}`);
  assert.match(q.join("\n"), /recent ─+/);
  assert.match(q.join("\n"), /·\s+\d+[smh] Read · f\d+\.mjs/, "the working card's own recent steps");
  // the same step again and again reads once, with a count; the feed is newest first
  const again = Array.from({ length: 6 }, (_, i) => ({ ts: T0 - (10 - i) * 10_000, terminal: "api", event: "PreToolUse", tool: "Edit", summary: "src/app.mjs" }));
  const r = draw(quiet, 97, 24, T0, { act: { lanes: {}, events: [...again, { ts: T0 - 3600_000, terminal: "docs", event: "Stop", message: "old" }] } }).rows.join("\n");
  assert.match(r, /Edit · src\/app\.mjs ×6/);
  assert.ok(r.indexOf("finished: old") > r.lastIndexOf("Edit · src/app.mjs"), "older below newer");
  const many = [cmd(), ...Array.from({ length: 10 }, (_, i) => S(`w${i}`, "working", { doing: "x" })), ...Array.from({ length: 12 }, (_, i) => S(`d${i}`, "done"))];
  const m = draw(many, 60, 16).rows.join("\n");
  assert.match(m, /╰─ idle {2}✓ d0 3m {2}✓ d1 3m/, "idle ones packed as chips");
  const lots = [cmd(), ...Array.from({ length: 14 }, (_, i) => S(`w${i}`, "working", { doing: "x" })), ...Array.from({ length: 30 }, (_, i) => S(`d${i}`, "done"))];
  const l = draw(lots, 60, 16).rows.join("\n");
  assert.match(l, /\+\d+ more · ↑↓/, "cards that don't fit"); assert.match(l, /\+\d+ more/, "chips that don't fit");
  for (const r of draw(lots, 60, 16).rows) assert.equal(width(r), 60);
});

test("motion: a step glides along the card's strip as ● with its trail; agents' lines carry it too", () => {
  const ss = [cmd(), S("api", "working", { doing: "npm test", helpers: [H("h1", "x:builder", { doing: "Edit x" })] })];
  const A = primed(ss);
  feedEvents(A, [{ ts: T0, terminal: "api", event: "PreToolUse", tool: "Bash" }, { ts: T0 + 1, terminal: "api", agent_id: "h1", event: "PreToolUse", tool: "Read" }], T0);
  const rows = draw(ss, 97, 12, T0 + 300, { alive: A }).rows;
  assert.match(rows.find((r) => /api/.test(r)), /[•·]*●/, "on the strip");
  assert.match(rows.find((r) => /builder/.test(r)), /[├╰][─•·]*●/, "on the agent's line");
  for (const motion of ["reduced", "off"]) {
    const B = primed(ss);
    feedEvents(B, [{ ts: T0, terminal: "api", event: "PreToolUse", tool: "Bash" }], T0);
    const { rows: r2, ctx } = draw(ss, 97, 12, T0 + 300, { alive: B, motion });
    assert.doesNotMatch(r2.join("\n"), /[●•]/, `${motion}: no packets`);
    if (motion === "off") { assert.equal(ctx.next, null); assert.deepEqual(draw(ss, 97, 12, T0 + 900, { alive: B, motion }).rows, r2, "off: still"); }
  }
  // nothing working: nothing moves
  const idle = [cmd(), S("d", "done")];
  assert.equal(draw(idle, 60, 8, T0, { alive: primed(idle) }).ctx.anim, false);
});

test("motion: a send runs down AXA's line into the card; a done runs up; a link's hand-off runs card to card", () => {
  const ss = [cmd(), S("api", "working", { doing: "x" }), S("web", "working", { doing: "y" })];
  const A = primed(ss);
  feedEvents(A, [{ ts: T0, terminal: "cmd", event: "PreToolUse", tool: "mcp__plugin_axa_terminals__send_to_session", summary: '{"id":"web","text":"go"}' }], T0);
  const heads = [0.3, 0.45, 0.6, 0.75].map((f) => { const r = draw(ss, 60, 14, T0 + f * SEND_MS, { alive: A }).rows; const y = r.findIndex((row) => row.includes("●")); return y; });
  for (let i = 1; i < heads.length; i++) assert.ok(heads[i] >= heads[i - 1] && heads[i] >= 0, `down toward web: ${heads}`);
  const webRow = draw(ss, 60, 14, T0, { alive: A }).rows.findIndex((r) => /web/.test(r));
  assert.ok(heads.at(-1) <= webRow);
  assert.ok(!draw(ss, 60, 14, T0 + SEND_MS + 1, { alive: A }).rows.join("").includes("●"), "then gone");
  // web finishes: a report up to AXA
  const done = [cmd(), S("api", "working", { doing: "x" }), S("web", "done")];
  observeSessions(A, done, T0 + 5000);
  assert.deepEqual(A.ups.map((u) => [u.from, u.kind]), [["web", "done"]]);
  const ups = [0.3, 0.5, 0.7].map((f) => draw(done, 60, 14, T0 + 5000 + f * SEND_MS, { alive: A }).rows.findIndex((r) => r.includes("●")));
  for (let i = 1; i < ups.length; i++) assert.ok(ups[i] <= ups[i - 1] && ups[i] >= 0, `up: ${ups}`);
  // a link shows on the cards; when it fires, a packet runs from one card to the other
  const links = [{ id: "l", from: "api", to: "web", created: 1 }];
  const ln = draw(ss, 97, 14, T0, { links }).rows.join("\n");
  assert.match(ln, /⇢ web/); assert.match(ln, /⇠ api/);
  const B = primed(ss);
  feedEvents(B, [{ ts: T0, terminal: "web", event: "ChainFired", from: "api", to: "web" }], T0);
  const seen = new Set([0.2, 0.35, 0.5, 0.65].map((f) => draw(ss, 97, 14, T0 + f * HOP_MS, { alive: B }).rows.findIndex((r) => r.includes("●"))));
  assert.ok([...seen].every((y) => y >= 1) && seen.size >= 2, `it travels: ${[...seen]}`);
});

test("motion: fan-out staggers, report-back runs ✓ up the branch and the card reads ← name: done, arcs between agents", () => {
  const base = S("browser", "working", { doing: "fixing", helpers: [] });
  const A = primed([cmd(), base]);
  const five = { ...base, helpers: ["resources", "design", "usability", "security", "quality"].map((n, i) => H(`r${i}`, `x:${n}`, { start: T0 + i * 300 })) };
  observeSessions(A, [cmd(), five], T0);
  assert.deepEqual([0, 1, 2, 3, 4].map((i) => A.agents.get(`browser:r${i}`).born - T0), [0, 1, 2, 3, 4].map((k) => k * STAGGER_MS));
  assert.match(draw([cmd(), five], 97, 14, T0 + 2000, { alive: A }).rows.join("\n"), /⇉ 5 in parallel/);
  // report-back
  const two = { ...base, helpers: [H("s1", "x:security"), H("d1", "x:design")] };
  const B = primed([cmd(), two]);
  const fin = { ...two, helpers: [{ ...H("s1", "x:security"), status: "done", report: "2 issues" }, { ...H("d1", "x:design"), status: "failed" }] };
  observeSessions(B, [cmd(), fin], T0);
  const r0 = draw([cmd(), fin], 97, 14, T0 + 5, { alive: B }).rows.join("\n");
  assert.match(r0, /✓─ ✓ security/, "the ✓ leaves from the agent's mark"); assert.match(r0, /✗─ ✗ design/, "a failure: ✗");
  assert.match(draw([cmd(), fin], 97, 14, T0 + 100, { alive: B }).rows.join("\n"), /← (security: done · 2 issues|design: failed)/);
  assert.doesNotMatch(draw([cmd(), fin], 97, 14, T0 + REPORT_MS + 10, { alive: B }).rows.join("\n"), /←/);
  assert.ok(!/security|design/.test(draw([cmd(), fin], 97, 14, T0 + END_MS + REPORT_MS, { alive: B }).rows.join("\n")), "folded");
  // an arc between two agents of a card
  const three = { ...base, helpers: [H("s1", "x:security"), H("e1", "Explore", { parent: "s1" }), H("d1", "x:design")] };
  const C = primed([cmd(), three]);
  feedEvents(C, [{ ts: T0, terminal: "browser", event: "PreToolUse", tool: "SendMessage", agent_id: "s1", summary: '{"to":"design","message":"x"}' }], T0);
  const rows = draw([cmd(), three], 97, 14, T0 + ARC_MS / 2, { alive: C }).rows;
  const ys = [rows.findIndex((r) => /security/.test(r)), rows.findIndex((r) => /Explore/.test(r)), rows.findIndex((r) => /design/.test(r))];
  assert.ok(ys[0] < ys[1] && ys[1] < ys[2], "the sub-agent right under its parent");
  assert.match(rows[ys[1]], /│ ╰─+[│•·●] \S Explore/, "one level deeper; the arc passes");
  assert.match(rows[ys[0]], /[╮●] \S security/); assert.match(rows[ys[2]], /[╯●] \S design/, "the arc, just left of the marks");
  assert.ok(!/[╮╯]/.test(draw([cmd(), three], 97, 14, T0 + ARC_MS + 1, { alive: C }).rows.join("")), "then gone");
});

test("gates and words: ◫ while a gate runs; steps read as words; the commander's hub shows its heartbeat", () => {
  const g = draw([cmd(), S("api", "done", { last_report: "Done.", gate: { kind: "review", at: 1 } }), S("w", "working")], 97, 12, T0, { selId: "api" }).rows.join("\n");
  assert.match(g, /◫ review gate · Done\./, "a gated session opens as a card while selected");
  assert.equal(stepLabel({ tool: "mcp__plugin_axa_terminals__send_to_session", summary: "{}" }), "send to session (axa terminals)");
  assert.equal(stepLabel({ tool: "SendMessage", summary: '{"to":"r1","message":"hi"}' }, (id) => (id === "r1" ? "reviewer" : "")), "→ reviewer: hi");
  assert.equal(stepLabel({ tool: "Edit", summary: "src/app.mjs" }), "Edit · src/app.mjs");
  const hub = draw([cmd({ status: "working", created: T0 - 3600_000 }), S("a", "working")], 97, 8, T0, { act: { lanes: { cmd: [T0 - 30_000] }, events: [] } }).rows[0];
  assert.match(hub, /[╱╲]─*▏ $/, "the heartbeat at the right");
});

test("AXA's own agents: a card of its own while they run (or just finished), with the same motion, and in the feed", () => {
  const helpers = [H("x1", "general-purpose", { doing: "Grep · TODO" }), H("x2", "axa:reviewer", { doing: "Read · README.md" })];
  const quietCmd = cmd(), busyCmd = cmd({ helpers });
  const others = [S("api", "working", { doing: "npm test" })];
  // no agents: no AXA card (it's the head of the map already)
  assert.doesNotMatch(draw([quietCmd, ...others], 97, 16).rows.slice(1).join("\n"), /─. AXA /);
  const events = [{ ts: T0 - 20_000, terminal: "cmd", event: "PreToolUse", tool: "Agent", subagent_type: "general-purpose", summary: "Audit axa repo" },
    { ts: T0 - 10_000, terminal: "cmd", event: "PreToolUse", tool: "Grep", agent_id: "x1", summary: "TODO" }];
  const { rows, ctx } = draw([busyCmd, ...others], 97, 22, T0, { act: { lanes: {}, events } });
  const all = rows.join("\n");
  assert.match(all, /[├╰]─. AXA +.*standing by/, "AXA's card, first");
  assert.ok(all.indexOf(" AXA ", 10) < all.indexOf("api"));
  assert.match(all, /its agents at work/);
  assert.match(all, /[├╰]─+ \S general-purpose {2}Grep · TODO/);
  assert.match(all, /[├╰]─+ \S reviewer {2}Read · README\.md/);
  assert.ok(ctx.mapHits.some((h) => h.id === "cmd" && h.agent === "x2"), "each clickable");
  assert.match(all, /AXA +started general-purpose: Audit axa repo/, "the feed says it");
  assert.match(all, /AXA › general-purpose Grep · TODO/);
  // the motion: a new one grows (staggered), a step flies along its line, a finished one reports back and folds
  const A = primed([busyCmd, ...others]);
  const more = cmd({ helpers: [...helpers, H("x3", "Explore", { start: T0 })] });
  observeSessions(A, [more, ...others], T0);
  assert.equal(A.agents.get("cmd:x3").born, T0, "it grows from now");
  feedEvents(A, [{ ts: T0, terminal: "cmd", agent_id: "x1", event: "PreToolUse", tool: "Read" }], T0);
  assert.match(draw([more, ...others], 97, 22, T0 + 300, { alive: A }).rows.find((r) => /general-purpose/.test(r)), /[├╰][─•·]*●/);
  const fin = cmd({ helpers: [{ ...helpers[0], status: "done", report: "3 TODOs left" }, helpers[1], H("x3", "Explore", { start: T0 })] });
  observeSessions(A, [fin, ...others], T0 + 2000);
  assert.match(draw([fin, ...others], 97, 22, T0 + 2100, { alive: A }).rows.join("\n"), /← general-purpose: done · 3 TODOs left/);
  // all of them done and folded: the card goes
  const none = cmd({ helpers: helpers.map((h) => ({ ...h, status: "done" })) });
  observeSessions(A, [none, ...others], T0 + 3000);
  assert.doesNotMatch(draw([none, ...others], 97, 22, T0 + 3000 + END_MS + REPORT_MS + 100, { alive: A }).rows.slice(1).join("\n"), /─. AXA /);
});
