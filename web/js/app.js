// Sage: main app (screens, chat flow, sidebar, settings).
import { SupabaseStore, LocalStore, normalizeUsername, validUsername, validPin } from "./store.js";
import { RemoteAI, DemoAI } from "./ai.js";
import { renderMarkdown } from "./markdown.js";
import { $, esc, icons, toast, copyText, openDialog, confirmDialog, promptDialog, openMenu, closeMenu } from "./ui.js";
import { runAgent, newTurn, turnText, savedMeta, historyContent } from "./agent.js";
import { filesPreviewHtml } from "./diff.js";
import { t, isAr, setLang, translatePage } from "./i18n.js";
import { initWizard, routeScreen, openWizard, siteStatus, wizIcons } from "./wizard.js";
import { AttachList, pickFiles, savedFile, withFiles, chipHtml, showFileText } from "./attach.js";

/* ---------------- setup ---------------- */
const cfg = window.SAGE_CONFIG || {};
const APP_NAME = (cfg.appName || "Sage").trim();
const DEMO = !cfg.supabaseUrl || !cfg.supabaseAnonKey;
const store = DEMO ? new LocalStore() : new SupabaseStore(cfg.supabaseUrl, cfg.supabaseAnonKey);
const ai = DEMO ? new DemoAI(APP_NAME) : new RemoteAI(store);

const MODES = {
  fast: { label: t("Fast"), sub: t("Quick answers for everyday tasks"), icon: icons.bolt },
  think: { label: t("Thinking"), sub: t("Thinks first: better for hard problems, slower"), icon: icons.brain },
};
const SUGGESTIONS = [
  { icon: icons.write, label: t("Write"), text: t("Help me write a short, friendly message to ") },
  { icon: icons.learn, label: t("Learn"), text: t("Explain in simple words how ") },
  { icon: icons.code, label: t("Code"), text: t("Help me find the bug in this code:\n\n") },
  { icon: icons.life, label: t("Life stuff"), text: t("Give me some ideas for ") },
];

const S = {
  profile: null,
  chats: [],
  currentId: null,
  messages: [],
  gens: new Map(),    // chatId -> live reply { text, reasoning, thinkStart, thoughtMs, ctrl, mode }
  errors: new Map(),  // chatId -> error text shown under the chat
  editingId: null,
  search: "",
  searchHits: null,
  loadToken: 0,
  pinTo: null,        // id of the user message kept near the top while a reply streams
  conn: null,         // GitHub / Supabase links (from the "connect" function)
  draft: {},          // repo / project picked on the home screen, before the chat exists
};

const el = {
  boot: $("#boot"), auth: $("#auth"), app: $("#app"), main: $("#main"), sidebar: $("#sidebar"), scrim: $("#scrim"),
  chatList: $("#chatList"), search: $("#search"), chatTitle: $("#chatTitle"), scroller: $("#scroller"),
  thread: $("#thread"), spacer: $("#spacer"), home: $("#home"), greeting: $("#greeting"), suggestions: $("#suggestions"),
  composer: $("#composer"), input: $("#input"), sendBtn: $("#sendBtn"), modeBtn: $("#modeBtn"), modeLabel: $("#modeLabel"),
  homeSlot: $("#homeComposerSlot"), dockSlot: $("#dockComposerSlot"), toBottom: $("#toBottom"),
  meName: $("#meName"), meSub: $("#meSub"), meAvatar: $("#meAvatar"), ctxRow: $("#ctxRow"),
};

// Files waiting in the composer (see attach.js).
const attach = new AttachList({ row: $("#attRow"), onChange: () => updateSendBtn() });

const isTouch = matchMedia("(pointer: coarse)").matches;
const isPhone = () => matchMedia("(max-width: 820px)").matches;

/* ---------------- phone-app feel: no pinch / double-tap zoom ---------------- */
["gesturestart", "gesturechange", "gestureend"].forEach((ev) =>
  document.addEventListener(ev, (e) => e.preventDefault(), { passive: false }));
document.addEventListener("touchmove", (e) => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });

/* ---------------- start ---------------- */
translatePage();
document.querySelectorAll("[data-app-name]").forEach((n) => (n.textContent = APP_NAME));
document.title = APP_NAME;
el.input.placeholder = t("How can I help you today?");

initWizard({ ai, cfg, APP_NAME, DEMO, navigate, closeSidebar, openSidebar, renderMarkdown });
boot();

async function boot() {
  store.onSignedOut(() => { if (!el.app.hidden) showAuth(); });
  let user = null;
  try { user = await store.init(); } catch (e) { console.error(e); }
  if (user) startApp();
  else showAuth();
}

/* ---------------- sign in ---------------- */
let authMode = "signin";
function showAuth(message = "") {
  el.boot.hidden = true;
  el.app.hidden = true;
  el.auth.hidden = false;
  setAuthMode("signin");
  $("#authError").textContent = message;
  $("#authPin").value = "";
  if (!isTouch) setTimeout(() => $("#authUser").focus(), 50);
}
function setAuthMode(mode) {
  authMode = mode;
  const up = mode === "signup";
  $("#authSub").textContent = up ? t("Create your account") : t("Sign in to continue");
  $("#authSubmit").textContent = up ? t("Create account") : t("Sign in");
  $("#authSwitch").textContent = up ? t("Have an account? Sign in") : t("New here? Create an account");
  $("#inviteField").hidden = !up;
  $("#authPin").autocomplete = up ? "new-password" : "current-password";
  $("#authError").textContent = "";
}
$("#authSwitch").addEventListener("click", () => setAuthMode(authMode === "signin" ? "signup" : "signin"));
$("#authPin").addEventListener("input", (e) => { e.target.value = e.target.value.replace(/\D/g, "").slice(0, 8); });
$("#authForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = $("#authError");
  const username = normalizeUsername($("#authUser").value);
  const pin = $("#authPin").value.trim();
  if (!validUsername(username)) { err.textContent = t("Username must be 3 to 30 characters, without @."); return; }
  if (!validPin(pin)) { err.textContent = t("PIN must be 4 to 8 digits."); return; }
  const btn = $("#authSubmit");
  btn.disabled = true;
  err.textContent = "";
  try {
    if (authMode === "signup") await store.signUp(username, pin, $("#authInvite").value.trim());
    else await store.signIn(username, pin);
    el.auth.hidden = true;
    startApp();
  } catch (ex) {
    err.textContent = ex.message;
  } finally {
    btn.disabled = false;
  }
});

/* ---------------- app ---------------- */
async function startApp() {
  el.boot.hidden = false;
  try {
    S.profile = await store.getProfile();
    S.chats = await store.listChats();
  } catch (e) {
    console.error(e);
    if (!DEMO) { await store.signOut().catch(() => {}); }
    showAuth(e.message + " Is the database set up?");
    return;
  }
  el.boot.hidden = true;
  el.auth.hidden = true;
  el.app.hidden = false;
  renderMe();
  renderMode();
  renderSuggestions();
  renderChatList();
  route();
  loadConnections();
  showWizardButtons();
}

/* ---------------- Website Wizard entry points ---------------- */
// Only the owner builds websites: the buttons show once the server says so.
async function showWizardButtons() {
  let owner = DEMO;
  if (!DEMO) {
    try { owner = !!(await siteStatus()).owner; } catch (e) { console.warn(e); }
  }
  document.querySelectorAll("[data-owner-only]").forEach((n) => { n.hidden = !owner; });
}
$("#openWizard").addEventListener("click", () => { closeSidebar(); openWizard(); });
$("#homeWizard").addEventListener("click", () => openWizard());
$("#openSites").addEventListener("click", () => { closeSidebar(); navigate("#/sites"); });
document.querySelectorAll("[data-lang-toggle]").forEach((b) => {
  b.textContent = isAr() ? "EN" : "ع";
  b.setAttribute("aria-label", isAr() ? "English" : "العربية");
  b.addEventListener("click", () => setLang(isAr() ? "en" : "ar"));
});

