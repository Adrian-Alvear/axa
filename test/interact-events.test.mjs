// The daemon's signals for the map's interactions (docs/tasks/map-interact.md): an agent's sub-agent knows its
// parent, a failed Agent call marks its agent failed, and the verify / review gates are tracked per session.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const base = realpathSync(mkdtempSync(join(tmpdir(), "axa-interact-test-")));
process.env.HOME = join(base, "home");
process.env.AXA_HOME = join(base, "axahome");
process.env.AXA_PORT = "4853";
mkdirSync(process.env.HOME, { recursive: true });
mkdirSync(process.env.AXA_HOME, { recursive: true });
const { trackEvent, statusOf } = await import("../src/core/events.mjs");

test("a sub-agent knows its parent; a failed Agent call marks its agent failed", () => {
  const t = "ix1";
  trackEvent({ terminal: t, event: "UserPromptSubmit", prompt: "review it" });
  trackEvent({ terminal: t, event: "PreToolUse", tool: "Agent", subagent_type: "security", summary: "security review", tool_use_id: "u1" });
  trackEvent({ terminal: t, event: "SubagentStart", agent_id: "a1", agent_type: "security" });
  trackEvent({ terminal: t, event: "PreToolUse", tool: "Agent", subagent_type: "Explore", summary: "find the auth code", tool_use_id: "u2", agent_id: "a1" });
  trackEvent({ terminal: t, event: "SubagentStart", agent_id: "a2", agent_type: "Explore" });
  const hs = statusOf(t).helpers;
  assert.equal(hs.find((h) => h.id === "a1").parent, undefined);
  assert.equal(hs.find((h) => h.id === "a2").parent, "a1", "spawned by a1");
  assert.equal(hs.find((h) => h.id === "a1").calls, 1, "the spawn is one of a1's steps too");
  trackEvent({ terminal: t, event: "SubagentStop", agent_id: "a2", message: "found it" });
  trackEvent({ terminal: t, event: "PostToolUseFailure", tool: "Agent", tool_use_id: "u1", error: "API Error: 500" });
  const after = statusOf(t).helpers;
  assert.equal(after.find((h) => h.id === "a1").status, "failed");
  assert.equal(after.find((h) => h.id === "a1").report, "API Error: 500");
  assert.equal(after.find((h) => h.id === "a2").status, "done");
  trackEvent({ terminal: t, event: "SubagentStop", agent_id: "a1", message: "partial" });
  assert.equal(statusOf(t).helpers.find((h) => h.id === "a1").status, "failed", "its stop doesn't turn it back to done");
});

test("gates: the verify gate runs until the next Stop; the review gate until its verdict", () => {
  const t = "ix2";
  trackEvent({ terminal: t, event: "UserPromptSubmit", prompt: "go" });
  trackEvent({ terminal: t, event: "Stop", message: "done", ts: 1000 });
  trackEvent({ terminal: t, event: "VerifyGate", ts: 1500 });
  assert.deepEqual(statusOf(t).gate, { kind: "verify", at: 1500 });
  trackEvent({ terminal: t, event: "Stop", message: "checked", ts: 30_000 });
  assert.deepEqual(statusOf(t).gate, { kind: "verify", at: 1500, result: "pass", end: 30_000 });
  trackEvent({ terminal: t, event: "ReviewStart", role: "console", ts: 31_000 });
  assert.deepEqual(statusOf(t).gate, { kind: "review", at: 31_000 });
  trackEvent({ terminal: t, event: "Review", role: "console", verdict: "block", ts: 60_000 });
  assert.deepEqual(statusOf(t).gate, { kind: "review", at: 31_000, result: "back", end: 60_000 });
  trackEvent({ terminal: t, event: "ReviewStart", role: "console", ts: 70_000 });
  trackEvent({ terminal: t, event: "Review", role: "console", verdict: "warn", ts: 80_000 });
  assert.equal(statusOf(t).gate.result, "pass", "approve and warn pass");
  trackEvent({ terminal: t, event: "ReviewStart", role: "console", ts: 90_000 });
  trackEvent({ terminal: t, event: "UserPromptSubmit", prompt: "something else", ts: 95_000 });
  assert.equal(statusOf(t).gate, undefined, "a new instruction ends a gate still open");
  trackEvent({ terminal: t, event: "Stop", message: "ok", ts: 99_000 });
  trackEvent({ terminal: t, event: "ReviewStart", role: "console", ts: 100_000 }); trackEvent({ terminal: t, event: "Review", role: "console", verdict: "approve", ts: 101_000 });
  trackEvent({ terminal: t, event: "UserPromptSubmit", prompt: "next", ts: 102_000 });
  assert.equal(statusOf(t).gate.result, "pass", "a finished one stays (the hub flashes it once)");
});
