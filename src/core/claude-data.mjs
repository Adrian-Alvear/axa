// What AXA reads from Claude Code's own files in ~/.claude/projects: your past chats (to list and
// resume them from the hub) and the tokens each chat has used.
import { costOf } from "./usage.mjs";
import { stripSpoken } from "./attention.mjs";
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { expand, files, inHome } from "../paths.mjs";

export const CHAT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const projectsDir = () => join(homedir(), ".claude", "projects");

function readSlice(file, start, bytes) {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(bytes);
    const n = readSync(fd, buf, 0, bytes, start);
    return buf.subarray(0, n).toString("utf8");
  } finally { closeSync(fd); }
}

// ---------- a chat's helper agents, as Claude Code records them ----------
// <chat>/subagents/agent-<id>.meta.json says `finished` when one is over (background ones too, whose end the hooks
// can miss), and agent-<id>.jsonl holds its steps (the tool calls; read once, then only what was added).
const STEP = Buffer.from('"type":"tool_use"'), ASSISTANT = Buffer.from('"type":"assistant"');
// the agent's own tool calls on one transcript line (its replies; never what a tool sent back)
function stepsIn(line) {
  if (line.indexOf(STEP) < 0 || line.indexOf(ASSISTANT) < 0) return 0;
  try { const r = JSON.parse(line.toString("utf8")); return r.type === "assistant" && Array.isArray(r.message?.content) ? r.message.content.filter((b) => b?.type === "tool_use").length : 0; } catch { return 0; }
}
const agentDirs = new Map(), agentSteps = new Map(); // chat -> { dir, at } / transcript -> { offset, steps }
export function agentFacts(chat, id, since = 0) {
  if (!CHAT_ID.test(String(chat)) || !/^[\w-]{1,64}$/.test(String(id))) return null;
  let d = agentDirs.get(chat);
  if (!d || (!d.dir && Date.now() - d.at > 60_000)) agentDirs.set(chat, (d = { dir: chatDir(chat), at: Date.now() }));
  if (!d.dir) return null;
  const base = join(d.dir, chat, "subagents", `agent-${id}`);
  let st; try { st = statSync(`${base}.jsonl`); } catch { return null; }
  let finished = false;
  try { finished = statSync(`${base}.meta.json`).mtimeMs >= since && JSON.parse(readFileSync(`${base}.meta.json`, "utf8")).finished === true; } catch {} // (written for this run, not an earlier one)
  const c = agentSteps.get(base) || { offset: 0, steps: 0 };
  if (st.size < c.offset) Object.assign(c, { offset: 0, steps: 0 });
  if (c.offset < st.size) {
    const fd = openSync(`${base}.jsonl`, "r"), buf = Buffer.alloc(1 << 20);
    try {
      let line = [], len = 0; // the line being read (a tool result can be megabytes long)
      for (let pos = c.offset; pos < st.size;) {
        const n = readSync(fd, buf, 0, Math.min(buf.length, st.size - pos), pos);
        if (!n) break;
        let from = 0;
        for (let nl = buf.indexOf(10, 0); nl >= 0 && nl < n; nl = buf.indexOf(10, from)) {
          const whole = len ? Buffer.concat([...line, buf.subarray(from, nl)]) : buf.subarray(from, nl);
          c.steps += stepsIn(whole); line = []; len = 0; from = nl + 1; c.offset = pos + from;
        }
        if (from < n) { line.push(Buffer.from(buf.subarray(from, n))); len += n - from; }
        pos += n;
      }
    } finally { closeSync(fd); }
  }
  agentSteps.set(base, c);
  return { finished, steps: c.steps, at: st.mtimeMs };
}

// ---------- chats ----------
// Titles: your own (/rename) wins, then Claude's generated title, then the first thing you typed.
// Only the start and the end of each transcript are read; results are cached by file size.
const chatCache = new Map(); // path -> { size, chat }
const firstText = (o) => {
  const c = o.message?.content;
  const t = typeof c === "string" ? c : Array.isArray(c) ? c.find((p) => p?.type === "text")?.text : null;
  // skip the wrappers Claude Code puts around commands and hook output
  if (!t || /^\s*<(command|local-command|system-reminder|bash-|task-notification)/.test(t)) return null;
  return t.replace(/\s+/g, " ").trim().slice(0, 100);
};
function describeChat(path, id, size, mtime) {
  const c = chatCache.get(path);
  if (c && c.size === size) return c.chat;
  const SLICE = 96 * 1024;
  const head = readSlice(path, 0, SLICE);
  const tail = size > SLICE ? readSlice(path, Math.max(0, size - SLICE), SLICE) : "";
  let custom, ai, first, cwd, branch;
  for (const chunk of [head, tail]) {
    for (const line of chunk.split("\n")) {
      if (!line.startsWith("{")) continue;
      let o;
      try { o = JSON.parse(line); } catch { continue; }
      if (o.type === "custom-title" && o.customTitle) custom = o.customTitle;
      if (o.aiTitle) ai = o.aiTitle;
      cwd ??= o.cwd;
      if (o.gitBranch) branch = o.gitBranch;
      if (o.type === "user" && !o.isMeta && !o.toolUseResult) first ??= firstText(o);
    }
  }
  const chat = cwd ? { id, title: custom || ai || first || "Untitled chat", cwd, project: basename(cwd), branch, updated: mtime } : null;
  chatCache.set(path, { size, chat });
  return chat;
}

