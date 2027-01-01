import { DASHBOARD_HTML } from "./dashboard.js";
import { fetchProviderWithHeaderTimeout, normalizeHostedProviderBaseUrl } from "./provider-transport.js";
import { buildOpenAICompatibleRequest, createOpenAICompatibleResponse, shouldFallbackToNextProvider } from "./openai-compatible.js";
import { providerCooldownMs } from "./provider-cooldown.js";
import { OPENAI_COMPATIBLE_PROVIDER_PLATFORMS, isCanonicalProviderBaseUrl, isSupportedProviderAdapter, parseProviderAdapterSelection } from "./provider-adapter.js";
import { buildChatBodyFromLegacyCompletion, createLegacyCompletionResponse } from "./legacy-completions.js";
import { buildChatBodyFromGemini, createGeminiResponse } from "./gemini-compat.js";
import { buildChatBodyFromAnthropic, createAnthropicResponse } from "./anthropic-compat.js";
import { buildChatBodyFromOllama, createOllamaResponse } from "./ollama-compat.js";
import { buildChatBodyFromResponses, createResponsesResponse } from "./responses-compat.js";
import { fetchVerifiedCatalogPreview } from "./catalog-verification.js";
import { recordProviderQuota, providerQuotaBlocked } from "./provider-quota.js";
import { recordRequest, handleAnalytics } from "./analytics.js";

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  ADMIN_TOKEN?: string;
  CREDENTIAL_ENCRYPTION_KEY?: string;
  /** One-time code required for public first-run account creation. */
  SETUP_CODE?: string;
  CLIENT_RPM_LIMIT?: string;
  CATALOG_BASE_URL?: string;
  CATALOG_PUBLIC_KEY_SPKI?: string;
}

type ProviderRow = {
  id: number;
  name: string;
  base_url: string;
  model: string;
  api_key_enc: string;
  enabled: number;
  priority: number;
  platform_id: string;
  adapter_type: string;
  adapter_config_json: string;
};

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };
const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, x-api-key, x-goog-api-key, anthropic-version, anthropic-beta",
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
  let encoded = env.CREDENTIAL_ENCRYPTION_KEY;
  if (!encoded) {
    const stored = await env.DB.prepare("SELECT value FROM system_secrets WHERE name = 'credential_key'").first<{ value: string }>();
    encoded = stored?.value;
  }
  if (!encoded) throw new Error("Encryption key is not initialized. Complete dashboard setup first.");
  const raw = base64ToBytes(encoded);
  if (raw.byteLength !== 32) throw new Error("Encryption key must contain 32 bytes");
  // Copy into an owned ArrayBuffer: modern TypeScript DOM definitions no longer
  // accept Uint8Array<ArrayBufferLike> as a WebCrypto BufferSource.
  const rawBuffer = new ArrayBuffer(raw.byteLength);
  new Uint8Array(rawBuffer).set(raw);
  return crypto.subtle.importKey("raw", rawBuffer, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function encryptSecret(env: Env, secret: string): Promise<string> {
  const ivBytes = crypto.getRandomValues(new Uint8Array(12));
  const iv = new ArrayBuffer(ivBytes.byteLength);
  new Uint8Array(iv).set(ivBytes);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await encryptionKey(env),
    new TextEncoder().encode(secret),
  );
  const combined = new Uint8Array(ivBytes.length + ciphertext.byteLength);
  combined.set(ivBytes);
  combined.set(new Uint8Array(ciphertext), ivBytes.length);
  return btoa(String.fromCharCode(...combined));
}

async function decryptSecret(env: Env, encrypted: string): Promise<string> {
  const bytes = base64ToBytes(encrypted);
  const ivBytes = bytes.slice(0, 12);
  const ciphertextBytes = bytes.slice(12);
  const iv = new ArrayBuffer(ivBytes.byteLength);
  new Uint8Array(iv).set(ivBytes);
  const ciphertext = new ArrayBuffer(ciphertextBytes.byteLength);
  new Uint8Array(ciphertext).set(ciphertextBytes);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv },
    await encryptionKey(env),
    ciphertext,
  );
  return new TextDecoder().decode(plaintext);
}

async function requireClientToken(token: string, env: Env): Promise<boolean> {
  if (!token) return false;
  const hash = await sha256(token);
  const row = await env.DB.prepare(
    "SELECT id FROM client_keys WHERE key_hash = ? AND enabled = 1",
  ).bind(hash).first();
  return !!row;
}

const CLIENT_RATE_WINDOW_MS = 60_000;
const DEFAULT_CLIENT_RPM_LIMIT = 120;

async function consumeClientApiRequest(token: string, env: Env): Promise<Response | null> {
  const saved = await env.DB.prepare("SELECT value FROM worker_settings WHERE name='proxy_rate_limit_rpm'").first<{value:string}>();
  const configured = Number(env.CLIENT_RPM_LIMIT);
  const defaultLimit = Number.isSafeInteger(configured) && configured >= 1 && configured <= 10_000
    ? configured
    : DEFAULT_CLIENT_RPM_LIMIT;
  const limit = saved ? Number(saved.value) : defaultLimit;
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > 1_000_000 || limit === 0) return null;
  const now = Date.now();
  const keyHash = await sha256("client-api-rate:" + token);
  const row = await env.DB.prepare(`
    INSERT INTO client_api_rate_limits (key_hash, window_started_at, request_count)
    VALUES (?, ?, 1)
    ON CONFLICT(key_hash) DO UPDATE SET
      request_count = CASE
        WHEN client_api_rate_limits.window_started_at <= ? THEN 1
        ELSE client_api_rate_limits.request_count + 1
      END,
      window_started_at = CASE
        WHEN client_api_rate_limits.window_started_at <= ? THEN ?
        ELSE client_api_rate_limits.window_started_at
      END
    RETURNING window_started_at, request_count
  `).bind(
    keyHash,
    now,
    now - CLIENT_RATE_WINDOW_MS,
    now - CLIENT_RATE_WINDOW_MS,
    now,
  ).first<{ window_started_at: number; request_count: number }>();
  if (!row || row.request_count <= limit) return null;
  const retryAfter = Math.max(1, Math.ceil((row.window_started_at + CLIENT_RATE_WINDOW_MS - now) / 1000));
  return new Response(JSON.stringify({
    error: { message: "API key request rate limit exceeded", type: "rate_limit_error" },
  }), {
    status: 429,
    headers: { ...JSON_HEADERS, ...CORS_HEADERS, "retry-after": String(retryAfter), "cache-control": "no-store" },
  });
}

async function requireClient(request: Request, env: Env): Promise<boolean> {
  return requireClientToken(bearer(request), env);
}

function cookieValue(request: Request, name: string): string | null {
  const cookies = request.headers.get("cookie") || "";
  for (const part of cookies.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=") || null;
  }
  return null;
}

async function requireAdmin(request: Request, env: Env): Promise<boolean> {
  const supplied = bearer(request);
  if (supplied && env.ADMIN_TOKEN) {
    const [a, b] = await Promise.all([sha256(supplied), sha256(env.ADMIN_TOKEN)]);
    if (equalBytes(new TextEncoder().encode(a), new TextEncoder().encode(b))) return true;
  }
  // The original FreeLLMAPI dashboard sends its opaque session token as
  // Authorization: Bearer <token>. Keep cookie support temporarily for the
  // legacy /admin MVP while the original /api contract is being ported.
  const session = bearer(request) || cookieValue(request, "flc_session");
  if (!session) return false;
  const hash = await sha256(session);
  const row = await env.DB.prepare(
    "SELECT token_hash FROM dashboard_sessions WHERE token_hash = ? AND expires_at > ?",
  ).bind(hash, Date.now()).first();
  return !!row;
}

function randomToken(bytes = 32): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function passwordHash(password: string, salt: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const saltBuffer = new ArrayBuffer(salt.byteLength);
  new Uint8Array(saltBuffer).set(salt);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: saltBuffer, iterations: 100000, hash: "SHA-256" }, key, 256);
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function issueSession(env: Env, email: string | null = null, status = 200, success = false): Promise<Response> {
  const token = randomToken();
  const hash = await sha256(token);
  const now = Date.now();
  await env.DB.prepare("INSERT INTO dashboard_sessions (token_hash, expires_at, created_at) VALUES (?, ?, ?)")
    .bind(hash, now + 7 * 24 * 60 * 60 * 1000, now).run();
  // Return the token in JSON to match the original browser client's Bearer
  // token contract. The browser stores it and sends it on subsequent /api calls.
  return new Response(JSON.stringify({ ...(success ? { success: true } : {}), token, ...(email ? { email } : {}) }), {
    status,
    headers: { ...JSON_HEADERS, "cache-control": "no-store" },
  });
}

async function dashboardSessionTokenHash(request: Request, env: Env): Promise<string | null> {
  const token = bearer(request);
  if (!token) return null;
  const tokenHash = await sha256(token);
  const row = await env.DB.prepare(
    "SELECT token_hash FROM dashboard_sessions WHERE token_hash = ? AND expires_at > ?",
  ).bind(tokenHash, Date.now()).first();
  return row ? tokenHash : null;
}

function generatePasswordResetCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return [...bytes].map((byte) => alphabet[byte & 31]).join("");
}

function dashboardLoginRateLimitResponse(blockedUntil: number | null): Response | null {
  if (blockedUntil === null) return null;
  const retryAfter = Math.max(1, Math.ceil((blockedUntil - Date.now()) / 1000));
  return new Response(JSON.stringify({ error: { message: "Too many login attempts. Try again later.", type: "rate_limit_error" } }), {
    status: 429,
    headers: { ...JSON_HEADERS, ...CORS_HEADERS, "retry-after": String(retryAfter), "cache-control": "no-store" },
  });
}

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 5;
const LOGIN_LOCKOUT_MS = 15 * 60 * 1000;

/**
 * Atomically consume one login attempt in D1. Only a one-way digest of the
 * normalized account email is persisted; the raw address is never duplicated
 * in the rate-limit table. The sixth attempt in a 15-minute window is locked.
 */
async function consumeDashboardLoginAttempt(env: Env, email: string, maxAttempts = LOGIN_MAX_ATTEMPTS): Promise<{ blockedUntil: number | null }> {
  const now = Date.now();
  const emailHash = await sha256("dashboard-login:" + email.trim().toLowerCase());
  const row = await env.DB.prepare(`
    INSERT INTO dashboard_login_attempts (email_hash, window_started_at, attempts, blocked_until)
    VALUES (?, ?, 1, NULL)
    ON CONFLICT(email_hash) DO UPDATE SET
      attempts = CASE
        WHEN dashboard_login_attempts.window_started_at <= ? THEN 1
        ELSE dashboard_login_attempts.attempts + 1
      END,
      window_started_at = CASE
        WHEN dashboard_login_attempts.window_started_at <= ? THEN ?
        ELSE dashboard_login_attempts.window_started_at
      END,
      blocked_until = CASE
        WHEN dashboard_login_attempts.blocked_until > ? THEN dashboard_login_attempts.blocked_until
        WHEN (CASE
          WHEN dashboard_login_attempts.window_started_at <= ? THEN 1
          ELSE dashboard_login_attempts.attempts + 1
        END) > ? THEN ?
        ELSE NULL
      END
    RETURNING blocked_until
  `).bind(
    emailHash,
    now,
    now - LOGIN_WINDOW_MS,
    now - LOGIN_WINDOW_MS,
    now,
    now,
    now - LOGIN_WINDOW_MS,
    maxAttempts,
    now + LOGIN_LOCKOUT_MS,
  ).first<{ blocked_until: number | null }>();
  return { blockedUntil: row?.blocked_until && row.blocked_until > now ? row.blocked_until : null };
}

async function clearDashboardLoginAttempts(env: Env, email: string): Promise<void> {
  const emailHash = await sha256("dashboard-login:" + email.trim().toLowerCase());
  await env.DB.prepare("DELETE FROM dashboard_login_attempts WHERE email_hash = ?").bind(emailHash).run();
}


async function unifiedApiKey(env: Env): Promise<string> {
  const existing = await env.DB.prepare(
    "SELECT key_enc FROM client_keys WHERE is_unified = 1 AND enabled = 1 LIMIT 1",
  ).first<{ key_enc: string | null }>();
  if (existing?.key_enc) return decryptSecret(env, existing.key_enc);

  const key = `freellmapi-${[...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  const hash = await sha256(key);
  const encrypted = await encryptSecret(env, key);
  try {
    await env.DB.prepare(
      "INSERT INTO client_keys (key_hash, key_enc, label, enabled, is_unified) VALUES (?, ?, 'Unified API key', 1, 1)",
    ).bind(hash, encrypted).run();
    return key;
  } catch {
    // Another simultaneous first request may have created the unique unified row.
    const raced = await env.DB.prepare(
      "SELECT key_enc FROM client_keys WHERE is_unified = 1 AND enabled = 1 LIMIT 1",
    ).first<{ key_enc: string | null }>();
    if (raced?.key_enc) return decryptSecret(env, raced.key_enc);
    throw new Error("Could not initialize the unified API key");
  }
}

async function regenerateUnifiedApiKey(env: Env): Promise<string> {
  const key = `freellmapi-${[...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  const hash = await sha256(key);
  const encrypted = await encryptSecret(env, key);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM client_keys WHERE is_unified = 1"),
    env.DB.prepare("INSERT INTO client_keys (key_hash, key_enc, label, enabled, is_unified) VALUES (?, ?, 'Unified API key', 1, 1)").bind(hash, encrypted),
  ]);
  return key;
}

