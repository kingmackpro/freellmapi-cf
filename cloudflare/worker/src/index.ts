export interface Env {
  DB: D1Database;
  ADMIN_TOKEN: string;
  CREDENTIAL_ENCRYPTION_KEY: string;
}

type ProviderRow = {
  id: number;
  name: string;
  base_url: string;
  model: string;
  api_key_enc: string;
  enabled: number;
  priority: number;
};

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };
const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type",
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...JSON_HEADERS, ...CORS_HEADERS },
  });
}

function error(message: string, status = 400, type = "invalid_request_error"): Response {
  return json({ error: { message, type } }, status);
}

function bearer(request: Request): string {
  return (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

async function encryptionKey(env: Env): Promise<CryptoKey> {
  const raw = base64ToBytes(env.CREDENTIAL_ENCRYPTION_KEY);
  if (raw.byteLength !== 32) throw new Error("CREDENTIAL_ENCRYPTION_KEY must be base64-encoded 32-byte key material");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function encryptSecret(env: Env, secret: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await encryptionKey(env),
    new TextEncoder().encode(secret),
  );
  const combined = new Uint8Array(iv.length + ciphertext.byteLength);
  combined.set(iv);
  combined.set(new Uint8Array(ciphertext), iv.length);
  return btoa(String.fromCharCode(...combined));
}

async function decryptSecret(env: Env, encrypted: string): Promise<string> {
  const bytes = base64ToBytes(encrypted);
  const iv = bytes.slice(0, 12);
  const ciphertext = bytes.slice(12);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv },
    await encryptionKey(env),
    ciphertext,
  );
  return new TextDecoder().decode(plaintext);
}

async function requireClient(request: Request, env: Env): Promise<boolean> {
  const token = bearer(request);
  if (!token) return false;
  const hash = await sha256(token);
  const row = await env.DB.prepare(
    "SELECT id FROM client_keys WHERE key_hash = ? AND enabled = 1",
  ).bind(hash).first();
  return !!row;
}

async function requireAdmin(request: Request, env: Env): Promise<boolean> {
  const supplied = bearer(request);
  if (!supplied || !env.ADMIN_TOKEN) return false;
  const [a, b] = await Promise.all([sha256(supplied), sha256(env.ADMIN_TOKEN)]);
  return equalBytes(new TextEncoder().encode(a), new TextEncoder().encode(b));
}

function normalizeBaseUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
    throw new Error("Provider base_url must use HTTPS");
  }
  return url.toString().replace(/\/+$/, "");
}

async function listModels(env: Env): Promise<Response> {
  const { results } = await env.DB.prepare(
    "SELECT model_alias AS id, 'model' AS object, name AS owned_by FROM providers WHERE enabled = 1 ORDER BY priority ASC, id ASC",
  ).all();
  return json({ object: "list", data: results });
}

async function chatCompletions(request: Request, env: Env): Promise<Response> {
  if (!(await requireClient(request, env))) {
    return error("Invalid or missing API key", 401, "authentication_error");
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json() as Record<string, unknown>;
  } catch {
    return error("Request body must be valid JSON");
  }
  if (typeof body.model !== "string" || !body.model.trim()) {
    return error("The model field is required");
  }

  const { results } = await env.DB.prepare(
    "SELECT id, name, base_url, model, model_alias, api_key_enc, enabled, priority FROM providers WHERE enabled = 1 AND model_alias = ? ORDER BY priority ASC, id ASC",
  ).bind(body.model).all<ProviderRow & { model_alias: string }>();

  if (!results.length) {
    return error(`Model '${body.model}' is not configured`, 404, "model_not_found");
  }

  const failures: string[] = [];
  for (const provider of results) {
    try {
      const apiKey = await decryptSecret(env, provider.api_key_enc);
      const url = `${normalizeBaseUrl(provider.base_url)}/chat/completions`;
      const upstreamBody = { ...body, model: provider.model };
      const upstream = await fetch(url, {
        method: "POST",
        headers: {
          "authorization": `Bearer ${apiKey}`,
          "content-type": "application/json",
          "accept": request.headers.get("accept") || "application/json",
        },
        body: JSON.stringify(upstreamBody),
      });

      if (upstream.ok) {
        const headers = new Headers(CORS_HEADERS);
        headers.set("content-type", upstream.headers.get("content-type") || "application/json");
        headers.set("cache-control", "no-store");
        headers.set("x-freellmapi-provider", provider.name);
        headers.set("x-freellmapi-model", provider.model);
        return new Response(upstream.body, { status: upstream.status, headers });
      }

      const detail = (await upstream.text()).slice(0, 500);
      failures.push(`${provider.name}: HTTP ${upstream.status} ${detail}`);
      if (upstream.status < 500 && upstream.status !== 429) {
        return new Response(detail, {
          status: upstream.status,
          headers: { ...CORS_HEADERS, "content-type": upstream.headers.get("content-type") || "application/json" },
        });
      }
    } catch (cause) {
      failures.push(`${provider.name}: ${cause instanceof Error ? cause.message : "request failed"}`);
    }
  }

  return json({
    error: {
      message: "All configured providers failed",
      type: "upstream_error",
      details: failures,
    },
  }, 502);
}

