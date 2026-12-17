"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const DF = require("../lib/diff.js");

const DIFF = `diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -10,4 +10,5 @@ function x() {
 const a = 1;
-const b = 2;
-const c = 3;
+const b = 20;
+const c = 30;
+const d = 40;
 return a;
diff --git a/new.md b/new.md
new file mode 100644
--- /dev/null
+++ b/new.md
@@ -0,0 +1,2 @@
+# Title
+text
diff --git a/old.js b/old.js
deleted file mode 100644
--- a/old.js
+++ /dev/null
@@ -1 +0,0 @@
-gone();
diff --git a/img.png b/img.png
Binary files a/img.png and b/img.png differ
`;

test("a git diff becomes files with status, counts and numbered lines", () => {
  const f = DF.parse(DIFF);
  assert.deepEqual(f.map((x) => [x.path, x.status, x.added, x.removed, x.binary]), [["src/a.ts", "modified", 3, 2, false], ["new.md", "added", 2, 0, false], ["old.js", "deleted", 0, 1, false], ["img.png", "modified", 0, 0, true]]);
  const h = f[0].hunks[0];
  assert.equal(h.header, "function x() {");
  assert.deepEqual(h.lines.map((l) => [l.t, l.old, l.new]), [["ctx", 10, 10], ["del", 11, undefined], ["del", 12, undefined], ["add", undefined, 11], ["add", undefined, 12], ["add", undefined, 13], ["ctx", 13, 14]]);
  assert.deepEqual(DF.totals(f), { files: 4, added: 5, removed: 3 });
});

test("side by side pairs deletions with the additions after them", () => {
  const rows = DF.sideBySide(DF.parse(DIFF)[0].hunks[0]);
  assert.deepEqual(rows.map((r) => [r.left && r.left.t, r.right && r.right.t]), [["ctx", "ctx"], ["del", "add"], ["del", "add"], [null, "add"], ["ctx", "ctx"]]);
});

test("syntax colours escape everything and only add spans", () => {
  const h = DF.highlight(`const s = "<b>" + 42; // <script>`, "js");
  assert.ok(!h.includes("<b>") && !h.includes("<script>"));
  assert.match(h, /<span class="sy-key">const<\/span>/);
  assert.match(h, /<span class="sy-str">&quot;&lt;b&gt;&quot;<\/span>/);
  assert.match(h, /<span class="sy-num">42<\/span>/);
  assert.match(h, /<span class="sy-com">\/\/ &lt;script&gt;<\/span>/);
  assert.equal(DF.highlight("<x>", ""), "&lt;x&gt;");
  assert.equal(DF.highlight("# not a comment in js", "js").includes("sy-com"), false);
  assert.equal(DF.langOf("src/a.tsx"), "js");
  assert.equal(DF.langOf("Makefile"), "");
});
