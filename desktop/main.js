// AXA desktop: a calm, chat-first window onto the AXA hub. A sidebar of projects and sessions, the commander
// as a chat, every session's transcript, "needs you" requests answered in place; plus a tray icon with session
// counts, native notifications (needs you / finished / failed; click opens that session), a global shortcut,
// launch at login, one instance, axa://session/<id> links, and a clear screen when the daemon is down.
//
// The app's pages are its own (pages/, loaded from disk); they never talk to the network. The main process is
// the only client of the hub, on loopback only, through lib/bridge.js's allowlist. The console token is read
// from the user's own AXA home (in WSL, through \\wsl.localhost), kept in memory, and never logged or put in a URL.
"use strict";

const { app, BrowserWindow, Menu, Notification, Tray, globalShortcut, ipcMain, nativeImage, nativeTheme, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const hubApi = require("./lib/hub.js");
const status = require("./lib/status.js");
const { iconPng } = require("./lib/icons.js");
const { createBridge, followEvents } = require("./lib/bridge.js");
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
if (process.platform === "win32") app.setAppUserModelId(profile ? `${APP_ID}.${profile}` : APP_ID);

// ---------- settings: <userData>/config.json ----------
/** @type {{ url?: string, tokenFile?: string, shortcut?: string, theme?: "system" | "light" | "dark", notify?: { needs?: boolean, finished?: boolean, failed?: boolean } }} */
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
  Menu.setApplicationMenu(null);
  wireIpc();
  await findToken();
  createTray();
  if (!process.argv.includes("--hidden")) createWindow();
  if (!tourDir) registerShortcut();
  log(`started (hub ${hub}${profile ? `, profile ${profile}` : ""}${tourDir ? ", tour" : ""})`);
  const link = linkInArgs(process.argv);
  if (link) handleLink(link);
  if (process.platform === "win32" && !tourDir) ensureStartMenuShortcut();
  poll();
  if (tourDir) tour(tourDir);
}

// ---------- the token ----------
async function findToken() {
  const wsl = process.platform === "win32" && !flag("token-file") ? await hubApi.findWsl() : null;
  const files = hubApi.tokenCandidates({ config: { tokenFile: flag("token-file") || config.tokenFile }, wsl });
  token = hubApi.readToken(files);
  log(token ? "console key found" : `console key not found (looked in ${files.length} place${files.length === 1 ? "" : "s"})`);
}

// ---------- the page's requests (only from the app's own pages) ----------
function wireIpc() {
  const ours = (/** @type {Electron.IpcMainInvokeEvent | Electron.IpcMainEvent} */ e) => {
    const url = e.senderFrame?.url || "";
    try { return url.startsWith("file:") && path.resolve(decodeURIComponent(new URL(url).pathname).replace(/^\/([A-Za-z]:)/, "$1")).startsWith(PAGES); } catch { return false; }
  };
  const deny = { ok: false, status: 403, error: "not allowed" };
  ipcMain.handle("axa:get", (e, p) => (ours(e) ? bridge.get(p) : deny));
  ipcMain.handle("axa:send", async (e, id, text) => { if (!ours(e)) return deny; const r = await bridge.send(id, text); log(`sent a message to ${id}: ${r.ok ? "ok" : r.status}`); setTimeout(poll, 300); return r; });
  ipcMain.handle("axa:answer", async (e, id, n, label) => { if (!ours(e)) return deny; const r = await bridge.answer(id, n, label); log(`answered ${id} with option ${n}: ${r.ok ? "ok" : r.status}`); setTimeout(poll, 300); return r; });
  ipcMain.handle("axa:start", async (e, o) => { if (!ours(e)) return deny; const r = await bridge.start(o); log(`start ${o && o.mode}: ${r.ok ? "ok" : r.status}`); setTimeout(poll, 300); return r; });
  ipcMain.handle("axa:settings", (e, patch) => {
    if (!ours(e)) return {};
    if (patch && typeof patch === "object") {
      if (["system", "light", "dark"].includes(patch.theme)) { config.theme = patch.theme; nativeTheme.themeSource = patch.theme; }
      if (typeof patch.notify === "boolean") config.notify = { needs: patch.notify, finished: patch.notify, failed: patch.notify };
      if (typeof patch.login === "boolean") app.setLoginItemSettings({ openAtLogin: patch.login, path: exePath(), args: ["--hidden"] });
      saveConfig(); lastTray = ""; updateTray();
    }
    return settingsView();
  });
  ipcMain.on("axa:focus", () => { /* (the hub's focus gate could use this: DESIGN.md) */ });
  ipcMain.on("axa:open-external", (e, url) => { if (ours(e)) openOutside(String(url)); });
  ipcMain.on("axa:retry", () => { failures = 0; poll(); });
}
const settingsView = () => ({ theme: config.theme || "system", notify: notifyOn("needs") || (!!tourDir && config.notify?.needs !== false), login: app.getLoginItemSettings({ path: exePath(), args: ["--hidden"] }).openAtLogin, shortcut: shortcut(), hub });

