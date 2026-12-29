import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker, { type Env } from '../../../../cloudflare/worker/src/index.js';

type SqlStatement = {
  get: (...params: unknown[]) => unknown;
  all: (...params: unknown[]) => unknown[];
  run: (...params: unknown[]) => { changes: number; lastInsertRowid: number | bigint };
};

class SqliteD1Statement {
  private params: unknown[] = [];

  constructor(private readonly statement: SqlStatement) {}

  bind(...params: unknown[]): this {
    this.params = params;
    return this;
  }

  async first<T = unknown>(): Promise<T | null> {
    return (this.statement.get(...this.params) ?? null) as T | null;
  }

  async all<T = unknown>(): Promise<{ results: T[] }> {
    return { results: this.statement.all(...this.params) as T[] };
  }

  runSync() {
    const result = this.statement.run(...this.params);
    return {
      success: true,
      meta: { changes: result.changes, last_row_id: Number(result.lastInsertRowid) },
    };
  }

  async run() {
    return this.runSync();
  }
}

class SqliteD1 {
  constructor(private readonly db: InstanceType<typeof Database>) {}

  prepare(sql: string): SqliteD1Statement {
    return new SqliteD1Statement(this.db.prepare(sql) as unknown as SqlStatement);
  }

  async batch(statements: SqliteD1Statement[]) {
    const transaction = this.db.transaction(() => statements.map((statement) => statement.runSync()));
    return transaction();
  }
}

const SCHEMA = `
CREATE TABLE providers (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, base_url TEXT NOT NULL,
  model TEXT NOT NULL, model_alias TEXT NOT NULL, api_key_enc TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1, priority INTEGER NOT NULL DEFAULT 100,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE provider_cooldowns (
  provider_id INTEGER PRIMARY KEY REFERENCES providers(id) ON DELETE CASCADE,
  cooldown_until INTEGER NOT NULL, status_code INTEGER NOT NULL, retry_after_ms INTEGER NOT NULL, reason TEXT, updated_at INTEGER NOT NULL
);
CREATE TABLE client_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT, key_hash TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL DEFAULT 'API key', enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE dashboard_admins (
  id INTEGER PRIMARY KEY CHECK(id = 1), password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL, email TEXT
);
CREATE UNIQUE INDEX idx_dashboard_admins_email ON dashboard_admins(email) WHERE email IS NOT NULL;
CREATE TABLE dashboard_sessions (
  token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE system_secrets (name TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE dashboard_login_attempts (
  email_hash TEXT PRIMARY KEY, window_started_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, blocked_until INTEGER
);
CREATE TABLE dashboard_password_resets (
  id INTEGER PRIMARY KEY CHECK(id = 1), code_hash TEXT, expires_at INTEGER,
  last_requested_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE client_api_rate_limits (
  key_hash TEXT PRIMARY KEY, window_started_at INTEGER NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0
);
`;

async function call(path: string, method = 'GET', body?: unknown, token?: string, env?: Env): Promise<Response> {
  const request = new Request('https://worker.test' + path, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token ? { authorization: 'Bearer ' + token } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!env) throw new Error('Test environment is required');
  return worker.fetch(request, env);
}

