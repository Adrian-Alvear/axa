// Talking to the AXA hub (the daemon's HTTP API, the same one the web console uses).
//
// The hub listens on 127.0.0.1:4747 only. From Windows, WSL2's localhost forwarding makes that
// http://localhost:4747. The hub checks the Host header (localhost:<port> or 127.0.0.1:<port>) and wants its
// console token as the axa_token cookie (src/core/server.mjs). This module:
//   - decides the hub URL, refusing anything but a loopback address (the app never talks to the network);
//   - finds the token file (never logs or returns the token in an error, never puts it in a URL);
//   - reads the read-only endpoints the app needs (/api/terms) and classifies failures as offline / locked.
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");

const DEFAULT_URL = "http://localhost:4747";
const TOKEN_NAME = "console-token";

/** The hub URL from settings, or null if it isn't a plain http loopback URL. @param {string | undefined} raw */
function hubUrl(raw) {
  let u;
  try { u = new URL(raw || DEFAULT_URL); } catch { return null; }
  if (u.protocol !== "http:") return null;
  if (!["localhost", "127.0.0.1"].includes(u.hostname)) return null;
  if (u.username || u.password) return null;
  return `http://${u.hostname}:${u.port || "80"}`;
}

/** Is this URL the hub's own page (navigation stays inside the app only for these)? @param {string} url @param {string} hub */
function isHubPage(url, hub) {
  try { return new URL(url).origin === new URL(hub).origin; } catch { return false; }
}

/**
 * Where the token may be, most specific first.
 * @param {{ env?: NodeJS.ProcessEnv, platform?: string, config?: { tokenFile?: string }, wsl?: { distro: string, home: string } | null }} o
 * @returns {string[]}
 */
function tokenCandidates({ env = process.env, platform = process.platform, config = {}, wsl = null } = {}) {
  const out = [];
  if (env.AXA_DESKTOP_TOKEN_FILE) out.push(env.AXA_DESKTOP_TOKEN_FILE);
  if (config.tokenFile) out.push(config.tokenFile);
  if (platform === "win32") {
    // AXA runs in WSL: its home folder, seen from Windows through the \\wsl.localhost share
    if (wsl && wsl.distro && wsl.home) out.push(wslPath(wsl.distro, `${wsl.home.replace(/\/+$/, "")}/.axa/${TOKEN_NAME}`));
  } else {
    out.push(path.join(env.AXA_HOME || path.join(os.homedir(), ".axa"), TOKEN_NAME));
  }
  return out;
}

/** \\wsl.localhost\<distro>\<linux path> @param {string} distro @param {string} linuxPath */
function wslPath(distro, linuxPath) {
  return `\\\\wsl.localhost\\${distro}${linuxPath.replace(/\//g, "\\")}`;
}

/**
 * The default WSL distro's name and the Linux user's home folder (no secrets: just where to look).
 * @param {(cmd: string, args: string[], cb: (err: Error | null, out: string) => void) => void} [run]
 * @returns {Promise<{ distro: string, home: string } | null>}
 */
function findWsl(run = (cmd, args, cb) => { execFile(cmd, args, { timeout: 8000, windowsHide: true }, (e, out) => cb(e, String(out || ""))); }) {
  return new Promise((resolve) => {
    run("wsl.exe", ["-e", "sh", "-c", 'printf "%s\\n%s\\n" "$WSL_DISTRO_NAME" "$HOME"'], (err, out) => {
      if (err) return resolve(null);
      const [distro, home] = out.replace(/\0/g, "").split(/\r?\n/).map((x) => x.trim());
      resolve(distro && home && home.startsWith("/") ? { distro, home } : null);
    });
  });
}

/** The first readable token, or "" (the reason it failed is said without the token). @param {string[]} files */
function readToken(files, read = (/** @type {string} */ f) => fs.readFileSync(f, "utf8")) {
  for (const f of files) {
    try {
      const t = read(f).trim();
      if (/^[A-Za-z0-9_-]{16,256}$/.test(t)) return t;
    } catch { /* next */ }
  }
  return "";
}

/** @typedef {{ state: "online", sessions: any[] } | { state: "offline" | "locked", reason: string }} Poll */

/**
 * Read the sessions. Never throws; never puts the token in a URL, an error or a log.
 * @param {string} hub @param {string} token @param {typeof fetch} [doFetch]
 * @returns {Promise<Poll>}
 */
async function readSessions(hub, token, doFetch = fetch) {
  if (!token) return { state: "locked", reason: "no-token" };
  let res;
  try {
    res = await doFetch(`${hub}/api/terms`, { method: "GET", headers: { cookie: `axa_token=${token}`, accept: "application/json" }, signal: AbortSignal.timeout(5000) });
  } catch {
    return { state: "offline", reason: "unreachable" };
  }
  if (res.status === 401 || res.status === 403) return { state: "locked", reason: `http-${res.status}` };
  if (!res.ok) return { state: "offline", reason: `http-${res.status}` };
  try {
    const body = await res.json();
    return Array.isArray(body) ? { state: "online", sessions: body } : { state: "offline", reason: "bad-reply" };
  } catch {
    return { state: "offline", reason: "bad-reply" };
  }
}

module.exports = { DEFAULT_URL, TOKEN_NAME, hubUrl, isHubPage, tokenCandidates, wslPath, findWsl, readToken, readSessions };
