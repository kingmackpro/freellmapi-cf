# Cloudflare port: full audit and implementation plan

**Status:** planning / audit; no production deployment or data migration has been performed.  
**Audit baseline:** `main` at `5936928c5171e01449d5412dcebfbf7ac0618b07` (2026-12-29).

## 1. Goal and non-negotiable constraints

Move the hosted FreeLLMAPI application to Cloudflare without turning it into a reduced proxy. Preserve the existing public API behavior, provider coverage, routing decisions, dashboard capabilities, persisted settings, authentication, and operational behavior wherever the platform supports them.

The existing Node.js implementation stays in the repository as the behavioral reference and as the local/desktop implementation. Do not remove it as part of the Cloudflare port.

Porting rules:

1. Do not silently drop an endpoint, provider, model capability, setting, or dashboard screen.
2. Keep request paths, payloads, response shapes, status codes, streaming formats, and error semantics compatible unless an intentional versioned change is approved.
3. Prefer reusing pure TypeScript business logic and adapting its dependencies over rewriting proven algorithms.
4. Treat persistent state, coordination, files, and scheduled work as platform concerns; do not emulate a permanent Node server with process globals.
5. Keep the Cloudflare implementation behind an explicit feature-parity checklist. A passing hello-world Worker is not evidence of a completed port.
6. Do not deploy or run migrations against production until the migration/import tests and security review pass.

## 2. Repository audit snapshot

The current fork contains 1,779 tracked files. The largest relevant areas are:

| Area | Current size | Porting implication |
|---|---:|---|
| `server/src` | 954 files | Main backend port |
| Server tests | 577 files | Strong source of behavioral regression tests |
| Database layer | 77 files | Includes schema helpers and 33 migration modules (1 baseline + 32 incremental) |
| Provider adapters | 81 files | Preserve provider-by-provider, not as one generic adapter |
| API routes | 32 files | Preserve route and wire compatibility |
| Services | 91 files | Many share synchronous database and scheduler assumptions |
| React client | 368 files | Keep and serve the existing Vite build |
| Docs | 190 files | Retain/review hosted-vs-local instructions |
| Desktop app | 109 files | Keep as Node/Electron product, not in the Worker bundle |
| CLI | 34 files | Keep as a local Node client of the remote API |
| Cloudflare scaffold | 9 files | Current MVP foundation, not full parity |

The root is an npm workspace monorepo (`shared`, `server`, `client`, `cli`). The hosted Worker must not accidentally pull the desktop application, CLI runtime, native Node drivers, or the full server test tree into its deployment bundle.

## 3. What can stay, what needs adapting, and what needs rewriting

### A. Keep mostly unchanged

| Component | Plan |
|---|---|
| React 19 / Vite dashboard | Keep the original UI, routes, components, themes, i18n, and client-side state. Build it as static assets and serve it from the Worker origin. |
| Shared TypeScript contracts | Reuse model/provider types and common request/response contracts. |
| Pure business logic | Reuse scoring, routing weights, model capability rules, content conversion, error classification, tool-call repair, response shaping, and other code that has no Node process or storage dependency. |
| Provider-specific request transforms | Keep existing provider payload/header/response transforms when they use standard Fetch and Web Streams APIs. Test each adapter rather than assuming package compatibility. |
| HTTP API paths and protocol formats | Retain the existing paths and semantics for OpenAI-compatible, Anthropic, Gemini, Responses, Ollama-compatible, embeddings, media, search, decision, and MCP surfaces where they are part of the hosted product. |
| CLI as a separate product | The CLI remains a Node program. It can connect to the hosted API; it does not need to run inside Workers. |
| Desktop app as a separate product | Keep Electron-specific behavior in the existing local server edition. |

The dashboard already derives its API base from the Vite base URL and sends its dashboard bearer token to same-origin `/api` endpoints. That is a good fit for one Worker origin serving both the UI and API. Do not replace the original UI with the current embedded HTML dashboard.

### B. Adapt, then test on Workers

