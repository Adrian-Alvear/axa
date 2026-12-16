// What the app's own pages may ask of the main process. No token, no Node, no general network access:
// reads go through an allowlist in lib/bridge.js, and every write is one of three named actions.
"use strict";
const { contextBridge, ipcRenderer } = require("electron");

/** @param {string} ch */
const on = (ch) => (/** @type {(v: any) => void} */ cb) => { ipcRenderer.on(ch, (_e, v) => cb(v)); };

contextBridge.exposeInMainWorld("axa", {
  get: (/** @type {string} */ path) => ipcRenderer.invoke("axa:get", path),
  send: (/** @type {string} */ id, /** @type {string} */ text) => ipcRenderer.invoke("axa:send", id, text),
  answer: (/** @type {string} */ id, /** @type {number} */ n, /** @type {string} */ label) => ipcRenderer.invoke("axa:answer", id, n, label),
  start: (/** @type {any} */ o) => ipcRenderer.invoke("axa:start", o),
  focus: (/** @type {string} */ id) => ipcRenderer.send("axa:focus", id),
  openExternal: (/** @type {string} */ url) => ipcRenderer.send("axa:open-external", url),
  getSettings: () => ipcRenderer.invoke("axa:settings"),
  setSettings: (/** @type {any} */ patch) => ipcRenderer.invoke("axa:settings", patch),
  onSessions: on("axa:sessions"),
  onState: on("axa:state"),
  onEvent: on("axa:event"),
  onHistory: on("axa:history"),
  onOpenSession: on("axa:open-session"),
});
// the daemon-down page's button
contextBridge.exposeInMainWorld("axaDesktop", { retry: () => ipcRenderer.send("axa:retry") });
