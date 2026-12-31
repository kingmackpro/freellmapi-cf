# FreeLLMAPI Cloudflare Worker

A Cloudflare-native OpenAI-compatible gateway MVP. It runs as a Worker, stores provider configuration in D1, encrypts upstream credentials with AES-256-GCM, and streams upstream response bodies back to clients. The Worker asset binding is now configured to serve the original React/Vite dashboard build, but the original dashboard API parity work is not yet complete.

This is still not a full port of the original Node/Express server.

## Dashboard

Build the original dashboard from the repository root before starting Wrangler:

```bash
npm install
npm run build -w client
```

Wrangler serves `../../client/dist` through Workers Static Assets. SPA deep links fall back to the React entry point. The Worker handles `/health`, `/admin/*`, `/api/*`, `/v1/*`, `/v1beta/*`, and `/mcp/*` before asset fallback.

**Parity warning:** the original React dashboard is now the asset target, but its existing `/api/*` endpoints have not yet been fully implemented by this Worker. The original React client remains at `/`, while the focused Worker MVP admin console is served separately at `/admin`. The original React dashboard API parity work is still incomplete; use `/admin` for the supported Worker administration workflow.

The client currently derives its API base from Vite `BASE_URL` (normally `/`) and sends its dashboard token as a Bearer token from browser `localStorage`. The current Worker MVP instead exposes `/admin/*` routes and an HttpOnly `flc_session` cookie. These are not yet compatible auth contracts. Unported `/api/*`, `/v1beta/*`, and `/mcp/*` paths now return an explicit JSON `501 not_implemented` response rather than falling through to the SPA HTML; this is diagnostic behavior, not API support.

Open `/admin` on the Worker URL to use the Worker MVP administration console. Before first-run setup, configure the `SETUP_CODE` Worker secret. Enter that code, an admin email and a strong password (12+ characters) on the setup screen. The first successful setup permanently claims the dashboard. **Protect a public Worker with Cloudflare Access before first setup if possible**: otherwise, the first person to reach the uninitialized setup page can claim it.

The dashboard includes:
- Provider listing, enable/disable, deletion and manual provider creation
- Client API key creation (shown once)
- First-run password setup and login using an HttpOnly, Secure, SameSite=Strict session cookie
- A browser-side .env reader and import preview
- Import of `customProviders` from `FREEAPI_CONFIG_JSON`

## Supported endpoints

- `GET /` — original React/Vite client assets (parity incomplete)
- `GET /admin` — focused Worker MVP administration console
- `GET /health`
- `GET /v1/models`
- `POST /v1/chat/completions` (passes JSON and SSE streaming through)
- `GET /admin/status`, `POST /admin/setup`, `POST /admin/login`, `POST /admin/logout`
- `GET /admin/providers`, `POST /admin/providers`, `PATCH /admin/providers/:id`, `DELETE /admin/providers/:id`
- `POST /admin/api-keys`
- `POST /admin/import-config`

Each currently supported configured provider must expose an OpenAI-compatible `/chat/completions` endpoint. Provider records persist platform identity, Worker adapter type, and bounded JSON adapter configuration separately. Existing MVP rows are backfilled as custom + openai_compatible. The first native platform batch—Groq, Cerebras, B.AI, AnyAPI, PowerTokens and Mistral—uses the generic OpenAI-compatible transport with canonical endpoint validation; this does not imply support for native Google, Anthropic, Cohere or other provider-specific protocols.

## Express bridge compatibility probe

An isolated probe is available at `src/express-bridge-spike.mjs` with its own `wrangler.express-spike.toml`. It mounts a tiny Express 5 app through Cloudflare's documented `cloudflare:node` `httpServerHandler` bridge. It is intentionally separate from the real backend: the original route tree depends on synchronous SQLite and startup side effects, so a successful probe does not mean the original server is Worker-compatible.

Run a local probe from `cloudflare/worker`:

```bash
npm install
npx wrangler dev --config wrangler.express-spike.toml
```

Then request `GET /__bridge/health`. The GitHub Actions workflow currently validates SQL smoke suites, Worker typechecking, and protocol regression tests. Wrangler bundle and local runtime checks remain separate outstanding validation gates.

