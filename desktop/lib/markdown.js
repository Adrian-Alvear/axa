// A small, safe Markdown renderer for chat bubbles: everything is HTML-escaped first, then a known set of
// constructs is turned into tags (headings, bold, italic, inline code, fenced code, lists, quotes, links,
// tables, rules). Links are http(s) only and carry data-href (the app opens them in the browser).
// Works in the app page (window.AXAMarkdown) and in Node (tests).
"use strict";
(function (root) {
  const esc = (/** @type {string} */ s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

  /** inline constructs, on already-escaped text @param {string} s */
  function inline(s) {
    /** @type {string[]} */
    const codes = [];
    s = s.replace(/`([^`\n]+)`/g, (_m, c) => `\u0000${codes.push(c) - 1}\u0000`);
    s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, t, u) => `<a href="#" data-href="${u}">${t}</a>`);
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,;:!?'"])/g, (_m, pre, u) => `${pre}<a href="#" data-href="${u}">${u}</a>`);
    s = s.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>").replace(/__([^_\n]+)__/g, "<strong>$1</strong>");
    s = s.replace(/(^|[^*\w])\*([^*\n]+)\*(?![*\w])/g, "$1<em>$2</em>").replace(/(^|[^_\w])_([^_\n]+)_(?![_\w])/g, "$1<em>$2</em>");
    s = s.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
    // eslint-disable-next-line no-control-regex -- NUL marks where inline code goes back in
    return s.replace(/\u0000(\d+)\u0000/g, (_m, i) => `<code>${codes[Number(i)]}</code>`);
  }

  const cells = (/** @type {string} */ row) => row.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

  /** @param {string} src @returns {string} */
  function render(src) {
    const lines = esc(String(src ?? "").replace(/\r\n?/g, "\n")).split("\n");
    /** @type {string[]} */
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const fence = /^\s*(```|~~~)\s*([\w+-]*)\s*$/.exec(line);
      if (fence) {
        const body = [];
        i++;
        while (i < lines.length && !new RegExp(`^\\s*${fence[1]}\\s*$`).test(lines[i])) body.push(lines[i++]);
        i++;
        out.push(`<div class="code"><div class="code-head"><span>${fence[2] || "text"}</span><button class="copy" type="button">Copy</button></div><pre><code>${body.join("\n")}</code></pre></div>`);
        continue;
      }
      if (!line.trim()) { i++; continue; }
      const h = /^(#{1,4})\s+(.*)$/.exec(line);
      if (h) { out.push(`<h${h[1].length + 2}>${inline(h[2])}</h${h[1].length + 2}>`); i++; continue; }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push("<hr>"); i++; continue; }
      if (/^\s*&gt;\s?/.test(line)) {
        const q = [];
        while (i < lines.length && /^\s*&gt;\s?/.test(lines[i])) q.push(lines[i++].replace(/^\s*&gt;\s?/, ""));
        out.push(`<blockquote>${render(q.join("\n").replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&"))}</blockquote>`);
        continue;
      }
      if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
        const head = cells(line);
        i += 2;
        const rows = [];
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
        out.push(`<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`);
        continue;
      }
      const li = /^\s*([-*+]|\d+[.)])\s+/;
      if (li.test(line)) {
        const ordered = /^\s*\d/.test(line);
        const items = [];
        while (i < lines.length && (li.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
          if (li.test(lines[i])) items.push(lines[i].replace(li, "")); else items[items.length - 1] += " " + lines[i].trim();
          i++;
        }
        const tag = ordered ? "ol" : "ul";
        out.push(`<${tag}>${items.map((t) => `<li>${inline(t)}</li>`).join("")}</${tag}>`);
        continue;
      }
      const para = [];
      while (i < lines.length && lines[i].trim() && !/^\s*(```|~~~|#{1,4}\s|&gt;|\|)/.test(lines[i]) && !li.test(lines[i])) para.push(lines[i++]);
      if (!para.length) { out.push(`<p>${inline(lines[i++])}</p>`); continue; }
      out.push(`<p>${para.map(inline).join("<br>")}</p>`);
    }
    return out.join("\n");
  }

  const api = { render, esc, inline: (/** @type {string} */ s) => inline(esc(s)) };
  if (typeof module === "object" && module.exports) module.exports = api;
  else /** @type {any} */ (root).AXAMarkdown = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
