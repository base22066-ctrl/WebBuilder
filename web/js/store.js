// Data layer. Two stores with the same methods:
//   SupabaseStore: the real one (accounts, chats saved in Supabase).
//   LocalStore:    demo mode, saved in this browser only.

const EMAIL_DOMAIN = "users.sage.local"; // must match supabase/functions/signup
export const normalizeUsername = (u) => u.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
export const validUsername = (u) => [...u].length >= 3 && [...u].length <= 30 && !/[\p{Cc}@]/u.test(u);
export const validPin = (p) => /^[0-9]{4,8}$/.test(p);
const pinPassword = (pin) => "sage-pin:" + pin;

async function emailFor(username) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(username));
  const hex = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `u${hex.slice(0, 40)}@${EMAIL_DOMAIN}`;
}

export const uuid = () =>
  crypto.randomUUID ? crypto.randomUUID()
    : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) =>
      (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16));

const MSG_COLS = "id, seq, conversation_id, role, content, feedback, meta, created_at";

function fail(error, fallback) {
  if (!error) return;
  console.error(error);
  const e = new Error(navigator.onLine === false ? "You are offline." : fallback);
  e.cause = error;
  throw e;
}

/* ------------------------------------------------------------------ */
export class SupabaseStore {
  constructor(url, key) {
    this.demo = false;
    this.url = url.replace(/\/+$/, "");
    this.key = key;
    this.sb = window.supabase.createClient(this.url, key, {
      auth: { persistSession: true, autoRefreshToken: true, storageKey: "sage-auth" },
    });
    this.user = null;
  }

  onSignedOut(cb) {
    this.sb.auth.onAuthStateChange((event) => { if (event === "SIGNED_OUT") cb(); });
  }

  async init() {
    const { data } = await this.sb.auth.getSession();
    this.user = data.session?.user ?? null;
    return this.user;
  }

  async accessToken() {
    const { data } = await this.sb.auth.getSession();
    if (!data.session) throw new Error("Please sign in again.");
    return data.session.access_token;
  }

  functionUrl(name) { return `${this.url}/functions/v1/${name}`; }

  async signIn(username, pin) {
    const u = normalizeUsername(username);
    const { data, error } = await this.sb.auth.signInWithPassword({ email: await emailFor(u), password: pinPassword(pin) });
    if (error) {
      if (error.status === 429) throw new Error("Too many tries. Wait a few minutes and try again.");
      if (error.status === 400 || /invalid/i.test(error.message)) throw new Error("Wrong username or PIN.");
      fail(error, "Could not sign in. Check your connection.");
    }
    this.user = data.user;
    return this.user;
  }

