# Original API route mount and dependency map

**Source:** `kingmackpro/freellmapi/server/src/app.ts` and `server/src/routes/*.ts`  
**Audit date:** 2026-12-29  
**Status:** all 28 route modules and their application mount points are inventoried. Direct imports are sampled to identify the first service/database/provider boundary; the full transitive service-to-repository trace remains open.

## Middleware and mount order

The application order is behaviorally significant:

1. Set Express `trust proxy` from configuration.
2. Apply Helmet/CSP and conditional secure-context headers.
3. Apply CORS allowlist.
4. Apply larger JSON body limit to LLM/protocol surfaces; default 10 MB JSON parser for remaining requests.
5. Attach client IP/User-Agent context.
6. Apply proxy rate limiter to Ollama-compatible endpoints, then mount Ollama emulation before dashboard auth.
7. Mount `/api/auth` without the dashboard session gate for bootstrap/login.
8. Apply broad admin rate limiter to `/api`; add stricter export limiter to `/api/keys/export`.
9. Mount admin routes with `requireAuth`.
10. Mount public API documentation and provider status on `/v1`.
11. Mount URL-token routes, then unified-key rate-limited OpenAI/Anthropic/Responses API routes.
12. Mount Gemini under `/v1beta`, MCP under `/mcp`, and liveness/readiness status.
13. Install API error handler, then static assets and SPA fallback.

Do not reorder these mounts casually. In particular, Ollama must be before dashboard session auth, Anthropic before the OpenAI proxy router, docs/providers before the inference rate limiter, and the error handler before static fallback.

## Route inventory

| Route module | Mount path / owned paths | Auth boundary | Rate limiting | Direct dependency families / porting notes |
|---|---|---|---|---|
| `analytics.ts` | `/api/analytics` | Dashboard session | Broad admin | DB queries, model pricing, provider identity, endpoint scope |
| `anthropic.ts` | `/v1` (Anthropic Messages and token-count surface) | Unified API key | Shared proxy IP limiter | Router/fallback, model groups/listing, request logging, compression, content/tool transforms, Anthropic mapping, document handling |
| `auth.ts` | `/api/auth` | Bootstrap endpoints public; session lifecycle inside router | Broad admin limiter applies at `/api` after auth router mount only for later routes | DB/user/session access, setup-code and reset-code process state; durable state and rate-limit parity required |
| `backups.ts` | `/api/backups` | Dashboard session | Broad admin | DB plus local filesystem backup/restore; Cloudflare requires R2 object lifecycle and restore workflow |
| `cache.ts` | `/api/cache` | Dashboard session | Broad admin | Settings DB plus cache service; persistent cache migration stores response bodies |
| `client-profiles.ts` | `/api/client-profiles` | Dashboard session | Broad admin | DB, AES-GCM crypto, client-profile key hashing/minting and system prompt auth |
| `compression.ts` | `/api/compression` | Dashboard session | Broad admin | Compression pipeline/config/stats and shared chat types |
| `conversations.ts` | `/api/conversations` | Dashboard session | Broad admin | DB-backed Playground transcript persistence |
| `docs.ts` | `/v1` (`/v1/docs`, `/v1/openapi.json`) | Public | Exempt from inference limiter | Static OpenAPI spec and docs HTML; can remain static if build-time generated |
| `embeddings.ts` | `/api/embeddings` | Dashboard session for admin paths; Ollama owns overlapping public compatibility path | Broad admin; Ollama path has proxy limiter | DB, crypto, custom endpoint cleanup/resolution, embedding discovery and dimensions |
| `fallback.ts` | `/api/fallback` | Dashboard session | Broad admin | DB, router/scoring, model groups, profile-models, penalties, cooldowns, budgets and model state |
| `free-tier.ts` | `/api/free-tier` | Dashboard session | Broad admin | DB, budget parsing, active profile, provider quota state |
| `gemini.ts` | `/v1beta` | Unified API key | Gemini proxy IP limiter | Model listing/mapping, inbound chat conversion and provider routing |
| `health.ts` | `/api/health` | Dashboard session | Broad admin | DB, health probes, degradation, provider registry, quota observations |
| `keys.ts` | `/api/keys` | Dashboard session | Broad admin; export has additional strict limiter | DB, provider registry, crypto, key parser, URL/SSRF guard, health, cooldown, custom endpoint/model/media/embedding discovery, encrypted per-key proxy |
| `logs.ts` | `/api/logs` | Dashboard session | Broad admin | Persistent DB logs and in-memory live log cursor |
| `mcp.ts` | `/mcp` | Unified API key | MCP proxy IP limiter | DB/settings, model listing, router/scoring, cache and compression stats; Streamable HTTP lifecycle |
| `media.ts` | `/api/media` | Dashboard session | Broad admin | DB, crypto, custom endpoint cleanup/registration, media catalog service |
| `models.ts` | `/api/models` | Dashboard session | Broad admin | DB, provider registry, model state, fusion config, profiles, endpoint scope, custom model tombstones |
| `ollama.ts` | `/api/tags`, `/api/version`, `/api/show`, `/api/chat`, `/api/generate`, `/api/embed`, `/api/embeddings` | Ollama/unified-key mode; selected loopback/session behavior | Proxy IP limiter mounted before router | DB settings, model listing, inbound chat, embeddings, auth; must precede dashboard session gate |
| `premium.ts` | `/api/premium` | Dashboard session | Broad admin | DB settings and premium/license workflow |
| `profiles.ts` | `/api/profiles` | Dashboard session | Broad admin | DB profile CRUD and profile seeding |
| `proxy.ts` | `/v1` (OpenAI-compatible inference) | Unified API key or client-profile key | Shared proxy IP limiter | Main router, provider adapters, fallback loop, embeddings/media, cache, idempotency, quota, compression, tool/content transforms and request logs |
| `responses.ts` | `/v1` (OpenAI Responses API) | Unified API key or client-profile key | Shared proxy IP limiter | Main router/fallback, model groups, auth/system prompts, content/tool transforms, quota and compression |
| `settings.ts` | `/api/settings` | Dashboard session | Broad admin | DB settings, proxy controls, provider registry, fusion/model groups, Anthropic/Gemini maps, Ollama/MCP state, URL tokens, routing weights |
| `status.ts` | root `/livez`, `/readyz`; separate `providersRouter` at `/v1/providers` | Liveness/readiness public; provider status uses unified key | Provider status exempt from inference limiter | DB, crypto state, provider registry, cooldowns, quota and OpenAPI spec |
| `update.ts` | `/api/update` | Dashboard session | Broad admin | DB settings, app version, Node child_process update capability; hosted Worker should not attempt local self-update |
| `url-tokens.ts` | `/v1/t/:token` | Revocable URL token | Dedicated proxy IP limiter | URL-token service and delegation into Ollama/proxy/Responses routes |

