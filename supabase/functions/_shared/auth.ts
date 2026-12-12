// Admin client + "who is calling?" check shared by the functions.
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.120.0";
import { env, serviceKey } from "./http.ts";

export const admin: SupabaseClient = createClient(env("SUPABASE_URL"), serviceKey(), {
  auth: { persistSession: false, autoRefreshToken: false },
});

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

// Returns the signed-in user's id, or throws 401/403.
// Only accounts with a profile (made by the signup function) may use the app.
export async function requireUser(req: Request): Promise<string> {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) throw new HttpError(401, "Please sign in again.");
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user) throw new HttpError(401, "Please sign in again.");
  const { data: profile } = await admin.from("profiles").select("user_id").eq("user_id", data.user.id).maybeSingle();
  if (!profile) throw new HttpError(403, "This account is not set up for the app.");
  return data.user.id;
}
