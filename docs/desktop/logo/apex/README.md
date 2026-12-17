# Apex: eight variations

Same DNA as Apex: an A from one confident stroke plus a single accent dot. Each has the bare mark
(`apex-N.svg`), the app icon (`apex-N-icon.svg`), lockups with a monoline "AXA" whose A's echo the
mark (`apex-N-lockup.svg`, `apex-N-lockup-dark.svg`), and PNGs: the 512 px icon on dark and on light,
and the lockup on light and dark. `apex-variations.png` compares them all with the original at 512, 32
and 16 px, in light and dark, with the tray states.

- **apex-1, Apex Light**: A thinner, quieter stroke for a more editorial feel; the dot carries more of the weight.
- **apex-2, Apex Bold**: A heavy stroke that stays legible on busy taskbars and at 16 px; confident, almost signage.
- **apex-3, Apex Sharp**: Mitred peak and cut feet: more engineered and precise, still one stroke and one dot.
- **apex-4, Apex Peak**: The dot rises above the peak: a lower chevron with the point floating on top, like the commander overseeing the work.
- **apex-5, Apex Bar**: The dot stretches into a short accent crossbar: the most literal A, still airy and unmistakably Apex.
- **apex-6, Apex Handoff**: One leg stops short and the dot finishes it: the stroke hands off to the accent, as AXA hands off to you.
- **apex-7, Apex Round**: The same mark in a circle instead of a rounded square: softer, and distinct among square app icons.
- **apex-8, Apex Inverse**: Accent-colour tile with a graphite A and a white dot: the brand colour does the work, ideal for the taskbar.

These are explorations only; the app's default is unchanged (`"axa.logo"` in desktop/package.json).
Regenerate with `node desktop/scripts/make-apex-ideas.js`: the script writes the SVGs and rasterises the
PNGs itself. `apex-variations.html` is rendered to `apex-variations.png` in a browser, 1840 px wide.
