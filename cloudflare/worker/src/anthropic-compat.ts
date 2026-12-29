/**
 * Anthropic Messages <-> OpenAI Chat Completions compatibility mapping.
 * Text, images and non-streaming tool calls are mapped explicitly. Streaming
 * tool-use deltas are rejected until their partial-JSON semantics are ported.
 */
type JsonRecord = Record<string, unknown>;

function record(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : null;
}

function anthropicContentToOpenAI(value: unknown): unknown {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  const parts: unknown[] = [];
  for (const raw of value) {
    const block = record(raw);
    if (!block) continue;
    if (block.type === "text" && typeof block.text === "string") {
      parts.push({ type: "text", text: block.text });
    } else if (block.type === "image") {
      const source = record(block.source);
      if (source?.type === "base64" && typeof source.data === "string") {
        const mediaType = typeof source.media_type === "string" ? source.media_type : "application/octet-stream";
        parts.push({ type: "image_url", image_url: { url: "data:" + mediaType + ";base64," + source.data } });
      } else if (source?.type === "url" && typeof source.url === "string") {
        parts.push({ type: "image_url", image_url: { url: source.url } });
      }
    }
  }
  if (parts.length === 1 && record(parts[0])?.type === "text") return (parts[0] as JsonRecord).text;
  return parts;
}

function anthropicToolsToOpenAI(tools: unknown): unknown[] | undefined {
  if (!Array.isArray(tools)) return undefined;
  const result = tools.flatMap((raw) => {
    const tool = record(raw);
    if (!tool || typeof tool.name !== "string") return [];
    return [{
      type: "function",
      function: {
        name: tool.name,
        ...(typeof tool.description === "string" ? { description: tool.description } : {}),
        parameters: record(tool.input_schema) ?? { type: "object", properties: {} },
      },
    }];
  });
  return result.length ? result : undefined;
}

function anthropicToolChoiceToOpenAI(choice: unknown): unknown {
  const toolChoice = record(choice);
  if (!toolChoice) return undefined;
  if (toolChoice.type === "auto") return "auto";
  if (toolChoice.type === "any") return "required";
  if (toolChoice.type === "tool" && typeof toolChoice.name === "string") {
    return { type: "function", function: { name: toolChoice.name } };
  }
  return undefined;
}

