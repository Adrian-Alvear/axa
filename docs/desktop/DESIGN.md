# AXA desktop: design

A calm, chat-first desktop app for AXA. It follows the layout people know from desktop chat apps
(sidebar of conversations, one conversation in the middle, a composer at the bottom), with AXA's own
name, logo, colours and words. It replaces prototype v0, which put the AXA web console in a window
(commit "Desktop: prototype v0 (console wrapper)").

Screenshots, made with the demo hub (`desktop/scripts/demo-hub.js`) by `AXA.exe --tour`. None of them
uses the live daemon:

| | |
|---|---|
| ![Commander chat, light](shots/1-commander-light.png) | ![Session transcript, light](shots/2-session-transcript-light.png) |
| ![Needs you, light](shots/3-needs-you-light.png) | ![Needs you, dark](shots/4-needs-you-dark.png) |
| ![Changes panel, dark](shots/5-session-changes-dark.png) | ![Commander reply, dark](shots/6-commander-reply-dark.png) |
| ![Daemon down, dark](shots/7-daemon-down-dark.png) | ![Daemon down, light](shots/8-daemon-down-light.png) |

## Layout

**Left sidebar** (272 px, can be hidden with Ctrl+B)
- AXA logo and name at the top.
- **New chat**: opens the conversation with the AXA commander. If no commander is running, sending
  the first message starts one (`POST /api/terms {mode:"axa"}`).
- **Search** (Ctrl+K): filters projects and sessions by name, project and current step.
- **Projects**: the projects AXA knows (`GET /api/projects`), with how many live sessions each has.
  Clicking a project filters Recents to it and shows **+ New session** for that project.
- **Recents**: every session except the commander, shown as a conversation: name (without the
  project prefix), project, a status dot with a word (working, needs you, done, failed, ended) and a
  relative time. Sessions that need you sort first, then the newest. Both sections collapse.
- At the bottom: **You**, the connection state ("Connected to AXA" / "AXA isn't running" / "Locked")
  and a settings popover: theme (Auto / Light / Dark), notifications, launch at login, the global
  shortcut, which hub it talks to.

**Main pane: one conversation**
- A centred column (max 760 px), roomy type (15 px / 1.6, system UI font).
- Your messages are soft bubbles on the right. Replies have the AXA mark and render Markdown:
  headings, lists, tables, quotes, links (opened in the browser), inline code, and code blocks with a
  language label and a Copy button.
- **Thinking** and **tool steps** are quiet collapsible rows. Consecutive steps fold into one line
  such as "Searched · Read 2 files", which expands to each step (tool and target, and result if known).
- While a session works, a small spinner row shows its current step. The last reply grows as it streams.
- **Needs you card**: when a session waits for approval (status `waiting` or `needs_trust`), an amber
  card appears inline at the end of its conversation. It shows the request as the session sees it, and
  each option as a button (keys 1–9 work too). The first option is the primary button. The app answers
  through the same API the web console uses. If the prompt changed in the meantime, the hub refuses
  and the card shows why.
- The commander's empty state: a greeting, a one-line summary ("2 sessions need you · 3 working") and
  three suggestion chips.

**Composer**: a rounded multiline box (Enter sends, Shift+Enter adds a new line, it grows to 40% of the
window), a send button, and an attach button that is shown but disabled until attachments exist. A
note line says why the composer is off (the session waits on a request, it has ended, AXA is down) or
what will happen (the session is working and gets your message as it goes).