describe('Cloudflare Worker dashboard auth lifecycle', () => {
  let db: InstanceType<typeof Database>;
  let env: Env;

  beforeEach(() => {
    db = new Database(':memory:');
    db.exec(SCHEMA);
    env = {
      DB: new SqliteD1(db),
      ASSETS: { fetch: async () => new Response('asset') },
      SETUP_CODE: 'test-setup-code',
    } as unknown as Env;
  });

  afterEach(() => {
    db.close();
    vi.restoreAllMocks();
  });

  async function setup(): Promise<string> {
    const response = await call('/api/auth/setup', 'POST', {
      email: 'admin@example.test',
      password: 'correct-horse-battery',
      setupCode: 'test-setup-code',
    }, undefined, env);
    expect(response.status).toBe(201);
    return ((await response.json()) as { token: string }).token;
  }

  async function addProvider(
    adminToken: string,
    name: string,
    modelAlias: string,
    model: string,
    priority: number,
  ): Promise<void> {
    const response = await call('/admin/providers', 'POST', {
      name,
      base_url: 'https://api.example.test/v1',
      model,
      model_alias: modelAlias,
      api_key: 'upstream-secret',
      priority,
    }, adminToken, env);
    expect(response.status).toBe(201);
  }

  async function createClientKey(adminToken: string): Promise<string> {
    const response = await call('/admin/api-keys', 'POST', { label: 'Worker integration test' }, adminToken, env);
    expect(response.status).toBe(201);
    return ((await response.json()) as { key: string }).key;
  }

  it('advertises the methods required by the dashboard admin API', async () => {
    const response = await worker.fetch(new Request('https://worker.test/admin/providers', {
      method: 'OPTIONS',
      headers: { origin: 'https://dashboard.example.test' },
    }), env);
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-methods')).toContain('PATCH');
    expect(response.headers.get('access-control-allow-methods')).toContain('DELETE');
    expect(response.headers.get('access-control-allow-headers')).toContain('authorization');
    expect(response.headers.get('access-control-allow-headers')).toContain('x-api-key');
    expect(response.headers.get('access-control-allow-headers')).toContain('x-goog-api-key');
    expect(response.headers.get('access-control-allow-headers')).toContain('anthropic-version');
  });

  it('requires the setup code and disables the legacy public setup bypass', async () => {
    const missingCode = await call('/api/auth/setup', 'POST', {
      email: 'admin@example.test', password: 'correct-horse-battery',
    }, undefined, env);
    expect(missingCode.status).toBe(403);
    expect((await missingCode.json() as { error: { type: string } }).error.type).toBe('setup_code_required');

    const legacy = await call('/admin/setup', 'POST', { password: 'long-enough-password' }, undefined, env);
    expect(legacy.status).toBe(410);
  });

  it('supports email changes and password changes with session invalidation', async () => {
    const token = await setup();
    const changedEmail = await call('/api/auth/change-email', 'POST', {
      currentPassword: 'correct-horse-battery',
      newEmail: 'new-admin@example.test',
    }, token, env);
    expect(changedEmail.status).toBe(200);
    expect((await changedEmail.json() as { email: string }).email).toBe('new-admin@example.test');

    const changedPassword = await call('/api/auth/change-password', 'POST', {
      currentPassword: 'correct-horse-battery',
      newPassword: 'new-correct-horse-battery',
    }, token, env);
    expect(changedPassword.status).toBe(200);
    expect((await changedPassword.json() as { success: boolean }).success).toBe(true);

    const oldSession = await call('/api/auth/me', 'GET', undefined, token, env);
    expect(oldSession.status).toBe(401);
    const oldLogin = await call('/api/auth/login', 'POST', {
      email: 'new-admin@example.test', password: 'correct-horse-battery',
    }, undefined, env);
    expect(oldLogin.status).toBe(401);
    const newLogin = await call('/api/auth/login', 'POST', {
      email: 'new-admin@example.test', password: 'new-correct-horse-battery',
    }, undefined, env);
    expect(newLogin.status).toBe(200);
  });

  it('deduplicates model aliases and retrieves encoded model IDs', async () => {
    const adminToken = await setup();
    await addProvider(adminToken, 'Fallback Provider', 'public/model', 'vendor/fallback', 20);
    await addProvider(adminToken, 'Primary Provider', 'public/model', 'vendor/primary', 10);
    const clientKey = await createClientKey(adminToken);

    const unauthenticated = await call('/v1/models', 'GET', undefined, undefined, env);
    expect(unauthenticated.status).toBe(401);
    const list = await call('/v1/models', 'GET', undefined, clientKey, env);
    expect(list.status).toBe(200);
    const catalog = await list.json() as { data: Array<{ id: string; created: number; owned_by: string }> };
    expect(catalog.data).toHaveLength(1);
    expect(catalog.data[0]).toMatchObject({ id: 'public/model', created: expect.any(Number), owned_by: 'Primary Provider' });

    const detail = await call('/v1/models/public%2Fmodel', 'GET', undefined, clientKey, env);
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({ id: 'public/model', object: 'model', created: expect.any(Number), owned_by: 'Primary Provider' });
    const missing = await call('/v1/models/not-configured', 'GET', undefined, clientKey, env);
    expect(missing.status).toBe(404);
    expect((await missing.json() as { error: { type: string } }).error.type).toBe('model_not_found');

    const providers = await call('/admin/providers', 'GET', undefined, adminToken, env);
    const providerRows = await providers.json() as { data: Array<{ id: number; name: string }> };
    const primaryId = providerRows.data.find((provider) => provider.name === 'Primary Provider')?.id;
    expect(primaryId).toBeDefined();
    const providerDetail = await call('/admin/providers/' + primaryId, 'GET', undefined, adminToken, env);
    const safeProvider = await providerDetail.json() as Record<string, unknown>;
    expect(safeProvider).toMatchObject({ name: 'Primary Provider', model: 'vendor/primary' });
    expect(safeProvider).not.toHaveProperty('api_key_enc');
    const updatedProvider = await call('/admin/providers/' + primaryId, 'PATCH', {
      model: 'vendor/primary-v2', api_key: 'rotated-upstream-secret',
    }, adminToken, env);
    expect(updatedProvider.status).toBe(200);
    const afterEdit = await call('/admin/providers/' + primaryId, 'GET', undefined, adminToken, env);
    expect(await afterEdit.json()).toMatchObject({ model: 'vendor/primary-v2' });
    const badEndpoint = await call('/admin/providers/' + primaryId, 'PATCH', {
      base_url: 'http://localhost:11434/v1',
    }, adminToken, env);
    expect(badEndpoint.status).toBe(400);
    const reprioritized = await call('/admin/providers/' + primaryId, 'PATCH', { priority: 30 }, adminToken, env);
    expect(reprioritized.status).toBe(200);
    const updatedList = await call('/v1/models', 'GET', undefined, clientKey, env);
    const updatedCatalog = await updatedList.json() as { data: Array<{ owned_by: string }> };
    expect(updatedCatalog.data[0].owned_by).toBe('Fallback Provider');

    const fallbackId = providerRows.data.find((provider) => provider.name === 'Fallback Provider')?.id;
    expect(fallbackId).toBeDefined();
    await call('/admin/providers/' + fallbackId, 'PATCH', { enabled: false }, adminToken, env);
    const afterDisable = await call('/v1/models', 'GET', undefined, clientKey, env);
    expect((await afterDisable.json() as { data: Array<{ owned_by: string }> }).data[0].owned_by).toBe('Primary Provider');

    const invalidPriority = await call('/admin/providers/' + primaryId, 'PATCH', { priority: 1.5 }, adminToken, env);
    expect(invalidPriority.status).toBe(400);
    const removed = await call('/admin/providers/' + primaryId, 'DELETE', undefined, adminToken, env);
    expect(removed.status).toBe(200);
    const emptyCatalog = await call('/v1/models', 'GET', undefined, clientKey, env);
    expect((await emptyCatalog.json() as { data: unknown[] }).data).toHaveLength(0);
  });

  it('checks provider health and discovers models without exposing credentials', async () => {
    const adminToken = await setup();
    await addProvider(adminToken, 'Catalog Provider', 'catalog-model', 'vendor/catalog-model', 10);
    const providers = await call('/admin/providers', 'GET', undefined, adminToken, env);
    const rows = await providers.json() as { data: Array<{ id: number }> };
    const providerId = rows.data[0].id;
    const catalog = JSON.stringify({
      data: [
        { id: 'vendor/catalog-model', object: 'model', owned_by: 'Vendor' },
        { id: 'vendor/another-model', object: 'model', owned_by: 'Vendor' },
      ],
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(catalog, { headers: { 'content-type': 'application/json' } }),
    );
    const health = await call('/admin/providers/' + providerId + '/health', 'GET', undefined, adminToken, env);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ providerId, status: 'healthy', httpStatus: 200, modelCount: 2 });
    const models = await call('/admin/providers/' + providerId + '/models', 'GET', undefined, adminToken, env);
    expect(await models.json()).toMatchObject({
      providerId,
      data: [{ id: 'vendor/catalog-model', name: 'vendor/catalog-model', owned_by: 'Vendor' }],
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy.mock.calls[0][1]?.headers).toMatchObject({ authorization: 'Bearer upstream-secret' });
    const detail = await call('/admin/providers/' + providerId, 'GET', undefined, adminToken, env);
    expect(await detail.text()).not.toContain('upstream-secret');
  });

  it('reports provider authentication failures as unhealthy without leaking credentials', async () => {
    const adminToken = await setup();
    await addProvider(adminToken, 'Invalid Provider', 'invalid-model', 'vendor/invalid', 10);
    const providers = await call('/admin/providers', 'GET', undefined, adminToken, env);
    const providerId = ((await providers.json()) as { data: Array<{ id: number }> }).data[0].id;
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"error":"invalid key"}', {
      status: 401, headers: { 'content-type': 'application/json' },
    }));
    const health = await call('/admin/providers/' + providerId + '/health', 'GET', undefined, adminToken, env);
    expect(await health.json()).toMatchObject({ status: 'unhealthy', httpStatus: 401 });
  });

  it('rejects local or non-HTTPS provider endpoints before persistence', async () => {
    const adminToken = await setup();
    const rejected = await call('/admin/providers', 'POST', {
      name: 'Local Ollama',
      base_url: 'http://127.0.0.1:11434/v1',
      model: 'llama3',
      model_alias: 'local-llama',
      api_key: 'not-used',
    }, adminToken, env);
    expect(rejected.status).toBe(400);
    const providers = await call('/admin/providers', 'GET', undefined, adminToken, env);
    expect((await providers.json() as { data: unknown[] }).data).toHaveLength(0);
  });

  it('lists API keys without hashes and supports disable, re-enable and revoke', async () => {
    const adminToken = await setup();
    const clientKey = await createClientKey(adminToken);
    const listed = await call('/admin/api-keys', 'GET', undefined, adminToken, env);
    const rows = await listed.json() as { data: Array<Record<string, unknown>> };
    expect(listed.status).toBe(200);
    expect(rows.data).toHaveLength(1);
    expect(rows.data[0]).not.toHaveProperty('key_hash');
    const keyId = Number(rows.data[0].id);

    const disabled = await call('/admin/api-keys/' + keyId, 'PATCH', { enabled: false }, adminToken, env);
    expect(disabled.status).toBe(200);
    const rejected = await call('/v1/models', 'GET', undefined, clientKey, env);
    expect(rejected.status).toBe(401);

    await call('/admin/api-keys/' + keyId, 'PATCH', { enabled: true }, adminToken, env);
    const reenabled = await call('/v1/models', 'GET', undefined, clientKey, env);
    expect(reenabled.status).toBe(200);
    const renamed = await call('/admin/api-keys/' + keyId, 'PATCH', { label: 'Renamed test key' }, adminToken, env);
    expect(renamed.status).toBe(200);
    const renamedList = await call('/admin/api-keys', 'GET', undefined, adminToken, env);
    expect((await renamedList.json() as { data: Array<{ label: string }> }).data[0].label).toBe('Renamed test key');

    const revoked = await call('/admin/api-keys/' + keyId, 'DELETE', undefined, adminToken, env);
    expect(revoked.status).toBe(200);
    const afterRevoke = await call('/v1/models', 'GET', undefined, clientKey, env);
    expect(afterRevoke.status).toBe(401);
  });

  it('rewrites the upstream model while preserving request fields and streaming response', async () => {
    const adminToken = await setup();
    await addProvider(adminToken, 'Primary Provider', 'public-model', 'vendor/model-a', 10);
    const clientKey = await createClientKey(adminToken);
    const upstreamBody = JSON.stringify({
      id: 'chatcmpl_fixture',
      object: 'chat.completion',
      model: 'vendor/model-a',
      choices: [{ index: 0, message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' }],
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(upstreamBody, { headers: { 'content-type': 'application/json', 'x-request-id': 'req_fixture' } }),
    );
    const response = await call('/v1/chat/completions', 'POST', {
      model: 'public-model',
      messages: [{ role: 'user', content: 'Hello' }],
      temperature: 0.25,
      stream: false,
    }, clientKey, env);

    expect(response.status).toBe(200);
    expect(response.headers.get('x-freellmapi-provider')).toBe('Primary Provider');
    expect(response.headers.get('x-request-id')).toBe('req_fixture');
    const sent = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body)) as Record<string, unknown>;
    expect(sent).toMatchObject({
      model: 'vendor/model-a',
      messages: [{ role: 'user', content: 'Hello' }],
      temperature: 0.25,
      stream: false,
    });
    expect(await response.text()).toBe(upstreamBody);
  });

  it('streams Ollama chat as newline-delimited JSON', async () => {
    const adminToken = await setup();
    await addProvider(adminToken, 'Ollama Stream Provider', 'ollama-stream', 'vendor/ollama-stream', 10);
    const clientKey = await createClientKey(adminToken);
    const sse = [
      'data: {"model":"vendor/ollama-stream","created":1,"choices":[{"delta":{"content":"hello"},"finish_reason":null}]}',
      '',
      'data: {"model":"vendor/ollama-stream","created":1,"choices":[{"delta":{},"finish_reason":"stop"}]}',
      '',
      'data: [DONE]',
      '',
    ].join('\n');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(sse, {
      headers: { 'content-type': 'text/event-stream' },
    }));
    const response = await call('/api/chat', 'POST', {
      model: 'ollama-stream',
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    }, clientKey, env);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/x-ndjson');
    const lines = (await response.text()).trim().split('\n');
    expect(JSON.parse(lines[0])).toMatchObject({ message: { content: 'hello' }, done: false });
    expect(JSON.parse(lines[lines.length - 1])).toMatchObject({ done: true, done_reason: 'stop' });
  });

  it('serves Ollama tags, chat and generate routes through configured providers', async () => {
    const adminToken = await setup();
    await addProvider(adminToken, 'Ollama Bridge Provider', 'ollama-alias', 'vendor/ollama-upstream', 10);
    const clientKey = await createClientKey(adminToken);
    const tags = await call('/api/tags', 'GET', undefined, clientKey, env);
    expect(await tags.json()).toMatchObject({
      models: [{ name: 'ollama-alias', model: 'ollama-alias', details: { family: 'openai-compatible' } }],
    });

    const upstreamBody = JSON.stringify({
      id: 'chatcmpl_ollama',
      object: 'chat.completion',
      created: 1,
      model: 'vendor/ollama-upstream',
      choices: [{ index: 0, message: { role: 'assistant', content: 'Ollama bridge answer' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 3, completion_tokens: 4 },
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(upstreamBody, { headers: { 'content-type': 'application/json' } }),
    );
    const chat = await call('/api/chat', 'POST', {
      model: 'ollama-alias',
      messages: [{ role: 'user', content: 'hello' }],
      stream: false,
      options: { temperature: 0.2, num_predict: 60 },
    }, clientKey, env);
    expect(chat.status).toBe(200);
    expect(await chat.json()).toMatchObject({
      model: 'vendor/ollama-upstream',
      message: { role: 'assistant', content: 'Ollama bridge answer' },
      done: true,
      prompt_eval_count: 3,
      eval_count: 4,
    });
    expect(JSON.parse(String(fetchSpy.mock.calls[0][1]?.body))).toMatchObject({
      model: 'vendor/ollama-upstream',
      messages: [{ role: 'user', content: 'hello' }],
      stream: false,
      temperature: 0.2,
      max_tokens: 60,
    });

    fetchSpy.mockReset();
    fetchSpy.mockResolvedValue(new Response(upstreamBody, { headers: { 'content-type': 'application/json' } }));
    const generate = await call('/api/generate', 'POST', {
      model: 'ollama-alias', prompt: 'write', system: 'be brief', stream: false,
    }, clientKey, env);
    expect(generate.status).toBe(200);
    expect(await generate.json()).toMatchObject({ response: 'Ollama bridge answer', done: true });
  });

  it('serves Anthropic Messages using x-api-key and maps the response shape', async () => {
    const adminToken = await setup();
    await addProvider(adminToken, 'Anthropic Bridge Provider', 'anthropic-alias', 'vendor/anthropic-upstream', 10);
    const clientKey = await createClientKey(adminToken);
    const upstreamBody = JSON.stringify({
      id: 'chatcmpl_anthropic',
      object: 'chat.completion',
      model: 'vendor/anthropic-upstream',
      choices: [{ index: 0, message: { role: 'assistant', content: 'Hello from Messages API' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 8, completion_tokens: 6, total_tokens: 14 },
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(upstreamBody, { headers: { 'content-type': 'application/json' } }),
    );
    const response = await worker.fetch(new Request('https://worker.test/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': clientKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'anthropic-alias',
        max_tokens: 100,
        system: 'Be concise.',
        messages: [{ role: 'user', content: 'Say hello.' }],
        temperature: 0.25,
      }),
    }), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      type: 'message',
      role: 'assistant',
      content: [{ type: 'text', text: 'Hello from Messages API' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 8, output_tokens: 6 },
    });
    const sent = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body)) as Record<string, unknown>;
    expect(sent).toMatchObject({
      model: 'vendor/anthropic-upstream',
      messages: [
        { role: 'system', content: 'Be concise.' },
        { role: 'user', content: 'Say hello.' },
      ],
      max_tokens: 100,
      temperature: 0.25,
    });
  });

  it('requires Anthropic version and rejects missing client credentials', async () => {
    const adminToken = await setup();
    const clientKey = await createClientKey(adminToken);
    const missingVersion = await worker.fetch(new Request('https://worker.test/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': clientKey },
      body: JSON.stringify({ model: 'm', max_tokens: 20, messages: [{ role: 'user', content: 'hi' }] }),
    }), env);
    expect(missingVersion.status).toBe(400);
    const missingCredential = await worker.fetch(new Request('https://worker.test/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: 'm', max_tokens: 20, messages: [{ role: 'user', content: 'hi' }] }),
    }), env);
    expect(missingCredential.status).toBe(401);
  });

  it('serves Gemini generateContent using the x-goog-api-key client credential', async () => {
    const adminToken = await setup();
    await addProvider(adminToken, 'Gemini Bridge Provider', 'gemini-alias', 'vendor/gemini-upstream', 10);
    const clientKey = await createClientKey(adminToken);
    const upstreamBody = JSON.stringify({
      id: 'chatcmpl_gemini',
      object: 'chat.completion',
      model: 'vendor/gemini-upstream',
      choices: [{ index: 0, message: { role: 'assistant', content: 'Hello from Gemini bridge' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 },
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(upstreamBody, { headers: { 'content-type': 'application/json' } }),
    );
    const response = await worker.fetch(new Request('https://worker.test/v1beta/models/gemini-alias:generateContent', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': clientKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: 'Be helpful' }] },
        contents: [{ role: 'user', parts: [{ text: 'Say hello' }] }],
        generationConfig: { temperature: 0.3, maxOutputTokens: 64 },
      }),
    }), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      candidates: [{ content: { role: 'model', parts: [{ text: 'Hello from Gemini bridge' }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 4, totalTokenCount: 9 },
    });
    const sent = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body)) as Record<string, unknown>;
    expect(sent).toMatchObject({
      model: 'vendor/gemini-upstream',
      messages: [
        { role: 'system', content: 'Be helpful' },
        { role: 'user', content: 'Say hello' },
      ],
      temperature: 0.3,
      max_tokens: 64,
    });
  });

  it('serves Gemini streamGenerateContent as Gemini SSE events', async () => {
    const adminToken = await setup();
    await addProvider(adminToken, 'Gemini Streaming Provider', 'gemini-stream', 'vendor/gemini-stream', 10);
    const clientKey = await createClientKey(adminToken);
    const sse = [
      'data: {"id":"chat-1","object":"chat.completion.chunk","created":1,"model":"vendor/gemini-stream","choices":[{"index":0,"delta":{"content":"hello"},"finish_reason":null}]}',
      '',
      'data: [DONE]',
      '',
    ].join('\n');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(sse, {
      headers: { 'content-type': 'text/event-stream' },
    }));
    const response = await worker.fetch(new Request('https://worker.test/v1beta/models/gemini-stream:streamGenerateContent?alt=sse', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': clientKey },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'hello' }] }] }),
    }), env);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const result = await response.text();
    expect(result).toContain('"candidates"');
    expect(result).toContain('"text":"hello"');
    expect(result).not.toContain('"finishReason":"STOP"');
  });

  it('translates legacy Completions SSE events into text_completion chunks', async () => {
    const adminToken = await setup();
    await addProvider(adminToken, 'Legacy Streaming Provider', 'legacy-stream', 'vendor/legacy-stream', 10);
    const clientKey = await createClientKey(adminToken);
    const sse = [
      'data: {"id":"chat-stream","object":"chat.completion.chunk","created":1,"model":"vendor/legacy-stream","choices":[{"index":0,"delta":{"content":"streamed"},"finish_reason":null}]}',
      '',
      'data: [DONE]',
      '',
    ].join('\n');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(sse, {
      headers: { 'content-type': 'text/event-stream' },
    }));
    const response = await call('/v1/completions', 'POST', {
      model: 'legacy-stream', prompt: 'stream this', stream: true,
    }, clientKey, env);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const text = await response.text();
    expect(text).toContain('"object":"text_completion"');
    expect(text).toContain('"text":"streamed"');
    expect(text).toContain('data: [DONE]');
  });

  it('serves legacy /v1/completions through the configured chat provider', async () => {
    const adminToken = await setup();
    await addProvider(adminToken, 'Legacy Completion Provider', 'legacy-model', 'vendor/legacy-model', 10);
    const clientKey = await createClientKey(adminToken);
    const upstreamBody = JSON.stringify({
      id: 'chatcmpl_legacy',
      object: 'chat.completion',
      created: 123,
      model: 'vendor/legacy-model',
      choices: [{ index: 0, message: { role: 'assistant', content: 'A short answer.' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 },
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(upstreamBody, { headers: { 'content-type': 'application/json' } }),
    );
    const response = await call('/v1/completions', 'POST', {
      model: 'legacy-model',
      prompt: 'Give me a short answer.',
      max_tokens: 40,
      temperature: 0.2,
    }, clientKey, env);
    expect(response.status).toBe(200);
    const body = await response.json() as {
      object: string; choices: Array<{ text: string; finish_reason: string }>;
    };
    expect(body.object).toBe('text_completion');
    expect(body.choices[0]).toMatchObject({ text: 'A short answer.', finish_reason: 'stop' });
    const sent = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body)) as Record<string, unknown>;
    expect(sent).toMatchObject({
      model: 'vendor/legacy-model',
      messages: [{ role: 'user', content: 'Give me a short answer.' }],
      max_tokens: 40,
      temperature: 0.2,
    });
  });

  it('applies the shared provider cooldown to embeddings as well as chat', async () => {
    const adminToken = await setup();
    await addProvider(adminToken, 'Limited Embeddings', 'embed-cooldown', 'vendor/embed-a', 10);
    await addProvider(adminToken, 'Backup Embeddings', 'embed-cooldown', 'vendor/embed-b', 20);
    const clientKey = await createClientKey(adminToken);
    const successBody = JSON.stringify({ object: 'list', data: [] });
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('{"retry_after":90}', { status: 429, headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(successBody, { headers: { 'content-type': 'application/json' } }));
    const first = await call('/v1/embeddings', 'POST', {
      model: 'embed-cooldown', input: 'first',
    }, clientKey, env);
    expect(first.status).toBe(200);
    fetchSpy.mockReset();
    fetchSpy.mockResolvedValueOnce(new Response(successBody, { headers: { 'content-type': 'application/json' } }));
    const second = await call('/v1/embeddings', 'POST', {
      model: 'embed-cooldown', input: 'second',
    }, clientKey, env);
    expect(second.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchSpy.mock.calls[0][1]?.body)).model).toBe('vendor/embed-b');
  });

  it('supports versionless and doubled-v1 compatibility paths without intercepting dashboard routes', async () => {
    const adminToken = await setup();
    await addProvider(adminToken, 'Alias Provider', 'alias-model', 'vendor/alias-model', 10);
    const clientKey = await createClientKey(adminToken);
    const success = JSON.stringify({
      id: 'chatcmpl_alias',
      object: 'chat.completion',
      model: 'vendor/alias-model',
      choices: [{ message: { role: 'assistant', content: 'alias works' }, finish_reason: 'stop' }],
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(success, { headers: { 'content-type': 'application/json' } }),
    );
    const versionless = await call('/chat/completions', 'POST', {
      model: 'alias-model', messages: [{ role: 'user', content: 'hello' }],
    }, clientKey, env);
    expect(versionless.status).toBe(200);
    fetchSpy.mockReset();
    fetchSpy.mockResolvedValue(new Response(success, { headers: { 'content-type': 'application/json' } }));
    const doubled = await call('/v1/v1/chat/completions', 'POST', {
      model: 'alias-model', messages: [{ role: 'user', content: 'hello' }],
    }, clientKey, env);
    expect(doubled.status).toBe(200);
    const dashboard = await worker.fetch(new Request('https://worker.test/models'), env);
    expect(await dashboard.text()).toBe('asset');
  });

  it('serves OpenAI Responses JSON through the configured chat provider', async () => {
    const adminToken = await setup();
    await addProvider(adminToken, 'Responses Provider', 'responses-alias', 'vendor/responses-model', 10);
    const clientKey = await createClientKey(adminToken);
    const upstreamBody = JSON.stringify({
      id: 'chatcmpl_responses',
      object: 'chat.completion',
      created: 123,
      model: 'vendor/responses-model',
      choices: [{ message: { role: 'assistant', content: 'A Responses answer.' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 6, completion_tokens: 3, total_tokens: 9 },
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(upstreamBody, { headers: { 'content-type': 'application/json' } }),
    );
    const response = await call('/v1/responses', 'POST', {
      model: 'responses-alias',
      instructions: 'Be concise.',
      input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hello' }] }],
      max_output_tokens: 80,
      stream: false,
    }, clientKey, env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      object: 'response',
      status: 'completed',
      output_text: 'A Responses answer.',
      usage: { input_tokens: 6, output_tokens: 3, total_tokens: 9 },
    });
    expect(JSON.parse(String(fetchSpy.mock.calls[0][1]?.body))).toMatchObject({
      model: 'vendor/responses-model',
      messages: [
        { role: 'system', content: 'Be concise.' },
        { role: 'user', content: 'hello' },
      ],
      max_tokens: 80,
      stream: false,
    });
  });

  it('serves OpenAI Responses text streaming as Responses SSE events', async () => {
    const adminToken = await setup();
    await addProvider(adminToken, 'Responses Streaming Provider', 'responses-stream', 'vendor/responses-stream', 10);
    const clientKey = await createClientKey(adminToken);
    const sse = [
      'data: {"id":"chatcmpl_stream","created":1,"model":"vendor/responses-stream","choices":[{"delta":{"content":"hello"},"finish_reason":null}]}',
      '',
      'data: {"id":"chatcmpl_stream","created":1,"model":"vendor/responses-stream","choices":[{"delta":{},"finish_reason":"stop"}]}',
      '',
      'data: [DONE]',
      '',
    ].join('\n');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(sse, {
      headers: { 'content-type': 'text/event-stream' },
    }));
    const response = await call('/v1/responses', 'POST', {
      model: 'responses-stream',
      input: 'hello',
      stream: true,
    }, clientKey, env);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const text = await response.text();
    expect(text).toContain('event: response.created');
    expect(text).toContain('event: response.output_text.delta');
    expect(text).toContain('"delta":"hello"');
    expect(text).toContain('event: response.completed');
  });

  it('routes OpenAI-compatible moderation requests with model rewriting and fallback', async () => {
    const adminToken = await setup();
    await addProvider(adminToken, 'Moderation Provider', 'moderation-alias', 'vendor/moderation-v2', 10);
    const clientKey = await createClientKey(adminToken);
    const upstreamBody = JSON.stringify({
      id: 'modr-123',
      model: 'vendor/moderation-v2',
      results: [{ flagged: false, categories: { harassment: false }, category_scores: { harassment: 0.001 } }],
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(upstreamBody, { headers: { 'content-type': 'application/json' } }),
    );
    const response = await call('/v1/moderations', 'POST', {
      model: 'moderation-alias',
      input: ['A harmless sentence.', 'Another sentence.'],
    }, clientKey, env);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(upstreamBody);
    expect(fetchSpy.mock.calls[0][0]).toBe('https://api.example.test/v1/moderations');
    expect(JSON.parse(String(fetchSpy.mock.calls[0][1]?.body))).toMatchObject({
      model: 'vendor/moderation-v2',
      input: ['A harmless sentence.', 'Another sentence.'],
    });
  });

  it('validates moderation inputs and requires a configured moderation model', async () => {
    const adminToken = await setup();
    const clientKey = await createClientKey(adminToken);
    const invalid = await call('/v1/moderations', 'POST', { model: 'x', input: [1, 2] }, clientKey, env);
    expect(invalid.status).toBe(400);
    const missing = await call('/v1/moderations', 'POST', { model: 'missing', input: 'text' }, clientKey, env);
    expect(missing.status).toBe(404);
  });

  it('routes OpenAI-compatible embeddings and preserves dimensions/encoding options', async () => {
    const adminToken = await setup();
    await addProvider(adminToken, 'Embedding Provider', 'embed-model', 'vendor/embed-v2', 10);
    const clientKey = await createClientKey(adminToken);
    const upstreamBody = JSON.stringify({
      object: 'list',
      data: [{ object: 'embedding', index: 0, embedding: [0.1, 0.2, 0.3] }],
      model: 'vendor/embed-v2',
      usage: { prompt_tokens: 3, total_tokens: 3 },
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(upstreamBody, { headers: { 'content-type': 'application/json', 'x-request-id': 'embed-req' } }),
    );
    const response = await call('/v1/embeddings', 'POST', {
      model: 'embed-model',
      input: ['hello world'],
      dimensions: 3,
      encoding_format: 'float',
      user: 'integration-test',
    }, clientKey, env);
    expect(response.status).toBe(200);
    expect(response.headers.get('x-freellmapi-provider')).toBe('Embedding Provider');
    const sent = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body)) as Record<string, unknown>;
    expect(fetchSpy.mock.calls[0][0]).toBe('https://api.example.test/v1/embeddings');
    expect(sent).toMatchObject({
      model: 'vendor/embed-v2',
      input: ['hello world'],
      dimensions: 3,
      encoding_format: 'float',
      user: 'integration-test',
    });
    expect(await response.text()).toBe(upstreamBody);
  });

  it('returns 503 with Retry-After when every provider is cooling down', async () => {
    const adminToken = await setup();
    await addProvider(adminToken, 'First Limited', 'all-limited', 'vendor/limited-a', 10);
    await addProvider(adminToken, 'Second Limited', 'all-limited', 'vendor/limited-b', 20);
    const clientKey = await createClientKey(adminToken);
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('rate limited', { status: 429 }))
      .mockResolvedValueOnce(new Response('temporarily unavailable', { status: 503 }));
    const first = await call('/v1/chat/completions', 'POST', {
      model: 'all-limited', messages: [{ role: 'user', content: 'first' }],
    }, clientKey, env);
    expect(first.status).toBe(502);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    fetchSpy.mockReset();
    const second = await call('/v1/chat/completions', 'POST', {
      model: 'all-limited', messages: [{ role: 'user', content: 'second' }],
    }, clientKey, env);
    expect(second.status).toBe(503);
    expect(Number(second.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('persists provider Retry-After cooldowns and skips the unavailable provider on the next request', async () => {
    const adminToken = await setup();
    await addProvider(adminToken, 'Rate Limited Primary', 'cooldown-model', 'vendor/cooldown-a', 10);
    await addProvider(adminToken, 'Healthy Backup', 'cooldown-model', 'vendor/cooldown-b', 20);
    const clientKey = await createClientKey(adminToken);
    const successBody = JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }] });
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('{"error":{"message":"slow down","retry_after":120}}', {
        status: 429, headers: { 'content-type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(successBody, { headers: { 'content-type': 'application/json' } }));
    const first = await call('/v1/chat/completions', 'POST', {
      model: 'cooldown-model', messages: [{ role: 'user', content: 'first' }],
    }, clientKey, env);
    expect(first.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    fetchSpy.mockReset();
    fetchSpy.mockResolvedValueOnce(new Response(successBody, { headers: { 'content-type': 'application/json' } }));
    const second = await call('/v1/chat/completions', 'POST', {
      model: 'cooldown-model', messages: [{ role: 'user', content: 'second' }],
    }, clientKey, env);
    expect(second.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchSpy.mock.calls[0][1]?.body)).model).toBe('vendor/cooldown-b');
    const cooldown = db.prepare("SELECT status_code, retry_after_ms, cooldown_until FROM provider_cooldowns").get() as {
      status_code: number; retry_after_ms: number; cooldown_until: number;
    };
    expect(cooldown.status_code).toBe(429);
    expect(cooldown.retry_after_ms).toBe(120_000);
    expect(cooldown.cooldown_until).toBeGreaterThan(Date.now());
  });

  it('validates embedding inputs and applies transient provider fallback', async () => {
    const adminToken = await setup();
    await addProvider(adminToken, 'Primary Embedding', 'shared-embed', 'vendor/embed-a', 10);
    await addProvider(adminToken, 'Backup Embedding', 'shared-embed', 'vendor/embed-b', 20);
    const clientKey = await createClientKey(adminToken);
    const invalid = await call('/v1/embeddings', 'POST', { model: 'shared-embed', input: [] }, clientKey, env);
    expect(invalid.status).toBe(400);

    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('temporarily unavailable', { status: 503 }))
      .mockResolvedValueOnce(new Response('{"object":"list","data":[]}', {
        headers: { 'content-type': 'application/json' },
      }));
    const response = await call('/v1/embeddings', 'POST', {
      model: 'shared-embed', input: 'hello',
    }, clientKey, env);
    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchSpy.mock.calls[1][1]?.body)).model).toBe('vendor/embed-b');
  });

  it('passes an OpenAI-compatible SSE response through the Worker without buffering', async () => {
    const adminToken = await setup();
    await addProvider(adminToken, 'Streaming Provider', 'stream-model', 'vendor/stream-model', 10);
    const clientKey = await createClientKey(adminToken);
    const chunks = ['data: {"choices":[{"delta":{"content":"hello"}}]}', '\n\n', 'data: [DONE]\n\n'];
    let index = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (index === chunks.length) return controller.close();
        controller.enqueue(new TextEncoder().encode(chunks[index++]));
      },
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(body, { headers: { 'content-type': 'text/event-stream', 'x-request-id': 'req_sse' } }),
    );
    const response = await call('/v1/chat/completions', 'POST', {
      model: 'stream-model',
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
      stream_options: { include_usage: true },
    }, clientKey, env);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    expect(response.headers.get('x-request-id')).toBe('req_sse');
    expect(await response.text()).toBe(chunks.join(''));
  });

  it('falls back after transient provider errors but returns client errors immediately', async () => {
    const adminToken = await setup();
    await addProvider(adminToken, 'First Provider', 'shared-model', 'vendor/first', 10);
    await addProvider(adminToken, 'Second Provider', 'shared-model', 'vendor/second', 20);
    const clientKey = await createClientKey(adminToken);
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('temporarily overloaded', { status: 503 }))
      .mockResolvedValueOnce(new Response('{"choices":[]}', { headers: { 'content-type': 'application/json' } }));
    const response = await call('/v1/chat/completions', 'POST', {
      model: 'shared-model', messages: [{ role: 'user', content: 'test' }],
    }, clientKey, env);
    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    fetchSpy.mockReset();
    fetchSpy.mockResolvedValueOnce(new Response('{"error":{"message":"bad model"}}', {
      status: 400, headers: { 'content-type': 'application/json' },
    }));
    const rejected = await call('/v1/chat/completions', 'POST', {
      model: 'shared-model', messages: [{ role: 'user', content: 'test' }],
    }, clientKey, env);
    expect(rejected.status).toBe(400);
    expect(await rejected.text()).toBe('{"error":{"message":"bad model"}}');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('enforces a durable per-client API request limit and isolates keys', async () => {
    const adminToken = await setup();
    const firstKey = await createClientKey(adminToken);
    const secondKey = await createClientKey(adminToken);
    env.CLIENT_RPM_LIMIT = '2';
    const first = await call('/v1/models', 'GET', undefined, firstKey, env);
    const second = await call('/v1/models', 'GET', undefined, firstKey, env);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const limited = await call('/v1/models', 'GET', undefined, firstKey, env);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    const isolated = await call('/v1/models', 'GET', undefined, secondKey, env);
    expect(isolated.status).toBe(200);
  });

  it('rejects invalid client rate-limit configuration and uses the safe default', async () => {
    const adminToken = await setup();
    const clientKey = await createClientKey(adminToken);
    env.CLIENT_RPM_LIMIT = '-10';
    const response = await call('/v1/models', 'GET', undefined, clientKey, env);
    expect(response.status).toBe(200);
  });

  it('throttles repeated dashboard login attempts with Retry-After', async () => {
    await setup();
    for (let attempt = 0; attempt < 5; attempt++) {
      const response = await call('/api/auth/login', 'POST', {
        email: 'admin@example.test', password: 'wrong-password',
      }, undefined, env);
      expect(response.status).toBe(401);
    }
    const locked = await call('/api/auth/login', 'POST', {
      email: 'admin@example.test', password: 'wrong-password',
    }, undefined, env);
    expect(locked.status).toBe(429);
    expect(Number(locked.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('revokes a session after five failed current-password checks', async () => {
    const token = await setup();
    for (let attempt = 0; attempt < 5; attempt++) {
      const response = await call('/api/auth/change-email', 'POST', {
        currentPassword: 'wrong-password',
        newEmail: 'another-admin@example.test',
      }, token, env);
      expect(response.status).toBe(attempt === 4 ? 401 : 403);
    }
    const me = await call('/api/auth/me', 'GET', undefined, token, env);
    expect(me.status).toBe(401);
  });

  it('rate-limits reset-code issuance without revealing account state', async () => {
    await setup();
    const first = await call('/api/auth/forgot-password', 'POST', {}, undefined, env);
    const second = await call('/api/auth/forgot-password', 'POST', {}, undefined, env);
    expect(first.status).toBe(200);
    expect(second.status).toBe(429);
    expect(Number(second.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('issues a one-time reset code, consumes it and signs the operator back in', async () => {
    const oldToken = await setup();
    const log = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const requested = await call('/api/auth/forgot-password', 'POST', {}, undefined, env);
    expect(requested.status).toBe(200);
    const codeLine = log.mock.calls.map((args) => args.join(' ')).find((line) => line.includes('Password-reset code:'));
    const code = codeLine?.match(/Password-reset code: ([A-HJ-NP-Z2-9]{10})/)?.[1];
    expect(code).toBeTruthy();

    const reset = await call('/api/auth/reset-password', 'POST', {
      resetCode: code,
      newPassword: 'reset-correct-horse-battery',
    }, undefined, env);
    expect(reset.status).toBe(200);
    const session = await reset.json() as { success: boolean; token: string };
    expect(session.success).toBe(true);
    expect(session.token).toBeTruthy();

    const oldSession = await call('/api/auth/me', 'GET', undefined, oldToken, env);
    expect(oldSession.status).toBe(401);
    const reusedCode = await call('/api/auth/reset-password', 'POST', {
      resetCode: code,
      newPassword: 'another-password-value',
    }, undefined, env);
    expect(reusedCode.status).toBe(403);
    const newLogin = await call('/api/auth/login', 'POST', {
      email: 'admin@example.test', password: 'reset-correct-horse-battery',
    }, undefined, env);
    expect(newLogin.status).toBe(200);
  });
});
