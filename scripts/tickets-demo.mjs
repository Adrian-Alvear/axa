#!/usr/bin/env node
// AXA tickets, end to end: a small sample repo, a separate test hub (its own port, AXA_HOME and tmux socket; the
// live AXA is never touched), one message with 4 requests -> 4 tickets -> real Claude Code workers in their own
// worktrees -> integration into axa/batch-<n>. Run with maxParallel 1 (sequential) and 4 (parallel), timed.
//   node scripts/tickets-demo.mjs <scratch dir> [--mode sequential|parallel|both] [--port 4791] [--timeout-min 45]
// Prints a result table and writes <scratch>/results-<mode>.json. Never pushes; the sample repo has no remote.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
if (!args[0] || args[0].startsWith("--")) { console.error("usage: node scripts/tickets-demo.mjs <scratch dir> [--mode sequential|parallel|both]"); process.exit(1); }
const scratch = resolve(args[0]);
const mode = opt("mode", "both"), basePort = Number(opt("port", 4791)), timeoutMs = Number(opt("timeout-min", 45)) * 60_000;
const repo = join(scratch, "textkit");
const git = (...a) => { const r = spawnSync("git", a, { cwd: repo, encoding: "utf8" }); if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`); return r.stdout.trim(); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toISOString().slice(11, 19);
const say = (m) => console.log(`${stamp()}  ${m}`);

export const MESSAGE = `Four things for textkit, please:
1. slugify in src/slug.mjs should turn accented letters into plain ones (é -> e, ñ -> n) and collapse repeated dashes; add tests for both.
2. Add a truncate(text, max) helper in src/truncate.mjs that cuts at a word boundary and adds "…" when it cuts; with tests.
3. The page index.html looks bland: give it a calm dark theme with the content in a centered card (keep the same text).
4. countWords in src/words.mjs says "" has 1 word; fix it, and count words separated by several spaces or newlines correctly; with tests.
Don't push anything.`;

// ---------- the sample repo: a tiny zero-dependency Node library and a static page ----------
function makeRepo() {
  rmSync(repo, { recursive: true, force: true });
  mkdirSync(join(repo, "src"), { recursive: true }); mkdirSync(join(repo, "test"));
  const w = (f, c) => writeFileSync(join(repo, f), c);
  w("package.json", JSON.stringify({ name: "textkit", private: true, type: "module", scripts: { check: "node --test test/" } }, null, 2) + "\n");
  w("README.md", "# textkit\n\nSmall text helpers: slugify, countWords. `npm run check` runs the tests.\n");
  w("CLAUDE.md", "textkit: zero dependencies, ES modules, node:test. Keep functions small and documented with one comment line.\n");
  w("src/slug.mjs", "// \"Hello World\" -> \"hello-world\"\nexport function slugify(text) {\n  return String(text).toLowerCase().trim().replace(/[^a-z0-9]+/g, \"-\").replace(/^-|-$/g, \"\");\n}\n");
  w("src/words.mjs", "// the number of words in a text\nexport function countWords(text) {\n  return String(text).split(\" \").length;\n}\n");
  w("test/slug.test.mjs", "import { test } from \"node:test\";\nimport assert from \"node:assert/strict\";\nimport { slugify } from \"../src/slug.mjs\";\n\ntest(\"slugify\", () => {\n  assert.equal(slugify(\"Hello World\"), \"hello-world\");\n});\n");
  w("test/words.test.mjs", "import { test } from \"node:test\";\nimport assert from \"node:assert/strict\";\nimport { countWords } from \"../src/words.mjs\";\n\ntest(\"countWords\", () => {\n  assert.equal(countWords(\"one two three\"), 3);\n});\n");
  w("index.html", "<!doctype html>\n<html lang=\"en\">\n<head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>textkit</title></head>\n<body>\n<h1>textkit</h1>\n<p>Small text helpers for Node: slugify, countWords.</p>\n<ul><li>Zero dependencies</li><li>ES modules</li><li>Tested with node:test</li></ul>\n</body>\n</html>\n");
  for (const a of [["init", "-q", "-b", "main"], ["add", "."], ["-c", "user.name=Demo", "-c", "user.email=demo@example.com", "commit", "-qm", "textkit: initial"]]) git(...a);
}
// back to the initial commit between runs: no worktrees, no ticket or batch branches
function resetRepo() {
  for (const l of git("worktree", "list", "--porcelain").split("\n").filter((x) => x.startsWith("worktree ")).slice(1)) git("worktree", "remove", "--force", l.slice(9));
  git("worktree", "prune");
  for (const b of git("branch", "--format=%(refname:short)").split("\n").filter((b) => b.startsWith("axa/"))) git("branch", "-D", b);
  git("checkout", "-q", "main");
}

// ---------- a test hub ----------
async function startHub(name, port, settings) {
  const home = join(scratch, `home-${name}`);
  rmSync(home, { recursive: true, force: true });
  mkdirSync(home, { recursive: true, mode: 0o700 });
  writeFileSync(join(home, "ui.json"), JSON.stringify({ tickets: settings }, null, 2));
  const env = { ...process.env, AXA_HOME: home, AXA_PORT: String(port), AXA_EXTRA_ROOTS: scratch, AXA_TICKET_TICK_MS: "2000" };
  for (const k of ["AXA_ROLE", "AXA_TERMINAL_ID", "TMUX", "TMUX_PANE"]) delete env[k];
  const log = join(home, "hub.log");
  const out = (await import("node:fs")).openSync(log, "a");
  const proc = spawn(process.execPath, [join(root, "src", "core", "server.mjs")], { cwd: root, env, stdio: ["ignore", out, out], detached: true });
  proc.unref();
  const token = () => { try { return readFileSync(join(home, "console-token"), "utf8").trim(); } catch { return ""; } };
  const api = async (path, { method = "GET", body } = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, body: body ? JSON.stringify(body) : undefined, headers: { host: `localhost:${port}`, cookie: `axa_token=${token()}`, ...(body ? { "content-type": "application/json" } : {}) } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `hub returned ${r.status}`);
    return j;
  };
  for (let i = 0; i < 60; i++) { await sleep(250); try { await api("/api/health"); return { api, home, port, proc, log }; } catch {} }
  throw new Error(`the test hub didn't start; see ${log}`);
}
async function stopHub(h) {
  try { for (const s of await h.api("/api/terms")) await h.api(`/api/terms/${s.id}`, { method: "DELETE" }).catch(() => {}); } catch {}
  try { process.kill(-h.proc.pid, "SIGTERM"); } catch { try { h.proc.kill("SIGTERM"); } catch {} }
  spawnSync("tmux", ["-L", `axa-${h.port}`, "kill-server"], { stdio: "ignore" });
}

