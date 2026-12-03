// `axa`: the AXA hub in your terminal.
//
// It opens on the hub, a home screen above Claude: your running sessions (the AXA commander first), your
// past chats, the agents you have, and your projects. Nothing starts until you pick something. Opening a
// session shows it live, full screen, under a one-line AXA header; Ctrl-b h (the prefix key, then h)
// brings you back to the hub, and the session keeps running.
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import { files, inHome, openUrl, pluginRoot, port, tilde, webUrl } from "../paths.mjs";
import { api } from "../daemon.mjs";
import { SOCKET, TMUX_CONF, tmuxEnv } from "../core/tmux-client.mjs";
import { ESC, I, THEME_NAMES, nerdFontInstalled, URGENCY, ago, chipOf, clean, cut, fmtTok, gitText, line, look, pad, paint, plural, reviewBadge, selLine, setIcons, setMotion, setTheme, spinner, truecolor, width } from "./draw.mjs";
import { sliceAnsi } from "./ansi.mjs";
import { BRIEF_TIMES, IDLE_DAYS, ageText, gitLine, handoffPath } from "../core/projects.mjs";
import { MODES, RECAP_IDLE_MS } from "../core/attention.mjs";
import { usd } from "../core/usage.mjs";
import { commentable } from "../core/diffcomments.mjs";
import { LiveView } from "./live.mjs";
import { agentDetail, agentName, axaStatusLine, controlRows, liveRows, msgText, selectedText } from "./control.mjs";
import { laneSessions, needTally } from "./lanes.mjs";
import { missionRows } from "./mission.mjs";
import { NEEDS as WS_NEEDS, wsHit, compose, cycleFocus, messageBody, moveSel, neighbor, normWorkspace, paneBlock, paneHeader, paneParts, paneRects, placeRef, pruneTabs, removePane, saveWorkspace, selectable, sideWidth, sidebarLines, slimOrder, slimRows, slimWanted, sidebarRows, topLine, toggleZoom, addTab, closeTab } from "./workspace.mjs";
import { AMBIENT_MS, FRAME_MS, createAlive, feedEvents, glyphSet } from "./alive.mjs";
import { createVoice, feedSpeech, feedTokens, tokensOf } from "./voiceline.mjs";
import { copyToClipboard, pasteFile, readClipboard } from "./clipboard.mjs";
import { hintKey, hitAt, makeArm, overlayHit, segSpans } from "./mouse.mjs";