async function probeProviderKey(env: Env, row: {id:number;platform_id:string;key_enc:string}): Promise<{status:"healthy"|"invalid"|"rate_limited"|"error";httpStatus:number|null;latencyMs:number;message:string|null}> {
  const started=Date.now();
  const platform=row.platform_id as keyof typeof OPENAI_COMPATIBLE_PROVIDER_PLATFORMS;
  const config=OPENAI_COMPATIBLE_PROVIDER_PLATFORMS[platform];
  if(!config)return {status:"error",httpStatus:null,latencyMs:0,message:"No health-check adapter is available for this provider yet"};
  let key:string;
  try{key=await decryptSecret(env,row.key_enc);}catch{return {status:"error",httpStatus:null,latencyMs:Date.now()-started,message:"Could not decrypt stored credential"};}
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),10_000);
  try{
    const response=await fetch(config.baseUrl.replace(/\/+$/,"")+"/models",{
      method:"GET",headers:{authorization:"Bearer "+key,accept:"application/json"},signal:controller.signal,redirect:"error",
    });
    const latencyMs=Date.now()-started;
    if(response.status===401||response.status===403)return {status:"invalid",httpStatus:response.status,latencyMs,message:"Provider rejected the credential"};
    if(response.status===429)return {status:"rate_limited",httpStatus:429,latencyMs,message:"Provider rate-limited the health check"};
    if(response.ok)return {status:"healthy",httpStatus:response.status,latencyMs,message:null};
    return {status:"error",httpStatus:response.status,latencyMs,message:"Provider health endpoint returned HTTP "+response.status};
  }catch(cause){
    return {status:"error",httpStatus:null,latencyMs:Date.now()-started,message:cause instanceof Error&&cause.name==="AbortError"?"Provider health check timed out":"Provider health endpoint could not be reached"};
  }finally{clearTimeout(timer);}
}