| Component | Required changes |
|---|---|
| Express application | Use Cloudflare's supported Node HTTP bridge (`cloudflare:node` / `httpServerHandler`) with the Worker entry point. Preserve route modules where possible. Do not start a normal Node listening socket or use Node server keep-alive tuning. |
| Express middleware | Test CORS, Helmet/CSP, compression, body parsing, multipart handling, request aborts, and streaming under the Worker HTTP bridge. Replace individual incompatible middleware only where tests demonstrate a need. |
| Static file serving | Remove the local `express.static`/filesystem assumption in the hosted path. Use Workers Static Assets for the Vite build and SPA fallback; make sure `/api`, `/v1`, OAuth callbacks, and asset paths route to the correct handler. |
| Environment/config | Replace dotenv and `process.env` configuration reads with typed Worker bindings, environment variables, and secrets. Separate hosted settings from settings that only make sense on a local machine. |
| Encryption | Port AES-256-GCM to Web Crypto or another supported implementation. Define a versioned ciphertext envelope and a safe migration path from the original separate ciphertext/IV/auth-tag columns. Keep the master key in a Worker secret; never store it beside ciphertext in D1. |
| Auth/OIDC | Preserve password login, sessions, OIDC flows, account management, and reauthentication if supported by the hosted edition. Make login lockouts, setup claims, session expiry, and rate-limit state durable and shared rather than module-level Maps. Review redirect/cookie/security behavior on a public domain. |
| Provider network calls | Standard `fetch`/Web Streams code can often stay. Replace custom Node dispatcher/agent assumptions and verify timeout, cancellation, TLS, headers, redirects, and long-running stream behavior. |
| Model catalog | Keep signature verification and catalog rules. Move periodic sync to scheduled events and/or Queue consumers; keep retries idempotent. |
| Request context/logging | Replace AsyncLocalStorage/process-global assumptions with explicit per-request context and Worker-compatible structured logging. |
| Caching | Keep cache semantics, but use an appropriate durable/cache layer and avoid treating module memory as shared persistent state. |
| Rate limiting | Persist shared limits and account/key cooldowns. Choose D1 or a per-key/per-tenant Durable Object where atomic coordination is actually required. |
| Feature flags and premium state | Preserve current policy and contracts; move any local-only or timer-based refresh to Worker bindings, D1, and scheduled work. |

### C. Full redesign or replacement required

| Existing dependency/behavior | Why it cannot be copied directly | Target design |
|---|---|---|
| Synchronous SQLite `Db` abstraction | The current `DbStatement.get/all/iterate/run` and `transaction(fn)` methods are synchronous. D1's Worker binding is asynchronous and rejects explicit SQL transaction-control statements. `node:sqlite` is a non-functional stub in Workers. | Choose D1 with async repositories, or prototype SQLite-backed Durable Objects for an isolated per-instance/per-tenant state model. This is the first major architecture decision. |
| 33 Node SQLite migration modules | They run through a local synchronous migration runner and may use driver-specific behavior. | Convert and validate the complete schema/migration history for the selected Cloudflare storage engine. Preserve column meanings, constraints, indexes, and data. Do not simply copy all migration source files and assume they execute. |
| Filesystem database and key-file management | A Worker does not have a durable writable application directory. | D1/DO for relational state; Worker Secrets for encryption keys; R2 for durable objects, backups, and exports. |
| SQLite file backups and restore | The current implementation opens side databases and reads/writes local dump files. | Design a versioned R2 backup/export format and a tested restore workflow. Preserve manual/scheduled/pre-restore semantics and retention policy. |
| Playground attachment BLOB storage | Attachments are currently stored as SQLite BLOBs. | Store bytes in R2, keep content hash, MIME type, size, and ownership metadata in D1. Preserve the current attachment reference format and deduplication behavior. |
| Node `sharp` image normalization | `sharp` relies on native libvips and cannot be assumed to work in the normal Workers runtime. | Implement and benchmark a Workers-compatible WASM image pipeline or an approved image transformation service. Preserve format, alpha, pixel-count, dimension, and failure-fallback behavior. |
| Node outbound proxy agents | The existing proxy layer supports HTTP(S) and SOCKS through Node agents/Undici. Worker Fetch does not accept the same dispatcher model. | Build a separate egress transport adapter. Test required proxy protocols and TLS behavior. Cloudflare TCP sockets are a lower-level stream API, not a drop-in SOCKS/Undici replacement. If a protocol cannot be supported safely, expose a clearly documented alternative rather than silently ignoring the configured proxy. |
| Node process lifecycle | Startup hooks, signals, graceful shutdown, process safety nets, and keep-alive socket tuning are Node server concepts. | Use Worker `fetch`, `scheduled`, and Queue handlers, with platform lifecycle semantics. |
| Process timers / NodeScheduler | Module-level timers disappear when instances are evicted or redeployed. | Cron Triggers for periodic fleet-wide jobs; Queues for retryable work; Durable Object alarms only for entity-specific schedules. All jobs must be idempotent. |
| Local machine access | A public Worker cannot reach the operator's browser/device `localhost`, private LAN, Docker socket, or local Ollama server by pretending to be that machine. | Keep local integrations in desktop/local mode or design a separately authenticated outbound agent/tunnel. Never expose local services by weakening network security. |

