// Websites made with the Wizard. Only the app's owner (the first account) may
// use it. Every call is a POST with { action, ... }:
//   status                      what is set up and what is missing
//   setup                       create the Projects repository and turn on Pages
//   list                        the websites
//   check_name  { slug }        is this name free?
//   files       { slug }        a website's current files (to change it)
//   check       { slug, spec }  what a data change would do, in plain words
//   publish     { slug, title, description, lang, request, files, delete, spec, confirm_delete }
//   versions    { slug }        saved versions of a website
//   restore     { slug, sha }   go back to a saved version
//   pages       { sha? }        is the latest publish live yet?
import postgres from "npm:postgres@3.4.5";
import { admin, HttpError, requireUser } from "../_shared/auth.ts";
import { corsHeaders, env, json } from "../_shared/http.ts";
import {
  commit, frontPage, ghs, headSha, ownerLogin, pagesBase, readText, repoPath, SetupError, SITES_REPO, SITES_TOKEN,
  treeAt, type TreeChange,
} from "../_shared/projects.ts";
import { cleanSpec, type Existing, fullName, planChanges, prefixFor, SpecError, type Table } from "../_shared/sitedata.ts";

const SLUG = /^[a-z][a-z0-9-]{1,29}$/;
const RESERVED_SLUGS = new Set(["index", "assets", "static", "api", "admin", "app"]);
const FILE_PATH = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,80}(\/[A-Za-z0-9_][A-Za-z0-9._-]{0,80}){0,4}$/;
const TEXT_EXT = /\.(html?|css|js|mjs|json|svg|txt|md|xml|webmanifest)$/i;
const MAX_FILE = 1_000_000, MAX_TOTAL = 3_000_000, MAX_FILES = 40;

type SiteRow = {
  slug: string; user_id: string; title: string; description: string; lang: string;
  tables: Table[]; history: { at: string; request: string; sha: string; kind?: string }[]; last_sha: string | null;
  created_at: string; updated_at: string;
};

async function isOwner(uid: string): Promise<boolean> {
  const { data } = await admin.from("profiles").select("user_id").order("created_at", { ascending: true }).limit(1);
  return data?.[0]?.user_id === uid;
}

function db() {
  const url = env("SUPABASE_DB_URL");
  if (!url) throw new HttpError(500, "The database address (SUPABASE_DB_URL) is missing in the functions' settings.");
  return postgres(url, { prepare: false, max: 1, idle_timeout: 5, connect_timeout: 15 });
}

async function allSites(): Promise<SiteRow[]> {
  const { data, error } = await admin.from("sites").select("*").order("updated_at", { ascending: false });
  if (error) throw new HttpError(500, "The websites table is missing. Run Deploy Supabase again. (" + error.message + ")");
  return (data ?? []) as SiteRow[];
}

async function getSite(slug: string): Promise<SiteRow | null> {
  const { data } = await admin.from("sites").select("*").eq("slug", slug).maybeSingle();
  return (data as SiteRow) ?? null;
}

function needSlug(raw: unknown): string {
  const s = String(raw ?? "");
  if (!SLUG.test(s)) throw new HttpError(400, "The name must be 2 to 30 letters, numbers or dashes, starting with a letter.");
  return s;
}

async function log(uid: string, row: { tool: string; title: string; status: "ok" | "error" | "denied"; link?: string; detail?: string }) {
  const { error } = await admin.from("tool_runs").insert({ user_id: uid, kind: "write", ...row, detail: row.detail?.slice(0, 1000) });
  if (error) console.error("log", error);
}

