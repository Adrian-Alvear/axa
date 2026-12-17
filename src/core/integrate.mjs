// AXA tickets: the integrator. Merges a batch's finished ticket branches into one local batch branch
// (axa/batch-<n>, in its own worktree), runs the project's checks once, takes screenshots of UI tickets, and
// starts a milestone review. A conflict (after one whitespace-blind retry) or a check failure reopens only the
// ticket that caused it. Never pushes, never touches main. Side effects come in through deps, so tests run on
// throwaway repos.
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { gitSync } from "./git.mjs";
import { checkCommand } from "./intake.mjs";

const g = (cwd, ...a) => { const r = gitSync(cwd, ...a); return { ok: r.status === 0, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() }; };
const tail = (s, n = 1500) => { const t = String(s || "").trimEnd(); return t.length > n ? "…" + t.slice(-n) : t; };

// Who merge commits are by: the repo's own identity, else its last commit's author (local commits only)
function identity(repo) {
  if (g(repo, "config", "user.email").out) return [];
  const who = g(repo, "log", "-1", "--format=%an%x00%ae").out.split("\0");
  const [name, email] = who[0] ? who : ["AXA integrator", "axa@localhost"];
  return ["-c", `user.name=${name}`, "-c", `user.email=${email}`];
}

// Run the checks in a folder: { ok, cmd, ms, output }
export function runChecks(cwd, cmd, { pluginRoot = "", timeoutMs = 15 * 60_000 } = {}) {
  const t0 = Date.now();
  const r = spawnSync("bash", ["-c", cmd], { cwd, encoding: "utf8", timeout: timeoutMs, env: { ...process.env, CLAUDE_PLUGIN_ROOT: pluginRoot, CI: "1" } });
  return { ok: r.status === 0, cmd, ms: Date.now() - t0, output: tail(`${r.stdout || ""}${r.stderr || ""}`) };
}

// The branch a batch starts from: the newest batch branch any of its tickets started from, else the base
export function startBase(tickets, fallback) {
  const nums = tickets.map((t) => /^axa\/batch-(\d+)$/.exec(t.base || "")?.[1]).filter(Boolean).map(Number);
  return nums.length ? `axa/batch-${Math.max(...nums)}` : tickets.find((t) => t.base)?.base || fallback;
}

// The batch's worktree (created on its branch from `from` the first time)
export function batchWorktree(repo, n, from) {
  const path = join(repo, ".claude", "worktrees", `batch-${n}`), branch = `axa/batch-${n}`;
  if (!existsSync(path)) {
    const has = g(repo, "rev-parse", "--verify", "-q", `refs/heads/${branch}`).ok;
    const r = has ? g(repo, "worktree", "add", path, branch) : g(repo, "worktree", "add", "-b", branch, path, from);
    if (!r.ok) throw new Error(`couldn't create the batch worktree: ${r.err}`);
  }
  // an npm project's checks need its packages: borrow the repo's node_modules (read-only use)
  if (existsSync(join(repo, "node_modules")) && !existsSync(join(path, "node_modules"))) { try { symlinkSync(join(repo, "node_modules"), join(path, "node_modules")); } catch {} }
  return { path, branch };
}

// Files a ticket's branch changed since it left `base`
const changed = (wt, base, branch) => g(wt, "diff", "--name-only", `${base}...${branch}`).out.split("\n").filter(Boolean);

// Merge one branch: { ok, how, conflicts }. A conflict is retried once ignoring whitespace (the trivial kind).
export function mergeBranch(wt, branch, message, id = []) {
  const m = g(wt, ...id, "merge", "--no-ff", "--no-edit", "-m", message, branch);
  if (m.ok) return { ok: true, how: "merged" };
  const conflicts = g(wt, "diff", "--name-only", "--diff-filter=U").out.split("\n").filter(Boolean);
  g(wt, "merge", "--abort");
  const ws = g(wt, ...id, "merge", "--no-ff", "--no-edit", "-X", "ignore-all-space", "-m", message, branch);
  if (ws.ok) return { ok: true, how: "merged (whitespace-only conflict resolved)" };
  g(wt, "merge", "--abort");
  return { ok: false, conflicts: conflicts.length ? conflicts : ["(merge failed: " + tail(m.err || m.out, 200) + ")"] };
}

