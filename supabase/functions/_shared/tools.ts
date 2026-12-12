// The AI's tools for GitHub and Supabase.
// "read" tools run on their own; "write" tools need the person's approval
// (the web app asks first, and shows a preview from preview()).
import type { Connection } from "./connections.ts";
import { gh, type Provider, sbapi, ToolError } from "./providers.ts";

export type ChatContext = { repo?: string; branch?: string; project?: { ref?: string; name?: string } };
export type Ctx = { uid: string; context: ChatContext; conns: Partial<Record<Provider, Connection>> };
// deno-lint-ignore no-explicit-any
type Args = Record<string, any>;
export type RunResult = { output: string; link?: string };
export type Preview =
  | { kind: "files"; title: string; note?: string; files: { path: string; status: string; before: string | null; after: string | null; tooBig?: boolean }[] }
  | { kind: "sql"; title: string; note?: string; sql: string }
  | { kind: "info"; title: string; note?: string; lines: string[] };

type Tool = {
  name: string;
  service: Provider;
  write: boolean;
  label: string; // shown in the chat, {arg} is filled in
  description: string;
  parameters: Record<string, unknown>;
  run: (ctx: Ctx, a: Args) => Promise<RunResult>;
  preview?: (ctx: Ctx, a: Args) => Promise<Preview>;
};

/* ---------------- helpers ---------------- */
const te = new TextEncoder();
const MAX_OUT = 24_000;
const trunc = (s: string, n = MAX_OUT) => (s.length > n ? s.slice(0, n) + `\n… (cut off: ${s.length - n} more characters)` : s);
const str = { type: "string" };
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required });
const REPO_ARG = { type: "string", description: "owner/name. Leave out to use the chat's repository." };
const PROJECT_ARG = { type: "string", description: "Project ref. Leave out to use the chat's Supabase project." };

function b64(s: string) {
  let bin = "";
  for (const b of te.encode(s)) bin += String.fromCharCode(b);
  return btoa(bin);
}
const encPath = (p: string) => p.split("/").map(encodeURIComponent).join("/");
const cleanPath = (p: unknown) => {
  const s = String(p ?? "").trim().replace(/^\.?\/+/, "");
  if (!s || s.includes("..") || s.endsWith("/")) throw new ToolError(`Bad file path: "${p}"`);
  return s;
};

function ghTok(ctx: Ctx) {
  const c = ctx.conns.github;
  if (!c) throw new ToolError("GitHub is not connected. Ask the user to connect it in Settings > Connections.");
  return c.token;
}
function sbTok(ctx: Ctx) {
  const c = ctx.conns.supabase;
  if (!c) throw new ToolError("Supabase is not connected. Ask the user to connect it in Settings > Connections.");
  return c.token;
}
function repoOf(ctx: Ctx, a: Args): string {
  const r = String(a.repo || ctx.context.repo || "").trim();
  if (!r) throw new ToolError("Which repository? Pass repo as owner/name (or the user can pick one for this chat).");
  if (!/^[\w.-]+\/[\w.-]+$/.test(r)) throw new ToolError(`Bad repository name "${r}". Use owner/name.`);
  return r;
}
function projectOf(ctx: Ctx, a: Args): string {
  const p = String(a.project || ctx.context.project?.ref || "").trim();
  if (!p) throw new ToolError("Which Supabase project? Pass project (its ref), or call supabase_list_projects.");
  if (!/^[a-z0-9-]{6,40}$/.test(p)) throw new ToolError(`Bad project ref "${p}".`);
  return p;
}

const repoCache = new Map<string, { default_branch: string; html_url: string; private: boolean }>();
async function repoInfo(ctx: Ctx, repo: string) {
  const k = ctx.uid + repo.toLowerCase();
  if (!repoCache.has(k)) repoCache.set(k, await gh(ghTok(ctx), "GET", `/repos/${repo}`));
  return repoCache.get(k)!;
}
function mainAllowed(ctx: Ctx, repo: string) {
  const list = ctx.conns.github?.settings?.main_ok;
  return Array.isArray(list) && list.includes(repo.toLowerCase());
}
async function refSha(ctx: Ctx, repo: string, branch: string): Promise<string | null> {
  const r = await gh(ghTok(ctx), "GET", `/repos/${repo}/git/ref/heads/${encPath(branch)}`, undefined, { allow404: true });
  return r?.object?.sha ?? null;
}
async function readAt(ctx: Ctx, repo: string, path: string, ref: string): Promise<string | null> {
  return await gh(ghTok(ctx), "GET", `/repos/${repo}/contents/${encPath(path)}?ref=${encodeURIComponent(ref)}`, undefined, {
    accept: "application/vnd.github.raw+json", text: true, allow404: true,
  });
}

/* ---------------- planning a commit (used by preview and run) ---------------- */
type FilePlan = { path: string; status: "added" | "modified" | "deleted"; before: string | null; after: string | null };
type CommitPlan = {
  repo: string; branch: string; from: string; branchExists: boolean; baseSha: string | null;
  empty: boolean; isDefault: boolean; message: string; files: FilePlan[];
};

