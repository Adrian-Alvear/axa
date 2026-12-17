// AXA desktop: a calm, chat-first window onto the AXA hub. A sidebar of projects and sessions, the commander
// as a chat, every session's transcript, "needs you" requests answered in place; plus a tray icon with session
// counts, native notifications (needs you / finished / failed; click opens that session), a global shortcut,
// launch at login, one instance, axa://session/<id> links, and a clear screen when the daemon is down.
//
// The app's pages are its own (pages/, loaded from disk); they never talk to the network. The main process is
// the only client of the hub, on loopback only, through lib/bridge.js's allowlist. The console token is read
// from the user's own AXA home (in WSL, through \\wsl.localhost), kept in memory, and never logged or put in a URL.
"use strict";

const { app, BrowserWindow, Menu, Notification, Tray, globalShortcut, ipcMain, nativeImage, nativeTheme, protocol, session, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const hubApi = require("./lib/hub.js");
const status = require("./lib/status.js");
const { iconPng, defaultLogo } = require("./lib/icons.js");
const { createBridge, followEvents } = require("./lib/bridge.js");
const picker = require("./lib/picker.js");
const { linkInArgs, parseLink } = require("./lib/deeplink.js");

const APP_ID = "dev.axa.desktop";
const POLL_MS = 2500;
const flag = (/** @type {string} */ name) => { const a = process.argv.find((x) => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : undefined; };

// A separate profile (--profile=demo) runs beside the real app: its own settings and its own single-instance lock
const profile = flag("profile");
if (profile && /^[\w-]{1,32}$/.test(profile)) app.setPath("userData", path.join(app.getPath("appData"), `AXA-${profile}`));
// --tour=<dir>: render off screen, step through the main views, save PNGs there, quit (docs and checks)
const tourDir = flag("tour");
app.setName("AXA");
// axa-file://s/<session>/<path>: a session's listed images and artifacts, fetched by the main process (the page has no token)
protocol.registerSchemesAsPrivileged([{ scheme: "axa-file", privileges: { standard: true, secure: true, stream: true } }]);
if (process.platform === "win32") app.setAppUserModelId(profile ? `${APP_ID}.${profile}` : APP_ID);

// ---------- settings: <userData>/config.json ----------
/** @type {{ url?: string, tokenFile?: string, shortcut?: string, theme?: "system" | "light" | "dark", notify?: { needs?: boolean, finished?: boolean, failed?: boolean }, sound?: boolean, keepInTray?: boolean, trayHintShown?: boolean }} */
let config = {};
const configFile = () => path.join(app.getPath("userData"), "config.json");
function loadConfig() {
  try { config = JSON.parse(fs.readFileSync(configFile(), "utf8")) || {}; } catch { config = {}; }
}
function saveConfig() {
  try { fs.mkdirSync(path.dirname(configFile()), { recursive: true }); fs.writeFileSync(configFile(), JSON.stringify(config, null, 2)); } catch { /* not fatal */ }
}
const notifyOn = (/** @type {"needs" | "finished" | "failed"} */ k) => !tourDir && config.notify?.[k] !== false;

// what happened, to the console and <userData>/axa-desktop.log (state changes only; never the token)
const log = (/** @type {string} */ msg) => {
  const line = `${new Date().toISOString()} ${msg}`;
  console.log(`[axa-desktop] ${line}`);
  try { fs.appendFileSync(path.join(app.getPath("userData"), "axa-desktop.log"), line + "\n"); } catch { /* not fatal */ }
};

// ---------- one instance ----------
// A quitting AXA writes <userData>/quitting first and lets go of the lock; a launch that finds the lock still
// held while that note is fresh waits for it (up to 6 s) instead of handing over to an app that is going away.
const quittingNote = () => path.join(app.getPath("userData"), "quitting");
// A newer version that finds an older one running asks it to quit (it does, see "second-instance") and takes over.
const isNewer = (/** @type {unknown} */ a, /** @type {string} */ b) => {
  const pa = String(a || "").split(".").map(Number), pb = b.split(".").map(Number);
  for (let k = 0; k < 3; k++) { if ((pa[k] || 0) !== (pb[k] || 0)) return (pa[k] || 0) > (pb[k] || 0); }
  return false;
};
function gotLock() {
  const hello = { version: app.getVersion() };
  if (app.requestSingleInstanceLock(hello)) return true;
  const sleep = (/** @type {number} */ ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const quitting = () => { try { return Date.now() - fs.statSync(quittingNote()).mtimeMs < 10_000; } catch { return false; } };
  // give the running one a moment to say it's going (an older version, or one already quitting)
  const decide = Date.now() + 1500;
  while (Date.now() < decide && !quitting()) sleep(150);
  if (!quitting()) return false; // it's staying, and showed its window
  const until = Date.now() + 8000;
  while (Date.now() < until) { sleep(250); if (app.requestSingleInstanceLock(hello)) return true; }
  return false;
}
if (!gotLock()) {
  app.exit(0);
} else {
  try { fs.rmSync(quittingNote(), { force: true }); } catch { /* fine */ }
  app.on("second-instance", (_e, argv, _cwd, data) => {
    const v = data && typeof data === "object" ? /** @type {any} */ (data).version : "";
    if (isNewer(v, app.getVersion())) { quitAll(`version ${v} started; this is ${app.getVersion()}`); return; }
    const link = linkInArgs(argv);
    log(`second launch handed over${link ? " a link" : ""}`);
    if (link) handleLink(link); else showWindow();
  });
  // macOS hands links over this way
  app.on("open-url", (e, url) => { e.preventDefault(); handleLink(url); });
  app.whenReady().then(start);
}

/** @type {BrowserWindow | null} */ let win = null;
/** @type {Tray | null} */ let tray = null;
let hub = hubApi.DEFAULT_URL, token = "", everOnline = false;
/** @type {"app" | "offline" | "locked" | null} */ let view = null;
/** @type {status.Counts | null} */ let counts = null;
/** @type {"online" | "offline" | "locked"} */ let state = "offline";
/** @type {Map<string, string> | null} */ let seen = null;
/** @type {any[]} */ let sessions = [];
let pendingSession = "", quitting = false, failures = 0, pageReady = false;
let pollTimer = /** @type {NodeJS.Timeout | null} */ (null);
/** @type {(() => void) | null} */ let stopEvents = null;
const live = new Set(); // shown notifications (kept referenced so their click still works)
const bridge = createBridge({ hub: () => hub, token: () => token });
/** @type {{ distro: string, home: string } | null} */ let wsl = null;
/** @type {{ distro: string, home: string }[]} */ let wslAll = [];
const revealable = new Set(); // file paths the hub listed for a session (only these can be shown in a folder)

const exePath = () => process.env.PORTABLE_EXECUTABLE_FILE || process.execPath; // the portable .exe, not its unpacked copy
const appIcon = () => nativeImage.createFromPath(path.join(__dirname, "build", process.platform === "win32" ? "icon.ico" : "icon.png"));
const PAGES = path.join(__dirname, "pages");

async function start() {
  loadConfig();
  const url = hubApi.hubUrl(flag("hub") || config.url);
  if (!url) log("the hub URL must be http://localhost:<port> or http://127.0.0.1:<port>; using the default");
  hub = url || hubApi.DEFAULT_URL;
  nativeTheme.themeSource = config.theme || "system";
  if (!profile && !tourDir) registerProtocol();
  setMenu();
  watchQuitRequest();
  wireIpc();
  wireFiles();
  // the window first (the page shows a skeleton until the hub answers); the key lookup can take seconds
  createTray();
  if (!process.argv.includes("--hidden")) createWindow();
  if (!tourDir) registerShortcut();
  await findToken();
  if (quitting) return;
  log(`started (hub ${hub}${profile ? `, profile ${profile}` : ""}${tourDir ? ", tour" : ""})`);
  const link = linkInArgs(process.argv);
  if (link) handleLink(link);
  // the installer makes the Start-menu entry; the portable build makes its own (toasts need one)
  if (process.platform === "win32" && !tourDir && process.env.PORTABLE_EXECUTABLE_FILE) ensureStartMenuShortcut();
  poll();
  if (tourDir) tour(tourDir);
}

// ---------- the token ----------
async function findToken() {
  const own = flag("token-file");
  if (process.platform === "win32" && !own && !wslAll.length) {
    wslAll = await hubApi.findWsl();
    wsl = wslAll[0] || null;
    log(`WSL distros with a home: ${wslAll.map((w) => w.distro).join(", ") || "none"}`);
  }
  const files = hubApi.tokenCandidates({ config: { tokenFile: own || config.tokenFile }, wsl: own ? null : wslAll });
  token = hubApi.readToken(files);
  let via = "a file";
  // the share can be unreachable (a stopped distro, an old Windows): ask WSL for it directly, in memory only
  if (!token && process.platform === "win32" && !own) {
    for (const w of wslAll) {
      token = await hubApi.readTokenViaWsl(w.distro);
      if (token) { via = `wsl.exe (${w.distro})`; wsl = w; break; }
    }
  }
  log(token ? `console key found through ${via}` : `console key not found (looked in ${files.length} place${files.length === 1 ? "" : "s"}${wslAll.length ? " and asked WSL" : ""})`);
}

// ---------- the page's requests (only from the app's own pages) ----------
function wireIpc() {
  const ours = (/** @type {Electron.IpcMainInvokeEvent | Electron.IpcMainEvent} */ e) => {
    const url = e.senderFrame?.url || "";
    try { return url.startsWith("file:") && path.resolve(decodeURIComponent(new URL(url).pathname).replace(/^\/([A-Za-z]:)/, "$1")).startsWith(PAGES); } catch { return false; }
  };
  const deny = { ok: false, status: 403, error: "not allowed" };
  ipcMain.handle("axa:get", async (e, p) => {
    if (!ours(e)) return deny;
    const r = await bridge.get(p);
    if (r.ok && /\/(images|artifacts)$/.test(String(p)) && Array.isArray(r.data)) for (const f of r.data) if (f && typeof f.path === "string") revealable.add(f.path);
    return r;
  });
  // a listed text artifact (markdown, logs), for the in-app preview
  ipcMain.handle("axa:text", async (e, id, p) => {
    if (!ours(e)) return deny;
    const r = await bridge.file(id, p);
    if (!r.ok || !r.bytes) return { ok: false, status: r.status, error: r.error };
    if (!/^(text\/|application\/json)/.test(String(r.type))) return { ok: false, status: 415, error: "not a text file" };
    return { ok: true, status: 200, data: r.bytes.toString("utf8").slice(0, 400_000) };
  });
  ipcMain.on("axa:reveal", (e, p) => { if (ours(e) && typeof p === "string" && revealable.has(p)) reveal(p); });
  ipcMain.handle("axa:send", async (e, id, text) => { if (!ours(e)) return deny; const r = await bridge.send(id, text); log(`sent a message to ${id}: ${r.ok ? "ok" : r.status}`); setTimeout(poll, 300); return r; });
  ipcMain.handle("axa:answer", async (e, id, n, label) => { if (!ours(e)) return deny; const r = await bridge.answer(id, n, label); log(`answered ${id} with option ${n}: ${r.ok ? "ok" : r.status}`); setTimeout(poll, 300); return r; });
  ipcMain.handle("axa:start", async (e, o) => { if (!ours(e)) return deny; const r = await bridge.start(o); log(`start ${o && o.mode}: ${r.ok ? "ok" : r.status}`); setTimeout(poll, 300); return r; });
  ipcMain.handle("axa:settings", (e, patch) => {
    if (!ours(e)) return {};
    if (patch && typeof patch === "object") {
      if (["system", "light", "dark"].includes(patch.theme)) { config.theme = patch.theme; nativeTheme.themeSource = patch.theme; }
      if (typeof patch.notify === "boolean") config.notify = { needs: patch.notify, finished: patch.notify, failed: patch.notify };
      if (typeof patch.sound === "boolean") config.sound = patch.sound;
      if (typeof patch.login === "boolean") app.setLoginItemSettings({ openAtLogin: patch.login, path: exePath(), args: ["--hidden"] });
      if (typeof patch.keepInTray === "boolean") config.keepInTray = patch.keepInTray;
      saveConfig(); lastTray = ""; updateTray();
    }
    return settingsView();
  });
  // click-to-edit in a preview: "Select" runs the picker inside the preview frame (the session's own localhost
  // page, found by its origin), then crops the picked element from the window and saves it where the session
  // can read it (<userData>/picks, the latest 40 kept). Only for a loopback page the panel shows.
  /** @type {Electron.WebFrameMain | null} */ let picking = null;
  ipcMain.handle("axa:pick", async (e, o) => {
    if (!ours(e) || !win) return deny;
    const r = o && o.rect, url = o && o.url;
    if (!picker.loopbackUrl(url) || !r || ![r.x, r.y, r.width, r.height].every((n) => Number.isFinite(n) && n >= 0 && n < 20000)) return { ok: false, status: 400, error: "bad pick" };
    const origin = new URL(url).origin;
    const frame = win.webContents.mainFrame.framesInSubtree.find((f) => f !== win?.webContents.mainFrame && (() => { try { return new URL(f.url).origin === origin; } catch { return false; } })());
    if (!frame) return { ok: false, status: 404, error: "The preview hasn't loaded yet." };
    if (picking) picking.executeJavaScript(picker.CANCEL_SOURCE).catch(() => {});
    picking = frame;
    /** @type {any} */ let info;
    try { info = await frame.executeJavaScript(picker.PICKER_SOURCE, true); } catch { return { ok: false, status: 500, error: "Couldn't select in this page." } } finally { if (picking === frame) picking = null; }
    if (!info || typeof info !== "object" || !info.rect) return { ok: false, status: 204, cancelled: true };
    // (the highlight is gone; let the frame repaint before the crop)
    await new Promise((res) => setTimeout(res, 140));
    const z = win.webContents.getZoomFactor(), pad = 6, er = info.rect;
    const x0 = Math.max(r.x, r.x + er.x - pad), y0 = Math.max(r.y, r.y + er.y - pad);
    const x1 = Math.min(r.x + r.width, r.x + er.x + er.width + pad), y1 = Math.min(r.y + r.height, r.y + er.y + er.height + pad);
    let image = "", file = "";
    if (x1 - x0 >= 2 && y1 - y0 >= 2) {
      const img = await win.webContents.capturePage({ x: Math.round(x0 * z), y: Math.round(y0 * z), width: Math.round((x1 - x0) * z), height: Math.round((y1 - y0) * z) });
      const dir = path.join(app.getPath("userData"), "picks");
      try {
        fs.mkdirSync(dir, { recursive: true });
        file = path.join(dir, `pick-${Date.now()}.png`);
        fs.writeFileSync(file, img.toPNG());
        const old = fs.readdirSync(dir).filter((f) => /^pick-\d+\.png$/.test(f)).sort().slice(0, -40);
        for (const f of old) fs.rmSync(path.join(dir, f), { force: true });
      } catch { file = ""; }
      const sz = img.getSize();
      image = (sz.width > 520 ? img.resize({ width: 520 }) : img).toDataURL();
    }
    log(`picked an element in a preview (${String(info.tag).slice(0, 20)})`);
    return { ok: true, status: 200, data: { ...info, image, file: file ? picker.sessionPath(file) : "" } };
  });
  ipcMain.on("axa:cancel-pick", (e) => { if (ours(e) && picking) picking.executeJavaScript(picker.CANCEL_SOURCE).catch(() => {}); });
  ipcMain.on("axa:focus", () => { /* (the hub's focus gate could use this: DESIGN.md) */ });
  ipcMain.on("axa:open-external", (e, url) => { if (ours(e)) openOutside(String(url)); });
  ipcMain.on("axa:retry", () => { failures = 0; poll(); });
  ipcMain.on("axa:quit", (e) => { if (ours(e)) quitAll("the app's menu"); });
}
const settingsView = () => ({ theme: config.theme || "system", notify: notifyOn("needs") || (!!tourDir && config.notify?.needs !== false), sound: !!config.sound, keepInTray: keepInTray(), logo: defaultLogo(), login: app.getLoginItemSettings({ path: exePath(), args: ["--hidden"] }).openAtLogin, shortcut: shortcut(), hub });

// ---------- a session's files (Screenshots, Artifacts) ----------
function wireFiles() {
  // axa-file://s/<session>/<encoded path>: the bytes come from the hub, and only for files it listed for that session
  protocol.handle("axa-file", async (req) => {
    const m = /^axa-file:\/\/s\/([A-Za-z0-9_-]{1,64})\/([^?#]+)$/.exec(req.url);
    if (!m) return new Response("bad address", { status: 400 });
    let p;
    try { p = decodeURIComponent(m[2]); } catch { return new Response("bad address", { status: 400 }); }
    const r = await bridge.file(m[1], p);
    if (!r.ok || !r.bytes) return new Response(r.error || "not found", { status: r.status || 404 });
    // previews are static: no scripts, no network, nothing but the file's own styles and images
    const type = r.type === "text/markdown" ? "text/plain; charset=utf-8" : r.type === "text/html" ? "text/html; charset=utf-8" : String(r.type);
    return new Response(new Uint8Array(r.bytes), { headers: { "content-type": type, "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; img-src data: axa-file:; style-src 'unsafe-inline'; font-src data:; sandbox" } });
  });
  // the app's pages never talk to the hub themselves (frames included): only the main process does, with the token
  const hubOrigin = () => { try { return new URL(hub).host; } catch { return ""; } };
  session.defaultSession.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*", "ws://*/*"] }, (d, cb) => {
    let host = "";
    try { host = new URL(d.url).host; } catch { /* ignore */ }
    const port = hubOrigin().split(":")[1];
    cb({ cancel: !!port && (host === `localhost:${port}` || host === `127.0.0.1:${port}`) });
  });
}

/** Show a file the hub listed in the OS's file manager (from Windows, a WSL path goes through \\wsl.localhost). @param {string} p */
function reveal(p) {
  const local = process.platform === "win32" && p.startsWith("/") && wsl ? `\\\\wsl.localhost\\${wsl.distro}${p.replace(/\//g, "\\")}` : p;
  log("show a session file in its folder");
  shell.showItemInFolder(local);
}

// ---------- the window ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 720, minHeight: 500, show: false, title: "AXA", icon: appIcon(),
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#18181b" : "#fbfbfb", autoHideMenuBar: true,
    // plugins: the built-in PDF viewer, for PDF artifacts
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true, plugins: true, offscreen: !!tourDir },
  });
  win.on("page-title-updated", (e) => e.preventDefault());
  if (!tourDir) win.once("ready-to-show", () => win?.show());
  // closing the window keeps AXA in the tray (a setting, on by default; the first time says so), or quits
  win.on("close", (e) => {
    if (quitting) return;
    if (!keepInTray() || tourDir) { e.preventDefault(); quitAll("closing the window"); return; }
    e.preventDefault(); win?.hide();
    if (!config.trayHintShown) { config.trayHintShown = true; saveConfig(); trayHint(); }
  });
  win.on("closed", () => { win = null; view = null; pageReady = false; });
  const wc = win.webContents;
  wc.setWindowOpenHandler(({ url }) => { openOutside(url); return { action: "deny" }; });
  wc.on("will-navigate", (e, url) => { if (!url.startsWith("file:")) { e.preventDefault(); openOutside(url); } });
  wc.on("did-finish-load", () => {
    pageReady = view === "app";
    if (!pageReady) return;
    pushState();
    if (sessions.length) wc.send("axa:sessions", sessions);
    if (pendingSession) { const id = pendingSession; pendingSession = ""; setTimeout(() => wc.send("axa:open-session", id), 600); }
  });
  // straight to the app page: it shows a skeleton until the first answer from the hub
  if (view === null) showView(state === "online" || !everOnline ? "app" : state);
}

