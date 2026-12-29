/** Worker adapter identity is deliberately separate from upstream platform identity. */
export type ProviderAdapterConfig = Record<string, unknown>;

export type ProviderAdapterSelection = {
  platformId: "custom";
  adapterType: "openai_compatible";
  config: ProviderAdapterConfig;
  configJson: string;
};

export type ProviderAdapterSelectionResult =
  | { ok: true; value: ProviderAdapterSelection }
  | { ok: false; message: string; code: "unsupported_provider_adapter" | "invalid_adapter_config" };

/** Parse only the adapter combination currently implemented by the Worker. */
export function parseProviderAdapterSelection(input: {
  platformId?: unknown;
  adapterType?: unknown;
  config?: unknown;
}): ProviderAdapterSelectionResult {
  if (input.platformId !== undefined && input.platformId !== "custom") {
    return {
      ok: false,
      code: "unsupported_provider_adapter",
      message: "Only custom OpenAI-compatible providers can be created through this endpoint; native adapters are not yet enabled",
    };
  }
  if (input.adapterType !== undefined && input.adapterType !== "openai_compatible") {
    return { ok: false, code: "unsupported_provider_adapter", message: "Unsupported adapter_type" };
  }

  const config = input.config === undefined ? {} : input.config;
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    return { ok: false, code: "invalid_adapter_config", message: "adapter_config must be a JSON object" };
  }

  let configJson: string;
  try {
    configJson = JSON.stringify(config);
  } catch {
    return { ok: false, code: "invalid_adapter_config", message: "adapter_config must be JSON serializable" };
  }
  if (configJson.length > 16_384) {
    return { ok: false, code: "invalid_adapter_config", message: "adapter_config must be 16 KiB or smaller" };
  }

  return {
    ok: true,
    value: { platformId: "custom", adapterType: "openai_compatible", config: config as ProviderAdapterConfig, configJson },
  };
}

/** Runtime dispatch guard: never send an unported native platform to generic transport. */
export function isSupportedProviderAdapter(platformId: unknown, adapterType: unknown): boolean {
  return platformId === "custom" && adapterType === "openai_compatible";
}