async function planCommit(ctx: Ctx, a: Args): Promise<CommitPlan> {
  const repo = repoOf(ctx, a);
  const info = await repoInfo(ctx, repo);
  const branch = String(a.branch || ctx.context.branch || info.default_branch).trim();
  const message = String(a.message || "").trim();
  if (!message) throw new ToolError("Give a short commit message.");
  if (!Array.isArray(a.changes) || !a.changes.length) throw new ToolError("changes is empty.");
  if (a.changes.length > 50) throw new ToolError("Too many files in one commit (max 50).");

  let baseSha = await refSha(ctx, repo, branch);
  const branchExists = Boolean(baseSha);
  let from = branch;
  let empty = false;
  if (!branchExists) {
    from = String(a.from || info.default_branch);
    baseSha = await refSha(ctx, repo, from);
    if (!baseSha) {
      if (from === info.default_branch) empty = true;
      else throw new ToolError(`Branch "${from}" does not exist in ${repo}.`);
    }
  }
  const isDefault = branch === info.default_branch;
  if (isDefault && !empty && !mainAllowed(ctx, repo)) {
    throw new ToolError(
      `Changes straight to ${repo}'s main branch (${branch}) are switched off. Put them on a new branch ` +
        `(for example "sage/short-topic") and then open a pull request. The user can allow main-branch changes ` +
        `for this repository in the repository picker.`,
    );
  }

  const files: FilePlan[] = [];
  const seen = new Set<string>();
  for (const c of a.changes) {
    const path = cleanPath(c?.path);
    if (seen.has(path)) throw new ToolError(`${path} is listed twice. Combine its changes.`);
    seen.add(path);
    const before = baseSha ? await readAt(ctx, repo, path, baseSha) : null;
    let after: string | null;
    if (c.delete) {
      if (before === null) throw new ToolError(`Can't delete ${path}: it does not exist.`);
      after = null;
    } else if (typeof c.content === "string") {
      after = c.content;
    } else if (Array.isArray(c.edits) && c.edits.length) {
      if (before === null) throw new ToolError(`Can't edit ${path}: it does not exist. Use content to create it.`);
      after = before;
      for (const e of c.edits) {
        const oldText = String(e?.old_text ?? "");
        const newText = String(e?.new_text ?? "");
        if (!oldText) throw new ToolError(`An edit for ${path} has an empty old_text.`);
        const n = after.split(oldText).length - 1;
        if (n === 0) throw new ToolError(`In ${path}, this old_text was not found (copy it exactly from the file): ${JSON.stringify(oldText.slice(0, 120))}`);
        if (n > 1) throw new ToolError(`In ${path}, this old_text matches ${n} places; add more surrounding lines so it matches once: ${JSON.stringify(oldText.slice(0, 120))}`);
        after = after.replace(oldText, () => newText);
      }
    } else {
      throw new ToolError(`For ${path}, give content (whole file), edits, or delete: true.`);
    }
    if (after !== null && after === before) continue;
    files.push({ path, status: before === null ? "added" : after === null ? "deleted" : "modified", before, after });
  }
  if (!files.length) throw new ToolError("Nothing would change: the files already have this content.");
  return { repo, branch, from, branchExists, baseSha, empty, isDefault, message, files };
}