/** Links out of a conversation open in the user's browser; only http(s). @param {string} url */
function openOutside(url) {
  try { if (["http:", "https:"].includes(new URL(url).protocol)) shell.openExternal(url); } catch { /* ignore */ }
}

/** @param {"app" | "offline" | "locked"} v */
function showView(v) {
  if (!win) return;
  view = v; pageReady = false;
  if (v === "app") win.loadFile(path.join(PAGES, "app.html")).catch(() => {});
  else win.loadFile(path.join(PAGES, "status.html"), { query: { state: v, hub, logo: defaultLogo() } }).catch(() => {});
}
const send = (/** @type {string} */ ch, /** @type {any} */ v) => { if (win && pageReady) win.webContents.send(ch, v); };
const pushState = () => send("axa:state", { state, hub });

function showWindow() {
  if (!win) createWindow();
  if (!win || tourDir) return;
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}
function toggleWindow() {
  if (win && win.isVisible() && win.isFocused()) win.hide(); else showWindow();
}

/** @param {string} id */
function openSession(id) {
  log(`open session ${id}`);
  showWindow();
  if (pageReady) send("axa:open-session", id); else pendingSession = id;
}

/** @param {string} link */
function handleLink(link) {
  const id = parseLink(link);
  if (id) openSession(id); else showWindow();
}