  async signUp(username, pin, invite) {
    let res;
    try {
      res = await fetch(this.functionUrl("signup"), {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: this.key },
        body: JSON.stringify({ username: normalizeUsername(username), pin, invite }),
      });
    } catch {
      throw new Error("Could not reach the server. Is the signup function deployed?");
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Sign up failed (${res.status}).`);
    return this.signIn(username, pin);
  }

  async signOut() {
    await this.sb.auth.signOut();
    this.user = null;
  }

  async getProfile() {
    const { data, error } = await this.sb.from("profiles").select("*").eq("user_id", this.user.id).maybeSingle();
    fail(error, "Could not load your profile.");
    if (!data) throw new Error("This account is not set up for the app. Create your account from the sign-up screen.");
    return data;
  }

  async saveProfile(patch) {
    const { data, error } = await this.sb.from("profiles")
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq("user_id", this.user.id).select("*").single();
    fail(error, "Could not save your settings.");
    return data;
  }

  async listChats() {
    const { data, error } = await this.sb.from("conversations")
      .select("id, title, context, auto_approve, created_at, updated_at").order("updated_at", { ascending: false }).limit(1000);
    fail(error, "Could not load your chats.");
    return data;
  }

  async createChat(title = "New chat", extra = {}) {
    const { data, error } = await this.sb.from("conversations").insert({ id: uuid(), title, ...extra }).select("*").single();
    fail(error, "Could not start a new chat.");
    return data;
  }

  async updateChat(id, patch) {
    const { error } = await this.sb.from("conversations").update(patch).eq("id", id);
    fail(error, "Could not save the chat.");
  }

  async listToolRuns(limit = 100) {
    const { data, error } = await this.sb.from("tool_runs")
      .select("id, conversation_id, tool, title, kind, status, link, detail, created_at")
      .order("created_at", { ascending: false }).limit(limit);
    fail(error, "Could not load the activity log.");
    return data;
  }

  async renameChat(id, title) {
    const { error } = await this.sb.from("conversations").update({ title }).eq("id", id);
    fail(error, "Could not rename the chat.");
  }

  async deleteChat(id) {
    const { error } = await this.sb.from("conversations").delete().eq("id", id);
    fail(error, "Could not delete the chat.");
  }

  async listMessages(chatId) {
    const { data, error } = await this.sb.from("messages").select(MSG_COLS)
      .eq("conversation_id", chatId).order("seq", { ascending: true });
    fail(error, "Could not load this chat.");
    return data;
  }

  async addMessage(chatId, { role, content, meta = {} }) {
    const { data, error } = await this.sb.from("messages")
      .insert({ conversation_id: chatId, role, content, meta }).select(MSG_COLS).single();
    fail(error, "Could not save the message.");
    return data;
  }

  async updateMessage(id, patch) {
    const { error } = await this.sb.from("messages").update(patch).eq("id", id);
    fail(error, "Could not save that.");
  }

  // Delete a message and everything after it in the chat.
  async deleteFrom(chatId, seq) {
    const { error } = await this.sb.from("messages").delete().eq("conversation_id", chatId).gte("seq", seq);
    fail(error, "Could not update the chat.");
  }

  async searchMessages(q) {
    const like = `%${q.replace(/[\\%_]/g, (c) => "\\" + c)}%`;
    const { data, error } = await this.sb.from("messages").select("conversation_id").ilike("content", like).limit(300);
    if (error) { console.error(error); return new Set(); }
    return new Set(data.map((r) => r.conversation_id));
  }
}

/* ------------------------------------------------------------------ */
// Demo mode: everything in localStorage.
const LS_KEY = "sage-demo-v1";

export class LocalStore {
  constructor() {
    this.demo = true;
    this.user = { id: "demo-user" };
    this.db = this.load();
  }
  load() {
    try {
      const d = JSON.parse(localStorage.getItem(LS_KEY));
      if (d && d.profile && Array.isArray(d.chats) && Array.isArray(d.messages)) return d;
    } catch { /* start fresh */ }
    return {
      seq: 0,
      profile: { user_id: "demo-user", username: "guest", display_name: "", custom_instructions: "", model: "fast" },
      chats: [],
      messages: [],
    };
  }
  save() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(this.db)); } catch (e) { console.warn("demo save failed", e); }
  }
  reset() { localStorage.removeItem(LS_KEY); this.db = this.load(); }
  now() { return new Date().toISOString(); }
  onSignedOut() {}

  async init() { return this.user; }
  async signIn() { return this.user; }
  async signUp() { return this.user; }
  async signOut() {}
  async getProfile() { return { ...this.db.profile }; }
  async saveProfile(patch) { Object.assign(this.db.profile, patch); this.save(); return { ...this.db.profile }; }

  async listChats() {
    return [...this.db.chats].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).map((c) => ({ ...c }));
  }
  async updateChat(id, patch) {
    const c = this.db.chats.find((x) => x.id === id);
    if (c) { Object.assign(c, patch); this.save(); }
  }
  async listToolRuns() { return []; }
  async createChat(title = "New chat", extra = {}) {
    const t = this.now();
    const chat = { id: uuid(), title, context: {}, auto_approve: false, ...extra, created_at: t, updated_at: t };
    this.db.chats.push(chat); this.save();
    return { ...chat };
  }
  async renameChat(id, title) {
    const c = this.db.chats.find((x) => x.id === id);
    if (c) { c.title = title; this.save(); }
  }
  async deleteChat(id) {
    this.db.chats = this.db.chats.filter((c) => c.id !== id);
    this.db.messages = this.db.messages.filter((m) => m.conversation_id !== id);
    this.save();
  }
  async listMessages(chatId) {
    return this.db.messages.filter((m) => m.conversation_id === chatId).sort((a, b) => a.seq - b.seq).map((m) => ({ ...m }));
  }
  async addMessage(chatId, { role, content, meta = {} }) {
    const m = { id: uuid(), seq: ++this.db.seq, conversation_id: chatId, role, content, feedback: null, meta, created_at: this.now() };
    this.db.messages.push(m);
    const c = this.db.chats.find((x) => x.id === chatId);
    if (c) c.updated_at = m.created_at;
    this.save();
    return { ...m };
  }
  async updateMessage(id, patch) {
    const m = this.db.messages.find((x) => x.id === id);
    if (m) { Object.assign(m, patch); this.save(); }
  }
  async deleteFrom(chatId, seq) {
    this.db.messages = this.db.messages.filter((m) => !(m.conversation_id === chatId && m.seq >= seq));
    this.save();
  }
  async searchMessages(q) {
    const s = q.toLowerCase();
    return new Set(this.db.messages.filter((m) => m.content.toLowerCase().includes(s)).map((m) => m.conversation_id));
  }
}
