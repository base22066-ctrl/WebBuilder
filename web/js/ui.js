// Small UI helpers: dialogs, menus, toast, clipboard, icons.
import { t } from "./i18n.js";

export const $ = (sel, root = document) => root.querySelector(sel);
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export const icons = {
  copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  retry: '<svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 0 1 14-5.3L20 9"/><path d="M20 4v5h-5"/><path d="M20 12a8 8 0 0 1-14 5.3L4 15"/><path d="M4 20v-5h5"/></svg>',
  up: '<svg viewBox="0 0 24 24"><path d="M7 11v9H4v-9z"/><path d="M7 11l4-8a2.5 2.5 0 0 1 2.5 2.5V9h5a2 2 0 0 1 2 2.3l-1.2 7A2 2 0 0 1 17.3 20H7"/></svg>',
  down: '<svg viewBox="0 0 24 24"><path d="M7 13V4H4v9z"/><path d="M7 13l4 8a2.5 2.5 0 0 0 2.5-2.5V15h5a2 2 0 0 0 2-2.3l-1.2-7A2 2 0 0 0 17.3 4H7"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
  more: '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/></svg>',
  pen: '<svg viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
  bolt: '<svg viewBox="0 0 24 24"><path d="M13 3L5 14h6l-1 7 8-11h-6z"/></svg>',
  brain: '<svg viewBox="0 0 24 24"><path d="M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 1V5a3 3 0 0 0-3-1z"/><path d="M15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 1"/></svg>',
  write: '<svg viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
  learn: '<svg viewBox="0 0 24 24"><path d="M2 8l10-5 10 5-10 5z"/><path d="M6 10v5c3 3 9 3 12 0v-5"/></svg>',
  code: '<svg viewBox="0 0 24 24"><path d="M8 7l-5 5 5 5M16 7l5 5-5 5"/></svg>',
  branch: '<svg viewBox="0 0 24 24"><circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="7" r="2"/><path d="M6 7v10M18 9c0 5-7 4-11 8"/></svg>',
  db: '<svg viewBox="0 0 24 24"><ellipse cx="12" cy="5.5" rx="7" ry="2.5"/><path d="M5 5.5v13c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-13M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5"/></svg>',
  link: '<svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  ban: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M6.5 6.5l11 11"/></svg>',
  hand: '<svg viewBox="0 0 24 24"><path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z"/><path d="M12 8v5M12 16v.5"/></svg>',
  plug: '<svg viewBox="0 0 24 24"><path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4"/></svg>',
  list: '<svg viewBox="0 0 24 24"><path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/></svg>',
  life: '<svg viewBox="0 0 24 24"><path d="M12 21s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 11c0 5.5-7 10-7 10z"/></svg>',
};

let toastTimer;
export function toast(msg, ms = 2200) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), ms);
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;opacity:0;top:0;left:0";
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); } catch { /* ignore */ }
    ta.remove();
  }
}

/* ---------- dialogs ---------- */
// openDialog({ title, html, actions:[{label, kind, value}] , onMount(dialogEl, close) })
// Resolves with the clicked action's value (or null when dismissed).
export function openDialog({ title, html = "", actions = [], onMount, wide = false }) {
  return new Promise((resolve) => {
    const back = document.createElement("div");
    back.className = "dialog-back";
    back.innerHTML = `<div class="dialog" role="dialog" aria-modal="true" ${wide ? 'style="max-width:560px"' : ""}>
      ${title ? `<h2>${esc(title)}</h2>` : ""}<div class="dialog-body">${html}</div>
      <div class="dialog-actions"></div></div>`;
    const dlg = back.firstElementChild;
    const bar = dlg.querySelector(".dialog-actions");
    let done = false;
    const close = (value = null) => {
      if (done) return;
      done = true;
      document.removeEventListener("keydown", onKey, true);
      back.remove();
      resolve(value);
    };
    const onKey = (e) => {
      if (e.key === "Escape") { e.preventDefault(); close(null); }
      if (e.key === "Enter" && e.target.tagName === "INPUT") {
        const primary = bar.querySelector(".btn.primary, .btn.danger");
        if (primary) { e.preventDefault(); primary.click(); }
      }
    };
    actions.forEach((a) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "btn " + (a.kind || "ghost");
      b.textContent = a.label;
      b.addEventListener("click", () => (a.onClick ? a.onClick(close) : close(a.value)));
      bar.appendChild(b);
    });
    if (!actions.length) bar.remove();
    back.addEventListener("mousedown", (e) => { if (e.target === back) close(null); });
    document.addEventListener("keydown", onKey, true);
    $("#layer").appendChild(back);
    onMount?.(dlg, close);
  });
}

