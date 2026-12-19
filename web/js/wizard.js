// The Website Wizard and the website screens:
//   #/wizard          make or change a website, step by step
//   #/sites           my websites
//   #/site/<name>     one website: link, preview, download, versions
//   #/setup           what is set up and what is missing
import { $, esc, icons, toast, copyText, openDialog, confirmDialog } from "./ui.js";
import { t, isAr, dateFmt } from "./i18n.js";
import {
  slugify, validSlug, parsePlan, parseBuild, applyBuild, dataJs, dataStub, inlinePage, pagesOf, resolvePath, downloadSite,
} from "./sitekit.js";
import { AttachList, pickFiles, savedFile, filesBlock, clip } from "./attach.js";

let C; // app context: { ai, cfg, APP_NAME, DEMO, navigate, closeSidebar, renderMarkdown, openSidebar }
const W_KEY = "sage-wizard";
const W_FILES_KEY = "sage-wizard-files"; // attached files, kept apart (they can be big)

const scr = {
  root: null, title: null, body: null, back: null,
};
const cache = { status: null, statusAt: 0, sites: null, base: "" };
let busy = null; // AbortController of a running AI call

export const wizIcons = {
  wand: '<svg viewBox="0 0 24 24"><path d="M15 4V2M15 10V8M11 6h2M17 6h2M4 20L14 10"/><path d="M18.5 2.5l1 1M10.5 2.5l-1 1M18.5 9.5l1-1"/></svg>',
  globe: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  back: '<svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg>',
  download: '<svg viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>',
  open: '<svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
  phone: '<svg viewBox="0 0 24 24"><rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 18h2"/></svg>',
  desktop: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M9 20h6M12 16v4"/></svg>',
  history: '<svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 1 0 2.3-5.7L4 8.6"/><path d="M4 4v4.6h4.6M12 8v4l3 2"/></svg>',
  ok: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.7 2.7L16 10"/></svg>',
  no: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M9 9l6 6M15 9l-6 6"/></svg>',
  todo: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 8v4M12 16v.5"/></svg>',
  tool: '<svg viewBox="0 0 24 24"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z"/></svg>',
};

/* ---------------- setup ---------------- */
export function initWizard(ctx) {
  C = ctx;
  const main = $("#main");
  const sec = document.createElement("section");
  sec.className = "screen";
  sec.id = "screen";
  sec.hidden = true;
  sec.innerHTML = `<header class="screen-bar">
      <button class="icon-btn only-mobile" data-sc="menu" aria-label="${esc(t("Open menu"))}"><svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h10"/></svg></button>
      <button class="icon-btn" data-sc="back" aria-label="${esc(t("Back"))}">${wizIcons.back}</button>
      <h1 class="screen-title" dir="auto"></h1>
    </header>
    <div class="screen-body"><div class="screen-inner"></div></div>`;
  main.appendChild(sec);
  scr.root = sec;
  scr.title = sec.querySelector(".screen-title");
  scr.body = sec.querySelector(".screen-inner");
  scr.scroll = sec.querySelector(".screen-body");
  sec.querySelector('[data-sc="menu"]').addEventListener("click", () => C.openSidebar());
  sec.querySelector('[data-sc="back"]').addEventListener("click", () => {
    if (location.hash.startsWith("#/wizard")) return wizardBack();
    if (location.hash.startsWith("#/site/")) return C.navigate("#/sites");
    C.navigate("#/");
  });
  window.addEventListener("message", onPreviewMessage);
  scr.body.addEventListener("click", (e) => {
    if (!e.target.closest("[data-restart]")) return;
    e.stopPropagation();
    startWizard({ kind: "start" });
  }, true);
}

