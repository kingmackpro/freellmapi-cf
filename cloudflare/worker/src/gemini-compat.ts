/**
 * Gemini generateContent <-> OpenAI Chat Completions compatibility mapping.
 * This adapter is intentionally protocol-focused; provider selection,
 * authentication and transport remain owned by the Worker routing layer.
 */

type JsonRecord = Record<string, unknown>;

function record(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : null;
}

function geminiPartsToOpenAI(parts: unknown): unknown {
  if (!Array.isArray(parts)) return "";
  const output: unknown[] = [];
  for (const raw of parts) {
    const part = record(raw);
    if (!part) continue;
    if (typeof part.text === "string") {
      output.push({ type: "text", text: part.text });
      continue;
    }
    const inline = record(part.inlineData);
    if (inline && typeof inline.data === "string") {
      const mime = typeof inline.mimeType === "string" ? inline.mimeType : "application/octet-stream";
      output.push({ type: "image_url", image_url: { url: "data:" + mime + ";base64," + inline.data } });
      continue;
    }
    const file = record(part.fileData);
    if (file && typeof file.fileUri === "string") {
      output.push({ type: "image_url", image_url: { url: file.fileUri } });
    }
  }
  if (output.length === 1 && record(output[0])?.type === "text") return (output[0] as JsonRecord).text;
  return output;
}

function functionDeclarationsToTools(tools: unknown): unknown[] | undefined {
  if (!Array.isArray(tools)) return undefined;
  const result: unknown[] = [];
  for (const rawTool of tools) {
    const tool = record(rawTool);
    if (!tool || !Array.isArray(tool.functionDeclarations)) continue;
    for (const rawDeclaration of tool.functionDeclarations) {
      const declaration = record(rawDeclaration);
      if (!declaration || typeof declaration.name !== "string") continue;
      result.push({
        type: "function",
        function: {
          name: declaration.name,
          ...(typeof declaration.description === "string" ? { description: declaration.description } : {}),
          parameters: record(declaration.parameters) ?? { type: "object", properties: {} },
        },
      });
    }
  }
  return result.length ? result : undefined;
}

function toolChoiceFromGemini(config: unknown): unknown {
  const toolConfig = record(config);
  const calling = record(toolConfig?.functionCallingConfig);
  const mode = typeof calling?.mode === "string" ? calling.mode.toUpperCase() : "";
  if (mode === "ANY") return "required";
  if (mode === "NONE") return "none";
  if (mode === "AUTO") return "auto";
  return undefined;
}

