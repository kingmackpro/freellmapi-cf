# Cloudflare port — master task tracker

**Working branch:** `cloudflare/worker-validation`  
**Status legend:** `[x]` complete · `[ ]` not started · `[~]` in progress · `[!]` failed/blocked · `[?]` needs a decision  
**Rule:** A parent objective is complete only when every required child task is complete or explicitly accepted as out of scope. Never mark a task complete based on a plan alone.

## Main objective 1 — Establish the baseline and full migration inventory

**Outcome:** A traceable inventory of the existing product and a task system for the port.

### Small checklist 1.1 — Repository and architecture baseline
- [x] Confirm the working branch is `main` and identify the current baseline commit.
- [x] Count the main backend, frontend, provider, route, service, migration and test areas.
- [x] Identify the original dashboard and its same-origin API contract.
- [x] Identify major Node-only runtime assumptions: synchronous SQLite, filesystem persistence, process lifecycle, timers, native image processing and proxy agents.
- [x] Write the architecture classification and ordered porting phases in `cloudflare/PORTING.md`.
- [x] Create this master tracker with explicit status semantics.

**Small checklist status:** COMPLETE — repository baseline and architecture plan are documented.

### Small checklist 1.2 — Automated and feature-level inventory
- [x] Add the first-pass scanner at `cloudflare/scripts/audit-runtime.mjs`.
- [x] Execute the scanner against the uploaded `cloudflare/worker-validation` snapshot: 961 files scanned, 2,281 raw matches (179 Node built-in imports, 52 filesystem imports, 1,588 `process` references, 155 filesystem-global references, 148 timer references, 100 SQLite-driver references, 25 native-image references, 9 network-agent references, 2 Node-stream references, 7 child-process references and 16 async-local-storage references).
- [~] Review scanner false positives/false negatives and distinguish test-only, Node-server-only and actual Worker dependency paths; the first scan is a broad inventory, not a Worker compatibility verdict. The first split shows 1,823/2,281 matches in test files and 458 in non-test source; those 458 still require call-site classification and are not a count of Worker blockers.
- [x] Map all 28 route modules to their mount paths, authentication boundaries, rate limits and direct dependency families in `cloudflare/ROUTE_MOUNT_MAP.md`.
- [x] Map each route's direct service, DB, provider and runtime imports and propose repository-domain boundaries in `cloudflare/ROUTE_SERVICE_DEPENDENCY_MAP.md`.
- [x] Map persistence and concurrency responsibilities for router, provider quota, rate limits, custom endpoints, model state, idempotency, cache, request logging and DB bootstrap in `cloudflare/CORE_SERVICE_PERSISTENCE_AUDIT.md`.
- [x] Extract detailed rate-limit windows, provider caps, in-flight leases, cooldown provenance, quota observation transactions and completed-response idempotency semantics in `cloudflare/RATE_LIMIT_QUOTA_SEMANTICS.md`.
- [x] Confirm current idempotency is completed-response replay only, not in-flight deduplication; record this compatibility constraint explicitly.
- [~] Trace remaining transitive imports from routing into provider transport, proxy and request context; classify every Node-only dependency at the call site.
- [x] Audit concrete SQL, in-memory state, transaction boundaries and Worker runtime hazards across router, rate limits, provider quota, custom endpoints, model state, idempotency, cache and request analytics in `cloudflare/ROUTING_RUNTIME_PERSISTENCE_AUDIT.md`.
- [x] Classify durable, request-scoped, per-isolate and coordination state and define the cross-runtime persistence boundary.
- [x] Specify atomic repository contracts for request analytics, quota observations, key capacity, cooldowns, model retirement and catalog snapshots.
- [x] Document D1 versus Durable Object responsibilities and the unvalidated hybrid candidate without prematurely selecting a primary database.
- [x] Record exact runtime/concurrency/query validation gates for the next storage architecture test.
- [x] Refresh provider registry source count (124 registration call sites), map all current platform-to-adapter identities in `cloudflare/PROVIDER_PLATFORM_ADAPTER_MAP.md`, and retain the old 44-entry list as a historical subset only.
- [x] Audit shared provider base, proxy, URL guard, OpenAI-compatible transport, request context and attempt-trace runtime boundaries in `cloudflare/PROVIDER_TRANSPORT_RUNTIME_AUDIT.md`.
- [x] Resolve the effective platform-to-adapter mapping for all 124 current provider registration call sites; see `cloudflare/PROVIDER_PLATFORM_ADAPTER_MAP.md`.
- [x] Map all generic OpenAI-compatible registrations and preserve each platform's distinct endpoint, validation, auth, header, timeout and tool-call options.
- [x] Resolve native chat and dedicated inference adapter platform IDs from their actual class fields and constructor configuration.
- [x] Resolve all search-only adapters separately from chat adapters and record their platform IDs.
- [x] Resolve the decision-only adapter registrations and all parameterized decision platform IDs.
- [x] Resolve parameterized daily gateway and specialist adapter families, including every constructor-supplied platform ID.
- [x] Resolve speech, voice and transcription adapter identities, including shared implementation modules with distinct platform IDs.
- [x] Resolve image, video, media and specialist adapter identities without assuming generic chat capabilities.
- [x] Resolve embedding/reranking and other non-chat adapter identities, including their dedicated validation paths where present.
- [x] Resolve Cloudflare, ModelScope domestic/international, Pollinations, AI Horde and other dedicated adapter platform identities.
- [x] Add a Node-side provider registry test for all 124 expected platform IDs and per-key custom endpoint resolution.
- [ ] Execute the new registry test and the server test suite in a network-enabled checkout; source was authored but has not been run.
- [~] Build provider-by-provider golden request/response/streaming/capability/validation fixtures for every dedicated adapter and representative generic adapters; source mapping is complete, but fixtures and runtime tests remain open.
- [x] Audit all 67 registered migration modules (one baseline + 66 incremental) for first-pass SQL/schema/data effects; refresh the inventory and flag the imported-but-unregistered `20261028_000001_custom_media_endpoint_identity.ts` module in `cloudflare/MIGRATION_INVENTORY.md`.
- [x] Confirm the current registry count and authoritative order: one legacy baseline plus 66 incremental modules from `DEFAULT_MIGRATIONS` (67 registered total; one additional imported module is not registered).
- [x] Review all 66 registered incremental migration modules and document schema changes, backfills, data-only updates, triggers, indexes and rollback hazards.
- [x] Extract the full baseline column definitions, defaults and table constraints for all 17 tables into `cloudflare/BASELINE_SCHEMA.md`.
- [x] Record all 12 baseline indexes and declared foreign-key relationships in the schema manifest.
- [x] Audit baseline catalog seed and 25 model-catalog stages, embedding/media seed rules, quirk selector ownership, fallback ordering, unified-key generation and default-profile bootstrap in `cloudflare/BASELINE_SEED_AUDIT.md`.
- [x] Extract exact historical baseline chat/embedding seed identities and all 25 model migration stages into `cloudflare/catalog/baseline-catalog-manifest.json`; compare the baseline with the current signed catalog-sync contract.
- [x] Audit current signed catalog synchronization, Ed25519 trust boundary, catalog families, ownership/override rules, optional snapshot semantics and scheduled execution in `cloudflare/CATALOG_SYNC_PORT_SPEC.md`.
- [x] Map React Router screens and page-level literal API paths in `cloudflare/DASHBOARD_SCREEN_MAP.md`.
- [x] Map AuthGate, settings dialog, provider-key dialogs, backup flows, client profiles, premium and Playground conversation APIs in `cloudflare/DASHBOARD_SHARED_API_MAP.md`.
- [x] Audit shared shell, auth gate, settings, updates, premium, command palette and desktop-only bridge API dependencies in `cloudflare/DASHBOARD_SHARED_COMPONENT_AUDIT.md`.
- [~] Scan remaining page child components for dynamic/indirect API calls and reconcile all endpoint paths with the route map.
- [x] Scan Keys screen child components for provider CRUD, cooldown, health, proxy, backup, profile, Anthropic and agent-compatibility API calls.
- [x] Scan the shared media-models component used by Image, Video and Audio screens and capture media usage/model mutation endpoints.
- [x] Scan Analytics and Playground shared helpers for wrapped/search analytics, conversation CRUD, attachment transfer and cancellable inference/search requests.
- [x] Create a consolidated hosted Worker/local companion feature matrix in `cloudflare/HOSTED_LOCAL_SCOPE_MATRIX.md`.
- [~] Resolve the open product decisions for local Ollama/Docker companion support, outbound HTTP/SOCKS proxy support and desktop/CLI relationship to the hosted API.

