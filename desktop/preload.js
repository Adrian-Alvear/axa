// The one thing pages may ask of the app: "retry now" (the daemon-down page's button). Nothing else crosses over.
"use strict";
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("axaDesktop", { retry: () => ipcRenderer.send("axa:retry") });
