/**
 * Ollama /api/chat and /api/generate compatibility over OpenAI-compatible
 * configured upstreams. Streaming is translated from upstream SSE to Ollama
 * newline-delimited JSON; no complete response is buffered.
 */
type JsonRecord = Record<string, unknown>;

function record(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : null;
}

export function buildChatBodyFromOllama(input: unknown, generate = false): JsonRecord {
  const body = record(input);
  if (!body) throw new TypeError("Ollama request body must be a JSON object");
  if (typeof body.model !== "string" || !body.model.trim()) throw new TypeError("The model field is required");
  const messages: JsonRecord[] = [];
  if (body.raw === true || body.suffix !== undefined || body.template !== undefined || body.context !== undefined) {
    throw new TypeError("raw, suffix, template and context generation modes are not supported by this chat bridge");
  }

  if (generate) {
    if (typeof body.prompt !== "string") throw new TypeError("prompt must be a string");
    if (typeof body.system === "string" && body.system) messages.push({ role: "system", content: body.system });
    messages.push({ role: "user", content: body.prompt });
  } else {
    if (!Array.isArray(body.messages) || body.messages.length === 0) throw new TypeError("messages must be a non-empty array");
    for (const rawMessage of body.messages) {
      const message = record(rawMessage);
      if (!message || !["system", "user", "assistant", "tool"].includes(String(message.role))) {
        throw new TypeError("Each Ollama message must have a supported role");
      }
      let content: unknown = typeof message.content === "string" ? message.content : "";
      if (Array.isArray(message.images) && message.images.length) {
        const images = message.images.filter((image): image is string => typeof image === "string")
          .map((image) => ({ type: "image_url", image_url: { url: "data:image/jpeg;base64," + image } }));
        content = [{ type: "text", text: typeof message.content === "string" ? message.content : "" }, ...images];
      }
      messages.push({
        role: message.role,
        content,
        ...(typeof message.tool_call_id === "string" ? { tool_call_id: message.tool_call_id } : {}),
        ...(Array.isArray(message.tool_calls) ? { tool_calls: message.tool_calls } : {}),
      });
    }
  }

  const options = record(body.options) ?? {};
  const output: JsonRecord = {
    model: body.model,
    messages,
    stream: body.stream !== false,
  };
  const fields: Array<[string, string]> = [
    ["temperature", "temperature"],
    ["top_p", "top_p"],
    ["top_k", "top_k"],
    ["seed", "seed"],
    ["num_predict", "max_tokens"],
    ["stop", "stop"],
    ["presence_penalty", "presence_penalty"],
    ["frequency_penalty", "frequency_penalty"],
  ];
  for (const [source, target] of fields) {
    if (options[source] !== undefined) output[target] = options[source];
  }
  if (body.tools !== undefined) {
    if (!Array.isArray(body.tools)) throw new TypeError("tools must be an array");
    output.tools = body.tools;
    if (output.stream === true && body.tools.length > 0) {
      throw new TypeError("Streaming Ollama tool-call deltas are not yet supported by this compatibility bridge");
    }
  }
  if (body.format === "json") output.response_format = { type: "json_object" };
  else if (record(body.format)) {
    output.response_format = {
      type: "json_schema",
      json_schema: { name: "ollama_response", schema: body.format },
    };
  }
  if (body.keep_alive !== undefined) {
    // Worker requests are stateless; keep_alive is accepted as a no-op to
    // avoid rejecting common Ollama clients that send it on every call.
  }
  return output;
}

function recordOrValue(value: unknown): unknown {
  if (typeof value !== "string") return value ?? {};
  try { return JSON.parse(value); } catch { return {}; }
}

function createdAt(seconds: unknown): string {
  return typeof seconds === "number" && Number.isFinite(seconds)
    ? new Date(seconds * 1000).toISOString()
    : new Date().toISOString();
}

