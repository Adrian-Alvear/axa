# AXA desktop: design

A calm, chat-first desktop app for AXA. It follows the layout people know from desktop chat apps:
a sidebar of conversations, one conversation in the middle, a composer at the bottom, and a side panel
for details. It uses AXA's own name, logo, colours and words. It replaced prototype v0, which put the
AXA web console in a window (commit "Desktop: prototype v0 (console wrapper)").

**v2** (this version) adds:
- a redesigned **Needs you** experience: a plain-words card, risk levels, AXA's recommendation, and a
  global inbox;
- a **richer right panel** with seven tabs;
- a **neutral graphite palette**, light and dark;
- a **new logo**, picked from three options.

All screenshots were made with the demo hub (`desktop/scripts/demo-hub.js`) by `AXA.exe --tour`.
None of them uses the live daemon. Every view exists in light and dark: `shots/v2/<nn>-<view>-light.png`
and `-dark.png`.

| | |
|---|---|
| ![Commander, dark](shots/v2/01-commander-dark.png) | ![A session, light](shots/v2/02-session-light.png) |
| ![Needs you card, light](shots/v2/03-needs-you-card-light.png) | ![Decline with a reason, light](shots/v2/04-needs-you-decline-light.png) |
| ![Needs you inbox, dark](shots/v2/05-needs-you-inbox-dark.png) | ![Overview, light](shots/v2/06-panel-overview-light.png) |
| ![Changes, light](shots/v2/07-panel-changes-light.png) | ![Changes split, dark](shots/v2/08-panel-changes-split-dark.png) |
| ![Screenshots, light](shots/v2/11-panel-screenshots-light.png) | ![Before and after, dark](shots/v2/12-screenshots-compare-dark.png) |
| ![Artifacts, light](shots/v2/13-panel-artifacts-light.png) | ![HTML artifact, dark](shots/v2/14-artifact-html-preview-dark.png) |
| ![Previews, dark](shots/v2/16-panel-previews-dark.png) | ![Usage, dark](shots/v2/10-panel-usage-dark.png) |
| ![Terminal, light](shots/v2/09-panel-terminal-light.png) | ![Empty state, dark](shots/v2/17-panel-empty-state-dark.png) |
| ![Daemon down, light](shots/v2/18-daemon-down-light.png) | ![Logo options](shots/v2/00-logo-options.png) |

v1's screenshots are still in `shots/`.

## Layout

**Left sidebar** (268 px, hidden with Ctrl+B)
- The AXA mark and name. Next to them, the **Needs you pill**: an amber pill with the number of requests
  waiting across all sessions. It shows only when that number is above zero, and opens the inbox (Ctrl+J).
- **New chat** (Ctrl+N) opens the AXA commander. If no commander is running, the first message starts
  one (`POST /api/terms {mode:"axa"}`).
- **Search** (Ctrl+K) filters projects and sessions by name, project and current step.
- **Projects**: the projects AXA knows, with how many live sessions each has. Clicking one filters
  Recents and offers **+ New session** there.
- **Recents**: every session except the commander. Each row has its name, project, a status dot with a
  word, and a relative time. Sessions that need you come first, then the newest.
- At the bottom: **You**, the connection state, and settings:
  - theme (Auto / Light / Dark);
  - notifications;
  - **Sound when something needs you**, with a Play button to hear it;
  - launch at login;
  - the global shortcut;
  - which hub it talks to.

**Main pane**: one conversation, or the Needs you inbox.
- **Conversation**:
  - A centred column, 760 px at most. Your messages are soft bubbles on the right. Replies carry the AXA
    mark and render Markdown, with code blocks that have a Copy button.
  - Thinking and tool steps are quiet rows that fold away, for example "Wrote 2 files · Edited 2 files".
  - While a session works, a small spinner shows its current step.
- **Composer**: Enter sends, Shift+Enter adds a new line. Attach is shown but waits on API 7. A note says
  why the composer is off, or what will happen with your message.

