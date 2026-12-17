#!/usr/bin/env node
// A stand-in AXA hub for tests, demos and screenshots. Same access rules as the real one (src/core/server.mjs):
// Host must be localhost:<port> or 127.0.0.1:<port>; the API wants the axa_token cookie; answering a prompt
// needs a user client (x-axa-client or a same-origin page). Fake sessions with transcripts, three pending
// approvals, a commander that "streams" its replies, diffs, screens and usage. It never touches the real daemon.
//
// It also serves the endpoints DESIGN.md proposes, with realistic sample data from scripts/demo-assets/:
//   GET /api/terms/:id/transcript   typed conversation items          (--legacy turns this off: 404)
//   GET /api/approvals               every waiting request, with AXA's recommendation
//   GET /api/terms/:id/overview      goal, progress steps, files touched, checks, tokens and cost
//   GET /api/terms/:id/images        screenshots the session saved (before/after pairs)
//   GET /api/terms/:id/artifacts     files it produced (reports, docs, HTML, PDF, packages)
//   GET /api/terms/:id/previews      live URLs it runs (served for real on --preview-port and the next port)
//   GET /api/terms/:id/file?path=    the bytes of one listed image or artifact
//
//   node scripts/demo-hub.js [--port=4798] [--preview-port=4811] [--token-file=<path>] [--legacy]
//   POST /__demo/status {"id":"t2","status":"waiting",...}   change a session
//   POST /__demo/pause {"ms":12000}                           act like the daemon is down for a while
"use strict";

const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const DIFFLIB = require("../lib/diff.js");

const H = os.homedir();
const P = (/** @type {string} */ n) => path.join(H, "projects", n);
const ASSETS = path.join(__dirname, "demo-assets");
const A = (/** @type {string} */ rel) => path.join(ASSETS, rel);
const PROJECTS = [
  { name: "api-server", path: P("api-server") },
  { name: "web-app", path: P("web-app") },
  { name: "mobile", path: P("mobile") },
  { name: "infra", path: P("infra") },
  { name: "docs", path: P("docs") },
  { name: "billing", path: P("billing") },
  { name: "data-pipeline", path: P("data-pipeline") },
];

/** A Claude Code permission prompt for a Bash command, as the hub reads it off the screen. @param {string} cmd @param {string} desc @param {string} scope */
const bashPrompt = (cmd, desc, scope) => ({
  question: `Bash command\n\n  ${cmd}\n  ${desc}\n\nDo you want to proceed?`,
  options: [{ n: 1, label: "Yes" }, { n: 2, label: `Yes, and don't ask again for ${scope}` }, { n: 3, label: "No, and tell Claude what to do differently (esc)" }],
  cursor: 0,
});
const PROMPTS = {
  t3: bashPrompt("npm publish --tag beta", "Publish the beta build of @acme/web-app to npm", "npm publish commands in web-app"),
  t7: bashPrompt("git push origin main --follow-tags", "Push the 3.2.0 release commit and its tag to main", "git push commands in mobile"),
  t8: bashPrompt("rm -rf build/ dist/ .cache/", "Remove stale build output before a clean rebuild", "rm commands in infra"),
};
const RECOMMEND = {
  t3: { verdict: "approve", text: "Approve: the build and all 214 tests passed, and the beta tag means nobody on `latest` gets it." },
  t7: { verdict: "decline", text: "Hold off: CI on main has been red since 09:40 (billing's rounding bug). Push once that fix lands." },
  t8: { verdict: "approve", text: "Approve: these are generated folders, nothing in them is tracked by git, and the rebuild recreates them." },
};
// what happens after an approval, per session
const OUTCOMES = {
  t3: { tool: "npm publish --tag beta", result: "+ @acme/web-app@2.4.0-beta.0", text: "Published **@acme/web-app@2.4.0-beta.0** with the `beta` tag. Install it with:\n\n```sh\nnpm i @acme/web-app@beta\n```", report: "Published 2.4.0-beta.0" },
  t7: { tool: "git push origin main --follow-tags", result: "main -> main, v3.2.0 -> v3.2.0", text: "Pushed **3.2.0** and its tag to `main`. The store build starts from CI.", report: "Pushed 3.2.0 to main" },
  t8: { tool: "rm -rf build/ dist/ .cache/", result: "freed 412 MB", text: "Removed `build/`, `dist/` and `.cache/` (412 MB). The clean rebuild passed in 2m 41s.", report: "Clean rebuild passed" },
};