export function buildChatBodyFromAnthropic(input: unknown): JsonRecord {
  const body = record(input);
  if (!body) throw new TypeError("Anthropic request body must be a JSON object");
  if (typeof body.model !== "string" || !body.model.trim()) throw new TypeError("The model field is required");
  if (!Array.isArray(body.messages) || body.messages.length === 0) throw new TypeError("messages must be a non-empty array");
  if (typeof body.max_tokens !== "number" || !Number.isSafeInteger(body.max_tokens) || body.max_tokens < 1) {
    throw new TypeError("max_tokens must be a positive integer");
  }

  const messages: JsonRecord[] = [];
  if (typeof body.system === "string") {
    messages.push({ role: "system", content: body.system });
  } else if (Array.isArray(body.system)) {
    const text = body.system.map(record).filter((block): block is JsonRecord =>
      !!block && block.type === "text" && typeof block.text === "string"
    ).map((block) => block.text as string).join("\n");
    if (text) messages.push({ role: "system", content: text });
  }

  for (const rawMessage of body.messages) {
    const message = record(rawMessage);
    if (!message || (message.role !== "user" && message.role !== "assistant")) {
      throw new TypeError("Anthropic message roles must be user or assistant");
    }
    const content = Array.isArray(message.content) ? message.content : [];
    const toolUses = content.map(record).filter((block): block is JsonRecord =>
      !!block && block.type === "tool_use" && typeof block.name === "string"
    );
    const toolResults = content.map(record).filter((block): block is JsonRecord =>
      !!block && block.type === "tool_result" && typeof block.tool_use_id === "string"
    );
    const ordinary = content.filter((block) => {
      const item = record(block);
      return item?.type !== "tool_use" && item?.type !== "tool_result";
    });
    const mapped = typeof message.content === "string" ? message.content : anthropicContentToOpenAI(ordinary);
    const output: JsonRecord = { role: message.role, content: ordinary.length || typeof message.content === "string" ? mapped : null };
    if (toolUses.length) {
      output.tool_calls = toolUses.map((tool, index) => ({
        id: typeof tool.id === "string" ? tool.id : "call_anthropic_" + index,
        type: "function",
        function: { name: tool.name, arguments: JSON.stringify(record(tool.input) ?? {}) },
      }));
    }
    if (toolUses.length || ordinary.length || typeof message.content === "string") messages.push(output);
    for (const result of toolResults) {
      messages.push({
        role: "tool",
        tool_call_id: result.tool_use_id,
        content: typeof result.content === "string" ? result.content : JSON.stringify(result.content ?? ""),
      });
    }
  }

  const output: JsonRecord = {
    model: body.model,
    messages,
    max_tokens: body.max_tokens,
  };
  for (const field of ["temperature", "top_p", "top_k", "stop_sequences", "stream"] as const) {
    if (body[field] !== undefined) output[field === "stop_sequences" ? "stop" : field] = body[field];
  }
  const metadata = record(body.metadata);
  if (typeof metadata?.user_id === "string") output.user = metadata.user_id;
  if (body.thinking !== undefined) throw new TypeError("Anthropic thinking configuration is not yet supported by this compatibility bridge");
  const tools = anthropicToolsToOpenAI(body.tools);
  if (tools) output.tools = tools;
  const toolChoice = anthropicToolChoiceToOpenAI(body.tool_choice);
  if (toolChoice !== undefined) output.tool_choice = toolChoice;
  if (body.stream === true && tools) {
    throw new TypeError("Streaming Anthropic tool-use responses are not yet supported by this compatibility bridge");
  }
  return output;
}

function stopReason(reason: unknown): string | null {
  if (reason === "length") return "max_tokens";
  if (reason === "tool_calls") return "tool_use";
  if (reason === "stop" || reason === "end_turn") return "end_turn";
  return null;
}

export function anthropicMessageFromChat(body: unknown): JsonRecord {
  const source = record(body) ?? {};
  const choices = Array.isArray(source.choices) ? source.choices : [];
  const first = record(choices[0]) ?? {};
  const message = record(first.message) ?? {};
  const content: JsonRecord[] = [];
  if (typeof message.content === "string" && message.content) content.push({ type: "text", text: message.content });
  if (Array.isArray(message.tool_calls)) {
    for (const rawCall of message.tool_calls) {
      const call = record(rawCall);
      const fn = record(call?.function);
      if (!fn || typeof fn.name !== "string") continue;
      let input: unknown = {};
      try { input = typeof fn.arguments === "string" ? JSON.parse(fn.arguments) : fn.arguments ?? {}; } catch { input = {}; }
      content.push({
        type: "tool_use",
        id: typeof call?.id === "string" ? call.id : "toolu_worker",
        name: fn.name,
        input,
      });
    }
  }
  const usage = record(source.usage) ?? {};
  return {
    id: typeof source.id === "string" ? source.id.replace(/^chatcmpl/, "msg") : "msg_worker",
    type: "message",
    role: "assistant",
    content,
    model: typeof source.model === "string" ? source.model : "",
    stop_reason: stopReason(first.finish_reason),
    stop_sequence: null,
    usage: {
      input_tokens: typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : 0,
      output_tokens: typeof usage.completion_tokens === "number" ? usage.completion_tokens : 0,
    },
  };
}

function anthropicErrorType(status: number): string {
  if (status === 400 || status === 422) return "invalid_request_error";
  if (status === 401 || status === 403) return "authentication_error";
  if (status === 404) return "not_found_error";
  if (status === 429) return "rate_limit_error";
  if (status >= 500) return "api_error";
  return "invalid_request_error";
}

function sseEvent(event: string, data: unknown, encoder: TextEncoder): Uint8Array {
  return encoder.encode("event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n");
}

