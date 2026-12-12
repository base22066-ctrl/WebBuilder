// Sage chat proxy: checks the signed-in user, adds the system prompt, and
// streams the reply from DeepSeek (or any OpenAI-compatible API) back to the
// web app. The API key lives only here, as a Supabase secret.
//
// Secrets / settings (set them in Supabase: Edge Functions > Secrets):
//   DEEPSEEK_API_KEY   required. (AI_API_KEY also works.)
//   AI_BASE_URL        default https://api.deepseek.com
//   AI_MODEL           model for "Fast" replies.     default deepseek-flash
//   AI_THINKING_MODEL  model for "Thinking" replies. default = AI_MODEL
//   AI_THINKING_PARAM  "on" (default) sends DeepSeek's thinking switch,
//                      "off" leaves it out (for other providers).
//   APP_NAME           default Sage
//   MAX_INPUT_CHARS    longest chat history accepted, default 200000
import { admin, HttpError, requireUser } from "../_shared/auth.ts";
import { corsHeaders, env, json } from "../_shared/http.ts";
import { toolDefinitions } from "../_shared/tools.ts";
import type { Provider } from "../_shared/providers.ts";
import { siteBuildMessages, sitePlanMessages } from "../_shared/siteprompts.ts";

type Msg = { role: "user" | "assistant"; content: string };
// deno-lint-ignore no-explicit-any
type AnyMsg = Record<string, any>;
type Body = {
  task?: "chat" | "title" | "agent" | "site_plan" | "site_build";
  context?: unknown;
  mode?: "fast" | "think";
  messages?: unknown;
  name?: unknown;
  instructions?: unknown;
};

const API_KEY = env("DEEPSEEK_API_KEY", env("AI_API_KEY"));
const BASE_URL = env("AI_BASE_URL", "https://api.deepseek.com").replace(/\/+$/, "");
const MODEL = env("AI_MODEL", "deepseek-flash");
const THINK_MODEL = env("AI_THINKING_MODEL", MODEL);
const THINK_PARAM = env("AI_THINKING_PARAM", "on").toLowerCase() !== "off";
const APP_NAME = env("APP_NAME", "Sage");
const MAX_INPUT = Number(env("MAX_INPUT_CHARS", "200000")) || 200000;

function cleanMessages(raw: unknown): Msg[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 500) return null;
  const out: Msg[] = [];
  let total = 0;
  for (const m of raw) {
    if (!m || typeof m !== "object") return null;
    const role = (m as Record<string, unknown>).role;
    const content = (m as Record<string, unknown>).content;
    if ((role !== "user" && role !== "assistant") || typeof content !== "string") return null;
    if (!content.trim()) continue;
    total += content.length;
    out.push({ role, content });
  }
  if (!out.length || out[out.length - 1].role !== "user") return null;
  // Too long: keep the newest messages that fit (always keep the last one).
  while (total > MAX_INPUT && out.length > 1) total -= out.shift()!.content.length;
  if (total > MAX_INPUT) return null;
  // Most APIs want the history to start with a user turn.
  while (out.length && out[0].role !== "user") out.shift();
  return out;
}

// Messages for agent mode: user / assistant (with tool calls) / tool results.
function cleanAgentMessages(raw: unknown): AnyMsg[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 800) return null;
  const out: AnyMsg[] = [];
  for (const m of raw) {
    if (!m || typeof m !== "object") return null;
    if (m.role === "user" && typeof m.content === "string") out.push({ role: "user", content: m.content });
    else if (m.role === "assistant") {
      const msg: AnyMsg = { role: "assistant", content: typeof m.content === "string" ? m.content : "" };
      if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
        msg.tool_calls = m.tool_calls.map((c: AnyMsg) => ({
          id: String(c.id), type: "function",
          function: { name: String(c.function?.name ?? ""), arguments: String(c.function?.arguments ?? "{}") },
        }));
        // DeepSeek's thinking mode wants its reasoning passed back on tool-call turns.
        msg.reasoning_content = typeof m.reasoning_content === "string" ? m.reasoning_content : "";
      }
      out.push(msg);
    } else if (m.role === "tool" && typeof m.tool_call_id === "string" && typeof m.content === "string") {
      out.push({ role: "tool", tool_call_id: m.tool_call_id, content: m.content });
    } else return null;
  }
  // Too long: drop whole older turns (up to the next user message).
  const size = () => JSON.stringify(out).length;
  while (size() > MAX_INPUT) {
    const next = out.findIndex((m, i) => i > 0 && m.role === "user");
    if (next <= 0) return null;
    out.splice(0, next);
  }
  while (out.length && out[0].role !== "user") out.shift();
  return out.length ? out : null;
}