// Is the screen route ours? Shows / hides the screen and returns true when handled.
export function routeScreen(hash) {
  let m;
  const show = () => { scr.root.hidden = false; $("#main").classList.add("is-screen"); C.closeSidebar(); };
  if (hash === "#/sites") { show(); renderSites(); return true; }
  if (hash === "#/setup") { show(); renderSetup(); return true; }
  if (hash === "#/wizard") { show(); renderWizard(); return true; }
  if ((m = hash.match(/^#\/site\/([a-z][a-z0-9-]{1,29})$/))) { show(); renderSite(m[1]); return true; }
  hideScreen();
  return false;
}
export function hideScreen() {
  if (!scr.root || scr.root.hidden) return;
  busy?.abort();
  scr.root.hidden = true;
  $("#main").classList.remove("is-screen");
}

function setTitle(s) {
  scr.title.textContent = s;
  document.title = `${s} · ${C.APP_NAME}`;
}
function paint(html) {
  scr.body.innerHTML = html;
  scr.scroll.scrollTop = 0;
}
const loadingHtml = (text = t("Loading…")) => `<div class="screen-loading"><span class="spin"></span> ${esc(text)}</div>`;

async function api(action, body = {}) {
  return C.ai.call("sites", { action, ...body });
}

export async function siteStatus(force = false) {
  if (C.DEMO) return { owner: true, demo: true };
  if (!force && cache.status && Date.now() - cache.statusAt < 60000) return cache.status;
  cache.status = await api("status");
  cache.statusAt = Date.now();
  return cache.status;
}
const ready = (s) => s.owner && s.token && s.repo && s.pages && s.database && !(s.problems || []).length;

// Common gate for the website screens. Returns true when the screen can go on.
async function gate() {
  if (C.DEMO) {
    setTitle(t("Website Wizard"));
    paint(`<div class="w-card"><p><span class="tag-demo">${esc(t("Demo mode"))}</span> ${esc(t("Building websites needs the real setup (Supabase and GitHub). See the README."))}</p></div>`);
    return false;
  }
  let s;
  try { s = await siteStatus(); }
  catch (e) { paint(`<div class="w-card"><p class="form-error" dir="auto">${esc(e.message)}</p></div>`); return false; }
  if (!s.owner) {
    paint(`<div class="w-card"><p>${esc(t("Only the owner of this app can build websites."))}</p></div>`);
    return false;
  }
  if (!ready(s)) { C.navigate("#/setup"); return false; }
  return true;
}

/* ---------------- setup check ---------------- */
async function renderSetup() {
  setTitle(t("Website setup"));
  paint(loadingHtml(t("Checking…")));
  if (C.DEMO) { await gate(); return; }
  let s;
  try { s = await siteStatus(true); }
  catch (e) { paint(`<div class="w-card"><p class="form-error" dir="auto">${esc(e.message)}</p></div>`); return; }
  if (!s.owner) { paint(`<div class="w-card"><p>${esc(t("Only the owner of this app can build websites."))}</p></div>`); return; }
  const problems = (s.problems || []).filter((p) => p !== "no_token");
  const row = (state, title, text) => `<div class="check-row s-${state}"><span class="check-ic">${state === "ok" ? wizIcons.ok : state === "no" ? wizIcons.no : wizIcons.todo}</span>
    <div><b>${esc(title)}</b>${text ? `<p dir="auto">${text}</p>` : ""}</div></div>`;
  const tokenSteps = `<ol class="steps-list">
      <li>${t('Open <a href="https://github.com/settings/tokens/new?scopes=repo&description=Websites" target="_blank" rel="noopener">GitHub: new token (classic)</a> on the account that should hold the websites.')}</li>
      <li>${t("Give it a name, pick <b>No expiration</b> (or a long one), and tick <b>repo</b>. Click <b>Generate token</b> and copy it.")}</li>
      <li>${t("In the GitHub repository of this app: <b>Settings → Secrets and variables → Actions → New repository secret</b>. Name: <code>SITES_GITHUB_TOKEN</code>, value: the token.")}</li>
      <li>${t("Run <b>Actions → Deploy Supabase → Run workflow</b>, then come back here and press <b>Check again</b>.")}</li>
    </ol>`;
  const repoName = s.repo_name || "Projects";
  const allOk = ready(s);
  paint(`<div class="w-card">
      <p class="w-lead">${esc(t("Websites are published on your GitHub account, in one repository called {repo}. Each website gets its own address.", { repo: repoName }))}</p>
      ${row(s.database ? "ok" : "no", t("Database"), s.database ? "" : esc(t("The websites table is missing. Run Deploy Supabase again.")))}
      ${row(s.token && s.login ? "ok" : "no", t("GitHub access"), s.token && s.login ? esc(t("Connected as {login}", { login: s.login })) : (s.token ? "" : esc(t("Not saved yet. Do this once:")) + tokenSteps))}
      ${s.login ? row(s.repo ? "ok" : "todo", t("The {repo} repository", { repo: repoName }), s.repo ? `<a href="${esc(s.repo_url)}" target="_blank" rel="noopener" dir="ltr">${esc(s.repo_url)}</a>` : esc(t("Not made yet: the button below makes it."))) : ""}
      ${s.login ? row(s.pages ? "ok" : "todo", t("Publishing (GitHub Pages)"), s.pages ? `<a href="${esc(s.pages_url)}" target="_blank" rel="noopener" dir="ltr">${esc(s.pages_url)}</a>` : esc(t("Not on yet: the button below turns it on."))) : ""}
      ${problems.map((p) => `<p class="form-error" dir="auto">${esc(p)}</p>`).join("")}
      <div class="w-actions">
        <button class="btn" data-a="recheck">${esc(t("Check again"))}</button>
        ${s.login && !allOk ? `<button class="btn primary" data-a="setup">${esc(t("Set it up now"))}</button>` : ""}
        ${allOk ? `<a class="btn primary" href="#/wizard">${esc(t("Start the wizard"))}</a>` : ""}
      </div>
    </div>`);
  scr.body.onclick = async (e) => {
    const b = e.target.closest("[data-a]");
    if (!b) return;
    if (b.dataset.a === "recheck") renderSetup();
    if (b.dataset.a === "setup") {
      b.disabled = true;
      b.innerHTML = `<span class="spin"></span> ${esc(t("Setting up…"))}`;
      try { await api("setup"); toast(t("All set")); } catch (ex) { toast(ex.message, 5000); }
      renderSetup();
    }
  };
}

/* ---------------- my websites ---------------- */
async function loadSites(force = false) {
  if (!force && cache.sites) return cache.sites;
  const r = await api("list");
  cache.sites = r.sites;
  cache.base = r.base;
  return r.sites;
}

async function renderSites() {
  setTitle(t("My websites"));
  scr.body.onclick = null;
  paint(loadingHtml());
  if (!(await gate())) return;
  let sites;
  try { sites = await loadSites(true); }
  catch (e) { paint(`<div class="w-card"><p class="form-error" dir="auto">${esc(e.message)}</p></div>`); return; }
  const fmt = dateFmt({ month: "short", day: "numeric", year: "numeric" });
  paint(`<div class="w-actions top"><button class="btn primary" data-a="new">${wizIcons.plus}<span>${esc(t("New website"))}</span></button>
      ${cache.base ? `<a class="btn" href="${esc(cache.base)}" target="_blank" rel="noopener">${wizIcons.open}<span>${esc(t("All projects page"))}</span></a>` : ""}</div>
    ${sites.length ? `<div class="site-grid">${sites.map((s) => `
      <a class="site-card" href="#/site/${esc(s.slug)}">
        <span class="site-ic">${wizIcons.globe}</span>
        <b dir="auto">${esc(s.title || s.slug)}</b>
        ${s.description ? `<span class="site-desc" dir="auto">${esc(s.description)}</span>` : ""}
        <span class="site-meta"><span dir="ltr">/${esc(s.slug)}/</span> · ${esc(fmt.format(new Date(s.updated_at)))}</span>
      </a>`).join("")}</div>`
    : `<div class="w-empty">${wizIcons.globe}<p>${esc(t("No websites yet. Start the wizard to make your first one."))}</p></div>`}`);
  scr.body.onclick = (e) => {
    if (e.target.closest('[data-a="new"]')) startWizard({ kind: "new" });
  };
}

/* ---------------- one website ---------------- */
async function renderSite(slug) {
  setTitle(slug);
  scr.body.onclick = null;
  paint(loadingHtml());
  if (!(await gate())) return;
  let site;
  try { site = (await loadSites(true)).find((s) => s.slug === slug); }
  catch (e) { paint(`<div class="w-card"><p class="form-error" dir="auto">${esc(e.message)}</p></div>`); return; }
  if (!site) { paint(`<div class="w-card"><p>${esc(t("Website not found."))}</p></div>`); return; }
  setTitle(site.title || slug);
  const fmt = dateFmt({ month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const tables = site.tables || [];
  paint(`<div class="w-card site-head">
      <a class="site-link" href="${esc(site.url)}" target="_blank" rel="noopener" dir="ltr">${esc(site.url)}</a>
      ${site.description ? `<p dir="auto">${esc(site.description)}</p>` : ""}
      <div class="w-actions">
        <a class="btn primary" href="${esc(site.url)}" target="_blank" rel="noopener">${wizIcons.open}<span>${esc(t("Open"))}</span></a>
        <button class="btn" data-a="change">${wizIcons.wand}<span>${esc(t("Make a change"))}</span></button>
        <button class="btn" data-a="preview">${esc(t("Preview"))}</button>
        <button class="btn" data-a="download">${wizIcons.download}<span>${esc(t("Download"))}</span></button>
        <button class="btn ghost" data-a="copy">${icons.copy}<span>${esc(t("Copy link"))}</span></button>
      </div>
    </div>
    <div id="sitePreview"></div>
    ${tables.length ? `<div class="w-card"><h3>${esc(t("Saved data"))}</h3><ul class="plain-list">${tables.map((tb) => `<li dir="auto"><b>${esc(tb.label || tb.name)}</b> · ${esc(accessText(tb.visitors))}<br><span class="muted">${esc(tb.columns.map((c) => c.label || c.name).join(", "))}</span></li>`).join("")}</ul>
      <p class="muted small">${esc(t("To see what people sent, open Supabase → Table Editor."))}</p></div>` : ""}
    <div class="w-card"><h3>${esc(t("Changes"))}</h3>
      <ul class="plain-list">${(site.history || []).map((h, i) => `<li><span dir="auto">${esc(h.request)}</span><br><span class="muted small">${esc(fmt.format(new Date(h.at)))}${i === 0 ? " · " + esc(t("current")) : ""}</span></li>`).join("") || `<li class="muted">${esc(t("Nothing yet."))}</li>`}</ul>
      <button class="btn" data-a="versions">${wizIcons.history}<span>${esc(t("Go back to an earlier version…"))}</span></button>
    </div>`);
  let files = null;
  const getFiles = async () => (files ??= (await api("files", { slug })).files);
  scr.body.onclick = async (e) => {
    const b = e.target.closest("[data-a]");
    if (!b) return;
    const a = b.dataset.a;
    if (a === "copy") { copyText(site.url); toast(t("Link copied")); }
    if (a === "change") startWizard({ kind: "change", slug, title: site.title, description: site.description, tables, siteLang: site.lang });
    if (a === "download" || a === "preview") {
      b.disabled = true;
      try {
        const f = await getFiles();
        if (a === "download") {
          const kind = downloadSite(slug, f, tables.length || hasDataRef(f) ? dataJs(C.cfg.supabaseUrl, C.cfg.supabaseAnonKey, slug) : null);
          toast(kind === "html" ? t("Downloaded as one HTML file") : t("Downloaded as a zip file"));
        } else {
          const box = $("#sitePreview");
          if (box.innerHTML) box.innerHTML = "";
          else mountPreview(box, f, dataStub(null, tables));
        }
      } catch (ex) { toast(ex.message); }
      b.disabled = false;
    }
    if (a === "versions") openVersions(site);
  };
}

async function openVersions(site) {
  const fmt = dateFmt({ month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  await openDialog({
    title: t("Earlier versions"),
    wide: true,
    html: `<p class="dlg-sub">${esc(t("Going back changes the website's pages to how they were. Saved data is not changed."))}</p><div id="verList">${loadingHtml()}</div>`,
    actions: [{ label: t("Close"), value: null }],
    onMount: async (dlg, close) => {
      const box = dlg.querySelector("#verList");
      let list;
      try { list = (await api("versions", { slug: site.slug })).versions; }
      catch (e) { box.innerHTML = `<p class="form-error">${esc(e.message)}</p>`; return; }
      box.innerHTML = `<ul class="plain-list">${list.map((v, i) => `<li class="ver-row"><div><span dir="auto">${esc(v.message)}</span><br><span class="muted small">${esc(fmt.format(new Date(v.date)))}</span></div>
        ${i === 0 ? `<span class="pill">${esc(t("current"))}</span>` : `<button class="btn" data-sha="${esc(v.sha)}">${esc(t("Go back to this"))}</button>`}</li>`).join("")}</ul>`;
      box.addEventListener("click", async (e) => {
        const b = e.target.closest("[data-sha]");
        if (!b) return;
        if (!(await confirmDialog(t("Go back to this version?"), t("The website will look like it did then. You can always come back to the newest version the same way."), t("Go back")))) return;
        b.disabled = true;
        try {
          await api("restore", { slug: site.slug, sha: b.dataset.sha });
          toast(t("Done. The website updates in about a minute."), 4000);
          close();
          renderSite(site.slug);
        } catch (ex) { toast(ex.message, 5000); b.disabled = false; }
      });
    },
  });
}

/* ---------------- preview ---------------- */
let previewState = null; // { frame, files, data, page }
function mountPreview(box, files, dataScript) {
  const pages = pagesOf(files);
  previewState = { files, data: dataScript, page: pages[0] || "index.html", frame: null, box };
  box.innerHTML = `<div class="preview">
      <div class="preview-bar">
        <div class="seg" role="tablist">${pages.length > 1 ? pages.map((p) => `<button type="button" data-page="${esc(p)}" dir="ltr">${esc(p.replace(/\.html?$/, ""))}</button>`).join("") : ""}</div>
        <div class="grow"></div>
        <div class="seg"><button type="button" data-w="phone" aria-label="${esc(t("Phone size"))}">${wizIcons.phone}</button><button type="button" data-w="full" aria-label="${esc(t("Full width"))}">${wizIcons.desktop}</button></div>
      </div>
      <div class="preview-stage"><iframe class="preview-frame" sandbox="allow-scripts allow-forms allow-modals" title="${esc(t("Preview"))}"></iframe></div>
      <p class="muted small preview-note">${esc(t("Preview: forms work here but nothing is saved."))}</p>
    </div>`;
  previewState.frame = box.querySelector("iframe");
  const width = localStorage.getItem("sage-preview-w") || (matchMedia("(max-width: 820px)").matches ? "full" : "phone");
  setPreviewWidth(width);
  box.querySelector(".preview-bar").addEventListener("click", (e) => {
    const p = e.target.closest("[data-page]");
    if (p) showPage(p.dataset.page);
    const w = e.target.closest("[data-w]");
    if (w) { setPreviewWidth(w.dataset.w); localStorage.setItem("sage-preview-w", w.dataset.w); }
  });
  showPage(previewState.page);
}
function setPreviewWidth(w) {
  const box = previewState.box;
  box.querySelector(".preview").classList.toggle("phone", w === "phone");
  box.querySelectorAll("[data-w]").forEach((b) => b.classList.toggle("on", b.dataset.w === w));
}
function showPage(page) {
  if (!previewState) return;
  previewState.page = page;
  previewState.frame.srcdoc = inlinePage(previewState.files, page, { dataScript: previewState.data, preview: true });
  previewState.box.querySelectorAll("[data-page]").forEach((b) => b.classList.toggle("on", b.dataset.page === page));
}
function onPreviewMessage(e) {
  if (!previewState || e.source !== previewState.frame?.contentWindow) return;
  const href = e.data?.sagePreviewNav;
  if (typeof href !== "string") return;
  const target = resolvePath(previewState.page, href);
  if (previewState.files[target] != null) showPage(target);
  else toast(t("That link goes to a page that doesn't exist yet."));
}
const hasDataRef = (files) => Object.entries(files).some(([p, c]) => /\.html?$/i.test(p) && /src=["']?(\.\/)?data\.js/i.test(c));

/* ---------------- the wizard ---------------- */
// Steps: start → (name | pick) → describe → data → plan → build → done
let W = null;

function blankWizard(kind = "new") {
  return {
    kind, step: "start", slug: "", name: "", title: "", description0: "", tables: [], current: null,
    description: "", siteKind: "", style: "", siteLang: isAr() ? "ar" : "en",
    data: "none", dataWhat: [], dataNotes: "",
    planText: "", plan: "", spec: null, planLines: [], planDanger: false, planError: "", feedback: "",
    built: null, buildText: "", summary: "", changeNote: "", published: null, files: [],
  };
}
let savedFilesJson = null;
function saveWizard() {
  try {
    const { current, files, ...rest } = W;
    localStorage.setItem(W_KEY, JSON.stringify(rest));
  } catch { /* too big or private mode: fine */ }
  try {
    const json = JSON.stringify(W.files || []);
    if (json !== savedFilesJson) { localStorage.setItem(W_FILES_KEY, json); savedFilesJson = json; }
  } catch { /* too big: the files stay for this visit only */ }
}
function loadWizard() {
  try {
    const w = JSON.parse(localStorage.getItem(W_KEY) || "null");
    if (w && w.step) {
      let files = [];
      try { files = JSON.parse(localStorage.getItem(W_FILES_KEY) || "[]"); } catch { /* ignore */ }
      return { ...blankWizard(w.kind), ...w, files: Array.isArray(files) ? files : [] };
    }
  } catch { /* ignore */ }
  return null;
}
export function clearWizard() { localStorage.removeItem(W_KEY); localStorage.removeItem(W_FILES_KEY); savedFilesJson = null; W = null; }

// "Attach files" for a wizard step: chips + a button. Keeps W.files up to date.
function filesField(help) {
  return `<div class="field w-files"><span>${esc(t("Files (optional)"))}</span>
      <p class="w-help small">${esc(help)}</p>
      <div class="att-row" id="wAtt" hidden></div>
      <button type="button" class="btn" id="wAttBtn">${clip}<span>${esc(t("Attach files"))}</span></button>
    </div>`;
}
function mountFiles(onChange) {
  const row = $("#wAtt"), btn = $("#wAttBtn");
  if (!row || !btn) return null;
  btn.style.display = "inline-flex"; btn.style.alignItems = "center"; btn.style.gap = "8px";
  const list = new AttachList({ row, onChange: () => {
    W.files = list.ready.map(savedFile);
    saveWizard();
    onChange?.(list);
  } });
  list.set(W.files);
  btn.addEventListener("click", () => pickFiles((f) => list.add(f)));
  return list;
}

// The Wizard button: carry on with an unfinished wizard, or start a new one.
export function openWizard() {
  const d = W || loadWizard();
  if (d && !["start", "done"].includes(d.step)) {
    W = d;
    if (location.hash === "#/wizard") renderWizard();
    else C.navigate("#/wizard");
  } else startWizard({ kind: "start" });
}

export function startWizard(opts = {}) {
  busy?.abort();
  W = blankWizard(opts.kind === "change" ? "change" : "new");
  if (opts.kind === "change" && opts.slug) {
    Object.assign(W, { slug: opts.slug, title: opts.title || opts.slug, description0: opts.description || "", tables: opts.tables || [], siteLang: opts.siteLang || W.siteLang, step: "describe", fromSite: true, url: cache.base ? cache.base + opts.slug + "/" : "" });
    W.data = W.tables.length ? "yes" : "none";
  } else if (opts.kind === "new") W.step = "name";
  else W.step = "start";
  saveWizard();
  if (location.hash === "#/wizard") renderWizard();
  else C.navigate("#/wizard");
}

const STEPS = { new: ["start", "name", "describe", "data", "plan", "build"], change: ["start", "pick", "describe", "data", "plan", "build"] };
function stepNo() {
  const list = STEPS[W.kind];
  const i = list.indexOf(W.step);
  return i < 0 ? null : { n: i + 1, of: list.length };
}
function go(step) { busy?.abort(); W.step = step; saveWizard(); renderWizard(); }
function wizardBack() {
  if (!W || W.step === "start" || W.step === "done") { C.navigate(W?.step === "done" ? "#/sites" : "#/"); return; }
  const list = STEPS[W.kind];
  const i = list.indexOf(W.step);
  if (W.kind === "change" && W.step === "describe" && W.fromSite) { C.navigate(`#/site/${W.slug}`); return; }
  go(list[Math.max(0, i - 1)]);
}

async function renderWizard() {
  scr.body.onclick = null;
  scr.body.oninput = null;
  if (!W) W = loadWizard() || blankWizard();
  setTitle(W.kind === "change" && W.slug ? t("Change: {name}", { name: W.title || W.slug }) : t("Website Wizard"));
  if (W.step === "start" || W.step === "name" || W.step === "pick") paint(loadingHtml());
  if (!(await gate())) return;
  const s = stepNo();
  const head = s ? `<div class="w-progress"><span>${esc(t("Step {n} of {of}", s))}</span><div class="w-dots">${STEPS[W.kind].map((x, i) => `<i class="${i < s.n ? "on" : ""}"></i>`).join("")}</div>${s.n > 1 ? `<button type="button" class="link-btn small" data-restart>${esc(t("Start over"))}</button>` : ""}</div>` : "";
  const fn = { start: stepStart, name: stepName, pick: stepPick, describe: stepDescribe, data: stepData, plan: stepPlan, build: stepBuild, done: stepDone }[W.step] || stepStart;
  await fn(head);
}

/* step 1: new or change */
async function stepStart(head) {
  let sites = [];
  try { sites = await loadSites(); } catch { /* list stays empty */ }
  paint(`${head}<h2 class="w-q">${esc(t("What would you like to do?"))}</h2>
    <div class="w-choices">
      <button class="w-choice" data-a="new">${wizIcons.plus}<b>${esc(t("New website"))}</b><span>${esc(t("Make a new website from a description."))}</span></button>
      <button class="w-choice" data-a="change" ${sites.length ? "" : "disabled"}>${wizIcons.wand}<b>${esc(t("Change a website"))}</b><span>${esc(sites.length ? t("Update one of your {n} websites.", { n: sites.length }) : t("You don't have any websites yet."))}</span></button>
    </div>`);
  scr.body.onclick = (e) => {
    const b = e.target.closest("[data-a]");
    if (!b) return;
    W = blankWizard(b.dataset.a);
    go(b.dataset.a === "new" ? "name" : "pick");
  };
}

/* step 2 (new): the name */
let nameTimer = 0, nameSeq = 0;
async function stepName(head) {
  paint(`${head}<h2 class="w-q">${esc(t("What's the project called?"))}</h2>
    <p class="w-help">${esc(t("It becomes part of the website's address, so keep it short."))}</p>
    <label class="field"><span>${esc(t("Project name"))}</span>
      <input id="wName" maxlength="40" autocomplete="off" spellcheck="false" placeholder="${esc(t("for example: My Bakery"))}" dir="auto"></label>
    <div class="w-addr" id="wAddr"></div>
    <div class="w-actions"><button class="btn primary" data-a="next" disabled>${esc(t("Next"))}</button></div>`);
  const input = $("#wName"), addr = $("#wAddr"), next = scr.body.querySelector('[data-a="next"]');
  input.value = W.name;
  const check = () => {
    W.name = input.value;
    const slug = slugify(input.value);
    W.slug = slug;
    next.disabled = true;
    clearTimeout(nameTimer);
    if (!input.value.trim()) { addr.innerHTML = ""; return; }
    if (!validSlug(slug)) {
      addr.innerHTML = `<span class="bad">${esc(t("Use at least 2 letters or numbers (English letters, starting with a letter)."))}</span>`;
      return;
    }
    addr.innerHTML = `<span class="muted"><span class="spin"></span> ${esc(t("Checking the name…"))}</span>`;
    const seq = ++nameSeq;
    nameTimer = setTimeout(async () => {
      let r;
      try { r = await api("check_name", { slug }); } catch (e) { if (seq === nameSeq) addr.innerHTML = `<span class="bad">${esc(e.message)}</span>`; return; }
      if (seq !== nameSeq) return;
      if (r.ok) {
        addr.innerHTML = `${wizIcons.ok}<span>${esc(t("Free. The address will be:"))} <b dir="ltr">${esc(r.url)}</b></span>`;
        addr.className = "w-addr good";
        next.disabled = false;
        W.url = r.url;
      } else {
        addr.className = "w-addr";
        addr.innerHTML = `<span class="bad">${esc(r.reason === "taken" ? t("This name is already used. Try another one.") : t("Use at least 2 letters or numbers (English letters, starting with a letter)."))}</span>`;
      }
    }, 350);
  };
  input.addEventListener("input", check);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !next.disabled) next.click(); });
  if (W.name) check();
  setTimeout(() => input.focus(), 50);
  next.addEventListener("click", () => {
    if (!W.title) W.title = W.name.trim();
    go("describe");
  });
}

/* step 2 (change): pick a website */
async function stepPick(head) {
  let sites;
  try { sites = await loadSites(true); } catch (e) { paint(`<p class="form-error">${esc(e.message)}</p>`); return; }
  paint(`${head}<h2 class="w-q">${esc(t("Which website?"))}</h2>
    <div class="site-grid">${sites.map((s) => `<button class="site-card" data-slug="${esc(s.slug)}"><span class="site-ic">${wizIcons.globe}</span><b dir="auto">${esc(s.title || s.slug)}</b>
      ${s.description ? `<span class="site-desc" dir="auto">${esc(s.description)}</span>` : ""}<span class="site-meta" dir="ltr">/${esc(s.slug)}/</span></button>`).join("")}</div>`);
  scr.body.onclick = (e) => {
    const b = e.target.closest("[data-slug]");
    if (!b) return;
    const s = sites.find((x) => x.slug === b.dataset.slug);
    Object.assign(W, { slug: s.slug, title: s.title, description0: s.description, tables: s.tables || [], siteLang: s.lang || W.siteLang, data: (s.tables || []).length ? "yes" : "none", url: s.url, current: null, built: null, planText: "" });
    go("describe");
  };
}

/* step 3: describe */
const KINDS = ["Landing page", "Portfolio", "Restaurant or café", "Shop list", "Blog", "Event", "Contact page", "Something else"];
const STYLES = ["Calm and simple", "Bold and colorful", "Elegant", "Playful", "Professional"];
function chipRow(name, list, value) {
  return `<div class="w-chips" data-group="${name}">${list.map((x) => `<button type="button" class="chip${value === x ? " on" : ""}" data-v="${esc(x)}">${esc(t(x))}</button>`).join("")}</div>`;
}
async function stepDescribe(head) {
  const change = W.kind === "change";
  paint(`${head}<h2 class="w-q">${esc(change ? t("What should change?") : t("Describe your website"))}</h2>
    <p class="w-help">${esc(change ? t("Say it in your own words, for example: make the header green and add an opening hours section.") : t("Say who it's for and what should be on it. The more you say, the closer the first try will be."))}</p>
    <label class="field"><textarea id="wDesc" rows="6" dir="auto" maxlength="6000" placeholder="${esc(change ? t("What should be different?") : t("For example: A website for my bakery in Amman with our menu, opening hours, a few photos and a contact form."))}"></textarea></label>
    ${filesField(t("For example a menu, a price list, a flyer or your notes (PDF, Word, Excel, photos). The AI uses the text in them. Photos can't be put on the website yet."))}
    ${change ? "" : `<div class="field"><span>${esc(t("Kind of website (optional)"))}</span>${chipRow("siteKind", KINDS, W.siteKind)}</div>
    <div class="field"><span>${esc(t("Look (optional)"))}</span>${chipRow("style", STYLES, W.style)}</div>`}
    <div class="field"><span>${esc(t("Language of the website"))}</span>
      <div class="w-chips" data-group="siteLang">${[["en", "English"], ["ar", "العربية"], ["both", "Both"]].map(([v, l]) => `<button type="button" class="chip${W.siteLang === v ? " on" : ""}" data-v="${v}">${esc(t(l))}</button>`).join("")}</div></div>
    <div class="w-actions"><button class="btn primary" data-a="next">${esc(t("Next"))}</button></div>`);
  const ta = $("#wDesc");
  ta.value = W.description;
  const files = mountFiles(() => { W.planText = ""; W.built = null; saveWizard(); });
  setTimeout(() => ta.focus(), 50);
  ta.addEventListener("input", () => { W.description = ta.value; saveWizard(); });
  scr.body.onclick = (e) => {
    const chip = e.target.closest(".w-chips .chip");
    if (chip) {
      const g = chip.parentElement.dataset.group;
      W[g] = W[g] === chip.dataset.v && g !== "siteLang" ? "" : chip.dataset.v;
      chip.parentElement.querySelectorAll(".chip").forEach((c) => c.classList.toggle("on", c.dataset.v === W[g]));
      saveWizard();
      return;
    }
    if (e.target.closest('[data-a="next"]')) {
      if (files?.reading) { toast(t("Wait a moment: the files are still being read.")); return; }
      if (!ta.value.trim() && !W.files.length) { ta.focus(); toast(t("Please describe it in a few words first.")); return; }
      if (!ta.value.trim()) ta.value = W.kind === "change" ? t("Use the attached files.") : t("Make a website from the attached files.");
      W.description = ta.value.trim();
      W.planText = ""; W.built = null;
      go("data");
    }
  };
}

/* step 4: data or not */
const DATA_WHAT = ["Messages from a contact form", "A sign-up or waiting list", "Orders", "Bookings", "A list I keep up to date (menu, products, events)"];
async function stepData(head) {
  const has = W.tables.length;
  paint(`${head}<h2 class="w-q">${esc(t("Does the website need to save anything?"))}</h2>
    <p class="w-help">${esc(t("Most websites don't. Choose \"Save information\" for forms people fill in, or lists you want to update later."))}</p>
    ${has ? `<p class="w-note" dir="auto">${esc(t("This website already saves: {list}", { list: W.tables.map((x) => x.label || x.name).join(", ") }))}</p>` : ""}
    <div class="w-choices">
      <button class="w-choice${W.data === "none" ? " on" : ""}" data-data="none">${wizIcons.globe}<b>${esc(has ? t("No new data") : t("Just a website"))}</b><span>${esc(has ? t("Keep the saved data as it is.") : t("Pages only. Nothing is saved."))}</span></button>
      <button class="w-choice${W.data === "yes" ? " on" : ""}" data-data="yes">${icons.db}<b>${esc(has ? t("Change the saved data") : t("Save information"))}</b><span>${esc(t("Forms, sign-ups, orders, or lists you manage."))}</span></button>
    </div>
    <div id="wDataMore" ${W.data === "yes" ? "" : "hidden"}>
      <div class="field"><span>${esc(t("What should it save?"))}</span>
        <div class="w-chips multi">${DATA_WHAT.map((x) => `<button type="button" class="chip${W.dataWhat.includes(x) ? " on" : ""}" data-what="${esc(x)}">${esc(t(x))}</button>`).join("")}</div></div>
      <label class="field"><span>${esc(t("Anything else about it? (optional)"))}</span>
        <textarea id="wDataNotes" rows="3" dir="auto" maxlength="1000" placeholder="${esc(t("For example: the order form asks for name, phone and pickup time."))}"></textarea></label>
    </div>
    <div class="w-actions"><button class="btn primary" data-a="next">${esc(t("Next"))}</button></div>`);
  const notes = $("#wDataNotes");
  notes.value = W.dataNotes;
  notes.addEventListener("input", () => { W.dataNotes = notes.value; saveWizard(); });
  scr.body.onclick = (e) => {
    const c = e.target.closest("[data-data]");
    if (c) {
      W.data = c.dataset.data;
      scr.body.querySelectorAll("[data-data]").forEach((x) => x.classList.toggle("on", x === c));
      $("#wDataMore").hidden = W.data !== "yes";
      saveWizard();
      return;
    }
    const w = e.target.closest("[data-what]");
    if (w) {
      const v = w.dataset.what;
      W.dataWhat = W.dataWhat.includes(v) ? W.dataWhat.filter((x) => x !== v) : [...W.dataWhat, v];
      w.classList.toggle("on", W.dataWhat.includes(v));
      saveWizard();
      return;
    }
    if (e.target.closest('[data-a="next"]')) { W.planText = ""; W.built = null; go("plan"); }
  };
}

function requestBody() {
  return {
    site: { slug: W.slug, title: W.title },
    request: {
      kind: W.kind, description: W.description, siteKind: W.siteKind, style: W.style, siteLang: W.siteLang,
      data: W.data, dataNotes: [...W.dataWhat, W.dataNotes].filter(Boolean).join(". "),
    },
    tables: W.tables,
    uiLang: isAr() ? "ar" : "en",
    ...(W.files?.length ? { attachments: filesBlock(W.files) } : {}),
  };
}

// Streams one AI answer; continues by itself when it gets cut off.
async function streamAI(task, body, onText, isDone) {
  busy?.abort();
  const ctrl = new AbortController();
  busy = ctrl;
  let text = "";
  for (let round = 0; round < 4; round++) {
    const partial = text;
    let cut = false;
    try {
      await C.ai.siteStream(task, round ? { ...body, partial } : body, ctrl.signal, (d) => { text += d; onText(text); });
    } catch (e) {
      if (e.name === "AbortError") throw e;
      if (!text || text === partial) throw e;
      cut = true;
    }
    if (isDone(text) || (!cut && task === "site_plan")) break;
    if (round === 3) break;
  }
  if (busy === ctrl) busy = null;
  return text;
}

/* step 5: the plan */
async function stepPlan(head) {
  paint(`${head}<h2 class="w-q">${esc(t("Here's the plan"))}</h2>
    <div class="w-card plan-card"><div class="md plan-text" id="wPlan" dir="auto"></div><div id="wPlanData"></div></div>
    ${W.kind === "new" ? `<label class="field" id="wTitleBox" hidden><span>${esc(t("Website title"))}</span><input id="wTitle" maxlength="80" dir="auto"></label>` : ""}
    <div id="wPlanFb" hidden><label class="field"><span>${esc(t("What should be different?"))}</span><textarea id="wFb" rows="3" dir="auto" maxlength="3000"></textarea></label></div>
    <div class="w-actions" id="wPlanActs"></div>`);
  const box = $("#wPlan"), acts = $("#wPlanActs"), dataBox = $("#wPlanData");
  const showActs = (state) => {
    acts.innerHTML = state === "busy"
      ? `<button class="btn" data-a="stop">${esc(t("Stop"))}</button>`
      : state === "error"
        ? `<button class="btn primary" data-a="again">${esc(t("Try again"))}</button>`
        : `<button class="btn" data-a="fb">${esc(t("Change something"))}</button><button class="btn primary" data-a="ok" ${W.planError ? "disabled" : ""}>${esc(t("Looks good, build it"))}</button>`;
  };
  const showData = () => {
    if (W.planError) { dataBox.innerHTML = `<p class="form-error" dir="auto">${esc(W.planError)}</p>`; return; }
    if (!W.planLines.length) { dataBox.innerHTML = ""; return; }
    dataBox.innerHTML = `<div class="plan-data"><b>${esc(t("Saved data"))}</b><ul>${W.planLines.map((l) => `<li class="${l.danger ? "danger-text" : ""}" dir="auto">${esc(l.text)}</li>`).join("")}</ul></div>`;
  };
  const showTitle = () => {
    const tb = $("#wTitleBox");
    if (!tb) return;
    tb.hidden = false;
    const ti = $("#wTitle");
    ti.value = W.title;
    ti.oninput = () => { W.title = ti.value; saveWizard(); };
  };
  const run = async (feedback = "") => {
    showActs("busy");
    W.planError = ""; W.planLines = []; W.spec = null;
    dataBox.innerHTML = "";
    box.innerHTML = `<p class="muted"><span class="spin"></span> ${esc(t("Thinking about your website…"))}</p>`;
    const body = { ...requestBody(), ...(feedback ? { feedback, previousPlan: W.plan } : {}) };
    try {
      const text = await streamAI("site_plan", body, (txt) => { C.renderMarkdown(box, parsePlan(txt).plan || "…"); }, () => true);
      const p = parsePlan(text);
      Object.assign(W, { planText: text, plan: p.plan, spec: p.spec });
      if (p.title && W.kind === "new" && (!W.title || W.title === W.name.trim())) W.title = p.title;
      C.renderMarkdown(box, p.plan);
      if (p.specError) W.planError = t("The plan's data part came out wrong. Press \"Change something\" and ask again.");
      if (p.spec) {
        try {
          const c = await api("check", { slug: W.slug, spec: p.spec });
          W.planLines = c.lines; W.planDanger = c.dangerous; W.finalTables = c.tables;
        } catch (e) { W.planError = e.message; }
      } else W.finalTables = W.tables;
      saveWizard();
      showData(); showTitle(); showActs("ready");
    } catch (e) {
      if (e.name === "AbortError") { showActs("error"); box.innerHTML = `<p class="muted">${esc(t("Stopped."))}</p>`; return; }
      box.innerHTML = `<p class="form-error" dir="auto">${esc(e.message)}</p>`;
      showActs("error");
    }
  };
  scr.body.onclick = (e) => {
    const b = e.target.closest("[data-a]");
    if (!b) return;
    const a = b.dataset.a;
    if (a === "stop") busy?.abort();
    if (a === "again") run();
    if (a === "fb") {
      const fb = $("#wPlanFb");
      if (fb.hidden) { fb.hidden = false; $("#wFb").focus(); b.textContent = t("Update the plan"); return; }
      const v = $("#wFb").value.trim();
      if (!v) { $("#wFb").focus(); return; }
      $("#wFb").value = ""; fb.hidden = true;
      run(v);
    }
    if (a === "ok") { W.built = null; go("build"); }
  };
  if (W.planText) {
    C.renderMarkdown(box, W.plan);
    showData(); showTitle(); showActs("ready");
  } else run();
}

/* step 6: build, preview, publish */
async function currentFiles() {
  if (W.kind !== "change") return {};
  if (!W.current) W.current = (await api("files", { slug: W.slug })).files;
  return W.current;
}
function siteTables() { return W.finalTables || W.tables || []; }
function needsData(files) { return siteTables().length > 0 || hasDataRef(files); }

async function stepBuild(head) {
  paint(`${head}<div id="wBuild"></div>`);
  const root = $("#wBuild");
  const progress = (text, file, size) => {
    root.innerHTML = `<div class="w-card build-card"><div class="build-anim">${wizIcons.wand}</div>
      <h2 class="w-q">${esc(text)}</h2>
      <p class="muted" id="wBuildInfo">${file ? esc(t("Writing {file}…", { file })) : ""}${size ? " · " + esc(fmtSize(size)) : ""}</p>
      <div class="w-actions center"><button class="btn" data-a="stop">${esc(t("Stop"))}</button></div></div>`;
  };
  const showResult = () => {
    const files = W.built.files;
    root.innerHTML = `<h2 class="w-q">${esc(W.kind === "new" ? t("Your website is ready to look at") : t("Here's the changed website"))}</h2>
      ${W.summary ? `<p class="w-help" dir="auto">${esc(W.summary)}</p>` : ""}
      <div id="wPrev"></div>
      <div id="wAsk" hidden><label class="field"><span>${esc(t("What should be different?"))}</span><textarea id="wAskText" rows="3" dir="auto" maxlength="3000"></textarea></label>
        ${filesField(t("Add or remove files the AI should use for this change."))}</div>
      <div class="w-actions">
        <button class="btn" data-a="ask">${esc(t("Ask for changes"))}</button>
        <button class="btn" data-a="download">${wizIcons.download}<span>${esc(t("Download"))}</span></button>
        <button class="btn primary" data-a="publish">${esc(t("Publish"))}</button>
      </div>`;
    mountPreview($("#wPrev"), files, dataStub(W.spec, siteTables()));
    askFiles = mountFiles();
  };
  let askFiles = null;
  const build = async (fixNote = "") => {
    const base = W.built ? W.built.files : await currentFiles();
    progress(fixNote ? t("Making your changes…") : W.kind === "new" ? t("Building your website…") : t("Changing your website…"));
    const body = {
      ...requestBody(),
      request: { ...requestBody().request, kind: W.built || W.kind === "change" ? "change" : "new", description: W.description },
      plan: W.plan, spec: W.spec, files: base, fixNote,
    };
    let last = 0;
    const text = await streamAI("site_build", body, (txt) => {
      const now = performance.now();
      if (now - last < 150) return;
      last = now;
      const info = $("#wBuildInfo");
      if (info) info.textContent = (parseBuild(txt).writing ? t("Writing {file}…", { file: parseBuild(txt).writing }) : t("Thinking…")) + " · " + fmtSize(txt.length);
    }, (txt) => parseBuild(txt).complete);
    const parsed = parseBuild(text);
    if (!parsed.complete && !Object.keys(parsed.files).length && !parsed.edits.length) throw new Error(t("The AI's answer was cut off or empty. Try again, or ask for a smaller website."));
    let { files, failed } = applyBuild(base, parsed);
    if (failed.length) {
      // One more try: ask for those files whole.
      const retry = await streamAI("site_build", { ...body, files, fixNote: `Your edits for ${failed.join(", ")} could not be applied because the FIND text was not found exactly. Send those files whole with <<<FILE>>> blocks instead.` },
        () => {}, (txt) => parseBuild(txt).complete);
      const r2 = applyBuild(files, parseBuild(retry));
      if (r2.failed.length) throw new Error(t("Some changes couldn't be made. Try again."));
      files = r2.files;
    }
    if (!files["index.html"]) throw new Error(t("The website has no home page (index.html). Try again."));
    W.built = { files, deletes: [...new Set([...(W.built?.deletes || []), ...parsed.deletes])] };
    W.summary = parsed.summary;
    saveWizard();
    showResult();
  };
  const runBuild = async (fixNote) => {
    try { await build(fixNote); }
    catch (e) {
      root.innerHTML = `<div class="w-card"><p class="${e.name === "AbortError" ? "muted" : "form-error"}" dir="auto">${esc(e.name === "AbortError" ? t("Stopped.") : e.message)}</p>
        <div class="w-actions">${W.built ? `<button class="btn" data-a="show">${esc(t("Back to the preview"))}</button>` : ""}<button class="btn primary" data-a="retry">${esc(t("Try again"))}</button></div></div>`;
      root.dataset.fix = fixNote || "";
    }
  };
  scr.body.onclick = async (e) => {
    const b = e.target.closest("[data-a]");
    if (!b) return;
    const a = b.dataset.a;
    if (a === "stop") busy?.abort();
    if (a === "retry") runBuild(root.dataset.fix || "");
    if (a === "show") showResult();
    if (a === "download") {
      const kind = downloadSite(W.slug, W.built.files, needsData(W.built.files) ? dataJs(C.cfg.supabaseUrl, C.cfg.supabaseAnonKey, W.slug) : null);
      toast(kind === "html" ? t("Downloaded as one HTML file") : t("Downloaded as a zip file"));
    }
    if (a === "ask") {
      const box = $("#wAsk");
      if (box.hidden) { box.hidden = false; $("#wAskText").focus(); b.textContent = t("Make these changes"); b.classList.add("primary"); return; }
      if (askFiles?.reading) { toast(t("Wait a moment: the files are still being read.")); return; }
      let v = $("#wAskText").value.trim();
      if (!v && askFiles?.ready.length) v = t("Use the attached files.");
      if (!v) { $("#wAskText").focus(); return; }
      W.changeNote = v;
      runBuild(v);
    }
    if (a === "publish") publishFlow();
  };
  if (W.built) showResult();
  else runBuild("");
}

const fmtSize = (n) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`);

async function publishFlow() {
  const original = W.kind === "change" ? await currentFiles() : {};
  const files = { ...W.built.files };
  const useData = needsData(files);
  if (useData) files["data.js"] = dataJs(C.cfg.supabaseUrl, C.cfg.supabaseAnonKey, W.slug);
  const changed = Object.keys(files).filter((p) => p !== "data.js" && original[p] !== files[p]);
  const added = changed.filter((p) => original[p] == null);
  const edited = changed.filter((p) => original[p] != null);
  const removed = [...new Set([...W.built.deletes, ...Object.keys(original).filter((p) => !(p in files))])].filter((p) => original[p] != null);
  if (!changed.length && !removed.length && !W.planLines.length) { toast(t("Nothing changed, so there is nothing to publish.")); return; }
  const url = W.url || (cache.base ? cache.base + W.slug + "/" : "");
  const list = (label, arr) => arr.length ? `<li><b>${esc(label)}</b> <span dir="ltr">${arr.map(esc).join(", ")}</span></li>` : "";
  let confirmed = !W.planDanger;
  const ok = await openDialog({
    title: W.kind === "new" ? t("Publish this website?") : t("Publish these changes?"),
    html: `<div class="publish-card">
        <p>${esc(t("Address"))}: <b dir="ltr">${esc(url)}</b></p>
        <ul class="plain-list">
          ${list(t("New pages and files:"), added)}${list(t("Changed:"), edited)}${list(t("Removed:"), removed)}
          ${W.planLines.map((l) => `<li class="${l.danger ? "danger-text" : ""}" dir="auto">${esc(l.text)}</li>`).join("")}
        </ul>
        ${W.planDanger ? `<label class="danger-box"><input type="checkbox" id="pubConfirm"> <span>${esc(t("I understand that saved data will be deleted and can't be brought back."))}</span></label>` : ""}
        <p class="muted small">${esc(t("It goes live on GitHub Pages about a minute after you publish. Every publish is saved, so you can go back later."))}</p>
      </div>`,
    actions: [
      { label: t("Cancel"), value: false },
      { label: t("Publish"), kind: W.planDanger ? "danger" : "primary", onClick: (close) => {
        if (W.planDanger && !document.getElementById("pubConfirm")?.checked) { toast(t("Tick the box to confirm.")); return; }
        confirmed = true;
        close(true);
      } },
    ],
  });
  if (!ok || !confirmed) return;
  const root = $("#wBuild");
  root.innerHTML = `<div class="w-card build-card"><div class="build-anim">${wizIcons.globe}</div><h2 class="w-q">${esc(t("Publishing…"))}</h2><p class="muted" id="wPubInfo">${esc(t("Saving the pages and the data tables."))}</p></div>`;
  let r;
  try {
    r = await api("publish", {
      slug: W.slug, title: (W.title || W.slug).trim(), description: (W.description0 || W.description).slice(0, 200),
      lang: W.siteLang === "ar" ? "ar" : "en",
      request: W.kind === "new" ? W.description.slice(0, 300) : [W.description, W.changeNote].filter(Boolean).join(" / ").slice(0, 300),
      files: Object.fromEntries(Object.entries(files).filter(([p, c]) => original[p] !== c || p === "data.js")),
      delete: removed, spec: W.spec, confirm_delete: W.planDanger && confirmed,
    });
  } catch (e) {
    root.innerHTML = `<div class="w-card"><p class="form-error" dir="auto">${esc(e.message)}</p><div class="w-actions"><button class="btn primary" data-a="show">${esc(t("Back to the preview"))}</button></div></div>`;
    return;
  }
  cache.sites = null;
  W.published = { url: r.url, sha: r.sha, live: false };
  W.step = "done";
  saveWizard();
  renderWizard();
}

/* done */
async function stepDone() {
  const p = W.published || {};
  paint(`<div class="w-card done-card">
      <div class="done-ic">${wizIcons.ok}</div>
      <h2 class="w-q" id="wDoneTitle">${esc(p.live ? t("Your website is live!") : t("Published! Putting it online…"))}</h2>
      <p class="muted" id="wDoneNote">${esc(p.live ? "" : t("GitHub usually takes about a minute. The link works as soon as it's done."))}</p>
      <a class="site-link big" href="${esc(p.url)}" target="_blank" rel="noopener" dir="ltr">${esc(p.url)}</a>
      <div class="w-actions center">
        <a class="btn primary" href="${esc(p.url)}" target="_blank" rel="noopener">${wizIcons.open}<span>${esc(t("Open"))}</span></a>
        <button class="btn" data-a="copy">${icons.copy}<span>${esc(t("Copy link"))}</span></button>
        <button class="btn" data-a="download">${wizIcons.download}<span>${esc(t("Download"))}</span></button>
      </div>
      <div class="w-actions center">
        <button class="btn ghost" data-a="more">${wizIcons.wand}<span>${esc(t("Make another change"))}</span></button>
        <a class="btn ghost" href="#/sites">${esc(t("My websites"))}</a>
      </div>
    </div>`);
  scr.body.onclick = (e) => {
    const b = e.target.closest("[data-a]");
    if (!b) return;
    if (b.dataset.a === "copy") { copyText(p.url); toast(t("Link copied")); }
    if (b.dataset.a === "download" && W.built) {
      downloadSite(W.slug, W.built.files, needsData(W.built.files) ? dataJs(C.cfg.supabaseUrl, C.cfg.supabaseAnonKey, W.slug) : null);
    }
    if (b.dataset.a === "more") startWizard({ kind: "change", slug: W.slug, title: W.title, description: W.description0 || W.description.slice(0, 200), tables: siteTables(), siteLang: W.siteLang });
  };
  if (!p.live) waitLive(p);
}

async function waitLive(p) {
  const until = Date.now() + 150000;
  const step = W;
  while (Date.now() < until && W === step && W.step === "done" && location.hash === "#/wizard") {
    await new Promise((r) => setTimeout(r, 5000));
    let b;
    try { b = await api("pages"); } catch { continue; }
    if (b.status === "errored") { const n = $("#wDoneNote"); if (n) n.textContent = t("GitHub had a problem publishing. It usually fixes itself on the next publish."); return; }
    if (b.status === "built" && (!b.commit || b.commit === p.sha)) {
      p.live = true;
      saveWizard();
      const tt = $("#wDoneTitle"), n = $("#wDoneNote");
      if (tt) tt.textContent = t("Your website is live!");
      if (n) n.textContent = "";
      return;
    }
  }
}

function accessText(v = {}) {
  if (v.read && v.add) return t("visitors can see and add entries");
  if (v.read) return t("visitors can see it");
  if (v.add) return t("visitors can send entries (only you can see them)");
  return t("private");
}
