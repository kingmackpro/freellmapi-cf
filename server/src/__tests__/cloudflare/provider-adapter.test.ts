import { describe, expect, it } from "vitest";
import { isSupportedProviderAdapter, parseProviderAdapterSelection } from "../../../../cloudflare/worker/src/provider-adapter.js";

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

  it("does not let a caller claim an unported native platform", () => {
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
  it("routes only the currently implemented custom OpenAI-compatible adapter", () => {
    expect(isSupportedProviderAdapter("custom", "openai_compatible")).toBe(true);
    expect(isSupportedProviderAdapter("google", "openai_compatible")).toBe(false);
    expect(isSupportedProviderAdapter("custom", "google_native")).toBe(false);
    expect(isSupportedProviderAdapter(null, null)).toBe(false);
  });
});