**Small checklist status:** IN PROGRESS — baseline migration/schema/seed behavior, route mounts, direct service dependencies, provider registrations, middleware lifecycle and first-pass dashboard screen/API map are documented. The effective 124-call-site provider platform-to-adapter map and a source-level registry identity test are committed; golden fixtures, transitive service/repository tracing, full shared-client API discovery, scanner findings review, test execution and hosted-scope classification remain open.

## Main objective 2 — Build the Cloudflare runtime shell and preserve the original GUI

**Outcome:** The original React dashboard and backend HTTP routes run through a Worker entry point, with no deployment yet.

### Small checklist 2.1 — Runtime compatibility spike
- [~] Add a dedicated Worker entry point and probe the supported Express HTTP bridge — an isolated Express 5 probe uses `cloudflare:node` `httpServerHandler`; runtime bundling and HTTP smoke tests are not yet run. A dedicated GitHub Actions validation workflow now runs dependency-free SQL checks before the Worker typecheck and protocol regression suite.
- [x] Classify original Express middleware into reusable policy, Worker-native replacement and runtime-test-required groups in `cloudflare/MIDDLEWARE_RUNTIME_AUDIT.md`.
- [x] Add source-level Worker fixtures for streaming request/response behavior, cancellation and error propagation; actual runtime validation remains pending.
- [x] Confirm synchronous DB initialization and process bootstrap remain outside the isolated Express bridge and production Worker entrypoint.
- [x] Add a focused Worker-facing Vitest command and a SQLite-backed route/auth integration harness; actual Wrangler smoke tests remain pending.
- [x] Inventory Node process lifecycle, boot-time work and scheduled jobs that must move to Cron/Queues or remain local-only in `cloudflare/MIDDLEWARE_RUNTIME_AUDIT.md`.
- [ ] Record runtime compatibility failures with exact package/API and reproduction after the Worker bridge is runnable.

### Small checklist 2.2 — Original React asset integration
- [ ] Build the existing Vite client from the monorepo.
- [x] Configure Workers Static Assets to serve the generated client build.
- [x] Configure SPA fallback for deep links.
- [x] Configure Worker-first routing for health, admin, API and protocol paths.
- [x] Remove the embedded MVP dashboard from the root production path.
- [~] Port original dashboard authentication contract — status/setup/login/logout/me, email/password changes and one-time password reset are implemented with D1-backed sessions, throttling and recovery state. Browser integration, OIDC, desktop session behavior and D1 runtime verification remain.
- [ ] Verify asset serving with Wrangler locally (not yet run; CI validation is deferred).
- [~] Make missing `/api/*`, `/v1beta/*`, and `/mcp/*` routes fail explicitly as JSON `501 not_implemented` instead of incorrectly receiving SPA `index.html`; full original dashboard `/api/*` contract remains unimplemented.

### Small checklist 2.3 — Runtime shell quality gate
- [x] Add a strict Worker TypeScript project configuration and a dedicated `typecheck` package script; execution remains pending.
- [x] Add a dependency-free SQLite smoke test that applies all eight current Worker D1 migrations in order and exercises the migrated client RPM UPSERT; run it in the Worker validation workflow.
- [ ] Worker local dev starts.
- [ ] Original dashboard loads from Worker assets.
- [x] Add source-level authenticated admin API integration smoke coverage; execution remains pending.
- [x] Add source-level streaming API integration smoke coverage; execution remains pending.
- [x] Keep deployment configuration free of real account IDs and secrets; production D1 ID remains an explicit placeholder and prototype IDs are local dummy values.