async function bootstrapRoute(request: Request, env: Env, url: URL): Promise<Response | null> {
  if (url.pathname === "/api/auth/status" && request.method === "GET") {
    const admin = await env.DB.prepare("SELECT email FROM dashboard_admins WHERE id = 1").first<{ email: string | null }>();
    const authenticated = admin ? await requireAdmin(request, env) : false;
    return json({
      needsSetup: !admin,
      authenticated,
      email: authenticated ? admin?.email ?? null : null,
      desktop: false,
      ...(authenticated ? { authSource: "password", hasLocalPassword: true, reauthenticatedUntilMs: null } : {}),
    });
  }

  if (url.pathname === "/api/settings/api-key" && request.method === "GET") {
    if (!(await requireAdmin(request, env))) return error("Dashboard authentication required", 401, "authentication_error");
    try { return json({ apiKey: await unifiedApiKey(env) }); }
    catch (cause) { return error(cause instanceof Error ? cause.message : "Could not load unified API key", 500, "server_error"); }
  }
  if (url.pathname === "/api/settings/api-key/regenerate" && request.method === "POST") {
    if (!(await requireAdmin(request, env))) return error("Dashboard authentication required", 401, "authentication_error");
    try { return json({ apiKey: await regenerateUnifiedApiKey(env) }); }
    catch (cause) { return error(cause instanceof Error ? cause.message : "Could not regenerate unified API key", 500, "server_error"); }
  }

  if (url.pathname === "/api/settings/rate-limit" && (request.method === "GET" || request.method === "PUT")) {
    if (!(await requireAdmin(request, env))) return error("Dashboard authentication required", 401, "authentication_error");
    const configured = Number(env.CLIENT_RPM_LIMIT);
    const defaultRpm = Number.isSafeInteger(configured) && configured >= 1 && configured <= 10_000 ? configured : DEFAULT_CLIENT_RPM_LIMIT;
    if (request.method === "GET") {
      const saved = await env.DB.prepare("SELECT value FROM worker_settings WHERE name='proxy_rate_limit_rpm'").first<{value:string}>();
      return json({ rpm: saved ? Number(saved.value) : null, defaultRpm });
    }
    let body: { rpm?: unknown };
    try { body = await request.json() as {rpm?:unknown}; } catch { return error("Request body must be valid JSON"); }
    if (!(body.rpm === null || (typeof body.rpm === "number" && Number.isSafeInteger(body.rpm) && body.rpm >= 0 && body.rpm <= 1_000_000))) {
      return error("Enter a whole number from 0 to 1000000, or null to use the default.");
    }
    if (body.rpm === null) {
      await env.DB.prepare("DELETE FROM worker_settings WHERE name='proxy_rate_limit_rpm'").run();
    } else {
      await env.DB.prepare("INSERT INTO worker_settings(name,value) VALUES('proxy_rate_limit_rpm',?) ON CONFLICT(name) DO UPDATE SET value=excluded.value,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(String(body.rpm)).run();
    }
    return json({ rpm: body.rpm, defaultRpm });
  }
  if (url.pathname === "/api/auth/setup" && request.method === "POST") {
    const existing = await env.DB.prepare("SELECT id FROM dashboard_admins WHERE id = 1").first();
    if (existing) return error("Setup already completed. Use login instead.", 409, "setup_complete");
    let input: { email?: unknown; password?: unknown; setupCode?: unknown };
    try { input = await request.json() as { email?: unknown; password?: unknown; setupCode?: unknown }; } catch { return error("Invalid JSON"); }
    if (!env.SETUP_CODE) return error("Remote setup is disabled until the SETUP_CODE Worker secret is configured.", 503, "setup_unavailable");
    if (typeof input.setupCode !== "string" || input.setupCode.length !== env.SETUP_CODE.length || !equalBytes(new TextEncoder().encode(input.setupCode), new TextEncoder().encode(env.SETUP_CODE))) {
      return error("Enter the setup code configured by the server operator.", 403, "setup_code_required");
    }
    const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return error("A valid email is required");
    if (typeof input.password !== "string" || input.password.length < 8) return error("Password must be at least 8 characters");
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const saltText = btoa(String.fromCharCode(...salt));
    const hash = await passwordHash(input.password, salt);
    try {
      await env.DB.prepare("INSERT INTO dashboard_admins (id, email, password_salt, password_hash) VALUES (1, ?, ?, ?)")
        .bind(email, saltText, hash).run();
    } catch { return error("Setup was already claimed. Reload and sign in.", 409, "setup_complete"); }
    if (!env.CREDENTIAL_ENCRYPTION_KEY) {
      const existingKey = await env.DB.prepare("SELECT name FROM system_secrets WHERE name = 'credential_key'").first();
      if (!existingKey) {
        const key = crypto.getRandomValues(new Uint8Array(32));
        await env.DB.prepare("INSERT INTO system_secrets (name, value) VALUES ('credential_key', ?)").bind(btoa(String.fromCharCode(...key))).run();
      }
    }
    return issueSession(env, email, 201);
  }
  if (url.pathname === "/api/auth/login" && request.method === "POST") {
    let input: { email?: unknown; password?: unknown };
    try { input = await request.json() as { email?: unknown; password?: unknown }; } catch { return error("Invalid JSON"); }
    const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
    if (!email || typeof input.password !== "string") return error("Invalid email or password", 401, "authentication_error");
    const attempt = await consumeDashboardLoginAttempt(env, email);
    const limited = dashboardLoginRateLimitResponse(attempt.blockedUntil);
    if (limited) return limited;
    const admin = await env.DB.prepare("SELECT email, password_salt, password_hash FROM dashboard_admins WHERE id = 1")
      .first<{ email: string | null; password_salt: string; password_hash: string }>();
    if (!admin || email !== (admin.email || "")) return error("Invalid email or password", 401, "authentication_error");
    const candidate = await passwordHash(input.password, base64ToBytes(admin.password_salt));
    if (!equalBytes(new TextEncoder().encode(candidate), new TextEncoder().encode(admin.password_hash))) return error("Invalid email or password", 401, "authentication_error");
    await clearDashboardLoginAttempts(env, email);
    return issueSession(env, email);
  }
  if (url.pathname === "/api/auth/logout" && request.method === "POST") {
    const token = bearer(request);
    if (token) await env.DB.prepare("DELETE FROM dashboard_sessions WHERE token_hash = ?").bind(await sha256(token)).run();
    return json({ success: true }, 200);
  }
  if (url.pathname === "/api/auth/me" && request.method === "GET") {
    const token = bearer(request);
    if (!token || !(await requireAdmin(request, env))) return error("Authentication required", 401, "authentication_error");
    const admin = await env.DB.prepare("SELECT email FROM dashboard_admins WHERE id = 1").first<{ email: string | null }>();
    return json({ email: admin?.email ?? null, authSource: "password", hasLocalPassword: true, reauthenticatedUntilMs: null });
  }
  if (url.pathname === "/api/auth/change-email" && request.method === "POST") {
    const sessionHash = await dashboardSessionTokenHash(request, env);
    if (!sessionHash) return error("Authentication required", 401, "authentication_error");
    let input: { currentPassword?: unknown; newEmail?: unknown };
    try { input = await request.json() as { currentPassword?: unknown; newEmail?: unknown }; }
    catch { return error("Invalid JSON"); }
    if (typeof input.currentPassword !== "string" || !input.currentPassword) return error("Current password is required");
    if (typeof input.newEmail !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.newEmail.trim())) return error("A valid email is required");
    const newEmail = input.newEmail.trim().toLowerCase();
    const admin = await env.DB.prepare("SELECT password_salt, password_hash FROM dashboard_admins WHERE id = 1")
      .first<{ password_salt: string; password_hash: string }>();
    if (!admin) return error("Authentication required", 401, "authentication_error");
    const candidate = await passwordHash(input.currentPassword, base64ToBytes(admin.password_salt));
    if (!equalBytes(new TextEncoder().encode(candidate), new TextEncoder().encode(admin.password_hash))) {
      const attempt = await consumeDashboardLoginAttempt(env, "reauth:" + sessionHash, 4);
      if (attempt.blockedUntil !== null) {
        await env.DB.prepare("DELETE FROM dashboard_sessions WHERE token_hash = ?").bind(sessionHash).run();
        return error("Too many incorrect attempts. You have been signed out.", 401, "authentication_error");
      }
      return error("Current password is incorrect", 403, "invalid_password");
    }
    await clearDashboardLoginAttempts(env, "reauth:" + sessionHash);
    try {
      await env.DB.prepare("UPDATE dashboard_admins SET email = ? WHERE id = 1").bind(newEmail).run();
    } catch (cause) {
      if (cause instanceof Error && /unique constraint/i.test(cause.message)) {
        return error("An account with that email already exists", 409, "email_taken");
      }
      throw cause;
    }
    return json({ success: true, email: newEmail });
  }

  if (url.pathname === "/api/auth/change-password" && request.method === "POST") {
    const sessionHash = await dashboardSessionTokenHash(request, env);
    if (!sessionHash) return error("Authentication required", 401, "authentication_error");
    let input: { currentPassword?: unknown; newPassword?: unknown };
    try { input = await request.json() as { currentPassword?: unknown; newPassword?: unknown }; }
    catch { return error("Invalid JSON"); }
    if (typeof input.currentPassword !== "string" || !input.currentPassword) return error("Current password is required");
    if (typeof input.newPassword !== "string" || input.newPassword.length < 8) return error("Password must be at least 8 characters");
    const admin = await env.DB.prepare("SELECT password_salt, password_hash FROM dashboard_admins WHERE id = 1")
      .first<{ password_salt: string; password_hash: string }>();
    if (!admin) return error("Authentication required", 401, "authentication_error");
    const candidate = await passwordHash(input.currentPassword, base64ToBytes(admin.password_salt));
    if (!equalBytes(new TextEncoder().encode(candidate), new TextEncoder().encode(admin.password_hash))) {
      const attempt = await consumeDashboardLoginAttempt(env, "reauth:" + sessionHash, 4);
      if (attempt.blockedUntil !== null) {
        await env.DB.prepare("DELETE FROM dashboard_sessions WHERE token_hash = ?").bind(sessionHash).run();
        return error("Too many incorrect attempts. You have been signed out.", 401, "authentication_error");
      }
      return error("Current password is incorrect", 403, "invalid_password");
    }
    await clearDashboardLoginAttempts(env, "reauth:" + sessionHash);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const saltText = btoa(String.fromCharCode(...salt));
    const nextHash = await passwordHash(input.newPassword, salt);
    await env.DB.batch([
      env.DB.prepare("UPDATE dashboard_admins SET password_salt = ?, password_hash = ? WHERE id = 1").bind(saltText, nextHash),
      env.DB.prepare("DELETE FROM dashboard_sessions"),
      env.DB.prepare("DELETE FROM dashboard_password_resets"),
    ]);
    return json({ success: true });
  }

  if (url.pathname === "/api/auth/forgot-password" && request.method === "POST") {
    const admin = await env.DB.prepare("SELECT email FROM dashboard_admins WHERE id = 1").first<{ email: string | null }>();
    // Match the original route's non-enumerating response when no account exists.
    if (!admin) return json({ success: true });
    const now = Date.now();
    const reserved = await env.DB.prepare(`
      INSERT INTO dashboard_password_resets (id, code_hash, expires_at, last_requested_at)
      VALUES (1, NULL, NULL, ?)
      ON CONFLICT(id) DO UPDATE SET last_requested_at = excluded.last_requested_at
      WHERE dashboard_password_resets.last_requested_at <= excluded.last_requested_at - 10000
      RETURNING id
    `).bind(now).first<{ id: number }>();
    if (!reserved) {
      const previous = await env.DB.prepare("SELECT last_requested_at FROM dashboard_password_resets WHERE id = 1")
        .first<{ last_requested_at: number }>();
      const retryAfter = Math.max(1, Math.ceil((10_000 - (now - (previous?.last_requested_at ?? now))) / 1000));
      return new Response(JSON.stringify({ error: { message: "Too many reset-code requests. Try again later.", type: "rate_limit_error" } }), {
        status: 429,
        headers: { ...JSON_HEADERS, ...CORS_HEADERS, "retry-after": String(retryAfter), "cache-control": "no-store" },
      });
    }
    const code = generatePasswordResetCode();
    const codeHash = await sha256("dashboard-reset:" + code);
    const saved = await env.DB.prepare("UPDATE dashboard_password_resets SET code_hash = ?, expires_at = ?, attempts = 0 WHERE id = 1 AND last_requested_at = ?")
      .bind(codeHash, now + 15 * 60 * 1000, now).run();
    if (saved.meta.changes > 0) {
      console.info("[FreeLLMAPI] Password-reset code: " + code);
      console.info("[FreeLLMAPI] Enter this code on the reset form within 15 minutes.");
    }
    return json({ success: true });
  }

  if (url.pathname === "/api/auth/reset-password" && request.method === "POST") {
    let input: { resetCode?: unknown; newPassword?: unknown };
    try { input = await request.json() as { resetCode?: unknown; newPassword?: unknown }; }
    catch { return error("Invalid JSON"); }
    if (typeof input.resetCode !== "string" || !input.resetCode.trim()) return error("Reset code is required");
    if (typeof input.newPassword !== "string" || input.newPassword.length < 8) return error("Password must be at least 8 characters");
    const now = Date.now();
    const codeHash = await sha256("dashboard-reset:" + input.resetCode.trim().toUpperCase());
    const active = await env.DB.prepare("SELECT code_hash, expires_at, attempts FROM dashboard_password_resets WHERE id = 1")
      .first<{ code_hash: string | null; expires_at: number | null; attempts: number }>();
    if (!active?.code_hash || !active.expires_at) {
      return error("Invalid or expired reset code", 403, "authentication_error");
    }
    if (active.expires_at <= now) {
      await env.DB.prepare("UPDATE dashboard_password_resets SET code_hash = NULL, expires_at = NULL, attempts = 0 WHERE id = 1").run();
      return error("Invalid or expired reset code", 403, "authentication_error");
    }
    if (!equalBytes(new TextEncoder().encode(codeHash), new TextEncoder().encode(active.code_hash))) {
      // Count failed guesses atomically; the fifth invalid code consumes the
      // active grant. This limits online guessing even when the operator logs
      // are exposed to an untrusted network.
      await env.DB.prepare(`UPDATE dashboard_password_resets
        SET attempts = attempts + 1,
            code_hash = CASE WHEN attempts + 1 >= 5 THEN NULL ELSE code_hash END,
            expires_at = CASE WHEN attempts + 1 >= 5 THEN NULL ELSE expires_at END
        WHERE id = 1 AND code_hash = ? AND expires_at > ?`).bind(active.code_hash, now).run();
      return error("Invalid or expired reset code", 403, "authentication_error");
    }
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const saltText = btoa(String.fromCharCode(...salt));
    const nextHash = await passwordHash(input.newPassword, salt);
    // All three statements run in one D1 batch transaction. The session delete
    // is conditional on the still-active code and ordered before code removal,
    // so two simultaneous resets cannot both consume the same one-time grant.
    const results = await env.DB.batch([
      env.DB.prepare(`UPDATE dashboard_admins SET password_salt = ?, password_hash = ?
        WHERE id = 1 AND EXISTS (
          SELECT 1 FROM dashboard_password_resets WHERE id = 1 AND code_hash = ? AND expires_at > ?
        )`).bind(saltText, nextHash, codeHash, now),
      env.DB.prepare(`DELETE FROM dashboard_sessions WHERE EXISTS (
        SELECT 1 FROM dashboard_password_resets WHERE id = 1 AND code_hash = ? AND expires_at > ?
      )`).bind(codeHash, now),
      env.DB.prepare("DELETE FROM dashboard_password_resets WHERE id = 1 AND code_hash = ? AND expires_at > ?")
        .bind(codeHash, now),
    ]);
    if ((results[0]?.meta.changes ?? 0) === 0) return error("Invalid or expired reset code", 403, "authentication_error");
    const updatedAdmin = await env.DB.prepare("SELECT email FROM dashboard_admins WHERE id = 1").first<{ email: string | null }>();
    return issueSession(env, updatedAdmin?.email ?? null, 200, true);
  }

  if (url.pathname === "/admin/catalog/preview" && request.method === "GET") {
    if (!(await requireAdmin(request, env))) return error("Dashboard authentication required", 401, "authentication_error");
    try {
      const preview = await fetchVerifiedCatalogPreview({
        baseUrl: env.CATALOG_BASE_URL,
        publicKeySpkiBase64: env.CATALOG_PUBLIC_KEY_SPKI,
      });
      return json({ verified: true, applied: false, preview });
    } catch (cause) {
      return error(cause instanceof Error ? cause.message : "Catalog preview failed", 502, "catalog_error");
    }
  }

  if (url.pathname === "/admin/status" && request.method === "GET") {
    const admin = await env.DB.prepare("SELECT id FROM dashboard_admins WHERE id = 1").first();
    const authenticated = admin ? await requireAdmin(request, env) : false;
    return json({ configured: !!admin, authenticated });
  }
  if (url.pathname === "/admin/setup" && request.method === "POST") {
    // This legacy MVP endpoint predates the SETUP_CODE-protected dashboard
    // setup flow. Keeping it open would let the first public visitor claim
    // administrator ownership, so all new installations must use /api/auth/setup.
    return error("Legacy setup is disabled. Use /api/auth/setup with the configured setup code.", 410, "legacy_setup_disabled");
  }
  if (url.pathname === "/admin/login" && request.method === "POST") {
    let input: { password?: unknown };
    try { input = await request.json() as { password?: unknown }; } catch { return error("Invalid JSON"); }
    const attempt = await consumeDashboardLoginAttempt(env, "legacy-admin");
    const limited = dashboardLoginRateLimitResponse(attempt.blockedUntil);
    if (limited) return limited;
    const admin = await env.DB.prepare("SELECT email, password_salt, password_hash FROM dashboard_admins WHERE id = 1")
      .first<{ email: string | null; password_salt: string; password_hash: string }>();
    if (!admin || typeof input.password !== "string") return error("Invalid password", 401, "authentication_error");
    const salt = base64ToBytes(admin.password_salt);
    const candidate = await passwordHash(input.password, salt);
    if (!equalBytes(new TextEncoder().encode(candidate), new TextEncoder().encode(admin.password_hash))) {
      return error("Invalid password", 401, "authentication_error");
    }
    await clearDashboardLoginAttempts(env, "legacy-admin");
    return issueSession(env, admin.email ?? null);
  }
  if (url.pathname === "/admin/logout" && request.method === "POST") {
    const session = cookieValue(request, "flc_session");
    if (session) await env.DB.prepare("DELETE FROM dashboard_sessions WHERE token_hash = ?").bind(await sha256(session)).run();
    return new Response(JSON.stringify({ success: true }), {
      headers: { ...JSON_HEADERS, "set-cookie": "flc_session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0" },
    });
  }  if (url.pathname === "/api/keys/providers" && request.method === "GET") {
    if (!(await requireAdmin(request, env))) return error("Admin authentication required",401,"authentication_error");
    const keyRows=await env.DB.prepare("SELECT platform_id,COUNT(*) AS key_count,SUM(CASE WHEN enabled=1 THEN 1 ELSE 0 END) AS enabled_key_count,SUM(CASE WHEN status='healthy' THEN 1 ELSE 0 END) AS healthy_key_count FROM provider_keys GROUP BY platform_id").all<{platform_id:string;key_count:number;enabled_key_count:number;healthy_key_count:number}>();
    const modelRows=await env.DB.prepare("SELECT platform_id,COUNT(*) AS model_count FROM providers WHERE enabled=1 GROUP BY platform_id").all<{platform_id:string;model_count:number}>();
    const keys=new Map(keyRows.results.map(r=>[r.platform_id,r]));
    const models=new Map(modelRows.results.map(r=>[r.platform_id,r.model_count]));
    const providers=Object.entries(OPENAI_COMPATIBLE_PROVIDER_PLATFORMS).map(([platform,meta])=>{
      const row=keys.get(platform);
      return {platform,name:meta.name,kind:"chat",supportsChat:true,keyless:false,configured:(row?.key_count??0)>0,keyCount:row?.key_count??0,enabledKeyCount:row?.enabled_key_count??0,healthyKeyCount:row?.healthy_key_count??0,modelCount:models.get(platform)??0};
    }).sort((a,b)=>a.name.localeCompare(b.name));
    return json({providers,summary:{total:providers.length,configured:providers.filter(p=>p.configured).length,unconfigured:providers.filter(p=>!p.configured).length}});
  }
  if (url.pathname === "/api/quota" && request.method === "GET") {
    if (!(await requireAdmin(request, env))) return error("Admin authentication required",401,"authentication_error");
    const rows=await env.DB.prepare("SELECT s.provider_id,s.platform_id,p.name AS provider_name,s.quota_pool_key,s.metric,s.limit_value,s.remaining_value,s.reset_at,s.source,s.confidence,s.status_code,s.notes,s.observed_at FROM provider_quota_state s LEFT JOIN providers p ON p.id=s.provider_id ORDER BY s.platform_id,p.name,s.metric").all();
    const summary=await env.DB.prepare("SELECT platform_id,COUNT(*) AS metrics,MAX(observed_at) AS last_observed FROM provider_quota_state GROUP BY platform_id ORDER BY platform_id").all();
    return json({data:rows.results,summary:summary.results,generatedAt:new Date().toISOString()});
  }
  if (url.pathname === "/api/health" && request.method === "GET") {
    if (!(await requireAdmin(request, env))) return error("Admin authentication required",401,"authentication_error");
    const rows=await env.DB.prepare("SELECT platform_id,COUNT(*) AS total_keys,SUM(CASE WHEN enabled=1 THEN 1 ELSE 0 END) AS enabled_keys,SUM(CASE WHEN status='healthy' THEN 1 ELSE 0 END) AS healthy_keys,SUM(CASE WHEN status='invalid' THEN 1 ELSE 0 END) AS invalid_keys,SUM(CASE WHEN status='rate_limited' THEN 1 ELSE 0 END) AS rate_limited_keys,SUM(CASE WHEN status='error' THEN 1 ELSE 0 END) AS error_keys,SUM(CASE WHEN status='unknown' THEN 1 ELSE 0 END) AS unknown_keys FROM provider_keys GROUP BY platform_id").all<{platform_id:string;total_keys:number;enabled_keys:number;healthy_keys:number;invalid_keys:number;rate_limited_keys:number;error_keys:number;unknown_keys:number}>();
    const keys=await env.DB.prepare("SELECT id,platform_id,label,status,enabled,created_at,last_checked_at,last_healthy_at,last_health_error,last_latency_ms FROM provider_keys ORDER BY platform_id,created_at DESC").all();
    return json({platforms:rows.results.map(r=>({platform:r.platform_id,totalKeys:r.total_keys,enabledKeys:r.enabled_keys,healthyKeys:r.healthy_keys,invalidKeys:r.invalid_keys,rateLimitedKeys:r.rate_limited_keys,errorKeys:r.error_keys,unknownKeys:r.unknown_keys})),keys:keys.results});
  }
  if (url.pathname.startsWith("/api/health/check/") && request.method === "POST") {
    if (!(await requireAdmin(request, env))) return error("Admin authentication required",401,"authentication_error");
    const id=Number(url.pathname.slice("/api/health/check/".length));
    if(!Number.isSafeInteger(id)||id<1)return error("Invalid provider key id");
    const row=await env.DB.prepare("SELECT id,platform_id,key_enc FROM provider_keys WHERE id=?").bind(id).first<{id:number;platform_id:string;key_enc:string}>();
    if(!row)return error("Provider key not found",404);
    const result=await probeProviderKey(env,row);
    await env.DB.prepare("UPDATE provider_keys SET status=?,last_checked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),last_healthy_at=CASE WHEN ?='healthy' THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE last_healthy_at END,last_health_error=?,last_latency_ms=? WHERE id=?").bind(result.status,result.status,result.message,result.latencyMs,id).run();
    return json({keyId:id,...result});
  }
  if (url.pathname === "/api/health/check-all" && request.method === "POST") {
    if (!(await requireAdmin(request, env))) return error("Admin authentication required",401,"authentication_error");
    const rows=await env.DB.prepare("SELECT id,platform_id,key_enc FROM provider_keys WHERE enabled=1 ORDER BY platform_id,id").all<{id:number;platform_id:string;key_enc:string}>();
    const results=[];
    for(let i=0;i<rows.results.length;i+=4){
      const batch=rows.results.slice(i,i+4);
      const checked=await Promise.all(batch.map(async row=>{
        const result=await probeProviderKey(env,row);
        await env.DB.prepare("UPDATE provider_keys SET status=?,last_checked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),last_healthy_at=CASE WHEN ?='healthy' THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE last_healthy_at END,last_health_error=?,last_latency_ms=? WHERE id=?").bind(result.status,result.status,result.message,result.latencyMs,row.id).run();
        return {keyId:row.id,platform:row.platform_id,...result};
      }));
      results.push(...checked);
    }
    return json({success:true,checked:results.length,results});
  }
  if (url.pathname === "/api/keys" && request.method === "GET") {
    if (!(await requireAdmin(request, env))) return error("Admin authentication required", 401, "authentication_error");
    const rows=await env.DB.prepare("SELECT id,platform_id,label,key_enc,enabled,status,created_at,last_checked_at,last_healthy_at,last_health_error,last_latency_ms FROM provider_keys ORDER BY platform_id,id").all<{id:number;platform_id:string;label:string;key_enc:string;enabled:number;status:string;created_at:string;last_checked_at:string|null;last_healthy_at:string|null;last_health_error:string|null;last_latency_ms:number|null}>();
    const data=await Promise.all(rows.results.map(async row=>{
      let maskedKey="****";
      try{const value=await decryptSecret(env,row.key_enc);maskedKey=value.length<=8?"****":value.slice(0,3)+"…"+value.slice(-4);}catch{maskedKey="[decrypt failed]";}
      return {id:row.id,platform:row.platform_id,label:row.label,maskedKey,baseUrl:null,apiUrl:null,status:row.status,enabled:!!row.enabled,keyless:false,keyOptional:false,exportable:true,createdAt:row.created_at,lastCheckedAt:row.last_checked_at,lastHealthyAt:row.last_healthy_at,lastHealthError:row.last_health_error,lastLatencyMs:row.last_latency_ms,modelScope:null,models:[]};
    }));
    return json(data);
  }
  if (url.pathname.startsWith("/api/keys/") && request.method === "DELETE") {
    if (!(await requireAdmin(request, env))) return error("Admin authentication required", 401, "authentication_error");
    const id=Number(url.pathname.slice("/api/keys/".length));
    if(!Number.isSafeInteger(id)||id<1)return error("Invalid provider key id");
    const result=await env.DB.prepare("DELETE FROM provider_keys WHERE id=?").bind(id).run();
    if(!result.meta.changes)return error("Provider key not found",404);
    return json({success:true});
  }
  if (url.pathname === "/api/keys/export" && request.method === "GET") {
    if (!(await requireAdmin(request, env))) return error("Admin authentication required", 401, "authentication_error");
    const password=request.headers.get("x-reauth-password")||"";
    if(!password)return error("Re-enter your dashboard password to export provider keys",403,"reauth_required");
    const admin=await env.DB.prepare("SELECT password_salt,password_hash FROM dashboard_admins WHERE id=1").first<{password_salt:string;password_hash:string}>();
    if(!admin)return error("Dashboard account is not configured",401,"authentication_error");
    const candidate=await passwordHash(password,base64ToBytes(admin.password_salt));
    if(!equalBytes(new TextEncoder().encode(candidate),new TextEncoder().encode(admin.password_hash)))return error("Dashboard password is incorrect",403,"reauth_failed");
    const format=url.searchParams.get("format")||"json";
    if(!["json","env","csv"].includes(format))return error("format must be json, env, or csv");
    const rows=await env.DB.prepare("SELECT platform_id,api_key_enc,name,base_url FROM providers ORDER BY platform_id,id").all<{platform_id:string;api_key_enc:string;name:string;base_url:string}>();
    const seen=new Set<string>(), keys:Array<{platform:string;key:string;label:string;baseUrl?:string}>=[];
    for(const row of rows.results){try{const key=await decryptSecret(env,row.api_key_enc);if(!key||key==="no-key")continue;const identity=row.platform_id+":"+await sha256(key);if(seen.has(identity))continue;seen.add(identity);keys.push({platform:row.platform_id,key,label:row.name,...(row.platform_id==="custom"?{baseUrl:row.base_url}:{})});}catch{}}
    const importedRows=await env.DB.prepare("SELECT platform_id,label,key_enc,key_hash FROM provider_keys WHERE enabled=1 ORDER BY platform_id,id").all<{platform_id:string;label:string;key_enc:string;key_hash:string}>();
    for(const row of importedRows.results){const identity=row.platform_id+":"+row.key_hash;if(seen.has(identity))continue;try{const key=await decryptSecret(env,row.key_enc);seen.add(identity);keys.push({platform:row.platform_id,key,label:row.label});}catch{}}
    if(!keys.length)return error("No provider keys to export",404);
    let body="",type="application/json; charset=utf-8",filename="freellmapi-keys.json";
    if(format==="env"){type="text/plain; charset=utf-8";filename="freellmapi-keys.env";body=keys.map((k,i)=>k.platform==="custom"?"CUSTOM_"+(i+1)+"_BASE_URL="+k.baseUrl+"\nCUSTOM_"+(i+1)+"_KEY="+k.key:k.platform.toUpperCase()+"_KEY="+k.key).join("\n\n")+"\n";}
    else if(format==="csv"){type="text/csv; charset=utf-8";filename="freellmapi-keys.csv";const cell=(v:string)=>"\""+v.replace(/"/g,"\"\"")+"\"";body=["platform,key,label,base_url",...keys.map(k=>[k.platform,k.key,k.label,k.baseUrl||""].map(cell).join(","))].join("\n")+"\n";}
    else body=JSON.stringify({version:1,exportedAt:new Date().toISOString(),source:"freellmapi",keys},null,2);
    return new Response(body,{headers:{...CORS_HEADERS,"content-type":type,"content-disposition":"attachment; filename=\""+filename+"\"","cache-control":"no-store"}});
  }
  if (url.pathname === "/api/keys/preview" && request.method === "POST") {
    if (!(await requireAdmin(request, env))) return error("Admin authentication required", 401, "authentication_error");
    try {
      const form = await request.formData();
      const files = form.getAll("files").filter((v): v is File => v instanceof File);
      if (!files.length) return error("No files uploaded");
      if (files.length > 10) return error("Too many files. Maximum is 10", 413);
      const supported = new Set(["env","json","jsonc","md","txt","csv"]);
      const keys: ImportedKey[] = [], skipped: string[] = [];
      let totalBytes=0;
      for (const file of files) {
        const ext=file.name.toLowerCase().split(".").pop()||"";
        totalBytes+=file.size;
        if (!supported.has(ext)) return error("Unsupported file type: "+file.name);
        if (file.size>5*1024*1024||totalBytes>5*1024*1024) return error("Import files exceed the 5MB total limit",413);
        const parsed=parseImportText(await file.text(),file.name);
        skipped.push(...parsed.skipped);
        for(const item of parsed.keys) {
          const platform=item.detectedPlatform;
          if(platform && platform!=="custom" && !IMPORT_PLATFORMS.has(platform)) item.detectedPlatform=null;
          let duplicate=false;
          const hash=await sha256(item.keyValue.trim());
          const saved=platform?await env.DB.prepare("SELECT id FROM provider_keys WHERE platform_id=? AND key_hash=? LIMIT 1").bind(platform,hash).first():null;
          if(saved)duplicate=true;
          if(!duplicate){
            const rows=await env.DB.prepare("SELECT api_key_enc FROM providers WHERE platform_id=?").bind(platform||"").all<{api_key_enc:string}>();
            for(const row of rows.results){try{if(await sha256(await decryptSecret(env,row.api_key_enc))===hash){duplicate=true;break;}}catch{}}
          }
          keys.push({...item,isDuplicate:duplicate});
        }
      }
      return json({keys,total:keys.length,skipped,duplicates:keys.filter(k=>k.isDuplicate).length});
    } catch(cause) { return error(cause instanceof Error?cause.message:"Could not preview import"); }
  }
  if (url.pathname === "/api/keys/import-selected" && request.method === "POST") {
    if (!(await requireAdmin(request, env))) return error("Admin authentication required", 401, "authentication_error");
    let input:{keys?:unknown};
    try{input=await request.json() as {keys?:unknown};}catch{return error("Request body must be valid JSON");}
    if(!Array.isArray(input.keys)||input.keys.length>1000)return error("keys must be an array with at most 1000 entries");
    let imported=0,modelsRegistered=0;
    const errors:Array<{key:string;error:string}>=[];
    const seen=new Set<string>();
    for(const raw of input.keys){
      if(!raw||typeof raw!=="object"){errors.push({key:"unknown",error:"Invalid key entry"});continue;}
      const item=raw as {keyName?:unknown;keyValue?:unknown;platform?:unknown;baseUrl?:unknown;models?:unknown};
      const label=typeof item.keyName==="string"?item.keyName.trim().slice(0,200):String(item.platform||"imported");
      const value=typeof item.keyValue==="string"?item.keyValue.trim():"";
      const platform=typeof item.platform==="string"?item.platform.toLowerCase():"";
      if(!value){errors.push({key:label,error:"Key value is required"});continue;}
      if(platform==="custom"){
        if(typeof item.baseUrl!=="string"||!Array.isArray(item.models)||!item.models.length){errors.push({key:label,error:"Custom providers require a base URL and at least one model"});continue;}
        try{
          const base=normalizeBaseUrl(item.baseUrl);
          const encrypted=await encryptSecret(env,value);
          for(const model of item.models.slice(0,200)){
            const id=typeof model==="string"?model:(model&&typeof model==="object"&&typeof (model as any).id==="string"?(model as any).id:"");
            if(!id.trim())continue;
            await env.DB.prepare("INSERT INTO providers (name,base_url,model,model_alias,api_key_enc,enabled,priority,platform_id,adapter_type,adapter_config_json) VALUES (?,?,?,?,?,1,100,'custom','openai_compatible','{}')")
              .bind(label||"Imported custom endpoint",base,id.trim(),id.trim(),encrypted).run();
            imported++;modelsRegistered++;
          }
        }catch(cause){errors.push({key:label,error:cause instanceof Error?cause.message:"Custom endpoint import failed"});}
        continue;
      }
      if(!IMPORT_PLATFORMS.has(platform)){errors.push({key:label,error:"Unsupported provider: "+platform});continue;}
      const hash=await sha256(value);
      const identity=platform+":"+hash;
      if(seen.has(identity)){errors.push({key:label,error:"Duplicate key in this import"});continue;}
      const stored=await env.DB.prepare("SELECT id FROM provider_keys WHERE platform_id=? AND key_hash=? LIMIT 1").bind(platform,hash).first<{id:number}>();
      let legacyDuplicate=false;
      if(!stored){
        const existing=await env.DB.prepare("SELECT api_key_enc FROM providers WHERE platform_id=?").bind(platform).all<{api_key_enc:string}>();
        for(const row of existing.results){try{if(await sha256(await decryptSecret(env,row.api_key_enc))===hash){legacyDuplicate=true;break;}}catch{}}
      }
      if(stored||legacyDuplicate){errors.push({key:label,error:"Duplicate key — already exists"});continue;}
      try{
        const encrypted=await encryptSecret(env,value);
        const result=await env.DB.prepare("INSERT INTO provider_keys (platform_id,label,key_enc,key_hash,enabled,status) VALUES (?,?,?,?,1,'unknown')").bind(platform,label||platform,encrypted,hash).run();
        const saved=await env.DB.prepare("SELECT id,platform_id,label,key_hash,enabled FROM provider_keys WHERE id=?").bind(result.meta.last_row_id).first<{id:number;platform_id:string;label:string;key_hash:string;enabled:number}>();
        if(!saved||saved.key_hash!==hash||saved.platform_id!==platform||saved.enabled!==1)throw new Error("Credential write could not be verified");
        seen.add(identity);imported++;
      }catch(cause){errors.push({key:label,error:cause instanceof Error?cause.message:"Could not securely save provider credential"});}

    }
    return json({imported,modelsRegistered,errors,total:input.keys.length});
  }


  return null;
}

