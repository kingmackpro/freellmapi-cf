# Cloudflare Worker parity backlog

**Scope:** bring the hosted Cloudflare Worker implementation in `cloudflare/worker/` closer to the upstream FreeLLMAPI behavior without pretending Node-only desktop features are portable.
**Tracking rule:** mark an item complete only after implementation, tests, and a Worker deployment/runtime check. A dashboard option or source-level registry entry alone is not completion.

## P0 — correctness and core inference

- [ ] **Signed catalog synchronization** — port the upstream `/v1/latest` feed, Ed25519 verification over exact response bytes, version/tier handling, ETag/304 behavior, last-known-good cache, and 12-hour Cron scheduling. Preserve catalog ownership, user overrides, tombstones, optional modality snapshots, and fallback/profile membership.
- [ ] **Catalog application engine** — implement bounded/idempotent D1 application with import locking, resumability, row validation, provenance, and safe rollback/retry behavior.
- [ ] **Default provider/model seed** — replace the one-model Kilo seed with verified catalog-driven defaults. Do not hard-code guessed free models or treat every adapter as free.
- [ ] **Unified key lifecycle** — validate create/retrieve/regenerate, encryption, single-key uniqueness, authentication and migration 0010 against a real remote D1 database.
- [ ] **Routing and fallback parity** — implement ordered fallback chains, profiles, routing strategies/tiers, model enablement, cooldown-aware candidate selection, and request-attempt attribution.
- [ ] **Streaming parity** — golden-test SSE framing, first-byte timeout, inactivity timeout, truncation detection, tool calls, reasoning extraction, cancellation and client disconnect behavior.

## P1 — provider and model families

- [x] **OpenAI-compatible platform registry baseline** — add the upstream OpenAI-compatible platform set to the Worker adapter map, dashboard selector and dispatch allowlist. This is only a generic transport baseline; provider-specific headers, validation, timeouts and capabilities still need parity.
- [ ] **Provider-specific OpenAI-compatible behavior** — preserve per-provider headers, validation endpoints, timeouts, forced single-tool-call mode, auth quirks and model-discovery rules (including Routeway, NavyAI, xKiro, Radeon, NVIDIA, OpenRouter and others).
- [ ] **Keyless provider behavior** — port the complete upstream keyless registry, default enablement, anonymous auth omission, provider-specific model availability and safe disable/reenable lifecycle. Kilo and OVH currently have only partial Worker support.
- [ ] **Dedicated chat adapters** — port and test Google/Gemini, Cohere, Cloudflare Workers AI, Sail/Responses, Zhipu, AI Horde and remaining dedicated chat adapters.
- [ ] **Search providers** — port the search contract and adapters (Tavily, Exa, Firecrawl, Linkup, Parallel, Keenable, Outcrawl, TinyFish, SerpAPI, etc.); do not route these through chat completions.
- [ ] **Decision providers** — port the decision-only adapter family and decision request analytics separately from chat.
- [ ] **Embedding and reranking** — add embedding catalog, request dispatch, per-key limits, usage and reranking behavior.
- [ ] **Media models** — add image generation, audio/TTS, transcription and video model catalogs and their distinct provider request/response protocols.
- [ ] **Specialist providers** — port specialist-task adapter contracts and their catalog/usage handling.
- [ ] **Provider health and discovery** — add key validation, provider model discovery, health probes, probe provenance and key status management.

## P1 — dashboard/API parity

- [ ] **Provider key CRUD** — add the original `/api/keys` family: add/import/preview/export/reveal, per-key model scope, custom endpoint discovery/probe, platform actions and deletion. Preserve reauthentication for sensitive exports and never expose secrets in normal list responses.
- [ ] **Provider-key file import/export** — restore the original multi-file importer (`.env`, JSON, JSONC, CSV, Markdown and text), server-side parsing, preview with detected provider/key names, duplicate detection, per-key selection/editing, secure encrypted persistence, partial-failure reporting, and exports as JSON/`.env`/CSV. Do not confuse this with `/admin/import-config`, which only imports custom provider model definitions.
- [ ] **Provider catalog and health UI APIs** — implement `/api/keys/providers`, `/api/health`, check-one/check-all, cooldown check-in and status filters.
- [ ] **Settings APIs** — compression settings/stats/preview, Gemini and Anthropic model maps, agent compatibility, MCP enablement, URL tokens, update-check preferences and proxy settings.
- [ ] **Auth lifecycle** — complete forgot/reset password, change password/email, OIDC identity and reauthentication flows, rate limits and session invalidation.
- [ ] **Models pages** — complete chat/fusion, embeddings, image, video, audio, transcription detail and model mutation APIs.
- [ ] **Playground** — conversation CRUD, attachment upload/download, tool-call state, cancellation and streaming persistence.
- [ ] **Client profiles** — create/read/update/delete/rotate delegated credentials with encrypted key material and scoped access.
- [ ] **Analytics and logs** — request detail, aggregates, latency percentiles, search/decision analytics, wrapped status and persistent warning/error logs.
- [ ] **Premium/license state** — encrypted license storage, cached/offline status and entitlement-aware catalog selection.
- [ ] **Backups and restore** — R2-backed archive creation, pagination, integrity checks, restore workflow, retention and scheduled backups.
- [ ] **Hosted update UX** — expose release metadata where useful; hide or clearly mark local self-update actions as unsupported on Workers.

