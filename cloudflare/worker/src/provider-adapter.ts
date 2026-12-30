/** Worker adapter identity is deliberately separate from upstream platform identity. */
export type ProviderAdapterConfig = Record<string, unknown>;
export const OPENAI_COMPATIBLE_PROVIDER_PLATFORMS = {
  groq: { name: "Groq", baseUrl: "https://api.groq.com/openai/v1" },
  cerebras: { name: "Cerebras", baseUrl: "https://api.cerebras.ai/v1" },
  bai: { name: "B.AI", baseUrl: "https://api.b.ai/v1" },
  anyapi: { name: "AnyAPI", baseUrl: "https://api.anyapi.ai/v1" },
  powertokens: { name: "PowerTokens", baseUrl: "https://api.powertokens.ai/v1" },
  mistral: { name: "Mistral", baseUrl: "https://api.mistral.ai/v1" },
  kilo: { name: "Kilo Gateway", baseUrl: "https://api.kilo.ai/api/gateway/v1" },
  ovh: { name: "OVH AI Endpoints", baseUrl: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1" },
} as const;
export type OpenAICompatibleProviderPlatform = keyof typeof OPENAI_COMPATIBLE_PROVIDER_PLATFORMS;
export type SupportedProviderPlatform = "custom" | OpenAICompatibleProviderPlatform;
export type ProviderAdapterSelection = {
  platformId: SupportedProviderPlatform;
  adapterType: "openai_compatible";
  config: ProviderAdapterConfig;
  configJson: string;
};
export type ProviderAdapterSelectionResult =
  | { ok: true; value: ProviderAdapterSelection }
  | { ok: false; message: string; code: "unsupported_provider_adapter" | "invalid_adapter_config" };

export function parseProviderAdapterSelection(input: {
  platformId?: unknown; adapterType?: unknown; config?: unknown;
}): ProviderAdapterSelectionResult {
  const platformId = input.platformId === undefined ? "custom" : input.platformId;
  if (platformId !== "custom" && !(typeof platformId === "string" && Object.hasOwn(OPENAI_COMPATIBLE_PROVIDER_PLATFORMS, platformId))) {
    return { ok: false, code: "unsupported_provider_adapter", message: "This provider platform does not yet have a Worker adapter" };
  }
  if (input.adapterType !== undefined && input.adapterType !== "openai_compatible") {
    return { ok: false, code: "unsupported_provider_adapter", message: "Unsupported adapter_type" };
  }
  const config = input.config === undefined ? {} : input.config;
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    return { ok: false, code: "invalid_adapter_config", message: "adapter_config must be a JSON object" };
  }
  let configJson: string;
  try { configJson = JSON.stringify(config); }
  catch { return { ok: false, code: "invalid_adapter_config", message: "adapter_config must be JSON serializable" }; }
  if (configJson.length > 16_384) {
    return { ok: false, code: "invalid_adapter_config", message: "adapter_config must be 16 KiB or smaller" };
  }
  return {
    ok: true,
    value: { platformId: platformId as SupportedProviderPlatform, adapterType: "openai_compatible", config: config as ProviderAdapterConfig, configJson },
  };
}
export function isSupportedProviderAdapter(platformId: unknown, adapterType: unknown): boolean {
  return adapterType === "openai_compatible" && (
    platformId === "custom" || typeof platformId === "string" && Object.hasOwn(OPENAI_COMPATIBLE_PROVIDER_PLATFORMS, platformId)
  );
}
export function isCanonicalProviderBaseUrl(platformId: SupportedProviderPlatform, baseUrl: string): boolean {
  if (platformId === "custom") return true;
  return baseUrl.replace(/\/+$/, "") === OPENAI_COMPATIBLE_PROVIDER_PLATFORMS[platformId].baseUrl;
}
