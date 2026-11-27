// The live map shows agents interacting (docs/tasks/map-interact.md): fan-out, report-back, agent to agent arcs,
// session <-> commander packets in the gutter, link connectors and hand-offs, gates; reduced and off modes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { AMBIENT_MS, ARC_MS, END_MS, FRAME_MS, TRACE_MS, GATE_FLASH_MS, HOP_MS, REPORT_MS, RETURN_MS, SEND_MS, STAGGER_MS, arcCells, backAt, branchView, createAlive, fanSize, feedEvents, gateText, gateView, isMessage, lastReport, linkCells, messageTarget, observeSessions, reportLine, staggerBorn, travelRow, treeOrder } from "../src/tui/alive.mjs";
import { laneRows } from "../src/tui/lanes.mjs";
import { graphemes } from "../src/tui/width.mjs";

const plain = (s) => s.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "");
const T0 = 1_800_000_000_000;
const S = (id, status, o = {}) => ({ id, name: id, mode: "claude", alive: true, status, created: T0 - 3600_000, cwd: `/p/${id}`, ...o });
const cmd = () => ({ ...S("cmd", "ready"), mode: "axa" });
const H = (id, type, o = {}) => ({ id, type, status: "running", start: T0 - 1000, ...o });
const col = (row, i) => graphemes(plain(row))[i];
// a primed hub state, then the frame at `now`
function setup(sessions, { events = [], at = T0 } = {}) {
  const A = createAlive();
  laneRows({ sessions, motion: "full", question: () => "", mapHits: [], alive: A, act: { lanes: {} } }, 120, 16, at - 10_000); feedEvents(A, [], at - 10_000);
  if (events.length) feedEvents(A, events, at);
  return A;
}
const draw = (A, sessions, now, o = {}) => laneRows({ sessions, selId: o.selId ?? null, motion: o.motion || "full", question: () => "", mapHits: [], alive: A, links: o.links, act: { lanes: {} } }, o.cols || 120, o.rows || 16, now).map(plain);

test("fan-out: agents started together burst out a couple of frames apart; the lane says ⇉ N in parallel", () => {
  let f;
  const borns = [0, 0, 0, 10, 20].map((dt) => { const r = staggerBorn(f, T0 + dt); f = r.fan; return r.born; });
  assert.deepEqual(borns, [T0, T0 + STAGGER_MS, T0 + 2 * STAGGER_MS, T0 + 3 * STAGGER_MS, T0 + 4 * STAGGER_MS]);
  assert.equal(STAGGER_MS, 2 * FRAME_MS);
  assert.equal(staggerBorn(f, T0 + 60_000).born, T0 + 60_000, "a later start is its own burst");
  // five review agents appear in one poll
  const names = ["resources", "design", "usability", "security", "quality"];
  const base = S("browser", "working", { helpers: [] });
  const A = setup([cmd(), base]);
  const five = { ...base, helpers: names.map((n, i) => H(`r${i}`, `x:${n}`, { start: T0 + i * 300 })) };
  observeSessions(A, [cmd(), five], T0);
  assert.deepEqual(names.map((_, i) => A.agents.get(`browser:r${i}`).born - T0), [0, 1, 2, 3, 4].map((k) => k * STAGGER_MS));
  assert.equal(fanSize(five.helpers), 5);
  assert.equal(fanSize([H("a", "x", { start: 1 }), H("b", "x", { start: 60_000 })]), 1, "far apart: not a fan-out");
  assert.equal(fanSize([H("a", "x", { start: 1 }), H("b", "x", { start: 2, status: "done" })]), 1, "only running ones");
  const rows = draw(A, [cmd(), five], T0 + 1000);
  assert.match(rows[1], /⇉ 5 in parallel/);
  // half a frame in, only the first branch has started growing
  const early = draw(A, [cmd(), five], T0 + STAGGER_MS * 1.5);
  const runs = early.slice(2, 7).map((r) => (r.match(/─/g) || []).length);
  assert.ok(runs[0] > runs[1] && runs.at(-1) === 0, `staggered: ${runs}`);
});

