/**
 * Hosted Worker provider transport boundary.
 *
 * This intentionally supports public HTTPS endpoints only. Local/private
 * provider endpoints and user-configured HTTP/SOCKS proxies belong to a
 * separately authenticated local companion, not to a public Worker.
 */

export class ProviderTransportError extends Error {
  readonly code: "invalid_endpoint" | "timeout" | "redirect_blocked" | "upstream_fetch_failed";

  constructor(message: string, code: ProviderTransportError["code"]) {
    super(message);
    this.name = "ProviderTransportError";
    this.code = code;
  }
}

function isIpv4Literal(hostname: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname);
}

function isIpv6Literal(hostname: string): boolean {
  return hostname.startsWith("[") && hostname.endsWith("]");
}

function isBlockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (!host || host === "localhost" || host.endsWith(".localhost")) return true;
  if (host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".home.arpa")) return true;
  if (host === "metadata.google.internal" || host === "metadata" || host === "instance-data") return true;
  // IP literals are disallowed in hosted mode. This avoids accepting private,
  // loopback, link-local, metadata and ambiguous IPv6 forms without depending
  // on a DNS lookup that could differ from the address used by fetch().
  return isIpv4Literal(host) || isIpv6Literal(host);
}

/**
 * Validate and canonicalize a hosted provider base URL.
 * This is a conservative hostname policy, not a complete DNS-rebinding
 * defense; Cloudflare's connection-time egress controls remain authoritative.
 */
export function normalizeHostedProviderBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ProviderTransportError("Provider base URL must be a valid absolute URL", "invalid_endpoint");
  }

  if (url.protocol !== "https:") {
    throw new ProviderTransportError("Hosted provider endpoints must use HTTPS", "invalid_endpoint");
  }
  if (url.username || url.password) {
    throw new ProviderTransportError("Provider base URL must not contain embedded credentials", "invalid_endpoint");
  }
  if (url.search || url.hash) {
    throw new ProviderTransportError("Provider base URL must not contain a query string or fragment", "invalid_endpoint");
  }
  if (url.port && url.port !== "443") {
    throw new ProviderTransportError("Hosted provider endpoints must use the standard HTTPS port", "invalid_endpoint");
  }
  if (isBlockedHostname(url.hostname)) {
    throw new ProviderTransportError("Local, private, and IP-literal provider endpoints are not available in hosted mode", "invalid_endpoint");
  }

  url.hash = "";
  url.search = "";
  return url.toString().replace(/\/+$/, "");
}

/**
 * Fetch an upstream provider while bounding time-to-response-headers.
 * The downstream request signal remains active after headers so a client
 * disconnect can cancel an in-progress response stream. Redirects are rejected
 * rather than followed, preventing a validated public URL from redirecting to
 * an unvalidated private or metadata destination.
 */
export async function fetchProviderWithHeaderTimeout(
  input: RequestInfo | URL,
  init: RequestInit,
  timeoutMs = 30_000,
  stallTimeoutMs = 90_000,
): Promise<Response> {
  const controller = new AbortController();
  const signals = [controller.signal];
  if (init.signal) signals.push(init.signal);
  const signal = signals.length === 1 ? controller.signal : AbortSignal.any(signals);
  const timer = timeoutMs > 0 ? setTimeout(() => controller.abort("provider_header_timeout"), timeoutMs) : undefined;

  try {
    const response = await fetch(input, { ...init, signal, redirect: "manual" });
    if (timer !== undefined) clearTimeout(timer);

    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined);
      throw new ProviderTransportError("Provider redirects are disabled in hosted mode", "redirect_blocked");
    }
    if (!response.body || stallTimeoutMs <= 0) return response;

    // Wrap the upstream body so a stalled read aborts the upstream request.
    // The watchdog is armed only while a downstream pull is waiting, avoiding
    // false timeouts when the client applies backpressure between chunks.
    const reader = response.body.getReader();
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      async pull(streamController) {
        if (cancelled) return;
        let watchdog: ReturnType<typeof setTimeout> | undefined;
        try {
          const result = await Promise.race([
            reader.read(),
            new Promise<never>((_resolve, reject) => {
              watchdog = setTimeout(() => {
                controller.abort("provider_stream_stall");
                reject(new ProviderTransportError("Provider response stream stalled", "timeout"));
              }, stallTimeoutMs);
            }),
          ]);
          if (watchdog !== undefined) clearTimeout(watchdog);
          if (result.done) {
            cancelled = true;
            streamController.close();
            reader.releaseLock();
          } else {
            streamController.enqueue(result.value);
          }
        } catch (cause) {
          if (watchdog !== undefined) clearTimeout(watchdog);
          cancelled = true;
          await reader.cancel(cause).catch(() => undefined);
          try { reader.releaseLock(); } catch { /* reader may already be released */ }
          streamController.error(cause);
        }
      },
      async cancel(reason) {
        cancelled = true;
        controller.abort("downstream_cancelled");
        await reader.cancel(reason).catch(() => undefined);
        try { reader.releaseLock(); } catch { /* reader may already be released */ }
      },
    });
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  } catch (cause) {
    if (timer !== undefined) clearTimeout(timer);
    if (cause instanceof ProviderTransportError) throw cause;
    if (controller.signal.aborted && !init.signal?.aborted) {
      throw new ProviderTransportError("Provider did not return response headers before the timeout", "timeout");
    }
    throw new ProviderTransportError(
      cause instanceof Error ? cause.message : "Provider request failed",
      "upstream_fetch_failed",
    );
  }
}