export function buildChatBodyFromGemini(
  model: string,
  input: unknown,
  stream = false,
): JsonRecord {
  const body = record(input);
  if (!body) throw new TypeError("Gemini request body must be a JSON object");
  if (!model.trim()) throw new TypeError("Gemini model name is required");
  if (!Array.isArray(body.contents) || body.contents.length === 0) {
    throw new TypeError("Gemini contents must be a non-empty array");
  }

  const messages: JsonRecord[] = [];
  const system = record(body.systemInstruction);
  if (system) {
    const systemText = geminiPartsToOpenAI(system.parts);
    if (typeof systemText === "string" && systemText) messages.push({ role: "system", content: systemText });
  }

  for (const rawContent of body.contents) {
    const content = record(rawContent);
    if (!content) continue;
    const role = content.role === "model" ? "assistant" : content.role === "user" ? "user" : null;
    if (!role) throw new TypeError("Gemini content role must be user or model");
    const parts = Array.isArray(content.parts) ? content.parts : [];
    const functionCalls = parts.map(record).filter((part): part is JsonRecord =>
      !!part && !!record(part.functionCall) && typeof record(part.functionCall)?.name === "string"
    );
    const normalParts = parts.filter((part) => !record(part)?.functionCall && !record(part)?.functionResponse);
    const mappedContent = geminiPartsToOpenAI(normalParts);
    const message: JsonRecord = { role, content: normalParts.length ? mappedContent : null };
    if (functionCalls.length) {
      message.tool_calls = functionCalls.map((part, index) => {
        const call = record(part.functionCall)!;
        return {
          id: typeof call.id === "string" ? call.id : "call_gemini_" + index,
          type: "function",
          function: {
            name: call.name,
            arguments: JSON.stringify(record(call.args) ?? {}),
          },
        };
      });
    }
    messages.push(message);
    for (const rawPart of parts) {
      const part = record(rawPart);
      const response = record(part?.functionResponse);
      if (response && typeof response.name === "string") {
        messages.push({
          role: "tool",
          tool_call_id: typeof response.id === "string" ? response.id : response.name,
          name: response.name,
          content: JSON.stringify(response.response ?? {}),
        });
      }
    }
  }

  const generation = record(body.generationConfig) ?? {};
  const output: JsonRecord = { model, messages, stream };
  const fields: Array<[string, string]> = [
    ["temperature", "temperature"],
    ["topP", "top_p"],
    ["maxOutputTokens", "max_tokens"],
    ["stopSequences", "stop"],
    ["candidateCount", "n"],
    ["presencePenalty", "presence_penalty"],
    ["frequencyPenalty", "frequency_penalty"],
    ["seed", "seed"],
  ];
  for (const [source, target] of fields) {
    if (generation[source] !== undefined) output[target] = generation[source];
  }
  const tools = functionDeclarationsToTools(body.tools);
  if (tools) {
    if (stream) throw new TypeError("Streaming Gemini function-call deltas are not yet supported by this compatibility bridge");
    output.tools = tools;
  }
  const choice = toolChoiceFromGemini(body.toolConfig);
  if (choice !== undefined) output.tool_choice = choice;
  if (generation.responseMimeType === "application/json") {
    output.response_format = generation.responseSchema
      ? { type: "json_schema", json_schema: { name: "gemini_response", schema: generation.responseSchema } }
      : { type: "json_object" };
  }
  if (body.safetySettings !== undefined) {
    throw new TypeError("Gemini safetySettings cannot be represented by the configured OpenAI-compatible upstream");
  }
  if (generation.thinkingConfig !== undefined) {
    throw new TypeError("Gemini thinkingConfig is not yet supported by the chat compatibility route");
  }
  const calling = record(record(body.toolConfig)?.functionCallingConfig);
  if (Array.isArray(calling?.allowedFunctionNames) && Array.isArray(output.tools)) {
    const allowed = new Set(calling.allowedFunctionNames.filter((name): name is string => typeof name === "string"));
    output.tools = (output.tools as Array<{ function: { name: string } }>).filter((tool) => allowed.has(tool.function.name));
  }
  return output;
}

function finishReason(value: unknown): string {
  if (value === "length" || value === "MAX_TOKENS") return "MAX_TOKENS";
  if (value === "content_filter" || value === "SAFETY" || value === "RECITATION") return "SAFETY";
  if (value === "tool_calls" || value === "FUNCTION_CALL") return "STOP";
  return "STOP";
}

function candidateFromChoice(choice: unknown): JsonRecord {
  const item = record(choice) ?? {};
  const message = record(item.message) ?? {};
  const parts: JsonRecord[] = [];
  if (typeof message.content === "string" && message.content) parts.push({ text: message.content });
  if (Array.isArray(message.tool_calls)) {
    for (const rawCall of message.tool_calls) {
      const call = record(rawCall);
      const fn = record(call?.function);
      if (!fn || typeof fn.name !== "string") continue;
      let args: unknown = {};
      try { args = typeof fn.arguments === "string" ? JSON.parse(fn.arguments) : fn.arguments ?? {}; } catch { args = {}; }
      parts.push({ functionCall: { name: fn.name, args } });
    }
  }
  return {
    content: { role: "model", parts },
    index: typeof item.index === "number" ? item.index : 0,
    ...(item.finish_reason !== undefined && item.finish_reason !== null
      ? { finishReason: finishReason(item.finish_reason) }
      : {}),
  };
}