test("report-back: ✓ runs up the branch to its lane, the lane reads ← name: done, then the branch folds; a failure sends ✗", () => {
  // the packet's path: from the far end of the branch to the tee (-1), then gone
  const path = [];
  for (let dt = 0; dt < RETURN_MS; dt += 40) path.push(backAt(dt, 8));
  assert.equal(path[0], 7); assert.equal(path.at(-1), -1);
  for (let i = 1; i < path.length; i++) assert.ok(path[i] <= path[i - 1], "it only moves toward the lane");
  assert.equal(backAt(RETURN_MS, 8), null);
  assert.equal(branchView({ born: 0, ended: T0, failed: true }, T0 + 1, 8).mark, "fail");
  assert.equal(reportLine({ type: "x:security", report: "Found 2 issues: an unescaped query and a token in logs" }, false), "← security: done · Found 2 issues: an unescaped query…");
  assert.equal(reportLine({ type: "design", report: "done" }, false), "← design: done");
  assert.equal(reportLine({ type: "usability" }, true), "← usability: failed");
  // drawn
  const a = S("browser", "working", { doing: "fixing", helpers: [H("s1", "x:security"), H("d1", "x:design")] });
  const A = setup([cmd(), a]);
  const fin = { ...a, helpers: [{ ...H("s1", "x:security"), status: "done", report: "2 issues" }, { ...H("d1", "x:design"), status: "failed" }] };
  observeSessions(A, [cmd(), fin], T0);
  const r0 = draw(A, [cmd(), fin], T0 + 5);
  assert.match(r0[2], /─✓─ ✓ security/, "the ✓ leaves from the agent's mark");
  assert.match(r0[3], /─✗─ ✗ design/, "a failure sends a red ✗");
  const r1 = draw(A, [cmd(), fin], T0 + RETURN_MS - 5);
  assert.equal(col(r1[2], 1), "✓", "arrived at the lane");
  assert.equal(lastReport(A, "browser", T0 + 10).h.id, "s1", "the latest (by end time) one speaks");
  assert.match(draw(A, [cmd(), fin], T0 + 100)[1], /← (security: done · 2 issues|design: failed)/);
  assert.doesNotMatch(draw(A, [cmd(), fin], T0 + REPORT_MS + 10)[1], /←/, "then its own text again");
  assert.equal(draw(A, [cmd(), fin], T0 + END_MS + 10).filter((r) => /^ [├└]/.test(r)).length, 0, "folded");
});

test("agent to agent: an arc between the two rows with a packet along it; sub-agents hang one level deeper", () => {
  assert.deepEqual([...arcCells(2, 5)], [[2, "╮"], [3, "│"], [4, "│"], [5, "╯"]]);
  assert.deepEqual([...arcCells(5, 2)], [...arcCells(2, 5)], "either way");
  assert.equal(arcCells(3, 3).size, 0);
  assert.ok(isMessage("SendMessage")); assert.equal(messageTarget({ summary: '{"to":"design","message":"check the contrast"}' }), "design");
  const tree = treeOrder([{ h: { id: "a" } }, { h: { id: "c", parent: "b" } }, { h: { id: "b" } }, { h: { id: "d", parent: "a" } }]);
  assert.deepEqual(tree.map(({ b, depth }) => `${b.h.id}${depth}`), ["a0", "d1", "b0", "c1"]);
  const a = S("browser", "working", { helpers: [H("s1", "x:security"), H("e1", "Explore", { parent: "s1" }), H("d1", "x:design")] });
  const A = setup([cmd(), a], { events: [{ ts: T0, terminal: "browser", event: "PreToolUse", tool: "SendMessage", agent_id: "s1", summary: '{"to":"design","message":"the login form"}' }] });
  const rows = draw(A, [cmd(), a], T0 + ARC_MS / 2);
  assert.match(rows[2], /^ ├[─•·●]+[╮•·●│] \S security/);
  assert.match(rows[3], /^ │ ╰─+[│•·●] \S Explore/, "the sub-agent: one level deeper, under its parent; the arc passes");
  assert.match(rows[4], /^ ╰─+[╯•·●] \S design/);
  const ac = graphemes(rows[2]).indexOf("s", 4) - 4; // (the arc's column: just left of the marks, "─╮ ✻ security")
  assert.ok([2, 3, 4].some((y) => col(rows[y], ac) === "●"), `a packet on the arc: ${[2, 3, 4].map((y) => col(rows[y], ac)).join("")}`);
  // it traces itself in from the sender (security) and out the same way
  const arcAt = (now) => { const r = draw(A, [cmd(), a], now); return [2, 3, 4].map((y) => col(r[y], ac)).join(""); };
  assert.match(arcAt(T0 + TRACE_MS * 0.5), /^[╮●•·][│●•·]─$/, "half drawn, from security down (its packet setting off)");
  assert.match(arcAt(T0 + ARC_MS - TRACE_MS * 0.5), /^─[│●•·]╯$/, "going: security's end first");
  assert.equal([2, 3, 4].map((y) => col(rows[y], ac + 2)).join(""), rows.slice(2, 5).map((r) => col(r, ac + 2)).join(""), "marks line up");
  assert.doesNotMatch(draw(A, [cmd(), a], T0 + ARC_MS + 1).join("\n"), /╮|╯/, "brief: gone after");
  // the packet's place over time, top to bottom and back
  assert.equal(travelRow(T0, T0, 2, 6, 1000), 2); assert.equal(travelRow(T0, T0 + 999, 2, 6, 1000), 6); assert.equal(travelRow(T0, T0 + 999, 6, 2, 1000), 2);
  assert.equal(travelRow(T0, T0 + 1000, 2, 6, 1000), null);
});

