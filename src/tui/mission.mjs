// The Control screen's live map, laid out like the web console's mission view (AXA at the head, a line to every
// project session, each a card that says what it's doing), for a terminal:
//
//    ◆ AXA  WORKING  send to session                                           ─╱╲──╱╲╱╲▏
//    ├──────────────────────────────────────────┬──────────────────────────────────────────╮
//    ├─✶ api       ▂▃▅▆▇▆▏WORKING   ~4 min left  ├─▲ billing   ▁▂▃▂▏NEEDS YOU     waiting 2m
//    │   Edit · src/app.tsx                      │   npm run deploy:preview?  y yes · x no
//    │   ⇉ 3 in parallel · ⇢ web · ⎇ main +40 −2  │
//    │   ├────── ✻ builder  Edit · src/login.tsx  ╰─✗ etl       ▁▁▂▁▏FAILED        4m ago
//    │   ╰────── ✻ reviewer  Read · README.md         API Error: 529 overloaded
//    │   · 1m  Bash · npm test
//    ╰─ idle  ✓ docs 5m  ✓ kiosk 2m  ○ golf 1h
//
// Sessions that work, wait on you, failed or are stuck are cards (as many columns as fit); finished and idle ones
// collapse to a row each under the cards (or chips, packed, when rows are short), and any rows left show the
// latest activity across sessions. Cards grow line by line into the room there is (what it's doing;
// its agents; agents, links and git; its recent steps), so the map fills the panel instead of leaving it black.
// The lines from AXA carry the motion (alive.mjs): the commander's sends run down them, a session's done or
// needs-you runs up, a link's hand-off runs from one card to the other, a working session's line carries a slow
// band of light; inside a card agents grow, work (packets, a flow along their line), report back and fold.
// Motion "reduced" keeps only colour changes, "off" keeps everything still. planMission is pure and tested.
import { I, clean, cut, gitText, look, mix, paint, sgrOf, width } from "./draw.mjs";
import { graphemes, gw } from "./width.mjs";
import { readableStep } from "../core/steptext.mjs";
import { AMBIENT_MS, ARC_MS, DONE_MS, FADE_MS, FLASH_MS, FRAME_MS, GLYPHS, HOP_MS, KIND_ROLE, PACKET_CAP, PULSE_MS, REPORT_MS, SEND_MS, branchView, breath, doingSince, doneFade, fanSize, flicker, flickerNext, flowBand, gateText, gateView, heartbeat, observeSessions, pathTrail, pathView, pending, reportLine, shimmer, spinFrames, trailCells, treeOrder, typeIn, wave } from "./alive.mjs";
import { moving, talkState, voiceCells } from "./voiceline.mjs";
import { LINK_SHOW_MS, laneDoing, laneSessions, laneTime, laneWord, runningAgents, stripBuckets, stripCells } from "./lanes.mjs";

const NEEDS = ["waiting", "needs_trust"], TROUBLE = ["stuck", "failed", "limited"], BUSY = ["working", "starting"];
// a chip on the shelf, not a card: finished or idle (unless it's the one selected: that one opens up as a card)
export const isIdle = (s, selId) => s.mode !== "axa" && ["done", "ready", "exited"].includes(s.status) && s.id !== selId;
export const CARD_MIN_W = 46, MAX_COLS = 3;

