// axa:// links: axa://session/<id> opens that session in the console; axa:// alone just shows the app.
// Windows hands a link to the app as a command-line argument (to the first instance via second-instance).
"use strict";

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The session id in an axa:// link, "" for a link with no session, or null if it isn't a valid axa:// link. @param {string} link */
function parseLink(link) {
  let u;
  try { u = new URL(String(link)); } catch { return null; }
  if (u.protocol !== "axa:") return null;
  // axa://session/<id>: host "session", path "/<id>"
  const parts = [u.hostname, ...u.pathname.split("/")].filter(Boolean);
  if (!parts.length) return "";
  if (parts[0] !== "session" || parts.length !== 2 || !ID.test(parts[1])) return null;
  return parts[1];
}

/** The axa:// link among command-line arguments, if any. @param {string[]} argv */
function linkInArgs(argv) {
  return (argv || []).find((a) => typeof a === "string" && a.toLowerCase().startsWith("axa://")) || null;
}

/**
 * JavaScript run in the console page to show one session: the console keeps an id -> tab map (`tabs`),
 * openTab(info) and activate(id) (src/web/index.html). The id is checked before it gets here and is
 * passed as JSON, never pasted into code.
 * @param {string} id
 */
function openSessionScript(id) {
  if (!ID.test(id)) throw new Error("bad session id");
  return `(async (id) => {
    try {
      if (typeof activate !== "function" || typeof tabs === "undefined") return false;
      if (!tabs.has(id)) {
        const r = await fetch("/api/terms");
        const info = r.ok ? (await r.json()).find((s) => s.id === id) : null;
        if (!info) return false;
        openTab(info);
      }
      activate(id);
      if (typeof setTermsOpen === "function") setTermsOpen(true);
      return true;
    } catch { return false; }
  })(${JSON.stringify(id)})`;
}

module.exports = { parseLink, linkInArgs, openSessionScript };
