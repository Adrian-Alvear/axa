// A session's screenshots and artifacts (GET /api/terms/:id/images, /artifacts) and the one way to read
// their bytes (GET /api/terms/:id/file?path=).
//
// What counts:
// - files the session wrote (Write / Edit / NotebookEdit steps in its transcript);
// - files its words or commands name (a screenshot it saved with a script, a report it pointed you to);
// - files in its folder's usual output places (shots/, screenshots/, dist/, reports/, out/, artifacts/)
//   changed since the session started.
// Kept only if they are of a kind worth showing (images, markdown, html, pdf, installers and packages) and
// are regular files inside the session's own folder (its worktree, else its cwd), real path included:
// no "..", no symlink out, nothing in .git or node_modules. Reading a file is allowed only for a path the
// list returns, re-checked at read time.
import { closeSync, openSync, readdirSync, readSync, realpathSync, statSync } from "node:fs";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const MAX_BYTES = 64 * 1024 * 1024;
const KIND = {
  ".png": "image", ".jpg": "image", ".jpeg": "image", ".gif": "image", ".webp": "image", ".svg": "image",
  ".md": "markdown", ".markdown": "markdown", ".html": "html", ".htm": "html", ".pdf": "pdf",
  ".exe": "installer", ".msi": "installer", ".dmg": "installer", ".pkg": "installer", ".appimage": "installer", ".deb": "installer", ".rpm": "installer", ".apk": "installer",
  ".zip": "package", ".tgz": "package", ".gz": "package", ".vsix": "package", ".whl": "package",
};
export const MIME = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml",
  ".md": "text/markdown; charset=utf-8", ".markdown": "text/markdown; charset=utf-8", ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8",
  ".pdf": "application/pdf", ".txt": "text/plain; charset=utf-8", ".json": "application/json",
};
export const kindOf = (p) => KIND[extname(String(p)).toLowerCase()] || null;
const OUTPUT_DIRS = ["shots", "screenshots", "dist", "reports", "out", "artifacts", "docs/shots"];
const SKIP = /(^|[\\/])(\.git|node_modules|\.next|\.cache|win-unpacked|linux-unpacked|mac)([\\/]|$)/;

/** The folder a session's files must be in: its worktree, else its cwd. */
export const rootOf = (s) => (s && (s.worktree?.path || s.cwd)) || null;

/**
 * `p` (absolute, or relative to root) as a real path inside root, if it's a regular file there of at most
 * MAX_BYTES; else null. The one path-safety check, used for listing and again for every read.
 */
export function inside(root, p) {
  if (!root || typeof p !== "string" || !p || p.includes("\0") || p.length > 4096) return null;
  let realRoot, real, st;
  try { realRoot = realpathSync(root); real = realpathSync(isAbsolute(p) ? p : resolve(root, p)); st = statSync(real); } catch { return null; }
  const rel = relative(realRoot, real);
  if (!rel || rel.startsWith("..") || isAbsolute(rel) || SKIP.test(rel)) return null;
  if (!st.isFile() || st.size > MAX_BYTES) return null;
  return { path: real, rel: rel.split(sep).join("/"), bytes: st.size, at: st.mtimeMs };
}

