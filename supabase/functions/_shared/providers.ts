// GitHub and Supabase API helpers, OAuth settings, and token refresh.
import { env } from "./http.ts";

export type Provider = "github" | "supabase";

export class ToolError extends Error {}

/* ---------------- OAuth app settings (set by whoever runs this copy) ---------------- */
// GitHub App: GITHUB_APP_CLIENT_ID, GITHUB_APP_CLIENT_SECRET, GITHUB_APP_SLUG
// Supabase OAuth app: SB_OAUTH_CLIENT_ID, SB_OAUTH_CLIENT_SECRET
// (Supabase does not allow secret names starting with SUPABASE_.)
export const oauth = {
  github: {
    clientId: env("GITHUB_APP_CLIENT_ID"),
    clientSecret: env("GITHUB_APP_CLIENT_SECRET"),
    slug: env("GITHUB_APP_SLUG"),
  },
  supabase: {
    clientId: env("SB_OAUTH_CLIENT_ID"),
    clientSecret: env("SB_OAUTH_CLIENT_SECRET"),
  },
};
export const oauthReady = (p: Provider) => Boolean(oauth[p].clientId && oauth[p].clientSecret);
export const callbackUrl = (p: Provider) => `${env("SUPABASE_URL").replace(/\/+$/, "")}/functions/v1/connect/callback/${p}`;

export type TokenSet = {
  access: string;
  refresh?: string | null;
  expiresIn?: number | null;        // seconds
  refreshExpiresIn?: number | null; // seconds
};

/* ---------------- GitHub ---------------- */
// GITHUB_API_URL / GITHUB_URL can point at GitHub Enterprise Server.
const GH = env("GITHUB_API_URL", "https://api.github.com").replace(/\/+$/, "");
const GH_WEB = env("GITHUB_URL", "https://github.com").replace(/\/+$/, "");
export const githubWeb = GH_WEB;

export async function gh(
  token: string,
  method: string,
  path: string,
  body?: unknown,
  opts: { accept?: string; text?: boolean; allow404?: boolean } = {},
  // deno-lint-ignore no-explicit-any
): Promise<any> {
  const res = await fetch(path.startsWith("http") ? path : GH + path, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: opts.accept ?? "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "sage-chat",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 404 && opts.allow404) return null;
  if (!res.ok) {
    const t = await res.text();
    let msg = t.slice(0, 300);
    try {
      const j = JSON.parse(t);
      msg = j.message + (j.errors ? " " + JSON.stringify(j.errors).slice(0, 300) : "");
    } catch { /* keep text */ }
    if (res.status === 401) throw new ToolError("GitHub refused the access token. Reconnect GitHub in Settings > Connections.");
    if (res.status === 403 && /rate limit/i.test(msg)) throw new ToolError("GitHub rate limit reached. Wait a minute and try again.");
    if (res.status === 404) throw new ToolError(`GitHub: not found (${path.split("?")[0]}). The app may not have access to this repository.`);
    throw new ToolError(`GitHub said: ${msg} (${res.status})`);
  }
  if (res.status === 204) return null;
  return opts.text ? res.text() : res.json();
}

async function ghTokenRequest(params: Record<string, string>): Promise<TokenSet> {
  const res = await fetch(`${GH_WEB}/login/oauth/access_token`, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": "sage-chat" },
    body: JSON.stringify({ client_id: oauth.github.clientId, client_secret: oauth.github.clientSecret, ...params }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.error || !j.access_token) {
    throw new ToolError(`GitHub sign-in failed: ${j.error_description || j.error || res.status}`);
  }
  return {
    access: j.access_token,
    refresh: j.refresh_token ?? null,
    expiresIn: j.expires_in ?? null,
    refreshExpiresIn: j.refresh_token_expires_in ?? null,
  };
}

/* ---------------- Supabase Management API ---------------- */
const SB = env("SB_MANAGEMENT_API_URL", "https://api.supabase.com").replace(/\/+$/, "");
export const supabaseApi = SB;

export async function sbapi(
  token: string,
  method: string,
  path: string,
  body?: unknown,
  opts: { form?: FormData; allowStatus?: number[] } = {},
  // deno-lint-ignore no-explicit-any
): Promise<any> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: "application/json" };
  let payload: BodyInit | undefined;
  if (opts.form) payload = opts.form;
  else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(SB + path, { method, headers, body: payload });
  const t = await res.text();
  // deno-lint-ignore no-explicit-any
  let j: any = null;
  try { j = t ? JSON.parse(t) : null; } catch { j = t; }
  if (!res.ok) {
    if (opts.allowStatus?.includes(res.status)) return { __status: res.status, body: j };
    const msg = (j && (j.message || j.error || j.msg)) || String(t).slice(0, 300);
    if (res.status === 401) throw new ToolError("Supabase refused the access token. Reconnect Supabase in Settings > Connections.");
    throw new ToolError(`Supabase said: ${typeof msg === "string" ? msg : JSON.stringify(msg)} (${res.status})`);
  }
  return j;
}

async function sbTokenRequest(params: Record<string, string>): Promise<TokenSet> {
  const res = await fetch(`${SB}/v1/oauth/token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
      Authorization: "Basic " + btoa(`${oauth.supabase.clientId}:${oauth.supabase.clientSecret}`),
    },
    body: new URLSearchParams(params),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) throw new ToolError(`Supabase sign-in failed: ${j.message || j.error || res.status}`);
  return { access: j.access_token, refresh: j.refresh_token ?? null, expiresIn: j.expires_in ?? null };
}

/* ---------------- shared: exchange & refresh ---------------- */
export function exchangeCode(p: Provider, code: string, verifier: string): Promise<TokenSet> {
  if (p === "github") return ghTokenRequest({ code, redirect_uri: callbackUrl("github") });
  return sbTokenRequest({ grant_type: "authorization_code", code, redirect_uri: callbackUrl("supabase"), code_verifier: verifier });
}

export function refreshTokens(p: Provider, refresh: string): Promise<TokenSet> {
  if (p === "github") return ghTokenRequest({ grant_type: "refresh_token", refresh_token: refresh });
  return sbTokenRequest({ grant_type: "refresh_token", refresh_token: refresh });
}

// Who is this token for? (shown on the Connections page)
export async function describeAccount(p: Provider, token: string): Promise<Record<string, unknown>> {
  if (p === "github") {
    const u = await gh(token, "GET", "/user");
    return { login: u.login, name: u.name ?? "", avatar: u.avatar_url, url: u.html_url };
  }
  const orgs = await sbapi(token, "GET", "/v1/organizations").catch(() => []);
  const projects = await sbapi(token, "GET", "/v1/projects");
  return {
    orgs: Array.isArray(orgs) ? orgs.map((o: { name: string }) => o.name).slice(0, 5) : [],
    projects: Array.isArray(projects) ? projects.length : 0,
  };
}
