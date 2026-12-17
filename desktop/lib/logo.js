// AXA's mark, as geometry. One definition per logo option feeds everything: the SVGs in docs/desktop/logo/,
// the inline mark in the app's pages, and the rasterised icons (lib/icons.js: exe, window, tray, installer).
// Shapes live in a unit square (0..1); a "tile" is the rounded square behind the glyph in app icons.
//
// Switching the default: change "axa.logo" in package.json (apex-light | apex | mirror | relay) and run `npm run icons`.
// Pure; shared by the page (window.AXALogo) and Node.
"use strict";
(function (root) {
  /** @typedef {{ line: number[][], w: number, c: "glyph" | "accent" } | { dot: number[], r: number, c: "glyph" | "accent" }} Shape */
  /** @typedef {{ name: string, why: string, shapes: Shape[] }} Logo */

  /** @type {Record<string, Logo>} */
  const LOGOS = {
    apex: {
      name: "Apex",
      why: "An A reduced to one confident stroke and a point: the peak is the commander, the dot is the one thing that needs you; still crisp at 16 px.",
      shapes: [
        { line: [[0.265, 0.745], [0.5, 0.255], [0.735, 0.745]], w: 0.118, c: "glyph" },
        { dot: [0.5, 0.628], r: 0.064, c: "accent" },
      ],
    },
    "apex-light": {
      name: "Apex Light",
      why: "Apex with a thinner, quieter stroke for a more editorial feel; the dot carries more of the weight (apex-1 in docs/desktop/logo/apex/).",
      shapes: [
        { line: [[0.27, 0.74], [0.5, 0.26], [0.73, 0.74]], w: 0.08, c: "glyph" },
        { dot: [0.5, 0.63], r: 0.054, c: "accent" },
      ],
    },
    mirror: {
      name: "Mirror",
      why: "AXA reads the same both ways: an X whose halves are an A and its reflection, one bar in the accent colour.",
      shapes: [
        { line: [[0.29, 0.25], [0.71, 0.75]], w: 0.1, c: "glyph" },
        { line: [[0.71, 0.25], [0.29, 0.75]], w: 0.1, c: "glyph" },
        { line: [[0.355, 0.32], [0.645, 0.32]], w: 0.085, c: "glyph" },
        { line: [[0.355, 0.68], [0.645, 0.68]], w: 0.085, c: "accent" },
      ],
    },
    relay: {
      name: "Relay",
      why: "An A drawn as a small graph: one node at the top hands work to two below, which is what AXA does with its sessions.",
      shapes: [
        { line: [[0.29, 0.73], [0.5, 0.29], [0.71, 0.73]], w: 0.075, c: "glyph" },
        { line: [[0.385, 0.575], [0.615, 0.575]], w: 0.075, c: "glyph" },
        { dot: [0.29, 0.73], r: 0.085, c: "glyph" },
        { dot: [0.71, 0.73], r: 0.085, c: "glyph" },
        { dot: [0.5, 0.29], r: 0.1, c: "accent" },
      ],
    },
  };
  const DEFAULT = "apex-light"; // keep in step with "axa.logo" in package.json (the page uses it until settings load)

  // The mark's colours: one ink (light on the graphite tile, or the text colour without a tile) and one accent
  const COLORS = { tile: "#1d1d21", glyph: "#f4f4f5", accent: "#5ec2dc", glyphOnLight: "#1c1c1f", accentOnLight: "#0f7490" };

  /** @param {string | undefined} name */
  const pick = (name) => LOGOS[name || ""] || LOGOS[DEFAULT];

  const n = (/** @type {number} */ v) => +(v * 100).toFixed(2);

  /**
   * The mark as SVG markup (100x100 viewBox).
   * @param {string} [name]
   * @param {{ tile?: boolean, glyph?: string, accent?: string, tileColor?: string, size?: number, title?: string }} [o]
   *   tile: draw the rounded graphite square (app icon); without it the glyph is drawn a little larger, for use on a page.
   */
  function svg(name, o = {}) {
    const logo = pick(name), tile = o.tile !== false;
    const glyph = o.glyph || (tile ? COLORS.glyph : COLORS.glyphOnLight), accent = o.accent || (tile ? COLORS.accent : COLORS.accentOnLight);
    const k = tile ? 1 : 1.32; // without the tile the glyph fills more of the box
    const at = (/** @type {number} */ v) => n(0.5 + (v - 0.5) * k);
    const body = logo.shapes.map((s) => {
      const col = s.c === "accent" ? accent : glyph;
      if ("dot" in s) return `<circle data-c="${s.c}" cx="${at(s.dot[0])}" cy="${at(s.dot[1])}" r="${n(s.r * k)}" fill="${col}"/>`;
      return `<polyline data-c="${s.c}" points="${s.line.map((p) => `${at(p[0])},${at(p[1])}`).join(" ")}" fill="none" stroke="${col}" stroke-width="${n(s.w * k)}" stroke-linecap="round" stroke-linejoin="round"/>`;
    }).join("");
    const size = o.size ? ` width="${o.size}" height="${o.size}"` : "";
    const title = o.title ? `<title>${o.title}</title>` : "";
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"${size} role="img" aria-label="${o.title || "AXA"}">${title}${tile ? `<rect width="100" height="100" rx="22" fill="${o.tileColor || COLORS.tile}"/>` : ""}${body}</svg>`;
  }

  const api = { LOGOS, DEFAULT, COLORS, pick, svg };
  if (typeof module === "object" && module.exports) module.exports = api;
  else /** @type {any} */ (root).AXALogo = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