async function existing(slug: string, sql: postgres.Sql): Promise<Existing> {
  const sites = await allSites();
  const mine = sites.find((s) => s.slug === slug)?.tables ?? [];
  const othersFull = new Set<string>();
  for (const s of sites) if (s.slug !== slug) for (const t of s.tables ?? []) othersFull.add(fullName(s.slug, t.name));
  const rows = await sql`select table_name, column_name from information_schema.columns where table_schema = 'public'`;
  const dbTables = new Set<string>();
  const dbColumns = new Map<string, Set<string>>();
  const prefix = prefixFor(slug);
  for (const r of rows) {
    dbTables.add(r.table_name);
    if (r.table_name.startsWith(prefix)) {
      if (!dbColumns.has(r.table_name)) dbColumns.set(r.table_name, new Set());
      dbColumns.get(r.table_name)!.add(r.column_name);
    }
  }
  return { mine, othersFull, dbTables, dbColumns };
}

async function frontPageChange(override?: { slug: string; title: string; description: string }): Promise<TreeChange> {
  const sites = (await allSites()).filter((s) => s.slug !== override?.slug).map((s) => ({ slug: s.slug, title: s.title, description: s.description }));
  if (override) sites.unshift(override);
  sites.sort((a, b) => (a.title || a.slug).localeCompare(b.title || b.slug));
  return { path: "index.html", content: frontPage(await ownerLogin(), sites) };
}

async function status() {
  const out: Record<string, unknown> = { token: !!SITES_TOKEN, repo_name: SITES_REPO, problems: [] as string[] };
  const problems = out.problems as string[];
  // Database
  try { await allSites(); out.database = true; } catch (e) { out.database = false; problems.push((e as Error).message); }
  if (!SITES_TOKEN) { problems.push("no_token"); return out; }
  try {
    out.login = await ownerLogin();
    const repo = await ghs("GET", await repoPath(), undefined, { allow404: true });
    out.repo = !!repo;
    if (repo) {
      out.repo_url = repo.html_url;
      out.repo_private = repo.private;
      const pages = await ghs("GET", `${await repoPath()}/pages`, undefined, { allow404: true });
      out.pages = !!pages;
      if (pages) out.pages_url = pages.html_url;
    }
  } catch (e) {
    problems.push((e as Error).message);
  }
  return out;
}