**Right panel** (optional, per session): **Changes** (the session's git diff, coloured), **Terminal**
(what its terminal shows now, refreshed every 3 s, read-only), **Usage** (this session's tokens and
estimated cost, the account's limits).

**Daemon down / locked**: a full-window page that explains it in one line, says how to fix it (`axa` in
WSL; `axa web` once if the key is missing), retries on its own every few seconds, and has a Retry button.
One missed poll doesn't swap the page out; two do.

## Look and feel: AXA's own identity

- **Name and mark**: "AXA" and AXA's own "A" icon (drawn in code, `desktop/lib/icons.js`).
- **Colours**: AXA's palette, not a copy of anyone else's. The accent is the console's cyan.
  - Light: cool slate background `#f6f8fa`, sidebar `#edf1f4`, ink `#13202a`, accent `#0b8fb3`.
  - Dark: `#0e1419` / sidebar `#0a0f13`, ink `#e3edf2`, accent AXA cyan `#4fd8ff`.
  - Status colours: working = accent (breathing), needs you = amber, done = green, failed = red,
    ended = hollow grey.
- **Type**: the OS's own UI font (Segoe UI Variable on Windows, the system font on macOS) and
  Cascadia Code / the system monospace for code. No bundled or licensed fonts.
- **Words**: plain AXA wording ("Your commander", "needs your approval", "AXA isn't running").
- **Theme**: follows the OS by default; can be set to Light or Dark in settings (`nativeTheme`).
- What is shared with Claude's desktop app is the pattern only (sidebar + conversation + composer).
  The app uses none of Anthropic's or Claude's logos, names, illustrations, fonts or colours.

## How it talks to the hub

The app page (`desktop/pages/app.html`) is loaded from disk and makes no network calls itself.
Strict CSP (`script-src 'self'`), sandboxed, context-isolated. Everything goes through
`window.axa` (preload) to the main process. The main process accepts calls only from the app's own
pages and checks each one (`desktop/lib/bridge.js`). It is the only client of the hub, on loopback,
with the console token in memory.

| UI need | Hub API used (today's hub, read from `src/core/server.mjs`) |
|---|---|
| Sessions, statuses, the pending request and its options | `GET /api/terms` (each session has `status`, `doing`, `choices: {question, options:[{n,label}], cursor}` when waiting, `chat`, `worktree`, `last_event_at`) |
| Projects | `GET /api/projects` |
| A conversation | `GET /api/chats/:chat/messages?limit=50` (text messages) + tool steps from `GET /events` (`PreToolUse` events with `terminal`, `tool`, `summary`) |
| Live updates | `GET /events` (server-sent events: a `history` event, then one JSON line per hook event), and a `GET /api/terms` poll every 2.5 s |
| Send a message | `POST /api/terms/:id/input {text, enter:true}` |
| Answer a prompt | `POST /api/terms/:id/answer {n, label}`. The hub only lets the user's own clients answer (`fromUser`: a same-origin console page or `x-axa-client: tui`). The app sends `x-axa-client: tui` for now (see below). |
| New chat / new session | `POST /api/terms {mode:"axa", cwd:"~"}` / `{mode:"claude", project}` |
| Changes, terminal, usage | `GET /api/terms/:id/diff`, `GET /api/terms/:id/screen?lines=60`, `GET /api/usage` |

The page may read only the paths listed above (an allowlist with exact patterns), and may write only
three actions: send, answer, start. A request from any other page, a bad id, an empty or oversized
message, or an out-of-range option is refused before anything reaches the hub.

## Proposed hub API additions (mocked in the demo hub for now)

1. **`GET /api/terms/:id/transcript`**: the whole conversation of a session as typed items, read
   from its Claude Code transcript (JSONL). Today, `/api/chats/:id/messages` returns text only, at
   most 50 messages, each clipped to 4000 characters, with no tool calls and no thinking.
   Proposed shape:
   `[{ type: "user"|"assistant"|"thinking"|"tool"|"system", text?, tool?, summary?, result?, at }]`,
   with `?since=<at>` for increments. The app already uses it when present and falls back to
   messages + events when it gets a 404 (`demo-hub.js --legacy` exercises the fallback).
2. **Streaming**: a `TranscriptDelta` event on `/events` (session id, item index, appended text), so
   replies stream word by word instead of being polled each second while a session works.
3. **A desktop client identity**: accept `x-axa-client: desktop` in `fromUser` (today only `tui`),
   so the hub's log says which client answered, and the desktop app can be told apart or turned off.
4. **Per-device tokens / pairing** (see PLAN.md): `POST /api/pair` with a one-time code shown by
   `axa pair`, which returns a device token the app keeps in the OS keychain; revocable from the hub.
5. **Desktop notifications handed to the app**: while the desktop app is connected, the daemon
   should stop showing its own Windows toasts (notify.mjs) so you don't get two of each.
   For example, `POST /api/clients/desktop {notify: true}` with a heartbeat.
6. **Focus**: the hub has a focus gate (`POST /api/focus`) so it doesn't announce the session you're
   looking at. The app knows which conversation is open, so it could report that the same way
   (it doesn't send it yet).
7. **Attachments**: an upload endpoint for files and pasted images, stored under the session's folder
   and referenced in the sent message (the attach button is waiting on this).

## Kept from v0 (the shell)

Tray icon with status counts and a badge (needs you / working / failed / down), native notifications
for needs-you, finished and failed (click opens that conversation), the global shortcut
(Ctrl+Alt+A), launch at login, single instance, `axa://session/<id>` links, the daemon-down and
locked pages, and the token handling (read from the WSL home through `\\wsl.localhost`, kept in
memory, never logged or put in a URL).

## Not done yet

- A live, typeable terminal in the right panel (xterm over the hub's `/pty` WebSocket). It is left out
  on purpose: attaching resizes the session's terminal. It needs a "watch only" mode in the hub first.
- Attachments (needs API 7), editing or retrying a message, multiple commander conversations
  (AXA has one commander; "New chat" opens it).
- Keyboard navigation of the sidebar, accessibility pass, right-to-left text.