/** @param {number} now */
function demoState(now = Date.now()) {
  const m = (/** @type {number} */ min) => now - min * 60_000;
  /** @type {any[]} */
  const sessions = [
    { id: "t1", name: "AXA", mode: "axa", alive: true, status: "ready", cwd: H, created: m(240), last_event_at: m(3), started: true, chat: "c0000001-0000-4000-8000-000000000001" },
    { id: "t3", name: "web-app: release beta", mode: "claude", alive: true, status: "waiting", awaiting_permission: true, doing: "needs approval · Bash npm publish --tag beta", choices: PROMPTS.t3, cwd: P("web-app"), created: m(50), last_event_at: m(1), started: true, wait_since: m(1) },
    { id: "t7", name: "mobile: release 3.2", mode: "claude", alive: true, status: "waiting", awaiting_permission: true, doing: "needs approval · Bash git push origin main --follow-tags", choices: PROMPTS.t7, cwd: P("mobile"), created: m(70), last_event_at: m(4), started: true, wait_since: m(4) },
    { id: "t8", name: "infra: clean rebuild", mode: "claude", alive: true, status: "waiting", awaiting_permission: true, doing: "needs approval · Bash rm -rf build/ dist/ .cache/", choices: PROMPTS.t8, cwd: P("infra"), created: m(20), last_event_at: m(7), started: true, wait_since: m(7) },
    { id: "t2", name: "api-server: rate limits", mode: "claude", alive: true, status: "working", doing: "Running the test suite", tool: "Bash", cwd: P("api-server"), created: m(35), last_event_at: m(1.6), started: true, turn_start: m(6),
      // helpers as the hub reports them (events.mjs), and tickets as axa/tickets may (docs/tickets/DESIGN.md)
      helpers: [{ id: "h1", type: "general-purpose", desc: "Load-test the limiter on staging", status: "done", start: m(14), at: m(9), calls: 18 }, { id: "h2", type: "axa:reviewer", desc: "Review the limiter diff", status: "running", start: m(2.5), at: m(0.3), calls: 6 }],
      tickets: [{ id: "API-142", title: "Per-key rate limits", status: "in progress" }, { id: "API-151", title: "Document the 429 response", status: "open" }] },
    { id: "t6", name: "data-pipeline: backfill", mode: "claude", alive: true, status: "working", doing: "Editing src/jobs/backfill.ts", cwd: P("data-pipeline"), created: m(90), last_event_at: m(2), started: true,
      helpers: [{ id: "h3", type: "Explore", desc: "Find every job that writes the events table", status: "running", start: m(1.2), at: m(0.1), calls: 11 }] },
    { id: "t4", name: "docs: API reference", mode: "claude", alive: true, status: "done", last_report: "Regenerated the API reference and fixed 4 broken links.", cwd: P("docs"), created: m(180), last_event_at: m(38), started: true },
    { id: "t5", name: "billing: invoice migration", mode: "claude", alive: true, status: "failed", error: "Tests failed: 3 of 128 (invoice totals off by one cent)", cwd: P("billing"), created: m(300), last_event_at: m(95), started: true },
  ];
  /** @type {Record<string, any[]>} */
  const transcripts = {
    t1: [
      { type: "user", text: "What's everyone working on? Anything that needs me?", at: m(6) },
      { type: "thinking", text: "Check every session's status first, then look closer at anything waiting or failed.", at: m(6) },
      { type: "tool", tool: "list_sessions", summary: "8 sessions", at: m(6) },
      { type: "tool", tool: "read_screen", summary: "web-app: release beta", at: m(5.8) },
      { type: "tool", tool: "read_screen", summary: "mobile: release 3.2", at: m(5.8) },
      { type: "tool", tool: "read_screen", summary: "billing: invoice migration", at: m(5.7) },
      { type: "assistant", text: "Here's where things stand:\n\n| Session | Status | Note |\n|---|---|---|\n| **web-app: release beta** | needs you | wants to `npm publish --tag beta` |\n| **mobile: release 3.2** | needs you | wants to push to `main` |\n| **infra: clean rebuild** | needs you | wants to delete build output |\n| api-server: rate limits | working | running the test suite |\n| data-pipeline: backfill | working | editing the backfill job |\n| docs: API reference | done | regenerated, 4 links fixed |\n| billing: invoice migration | failed | 3 tests off by one cent |\n\nThree requests wait for you; I'd approve the beta publish and the cleanup, and **hold the push to main** until billing is fixed, because CI on main is red.\n\nWant me to start a fix session for billing?", at: m(5.5) },
    ],
    t2: [
      { type: "user", text: "Add per-key rate limits to the public API: 100 req/min by default, configurable per plan. Keep the existing tests green.", at: m(35) },
      { type: "thinking", text: "Find where requests are authenticated; the limiter should sit right after the key is known.", at: m(34) },
      { type: "tool", tool: "Grep", summary: "apiKey middleware", at: m(34) },
      { type: "tool", tool: "Read", summary: "src/middleware/auth.ts", at: m(34) },
      { type: "tool", tool: "Read", summary: "src/plans.ts", at: m(33) },
      { type: "assistant", text: "The key is resolved in `src/middleware/auth.ts`, so the limiter goes right after it. I'll use a sliding window in Redis, keyed by API key:", at: m(32) },
      { type: "tool", tool: "Write", summary: "src/middleware/rateLimit.ts", at: m(30) },
      { type: "tool", tool: "Edit", summary: "src/plans.ts", at: m(29) },
      { type: "tool", tool: "Edit", summary: "src/app.ts", at: m(29) },
      { type: "tool", tool: "Write", summary: "test/rateLimit.test.ts", at: m(27) },
      { type: "assistant", text: "Added the middleware:\n\n```ts\nexport function rateLimit(plans: Plans) {\n  return async (req: Request, res: Response, next: NextFunction) => {\n    const limit = plans.limitFor(req.apiKey) ?? 100;\n    const used = await window.hit(`rl:${req.apiKey.id}`, 60_000);\n    res.setHeader(\"RateLimit-Remaining\", Math.max(0, limit - used));\n    if (used > limit) return res.status(429).json({ error: \"rate_limited\" });\n    next();\n  };\n}\n```\n\nThe load test on staging adds **0.8 ms at p95** (report in Artifacts). Now running the full suite.", at: m(8) },
      { type: "tool", tool: "Bash", summary: "npm test", at: m(6) },
    ],
    t3: [
      { type: "user", text: "Cut a beta release of web-app: bump the version, build, and publish with the beta tag.", at: m(50) },
      { type: "tool", tool: "Bash", summary: "npm version prerelease --preid beta", at: m(48) },
      { type: "tool", tool: "Bash", summary: "npm run build", at: m(45) },
      { type: "tool", tool: "Bash", summary: "npx playwright test", result: "38 passed", at: m(30) },
      { type: "tool", tool: "Bash", summary: "node scripts/shots.mjs", result: "3 screenshots", at: m(12) },
      { type: "assistant", text: "Version is now **2.4.0-beta.0**, the build passed (bundle 412 kB, down 3%) and all 38 end-to-end tests pass. Screenshots of the new pricing page are in the panel. Publishing next.", at: m(2) },
      { type: "tool", tool: "Bash", summary: "npm publish --tag beta", at: m(1) },
    ],
    t7: [
      { type: "user", text: "Ship mobile 3.2: bump, changelog, tag, push.", at: m(70) },
      { type: "tool", tool: "Edit", summary: "package.json", at: m(60) },
      { type: "tool", tool: "Edit", summary: "CHANGELOG.md", at: m(59) },
      { type: "tool", tool: "Bash", summary: "git commit -am \"Release 3.2.0\" && git tag v3.2.0", at: m(10) },
      { type: "assistant", text: "Release commit and tag **v3.2.0** are ready. Pushing to `main` starts the store build.", at: m(5) },
      { type: "tool", tool: "Bash", summary: "git push origin main --follow-tags", at: m(4) },
    ],
    t8: [
      { type: "user", text: "The CI cache is stale; do a clean rebuild of infra's images.", at: m(20) },
      { type: "tool", tool: "Bash", summary: "du -sh build dist .cache", result: "412 MB", at: m(9) },
      { type: "assistant", text: "Old build output takes 412 MB and is from last week's base image. I'll delete it and rebuild.", at: m(8) },
      { type: "tool", tool: "Bash", summary: "rm -rf build/ dist/ .cache/", at: m(7) },
    ],
    t4: [
      { type: "user", text: "Regenerate the API reference from the OpenAPI spec and fix broken links.", at: m(180) },
      { type: "tool", tool: "Bash", summary: "npm run docs:api", at: m(170) },
      { type: "tool", tool: "Bash", summary: "npx linkinator ./site", at: m(160) },
      { type: "tool", tool: "Edit", summary: "docs/guides/auth.md", at: m(150) },
      { type: "assistant", text: "Done. The API reference is regenerated, and I fixed **4 broken links** (two moved guides, two old anchors). `npm run docs:check` passes.", at: m(38) },
    ],
    t5: [
      { type: "user", text: "Migrate invoices to the new money type (integer cents).", at: m(300) },
      { type: "tool", tool: "Edit", summary: "src/invoice.ts", at: m(200) },
      { type: "tool", tool: "Bash", summary: "npm test", result: "3 failed, 125 passed", at: m(96) },
      { type: "assistant", text: "Three tests fail: invoice totals are off by one cent when a discount is applied. The old code rounded per line; the new code rounds once at the end. I stopped here so you can choose which rule is right.", at: m(95) },
    ],
    t6: [
      { type: "user", text: "Backfill the events table for March with the new schema.", at: m(90) },
      { type: "tool", tool: "Read", summary: "src/jobs/backfill.ts", at: m(3) },
      { type: "tool", tool: "Edit", summary: "src/jobs/backfill.ts", at: m(2) },
    ],
  };
  return { sessions, transcripts };
}

