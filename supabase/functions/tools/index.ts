// Runs the AI's GitHub / Supabase tools for the signed-in user.
//   { action: "preview", name, args, context }            what a change would do
//   { action: "run", name, args, context, chatId, approved }
//   { action: "deny", name, args, context, chatId }        log a denied change
//   { action: "repos" | "branches" | "projects", repo? }   lists for the pickers
import { admin, HttpError, requireUser } from "../_shared/auth.ts";
import { getConnection } from "../_shared/connections.ts";
import { gh, type Provider, sbapi, ToolError } from "../_shared/providers.ts";
import { type ChatContext, type Ctx, fillLabel, TOOL_MAP } from "../_shared/tools.ts";
import { corsHeaders, json } from "../_shared/http.ts";

function cleanContext(raw: unknown): ChatContext {
  // deno-lint-ignore no-explicit-any
  const c = (raw && typeof raw === "object" ? raw : {}) as any;
  const out: ChatContext = {};
  if (typeof c.repo === "string" && /^[\w.-]+\/[\w.-]+$/.test(c.repo)) out.repo = c.repo;
  if (typeof c.branch === "string" && c.branch.length < 200) out.branch = c.branch;
  if (c.project && typeof c.project.ref === "string") out.project = { ref: c.project.ref, name: String(c.project.name ?? "") };
  return out;
}

async function ctxFor(uid: string, context: ChatContext, needs: Provider[]): Promise<Ctx> {
  const ctx: Ctx = { uid, context, conns: {} };
  for (const p of needs) {
    const c = await getConnection(uid, p);
    if (c) ctx.conns[p] = c;
  }
  return ctx;
}

async function log(uid: string, chatId: unknown, row: { tool: string; title: string; kind: "read" | "write"; status: "ok" | "error" | "denied"; link?: string; detail?: string }) {
  let conversation_id: string | null = null;
  if (typeof chatId === "string" && /^[0-9a-f-]{36}$/i.test(chatId)) {
    const { data } = await admin.from("conversations").select("id").eq("id", chatId).eq("user_id", uid).maybeSingle();
    conversation_id = data?.id ?? null;
  }
  const { error } = await admin.from("tool_runs").insert({ user_id: uid, conversation_id, ...row, detail: row.detail?.slice(0, 1000) });
  if (error) console.error("log", error);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(req) });
  if (req.method !== "POST") return json(req, 405, { error: "Method not allowed" });
  try {
    const uid = await requireUser(req);
    const body = await req.json().catch(() => ({}));
    const context = cleanContext(body.context);

    // ----- lists for the pickers -----
    if (body.action === "repos" || body.action === "branches") {
      const ctx = await ctxFor(uid, context, ["github"]);
      if (!ctx.conns.github) throw new HttpError(400, "GitHub is not connected.");
      if (body.action === "repos") {
        const list = await gh(ctx.conns.github.token, "GET", "/user/repos?per_page=100&sort=updated");
        return json(req, 200, {
          repos: list.map((r: { full_name: string; default_branch: string; private: boolean; description: string | null }) =>
            ({ full_name: r.full_name, default_branch: r.default_branch, private: r.private, description: r.description ?? "" })),
          main_ok: ctx.conns.github.settings?.main_ok ?? [],
        });
      }
      if (!/^[\w.-]+\/[\w.-]+$/.test(String(body.repo))) throw new HttpError(400, "Bad repository name.");
      const b = await gh(ctx.conns.github.token, "GET", `/repos/${body.repo}/branches?per_page=100`);
      return json(req, 200, { branches: b.map((x: { name: string }) => x.name) });
    }
    if (body.action === "projects") {
      const ctx = await ctxFor(uid, context, ["supabase"]);
      if (!ctx.conns.supabase) throw new HttpError(400, "Supabase is not connected.");
      const list = await sbapi(ctx.conns.supabase.token, "GET", "/v1/projects");
      return json(req, 200, {
        projects: list.map((p: { ref?: string; id?: string; name: string; region: string; status: string }) =>
          ({ ref: p.ref ?? p.id, name: p.name, region: p.region, status: p.status })),
      });
    }

    // ----- tools -----
    const tool = TOOL_MAP.get(String(body.name));
    if (!tool) throw new HttpError(400, `Unknown tool "${body.name}".`);
    const args = body.args && typeof body.args === "object" ? body.args : {};
    const ctx = await ctxFor(uid, context, [tool.service]);
    const title = fillLabel(tool.label, args, ctx);

    if (body.action === "preview") {
      if (!tool.preview) return json(req, 200, { preview: { kind: "info", title, lines: [] } });
      try {
        return json(req, 200, { preview: await tool.preview(ctx, args) });
      } catch (e) {
        if (e instanceof ToolError) return json(req, 200, { problem: e.message });
        throw e;
      }
    }

    if (body.action === "deny") {
      await log(uid, body.chatId, { tool: tool.name, title, kind: tool.write ? "write" : "read", status: "denied" });
      return json(req, 200, { ok: true });
    }

    if (body.action === "run") {
      if (tool.write && body.approved !== true) throw new HttpError(403, "This change needs the user's approval first.");
      try {
        const r = await tool.run(ctx, args);
        await log(uid, body.chatId, { tool: tool.name, title, kind: tool.write ? "write" : "read", status: "ok", link: r.link });
        return json(req, 200, { ok: true, output: r.output, link: r.link ?? null, title });
      } catch (e) {
        const msg = e instanceof ToolError ? e.message : "The tool failed unexpectedly.";
        if (!(e instanceof ToolError)) console.error(tool.name, e);
        await log(uid, body.chatId, { tool: tool.name, title, kind: tool.write ? "write" : "read", status: "error", detail: msg });
        return json(req, 200, { ok: false, output: "Error: " + msg, title });
      }
    }
    throw new HttpError(400, "Unknown action.");
  } catch (e) {
    if (e instanceof HttpError) return json(req, e.status, { error: e.message });
    if (e instanceof ToolError) return json(req, 400, { error: e.message });
    console.error(e);
    return json(req, 500, { error: "Something went wrong. Try again." });
  }
});