// ---------- the layout (pure) ----------
// cards: [{ id, min, max, keep }] in order (min/max: rows; keep: never shrunk or hidden, the selected one);
// chips: [{ id, w }]; the panel's cols x rows. ->
//   { hubH, ncol, colW, colX: [x], columns: [[{ id, y, h }]], gaps, shelf: { y, rows: [[{ id, x, w }]], more },
//     more: [cards hidden per column], hidden: [card ids that didn't fit],
//     shelf: { y, list: [{ id, y }] (a row each, when they fit) | null, rows: [[{ id, x, w }]] (packed chips), more },
//     feed: { y, h } | null (the rows left over, 3 or more), bottom: the first row below everything }
// Columns: as many as CARD_MIN_W allows (at most MAX_COLS, never more than there are cards). Cards go, in order,
// to the column whose cards want the fewest rows so far. A column that can't hold its cards first shrinks the later ones to one
// row, then hides cards from its end (one row for "+N more"). Then every card grows a row at a time, in turn,
// while its column has room, and a blank row goes between cards when everything fits with room to spare.
export function planMission(cards, chips, cols, rows) {
  const ncol = cards.length ? Math.max(1, Math.min(MAX_COLS, cards.length, Math.floor((cols - 1) / CARD_MIN_W))) : 1;
  const colW = Math.floor((cols - 1) / ncol), colX = Array.from({ length: ncol }, (_, k) => 1 + k * colW);
  const hubH = cards.length && ncol > 1 ? 2 : 1;
  // the shelf: chips packed into rows (the first starts after "╰─ idle  ")
  const shelfRows = [];
  if (chips.length) {
    let row = [], x = 10;
    for (const c of chips) {
      if (row.length && x + c.w > cols - 1) { shelfRows.push(row); row = []; x = 3; }
      row.push({ id: c.id, x, w: c.w }); x += c.w + 2;
    }
    shelfRows.push(row);
  }
  // room for the cards: the shelf takes what it needs, but never more than a third of the panel
  const shelfCap = chips.length ? Math.max(1, Math.min(shelfRows.length, Math.floor((rows - hubH) / 3))) : 0;
  const avail = Math.max(0, rows - hubH - shelfCap);
  const columns = Array.from({ length: ncol }, () => []), sums = Array(ncol).fill(0), wants = Array(ncol).fill(0), hidden = [];
  for (const c of cards) {
    let k = 0; // (balanced by how tall the cards want to be, so a big card gets a column to itself)
    for (let j = 1; j < ncol; j++) if (wants[j] < wants[k]) k = j;
    columns[k].push({ ...c, h: c.min });
    sums[k] += c.min; wants[k] += c.max;
  }
  for (let k = 0; k < ncol; k++) {
    const col = columns[k];
    // too tall: later cards (not the kept one) shrink to their header
    for (let i = col.length - 1; i >= 0 && sums[k] > avail; i--) if (!col[i].keep && col[i].h > 1) { sums[k] -= col[i].h - 1; col[i].h = 1; }
    // still too tall: cards leave from the end (the kept one stays), with a row for "+N more"
    while (sums[k] > avail && col.length > 1) {
      const i = col.findLastIndex((c) => !c.keep);
      if (i < 0) break;
      hidden.push(col[i].id); sums[k] -= col[i].h; col.splice(i, 1);
      if (!col.more) { col.more = 0; sums[k] += 1; }
      col.more++;
    }
  }
  // grow, a row at a time and in turn, into the room each column has
  for (let k = 0; k < ncol; k++) {
    const col = columns[k];
    for (let grew = true; grew;) {
      grew = false;
      for (const c of col) if (sums[k] < avail && c.h < c.max) { c.h++; sums[k]++; grew = true; }
    }
  }
  // a blank row between cards when it all fits with room to spare
  const gaps = columns.every((col, k) => sums[k] + Math.max(0, col.length - 1) <= avail);
  const out = columns.map((col) => {
    let y = hubH;
    return col.map((c, i) => { const r = { id: c.id, y, h: c.h }; y += c.h + (gaps && i < col.length - 1 ? 1 : 0); return r; });
  });
  const colEnd = out.map((col, k) => (col.length ? col.at(-1).y + col.at(-1).h : hubH) + (columns[k].more ? 1 : 0));
  const shelfY = Math.max(hubH, ...colEnd);
  // with room for it, each idle session gets a row of its own (with what it last said); else they pack as chips
  const list = chips.length && rows - shelfY >= chips.length ? chips.map((c, i) => ({ id: c.id, y: shelfY + i })) : null;
  const shown = list ? [] : shelfRows.slice(0, Math.max(0, Math.min(shelfCap + (avail - Math.max(0, ...sums)), rows - shelfY)));
  let more = list ? 0 : chips.length - shown.reduce((n, r) => n + r.length, 0);
  // chips that don't fit: the last row makes room for "+N more"
  if (more > 0 && shown.length) {
    const last = shown[shown.length - 1] = [...shown[shown.length - 1]];
    while (last.length > 1 && last.at(-1).x + last.at(-1).w + 2 + width(`+${more + 1} more`) > cols - 1) { last.pop(); more++; }
  }
  let bottom = list ? shelfY + list.length : shelfY + shown.length;
  // whatever is left (3 rows or more): the latest activity across all sessions, like the web console's feed
  const feed = rows - bottom - 1 >= 3 ? { y: bottom + 1, h: rows - bottom - 1 } : null;
  if (feed) bottom = rows;
  return { hubH, ncol, colW, colX, columns: out, gaps, more: columns.map((col) => col.more || 0), hidden, shelf: { y: shelfY, rows: shown, list, more }, feed, bottom };
}

// The parts of a card, in the order they're drawn, each with how much it matters when rows are short (1 first):
// [{ kind: "doing" | "meta" | "agent" | "step", prio, i }]
export function cardParts({ agents = 0, meta = false, steps = 0 }) {
  const parts = [{ kind: "doing", prio: 1 }];
  if (meta) parts.push({ kind: "meta", prio: 3 });
  for (let i = 0; i < agents; i++) parts.push({ kind: "agent", prio: 2, i });
  for (let i = 0; i < steps; i++) parts.push({ kind: "step", prio: 4, i });
  return parts;
}
// the parts a card `h` rows high shows (the header takes one): the most important first, drawn in their order
export function partsFor(parts, h) {
  const keep = new Set([...parts].map((p, i) => [p, i]).sort(([a, i], [b, j]) => a.prio - b.prio || i - j).slice(0, Math.max(0, h - 1)).map(([p]) => p));
  return parts.filter((p) => keep.has(p));
}

// ---------- paths along the lines (pure) ----------
// The cells of the line from AXA down to the card whose header is on row y in column k: down from under the hub,
// along the bus to the column's spine, down it, and into the card. -> [[y, x]], AXA's end first
export function trunk(plan, k, y) {
  const cells = [], sx = plan.colX[k];
  if (plan.ncol > 1) { for (let x = 1; x <= sx; x++) cells.push([1, x]); for (let r = 2; r <= y; r++) cells.push([r, sx]); }
  else for (let r = 1; r <= y; r++) cells.push([r, sx]);
  cells.push([y, sx + 1]);
  return cells;
}
// from one card to another: up the first's line to where the two meet, then down the other's
export function between(a, b) {
  let i = 0;
  while (i < a.length && i < b.length && a[i][0] === b[i][0] && a[i][1] === b[i][1]) i++;
  return [...a.slice(Math.max(0, i - 1)).reverse(), ...b.slice(i)];
}

