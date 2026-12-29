/**
 * OpenAI Responses API compatibility over the Worker chat-completions route.
 * Supports text/image input, function tools, JSON output and text streaming.
 * Stateful previous_response_id and streaming tool-call deltas are rejected.
 */
type JsonRecord = Record<string, unknown>;

function record(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : null;
}

function responseContentToChat(value: unknown): unknown {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  const parts: unknown[] = [];
  for (const raw of value) {
    const part = record(raw);
    if (!part) continue;
    if (["input_text", "output_text", "text"].includes(String(part.type)) && typeof part.text === "string") {
      parts.push({ type: "text", text: part.text });
    } else if (part.type === "input_image") {
      const image = typeof part.image_url === "string" ? part.image_url : record(part.image_url)?.url;
      if (typeof image === "string") parts.push({ type: "image_url", image_url: { url: image } });
    }
  }
  if (parts.length === 1 && record(parts[0])?.type === "text") return (parts[0] as JsonRecord).text;
  return parts;
}

export function buildChatBodyFromResponses(input: unknown): JsonRecord {
  const body = record(input);
  if (!body) throw new TypeError("Responses request body must be a JSON object");
  if (typeof body.model !== "string" || !body.model.trim()) throw new TypeError("The model field is required");
  if (body.previous_response_id !== undefined) throw new TypeError("previous_response_id requires persisted Responses state and is not yet supported");
  if (body.reasoning !== undefined) throw new TypeError("Responses reasoning configuration is not yet supported by this compatibility bridge");
  if (body.truncation !== undefined) throw new TypeError("Responses truncation modes are not yet supported by this compatibility bridge");
  if (body.include !== undefined) throw new TypeError("Responses include options are not yet supported by this compatibility bridge");

  const messages: JsonRecord[] = [];
  if (typeof body.instructions === "string" && body.instructions) {
    messages.push({ role: "system", content: body.instructions });
  }
  if (typeof body.input === "string") {
    messages.push({ role: "user", content: body.input });
  } else if (Array.isArray(body.input)) {
    for (const rawItem of body.input) {
      const item = record(rawItem);
      if (!item) throw new TypeError("Responses input items must be objects");
      if (item.type === "message") {
        const role = item.role === "developer" || item.role === "system" ? "system" : item.role;
        if (!["system", "user", "assistant"].includes(String(role))) {
          throw new TypeError("Responses message role must be system, developer, user or assistant");
        }
        messages.push({ role, content: responseContentToChat(item.content) });
      } else if (item.type === "function_call") {
        messages.push({
          role: "assistant",
          content: null,
          tool_calls: [{
            id: typeof item.call_id === "string" ? item.call_id : "call_responses",
            type: "function",
            function: {
              name: item.name,
              arguments: typeof item.arguments === "string" ? item.arguments : JSON.stringify(item.arguments ?? {}),
            },
          }],
        });
      } else if (item.type === "function_call_output") {
        if (typeof item.call_id !== "string") throw new TypeError("function_call_output requires call_id");
        messages.push({
          role: "tool",
          tool_call_id: item.call_id,
          content: typeof item.output === "string" ? item.output : JSON.stringify(item.output ?? ""),
        });
      } else {
        throw new TypeError("Unsupported Responses input item type: " + String(item.type));
      }
    }
  } else {
    throw new TypeError("input must be a string or an array of Responses input items");
  }
  if (!messages.length) throw new TypeError("Responses input must not be empty");

  const output: JsonRecord = { model: body.model, messages, stream: body.stream === true };
  if (body.max_output_tokens !== undefined) {
    if (!Number.isSafeInteger(body.max_output_tokens) || Number(body.max_output_tokens) < 1) throw new TypeError("max_output_tokens must be a positive integer");
    output.max_tokens = body.max_output_tokens;
  }
  for (const field of ["temperature", "top_p", "parallel_tool_calls", "user"] as const) {
    if (body[field] !== undefined) output[field] = body[field];
  }
  if (Array.isArray(body.tools)) {
    output.tools = body.tools.flatMap((raw) => {
      const tool = record(raw);
      if (!tool) throw new TypeError("Responses tool entries must be objects");
      if (tool.type !== "function") throw new TypeError("Only function tools are supported by this compatibility bridge");
      if (typeof tool.name !== "string") throw new TypeError("Function tools require a name");
      return [{
        type: "function",
        function: {
          name: tool.name,
          ...(typeof tool.description === "string" ? { description: tool.description } : {}),
          parameters: record(tool.parameters) ?? { type: "object", properties: {} },
        },
      }];
    });
  }
  if (body.tool_choice !== undefined) {
    const choice = record(body.tool_choice);
    output.tool_choice = choice?.type === "function" && typeof choice.name === "string"
      ? { type: "function", function: { name: choice.name } }
      : body.tool_choice;
  }
  const text = record(body.text);
  const format = record(text?.format);
  if (format?.type === "json_object") output.response_format = { type: "json_object" };
  else if (format?.type === "json_schema") {
    output.response_format = {
      type: "json_schema",
      json_schema: {
        name: typeof format.name === "string" ? format.name : "response",
        schema: record(format.schema) ?? {},
        ...(typeof format.strict === "boolean" ? { strict: format.strict } : {}),
      },
    };
  }
  if (body.stream === true && Array.isArray(body.tools) && body.tools.length) {
    throw new TypeError("Streaming Responses function-call deltas are not yet supported by this compatibility bridge");
  }
  return output;
}