**Right panel**: see "The right panel" below. The **daemon-down / locked** pages are unchanged in
behaviour and now use the new palette and logo.

## Needs you

### The card

When a session waits for approval (status `waiting` or `needs_trust`), a card appears at the end of its
conversation. The same card is used in the inbox. Top to bottom:

1. **Risk badge**, then the session's name and how long it has waited ("waiting for 4m").
2. **What it wants, in plain words**, with the risky part highlighted in the risk colour. For example:
   "Wants to **publish to npm**", "Wants to **push to main**", "Wants to **delete files**",
   "Wants you to **trust this folder**".
3. **Why**: the session's own one-line description, quoted ("Publish the beta build of
   @acme/web-app to npm.").
4. **What's at stake**, one line: "Anyone can install a published version, and npm never lets that
   version number be used again."
5. **AXA recommends**, when the commander has an opinion. For example: "Approve: the build and all
   214 tests passed…" or "Hold off: CI on main has been red since 09:40…". When AXA recommends declining,
   Approve loses its filled style and Decline is emphasised.
6. **The exact command**, in a collapsible block with the risky words marked, and the folder it runs in.
   It is open by default unless the request is safe.
7. **Buttons**:

   | Button | Key | Hub option it picks |
   |---|---|---|
   | **Approve** | A | the first plain yes |
   | **Always allow …** | W | the option with "don't ask again"; the label is shortened to "Always allow npm publish commands in web-app" |
   | **Decline…** | D | the "No" option |
   | any other option | its number | that option |

   Number keys 1–9 also still work.

   **Decline…** opens a reason field ("Tell it what to do instead"). Enter sends and Esc cancels. The
   app picks the "No, and tell Claude what to do differently" option, then sends the reason as the
   session's next message once the prompt is gone.

   If the prompt changed in the meantime, the hub refuses the answer, and the card shows why.

### Risk levels

| Level | Badge | Used for |
|---|---|---|
| **Safe** | green, shield | checks and reads (`npm test`, `git status`, `tsc`), file edits in the project, reading a web page |
| **Review** | amber, eye | push a branch, install packages, admin or network commands, change permissions or schemas, commit/merge/rebase, delete build output only, trust a folder, edit secrets or CI files, and anything AXA can't classify |
| **One-way door** | red, door | publish to npm, push to main, force-push, delete files, drop or delete database data, apply or destroy infrastructure, change a cluster, throw away uncommitted work, release or deploy |

The rules live in `desktop/lib/approval.js`, with tests. When a command chains several steps, the
riskiest step wins. When the hub provides `risk`, `action` or `why` itself, those win.

### The inbox

The **Needs you pill** opens a list of every waiting request across sessions, oldest first. Each request
uses the full card, and the focused one has a ring around it. J/K or the arrow keys move between cards.
A, W and D answer the focused card, and focus then moves to the next. Answered requests stay as quiet
"Approved · web-app: release beta" rows for two minutes. With the panel open, it shows the focused
request's session. When nothing waits, the inbox shows an empty state.

### Sound

Settings → "Sound when something needs you" plays a soft two-note chime, made with WebAudio (no audio
files). The main process tells the page when a session starts waiting (`axa:alert`). With the chime
on, the Windows toast for it is silent, so you don't hear two sounds. Off by default.

## The right panel

- Toggled with the panel button, **Ctrl+.**, or the **X** in its corner.
- Resized by dragging its left edge; double-click the edge to reset it. It stays at least 340 px wide
  and leaves the conversation at least 420 px.
- Remembers whether it is open, its width, and the last tab (`localStorage`). The diff mode is
  remembered too.
- Tabs show counts when there is something to see (Changes 5, Screenshots 3, Artifacts 5, Previews 2).
- Every tab has an **empty state** that says what will appear there. On today's hub, which lacks the
  proposed endpoints, the empty state also names the endpoint it is waiting for.

