// AXA tickets: the planner. Pure rules, no I/O.
//  - overlap: two tickets collide when a path one touches equals or contains a path the other touches (a folder
//    contains its files), or when they share an area tag
//  - plan(): new tickets become ready; overlapping ones are merged (both small and new) or serialized (the later
//    one waits on the earlier one)
//  - schedule(): which ready tickets may start now: dependencies done, no overlap with a running ticket, at most
//    maxParallel running, nothing new when the usage budget is spent
const RUNNING = new Set(["in_progress", "needs_you"]);
const norm = (p) => String(p).trim().replace(/^\.\//, "").replace(/\/+$/, "").replace(/\/\*\*?$/, "");
const contains = (a, b) => a === b || b.startsWith(a + "/");

// The paths/areas two tickets share ([] when none)
export function overlapOf(a, b) {
  const pa = (a.touches || []).map(norm).filter(Boolean), pb = (b.touches || []).map(norm).filter(Boolean);
  const hits = new Set();
  for (const x of pa) for (const y of pb) if (contains(x, y) || contains(y, x)) hits.add(x.length <= y.length ? x : y);
  const areas = (a.area || []).filter((t) => (b.area || []).includes(t)).map((t) => `area:${t}`);
  return [...hits, ...areas];
}
export const overlaps = (a, b) => overlapOf(a, b).length > 0;

// Do a's dependencies (transitively) include b?
function dependsOn(a, b, byId, seen = new Set()) {
  for (const d of a.depends_on || []) {
    if (d === b.id) return true;
    if (seen.has(d)) continue;
    seen.add(d);
    const t = byId.get(d);
    if (t && dependsOn(t, b, byId, seen)) return true;
  }
  return false;
}

// Plan the new tickets of one set. Returns actions: { merge: [{into, from, why}], serialize: [{ticket, after, why}],
// ready: [ids] }. Tickets of different repos never collide. A merge keeps the lower id.
export function plan(tickets) {
  const byId = new Map(tickets.map((t) => [t.id, t]));
  const active = tickets.filter((t) => !["done", "failed"].includes(t.status));
  const fresh = active.filter((t) => t.status === "new");
  const out = { merge: [], serialize: [], ready: [] }, merged = new Set();
  for (const t of fresh) {
    if (merged.has(t.id)) continue;
    for (const o of active) {
      if (o.id === t.id || merged.has(o.id) || (o.repo || o.project) !== (t.repo || t.project)) continue;
      const shared = overlapOf(t, o);
      if (!shared.length) continue;
      const [first, later] = Number(o.id.slice(2)) < Number(t.id.slice(2)) ? [o, t] : [t, o];
      if (dependsOn(later, first, byId) || dependsOn(first, later, byId)) continue; // already ordered
      const why = `both touch ${shared.slice(0, 3).join(", ")}`;
      if (first.status === "new" && later.status === "new" && first.size === "S" && later.size === "S") {
        out.merge.push({ into: first.id, from: later.id, why });
        merged.add(later.id);
      } else {
        out.serialize.push({ ticket: later.id, after: first.id, why });
        later.depends_on = [...(later.depends_on || []), first.id]; // so later pairs see the order
      }
    }
  }
  out.ready = fresh.map((t) => t.id).filter((id) => !merged.has(id));
  return out;
}

// Merge ticket b into a (fields only; the caller saves a and fails b with a log line)
export function mergeTickets(a, b) {
  const uniq = (x) => [...new Set(x)];
  return {
    title: `${a.title} + ${b.title}`.slice(0, 120),
    request: `${a.request}\n\n${b.request}`,
    acceptance: uniq([...a.acceptance, ...b.acceptance]),
    touches: uniq([...a.touches, ...b.touches]),
    area: uniq([...(a.area || []), ...(b.area || [])]),
    depends_on: uniq([...a.depends_on, ...b.depends_on]).filter((d) => d !== a.id && d !== b.id),
    size: "M",
    ui: a.ui || b.ui,
    context: {
      files: [...a.context.files, ...b.context.files.filter((f) => !a.context.files.some((g) => g.path === f.path))],
      attachments: uniq([...a.context.attachments, ...b.context.attachments]),
      notes: uniq([...a.context.notes, ...b.context.notes]),
      decisions: uniq([...a.context.decisions, ...b.context.decisions]),
      constraints: uniq([...a.context.constraints, ...b.context.constraints]),
    },
  };
}

// The share of the account's usage spent (0-100, the larger of 5-hour and weekly), or null when unknown/stale
export function usedPct(limits, now = Date.now()) {
  if (!limits || (limits.age_ms ?? 0) > 6 * 3600_000) return null;
  const v = [limits.five_hour, limits.seven_day].map((x) => {
    if (!x || !Number.isFinite(x.pct)) return null;
    return x.resets_at && x.resets_at < now ? 0 : x.pct; // a window that has reset since
  }).filter((x) => x != null);
  return v.length ? Math.max(...v) : null;
}

// Which ready tickets may start now. Returns { start: [ids], queued: [{id, why}] }.
export function schedule(tickets, { maxParallel = 4, usage = null, budgetStop = 90 } = {}) {
  const byId = new Map(tickets.map((t) => [t.id, t]));
  const running = tickets.filter((t) => RUNNING.has(t.status));
  const ready = tickets.filter((t) => t.status === "ready").sort((a, b) => Number(a.id.slice(2)) - Number(b.id.slice(2)));
  const start = [], queued = [];
  const spent = usage != null && usage >= budgetStop;
  let slots = Math.max(0, maxParallel - running.length);
  for (const t of ready) {
    const waits = (t.depends_on || []).filter((d) => byId.get(d)?.status !== "done");
    if (waits.length) { queued.push({ id: t.id, why: `waits on ${waits.join(", ")}` }); continue; }
    const clash = [...running, ...start.map((id) => byId.get(id))].find((o) => (o.repo || o.project) === (t.repo || t.project) && overlaps(t, o));
    if (clash) { queued.push({ id: t.id, why: `overlaps ${clash.id} (${overlapOf(t, clash).slice(0, 2).join(", ")})` }); continue; }
    if (spent) { queued.push({ id: t.id, why: `usage at ${usage}% (stops at ${budgetStop}%)` }); continue; }
    if (slots <= 0) { queued.push({ id: t.id, why: `${maxParallel} running (max parallel)` }); continue; }
    start.push(t.id); slots--;
  }
  return { start, queued };
}
