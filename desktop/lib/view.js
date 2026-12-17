// What the app shows, worked out from what the hub returns: status dots and words, relative times, which
// project a session belongs to, the Recents list, and a conversation (messages, thinking, tool steps) built
// from either the proposed transcript endpoint or today's messages + hook events. Pure; shared by the app
// page (window.AXAView) and Node (tests).
"use strict";
(function (root) {
  /** @typedef {{ id: string, name?: string, mode?: string, status?: string, alive?: boolean, cwd?: string, created?: number, last_event_at?: number, doing?: string, worktree?: { repo?: string }, chat?: string | null }} Session */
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

  const api = { statusInfo, relTime, projectOf, recents, commander, fromTranscript, fromMessagesAndEvents, mergeMessages, groupTools, stepsSummary };
  if (typeof module === "object" && module.exports) module.exports = api;
  else /** @type {any} */ (root).AXAView = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