// ---------- the window ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 720, minHeight: 500, show: false, title: "AXA", icon: appIcon(),
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#0e1419" : "#f6f8fa", autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true, offscreen: !!tourDir },
  });
  win.on("page-title-updated", (e) => e.preventDefault());
  if (!tourDir) win.once("ready-to-show", () => win?.show());
  // closing the window keeps AXA in the tray (Quit is in the tray menu)
  win.on("close", (e) => { if (!quitting) { e.preventDefault(); win?.hide(); } });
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
  if (view === null) showView(state === "online" ? "app" : state);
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
  else win.loadFile(path.join(PAGES, "status.html"), { query: { state: v, hub } }).catch(() => {});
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
  let r = await hubApi.readSessions(hub, token);
  // the key may appear later (AXA started after the app) or change: look again before calling it locked
  if (r.state === "locked") { await findToken(); r = await hubApi.readSessions(hub, token); }
  failures = r.state === "online" ? 0 : failures + 1;
  // one missed poll (the daemon restarting) doesn't swap the page out
  const next = r.state === "online" ? "online" : failures >= 2 || view !== "app" ? r.state : state;
  if (next !== state) log(`hub: ${next}${r.state !== "online" ? ` (${r.reason})` : ""}`);
  const changed = next !== state;
  state = next;
  if (r.state === "online") {
    sessions = r.sessions;
    counts = status.countSessions(sessions);
    const { alerts, next: n } = status.diffAlerts(seen, sessions);
    seen = n;
    for (const a of alerts) notify(a);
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
    { label: "New chat with AXA", click: () => openSession("commander") },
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
  if (process.platform === "win32") app.setAsDefaultProtocolClient("axa", exePath(), []);
  else app.setAsDefaultProtocolClient("axa");
}

// ---------- the tour (--tour=<dir>, with a demo hub): screenshots of the main views ----------
/** @param {string} dir */
async function tour(dir) {
  const wait = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (/** @type {() => boolean} */ ok, ms = 15000) => { const t = Date.now(); while (!ok() && Date.now() - t < ms) await wait(200); return ok(); };
  const js = (/** @type {string} */ code) => win?.webContents.executeJavaScript(code).catch(() => null);
  const shot = async (/** @type {string} */ name) => {
    await wait(1600);
    const img = await win?.webContents.capturePage();
    if (img) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, `${name}.png`), img.toPNG()); log(`tour: ${name}`); }
  };
  const openId = (/** @type {string} */ id) => send("axa:open-session", id);
  try {
    nativeTheme.themeSource = "light";
    if (!(await until(() => pageReady && state === "online"))) { log("tour: the hub never came up"); await shot("0-not-online"); }
    await shot("1-commander-light");
    openId("t2"); await wait(800);
    await js(`document.querySelectorAll("details.steps")[0]?.setAttribute("open", "")`);
    await shot("2-session-transcript-light");
    openId("t3"); await shot("3-needs-you-light");
    nativeTheme.themeSource = "dark";
    openId("t3"); await shot("4-needs-you-dark");
    openId("t2"); await wait(600); await js(`document.getElementById("panel-btn").click()`); await shot("5-session-changes-dark");
    await js(`document.getElementById("panel-btn").click()`);
    openId("commander"); await wait(600);
    await js(`(() => { const i = document.getElementById("input"); i.value = "Yes, start a fix session for billing."; i.dispatchEvent(new Event("input")); document.getElementById("send").click(); })()`);
    await wait(4200); await shot("6-commander-reply-dark");
    // the daemon "goes down" (the demo hub's pause), then comes back
    await fetch(`${hub}/__demo/pause`, { method: "POST", headers: { cookie: `axa_token=${token}`, "content-type": "application/json" }, body: JSON.stringify({ ms: 14000 }) }).catch(() => {});
    if (await until(() => view === "offline", 20000)) await shot("7-daemon-down-dark");
    nativeTheme.themeSource = "light";
    await wait(400); await shot("8-daemon-down-light");
  } finally {
    quitting = true; app.quit();
  }
}

app.on("before-quit", () => { quitting = true; });
app.on("will-quit", () => globalShortcut.unregisterAll());
app.on("window-all-closed", () => { /* stay in the tray */ });