const DIFFS = {
  t2: `diff --git a/src/middleware/rateLimit.ts b/src/middleware/rateLimit.ts
new file mode 100644
--- /dev/null
+++ b/src/middleware/rateLimit.ts
@@ -0,0 +1,18 @@
+import type { NextFunction, Request, Response } from "express";
+import { SlidingWindow } from "../redis/window";
+import type { Plans } from "../plans";
+
+const window = new SlidingWindow({ prefix: "rl" });
+
+// 100 requests a minute unless the key's plan says otherwise
+export function rateLimit(plans: Plans) {
+  return async (req: Request, res: Response, next: NextFunction) => {
+    const limit = plans.limitFor(req.apiKey) ?? 100;
+    const used = await window.hit(\`rl:\${req.apiKey.id}\`, 60_000);
+    res.setHeader("RateLimit-Limit", limit);
+    res.setHeader("RateLimit-Remaining", Math.max(0, limit - used));
+    if (used > limit) return res.status(429).json({ error: "rate_limited" });
+    next();
+  };
+}
+
diff --git a/src/plans.ts b/src/plans.ts
--- a/src/plans.ts
+++ b/src/plans.ts
@@ -1,12 +1,19 @@
 export type Plan = "starter" | "pro" | "team";

 export interface PlanLimits {
   projects: number;
-  requests: number;
+  requestsPerMonth: number;
+  requestsPerMinute: number;
 }

 export const LIMITS: Record<Plan, PlanLimits> = {
-  starter: { projects: 3, requests: 50_000 },
-  pro: { projects: Infinity, requests: 500_000 },
-  team: { projects: Infinity, requests: 5_000_000 },
+  starter: { projects: 3, requestsPerMonth: 50_000, requestsPerMinute: 100 },
+  pro: { projects: Infinity, requestsPerMonth: 500_000, requestsPerMinute: 1_000 },
+  team: { projects: Infinity, requestsPerMonth: 5_000_000, requestsPerMinute: 5_000 },
 };
+
+export class Plans {
+  limitFor(key: { plan?: Plan }) {
+    return key.plan ? LIMITS[key.plan].requestsPerMinute : undefined;
+  }
+}
diff --git a/src/app.ts b/src/app.ts
--- a/src/app.ts
+++ b/src/app.ts
@@ -12,8 +12,10 @@ const app = express();
 app.use(json());
 app.use(requestId());
 app.use(auth(keys));
+app.use(rateLimit(new Plans()));
 app.use("/v1", routes);

-app.listen(port);
+app.listen(port, () => {
+  log.info({ port }, "api up");
+});
 export default app;
diff --git a/test/rateLimit.test.ts b/test/rateLimit.test.ts
new file mode 100644
--- /dev/null
+++ b/test/rateLimit.test.ts
@@ -0,0 +1,14 @@
+import { describe, expect, it } from "vitest";
+import { client } from "./helpers";
+
+describe("rate limits", () => {
+  it("answers 429 after the plan's limit", async () => {
+    const c = client({ plan: "starter" });
+    for (let i = 0; i < 100; i++) await c.get("/v1/ping");
+    const res = await c.get("/v1/ping");
+    expect(res.status).toBe(429);
+    expect(res.headers["retry-after"]).toBeDefined();
+  });
+});
+
diff --git a/src/legacy/throttle.ts b/src/legacy/throttle.ts
deleted file mode 100644
--- a/src/legacy/throttle.ts
+++ /dev/null
@@ -1,6 +0,0 @@
-// Old global throttle: one bucket for every key.
-let bucket = 0;
-export function throttle() {
-  bucket++;
-  return bucket < 10_000;
-}
`,
  t3: `diff --git a/package.json b/package.json
--- a/package.json
+++ b/package.json
@@ -1,6 +1,6 @@
 {
   "name": "@acme/web-app",
-  "version": "2.3.2",
+  "version": "2.4.0-beta.0",
   "private": false,
   "type": "module",
diff --git a/src/pricing/Plans.tsx b/src/pricing/Plans.tsx
--- a/src/pricing/Plans.tsx
+++ b/src/pricing/Plans.tsx
@@ -4,9 +4,14 @@ import { PlanCard } from "./PlanCard";
 export function Plans() {
-  const plans = usePlans();
+  const [yearly, setYearly] = useState(true);
+  const plans = usePlans({ yearly });
   return (
     <section className="plans">
+      <BillingToggle yearly={yearly} onChange={setYearly} />
       {plans.map((p) => (
-        <PlanCard key={p.id} plan={p} />
+        <PlanCard key={p.id} plan={p} popular={p.id === "pro"} />
       ))}
     </section>
   );
`,
  t5: `diff --git a/src/invoice.ts b/src/invoice.ts
--- a/src/invoice.ts
+++ b/src/invoice.ts
@@ -20,7 +20,7 @@ export function totalCents(lines: Line[], discount = 0) {
-  return lines.reduce((sum, l) => sum + Math.round(l.cents * (1 - discount)), 0);
+  return Math.round(lines.reduce((sum, l) => sum + l.cents, 0) * (1 - discount));
 }
`,
};