window.addEventListener("hashchange", route);
function route() {
  if (el.app.hidden) return;
  const back = location.hash.match(/^#\/connections(?:\?(.*))?$/);
  if (back) {
    // Coming back from the GitHub / Supabase sign-in page.
    const q = new URLSearchParams(back[1] || "");
    history.replaceState(null, "", "#/");
    goHome();
    openConnections({ ok: q.get("ok"), error: q.get("error"), provider: q.get("provider") });
    return;
  }
  if (routeScreen(location.hash)) return;
  const m = location.hash.match(/^#\/c\/([0-9a-f-]{36})$/i);
  if (m) openChat(m[1]);
  else goHome();
}
// Change screen right away (the browser's hashchange event comes later, which
// could let a fast tap land on the old screen). Back/forward still fire hashchange.
function navigate(hash) {
  if (location.hash !== hash) history.pushState(null, "", hash);
  route();
}

function setHomeMode(home) {
  el.main.classList.toggle("is-home", home);
  const slot = home ? el.homeSlot : el.dockSlot;
  if (el.composer.parentElement !== slot) slot.appendChild(el.composer);
  autosize();
}

function goHome() {
  S.loadToken++;
  S.currentId = null;
  S.messages = [];
  S.editingId = null;
  S.pinTo = null;
  setHomeMode(true);
  renderGreeting();
  renderTitle();
  renderChatList();
  updateSendBtn();
  renderContext();
  el.scroller.scrollTop = 0;
  el.toBottom.hidden = true;
  if (!isTouch) el.input.focus();
}

async function openChat(id) {
  if (!S.chats.some((c) => c.id === id)) { navigate("#/"); return; }
  const token = ++S.loadToken;
  S.currentId = id;
  S.editingId = null;
  S.pinTo = null;
  S.messages = [];
  setHomeMode(false);
  renderTitle();
  renderChatList();
  el.thread.innerHTML = "";
  updateSendBtn();
  try {
    const msgs = await store.listMessages(id);
    if (token !== S.loadToken) return;
    S.messages = msgs;
  } catch (e) {
    if (token !== S.loadToken) return;
    toast(e.message);
  }
  renderThread();
  scrollToBottom();
  renderContext();
  maybeResume();
  if (!isTouch) el.input.focus();
}

/* ---------------- header & profile ---------------- */
const currentChat = () => S.chats.find((c) => c.id === S.currentId);

function renderTitle() {
  const c = currentChat();
  el.chatTitle.textContent = c ? (c.title === "New chat" ? t("New chat") : c.title) : "";
  el.chatTitle.disabled = !c;
  document.title = c && c.title !== "New chat" ? `${c.title} · ${APP_NAME}` : APP_NAME;
}

function displayName() {
  return (S.profile?.display_name || "").trim();
}

function renderMe() {
  const name = displayName() || S.profile?.username || "You";
  el.meName.textContent = name;
  el.meAvatar.textContent = [...name][0]?.toUpperCase() || "?";
  el.meSub.innerHTML = DEMO ? '<span class="tag-demo">Demo mode</span>' : t("Settings");
}

function renderGreeting() {
  const h = new Date().getHours();
  const part = h < 5 ? t("Hello") : h < 12 ? t("Good morning") : h < 17 ? t("Good afternoon") : h < 22 ? t("Good evening") : t("Hello");
  const name = displayName();
  el.greeting.textContent = name ? `${part}${isAr() ? "، " : ", "}${name}` : t("{part}! How can I help?", { part });
}

function renderSuggestions() {
  el.suggestions.innerHTML = "";
  SUGGESTIONS.forEach((s) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chip";
    b.innerHTML = s.icon + `<span>${esc(s.label)}</span>`;
    b.addEventListener("click", () => {
      el.input.value = s.text;
      autosize();
      updateSendBtn();
      el.input.focus();
      el.input.setSelectionRange(s.text.length, s.text.length);
    });
    el.suggestions.appendChild(b);
  });
}

function renderMode() {
  el.modeLabel.textContent = MODES[S.profile?.model]?.label || t("Fast");
}

el.modeBtn.addEventListener("click", () => {
  openMenu(el.modeBtn, Object.entries(MODES).map(([key, m]) => ({
    label: m.label, sub: m.sub, selected: S.profile.model === key,
    onClick: () => setMode(key),
  })), { above: true });
});

async function setMode(mode) {
  if (S.profile.model === mode) return;
  S.profile.model = mode;
  renderMode();
  try { await store.saveProfile({ model: mode }); } catch (e) { toast(e.message); }
}

/* ---------------- chat list ---------------- */
function groupLabel(iso) {
  const d = new Date(iso);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const day = 86400000;
  if (d >= today) return t("Today");
  if (d >= today - day) return t("Yesterday");
  if (d >= today - 7 * day) return t("Previous 7 days");
  if (d >= today - 30 * day) return t("Previous 30 days");
  return t("Older");
}

function renderChatList() {
  const q = S.search.trim().toLowerCase();
  let chats = S.chats;
  if (q) chats = chats.filter((c) => c.title.toLowerCase().includes(q) || S.searchHits?.has(c.id));
  el.chatList.innerHTML = "";
  if (!chats.length) {
    el.chatList.innerHTML = `<div class="list-empty">${q ? t("No chats match your search.") : t("Your chats will show up here.")}</div>`;
    return;
  }
  let last = null;
  for (const c of chats) {
    const g = q ? t("Results") : groupLabel(c.updated_at);
    if (g !== last) {
      const h = document.createElement("div");
      h.className = "group-label";
      h.textContent = g;
      el.chatList.appendChild(h);
      last = g;
    }
    const item = document.createElement("div");
    item.className = "chat-item" + (c.id === S.currentId ? " active" : "");
    item.dataset.id = c.id;
    item.innerHTML = `<button class="chat-link" dir="auto">${esc(c.title === "New chat" ? t("New chat") : c.title)}</button>` +
      (S.gens.has(c.id) ? '<span class="live" title=t("Replying…")></span>' : "") +
      `<button class="chat-more" aria-label=t("Chat options")>${icons.more}</button>`;
    el.chatList.appendChild(item);
  }
}

el.chatList.addEventListener("click", (e) => {
  const item = e.target.closest(".chat-item");
  if (!item) return;
  const id = item.dataset.id;
  if (e.target.closest(".chat-more")) {
    item.classList.add("menu-open");
    openMenu(e.target.closest(".chat-more"), [
      { label: t("Rename"), icon: icons.pen, onClick: () => renameChat(id) },
      { label: t("Delete"), icon: icons.trash, danger: true, onClick: () => deleteChat(id) },
    ], { align: "end" });
    return;
  }
  closeSidebar();
  navigate(`#/c/${id}`);
});

let searchTimer;
el.search.addEventListener("input", () => {
  S.search = el.search.value;
  renderChatList();
  clearTimeout(searchTimer);
  const q = S.search.trim();
  if (q.length < 2) { S.searchHits = null; return; }
  searchTimer = setTimeout(async () => {
    const hits = await store.searchMessages(q);
    if (S.search.trim() === q) { S.searchHits = hits; renderChatList(); }
  }, 300);
});

function bumpChat(id) {
  const i = S.chats.findIndex((c) => c.id === id);
  if (i < 0) return;
  const [c] = S.chats.splice(i, 1);
  c.updated_at = new Date().toISOString();
  S.chats.unshift(c);
  renderChatList();
}

async function renameChat(id) {
  const c = S.chats.find((x) => x.id === id);
  if (!c) return;
  const title = await promptDialog("Rename chat", c.title, { maxLength: 100 });
  if (!title || title === c.title) return;
  const old = c.title;
  c.title = title;
  renderChatList();
  renderTitle();
  try { await store.renameChat(id, title); } catch (e) { c.title = old; renderChatList(); renderTitle(); toast(e.message); }
}

async function deleteChat(id) {
  const c = S.chats.find((x) => x.id === id);
  if (!c) return;
  const ok = await confirmDialog("Delete chat?", `“${c.title}” and all its messages will be deleted. This can't be undone.`, t("Delete"), true);
  if (!ok) return;
  S.gens.get(id)?.ctrl.abort();
  try {
    await store.deleteChat(id);
  } catch (e) { toast(e.message); return; }
  S.chats = S.chats.filter((x) => x.id !== id);
  S.errors.delete(id);
  if (S.currentId === id) navigate("#/");
  else renderChatList();
  toast("Chat deleted");
}

el.chatTitle.addEventListener("click", () => { if (S.currentId) renameChat(S.currentId); });

/* ---------------- messages ---------------- */
const userNodeId = (m) => "m-" + m.id;

function renderThread() {
  const frag = document.createDocumentFragment();
  const lastAi = [...S.messages].reverse().find((m) => m.role === "assistant");
  const gen = S.gens.get(S.currentId);
  S.messages.forEach((m, i) => {
    if (m.role === "user") frag.appendChild(userNode(m));
    else frag.appendChild(aiNode(m, m === lastAi && i === S.messages.length - 1 && !gen));
  });
  if (gen) frag.appendChild(streamNode());
  const err = S.errors.get(S.currentId);
  if (err && !gen) {
    const d = document.createElement("div");
    d.className = "msg-error";
    d.innerHTML = `<span>${esc(err)}</span><button class="btn" data-act="retry-error">Try again</button>`;
    frag.appendChild(d);
  }
  el.thread.replaceChildren(frag);
  if (gen) updateStream();
  adjustSpacer();
  onScroll();
}

function userNode(m) {
  const d = document.createElement("div");
  d.className = "msg user";
  d.id = userNodeId(m);
  d.dataset.id = m.id;
  if (S.editingId === m.id) {
    d.innerHTML = `<div class="edit-box"><textarea dir="auto" aria-label=t("Edit message")></textarea>
      <div class="edit-actions"><button class="btn ghost" data-act="edit-cancel">Cancel</button><button class="btn primary" data-act="edit-save">Send</button></div></div>`;
    const ta = d.querySelector("textarea");
    ta.value = m.content;
    requestAnimationFrame(() => { fit(ta); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); });
    ta.addEventListener("input", () => fit(ta));
    ta.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { S.editingId = null; renderThread(); }
      if (e.key === "Enter" && !e.shiftKey && !isTouch) { e.preventDefault(); d.querySelector('[data-act="edit-save"]').click(); }
    });
    return d;
  }
  const files = m.meta?.files || [];
  if (files.length) {
    const row = document.createElement("div");
    row.className = "att-row sent";
    row.innerHTML = files.map((f, i) => chipHtml({ ...f, status: "ready" }, { index: i })).join("");
    d.appendChild(row);
  }
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  bubble.dir = "auto";
  bubble.textContent = m.content;
  if (!m.content.trim() && files.length) bubble.hidden = true;
  const acts = document.createElement("div");
  acts.className = "msg-actions";
  acts.innerHTML = `<button class="act" data-act="copy" aria-label=t("Copy") title=t("Copy")>${icons.copy}</button>` +
    (S.gens.has(S.currentId) ? "" : `<button class="act" data-act="edit" aria-label="Edit" title="Edit">${icons.edit}</button>`);
  d.append(bubble, acts);
  return d;
}

