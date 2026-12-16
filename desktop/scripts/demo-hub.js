#!/usr/bin/env node
// A stand-in AXA hub for tests, demos and screenshots. Same access rules as the real one (src/core/server.mjs):
// Host must be localhost:<port> or 127.0.0.1:<port>; the API wants the axa_token cookie; answering a prompt
// needs a user client (x-axa-client or a same-origin page). Fake sessions with transcripts, a pending approval,
// a commander that "streams" its replies, diff, screen and usage. It never touches the real daemon.
// It also serves the proposed GET /api/terms/:id/transcript (DESIGN.md); --legacy turns that off so the app's
// fallback (chat messages + hook events, what today's hub has) is exercised.
//
//   node scripts/demo-hub.js [--port=4798] [--token-file=<path>] [--legacy]
//   POST /__demo/status {"id":"t2","status":"waiting",...}   change a session
//   POST /__demo/pause {"ms":12000}                           act like the daemon is down for a while
"use strict";

const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

const H = os.homedir();
const P = (/** @type {string} */ n) => path.join(H, "projects", n);
const PROJECTS = [
  { name: "api-server", path: P("api-server") },
  { name: "web-app", path: P("web-app") },
  { name: "docs", path: P("docs") },
  { name: "billing", path: P("billing") },
  { name: "data-pipeline", path: P("data-pipeline") },
];

const PUBLISH_PROMPT = {
  question: "Bash command\n\n  npm publish --tag beta\n  Publish the beta build of @acme/web-app to npm\n\nDo you want to proceed?",
  options: [{ n: 1, label: "Yes" }, { n: 2, label: "Yes, and don't ask again for npm publish commands in web-app" }, { n: 3, label: "No, and tell Claude what to do differently (esc)" }],
  cursor: 0,
};

