// The AXA desktop app page. It holds no token and makes no network calls of its own: everything goes through
// window.axa (preload.js), which the main process checks and forwards to the hub. A session's images and
// artifacts load from axa-file:// (main.js), which serves only files the hub listed for that session.
"use strict";
(function () {
  const W = /** @type {any} */ (window);
  /** @type {any} */ const axa = W.axa;
  /** @type {any} */ const V = W.AXAView;
  /** @type {any} */ const MD = W.AXAMarkdown;
  /** @type {any} */ const AP = W.AXAApproval;
  /** @type {any} */ const DF = W.AXADiff;
  /** @type {any} */ const LG = W.AXALogo;
  const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
  const esc = MD.esc;
  const TABS = ["team", "overview", "changes", "screenshots", "artifacts", "previews", "terminal", "usage"];
  const LOOPBACK = /^http:\/\/(localhost|127\.0\.0\.1):\d{2,5}(\/[^\s"'<>]*)?$/;

  /** @type {any} */
  const st = {
    sessions: [], projects: [], current: null, project: null, q: "", events: [], items: [], itemsKey: "", settings: {}, online: false, sending: false,
    view: "chat", // "chat" | "inbox"
    approvals: new Map(), answering: new Set(), errors: new Map(), declining: null, recent: [], focus: null,
    panel: { open: false, width: 540, tab: "overview", cmdTab: "team", sessionTab: "overview" }, diffMode: "unified", collapsed: new Set(), artifact: null, preview: null, counts: {},
    loaded: false, // the hub's first answer has come in (until then: a skeleton)
    queue: new Map(), flushing: new Set(), lastSent: new Map(), usage: null,
    history: new Map(), // chat id -> every message seen (today's hub sends only the latest 50)
    line: new Map(), // session id -> what its status line says (model, effort, context, limits)
    switching: new Map(), // session id -> { model, effort, at }: a model change on its way
    older: new Map(), // session id -> { items: older transcript items, done: no more before them }
    goals: new Map(), // session id -> { goal, done, total, at }: the team overview's goals (from /overview)
    links: [], teamProject: "", // handoffs between sessions (GET /api/chains); the team overview's project filter
    previewWidth: "desktop", selecting: false, pick: null, // the preview's width; Select mode; the picked element
  };
  try { for (const [id, list] of JSON.parse(localStorage.getItem("axa.queue") || "[]")) if (Array.isArray(list) && list.length) st.queue.set(String(id), list.map(String)); } catch { /* none */ }
  try { Object.assign(st.panel, JSON.parse(localStorage.getItem("axa.panel") || "{}")); st.diffMode = localStorage.getItem("axa.diff") || "unified"; } catch { /* first run */ }
  if (!TABS.includes(st.panel.tab)) st.panel.tab = "overview";
  if (!TABS.includes(st.panel.cmdTab)) st.panel.cmdTab = "team";
  if (!TABS.includes(st.panel.sessionTab)) st.panel.sessionTab = "overview";
  try { st.previewWidth = localStorage.getItem("axa.previewWidth") === "phone" ? "phone" : "desktop"; } catch { /* first run */ }

  const session = () => st.sessions.find((/** @type {any} */ s) => s.id === st.current) || null;
  const find = (/** @type {string} */ id) => st.sessions.find((/** @type {any} */ s) => s.id === id) || null;
  const isCommander = () => { const s = session(); return !s || s.mode === "axa"; };
  const typing = () => { const a = document.activeElement; return !!a && (a.tagName === "TEXTAREA" || a.tagName === "INPUT" || a.tagName === "SELECT"); };
  const fileUrl = (/** @type {string} */ id, /** @type {string} */ p) => `axa-file://s/${encodeURIComponent(id)}/${encodeURIComponent(p)}`;
  const tilde = (/** @type {string} */ p) => String(p || "").replace(/^\/home\/[^/]+/, "~");
  const bytes = (/** @type {number} */ n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} kB` : `${n || 0} B`);
  const ago = (/** @type {number} */ t) => { const r = V.relTime(t); return !r ? "" : r === "now" ? "just now" : /^\d+[mhd]$/.test(r) ? `${r} ago` : r; };
  // motion (the durations match tokens.css; none when the system asks for reduced motion)
  const EASE = "cubic-bezier(.2, .8, .2, 1)";
  const motionOK = () => !matchMedia("(prefers-reduced-motion: reduce)").matches;
  /** @param {Element | null | undefined} el @param {Keyframe[]} frames @param {number} [ms] */
  const anim = (el, frames, ms = 240) => { if (el && motionOK()) /** @type {HTMLElement} */ (el).animate(frames, { duration: ms, easing: EASE }); };
  /** Run fn once el's transform transition ends (or soon after, whatever happens). @param {HTMLElement} el @param {() => void} fn */
  function afterSlide(el, fn) {
    let done = false;
    const go = () => { if (done) return; done = true; el.removeEventListener("transitionend", end); fn(); };
    const end = (/** @type {TransitionEvent} */ e) => { if (e.target === el && e.propertyName === "transform") go(); };
    el.addEventListener("transitionend", end);
    setTimeout(go, motionOK() ? 420 : 0);
  }
  const waited = (/** @type {number} */ t) => { const r = V.relTime(t); return !r || r === "now" ? "just now" : /^\d+[mhd]$/.test(r) ? `for ${r}` : `since ${r}`; };

  // ---------- icons ----------
  const I = {
    chev: '<svg class="chev" viewBox="0 0 20 20"><path d="M8 6l4 4-4 4"/></svg>',
    check: '<svg viewBox="0 0 20 20"><path d="M5 10.5l3.2 3.2L15 7"/></svg>',
    x: '<svg viewBox="0 0 20 20"><path d="M6 6l8 8M14 6l-8 8"/></svg>',
    shield: '<svg viewBox="0 0 20 20"><path d="M10 3l6 2.2v4.3c0 3.7-2.6 6.2-6 7.5-3.4-1.3-6-3.8-6-7.5V5.2z"/><path d="M7.4 10l1.8 1.8 3.4-3.6"/></svg>',
    eye: '<svg viewBox="0 0 20 20"><path d="M2.5 10S5 4.8 10 4.8 17.5 10 17.5 10 15 15.2 10 15.2 2.5 10 2.5 10z"/><circle cx="10" cy="10" r="2.3"/></svg>',
    door: '<svg viewBox="0 0 20 20"><path d="M5 17V4.5A1.5 1.5 0 016.5 3h7A1.5 1.5 0 0115 4.5V17M3 17h14"/><circle cx="12" cy="10.5" r=".9"/></svg>',
    info: '<svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="7"/><path d="M10 9v4.5M10 6.6v.1"/></svg>',
    folder: '<svg viewBox="0 0 20 20"><path d="M3 6.5A1.5 1.5 0 014.5 5h3l1.5 2h6.5A1.5 1.5 0 0117 8.5v6a1.5 1.5 0 01-1.5 1.5h-11A1.5 1.5 0 013 14.5z"/></svg>',
    back: '<svg viewBox="0 0 20 20"><path d="M12 5l-5 5 5 5"/></svg>',
    reload: '<svg viewBox="0 0 20 20"><path d="M15.5 9.5a5.5 5.5 0 11-1.7-4M15.5 4v3.5H12"/></svg>',
    monitor: '<svg viewBox="0 0 20 20"><rect x="3" y="4" width="14" height="9.5" rx="1.5"/><path d="M7.5 16.5h5M10 13.5v3"/></svg>',
    phone: '<svg viewBox="0 0 20 20"><rect x="6" y="2.5" width="8" height="15" rx="2"/><path d="M9 15h2"/></svg>',
    cursor: '<svg viewBox="0 0 20 20"><path d="M5 3.5l10 5.2-4.3 1.2-1.6 4.4z"/><path d="M10.8 10l3.7 3.7"/></svg>',
    external: '<svg viewBox="0 0 20 20"><path d="M11 4h5v5M16 4l-7 7M14 12v3.5a.5.5 0 01-.5.5h-9a.5.5 0 01-.5-.5v-9a.5.5 0 01.5-.5H8"/></svg>',
    compare: '<svg viewBox="0 0 20 20"><rect x="3" y="4" width="6" height="12" rx="1.5"/><rect x="11" y="4" width="6" height="12" rx="1.5"/></svg>',
    left: '<svg viewBox="0 0 20 20"><path d="M12.5 5l-5 5 5 5"/></svg>',
    right: '<svg viewBox="0 0 20 20"><path d="M7.5 5l5 5-5 5"/></svg>',
    image: '<svg viewBox="0 0 20 20"><rect x="3" y="4" width="14" height="12" rx="2"/><circle cx="7.5" cy="8.5" r="1.3"/><path d="M3.5 14l4-3.5 3 2.5 2.5-2 3.5 3"/></svg>',
    file: '<svg viewBox="0 0 20 20"><path d="M6 3h5.5L15 6.5V16a1 1 0 01-1 1H6a1 1 0 01-1-1V4a1 1 0 011-1z"/><path d="M11 3v4h4"/></svg>',
    globe: '<svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="7"/><path d="M3 10h14M10 3c2 2.2 2.8 4.5 2.8 7S12 14.8 10 17c-2-2.2-2.8-4.5-2.8-7S8 5.2 10 3z"/></svg>',
    diff: '<svg viewBox="0 0 20 20"><path d="M6 4v8M2 8h8M10 16h8"/></svg>',
    term: '<svg viewBox="0 0 20 20"><rect x="2.5" y="3.5" width="15" height="13" rx="2"/><path d="M6 8l2.5 2L6 12M10.5 12.5h3.5"/></svg>',
    chart: '<svg viewBox="0 0 20 20"><path d="M3 16.5h14M6 13V9M10 13V5M14 13v-3"/></svg>',
    list: '<svg viewBox="0 0 20 20"><path d="M7 6h9M7 10h9M7 14h9M4 6h.01M4 10h.01M4 14h.01"/></svg>',
    lock: '<svg viewBox="0 0 20 20"><rect x="4.5" y="9" width="11" height="8" rx="1.5"/><path d="M7 9V6.5a3 3 0 016 0V9"/></svg>',
    inbox: '<svg viewBox="0 0 20 20"><path d="M3 11l2-6.5h10l2 6.5v4.5a1 1 0 01-1 1H4a1 1 0 01-1-1z"/><path d="M3 11h4l1 2h4l1-2h4"/></svg>',
  };
  const RISK_ICON = { safe: I.shield, review: I.eye, oneway: I.door };
  let LOGO = LG.DEFAULT;
  // the mark in the text colour; its accent part is coloured by the stylesheet (.logo [data-c="accent"])
  const markSvg = () => LG.svg(LOGO, { tile: false, glyph: "currentColor", accent: "currentColor" });
  const mark = (/** @type {string} */ cls = "") => `<span class="logo ${cls}">${markSvg()}</span>`;

  const emptyState = (/** @type {string} */ ico, /** @type {string} */ title, /** @type {string} */ text, /** @type {string} */ api = "") =>
    `<div class="empty-state"><div class="ico">${ico}</div><h3>${esc(title)}</h3><p>${esc(text)}</p>${api ? `<div class="api">${esc(api)}</div>` : ""}</div>`;

  // ---------- sidebar ----------
  function renderProjects() {
    const q = st.q.toLowerCase();
    const list = st.projects.filter((/** @type {any} */ p) => !q || p.name.toLowerCase().includes(q));
    $("projects").innerHTML = list.length ? list.map((/** @type {any} */ p) => {
      const n = st.sessions.filter((/** @type {any} */ s) => s.mode !== "axa" && s.alive !== false && V.projectOf(s, st.projects) === p.name).length;
      return `<li><button data-project="${esc(p.name)}" class="${st.project === p.name ? "on" : ""}">${I.folder}<span class="name">${esc(p.name)}</span><span class="count">${n || ""}</span></button></li>`;
    }).join("") : `<li class="empty">${st.q ? "No projects match" : "No projects yet"}</li>`;
  }
  let recentsOrder = "";
  const lastStatus = new Map();
  function renderRecents() {
    const ul = $("recents");
    if (!st.loaded) { ul.innerHTML = [75, 60, 90, 40, 60].map((w) => `<li class="sk-row"><span class="sk w${w}"></span><span class="sk thin w40"></span></li>`).join(""); return; }
    const list = V.recents(st.sessions, { q: st.q, project: st.project, projects: st.projects });
    $("filter").hidden = !st.project;
    $("filter-name").textContent = st.project || "";
    const order = list.map((/** @type {any} */ s) => s.id).join(",");
    // where each row was, when the order changes (rows then glide to their new place)
    const before = recentsOrder && order !== recentsOrder && motionOK() ? new Map([...ul.querySelectorAll("button[data-id]")].map((b) => [/** @type {HTMLElement} */ (b).dataset.id, b.getBoundingClientRect().top])) : null;
    const had = new Set(recentsOrder.split(","));
    ul.innerHTML = list.length ? list.map((/** @type {any} */ s) => {
      const i = V.statusInfo(s), p = V.projectOf(s, st.projects);
      const name = p && s.name.startsWith(p + ": ") ? s.name.slice(p.length + 2) : s.name;
      return `<li><button data-id="${esc(s.id)}" class="${s.id === st.current && st.view === "chat" ? "on" : ""}" title="${esc(s.name)} · ${esc(i.label)}"><span class="dot ${i.key}"></span><span class="name">${esc(name)}</span><span class="when">${esc(V.relTime(s.last_event_at || s.created))}</span><span class="sub">${esc([p, i.label].filter(Boolean).join(" · "))}</span></button></li>`;
    }).join("") : `<li class="empty">${st.q || st.project ? "Nothing matches" : "No sessions yet"}</li>`;
    if (before) {
      for (const b of ul.querySelectorAll("button[data-id]")) {
        const id = /** @type {HTMLElement} */ (b).dataset.id || "", y = before.get(id);
        if (y === undefined) { if (!had.has(id)) anim(b, [{ opacity: 0, transform: "translateY(-4px)" }, { opacity: 1, transform: "none" }]); continue; }
        const dy = y - b.getBoundingClientRect().top;
        if (Math.abs(dy) > 1) anim(b, [{ transform: `translateY(${dy}px)` }, { transform: "none" }]);
      }
    }
    recentsOrder = order;
    for (const s of list) {
      const k = V.statusInfo(s).key, was = lastStatus.get(s.id);
      if (was && was !== k) anim(ul.querySelector(`button[data-id="${CSS.escape(s.id)}"] .dot`), [{ transform: "scale(1.9)" }, { transform: "none" }], 320);
      lastStatus.set(s.id, k);
    }
  }
  let pillN = 0;
  function renderPill() {
    const n = waiting().length;
    if (n > pillN && pillN >= 0 && st.loaded) { const p = $("needs-pill"); p.classList.remove("bump"); void p.offsetWidth; p.classList.add("bump"); }
    pillN = n;
    $("needs-pill").hidden = !n;
    $("needs-count").textContent = String(n);
    $("needs-pill").classList.toggle("on", st.view === "inbox");
  }
  function renderSide() { renderProjects(); renderRecents(); renderPill(); }

  // ---------- header ----------
  function renderTop() {
    const s = session();
    if (st.view === "inbox") {
      const w = waiting();
      $("title").textContent = "Needs you";
      $("subtitle").innerHTML = w.length ? `<span class="dot needs"></span>${w.length} waiting · oldest ${esc(ago(Math.min(...w.map((/** @type {any} */ x) => x.wait_since || x.last_event_at || Date.now()))))}` : "Nothing waiting";
    } else if (!s || s.mode === "axa") {
      $("title").textContent = "AXA";
      $("subtitle").innerHTML = s ? `<span class="dot ${V.statusInfo(s).key}"></span>${esc(s.status === "working" ? "Working" : "Your commander")}` : "Your commander";
    } else {
      const i = V.statusInfo(s), p = V.projectOf(s, st.projects);
      $("title").textContent = s.name;
      $("subtitle").innerHTML = `<span class="dot ${i.key}"></span>${esc([p, i.label].filter(Boolean).join(" · "))}`;
    }
  }

  // ---------- the conversation ----------
  function itemHtml(/** @type {any} */ it, /** @type {boolean} */ streaming) {
    if (it.kind === "user") return `<div class="msg user"><div class="bubble">${esc(it.text)}</div></div>`;
    if (it.kind === "system") return `<div class="msg system"><span>${esc(it.text)}</span></div>`;
    if (it.kind === "assistant") return `<div class="msg assistant">${mark("who")}<div class="md${streaming ? " cursor" : ""}">${MD.render(it.text)}</div></div>`;
    if (it.kind === "thinking") return `<details class="thinking"><summary>${I.chev}<span>Thought it through</span></summary><div class="body">${esc(it.text)}</div></details>`;
    if (it.kind === "tools") {
      const steps = it.steps.map((/** @type {any} */ x) => `<li><b>${esc(x.tool)}</b><span>${esc(x.summary)}</span>${x.result ? `<em>${esc(x.result)}</em>` : ""}</li>`).join("");
      return `<details class="steps"><summary>${I.chev}<span>${esc(V.stepsSummary(it.steps))}</span></summary><ol>${steps}</ol></details>`;
    }
    return "";
  }

  // ---------- needs you ----------
  /** Sessions waiting on you, oldest first. */
  const waiting = () => st.sessions.filter((/** @type {any} */ s) => s.alive !== false && V.statusInfo(s).key === "needs" && !st.answering.has(s.id))
    .sort((/** @type {any} */ a, /** @type {any} */ b) => (a.wait_since || a.last_event_at || 0) - (b.wait_since || b.last_event_at || 0));

  /** The approval card for one waiting session. @param {any} s @param {{ focus?: boolean, inbox?: boolean }} o */
  function askHtml(s, o = {}) {
    const d = AP.describe(s, st.approvals.get(s.id));
    const busy = st.answering.has(s.id), declining = st.declining === s.id, err = st.errors.get(s.id);
    const who = s.mode === "axa" ? "AXA" : s.name;
    const verb = d.trust ? "Wants you to" : "Wants to";
    const what = d.command || d.target;
    const [a, m, b] = AP.split(what, d.match);
    const rec = d.recommendation;
    const holdBack = rec && rec.verdict === "decline";
    const r = d.roles;
    const btn = (/** @type {string} */ act, /** @type {string} */ label, /** @type {string} */ key, /** @type {string} */ cls) => `<button class="btn ${cls}" data-act="${act}" data-id="${esc(s.id)}"${busy ? " disabled" : ""}><span>${esc(label)}</span><kbd>${key}</kbd></button>`;
    let actions;
    if (d.options.length) {
      actions = `<div class="ask-actions">`
        + (r.approve ? btn("approve", d.trust ? "Trust it" : "Approve", "A", holdBack ? "" : "primary") : "")
        + (r.always ? btn("always", AP.alwaysLabel(r.always.label), "W", "always") : "")
        + r.other.map((/** @type {any} */ x) => btn(`n${x.n}`, x.label, String(x.n), "")).join("")
        + `<span class="sp"></span>`
        + (r.decline ? btn("decline", "Decline…", "D", holdBack ? "danger" : "ghost") : "")
        + `</div>`;
    } else actions = `<p class="ask-note">The request isn't on its screen yet. The Terminal tab shows what it sees.</p>`;
    const decline = declining ? `<form class="ask-decline" data-id="${esc(s.id)}"><textarea id="decline-reason" placeholder="Tell it what to do instead (optional). Enter sends, Esc cancels." aria-label="Reason for declining"></textarea><div class="bar"><button type="button" class="btn ghost sm" data-act="cancel" data-id="${esc(s.id)}">Cancel</button><button type="submit" class="btn danger solid sm">Decline${rec && rec.verdict === "decline" ? "" : ""}</button></div></form>` : "";
    return `<article class="ask ${d.risk}${o.focus ? " focus" : ""}" data-ask="${esc(s.id)}">
<header class="ask-head"><span class="risk">${/** @type {any} */ (RISK_ICON)[d.risk]}${esc(d.riskLabel)}</span>${o.inbox ? `<button class="who" data-open="${esc(s.id)}" title="Open the conversation">${esc(who)}</button>` : `<span>${esc(who)}</span>`}<span class="when">waiting ${esc(waited(d.since))}</span></header>
<h3 class="ask-title">${verb} <mark>${esc(d.action)}</mark></h3>
${d.description ? `<p class="ask-desc">“${esc(d.description.replace(/\.$/, ""))}.”</p>` : ""}
<p class="ask-why">${I.info}<span>${esc(d.why)}</span></p>
${rec ? `<div class="ask-rec ${esc(rec.verdict)}">${mark()}<span class="md-inline"><b>AXA recommends:</b> ${MD.inline(rec.text)}</span></div>` : ""}
${what || s.choices ? `<details class="ask-cmd"${d.risk !== "safe" ? " open" : ""}><summary>${I.chev}<span>${esc(d.trust ? "Folder" : d.tool === "Bash" || !d.tool ? "The exact command" : `${d.tool}`)}</span><span class="cwd">${esc(tilde(s.cwd))}</span></summary>${what ? `<pre>${esc(a)}${m ? `<mark>${esc(m)}</mark>` : ""}${esc(b)}</pre>` : `<div class="raw">${esc((s.choices && s.choices.question) || "")}</div>`}</details>` : ""}
${actions}${decline}${err ? `<div class="err">${esc(err)}</div>` : ""}</article>`;
  }
  const doneHtml = (/** @type {any} */ x) => `<article class="ask done ${x.act === "decline" ? "review" : "safe"}"><h3 class="ask-title">${x.act === "decline" ? I.x : I.check}<span>${esc(x.act === "decline" ? "Declined" : x.act === "always" ? "Approved, and allowed from now on" : "Approved")} · ${esc(x.name)}</span></h3></article>`;

  /** @typedef {{ key: string, html: string }} Part */
  const partHtml = new WeakMap();
  /** @returns {Part[]} */
  function inboxParts() {
    const list = waiting();
    if (!list.some((/** @type {any} */ s) => s.id === st.focus)) st.focus = list[0] ? list[0].id : null;
    const recent = st.recent.filter((/** @type {any} */ x) => Date.now() - x.at < 120_000).slice(0, 4);
    /** @type {Part[]} */
    const parts = [{ key: "head", html: `<div class="inbox-head"><h1>Needs you</h1><p>${list.length ? `${list.length} request${list.length > 1 ? "s" : ""} across your sessions, oldest first` : ""}</p></div>` }];
    if (!list.length) parts.push({ key: "empty", html: emptyState(I.inbox, "Nothing needs you", "When a session wants approval for something, it waits here and AXA tells you. Answer them one after another.") });
    else {
      parts.push({ key: "keys", html: `<div class="inbox-keys"><span><kbd>A</kbd>approve</span><span><kbd>W</kbd>always allow</span><span><kbd>D</kbd>decline</span><span><kbd>J</kbd><kbd>K</kbd>next / previous</span></div>` });
      for (const s of list) parts.push({ key: `ask:${s.id}`, html: askHtml(s, { inbox: true, focus: s.id === st.focus }) });
    }
    for (const x of recent) parts.push({ key: `done:${x.id}:${x.at}`, html: doneHtml(x) });
    return parts;
  }
  const skeletonHtml = () => `<div class="sk-msg"><span class="sk w60"></span><span class="sk w90"></span><span class="sk w75"></span></div><div class="sk-msg"><span class="sk w40"></span><span class="sk w90"></span></div>`;

  /**
   * Bring #conv in line with parts, by key: unchanged parts stay as they are (no flicker, open rows stay open),
   * changed ones are swapped in place, new ones fade and rise in, and a request that went away folds out.
   * @param {HTMLElement} root @param {Part[]} parts @param {boolean} animate
   */
  function patchParts(root, parts, animate) {
    if (!animate) root.replaceChildren();
    /** @type {Map<string, HTMLElement>} */
    const old = new Map();
    for (const n of /** @type {HTMLElement[]} */ ([...root.children])) if (n.dataset.key) old.set(n.dataset.key, n);
    /** @type {Element | null} */ let prev = null;
    for (const p of parts) {
      let n = old.get(p.key);
      if (n && partHtml.get(n) === p.html) old.delete(p.key);
      else {
        const nn = document.createElement("div");
        nn.className = "part"; nn.dataset.key = p.key; nn.innerHTML = p.html; partHtml.set(nn, p.html);
        if (n) {
          // the same part, changed: keep which of its rows were open
          const was = [...n.querySelectorAll("details")].map((d) => /** @type {HTMLDetailsElement} */ (d).open);
          nn.querySelectorAll("details").forEach((d, k) => { if (k < was.length) /** @type {HTMLDetailsElement} */ (d).open = was[k]; });
          n.replaceWith(nn); old.delete(p.key);
        } else if (animate && motionOK()) nn.classList.add("enter");
        n = nn;
      }
      /** @type {Element | null} */ const want = prev ? prev.nextElementSibling : root.firstElementChild;
      if (want !== n) root.insertBefore(n, want);
      prev = n;
    }
    for (const [, n] of old) leave(n);
  }
  /** @param {HTMLElement} n */
  function leave(n) {
    n.dataset.key = ""; n.classList.add("leaving");
    if (!motionOK() || !n.querySelector(".ask")) { n.remove(); return; }
    const h = n.offsetHeight;
    n.style.overflow = "hidden";
    n.animate([{ opacity: 1, height: `${h}px`, transform: "none" }, { opacity: 0, height: "0px", transform: "scale(.985)" }], { duration: 240, easing: EASE }).finished.then(() => n.remove(), () => n.remove());
  }

  function helloHtml() {
    const h = new Date().getHours();
    const greet = h < 5 ? "Working late" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
    const c = { needs: waiting().length, working: st.sessions.filter((/** @type {any} */ s) => s.mode !== "axa" && V.statusInfo(s).key === "working").length };
    const line = c.needs ? `<button class="link needs-link" data-inbox>${c.needs} request${c.needs > 1 ? "s" : ""} need${c.needs > 1 ? "" : "s"} you</button> · ${c.working} working` : esc(c.working ? `${c.working} session${c.working > 1 ? "s" : ""} working` : "What should we work on?");
    return `<div class="hello">${mark()}<h1>${greet}</h1><p>${line}</p><div class="chips"><button data-say="What's everyone working on? Anything that needs me?">What's everyone working on?</button><button data-say="Review today's changes across my projects.">Review today's changes</button><button data-say="Start a session to ">Start a session…</button></div></div>`;
  }

  let renderedFor = "";
  function renderConv(force = false) {
    const s = session();
    const key = JSON.stringify([st.view, st.current, st.items, st.view === "inbox" ? waiting().map((/** @type {any} */ x) => [x.id, x.choices]) : [s && s.status, s && s.choices, s && s.doing], [...st.approvals.entries()], [...st.answering], [...st.errors.entries()], st.declining, st.focus, st.recent.length]);
    if (!force && key === st.itemsKey) return;
    st.itemsKey = key;
    const reason = /** @type {HTMLTextAreaElement | null} */ (document.getElementById("decline-reason"));
    const kept = reason ? reason.value : "";
    const sc = $("scroll"), atBottom = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 80, target = st.view + (st.current || "") + (st.loaded ? "" : ":sk"), switched = renderedFor !== target;
    renderedFor = target;
    /** @type {Part[]} */
    const parts = [];
    if (!st.loaded) parts.push({ key: "sk", html: skeletonHtml() });
    else if (st.view === "inbox") parts.push(...inboxParts());
    else {
      const working = !!s && V.statusInfo(s).key === "working";
      const last = st.items[st.items.length - 1];
      if (st.items.length && st.topNote === "more") parts.push({ key: "top", html: `<div class="top-note"><button class="link" data-older>Show earlier messages</button></div>` });
      else if (st.items.length && st.topNote === "partial") parts.push({ key: "top", html: `<div class="top-note">AXA sends the latest 50 messages of a chat; the app keeps every one it has seen since. Older history needs the hub's transcript endpoint.</div>` });
      if (!st.items.length && isCommander()) parts.push({ key: "hello", html: helloHtml() });
      else st.items.forEach((/** @type {any} */ it, /** @type {number} */ k) => parts.push({ key: `i${k}`, html: itemHtml(it, working && k === st.items.length - 1 && it.kind === "assistant") }));
      if (working && !(last && last.kind === "assistant")) parts.push({ key: "live", html: `<div class="live"><span class="spark"></span>${esc(s.doing || "Working")}…</div>` });
      if (s && V.statusInfo(s).key === "needs" && !st.answering.has(s.id)) parts.push({ key: `ask:${s.id}`, html: askHtml(s, { focus: true }) });
      else if (s && st.answering.has(s.id)) parts.push({ key: "answering", html: `<div class="live"><span class="spark"></span>Sending your answer…</div>` });
    }
    const conv = $("conv");
    patchParts(conv, parts, !switched);
    if (switched) { conv.classList.remove("dim"); anim(conv, [{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], 180); }
    const r2 = /** @type {HTMLTextAreaElement | null} */ (document.getElementById("decline-reason"));
    if (r2 && r2 !== reason) { r2.value = kept; if (!reason) r2.focus(); }
    if (st.view === "inbox") { if (switched) sc.scrollTop = 0; const f = conv.querySelector(".ask.focus"); if (f && !switched) f.scrollIntoView({ block: "nearest", behavior: motionOK() ? "smooth" : "auto" }); }
    // follow new text only when you were already at the bottom (scrolled up to read, it stays put)
    else if (switched) { sc.style.scrollBehavior = "auto"; sc.scrollTop = sc.scrollHeight; sc.style.scrollBehavior = ""; }
    else if (atBottom && sc.scrollHeight - sc.scrollTop - sc.clientHeight > 2) sc.scrollTo({ top: sc.scrollHeight, behavior: motionOK() ? "smooth" : "auto" });
    renderComposer();
  }

  // ---------- loading a conversation ----------
  let loadSeq = 0;
  async function loadItems() {
    const id = st.current, seq = ++loadSeq;
    if (!id || st.view !== "chat") { if (!id) { st.items = []; renderConv(); } return; }
    const s = session();
    let items;
    const t = await axa.get(`/api/terms/${id}/transcript?limit=${PAGE}`);
    if (t.ok && Array.isArray(t.data)) {
      st.hasTranscript = true;
      const o = st.older.get(id) || { raw: [], done: t.data.length < PAGE };
      if (!st.older.has(id)) st.older.set(id, o);
      items = V.fromTranscript([...o.raw, ...t.data]);
      st.topNote = o.done ? "" : "more";
    } else if (s && s.chat) {
      // today's hub: the chat's latest 50 messages, added to every one seen before, plus tool steps from events
      const m = await axa.get(`/api/chats/${s.chat}/messages?limit=50`);
      const all = V.mergeMessages(loadHistory(s.chat), m.ok && Array.isArray(m.data) ? m.data : []);
      saveHistory(s.chat, all);
      items = V.fromMessagesAndEvents(all, st.events, id);
      st.topNote = all.length >= 50 ? "partial" : "";
    } else { items = V.fromMessagesAndEvents([], st.events, id); st.topNote = ""; }
    if (seq !== loadSeq || id !== st.current) return;
    st.items = items;
    renderConv();
  }
  const PAGE = 200;
  /** Older history, when you scroll to the top (the proposed transcript paging). */
  let loadingOlder = false;
  async function loadOlder() {
    const id = st.current, o = id && st.older.get(id);
    if (!id || !o || o.done || loadingOlder || st.view !== "chat") return;
    loadingOlder = true;
    const first = o.raw[0] || null;
    const oldest = first ? first.at : Math.min(...st.items.map((/** @type {any} */ x) => x.at || Infinity));
    const r = isFinite(oldest) ? await axa.get(`/api/terms/${id}/transcript?limit=${PAGE}&before=${Math.floor(oldest)}`) : { ok: false };
    loadingOlder = false;
    if (id !== st.current) return;
    if (!r.ok || !Array.isArray(r.data) || !r.data.length) { o.done = true; st.topNote = ""; renderConv(true); return; }
    o.raw = [...r.data, ...o.raw];
    if (r.data.length < PAGE) o.done = true;
    // keep what you were reading where it was, with the earlier messages above it
    const sc = $("scroll"), from = sc.scrollHeight - sc.scrollTop;
    await loadItems();
    sc.style.scrollBehavior = "auto"; sc.scrollTop = sc.scrollHeight - from; sc.style.scrollBehavior = "";
  }
  /** @param {string} chat @returns {any[]} */
  function loadHistory(chat) {
    if (st.history.has(chat)) return st.history.get(chat);
    let list = [];
    try { list = JSON.parse(localStorage.getItem(`axa.chat.${chat}`) || "[]"); } catch { /* none */ }
    st.history.set(chat, Array.isArray(list) ? list : []);
    return st.history.get(chat);
  }
  /** @param {string} chat @param {any[]} list */
  function saveHistory(chat, list) {
    st.history.set(chat, list);
    // on disk: the latest 400 of each chat (texts are already clipped by the hub)
    try { localStorage.setItem(`axa.chat.${chat}`, JSON.stringify(list.slice(-400))); } catch { /* full: memory only */ }
  }

  let approvalsAt = 0;
  async function loadApprovals(force = false) {
    if (!waiting().length) { if (st.approvals.size) { st.approvals = new Map(); renderConv(); } return; }
    if (!force && Date.now() - approvalsAt < 8000) return;
    approvalsAt = Date.now();
    const r = await axa.get("/api/approvals");
    // today's hub has no such endpoint: the cards are worked out from each session's prompt alone
    const map = new Map();
    if (r.ok && Array.isArray(r.data)) for (const a of r.data) if (a && a.session) map.set(a.session, a);
    st.approvals = map;
    renderConv();
  }

  /** The panel tab for a chat: the commander's (Team by default) or the sessions' (Overview by default). @param {string | null} id */
  function tabFor(id) { const s = id ? find(id) : null; return !s || s.mode === "axa" ? st.panel.cmdTab : st.panel.sessionTab; }
  function open(/** @type {string | null} */ id) {
    if (st.selecting) axa.cancelPick();
    st.pick = null;
    st.view = "chat"; st.current = id; st.panel.tab = tabFor(id);
    st.items = []; st.itemsKey = ""; st.declining = null; st.artifact = null; st.preview = null;
    $("compose-wrap").hidden = false;
    $("conv").classList.add("dim");
    renderSide(); renderTop(); renderQueue(); renderStatus(); renderModel(); loadItems(); renderPanel(true);
    if (id) loadLine(id);
    if (id) axa.focus(id);
    $("input").focus();
  }
  function openCommander() {
    const c = V.commander(st.sessions);
    if (c) return open(c.id);
    st.view = "chat"; st.current = null; st.panel.tab = st.panel.cmdTab; st.items = []; st.itemsKey = ""; $("compose-wrap").hidden = false; renderSide(); renderTop(); renderConv(true); renderQueue(); renderStatus(); renderPanel(true);
  }
  function openInbox() {
    st.view = "inbox"; st.declining = null; st.itemsKey = "";
    const w = waiting(); st.focus = w[0] ? w[0].id : null;
    $("compose-wrap").hidden = true;
    renderSide(); renderTop(); renderConv(true); loadApprovals(true); renderPanel(true);
    /** @type {HTMLElement} */ (document.activeElement)?.blur?.();
  }

  // ---------- composer ----------
  function renderComposer() {
    const s = session(), input = /** @type {HTMLTextAreaElement} */ ($("input"));
    let note = "", disabled = !st.online;
    if (!st.online) note = "AXA isn't reachable";
    else if (s && s.alive === false) { note = "This session has ended"; disabled = true; }
    else if (s && V.statusInfo(s).key === "needs") note = "Waiting for your answer; a message now is queued until it's free";
    else if (s && s.status === "working") note = `${s.mode === "axa" ? "AXA is" : "It's"} working; a message now is queued and sent when it finishes`;
    input.disabled = disabled;
    input.placeholder = !s || s.mode === "axa" ? "Message AXA…" : `Message ${s.name}…`;
    $("compose-note").textContent = note;
    /** @type {HTMLButtonElement} */ ($("send")).disabled = disabled || st.sending || !input.value.trim();
  }
  function autosize() { const i = $("input"); i.style.height = "auto"; i.style.height = Math.min(i.scrollHeight, innerHeight * 0.4) + "px"; }

  // ---------- queued messages: sent one at a time, once the session finishes what it's doing ----------
  const busy = (/** @type {any} */ s) => !!s && s.alive !== false && ["working", "needs"].includes(V.statusInfo(s).key);
  function saveQueue() { try { localStorage.setItem("axa.queue", JSON.stringify([...st.queue.entries()])); } catch { /* ignore */ } }
  /** @param {string} id @param {string} text */
  function enqueue(id, text) { st.queue.set(id, [...(st.queue.get(id) || []), text]); saveQueue(); renderQueue(); renderStatus(); }
  function renderQueue() {
    const id = st.view === "chat" ? (st.current || (V.commander(st.sessions) || {}).id) : null;
    /** @type {string[]} */ const list = (id && st.queue.get(id)) || [];
    const s = id ? find(id) : null;
    $("queue").innerHTML = list.length ? `<div class="q-head">${busy(s) ? `<span class="spark"></span>` : ""}<span>${list.length} queued · ${s && s.alive === false ? "the session has ended; these won't be sent" : busy(s) ? "sent one by one when it finishes" : "sending…"}</span></div>`
      + list.map((t, k) => `<div class="q-item"><span class="n">${k + 1}</span><span class="t" title="${esc(t)}">${esc(t)}</span><button data-q="edit" data-k="${k}" title="Move back to the message box">Edit</button><button data-q="now" data-k="${k}" title="Send it now, while it works">Send now</button><button data-q="drop" data-k="${k}" aria-label="Remove">${I.x}</button></div>`).join("") : "";
  }
  async function flushQueues() {
    for (const [id, list] of st.queue) {
      const s = find(id);
      if (!list.length || !s || s.alive === false || busy(s) || st.flushing.has(id)) continue;
      // the hub's status lags a little behind a send: give it a moment before the next one
      if (Date.now() - (st.lastSent.get(id) || 0) < 4000) continue;
      st.flushing.add(id);
      const text = list[0];
      const r = await axa.send(id, text);
      st.flushing.delete(id);
      st.lastSent.set(id, Date.now());
      if (r.ok) {
        const rest = (st.queue.get(id) || []).slice(1);
        if (rest.length) st.queue.set(id, rest); else st.queue.delete(id);
        saveQueue();
        s.status = "working";
        if (id === st.current) { st.items = [...st.items, { kind: "user", text }]; renderConv(true); setTimeout(loadItems, 400); }
      }
      renderQueue(); renderStatus();
    }
  }

  async function send() {
    const input = /** @type {HTMLTextAreaElement} */ ($("input")), text = input.value.trim();
    if (!text || st.sending) return;
    const cur = st.current && !isCommander() ? session() : V.commander(st.sessions);
    if (cur && busy(cur)) { enqueue(cur.id, text); input.value = ""; autosize(); renderComposer(); return; }
    st.sending = true; renderComposer();
    let id = st.current;
    if (!id || isCommander()) {
      // talking to AXA: start the commander if it isn't running
      const c = V.commander(st.sessions);
      if (c) id = c.id;
      else { const r = await axa.start({ mode: "axa" }); if (!r.ok) return failSend(r.error); id = r.data.id; st.sessions = [...st.sessions.filter((/** @type {any} */ x) => x.id !== id), r.data]; st.current = id; }
    }
    st.items = [...st.items, { kind: "user", text }];
    input.value = ""; autosize(); renderConv(true);
    const r = await axa.send(id, text);
    st.sending = false;
    if (!r.ok) { failSend(r.error); input.value = text; autosize(); }
    renderComposer();
    setTimeout(loadItems, 400);
  }
  function failSend(/** @type {string} */ err) {
    st.sending = false;
    st.items = [...st.items, { kind: "system", text: `Not sent: ${err || "AXA didn't take it"}` }];
    renderConv(true);
  }

  /**
   * Answer a waiting session: approve, always, decline (with an optional reason, sent once the prompt is gone), or option n.
   * @param {string} id @param {string} act @param {string} [reason]
   */
  async function act(id, act, reason = "") {
    const s = find(id);
    if (!s || st.answering.has(id)) return;
    if (act === "decline" && st.declining !== id) { st.declining = id; renderConv(true); return; }
    if (act === "cancel") { st.declining = null; renderConv(true); return; }
    const d = AP.describe(s, st.approvals.get(id));
    const o = act === "approve" ? d.roles.approve : act === "always" ? d.roles.always : act === "decline" ? d.roles.decline : d.options.find((/** @type {any} */ x) => `n${x.n}` === act);
    if (!o) return;
    const next = st.view === "inbox" ? waiting().filter((/** @type {any} */ x) => x.id !== id)[0] : null;
    st.answering.add(id); st.errors.delete(id); st.declining = null;
    renderConv(true); renderPill();
    const r = await axa.answer(id, o.n, o.label);
    st.answering.delete(id);
    if (!r.ok) { st.errors.set(id, r.error || "Couldn't answer"); renderConv(true); renderPill(); return; }
    s.status = act === "decline" ? "ready" : "working"; s.choices = undefined;
    st.recent.unshift({ id, name: s.name, act: act === "decline" ? "decline" : act === "always" ? "always" : "approve", at: Date.now() });
    if (act === "decline" && reason.trim()) sendWhenFree(id, reason.trim());
    if (next) st.focus = next.id;
    renderConv(true); renderSide(); renderTop();
    setTimeout(loadItems, 500);
  }
  /** After "No, and tell it what to do", the session takes a message again: send the reason then. */
  async function sendWhenFree(/** @type {string} */ id, /** @type {string} */ text, tries = 6) {
    await new Promise((r) => setTimeout(r, 700));
    const r = await axa.send(id, text);
    if (!r.ok && r.status === 409 && tries > 1) return sendWhenFree(id, text, tries - 1);
    if (!r.ok) st.errors.set(id, `Declined, but the reason wasn't sent: ${r.error}`);
    if (st.current === id) loadItems();
  }

  // ---------- the right panel ----------
  const panelSession = () => (st.view === "inbox" ? find(st.focus) : session());
  function savePanel() { try { localStorage.setItem("axa.panel", JSON.stringify(st.panel)); } catch { /* ignore */ } }
  function setPanel(/** @type {boolean} */ on) {
    st.panel.open = on; savePanel();
    const p = $("panel");
    p.inert = !on;
    // it slides over the conversation; the conversation makes room once, while the panel covers that strip
    if (on) { p.classList.add("open"); afterSlide(p, () => { if (st.panel.open) { document.body.classList.add("panel-col"); p.classList.add("docked"); } }); }
    else { document.body.classList.remove("panel-col"); p.classList.remove("docked", "open"); }
    $("panel-btn").setAttribute("aria-pressed", String(on));
    $("panel-btn").title = on ? "Hide the side panel (Ctrl+.)" : "Show the side panel (Ctrl+.)";
    if (on) { renderPanel(true); requestAnimationFrame(moveTabInd); }
  }
  /** The tabs' sliding underline. */
  function moveTabInd() {
    const tabs = $("tabs"), on = /** @type {HTMLElement | null} */ (tabs.querySelector("button.on"));
    let ind = /** @type {HTMLElement | null} */ (tabs.querySelector(".ind"));
    if (!ind) { ind = document.createElement("span"); ind.className = "ind"; tabs.append(ind); }
    if (!on) { ind.style.width = "0"; return; }
    ind.style.width = `${on.offsetWidth - 12}px`;
    ind.style.transform = `translateX(${on.offsetLeft + 6}px)`;
  }
  /** The theme switch's sliding thumb. */
  function moveSegInd() {
    const seg = $("theme"), on = /** @type {HTMLElement | null} */ (seg.querySelector("button.on"));
    let ind = /** @type {HTMLElement | null} */ (seg.querySelector(".ind"));
    if (!ind) { ind = document.createElement("span"); ind.className = "ind"; seg.prepend(ind); }
    if (!on || !on.offsetWidth) return;
    ind.style.width = `${on.offsetWidth}px`;
    ind.style.transform = `translateX(${on.offsetLeft - 2}px)`;
  }
  function applyWidth() {
    const max = Math.max(360, innerWidth - (document.body.classList.contains("side-hidden") ? 0 : 268) - 420);
    st.panel.width = Math.round(Math.min(Math.max(st.panel.width || 540, 340), max));
    document.body.style.setProperty("--panel-w", `${st.panel.width}px`);
  }

  let panelSeq = 0, panelFor = "";
  /** @param {boolean} [force] */
  async function renderPanel(force = false) {
    if (!st.panel.open) return;
    const s = panelSession(), tab = st.panel.tab, body = $("panel-body");
    document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", /** @type {HTMLElement} */ (b).dataset.tab === tab));
    moveTabInd();
    const key = `${s ? s.id : ""}:${tab}`;
    if (force || key !== panelFor) { panelFor = key; if (force) loadCounts(s); }
    const seq = ++panelSeq;
    const live = () => seq === panelSeq && panelSession() === s && st.panel.tab === tab;
    /** @param {string} html @param {boolean} [flush] */
    const put = (html, flush = false) => { if (!live()) return; body.classList.toggle("flush", flush); body.innerHTML = html; };
    if (!s && tab !== "team") return put(st.view === "inbox" ? emptyState(I.inbox, "Nothing selected", "Pick a request in the list to see that session's details here.") : emptyState(I.list, "No session yet", "Start a chat with AXA, or open a session from Recents, to see its details here."));
    try {
      await /** @type {any} */ (PANEL)[tab](s, put, live);
    } catch (e) { put(emptyState(I.info, "Couldn't show this", String(/** @type {any} */ (e).message || e))); }
  }

  async function loadCounts(/** @type {any} */ s) {
    if (!s) { st.counts = { team: teamCount() }; paintCounts(); return; }
    const id = s.id;
    const [d, im, ar, pv] = await Promise.all([axa.get(`/api/terms/${id}/diff`), axa.get(`/api/terms/${id}/images`), axa.get(`/api/terms/${id}/artifacts`), axa.get(`/api/terms/${id}/previews`)]);
    if (panelSession() !== s) return;
    st.counts = {
      changes: d.ok ? DF.parse(String(d.data.diff || "")).length : 0,
      screenshots: im.ok && Array.isArray(im.data) ? im.data.length : 0,
      artifacts: ar.ok && Array.isArray(ar.data) ? ar.data.length : 0,
      previews: pv.ok && Array.isArray(pv.data) ? pv.data.length : 0,
      team: teamCount(),
    };
    paintCounts();
  }
  function paintCounts() {
    document.querySelectorAll("#tabs button").forEach((b) => { const n = /** @type {HTMLElement} */ (b).querySelector(".n"); if (n) n.textContent = st.counts[/** @type {HTMLElement} */ (b).dataset.tab || ""] || ""; });
  }

  const STEP_MARK = { done: I.check, failed: I.x, doing: "", waiting: "", todo: "" };
  const CHECK_MARK = { pass: I.check, fail: I.x, running: "", skipped: '<svg viewBox="0 0 20 20"><path d="M6 10h8"/></svg>' };
  const fileRow = (/** @type {any} */ f) => `<li><button data-goto-file="${esc(f.path)}" title="${esc(f.path)}"><span class="st ${esc(f.status || "modified")}">${esc((f.status || "modified")[0].toUpperCase())}</span><span class="p">${esc(f.path)}</span><span class="pm"><span class="a">+${f.added || 0}</span><span class="d">−${f.removed || 0}</span></span></button></li>`;

  /** @type {Record<string, (s: any, put: (html: string, flush?: boolean) => void, live: () => boolean) => Promise<void>>} */
  const PANEL = {
    async overview(s, put) {
      const [o, d, u] = await Promise.all([axa.get(`/api/terms/${s.id}/overview`), axa.get(`/api/terms/${s.id}/diff`), axa.get("/api/usage")]);
      const mine = u.ok ? (u.data.sessions || []).find((/** @type {any} */ x) => x.id === s.id) : null;
      // today's hub: build what it can from the session, its diff and usage
      const firstAsk = st.current === s.id ? (st.items.find((/** @type {any} */ i) => i.kind === "user") || {}).text : "";
      const ov = o.ok && o.data ? o.data : { goal: firstAsk || "", steps: [], checks: [], files: d.ok ? DF.parse(String(d.data.diff || "")).map((/** @type {any} */ f) => ({ path: f.path, status: f.status, added: f.added, removed: f.removed })) : [] };
      const tokens = ov.tokens ?? (mine && mine.tokens), cost = ov.cost ?? (mine && mine.cost);
      const i = V.statusInfo(s);
      const steps = ov.steps || [], done = steps.filter((/** @type {any} */ x) => x.state === "done").length;
      const files = ov.files || [], t = files.reduce((/** @type {any} */ a, /** @type {any} */ f) => ({ a: a.a + (f.added || 0), d: a.d + (f.removed || 0) }), { a: 0, d: 0 });
      const checks = ov.checks || [];
      const passed = checks.filter((/** @type {any} */ c) => c.state === "pass").length, failed = checks.filter((/** @type {any} */ c) => c.state === "fail").length;
      put(`<div class="card ov-status"><span class="dot ${i.key}"></span><div><b>${esc(i.label)}</b>${s.doing && i.key !== "done" ? `<div class="panel-note tight">${esc(String(s.doing).replace(/^needs approval · /, "Waiting to run: "))}</div>` : ""}</div><div class="meta">${ov.branch ? `${esc(ov.branch)}<br>` : ""}started ${esc(ago(ov.started || s.created))}</div></div>
<section class="sec"><h4 class="sec-h">Goal</h4>${ov.goal ? `<p class="ov-goal">${esc(ov.goal)}</p>` : `<p class="panel-note">${s.mode === "axa" ? "The commander has no goal of its own; it runs the others." : "Its goal shows here once the session has one."}</p>`}</section>
<section class="sec"><h4 class="sec-h">Progress${steps.length ? `<span>${done} of ${steps.length} steps</span>` : ""}</h4>${steps.length ? `<div class="meter"><i data-w="${Math.round((100 * done) / steps.length)}"></i></div><ol class="plan">${steps.map((/** @type {any} */ x) => `<li class="${esc(x.state)}"><span class="mk">${/** @type {any} */ (STEP_MARK)[x.state] || ""}</span><span>${esc(x.text)}${x.state === "waiting" ? "<em>needs you</em>" : x.state === "failed" ? "<em>failed</em>" : ""}</span></li>`).join("")}</ol>` : `<p class="panel-note">No plan yet. When the session writes a to-do list, its steps and how far it got show here.</p>`}</section>
<section class="sec"><h4 class="sec-h">Files touched${files.length ? `<span>${files.length} · <span class="pm"><span class="a">+${t.a}</span><span class="d">−${t.d}</span></span></span>` : ""}</h4>${files.length ? `<ul class="flist">${files.map(fileRow).join("")}</ul>` : `<p class="panel-note">Nothing changed yet.</p>`}</section>
<section class="sec"><h4 class="sec-h">Checks${checks.length ? `<span>${passed} passed${failed ? ` · ${failed} failed` : ""}</span>` : ""}</h4>${checks.length ? `<ul class="checks">${checks.map((/** @type {any} */ c) => `<li class="card ${esc(c.state)}"><span class="ic">${/** @type {any} */ (CHECK_MARK)[c.state] || ""}</span>${esc(c.name)}${c.detail ? `<small>${esc(c.detail)}</small>` : ""}</li>`).join("")}</ul>` : `<p class="panel-note">Typecheck, lint, tests and builds the session runs show here, passed or failed.</p>`}</section>
<section class="sec"><h4 class="sec-h">Usage</h4><div class="kv"><div class="card"><b>${tokens != null ? Number(tokens).toLocaleString() : "–"}</b><span>tokens</span></div><div class="card"><b>${cost != null ? `$${Number(cost).toFixed(2)}` : "–"}</b><span>cost (estimate)</span></div></div></section>`);
      sizeBars();
    },

    async changes(s, put) {
      const r = await axa.get(`/api/terms/${s.id}/diff`);
      if (!r.ok) return put(emptyState(I.diff, "Couldn't read the changes", r.error || ""));
      const files = DF.parse(String(r.data.diff || ""));
      if (!files.length) return put(emptyState(I.diff, "No changes yet", r.data.error || "When this session edits files in its folder or worktree, the diff shows here: every file with its added and removed lines, side by side or unified."));
      const t = DF.totals(files), split = st.diffMode === "split";
      const bar = `<div class="chg-bar"><span class="sum"><b>${t.files}</b> file${t.files > 1 ? "s" : ""} · <span class="pm"><span class="a">+${t.added}</span><span class="d">−${t.removed}</span></span></span><span class="sp"></span><div class="seg" id="diff-mode"><button data-mode="unified" class="${split ? "" : "on"}">Unified</button><button data-mode="split" class="${split ? "on" : ""}">Split</button></div><button class="btn ghost sm" id="diff-fold">${files.every((/** @type {any} */ f) => st.collapsed.has(f.path)) ? "Expand all" : "Collapse all"}</button></div>`;
      const list = `<div class="chg-files"><ul class="flist">${files.map(fileRow).join("")}</ul></div>`;
      const blocks = files.map((/** @type {any} */ f) => {
        const lang = DF.langOf(f.path), squares = 5, tot = f.added + f.removed || 1, na = Math.round((squares * f.added) / tot);
        const bars = `<span class="bars">${Array.from({ length: squares }, (_, k) => `<i class="${k < na ? "a" : f.removed && k >= na ? "d" : ""}"></i>`).join("")}</span>`;
        let rows = "", n = 0;
        for (const h of f.hunks) {
          rows += `<tr class="hunk"><td colspan="4">@@ ${esc(h.header || "")}</td></tr>`;
          if (split) {
            for (const row of DF.sideBySide(h)) {
              if (++n > 800) break;
              const side = (/** @type {any} */ l, /** @type {string} */ which) => (l ? `<td class="no ${l.t === "ctx" ? "" : l.t}">${which === "l" ? l.old : l.new}</td><td class="code ${l.t === "ctx" ? "" : l.t}">${DF.highlight(l.text, lang) || " "}</td>` : `<td class="no nil"></td><td class="code nil"></td>`);
              rows += `<tr>${side(row.left, "l")}${side(row.right, "r")}</tr>`;
            }
          } else {
            for (const l of h.lines) {
              if (++n > 800) break;
              rows += `<tr class="${l.t === "ctx" ? "" : l.t}"><td class="no">${l.old ?? ""}</td><td class="no">${l.new ?? ""}</td><td class="sg">${l.t === "add" ? "+" : l.t === "del" ? "−" : ""}</td><td class="code">${DF.highlight(l.text, lang) || " "}</td></tr>`;
            }
          }
        }
        const more = n > 800 ? `<div class="panel-note pad">Long file: the first 800 lines are shown.</div>` : "";
        const content = f.binary ? `<div class="panel-note pad">Binary file, not shown.</div>` : `<table class="dtable ${split ? "split" : "unified"}">${split ? '<colgroup><col class="c-no"><col><col class="c-no"><col></colgroup>' : '<colgroup><col class="c-no"><col class="c-no"><col class="c-sg"><col></colgroup>'}${rows}</table>${more}`;
        return `<details class="dfile" data-file="${esc(f.path)}"${st.collapsed.has(f.path) ? "" : " open"}><summary>${I.chev}<span class="st ${f.status}">${f.status[0].toUpperCase()}</span><span class="p">${esc(f.oldPath !== f.path ? `${f.oldPath} → ${f.path}` : f.path)}</span><span class="pm"><span class="a">+${f.added}</span><span class="d">−${f.removed}</span></span>${bars}</summary>${content}</details>`;
      }).join("");
      put(bar + list + blocks, true);
    },

    async screenshots(s, put) {
      const r = await axa.get(`/api/terms/${s.id}/images`);
      const list = r.ok && Array.isArray(r.data) ? r.data.filter((/** @type {any} */ x) => x && typeof x.path === "string") : [];
      if (!list.length) return put(emptyState(I.image, "No screenshots yet", "Images this session saves (for example in a shots/ folder) or puts in its replies show here. Click one to enlarge it, or compare a before and an after side by side.", r.ok ? "" : "Needs the hub's GET /api/terms/:id/images (proposed)"));
      gallery = list.map((/** @type {any} */ x) => ({ ...x, src: fileUrl(s.id, x.path) }));
      const pairs = pairsOf(gallery);
      put(`<div class="gal-bar"><span class="sum">${list.length} image${list.length > 1 ? "s" : ""}${pairs.length ? ` · ${pairs.length} before/after` : ""}</span></div>`
        + pairs.map((p, k) => `<div class="card pair-card"><div class="thumbs"><img src="${esc(p.before.src)}" alt=""><img src="${esc(p.after.src)}" alt=""></div><div class="t"><b>${esc(p.title)}</b><span>Before and after</span></div><button class="btn sm" data-compare="${k}">${I.compare}Compare</button></div>`).join("")
        + `<div class="gallery">${gallery.map((x, k) => `<button class="shot" data-shot="${k}" title="${esc(x.rel || x.path)}"><div class="img${x.h > x.w * 1.2 ? " tall" : ""}"><img src="${esc(x.src)}" alt="${esc(x.caption || x.name)}" loading="lazy"></div><div class="cap"><b>${x.side ? `<span class="tag ${esc(x.side)}">${esc(x.side)}</span>` : ""}${esc(x.caption || x.name)}</b><span>${esc(x.rel || x.name)} · ${esc(ago(x.at))}</span></div></button>`).join("")}</div>`);
    },

    async artifacts(s, put) {
      const r = await axa.get(`/api/terms/${s.id}/artifacts`);
      const list = r.ok && Array.isArray(r.data) ? r.data.filter((/** @type {any} */ x) => x && typeof x.path === "string") : [];
      if (!list.length) return put(emptyState(I.file, "No artifacts yet", "Files this session produces (reports, docs, HTML pages, PDFs, installers) show here, with a preview for images, Markdown and HTML, and a button to open their folder.", r.ok ? "" : "Needs the hub's GET /api/terms/:id/artifacts (proposed)"));
      const a = st.artifact && list.find((/** @type {any} */ x) => x.path === st.artifact);
      if (!a) {
        return put(`<ul class="alist">${list.map((/** @type {any} */ x) => { const k = kindOf(x); return `<li><button data-artifact="${esc(x.path)}"><span class="ficon ${k}">${esc(extOf(x.path) || k)}</span><span class="t"><b>${esc(x.name || x.path)}</b><span>${esc(x.note ? `${x.note} · ` : "")}${esc(x.rel || tilde(x.path))}</span></span><span class="m">${esc(bytes(x.bytes))}<br>${esc(ago(x.at))}</span></button></li>`; }).join("")}</ul>`);
      }
      const k = kindOf(a), src = fileUrl(s.id, a.path);
      const bar = `<div class="pv-bar"><button class="icon-btn" data-artifact-back title="All artifacts">${I.back}</button><div class="t"><b>${esc(a.name)}</b><span>${esc(a.rel || tilde(a.path))} · ${esc(bytes(a.bytes))}</span></div>${k === "image" ? `<button class="icon-btn" data-zoom="${esc(src)}" data-cap="${esc(a.name)}" title="Enlarge">${I.image}</button>` : ""}<button class="btn sm" data-reveal="${esc(a.path)}" title="Show it in its folder">${I.folder}Open folder</button></div>`;
      if (k === "image") return put(`${bar}<div class="pv-body img"><img src="${esc(src)}" alt="" data-zoom="${esc(src)}" data-cap="${esc(a.name)}"></div>`, true);
      if (k === "html" || k === "pdf") return put(`${bar}<iframe class="frame" src="${esc(src)}" title="${esc(a.name)}"></iframe>`, true);
      if (k === "markdown" || k === "text") {
        const t = await axa.text(s.id, a.path);
        return put(`${bar}<div class="pv-body pad">${!t.ok ? `<p class="panel-note">${esc(t.error || "Couldn't read it")}</p>` : k === "markdown" ? `<div class="md">${MD.render(t.data)}</div>` : `<pre class="screen">${esc(t.data)}</pre>`}</div>`, true);
      }
      put(`${bar}${emptyState(I.file, `No preview for .${extOf(a.path)} files`, "Open its folder to use it. AXA never runs or installs what a session produced.")}`, true);
    },

    async previews(s, put) {
      const r = await axa.get(`/api/terms/${s.id}/previews`);
      const list = r.ok && Array.isArray(r.data) ? r.data.filter((/** @type {any} */ x) => x && LOOPBACK.test(String(x.url))) : [];
      if (!list.length) return put(emptyState(I.globe, "Nothing running", "When this session starts a dev server or another local page (for example localhost:3320), it shows here live: it reloads when the session changes files, and Select lets you click an element and ask for a change.", r.ok ? "" : "Needs the hub's GET /api/terms/:id/previews"));
      const cur = list.find((/** @type {any} */ x) => x.url === st.preview) || list[0];
      // (the same page stays loaded when the list refreshes: only a different page reloads the frame)
      const frame = /** @type {HTMLIFrameElement | null} */ (document.getElementById("preview-frame"));
      if (frame && st.preview === cur.url && frame.dataset.session === s.id && frame.dataset.url === cur.url) { paintPreviewBar(); return; }
      st.preview = cur.url;
      const phone = st.previewWidth === "phone";
      put(`<div class="urlbar"><div class="url" title="${esc(cur.title || "")}"><span class="dot done"></span>${esc(cur.url)}</div>${list.length > 1 ? `<select id="preview-pick" aria-label="Which page">${list.map((/** @type {any} */ x) => `<option value="${esc(x.url)}"${x.url === cur.url ? " selected" : ""}>${esc(x.title || x.url)}</option>`).join("")}</select>` : ""}<div class="seg sm" id="preview-width" role="group" aria-label="Width"><button data-width="desktop" class="${phone ? "" : "on"}" title="Desktop width">${I.monitor}</button><button data-width="phone" class="${phone ? "on" : ""}" title="Phone width (390 px)">${I.phone}</button></div><button class="btn sm" id="preview-select" aria-pressed="false" title="Click an element in the page to ask for a change (Esc to stop)">${I.cursor}Select</button><button class="icon-btn" id="preview-reload" title="Reload">${I.reload}</button><button class="icon-btn" data-external="${esc(cur.url)}" title="Open in your browser">${I.external}</button></div><div class="frame-wrap${phone ? " phone" : ""}"><iframe class="frame" id="preview-frame" data-session="${esc(s.id)}" data-url="${esc(cur.url)}" src="${esc(cur.url)}" title="${esc(cur.title || cur.url)}"></iframe><div class="pick-hint" id="pick-hint" hidden>Click an element to pick it · Esc to stop</div></div><div id="pick-card" class="pick-card" hidden></div>`, true);
      paintPreviewBar(); renderPickCard();
    },

    async team(_s, put) {
      loadTeamData();
      const html = teamHtml();
      const body = $("panel-body"), prev = body.querySelector(".team");
      if (prev && prev.getAttribute("data-html") === String(hashOf(html))) return; // nothing changed
      const before = prev && motionOK() ? new Map([...body.querySelectorAll("[data-team-row]")].map((el) => [/** @type {HTMLElement} */ (el).dataset.teamRow, { top: el.getBoundingClientRect().top, key: /** @type {HTMLElement} */ (el).dataset.k }])) : null;
      const scroll = body.scrollTop;
      put(`<div class="team" data-html="${hashOf(html)}">${html}</div>`);
      body.scrollTop = scroll;
      if (!before) return;
      // rows glide to their new place (FLIP); a row whose status changed flashes once
      for (const el of /** @type {NodeListOf<HTMLElement>} */ (body.querySelectorAll("[data-team-row]"))) {
        const b = before.get(el.dataset.teamRow);
        if (!b) { el.classList.add("enter"); continue; }
        if (b.key !== el.dataset.k) el.classList.add("changed");
        const dy = b.top - el.getBoundingClientRect().top;
        if (Math.abs(dy) > 1) el.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 240, easing: "cubic-bezier(.2,.8,.2,1)" });
      }
    },

    async terminal(s, put) {
      const r = await axa.get(`/api/terms/${s.id}/screen?lines=60`);
      if (!r.ok) return put(emptyState(I.term, "Couldn't read its terminal", r.error || ""));
      put(`<div class="term-bar"><span class="badge">${I.lock}Watch only</span><span>What its terminal shows now; refreshes every 2 seconds.</span></div><pre class="screen">${esc(r.data.screen || "")}</pre>`);
    },

    async usage(s, put) {
      const r = await axa.get("/api/usage");
      if (!r.ok) return put(emptyState(I.chart, "Couldn't read usage", r.error || ""));
      const all = (r.data.sessions || []).slice().sort((/** @type {any} */ a, /** @type {any} */ b) => (b.cost || 0) - (a.cost || 0));
      const mine = all.find((/** @type {any} */ x) => x.id === s.id);
      const top = Math.max(0.01, ...all.map((/** @type {any} */ x) => x.cost || 0));
      const limits = V.limitsOf(r.data, st.line.get(s.id) || [...st.line.values()][0] || null).map((/** @type {any} */ x) => ({ label: x.label, used: x.used, resets: resetText(x.resets).replace(/^, resets /, "") }));
      put(`<section class="sec"><h4 class="sec-h">This session</h4><div class="kv"><div class="card"><b>${mine ? Number(mine.tokens || 0).toLocaleString() : "–"}</b><span>tokens${mine && mine.model ? ` · ${esc(mine.model)}` : ""}</span></div><div class="card"><b>${mine ? `$${Number(mine.cost || 0).toFixed(2)}` : "–"}</b><span>cost (estimate)</span></div></div></section>
<section class="sec"><h4 class="sec-h">Limits</h4>${limits.length ? `<div class="card limits">${limits.map((/** @type {any} */ l) => `<div><div class="lh"><b>${esc(l.label)}</b><span>${Math.round((l.used || 0) * 100)}% used · resets ${esc(l.resets || "")}</span></div><div class="meter${(l.used || 0) > 0.8 ? " warn" : ""}"><i data-w="${Math.round((l.used || 0) * 100)}"></i></div></div>`).join("")}</div>` : `<p class="panel-note">${esc(r.data.limits_text || "No limit data.")}</p>`}</section>
<section class="sec"><h4 class="sec-h">All sessions<span>$${Number(r.data.total_cost || 0).toFixed(2)} total (estimate)</span></h4><table class="utable"><tbody>${all.map((/** @type {any} */ x) => `<tr class="${x.id === s.id ? "mine" : ""}"><td>${esc(x.name || x.id)}<span class="ub" data-w="${Math.round((100 * (x.cost || 0)) / top)}"></span></td><td>${Number(x.tokens || 0).toLocaleString()}</td><td>$${Number(x.cost || 0).toFixed(2)}</td></tr>`).join("")}</tbody></table></section>`);
      sizeBars();
    },
  };
  // ---------- the team overview ----------
  const hashOf = (/** @type {string} */ t) => { let h = 0; for (let k = 0; k < t.length; k++) h = (h * 31 + t.charCodeAt(k)) | 0; return h; };
  function teamCount() { const n = st.sessions.filter((/** @type {any} */ x) => ["working", "needs"].includes(V.teamKey(x))).length; return n || ""; }
  let teamDataAt = 0;
  /** Goals (from each session's overview, at most once a minute each) and handoffs: loaded in the background. */
  async function loadTeamData() {
    if (Date.now() - teamDataAt < 4000) return;
    teamDataAt = Date.now();
    const l = await axa.get("/api/chains");
    if (l.ok && Array.isArray(l.data)) st.links = l.data;
    const due = st.sessions.filter((/** @type {any} */ x) => x.alive !== false && x.mode !== "axa" && Date.now() - ((st.goals.get(x.id) || {}).at || 0) > 60_000).slice(0, 6);
    await Promise.all(due.map(async (/** @type {any} */ x) => {
      const r = await axa.get(`/api/terms/${x.id}/overview`);
      const o = r.ok && r.data ? r.data : {};
      const steps = Array.isArray(o.steps) ? o.steps : [];
      st.goals.set(x.id, { goal: String(o.goal || ""), done: steps.filter((/** @type {any} */ y) => y.state === "done").length, total: steps.length, at: Date.now() });
    }));
    if (st.panel.open && st.panel.tab === "team") renderPanel();
  }
  function teamHtml() {
    const projects = [...new Set(st.sessions.map((/** @type {any} */ x) => V.projectOf(x, st.projects)).filter(Boolean))].sort();
    if (st.teamProject && !projects.includes(st.teamProject)) st.teamProject = "";
    const { groups, counts } = V.teamGroups(st.sessions, { project: st.teamProject || null, projects: st.projects });
    const usage = st.usage && Array.isArray(st.usage.sessions) ? st.usage.sessions : [];
    const now = Date.now();
    const head = `<div class="tm-head"><div class="tm-counts">${esc(counts || "No sessions yet")}</div>${projects.length > 1 ? `<select id="team-project" aria-label="Filter by project"><option value="">All projects</option>${projects.map((p) => `<option value="${esc(p)}"${p === st.teamProject ? " selected" : ""}>${esc(p)}</option>`).join("")}</select>` : ""}</div>`;
    const links = st.links.filter((/** @type {any} */ l) => l && l.from && l.to);
    const linkOut = new Map(links.map((/** @type {any} */ l) => [l.from, l]));
    const row = (/** @type {any} */ x) => {
      const key = V.teamKey(x, now), info = V.statusInfo(x), g = st.goals.get(x.id), mo = modelOf(x);
      const u = usage.find((/** @type {any} */ y) => y.id === x.id) || {};
      const tok = V.tokensToday(x), totalTok = (x.usage && x.usage.tokens) || u.tokens || 0, cost = (x.usage && x.usage.cost) ?? u.cost;
      const costToday = cost != null && totalTok ? (cost * tok) / totalTok : null;
      const label = key === "idle" ? "Idle" : key === "exited" ? "Ended" : info.label;
      const now1 = key === "working" ? String(x.doing || "Working").replace(/^needs approval · /, "Waiting to run: ") : key === "needs" ? String(x.doing || "Waiting for you").replace(/^needs approval · /, "Waiting to run: ") : x.error || String(x.last_report || "").split("\n")[0] || label;
      const since = key === "working" ? x.last_event_at || x.turn_start : key === "needs" ? x.wait_since || x.last_event_at : x.last_event_at;
      const out = linkOut.get(x.id);
      const helpers = Array.isArray(x.helpers) ? x.helpers.slice(-6) : [];
      // room for tickets (axa/tickets defines the fields in docs/tickets/DESIGN.md): { id, title, status } each
      const tickets = Array.isArray(x.tickets) ? x.tickets.filter((/** @type {any} */ k) => k && (k.id || k.title)).slice(0, 8) : [];
      return `<li class="tm-item" data-team-row="${esc(x.id)}" data-k="${key}"><button class="tm-row k-${key}" data-open="${esc(x.id)}" title="${esc(x.last_report ? `Last report: ${String(x.last_report).slice(0, 600)}` : `Open ${x.name}`)}">
<span class="dot ${info.key === "exited" ? "exited" : key === "idle" ? "idle" : info.key}"></span>
<span class="tm-main"><span class="tm-name"><b>${esc(x.mode === "axa" ? "AXA (commander)" : x.name || x.id)}</b><span class="tm-proj">${esc(V.projectOf(x, st.projects) || "")}</span>${out ? `<span class="tm-link" title="${esc(out.text || "")}">→ ${esc(out.to_name || out.to)}</span>` : ""}</span>
<span class="tm-now">${esc(now1)}</span>
${g && g.goal ? `<span class="tm-goal" title="${esc(g.goal)}"><span class="t">${esc(g.goal)}</span>${g.total ? `<span class="tm-prog"><i data-w="${Math.round((100 * g.done) / g.total)}"></i></span><span class="n">${g.done}/${g.total}</span>` : ""}</span>` : ""}</span>
<span class="tm-side"><span class="tm-el" title="${key === "working" ? "On this step for" : "Since"}">${since ? esc(V.dur(now - since)) : ""}</span>${mo.model ? `<span>${esc(mo.model.name)}</span>` : ""}<span title="Today: tokens and estimated cost">${tok ? `${esc(kTok(tok))}${costToday != null ? ` · $${costToday.toFixed(2)}` : ""}` : cost != null ? `$${Number(cost).toFixed(2)}` : ""}</span></span></button>
${tickets.length ? `<div class="tm-tickets"><span class="tk-h">Tickets</span><ul>${tickets.map((/** @type {any} */ k) => `<li class="tk-${esc(String(k.status || "open").toLowerCase().replace(/[^a-z]+/g, "-"))}"><code>${esc(String(k.id || ""))}</code><span class="t">${esc(String(k.title || ""))}</span><span class="s">${esc(String(k.status || "open"))}</span></li>`).join("")}</ul></div>` : ""}
${helpers.length ? `<ul class="tm-helpers">${helpers.map((/** @type {any} */ h) => `<li class="${h.status === "running" ? "run" : "fin"}"><span class="dot ${h.status === "running" ? "working" : "done"}"></span><b>${esc(String(h.type || "helper").split(":").pop())}</b><span class="d">${esc(h.desc || "")}</span><span class="s">${h.status === "running" ? `running ${esc(V.dur(now - (h.start || now)))}` : esc(h.status || "done")}</span></li>`).join("")}</ul>` : ""}</li>`;
    };
    const body = groups.map((/** @type {any} */ gr) => `<section class="tm-group"><h4 class="sec-h">${esc(gr.label)}<span>${gr.sessions.length}</span></h4><ul class="tm-list">${gr.sessions.map(row).join("")}</ul></section>`).join("");
    const hand = links.length ? `<section class="tm-group"><h4 class="sec-h">Handoffs<span>${links.length}</span></h4><ul class="tm-links">${links.map((/** @type {any} */ l) => `<li><button data-open="${esc(l.from)}">${esc(l.from_name || l.from)}</button><span class="arr">→</span><button data-open="${esc(l.to)}">${esc(l.to_name || l.to)}</button><span class="t">${esc(String(l.text || "").slice(0, 140))}</span></li>`).join("")}</ul></section>` : "";
    return head + (body || `<p class="panel-note">${st.teamProject ? "No sessions in this project." : "No sessions yet. Ask AXA to start one."}</p>`) + hand;
  }

  // ---------- previews: width, Select (click-to-edit), reload on change ----------
  function paintPreviewBar() {
    const b = document.getElementById("preview-select"), h = document.getElementById("pick-hint");
    if (b) { b.setAttribute("aria-pressed", String(st.selecting)); b.classList.toggle("on", st.selecting); }
    if (h) h.hidden = !st.selecting;
  }
  async function startPick() {
    const f = /** @type {HTMLIFrameElement | null} */ (document.getElementById("preview-frame")), s = panelSession();
    if (!f || !s) return;
    if (st.selecting) { axa.cancelPick(); return; }
    st.selecting = true; st.pick = null; renderPickCard(); paintPreviewBar();
    const r = f.getBoundingClientRect();
    const res = await axa.pick({ url: f.dataset.url || st.preview, rect: { x: r.left, y: r.top, width: r.width, height: r.height } });
    st.selecting = false; paintPreviewBar();
    if (!res || !res.ok) { if (res && res.error && !res.cancelled) { st.pick = { session: s.id, error: res.error }; renderPickCard(); } return; }
    st.pick = { session: s.id, ...res.data };
    renderPickCard();
    /** @type {HTMLTextAreaElement | null} */ (document.querySelector("#pick-card textarea"))?.focus();
  }
  function renderPickCard() {
    const el = document.getElementById("pick-card");
    if (!el) return;
    const p = st.pick, s = p && find(p.session);
    el.hidden = !p || !s || panelSession() !== s;
    if (el.hidden) { el.innerHTML = ""; return; }
    if (p.error) { el.innerHTML = `<div class="pc-head"><b>Couldn't pick</b><span class="sp"></span><button class="icon-btn" data-pick-close title="Close">${I.x}</button></div><p class="panel-note">${esc(p.error)}</p>`; return; }
    const r = p.rect || {};
    el.innerHTML = `<div class="pc-head">${I.cursor}<b>${esc(`<${p.tag}>`)}</b><span class="pc-sel" title="${esc(p.selector)}">${esc(p.selector)}</span><span class="sp"></span><button class="icon-btn" data-pick-close title="Cancel (Esc)">${I.x}</button></div>
<div class="pc-body">${p.image ? `<img class="pc-img" src="${esc(p.image)}" alt="The picked element">` : ""}<dl class="pc-ref">${p.text ? `<dt>Text</dt><dd>${esc(p.text)}</dd>` : ""}${p.role ? `<dt>Role</dt><dd>${esc(p.role)}</dd>` : ""}<dt>Box</dt><dd>${Math.round(r.width)}×${Math.round(r.height)} at ${Math.round(r.x)}, ${Math.round(r.y)}${p.viewport ? ` · ${Math.round(p.viewport.width)} px wide` : ""}</dd><dt>Page</dt><dd>${esc(p.url)}</dd></dl></div>
<form class="pc-form" id="pick-form"><textarea rows="2" placeholder="What should change? For example: make this bigger" aria-label="What should change"></textarea><div class="pc-actions"><span class="panel-note tight">Sent to ${esc(s.mode === "axa" ? "AXA" : s.name)} with the element's selector, text, box${p.file ? " and a screenshot of it" : ""}.</span><button type="submit" class="btn sm primary">Send</button></div></form>`;
  }
  async function sendPick(/** @type {string} */ request) {
    const p = st.pick, s = p && find(p.session);
    if (!p || !s) return;
    const text = V.pickMessage(p, request, p.file || "");
    st.pick = null; renderPickCard();
    if (busy(s)) { enqueue(s.id, text); return; }
    const r = await axa.send(s.id, text);
    if (!r.ok) enqueue(s.id, text);
    if (st.current === s.id) loadItems();
  }
  /** @type {any} */ let reloadTimer = null;
  /** The session changed files: reload its preview (dev servers with hot reload do it themselves; plain pages need this). */
  function reloadPreviewSoon(/** @type {string} */ id) {
    const s = panelSession();
    if (!st.panel.open || st.panel.tab !== "previews" || !s || s.id !== id || st.selecting) return;
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => { const f = /** @type {HTMLIFrameElement | null} */ (document.getElementById("preview-frame")); if (f && !st.selecting) f.src = String(f.dataset.url || f.src); }, 900);
  }
  /** The hub's named events: new transcript items, and changed files or previews. @param {any} e */
  function onStream(e) {
    const id = String(e.session || "");
    if (e.stream === "transcript") {
      if (id === st.current && st.view === "chat") loadItems();
      const items = Array.isArray(e.items) ? e.items : [];
      if (items.some((/** @type {any} */ i) => i && i.type === "tool" && /^(Write|Edit|MultiEdit|NotebookEdit)$/.test(i.tool))) reloadPreviewSoon(id);
    } else if (e.stream === "files") {
      const s = panelSession();
      if (s && s.id === id) { loadCounts(s); if (st.panel.open && ["screenshots", "artifacts", "previews"].includes(st.panel.tab) && !st.artifact) renderPanel(); }
    }
  }

  // widths come from data-w (no inline styles: the page's CSP allows only its own stylesheet)
  function sizeBars() { document.querySelectorAll("#panel-body [data-w]").forEach((el) => { /** @type {HTMLElement} */ (el).style.width = `${Math.min(100, Number(/** @type {HTMLElement} */ (el).dataset.w) || 0)}%`; }); }
  const extOf = (/** @type {string} */ p) => ((/\.([A-Za-z0-9]{1,6})$/.exec(p) || [])[1] || "").toLowerCase();
  function kindOf(/** @type {any} */ a) {
    const e = extOf(a.path);
    if (["png", "jpg", "jpeg", "gif", "webp", "svg"].includes(e)) return "image";
    if (["html", "htm"].includes(e)) return "html";
    if (e === "md") return "markdown";
    if (["txt", "log", "csv", "json"].includes(e)) return "text";
    if (e === "pdf") return "pdf";
    if (["tgz", "zip", "exe", "msi", "dmg", "deb", "appimage", "gz", "whl", "apk"].includes(e)) return "package";
    return a.kind || "file";
  }

  // ---------- screenshots: pairs and the lightbox ----------
  /** @type {any[]} */ let gallery = [];
  function pairsOf(/** @type {any[]} */ list) {
    /** @type {Map<string, any>} */
    const by = new Map();
    for (const x of list) {
      const side = x.side || (/before/i.test(x.name) ? "before" : /after/i.test(x.name) ? "after" : "");
      const key = x.pair || (side ? x.name.replace(/[-_ ]?(before|after)/i, "") : "");
      if (!side || !key) continue;
      const p = by.get(key) || { title: "" };
      p[side] = x; p.title = String(x.caption || key).replace(/,.*$/, "");
      by.set(key, p);
    }
    return [...by.values()].filter((p) => p.before && p.after);
  }
  let lb = /** @type {{ items: any[], k: number, compare: any } | null} */ (null);
  function showLightbox() {
    const el = $("lightbox");
    if (!lb) { el.hidden = true; el.innerHTML = ""; return; }
    el.hidden = false;
    if (lb.compare) {
      const p = lb.compare;
      el.innerHTML = `<div class="lb-bar">${I.compare}<b>${esc(p.title)}</b><span>before and after, side by side</span><span class="sp"></span><button class="icon-btn" data-lb-close title="Close (Esc)">${I.x}</button></div><div class="lb-body"><div class="lb-compare"><figure><figcaption><span class="tag">Before</span>${esc(p.before.caption || p.before.name)}</figcaption><img src="${esc(p.before.src)}" alt=""></figure><figure><figcaption><span class="tag after">After</span>${esc(p.after.caption || p.after.name)}</figcaption><img src="${esc(p.after.src)}" alt=""></figure></div></div>`;
      return;
    }
    const x = lb.items[lb.k];
    const many = lb.items.length > 1;
    el.innerHTML = `<div class="lb-bar">${I.image}<b>${esc(x.caption || x.name)}</b><span>${esc(x.rel || "")}${many ? ` · ${lb.k + 1} of ${lb.items.length}` : ""}</span><span class="sp"></span>${many ? `<button class="icon-btn" data-lb-step="-1" title="Previous (←)">${I.left}</button><button class="icon-btn" data-lb-step="1" title="Next (→)">${I.right}</button>` : ""}${x.path ? `<button class="icon-btn" data-reveal="${esc(x.path)}" title="Show in folder">${I.folder}</button>` : ""}<button class="icon-btn" data-lb-close title="Close (Esc)">${I.x}</button></div><div class="lb-body"><img src="${esc(x.src)}" alt=""></div>`;
  }

  // ---------- sound ----------
  /** @type {AudioContext | null} */ let actx = null;
  /** A soft two-note chime, made on the spot (no audio files). */
  function chime() {
    try {
      actx = actx || new AudioContext();
      const t = actx.currentTime;
      [659.25, 987.77].forEach((f, k) => {
        const a = /** @type {AudioContext} */ (actx), o = a.createOscillator(), g = a.createGain(), at = t + k * 0.17;
        o.type = "sine"; o.frequency.value = f;
        g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(0.07, at + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, at + 1.1);
        o.connect(g).connect(a.destination); o.start(at); o.stop(at + 1.2);
      });
    } catch { /* no audio device */ }
  }

  // ---------- events ----------
  document.addEventListener("click", (e) => {
    const t = /** @type {HTMLElement} */ (e.target);
    const q = (/** @type {string} */ sel) => /** @type {HTMLElement | null} */ (t.closest(sel));
    let el;
    if ((el = q("a[data-href]"))) { e.preventDefault(); axa.openExternal(el.dataset.href); return; }
    if ((el = q("[data-external]"))) { axa.openExternal(el.dataset.external); return; }
    if ((el = q(".copy"))) { const b = el, code = b.closest(".code")?.querySelector("code")?.textContent || ""; navigator.clipboard.writeText(code).then(() => { b.textContent = "Copied"; setTimeout(() => (b.textContent = "Copy"), 1200); }).catch(() => {}); return; }
    if ((el = q("[data-act]"))) { act(String(el.dataset.id), String(el.dataset.act)); return; }
    if ((el = q("[data-open]"))) { open(el.dataset.open || null); return; }
    if ((el = q("[data-ask]")) && st.view === "inbox" && !q("button, details, textarea")) { st.focus = el.dataset.ask; renderConv(true); renderPanel(true); return; }
    if (q("[data-inbox]")) { openInbox(); return; }
    if ((el = q(".chips button"))) { const i = /** @type {HTMLTextAreaElement} */ ($("input")); i.value = el.dataset.say || ""; autosize(); renderComposer(); i.focus(); i.setSelectionRange(i.value.length, i.value.length); return; }
    if ((el = q("#recents button[data-id]"))) { open(el.dataset.id || null); return; }
    if ((el = q("#projects button[data-project]"))) { const p = el.dataset.project || null; st.project = st.project === p ? null : p; renderSide(); return; }
    if ((el = q(".group-head"))) { const g = /** @type {HTMLElement} */ (el.parentElement); g.classList.toggle("closed"); el.setAttribute("aria-expanded", String(!g.classList.contains("closed"))); return; }
    // panel
    if ((el = q("#tabs button"))) {
      st.panel.tab = el.dataset.tab || "overview";
      if (st.view === "chat") { if (isCommander()) st.panel.cmdTab = st.panel.tab; else st.panel.sessionTab = st.panel.tab; }
      savePanel(); renderPanel(); return;
    }
    if ((el = q("[data-goto-file]"))) { const p = el.dataset.gotoFile || ""; st.collapsed.delete(p); st.panel.tab = "changes"; savePanel(); renderPanel().then(() => document.querySelector(`.dfile[data-file="${CSS.escape(p)}"]`)?.scrollIntoView({ block: "start" })); return; }
    if ((el = q("#diff-mode button"))) { st.diffMode = el.dataset.mode || "unified"; try { localStorage.setItem("axa.diff", st.diffMode); } catch { /* ignore */ } renderPanel(); return; }
    if (q("#diff-fold")) { const all = [...document.querySelectorAll(".dfile")].map((d) => /** @type {HTMLElement} */ (d).dataset.file || ""); const fold = !all.every((p) => st.collapsed.has(p)); all.forEach((p) => (fold ? st.collapsed.add(p) : st.collapsed.delete(p))); renderPanel(); return; }
    if ((el = q("[data-shot]"))) { lb = { items: gallery, k: Number(el.dataset.shot) || 0, compare: null }; showLightbox(); return; }
    if ((el = q("[data-compare]"))) { const p = pairsOf(gallery)[Number(el.dataset.compare) || 0]; if (p) { lb = { items: [], k: 0, compare: p }; showLightbox(); } return; }
    if ((el = q("[data-zoom]"))) { lb = { items: [{ src: el.dataset.zoom, caption: el.dataset.cap, name: el.dataset.cap }], k: 0, compare: null }; showLightbox(); return; }
    if ((el = q("[data-lb-step]"))) { if (lb) { lb.k = (lb.k + Number(el.dataset.lbStep) + lb.items.length) % lb.items.length; showLightbox(); } return; }
    if (q("[data-lb-close]") || t.id === "lightbox" || t.classList.contains("lb-body")) { lb = null; showLightbox(); return; }
    if ((el = q("[data-reveal]"))) { axa.reveal(el.dataset.reveal); return; }
    if ((el = q("[data-artifact]"))) { st.artifact = el.dataset.artifact; renderPanel(); return; }
    if (q("[data-artifact-back]")) { st.artifact = null; renderPanel(); return; }
    if (q("#preview-select")) { startPick(); return; }
    if ((el = q("#preview-width button"))) { const btn = el; st.previewWidth = btn.dataset.width === "phone" ? "phone" : "desktop"; try { localStorage.setItem("axa.previewWidth", st.previewWidth); } catch { /* ignore */ } document.querySelectorAll("#preview-width button").forEach((b) => b.classList.toggle("on", b === btn)); document.querySelector(".frame-wrap")?.classList.toggle("phone", st.previewWidth === "phone"); return; }
    if (q("[data-pick-close]")) { st.pick = null; renderPickCard(); return; }
    if (q("#preview-reload")) { const f = /** @type {HTMLIFrameElement | null} */ (document.getElementById("preview-frame")); if (f) { const src = f.src; f.src = "about:blank"; setTimeout(() => (f.src = src), 30); } return; }
    if (!q("#settings") && !q("#me")) $("settings").hidden = true;
  });
  document.addEventListener("submit", (e) => {
    const f = /** @type {HTMLElement} */ (e.target);
    if (f.id === "pick-form") { e.preventDefault(); const t = /** @type {HTMLTextAreaElement | null} */ (f.querySelector("textarea")); sendPick(t ? t.value : ""); return; }
    if (f.classList.contains("ask-decline")) { e.preventDefault(); const r = /** @type {HTMLTextAreaElement | null} */ (f.querySelector("textarea")); st.declining = f.dataset.id; act(String(f.dataset.id), "decline", r ? r.value : ""); }
  });
  document.addEventListener("change", (e) => {
    const t = /** @type {HTMLSelectElement} */ (e.target);
    if (t.id === "preview-pick") { st.preview = t.value; renderPanel(); }
    if (t.id === "team-project") { st.teamProject = t.value; renderPanel(); }
  });
  document.addEventListener("toggle", (e) => {
    const d = /** @type {HTMLDetailsElement} */ (e.target);
    if (d.classList && d.classList.contains("dfile")) { const p = d.dataset.file || ""; if (d.open) st.collapsed.delete(p); else st.collapsed.add(p); }
  }, true);
  $("new").onclick = () => openCommander();
  $("needs-pill").onclick = () => (st.view === "inbox" ? openCommander() : openInbox());
  $("filter-clear").onclick = () => { st.project = null; renderSide(); };
  $("filter-new").onclick = async () => { if (!st.project) return; const r = await axa.start({ mode: "claude", project: st.project }); if (r.ok) { st.sessions = [...st.sessions, r.data]; open(r.data.id); } };
  $("q").oninput = (e) => { st.q = /** @type {HTMLInputElement} */ (e.target).value; renderSide(); };
  $("input").addEventListener("input", () => { autosize(); renderComposer(); });
  $("input").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
  $("composer").addEventListener("submit", (e) => { e.preventDefault(); send(); });
  const setSide = (/** @type {boolean} */ hidden) => {
    const b = document.body;
    $("expand").hidden = !hidden;
    // like the panel: the conversation takes the room once, while the sidebar covers it
    if (hidden) { b.classList.add("side-col-off", "side-hidden"); }
    else { b.classList.remove("side-hidden"); afterSlide($("side"), () => { if (!b.classList.contains("side-hidden")) b.classList.remove("side-col-off"); }); }
    applyWidth();
  };
  $("collapse").onclick = () => setSide(true);
  $("expand").onclick = () => setSide(false);
  $("panel-btn").onclick = () => setPanel(!st.panel.open);
  $("panel-close").onclick = () => setPanel(false);
  $("me").onclick = () => { $("settings").hidden = !$("settings").hidden; if (!$("settings").hidden) requestAnimationFrame(moveSegInd); };
  $("model-btn").onclick = (e) => {
    e.stopPropagation();
    const m = $("model-menu"), open = m.hidden;
    m.hidden = !open; $("model-btn").setAttribute("aria-expanded", String(open));
    if (open) { renderModelMenu(); const s = modelTarget(); if (s) loadLine(s.id); }
  };
  $("model-menu").addEventListener("click", (e) => {
    e.stopPropagation();
    const b = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest("[data-model],[data-effort]"));
    const s = modelTarget();
    if (!b || !s) return;
    if (b.dataset.model) { switchModel(s.id, b.dataset.model); $("model-menu").hidden = true; $("model-btn").setAttribute("aria-expanded", "false"); }
    else if (b.dataset.effort) { switchModel(s.id, undefined, b.dataset.effort); renderModelMenu(); }
  });
  document.addEventListener("click", () => { if (!$("model-menu").hidden) { $("model-menu").hidden = true; $("model-btn").setAttribute("aria-expanded", "false"); } });
  $("set-tray").onchange = (e) => saveSettings({ keepInTray: /** @type {HTMLInputElement} */ (e.target).checked });
  $("quit").onclick = () => axa.quit();
  $("queue").addEventListener("click", async (e) => {
    const b = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest("[data-q]"));
    const id = st.current || (V.commander(st.sessions) || {}).id;
    if (!b || !id) return;
    const list = [...(st.queue.get(id) || [])], k = Number(b.dataset.k), text = list[k];
    if (text === undefined) return;
    list.splice(k, 1);
    if (list.length) st.queue.set(id, list); else st.queue.delete(id);
    saveQueue(); renderQueue(); renderStatus();
    if (b.dataset.q === "edit") { const i = /** @type {HTMLTextAreaElement} */ ($("input")); i.value = text; autosize(); i.focus(); renderComposer(); }
    if (b.dataset.q === "now") { const r = await axa.send(id, text); if (!r.ok) enqueue(id, text); else { st.items = [...st.items, { kind: "user", text }]; renderConv(true); setTimeout(loadItems, 400); } }
  });
  // scrolling: earlier messages at the top, a way back down when you've scrolled up
  $("scroll").addEventListener("scroll", () => {
    const sc = $("scroll"), away = sc.scrollHeight - sc.scrollTop - sc.clientHeight;
    $("jump").classList.toggle("on", away > 600 && st.view === "chat");
    if (sc.scrollTop < 200 && st.topNote === "more") loadOlder();
  }, { passive: true });
  $("jump").onclick = () => { const sc = $("scroll"); sc.scrollTo({ top: sc.scrollHeight, behavior: motionOK() ? "smooth" : "auto" }); };
  $("conv").addEventListener("click", (e) => { if (/** @type {HTMLElement} */ (e.target).closest("[data-older]")) loadOlder(); });
  $("sb-limit").onclick = $("sb-week").onclick = $("sb-cost").onclick = () => { st.panel.tab = "usage"; setPanel(true); };
  $("sb-context").onclick = () => { st.panel.tab = "overview"; setPanel(true); };
  $("sb-agents").onclick = () => (waiting().length ? openInbox() : openCommander());
  $("sb-queue").onclick = () => { const id = [...st.queue.keys()][0]; if (id) open(id); };
  document.querySelectorAll("#theme button").forEach((b) => b.addEventListener("click", () => saveSettings({ theme: /** @type {HTMLElement} */ (b).dataset.v })));
  $("set-notify").onchange = (e) => saveSettings({ notify: /** @type {HTMLInputElement} */ (e.target).checked });
  $("set-sound").onchange = (e) => { const on = /** @type {HTMLInputElement} */ (e.target).checked; saveSettings({ sound: on }); if (on) chime(); };
  $("test-sound").onclick = () => chime();
  $("set-login").onchange = (e) => saveSettings({ login: /** @type {HTMLInputElement} */ (e.target).checked });

  // the panel's resize handle; the width is remembered
  $("resizer").addEventListener("pointerdown", (e) => {
    e.preventDefault();
    const r = $("resizer"); r.setPointerCapture(e.pointerId);
    document.body.classList.add("resizing");
    const move = (/** @type {PointerEvent} */ ev) => { st.panel.width = innerWidth - ev.clientX; applyWidth(); };
    const up = () => { document.body.classList.remove("resizing"); r.removeEventListener("pointermove", move); r.removeEventListener("pointerup", up); savePanel(); };
    r.addEventListener("pointermove", move); r.addEventListener("pointerup", up);
  });
  $("resizer").addEventListener("dblclick", () => { st.panel.width = 540; applyWidth(); savePanel(); });
  addEventListener("resize", applyWidth);

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && st.selecting) { axa.cancelPick(); return; }
    if (e.key === "Escape" && st.pick && !typing()) { st.pick = null; renderPickCard(); return; }
    const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
    if (e.key === "Escape") {
      if (lb) { lb = null; showLightbox(); return; }
      if (!$("settings").hidden) { $("settings").hidden = true; return; }
      if (st.declining) { st.declining = null; renderConv(true); return; }
      return;
    }
    if (lb && !lb.compare && (e.key === "ArrowLeft" || e.key === "ArrowRight")) { lb.k = (lb.k + (e.key === "ArrowLeft" ? -1 : 1) + lb.items.length) % lb.items.length; showLightbox(); return; }
    if (mod && k === "n") { e.preventDefault(); openCommander(); return; }
    if (mod && k === "k") { e.preventDefault(); $("q").focus(); return; }
    if (mod && k === "b") { e.preventDefault(); setSide(!document.body.classList.contains("side-hidden")); return; }
    if (mod && k === "j") { e.preventDefault(); openInbox(); return; }
    if (mod && e.key === ".") { e.preventDefault(); setPanel(!st.panel.open); return; }
    if (mod || e.altKey) return;
    const tgt = /** @type {HTMLElement} */ (e.target);
    if (tgt.id === "decline-reason" && e.key === "Enter" && !e.shiftKey) { e.preventDefault(); act(String(st.declining), "decline", /** @type {HTMLTextAreaElement} */ (tgt).value); return; }
    if (typing()) return;
    // the focused request: the one in this conversation, or the highlighted one in the inbox
    const id = st.view === "inbox" ? st.focus : (session() && V.statusInfo(session()).key === "needs" ? st.current : null);
    if (st.view === "inbox" && ["j", "k", "arrowdown", "arrowup"].includes(k)) {
      e.preventDefault();
      const w = waiting(), i = w.findIndex((/** @type {any} */ x) => x.id === st.focus);
      const n = w[Math.min(w.length - 1, Math.max(0, i + (k === "j" || k === "arrowdown" ? 1 : -1)))];
      if (n) { st.focus = n.id; renderConv(true); renderPanel(true); }
      return;
    }
    if (!id || !document.querySelector(`[data-ask="${CSS.escape(id)}"]`)) return;
    if (k === "a") { e.preventDefault(); act(id, "approve"); }
    else if (k === "w") { e.preventDefault(); act(id, "always"); }
    else if (k === "d") { e.preventDefault(); act(id, "decline"); }
    else if (/^[1-9]$/.test(e.key)) { const b = /** @type {HTMLElement | null} */ (document.querySelector(`[data-ask="${CSS.escape(id)}"] [data-act="n${e.key}"]`)); if (b) act(id, `n${e.key}`); else { const s = find(id); const d = s && AP.describe(s, st.approvals.get(id)); const o = d && d.options.find((/** @type {any} */ x) => String(x.n) === e.key); if (o) act(id, o === d.roles.approve ? "approve" : o === d.roles.always ? "always" : o === d.roles.decline ? "decline" : `n${o.n}`); } }
  });

  function renderSettings() {
    const s = st.settings;
    document.querySelectorAll("#theme button").forEach((b) => b.classList.toggle("on", /** @type {HTMLElement} */ (b).dataset.v === (s.theme || "system")));
    /** @type {HTMLInputElement} */ ($("set-notify")).checked = s.notify !== false;
    /** @type {HTMLInputElement} */ ($("set-sound")).checked = !!s.sound;
    /** @type {HTMLInputElement} */ ($("set-login")).checked = !!s.login;
    /** @type {HTMLInputElement} */ ($("set-tray")).checked = s.keepInTray !== false;
    if (!$("settings").hidden) moveSegInd();
    $("set-shortcut").textContent = String(s.shortcut || "Ctrl+Alt+A").replace("CommandOrControl", "Ctrl");
    $("set-hub").textContent = String(s.hub || "").replace(/^https?:\/\//, "");
  }
  async function saveSettings(/** @type {any} */ patch) { st.settings = await axa.setSettings(patch); renderSettings(); }

  // ---------- the status bar ----------
  /** @param {string} id @param {number | null} frac @param {string} text @param {string} [tip] */
  function meter(id, frac, text, tip) {
    const el = $(id);
    el.hidden = frac === null || !isFinite(Number(frac));
    if (el.hidden) return;
    const pct = Math.round(Math.min(1, Math.max(0, Number(frac))) * 100);
    const m = /** @type {HTMLElement} */ (el.querySelector(".mini")), i = /** @type {HTMLElement} */ (el.querySelector(".mini i"));
    m.classList.toggle("warn", pct >= 75 && pct < 90); m.classList.toggle("full", pct >= 90);
    i.style.width = `${pct}%`;
    /** @type {HTMLElement} */ (el.querySelector("b")).textContent = text || `${pct}%`;
    if (tip) el.title = tip;
  }
  const MODEL = (/** @type {string} */ m) => (m ? m.replace(/^claude-/, "").replace(/^./, (c) => c.toUpperCase()) : "");
  function renderStatus() {
    const s = st.view === "inbox" ? find(st.focus) : session() || V.commander(st.sessions);
    const u = st.usage, us = u && Array.isArray(u.sessions) && s ? u.sessions.find((/** @type {any} */ x) => x.id === s.id || x.name === s.name) : null;
    const mo = s ? modelOf(s) : null;
    $("sb-model").textContent = mo && mo.model ? `${mo.model.name}${mo.effort ? ` · ${mo.effort}` : ""}` : (us && us.model ? MODEL(us.model) : "");
    $("sb-model").hidden = !$("sb-model").textContent;
    // context: the session's status line (live hub), else the proposed context field
    const l = s ? st.line.get(s.id) : null;
    const ctx = l && l.context ? l.context.pct / 100 : s && s.context && s.context.max ? s.context.used / s.context.max : null;
    const cu = l && l.context && l.context.max ? l.context : s && s.context && s.context.max ? { used: s.context.used, max: s.context.max } : null;
    meter("sb-context", ctx, ctx === null ? "" : `${Math.round(ctx * 100)}%`, cu ? `${kTok(cu.used)} of ${kTok(cu.max)} tokens of context used` : "Context used");
    // the account's limits: the hub's numbers, else any session's status line; no data, no bar
    const lims = V.limitsOf(u, l || [...st.line.values()][0] || null);
    for (const [el, key] of /** @type {const} */ ([["sb-limit", "five"], ["sb-week", "week"]])) {
      const x = lims.find((/** @type {any} */ y) => y.key === key);
      meter(el, x ? x.used : null, "", x ? `${x.label}: ${Math.round(x.used * 100)}% used${resetText(x.resets)}` : "");
    }
    const cost = u && typeof u.total_cost === "number" ? u.total_cost : null;
    $("sb-cost").hidden = cost === null;
    $("sb-cost").innerHTML = cost === null ? "" : `<span class="lbl">Spent</span>$${cost.toFixed(2)}`;
    const live = st.sessions.filter((/** @type {any} */ x) => x.alive !== false && x.mode !== "axa");
    const working = live.filter((/** @type {any} */ x) => V.statusInfo(x).key === "working").length, needs = waiting().length;
    $("sb-agents").innerHTML = !st.loaded ? "" : `<span class="dot working"></span>${working} working${needs ? ` · <span class="dot needs"></span>${needs} need${needs > 1 ? "" : "s"} you` : ""}<span class="lbl"> · ${live.length} session${live.length === 1 ? "" : "s"}</span>`;
    const q = [...st.queue.values()].reduce((n, l) => n + l.length, 0);
    $("sb-queue").hidden = !q;
    $("sb-queue").textContent = q ? `${q} queued` : "";
  }
  const kTok = (/** @type {number} */ n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1000)}k`);
  /** ", resets at 23:10" / ", resets Mon 09:00" / ", resets 11:00 PM" @param {number | string | null} r */
  function resetText(r) {
    if (!r) return "";
    if (typeof r === "string") return `, resets ${r.replace(/^at\s+/i, "")}`;
    const d = new Date(r), now = new Date(), time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
    if (d.toDateString() === now.toDateString()) return `, resets at ${time}`;
    return `, resets ${d.toLocaleDateString(undefined, { weekday: "short" })} ${time}`;
  }

  // ---------- the model of a conversation, and changing it ----------
  /** @param {any} s @returns {{ model: any, effort: string }} */
  function modelOf(s) {
    const l = st.line.get(s.id), u = st.usage && Array.isArray(st.usage.sessions) ? st.usage.sessions.find((/** @type {any} */ x) => x.id === s.id) : null;
    return { model: (l && l.model) || V.modelInfo(s.model || (s.usage && s.usage.model) || (u && u.model)), effort: (l && l.effort) || s.effort || "" };
  }
  /** Read a session's status line (the CLI prints its model, effort and context there). @param {string} id */
  async function loadLine(id) {
    const r = await axa.get(`/api/terms/${id}/screen?lines=12`);
    if (!r.ok || !r.data) return;
    const l = V.parseStatusLine(r.data.screen);
    if (!l) return;
    st.line.set(id, l);
    const sw = st.switching.get(id);
    if (sw && l.model && l.model.id === sw.model && (!sw.effort || !l.model.effort || l.effort === sw.effort)) st.switching.delete(id);
    else if (sw && Date.now() - sw.at > 30_000) { st.switching.delete(id); sw.failed = true; }
    renderModel(); renderStatus();
  }
  const modelTarget = () => (st.view === "chat" ? session() || V.commander(st.sessions) : null);
  function renderModel() {
    const s = modelTarget(), b = $("model-btn");
    b.hidden = !s || s.alive === false;
    if (b.hidden) { $("model-menu").hidden = true; return; }
    const sw = st.switching.get(s.id), mo = modelOf(s);
    b.classList.toggle("switching", !!sw);
    $("model-name").textContent = sw ? `Switching to ${(V.modelInfo(sw.model) || { name: "…" }).name}…` : mo.model ? `${mo.model.name}${mo.effort ? ` · ${mo.effort}` : ""}` : "Model";
    if (!$("model-menu").hidden) renderModelMenu();
  }
  function renderModelMenu() {
    const s = modelTarget();
    if (!s) return;
    const mo = modelOf(s), sw = st.switching.get(s.id);
    const cur = sw ? V.modelInfo(sw.model) : mo.model, eff = sw ? sw.effort || mo.effort : mo.effort;
    const busyNow = busy(s);
    $("model-menu").innerHTML = `<div class="mh">Model</div>`
      + V.MODELS.map((/** @type {any} */ m) => `<button class="mi" role="menuitemradio" aria-checked="${cur && cur.id === m.id}" data-model="${m.id}"><span>${esc(m.name)}<small>${esc(m.id)}</small></span>${cur && cur.id === m.id ? I.check : "<span></span>"}</button>`).join("")
      + `<div class="mh">Effort</div><div class="effort">${V.EFFORTS.map((/** @type {string} */ e) => `<button data-effort="${e}" class="${eff === e ? "on" : ""}"${cur && !cur.effort ? " disabled" : ""}>${e}</button>`).join("")}</div>`
      + `<div class="note">${cur && !cur.effort ? `${esc(cur.name)} has no effort setting. ` : ""}Sent to ${esc(s.mode === "axa" ? "AXA" : s.name)} as /model and /effort${busyNow ? "; it's busy, so the change is queued until it finishes" : ""}.</div>`;
  }
  /** @param {string} id @param {string} [modelId] @param {string} [effort] */
  async function switchModel(id, modelId, effort) {
    const s = find(id);
    if (!s) return;
    const mo = modelOf(s), cmds = [];
    const target = V.modelInfo(modelId || (mo.model && mo.model.id));
    if (modelId && (!mo.model || mo.model.id !== modelId)) cmds.push(`/model ${modelId}`);
    if (effort && effort !== mo.effort && target && target.effort) cmds.push(`/effort ${effort}`);
    if (!cmds.length) return;
    st.switching.set(id, { model: target ? target.id : modelId, effort: effort || "", at: Date.now() });
    renderModel();
    // the CLI's own commands, through the hub's send; while it works they wait in the queue like any message
    for (const c of cmds) {
      if (busy(find(id))) { enqueue(id, c); continue; }
      const r = await axa.send(id, c);
      if (!r.ok) enqueue(id, c);
      await new Promise((res) => setTimeout(res, 700));
    }
    for (const ms of [1200, 3500, 8000]) setTimeout(() => loadLine(id), ms);
  }

  let usageAt = 0;
  async function loadUsage() {
    if (Date.now() - usageAt < 15_000) return;
    usageAt = Date.now();
    const r = await axa.get("/api/usage");
    if (r.ok && r.data) { st.usage = r.data; renderStatus(); }
  }

  // ---------- from the main process ----------
  axa.onSessions((/** @type {any[]} */ list) => {
    st.sessions = list;
    const first = !st.loaded;
    st.loaded = true;
    if (first && st.view === "chat" && !st.current) { openCommander(); }
    renderSide(); renderTop(); renderStatus(); renderQueue(); renderModel(); flushQueues(); loadUsage();
    if (st.panel.open && st.panel.tab === "team") renderPanel();
    st.counts.team = teamCount(); paintCounts();
    if (first) { const t = modelTarget(); if (t) loadLine(t.id); }
    if (st.current && !session()) st.current = null;
    const s = session();
    loadApprovals();
    renderConv();
    if (st.view === "chat" && s && (s.status === "working" || V.statusInfo(s).key === "needs")) loadItems();
  });
  axa.onState((/** @type {{ state: string }} */ x) => {
    st.online = x.state === "online";
    $("conn").textContent = st.online ? "Connected to AXA" : x.state === "locked" ? "Locked" : "AXA isn't running";
    $("conn").classList.toggle("on", st.online);
    renderComposer();
  });
  axa.onHistory((/** @type {any[]} */ list) => { st.events = list.slice(-2000); });
  axa.onEvent((/** @type {any} */ e) => {
    if (e && e.stream) { onStream(e); return; }
    st.events.push(e); if (st.events.length > 2000) st.events.splice(0, 500);
    if (e && e.terminal === st.current) loadItems();
  });
  axa.onOpenSession((/** @type {string} */ id) => (id === "commander" ? openCommander() : id === "inbox" ? openInbox() : open(id)));
  axa.onAlert((/** @type {{ kind: string }} */ a) => { if (a && a.kind === "needs" && st.settings.sound) chime(); });
  setInterval(() => { renderRecents(); renderTop(); if (st.panel.open && st.panel.tab === "terminal") renderPanel(); }, 2500);
  setInterval(() => { const t = modelTarget(); if (t && t.alive !== false) loadLine(t.id); }, 8000);
  setInterval(() => { if (st.current && st.view === "chat") loadItems(); if (st.panel.open && st.panel.tab === "overview") { const s = panelSession(); if (s && V.statusInfo(s).key === "working") renderPanel(); } }, 5000);

  (async () => {
    st.settings = await axa.getSettings();
    LOGO = st.settings.logo || LG.DEFAULT;
    $("brand-logo").innerHTML = markSvg();
    renderSettings();
    applyWidth();
    setPanel(!!st.panel.open);
    if (st.panel.open) { document.body.classList.add("panel-col"); $("panel").classList.add("docked"); }
    const [t, p] = await Promise.all([axa.get("/api/terms"), axa.get("/api/projects")]);
    if (p.ok && Array.isArray(p.data)) st.projects = p.data.map((/** @type {any} */ x) => ({ name: x.name, path: x.path }));
    if (t.ok && Array.isArray(t.data)) { st.sessions = t.data; st.online = true; st.loaded = true; loadUsage(); }
    renderSide(); renderStatus();
    if (!st.current) openCommander();
    // from now on, things move
    requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.remove("no-anim")));
        setInterval(async () => { const r = await axa.get("/api/projects"); if (r.ok && Array.isArray(r.data)) { st.projects = r.data.map((/** @type {any} */ x) => ({ name: x.name, path: x.path })); renderProjects(); } }, 60_000);
  })();

  // test hooks for the screenshot tour (no effect otherwise)
  /** Long tasks (> 50 ms) while the panel toggles and sessions switch. @param {string[]} ids */
  async function perfTrace(ids) {
    /** @type {{ name: string, ms: number }[]} */
    const long = [];
    let phase = "";
    const obs = new PerformanceObserver((l) => { for (const e of l.getEntries()) long.push({ name: phase, ms: Math.round(e.duration) }); });
    obs.observe({ type: "longtask", buffered: false });
    const wait = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
    for (let k = 0; k < 6; k++) { phase = `panel ${k % 2 ? "close" : "open"}`; setPanel(!st.panel.open); await wait(450); }
    for (const id of ids) { phase = `switch to ${id}`; open(id); await wait(900); }
    phase = "sidebar"; setSide(true); await wait(450); setSide(false); await wait(450);
    obs.disconnect();
    return { long, steps: 6 + ids.length + 2 };
  }
  W.axaTour = { perfTrace, openInbox, setPanel, tab: (/** @type {string} */ t) => { st.panel.tab = t; renderPanel(true); }, artifact: (/** @type {string | null} */ p) => { st.artifact = p; renderPanel(); }, diffMode: (/** @type {string} */ m) => { st.diffMode = m; renderPanel(); }, compare: () => { const p = pairsOf(gallery)[0]; if (p) { lb = { items: [], k: 0, compare: p }; showLightbox(); } }, closeLightbox: () => { lb = null; showLightbox(); }, decline: (/** @type {string} */ id) => act(id, "decline"), width: (/** @type {number} */ w) => { st.panel.width = w; applyWidth(); } };
})();