async function adminRoute(request: Request, env: Env, url: URL): Promise<Response> {
  if (!(await requireAdmin(request, env))) return error("Admin authentication required", 401, "authentication_error");

  if (url.pathname === "/admin/providers" && request.method === "GET") {
    const { results } = await env.DB.prepare(
      "SELECT id, name, base_url, model, model_alias, enabled, priority FROM providers ORDER BY priority, id",
    ).all();
    return json({ data: results });
  }

  if (url.pathname === "/admin/providers" && request.method === "POST") {
    let input: Record<string, unknown>;
    try { input = await request.json() as Record<string, unknown>; }
    catch { return error("Request body must be valid JSON"); }

    const { name, base_url, model, model_alias, api_key } = input;
    if (![name, base_url, model, model_alias, api_key].every((v) => typeof v === "string" && v.trim())) {
      return error("name, base_url, model, model_alias and api_key are required");
    }

    try {
      const normalizedUrl = normalizeBaseUrl(base_url as string);
      const encrypted = await encryptSecret(env, api_key as string);
      const priority = Number.isInteger(input.priority) ? Number(input.priority) : 100;
      const result = await env.DB.prepare(
        "INSERT INTO providers (name, base_url, model, model_alias, api_key_enc, enabled, priority) VALUES (?, ?, ?, ?, ?, 1, ?)",
      ).bind(name, normalizedUrl, model, model_alias, encrypted, priority).run();
      return json({ success: true, id: result.meta.last_row_id }, 201);
    } catch (cause) {
      return error(cause instanceof Error ? cause.message : "Could not save provider");
    }
  }

  const providerMatch = url.pathname.match(/^\/admin\/providers\/(\d+)$/);
  if (providerMatch && request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM providers WHERE id = ?").bind(Number(providerMatch[1])).run();
    return json({ success: true });
  }
  if (providerMatch && request.method === "PATCH") {
    let input: Record<string, unknown>;
    try { input = await request.json() as Record<string, unknown>; }
    catch { return error("Request body must be valid JSON"); }
    if (typeof input.enabled !== "boolean") return error("enabled must be a boolean");
    await env.DB.prepare("UPDATE providers SET enabled = ? WHERE id = ?")
      .bind(input.enabled ? 1 : 0, Number(providerMatch[1])).run();
    return json({ success: true });
  }

  if (url.pathname === "/admin/api-keys" && request.method === "POST") {
    const key = `freellmapi-${[...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
    const hash = await sha256(key);
    let label = "API key";
    try {
      const input = await request.json() as { label?: unknown };
      if (typeof input.label === "string" && input.label.trim()) label = input.label.trim().slice(0, 100);
    } catch {
      return error("Request body must be valid JSON");
    }
    await env.DB.prepare("INSERT INTO client_keys (key_hash, label, enabled) VALUES (?, ?, 1)")
      .bind(hash, label).run();
    return json({ success: true, key, warning: "Copy this key now. It cannot be retrieved later." }, 201);
  }

  return error("Admin route not found", 404);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
    if (url.pathname === "/health" && request.method === "GET") {
      return json({ status: "ok", service: "freellmapi-cloudflare" });
    }
    if (url.pathname === "/v1/models" && request.method === "GET") {
      if (!(await requireClient(request, env))) return error("Invalid or missing API key", 401, "authentication_error");
      return listModels(env);
    }
    if (url.pathname === "/v1/chat/completions" && request.method === "POST") {
      return chatCompletions(request, env);
    }
    if (url.pathname.startsWith("/admin/")) return adminRoute(request, env, url);
    return error("Not found", 404, "not_found_error");
  },
};
