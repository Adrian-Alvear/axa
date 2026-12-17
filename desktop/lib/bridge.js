// The app page's only way to the hub. The page never holds the console token: it asks the main process,
// which checks the request against a short allowlist and calls the hub with the token as a cookie.
//
// Writes the user makes (sending a message, answering a prompt, starting a session) carry the header the hub
// accepts from the user's own clients (x-axa-client, src/core/server.mjs fromUser). Today the hub knows only
// "tui"; DESIGN.md proposes a "desktop" value. Nothing here is reachable by the sessions themselves.
"use strict";

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const CHAT = /^[0-9a-f-]{8,64}$/;
const CLIENT = { "x-axa-client": "tui" };

/** @typedef {{ ok: boolean, status: number, data?: any, error?: string }} Reply */

// GET paths the page may read (all read-only on the hub)
const READS = [
  /^\/api\/terms$/,
  /^\/api\/projects$/,
  /^\/api\/usage$/,
  /^\/api\/notifications(\?since=\d{1,15})?$/,
  /^\/api\/terms\/[A-Za-z0-9_-]{1,64}\/screen(\?lines=\d{1,3})?$/,
  /^\/api\/terms\/[A-Za-z0-9_-]{1,64}\/diff$/,
  /^\/api\/terms\/[A-Za-z0-9_-]{1,64}\/transcript(\?limit=\d{1,3}(&before=\d{1,15})?)?$/, // proposed (DESIGN.md); 404 on today's hub
  /^\/api\/chats\/[0-9a-f-]{8,64}\/messages(\?limit=\d{1,2})?$/,
  // proposed (DESIGN.md, "Right panel" and "Needs you"); 404 on today's hub, and the app then falls back
  /^\/api\/approvals$/,
  /^\/api\/chains$/, // handoffs between sessions (the team overview)
  /^\/api\/terms\/[A-Za-z0-9_-]{1,64}\/(overview|images|artifacts|previews)$/,
];
const readable = (/** @type {unknown} */ p) => typeof p === "string" && p.length < 200 && READS.some((r) => r.test(p));

// files the panel may show (images, artifacts): by extension, with the type they are served as
const FILE_TYPES = /** @type {Record<string, string>} */ ({
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
  html: "text/html", htm: "text/html", md: "text/markdown", txt: "text/plain", log: "text/plain", csv: "text/plain", json: "application/json", pdf: "application/pdf",
});
const MAX_FILE = 25 * 1024 * 1024;
/** The type a listed file is shown as, or "" if the app doesn't show that kind of file. @param {unknown} p */
const fileType = (p) => {
  if (typeof p !== "string" || p.length > 1024 || /[\0\r\n]/.test(p) || !/^(\/|[A-Za-z]:[\\/])/.test(p) || /(^|[\\/])\.\.([\\/]|$)/.test(p)) return "";
  return FILE_TYPES[(/\.([A-Za-z0-9]{1,5})$/.exec(p) || [])[1]?.toLowerCase() || ""] || "";
};

/**
 * @param {{ hub: () => string, token: () => string, fetch?: typeof fetch }} o
 */