function agentPrompt(context: AnyMsg, services: Set<Provider>): string {
  const lines: string[] = ["", "You can work on the user's own projects with tools:"];
  if (services.has("github")) lines.push("- GitHub: look at repositories, files, issues and GitHub Actions; commit changes on branches and open pull requests.");
  if (services.has("supabase")) lines.push("- Supabase: look at projects, tables, data (read-only queries) and logs; change the database with migrations, deploy edge functions, set secrets.");
  if (context?.repo) lines.push(`This chat's GitHub repository: ${context.repo}${context.branch ? ` (working branch: ${context.branch})` : ""}.`);
  if (context?.project?.ref) lines.push(`This chat's Supabase project: ${context.project.name || context.project.ref} (ref ${context.project.ref}).`);
  lines.push(
    "How to work:",
    "- Look before you change: list and read the files involved before editing. Never guess file contents.",
    "- Keep changes focused on what was asked. Group related file changes into one commit.",
    "- Put code changes on a new branch (for example sage/short-topic) and open a pull request, unless the user asks otherwise.",
    "- Every change (commit, pull request, database change, deploy, secrets) is shown to the user to approve first. If they deny it, ask what they would like instead.",
    "- You can't run code. To test, push to a branch and check the GitHub Actions results.",
    "- New database tables need row level security and policies.",
    "- Finish with a short summary of what you did, with links.",
  );
  if (!services.size) lines.splice(0, lines.length);
  return lines.join("\n");
}

function systemPrompt(name: string, instructions: string): string {
  const today = new Date().toISOString().slice(0, 10);
  let p =
    `You are ${APP_NAME}, a warm, thoughtful and capable AI assistant. Today's date is ${today}.\n` +
    `- Answer clearly and get to the point; use more depth when the question needs it.\n` +
    `- Use Markdown when it helps: short headings, lists, tables, and fenced code blocks with a language tag.\n` +
    `- Reply in the language the user writes in (for example Arabic or English).\n` +
    `- If you are not sure about something, say so instead of guessing.`;
  if (name) p += `\n\nThe user's name is ${name}.`;
  if (instructions) p += `\n\nThe user's preferences for how you respond:\n${instructions}`;
  return p;
}

async function callApi(payload: Record<string, unknown>, think: boolean, signal: AbortSignal) {
  const send = (withFlag: boolean) => {
    const body = { ...payload };
    if (withFlag) body.thinking = { type: think ? "enabled" : "disabled" };
    return fetch(`${BASE_URL}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${API_KEY}` },
      body: JSON.stringify(body),
      signal,
    });
  };
  let res = await send(THINK_PARAM);
  // If the provider does not know the thinking switch, try once without it.
  if (THINK_PARAM && res.status === 400) {
    const text = await res.text();
    if (/thinking/i.test(text)) {
      res = await send(false);
    } else {
      res = new Response(text, { status: 400 });
    }
  }
  return res;
}

