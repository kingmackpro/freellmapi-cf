/**
 * Small, Worker-native provider cooldown policy.
 *
 * The original router persists provider-specific backoff state. This module
 * extracts the wire-level Retry-After parsing and bounded fallback delay so
 * the D1 route layer can persist a cooldown per configured provider credential.
 */
export const MAX_PROVIDER_COOLDOWN_MS = 24 * 60 * 60 * 1000;

export function parseProviderRetryAfterMs(
  value: string | null | undefined,
  now = Date.now(),
): number | undefined {
  if (!value?.trim()) return undefined;
  const raw = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    return Math.min(Math.max(0, Math.ceil(Number(raw) * 1000)), MAX_PROVIDER_COOLDOWN_MS);
  }
  const timestamp = Date.parse(raw);
  if (!Number.isFinite(timestamp)) return undefined;
  return Math.min(Math.max(0, timestamp - now), MAX_PROVIDER_COOLDOWN_MS);
}

function findRetryDelay(value: unknown, depth = 0): number | undefined {
  if (depth > 6 || !value || typeof value !== "object") return undefined;
  if (Array.isArray(value)) {
    for (const child of value) {
      const found = findRetryDelay(child, depth + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const normalized = key.toLowerCase().replace(/[_-]/g, "");
    if (["retryafter", "retryafterseconds", "retrydelay"].includes(normalized)) {
      if (typeof child === "number" && Number.isFinite(child) && child >= 0) {
        return Math.min(Math.ceil(child * 1000), MAX_PROVIDER_COOLDOWN_MS);
      }
      if (typeof child === "string") {
        const text = child.trim();
        const seconds = /^(\d+(?:\.\d+)?)s$/.exec(text);
        if (seconds) return Math.min(Math.ceil(Number(seconds[1]) * 1000), MAX_PROVIDER_COOLDOWN_MS);
        if (/^\d+(?:\.\d+)?$/.test(text)) {
          return Math.min(Math.ceil(Number(text) * 1000), MAX_PROVIDER_COOLDOWN_MS);
        }
      }
    }
    const nested = findRetryDelay(child, depth + 1);
    if (nested !== undefined) return nested;
  }
  return undefined;
}

export function parseProviderRetryBody(body: unknown): number | undefined {
  return findRetryDelay(body);
}

/** A stated hint wins. Otherwise use a short bounded default based on status. */
export function providerCooldownMs(
  status: number,
  retryAfterHeader: string | null | undefined,
  errorBody: unknown,
  now = Date.now(),
): number {
  const stated = parseProviderRetryAfterMs(retryAfterHeader, now) ?? parseProviderRetryBody(errorBody);
  if (stated !== undefined) return stated;
  if (status === 429) return 30_000;
  if (status === 408 || status === 425) return 5_000;
  if (status >= 500 && status <= 599) return 10_000;
  return 0;
}