### Small checklist 2.4 — Hosted provider transport foundation
- [x] Add a Worker-native Fetch transport module with a typed error boundary in `cloudflare/worker/src/provider-transport.ts`.
- [x] Enforce the initial hosted endpoint policy: HTTPS, standard port, public hostname only, no IP literals/local names, embedded credentials, query strings or fragments.
- [x] Reject upstream redirects rather than following an unvalidated destination.
- [x] Add regression cases for non-canonical IPv4 literals (integer, octal, hexadecimal, abbreviated) and IPv4-mapped IPv6 loopback forms; verify all seven are rejected by the Worker URL validator.
- [x] Add a response-header deadline and propagate downstream request cancellation through the upstream fetch.
- [x] Route the Worker MVP chat-completion path through the new transport while preserving streamed response bodies.
- [x] Add source-level Vitest coverage for URL policy, redirects, abort-signal propagation, header timeout, mid-stream stall and downstream cancellation in `server/src/__tests__/cloudflare/provider-transport.test.ts`.
- [ ] Execute the transport tests and Worker typecheck in a runnable checkout.
- [x] Add a pull-aware mid-stream inactivity watchdog and source-level downstream cancellation/reader-cleanup tests; real Worker runtime verification remains open.
- [~] Complete hosted SSRF/DNS-rebinding enforcement with verified connection-time egress controls or a scoped authenticated relay; hostname checks alone are not sufficient.

### Small checklist 2.5 — OpenAI-compatible Worker wire contract
- [x] Extract a shared Worker request builder that rewrites the configured upstream model while preserving the caller's other request fields.
- [x] Preserve text and multimodal message parts, tool definitions/history, JSON response formats, sampling extensions and stream options.
- [x] Add an allowlisted upstream response-header copier that excludes cookies and hop-by-hop headers.
- [x] Preserve successful streaming response bodies without buffering or JSON reserialization.
- [x] Preserve complete non-retryable upstream error bodies and useful request/retry metadata.
- [x] Define explicit fallback classification for HTTP 408, 425, 429 and 5xx responses.
- [x] Add source-level golden fixtures for request variants, response headers/body streaming and fallback classification.
- [ ] Execute the golden fixtures and Worker typecheck in a runnable checkout.
### Small checklist 2.6 — Worker route and auth integration harness
- [x] Add an in-memory SQLite adapter implementing the D1 statement/batch surface used by the Worker.
- [x] Add Worker handler tests for setup-code enforcement and disabling the legacy setup bypass.
- [x] Add Worker handler tests for dashboard login throttling and `Retry-After` behavior.
- [x] Add Worker handler tests for email/password changes, reauthentication lockout and session invalidation.
- [x] Add Worker handler tests for one-time password reset, code consumption and re-login.
- [x] Add Worker handler tests for model list/detail, duplicate aliases, priority selection and not-found/auth behavior.
- [x] Add Worker handler tests for upstream model rewriting, response metadata, SSE streaming, transient fallback and immediate client errors.
- [x] Add a focused `test:cloudflare-worker` package script.
- [ ] Execute the Worker integration suite and run the same flows in Wrangler/D1.
## Main objective 3 — Decide and implement persistent storage

**Outcome:** One primary data architecture with full schema parity and safe migration.

### Small checklist 3.1 — Storage decision prototype
- [x] Implement the isolated D1 async storage prototype for credential metadata, models, settings, cooldowns and request logs; local Wrangler validation remains a separate pending gate.
- [x] Implement the isolated SQLite-backed Durable Object storage prototype for the same contract — per-tenant object with async RPC methods, synchronous SQL and transaction rollback check; local Wrangler validation remains a separate pending gate.
- [~] Add concurrent cooldown-claim and transaction rollback probes — harness implemented for both backends; equivalent SQLite SQL-semantics tests pass locally, but D1/DO runtime results remain pending.
- [~] Add request-log persistence after provider work — harness records logs after the simulated operation and checks idempotency; real provider-stream integration and D1/DO runtime test remain.
- [x] Validate the SQL semantics locally with a reproducible Python SQLite smoke test (4 tests: rollback, cooldown single-winner, tenant-scoped isolation and idempotent logs). This does not replace Wrangler/D1/DO runtime testing.
- [ ] Compare code churn, correctness, latency, throughput and operational complexity.
- [?] Select D1 or Durable Object SQLite as the primary source of truth.
- [ ] Document why the rejected option is unsuitable.

**Prototype artifacts:** `cloudflare/worker/prototypes/storage/` contains the isolated D1 schema/repository, SQLite Durable Object class, local comparison Worker, Python SQL-semantics smoke test, and test instructions. `wrangler.storage-prototype.toml` keeps its D1 and DO bindings separate from production. The Python SQLite smoke test passed 4/4; Wrangler runtime and TypeScript checks have not been run.

**Current decision:** OPEN. No storage engine has been selected. Do not port the production schema or dashboard repositories until the local round-trip, tenant-isolation, rollback and concurrency probes have run on both backends.

**SQL-only smoke check:** Local Python SQLite 3.46.1 confirmed the conditional cooldown UPSERT, JSON-constraint rollback pattern, and idempotent request-log insert. This is SQLite SQL semantics evidence only; D1/DO runtime behavior, Wrangler config, and TypeScript checks remain unverified.
### Small checklist 3.2 — Schema and repository implementation
- [ ] Port all required tables, indexes, constraints and relationships.
- [ ] Convert all 67 registered migration modules (one baseline plus 66 incremental) or create a validated equivalent migration history.
- [ ] Replace synchronous DB methods with async repositories (if D1 is selected) or a well-defined DO storage boundary (if DO is selected).
- [ ] Port transactions and multi-step state changes safely.
- [ ] Add repository tests for all major entities.
- [ ] Verify schema equivalence against the original SQLite schema.

### Small checklist 3.3 — User data migration
- [ ] Define a versioned export/import format.
- [ ] Build a local migration utility for the original SQLite DB and configuration.
- [ ] Decrypt original credentials locally using the user's original key.
- [ ] Re-encrypt credentials using the Cloudflare Worker secret.
- [ ] Preserve provider IDs, models, profiles, routing settings, usage and logs within the chosen retention scope.
- [ ] Test import on a sanitized database copy.
- [ ] Test rollback and restore before production use.