| Tab | What it shows | Data it needs |
|---|---|---|
| **Overview** | status and current step, branch, start time; the **goal**; **progress** (steps done / doing / waiting / failed / to do, with a bar); **files touched** with +/- (click one to open it in Changes); **checks** passed / failed / running with detail; **tokens and cost** | proposed `GET /api/terms/:id/overview` → `{ goal, branch, started, status, steps:[{text, state:"done"\|"doing"\|"waiting"\|"todo"\|"failed"}], files:[{path, status, added, removed}], checks:[{name, state:"pass"\|"fail"\|"running"\|"skipped", detail}], tokens, cost }`. **Today:** built from the session, its diff, and `/api/usage` (no steps or checks). |
| **Changes** | a file list with status (A/M/D/R) and +/- counts; per file a foldable block with a +/- bar; **unified or split** view; line numbers; syntax colours (JS/TS, Python, shell, Go, Rust, CSS, JSON, YAML); "Collapse all"; long files capped at 800 lines | today's `GET /api/terms/:id/diff` (`{diff, untracked}`), parsed in `lib/diff.js` |
| **Screenshots** | a gallery of images the session saved; click to enlarge (←/→ to step through, Esc to close, "show in folder"); **before/after pairs** found automatically, with **Compare** showing them side by side | proposed `GET /api/terms/:id/images` → `[{name, path, rel, w, h, at, caption?, pair?, side?:"before"\|"after"}]`. The hub would list the images in a `shots/` folder and those referenced in the transcript. Bytes come from `GET /api/terms/:id/file?path=` |
| **Artifacts** | files the session produced (reports, docs, HTML pages, PDFs, packages and installers) with kind, size and age. Preview: images inline, Markdown rendered, HTML and PDF in a frame. Every file has **Open folder**. Installers and packages are never opened or run | proposed `GET /api/terms/:id/artifacts` → `[{name, path, rel, kind, bytes, at, note?}]`, plus `/file` |
| **Previews** | live local pages the session runs (dev servers), embedded, with a picker when there are several, **Reload**, and "open in your browser" | proposed `GET /api/terms/:id/previews` → `[{url, title, port, since}]`. The hub would find listening ports among the session's processes. The app accepts only `http://localhost:<port>` / `127.0.0.1` |
| **Terminal** | what the session's terminal shows now, **watch only**, refreshed every 2 s | today's `GET /api/terms/:id/screen?lines=60` |
| **Usage** | this session's tokens, model and cost; limit meters; every session's tokens and cost with bars, sorted by cost | today's `GET /api/usage`, plus proposed `limits:[{label, used:0..1, resets}]` (today only `limits_text`) and `model` per session |

### How the panel's files are shown, safely

The page never fetches files itself. Images, HTML and PDFs load from `axa-file://s/<session>/<path>`,
which the main process answers:
- It fetches `GET /api/terms/:id/file?path=` from the hub, with the token. The hub serves only files it
  listed for that session.
- It allows only known types (images, HTML, Markdown, text, JSON, PDF), absolute paths without `..`,
  and files up to 25 MB.
- Every response carries `Content-Security-Policy: default-src 'none'; … ; sandbox`, so an HTML artifact
  renders statically, with no scripts and no network.
- Markdown and text come through `axa.text()` and are rendered by the app's own safe Markdown renderer.
- **Open folder** works only for a path the hub listed. From Windows, it goes through
  `\\wsl.localhost\<distro>\…`.

Two more guards:
- Preview frames are cross-origin, from loopback only.
- Requests from the window, frames included, can never reach the hub's port. The main process cancels
  them, so nothing in a preview can talk to AXA.

## v2.2: status bar, queued messages, motion

**Status bar** (bottom of the main pane; `shots/v2/19-queued-messages-*.png`):
- the model of the open conversation;
- its context use, as a small meter;
- the usage limits: the 5-hour session and the week;
- the estimated spend;
- on the right, how many messages are queued, how many sessions are working or need you, and the total.