// paths named in text: absolute, ~/, or relative with a folder (a bare "a.png" is too vague to trust)
const PATH_RE = /(?:^|[\s"'`(=:])((?:~\/|\/|\.{1,2}\/|[\w.-]+\/)[^\s"'`()<>|;,]*?\.(?:png|jpe?g|gif|webp|svg|md|html?|pdf|exe|msi|dmg|zip|tgz|appimage|deb|vsix))(?=$|[\s"'`)<>|;,:.])/gim;
export function pathsIn(text) {
  const out = new Set();
  for (const m of String(text || "").matchAll(PATH_RE)) out.add(m[1]);
  return [...out];
}

/** Before/after pairs by name: "home-before.png" + "home-after.png" -> pair "home". */
export function pairOf(name) {
  const m = /^(.*?)[-_. ]?(before|after|old|new)(?=$|[-_. ])/i.exec(basename(String(name), extname(String(name))));
  if (!m || !m[1]) return null;
  const side = m[2].toLowerCase();
  return { pair: m[1].toLowerCase(), side: side === "old" ? "before" : side === "new" ? "after" : side };
}

/** PNG width and height from its header (other formats: none). */
export function imageSize(path) {
  if (extname(path).toLowerCase() !== ".png") return null;
  let fd;
  try {
    fd = openSync(path, "r");
    const b = Buffer.alloc(24);
    if (readSync(fd, b, 0, 24, 0) < 24 || b.toString("ascii", 12, 16) !== "IHDR") return null;
    return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  } catch { return null; } finally { if (fd !== undefined) closeSync(fd); }
}

function scanOutputs(root, since, max = 300) {
  const found = [];
  const walk = (dir, depth) => {
    if (found.length >= max || depth > 3) return;
    let es = []; try { es = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      if (found.length >= max) return;
      const p = join(dir, e.name);
      if (e.isDirectory()) { if (!SKIP.test(`/${e.name}/`)) walk(p, depth + 1); }
      else if (e.isFile() && kindOf(e.name)) { try { if (statSync(p).mtimeMs >= since) found.push(p); } catch {} }
    }
  };
  for (const d of OUTPUT_DIRS) walk(join(root, d), 0);
  return found;
}

const home = () => process.env.HOME || "";
const expandTilde = (p) => (p.startsWith("~/") ? join(home(), p.slice(2)) : p);

/**
 * Everything a session produced: { images, artifacts }, newest first.
 * items: its transcript items (transcript.mjs); since: when it started (ms).
 */
export function sessionFiles(s, items = [], { since = 0 } = {}) {
  const root = rootOf(s);
  if (!root) return { images: [], artifacts: [] };
  const why = new Map(); // candidate path -> note
  const add = (p, note) => { if (p && kindOf(p) && !why.has(p)) why.set(p, note); };
  for (const it of items) {
    if (it.type === "tool" && it.file && /^(Write|Edit|MultiEdit|NotebookEdit)$/.test(it.tool)) add(it.file, it.tool === "Write" ? "written by the session" : "edited by the session");
    for (const t of [it.type === "assistant" ? it.text : "", it.command, it.type === "tool" && it.tool === "Bash" ? it.result : ""]) for (const p of pathsIn(t)) add(expandTilde(p), "named by the session");
  }
  for (const p of scanOutputs(root, since ? since - 5 * 60_000 : 0)) add(p, "in an output folder");
  const images = [], artifacts = [], seen = new Set();
  for (const [p, note] of why) {
    const f = inside(root, p);
    if (!f || seen.has(f.path)) continue;
    seen.add(f.path);
    const kind = kindOf(f.path), name = basename(f.path);
    artifacts.push({ name, path: f.path, rel: f.rel, kind, bytes: f.bytes, at: f.at, note });
    if (kind === "image") images.push({ name, path: f.path, rel: f.rel, at: f.at, ...(imageSize(f.path) || {}), ...(pairOf(name) || {}) });
  }
  // a "before" without its "after" (or the other way round) isn't a pair
  const sides = new Map();
  for (const i of images) if (i.pair) sides.set(i.pair, (sides.get(i.pair) || new Set()).add(i.side));
  for (const i of images) if (i.pair && sides.get(i.pair).size < 2) { delete i.pair; delete i.side; }
  const newest = (a, b) => b.at - a.at;
  return { images: images.sort(newest), artifacts: artifacts.sort(newest) };
}

/** May this path be read for this session? Its real path when it's one the list returns, else null. */
export function listedFile(s, items, p, opts) {
  const f = inside(rootOf(s), p);
  if (!f) return null;
  const { artifacts } = sessionFiles(s, items, opts);
  return artifacts.some((a) => a.path === f.path) ? f : null;
}
