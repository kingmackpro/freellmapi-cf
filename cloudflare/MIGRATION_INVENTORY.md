# Original SQLite migration inventory

**Source repository:** `kingmackpro/freellmapi`  
**Source path:** `server/src/db/migrations/`  
**Migration registry:** `server/src/db/migrate/defaults.ts`  
**Audit date:** 2026-12-29  
**Scope:** source inventory and first-pass schema/data-effect review. This is not yet a D1 migration or proof of schema equivalence.

## Corrected inventory count

The current original repository directory contains **33 migration modules**, not 68:
- **1 legacy baseline**: `20260101_000000_legacy_baseline.ts`
- **32 incremental migrations**: listed below and registered in `DEFAULT_MIGRATIONS`.

The earlier 68-file figure in the Cloudflare port notes was incorrect. The count must not be used as the migration target. The authoritative order is the `DEFAULT_MIGRATIONS` array, not an assumed alphabetical order. The registry places `20260819_000001_custom_model_tombstones.ts` before `20260820_000001_playground_conversations.ts`; preserve the actual `DEFAULT_MIGRATIONS` order rather than relying on directory listing order.

## Baseline schema

The legacy baseline creates 17 core tables:

| Table | Main purpose |
|---|---|
| `models` | Model catalog, capabilities, ranks and limits |
| `api_keys` | Provider credentials and endpoint metadata |
| `requests` | Request/usage analytics |
| `rate_limit_usage` | Rate-limit accounting |
| `rate_limit_cooldowns` | Provider/key cooldown state |
| `fallback_config` | Legacy model fallback configuration |
| `profiles` | Routing profiles |
| `profile_models` | Ordered model membership in profiles |
| `settings` | Application settings and aggregate values |
| `users` | Dashboard users |
| `sessions` | Dashboard sessions |
| `provider_quota_state` | Current provider quota state |
| `provider_quota_observations` | Historical quota observations |
| `embedding_models` | Embedding model catalog |
| `media_models` | Image/audio/transcription model catalog |
| `quirks` | Provider/model behavior quirks |
| `quirk_targets` | Targets associated with quirks |

The baseline defines 12 named indexes in its SQL, adds eight columns with follow-up ALTER statements, and seeds catalog/settings data using repeatable insert/update operations. The baseline is not a simple schema-only migration: its catalog seed and compatibility updates are behaviorally significant. Its `down` function throws an explicit irreversible-migration error and requires restoring from backup; a Cloudflare bootstrap/import policy must preserve that safety boundary.

## Incremental migration inventory

| # | File | Schema effect | Data/behavior effect |
|---:|---|---|---|
| 1 | `20260627_000001_custom_provider_modalities.ts` | Adds `key_id` to embedding/media model tables and indexes | Associates modality rows with provider keys |
| 2 | `20260627_000002_catalog_model_state.ts` | Creates catalog tombstones and model overrides | Persists model deletion/override state |
| 3 | `20260628_120000_request_aggregates.ts` | Creates hourly request aggregates and index | Backfills surviving request rows; seeds lifetime totals in settings |
| 4 | `20260630_000001_github_gpt41_context.ts` | None | Changes GitHub GPT-4.1 context window to 8,000 |
| 5 | `20260706_000001_request_client_info.ts` | Adds client IP and user-agent fields to requests | Existing rows remain null |
| 6 | `20260706_000002_custom_model_tool_support.ts` | None | Backfills custom models as tool-capable |
| 7 | `20260714_000001_profile_chain_backfill.ts` | None | Copies missing fallback models into profile chains; downgrade uses a marker rather than deleting user-edited rows |
| 8 | `20260720_000001_key_health_error.ts` | Adds API-key health error field | Existing rows remain null |
| 9 | `20260726_000001_cooldown_probe_provenance.ts` | Adds cooldown source and set-time fields | Old cooldowns default to heuristic source; unknown set time remains null |
| 10 | `20260726_000002_request_attempts.ts` | Creates request-attempt table and request/ordinal index | Adds per-hop routing trace storage with cascade from requests |
| 11 | `20260726_000003_model_source_provenance.ts` | Adds model source field | Backfills user-owned models using legacy heuristics and cached catalog membership |
| 12 | `20260726_000004_media_model_meta.ts` | Adds JSON metadata to media models | Existing rows have no special metadata |
| 13 | `20260726_000005_request_served_model.ts` | Adds served-model field to requests | Existing rows remain null |
| 14 | `20260726_000006_attempt_error_summary.ts` | Adds attempt error summary | Existing rows remain null; writer is expected to redact and cap summaries |
| 15 | `20260727_000001_agent_compatibility.ts` | Adds request client-agent field/index and creates URL-token table/index | Seeds Ollama-emulation and discovery-alias settings |
| 16 | `20260728_000001_tombstone_provenance.ts` | Adds tombstone source/reason fields | Existing tombstones default to user deletion |
| 17 | `20260729_000001_custom_model_endpoint_identity.ts` | Rebuilds models table with endpoint-scoped uniqueness and adds partial index | Backfills endpoint scope from custom API-key base URLs; preserves IDs, child rows and AUTOINCREMENT high-water mark; downgrade refuses duplicate identities |
| 18 | `20260802_000001_custom_endpoint_host_labels.ts` | None | Renames generic custom endpoint labels to URL host; downgrade can only infer the matching host labels |
| 19 | `20260805_000001_key_model_scope.ts` | Adds per-key model-scope JSON | Null means unrestricted platform scope |
| 20 | `20260805_000002_client_profiles.ts` | Creates client profiles table | Stores hashed token lookup plus encrypted key material and optional system prompt |
| 21 | `20260810_000001_api_key_proxy.ts` | Adds encrypted proxy ciphertext/IV/auth-tag fields | Proxy credentials are deliberately encrypted, not stored as plaintext |
| 22 | `20260819_000001_custom_model_tombstones.ts` | Creates custom model tombstones | Persists user-deleted custom models across catalog sync |
| 23 | `20260820_000001_playground_conversations.ts` | Creates conversation table and updated-time index | Stores transcript JSON, selected model and system prompt |
| 24 | `20260823_000001_server_logs.ts` | Creates persistent warning/error log table and index | Only warn/error levels are allowed; IDs share the live log cursor space |
| 25 | `20260823_000002_backups_table.ts` | Creates backup metadata table | Backup payloads remain filesystem files in the original runtime |
| 26 | `20260823_000003_attempt_key_label.ts` | Adds attempt key-label snapshot | Existing attempts remain null |
| 27 | `20260823_000004_profile_auto_include.ts` | Adds profile auto-include flag | Existing profiles default to legacy auto-include behavior |
| 28 | `20260901_000001_idempotency_claims.ts` | Creates idempotency claims table and expiry index | Stores hashed idempotency key, request fingerprint and replay response |
| 29 | `20260901_000002_quota_observation_lookup.ts` | Adds latest-observation and created-time indexes | Optimizes quota lookup and retention scans |
| 30 | `20260902_000001_analytics_latency_percentile_index.ts` | Adds request created-time/latency covering index | Optimizes p50/p95 analytics queries |
| 31 | `20260903_000001_mcp_enabled_default.ts` | None | Seeds MCP setting based on whether provider keys already exist; preserves an existing operator value |
| 32 | `20260903_000002_response_cache.ts` | Creates response-cache table and expiry index | Persists plaintext model response bodies when persistence is enabled; requires explicit data-protection review |

