// AXA desktop (Phase 1 prototype): the AXA web console in its own window, a tray icon with session counts,
// native notifications (needs you / finished / failed; click opens that session), a global shortcut, launch at
// login, one instance, axa://session/<id> links, and a clear screen when the daemon is down.
//
// It only ever talks to the hub on loopback (localhost / 127.0.0.1). The console token is read from the user's
// own AXA home (in WSL, through \\wsl.localhost), kept in memory, given to the page as an HttpOnly cookie,
// and never logged or put in a URL.
"use strict";

const { app, BrowserWindow, Menu, Notification, Tray, globalShortcut, ipcMain, nativeImage, session, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const hubApi = require("./lib/hub.js");
const status = require("./lib/status.js");
const { iconPng } = require("./lib/icons.js");
const { linkInArgs, openSessionScript, parseLink } = require("./lib/deeplink.js");

const APP_ID = "dev.axa.desktop";
const POLL_MS = 3000;
const flag = (/** @type {string} */ name) => { const a = process.argv.find((x) => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : undefined; };

// A separate profile (--profile=demo) runs beside the real app: its own settings and its own single-instance lock
const profile = flag("profile");
// --path=/?demo opens the console at another page of the hub (same origin only)
const startPath = /^\/[\w?=&.-]*$/.test(flag("path") || "") ? flag("path") : "/";
if (profile && /^[\w-]{1,32}$/.test(profile)) app.setPath("userData", path.join(app.getPath("appData"), `AXA-${profile}`));
app.setName("AXA");
if (process.platform === "win32") app.setAppUserModelId(profile ? `${APP_ID}.${profile}` : APP_ID);

// ---------- settings: <userData>/config.json ----------
/** @type {{ url?: string, tokenFile?: string, shortcut?: string, notify?: { needs?: boolean, finished?: boolean, failed?: boolean } }} */
let config = {};
const configFile = () => path.join(app.getPath("userData"), "config.json");
function loadConfig() {
  try { config = JSON.parse(fs.readFileSync(configFile(), "utf8")) || {}; } catch { config = {}; }
}
function saveConfig() {
  try { fs.mkdirSync(path.dirname(configFile()), { recursive: true }); fs.writeFileSync(configFile(), JSON.stringify(config, null, 2)); } catch { /* not fatal */ }
}
const notifyOn = (/** @type {"needs" | "finished" | "failed"} */ k) => config.notify?.[k] !== false;

// ---------- one instance ----------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (_e, argv) => {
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
let hub = hubApi.DEFAULT_URL, token = "";
/** @type {"console" | "offline" | "locked" | null} */ let view = null;
/** @type {status.Counts | null} */ let counts = null;
/** @type {"online" | "offline" | "locked"} */ let state = "offline";
/** @type {Map<string, string> | null} */ let seen = null;
/** @type {any[]} */ let sessions = [];
let pendingSession = "", quitting = false, failures = 0, pollTimer = /** @type {NodeJS.Timeout | null} */ (null);
const live = new Set(); // shown notifications (kept referenced so their click still works)
// what happened, to the console and <userData>/axa-desktop.log (state changes only; never the token)
const log = (/** @type {string} */ msg) => {
  const line = `${new Date().toISOString()} ${msg}`;
  console.log(`[axa-desktop] ${line}`);
  try { fs.appendFileSync(path.join(app.getPath("userData"), "axa-desktop.log"), line + "\n"); } catch { /* not fatal */ }
};

const exePath = () => process.env.PORTABLE_EXECUTABLE_FILE || process.execPath; // the portable .exe, not its unpacked copy
const appIcon = () => nativeImage.createFromPath(path.join(__dirname, "build", process.platform === "win32" ? "icon.ico" : "icon.png"));

async function start() {
  loadConfig();
  const url = hubApi.hubUrl(flag("hub") || config.url);
  if (!url) { log("the hub URL must be http://localhost:<port> or http://127.0.0.1:<port>; using the default"); }
  hub = url || hubApi.DEFAULT_URL;
  registerProtocol();
  Menu.setApplicationMenu(null);
  lockDownSession();
  await findToken();
  createTray();
  if (!process.argv.includes("--hidden")) createWindow();
  registerShortcut();
  ipcMain.on("axa:retry", () => { failures = 0; poll(); });
  log(`started (hub ${hub}${profile ? `, profile ${profile}` : ""})`);
  const link = linkInArgs(process.argv);
  if (link) handleLink(link);
  if (process.platform === "win32") ensureStartMenuShortcut();
  poll();
}

// ---------- the token ----------
async function findToken() {
  const wsl = process.platform === "win32" && !flag("token-file") ? await hubApi.findWsl() : null;
  const files = hubApi.tokenCandidates({ config: { tokenFile: flag("token-file") || config.tokenFile }, wsl });
  token = hubApi.readToken(files);
  log(token ? "console key found" : `console key not found (looked in ${files.length} place${files.length === 1 ? "" : "s"})`);
  if (token) {
    await session.defaultSession.cookies.set({ url: hub, name: "axa_token", value: token, httpOnly: true, sameSite: "strict", expirationDate: Math.floor(Date.now() / 1000) + 30 * 86400 }).catch(() => {});
  }
}

// ---------- the window ----------
function lockDownSession() {
  const s = session.defaultSession;
  // the console needs the clipboard (copy/paste in terminals); nothing else (no camera, mic, location, notifications: the app does those natively)
  s.setPermissionRequestHandler((wc, perm, cb) => cb(hubApi.isHubPage(wc.getURL(), hub) && ["clipboard-read", "clipboard-sanitized-write", "fullscreen"].includes(perm)));
  s.setPermissionCheckHandler((wc, perm) => !!wc && hubApi.isHubPage(wc.getURL(), hub) && ["clipboard-read", "clipboard-sanitized-write", "fullscreen"].includes(perm));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 760, minHeight: 520, show: false, title: "AXA", icon: appIcon(),
    backgroundColor: "#04070b", autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  win.on("page-title-updated", (e) => e.preventDefault());
  win.once("ready-to-show", () => win?.show());
  // closing the window keeps AXA in the tray (Quit is in the tray menu)
  win.on("close", (e) => { if (!quitting) { e.preventDefault(); win?.hide(); } });
  win.on("closed", () => { win = null; view = null; });
  const wc = win.webContents;
  wc.setWindowOpenHandler(({ url }) => { openOutside(url); return { action: "deny" }; });
  wc.on("will-navigate", (e, url) => { if (!hubApi.isHubPage(url, hub) && !url.startsWith("file:")) { e.preventDefault(); openOutside(url); } });
  wc.on("did-finish-load", () => {
    if (view === "console" && pendingSession) { const id = pendingSession; pendingSession = ""; setTimeout(() => openInPage(id), 1200); }
    capture();
  });
  if (view === null) showView(state === "online" ? "console" : state);
}

/** Links out of the console (docs, PRs) open in the user's browser; only http(s). @param {string} url */
function openOutside(url) {
  try { if (["http:", "https:"].includes(new URL(url).protocol)) shell.openExternal(url); } catch { /* ignore */ }
}

/** @param {"console" | "offline" | "locked"} v */
function showView(v) {
  if (!win) return;
  view = v;
  if (v === "console") win.loadURL(`${hub}${startPath}`).catch(() => {});
  else win.loadFile(path.join(__dirname, "pages", "status.html"), { query: { state: v, hub } }).catch(() => {});
}

function showWindow() {
  if (!win) createWindow();
  if (!win) return;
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
  if (view === "console" && win && !win.webContents.isLoading()) openInPage(id);
  else pendingSession = id;
}
/** @param {string} id */
function openInPage(id) {
  win?.webContents.executeJavaScript(openSessionScript(id)).then((ok) => { if (!ok) log("couldn't open that session (it may have closed)"); }).catch(() => {});
}

/** @param {string} link */
function handleLink(link) {
  const id = parseLink(link);
  if (id === null) { showWindow(); return; }
  if (id) openSession(id); else showWindow();
}

// ---------- polling the hub ----------
async function poll() {
  if (pollTimer) clearTimeout(pollTimer);
  let r = await hubApi.readSessions(hub, token);
  // the key may appear later (AXA started after the app) or change: look again before calling it locked
  if (r.state === "locked") { await findToken(); r = await hubApi.readSessions(hub, token); }
  failures = r.state === "online" ? 0 : failures + 1;
  // one missed poll (the daemon restarting) doesn't swap the page out
  const next = r.state === "online" ? "online" : failures >= 2 || view !== "console" ? r.state : state;
  if (next !== state) log(`hub: ${next}${r.state !== "online" ? ` (${r.reason})` : ""}`);
  state = next;
  if (r.state === "online") {
    sessions = r.sessions;
    counts = status.countSessions(sessions);
    const { alerts, next: n } = status.diffAlerts(seen, sessions);
    seen = n;
    for (const a of alerts) notify(a);
  } else if (state !== "online") {
    counts = null;
  }
  updateTray();
  if (win) {
    const want = state === "online" ? "console" : state;
    if (want !== view) showView(want);
  }
  pollTimer = setTimeout(poll, POLL_MS);
}

// ---------- notifications ----------
/** @param {status.Alert} a */
function notify(a) {
  if (!notifyOn(a.kind) || !Notification.isSupported()) return;
  const n = new Notification({ title: a.title, body: a.body, icon: appIcon(), silent: a.kind === "finished", urgency: a.kind === "needs" ? "critical" : "normal" });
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
    { label: "Launch at login", type: "checkbox", checked: login, click: (mi) => app.setLoginItemSettings({ openAtLogin: mi.checked, path: exePath(), args: ["--hidden"] }) },
    { label: "Notifications", type: "checkbox", checked: notifyOn("needs"), click: (mi) => { config.notify = { needs: mi.checked, finished: mi.checked, failed: mi.checked }; saveConfig(); } },
    { type: "separator" },
    { label: "Quit AXA", click: () => { quitting = true; app.quit(); } },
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
  if (profile) return; // a side profile (a demo) doesn't take axa:// links from the real app
  if (process.platform === "win32") app.setAsDefaultProtocolClient("axa", exePath(), profile ? [`--profile=${profile}`] : []);
  else app.setAsDefaultProtocolClient("axa");
}

// ---------- --capture=<dir>: the window as PNGs, for the docs and the scripted check ----------
const captureDir = flag("capture");
function capture() {
  if (!captureDir || !win) return;
  const v = view;
  setTimeout(() => {
    win?.webContents.capturePage().then((img) => {
      try { fs.mkdirSync(captureDir, { recursive: true }); fs.writeFileSync(path.join(captureDir, `window-${v}.png`), img.toPNG()); log(`captured ${v}`); } catch { /* ignore */ }
    }).catch(() => {});
  }, 4000);
}

app.on("before-quit", () => { quitting = true; });
app.on("will-quit", () => globalShortcut.unregisterAll());
app.on("window-all-closed", () => { /* stay in the tray */ });
