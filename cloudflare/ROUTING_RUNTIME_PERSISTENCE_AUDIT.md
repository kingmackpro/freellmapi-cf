# Routing and runtime persistence audit

**Scope:** Detailed source pass over the routing coordinator, rate-limit service, provider quota service, custom endpoint service, model state service, idempotency service, response cache, and request analytics logger.

**Evidence boundary:** This is a source-level audit of the current Node implementation. It is not a Worker compatibility test. No D1, Durable Object, Wrangler, or Worker runtime result is claimed here.

## Executive findings

The current routing path is not a stateless HTTP handler that can be moved by swapping SQLite for D1. It combines synchronous database reads, process-local routing state, credential decryption, request-scoped context, provider egress, and multi-step accounting. The port needs an explicit split between durable state, per-isolate derived caches, request-lifetime state, and atomic coordination.

The key design constraints are:

1. **Do not hold a database transaction across provider network work.** Routing selects a candidate, reserves in-memory lease state, dispatches upstream, and later records outcomes. The Worker port must preserve that separation.
2. **Per-isolate memory is not globally authoritative.** Round-robin cursors, rate windows, concurrency leases, queues, cooldown hit history, caches, and memoized quota headroom are process-local today. Multiple Worker isolates will not share them.
3. **Several writes are multi-row consistency boundaries.** Request analytics, provider quota state + observation history, model retirement/reinstatement, and cooldown replacement must be translated to explicit transactional repository operations.
4. **D1 alone does not automatically reproduce synchronous check-then-act behavior.** Quota/concurrency reservations need conditional atomic writes or a Durable Object coordination boundary.
5. **The original semantics include subtle distinctions.** Canceled requests count toward totals but neither success nor error; quota unknown is different from exhausted; idempotency stores completed responses but does not serialize concurrent first attempts.

## Module-by-module findings

### 1. Routing coordinator — `server/src/services/router.ts`

- Approximately 3,072 lines; imports the DB accessor, key decryption, proxy/egress, provider registry, rate-limit service, quota service, model-state, profile/model grouping, model scopes, degradation and client-context modules.
- Uses synchronous SQLite reads throughout key/model selection, profile resolution, candidate ordering, quota/usage checks, and routing diagnostics.
- Maintains process-local maps for round-robin state, rate-limit penalties, settings/model statistics, endpoint scopes, key decryption memoization, and per-walk read caches.
- Reads environment configuration directly (including `NODE_ENV` and routing attribution settings).
- Decrypts provider credentials in the routing path. The Worker port must make the encryption key a Worker secret and ensure decrypted values remain request-scoped; do not persist plaintext in cache or logs.
- The routing walk coordinates model availability, provider quota, per-key RPM/RPD/TPM/TPD, provider caps, cooldowns, budgets, key concurrency and fallback chains. These checks are coupled and must not be ported as isolated route handlers.
- Candidate selection includes custom endpoint scope and sibling-key behavior. Endpoint identity is not just a provider name; custom model rows are scoped by normalized endpoint identity.
- Several statistics and settings caches are process-local optimizations. They may be retained as disposable isolate caches only if every correctness-sensitive write invalidates or bypasses them. They cannot be used as the shared source of truth.

**Port boundary:** Split a pure/mostly-pure routing decision engine from async repositories and a coordination interface. The decision engine should receive a consistent snapshot of eligible keys/models, quota headroom, cooldowns, budgets and profile rules. Keep provider dispatch outside any storage transaction. Make candidate reservation an explicit atomic operation with expiry/release semantics.

### 2. Rate limits and cooldowns — `server/src/services/ratelimit.ts`

- Approximately 2,315 lines; reads/writes settings and usage tables synchronously.
- Per-model usage windows are represented by process-local maps. Durable usage rows are persisted separately and read back to reconstruct current windows.
- In-flight leases, per-key concurrency slots, FIFO wait queues and their timers are process-local. They represent active work in one Node process, not durable user data.
- Lease cleanup uses provider timeout-derived backstops. A request can outlive its first-byte timeout, so a simplistic fixed short lease expiry would allow duplicate concurrency/quota admission.
- Provider caps include daily request, minute request and daily token limits. Google model daily windows use Pacific midnight with DST-aware calculation; other model daily windows are sliding 24-hour windows. Provider-wide daily caps use UTC boundaries where specified.
- Cooldowns are durable rows, but cooldown hit histories and some derived caches are in memory. Cooldown provenance and source affect user-visible diagnostics and retry behavior.
- Cooldown replacement/learning paths include transactions. Expired cleanup and key-level clear operations update related state and must remain coherent.
- Settings are consulted live for some caps so dashboard changes take effect on the next route; caching these without invalidation changes behavior.
- Environment overrides are also read directly for concurrency and provider caps.

**Port boundary:** Persist usage and cooldown facts in the primary DB. Use a Durable Object or carefully designed conditional D1 writes for cross-isolate reservations and per-key concurrency. Treat timers as request-lifetime cleanup only; use lease expiry timestamps as a crash/restart backstop. Preserve the timezone-specific reset calculations exactly. Do not move every in-memory map into D1: active waiter promises and timers are ephemeral, while the durable reservation/lease record is coordination state.

