// A session's previews (previews.mjs): listening sockets, its own process tree only, readable titles, and a
// real server started under this test process.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { descendants, hasTag, listPreviews, parseNetTcp, titleOf } from "../src/core/previews.mjs";

const TCP = `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:0CF8 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 111 1 0
   1: 00000000:0D05 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 222 1 0
   2: 0A00020F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 333 1 0
   3: 0100007F:0CF8 0100007F:D431 01 00000000:00000000 00:00000000 00000000  1000        0 444 1 0`;
const TCP6 = `  sl  local_address                         remote_address                        st
   0: 00000000000000000000000001000000:0BB8 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000 0 555 1 0`;

test("parseNetTcp keeps listening sockets on loopback or all interfaces", () => {
  assert.deepEqual(parseNetTcp(TCP), [{ port: 3320, inode: 111, loopback: true }, { port: 3333, inode: 222, loopback: false }]);
  assert.deepEqual(parseNetTcp(TCP6, true), [{ port: 3000, inode: 555, loopback: true }]);
});

test("descendants follows the tree from the session's pane only", () => {
  const parents = new Map([[10, 1], [11, 10], [12, 11], [20, 1], [21, 20]]);
  assert.deepEqual([...descendants(parents, 10)].sort(), [10, 11, 12]);
});

test("titleOf names common dev servers", () => {
  assert.equal(titleOf(["node", "/p/node_modules/.bin/next", "dev", "-p", "3320"]), "Next.js dev server");
  assert.equal(titleOf(["python3", "-m", "http.server", "8000"]), "Python http.server");
  assert.equal(titleOf(["node", "/p/node_modules/vite/bin/vite.js"]), "Vite dev server");
  assert.equal(titleOf(["node", "server.mjs"]), "node server.mjs");
});

test("listPreviews finds a server this process listens on, and never an excluded port", { skip: process.platform !== "linux" }, async () => {
  const srv = createServer((q, r) => r.end("ok"));
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  const port = srv.address().port;
  try {
    const found = listPreviews(process.pid);
    assert.ok(found.some((p) => p.port === port && p.url === `http://localhost:${port}/` && p.pid === process.pid), JSON.stringify(found));
    assert.equal(listPreviews(process.pid, { exclude: [port] }).some((p) => p.port === port), false);
    assert.deepEqual(listPreviews(null), []);
  } finally { srv.close(); }
});

test("hasTag matches only the exact session tag", () => {
  const env = "PATH=/usr/bin\0AXA_TERMINAL_ID=95c504e6\0HOME=/h\0";
  assert.equal(hasTag(env, "95c504e6"), true);
  assert.equal(hasTag(env, "95c504e"), false);
  assert.equal(hasTag("AXA_TERMINAL_ID=95c504e6x\0", "95c504e6"), false);
  assert.equal(hasTag(env, null), false);
});