## 4. Cloudflare platform mapping

Recommended initial platform set:

| Cloudflare product | Responsibility | Notes |
|---|---|---|
| Workers | HTTP API, authentication, provider routing, protocol adaptation, streaming, scheduled and Queue entry points | One application entry point; no persistent in-memory state. |
| Workers Static Assets | Original React/Vite dashboard | Same-origin browser UI and API. Configure SPA fallback carefully. |
| D1 | Relational application data | Best default if we accept the async repository rewrite. Review per-database throughput and row/blob limits before storing telemetry or binary content. |
| R2 | Attachments, backup archives, exported/imported files | Store object data in R2 and searchable metadata in D1. |
| Worker Secrets | Encryption master key, OIDC secrets, other credentials | Never commit values or log secrets. |
| Queues | Provider checks, model probes, catalog sync tasks, backup work, retention sweeps, and other retryable jobs | Consumers must tolerate duplicate delivery and use idempotency keys. |
| Cron Triggers | Periodic scheduling | Trigger work; do not run the entire fleet of jobs in an unbounded loop. |
| Durable Objects (selectively) | Per-key/per-tenant concurrency, atomic cooldowns, idempotency claims, and serialized coordination | Do not route all application traffic through one global Durable Object. Use only where its single-entity consistency is needed. |
| Workers Analytics Engine (optional) | High-volume aggregate/telemetry events | Consider only after measuring D1 analytics write/query cost. Keep operationally important recent request records in the transactional store. |
| Cloudflare Containers (fallback/alternative) | Linux/native runtime for a compatibility-heavy deployment | Paid-plan option; useful for native packages or a Node-compatible backend, but container disks are ephemeral by default. It does not remove the need for durable database/file storage. |

### Important platform constraints

- Workers memory is limited; request and response bodies should stream wherever possible. Do not copy the current 25 MB body parser behavior into a path that buffers multiple large bodies or base64 images in memory.
- Free and Paid Workers have different CPU, request, subrequest, and storage allowances. Check the current account plan and current product limits before promising throughput or cost.
- D1 is SQLite-derived but not a drop-in synchronous `better-sqlite3` driver. It manages transactions through batch operations and does not accept explicit `BEGIN`/`COMMIT` control through the Worker binding.
- D1 has per-database storage and throughput limits. The current D1 documentation lists a 500 MB maximum database on Free and 10 GB on Paid, a 2 MB maximum row/BLOB/string value, and one-at-a-time query processing per database. We need to model request-log and analytics retention accordingly.
- SQLite-backed Durable Objects expose synchronous SQL, but each object's storage is private to that object. They are a possible compatibility route only if request execution and data ownership are designed around the object's boundary. A single global object risks becoming a serialization bottleneck.
- Queue delivery is at least once. Duplicate task execution must not create duplicate backups, consume a provider quota twice, or corrupt key/model status.
- Containers provide a Linux environment but their disk is ephemeral by default. A SQLite file on container disk is not a durable production database.

## 5. Database architecture decision gate

Do not begin converting all 91 services until we have a representative storage prototype and can compare the cost of the two credible designs.

### Option A — D1 with asynchronous repositories (recommended default)

Introduce typed async repositories for keys, models/catalog, settings, profiles, sessions, request logs, quotas/cooldowns, usage, backups, and attachments. Convert service methods to await repository operations. D1 is the main relational store; R2 handles binary objects.

**Advantages:** conventional Worker architecture, D1 is directly available to any request handler, easier to reason about across independent request invocations, clear separation between DB and object storage.

**Cost:** substantial code change because the current storage interface is synchronous and deeply used. Multi-step transactions need to become explicit D1 batches or designed atomic operations. Hot paths and query patterns need careful tuning.

### Option B — SQLite-backed Durable Object storage

Prototype a Durable Object that owns one FreeLLMAPI installation or one tenant's state and exposes the necessary application operations. Its SQLite API is synchronous, which may preserve more of the current synchronous database call pattern.