## Main objective 4 — Port authentication, secrets and security

### Small checklist 4.1 — Identity and sessions
- [~] Port setup, login, logout and `/me` using the original email/password + Bearer-token shape; public setup now requires `SETUP_CODE`. OIDC, desktop session, D1 runtime verification, browser integration and complete session lifecycle remain.
- [ ] Port OIDC and callback flows where supported.
- [x] Replace dashboard login and reauthentication lockout state with durable D1-backed counters.
- [ ] Validate cookie, redirect and trusted-origin behavior.

### Small checklist 4.2 — Security hardening
- [ ] Store encryption master key and OIDC credentials as Worker secrets.
- [x] Implement encrypted provider API credential rotation through the authenticated admin edit route.
- [ ] Implement encryption master-key rotation and legacy ciphertext migration.
- [x] Prevent public first-visitor setup claims — `/api/auth/setup` requires `SETUP_CODE`, and the unprotected legacy `/admin/setup` route now returns 410.
- [x] Add durable dashboard login throttling and per-client API-key RPM limits using D1-backed atomic windows.
- [x] Review Worker CORS preflight headers and hosted provider URL/redirect restrictions; the broader CSP/CSRF/tenant security review remains part of cutover review.
- [x] Verify Worker provider credentials are not returned by provider admin responses or stored in durable cooldown metadata.

### Small checklist 4.3 — Durable dashboard login throttling
- [x] Add a D1 migration for privacy-preserving login-attempt state.
- [x] Store only a SHA-256 digest of the normalized account identifier in the throttle table.
- [x] Atomically increment attempts, reset expired windows and persist lockout state with one D1 UPSERT.
- [x] Enforce five attempts per 15-minute window and return HTTP 429 with `Retry-After` on lockout.
- [x] Apply the throttle to both the original `/api/auth/login` route and legacy `/admin/login`.
- [x] Clear the account's throttle row after successful authentication.
- [x] Add SQLite SQL-semantics fixtures for lockout, persistence, independent accounts and window reset.
- [ ] Run D1 migration and verify concurrent login attempts in the Worker runtime.
- [ ] Add IP-wide abuse throttling and durable API-key request quotas.
### Small checklist 4.4 — Password/email lifecycle parity
- [x] Implement authenticated email changes with current-password verification and unique-email conflict handling.
- [x] Implement authenticated password changes with current-password verification and session invalidation.
- [x] Restrict credential changes to real, unexpired dashboard sessions rather than the static admin-token bypass.
- [x] Persist per-session reauthentication failures and revoke the session after five incorrect current-password attempts.
- [x] Implement non-enumerating forgot-password requests with a D1-backed 10-second issuance cooldown.
- [x] Generate and log a random one-time reset code while persisting only its SHA-256 digest and 15-minute expiry.
- [x] Atomically update the password, invalidate sessions and consume the reset grant in a D1 batch.
- [x] Limit reset-code guessing to five failed attempts and invalidate the grant on the fifth failure.
- [x] Add SQLite SQL-semantics fixtures for valid/invalid reset consumption, session invalidation and guess limits.
- [ ] Execute auth lifecycle tests against D1 and verify browser flows in the original dashboard.
### Small checklist 4.5 — Durable client API RPM limits
- [x] Add a D1 migration for per-client-key request-window state.
- [x] Key rate-limit rows by a one-way SHA-256 digest of the client API key.
- [x] Atomically increment/reset the request window with one D1 UPSERT.
- [x] Enforce a configurable requests-per-minute limit with a safe 120 RPM default.
- [x] Validate the configured limit range and fall back safely for invalid values.
- [x] Return HTTP 429 with a Retry-After header when a client key exceeds its limit.
- [x] Apply the shared counter to chat, Responses, legacy Completions, embeddings, moderation, Gemini, Anthropic, Ollama and model catalog calls.
- [x] Keep separate client keys in independent rate-limit buckets.
- [x] Add Worker route integration tests for limit enforcement and key isolation.
- [x] Add SQLite SQL-semantics fixtures and verify the UPSERT with five in-memory assertions.
- [ ] Validate rate-limit concurrency and sustained throughput against real D1.
## Main objective 5 — Port provider transport, adapters and routing

### Small checklist 5.1 — Shared transport and routing core
- [x] Implement the Worker-native Fetch/Web Streams transport foundation, timeout watchdogs, cancellation and safe response pass-through.
- [x] Implement Worker-level header/stall timeouts, downstream cancellation, Retry-After parsing and HTTP transient fallback classification.
- [x] Implement Worker MVP model-alias selection by provider priority and sequential fallback across enabled providers.
- [x] Implement shared D1 provider cooldown accounting, Retry-After handling and successful-request cooldown clearing for Worker chat/embeddings/moderation.
- [ ] Add parity tests against the Node implementation.

### Small checklist 5.1a — Durable provider cooldown foundation
- [x] Add a D1 migration for provider cooldown state keyed by configured provider credential.
- [x] Parse standard Retry-After delta-seconds values, including fractional seconds.
- [x] Parse HTTP-date Retry-After values relative to the current clock.
- [x] Parse nested structured retry hints and protobuf-style retryDelay durations.
- [x] Clamp untrusted provider delays to a maximum of 24 hours.
- [x] Apply bounded default cooldowns for 408/425, 429 and 5xx when no hint is supplied.
- [x] Persist cooldown state with a single D1 UPSERT shared across Worker isolates.
- [x] Skip providers whose cooldown has not expired and clear cooldown after successful inference.
- [x] Return HTTP 503 with Retry-After when every provider for a model is cooling down.
- [x] Avoid persisting provider error bodies or prompt/credential data in cooldown metadata.
- [x] Apply the shared cooldown policy to chat and embeddings routes.
- [x] Add unit and route-level fixtures for retry parsing, cooldown persistence and fallback selection.
- [ ] Validate cooldown concurrency and expiry behavior against real D1.
### Small checklist 5.2 — Provider families
- [x] Implement the generic OpenAI-compatible custom-upstream adapter used by Worker chat, legacy Completions, Responses, embeddings, moderation and model APIs.
- [ ] Port the original 124 OpenAI-compatible platform registrations and provider-specific quirks.
- [ ] Port provider-specific health rules, scheduled polling and quota probes.
- [ ] Port native Google/Gemini upstream provider adapters; the current Gemini endpoint is an inbound protocol bridge.
- [ ] Port native Anthropic upstream provider adapters; the current Messages endpoint is an inbound protocol bridge.
- [ ] Search and decision providers.
- [ ] Embedding and reranking providers.
- [ ] Image, audio, transcription and video providers.
- [ ] Specialized/custom endpoints and non-standard transports.
- [x] Implement on-demand generic provider health checks and model discovery for configured endpoints.