test("gutter: a send traces a line down from AXA, a packet glides along it, then the line goes from AXA's end; reports run up", () => {
  const ss = [cmd(), S("a", "working"), S("b", "working"), S("c", "working"), S("d", "working")];
  const A = setup(ss, { events: [{ ts: T0, terminal: "cmd", event: "PreToolUse", tool: "mcp__plugin_axa_terminals__send_to_session", summary: '{"id":"d","text":"go"}' }] });
  const g = (now) => draw(A, ss, now).slice(0, 5).map((r) => col(r, 0));
  const lineAt = (now) => g(now).flatMap((c, y) => (c !== " " ? [y] : []));
  assert.deepEqual(lineAt(T0 + TRACE_MS * 0.5), [0, 1, 2], "tracing in from AXA's row");
  const mid = g(T0 + SEND_MS / 2);
  assert.equal(mid[0], "╭"); assert.equal(mid[4], "╰", "rounded ends");
  assert.ok(mid.slice(1, 4).includes("●"), `a packet on it: ${mid.join("")}`);
  // the packet only moves toward the target, on the clock
  const heads = [0.3, 0.4, 0.5, 0.6, 0.7].map((f) => g(T0 + f * SEND_MS).indexOf("●"));
  for (let i = 1; i < heads.length; i++) assert.ok(heads[i] >= heads[i - 1], `down: ${heads}`);
  assert.deepEqual(lineAt(T0 + SEND_MS - TRACE_MS * 0.5), [2, 3, 4], "tracing out: AXA's end goes first");
  assert.deepEqual(lineAt(T0 + SEND_MS), []);
  // a session finishing: one up to AXA (and needs-you: amber); never the commander to itself
  const done = ss.map((s) => (s.id === "d" ? { ...s, status: "done" } : s));
  observeSessions(A, done, T0 + 5000);
  assert.deepEqual(A.ups.map((u) => [u.from, u.kind]), [["d", "done"]]);
  const dRow = draw(A, done, T0 + 5000).findIndex((r) => / d /.test(r));
  assert.deepEqual(draw(A, done, T0 + 5000 + TRACE_MS * 0.2).map((r) => col(r, 0)).flatMap((c, y) => (c !== " " ? [y] : [])), [dRow], "it starts at d's row");
  const ups = [0.3, 0.45, 0.6].map((f) => draw(A, done, T0 + 5000 + f * SEND_MS).map((r) => col(r, 0)).indexOf("●"));
  for (let i = 1; i < ups.length; i++) assert.ok(ups[i] <= ups[i - 1] && ups[i] >= 0, `up: ${ups}`);
  const B = setup(ss);
  observeSessions(B, [cmd(), S("a", "waiting"), ...ss.slice(2)], T0);
  observeSessions(B, [{ ...cmd(), status: "done" }, S("a", "waiting"), ...ss.slice(2)], T0 + 1);
  assert.deepEqual(B.ups.map((u) => u.kind), ["wait"]);
});