function normalizeBaseUrl(value: string): string {
  return normalizeHostedProviderBaseUrl(value);
}

async function listModels(env: Env): Promise<Response> {
  // Multiple providers may serve the same public alias. The API catalog must
  // expose one model row, owned by the highest-priority enabled provider.
  const { results } = await env.DB.prepare(`
    SELECT p.model_alias AS id, 'model' AS object, COALESCE(CAST(strftime('%s', p.created_at) AS INTEGER), 0) AS created, p.name AS owned_by
    FROM providers p
    WHERE p.enabled = 1
      AND p.platform_id IN ('custom', 'groq', 'cerebras', 'bai', 'anyapi', 'powertokens', 'mistral', 'kilo', 'ovh', 'huggingface', 'ollama', 'llm7', 'opencode', 'agnes', 'reka', 'siliconflow', 'bazaarlink', 'ainative', 'aion', 'requesty', 'nara', 'sealion', 'orcarouter', 'unorouter', 'qianfan', 'volcengine', 'longcat', 'xfyun', 'routeway', 'navy', 'xkiro', 'cheapllm', 'tokenreply', 'radeon', 'nvidia', 'openrouter', 'cheapllm', 'tokenreply', 'radeon', 'nvidia', 'openrouter') AND p.adapter_type = 'openai_compatible'
      AND p.id = (
        SELECT p2.id FROM providers p2
        WHERE p2.enabled = 1 AND p2.platform_id IN ('custom', 'groq', 'cerebras', 'bai', 'anyapi', 'powertokens', 'mistral', 'kilo', 'ovh', 'huggingface', 'ollama', 'llm7', 'opencode', 'agnes', 'reka', 'siliconflow', 'bazaarlink', 'ainative', 'aion', 'requesty', 'nara', 'sealion', 'orcarouter', 'unorouter', 'qianfan', 'volcengine', 'longcat', 'xfyun', 'routeway', 'navy', 'xkiro', 'cheapllm', 'tokenreply', 'radeon', 'nvidia', 'openrouter')
          AND p2.adapter_type = 'openai_compatible' AND p2.model_alias = p.model_alias
        ORDER BY p2.priority ASC, p2.id ASC LIMIT 1
      )
    ORDER BY p.priority ASC, p.id ASC
  `).all();
  return json({ object: "list", data: results });
}