function responseId(chatId: unknown): string {
  return typeof chatId === "string" ? chatId.replace(/^chatcmpl/, "resp") : "resp_worker";
}

export function responsesObjectFromChat(body: unknown): JsonRecord {
  const source = record(body) ?? {};
  const choices = Array.isArray(source.choices) ? source.choices : [];
  const choice = record(choices[0]) ?? {};
  const message = record(choice.message) ?? {};
  const output: JsonRecord[] = [];
  const text = typeof message.content === "string" ? message.content : "";
  if (text) {
    output.push({
      id: "msg_" + responseId(source.id),
      type: "message",
      status: "completed",
      role: "assistant",
      content: [{ type: "output_text", text, annotations: [] }],
    });
  }
  if (Array.isArray(message.tool_calls)) {
    for (const rawCall of message.tool_calls) {
      const call = record(rawCall);
      const fn = record(call?.function);
      if (!fn || typeof fn.name !== "string") continue;
      output.push({
        id: typeof call?.id === "string" ? call.id : "fc_worker",
        type: "function_call",
        status: "completed",
        call_id: typeof call?.id === "string" ? call.id : "fc_worker",
        name: fn.name,
        arguments: typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments ?? {}),
      });
    }
  }
  const usage = record(source.usage) ?? {};
  return {
    id: responseId(source.id),
    object: "response",
    created_at: typeof source.created === "number" ? source.created : Math.floor(Date.now() / 1000),
    status: choice.finish_reason === "length" ? "incomplete" : "completed",
    error: null,
    incomplete_details: choice.finish_reason === "length" ? { reason: "max_output_tokens" } : null,
    model: typeof source.model === "string" ? source.model : "",
    output,
    output_text: text,
    usage: {
      input_tokens: typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : 0,
      output_tokens: typeof usage.completion_tokens === "number" ? usage.completion_tokens : 0,
      total_tokens: typeof usage.total_tokens === "number" ? usage.total_tokens : 0,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens_details: { reasoning_tokens: 0 },
    },
  };
}

function event(encoder: TextEncoder, name: string, data: unknown): Uint8Array {
  return encoder.encode("event: " + name + "\ndata: " + JSON.stringify(data) + "\n\n");
}

