# Route-to-service and persistence dependency map

**Sources:** all 28 modules in `server/src/routes/`, plus direct imports from `server/src/services/`, `server/src/db/`, `server/src/providers/` and selected `server/src/lib/` modules.  
**Audit date:** 2026-12-29  
**Status:** direct-import map. It does not claim to be a complete transitive call graph; service internals and repository query sites still require tracing.

## Route dependency map

| Route | Direct service dependencies | Other direct dependencies | Porting concentration |
|---|---|---|---|
| analytics | None directly imported | DB, model-pricing | SQL aggregation, pagination, request/attempt analytics |
| anthropic | router, anthropic-map, model-groups, model-listing, compression pipeline | DB, request-log | Inference routing, Anthropic wire mapping, streaming, logs |
| auth | None directly imported | Auth service is called through middleware/route-local imports | Session lifecycle, setup/reset codes, password verification |
| backups | None directly imported | DB, filesystem APIs | Filesystem snapshot/export/restore; replace with R2 workflow |
| cache | None directly imported | DB settings | Persistent cache control and cache service state |
| client-profiles | None directly imported | DB, AES-GCM crypto | Encrypted delegated credentials and token lifecycle |
| compression | compression types, pipeline, config, stats | — | Pure transform plus config/stat persistence |
| conversations | None directly imported | DB | Playground transcript CRUD and retention |
| docs | None | Static OpenAPI/docs | Static asset can be reused |
| embeddings | custom-endpoint | DB, crypto | Endpoint key ownership, model discovery, embedding transport and usage |
| fallback | router, scoring, model-groups, penalty-inspector, ratelimit, profile-models, model-state | DB | Core routing state, scoring, cooldowns, profile priorities |
| free-tier | profile-models, provider-quota | DB | Quota state and active profile |
| gemini | model-listing, gemini-map | DB unified key | Gemini wire mapping and inference routing |
| health | health, degradation, provider-quota | DB, provider registry | Live probes, health persistence and quota observations |
| keys | auth, ratelimit, custom-endpoint, custom-model-register, custom-media-register, model-discovery, embeddings, custom-model-tombstone | DB, provider registry, crypto, URL guard | Largest admin domain: encrypted credentials, SSRF, discovery, model registration, cooldowns |
| logs | None directly imported | Persistent DB logs / live log cursor | Durable logs and cursor consistency |
| mcp | model-listing, router, scoring, cache, compression stats | DB/settings | MCP Streamable HTTP plus shared inference state |
| media | custom-endpoint, custom-media-register, media | DB, crypto | Media catalog and custom endpoint registration |
| models | fusion, profile-models, custom-model-tombstone | DB, provider registry | Model CRUD, catalog state, fusion and profile cleanup |
| ollama | model-listing, embeddings, auth | DB/settings | Ollama protocol and selected local/session authentication behavior |
| premium | None directly imported | DB/settings | License/premium state and external workflow |
| profiles | None directly imported | DB | Profile CRUD and seeding |
| proxy | router, embeddings, media, context-handoff, fusion, cache, idempotency, provider-quota, model-groups, model-listing, anthropic-map, compression pipeline | DB, request-log, provider registry via shared routing | Main inference orchestrator; highest fan-in/fan-out and streaming/cancellation complexity |
| responses | router, model-groups, provider-quota, compression pipeline | DB | OpenAI Responses wire protocol over shared routing |
| settings | fusion, model-groups, anthropic-map, gemini-map, url-tokens, router | DB, proxy runtime, provider registry | Global settings and process-wide proxy side effects |
| status | ratelimit, provider-quota | DB, crypto, provider registry | Readiness, key status, encryption readiness and quota/cooldown state |
| update | None directly imported | DB, process/child-process update workflow | Local Node self-update is not available in hosted Worker |
| url-tokens | url-tokens | DB unified key | Revocable public URL-token delegation |

## Cross-route service clusters

### 1. Inference routing cluster