function aiNode(m, isLast) {
  const d = document.createElement("div");
  d.className = "msg ai";
  d.dataset.id = m.id;
  let body;
  if (m.meta?.agent) {
    body = document.createElement("div");
    body.className = "agent";
    renderAgent(body, m.meta, null);
  } else {
    body = document.createElement("div");
    body.className = "md";
    renderMarkdown(body, m.content);
  }
  const acts = document.createElement("div");
  acts.className = "msg-actions";
  const fb = m.feedback;
  acts.innerHTML =
    `<button class="act" data-act="copy" aria-label=t("Copy") title=t("Copy")>${icons.copy}</button>` +
    (isLast ? `<button class="act" data-act="retry" aria-label=t("Retry") title=t("Retry")>${icons.retry}</button>` : "") +
    `<button class="act${fb === 1 ? " on" : ""}" data-act="up" aria-label=t("Good reply") title=t("Good reply")>${icons.up}</button>` +
    `<button class="act${fb === -1 ? " on" : ""}" data-act="down" aria-label=t("Bad reply") title=t("Bad reply")>${icons.down}</button>`;
  const notes = [];
  if (m.meta?.thought_secs) notes.push(`Thought for ${m.meta.thought_secs}s`);
  if (m.meta?.stopped || m.meta?.state === "stopped") notes.push("Stopped");
  if (m.meta?.state === "running") notes.push("Interrupted");
  if (notes.length) acts.insertAdjacentHTML("beforeend", `<span class="msg-note">${esc(notes.join(" · "))}</span>`);
  d.append(body);
  const st = m.meta?.agent && m.meta.state;
  if (isLast && st && st !== "done") {
    const box = document.createElement("div");
    box.className = "agent-resume";
    const why = st === "awaiting" ? "A change is waiting for your OK."
      : st === "error" ? (m.meta.error || t("Something went wrong."))
      : st === "running" ? t("This reply was interrupted.") : t("You stopped this reply.");
    box.innerHTML = `<span dir="auto">${esc(why)}</span><button class="btn" data-act="continue">${st === "awaiting" ? t("Review") : t("Continue")}</button>`;
    d.append(box);
  }
  d.append(acts);
  return d;
}

function streamNode() {
  const d = document.createElement("div");
  d.className = "msg ai";
  d.id = "streamNode";
  const gen = S.gens.get(S.currentId);
  d.innerHTML = (gen?.agent ? '<div class="agent"></div>' : "") + `<div class="md"></div><div class="ai-status"><svg class="logo-mark pulse" viewBox="0 0 64 64"><use href="#logo"/></svg><span class="status-text"></span></div>`;
  return d;
}

let streamRaf = 0, lastStreamPaint = 0, thinkTimer = 0;
function scheduleStreamUpdate() {
  if (streamRaf) return;
  streamRaf = requestAnimationFrame(() => {
    streamRaf = 0;
    const now = performance.now();
    if (now - lastStreamPaint < 60) { scheduleStreamUpdate(); return; }
    lastStreamPaint = now;
    updateStream();
  });
}

function updateStream() {
  const gen = S.gens.get(S.currentId);
  const node = document.getElementById("streamNode");
  if (!gen || !node) return;
  const md = node.querySelector(".md");
  const status = node.querySelector(".status-text");
  let thinking, label = "";
  if (gen.agent) {
    renderAgent(node.querySelector(".agent"), gen.agent, gen);
    const live = gen.live;
    if (live.text) renderMarkdown(md, live.text, { highlight: live.text.length < 30000 });
    else md.replaceChildren();
    thinking = live.thinkStart && !live.text;
    const st = gen.agent.state;
    if (!thinking && !live.text) {
      label = gen.ctrl.signal.aborted ? t("Stopping after this step…")
        : st === "awaiting" ? (gen.approval ? t("Waiting for your OK") : t("Preparing a preview…"))
        : gen.agent.blocks.some((b) => b.t === "tool" && b.status === "running") ? t("Working…") : "";
    }
    node.querySelector(".ai-status").classList.toggle("waiting", st === "awaiting" && !!gen.approval);
  } else {
    if (gen.text) renderMarkdown(md, gen.text, { highlight: gen.text.length < 30000 });
    thinking = gen.thinkStart && !gen.text;
  }
  status.className = "status-text" + (thinking || label ? " shimmer" : "");
  status.textContent = thinking ? `Thinking… ${Math.round((performance.now() - (gen.agent ? gen.live : gen).thinkStart) / 1000)}s` : label;
  clearTimeout(thinkTimer);
  if (thinking) thinkTimer = setTimeout(updateStream, 1000);
  adjustSpacer();
  onScroll();
}

// Keep the sent message near the top while the reply grows below it
// (the reader is not pulled to the bottom while reading).
function adjustSpacer() {
  const pinned = S.pinTo && document.getElementById(S.pinTo);
  if (!pinned) { el.spacer.style.height = "0px"; return; }
  const below = el.thread.offsetTop + el.thread.offsetHeight - pinned.offsetTop;
  el.spacer.style.height = Math.max(0, el.scroller.clientHeight - below - 16) + "px";
}

function contentBottom() { return el.thread.offsetTop + el.thread.offsetHeight + 16; }
function scrollToBottom(smooth = false) {
  const top = Math.max(0, contentBottom() - el.scroller.clientHeight);
  el.scroller.scrollTo({ top, behavior: smooth ? "smooth" : "auto" });
}
function pinScroll() {
  const pinned = S.pinTo && document.getElementById(S.pinTo);
  if (pinned) el.scroller.scrollTo({ top: Math.max(0, pinned.offsetTop - 12), behavior: "smooth" });
}
function onScroll() {
  el.main.classList.toggle("scrolled", el.scroller.scrollTop > 4);
  if (el.main.classList.contains("is-home")) { el.toBottom.hidden = true; return; }
  el.toBottom.hidden = el.scroller.scrollTop + el.scroller.clientHeight >= contentBottom() - 80;
}
el.scroller.addEventListener("scroll", onScroll, { passive: true });
el.toBottom.addEventListener("click", () => scrollToBottom(true));
window.addEventListener("resize", () => { adjustSpacer(); onScroll(); });

