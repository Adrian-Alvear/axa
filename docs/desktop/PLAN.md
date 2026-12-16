# AXA desktop: plan

A side project: AXA as a native desktop app for Windows and macOS, connecting to the AXA daemon that
already runs (in WSL on Windows). The UI design is in [DESIGN.md](DESIGN.md).

## What Claude's desktop app offers (for reference)

From https://claude.com/download and the Help Center article "Installing Claude Desktop":
- macOS (universal DMG; PKG for enterprise), Windows 10+ (x64 setup, Microsoft Store; MSIX for
  enterprise), Linux beta (apt / .deb). macOS 13+.
- Quick entry from anywhere in the system (a global shortcut), its own window and icon.
- Auto-update with Stable / Latest channels, and Check for Updates in the menu. No self-update on Linux
  or in the Store build.
- Desktop extensions (local MCP servers, one-click install, signed, secrets kept encrypted), connectors,
  Claude in Chrome, Claude Code and Cowork inside the app, dictation.
- Enterprise: SSO, admin-controlled versions and extensions.

What AXA takes from it is the shape: a real app with its own window, icon, tray and shortcut,
notifications, a chat-first layout, updates. It keeps AXA's own identity (DESIGN.md).

## What AXA's app offers

- A real window called AXA with AXA's icon. The main view is the conversation UI (DESIGN.md): sidebar of
  projects and sessions, the commander as a chat, transcripts, needs-you cards, composer.
- A tray / menu-bar icon with a status badge and counts (needs you, working, idle, failed), a menu with
  the sessions that need you, Open AXA, New chat, Launch at login, Notifications, Quit.
- Native notifications for "needs you", finished and failed. Clicking one opens that conversation.
- A global shortcut to show or hide the app (Ctrl+Alt+A, configurable).
- Launch at login (starts hidden in the tray), single instance, `axa://session/<id>` deep links.
- A clear page when the daemon is down or the console key can't be read, which retries on its own.
- Installers: Windows (NSIS installer, plus a portable .exe), macOS .dmg. Auto-update later.

## Architecture: Electron

Recommended: **Electron** (chosen for Phase 1).

| | Electron | Tauri |
|---|---|---|
| Size | ~100 MB portable .exe (Chromium included) | ~5–10 MB (uses WebView2 / WKWebView) |
| Build for Windows from WSL | Works today, no wine: electron-builder packs the portable/NSIS target on Linux. The icon and version info are written with `resedit` (pure JS). Done in this branch. | Cross-compiling Rust to `x86_64-pc-windows-msvc` from Linux needs `cargo-xwin` and the MSVC SDK. Workable but fiddly; the NSIS bundling from Linux is experimental. Building on Windows itself means a Rust toolchain there. |
| Notifications | Built in on Windows (toasts, with a Start-menu shortcut carrying the app id), macOS, Linux; click events work | Plugin; click handling on Windows is limited |
| Tray, global shortcut, login item, deep links, single instance | All built in | All available as plugins |
| Rendering | Same Chromium everywhere (what we test is what runs) | WebView2 on Windows, WebKit on macOS: two engines to test |
| Code | JavaScript, like the rest of AXA | Rust core + JS UI |

Electron's cost is size and memory. Here, a reliable WSL-to-Windows build, native notifications with
click-to-open, one rendering engine and a single language matter more. Tauri stays an option for later
if size becomes the problem; the UI is plain HTML/JS and would move over.

## How the Windows app reaches the daemon in WSL

- The daemon listens on `127.0.0.1:4747` inside WSL. WSL2's localhost forwarding (on by default;
  mirrored networking works too) makes it `http://localhost:4747` on Windows. Verified: the Windows app
  reached a hub in WSL this way.
- The hub accepts only `Host: localhost:<port>` / `127.0.0.1:<port>` and a token cookie, so nothing else
  on the network can use it. The app refuses any hub URL that isn't `http://localhost` or
  `http://127.0.0.1`.

## The console token: recommended approach

Options:
1. **Read it through `\\wsl.localhost\<distro>\home\<user>\.axa\console-token`** (Phase 1). The app
   asks `wsl.exe` for the distro name and `$HOME` (not secret), then reads the file. Only the Windows
   user who owns the WSL distro can open that share. The token stays in the app's memory and is sent
   only as a cookie to localhost. It is never written to disk, a log or a URL.
2. **A one-time pairing code** (Phase 2, recommended for the long run). `axa pair` shows a short code;
   the app sends it once to `POST /api/pair` and gets its own device token. The app keeps that token
   in the OS keychain (Electron `safeStorage`: DPAPI on Windows, Keychain on macOS). The hub can revoke
   it, and it never shares the main console key. This is the safest option: least privilege, revocable,
   no cross-OS file reads. It needs a small hub change.

Phase 1 uses option 1 because it needs no hub change. It is safe for a single-user machine, and the
read is the same one the user's own shell can do.

## Security

- Loopback only. The app never listens on a port, and never talks to a non-loopback address
  (except opening http(s) links in the user's browser when clicked).
- The token is never logged (the app's log, `%APPDATA%\AXA\axa-desktop.log`, has state changes only),
  never put in a URL, and never given to a page. The UI pages are local files with a strict CSP,
  sandboxed, with context isolation. The bridge has a read allowlist and three checked write actions.
- Answering prompts stays the user's: the app does it only on a click (or a number key) in the
  needs-you card.
- Navigation away from the app's pages is blocked; new windows are denied.
- Permissions (camera, mic, location…) are denied. Phase 2: sign the Windows and macOS builds.

## Phases

1. **Done**: Electron shell. Portable AXA.exe built from WSL with AXA's icon; tray with counts;
   notifications; single instance; shortcut; login item; deep links; daemon-down page; token handling.
   v0 wrapped the web console. **v1 (now)** is the chat-first UI (DESIGN.md), built against a demo hub,
   with typecheck, lint, tests and a screenshot tour.
2. **Next**: the hub additions in DESIGN.md (full transcript, streaming, desktop client id, pairing,
   one source of toasts, attachments); try v1 against the live hub; a watch-only live terminal; an
   NSIS installer with Start-menu entry and uninstaller; a signed build.
3. **macOS**: .dmg (built on a Mac or in CI), a menu-bar icon (template image), Keychain, notarization.
   The hub runs locally there, so no WSL step.
4. **Auto-update** (electron-updater with a private feed or GitHub releases), release channels,
   crash reports (opt-in).
