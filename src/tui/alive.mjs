// What makes the Control lanes feel alive (docs/tasks/map-alive.md). Every movement is a real event:
//   step packets   a tool call sends a • along its lane's strip (or its agent's branch), coloured by kind
//   branches       a new agent's branch draws itself out and its name types in; a finished one flashes ✓, folds
//   breathing      working glyphs breathe (· ✢ * ✶ ✻ ✽), needs-you pulses amber, stuck flickers, done flashes
//   shimmer        a working lane's "doing" text has a bright band sliding over it, and types in when it changes
//   live strip     the newest cell lights up on each event; the commander's strip is a heartbeat; its sends
//                  travel down the gutter as a dot to the session they went to
//   slides         a lane that changes group slides to its new place; a new lane fades in
// and how they interact (docs/tasks/map-interact.md):
//   fan-out        agents a session starts together burst out a frame or two apart; "⇉ 5 in parallel" while they run
//   report-back    a finished agent sends ✓ (or a red ✕) back up its branch; its lane reads "← security: done" a moment
//   agent to agent a message or a sub-agent's spawn arcs between the two rows, a packet along it; sub-agents hang deeper
//   gutter traffic a session's done / needs-you runs up to AXA; a link's hand-off runs from lane to lane along its
//                  dotted connector
//   gates          the verify or review gate shows ◫ on its lane while it runs: a green flash passes, amber sends back
// Nothing moves when nothing happens. Motion "reduced" keeps only colour changes (pulses, flashes, fades);
// "off" keeps everything still. The pure parts (positions over time, frames, colours) are exported for the tests;
// createAlive() holds what the hub has seen (events, statuses, agents, order) so it knows what just changed.
import { graphemes } from "./width.mjs";

export const FRAME_MS = 62; // one animation clock, 16 fps (20 fps cost ~6.3% of a core on the busy demo), only while something travels; idle: none at all
// a packet's trail covers the ground it crossed since the last frame (• half a frame back, · a whole frame back):
// however fast it goes, head and trail join into one gliding line
export const TRAIL_MS = FRAME_MS / 2;
// ambient motion only (breathing glyphs, the shimmer, pulses) steps on a shared 10 fps grid: between its ticks only
// rows with something travelling change (packets, dots, arcs, growing branches: FRAME_MS), so fewer rows are rewritten
export const AMBIENT_MS = 100;
// calm, not fast: a packet glides along its track in ~0.9 s; lines trace themselves in and out in ~0.5 s each
export const PACKET_MS = 900, PACKET_CAP = 3;
export const GROW_MS = 550, TYPE_CPS = 30, FLASH_MS = 400, FOLD_MS = FLASH_MS + 550;
export const SLIDE_MS = 600, FADE_MS = 700, PULSE_MS = 600, DONE_MS = 2200, PATH_MS = 1500, SEND_MS = PATH_MS;
export const RETURN_MS = 650, REPORT_MS = 2600, END_MS = RETURN_MS + FOLD_MS; // a finished agent: back, then fold
export const STAGGER_MS = 2 * FRAME_MS, FAN_MS = 5000; // agents started this close together are one fan-out
export const ARC_MS = PATH_MS, HOP_MS = PATH_MS, GATE_FLASH_MS = 1500, TRACE_MS = 500;
const PLAYBACK_MS = 1800, STALE_MS = 6000; // events arrive in batches (the activity poll): played back over this, in their own rhythm

export const clamp01 = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t);
export const easeOut = (t) => 1 - (1 - clamp01(t)) ** 2;
export const easeInOut = (t) => { t = clamp01(t); return t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2; };
// cubic: a gentler start and landing (packets, lines tracing, slides)
export const easeInOutCubic = (t) => { t = clamp01(t); return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2; };
export const easeOutCubic = (t) => 1 - (1 - clamp01(t)) ** 3;

