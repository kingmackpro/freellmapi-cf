# Core service persistence and concurrency audit

**Sources:** `router.ts`, `provider-quota.ts`, `ratelimit.ts`, `custom-endpoint.ts`, `model-state.ts`, `idempotency.ts`, `cache.ts`, `lib/request-log.ts`, and `db/index.ts`.  
**Audit date:** 2026-12-29  
**Status:** first-pass core service map. Exact per-function query semantics and runtime tests remain open.

## High-fan-in services

| Service | State it owns or reads | Runtime/persistence coupling | Cloudflare design requirement |
|---|---|---|---|
| router | Settings-driven routing strategy/weights, model weights, profiles, model groups, provider keys, key status, model scopes, quota headroom, cooldowns, custom endpoint identity, penalties and candidate selection | Many synchronous DB reads/writes; provider registry and credential decryption; process-local caches | Convert orchestration to async without holding storage transactions during provider calls. Preserve deterministic candidate ordering and existing profile/fallback priorities. Cache only derived data with explicit invalidation/versioning. |
| provider-quota | Current quota state and historical observations; per-request quota observation context | Synchronous DB transactions and AsyncLocalStorage; process-local quota-headroom cache | Persist observations with atomic update semantics; pass request context explicitly or use verified request-scoped context; ensure stale cache cannot over-admit keys. |
| ratelimit | Request/token windows, provider caps, learned limits, cooldown rows, cooldown ceiling settings and concurrency leases | Synchronous SQLite reads/writes plus process-local in-flight lease tracking and locality cache | Durable atomic cooldown claims and usage accounting. Concurrency lease must be globally coordinated if routing spans isolates; no per-isolate Map as authority. |
| custom-endpoint | Custom API-key endpoint ownership, base URL sibling lookup, key/model association and encrypted proxy metadata | DB query helpers and crypto imports | Stable key identity and endpoint-scoped uniqueness; validate destination at dispatch time. Keep encrypted proxy URL fields protected. |
| model-state | Catalog overrides, field-level user overrides, model tombstones, model retirement/reinstatement and deletion cleanup | Multiple related table writes through caller-supplied synchronous Db | Use domain transactions for tombstone/override/fallback/profile cleanup; preserve user override fields when refreshing catalog rows. |
| idempotency | Hashed idempotency keys, request fingerprint, claim state, stored replay response and expiry | Synchronous DB lookup/delete/insert operations; Node crypto | Atomic claim/complete/clear semantics across concurrent Worker isolates; preserve conflict behavior for same key with different fingerprint; TTL cleanup must be retry-safe. |
| cache | Cache policy settings, in-memory cache, optional persisted response bodies, expiry and stats | Process-local memory cache plus synchronous DB persistence/load/cleanup; Node crypto | Separate isolate cache from durable source of truth. Use bounded entries and explicit consistency rules. Response bodies may contain sensitive user prompts/output; enforce tenant/auth scope and retention. |
| request-log | Request row insert/update, client context, attempt trace persistence, hourly aggregation and retention | Synchronous DB transactions, process-scoped request context, attempt trace context | Persist request and attempts with well-defined atomicity and redaction. Do not keep a D1 transaction open while provider inference streams. Use durable request IDs and idempotent post-response writes. |
| db/index | Lazy DB initialization, readiness state, unified key, settings, Node SQLite factory, migration runner and encryption-key initialization | Filesystem, node:crypto, createRequire, synchronous SQLite, file permissions | Must not be imported by Worker runtime. Replace with async repository interfaces and Worker secret/key lifecycle. |

## State classification

### Durable source-of-truth state

- API keys, encrypted provider credentials, encrypted per-key proxy fields, custom endpoint base URLs and model scopes.
- Model catalog, model overrides, tombstones, fallback priorities and profile membership.
- Provider quota state/observations and cooldown rows.
- Request history, attempts, hourly aggregates and idempotency claims/replay results.
- Settings, unified key, response-cache entries, conversations and persistent server logs.

### Derived or ephemeral state

