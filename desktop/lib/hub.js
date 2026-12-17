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
 * @param {{ env?: NodeJS.ProcessEnv, platform?: string, config?: { tokenFile?: string }, wsl?: { distro: string, home: string } | { distro: string, home: string }[] | null }} o
 * @returns {string[]}
 */
function tokenCandidates({ env = process.env, platform = process.platform, config = {}, wsl = null } = {}) {
  const out = [];
  if (env.AXA_DESKTOP_TOKEN_FILE) out.push(env.AXA_DESKTOP_TOKEN_FILE);
  if (config.tokenFile) out.push(config.tokenFile);
  if (platform === "win32") {
    // AXA runs in WSL: its home folder, seen from Windows through \\wsl.localhost (and the older \\wsl$),
    // for every distro that has a Linux home, the likeliest first
    for (const w of [wsl].flat()) {
      if (!w || !w.distro || !w.home) continue;
      const p = `${w.home.replace(/\/+$/, "")}/.axa/${TOKEN_NAME}`;
      out.push(wslPath(w.distro, p), wslPath(w.distro, p, "wsl$"));
    }
  } else {
    out.push(path.join(env.AXA_HOME || path.join(os.homedir(), ".axa"), TOKEN_NAME));
  }
  return out;
}

/** \\wsl.localhost\<distro>\<linux path> (or \\wsl$\...) @param {string} distro @param {string} linuxPath */
function wslPath(distro, linuxPath, share = "wsl.localhost") {
  return `\\\\${share}\\${distro}${linuxPath.replace(/\//g, "\\")}`;
}

/** @typedef {(cmd: string, args: string[], cb: (err: Error | null, out: string) => void) => void} Run */
/** @type {Run} */
const runExe = (cmd, args, cb) => {
  const child = execFile(cmd, args, { timeout: 8000, windowsHide: true, encoding: "buffer" }, (e, out) => { children.delete(child); cb(e, decode(out)); });
  children.add(child);
};
/** wsl.exe lookups still running (killed when AXA quits, so none outlive it) */
const children = new Set();
const killChildren = () => { for (const c of children) { try { c.kill(); } catch { /* gone */ } } children.clear(); };
/** wsl.exe prints UTF-16LE for its own messages (-l) and UTF-8 for programs it runs. @param {any} b */
function decode(b) {
  if (!b || !b.length) return "";
  const buf = Buffer.isBuffer(b) ? b : Buffer.from(String(b));
  const utf16 = buf.length > 1 && buf[1] === 0;
  return (utf16 ? buf.toString("utf16le") : buf.toString("utf8")).replace(/^\uFEFF/, "").replace(/\0/g, "");
}
/** Distro names from `wsl.exe -l -q`, without Docker's own. @param {string} out */
const parseDistros = (out) => out.replace(/\0/g, "").split(/\r?\n/).map((x) => x.trim()).filter((x) => x && !/^docker-desktop/i.test(x));

/**
 * Every WSL distro with a Linux home (no secrets: just where to look). The default distro can be Docker's
 * (docker-desktop, home /root), so all installed distros are asked, Docker's skipped, the default one first
 * when it's a real one.
 * @param {Run} [run]
 * @returns {Promise<{ distro: string, home: string }[]>}
 */
async function findWsl(run = runExe) {
  /** @returns {Promise<{ distro: string, home: string } | null>} */
  const ask = (/** @type {string[]} */ pre) => new Promise((resolve) => {
    run("wsl.exe", [...pre, "-e", "sh", "-c", 'printf "%s\\n%s\\n" "$WSL_DISTRO_NAME" "$HOME"'], (err, out) => {
      if (err) return resolve(null);
      const [distro, home] = out.replace(/\0/g, "").split(/\r?\n/).map((x) => x.trim());
      resolve(distro && home && home.startsWith("/") && !/^docker-desktop/i.test(distro) ? { distro, home } : null);
    });
  });
  /** @type {string[]} */
  const names = await new Promise((resolve) => run("wsl.exe", ["-l", "-q"], (err, out) => resolve(err ? [] : parseDistros(out))));
  const found = [await ask([]), ...(await Promise.all(names.map((n) => ask(["-d", n]))))];
  // the default first, then the rest; one entry per distro; homes under /home before /root
  const seen = new Set();
  /** @type {{ distro: string, home: string }[]} */
  const list = [];
  for (const w of found) if (w && !seen.has(w.distro)) { seen.add(w.distro); list.push(w); }
  return list.sort((x, y) => Number(x.home === "/root") - Number(y.home === "/root"));
}

/**
 * Last resort: ask WSL itself for the key over stdout (kept in memory by the caller; never logged).
 * @param {string} distro @param {Run} [run] @returns {Promise<string>}
 */
function readTokenViaWsl(distro, run = runExe) {
  return new Promise((resolve) => {
    run("wsl.exe", ["-d", distro, "-e", "sh", "-c", `cat "$HOME/.axa/${TOKEN_NAME}"`], (err, out) => {
      const t = err ? "" : String(out || "").trim();
      resolve(/^[A-Za-z0-9_-]{16,256}$/.test(t) ? t : "");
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

module.exports = { DEFAULT_URL, TOKEN_NAME, hubUrl, isHubPage, tokenCandidates, wslPath, findWsl, killChildren, parseDistros, decode, readTokenViaWsl, readToken, readSessions };