// Message buttons
el.thread.addEventListener("click", async (e) => {
  const fileBtn = e.target.closest("[data-att-open]");
  if (fileBtn) {
    const m = S.messages.find((x) => x.id === fileBtn.closest(".msg")?.dataset.id);
    const f = m?.meta?.files?.[Number(fileBtn.dataset.attOpen)];
    if (f) showFileText({ ...f, status: "ready" });
    return;
  }
  const codeBtn = e.target.closest(".code-copy");
  if (codeBtn) {
    const code = codeBtn.closest(".code-block").querySelector("pre code");
    await copyText(code.textContent);
    const span = codeBtn.querySelector("span");
    span.textContent = t("Copied");
    setTimeout(() => (span.textContent = t("Copy")), 1500);
    return;
  }
  const btn = e.target.closest("[data-act]");
  if (!btn) return;
  const act = btn.dataset.act;
  if (act === "retry-error") { retryLast(); return; }
  if (act === "ap-yes" || act === "ap-no" || act === "ap-all") {
    const g = S.gens.get(S.currentId);
    g?.approval?.resolve(act === "ap-yes" ? "yes" : act === "ap-no" ? "no" : "all");
    return;
  }
  if (act === "ap-split") {
    S.splitDiff = !splitView();
    const g = S.gens.get(S.currentId);
    if (g?.approval) g.approval.ver++;
    updateStream();
    return;
  }
  const id = btn.closest(".msg")?.dataset.id;
  const m = S.messages.find((x) => x.id === id);
  if (!m) return;
  if (act === "continue") { continueAgent(m); return; }
  if (act === "copy") {
    await copyText(m.content);
    btn.innerHTML = icons.check;
    setTimeout(() => (btn.innerHTML = icons.copy), 1500);
  } else if (act === "retry") {
    retryFrom(m);
  } else if (act === "up" || act === "down") {
    const v = act === "up" ? 1 : -1;
    const next = m.feedback === v ? null : v;
    m.feedback = next;
    renderThread();
    try { await store.updateMessage(m.id, { feedback: next }); } catch (ex) { toast(ex.message); }
    if (next) toast("Thanks for the feedback");
  } else if (act === "edit") {
    if (S.gens.has(S.currentId)) return;
    S.editingId = m.id;
    renderThread();
  } else if (act === "edit-cancel") {
    S.editingId = null;
    renderThread();
  } else if (act === "edit-save") {
    const text = btn.closest(".edit-box").querySelector("textarea").value.trim();
    if (!text && !m.meta?.files?.length) return;
    S.editingId = null;
    if (text === m.content) { renderThread(); return; }
    resendFrom(m, text);
  }
});

/* ---------------- sending & replies ---------------- */
async function send(text) {
  text = text.trim();
  if (attach.reading) { toast(t("Wait a moment: the files are still being read.")); return; }
  const files = attach.ready.map(savedFile);
  if (!text && !files.length) return;
  if (S.currentId && S.gens.has(S.currentId)) return;
  const pending = attach.items;
  el.input.value = "";
  attach.clear();
  autosize();
  updateSendBtn();
  let chatId = S.currentId;
  let isNew = false;
  try {
    if (!chatId) {
      const chat = await store.createChat("New chat", agentOn() ? { context: { ...S.draft } } : {});
      S.chats.unshift(chat);
      chatId = chat.id;
      S.currentId = chatId;
      S.messages = [];
      isNew = true;
      S.loadToken++;
      history.pushState(null, "", `#/c/${chatId}`);
      setHomeMode(false);
      renderTitle();
      renderChatList();
    }
    S.errors.delete(chatId);
    const m = await store.addMessage(chatId, { role: "user", content: text, meta: files.length ? { files } : {} });
    if (S.currentId === chatId) S.messages.push(m);
    bumpChat(chatId);
    if (isNew) autoTitle(chatId, text || files.map((f) => f.name.replace(/\.[^.]+$/, "")).join(", "));
    generate(chatId);
  } catch (e) {
    toast(e.message);
    if (!el.input.value) { el.input.value = text; autosize(); }
    if (!attach.items.length && pending.length) attach.set(pending);
    updateSendBtn();
  }
}

function toHistory(msgs) {
  return msgs.map((m) => ({ role: m.role, content: m.role === "assistant" ? historyContent(m) : withFiles(m.content, m.meta?.files) }))
    .filter((m) => m.content.trim());
}

async function generate(chatId) {
  if (agentOn()) return generateAgent(chatId);
  const isCurrent = () => S.currentId === chatId;
  let history;
  try {
    history = toHistory(isCurrent() ? S.messages : await store.listMessages(chatId));
  } catch (e) { toast(e.message); return; }
  const gen = { text: "", reasoning: "", thinkStart: 0, thoughtMs: 0, ctrl: new AbortController(), mode: S.profile.model || "fast" };
  S.gens.set(chatId, gen);
  S.errors.delete(chatId);
  if (isCurrent()) {
    const lastUser = [...S.messages].reverse().find((m) => m.role === "user");
    S.pinTo = lastUser ? userNodeId(lastUser) : null;
    renderThread();
    pinScroll();
  }
  renderChatList();
  updateSendBtn();

  let stopped = false, error = null, finish = null;
  try {
    finish = await ai.stream({
      messages: history,
      mode: gen.mode,
      name: displayName(),
      instructions: S.profile.custom_instructions || "",
      signal: gen.ctrl.signal,
      onDelta: (d) => {
        if (d.reasoning) { if (!gen.thinkStart) gen.thinkStart = performance.now(); gen.reasoning += d.reasoning; }
        if (d.content) {
          if (gen.thinkStart && !gen.thoughtMs) gen.thoughtMs = performance.now() - gen.thinkStart;
          gen.text += d.content;
        }
        if (isCurrent()) scheduleStreamUpdate();
      },
    });
  } catch (e) {
    if (e.name === "AbortError") stopped = true;
    else { console.error(e); error = e.message || t("Something went wrong. Try again."); }
  }
  if (gen.thinkStart && !gen.thoughtMs) gen.thoughtMs = performance.now() - gen.thinkStart;

  let saved = null;
  if (gen.text.trim()) {
    const meta = { mode: gen.mode };
    if (gen.thoughtMs) meta.thought_secs = Math.max(1, Math.round(gen.thoughtMs / 1000));
    // No finish reason means the reply was cut off (stopped, error, or time limit).
    if (stopped || error || !finish) meta.stopped = true;
    try { saved = await store.addMessage(chatId, { role: "assistant", content: gen.text, meta }); }
    catch (e) { error = error || e.message; }
  } else if (!stopped && !error) {
    error = t("The reply came back empty. Try again.");
  }
  S.gens.delete(chatId);
  if (error) S.errors.set(chatId, error);
  if (saved) {
    if (isCurrent()) S.messages.push(saved);
    bumpChat(chatId);
  }
  if (isCurrent()) renderThread();
  renderChatList();
  updateSendBtn();
}

async function autoTitle(chatId, text) {
  let title = "";
  try { title = await ai.title(text); } catch (e) { console.warn("title", e); }
  if (!title) title = text.trim().replace(/\s+/g, " ").split(" ").slice(0, 6).join(" ").slice(0, 60);
  const c = S.chats.find((x) => x.id === chatId);
  if (!c || c.title !== "New chat") return;
  c.title = title;
  renderChatList();
  renderTitle();
  try { await store.renameChat(chatId, title); } catch (e) { console.warn(e); }
}

async function retryFrom(aiMsg) {
  const chatId = S.currentId;
  if (S.gens.has(chatId)) return;
  try { await store.deleteFrom(chatId, aiMsg.seq); } catch (e) { toast(e.message); return; }
  S.messages = S.messages.filter((m) => m.seq < aiMsg.seq);
  generate(chatId);
}

async function retryLast() {
  const chatId = S.currentId;
  if (!chatId || S.gens.has(chatId)) return;
  S.errors.delete(chatId);
  const last = S.messages[S.messages.length - 1];
  if (!last) return;
  if (last.role === "assistant") return retryFrom(last);
  generate(chatId);
}

async function resendFrom(userMsg, text) {
  const chatId = S.currentId;
  if (S.gens.has(chatId)) return;
  try {
    await store.deleteFrom(chatId, userMsg.seq);
    S.messages = S.messages.filter((m) => m.seq < userMsg.seq);
    S.errors.delete(chatId);
    const m = await store.addMessage(chatId, { role: "user", content: text, meta: userMsg.meta?.files?.length ? { files: userMsg.meta.files } : {} });
    S.messages.push(m);
    bumpChat(chatId);
    generate(chatId);
  } catch (e) {
    toast(e.message);
    openChat(chatId);
  }
}

function stop() { S.gens.get(S.currentId)?.ctrl.abort(); }

/* ---------------- GitHub & Supabase work (agent mode) ---------------- */
const agentOn = () => !DEMO && !!(S.conn && (S.conn.github?.connected || S.conn.supabase?.connected));
const splitView = () => S.splitDiff ?? !isPhone();
const toolMap = () => Object.fromEntries((S.conn?.tools || []).map((t) => [t.name, t]));

async function loadConnections() {
  if (DEMO) return;
  try { S.conn = await ai.call("connect/status"); }
  catch (e) { console.warn("connections", e); return; }
  renderContext();
  maybeResume();
}

// A change waiting for approval when the page was closed: show it again.
function maybeResume() {
  if (!agentOn() || !S.currentId || S.gens.has(S.currentId)) return;
  const last = S.messages[S.messages.length - 1];
  if (last?.role === "assistant" && last.meta?.agent && last.meta.state === "awaiting") generateAgent(S.currentId, last);
}

function continueAgent(m) {
  if (S.gens.has(S.currentId)) return;
  if (!agentOn()) { toast("Connect GitHub or Supabase in Settings first."); return; }
  generateAgent(S.currentId, m);
}