// ---------- polling the hub ----------
async function poll() {
  if (pollTimer) clearTimeout(pollTimer);
  if (quitting) return;
  let r = await hubApi.readSessions(hub, token);
  // the key may appear later (AXA started after the app) or change: look again before calling it locked
  if (r.state === "locked") { await findToken(); r = await hubApi.readSessions(hub, token); }
  if (quitting) return;
  failures = r.state === "online" ? 0 : failures + 1;
  // one missed poll (the daemon restarting) doesn't swap the page out; before the first answer, say it at once
  const next = r.state === "online" ? "online" : failures >= 2 || view !== "app" || !everOnline ? r.state : state;
  if (r.state === "online") everOnline = true;
  if (next !== state) log(`hub: ${next}${r.state !== "online" ? ` (${r.reason})` : ""}`);
  const changed = next !== state;
  state = next;
  if (r.state === "online") {
    sessions = r.sessions;
    counts = status.countSessions(sessions);
    const { alerts, next: n } = status.diffAlerts(seen, sessions);
    seen = n;
    for (const a of alerts) { notify(a); send("axa:alert", { kind: a.kind, id: a.id }); }
    send("axa:sessions", sessions);
  } else if (state !== "online") {
    counts = null;
  }
  if (changed) pushState();
  // the hub's event stream (tool steps for the transcripts) while it's up
  if (state === "online" && !stopEvents) stopEvents = followEvents({ hub: () => hub, token: () => token, onEvent: (e) => send("axa:event", e), onHistory: (l) => send("axa:history", l) });
  if (state !== "online" && stopEvents) { stopEvents(); stopEvents = null; }
  updateTray();
  if (win) {
    const want = state === "online" ? "app" : state;
    if (want !== view) showView(want);
  }
  pollTimer = setTimeout(poll, POLL_MS);
}

