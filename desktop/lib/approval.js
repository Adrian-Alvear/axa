// What a "needs you" request means, in plain words. From what the hub has (a session's `choices.question`, the
// prompt as Claude Code shows it, and `doing`) or the proposed GET /api/approvals: which tool, the exact command
// or file, the session's own one-line description, the risky part ("publish to npm", "delete files",
// "push to main"), a risk level (safe / review / one-way door) with why, and which option is Approve, Approve
// always, and Decline. Pure; shared by the app page (window.AXAApproval) and Node (tests).
"use strict";
(function (root) {
  /** @typedef {"safe" | "review" | "oneway"} Risk */
  /** @typedef {{ tool: string, command: string, description: string, target: string, ask: string, trust: boolean }} Parsed */
  /** @typedef {{ risk: Risk, action: string, why: string, match: string }} Verdict */

  const RISK_LABEL = { safe: "Safe", review: "Review", oneway: "One-way door" };
  const RISK_RANK = { safe: 0, review: 1, oneway: 2 };

  /**
   * Read a Claude Code permission prompt:
   *   "Bash command\n\n  npm publish --tag beta\n  Publish the beta build\n\nDo you want to proceed?"
   *   "Edit file\n  src/a.ts\n...\nDo you want to make this edit to a.ts?"
   *   "Do you trust the files in this folder?\n\n  /home/me/project"
   * Falls back to `doing` ("needs approval · Bash npm publish --tag beta").
   * @param {string | undefined} question @param {string} [doing] @returns {Parsed}
   */
  function parsePrompt(question, doing = "") {
    const out = { tool: "", command: "", description: "", target: "", ask: "", trust: false };
    const lines = String(question || "").split("\n").map((l) => l.replace(/\s+$/, ""));
    const text = lines.filter((l) => l.trim());
    const ask = text.find((l) => /^\s*Do you (want|trust)\b/i.test(l));
    out.ask = ask ? ask.trim() : "";
    out.trust = /trust the files|trust this folder/i.test(String(question || ""));
    const head = (text[0] || "").trim();
    const body = text.slice(1).filter((l) => l !== ask).map((l) => l.trim());
    if (out.trust) {
      out.tool = "Trust";
      out.target = body.find((l) => l.startsWith("/") || /^[A-Za-z]:\\/.test(l)) || "";
    } else if (/^bash\b/i.test(head)) {
      out.tool = "Bash";
      out.command = body[0] || "";
      out.description = body.slice(1).join(" ");
    } else if (/^(edit|create|write)\b/i.test(head)) {
      out.tool = /^edit/i.test(head) ? "Edit" : "Write";
      const m = /\b(?:edit to|create|write to|write)\s+(\S+?)\??$/i.exec(out.ask) || /\s(\S+\.\w+)$/.exec(head);
      out.target = m ? m[1] : body[0] || "";
    } else if (/^(fetch|web ?fetch)\b/i.test(head)) {
      out.tool = "WebFetch";
      out.target = body.find((l) => /^https?:/.test(l)) || body[0] || "";
      out.description = body.filter((l) => l !== out.target).join(" ");
    } else if (head) {
      out.tool = head.replace(/\s+(command|tool)$/i, "");
      out.command = body[0] || "";
      out.description = body.slice(1).join(" ");
    }
    if (!out.command && !out.target) {
      // "needs approval · Bash npm publish --tag beta"
      const m = /(?:·|:)\s*(Bash|Edit|Write|WebFetch|Read)\s+(.+)$/.exec(String(doing || ""));
      if (m) { out.tool = out.tool || m[1]; if (m[1] === "Bash") out.command = m[2].trim(); else out.target = m[2].trim(); }
    }
    return out;
  }

  /** @type {[Risk, RegExp, string, string][]} risk, pattern, what it does (plain words), why it matters */
  const RULES = [
    ["oneway", /\b(?:npm|pnpm|yarn(?:\s+npm)?)\s+publish\b/, "publish to npm", "Anyone can install a published version, and npm never lets that version number be used again."],
    ["oneway", /\bgit\s+push\b[^\n;&|]*\s(?:--force(?:-with-lease)?|-f)\b/, "force-push", "It rewrites history on the remote; everyone else's copy of the branch goes out of step."],
    ["oneway", /\bgit\s+push\b[^\n;&|]*\b(?:main|master|production|prod|release)\b/, "push to main", "It lands on the shared branch, where CI deploys it and others build on it."],
    ["oneway", /\brm\s+(?:-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)\b[^\n;&|]*/, "delete files", "Deleted files skip the recycle bin; only what's committed to git can be brought back."],
    ["oneway", /\b(?:drop\s+(?:table|database|schema)|truncate\s+table|delete\s+from)\b/i, "delete data from a database", "Rows that are dropped or deleted are gone unless there is a backup."],
    ["oneway", /\b(?:terraform|tofu|pulumi)\s+(?:apply|destroy|up)\b/, "change live infrastructure", "It changes real cloud resources, which may cost money or take a service down."],
    ["oneway", /\bkubectl\s+(?:delete|apply|scale|rollout)\b/, "change the cluster", "It changes what runs in the cluster right away."],
    ["oneway", /\bgit\s+(?:reset\s+--hard|clean\s+-[a-zA-Z]*f|checkout\s+--\s|restore\s)/, "throw away uncommitted work", "Uncommitted changes it discards can't be recovered."],
    ["oneway", /\b(?:gh\s+release\s+create|docker\s+push|vercel\s+(?:deploy\s+)?--prod|fly\s+deploy|npm\s+run\s+deploy|firebase\s+deploy)\b/, "release or deploy", "People see it as soon as it is out; rolling back is a second release."],
    ["review", /\bgit\s+push\b/, "push a branch", "Others will see the branch; it is easy to delete if it's wrong."],
    ["review", /\b(?:npm|pnpm|yarn)\s+(?:install|i|add)\s+\S|\bpip3?\s+install\b|\bcargo\s+add\b|\bgo\s+get\b/, "install new packages", "Code from the internet runs on your machine and joins the project's dependencies."],
    ["review", /\bsudo\b/, "run as administrator", "Admin commands can change anything on the machine."],
    ["review", /\b(?:curl|wget)\b[^\n]*\|\s*(?:ba|z)?sh\b/, "run a script from the internet", "Whatever the URL serves runs on your machine."],
    ["review", /\b(?:curl|wget|scp|rsync)\b/, "talk to another machine", "It sends or downloads data over the network."],
    ["review", /\b(?:chmod|chown)\b/, "change file permissions", "Wrong permissions can expose files or break scripts."],
    ["review", /\bmigrat(?:e|ion)\b|\bprisma\s+db\s+push\b/i, "change the database schema", "Schema changes are hard to undo once data is written."],
    ["review", /\bgit\s+(?:commit|merge|rebase|tag)\b/, "change git history", "It's local and can be undone, but check what goes in."],
    ["safe", /^(?:\s*(?:cd\s+\S+\s*&&\s*)?)(?:ls|cat|head|tail|wc|grep|rg|find|tree|pwd|echo|git\s+(?:status|diff|log|show|branch)|npm\s+(?:test|t|run\s+(?:test|lint|build|check|typecheck|format))|pnpm\s+(?:test|lint|build)|yarn\s+(?:test|lint|build)|node\s+--test|npx\s+(?:tsc|eslint|prettier|vitest|jest)|tsc|pytest|go\s+test|cargo\s+(?:test|build|check))\b/, "run a check", "It only reads files or runs the project's own checks."],
  ];

  /**
   * How risky a request is, in plain words.
   * @param {Parsed} p @returns {Verdict}
   */
  function classify(p) {
    if (p.trust) return { risk: "review", action: "trust this folder", why: "Its project settings and hooks will be able to run commands.", match: p.target };
    if (p.tool === "Edit" || p.tool === "Write") {
      const t = p.target || "a file";
      if (/(^|\/)\.env(\.|$)|secrets?|credentials|\.pem$|id_rsa/i.test(t)) return { risk: "review", action: `edit ${base(t)}`, why: "It holds secrets; make sure nothing leaks into git.", match: t };
      if (/(^|\/)\.github\/workflows\/|(^|\/)(Dockerfile|\.gitlab-ci\.yml)$/.test(t)) return { risk: "review", action: `edit ${base(t)}`, why: "It changes how the project is built or deployed.", match: t };
      return { risk: "safe", action: `${p.tool === "Edit" ? "edit" : "create"} ${base(t)}`, why: "A change to a file in the project; git can undo it.", match: t };
    }
    if (p.tool === "WebFetch") return { risk: "safe", action: "read a web page", why: "It only reads; nothing is sent but the address.", match: p.target };
    const cmd = p.command || "";
    if (!cmd) return { risk: "review", action: p.tool ? `use ${p.tool}` : "do something", why: "AXA couldn't read the request; look at the session's terminal.", match: "" };
    /** @type {Verdict | null} */
    let best = null;
    for (const [risk, re, action, why] of RULES) {
      const m = re.exec(cmd);
      if (!m) continue;
      let v = { risk, action, why, match: m[0].trim() };
      // deleting only build output is a smaller deal
      if (action === "delete files" && /^\s*rm\s+-\w+\s+(?:(?:\.\/)?(?:build|dist|out|tmp|\.cache|coverage|node_modules|\.next)\/?\s*)+$/.test(m[0])) v = { risk: "review", action: "delete build output", why: "Only generated folders; a rebuild brings them back.", match: m[0].trim() };
      if (!best || RISK_RANK[v.risk] > RISK_RANK[best.risk]) best = v;
    }
    return best || { risk: "review", action: "run a command", why: "AXA can't tell what this changes; read it before you approve.", match: "" };
  }
  const base = (/** @type {string} */ p) => String(p).split(/[\\/]/).pop() || p;

  /**
   * Which option is which: approve (first plain yes), always (yes + don't ask again / always), decline (no).
   * @param {{ n: number, label: string }[]} options
   */
  function roles(options) {
    /** @type {{ approve?: { n: number, label: string }, always?: { n: number, label: string }, decline?: { n: number, label: string }, other: { n: number, label: string }[] }} */
    const r = { other: [] };
    for (const o of options || []) {
      const l = String(o.label || "");
      if (/^\s*no\b/i.test(l) || /\b(?:deny|decline|reject|exit)\b/i.test(l)) { if (!r.decline) r.decline = o; else r.other.push(o); }
      else if (/don'?t ask again|do not ask again|\balways\b|allow all|for this session/i.test(l)) { if (!r.always) r.always = o; else r.other.push(o); }
      else if (/^\s*(?:yes|allow|approve|proceed|trust)\b/i.test(l)) { if (!r.approve) r.approve = o; else r.other.push(o); }
      else r.other.push(o);
    }
    return r;
  }

  /** "Yes, and don't ask again for npm publish commands in web-app" → "Always allow npm publish commands in web-app" @param {string} label */
  function alwaysLabel(label) {
    const m = /don'?t ask again for (.+?)\s*(?:\(.*\))?$/i.exec(label) || /allow all (.+?)\s*(?:\(.*\))?$/i.exec(label);
    if (m) return `Always allow ${m[1]}`;
    if (/during this session|for this session/i.test(label)) return "Allow for this session";
    return label.replace(/^yes,?\s*(and\s*)?/i, "").replace(/^\w/, (c) => c.toUpperCase());
  }

  /**
   * Everything the "needs you" card shows, for one waiting session.
   * @param {{ id: string, name?: string, status?: string, doing?: string, choices?: { question?: string, options?: { n: number, label: string }[] } | null, wait_since?: number, last_event_at?: number }} s
   * @param {{ tool?: string, command?: string, description?: string, risk?: Risk, action?: string, why?: string, recommendation?: { verdict?: string, text?: string } } | null} [extra] from the proposed GET /api/approvals, when the hub has it
   */
  function describe(s, extra) {
    const c = s.choices || {};
    const p = parsePrompt(c.question, s.doing);
    if (extra && extra.command) { p.command = String(extra.command); p.tool = String(extra.tool || p.tool || "Bash"); }
    if (extra && extra.description) p.description = String(extra.description);
    if (s.status === "needs_trust") p.trust = true;
    const v = classify(p);
    if (extra && extra.risk && extra.risk in RISK_RANK) v.risk = extra.risk;
    if (extra && extra.action) v.action = String(extra.action);
    if (extra && extra.why) v.why = String(extra.why);
    const rec = extra && extra.recommendation && extra.recommendation.text ? { verdict: String(extra.recommendation.verdict || "ask"), text: String(extra.recommendation.text) } : null;
    return { ...p, ...v, riskLabel: RISK_LABEL[v.risk], options: c.options || [], roles: roles(c.options || []), recommendation: rec, since: s.wait_since || s.last_event_at || 0 };
  }

  /** The text with `match` marked, as [before, match, after] (match may be empty). @param {string} text @param {string} match */
  function split(text, match) {
    const i = match ? text.indexOf(match) : -1;
    return i < 0 ? [text, "", ""] : [text.slice(0, i), match, text.slice(i + match.length)];
  }

  const api = { parsePrompt, classify, roles, alwaysLabel, describe, split, RISK_LABEL };
  if (typeof module === "object" && module.exports) module.exports = api;
  else /** @type {any} */ (root).AXAApproval = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
