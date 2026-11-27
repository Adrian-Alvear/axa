// Smoother, calmer motion: cubic easing, positions from the clock (a late frame shows things further along, never
// a stutter), packets with a fading trail, lines that trace themselves in and out, a slow flow along active lines,
// and frames where only the lanes move redrawing just the Live panel.
import { test } from "node:test";
import assert from "node:assert/strict";
import { AMBIENT_MS, FRAME_MS, PACKET_MS, PATH_MS, SLIDE_MS, TRACE_MS, TRAIL_MS, branchView, createAlive, easeInOutCubic, easeOutCubic, feedEvents, flowBand, linkSpan, observeLinks, observeSessions, packetPos, pathTrail, pathView, slideKey, trailCells } from "../src/tui/alive.mjs";
import { laneRows } from "../src/tui/lanes.mjs";
import { controlRows, liveRows } from "../src/tui/control.mjs";

const T0 = 1_800_000_000_000;
const plain = (s) => s.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "");

test("cubic easing: starts and lands gently, symmetric, monotonic", () => {
  assert.equal(easeInOutCubic(0), 0); assert.equal(easeInOutCubic(1), 1); assert.equal(easeInOutCubic(0.5), 0.5);
  assert.ok(easeInOutCubic(0.1) < 0.1 / 2, "a slow start");
  assert.ok(Math.abs(easeInOutCubic(0.3) + easeInOutCubic(0.7) - 1) < 1e-12, "symmetric");
  for (let t = 0; t < 1; t += 0.01) assert.ok(easeInOutCubic(t + 0.01) >= easeInOutCubic(t));
  assert.ok(easeOutCubic(0.2) > 0.4, "out: quick, then settling");
  assert.equal(easeInOutCubic(-1), 0); assert.equal(easeInOutCubic(2), 1);
  // slides and branches use it too
  const o = { idx: 4, from: 0, start: T0 };
  assert.equal(slideKey(o, T0 + SLIDE_MS / 2), 2);
  assert.ok(slideKey(o, T0 + SLIDE_MS * 0.1) < 0.4 * 0.1 * 4 + 0.1, "a slide starts gently");
  const g = [0.1, 0.5, 0.9].map((f) => branchView({ born: T0, ended: 0 }, T0 + f * 550, 20).run);
  assert.ok(g[0] <= 1 && g[1] === 10 && g[2] >= 19, `grows eased: ${g}`);
});

test("time-based: a packet's place depends only on the clock, so a late or skipped frame never stutters", () => {
  // the same instant gives the same place, however many frames were drawn before it
  const at = (dt) => packetPos(T0, T0 + dt, 30);
  assert.equal(at(-1), null); assert.equal(at(PACKET_MS), null);
  assert.equal(at(0), 0); assert.equal(at(PACKET_MS / 2), 14.5);
  // it never goes backwards; and at 16 fps, even at its fastest the head and its trail leave no gap of more than
  // two cells, so it reads as one gliding thing rather than jumps
  let prev = -1;
  for (let dt = 0; dt < PACKET_MS; dt += FRAME_MS) {
    const x = at(dt); assert.ok(x >= prev); prev = x;
    const cs = trailCells(T0, T0 + dt, 30).map(([c]) => c).sort((a, b) => a - b);
    for (let i = 1; i < cs.length; i++) assert.ok(cs[i] - cs[i - 1] <= 3, `${dt} ms: ${cs}`);
  }
  // drawn: two frames at the same clock time are the same; a frame 3 ticks late shows the packet further along
  const A = createAlive(), ss = [{ id: "a", name: "a", mode: "claude", alive: true, status: "working", created: T0 - 3600_000 }];
  const ctx = () => ({ sessions: ss, motion: "full", question: () => "", mapHits: [], alive: A, act: { lanes: {} } });
  laneRows(ctx(), 120, 4, T0 - 5000); feedEvents(A, [], T0 - 5000);
  feedEvents(A, [{ ts: T0, terminal: "a", event: "PreToolUse", tool: "Read" }], T0);
  const head = (now) => plain(laneRows(ctx(), 120, 4, now)[0]).indexOf("●");
  assert.equal(head(T0 + 300), head(T0 + 300));
  assert.ok(head(T0 + 300 + 3 * FRAME_MS) > head(T0 + 300));
});

test("trails: the head ● with • and · behind it, where it was a moment ago, each cell once", () => {
  const cs = trailCells(T0, T0 + PACKET_MS / 2, 30);
  assert.deepEqual(cs.map(([, lv]) => lv), [0, 1, 2]);
  assert.ok(cs[0][0] > cs[1][0] && cs[1][0] > cs[2][0], `behind it: ${JSON.stringify(cs)}`);
  assert.equal(cs[1][0], Math.round(packetPos(T0, T0 + PACKET_MS / 2 - TRAIL_MS, 30)));
  assert.deepEqual(trailCells(T0, T0, 30), [[0, 0]], "just left: no trail yet");
  // slow at the start: the trail shares cells with the head, and each cell is drawn once
  const slow = trailCells(T0, T0 + 30, 30);
  assert.equal(new Set(slow.map(([c]) => c)).size, slow.length);
  assert.deepEqual(trailCells(T0, T0 + PACKET_MS, 30), [], "arrived: gone");
});

