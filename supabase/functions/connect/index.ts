// Linking a person's own GitHub and Supabase accounts.
//
//   POST /connect/status       what is linked + which sign-in pages are set up
//   POST /connect/start        { provider, returnTo } -> { url } of the sign-in page
//   GET  /connect/callback/:p  the sign-in page sends people back here
//   POST /connect/token        { provider, token } link with a pasted access token
//   POST /connect/disconnect   { provider }
//   POST /connect/settings     { repo, main_ok } allow commits to a repo's main branch
import { admin, HttpError, requireUser } from "../_shared/auth.ts";
import { describeAccount, exchangeCode, gh, githubWeb, oauth, oauthReady, type Provider, supabaseApi, ToolError } from "../_shared/providers.ts";
import { deleteConnection, getConnection, listConnections, saveConnection, updateSettings } from "../_shared/connections.ts";
import { openState, pkceChallenge, randomVerifier, sealState } from "../_shared/crypto.ts";
import { corsHeaders, env, json } from "../_shared/http.ts";
import { TOOL_META } from "../_shared/tools.ts";

const isProvider = (p: unknown): p is Provider => p === "github" || p === "supabase";
const allowedOrigins = env("ALLOWED_ORIGINS").split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);

function checkReturnTo(raw: unknown): string {
  let u: URL;
  try { u = new URL(String(raw)); } catch { throw new HttpError(400, "Bad return address."); }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new HttpError(400, "Bad return address.");
  const local = /^(localhost|127\.0\.0\.1)$/.test(u.hostname);
  if (allowedOrigins.length && !local && !allowedOrigins.includes(u.origin)) throw new HttpError(400, "This site is not in ALLOWED_ORIGINS.");
  u.hash = "";
  return u.toString();
}

function backTo(returnTo: string, params: Record<string, string>) {
  const q = new URLSearchParams(params).toString();
  return new Response(null, { status: 302, headers: { Location: `${returnTo}#/connections?${q}` } });
}

async function status(uid: string) {
  const rows = await listConnections(uid);
  const out: Record<string, unknown> = {};
  for (const p of ["github", "supabase"] as Provider[]) {
    const row = rows.find((r) => r.provider === p);
    const info: Record<string, unknown> = {
      oauth: oauthReady(p),
      connected: Boolean(row),
      method: row?.method ?? null,
      account: row?.account ?? null,
      settings: row?.settings ?? {},
    };
    if (p === "github" && oauth.github.slug) info.install_url = `${githubWeb}/apps/${oauth.github.slug}/installations/new`;
    if (p === "github" && row?.method === "oauth") {
      try {
        const conn = await getConnection(uid, "github");
        const inst = conn && await gh(conn.token, "GET", "/user/installations?per_page=100");
        info.installations = inst?.total_count ?? 0;
      } catch (e) {
        info.problem = (e as Error).message;
      }
    }
    out[p] = info;
  }
  out.tools = TOOL_META;
  return out;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(req) });
  const url = new URL(req.url);
  const route = url.pathname.replace(/^.*?\/connect\/?/, "").replace(/\/+$/, "");

  try {
    // ----- coming back from GitHub / Supabase (a normal browser visit, no token) -----
    const cb = route.match(/^callback\/(github|supabase)$/);
    if (cb && req.method === "GET") {
      const provider = cb[1] as Provider;
      const st = await openState<{ uid: string; p: Provider; v: string; r: string }>(url.searchParams.get("state") ?? "");
      if (!st || st.p !== provider) return new Response("This link has expired. Go back to the app and try Connect again.", { status: 400 });
      const err = url.searchParams.get("error");
      if (err) return backTo(st.r, { error: url.searchParams.get("error_description") || err, provider });
      const code = url.searchParams.get("code");
      if (!code) return backTo(st.r, { error: "No code came back.", provider });
      try {
        const tokens = await exchangeCode(provider, code, st.v);
        const account = await describeAccount(provider, tokens.access);
        await saveConnection(st.uid, provider, "oauth", account, tokens);
        return backTo(st.r, { ok: provider });
      } catch (e) {
        console.error("callback", provider, e);
        return backTo(st.r, { error: (e as Error).message, provider });
      }
    }

    if (req.method !== "POST") return json(req, 405, { error: "Method not allowed" });
    const uid = await requireUser(req);
    const body = await req.json().catch(() => ({}));

    if (route === "status") return json(req, 200, await status(uid));

    if (route === "start") {
      if (!isProvider(body.provider)) throw new HttpError(400, "Unknown service.");
      const p = body.provider;
      if (!oauthReady(p)) throw new HttpError(400, "The sign-in page for this service is not set up on this server. Use an access token instead.");
      const returnTo = checkReturnTo(body.returnTo);
      const verifier = randomVerifier();
      const state = await sealState({ uid, p, v: verifier, r: returnTo });
      const redirect = `${env("SUPABASE_URL").replace(/\/+$/, "")}/functions/v1/connect/callback/${p}`;
      let target: string;
      if (p === "github") {
        target = `${githubWeb}/login/oauth/authorize?` + new URLSearchParams({
          client_id: oauth.github.clientId, redirect_uri: redirect, state,
        });
      } else {
        target = `${supabaseApi}/v1/oauth/authorize?` + new URLSearchParams({
          client_id: oauth.supabase.clientId, redirect_uri: redirect, response_type: "code", state,
          code_challenge: await pkceChallenge(verifier), code_challenge_method: "S256",
        });
      }
      return json(req, 200, { url: target });
    }

    if (route === "token") {
      if (!isProvider(body.provider)) throw new HttpError(400, "Unknown service.");
      const token = String(body.token ?? "").trim();
      if (token.length < 20 || /\s/.test(token)) throw new HttpError(400, "That doesn't look like an access token.");
      let account: Record<string, unknown>;
      try {
        account = await describeAccount(body.provider, token);
      } catch (e) {
        throw new HttpError(400, e instanceof ToolError ? "That token didn't work: " + e.message : "That token didn't work.");
      }
      await saveConnection(uid, body.provider, "token", account, { access: token });
      return json(req, 200, await status(uid));
    }

    if (route === "disconnect") {
      if (!isProvider(body.provider)) throw new HttpError(400, "Unknown service.");
      await deleteConnection(uid, body.provider);
      return json(req, 200, await status(uid));
    }

    if (route === "settings") {
      const repo = String(body.repo ?? "");
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new HttpError(400, "Bad repository name.");
      const { data: row } = await admin.from("connections").select("settings").eq("user_id", uid).eq("provider", "github").maybeSingle();
      if (!row) throw new HttpError(400, "GitHub is not connected.");
      const list = new Set<string>(Array.isArray(row.settings?.main_ok) ? row.settings.main_ok : []);
      if (body.main_ok) list.add(repo.toLowerCase()); else list.delete(repo.toLowerCase());
      await updateSettings(uid, "github", { ...row.settings, main_ok: [...list] });
      return json(req, 200, { ok: true, main_ok: [...list] });
    }

    return json(req, 404, { error: "Not found" });
  } catch (e) {
    if (e instanceof HttpError) return json(req, e.status, { error: e.message });
    if (e instanceof ToolError) return json(req, 400, { error: e.message });
    console.error(e);
    return json(req, 500, { error: "Something went wrong. Try again." });
  }
});