The 12 tables created after the baseline are: `catalog_model_tombstones`, `model_overrides`, `request_hourly`, `request_attempts`, `url_tokens`, `client_profiles`, `custom_model_tombstones`, `playground_conversations`, `server_logs`, `backups`, `idempotency_claims`, and `response_cache`.

## Cloudflare port implications

1. **Do not mechanically translate each migration file into D1 SQL.** Several modules perform backfills, inspect current data, preserve existing operator choices, or rebuild tables while preserving foreign-key references and sequence state.
2. **Migration ordering is product behavior.** The original runner uses the explicit `DEFAULT_MIGRATIONS` array. It records filenames in `migrations` and runs each module inside a synchronous SQLite transaction.
3. **D1 migration execution is not the same transaction API.** D1 migrations should use supported SQL and D1 transaction/batch semantics; no explicit `BEGIN`/`COMMIT` in a D1 batch. Backfills that require application logic need a separately designed, resumable migration worker/script.
4. **Durable Object SQLite is not a drop-in global database.** Its per-object data model requires a deterministic object-routing and data partitioning strategy. Rebuilding a relational schema inside a single global object is not an acceptable shortcut.
5. **Foreign keys and cascade behavior must be preserved deliberately.** In particular, `request_attempts` depends on request retention/cascade semantics, and custom-model endpoint identity preserves child references and model IDs.
6. **Sensitive payloads need separate storage/security decisions.** Provider credentials and proxy URLs use AES-GCM fields; client-profile keys are encrypted; idempotency replay bodies and response-cache bodies are stored as plaintext in SQLite today. The response-cache migration explicitly introduces plaintext-at-rest response storage.
7. **Backups are filesystem-based in the original app.** The `backups` table stores metadata only. Cloudflare needs an R2 object lifecycle and restore design, not a direct table-only port.
8. **Baseline seeding is not disposable demo data.** The baseline populates the catalog and settings; preserve this source or replace it with a versioned catalog import whose output is tested against the baseline.

## Remaining audit work

- [ ] Extract every baseline table's full columns, constraints, foreign keys and defaults into a machine-readable schema manifest.
- [ ] Inventory every baseline seed/update statement and decide whether it becomes D1 seed SQL, a catalog import, or a versioned data transform.
- [ ] Compare original SQLite schema after all 33 migrations with the proposed Cloudflare schema using a sanitized fixture.
- [ ] Build a migration/import harness that can resume safely and verify row counts, key relationships and sensitive-field encryption.
- [ ] Test downgrade/rollback behavior for the migrations that intentionally refuse or avoid destructive rollback.

## Source files reviewed

- `server/src/db/migrate/defaults.ts` — authoritative ordered migration registry.
- `server/src/db/migrate/runner.ts` — migration tracking, synchronous transaction wrapper, and async dynamic loader.
- `server/src/db/types.ts` — synchronous database abstraction contract.
- All 32 incremental migration modules.
- `server/src/db/migrations/20260101_000000_legacy_baseline.ts` — baseline table/index inventory and migration structure.
