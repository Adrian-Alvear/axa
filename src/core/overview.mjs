// A session at a glance (GET /api/terms/:id/overview): its goal, plan, files touched and checks run, read
// from its transcript items (transcript.mjs) and its folder's git state.
import { spawnSync } from "node:child_process";

const CHECKS = [
  [/\b(?:npm|pnpm|yarn|bun) (?:run )?typecheck\b|\btsc\b(?!.*--init)/, "Typecheck"],
  [/\b(?:npm|pnpm|yarn|bun) (?:run )?lint\b|\beslint\b|\bruff\b|\bclippy\b/, "Lint"],
  [/\b(?:npm|pnpm|yarn|bun) (?:run )?check\b|verify\.mjs\b/, "Checks"],
  [/\b(?:npm|pnpm|yarn|bun) (?:run )?(?:test|e2e)\b|\bnode --test\b|\bvitest\b|\bjest\b|\bpytest\b|\bcargo test\b|\bgo test\b|\bplaywright test\b/, "Tests"],
  [/\b(?:npm|pnpm|yarn|bun) (?:run )?build(?::\w+)?\b|\bcargo build\b|\bnext build\b|\bvite build\b/, "Build"],
];
const STATE = { completed: "done", in_progress: "doing", pending: "todo" };

/** goal, steps, checks from transcript items. */
export function overviewOf(items) {
  const users = items.filter((i) => i.type === "user");
  // a /goal wins; else the first thing asked
  const goalItem = [...users].reverse().find((u) => /^\s*\/goal\b/.test(u.text)) || users[0];
  const goal = goalItem ? goalItem.text.replace(/^\s*\/goal\s*/, "").replace(/\s+/g, " ").trim().slice(0, 600) : "";
  const todo = [...items].reverse().find((i) => i.type === "tool" && Array.isArray(i.todos));
  const steps = todo ? todo.todos.map((t) => ({ text: t.text, state: STATE[t.status] || "todo" })) : [];
  const checks = new Map();
  for (const i of items) {
    if (i.type !== "tool" || i.tool !== "Bash" || !i.command) continue;
    const hit = CHECKS.find(([re]) => re.test(i.command));
    if (!hit) continue;
    const state = i.result === undefined ? "running" : i.error ? "fail" : "pass";
    checks.set(hit[1], { name: hit[1], state, detail: (i.result || "").split(/(?<=[.!])\s/)[0].slice(0, 80), at: i.at });
  }
  return { goal, steps, checks: [...checks.values()], started: items[0]?.at || null };
}

/** Files changed in a folder's working tree against HEAD: [{ path, status, added, removed }]. */
export function changedFiles(dir) {
  const git = (...a) => spawnSync("git", ["-C", dir, ...a], { encoding: "utf8", timeout: 5000 });
  const num = git("diff", "--numstat", "HEAD");
  if (num.status !== 0) return [];
  const out = [];
  for (const l of num.stdout.split("\n")) {
    const [a, r, p] = l.split("\t");
    if (p) out.push({ path: p, status: "modified", added: Number(a) || 0, removed: Number(r) || 0 });
  }
  for (const p of (git("ls-files", "--others", "--exclude-standard").stdout || "").split("\n").filter(Boolean).slice(0, 200)) out.push({ path: p, status: "added", added: 0, removed: 0 });
  return out.slice(0, 300);
}
