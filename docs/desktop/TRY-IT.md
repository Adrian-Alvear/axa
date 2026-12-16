# Try the AXA desktop prototype (v1, chat-first)

1. **Start AXA in WSL** as usual (`axa`). The app talks to it at http://localhost:4747.
2. **Double-click `AXA.exe`** in this folder. It's a portable build: nothing is installed. The first start
   takes a few seconds while it unpacks. Windows SmartScreen may warn because the build isn't signed:
   choose "More info" → "Run anyway".
3. **Look around**: the sidebar lists your projects and every AXA session under Recents, each with a
   status dot. "New chat" opens the AXA commander. Click any session to read its conversation, and use
   the panel button (top right) for its changes, terminal and usage.
4. **Answer from the app**: when a session needs approval, an amber card shows the request and its options.
   Click one (or press its number) to answer. The tray icon (bottom-right, next to the clock) shows
   counts, and a notification pops up when a session starts waiting. Click it to jump there.
5. **Close or quit**: closing the window keeps AXA in the tray; Ctrl+Alt+A brings it back. To quit,
   right-click the tray icon → Quit AXA. If AXA isn't running in WSL, the app shows "AXA isn't running"
   and reconnects on its own.

Notes: this build was tested against a demo hub, not yet against your live AXA. Two things differ there:
conversations show text plus tool steps, but no "thinking", until the hub gets the proposed transcript
endpoint. And the daemon's own Windows toasts still appear too, so you may see a notification twice.
The app reads AXA's console key from your WSL home folder over \\wsl.localhost and keeps it in memory only.
Screenshots of every view are in `screenshots\`.