function createBridge({ hub, token, fetch: doFetch = fetch }) {
  /** @param {string} method @param {string} p @param {any} [body] @returns {Promise<Reply>} */
  async function call(method, p, body) {
    let res;
    try {
      res = await doFetch(hub() + p, {
        method,
        headers: { cookie: `axa_token=${token()}`, accept: "application/json", ...(body ? { "content-type": "application/json", ...CLIENT } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(method === "GET" ? 8000 : 70000),
      });
    } catch {
      return { ok: false, status: 0, error: "AXA isn't reachable" };
    }
    let data = null;
    try { data = await res.json(); } catch { /* empty */ }
    return res.ok ? { ok: true, status: res.status, data } : { ok: false, status: res.status, error: (data && typeof data.error === "string" && data.error) || `AXA said ${res.status}` };
  }
  /**
   * The bytes of one of a session's listed images or artifacts (proposed GET /api/terms/:id/file?path=).
   * @param {unknown} id @param {unknown} p @returns {Promise<{ ok: boolean, status: number, type?: string, bytes?: Buffer, error?: string }>}
   */
  async function file(id, p) {
    const type = fileType(p);
    if (typeof id !== "string" || !ID.test(id) || !type) return { ok: false, status: 400, error: "not allowed" };
    let res;
    try {
      res = await doFetch(`${hub()}/api/terms/${id}/file?path=${encodeURIComponent(/** @type {string} */ (p))}`, { headers: { cookie: `axa_token=${token()}` }, signal: AbortSignal.timeout(20000) });
    } catch { return { ok: false, status: 0, error: "AXA isn't reachable" }; }
    if (!res.ok) return { ok: false, status: res.status, error: `AXA said ${res.status}` };
    if (Number(res.headers.get("content-length") || 0) > MAX_FILE) return { ok: false, status: 413, error: "too big to preview" };
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > MAX_FILE) return { ok: false, status: 413, error: "too big to preview" };
    return { ok: true, status: 200, type, bytes };
  }
  return {
    file,
    /** @param {unknown} p */
    get: (p) => (readable(p) ? call("GET", /** @type {string} */ (p)) : Promise.resolve(/** @type {Reply} */ ({ ok: false, status: 400, error: "not allowed" }))),
    /** @param {unknown} id @param {unknown} text */
    send: (id, text) => {
      if (typeof id !== "string" || !ID.test(id) || typeof text !== "string" || !text.trim() || text.length > 100_000) return Promise.resolve(/** @type {Reply} */ ({ ok: false, status: 400, error: "bad message" }));
      return call("POST", `/api/terms/${id}/input`, { text, enter: true });
    },
    /** @param {unknown} id @param {unknown} n @param {unknown} label */
    answer: (id, n, label) => {
      if (typeof id !== "string" || !ID.test(id) || !Number.isInteger(n) || /** @type {number} */ (n) < 1 || /** @type {number} */ (n) > 20 || typeof label !== "string" || label.length > 500) return Promise.resolve(/** @type {Reply} */ ({ ok: false, status: 400, error: "bad answer" }));
      return call("POST", `/api/terms/${id}/answer`, { n, label });
    },
    /** Start the commander, or a Claude session in a project. @param {unknown} o */
    start: (o) => {
      const x = /** @type {{ mode?: unknown, project?: unknown }} */ (o || {});
      if (x.mode === "axa") return call("POST", "/api/terms", { mode: "axa", cwd: "~" });
      if (x.mode === "claude" && typeof x.project === "string" && x.project.length < 200) return call("POST", "/api/terms", { mode: "claude", project: x.project });
      return Promise.resolve(/** @type {Reply} */ ({ ok: false, status: 400, error: "bad start" }));
    },
  };
}

/**
 * Follow the hub's /events stream (server-sent events: one "history" event, then one JSON line per event).
 * Reconnects after a drop. Returns a stop function.
 * @param {{ hub: () => string, token: () => string, onEvent: (e: any) => void, onHistory: (list: any[]) => void, fetch?: typeof fetch }} o
 */
function followEvents({ hub, token, onEvent, onHistory, fetch: doFetch = fetch }) {
  let stopped = false, ctrl = new AbortController();
  (async function loop() {
    while (!stopped) {
      ctrl = new AbortController();
      try {
        const res = await doFetch(hub() + "/events", { headers: { cookie: `axa_token=${token()}`, accept: "text/event-stream" }, signal: ctrl.signal });
        if (!res.ok || !res.body) throw new Error("no stream");
        const reader = res.body.getReader(), dec = new TextDecoder();
        let buf = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let cut;
          while ((cut = buf.indexOf("\n\n")) >= 0) {
            const block = buf.slice(0, cut); buf = buf.slice(cut + 2);
            const type = /^event: (.*)$/m.exec(block)?.[1] || "message";
            const data = block.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).join("\n");
            if (!data) continue;
            try { const v = JSON.parse(data); if (type === "history") onHistory(Array.isArray(v) ? v : []); else onEvent(type === "message" ? v : { ...v, stream: type }); } catch { /* skip */ }
          }
        }
      } catch { /* reconnect below */ }
      if (!stopped) await new Promise((r) => setTimeout(r, 3000));
    }
  })();
  return () => { stopped = true; ctrl.abort(); };
}

module.exports = { createBridge, followEvents, readable, fileType, ID, CHAT };
