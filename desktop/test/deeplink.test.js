"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { linkInArgs, openSessionScript, parseLink } = require("../lib/deeplink.js");

test("axa://session/<id> gives the id; other axa:// links are refused", () => {
  assert.equal(parseLink("axa://session/t3"), "t3");
  assert.equal(parseLink("axa://session/abc-DEF_9/"), "abc-DEF_9");
  assert.equal(parseLink("axa://"), "");
  assert.equal(parseLink("axa://session/"), null);
  assert.equal(parseLink("axa://session/a/b"), null);
  assert.equal(parseLink("axa://session/x%22);alert(1)//"), null);
  assert.equal(parseLink("axa://evil/t3"), null);
  assert.equal(parseLink("https://session/t3"), null);
  assert.equal(parseLink("not a url"), null);
});

test("the link is found among Windows' command-line arguments", () => {
  assert.equal(linkInArgs(["C:\\AXA.exe", "--profile=x", "axa://session/t1"]), "axa://session/t1");
  assert.equal(linkInArgs(["C:\\AXA.exe"]), null);
});

test("the page script takes the id as JSON and refuses anything else", () => {
  assert.match(openSessionScript("t3"), /\)\("t3"\)$/);
  assert.throws(() => openSessionScript('t3"); alert(1); ("'));
});