export function geminiResponseFromChat(body: unknown): JsonRecord {
  const source = record(body) ?? {};
  const choices = Array.isArray(source.choices) ? source.choices : [];
  const usage = record(source.usage) ?? {};
  const result: JsonRecord = {
    candidates: choices.map(candidateFromChoice),
  };
  if (typeof source.model === "string") result.modelVersion = source.model;
  if (Object.keys(usage).length) {
    result.usageMetadata = {
      ...(typeof usage.prompt_tokens === "number" ? { promptTokenCount: usage.prompt_tokens } : {}),
      ...(typeof usage.completion_tokens === "number" ? { candidatesTokenCount: usage.completion_tokens } : {}),
      ...(typeof usage.total_tokens === "number" ? { totalTokenCount: usage.total_tokens } : {}),
    };
  }
  return result;
}

export function geminiChunkFromChat(body: unknown): JsonRecord {
  const source = record(body) ?? {};
  const choices = Array.isArray(source.choices) ? source.choices : [];
  const result: JsonRecord = { candidates: choices.map(candidateFromChoice) };
  const usage = record(source.usage);
  if (usage) {
    result.usageMetadata = {
      ...(typeof usage.prompt_tokens === "number" ? { promptTokenCount: usage.prompt_tokens } : {}),
      ...(typeof usage.completion_tokens === "number" ? { candidatesTokenCount: usage.completion_tokens } : {}),
      ...(typeof usage.total_tokens === "number" ? { totalTokenCount: usage.total_tokens } : {}),
    };
  }
  return result;
}

export async function createGeminiResponse(response: Response): Promise<Response> {
  if (!response.ok) {
    const raw = await response.text();
    let message = raw;
    try {
      const parsed = record(JSON.parse(raw));
      const nested = record(parsed?.error);
      if (typeof nested?.message === "string") message = nested.message;
    } catch { /* Keep the provider's plain-text diagnostic. */ }
    const headers = new Headers(response.headers);
    headers.set("content-type", "application/json; charset=utf-8");
    headers.set("cache-control", "no-store");
    return new Response(JSON.stringify({
      error: { code: response.status, status: response.status >= 500 ? "INTERNAL" : "INVALID_ARGUMENT", message },
    }), { status: response.status, headers });
  }

  if (response.headers.get("content-type")?.includes("text/event-stream")) {
    if (!response.body) return new Response(null, { status: response.status, headers: response.headers });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let buffer = "";
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        while (true) {
          const newline = buffer.indexOf("\n");
          if (newline >= 0) {
            const line = buffer.slice(0, newline).replace(/\r$/, "");
            buffer = buffer.slice(newline + 1);
            if (!line.startsWith("data:")) continue;
            const data = line.slice(5).trimStart();
            if (data === "[DONE]") { controller.close(); await reader.cancel().catch(() => undefined); return; }
            try {
              const parsed = JSON.parse(data);
              controller.enqueue(encoder.encode("data: " + JSON.stringify(geminiChunkFromChat(parsed)) + "\n\n"));
            } catch { /* Ignore malformed intermediary frames. */ }
            return;
          }
          const next = await reader.read();
          if (next.done) {
            buffer += decoder.decode();
            if (!buffer.trim()) { controller.close(); return; }
            const tail = buffer.trim();
            buffer = "";
            if (tail.startsWith("data:")) {
              const data = tail.slice(5).trimStart();
              if (data !== "[DONE]") {
                try { controller.enqueue(encoder.encode("data: " + JSON.stringify(geminiChunkFromChat(JSON.parse(data))) + "\n\n")); } catch { /* Ignore malformed tail. */ }
              }
            }
            controller.close();
            return;
          }
          buffer += decoder.decode(next.value, { stream: true });
        }
      },
      async cancel(reason) { await reader.cancel(reason); },
    });
    const headers = new Headers(response.headers);
    headers.set("content-type", "text/event-stream; charset=utf-8");
    return new Response(stream, { status: response.status, headers });
  }

  const raw = await response.json();
  const headers = new Headers(response.headers);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  return new Response(JSON.stringify(geminiResponseFromChat(raw)), {
    status: response.status,
    headers,
  });
}
