# FreeLLMAPI Cloudflare Worker

A Cloudflare-native OpenAI-compatible gateway MVP for the FreeLLMAPI project. It runs as a Worker, stores provider configuration in D1, encrypts upstream provider keys with AES-256-GCM, and streams upstream response bodies back to clients.

This is a separate Worker implementation, not the full Node/Express dashboard port. The existing Node server, desktop app, and React dashboard are not required to run this API.

## Supported endpoints

- `GET /health`
- `GET /v1/models`
- `POST /v1/chat/completions` (passes JSON and SSE streaming through)
- `GET /admin/providers`
- `POST /admin/providers`
- `PATCH /admin/providers/:id`
- `DELETE /admin/providers/:id`
- `POST /admin/api-keys`

The API is OpenAI chat-completions compatible. Each configured provider must expose an OpenAI-compatible `/chat/completions` endpoint.

## Deploy

Run these commands from `cloudflare/worker`:

1. Install dependencies: `npm install`
2. Create the D1 database: `npm run db:create`
3. Copy the returned database ID into `wrangler.toml` (replace `REPLACE_WITH_D1_DATABASE_ID`).
4. Apply the schema locally: `npm run db:migrate:local`
5. Apply the schema remotely: `npm run db:migrate:remote`
6. Generate a 32-byte encryption key and base64-encode it. For example, with Node.js:
   `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`
7. Set secrets:
   - `npx wrangler secret put ADMIN_TOKEN`
   - `npx wrangler secret put CREDENTIAL_ENCRYPTION_KEY`
8. Test locally: `npm run dev`
9. Deploy: `npm run deploy`

Do not commit either secret. Keep a secure backup of `CREDENTIAL_ENCRYPTION_KEY`: losing it makes stored provider credentials undecryptable.

## Configure a provider

Use the admin token as a Bearer token:

```bash
curl -X POST https://YOUR-WORKER.workers.dev/admin/providers \
  -H "Authorization: Bearer YOUR_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Provider name",
    "base_url": "https://api.example.com/v1",
    "model": "upstream-model-id",
    "model_alias": "my-model",
    "api_key": "UPSTREAM_PROVIDER_KEY",
    "priority": 10
  }'
```

Create a client API key:

```bash
curl -X POST https://YOUR-WORKER.workers.dev/admin/api-keys \
  -H "Authorization: Bearer YOUR_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"label":"my application"}'
```

The returned client key is shown only once. Use it as a normal OpenAI API key:

```bash
curl https://YOUR-WORKER.workers.dev/v1/chat/completions \
  -H "Authorization: Bearer YOUR_CLIENT_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "my-model",
    "messages": [{"role":"user","content":"Hello"}],
    "stream": true
  }'
```

## Current MVP limitations

- Provider adapters are generic OpenAI-compatible HTTP endpoints. The original FreeLLMAPI's provider-specific adapters are not yet ported.
- Only chat completions and model listing are implemented; Responses, Anthropic, Gemini, Ollama, media, embeddings, dashboard, quota polling, and advanced routing remain future work.
- Fallback tries configured providers in priority order after network errors, HTTP 429, and upstream 5xx responses. Non-retryable upstream 4xx responses are returned directly.
- Usage analytics, per-client rate limits, and detailed provider health checks are not implemented yet.
- Restrict provider registration to trusted admins. Do not expose the admin token or provider credentials to browser code.

This is an initial deployable API foundation, not yet a feature-complete replacement for the original FreeLLMAPI.
