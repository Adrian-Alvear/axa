// The Changes tab's model: a unified git diff split into files (path, status, +/- counts, hunks with line
// numbers), rows for a side-by-side view, and a small, safe syntax highlighter (escapes first, then wraps
// keywords, strings, comments, numbers). Pure; shared by the app page (window.AXADiff) and Node (tests).
"use strict";
(function (root) {
  /** @typedef {{ t: "add" | "del" | "ctx", text: string, old?: number, new?: number }} Line */
  /** @typedef {{ header: string, lines: Line[] }} Hunk */
  /** @typedef {{ path: string, oldPath: string, status: "added" | "deleted" | "modified" | "renamed", added: number, removed: number, binary: boolean, hunks: Hunk[] }} File */

  /** @param {string} text @returns {File[]} */
  function parse(text) {
    /** @type {File[]} */
    const files = [];
    /** @type {File | null} */
    let f = null;
    /** @type {Hunk | null} */
    let h = null;
    let o = 0, n = 0;
    for (const raw of String(text || "").split("\n")) {
      const line = raw.replace(/\r$/, "");
      const g = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      if (g) { f = { path: g[2], oldPath: g[1], status: g[1] === g[2] ? "modified" : "renamed", added: 0, removed: 0, binary: false, hunks: [] }; files.push(f); h = null; continue; }
      if (!f) continue;
      if (!h) {
        if (/^new file mode/.test(line)) f.status = "added";
        else if (/^deleted file mode/.test(line)) f.status = "deleted";
        else if (/^Binary files/.test(line)) f.binary = true;
      }
      const hh = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
      if (hh) { h = { header: hh[3].trim(), lines: [] }; f.hunks.push(h); o = Number(hh[1]); n = Number(hh[2]); continue; }
      if (!h) continue;
      if (line.startsWith("+")) { h.lines.push({ t: "add", text: line.slice(1), new: n++ }); f.added++; }
      else if (line.startsWith("-")) { h.lines.push({ t: "del", text: line.slice(1), old: o++ }); f.removed++; }
      else if (line.startsWith(" ")) h.lines.push({ t: "ctx", text: line.slice(1), old: o++, new: n++ });
      // "\ No newline at end of file" and the like are skipped
    }
    return files;
  }

  /**
   * Side-by-side rows for a hunk: context on both sides; a run of deletions paired with the run of additions after it.
   * @param {Hunk} hunk @returns {{ left: Line | null, right: Line | null }[]}
   */
  function sideBySide(hunk) {
    /** @type {{ left: Line | null, right: Line | null }[]} */
    const rows = [];
    const ls = hunk.lines;
    for (let i = 0; i < ls.length;) {
      if (ls[i].t === "ctx") { rows.push({ left: ls[i], right: ls[i] }); i++; continue; }
      const dels = [], adds = [];
      while (i < ls.length && ls[i].t === "del") dels.push(ls[i++]);
      while (i < ls.length && ls[i].t === "add") adds.push(ls[i++]);
      for (let k = 0; k < Math.max(dels.length, adds.length); k++) rows.push({ left: dels[k] || null, right: adds[k] || null });
    }
    return rows;
  }

  const esc = (/** @type {string} */ s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  const KEYWORDS = {
    js: "const let var function return if else for while do switch case break continue new class extends import from export default async await try catch finally throw typeof instanceof in of this null undefined true false void yield static get set interface type enum implements public private protected readonly as",
    py: "def return if elif else for while in not and or is None True False class import from as with try except finally raise lambda yield pass break continue global nonlocal async await self",
    sh: "if then else elif fi for in do done case esac while function return export local set echo cd exit",
    css: "",
    json: "true false null",
    go: "func return if else for range switch case break continue package import var const type struct interface map chan go defer nil true false",
    rs: "fn let mut pub use mod impl struct enum match if else for while loop return self Self true false as where trait async await",
  };
  /** @param {string} path */
  function langOf(path) {
    const ext = (/\.([A-Za-z0-9]+)$/.exec(path || "") || [])[1] || "";
    const map = /** @type {Record<string, string>} */ ({ js: "js", mjs: "js", cjs: "js", ts: "js", tsx: "js", jsx: "js", py: "py", sh: "sh", bash: "sh", zsh: "sh", css: "css", scss: "css", json: "json", go: "go", rs: "rs", yml: "sh", yaml: "sh", toml: "sh" });
    return map[ext.toLowerCase()] || "";
  }

  /**
   * One line of code as HTML with syntax colours. Everything is escaped; only <span class="sy-..."> is added.
   * @param {string} text @param {string} lang
   */
  function highlight(text, lang) {
    if (!lang) return esc(text);
    const kw = new Set((/** @type {Record<string, string>} */ (KEYWORDS)[lang] || "").split(" ").filter(Boolean));
    const comment = lang === "py" || lang === "sh" ? "#" : lang === "css" || lang === "json" ? null : "//";
    const re = /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|(\/\/.*$|#.*$|\/\*.*?\*\/)|(\b\d[\d_.]*(?:e\d+)?\b)|([A-Za-z_$][\w$]*)(\s*\()?/g;
    let out = "", last = 0, m;
    while ((m = re.exec(text))) {
      out += esc(text.slice(last, m.index));
      const [all, str, com, num, word, call] = m;
      if (str) out += `<span class="sy-str">${esc(str)}</span>`;
      else if (com) {
        const ok = com.startsWith("/*") ? lang !== "py" && lang !== "sh" : comment && com.startsWith(comment);
        if (ok) out += `<span class="sy-com">${esc(com)}</span>`;
        else { out += esc(com[0]); re.lastIndex = m.index + 1; }
      } else if (num) out += `<span class="sy-num">${esc(num)}</span>`;
      else if (word) {
        if (kw.has(word)) out += `<span class="sy-key">${esc(word)}</span>`;
        else if (call) out += `<span class="sy-fn">${esc(word)}</span>`;
        else if (/^[A-Z][a-z]\w*$/.test(word) && lang !== "sh") out += `<span class="sy-type">${esc(word)}</span>`;
        else out += esc(word);
        if (call) out += esc(call);
      } else out += esc(all);
      last = re.lastIndex;
    }
    return out + esc(text.slice(last));
  }

  /** Totals for the file list's header. @param {File[]} files */
  const totals = (files) => files.reduce((a, f) => ({ files: a.files + 1, added: a.added + f.added, removed: a.removed + f.removed }), { files: 0, added: 0, removed: 0 });

  const api = { parse, sideBySide, highlight, langOf, totals, esc };
  if (typeof module === "object" && module.exports) module.exports = api;
  else /** @type {any} */ (root).AXADiff = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