export async function confirmDialog(title, text, okLabel = "OK", danger = false) {
  const v = await openDialog({
    title,
    html: `<p>${esc(text)}</p>`,
    actions: [{ label: t("Cancel"), value: false }, { label: okLabel, kind: danger ? "danger" : "primary", value: true }],
  });
  return v === true;
}

export async function promptDialog(title, value = "", { label = "", maxLength = 120, okLabel = t("Save") } = {}) {
  let input;
  const v = await openDialog({
    title,
    html: `<label class="field">${label ? `<span>${esc(label)}</span>` : ""}<input dir="auto" maxlength="${maxLength}"></label>`,
    actions: [
      { label: t("Cancel"), value: null },
      { label: okLabel, kind: "primary", onClick: (close) => close(input.value.trim() || null) },
    ],
    onMount: (dlg) => {
      input = dlg.querySelector("input");
      input.value = value;
      setTimeout(() => { input.focus(); input.select(); }, 30);
    },
  });
  return v;
}

/* ---------- popup menus ---------- */
// items: [{label, sub, icon, danger, selected, onClick}]
let openMenuEl = null;
export function closeMenu() {
  if (openMenuEl) { openMenuEl.cleanup(); openMenuEl = null; }
}
export function openMenu(anchor, items, { align = "start", above = false } = {}) {
  closeMenu();
  const m = document.createElement("div");
  m.className = "menu";
  m.setAttribute("role", "menu");
  items.forEach((it) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "menu-item" + (it.danger ? " danger" : "") + (it.selected ? " selected" : "");
    b.setAttribute("role", "menuitem");
    b.innerHTML = (it.selected !== undefined ? `<span class="check">${icons.check}</span>` : it.icon || "") +
      `<span class="mi-text"><span>${esc(it.label)}</span>${it.sub ? `<span class="mi-sub">${esc(it.sub)}</span>` : ""}</span>`;
    b.addEventListener("click", (e) => { e.stopPropagation(); closeMenu(); it.onClick?.(); });
    m.appendChild(b);
  });
  $("#layer").appendChild(m);
  const r = anchor.getBoundingClientRect();
  const mw = m.offsetWidth, mh = m.offsetHeight;
  let left = align === "end" ? r.right - mw : r.left;
  left = Math.max(8, Math.min(left, innerWidth - mw - 8));
  let top = above ? r.top - mh - 6 : r.bottom + 6;
  if (top + mh > innerHeight - 8) top = r.top - mh - 6;
  if (top < 8) top = 8;
  m.style.left = left + "px";
  m.style.top = top + "px";

  const onDown = (e) => { if (!m.contains(e.target) && !anchor.contains(e.target)) closeMenu(); };
  const onKey = (e) => { if (e.key === "Escape") closeMenu(); };
  setTimeout(() => {
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
  });
  m.cleanup = () => {
    document.removeEventListener("pointerdown", onDown, true);
    document.removeEventListener("keydown", onKey, true);
    m.remove();
    anchor.closest(".chat-item")?.classList.remove("menu-open");
  };
  openMenuEl = m;
  return m;
}