Additional inline route: `GET /api/ping` is public and registered directly in `app.ts`; it is not a separate route module.

## Runtime boundaries visible from route wiring

### Good candidates for shared logic

- Pure model/request transforms, validation, content conversion, model mapping and provider-independent routing/scoring functions.
- JSON response formatting and stable API wire contracts.
- Provider adapter logic that can use standard Fetch and Web Streams without Node-specific dispatchers.

### Must be replaced or isolated

- Direct synchronous `getDb()` access throughout admin routes and inference services.
- Local filesystem backup/import/export and multer disk/temp-file assumptions.
- Process-local auth setup/reset codes, rate-limit state, sticky model state and live log ring where cross-isolate consistency is required.
- `update.ts` Node child-process self-update behavior.
- Local proxy agents, custom Undici dispatchers, and local Ollama/endpoint access.
- Express-specific request/response, middleware ordering and error semantics.

### Shared high-risk inference core

`proxy.ts`, `anthropic.ts`, `responses.ts`, `gemini.ts`, `ollama.ts` and `mcp.ts` are not independent route shims. They converge on shared routing, fallback, provider, auth, content, quota, compression, cache and logging services. Porting one route without its shared dependencies would create false feature parity.

## Remaining dependency-map work

- [ ] Trace each route's direct service imports to the concrete DB repository/provider/transport calls.
- [ ] Inventory shared services used by multiple protocol routes and mark pure versus storage/runtime-coupled functions.
- [ ] Map all dashboard screens and client API calls to these route contracts.
- [ ] Validate the map against route tests and actual mounted Express route patterns; this document is a static source audit, not runtime route enumeration.