async function generateAgent(chatId, resume = null) {
  const isCurrent = () => S.currentId === chatId;
  let msgs;
  try { msgs = isCurrent() ? S.messages : await store.listMessages(chatId); }
  catch (e) { toast(e.message); return; }
  if (S.gens.has(chatId)) return;
  const mode = S.profile.model || "fast";
  let turn, saved = null;
  if (resume) {
    turn = JSON.parse(JSON.stringify(resume.meta));
    turn.mode = turn.mode || mode;
    delete turn.error;
    saved = resume;
    msgs = msgs.filter((m) => m.seq < resume.seq);
    if (isCurrent()) S.messages = S.messages.filter((m) => m.id !== resume.id);
  } else {
    turn = newTurn(mode);
  }
  const history = toHistory(msgs);
  const chat = () => S.chats.find((c) => c.id === chatId);
  const gen = {
    agent: turn, live: { text: "", reasoning: "", thinkStart: 0 }, text: "",
    ctrl: new AbortController(), mode: turn.mode, approval: null,
  };
  S.gens.set(chatId, gen);
  S.errors.delete(chatId);
  if (isCurrent()) {
    const lastUser = [...S.messages].reverse().find((m) => m.role === "user");
    S.pinTo = !resume && lastUser ? userNodeId(lastUser) : null;
    renderThread();
    if (resume) scrollToBottom(); else pinScroll();
  }
  renderChatList();
  updateSendBtn();

  // Saves run one after another: the first one adds the message, later ones update it.
  let queue = Promise.resolve();
  const save = () => (queue = queue.then(async () => {
    if (!turn.blocks.length) return;
    const content = turnText(turn), meta = savedMeta(turn);
    if (!saved) saved = await store.addMessage(chatId, { role: "assistant", content, meta });
    else await store.updateMessage(saved.id, { content, meta });
  }).catch((e) => console.warn("save", e)));

  let error = null;
  try {
    await runAgent({
      ai, turn, history, chatId,
      context: chat()?.context || {},
      name: displayName(), instructions: S.profile.custom_instructions || "",
      signal: gen.ctrl.signal, tools: toolMap(), live: gen.live, save,
      autoApprove: () => !!chat()?.auto_approve,
      setAutoApprove: async () => {
        const c = chat();
        if (!c) return;
        c.auto_approve = true;
        renderContext();
        try { await store.updateChat(chatId, { auto_approve: true }); } catch (e) { toast(e.message); }
      },
      askApproval: (block, preview, signal) => new Promise((resolve, reject) => {
        const onAbort = () => { gen.approval = null; reject(Object.assign(new Error("Stopped"), { name: "AbortError" })); };
        gen.approval = {
          id: block.id, preview, ver: 0,
          resolve: (v) => { signal.removeEventListener("abort", onAbort); gen.approval = null; resolve(v); },
        };
        signal.addEventListener("abort", onAbort, { once: true });
        if (isCurrent()) { updateStream(); revealApproval(); }
        else toast("A change in another chat is waiting for your OK.");
      }),
      onChange: (delta) => { if (isCurrent()) { if (delta) scheduleStreamUpdate(); else updateStream(); } },
    });
  } catch (e) {
    if (e.name === "AbortError") turn.state = "stopped";
    else { console.error(e); turn.state = "error"; turn.error = e.message || t("Something went wrong."); error = turn.error; }
  }
  for (const b of turn.blocks) if (b.t === "tool" && (b.status === "running" || b.status === "awaiting")) b.status = "stopped";
  if (gen.live.text.trim()) turn.blocks.push({ t: "text", text: gen.live.text });
  save();
  await queue;
  S.gens.delete(chatId);
  if (saved) {
    const m = { ...saved, content: turnText(turn), meta: savedMeta(turn) };
    if (isCurrent()) S.messages.push(m);
    bumpChat(chatId);
  } else if (error) {
    S.errors.set(chatId, error);
  }
  if (isCurrent()) renderThread();
  renderChatList();
  updateSendBtn();
}

function revealApproval() {
  requestAnimationFrame(() => {
    const card = el.thread.querySelector(".approve-card");
    if (!card) return;
    const top = card.offsetTop - 12;
    if (top > el.scroller.scrollTop + el.scroller.clientHeight * 0.4 || top < el.scroller.scrollTop) {
      el.scroller.scrollTo({ top, behavior: "smooth" });
    }
  });
}

const STEP_ICON = {
  running: '<span class="spin"></span>', awaiting: icons.hand, done: icons.check,
  error: icons.x, denied: icons.ban, stopped: icons.ban,
};
const STEP_NOTE = { denied: t("You said no"), stopped: t("Stopped"), error: t("Failed") };

// Draws a turn's text and steps. Parts that did not change are kept as they
// are, so open step details and scroll positions inside them survive updates.
function renderAgent(wrap, turn, gen) {
  const old = new Map([...wrap.children].map((c) => [c.dataset.key, c]));
  const nodes = [];
  turn.blocks.forEach((b, i) => {
    const asking = gen?.approval && b.t === "tool" && gen.approval.id === b.id ? gen.approval : null;
    const key = b.t === "text" ? "x" + i : "t" + b.id;
    const sig = b.t === "text" ? b.text : [b.status, b.output?.length || 0, b.link, asking ? "a" + asking.ver : ""].join("|");
    let n = old.get(key);
    if (!n || n.dataset.sig !== sig) {
      n = b.t === "text" ? textBlock(b) : asking ? approvalCard(b, asking) : stepLine(b);
      n.dataset.key = key;
      n.dataset.sig = sig;
    }
    nodes.push(n);
  });
  wrap.replaceChildren(...nodes);
}

function textBlock(b) {
  const d = document.createElement("div");
  d.className = "md";
  renderMarkdown(d, b.text);
  return d;
}

function stepLine(b) {
  const d = document.createElement("details");
  d.className = `step s-${b.status}${b.write ? " write" : ""}`;
  const note = STEP_NOTE[b.status] ? `<span class="step-note">${STEP_NOTE[b.status]}</span>` : "";
  const link = b.link ? `<a class="step-link" href="${esc(b.link)}" target="_blank" rel="noopener" aria-label="Open">${icons.link}</a>` : "";
  d.innerHTML = `<summary><span class="step-ic">${STEP_ICON[b.status] || ""}</span><span class="step-label" dir="auto">${esc(b.label)}</span>${note}${link}</summary>` +
    (b.output ? `<pre class="step-out" dir="ltr">${esc(b.output)}</pre>` : `<div class="step-out muted">${b.status === "running" ? t("Working…") : t("No details.")}</div>`);
  d.querySelector(".step-link")?.addEventListener("click", (e) => e.stopPropagation());
  return d;
}

function approvalCard(b, asking) {
  const p = asking.preview || { kind: "info", title: b.label, lines: [] };
  const d = document.createElement("div");
  d.className = "approve-card";
  let body = "";
  if (p.kind === "files") {
    const split = splitView();
    body = `<div class="ac-tools"><span>${p.files.length} file${p.files.length === 1 ? "" : "s"}</span>` +
      `<button class="link-btn small" data-act="ap-split">${split ? t("One column") : t("Side by side")}</button></div>` +
      filesPreviewHtml(p.files, { split });
  } else if (p.kind === "sql") {
    body = `<div class="code-block"><pre><code class="language-sql"></code></pre></div>`;
  } else if (p.lines?.length) {
    body = `<ul class="ac-lines">${p.lines.map((l) => `<li dir="auto">${esc(l)}</li>`).join("")}</ul>`;
  }
  d.innerHTML = `<div class="ac-head"><span class="ac-ic">${icons.hand}</span><div><div class="ac-kicker">Needs your OK</div>` +
    `<div class="ac-title" dir="auto">${esc(p.title || b.label)}</div>` +
    (p.note ? `<div class="ac-note" dir="auto">${esc(p.note)}</div>` : "") + `</div></div>` +
    `<div class="ac-body">${body}</div>` +
    `<div class="ac-actions"><button class="btn ghost" data-act="ap-no">Deny</button>` +
    `<button class="btn ghost" data-act="ap-all">Allow for the rest of this chat</button>` +
    `<button class="btn primary" data-act="ap-yes">Approve</button></div>`;
  if (p.kind === "sql") {
    const code = d.querySelector("code");
    code.textContent = p.sql || "";
    try { window.hljs?.highlightElement(code); } catch { /* plain is fine */ }
  }
  return d;
}

/* ---------------- repository & project chips above the message box ---------------- */
const currentContext = () => (S.currentId ? currentChat()?.context : S.draft) || {};

