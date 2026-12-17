// AXA tickets: intake splitting, overlap detection, queueing under the parallel cap and the budget, status
// transitions, the worker CLI, the hub loop against fake sessions, and integration (merges, conflicts, failing
// checks) on throwaway git repos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { canMove, createStore, normId, ticketTable } from "../src/core/tickets.mjs";
import { mergeTickets, overlapOf, plan, schedule, usedPct } from "../src/core/planner.mjs";
import { constraintsIn, contextPack, draftsFrom, isUi, pathsIn, sectionOf, sizeOf, splitRequests, titleOf } from "../src/core/intake.mjs";
import { mergeBranch, integrateBatch, startBase } from "../src/core/integrate.mjs";
import { briefOf, createTicketd, goalOf, readUpdates } from "../src/core/ticketd.mjs";

const root = join(fileURLToPath(import.meta.url), "..", "..");
const tmp = () => mkdtempSync(join(tmpdir(), "axa-tickets-"));
const ID = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];
const git = (cwd, ...a) => { const r = spawnSync("git", [...ID, ...a], { cwd, encoding: "utf8" }); if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`); return r.stdout.trim(); };
const T = (id, o = {}) => ({ id, status: "new", size: "M", depends_on: [], touches: [], area: [], repo: "/r", ...o });

// ---------- intake ----------
test("splitRequests: a numbered list is one request per item, the text around it is the shared preamble", () => {
  const r = splitRequests("Three things for AXA:\n1. improve the status line\n2. the appearance of the map:\n   darker lanes\n3) fix the typo in README.md\nDon't push any of it.");
  assert.deepEqual(r.requests, ["improve the status line", "the appearance of the map: darker lanes", "fix the typo in README.md"]);
  assert.equal(r.preamble, "Three things for AXA:\nDon't push any of it.");
});
test("splitRequests: bullets, paragraphs and 'also ...' each start a request; a tiny tail joins the one before", () => {
  assert.deepEqual(splitRequests("- a b c d e\n- f g h i j").requests, ["a b c d e", "f g h i j"]);
  assert.deepEqual(splitRequests("Make the board compact.\n\nAdd a dark theme to the console. Thanks!").requests, ["Make the board compact.", "Add a dark theme to the console. Thanks!"]);
  assert.deepEqual(splitRequests("Improve the status line so it shows the branch. Also the map should be calmer. Another thing: speed up npm run check.").requests,
    ["Improve the status line so it shows the branch.", "Also the map should be calmer.", "Another thing: speed up npm run check."]);
  assert.deepEqual(splitRequests("Just one thing: fix the login button.").requests, ["Just one thing: fix the login button."]);
  assert.deepEqual(splitRequests("").requests, []);
});
test("titleOf, pathsIn, isUi, sizeOf, constraintsIn", () => {
  assert.equal(titleOf("Can you please improve the status line so it shows the branch. And more."), "Improve the status line so it shows the branch");
  assert.equal(titleOf("Also the map should be calmer."), "The map should be calmer");
  assert.deepEqual(pathsIn("look at src/core/server.mjs and README.md, not http"), ["src/core/server.mjs", "README.md"]);
  assert.ok(isUi("change the appearance of the board") && !isUi("speed up the tests"));
  assert.equal(sizeOf("fix the typo"), "S");
  assert.equal(sizeOf("rewrite the whole notification system with a new architecture"), "L");
  assert.deepEqual(constraintsIn("keep the look, don't push, and don't touch the hooks folder"), ["Don't push (the user said so).", "Keep the current look: change behaviour, not appearance, unless the ticket says so.", "Don't touch the hooks folder (the user said so)."]);
});
test("contextPack: CLAUDE.md, the handoff's Next up and Decisions, named files, `identifier` line hits, constraints", () => {
  const repo = tmp();
  try {
    git(repo, "init", "-q");
    mkdirSync(join(repo, "docs")); mkdirSync(join(repo, "src"));
    writeFileSync(join(repo, "CLAUDE.md"), "Use tabs.\n");
    writeFileSync(join(repo, "docs/HANDOFF.md"), "# H\n## Next up\n1. tickets\n## Decisions to keep\n- Never push to main.\n- Opus reviews.\n## Other\nx\n");
    writeFileSync(join(repo, "src/status.mjs"), "const a = 1;\nexport function statusLine() {}\n");
    git(repo, "add", "."); git(repo, "commit", "-qm", "init");
    const p = contextPack({ repo, request: "Make `statusLine` show the branch (src/status.mjs); don't push", attachments: ["~/.axa/pastes/1.png"] });
    assert.ok(p.notes.some((n) => n.includes("Use tabs.")) && p.notes.some((n) => n.includes("1. tickets")));
    assert.deepEqual(p.decisions, ["Never push to main.", "Opus reviews."]);
    assert.ok(p.files.some((f) => f.path === "src/status.mjs" && f.why === "named in the request"));
    assert.ok(p.files.some((f) => f.path === "src/status.mjs" && f.lines === "2"));
    assert.ok(p.constraints.includes("Don't push (the user said so).") && p.constraints.some((c) => /Never push/.test(c)));
    assert.deepEqual(p.attachments, ["~/.axa/pastes/1.png"]);
    const d = draftsFrom("1. fix the typo in src/status.mjs\n2. make the page look calmer", { repo, project: "demo" });
    assert.equal(d.length, 2);
    assert.deepEqual(d[0].touches, ["src/status.mjs"]);
    assert.ok(d[1].ui && !d[0].ui);
    assert.ok(d[0].acceptance.some((a) => a.includes("checks pass")));
  } finally { rmSync(repo, { recursive: true, force: true }); }
  assert.equal(sectionOf("## A\nx\n### sub\ny\n## B\nz", "A"), "x\n### sub\ny");
});

// ---------- the store: transitions ----------
test("status transitions: allowed moves, refused moves, worker limits, the log", () => {
  const dir = tmp();
  try {
    const changes = [];
    const s = createStore(dir, { onChange: (t, c) => changes.push(`${t.id}:${c.from}>${c.to}`) });
    assert.throws(() => s.create({ title: "x" }), /request/);
    const t = s.create({ title: "Status line", request: "improve the status line", acceptance: ["shows the branch"], touches: ["src/a.mjs"], size: "S", junk: 1 });
    assert.equal(t.id, "T-1"); assert.equal(t.branch, "axa/t-1"); assert.equal(t.status, "new"); assert.equal(t.junk, undefined);
    assert.equal(s.create({ title: "Two", request: "r" }).id, "T-2");
    assert.throws(() => s.update("T-1", { status: "done" }), /can't go from new to done/);
    s.update("T-1", { status: "ready" });
    s.update("T-1", { status: "in_progress", session: "abc" });
    assert.throws(() => s.update("T-1", { status: "done" }, { by: "worker" }), /worker can't set done/);
    assert.throws(() => s.update("T-1", { status: "ready", session: "evil" }, { by: "worker" }), /worker can't set ready/);
    s.update("T-1", { status: "in_review", log: "checks pass", session: "ignored" }, { by: "worker" });
    let x = s.get("t1");
    assert.equal(x.status, "in_review"); assert.equal(x.session, "abc"); // a worker can't change fields
    assert.match(x.log.at(-1).text, /in_progress → in_review: checks pass/);
    s.update("T-1", { status: "done" }, { by: "integrator" });
    assert.throws(() => s.update("T-9", { log: "x" }), /no ticket T-9/);
    assert.deepEqual(changes, ["T-1:null>new", "T-2:null>new", "T-1:new>ready", "T-1:ready>in_progress", "T-1:in_progress>in_review", "T-1:in_review>done"]);
    assert.ok(canMove("failed", "ready") && !canMove("done", "new") && canMove("done", "done"));
    assert.equal(normId("t12"), "T-12"); assert.equal(normId("12"), "T-12");
    assert.match(ticketTable(s.list()), /T-1\s+done\s+S\s+Status line/);
    const b = s.openBatch("/r", "main");
    assert.equal(b.n, 1); assert.equal(s.openBatch("/r").n, 1); assert.equal(s.openBatch("/other").n, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------- the planner ----------
test("overlap: same file, a folder and a file in it, shared area; nothing otherwise", () => {
  assert.deepEqual(overlapOf(T("T-1", { touches: ["src/a.mjs"] }), T("T-2", { touches: ["./src/a.mjs"] })), ["src/a.mjs"]);
  assert.deepEqual(overlapOf(T("T-1", { touches: ["src/web/"] }), T("T-2", { touches: ["src/web/index.html"] })), ["src/web"]);
  assert.deepEqual(overlapOf(T("T-1", { touches: ["src/**"] }), T("T-2", { touches: ["src/x.js"] })), ["src"]);
  assert.deepEqual(overlapOf(T("T-1", { touches: ["src/a.mjs"] }), T("T-2", { touches: ["src/ab.mjs"] })), []);
  assert.deepEqual(overlapOf(T("T-1", { area: ["map"] }), T("T-2", { area: ["map", "voice"] })), ["area:map"]);
});
test("plan: independent tickets all ready; overlapping small new ones merge; others serialize", () => {
  const p = plan([T("T-1", { touches: ["a.js"] }), T("T-2", { touches: ["b.js"] }), T("T-3", { touches: ["c.js"] })]);
  assert.deepEqual(p, { merge: [], serialize: [], ready: ["T-1", "T-2", "T-3"] });
  const m = plan([T("T-1", { touches: ["a.js"], size: "S" }), T("T-2", { touches: ["a.js"], size: "S" }), T("T-3", { touches: ["b.js"] })]);
  assert.deepEqual(m.merge, [{ into: "T-1", from: "T-2", why: "both touch a.js" }]);
  assert.deepEqual(m.ready, ["T-1", "T-3"]);
  const s = plan([T("T-1", { touches: ["a.js"], status: "in_progress" }), T("T-2", { touches: ["a.js"], size: "S" }), T("T-3", { touches: ["a.js"] })]);
  assert.deepEqual(s.serialize.map((x) => `${x.ticket}<${x.after}`), ["T-2<T-1", "T-3<T-2"]); // T-3 after T-2 already puts it after T-1
  assert.deepEqual(s.serialize.length, 2);
  // other repos never collide
  assert.deepEqual(plan([T("T-1", { touches: ["a.js"] }), T("T-2", { touches: ["a.js"], repo: "/other" })]).serialize, []);
  const merged = mergeTickets({ ...T("T-1"), title: "A", request: "a", acceptance: ["x"], touches: ["a"], context: { files: [{ path: "a" }], attachments: [], notes: [], decisions: [], constraints: ["c"] } },
    { ...T("T-2"), title: "B", request: "b", acceptance: ["x", "y"], touches: ["b"], context: { files: [{ path: "a" }, { path: "b" }], attachments: [], notes: [], decisions: [], constraints: ["c"] } });
  assert.deepEqual([merged.title, merged.request, merged.acceptance, merged.context.files.length, merged.context.constraints], ["A + B", "a\n\nb", ["x", "y"], 2, ["c"]]);
});
test("schedule: at most maxParallel run, dependencies wait, overlaps wait, a spent budget queues all", () => {
  const ready = (n, o = {}) => Array.from({ length: n }, (_, i) => T(`T-${i + 1}`, { status: "ready", touches: [`f${i}.js`], ...o }));
  let r = schedule(ready(6), { maxParallel: 4 });
  assert.deepEqual(r.start, ["T-1", "T-2", "T-3", "T-4"]);
  assert.deepEqual(r.queued.map((q) => q.why), ["4 running (max parallel)", "4 running (max parallel)"]);
  r = schedule([...ready(3), T("T-9", { status: "in_progress" }), T("T-8", { status: "needs_you" })], { maxParallel: 4 });
  assert.deepEqual(r.start, ["T-1", "T-2"]);
  r = schedule([T("T-1", { status: "in_review" }), T("T-2", { status: "ready", depends_on: ["T-1"] }), T("T-3", { status: "ready", depends_on: ["T-4"] }), T("T-4", { status: "done" })]);
  assert.deepEqual(r.start, ["T-3"]); assert.equal(r.queued[0].why, "waits on T-1");
  r = schedule([T("T-1", { status: "in_progress", touches: ["src"] }), T("T-2", { status: "ready", touches: ["src/a.js"] }), T("T-3", { status: "ready", touches: ["x"] }), T("T-4", { status: "ready", touches: ["x/y"] })]);
  assert.deepEqual(r.start, ["T-3"]);
  assert.deepEqual(r.queued.map((q) => q.id), ["T-2", "T-4"]);
  r = schedule(ready(2), { usage: 93, budgetStop: 90 });
  assert.deepEqual(r.start, []); assert.match(r.queued[0].why, /usage at 93%/);
  assert.equal(usedPct({ five_hour: { pct: 40 }, seven_day: { pct: 93, resets_at: 1 }, age_ms: 0 }, 10), 40); // the weekly window has reset
  assert.equal(usedPct({ five_hour: { pct: 40 }, age_ms: 7 * 3600_000 }), null);
});

// ---------- brief, goal, the worker CLI ----------
test("the brief and the goal carry everything a cold worker needs; axa-ticket appends only to its own worktree", () => {
  const t = { id: "T-7", title: "Status line", request: "improve the status line\nplease", acceptance: ["shows the branch"], project: "axa", repo: "/r", base: "main", branch: "axa/t-7", size: "S", ui: true, depends_on: ["T-3"],
    context: { files: [{ path: "src/a.mjs", lines: "10-20", why: "draws it" }], attachments: ["/p/1.png"], notes: ["CLAUDE.md: tabs"], decisions: ["Opus reviews"], constraints: ["Never push"] } };
  const b = briefOf(t, { checks: "npm run check" });
  for (const s of ["# Ticket T-7: Status line", "> improve the status line\n> please", "- shows the branch", "`npm run check`", "`src/a.mjs:10-20` (draws it)", "/p/1.png", "CLAUDE.md: tabs", "Opus reviews", "Never push", "T-3", "axa-ticket update T-7 --status in_review"]) assert.ok(b.includes(s), s);
  const g = goalOf(t, { checks: "npm run check" });
  assert.ok(!g.includes("\n") && g.length < 4000 && g.includes(".axa-ticket/BRIEF.md") && g.includes("axa-ticket update T-7 --status in_review"));
  assert.ok(goalOf({ ...t, acceptance: ["x".repeat(5000)] }, { checks: "c" }).length < 4000);

  const wt = tmp();
  try {
    git(wt, "init", "-q");
    mkdirSync(join(wt, ".axa-ticket"));
    writeFileSync(join(wt, ".axa-ticket/ticket.json"), JSON.stringify({ id: "T-7" }));
    const cli = (...a) => spawnSync(process.execPath, [join(root, "bin/axa-ticket"), ...a], { cwd: wt, encoding: "utf8" });
    assert.equal(cli("update", "T-7", "--status", "done").status, 1);
    assert.match(cli("update", "T-8", "--log", "x").stderr, /is ticket T-7, not T-8/);
    assert.equal(cli("update", "T-7", "--log", "halfway").status, 0);
    assert.equal(cli("update", "t7", "--status", "in_review", "--log", "checks pass").status, 0);
    const u = readUpdates(wt, 0);
    assert.deepEqual(u.items.map((x) => [x.status, x.log]), [[undefined, "halfway"], ["in_review", "checks pass"]]);
    assert.equal(u.cursor, 2); assert.deepEqual(readUpdates(wt, 2).items, []);
  } finally { rmSync(wt, { recursive: true, force: true }); }
});

// ---------- integration on real repos ----------
function sampleRepo() {
  const repo = tmp();
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "package.json"), JSON.stringify({ scripts: { check: "node check.mjs" } }));
  writeFileSync(join(repo, "check.mjs"), "import { readFileSync } from 'node:fs';\nif (readFileSync('a.txt', 'utf8').includes('BROKEN')) process.exit(1);\n");
  writeFileSync(join(repo, "a.txt"), "one\ntwo\nthree\n");
  writeFileSync(join(repo, "b.txt"), "x\n");
  git(repo, "add", "."); git(repo, "commit", "-qm", "init");
  return repo;
}
// a ticket branch with one commit: files { path: content }
function branch(repo, name, files) {
  git(repo, "checkout", "-q", "-b", name, "main");
  for (const [f, c] of Object.entries(files)) writeFileSync(join(repo, f), c);
  git(repo, "add", "-A"); git(repo, "commit", "-qm", name);
  git(repo, "checkout", "-q", "main");
}
function batchOf(repo, dir, specs) {
  const s = createStore(dir);
  const ids = specs.map(([title, br]) => {
    const t = s.create({ title, request: title, repo });
    s.update(t.id, { status: "ready" }); s.update(t.id, { status: "in_progress", branch: br, base: "main" }); s.update(t.id, { status: "in_review" });
    return t.id;
  });
  const b = s.saveBatch({ ...s.openBatch(repo, "main"), tickets: ids });
  return { s, b };
}
test("integrate: clean merges + checks pass -> all done, a review starts, nothing pushed, main untouched", () => {
  const repo = sampleRepo(), dir = tmp();
  try {
    branch(repo, "axa/t-1", { "a.txt": "ONE\ntwo\nthree\n" });
    branch(repo, "axa/t-2", { "b.txt": "y\n" });
    const mainBefore = git(repo, "rev-parse", "main");
    const { s, b } = batchOf(repo, dir, [["first", "axa/t-1"], ["second", "axa/t-2"]]);
    const reviews = [];
    const out = integrateBatch(b, { store: s, review: (r) => { reviews.push(r); return { id: "rv1" }; } });
    assert.equal(out.state, "integrated"); assert.deepEqual(out.merged, ["T-1", "T-2"]); assert.ok(out.checks.ok);
    assert.deepEqual(s.list().map((t) => t.status), ["done", "done"]);
    assert.equal(readFileSync(join(out.worktree, "a.txt"), "utf8"), "ONE\ntwo\nthree\n");
    assert.equal(readFileSync(join(out.worktree, "b.txt"), "utf8"), "y\n");
    assert.equal(git(repo, "rev-parse", "main"), mainBefore);
    assert.equal(reviews.length, 1); assert.equal(reviews[0].base, out.start); assert.match(reviews[0].goal, /T-1 first; T-2 second/);
    assert.equal(out.review.id, "rv1");
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(dir, { recursive: true, force: true }); }
});
test("integrate: a real conflict reopens only that ticket (with which files and which ticket); whitespace-only is resolved", () => {
  const repo = sampleRepo(), dir = tmp();
  try {
    branch(repo, "axa/t-1", { "a.txt": "uno\ntwo\nthree\n" });
    branch(repo, "axa/t-2", { "a.txt": "eins\ntwo\nthree\n" }); // same line: a real conflict
    branch(repo, "axa/t-3", { "b.txt": "z\n" });
    const { s, b } = batchOf(repo, dir, [["one", "axa/t-1"], ["two", "axa/t-2"], ["three", "axa/t-3"]]);
    const reopened = [];
    const out = integrateBatch(b, { store: s, reopen: (t, msg, why) => { reopened.push({ id: t.id, msg, why }); s.update(t.id, { status: "in_progress" }); } });
    assert.deepEqual(reopened.map((r) => r.id), ["T-2"]);
    assert.match(reopened[0].why, /conflicts in a\.txt with T-1/);
    assert.match(reopened[0].msg, /git merge axa\/batch-1/);
    assert.deepEqual(s.list().map((t) => t.status), ["done", "in_progress", "done"]);
    assert.equal(out.state, "open"); // waits for T-2 to come back
    assert.equal(readFileSync(join(out.worktree, "a.txt"), "utf8"), "uno\ntwo\nthree\n");
    // T-2 resolves on its branch (merges the batch in), comes back: the batch integrates it alone
    git(repo, "checkout", "-q", "axa/t-2"); spawnSync("git", [...ID, "merge", "axa/batch-1"], { cwd: repo });
    writeFileSync(join(repo, "a.txt"), "uno eins\ntwo\nthree\n"); git(repo, "commit", "-qam", "resolve"); git(repo, "checkout", "-q", "main");
    s.update("T-2", { status: "in_review" });
    const again = integrateBatch(s.batch(1), { store: s });
    assert.equal(again.state, "integrated"); assert.deepEqual(again.merged, ["T-1", "T-3", "T-2"]);
    assert.equal(readFileSync(join(again.worktree, "a.txt"), "utf8"), "uno eins\ntwo\nthree\n");
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(dir, { recursive: true, force: true }); }
});
test("mergeBranch: a whitespace-only conflict on the same line is the trivial kind, resolved by the retry", () => {
  const repo = sampleRepo();
  try {
    branch(repo, "ws-a", { "b.txt": "x  y\n" });
    branch(repo, "ws-b", { "b.txt": "x\ty\n" });
    git(repo, "checkout", "-q", "-b", "into", "main");
    assert.ok(mergeBranch(repo, "ws-a", "a", ID).ok);
    const r = mergeBranch(repo, "ws-b", "b", ID);
    assert.ok(r.ok, JSON.stringify(r)); assert.match(r.how, /whitespace/);
    branch(repo, "real", { "b.txt": "other\n" });
    git(repo, "checkout", "-q", "into");
    const bad = mergeBranch(repo, "real", "c", ID);
    assert.deepEqual(bad, { ok: false, conflicts: ["b.txt"] });
    assert.equal(git(repo, "status", "--porcelain"), ""); // the failed merge was aborted
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
test("integrate: failing checks are replayed one merge at a time and only the breaking ticket is reopened", () => {
  const repo = sampleRepo(), dir = tmp();
  try {
    branch(repo, "axa/t-1", { "b.txt": "fine\n" });
    branch(repo, "axa/t-2", { "a.txt": "one\ntwo\nthree BROKEN\n" });
    branch(repo, "axa/t-3", { "c.txt": "new\n" });
    const { s, b } = batchOf(repo, dir, [["ok one", "axa/t-1"], ["breaks", "axa/t-2"], ["ok three", "axa/t-3"]]);
    const reopened = [];
    const out = integrateBatch(b, { store: s, reopen: (t, msg, why) => { reopened.push({ id: t.id, msg, why }); s.update(t.id, { status: "in_progress" }); } });
    assert.deepEqual(reopened.map((r) => r.id), ["T-2"]);
    assert.match(reopened[0].why, /checks fail once it's merged/);
    assert.deepEqual(s.list().map((t) => t.status), ["done", "in_progress", "done"]);
    assert.ok(out.checks.ok); assert.deepEqual(out.merged, ["T-1", "T-3"]);
    assert.ok(!readFileSync(join(out.worktree, "a.txt"), "utf8").includes("BROKEN"));
    assert.ok(existsSync(join(out.worktree, "c.txt")));
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(dir, { recursive: true, force: true }); }
  assert.equal(startBase([{ base: "main" }, { base: "axa/batch-2" }, { base: "axa/batch-10" }], "main"), "axa/batch-10");
  assert.equal(startBase([{}], "dev"), "dev");
});

// ---------- the hub loop with fake sessions ----------
test("ticketd: plan, dispatch under the cap, goal on ready, worker updates, needs_you, integrate, dependents start from the batch", async () => {
  const repo = sampleRepo(), dir = tmp();
  try {
    const sessions = new Map(), sent = [];
    let n = 0;
    const fake = {
      create: ({ cwd, worktree, base, name }) => {
        const id = `s${++n}`, path = join(repo, ".claude", "worktrees", worktree), br = `axa/${worktree}`;
        git(repo, "worktree", "add", "-q", "-b", br, path, base);
        const s = { id, name, alive: true, status: "starting", cwd: path, worktree: { repo, path, branch: br } };
        sessions.set(id, s); return s;
      },
      list: () => [...sessions.values()],
      send: async (id, text) => { sent.push([id, text]); sessions.get(id).status = "working"; return { ok: true }; },
    };
    const store = createStore(dir);
    const d = createTicketd({ store, sessions: fake, settings: () => ({ maxParallel: 2, review: false }), limits: () => null });
    const mk = (title, touches, o = {}) => store.create({ title, request: title, repo, touches, acceptance: ["it works"], ...o });
    mk("edit a", ["a.txt"]); mk("edit b", ["b.txt"]); mk("new c", ["c.txt"]); mk("after a", ["d.txt"], { depends_on: ["T-1"] });
    d.planNow();
    assert.deepEqual(store.list().map((t) => t.status), ["ready", "ready", "ready", "ready"]);
    await d.tick();
    assert.deepEqual(store.list().map((t) => t.status), ["in_progress", "in_progress", "ready", "ready"]); // the cap: 2
    const t1 = store.get("T-1");
    assert.ok(existsSync(join(t1.worktree, ".axa-ticket/BRIEF.md")));
    assert.match(readFileSync(join(repo, ".git/info/exclude"), "utf8"), /\/\.axa-ticket\//);
    // sessions become ready: each gets its /goal
    for (const s of sessions.values()) s.status = "ready";
    await d.tick();
    assert.equal(sent.length, 2); assert.match(sent[0][1], /^\/goal Ticket T-1: edit a\. Read \.axa-ticket\/BRIEF\.md/);
    // T-1's session asks for approval -> needs_you; back to work -> in_progress
    sessions.get("s1").status = "waiting"; await d.tick(); assert.equal(store.get("T-1").status, "needs_you");
    sessions.get("s1").status = "working"; await d.tick(); assert.equal(store.get("T-1").status, "in_progress");
    // both workers finish: commit + report; a worker trying "done" is refused and logged
    const work = (t, f, text) => { writeFileSync(join(t.worktree, f), text); git(t.worktree, "add", f); git(t.worktree, "commit", "-qm", t.id); };
    work(store.get("T-1"), "a.txt", "A\ntwo\nthree\n");
    writeFileSync(join(store.get("T-1").worktree, ".axa-ticket/updates.jsonl"), JSON.stringify({ status: "done" }) + "\n" + JSON.stringify({ status: "in_review", log: "checks pass" }) + "\n");
    work(store.get("T-2"), "b.txt", "B\n");
    writeFileSync(join(store.get("T-2").worktree, ".axa-ticket/updates.jsonl"), JSON.stringify({ status: "in_review", log: "ok" }) + "\n");
    await d.tick();
    let t = store.get("T-1");
    assert.ok(t.log.some((l) => /ignored a worker update: a worker can't set done/.test(l.text)));
    // T-3 started in the freed slot and joined batch 1, so batch 1 waits for it
    assert.equal(store.get("T-3").status, "in_progress"); assert.equal(store.get("T-3").batch, 1);
    assert.equal(store.batch(1).state, "open");
    sessions.get("s3").status = "ready"; await d.tick();
    work(store.get("T-3"), "c.txt", "C\n");
    writeFileSync(join(store.get("T-3").worktree, ".axa-ticket/updates.jsonl"), JSON.stringify({ status: "in_review" }) + "\n");
    await d.tick(); // sync -> in_review, then the batch integrates
    assert.deepEqual(["T-1", "T-2", "T-3"].map((i) => store.get(i).status), ["done", "done", "done"]);
    assert.equal(store.batch(1).state, "integrated");
    await d.tick(); // T-4 (after T-1) now starts, from axa/batch-1, in batch 2
    t = store.get("T-4");
    assert.equal(t.status, "in_progress"); assert.equal(t.base, "axa/batch-1"); assert.equal(t.batch, 2);
    assert.equal(readFileSync(join(t.worktree, "a.txt"), "utf8"), "A\ntwo\nthree\n");
    // its session dies -> failed; retry -> ready again
    sessions.get("s4").alive = false; await d.tick();
    assert.equal(store.get("T-4").status, "failed");
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(dir, { recursive: true, force: true }); }
});