// ---------- glyphs (single-width only: see width.mjs; ✉ was two wide in Windows Terminal) ----------
// Claude Code's own spinner, as it draws it off macOS: ✳ (an emoji in some fonts) is * there. The Linux console
// has none of these: plain ASCII.
const SETS = { safe: ["·", "✢", "*", "✶", "✻", "✽"], ascii: [".", "+", "*", "x", "X", "#"] };
export const glyphSet = (env = process.env) => (env.TERM === "linux" || /^(1|true|yes)$/i.test(env.AXA_ASCII || "") ? "ascii" : "safe");
export const GLYPHS = {
  safe: { packet: "•", dot: "•", head: "▏", done: "✓", fail: "✗", up: "╱", down: "╲", flat: "─", tee: "├", end: "╰", run: "─", still: "✻",
    fan: "⇉", gate: "◫", back: "←", vbar: "│", arcTop: "╮", arcBot: "╯", linkTop: "╭", linkBot: "╰", link: "┊", trail: ["●", "•", "·"] },
  ascii: { packet: "o", dot: "o", head: "|", done: "v", fail: "x", up: "/", down: "\\", flat: "-", tee: "|", end: "`", run: "-", still: "*",
    fan: "=>", gate: "#", back: "<-", vbar: "|", arcTop: ".", arcBot: "'", linkTop: ".", linkBot: "'", link: ":", trail: ["O", "o", "."] },
};
// the ping-pong cycle: · ✢ * ✶ ✻ ✽ ✻ ✶ * ✢ (10 frames)
export const spinFrames = (set = "safe") => { const s = SETS[set] || SETS.safe; return [...s, ...s.slice(1, -1).reverse()]; };
export const breath = (now, frames = spinFrames(), ms = 100) => frames[Math.floor(now / ms) % frames.length];
// a slow wave 0..1..0 (cosine eased): the needs-you pulse
export const wave = (now, period = 1600) => (1 - Math.cos((2 * Math.PI * (now % period)) / period)) / 2;
// stuck: a short dip every few seconds; and when the next edge comes (so the clock sleeps in between)
export const FLICKER = { every: 2600, dip: 180 };
export const flicker = (now) => now % FLICKER.every < FLICKER.dip;
export const flickerNext = (now) => { const p = now % FLICKER.every; return p < FLICKER.dip ? FLICKER.dip - p : FLICKER.every - p; };
// done: a flash (bright for a moment) that fades to dim over ~2 s; 1 = resting
export const doneFade = (dt) => (dt < 0 ? 1 : dt < 200 ? 0 : clamp01((dt - 200) / (DONE_MS - 200)));

// ---------- step packets ----------
// tool -> kind: read/search, edit/write, bash, web, agent (a spawn), other
export function toolKind(tool = "") {
  if (/^(Read|Grep|Glob|LS|NotebookRead|ToolSearch)$/.test(tool)) return "read";
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) return "edit";
  if (/^(Bash|BashOutput|KillShell|KillBash)$/.test(tool)) return "bash";
  if (/^Web(Fetch|Search)$/.test(tool)) return "web";
  if (/^(Agent|Task)$/.test(tool)) return "agent";
  return "other";
}
export const KIND_ROLE = { read: "pRead", edit: "pEdit", bash: "pBash", web: "pWeb", agent: "pAgent", other: "accent" };
// Where a packet is on a track `len` cells long (0 = by the name, len-1 = by the doing text), from the clock alone
// (a late frame never stutters: it just shows the packet further on), eased in and out: a fractional cell, or
// null when it hasn't left yet or has arrived
export function packetPos(start, now, len, ms = PACKET_MS) {
  const t = (now - start) / ms;
  if (t < 0 || t >= 1 || len <= 0) return null;
  return easeInOutCubic(t) * (len - 1);
}
export const packetAt = (p, now, len) => { const x = packetPos(p.start, now, len); return x == null ? null : Math.round(x); };
// the packet and its fading trail: [[cell, 0 (● head) | 1 (•) | 2 (·)]], head first, each cell once; the trail is
// where the packet was TRAIL_MS and 2 x TRAIL_MS ago
export function trailCells(start, now, len, ms = PACKET_MS) {
  const out = [], seen = new Set();
  for (let k = 0; k < 3; k++) {
    const x = packetPos(start, now - k * TRAIL_MS, len, ms);
    if (x == null) { if (k === 0) return out; continue; }
    const c = Math.round(x);
    if (!seen.has(c)) { seen.add(c); out.push([c, k]); }
  }
  return out;
}
// add a packet: finished ones go, and at most `cap` per track are in flight (the oldest is dropped)
export function addPacket(list, p, now, cap = PACKET_CAP) {
  const out = list.filter((q) => now < q.start + PACKET_MS);
  out.push(p);
  const same = out.filter((q) => q.track === p.track).sort((a, b) => a.start - b.start);
  for (const q of same.slice(0, Math.max(0, same.length - cap))) out.splice(out.indexOf(q), 1);
  return out;
}