// ---------- notifications ----------
/** @param {status.Alert} a */
function notify(a) {
  if (!notifyOn(a.kind) || !Notification.isSupported()) return;
  // with the app's own chime on, the toast is silent (the page plays the chime)
  const n = new Notification({ title: a.title, body: a.body, icon: appIcon(), silent: a.kind === "finished" || !!config.sound, urgency: a.kind === "needs" ? "critical" : "normal" });
  live.add(n);
  n.on("click", () => { live.delete(n); openSession(a.id); });
  n.on("close", () => live.delete(n));
  n.show();
  log(`notified: ${a.kind}`);
}

// On Windows, toasts from an app that isn't installed need a Start-menu shortcut carrying the app's id
function ensureStartMenuShortcut() {
  const lnk = path.join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs", profile ? `AXA (${profile}).lnk` : "AXA.lnk");
  try {
    const cur = fs.existsSync(lnk) ? shell.readShortcutLink(lnk) : null;
    if (cur && cur.target === exePath()) return;
    shell.writeShortcutLink(lnk, cur ? "replace" : "create", { target: exePath(), appUserModelId: profile ? `${APP_ID}.${profile}` : APP_ID, description: "AXA", icon: exePath(), iconIndex: 0, args: profile ? `--profile=${profile}` : "" });
  } catch { /* notifications may then not show; not fatal */ }
}