Clicking a meter opens the Usage or Overview tab, and clicking the session counts opens the inbox. When
the window is narrow, the week, the spend and the labels drop out first. Data: `GET /api/usage`
(`limits`, `total_cost`) and two proposed per-session fields in `GET /api/terms`: `model` and
`context: {used, max}`. Both are mocked in the demo hub. Any item without data is hidden.

**Queued messages:**
- A message sent while a session is working, or waiting for you, joins that session's queue (shown above
  the composer) instead of being typed into it.
- Queued messages go out one at a time, each once the session has finished what it's doing.
- Each one can be edited (moved back to the message box), sent now, or removed.
- The queue is kept on this computer (`localStorage`), so it survives a restart of the app.

**Scrolling and history:**
- The conversation has room under its last message, and its edges fade instead of cutting off. A
  "Jump to the latest message" button appears once you've scrolled up.
- Today's hub sends only a chat's latest 50 messages, so the app keeps every message it has seen for each
  chat: in memory, and the latest 400 on disk (`localStorage`). Scrolling back therefore goes past 50.
  A note at the top says that older history needs the hub's transcript endpoint.
- With the proposed `GET /api/terms/:id/transcript?limit=N&before=<ms>` (mocked in the demo hub),
  scrolling to the top loads the next 200 earlier items and keeps your place.

**Motion:** one set of tokens in `tokens.css`:
- `--dur-1/2/3` are 120, 180 and 240 ms;
- `--ease` is a single ease-out curve, and `--spring` is a gentle overshoot for panels and switches;
- `prefers-reduced-motion` turns motion off.

Where it's used:
- The panel and the sidebar slide with a GPU transform over their own column. The grid column changes
  once while they cover it, so the conversation never re-lays out frame by frame.
- Tabs and the theme switch have sliding indicators, and settings use animated switches.
- Tool rows, "Thought it through" and the exact command expand with a height animation
  (`::details-content`).
- The conversation is patched by key, so only new parts fade and rise in, and open rows stay open.
- A resolved request folds away. A session switch crossfades.
- Sidebar rows glide to their new place when they reorder (FLIP), and a status dot pulses when it
  changes.
- Every button has a hover state and a press state.
- New text is followed only when you were already at the bottom.

Measured with `AXA.exe --tour=<dir> --perf=only` on the demo hub: no long tasks (> 50 ms) while
toggling the panel 6 times, switching sessions 6 times and hiding and showing the sidebar
(`shots/v2/perf.json`).

**Running as an app:**
- `npm run build:win` makes `AXA-Setup-x64.exe`. It's an NSIS installer: per user, no admin, installing
  to `%LOCALAPPDATA%\Programs\AXA`.
- It adds a Start-menu entry, an optional desktop shortcut (on the finish page), an entry in Installed
  apps with an uninstaller, and "Open AXA now".
- It is built from WSL without wine (`scripts/build-win.js`). `npm run build:portable` still makes the old
  single exe.

**Startup and quitting:**
- The window shows at once with a skeleton. The WSL key lookup runs after it.
- "Keep AXA running in the tray when closed" is on by default, and the first close says where AXA went.
- Quit AXA is in the tray, in the window menu (Alt, or Ctrl+Q) and in Settings. It stops the poll, the
  event stream, `wsl.exe` lookups, notifications, the tray and the shortcut, then releases the
  single-instance lock. A 3 s watchdog makes sure the process ends.
- A launch while AXA is quitting waits for it.
- "Start AXA when I sign in" is off by default.

## v2.3: model picker, real limit bars, updates without Task Manager

**Model picker** (composer, left of the note; `shots/v2/20-model-menu-*.png`, `21-…`, `22-…`):
- A compact button shows the open conversation's model and effort ("Opus 5.5 · medium"), for the commander
  and for each session. Clicking it opens a menu: Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable 5.2, and an effort
  row (low, medium, high, xhigh, max; disabled for Haiku, which has none).
