// A session's whole conversation as typed items, for the desktop app's chat and its "scroll back" paging
// (GET /api/terms/:id/transcript?limit=N&before=<ms>), and the stream of new items (/events "transcript").
//
// Read from Claude Code's own transcript (~/.claude/projects/<dir>/<chat>.jsonl): incrementally (only the
// bytes added since the last read), cached per file. Only "user" and "assistant" records count: the file
// also holds request blobs, snapshots and bookkeeping that repeat the same content.
//
// Item: { type: "user" | "assistant" | "thinking" | "tool" | "system", text?, tool?, summary?, result?, error?, file?, at, id }
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { systemNote } from "./claude-data.mjs";
import { stripSpoken } from "./attention.mjs";

const TEXT_MAX = 20_000, RESULT_MAX = 400, CHUNK = 8 * 1024 * 1024;
const clip = (s, n) => { const t = String(s ?? ""); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const oneLine = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const WRAPPER = /^\s*<(command|local-command|system-reminder|bash-|task-notification|user-prompt-submit-hook)/;

/** What a tool step was about, in a few words (the command, the file, the pattern...). */
export function toolSummary(name, input) {
  const i = input && typeof input === "object" ? input : {};
  const short = (p) => String(p).split("/").slice(-3).join("/");
  if (i.description && (name === "Bash" || name === "Agent" || name === "Task")) return clip(oneLine(i.description), 160);
  if (typeof i.command === "string") return clip(oneLine(i.command), 160);
  if (typeof i.file_path === "string") return short(i.file_path);
  if (typeof i.notebook_path === "string") return short(i.notebook_path);
  if (typeof i.pattern === "string") return clip(`${i.pattern}${i.path ? ` in ${short(i.path)}` : ""}`, 160);
  if (typeof i.url === "string") return clip(i.url, 160);
  if (typeof i.query === "string") return clip(oneLine(i.query), 160);
  if (Array.isArray(i.todos)) return `${i.todos.length} to-dos`;
  if (typeof i.prompt === "string") return clip(oneLine(i.prompt), 160);
  if (typeof i.skill === "string") return i.skill;
  return "";
}
const resultText = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b?.type === "text").map((b) => b.text).join("\n") : "");

/**
 * Turn transcript records into items. `state` carries what spans calls (tool steps waiting for their result,
 * the ids already seen) so a file can be parsed in pieces.
 */
export function parseRecords(records, state = newState()) {
  const out = [];
  for (const o of records) {
    if (!o || (o.type !== "user" && o.type !== "assistant") || o.isSidechain) continue;
    if (o.uuid) { if (state.seen.has(o.uuid)) continue; state.seen.add(o.uuid); }
    const at = Date.parse(o.timestamp) || 0, c = o.message?.content;
    if (o.type === "user") {
      if (Array.isArray(c) && c.some((b) => b?.type === "tool_result")) {
        for (const b of c) {
          if (b?.type !== "tool_result") continue;
          const step = state.open.get(b.tool_use_id);
          if (!step) continue;
          state.open.delete(b.tool_use_id);
          step.result = clip(oneLine(resultText(b.content)), RESULT_MAX);
          if (b.is_error) step.error = true;
        }
        continue;
      }
      if (o.isMeta) continue;
      const text = typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b?.type === "text").map((b) => b.text).join("\n") : "";
      const note = systemNote(text);
      if (note) { out.push({ type: "system", text: clip(note, TEXT_MAX), at, id: o.uuid }); continue; }
      if (!text.trim() || WRAPPER.test(text)) continue;
      out.push({ type: "user", text: clip(text, TEXT_MAX), at, id: o.uuid });
      continue;
    }
    if (!Array.isArray(c)) continue;
    c.forEach((b, k) => {
      const id = `${o.uuid || o.message?.id}:${k}`;
      if (b?.type === "thinking" && String(b.thinking || "").trim()) out.push({ type: "thinking", text: clip(b.thinking, TEXT_MAX), at, id });
      else if (b?.type === "text" && String(b.text || "").trim()) out.push({ type: "assistant", text: clip(stripSpoken(b.text), TEXT_MAX), at, id });
      else if (b?.type === "tool_use") {
        const step = { type: "tool", tool: String(b.name || "tool"), summary: toolSummary(b.name, b.input), at, id: b.id || id };
        const file = b.input?.file_path || b.input?.notebook_path;
        if (typeof file === "string") step.file = file;
        if (b.name === "Bash" && typeof b.input?.command === "string") step.command = clip(b.input.command, 2000);
        if (b.name === "TodoWrite" && Array.isArray(b.input?.todos)) step.todos = b.input.todos.slice(0, 50).map((t) => ({ text: clip(oneLine(t.content || t.activeForm || ""), 200), status: String(t.status || "pending") }));
        if (b.id) state.open.set(b.id, step);
        out.push(step);
      }
    });
  }
  // (a step whose result never comes stays without one; the map is pruned so it can't grow without bound)
  if (state.open.size > 500) for (const k of [...state.open.keys()].slice(0, state.open.size - 500)) state.open.delete(k);
  return out;
}
export const newState = () => ({ open: new Map(), seen: new Set() });

/** One page: the latest `limit` items before `before` (ms; 0: the newest). */
export function pageOf(items, { limit = 200, before = 0 } = {}) {
  const n = Math.max(1, Math.min(1000, Number(limit) || 200));
  const upto = before > 0 ? items.filter((i) => (i.at || 0) < before) : items;
  return upto.slice(-n);
}

// ---------- reading a file, incrementally ----------
const cache = new Map(); // file -> { offset, partial, items, state, size }
const MAX_FILES = 40;
/** Every item in a transcript file so far; `added` holds what this read found new. */
export function readTranscript(file) {
  let st; try { st = statSync(file); } catch { return null; }
  let c = cache.get(file);
  if (!c || st.size < c.offset) c = { offset: 0, partial: "", items: [], state: newState() };
  cache.delete(file); cache.set(file, c); // (most recently used last)
  if (cache.size > MAX_FILES) cache.delete(cache.keys().next().value);
  const added = [];
  if (st.size > c.offset) {
    const fd = openSync(file, "r");
    try {
      while (c.offset < st.size) {
        const n = Math.min(CHUNK, st.size - c.offset), buf = Buffer.alloc(n);
        const got = readSync(fd, buf, 0, n, c.offset);
        if (!got) break;
        c.offset += got;
        const lines = (c.partial + buf.subarray(0, got).toString("utf8")).split("\n");
        c.partial = lines.pop() || "";
        const recs = [];
        for (const l of lines) {
          // (cheap filter first: most bytes are request blobs and tool output)
          if (!l.startsWith('{') || !(l.includes('"type":"user"') || l.includes('"type":"assistant"'))) continue;
          try { recs.push(JSON.parse(l)); } catch {}
        }
        added.push(...parseRecords(recs, c.state));
      }
    } finally { closeSync(fd); }
    c.items.push(...added);
  }
  return { items: c.items, added };
}