- Current in-flight key leases.
- Cached quota headroom and provider capability snapshots.
- Cached routing candidates/weights and model-group expansion.
- In-memory response-cache entries when persistence is disabled.
- Per-request quota observation context and attempt trace context.
- Per-isolate HTTP transport/dispatcher caches.

The port must explicitly decide which ephemeral state can be reconstructed and which must be coordinated globally. An isolate-local cache is acceptable only when stale reads cannot violate quotas, key concurrency limits, cooldowns or authorization.

## Transaction and consistency hazards

1. **Request logging:** request and attempt writes are related. Preserve trace IDs and request IDs, but perform persistence after/around streaming without holding a DB transaction during upstream generation.
2. **Idempotency:** claim, fingerprint comparison and response replay must be atomic under concurrent requests. A check-then-insert split across independent D1 calls can admit duplicate work.
3. **Cooldowns:** only one concurrent contender should claim a key/model cooldown slot; a read-then-write race can route too many requests to a rate-limited key.
4. **Concurrency leases:** the current process-local lease model cannot enforce a global cap across multiple Worker isolates. Use durable coordination or a clearly documented approximate policy with tests.
5. **Quota headroom:** the process cache is derived from durable observations; cache invalidation must follow writes and account for isolate restarts.
6. **Model retirement:** deleting a catalog model may also remove fallback/profile references and tombstones. Preserve intended FK and cleanup semantics.
7. **Cache storage:** the persistent response-cache table stores response payloads. Treat cached content as sensitive; enforce ownership, TTL and no accidental cross-tenant replay.
8. **Provider credentials:** decryption and per-key proxy selection happen during routing. Keep plaintext credentials out of logs, D1 query traces and durable diagnostic payloads.
9. **Settings:** many routing and protocol controls are stored as key/value rows. Batch logically related changes where the original operation updates multiple settings, and use explicit versioning to avoid stale overwrites.

## Proposed repository operations to validate

| Domain operation | Required atomic scope |
|---|---|
| Claim idempotency key | Insert claim only if absent/expired; compare request fingerprint; return replay/conflict/in-progress |
| Complete idempotency key | Store response metadata/body and mark claim complete together |
| Claim cooldown | Conditional upsert using expiry predicate; return winner/loser deterministically |
| Record provider quota observation | Append observation and update latest state consistently |
| Record request completion | Update request row and attempt rows; aggregate counters with idempotent request identity |
| Retire catalog model | Tombstone + fallback/profile disable or cleanup + catalog state update |
| Reinstate model | Clear appropriate tombstone and restore only intended catalog-managed state |
| Apply user override | Persist override patch separately from catalog source row |
| Update custom endpoint identity | Preserve key ownership and avoid model collision across endpoint keys |
| Change active profile | Update setting and profile state with explicit concurrency semantics |

These are domain-level operations. Do not implement them as a series of unrelated repository calls if the original operation relies on one SQLite transaction.

## Implementation sequence

1. Define async interfaces for settings, provider keys, model catalog, routing state and request history.
2. Port pure scoring/model selection functions separately from persistence reads.
3. Implement atomic D1 operations for cooldown and idempotency, or equivalent Durable Object transaction operations after storage choice.
4. Port request/attempt persistence with streaming-safe completion behavior.
5. Add concurrency tests that run multiple requests through separate isolates/instances.
6. Add data fixtures for custom endpoint identity, model overrides, tombstones, quota observations and profile order.
7. Benchmark both D1 and DO prototypes with realistic query shapes before selecting the primary store.

## Verification still open

- [ ] Trace router functions to each SQL statement and identify query fan-out/transaction boundaries.
- [ ] Trace provider-quota observation updates and cache invalidation.
- [ ] Trace ratelimit usage accounting, concurrency lease acquire/release and cooldown claim races.
- [ ] Verify idempotency concurrent claim and replay behavior with a real multi-isolate test.
- [ ] Verify request/attempt write ordering under stream completion, client disconnect and worker restart.
- [ ] Test cache isolation and sensitive-response retention.
- [ ] Validate all model-state cleanup operations against original tests and foreign-key behavior.
