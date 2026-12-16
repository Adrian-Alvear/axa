// The AXA desktop app page. It holds no token and makes no network calls of its own: everything goes through
// window.axa (preload.js), which the main process checks and forwards to the hub.
"use strict";
(function () {
  /** @type {any} */
  const axa = /** @type {any} */ (window).axa;
  /** @type {any} */
  const V = /** @type {any} */ (window).AXAView;
  /** @type {any} */
  const MD = /** @type {any} */ (window).AXAMarkdown;
  const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
  const esc = MD.esc;

  /** @type {{ sessions: any[], projects: any[], current: string | null, project: string | null, q: string, events: any[], items: any[], itemsKey: string, panel: string | null, settings: any, online: boolean, sending: boolean, answering: boolean }} */
  const st = { sessions: [], projects: [], current: null, project: null, q: "", events: [], items: [], itemsKey: "", panel: null, settings: {}, online: false, sending: false, answering: false };
  const ICON = "../build/icon.png";
  const CHEV = '<svg class="chev" viewBox="0 0 20 20"><path d="M8 6l4 4-4 4"/></svg>';
  const session = () => st.sessions.find((s) => s.id === st.current) || null;
  const isCommander = () => { const s = session(); return !s || s.mode === "axa"; };

  // ---------- sidebar ----------
  function renderProjects() {
    const q = st.q.toLowerCase();
    const list = st.projects.filter((p) => !q || p.name.toLowerCase().includes(q));
    $("projects").innerHTML = list.length ? list.map((p) => {
      const n = st.sessions.filter((/** @type {any} */ s) => s.mode !== "axa" && s.alive !== false && V.projectOf(s, st.projects) === p.name).length;
      return `<li><button data-project="${esc(p.name)}" class="${st.project === p.name ? "on" : ""}"><svg viewBox="0 0 20 20"><path d="M3 6.5A1.5 1.5 0 014.5 5h3l1.5 2h6.5A1.5 1.5 0 0117 8.5v6a1.5 1.5 0 01-1.5 1.5h-11A1.5 1.5 0 013 14.5z"/></svg><span class="name">${esc(p.name)}</span><span class="count">${n || ""}</span></button></li>`;
    }).join("") : `<li class="empty">${st.q ? "No projects match" : "No projects yet"}</li>`;
  }
  function renderRecents() {
    const list = V.recents(st.sessions, { q: st.q, project: st.project, projects: st.projects });
    $("filter").hidden = !st.project;
    $("filter-name").textContent = st.project || "";
    $("recents").innerHTML = list.length ? list.map((/** @type {any} */ s) => {
      const i = V.statusInfo(s), p = V.projectOf(s, st.projects);
      const name = p && s.name.startsWith(p + ": ") ? s.name.slice(p.length + 2) : s.name;
      return `<li><button data-id="${esc(s.id)}" class="${s.id === st.current ? "on" : ""}" title="${esc(s.name)} · ${esc(i.label)}"><span class="dot ${i.key}"></span><span class="name">${esc(name)}</span><span class="when">${esc(V.relTime(s.last_event_at || s.created))}</span><span class="sub">${esc([p, i.label].filter(Boolean).join(" · "))}</span></button></li>`;
    }).join("") : `<li class="empty">${st.q || st.project ? "Nothing matches" : "No sessions yet"}</li>`;
  }
  function renderSide() { renderProjects(); renderRecents(); }

  // ---------- header ----------
  function renderTop() {
    const s = session();
    if (!s || s.mode === "axa") {
      $("title").textContent = "AXA";
      $("subtitle").innerHTML = s ? `<span class="dot ${V.statusInfo(s).key}"></span>${esc(s.status === "working" ? "Working" : "Your commander")}` : "Your commander";
    } else {
      const i = V.statusInfo(s), p = V.projectOf(s, st.projects);
      $("title").textContent = s.name;
      $("subtitle").innerHTML = `<span class="dot ${i.key}"></span>${esc([p, i.label].filter(Boolean).join(" · "))}`;
    }
    $("panel-btn").hidden = !s || s.mode === "axa";
    if (!s || s.mode === "axa") $("panel").hidden = true;
  }

  // ---------- the conversation ----------
  function itemHtml(/** @type {any} */ it, /** @type {boolean} */ streaming) {
    if (it.kind === "user") return `<div class="msg user"><div class="bubble">${esc(it.text)}</div></div>`;
    if (it.kind === "system") return `<div class="msg system"><span>${esc(it.text)}</span></div>`;
    if (it.kind === "assistant") return `<div class="msg assistant"><img class="who" src="${ICON}" alt=""><div class="md${streaming ? " cursor" : ""}">${MD.render(it.text)}</div></div>`;
    if (it.kind === "thinking") return `<details class="thinking"><summary>${CHEV}<span>Thought it through</span></summary><div class="body">${esc(it.text)}</div></details>`;
    if (it.kind === "tools") {
      const steps = it.steps.map((/** @type {any} */ x) => `<li><b>${esc(x.tool)}</b><span>${esc(x.summary)}</span>${x.result ? `<em>${esc(x.result)}</em>` : ""}</li>`).join("");
      return `<details class="steps"><summary>${CHEV}<span>${esc(V.stepsSummary(it.steps))}</span></summary><ol>${steps}</ol></details>`;
    }
    return "";
  }

  function needsHtml(/** @type {any} */ s) {
    if (!s || V.statusInfo(s).key !== "needs") return "";
    const c = s.choices;
    const what = s.status === "needs_trust" ? "wants you to trust this folder" : "needs your approval";
    const opts = c && c.options && c.options.length
      ? `<div class="options">${c.options.map((/** @type {any} */ o, /** @type {number} */ k) => `<button data-n="${o.n}" data-label="${esc(o.label)}" class="${k === 0 ? "primary" : ""}"${st.answering ? " disabled" : ""}><kbd>${o.n}</kbd>${esc(o.label)}</button>`).join("")}</div>`
      : `<p class="panel-note">The request isn't on its screen yet. Open the Terminal tab to see it.</p>`;
    return `<div class="needs-card" id="needs"><div class="needs-head"><span class="dot needs"></span>${esc(s.mode === "axa" ? "AXA" : s.name)} ${what}<small>${esc(V.relTime(s.wait_since || s.last_event_at))}</small></div>${c && c.question ? `<pre>${esc(c.question)}</pre>` : s.doing ? `<pre>${esc(s.doing)}</pre>` : ""}${opts}<div class="err" id="needs-err" hidden></div></div>`;
  }

  function helloHtml() {
    const h = new Date().getHours();
    const greet = h < 5 ? "Working late" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
    const c = { needs: 0, working: 0 };
    for (const s of st.sessions) { const k = V.statusInfo(s).key; if (s.mode !== "axa" && (k === "needs" || k === "working")) c[/** @type {"needs" | "working"} */ (k)]++; }
    const line = c.needs ? `${c.needs} session${c.needs > 1 ? "s" : ""} need${c.needs > 1 ? "" : "s"} you · ${c.working} working` : c.working ? `${c.working} session${c.working > 1 ? "s" : ""} working` : "What should we work on?";
    return `<div class="hello"><img src="${ICON}" alt=""><h1>${greet}</h1><p>${esc(line)}</p><div class="chips"><button data-say="What's everyone working on? Anything that needs me?">What's everyone working on?</button><button data-say="Review today's changes across my projects.">Review today's changes</button><button data-say="Start a session to ">Start a session…</button></div></div>`;
  }

  let renderedFor = "";
  function renderConv(force = false) {
    const s = session();
    const key = JSON.stringify([st.current, st.items, s && s.status, s && s.choices, s && s.doing, st.answering]);
    if (!force && key === st.itemsKey) return;
    st.itemsKey = key;
    const sc = $("scroll"), atBottom = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 80, switched = renderedFor !== st.current;
    renderedFor = st.current || "";
    const working = !!s && V.statusInfo(s).key === "working";
    const last = st.items[st.items.length - 1];
    let html = !st.items.length && isCommander() ? helloHtml() : st.items.map((it, k) => itemHtml(it, working && k === st.items.length - 1 && it.kind === "assistant")).join("");
    if (working && !(last && last.kind === "assistant")) html += `<div class="live"><span class="spark"></span>${esc(s.doing || "Working")}…</div>`;
    html += needsHtml(s);
    // keep open <details> open across re-renders
    const open = new Set([...$("conv").querySelectorAll("details[open]")].map((d) => [...$("conv").querySelectorAll("details")].indexOf(/** @type {HTMLDetailsElement} */ (d))));
    $("conv").innerHTML = html;
    if (!switched) [...$("conv").querySelectorAll("details")].forEach((d, k) => { if (open.has(k)) /** @type {HTMLDetailsElement} */ (d).open = true; });
    if (switched || atBottom) { sc.style.scrollBehavior = "auto"; sc.scrollTop = sc.scrollHeight; sc.style.scrollBehavior = ""; }
    renderComposer();
  }

  // ---------- loading a conversation ----------
  let loadSeq = 0;
  async function loadItems() {
    const id = st.current, seq = ++loadSeq;
    if (!id) { st.items = []; renderConv(); return; }
    const s = session();
    let items;
    const t = await axa.get(`/api/terms/${id}/transcript`);
    if (t.ok && Array.isArray(t.data)) items = V.fromTranscript(t.data);
    else if (s && s.chat) {
      // today's hub: the chat's messages plus this session's tool steps from the event stream
      const m = await axa.get(`/api/chats/${s.chat}/messages?limit=50`);
      items = V.fromMessagesAndEvents(m.ok ? m.data : [], st.events, id);
    } else items = V.fromMessagesAndEvents([], st.events, id);
    if (seq !== loadSeq || id !== st.current) return;
    st.items = items;
    renderConv();
  }

  function open(/** @type {string | null} */ id) {
    st.current = id;
    st.items = []; st.itemsKey = "";
    $("conv").innerHTML = `<div class="loading">Loading…</div>`;
    renderSide(); renderTop(); loadItems(); if (st.panel) renderPanel();
    if (id) axa.focus(id);
    $("input").focus();
  }
  function openCommander() {
    const c = V.commander(st.sessions);
    if (c) return open(c.id);
    st.current = null; st.items = []; st.itemsKey = ""; renderSide(); renderTop(); renderConv(true);
  }

  // ---------- composer ----------
  function renderComposer() {
    const s = session(), input = /** @type {HTMLTextAreaElement} */ ($("input"));
    let note = "", disabled = !st.online;
    if (!st.online) note = "AXA isn't reachable";
    else if (s && s.alive === false) { note = "This session has ended"; disabled = true; }
    else if (s && V.statusInfo(s).key === "needs") { note = "Answer the request above first"; disabled = true; }
    else if (s && s.status === "working") note = s.mode === "axa" ? "AXA is working; your message goes in as soon as you send it" : "Working; your message is sent to it as it goes";
    input.disabled = disabled;
    input.placeholder = !s || s.mode === "axa" ? "Message AXA…" : `Message ${s.name}…`;
    $("compose-note").textContent = note;
    /** @type {HTMLButtonElement} */ ($("send")).disabled = disabled || st.sending || !input.value.trim();
  }
  function autosize() { const i = $("input"); i.style.height = "auto"; i.style.height = Math.min(i.scrollHeight, innerHeight * 0.4) + "px"; }

  async function send() {
    const input = /** @type {HTMLTextAreaElement} */ ($("input")), text = input.value.trim();
    if (!text || st.sending) return;
    st.sending = true; renderComposer();
    let id = st.current;
    if (!id || isCommander()) {
      // talking to AXA: start the commander if it isn't running
      const c = V.commander(st.sessions);
      if (c) id = c.id;
      else { const r = await axa.start({ mode: "axa" }); if (!r.ok) return failSend(r.error); id = r.data.id; st.sessions = [...st.sessions.filter((x) => x.id !== id), r.data]; st.current = id; }
    }
    // shown at once; the transcript catches up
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

  async function answer(/** @type {number} */ n, /** @type {string} */ label) {
    const s = session();
    if (!s || st.answering) return;
    st.answering = true; renderConv(true);
    const r = await axa.answer(s.id, n, label);
    st.answering = false;
    if (!r.ok) { renderConv(true); const e = $("needs-err"); if (e) { e.hidden = false; e.textContent = r.error || "Couldn't answer"; } return; }
    s.status = "working"; s.choices = undefined;
    renderConv(true); renderSide();
    setTimeout(loadItems, 500);
  }

  // ---------- right panel ----------
  async function renderPanel() {
    const s = session(), body = $("panel-body"), tab = st.panel;
    document.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("on", /** @type {HTMLElement} */ (b).dataset.tab === tab));
    if (!s || !tab) return;
    if (tab === "changes") {
      const r = await axa.get(`/api/terms/${s.id}/diff`);
      if (st.panel !== "changes" || session() !== s) return;
      const diff = r.ok ? String(r.data.diff || "") : "";
      body.innerHTML = !r.ok ? `<p class="panel-note">${esc(r.error)}</p>` : !diff.trim() ? `<p class="panel-note">${esc(r.data.error || "No changes yet.")}</p>`
        : `<div class="diff">${diff.split("\n").map((l) => `<span class="${l.startsWith("diff --git") ? "file" : l.startsWith("@@") ? "hunk" : l.startsWith("+") && !l.startsWith("+++") ? "add" : l.startsWith("-") && !l.startsWith("---") ? "del" : ""}">${esc(l) || " "}</span>`).join("")}</div>`;
    } else if (tab === "terminal") {
      const r = await axa.get(`/api/terms/${s.id}/screen?lines=60`);
      if (st.panel !== "terminal" || session() !== s) return;
      body.innerHTML = r.ok ? `<p class="panel-note">What its terminal shows now (refreshes every few seconds).</p><pre class="screen">${esc(r.data.screen || "")}</pre>` : `<p class="panel-note">${esc(r.error)}</p>`;
    } else if (tab === "usage") {
      const r = await axa.get(`/api/usage`);
      if (st.panel !== "usage") return;
      if (!r.ok) { body.innerHTML = `<p class="panel-note">${esc(r.error)}</p>`; return; }
      const mine = (r.data.sessions || []).find((/** @type {any} */ x) => x.id === s.id);
      body.innerHTML = `<p class="panel-note">${esc(r.data.limits_text || "")}</p><table class="usage"><tbody>${mine ? `<tr><td>This session</td><td>${Number(mine.tokens || 0).toLocaleString()} tokens · $${Number(mine.cost || 0).toFixed(2)}</td></tr>` : ""}<tr><td>All sessions (estimate)</td><td>$${Number(r.data.total_cost || 0).toFixed(2)}</td></tr></tbody></table>`;
    }
  }

  // ---------- events ----------
  document.addEventListener("click", (e) => {
    const t = /** @type {HTMLElement} */ (e.target);
    const a = t.closest("a[data-href]");
    if (a) { e.preventDefault(); axa.openExternal(/** @type {HTMLElement} */ (a).dataset.href); return; }
    const copy = t.closest(".copy");
    if (copy) { const code = copy.closest(".code")?.querySelector("code")?.textContent || ""; navigator.clipboard.writeText(code).then(() => { copy.textContent = "Copied"; setTimeout(() => (copy.textContent = "Copy"), 1200); }).catch(() => {}); return; }
    const opt = t.closest(".options button");
    if (opt) { const b = /** @type {HTMLElement} */ (opt); answer(Number(b.dataset.n), String(b.dataset.label)); return; }
    const chip = t.closest(".chips button");
    if (chip) { const i = /** @type {HTMLTextAreaElement} */ ($("input")); i.value = /** @type {HTMLElement} */ (chip).dataset.say || ""; autosize(); renderComposer(); i.focus(); i.setSelectionRange(i.value.length, i.value.length); return; }
    const rec = t.closest("#recents button[data-id]");
    if (rec) { open(/** @type {HTMLElement} */ (rec).dataset.id || null); return; }
    const proj = t.closest("#projects button[data-project]");
    if (proj) { const p = /** @type {HTMLElement} */ (proj).dataset.project || null; st.project = st.project === p ? null : p; renderSide(); return; }
    const head = t.closest(".group-head");
    if (head) { const g = /** @type {HTMLElement} */ (head.parentElement); g.classList.toggle("closed"); head.setAttribute("aria-expanded", String(!g.classList.contains("closed"))); return; }
    if (!t.closest("#settings") && !t.closest("#me")) $("settings").hidden = true;
  });
  $("new").onclick = () => openCommander();
  $("filter-clear").onclick = () => { st.project = null; renderSide(); };
  $("filter-new").onclick = async () => { if (!st.project) return; const r = await axa.start({ mode: "claude", project: st.project }); if (r.ok) { st.sessions = [...st.sessions, r.data]; open(r.data.id); } };
  $("q").oninput = (e) => { st.q = /** @type {HTMLInputElement} */ (e.target).value; renderSide(); };
  $("input").addEventListener("input", () => { autosize(); renderComposer(); });
  $("input").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
  $("composer").addEventListener("submit", (e) => { e.preventDefault(); send(); });
  const setSide = (/** @type {boolean} */ hidden) => { document.body.classList.toggle("side-hidden", hidden); $("expand").hidden = !hidden; };
  $("collapse").onclick = () => setSide(true);
  $("expand").onclick = () => setSide(false);
  $("panel-btn").onclick = () => { const p = $("panel"); p.hidden = !p.hidden; st.panel = p.hidden ? null : st.panel || "changes"; renderPanel(); };
  document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => { st.panel = /** @type {HTMLElement} */ (b).dataset.tab || "changes"; renderPanel(); }));
  $("me").onclick = () => { $("settings").hidden = !$("settings").hidden; };
  document.querySelectorAll("#theme button").forEach((b) => b.addEventListener("click", () => saveSettings({ theme: /** @type {HTMLElement} */ (b).dataset.v })));
  $("set-notify").onchange = (e) => saveSettings({ notify: /** @type {HTMLInputElement} */ (e.target).checked });
  $("set-login").onchange = (e) => saveSettings({ login: /** @type {HTMLInputElement} */ (e.target).checked });
  document.addEventListener("keydown", (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === "n") { e.preventDefault(); openCommander(); }
    else if (mod && e.key.toLowerCase() === "k") { e.preventDefault(); $("q").focus(); }
    else if (mod && e.key.toLowerCase() === "b") { e.preventDefault(); setSide(!document.body.classList.contains("side-hidden")); }
    else if (e.key === "Escape") $("settings").hidden = true;
    else if (/^[1-9]$/.test(e.key) && document.activeElement !== $("input") && document.activeElement !== $("q")) {
      const b = /** @type {HTMLElement | null} */ (document.querySelector(`.options button[data-n="${e.key}"]`));
      if (b) answer(Number(b.dataset.n), String(b.dataset.label));
    }
  });

  function renderSettings() {
    const s = st.settings;
    document.querySelectorAll("#theme button").forEach((b) => b.classList.toggle("on", /** @type {HTMLElement} */ (b).dataset.v === (s.theme || "system")));
    /** @type {HTMLInputElement} */ ($("set-notify")).checked = s.notify !== false;
    /** @type {HTMLInputElement} */ ($("set-login")).checked = !!s.login;
    $("set-shortcut").textContent = String(s.shortcut || "Ctrl+Alt+A").replace("CommandOrControl", "Ctrl");
    $("set-hub").textContent = String(s.hub || "").replace(/^https?:\/\//, "");
  }
  async function saveSettings(/** @type {any} */ patch) { st.settings = await axa.setSettings(patch); renderSettings(); }

  // ---------- from the main process ----------
  axa.onSessions((/** @type {any[]} */ list) => {
    st.sessions = list;
    renderSide(); renderTop();
    if (st.current && !session()) { st.current = null; }
    const s = session();
    // a working conversation is refreshed often; a quiet one rarely
    renderConv();
    if (s && (s.status === "working" || V.statusInfo(s).key === "needs")) loadItems();
  });
  axa.onState((/** @type {{ state: string }} */ x) => {
    st.online = x.state === "online";
    $("conn").textContent = st.online ? "Connected to AXA" : x.state === "locked" ? "Locked" : "AXA isn't running";
    $("conn").classList.toggle("on", st.online);
    renderComposer();
  });
  axa.onHistory((/** @type {any[]} */ list) => { st.events = list.slice(-2000); });
  axa.onEvent((/** @type {any} */ e) => {
    st.events.push(e); if (st.events.length > 2000) st.events.splice(0, 500);
    if (e && e.terminal === st.current) loadItems();
  });
  axa.onOpenSession((/** @type {string} */ id) => (id === "commander" ? openCommander() : open(id)));
  setInterval(() => { renderRecents(); if (st.panel === "terminal") renderPanel(); }, 3000);
  setInterval(() => { if (st.current) loadItems(); }, 5000);

  (async () => {
    st.settings = await axa.getSettings();
    renderSettings();
    const [t, p] = await Promise.all([axa.get("/api/terms"), axa.get("/api/projects")]);
    if (p.ok && Array.isArray(p.data)) st.projects = p.data.map((/** @type {any} */ x) => ({ name: x.name, path: x.path }));
    if (t.ok && Array.isArray(t.data)) { st.sessions = t.data; st.online = true; }
    renderSide();
    if (!st.current) openCommander();
    setInterval(async () => { const r = await axa.get("/api/projects"); if (r.ok && Array.isArray(r.data)) { st.projects = r.data.map((/** @type {any} */ x) => ({ name: x.name, path: x.path })); renderProjects(); } }, 60_000);
  })();
})();
