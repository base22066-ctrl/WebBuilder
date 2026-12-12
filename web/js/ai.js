// Talking to the AI: the real one through the Supabase "chat" function, or a
// pretend one in demo mode. Both produce the same OpenAI-style event stream,
// so the same reader handles them.

// Reads an OpenAI-style server-sent event stream and reports each piece.
export async function readEventStream(body, onDelta) {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let finish = null;
  const handle = (line) => {
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") return;
    let j;
    try { j = JSON.parse(data); } catch { return; }
    if (j.error) throw new Error(j.error.message || String(j.error));
    const ch = j.choices && j.choices[0];
    if (!ch) return;
    const d = ch.delta || {};
    if (d.reasoning_content) onDelta({ reasoning: d.reasoning_content });
    if (d.content) onDelta({ content: d.content });
    if (Array.isArray(d.tool_calls) && d.tool_calls.length) onDelta({ toolCalls: d.tool_calls });
    if (ch.finish_reason) finish = ch.finish_reason;
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, "");
      buf = buf.slice(i + 1);
      handle(line);
    }
  }
  buf += dec.decode();
  if (buf.trim()) handle(buf.trim());
  return finish;
}

async function errorFrom(res) {
  const data = await res.json().catch(() => null);
  if (res.status === 401) return new Error("Your session ended. Please sign in again.");
  return new Error(data?.error || `Something went wrong (${res.status}). Try again.`);
}

/* ---------------- real AI ---------------- */
export class RemoteAI {
  constructor(store) { this.store = store; }

  async headers() {
    return {
      "Content-Type": "application/json",
      apikey: this.store.key,
      Authorization: `Bearer ${await this.store.accessToken()}`,
    };
  }

  // messages: [{role, content}] ; onDelta({content}|{reasoning})
  async stream({ messages, mode, name, instructions, signal, onDelta }) {
    let res;
    try {
      res = await fetch(this.store.functionUrl("chat"), {
        method: "POST",
        headers: await this.headers(),
        body: JSON.stringify({ task: "chat", mode, messages, name, instructions }),
        signal,
      });
    } catch (e) {
      if (e.name === "AbortError") throw e;
      throw new Error("Could not reach the server. Check your connection.");
    }
    if (!res.ok || !res.body) throw await errorFrom(res);
    return readEventStream(res.body, onDelta);
  }

  // One step of the agent: the reply text plus any tool calls it wants to make.
  async agentStep({ messages, mode, name, instructions, context, signal, onDelta }) {
    let res;
    try {
      res = await fetch(this.store.functionUrl("chat"), {
        method: "POST",
        headers: await this.headers(),
        body: JSON.stringify({ task: "agent", mode, messages, name, instructions, context }),
        signal,
      });
    } catch (e) {
      if (e.name === "AbortError") throw e;
      throw new Error("Could not reach the server. Check your connection.");
    }
    if (!res.ok || !res.body) throw await errorFrom(res);
    const out = { content: "", reasoning: "", toolCalls: [], finish: null };
    const calls = [];
    out.finish = await readEventStream(res.body, (d) => {
      if (d.content) out.content += d.content;
      if (d.reasoning) out.reasoning += d.reasoning;
      if (d.toolCalls) {
        for (const tc of d.toolCalls) {
          const i = tc.index ?? calls.length;
          const c = calls[i] || (calls[i] = { id: "", type: "function", function: { name: "", arguments: "" } });
          if (tc.id) c.id = tc.id;
          if (tc.function?.name) c.function.name += tc.function.name;
          if (tc.function?.arguments) c.function.arguments += tc.function.arguments;
        }
      }
      onDelta?.(d);
    });
    out.toolCalls = calls.filter(Boolean).map((c, i) => ({ ...c, id: c.id || `call_${Date.now()}_${i}` }));
    return out;
  }