## P1 — limits, quota, reliability and security

- [ ] **Rate-limit parity** — per-model/key RPM/RPD/TPM/TPD plus shared provider-account caps, UTC-day semantics and concurrent request accounting.
- [ ] **Durable concurrency leases** — globally correct lease/slot acquisition and idempotent release if global per-key concurrency limits are retained.
- [ ] **Cooldown parity** — atomic claims, heuristic and provider Retry-After ladders, provenance, probe/manual clearing and expiry cleanup.
- [ ] **Quota observations** — atomic current-state upsert plus append-only history, source/confidence precedence, latest-observation indexes and retention.
- [ ] **Idempotency replay** — preserve completed-response replay semantics and request fingerprint conflicts; do not claim in-flight deduplication unless separately designed.
- [ ] **Custom endpoint egress security** — close DNS-rebinding/redirect gaps with connection-time policy or managed relay; test private IP/metadata denial and redirect handling.
- [ ] **Proxy support decision** — either build a narrowly scoped authenticated managed relay or explicitly disable unsupported HTTP/SOCKS/local proxy modes in hosted UI.
- [ ] **Secret and log audit** — verify provider keys, proxy credentials, setup codes, license keys and encrypted material never appear in logs/errors.
- [ ] **D1 concurrency and migration validation** — test atomicity, migration ordering, indexes, foreign keys, retry safety and schema parity against a sanitized upstream fixture.

## P2 — quality and operations

- [ ] **Provider golden fixtures** — request, response, streaming, errors, cancellation, validation and capability tests for each adapter family.
- [ ] **End-to-end browser tests** — auth, provider setup, unified key, model selection, inference, streaming, analytics and admin flows.
- [ ] **Observability** — structured request IDs, attempt traces, safe error attribution, build/deploy health and catalog sync status.
- [ ] **Retention and cost controls** — bounded analytics/log/attachment storage, D1 query budgets, R2 lifecycle and Cron retry policy.
- [ ] **Documentation** — hosted limitations, setup/secrets, provider support matrix, API compatibility and operational recovery procedures.

## Current implementation notes

- The Worker currently has a basic OpenAI-compatible chat path, a limited provider management surface, D1 migrations 0001–0010, admin setup/auth and a first unified-key implementation.
- The generic OpenAI-compatible provider registry now includes the upstream registered platform set at a source-level baseline. Provider-specific transport details and dedicated adapter families are not complete.
- Kilo keyless activation is partially seeded. OVH is accepted as keyless in provider creation but does not yet have a verified default catalog/model seed.
- The signed catalog sync specification is documented in `CATALOG_SYNC_PORT_SPEC.md`; the Worker implementation and signature tests are still missing.
- The 67 registered upstream SQLite migration modules are inventoried in `MIGRATION_INVENTORY.md`. The current D1 schema is not equivalent to that full schema.
- The source-level API/dashboard inventory is in `DASHBOARD_SHARED_API_MAP.md` and `DASHBOARD_SCREEN_MAP.md`. The route list there is a first-pass inventory, not proof of complete UI parity.

## Execution order

1. Finish provider registry correctness and run all typecheck/dispatch tests.
2. Implement signed catalog verification and a no-write validation path.
3. Implement safe catalog persistence/application and Cron scheduling.
4. Complete provider/keyless defaults from verified catalog data.
5. Expand provider families and inference APIs.
6. Fill dashboard/API gaps, then reliability/security and end-to-end validation.
