# Try the AXA desktop prototype (v2)

1. **Start AXA in WSL** as usual (`axa`). The app talks to it at http://localhost:4747.
2. **Double-click `AXA.exe`** in this folder. It's a portable build, so nothing is installed. The first
   start takes a few seconds while it unpacks. The build isn't signed, so Windows SmartScreen may warn:
   choose "More info" → "Run anyway". If an older AXA is still in the tray, quit it first (right-click →
   Quit AXA). Only one AXA runs at a time, and a second start just shows the first.
3. **Answer what needs you**: when sessions wait for approval, an amber **Needs you** pill appears at the
   top of the sidebar.
   - Click it (or press Ctrl+J) to see every request in one list.
   - Each card says in plain words what the session wants to do, how risky it is, and what AXA recommends.
   - Answer with **A** (approve), **W** (always allow) or **D** (decline, with a reason), and **J/K** to
     move between cards.
   - For a gentle chime when a new request arrives, turn on Settings (bottom left) → "Sound when
     something needs you".
4. **Open the side panel** with the button at the top right or **Ctrl+.**. It has tabs for Overview,
   Changes, Screenshots, Artifacts, Previews, Terminal and Usage. Drag its left edge to resize it, and
   close it with the X. It remembers how you left it.
5. **Close or quit**: closing the window keeps AXA in the tray, and Ctrl+Alt+A brings it back. To quit,
   right-click the tray icon → Quit AXA. If AXA isn't running in WSL, the app says so and reconnects on
   its own.

Notes:
- This build was tested against a demo hub, not yet against your live AXA.
- On today's hub, the panel shows Changes, Terminal and Usage. The Overview tab shows status, files
  and usage only.
- Screenshots, Artifacts, Previews, AXA's recommendations and "thinking" wait on the hub endpoints
  proposed in DESIGN.md. Until then, their tabs explain what will appear.
- The daemon's own Windows toasts still show, so you may get two notifications.
- The app reads AXA's console key from your WSL home over \\wsl.localhost and keeps it in memory only.
- `screenshots\` has every view in light and dark, plus the three logo options. v1's screenshots are in
  `screenshots\v1\`.
