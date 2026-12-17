# Install AXA (v2.2)

1. **Quit any AXA that's running**: right-click the AXA icon in the tray (bottom right, maybe under the
   ^ arrow) → Quit AXA. If it won't go, end "AXA" in Task Manager this one last time.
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

**New in v2.2:**
- A status bar: model, context use, usage limits, spend, and sessions working or needing you.
- **Queued messages**: send while a session is working and the message waits, then goes out when it
  finishes.
- Smoother motion throughout.
