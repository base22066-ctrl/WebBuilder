// The Projects repository: one GitHub repository (on the app owner's account)
// that holds every website made with the Wizard, one folder per website,
// published with GitHub Pages.
//
// Settings (Supabase secrets, set by the Deploy Supabase workflow):
//   SITES_GITHUB_TOKEN  a GitHub token for the owner's account (classic token
//                       with the "repo" scope, or a fine-grained token with
//                       Administration, Contents and Pages: read and write)
//   SITES_REPO          repository name, default "Projects"
import { env } from "./http.ts";

export class SetupError extends Error {
  constructor(message: string, public code = "setup") {
    super(message);
  }
}

const API = env("GITHUB_API_URL", "https://api.github.com").replace(/\/+$/, "");
export const SITES_TOKEN = env("SITES_GITHUB_TOKEN");
export const SITES_REPO = env("SITES_REPO", "Projects").replace(/[^\w.-]/g, "") || "Projects";

export async function ghs(
  method: string,
  path: string,
  body?: unknown,
  opts: { allow404?: boolean } = {},
  // deno-lint-ignore no-explicit-any
): Promise<any> {
  if (!SITES_TOKEN) throw new SetupError("The GitHub token for websites (SITES_GITHUB_TOKEN) is not saved yet.", "no_token");
  const res = await fetch(API + path, {
    method,
    headers: {
      Authorization: `Bearer ${SITES_TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "sage-sites",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 404 && opts.allow404) return null;
  if (!res.ok) {
    const t = await res.text();
    let msg = t.slice(0, 300);
    try { msg = JSON.parse(t).message ?? msg; } catch { /* keep text */ }
    if (res.status === 401) throw new SetupError("GitHub refused the websites token (SITES_GITHUB_TOKEN). It may have expired: make a new one.", "bad_token");
    if (res.status === 403 && /rate limit/i.test(msg)) throw new SetupError("GitHub's rate limit was reached. Wait a minute and try again.", "rate");
    if (res.status === 403 || (res.status === 404 && /^\/user\/repos|\/pages/.test(path))) {
      throw new SetupError(`GitHub says the websites token isn't allowed to do this (${msg}). Check the token's permissions.`, "permission");
    }
    throw new Error(`GitHub said: ${msg} (${res.status})`);
  }
  if (res.status === 204) return null;
  return res.json();
}

let loginCache = "";
export async function ownerLogin(): Promise<string> {
  if (!loginCache) loginCache = (await ghs("GET", "/user")).login;
  return loginCache;
}

export async function repoPath(): Promise<string> {
  return `/repos/${await ownerLogin()}/${SITES_REPO}`;
}

export async function pagesBase(): Promise<string> {
  const login = await ownerLogin();
  const pages = await ghs("GET", `${await repoPath()}/pages`, undefined, { allow404: true }).catch(() => null);
  const url = pages?.html_url || `https://${login.toLowerCase()}.github.io/${SITES_REPO}/`;
  return url.endsWith("/") ? url : url + "/";
}

export async function headSha(): Promise<string> {
  const ref = await ghs("GET", `${await repoPath()}/git/ref/heads/main`);
  return ref.object.sha;
}

// Every file in the repository: path -> blob sha.
export async function treeAt(sha: string): Promise<Map<string, { sha: string; mode: string }>> {
  const t = await ghs("GET", `${await repoPath()}/git/trees/${sha}?recursive=1`);
  const out = new Map<string, { sha: string; mode: string }>();
  for (const e of t.tree ?? []) if (e.type === "blob") out.set(e.path, { sha: e.sha, mode: e.mode });
  return out;
}

export type TreeChange =
  | { path: string; content: string }
  | { path: string; sha: string; mode?: string }
  | { path: string; delete: true };

// One commit on main with all the changes. Returns the new commit's sha.
export async function commit(message: string, changes: TreeChange[]): Promise<string> {
  const repo = await repoPath();
  for (let attempt = 0; ; attempt++) {
    const parent = await headSha();
    const base = await ghs("GET", `${repo}/git/commits/${parent}`);
    const tree = changes.map((c) =>
      "content" in c ? { path: c.path, mode: "100644", type: "blob", content: c.content }
      : "delete" in c ? { path: c.path, mode: "100644", type: "blob", sha: null }
      : { path: c.path, mode: c.mode || "100644", type: "blob", sha: c.sha });
    const newTree = await ghs("POST", `${repo}/git/trees`, { base_tree: base.tree.sha, tree });
    const made = await ghs("POST", `${repo}/git/commits`, { message, tree: newTree.sha, parents: [parent] });
    try {
      await ghs("PATCH", `${repo}/git/refs/heads/main`, { sha: made.sha });
      return made.sha;
    } catch (e) {
      // Someone else committed at the same moment: try again on top of it.
      if (attempt < 2 && /fast forward|422/i.test(String(e))) continue;
      throw e;
    }
  }
}

export async function readText(blobSha: string): Promise<string> {
  const b = await ghs("GET", `${await repoPath()}/git/blobs/${blobSha}`);
  const bin = Uint8Array.from(atob(String(b.content).replace(/\n/g, "")), (ch) => ch.charCodeAt(0));
  return new TextDecoder().decode(bin);
}

export function frontPage(owner: string, sites: { slug: string; title: string; description: string }[]): string {
  const e = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
  const cards = sites.map((s) => `    <a class="card" href="./${e(s.slug)}/">
      <b dir="auto">${e(s.title || s.slug)}</b>
      ${s.description ? `<span dir="auto">${e(s.description)}</span>` : ""}
      <em>/${e(s.slug)}/</em>
    </a>`).join("\n");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${e(owner)}'s projects</title>
<style>
  :root { color-scheme: light; }
  body { margin: 0; font: 16px/1.5 -apple-system, "Segoe UI", system-ui, Roboto, "Noto Sans Arabic", Arial, sans-serif; background: #f7f5ef; color: #2a2925; }
  main { max-width: 900px; margin: 0 auto; padding: 48px 20px; }
  h1 { font-family: Georgia, serif; font-weight: 500; font-size: 36px; margin: 0 0 6px; }
  p { color: #76726a; margin: 0 0 28px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 14px; }
  .card { display: flex; flex-direction: column; gap: 4px; padding: 18px; border-radius: 16px; background: #fff; border: 1px solid #e2ddd1; color: inherit; text-decoration: none; }
  .card:hover { border-color: #4f7a5a; }
  .card b { font-size: 17px; }
  .card span { color: #76726a; font-size: 14px; }
  .card em { color: #4f7a5a; font-style: normal; font-size: 13px; margin-top: auto; padding-top: 6px; }
  .empty { color: #a29d92; }
</style>
</head>
<body>
<main>
  <h1>Projects</h1>
  <p>Websites by ${e(owner)}.</p>
  <div class="grid">
${cards || '    <span class="empty">No websites yet.</span>'}
  </div>
</main>
</body>
</html>
`;
}