export async function createResponsesResponse(response: Response): Promise<Response> {
  if (!response.ok) return response;
  const headers = new Headers(response.headers);
  headers.set("cache-control", "no-store");
  if (!response.headers.get("content-type")?.includes("text/event-stream")) {
    const body = await response.json();
    headers.set("content-type", "application/json; charset=utf-8");
    return new Response(JSON.stringify(responsesObjectFromChat(body)), { status: response.status, headers });
  }
  if (!response.body) return new Response(null, { status: response.status, headers });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  let ended = false;
  let started = false;
  let text = "";
  const id = "resp_" + crypto.randomUUID().replace(/-/g, "");
  let model = headers.get("x-freellmapi-model") ?? "";
  let created = Math.floor(Date.now() / 1000);
  let finalReason = "stop";
  let usage: JsonRecord = {};
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!started) {
        started = true;
        controller.enqueue(event(encoder, "response.created", {
          type: "response.created",
          response: { id, object: "response", status: "in_progress", model, output: [] },
        }));
        controller.enqueue(event(encoder, "response.in_progress", {
          type: "response.in_progress",
          response: { id, object: "response", status: "in_progress", model, output: [] },
        }));
        controller.enqueue(event(encoder, "response.output_item.added", {
          type: "response.output_item.added",
          output_index: 0,
          item: { id: "msg_" + id, type: "message", status: "in_progress", role: "assistant", content: [] },
        }));
        controller.enqueue(event(encoder, "response.content_part.added", {
          type: "response.content_part.added",
          item_id: "msg_" + id,
          output_index: 0,
          content_index: 0,
          part: { type: "output_text", text: "", annotations: [] },
        }));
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
            const completed = responsesObjectFromChat({
              id, model, created, choices: [{ message: { role: "assistant", content: text }, finish_reason: finalReason }],
              usage,
            });
            const completedOutput = Array.isArray(completed.output) ? completed.output : [];
            controller.enqueue(event(encoder, "response.output_text.done", {
              type: "response.output_text.done", item_id: "msg_" + id, output_index: 0, content_index: 0, text,
            }));
            controller.enqueue(event(encoder, "response.content_part.done", {
              type: "response.content_part.done", item_id: "msg_" + id, output_index: 0, content_index: 0,
              part: { type: "output_text", text, annotations: [] },
            }));
            controller.enqueue(event(encoder, "response.output_item.done", {
              type: "response.output_item.done", output_index: 0, item: completedOutput[0] ?? {
                id: "msg_" + id, type: "message", status: "completed", role: "assistant", content: [],
              },
            }));
            controller.enqueue(event(encoder, "response.completed", { type: "response.completed", response: completed }));
            controller.close();
            await reader.cancel().catch(() => undefined);
            return;
          }
          try {
            const chunk = record(JSON.parse(data)) ?? {};
            if (typeof chunk.model === "string") model = chunk.model;
            usage = record(chunk.usage) ?? usage;
            const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
            const first = record(choices[0]) ?? {};
            const delta = record(first.delta) ?? {};
            if (typeof delta.content === "string" && delta.content) {
              text += delta.content;
              controller.enqueue(event(encoder, "response.output_text.delta", {
                type: "response.output_text.delta", item_id: "msg_" + id, output_index: 0,
                content_index: 0, delta: delta.content,
              }));
              return;
            }
            if (first.finish_reason) finalReason = first.finish_reason === "length" ? "length" : "stop";
          } catch { /* Ignore malformed intermediary SSE events. */ }
          continue;
        }
        if (ended) {
          if (buffer.trim()) { buffer += "\n"; continue; }
          const completed = responsesObjectFromChat({
            id, model, created, choices: [{ message: { role: "assistant", content: text }, finish_reason: finalReason }],
            usage,
          });
          const completedOutput = Array.isArray(completed.output) ? completed.output : [];
          controller.enqueue(event(encoder, "response.output_text.done", {
            type: "response.output_text.done", item_id: "msg_" + id, output_index: 0, content_index: 0, text,
          }));
          controller.enqueue(event(encoder, "response.content_part.done", {
            type: "response.content_part.done", item_id: "msg_" + id, output_index: 0, content_index: 0,
            part: { type: "output_text", text, annotations: [] },
          }));
          controller.enqueue(event(encoder, "response.output_item.done", {
            type: "response.output_item.done", output_index: 0, item: completed.output[0] ?? {
              id: "msg_" + id, type: "message", status: "completed", role: "assistant", content: [],
            },
          }));
          controller.enqueue(event(encoder, "response.completed", { type: "response.completed", response: completed }));
          controller.close();
          return;
        }
        const next = await reader.read();
        if (next.done) { buffer += decoder.decode(); ended = true; }
        else buffer += decoder.decode(next.value, { stream: true });
      }
    },
    async cancel(reason) { await reader.cancel(reason); },
  });
  headers.set("content-type", "text/event-stream; charset=utf-8");
  return new Response(stream, { status: response.status, headers });
}