/** @param {number} now */
function demoState(now = Date.now()) {
  const m = (/** @type {number} */ min) => now - min * 60_000;
  /** @type {any[]} */
  const sessions = [
    { id: "t1", name: "AXA", mode: "axa", alive: true, status: "ready", cwd: H, created: m(240), last_event_at: m(3), started: true, chat: "c0000001-0000-4000-8000-000000000001" },
    { id: "t3", name: "web-app: release beta", mode: "claude", alive: true, status: "waiting", awaiting_permission: true, doing: "needs approval · Bash npm publish --tag beta", choices: PUBLISH_PROMPT, cwd: P("web-app"), created: m(50), last_event_at: m(1), started: true, wait_since: m(1) },
    { id: "t2", name: "api-server: rate limits", mode: "claude", alive: true, status: "working", doing: "Running the test suite", tool: "Bash", cwd: P("api-server"), created: m(35), last_event_at: m(0.2), started: true, turn_start: m(6) },
    { id: "t6", name: "data-pipeline: backfill", mode: "claude", alive: true, status: "working", doing: "Editing src/jobs/backfill.ts", cwd: P("data-pipeline"), created: m(90), last_event_at: m(2), started: true },
    { id: "t4", name: "docs: API reference", mode: "claude", alive: true, status: "done", last_report: "Regenerated the API reference and fixed 4 broken links.", cwd: P("docs"), created: m(180), last_event_at: m(38), started: true },
    { id: "t5", name: "billing: invoice migration", mode: "claude", alive: true, status: "failed", error: "Tests failed: 3 of 128 (invoice totals off by one cent)", cwd: P("billing"), created: m(300), last_event_at: m(95), started: true },
  ];
  /** @type {Record<string, any[]>} */
  const transcripts = {
    t1: [
      { type: "user", text: "What's everyone working on? Anything that needs me?", at: m(6) },
      { type: "thinking", text: "Check every session's status first, then look closer at anything waiting or failed.", at: m(6) },
      { type: "tool", tool: "list_sessions", summary: "6 sessions", at: m(6) },
      { type: "tool", tool: "read_screen", summary: "web-app: release beta", at: m(5.8) },
      { type: "tool", tool: "read_screen", summary: "billing: invoice migration", at: m(5.7) },
      { type: "assistant", text: "Here's where things stand:\n\n| Session | Status | Note |\n|---|---|---|\n| **web-app: release beta** | needs you | wants to run `npm publish --tag beta` |\n| api-server: rate limits | working | running the test suite |\n| data-pipeline: backfill | working | editing the backfill job |\n| docs: API reference | done | regenerated, 4 links fixed |\n| billing: invoice migration | failed | 3 tests off by one cent |\n\nTwo things need you:\n\n1. **Approve the beta publish** in *web-app* (it's a real publish to npm, so I left it to you).\n2. **Billing** looks like a rounding bug. Want me to start a fix session for it?", at: m(5.5) },
    ],
    t2: [
      { type: "user", text: "Add per-key rate limits to the public API: 100 req/min by default, configurable per plan. Keep the existing tests green.", at: m(35) },
      { type: "thinking", text: "Find where requests are authenticated; the limiter should sit right after the key is known.", at: m(34) },
      { type: "tool", tool: "Grep", summary: "apiKey middleware", at: m(34) },
      { type: "tool", tool: "Read", summary: "src/middleware/auth.ts", at: m(34) },
      { type: "tool", tool: "Read", summary: "src/plans.ts", at: m(33) },
      { type: "assistant", text: "The key is resolved in `src/middleware/auth.ts`, so the limiter goes right after it. I'll use a sliding window in Redis, keyed by API key:", at: m(32) },
      { type: "tool", tool: "Write", summary: "src/middleware/rateLimit.ts", at: m(30) },
      { type: "tool", tool: "Edit", summary: "src/plans.ts", at: m(29) },
      { type: "tool", tool: "Edit", summary: "src/app.ts", at: m(29) },
      { type: "assistant", text: "Added the middleware:\n\n```ts\nexport function rateLimit(plans: Plans) {\n  return async (req: Request, res: Response, next: NextFunction) => {\n    const limit = plans.limitFor(req.apiKey) ?? 100;\n    const used = await window.hit(`rl:${req.apiKey.id}`, 60_000);\n    res.setHeader(\"RateLimit-Remaining\", Math.max(0, limit - used));\n    if (used > limit) return res.status(429).json({ error: \"rate_limited\" });\n    next();\n  };\n}\n```\n\nNow running the tests.", at: m(8) },
      { type: "tool", tool: "Bash", summary: "npm test", at: m(6) },
    ],
    t3: [
      { type: "user", text: "Cut a beta release of web-app: bump the version, build, and publish with the beta tag.", at: m(50) },
      { type: "tool", tool: "Bash", summary: "npm version prerelease --preid beta", at: m(48) },
      { type: "tool", tool: "Bash", summary: "npm run build", at: m(45) },
      { type: "assistant", text: "Version is now **2.4.0-beta.0** and the build passed (bundle 412 kB, down 3%). Publishing next.", at: m(2) },
      { type: "tool", tool: "Bash", summary: "npm publish --tag beta", at: m(1) },
    ],
    t4: [
      { type: "user", text: "Regenerate the API reference from the OpenAPI spec and fix broken links.", at: m(180) },
      { type: "tool", tool: "Bash", summary: "npm run docs:api", at: m(170) },
      { type: "tool", tool: "Bash", summary: "npx linkinator ./site", at: m(160) },
      { type: "tool", tool: "Edit", summary: "docs/guides/auth.md", at: m(150) },
      { type: "assistant", text: "Done. The API reference is regenerated, and I fixed **4 broken links** (two moved guides, two old anchors). `npm run docs:check` passes.", at: m(38) },
    ],
    t5: [
      { type: "user", text: "Migrate invoices to the new money type (integer cents).", at: m(300) },
      { type: "tool", tool: "Edit", summary: "src/invoice.ts", at: m(200) },
      { type: "tool", tool: "Bash", summary: "npm test", result: "3 failed, 125 passed", at: m(96) },
      { type: "assistant", text: "Three tests fail: invoice totals are off by one cent when a discount is applied. The old code rounded per line; the new code rounds once at the end. I stopped here so you can choose which rule is right.", at: m(95) },
    ],
    t6: [
      { type: "user", text: "Backfill the events table for March with the new schema.", at: m(90) },
      { type: "tool", tool: "Read", summary: "src/jobs/backfill.ts", at: m(3) },
      { type: "tool", tool: "Edit", summary: "src/jobs/backfill.ts", at: m(2) },
    ],
  };
  return { sessions, transcripts };
}