/** Overviews (proposed GET /api/terms/:id/overview). @param {number} now */
function overviews(now) {
  const m = (/** @type {number} */ min) => now - min * 60_000;
  const files = (/** @type {string} */ id) => DIFFLIB.parse(/** @type {any} */ (DIFFS)[id] || "").map((f) => ({ path: f.path, status: f.status, added: f.added, removed: f.removed }));
  return /** @type {Record<string, any>} */ ({
    t2: { goal: "Add per-key rate limits to the public API: 100 requests a minute by default, configurable per plan, with the existing tests green.", branch: "axa/rate-limits", started: m(35),
      steps: [{ text: "Find where API keys are resolved", state: "done" }, { text: "Write the sliding-window limiter", state: "done" }, { text: "Make the limit configurable per plan", state: "done" }, { text: "Load-test on staging", state: "done" }, { text: "Run the full test suite", state: "doing" }, { text: "Open a pull request", state: "todo" }],
      files: files("t2"), checks: [{ name: "Typecheck", state: "pass" }, { name: "Lint", state: "pass" }, { name: "Unit tests", state: "running", detail: "212 of 340" }, { name: "Load test", state: "pass", detail: "p95 +0.8 ms" }] },
    t3: { goal: "Cut a beta release of web-app: bump the version, build, and publish with the beta tag.", branch: "release/2.4.0-beta", started: m(50),
      steps: [{ text: "Bump to 2.4.0-beta.0", state: "done" }, { text: "Build", state: "done" }, { text: "Run the end-to-end tests", state: "done" }, { text: "Take screenshots of the new pricing page", state: "done" }, { text: "Publish to npm with the beta tag", state: "waiting" }, { text: "Write the release notes", state: "done" }],
      files: files("t3"), checks: [{ name: "Unit tests", state: "pass", detail: "214 passed" }, { name: "End-to-end", state: "pass", detail: "38 passed" }, { name: "Bundle size", state: "pass", detail: "412 kB, −3%" }, { name: "Lighthouse", state: "pass", detail: "98" }] },
    t5: { goal: "Migrate invoices to the new money type (integer cents).", branch: "axa/money-cents", started: m(300),
      steps: [{ text: "Switch Invoice to integer cents", state: "done" }, { text: "Update totals", state: "done" }, { text: "Run the tests", state: "failed" }, { text: "Decide the rounding rule", state: "todo" }],
      files: files("t5"), checks: [{ name: "Typecheck", state: "pass" }, { name: "Unit tests", state: "fail", detail: "3 of 128 failed" }] },
    t7: { goal: "Ship mobile 3.2: bump, changelog, tag, push.", branch: "main", started: m(70),
      steps: [{ text: "Bump to 3.2.0", state: "done" }, { text: "Update the changelog", state: "done" }, { text: "Commit and tag v3.2.0", state: "done" }, { text: "Push to main", state: "waiting" }],
      files: [{ path: "package.json", status: "modified", added: 1, removed: 1 }, { path: "CHANGELOG.md", status: "modified", added: 9, removed: 0 }], checks: [{ name: "CI on main", state: "fail", detail: "red since 09:40" }, { name: "Unit tests", state: "pass", detail: "96 passed" }] },
  });
}

