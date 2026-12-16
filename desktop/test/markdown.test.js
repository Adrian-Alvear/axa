"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { render } = require("../lib/markdown.js");

test("HTML in a message is shown as text, never run", () => {
  const out = render('<img src=x onerror="alert(1)"> <script>alert(1)</script>');
  assert.ok(!/<img|<script/i.test(out));
  assert.match(out, /&lt;script&gt;/);
});

test("links are http(s) only and can't break out of their attribute", () => {
  assert.match(render("see [docs](https://example.com/a?b=1&c=2)"), /<a href="#" data-href="https:\/\/example.com\/a\?b=1&amp;c=2">docs<\/a>/);
  assert.ok(!/data-href="javascript/.test(render("[x](javascript:alert(1))")));
  const tricky = render('[x](https://e.com/"onmouseover="alert(1))');
  assert.ok(!/" onmouseover=|"onmouseover="/.test(tricky));
  assert.match(render("go to https://example.com/x."), /data-href="https:\/\/example.com\/x"/);
});

test("code fences keep their text verbatim and escaped, with a language label", () => {
  const out = render("```ts\nconst a = 1 < 2 && **b**;\n```");
  assert.match(out, /<span>ts<\/span>/);
  assert.match(out, /const a = 1 &lt; 2 &amp;&amp; \*\*b\*\*;/);
});

test("inline formatting, lists, headings, quotes, tables", () => {
  const out = render("# Title\n\n**bold** and *it* and `x<y`\n\n- one\n- two\n\n1. a\n2. b\n\n> quoted **b**\n\n| A | B |\n|---|---|\n| 1 | `2` |");
  assert.match(out, /<h3>Title<\/h3>/);
  assert.match(out, /<strong>bold<\/strong> and <em>it<\/em> and <code>x&lt;y<\/code>/);
  assert.match(out, /<ul><li>one<\/li><li>two<\/li><\/ul>/);
  assert.match(out, /<ol><li>a<\/li><li>b<\/li><\/ol>/);
  assert.match(out, /<blockquote><p>quoted <strong>b<\/strong><\/p><\/blockquote>/);
  assert.match(out, /<th>A<\/th><th>B<\/th>.*<td>1<\/td><td><code>2<\/code><\/td>/s);
});

test("snake_case and file names aren't turned into italics", () => {
  assert.doesNotMatch(render("edit my_file_name.ts and rate_limit"), /<em>/);
});