// ---------- the commander's sends ----------
const SEND = /(?:^|__)(send_to_session|start_goal|open_session)$/;
export const isSend = (tool) => SEND.test(tool || "");
// which session a send went to: its id, or the project open_session named (the summary is the tool's JSON input)
export function sendTarget(e) {
  const s = String(e.summary || "");
  const id = /"id"\s*:\s*"([^"]+)"/.exec(s), project = /"(?:project|name|folder)"\s*:\s*"([^"]+)"/.exec(s);
  return id ? { id: id[1] } : project ? { name: project[1].split("/").filter(Boolean).pop() } : {};
}
// the dot's row between the commander's row and the target's, or null when it isn't travelling
export function dotRow(d, now, from, to) {
  const t = (now - d.start) / SEND_MS;
  if (t < 0 || t >= 1) return null;
  return Math.round(from + (to - from) * easeInOut(t));
}

// ---------- messages between agents ----------
export const isMessage = (tool) => /(?:^|__)(SendMessage|send_message)$/.test(tool || "");
// who a message went to: the tool's JSON input names it (to / recipient / agent_id / target)
export function messageTarget(e) {
  const m = /"(?:to|recipient|agent_id|target)"\s*:\s*"([^"]+)"/.exec(String(e.summary || ""));
  return m ? m[1] : "";
}

