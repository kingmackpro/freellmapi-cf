/**
 * Compatibility bridge for the legacy OpenAI Completions API.
 *
 * It intentionally supports the portable prompt-to-chat subset. Features that
 * cannot be represented faithfully by a chat request (suffix insertion,
 * multi-prompt batching, best_of, echo and token logprobs) are rejected rather
 * than silently approximated.
 */
export type LegacyCompletionBody = Record<string, unknown> & {
  model?: unknown;
  prompt?: unknown;
};

const CHAT_FIELDS = [
  "max_tokens", "temperature", "top_p", "n", "stream", "stream_options",
  "stop", "presence_penalty", "frequency_penalty", "logit_bias", "user", "seed",
] as const;

export function buildChatBodyFromLegacyCompletion(
  input: LegacyCompletionBody,
): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("Completion body must be a JSON object");
  }
  if (typeof input.model !== "string" || !input.model.trim()) {
    throw new TypeError("The model field is required");
  }
  let prompt: string;
  if (typeof input.prompt === "string") {
    prompt = input.prompt;
  } else if (Array.isArray(input.prompt) && input.prompt.length === 1 && typeof input.prompt[0] === "string") {
    prompt = input.prompt[0];
  } else {
    throw new TypeError("This compatibility route supports one string prompt per request");
  }
  if (input.suffix !== undefined && input.suffix !== null) {
    throw new TypeError("The suffix option is not supported by the chat compatibility route");
  }
  if (input.best_of !== undefined && Number(input.best_of) > 1) {
    throw new TypeError("best_of greater than 1 is not supported by the chat compatibility route");
  }
  if (input.echo === true) {
    throw new TypeError("echo is not supported by the chat compatibility route");
  }
  if (input.logprobs !== undefined && input.logprobs !== null && Number(input.logprobs) > 0) {
    throw new TypeError("Token logprobs are not supported by the chat compatibility route");
  }

  const output: Record<string, unknown> = {
    model: input.model,
    messages: [{ role: "user", content: prompt }],
  };
  for (const field of CHAT_FIELDS) {
    if (input[field] !== undefined) output[field] = input[field];
  }
  return output;
}

export function legacyCompletionFromChatResponse(body: unknown): unknown {
  if (!body || typeof body !== "object") return body;
  const source = body as Record<string, unknown>;
  const choices = Array.isArray(source.choices) ? source.choices : [];
  return {
    id: source.id,
    object: "text_completion",
    created: source.created,
    model: source.model,
    choices: choices.map((raw) => {
      const choice = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
      const message = choice.message && typeof choice.message === "object"
        ? choice.message as Record<string, unknown> : {};
      const text = typeof message.content === "string" ? message.content : "";
      const reason = choice.finish_reason === "tool_calls" ? "stop" : choice.finish_reason;
      return {
        text,
        index: choice.index ?? 0,
        logprobs: null,
        finish_reason: reason ?? null,
      };
    }),
    ...(source.usage !== undefined ? { usage: source.usage } : {}),
  };
}

function legacyChunkFromChat(raw: unknown): unknown {
  if (!raw || typeof raw !== "object") return raw;
  const source = raw as Record<string, unknown>;
  const choices = Array.isArray(source.choices) ? source.choices : [];
  return {
    id: source.id,
    object: "text_completion",
    created: source.created,
    model: source.model,
    choices: choices.map((rawChoice) => {
      const choice = rawChoice && typeof rawChoice === "object" ? rawChoice as Record<string, unknown> : {};
      const delta = choice.delta && typeof choice.delta === "object"
        ? choice.delta as Record<string, unknown> : {};
      const reason = choice.finish_reason === "tool_calls" ? "stop" : choice.finish_reason;
      return {
        text: typeof delta.content === "string" ? delta.content : "",
        index: choice.index ?? 0,
        logprobs: null,
        finish_reason: reason ?? null,
      };
    }),
    ...(source.usage !== undefined ? { usage: source.usage } : {}),
  };
}

/** Convert OpenAI chat SSE events into legacy text_completion SSE events. */
export function createLegacyCompletionStream(source: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  let ended = false;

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
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
            await reader.cancel().catch(() => undefined);
            return;
          }
          try {
            const parsed = JSON.parse(data);
            controller.enqueue(encoder.encode("data: " + JSON.stringify(legacyChunkFromChat(parsed)) + "\n\n"));
          } catch {
            // Preserve an unrecognized provider event rather than dropping it.
            controller.enqueue(encoder.encode(line + "\n\n"));
          }
          return;
        }

        if (ended) {
          if (buffer.trim()) {
            const tail = buffer;
            buffer = "";
            if (tail.startsWith("data:")) {
              const data = tail.slice(5).trimStart();
              if (data === "[DONE]") controller.enqueue(encoder.encode("data: [DONE]\n\n"));
              else {
                try {
                  controller.enqueue(encoder.encode("data: " + JSON.stringify(legacyChunkFromChat(JSON.parse(data))) + "\n\n"));
                } catch { controller.enqueue(encoder.encode(tail + "\n\n")); }
              }
            }
          }
          controller.close();
          return;
        }

        const result = await reader.read();
        if (result.done) {
          buffer += decoder.decode();
          ended = true;
        } else {
          buffer += decoder.decode(result.value, { stream: true });
        }
      }
    },
    async cancel(reason) {
      await reader.cancel(reason);
    },
  });
}

export async function createLegacyCompletionResponse(response: Response): Promise<Response> {
  if (!response.ok) return response;
  const headers = new Headers(response.headers);
  headers.set("cache-control", "no-store");
  if (headers.get("content-type")?.includes("text/event-stream")) {
    if (!response.body) return new Response(null, { status: response.status, headers });
    return new Response(createLegacyCompletionStream(response.body), {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
  const body = await response.json();
  return new Response(JSON.stringify(legacyCompletionFromChatResponse(body)), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
