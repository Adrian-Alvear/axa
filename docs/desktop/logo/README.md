# AXA logo: three options

![The three options side by side](options.png)

Each option comes as an app icon (graphite tile) and a bare mark for pages. The bare mark uses the
text colour plus the accent, so it works on light and dark. One ink colour and one optional accent; no
gradients, so it stays sharp at 16 px in the tray and taskbar.

1. **Apex** (default): `1-apex.svg`, `1-apex-mark.svg`. An A reduced to one confident stroke and a point.
   The peak is the commander, and the dot is the one thing that needs you. Still crisp at 16 px.
2. **Mirror**: `2-mirror.svg`, `2-mirror-mark.svg`. AXA reads the same both ways: an X whose halves are an
   A and its reflection, with one bar in the accent colour.
3. **Relay**: `3-relay.svg`, `3-relay-mark.svg`. An A drawn as a small graph: one node at the top hands work
   to two below, which is what AXA does with its sessions.

**Why Apex:** it has the fewest parts, so it holds up best at 16 and 20 px (see the sheet). It reads as an
"A" without the crossbar, and the accent dot gives the status badge in the tray a natural partner. Mirror
gets busy at small sizes, and Relay's nodes blur together under 24 px.

None of them resembles Anthropic's or Claude's marks. They are plain geometric strokes in AXA's own
graphite and teal.

**Switching:** set `"axa": { "logo": "mirror" }` (or `apex`, `relay`) in `desktop/package.json`, then run
`npm run icons` (or `npm run build:win`, which runs it). That one setting drives:
- the exe, window and installer icon (`build/icon.ico`);
- `build/icon.png` and `build/logo.svg`;
- the tray icon and its status badges (drawn at runtime);
- the mark on the welcome, chat and daemon-down screens.

The geometry lives in `desktop/lib/logo.js`. `npm run icons -- --docs` regenerates this folder.