**Advantages:** synchronous SQL inside the object, strongly consistent per-object state, alarms for entity-specific scheduling.

**Cost/risk:** the object owns its own private database and the code that uses that database must execute within that object's context. This is not a general D1 adapter. A global per-deployment object may serialize too much inference/admin work and become a bottleneck. We must test concurrent requests, streaming inference duration, object lifecycle, and data size before selecting it.

### Decision test

Build a small isolated prototype covering:
- create/read/update encrypted provider keys;
- model lookup and one multi-step update;
- one request-log/usage write;
- atomic cooldown/idempotency claim under concurrent requests;
- one streaming inference request that does not hold a database lock while waiting on the provider.

Measure code churn, correctness, latency, concurrency, and operational complexity. Pick one primary storage architecture; do not mix D1 and DO as competing sources of truth. Durable Objects may still be used for targeted coordination in a D1 design.

## 6. Provider and API parity strategy

Do not hand-port providers in arbitrary order. First classify adapters by transport shape and reusable behavior:

1. OpenAI-compatible HTTP providers.
2. Native Google/Gemini and Anthropic transports.
3. Search, browsing, and decision providers.
4. Embedding and reranking providers.
5. Image, speech, transcription, and video providers.
6. Specialized providers with custom auth, polling, binary payloads, or non-standard streaming.
7. Custom endpoints and user-defined provider configuration.

For each adapter, record: auth method, URL construction, request transform, response transform, stream protocol, timeout/cancellation behavior, model discovery, health check, quota metadata, retry/error rules, and required Node packages.

Port the shared provider base and transport abstractions before porting all adapters. A provider that uses only Fetch and standard streams may need little change; one coupled to custom Node agents, native modules, filesystem access, or Node stream classes needs a transport or feature rewrite.

The public API parity list must include at least:

- OpenAI-compatible chat completions and model listing.
- Anthropic Messages.
- Gemini `/v1beta` routes.
- OpenAI Responses.
- Ollama-compatible routes (remote Ollama only in hosted mode unless a companion agent is designed).
- Embeddings, reranking, search, decision, moderation, and media generation/transcription.
- MCP Streamable HTTP endpoint, where supported by the hosted product.
- Existing compatibility path rewrites, auth rules, body limits, streaming error format, retry headers, and cancellation behavior.

## 7. Dashboard and admin feature parity

The original React UI remains the product UI. Every screen should be mapped to its current API dependencies before backend implementation.

Parity groups:

- Setup, login, logout, password/session management, and OIDC.
- Provider keys: add/edit/reveal/delete, import/export, test, discover models, status, health, quotas, and per-key proxy settings.
- Model catalog, custom models/endpoints, model capability overrides, model state, scopes, egress, retirement/tombstones, and sync.
- Routing chains, routing strategy, weights, fallbacks, profiles, client profiles, concurrency, rate limits, cooldowns, budgets, and key pause/enable controls.
- Playground conversations, attachments, tool calls, streaming, images/audio where supported.
- Logs, request attempts, analytics, usage, quota observations, health, and provider status.
- Cache and compression settings, backup/import/restore, search and decision settings, premium/license status, docs/status/update endpoints.

A screen is not considered ported merely because it renders. Its read and write workflows, validation, error messages, auth gates, empty states, and refresh behavior must work.

## 8. Local/desktop features versus hosted features

The repository represents more than one deployment shape. The Cloudflare edition must not claim to support capabilities that depend on the customer's own computer.

| Feature | Hosted Cloudflare edition | Existing Node/Desktop edition |
|---|---|---|
| Browser dashboard | Yes; same UI, Worker-hosted assets | Yes |
| Provider routing and public API | Yes, after parity port | Yes |
| Remote provider health checks/catalog sync | Yes, scheduled/queued | Yes |
| Local Ollama at `127.0.0.1` | Not directly; requires authenticated outbound agent/tunnel | Yes |
| Local filesystem and SQLite DB file | No; use D1/DO/R2 | Yes |
| Docker management/local container actions | No direct access to operator's Docker daemon | Keep local |
| Electron tray, startup integration, desktop updater | No | Keep local |
| CLI | Runs locally and talks to remote API | Runs locally |
| User-configured outbound SOCKS/HTTP proxy | Requires a separately validated egress implementation | Existing support remains |
| Image normalization using native `sharp` | Replace with Worker-compatible processing or a service | Existing support remains |