// ---------- tray ----------
/** @param {"idle" | "needs" | "working" | "failed" | "offline"} kind @param {number} count */
function trayImage(kind, count) {
  const o = kind === "idle" ? {} : { badge: /** @type {any} */ (kind), count: kind === "offline" ? 0 : count };
  const img = nativeImage.createFromBuffer(iconPng(16, o), { scaleFactor: 1 });
  img.addRepresentation({ scaleFactor: 2, buffer: iconPng(32, o) });
  return img;
}

function createTray() {
  tray = new Tray(trayImage("offline", 0));
  tray.setToolTip("AXA");
  tray.on("click", toggleWindow);
  updateTray();
}

let lastTray = "";
function updateTray() {
  if (!tray) return;
  const kind = status.trayState(counts, state);
  const n = !counts ? 0 : kind === "needs" ? counts.needs : kind === "failed" ? counts.failed : kind === "working" ? counts.working : 0;
  const key = `${kind}:${n}:${status.tooltip(counts, state)}:${sessions.map((s) => `${s.id}=${s.status}`).join(",")}`;
  if (key === lastTray) return;
  lastTray = key;
  tray.setImage(trayImage(kind, n));
  tray.setToolTip(status.tooltip(counts, state));
  const login = app.getLoginItemSettings({ path: exePath(), args: ["--hidden"] }).openAtLogin;
  const needing = sessions.filter((s) => s.alive !== false && status.group(s.status) === "needs");
  /** @type {Electron.MenuItemConstructorOptions[]} */
  const items = [
    { label: status.tooltip(counts, state).replace(/^AXA: /, ""), enabled: false },
    ...(counts && counts.total ? [
      { label: `  Needs you: ${counts.needs}`, enabled: false },
      { label: `  Working: ${counts.working}`, enabled: false },
      { label: `  Idle: ${counts.idle}`, enabled: false },
      ...(counts.failed ? [{ label: `  Failed: ${counts.failed}`, enabled: false }] : []),
    ] : []),
    ...(needing.length ? [{ type: /** @type {const} */ ("separator") }, ...needing.slice(0, 8).map((s) => ({ label: `Open ${status.clip(s.name || s.id, 40)}`, click: () => openSession(s.id) }))] : []),
    { type: "separator" },
    { label: "Open AXA", accelerator: shortcut(), click: showWindow },
    { label: "New chat with AXA", click: () => openSession("commander") },
    { label: "Start AXA when I sign in", type: "checkbox", checked: login, click: (mi) => app.setLoginItemSettings({ openAtLogin: mi.checked, path: exePath(), args: ["--hidden"] }) },
    { label: "Notifications", type: "checkbox", checked: notifyOn("needs"), click: (mi) => { config.notify = { needs: mi.checked, finished: mi.checked, failed: mi.checked }; saveConfig(); } },
    { type: "separator" },
    { label: "Quit AXA", click: () => quitAll("the tray") },
  ];
  tray.setContextMenu(Menu.buildFromTemplate(items));
}