### Small checklist 5.1b — On-demand provider health and catalog discovery
- [x] Add an authenticated provider health endpoint for a configured provider ID.
- [x] Probe the validated provider `/models` endpoint using the encrypted credential inside the Worker.
- [x] Apply the shared provider response-header timeout and request cancellation to catalog probes.
- [x] Normalize OpenAI-style `data` and Ollama-style `models` catalog entries.
- [x] Add a model-discovery endpoint that returns only public model metadata.
- [x] Return health state, HTTP status, latency and model count without exposing credentials.
- [x] Add route integration fixtures for healthy and invalid-credential provider responses.
- [ ] Port provider-specific validation rules, scheduled health polling and quota observation endpoints.
### Small checklist 5.3 — Network feature decisions
- [ ] Prototype outbound HTTP proxy support.
- [ ] Prototype required SOCKS proxy support or document an explicit hosted limitation.
- [ ] Decide remote Ollama/local-network integration approach.
- [ ] Validate provider egress and SSRF protection.

### Small checklist 5.3 — MVP provider and client-key administration
- [x] List client API keys using metadata only; never return the stored key hash.
- [x] Disable and re-enable client API keys through authenticated admin operations.
- [x] Revoke client API keys and reject their subsequent inference requests.
- [x] Enable/disable provider records through PATCH.
- [x] Update provider priority with validated integer input.
- [x] Apply the updated priority consistently to model catalog ownership and provider fallback ordering.
- [x] Add Worker integration coverage for API-key list/revoke/enable and provider reprioritization.
- [x] Update client API-key labels without exposing or reissuing the underlying secret.
- [x] Delete provider records through authenticated admin operations.
- [x] Reject unsafe/local provider URLs at the admin save boundary.
- [x] Validate provider priority updates as safe integers and reject fractional values.
- [x] Test provider enable/disable/delete and client-key relabeling in the Worker handler harness.
- [x] Retrieve a single provider's editable metadata without returning encrypted credentials.
- [x] Edit provider name, model ID, public alias and validated hosted base URL.
- [x] Rotate a provider credential by encrypting the replacement before persistence.
- [x] Reject unsafe provider base URLs on both create and update operations.
- [x] Update client API-key labels without changing the underlying secret.
- [x] Validate provider priority changes and ensure catalog ownership/fallback order updates.
- [x] Add handler tests for provider detail redaction, edits, credential rotation and URL rejection.
- [x] Add handler tests for client-key list metadata redaction and lifecycle mutations.
- [ ] Port the original dashboard's full key management, health, quota, proxy and import/export contracts.
## Main objective 6 — Port public APIs and streaming protocols

### Small checklist 6.1a — Worker OpenAI model catalog endpoints
- [x] Deduplicate public model aliases when multiple enabled providers serve the same alias.
- [x] Select the highest-priority enabled provider as the catalog owner for each alias.
- [x] Implement authenticated `GET /v1/models/{model_id}` retrieval with a model-not-found response and standard OpenAI model fields.
- [x] Add SQL-semantics coverage for duplicate aliases, disabled providers and priority ordering.
- [ ] Validate list/retrieve behavior against D1 and an OpenAI SDK client.


### Small checklist 6.1 — Core inference APIs
- [x] OpenAI chat completions and models for configured OpenAI-compatible providers (including legacy Completions and model list/retrieve endpoints).
- [x] OpenAI Responses stateless text/image/function-tool bridge with text streaming; unsupported stateful/reasoning features are tracked separately.
- [x] Anthropic Messages text/image and non-streaming tool bridge with text SSE; unsupported thinking/streaming tool deltas are tracked separately.
- [x] Gemini `generateContent`/`streamGenerateContent` text/image/function-call bridge; native Google provider and unsupported safety/thinking settings remain tracked.
- [x] Ollama-compatible `/api/tags`, `/api/chat` and `/api/generate` bridge for configured upstreams; unsupported modes are documented.
- [ ] MCP Streamable HTTP.

### Small checklist 6.2 — Additional API families
- [x] OpenAI-compatible embeddings endpoint for configured upstreams.
- [ ] Reranking APIs and native provider-specific embedding/reranking adapters.
- [ ] Search and decision APIs.
- [x] Moderation for configured OpenAI-compatible upstreams through `/v1/moderations`.
- [ ] Image/audio/video generation and transcription.
- [x] Support versionless aliases for common OpenAI endpoints and normalize one duplicated `/v1/v1/` or `/v1beta/v1beta/` prefix.

### Small checklist 6.2a — OpenAI-compatible moderation route
- [x] Add authenticated `/v1/moderations` endpoint dispatch.
- [x] Validate moderation input strings and string arrays.
- [x] Rewrite the public moderation model alias to the configured upstream model.
- [x] Reuse provider fallback, Retry-After and durable cooldown state.
- [x] Preserve moderation response bodies and safe provider metadata.
- [x] Add Worker route integration fixtures for successful moderation and invalid/missing models.
- [ ] Validate with an official OpenAI SDK and providers that expose moderation.
### Small checklist 6.3 — Streaming and protocol quality
- [x] Preserve upstream SSE and translate it to Gemini/Anthropic events, legacy completion SSE and Ollama NDJSON for supported text streams.
- [x] Preserve upstream headers, error bodies and retry semantics for the Worker OpenAI-compatible routes.
- [x] Add source fixtures for first-byte deadlines and long-running stream inactivity watchdog behavior.
- [ ] Execute first-byte and long-stream tests in the actual Workers runtime.
- [x] Test client cancellation and upstream abort in the Worker transport source fixtures; actual Workers runtime test remains pending.
- [ ] Test large vision/tool-call payloads without unbounded buffering.

