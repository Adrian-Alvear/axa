// AXA tickets in the hub: plan, dispatch, follow, integrate. One tick every few seconds:
//  1. sync: each running ticket's worker updates (<worktree>/.axa-ticket/updates.jsonl, written by bin/axa-ticket)
//     and its session's status (waiting -> needs_you, ended with commits -> in_review, gone -> failed)
//  2. start: send the /goal to sessions that became ready
//  3. auto mode: plan new tickets (new -> ready)
//  4. dispatch: ready tickets under the parallel cap and the usage budget, each in its own worktree session
//  5. integrate: a batch whose tickets are all finished
// Side effects come in through deps (sessions, review, usage), so it runs against fakes in tests.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitSync } from "./git.mjs";
import { branchOf } from "./tickets.mjs";
import { mergeTickets, plan, schedule, usedPct } from "./planner.mjs";
import { checkCommand } from "./intake.mjs";
import { integrateBatch } from "./integrate.mjs";

export const DEFAULTS = { auto: false, maxParallel: 4, budgetStop: 90, review: true, integrate: true, checks: null };
const GOAL_LIMIT = 4000;
export const TICKET_DIR = ".axa-ticket";

// The brief a cold worker reads first (.axa-ticket/BRIEF.md)
export function briefOf(t, { checks } = {}) {
  const list = (a) => a.map((x) => `- ${x}`).join("\n");
  const files = t.context.files.map((f) => `- \`${f.path}${f.lines ? `:${f.lines}` : ""}\`${f.why ? ` (${f.why})` : ""}`).join("\n");
  return [
    `# Ticket ${t.id}: ${t.title}`,
    `Project: ${t.project || t.repo} · branch \`${t.branch}\` (from \`${t.base || "the repo's branch"}\`) · size ${t.size}${t.ui ? " · UI change" : ""}`,
    `## The request (the user's words, verbatim)\n\n${t.request.split("\n").map((l) => `> ${l}`).join("\n")}`,
    `## Done when\n\n${list(t.acceptance)}\n- The project's checks pass: \`${checks}\`\n- Your work is committed on \`${t.branch}\` (several small commits are fine)`,
    files && `## Where to look\n\n${files}`,
    t.context.attachments.length && `## Attached by the user\n\n${list(t.context.attachments)}`,
    t.context.notes.length && `## Project notes\n\n${t.context.notes.join("\n\n")}`,
    t.context.decisions.length && `## Decisions already made (keep them)\n\n${list(t.context.decisions)}`,
    `## Rules\n\n${list(t.context.constraints)}`,
    t.depends_on.length && `## Builds on\n\n${t.depends_on.join(", ")} (already merged into your starting branch)`,
    `## Reporting (do this; the hub reads it)\n\n` +
      `- Stuck on something only the user can decide: \`axa-ticket update ${t.id} --status needs_you --log "<the question>"\`\n` +
      `- Progress worth noting: \`axa-ticket update ${t.id} --log "<one line>"\`\n` +
      `- Finished and verified: \`axa-ticket update ${t.id} --status in_review --log "<what changed; checks: PASS>"\`\n` +
      `- Can't be done: \`axa-ticket update ${t.id} --status failed --log "<why>"\``,
  ].filter(Boolean).join("\n\n") + "\n";
}

// The /goal condition (one line, under Claude Code's limit)
export function goalOf(t, { checks } = {}) {
  const acc = t.acceptance.join("; ");
  const g = `Ticket ${t.id}: ${t.title}. Read ${TICKET_DIR}/BRIEF.md first (the request, context and rules). Done when: ${acc}; the project's checks pass (${checks}); your work is committed on branch ${t.branch}; and you ran: axa-ticket update ${t.id} --status in_review --log "<what changed; checks result>". Never push or merge.`;
  return g.length <= GOAL_LIMIT ? g : `Ticket ${t.id}: ${t.title}. Read ${TICKET_DIR}/BRIEF.md first: it has the request, the acceptance criteria and the rules. Done when every acceptance criterion in it is met, the checks pass (${checks}), the work is committed on ${t.branch}, and you ran: axa-ticket update ${t.id} --status in_review --log "<what changed; checks result>". Never push or merge.`;
}

// Read the worker's updates after `cursor` lines: [{status?, log?, at}]
export function readUpdates(wt, cursor = 0) {
  const f = join(wt, TICKET_DIR, "updates.jsonl");
  if (!existsSync(f)) return { items: [], cursor };
  const lines = readFileSync(f, "utf8").split("\n").filter(Boolean);
  const items = lines.slice(cursor).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((x) => x && typeof x === "object");
  return { items, cursor: lines.length };
}