// ---------- global shortcut ----------
const shortcut = () => config.shortcut || "CommandOrControl+Alt+A";
function registerShortcut() {
  try { if (!globalShortcut.register(shortcut(), toggleWindow)) log(`the shortcut ${shortcut()} is taken by another app`); } catch { log("bad shortcut in config.json"); }
}

// ---------- axa:// links ----------
function registerProtocol() {
  if (process.platform === "win32") app.setAsDefaultProtocolClient("axa", exePath(), []);
  else app.setAsDefaultProtocolClient("axa");
}

// ---------- the tour (--tour=<dir>, with a demo hub): screenshots of every view, light and dark ----------
/** @param {string} dir */
async function tour(dir) {
  const wait = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (/** @type {() => boolean} */ ok, ms = 15000) => { const t = Date.now(); while (!ok() && Date.now() - t < ms) await wait(200); return ok(); };
  const js = (/** @type {string} */ code) => win?.webContents.executeJavaScript(code).catch(() => null);
  const page = (/** @type {string} */ call) => js(`window.axaTour && window.axaTour.${call}`);
  /** @param {string} name @param {number} [settle] */
  const shot = async (name, settle = 1500) => {
    await wait(settle);
    const img = await win?.webContents.capturePage();
    if (img) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, `${name}.png`), img.toPNG()); log(`tour: ${name}`); }
  };
  const openId = async (/** @type {string} */ id) => { send("axa:open-session", id); await wait(700); };
  const pause = (/** @type {number} */ ms) => fetch(`${hub}/__demo/pause`, { method: "POST", headers: { cookie: `axa_token=${token}`, "content-type": "application/json" }, body: JSON.stringify({ ms }) }).catch(() => {});
  try {
    win?.setSize(1440, 900);
    // --perf: long tasks (> 50 ms) while the panel toggles and sessions switch, to <dir>/perf.json
    if (flag("perf")) {
      await until(() => pageReady && state === "online", 30000); await wait(1500);
      const r = await js(`window.axaTour.perfTrace(["t2", "t3", "commander", "t5", "t2", "t7"])`);
      fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "perf.json"), JSON.stringify(r, null, 2));
      log(`tour: perf ${r ? `${r.long.length} long task(s) in ${r.steps} steps` : "failed"}`);
      if (flag("perf") === "only") return;
    }
    for (const theme of /** @type {const} */ (["light", "dark"])) {
      nativeTheme.themeSource = theme;
      if (!(await until(() => pageReady && state === "online", 30000))) { log("tour: the hub never came up"); await shot(`0-not-online-${theme}`); continue; }
      await wait(1200);
      await page("setPanel(false)");
      await openId("commander"); await shot(`01-commander-${theme}`);
      await openId("t2"); await js(`document.querySelectorAll("details.steps")[1]?.setAttribute("open", "")`); await shot(`02-session-${theme}`);
      await openId("t3"); await shot(`03-needs-you-card-${theme}`);
      await openId("t7"); await page(`decline("t7")`); await js(`(() => { const t = document.getElementById("decline-reason"); if (t) t.value = "Wait until billing's fix is on main, then push."; })()`); await shot(`04-needs-you-decline-${theme}`);
      await openId("inbox"); await shot(`05-needs-you-inbox-${theme}`);
      await openId("t2"); await page("width(560)"); await page("setPanel(true)"); await page(`tab("overview")`); await shot(`06-panel-overview-${theme}`);
      await page(`diffMode("unified")`); await page(`tab("changes")`); await shot(`07-panel-changes-${theme}`);
      await page("width(760)"); await page(`diffMode("split")`); await shot(`08-panel-changes-split-${theme}`);
      await page(`diffMode("unified")`); await page("width(560)");
      await page(`tab("terminal")`); await shot(`09-panel-terminal-${theme}`);
      await page(`tab("usage")`); await shot(`10-panel-usage-${theme}`);
      await openId("t3"); await page(`tab("screenshots")`); await shot(`11-panel-screenshots-${theme}`, 2200);
      await page("compare()"); await shot(`12-screenshots-compare-${theme}`, 1800); await page("closeLightbox()");
      await page("width(640)"); await page(`tab("artifacts")`); await page("artifact(null)"); await shot(`13-panel-artifacts-${theme}`);
      await js(`document.querySelector('[data-artifact$="release-notes.html"]')?.click()`); await shot(`14-artifact-html-preview-${theme}`, 2200);
      await js(`document.querySelector('[data-artifact-back]')?.click()`); await wait(500);
      await js(`document.querySelector('[data-artifact$="CHANGELOG.md"]')?.click()`); await shot(`15-artifact-markdown-preview-${theme}`, 1800);
      await page("artifact(null)");
      await page(`tab("previews")`); await shot(`16-panel-previews-${theme}`, 2600);
      await js(`document.querySelector('#preview-width [data-width="phone"]')?.click()`); await shot(`25-preview-phone-width-${theme}`, 1200);
      await js(`document.querySelector('#preview-width [data-width="desktop"]')?.click()`);
      await page("width(560)");
      await openId("t4"); await page(`tab("screenshots")`); await shot(`17-panel-empty-state-${theme}`);
      // the team overview: the commander's default tab, then filtered to one project
      await openId("commander"); await page("width(600)"); await shot(`23-team-overview-${theme}`, 2200);
      await js(`(() => { const s = document.getElementById("team-project"); if (s) { s.value = "api-server"; s.dispatchEvent(new Event("change", { bubbles: true })); } })()`); await shot(`24-team-filtered-${theme}`, 900);
      await js(`(() => { const s = document.getElementById("team-project"); if (s) { s.value = ""; s.dispatchEvent(new Event("change", { bubbles: true })); } })()`);
      await page("width(560)");
      await page("setPanel(false)");
      await openId("t2"); await js(`(() => { const i = document.getElementById("input"); i.value = "When the suite is green, open the pull request and ask Sam to review."; document.getElementById("composer").requestSubmit(); i.value = "Also add the limits to the API docs."; document.getElementById("composer").requestSubmit(); })()`);
      await shot(`19-queued-messages-${theme}`);
      await js(`localStorage.removeItem("axa.queue")`);
      await openId("t5"); await wait(1500); await js(`document.getElementById("model-btn").click()`); await shot(`20-model-menu-${theme}`, 1200);
      await js(`document.querySelector('#model-menu [data-model="claude-opus-5-5"]')?.click()`); await shot(`21-model-switching-${theme}`, 400);
      await wait(9000); await shot(`22-model-switched-${theme}`, 200);
      await page("setPanel(false)");
      // the daemon "goes down" (the demo hub's pause), then comes back
      await pause(9000);
      if (await until(() => view === "offline", 20000)) await shot(`18-daemon-down-${theme}`, 600);
      await until(() => view === "app" && pageReady && state === "online", 30000);
    }
  } finally {
    quitAll("the tour");
  }
}