test("lines trace in from the source, carry a packet, and trace out from the source end", () => {
  const n = 10, at = (f) => pathView(T0, T0 + f, n);
  assert.deepEqual(at(0), { lo: 0, hi: 1, head: null }, "first, the source end");
  assert.equal(at(TRACE_MS / 2).hi, 5); assert.equal(at(TRACE_MS).hi, n, "whole after TRACE_MS");
  assert.equal(at(PATH_MS / 2).lo, 0);
  assert.ok(at(PATH_MS / 2).head > 0 && at(PATH_MS / 2).head < n - 1, "a packet on its way");
  assert.equal(at(PATH_MS - TRACE_MS / 2).lo, 5, "going: the source half first");
  assert.equal(at(PATH_MS), null);
  const heads = [0.3, 0.4, 0.5, 0.6].map((f) => at(f * PATH_MS).head);
  for (let i = 1; i < heads.length; i++) assert.ok(heads[i] > heads[i - 1]);
  const tr = pathTrail(T0, T0 + PATH_MS / 2, n);
  assert.equal(tr[0][1], 0); assert.ok(tr.every(([c], i) => i === 0 || c < tr[0][0]), "the trail is behind the packet");
  // links: drawn in when they appear (not when the hub starts), drawn out when they go
  const A = createAlive();
  observeLinks(A, [{ id: "x", from: "a", to: "b" }], T0);
  assert.deepEqual(linkSpan(A.links.get("x"), T0, 6), { lo: 0, hi: 6, moving: false }, "there at start: whole");
  observeLinks(A, [{ id: "x", from: "a", to: "b" }, { id: "y", from: "b", to: "c" }], T0 + 1000);
  assert.equal(linkSpan(A.links.get("y"), T0 + 1000 + TRACE_MS / 2, 6).hi, 3);
  observeLinks(A, [{ id: "y", from: "b", to: "c" }], T0 + 5000);
  assert.equal(linkSpan(A.links.get("x"), T0 + 5000 + TRACE_MS / 2, 6).lo, 3);
  observeLinks(A, [{ id: "y", from: "b", to: "c" }], T0 + 5000 + TRACE_MS);
  assert.equal(A.links.has("x"), false);
});

test("a slow flow along active lines: from source to target, one cell per ambient tick", () => {
  const peak = (now) => { const b = flowBand(20, now); return b.indexOf(Math.max(...b)); };
  const t1 = T0 - (T0 % 3400) + 700; // (a moment the band is passing: it runs every 3.4 s on a 20-cell line)
  const p = [0, 1, 2, 3].map((k) => peak(t1 + k * AMBIENT_MS));
  for (let i = 1; i < p.length; i++) assert.equal(p[i] - p[i - 1], 1, `one cell a tick, toward the target: ${p}`);
  assert.ok(flowBand(20, T0).every((b) => b >= 0 && b <= 1));
  // drawn on a working agent's branch with full motion only
  const ss = [{ id: "a", name: "a", mode: "claude", alive: true, status: "working", created: T0 - 3600_000, helpers: [{ id: "h", type: "x:builder", status: "running" }] }];
  const A = createAlive();
  observeSessions(A, ss, T0 - 9000);
  const branch = (motion, now) => laneRows({ sessions: ss, motion, question: () => "", mapHits: [], alive: A, act: { lanes: {} } }, 120, 4, now)[1];
  const frames = new Set([0, 1, 2, 3, 4, 5].map((k) => branch("full", T0 + k * AMBIENT_MS)));
  assert.ok(frames.size > 1, "the band moves");
  assert.equal(new Set([0, 1, 2].map((k) => branch("reduced", T0 + k * AMBIENT_MS))).size, 1, "reduced: still");
});

test("a frame where only the lanes move redraws just the Live panel, the same as a full frame would", () => {
  const S = (id, status, o = {}) => ({ id, name: id, mode: "claude", alive: true, status, cwd: `/p/${id}`, created: T0 - 3600_000, ...o });
  const sessions = [{ ...S("axa", "ready"), mode: "axa" }, S("a", "working", { doing: "npm test" }), S("b", "done")];
  const A = createAlive();
  const mk = () => ({ motion: "full", alive: A, sessions, act: null, selId: null, focusInput: false, input: "", nameOf: (s) => s.name, question: () => "", yesOpt: () => ({}), noOpt: () => ({}), waiting: null, waitingCount: 0, armed: false, order: [], chats: [], zone: "map", chatSel: 0, cmdStatus: null, mapHits: [], chatHits: [], apHits: [], cmdMsgs: [], cmdScroll: 0 });
  const ctx = mk();
  const full = controlRows(ctx, 160, 45).map(plain);
  const live = liveRows(ctx).map(plain);
  assert.deepEqual(live, full.slice(ctx.mid.at, ctx.mid.at + ctx.mid.midH), "the same rows, right panels and all");
  assert.ok(ctx.mapHits.length >= 3, "its click targets too");
});
