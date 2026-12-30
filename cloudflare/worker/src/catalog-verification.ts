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
