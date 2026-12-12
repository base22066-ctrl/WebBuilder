// Small helpers shared by the Sage edge functions.

// ALLOWED_ORIGINS: optional comma-separated list of sites allowed to call the
// functions (for example "https://you.github.io"). Leave it unset to allow any
// site: every request still needs a signed-in user's token, so this is only an
// extra lock, not the main one.
const allowed = (Deno.env.get("ALLOWED_ORIGINS") ?? "")
  .split(",")
  .map((s) => s.trim().replace(/\/+$/, ""))
  .filter(Boolean);

export function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("origin") ?? "";
  const local = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  let allow = "*";
  if (allowed.length) allow = allowed.includes(origin) || local ? origin : allowed[0];
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

export function json(req: Request, status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req), "Content-Type": "application/json" },
  });
}

export function env(name: string, fallback = ""): string {
  const v = Deno.env.get(name);
  return v === undefined || v === "" ? fallback : v;
}

// The service key: older projects call it SUPABASE_SERVICE_ROLE_KEY, newer ones
// may only provide SUPABASE_SECRET_KEYS (a JSON object of named keys).
export function serviceKey(): string {
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) return legacy;
  try {
    const keys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
    return keys.default ?? Object.values(keys)[0] ?? "";
  } catch {
    return "";
  }
}
