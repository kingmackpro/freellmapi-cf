import { describe, expect, it } from "vitest";
import { inferQuotaPoolKey, parseProviderQuotaHeaders } from "../../../../cloudflare/worker/src/provider-quota.js";

describe("ported upstream provider quota behavior", () => {
  it("groups provider models into the upstream shared quota pools", () => {
    expect(inferQuotaPoolKey("groq", "llama-3.3-70b-versatile")).toBe("groq::account");
    expect(inferQuotaPoolKey("openrouter", "meta/llama:free")).toBe("openrouter::free");
    expect(inferQuotaPoolKey("openrouter", "openai/gpt-4.1")).toBe("openrouter::account");
    expect(inferQuotaPoolKey("electronhub", "some-model:free")).toBe("electronhub::daily-free");
    expect(inferQuotaPoolKey("electronhub", "some-paid-model")).toBe("electronhub::weekly-credit");
    expect(inferQuotaPoolKey("unknown-provider", "model-a")).toBe("unknown-provider::model-a");
  });

  it("parses provider duration reset headers such as Groq's compound durations", () => {
    const before = Date.now();
    const response = new Response(null, {
      status: 200,
      headers: {
        "x-ratelimit-limit-requests": "30",
        "x-ratelimit-remaining-requests": "12",
        "x-ratelimit-reset-requests": "2m59.56s",
      },
    });
    const [observation] = parseProviderQuotaHeaders("groq", response);
    expect(observation.metric).toBe("requests");
    expect(observation.limit).toBe(30);
    expect(observation.remaining).toBe(12);
    expect(Date.parse(observation.resetAt!)).toBeGreaterThanOrEqual(before + 179_000);
    expect(Date.parse(observation.resetAt!)).toBeLessThanOrEqual(Date.now() + 181_000);
  });

  it("does not turn an unparseable reset value into a fabricated date", () => {
    const response = new Response(null, {
      status: 200,
      headers: {
        "x-ratelimit-limit-requests": "30",
        "x-ratelimit-remaining-requests": "12",
        "x-ratelimit-reset-requests": "sometime later",
      },
    });
    const [observation] = parseProviderQuotaHeaders("groq", response);
    expect(observation.resetAt).toBeNull();
  });
});
