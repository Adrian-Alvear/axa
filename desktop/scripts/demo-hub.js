#!/usr/bin/env node
// A stand-in AXA hub for tests and demos: the same access rules as the real one (src/core/server.mjs:
// Host must be localhost:<port> or 127.0.0.1:<port>; the API wants the axa_token cookie; /?t=<token> sets it),
// fake sessions whose status can be changed, and the real console page (src/web/index.html) on top.
// It never touches the real daemon, its home folder or its terminals.
//
//   node scripts/demo-hub.js [--port=4798] [--token-file=<path>]   (writes a fresh token there; default: a temp file)
//   POST /__demo/status {"id":"t2","status":"waiting","doing":"..."}  (with the cookie) changes a session
"use strict";

const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

const ROOT = path.join(__dirname, "..", "..");

/** @param {string} name */
const mod = (name) => [path.join(ROOT, "node_modules", name), path.join(__dirname, "..", "node_modules", name)].find((p) => fs.existsSync(p));
/** @type {Record<string, [string, string]>} */
const VENDOR = {
  "/vendor/xterm.js": ["@xterm/xterm/lib/xterm.js", "text/javascript"],
  "/vendor/xterm.css": ["@xterm/xterm/css/xterm.css", "text/css"],
  "/vendor/addon-fit.js": ["@xterm/addon-fit/lib/addon-fit.js", "text/javascript"],
};

function demoSessions() {
  const now = Date.now();
  return [
    { id: "t1", name: "AXA", mode: "axa", alive: true, status: "ready", cwd: os.homedir(), created: now - 3600e3, started: true },
    { id: "t2", name: "api-server", mode: "claude", alive: true, status: "working", doing: "Running the test suite", cwd: path.join(os.homedir(), "projects", "api-server"), created: now - 1800e3, started: true },
    { id: "t3", name: "web-app", mode: "claude", alive: true, status: "working", doing: "Editing src/App.tsx", cwd: path.join(os.homedir(), "projects", "web-app"), created: now - 1200e3, started: true },
    { id: "t4", name: "docs", mode: "claude", alive: true, status: "ready", last_report: "Updated the README", cwd: path.join(os.homedir(), "projects", "docs"), created: now - 600e3, started: true },
  ];
}

/**
 * @param {{ port?: number, token?: string, sessions?: any[] }} [o]
 * @returns {Promise<{ server: http.Server, port: number, token: string, sessions: any[], requests: { method: string, path: string }[], close: () => Promise<void> }>}
 */
function createDemoHub({ port = 0, token = crypto.randomBytes(24).toString("hex"), sessions = demoSessions() } = {}) {
  /** @type {{ method: string, path: string }[]} */
  const requests = [];
  const server = http.createServer((req, res) => {
    const addr = /** @type {import("node:net").AddressInfo} */ (server.address());
    const hosts = [`localhost:${addr.port}`, `127.0.0.1:${addr.port}`];
    if (!hosts.includes(String(req.headers.host))) return void res.writeHead(403).end("forbidden host");
    const u = new URL(req.url || "/", `http://localhost:${addr.port}`);
    requests.push({ method: String(req.method), path: u.pathname });
    const json = (/** @type {number} */ code, /** @type {any} */ body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (u.pathname === "/" || u.pathname === "/index.html") {
      const t = u.searchParams.get("t");
      if (t) {
        if (t !== token) return void res.writeHead(403).end("bad token");
        u.searchParams.delete("t");
        return void res.writeHead(302, { "set-cookie": `axa_token=${token}; HttpOnly; SameSite=Strict; Path=/`, location: "/" + u.search }).end();
      }
      const page = path.join(ROOT, "src", "web", "index.html");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return void res.end(fs.existsSync(page) ? fs.readFileSync(page) : "<!DOCTYPE html><title>AXA Console</title>demo");
    }
    if (VENDOR[u.pathname]) {
      const f = mod(VENDOR[u.pathname][0]);
      if (!f) return void res.writeHead(404).end();
      res.writeHead(200, { "content-type": VENDOR[u.pathname][1] });
      return void res.end(fs.readFileSync(f));
    }
    const cookie = (req.headers.cookie || "").split(";").map((c) => c.trim().split("=")).find(([k]) => k === "axa_token")?.[1] || "";
    const origin = req.headers.origin;
    if (cookie !== token || (origin && !hosts.map((h) => "http://" + h).includes(origin))) return json(401, { error: "locked" });
    if (u.pathname === "/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      res.write(`event: history\ndata: []\n\n`);
      const ping = setInterval(() => res.write(": ping\n\n"), 15000);
      req.on("close", () => clearInterval(ping));
      return;
    }
    if (req.method === "GET" && u.pathname === "/api/health") return json(200, { ok: true, demo: true });
    if (req.method === "GET" && u.pathname === "/api/terms") return json(200, sessions);
    if (req.method === "GET" && u.pathname === "/roster") return json(200, []);
    if (req.method === "GET" && ["/api/projects", "/api/chats", "/api/activity", "/api/notifications"].includes(u.pathname)) return json(200, []);
    if (req.method === "POST" && u.pathname === "/__demo/status") {
      let b = "";
      req.on("data", (c) => (b += c));
      req.on("end", () => {
        try {
          const { id, ...rest } = JSON.parse(b || "{}");
          const s = sessions.find((x) => x.id === id);
          if (!s) return json(404, { error: "no such session" });
          Object.assign(s, rest);
          json(200, s);
        } catch { json(400, { error: "bad json" }); }
      });
      return;
    }
    return json(404, { error: "not in the demo hub" });
  });
  server.on("upgrade", (_req, socket) => { socket.write("HTTP/1.1 403 Forbidden\r\n\r\n"); socket.destroy(); }); // no live terminals in the demo
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      const p = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
      resolve({ server, port: p, token, sessions, requests, close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }) });
    });
  });
}

module.exports = { createDemoHub, demoSessions };

if (require.main === module) {
  const arg = (/** @type {string} */ n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const tokenFile = arg("token-file") || path.join(fs.mkdtempSync(path.join(os.tmpdir(), "axa-demo-")), "token");
  createDemoHub({ port: Number(arg("port")) || 4798 }).then((h) => {
    fs.writeFileSync(tokenFile, h.token + "\n", { mode: 0o600 });
    console.log(`demo hub on http://localhost:${h.port}  (token file: ${tokenFile})`);
  });
}