The hosted and local products should share contracts and pure business logic, not pretend that the execution environments are identical.

## 9. Ordered implementation phases

### Phase 0 — Complete inventory and baseline (planning gate)
- Generate an endpoint-to-route-to-service dependency map for all 32 routes.
- Generate a provider capability/transport inventory for all provider adapters.
- Inspect all 33 database migration modules, schema objects, SQLite features, and data types. First-pass inventory: `cloudflare/MIGRATION_INVENTORY.md`.
- Inventory every Node built-in, native package, filesystem access, process lifecycle hook, timer, and network-agent usage.
- Record current API fixtures and representative behavior from the Node version.
- Decide the explicit hosted product scope versus local-only capabilities.

**Exit:** inventory and parity checklist are reviewed; no feature has been silently excluded.

### Phase 1 — Worker runtime shell
- Replace the standalone MVP HTML dashboard with the real React/Vite asset build.
- Configure Workers Static Assets and SPA routing.
- Mount the existing Express app through the supported Worker HTTP bridge.
- Preserve `/api`, `/v1`, `/v1beta`, `/mcp`, and protocol-specific paths.
- Adapt only middleware that fails runtime tests.
- Generate Worker binding types from Wrangler configuration.

**Exit:** dashboard loads from the Worker asset binding; a representative admin API and streaming API route work locally under Workers.

### Phase 2 — Persistence prototype and migration foundation
- Complete the D1-vs-DO storage prototype described above.
- Create the selected async repository/DO boundary.
- Convert the complete schema/migration sequence and compare the resulting schema against the original SQLite database.
- Create a local migration utility for original DB + environment config.
- Define a credential migration path: decrypt with the original user-provided key locally, then re-encrypt with the Cloudflare master key. Do not ask for secret values in chat.
- Preserve IDs, settings, model references, provider keys, profiles, routing chains, quotas, and request history that the hosted product needs.

**Exit:** round-trip import tests pass on sanitized copies; ciphertext can be validated without exposing plaintext secrets in logs.

### Phase 3 — Security and account lifecycle
- Port setup, login, logout, sessions, account/password updates, OIDC, reauthentication, and recovery where supported.
- Implement durable login and API rate limiting.
- Secure first-run setup so a random visitor cannot claim a publicly accessible uninitialized deployment.
- Use Worker secrets for master keys and provider/OIDC secrets.
- Review CORS, CSP, cookies, trusted origins, SSRF/egress validation, authorization boundaries, and secret redaction.

**Exit:** authentication/security tests pass against a public-origin preview protected during initial setup.

### Phase 4 — Provider transport and routing core
- Port provider base and transport abstraction first.
- Port common OpenAI-compatible adapters.
- Port native provider families and specialized adapters in groups.
- Port key selection, model scopes, routing scores, fallback chains, cooldowns, concurrency, budgets, quota observations, and idempotency.
- Make provider health and model probes queueable and retry-safe.

**Exit:** provider fixtures and routing behavior match the Node reference across representative success, failure, quota, retry, and streaming cases.

### Phase 5 — Protocol and feature endpoints
- Port OpenAI, Anthropic, Gemini, Responses, Ollama-compatible, MCP, embeddings, rerank, search, decisions, moderation, and media routes.
- Stream bodies end-to-end; handle client cancellation and upstream failure without reading all data into memory.
- Port the request/response transforms and protocol compatibility rules.

**Exit:** protocol test suite passes with the same payload and status behavior as the Node reference.

### Phase 6 — Admin/dashboard API parity
- Port keys, models, catalog state, profiles, fallback, settings, logs, analytics, quotas, cache, compression, playground, attachments, backups, docs, status, and other dashboard APIs.
- Reconnect each original UI screen to the hosted API.
- Keep unsupported local-only screens explicitly hidden or labelled in hosted mode rather than returning fake success.

**Exit:** every enabled dashboard screen passes a read/write workflow test.

### Phase 7 — Files, background work, and operations
- Move attachments and backup archives to R2.
- Implement backup creation, download, retention, restore, and import/export workflows.
- Add Cron and Queue consumers for catalog sync, health checks, quota refresh, model discovery/probes, and retention.
- Ensure queue consumers are idempotent and observable.
- Add structured Worker logs/traces and operational health checks.

**Exit:** backup/restore and background retries are tested, including duplicate queue delivery and Worker restart scenarios.

