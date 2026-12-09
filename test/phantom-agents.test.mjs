// Phantom agents: the hooks started AXA's agents but never ended them (background agents end as a note to the
// session; a revived one starts twice), so the map showed a dozen "running · 0 steps". A running agent is checked
// against what Claude Code records for it (finished, its real steps), and one not heard of for STALE_MS is over.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const base = realpathSync(mkdtempSync(join(tmpdir(), "axa-phantom-")));
process.env.HOME = join(base, "home"); process.env.AXA_HOME = join(base, "axahome"); process.env.AXA_PORT = "4854";
mkdirSync(process.env.AXA_HOME, { recursive: true });
const CHAT = "8bea01ba-fcd2-4bbd-973a-6447d445c6e1", proj = join(process.env.HOME, ".claude", "projects", "-home-x");
const sub = join(proj, CHAT, "subagents");
mkdirSync(sub, { recursive: true }); writeFileSync(join(proj, `${CHAT}.jsonl`), "{}\n");
const { STALE_MS, setAgentFacts, statusOf, trackEvent } = await import("../src/core/events.mjs");
const { agentFacts } = await import("../src/core/claude-data.mjs");
const { missionRows } = await import("../src/tui/mission.mjs");

const call = (name) => JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "next" }, { type: "tool_use", id: "t", name, input: {} }] } });
const result = JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", content: 'it said "type":"tool_use" and "type":"assistant"' }] } });
const agent = (id, finished, lines) => { writeFileSync(join(sub, `agent-${id}.jsonl`), lines.join("\n") + "\n"); writeFileSync(join(sub, `agent-${id}.meta.json`), JSON.stringify({ agentType: "general-purpose", finished })); };
const ev = (event, o = {}) => trackEvent({ terminal: "cmd", role: "commander", session: CHAT, event, ...o });

test("started, never stopped: finished ones are done with their real steps; a revived one is one agent; old ones end", () => {
  const t0 = Date.now() - 60_000;
  ev("SessionStart", { ts: t0 - 1000 });
  for (const [i, id] of ["a1", "a2", "a3"].entries()) {
    ev("PreToolUse", { tool: "Agent", subagent_type: "general-purpose", summary: `Audit ${id}`, ts: t0 + i });
    ev("SubagentStart", { agent_id: id, agent_type: "general-purpose", ts: t0 + i });
  }
  ev("SubagentStart", { agent_id: "a1", agent_type: "general-purpose", ts: t0 + 30_000 }); // a1 revived to finish
  ev("SubagentStart", { agent_id: "old", agent_type: "general-purpose", ts: Date.now() - STALE_MS - 5000 }); // nothing on disk
  // the phantom state, before the check: every one "running", no steps
  const hooksOnly = statusOf("cmd").helpers;
  assert.deepEqual(hooksOnly.map((h) => [h.id, h.status, h.calls]), [["a1", "running", 0], ["a2", "running", 0], ["a3", "running", 0], ["old", "done", 0]], "a revived agent is one agent, not two; one not heard of for STALE_MS is over");
  assert.equal(hooksOnly.find((h) => h.id === "old").stale, true);
  // what Claude Code records: a1 and a3 finished, a2 still at work
  agent("a1", true, [call("Read"), result, call("Grep"), call("Bash")]);
  agent("a2", false, [call("WebSearch")]);
  agent("a3", true, [call("Read")]);
  setAgentFacts(agentFacts);
  const hs = statusOf("cmd").helpers;
  assert.deepEqual(hs.map((h) => [h.id, h.status, h.calls]), [["a1", "done", 3], ["a2", "running", 1], ["a3", "done", 1], ["old", "done", 0]], "real steps: the agent's own calls, never a tool's output");
  assert.ok(hs.every((h) => !("checked" in h)));
  // more steps written later are counted (only the new part is read)
  agent("a2", false, [call("WebSearch"), call("WebFetch")]);
  assert.equal(statusOf("cmd").helpers.find((h) => h.id === "a2").calls, 1, "not re-read within a few seconds");
});

test("the map: no AXA card for agents that are over; one for the agent still at work", () => {
  const T = Date.now();
  const cmd = { id: "cmd", name: "axa", mode: "axa", alive: true, status: "ready", created: T - 3600_000, helpers: statusOf("cmd").helpers };
  const plain = (s) => s.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "");
  const rows = (c) => missionRows({ sessions: [c, { id: "w", name: "web", mode: "claude", alive: true, status: "ready", created: T - 3600_000 }], motion: "off", question: () => "", mapHits: [] }, 140, 14, T).map(plain).join("\n");
  assert.match(rows(cmd), /AXA/);
  assert.equal((rows(cmd).match(/general-purpose/g) || []).length, 1, "only the running one is drawn");
  const over = { ...cmd, helpers: cmd.helpers.map((h) => ({ ...h, status: "done" })) };
  assert.doesNotMatch(rows(over), /general-purpose/, "all over: nothing left running on the map");
});