/** Screenshots (proposed GET /api/terms/:id/images). @param {number} now */
function images(now) {
  const m = (/** @type {number} */ min) => now - min * 60_000;
  return /** @type {Record<string, any[]>} */ ({
    t3: [
      { name: "pricing-before.png", path: A("web-app/shots/pricing-before.png"), rel: "shots/pricing-before.png", w: 1280, h: 760, at: m(14), pair: "pricing", side: "before", caption: "Pricing page, 2.3.2" },
      { name: "pricing-after.png", path: A("web-app/shots/pricing-after.png"), rel: "shots/pricing-after.png", w: 1280, h: 760, at: m(12), pair: "pricing", side: "after", caption: "Pricing page, 2.4.0-beta.0" },
      { name: "checkout-mobile.png", path: A("web-app/shots/checkout-mobile.png"), rel: "shots/checkout-mobile.png", w: 390, h: 760, at: m(12), caption: "Checkout at 390 px" },
    ],
    t2: [{ name: "rate-limits.png", path: A("api-server/shots/rate-limits.png"), rel: "shots/rate-limits.png", w: 1100, h: 720, at: m(9), caption: "Staging dashboard after the load test" }],
  });
}

/** Artifacts (proposed GET /api/terms/:id/artifacts). @param {number} now */
function artifacts(now) {
  const m = (/** @type {number} */ min) => now - min * 60_000;
  const size = (/** @type {string} */ rel) => { try { return fs.statSync(A(rel)).size; } catch { return 0; } };
  const f = (/** @type {string} */ rel, /** @type {string} */ kind, /** @type {string} */ shown, /** @type {number} */ at, /** @type {string} */ note) => ({ name: path.basename(rel), path: A(rel), rel: shown, kind, bytes: size(rel), at: m(at), note });
  return /** @type {Record<string, any[]>} */ ({
    t3: [
      f("web-app/dist/release-notes.html", "html", "dist/release-notes.html", 3, "Release notes page"),
      f("web-app/CHANGELOG.md", "markdown", "CHANGELOG.md", 3, "Changelog for 2.4.0-beta.0"),
      f("web-app/reports/e2e-report.pdf", "pdf", "reports/e2e-report.pdf", 30, "End-to-end test report"),
      f("web-app/shots/pricing-after.png", "image", "shots/pricing-after.png", 12, "Pricing page screenshot"),
      f("web-app/dist/acme-web-app-2.4.0-beta.0.tgz", "package", "dist/acme-web-app-2.4.0-beta.0.tgz", 44, "npm package (what gets published)"),
    ],
    t2: [f("api-server/reports/load-test.md", "markdown", "reports/load-test.md", 9, "Load test: per-key rate limits")],
  });
}