## CI checks

The Cloudflare Worker validation GitHub Actions workflow runs dependency-free storage/auth SQL smoke tests, the ordered Worker D1 migration tests, Worker TypeScript checking, and Cloudflare protocol regression tests. These SQLite checks do not replace Wrangler/D1 runtime verification. Check the actual workflow result rather than inferring success from the workflow file.

## Deploy

Run the client build from the repository root first, then run these commands from `cloudflare/worker`:

1. From the repository root, build the original dashboard: `npm run build -w client`
2. Install Worker dependencies: `npm install`
3. Create the D1 database: `npm run db:create`
4. Copy the returned database ID into `wrangler.toml` (replace `REPLACE_WITH_D1_DATABASE_ID`).
5. Apply migrations locally: `npm run db:migrate:local`
6. Apply migrations remotely: `npm run db:migrate:remote`
7. (Recommended for production) Generate a 32-byte encryption key and base64-encode it:
   `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`
8. Set a one-time setup code as a Worker secret: `npx wrangler secret put SETUP_CODE`. Remote first-run setup stays disabled until this secret exists.
9. (Recommended) Set the key as a Worker secret: `npx wrangler secret put CREDENTIAL_ENCRYPTION_KEY`. If omitted, first-run setup generates a key and stores it in D1. This is convenient for initial testing, but a separately managed Worker secret provides better separation from the encrypted provider records.
10. Start locally: `npm run dev`
11. Deploy: `npm run deploy`
12. Visit `/admin` on the Worker URL and complete first-run setup with the setup code. For a public production endpoint, protect the Worker with Cloudflare Access before the initial setup.

No pre-existing admin token is required. The dashboard admin password is created during first-run setup. An optional `ADMIN_TOKEN` Worker secret remains supported for direct admin API access.

## Import existing configuration

The dashboard accepts a `.env` file and parses it locally in the browser. It does not upload the raw file. It currently looks for `FREEAPI_CONFIG_JSON` and imports the `customProviders` entries that the generic Worker can serve.

**Important migration limitation:** in a standard FreeLLMAPI install, provider credentials are generally stored in `server/data/freeapi.db`, encrypted using `ENCRYPTION_KEY`. They are not normally stored in `.env`. The `.env` file usually contains runtime settings. Native provider entries from the `keys` array are not imported by this Worker yet. The six listed OpenAI-compatible platforms can be added manually in `/admin`; remaining native provider families require dedicated adapters and migration logic. To migrate all your existing provider keys and settings, a secure SQLite database/config migration is still needed.

## Provider identity and adapter metadata

The Worker stores three distinct values: platform_id (original upstream platform identity), adapter_type (the Worker implementation), and adapter_config_json (bounded non-secret adapter options). The supported platform IDs are `custom`, `groq`, `cerebras`, `bai`, `anyapi`, `powertokens` and `mistral`; all currently use `openai_compatible`. API credentials remain encrypted separately.

See [PROVIDER_ADAPTER_REGISTRY_DESIGN.md](../PROVIDER_ADAPTER_REGISTRY_DESIGN.md). Only the six listed native platforms are enabled because their chat path uses the generic OpenAI-compatible request contract. Other native adapters remain blocked until their implementation and protocol tests are complete.

## Configure a provider manually

Open `/admin`, then choose Providers → Add provider. Select one of the six built-in platforms to auto-fill and lock its canonical HTTPS endpoint, or select Custom to enter your own HTTPS endpoint. Supply the upstream model ID, public alias, and upstream API key.

## Use the API

Create a client API key from the dashboard, then use it as a normal OpenAI API key:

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