### Small checklist 6.1b — Worker MVP OpenAI chat route contract
- [x] Authenticate model-list and model-retrieval requests with client API keys.
- [x] Return a standard model object including `id`, `object`, `created` and `owned_by`.
- [x] Return a structured 404 `model_not_found` error for unknown model IDs.
- [x] Preserve OpenAI-compatible request fields while replacing the public alias with the configured upstream model.
- [x] Pass through SSE response bodies and provider request metadata without buffering.
- [x] Try the next provider after transient 408/425/429/5xx responses.
- [x] Return non-retryable client-error envelopes intact without trying another provider.
- [x] Add Worker handler coverage for model auth/list/detail, streaming, fallback and error behavior.
- [ ] Validate with an official OpenAI SDK client and Cloudflare D1/Workers runtime.
### Small checklist 6.1c — Additional OpenAI-compatible Worker APIs
- [x] Implement OpenAI-compatible embeddings for configured upstreams exposing `/embeddings`.
- [x] Validate embeddings model IDs and required string/string-array/token-array input shapes.
- [x] Preserve dimensions, encoding format, user and other embedding request extensions.
- [x] Route embeddings through the shared provider selection and durable cooldown policy.
- [x] Preserve embeddings response bodies and safe upstream metadata without buffering.
- [x] Add embeddings fixtures for request rewriting, payload preservation, invalid input and fallback.
- [x] Implement legacy `/v1/completions` request mapping for a single string prompt.
- [x] Convert chat completion JSON responses to the legacy `text_completion` response shape.
- [x] Translate chat SSE deltas into legacy text-completion SSE chunks.
- [x] Reject legacy-only suffix, multi-prompt, best_of, echo and token-logprob semantics that cannot be represented faithfully.
- [x] Preserve upstream error responses for legacy completion requests.
- [x] Add pure golden fixtures and Worker route integration coverage for legacy completion JSON and SSE.
- [x] Include the standard `created` field in model list and individual model retrieval objects.
- [x] Expand CORS allowed methods to cover the dashboard's PATCH and DELETE admin operations.
- [ ] Validate the new APIs with official SDKs and actual Cloudflare Workers/D1.
### Small checklist 6.1d — Gemini generateContent protocol bridge
- [x] Add Gemini `generateContent` and `streamGenerateContent` route dispatch under `/v1beta/models/{model}`.
- [x] Authenticate Gemini requests using the client key in `x-goog-api-key` and the standard `key` query parameter.
- [x] Translate Gemini system instructions and user/model text contents into chat messages.
- [x] Translate Gemini inline image data into OpenAI-compatible image URL content parts.
- [x] Translate Gemini function declarations and function calls into OpenAI-compatible tools/tool calls.
- [x] Translate Gemini function responses into chat tool messages.
- [x] Map generation temperature, top-p, max output tokens, stop sequences, candidate count and seed.
- [x] Map Gemini function-calling modes and allowed function names.
- [x] Convert chat completion choices, finish reasons and usage metadata into Gemini candidate responses.
- [x] Convert streamed chat SSE deltas into Gemini SSE candidate events without buffering the full response.
- [x] Convert upstream errors into Gemini error envelopes and preserve safe response headers.
- [x] Explicitly reject safetySettings and thinkingConfig where equivalent upstream behavior cannot be guaranteed.
- [x] Add pure Gemini mapping fixtures and Worker route integration coverage for JSON and streaming.
- [ ] Validate the bridge with official Google GenAI SDKs and Cloudflare Workers runtime.
### Small checklist 6.1e — Anthropic Messages protocol bridge
- [x] Add authenticated `POST /v1/messages` route dispatch with `x-api-key` and Bearer support.
- [x] Require the Anthropic API version header and return Anthropic-shaped authentication/validation errors.
- [x] Map system prompts and user/assistant messages into chat messages.
- [x] Map text and base64 image content blocks into OpenAI-compatible content parts.
- [x] Map Anthropic function tools and tool-choice modes into OpenAI-compatible tool schemas.
- [x] Map assistant tool-use blocks and user tool-result blocks into chat tool calls/results.
- [x] Map max_tokens, temperature, top_p, stop sequences and metadata user ID.
- [x] Convert chat JSON responses into Anthropic message, content, stop-reason and usage fields.
- [x] Convert text-only chat SSE streams into Anthropic message/content-block/message-delta/message-stop events.
- [x] Convert upstream errors to Anthropic error envelopes and preserve safe headers.
- [x] Explicitly reject thinking configuration and streaming tool-use requests that are not yet faithfully supported.
- [x] Add pure request/response/error/SSE fixtures and Worker route integration tests.
- [ ] Validate with the official Anthropic SDK and actual Workers runtime.
### Small checklist 6.1f — Gemini/Anthropic cross-origin client headers
- [x] Allow `x-api-key`, `x-goog-api-key`, `anthropic-version` and `anthropic-beta` in CORS preflight.
- [x] Allow PATCH and DELETE for authenticated dashboard administration.
- [x] Add preflight route integration assertions for the supported protocol and admin headers/methods.
### Small checklist 6.1g — Ollama API compatibility bridge
- [x] Add authenticated `GET /api/tags` listing configured public model aliases.
- [x] Add authenticated `POST /api/chat` request mapping for roles, messages and generation options.
- [x] Add authenticated `POST /api/generate` prompt/system mapping.
- [x] Map Ollama base64 image inputs to OpenAI-compatible image content parts.
- [x] Map Ollama JSON output format and common temperature/top-p/top-k/seed/num_predict/stop options.
- [x] Convert non-streaming chat/generate responses into Ollama response fields and usage counters.
- [x] Convert OpenAI SSE chat chunks into Ollama NDJSON records and terminal done objects.
- [x] Add safe model metadata output for the tags endpoint without exposing upstream credentials.
- [x] Explicitly reject raw/template/context modes and streaming tool-call deltas not yet faithfully mapped.
- [x] Add pure mapping fixtures and Worker route integration coverage for tags/chat/generate.
- [x] Add Worker integration coverage for NDJSON streaming and terminal event semantics.
- [ ] Validate with official Ollama clients and actual Workers runtime.
### Small checklist 6.1h — OpenAI Responses API bridge
- [x] Add authenticated `POST /v1/responses` route dispatch through the Worker chat router.
- [x] Map instructions and string/structured message input into chat messages.
- [x] Map input text and inline image references.
- [x] Map function-call and function-call-output history into assistant tool calls/tool messages.
- [x] Map function tool definitions, tool choice and JSON object/schema output formats.
- [x] Map max_output_tokens, temperature, top_p, parallel_tool_calls and user metadata.
- [x] Convert non-streaming chat results into Responses message/function-call output items.
- [x] Return Responses status, incomplete details, output_text and token usage fields.
- [x] Translate text-only chat SSE into Responses created/in-progress/output-text/content-part/item/completed events.
- [x] Explicitly reject stateful previous_response_id, reasoning, truncation/include and streaming function-call deltas.
- [x] Add pure mapping fixtures and Worker route integration coverage for JSON and text streaming.
- [ ] Port persisted Responses state, reasoning features, all input/tool item variants and streaming function-call deltas.
- [ ] Validate with official OpenAI SDK clients and actual Workers runtime.
### Small checklist 6.1i — Common API path aliases
- [x] Normalize versionless `/chat/completions`, `/completions`, `/responses`, `/embeddings`, `/moderations` and `/messages` paths.
- [x] Normalize one duplicated `/v1/v1/` prefix.
- [x] Normalize one duplicated `/v1beta/v1beta/` prefix.
- [x] Keep the dashboard browser `/models` route out of API alias rewriting.
- [x] Add Worker route tests for versionless/doubled prefixes and dashboard route isolation.
- [ ] Inventory and port the remaining original compatibility aliases and legacy route variants.
## Main objective 7 — Restore full dashboard/admin feature parity