// ---------- one run ----------
async function run(name, maxParallel, port) {
  resetRepo();
  const review = name === "parallel";
  const h = await startHub(name, port, { auto: false, maxParallel, budgetStop: 97, review, integrate: true });
  say(`[${name}] test hub on :${port} (AXA_HOME ${h.home}), maxParallel ${maxParallel}`);
  const result = { mode: name, maxParallel, port, tickets: [], started: null, finished: null };
  try {
    const made = await h.api("/api/tickets", { method: "POST", body: { message: MESSAGE, repo, base: "main" } });
    say(`[${name}] ${made.tickets.length} tickets: ${made.tickets.map((t) => `${t.id} "${t.title}" touches ${t.touches.join(",") || "?"}`).join(" | ")}`);
    // UI ticket: a screenshot of the page after integration
    for (const t of made.tickets) if (t.ui) await h.api(`/api/tickets/${t.id}`, { method: "POST", body: { fields: { preview: "index.html" } } });
    result.started = Date.now();
    const d = await h.api("/api/tickets/dispatch", { method: "POST", body: {} });
    say(`[${name}] started ${d.started.map((x) => x.id).join(", ") || "none"}; queued ${d.queued.map((q) => `${q.id} (${q.why})`).join(", ") || "none"}`);
    const seen = new Map(), maxRunning = { n: 0 };
    for (;;) {
      await sleep(5000);
      const q = await h.api("/api/tickets");
      const running = q.tickets.filter((t) => ["in_progress", "needs_you"].includes(t.status)).length;
      maxRunning.n = Math.max(maxRunning.n, running);
      for (const t of q.tickets) if (seen.get(t.id) !== t.status) { seen.set(t.id, t.status); say(`[${name}] ${t.id} ${t.status}${t.log.length ? ` · ${t.log.at(-1).text.slice(0, 140)}` : ""}`); }
      const needs = q.tickets.filter((t) => t.status === "needs_you");
      if (needs.length) for (const t of needs) { const s = (await h.api("/api/terms")).find((x) => x.id === t.session); if (s?.status === "needs_trust") throw new Error(`${t.id}'s session waits on the folder-trust prompt: run  axa trust ${repo}  once, then re-run the demo`); }
      const settled = q.tickets.every((t) => ["done", "failed"].includes(t.status));
      if (settled) { result.finished = Date.now(); result.tickets = q.tickets.map((t) => ({ id: t.id, title: t.title, status: t.status, done_at: t.updated, log: t.log.slice(-4).map((l) => l.text) })); result.batches = q.batches; break; }
      if (Date.now() - result.started > timeoutMs) { result.timeout = true; result.tickets = q.tickets.map((t) => ({ id: t.id, title: t.title, status: t.status })); result.batches = q.batches; break; }
    }
    result.max_running = maxRunning.n;
    result.wall_s = Math.round(((result.finished || Date.now()) - result.started) / 1000);
    // the batch branch passes its checks on its own
    const b = result.batches?.at(-1);
    if (b?.worktree && existsSync(b.worktree)) { const c = spawnSync("npm", ["run", "check"], { cwd: b.worktree, encoding: "utf8" }); result.batch_check = c.status === 0 ? "pass" : "FAIL"; }
    result.main_untouched = git("rev-list", "--count", "main") === "1";
    if (review && b?.review?.id) {
      say(`[${name}] waiting up to 15 min for milestone review ${b.review.id}`);
      for (let i = 0; i < 180; i++) { const r = await h.api(`/api/review/${b.review.id}`).catch(() => null); if (r && ["done", "failed"].includes(r.state)) { result.review = { verdict: r.verdict, line: r.line, state: r.state }; break; } await sleep(5000); }
    }
  } finally {
    writeFileSync(join(scratch, `results-${name}.json`), JSON.stringify(result, null, 2));
    await stopHub(h);
  }
  return result;
}

mkdirSync(scratch, { recursive: true });
if (!existsSync(join(repo, ".git"))) makeRepo();
const out = [];
if (mode === "sequential" || mode === "both") out.push(await run("sequential", 1, basePort));
if (mode === "parallel" || mode === "both") out.push(await run("parallel", 4, basePort + 1));
console.log("\nmode        max  wall      tickets done  batch check  main untouched");
for (const r of out) console.log(`${r.mode.padEnd(11)} ${String(r.maxParallel).padEnd(4)} ${`${Math.floor(r.wall_s / 60)}m${String(r.wall_s % 60).padStart(2, "0")}s`.padEnd(9)} ${`${r.tickets.filter((t) => t.status === "done").length}/${r.tickets.length}`.padEnd(13)} ${(r.batch_check || "-").padEnd(12)} ${r.main_untouched}${r.timeout ? "  (TIMED OUT)" : ""}`);
const [s, p] = [out.find((r) => r.mode === "sequential"), out.find((r) => r.mode === "parallel")];
if (s && p) console.log(`speedup: ${(s.wall_s / p.wall_s).toFixed(2)}x (${s.wall_s}s -> ${p.wall_s}s)`);
