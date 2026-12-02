// What the Control map knows about each session (mission.mjs draws it): which sessions are on it and in which
// order (the commander, then what needs you, what failed or is stuck, what works, the rest; stable within a
// group), what needs you counted one way everywhere, the activity strip (events per time bucket over the last 15
// minutes), the time text, the status word and what each one is doing. Pure, exported for the tests.
import { clean, look } from "./draw.mjs";
import { readableStep } from "../core/steptext.mjs";
import { mergeCells } from "./alive.mjs";

export const LANE_IDLE_MS = 20 * 60_000; // a finished session leaves the lanes after this long idle
export const LINK_SHOW_MS = 10 * 60_000; // a link that fired stays on the map this long
export const STRIP_SPAN_MS = 15 * 60_000;
const BLOCKS = "▁▂▃▄▅▆▇█";
const NEEDS = ["waiting", "needs_trust"], TROUBLE = ["stuck", "failed", "limited"], BUSY = ["working", "starting"];

// ---------- which lanes, in which order ----------
// 0 commander, 1 needs you, 2 failed/stuck/limited, 3 working, 4 done/ready/idle/exited
export const laneGroup = (s) => (s.mode === "axa" ? 0 : NEEDS.includes(s.status) ? 1 : TROUBLE.includes(s.status) ? 2 : BUSY.includes(s.status) ? 3 : 4);
export const laneOrder = (sessions) => sessions
  .map((s, i) => [s, i])
  .sort(([a, i], [b, j]) => laneGroup(a) - laneGroup(b) || (a.created || 0) - (b.created || 0) || i - j)
  .map(([s]) => s);
// The lanes shown (alive sessions, commander first) and how many idle ones are left off: a finished session
// idle for LANE_IDLE_MS leaves (it stays open, in the Sessions tab) unless it's the selected one
export function laneSessions(sessions, selId) {
  const alive = sessions.filter((s) => s.alive);
  const idle = (s) => s.mode !== "axa" && s.id !== selId && ["done", "ready", "exited"].includes(s.status) && (s.idle_seconds || 0) * 1000 > LANE_IDLE_MS;
  const lanes = laneOrder(alive.filter((s) => !idle(s)));
  return { lanes, hidden: alive.length - lanes.length, sessions: lanes.filter((s) => s.mode !== "axa").length };
}

// What waits on you, counted one way everywhere (the title's chip, the lanes' header, the status line, the tab):
// need = a prompt or trust question, stuck = a step that hangs. The chip shows the sum; the texts show both parts.
export function needTally(sessions) {
  const alive = sessions.filter((s) => s.alive);
  const need = alive.filter((s) => NEEDS.includes(s.status)).length, stuck = alive.filter((s) => s.status === "stuck").length;
  return { need, stuck, total: need + stuck };
}
export const needText = ({ need, stuck }) => [need ? `${need} need${need === 1 ? "s" : ""} you` : "", stuck ? `${stuck} stuck` : ""].filter(Boolean).join(" · ");

// ---------- the activity strip ----------
// Event times -> counts per bucket, oldest first, the newest bucket (the one `now` falls in) last. Buckets sit on
// a fixed time grid (not sliding with `now`), so a strip only shifts when a new bucket starts, and the newest fills
// up live. Buckets that ended before the session existed are null (drawn blank).
export function stripBuckets(times, { now, n, span = STRIP_SPAN_MS, since = 0 }) {
  if (n <= 0) return [];
  const size = Math.max(1000, Math.ceil(span / n / 1000) * 1000), last = Math.floor(now / size);
  const out = Array(n).fill(0);
  for (const t of times || []) { const i = n - 1 - (last - Math.floor(t / size)); if (i >= 0 && i < n && t <= now) out[i]++; }
  if (since) for (let i = 0; i < n; i++) if ((last - (n - 1 - i) + 1) * size <= since) out[i] = null;
  return out;
}
// counts -> cells [[char, role]]: blank before the session existed, ▁ (faint) when quiet, taller with more events
// (scaled to `max`, shared by all lanes so they compare)
export const stripCells = (buckets, max, role) => buckets.map((c) => (c === null ? [" ", ""] : !c ? [BLOCKS[0], "frame"] : [BLOCKS[Math.max(1, Math.min(7, Math.ceil((c / Math.max(1, max)) * 7)))], role]));
export const stripSegs = (buckets, max, role) => mergeCells(stripCells(buckets, max, role));