async function getModel(env: Env, modelId: string): Promise<Response> {
  const model = await env.DB.prepare(`
    SELECT p.model_alias AS id, 'model' AS object, COALESCE(CAST(strftime('%s', p.created_at) AS INTEGER), 0) AS created, p.name AS owned_by
    FROM providers p
    WHERE p.enabled = 1 AND p.platform_id IN ('custom', 'groq', 'cerebras', 'bai', 'anyapi', 'powertokens', 'mistral', 'kilo', 'ovh', 'huggingface', 'ollama', 'llm7', 'opencode', 'agnes', 'reka', 'siliconflow', 'bazaarlink', 'ainative', 'aion', 'requesty', 'nara', 'sealion', 'orcarouter', 'unorouter', 'qianfan', 'volcengine', 'longcat', 'xfyun', 'routeway', 'navy', 'xkiro', 'cheapllm', 'tokenreply', 'radeon', 'nvidia', 'openrouter') AND p.adapter_type = 'openai_compatible' AND p.model_alias = ?
    ORDER BY p.priority ASC, p.id ASC LIMIT 1
  `).bind(modelId).first<{ id: string; object: string; created: number; owned_by: string }>();
  return model ? json(model) : error(`Model '${modelId}' not found`, 404, "model_not_found");
}

/**
 * OpenAI-compatible embeddings for configured providers that expose /embeddings.
 * The Worker preserves provider response bodies/headers and rewrites only the
 * public model alias. Native embedding protocols are handled separately.
 */
type ProviderCooldownRow = { cooldown_until: number | null };

async function providerCooldownUntil(env: Env, providerId: number): Promise<number | null> {
  const row = await env.DB.prepare(
    "SELECT cooldown_until FROM provider_cooldowns WHERE provider_id = ?",
  ).bind(providerId).first<ProviderCooldownRow>();
  return row?.cooldown_until ?? null;
}

async function setProviderCooldown(
  env: Env,
  providerId: number,
  status: number,
  retryAfterMs: number,
  reason: string,
): Promise<void> {
  if (retryAfterMs <= 0) return;
  const now = Date.now();
  const until = now + retryAfterMs;
  await env.DB.prepare(`
    INSERT INTO provider_cooldowns (provider_id, cooldown_until, status_code, retry_after_ms, reason, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider_id) DO UPDATE SET
      cooldown_until = MAX(provider_cooldowns.cooldown_until, excluded.cooldown_until),
      status_code = excluded.status_code,
      retry_after_ms = excluded.retry_after_ms,
      reason = excluded.reason,
      updated_at = excluded.updated_at
  `).bind(providerId, until, status, retryAfterMs, reason.slice(0, 300), now).run();
}

async function clearProviderCooldown(env: Env, providerId: number): Promise<void> {
  await env.DB.prepare("DELETE FROM provider_cooldowns WHERE provider_id = ?").bind(providerId).run();
}

async function parseUpstreamErrorBody(response: Response): Promise<unknown> {
  const text = await response.text();
  try { return JSON.parse(text); } catch { return text.slice(0, 500); }
}

async function responsesRequest(request: Request, env: Env): Promise<Response> {
  if (!(await requireClient(request, env))) return error("Invalid or missing API key", 401, "authentication_error");
  let input: unknown;
  try { input = await request.json(); }
  catch { return error("Request body must be valid JSON"); }
  let chatBody: Record<string, unknown>;
  try { chatBody = buildChatBodyFromResponses(input); }
  catch (cause) { return error(cause instanceof Error ? cause.message : "Invalid Responses request"); }
  const headers = new Headers(request.headers);
  headers.set("content-type", "application/json");
  const chatRequest = new Request(request.url, {
    method: "POST",
    headers,
    body: JSON.stringify(chatBody),
    signal: request.signal,
  });
  const response = await chatCompletions(chatRequest, env);
  try { return await createResponsesResponse(response); }
  catch { return error("The upstream returned an invalid Responses response", 502, "upstream_error"); }
}

async function ollamaRequest(request: Request, env: Env, generate = false): Promise<Response> {
  const token = bearer(request);
  if (!(await requireClientToken(token, env))) return json({ error: "Invalid or missing API key" }, 401);
  let input: unknown;
  try { input = await request.json(); }
  catch { return json({ error: "Request body must be valid JSON" }, 400); }
  let chatBody: Record<string, unknown>;
  try { chatBody = buildChatBodyFromOllama(input, generate); }
  catch (cause) { return json({ error: cause instanceof Error ? cause.message : "Invalid Ollama request" }, 400); }
  const headers = new Headers(request.headers);
  headers.set("authorization", "Bearer " + token);
  headers.set("content-type", "application/json");
  const chatRequest = new Request(request.url, {
    method: "POST",
    headers,
    body: JSON.stringify(chatBody),
    signal: request.signal,
  });
  const response = await chatCompletions(chatRequest, env);
  try { return await createOllamaResponse(response, generate); }
  catch { return json({ error: "The upstream returned an invalid Ollama response" }, 502); }
}

async function ollamaTags(request: Request, env: Env): Promise<Response> {
  if (!(await requireClient(request, env))) return json({ error: "Invalid or missing API key" }, 401);
  const rateLimited = await consumeClientApiRequest(bearer(request), env);
  if (rateLimited) return rateLimited;
  const { results } = await env.DB.prepare(
    "SELECT model_alias, MIN(created_at) AS created_at FROM providers WHERE enabled = 1 AND platform_id = 'custom' AND adapter_type = 'openai_compatible' GROUP BY model_alias ORDER BY MIN(priority), MIN(id)",
  ).all<{ model_alias: string; created_at: string }>();
  return json({
    models: results.map((row) => ({
      name: row.model_alias,
      model: row.model_alias,
      modified_at: row.created_at,
      size: 0,
      digest: "",
      details: { format: "api", family: "openai-compatible", parameter_size: "", quantization_level: "" },
    })),
  });
}

function anthropicError(message: string, status = 400): Response {
  const headers = { ...JSON_HEADERS, ...CORS_HEADERS, "cache-control": "no-store" };
  return new Response(JSON.stringify({
    type: "error",
    error: {
      type: status === 401 || status === 403 ? "authentication_error" : status === 429 ? "rate_limit_error" : status >= 500 ? "api_error" : "invalid_request_error",
      message,
    },
  }), { status, headers });
}

async function anthropicMessages(request: Request, env: Env): Promise<Response> {
  const token = request.headers.get("x-api-key")?.trim() || bearer(request);
  if (!(await requireClientToken(token, env))) return anthropicError("Invalid or missing API key", 401);
  if (!request.headers.get("anthropic-version")) return anthropicError("The anthropic-version header is required", 400);
  let input: unknown;
  try { input = await request.json(); }
  catch { return anthropicError("Request body must be valid JSON"); }
  let chatBody: Record<string, unknown>;
  try { chatBody = buildChatBodyFromAnthropic(input); }
  catch (cause) { return anthropicError(cause instanceof Error ? cause.message : "Invalid Anthropic request"); }

  const headers = new Headers(request.headers);
  headers.set("authorization", "Bearer " + token);
  headers.set("content-type", "application/json");
  headers.delete("x-api-key");
  headers.delete("anthropic-beta");
  headers.delete("anthropic-version");
  const chatRequest = new Request(request.url, {
    method: "POST",
    headers,
    body: JSON.stringify(chatBody),
    signal: request.signal,
  });
  const response = await chatCompletions(chatRequest, env);
  try { return await createAnthropicResponse(response); }
  catch { return anthropicError("The upstream returned an invalid Messages response", 502); }
}

function geminiError(message: string, status = 400): Response {
  const headers = { ...JSON_HEADERS, ...CORS_HEADERS, "cache-control": "no-store" };
  return new Response(JSON.stringify({
    error: { code: status, status: status >= 500 ? "INTERNAL" : "INVALID_ARGUMENT", message },
  }), { status, headers });
}

async function geminiGenerateContent(
  request: Request,
  env: Env,
  model: string,
  stream: boolean,
): Promise<Response> {
  const url = new URL(request.url);
  const token = request.headers.get("x-goog-api-key")?.trim() || url.searchParams.get("key") || bearer(request);
  if (!(await requireClientToken(token, env))) return geminiError("Invalid or missing API key", 401);

  let input: unknown;
  try { input = await request.json(); }
  catch { return geminiError("Request body must be valid JSON"); }
  let chatBody: Record<string, unknown>;
  try { chatBody = buildChatBodyFromGemini(model, input, stream); }
  catch (cause) { return geminiError(cause instanceof Error ? cause.message : "Invalid Gemini request"); }

  const headers = new Headers(request.headers);
  headers.set("authorization", "Bearer " + token);
  headers.set("content-type", "application/json");
  headers.delete("x-goog-api-key");
  const chatRequest = new Request(request.url, {
    method: "POST",
    headers,
    body: JSON.stringify(chatBody),
    signal: request.signal,
  });
  const response = await chatCompletions(chatRequest, env);
  try { return await createGeminiResponse(response); }
  catch { return geminiError("The upstream returned an invalid Gemini-compatible response", 502); }
}

async function legacyCompletions(request: Request, env: Env): Promise<Response> {
  let body: Record<string, unknown>;
  try { body = await request.json() as Record<string, unknown>; }
  catch { return error("Request body must be valid JSON"); }
  let chatBody: Record<string, unknown>;
  try { chatBody = buildChatBodyFromLegacyCompletion(body); }
  catch (cause) { return error(cause instanceof Error ? cause.message : "Unsupported completion request"); }
  const headers = new Headers(request.headers);
  headers.set("content-type", "application/json");
  headers.delete("content-length");
  const chatRequest = new Request(request.url, {
    method: "POST",
    headers,
    body: JSON.stringify(chatBody),
    signal: request.signal,
  });
  const response = await chatCompletions(chatRequest, env);
  try {
    return await createLegacyCompletionResponse(response);
  } catch {
    return error("The upstream returned an invalid completion response", 502, "upstream_error");
  }
}

