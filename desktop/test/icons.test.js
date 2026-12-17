"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const { crc32, ico, iconPng, render } = require("../lib/icons.js");

test("crc32 matches the standard check value", () => {
  assert.equal(crc32(Buffer.from("123456789")), 0xcbf43926);
});

test("the icon is a valid PNG with see-through corners and an opaque middle", () => {
  const p = iconPng(32);
  assert.deepEqual([...p.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(p.readUInt32BE(16), 32);
  const px = render(32);
  assert.equal(px[3], 0, "top-left corner is transparent");
  assert.equal(px[(16 * 32 + 16) * 4 + 3], 255, "the middle is opaque");
  // the IDAT inflates to height * (1 + width * 4)
  const at = p.indexOf("IDAT"), len = p.readUInt32BE(at - 4);
  assert.equal(zlib.inflateSync(p.subarray(at + 4, at + 4 + len)).length, 32 * (1 + 32 * 4));
});

test("the badge changes the pixels and a count draws a digit", () => {
  assert.notDeepEqual(render(32, { badge: "needs" }), render(32));
  assert.notDeepEqual(render(32, { badge: "needs", count: 3 }), render(32, { badge: "needs" }));
});

test("the .ico lists every size with the right offsets", () => {
  const a = iconPng(16), b = iconPng(256), f = ico([{ size: 16, data: a }, { size: 256, data: b }]);
  assert.equal(f.readUInt16LE(2), 1);
  assert.equal(f.readUInt16LE(4), 2);
  assert.equal(f[6], 16);
  assert.equal(f[6 + 16], 0, "256 is written as 0");
  assert.equal(f.readUInt32LE(6 + 12), 6 + 32);
  assert.equal(f.readUInt32LE(6 + 16 + 12), 6 + 32 + a.length);
  assert.equal(f.length, 6 + 32 + a.length + b.length);
});

test("every logo option draws, differs from the others, and has a matching SVG", () => {
  const LOGO = require("../lib/logo.js");
  const names = Object.keys(LOGO.LOGOS);
  assert.ok(names.length === 4 && names.includes(LOGO.DEFAULT));
  const px = names.map((logo) => render(32, { logo }));
  assert.notDeepEqual(px[0], px[1]);
  assert.notDeepEqual(px[1], px[2]);
  for (const n of names) {
    const svg = LOGO.svg(n);
    assert.match(svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 100 100"/);
    assert.match(svg, /<rect width="100" height="100" rx="22"/);
    assert.ok(!LOGO.svg(n, { tile: false }).includes("<rect"));
    assert.match(svg, /data-c="accent"/);
  }
  // an unknown name falls back to the default
  assert.equal(LOGO.svg("nope"), LOGO.svg(LOGO.DEFAULT));
});