- The only enabled Worker adapter type is `openai_compatible`. It supports custom endpoints plus the registered Groq, Cerebras, B.AI, AnyAPI, PowerTokens and Mistral platform IDs. Native Google, Anthropic, Cohere, search, decision, reranking, media and other provider-specific adapters are not yet ported.
- Implemented inbound routes include OpenAI Chat Completions, Responses, legacy Completions, Embeddings and Moderation, plus Gemini generateContent, Anthropic Messages and Ollama chat/generate. Provider-specific quota polling, media generation/transcription, search/decision/reranking, MCP Streamable HTTP, usage analytics and full original-dashboard API parity remain incomplete.
- Fallback tries configured providers in priority order after network errors, HTTP 429, and upstream 5xx responses. Non-retryable upstream 4xx responses are returned directly.
- The first-run setup endpoint is first-claim-wins. Use Cloudflare Access to restrict access before initializing a publicly reachable Worker.
- If the encryption key is generated into D1, keep the D1 database protected and export a secure backup. Prefer a Worker secret for production and retain a backup of that secret.
- Never commit provider credentials, admin passwords, API keys or encryption secrets.

### First-time dashboard setup

Public first-run account creation is protected by the `SETUP_CODE` Worker secret. Set it before allowing setup:

```sh
npx wrangler secret put SETUP_CODE
```

The setup request must include this code as `setupCode` alongside the administrator email and password. If the secret is absent, remote setup returns `503 setup_unavailable`; an incorrect or missing code returns `403 setup_code_required`. Do not put the code in `wrangler.toml`, source control, or client-side assets.

Dashboard authentication is still a partial port: password changes, reset flows, durable lockouts, OIDC, desktop sessions and full lifecycle parity remain unimplemented.

### Hosted provider transport boundary

The Worker MVP's chat path now uses `src/provider-transport.ts` rather than calling global `fetch` directly. The initial hosted policy is deliberately conservative:

- HTTPS only, standard port 443.
- Public DNS hostnames only; rejects IP literals, localhost and local/private naming suffixes.
- Rejects embedded URL credentials, query strings and fragments.
- Does not follow redirects; a redirect is rejected instead of being followed to an unvalidated destination.
- Applies a 30-second response-header deadline and passes the downstream request abort signal to the upstream fetch.
- Returns upstream response bodies as streams with a pull-aware 90-second mid-stream inactivity watchdog; downstream cancellation cancels the upstream reader.

This is **not a complete SSRF/DNS-rebinding defense**. Hostname checks cannot prove what IP a hostname resolves to at connection time. A production hosted deployment still needs verified Cloudflare connection-time egress controls or a tightly scoped authenticated relay before treating arbitrary custom provider hosts as fully safe. Private/local endpoints and HTTP/SOCKS proxy configurations are intentionally not supported by this hosted path; those require a separately authenticated local companion.

A Vitest source test suite was added at `server/src/__tests__/cloudflare/provider-transport.test.ts` for endpoint policy, redirect rejection, signal propagation and header timeout. It has not yet been run in this environment.

### Storage architecture prototype (local only)

An isolated D1-vs-SQLite-Durable-Objects comparison harness is available under `prototypes/storage/`. It has its own Wrangler config (`wrangler.storage-prototype.toml`), D1 migration directory, and package scripts. It is not imported by the production Worker and must not be deployed. See [`prototypes/storage/README.md`](./prototypes/storage/README.md) for local commands and the correctness checklist.


### OpenAI-compatible wire contract

The Worker chat-completions route uses `src/openai-compatible.ts` for a narrow,
tested wire boundary. It rewrites only the configured upstream model identifier
and preserves the caller's other OpenAI-compatible fields, including multimodal
content parts, tool definitions/history, JSON response formats, sampling
extensions and streaming options. Successful streams remain streamed; the
response wrapper copies a conservative allowlist of useful provider headers
(request IDs, rate-limit metadata, retry hints and content type) while excluding
cookies and hop-by-hop headers.

Provider fallback is explicit: HTTP 408, 425, 429 and 5xx responses move to the
next configured provider. Client errors such as 400, 401, 403, 404 and 422 are
returned immediately with the complete upstream error body rather than a
truncated diagnostic. This is a generic OpenAI-compatible foundation, not yet
the original 124-adapter registry or full routing/quota implementation.

Source-level golden fixtures cover text, vision, tool calls, JSON mode, sampling,
stream options, streamed response preservation, safe response headers and
fallback status classification. They have not been executed in this environment.