async function setContext(patch) {
  const next = { ...currentContext(), ...patch };
  for (const k of Object.keys(next)) if (next[k] === null || next[k] === undefined || next[k] === "") delete next[k];
  const c = S.currentId && currentChat();
  if (c) {
    c.context = next;
    renderContext();
    try { await store.updateChat(c.id, { context: next }); } catch (e) { toast(e.message); }
  } else {
    S.draft = next;
    renderContext();
  }
}

function renderContext() {
  const row = el.ctxRow;
  if (!row) return;
  if (!agentOn()) { row.hidden = true; row.innerHTML = ""; return; }
  const ctx = currentContext();
  const chips = [];
  if (S.conn.github?.connected) {
    const label = ctx.repo ? `${ctx.repo.split("/")[1]}${ctx.branch ? ` · ${ctx.branch}` : ""}` : t("Choose a repository");
    chips.push(`<button type="button" class="ctx-chip${ctx.repo ? " set" : ""}" data-ctx="repo" title="${esc(ctx.repo || t("GitHub repository"))}">${icons.branch}<span dir="ltr">${esc(label)}</span></button>`);
  }
  if (S.conn.supabase?.connected) {
    const label = ctx.project ? ctx.project.name || ctx.project.ref : t("Choose a project");
    chips.push(`<button type="button" class="ctx-chip${ctx.project ? " set" : ""}" data-ctx="project" title=t("Supabase project")>${icons.db}<span dir="auto">${esc(label)}</span></button>`);
  }
  if (S.currentId && currentChat()?.auto_approve) {
    chips.push(`<button type="button" class="ctx-chip warn" data-ctx="auto" title=t("Changes in this chat run without asking. Tap to ask again.")>${icons.hand}<span>Auto-approve on</span>${icons.x}</button>`);
  }
  row.innerHTML = chips.join("");
  row.hidden = !chips.length;
}

el.ctxRow?.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-ctx]");
  if (!b) return;
  if (b.dataset.ctx === "repo") pickRepo();
  else if (b.dataset.ctx === "project") pickProject();
  else if (b.dataset.ctx === "auto") {
    const c = currentChat();
    if (!c) return;
    c.auto_approve = false;
    renderContext();
    toast("Changes will ask for your OK again");
    try { await store.updateChat(c.id, { auto_approve: false }); } catch (ex) { toast(ex.message); }
  }
});

async function pickRepo() {
  let repos = null, mainOk = [], q = "";
  await openDialog({
    title: t("GitHub repository"),
    html: `<p class="dlg-sub">The AI works in this repository for this chat.</p>
      <label class="search in-dialog"><input id="repoSearch" type="search" placeholder=t("Search repositories") autocomplete="off"></label>
      <div class="pick-list" id="repoList"><div class="list-empty"><span class="spin"></span> Loading…</div></div>`,
    wide: true,
    actions: [
      { label: "No repository", kind: "ghost", onClick: (close) => { setContext({ repo: null, branch: null }); close(); } },
      { label: t("Cancel"), value: null },
    ],
    onMount: async (dlg, close) => {
      const list = dlg.querySelector("#repoList");
      const paint = () => {
        const cur = currentContext().repo;
        const shown = repos.filter((r) => r.full_name.toLowerCase().includes(q));
        list.innerHTML = shown.length ? shown.map((r) => `<button type="button" class="pick${r.full_name === cur ? " selected" : ""}" data-repo="${esc(r.full_name)}">
            <span class="pick-main" dir="ltr">${esc(r.full_name)}${r.private ? ' <em class="pill">Private</em>' : ""}</span>
            ${r.description ? `<span class="pick-sub" dir="auto">${esc(r.description)}</span>` : ""}</button>`).join("")
          : `<div class="list-empty">${repos.length ? t("No repositories match.") : "No repositories yet. If you connected with GitHub sign-in, use “Choose repositories” in Connections."}</div>`;
      };
      dlg.querySelector("#repoSearch").addEventListener("input", (e) => { q = e.target.value.trim().toLowerCase(); if (repos) paint(); });
      list.addEventListener("click", (e) => {
        const b = e.target.closest("[data-repo]");
        if (!b) return;
        const r = repos.find((x) => x.full_name === b.dataset.repo);
        close();
        pickBranch(r, mainOk);
      });
      try {
        const res = await ai.call("tools", { action: "repos" });
        repos = res.repos; mainOk = res.main_ok || [];
        paint();
      } catch (e) { list.innerHTML = `<div class="list-empty">${esc(e.message)}</div>`; }
    },
  });
}

async function pickBranch(repo, mainOk) {
  const cur = currentContext();
  let branch = cur.repo === repo.full_name ? cur.branch || "" : "";
  let allowMain = mainOk.includes(repo.full_name.toLowerCase());
  await openDialog({
    title: repo.full_name,
    html: `<div class="field"><span>Working branch</span></div>
      <div class="pick-list short" id="branchList"><div class="list-empty"><span class="spin"></span> Loading…</div></div>
      <label class="switch-row"><span><b>Allow commits straight to ${esc(repo.default_branch)}</b>
        <em>Off: the AI works on a separate branch and opens a pull request. Each change still asks for your OK.</em></span>
        <input type="checkbox" id="mainOk"><i></i></label>`,
    wide: true,
    actions: [
      { label: t("Cancel"), value: null },
      { label: "Use this repository", kind: "primary", onClick: async (close) => {
          if (allowMain !== mainOk.includes(repo.full_name.toLowerCase())) {
            try { await ai.call("connect/settings", { repo: repo.full_name, main_ok: allowMain }); }
            catch (e) { toast(e.message); return; }
          }
          setContext({ repo: repo.full_name, branch: branch || null });
          close();
        } },
    ],
    onMount: async (dlg) => {
      const cb = dlg.querySelector("#mainOk");
      cb.checked = allowMain;
      cb.addEventListener("change", () => (allowMain = cb.checked));
      const list = dlg.querySelector("#branchList");
      let names = [];
      const paint = () => {
        const opts = [{ v: "", main: "A new branch for each task", sub: t("Recommended") }, ...names.map((n) => ({ v: n, main: n, sub: n === repo.default_branch ? t("Default branch") : "" }))];
        list.innerHTML = opts.map((o) => `<button type="button" class="pick${o.v === branch ? " selected" : ""}" data-branch="${esc(o.v)}">
          <span class="pick-main" dir="ltr">${esc(o.main)}</span>${o.sub ? `<span class="pick-sub">${esc(o.sub)}</span>` : ""}</button>`).join("");
      };
      list.addEventListener("click", (e) => {
        const b = e.target.closest("[data-branch]");
        if (b) { branch = b.dataset.branch; paint(); }
      });
      try { names = (await ai.call("tools", { action: "branches", repo: repo.full_name })).branches || []; }
      catch (e) { toast(e.message); }
      paint();
    },
  });
}

async function pickProject() {
  await openDialog({
    title: t("Supabase project"),
    html: `<p class="dlg-sub">The AI works in this project for this chat.</p>
      <div class="pick-list" id="projList"><div class="list-empty"><span class="spin"></span> Loading…</div></div>`,
    wide: true,
    actions: [
      { label: "No project", kind: "ghost", onClick: (close) => { setContext({ project: null }); close(); } },
      { label: t("Cancel"), value: null },
    ],
    onMount: async (dlg, close) => {
      const list = dlg.querySelector("#projList");
      try {
        const { projects } = await ai.call("tools", { action: "projects" });
        const cur = currentContext().project?.ref;
        list.innerHTML = projects.length ? projects.map((p) => `<button type="button" class="pick${p.ref === cur ? " selected" : ""}" data-ref="${esc(p.ref)}" data-name="${esc(p.name)}">
            <span class="pick-main" dir="auto">${esc(p.name)}</span><span class="pick-sub" dir="ltr">${esc(p.ref)} · ${esc(p.region || "")} · ${esc(String(p.status || "").toLowerCase().replace(/_/g, " "))}</span></button>`).join("")
          : `<div class="list-empty">No projects in this Supabase account yet.</div>`;
      } catch (e) { list.innerHTML = `<div class="list-empty">${esc(e.message)}</div>`; }
      list.addEventListener("click", (e) => {
        const b = e.target.closest("[data-ref]");
        if (!b) return;
        setContext({ project: { ref: b.dataset.ref, name: b.dataset.name } });
        close();
      });
    },
  });
}

