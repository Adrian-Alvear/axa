"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { countSessions, diffAlerts, tooltip, trayState } = require("../lib/status.js");

const S = (/** @type {string} */ id, /** @type {string} */ status, extra = {}) => ({ id, name: id, status, alive: true, ...extra });

test("counts group the hub's statuses and leave exited sessions out", () => {
  const c = countSessions([S("a", "waiting"), S("b", "needs_trust"), S("c", "working"), S("d", "starting"), S("e", "ready"), S("f", "done"), S("g", "failed"), S("h", "exited"), S("i", "working", { alive: false })]);
  assert.deepEqual(c, { needs: 2, working: 2, idle: 2, failed: 1, total: 7 });
});

test("tooltip and tray state say the most urgent thing", () => {
  const c = countSessions([S("a", "waiting"), S("b", "working"), S("c", "working")]);
  assert.equal(tooltip(c), "AXA: 1 needs you · 2 working");
  assert.equal(trayState(c), "needs");
  assert.equal(trayState(countSessions([S("a", "working")])), "working");
  assert.equal(trayState(countSessions([S("a", "ready")])), "idle");
  assert.equal(tooltip(null, "offline"), "AXA: the AXA daemon isn't running");
  assert.equal(trayState(c, "locked"), "offline");
  assert.equal(tooltip(countSessions([])), "AXA: no sessions");
});

test("the first poll is a baseline: no alerts for what was already waiting", () => {
  const { alerts, next } = diffAlerts(null, [S("a", "waiting")]);
  assert.equal(alerts.length, 0);
  assert.equal(next.get("a"), "waiting");
});

test("a session that starts waiting raises one 'needs you' alert, not again while it waits", () => {
  let r = diffAlerts(null, [S("a", "working", { name: "api" })]);
  r = diffAlerts(r.next, [S("a", "waiting", { name: "api", doing: "needs approval · Bash npm publish" })]);
  assert.deepEqual(r.alerts, [{ kind: "needs", id: "a", title: "api needs you", body: "needs approval · Bash npm publish" }]);
  r = diffAlerts(r.next, [S("a", "waiting", { name: "api" })]);
  assert.equal(r.alerts.length, 0);
  r = diffAlerts(r.next, [S("a", "needs_trust", { name: "api" })]);
  assert.equal(r.alerts.length, 0, "waiting -> needs_trust is still the same 'needs you'");
});

test("finished and failed alerts; a new session showing up ready isn't 'finished'", () => {
  let r = diffAlerts(null, [S("a", "working"), S("b", "working")]);
  r = diffAlerts(r.next, [S("a", "ready", { last_report: "Tests pass" }), S("b", "failed", { error: "API error" }), S("c", "ready")]);
  assert.deepEqual(r.alerts.map((a) => [a.kind, a.id, a.body]), [["finished", "a", "Tests pass"], ["failed", "b", "API error"]]);
});
