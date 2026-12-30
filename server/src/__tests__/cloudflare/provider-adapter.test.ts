import { describe, expect, it } from "vitest";
import { isCanonicalProviderBaseUrl, isSupportedProviderAdapter, parseProviderAdapterSelection } from "../../../../cloudflare/worker/src/provider-adapter.js";

describe("Worker provider adapter selection", () => {
  it("defaults existing MVP creation to custom OpenAI-compatible", () => {
    expect(parseProviderAdapterSelection({})).toEqual({
      ok: true,
      value: {
        platformId: "custom",
        adapterType: "openai_compatible",
        config: {},
        configJson: "{}",
      },
    });
  });

  it("accepts an explicit custom OpenAI-compatible identity", () => {
    const result = parseProviderAdapterSelection({
      platformId: "custom",
      adapterType: "openai_compatible",
      config: { timeoutMs: 12_000, extraHeaders: { "x-client": "demo" } },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.configJson).toBe('{"timeoutMs":12000,"extraHeaders":{"x-client":"demo"}}');
    }
  });

  it("accepts only the registered OpenAI-compatible native platform batch", () => {
    for (const platformId of ["groq", "cerebras", "bai", "anyapi", "powertokens", "mistral", "kilo", "ovh", "huggingface", "ollama", "llm7", "opencode", "agnes", "reka", "siliconflow", "bazaarlink", "ainative", "aion", "requesty", "nara", "sealion", "orcarouter", "unorouter", "qianfan", "volcengine", "longcat", "xfyun", "routeway", "navy", "xkiro", "cheapllm", "tokenreply", "radeon", "nvidia", "openrouter"]) {
      expect(parseProviderAdapterSelection({ platformId, adapterType: "openai_compatible" }))
        .toMatchObject({ ok: true, value: { platformId, adapterType: "openai_compatible" } });
    }
    expect(parseProviderAdapterSelection({ platformId: "google" }))
      .toMatchObject({ ok: false, code: "unsupported_provider_adapter" });
    expect(parseProviderAdapterSelection({ platformId: null }))
      .toMatchObject({ ok: false, code: "unsupported_provider_adapter" });
  });

  it("does not let a caller select an unregistered adapter implementation", () => {
    expect(parseProviderAdapterSelection({ adapterType: "google_native" }))
      .toMatchObject({ ok: false, code: "unsupported_provider_adapter" });
  });

  it("requires adapter configuration to be a JSON object", () => {
    expect(parseProviderAdapterSelection({ config: [] }))
      .toMatchObject({ ok: false, code: "invalid_adapter_config" });
    expect(parseProviderAdapterSelection({ config: null }))
      .toMatchObject({ ok: false, code: "invalid_adapter_config" });
  });

  it("bounds adapter configuration size", () => {
    expect(parseProviderAdapterSelection({ config: { value: "x".repeat(17_000) } }))
      .toMatchObject({ ok: false, code: "invalid_adapter_config" });
  });
});

describe("Worker provider adapter dispatch guard", () => {
  it("routes only registered OpenAI-compatible platforms", () => {
    for (const platformId of ["custom", "groq", "cerebras", "bai", "anyapi", "powertokens", "mistral", "kilo", "ovh"]) {
      expect(isSupportedProviderAdapter(platformId, "openai_compatible")).toBe(true);
    }
    expect(isSupportedProviderAdapter("google", "openai_compatible")).toBe(false);
    expect(isSupportedProviderAdapter("toString", "openai_compatible")).toBe(false);
    expect(isSupportedProviderAdapter("custom", "google_native")).toBe(false);
    expect(isSupportedProviderAdapter(null, null)).toBe(false);
  });

  it("requires built-in platforms to use their canonical HTTPS endpoint", () => {
    expect(isCanonicalProviderBaseUrl("groq", "https://api.groq.com/openai/v1")).toBe(true);
    expect(isCanonicalProviderBaseUrl("mistral", "https://api.mistral.ai/v1/")).toBe(true);
    expect(isCanonicalProviderBaseUrl("kilo", "https://api.kilo.ai/api/gateway/v1")).toBe(true);
    expect(isCanonicalProviderBaseUrl("ovh", "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1")).toBe(true);
    expect(isCanonicalProviderBaseUrl("groq", "https://attacker.example/v1")).toBe(false);
    expect(isCanonicalProviderBaseUrl("custom", "https://custom.example/v1")).toBe(true);
  });
});