const out = process.stdout;
const PREFIXES = { "C-b": 0x02, "C-a": 0x01, "C-g": 0x07, "C-\\": 0x1c };
const DEFAULTS = { theme: "axa", prefix: "C-b", bell: true, motion: "full", voice: "off", voiceName: "", voiceRate: 0, voiceMoreHint: true };
const KOKORO_KIND = { af: "American, female", am: "American, male", bf: "British, female", bm: "British, male" };
const SPEEDS = { "-2": "slowest", "-1": "slow", 0: "normal", 1: "fast", 2: "fastest" };
const MOTIONS = ["full", "reduced", "off"];
// notifications (notify.mjs): ui.json "notify": { voice, desktop }
const NOTIFY_LEVELS = ["needs-you", "all", "off"];
// the daily brief's row: off -> 07:00 -> ... -> 12:00 -> off (a time not in the list starts over at off);
// the other notify keys are kept
export function nextBrief(notify = {}) {
  const n = { ...(notify && typeof notify === "object" ? notify : {}) };
  const i = BRIEF_TIMES.indexOf(n.brief_at || "off");
  const v = BRIEF_TIMES[(i < 0 ? 0 : i + 1) % BRIEF_TIMES.length];
  if (v === "off") delete n.brief_at; else n.brief_at = v;
  return n;
}
// The bytes that repaint the rows that changed. Autowrap is off in the hub (?7l), so a glyph the terminal draws
// wider than counted can't spill onto the next row. Each changed row is erased first (2K) and then written:
// nothing from the previous screen is left behind, and the last column survives (an erase AFTER a full-width
// row starts at the last column, where the cursor stays with autowrap off, and wiped it).
// With `patch`: a changed row whose old and new forms are both plain colour text of one-column characters, the
// same width, is patched instead: only the runs of cells that changed are written (a packet moving one cell writes
// a few bytes, not the row). The two strings are walked side by side, nothing allocated per cell. Anything else
// (other escapes, wide or combining characters, a new width) is rewritten whole as above.
export function rowsOut(rows, prev = [], patch = false) {
  let o = "";
  for (let y = 0; y < rows.length; y++) {
    const r = rows[y], p = prev[y];
    if (p === r) continue;
    const d = patch && p != null ? patchRow(p, r, y) : null;
    o += d ?? `${ESC}[${y + 1};1H${ESC}[0m${ESC}[2K${r}${ESC}[0m`;
  }
  return o;
}
// one column for sure: the ranges width.mjs's fast path trusts (no combining marks, no wide or emoji characters)
const oneCol = (c) => (c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0x2ff) || (c >= 0x2010 && c <= 0x2027) || (c >= 0x2030 && c <= 0x205f) || (c >= 0x2190 && c <= 0x23ff) || (c >= 0x2500 && c <= 0x27bf);
const GAP = 4; // changed runs this close are written as one (a cursor move costs more than a few cells)
// The bytes that turn row `a` into row `b` on screen row y, or null when that can't be done cell by cell. The
// common start and end are skipped by plain character comparison; only the middle is walked cell by cell.
export function patchRow(a, b, y) {
  const na = a.length, nb = b.length;
  let p = 0;
  while (p < na && p < nb && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  let q = 0; // common end (it may not start inside an escape)
  while (q < na - p && q < nb - p && a.charCodeAt(na - 1 - q) === b.charCodeAt(nb - 1 - q)) q++;
  // back to the start of the cell / escape the difference is in
  let i = 0, x = 0, sgr = "";
  // walk the common start once (both rows are the same there): its column and colour
  const esc = (s, k) => { // an SGR escape at k -> [end, codes] or null
    if (s.charCodeAt(k + 1) !== 91) return null;
    let j = k + 2;
    while (j < s.length) { const d = s.charCodeAt(j); if ((d >= 48 && d <= 57) || d === 59) j++; else break; }
    return s.charCodeAt(j) === 109 ? [j + 1, s.slice(k + 2, j)] : null;
  };
  const addSgr = (cur, codes) => (!codes || codes === "0" ? "" : cur ? `${cur};${codes}` : codes);
  while (i < p) {
    const c = b.charCodeAt(i);
    if (c === 27) { const e = esc(b, i); if (!e) return null; if (e[0] > p) break; sgr = addSgr(sgr, e[1]); i = e[0]; continue; }
    if (!oneCol(c)) return null;
    if (i + 1 > p) break;
    i++; x++;
  }
  // from here both rows are walked side by side
  let ia = i, ib = i, sa = sgr, sb = sgr;
  const endA = na - q, endB = nb - q;
  let o = "", run = "", pend = "", gap = -1, cur = null;
  const put = (s2, c) => { let t = ""; if (s2 !== cur) { cur = s2; t = s2 ? `${ESC}[0;${s2}m` : `${ESC}[0m`; } return t + String.fromCharCode(c); };
  for (;;) {
    // the rest is the same text in the same colour: done
    if (ia >= endA && ib >= endB && na - ia === nb - ib && sa === sb) break;
    let ca = -1, cb = -1;
    while (ia < na) { const c = a.charCodeAt(ia); if (c !== 27) { if (!oneCol(c)) return null; ca = c; ia++; break; } const e = esc(a, ia); if (!e) return null; sa = addSgr(sa, e[1]); ia = e[0]; }
    while (ib < nb) { const c = b.charCodeAt(ib); if (c !== 27) { if (!oneCol(c)) return null; cb = c; ib++; break; } const e = esc(b, ib); if (!e) return null; sb = addSgr(sb, e[1]); ib = e[0]; }
    if ((ca < 0) !== (cb < 0)) return null; // not the same width
    if (ca < 0) break;
    if (ca !== cb || sa !== sb) {
      // (the colour state runs on through the unchanged cells held in `pend`: they're written if the run goes on)
      if (gap < 0) { cur = null; run = `${ESC}[${y + 1};${x + 1}H`; } else run += pend;
      run += put(sb, cb); pend = ""; gap = 0;
    } else if (gap >= 0) {
      if (gap < GAP) { pend += put(sb, cb); gap++; } else { o += run + `${ESC}[0m`; run = ""; pend = ""; gap = -1; }
    }
    x++;
  }
  if (gap >= 0) o += run + `${ESC}[0m`;
  return o;
}

// Key hints [[key, text], ...] that fit in n columns as whole hints (` k  text  ` each): the ones that don't
// fit are left out instead of being cut mid-word
export function fitHints(hints, n) {
  let used = 0;
  const outH = [];
  for (const h of hints) { const w = width(` ${h[0]} `) + width(` ${h[1]}  `); if (used + w > n) break; outH.push(h); used += w; }
  return outH;
}
// A project card's chip: the most urgent open session in the session list's own words and colors
// ("NEEDS YOU", "STUCK"), else how many are open, else how long it has been idle
export const URGENT = ["waiting", "needs_trust", "stuck", "failed", "limited"];
export function projectChip(sessions = [], open = 0, idleFor = "") {
  const busy = URGENT.map((st) => sessions.find((s) => s.status === st)).find(Boolean);
  return busy ? chipOf({ status: busy.status, mode: "claude" }) : open ? [` ${open} OPEN `, "chipIdle"] : idleFor ? [` idle ${idleFor} `, "chipOff"] : ["", ""];
}
// ---------- the keymap: one per screen. The footer shows the first FOOTER_KEYS of the current screen (most used
// first); the help (?) lists all of them from the same table, so the two can't drift. [key, what it does]
export const KEYMAP = {
  control: [["⏎", "open"], ["Space", "next that needs you"], ["y/x", "answer"], [":", "talk to AXA"], ["w", "what's up"], ["↑↓", "pick session"], ["→", "chats"], ["PgUp", "AXA's messages"], ["d", "changes"], ["m", "voice on/off"], ["Esc", "stop the voice"], ["drag", "copy"]],
  sessions: [["⏎", "open"], ["d", "changes"], ["g", "goal"], ["v", "checks"], ["r", "rename"], ["X", "close"], ["/", "filter"]],
  chats: [["⏎", "resume"], ["/", "search"]],
  agents: [["⏎", "give a task"], ["/", "search"]],
  projects: [["⏎", "open"], ["g", "goal"], ["r", "review"], ["h", "handoff"], ["N", "new"], ["w", "worktree"], ["s", "shell"], ["/", "filter"]],
  workspace: [["⏎", "put in a pane"], ["→", "type in the panes"], ["|", "side by side"], ["-", "stacked"], ["z", "zoom"], ["+", "new layout"], ["Space", "next that needs you"], ["⌫", "remove the pane"], ["[", "previous layout"], ["]", "next layout"], ["Esc", "back to Control"]],
  global: [["Ctrl+P", "commands: sessions, projects, actions, settings"], ["Space", "the next session that needs you"], ["Tab / 1-6", "switch panel"], ["n", "notifications"], ["L", "review queue"], ["$", "usage"], ["N", "new session"], ["a", "the AXA commander"], [",", "settings"], ["o", "web console"], ["R", "refresh"], ["?", "all keys"], ["q", "quit (sessions keep running)"]],
};
export const FOOTER_KEYS = 6;
// The key a keymap entry stands for, as the hub's key handler receives it ("⏎" -> Enter, "→" -> the arrow), or
// null for what isn't one key the palette can press (↑↓, drag, y/x, PgUp, Tab / 1-5, Ctrl+P itself, Esc)
const GLYPH_KEYS = { "⏎": "\r", "→": "\x1b[C", "←": "\x1b[D", Space: " " };
export const paletteKey = (k) => GLYPH_KEYS[k] ?? ([...k].length === 1 && /^[\x21-\x7e]$/.test(k) ? k : null);
// Synchronized output (mode 2026): a frame between BSU and ESU is shown at once, never half-drawn. Probed once
// (DECRQM); the reply "CSI ? 2026 ; Ps $ y" with Ps 1 or 2 means supported. No reply: never used.
export const SYNC_PROBE = "\x1b[?2026$p";
export function syncReply(d) {
  const m = /\x1b\[\?2026;(\d)\$y/.exec(d);
  return m ? { supported: m[1] === "1" || m[1] === "2", rest: d.replace(m[0], "") } : { supported: null, rest: d };
}
export const syncFrame = (o, on) => (on && o ? `\x1b[?2026h${o}\x1b[?2026l` : o);
// Ctrl+P's fuzzy match: the query's letters in order; consecutive letters and word starts score higher. null: no match
export function fuzzyScore(q, text) {
  q = String(q || "").toLowerCase().replace(/\s+/g, "");
  if (!q) return 0;
  const t = String(text || "").toLowerCase();
  let from = 0, last = -2, score = 0;
  for (const ch of q) {
    const j = t.indexOf(ch, from);
    if (j < 0) return null;
    score += j === last + 1 ? 3 : j === 0 || /[\s\-_/.]/.test(t[j - 1]) ? 2 : 0.5;
    last = j; from = j + 1;
  }
  return score - t.length * 0.01;
}
export const rankPalette = (entries, q) => entries.map((e) => ({ e, s: fuzzyScore(q, `${e.label} ${e.kind} ${e.key || ""}`) })).filter((x) => x.s !== null).sort((a, b) => b.s - a.s).map((x) => x.e);
export const PANEL_NAMES = { control: "Control", sessions: "Sessions", chats: "Chats", agents: "Agents", projects: "Projects", workspace: "Workspace" };
// the help's key sections, from KEYMAP
export const keymapHelp = () => [
  { text: "Everywhere in the hub", role: "head" }, ...KEYMAP.global.map(([k, t]) => ({ text: `  ${k.padEnd(11)} ${t}` })),
  ...Object.entries(PANEL_NAMES).flatMap(([p, name]) => [{ text: "" }, { text: name, role: "head" }, { text: `  ${KEYMAP[p].map(([k, t]) => `${k} ${t}`).join(" · ")}` }]),
];
// spoken summaries (summary.mjs): ui.json "voiceSummary"
const SUMMARY_HINT = { model: "a short summary (a fast model writes it)", "first-paragraph": "their first paragraph", full: "all of it" };
// the narrator (narrator.mjs, anticipate.mjs): ui.json "voiceVerbosity", "voiceEarcons", "voiceQuiet"
const VERBOSITY_HINT = { normal: "normal: what needs you, finished work, heads-ups", quiet: "quiet: only what needs you", chatty: "chatty: all progress too" };
const MODE_HINT = { live: "live: as it happens", digest: "digest: only one-way doors and failures interrupt", quiet: "quiet: nothing interrupts (w asks)" };
export const QUIET_HOURS = ["off", "22:00-07:00", "23:00-08:00", "21:00-07:00"];
const NOTIFY_HINT = { "needs-you": "what needs you (and finished work, spoken)", all: "everything", off: "off" };
const PANELS = ["control", "sessions", "chats", "agents", "projects", "workspace"];
const TITLES = { control: "Control", sessions: "Sessions", chats: "Chats", agents: "Agents", projects: "Projects", workspace: "Workspace" };

export async function runTui() {
  // ---------- settings: ~/.axa/ui.json ----------
  let cfg = { ...DEFAULTS };
  try { cfg = { ...DEFAULTS, ...JSON.parse(readFileSync(files.ui, "utf8")) }; } catch {}
  const saveCfg = () => { try { writeFileSync(files.ui, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 }); chmodSync(files.ui, 0o600); } catch {} };
  // settings from v1 (theme "terminal"/"hud") move to the v2 look once; after that your choice sticks
  if (cfg.version !== 2 || !cfg.icons) { cfg = { ...cfg, theme: "axa", icons: nerdFontInstalled() ? "nerd" : "plain", version: 2 }; saveCfg(); }
  setTheme(cfg.theme === "axa" && !truecolor() && !process.env.AXA_TRUECOLOR ? "terminal" : cfg.theme);
  setIcons(cfg.icons);
  // motion: your setting; AXA_REDUCED_MOTION=1 turns "full" down to "reduced"
  const envReduced = /^(1|true|yes)$/i.test(process.env.AXA_REDUCED_MOTION || "");
  const motionNow = () => { const m = MOTIONS.includes(cfg.motion) ? cfg.motion : "full"; return m === "full" && envReduced ? "reduced" : m; };
  setMotion(motionNow());
  // voice: the daemon reads the commander's replies aloud; AXA_VOICE=1/0 forces it on/off
  const voiceEnv = process.env.AXA_VOICE === "1" ? "on" : process.env.AXA_VOICE === "0" ? "off" : null;
  const voiceOn = () => (voiceEnv || cfg.voice) === "on";
  const noColor = !!process.env.NO_COLOR || process.env.TERM === "dumb";
  const prefixByte = () => String.fromCharCode(PREFIXES[cfg.prefix] ?? 0x02);
  const keyName = () => cfg.prefix.replace("C-", "Ctrl-");

  // ---------- state ----------
  let W = out.columns || 120, H = out.rows || 36;
  let data = { sessions: [], chats: [], projects: [], agents: [], links: [] };
  let err = "", screen = "hub", live = null, overlay = null, prefix = false, toast = null, quitting = false;
  let focus = 0; // which hub panel
  const sel = { control: 0, sessions: 0, chats: 0, agents: 0, projects: 0, workspace: 0 }, scroll = { control: 0, sessions: 0, chats: 0, agents: 0, projects: 0, workspace: 0 };
  const filter = { control: "", sessions: "", chats: "", agents: "", projects: "", workspace: "" };
  // what the live lanes have seen (alive.mjs): new events fly as packets, agents grow and fold, lanes slide
  const alive = createAlive(), glyphs = glyphSet();
  const voice = createVoice(); // AXA talking: its voice speaking, or the commander writing a reply (voiceline.mjs)
  let act = null, ctlSel = null, focusInput = false, cmdInput = ""; // Control: activity, selected session, the commander box
  let cmdMsgs = [], cmdChat = null, cmdScroll = 0; // the commander's conversation, and how far you've scrolled it back
  // a drag over the commander's text: { startRow, startCol, endRow, endCol, scroll, dragged, done } (screen rows/cols)
  let cmdSel = null;
  let ctl = { mapHits: [], chatHits: [] }, zone = "map", chatSel = 0, ctlAgent = null; // Control's focus: the map (sessions) or the recent chats
  let filtering = false; // typing into the focused panel's filter
  let pendingSend = null; // { id, text }: typed into a session as soon as it's ready (e.g. a commander just started)
  let prevStatus = null;
  let notes = []; // notifications from the daemon (oldest first); cfg.notifySeen: the newest you've seen
  // the mouse: approve takes two clicks (the first arms it for 4 s); what the title, alert bar and footer
  // drew where (hit boxes, rebuilt every frame); the list area the wheel scrolls
  const approveArm = makeArm(4000);
  let titleHits = [], alertHits = [], footHits = [], alertY = 0, footY = 0, listArea = null;

  const call = (path, opts = {}) => api(path, { ...opts, headers: { "x-axa-client": "tui", ...(opts.headers || {}) } });
  // (short confirmations: a 3 s toast)
  const flash = (text, ms = 3000) => { toast = { text, until: Date.now() + ms }; schedule(); setTimeout(schedule, ms + 50); };

  // ---------- data ----------
  const byUrgency = (a, b) => URGENCY.indexOf(a.status) - URGENCY.indexOf(b.status) || (b.last_event_at || b.created) - (a.last_event_at || a.created);
  const commander = () => data.sessions.find((s) => s.mode === "axa" && s.alive) || null;
  // the sessions panel order (also Ctrl-b n/p order): the commander first, then by what needs you
  const orderedSessions = () => [...data.sessions.filter((s) => s.mode === "axa"), ...data.sessions.filter((s) => s.mode !== "axa").sort(byUrgency)];
  const nameOf = (s) => (s.mode === "axa" ? "AXA commander" : clean(s.name));
  const where = (cwd) => (cwd === homedir() ? "~" : tilde(cwd));
  // sessions waiting on a prompt, other than the one you're looking at
  // (and, on the Workspace, other than the ones in its panes: those show it in their own amber title bar)
  const waitingOthers = () => { const shown = wsShownIds(); return data.sessions.filter((s) => ["waiting", "needs_trust"].includes(s.status) && s.choices && !(screen === "live" && s.id === live?.id) && !shown.has(s.id)); };
  const question = (c) => { const ls = c.question.split("\n").map(clean).filter(Boolean); return [...ls].reverse().find((l) => l.includes("?")) || ls.at(-1) || "a prompt"; };
  const yesOpt = (c) => c.options.find((o) => /^yes\b/i.test(o.label)) || c.options[0];
  const noOpt = (c) => c.options.find((o) => /^no\b/i.test(o.label)) || c.options.at(-1);
  // what a click on Approve would approve: this session and this very prompt
  const armKey = (s) => `${s.id}\n${s.choices?.question}\n${yesOpt(s.choices)?.n}`;

  let voiceState = null; // what the daemon's voice is doing ("speaking summary"), shown in the status bar
  async function pollSessions() {
    try { data.sessions = await call("/api/terms"); err = ""; } catch (e) { err = e.message; }
    if (voiceOn()) call("/api/voice/now").then((v) => { if (v.now !== voiceState) { voiceState = v.now; schedule(); } }, () => {});
    syncFocus();
    afterPoll();
  }
  async function pollNotes() {
    try { notes = (await call("/api/notifications?limit=200")).items || []; schedule(); } catch {}
  }
  const unread = () => notes.filter((n) => n.at > (cfg.notifySeen || 0)).length;
  async function pollHub() {
    try { data = await call("/api/hub?chats=200"); err = ""; } catch (e) { err = e.message; }
    afterPoll();
  }
  function afterPoll() {
    const now = new Map(data.sessions.map((s) => [s.id, s.status]));
    if (cfg.bell && prevStatus && data.sessions.some((s) => ["waiting", "needs_trust", "stuck"].includes(s.status) && prevStatus.get(s.id) !== s.status)) out.write("\x07");
    prevStatus = now;
    if (live && !live.dead && !data.sessions.some((s) => s.id === live.id && s.alive)) live.dead = "This session has ended.";
    if (pendingSend) {
      const s = data.sessions.find((x) => x.id === pendingSend.id);
      if (!s?.alive) pendingSend = null;
      else if (["ready", "done"].includes(s.status) && !s.awaiting_permission) {
        const p = pendingSend; pendingSend = null;
        call(`/api/terms/${p.id}/input`, { method: "POST", body: { text: p.text } }).then(() => flash(`sent to ${nameOf(s)}`), (e) => flash(`couldn't send: ${e.message}`));
      }
    }
    schedule();
  }

  // ---------- the hub: tabs, a list on the left, a live preview of the selection on the right ----------
  const match = (text, q) => !q || text.toLowerCase().includes(q.toLowerCase());
  const sameAgent = (type, name) => type === name || type.split(":").pop() === name.split(":").pop();
  const busyOf = (a) => data.sessions.flatMap((s) => (s.helpers || []).filter((h) => h.status === "running" && sameAgent(h.type, a.name)).map((h) => ({ s, h })));
  const chatWhere = (c) => (c.cwd === homedir() ? "~" : c.project);
  function items(panel) {
    const q = filter[panel];
    if (panel === "sessions") {
      const list = orderedSessions().filter((s) => s.alive || s.mode !== "axa").filter((s) => match(`${nameOf(s)} ${s.cwd} ${s.doing || ""}`, q));
      return [...(commander() || q ? [] : [{ kind: "commander-off" }]), ...list.map((s) => ({ kind: "session", s }))];
    }
    if (panel === "chats") return data.chats.filter((c) => match(`${c.title} ${c.project} ${c.cwd}`, q)).map((c) => ({ kind: "chat", c }));
    if (panel === "agents") return data.agents.filter((a) => match(`${a.name} ${a.source} ${a.description}`, q)).map((a) => ({ kind: "agent", a }));
    return [...data.projects.filter((p) => match(`${p.name} ${p.path}`, q)).map((p) => ({ kind: "project", p })), ...(q ? [] : [{ kind: "home" }])];
  }
  const counts = () => ({ control: needTally(data.sessions).total || "", sessions: data.sessions.filter((s) => s.alive).length, chats: data.chats.length, agents: data.agents.length, projects: data.projects.length, workspace: wsTab().panes.length || "" });

  // a list entry: two lines, [left segments, right segments] each
  function entry(it) {
    if (it.kind === "commander-off") return [[[[`${I.axa} `, "dim"], ["AXA commander", "dim"]], [[" OFF ", "chipOff"]]], [[["  Enter starts it", "dim"]], []]];
    if (it.kind === "session") {
      const s = it.s, [g, , role] = look(s), cmd = s.mode === "axa";
      const icon = cmd ? I.axa : s.status === "working" || s.status === "starting" ? g : s.mode === "shell" ? I.shell : I.session;
      const sub = cmd ? "the commander" : `${where(s.worktree?.repo || s.cwd)}${s.git ? `  ${I.branch} ${s.git.branch}${s.git.files ? ` +${s.git.added} -${s.git.removed}` : ""}` : ""}`;
      const rb = reviewBadge(s), rbRole = { approve: "done", warn: "waitSoft", block: "stuck" }[s.review?.verdict] || "dim";
      return [[[[`${icon} `, cmd ? "title" : role], [nameOf(s), cmd ? "title" : "head"]], [chipOf(s)]], [[["  " + sub, "dim"]], [[rb ? `${rb}  ` : "", rbRole], [s.usage?.tokens ? `${fmtTok(s.usage.tokens)}` : "", "dim"]]]];
    }
    if (it.kind === "chat") {
      const c = it.c;
      return [[[[`${c.open_in ? I.open : I.chat} `, c.open_in ? "work" : "dim"], [clean(c.title), "head"]], []], [[[`  ${chatWhere(c)}${c.branch && c.branch !== "HEAD" ? `  ${I.branch} ${c.branch}` : ""}`, "dim"]], [[ago(c.updated), "dim"]]]];
    }
    if (it.kind === "agent") {
      const a = it.a, n = busyOf(a).length;
      return [[[[`${n ? spinner() : I.agent} `, n ? "work" : a.source === "axa" ? "accent" : "violet"], [a.name, "head"]], [[n ? ` ${n} RUNNING ` : "", "chipWork"]]], [[["  " + clean(a.description), "dim"]], []]];
    }
    if (it.kind === "project") {
      const p = it.p, r = p.review, lc = r?.git?.last_commit, idle = r?.idle_days != null && r.idle_days >= IDLE_DAYS;
      const chip = projectChip(r?.sessions, p.sessions, idle ? ageText(Date.now() - lc.at) : "");
      // the last commit's age before its subject: a long subject is what gets cut
      const sub = r?.git ? `${gitLine(r.git)}${lc ? ` · ${ageText(Date.now() - lc.at)} ago: ${clean(lc.subject)}` : ""}` : `${where(p.path)}  ${gitText(p.git)}`;
      return [[[[`${I.project} `, idle ? "dim" : "accent"], [p.name, idle ? "dim" : "head"]], [chip]], [[["  " + sub, "dim"]], []]];
    }
    return [[[[`${I.home} `, "accent"], ["Home folder", "head"]], []], [[["  a session in ~", "dim"]], []]];
  }
  function listRows(panel, x, y0, w, h) {
    const list = items(panel), rows = [];
    sel[panel] = Math.max(0, Math.min(sel[panel], list.length - 1));
    const per = 3, fit = Math.max(1, Math.floor((h + 1) / per)); // two lines and a gap per entry
    if (sel[panel] < scroll[panel]) scroll[panel] = sel[panel];
    if (sel[panel] >= scroll[panel] + fit) scroll[panel] = sel[panel] - fit + 1;
    scroll[panel] = Math.max(0, Math.min(scroll[panel], Math.max(0, list.length - fit)));
    for (let i = scroll[panel]; i < list.length && rows.length + 2 <= h; i++) {
      const isSel = i === sel[panel], on = isSel ? (screen === "hub" && !overlay ? "sel" : "selDim") : null;
      for (const [segs, right] of entry(list[i])) {
        rows.push(paint(isSel ? "frameOn" : "", isSel ? "▌" : " ") + line(segs, w - 1, right, on));
        hits.push({ x0: x, x1: x + w - 1, y: y0 + rows.length - 1, panel, i });
      }
      if (rows.length < h) rows.push(" ".repeat(w));
    }
    if (!list.length) {
      const msg = filter[panel] ? "nothing matches" : { sessions: "nothing running yet", chats: "no chats yet", agents: "no agents found", projects: "no projects found" }[panel];
      rows.push(line([[`  ${msg}`, "dim"]], w));
      if (!filter[panel] && panel === "sessions") rows.push(line([["  N starts a session · a the commander", "dim"]], w));
    }
    const more = list.length - scroll[panel] - fit;
    while (rows.length < h) rows.push(" ".repeat(w));
    if (more > 0) rows[h - 1] = line([[`  ↓ ${more} more`, "dim"]], w);
    if (scroll[panel] > 0) rows[0] = line([[`  ↑ ${scroll[panel]} more`, "dim"]], w);
    return rows;
  }

  // ---------- preview ----------
  // hang: the indent of a paragraph's wrapped lines (a bullet's text lines up under its first word)
  const wrapText = (text, w, indent = "", hang = indent) => {
    const outL = [];
    for (const para of String(text ?? "").replace(/\r/g, "").split("\n")) {
      let cur = indent;
      for (const word of para.split(/(\s+)/)) {
        if (!word) continue;
        if (width(cur + word) > w && cur.trim()) { outL.push(cur.trimEnd()); cur = hang + word.trimStart(); }
        else cur += word;
      }
      outL.push(cur.trimEnd());
    }
    return outL;
  };
  // A session's screen, with its colors, from tmux, without blocking a frame: the capture runs in the background
  // and its result lands in the next frame. done(text | null) once it's back; one capture per key at a time.
  const capturing = new Set();
  function capture(key, id, done) {
    if (capturing.has(key)) return;
    capturing.add(key);
    let text = "", timer = null;
    const p = spawn("tmux", ["-L", SOCKET, "capture-pane", "-p", "-e", "-t", `=axa-${id}:`], { env: tmuxEnv(), stdio: ["ignore", "pipe", "ignore"] });
    const end = (ok) => { if (!capturing.delete(key)) return; clearTimeout(timer); try { done(ok ? text : null); } catch {} schedule(); };
    p.stdout.setEncoding("utf8");
    p.stdout.on("data", (d) => { text += d; });
    p.on("close", (code) => end(code === 0));
    p.on("error", () => end(false));
    timer = setTimeout(() => { try { p.kill(); } catch {} end(false); }, 2000);
  }
  // the session's screen (refreshed while it's selected)
  const shots = new Map(); // id -> { at, lines }
  function screenOf(id) {
    const c = shots.get(id);
    if (!c || Date.now() - c.at >= 400) capture(`screen:${id}`, id, (txt) => shots.set(id, { at: Date.now(), lines: txt != null ? txt.replace(/\n+$/, "").split("\n") : shots.get(id)?.lines || [] }));
    return c?.lines || [];
  }
  // The commander's status, read off the bottom of its screen the way Claude Code draws it:
  //   ✽ Whirring… (5s · ↓ 343 tokens)      <- activity, above the input box
  //   ──────── / ❯ input / ────────
  //   ⏵⏵ auto mode on · esc to interrupt   <- the status line(s), below it
  // Returns { mode, activity, lines } with the lines in their own colors (plain under NO_COLOR).
  let statusCache = { at: 0, id: null, st: { mode: "", activity: "", lines: [] } };
  const plain = (s) => s.replace(/\x1b\[[0-9;:?]*[ -/]*[@-~]/g, "");
  function commanderStatus() {
    const c = commander();
    if (!c) return { mode: "", activity: "", lines: [] };
    if (statusCache.id === c.id && Date.now() - statusCache.at < 2000) return statusCache.st; // (read every 2 s: each read starts a process)
    capture(`status:${c.id}`, c.id, (txt) => {
      statusCache = txt != null ? { at: Date.now(), id: c.id, st: parseStatus(txt) } : { ...statusCache, at: Date.now() };
      if (txt != null) feedTokens(voice, tokensOf(statusCache.st.activity), Date.now()); // its reply's tokens rising: it's writing
    });
    return statusCache.id === c.id ? statusCache.st : { mode: "", activity: "", lines: [] };
  }
  function parseStatus(text) {
    const raw = text.replace(/\n+$/, "").split("\n").slice(-40), txt = raw.map(plain);
    const rules = txt.map((t, i) => (/^\s*─{12,}\s*$/.test(t) ? i : -1)).filter((i) => i >= 0);
    const st = { mode: "", activity: "", lines: [] };
    if (rules.length >= 2) {
      const [top, bottom] = rules.slice(-2);
      st.lines = raw.slice(bottom + 1).filter((_, i) => txt[bottom + 1 + i].trim()).slice(0, 3).map((l) => (noColor ? plain(l) : l));
      for (let i = top - 1; i >= Math.max(0, top - 3); i--) if (txt[i].trim()) { if (/…|\(\d+[smh]\b|tokens/.test(txt[i])) st.activity = noColor ? plain(raw[i]) : raw[i]; break; }
    }
    const foot = st.lines.map(plain).join("\n");
    const m = /⏵⏵\s*(accept edits|auto mode|bypass permissions)\s+on/i.exec(foot) || /⏸\s*(plan mode)\s+on/i.exec(foot);
    st.mode = m ? m[1].toLowerCase().replace("bypass permissions", "bypass perms") : rules.length >= 2 ? "default mode" : "";
    return st;
  }
  const chatCache = new Map(); // id -> { updated, msgs, loading }
  function messagesOf(c) {
    const m = chatCache.get(c.id);
    if (m && m.updated === c.updated) return m.msgs;
    if (!m?.loading) {
      chatCache.set(c.id, { ...m, loading: true });
      call(`/api/chats/${c.id}/messages?limit=16`).then((msgs) => { chatCache.set(c.id, { updated: c.updated, msgs }); schedule(); }, () => chatCache.set(c.id, { updated: c.updated, msgs: [] }));
    }
    return m?.msgs || null;
  }
  function previewRows(it, w, h) {
    const P = []; // [segs, right, role-on]
    const head = (icon, iconRole, title, chip) => { P.push([[], [], "pvHead"]); P.push([[[`  ${icon}  `, iconRole], [title, "pvHead"]], chip ? [chip, ["  ", ""]] : [], "pvHead"]); };
    const meta = (text) => { P.push([[[`  ${text}`, "barDim"]], [], "pvHead"]); P.push([[], [], "pvHead"]); };
    const gap = () => P.push([[], [], "pv"]);
    // note: shown as written after the label (a file name keeps its case)
    const label = (text, note = "") => P.push([[[`  ${text.toUpperCase()}`, "accent"], [note ? `  ${note}` : "", "dim"]], [], "pv"]);
    const para = (text, role = "text", indent = "  ", hang = indent) => { for (const l of wrapText(text, w - 3, indent, hang)) P.push([[[l, role]], [], "pv"]); };
    let pinned = []; // rows kept at the bottom when the rest doesn't fit (a project's action keys)
    // (the rule stops one column short of the edge: longer, it would be cut with a "…")
    const rule = (text = "") => { const t = `  ${text ? text.toUpperCase() + " " : ""}`; P.push([[[t, "dim"], ["─".repeat(Math.max(0, w - width(t) - 1)), "frame"]], [], "pv"]); };
    let tail = null; // rows (already rendered) that fill the rest from the bottom up
    if (!it) { head(I.search, "dim", "Nothing selected"); }
    else if (it.kind === "commander-off" || (it.kind === "session" && it.s.mode === "axa" && !it.s.alive)) {
      head(I.axa, "title", "AXA commander", [" OFF ", "chipOff"]);
      gap();
      para("One Claude session that runs the others. Tell it what you want across projects (\"keep going on v7 in launches, and have feed fix its phone layout\"): it opens a session per project, hands each its work, checks the results and reports back.");
      gap(); para("Routine approvals are handled for you; only one-way doors (shipping, deploying, spending) wait for you here.", "dim");
      gap(); P.push([[["  ", ""], [" Enter ", "keycap"], [" start it", "dim"]], [], "pv"]);
    } else if (it.kind === "session") {
      const s = it.s;
      head(s.mode === "axa" ? I.axa : s.mode === "shell" ? I.shell : I.session, s.mode === "axa" ? "title" : look(s)[2], nameOf(s), chipOf(s));
      meta([where(s.cwd), gitText(s.git), s.usage?.tokens ? `${I.tokens} ${fmtTok(s.usage.tokens)} tokens${s.usage.budget ? ` of ${fmtTok(s.usage.budget)}` : ""}` : "", s.worktree ? `${I.worktree} worktree` : ""].filter(Boolean).join("   "));
      gap();
      if (["waiting", "needs_trust"].includes(s.status) && s.choices) {
        para(question(s.choices), "wait");
        P.push([[["  ", ""], [" y ", "keycap"], [` ${cut(yesOpt(s.choices).label, 30)}   `, "waitSoft"], [" x ", "keycap"], [` ${cut(noOpt(s.choices).label, 30)}`, "waitSoft"]], [], "pv"]);
        gap();
      } else if (s.status === "done" && s.last_report) { label("Last report"); for (const l of wrapText(clean(s.last_report), w - 2, " ").slice(0, 4)) P.push([[[l, "text"]], [], "pv"]); gap(); }
      else if (s.doing) { P.push([[[` ${look(s)[0]} `, look(s)[2]], [clean(s.doing), "text"]], [], "pv"]); gap(); }
      const hs = (s.helpers || []).filter((x) => x.status === "running" || Date.now() - x.at < 10 * 60_000);
      if (hs.length) {
        label("Agents");
        for (const x of hs.slice(-4)) P.push([[[` ${x.status === "running" ? spinner() : I.done} `, x.status === "running" ? "work" : "done"], [x.type, "head"], [`  ${clean(x.doing || x.desc || "")}`, "dim"]], [[x.calls ? plural(x.calls, "step") : "", "dim"]], "pv"]);
        gap();
      }
      rule("screen");
      tail = s.alive ? screenOf(s.id) : [paint("dim", " this session has ended")];
    } else if (it.kind === "chat") {
      const c = it.c;
      head(I.chat, "accent", clean(c.title), c.open_in ? [" OPEN ", "chipWork"] : null);
      meta([chatWhere(c) === "~" ? "~" : where(c.cwd), c.branch && c.branch !== "HEAD" ? `${I.branch} ${c.branch}` : "", `updated ${ago(c.updated)}${ago(c.updated) === "now" ? "" : " ago"}`].filter(Boolean).join("   "));
      gap();
      const msgs = messagesOf(c);
      if (!msgs) para("loading…", "dim");
      else if (!msgs.length) para("no messages to show", "dim");
      else {
        // newest at the bottom, like the chat itself
        const body = [];
        for (const m of msgs) {
          if (m.role === "system") { for (const l of wrapText(clean(`⚙ supervisor · ${m.text}`), w - 3, "  ").slice(0, 3)) body.push(line([[l, "dim"]], w, [], "pv")); body.push(line([], w, [], "pv")); continue; }
          body.push(line([[` ${m.role === "you" ? I.you : I.claude} `, m.role], [m.role === "you" ? "You" : "Claude", m.role]], w, [], "pv"));
          const plain = m.text.replace(/```[\s\S]*?```/g, "[code]").replace(/\*\*|__|`/g, "").replace(/^#+\s*/gm, "").replace(/\n{2,}/g, "\n");
          for (const l of wrapText(clean(plain), w - 4, "   ").slice(0, m.role === "you" ? 6 : 8)) body.push(line([[l, m.role === "you" ? "text" : "dim"]], w, [], "pv"));
          body.push(line([], w, [], "pv"));
        }
        tail = body;
      }
    } else if (it.kind === "agent") {
      const a = it.a, busy = busyOf(a);
      head(I.agent, a.source === "axa" ? "accent" : "violet", a.name, busy.length ? [` ${busy.length} RUNNING `, "chipWork"] : [` ${a.source.toUpperCase()} `, "chipIdle"]);
      meta([`model ${a.model}`, `tools ${a.tools}`, a.file || ""].filter(Boolean).join("   "));
      gap(); para(clean(a.description) || "(no description)");
      if (busy.length) { gap(); label("Running now"); for (const { s, h: x } of busy) P.push([[[` ${spinner()} `, "work"], [nameOf(s), "head"], [`  ${clean(x.doing || x.desc || "")}`, "dim"]], [], "pv"]); }
      gap(); P.push([[["  ", ""], [" Enter ", "keycap"], [" give it a task (the commander runs it with this agent)", "dim"]], [], "pv"]);
      if (a.prompt) { gap(); rule("instructions"); para(a.prompt, "dim"); }
    } else if (it.kind === "project" || it.kind === "home") {
      const p = it.kind === "home" ? { name: "Home folder", path: homedir(), git: null } : it.p;
      head(it.kind === "home" ? I.home : I.project, "accent", p.name, p.sessions ? [` ${p.sessions} OPEN `, "chipIdle"] : null);
      meta([where(p.path), gitText(p.git)].filter(Boolean).join("   "));
      gap();
      const r = p.review;
      if (r) {
        const lc = r.git?.last_commit;
        label("Git");
        para(`${gitLine(r.git)}${r.git?.commits_24h ? ` · ${r.git.commits_24h} commit${r.git.commits_24h > 1 ? "s" : ""} in the last day` : ""}`, "text", "   ");
        if (lc) para(`last commit ${ageText(Date.now() - lc.at)} ago: ${clean(lc.subject)}${r.idle_days >= IDLE_DAYS ? `  (idle ${ageText(Date.now() - lc.at)})` : ""}`, "dim", "   ");
        for (const w of r.git?.worktrees || []) para(`${I.worktree} ${where(w.path)} on ${w.branch}`, "dim", "   ");
        if (r.milestone) para(`last milestone review: ${r.milestone.verdict}${r.milestone.at ? `, ${ageText(Date.now() - r.milestone.at)} ago` : ""}`, { approve: "done", warn: "waitSoft", block: "stuck" }[r.milestone.verdict] || "dim", "   ");
        gap();
        if (r.handoff) {
          for (const [k, t] of [["in_progress", "In progress"], ["next", "Next up"]]) {
            if (!r.handoff[k].length) continue;
            label(t, r.handoff.file);
            for (const x of r.handoff[k]) para(`• ${clean(x)}`, "text", "   ", "     ");
            gap();
          }
        }
      }
      const inP = (cwd) => cwd === p.path || (it.kind !== "home" && cwd.startsWith(p.path + "/"));
      const ss = data.sessions.filter((s) => s.alive && s.mode !== "axa" && inP(s.worktree?.repo || s.cwd));
      label("Sessions");
      if (!ss.length) para("none open", "dim", "   ");
      for (const s of ss) P.push([[[`  ${look(s)[0]} `, look(s)[2]], [nameOf(s), "head"], [`  ${clean(s.doing || "")}`, "dim"]], [chipOf(s)], "pv"]);
      gap();
      const cs = data.chats.filter((c) => inP(c.cwd)).slice(0, 6);
      label("Recent chats");
      if (!cs.length) para("none yet", "dim", "   ");
      for (const c of cs) P.push([[[`  ${I.chat} `, "dim"], [clean(c.title), "text"]], [[ago(c.updated), "dim"]], "pv"]);
      const ag = data.agents.filter((a) => a.project === p.name);
      if (ag.length) { gap(); label("Agents"); for (const a of ag) P.push([[[`  ${I.agent} `, "violet"], [a.name, "head"], [`  ${clean(a.description)}`, "dim"]], [], "pv"]); }
      gap();
      pinned = [[[["  ", ""], [" Enter ", "keycap"], [" open  ", "dim"], [" N ", "keycap"], [" new  ", "dim"], [" w ", "keycap"], [" worktree  ", "dim"], [" s ", "keycap"], [" shell", "dim"]], [], "pv"]];
      if (it.kind === "project") pinned.push([[["  ", ""], [" g ", "keycap"], [" goal  ", "dim"], [" r ", "keycap"], [" milestone review  ", "dim"], [" h ", "keycap"], [" handoff file", "dim"]], [], "pv"]);
    }
    // pinned rows follow the rest, or take the last rows (after a "…" row) when it's too long
    if (P.length + pinned.length > h && pinned.length) P.splice(Math.max(0, h - pinned.length - 1), Infinity, [[["  …", "dim"]], [], "pv"]);
    P.push(...pinned);
    const rows = P.map(([segs, right, on]) => line(segs, w, right, on));
    if (tail) {
      const room = Math.max(0, h - rows.length);
      // a session's screen is cut to the preview's width (keeping its colors); other tails are rendered
      const t = tail.slice(-room).map((l) => (it.kind === "session" ? sliceAnsi(" " + l, 0, w) : l));
      rows.push(...t);
    }
    rows.length = Math.min(rows.length, h);
    while (rows.length < h) rows.push(line([], w, [], "pv"));
    return rows;
  }

  // ---------- the frame ----------
  let timer = null, prevRows = [], hits = [], tabHits = [];
  // (anything that asks for a frame through schedule() changed more than the lanes: the next frame is a full one)
  let dirty = true, fullAt = 0, fullSize = "";
  const schedule = () => { dirty = true; if (!timer && !quitting) timer = setTimeout(() => { timer = null; draw(); }, 16); };
  // the title's clock (formatting a time is slow: once a minute, not every animation frame)
  let clockAt = -1, clockStr = "";
  const clockText = () => { const m = Math.floor(Date.now() / 60_000); if (m !== clockAt) { clockAt = m; clockStr = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false }); } return clockStr; };
  function titleBar() {
    const needs = needTally(data.sessions).total, work = data.sessions.filter((s) => s.status === "working").length;
    const clock = clockText();
    const un = unread();
    const right = [[` ${I.bell} ${un || ""} `, un ? "chipWait" : "barDim"], [" ", "bar"], [needs ? ` ${I.wait} ${needs} ` : "", "wait"], [needs && work ? " " : "", "bar"], [work ? ` ${spinner()} ${work} WORKING ` : "", "chipWork"], [!needs && !work ? `${I.done} all quiet` : "", "barDim"], [`   ${clock}`, "barDim"]];
    titleHits = [];
    if (screen === "hub") {
      const left = [[` ${I.axa} AXA`, "barTitle"], [err ? `   ${err}` : "", "stuck"]], spans = segSpans(left, W, right).right;
      const bell = spans.find((s) => s.i === 0), chip = needs && spans.find((s) => s.i === 2);
      if (bell) titleHits.push({ y: 1, x0: bell.x0, x1: bell.x1, k: "bell" });
      if (chip) titleHits.push({ y: 1, x0: chip.x0, x1: chip.x1, k: "needs" });
      return line(left, W, right, "bar");
    }
    const s = data.sessions.find((x) => x.id === live?.id) || { name: "?", status: "exited", mode: "claude" };
    const bits = [gitText(s.git), s.usage?.tokens ? `${I.tokens} ${fmtTok(s.usage.tokens)}` : ""].filter(Boolean).join("  ");
    return line([[` ${I.axa} AXA `, "barTitle"], [" ‹ hub ", "keycap"], ["  ", "bar"], [nameOf(s), "head"], ["  ", "bar"], chipOf(s), [bits ? `  ${bits}` : "", "barDim"]], W, prefix ? [[" waiting for a key… ", "chipWait"]] : toast && Date.now() < toast.until ? [[` ${toast.text} `, "chipIdle"]] : [[` ${keyName()} h `, "keycap"], [" hub  ", "barDim"], [` ${keyName()} n `, "keycap"], [" next  ", "barDim"], [` ${keyName()} ? `, "keycap"], [" keys", "barDim"]], "bar");
  }
  function tabBar() {
    const c = counts();
    let o = "", used = 0;
    tabHits = [];
    for (const [i, p] of PANELS.entries()) {
      const icon = { control: I.axa, sessions: I.session, chats: I.chat, agents: I.agent, projects: I.project, workspace: I.workspace }[p];
      const t = ` ${i + 1} ${icon} ${TITLES[p]} ${c[p]} `;
      tabHits.push({ x0: used + 1, x1: used + width(t), i });
      o += paint(i === focus ? "tabOn" : "tabOff", t) + paint("bar", " ");
      used += width(t) + 1;
    }
    const f = filter[PANELS[focus]], ftxt = filtering || f ? ` ${I.search} ${f}${filtering ? "▏" : ""} ` : "";
    return o + line([[ftxt, filtering ? "chipWork" : "chipIdle"]], Math.max(0, W - used), [], "bar");
  }
  function alertBar(a) {
    const yes = yesOpt(a.choices), no = noOpt(a.choices), k = screen === "live" ? `${keyName()} ` : "", armed = approveArm.armed(armKey(a));
    const left = [[` ${I.wait} NEEDS YOU `, "chipWait"], [`  ${nameOf(a)}`, "wait"], [`  ${question(a.choices)}`, "waitSoft"]];
    const right = [[` ${k}y `, "keycap"], [armed ? " click again to approve  " : ` ${cut(yes.label, 20)}  `, armed ? "chipWait" : "waitSoft"], [` ${k}x `, "keycap"], [` ${cut(no.label, 20)}  `, "waitSoft"], [` ${k}! `, "keycap"], [" go there", "waitSoft"]];
    // every part is clickable: y (twice) approves, x declines, the rest goes there (y is filled in by frame())
    const sp = segSpans(left, W, right);
    alertHits = [...sp.left.map((s) => ({ ...s, k: "go" })), ...sp.right.map((s) => ({ ...s, k: s.i < 2 ? "yes" : s.i < 4 ? "no" : "go" }))];
    return line(left, W, right);
  }
  function footer() {
    footHits = [];
    if (screen === "live") return null; // a session keeps every row; notices show in its header
    if (toast && Date.now() < toast.until) return line([[` ${toast.text}`, "text"]], W, [], "bar");
    // (one keymap per screen: KEYMAP; typing to the commander and its chats list have their own few keys)
    const per = PANELS[focus] === "control" && focusInput ? [["⏎", "send to the commander"], ["Esc", "stop typing"]] : PANELS[focus] === "control" && zone === "chats" ? [["⏎", "resume chat"], ["↑↓", "pick"], ["←", "back to the map"]] : KEYMAP[PANELS[focus]].slice(0, FOOTER_KEYS);
    const all = [["^P", "commands"], ["?", "all keys"]];
    const right = all.flatMap(([k, t], j) => [[` ${k} `, "keycap"], [j === all.length - 1 ? ` ${t}` : ` ${t}  `, "barDim"]]);
    // the panel's own hints, whole ones only, in the room the right side leaves (see line(): right + 1 gap)
    const rw = right.reduce((a, [t]) => a + width(t), 0) + 1;
    const segs = fitHints(per, rw < W - 4 ? W - rw - 1 : W).flatMap(([k, t]) => [[` ${k} `, "keycap"], [` ${t}  `, "barDim"]]);
    // every hint is a button for its key (y/x: the y half approves, the x half declines)
    const sp = segSpans(segs, W, right);
    for (const [spans, src] of [[sp.left, per], [sp.right, all]]) for (const s of spans) {
      const k = src[s.i >> 1][0];
      if (k === "y/x" && s.i % 2 === 0) footHits.push({ x0: s.x0, x1: s.x0 + 1, k: "y" }, { x0: s.x0 + 2, x1: s.x1, k: "x" });
      else footHits.push({ x0: s.x0, x1: s.x1, k });
    }
    return line(segs, W, right, "bar");
  }
  // Control: sessions in table order (the commander first), and the one selected
  // Control's lanes, in the order they're drawn (↑/↓ walk them)
  const ctlOrder = () => laneSessions(data.sessions, ctlSel).lanes;
  const ctlSelected = () => { const o = ctlOrder(); return o.find((s) => s.id === ctlSel) || o.find((s) => s.mode !== "axa") || o[0] || null; };
  function hubBody(y0, h) {
    hits = []; listArea = null;
    const panel = PANELS[focus];
    if (panel === "control") {
      if (W < 100 || h < 20) return [...listRows("sessions", 1, y0, W, h - 1), line([[" widen the window (100×26 or more) for the full control view", "dim"]], W)];
      const w = waitingOthers();
      ctl = { motion: motionNow(), alive, voice, glyphs, sessions: data.sessions, links: data.links, act, selId: ctlSelected()?.id, focusInput, input: cmdInput, nameOf, question, yesOpt, noOpt, waiting: w[0], waitingCount: w.length, armed: !!w[0] && approveArm.armed(armKey(w[0])), apHits: [], order: ctlOrder(), chats: data.chats, zone, chatSel, agentSel: ctlAgent, cmdStatus: commanderStatus(), mapHits: [], chatHits: [], y0, L: Math.round(W * 0.62), cmdMsgs: withNotices(cmdMsgs), cmdScroll, cmdSel: cmdSel?.dragged && cmdSel.scroll === cmdScroll ? cmdSel : null };
      const rowsOut = controlRows(ctl, W, h - 1);
      cmdScroll = ctl.cmdScroll;
      if (cmdSel && cmdSel.scroll !== cmdScroll) cmdSel = null; // the conversation scrolled: the selection goes
      // one full-width status bar under it: mode · model · context · tokens · agents · sessions
      const c = commander();
      rowsOut.push(c ? axaStatusLine(c, data.sessions, W, 1, { mode: ctl.cmdStatus.mode, on: "bar", voice: voiceOn() && (voiceState || true), notifyMode: cfg.notify?.mode, usage: usageInfo && { cost: usageInfo.total_cost, limits: usageInfo.limits_text } })[0] : line([[" AXA is offline · press a to start it", "barDim"]], W, [], "bar"));
      return rowsOut;
    }
    if (W < 90) { listArea = { x0: 1, x1: W, y0, y1: y0 + h - 1, panel }; return listRows(panel, 1, y0, W, h); }
    const lw = Math.max(32, Math.min(56, Math.round(W * 0.36))), pw = W - lw - 1;
    listArea = { x0: 1, x1: lw, y0, y1: y0 + h - 1, panel };
    const L = listRows(panel, 1, y0, lw, h);
    const R = previewRows(items(panel)[sel[panel]], pw, h);
    return L.map((l, i) => l + paint("frame", "│") + R[i]);
  }
  // ---------- the Workspace tab (workspace.mjs): live sessions side by side, the sidebar of spaces and agents ----------
  let ws = normWorkspace(cfg.workspace), wsSide = true, wsSideShown = null, wsSel = 1, wsGeo = null, wsMapSel = null, wsMapCtx = { mapHits: [] }, wsLastClick = { at: 0, k: null };
  const wsViews = new Map(); // session id -> LiveView: only the panes on screen (a hidden tab, or another screen, has none)
  const wsTab = () => ws.tabs[ws.active];
  const saveWs = () => { cfg.workspace = saveWorkspace(ws); saveCfg(); };
  const setTab = (t) => { ws = { ...ws, tabs: ws.tabs.map((x, i) => (i === ws.active ? t : x)) }; saveWs(); };
  const onWorkspace = () => screen === "hub" && PANELS[focus] === "workspace";
  const wsVisible = () => { if (!onWorkspace()) return []; const t = wsTab(); return t.panes.filter((_, i) => t.zoom === null || t.zoom === i); };
  function wsShownIds() { return new Set(wsVisible().filter((p) => p.kind === "session").map((p) => p.id)); }
  const wsHasMap = () => wsVisible().some((p) => p.kind === "map");
  // the focused pane (null while the sidebar has the focus), its session and its live view
  const wsPaneFocus = () => onWorkspace() && !wsSide && !!wsTab().panes[wsTab().focus];
  const wsFocusedPane = () => (wsPaneFocus() ? wsTab().panes[wsTab().focus] : null);
  const wsFocusedSession = () => { const p = wsFocusedPane(); return p?.kind === "session" ? data.sessions.find((s) => s.id === p.id && s.alive) || null : null; };
  const wsFocusedView = () => { const p = wsFocusedPane(); return p?.kind === "session" ? wsViews.get(p.id) || null : null; };
  // what you type goes to the focused pane's session
  function wsTyping() { if (overlay || !wsPaneFocus()) return false; const v = wsFocusedView(); return !!v && !v.dead; }
  function wsCloseViews(keep = new Set()) { for (const [id, v] of wsViews) if (!keep.has(id)) { v.close(); wsViews.delete(id); } }
  function wsView(s, cols, rows) {
    let v = wsViews.get(s.id);
    if (!v) { v = new LiveView({ socket: SOCKET, conf: TMUX_CONF, env: tmuxEnv(), session: s, cols, rows, onUpdate: schedule, noColor }); wsViews.set(s.id, v); }
    else v.resize(cols, rows);
    return v;
  }
  // the focused pane's session (its space shows its agents in the sidebar), whether or not the sidebar has the focus
  const wsCurrentId = () => { const p = wsTab().panes[wsTab().focus]; return p?.kind === "session" ? p.id : null; };
  const wsSideRows = () => sidebarRows(data.sessions, wsCurrentId());
  // the sidebar: full from 120 columns, compact from 90, hidden below (Ctrl-b s shows / hides it; it's always
  // there while it has the focus)
  const wsSideW = () => sideWidth(W, wsSide ? true : wsSideShown);
  const wsNeeds = () => data.sessions.filter((s) => s.alive && WS_NEEDS.includes(s.status)).sort(byUrgency);
  // ▲ N need you (a click, or Space): the next one that waits goes on screen (its pane gets the focus)
  function wsJumpNeeds() {
    const list = wsNeeds(), t = wsTab();
    if (!list.length) return flash("nothing needs you right now");
    const cur = wsCurrentId(), i = list.findIndex((s) => s.id === cur), s = list[(i + 1) % list.length];
    setTab(placeRef(t, { kind: "session", id: s.id }));
    wsSide = false;
  }
  function wsEmpty(w, h) {
    const msg = [["Nothing here yet.", "head"], ["", ""], ["Pick a space on the left (↑/↓, Enter or a click) to put its live session in a pane:", "dim"], ["up to 4 side by side; ◫ live map puts the lanes in one.", "dim"], ["", ""], [`→ or a click types in a pane · ${keyName()} then ←↑↓→ / o moves · z zooms · x removes`, "dim"], ["Esc goes back to Control (the sessions keep running).", "dim"]];
    const top = Math.max(0, Math.floor((h - msg.length) / 2)), out = [];
    for (let i = 0; i < h; i++) { const m = msg[i - top]; out.push(m ? line([[" ".repeat(Math.max(2, Math.floor((w - width(m[0])) / 2))) + m[0], m[1]]], w) : " ".repeat(w)); }
    return out;
  }
  // The whole Workspace screen (H rows): one line of chrome, then the sidebar and the panes, no boxes
  function wsFrame() {
    const t = wsTab(), side = wsSideRows();
    if (!selectable(side[wsSel])) wsSel = moveSel(side, Math.min(wsSel, side.length - 1), -1);
    if (!selectable(side[wsSel])) wsSel = moveSel(side, 0, 1);
    const n = t.panes.length, sw = wsSideW();
    const note = prefix ? [" waiting for a key… ", "chipWait"] : toast && Date.now() < toast.until ? [toast.text, "text"] : null;
    const top = topLine(ws, W, { needs: wsNeeds().length, clock: clockText(), note, prefix: keyName() });
    const bh = Math.max(1, H - 1), aw = W - sw;
    const sb = sw ? sidebarLines(side, sw, bh, { sel: wsSel, focused: wsSide, current: wsCurrentId(), nameOf }) : { lines: [], at: [] };
    const rects = paneRects(n, aw, bh, { split: t.split, zoom: t.zoom });
    const blocks = sw ? [{ x: 0, y: 0, w: sw, h: bh, rows: sb.lines }] : [], keep = new Set(), panes = [];
    t.panes.forEach((p, i) => {
      const r = rects[i];
      if (!r) return;
      const { c, b } = paneParts(r), focused = !wsSide && i === t.focus, zoomed = t.zoom === i;
      let s = null, body, header;
      if (p.kind === "map") {
        // small: one calm row per session; zoomed or big enough: the full lanes
        const slim = slimWanted(c, zoomed);
        wsMapCtx = { motion: motionNow(), alive, voice, glyphs, sessions: data.sessions, links: data.links, act, selId: wsMapSel, question, mapHits: [], slim };
        body = slim ? slimRows(wsMapCtx, b.w, b.h) : missionRows(wsMapCtx, b.w, b.h);
        const ls = laneSessions(data.sessions, wsMapSel);
        header = paneHeader({ kind: "map", w: c.w, focused, zoomed, label: `${ls.sessions} session${ls.sessions === 1 ? "" : "s"}` });
      } else {
        s = data.sessions.find((x) => x.id === p.id && x.alive) || null;
        if (s) { const v = wsView(s, b.w, b.h); keep.add(s.id); body = v.dead ? messageBody(v.dead, b.w, b.h) : v.rowsAnsi(); }
        else body = messageBody(`this session has ended · ${keyName()} x takes the pane away`, b.w, b.h);
        header = paneHeader({ s, w: c.w, focused, zoomed, armed: !!s?.choices && approveArm.armed(armKey(s)), nameOf });
      }
      panes.push({ i, r, b, s, kind: p.kind, header });
      blocks.push({ x: sw + r.x, y: r.y, w: r.w, h: r.h, rows: paneBlock(r, rects, header, body) });
    });
    if (!n) blocks.push({ x: sw, y: 0, w: aw, h: bh, rows: wsEmpty(aw, bh) });
    wsCloseViews(keep);
    wsGeo = { y0: 1, top: 2, sideW: sw, side: sb.at, rects, panes, tabHits: top.hits };
    return [top.text, ...compose(W, bh, blocks)];
  }
  // the sidebar's selected row: a space goes on screen (a new pane while there are fewer than 4, else in the
  // focused one), the map too; an agent opens its detail
  function wsPlace(row = wsSideRows()[wsSel]) {
    if (!row) return;
    if (row.kind === "agent") return openAgent(row.s.id, row.h.id);
    const ref = row.kind === "map" ? { kind: "map" } : row.kind === "space" ? { kind: "session", id: row.s.id } : null;
    if (ref) setTab(placeRef(wsTab(), ref));
  }
  const wsFocus = (i) => { const t = wsTab(); if (!t.panes[i]) return; wsSide = false; if (t.focus !== i) setTab({ ...t, focus: i, zoom: t.zoom === null ? null : i }); };
  const wsSwitchTab = (i) => { if (i < 0 || i >= ws.tabs.length || i === ws.active) return; ws = { ...ws, active: i }; saveWs(); prevRows = []; };
  function wsNewTab() { const before = ws.tabs.length; ws = addTab(ws); saveWs(); wsSide = true; prevRows = []; if (ws.tabs.length === before) flash("9 layouts at most"); }
  function wsCloseTab() { ws = closeTab(ws); saveWs(); wsSide = true; prevRows = []; flash("layout closed (its sessions keep running)"); }
  function wsRemove() {
    const t = wsTab();
    if (t.focus < 0) return;
    setTab(removePane(t, t.focus));
    if (!wsTab().panes.length) wsSide = true;
  }
  // approve takes two clicks (the first arms it), decline one: the yellow bar's checks
  function wsAnswer(s, which) {
    if (!s?.choices) return flash("nothing is waiting on you there");
    if (which === "no") { approveArm.disarm(); return answerAlert("no", s); }
    if (approveArm.press(armKey(s)) === "fire") return answerAlert("yes", s);
    setTimeout(schedule, 4050);
  }
  // keys while the sidebar has the focus (the hub's other keys still work: Tab, 1-6, Ctrl+P, q...)
  function wsKey(k) {
    const side = wsSideRows(), t = wsTab();
    if (k === prefixByte()) { prefix = true; return true; }
    switch (k) {
      case "\x1b[A": case "k": wsSel = moveSel(side, wsSel, -1); return true;
      case "\x1b[B": case "j": wsSel = moveSel(side, wsSel, 1); return true;
      case "\r": wsPlace(side[wsSel]); return true;
      case "\x1b[C": case "l": if (t.panes.length) wsFocus(Math.max(0, t.focus)); else flash("no panes yet: Enter puts the selected space in one"); return true;
      case "|": setTab({ ...t, split: "v" }); return true;
      case "-": setTab({ ...t, split: "h" }); return true;
      case "z": if (t.focus >= 0) setTab(toggleZoom(t)); return true;
      case "\x7f": case "\b": case "\x1b[3~": wsRemove(); return true;
      case "+": wsNewTab(); return true;
      case "[": wsSwitchTab(ws.active - 1); return true;
      case "]": wsSwitchTab(ws.active + 1); return true;
      case "W": wsCloseTab(); return true;
      case " ": wsJumpNeeds(); return true;
      case ESC: focus = 0; return true;
    }
    return false;
  }
  // a key for a map pane (it has no session to type into): ↑/↓ pick a lane, Enter puts it in a pane
  function wsMapKey(k) {
    const o = wsMapCtx.slim ? slimOrder(data.sessions, wsMapSel) : laneSessions(data.sessions, wsMapSel).lanes, i = Math.max(0, o.findIndex((s) => s.id === wsMapSel));
    if (k === "\x1b[A" || k === "k") wsMapSel = o[Math.max(0, i - 1)]?.id ?? null;
    else if (k === "\x1b[B" || k === "j") wsMapSel = o[Math.min(o.length - 1, i + (wsMapSel ? 1 : 0))]?.id ?? null;
    else if (k === "\r") { const s = o.find((x) => x.id === wsMapSel); if (s) setTab(placeRef(wsTab(), { kind: "session", id: s.id })); }
    else if (k === ESC) wsSide = true;
  }
  // the prefix key, then a key, while on the Workspace
  function wsAction(k) {
    const t = wsTab();
    if (k === prefixByte()) { wsFocusedView()?.write(k); return; }
    const dir = { "\x1b[A": "up", "\x1b[B": "down", "\x1b[C": "right", "\x1b[D": "left" }[k];
    if (dir) {
      if (wsSide) { if (dir === "right" && t.panes.length) wsFocus(Math.max(0, t.focus)); return; }
      const j = neighbor(wsGeo?.rects || [], t.focus, dir);
      if (j >= 0) wsFocus(j); else if (dir === "left") wsSide = true;
      return;
    }
    if (/^[1-9]$/.test(k)) return wsSwitchTab(Number(k) - 1);
    switch (k) {
      case "o": if (t.panes.length) { wsSide = false; setTab(cycleFocus(t, 1)); } return;
      case "s":
        // toggles the sidebar: from a pane, show it and go there; from it, hide it (below 90 columns it's hidden by default)
        if (wsSide) { wsSideShown = false; if (t.panes.length) wsFocus(Math.max(0, t.focus)); }
        else { wsSideShown = true; wsSide = true; }
        prevRows = [];
        return;
      case " ": return wsJumpNeeds();
      case "z": return t.focus >= 0 && setTab(toggleZoom(t));
      case "x": return wsRemove();
      case "|": return setTab({ ...t, split: "v" });
      case "-": return setTab({ ...t, split: "h" });
      case "c": case "+": return wsNewTab();
      case "[": return wsSwitchTab(ws.active - 1);
      case "]": return wsSwitchTab(ws.active + 1);
      case "W": return wsCloseTab();
      case "h": case ESC: wsSide = true; focus = 0; return;
      case "y": case "n": { const s = wsFocusedSession(); return s?.choices ? answerAlert(k === "y" ? "yes" : "no", s) : flash("nothing is waiting on you in this pane"); }
      case "\r": case "f": { const s = wsFocusedSession(); return s ? openLive(s) : null; }
      case "a": { const c = commander(); return c ? setTab(placeRef(t, { kind: "session", id: c.id })) : openCommander(); }
      case "q": return quit();
      case "?": return help();
      case ",": return settings();
      case "\x10": return openPalette();
    }
    flash(`${keyName()} ${k === "\r" ? "Enter" : k}: not a workspace key (${keyName()} ? lists them)`);
  }
  let wsTypingAt = 0;
  // keys typed into a session pane before its view is up (just placed, or back from full screen) are held and
  // sent as soon as the next frame has made it (dropped if it never comes within 3 s)
  let wsHeld = null;
  const wsWaitingView = () => { const p = wsFocusedPane(); return p?.kind === "session" && !wsViews.has(p.id) && data.sessions.some((s) => s.id === p.id && s.alive); };
  function wsFlushHeld() {
    if (!wsHeld) return;
    if (Date.now() - wsHeld.at > 3000 || !wsPaneFocus()) { wsHeld = null; return; }
    if (!wsTyping()) return;
    const d = wsHeld.d;
    wsHeld = null;
    routeInput(d);
  }
  function wsSend(chunk) {
    const v = wsFocusedView();
    if (!v || v.dead) return;
    v.write(chunk);
    if (Date.now() - wsTypingAt > 5000) { wsTypingAt = Date.now(); call(`/api/terms/${v.id}/typing`, { method: "POST", body: {} }).catch(() => {}); }
  }
  // the mouse on the Workspace (x, y 1-based screen cells); true when it was ours
  function wsMouse(b, x, y, up) {
    const g = wsGeo, h = wsHit(g, x, y);
    if (!h) return false;
    const press = b === 0 && !up;
    if (h.kind === "tab") {
      if (!press) return true;
      if (h.k === "+") wsNewTab(); else if (h.k === "home") focus = 0; else if (h.k === "needs") wsJumpNeeds(); else if (h.k === "help") help(); else wsSwitchTab(h.k);
      return true;
    }
    if (h.kind === "bar") return true;
    if (h.kind === "side") {
      const side = wsSideRows();
      if (b === 64 || b === 65) { wsSel = moveSel(side, wsSel, b === 64 ? -1 : 1); return true; }
      if (!press) return true;
      wsSide = true;
      if (h.i >= 0) { wsSel = h.i; wsPlace(side[h.i]); }
      return true;
    }
    const pn = g.panes.find((p) => p.i === h.pane);
    if (!pn) return true;
    if (h.kind === "title") {
      if (!press) return true;
      wsFocus(h.pane);
      if (h.k === "yes" || h.k === "no") wsAnswer(pn.s, h.k);
      else if (h.k === "zoom") setTab(toggleZoom(wsTab()));
      else if (h.k === "close") wsRemove();
      return true;
    }
    // the body: a press focuses the pane; the session gets the event when it asked for the mouse (never as typed text)
    if (press) wsFocus(h.pane);
    if (!h.inside) return true;
    const { ix, iy } = h;
    if (pn.kind === "session" && pn.s) wsViews.get(pn.s.id)?.mouse(b, ix + 1, iy + 1, up);
    else if (pn.kind === "map" && press) {
      const m = wsMapCtx.mapHits.find((t) => iy >= t.row0 && iy <= t.row1 && ix >= t.col0 && ix <= t.col1);
      if (m?.agent) return openAgent(m.id, m.agent), true;
      const id = m?.id === "commander" ? commander()?.id : m?.id;
      if (!id) return true;
      const again = Date.now() - wsLastClick.at < 450 && wsLastClick.k === id;
      wsMapSel = id; wsLastClick = { at: again ? 0 : Date.now(), k: id };
      if (again) setTab(placeRef(wsTab(), { kind: "session", id }));
    }
    return true;
  }
  // a click on a pane's Approve button (so it doesn't disarm itself)
  function wsOnApprove(x, y) {
    if (!onWorkspace()) return false;
    const h = wsHit(wsGeo, x, y);
    return h?.kind === "title" && h.k === "yes";
  }

  function frame() {
    if (!onWorkspace()) { wsGeo = null; if (wsViews.size) wsCloseViews(); } // only the panes on screen are live
    else {
      // the Workspace: one line of chrome, no hub tabs, yellow bar or footer (its top line has the needs-you chip)
      alertY = 0; alertHits = []; footY = 0; footHits = []; titleHits = []; tabHits = []; hits = []; listArea = null;
      const rows = wsFrame();
      rows.length = H;
      if (overlay) drawOverlay(rows);
      return rows;
    }
    const rows = [titleBar()];
    if (screen === "hub") rows.push(tabBar());
    const alert = waitingOthers()[0];
    alertY = 0; alertHits = [];
    if (alert) { rows.push(alertBar(alert)); alertY = rows.length; for (const h of alertHits) h.y = alertY; }
    const foot = footer();
    const bodyH = H - rows.length - (foot === null ? 0 : 1);
    if (screen === "live" && live) {
      const top = rows.length;
      live.resize(W, bodyH);
      live.top = top;
      if (live.dead) for (let i = 0; i < bodyH; i++) rows.push(i === Math.floor(bodyH / 2) ? line([[" ".repeat(Math.max(0, Math.floor((W - 50) / 2))) + live.dead + `  ${keyName()} h goes back to the hub`, "dim"]], W) : " ".repeat(W));
      else rows.push(...live.rowsAnsi().slice(0, bodyH));
    } else rows.push(...hubBody(rows.length + 1, bodyH));
    footY = 0;
    if (foot !== null) { rows.push(foot); footY = rows.length; for (const h of footHits) h.y = footY; }
    while (rows.length < H) rows.push(" ".repeat(W));
    rows.length = H;
    if (overlay) drawOverlay(rows);
    return rows;
  }
  function draw() {
    if (quitting) return;
    W = out.columns || 120; H = out.rows || 36;
    // On Control, between full frames (at most AMBIENT_MS apart), a tick where only the lanes move redraws just the
    // Live panel; every other row stays as the last full frame drew it. Input, polls, anything that called
    // schedule(): a full frame.
    let rows;
    const quick = !dirty && screen === "hub" && !overlay && PANELS[focus] === "control" && ctl?.mid && Date.now() - fullAt < AMBIENT_MS && prevRows.length === H && fullSize === `${W}x${H}`;
    if (quick) {
      rows = prevRows.slice();
      const live = liveRows(ctl), y = ctl.y0 - 1 + ctl.mid.at;
      for (let i = 0; i < live.length; i++) rows[y + i] = live[i];
    } else { rows = frame(); fullAt = Date.now(); fullSize = `${W}x${H}`; }
    dirty = false;
    let o = `${ESC}[?25l`;
    o += rowsOut(rows, prevRows, true);
    prevRows = rows;
    // the cursor: in a text box, or where the live session has it
    if (overlay?.cursorAt) o += `${ESC}[${overlay.cursorAt.y + 1};${overlay.cursorAt.x + 1}H${ESC}[?25h`;
    else if (screen === "live" && live && !live.dead && !overlay) { const c = live.cursor(); if (c) o += `${ESC}[${c.y + 1 + live.top};${c.x + 1}H${ESC}[?25h`; }
    else if (wsTyping() && wsGeo) {
      const v = wsFocusedView(), pn = wsGeo.panes.find((p) => p.i === wsTab().focus), c = v.cursor();
      if (c && pn) { const b = pn.b; if (c.y < b.h && c.x < b.w) o += `${ESC}[${wsGeo.top + b.y + c.y};${wsGeo.sideW + b.x + c.x + 1}H${ESC}[?25h`; }
    }
    out.write(syncFrame(o, syncOutput));
    if (wsHeld) setImmediate(wsFlushHeld); // keys held for a pane whose view this frame made
  }

  // ---------- dialogs: floating over whatever is underneath ----------
  // overlay: { title, lines: [{text, role}] | render(w), input?, sel?, onKey(k), hint, size }
  function drawOverlay(rows) {
    const ov = overlay;
    const w = Math.min(W - 4, ov.size === "small" ? 72 : 110);
    // plain lines wrap at word boundaries (diffs and check output don't: ov.wrap === false)
    const wrapLine = (l) => {
      if (ov.wrap === false || l.raw || width(l.text) <= w - 3) return [l];
      const outL = []; let cur = "";
      for (const word of l.text.split(/(\s+)/)) {
        if (width(cur + word) > w - 3 && cur.trim()) { outL.push({ ...l, text: cur.trimEnd() }); cur = word.trimStart() ? "  " + word.trimStart() : ""; }
        else cur += word;
      }
      if (cur.trim()) outL.push({ ...l, text: cur });
      return outL;
    };
    const content = ov.render ? ov.render(w - 4) : ov.lines.map((l) => (typeof l === "string" ? { text: l } : l)).flatMap(wrapLine);
    const maxH = H - 4, ih = Math.max(1, Math.min(content.length + (ov.input !== undefined ? 2 : 0), maxH - 3));
    const h = ih + 3, x = Math.floor((W - w) / 2), y = Math.max(1, Math.floor((H - h) / 2));
    const listH = ih - (ov.input !== undefined ? 2 : 0);
    ov.scroll = Math.max(0, Math.min(ov.scroll || 0, content.length - listH));
    if (ov.follow !== undefined) { if (ov.follow < ov.scroll) ov.scroll = ov.follow; if (ov.follow >= ov.scroll + listH) ov.scroll = ov.follow - listH + 1; }
    // the top edge ends in a ✕ that closes it (a click outside does too)
    const tt = cut(` ${ov.title} `, w - 7);
    const box = [paint("frameOn", "╭─") + paint("title", tt) + paint("frameOn", "─".repeat(Math.max(0, w - 6 - width(tt)))) + paint("dim", " ✕ ") + paint("frameOn", "╮")];
    const wrap = (s) => paint("frameOn", "│") + s + paint("frameOn", "│");
    for (const l of content.slice(ov.scroll, ov.scroll + listH)) box.push(wrap(l.raw ?? (l.role === "sel" ? paint("sel", pad(` ${l.text}`, w - 2)) : " " + paint(l.role || "", pad(l.text, w - 3)))));
    while (box.length < listH + 1) box.push(wrap(" ".repeat(w - 2)));
    ov.cursorAt = null;
    if (ov.input !== undefined) {
      box.push(wrap(" ".repeat(w - 2)));
      const shownIn = cut(ov.input.slice(-(w - 8)), w - 7);
      box.push(wrap(paint("key", " ❯ ") + pad(shownIn, w - 5)));
      ov.cursorAt = { x: x + 4 + width(shownIn), y: y + box.length - 1 };
    }
    const more = content.length > ov.scroll + listH ? ` ↓ ${content.length - ov.scroll - listH} more ` : "";
    box.push(paint("frameOn", "╰─") + paint("dim", cut(` ${ov.hint || "Esc closes"} `, w - 4 - width(more))) + paint("frameOn", "─".repeat(Math.max(0, w - 3 - width(cut(` ${ov.hint || "Esc closes"} `, w - 4 - width(more))) - width(more)))) + paint("dim", more) + paint("frameOn", "╯"));
    box.forEach((b, i) => { const r = y + i; if (r < H) rows[r] = sliceAnsi(rows[r], 0, x) + b + sliceAnsi(rows[r], x + w, W); });
    // where it is, for the mouse (see overlayHit in mouse.mjs)
    ov.geo = { x, y, w, h: box.length, listTop: y + 1, listH, scroll: ov.scroll, n: content.length, more: more ? [x + w - width(more), x + w - 1] : null };
  }
  const closeOverlay = () => { try { overlay?.onClose?.(); } catch {} overlay = null; prevRows = []; schedule(); };
  const viewer = (title, lines, extra = {}) => { overlay = { title, lines, hint: "↑/↓ PgUp/PgDn scroll · Esc closes", ...extra }; schedule(); };
  // a one-line text box
  function ask(title, onSubmit, { value = "", hint = "Enter confirms · Esc cancels", lines = [], allowEmpty = false } = {}) {
    overlay = { title, lines, input: value, size: "small", hint, onKey: (k) => {
      if (k === "\r") { const v = overlay.input.trim(); if (!v && !allowEmpty) return true; closeOverlay(); onSubmit(v); return true; }
      if (k === "\x7f" || k === "\b") { overlay.input = [...overlay.input].slice(0, -1).join(""); return true; }
      if (k === "\x15") { overlay.input = ""; return true; }
      if (k.length && !k.startsWith(ESC) && k >= " ") { overlay.input += k; return true; }
      return false;
    } };
    schedule();
  }
  // a list to pick from: options [{ label, hint, value }]; extra keys: { key: (option) => void }
  function pick(title, options, onPick, { hint, keys = {}, selected = 0 } = {}) {
    const ov = { title, sel: selected, size: "small", hint: hint || "↑/↓ choose · Enter pick · Esc cancel" };
    ov.render = (w) => options.map((o, i) => ({ raw: i === ov.sel ? paint("sel", pad(` ${o.label}${o.hint ? "  " + o.hint : ""}`, w + 2)) : " " + line([[o.label, o.dim ? "dim" : "head"], [o.hint ? "  " + o.hint : "", "dim"]], w + 1) }));
    ov.onKey = (k) => {
      if (k === "\x1b[A" || k === "k") ov.sel = Math.max(0, ov.sel - 1);
      else if (k === "\x1b[B" || k === "j") ov.sel = Math.min(options.length - 1, ov.sel + 1);
      else if (k === "\r") { const o = options[ov.sel]; closeOverlay(); onPick(o); }
      else if (keys[k]) { const o = options[ov.sel]; closeOverlay(); keys[k](o); }
      else return false;
      ov.follow = ov.sel;
      return true;
    };
    // a click selects an option; a click on the selected one (so a double-click too) picks it
    ov.pickAt = (i) => { if (i < 0 || i >= options.length) return; if (i === ov.sel) return ov.onKey("\r"); ov.sel = ov.follow = i; };
    overlay = ov; schedule();
  }
  function overlayKey(k) {
    const ov = overlay;
    if (ov.onKey?.(k)) return schedule();
    const page = Math.max(1, H - 8);
    if (k === ESC || k === "q" || (k === "\r" && ov.input === undefined && !ov.onKey)) return closeOverlay();
    if (k === "\x1b[A" || k === "k") ov.scroll = (ov.scroll || 0) - 1;
    else if (k === "\x1b[B" || k === "j") ov.scroll = (ov.scroll || 0) + 1;
    else if (k === "\x1b[5~") ov.scroll = (ov.scroll || 0) - page;
    else if (k === "\x1b[6~" || k === " ") ov.scroll = (ov.scroll || 0) + page;
    else if (k === "g" && ov.input === undefined) ov.scroll = 0;
    else if (k === "G" && ov.input === undefined) ov.scroll = 1e9;
    ov.follow = undefined;
    schedule();
  }

  // ---------- notifications ----------
  // newest first; Enter (or a click on the selected one) goes to its session; c clears the list
  // ---------- usage ($): per session and per project per day; tokens official, cost an estimate ----------
  let usageInfo = null;
  async function pollUsage() { try { usageInfo = await call("/api/usage"); schedule(); } catch {} }
  function openUsage() {
    const u = usageInfo;
    if (!u) { pollUsage(); return flash("usage: asking the daemon…"); }
    const k = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round((n || 0) / 1e3)}k`);
    const lines = [{ text: `Account limits (official): ${u.limits_text || "unknown: Claude Code's status line data isn't available"}`, role: "head" }, { text: "" },
      { text: `Sessions · ${usd(u.total_cost)} in all (cost: estimate; tokens: official)`, role: "head" }];
    for (const x of [...u.sessions].sort((a, b) => (b.cost || 0) - (a.cost || 0))) lines.push({ text: `  ${pad(clean(x.name), 22)} ${k(x.tokens).padStart(7)} tokens  ${usd(x.cost).padStart(7)}  ${x.model || ""}${x.over_budget ? "  OVER BUDGET" : x.budget ? `  budget ${k(x.budget)}` : ""}`, role: x.over_budget ? "stuck" : "" });
    if (!u.sessions.length) lines.push({ text: "  nothing yet", role: "dim" });
    const days = Object.entries(u.projects || {}).flatMap(([p, ds]) => Object.entries(ds).map(([d, r]) => ({ p, d, ...r }))).sort((a, b) => b.d.localeCompare(a.d) || b.cost - a.cost).slice(0, 30);
    if (days.length) { lines.push({ text: "" }, { text: "Per project per day (estimate)", role: "head" }); for (const r of days) lines.push({ text: `  ${r.d}  ${pad(r.p, 22)} ${k(r.tokens).padStart(7)} tokens  ${usd(r.cost).padStart(7)}` }); }
    viewer("Usage", lines);
  }
  // ---------- Ctrl+P: one searchable list of sessions, projects, actions (with their keys) and settings ----------
  function paletteEntries() {
    const actions = [...KEYMAP.global, ...KEYMAP[PANELS[focus]]].map(([k, t]) => ({ kind: "action", label: t, key: k, k: paletteKey(k) })).filter((e) => e.k);
    return [
      ...orderedSessions().filter((s) => s.alive).map((s) => ({ kind: "session", label: nameOf(s), hint: look(s)[1], run: () => openLive(s) })),
      { kind: "tab", label: "Workspace", hint: "live sessions side by side (6)", run: () => { focus = PANELS.indexOf("workspace"); } },
      ...data.projects.map((p) => ({ kind: "project", label: p.name, hint: where(p.path), run: () => { focus = PANELS.indexOf("projects"); sel.projects = Math.max(0, items("projects").findIndex((it) => it.p?.path === p.path)); } })),
      ...actions.map((e) => ({ ...e, run: () => hubKey(e.k) })),
      ...settingsOpts().map((o, i) => ({ kind: "setting", label: o.label, hint: o.hint, run: () => settings(i) })),
    ];
  }
  function openPalette() {
    const entries = paletteEntries(), ov = { title: "Commands", input: "", size: "wide", sel: 0, hint: "type to search · ↑/↓ choose · Enter runs it · Esc closes" };
    const shown = () => rankPalette(entries, ov.input);
    ov.render = (w) => shown().map((e, i) => {
      const segs = [[`${e.kind.padEnd(8)} `, "dim"], [e.label, "head"], [e.key ? `  ${e.key}` : "", "key"], [e.hint ? `  ${clean(e.hint)}` : "", "dim"]];
      return { raw: i === ov.sel ? paint("sel", pad(` ${segs.map(([t]) => t).join("")}`, w + 2)) : " " + line(segs, w + 1) };
    });
    ov.onKey = (k) => {
      const list = shown();
      if (k === "\x1b[A") ov.sel = Math.max(0, ov.sel - 1);
      else if (k === "\x1b[B") ov.sel = Math.min(Math.max(0, list.length - 1), ov.sel + 1);
      else if (k === "\r") { const e = list[ov.sel]; closeOverlay(); e?.run(); return true; }
      else if (k === "\x7f" || k === "\b") { ov.input = [...ov.input].slice(0, -1).join(""); ov.sel = 0; }
      else if (k.length && !k.startsWith(ESC) && k >= " ") { ov.input += k; ov.sel = 0; }
      else return false;
      ov.follow = ov.sel;
      return true;
    };
    ov.pickAt = (i) => { if (i === ov.sel) return ov.onKey("\r"); ov.sel = ov.follow = i; };
    overlay = ov; schedule();
  }
  // ---------- Space: the next session that needs you, its prompt right here (y / x / Enter / Space) ----------
  let needIdx = 0;
  function nextNeedsYou() {
    const list = data.sessions.filter((s) => s.alive && ["waiting", "needs_trust", "stuck", "failed", "limited"].includes(s.status)).sort(byUrgency);
    if (!list.length) return flash("nothing needs you right now", 3000);
    const i = needIdx++ % list.length, s = list[i], c = s.choices;
    const lines = [{ text: `${nameOf(s)} · ${look(s)[1]} · ${where(s.worktree?.repo || s.cwd)}`, role: "head" }, { text: "" },
      ...(c ? [{ text: question(c), role: "wait" }, ...c.options.map((o) => ({ text: `  ${o.n}. ${clean(o.label)}` }))] : [{ text: clean(s.doing || s.error || s.hint || "open it to see what it needs"), role: "dim" }])];
    overlay = { title: `Needs you · ${i + 1} of ${list.length}`, lines, size: "small", hint: c ? "y approve · x decline · Enter go there · Space next · Esc" : "Enter go there · Space next · Esc",
      onKey: (k) => {
        if (c && (k === "y" || k === "x")) { closeOverlay(); answerAlert(k === "y" ? "yes" : "no", s); return true; }
        if (k === "\r") { closeOverlay(); openLive(s); return true; }
        if (k === " ") { closeOverlay(); nextNeedsYou(); return true; }
        return false;
      } };
    schedule();
  }
  // ---------- the review queue (L): finished work waiting for you; Enter opens that session ----------
  function openQueue() {
    call("/api/queue").then((q) => {
      const options = q.rows.length ? q.rows.map((r) => ({ label: `${r.ready ? "✓ READY" : "·"} ${clean(r.name)} · ${r.branch}`, hint: `${r.commits} commit${r.commits === 1 ? "" : "s"}, ${r.files} files +${r.added} -${r.removed} · checks ${r.checks}${r.verdict ? ` · reviewer ${r.verdict}` : ""}${r.ready ? "" : ` · ${r.why}`}`, value: r })) : [{ label: "Nothing waiting for review.", hint: "", value: null, dim: true }];
      if (q.waiting.length) options.push({ label: `${q.waiting.length} queued behind the worker cap (${q.max_working} working at most)`, hint: "", value: null, dim: true });
      pick(`Review queue${q.rows.length ? ` · ${q.rows.filter((r) => r.ready).length} ready` : ""}`, options, (o) => { const s = o.value && data.sessions.find((x) => x.id === o.value.id); if (s) openLive(s); }, { hint: "↑/↓ choose · Enter open the session · d in Sessions shows its changes · Esc close" });
      overlay.size = "wide";
    }, (e) => flash(`couldn't read the queue: ${e.message}`));
  }
  function openNotifications() {
    const list = [...notes].reverse();
    cfg.notifySeen = Math.max(cfg.notifySeen || 0, ...notes.map((n) => n.at)); saveCfg();
    const when = (at) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
    const options = list.length ? list.map((n) => ({ label: `${n.needsUser ? I.wait : "·"} ${when(n.at)}  ${clean(n.title)}`, hint: clean(n.body).slice(0, 90), value: n })) : [{ label: "No notifications yet.", hint: "", value: null, dim: true }];
    pick(`Notifications${list.length ? ` · ${list.length}` : ""}`, options, (o) => {
      const s = o.value?.session && data.sessions.find((x) => x.id === o.value.session && x.alive);
      if (s) return openLive(s);
      if (o.value) flash(o.value.session ? "that session has closed" : clean(o.value.title));
    }, { hint: "↑/↓ choose · Enter go to its session · c clear all · Esc close", keys: { c: () => call("/api/notifications/clear", { method: "POST" }).then(() => { notes = []; flash("notifications cleared"); }, (e) => flash(`couldn't clear: ${e.message}`)) } });
    overlay.size = "wide";
  }
  // the commander's conversation with each notification since its first message as a "⚙ notice" line
  function withNotices(msgs) {
    const from = msgs.find((m) => m.at)?.at;
    if (!from || !notes.length) return msgs;
    const ns = notes.filter((n) => n.at >= from).map((n) => ({ role: "system", notice: true, text: `${clean(n.title)}${n.body ? ` · ${clean(n.body)}` : ""}`, at: n.at }));
    return [...msgs, ...ns].map((m, i) => [m, i]).sort((a, b) => (a[0].at ?? 0) - (b[0].at ?? 0) || a[1] - b[1]).map(([m]) => m);
  }

  // ---------- actions ----------
  function openLive(s) {
    if (!s) return;
    if (live && live.id === s.id && !live.dead) { screen = "live"; prevRows = []; return schedule(); }
    live?.close();
    const top = 1 + (waitingOthers().filter((x) => x.id !== s.id).length ? 1 : 0);
    live = new LiveView({ socket: SOCKET, conf: TMUX_CONF, env: tmuxEnv(), session: s, cols: W, rows: Math.max(5, H - top), onUpdate: schedule, noColor });
    screen = "live"; prevRows = []; schedule(); syncFocus();
  }
  function toHub() { screen = "hub"; prevRows = []; pollHub(); schedule(); syncFocus(); }
  // the focus gate: the daemon says nothing routine about the session you're looking at (sent on change, and
  // every 20 s while it holds; the daemon forgets it after a minute)
  let focusSent = { id: undefined, at: 0 };
  let syncOutput = false; // the terminal said it does synchronized output (mode 2026)
  function syncFocus() {
    const id = screen === "live" && live && !live.dead ? live.id : null;
    if (id === focusSent.id && Date.now() - focusSent.at < 20_000) return;
    focusSent = { id, at: Date.now() };
    call("/api/focus", { method: "POST", body: { session: id } }).catch(() => {});
  }
  // "while you were away": the first key or click after >= 10 min idle asks the daemon for a recap
  let lastActive = Date.now();
  function noteActive() {
    const now = Date.now(), idle = now - lastActive;
    lastActive = now;
    if (idle < RECAP_IDLE_MS) return;
    call("/api/recap", { method: "POST", body: { since: now - idle } }).then((r) => { if (r.text) flash(r.text, 12_000); }, () => {});
  }
  async function start(body, label) {
    try {
      flash(`starting ${label}…`, 2000);
      const s = await call("/api/terms", { method: "POST", body: { cols: W, rows: H - 1, ...body } });
      await pollSessions();
      openLive(data.sessions.find((x) => x.id === s.id) || s);
      return s;
    } catch (e) { flash(`couldn't start it: ${e.message}`, 6000); return null; }
  }
  // One of the commander's agents, in a popup that follows it live (sessions refresh every second)
  function openAgent(sid, aid) {
    const find = () => data.sessions.find((s) => s.id === sid)?.helpers?.find((h) => h.id === aid);
    let last = find();
    if (!last) return flash("that agent has gone");
    ctlAgent = aid;
    overlay = {
      title: `Agent · ${agentName(last)}`,
      render: (w) => { last = find() || last; return agentDetail(last, w); },
      hint: "↑/↓ scroll · a opens AXA · Esc closes",
      onClose: () => { ctlAgent = null; },
      onKey: (k) => { if (k !== "a") return false; closeOverlay(); openCommander(); return true; },
    };
    schedule();
  }
  // the commander: open it, or start it (in your home folder)
  async function openCommander() {
    const c = commander();
    if (c) return openLive(c);
    const cwd = inHome(process.cwd()) ? process.cwd() : homedir();
    return start({ mode: "axa", cwd }, "the AXA commander");
  }
  function newSession(project, { mode = "claude", worktree = false } = {}) {
    const go = (p) => {
      if (!p) return;
      if (worktree) return ask(`New worktree session in ${p.name}: a short name for its branch (e.g. fix-login)`, (name) => start({ cwd: p.path, mode, worktree: name || true }, `${p.name}:${name || "worktree"}`), { allowEmpty: true, hint: "Enter confirms (empty: a dated name) · Esc cancels" });
      start({ cwd: p.path, mode }, p.name);
    };
    if (project) return go(project);
    const options = [...data.projects.map((p) => ({ label: p.name, hint: where(p.path), value: p })), { label: "Home folder", hint: "~", value: { name: "home", path: homedir() } }, { label: "Another folder…", hint: "type a path", value: null }];
    pick(worktree ? "New session in its own worktree: which project?" : `New ${mode === "shell" ? "shell" : "Claude session"}: where?`, options, (o) => {
      if (o.value) return go(o.value);
      ask("Folder for the new session (inside your home folder)", (path) => go({ name: path.split("/").filter(Boolean).pop() || "~", path: path.replace(/^~(?=$|\/)/, homedir()) }), { value: "~/" });
    }, { hint: "↑/↓ choose · Enter Claude · s shell · w worktree · Esc cancel", keys: { s: (o) => o.value && newSession(o.value, { mode: "shell" }), w: (o) => o.value && newSession(o.value, { worktree: true }) } });
  }
  async function resumeChat(c) {
    if (c.open_in) { const s = data.sessions.find((x) => x.id === c.open_in); if (s) return openLive(s); }
    return start({ resume: c.id }, `"${cut(clean(c.title), 30)}"`);
  }
  // The changes view (d): the session's diff, with a line cursor. c comments on the line, x removes that line's
  // comments, S sends them all to the session as one message (its next task: it shows in its chat).
  // Comments are kept per session until they're sent.
  const diffNotes = new Map(); // session id -> [{ file, line, old, code, text }]
  async function showDiff(s, keepSel = null) {
    let d;
    try { d = await call(`/api/terms/${s.id}/diff`); } catch (e) { return flash(`couldn't read the changes: ${e.message}`); }
    const title = `${nameOf(s)} · changes · ${gitText(d.git) || "no git"}`;
    if (d.error) return viewer(title, [{ text: d.error, role: "stuck" }], { wrap: false });
    const rows = [...(d.rows || []), ...(d.untracked_total ? [{ text: "", kind: "meta" }, { text: `New files (${d.untracked_total})`, kind: "file" }, ...d.untracked.map((f) => ({ text: `+ ${f}`, kind: "meta" }))] : [])];
    if (!rows.length) return viewer(title, [{ text: "No uncommitted changes.", role: "dim" }], { wrap: false });
    const notes = diffNotes.get(s.id) || [];
    diffNotes.set(s.id, notes);
    const ROLE = { file: "head", hunk: "hunk", meta: "dim", add: "add", del: "del", ctx: "" };
    const at = (r) => (n) => n.file === r.file && n.line === r.line && !!n.old === !!r.old;
    const first = rows.findIndex(commentable);
    const ov = { title, size: "wide", wrap: false, sel: keepSel ?? Math.max(0, first) };
    const hintOf = () => `↑/↓ line · c comment · x remove · S send ${notes.length} comment${notes.length === 1 ? "" : "s"} to ${nameOf(s)} · Esc`;
    ov.hint = hintOf();
    ov.render = (w) => {
      const out = [];
      rows.forEach((r, i) => {
        if (i === ov.sel) ov.follow = out.length;
        const t = r.text.replace(/\t/g, "    ");
        out.push({ raw: i === ov.sel ? paint("sel", pad(` ${t}`, w + 2)) : " " + paint(ROLE[r.kind] || "", pad(t, w + 1)) });
        if (commentable(r)) for (const n of notes.filter(at(r))) out.push({ raw: " " + paint("wait", pad(`   » ${n.text}`, w + 1)) });
      });
      return out;
    };
    const move = (dlt) => { let i = ov.sel; for (let k = 0; k < Math.abs(dlt); k++) { let j = i + Math.sign(dlt); while (j >= 0 && j < rows.length && !commentable(rows[j])) j += Math.sign(dlt); if (j < 0 || j >= rows.length) break; i = j; } ov.sel = i; };
    ov.onKey = (k) => {
      const r = rows[ov.sel];
      if (k === "\x1b[A" || k === "k") move(-1);
      else if (k === "\x1b[B" || k === "j") move(1);
      else if (k === "\x1b[5~") move(-20);
      else if (k === "\x1b[6~" || k === " ") move(20);
      else if (k === "c" && commentable(r)) {
        ask(`Comment on ${r.file}:${r.line}${r.old ? " (removed)" : ""}`, (text) => { notes.push({ file: r.file, line: r.line, old: !!r.old, code: r.text.slice(0, 200), text }); showDiff(s, ov.sel); }, { lines: [{ text: r.text.slice(0, 200), role: ROLE[r.kind] }] });
        return true;
      } else if (k === "x" && commentable(r)) { for (let i = notes.length - 1; i >= 0; i--) if (at(r)(notes[i])) notes.splice(i, 1); }
      else if (k === "S") {
        if (!notes.length) { flash("no comments yet: c comments on the line under the cursor"); return true; }
        closeOverlay();
        call(`/api/terms/${s.id}/comments`, { method: "POST", body: { comments: notes } }).then(() => { flash(`${notes.length} comment${notes.length === 1 ? "" : "s"} sent to ${nameOf(s)}`); notes.length = 0; }, (e) => flash(`couldn't send: ${e.message}`, 6000));
        return true;
      } else return false;
      ov.hint = hintOf();
      return true;
    };
    ov.pickAt = (i) => { let n = 0; for (const [ri, r] of rows.entries()) { if (n === i) { if (commentable(r)) ov.sel = ri; return; } n += 1 + (commentable(r) ? notes.filter(at(r)).length : 0); if (n > i) return; } };
    overlay = ov; schedule();
  }
  function giveGoal(s) {
    if (s.mode === "shell") return flash("goals go to Claude sessions, not shells");
    ask(`Goal for ${nameOf(s)}: what does done look like?`, (goal) => call(`/api/terms/${s.id}/input`, { method: "POST", body: { text: `/goal ${goal}` } }).then(() => flash(`goal sent to ${nameOf(s)}`), (e) => flash(`couldn't send: ${e.message}`)), { lines: [{ text: "It keeps working on its own until this is true (Claude Code's /goal).", role: "dim" }] });
  }
  // ---------- a project, from the Projects tab (never pushes or deploys) ----------
  const projectSession = (p) => data.sessions.find((s) => s.alive && s.mode === "claude" && (s.worktree?.repo || s.cwd) === p.path);
  function projectKey(k, p) {
    if (k === "h") {
      const f = handoffPath(p.path);
      if (!f) return flash(`${p.name} has no docs/HANDOFF.md, HANDOFF.md or TODO.md`);
      let text = "";
      try { text = readFileSync(f, "utf8").slice(0, 512 * 1024); } catch (e) { return flash(`couldn't read it: ${e.message}`); }
      return viewer(`${p.name} · ${tilde(f)}`, text.replace(/\r/g, "").split("\n").map((l) => ({ text: clean(l) ? l.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "") : "", role: /^#/.test(l) ? "head" : "" })));
    }
    if (k === "r") return call("/api/review", { method: "POST", body: { cwd: p.path } }).then((r) => flash(r.already ? `a milestone review of ${p.name} is already running` : `milestone review of ${p.name} started (${r.branch}); its verdict arrives as a notification`, 6000), (e) => flash(`couldn't start the review: ${e.message}`, 6000));
    // g: the goal goes to the project's session, started first (and waited for) when there's none
    ask(`Goal for ${p.name}: what does done look like?`, async (goal) => {
      let s = projectSession(p);
      try {
        if (!s) { flash(`starting a session in ${p.name}…`, 60_000); s = await call("/api/terms", { method: "POST", body: { cwd: p.path, wait: true, cols: W, rows: H - 1 } }); }
        if (s.status === "needs_trust") return flash(`${p.name}: answer its trust prompt first (or run axa trust ${tilde(p.path)}), then press g again`, 8000);
        await call(`/api/terms/${s.id}/input`, { method: "POST", body: { text: `/goal ${goal.replace(/\s*\n\s*/g, " ")}` } });
        flash(`goal sent to ${p.name}`);
        pollSessions();
      } catch (e) { flash(`couldn't send the goal: ${e.message}`, 6000); }
    }, { lines: [{ text: "Its session keeps working on its own until this is true (Claude Code's /goal).", role: "dim" }] });
  }
  function rename(s) {
    if (s.mode === "axa") return flash("the commander keeps its name");
    ask(`Rename ${nameOf(s)}`, (name) => call(`/api/terms/${s.id}/rename`, { method: "POST", body: { name } }).then(pollSessions), { value: clean(s.name) });
  }
  function closeSession(s) {
    const wt = s.worktree ? ` Its worktree folder stays (branch ${s.worktree.branch}).` : "";
    pick(`Close ${nameOf(s)}? This ends what's running in it.${wt}`, [{ label: "Keep it running", value: false }, { label: "Close it", value: true }], async (o) => {
      if (!o.value) return;
      try { await call(`/api/terms/${s.id}`, { method: "DELETE" }); if (live?.id === s.id) { live.close(); live = null; screen = "hub"; } await pollHub(); flash(`closed ${nameOf(s)}`); }
      catch (e) { flash(`couldn't close it: ${e.message}`); }
    });
  }
  async function answerAlert(which, s = waitingOthers()[0]) {
    if (!s) return flash("nothing is waiting on you");
    const o = which === "yes" ? yesOpt(s.choices) : noOpt(s.choices);
    try { await call(`/api/terms/${s.id}/answer`, { method: "POST", body: { n: o.n, label: o.label } }); flash(`${nameOf(s)}: answered "${o.label}"`); await pollSessions(); }
    catch (e) { flash(`couldn't answer: ${e.message}`); }
  }
  function runVerify(s) {
    const ov = { title: `${nameOf(s)} · checks (running…)`, lines: [], wrap: false, hint: "Esc closes (stops the checks)" };
    viewer(ov.title, [], ov); overlay = ov;
    const child = spawn(process.execPath, [join(pluginRoot, "skills", "verify", "verify.mjs"), s.cwd], { cwd: s.cwd, env: { ...process.env, CI: "1" } });
    const dec = new StringDecoder("utf8");
    let part = "";
    const add = (c) => { const t = part + dec.write(c), ls = t.split("\n"); part = ls.pop(); for (const l of ls) ov.lines.push({ text: l, role: /\| FAIL \|/.test(l) ? "del" : /\| PASS \|/.test(l) ? "add" : "" }); ov.scroll = 1e9; schedule(); };
    child.stdout.on("data", add); child.stderr.on("data", add);
    child.on("close", (code) => { if (part) ov.lines.push({ text: part }); ov.title = `${nameOf(s)} · checks · ${code === 0 ? "all pass" : "something failed"}`; schedule(); });
    ov.onClose = () => { try { child.kill(); } catch {} };
  }
  function useAgent(a) {
    ask(`Task for ${a.name}`, async (task) => {
      const text = `Use the ${a.name} agent (subagent_type "${a.name}") for this task: ${task}`;
      const c = commander();
      if (c && ["ready", "done"].includes(c.status)) { await call(`/api/terms/${c.id}/input`, { method: "POST", body: { text } }).catch((e) => flash(`couldn't send: ${e.message}`)); return openLive(c); }
      const s = c || (await openCommander());
      if (s) { pendingSend = { id: s.id, text }; flash("the commander gets the task as soon as it's ready", 5000); openLive(data.sessions.find((x) => x.id === s.id) || s); }
    }, { lines: [{ text: clean(a.description), role: "dim" }] });
  }
  const stopVoice = () => call("/api/voice/stop", { method: "POST" }).catch(() => {});
  let voiceInfo = null; // the daemon's /api/voice answer (engine, Kokoro installed, voices), refreshed by the pickers
  function toggleVoice() {
    stopVoice();
    if (voiceEnv) return flash(`voice is forced ${voiceEnv} by AXA_VOICE`);
    cfg.voice = voiceOn() ? "off" : "on"; saveCfg();
    flash(cfg.voice === "on" ? "voice on: AXA reads its replies aloud (Esc stops it)" : "voice off");
  }
  async function pickVoice(back) {
    let v;
    try { v = await call("/api/voice"); } catch (e) { flash(`couldn't ask the daemon: ${e.message}`); return back(); }
    voiceInfo = v;
    if (!v.backend) { flash(`no voice here: ${v.why}`, 6000); return back(); }
    const kokoro = v.engine === "kokoro";
    const opts = [{ label: "Default", hint: kokoro ? `Kokoro's ${v.kokoro?.defaultVoice || "af_heart"}` : "the system's voice", value: "" },
      ...v.voices.map((n) => ({ label: n, hint: kokoro ? KOKORO_KIND[n.slice(0, 2)] : "", value: n }))];
    pick(`Voice (${v.backend})`, opts, (o) => { cfg.voiceName = o.value; saveCfg(); back(); }, { selected: Math.max(0, opts.findIndex((o) => o.value === cfg.voiceName)) });
  }
  // Kokoro (the neural voice, once `axa voice install kokoro` has run) or the computer's own voices
  async function pickEngine(back) {
    let v;
    try { v = await call("/api/voice"); } catch (e) { flash(`couldn't ask the daemon: ${e.message}`); return back(); }
    voiceInfo = v;
    const ok = !!v.kokoro?.installed, now = v.engine || "system";
    const opts = [
      { label: "Kokoro", hint: ok ? `neural, offline${now === "kokoro" ? " · in use" : ""}` : "not installed: run axa voice install kokoro", value: "kokoro", dim: !ok },
      { label: "System", hint: `your computer's own voices${v.system ? ` (${v.system})` : ""}${now === "system" ? " · in use" : ""}`, value: "system" },
    ];
    pick("Voice engine", opts, (o) => {
      if (o.value === "kokoro" && !ok) { flash("Kokoro isn't installed: run  axa voice install kokoro  in a terminal", 7000); return back(); }
      if (o.value !== now) { cfg.voiceEngine = o.value; cfg.voiceName = ""; stopVoice(); saveCfg(); voiceInfo = { ...v, engine: o.value }; }
      back();
    }, { selected: now === "kokoro" ? 0 : 1 });
  }
  // the settings rows (also listed in the Ctrl+P palette)
  const settingsOpts = () => [
    { label: "Theme", hint: cfg.theme, value: "theme" },
    { label: "Prefix key", hint: keyName(), value: "prefix" },
    { label: "Icons", hint: cfg.icons === "nerd" ? "Nerd Font" : "plain Unicode", value: "icons" },
    { label: "Bell when a session needs you", hint: cfg.bell ? "on" : "off", value: "bell" },
    { label: "Motion (map animation)", hint: motionNow() + (envReduced && cfg.motion === "full" ? " (AXA_REDUCED_MOTION)" : ""), value: "motion" },
    { label: "Voice (reads AXA's replies aloud)", hint: (voiceOn() ? "on" : "off") + (voiceEnv ? " (AXA_VOICE)" : ""), value: "voice" },
    { label: "Voice engine", hint: voiceInfo ? (voiceInfo.engine === "kokoro" ? "Kokoro" : "System") + (voiceInfo.kokoro?.installed ? "" : " (Kokoro: not installed)") : cfg.voiceEngine === "kokoro" ? "Kokoro" : cfg.voiceEngine === "system" ? "System" : "automatic", value: "voiceEngine" },
    { label: "Voice name", hint: cfg.voiceName || (voiceInfo?.engine === "kokoro" ? "af_heart" : "default"), value: "voiceName" },
    { label: "Voice speed", hint: SPEEDS[cfg.voiceRate] || "normal", value: "voiceRate" },
    { label: "Say when there's more on screen", hint: cfg.voiceMoreHint === false ? "off" : "on", value: "voiceMoreHint" },
    { label: "Test the voice", hint: "says \"AXA voice check.\"", value: "voiceTest" },
    { label: "Long replies are spoken as", hint: SUMMARY_HINT[cfg.voiceSummary] || SUMMARY_HINT.model, value: "voiceSummary" },
    { label: "How much the voice says", hint: VERBOSITY_HINT[cfg.voiceVerbosity] || VERBOSITY_HINT.normal, value: "voiceVerbosity" },
    { label: "Earcons (a tone before the words)", hint: cfg.voiceEarcons === "off" ? "off" : "on", value: "voiceEarcons" },
    { label: "Quiet hours (no voice; needs-you as a toast)", hint: cfg.voiceQuiet || "off", value: "voiceQuiet" },
    { label: "Working sessions at most (the commander's cap)", hint: String(cfg.sessions?.maxWorking || 5), value: "maxWorking" },
    { label: "Interruptions", hint: MODE_HINT[cfg.notify?.mode] || MODE_HINT.live, value: "notifyMode" },
    { label: "A voice per project (Kokoro)", hint: cfg.voicePerProject === "on" ? "on" : "off", value: "voicePerProject" },
    { label: "Speak notifications", hint: NOTIFY_HINT[cfg.notify?.voice || "needs-you"], value: "notifyVoice" },
    { label: "Desktop notifications", hint: NOTIFY_HINT[cfg.notify?.desktop || "needs-you"], value: "notifyDesktop" },
    { label: "Daily brief (all projects, once a day)", hint: cfg.notify?.brief_at || "off", value: "brief" },
  ];
  function settings(start = 0) {
    const opts = settingsOpts;
    const cycle = (arr, v) => arr[(arr.indexOf(v) + 1) % arr.length];
    const again = (selected) => pick("Settings (Enter changes)", opts(), (o) => {
      if (o.value === "theme") { cfg.theme = cycle(THEME_NAMES, cfg.theme); setTheme(cfg.theme); }
      if (o.value === "icons") { cfg.icons = cfg.icons === "nerd" ? "plain" : "nerd"; setIcons(cfg.icons); }
      if (o.value === "prefix") cfg.prefix = cycle(Object.keys(PREFIXES), cfg.prefix);
      if (o.value === "bell") cfg.bell = !cfg.bell;
      if (o.value === "motion") { cfg.motion = cycle(MOTIONS, MOTIONS.includes(cfg.motion) ? cfg.motion : "full"); setMotion(motionNow()); }
      if (o.value === "voice") { if (voiceEnv) flash(`voice is forced ${voiceEnv} by AXA_VOICE`); else { cfg.voice = voiceOn() ? "off" : "on"; if (cfg.voice === "off") stopVoice(); } }
      if (o.value === "voiceSummary") cfg.voiceSummary = cycle(Object.keys(SUMMARY_HINT), SUMMARY_HINT[cfg.voiceSummary] ? cfg.voiceSummary : "model");
      if (o.value === "brief") cfg.notify = nextBrief(cfg.notify);
      if (o.value === "voiceVerbosity") cfg.voiceVerbosity = cycle(Object.keys(VERBOSITY_HINT), VERBOSITY_HINT[cfg.voiceVerbosity] ? cfg.voiceVerbosity : "normal");
      if (o.value === "maxWorking") cfg.sessions = { ...cfg.sessions, maxWorking: cycle([3, 5, 8, 10], cfg.sessions?.maxWorking || 5) };
      if (o.value === "notifyMode") cfg.notify = { ...cfg.notify, mode: cycle(MODES, MODES.includes(cfg.notify?.mode) ? cfg.notify.mode : "live") };
      if (o.value === "voicePerProject") cfg.voicePerProject = cfg.voicePerProject === "on" ? "off" : "on";
      if (o.value === "voiceEarcons") cfg.voiceEarcons = cfg.voiceEarcons === "off" ? "on" : "off";
      if (o.value === "voiceQuiet") { const v = cycle(QUIET_HOURS, cfg.voiceQuiet || "off"); if (v === "off") delete cfg.voiceQuiet; else cfg.voiceQuiet = v; }
      if (o.value === "notifyVoice") cfg.notify = { ...cfg.notify, voice: cycle(NOTIFY_LEVELS, cfg.notify?.voice || "needs-you") };
      if (o.value === "notifyDesktop") cfg.notify = { ...cfg.notify, desktop: cycle(NOTIFY_LEVELS, cfg.notify?.desktop || "needs-you") };
      if (o.value === "voiceMoreHint") cfg.voiceMoreHint = cfg.voiceMoreHint === false;
      if (o.value === "voiceRate") cfg.voiceRate = cfg.voiceRate >= 2 ? -2 : (Math.round(Number(cfg.voiceRate)) || 0) + 1;
      if (o.value === "voiceTest") call("/api/voice/test", { method: "POST" }).then(() => flash("speaking…"), (e) => flash(`no voice: ${e.message}`));
      saveCfg(); prevRows = [];
      if (o.value === "voiceName") return pickVoice(() => again(opts().findIndex((x) => x.value === "voiceName")));
      if (o.value === "voiceEngine") return pickEngine(() => again(opts().findIndex((x) => x.value === "voiceEngine")));
      again(opts().findIndex((x) => x.value === o.value));
    }, { selected, hint: `Enter changes · Esc done · saved in ${tilde(files.ui)}` });
    // the engine row needs the daemon's view (is Kokoro installed?); don't hold the overlay up for long
    Promise.race([call("/api/voice").then((v) => { voiceInfo = v; }, () => {}), new Promise((r) => setTimeout(r, 1500))]).then(() => again(start));
  }
  function help() {
    const k = keyName();
    viewer("AXA keys", [
      ...keymapHelp(),
      { text: "" },
      { text: "More", role: "head" },
      { text: "  Control: ↑/↓ pick a session (or click it on the map or table) · : talk to the commander" },
      { text: "  ↑/↓ or j/k, PgUp/PgDn    move in a panel        Enter   open the selected thing" },
      { text: "  a   the AXA commander (opens it, or starts it)   N   new session (pick a folder)" },
      { text: "  n   notifications (newest first: Enter goes to the session, c clears; the bell counts the unread)" },
      { text: "  /   filter the panel     y / x   answer the prompt in the yellow bar   !  go to it" },
      { text: "  o   web console          ,  settings             q   quit (sessions keep running)" },
      { text: "  Control: m   voice on/off (AXA reads its replies aloud) · Esc stops it speaking" },
      { text: "" },
      { text: "Mouse", role: "head" },
      { text: "  Control: click the commander's box (or its conversation) to talk to AXA · ⏎ send sends" },
      { text: "           click anywhere else, or Esc, to stop typing" },
      { text: "  Drag over the commander's text to copy it · double-click a message to copy all of it" },
      { text: "  Click a tab, a session, a chat, any key hint in the footer, or the NEEDS YOU chip (jumps there)" },
      { text: "  Approve takes two clicks (the button reads \"click again to approve\"); Decline takes one" },
      { text: "  Popups: click an item to select it, click it again (or double-click) to choose; ✕ or a click outside closes" },
      { text: "  Shift+drag uses your terminal's own selection instead" },
      { text: "" },
      { text: `Inside a session (everything you type goes to it; ${k} then a key is for AXA)`, role: "head" },
      { text: `  ${k} h   back to the hub (the session keeps running)` },
      { text: `  ${k} n / p   next / previous session      ${k} a   the commander` },
      { text: `  ${k} y / x   answer the prompt in the yellow bar      ${k} !   go to it` },
      { text: `  ${k} d   changes · g goal · v checks · i paste an image · r rename · X close · q quit` },
      { text: `  ${k} ${k}   sends a literal ${k} to the session` },
      { text: "  Ctrl+V or Alt+V   pastes an image from your clipboard if there is one (else its text)" },
      { text: "  On Control: press : then Alt+V (or Ctrl+V) to attach a clipboard image for the commander" },
      { text: "  Mouse: scroll goes to the session; drag selects and copies (Shift+drag: your terminal's own)" },
      { text: "" },
      { text: "Workspace (6): live sessions side by side", role: "head" },
      { text: "  Sidebar: ↑/↓ pick a space · Enter (or a click) puts it in a pane (a new one up to 4, else the focused one)" },
      { text: "           ◫ live map puts the lanes in a pane · an agent row opens its detail · → or a click on a pane types in it" },
      { text: "           | side by side · - stacked · z zoom · ⌫ remove the pane · + new layout · [ ] switch layouts · W close it · Esc Control" },
      { text: `  In a pane everything you type goes to its session; ${k} then:` },
      { text: `    ←↑↓→ move between panes (← from the leftmost: the sidebar) · o next pane · s show / hide the sidebar · z zoom · x remove the pane` },
      { text: `    | / - split · c new layout · 1-9 or [ ] switch layouts · y / n answer its prompt · Enter full screen · a the commander · h Control` },
      { text: "  A pane that waits on you turns amber: click y twice to approve, x once to decline (as in the yellow bar)" },
      { text: `  ▲ N need you (top right; Space, ${k} Space or a click) puts the next one on screen · below 120 columns the sidebar is compact, below 90 hidden` },
      { text: "  Removing a pane never closes its session. The layouts are saved with your settings." },
      { text: "" },
      { text: "Voice", role: "head" },
      { text: "  AXA speaks the commander's finished replies (the short version) with your computer's own voices." },
      { text: "  m on Control or , settings turns it on; pick the voice and speed there; AXA_VOICE=1/0 forces it." },
      { text: "  A better, offline neural voice: axa voice install kokoro (then Voice engine in , settings switches)." },
      { text: "  To talk back, turn on Claude Code's hold-to-talk dictation (/config, \"voiceEnabled\") in the commander." },
      { text: "" },
      { text: `Settings: ${tilde(files.ui)}   ·   web console: axa web   ·   port ${port}`, role: "dim" },
    ]);
  }
  async function pasteImage() {
    const s = data.sessions.find((x) => x.id === live?.id);
    if (!s || !live || live.dead) return;
    let target;
    try { target = pasteFile(s.cwd); } catch (e) { return flash(`couldn't save the image: ${e.message}`); }
    flash("reading the clipboard…", 15000);
    const r = await readClipboard(target.file);
    if (r?.image) {
      if (target.repo) { const { excludeLocally } = await import("../core/git.mjs"); excludeLocally(target.repo, "/.claude/axa-pastes/"); }
      live.write(`${target.file} `); // Claude Code reads image files by path
      flash(`image pasted: ${tilde(target.file)}`);
    } else if (r?.text) { live.write(`${ESC}[200~${r.text.replace(/\x1b\[20[01]~/g, "")}${ESC}[201~`); toast = null; schedule(); }
    else flash("nothing to paste: copy an image first (on Windows: Win+Shift+S)");
  }
  // Control: a clipboard image (saved in the pastes folder) or its text goes into the commander box
  async function pasteForCommander() {
    if (screen !== "hub" || overlay || PANELS[focus] !== "control") return flash("press : on Control to talk to AXA, then Alt+V");
    let file;
    try { mkdirSync(files.pastes, { recursive: true, mode: 0o700 }); file = join(files.pastes, `paste-${new Date().toISOString().replace(/[:.]/g, "-")}.png`); }
    catch (e) { return flash(`couldn't save the image: ${e.message}`); }
    flash("reading the clipboard…", 15000);
    const r = await readClipboard(file);
    if (r?.image) { cmdInput += `${file} `; focusInput = true; flash(`image attached: ${tilde(file)}`); }
    else if (r?.text) { cmdInput += r.text.replace(/\r?\n|\r/g, " "); focusInput = true; toast = null; }
    else flash("nothing to paste: copy an image first (on Windows: Win+Shift+S)");
    schedule();
  }
  // a bracketed paste in the hub or a dialog: the text goes into the open box and never sends
  function hubPaste(text) {
    if (!text.trim()) return pasteForCommander(); // an image-only clipboard pastes nothing
    const t = text.replace(/\r?\n|\r/g, " ");
    if (overlay && typeof overlay.input === "string") { overlay.input += t; return; }
    if (!overlay && screen === "hub" && PANELS[focus] === "control") { focusInput = true; cmdInput += t; return; }
    flash("press : on Control to talk to AXA, then paste");
  }

  // ---------- keys ----------
  const current = () => items(PANELS[focus])[sel[PANELS[focus]]];
  const selectedSession = () => { const it = current(); return it?.kind === "session" ? it.s : null; };
  async function sendToCommander(text) {
    const c = commander();
    if (c && ["ready", "done"].includes(c.status) && !c.awaiting_permission) {
      try { await call(`/api/terms/${c.id}/input`, { method: "POST", body: { text } }); flash("sent to the commander"); } catch (e) { flash(`couldn't send: ${e.message}`); }
      return;
    }
    if (c) { pendingSend = { id: c.id, text }; return flash("the commander is busy: it gets this as soon as it's free", 5000); }
    const cwd = inHome(process.cwd()) ? process.cwd() : homedir();
    try { const s = await call("/api/terms", { method: "POST", body: { mode: "axa", cwd, cols: W, rows: H - 1 } }); pendingSend = { id: s.id, text }; flash("starting the commander; it gets your message when it's ready", 6000); await pollSessions(); }
    catch (e) { flash(`couldn't start the commander: ${e.message}`); }
  }
  // "what's up": every session in a few sentences, shown here and said when the voice is on
  function whatsUpNow() {
    call("/api/whatsup", { method: "POST" }).then((r) => flash(r.text, 9000), (e) => flash(`couldn't ask: ${e.message}`));
  }
  function controlKey(k) {
    if (focusInput) {
      if (k === "\x1b[5~") { cmdScroll += 8; return true; }
      if (k === "\x1b[6~") { cmdScroll = Math.max(0, cmdScroll - 8); return true; }
      if (k === "\r") { const t = cmdInput.trim(); if (t) { sendToCommander(t); cmdInput = ""; } focusInput = false; return true; }
      if (k === ESC) { focusInput = false; return true; }
      if (k === "\x7f" || k === "\b") { cmdInput = [...cmdInput].slice(0, -1).join(""); return true; }
      if (k === "\x15") { cmdInput = ""; return true; }
      if (!k.startsWith(ESC) && k >= " ") { cmdInput += k; return true; }
      return true;
    }
    const o = ctlOrder(), cur = ctlSelected(), i = Math.max(0, o.findIndex((s) => s.id === cur?.id));
    const go = (d) => { if (o.length) ctlSel = o[Math.max(0, Math.min(o.length - 1, i + d))].id; };
    const nChats = Math.min(data.chats.length, 9);
    if (k === "\x1b[5~") { cmdScroll += 8; return true; }
    if (k === "\x1b[6~") { cmdScroll = Math.max(0, cmdScroll - 8); return true; }
    if (k === "\x1b[F" || k === "\x1b[4~") { cmdScroll = 0; return true; }
    switch (k) {
      case ":": case "i": case "c": focusInput = true; return true;
      case "\x1b[C": case "l": zone = "chats"; return true;
      case "\x1b[D": case "h": zone = "map"; return true;
      case "\x1b[A": case "k": if (zone === "chats") chatSel = Math.max(0, chatSel - 1); else go(-1); return true;
      case "\x1b[B": case "j": if (zone === "chats") chatSel = Math.min(Math.max(0, nChats - 1), chatSel + 1); else go(1); return true;
      case "\r":
        if (zone === "chats") { const c = data.chats[chatSel]; if (c) resumeChat(c); return true; }
        if (cur) openLive(cur); else openCommander();
        return true;
    }
    if (k === ESC) stopVoice(); // Esc hushes AXA's voice
    if (zone === "chats" && k === ESC) { zone = "map"; return true; }
    if (k === "m") { toggleVoice(); return true; }
    if (k === "w") { whatsUpNow(); return true; }
    // the selected lane waits on a prompt: y / x answer that one (the hint shows on its lane)
    if ((k === "y" || k === "x") && cur?.status === "waiting" && cur.choices) { answerAlert(k === "y" ? "yes" : "no", cur); return true; }
    if (cur && { d: 1, g: 1, v: 1, r: 1, X: 1 }[k]) { ({ d: showDiff, g: giveGoal, v: runVerify, r: rename, X: closeSession })[k](cur); return true; }
    return false;
  }
  function hubKey(k) {
    const panel = PANELS[focus], list = items(panel);
    if (panel === "control" && controlKey(k)) return;
    if (panel === "workspace" && !filtering && wsKey(k)) return;
    if (filtering) {
      if (k === "\r" || k === "\x1b[B") { filtering = false; return; }
      if (k === ESC) { filtering = false; filter[panel] = ""; return; }
      if (k === "\x7f" || k === "\b") { filter[panel] = [...filter[panel]].slice(0, -1).join(""); sel[panel] = 0; return; }
      if (!k.startsWith(ESC) && k >= " ") { filter[panel] += k; sel[panel] = 0; }
      return;
    }
    const it = list[sel[panel]];
    // Projects: g a goal, r a milestone review, h its handoff file (before the list keys: g and h move there)
    if (panel === "projects" && it?.kind === "project" && ["g", "r", "h"].includes(k)) return projectKey(k, it.p);
    const move = (d) => { sel[panel] = Math.max(0, Math.min(list.length - 1, sel[panel] + d)); };
    switch (k) {
      case "\t": focus = (focus + 1) % PANELS.length; return;
      case "\x1b[Z": focus = (focus + PANELS.length - 1) % PANELS.length; return;
      case "1": case "2": case "3": case "4": case "5": case "6": focus = Number(k) - 1; return;
      case "\x1b[A": case "k": return move(-1);
      case "\x1b[B": case "j": return move(1);
      case "\x1b[5~": return move(-10);
      case "\x1b[6~": return move(10);
      case "\x1b[H": case "\x1b[1~": case "g": sel[panel] = 0; return;
      case "\x1b[F": case "\x1b[4~": case "G": sel[panel] = list.length - 1; return;
      case "\x1b[C": case "l": focus = (focus + 1) % PANELS.length; return;
      case "\x1b[D": case "h": focus = (focus + PANELS.length - 1) % PANELS.length; return;
      case "/": filtering = true; return;
      case ESC: if (filter[panel]) filter[panel] = ""; return;
      case "q": case "\x03": return quit();
      case "?": return help();
      case ",": return settings();
      case "o": openUrl(webUrl()); return flash("opened the web console in your browser");
      case "a": return openCommander();
      case "n": return openNotifications();
      case "$": return openUsage();
      case "\x10": return openPalette();
      case " ": return nextNeedsYou();
      case "L": return openQueue();
      case "N": return panel === "projects" && it?.kind === "project" ? newSession(it.p) : newSession();
      case "y": return answerAlert("yes");
      case "x": return answerAlert("no");
      case "!": { const w = waitingOthers()[0]; return w ? openLive(w) : flash("nothing is waiting on you"); }
      case "R": return pollHub().then(() => flash("refreshed"));
      case "\r":
        if (!it) return;
        if (it.kind === "commander-off") return openCommander();
        if (it.kind === "session") return openLive(it.s);
        if (it.kind === "chat") return resumeChat(it.c);
        if (it.kind === "agent") return useAgent(it.a);
        if (it.kind === "project") { const open = data.sessions.find((s) => s.alive && s.mode !== "axa" && (s.worktree?.repo || s.cwd) === it.p.path); return open ? openLive(open) : newSession(it.p); }
        if (it.kind === "home") return newSession({ name: "home", path: homedir() });
        return;
    }
    const s = selectedSession();
    if (panel === "sessions" && s) {
      if (k === "d") return showDiff(s);
      if (k === "g") return giveGoal(s);
      if (k === "v") return runVerify(s);
      if (k === "r") return rename(s);
      if (k === "X") return closeSession(s);
    }
    if (panel === "agents" && it?.kind === "agent" && k === "u") return useAgent(it.a);
    if (panel === "projects" && it?.kind === "project") {
      if (k === "w") return newSession(it.p, { worktree: true });
      if (k === "s") return newSession(it.p, { mode: "shell" });
    }
  }
  // Ctrl-b then a key, inside a live session
  function liveAction(k) {
    const s = data.sessions.find((x) => x.id === live?.id);
    const order = orderedSessions().filter((x) => x.alive);
    const step = (d) => { if (!order.length) return; const i = order.findIndex((x) => x.id === live?.id); openLive(order[(i + d + order.length) % order.length]); };
    if (k === prefixByte()) return live?.write(k);
    switch (k) {
      case "h": case ESC: case " ": case "\x1b[D": return toHub();
      case "n": case "\x1b[C": return step(1);
      case "p": return step(-1);
      case "a": return openCommander();
      case "y": return answerAlert("yes");
      case "x": return answerAlert("no");
      case "!": { const w = waitingOthers()[0]; return w ? openLive(w) : flash("nothing is waiting on you"); }
      case "q": return quit();
      case "?": return help();
      case "o": openUrl(webUrl()); return flash("opened the web console in your browser");
      case "i": return pasteImage();
      case ",": return settings();
    }
    if (/^[1-9]$/.test(k)) return order[Number(k) - 1] && openLive(order[Number(k) - 1]);
    if (!s) return;
    if (k === "d") return showDiff(s);
    if (k === "g") return giveGoal(s);
    if (k === "v") return runVerify(s);
    if (k === "r") return rename(s);
    if (k === "X") return closeSession(s);
    flash(`${keyName()} ${k === "\r" ? "Enter" : k}: not an AXA key (${keyName()} ? lists them)`);
  }
  function keysOf(d) {
    const keys = [];
    for (let i = 0; i < d.length;) {
      if (d[i] === ESC) {
        // ESC [ ... and ESC O x are keys (arrows...); ESC then anything else is Esc, then that key
        const m = /^\x1b(?:\[[0-9;?]*[ -/]*[@-~]|O[A-Za-z])?/.exec(d.slice(i));
        keys.push(m[0]); i += m[0].length;
      } else { const ch = String.fromCodePoint(d.codePointAt(i)); keys.push(ch); i += ch.length; }
    }
    return keys;
  }
  let lastClick = { at: 0, panel: null, i: -1 }, lastTyping = 0;
  // the commander's text: press starts a selection, a drag (32) extends it, release copies it;
  // a double-click on a message copies the whole message. true when the event was ours.
  function cmdMouse(b, x, by, up) {
    const lines = ctl.cmdText || [];
    if (b === 32 && cmdSel && !cmdSel.done) { cmdSel.endRow = by; cmdSel.endCol = x; cmdSel.dragged = true; return true; }
    if (b === 0 && up && cmdSel && !cmdSel.done) {
      const text = cmdSel.dragged ? selectedText(lines, cmdSel) : "";
      if (!text) { if (!cmdSel.dragged) focusInput = true; cmdSel = null; return true; } // a click, not a drag: talk to AXA
      copyToClipboard(text);
      const n = [...text].length;
      flash(`copied ${n} character${n === 1 ? "" : "s"}`);
      const mine = (cmdSel.done = Date.now());
      setTimeout(() => { if (cmdSel?.done === mine) { cmdSel = null; schedule(); } }, 1000); // the highlight lingers a moment
      return true;
    }
    if (b !== 0 || up) return false;
    cmdSel = null;
    const inText = x > (ctl.midL ?? ctl.L) + 1 && by >= ctl.cmdTop && by < ctl.cmdBottom && lines.length && by >= lines[0].row && by <= lines.at(-1).row;
    if (!inText) { if (!inCommander(x, by)) return false; focusInput = true; return true; } // the box, the header, blank rows
    const l = lines.find((t) => t.row === by);
    if (l && l.msg >= 0 && cmdMsgs[l.msg]) {
      const again = Date.now() - lastClick.at < 450 && lastClick.i === `msg:${l.msg}`;
      lastClick = { at: again ? 0 : Date.now(), panel: "control", i: `msg:${l.msg}` };
      if (again) { const t = msgText(cmdMsgs[l.msg].text); if (t) { copyToClipboard(t); flash("copied the message"); } return true; }
    }
    cmdSel = { startRow: by, startCol: x, endRow: by, endCol: x, scroll: cmdScroll, dragged: false, done: 0 };
    return true;
  }
  // the commander panel on Control (x 1-based, by a body row)
  const inCommander = (x, by) => x > (ctl.midL ?? ctl.L) && by >= ctl.cmdTop && by < ctl.cmdBottom;
  const onControl = () => screen === "hub" && !overlay && PANELS[focus] === "control" && ctl.y0;
  // a click on an Approve button (the alert bar's y, the Approvals panel's, the footer's y)
  function onApprove(x, y) {
    if (overlay) return false;
    if (alertY && y === alertY) return hitAt(alertHits, x, y)?.k === "yes";
    if (screen !== "hub") return false;
    if (footY && y === footY) return hitAt(footHits, x, y)?.k === "y";
    if (wsOnApprove(x, y)) return true;
    return !!onControl() && hitAt(ctl.apHits || [], x, y - ctl.y0)?.which === "yes";
  }
  // answer the prompt shown in the yellow bar by mouse: decline at once; approve on the second click, and
  // only if it's still the same prompt. Same path as the y/x keys (answerAlert).
  function clickAnswer(which) {
    const s = waitingOthers()[0];
    if (!s) { approveArm.disarm(); return flash("nothing is waiting on you"); }
    if (which === "no") { approveArm.disarm(); return answerAlert("no", s); }
    if (approveArm.press(armKey(s)) === "fire") return answerAlert("yes", s);
    setTimeout(schedule, 4050); // the button goes back to normal when it disarms
  }
  // a footer hint: the same as pressing its key
  function footerClick(k) {
    if (k === "y" || k === "x") return clickAnswer(k === "y" ? "yes" : "no");
    if (k === "drag") return flash("drag over the commander's text to copy it");
    const key = hintKey(k);
    if (!key) return;
    if (focusInput && !["⏎", "Esc"].includes(k)) focusInput = false; // help, quit… while typing: stop typing first
    hubKey(key);
  }
  function onMouse(b, x, y, up) {
    const press = b === 0 && !up;
    if (press && !onApprove(x, y)) approveArm.disarm(); // any other click disarms Approve
    if (overlay) {
      const ov = overlay;
      if (b === 64 || b === 65) { ov.scroll = (ov.scroll || 0) + (b === 64 ? -3 : 3); ov.follow = undefined; return schedule(); }
      if (!press || !ov.geo) return;
      const h = overlayHit(ov.geo, x, y);
      if (h.kind === "outside" || h.kind === "close") overlayKey(ESC); // like Esc
      else if (h.kind === "more") { ov.scroll = (ov.scroll || 0) + ov.geo.listH; ov.follow = undefined; }
      else if (h.kind === "item" && ov.pickAt) ov.pickAt(h.i);
      return schedule();
    }
    // the yellow bar (in the hub and above a live session): y approves (two clicks), x declines, the rest goes there
    if (alertY && y === alertY) {
      const h = press && hitAt(alertHits, x, y);
      if (h?.k === "yes" || h?.k === "no") clickAnswer(h.k);
      else if (h?.k === "go") { const w = waitingOthers()[0]; if (w) openLive(w); }
      return schedule();
    }
    if (screen === "live") {
      if (y === 1) { if (!up && b === 0 && x <= 14) toHub(); return; }
      if (live && y > live.top && !live.dead) live.mouse(b, x, y - live.top, up);
      return;
    }
    if (onWorkspace()) { wsMouse(b, x, y, up); return schedule(); }
    if (footY && y === footY) { const h = press && hitAt(footHits, x, y); if (h) footerClick(h.k); return schedule(); }
    // a click outside the commander panel stops typing to it
    if (press && focusInput && !(onControl() && inCommander(x, y - ctl.y0))) focusInput = false;
    if (y === 1) {
      const th = press && hitAt(titleHits, x, y);
      if (th?.k === "bell") { openNotifications(); return schedule(); }
      if (th) { const w = data.sessions.filter((s) => ["waiting", "needs_trust", "stuck"].includes(s.status)).sort(byUrgency)[0]; if (w) openLive(w); }
      return schedule();
    }
    if (y === 2) { const t = tabHits.find((h) => x >= h.x0 && x <= h.x1); if (t && press) focus = t.i; return schedule(); }
    if (PANELS[focus] === "control" && ctl.y0) {
      const by = y - ctl.y0; // body row (0-based)
      if ((b === 64 || b === 65) && inCommander(x, by)) { cmdScroll = Math.max(0, cmdScroll + (b === 64 ? 3 : -3)); cmdSel = null; return schedule(); }
      // the wheel over the recent chats picks one
      if ((b === 64 || b === 65) && ctl.tableTop && by >= ctl.tableTop - 1 && x <= Math.round(ctl.L * 0.55)) { zone = "chats"; chatSel = Math.max(0, Math.min(Math.min(data.chats.length, 9) - 1, chatSel + (b === 64 ? -1 : 1))); return schedule(); }
      if (press) {
        const a = hitAt(ctl.apHits || [], x, by);
        if (a) { clickAnswer(a.which); return schedule(); }
        // the send button at the end of the input line
        if (by === ctl.inputRow && ctl.sendHit && x >= ctl.sendHit.x0 && x <= ctl.sendHit.x1) {
          focusInput = true;
          if (cmdInput.trim()) controlKey("\r");
          return schedule();
        }
      }
      if (cmdMouse(b, x, by, up)) return schedule();
      if (b !== 0 || up) return;
      const m = ctl.mapHits.find((h) => by - ctl.mapTop >= h.row0 && by - ctl.mapTop <= h.row1 && x - 2 >= h.col0 && x - 2 <= h.col1);
      const c = x <= Math.round(ctl.L * 0.55) && ctl.chatHits.find((h) => by - ctl.tableTop === h.row);
      if (c) {
        const again = Date.now() - lastClick.at < 450 && lastClick.i === `chat:${c.i}`;
        zone = "chats"; chatSel = c.i; lastClick = { at: Date.now(), panel: "control", i: `chat:${c.i}` };
        if (again && data.chats[c.i]) resumeChat(data.chats[c.i]);
        return schedule();
      }
      if (m?.agent) return openAgent(m.id, m.agent);
      const id = m?.id;
      if (!id) return;
      zone = "map";
      if (id === "commander") return openCommander();
      const again = Date.now() - lastClick.at < 450 && lastClick.i === id;
      ctlSel = id; lastClick = { at: Date.now(), panel: "control", i: id };
      if (again) { const s = data.sessions.find((x) => x.id === id); if (s) openLive(s); }
      return schedule();
    }
    // the wheel anywhere over a list moves its selection
    if ((b === 64 || b === 65) && listArea && y >= listArea.y0 && y <= listArea.y1 && x >= listArea.x0 && x <= listArea.x1) {
      const n = items(listArea.panel).length;
      sel[listArea.panel] = Math.max(0, Math.min(n - 1, sel[listArea.panel] + (b === 64 ? -1 : 1)));
      return schedule();
    }
    const hit = hits.find((h) => y === h.y && x >= h.x0 && x <= h.x1);
    if (!hit) return;
    const p = PANELS.indexOf(hit.panel);
    if (b !== 0 || up) return;
    focus = p;
    if (hit.i !== undefined) {
      const again = Date.now() - lastClick.at < 450 && lastClick.panel === hit.panel && lastClick.i === hit.i;
      sel[hit.panel] = hit.i;
      lastClick = { at: Date.now(), panel: hit.panel, i: hit.i };
      if (again) hubKey("\r");
    }
    schedule();
  }
  // Ctrl+V inside a session: an image on the clipboard is pasted as a file; text as a normal paste
  let pasting = null;
  const held = [];
  function sendLive(chunk) {
    if (!live || live.dead) return;
    if (pasting) return held.push(chunk);
    const k = chunk.indexOf("\x16");
    if (k < 0) {
      live.write(chunk);
      // tell the daemon you're typing here (the supervisor won't type into the commander meanwhile)
      if (Date.now() - lastTyping > 5000) { lastTyping = Date.now(); call(`/api/terms/${live.id}/typing`, { method: "POST", body: {} }).catch(() => {}); }
      return;
    }
    if (k) live.write(chunk.slice(0, k));
    if (chunk.length > k + 1) held.push(chunk.slice(k + 1));
    pasting = pasteImage().finally(() => { pasting = null; const rest = held.splice(0).join(""); if (rest) sendLive(rest); });
  }
  const decoder = new StringDecoder("utf8");
  const MOUSE = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;
  const PS = `${ESC}[200~`, PE = `${ESC}[201~`;
  let pasteBuf = "";
  // inside a session: an empty paste (an image-only clipboard) or Alt+V pastes the clipboard image
  const livePasteImage = () => { if (pasting) return; pasting = pasteImage().finally(() => { pasting = null; const rest = held.splice(0).join(""); if (rest) sendLive(rest); }); };
  process.stdin.on("data", (buf) => {
    noteActive();
    let d = pasteBuf + decoder.write(buf);
    // the terminal's answer to the mode-2026 probe (never a key)
    const sr = syncReply(d);
    if (sr.supported !== null) { syncOutput = sr.supported; d = sr.rest; if (!d) return; }
    pasteBuf = "";
    // a paste split across chunks: hold it until its end marker arrives
    const ps = d.lastIndexOf(PS);
    if (ps >= 0 && d.indexOf(PE, ps) < 0) { pasteBuf = d.slice(ps); d = d.slice(0, ps); if (!d) return; }
    if (screen === "live" && !overlay) {
      // tmux forwards real pastes; only the empty one and Alt+V are ours
      if (d.includes(PS + PE) || d === "\x1bv") { d = d.split(PS + PE).join(""); if (d === "\x1bv") d = ""; livePasteImage(); }
    } else if (wsTyping()) {
      // a Workspace pane: pastes go to its session as they are (an empty one has nothing to paste)
      d = d.split(PS + PE).join("");
    } else {
      d = d.replace(/\x1b\[200~([\s\S]*?)\x1b\[201~/g, (_, t) => { hubPaste(t); return ""; });
      if (d === "\x1bv" || (d === "\x16" && screen === "hub" && !overlay && PANELS[focus] === "control")) { d = ""; pasteForCommander(); }
    }
    d = d.replace(MOUSE, (_, b, x, y, m) => { onMouse(Number(b), Number(x), Number(y), m === "m"); return ""; });
    if (!d) return;
    cmdSel = null; // a key clears the commander selection
    approveArm.disarm(); // and an armed Approve
    routeInput(d);
  });
  // each key goes where the UI is at that moment: a dialog, the hub, a Workspace pane, or the live session
  function routeInput(d) {
    const P = prefixByte();
    while (d) {
      if (prefix && !overlay) {
        prefix = false;
        const [k] = keysOf(d);
        d = d.slice(k.length);
        if (screen === "live") liveAction(k); else if (onWorkspace()) wsAction(k);
        continue;
      }
      if (overlay || (screen === "hub" && !wsPaneFocus())) {
        const [k] = keysOf(d);
        d = d.slice(k.length);
        if (overlay) overlayKey(k); else hubKey(k);
        continue;
      }
      if (screen === "hub") {
        // a Workspace pane has the focus: everything goes to its session, up to the prefix key (a map pane,
        // or a session that has ended, takes keys one by one)
        if (!wsTyping() && wsWaitingView()) { wsHeld = { at: wsHeld?.at ?? Date.now(), d: (wsHeld?.d || "") + d }; break; }
        if (!wsTyping()) {
          const [k] = keysOf(d);
          d = d.slice(k.length);
          if (k === P) prefix = true; else if (wsFocusedPane()?.kind === "map") wsMapKey(k); else if (k === ESC) wsSide = true;
          continue;
        }
        const i = d.indexOf(P);
        if (i < 0) { wsSend(d); break; }
        if (i) wsSend(d.slice(0, i));
        prefix = true; d = d.slice(i + 1);
        continue;
      }
      // live: everything goes to the session, up to the prefix key
      const i = d.indexOf(P);
      if (i < 0) { sendLive(d); break; }
      if (i) sendLive(d.slice(0, i));
      prefix = true; d = d.slice(i + 1);
    }
    schedule();
  }

  // ---------- an open window notices when AXA itself was updated ----------
  const self = fileURLToPath(import.meta.url), selfAt = (() => { try { return statSync(self).mtimeMs; } catch { return 0; } })();
  setInterval(() => { try { if (statSync(self).mtimeMs !== selfAt && !toast) flash(`AXA was updated: quit (q) and run axa again for the new version`, 10000); } catch {} }, 30000);

  // ---------- start and stop ----------
  // mouse: clicks and wheel (1000), drags (1002), SGR form (1006)
  // (and asks once whether the terminal does synchronized output, mode 2026: its answer arrives as input)
  const enter = () => { out.write(`${ESC}[?1049h${ESC}[?2004h${ESC}[?1000h${ESC}[?1002h${ESC}[?1006h${ESC}[?25l${ESC}[?7l${ESC}[2J${SYNC_PROBE}`); process.stdin.setRawMode(true); process.stdin.resume(); };
  const leave = () => { out.write(`${ESC}[?2004l${ESC}[?1002l${ESC}[?1000l${ESC}[?1006l${ESC}[0m${ESC}[?7h${ESC}[?25h${ESC}[?1049l`); try { process.stdin.setRawMode(false); } catch {} };
  function quit() {
    quitting = true;
    live?.close();
    wsCloseViews();
    leave();
    const n = data.sessions.filter((s) => s.alive).length;
    console.log(n ? `AXA: ${n} session${n > 1 ? "s keep" : " keeps"} running. \`axa\` brings you back.` : "AXA: bye. `axa` brings you back.");
    process.exit(0);
  }
  process.on("SIGTERM", quit); process.on("SIGHUP", quit);
  process.on("uncaughtException", (e) => { quitting = true; try { live?.close(); } catch {} leave(); console.error(e); process.exit(1); });
  out.on("resize", () => { prevRows = []; out.write(`${ESC}[2J`); schedule(); });

  await pollHub();
  if (err) throw new Error(`The AXA daemon isn't answering: ${err}`);
  if (!data.tmux) throw new Error("AXA needs tmux to run sessions: install it (sudo apt install tmux, or brew install tmux) and run axa again.");
  // saved layouts: sessions that have gone since leave them
  { const before = ws; ws = pruneTabs(ws, new Set(data.sessions.filter((s) => s.alive).map((s) => s.id))); if (ws !== before) saveWs(); }
  // start where you're needed: the panel with something waiting, else sessions if any, else chats
  if (!data.sessions.length && data.chats.length) focus = 1;
  enter();
  draw();
  setInterval(pollSessions, 1000);
  pollNotes();
  setInterval(pollNotes, 3000);
  pollUsage();
  setInterval(pollUsage, 30_000);
  // the commander's conversation: refreshed while Control is open, and right after it finishes a turn
  let cmdLast = "";
  const pollCommander = async () => {
    const c = commander();
    if (!c?.chat) { if (!c) cmdMsgs = []; return; }
    const key = `${c.chat}:${c.status}:${c.last_event_at}`;
    if (key === cmdLast && cmdChat === c.chat) return;
    try {
      const m = await call(`/api/chats/${c.chat}/messages?limit=40`);
      const grew = m.length !== cmdMsgs.length || m.at(-1)?.text !== cmdMsgs.at(-1)?.text;
      cmdMsgs = m; cmdChat = c.chat; cmdLast = key;
      if (grew) { cmdScroll = 0; cmdSel = null; } // a new message: back to the newest
      schedule();
    } catch {}
  };
  setInterval(() => { if (screen === "hub" && PANELS[focus] === "control") pollCommander(); }, 1500);
  const pollActivity = () => call("/api/activity?minutes=60&limit=80").then((a) => { act = a; feedEvents(alive, a?.events, Date.now()); feedSpeech(voice, a?.events, Date.now()); schedule(); }, () => {});
  pollActivity();
  setInterval(() => { if (screen === "hub" && (PANELS[focus] === "control" || wsHasMap())) pollActivity(); }, 2000);
  // Control's one animation clock: 20 fps while something on the lanes travels, 10 while only the ambient motion
  // runs (ctl.next, from the last draw), else when the next thing is due (a flicker, a queued packet), at most a
  // second (the strips' newest bucket, the times); unchanged cells aren't rewritten, so an idle screen doesn't
  // change at all. The frame is drawn on the tick itself (not queued behind another timer), and the next tick is
  // timed from when this one started, so frames keep an even beat; positions come from the clock, so a late
  // frame shows things further along instead of stuttering.
  const ctlTick = () => {
    const t0 = Date.now();
    const map = !overlay && wsHasMap(), on = (screen === "hub" && !overlay && PANELS[focus] === "control") || map;
    if (on) { if (timer) { clearTimeout(timer); timer = null; } draw(); }
    const want = !on ? 400 : motionNow() === "off" ? 1000 : Math.min(1000, Math.max(FRAME_MS, (map ? wsMapCtx.next : ctl.next) ?? 1000));
    setTimeout(ctlTick, Math.max(5, want - (Date.now() - t0)));
  };
  ctlTick();
  setInterval(() => { if (screen === "hub" && !overlay) pollHub(); }, 5000);
  setInterval(schedule, 15000); // the clock
  // spinners turn while something works (on Control, and on a Workspace with the map, its own clock does it)
  setInterval(() => { if (!(screen === "hub" && !overlay && (PANELS[focus] === "control" || wsHasMap())) && (data.sessions.some((s) => s.status === "working" || s.status === "starting") || data.sessions.some((s) => (s.helpers || []).some((h) => h.status === "running")))) schedule(); }, 120);
  // a selected session's preview follows its screen
  setInterval(() => { if (screen === "hub" && !overlay && PANELS[focus] === "sessions") schedule(); }, 500);
}
