// The Control screen's live view: one lane per session, its agents hanging off it as branches.
//   ◆ AXA      ──╱╲───╱╲╱╲──▏standing by
//   ▲ charlie  ▃▅▇▇▅▃▁▁▁▁▁▁▁▏NEEDS YOU  deploy:preview?          waiting 2m
//   ✶ alpha    ▂▃▅▆▇▆•▆▇▅▆▇▆▏WORKING    npm test     +2 agents  ~1 min left
//    ├──────── ✻ researcher  Grep flaky
//    └──────── ✻ reviewer  Read test/app.test.mjs
//   ✓ delta    ▅▃▂▁▁         ▏DONE       README updated             5m ago
// Each lane: status glyph + name, an activity strip (events per time bucket over the last 15 minutes, the
// newest at the right, the playhead ▏ marking now), the status word in its colour, what it's doing now (or the
// question it waits on), its running agents, and time (how long it has waited, the time left from the duration
// store, how long ago). The commander comes first, then what needs you, then what failed or is stuck, then what
// works, then the rest; within a group the order is stable (by when the session started), so rows don't jump.
// Motion only with meaning (alive.mjs, docs/tasks/map-alive.md): each step flies along its lane as a packet, agents'
// branches grow and fold, glyphs breathe and pulse, the doing text shimmers, the commander's sends travel down the
// gutter, a lane that changes group slides there. Nothing moves when everything is idle; Motion "reduced" keeps
// only colour changes, "off" keeps everything still.
// Pure parts (ordering, bucketing, layout, time text) are exported for the tests.
import { I, clean, cut, line, look, mix, width } from "./draw.mjs";
import { graphemes } from "./width.mjs";
import { AMBIENT_MS, ARC_MS, DONE_MS, FADE_MS, FLASH_MS, FRAME_MS, GLYPHS, HOP_MS, KIND_ROLE, PACKET_CAP, PULSE_MS, REPORT_MS, SEND_MS, arcCells, branchBudget, branchView, breath, doingSince, doneFade, dotRow, fanSize, flicker, flickerNext, gateText, gateView, heartbeat, linkCells, mergeCells, observeSessions, packetAt, pending, reportLine, shimmer, slideOrder, sliding, spinFrames, travelRow, treeOrder, typeIn, wave } from "./alive.mjs";

export const LANE_IDLE_MS = 20 * 60_000; // a finished session leaves the lanes after this long idle
export const LINK_SHOW_MS = 10 * 60_000; // a link that fired stays drawn (dim) this long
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
export function laneDoing(s, question = (c) => c?.question || "") {
  if (s.status === "waiting") return clean(s.choices ? asked(s.choices, question) : s.doing) || "waiting on you";
  if (s.status === "needs_trust") return "trust this folder? (or axa trust <project>)";
  if (s.status === "failed") return firstLine(s.error) || "the turn failed";
  if (s.status === "limited") return firstLine(s.error) || "usage limit";
  if (s.status === "exited") return s.mode === "shell" ? "shell ended" : "Claude has exited";
  if (BUSY.includes(s.status) || s.status === "stuck") return clean(s.doing) || (s.status === "starting" ? "" : "thinking…");
  return s.mode === "axa" ? "" : firstLine(s.last_report);
}
export const runningAgents = (s) => (s.helpers || []).filter((h) => h.status === "running");

// ---------- layout ----------
const DOING_MIN = 10, STRIP_MIN = 4, NAME_MIN = 4;
// Column widths for a panel `cols` wide. Wanted widths come from what's on show (the longest name, status word,
// time text, agent count). Columns drop when it's narrow: the agents first, then the time, then what it's doing;
// after that the strip, then the names, get narrower. Each lane: " " glyph " " name " " strip " " status
// [" " doing] [" " agents] [" " time] " ".
export function laneLayout(cols, { nameW = 8, statusW = 9, timeW = 0, agentsW = 0 } = {}) {
  const L = { nameW, strip: Math.max(STRIP_MIN, Math.min(32, Math.round(cols * 0.16))), statusW, doingW: 0, agentsW, timeW, doing: true };
  const base = () => 3 + L.nameW + 1 + L.strip + 1 + L.statusW + 1;
  const need = () => base() + (L.doing ? 1 + DOING_MIN : 0) + (L.agentsW ? 1 + L.agentsW : 0) + (L.timeW ? 1 + L.timeW : 0);
  if (need() > cols) L.agentsW = 0;
  if (need() > cols) L.timeW = 0;
  if (need() > cols) L.doing = false;
  while (need() > cols && L.strip > STRIP_MIN) L.strip--;
  while (need() > cols && L.nameW > NAME_MIN) L.nameW--;
  if (L.doing) L.doingW = cols - base() - 1 - (L.agentsW ? 1 + L.agentsW : 0) - (L.timeW ? 1 + L.timeW : 0);
  return L;
}

