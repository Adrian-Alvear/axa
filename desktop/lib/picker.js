// Click-to-edit in a preview: the script the main process runs inside the preview frame (a session's own
// localhost page) while "Select" is on. It highlights the element under the pointer; a click picks it and
// resolves with a precise reference (selector, text, role, box); Esc, or __axaPickCancel(), resolves null.
// The page's own handlers never see the click. Nothing is left behind in the page.
"use strict";

/* eslint-disable no-undef -- this function runs in the preview page, not here */
function picker() {
  return new Promise((resolve) => {
    const w = /** @type {any} */ (window);
    if (w.__axaPickCancel) w.__axaPickCancel();
    const box = document.createElement("div"), tag = document.createElement("div");
    box.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;left:0;top:0;width:0;height:0;border:2px solid #7c5cff;background:rgba(124,92,255,.12);border-radius:4px;transition:all 70ms ease-out";
    tag.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;font:12px/1.5 system-ui,sans-serif;background:#7c5cff;color:#fff;padding:1px 6px;border-radius:4px;white-space:nowrap";
    document.documentElement.append(box, tag);
    /** @type {Element | null} */ let cur = null;
    const name = (/** @type {Element} */ el) => el.tagName.toLowerCase() + (el.id ? `#${el.id}` : "") + [...el.classList].slice(0, 2).map((c) => `.${c}`).join("");
    const ROLE = /** @type {Record<string, string>} */ ({ button: "button", a: "link", nav: "navigation", img: "img", h1: "heading", h2: "heading", h3: "heading", h4: "heading", li: "listitem", ul: "list", ol: "list", input: "textbox", textarea: "textbox", select: "combobox", header: "banner", footer: "contentinfo", main: "main", section: "region", form: "form", table: "table" });
    const roleOf = (/** @type {Element} */ el) => el.getAttribute("role") || (el.tagName === "INPUT" && /^(checkbox|radio|button|submit)$/.test(/** @type {HTMLInputElement} */ (el).type) ? /** @type {HTMLInputElement} */ (el).type.replace("submit", "button") : ROLE[el.tagName.toLowerCase()] || "");
    const selector = (/** @type {Element} */ el) => {
      const parts = [];
      for (let n = /** @type {Element | null} */ (el); n && n.nodeType === 1 && n !== document.documentElement; n = n.parentElement) {
        if (n.id && !/^\d|:/.test(n.id)) { parts.unshift(`#${CSS.escape(n.id)}`); break; }
        const tid = n.getAttribute("data-testid");
        if (tid) { parts.unshift(`[data-testid="${tid.replace(/["\\]/g, "\\$&")}"]`); break; }
        let p = n.tagName.toLowerCase() + [...n.classList].slice(0, 2).map((c) => `.${CSS.escape(c)}`).join("");
        const same = n.parentElement ? [...n.parentElement.children].filter((c) => c.tagName === /** @type {Element} */ (n).tagName) : [];
        if (same.length > 1) p += `:nth-of-type(${same.indexOf(n) + 1})`;
        parts.unshift(p);
        if (parts.length >= 2 && document.querySelectorAll(parts.join(" > ")).length === 1) break;
      }
      return parts.join(" > ");
    };
    const show = (/** @type {Element} */ el) => {
      const r = el.getBoundingClientRect();
      Object.assign(box.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
      tag.textContent = `${name(el)}  ${Math.round(r.width)}×${Math.round(r.height)}`;
      tag.style.left = `${Math.max(0, Math.min(r.left, innerWidth - 220))}px`;
      tag.style.top = `${r.top > 24 ? r.top - 22 : Math.min(innerHeight - 20, r.bottom + 4)}px`;
    };
    const move = (/** @type {MouseEvent} */ e) => { const el = document.elementFromPoint(e.clientX, e.clientY); if (el && el !== cur && el !== box && el !== tag) { cur = el; show(el); } };
    const swallow = (/** @type {Event} */ e) => { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); };
    const BLOCK = ["mousedown", "mouseup", "pointerdown", "pointerup", "dblclick", "contextmenu", "auxclick"];
    const done = (/** @type {any} */ v) => {
      removeEventListener("mousemove", move, true); removeEventListener("click", click, true); removeEventListener("keydown", key, true);
      for (const t of BLOCK) removeEventListener(t, swallow, true);
      box.remove(); tag.remove(); delete w.__axaPickCancel;
      resolve(v);
    };
    const click = (/** @type {MouseEvent} */ e) => {
      swallow(e);
      const el = cur || document.elementFromPoint(e.clientX, e.clientY);
      if (!el) return;
      const r = el.getBoundingClientRect(), h = /** @type {HTMLElement} */ (el);
      const text = (h.innerText || el.getAttribute("aria-label") || el.getAttribute("alt") || el.getAttribute("placeholder") || "").replace(/\s+/g, " ").trim().slice(0, 200);
      done({ selector: selector(el), tag: el.tagName.toLowerCase(), text, role: roleOf(el), rect: { x: r.left, y: r.top, width: r.width, height: r.height }, url: location.href, title: document.title, viewport: { width: innerWidth, height: innerHeight } });
    };
    const key = (/** @type {KeyboardEvent} */ e) => { if (e.key === "Escape") { swallow(e); done(null); } };
    addEventListener("mousemove", move, true); addEventListener("click", click, true); addEventListener("keydown", key, true);
    for (const t of BLOCK) addEventListener(t, swallow, true);
    w.__axaPickCancel = () => done(null);
  });
}
/* eslint-enable no-undef */

/** The source to run in the frame (executeJavaScript), resolving with the pick or null. */
const PICKER_SOURCE = `(${picker.toString()})()`;
const CANCEL_SOURCE = "window.__axaPickCancel && window.__axaPickCancel()";

/**
 * A file the app saved, as the session can open it: sessions run in WSL, so C:\x\y.png is /mnt/c/x/y.png.
 * Elsewhere (macOS, Linux) the path is already theirs.
 * @param {string} p @param {string} [platform]
 */
function sessionPath(p, platform = process.platform) {
  const m = /^([A-Za-z]):[\\/](.*)$/.exec(String(p));
  if (platform !== "win32" || !m) return String(p);
  return `/mnt/${m[1].toLowerCase()}/${m[2].replace(/\\/g, "/")}`;
}

/** Is url a page on this computer the preview may show (and be picked in)? @param {unknown} url */
const loopbackUrl = (url) => typeof url === "string" && /^http:\/\/(localhost|127\.0\.0\.1):\d{2,5}(\/[^\s"'<>]*)?$/.test(url);

module.exports = { PICKER_SOURCE, CANCEL_SOURCE, sessionPath, loopbackUrl };