export function ollamaResponseFromChat(body: unknown, generate = false): JsonRecord {
  const source = record(body) ?? {};
  const choices = Array.isArray(source.choices) ? source.choices : [];
  const choice = record(choices[0]) ?? {};
  const message = record(choice.message) ?? {};
  const usage = record(source.usage) ?? {};
  const content = typeof message.content === "string" ? message.content : "";
  const base: JsonRecord = {
    model: typeof source.model === "string" ? source.model : "",
    created_at: createdAt(source.created),
    done: true,
    done_reason: choice.finish_reason === "length" ? "length" : "stop",
    prompt_eval_count: typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : 0,
    eval_count: typeof usage.completion_tokens === "number" ? usage.completion_tokens : 0,
  };
  if (generate) base.response = content;
  else {
    const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    base.message = {
      role: "assistant",
      content,
      ...(toolCalls.length ? {
        tool_calls: toolCalls.flatMap((raw) => {
          const call = record(raw);
          const fn = record(call?.function);
          return fn && typeof fn.name === "string" ? [{ function: { name: fn.name, arguments: recordOrValue(fn.arguments) } }] : [];
        }),
      } : {}),
    };
  }
  return base;
}

function ollamaChunkFromChat(body: unknown, generate = false): JsonRecord {
  const source = record(body) ?? {};
  const choices = Array.isArray(source.choices) ? source.choices : [];
  const choice = record(choices[0]) ?? {};
  const delta = record(choice.delta) ?? {};
  const output: JsonRecord = {
    model: typeof source.model === "string" ? source.model : "",
    created_at: createdAt(source.created),
    done: false,
  };
  if (generate) output.response = typeof delta.content === "string" ? delta.content : "";
  else output.message = { role: "assistant", content: typeof delta.content === "string" ? delta.content : "" };
  if (choice.finish_reason) {
    output.done_reason = choice.finish_reason === "length" ? "length" : "stop";
  }
  const usage = record(source.usage);
  if (usage) {
    if (typeof usage.prompt_tokens === "number") output.prompt_eval_count = usage.prompt_tokens;
    if (typeof usage.completion_tokens === "number") output.eval_count = usage.completion_tokens;
  }
  return output;
}

export function createOllamaNdjsonStream(source: ReadableStream<Uint8Array>, generate = false): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  let ended = false;
  let sentFinal = false;
  let finalReason = "stop";
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      while (true) {
        const newline = buffer.indexOf("\n");
        if (newline >= 0) {
          const line = buffer.slice(0, newline).replace(/\r$/, "");
          buffer = buffer.slice(newline + 1);
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trimStart();
          if (data === "[DONE]") {
            if (!sentFinal) controller.enqueue(encoder.encode(JSON.stringify({ done: true, done_reason: finalReason }) + "\n"));
            sentFinal = true;
            controller.close();
            await reader.cancel().catch(() => undefined);
            return;
          }
          try {
            const chunk = ollamaChunkFromChat(JSON.parse(data), generate);
            if (chunk.done_reason === "length") finalReason = "length";
            controller.enqueue(encoder.encode(JSON.stringify(chunk) + "\n"));
          } catch { /* Ignore malformed SSE events. */ }
          return;
        }
        if (ended) {
          if (buffer.trim()) {
            buffer += "\n";
            continue;
          }
          if (!sentFinal) controller.enqueue(encoder.encode(JSON.stringify({ done: true, done_reason: finalReason }) + "\n"));
          controller.close();
          return;
        }
        const next = await reader.read();
        if (next.done) {
          buffer += decoder.decode();
          ended = true;
        } else buffer += decoder.decode(next.value, { stream: true });
      }
    },
    async cancel(reason) { await reader.cancel(reason); },
  });
}

export async function createOllamaResponse(response: Response, generate = false): Promise<Response> {
  const headers = new Headers(response.headers);
  headers.set("cache-control", "no-store");
  if (!response.ok) {
    const raw = await response.text();
    let message = raw;
    try {
      const body = record(JSON.parse(raw));
      const nested = record(body?.error);
      if (typeof nested?.message === "string") message = nested.message;
    } catch { /* Preserve plain text errors. */ }
    headers.set("content-type", "application/json; charset=utf-8");
    return new Response(JSON.stringify({ error: message }), { status: response.status, headers });
  }
  if (response.headers.get("content-type")?.includes("text/event-stream")) {
    if (!response.body) return new Response(null, { status: response.status, headers });
    headers.set("content-type", "application/x-ndjson; charset=utf-8");
    return new Response(createOllamaNdjsonStream(response.body, generate), { status: response.status, headers });
  }
  const body = await response.json();
  headers.set("content-type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(ollamaResponseFromChat(body, generate)), {
    status: response.status,
    headers,
  });
}