async function createEmbeddings(request: Request, env: Env): Promise<Response> {
  if (!(await requireClient(request, env))) {
    return error("Invalid or missing API key", 401, "authentication_error");
  }
  const rateLimited = await consumeClientApiRequest(bearer(request), env);
  if (rateLimited) return rateLimited;
  let body: Record<string, unknown>;
  try { body = await request.json() as Record<string, unknown>; }
  catch { return error("Request body must be valid JSON"); }
  if (typeof body.model !== "string" || !body.model.trim()) return error("The model field is required");
  const input = body.input;
  if (!(typeof input === "string" || (Array.isArray(input) && input.length > 0))) {
    return error("The input field must be a string or a non-empty array");
  }
  if (Array.isArray(input) && input.some((item) =>
    !(typeof item === "string" || (Array.isArray(item) && item.every(Number.isInteger)))
  )) {
    return error("Embedding input arrays must contain strings or token arrays");
  }

  const { results } = await env.DB.prepare(
    "SELECT id, name, base_url, model, model_alias, api_key_enc, enabled, priority, platform_id, adapter_type, adapter_config_json FROM providers WHERE enabled = 1 AND platform_id IN ('custom', 'groq', 'cerebras', 'bai', 'anyapi', 'powertokens', 'mistral', 'kilo', 'ovh', 'huggingface', 'ollama', 'llm7', 'opencode', 'agnes', 'reka', 'siliconflow', 'bazaarlink', 'ainative', 'aion', 'requesty', 'nara', 'sealion', 'orcarouter', 'unorouter', 'qianfan', 'volcengine', 'longcat', 'xfyun', 'routeway', 'navy', 'xkiro', 'cheapllm', 'tokenreply', 'radeon', 'nvidia', 'openrouter') AND adapter_type = 'openai_compatible' AND model_alias = ? ORDER BY priority ASC, id ASC",
  ).bind(body.model).all<ProviderRow & { model_alias: string }>();
  if (!results.length) return error(`Model '${body.model}' is not configured`, 404, "model_not_found");

  const failures: string[] = [];
  let skippedCooldowns = 0;
  let earliestCooldown: number | null = null;
  for (const provider of results) {
    const quota = await providerQuotaBlocked(env, provider);
    if (quota.blocked) {
      failures.push(`${provider.name}: provider ${quota.metric ?? "quota"} exhausted`);
      skippedCooldowns++;
      const until = Date.now() + (quota.retryAfterSeconds ?? 60) * 1000;
      earliestCooldown = earliestCooldown === null ? until : Math.min(earliestCooldown, until);
      continue;
    }
    const cooldownUntil = await providerCooldownUntil(env, provider.id);
    if (cooldownUntil !== null && cooldownUntil > Date.now()) {
      skippedCooldowns++;
      earliestCooldown = earliestCooldown === null ? cooldownUntil : Math.min(earliestCooldown, cooldownUntil);
      continue;
    }
    try {
      const apiKey = await decryptSecret(env, provider.api_key_enc);
      const url = `${normalizeBaseUrl(provider.base_url)}/embeddings`;
      const upstreamBody = buildOpenAICompatibleRequest(body, provider.model);
      const upstream = await fetchProviderWithHeaderTimeout(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify(upstreamBody),
        signal: request.signal,
      }, 30_000);
      try { await recordProviderQuota(env, provider, upstream); } catch (cause) { console.warn("[quota] observation write failed", cause instanceof Error ? cause.message : "unknown"); }
      if (upstream.ok) {
        await clearProviderCooldown(env, provider.id);
        return createOpenAICompatibleResponse(upstream, provider.name, provider.model, CORS_HEADERS);
      }
      if (!shouldFallbackToNextProvider(upstream.status)) {
        return createOpenAICompatibleResponse(upstream, provider.name, provider.model, CORS_HEADERS);
      }
      const errorBody = await parseUpstreamErrorBody(upstream);
      const delay = providerCooldownMs(upstream.status, upstream.headers.get("retry-after"), errorBody);
      await setProviderCooldown(env, provider.id, upstream.status, delay, "HTTP " + upstream.status);
      failures.push(provider.name + ": HTTP " + upstream.status + " " + String(typeof errorBody === "string" ? errorBody : JSON.stringify(errorBody)).slice(0, 500));
    } catch (cause) {
      failures.push(`${provider.name}: ${cause instanceof Error ? cause.message : "request failed"}`);
    }
  }
  if (skippedCooldowns === results.length && earliestCooldown !== null) {
    return new Response(JSON.stringify({ error: { message: "All configured embedding providers are cooling down", type: "provider_cooldown" } }), {
      status: 503,
      headers: { ...JSON_HEADERS, ...CORS_HEADERS, "retry-after": String(Math.max(1, Math.ceil((earliestCooldown - Date.now()) / 1000))), "cache-control": "no-store" },
    });
  }
  return json({ error: { message: "All configured embedding providers failed", type: "upstream_error", details: failures } }, 502);
}

async function createModeration(request: Request, env: Env): Promise<Response> {
  if (!(await requireClient(request, env))) return error("Invalid or missing API key", 401, "authentication_error");
  const rateLimited = await consumeClientApiRequest(bearer(request), env);
  if (rateLimited) return rateLimited;
  let body: Record<string, unknown>;
  try { body = await request.json() as Record<string, unknown>; }
  catch { return error("Request body must be valid JSON"); }
  if (typeof body.model !== "string" || !body.model.trim()) return error("The model field is required");
  if (!(typeof body.input === "string" || (Array.isArray(body.input) && body.input.length > 0))) {
    return error("The input field must be a string or a non-empty array");
  }
  if (Array.isArray(body.input) && body.input.some((item) => typeof item !== "string")) {
    return error("Moderation input arrays must contain strings");
  }
  const { results } = await env.DB.prepare(
    "SELECT id, name, base_url, model, model_alias, api_key_enc, enabled, priority, platform_id, adapter_type, adapter_config_json FROM providers WHERE enabled = 1 AND platform_id IN ('custom', 'groq', 'cerebras', 'bai', 'anyapi', 'powertokens', 'mistral', 'kilo', 'ovh', 'huggingface', 'ollama', 'llm7', 'opencode', 'agnes', 'reka', 'siliconflow', 'bazaarlink', 'ainative', 'aion', 'requesty', 'nara', 'sealion', 'orcarouter', 'unorouter', 'qianfan', 'volcengine', 'longcat', 'xfyun', 'routeway', 'navy', 'xkiro', 'cheapllm', 'tokenreply', 'radeon', 'nvidia', 'openrouter') AND adapter_type = 'openai_compatible' AND model_alias = ? ORDER BY priority ASC, id ASC",
  ).bind(body.model).all<ProviderRow & { model_alias: string }>();
  if (!results.length) return error(`Model '${body.model}' is not configured`, 404, "model_not_found");
  const failures: string[] = [];
  let skippedCooldowns = 0;
  let earliestCooldown: number | null = null;
  for (const provider of results) {
    const quota = await providerQuotaBlocked(env, provider);
    if (quota.blocked) {
      failures.push(`${provider.name}: provider ${quota.metric ?? "quota"} exhausted`);
      skippedCooldowns++;
      const until = Date.now() + (quota.retryAfterSeconds ?? 60) * 1000;
      earliestCooldown = earliestCooldown === null ? until : Math.min(earliestCooldown, until);
      continue;
    }
    const cooldownUntil = await providerCooldownUntil(env, provider.id);
    if (cooldownUntil !== null && cooldownUntil > Date.now()) {
      skippedCooldowns++;
      earliestCooldown = earliestCooldown === null ? cooldownUntil : Math.min(earliestCooldown, cooldownUntil);
      continue;
    }
    try {
      const apiKey = await decryptSecret(env, provider.api_key_enc);
      const upstream = await fetchProviderWithHeaderTimeout(
        normalizeBaseUrl(provider.base_url) + "/moderations",
        {
          method: "POST",
          headers: { authorization: "Bearer " + apiKey, "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify(buildOpenAICompatibleRequest(body, provider.model)),
          signal: request.signal,
        },
        30_000,
      );
      try { await recordProviderQuota(env, provider, upstream); } catch (cause) { console.warn("[quota] observation write failed", cause instanceof Error ? cause.message : "unknown"); }
      if (upstream.ok) {
        await clearProviderCooldown(env, provider.id);
        return createOpenAICompatibleResponse(upstream, provider.name, provider.model, CORS_HEADERS);
      }
      if (!shouldFallbackToNextProvider(upstream.status)) {
        return createOpenAICompatibleResponse(upstream, provider.name, provider.model, CORS_HEADERS);
      }
      const errorBody = await parseUpstreamErrorBody(upstream);
      const delay = providerCooldownMs(upstream.status, upstream.headers.get("retry-after"), errorBody);
      await setProviderCooldown(env, provider.id, upstream.status, delay, "HTTP " + upstream.status);
      failures.push(provider.name + ": HTTP " + upstream.status + " " + String(typeof errorBody === "string" ? errorBody : JSON.stringify(errorBody)).slice(0, 500));
    } catch (cause) {
      failures.push(`${provider.name}: ${cause instanceof Error ? cause.message : "request failed"}`);
    }
  }
  if (skippedCooldowns === results.length && earliestCooldown !== null) {
    return new Response(JSON.stringify({ error: { message: "All configured moderation providers are cooling down", type: "provider_cooldown" } }), {
      status: 503,
      headers: { ...JSON_HEADERS, ...CORS_HEADERS, "retry-after": String(Math.max(1, Math.ceil((earliestCooldown - Date.now()) / 1000))), "cache-control": "no-store" },
    });
  }
  return json({ error: { message: "All configured moderation providers failed", type: "upstream_error", details: failures } }, 502);
}

async function chatCompletions(request: Request, env: Env): Promise<Response> {
  if (!(await requireClient(request, env))) {
    return error("Invalid or missing API key", 401, "authentication_error");
  }
  const rateLimited = await consumeClientApiRequest(bearer(request), env);
  if (rateLimited) return rateLimited;

  let body: Record<string, unknown>;
  try {
    body = await request.json() as Record<string, unknown>;
  } catch {
    return error("Request body must be valid JSON");
  }
  if (typeof body.model !== "string" || !body.model.trim()) {
    return error("The model field is required");
  }
  const startedAt = Date.now();

  const { results } = await env.DB.prepare(
    "SELECT id, name, base_url, model, model_alias, api_key_enc, enabled, priority, platform_id, adapter_type, adapter_config_json FROM providers WHERE enabled = 1 AND platform_id IN ('custom', 'groq', 'cerebras', 'bai', 'anyapi', 'powertokens', 'mistral', 'kilo', 'ovh', 'huggingface', 'ollama', 'llm7', 'opencode', 'agnes', 'reka', 'siliconflow', 'bazaarlink', 'ainative', 'aion', 'requesty', 'nara', 'sealion', 'orcarouter', 'unorouter', 'qianfan', 'volcengine', 'longcat', 'xfyun', 'routeway', 'navy', 'xkiro', 'cheapllm', 'tokenreply', 'radeon', 'nvidia', 'openrouter') AND adapter_type = 'openai_compatible' AND model_alias = ? ORDER BY priority ASC, id ASC",
  ).bind(body.model).all<ProviderRow & { model_alias: string }>();

  if (!results.length) {
    return error(`Model '${body.model}' is not configured`, 404, "model_not_found");
  }

  const failures: string[] = [];
  let skippedCooldowns = 0;
  let earliestCooldown: number | null = null;
  for (const provider of results) {
    const quota = await providerQuotaBlocked(env, provider);
    if (quota.blocked) {
      failures.push(`${provider.name}: provider ${quota.metric ?? "quota"} exhausted`);
      skippedCooldowns++;
      const until = Date.now() + (quota.retryAfterSeconds ?? 60) * 1000;
      earliestCooldown = earliestCooldown === null ? until : Math.min(earliestCooldown, until);
      continue;
    }
    const cooldownUntil = await providerCooldownUntil(env, provider.id);
    if (cooldownUntil !== null && cooldownUntil > Date.now()) {
      skippedCooldowns++;
      earliestCooldown = earliestCooldown === null ? cooldownUntil : Math.min(earliestCooldown, cooldownUntil);
      continue;
    }
    try {
      const apiKey = await decryptSecret(env, provider.api_key_enc);
      const url = `${normalizeBaseUrl(provider.base_url)}/chat/completions`;
      const upstreamBody = buildOpenAICompatibleRequest(body, provider.model);
      const upstream = await fetchProviderWithHeaderTimeout(url, {
        method: "POST",
        headers: {
          ...(apiKey === "no-key" && isKeylessProvider(provider.platform_id) ? {} : { "authorization": `Bearer ${apiKey}` }),
          "content-type": "application/json",
          "accept": request.headers.get("accept") || "application/json",
        },
        body: JSON.stringify(upstreamBody),
        signal: request.signal,
      }, 30_000);

      if (upstream.ok) {
        await clearProviderCooldown(env, provider.id);
        try { await recordProviderQuota(env, provider, upstream); } catch (cause) { console.warn("[quota] observation write failed", cause instanceof Error ? cause.message : "unknown"); }
        await recordRequest(env, request, provider, body, upstream, Date.now() - startedAt);
        return createOpenAICompatibleResponse(upstream, provider.name, provider.model, CORS_HEADERS);
      }
      try { await recordProviderQuota(env, provider, upstream); } catch (cause) { console.warn("[quota] observation write failed", cause instanceof Error ? cause.message : "unknown"); }

      if (!shouldFallbackToNextProvider(upstream.status)) {
        await recordRequest(env, request, provider, body, upstream, Date.now() - startedAt);
        // Preserve the complete upstream error envelope and useful headers for
        // client errors; do not truncate a structured provider diagnostic.
        return createOpenAICompatibleResponse(upstream, provider.name, provider.model, CORS_HEADERS);
      }
      const errorBody = await parseUpstreamErrorBody(upstream);
      const delay = providerCooldownMs(upstream.status, upstream.headers.get("retry-after"), errorBody);
      await setProviderCooldown(env, provider.id, upstream.status, delay, "HTTP " + upstream.status);
      const detail = String(typeof errorBody === "string" ? errorBody : JSON.stringify(errorBody)).slice(0, 500);
      failures.push(provider.name + ": HTTP " + upstream.status + " " + detail);
    } catch (cause) {
      failures.push(`${provider.name}: ${cause instanceof Error ? cause.message : "request failed"}`);
    }
  }

  if (skippedCooldowns === results.length && earliestCooldown !== null) {
    return new Response(JSON.stringify({ error: { message: "All configured providers are cooling down", type: "provider_cooldown" } }), {
      status: 503,
      headers: { ...JSON_HEADERS, ...CORS_HEADERS, "retry-after": String(Math.max(1, Math.ceil((earliestCooldown - Date.now()) / 1000))), "cache-control": "no-store" },
    });
  }
  await recordRequest(env, request, results[0], body, null, Date.now() - startedAt, failures.join("; ") || "All providers unavailable", 502);
  return json({
    error: {
      message: "All configured providers failed",
      type: "upstream_error",
      details: failures,
    },
  }, 502);
}

async function inspectProviderCatalog(
  env: Env,
  providerId: number,
  signal?: AbortSignal,
): Promise<{ response: Response; models: Array<{ id: string; name: string; owned_by?: string }> }> {
  const provider = await env.DB.prepare(
    "SELECT id, name, base_url, api_key_enc, platform_id, adapter_type, adapter_config_json FROM providers WHERE id = ?",
  ).bind(providerId).first<{
    id: number;
    name: string;
    base_url: string;
    api_key_enc: string;
    platform_id: string;
    adapter_type: string;
  }>();
  if (!provider) throw new Error("Provider not found");
  if (!isSupportedProviderAdapter(provider.platform_id, provider.adapter_type)) {
    throw new Error("Provider adapter is not supported by this Worker build");
  }
  const apiKey = await decryptSecret(env, provider.api_key_enc);
  const url = normalizeBaseUrl(provider.base_url) + "/models";
  const response = await fetchProviderWithHeaderTimeout(url, {
    method: "GET",
    headers: { authorization: "Bearer " + apiKey, accept: "application/json" },
    signal,
  }, 30_000);
  if (!response.ok) return { response, models: [] };
  const raw = await response.json() as unknown;
  const root = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const rows = Array.isArray(root.data) ? root.data : Array.isArray(root.models) ? root.models : [];
  const models = rows.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>;
    const id = typeof row.id === "string" ? row.id : typeof row.name === "string" ? row.name : typeof row.model === "string" ? row.model : null;
    if (!id) return [];
    return [{
      id,
      name: typeof row.name === "string" ? row.name : id,
      ...(typeof row.owned_by === "string" ? { owned_by: row.owned_by } : {}),
    }];
  });
  return { response, models };
}


