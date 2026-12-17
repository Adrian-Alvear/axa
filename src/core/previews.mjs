// A session's previews (GET /api/terms/:id/previews): the web servers its own processes listen on, so the
// desktop app can show the page it's building. Found from /proc (Linux, WSL): the session's process tree
// (from its tmux pane), each process's listening TCP sockets, on loopback or all interfaces. Never another
// session's servers, never AXA's own port. Elsewhere (macOS) the list is empty.
import { readFileSync, readdirSync, readlinkSync, statSync } from "node:fs";
import { basename } from "node:path";

/** Listening sockets in a /proc/net/tcp{,6} table: [{ port, inode, loopback }]. */
export function parseNetTcp(text, v6 = false) {
  const out = [];
  for (const line of String(text || "").split("\n").slice(1)) {
    const f = line.trim().split(/\s+/);
    if (f.length < 10 || f[3] !== "0A") continue; // 0A: LISTEN
    const [addr, portHex] = f[1].split(":");
    const port = parseInt(portHex, 16), inode = Number(f[9]);
    if (!port || !inode) continue;
    // (the kernel prints addresses as host-order words: 127.0.0.1 is 0100007F)
    const loopback = v6 ? addr === "00000000000000000000000001000000" || /^0000000000000000FFFF00000100007F$/i.test(addr) : /7F$/i.test(addr);
    const any = /^0+$/.test(addr);
    if (loopback || any) out.push({ port, inode, loopback });
  }
  return out;
}

/** The pids under root (root included), from a parent map pid -> ppid. */
export function descendants(parents, root) {
  const kids = new Map();
  for (const [pid, ppid] of parents) { if (!kids.has(ppid)) kids.set(ppid, []); kids.get(ppid).push(pid); }
  const out = new Set([root]), todo = [root];
  while (todo.length) for (const k of kids.get(todo.pop()) || []) if (!out.has(k)) { out.add(k); todo.push(k); }
  return out;
}

/** A readable name for a server from its command line. */
export function titleOf(argv) {
  const a = (argv || []).filter(Boolean), line = a.join(" ");
  const tool = [["next", "Next.js dev server"], ["vite", "Vite dev server"], ["astro", "Astro dev server"], ["webpack", "webpack dev server"], ["http.server", "Python http.server"], ["http-server", "http-server"], ["serve", "serve"], ["storybook", "Storybook"], ["remix", "Remix dev server"], ["nuxt", "Nuxt dev server"]]
    .find(([k]) => new RegExp(`(^|[\\s/])${k.replace(".", "\\.")}(\\s|$|\\.(m?js|cjs)\\b)`).test(line));
  if (tool) return tool[1];
  const exe = basename(a[0] || "server"), script = a.slice(1).find((x) => !x.startsWith("-"));
  return script ? `${exe} ${basename(script)}` : exe;
}

const readParents = () => {
  const m = new Map();
  for (const d of readdirSync("/proc")) {
    if (!/^\d+$/.test(d)) continue;
    try { const s = readFileSync(`/proc/${d}/stat`, "utf8"); m.set(Number(d), Number(s.slice(s.lastIndexOf(")") + 2).split(" ")[1])); } catch {}
  }
  return m;
};
const socketInodes = (pid) => {
  const out = new Set();
  try { for (const fd of readdirSync(`/proc/${pid}/fd`)) { try { const l = readlinkSync(`/proc/${pid}/fd/${fd}`); const m = /^socket:\[(\d+)\]$/.exec(l); if (m) out.add(Number(m[1])); } catch {} } } catch {}
  return out;
};
const argvOf = (pid) => { try { return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean); } catch { return []; } };
const startedAt = (pid) => { try { return statSync(`/proc/${pid}`).mtimeMs; } catch { return 0; } };

// Does this process carry the session's tag (AXA_TERMINAL_ID=<id>, which every process a session starts
// inherits)? Only that exact entry is compared: no other variable is kept or returned.
export function hasTag(environ, tag) {
  if (!tag) return false;
  const want = `AXA_TERMINAL_ID=${tag}`;
  return String(environ || "").split("\0").includes(want);
}
const tagOf = (pid, tag) => { try { return hasTag(readFileSync(`/proc/${pid}/environ`, "utf8"), tag); } catch { return false; } };

/**
 * Previews of a session: [{ url, title, port, pid, since }], by port. A server counts when its process is in the
 * tree under rootPid (the session's pane) or carries the session's tag: Claude Code runs background commands
 * detached, so a dev server it starts with `&` ends up re-parented outside the pane's tree.
 * exclude: ports never to report (AXA's own).
 */
export function listPreviews(rootPid, { exclude = [], tag = null } = {}) {
  if ((!rootPid && !tag) || process.platform !== "linux") return [];
  let listening = [];
  try { listening.push(...parseNetTcp(readFileSync("/proc/net/tcp", "utf8"))); } catch {}
  try { listening.push(...parseNetTcp(readFileSync("/proc/net/tcp6", "utf8"), true)); } catch {}
  listening = listening.filter((l) => !exclude.includes(l.port));
  if (!listening.length) return [];
  const byInode = new Map(listening.map((l) => [l.inode, l]));
  const parents = readParents(), tree = rootPid ? descendants(parents, rootPid) : new Set();
  const out = new Map();
  for (const pid of parents.keys()) {
    const inodes = socketInodes(pid);
    const hits = [...inodes].map((i) => byInode.get(i)).filter((l) => l && !out.has(l.port));
    if (!hits.length || !(tree.has(pid) || tagOf(pid, tag))) continue;
    for (const l of hits) out.set(l.port, { url: `http://localhost:${l.port}/`, title: titleOf(argvOf(pid)), port: l.port, pid, since: startedAt(pid) });
  }
  return [...out.values()].sort((a, b) => a.port - b.port);
}
