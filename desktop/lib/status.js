// Session status, as the AXA hub reports it (GET /api/terms), turned into what the desktop app shows:
// counts for the tray, a one-line tooltip, and which changes deserve a native notification.
// Pure: no Electron, no network (tested in test/status.test.js).
"use strict";

/** @typedef {{ id: string, name?: string, status?: string, alive?: boolean, mode?: string, doing?: string, error?: string, last_report?: string, cwd?: string }} Session */
/** @typedef {{ needs: number, working: number, idle: number, failed: number, total: number }} Counts */
/** @typedef {{ kind: "needs" | "finished" | "failed", id: string, title: string, body: string }} Alert */

// The hub's statuses (src/core/sessions.mjs deriveStatus + src/core/events.mjs), grouped for people
const NEEDS = new Set(["waiting", "needs_trust"]);
const WORKING = new Set(["working", "starting", "stuck"]);
const FAILED = new Set(["failed", "limited"]);
const FINISHED = new Set(["done", "ready"]);

/** @param {string | undefined} status */
function group(status) {
  if (!status) return "idle";
  if (NEEDS.has(status)) return "needs";
  if (WORKING.has(status)) return "working";
  if (FAILED.has(status)) return "failed";
  if (status === "exited") return "exited";
  return "idle";
}

/** Counts of the live sessions by group (exited ones are left out). @param {Session[]} sessions @returns {Counts} */
function countSessions(sessions) {
  const c = { needs: 0, working: 0, idle: 0, failed: 0, total: 0 };
  for (const s of sessions || []) {
    if (s.alive === false) continue;
    const g = group(s.status);
    if (g === "exited") continue;
    c[/** @type {"needs" | "working" | "idle" | "failed"} */ (g)]++;
    c.total++;
  }
  return c;
}

/** The tray tooltip. @param {Counts | null} c @param {"online" | "offline" | "locked"} state */
function tooltip(c, state = "online") {
  if (state === "offline") return "AXA: the AXA daemon isn't running";
  if (state === "locked") return "AXA: can't unlock the console (token not found)";
  if (!c || !c.total) return "AXA: no sessions";
  const parts = [];
  if (c.needs) parts.push(`${c.needs} need${c.needs === 1 ? "s" : ""} you`);
  if (c.working) parts.push(`${c.working} working`);
  if (c.failed) parts.push(`${c.failed} failed`);
  if (c.idle) parts.push(`${c.idle} idle`);
  return `AXA: ${parts.join(" · ")}`;
}

/** Which tray icon variant to show. @param {Counts | null} c @param {"online" | "offline" | "locked"} state */
function trayState(c, state = "online") {
  if (state !== "online") return "offline";
  if (!c) return "idle";
  if (c.needs) return "needs";
  if (c.failed) return "failed";
  if (c.working) return "working";
  return "idle";
}

const clip = (/** @type {unknown} */ s, n = 120) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};
const label = (/** @type {Session} */ s) => clip(s.name || s.id, 40);

/**
 * What changed between two polls that deserves a notification. The first poll (prev = null) only sets
 * the baseline: opening the app doesn't replay old state as alerts.
 * @param {Map<string, string> | null} prev id -> status at the last poll
 * @param {Session[]} sessions
 * @returns {{ alerts: Alert[], next: Map<string, string> }}
 */
function diffAlerts(prev, sessions) {
  /** @type {Map<string, string>} */
  const next = new Map();
  /** @type {Alert[]} */
  const alerts = [];
  for (const s of sessions || []) {
    const now = s.alive === false ? "exited" : s.status || "";
    next.set(s.id, now);
    if (!prev) continue;
    const was = prev.get(s.id);
    if (was === now) continue;
    if (NEEDS.has(now) && !NEEDS.has(was || "")) {
      alerts.push({ kind: "needs", id: s.id, title: `${label(s)} needs you`, body: clip(s.doing || (now === "needs_trust" ? "Waiting on the folder-trust prompt" : "Waiting for your approval")) });
    } else if (FAILED.has(now) && !FAILED.has(was || "")) {
      alerts.push({ kind: "failed", id: s.id, title: `${label(s)} failed`, body: clip(s.error || s.doing || (now === "limited" ? "Hit a usage limit" : "The session stopped with an error")) });
    } else if (FINISHED.has(now) && was && WORKING.has(was)) {
      alerts.push({ kind: "finished", id: s.id, title: `${label(s)} finished`, body: clip(s.last_report || "Done; ready for its next task") });
    }
  }
  return { alerts, next };
}

module.exports = { group, countSessions, tooltip, trayState, diffAlerts, clip };