const KEYLESS_PROVIDER_DEFAULTS = [
  {
    platformId: "kilo",
    name: "Kilo Gateway",
    baseUrl: "https://api.kilo.ai/api/gateway/v1",
    model: "nvidia/nemotron-3-super-120b-a12b:free",
    alias: "kilo/nvidia/nemotron-3-super-120b-a12b:free",
    priority: 10,
  },
] as const;

function isKeylessProvider(platformId: string): boolean {
  return platformId === "kilo" || platformId === "ovh";
}

async function ensureDefaultKeylessProviders(env: Env): Promise<void> {
  for (const item of KEYLESS_PROVIDER_DEFAULTS) {
    const existing = await env.DB.prepare(
      "SELECT id FROM providers WHERE platform_id = ? AND model_alias = ? LIMIT 1",
    ).bind(item.platformId, item.alias).first();
    if (existing) continue;
    const encrypted = await encryptSecret(env, "no-key");
    await env.DB.prepare(
      "INSERT INTO providers (name, base_url, model, model_alias, api_key_enc, enabled, priority, platform_id, adapter_type, adapter_config_json) VALUES (?, ?, ?, ?, ?, 1, ?, ?, 'openai_compatible', ?)",
    ).bind(item.name, item.baseUrl, item.model, item.alias, encrypted, item.priority, item.platformId, JSON.stringify({ keyless: true })).run();
  }
}


const IMPORT_PLATFORMS = new Set(["aclide","speka","kenari","kiosapi","beatapi","halx","aisense","classifierdev","tanod","nutrient","apinex","iteracompute","typhoon","plugsky","inferbase","simplellm","llmtr","gizmo","blockrun","moondream","jamai","nabh","zro","novai","apify","varosity","cloudinary","nyckel","apiverve","speechflow","sttai","60db","meldport","numes","pinecone","mixlayer","gonkabroker","nagaai","gradium","rime","typecast","cartesia","silvr","stackbilt","toshiv","replicavox","freetts","voidai","meganova","kado","munito","freeinference","freemodel","google","groq","cerebras","sail","electronhub","experiential","router9","septor","clod","speechify","freeai","roboflow","blaze","lucidity","airforce","dreamprompting","waterfall","bai","radeon","nvidia","mistral","openrouter","cohere","cloudflare","zhipu","ollama","kilo","pollinations","ovh","llm7","huggingface","hfspaces","opencode","agnes","reka","siliconflow","routeway","bazaarlink","ainative","aion","requesty","navy","nara","sealion","orcarouter","unorouter","xkiro","anyapi","powertokens","puter","cheapllm","llmkiwi","tokenreply","modelscope","modelscopeintl","aihorde","qianfan","volcengine","longcat","xfyun"]);
const IMPORT_PREFIXES: Record<string, string> = {
  GROQ:"groq", CEREBRAS:"cerebras", BAI:"bai", ANYAPI:"anyapi", POWERTOKENS:"powertokens",
  MISTRAL:"mistral", KILO:"kilo", OVH:"ovh", HUGGINGFACE:"huggingface", HF:"huggingface",
  OLLAMA:"ollama", LLM7:"llm7", OPENCODE:"opencode", AGNES:"agnes", REKA:"reka",
  SILICONFLOW:"siliconflow", BAZAARLINK:"bazaarlink", AINATIVE:"ainative", AION:"aion",
  REQUESTY:"requesty", NARA:"nara", SEALION:"sealion", ORCAROUTER:"orcarouter",
  UNOROUTER:"unorouter", QIANFAN:"qianfan", VOLCENGINE:"volcengine", LONGCAT:"longcat",
  XFYUN:"xfyun", ROUTEWAY:"routeway", NAVY:"navy", XKIRO:"xkiro", CHEAPLLM:"cheapllm",
  TOKENREPLY:"tokenreply", RADEON:"radeon", NVIDIA:"nvidia", OPENROUTER:"openrouter",
};
type ImportedKey = { keyName: string; keyValue: string; detectedPlatform: string | null; prefix: string; baseUrl?: string; models?: Array<{id:string;supportsTools?:boolean;supportsVision?:boolean}>; isDuplicate: boolean };
function stripJsonComments(source: string): string {
  let out = "", quote = "", escaped = false, line = false, block = false;
  for (let i=0;i<source.length;i++) {
    const c=source[i], n=source[i+1];
    if (line) { if (c==="\n") { line=false; out+=c; } else out+=" "; continue; }
    if (block) { if (c==="*"&&n==="/") { out+="  "; i++; block=false; } else out+=c==="\n"?"\n":" "; continue; }
    if (quote) { out+=c; if (escaped) escaped=false; else if (c==="\\") escaped=true; else if (c===quote) quote=""; continue; }
    if (c==='"') { quote=c; out+=c; }
    else if (c==="/"&&n==="/") { out+="  "; i++; line=true; }
    else if (c==="/"&&n==="*") { out+="  "; i++; block=true; }
    else out+=c;
  }
  return out;
}
function parseEnvPairs(source: string): Array<{name:string;value:string}> {
  const rows:Array<{name:string;value:string}>=[];
  for (const raw of source.split(/\r?\n/)) {
    const m=raw.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let value=m[2].trim();
    if ((value.startsWith('"')&&value.endsWith('"'))||(value.startsWith("'")&&value.endsWith("'"))) value=value.slice(1,-1);
    else value=value.replace(/\s+#.*$/,"").trim();
    if (value) rows.push({name:m[1],value});
  }
  return rows;
}
function inferImportedPlatform(name: string): {platform:string|null;prefix:string} {
  const upper=name.toUpperCase().replace(/_(API_KEY|KEY|TOKEN|SECRET)(?:_\d+)?$/,"");
  const platform=IMPORT_PREFIXES[upper] ?? null;
  return {platform,prefix:upper};
}
function parseImportText(source: string, filename: string): {keys:Array<Omit<ImportedKey,"isDuplicate">>;skipped:string[]} {
  const keys:Array<Omit<ImportedKey,"isDuplicate">>=[], skipped:string[]=[];
  const ext=filename.toLowerCase().split(".").pop()||"";
  if (ext==="json"||ext==="jsonc") {
    let data:any;
    try { let text=ext==="jsonc"?stripJsonComments(source):source; text=text.replace(/,\s*([}\]])/g,"$1"); data=JSON.parse(text); }
    catch { throw new Error("Invalid JSON/JSONC file"); }
    const rows=Array.isArray(data)?data:Array.isArray(data?.keys)?data.keys:[];
    for (const row of rows) {
      if (!row||typeof row!=="object") continue;
      const value=typeof row.key==="string"?row.key:typeof row.keyValue==="string"?row.keyValue:"";
      const name=String(row.label||row.keyName||row.platform||"imported");
      const platform=typeof row.platform==="string"?row.platform.toLowerCase():inferImportedPlatform(name).platform;
      if (!value.trim()) {skipped.push(name+": empty key");continue;}
      keys.push({keyName:name,keyValue:value,detectedPlatform:platform,prefix:platform?.toUpperCase()||"",...(typeof row.baseUrl==="string"?{baseUrl:row.baseUrl}:{}),...(Array.isArray(row.models)?{models:row.models.filter((m:any)=>m&&typeof m.id==="string").slice(0,200)}:{})});
    }
    if (!keys.length && !skipped.length) skipped.push("No supported key entries found in JSON file");
    return {keys,skipped};
  }
  if (ext==="csv") {
    const lines=source.split(/\r?\n/).filter(x=>x.trim());
    const parse=(line:string)=>{const out:string[]=[];let v="",q=false;for(let i=0;i<line.length;i++){const c=line[i];if(c==='"'){if(q&&line[i+1]==='"'){v+='"';i++;}else q=!q;}else if(c===","&&!q){out.push(v);v="";}else v+=c;}out.push(v);return out;};
    let start=0;if(lines[0]?.toLowerCase().startsWith("platform,"))start=1;
    for(let i=start;i<lines.length;i++){const c=parse(lines[i]);const platform=(c[0]||"").trim().toLowerCase(),value=(c[1]||"").trim();if(!platform||!value){skipped.push("CSV row "+(i+1)+": missing platform or key");continue;}keys.push({keyName:(c[2]||platform).trim(),keyValue:value,detectedPlatform:platform,prefix:platform.toUpperCase(),...(c[3]?.trim()?{baseUrl:c[3].trim()}:{})});}
    return {keys,skipped};
  }
  const pairs=parseEnvPairs(source);
  for(const pair of pairs){const inferred=inferImportedPlatform(pair.name);if(!inferred.platform){skipped.push(pair.name+": provider not recognized");continue;}keys.push({keyName:pair.name,keyValue:pair.value,detectedPlatform:inferred.platform,prefix:inferred.prefix});}
  if(!keys.length&&!skipped.length) skipped.push("No provider API keys found");
  return {keys,skipped};
}

