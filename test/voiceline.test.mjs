// AXA's voice line: it moves while AXA talks (its voice speaking: AxaSpeech events; or writing a reply: its token
// count rising), rises and falls smoothly, eases back to flat; reduced / off show a still marker.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ATTACK_MS, RELEASE_MS, WRITE_IDLE_MS, createVoice, envelope, feedSpeech, feedTokens, moving, talkState, tokensOf, voiceCells, waveBars } from "../src/tui/voiceline.mjs";
import { FRAME_MS } from "../src/tui/alive.mjs";
import { missionRows } from "../src/tui/mission.mjs";

const T0 = 1_800_000_000_000;
const plain = (s) => s.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "");
const sp = (state, dt, chars) => ({ event: "AxaSpeech", terminal: "cmd", ts: T0 + dt, state, ...(chars ? { chars } : {}) });

test("speech events: talking from start to end; the first poll primes; a lost end runs out", () => {
  const V = createVoice();
  feedSpeech(V, [sp("start", -60_000, 80), sp("end", -55_000)], T0);
  assert.equal(talkState(V, T0).on, false, "what ended before the hub started never shows");
  feedSpeech(V, [sp("start", 1000, 140)], T0 + 1500);
  assert.deepEqual([talkState(V, T0 + 1500).on, talkState(V, T0 + 1500).kind], [true, "speaking"]);
  feedSpeech(V, [sp("start", 1000, 140), sp("end", 9000)], T0 + 10_000);
  const st = talkState(V, T0 + 10_000);
  assert.equal(st.on, false); assert.equal(st.endedAt, T0 + 10_000, "it eases out from when the hub hears of it");
  // a start whose end never comes: over once it would have been (characters / speech rate, plus slack)
  feedSpeech(V, [sp("start", 20_000, 28)], T0 + 20_100);
  assert.equal(talkState(V, T0 + 21_000).on, true);
  feedSpeech(V, [], T0 + 40_000);
  assert.equal(talkState(V, T0 + 40_000).on, false);
});

test("writing: the commander's output tokens rising is writing, at their rate; it stops when they stop", () => {
  assert.equal(tokensOf("✽ Whirring… (5s · ↓ 343 tokens)"), 343);
  assert.equal(tokensOf("\x1b[2m✻ Thinking… (12s · ↓ 1.2k tokens · esc to interrupt)"), 1200);
  assert.equal(tokensOf("⏵⏵ auto mode on"), null);
  const V = createVoice();
  feedTokens(V, 100, T0);
  assert.equal(talkState(V, T0).on, false, "one reading: nothing to compare");
  feedTokens(V, 160, T0 + 2000);
  const st = talkState(V, T0 + 2000);
  assert.equal(st.kind, "writing"); assert.equal(st.rate, 0.5, "30 tokens a second of 60 for full");
  feedTokens(V, 160, T0 + 4000);
  assert.equal(talkState(V, T0 + 4000).on, true, "a pause shorter than WRITE_IDLE_MS");
  assert.equal(talkState(V, T0 + 2000 + WRITE_IDLE_MS + 1).on, false);
  feedTokens(V, 10, T0 + 9000); feedTokens(V, 50, T0 + 10_000);
  assert.equal(talkState(V, T0 + 10_000).on, true, "a new turn: the count restarted, and rises again");
  feedTokens(V, null, T0 + 11_000);
  assert.equal(talkState(V, T0 + 11_000).on, false, "no count on screen: done");
});

test("envelope: rises over the attack, follows the rate, eases back to flat after it ends", () => {
  const on = { on: true, kind: "speaking", since: T0, rate: 1, endedAt: 0 };
  assert.equal(envelope(on, T0), 0);
  assert.ok(envelope(on, T0 + ATTACK_MS / 3) > 0 && envelope(on, T0 + ATTACK_MS / 3) < envelope(on, T0 + ATTACK_MS));
  assert.equal(envelope(on, T0 + ATTACK_MS), 1);
  assert.ok(envelope({ ...on, rate: 0 }, T0 + 5000) < envelope({ ...on, rate: 1 }, T0 + 5000), "a slower rate is quieter");
  const off = { on: false, kind: null, since: 0, rate: 0, endedAt: T0 };
  const fall = [0, 0.25, 0.5, 0.75, 1].map((f) => envelope(off, T0 + f * RELEASE_MS));
  for (let i = 1; i < fall.length; i++) assert.ok(fall[i] <= fall[i - 1], `eases down: ${fall}`);
  assert.equal(fall.at(-1), 0); assert.equal(envelope({ ...off, endedAt: 0 }, T0), 0, "idle: flat");
});

