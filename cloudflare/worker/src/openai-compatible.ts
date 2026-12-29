/**
 * OpenAI-compatible wire-contract helpers used by the hosted Worker.
 *
 * Keep these helpers deliberately transport-agnostic: provider-specific
 * authentication, endpoint validation and fallback policy live at the route
 * boundary, while the request/response contract is covered by golden tests.
 */

export type OpenAICompatibleRequest = Record<string, unknown> & {
  model?: unknown;
};

const SAFE_UPSTREAM_RESPONSE_HEADERS = [
  "content-type",
  "cache-control",
  "retry-after",
  "x-request-id",
  "request-id",
  "openai-processing-ms",
  "openai-version",
  "x-ratelimit-limit-requests",
  "x-ratelimit-remaining-requests",
  "x-ratelimit-reset-requests",
  "x-ratelimit-limit-tokens",
  "x-ratelimit-remaining-tokens",
  "x-ratelimit-reset-tokens",
] as const;

/**
 * Preserve the caller's OpenAI-compatible payload and rewrite only the model
 * identifier. This intentionally retains multimodal content parts, tool
 * schemas/calls, response_format, sampling extensions, stream_options and
 * provider-compatible extra fields rather than silently narrowing the schema.
 */
export function buildOpenAICompatibleRequest(
  input: OpenAICompatibleRequest,
  upstreamModel: string,
): OpenAICompatibleRequest {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("Chat completion body must be a JSON object");
  }
  if (typeof input.model !== "string" || !input.model.trim()) {
    throw new TypeError("The model field is required");
  }
  if (!upstreamModel.trim()) {
    throw new TypeError("The configured upstream model is empty");
  }
  return { ...input, model: upstreamModel };
}

/** Copy only useful, non-hop-by-hop response headers from the upstream. */
export function copyOpenAICompatibleResponseHeaders(source: Headers): Headers {
  const headers = new Headers();
  for (const name of SAFE_UPSTREAM_RESPONSE_HEADERS) {
    const value = source.get(name);
    if (value !== null) headers.set(name, value);
  }
  return headers;
}

/**
 * Rebuild a provider response without exposing hop-by-hop headers or cookies.
 * The body remains a stream; no JSON parsing or buffering occurs here.
 */
export function createOpenAICompatibleResponse(
  upstream: Response,
  providerName: string,
  upstreamModel: string,
  corsHeaders: Record<string, string>,
): Response {
  const headers = copyOpenAICompatibleResponseHeaders(upstream.headers);
  for (const [name, value] of Object.entries(corsHeaders)) headers.set(name, value);
  headers.set("cache-control", "no-store");
  headers.set("x-freellmapi-provider", providerName);
  headers.set("x-freellmapi-model", upstreamModel);
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers,
  });
}

/**
 * Statuses that should move to the next configured provider. Client/request
 * errors are returned immediately; transient overload, rate limiting and
 * gateway failures may succeed on another provider in the same alias pool.
 */
export function shouldFallbackToNextProvider(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500 && status <= 599;
}