async function adminRoute(request: Request, env: Env, url: URL): Promise<Response> {
  if (!(await requireAdmin(request, env))) return error("Admin authentication required", 401, "authentication_error");



  if (url.pathname === "/admin/overview" && request.method === "GET") {
    const providers = await env.DB.prepare("SELECT COUNT(*) AS count FROM providers").first<{ count: number }>();
    const keys = await env.DB.prepare("SELECT COUNT(*) AS count FROM client_keys WHERE enabled = 1 AND is_unified = 0").first<{ count: number }>();
    return json({ providers: providers?.count ?? 0, apiKeys: keys?.count ?? 0 });
  }

  if (url.pathname === "/admin/import-config" && request.method === "POST") {
    let input: { config?: Record<string, unknown> };
    try { input = await request.json() as { config?: Record<string, unknown> }; }
    catch { return error("Request body must be valid JSON"); }
    const providers = input.config?.customProviders;
    if (!Array.isArray(providers)) return error("No customProviders array found in configuration");
    let imported = 0, skipped = 0;
    const warnings: string[] = [];
    for (const raw of providers) {
      if (!raw || typeof raw !== "object") { skipped++; continue; }
      const p = raw as { baseUrl?: unknown; apiKey?: unknown; label?: unknown; models?: unknown[] };
      if (typeof p.baseUrl !== "string" || !Array.isArray(p.models)) { skipped++; warnings.push("Skipped an invalid custom provider entry."); continue; }
      let baseUrl: string;
      try { baseUrl = normalizeBaseUrl(p.baseUrl); } catch { skipped += p.models.length; warnings.push("Skipped provider with invalid or non-HTTPS base URL."); continue; }
      for (const rawModel of p.models) {
        const model = typeof rawModel === "string" ? rawModel : (rawModel && typeof rawModel === "object" ? (rawModel as { model?: unknown }).model : null);
        if (typeof model !== "string" || !model.trim()) { skipped++; continue; }
        const apiKey = typeof p.apiKey === "string" ? p.apiKey : "";
        const encrypted = await encryptSecret(env, apiKey);
        const name = typeof p.label === "string" && p.label.trim() ? p.label.trim() : "Imported custom provider";
        await env.DB.prepare("INSERT INTO providers (name, base_url, model, model_alias, api_key_enc, enabled, priority) VALUES (?, ?, ?, ?, ?, 1, ?)")
          .bind(name, baseUrl, model, model, encrypted, 100 + imported).run();
        imported++;
      }
    }
    if (Array.isArray(input.config?.keys) && input.config.keys.length) warnings.push("Native provider keys were not imported: this Worker MVP still needs their provider-specific adapters.");
    return json({ success: true, imported, skipped, warnings });
  }

  if (url.pathname === "/admin/providers" && request.method === "GET") {
    await ensureDefaultKeylessProviders(env);
    const { results } = await env.DB.prepare(
      "SELECT id, name, base_url, model, model_alias, platform_id, adapter_type, adapter_config_json, enabled, priority FROM providers ORDER BY priority, id",
    ).all();
    return json({ data: results });
  }

  if (url.pathname === "/admin/providers" && request.method === "POST") {
    let input: Record<string, unknown>;
    try { input = await request.json() as Record<string, unknown>; }
    catch { return error("Request body must be valid JSON"); }

    const { name, base_url, model, model_alias, api_key } = input;
    if (![name, base_url, model, model_alias].every((v) => typeof v === "string" && v.trim()) || typeof api_key !== "string" || (!api_key.trim() && !isKeylessProvider(String(input.platform_id ?? "custom")))) {
      return error("name, base_url, model and model_alias are required; API key may be blank only for supported keyless providers");
    }

    try {
      const normalizedUrl = normalizeBaseUrl(base_url as string);
      const encrypted = await encryptSecret(env, (api_key as string).trim() || "no-key");
      const adapterSelection = parseProviderAdapterSelection({
        platformId: input.platform_id,
        adapterType: input.adapter_type,
        config: input.adapter_config,
      });
      if (!adapterSelection.ok) return error(adapterSelection.message, 400, adapterSelection.code);
      if (!isCanonicalProviderBaseUrl(adapterSelection.value.platformId, normalizedUrl)) {
        return error("The base_url does not match the registered platform endpoint", 400, "invalid_request_error");
      }
      const priority = Number.isInteger(input.priority) ? Number(input.priority) : 100;
      const result = await env.DB.prepare(
        "INSERT INTO providers (name, base_url, model, model_alias, api_key_enc, enabled, priority, platform_id, adapter_type, adapter_config_json) VALUES (?, ?, ?, ?, ?, 1, ?, ?, 'openai_compatible', ?)",
      ).bind(name, normalizedUrl, model, model_alias, encrypted, priority, adapterSelection.value.platformId, adapterSelection.value.configJson).run();
      return json({ success: true, id: result.meta.last_row_id }, 201);
    } catch (cause) {
      return error(cause instanceof Error ? cause.message : "Could not save provider");
    }
  }

  const providerHealthMatch = url.pathname.match(/^\/admin\/providers\/(\d+)\/(health|models)$/);
  if (providerHealthMatch && request.method === "GET") {
    const providerId = Number(providerHealthMatch[1]);
    const mode = providerHealthMatch[2];
    const started = Date.now();
    try {
      const { response, models } = await inspectProviderCatalog(env, providerId, request.signal);
      const latencyMs = Date.now() - started;
      if (mode === "health") {
        return json({
          providerId,
          status: response.ok && models.length >= 0 ? "healthy" : response.status === 429 || response.status >= 500 ? "degraded" : "unhealthy",
          httpStatus: response.status,
          latencyMs,
          modelCount: models.length,
        });
      }
      if (!response.ok) return error("Provider model discovery failed with HTTP " + response.status, 502, "upstream_error");
      return json({ providerId, data: models });
    } catch (cause) {
      if (mode === "health") {
        return json({
          providerId,
          status: "unreachable",
          latencyMs: Date.now() - started,
          error: cause instanceof Error ? cause.message : "Provider request failed",
        }, 200);
      }
      return error(cause instanceof Error ? cause.message : "Provider model discovery failed", 502, "upstream_error");
    }
  }

  const providerMatch = url.pathname.match(/^\/admin\/providers\/(\d+)$/);
  if (providerMatch && request.method === "GET") {
    const provider = await env.DB.prepare(`
      SELECT id, name, base_url, model, model_alias, platform_id, adapter_type, adapter_config_json, enabled, priority, created_at
      FROM providers WHERE id = ?
    `).bind(Number(providerMatch[1])).first();
    return provider ? json(provider) : error("Provider not found", 404, "provider_not_found");
  }
  if (providerMatch && request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM providers WHERE id = ?").bind(Number(providerMatch[1])).run();
    return json({ success: true });
  }
  if (providerMatch && request.method === "PATCH") {
    let input: Record<string, unknown>;
    try { input = await request.json() as Record<string, unknown>; }
    catch { return error("Request body must be valid JSON"); }
    const updates: string[] = [];
    const values: unknown[] = [];
    if (input.enabled !== undefined) {
      if (typeof input.enabled !== "boolean") return error("enabled must be a boolean");
      updates.push("enabled = ?");
      values.push(input.enabled ? 1 : 0);
    }
    if (input.priority !== undefined) {
      if (!Number.isSafeInteger(input.priority)) return error("priority must be a safe integer");
      updates.push("priority = ?");
      values.push(input.priority);
    }
    for (const field of ["name", "model", "model_alias"] as const) {
      const value = input[field];
      if (value !== undefined) {
        if (typeof value !== "string" || !value.trim()) return error(field + " must be a non-empty string");
        updates.push(field + " = ?");
        values.push(value.trim());
      }
    }
    if (input.base_url !== undefined) {
      if (typeof input.base_url !== "string") return error("base_url must be a string");
      try {
        updates.push("base_url = ?");
        values.push(normalizeBaseUrl(input.base_url));
      } catch (cause) {
        return error(cause instanceof Error ? cause.message : "Invalid provider URL");
      }
    }
    if (input.api_key !== undefined) {
      if (typeof input.api_key !== "string" || !input.api_key.trim()) return error("api_key must be a non-empty string");
      updates.push("api_key_enc = ?");
      values.push(await encryptSecret(env, input.api_key));
    }
    if (!updates.length) return error("Provide at least one provider field to update");
    values.push(Number(providerMatch[1]));
    await env.DB.prepare("UPDATE providers SET " + updates.join(", ") + " WHERE id = ?").bind(...values).run();
    return json({ success: true });
  }

  if (url.pathname === "/admin/api-keys" && request.method === "GET") {
    const { results } = await env.DB.prepare(
      "SELECT id, label, enabled, created_at FROM client_keys WHERE is_unified = 0 ORDER BY id DESC",
    ).all();
    return json({ data: results });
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

  const apiKeyMatch = url.pathname.match(/^\/admin\/api-keys\/(\d+)$/);
  if (apiKeyMatch && request.method === "PATCH") {
    let input: { enabled?: unknown; label?: unknown };
    try { input = await request.json() as { enabled?: unknown; label?: unknown }; }
    catch { return error("Request body must be valid JSON"); }
    const updates: string[] = [];
    const values: unknown[] = [];
    if (input.enabled !== undefined) {
      if (typeof input.enabled !== "boolean") return error("enabled must be a boolean");
      updates.push("enabled = ?");
      values.push(input.enabled ? 1 : 0);
    }
    if (input.label !== undefined) {
      if (typeof input.label !== "string" || !input.label.trim()) return error("label must be a non-empty string");
      updates.push("label = ?");
      values.push(input.label.trim().slice(0, 100));
    }
    if (!updates.length) return error("Provide enabled and/or label to update");
    values.push(Number(apiKeyMatch[1]));
    await env.DB.prepare("UPDATE client_keys SET " + updates.join(", ") + " WHERE id = ?").bind(...values).run();
    return json({ success: true });
  }
  if (apiKeyMatch && request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM client_keys WHERE id = ?").bind(Number(apiKeyMatch[1])).run();
    return json({ success: true });
  }

  return error("Admin route not found", 404);
}

const VERSIONLESS_API_ALIASES: Record<string, string> = {
  "/chat/completions": "/v1/chat/completions",
  "/completions": "/v1/completions",
  "/responses": "/v1/responses",
  "/embeddings": "/v1/embeddings",
  "/moderations": "/v1/moderations",
  "/messages": "/v1/messages",
};

function normalizeApiCompatibilityPath(pathname: string): string {
  if (VERSIONLESS_API_ALIASES[pathname]) return VERSIONLESS_API_ALIASES[pathname];
  if (pathname.startsWith("/v1/v1/")) return pathname.slice(3);
  if (pathname.startsWith("/v1beta/v1beta/")) return pathname.slice(7);
  return pathname;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    url.pathname = normalizeApiCompatibilityPath(url.pathname);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
    const bootstrap = await bootstrapRoute(request, env, url);
    if (bootstrap) return bootstrap;
    if (url.pathname === "/health" && request.method === "GET") {
      return json({ status: "ok", service: "freellmapi-cloudflare" });
    }
    if (url.pathname.startsWith("/api/analytics")) {
      if (!(await requireAdmin(request, env))) return error("Authentication required", 401, "authentication_error");
      return handleAnalytics(request, env, url);
    }
    if (url.pathname === "/v1/models" && request.method === "GET") {
      if (!(await requireClient(request, env))) return error("Invalid or missing API key", 401, "authentication_error");
      const rateLimited = await consumeClientApiRequest(bearer(request), env);
      if (rateLimited) return rateLimited;
      return listModels(env);
    }
    const modelRoute = url.pathname.match(/^\/v1\/models\/([^/]+)$/);
    if (modelRoute && request.method === "GET") {
      if (!(await requireClient(request, env))) return error("Invalid or missing API key", 401, "authentication_error");
      const rateLimited = await consumeClientApiRequest(bearer(request), env);
      if (rateLimited) return rateLimited;
      let modelId: string;
      try { modelId = decodeURIComponent(modelRoute[1]); } catch { return error("Invalid model identifier"); }
      return getModel(env, modelId);
    }
    if (url.pathname === "/v1/chat/completions" && request.method === "POST") {
      return chatCompletions(request, env);
    }
    if (url.pathname === "/v1/responses" && request.method === "POST") {
      return responsesRequest(request, env);
    }
    if (url.pathname === "/v1/completions" && request.method === "POST") {
      return legacyCompletions(request, env);
    }
    if (url.pathname === "/v1/messages" && request.method === "POST") {
      return anthropicMessages(request, env);
    }
    if (url.pathname === "/api/tags" && request.method === "GET") {
      return ollamaTags(request, env);
    }
    if (url.pathname === "/api/chat" && request.method === "POST") {
      return ollamaRequest(request, env, false);
    }
    if (url.pathname === "/api/generate" && request.method === "POST") {
      return ollamaRequest(request, env, true);
    }
    if (url.pathname === "/v1/embeddings" && request.method === "POST") {
      return createEmbeddings(request, env);
    }
    if (url.pathname === "/v1/moderations" && request.method === "POST") {
      return createModeration(request, env);
    }
    const geminiRoute = url.pathname.match(/^\/v1beta\/models\/([^:]+):(generateContent|streamGenerateContent)$/);
    if (geminiRoute && request.method === "POST") {
      let model: string;
      try { model = decodeURIComponent(geminiRoute[1]); } catch { return geminiError("Invalid model identifier"); }
      return geminiGenerateContent(request, env, model, geminiRoute[2] === "streamGenerateContent");
    }
    if (url.pathname === "/admin" || url.pathname === "/admin/") {
      return new Response(DASHBOARD_HTML, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    }
    if (url.pathname.startsWith("/admin/")) return adminRoute(request, env, url);

    // Never let an unported API/protocol route fall through to the SPA HTML.
    // This makes missing parity explicit instead of returning index.html with
    // status 200 and causing opaque JSON parse errors in the original client.
    if (
      url.pathname === "/api" || url.pathname.startsWith("/api/") ||
      url.pathname === "/v1" || url.pathname.startsWith("/v1/") ||
      url.pathname === "/v1beta" || url.pathname.startsWith("/v1beta/") ||
      url.pathname === "/mcp" || url.pathname.startsWith("/mcp/")
    ) {
      return error("This API route has not been ported to the Cloudflare Worker yet.", 501, "not_implemented");
    }

    // The original React/Vite dashboard is served by Workers Static Assets.
    // Non-API requests fall through to the asset binding, including SPA deep links.
    return env.ASSETS.fetch(request);
  },
};
