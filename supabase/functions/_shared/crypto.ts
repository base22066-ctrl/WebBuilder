// Encryption for stored access tokens and for the OAuth "state" value.
//
// The key comes from the TOKEN_ENCRYPTION_KEY secret (any long random text).
// If it is not set, a key is derived from the project's service key, which
// works but means everyone must reconnect if that key is ever rotated.
import { serviceKey } from "./http.ts";

const te = new TextEncoder();
const td = new TextDecoder();

export const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function fromB64url(s: string): Uint8Array<ArrayBuffer> {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

let keyPromise: Promise<CryptoKey> | null = null;
function key(): Promise<CryptoKey> {
  if (!keyPromise) {
    const secret = Deno.env.get("TOKEN_ENCRYPTION_KEY") || serviceKey();
    if (!secret) throw new Error("No encryption key: set the TOKEN_ENCRYPTION_KEY secret.");
    keyPromise = crypto.subtle
      .digest("SHA-256", te.encode(secret + "|sage-token-key-v1"))
      .then((raw) => crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]));
  }
  return keyPromise;
}

export async function encrypt(text: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await key(), te.encode(text)));
  return `v1.${b64url(iv)}.${b64url(ct)}`;
}

export async function decrypt(sealed: string): Promise<string> {
  const [v, iv, ct] = sealed.split(".");
  if (v !== "v1" || !iv || !ct) throw new Error("bad sealed value");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64url(iv) }, await key(), fromB64url(ct));
  return td.decode(pt);
}

// Seal a small object (with an expiry) into a URL-safe string.
export async function sealState(obj: Record<string, unknown>, ttlSeconds = 900): Promise<string> {
  const s = await encrypt(JSON.stringify({ ...obj, exp: Date.now() + ttlSeconds * 1000 }));
  return s.replace(/\./g, "~");
}

export async function openState<T = Record<string, unknown>>(s: string): Promise<T | null> {
  try {
    const obj = JSON.parse(await decrypt(s.replace(/~/g, ".")));
    if (typeof obj.exp !== "number" || obj.exp < Date.now()) return null;
    return obj as T;
  } catch {
    return null;
  }
}

export function randomVerifier(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(32)));
}

export async function pkceChallenge(verifier: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", te.encode(verifier))));
}