### 3. Provider quota observations — `server/src/services/provider-quota.ts`

- Approximately 662 lines; imports Node `crypto` for UUID generation and uses synchronous SQLite.
- Parses provider-specific response headers and Retry-After information into normalized quota observations. Header maps are platform-specific; fallback generic request/token headers apply only when a provider-specific mapping did not provide that metric.
- A 429/402 without explicit quota headers creates lower-confidence exhaustion evidence, not a definitive daily quota declaration.
- Quota state is keyed by platform, key, quota pool and metric. A separate append-only observation history retains source, confidence, raw JSON, endpoint, status, reset and timing details.
- `recordQuotaObservation` updates current state and appends the history row inside one SQLite transaction. The state update is guarded so a stale/empty observation cannot refresh an older balance snapshot.
- Headroom is derived from confidence, limit, remaining and reset expiry. Unknown is represented by absence from the result map, not by zero. A key with multiple metrics receives the worst usable ratio.
- Headroom is memoized for five seconds and invalidated on writes. The cache is per process and must not be authoritative across Worker isolates.
- Latest-observation panel reads use an indexed correlated lookup; avoid replacing this with a full-table ranking/window query against the append-only history table.

**Port boundary:** Use one atomic repository operation for state upsert + history append. Use Web Crypto `crypto.randomUUID()` where supported, or an equivalent Worker-safe ID source. Keep the exact confidence and stale-observation rules. Add indexes matching the latest-observation lookup and test query plans with realistic history volume.

### 4. Custom endpoint credentials and grouping — `server/src/services/custom-endpoint.ts`

- 266 lines; uses the shared encryption/decryption module and a synchronous `Db` interface.
- Endpoint identity is based on normalized base URL and associated credential rows. Multiple keys can be siblings for the same endpoint.
- Group-label updates and credential lookup are database operations; secret material is decrypted only when the endpoint secret is needed.
- Key identity, sibling resolution, endpoint grouping and credential matching affect routing and model attribution. A port that keys everything only by provider/platform will merge unrelated custom endpoints.

**Port boundary:** Keep encrypted credential records in the primary DB. Normalize endpoint URLs in a shared pure helper and preserve the same trailing-slash/trim behavior. Make group and sibling lookups async, with composite indexes. Avoid returning decrypted secrets from general dashboard list methods.

### 5. Model state, overrides and tombstones — `server/src/services/model-state.ts`

- 522 lines; imports only typed DB and model-capability helpers at the module boundary, but performs synchronous SQL directly.
- Stores user model overrides separately from catalog-managed model rows and refreshes override baselines when catalog data changes.
- Tracks catalog tombstones and upstream retirement acknowledgements. Retiring a model disables dependent rows; reinstatement can restore only rows disabled by the retirement process.
- The retirement path uses a transaction for multi-table changes. Deleting tombstoned catalog models also removes associated fallback configuration and media/chat rows.
- Override application builds dynamic SQL assignments from a controlled field allowlist. The Worker port must retain the allowlist and must not interpolate arbitrary user-provided column names.
- Model state depends on catalog ownership/source semantics; user-created models must not be deleted as though they were catalog-managed.

**Port boundary:** Implement explicit repository methods for override upsert/read/apply, tombstone record/clear, retire/reinstate, acknowledgement and safe catalog cleanup. Keep all related table changes in a single D1 batch or DO transaction. Preserve ownership checks and the dynamic-column allowlist.

### 6. Idempotency — `server/src/services/idempotency.ts`

- 185 lines; uses Node `crypto`, `Buffer.byteLength`, environment-based TTL and synchronous SQLite.
- Hashes client idempotency keys and computes a stable request fingerprint from normalized request input.
- Stores completed response replay data with expiry. Lookup distinguishes a matching completed replay from a conflicting fingerprint.
- Expired claims are removed before insertion; the claim/result persistence is not a distributed in-flight lock.
- A duplicate arriving while the first request is still running may execute independently. The existing behavior must not be silently upgraded or described as exactly-once execution.

**Port boundary:** Use Web Crypto SHA-256 and `TextEncoder` byte length. Persist the same hashed key, fingerprint, response and expiry contract. Preserve the current concurrent-first-request semantics unless an intentional API behavior change is approved and tested.

### 7. Response cache — `server/src/services/cache.ts`

- 809 lines; uses Node `crypto`, `Buffer.byteLength`, environment settings, in-memory maps, SQLite persistence and a timer for batched hit-count writes.
- Maintains separate in-memory caches for ordinary and stream responses. Durable cache persistence is configurable; cache entries are disposable and must never be treated as source-of-truth business data.
- Cache keys are SHA-256 hashes of canonicalized request inputs. TTL, temperature eligibility, cache directives and maximum-entry controls affect behavior.
- Stream cache entries are bounded by a 2 MiB serialized SSE payload ceiling.
- Hit-count writes are batched by an in-process timer. This is an optimization, not a durable job guarantee.
- Cache hydration, expiry pruning, clear operations and hit accounting issue direct SQL statements.

