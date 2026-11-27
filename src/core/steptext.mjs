// A step's text without raw JSON or ids: a tool whose logged input is JSON (SendMessage, unknown tools) reads as
// words. "SendMessage · {"to":"s0-r275","message":"check the login form"}" -> "→ reviewer: check the login form".
// Used by the daemon (events.mjs, as steps are logged) and the lanes (anything recorded before).

// the string fields of a JSON object, even one cut short by the log's clip ("…" mid-value)
export function jsonFields(text) {
  const s = String(text || "").trim();
  if (!s.startsWith("{")) return null;
  try { const o = JSON.parse(s); if (o && typeof o === "object") return Object.fromEntries(Object.entries(o).filter(([, v]) => typeof v === "string" || typeof v === "number").map(([k, v]) => [k, String(v)])); } catch {}
  const out = {};
  for (const m of s.matchAll(/"(\w+)"\s*:\s*(?:"((?:[^"\\]|\\.)*)"?|(-?\d+(?:\.\d+)?))/g)) {
    let v = m[2] ?? m[3] ?? "";
    try { v = JSON.parse(`"${v.replace(/\\$/, "")}"`); } catch {}
    out[m[1]] = v.replace(/…$/, "").trim() + (/…$/.test(v) ? "…" : "");
  }
  return Object.keys(out).length ? out : null;
}
// an id, not a name: has digits or is long and opaque ("s0-r275", "a1b2c3d4", "toolu_01…")
const looksLikeId = (v) => /\d/.test(v) || /^[0-9a-f]{8,}$/i.test(v) || v.length > 32;
const TEXT_KEYS = ["message", "content", "description", "prompt", "query", "command", "text", "title", "summary", "question", "name", "file_path", "path", "url", "pattern"];
// tool + its logged input -> readable text, or null when the input isn't JSON (leave it as it is).
// nameOf(id) -> an agent's short name when known.
export function stepText(tool, summary, nameOf = () => "") {
  const f = jsonFields(summary);
  if (!f) return null;
  const words = (v) => String(v).replace(/\s+/g, " ").trim();
  if (/(?:^|__)(SendMessage|send_message)$/.test(tool || "")) {
    const to = f.to || f.recipient || f.agent_id || f.target || "";
    const who = (to && nameOf(to)) || (!to || looksLikeId(to) ? "agent" : to);
    const msg = words(f.message || f.content || f.text || f.summary || "");
    return `→ ${who}${msg ? `: ${msg}` : ""}`;
  }
  const key = TEXT_KEYS.find((k) => f[k] && (k === "file_path" || k === "path" || !looksLikeId(f[k])));
  return [tool, key ? words(f[key]) : ""].filter(Boolean).join(" · ");
}
// a step's text as shown, "Tool · {json}" made readable (text recorded before the daemon did this itself)
export function readableStep(text, nameOf = () => "") {
  const m = /^([\w.-]+) · (\{[\s\S]*)$/.exec(String(text || ""));
  if (!m) return text;
  return stepText(m[1], m[2], nameOf) ?? text;
}