/* ---------------- Connections screen ---------------- */
const PROVIDERS = {
  github: {
    name: "GitHub", icon: icons.branch,
    what: "Read code, commit on branches, open pull requests and check GitHub Actions.",
    tokenHelp: `Create a <b>fine-grained token</b> at <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">github.com/settings/personal-access-tokens</a>.
      Pick the repositories, then give it <b>Contents</b>, <b>Pull requests</b> and <b>Workflows</b>: read and write; <b>Issues</b>, <b>Actions</b> and <b>Metadata</b>: read.
      To let the AI create repositories, also give <b>Administration</b>: read and write (or use a classic token with the <b>repo</b> scope).`,
    placeholder: "github_pat_…",
  },
  supabase: {
    name: "Supabase", icon: icons.db,
    what: "Look at tables, data and logs; change the database, deploy functions and set secrets.",
    tokenHelp: `Create an access token at <a href="https://supabase.com/dashboard/account/tokens" target="_blank" rel="noopener">supabase.com/dashboard/account/tokens</a>.
      It can reach every project in your Supabase account.`,
    placeholder: "sbp_…",
  },
};

async function openConnections(back = null) {
  closeSidebar();
  if (DEMO) {
    await openDialog({
      title: t("Connections"),
      html: `<p><span class="tag-demo">Demo mode</span> Linking GitHub and Supabase needs the real setup: fill in <b>web/config.js</b> and deploy the server functions (see the README).</p>`,
      actions: [{ label: "OK", kind: "primary", value: null }],
    });
    return;
  }
  if (back?.ok) toast(`${PROVIDERS[back.ok]?.name || "Account"} connected`);
  await openDialog({
    title: t("Connections"),
    wide: true,
    html: `<p class="dlg-sub">Link your own accounts so ${esc(APP_NAME)} can work on your projects. Looking around happens on its own; every change asks for your OK first.</p>
      ${back?.error ? `<p class="form-error" dir="auto">${esc(PROVIDERS[back.provider]?.name || "")} ${esc(back.error)}</p>` : ""}
      <div id="connCards"><div class="list-empty"><span class="spin"></span> Loading…</div></div>`,
    actions: [{ label: t("Activity"), kind: "ghost", onClick: (close) => { close(); openActivity(); } }, { label: t("Done"), kind: "primary", value: null }],
    onMount: async (dlg) => {
      const box = dlg.querySelector("#connCards");
      const paint = () => {
        box.innerHTML = ["github", "supabase"].map((p) => connCard(p, S.conn[p] || {})).join("");
      };
      const refresh = async (fn) => {
        try { S.conn = await fn(); } catch (e) { toast(e.message); return; }
        paint(); renderContext();
      };
      box.addEventListener("click", async (e) => {
        const b = e.target.closest("[data-conn]");
        if (!b) return;
        const p = b.closest("[data-provider]").dataset.provider;
        const act = b.dataset.conn;
        if (act === "start") {
          b.disabled = true;
          try {
            const { url } = await ai.call("connect/start", { provider: p, returnTo: location.origin + location.pathname });
            location.href = url;
          } catch (ex) { toast(ex.message); b.disabled = false; }
        } else if (act === "token") {
          const input = b.closest(".conn-token").querySelector("input");
          const token = input.value.trim();
          if (!token) { input.focus(); return; }
          b.disabled = true;
          await refresh(() => ai.call("connect/token", { provider: p, token }));
          if (S.conn[p]?.connected) toast(`${PROVIDERS[p].name} connected`);
          b.disabled = false;
        } else if (act === "disconnect") {
          if (!(await confirmDialog(`Disconnect ${PROVIDERS[p].name}?`, `${APP_NAME} will forget the saved access. You can connect again any time.`, t("Disconnect"), true))) return;
          await refresh(() => ai.call("connect/disconnect", { provider: p }));
          toast(`${PROVIDERS[p].name} disconnected`);
        }
      });
      if (!S.conn) await refresh(() => ai.call("connect/status"));
      else { paint(); refresh(() => ai.call("connect/status")); }
    },
  });
}