async function setup(uid: string) {
  const login = await ownerLogin();
  let repo = await ghs("GET", await repoPath(), undefined, { allow404: true });
  if (!repo) {
    repo = await ghs("POST", "/user/repos", {
      name: SITES_REPO, description: "Websites made with the Wizard", auto_init: true, private: false,
      has_wiki: false, has_projects: false,
    });
  }
  // A brand-new repository can take a moment before its branch is ready, and a
  // repository made by hand can be completely empty (no branch at all). Git's
  // tree API can't write to an empty repository, so the first file goes in
  // through the contents API, which can.
  const branch = repo.default_branch || "main";
  const hasBranch = async () => !!(await ghs("GET", `${await repoPath()}/git/ref/heads/${branch}`, undefined, { allow404: true }).catch(() => null));
  let ready = false;
  for (let i = 0; i < 8 && !ready; i++) {
    ready = await hasBranch();
    if (!ready) await new Promise((r) => setTimeout(r, 1000));
  }
  if (!ready) {
    await ghs("PUT", `${await repoPath()}/contents/README.md`, {
      message: "Start the Projects site", branch,
      content: btoa("# Projects\n\nWebsites made with the Wizard.\n"),
    });
    for (let i = 0; i < 10 && !(await hasBranch()); i++) await new Promise((r) => setTimeout(r, 1000));
  }
  const pages = await ghs("GET", `${await repoPath()}/pages`, undefined, { allow404: true });
  if (!pages) {
    let lastErr: unknown = null;
    for (let i = 0; i < 4; i++) {
      try {
        await ghs("POST", `${await repoPath()}/pages`, { source: { branch, path: "/" } });
        lastErr = null;
        break;
      } catch (e) {
        if (/already|409/i.test(String(e))) { lastErr = null; break; }
        lastErr = e;
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
    if (lastErr) throw lastErr;
  }
  const tree = await treeAt(await headSha());
  if (!tree.has(".nojekyll") || !tree.has("index.html")) {
    await commit("Set up the Projects site", [{ path: ".nojekyll", content: "" }, await frontPageChange()]);
  }
  await log(uid, { tool: "sites_setup", title: `Set up the ${SITES_REPO} site on GitHub`, status: "ok", link: repo.html_url });
  return { ok: true, login, repo_url: repo.html_url, pages_url: await pagesBase() };
}

function cleanFiles(raw: unknown): Map<string, string> {
  const files = new Map<string, string>();
  if (!raw || typeof raw !== "object") return files;
  let total = 0;
  for (const [p, c] of Object.entries(raw as Record<string, unknown>)) {
    if (!FILE_PATH.test(p) || p.split("/").some((x) => x === "." || x === "..")) throw new HttpError(400, `"${p}" is not a usable file name.`);
    if (typeof c !== "string") throw new HttpError(400, `The file ${p} is empty or not text.`);
    if (c.length > MAX_FILE) throw new HttpError(400, `The file ${p} is too big.`);
    total += c.length;
    files.set(p, c);
  }
  if (files.size > MAX_FILES) throw new HttpError(400, "Too many files in one go.");
  if (total > MAX_TOTAL) throw new HttpError(400, "The website is too big.");
  return files;
}

async function applyData(slug: string, rawSpec: unknown, confirmDelete: boolean, dryRun: boolean) {
  const spec = cleanSpec(rawSpec);
  const empty = !spec.tables.length && !Object.keys(spec.rows).length && !spec.drop_tables.length && !spec.replace_rows.length;
  const site = await getSite(slug);
  if (empty) return { lines: [], dangerous: false, tables: site?.tables ?? [] };
  const sql = db();
  try {
    const plan = planChanges(slug, spec, await existing(slug, sql));
    if (dryRun) return { lines: plan.lines, dangerous: plan.dangerous, tables: plan.tables };
    if (plan.dangerous && !confirmDelete) throw new HttpError(409, "This change deletes saved data and needs your confirmation.");
    await sql.begin(async (tx) => {
      for (const s of plan.sql) await tx.unsafe(s);
      for (const ins of plan.inserts) {
        // deno-lint-ignore no-explicit-any
        await tx`insert into ${tx("public")}.${tx(ins.table)} ${tx(ins.rows as any, ins.columns)}`;
      }
      // Let the data API see new tables and columns right away.
      if (plan.sql.length) await tx.unsafe(`notify pgrst, 'reload schema'`);
    });
    return { lines: plan.lines, dangerous: plan.dangerous, tables: plan.tables };
  } catch (e) {
    if (e instanceof SpecError) throw new HttpError(400, e.message);
    if (e instanceof HttpError) throw e;
    const msg = (e as Error).message || String(e);
    console.error("site data", msg);
    throw new HttpError(400, `The database change didn't work: ${msg}`);
  } finally {
    await sql.end({ timeout: 2 }).catch(() => {});
  }
}

async function publish(uid: string, body: Record<string, unknown>) {
  const slug = needSlug(body.slug);
  const files = cleanFiles(body.files);
  const del = (Array.isArray(body.delete) ? body.delete : []).map(String).filter((p) => FILE_PATH.test(p) && !files.has(p));
  const title = String(body.title ?? "").trim().slice(0, 80) || slug;
  const description = String(body.description ?? "").trim().slice(0, 200);
  const lang = body.lang === "ar" ? "ar" : "en";
  const request = String(body.request ?? "").trim().slice(0, 2000);
  let site = await getSite(slug);
  if (site && site.user_id !== uid) throw new HttpError(403, "This website belongs to someone else.");
  const tree = await treeAt(await headSha());
  if (!site) {
    if (RESERVED_SLUGS.has(slug)) throw new HttpError(400, "That name is reserved. Pick another one.");
    if ([...tree.keys()].some((p) => p.startsWith(slug + "/"))) throw new HttpError(409, "A folder with this name already exists in the Projects repository. Pick another name.");
    if (!files.has("index.html")) throw new HttpError(400, "A new website needs an index.html page.");
  }
  if (!files.size && !del.length && !body.spec) throw new HttpError(400, "Nothing to publish.");

  // 1. Data tables first: if they fail, nothing is published.
  const data = await applyData(slug, body.spec, body.confirm_delete === true, false);

  // 2. The files, the front page and the website row, in one commit.
  if (!site) {
    const { data: row, error } = await admin.from("sites").insert({ slug, user_id: uid, title, description, lang, tables: data.tables }).select("*").single();
    if (error) throw new HttpError(500, error.message);
    site = row as SiteRow;
  }
  const changes: TreeChange[] = [...files].map(([p, c]) => ({ path: `${slug}/${p}`, content: c }));
  for (const p of del) if (tree.has(`${slug}/${p}`)) changes.push({ path: `${slug}/${p}`, delete: true });
  changes.push(await frontPageChange({ slug, title, description }));
  if (!tree.has(".nojekyll")) changes.push({ path: ".nojekyll", content: "" });
  const isNew = !site.last_sha;
  const message = `${isNew ? "Create" : "Update"} ${slug}${request ? `: ${request.split("\n")[0].slice(0, 60)}` : ""}`;
  let sha: string;
  try {
    sha = await commit(message, changes);
  } catch (e) {
    if (isNew) await admin.from("sites").delete().eq("slug", slug).is("last_sha", null);
    throw e;
  }
  const history = [{ at: new Date().toISOString(), request: request || (isNew ? "Created" : "Updated"), sha, kind: isNew ? "create" : "update" }, ...(site.history ?? [])].slice(0, 50);
  await admin.from("sites").update({ title, description, lang, tables: data.tables, history, last_sha: sha, updated_at: new Date().toISOString() }).eq("slug", slug);
  const url = (await pagesBase()) + slug + "/";
  await log(uid, { tool: "sites_publish", title: `${isNew ? "Published" : "Updated"} the website ${title}`, status: "ok", link: url, detail: [request, ...data.lines.map((l) => l.text)].filter(Boolean).join(" · ") });
  return { ok: true, sha, url, lines: data.lines };
}

async function siteFiles(slug: string) {
  const tree = await treeAt(await headSha());
  const files: Record<string, string> = {};
  const other: string[] = [];
  let total = 0;
  for (const [p, info] of tree) {
    if (!p.startsWith(slug + "/")) continue;
    const rel = p.slice(slug.length + 1);
    if (rel === "data.js") continue; // made by the app
    if (TEXT_EXT.test(rel) && total < 600_000) {
      const text = await readText(info.sha);
      total += text.length;
      files[rel] = text;
    } else other.push(rel);
  }
  return { files, other };
}

async function versions(slug: string) {
  const list = await ghs("GET", `${await repoPath()}/commits?path=${encodeURIComponent(slug)}&per_page=30`);
  return list.map((c: { sha: string; commit: { message: string; committer: { date: string } } }) =>
    ({ sha: c.sha, message: c.commit.message.split("\n")[0], date: c.commit.committer.date }));
}

async function restore(uid: string, slug: string, sha: string) {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new HttpError(400, "Bad version.");
  const site = await getSite(slug);
  if (!site) throw new HttpError(404, "Website not found.");
  if (site.user_id !== uid) throw new HttpError(403, "This website belongs to someone else.");
  const list = await versions(slug);
  const v = list.find((x: { sha: string }) => x.sha === sha);
  if (!v) throw new HttpError(400, "That version isn't one of this website's versions.");
  const [now, then] = await Promise.all([treeAt(await headSha()), treeAt(sha)]);
  const changes: TreeChange[] = [];
  const pre = slug + "/";
  for (const [p, info] of then) if (p.startsWith(pre) && now.get(p)?.sha !== info.sha) changes.push({ path: p, sha: info.sha, mode: info.mode });
  for (const p of now.keys()) if (p.startsWith(pre) && !then.has(p)) changes.push({ path: p, delete: true });
  if (!changes.length) return { ok: true, sha: site.last_sha, unchanged: true };
  const when = new Date(v.date).toISOString().slice(0, 16).replace("T", " ");
  const newSha = await commit(`Go back to an earlier version of ${slug} (${when})`, changes);
  const history = [{ at: new Date().toISOString(), request: `Went back to the version from ${when}`, sha: newSha, kind: "restore" }, ...(site.history ?? [])].slice(0, 50);
  await admin.from("sites").update({ history, last_sha: newSha, updated_at: new Date().toISOString() }).eq("slug", slug);
  const url = (await pagesBase()) + slug + "/";
  await log(uid, { tool: "sites_restore", title: `Went back to an earlier version of ${site.title || slug}`, status: "ok", link: url });
  return { ok: true, sha: newSha, url };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(req) });
  if (req.method !== "POST") return json(req, 405, { error: "Method not allowed" });
  try {
    const uid = await requireUser(req);
    const body = await req.json().catch(() => ({}));
    const owner = await isOwner(uid);
    if (!owner) {
      if (body.action === "status") return json(req, 200, { owner: false });
      throw new HttpError(403, "Only the app's owner can build websites.");
    }
    switch (body.action) {
      case "status":
        return json(req, 200, { owner: true, ...(await status()) });
      case "setup":
        return json(req, 200, await setup(uid));
      case "list": {
        const sites = await allSites();
        let base = "";
        try { base = await pagesBase(); } catch { /* not set up yet */ }
        return json(req, 200, {
          base,
          sites: sites.map((s) => ({
            slug: s.slug, title: s.title, description: s.description, lang: s.lang, tables: s.tables,
            history: s.history, updated_at: s.updated_at, created_at: s.created_at, url: base ? base + s.slug + "/" : "",
          })),
        });
      }
      case "check_name": {
        const slug = String(body.slug ?? "");
        if (!SLUG.test(slug)) return json(req, 200, { ok: false, reason: "format" });
        if (RESERVED_SLUGS.has(slug) || await getSite(slug)) return json(req, 200, { ok: false, reason: "taken" });
        const folder = await ghs("GET", `${await repoPath()}/contents/${slug}`, undefined, { allow404: true }).catch((e) => {
          if (e instanceof SetupError) throw e;
          return null;
        });
        if (folder) return json(req, 200, { ok: false, reason: "taken" });
        return json(req, 200, { ok: true, url: (await pagesBase()) + slug + "/" });
      }
      case "files":
        return json(req, 200, await siteFiles(needSlug(body.slug)));
      case "check":
        return json(req, 200, await applyData(needSlug(body.slug), body.spec, false, true));
      case "publish":
        return json(req, 200, await publish(uid, body));
      case "versions":
        return json(req, 200, { versions: await versions(needSlug(body.slug)) });
      case "restore":
        return json(req, 200, await restore(uid, needSlug(body.slug), String(body.sha ?? "")));
      case "pages": {
        const b = await ghs("GET", `${await repoPath()}/pages/builds/latest`, undefined, { allow404: true });
        return json(req, 200, { status: b?.status ?? "unknown", commit: b?.commit ?? null, error: b?.error?.message ?? null });
      }
      default:
        throw new HttpError(400, "Unknown action.");
    }
  } catch (e) {
    if (e instanceof HttpError) return json(req, e.status, { error: e.message });
    if (e instanceof SetupError) return json(req, 400, { error: e.message, setup: e.code });
    if (e instanceof SpecError) return json(req, 400, { error: e.message });
    console.error("sites", e);
    return json(req, 500, { error: (e as Error).message || "Something went wrong." });
  }
});