- Choosing sends the CLI's own `/model <id>` and then `/effort <level>` through `POST /api/terms/:id/input`,
  the same send as a message. While the session is working the commands wait in its queue, like a message.
- The button says "Switching to Sonnet 5.5…" until the session's status line reports the new model
  (checked at 1.2, 3.5 and 8 s, and every 8 s while the chat is open); after 30 s it gives up and shows
  what the line says.
- Where the model comes from: the session's status line (`GET /api/terms/:id/screen?lines=12`, the line
  "◆ Opus 5.5 medium · ctx ▰▰▰▱▱▱▱▱ 33% 130k/1.0M · 5h 32% used…"), else `model` in `GET /api/usage`.
  The same line gives the context meter. `lib/view.js` `parseStatusLine` reads it.

**Limit bars on the live hub.** v2.2's bars stayed empty against the real hub: they read `limits` as the
demo's array `[{label, used: 0..1, resets}]`, but the live hub sends an object,
`limits: {five_hour: {pct, resets_at}, seven_day: {pct, resets_at}, age_ms, label}` (percent, reset time
in ms). `limitsOf` now reads that shape (and the array, and `limits_text` "5h 33% · wk 72%", and a status
line as a last resort). Hovering a bar shows "This 5-hour window: 33% used, resets at 23:10". With no data,
or data older than 6 h, the bars hide. The demo hub now mocks the live shape. Checked read-only (GET)
against the live hub on 2026-12-17.

**Updates without Task Manager:**
- The installer's app-running check (`build/installer.nsh`, `customCheckAppRunning`) looks for any running
  `AXA.exe` (installed or a portable copy), writes `%APPDATA%\AXA\quit-request`, and waits up to 8 s. The
  app watches for that file and quits cleanly (the normal Quit path). Whatever is still running is then
  ended with `taskkill /F /T`. The uninstaller does the same.
- After installing, the finish page's "Open AXA now" starts it again. A silent update (`/S`) relaunches it
  itself if it had been running.
- A newer AXA started while an older one runs (both v2.3 or later) sends its version with the
  single-instance request. The older one quits and the newer one takes the lock (it waits up to 8 s). An
  older or equal version starting just shows the running window, as before. v2.2 doesn't know this
  handshake, so updating from v2.2 relies on the installer's forced fallback.

## v3: the hub's session endpoints, the Team overview, live previews