// ---------- time ----------
const span = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  if (m < 24 * 60) return `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ""}`;
  return `${Math.floor(m / 1440)}d`;
};
const left = (ms) => (ms < 60_000 ? "<1 min left" : ms < 90 * 60_000 ? `~${Math.round(ms / 60_000)} min left` : `~${Math.round(ms / 3600_000)} h left`);
// The right column: how long it has waited on you, how long a stuck step has run, the time left for a working
// one (from the duration store: s.eta), else how long ago it last did something
export function laneTime(s, now = Date.now()) {
  if (NEEDS.includes(s.status)) return s.wait_since ? `waiting ${span(now - s.wait_since)}` : "waiting";
  if (s.status === "stuck") return s.stuck_minutes != null ? `stuck ${span(s.stuck_minutes * 60_000)}` : "stuck";
  if (s.status === "working") {
    if (s.eta?.over) return "longer than usual";
    if (s.eta?.left_ms > 0) return left(s.eta.left_ms);
    return s.turn_start ? `for ${span(now - s.turn_start)}` : "";
  }
  if (s.status === "starting") return "";
  if (s.status === "limited" && s.limit_resets) return `resets ${s.limit_resets}`;
  const at = s.last_event_at || s.created;
  if (!at) return "";
  return now - at < 60_000 ? "just now" : `${span(now - at)} ago`;
}

// ---------- words ----------
const firstLine = (t) => clean(String(t || "").split("\n").find((l) => l.trim()) || "");
// The status word: the commander idling "stands by"; everything else in capitals
export const laneWord = (s) => (s.mode === "axa" && ["ready", "done", "starting"].includes(s.status) ? (s.status === "starting" ? "starting" : "standing by") : look(s)[1].toUpperCase());
// What a prompt is about: a permission prompt's own question is generic ("Do you want to proceed?"), so the
// command or file it names comes first ("npm run deploy:preview?"); a real question stays as it is
const GENERIC = /^(?:do you want to\b|bash command$|edit file$|write file$|read file$|create file$|tool use$|fetch$|web ?fetch$)/i;
export function asked(c, question = (x) => x?.question || "") {
  const q = clean(question(c));
  if (!/^do you want to\b/i.test(q)) return q;
  const what = String(c.question || "").split("\n").map(clean).find((l) => l && !GENERIC.test(l));
  return what ? `${what.replace(/[?.:]+$/, "")}?` : q;
}
// What it's doing now: its current step, the question it waits on, what went wrong, what it reported
// a session's agents by id -> their short names (a step that names one by id reads as its name)
const agentNamer = (s) => (id) => String((s.helpers || []).find((h) => h.id === id)?.type || "").split(":").pop();
export function laneDoing(s, question = (c) => c?.question || "") {
  if (s.status === "waiting") return clean(s.choices ? asked(s.choices, question) : s.doing) || "waiting on you";
  if (s.status === "needs_trust") return "trust this folder? (or axa trust <project>)";
  if (s.status === "failed") return firstLine(s.error) || "the turn failed";
  if (s.status === "limited") return firstLine(s.error) || "usage limit";
  if (s.status === "exited") return s.mode === "shell" ? "shell ended" : "Claude has exited";
  if (BUSY.includes(s.status) || s.status === "stuck") return readableStep(clean(s.doing), agentNamer(s)) || (s.status === "starting" ? "" : "thinking…");
  return s.mode === "axa" ? "" : firstLine(s.last_report);
}
export const runningAgents = (s) => (s.helpers || []).filter((h) => h.status === "running");