### Dashboard login throttling

Migration `0004_dashboard_login_limits.sql` adds a D1-backed account bucket for
both the original `/api/auth/login` and legacy `/admin/login` endpoints. The
bucket key is a SHA-256 digest of the normalized account identifier; the table
does not duplicate raw email addresses. Five attempts are allowed in a
15-minute window; the next attempt receives HTTP 429 with a `Retry-After`
header, and a successful login clears the bucket. The UPSERT performs the
increment/window reset/lockout decision atomically in one D1 statement.

The exact SQL pattern has additional Python SQLite semantics fixtures in
`prototypes/storage/sqlite-smoke-test.py`. That validates SQLite SQL behavior,
not D1 concurrency or Worker request integration. IP-wide throttling,
distributed API-key rate limits, and full auth lifecycle parity remain open.


The MVP OpenAI model catalog now deduplicates aliases when several configured
providers serve the same public model name, choosing the highest-priority
enabled provider as the catalog owner. It also implements authenticated
`GET /v1/models/{model_id}` retrieval. The catalog selection SQL has a matching
SQLite semantics fixture; this is not a substitute for D1 integration testing.


The obsolete `POST /admin/setup` first-run route is disabled with HTTP 410.
It predated the setup-code gate and would otherwise remain an alternate public
administrator-claim path. New installations must use `POST /api/auth/setup`
with the `SETUP_CODE` Worker secret. Existing installations can continue to
use the legacy login route, which shares the durable login throttle.


### Dashboard password and email lifecycle

The Worker now implements the original dashboard's
`POST /api/auth/change-password`, `POST /api/auth/change-email`,
`POST /api/auth/forgot-password` and `POST /api/auth/reset-password`
contracts. Credential changes require a real, unexpired D1 session token (not
the optional static admin token) and verification of the current password.
Five incorrect reauthentication attempts revoke that session. Password changes
invalidate all dashboard sessions.

Password recovery uses a single active, random 10-character code, stores only
its SHA-256 digest, expires after 15 minutes, and logs the code for the operator
to retrieve. Issuance is limited to one request per 10 seconds; five incorrect
code guesses invalidate the grant. Reset updates the password, invalidates all
sessions, consumes the code and issues a new session in a D1 batch transaction.
The response is non-enumerating when no account exists. Migration
`0005_dashboard_password_resets.sql` creates the reset state and
`0006_dashboard_reset_attempts.sql` adds the guess counter.

The SQL semantics harness includes lockout, one-time consumption, session
invalidation and invalid-code tests. These are source-level and local SQLite
checks only; D1 concurrency, Worker integration and the browser flow have not
been run. OIDC and desktop-session auth remain unimplemented in the Worker.


### Focused source test command

From the repository root, run the Worker-facing Vitest suites with
`npm run test:cloudflare-worker -w server`. The suite includes transport
policy tests, OpenAI-compatible golden fixtures, and a Worker route/auth
integration harness backed by in-memory SQLite through a D1-shaped test adapter.
This exercises the Worker handler and SQL transaction patterns under Node; it
does not replace Wrangler's actual Workers runtime or D1 integration tests.


### MVP admin credential and provider controls

The Worker admin API now supports listing client API keys without exposing their
hashes, disabling/re-enabling, relabeling and revoking a key. Provider records can be read without secret fields, edited (including encrypted credential rotation and hosted URL validation), enabled/disabled, reprioritized and deleted through authenticated admin operations; model catalog ownership and
fallback order follow the updated priority. These controls are an MVP admin
surface, not replacements for the original dashboard's `/api/keys` and
provider-health workflows.


### Durable provider cooldowns

Migration `0007_provider_cooldowns.sql` adds one shared cooldown record per
configured provider credential. Both chat completions and OpenAI-compatible
embeddings consult this state before making an upstream request, so a rate
limited provider is skipped across later Worker requests and isolates rather
than being retried immediately on every call. Successful traffic clears that
provider's cooldown.

