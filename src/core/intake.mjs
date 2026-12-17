// AXA tickets: intake. The commander splits a message with the `tickets` skill (it understands the words); this
// module holds the deterministic parts it and `axa tickets new` share:
//  - splitRequests(): a fallback splitter, one piece per distinct request (list items, paragraphs, "also ...")
//  - guesses from the words: title, likely files (touches), ui, size
//  - contextPack(): what a cold worker needs besides the request: CLAUDE.md, the handoff's next steps and
//    decisions, the files the request names (with line hits), attachments, constraints
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gitSync } from "./git.mjs";

const LIST_ITEM = /^\s*(?:\d+[.)]|[-*•]|\(\d+\)|[a-z][.)])\s+/i;
const STARTERS = /(?:^|(?<=[.!?]\s+))(?:also|and also|another thing|plus|oh and|separately|next|then also|one more thing|and then)\b[,:]?\s*/gi;

// Split a message into requests. Each piece is the user's own words (verbatim, trimmed). Text before a list is a
// shared preamble, returned separately so every ticket can carry it.
export function splitRequests(text) {
  const src = String(text || "").replace(/\r\n/g, "\n").trim();
  if (!src) return { preamble: "", requests: [] };
  const lines = src.split("\n");
  const items = [], pre = [];
  let cur = null;
  // text before and after the list is the shared preamble ("Three things:", "Don't push any of it.")
  for (const line of lines) {
    if (LIST_ITEM.test(line)) { if (cur !== null) items.push(cur); cur = line.replace(LIST_ITEM, "").trim(); }
    else if (cur !== null && /^\s{2,}\S/.test(line)) cur += " " + line.trim(); // an indented continuation
    else if (cur !== null && !line.trim()) continue;
    else { if (cur !== null) { items.push(cur); cur = null; } pre.push(line); }
  }
  if (cur !== null) items.push(cur);
  if (items.length >= 2) return { preamble: pre.join("\n").trim(), requests: items.filter((x) => x.length > 2) };
  // no list: paragraphs, then sentences that start a new ask ("Also ...", "Another thing ...")
  const paras = src.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const pieces = paras.flatMap((p) => {
    const cut = [];
    let last = 0;
    for (const m of p.matchAll(STARTERS)) { if (m.index > 0) { cut.push(p.slice(last, m.index)); last = m.index; } }
    cut.push(p.slice(last));
    return cut.map((c) => c.trim()).filter(Boolean);
  });
  // a piece too short to be a request of its own ("Thanks!") joins the one before
  const out = [];
  for (const p of pieces) { if (out.length && (p.length < 15 || !/[a-z]{3}/i.test(p))) out[out.length - 1] += " " + p; else out.push(p); }
  return { preamble: "", requests: out };
}

