// AXA tickets: the store. One JSON file per ticket (<dir>/T-<n>.json), batches in <dir>/batches/batch-<n>.json,
// the id counter in <dir>/counter. Status changes go through the transition table; a worker may only move its
// own ticket to in_progress / needs_you / in_review / failed ("done" is the integrator's: merged and checked).
// See docs/tickets/DESIGN.md.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const STATUSES = ["new", "ready", "in_progress", "needs_you", "in_review", "done", "failed"];
export const TRANSITIONS = {
  new: ["ready", "failed"],
  ready: ["in_progress", "new", "failed"],
  in_progress: ["needs_you", "in_review", "failed", "ready"],
  needs_you: ["in_progress", "in_review", "failed"],
  in_review: ["done", "in_progress", "failed"],
  failed: ["ready"],
  done: ["in_progress"],
};
export const WORKER_STATUSES = ["in_progress", "needs_you", "in_review", "failed"];
export const SIZES = ["S", "M", "L"];
const LOG_MAX = 50;
const ID = /^T-\d+$/;

export const canMove = (from, to) => from === to || (TRANSITIONS[from] || []).includes(to);
export const normId = (id) => { const m = /^(?:t-?)?(\d+)$/i.exec(String(id || "").trim()); return m ? `T-${Number(m[1])}` : String(id || "").toUpperCase(); };
export const branchOf = (id) => `axa/t-${normId(id).slice(2)}`;

