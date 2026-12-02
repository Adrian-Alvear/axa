// How agents and sessions interact on the map (docs/tasks/map-interact.md), the pure parts: the fan-out stagger,
// the report-back path and words, messages between agents, sub-agents in tree order, gate states and flashes,
// and the clock's two rates. (Drawn on the map: mission.test.mjs.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { AMBIENT_MS, FRAME_MS, GATE_FLASH_MS, RETURN_MS, STAGGER_MS, backAt, branchView, createAlive, fanSize, feedEvents, gateText, gateView, isMessage, messageTarget, observeSessions, reportLine, staggerBorn, treeOrder } from "../src/tui/alive.mjs";
import { missionRows } from "../src/tui/mission.mjs";

const T0 = 1_800_000_000_000;
const S = (id, status, o = {}) => ({ id, name: id, mode: "claude", alive: true, status, created: T0 - 3600_000, cwd: `/p/${id}`, ...o });
const cmd = () => ({ ...S("cmd", "ready"), mode: "axa" });
const H = (id, type, o = {}) => ({ id, type, status: "running", start: T0 - 1000, ...o });

test("fan-out: agents started together burst out a couple of frames apart; how many run in parallel", () => {
  let f;
  const borns = [0, 0, 0, 10, 20].map((dt) => { const r = staggerBorn(f, T0 + dt); f = r.fan; return r.born; });
  assert.deepEqual(borns, [T0, T0 + STAGGER_MS, T0 + 2 * STAGGER_MS, T0 + 3 * STAGGER_MS, T0 + 4 * STAGGER_MS]);
  assert.equal(STAGGER_MS, 2 * FRAME_MS);
  assert.equal(staggerBorn(f, T0 + 60_000).born, T0 + 60_000, "a later start is its own burst");
  assert.equal(fanSize(["a", "b", "c", "d", "e"].map((id, i) => H(id, "x", { start: T0 + i * 300 }))), 5);
  assert.equal(fanSize([H("a", "x", { start: 1 }), H("b", "x", { start: 60_000 })]), 1, "far apart: not a fan-out");
  assert.equal(fanSize([H("a", "x", { start: 1 }), H("b", "x", { start: 2, status: "done" })]), 1, "only running ones");
  assert.equal(fanSize([H("a", "x", { start: 0 }), H("b", "x", { start: 0 })]), 0, "no start times: not known");
});

test("report-back: the ✓ runs from the agent's mark to its lane; a few words of the report; a failure says so", () => {
  const path = [];
  for (let dt = 0; dt < RETURN_MS; dt += 40) path.push(backAt(dt, 8));
  assert.equal(path[0], 7); assert.equal(path.at(-1), -1);
  for (let i = 1; i < path.length; i++) assert.ok(path[i] <= path[i - 1], "it only moves toward the lane");
  assert.equal(backAt(RETURN_MS, 8), null);
  assert.equal(branchView({ born: 0, ended: T0, failed: true }, T0 + 1, 8).mark, "fail");
  assert.equal(reportLine({ type: "x:security", report: "Found 2 issues: an unescaped query and a token in logs" }, false), "← security: done · Found 2 issues: an unescaped query…");
  assert.equal(reportLine({ type: "design", report: "done" }, false), "← design: done");
  assert.equal(reportLine({ type: "usability" }, true), "← usability: failed");
});

test("agent to agent: who a message went to; sub-agents right under the agent that started them", () => {
  assert.ok(isMessage("SendMessage") && isMessage("mcp__x__send_message") && !isMessage("Read"));
  assert.equal(messageTarget({ summary: '{"to":"design","message":"check the contrast"}' }), "design");
  assert.equal(messageTarget({ summary: "plain" }), "");
  const tree = treeOrder([{ h: { id: "a" } }, { h: { id: "c", parent: "b" } }, { h: { id: "b" } }, { h: { id: "d", parent: "a" } }]);
  assert.deepEqual(tree.map(({ b, depth }) => `${b.h.id}${depth}`), ["a0", "d1", "b0", "c1"]);
});