  // The Wizard's plan / build answers: streamed text, piece by piece.
  async siteStream(task, body, signal, onText) {
    let res;
    try {
      res = await fetch(this.store.functionUrl("chat"), {
        method: "POST", headers: await this.headers(), body: JSON.stringify({ ...body, task }), signal,
      });
    } catch (e) {
      if (e.name === "AbortError") throw e;
      throw new Error("Could not reach the server. Check your connection.");
    }
    if (!res.ok || !res.body) throw await errorFrom(res);
    return readEventStream(res.body, (d) => { if (d.content) onText(d.content); });
  }

  // POST to one of the server functions ("tools", "connect/status", …) and return its JSON.
  async call(fn, body = {}, signal) {
    let res;
    try {
      res = await fetch(this.store.functionUrl(fn), {
        method: "POST", headers: await this.headers(), body: JSON.stringify(body), signal,
      });
    } catch (e) {
      if (e.name === "AbortError") throw e;
      throw new Error("Could not reach the server. Check your connection.");
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Something went wrong (${res.status}).`);
    return data;
  }

  async title(firstMessage) {
    const res = await fetch(this.store.functionUrl("chat"), {
      method: "POST",
      headers: await this.headers(),
      body: JSON.stringify({ task: "title", messages: [{ role: "user", content: firstMessage }] }),
    });
    if (!res.ok) throw await errorFrom(res);
    const data = await res.json();
    return data.title || "";
  }
}

/* ---------------- demo AI ---------------- */
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener("abort", () => { clearTimeout(t); reject(new DOMException("Aborted", "AbortError")); }, { once: true });
});

function demoReply(text, appName) {
  const quote = text.trim().replace(/\s+/g, " ").slice(0, 160);
  if (/[؀-ۿ]/.test(text)) {
    return `**هذا وضع التجربة**، لذلك لست متصلاً بالذكاء الاصطناعي الحقيقي بعد.

> ${quote}

بعد ربط Supabase وإضافة مفتاح DeepSeek، سيجيب ${appName} إجابات حقيقية. هكذا يبدو التنسيق:

### قائمة قصيرة
- تظهر الردود كلمة بكلمة
- كتل الكود فيها زر **نسخ**

\`\`\`js
console.log("مرحباً من ${appName}");
\`\`\`
`;
  }
  return `**This is demo mode**, so I'm not connected to the real AI yet.

> ${quote}

Once Supabase is connected and your DeepSeek key is added, ${appName} will give real answers. Here is how formatting looks:

### A short list
- Replies stream in word by word
- Code blocks get a **Copy** button
- Tables scroll sideways on a phone

\`\`\`js
function greet(name) {
  return \`Hello, \${name}!\`;
}
console.log(greet("${appName}"));
\`\`\`

| Feature | Demo mode | Connected |
|---|---|---|
| Chat history | This browser | Any device |
| Answers | Sample text | DeepSeek |
`;
}

export class DemoAI {
  constructor(appName) { this.appName = appName; }

  async stream({ messages, mode, signal, onDelta }) {
    const last = messages[messages.length - 1].content;
    const reply = demoReply(last, this.appName);
    const enc = new TextEncoder();
    const ev = (delta) => enc.encode(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
    const body = new ReadableStream({
      async start(ctrl) {
        try {
          if (mode === "think") {
            for (const w of "Let me think about how to answer this well…".split(" ")) {
              await sleep(90, signal);
              ctrl.enqueue(ev({ reasoning_content: w + " " }));
            }
          }
          await sleep(250, signal);
          const parts = reply.match(/\S+\s*|\s+/g) || [];
          for (const p of parts) {
            await sleep(22, signal);
            ctrl.enqueue(ev({ content: p }));
          }
          ctrl.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`));
          ctrl.enqueue(enc.encode("data: [DONE]\n\n"));
          ctrl.close();
        } catch (e) {
          ctrl.error(e);
        }
      },
    });
    return readEventStream(body, onDelta);
  }

  async title(firstMessage) {
    const words = firstMessage.trim().replace(/\s+/g, " ").split(" ").slice(0, 6).join(" ");
    return words.length > 48 ? words.slice(0, 48) + "…" : words;
  }
}
