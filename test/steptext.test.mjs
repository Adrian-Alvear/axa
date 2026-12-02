// A step whose tool input is JSON reads as words in a lane: never raw JSON, never an id.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jsonFields, readableStep, stepText } from "../src/core/steptext.mjs";
import { missionRows } from "../src/tui/mission.mjs";

const plain = (s) => s.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "");
const names = { "s0-r275": "reviewer" }, nameOf = (id) => names[id] || "";

test("SendMessage: → the target's short name (or \"agent\"): its message", () => {
  assert.equal(stepText("SendMessage", '{"to":"s0-r275","message":"check the login form too"}', nameOf), "→ reviewer: check the login form too");
  assert.equal(stepText("SendMessage", '{"to":"a7f3c21b9","message":"done?"}', nameOf), "→ agent: done?", "an unknown id: agent");
  assert.equal(stepText("SendMessage", '{"recipient":"designer","content":"the  colours\\nplease"}'), "→ designer: the colours please", "a teammate's name stays");
  assert.equal(stepText("SendMessage", '{"to":"s0-r275","message":"a very long message that the log cut off mid-wo…'), "→ agent: a very long message that the log cut off mid-wo…", "cut short by the log: still words");
  assert.equal(stepText("mcp__x__send_message", '{"to":"bob"}'), "→ bob");
});

test("other tools with JSON input: the tool and its most telling text field, or just the tool", () => {
  assert.equal(stepText("TodoWrite", '{"description":"plan the release","id":"t-123"}'), "TodoWrite · plan the release");
  assert.equal(stepText("Thing", '{"task_id":"b8f2a91c3d","n":3}'), "Thing", "only ids and numbers: just the tool");
  assert.equal(stepText("Edit", "src/app.mjs"), null, "not JSON: left as it is");
  assert.deepEqual(jsonFields('{"a":"x","b":2}'), { a: "x", b: "2" });
  assert.equal(readableStep('SendMessage · {"to":"s0-r275","message":"hi"}', nameOf), "→ reviewer: hi");
  assert.equal(readableStep("Bash · npm test"), "Bash · npm test");
});

test("a lane shows the readable step, never JSON or an id (the api lane's design agent, from the demo)", () => {
  const T0 = 1_800_000_000_000;
  const helpers = [{ id: "s0-r275", type: "review:reviewer", status: "running" }, { id: "s0-r276", type: "review:design", status: "running", doing: 'SendMessage · {"to":"s0-r275","message":"check the login form too"}' }];
  const api = { id: "s0", name: "api", mode: "claude", alive: true, status: "working", created: T0 - 3600_000, doing: 'SendMessage · {"to":"s0-r999","message":"over to you"}', helpers };
  const rows = missionRows({ sessions: [api], selId: "s0", motion: "off", question: () => "", mapHits: [] }, 160, 10, T0).map(plain).join("\n");
  assert.match(rows, /design {2}→ reviewer: check the login form too/);
  assert.match(rows, /→ agent: over to you/);
  assert.doesNotMatch(rows, /[{}"]|s0-r\d/);
});

test("the daemon logs the step as words, the target named by its type", async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "axa-steptext-")));
  process.env.HOME = join(base, "home"); process.env.AXA_HOME = join(base, "axahome"); process.env.AXA_PORT = "4852";
  mkdirSync(process.env.HOME, { recursive: true }); mkdirSync(process.env.AXA_HOME, { recursive: true });
  const { trackEvent, statusOf } = await import("../src/core/events.mjs");
  const t = "st1";
  trackEvent({ terminal: t, event: "UserPromptSubmit", prompt: "review" });
  for (const [id, ty] of [["r1", "review:reviewer"], ["d1", "review:design"]]) {
    trackEvent({ terminal: t, event: "PreToolUse", tool: "Agent", subagent_type: ty, summary: ty });
    trackEvent({ terminal: t, event: "SubagentStart", agent_id: id, agent_type: ty });
  }
  trackEvent({ terminal: t, event: "PreToolUse", tool: "SendMessage", agent_id: "d1", summary: '{"to":"r1","message":"check the login form too"}' });
  assert.equal(statusOf(t).helpers.find((h) => h.id === "d1").doing, "→ reviewer: check the login form too");
});
