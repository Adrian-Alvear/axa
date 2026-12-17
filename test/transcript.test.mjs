// A session's conversation as typed items (transcript.mjs), its paging, incremental reads, and the overview
// built from it (overview.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pageOf, parseRecords, readTranscript, toolSummary } from "../src/core/transcript.mjs";
import { overviewOf } from "../src/core/overview.mjs";

const T = (min) => new Date(Date.UTC(2026, 11, 17, 10, min)).toISOString();
const recs = [
  { type: "user", uuid: "u1", timestamp: T(0), message: { role: "user", content: "/goal make the room bigger" } },
  { type: "user", uuid: "m1", isMeta: true, timestamp: T(0), message: { content: "<system-reminder>x</system-reminder>" } },
  { type: "assistant", uuid: "a1", timestamp: T(1), message: { id: "msg1", content: [{ type: "thinking", thinking: "Look at the layout first." }] } },
  { type: "assistant", uuid: "a2", timestamp: T(1), message: { id: "msg1", content: [{ type: "tool_use", id: "tu1", name: "Bash", input: { command: "npm test", description: "Run the tests" } }] } },
  { type: "api-request-blob", message: { content: [{ type: "text", text: "a duplicate that must not show" }] } },
  { type: "user", uuid: "r1", timestamp: T(2), message: { content: [{ type: "tool_result", tool_use_id: "tu1", content: "12 passed. All good.", is_error: false }] } },
  { type: "assistant", uuid: "a3", timestamp: T(3), message: { id: "msg2", content: [{ type: "tool_use", id: "tu2", name: "TodoWrite", input: { todos: [{ content: "Measure", status: "completed" }, { content: "Resize", status: "in_progress" }] } }] } },
  { type: "assistant", uuid: "a4", timestamp: T(4), message: { id: "msg3", content: [{ type: "tool_use", id: "tu3", name: "Bash", input: { command: "npm run lint" } }] } },
  { type: "user", uuid: "r3", timestamp: T(4), message: { content: [{ type: "tool_result", tool_use_id: "tu3", content: [{ type: "text", text: "2 errors" }], is_error: true }] } },
  { type: "assistant", uuid: "a5", timestamp: T(5), message: { id: "msg4", content: [{ type: "text", text: "Done: the room is 20% bigger.\n\n🔊 Room is bigger." }] } },
  { type: "assistant", uuid: "s1", isSidechain: true, timestamp: T(5), message: { content: [{ type: "text", text: "a helper's own words" }] } },
  { type: "user", uuid: "u2", timestamp: T(6), message: { content: "[AXA supervisor: review] the reviewer sent it back. Handle this under the goal." } },
];

test("parseRecords: user, thinking, tool steps with results, replies and system notes; no blobs or helpers", () => {
  const items = parseRecords(recs);
  assert.deepEqual(items.map((i) => i.type), ["user", "thinking", "tool", "tool", "tool", "assistant", "system"]);
  const bash = items[2];
  assert.deepEqual([bash.tool, bash.summary, bash.command, bash.result, bash.error], ["Bash", "Run the tests", "npm test", "12 passed. All good.", undefined]);
  assert.equal(items[4].error, true);
  assert.equal(items[5].text.includes("🔊"), false, "the spoken line is for the voice");
  assert.equal(items[6].text, "the reviewer sent it back");
  assert.equal(parseRecords([...recs, recs[0]]).length, items.length, "a record seen twice counts once");
});

test("pageOf pages back by time", () => {
  const items = Array.from({ length: 10 }, (_, k) => ({ type: "user", text: String(k), at: k * 1000 }));
  assert.deepEqual(pageOf(items, { limit: 3 }).map((i) => i.text), ["7", "8", "9"]);
  assert.deepEqual(pageOf(items, { limit: 3, before: 5000 }).map((i) => i.text), ["2", "3", "4"]);
  assert.equal(pageOf(items, { limit: 99999 }).length, 10);
});

test("readTranscript reads only what was added, across a line cut in half", () => {
  const f = join(mkdtempSync(join(tmpdir(), "axa-tr-")), "chat.jsonl");
  const lines = recs.map((r) => JSON.stringify(r));
  writeFileSync(f, lines.slice(0, 4).join("\n") + "\n" + lines[4].slice(0, 10));
  const a = readTranscript(f);
  assert.equal(a.added.length, 3);
  appendFileSync(f, lines[4].slice(10) + "\n" + lines.slice(5).join("\n") + "\n");
  const b = readTranscript(f);
  assert.deepEqual(b.added.map((i) => i.type), ["tool", "tool", "assistant", "system"]);
  assert.equal(b.items.length, 7);
  assert.equal(b.items[2].result, "12 passed. All good.", "a result that arrives later lands on its step");
  assert.equal(readTranscript(f).added.length, 0);
  assert.equal(readTranscript(join(tmpdir(), "no-such-chat.jsonl")), null);
});

test("overviewOf: goal, plan and checks", () => {
  const o = overviewOf(parseRecords(recs));
  assert.equal(o.goal, "make the room bigger");
  assert.deepEqual(o.steps, [{ text: "Measure", state: "done" }, { text: "Resize", state: "doing" }]);
  assert.deepEqual(o.checks.map((c) => [c.name, c.state]), [["Tests", "pass"], ["Lint", "fail"]]);
  assert.equal(toolSummary("Read", { file_path: "/a/b/c/d/e.ts" }), "c/d/e.ts");
});