export async function createAnthropicResponse(response: Response): Promise<Response> {
  const headers = new Headers(response.headers);
  headers.set("cache-control", "no-store");
  if (!response.ok) {
    const raw = await response.text();
    let message = raw;
    try {
      const body = record(JSON.parse(raw));
      const nested = record(body?.error);
      if (typeof nested?.message === "string") message = nested.message;
    } catch { /* Preserve plain text upstream errors. */ }
    headers.set("content-type", "application/json; charset=utf-8");
    return new Response(JSON.stringify({
      type: "error",
      error: { type: anthropicErrorType(response.status), message },
    }), { status: response.status, headers });
  }

  if (response.headers.get("content-type")?.includes("text/event-stream")) {
    if (!response.body) return new Response(null, { status: response.status, headers });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let buffer = "";
    let started = false;
    let ended = false;
    let messageId = "msg_worker";
    let model = "";
    let outputTokens = 0;
    let contentBlockStarted = false;
    let finalStopReason = "end_turn";
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (!started) {
          started = true;
          model = headers.get("x-freellmapi-model") ?? model;
          controller.enqueue(sseEvent("message_start", {
            type: "message_start",
            message: { id: messageId, type: "message", role: "assistant", content: [], model, stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } },
          }, encoder));
          controller.enqueue(sseEvent("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, encoder));
          contentBlockStarted = true;
          return;
        }
        while (true) {
          const newline = buffer.indexOf("\n");
          if (newline >= 0) {
            const line = buffer.slice(0, newline).replace(/\r$/, "");
            buffer = buffer.slice(newline + 1);
            if (!line.startsWith("data:")) continue;
            const data = line.slice(5).trimStart();
            if (data === "[DONE]") {
              if (!ended) {
                ended = true;
                if (contentBlockStarted) controller.enqueue(sseEvent("content_block_stop", { type: "content_block_stop", index: 0 }, encoder));
                controller.enqueue(sseEvent("message_delta", { type: "message_delta", delta: { stop_reason: finalStopReason, stop_sequence: null }, usage: { output_tokens: outputTokens } }, encoder));
                controller.enqueue(sseEvent("message_stop", { type: "message_stop" }, encoder));
              }
              controller.close();
              await reader.cancel().catch(() => undefined);
              return;
            }
            try {
              const chunk = record(JSON.parse(data)) ?? {};
              if (typeof chunk.id === "string") messageId = chunk.id.replace(/^chatcmpl/, "msg");
              if (typeof chunk.model === "string") model = chunk.model;
              const usage = record(chunk.usage);
              if (typeof usage?.completion_tokens === "number") outputTokens = usage.completion_tokens;
              const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
              const first = record(choices[0]) ?? {};
              const delta = record(first.delta) ?? {};
              if (typeof delta.content === "string" && delta.content) {
                controller.enqueue(sseEvent("content_block_delta", {
                  type: "content_block_delta", index: 0,
                  delta: { type: "text_delta", text: delta.content },
                }, encoder));
                return;
              }
              if (first.finish_reason) {
                finalStopReason = stopReason(first.finish_reason) ?? "end_turn";
                continue;
              }
            } catch { /* Ignore malformed intermediary provider frames. */ }
            continue;
          }
          if (ended) {
            if (buffer.trim()) {
              buffer += "\n";
              continue;
            }
            if (contentBlockStarted) controller.enqueue(sseEvent("content_block_stop", { type: "content_block_stop", index: 0 }, encoder));
            controller.enqueue(sseEvent("message_delta", { type: "message_delta", delta: { stop_reason: finalStopReason, stop_sequence: null }, usage: { output_tokens: outputTokens } }, encoder));
            controller.enqueue(sseEvent("message_stop", { type: "message_stop" }, encoder));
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
    headers.set("content-type", "text/event-stream; charset=utf-8");
    return new Response(stream, { status: response.status, headers });
  }

  const body = await response.json();
  headers.set("content-type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(anthropicMessageFromChat(body)), {
    status: response.status,
    headers,
  });
}