const excludeLocally = (repo, pattern) => {
  const r = gitSync(repo, "rev-parse", "--git-common-dir");
  if (r.status !== 0) return;
  const common = r.stdout.trim(), f = join(common.startsWith("/") ? common : join(repo, common), "info", "exclude");
  try { mkdirSync(join(f, ".."), { recursive: true }); const cur = existsSync(f) ? readFileSync(f, "utf8") : ""; if (!cur.split("\n").includes(pattern)) appendFileSync(f, `${cur && !cur.endsWith("\n") ? "\n" : ""}${pattern}\n`); } catch {}
};

// deps: { store, sessions: { create(opts), list(), send(id, text) }, settings() -> DEFAULTS-like, limits() -> readLimits(),
//   review({cwd, base, goal}) -> {id}, reviewOf(id) -> {verdict}, shoot(ticket, wt) -> [paths], pluginRoot, log(text) }
export function createTicketd(deps) {
  const { store } = deps;
  const log = deps.log || (() => {});
  const cfg = () => ({ ...DEFAULTS, ...(deps.settings?.() || {}) });
  const busy = new Set(); // batches being integrated

  // ---------- plan ----------
  function planNow({ ids } = {}) {
    const all = store.list();
    const scope = ids ? all.filter((t) => ids.includes(t.id) || t.status !== "new") : all;
    const p = plan(scope.map((t) => ({ ...t })));
    for (const m of p.merge) {
      const a = store.get(m.into), b = store.get(m.from);
      store.update(a.id, { fields: mergeTickets(a, b), log: `merged ${b.id} in (${m.why})` });
      store.update(b.id, { status: "failed", log: `merged into ${a.id} (${m.why})` });
    }
    for (const s of p.serialize) { const t = store.get(s.ticket); store.update(t.id, { depends_on: [...new Set([...t.depends_on, s.after])], log: `waits on ${s.after}: ${s.why}` }); }
    for (const id of p.ready) store.update(id, { status: "ready" });
    return p;
  }

  // ---------- dispatch ----------
  function baseFor(t) {
    // after its dependencies: the newest batch branch holding them
    const bs = t.depends_on.map((d) => store.get(d)?.batch).filter(Boolean);
    if (bs.length) return `axa/batch-${Math.max(...bs)}`;
    if (t.base) return t.base;
    const r = gitSync(t.repo, "rev-parse", "--abbrev-ref", "HEAD");
    return r.status === 0 ? r.stdout.trim() : "HEAD";
  }
  function dispatch(t) {
    if (!t.repo || !existsSync(t.repo)) { store.update(t.id, { status: "failed", log: `no repo for this ticket (${t.repo || "none"})` }); return null; }
    const base = baseFor(t), c = cfg();
    const b = store.openBatch(t.repo, base);
    let s;
    try { s = deps.sessions.create({ cwd: t.repo, mode: "claude", worktree: `t-${t.id.slice(2)}`, base, name: `${t.id} ${t.title}`.slice(0, 40) }); }
    catch (e) { store.update(t.id, { status: "failed", log: `couldn't open its session: ${e.message}` }); return null; }
    const wt = s.worktree?.path || s.cwd;
    const checks = checkCommand(wt, c.checks);
    const ticket = { ...t, base, branch: s.worktree?.branch || branchOf(t.id) };
    mkdirSync(join(wt, TICKET_DIR), { recursive: true });
    writeFileSync(join(wt, TICKET_DIR, "BRIEF.md"), briefOf(ticket, { checks }));
    writeFileSync(join(wt, TICKET_DIR, "ticket.json"), JSON.stringify({ id: t.id, title: t.title, branch: ticket.branch }, null, 2));
    excludeLocally(t.repo, `/${TICKET_DIR}/`);
    store.saveBatch({ ...b, tickets: [...new Set([...b.tickets, t.id])] });
    store.update(t.id, { status: "in_progress", session: s.id, worktree: wt, batch: b.n, base, branch: ticket.branch, goal_sent: false, cursor: 0, log: `dispatched to session ${s.id} in ${wt} (batch ${b.n})` });
    return s;
  }
  function dispatchNow() {
    const c = cfg();
    const all = store.list();
    const sch = schedule(all, { maxParallel: c.maxParallel, usage: usedPct(deps.limits?.()), budgetStop: c.budgetStop });
    const started = [];
    for (const id of sch.start) { const s = dispatch(store.get(id)); if (s) started.push({ id, session: s.id }); }
    return { started, queued: sch.queued };
  }

  // ---------- follow ----------
  function aheadOf(t) { const r = gitSync(t.worktree, "rev-list", "--count", `${t.base}..HEAD`); return r.status === 0 ? Number(r.stdout.trim()) : 0; }
  function sync() {
    const sessions = new Map(deps.sessions.list().map((s) => [s.id, s]));
    for (let t of store.list({ status: "in_progress,needs_you" })) {
      // the worker's own updates first
      if (t.worktree) {
        const u = readUpdates(t.worktree, t.cursor || 0);
        for (const x of u.items) {
          try { t = store.update(t.id, { status: x.status || undefined, log: x.log }, { by: "worker" }); }
          catch (e) { t = store.update(t.id, { log: `ignored a worker update: ${e.message}` }); }
        }
        if (u.cursor !== (t.cursor || 0)) t = store.update(t.id, { cursor: u.cursor });
      }
      if (!["in_progress", "needs_you"].includes(t.status)) continue;
      const s = sessions.get(t.session);
      if (!s || !s.alive || ["exited", "failed"].includes(s.status)) { store.update(t.id, { status: "failed", log: `its session ${!s ? "is gone" : s.status === "failed" ? `failed: ${s.error || "API error"}` : "exited"}` }); continue; }
      if (!t.goal_sent) {
        if (s.status === "needs_trust" && t.status !== "needs_you") store.update(t.id, { status: "needs_you", log: `the folder-trust prompt is open: answer it in the hub, or run axa trust ${t.repo}` });
        if (s.status === "ready") {
          const checks = checkCommand(t.worktree, cfg().checks);
          deps.sessions.send(s.id, `/goal ${goalOf(t, { checks })}`).then((r) => { if (r?.ok === false) log(`${t.id}: couldn't send the goal (${r.error})`); });
          store.update(t.id, { status: "in_progress", goal_sent: Date.now(), log: "goal sent" });
        }
        continue;
      }
      if (["waiting", "needs_trust"].includes(s.status) && t.status !== "needs_you") store.update(t.id, { status: "needs_you", log: `its session waits on you${s.choices?.question ? `: ${String(s.choices.question).split("\n").pop().slice(0, 160)}` : ""}` });
      else if (s.status === "working" && t.status === "needs_you") store.update(t.id, { status: "in_progress" });
      else if (s.status === "done" && Date.now() - t.goal_sent > 10_000) {
        // the goal ended but the worker didn't report
        const n = aheadOf(t);
        store.update(t.id, n ? { status: "in_review", log: `the session finished with ${n} commit${n > 1 ? "s" : ""} but didn't report; check its last message` } : { status: "needs_you", log: "the session finished without committing anything" });
      }
    }
  }

  // ---------- integrate ----------
  function readyToIntegrate(b) {
    if (b.state !== "open" || busy.has(b.n)) return false;
    const ts = b.tickets.map((i) => store.get(i)).filter(Boolean);
    if (!ts.some((t) => t.status === "in_review" && !(b.merged || []).includes(t.id))) return false;
    if (ts.some((t) => ["in_progress", "needs_you", "ready", "new"].includes(t.status))) return false;
    // more tickets of this repo about to start (ready, nothing to wait for) join this batch first
    const soon = store.list({ status: "ready" }).filter((t) => t.repo === b.repo && t.depends_on.every((d) => store.get(d)?.status === "done"));
    return soon.length === 0;
  }
  function integrate(n) {
    const b = store.batch(n);
    if (!b) throw Object.assign(new Error(`no batch ${n}`), { code: 404 });
    if (busy.has(n)) throw new Error(`batch ${n} is being integrated`);
    busy.add(n);
    try {
      const c = cfg();
      return integrateBatch(b, {
        store, checks: c.checks, pluginRoot: deps.pluginRoot, log: (x) => log(`batch-${n}: ${x}`),
        shoot: deps.shoot, review: c.review ? deps.review : null,
        reopen: (t, message, why) => {
          store.update(t.id, { status: "in_progress", goal_sent: Date.now(), cursor: t.cursor, log: `reopened by the integrator: ${why}` }, { by: "integrator" });
          const s = deps.sessions.list().find((x) => x.id === t.session && x.alive);
          if (s) deps.sessions.send(s.id, message.replace(/\s*\n\s*/g, " ")).catch(() => {});
          else store.update(t.id, { status: "failed", log: "its session is gone: retry it (status ready) to start a fresh one" });
        },
      });
    } finally { busy.delete(n); }
  }
  // a review's verdict, once it's known
  function followReviews() {
    for (const b of store.batches()) {
      if (!b.review?.id || b.review.verdict) continue;
      const r = deps.reviewOf?.(b.review.id);
      if (r?.verdict && r.state === "done") store.saveBatch({ ...b, review: { ...b.review, verdict: r.verdict, line: r.line || "" } });
    }
  }

  let ticking = false;
  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      const c = cfg();
      sync();
      if (c.auto && store.list({ status: "new" }).length) planNow();
      dispatchNow();
      if (c.integrate) for (const b of store.batches()) if (readyToIntegrate(b)) { try { integrate(b.n); } catch (e) { log(`batch-${b.n}: integration failed: ${e.message}`); store.saveBatch({ ...store.batch(b.n), state: "open", error: e.message }); } }
      followReviews();
    } finally { ticking = false; }
  }
  return { planNow, dispatchNow, dispatch, sync, integrate, tick, readyToIntegrate };
}
