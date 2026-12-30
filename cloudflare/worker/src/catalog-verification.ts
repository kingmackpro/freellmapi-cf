/**
 * Verify the upstream FreeLLMAPI catalog signature in a Worker runtime.
 *
 * The signature is Ed25519 over the exact HTTP response bytes. Call this
 * before decoding/parsing JSON; never verify a re-serialized object.
 */
const PINNED_CATALOG_PUBLIC_KEY_SPKI_BASE64 =
  "MCowBQYDK2VwAyEAq9yv4+3EeyMHKsfVYBhkcz1lYgIXSUeHNnN6tNgYX3k=";

function decodeBase64(value: string): Uint8Array {
  // Reject whitespace and malformed alphabet/padding rather than accepting
  // browser atob's permissive input normalization.
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error("Invalid base64 catalog signature");
  }
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function ownedBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

/** Returns false for missing, malformed, or invalid signatures. */
export async function verifyCatalogSignature(
  exactResponseBytes: Uint8Array,
  signatureBase64: string | null,
  publicKeySpkiBase64 = PINNED_CATALOG_PUBLIC_KEY_SPKI_BASE64,
): Promise<boolean> {
  if (!signatureBase64) return false;

  try {
    const signature = decodeBase64(signatureBase64);
    if (signature.byteLength !== 64) return false;
    const spki = decodeBase64(publicKeySpkiBase64);
    const key = await crypto.subtle.importKey(
      "spki",
      ownedBuffer(spki),
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      { name: "Ed25519" },
      key,
      ownedBuffer(signature),
      ownedBuffer(exactResponseBytes),
    );
  } catch {
    return false;
  }
}

export interface VerifiedCatalogPreview {
  version: string;
  tier: "live" | "monthly";
  generatedAt: string | null;
  counts: {
    models: number;
    embeddings: number;
    transcriptionModels: number;
    videoModels: number;
    searchEngines: number;
    decisionModels: number;
    specialistTextModels: number;
    quirks: number;
  };
  etag: string | null;
  byteLength: number;
}

/**
 * Fetch and authenticate a catalog without applying it. This is intentionally
 * a read-only first stage: persistence is a separate migration/application
 * step and must never run before signature and complete-shape validation.
 */
export async function fetchVerifiedCatalogPreview(options: {
  baseUrl?: string;
  publicKeySpkiBase64?: string;
  fetcher?: typeof fetch;
} = {}): Promise<VerifiedCatalogPreview> {
  const baseUrl = (options.baseUrl ?? "https://api.freellmapi.co").replace(/\\/$/, "");
  const fetcher = options.fetcher ?? fetch;
  const response = await fetcher(baseUrl + "/v1/latest", {
    headers: { accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  if (response.status === 304) {
    throw new Error("Catalog is unchanged (HTTP 304); no new document to preview");
  }
  if (!response.ok) throw new Error("Catalog fetch failed with HTTP " + response.status);
  const declaredLength = Number(response.headers.get("content-length") ?? "0");
  if (declaredLength > 5 * 1024 * 1024) throw new Error("Catalog document exceeds 5 MiB limit");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > 5 * 1024 * 1024) throw new Error("Catalog document exceeds 5 MiB limit");
  const signature = response.headers.get("x-catalog-signature");
  if (!await verifyCatalogSignature(bytes, signature, options.publicKeySpkiBase64)) {
    throw new Error("Catalog signature is missing, malformed, or invalid");
  }
  let value: unknown;
  try { value = JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new Error("Signed catalog document contains invalid JSON"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Signed catalog document must be a JSON object");
  }
  const catalog = value as Record<string, unknown>;
  if (typeof catalog.version !== "string" || !catalog.version ||
      (catalog.tier !== "live" && catalog.tier !== "monthly") ||
      !Array.isArray(catalog.models) || !Array.isArray(catalog.quirks)) {
    throw new Error("Signed catalog document has an invalid required structure");
  }
  const count = (key: string) => Array.isArray(catalog[key]) ? (catalog[key] as unknown[]).length : 0;
  return {
    version: catalog.version,
    tier: catalog.tier,
    generatedAt: typeof catalog.generatedAt === "string" ? catalog.generatedAt : null,
    counts: {
      models: count("models"),
      embeddings: count("embeddings"),
      transcriptionModels: count("transcriptionModels"),
      videoModels: count("videoModels"),
      searchEngines: count("searchEngines"),
      decisionModels: count("decisionModels"),
      specialistTextModels: count("specialistTextModels"),
      quirks: count("quirks"),
    },
    etag: response.headers.get("etag"),
    byteLength: bytes.byteLength,
  };
}