**Port boundary:** Use Web Crypto and UTF-8 byte counting. Keep a small per-isolate memory cache only as an optimization; use D1/R2 only if persistent cache is justified by measured benefit. Replace timer-based hit flushing with best-effort batched writes or Queue events, and ensure cache failures never break inference. Avoid buffering unbounded provider streams.

### 8. Request analytics — `server/src/lib/request-log.ts`

- 213 lines; imports request-scoped client context, attempt-trace helpers, retention and budget-alert services.
- A request insert, hourly aggregate upsert and lifetime settings counters are grouped in one SQLite transaction.
- Canceled rows increase total requests but neither success nor error counters. Success rate must be computed from success + error, not total.
- Model attribution resolves normal models by platform/model and custom models by key-specific normalized endpoint scope.
- Attempt traces are written in a separate transaction associated with the terminal request row.
- Retention pruning runs after the main transaction. Budget alerts are evaluated after successful writes and must not cause inference failure.

**Port boundary:** Keep request insert + hourly aggregate + lifetime counter updates atomic. Preserve null/unknown attribution rather than guessing a model. Store detailed history with explicit retention and consider R2 for bulky exports, not for relational counters. Budget alert delivery should be retry-safe and outside the inference response critical path.

## Cross-cutting persistence classification

| State | Current implementation | Cloudflare treatment |
|---|---|---|
| Provider keys and encrypted secrets | SQLite durable rows | Primary DB + Worker secret master key |
| Models, overrides, tombstones, profiles | SQLite durable rows | Primary DB, transactional catalog operations |
| Provider quota current state/history | SQLite durable rows | Primary DB, atomic state + observation append |
| Request usage and cooldowns | SQLite durable rows | Primary DB, conditional writes for concurrent admission |
| In-flight leases and key wait queues | Process-local maps/promises/timers | DO coordination or durable lease records plus per-request wait handling |
| Round-robin cursors and routing penalties | Process-local maps | DO coordination if cross-isolate fairness is required; otherwise explicitly best-effort |
| Response cache | Memory + optional SQLite | Per-isolate cache plus optional durable cache |
| Quota headroom and routing snapshots | TTL maps | Disposable isolate caches with write invalidation; never authoritative |
| Request analytics and hourly/lifetime aggregates | SQLite transaction | Atomic D1 batch or DO transaction |
| Attempt trace and client context | Request/process scoped | Request-local context; do not use process-global mutable state |

## Required atomic repository operations

These should be repository-level contracts, not sequences of unrelated awaits:

1. `recordRequestAndUpdateAggregates(input)`: insert request, update hourly bucket, update lifetime totals and first-request timestamp.
2. `recordQuotaObservation(input)`: guarded current-state upsert and append-only observation insert.
3. `claimKeyCapacity(input)` / `releaseKeyCapacity(leaseId)`: atomic concurrency reservation with expiry and idempotent release.
4. `recordCooldown(input)`: preserve cooldown source/provenance and any associated model/key state transition.
5. `retireCatalogModel(input)` / `reinstateCatalogModel(input)`: tombstone and dependent model/fallback/media changes in one transaction.
6. `storeIdempotencyResult(input)`: preserve fingerprint conflict and expiry behavior without claiming in-flight deduplication.
7. `applyCatalogSnapshot(input)`: catalog changes, overrides, tombstones and fallback/profile effects must commit atomically at the documented snapshot boundary.

## D1 versus Durable Objects implications

- **D1 is a strong fit for relational catalog, credential, settings, usage, quota history and analytics data.** Its `batch()` can group SQL statements transactionally, but it does not reproduce synchronous read-then-write logic by itself. Use conditional SQL and uniqueness constraints for races.
- **Durable Objects are a strong fit for serialized per-key or per-tenant admission coordination.** They can hold SQLite-backed durable lease state and serialize operations for one object, but state is private to that object and requires a clear sharding key.
- A single global DO would create a bottleneck and failure domain. A DO per tenant or per provider-key coordination shard is more plausible, but routing across multiple keys then needs a defined orchestration strategy.
- The most credible candidate for evaluation is a hybrid: D1 for relational source-of-truth, selective DOs for high-contention admission/concurrency coordination, and per-isolate caches only for disposable reads. This remains a hypothesis, not a final architecture decision, until measured D1/DO runtime tests are available.

## Open validation gates

- [ ] Trace exact transitive imports from router into provider transport, proxy and request context; classify every Node-only dependency at the call site.
- [ ] Build parity tests for concurrent quota admission, concurrency queue fairness, lease expiry/release and Worker restart.
- [ ] Test D1 atomic batches for request analytics, quota observations and model retirement.
- [ ] Test DO sharding and cross-key routing contention under realistic parallel load.
- [ ] Verify that streaming requests do not hold storage transactions while waiting for upstream bytes.
- [ ] Benchmark quota-history latest-row queries with production-like row counts.
- [ ] Confirm the chosen architecture preserves unknown-vs-exhausted quota and completed-replay idempotency behavior.