/* ---------------- tools ---------------- */
const TOOLS: Tool[] = [
  /* ===== GitHub: looking ===== */
  {
    name: "github_list_repos", service: "github", write: false, label: "Listed your repositories",
    description: "List the GitHub repositories the user has connected (most recently updated first).",
    parameters: obj({ query: { type: "string", description: "Optional text to filter names." } }),
    async run(ctx, a) {
      const list = await gh(ghTok(ctx), "GET", "/user/repos?per_page=100&sort=updated");
      const q = String(a.query || "").toLowerCase();
      const rows = list.filter((r: { full_name: string }) => !q || r.full_name.toLowerCase().includes(q))
        .map((r: { full_name: string; private: boolean; default_branch: string; description: string | null }) =>
          `${r.full_name} (${r.private ? "private" : "public"}, main branch: ${r.default_branch})${r.description ? " - " + r.description : ""}`);
      return { output: rows.length ? rows.join("\n") : "No repositories found. The user may need to give the app access to more repositories." };
    },
  },
  {
    name: "github_list_files", service: "github", write: false, label: "Listed files in {repo}",
    description: "List all file paths in a repository (the whole tree), optionally only under a folder.",
    parameters: obj({ repo: REPO_ARG, ref: { type: "string", description: "Branch, tag or commit. Default: chat branch or main branch." }, path: { type: "string", description: "Only list files under this folder." } }),
    async run(ctx, a) {
      const repo = repoOf(ctx, a);
      const ref = a.ref || ctx.context.branch || (await repoInfo(ctx, repo)).default_branch;
      const t = await gh(ghTok(ctx), "GET", `/repos/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`, undefined, { allow404: true });
      if (!t) return { output: `Nothing found at ${ref} (the repository may be empty or the branch may not exist).` };
      const prefix = a.path ? String(a.path).replace(/^\.?\/+|\/+$/g, "") + "/" : "";
      const files = t.tree.filter((e: { type: string; path: string }) => e.type === "blob" && (!prefix || e.path.startsWith(prefix)));
      const lines = files.slice(0, 1500).map((e: { path: string; size: number }) => `${e.path}  (${e.size} bytes)`);
      let out = `${files.length} files in ${repo} at ${ref}${prefix ? " under " + prefix : ""}:\n` + lines.join("\n");
      if (files.length > 1500 || t.truncated) out += "\n… (list cut off; pass path to narrow it down)";
      return { output: trunc(out) };
    },
  },
  {
    name: "github_read_file", service: "github", write: false, label: "Read {path}",
    description: "Read a text file from a repository. For long files, read a range of lines.",
    parameters: obj({
      repo: REPO_ARG, path: str, ref: { type: "string", description: "Branch, tag or commit. Default: chat branch or main branch." },
      start_line: { type: "integer" }, end_line: { type: "integer" },
    }, ["path"]),
    async run(ctx, a) {
      const repo = repoOf(ctx, a);
      const path = cleanPath(a.path);
      const ref = a.ref || ctx.context.branch || (await repoInfo(ctx, repo)).default_branch;
      const text = await readAt(ctx, repo, path, ref);
      if (text === null) return { output: `${path} was not found in ${repo} at ${ref}.` };
      const lines = text.split("\n");
      const s = Math.max(1, Number(a.start_line) || 1);
      const e = Math.min(lines.length, Number(a.end_line) || lines.length);
      const part = lines.slice(s - 1, e).join("\n");
      const head = `${path} (${repo} at ${ref}, ${lines.length} lines${s > 1 || e < lines.length ? `, showing ${s}-${e}` : ""}):\n`;
      const body = part.length > 40_000 ? part.slice(0, 40_000) + `\n… (cut off; read more with start_line/end_line)` : part;
      return { output: head + body, link: `https://github.com/${repo}/blob/${encodeURIComponent(ref)}/${encPath(path)}` };
    },
  },
  {
    name: "github_search_code", service: "github", write: false, label: "Searched {repo} for “{query}”",
    description: "Search the code in a repository (main branch only, as GitHub's code search works).",
    parameters: obj({ repo: REPO_ARG, query: str }, ["query"]),
    async run(ctx, a) {
      const repo = repoOf(ctx, a);
      const q = `${String(a.query)} repo:${repo}`;
      const r = await gh(ghTok(ctx), "GET", `/search/code?per_page=30&q=${encodeURIComponent(q)}`, undefined, { accept: "application/vnd.github.text-match+json" });
      if (!r.items?.length) return { output: "No matches." };
      const out = r.items.map((it: { path: string; text_matches?: { fragment: string }[] }) =>
        `${it.path}\n` + (it.text_matches ?? []).slice(0, 2).map((m) => "    " + m.fragment.replace(/\n/g, "\n    ")).join("\n"));
      return { output: trunc(`${r.total_count} matches:\n` + out.join("\n")) };
    },
  },
  {
    name: "github_list_branches", service: "github", write: false, label: "Listed branches in {repo}",
    description: "List the branches of a repository.",
    parameters: obj({ repo: REPO_ARG }),
    async run(ctx, a) {
      const repo = repoOf(ctx, a);
      const info = await repoInfo(ctx, repo);
      const b = await gh(ghTok(ctx), "GET", `/repos/${repo}/branches?per_page=100`);
      return { output: b.map((x: { name: string }) => x.name + (x.name === info.default_branch ? "  (main branch)" : "")).join("\n") };
    },
  },
  {
    name: "github_list_commits", service: "github", write: false, label: "Looked at recent commits in {repo}",
    description: "List recent commits on a branch, optionally only those touching a path.",
    parameters: obj({ repo: REPO_ARG, ref: str, path: str }),
    async run(ctx, a) {
      const repo = repoOf(ctx, a);
      const p = new URLSearchParams({ per_page: "20" });
      if (a.ref || ctx.context.branch) p.set("sha", a.ref || ctx.context.branch!);
      if (a.path) p.set("path", String(a.path));
      const c = await gh(ghTok(ctx), "GET", `/repos/${repo}/commits?${p}`);
      return {
        output: c.map((x: { sha: string; commit: { message: string; author: { name: string; date: string } } }) =>
          `${x.sha.slice(0, 7)} ${x.commit.author.date.slice(0, 10)} ${x.commit.author.name}: ${x.commit.message.split("\n")[0]}`).join("\n") || "No commits.",
      };
    },
  },
  {
    name: "github_list_issues", service: "github", write: false, label: "Listed issues and pull requests in {repo}",
    description: "List issues and/or pull requests of a repository.",
    parameters: obj({ repo: REPO_ARG, state: { type: "string", enum: ["open", "closed", "all"] }, kind: { type: "string", enum: ["issues", "pulls", "all"] } }),
    async run(ctx, a) {
      const repo = repoOf(ctx, a);
      const list = await gh(ghTok(ctx), "GET", `/repos/${repo}/issues?per_page=50&state=${a.state || "open"}`);
      const kind = a.kind || "all";
      const rows = list.filter((i: { pull_request?: unknown }) => kind === "all" || (kind === "pulls") === Boolean(i.pull_request))
        .map((i: { number: number; title: string; state: string; pull_request?: unknown; user: { login: string } }) =>
          `#${i.number} [${i.pull_request ? "PR" : "issue"}, ${i.state}] ${i.title} (by ${i.user.login})`);
      return { output: rows.join("\n") || "None." };
    },
  },
  {
    name: "github_read_issue", service: "github", write: false, label: "Read #{number} in {repo}",
    description: "Read an issue or pull request with its comments. For pull requests, also the changed files.",
    parameters: obj({ repo: REPO_ARG, number: { type: "integer" } }, ["number"]),
    async run(ctx, a) {
      const repo = repoOf(ctx, a);
      const t = ghTok(ctx);
      const i = await gh(t, "GET", `/repos/${repo}/issues/${Number(a.number)}`);
      const comments = await gh(t, "GET", `/repos/${repo}/issues/${Number(a.number)}/comments?per_page=30`);
      let out = `#${i.number} ${i.title} [${i.state}] by ${i.user.login}\n\n${i.body ?? ""}\n`;
      if (i.pull_request) {
        const pr = await gh(t, "GET", `/repos/${repo}/pulls/${i.number}`);
        out += `\nPull request: ${pr.head.ref} -> ${pr.base.ref}, merged: ${pr.merged}, mergeable: ${pr.mergeable}\n`;
        const files = await gh(t, "GET", `/repos/${repo}/pulls/${i.number}/files?per_page=50`);
        out += `\nChanged files:\n` + files.map((f: { filename: string; status: string; patch?: string }) =>
          `--- ${f.filename} (${f.status})\n${(f.patch ?? "").slice(0, 3000)}`).join("\n");
      }
      if (comments.length) out += `\nComments:\n` + comments.map((c: { user: { login: string }; body: string }) => `- ${c.user.login}: ${c.body}`).join("\n");
      return { output: trunc(out), link: i.html_url };
    },
  },
  {
    name: "github_list_workflow_runs", service: "github", write: false, label: "Checked GitHub Actions in {repo}",
    description: "List recent GitHub Actions runs (tests, builds, deploys) and whether they passed.",
    parameters: obj({ repo: REPO_ARG, branch: str }),
    async run(ctx, a) {
      const repo = repoOf(ctx, a);
      const p = new URLSearchParams({ per_page: "10" });
      if (a.branch) p.set("branch", String(a.branch));
      const r = await gh(ghTok(ctx), "GET", `/repos/${repo}/actions/runs?${p}`);
      const rows = (r.workflow_runs ?? []).map((w: { id: number; name: string; head_branch: string; status: string; conclusion: string | null; created_at: string }) =>
        `run ${w.id}: ${w.name} on ${w.head_branch} - ${w.status}${w.conclusion ? "/" + w.conclusion : ""} (${w.created_at.slice(0, 16).replace("T", " ")})`);
      return { output: rows.join("\n") || "No workflow runs." };
    },
  },
  {
    name: "github_read_workflow_run", service: "github", write: false, label: "Read GitHub Actions run {run_id}",
    description: "Show the jobs and steps of a GitHub Actions run, with the end of the log for failed jobs.",
    parameters: obj({ repo: REPO_ARG, run_id: { type: "integer" } }, ["run_id"]),
    async run(ctx, a) {
      const repo = repoOf(ctx, a);
      const t = ghTok(ctx);
      const run = await gh(t, "GET", `/repos/${repo}/actions/runs/${Number(a.run_id)}`);
      const jobs = await gh(t, "GET", `/repos/${repo}/actions/runs/${Number(a.run_id)}/jobs`);
      let out = `${run.name}: ${run.status}/${run.conclusion ?? "-"} on ${run.head_branch}\n`;
      let logs = 0;
      for (const j of jobs.jobs ?? []) {
        out += `\nJob "${j.name}": ${j.status}/${j.conclusion ?? "-"}\n`;
        for (const s of j.steps ?? []) out += `  - ${s.name}: ${s.conclusion ?? s.status}\n`;
        if (j.conclusion === "failure" && logs < 2) {
          logs++;
          try {
            const log: string = await gh(t, "GET", `/repos/${repo}/actions/jobs/${j.id}/logs`, undefined, { text: true, accept: "application/vnd.github+json" });
            out += `  Last lines of the log:\n` + log.split("\n").slice(-120).join("\n") + "\n";
          } catch (e) {
            out += `  (log not available: ${(e as Error).message})\n`;
          }
        }
      }
      return { output: trunc(out), link: run.html_url };
    },
  },

  /* ===== GitHub: changes (need approval) ===== */
  {
    name: "github_write_files", service: "github", write: true, label: "Commit to {branch}: {message}",
    description:
      "Save changes to one or more files as ONE commit on a branch. The branch is created (from `from`, default the main branch) " +
      "if it doesn't exist. For each file give either `content` (the whole new file), `edits` (exact replacements: old_text must be " +
      "copied exactly from the current file and match once), or `delete: true`. Prefer edits for small changes to existing files. " +
      "Read files before editing them. Commits to the main branch are refused unless the user allowed it; use a new branch and a pull request.",
    parameters: obj({
      repo: REPO_ARG,
      branch: { type: "string", description: "Branch to commit to. Use a new branch like sage/short-topic for changes." },
      from: { type: "string", description: "If the branch is new, create it from this branch. Default: main branch." },
      message: { type: "string", description: "Short commit message." },
      changes: {
        type: "array",
        items: obj({
          path: str,
          content: { type: "string", description: "Whole new file content." },
          edits: { type: "array", items: obj({ old_text: str, new_text: str }, ["old_text", "new_text"]) },
          delete: { type: "boolean" },
        }, ["path"]),
      },
    }, ["branch", "message", "changes"]),
    async preview(ctx, a) {
      const p = await planCommit(ctx, a);
      return {
        kind: "files",
        title: `Commit ${p.files.length} file${p.files.length === 1 ? "" : "s"} to ${p.branch} in ${p.repo}`,
        note: (p.branchExists ? "" : `New branch "${p.branch}" from ${p.empty ? "an empty repository" : p.from}. `) + `Message: ${p.message}`,
        files: p.files.map((f) => {
          const big = (f.before?.length ?? 0) + (f.after?.length ?? 0) > 400_000;
          return { path: f.path, status: f.status, before: big ? null : f.before, after: big ? null : f.after, tooBig: big };
        }),
      };
    },
    async run(ctx, a) {
      const p = await planCommit(ctx, a);
      const t = ghTok(ctx);
      if (p.empty) {
        let last = "";
        for (const f of p.files) {
          if (f.after === null) continue;
          const r = await gh(t, "PUT", `/repos/${p.repo}/contents/${encPath(f.path)}`, { message: p.message, content: b64(f.after) });
          last = r.commit?.html_url ?? last;
        }
        return { output: `Created the first commit in ${p.repo} with ${p.files.length} file(s). ${last}`, link: last };
      }
      const base = await gh(t, "GET", `/repos/${p.repo}/git/commits/${p.baseSha}`);
      const tree = await gh(t, "POST", `/repos/${p.repo}/git/trees`, {
        base_tree: base.tree.sha,
        tree: p.files.map((f) => f.after === null
          ? { path: f.path, mode: "100644", type: "blob", sha: null }
          : { path: f.path, mode: "100644", type: "blob", content: f.after }),
      });
      const commit = await gh(t, "POST", `/repos/${p.repo}/git/commits`, { message: p.message, tree: tree.sha, parents: [p.baseSha] });
      if (p.branchExists) await gh(t, "PATCH", `/repos/${p.repo}/git/refs/heads/${encPath(p.branch)}`, { sha: commit.sha, force: false });
      else await gh(t, "POST", `/repos/${p.repo}/git/refs`, { ref: `refs/heads/${p.branch}`, sha: commit.sha });
      const summary = p.files.map((f) => `${f.status} ${f.path}`).join(", ");
      return {
        output: `Committed ${commit.sha.slice(0, 7)} to ${p.branch}${p.branchExists ? "" : " (new branch)"} in ${p.repo}: ${summary}. ${commit.html_url}`,
        link: commit.html_url,
      };
    },
  },
  {
    name: "github_create_branch", service: "github", write: true, label: "Create branch {branch}",
    description: "Create a new branch (github_write_files can also create one for you).",
    parameters: obj({ repo: REPO_ARG, branch: str, from: { type: "string", description: "Default: main branch." } }, ["branch"]),
    async preview(ctx, a) {
      const repo = repoOf(ctx, a);
      const from = a.from || (await repoInfo(ctx, repo)).default_branch;
      return { kind: "info", title: `Create branch "${a.branch}" in ${repo}`, lines: [`Starts from: ${from}`] };
    },
    async run(ctx, a) {
      const repo = repoOf(ctx, a);
      const from = a.from || (await repoInfo(ctx, repo)).default_branch;
      const sha = await refSha(ctx, repo, from);
      if (!sha) throw new ToolError(`Branch "${from}" not found.`);
      await gh(ghTok(ctx), "POST", `/repos/${repo}/git/refs`, { ref: `refs/heads/${String(a.branch)}`, sha });
      const link = `https://github.com/${repo}/tree/${encPath(String(a.branch))}`;
      return { output: `Created branch ${a.branch} from ${from}. ${link}`, link };
    },
  },
  {
    name: "github_create_pull_request", service: "github", write: true, label: "Open pull request: {title}",
    description: "Open a pull request from a branch into the main branch (or another base).",
    parameters: obj({
      repo: REPO_ARG, head: { type: "string", description: "The branch with the changes. Default: chat branch." },
      base: { type: "string", description: "Default: main branch." }, title: str, body: str, draft: { type: "boolean" },
    }, ["title"]),
    async preview(ctx, a) {
      const repo = repoOf(ctx, a);
      const base = a.base || (await repoInfo(ctx, repo)).default_branch;
      const head = a.head || ctx.context.branch;
      if (!head) throw new ToolError("Which branch has the changes? Pass head.");
      return { kind: "info", title: `Open a pull request in ${repo}`, lines: [`${head} → ${base}`, `Title: ${a.title}`, ...(a.body ? ["", String(a.body)] : [])] };
    },
    async run(ctx, a) {
      const repo = repoOf(ctx, a);
      const base = a.base || (await repoInfo(ctx, repo)).default_branch;
      const head = a.head || ctx.context.branch;
      if (!head) throw new ToolError("Which branch has the changes? Pass head.");
      const pr = await gh(ghTok(ctx), "POST", `/repos/${repo}/pulls`, { title: a.title, head, base, body: a.body ?? "", draft: Boolean(a.draft) });
      return { output: `Opened pull request #${pr.number}: ${pr.html_url}`, link: pr.html_url };
    },
  },
  {
    name: "github_create_repo", service: "github", write: true, label: "Create repository {name}",
    description: "Create a new repository in the user's own GitHub account (private unless asked otherwise), with a first README commit.",
    parameters: obj({ name: str, description: str, private: { type: "boolean", description: "Default true." } }, ["name"]),
    async preview(_ctx, a) {
      return { kind: "info", title: `Create repository "${a.name}"`, lines: [`${a.private === false ? "Public" : "Private"}`, ...(a.description ? [String(a.description)] : [])] };
    },
    async run(ctx, a) {
      const name = String(a.name || "").trim();
      if (!/^[\w.-]{1,100}$/.test(name)) throw new ToolError("Repository names can use letters, numbers, - _ and . only.");
      const r = await gh(ghTok(ctx), "POST", "/user/repos", { name, description: a.description ?? "", private: a.private !== false, auto_init: true });
      return {
        output: `Created ${r.full_name}: ${r.html_url}. If the app can't open it, the user should give the app access to this repository on GitHub (Settings > Connections > Choose repositories).`,
        link: r.html_url,
      };
    },
  },

  /* ===== Supabase: looking ===== */
  {
    name: "supabase_list_projects", service: "supabase", write: false, label: "Listed your Supabase projects",
    description: "List the user's Supabase projects with their refs.",
    parameters: obj({}),
    async run(ctx) {
      const list = await sbapi(sbTok(ctx), "GET", "/v1/projects");
      return {
        output: list.map((p: { name: string; ref?: string; id?: string; region: string; status: string }) =>
          `${p.name}: ref ${p.ref ?? p.id} (${p.region}, ${p.status})`).join("\n") || "No projects.",
      };
    },
  },
  {
    name: "supabase_list_tables", service: "supabase", write: false, label: "Looked at the tables",
    description: "List tables with their columns and whether row level security is on.",
    parameters: obj({ project: PROJECT_ARG, schemas: { type: "array", items: str, description: "Default: [\"public\"]" } }),
    async run(ctx, a) {
      const ref = projectOf(ctx, a);
      const schemas: string[] = Array.isArray(a.schemas) && a.schemas.length ? a.schemas : ["public"];
      if (!schemas.every((s) => /^[a-z_][a-z0-9_]*$/.test(s))) throw new ToolError("Bad schema name.");
      const list = schemas.map((s) => `'${s}'`).join(",");
      const sql = `select c.table_schema as schema, c.table_name as table,
  string_agg(c.column_name || ' ' || c.data_type || case when c.is_nullable = 'NO' then ' not null' else '' end, ', ' order by c.ordinal_position) as columns,
  bool_or(pc.relrowsecurity) as rls
from information_schema.columns c
left join pg_catalog.pg_namespace n on n.nspname = c.table_schema
left join pg_catalog.pg_class pc on pc.relnamespace = n.oid and pc.relname = c.table_name
where c.table_schema in (${list})
group by 1, 2 order by 1, 2`;
      const rows = await sbapi(sbTok(ctx), "POST", `/v1/projects/${ref}/database/query/read-only`, { query: sql });
      if (!rows?.length) return { output: "No tables." };
      return { output: trunc(rows.map((r: { schema: string; table: string; columns: string; rls: boolean }) =>
        `${r.schema}.${r.table} [row level security ${r.rls ? "on" : "OFF"}]\n  ${r.columns}`).join("\n")) };
    },
  },
  {
    name: "supabase_query", service: "supabase", write: false, label: "Ran a read-only query",
    description: "Run a READ-ONLY SQL query (select …) to look at data. Write table names with their schema, like public.todos. " +
      "To change the database use supabase_apply_migration instead.",
    parameters: obj({ project: PROJECT_ARG, sql: str }, ["sql"]),
    async run(ctx, a) {
      const ref = projectOf(ctx, a);
      const sql = String(a.sql || "").trim();
      const first = sql.replace(/^(\s*(--[^\n]*\n|\/\*[\s\S]*?\*\/))*/g, "").trim().split(/\s+/)[0]?.toLowerCase();
      if (!["select", "with", "explain", "show", "table", "values"].includes(first)) {
        throw new ToolError("supabase_query is read-only. Use supabase_apply_migration to change the database.");
      }
      const rows = await sbapi(sbTok(ctx), "POST", `/v1/projects/${ref}/database/query/read-only`, { query: sql });
      const arr = Array.isArray(rows) ? rows : [rows];
      return { output: trunc(`${arr.length} row(s):\n` + JSON.stringify(arr.slice(0, 200), null, 1)) };
    },
  },
  {
    name: "supabase_list_migrations", service: "supabase", write: false, label: "Listed database migrations",
    description: "List the migrations already applied to the database.",
    parameters: obj({ project: PROJECT_ARG }),
    async run(ctx, a) {
      const ref = projectOf(ctx, a);
      const r = await sbapi(sbTok(ctx), "GET", `/v1/projects/${ref}/database/migrations`);
      return { output: (r ?? []).map((m: { version: string; name?: string }) => `${m.version} ${m.name ?? ""}`).join("\n") || "No migrations." };
    },
  },
  {
    name: "supabase_list_functions", service: "supabase", write: false, label: "Listed edge functions",
    description: "List the project's edge functions.",
    parameters: obj({ project: PROJECT_ARG }),
    async run(ctx, a) {
      const ref = projectOf(ctx, a);
      const r = await sbapi(sbTok(ctx), "GET", `/v1/projects/${ref}/functions`);
      return { output: (r ?? []).map((f: { slug: string; status: string; version: number; verify_jwt: boolean }) =>
        `${f.slug} (v${f.version}, ${f.status}, verify_jwt: ${f.verify_jwt})`).join("\n") || "No functions." };
    },
  },
  {
    name: "supabase_get_logs", service: "supabase", write: false, label: "Read {service} logs",
    description: "Read recent logs (last hour by default) for one part of the project.",
    parameters: obj({
      project: PROJECT_ARG,
      service: { type: "string", enum: ["api", "postgres", "edge-function", "auth", "storage", "realtime"] },
      minutes: { type: "integer", description: "How far back, default 60, max 1440." },
    }, ["service"]),
    async run(ctx, a) {
      const ref = projectOf(ctx, a);
      const table: Record<string, string> = {
        api: "edge_logs", postgres: "postgres_logs", "edge-function": "function_logs",
        auth: "auth_logs", storage: "storage_logs", realtime: "realtime_logs",
      };
      const tbl = table[String(a.service)];
      if (!tbl) throw new ToolError("Unknown log service.");
      const mins = Math.min(1440, Math.max(1, Number(a.minutes) || 60));
      const end = new Date();
      const start = new Date(end.getTime() - mins * 60_000);
      const p = new URLSearchParams({
        sql: `select timestamp, event_message from ${tbl} order by timestamp desc limit 60`,
        iso_timestamp_start: start.toISOString(), iso_timestamp_end: end.toISOString(),
      });
      const r = await sbapi(sbTok(ctx), "GET", `/v1/projects/${ref}/analytics/endpoints/logs?${p}`);
      if (r?.error) throw new ToolError("Logs error: " + JSON.stringify(r.error).slice(0, 300));
      const rows = (r?.result ?? []).map((x: { timestamp: number; event_message: string }) =>
        `${new Date(Number(x.timestamp) / 1000).toISOString().slice(11, 19)} ${String(x.event_message).slice(0, 500)}`);
      return { output: trunc(rows.join("\n") || "No log lines in that time.") };
    },
  },
  {
    name: "supabase_project_info", service: "supabase", write: false, label: "Got project details",
    description: "Get a project's API URL and its public (anon / publishable) keys, for wiring up a web app.",
    parameters: obj({ project: PROJECT_ARG }),
    async run(ctx, a) {
      const ref = projectOf(ctx, a);
      const t = sbTok(ctx);
      const p = await sbapi(t, "GET", `/v1/projects/${ref}`);
      const keys = await sbapi(t, "GET", `/v1/projects/${ref}/api-keys`).catch(() => []);
      const pub = (keys ?? []).filter((k: { type?: string; name?: string; api_key?: string }) =>
        k.type === "publishable" || k.name === "anon");
      return {
        output: `${p.name} (${p.region}, ${p.status})\nAPI URL: https://${ref}.supabase.co\n` +
          pub.map((k: { name: string; type?: string; api_key?: string }) => `${k.type ?? k.name} key: ${k.api_key}`).join("\n"),
      };
    },
  },

  /* ===== Supabase: changes (need approval) ===== */
  {
    name: "supabase_apply_migration", service: "supabase", write: true, label: "Change the database: {name}",
    description: "Change the database (create/alter tables, policies, functions, or insert data) by applying a named migration. " +
      "Always enable row level security on new tables and add policies.",
    parameters: obj({ project: PROJECT_ARG, name: { type: "string", description: "snake_case name, e.g. create_todos" }, sql: str }, ["name", "sql"]),
    async preview(ctx, a) {
      const ref = projectOf(ctx, a);
      return { kind: "sql", title: `Change the database of ${ctx.context.project?.ref === ref && ctx.context.project?.name ? ctx.context.project.name : ref}`, note: `Migration: ${a.name}`, sql: String(a.sql) };
    },
    async run(ctx, a) {
      const ref = projectOf(ctx, a);
      const name = String(a.name || "change").toLowerCase().replace(/[^a-z0-9_]+/g, "_").slice(0, 80);
      const sql = String(a.sql || "");
      const r = await sbapi(sbTok(ctx), "POST", `/v1/projects/${ref}/database/migrations`, { query: sql, name }, { allowStatus: [403, 404] });
      if (r && r.__status) {
        await sbapi(sbTok(ctx), "POST", `/v1/projects/${ref}/database/query`, { query: sql });
        return { output: `Applied "${name}" directly (this account can't record migrations, so it isn't in the migration history).` };
      }
      return { output: `Applied migration "${name}".`, link: `https://supabase.com/dashboard/project/${ref}/database/migrations` };
    },
  },
  {
    name: "supabase_deploy_function", service: "supabase", write: true, label: "Deploy function {name}",
    description: "Create or update an edge function. Give all its files (TypeScript for Deno). The entrypoint defaults to index.ts.",
    parameters: obj({
      project: PROJECT_ARG, name: { type: "string", description: "Function name (slug), e.g. hello-world" },
      files: { type: "array", items: obj({ path: str, content: str }, ["path", "content"]) },
      entrypoint: { type: "string", description: "Default index.ts" },
      verify_jwt: { type: "boolean", description: "Require a signed-in user's token. Default true." },
    }, ["name", "files"]),
    async preview(ctx, a) {
      projectOf(ctx, a);
      const files = (Array.isArray(a.files) ? a.files : []).map((f: { path: string; content: string }) =>
        ({ path: cleanPath(f.path), status: "added", before: null, after: String(f.content ?? "") }));
      return { kind: "files", title: `Deploy edge function "${a.name}"`, note: `verify_jwt: ${a.verify_jwt !== false}`, files };
    },
    async run(ctx, a) {
      const ref = projectOf(ctx, a);
      const name = String(a.name || "");
      if (!/^[A-Za-z][\w-]{0,62}$/.test(name)) throw new ToolError("Function names use letters, numbers, - and _.");
      if (!Array.isArray(a.files) || !a.files.length) throw new ToolError("No files given.");
      const form = new FormData();
      form.append("metadata", JSON.stringify({ name, entrypoint_path: a.entrypoint || "index.ts", verify_jwt: a.verify_jwt !== false }));
      for (const f of a.files) form.append("file", new Blob([String(f.content ?? "")], { type: "application/typescript" }), cleanPath(f.path));
      const r = await sbapi(sbTok(ctx), "POST", `/v1/projects/${ref}/functions/deploy?slug=${encodeURIComponent(name)}`, undefined, { form });
      return { output: `Deployed ${name} (version ${r?.version ?? "?"}). URL: https://${ref}.supabase.co/functions/v1/${name}`, link: `https://supabase.com/dashboard/project/${ref}/functions` };
    },
  },
  {
    name: "supabase_set_secrets", service: "supabase", write: true, label: "Set function secrets",
    description: "Set secrets (environment variables) for the project's edge functions. Names can't start with SUPABASE_.",
    parameters: obj({ project: PROJECT_ARG, secrets: { type: "array", items: obj({ name: str, value: str }, ["name", "value"]) } }, ["secrets"]),
    async preview(ctx, a) {
      projectOf(ctx, a);
      const list = Array.isArray(a.secrets) ? a.secrets : [];
      return { kind: "info", title: "Set edge function secrets", lines: list.map((s: { name: string; value: string }) => `${s.name} = ${"•".repeat(Math.min(12, String(s.value ?? "").length))}`) };
    },
    async run(ctx, a) {
      const ref = projectOf(ctx, a);
      const list = (Array.isArray(a.secrets) ? a.secrets : []).map((s: { name: string; value: string }) => ({ name: String(s.name), value: String(s.value ?? "") }));
      if (!list.length) throw new ToolError("No secrets given.");
      for (const s of list) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(s.name) || /^SUPABASE_/i.test(s.name)) throw new ToolError(`Bad secret name "${s.name}".`);
      }
      await sbapi(sbTok(ctx), "POST", `/v1/projects/${ref}/secrets`, list);
      return { output: `Saved ${list.length} secret(s): ${list.map((s: { name: string }) => s.name).join(", ")}.` };
    },
  },
];

export const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]));
export const TOOL_META = TOOLS.map((t) => ({ name: t.name, service: t.service, write: t.write, label: t.label }));

export function toolDefinitions(services: Set<Provider>) {
  return TOOLS.filter((t) => services.has(t.service)).map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
}

// "Read {path}" + {path: "a.js"} -> "Read a.js"
export function fillLabel(label: string, a: Args, ctx?: Ctx) {
  return label.replace(/\{(\w+)\}/g, (_, k) => {
    let v = a?.[k];
    if (v === undefined && k === "repo") v = ctx?.context.repo;
    if (v === undefined && k === "branch") v = ctx?.context.branch ?? "main branch";
    return String(v ?? "").slice(0, 80);
  }).replace(/\s+/g, " ").trim();
}