function connCard(p, info) {
  const P = PROVIDERS[p];
  const acc = info.account || {};
  let body;
  if (info.connected) {
    const who = p === "github"
      ? `${acc.avatar ? `<img class="conn-avatar" src="${esc(acc.avatar)}" alt="">` : ""}<span dir="ltr">${esc(acc.login || "GitHub account")}</span>`
      : `<span dir="auto">${esc((acc.orgs || []).join(", ") || "Supabase account")}${acc.projects != null ? ` · ${acc.projects} project${acc.projects === 1 ? "" : "s"}` : ""}</span>`;
    const notes = [];
    if (info.problem) notes.push(`<p class="form-error" dir="auto">${esc(info.problem)}</p>`);
    if (p === "github" && info.method === "oauth" && info.installations === 0) {
      notes.push(`<p class="conn-note">Next, choose which repositories ${esc(APP_NAME)} may use.</p>`);
    }
    body = `<div class="conn-who">${who}<span class="pill">${info.method === "token" ? t("Access token") : t("Signed in")}</span></div>${notes.join("")}
      <div class="conn-actions">
        ${p === "github" && info.method === "oauth" && info.install_url ? `<a class="btn" href="${esc(info.install_url)}" target="_blank" rel="noopener">Choose repositories</a>` : ""}
        <button class="btn ghost danger-text" data-conn="disconnect">Disconnect</button></div>`;
  } else {
    body = `${info.oauth ? `<div class="conn-actions"><button class="btn primary" data-conn="start">Connect with ${P.name}</button></div>` : ""}
      <details class="conn-token"${info.oauth ? "" : " open"}><summary>${info.oauth ? t("Use an access token instead") : t("Connect with an access token")}</summary>
        ${info.oauth ? "" : `<p class="conn-note">Sign-in with ${P.name} isn't set up for this copy of the app (see the README), so paste a token instead.</p>`}
        <p class="conn-help">${P.tokenHelp}</p>
        <div class="token-row"><input type="password" autocomplete="off" spellcheck="false" placeholder="${P.placeholder}" aria-label="${P.name} access token">
        <button class="btn primary" data-conn="token">Save</button></div>
        <p class="conn-help small">The token is stored encrypted on the server and never sent back to the browser.</p>
      </details>`;
  }
  return `<section class="conn-card" data-provider="${p}">
    <div class="conn-head"><span class="conn-ic">${P.icon}</span><div><b>${P.name}</b><span>${info.connected ? t("Connected") : t("Not connected")}</span></div></div>
    <p class="conn-what">${P.what}</p>${body}</section>`;
}

/* ---------------- Activity log ---------------- */
async function openActivity() {
  closeSidebar();
  await openDialog({
    title: t("Activity"),
    wide: true,
    html: `<p class="dlg-sub">${esc(t("Everything the AI published or changed"))}</p>
      <div class="activity" id="actList"><div class="list-empty"><span class="spin"></span> Loading…</div></div>`,
    actions: [{ label: t("Close"), kind: "primary", value: null }],
    onMount: async (dlg, close) => {
      const list = dlg.querySelector("#actList");
      let rows;
      try { rows = await store.listToolRuns(200); }
      catch (e) { list.innerHTML = `<div class="list-empty">${esc(e.message)}</div>`; return; }
      if (!rows.length) { list.innerHTML = `<div class="list-empty">Nothing yet.</div>`; return; }
      const fmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
      list.innerHTML = rows.map((r) => {
        const st = r.status === "ok" ? "done" : r.status;
        const chat = r.conversation_id && S.chats.some((c) => c.id === r.conversation_id) ? r.conversation_id : null;
        return `<div class="act-row s-${st}"><span class="step-ic">${STEP_ICON[st] || ""}</span>
          <div class="act-main"><span class="act-title" dir="auto">${esc(r.title)}</span>
            <span class="act-sub">${esc(fmt.format(new Date(r.created_at)))} · ${r.kind === "write" ? t("Change") : t("Look")}${r.status === "denied" ? " · You said no" : r.status === "error" ? " · Failed" : ""}
            ${chat ? ` · <a href="#/c/${chat}" data-close>Open chat</a>` : ""}${r.link ? ` · <a href="${esc(r.link)}" target="_blank" rel="noopener">View</a>` : ""}</span>
            ${r.detail ? `<span class="act-detail" dir="auto">${esc(r.detail)}</span>` : ""}</div></div>`;
      }).join("");
      list.addEventListener("click", (e) => {
        const a = e.target.closest("[data-close]");
        if (a) close();
      });
    },
  });
}

/* ---------------- composer ---------------- */
function fit(ta) { ta.style.height = "auto"; ta.style.height = ta.scrollHeight + "px"; }
function autosize() { fit(el.input); }
function updateSendBtn() {
  const busy = !!(S.currentId && S.gens.has(S.currentId));
  el.sendBtn.classList.toggle("stop", busy);
  el.sendBtn.setAttribute("aria-label", busy ? t("Stop") : t("Send"));
  el.sendBtn.disabled = !busy && ((!el.input.value.trim() && !attach.ready.length) || attach.reading);
}

/* attached files */
$("#attachBtn").addEventListener("click", () => pickFiles((files) => { attach.add(files); el.input.focus({ preventScroll: true }); }));
el.composer.addEventListener("paste", (e) => {
  const files = Array.from(e.clipboardData?.files || []);
  if (!files.length) return;
  e.preventDefault();
  attach.add(files);
});
// Drop files anywhere on the chat (desktop).
el.main.addEventListener("dragover", (e) => {
  if (!e.dataTransfer?.types?.includes("Files") || el.main.classList.contains("is-screen")) return;
  e.preventDefault();
  el.composer.classList.add("drop");
});
el.main.addEventListener("dragleave", (e) => { if (!el.main.contains(e.relatedTarget)) el.composer.classList.remove("drop"); });
el.main.addEventListener("drop", (e) => {
  el.composer.classList.remove("drop");
  if (!e.dataTransfer?.files?.length || el.main.classList.contains("is-screen")) return;
  e.preventDefault();
  attach.add(e.dataTransfer.files);
});
el.input.addEventListener("input", () => { autosize(); updateSendBtn(); });
el.input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !isTouch) {
    e.preventDefault();
    if (!(S.currentId && S.gens.has(S.currentId))) send(el.input.value);
  }
});
el.composer.addEventListener("submit", (e) => {
  e.preventDefault();
  if (S.currentId && S.gens.has(S.currentId)) stop();
  else send(el.input.value);
});

/* ---------------- new chat ---------------- */
function newChat() { closeSidebar(); navigate("#/"); }
$("#newChat").addEventListener("click", newChat);
$("#newChatTop").addEventListener("click", newChat);

/* ---------------- settings ---------------- */
$("#openSettings").addEventListener("click", openSettings);
async function openSettings() {
  closeSidebar();
  const p = S.profile;
  let mode = p.model || "fast";
  const account = DEMO
    ? `<p><span class="tag-demo">${esc(t("Demo mode"))}</span> ${esc(t("Chats are saved in this browser only and replies are samples. To use the real AI, fill in web/config.js (see the README)."))}</p>`
    : `<p>${esc(t("Signed in as"))} <b dir="auto">${esc(p.username)}</b></p>`;
  const linked = ["github", "supabase"].filter((k) => S.conn?.[k]?.connected).map((k) => (k === "github" ? "GitHub" : "Supabase"));
  const owner = !$("#openSites").hidden;
  await openDialog({
    title: t("Settings"),
    html: `
      <label class="field"><span>${esc(t("What should {name} call you?", { name: APP_NAME }))}</span>
        <input id="setName" maxlength="60" dir="auto" autocomplete="off"></label>
      <label class="field"><span>${esc(t("How should {name} respond?", { name: APP_NAME }))}</span>
        <textarea id="setInstr" maxlength="4000" dir="auto"
          placeholder="${esc(t("For example: Keep answers short. I'm learning JavaScript. Reply in Arabic."))}"></textarea></label>
      <div class="field"><span>${esc(t("Model"))}</span></div>
      <div class="radio-row" id="setMode">${Object.entries(MODES).map(([k, m]) =>
        `<button type="button" class="radio-card" data-mode="${k}"><b>${esc(m.label)}</b><span>${esc(m.sub)}</span></button>`).join("")}</div>
      <div class="field"><span>${esc(t("Language"))}</span></div>
      <div class="radio-row" id="setLang">
        <button type="button" class="radio-card${isAr() ? "" : " selected"}" data-lang="en"><b>English</b></button>
        <button type="button" class="radio-card${isAr() ? " selected" : ""}" data-lang="ar"><b>العربية</b></button></div>
      <div class="settings-section">
        ${owner ? `<button type="button" class="settings-link" id="setSites">${wizIcons.globe}<span><b>${esc(t("My websites"))}</b><em>${esc(t("Websites you made with the wizard"))}</em></span></button>
        <button type="button" class="settings-link" id="setSetup">${wizIcons.tool}<span><b>${esc(t("Website setup"))}</b><em>${esc(t("Check what is set up for publishing websites"))}</em></span></button>` : ""}
        <button type="button" class="settings-link" id="setAct">${icons.list}<span><b>${esc(t("Activity"))}</b><em>${esc(t("Everything the AI published or changed"))}</em></span></button>
      </div>
      <details class="settings-section advanced"><summary>${esc(t("Advanced"))}</summary>
        <button type="button" class="settings-link" id="setConn">${icons.plug}<span><b>${esc(t("Connections"))}</b><em>${linked.length ? esc(t("{list} connected", { list: linked.join(" + ") })) : esc(t("Link your own GitHub and Supabase accounts to work on other projects in the chat"))}</em></span></button>
      </details>
      <div class="settings-section">${account}</div>`,
    actions: [
      DEMO
        ? { label: t("Clear demo data"), kind: "ghost", onClick: async (close) => {
            if (await confirmDialog(t("Clear demo data?"), t("All demo chats in this browser will be deleted."), t("Clear"), true)) {
              store.reset(); close(); location.hash = "#/"; location.reload();
            }
          } }
        : { label: t("Sign out"), kind: "ghost", onClick: async (close) => {
            close();
            S.gens.forEach((g) => g.ctrl.abort());
            await store.signOut();
            S.chats = []; S.currentId = null;
            history.replaceState(null, "", "#/");
            showAuth();
          } },
      { label: t("Cancel"), value: null },
      { label: t("Save"), kind: "primary", onClick: async (close) => {
          const patch = {
            display_name: $("#setName").value.trim(),
            custom_instructions: $("#setInstr").value.trim(),
            model: mode,
          };
          try {
            S.profile = { ...S.profile, ...(await store.saveProfile(patch)) };
          } catch (e) { toast(e.message); return; }
          renderMe(); renderMode(); renderGreeting();
          close();
          toast("Settings saved");
        } },
    ],
    onMount: (dlg, close) => {
      dlg.querySelector("#setConn").addEventListener("click", () => { close(); openConnections(); });
      dlg.querySelector("#setSites")?.addEventListener("click", () => { close(); navigate("#/sites"); });
      dlg.querySelector("#setSetup")?.addEventListener("click", () => { close(); navigate("#/setup"); });
      dlg.querySelectorAll("[data-lang]").forEach((b) => b.addEventListener("click", () => { if ((b.dataset.lang === "ar") !== isAr()) setLang(b.dataset.lang); }));
      dlg.querySelector("#setAct").addEventListener("click", () => { close(); openActivity(); });
      dlg.querySelector("#setName").value = p.display_name || "";
      dlg.querySelector("#setInstr").value = p.custom_instructions || "";
      const cards = dlg.querySelectorAll(".radio-card");
      const paint = () => cards.forEach((c) => c.classList.toggle("selected", c.dataset.mode === mode));
      cards.forEach((c) => c.addEventListener("click", () => { mode = c.dataset.mode; paint(); }));
      paint();
    },
  });
}

/* ---------------- side menu on phones ---------------- */
function openSidebar() { el.app.classList.add("side-open"); }
function closeSidebar() { el.app.classList.remove("side-open"); }
$("#openSide").addEventListener("click", openSidebar);
$("#closeSide").addEventListener("click", closeSidebar);
el.scrim.addEventListener("click", closeSidebar);

// Swipe from the left edge to open, swipe left to close (mirrored in Arabic).
(() => {
  let sx = null, sy = 0, dragging = false, startOpen = false, pos = 0;
  const flip = isAr() ? -1 : 1;
  const X = (touch) => (flip < 0 ? innerWidth - touch.clientX : touch.clientX);
  document.addEventListener("touchstart", (e) => {
    if (!isPhone() || e.touches.length !== 1 || el.app.hidden) return;
    const t = e.touches[0];
    startOpen = el.app.classList.contains("side-open");
    if (!startOpen && X(t) > 24) return;
    sx = X(t); sy = t.clientY; dragging = false;
  }, { passive: true });
  document.addEventListener("touchmove", (e) => {
    if (sx === null) return;
    const t = e.touches[0];
    const dx = X(t) - sx, dy = t.clientY - sy;
    if (!dragging) {
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) { dragging = true; el.app.classList.add("dragging"); }
      else if (Math.abs(dy) > 10) { sx = null; return; }
      else return;
    }
    const w = el.sidebar.offsetWidth;
    pos = startOpen ? Math.min(0, dx) : Math.min(0, -w + dx);
    pos = Math.max(-w, pos);
    el.sidebar.style.transform = `translateX(${pos * flip}px)`;
    el.scrim.style.opacity = String(1 + pos / w);
    el.scrim.style.pointerEvents = "auto";
  }, { passive: true });
  document.addEventListener("touchend", () => {
    if (sx === null) return;
    sx = null;
    if (!dragging) return;
    dragging = false;
    el.app.classList.remove("dragging");
    el.sidebar.style.transform = "";
    el.scrim.style.opacity = "";
    el.scrim.style.pointerEvents = "";
    if (pos > -el.sidebar.offsetWidth / 2) openSidebar(); else closeSidebar();
  });
})();