// ---------- drawing ----------
const fit = (t, n) => { const c = cut(t, n); return c + " ".repeat(Math.max(0, n - width(c))); };
const fitRight = (t, n) => { const c = cut(t, n); return " ".repeat(Math.max(0, n - width(c))) + c; };
const HINT = "y yes · x no";
// lanes out of step with each other (their spinners and shimmer don't all beat together)
const phaseOf = (id) => { let h = 7; for (const c of String(id)) h = Math.imul(h ^ c.charCodeAt(0), 2654435761); return (h >>> 0) % 4000; };
// the doing text with the shimmer's bright band over it
function shimmerSegs(text, now, phase) {
  const g = graphemes(text), b = shimmer(g.length, now, phase);
  return mergeCells(g.map((ch, i) => [ch, b[i] > 0 ? mix("text", "hi", Math.ceil(b[i] * 3) / 3) : "text"]));
}
// an agent's branch with reduced or no motion: there or not (a finished one shows its ✓ while it flashes)
const stillView = (b, now, full, color) => (b.ended ? (color && now - b.ended < FLASH_MS ? { run: full, chars: Infinity, mark: b.failed ? "fail" : "done", flash: 1 - (now - b.ended) / FLASH_MS } : { gone: true }) : { run: full, chars: Infinity, mark: "spin", flash: 0 });

// a lane's fan-out size, worked out once per poll (the helpers list is a new array each poll)
const fans = new WeakMap();
const fanOf = (hs) => { if (!hs) return 0; let n = fans.get(hs); if (n == null) fans.set(hs, (n = fanSize(hs))); return n; };