// Integrate a batch. deps: { store, pluginRoot, checks (cmd or null), shoot(ticket, wt, outDir) -> [paths],
// review({cwd, base, goal}) -> {id}, reopen(ticket, message), log(text) }. Returns the saved batch.
export function integrateBatch(b, deps) {
  const { store, log = () => {} } = deps;
  const all = b.tickets.map((id) => store.get(id)).filter(Boolean);
  const todo = all.filter((t) => t.status === "in_review" && !(b.merged || []).includes(t.id));
  b = store.saveBatch({ ...b, state: "integrating", merged: b.merged || [] });
  const from = b.start || startBase(all, b.base || "HEAD");
  const { path: wt, branch } = batchWorktree(b.repo, b.n, from);
  if (!b.start) b.start = g(wt, "rev-parse", "HEAD").out;
  const id = identity(b.repo);
  const note = (text) => { b.log = [...(b.log || []), { at: Date.now(), text }].slice(-50); log(text); };
  const reopen = (t, why, message) => { note(`${t.id} reopened: ${why}`); deps.reopen?.(t, message, why); };

  // 1. merge each finished ticket
  const merged = [];
  for (const t of todo) {
    const before = g(wt, "rev-parse", "HEAD").out;
    const r = mergeBranch(wt, t.branch, `Merge ${t.id}: ${t.title}`, id);
    if (r.ok) { merged.push({ t, before }); note(`${t.id} ${r.how}`); continue; }
    const mine = new Set(r.conflicts);
    const others = (b.merged || []).concat(merged.map((x) => x.t.id)).map((x) => store.get(x)).filter(Boolean)
      .filter((o) => changed(wt, b.start, o.branch).some((f) => mine.has(f))).map((o) => o.id);
    reopen(t, `conflicts in ${r.conflicts.join(", ")}${others.length ? ` with ${others.join(", ")}` : ""}`,
      `Integration of ${branch}: your branch ${t.branch} conflicts with ${others.length ? others.join(", ") : "the batch"} in ${r.conflicts.join(", ")}. Merge ${branch} into your branch (git merge ${branch}), resolve the conflicts keeping both changes' intent, re-run the checks, commit, then run: axa-ticket update ${t.id} --status in_review --log "merged ${branch}, conflicts resolved, checks pass".`);
  }

  // 2. the checks, once (when anything new went in)
  const cmd = checkCommand(wt, deps.checks);
  let checks = b.checks || null, good = merged;
  if (merged.length) {
    checks = runChecks(wt, cmd, { pluginRoot: deps.pluginRoot });
    note(`checks ${checks.ok ? "pass" : "FAIL"}: ${cmd} (${Math.round(checks.ms / 1000)} s)`);
    if (!checks.ok) {
      // replay the merges one at a time, the checks after each: the first that breaks them is reopened
      g(wt, "reset", "--hard", merged[0].before);
      good = [];
      for (const x of merged) {
        const before = g(wt, "rev-parse", "HEAD").out;
        const r = mergeBranch(wt, x.t.branch, `Merge ${x.t.id}: ${x.t.title}`, id);
        const c = r.ok ? runChecks(wt, cmd, { pluginRoot: deps.pluginRoot }) : null;
        if (r.ok && c.ok) { good.push(x); continue; }
        g(wt, "reset", "--hard", before);
        reopen(x.t, `the checks fail once it's merged (${cmd})`, `Integration of ${branch}: with your branch ${x.t.branch} merged, the project's checks fail (${cmd}). Output (end):\n${c ? c.output : "merge failed"}\nMerge ${branch} into your branch, fix it, re-run the checks, commit, then run: axa-ticket update ${x.t.id} --status in_review --log "<what you fixed>, checks pass".`);
      }
      checks = good.length ? runChecks(wt, cmd, { pluginRoot: deps.pluginRoot }) : { ok: true, cmd, ms: 0, output: "nothing merged" };
      note(`checks after the replay ${checks.ok ? "pass" : "FAIL"} with ${good.map((x) => x.t.id).join(", ") || "nothing"} merged`);
    }
  }
  if (checks && !checks.ok) {
    // still failing with only "good" merges (flaky or the base itself fails): nothing becomes done
    for (const x of good) reopen(x.t, "the batch's checks still fail", `Integration of ${branch}: the checks (${cmd}) fail on the batch. Output (end):\n${checks.output}`);
    good = [];
  }

  // 3. screenshots of UI tickets, then done
  for (const x of good) {
    const shots = x.t.ui && deps.shoot ? deps.shoot(x.t, wt) : [];
    store.update(x.t.id, { status: "done", links: { batch: branch, ...(shots.length ? { shots } : {}) }, log: `merged into ${branch}; checks pass (${cmd})${shots.length ? `; ${shots.length} screenshots` : ""}` }, { by: "integrator" });
  }
  b.merged = [...(b.merged || []), ...good.map((x) => x.t.id)];
  b.checks = checks ? { ok: checks.ok, cmd: checks.cmd, ms: checks.ms, output: checks.ok ? "" : checks.output } : null;
  b.head = g(wt, "rev-parse", "HEAD").out;
  b.worktree = wt;
  // 4. the milestone review of the whole batch (start..HEAD)
  if (good.length && deps.review) {
    try { const r = deps.review({ cwd: wt, base: b.start, goal: `Batch ${b.n}: ${b.merged.map((i) => `${i} ${store.get(i)?.title || ""}`).join("; ")}` }); b.review = { id: r.id, verdict: null }; note(`milestone review ${r.id} started`); }
    catch (e) { note(`milestone review not started: ${e.message}`); }
  }
  const open = b.tickets.map((i) => store.get(i)).filter((t) => t && !["done", "failed"].includes(t.status));
  b.state = open.length ? "open" : b.merged.length ? "integrated" : "failed";
  return store.saveBatch(b);
}