The policy honors standard `Retry-After` delta-seconds and HTTP-date values,
then checks common structured body hints such as `retry_after` and protobuf
`retryDelay`. Untrusted delays are clamped to 24 hours. When no explicit hint
exists, bounded defaults are used for 408/425, 429 and 5xx. Cooldown records
store only the HTTP status and a generic reason, never upstream error bodies,
prompts or credentials. If every configured provider is cooling down, the
Worker returns 503 with the earliest `Retry-After`.

Unit fixtures cover parsing and clamping; a route integration fixture covers
429 cooldown persistence and backup selection. These tests remain unexecuted
until a runnable checkout is available. This is an initial provider-level
cooldown foundation; original per-key/model quotas, concurrency leases,
daily budgets, cooldown ladders and quota provenance are not yet ported.


### Additional OpenAI-compatible endpoints

The Worker now supports `POST /v1/embeddings` for configured upstreams that
implement the OpenAI embeddings endpoint. It validates string/string-array or
token-array inputs, rewrites the public model alias, preserves dimensions,
encoding format, user and other extension fields, streams the upstream response
through the safe response-header wrapper, and uses the same provider fallback
and durable cooldown behavior as chat.

The legacy `POST /v1/completions` endpoint is also bridged through chat
completions. It maps one string prompt to a user message and converts the
non-streaming response and SSE chunks back to `text_completion` objects.
Unsupported legacy-only semantics (multi-prompt batching, suffix insertion,
`best_of > 1`, echo and token logprobs) are rejected explicitly rather than
silently approximated. These endpoints currently work with configured
OpenAI-compatible upstreams only; native provider-specific embedding protocols
and full original adapter parity remain separate work.

Source-level fixtures cover embedding payload preservation/fallback, legacy
request mapping, response conversion, SSE translation and unsupported options.


### Gemini generateContent compatibility

The Worker now exposes `POST /v1beta/models/{model}:generateContent` and
`streamGenerateContent` for configured OpenAI-compatible upstream models.
It accepts the Gemini API key through `x-goog-api-key` (or the standard
`key` query parameter), translates system instructions, user/model text,
inline image data, function declarations/calls, tool results and generation
settings into chat-completion requests, and converts candidate/usage responses
back to Gemini's shape. Streaming chat deltas are converted into Gemini SSE
candidate events, and provider error envelopes are converted to Gemini error
objects.

Gemini `safetySettings` and `thinkingConfig` are explicitly rejected because
the configured OpenAI-compatible upstream cannot guarantee equivalent
semantics. File references and other non-inline modalities are not fully
mapped. This is a protocol bridge, not the original native Google provider
adapter or a guarantee of full Gemini API parity. Golden fixtures and Worker
route integration tests are committed but have not been executed.


### Provider health and model discovery MVP

Authenticated admin routes now expose `GET /admin/providers/{id}/health` and
`GET /admin/providers/{id}/models`. They decrypt the configured credential
inside the Worker, query the validated provider `/models` endpoint with the
shared timeout/cancellation transport, normalize OpenAI-style `data` and
Ollama-style `models` lists, and return only public model metadata. Health
results distinguish healthy, unhealthy, degraded and unreachable states and
include latency/status/model count; credentials and raw authorization headers
are never returned. These are generic catalog probes, not yet the original
provider-specific health policy, quota probes or scheduled health polling.


### Anthropic Messages compatibility

The Worker exposes `POST /v1/messages` for configured OpenAI-compatible
upstreams. It authenticates with `x-api-key` (or Bearer) and requires the
`anthropic-version` header. The bridge maps system prompts, user/assistant
messages, text and base64 image blocks, function tools, tool-use calls/results,
tool choice and generation settings into chat-completion requests. Non-streaming
responses are converted to Anthropic message/content/usage/stop-reason fields;
text-only streams are converted to the message-start, content-block, message-
delta and message-stop SSE lifecycle. Provider errors are converted to
Anthropic error envelopes.

Streaming requests that declare tools are rejected explicitly until partial
tool-input JSON streaming can be represented faithfully. Anthropic thinking
configuration and some provider-specific metadata are not fully supported.
This is a protocol bridge, not the original native Anthropic upstream adapter.
Golden fixtures and Worker route tests are committed but not executed.


