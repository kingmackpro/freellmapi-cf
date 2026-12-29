# Rate-limit, cooldown, quota and idempotency semantics

**Sources:** `server/src/services/ratelimit.ts`, `provider-quota.ts`, `idempotency.ts`, and related migration definitions.  
**Audit date:** 2026-12-29  
**Status:** source semantics extracted for the hot-path state domains. Worker concurrency tests remain pending.

## Rate-limit accounting

The original implementation enforces multiple distinct windows:

- Per model + key: requests per minute (RPM), requests per day (RPD), tokens per minute (TPM), tokens per day (TPD).
- Provider account + key: shared daily request cap and shared minute request cap across models.
- Provider account + key: shared daily token cap, with provider-specific billing multipliers where configured (the current source has a special Navy multiplier path).
- Daily provider caps are measured from UTC midnight, not a sliding 24-hour window. Model-level RPD/TPD checks use their own configured windows.
- Persisted usage is read from `rate_limit_usage`. When DB reads fail, the current implementation has a degraded in-memory fallback window.
- Window utilization is memoized for a few seconds to reduce query fan-out; hard gates use live persisted counts and add in-flight provisional usage.

### Worker consequence

A Worker-local Map cannot be the authority for a shared provider quota or model/key cap. Multiple isolates and concurrent requests must coordinate against durable state. The D1/DO design needs conditional atomic claims and usage writes. The in-memory degraded mode can be retained only as a deliberately weaker fail-open/fail-closed policy with explicit product approval; it must not be mistaken for global enforcement.

## In-flight leases

The Node implementation stores leases in a process-local Map:
- Lease identity records platform, model, key ID, estimated tokens and creation time.
- Acquiring a lease makes a request count provisionally against request/token windows before provider completion.
- Leases are released after successful usage recording; a max-age cleanup is a backstop for leaked leases.
- Per-key concurrency caps are opt-in via environment settings.
- A process restart clears leases because the original design treats them as currently open requests within one process.

For Workers, the lifecycle is different: concurrent requests can land in different isolates and DO instances. If the configured concurrency cap is intended to apply to a provider key globally, it requires a durable lease/slot counter with expiry and idempotent release. A per-isolate Map would silently exceed the cap.

## Cooldown state

Cooldowns are persisted in `rate_limit_cooldowns`, keyed by platform, model and key. They include expiry and later migrations add provenance/source and set-time metadata.

The service supports:
- Heuristic cooldown ladders based on recent rate-limit hits.
- Authoritative provider retry-after hints and other cooldown sources.
- A configurable cooldown ceiling with bounded min/max.
- Special payment-required and forbidden-model cooldown durations.
- Local endpoint cooldown behavior.
- Expired cooldown cleanup.
- Early clear after a successful probe, manual clear for one key or all keys, and active/probeable cooldown listing.
- Provider probe provenance distinguishes heuristic, authoritative, credit and tier signals.

Cooldown acquisition must be conditional and atomic. A separate SELECT followed by INSERT/UPDATE is vulnerable to concurrent requests racing. The existing D1 prototype's guarded UPSERT is directionally appropriate but still needs actual D1 tests and parity comparison with the source behavior.

## Provider quota observations

A quota observation has:
- platform and key ID;
- provider account ID, model ID, quota pool key and endpoint;
- metric, limit, remaining amount, reset time and reset strategy;
- source, confidence, status code, retry-after, notes and optional raw JSON;
- observed and created timestamps.

Sources have different trust priorities: provider headers and quota APIs outrank error-body hints, which outrank probes, local usage and documentation. The current implementation:
1. resolves context (currently through AsyncLocalStorage);
2. reads prior state;
3. upserts current state with confidence/source-preservation rules;
4. appends a historical observation;
5. invalidates cached headroom for that platform.

The state upsert and history append are performed in one SQLite transaction. A Worker port must keep these two effects consistent and pass quota context explicitly or use a verified request-scoped context mechanism.

The dashboard query for latest observations is deliberately index-backed and avoids ranking the entire append-only history table. Preserve the latest-observation lookup index and retention behavior; do not replace it with an unbounded full-history scan.

## Idempotency semantics — important correction to a naive design

The current `Idempotency-Key` feature is a **completed-response replay cache**, not an in-flight request lock:

- It stores SHA-256 of the client idempotency key, never the raw key.
- It binds the hash to a canonical request fingerprint.
- Same key + same fingerprint + unexpired completed row replays the original status/body.
- Same key + different fingerprint returns a conflict.
- Expired claims are treated as misses and deleted lazily on write.
- Successful response storage is best-effort; DB failure does not fail the already completed inference response.
- A duplicate request arriving while the original is still running is explicitly not deduplicated; both may execute. The original source deliberately leaves pending-claim state out of scope because crash-safe pending leases need their own TTL.

Therefore, do not describe the current feature as guaranteeing one provider execution for concurrent duplicates. The Cloudflare port must preserve the completed-replay behavior. Adding in-flight deduplication would be a new behavior requiring an explicit design decision and tests.

## Required atomic operations

| Operation | Atomicity needed |
|---|---|
| Record quota observation | Upsert latest quota state + append history row |
| Claim cooldown | Conditional insert/upsert based on current expiry |
| Record request/token usage | Persist a usage event with a stable request/attempt identity |
| Acquire global concurrency slot | Conditional increment/claim with expiry; only if global cap parity is required |
| Release concurrency slot | Idempotent release keyed by lease ID |
| Store completed idempotency response | Replace expired/old claim with fingerprint/status/body/TTL as one operation |
| Read latest quota observation | Indexed lookup on platform/key/pool/metric and newest timestamp |
| Prune usage/observations | Bounded retention batch with progress and safe retries |

## D1 / Durable Object evaluation gates

- [ ] D1: verify conditional UPSERT cooldown claim with concurrent Workers and exactly one winner.
- [ ] D1: verify quota state + history append is atomic in a batch.
- [ ] D1: verify provider shared caps under parallel requests across multiple isolates.
- [ ] DO: verify a per-key/per-tenant partition avoids a single global hot object.
- [ ] DO: verify RPC calls do not serialize unrelated provider requests behind long network operations.
- [ ] Both: verify expired leases and cooldown cleanup are idempotent after retries/restarts.
- [ ] Both: verify retention and indexes at realistic observation/request-history sizes.
- [ ] Both: compare latency and contention with the actual request routing read patterns.
