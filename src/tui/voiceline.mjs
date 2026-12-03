// AXA's voice line: a short waveform on AXA's head row (and its panel) that moves while AXA talks: while its voice
// speaks (the daemon's AxaSpeech start / end events) and while the commander writes a reply (the token count on
// its own status line rising). Idle: a flat, dim line. It rises as talking starts, follows the rate (characters
// or tokens a second), and eases back to flat when it ends. Motion "reduced" and "off": a still "speaking" /
// "writing" marker instead. Pure: the hub keeps the state and asks for the cells each frame.
import { clamp01, easeInOutCubic, easeOutCubic } from "./alive.mjs";

export const ATTACK_MS = 260, RELEASE_MS = 480;
export const WRITE_IDLE_MS = 3500; // tokens stopped rising this long ago: the writing is over
const SPEECH_CPS = 14; // a voice says about this many characters a second (a guess for a start with no end yet)
const BARS = "▁▂▃▄▅▆▇█";

export const createVoice = () => ({ speaking: null, writing: null, endedAt: 0, lastTs: 0, tokens: null });

// The activity poll's events: AxaSpeech start (with how many characters) and end. Only events after the last
// one seen count (the first poll primes: talking that ended before the hub started never shows).
export function feedSpeech(V, events, now = Date.now()) {
  const list = (events || []).filter((e) => e && e.event === "AxaSpeech" && e.ts > V.lastTs).sort((a, b) => a.ts - b.ts);
  const primed = V.lastTs > 0;
  for (const e of list) {
    V.lastTs = Math.max(V.lastTs, e.ts);
    if (e.state === "start") V.speaking = { since: e.ts, chars: e.chars || 0, guessEnd: e.ts + ((e.chars || 120) / SPEECH_CPS) * 1000 + 8000 };
    else if (e.state === "end" && V.speaking) { V.speaking = null; V.endedAt = now; } // (eases out from when the hub hears of it)
  }
  if (!primed && !V.lastTs) V.lastTs = 1; // primed even when there was nothing
  if (!primed && V.speaking && now - V.speaking.since > 30_000) V.speaking = null; // an old start, its end lost
  // a start whose end never came (the daemon restarted mid-sentence): over by the time it would have been
  if (V.speaking && now > V.speaking.guessEnd) { V.speaking = null; V.endedAt = now; }
}
// The commander's output tokens as its status line shows them ("↓ 343 tokens", "↓ 1.2k tokens"); null when none
export function tokensOf(activity) {
  const m = /↓\s*([\d.]+)\s*(k?)\s*tokens/i.exec(String(activity || "").replace(/\x1b\[[0-9;]*m/g, ""));
  return m ? Math.round(parseFloat(m[1]) * (m[2] ? 1000 : 1)) : null;
}
// A reading of that count: rising means it is writing, at (rise / time) tokens a second
export function feedTokens(V, tokens, now = Date.now()) {
  const last = V.tokens;
  V.tokens = tokens == null ? null : { n: tokens, at: now };
  if (tokens == null || !last) { if (tokens == null && V.writing) { V.writing = null; V.endedAt = now; } return; }
  if (tokens > last.n) {
    const rate = ((tokens - last.n) * 1000) / Math.max(1, now - last.at);
    V.writing = { since: V.writing?.since ?? last.at, rate, lastRise: now };
  } else if (tokens < last.n && V.writing) { V.writing = null; V.endedAt = now; } // a new turn: the count restarted
}
// Talking now? -> { on, kind: "speaking" | "writing" | null, since, rate (0..1), endedAt }
export function talkState(V, now = Date.now()) {
  if (V.writing && now - V.writing.lastRise > WRITE_IDLE_MS) { V.endedAt = V.writing.lastRise + WRITE_IDLE_MS; V.writing = null; }
  if (V.speaking) return { on: true, kind: "speaking", since: V.speaking.since, rate: 0.75, endedAt: 0 };
  if (V.writing) return { on: true, kind: "writing", since: V.writing.since, rate: clamp01(V.writing.rate / 60), endedAt: 0 };
  return { on: false, kind: null, since: 0, rate: 0, endedAt: V.endedAt };
}
// How loud the line is (0 = flat): rises over ATTACK_MS as talking starts, follows the rate, eases back to flat
// over RELEASE_MS after it ends
export function envelope(st, now) {
  if (st.on) return easeOutCubic((now - st.since) / ATTACK_MS) * (0.45 + 0.55 * clamp01(st.rate));
  const dt = now - (st.endedAt || 0);
  return st.endedAt && dt < RELEASE_MS ? 0.55 * (1 - easeInOutCubic(dt / RELEASE_MS)) : 0;
}
// Each column's height 0..1 at time `now` for loudness `amp`: a few slow waves crossing (so it looks like a voice,
// not noise), a syllable beat (~5 a second), taller in the middle; smooth in time, so it rises and falls rather than
// flickers. Deterministic: the same instant gives the same bars.
export function waveBars(n, now, amp, seed = 0) {
  if (amp <= 0 || n <= 0) return Array(n > 0 ? n : 0).fill(0);
  const t = (now + seed) / 1000, beat = 0.62 + 0.38 * Math.sin(t * 2 * Math.PI * 4.7) * Math.sin(t * 2 * Math.PI * 1.3);
  return Array.from({ length: n }, (_, i) => {
    const x = i / Math.max(1, n - 1), bell = 0.45 + 0.55 * Math.sin(Math.PI * x);
    const w = 0.5 + 0.5 * (0.5 * Math.sin(t * 7.1 + i * 0.9) + 0.3 * Math.sin(t * 11.3 - i * 1.7) + 0.2 * Math.sin(t * 3.7 + i * 2.9));
    return clamp01(amp * bell * beat * (0.25 + 0.75 * w));
  });
}
// The cells to draw, n wide: [[char, role]]. motion "full": the moving waveform (flat ─ where a bar is ~0);
// "reduced" / "off": a still marker while talking ("▂▄▆▄▂ speaking"); idle: a flat dim line.
export function voiceCells(n, st, now, motion = "full") {
  if (n <= 0) return [];
  if (motion !== "full") {
    if (!st.on) return Array.from({ length: n }, () => ["─", "frame"]);
    const word = st.kind === "writing" ? "writing" : "speaking", still = "▂▄▆▄▂".slice(0, Math.max(0, n - word.length - 1));
    const text = `${still} ${word}`.slice(0, n).padEnd(n, " ");
    return [...text].map((c) => [c, "accent"]);
  }
  const amp = envelope(st, now);
  if (amp <= 0) return Array.from({ length: n }, () => ["─", "frame"]);
  return waveBars(n, now, amp).map((h) => (h < 0.06 ? ["─", "frame"] : [BARS[Math.min(7, Math.floor(h * 8))], h > 0.6 ? "hi" : "accent"]));
}
// whether the line moves at `now` (the hub's clock runs at full rate while it does)
export const moving = (st, now, motion = "full") => motion === "full" && envelope(st, now) > 0;