### OpenAI-compatible moderation

The Worker now exposes `POST /v1/moderations` for configured upstreams that
implement the OpenAI moderation endpoint. It validates the input shape,
rewrites the public model alias, preserves the upstream moderation result and
safe headers, and shares provider fallback/cooldown state with chat and
embeddings. The route requires an explicit configured model alias; it does not
silently assume that every provider offers a moderation model.


### Ollama API compatibility

The Worker exposes authenticated `GET /api/tags`, `POST /api/chat` and
`POST /api/generate` for configured OpenAI-compatible upstream models. Chat
and generate requests map messages/prompts, system text, images, tools (for
non-streaming calls), JSON format and common generation options into the
shared chat route. Non-streaming responses are converted to Ollama's response
shape; streaming OpenAI SSE is translated to newline-delimited JSON with an
explicit terminal `done` object. The tags endpoint lists configured public
model aliases without exposing upstream credentials.

This bridge requires the gateway client key in the Bearer header, unlike a
default local Ollama daemon. Streaming tool-call deltas and Ollama raw/template/
context modes are explicitly unsupported; `keep_alive` is accepted as a
stateless no-op. It is an Ollama-compatible API bridge, not a local Ollama
runtime or native Ollama upstream adapter. Source fixtures and Worker route
tests are committed but not executed.


### OpenAI Responses API compatibility

The Worker exposes `POST /v1/responses` over configured OpenAI-compatible
upstreams. It maps string and structured message input, instructions, inline
images, function-call history, function tools, JSON output formats and common
generation controls into chat completions. Non-streaming results are returned
as Responses objects with message/function-call output items and token usage.
Text-only streaming is translated into Responses lifecycle and
`response.output_text.delta` SSE events.

Stateful `previous_response_id`, reasoning configuration, truncation/include
options and streaming function-call deltas are explicitly unsupported rather
than silently simulated. The bridge does not persist Responses objects. Golden
fixtures and Worker route tests are committed but have not been executed.


### Durable client API rate limits

Migration `0008_client_api_rate_limits.sql` adds an atomic D1 request window per
client API key. The default is 120 requests per minute; operators can set the
Worker variable `CLIENT_RPM_LIMIT` to an integer from 1 to 10,000. Invalid
values fall back to the safe default. The request counter is keyed by a
one-way SHA-256 digest of the client key, resets after the 60-second window,
and returns HTTP 429 with `Retry-After` when the configured limit is exceeded.
The same limit is shared across chat, Responses, legacy Completions, embeddings,
moderation, Gemini, Anthropic, Ollama and model-catalog requests that use the
client credential. This is a simple per-key RPM ceiling; token-per-minute,
daily request/token budgets, concurrency leases and provider-specific quota
pools remain unported.


The SQLite semantics smoke harness now also covers the per-key request counter,
independent API-key buckets and 60-second window reset. I executed the exact
UPSERT SQL pattern against an in-memory SQLite database and verified five
assertions successfully. This validates the SQL semantics only; D1 concurrency
and the Worker request integration suite still require a real runtime run.


### API path compatibility aliases

The Worker normalizes common versionless OpenAI paths (`/chat/completions`,
`/completions`, `/responses`, `/embeddings`, `/moderations` and
`/messages`) to their `/v1` equivalents, and removes one duplicated
`/v1/v1/` or `/v1beta/v1beta/` prefix. The dashboard's `/models` browser
route is deliberately not rewritten, so the React SPA route remains intact.

## Local SQL smoke checks

From the repository root, run:

```sh
python3 cloudflare/worker/prototypes/storage/sqlite-smoke-test.py
python3 cloudflare/scripts/test-worker-d1-migrations.py
```

The first command checks the storage/auth SQL semantics fixtures. The second
applies the real Worker D1 migrations in order to an in-memory SQLite database
and exercises the migrated client RPM UPSERT. These checks are dependency-free
and run in GitHub Actions before npm installation. They catch migration and SQL
regressions early, but they do **not** replace Wrangler/D1 runtime tests,
Worker typechecking or the protocol regression suite.