// ---------- agent branches ----------
// A branch `full` cells long: growing (the run draws out, then the label types in), steady, or finished (✓ flashes,
// then the run folds back and the row goes). -> { run, chars (label graphemes shown), mark: "spin"|"done"|"fail"|"",
// flash (0..1, 1 = brightest), gone }
export function branchView(b, now, full) {
  if (b.ended) {
    // the report goes back first (a ✓ or ✕ runs up the branch to its lane), then the mark flashes, then it folds
    const mark = b.failed ? "fail" : "done";
    if (now - b.ended < RETURN_MS) return { run: full, chars: Infinity, mark, flash: 1, gone: false, back: backAt(now - b.ended, full) };
    const dt = now - b.ended - RETURN_MS;
    if (dt < FLASH_MS) return { run: full, chars: Infinity, mark, flash: 1 - dt / FLASH_MS, gone: false };
    if (dt < FOLD_MS) return { run: Math.round(full * (1 - easeInOutCubic((dt - FLASH_MS) / (FOLD_MS - FLASH_MS)))), chars: 0, mark, flash: 0, gone: false };
    return { run: 0, chars: 0, mark: "", flash: 0, gone: true };
  }
  const dt = b.born ? now - b.born : Infinity;
  if (dt < GROW_MS) return { run: Math.round(full * easeInOutCubic(dt / GROW_MS)), chars: 0, mark: "", flash: 0, gone: false };
  return { run: full, chars: dt === Infinity ? Infinity : Math.floor(((dt - GROW_MS) / 1000) * TYPE_CPS) + 1, mark: "spin", flash: 0, gone: false };
}
// the report-back packet `dt` ms after the agent finished, on a branch `len` cells long: from its far end (len - 1,
// by the agent's mark) to -1 (the tee, where the branch meets its lane); null once it has arrived
export function backAt(dt, len) {
  const t = dt / RETURN_MS;
  if (t < 0 || t >= 1 || len <= 0) return null;
  return len - 1 - Math.min(len, Math.floor(easeInOutCubic(t) * (len + 1)));
}
// what a finished agent says on its lane for a moment: "← security: done · found 2 issues" (a few words of its report)
export function reportLine(h, failed, set = "safe") {
  const G = GLYPHS[set] || GLYPHS.safe, name = String(h?.type || "agent").split(":").pop();
  const words = String(h?.report || "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const gist = words.slice(0, 6).join(" ") + (words.length > 6 ? "…" : "");
  return `${G.back} ${name}: ${failed ? "failed" : "done"}${gist && gist.toLowerCase() !== "done" ? ` · ${gist}` : ""}`;
}
// Fan-out: the most agents running at once that started within FAN_MS of each other (a chain of starts, each
// close to the one before); "⇉ 5 in parallel" when 2 or more
export function fanSize(helpers, win = FAN_MS) {
  const ts = (helpers || []).filter((h) => h.status === "running" && h.start).map((h) => h.start).sort((a, b) => a - b);
  let best = ts.length ? 1 : 0, run = 1;
  for (let i = 1; i < ts.length; i++) { run = ts[i] - ts[i - 1] <= win ? run + 1 : 1; best = Math.max(best, run); }
  return best;
}
// when a new branch starts growing: agents that arrive together (one poll, or a few seconds apart) burst out one
// after another, STAGGER_MS apart. `fan`: { t0, last } of the lane's current burst, or undefined
export function staggerBorn(fan, now) {
  if (!fan || now - fan.t0 > FAN_MS) return { born: now, fan: { t0: now, last: now } };
  const born = Math.max(now, fan.last + STAGGER_MS);
  return { born, fan: { t0: fan.t0, last: born } };
}
// Branches in tree order: each agent's sub-agents right under it, one level deeper -> [{ b, depth }]
export function treeOrder(branches) {
  const ids = new Set(branches.map((b) => b.h.id)), kids = new Map(), out = [];
  for (const b of branches) { const p = ids.has(b.h.parent) && b.h.parent !== b.h.id ? b.h.parent : ""; if (!kids.has(p)) kids.set(p, []); kids.get(p).push(b); }
  const walk = (p, depth, seen) => { for (const b of kids.get(p) || []) { if (seen.has(b.h.id)) continue; seen.add(b.h.id); out.push({ b, depth }); walk(b.h.id, depth + 1, seen); } };
  walk("", 0, new Set());
  return out;
}

// ---------- connectors ----------
// A line along a path of `n` cells (source first) over `ms`: it traces itself in from the source (TRACE_MS), a
// packet glides along it, then it goes the same way, from the source end. -> { lo, hi (the cells shown: lo..hi-1),
// head (the packet's fractional cell, or null) } or null when it isn't there
export function pathView(start, now, n, ms = PATH_MS) {
  const dt = now - start;
  if (dt < 0 || dt >= ms || n <= 0) return null;
  const tin = Math.min(TRACE_MS, ms / 3);
  const hi = Math.max(1, Math.ceil(easeInOutCubic(dt / tin) * n));
  const lo = Math.min(n, Math.floor(easeInOutCubic((dt - (ms - tin)) / tin) * n));
  const g0 = tin * 0.4, g1 = ms - tin * 0.6; // the packet: setting off as the line forms, landing as it starts to go
  const head = dt >= g0 && dt < g1 ? easeInOutCubic((dt - g0) / (g1 - g0)) * (n - 1) : null;
  return lo >= hi ? null : { lo, hi, head };
}
// the trail of a packet on a path (as pathView's head): [[cell, level]], head first
export function pathTrail(start, now, n, ms = PATH_MS) {
  const out = [], seen = new Set();
  for (let k = 0; k < 3; k++) {
    const v = pathView(start, now - k * TRAIL_MS, n, ms);
    if (!v || v.head == null) { if (k === 0) return out; continue; }
    const c = Math.round(v.head);
    if (!seen.has(c)) { seen.add(c); out.push([c, k]); }
  }
  return out;
}
// a slow, gentle brightness band moving from a line's source to its target (work flowing along it): each cell's
// brightness 0..1. Driven by the ambient clock, so it moves one cell per tick, evenly.
export const flowBand = (n, now, phase = 0) => shimmer(n, now, phase, { speed: 1000 / 100, band: 2, gap: 10 });
// An arc between two rows (agent to agent), in one column: row -> glyph (╮ at the top, ╯ at the bottom, │ between)
export function arcCells(a, b, set = "safe") {
  const G = GLYPHS[set] || GLYPHS.safe, lo = Math.min(a, b), hi = Math.max(a, b), out = new Map();
  if (lo === hi) return out;
  for (let y = lo; y <= hi; y++) out.set(y, y === lo ? G.arcTop : y === hi ? G.arcBot : G.vbar);
  return out;
}
// A link between two lanes, in the gutter: row -> glyph (╭ ┊ ╰), dim
export function linkCells(a, b, set = "safe") {
  const G = GLYPHS[set] || GLYPHS.safe, lo = Math.min(a, b), hi = Math.max(a, b), out = new Map();
  if (lo === hi) return out;
  for (let y = lo; y <= hi; y++) out.set(y, y === lo ? G.linkTop : y === hi ? G.linkBot : G.link);
  return out;
}
// a packet along a path from row `from` to row `to` over `ms` (either way: down or up), or null when not on it
export function travelRow(start, now, from, to, ms) {
  const t = (now - start) / ms;
  if (t < 0 || t >= 1) return null;
  return Math.round(from + (to - from) * easeInOut(t));
}

// The links on show (already filtered: not failed, not fired long ago): a new one draws itself in, one that goes
// draws itself out (both from its source end, TRACE_MS)
export function observeLinks(A, links, now) {
  const live = new Set();
  for (const k of links || []) {
    live.add(k.id);
    const v = A.links.get(k.id);
    if (!v) A.links.set(k.id, { from: k.from, to: k.to, born: A.linksPrimed ? now : 0, gone: 0 });
    else if (v.gone) Object.assign(v, { born: now, gone: 0 });
  }
  for (const [id, v] of A.links) {
    if (!live.has(id) && !v.gone) v.gone = now;
    if (v.gone && now - v.gone >= TRACE_MS) A.links.delete(id);
  }
  A.linksPrimed = true;
}
// the part of a link's `n` cells on show: { lo, hi } (lo..hi-1), as it draws in or out
export function linkSpan(v, now, n) {
  const hi = v.born && now - v.born < TRACE_MS ? Math.max(1, Math.ceil(easeInOutCubic((now - v.born) / TRACE_MS) * n)) : n;
  const lo = v.gone ? Math.floor(easeInOutCubic((now - v.gone) / TRACE_MS) * n) : 0;
  return { lo, hi, moving: (v.born && now - v.born < TRACE_MS) || !!v.gone };
}

// ---------- gates ----------
// A session's gate (the daemon's { kind, at, result?, end? }) and when the hub saw it end -> what its lane shows:
// { state: "running" | "pass" | "back", t (0..1 through the flash) } or null
export function gateView(gate, flash, now) {
  if (gate && !gate.result) return { state: "running", kind: gate.kind, t: 0 };
  if (flash && now - flash.at < GATE_FLASH_MS) return { state: flash.result, kind: flash.kind, t: (now - flash.at) / GATE_FLASH_MS };
  return null;
}
export const gateText = (v, doing, set = "safe") => {
  const g = (GLYPHS[set] || GLYPHS.safe).gate, name = v.kind === "review" ? "review gate" : "verify gate";
  if (v.state === "pass") return `${g} ${name} passed`;
  if (v.state === "back") return `${g} ${name}: sent back${v.kind === "verify" ? " to check its work" : ""}`;
  return v.kind === "verify" && /^verify gate/.test(doing || "") ? `${g} ${doing}` : `${g} ${name}${doing ? ` · ${doing}` : ""}`;
};

// how many branch rows each lane gets: the selected one all of its agents, the others up to `cap` (the rest says
// "+N more"); when they don't fit in `budget` rows, the biggest give one up first
export function branchBudget(counts, selIdx, budget, cap = 3) {
  const want = counts.map((n, i) => (i === selIdx ? n : Math.min(cap, n)));
  let total = want.reduce((a, b) => a + b, 0);
  while (total > Math.max(0, budget)) {
    let j = -1;
    for (let i = 0; i < want.length; i++) if (i !== selIdx && want[i] > 0 && (j < 0 || want[i] > want[j])) j = i;
    if (j < 0) j = selIdx;
    want[j]--; total--;
  }
  // the other lanes: all with agents get a branch or none does (a lone branch on one lane looks random)
  if (want.some((w, i) => i !== selIdx && counts[i] > 0 && w === 0)) want.forEach((_, i) => { if (i !== selIdx) want[i] = 0; });
  return want;
}

// ---------- text ----------
// the "doing" text typing in since `since` (a few characters per frame); 0 = shown whole
export function typeIn(text, since, now, cps = TYPE_CPS * 1.5) {
  if (!since) return text;
  const g = graphemes(text), n = 2 + Math.floor(((now - since) / 1000) * cps);
  return n >= g.length ? text : g.slice(0, n).join("");
}
// the shimmer: each grapheme's brightness 0..1, a band `band` wide sliding across at `speed` columns a second, with
// a pause (`gap` columns) between passes; `phase` keeps lanes out of step
export function shimmer(n, now, phase = 0, { speed = 26, band = 3, gap = 16 } = {}) {
  const cyc = n + gap + 2 * band, pos = ((((now + phase) / 1000) * speed) % cyc) - band;
  return Array.from({ length: n }, (_, i) => Math.max(0, 1 - Math.abs(i - pos) / band));
}

// ---------- the strip ----------
// The commander's strip as a heartbeat: flat, with a spike where it did something (consecutive buckets zigzag)
export function heartbeat(buckets, set = "safe") {
  const G = GLYPHS[set] || GLYPHS.safe, out = [];
  for (let i = 0; i < buckets.length; i++) {
    const c = buckets[i], prev = out[i - 1]?.[0];
    if (c === null) out.push([" ", ""]);
    else if (c > 0) out.push([prev === G.up ? G.down : G.up, "accent"]);
    else out.push([prev === G.up ? G.down : G.flat, prev === G.up ? "accent" : "frame"]);
  }
  return out;
}
// [[char, role], ...] -> segments (runs of one role joined)
export function mergeCells(cells) {
  const segs = [];
  for (const [ch, r] of cells) { const l = segs.at(-1); if (l && l[1] === r) l[0] += ch; else segs.push([ch, r]); }
  return segs;
}

// ---------- row slides ----------
// a lane's place while it slides from `from` to `idx` (fractional; the rows are laid out by it)
export const slideKey = (o, now) => (o.start ? o.from + (o.idx - o.from) * easeInOutCubic((now - o.start) / SLIDE_MS) : o.idx);

// ---------- what the hub has seen ----------
export function createAlive() {
  return { primed: false, lastTs: 0, seen: new Set(), packets: [], sends: [], pulses: new Map(), status: new Map(), agents: new Map(), order: new Map(), born: new Map(), doing: new Map(), sessionsPrimed: false,
    ups: [], hops: [], arcs: [], fans: new Map(), gates: new Map(), gateFlash: new Map(), links: new Map(), linksPrimed: false };
}
const evKey = (e) => `${e.ts}|${e.terminal}|${e.event}|${e.tool || ""}|${e.agent_id || ""}|${e.summary || ""}`;
// New events (the activity poll's list): packets, strip pulses, send dots. The first list only primes (what was
// already there doesn't animate). A batch is played back in its own rhythm, starting now.
export function feedEvents(A, events, now) {
  const list = (events || []).filter((e) => e && e.terminal && e.ts);
  const fresh = list.filter((e) => e.ts > A.lastTs || (e.ts === A.lastTs && !A.seen.has(evKey(e))));
  const top = Math.max(A.lastTs, ...list.map((e) => e.ts));
  A.seen = new Set(list.filter((e) => e.ts === top).map(evKey));
  A.lastTs = top;
  if (!A.primed) { A.primed = true; return 0; }
  if (!fresh.length) return 0;
  // (what happened while the lanes weren't on screen isn't replayed: only the last few seconds)
  const play = fresh.filter((e) => e.ts > now - STALE_MS);
  if (!play.length) return 0;
  const t0 = Math.min(...play.map((e) => e.ts));
  A.sends = A.sends.filter((d) => now < d.start + SEND_MS);
  A.hops = A.hops.filter((d) => now < d.start + HOP_MS);
  A.arcs = A.arcs.filter((d) => now < d.start + ARC_MS);
  for (const e of play.sort((a, b) => a.ts - b.ts)) {
    const start = now + Math.min(PLAYBACK_MS, e.ts - t0);
    A.pulses.set(e.terminal, start);
    // a link fired: the work goes from the session that finished (by name) to the next one
    if (e.event === "ChainFired") { A.hops.push({ from: { name: e.from }, to: { id: e.terminal }, start }); continue; }
    if (e.event !== "PreToolUse") continue;
    // one agent (or the session itself) messages another: an arc between their rows
    if (isMessage(e.tool)) { const to = messageTarget(e); if (to) A.arcs.push({ sid: e.terminal, from: e.agent_id || null, to, start }); }
    A.packets = addPacket(A.packets, { track: e.agent_id ? `a:${e.agent_id}` : `l:${e.terminal}`, lane: e.terminal, kind: toolKind(e.tool), start }, now);
    if (isSend(e.tool)) A.sends.push({ from: e.terminal, to: sendTarget(e), start });
  }
  return play.length;
}
// The sessions as polled: status changes (done flashes), agents that started (grow) or finished (fold), new lanes
// (fade in). The first non-empty list only primes.
export function observeSessions(A, sessions, now) {
  const primed = A.sessionsPrimed;
  const live = new Set();
  for (const s of sessions || []) {
    if (!s.alive) continue;
    const st = A.status.get(s.id);
    if (!st) { A.status.set(s.id, { status: s.status, since: 0 }); if (primed) A.born.set(s.id, now); }
    else if (st.status !== s.status) {
      A.status.set(s.id, { status: s.status, since: now });
      // a session reports to the commander: done, or it needs you
      if (s.mode !== "axa" && ["done", "waiting", "needs_trust"].includes(s.status)) A.ups.push({ from: s.id, kind: s.status === "done" ? "done" : "wait", start: now });
    }
    for (const h of s.helpers || []) {
      const k = `${s.id}:${h.id}`, b = A.agents.get(k);
      if (h.status === "running") {
        if (!b) {
          let born = 0;
          if (primed) { const f = staggerBorn(A.fans.get(s.id), now); born = f.born; A.fans.set(s.id, f.fan); }
          A.agents.set(k, { sid: s.id, h, born, ended: 0 });
          // an agent's sub-agent: an arc from its parent as it starts
          if (primed && h.parent) A.arcs.push({ sid: s.id, from: h.parent, to: h.id, start: born });
        } else if (!b.ended) b.h = h;
      } else if (b && !b.ended) Object.assign(b, { ended: now, failed: h.status === "failed", h: { ...b.h, ...h } });
      else if (b && h.status === "failed" && !b.failed && now - b.ended < RETURN_MS) Object.assign(b, { failed: true, h: { ...b.h, ...h } });
      live.add(k);
    }
    // its gate: a new verify gate sends the work back (amber); a gate that ends passes or sends back
    const g = s.gate, was = A.gates.get(s.id);
    if (g && (!was || was.at !== g.at || (!was.result && g.result))) {
      if (primed && g.result) A.gateFlash.set(s.id, { result: g.result, kind: g.kind, at: now });
      else if (primed && g.kind === "verify" && !g.result) A.gateFlash.set(s.id, { result: "back", kind: g.kind, at: now });
    }
    A.gates.set(s.id, g ? { at: g.at, result: g.result } : null);
  }
  for (const [k, b] of A.agents) {
    if (!live.has(k) && !b.ended) Object.assign(b, { ended: now });
    if (b.ended && now - b.ended > END_MS + REPORT_MS) A.agents.delete(k);
  }
  A.ups = A.ups.filter((u) => now < u.start + SEND_MS);
  for (const [k, f] of A.gateFlash) if (now - f.at > GATE_FLASH_MS) A.gateFlash.delete(k);
  for (const [k, t] of A.born) if (now - t > FADE_MS) A.born.delete(k);
  if ((sessions || []).length) A.sessionsPrimed = true;
}
// a lane's agents as branches: running ones (in the order they started) and the ones still folding
export const agentsOf = (A, sid) => [...A.agents.values()].filter((b) => b.sid === sid);
// The display order while lanes slide: ids in their new order -> ids in the order they're drawn this frame
export function slideOrder(A, ids, now) {
  const keys = new Map();
  ids.forEach((id, idx) => {
    const o = A.order.get(id);
    if (!o) A.order.set(id, { idx, from: idx, start: 0 });
    else if (o.idx !== idx) A.order.set(id, { idx, from: A.primedOrder ? slideKey(o, now) : idx, start: A.primedOrder ? now : 0 });
    else if (o.start && now - o.start >= SLIDE_MS) o.start = 0;
    keys.set(id, slideKey(A.order.get(id), now));
  });
  for (const id of A.order.keys()) if (!keys.has(id)) A.order.delete(id);
  A.primedOrder = true;
  return [...ids].sort((a, b) => keys.get(a) - keys.get(b) || A.order.get(a).idx - A.order.get(b).idx);
}
export const sliding = (A, now) => [...A.order.values()].some((o) => o.start && now - o.start < SLIDE_MS);
// The "doing" text of a lane: since when it reads what it reads (0 = it was there when the hub started)
export function doingSince(A, id, text, now) {
  const d = A.doing.get(id);
  if (!d) { A.doing.set(id, { text, since: 0 }); return 0; }
  if (d.text !== text) { d.text = text; d.since = text ? now : 0; }
  return d.since;
}
// anything left to play: packets, sends or strip pulses still to start or running
export const pending = (A, now) => A.packets.some((p) => now < p.start + PACKET_MS) || A.sends.some((d) => now < d.start + SEND_MS) || [...A.pulses.values()].some((t) => now < t + PULSE_MS)
  || A.ups.some((d) => now < d.start + SEND_MS) || A.hops.some((d) => now < d.start + HOP_MS) || A.arcs.some((d) => now < d.start + ARC_MS);
// the latest report-back on a lane still showing (an agent that ended under REPORT_MS ago), or null
export function lastReport(A, sid, now) {
  let best = null;
  for (const b of A.agents.values()) if (b.sid === sid && b.ended && now - b.ended < REPORT_MS && (!best || b.ended > best.ended)) best = b;
  return best;
}