// Most recent first. q filters on title and project. Only chats in folders inside your home that
// still exist (a chat resumes in its own folder).
export function listChats({ limit = 50, q = "" } = {}) {
  const found = [];
  try {
    for (const dir of readdirSync(projectsDir(), { withFileTypes: true })) {
      if (!dir.isDirectory()) continue;
      const d = join(projectsDir(), dir.name);
      for (const f of readdirSync(d)) {
        if (!f.endsWith(".jsonl") || !CHAT_ID.test(f.slice(0, -6))) continue;
        try { const st = statSync(join(d, f)); found.push({ path: join(d, f), id: f.slice(0, -6), size: st.size, updated: st.mtimeMs }); } catch {}
      }
    }
  } catch {}
  const needle = String(q || "").toLowerCase().trim();
  const out = [];
  for (const f of found.sort((a, b) => b.updated - a.updated)) {
    if (out.length >= limit) break;
    if (f.size < 200) continue; // started and closed without a message
    let chat;
    try { chat = describeChat(f.path, f.id, f.size, f.updated); } catch { continue; }
    if (!chat || !inHome(chat.cwd) || !existsSync(chat.cwd)) continue;
    if (needle && !`${chat.title} ${chat.project}`.toLowerCase().includes(needle)) continue;
    out.push(chat);
  }
  return out;
}
export const findChat = (id) => listChats({ limit: 2000 }).find((c) => c.id === id);

// ---------- usage: the tokens a chat has used, helper agents included ----------
// Read incrementally (one refresh per chat every USAGE_MS). Each API response counts once.
const USAGE_MS = 15_000;
const usageCache = new Map(); // chat -> { at, busy, dir, files: Map(path -> { offset, partial }), seen, tot }
function chatDir(chat) {
  try { for (const d of readdirSync(projectsDir())) if (existsSync(join(projectsDir(), d, `${chat}.jsonl`))) return join(projectsDir(), d); } catch {}
  return null;
}
// A chat's transcript file (cached; a miss is looked up again after a minute: the file appears with the first message)
const fileOf = new Map(); // chat -> { path, at }
export function chatFile(chat) {
  if (!CHAT_ID.test(String(chat || ""))) return null;
  const c = fileOf.get(chat);
  if (c && (c.path ? existsSync(c.path) : Date.now() - c.at < 60_000)) return c.path;
  const d = chatDir(chat), path = d ? join(d, `${chat}.jsonl`) : null;
  fileOf.set(chat, { path, at: Date.now() });
  return path;
}
function refreshUsage(chat) {
  const c = usageCache.get(chat) || { files: new Map(), seen: new Map(), tot: { input: 0, cached: 0, output: 0, written: 0 }, days: {} };
  usageCache.set(chat, c);
  if (c.busy || (c.at && Date.now() - c.at < USAGE_MS)) return;
  c.busy = true;
  try {
    c.dir ||= chatDir(chat);
    if (!c.dir) return;
    const paths = [join(c.dir, `${chat}.jsonl`)];
    try { for (const f of readdirSync(join(c.dir, chat, "subagents"))) if (f.endsWith(".jsonl")) paths.push(join(c.dir, chat, "subagents", f)); } catch {}
    for (const p of paths) {
      const f = c.files.get(p) || { offset: 0, partial: "" };
      c.files.set(p, f);
      const size = statSync(p).size;
      if (size < f.offset) Object.assign(f, { offset: 0, partial: "" });
      const end = Math.min(size, f.offset + 8 * 1024 * 1024); // at most 8MB per refresh
      if (end <= f.offset) continue;
      const text = readSlice(p, f.offset, end - f.offset);
      f.offset = end;
      const lines = (f.partial + text).split("\n");
      f.partial = lines.pop();
      for (const line of lines) {
        if (!line.includes('"usage"')) continue;
        let o; try { o = JSON.parse(line); } catch { continue; }
        const u = o.type === "assistant" && o.message?.usage;
        if (!u) continue;
        // the main chat's latest reply: which model answered, and how full its context is
        if (p === paths[0] && !o.isSidechain && o.message.model && o.message.model !== "<synthetic>") {
          c.model = o.message.model;
          c.context = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
        }
        // a streamed response repeats its line as it grows: count the largest numbers once
        const key = `${o.message.id}:${o.requestId}`;
        const now = { input: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0), cached: u.cache_read_input_tokens || 0, output: u.output_tokens || 0, written: u.cache_creation_input_tokens || 0 };
        const was = c.seen.get(key) || { input: 0, cached: 0, output: 0, written: 0 };
        // (and per local day, for usage per project per day: usage.mjs)
        const t = new Date(o.timestamp || Date.now()), day = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
        const d = (c.days[day] ||= { input: 0, cached: 0, output: 0, written: 0 });
        for (const k of ["input", "cached", "output", "written"]) if (now[k] > was[k]) { c.tot[k] += now[k] - was[k]; d[k] += now[k] - was[k]; was[k] = now[k]; }
        c.seen.set(key, was);
      }
    }
  } catch {} finally { c.busy = false; c.at = Date.now(); }
}
// Per-project token budget from ~/.axa/policy.json: { "default": { "budget": { "tokens": 5e6 } }, "projects": { "x": {...} } }
function budgetFor(cwd) {
  try {
    const p = JSON.parse(readFileSync(files.policy, "utf8"));
    const hit = Object.entries(p.projects || {}).find(([k]) => (/^[~/]/.test(k) ? expand(k) === cwd || cwd.startsWith(expand(k) + "/") : k === basename(cwd) || cwd.includes(`/${k}/.claude/worktrees/`)));
    return Number(hit?.[1]?.budget?.tokens ?? p.default?.budget?.tokens) || 0;
  } catch { return 0; }
}
// tokens = new input + output (what a budget limits); cache re-reads are cheap and reported apart
export function usageOf(chat, cwd, live) {
  if (!CHAT_ID.test(String(chat || ""))) return null;
  if (live) refreshUsage(chat);
  const c = usageCache.get(chat), tot = c?.tot;
  if (!tot) return null;
  const tokens = tot.input + tot.output, budget = budgetFor(cwd);
  // tokens: official (Claude Code's own transcript); cost: an estimate (usage.mjs list prices)
  return { tokens, input: tot.input, cached: tot.cached, output: tot.output, written: tot.written, cost: costOf(tot, c.model), cost_label: "estimate", days: c.days, budget: budget || undefined, over_budget: budget > 0 && tokens > budget, model: c.model, context: c.context };
}

