import { describe, expect, it } from "vitest";
import { verifyCatalogSignature } from "../../../../cloudflare/worker/src/catalog-verification.js";

function base64(bytes: ArrayBuffer): string {
  return Buffer.from(bytes).toString("base64");
}

describe("Worker catalog signature verification", () => {
  it("accepts an Ed25519 signature over the exact payload bytes", async () => {
    const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    const payload = new TextEncoder().encode('{"version":"2026.12.30","models":[]}');
    const signature = await crypto.subtle.sign("Ed25519", pair.privateKey, payload);
    const publicKey = base64(await crypto.subtle.exportKey("spki", pair.publicKey));
    expect(await verifyCatalogSignature(payload, base64(signature), publicKey)).toBe(true);
  });

  it("rejects a modified payload and a signature from another key", async () => {
    const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    const other = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    const payload = new TextEncoder().encode('{"version":"2026.12.30"}');
    const signature = await crypto.subtle.sign("Ed25519", pair.privateKey, payload);
    const publicKey = base64(await crypto.subtle.exportKey("spki", pair.publicKey));
    const wrongPublicKey = base64(await crypto.subtle.exportKey("spki", other.publicKey));
    const modified = new TextEncoder().encode('{"version":"2026.12.31"}');

    expect(await verifyCatalogSignature(modified, base64(signature), publicKey)).toBe(false);
    expect(await verifyCatalogSignature(payload, base64(signature), wrongPublicKey)).toBe(false);
  });

  it("rejects missing, malformed, and incorrectly sized signatures", async () => {
    const payload = new TextEncoder().encode("{}");
    expect(await verifyCatalogSignature(payload, null)).toBe(false);
    expect(await verifyCatalogSignature(payload, "not base64")).toBe(false);
    expect(await verifyCatalogSignature(payload, Buffer.alloc(63).toString("base64"))).toBe(false);
  });
});
