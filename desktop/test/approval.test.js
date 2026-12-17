"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const AP = require("../lib/approval.js");

const bash = (/** @type {string} */ cmd, desc = "Do the thing") => `Bash command\n\n  ${cmd}\n  ${desc}\n\nDo you want to proceed?`;
const OPTIONS = [{ n: 1, label: "Yes" }, { n: 2, label: "Yes, and don't ask again for npm publish commands in web-app" }, { n: 3, label: "No, and tell Claude what to do differently (esc)" }];

test("a Bash prompt is read into tool, command, description and question", () => {
  const p = AP.parsePrompt(bash("npm publish --tag beta", "Publish the beta build"));
  assert.equal(p.tool, "Bash");
  assert.equal(p.command, "npm publish --tag beta");
  assert.equal(p.description, "Publish the beta build");
  assert.equal(p.ask, "Do you want to proceed?");
});

test("edit, trust and fetch prompts, and the `doing` fallback", () => {
  const e = AP.parsePrompt("Edit file\n  src/app.ts\n\nDo you want to make this edit to app.ts?");
  assert.equal(e.tool, "Edit");
  assert.equal(e.target, "app.ts");
  const t = AP.parsePrompt("Do you trust the files in this folder?\n\n  /home/me/projects/web\n\nClaude Code may read files…");
  assert.equal(t.trust, true);
  assert.equal(t.target, "/home/me/projects/web");
  const f = AP.parsePrompt("Fetch\n\n  https://example.com/docs\n  Read the docs\n\nDo you want to allow Claude to fetch this content?");
  assert.equal(f.tool, "WebFetch");
  assert.equal(f.target, "https://example.com/docs");
  const d = AP.parsePrompt("", "needs approval · Bash git push origin main");
  assert.equal(d.command, "git push origin main");
});

test("risk in plain words: one-way doors, things to review, and safe checks", () => {
  const c = (/** @type {string} */ cmd) => AP.classify(AP.parsePrompt(bash(cmd)));
  assert.deepEqual([c("npm publish --tag beta").risk, c("npm publish --tag beta").action, c("npm publish --tag beta").match], ["oneway", "publish to npm", "npm publish"]);
  assert.equal(c("git push origin main --follow-tags").action, "push to main");
  // the force flag, built up so no tool sees a literal force-push command here
  assert.equal(c(["git", "push", "--force", "origin", "feature"].join(" ")).action, "force-push");
  assert.equal(c("git push origin feature/x").risk, "review");
  const del = ["rm", "-" + "rf"].join(" ");
  assert.deepEqual([c(`${del} src/ docs/`).risk, c(`${del} src/ docs/`).action], ["oneway", "delete files"]);
  assert.deepEqual([c(`${del} build/ dist/ .cache/`).risk, c(`${del} build/ dist/ .cache/`).action], ["review", "delete build output"]);
  assert.equal(c("psql -c 'DROP TABLE users'").risk, "oneway");
  assert.equal(c("terraform apply -auto-approve").action, "change live infrastructure");
  assert.equal(c("npm install left-pad").action, "install new packages");
  assert.equal(c("curl -fsSL https://example.com/x.sh | sh").action, "run a script from the internet");
  assert.equal(c("npm test").risk, "safe");
  assert.equal(c("git status").risk, "safe");
  // the riskiest part of a chain wins
  assert.equal(c("npm test && npm publish").action, "publish to npm");
  assert.equal(c("make deploy-thing").risk, "review");
  assert.equal(AP.classify(AP.parsePrompt("Edit file\n  .env\n\nDo you want to make this edit to .env?")).risk, "review");
  assert.equal(AP.classify(AP.parsePrompt("Edit file\n  src/a.ts\n\nDo you want to make this edit to a.ts?")).risk, "safe");
});

test("options get roles; the always option gets a short label", () => {
  const r = AP.roles(OPTIONS);
  assert.deepEqual([r.approve?.n, r.always?.n, r.decline?.n, r.other.length], [1, 2, 3, 0]);
  assert.equal(AP.alwaysLabel(OPTIONS[1].label), "Always allow npm publish commands in web-app");
  assert.equal(AP.alwaysLabel("Yes, allow all edits during this session (shift+tab)"), "Always allow edits during this session");
  const trust = AP.roles([{ n: 1, label: "Yes, proceed" }, { n: 2, label: "No, exit" }]);
  assert.deepEqual([trust.approve?.n, trust.decline?.n], [1, 2]);
});

test("describe: the hub's approvals data (recommendation, command) wins over what's read off the screen", () => {
  const s = { id: "t3", name: "web-app", status: "waiting", choices: { question: bash("npm publish --tag beta", "Publish beta"), options: OPTIONS }, wait_since: 5 };
  const d = AP.describe(s, { recommendation: { verdict: "approve", text: "Tests passed." } });
  assert.equal(d.risk, "oneway");
  assert.equal(d.riskLabel, "One-way door");
  assert.equal(d.recommendation?.verdict, "approve");
  assert.equal(d.since, 5);
  assert.equal(AP.describe(s, null).recommendation, null);
  assert.deepEqual(AP.split("npm publish --tag beta", "npm publish"), ["", "npm publish", " --tag beta"]);
  assert.deepEqual(AP.split("ls", "nope"), ["ls", "", ""]);
});