test("waveform: bounded, taller in the middle, smooth from frame to frame, flat when silent", () => {
  assert.deepEqual(waveBars(16, T0, 0), Array(16).fill(0));
  let midSum = 0, edgeSum = 0, maxStep = 0, prev = null;
  for (let k = 0; k < 200; k++) {
    const b = waveBars(16, T0 + k * FRAME_MS, 1);
    assert.ok(b.every((h) => h >= 0 && h <= 1));
    midSum += b[7] + b[8]; edgeSum += b[0] + b[15];
    if (prev) maxStep = Math.max(maxStep, ...b.map((h, i) => Math.abs(h - prev[i])));
    prev = b;
  }
  assert.ok(midSum > edgeSum, "taller in the middle");
  assert.ok(maxStep < 0.75, `no jumps from one frame to the next: ${maxStep.toFixed(2)}`);
  assert.deepEqual(waveBars(16, T0 + 5, 0.8), waveBars(16, T0 + 5, 0.8), "the same instant, the same bars");
  // the cells: bars while talking, a flat dim line idle; reduced / off: a still marker
  const talking = { on: true, kind: "speaking", since: T0 - 5000, rate: 0.75, endedAt: 0 };
  const cells = voiceCells(16, talking, T0, "full");
  assert.equal(cells.length, 16); assert.ok(cells.some(([c]) => /[▁-█]/.test(c)));
  assert.deepEqual(voiceCells(6, { on: false, endedAt: 0 }, T0).map(([c]) => c).join(""), "──────");
  assert.equal(voiceCells(16, talking, T0, "reduced").map(([c]) => c).join(""), "▂▄▆▄▂ speaking  ");
  assert.equal(voiceCells(16, { ...talking, kind: "writing" }, T0, "off").map(([c]) => c).join(""), "▂▄▆▄▂ writing   ");
  assert.deepEqual(voiceCells(16, talking, T0, "reduced"), voiceCells(16, talking, T0 + 900, "reduced"), "still");
  assert.ok(moving(talking, T0) && !moving(talking, T0, "reduced") && !moving({ on: false, endedAt: 0 }, T0));
});

test("drawn on AXA's row of the map: moving while it speaks, flat when it doesn't; the clock runs while it moves", () => {
  const ss = [{ id: "cmd", name: "axa", mode: "axa", alive: true, status: "ready", created: T0 - 3600_000 }, { id: "a", name: "a", mode: "claude", alive: true, status: "ready", created: T0 - 3600_000 }]; // (nothing else moves)
  const V = createVoice();
  feedSpeech(V, [], T0 - 10_000);
  const draw = (now, motion = "full") => { const ctx = { sessions: ss, motion, question: () => "", mapHits: [], voice: V, act: { lanes: {}, events: [] } }; return { row: plain(missionRows(ctx, 120, 8, now)[0]), ctx }; };
  const idle = draw(T0);
  assert.match(idle.row, /AXA {2}standing by {2}─{12,}/, "flat while quiet");
  assert.equal(idle.ctx.next, null, "and nothing to redraw for");
  feedSpeech(V, [sp("start", 0, 200)], T0 + 100);
  const talk = draw(T0 + 2000);
  assert.match(talk.row, /standing by {2}[─▁▂▃▄▅▆▇█]*[▂-█][─▁▂▃▄▅▆▇█]*/);
  assert.equal(talk.ctx.next, FRAME_MS, "it moves at the full rate");
  assert.notEqual(draw(T0 + 2000 + 3 * FRAME_MS).row, talk.row, "and changes");
  assert.match(draw(T0 + 2000, "reduced").row, /▂▄▆▄▂ speaking/);
  feedSpeech(V, [sp("start", 0, 200), sp("end", 6000)], T0 + 6000);
  assert.ok(draw(T0 + 6000 + RELEASE_MS / 3).ctx.next === FRAME_MS, "easing back");
  assert.match(draw(T0 + 6000 + RELEASE_MS + 10).row, /standing by {2}─{12,}/, "then flat");
});

test("the daemon: AxaSpeech start (with its length) and end, kept in the activity feed the hub reads", async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "axa-voiceline-")));
  process.env.HOME = join(base, "home"); process.env.AXA_HOME = join(base, "axahome"); process.env.AXA_PORT = "4851";
  mkdirSync(process.env.HOME, { recursive: true }); mkdirSync(process.env.AXA_HOME, { recursive: true });
  const { activity, speechEvent, trackEvent } = await import("../src/core/events.mjs");
  assert.deepEqual(speechEvent("start", "All three sessions finished.", "c1"), { event: "AxaSpeech", terminal: "c1", role: "console", state: "start", chars: 28 });
  assert.deepEqual(speechEvent("end", "x"), { event: "AxaSpeech", terminal: "axa", role: "console", state: "end" });
  trackEvent(speechEvent("start", "hello there", "c1")); trackEvent(speechEvent("end", "hello there", "c1"));
  const evs = activity(60, 80).events.filter((e) => e.event === "AxaSpeech");
  assert.deepEqual(evs.map((e) => [e.state, e.chars]), [["start", 11], ["end", undefined]]);
});
