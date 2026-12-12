// Creates a Sage account from a username + PIN (no real email needed).
//
// The username is mapped to a hidden internal email (a hash of the username),
// and the PIN becomes the password as "sage-pin:" + PIN. The web app does the
// same mapping when signing in (see web/js/store.js, keep them in step).
//
// Who may sign up:
//   - the very first account can always be created (that is you, the owner);
//   - after that, only people who give the invite code stored in the
//     SIGNUP_CODE secret. If SIGNUP_CODE is not set, sign up is closed.
import { createClient } from "npm:@supabase/supabase-js@2.120.0";
import { corsHeaders, env, json, serviceKey } from "../_shared/http.ts";

const EMAIL_DOMAIN = "users.sage.local";

const normalize = (u: string) => u.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
const validName = (u: string) => [...u].length >= 3 && [...u].length <= 30 && !/[\p{Cc}@]/u.test(u);
const validPin = (p: string) => /^[0-9]{4,8}$/.test(p);

async function emailFor(u: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(u));
  const hex = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `u${hex.slice(0, 40)}@${EMAIL_DOMAIN}`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(req) });
  if (req.method !== "POST") return json(req, 405, { error: "Method not allowed" });

  let body: { username?: unknown; pin?: unknown; invite?: unknown };
  try {
    body = await req.json();
  } catch {
    return json(req, 400, { error: "Bad request" });
  }
  const username = normalize(String(body.username ?? ""));
  const pin = String(body.pin ?? "");
  const invite = String(body.invite ?? "").trim();

  if (!validName(username)) return json(req, 400, { error: "Username must be 3 to 30 characters, without @." });
  if (!validPin(pin)) return json(req, 400, { error: "PIN must be 4 to 8 digits." });

  const admin = createClient(env("SUPABASE_URL"), serviceKey(), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Is this the first account?
  const { count, error: countErr } = await admin
    .from("profiles")
    .select("user_id", { count: "exact", head: true });
  if (countErr) {
    console.error("count profiles", countErr);
    return json(req, 500, { error: "The database is not set up yet. Run the migration first." });
  }
  if ((count ?? 0) > 0) {
    const code = env("SIGNUP_CODE");
    if (!code) return json(req, 403, { error: "Sign up is closed. Ask the owner to set an invite code." });
    if (invite !== code) return json(req, 403, { error: "That invite code is not right." });
  }

  const { data, error } = await admin.auth.admin.createUser({
    email: await emailFor(username),
    password: "sage-pin:" + pin,
    email_confirm: true,
    user_metadata: { username },
  });
  if (error || !data.user) {
    const taken = /already|registered|exists/i.test(error?.message ?? "");
    if (!taken) console.error("createUser", error);
    return json(req, taken ? 409 : 500, {
      error: taken ? "That username is taken." : "Could not create the account. Try again.",
    });
  }

  const { error: profErr } = await admin.from("profiles").insert({
    user_id: data.user.id,
    username,
    display_name: username,
  });
  if (profErr) {
    console.error("insert profile", profErr);
    await admin.auth.admin.deleteUser(data.user.id);
    const taken = profErr.code === "23505";
    return json(req, taken ? 409 : 500, {
      error: taken ? "That username is taken." : "Could not create the account. Try again.",
    });
  }

  return json(req, 200, { ok: true });
});