const clip = (s, n) => { const t = String(s ?? ""); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
const strList = (a, n = 40, len = 400) => (Array.isArray(a) ? a : a == null || a === "" ? [] : [a]).map((x) => clip(String(x).trim(), len)).filter(Boolean).slice(0, n);

// What a ticket may hold (anything else is dropped): a ticket comes from the commander or the CLI
export function cleanTicket(t = {}) {
  const ctx = t.context || {};
  const files = (Array.isArray(ctx.files) ? ctx.files : []).slice(0, 60).map((f) => (typeof f === "string" ? { path: clip(f, 300) } : { path: clip(f?.path, 300), ...(f?.lines ? { lines: clip(f.lines, 40) } : {}), ...(f?.why ? { why: clip(f.why, 200) } : {}) })).filter((f) => f.path);
  return {
    title: clip(String(t.title || "").replace(/\s+/g, " ").trim(), 120),
    request: clip(t.request ?? "", 20_000),
    acceptance: strList(t.acceptance, 20, 300),
    project: t.project ? clip(t.project, 80) : null,
    repo: t.repo ? clip(t.repo, 400) : null,
    base: t.base ? clip(t.base, 120) : null,
    context: {
      files,
      attachments: strList(ctx.attachments, 20, 400),
      notes: strList(ctx.notes, 20, 4000),
      decisions: strList(ctx.decisions, 30, 400),
      constraints: strList(ctx.constraints, 30, 300),
    },
    size: SIZES.includes(t.size) ? t.size : "M",
    depends_on: strList(t.depends_on, 20, 20).map(normId).filter((x) => ID.test(x)),
    touches: strList(t.touches, 40, 300),
    area: strList(t.area, 10, 60).map((a) => a.toLowerCase()),
    ui: t.ui === true,
    ...(t.preview ? { preview: clip(t.preview, 300) } : {}),
  };
}

export function createStore(dir, { now = () => Date.now(), onChange = () => {} } = {}) {
  const bdir = join(dir, "batches");
  const ensure = () => { mkdirSync(bdir, { recursive: true, mode: 0o700 }); };
  const fileOf = (id) => join(dir, `${normId(id)}.json`);
  const write = (file, obj) => { ensure(); const tmp = `${file}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(obj, null, 2)); renameSync(tmp, file); };
  const read = (file) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } };
  const nextId = () => {
    ensure();
    const f = join(dir, "counter");
    const used = Math.max(Number(existsSync(f) ? readFileSync(f, "utf8") : 0) || 0, ...list().map((t) => Number(t.id.slice(2))));
    writeFileSync(f, String(used + 1));
    return `T-${used + 1}`;
  };
  function list({ status } = {}) {
    let names = [];
    try { names = readdirSync(dir).filter((n) => /^T-\d+\.json$/.test(n)); } catch {}
    const all = names.map((n) => read(join(dir, n))).filter(Boolean).sort((a, b) => Number(a.id.slice(2)) - Number(b.id.slice(2)));
    const want = status ? new Set(String(status).split(",")) : null;
    return want ? all.filter((t) => want.has(t.status)) : all;
  }
  const get = (id) => read(fileOf(id));
  function create(input, { by = "intake" } = {}) {
    const c = cleanTicket(input);
    if (!c.title) throw new Error("a ticket needs a title");
    if (!c.request) throw new Error("a ticket needs the user's request (verbatim)");
    const id = nextId(), at = now();
    const t = { id, ...c, status: "new", session: null, branch: branchOf(id), worktree: null, batch: null, links: {}, created: at, updated: at, log: [{ at, by, text: "created" }] };
    write(fileOf(id), t);
    onChange(t, { from: null, to: "new", by });
    return t;
  }
  // patch: { status, log, session, worktree, batch, links, depends_on, base, ... }. by: "worker" limits it.
  function update(id, patch = {}, { by = "hub" } = {}) {
    const t = get(id);
    if (!t) { const e = new Error(`no ticket ${normId(id)}`); e.code = 404; throw e; }
    const from = t.status, to = patch.status || from;
    if (!STATUSES.includes(to)) throw new Error(`unknown status "${to}" (one of ${STATUSES.join(", ")})`);
    if (by === "worker" && to !== from && !WORKER_STATUSES.includes(to)) throw new Error(`a worker can't set ${to}: only ${WORKER_STATUSES.join(", ")}`);
    if (!canMove(from, to)) throw new Error(`${t.id} can't go from ${from} to ${to}`);
    const at = now();
    if (by !== "worker") {
      for (const k of ["session", "worktree", "batch", "base", "repo", "branch", "goal_sent", "cursor"]) if (k in patch) t[k] = patch[k];
      if (patch.links) t.links = { ...t.links, ...patch.links };
      if (patch.depends_on) t.depends_on = cleanTicket({ depends_on: patch.depends_on }).depends_on;
      if (patch.fields) Object.assign(t, Object.fromEntries(Object.entries(cleanTicket({ ...t, ...patch.fields })).filter(([k]) => k in patch.fields)));
    }
    t.status = to;
    const text = patch.log ? clip(String(patch.log).replace(/\s+/g, " ").trim(), 500) : to !== from ? `${from} → ${to}` : "";
    if (text) t.log = [...(t.log || []), { at, by, text: to !== from && patch.log ? `${from} → ${to}: ${text}` : text }].slice(-LOG_MAX);
    t.updated = at;
    write(fileOf(t.id), t);
    if (to !== from || text) onChange(t, { from, to, by, text });
    return t;
  }
  function remove(id) { const t = get(id); if (!t) return false; renameSync(fileOf(id), `${fileOf(id)}.removed`); return true; }
  // ---------- batches ----------
  const bfile = (n) => join(bdir, `batch-${n}.json`);
  function batches() {
    let names = [];
    try { names = readdirSync(bdir).filter((n) => /^batch-\d+\.json$/.test(n)); } catch {}
    return names.map((n) => read(join(bdir, n))).filter(Boolean).sort((a, b) => a.n - b.n);
  }
  const batch = (n) => read(bfile(n));
  function saveBatch(b) { write(bfile(b.n), { ...b, updated: now() }); return b; }
  // the open batch of a repo (state "open"), or a new one
  function openBatch(repo, base) {
    const open = batches().find((b) => b.repo === repo && b.state === "open");
    if (open) return open;
    const n = Math.max(0, ...batches().map((b) => b.n)) + 1;
    return saveBatch({ n, repo, base: base || null, branch: `axa/batch-${n}`, state: "open", tickets: [], created: now(), log: [] });
  }
  return { dir, list, get, create, update, remove, batches, batch, saveBatch, openBatch };
}

// One compact table (CLI, the commander's tools): id, status, size, title, deps, session/branch
export function ticketTable(list) {
  if (!list.length) return "No tickets.";
  const rows = list.map((t) => [t.id, t.status, t.size, clip(t.title, 48), t.depends_on.length ? `after ${t.depends_on.join(",")}` : "", t.batch ? `batch-${t.batch}` : "", t.session ? `session ${t.session}` : ""]);
  const head = ["id", "status", "size", "title", "waits", "batch", "worker"];
  const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (r) => r.map((c, i) => c.padEnd(w[i])).join("  ").trimEnd();
  return [line(head), ...rows.map(line)].join("\n");
}