// ctx: { sessions, selId, act (with lanes: { id: [event times] }), motion, question, mapHits, alive (alive.mjs: what
// the hub has seen; without it nothing moves), glyphs ("safe" | "ascii") } -> rows exactly `cols` wide; fills
// ctx.mapHits (one per lane row, one per agent branch), ctx.next (ms until the next frame differs, null = still)
// and ctx.anim (the next frame is due at once)
export function laneRows(ctx, cols, rows, now = Date.now()) {
  const { lanes: ordered, hidden, sessions: nSessions } = laneSessions(ctx.sessions, ctx.selId);
  const motion = ctx.motion || "full", full = motion === "full", color = motion !== "off";
  const A = ctx.alive || null, set = ctx.glyphs || "safe", G = GLYPHS[set] || GLYPHS.safe, frames = spinFrames(set);
  const out = [], hits = ctx.mapHits || (ctx.mapHits = []);
  let next = Infinity;
  const wake = (ms = FRAME_MS) => { next = Math.min(next, Math.max(FRAME_MS, ms)); };
  // ambient motion (breathing, shimmer, pulses) moves on one shared grid of AMBIENT_MS ticks: between ticks only the
  // rows with something travelling change, so the hub rewrites far fewer rows
  const ta = Math.floor(now / AMBIENT_MS) * AMBIENT_MS;
  const calm = () => wake(ta + AMBIENT_MS - now);
  const done = () => { ctx.next = next === Infinity ? null : next; ctx.anim = next <= AMBIENT_MS; };
  const blank = () => " ".repeat(cols);
  if (A) observeSessions(A, ctx.sessions, now);
  if (!ordered.length) {
    const m = ["No sessions yet · N starts one · : talk to AXA", "No sessions yet · N starts one", "N: new session"].find((t) => width(t) + 2 <= cols) || "";
    out.push(line([["  " + m, "dim"]], cols));
    while (out.length < rows) out.push(blank());
    done();
    return out.slice(0, rows);
  }
  // while a lane slides to its new group, the rows are laid out by where it is on the way
  let lanes = ordered;
  if (A) {
    const order = slideOrder(A, ordered.map((s) => s.id), now), byId = new Map(ordered.map((s) => [s.id, s]));
    if (full) { lanes = order.map((id) => byId.get(id)); if (sliding(A, now)) wake(); }
  }
  // the agents by lane, and each lane's latest report-back, in one pass (not one per lane)
  const bySid = new Map(), reports = new Map();
  if (A) for (const b of A.agents.values()) {
    if (!bySid.has(b.sid)) bySid.set(b.sid, []);
    bySid.get(b.sid).push(b);
    if (b.ended && now - b.ended < REPORT_MS && !(reports.get(b.sid)?.ended > b.ended)) reports.set(b.sid, b);
  }
  // what each lane says, then the widths that fit it
  const info = lanes.map((s) => {
    const agents = runningAgents(s);
    const branches = A ? bySid.get(s.id) || [] : agents.map((h) => ({ sid: s.id, h, born: 0, ended: 0 }));
    // agents started together: "⇉ 5 in parallel" while they run
    const fan = fanOf(s.helpers);
    return { s, word: laneWord(s), doing: laneDoing(s, ctx.question), time: laneTime(s, now), agents, branches, agentText: fan >= 2 ? `${G.fan} ${fan} in parallel` : agents.length ? `+${agents.length} agent${agents.length > 1 ? "s" : ""}` : "" };
  });
  const L = laneLayout(cols, {
    nameW: Math.min(16, Math.max(5, ...info.map((x) => width(x.s.mode === "axa" ? "AXA" : clean(x.s.name))))),
    statusW: Math.max(...info.map((x) => width(x.word))),
    timeW: Math.min(18, Math.max(0, ...info.map((x) => width(x.time)))),
    agentsW: Math.max(0, ...info.map((x) => width(x.agentText))),
  });
  // the strips: one shared scale so a busy lane looks busier than a quiet one
  const times = ctx.act?.lanes || {};
  const buckets = info.map((x) => stripBuckets(times[x.s.id], { now, n: L.strip, since: x.s.created || 0 }));
  const max = Math.max(4, ...buckets.flat().filter((c) => c != null));
  // a window of lanes that keeps the selected one in view, and a "+N more" line when they don't all fit
  const footer = hidden ? 1 : 0;
  const fitsAll = lanes.length + footer <= rows;
  const per = fitsAll ? lanes.length : Math.max(1, rows - 1); // (one line for "+N more" and the idle note)
  const selIdx = Math.max(0, lanes.findIndex((s) => s.id === ctx.selId));
  const start = fitsAll ? 0 : Math.max(0, Math.min(lanes.length - per, selIdx - per + 1));
  // agents hang off their lane as branches when every lane fits: the selected lane shows all of them, the others
  // up to 3 (and "+N more"); fewer when the rows run out
  const B = L.nameW + 1; // a branch's run: its agent's glyph sits under the lane's strip
  // (sub-agents right under the agent that started them, one level deeper: their run is shorter, the marks line up)
  // (one column less than B: the cell after the run carries an agent-to-agent arc; the marks keep their column)
  const runOf = (depth) => Math.max(1, B - 1 - 2 * Math.min(depth, 3));
  const views = info.map((x) => treeOrder(x.branches).map(({ b, depth }) => [b, full ? branchView(b, now, runOf(depth)) : stillView(b, now, runOf(depth), color), Math.min(depth, 3)]).filter(([, v]) => !v.gone));
  const room = L.doing && cols >= 50 && fitsAll ? rows - lanes.length - footer - (nSessions ? 0 : 1) : 0;
  const want = branchBudget(views.map((v) => v.length), lanes.findIndex((s) => s.id === ctx.selId), room);
  // packets on a track `cells` long (the strip's cells or a branch's run)
  const flying = (tracks, n) => {
    if (!A || !full) return [];
    const ps = A.packets.filter((p) => tracks(p)).sort((a, b) => a.start - b.start), at = [];
    for (const p of ps) {
      if (now < p.start) { wake(p.start - now); continue; }
      const c = packetAt(p, now, n);
      if (c != null) { at.push([c, p]); wake(); }
    }
    return at.slice(-PACKET_CAP);
  };
  const R = []; // rows as segments (the gutter first: the commander's sends travel down it), drawn at the end
  for (let k = start; k < Math.min(lanes.length, start + per); k++) {
    const x = info[k], s = x.s, sel = s.id === ctx.selId, cmd = s.mode === "axa", busy = BUSY.includes(s.status);
    const [g, , role] = look(s);
    let glyph = g, gRole = role;
    // working: a breathing glyph (Claude Code's); needs you: a slow amber pulse; stuck: a short flicker now and
    // then; done: a flash that fades to dim; failed: solid red
    const breathe = () => { if (full) calm(); return full ? breath(ta + phaseOf(s.id), frames, AMBIENT_MS) : G.still; };
    if (busy) glyph = breathe();
    if (cmd) { glyph = I.axa; gRole = "title"; if (s.status === "working") { glyph = breathe(); gRole = "work"; } else if (s.status === "waiting") gRole = "wait"; }
    if (NEEDS.includes(s.status)) { gRole = color ? mix("wait", "waitHi", wave(ta + phaseOf(s.id))) : "wait"; if (color) calm(); }
    if (s.status === "stuck" && color) { if (flicker(now)) gRole = "dim"; wake(flickerNext(now)); }
    if (s.status === "done" && !cmd) {
      const st = A?.status.get(s.id), dt = st?.since ? now - st.since : Infinity;
      gRole = color && dt < DONE_MS ? mix("hi", "dim", doneFade(dt)) : "dim";
      if (color && dt < DONE_MS) wake();
    }
    // a lane that just started fades in
    const born = A?.born.get(s.id), nameRole = cmd ? "title" : "head";
    const nRole = color && born != null && now - born < FADE_MS ? (wake(), mix("frame", nameRole, (now - born) / FADE_MS)) : nameRole;
    const wordRole = cmd && laneGroup({ ...s, mode: "" }) === 4 ? "dim" : role === "idle" ? "text" : role;
    const segs = [[" ", ""], [glyph, gRole], [" ", ""], [fit(cmd ? "AXA" : clean(s.name), L.nameW), nRole], [" ", ""]];
    // the strip (the commander's is a heartbeat): its newest cell lights up on each event, the playhead marks now,
    // and the steps fly along it
    const cells = cmd ? heartbeat(buckets[k], set) : stripCells(buckets[k], max, ["done", "idle", "off"].includes(role) ? "dim" : role);
    const head = [G.head, "frame"], pt = A?.pulses.get(s.id);
    if (color && pt != null && now >= pt && now < pt + PULSE_MS) {
      const f = (now - pt) / PULSE_MS, last = cells.at(-1);
      if (last && last[0] !== " ") last[1] = mix("hi", last[1] || "frame", f);
      head[1] = mix("hi", "frame", f);
      wake();
    } else if (color && pt != null && now < pt) wake(pt - now);
    const vis = views[k].slice(0, want[k] || 0), shownAgents = new Set(vis.map(([b]) => `a:${b.h.id}`));
    for (const [c, p] of flying((p) => p.lane === s.id && (p.track === `l:${s.id}` || !shownAgents.has(p.track)), cells.length)) cells[c] = [G.packet, KIND_ROLE[p.kind]];
    segs.push(...mergeCells(cells), head, [fit(x.word, L.statusW), wordRole]);
    const hint = sel && s.status === "waiting" && s.choices;
    // a gate on it (◫ while it runs; a green or amber flash as it ends), or an agent's report coming back
    const gv = NEEDS.includes(s.status) ? null : gateView(s.gate, color ? A?.gateFlash.get(s.id) : null, now); // (what it asks you comes first)
    const rep = !hint && !gv && color && A ? reports.get(s.id) || null : null;
    if (gv && gv.state === "running") { if (color) calm(); } else if (gv) wake();
    if (rep) wake(rep.ended + REPORT_MS - now); // (still text: the next frame it needs is when it goes)
    if (L.doing) {
      const dRole = NEEDS.includes(s.status) ? "waitSoft" : TROUBLE.includes(s.status) ? "stuck" : BUSY.includes(s.status) ? "text" : "dim";
      const since = A ? doingSince(A, s.id, x.doing, now) : 0;
      if (hint && L.doingW >= width(HINT) + 8) { const d = cut(x.doing, L.doingW - width(HINT) - 2); segs.push([" ", ""], [d, dRole], ["  ", ""], [fit(HINT, L.doingW - width(d) - 2), "key"]); }
      else if (gv) {
        const gr = gv.state === "pass" ? mix("hi", "done", gv.t) : gv.state === "back" ? mix("waitHi", "wait", gv.t) : color ? mix("accent", "hi", wave(ta + phaseOf(s.id), 1400)) : "accent";
        segs.push([" ", ""], [fit(gateText(gv, x.doing, set), L.doingW), gr]);
      } else if (rep) segs.push([" ", ""], [fit(reportLine(rep.h, rep.failed, set), L.doingW), rep.failed ? "stuck" : "done"]);
      else if (busy && full && x.doing) {
        // working: the text types in when it changes, and the shimmer slides over it
        const typed = typeIn(x.doing, since, now), t = cut(typed, L.doingW);
        segs.push([" ", ""], ...shimmerSegs(t, ta, phaseOf(s.id)), [" ".repeat(Math.max(0, L.doingW - width(t))), ""]);
        if (typed !== x.doing) wake(); else calm();
      } else segs.push([" ", ""], [fit(x.doing, L.doingW), dRole]);
    }
    if (L.agentsW) segs.push([" ", ""], [fit(x.agentText, L.agentsW), "violet"]);
    if (L.timeW) segs.push([" ", ""], [hint && !L.doing && L.timeW >= width(HINT) ? fitRight(HINT, L.timeW) : fitRight(x.time, L.timeW), hint && !L.doing ? "key" : NEEDS.includes(s.status) ? "waitSoft" : "dim"]);
    R.push({ segs, on: sel ? "selDim" : null, lane: s.id, name: cmd ? "" : clean(s.name), project: String(s.cwd || "").split("/").filter(Boolean).pop() || "" });
    hits.push({ col0: 0, col1: cols, row0: R.length - 1, row1: R.length - 1, id: s.id });
    // its agents, as branches under it: each clickable (opens what it's doing)
    const more = views[k].length - vis.length;
    vis.forEach(([b, v, depth], j) => {
      const h = b.h, rest = vis.slice(j + 1);
      // └ when no sibling follows (before the tree steps back out); │ carries a top-level branch past sub-agents
      const nextUp = rest.findIndex(([, , d]) => d < depth), sibs = (nextUp < 0 ? rest : rest.slice(0, nextUp)).some(([, , d]) => d === depth);
      const last = !sibs, Bd = runOf(depth);
      const run = Array.from({ length: v.run }, () => [G.run, "frame"]);
      for (const [c, p] of flying((p) => p.track === `a:${h.id}`, run.length)) run[c] = [G.packet, KIND_ROLE[p.kind]];
      // its report going back up the branch: ✓ (or a red ✕) from its mark to where it meets the lane
      let tee = [last ? G.end : G.tee, "frame"];
      if (v.back != null) {
        const pk = b.failed ? [G.fail, "stuck"] : [G.done, "done"];
        if (v.back >= 0 && v.back < run.length) run[v.back] = pk; else if (v.back < 0) tee = pk;
        wake();
      }
      const indent = [];
      for (let d = 0; d < depth; d++) indent.push([d === 0 && rest.some(([, , dd]) => dd === 0) ? G.vbar : " ", "frame"], [" ", ""]);
      const mark = v.mark === "spin" ? [full ? breath(ta + phaseOf(h.id), frames, AMBIENT_MS) : G.still, "violet"]
        : v.mark === "done" ? [G.done, color ? mix("hi", "done", 1 - v.flash) : "done"]
          : v.mark === "fail" ? [G.fail, color ? mix("hi", "stuck", 1 - v.flash) : "stuck"] : [" ", ""];
      if (v.mark === "spin" && v.chars === Infinity && v.back == null) { if (full) calm(); } else if (v.mark === "spin" ? full : v.mark || v.run < Bd || v.chars !== Infinity) wake();
      // the label types in after the branch has grown
      const type = cut(String(h.type || "agent").split(":").pop(), 18), step = h.doing ? `  ${clean(h.doing)}` : "";
      let typeShown = type, stepShown = step;
      if (v.chars !== Infinity) { // (typing in: split into graphemes only then)
        const tg = graphemes(type), sg = graphemes(step), n = v.chars;
        typeShown = n >= tg.length ? type : tg.slice(0, n).join(""); stepShown = n >= tg.length + sg.length ? step : n > tg.length ? sg.slice(0, n - tg.length).join("") : "";
      }
      const b2 = [[" ", ""], ...indent, tee, ...mergeCells(run), [" ".repeat(Math.max(0, Bd - v.run)), ""]];
      const arcIdx = b2.length;
      b2.push([v.run >= Bd ? G.run : " ", "frame"], [" ", ""], mark, [" ", ""], [typeShown, "violet"], [stepShown, "dim"]);
      if (j === vis.length - 1 && more > 0) b2.push([`  +${more} more`, "dim"]);
      R.push({ segs: b2, on: null, lane: s.id, branch: true, agent: h.id, agentName: String(h.type || "").split(":").pop(), arcIdx });
      const col0 = 3 + B;
      hits.push({ col0, col1: cols - 1, row0: R.length - 1, row1: R.length - 1, id: s.id, agent: h.id });
    });
  }
  // the gutter: links between sessions as a dim dotted connector (╭ ┊ ╰), drawn whatever the motion setting
  const laneAt = (ref) => R.findIndex((r) => !r.branch && (ref.id ? r.lane === ref.id : ref.name && (r.name === ref.name || r.project === ref.name)));
  for (const k of ctx.links || []) {
    if (k.failed || (k.fired && now - k.fired > LINK_SHOW_MS)) continue;
    const a = laneAt({ id: k.from }), b = laneAt({ id: k.to });
    if (a < 0 || b < 0) continue;
    // (links that overlap share the column: an end shows over another link's dotted line)
    for (const [y, ch] of linkCells(a, b, set)) if (R[y].segs[0][0] === " " || (R[y].segs[0][0] === G.link && ch !== G.link)) R[y].segs[0] = [ch, "frame"];
  }
  if (A && full) {
    // dots in the gutter: the commander's sends (down to the session), a session's done / needs-you (up to the
    // commander), a link's hand-off (from lane to lane)
    const cmdRow = R.findIndex((r) => !r.branch && lanes.find((s) => s.id === r.lane)?.mode === "axa");
    const dots = [
      ...A.sends.map((d) => ({ start: d.start, ms: SEND_MS, from: laneAt({ id: d.from }), to: laneAt(d.to), cell: [G.dot, "hi"] })),
      ...A.ups.map((d) => ({ start: d.start, ms: SEND_MS, from: laneAt({ id: d.from }), to: cmdRow, cell: [G.dot, d.kind === "done" ? "done" : "waitHi"] })),
      ...A.hops.map((d) => ({ start: d.start, ms: HOP_MS, from: laneAt(d.from), to: laneAt(d.to), cell: [G.dot, "accent"] })),
    ];
    for (const d of dots) {
      if (now < d.start) { wake(d.start - now); continue; }
      if (d.from < 0 || d.to < 0 || d.from === d.to) continue;
      const y = d.ms === SEND_MS ? dotRow(d, now, d.from, d.to) : travelRow(d.start, now, d.from, d.to, d.ms);
      if (y == null) continue;
      R[y].segs[0] = d.cell;
      wake();
    }
    // agent to agent: an arc between the two rows (just left of their marks) with a packet along it
    for (const c of A.arcs) {
      if (now < c.start) { wake(c.start - now); continue; }
      if (now >= c.start + ARC_MS) continue;
      const rowOf = (ref) => (ref == null ? R.findIndex((r) => !r.branch && r.lane === c.sid) : R.findIndex((r) => r.branch && r.lane === c.sid && (r.agent === ref || r.agentName === ref)));
      let a = rowOf(c.from), b = rowOf(c.to);
      if (a < 0 || b < 0) continue;
      // from the lane itself (the lead messaging an agent): the arc starts on its first branch row
      if (R[a].arcIdx == null) a += b > a ? 1 : -1;
      if (a === b) continue;
      for (const [y, ch] of arcCells(a, b, set)) if (R[y].arcIdx != null && [" ", G.run].includes(R[y].segs[R[y].arcIdx][0])) R[y].segs[R[y].arcIdx] = [ch, "violet"];
      const y = travelRow(c.start, now, a, b, ARC_MS);
      if (y != null && R[y].arcIdx != null) R[y].segs[R[y].arcIdx] = [G.packet, "pAgent"];
      wake();
    }
  }
  for (const r of R) out.push(line(r.segs, cols, [], r.on));
  const moreLanes = lanes.length - (start + per), before = start;
  const notes = [];
  if (before || moreLanes > 0) notes.push(`${before ? `↑ ${before} above` : ""}${before && moreLanes > 0 ? " · " : ""}${moreLanes > 0 ? `+${moreLanes} more` : ""} · ↑↓ scroll`);
  if (hidden) notes.push(`${hidden} idle hidden · Sessions tab`);
  if (!nSessions && out.length < rows) out.push(line([["  No sessions yet · N starts one · : talk to AXA", "dim"]], cols));
  if (notes.length) out.push(line([["  " + notes.join(" · "), "dim"]], cols));
  while (out.length < rows) out.push(blank());
  if (A && full && pending(A, now)) wake();
  done();
  return out.slice(0, rows);
}