Used by proxy, Anthropic, Responses, MCP and fallback/settings surfaces:
- router and scoring
- model groups and model listing
- profile models and model state
- cooldown/rate-limit and provider quota
- cache and idempotency
- compression pipeline
- context handoff and fusion
- request logging

This cluster must be ported as a coherent core. Porting the OpenAI proxy route without these services would break Anthropic/Responses/MCP and routing parity.

### 2. Provider key and endpoint cluster

Used mainly by keys, embeddings, media, health, settings and status:
- provider registry and adapter lifecycle
- credential encryption/decryption
- custom endpoint ownership and sibling endpoint resolution
- URL/SSRF validation
- model, embedding and media discovery/registration
- health and quota probing
- cooldown clearing and active cooldown display

The encrypted API key row is the join point for many behaviors. Preserve its identity and per-key endpoint ownership during data migration.

### 3. Dashboard persistence cluster

Used by analytics, conversations, logs, backups, cache, profiles, premium, settings and model/key admin routes:
- settings key/value
- request and attempt history
- persistent logs
- profile and profile-model ordering
- model catalog and overrides
- backup metadata and payload objects
- playground conversations
- premium/license state

The original synchronous `getDb()` API is used directly in many route modules. It must be replaced by explicit async repositories or a fully tested adapter. Do not create a fake synchronous wrapper over D1.

### 4. Protocol adapters

- OpenAI-compatible chat and embeddings: `proxy.ts`
- Anthropic Messages: `anthropic.ts`
- OpenAI Responses: `responses.ts`
- Gemini: `gemini.ts`
- Ollama compatibility: `ollama.ts`
- MCP Streamable HTTP: `mcp.ts`

Each protocol has different request/response/streaming semantics but shares routing, provider, quota, auth and observability behavior.

## Suggested repository boundaries

These are proposed Cloudflare interfaces, not existing source modules:

| Repository interface | Owned data | Main callers |
|---|---|---|
| AdminAuthRepository | admins/users, sessions, reset/lockout metadata | auth middleware, auth route, status |
| ProviderKeyRepository | API keys, encrypted proxy fields, model scopes, client profiles | keys, settings, client profiles, health |
| ModelCatalogRepository | models, embeddings, media, overrides, tombstones, source provenance | models, keys, embeddings, media, router |
| RoutingStateRepository | fallback config, profiles, profile models, weights, penalties, cooldowns, quota state | router, fallback, free-tier, health |
| RequestHistoryRepository | requests, attempts, hourly aggregates, idempotency claims | inference protocols, analytics |
| SettingsRepository | settings, unified key metadata, runtime config | almost all route groups |
| CacheRepository | response cache and cache metadata | proxy, cache, MCP |
| ConversationRepository | playground conversations | conversations |
| ServerLogRepository | persistent logs and cursor metadata | logs, error handler |
| QuirkRepository | quirks and selector targets | model listing and dashboard |
| BackupMetadataRepository | backup metadata | backups; R2 stores actual backup bytes |

The final boundaries should follow real query transactions and consistency needs, not simply one repository per table. A route may need a domain-level repository operation that atomically updates multiple tables.

## Porting order suggested by dependency fan-in

1. Async settings and auth/session repository primitives.
2. Provider-key and encrypted credential repository.
3. Model catalog + profile/fallback + model-state repositories.
4. Provider transport and routing service with quota/cooldown coordination.
5. Request history, attempts, idempotency and cache repositories.
6. Protocol adapters (OpenAI, Anthropic, Responses, Gemini, Ollama, MCP).
7. Remaining dashboard-only routes and local-only features (backup, update).

This order is a dependency suggestion, not permission to omit routes. Full API parity remains the target.

## Verification still open

- [ ] Trace each direct service import to concrete DB operations and transitive Node dependencies.
- [ ] Inventory transaction boundaries and cross-table atomic operations per route.
- [ ] Record every route's request schema, response schema, status codes and auth/rate-limit contract.
- [ ] Compare existing API tests with proposed repository interface test coverage.
- [ ] Validate proposed repository boundaries against real query patterns before implementing them.