test("links: a dotted line with rounded ends that draws itself in and out; a hand-off glides along it", () => {
  assert.deepEqual([...linkCells(1, 4)], [[1, "╭"], [2, "┊"], [3, "┊"], [4, "╰"]]);
  const ss = [cmd(), S("api", "done"), S("web", "working"), S("docs", "working")];
  const links = [{ id: "l1", from: "api", to: "web", created: T0 - 60_000 }];
  const A = setup(ss);
  const rows = draw(A, ss, T0, { links });
  const api = rows.findIndex((r) => /api/.test(r)), web = rows.findIndex((r) => /web/.test(r));
  const [lo, hi] = [Math.min(api, web), Math.max(api, web)];
  assert.ok(hi - lo >= 2, "a lane between them");
  // a new link draws itself in from its source (api), then stays
  const part = draw(A, ss, T0 + TRACE_MS * 0.4, { links }).map((r) => col(r, 0)).flatMap((c, y) => (c !== " " ? [y] : []));
  assert.ok(part.length > 0 && part.length < hi - lo + 1 && part.includes(api), `partly drawn, from api: ${part}`);
  const g = draw(A, ss, T0 + TRACE_MS, { links }).map((r) => col(r, 0));
  assert.equal(g[lo], "╭"); assert.equal(g[hi], "╰");
  for (let y = lo + 1; y < hi; y++) assert.equal(g[y], "┊");
  // two links that overlap: both ends of each show
  const two = [...links, { id: "l2", from: "docs", to: "cmd", created: 1 }];
  draw(A, ss, T0 + TRACE_MS + 1, { links: two });
  const g2 = draw(A, ss, T0 + 2 * TRACE_MS + 2, { links: two }).map((r) => col(r, 0));
  assert.equal(g2.filter((c) => c === "╭").length + g2.filter((c) => c === "╰").length, 4, g2.join(""));
  // a link that goes (fired long ago, failed, removed) draws itself out, then isn't there
  const t1 = T0 + 10_000;
  draw(A, ss, t1, { links: [] });
  const going = draw(A, ss, t1 + TRACE_MS * 0.5, { links: [] }).map((r) => col(r, 0)).filter((c) => /[╭╰┊]/.test(c)).length;
  assert.ok(going > 0 && going < 4, `drawing out: ${going}`);
  assert.ok(draw(A, ss, t1 + TRACE_MS + 1, { links: [] }).every((r) => !/[╭╰┊]/.test(col(r, 0))), "gone");
  const C = setup(ss);
  assert.ok(draw(C, ss, T0, { links: [{ ...links[0], failed: "closed" }] }).every((r) => !/[╭╰┊]/.test(col(r, 0))), "a failed link isn't drawn");
  assert.ok(draw(C, ss, T0, { links: [{ ...links[0], fired: T0 - 11 * 60_000 }] }).every((r) => !/[╭╰]/.test(col(r, 0))), "nor one that fired long ago");
  // reduced / off: drawn whole at once (no motion)
  const r0 = laneRows({ sessions: ss, motion: "off", question: () => "", mapHits: [], alive: createAlive(), links, act: { lanes: {} } }, 120, 16, T0).map(plain);
  assert.equal(col(r0[lo], 0), "╭");
  // it fires: a packet glides from api's lane to web's along the line
  const D = setup(ss);
  draw(D, ss, T0 - 5000, { links });
  feedEvents(D, [{ ts: T0, terminal: "web", event: "ChainFired", from: "api", to: "web" }], T0);
  const head = (now) => draw(D, ss, now, { links }).findIndex((r) => col(r, 0) === "●");
  const hs = [0.3, 0.45, 0.6, 0.75].map((f) => head(T0 + f * HOP_MS));
  assert.ok(hs.every((y) => y >= lo && y <= hi), `on the line: ${hs}`);
  assert.ok(api > web ? hs[0] >= hs.at(-1) : hs[0] <= hs.at(-1), `from api toward web: ${hs}`);
  assert.equal(head(T0 + HOP_MS), -1);
});

test("gates: ◫ while the verify or review gate runs; a green flash passes, amber sends back", () => {
  assert.deepEqual(gateView({ kind: "review", at: 1 }, null, T0), { state: "running", kind: "review", t: 0 });
  assert.deepEqual(gateView({ kind: "review", at: 1, result: "pass" }, { result: "pass", kind: "review", at: T0 }, T0 + GATE_FLASH_MS / 2), { state: "pass", kind: "review", t: 0.5 });
  assert.equal(gateView({ kind: "review", at: 1, result: "pass" }, { result: "pass", kind: "review", at: T0 }, T0 + GATE_FLASH_MS), null, "then gone");
  assert.equal(gateView({ kind: "review", at: 1, result: "pass" }, null, T0), null, "an old result: nothing");
  assert.equal(gateText({ state: "running", kind: "review" }, "Updated the README."), "◫ review gate · Updated the README.");
  assert.equal(gateText({ state: "running", kind: "verify" }, "verify gate: checking its work before reporting"), "◫ verify gate: checking its work before reporting");
  assert.equal(gateText({ state: "back", kind: "review" }, ""), "◫ review gate: sent back");
  assert.equal(gateText({ state: "pass", kind: "verify" }, ""), "◫ verify gate passed");
  // seen by the hub: a verify gate starting is a send-back (amber); its pass flashes green
  const s0 = S("api", "done", { last_report: "Done." });
  const A = setup([cmd(), s0]);
  const v1 = { ...s0, status: "working", doing: "verify gate: checking its work before reporting", gate: { kind: "verify", at: T0 } };
  observeSessions(A, [cmd(), v1], T0);
  assert.deepEqual(A.gateFlash.get("api"), { result: "back", kind: "verify", at: T0 });
  assert.match(draw(A, [cmd(), v1], T0 + GATE_FLASH_MS + 1)[1], /◫ verify gate: checking its work/);
  const v2 = { ...s0, gate: { kind: "verify", at: T0, result: "pass", end: T0 + 5000 } };
  observeSessions(A, [cmd(), v2], T0 + 5000);
  assert.equal(A.gateFlash.get("api").result, "pass");
  assert.match(draw(A, [cmd(), v2], T0 + 5100)[1], /◫ verify gate passed/);
  assert.doesNotMatch(draw(A, [cmd(), v2], T0 + 5000 + GATE_FLASH_MS + 100)[1], /◫/);
  const r1 = { ...s0, gate: { kind: "review", at: T0 + 9000 } };
  observeSessions(A, [cmd(), r1], T0 + 9000);
  assert.match(draw(A, [cmd(), r1], T0 + 9100)[1], /◫ review gate · Done\./);
  assert.doesNotMatch(draw(A, [cmd(), { ...r1, status: "waiting", doing: "Bash: npm publish" }], T0 + 9200)[1], /◫/, "needs you: its question comes first");
  observeSessions(A, [cmd(), { ...r1, gate: { ...r1.gate, result: "back", end: 1 } }], T0 + 20_000);
  assert.equal(A.gateFlash.get("api").result, "back");
});