**Hub additions** (this branch's copy of the hub, `src/core/`; tested on a separate test hub, port 4761, scratch AXA home):

| Endpoint | What | Module |
| --- | --- | --- |
| `GET /api/terms/:id/transcript?limit=N&before=<ms>` | the whole conversation as typed items (user, assistant, thinking, tool with summary, result, error; system notes), paged back by time; read incrementally from Claude Code's transcript, request blobs and helpers' sidechains skipped | `transcript.mjs` |
| `GET /api/terms/:id/images` | images the session wrote, named, or saved under shots/, screenshots/, dist/, reports/, out/ since it started; PNG size; before/after (old/new) pairs by name | `session-files.mjs` |
| `GET /api/terms/:id/artifacts` | the same, for markdown, HTML, PDF, images, installers and packages, with why each is listed | `session-files.mjs` |
| `GET /api/terms/:id/file?path=` | the bytes of one listed file: read-only, only a path the list returns, its real path inside the session's own folder (worktree, else cwd), no .git or node_modules, at most 64 MB; HTML and SVG get a sandbox CSP | `session-files.mjs`, `server.mjs` |
| `GET /api/terms/:id/previews` | localhost servers the session runs: its pane's process tree, or any process carrying its `AXA_TERMINAL_ID` (Claude Code detaches `&` commands, so a dev server leaves the tree); never AXA's port | `previews.mjs` |
| `GET /api/terms/:id/overview` | goal (a /goal, else the first request), plan (the latest to-do list), checks (typecheck, lint, tests, build commands and whether they failed), files changed against HEAD, tokens, cost | `overview.mjs` |
| `/events` named events | `event: transcript` {session, items} (new items, every 1.5 s) and `event: files` {session, images, artifacts, previews} (when they change, every 10 s); polled only while someone listens. The web console's `onmessage` never sees named events, so it's unchanged. | `server.mjs` |

Path safety is tested (`test/session-files.test.mjs`): `..`, absolute paths outside, symlinks out (file and folder), `.git`, `node_modules`, NUL bytes, folders, unlisted files and a symlink the session names are all refused.

**Team overview** (panel tab, the commander's default; `shots/v3/23-team-overview-*.png`, `24-team-filtered-*`):
- every session grouped Needs you, Working, Failed, Done, Idle (done over 2 h ago, or never given work), Ended; counts on top ("2 working · 3 need you · 1 failed");
- per row: name, project, a handoff chip (A → B), what it's doing now (the hub's `doing`), time on the current step (since its last event), goal and plan progress (from `/overview`, refreshed at most once a minute), model, tokens today and their estimated cost; hover for its last report, click to open it;
- nested beneath: its **Tickets** (room for axa/tickets: `tickets: [{ id, title, status }]` per session, as docs/tickets/DESIGN.md will define) and its helper agents (`helpers`: type, what it does, running for / done);
- Handoffs (`GET /api/chains`) listed at the end; a project filter;
- motion: rows glide to their new group (FLIP), a row whose status changed flashes once, new rows rise in, the working dot breathes; all off with reduced motion.
- The panel remembers one tab for the commander (Team) and one for sessions (Overview).

**Live previews** (Stage 2, built but not yet tried by hand against a real dev server):
- the Previews tab follows the hub's `files` event, and reloads the page when the session edits files (a dev server with hot reload does it anyway);
- Desktop / Phone (390 px) width (`shots/v3/25-preview-phone-width-*`);
- **Select**: the main process runs a picker inside the preview frame (found by origin; it's cross-origin, so the page can't), which outlines the element under the pointer. A click picks it, and the page's own handlers never see the click; Esc stops. The app crops the element from the window into `<userData>/picks` (the latest 40), and a small composer shows the crop, selector, text, role and box. Send types one message into that session: the request, then the page URL, CSS selector, element and text, role, box and viewport, and the crop's path as the session sees it (`/mnt/c/...` from Windows). It queues if the session is busy.

**Deferred** (Adrian's call, 2026-12-17: tickets first): project pages and the daily brief (Stage 3) and approvals on the phone (Stage 4, PHONE.md).

**For the merge into the live hub** (one careful review): `server.mjs` (new routes, the `file` route before the route table, the `/events` listener set and two pollers), `sessions.mjs` (`panePid`), `claude-data.mjs` (`chatFile`), and the four new modules. Nothing existing changed behaviour; `npm run check` passes (454 tests).

## Look and feel: AXA's own identity

### Colour tokens

All colours live in `desktop/pages/tokens.css`. Both the app and the daemon-down page use them.

- **Surfaces** are neutral graphite, not blue-tinted. They step up gently: sidebar, then main, then
  panel, then cards and composer, then popovers.
- **One accent**: AXA teal, used for the primary button, the working dot, focus rings and links. It is
  not spread across the whole UI. Text-coloured buttons (New chat, Send) keep it rare.
- **Status colours** are muted but clear. Each has a soft fill for badges and card backgrounds.

| Token | Light | Dark | Used for |
|---|---|---|---|
| `--side` | `#f4f4f5` | `#121214` | sidebar |
| `--bg` | `#fbfbfb` | `#18181b` | main pane |
| `--panel` | `#f7f7f8` | `#1c1c1f` | right panel |
| `--surface` | `#ffffff` | `#212125` | cards, composer, buttons |
| `--raised` | `#ffffff` | `#27272c` | popovers |
| `--sunken` | `#f1f1f3` | `#141416` | wells, recommendation box, empty-state icons |
| `--text` / `--muted` / `--faint` | `#1c1c1f` / `#5d5d66` / `#8c8c95` | `#ececef` / `#a1a1aa` / `#72727b` | ink, secondary, tertiary |
| `--line` / `--line2` | `#e6e6e9` / `#d6d6db` | `#2a2a2f` / `#38383e` | hairlines, control borders |
| `--accent` | `#0f7490` | `#62b9d1` | the one accent |
| `--needs` | `#a8650f` | `#d9a75e` | needs you, review risk |
| `--done` | `#2f7d55` | `#79b993` | done, safe risk, passed checks |
| `--failed` | `#b8463e` | `#df7f77` | failed, one-way door, failed checks |
| `--ended` | `#9c9ca5` | `#6c6c75` | ended sessions |
| `--add-*` / `--del-*` | soft green / soft red | the same, translucent | diff lines and line-number gutters |
| `--syn-*` | key, str, num, com, fn, type | lighter tints | syntax colours |

Radii are `--r-sm` 6, `--r` 10, `--r-lg` 14 and `--r-xl` 20 px. Shadows: `--shadow` for cards and
`--shadow-lg` for popovers.

### Type, words, theme

- **Type**: the OS's own UI font (Segoe UI Variable on Windows) and Cascadia Code or the system
  monospace. No bundled or licensed fonts.
- **Words**: plain AXA wording ("Wants to publish to npm", "AXA recommends", "Nothing needs you").
- **Theme**: follows the OS; Light or Dark can be forced in settings.

### Logo

Three options are in `docs/desktop/logo/`: SVGs, a side-by-side sheet, and one-line rationales.
**Apex** is the default: an A as one stroke plus an accent point.
- It is a graphite tile with a light glyph in the exe, taskbar and tray icons.
- It is a bare mark in the text colour plus the accent inside the app.

One definition (`desktop/lib/logo.js`) draws the SVGs, the in-app mark and the rasterised icons. One
setting in `package.json` switches it everywhere. It shares nothing with Anthropic's or Claude's marks,
names, illustrations, fonts or colours; only the layout pattern is shared.

## How it talks to the hub

The app page (`desktop/pages/app.html`) is loaded from disk and makes no network calls of its own.
- CSP: `script-src 'self'`, `style-src 'self'`, no inline styles; frames only from `axa-file:` and
  loopback.
- The page is sandboxed and context-isolated.
- Everything goes through `window.axa` (`preload.js`) to the main process, which checks each request
  (`desktop/lib/bridge.js`) and is the only client of the hub.

| UI need | Hub API |
|---|---|
| Sessions, statuses, the pending request | `GET /api/terms` (`status`, `doing`, `choices:{question, options:[{n,label}]}`, `wait_since`) |
| Approval details and AXA's recommendation | proposed `GET /api/approvals` (below); without it, the card reads the session's `choices` |
| Projects | `GET /api/projects` |
| A conversation | proposed `GET /api/terms/:id/transcript`; today `GET /api/chats/:chat/messages` plus `PreToolUse` events from `GET /events` |
| Live updates | `GET /events` (SSE) and a `GET /api/terms` poll every 2.5 s |
| Send / answer / start | `POST /api/terms/:id/input`, `POST /api/terms/:id/answer {n,label}` (with `x-axa-client: tui` for now), `POST /api/terms` |
| Panel | see the table in "The right panel" |

The page may only read the paths on that allowlist. It may write only three actions: send, answer
and start. Files go through `axa-file:` as described above.

## Proposed hub API additions (all mocked in the demo hub)

1. **Done in v3:** **`GET /api/terms/:id/transcript`**: the whole conversation as typed items:
   `[{type:"user"|"assistant"|"thinking"|"tool"|"system", text?, tool?, summary?, result?, at}]`.
   Today's messages endpoint has text only, at most 50 messages, clipped to 4000 characters.
2. **Streaming**: a `TranscriptDelta` event on `/events`, so replies stream instead of being polled.
3. **A desktop client identity**: accept `x-axa-client: desktop` in `fromUser`; today only `tui` is
   accepted.
4. **Pairing**: `POST /api/pair` with a one-time code from `axa pair`. It returns a device token that
   the app keeps in the OS keychain.
5. **One set of notifications**: while the app is connected, the daemon mutes its own toasts.
6. **Focus**: the app reports which conversation is open (`POST /api/focus`).
7. **Attachments**: an upload endpoint for files and pasted images.
8. **`GET /api/approvals`**: every waiting request in one call:
   `[{session, name, since, tool, command, description, cwd?, options:[{n,label}], risk?, action?, why?, recommendation?:{verdict:"approve"|"decline"|"ask", text}}]`.
   The commander fills `recommendation`. The structured `command`/`description` avoid parsing the
   screen.
9. **Answer with a reason**: `POST /api/terms/:id/answer {n, label, reason}`, so declining with
   instructions is one step. Today the app answers "No" and then sends the reason as a message.
10. **Done in v3:** **`GET /api/terms/:id/overview`**: goal, plan steps (from the session's to-do list), files touched,
    checks run (from hook events: test, lint and build commands with their exit codes), tokens and cost.
11. **Done in v3:** **`GET /api/terms/:id/images`** and **`GET /api/terms/:id/artifacts`**: the session's images and
    the files it produced. The hub decides what counts:
    - images in `shots/` or `screenshots/`, and images referenced in the transcript;
    - artifacts written under `dist/`, `reports/` or `out/`, or named by the session.
12. **Done in v3:** **`GET /api/terms/:id/file?path=`**: the bytes of one listed file, read-only. Only for paths the two
    lists above returned, inside the session's folder or worktree, with a size cap.
13. **Done in v3:** **`GET /api/terms/:id/previews`**: loopback URLs the session's processes listen on, with a title.
14. **Usage limits**: done in the live hub as `limits:{five_hour:{pct,resets_at},seven_day:{…},age_ms}`;
    the app reads it. Proposed: also a `label` per window for the UI.
15. **Model, effort and context per session** in `GET /api/terms`: `model` (id), `effort`, and
    `context: {used, max}`, so the app need not read the status line off the screen.
16. **`POST /api/terms/:id/model {model, effort?}`**: switch a session's model. The hub types `/model` and
    `/effort` when the session is idle, and replies once the CLI has switched (or with an error), so the
    app doesn't poll the screen. It also needs the list of models the CLI accepts: `GET /api/models`
    `[{id, name, efforts:[…]}]`.
17. **A watch-only terminal stream**: a `/pty` mode that never resizes the session's terminal, so the
    Terminal tab can be live instead of polled.

## Kept from v0 and v1 (the shell)

- Tray icon with counts and a badge in the new logo: needs you, working, failed, down.
- Native notifications for needs you, finished and failed; clicking one opens that conversation.
- The global shortcut (Ctrl+Alt+A), launch at login, a single instance, and `axa://session/<id>` links.
- The daemon-down and locked pages.
- Token handling: read from the WSL home through `\\wsl.localhost`, kept in memory, never logged and
  never put in a URL.

## Not done yet

- **A live, typeable terminal**: it needs the hub's watch-only mode (API 17) first.
- **Attachments** (API 7), editing or retrying a message, and more than one commander conversation.
- **Comparing any two screenshots**: today only before/after pairs are compared.
- **Keyboard navigation of the sidebar**, and a full screen-reader pass. The cards and inbox are
  keyboard-first already.
- **Mostly not run against the live hub**: the limit bars and the status-line reading were checked
  read-only against it; the rest was tested on the demo hub.
- **Not measured on the real UI**: the quit path was tested by the tour, which quits on its own, not by
  clicking Quit in the tray. A launch during quitting was not exercised.
