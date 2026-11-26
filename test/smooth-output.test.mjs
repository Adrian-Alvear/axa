// Smoother frames for less (docs: the smoothness task): only the cells that changed are written, and what the
// terminal shows afterwards is exactly the new frame.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { patchRow, rowsOut } from "../src/tui/app.mjs";

const hasTmux = spawnSync("tmux", ["-V"]).status === 0;
const E = "\x1b";

test("a packet moving one cell writes a few bytes, not the row; nearby changes share one cursor move", () => {
  const row = (at) => "─".repeat(at) + `${E}[35m•${E}[0m` + "─".repeat(150 - at);
  const o = rowsOut([row(11)], [row(10)], true);
  assert.equal(o, `${E}[1;11H${E}[0m─${E}[0;35m•${E}[0m`);
  // two changes 3 cells apart: one run; 20 apart: two
  const abc = "abcdefghijklmnopqrstuvwxyz";
  assert.equal((patchRow(abc, "AbcdEfghijklmnopqrstuvwxyz", 0).match(/H/g) || []).length, 1);
  assert.equal((patchRow(abc, "Abcdefghijklmnopqrstuvwxyz".replace("z", "Z"), 0).match(/H/g) || []).length, 2);
  // colours: codes add up until a reset; an unchanged cell carried inside a run keeps its own colour
  assert.equal(patchRow(`${E}[2m${E}[31mab${E}[0mc`, `${E}[2m${E}[31mXb${E}[0mY`, 0), `${E}[1;1H${E}[0;2;31mXb${E}[0mY${E}[0m`);
  // a held unchanged cell in another colour, then back: the colour is switched back too
  const o2 = patchRow(`${E}[31ma${E}[32mb${E}[31mc`, `${E}[31mA${E}[32mb${E}[31mC`, 0);
  assert.equal(o2, `${E}[1;1H${E}[0;31mA${E}[0;31;32mb${E}[0;31;32;31mC${E}[0m`, "(the codes as they add up in the row: red, green, red)");
  // not cell by cell: wide characters, other escapes, another width -> the whole row as before
  assert.equal(patchRow("日本", "abcd", 0), null);
  assert.equal(patchRow(`a${E}]8;;x${E}\\b`, "ab", 0), null);
  assert.equal(patchRow("abc", "abcd", 0), null);
  assert.match(rowsOut(["日本"], ["abcd"], true), /2K/);
  assert.match(rowsOut(["abc"], ["abd"]), /2K/, "without patching: as before");
});

test("in a real terminal: after a patched frame the screen is exactly the new frame", { skip: !hasTmux && "tmux not installed" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "axa-patch-")), sock = `axa-patch-test-${process.pid}`;
  const f1 = ["╭─────•─── ✻ design", `${E}[33m▲ search${E}[0m ▁▂▃ waiting`];
  const f2 = ["╭───────•─ ✶ design", `${E}[31m▲ search${E}[0m ▁▂▄ waiting`];
  writeFileSync(join(dir, "a"), "\x1b[?7l" + rowsOut(f1, [], true));
  writeFileSync(join(dir, "b"), rowsOut(f2, f1, true));
  const t = (...a) => spawnSync("tmux", ["-L", sock, "-f", "/dev/null", ...a], { encoding: "utf8" });
  try {
    assert.equal(t("new-session", "-d", "-x", "30", "-y", "3", `cat ${join(dir, "a")}; sleep 0.4; cat ${join(dir, "b")}; sleep 30`).status, 0);
    spawnSync("sleep", ["0.9"]);
    const shot = t("capture-pane", "-p", "-e").stdout.split("\n");
    const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, "").trimEnd();
    assert.deepEqual(shot.slice(0, 2).map(plain), f2.map(plain));
    assert.match(shot[1], /\x1b\[31m▲ search/, "the new colour");
  } finally { t("kill-server"); }
});

test("random rows: the patched screen is always the new row, cell for cell and colour for colour", () => {
  const cols = ["31", "32", "2", "1;33", "38;2;10;20;30", "0", ""];
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const mk = (w) => { let s = ""; for (let i = 0; i < w; i++) { if (rnd(10) < 3) s += `${E}[${cols[rnd(cols.length)]}m`; s += "ab─•✻ "[rnd(6)]; } return s + `${E}[0m`; };
  // a terminal's view: the style in force (codes replayed, resets clear it) and the character, per column
  const style = (sgr) => { const p = sgr.split(";"), st = []; for (let i = 0; i < p.length;) { if (p[i] === "0" || p[i] === "") { st.length = 0; i++; } else if (p[i] === "38") { st.push(p.slice(i, i + 5).join(";")); i += 5; } else st.push(p[i++]); } return st.join(";"); };
  const paintInto = (screen, o) => { let x = 0, sgr = ""; for (const m of o.matchAll(/\x1b\[(\d+);(\d+)H|\x1b\[([0-9;]*)m|([^\x1b])/g)) { if (m[1]) x = +m[2] - 1; else if (m[3] !== undefined) sgr = !m[3] || m[3] === "0" ? "" : sgr ? `${sgr};${m[3]}` : m[3]; else screen[x++] = [style(sgr), m[4]]; } return screen; };
  for (let k = 0; k < 800; k++) {
    const w = 1 + rnd(30), a = mk(w), b = rnd(2) ? mk(w) : a.replace(/[ab─•✻ ](?![^\x1b]*m)/g, (ch) => (rnd(10) === 0 ? "x" : ch));
    if (a === b) continue;
    const o = patchRow(a, b, 0);
    assert.deepEqual(paintInto(paintInto([], a), o), paintInto([], b), JSON.stringify([a, b, o]));
  }
});