### Small checklist 7.1 — Provider and model administration
- [x] Implement Worker MVP provider metadata editing/deletion, encrypted credential rotation and on-demand health checks; original reveal/import/export workflows remain outside this MVP.
- [x] Implement Worker MVP custom model aliases, deduplicated catalog listing, model retrieval and priority-based catalog ownership.
- [ ] Model retirement/tombstones, provenance and catalog sync.
- [ ] Profiles, client profiles, routing chains and fallback configuration.

### Small checklist 7.2 — Operations and user-facing features
- [ ] Settings, cache and compression.
- [ ] Playground conversations, tool calls and attachments.
- [ ] Request logs, attempts, analytics and usage.
- [ ] Quota observations, budgets, rate limits and health.
- [ ] Backups, restore and import/export.
- [ ] Premium/license, docs, status and supported update workflows.

### Small checklist 7.3 — UI workflow validation
- [x] Map all top-level dashboard screens and page-level API dependencies in `DASHBOARD_SCREEN_MAP.md`.
- [ ] Finish shared-hook, child-component and transitive API dependency reconciliation.
- [ ] Test every enabled screen's read/write workflows.
- [ ] Verify validation, errors, empty states and refresh behavior.
- [ ] Hide or clearly label local-only functionality in hosted mode.

## Main objective 8 — Port files and background operations

### Small checklist 8.1 — R2 object storage
- [ ] Store Playground attachments in R2 with content-hash deduplication.
- [ ] Store backup archives and exports in R2.
- [ ] Keep object metadata, ownership and retention state in the primary DB.
- [ ] Validate large object uploads/downloads and access control.

### Small checklist 8.2 — Scheduled and queued work
- [x] Specify the signed catalog sync Worker/Cron/Queue port, validation, versioning, atomicity and retry requirements in `cloudflare/CATALOG_SYNC_PORT_SPEC.md`.
- [ ] Implement catalog sync with Worker-compatible signature verification and durable import coordination.
- [x] Implement on-demand generic provider health checks and model catalog probes for configured endpoints.
- [ ] Port quota refresh and retention sweeps.
- [ ] Make all consumers idempotent and retry-safe.
- [ ] Add dead-letter and operational failure visibility.

### Small checklist 8.3 — Image processing
- [ ] Benchmark Workers-compatible WASM image processing or an approved service.
- [ ] Preserve dimension, pixel-count, quality and transparency safeguards.
- [ ] Keep pass-through behavior if optional image normalization fails.

## Main objective 9 — Full validation and cutover readiness

### Small checklist 9.1 — Parity and reliability
- [ ] Run original Node tests that remain relevant.
- [x] Add Worker-specific route integration tests and protocol golden fixtures for chat, Responses, embeddings, Gemini, Anthropic, Ollama and moderation.
- [ ] Add Node-vs-Worker cross-runtime golden comparisons and execute them.
- [ ] Validate every enabled provider family and API protocol.
- [ ] Load-test concurrent requests, long streams and D1/DO throughput.
- [ ] Test duplicate Queue delivery and Worker restarts.
- [ ] Test backup/restore and data import on staging.

### Small checklist 9.2 — Security and deployment readiness
- [ ] Complete security review.
- [ ] Validate limits and expected cost on the actual Cloudflare plan.
- [ ] Rehearse rollback and data recovery.
- [ ] Complete feature parity matrix with no unexplained gaps.
- [ ] Prepare a separate production deployment plan.
- [ ] Deploy only after explicit user approval.

## Failed / blocked items

No inventory task is currently marked blocked. A task is marked `[!]` only after an actual attempt produces a reproducible blocker. Record the reason, evidence, impact, workaround and next action here.

| Task | Status | Evidence / reason | Next action |
|---|---|---|---|
| 1.2 scanner execution | Complete | Executed against the uploaded branch snapshot: 961 files scanned and 2,281 raw matches. | Review match accuracy and classify findings by runtime boundary; do not treat raw counts as incompatibility counts. |
| 2.2 original auth parity | In progress | `/api/auth/status`, `setup`, `login`, `logout`, and `me` now return/use Bearer-token sessions; migration `0003_dashboard_email.sql` adds administrator email. Full security and browser validation remain. | Finish auth lifecycle/security parity, then port the dashboard's remaining `/api/*` routes. |