const DIFF = `diff --git a/src/middleware/rateLimit.ts b/src/middleware/rateLimit.ts
new file mode 100644
--- /dev/null
+++ b/src/middleware/rateLimit.ts
@@ -0,0 +1,12 @@
+export function rateLimit(plans: Plans) {
+  return async (req, res, next) => {
+    const limit = plans.limitFor(req.apiKey) ?? 100;
+    const used = await window.hit(\`rl:\${req.apiKey.id}\`, 60_000);
+    if (used > limit) return res.status(429).json({ error: "rate_limited" });
+    next();
+  };
+}
diff --git a/src/app.ts b/src/app.ts
--- a/src/app.ts
+++ b/src/app.ts
@@ -14,6 +14,7 @@ app.use(json());
 app.use(auth(keys));
+app.use(rateLimit(plans));
 app.use("/v1", routes);
-app.listen(port);
+app.listen(port, () => log.info("api up"));
`;

/**
 * @param {{ port?: number, token?: string, legacy?: boolean }} [o]
 */
function createDemoHub({ port = 0, token = crypto.randomBytes(24).toString("hex"), legacy = false } = {}) {
  const { sessions, transcripts } = demoState();
  /** @type {{ method: string, path: string }[]} */
  const requests = [];
  /** @type {Set<http.ServerResponse>} */
  const streams = new Set();
  /** @type {any[]} */
  const events = [];
  let pausedUntil = 0;
  const emit = (/** @type {any} */ e) => { const ev = { ts: Date.now(), ...e }; events.push(ev); for (const r of streams) r.write(`data: ${JSON.stringify(ev)}\n\n`); };
  const add = (/** @type {string} */ id, /** @type {any} */ item) => { (transcripts[id] ||= []).push({ at: Date.now(), ...item }); const s = sessions.find((x) => x.id === id); if (s) s.last_event_at = Date.now(); if (item.type === "tool") emit({ event: "PreToolUse", terminal: id, tool: item.tool, summary: item.summary }); };
  const set = (/** @type {string} */ id, /** @type {any} */ patch) => { const s = sessions.find((x) => x.id === id); if (s) Object.assign(s, patch, { last_event_at: Date.now() }); };

  // a reply that grows word by word, like a streamed answer
  function stream(/** @type {string} */ id, /** @type {string} */ text, done = () => {}) {
    const words = text.split(/(?<=\s)/);
    const item = { type: "assistant", text: "", at: Date.now() };
    (transcripts[id] ||= []).push(item);
    let k = 0;
    const t = setInterval(() => {
      item.text += words.slice(k, k + 3).join(""); k += 3;
      set(id, {});
      if (k >= words.length) { clearInterval(t); done(); }
    }, 90);
  }

  function reply(/** @type {string} */ id, /** @type {string} */ text) {
    const s = sessions.find((x) => x.id === id);
    if (!s) return;
    set(id, { status: "working", doing: "Thinking", turn_start: Date.now() });
    if (s.mode === "axa") {
      setTimeout(() => add(id, { type: "thinking", text: "The user wants a fix session for billing; start one in that project with a clear brief." }), 500);
      setTimeout(() => add(id, { type: "tool", tool: "open_session", summary: "billing: rounding fix" }), 1100);
      setTimeout(() => stream(id, /billing|fix|yes/i.test(text)
        ? "Started **billing: rounding fix** with this brief:\n\n> Invoice totals must match the old per-line rounding. Add a test for a discounted multi-line invoice, then fix `totalCents()`.\n\nI'll tell you when it's done or if it needs you."
        : "On it. I'll check the sessions and report back here.", () => set(id, { status: "ready", doing: undefined })), 1700);
    } else {
      setTimeout(() => add(id, { type: "tool", tool: "Read", summary: "src/index.ts" }), 700);
      setTimeout(() => stream(id, "Got it — I'll take that into account and continue.", () => set(id, { status: "ready", doing: undefined })), 1500);
    }
  }

  const server = http.createServer((req, res) => {
    if (Date.now() < pausedUntil) { req.socket.destroy(); return; }
    const addr = /** @type {import("node:net").AddressInfo} */ (server.address());
    const hosts = [`localhost:${addr.port}`, `127.0.0.1:${addr.port}`];
    if (!hosts.includes(String(req.headers.host))) return void res.writeHead(403).end("forbidden host");
    const u = new URL(req.url || "/", `http://localhost:${addr.port}`);
    requests.push({ method: String(req.method), path: u.pathname });
    const json = (/** @type {number} */ code, /** @type {any} */ body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (u.pathname === "/" || u.pathname === "/index.html") return void res.writeHead(200, { "content-type": "text/html" }).end("<!DOCTYPE html><title>AXA Console</title>demo hub");
    const cookie = (req.headers.cookie || "").split(";").map((c) => c.trim().split("=")).find(([k]) => k === "axa_token")?.[1] || "";
    const origin = req.headers.origin;
    if (cookie !== token || (origin && !hosts.map((h) => "http://" + h).includes(origin))) return json(401, { error: "locked" });
    const fromUser = (req.headers["sec-fetch-site"] === "same-origin" && origin) || req.headers["x-axa-client"] === "tui";
    const body = () => new Promise((ok) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { try { ok(JSON.parse(b || "{}")); } catch { ok({}); } }); });
    const route = `${req.method} ${u.pathname}`;
    /** @type {RegExpExecArray | null} */
    let m;
    if (u.pathname === "/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      res.write(`event: history\ndata: ${JSON.stringify(events.slice(-200))}\n\n`);
      streams.add(res);
      req.on("close", () => streams.delete(res));
      return;
    }
    if (route === "GET /api/health") return json(200, { ok: true, demo: true });
    if (route === "GET /api/terms") return json(200, sessions);
    if (route === "GET /api/projects") return json(200, PROJECTS.map((p) => ({ ...p, sessions: sessions.filter((s) => s.cwd === p.path).length })));
    if (route === "GET /api/usage") return json(200, { sessions: sessions.map((s, k) => ({ id: s.id, name: s.name, tokens: 180_000 + k * 97_000, cost: Math.round((0.6 + k * 0.85) * 100) / 100, cost_label: "estimate" })), total_cost: 13.71, limits_text: "Session limit: 41% used, resets in 2 h 10 min" });
    if (route === "GET /api/notifications") return json(200, { items: [], total: 0 });
    if ((m = /^GET \/api\/terms\/([\w-]+)\/transcript$/.exec(route))) {
      if (legacy) return json(404, {});
      return transcripts[m[1]] ? json(200, transcripts[m[1]]) : json(404, { error: "no such session" });
    }
    if ((m = /^GET \/api\/chats\/([0-9a-f-]+)\/messages$/.exec(route))) {
      const s = sessions.find((x) => x.chat === m?.[1]);
      const list = s ? (transcripts[s.id] || []).filter((i) => ["user", "assistant"].includes(i.type)).map((i) => ({ role: i.type === "user" ? "you" : "claude", text: i.text, at: i.at })) : null;
      return list ? json(200, list) : json(404, { error: "no such chat" });
    }
    if ((m = /^GET \/api\/terms\/([\w-]+)\/screen$/.exec(route))) {
      const s = sessions.find((x) => x.id === m?.[1]);
      if (!s) return json(404, { error: "no such session" });
      const tail = (transcripts[s.id] || []).slice(-6).map((i) => (i.type === "tool" ? `⏺ ${i.tool}(${i.summary})` : i.type === "user" ? `> ${i.text}` : `⏺ ${String(i.text).split("\n")[0]}`));
      return json(200, { ...s, screen: [...tail, "", s.status === "waiting" ? PUBLISH_PROMPT.question + "\n\n❯ 1. Yes\n  2. Yes, and don't ask again\n  3. No" : "✻ " + (s.doing || "Ready") + "…"].join("\n") });
    }
    if ((m = /^GET \/api\/terms\/([\w-]+)\/diff$/.exec(route))) {
      const s = sessions.find((x) => x.id === m?.[1]);
      return s ? json(200, { ...s, diff: s.id === "t2" ? DIFF : "", untracked: [] }) : json(404, { error: "no such session" });
    }
    if ((m = /^POST \/api\/terms\/([\w-]+)\/input$/.exec(route))) {
      const id = m[1];
      body().then((/** @type {any} */ b) => {
        const s = sessions.find((x) => x.id === id);
        if (!s) return json(404, { error: "no such session" });
        if (s.status === "waiting") return json(409, { ok: false, error: "This session is waiting on a permission/trust prompt." });
        if (typeof b.text !== "string" || !b.text.trim()) return json(400, { error: "text required" });
        add(id, { type: "user", text: b.text });
        reply(id, b.text);
        json(200, { ok: true });
      });
      return;
    }
    if ((m = /^POST \/api\/terms\/([\w-]+)\/answer$/.exec(route))) {
      if (!fromUser) return json(403, { error: "Only you can answer a prompt, from the console or the axa terminal UI." });
      const id = m[1];
      body().then((/** @type {any} */ b) => {
        const s = sessions.find((x) => x.id === id);
        if (!s || !s.choices) return json(409, { ok: false, error: "That prompt is no longer on screen." });
        const o = s.choices.options.find((/** @type {any} */ x) => x.n === Number(b.n));
        if (!o || o.label !== b.label) return json(409, { ok: false, error: "The prompt changed. Look again before answering." });
        const question = s.choices.question;
        set(id, { status: "working", choices: undefined, awaiting_permission: false, doing: o.n === 3 ? "Waiting for your direction" : "npm publish --tag beta" });
        add(id, { type: "system", text: `You answered: ${o.label}` });
        if (o.n !== 3) {
          setTimeout(() => add(id, { type: "tool", tool: "Bash", summary: "npm publish --tag beta", result: "+ @acme/web-app@2.4.0-beta.0" }), 900);
          setTimeout(() => stream(id, "Published **@acme/web-app@2.4.0-beta.0** with the `beta` tag. Install it with:\n\n```sh\nnpm i @acme/web-app@beta\n```", () => set(id, { status: "done", doing: undefined, last_report: "Published 2.4.0-beta.0" })), 1600);
        } else set(id, { status: "ready" });
        json(200, { ok: true, option: o, question });
      });
      return;
    }
    if (route === "POST /api/terms") {
      body().then((/** @type {any} */ b) => {
        if (b.mode === "axa") {
          const open = sessions.find((s) => s.mode === "axa" && s.alive);
          if (open) return json(200, open);
          const s = { id: "t" + (sessions.length + 1), name: "AXA", mode: "axa", alive: true, status: "ready", cwd: H, created: Date.now(), last_event_at: Date.now(), started: true };
          sessions.push(s); transcripts[s.id] = [];
          return json(200, s);
        }
        const p = PROJECTS.find((x) => x.name === b.project);
        if (!p) return json(404, { error: `No project called "${b.project}"` });
        const s = { id: "t" + (sessions.length + 1), name: p.name, mode: "claude", alive: true, status: "ready", cwd: p.path, created: Date.now(), last_event_at: Date.now(), started: true };
        sessions.push(s); transcripts[s.id] = [];
        json(200, s);
      });
      return;
    }
    if (route === "POST /__demo/status") {
      body().then((/** @type {any} */ b) => { const s = sessions.find((x) => x.id === b.id); if (!s) return json(404, {}); const rest = { ...b }; delete rest.id; Object.assign(s, rest); json(200, s); });
      return;
    }
    if (route === "POST /__demo/pause") {
      body().then((/** @type {any} */ b) => { json(200, { ok: true }); pausedUntil = Date.now() + Math.min(60_000, Number(b.ms) || 10_000); for (const r of streams) r.destroy(); streams.clear(); });
      return;
    }
    return json(404, { error: "not in the demo hub" });
  });
  server.on("upgrade", (_req, socket) => { socket.write("HTTP/1.1 403 Forbidden\r\n\r\n"); socket.destroy(); });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      const p = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
      resolve({ server, port: p, token, sessions, transcripts, requests, close: () => new Promise((r) => { for (const s of streams) s.destroy(); server.closeAllConnections(); server.close(() => r(undefined)); }) });
    });
  });
}

module.exports = { createDemoHub, demoState, PROJECTS };

if (require.main === module) {
  const arg = (/** @type {string} */ n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const tokenFile = arg("token-file") || path.join(fs.mkdtempSync(path.join(os.tmpdir(), "axa-demo-")), "token");
  createDemoHub({ port: Number(arg("port")) || 4798, legacy: process.argv.includes("--legacy") }).then((h) => {
    fs.writeFileSync(tokenFile, h.token + "\n", { mode: 0o600 });
    console.log(`demo hub on http://localhost:${h.port}  (token file: ${tokenFile})`);
  });
}
