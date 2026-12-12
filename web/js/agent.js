// The AI's work loop when GitHub or Supabase is connected.
//
// Each round asks the AI for its next step (one short server call), then runs
// the tools it asked for through the "tools" server function. Looking around
// runs on its own; every change waits for the person's Approve. The whole turn
// is saved in the reply's meta after each step, so it survives a reload.
//
// turn = { agent: true, state, blocks: [...], trace: [...], mode, thought_secs }
//   state:  running | awaiting | done | stopped | error
//   blocks: what the person sees, in order:
//           { t: "text", text } | { t: "tool", id, name, label, write, status, output, link }
//           tool status: running | awaiting | done | error | denied
//   trace:  the API messages of this turn (assistant tool calls + tool results)

export const MAX_STEPS = 40;
const TRACE_LIMIT = 150_000;   // characters of tool output kept for the AI
const SHOWN_OUTPUT = 4_000;    // characters of tool output kept for the person

export function newTurn(mode) {
  return { agent: true, state: "running", blocks: [], trace: [], mode, thought_secs: 0 };
}

// Text of the turn, used as the saved message content (copy, search, history).
export function turnText(turn) {
  return turn.blocks.filter((b) => b.t === "text").map((b) => b.text.trim()).filter(Boolean).join("\n\n");
}

// Earlier turns are sent to the AI as their text plus a list of what was done.
export function historyContent(m) {
  const tools = (m.meta?.blocks || []).filter((b) => b.t === "tool");
  if (!tools.length) return m.content;
  const what = tools.map((b) => `- ${b.label} (${b.status === "done" ? "done" : b.status})${b.link ? ` ${b.link}` : ""}`).join("\n");
  return `${m.content || ""}\n\n[Steps taken in this reply]\n${what}`.trim();
}

export function fillLabel(label, args, context) {
  return String(label || "").replace(/\{(\w+)\}/g, (_, k) => {
    let v = args?.[k];
    if (v === undefined && k === "repo") v = context?.repo;
    if (v === undefined && k === "branch") v = context?.branch ?? "main branch";
    return String(v ?? "").slice(0, 80);
  }).replace(/\s+/g, " ").trim();
}

// Tool calls of the last assistant message that have no result yet.
function pendingCalls(trace) {
  let i = trace.length - 1;
  while (i >= 0 && trace[i].role === "tool") i--;
  const a = trace[i];
  if (!a || a.role !== "assistant" || !a.tool_calls?.length) return [];
  const answered = new Set(trace.slice(i + 1).map((m) => m.tool_call_id));
  return a.tool_calls.filter((c) => !answered.has(c.id));
}

// Keep what we send to the AI small: shorten older tool results first.
function shrinkTrace(trace) {
  const size = () => trace.reduce((n, m) => n + (m.content?.length || 0) + (m.reasoning_content?.length || 0), 0);
  for (let i = 0; i < trace.length - 4 && size() > TRACE_LIMIT; i++) {
    const m = trace[i];
    if (m.role === "tool" && m.content.length > 1500) m.content = m.content.slice(0, 1500) + "\n…(shortened to save space; read it again if needed)";
    if (m.role === "assistant" && m.reasoning_content?.length > 2000) m.reasoning_content = m.reasoning_content.slice(-2000);
  }
}

const aborted = () => Object.assign(new Error("Stopped"), { name: "AbortError" });

/**
 * Run (or carry on with) a turn.
 * opts: { ai, turn, history, context, chatId, name, instructions, signal, tools (name -> meta),
 *         live (object getting .text/.reasoning while the AI writes), autoApprove(), setAutoApprove(),
 *         askApproval(block, preview, signal) -> "yes" | "no" | "all", onChange(), save() }
 */
