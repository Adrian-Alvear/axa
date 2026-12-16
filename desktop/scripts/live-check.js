#!/usr/bin/env node
// A read-only check against the running AXA hub: does the desktop app's client reach it and read sessions?
// Sends GET requests only, prints counts and statuses, never the token.
//
//   node scripts/live-check.js                 no token: proves the hub is up, is AXA, and keeps its API locked
//   node scripts/live-check.js --with-token    also reads the sessions with the console token, as the app does
//                                              (from AXA's home folder; run it yourself: it's your key)
"use strict";

const http = require("node:http");
const hubApi = require("../lib/hub.js");
const { countSessions, tooltip } = require("../lib/status.js");

const hub = hubApi.hubUrl(process.argv.find((a) => a.startsWith("--hub="))?.slice(6)) || hubApi.DEFAULT_URL;

async function get(/** @type {string} */ p, /** @type {Record<string, string>} */ headers = {}) {
  const r = await fetch(hub + p, { method: "GET", headers, redirect: "manual", signal: AbortSignal.timeout(5000) });
  return { status: r.status, text: await r.text() };
}

(async () => {
  /** @type {[string, string, string][]} */
  const rows = [];
  let ok = true;
  const row = (/** @type {string} */ name, /** @type {boolean} */ pass, /** @type {string} */ note) => { rows.push([name, pass ? "PASS" : "FAIL", note]); ok &&= pass; };
  try {
    const page = await get("/");
    row("hub reachable, serves the console", page.status === 200 && /<title>AXA Console<\/title>/.test(page.text), `GET / -> ${page.status}`);
    const locked = await get("/api/terms");
    row("API locked without the token", locked.status === 401, `GET /api/terms (no cookie) -> ${locked.status}`);
    // (fetch replaces a Host header with the real one; node:http sends it as given)
    const foreign = await new Promise((ok) => { const u = new URL(hub + "/api/terms"); http.get({ hostname: u.hostname, port: u.port, path: u.pathname, headers: { host: "evil.example" } }, (r) => { r.resume(); ok(r.statusCode); }).on("error", () => ok(0)); });
    row("foreign Host header refused", foreign === 403, `Host: evil.example -> ${foreign}`);
  } catch {
    row("hub reachable", false, `nothing answers at ${hub} (is the AXA daemon running?)`);
  }
  if (process.argv.includes("--with-token") && ok) {
    const token = hubApi.readToken(hubApi.tokenCandidates());
    const r = await hubApi.readSessions(hub, token);
    if (r.state === "online") {
      const c = countSessions(r.sessions);
      row("reads sessions with the token", true, `${r.sessions.length} sessions; ${tooltip(c)}`);
      for (const s of r.sessions) console.log(`  ${String(s.id).padEnd(10)} ${String(s.status).padEnd(12)} ${s.name}`);
    } else row("reads sessions with the token", false, `${r.state} (${r.reason})`);
  }
  for (const [n, p, note] of rows) console.log(`${p}  ${n.padEnd(36)} ${note}`);
  process.exit(ok ? 0 : 1);
})();