async function upstreamError(req: Request, res: Response): Promise<Response> {
  const text = await res.text().catch(() => "");
  console.error("AI API error", res.status, text.slice(0, 500));
  const msg =
    res.status === 401 ? "The AI API key is missing or wrong. Check the DEEPSEEK_API_KEY secret." :
    res.status === 402 ? "The AI account is out of credit." :
    res.status === 429 ? "The AI service is busy. Wait a moment and try again." :
    `The AI service returned an error (${res.status}).`;
  return json(req, 502, { error: msg });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(req) });
  if (req.method !== "POST") return json(req, 405, { error: "Method not allowed" });
  if (!API_KEY) return json(req, 500, { error: "The DEEPSEEK_API_KEY secret is not set in Supabase." });

  // Only signed-in users with a profile may use the key.
  let uid: string;
  try {
    uid = await requireUser(req);
  } catch (e) {
    if (e instanceof HttpError) return json(req, e.status, { error: e.message });
    throw e;
  }

  let body: Body;
  try {
    body = await req.json();
  } catch {
    return json(req, 400, { error: "Bad request" });
  }
  const name0 = typeof body.name === "string" ? body.name.slice(0, 80) : "";
  const instr0 = typeof body.instructions === "string" ? body.instructions.slice(0, 4000) : "";

  // ----- Wizard: plan or build a website (streamed) -----
  if (body.task === "site_plan" || body.task === "site_build") {
    const build = body.task === "site_build";
    const msgs = build ? siteBuildMessages(body, APP_NAME) : sitePlanMessages(body, APP_NAME);
    const payload: Record<string, unknown> = { model: MODEL, stream: true, messages: msgs };
    if (build) payload.max_tokens = 8192;
    let res = await callApi(payload, false, req.signal);
    if (build && res.status === 400) {
      const text = await res.text();
      if (/max_tokens/i.test(text)) { delete payload.max_tokens; res = await callApi(payload, false, req.signal); }
      else res = new Response(text, { status: 400 });
    }
    if (!res.ok || !res.body) return upstreamError(req, res);
    return new Response(res.body, {
      headers: { ...corsHeaders(req), "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" },
    });
  }

  // ----- agent step: may call GitHub / Supabase tools -----
  if (body.task === "agent") {
    const msgs = cleanAgentMessages(body.messages);
    if (!msgs) return json(req, 400, { error: "The conversation is too long or malformed. Start a new chat." });
    const { data: rows } = await admin.from("connections").select("provider").eq("user_id", uid);
    const services = new Set<Provider>((rows ?? []).map((r: { provider: Provider }) => r.provider));
    const tools = toolDefinitions(services);
    const think = body.mode === "think";
    const ctxObj = body.context && typeof body.context === "object" ? body.context as AnyMsg : {};
    const res = await callApi({
      model: think ? THINK_MODEL : MODEL,
      stream: true,
      messages: [{ role: "system", content: systemPrompt(name0, instr0) + agentPrompt(ctxObj, services) }, ...msgs],
      ...(tools.length ? { tools, tool_choice: "auto" } : {}),
    }, think, req.signal);
    if (!res.ok || !res.body) return upstreamError(req, res);
    return new Response(res.body, {
      headers: { ...corsHeaders(req), "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" },
    });
  }

  const messages = cleanMessages(body.messages);
  if (!messages) return json(req, 400, { error: "The message could not be sent (empty or too long)." });

  const name = name0;
  const instructions = instr0;

  // ----- short title for a new chat -----
  if (body.task === "title") {
    const first = messages[0].content.slice(0, 2000);
    const res = await callApi({
      model: MODEL,
      stream: false,
      max_tokens: 30,
      messages: [
        {
          role: "system",
          content:
            "Write a short title (2 to 6 words) for a chat that starts with the user's message below. " +
            "Use the same language as the message. Reply with the title only: no quotes, no full stop.",
        },
        { role: "user", content: first },
      ],
    }, false, req.signal);
    if (!res.ok) return upstreamError(req, res);
    const data = await res.json().catch(() => null);
    const title = String(data?.choices?.[0]?.message?.content ?? "")
      .replace(/["'«»“”]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80);
    return json(req, 200, { title });
  }

  // ----- streamed reply -----
  const think = body.mode === "think";
  const res = await callApi({
    model: think ? THINK_MODEL : MODEL,
    stream: true,
    messages: [{ role: "system", content: systemPrompt(name, instructions) }, ...messages],
  }, think, req.signal);
  if (!res.ok || !res.body) return upstreamError(req, res);

  // Pass the provider's event stream straight through (OpenAI format).
  // If the user presses Stop, req.signal aborts the call to the provider too.
  return new Response(res.body, {
    headers: {
      ...corsHeaders(req),
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
    },
  });
});