// ---------- drawing ----------
const phaseOf = (id) => { let h = 7; for (const c of String(id)) h = Math.imul(h ^ c.charCodeAt(0), 2654435761); return (h >>> 0) % 4000; };
const trailRole = (role, lv) => (lv === 0 ? role : mix(role, "frame", lv === 1 ? 0.45 : 0.75));
const stillView = (b, now, full, color) => (b.ended ? (color && now - b.ended < FLASH_MS ? { run: full, chars: Infinity, mark: b.failed ? "fail" : "done", flash: 1 - (now - b.ended) / FLASH_MS } : { gone: true }) : { run: full, chars: Infinity, mark: "spin", flash: 0 });
const fans = new WeakMap();
const fanOf = (hs) => { if (!hs) return 0; let n = fans.get(hs); if (n == null) fans.set(hs, (n = fanSize(hs))); return n; };
const short = (t) => String(t || "").split(":").pop();
const nameOf = (s) => (s.mode === "axa" ? "AXA" : clean(s.name));
const agentNamer = (s) => (id) => short((s.helpers || []).find((h) => h.id === id)?.type);
const ago = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`; };
// a step as the log has it -> words ("send to session (axa terminals)", "Edit · src/app.tsx", "→ reviewer: …")
export function stepLabel(e, nameOf) {
  const m = /^mcp__(?:plugin_)?(.+?)__(.+)$/.exec(e.tool || "");
  if (m) return `${m[2].replace(/_/g, " ")} (${m[1].replace(/_/g, " ")})`;
  if (e.skill) return `skill ${e.skill}`;
  // starting an agent: "started general-purpose: Audit axa repo"
  if (/^(Agent|Task)$/.test(e.tool || "")) return `started ${short(e.subagent_type) || "an agent"}${e.summary ? `: ${clean(e.summary)}` : ""}`;
  return readableStep(clean([e.tool, e.summary].filter(Boolean).join(" · ")), nameOf);
}
// each session's own recent steps (newest first), from the activity poll's events
function stepsBySession(events) {
  const out = new Map();
  for (let i = (events || []).length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.event !== "PreToolUse" || e.agent_id || !e.terminal) continue;
    if (!out.has(e.terminal)) out.set(e.terminal, []);
    if (out.get(e.terminal).length < 12) out.get(e.terminal).push(e);
  }
  return out;
}
// one UTF-16 unit, one column, no combining marks (the ranges width.mjs's fast path trusts)
const ONE_COL = /^[\x20-\x7e\xa0-˿‐-‧‰- ←-⏿─-➿]*$/;
// per poll, not per frame: each session's words (by its object), the steps by session (by the events list)
const said = new WeakMap(), stepMemo = new WeakMap();
const stepsOf = (events) => { if (!events) return new Map(); let m = stepMemo.get(events); if (!m) stepMemo.set(events, (m = stepsBySession(events))); return m; };
// A grid of cells [char, role] the size of the panel ("" after a wide character); rows of segments at the end
// (the grid is reused from frame to frame, cleared rather than made anew: less for the garbage collector)
const grids = new Map(); // "colsxrows" -> { ch, ro }
function canvas(cols, rows) {
  let g = grids.get(`${cols}x${rows}`);
  if (!g) {
    if (grids.size > 4) grids.clear();
    g = { ch: Array.from({ length: rows }, () => Array(cols)), ro: Array.from({ length: rows }, () => Array(cols)) };
    grids.set(`${cols}x${rows}`, g);
  }
  const { ch, ro } = g;
  for (let y = 0; y < rows; y++) { ch[y].fill(" "); ro[y].fill(""); }
  const hl = Array(rows).fill(null);
  return {
    put(y, x, text, role, maxW = cols - x) {
      if (y < 0 || y >= rows || x < 0) return 0;
      text = String(text ?? "");
      // (plain one-column text, the usual case: no grapheme splitting)
      if (ONE_COL.test(text)) {
        const n = Math.min(text.length, maxW, cols - x);
        for (let i = 0; i < n; i++) { ch[y][x + i] = text[i]; ro[y][x + i] = role; }
        return Math.max(0, n);
      }
      let w = 0;
      for (const g of graphemes(String(text ?? ""))) {
        const n = gw(g);
        if (w + n > maxW || x + w + n > cols) break;
        ch[y][x + w] = g; ro[y][x + w] = role;
        if (n === 2) { ch[y][x + w + 1] = ""; ro[y][x + w + 1] = role; }
        w += n;
      }
      return w;
    },
    get: (y, x) => (y >= 0 && y < rows && x >= 0 && x < cols ? ch[y][x] : null),
    set(y, x, c, r) { if (y >= 0 && y < rows && x >= 0 && x < cols && ch[y][x] !== "") { ch[y][x] = c; if (r != null) ro[y][x] = r; } },
    paint(y, x, r) { if (y >= 0 && y < rows && x >= 0 && x < cols) ro[y][x] = r; },
    highlight(y, x0, x1) { if (y >= 0 && y < rows) hl[y] = [x0, x1]; },
    rows() {
      const bg = sgrOf("selDim");
      return ch.map((row, y) => {
        const segs = [];
        for (let x = 0; x < cols; x++) {
          if (row[x] === "") continue;
          let r = ro[y][x];
          if (hl[y] && x >= hl[y][0] && x <= hl[y][1] && bg) r = [bg, sgrOf(r) || (/^[\d;]+$/.test(r) ? r : "")].filter(Boolean).join(";");
          const last = segs.at(-1);
          if (last && last[1] === r) last[0] += row[x]; else segs.push([row[x], r]);
        }
        return segs.map(([t, r]) => paint(r, t)).join(""); // (exactly `cols` wide already: no measuring)
      });
    },
  };
}
const HINT = "y yes · x no";

// ctx: { sessions, selId, act ({ lanes: { id: [event times] }, events }), links, motion, question, mapHits, alive,
// glyphs } -> rows exactly `cols` wide; fills ctx.mapHits ({ row0, row1, col0, col1, id, agent? }), ctx.next (ms
// until the next frame differs, null = still) and ctx.anim (the next frame is due within an ambient tick)
export function missionRows(ctx, cols, rows, now = Date.now()) {
  const motion = ctx.motion || "full", full = motion === "full", color = motion !== "off";
  const A = ctx.alive || null, set = ctx.glyphs || "safe", G = GLYPHS[set] || GLYPHS.safe, frames = spinFrames(set);
  const hits = ctx.mapHits || (ctx.mapHits = []);
  let next = Infinity;
  const wake = (ms = FRAME_MS) => { next = Math.min(next, Math.max(FRAME_MS, ms)); };
  const ta = Math.floor(now / AMBIENT_MS) * AMBIENT_MS; // ambient motion steps on one shared grid
  const calm = () => wake(ta + AMBIENT_MS - now);
  const done = () => { ctx.next = next === Infinity ? null : next; ctx.anim = next <= AMBIENT_MS; };
  if (A) observeSessions(A, ctx.sessions, now);
  const { lanes, hidden: idleHidden } = laneSessions(ctx.sessions, ctx.selId);
  const cmd = lanes.find((s) => s.mode === "axa"), work = lanes.filter((s) => s.mode !== "axa");
  const C = canvas(cols, rows);
  if (!work.length && !cmd) {
    const m = ["No sessions yet · N starts one · : talk to AXA", "No sessions yet · N starts one", "N: new session"].find((t) => width(t) + 2 <= cols) || "";
    C.put(0, 2, m, "dim");
    done();
    return C.rows();
  }
  // AXA's own agents (it runs helpers too, often several in the background): while any run, or just finished,
  // the commander gets a card of its own, first, where they grow, work, report back and fold like any session's
  const cmdAgents = !!cmd && ((cmd.helpers || []).some((h) => h.status === "running") || (!!A && [...A.agents.values()].some((b) => b.sid === cmd.id)));
  const cardSessions = [...(cmdAgents ? [cmd] : []), ...work.filter((s) => !isIdle(s, ctx.selId))], chipSessions = work.filter((s) => isIdle(s, ctx.selId));
  const steps = stepsOf(ctx.act?.events);
  const times = ctx.act?.lanes || {};
  const linksShown = (ctx.links || []).filter((k) => !k.failed && !(k.fired && now - k.fired > LINK_SHOW_MS));
  const nameById = new Map(work.map((s) => [s.id, nameOf(s)])), feedIds = new Set([...nameById.keys(), ...(cmdAgents ? [cmd.id] : [])]);
  // the agents by session, and each session's latest report-back
  const bySid = new Map(), reports = new Map();
  if (A) for (const b of A.agents.values()) {
    if (!bySid.has(b.sid)) bySid.set(b.sid, []);
    bySid.get(b.sid).push(b);
    if (b.ended && now - b.ended < REPORT_MS && !(reports.get(b.sid)?.ended > b.ended)) reports.set(b.sid, b);
  }
  // what each card has to say
  const info = cardSessions.map((s) => {
    const agents = runningAgents(s);
    const branches = A ? bySid.get(s.id) || [] : agents.map((h) => ({ sid: s.id, h, born: 0, ended: 0 }));
    // its words change only when a poll brings new data (a new session object, events or links): worked out once
    const memo = said.get(s);
    if (memo && memo.events === ctx.act?.events && memo.links === ctx.links && memo.set === set) return { s, branches, time: laneTime(s, now), ...memo.v };
    const fan = fanOf(s.helpers);
    const out = linksShown.filter((k) => k.from === s.id && !k.fired && nameById.has(k.to)).map((k) => `⇢ ${nameById.get(k.to)}`);
    const inc = linksShown.filter((k) => k.to === s.id && !k.fired && nameById.has(k.from)).map((k) => `⇠ ${nameById.get(k.from)}`);
    const git = s.git && (s.git.files || s.git.ahead) ? clean(gitText(s.git)) : "";
    const meta = [fan >= 2 ? `${G.fan} ${fan} in parallel` : agents.length ? `+${agents.length} agent${agents.length > 1 ? "s" : ""}` : "", ...out, ...inc, git].filter(Boolean).join(" · ");
    // (the same step over and over reads once, with how many times: "Edit · src/app.mjs ×6")
    const own = [];
    for (const e of steps.get(s.id) || []) {
      const text = stepLabel(e, agentNamer(s));
      if (!text) continue;
      if (own.at(-1)?.base === text) own.at(-1).n++; else own.push({ at: e.ts, base: text, n: 1 });
    }
    for (const o of own) o.text = o.n > 1 ? `${o.base} ×${o.n}` : o.base;
    const doing = laneDoing(s, ctx.question) || (s.mode === "axa" ? "its agents at work" : "");
    const recent = (own[0]?.base === doing ? own.slice(1) : own).slice(0, 8);
    const v = { doing, word: laneWord(s), meta, recent };
    said.set(s, { events: ctx.act?.events, links: ctx.links, set, v });
    return { s, branches, time: laneTime(s, now), ...v };
  });
  // the branches each card would show (sub-agents under their parent, one level deeper)
  const nameW = Math.min(16, Math.max(5, ...cardSessions.map((s) => width(nameOf(s))), ...work.map((s) => width(clean(s.name)))));
  const colW0 = cardSessions.length ? Math.floor((cols - 1) / Math.max(1, Math.min(MAX_COLS, cardSessions.length, Math.floor((cols - 1) / CARD_MIN_W)))) : cols - 1;
  const B = Math.max(4, Math.min(nameW + 1, colW0 - 24)); // a branch's run
  const runOf = (depth) => Math.max(1, B - 1 - 2 * Math.min(depth, 3));
  for (const x of info) x.views = treeOrder(x.branches).map(({ b, depth }) => [b, full ? branchView(b, now, runOf(depth)) : stillView(b, now, runOf(depth), color), Math.min(depth, 3)]).filter(([, v]) => !v.gone);
  const sel = ctx.selId;
  const cards = info.map((x) => {
    const parts = cardParts({ agents: x.views.length, meta: !!x.meta, steps: x.recent.length });
    return { id: x.s.id, min: Math.min(2, 1 + parts.length), max: 1 + parts.length, keep: x.s.id === sel, parts };
  });
  const chipText = (s) => `${look(s)[0]} ${cut(clean(s.name), 16)}${s.status === "starting" ? "" : ` ${ago(now - (s.last_event_at || s.created || now))}`}`;
  const chips = chipSessions.map((s) => ({ id: s.id, w: width(chipText(s)) }));
  const P = planMission(cards, chips, cols, rows);
  // ---------- the hub: AXA ----------
  const breathe = (id) => { if (full) calm(); return full ? breath(ta + phaseOf(id), frames, AMBIENT_MS) : G.still; };
  let hx = 1;
  if (cmd) {
    const working = cmd.status === "working";
    hx += C.put(0, hx, working ? breathe(cmd.id) : I.axa, working ? "work" : cmd.status === "waiting" ? "wait" : "title");
    hx += C.put(0, hx, " AXA  ", "title");
    hx += C.put(0, hx, laneWord(cmd), working ? "work" : cmd.status === "waiting" ? "wait" : "dim");
    const beat = heartbeat(stripBuckets(times[cmd.id], { now, n: Math.max(8, Math.min(24, Math.floor(cols / 6))), since: cmd.created || 0 }), set);
    const bx = cols - beat.length - 2;
    beat.forEach(([c, r], i) => C.put(0, bx + i, c, r));
    C.put(0, bx + beat.length, G.head, "frame");
    // AXA's voice line: moves while it talks (its voice speaking, or writing a reply), flat and dim otherwise
    if (ctx.voice && bx - hx > 30) {
      const st = talkState(ctx.voice, now), vn = Math.max(12, Math.min(20, Math.floor(cols / 7)));
      voiceCells(vn, st, now, motion).forEach(([c, r], i) => C.put(0, hx + 2 + i, c, r));
      hx += vn + 2;
      if (moving(st, now, motion)) wake();
    }
    const doing = cmd.status === "working" ? laneDoing(cmd, ctx.question) : "";
    if (doing) C.put(0, hx + 2, doing, "text", Math.max(0, bx - hx - 4));
    hits.push({ row0: 0, row1: 0, col0: 0, col1: cols - 1, id: cmd.id });
  } else C.put(0, 1, `${I.axa} AXA  offline`, "dim");
  // ---------- the lines: bus and spines ----------
  const anyCards = P.columns.some((c) => c.length);
  if (anyCards && P.ncol > 1) {
    const last = P.colX[P.ncol - 1];
    for (let x = 1; x <= last; x++) C.put(1, x, x === 1 ? G.tee : x === last ? "╮" : P.colX.includes(x) ? "┬" : G.run, "frame");
  }
  const spineTop = P.ncol > 1 ? 2 : 1;
  P.columns.forEach((col, k) => {
    const sx = P.colX[k], end = col.length ? col.at(-1).y : spineTop - 1;
    const toShelf = k === 0 ? (P.shelf.list ? P.shelf.list.at(-1).y : P.shelf.rows.length ? P.shelf.y : -1) : -1;
    const bottom = Math.max(end, toShelf);
    for (let y = spineTop; y < bottom; y++) C.put(y, sx, G.vbar, "frame");
    if (P.more[k]) C.put(col.length ? col.at(-1).y + col.at(-1).h : spineTop, sx + 3, `+${P.more[k]} more · ↑↓`, "dim");
  });
  const shelfEnd = P.shelf.list ? P.shelf.list.at(-1).y : P.shelf.rows.length ? P.shelf.y : 0;
  if (!anyCards) for (let y = 1; y < shelfEnd; y++) C.put(y, 1, G.vbar, "frame");
  // ---------- cards ----------
  const flying = (tracks, n) => {
    if (!A || !full) return [];
    const ps = A.packets.filter((p) => tracks(p)).sort((a, b) => a.start - b.start), at = [];
    for (const p of ps) {
      if (now < p.start) { wake(p.start - now); continue; }
      const cs = trailCells(p.start, now, n);
      if (cs.length) { at.push(cs.map(([c, lv]) => [c, G.trail[lv], trailRole(KIND_ROLE[p.kind], lv)])); wake(); }
    }
    const keep = at.slice(-PACKET_CAP);
    return [...keep.flatMap((cs) => cs.slice(1)), ...keep.map((cs) => cs[0])];
  };
  const where = new Map(); // session id -> { k, y } (its header), for the paths
  const arcRows = new Map(); // agent id -> { y, x } (its arc cell)
  const max = Math.max(4, ...info.map((x) => Math.max(0, ...stripBuckets(times[x.s.id], { now, n: 12 }).filter((c) => c != null))));
  P.columns.forEach((col, k) => {
    const sx = P.colX[k], cw = (k === P.ncol - 1 ? cols - 1 : P.colX[k] + P.colW - 1) - sx; // the card's width (to the next spine)
    col.forEach((pc, ci) => {
      const x = info.find((i) => i.s.id === pc.id), card = cards.find((c) => c.id === pc.id), s = x.s, isSel = s.id === sel;
      const lastInCol = ci === col.length - 1 && !(k === 0 && (P.shelf.rows.length || P.shelf.list)) && !P.more[k];
      where.set(s.id, { k, y: pc.y });
      const busy = BUSY.includes(s.status);
      // header: ├─ glyph name strip▏STATUS ........ time
      C.put(pc.y, sx, lastInCol ? G.end : G.tee, "frame");
      C.put(pc.y, sx + 1, G.run, "frame");
      const [g, , role] = look(s);
      let glyph = g, gRole = role;
      if (busy) glyph = breathe(s.id);
      if (NEEDS.includes(s.status)) { gRole = color ? mix("wait", "waitHi", wave(ta + phaseOf(s.id))) : "wait"; if (color) calm(); }
      if (s.status === "stuck" && color) { if (flicker(now)) gRole = "dim"; wake(flickerNext(now)); }
      if (s.status === "done") { const st = A?.status.get(s.id), dt = st?.since ? now - st.since : Infinity; gRole = color && dt < DONE_MS ? mix("hi", "dim", doneFade(dt)) : "dim"; if (color && dt < DONE_MS) wake(); }
      C.put(pc.y, sx + 2, glyph, gRole);
      const born = A?.born.get(s.id);
      const nRole = color && born != null && now - born < FADE_MS ? (wake(), mix("frame", "head", (now - born) / FADE_MS)) : "head";
      const nw = Math.min(nameW, Math.max(4, cw - 30));
      C.put(pc.y, sx + 4, cut(nameOf(s), nw), s.mode === "axa" ? "title" : nRole);
      const tW = width(x.time), sw = Math.max(0, Math.min(14, cw - nw - width(x.word) - tW - 10));
      let cx = sx + 5 + nw;
      if (sw >= 4) {
        const cells = stripCells(stripBuckets(times[s.id], { now, n: sw, since: s.created || 0 }), max, ["done", "idle", "off"].includes(role) ? "dim" : role);
        const pt = A?.pulses.get(s.id), head = [G.head, "frame"];
        if (color && pt != null && now >= pt && now < pt + PULSE_MS) { const f = (now - pt) / PULSE_MS, l = cells.at(-1); if (l && l[0] !== " ") l[1] = mix("hi", l[1] || "frame", f); head[1] = mix("hi", "frame", f); wake(); }
        else if (color && pt != null && now < pt) wake(pt - now);
        const shownAgents = new Set(partsFor(card.parts, pc.h).filter((p) => p.kind === "agent").map((p) => `a:${x.views[p.i][0].h.id}`));
        for (const [c, ch, r] of flying((p) => p.lane === s.id && (p.track === `l:${s.id}` || !shownAgents.has(p.track)), cells.length)) cells[c] = [ch, r];
        cells.forEach(([c, r], i) => C.put(pc.y, cx + i, c, r));
        C.put(pc.y, cx + sw, head[0], head[1]);
        cx += sw + 1;
      }
      const wordRole = role === "idle" ? "text" : role;
      C.put(pc.y, cx, x.word, wordRole);
      C.put(pc.y, sx + cw - tW, x.time, NEEDS.includes(s.status) ? "waitSoft" : "dim");
      if (isSel) C.highlight(pc.y, sx + 2, sx + cw);
      hits.push({ row0: pc.y, row1: pc.y + pc.h - 1, col0: sx, col1: sx + cw, id: s.id });
      // body
      const bodyX = sx + 4, bodyW = cw - 4, spine = lastInCol ? " " : G.vbar;
      const shown = partsFor(card.parts, pc.h);
      const agentsShown = shown.filter((p) => p.kind === "agent");
      shown.forEach((part, pi) => {
        const y = pc.y + 1 + pi;
        C.put(y, sx, spine, "frame");
        if (part.kind === "doing") {
          const hint = isSel && s.status === "waiting" && s.choices;
          const gv = NEEDS.includes(s.status) ? null : gateView(s.gate, color ? A?.gateFlash.get(s.id) : null, now);
          const rep = !hint && !gv && color && A ? reports.get(s.id) || null : null;
          if (gv && gv.state === "running") { if (color) calm(); } else if (gv) wake();
          if (rep) wake(rep.ended + REPORT_MS - now);
          const dRole = NEEDS.includes(s.status) ? "waitSoft" : TROUBLE.includes(s.status) ? "stuck" : busy ? "text" : "dim";
          if (hint) { const used = C.put(y, bodyX, cut(x.doing, Math.max(8, bodyW - width(HINT) - 2)), dRole); C.put(y, bodyX + used + 2, HINT, "key"); }
          else if (gv) C.put(y, bodyX, gateText(gv, x.doing, set), gv.state === "pass" ? mix("hi", "done", gv.t) : gv.state === "back" ? mix("waitHi", "wait", gv.t) : color ? mix("accent", "hi", wave(ta + phaseOf(s.id), 1400)) : "accent", bodyW);
          else if (rep) C.put(y, bodyX, reportLine(rep.h, rep.failed, set), rep.failed ? "stuck" : "done", bodyW);
          else if (busy && full && x.doing) {
            const since = A ? doingSince(A, s.id, x.doing, now) : 0, typed = cut(typeIn(x.doing, since, now), bodyW);
            const gs = graphemes(typed), band = shimmer(gs.length, ta, phaseOf(s.id), { speed: 1000 / AMBIENT_MS, band: 3, gap: 14 });
            let cx2 = bodyX;
            gs.forEach((c, i) => { cx2 += C.put(y, cx2, c, band[i] > 0 ? mix("text", "hi", Math.ceil(band[i] * 3) / 3) : "text"); });
            if (typed !== cut(x.doing, bodyW)) wake(); else calm();
          } else C.put(y, bodyX, x.doing || (busy ? "thinking…" : ""), dRole, bodyW);
        } else if (part.kind === "meta") C.put(y, bodyX, x.meta, "violet", bodyW);
        else if (part.kind === "step") {
          const st = x.recent[part.i];
          const t = `${ago(now - st.at).padStart(3)} `;
          C.put(y, bodyX, "·", "frame"); C.put(y, bodyX + 2, t, "frame");
          C.put(y, bodyX + 2 + width(t), st.text, "dim", bodyW - 2 - width(t));
        } else if (part.kind === "agent") {
          const [b, v, depth] = x.views[part.i], h = b.h, j = agentsShown.indexOf(part);
          const rest = agentsShown.slice(j + 1).map((p) => x.views[p.i][2]);
          const nextUp = rest.findIndex((d) => d < depth), sibs = (nextUp < 0 ? rest : rest.slice(0, nextUp)).some((d) => d === depth);
          const Bd = runOf(depth);
          let ax = bodyX;
          for (let d = 0; d < depth; d++) { C.put(y, ax, d === 0 && rest.some((dd) => dd === 0) ? G.vbar : " ", "frame"); ax += 2; }
          const run = Array.from({ length: v.run }, () => [G.run, "frame"]);
          if (full && v.mark === "spin" && v.chars === Infinity && run.length > 1) {
            const band = flowBand(run.length, ta, phaseOf(h.id));
            for (let c = 0; c < run.length; c++) if (band[c] > 0) run[c] = [G.run, mix("frame", "violet", Math.ceil(band[c] * 2) / 4)];
          }
          for (const [c, ch, r] of flying((p) => p.track === `a:${h.id}`, run.length)) run[c] = [ch, r];
          let tee = [sibs ? G.tee : G.end, "frame"];
          if (v.back != null) {
            const pk = b.failed ? [G.fail, "stuck"] : [G.done, "done"];
            if (v.back >= 0 && v.back < run.length) run[v.back] = pk; else if (v.back < 0) tee = pk;
            wake();
          }
          C.put(y, ax, tee[0], tee[1]); ax++;
          run.forEach(([c, r], i) => C.put(y, ax + i, c, r));
          const arcX = ax + Bd;
          if (v.run >= Bd) C.put(y, arcX, G.run, "frame");
          arcRows.set(h.id, { y, x: arcX, sid: s.id, name: short(h.type) });
          const mark = v.mark === "spin" ? [full ? breath(ta + phaseOf(h.id), frames, AMBIENT_MS) : G.still, "violet"]
            : v.mark === "done" ? [G.done, color ? mix("hi", "done", 1 - v.flash) : "done"]
              : v.mark === "fail" ? [G.fail, color ? mix("hi", "stuck", 1 - v.flash) : "stuck"] : [" ", ""];
          if (v.mark === "spin" && v.chars === Infinity && v.back == null) { if (full) calm(); } else if (v.mark === "spin" ? full : v.mark || v.run < Bd || v.chars !== Infinity) wake();
          C.put(y, arcX + 2, mark[0], mark[1]);
          const type = cut(short(h.type) || "agent", 18), step = h.doing ? `  ${readableStep(clean(h.doing), agentNamer(s))}` : "";
          let typeShown = type, stepShown = step;
          if (v.chars !== Infinity) { const tg = graphemes(type), sg = graphemes(step), n = v.chars; typeShown = n >= tg.length ? type : tg.slice(0, n).join(""); stepShown = n >= tg.length + sg.length ? step : n > tg.length ? sg.slice(0, n - tg.length).join("") : ""; }
          const room = sx + cw - (arcX + 4);
          const used = C.put(y, arcX + 4, typeShown, "violet", room);
          const moreA = x.views.length - agentsShown.length;
          const tail = j === agentsShown.length - 1 && moreA > 0 ? `  +${moreA} more` : "";
          C.put(y, arcX + 4 + used, cut(stepShown, Math.max(0, room - used - width(tail))) + tail, "dim", room - used);
          hits.push({ row0: y, row1: y, col0: ax, col1: sx + cw, id: s.id, agent: h.id });
        }
      });
      // blank rows inside the card (none, by the plan) and the gap below it carry the spine on
      for (let y = pc.y + 1 + shown.length; y < pc.y + pc.h; y++) C.put(y, sx, spine, "frame");
      if (P.gaps && ci < col.length - 1) C.put(pc.y + pc.h, sx, G.vbar, "frame");
    });
  });
  // ---------- the shelf: finished and idle sessions as chips ----------
  const chipAt = new Map();
  if (P.shelf.list) {
    // a row each: ├─ ✓ docs   Updated the README.   3m ago
    P.shelf.list.forEach(({ id, y }, i) => {
      const s = chipSessions.find((t) => t.id === id), [g, , role] = look(s), last = i === P.shelf.list.length - 1;
      let gRole = role === "idle" ? "dim" : role;
      if (s.status === "done") { const st = A?.status.get(s.id), dt = st?.since ? now - st.since : Infinity; gRole = color && dt < DONE_MS ? mix("hi", "done", doneFade(dt)) : "done"; if (color && dt < DONE_MS) wake(); }
      C.put(y, 1, last ? G.end : G.tee, "frame"); C.put(y, 2, G.run, "frame");
      C.put(y, 4, g, gRole);
      C.put(y, 6, cut(clean(s.name), nameW), s.id === sel ? "head" : "text");
      const t = laneTime(s, now), tx = cols - 1 - width(t);
      C.put(y, tx, t, "dim");
      const said = laneDoing(s, ctx.question) || laneWord(s).toLowerCase();
      C.put(y, 7 + nameW, said, "dim", Math.max(0, tx - 9 - nameW));
      if (s.id === sel) C.highlight(y, 4, cols - 1);
      chipAt.set(s.id, { y, x: 4 });
      hits.push({ row0: y, row1: y, col0: 1, col1: cols - 1, id: s.id });
    });
  } else if (P.shelf.rows.length) {
    const y0 = P.shelf.y;
    C.put(y0, 1, G.end, "frame"); C.put(y0, 2, G.run, "frame");
    C.put(y0, 4, "idle", "frame");
    P.shelf.rows.forEach((row, r) => row.forEach((c) => {
      const s = chipSessions.find((t) => t.id === c.id), [g, , role] = look(s), y = y0 + r;
      let gRole = role === "idle" ? "dim" : role;
      if (s.status === "done") { const st = A?.status.get(s.id), dt = st?.since ? now - st.since : Infinity; gRole = color && dt < DONE_MS ? mix("hi", "done", doneFade(dt)) : "done"; if (color && dt < DONE_MS) wake(); }
      const t = chipText(s), gwid = width(g);
      C.put(y, c.x, g, gRole);
      C.put(y, c.x + gwid, t.slice(g.length), s.id === sel ? "head" : "text");
      if (s.id === sel) C.highlight(y, c.x, c.x + c.w - 1);
      chipAt.set(s.id, { y, x: c.x });
      hits.push({ row0: y, row1: y, col0: c.x, col1: c.x + c.w - 1, id: s.id });
    }));
    const extra = P.shelf.more + idleHidden;
    if (extra > 0) {
      const lastRow = P.shelf.rows.at(-1), lx = lastRow.length ? lastRow.at(-1).x + lastRow.at(-1).w + 2 : 10;
      C.put(y0 + P.shelf.rows.length - 1, lx, lx + width(`+${extra} more · Sessions tab`) < cols ? `+${extra} more · Sessions tab` : `+${extra} more`, "dim");
    }
  }
  if (idleHidden && !P.shelf.rows.length) { const y = P.feed ? P.feed.y - 1 : P.bottom; if (y < rows) C.put(y, 4, `${idleHidden} idle hidden · Sessions tab`, "dim"); }
  // ---------- the rows left: the latest activity ----------
  if (P.feed && (work.length || cmdAgents)) {
    const { y, h } = P.feed, evs = (ctx.act?.events || []).filter((e) => e.terminal && feedIds.has(e.terminal) && ["PreToolUse", "Stop", "SubagentStop", "UserPromptSubmit", "ChainFired", "Review", "VerifyGate"].includes(e.event)).sort((a, b) => b.ts - a.ts).slice(0, h - 1);
    C.put(y, 1, "recent", "frame");
    const rule = Math.max(0, cols - 10);
    C.put(y, 8, G.run.repeat(rule), "frame");
    const who = (id) => (cmd && id === cmd.id ? cmd : work.find((t) => t.id === id));
    const ownerOf = (e) => { const s = who(e.terminal); return e.agent_id ? `${nameOf(s)} › ${agentNamer(s)(e.agent_id) || "agent"}` : nameOf(s); };
    const what = (e, s) => e.event === "PreToolUse" ? stepLabel(e, agentNamer(s)) : e.event === "Stop" ? `finished${e.message ? `: ${clean(e.message)}` : ""}` : e.event === "SubagentStart" ? `started ${short(e.agent_type) || "an agent"}` : e.event === "SubagentStop" ? "agent finished" : e.event === "UserPromptSubmit" ? "got a new instruction" : e.event === "ChainFired" ? `link from ${clean(e.from)}` : e.event === "Review" ? `review: ${e.verdict}` : "verify gate: checking its work";
    const ow = Math.min(28, Math.max(8, ...evs.map((e) => width(ownerOf(e)))));
    evs.forEach((e, i) => {
      const s = who(e.terminal);
      C.put(y + 1 + i, 1, ago(now - e.ts).padStart(4), "frame");
      C.put(y + 1 + i, 7, cut(ownerOf(e), ow), "text");
      C.put(y + 1 + i, 8 + ow, what(e, s), "dim", cols - 9 - ow);
    });
    if (!evs.length) C.put(y + 1, 7, "nothing yet", "dim");
  }
  if (!work.length && !cmdAgents) C.put(1, 4, ["No sessions yet · N starts one · : talk to AXA", "No sessions yet · N starts one", "N: new session"].find((t) => width(t) + 5 <= cols) || "", "dim");
  // ---------- motion along the lines ----------
  // a session's line from AXA: to its card's header, or along the shelf to its chip
  const lineTo = (id) => {
    const w = where.get(id);
    if (w) return trunk(P, w.k, w.y);
    const c = chipAt.get(id);
    if (!c) return null;
    const t = trunk(P, 0, c.y).slice(0, -1);
    for (let xx = 2; xx < c.x; xx++) t.push([c.y, xx]);
    return t;
  };
  const byName = (ref) => (ref.id ? ref.id : work.find((s) => clean(s.name) === ref.name || String(s.cwd || "").split("/").filter(Boolean).pop() === ref.name)?.id);
  // a working session's line carries a slow band of light from AXA to it
  if (full) for (const x of info) {
    if (x.s.status !== "working") continue;
    const cells = lineTo(x.s.id);
    if (!cells) continue;
    const band = flowBand(cells.length, ta, phaseOf(x.s.id));
    cells.forEach(([y, xx], i) => { if (band[i] > 0) C.paint(y, xx, mix("frame", "accent", Math.ceil(band[i] * 2) / 4)); });
    calm();
  }
  if (A && full) {
    const paths = [
      ...A.sends.map((d) => ({ start: d.start, ms: SEND_MS, cells: lineTo(byName(d.to)), role: "accent" })),
      ...A.ups.map((d) => ({ start: d.start, ms: SEND_MS, cells: lineTo(d.from)?.slice().reverse(), role: d.kind === "done" ? "done" : "wait" })),
      ...A.hops.map((d) => { const a = lineTo(byName(d.from)), b = lineTo(byName(d.to)); return { start: d.start, ms: HOP_MS, cells: a && b ? between(a, b) : null, role: "violet" }; }),
    ];
    const tracePath = (d, put) => {
      const n = d.cells.length, v = pathView(d.start, now, n, d.ms);
      if (!v) return;
      wake();
      const band = flowBand(n, now - d.start, 0);
      for (let i = v.lo; i < v.hi; i++) put(i, null, mix("frame", d.role, 0.35 + Math.ceil(band[i] * 2) / 4));
      for (const [i, lv] of pathTrail(d.start, now, n, d.ms).reverse()) put(i, G.trail[lv], trailRole(d.role, lv));
    };
    for (const d of paths) {
      if (now < d.start) { wake(d.start - now); continue; }
      if (!d.cells || d.cells.length < 2) continue;
      tracePath(d, (i, ch, role) => { const [y, xx] = d.cells[i]; if (ch) C.set(y, xx, ch, role); else C.paint(y, xx, role); });
    }
    // agent to agent: an arc between the two rows, just left of their marks
    for (const c of A.arcs) {
      if (now < c.start) { wake(c.start - now); continue; }
      if (now >= c.start + ARC_MS) continue;
      const rowOf = (ref) => { for (const [id, r] of arcRows) if (r.sid === c.sid && (id === ref || r.name === ref)) return r; return null; };
      const a = c.from == null ? null : rowOf(c.from), b = rowOf(c.to);
      if (!a || !b || a.y === b.y || a.x !== b.x) continue;
      const lo = Math.min(a.y, b.y), hi = Math.max(a.y, b.y), cells = [];
      for (let y = a.y; a.y < b.y ? y <= b.y : y >= b.y; y += a.y < b.y ? 1 : -1) cells.push([y, a.x]);
      tracePath({ start: c.start, ms: ARC_MS, role: "violet", cells }, (i, ch, role) => {
        const [y, xx] = cells[i];
        C.set(y, xx, ch || (y === lo ? G.arcTop : y === hi ? G.arcBot : G.vbar), ch === G.trail[0] ? "pAgent" : role);
      });
    }
  }
  if (A && full && pending(A, now)) wake();
  done();
  return C.rows();
}
