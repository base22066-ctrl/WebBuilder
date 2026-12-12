// Reading and saving a person's linked accounts. Tokens are stored encrypted
// in connection_tokens, which only the server (service role) can read.
import { admin } from "./auth.ts";
import { decrypt, encrypt } from "./crypto.ts";
import { type Provider, refreshTokens, type TokenSet, ToolError } from "./providers.ts";

export type Connection = {
  provider: Provider;
  method: "oauth" | "token";
  account: Record<string, unknown>;
  settings: Record<string, unknown>;
  token: string;
};

const iso = (secondsFromNow?: number | null) =>
  secondsFromNow ? new Date(Date.now() + secondsFromNow * 1000).toISOString() : null;

export async function saveConnection(
  uid: string,
  provider: Provider,
  method: "oauth" | "token",
  account: Record<string, unknown>,
  tokens: TokenSet,
) {
  const now = new Date().toISOString();
  const { data: existing } = await admin.from("connections").select("settings")
    .eq("user_id", uid).eq("provider", provider).maybeSingle();
  const { error } = await admin.from("connections").upsert({
    user_id: uid, provider, method, account, settings: existing?.settings ?? {}, updated_at: now,
  });
  if (error) throw new Error("Could not save the connection: " + error.message);
  await saveTokens(uid, provider, tokens);
}

async function saveTokens(uid: string, provider: Provider, t: TokenSet) {
  const { error } = await admin.from("connection_tokens").upsert({
    user_id: uid,
    provider,
    access_token: await encrypt(t.access),
    refresh_token: t.refresh ? await encrypt(t.refresh) : null,
    expires_at: iso(t.expiresIn),
    refresh_expires_at: iso(t.refreshExpiresIn),
    updated_at: new Date().toISOString(),
  });
  if (error) throw new Error("Could not save the connection: " + error.message);
}

export async function deleteConnection(uid: string, provider: Provider) {
  await admin.from("connections").delete().eq("user_id", uid).eq("provider", provider);
}

export async function listConnections(uid: string) {
  const { data } = await admin.from("connections").select("provider, method, account, settings, updated_at").eq("user_id", uid);
  return data ?? [];
}

export async function updateSettings(uid: string, provider: Provider, settings: Record<string, unknown>) {
  const { error } = await admin.from("connections").update({ settings, updated_at: new Date().toISOString() })
    .eq("user_id", uid).eq("provider", provider);
  if (error) throw new Error("Could not save: " + error.message);
}

// Returns the connection with a fresh access token, refreshing it if needed.
export async function getConnection(uid: string, provider: Provider): Promise<Connection | null> {
  const { data: c } = await admin.from("connections").select("provider, method, account, settings")
    .eq("user_id", uid).eq("provider", provider).maybeSingle();
  if (!c) return null;
  const { data: t } = await admin.from("connection_tokens").select("*")
    .eq("user_id", uid).eq("provider", provider).maybeSingle();
  if (!t) return null;
  const name = provider === "github" ? "GitHub" : "Supabase";
  let access: string;
  try {
    access = await decrypt(t.access_token);
  } catch {
    throw new ToolError(`Your ${name} connection can't be read any more (the server key changed). Reconnect ${name} in Settings > Connections.`);
  }
  const expiresSoon = t.expires_at && Date.parse(t.expires_at) - Date.now() < 120_000;
  if (expiresSoon) {
    if (!t.refresh_token) throw new ToolError(`Your ${name} connection expired. Reconnect ${name} in Settings > Connections.`);
    try {
      const fresh = await refreshTokens(provider, await decrypt(t.refresh_token));
      if (!fresh.refresh) fresh.refresh = await decrypt(t.refresh_token);
      await saveTokens(uid, provider, fresh);
      access = fresh.access;
    } catch (e) {
      console.error("refresh failed", provider, e);
      throw new ToolError(`Your ${name} connection expired. Reconnect ${name} in Settings > Connections.`);
    }
  }
  return { ...(c as Omit<Connection, "token">), token: access };
}