test("gates: running, then a green flash for a pass or amber for a send-back, as the hub sees them end", () => {
  assert.deepEqual(gateView({ kind: "review", at: 1 }, null, T0), { state: "running", kind: "review", t: 0 });
  assert.deepEqual(gateView({ kind: "review", at: 1, result: "pass" }, { result: "pass", kind: "review", at: T0 }, T0 + GATE_FLASH_MS / 2), { state: "pass", kind: "review", t: 0.5 });
  assert.equal(gateView({ kind: "review", at: 1, result: "pass" }, { result: "pass", kind: "review", at: T0 }, T0 + GATE_FLASH_MS), null, "then gone");
  assert.equal(gateView({ kind: "review", at: 1, result: "pass" }, null, T0), null, "an old result: nothing");
  assert.equal(gateText({ state: "running", kind: "review" }, "Updated the README."), "◫ review gate · Updated the README.");
  assert.equal(gateText({ state: "running", kind: "verify" }, "verify gate: checking its work before reporting"), "◫ verify gate: checking its work before reporting");
  assert.equal(gateText({ state: "back", kind: "review" }, ""), "◫ review gate: sent back");
  assert.equal(gateText({ state: "pass", kind: "verify" }, ""), "◫ verify gate passed");
  const s0 = S("api", "done", { last_report: "Done." });
  const A = createAlive();
  observeSessions(A, [cmd(), s0], T0 - 10_000);
  observeSessions(A, [cmd(), { ...s0, status: "working", gate: { kind: "verify", at: T0 } }], T0);
  assert.deepEqual(A.gateFlash.get("api"), { result: "back", kind: "verify", at: T0 }, "a verify gate starting sends the work back");
  observeSessions(A, [cmd(), { ...s0, gate: { kind: "verify", at: T0, result: "pass", end: T0 + 5000 } }], T0 + 5000);
  assert.equal(A.gateFlash.get("api").result, "pass");
  observeSessions(A, [cmd(), { ...s0, gate: { kind: "review", at: T0 + 9000 } }], T0 + 9000);
  observeSessions(A, [cmd(), { ...s0, gate: { kind: "review", at: T0 + 9000, result: "back", end: 1 } }], T0 + 20_000);
  assert.equal(A.gateFlash.get("api").result, "back");
  // a session's done or needs-you reports to AXA; the commander never to itself
  const B = createAlive();
  observeSessions(B, [cmd(), S("a", "working")], T0 - 1);
  observeSessions(B, [{ ...cmd(), status: "done" }, S("a", "waiting")], T0);
  assert.deepEqual(B.ups.map((u) => [u.from, u.kind]), [["a", "wait"]]);
});

test("the clock: ambient motion only (breathing, shimmer, pulses) ticks slower; anything travelling at full rate", () => {
  const ss = [cmd(), S("a", "working", { doing: "npm test" })];
  const A = createAlive();
  const ctx = () => ({ sessions: ss, motion: "full", question: () => "", mapHits: [], alive: A, act: { lanes: {}, events: [] } });
  missionRows(ctx(), 97, 8, T0 - 10_000); feedEvents(A, [], T0 - 10_000);
  const t1 = Math.ceil((T0 + 5000) / AMBIENT_MS) * AMBIENT_MS + 1; // just after an ambient tick
  const c1 = ctx(), r1 = missionRows(c1, 97, 8, t1);
  assert.ok(c1.next >= AMBIENT_MS - 1 && c1.anim, `the next ambient tick: ${c1.next}`);
  assert.deepEqual(missionRows(ctx(), 97, 8, t1 + AMBIENT_MS - 5), r1, "between ticks the rows don't change");
  feedEvents(A, [{ ts: t1, terminal: "a", event: "PreToolUse", tool: "Read" }], t1);
  const c2 = ctx();
  missionRows(c2, 97, 8, t1 + 10);
  assert.equal(c2.next, FRAME_MS, "a packet travelling: full rate");
});