const MIME = /** @type {Record<string, string>} */ ({ ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml", ".html": "text/html; charset=utf-8", ".md": "text/markdown; charset=utf-8", ".txt": "text/plain; charset=utf-8", ".pdf": "application/pdf", ".tgz": "application/gzip", ".json": "application/json" });

/**
 * @param {{ port?: number, token?: string, legacy?: boolean, previewPort?: number }} [o]
 */
/** A session's status line, as the CLI prints it. @param {any} s */
function statusLine(s) {
  const names = { "claude-opus-5-5": "Opus 5.5", "claude-sonnet-5-5": "Sonnet 5.5", "claude-haiku-5-5": "Haiku 5.5", "claude-fable-5-2": "Fable 5.2", opus: "Opus 5.5", sonnet: "Sonnet 5.5", haiku: "Haiku 5.5", fable: "Fable 5.2" };
  const name = /** @type {any} */ (names)[s.model] || "Opus 5.5", haiku = /Haiku/.test(name);
  const pct = 8 + (String(s.id).charCodeAt(1) * 7) % 60, used = Math.round(pct * 10);
  const bar = "▰".repeat(Math.round(pct / 12.5)).padEnd(8, "▱");
  return `  ◆ ${name}${haiku ? "" : ` ${s.effort || "medium"}`} · ctx ${bar} ${pct}% ${used}k/1.0M · 5h 41% used · week 23% used · resets 11:00 PM`;
}

function createDemoHub({ port = 0, token = crypto.randomBytes(24).toString("hex"), legacy = false, previewPort = 0 } = {}) {
  const { sessions, transcripts } = demoState();
  sessions.forEach((x, k) => { x.model = x.mode === "axa" ? "claude-opus-5-5" : k % 3 ? "claude-sonnet-5-5" : "claude-opus-5-5"; x.effort = k % 2 ? "high" : "medium"; });
  const now = Date.now();
  const ov = overviews(now), imgs = images(now), arts = artifacts(now);
  /** @type {{ method: string, path: string }[]} */
  const requests = [];
  /** @type {Set<http.ServerResponse>} */
  const streams = new Set();
  /** @type {any[]} */
  const events = [];
  /** @type {http.Server[]} */
  const previews = [];
  let pausedUntil = 0;
  const emit = (/** @type {any} */ e) => { const ev = { ts: Date.now(), ...e }; events.push(ev); for (const r of streams) r.write(`data: ${JSON.stringify(ev)}\n\n`); };
  const add = (/** @type {string} */ id, /** @type {any} */ item) => { (transcripts[id] ||= []).push({ at: Date.now(), ...item }); const s = sessions.find((x) => x.id === id); if (s) s.last_event_at = Date.now(); if (item.type === "tool") emit({ event: "PreToolUse", terminal: id, tool: item.tool, summary: item.summary }); };
  const set = (/** @type {string} */ id, /** @type {any} */ patch) => { const s = sessions.find((x) => x.id === id); if (s) Object.assign(s, patch, { last_event_at: Date.now() }); };

  // a reply that grows word by word, like a streamed answer
  function stream(/** @type {string} */ id, /** @type {string} */ text, done = () => {}) {
    const words = text.split(/(?<=\s)/);
    const item = { type: "assistant", text: "", at: Date.now() };
    (transcripts[id] ||= []).push(item);
    let k = 0;
    const t = setInterval(() => {
      item.text += words.slice(k, k + 3).join(""); k += 3;
      set(id, {});
      if (k >= words.length) { clearInterval(t); done(); }
    }, 90);
  }

  function reply(/** @type {string} */ id, /** @type {string} */ text) {
    const s = sessions.find((x) => x.id === id);
    if (!s) return;
    set(id, { status: "working", doing: "Thinking", turn_start: Date.now() });
    if (s.mode === "axa") {
      setTimeout(() => add(id, { type: "thinking", text: "The user wants a fix session for billing; start one in that project with a clear brief." }), 500);
      setTimeout(() => add(id, { type: "tool", tool: "open_session", summary: "billing: rounding fix" }), 1100);
      setTimeout(() => stream(id, /billing|fix|yes/i.test(text)
        ? "Started **billing: rounding fix** with this brief:\n\n> Invoice totals must match the old per-line rounding. Add a test for a discounted multi-line invoice, then fix `totalCents()`.\n\nI'll tell you when it's done or if it needs you."
        : "On it. I'll check the sessions and report back here.", () => set(id, { status: "ready", doing: undefined })), 1700);
    } else {
      setTimeout(() => add(id, { type: "tool", tool: "Read", summary: "src/index.ts" }), 700);
      setTimeout(() => stream(id, "Understood. I'll do it that way instead and come back to you before anything irreversible.", () => set(id, { status: "ready", doing: undefined })), 1500);
    }
  }

  const listed = (/** @type {string} */ id, /** @type {string} */ p) => [...(imgs[id] || []), ...(arts[id] || [])].some((x) => x.path === p);
  const previewList = (/** @type {string} */ id) => {
    if (!previewPort) return [];
    if (id === "t3" && previews[0]?.listening) return [{ url: `http://localhost:${previewPort}/`, title: "web-app (vite dev server)", port: previewPort, since: now - 40 * 60_000 }, { url: `http://localhost:${previewPort}/checkout`, title: "Checkout", port: previewPort, since: now - 40 * 60_000 }];
    if (id === "t2" && previews[1]?.listening) return [{ url: `http://localhost:${previewPort + 1}/`, title: "Rate-limit dashboard (staging proxy)", port: previewPort + 1, since: now - 9 * 60_000 }];
    return [];
  };

  const server = http.createServer((req, res) => {
    if (Date.now() < pausedUntil) { req.socket.destroy(); return; }
    const addr = /** @type {import("node:net").AddressInfo} */ (server.address());
    const hosts = [`localhost:${addr.port}`, `127.0.0.1:${addr.port}`];
    if (!hosts.includes(String(req.headers.host))) return void res.writeHead(403).end("forbidden host");
    const u = new URL(req.url || "/", `http://localhost:${addr.port}`);
    requests.push({ method: String(req.method), path: u.pathname });
    const json = (/** @type {number} */ code, /** @type {any} */ body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (u.pathname === "/" || u.pathname === "/index.html") return void res.writeHead(200, { "content-type": "text/html" }).end("<!DOCTYPE html><title>AXA Console</title>demo hub");
    const cookie = (req.headers.cookie || "").split(";").map((c) => c.trim().split("=")).find(([k]) => k === "axa_token")?.[1] || "";
    const origin = req.headers.origin;
    if (cookie !== token || (origin && !hosts.map((h) => "http://" + h).includes(origin))) return json(401, { error: "locked" });
    const fromUser = (req.headers["sec-fetch-site"] === "same-origin" && origin) || req.headers["x-axa-client"] === "tui";
    const body = () => new Promise((ok) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { try { ok(JSON.parse(b || "{}")); } catch { ok({}); } }); });
    const route = `${req.method} ${u.pathname}`;
    const find = (/** @type {string | undefined} */ id) => sessions.find((x) => x.id === id);
    /** @type {RegExpExecArray | null} */
    let m;
    if (u.pathname === "/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      res.write(`event: history\ndata: ${JSON.stringify(events.slice(-200))}\n\n`);
      streams.add(res);
      req.on("close", () => streams.delete(res));
      return;
    }
    if (route === "GET /api/health") return json(200, { ok: true, demo: true });
    // like the live hub: no model or context fields; each session's status line (its screen's last line) says them
    if (route === "GET /api/terms") return json(200, sessions.map((x) => ({ ...x, model: undefined, effort: undefined, usage: { model: x.model } })));
    if (route === "GET /api/projects") return json(200, PROJECTS.map((p) => ({ ...p, sessions: sessions.filter((s) => s.cwd === p.path).length })));
    if (route === "GET /api/usage") {
      return json(200, {
        sessions: sessions.map((s, k) => ({ id: s.id, name: s.name, model: s.mode === "axa" ? "opus" : k % 3 ? "sonnet" : "opus", tokens: 180_000 + k * 97_000, cost: Math.round((0.6 + k * 0.85) * 100) / 100, cost_label: "estimate" })),
        total_cost: 23.16, limits_text: "5h 41% · wk 23%",
        // the live hub's shape (src/core/usage.mjs readLimits): percentages, reset times in ms
        limits: { five_hour: { pct: 41, resets_at: Date.now() + 130 * 60_000 }, seven_day: { pct: 23, resets_at: Date.now() + 3 * 86_400_000 }, age_ms: 60_000, label: "official" },
      });
    }
    // handoffs between sessions (supervisor.mjs listLinks)
    if (route === "GET /api/chains") return json(200, legacy ? [] : [{ id: "k1", from: "t2", to: "t4", from_name: "api-server: rate limits", to_name: "docs: API reference", text: "When the limits land, document the 429 response and the X-RateLimit headers." }]);
    if (route === "GET /api/notifications") return json(200, { items: [], total: 0 });
    if (route === "GET /api/approvals") {
      if (legacy) return json(404, {});
      return json(200, sessions.filter((s) => s.choices && ["waiting", "needs_trust"].includes(s.status)).map((s) => {
        const c = s.choices.question.split("\n").map((/** @type {string} */ l) => l.trim()).filter(Boolean);
        return { session: s.id, name: s.name, since: s.wait_since, tool: "Bash", command: c[1], description: c[2], options: s.choices.options, recommendation: /** @type {any} */ (RECOMMEND)[s.id] || null };
      }));
    }
    if ((m = /^GET \/api\/terms\/([\w-]+)\/transcript$/.exec(route))) {
      if (legacy) return json(404, {});
      // proposed paging: ?limit=N (the latest N), &before=<ms> (the N just before that time)
      const all = transcripts[m[1]];
      if (!all) return json(404, { error: "no such session" });
      const limit = Number(u.searchParams.get("limit")) || 0, before = Number(u.searchParams.get("before")) || 0;
      const upto = before ? all.filter((i) => (i.at || 0) < before) : all;
      return json(200, limit ? upto.slice(-limit) : upto);
    }
    if ((m = /^GET \/api\/terms\/([\w-]+)\/(overview|images|artifacts|previews)$/.exec(route))) {
      const s = find(m[1]);
      if (!s) return json(404, { error: "no such session" });
      if (legacy) return json(404, {});
      if (m[2] === "images") return json(200, imgs[s.id] || []);
      if (m[2] === "artifacts") return json(200, arts[s.id] || []);
      if (m[2] === "previews") return json(200, previewList(s.id));
      const first = (transcripts[s.id] || []).find((i) => i.type === "user");
      const o = ov[s.id] || { goal: first ? first.text : "", steps: [], files: DIFFLIB.parse(/** @type {any} */ (DIFFS)[s.id] || "").map((f) => ({ path: f.path, status: f.status, added: f.added, removed: f.removed })), checks: [], started: s.created };
      const k = sessions.indexOf(s);
      return json(200, { ...o, status: s.status, tokens: 180_000 + k * 97_000, cost: Math.round((0.6 + k * 0.85) * 100) / 100 });
    }
    if ((m = /^GET \/api\/terms\/([\w-]+)\/file$/.exec(route))) {
      const p = u.searchParams.get("path") || "";
      if (!find(m[1]) || !listed(m[1], p)) return json(404, { error: "not one of this session's files" });
      const type = MIME[path.extname(p).toLowerCase()] || "application/octet-stream";
      return void fs.readFile(p, (err, buf) => (err ? json(404, { error: "gone" }) : res.writeHead(200, { "content-type": type, "content-length": buf.length }).end(buf)));
    }
    if ((m = /^GET \/api\/chats\/([0-9a-f-]+)\/messages$/.exec(route))) {
      const s = sessions.find((x) => x.chat === m?.[1]);
      const list = s ? (transcripts[s.id] || []).filter((i) => ["user", "assistant"].includes(i.type)).map((i) => ({ role: i.type === "user" ? "you" : "claude", text: i.text, at: i.at })) : null;
      return list ? json(200, list) : json(404, { error: "no such chat" });
    }
    if ((m = /^GET \/api\/terms\/([\w-]+)\/screen$/.exec(route))) {
      const s = find(m[1]);
      if (!s) return json(404, { error: "no such session" });
      const tail = (transcripts[s.id] || []).slice(-8).map((i) => (i.type === "tool" ? `⏺ ${i.tool}(${i.summary})${i.result ? `\n  ⎿  ${i.result}` : ""}` : i.type === "user" ? `> ${i.text}` : `⏺ ${String(i.text).split("\n")[0]}`));
      const prompt = s.choices ? `╭───────────────────────────────────────────────╮\n${s.choices.question.split("\n").map((/** @type {string} */ l) => `│ ${l}`).join("\n")}\n│\n${s.choices.options.map((/** @type {any} */ o, /** @type {number} */ k) => `│ ${k === 0 ? "❯" : " "} ${o.n}. ${o.label}`).join("\n")}\n╰───────────────────────────────────────────────╯` : `✻ ${s.doing || "Ready"}…  (esc to interrupt)`;
      return json(200, { ...s, screen: [...tail, "", prompt, statusLine(s)].join("\n") });
    }
    if ((m = /^GET \/api\/terms\/([\w-]+)\/diff$/.exec(route))) {
      const s = find(m[1]);
      return s ? json(200, { ...s, diff: /** @type {any} */ (DIFFS)[s.id] || "", untracked: [] }) : json(404, { error: "no such session" });
    }
    if ((m = /^POST \/api\/terms\/([\w-]+)\/input$/.exec(route))) {
      const id = m[1];
      body().then((/** @type {any} */ b) => {
        const s = find(id);
        if (!s) return json(404, { error: "no such session" });
        if (s.status === "waiting") return json(409, { ok: false, error: "This session is waiting on a permission/trust prompt." });
        if (typeof b.text !== "string" || !b.text.trim()) return json(400, { error: "text required" });
        const cmd = /^\/(model|effort)\s+(\S+)\s*$/.exec(b.text.trim());
        if (cmd) {
          // the CLI switches a moment later, and its status line shows it
          setTimeout(() => { if (cmd[1] === "model") s.model = cmd[2]; else s.effort = cmd[2]; }, 900);
          return json(200, { ok: true });
        }
        add(id, { type: "user", text: b.text });
        reply(id, b.text);
        json(200, { ok: true });
      });
      return;
    }
    if ((m = /^POST \/api\/terms\/([\w-]+)\/answer$/.exec(route))) {
      if (!fromUser) return json(403, { error: "Only you can answer a prompt, from the console or the axa terminal UI." });
      const id = m[1];
      body().then((/** @type {any} */ b) => {
        const s = find(id);
        if (!s || !s.choices) return json(409, { ok: false, error: "That prompt is no longer on screen." });
        const o = s.choices.options.find((/** @type {any} */ x) => x.n === Number(b.n));
        if (!o || o.label !== b.label) return json(409, { ok: false, error: "The prompt changed. Look again before answering." });
        const question = s.choices.question;
        const out = /** @type {any} */ (OUTCOMES)[id] || { tool: "command", result: "ok", text: "Done.", report: "Done" };
        const declined = /^no\b/i.test(o.label);
        set(id, { status: declined ? "ready" : "working", choices: undefined, awaiting_permission: false, wait_since: undefined, doing: declined ? undefined : out.tool });
        add(id, { type: "system", text: declined ? "You declined" : `You approved${o.n === 2 ? " (and allowed it from now on)" : ""}` });
        if (!declined) {
          setTimeout(() => add(id, { type: "tool", tool: "Bash", summary: out.tool, result: out.result }), 900);
          setTimeout(() => stream(id, out.text, () => set(id, { status: "done", doing: undefined, last_report: out.report })), 1600);
        }
        json(200, { ok: true, option: o, question });
      });
      return;
    }
    if (route === "POST /api/terms") {
      body().then((/** @type {any} */ b) => {
        if (b.mode === "axa") {
          const open = sessions.find((s) => s.mode === "axa" && s.alive);
          if (open) return json(200, open);
          const s = { id: "t" + (sessions.length + 1), name: "AXA", mode: "axa", alive: true, status: "ready", cwd: H, created: Date.now(), last_event_at: Date.now(), started: true };
          sessions.push(s); transcripts[s.id] = [];
          return json(200, s);
        }
        const p = PROJECTS.find((x) => x.name === b.project);
        if (!p) return json(404, { error: `No project called "${b.project}"` });
        const s = { id: "t" + (sessions.length + 1), name: p.name, mode: "claude", alive: true, status: "ready", cwd: p.path, created: Date.now(), last_event_at: Date.now(), started: true };
        sessions.push(s); transcripts[s.id] = [];
        json(200, s);
      });
      return;
    }
    if (route === "POST /__demo/status") {
      body().then((/** @type {any} */ b) => { const s = find(b.id); if (!s) return json(404, {}); const rest = { ...b }; delete rest.id; Object.assign(s, rest); json(200, s); });
      return;
    }
    if (route === "POST /__demo/pause") {
      body().then((/** @type {any} */ b) => { json(200, { ok: true }); pausedUntil = Date.now() + Math.min(60_000, Number(b.ms) || 10_000); for (const r of streams) r.destroy(); streams.clear(); });
      return;
    }
    return json(404, { error: "not in the demo hub" });
  });
  server.on("upgrade", (_req, socket) => { socket.write("HTTP/1.1 403 Forbidden\r\n\r\n"); socket.destroy(); });

  // the "live" dev servers the sessions run (Previews tab)
  if (previewPort) {
    /** @param {Record<string, string>} pages */
    const site = (pages) => http.createServer((req, res) => {
      const file = pages[(req.url || "/").split("?")[0]];
      if (!file) return void res.writeHead(404, { "content-type": "text/plain" }).end("not found");
      fs.readFile(file, (err, buf) => (err ? res.writeHead(500).end() : res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(buf)));
    });
    const a = site({ "/": A("web-app/src/pricing-after.html"), "/checkout": A("web-app/src/checkout-mobile.html") });
    const b = site({ "/": A("api-server/src/rate-limits.html") });
    // a port that's taken is reported, never shared: the Previews tab must not show someone else's page
    for (const [srv, p] of /** @type {[http.Server, number][]} */ ([[a, previewPort], [b, previewPort + 1]])) {
      srv.on("error", (e) => console.error(`demo preview on ${p} not started: ${/** @type {any} */ (e).code || e}`));
      srv.listen(p, "127.0.0.1");
    }
    previews.push(a, b);
  }

  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      const p = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
      resolve({ server, port: p, token, sessions, transcripts, requests, close: () => new Promise((r) => { for (const s of streams) s.destroy(); for (const x of previews) { x.closeAllConnections(); x.close(); } server.closeAllConnections(); server.close(() => r(undefined)); }) });
    });
  });
}

module.exports = { createDemoHub, demoState, PROJECTS, ASSETS };

if (require.main === module) {
  const arg = (/** @type {string} */ n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const tokenFile = arg("token-file") || path.join(fs.mkdtempSync(path.join(os.tmpdir(), "axa-demo-")), "token");
  const previewPort = arg("preview-port") === "0" ? 0 : Number(arg("preview-port")) || 4811;
  createDemoHub({ port: Number(arg("port")) || 4798, legacy: process.argv.includes("--legacy"), previewPort }).then((h) => {
    fs.writeFileSync(tokenFile, h.token + "\n", { mode: 0o600 });
    console.log(`demo hub on http://localhost:${h.port}  (token file: ${tokenFile}${previewPort ? `; previews on ${previewPort} and ${previewPort + 1}` : ""})`);
  });
}