// ---------- a chat's last messages, for the hub's preview ----------
// [{ role: "you" | "claude" | "system", text }] from the end of the transcript (tool calls and results left out).
// "system": what the console typed for the user (AXA supervisor notes) and background-agent completion notes
export function systemNote(text) {
  const t = String(text || "").trim();
  if (t.startsWith("[AXA supervisor:")) {
    const rest = t.slice(t.indexOf("]") + 1).trim(), cut = rest.indexOf(". Handle this under");
    return (cut >= 0 ? rest.slice(0, cut) : rest).trim() || "automatic update";
  }
  if (t.startsWith("<task-notification>")) {
    const sum = /<summary>([\s\S]*?)<\/summary>/.exec(t)?.[1]?.replace(/\s+/g, " ").trim();
    return sum ? `a background agent finished: ${sum}` : "a background agent finished";
  }
  return null;
}
export function chatMessages(id, max = 12) {
  if (!CHAT_ID.test(String(id))) return null;
  let path = null;
  try { for (const d of readdirSync(projectsDir())) { const p = join(projectsDir(), d, `${id}.jsonl`); if (existsSync(p)) { path = p; break; } } } catch {}
  if (!path) return null;
  const size = statSync(path).size, SLICE = 512 * 1024;
  const lines = readSlice(path, Math.max(0, size - SLICE), Math.min(size, SLICE)).split("\n");
  if (size > SLICE) lines.shift();
  const msgs = [];
  for (const line of lines) {
    if (!line.includes('"message"')) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.isMeta || o.isSidechain || (o.type !== "user" && o.type !== "assistant")) continue;
    const c = o.message?.content;
    const text = typeof c === "string" ? c : Array.isArray(c) ? c.filter((p) => p?.type === "text").map((p) => p.text).join("\n") : "";
    const note = o.type === "user" ? systemNote(text) : null;
    const at = Date.parse(o.timestamp) || undefined; // when it was said (the hub slots notifications in by time)
    if (note) { msgs.push({ role: "system", text: note.slice(0, 4000), at }); continue; }
    if (!text.trim() || /^\s*<(command|local-command|system-reminder|bash-|task-notification)/.test(text)) continue;
    const role = o.type === "user" ? "you" : "claude";
    // a streamed reply repeats; keep the last version of each message
    const key = o.message?.id;
    if (key && msgs.length && msgs.at(-1).key === key) msgs[msgs.length - 1].text = text;
    else msgs.push({ role, text: text.slice(0, 4000), key, at });
  }
  // (the agent's spoken line, "🔊 ...", is for AXA's voice: not shown in the chat)
  return msgs.slice(-max).map(({ role, text, at }) => ({ role, text: role === "you" ? text : stripSpoken(text), ...(at ? { at } : {}) }));
}