test("reduced keeps colour only (no packets, arcs or dots); off keeps everything still", () => {
  const a = S("browser", "working", { helpers: [H("s1", "x:security"), H("d1", "x:design")], gate: { kind: "review", at: 1 } });
  const ss = [cmd(), a, S("b", "working")];
  const events = [{ ts: T0, terminal: "browser", event: "PreToolUse", tool: "SendMessage", agent_id: "s1", summary: '{"to":"d1"}' }, { ts: T0, terminal: "b", event: "ChainFired", from: "browser", to: "b" }];
  const links = [{ id: "l", from: "browser", to: "b", created: 1 }];
  for (const motion of ["reduced", "off"]) {
    const A = setup(ss, { events });
    const fin = [cmd(), { ...a, helpers: [{ ...H("s1", "x:security"), status: "done" }, H("d1", "x:design")] }, S("b", "done")];
    observeSessions(A, fin, T0);
    const ctx = { sessions: fin, selId: null, motion, question: () => "", mapHits: [], alive: A, links, act: { lanes: {} } };
    const rows = laneRows(ctx, 120, 12, T0 + ARC_MS / 3).map(plain);
    assert.ok(!rows.some((r) => r.includes("•")), `${motion}: no packets or dots`);
    assert.ok(!rows.some((r) => /[╮╯]/.test(r)), `${motion}: no arcs`);
    assert.ok(rows.some((r) => col(r, 0) === "┊" || col(r, 0) === "╭"), `${motion}: the link connector stays (it's not motion)`);
    assert.match(rows[1], /◫ review gate/, `${motion}: the gate shows`);
    const still = laneRows({ ...ctx, mapHits: [] }, 120, 12, T0 + ARC_MS / 3 + 500).map(plain);
    if (motion === "off") { assert.deepEqual(still, rows, "off: two frames apart, the same"); assert.equal(ctx.anim, false); }
  }
});

test("the clock: ambient motion only (breathing, shimmer, pulses) ticks slower; anything travelling at full rate", () => {
  const ss = [cmd(), S("a", "working", { doing: "npm test" })];
  const A = setup(ss);
  const ctx = { sessions: ss, motion: "full", question: () => "", mapHits: [], alive: A, act: { lanes: {} } };
  const t1 = Math.ceil((T0 + 5000) / AMBIENT_MS) * AMBIENT_MS + 1; // just after an ambient tick
  const r1 = laneRows(ctx, 120, 8, t1);
  assert.ok(ctx.next >= AMBIENT_MS - 1 && ctx.anim, `the next ambient tick: ${ctx.next}`);
  assert.deepEqual(laneRows({ ...ctx, mapHits: [] }, 120, 8, t1 + AMBIENT_MS - 5), r1, "between ticks the rows don't change");
  assert.notDeepEqual(laneRows({ ...ctx, mapHits: [] }, 120, 8, t1 + 3 * AMBIENT_MS), r1, "a few ticks on, they breathe");
  feedEvents(A, [{ ts: T0 + 5000, terminal: "a", event: "PreToolUse", tool: "Read" }], T0 + 5000);
  const c2 = { ...ctx, mapHits: [] };
  laneRows(c2, 120, 8, T0 + 5010);
  assert.equal(c2.next, FRAME_MS, "a packet flying: full rate");
});