// "Can you please improve the status line so it shows the branch." -> "Improve the status line so it shows the branch"
export function titleOf(request) {
  let t = String(request).split(/(?<=[.!?])\s|\n/)[0].trim();
  t = t.replace(/^(?:also|and also|another thing|plus|oh and|separately|next|one more thing|and then)\b[,:]?\s*/i, "")
    .replace(/^(?:(?:can|could|would) you\s+|please\s+|i(?:'d| would)? (?:want|like|need) (?:you )?to\s+|let'?s\s+|we (?:need|should) to?\s*|i want\s+)+/i, "")
    .replace(/^please\s+/i, "").replace(/[.!?]+$/, "").trim();
  if (t.length > 72) t = t.slice(0, 71).replace(/\s+\S*$/, "") + "…";
  return t ? t[0].toUpperCase() + t.slice(1) : "Untitled request";
}

const PATH = /(?:^|[\s(`'"])((?:[\w.-]+\/)+[\w.-]*\w|[\w-]+\.(?:mjs|cjs|js|ts|tsx|jsx|css|scss|html|md|json|py|go|rs|sh|yml|yaml|toml|sql))(?=$|[\s)`'",.:;!?])/g;
export const pathsIn = (text) => [...new Set([...String(text).matchAll(PATH)].map((m) => m[1].replace(/^\.\//, "")))];
const TICKED = /`([^`\n]{3,60})`/g;
export const identifiersIn = (text) => [...new Set([...String(text).matchAll(TICKED)].map((m) => m[1].trim()).filter((s) => /^[\w.$-]+$/.test(s) && !s.includes("/")))];

const UI = /\b(look|looks|appearance|colou?rs?|style|styling|css|layout|design|theme|button|page|screen|ui|ux|font|spacing|icon|logo|dark mode|light mode|animation|visual|status ?line|board|panel)\b/i;
export const isUi = (text) => UI.test(String(text));
export function sizeOf(text) {
  const s = String(text);
  if (/\b(redesign|rewrite|refactor|migrate|system|architecture|from scratch|overhaul|end[- ]to[- ]end)\b/i.test(s) || s.length > 900) return "L";
  if (s.length < 140 && /\b(typo|rename|tweak|bump|small|quick|one[- ]line|label|wording|colou?r|fix)\b/i.test(s)) return "S";
  return s.length < 90 ? "S" : "M";
}

// Constraints the words state, plus the ones every ticket has
export const ALWAYS = [
  "Work only in this worktree, on its branch; commit your work there.",
  "Never push, never merge into main or any other branch: the user decides.",
  "Verify before reporting done: run the project's checks and say the result.",
];
export function constraintsIn(text) {
  const s = String(text), out = [];
  const say = (re, line) => { if (re.test(s)) out.push(line); };
  say(/\bdon'?t push|no push|never push|do not push/i, "Don't push (the user said so).");
  say(/\bkeep (?:the )?(?:look|style|design|layout)|same look|don'?t change the look/i, "Keep the current look: change behaviour, not appearance, unless the ticket says so.");
  say(/\bno new dependenc|without (?:new |adding )?dependenc|zero[- ]dep/i, "No new dependencies.");
  for (const m of s.matchAll(/\b(?:don'?t|do not|never) (touch|change|edit|modify) ([^.,;\n]{2,60})/gi)) out.push(`Don't ${m[1].toLowerCase()} ${m[2].trim()} (the user said so).`);
  return [...new Set(out)];
}

const readHead = (f, n) => { try { return statSync(f).isFile() ? readFileSync(f, "utf8").slice(0, n) : null; } catch { return null; } };
// "## Next up" / "## Decisions to keep" sections of a handoff file
export function sectionOf(md, name) {
  const lines = String(md || "").split("\n"), i = lines.findIndex((l) => new RegExp(`^#{1,4}\\s*${name}`, "i").test(l));
  if (i < 0) return "";
  const level = /^#+/.exec(lines[i])[0].length, rest = lines.slice(i + 1);
  const end = rest.findIndex((l) => { const m = /^(#+)\s/.exec(l); return m && m[1].length <= level; });
  return (end < 0 ? rest : rest.slice(0, end)).join("\n").trim();
}

// The project's check command: tickets.checks, else package.json "check", else "test", else the verify script
export function checkCommand(repo, configured) {
  if (configured) return configured;
  try {
    const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
    if (pkg.scripts?.check) return "npm run check";
    if (pkg.scripts?.test && !/no test specified/.test(pkg.scripts.test)) return "npm test";
  } catch {}
  return 'node "$CLAUDE_PLUGIN_ROOT/skills/verify/verify.mjs" .';
}

// The context pack for one request in one repo
export function contextPack({ repo, request, preamble = "", attachments = [], files = [], notes = [], decisions = [], constraints = [] }) {
  const text = `${preamble}\n${request}`;
  const pack = { files: [...files], attachments: [...attachments], notes: [...notes], decisions: [...decisions], constraints: [...ALWAYS, ...constraintsIn(text), ...constraints] };
  if (repo && existsSync(repo)) {
    const claude = readHead(join(repo, "CLAUDE.md"), 3000);
    if (claude) pack.notes.push(`CLAUDE.md (project instructions):\n${claude.trim()}`);
    const handoffFile = ["docs/HANDOFF.md", "HANDOFF.md", "TODO.md"].map((f) => join(repo, f)).find(existsSync);
    const handoff = handoffFile ? readHead(handoffFile, 60_000) : "";
    const next = sectionOf(handoff, "Next up");
    if (next) pack.notes.push(`Handoff, "Next up":\n${next.slice(0, 1500)}`);
    const keep = sectionOf(handoff, "Decisions");
    for (const l of keep.split("\n").map((x) => x.replace(/^\s*[-*]\s*/, "").trim()).filter(Boolean).slice(0, 15)) pack.decisions.push(l);
    // files the words name that exist, then line hits of `identifiers`
    for (const p of pathsIn(text)) if (existsSync(join(repo, p)) && !pack.files.some((f) => f.path === p)) pack.files.push({ path: p, why: "named in the request" });
    for (const id of identifiersIn(text).slice(0, 6)) {
      const r = gitSync(repo, "grep", "-n", "-I", "--max-count=3", "-F", id);
      const hits = r.status === 0 ? r.stdout.split("\n").filter(Boolean).slice(0, 4) : [];
      for (const h of hits) {
        const [path, line] = h.split(":");
        if (!pack.files.some((f) => f.path === path && f.lines === line)) pack.files.push({ path, lines: line, why: `\`${id}\`` });
      }
    }
  }
  pack.constraints = [...new Set(pack.constraints)];
  pack.decisions = [...new Set(pack.decisions)];
  return pack;
}

// Ticket drafts from one message (the CLI and the fallback path; the commander may pass its own split instead)
export function draftsFrom(text, { repo = null, project = null, base = null, attachments = [] } = {}) {
  const { preamble, requests } = splitRequests(text);
  return requests.map((request) => {
    const touches = pathsIn(request);
    return {
      title: titleOf(request),
      request: preamble ? `${preamble}\n\n${request}` : request,
      acceptance: [`Done as the request says: "${request.length > 160 ? request.slice(0, 157) + "…" : request}"`, `The project's checks pass (${checkCommand(repo || ".")})`],
      project, repo, base,
      touches,
      ui: isUi(request),
      size: sizeOf(request),
      context: contextPack({ repo, request, preamble, attachments }),
    };
  });
}