### Phase 8 — Full parity, migration rehearsal, and cutover readiness
- Run the original Node test suite where applicable and all Worker-specific tests.
- Add cross-runtime golden tests for the same requests against Node and Worker.
- Test load/concurrency, request body sizes, long streams, client aborts, D1 query budgets, quotas, and R2 restore.
- Rehearse data import on a clean Cloudflare staging environment.
- Run a security review and a documented rollback/data-recovery rehearsal.
- Only then prepare a production deployment plan.

**Exit:** the feature-parity matrix contains no unreviewed gaps; build, typecheck, tests, migration rehearsal, and security checks pass. Deployment is a separate explicit step.

## 10. Required validation and definition of done

Minimum test categories:

- **UI:** original dashboard asset build, SPA navigation, API base path, authentication, refresh/reconnect, and all enabled screens.
- **API compatibility:** exact request paths, auth, validation, response bodies, HTTP statuses, headers, and errors.
- **Streaming:** SSE/NDJSON chunk ordering, keepalive behavior, first-token delays, mid-stream failure, cancellation, and no buffering of the full response.
- **Routing:** model selection, profile scopes, fallback order, scoring, budgets, concurrency, cooldowns, idempotency, and quota accounting.
- **Providers:** provider-specific fixtures, key validation, model discovery, error mapping, retry-after parsing, and stream transforms.
- **Persistence:** all migrations, foreign keys, indexes, unique constraints, concurrent writes, and import/export.
- **Secrets:** encryption/decryption, key rotation, import of old ciphertext, session hashing, redaction, and no secret leakage in errors/logs.
- **Files/jobs:** R2 attachment deduplication, backup restore, retention, Queue duplicate delivery, Cron retry, and Worker restart.
- **Security:** setup claim, brute-force rate limits, session expiry/revocation, CORS, CSRF-relevant cookie behavior, egress/SSRF guards, and tenant isolation if multi-tenant.
- **Limits:** representative concurrency and throughput on the actual plan, including D1 query/write budgets and Worker memory/CPU limits.

Definition of done: the hosted version preserves the feature set it claims to support, every unsupported local capability is identified, no secrets are committed or copied into logs, data import/restore is proven, and all enabled UI/API workflows pass parity checks.

## 11. Current Cloudflare MVP: known gap

The current `cloudflare/worker/src/index.ts` and `dashboard.ts` are a small proof-of-concept. They implement basic D1-backed provider/key records, a minimal admin surface, and a narrow OpenAI-compatible chat/models path. They do not yet port the original provider registry, Express route set, React dashboard, routing engine, complete auth/OIDC behavior, analytics, logs, profiles, backups, attachments, or the original configuration/data model.

Do not mistake the MVP for the final application. It is a starting point for the runtime and deployment scaffold and should be replaced incrementally by the full port.

## 12. Known unknowns to resolve in Phase 0

- A complete AST-level scan of all backend imports and Node-only APIs has not yet been run.
- Every provider adapter has not yet been bundle-tested in Workers; per-provider compatibility remains unverified until transport classification and tests are complete.
- All 32 route modules have been counted, but a complete endpoint and screen-to-endpoint mapping still needs to be generated.
- All 33 modules have been enumerated and first-pass reviewed; full baseline column/constraint/seed extraction and automated compatibility validation remain open. See `cloudflare/MIGRATION_INVENTORY.md` for the source inventory and migration-by-migration notes.
- The right primary database model (D1 async repositories versus per-instance SQLite Durable Objects) is not yet selected.
- The exact hosted scope for local Ollama, arbitrary outbound proxies, and desktop-only features must be documented.
- The original user database and secrets are not part of this repository audit. A real migration rehearsal requires a sanitized database copy and a safe local secret-handling process.

## 13. Current status

| Workstream | Status |
|---|---|
| Repository structure inventory | Initial inventory complete |
| Cloudflare product mapping | Initial architecture complete |
| Original React GUI integration | Not started |
| Express-on-Workers runtime shell | Not started |
| Database architecture decision | Open; prototype required |
| Complete schema/migration conversion | Not started |
| Authentication/security parity | Not started |
| Provider transport/base port | Not started |
| Provider adapters | Not started |
| API route parity | Not started |
| Dashboard API parity | Not started |
| R2 files/backups | Not started |
| Cron/Queue jobs | Not started |
| Full tests and migration rehearsal | Not started |
| Production deployment | Not started |