// ---------- quitting: every process, timer, stream and child goes ----------
const keepInTray = () => config.keepInTray !== false;
/** @param {string} why */
function quitAll(why) {
  if (quitting) return;
  log(`quit (${why})`);
  quitting = true;
  stopEverything();
  app.quit();
  // whatever still holds on (a stuck request, a renderer that won't unload), AXA is gone in 3 s
  setTimeout(() => app.exit(0), 3000).unref();
}
function stopEverything() {
  if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
  if (stopEvents) { stopEvents(); stopEvents = null; }
  hubApi.killChildren();
  for (const n of live) { try { n.close(); } catch { /* gone */ } }
  live.clear();
  try { globalShortcut.unregisterAll(); } catch { /* not ready */ }
  if (tray) { tray.destroy(); tray = null; }
  // a launch from now on starts a fresh AXA instead of handing over to this one
  try { fs.writeFileSync(quittingNote(), String(process.pid)); } catch { /* fine */ }
  app.releaseSingleInstanceLock();
  for (const w of BrowserWindow.getAllWindows()) w.destroy();
}
/**
 * The installer (and the uninstaller) asks a running AXA to quit before it replaces the files: it writes
 * <userData>/quit-request, waits, and only then forces the rest. A stale request is cleared on start.
 */
function watchQuitRequest() {
  const dir = app.getPath("userData"), file = path.join(dir, "quit-request");
  try { fs.rmSync(file, { force: true }); } catch { /* none */ }
  const check = () => { if (!quitting && fs.existsSync(file)) { try { fs.rmSync(file, { force: true }); } catch { /* fine */ } quitAll("an update is being installed"); } };
  try { fs.mkdirSync(dir, { recursive: true }); fs.watch(dir, (_e, name) => { if (name === "quit-request") check(); }).unref(); } catch { /* the poll checks too */ }
  setInterval(check, 1500).unref();
}
/** The first close: say where AXA went. */
function trayHint() {
  const body = "AXA is still running in the tray, so it can tell you when something needs you. To quit, use Quit AXA in the tray or the AXA menu. You can change this in Settings.";
  if (process.platform === "win32" && tray) tray.displayBalloon({ title: "AXA keeps running", content: body, iconType: "info", noSound: true });
  else if (Notification.isSupported()) new Notification({ title: "AXA keeps running", body, silent: true }).show();
}
// the window's menu (Alt shows it): Quit AXA lives here too
function setMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: "AXA", submenu: [
      { label: "New chat", accelerator: "CommandOrControl+N", click: () => openSession("commander") },
      { type: "separator" },
      { label: "Close window", accelerator: "CommandOrControl+W", click: () => win?.close() },
      { label: "Quit AXA", accelerator: "CommandOrControl+Q", click: () => quitAll("the window menu") },
    ] },
    { label: "Edit", submenu: [{ role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }] },
    { label: "View", submenu: [{ role: "reload" }, { role: "toggleDevTools" }, { type: "separator" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }] },
  ]));
}
app.on("before-quit", () => { if (!quitting) { quitting = true; log("quit (system)"); stopEverything(); setTimeout(() => app.exit(0), 3000).unref(); } });
app.on("will-quit", () => { try { globalShortcut.unregisterAll(); } catch { /* fine */ } });
app.on("window-all-closed", () => { if (quitting) app.quit(); /* else: stay in the tray */ });

