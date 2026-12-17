# Install AXA (v3.0)

1. **No need to quit AXA first.** The installer asks a running AXA to quit, waits a few seconds, and ends
   it if it's still there (also an old portable copy). Updating from v2.2 may take those few seconds,
   because v2.2 doesn't know the request yet.
2. **Run `AXA-Setup-x64.exe`**. It installs for you only, with no admin rights needed, to
   `%LOCALAPPDATA%\Programs\AXA`. The build isn't signed, so Windows SmartScreen may warn: choose
   "More info" → "Run anyway".
3. On the last page, leave **Open AXA now** ticked. Tick **Add a shortcut to the desktop** if you want one.
   AXA is also in the Start menu.
4. **Delete the old portable copies** in this folder (`AXA.exe`, `AXA-v2.exe`, `AXA-v2.1.exe`). The
   installed AXA replaces them, and it starts much faster because it doesn't unpack itself each time.

**Closing and quitting:**
- Closing the window keeps AXA in the tray, so it can tell you when something needs you. The first time,
  it says so.
- To quit, use **Quit AXA** in the tray menu, in the window menu (press Alt), in Settings, or press
  **Ctrl+Q**.
- To make the close button quit instead, turn off Settings → "Keep AXA running in the tray when closed".
- "Start AXA when I sign in" is in Settings too (off by default).

**Uninstall:** Windows Settings → Apps → Installed apps → AXA → Uninstall. Your settings stay in
`%APPDATA%\AXA`.

**New in v3.0:**
- **Team** (side panel, the first tab when you're in the AXA chat): every session at a glance, grouped by
  what needs you, what's working and what's done, with what each is doing now, its goal, model, today's
  usage, its helper agents and handoffs. Click a row to open that chat.
- **Previews**: a desktop or phone width, a reload when the session changes files, and **Select**: click an
  element in the page and say what should change; the session gets the request with a precise reference
  and a screenshot of the element.
- Screenshots, artifacts, previews and the full chat history need AXA's matching hub update; until it's
  merged, those tabs say so, as before.

**New in v2.3:**
- **Model picker**: the button left of Send shows the chat's model (e.g. "Opus 5.5 · medium"). Choose
  Opus 5.5, Sonnet 5.5, Haiku 5.5 or Fable 5.2, and the effort; AXA sends `/model` and `/effort` to that
  session and shows the new model once it has switched.
- The 5-hour and weekly limit bars now fill from the live hub; hover one for its reset time.
- Updates close the running AXA themselves, and a newer AXA started next to an older one takes over.

**New in v2.2:**
- A status bar: model, context use, usage limits, spend, and sessions working or needing you.
- **Queued messages**: send while a session is working and the message waits, then goes out when it
  finishes.
- Smoother motion throughout.
