// What the app shows, worked out from what the hub returns: status dots and words, relative times, which
// project a session belongs to, the Recents list, and a conversation (messages, thinking, tool steps) built
// from either the proposed transcript endpoint or today's messages + hook events. Pure; shared by the app
// page (window.AXAView) and Node (tests).
"use strict";
(function (root) {
  /** @typedef {{ id: string, name?: string, mode?: string, status?: string, alive?: boolean, cwd?: string, created?: number, last_event_at?: number, doing?: string, worktree?: { repo?: string }, chat?: string | null, idle_seconds?: number, last_report?: string, usage?: { tokens?: number, cost?: number, days?: Record<string, { input?: number, output?: number }> } | null }} Session */
  /** @typedef {{ kind: "user" | "assistant" | "system", text: string, at?: number } | { kind: "thinking", text: string, at?: number } | { kind: "tools", steps: { tool: string, summary: string, result?: string, at?: number }[], at?: number }} Item */

  const STATUS = {
    working: ["working", "Working"], starting: ["working", "Starting"], stuck: ["working", "Stuck?"],
    waiting: ["needs", "Needs you"], needs_trust: ["needs", "Needs you"],
    done: ["done", "Done"], ready: ["done", "Ready"],
    failed: ["failed", "Failed"], limited: ["failed", "Usage limit"],
    exited: ["exited", "Ended"],
  };
  /** @param {Session} s @returns {{ key: string, label: string }} */
  function statusInfo(s) {
    if (s && s.alive === false) return { key: "exited", label: "Ended" };
    const v = /** @type {Record<string, string[]>} */ (STATUS)[(s && s.status) || ""];
    return v ? { key: v[0], label: v[1] } : { key: "done", label: "Ready" };
  }

  /** "now", "4m", "2h", "3d", or a date @param {number | undefined} at @param {number} [now] */
  function relTime(at, now = Date.now()) {
    if (!at) return "";
    const s = Math.max(0, Math.round((now - at) / 1000));
    if (s < 45) return "now";
    if (s < 3600) return `${Math.round(s / 60)}m`;
    if (s < 86400) return `${Math.round(s / 3600)}h`;
    if (s < 7 * 86400) return `${Math.round(s / 86400)}d`;
    return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }

  const base = (/** @type {string} */ p) => String(p || "").replace(/\/+$/, "").split("/").pop() || p;
  /** The project a session works in: a known project's name, else its folder's name. @param {Session} s @param {{ name: string, path: string }[]} projects */
  function projectOf(s, projects = []) {
    const dir = (s.worktree && s.worktree.repo) || s.cwd || "";
    const p = projects.find((x) => x.path === dir) || projects.find((x) => dir.startsWith(x.path + "/"));
    return p ? p.name : s.mode === "axa" ? "" : base(dir);
  }

  /** Recents: every session but the commander, newest activity first; needs-you ones aren't buried. @param {Session[]} sessions @param {{ q?: string, project?: string | null, projects?: { name: string, path: string }[] }} [o] */
  function recents(sessions, { q = "", project = null, projects = [] } = {}) {
    const needle = q.trim().toLowerCase();
    return (sessions || [])
      .filter((s) => s.mode !== "axa")
      .filter((s) => !project || projectOf(s, projects) === project)
      .filter((s) => !needle || `${s.name} ${projectOf(s, projects)} ${s.doing || ""}`.toLowerCase().includes(needle))
      .sort((a, b) => (statusInfo(b).key === "needs" ? 1 : 0) - (statusInfo(a).key === "needs" ? 1 : 0) || (b.last_event_at || b.created || 0) - (a.last_event_at || a.created || 0));
  }

  /** The commander: the live AXA session, if any. @param {Session[]} sessions */
  const commander = (sessions) => (sessions || []).find((s) => s.mode === "axa" && s.alive !== false) || null;

  /** Consecutive tool steps become one collapsible row. @param {Item[]} items */
  function groupTools(items) {
    /** @type {Item[]} */
    const out = [];
    for (const it of items) {
      const last = out[out.length - 1];
      if (it.kind === "tools" && last && last.kind === "tools") last.steps.push(...it.steps);
      else out.push(it.kind === "tools" ? { ...it, steps: [...it.steps] } : it);
    }
    return out;
  }

  /**
   * From the proposed GET /api/terms/:id/transcript: [{ type: "user"|"assistant"|"thinking"|"tool"|"system", text, tool, summary, result, at }]
   * @param {any[]} raw @returns {Item[]}
   */
  function fromTranscript(raw) {
    /** @type {Item[]} */
    const items = [];
    for (const r of raw || []) {
      if (!r || typeof r !== "object") continue;
      if (r.type === "tool") items.push({ kind: "tools", steps: [{ tool: String(r.tool || "tool"), summary: String(r.summary || ""), result: r.result ? String(r.result) : undefined, at: r.at }], at: r.at });
      else if (r.type === "thinking") items.push({ kind: "thinking", text: String(r.text || ""), at: r.at });
      else if (["user", "assistant", "system"].includes(r.type) && String(r.text || "").trim()) items.push({ kind: r.type, text: String(r.text), at: r.at });
    }
    return groupTools(items);
  }

  /**
   * From what the hub has today: GET /api/chats/:chat/messages ({ role: "you"|"claude"|"system", text, at })
   * and this session's hook events from /events ({ ts, event: "PreToolUse", terminal, tool, summary }).
   * @param {{ role: string, text: string, at?: number }[]} messages @param {any[]} events @param {string} id
   */
  function fromMessagesAndEvents(messages, events, id) {
    /** @type {Item[]} */
    const items = [];
    for (const m of messages || []) {
      const kind = m.role === "you" ? "user" : m.role === "system" ? "system" : "assistant";
      items.push({ kind, text: String(m.text || ""), at: m.at });
    }
    for (const e of events || []) {
      if (!e || e.terminal !== id || e.event !== "PreToolUse" || !e.tool) continue;
      items.push({ kind: "tools", steps: [{ tool: String(e.tool), summary: String(e.summary || e.skill || ""), at: e.ts }], at: e.ts });
    }
    // by time; a message with no time keeps its place after the timed ones before it
    let last = 0;
    const keyed = items.map((it, k) => { if (it.at) last = it.at; return { it, t: it.at || last, k }; });
    keyed.sort((a, b) => a.t - b.t || a.k - b.k);
    return groupTools(keyed.map((x) => x.it));
  }

  /** One line for a collapsed group of steps: "Read 3 files · Ran 2 commands" @param {{ tool: string }[]} steps */
  function stepsSummary(steps) {
    /** @type {Record<string, number>} */
    const n = {};
    for (const s of steps) n[s.tool] = (n[s.tool] || 0) + 1;
    const words = /** @type {Record<string, [string, string]>} */ ({ Read: ["Read", "file"], Edit: ["Edited", "file"], Write: ["Wrote", "file"], Bash: ["Ran", "command"], Grep: ["Searched", "time"], Glob: ["Listed", "pattern"], WebSearch: ["Searched the web", "time"], WebFetch: ["Read", "web page"], Agent: ["Started", "agent"], Task: ["Started", "agent"] });
    return Object.entries(n).map(([tool, c]) => {
      const w = words[tool];
      return w ? `${w[0]} ${c} ${w[1]}${c === 1 ? "" : "s"}`.replace(/ 1 time$/, "").replace(/ (\d+) times$/, " $1 times") : `${tool}${c > 1 ? ` ×${c}` : ""}`;
    }).join(" · ");
  }

  /**
   * Every message seen so far for a chat: today's hub only ever sends the latest 50, so the app keeps the older
   * ones it has seen. The same message (time, role, text) counts once; the result is in time order.
   * @param {any[] | null | undefined} kept @param {any[] | null | undefined} fresh @param {number} [max]
   */
  function mergeMessages(kept, fresh, max = 2000) {
    const key = (/** @type {any} */ m) => `${m.at || ""}|${m.role || ""}|${String(m.text || "").slice(0, 300)}`;
    const seen = new Set(), out = [];
    for (const m of [...(kept || []), ...(fresh || [])]) {
      if (!m || typeof m !== "object") continue;
      const k = key(m);
      if (seen.has(k)) continue;
      seen.add(k); out.push(m);
    }
    const timed = out.map((m, k) => ({ m, k }));
    timed.sort((a, b) => (a.m.at || 0) - (b.m.at || 0) || a.k - b.k);
    return timed.map((x) => x.m).slice(-max);
  }

  // ---------- models, the status line, usage limits ----------
  /** The models a session's CLI accepts (`/model <id>`), and whether it takes an effort level (`/effort <level>`). */
  const MODELS = [
    { id: "claude-opus-5-5", family: "Opus", name: "Opus 5.5", effort: true },
    { id: "claude-sonnet-5-5", family: "Sonnet", name: "Sonnet 5.5", effort: true },
    { id: "claude-haiku-5-5", family: "Haiku", name: "Haiku 5.5", effort: false },
    { id: "claude-fable-5-2", family: "Fable", name: "Fable 5.2", effort: true },
  ];
  const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
  /** "claude-opus-5-5" or "Opus 5.5" -> its entry (or a readable name for one the app doesn't know). @param {unknown} m */
  function modelInfo(m) {
    const v = String(m || "").trim();
    if (!v) return null;
    const known = MODELS.find((x) => x.id === v || x.name.toLowerCase() === v.toLowerCase());
    if (known) return known;
    const f = /(opus|sonnet|haiku|fable)[- ]?(\d+)(?:[-.](\d+))?/i.exec(v);
    if (!f) return { id: v, family: "", name: v, effort: false };
    const family = f[1][0].toUpperCase() + f[1].slice(1).toLowerCase(), name = `${family} ${f[2]}${f[3] ? `.${f[3]}` : ""}`;
    return MODELS.find((x) => x.name === name) || { id: v, family, name, effort: family !== "Haiku" };
  }
  /** "125k" / "1.0M" -> tokens @param {string} n @param {string} unit */
  const tokens = (n, unit) => Math.round(Number(n) * (unit === "M" ? 1e6 : unit === "k" ? 1e3 : 1));

  /**
   * What a session's status line says (the CLI's last line, e.g.
   * "◆ Opus 5.5 medium · ctx ▰▰▱▱▱▱▱▱ 31% 125k/1.0M · 5h 22% used · week 71% used · resets 11:00 PM").
   * The live hub has no model or context fields yet, so the app reads them here.
   * @param {unknown} screen
   * @returns {{ model: any, effort: string, context: { pct: number, used: number, max: number } | null, five: number | null, week: number | null, resets: string } | null}
   */
  function parseStatusLine(screen) {
    const lines = String(screen || "").split("\n").reverse();
    const line = lines.find((l) => /\b(Opus|Sonnet|Haiku|Fable)\s+\d/.test(l) && (/◆|·\s*ctx\b|\d+%/.test(l)));
    if (!line) return null;
    const m = /\b(Opus|Sonnet|Haiku|Fable)\s+(\d+(?:\.\d+)?)(?:\s+(low|medium|high|xhigh|max)\b)?/.exec(line);
    const c = /ctx\b[^\d]*(\d{1,3})%(?:\s+([\d.]+)([kM]?)\/([\d.]+)([kM]?))?/.exec(line);
    const five = /\b5h\s+(\d{1,3})%/.exec(line), week = /\b(?:week|wk)\s+(\d{1,3})%/.exec(line), resets = /\bresets\s+([^·…|]+)/.exec(line);
    return {
      model: m ? modelInfo(`${m[1]} ${m[2]}`) : null,
      effort: m && m[3] ? m[3] : "",
      context: c ? { pct: Number(c[1]), used: c[2] ? tokens(c[2], c[3]) : 0, max: c[4] ? tokens(c[4], c[5]) : 0 } : null,
      five: five ? Number(five[1]) : null,
      week: week ? Number(week[1]) : null,
      resets: resets ? resets[1].trim() : "",
    };
  }

  /**
   * The account's usage limits, from whatever the hub gives: the live hub's
   * limits: { five_hour: { pct, resets_at }, seven_day: { pct, resets_at }, age_ms }, the proposed
   * limits: [{ label, used: 0..1, resets }], or "5h 23% · wk 71%" (limits_text); else a session's status line.
   * Nothing known: [] (the bars hide).
   * @param {any} usage @param {ReturnType<typeof parseStatusLine>} [line]
   * @returns {{ key: "five" | "week", label: string, used: number, resets: number | string | null }[]}
   */
  function limitsOf(usage, line = null) {
    /** @type {{ key: "five" | "week", label: string, used: number, resets: number | string | null }[]} */
    const out = [];
    const pct = (/** @type {any} */ x) => (Number.isFinite(Number(x)) ? Math.min(1, Math.max(0, Number(x) / 100)) : null);
    const L = usage && usage.limits;
    if (Array.isArray(L)) {
      L.slice(0, 2).forEach((x, k) => { if (x && Number.isFinite(Number(x.used))) out.push({ key: k ? "week" : "five", label: String(x.label || (k ? "This week" : "This 5-hour window")), used: Math.min(1, Math.max(0, Number(x.used))), resets: x.resets || null }); });
    } else if (L && typeof L === "object" && !(L.age_ms > 6 * 3600_000)) {
      const f = L.five_hour && pct(L.five_hour.pct), w = L.seven_day && pct(L.seven_day.pct);
      if (f !== null && f !== undefined) out.push({ key: "five", label: "This 5-hour window", used: f, resets: L.five_hour.resets_at || null });
      if (w !== null && w !== undefined) out.push({ key: "week", label: "This week", used: w, resets: L.seven_day.resets_at || null });
    }
    if (!out.length && usage && typeof usage.limits_text === "string") {
      const f = /\b5h\s+(\d{1,3})%/.exec(usage.limits_text), w = /\b(?:wk|week)\s+(\d{1,3})%/.exec(usage.limits_text);
      if (f) out.push({ key: "five", label: "This 5-hour window", used: /** @type {number} */ (pct(f[1])), resets: null });
      if (w) out.push({ key: "week", label: "This week", used: /** @type {number} */ (pct(w[1])), resets: null });
    }
    if (!out.length && line) {
      if (line.five !== null) out.push({ key: "five", label: "This 5-hour window", used: /** @type {number} */ (pct(line.five)), resets: line.resets || null });
      if (line.week !== null) out.push({ key: "week", label: "This week", used: /** @type {number} */ (pct(line.week)), resets: line.five === null ? line.resets || null : null });
    }
    return out;
  }

  // ---------- the team overview ----------
  /** "42s", "4m", "1h 5m" @param {number} ms */
  function dur(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s}s`;
    if (s < 3600) return `${Math.round(s / 60)}m`;
    const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
    return m ? `${h}h ${m}m` : `${h}h`;
  }
  /** A session's place in the team overview: needs, working, failed, done, idle or exited. @param {Session} s @param {number} [now] */
  function teamKey(s, now = Date.now()) {
    const k = statusInfo(s).key;
    if (k !== "done") return k;
    // finished a while ago, or never given anything: idle
    return s.status === "ready" || (Number(s.idle_seconds) || 0) > 2 * 3600 || (!s.last_report && !s.last_event_at) || now - (Number(s.last_event_at) || 0) > 2 * 3600_000 ? "idle" : "done";
  }
  const TEAM_GROUPS = /** @type {const} */ ([["needs", "Needs you"], ["working", "Working"], ["failed", "Failed"], ["done", "Done"], ["idle", "Idle"], ["exited", "Ended"]]);
  /**
   * Sessions grouped for the team overview, in that order (empty groups left out), and the counts line.
   * @param {Session[]} sessions @param {{ project?: string | null, projects?: { name: string, path: string }[], now?: number }} [o]
   */
  function teamGroups(sessions, { project = null, projects = [], now = Date.now() } = {}) {
    const list = (sessions || []).filter((s) => s && (!project || projectOf(s, projects) === project));
    const groups = TEAM_GROUPS.map(([key, label]) => ({ key, label, sessions: list.filter((s) => teamKey(s, now) === key).sort((a, b) => (Number(b.last_event_at) || b.created || 0) - (Number(a.last_event_at) || a.created || 0)) })).filter((g) => g.sessions.length);
    const n = (/** @type {string} */ k) => (groups.find((g) => g.key === k) || { sessions: [] }).sessions.length;
    const counts = [[n("working"), "working"], [n("needs"), "need you"], [n("failed"), "failed"], [n("done"), "done"], [n("idle"), "idle"]].filter(([c]) => c).map(([c, w]) => `${c} ${c === 1 && w === "need you" ? "needs you" : w}`).join(" · ");
    return { groups, counts };
  }
  /** Tokens a session used today (its usage per local day). @param {Session} s @param {Date} [d] */
  function tokensToday(s, d = new Date()) {
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const t = s && s.usage && s.usage.days && s.usage.days[day];
    return t ? (Number(t.input) || 0) + (Number(t.output) || 0) : 0;
  }

  // ---------- click-to-edit in a preview ----------
  /**
   * The message a picked element is sent as: the request, then a precise reference to the element.
   * @param {{ url: string, title?: string, selector: string, tag: string, text?: string, role?: string, rect: { x: number, y: number, width: number, height: number }, viewport?: { width: number, height: number }, image?: string }} p
   * @param {string} request @param {string} [imagePath] where the session can read the element's screenshot
   */
  function pickMessage(p, request, imagePath = "") {
    const r = p.rect || { x: 0, y: 0, width: 0, height: 0 }, n = (/** @type {number} */ v) => Math.round(Number(v) || 0);
    const text = String(p.text || "").replace(/\s+/g, " ").trim();
    return [
      String(request || "").trim() || "Change this element.",
      "",
      "The element I mean (picked in AXA's preview):",
      `- Page: ${p.url}${p.title ? ` ("${String(p.title).slice(0, 80)}")` : ""}`,
      `- CSS selector: ${p.selector}`,
      `- Element: <${p.tag}>${text ? ` "${text.slice(0, 120)}"` : ""}${p.role ? ` (role: ${p.role})` : ""}`,
      `- Box: ${n(r.width)}×${n(r.height)} px at x ${n(r.x)}, y ${n(r.y)}${p.viewport ? ` in a ${n(p.viewport.width)}×${n(p.viewport.height)} viewport` : ""}`,
      ...(imagePath ? [`- Screenshot of it: ${imagePath}`] : []),
    ].join("\n");
  }

  const api = { statusInfo, relTime, projectOf, recents, commander, fromTranscript, fromMessagesAndEvents, mergeMessages, groupTools, stepsSummary, MODELS, EFFORTS, modelInfo, parseStatusLine, limitsOf, dur, teamKey, teamGroups, tokensToday, pickMessage };
  if (typeof module === "object" && module.exports) module.exports = api;
  else /** @type {any} */ (root).AXAView = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