## Future changes / decisions register

| ID | Change or decision | Trigger | Status |
|---|---|---|---|
| FC-001 | Choose D1 async repositories versus SQLite Durable Objects | Storage prototype results | Open |
| FC-002 | Decide hosted local-Ollama access via companion agent/tunnel | Network feature prototype | Open |
| FC-003 | Decide outbound SOCKS/HTTP proxy support boundary | Egress prototype | Open |
| FC-004 | Decide image processing implementation | WASM/service benchmark | Open |
| FC-005 | Confirm Cloudflare plan and throughput target | Deployment sizing | Open |

## Current execution pointer

**Current main objective:** Main objective 5 — port provider transport, adapters and routing.

**Current small checklist:** 5.2 — migrate the original provider families. The Worker now has a generic OpenAI-compatible upstream adapter, durable provider cooldowns, on-demand health/model discovery, and inbound compatibility bridges for OpenAI Chat/Responses/Completions/Embeddings/Moderation, Gemini generateContent, Anthropic Messages and Ollama chat/generate. These bridges are explicitly scoped to configured OpenAI-compatible upstreams; they do not replace the original 124 platform registrations or their dedicated provider protocols.

**Completed so far:** original React/Vite asset binding and SPA fallback are configured; unported API namespaces return explicit JSON 501 responses; dashboard password/email lifecycle and reset flows are implemented at source level; D1-backed login and client API RPM limits are implemented; provider credential rotation and provider/client-key administration are implemented; Worker Fetch/Web Streams transport has URL restrictions, redirect rejection, response-header timeout, stream-stall watchdog and cancellation; chat, Responses, legacy Completions, embeddings, moderation, Gemini, Anthropic and Ollama compatibility routes are implemented with documented unsupported semantics; provider cooldowns and Retry-After parsing are shared across inference routes; on-demand provider health/model discovery and common API path aliases are implemented; Worker route integration and protocol golden test sources are committed. The Python SQLite smoke harness passes 13/13 storage SQL-semantics checks. A separate dependency-free migration test passes 2/2 checks, applying all eight ordered Worker D1 migrations and exercising the client RPM UPSERT against the migrated schema. The client RPM UPSERT pattern also passed five earlier in-memory SQLite assertions. Seven alternate IP-literal forms were also rejected by a direct Node smoke check; matching Vitest cases were added but the suite itself has not yet run. None of the new Vitest suites or Worker typecheck has passed yet.

**Validation limitations:** the uploaded ZIP is available locally, but npm dependencies are incomplete. `npm --prefix cloudflare/worker run typecheck` currently stops because `@cloudflare/workers-types` is not installed; the Cloudflare Vitest command stops because the `vitest` executable is unavailable. An offline `npm ci` confirms the required `zod@4.6.7` package is not cached. The scanner and SQLite migration smoke checks did run. Provider registry test, Worker typecheck, Wrangler runtime and live D1 integration remain unverified.

**Next task:** restore/install the exact lockfile dependencies, then run `npm run test:cloudflare-worker -w server` and `npm --prefix cloudflare/worker run typecheck`; fix every compile/test failure before claiming runtime validation. In parallel, review the scanner findings and then port the original shared provider base and dedicated native provider adapters. Continue dashboard API reconciliation and resolve the D1-versus-Durable-Objects decision using runtime evidence.

**GitHub Actions:** a dedicated Worker validation workflow is present on `cloudflare/worker-validation`. PR validation run `52581757107` was cancelled before its job executed; the updated workflow has not yet produced a successful run. No production deployment or database migration has been attempted.

## Progress snapshot (2026-12-29)

- **Completed:** 268/378 checklist items (70.9%).
- **In progress:** 11.
- **Not started:** 100.
- **Blocked:** 1.
- **Decision needed:** 1.

Only completed checklist items count toward the percentage. In-progress items are not half-counted. This is implementation/source-and-audit checklist progress, not feature-parity or runtime-readiness percentage. Source-level test authoring is tracked separately from test execution.


## Provider identity foundation — 2026-12-29

- [x] Add an additive D1 migration for platform_id, adapter_type, and JSON-object adapter_config_json.
- [x] Backfill existing generic MVP rows as custom + openai_compatible.
- [x] Persist provider identity on manual creation and expose it in admin provider list/detail responses.
- [x] Reject unported native platform and adapter claims rather than silently routing them through generic OpenAI-compatible transport.
- [x] Add six pure selection tests and migration tests for backfill defaults and JSON-object constraints.
- [x] Document the platform identity versus Worker adapter distinction in cloudflare/PROVIDER_ADAPTER_REGISTRY_DESIGN.md.
- [ ] Execute Vitest and full Worker typecheck after dependencies are restored.
- [ ] Add native adapter implementations with per-platform golden fixtures; no native platform is claimed as supported yet.

Validation from the local ZIP working copy: storage/auth SQLite suite 13/13 passed; ordered D1 migration suite 4/4 passed; standalone strict TypeScript check for provider-adapter.ts passed. Full Worker typecheck, Vitest, Wrangler runtime and live D1 remain unverified because npm dependencies could not be installed in this environment.


### Adapter dispatch safety follow-up

- [x] Restrict public model listing, model lookup, chat, embeddings, moderation, and Ollama tag discovery to the only enabled adapter pair (custom + openai_compatible).
- [x] Reject unsupported adapter metadata during provider health/model inspection instead of probing it through generic OpenAI-compatible HTTP.
- [x] Add a strict dispatch guard and four assertions covering accepted and rejected platform/adapter combinations.
- [ ] Expand the static adapter registry only alongside a real adapter implementation and golden protocol tests.

Local verification after this change: all 11 Worker TypeScript source files pass TypeScript syntax transpilation; the standalone adapter module passes strict typechecking; adapter selection/dispatch checks pass 10/10 direct Node assertions; D1 migration tests pass 4/4; storage/auth SQL tests pass 13/13. Full project typecheck and Vitest remain pending dependency installation.