export async function runAgent(o) {
  const { turn } = o;
  turn.state = "running";
  let steps = 0;
  for (;;) {
    if (o.signal.aborted) throw aborted();
    const pending = pendingCalls(turn.trace);
    if (pending.length) { await runCalls(o, pending); continue; }
    const last = turn.trace[turn.trace.length - 1];
    if (last && last.role === "assistant") break; // the AI answered without asking for tools
    if (steps >= MAX_STEPS) {
      turn.blocks.push({ t: "text", text: `_I paused after ${MAX_STEPS} steps. Say “continue” if you'd like me to keep going._` });
      break;
    }
    steps++;
    shrinkTrace(turn.trace);
    o.live.text = ""; o.live.reasoning = ""; o.live.thinkStart = 0;
    o.onChange();
    const t0 = performance.now();
    const r = await o.ai.agentStep({
      messages: [...o.history, ...turn.trace],
      mode: turn.mode, name: o.name, instructions: o.instructions, context: o.context,
      signal: o.signal,
      onDelta: (d) => {
        if (d.reasoning) { if (!o.live.thinkStart) o.live.thinkStart = performance.now(); o.live.reasoning += d.reasoning; }
        if (d.content) o.live.text += d.content;
        o.onChange(true);
      },
    });
    if (o.live.thinkStart) turn.thought_secs += Math.max(1, Math.round((performance.now() - (o.live.thinkStart || t0)) / 1000));
    o.live.text = ""; o.live.reasoning = ""; o.live.thinkStart = 0;
    if (r.content.trim()) turn.blocks.push({ t: "text", text: r.content });
    const msg = { role: "assistant", content: r.content };
    if (r.toolCalls.length) { msg.tool_calls = r.toolCalls; msg.reasoning_content = r.reasoning || ""; }
    turn.trace.push(msg);
    if (!r.toolCalls.length && !r.content.trim()) throw new Error("The reply came back empty. Try again.");
    if (!r.toolCalls.length && r.finish !== "stop") turn.cut = true; // cut off (length / time limit)
    await o.save();
  }
  turn.state = "done";
}

async function runCalls(o, calls) {
  const { turn } = o;
  for (const call of calls) {
    if (o.signal.aborted) throw aborted();
    const meta = o.tools[call.function.name];
    let args = {};
    let badArgs = false;
    try { args = JSON.parse(call.function.arguments || "{}"); } catch { badArgs = true; }
    let block = turn.blocks.find((b) => b.t === "tool" && b.id === call.id);
    if (!block) {
      block = {
        t: "tool", id: call.id, name: call.function.name,
        label: meta ? fillLabel(meta.label, args, o.context) : call.function.name,
        write: !!meta?.write, status: "running", output: "", link: null,
      };
      turn.blocks.push(block);
    }
    const answer = async (content, status, link = null) => {
      block.status = status;
      block.output = content.length > SHOWN_OUTPUT ? content.slice(0, SHOWN_OUTPUT) + "\n…" : content;
      block.link = link;
      turn.trace.push({ role: "tool", tool_call_id: call.id, content });
      turn.state = "running";
      o.onChange();
      await o.save();
    };
    if (!meta) { await answer(`Error: there is no tool called "${call.function.name}".`, "error"); continue; }
    if (badArgs) { await answer("Error: the tool arguments were not valid JSON. Try again.", "error"); continue; }

    const payload = { name: block.name, args, context: o.context, chatId: o.chatId };
    if (block.write && !o.autoApprove()) {
      block.status = "awaiting";
      turn.state = "awaiting";
      o.onChange();
      let preview;
      try {
        const p = await o.ai.call("tools", { action: "preview", ...payload }, o.signal);
        if (p.problem) { await answer("Error: " + p.problem, "error"); continue; }
        preview = p.preview;
      } catch (e) {
        if (e.name === "AbortError") throw e;
        await answer("Error: " + e.message, "error");
        continue;
      }
      await o.save();
      const choice = await o.askApproval(block, preview, o.signal);
      if (choice === "no") {
        o.ai.call("tools", { action: "deny", ...payload }).catch(() => {});
        await answer("The user denied this action. Ask them what they would like instead, or continue without it.", "denied");
        continue;
      }
      if (choice === "all") await o.setAutoApprove();
    }
    block.status = "running";
    turn.state = "running";
    o.onChange();
    try {
      const r = await o.ai.call("tools", { action: "run", ...payload, approved: block.write }, o.signal);
      await answer(String(r.output ?? ""), r.ok ? "done" : "error", r.link || null);
    } catch (e) {
      if (e.name === "AbortError") throw e;
      await answer("Error: " + e.message, "error");
    }
  }
}

// What gets saved in the message (live-only fields dropped).
export function savedMeta(turn) {
  const { agent, state, blocks, trace, mode, thought_secs, cut } = turn;
  return { agent, state, blocks, trace, mode, thought_secs, ...(cut ? { cut } : {}) };
}
