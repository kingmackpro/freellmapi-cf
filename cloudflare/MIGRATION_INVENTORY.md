# Original SQLite migration inventory

**Source repository:** `kingmackpro/freellmapi`  
**Source path:** `server/src/db/migrations/`  
**Migration registry:** `server/src/db/migrate/defaults.ts`  
**Audit date:** 2026-12-29  
**Scope:** source inventory and first-pass schema/data-effect review. This is not yet a D1 migration or proof of schema equivalence.

## Corrected inventory count

The current source snapshot on `main` has **67 registered migration modules**: one legacy baseline plus 66 incremental migrations. The 32 incremental migrations documented in the first audit are now joined by 34 later migrations listed in the addendum below. The `DEFAULT_MIGRATIONS` array is authoritative; it is not alphabetical. It places `20260819_000001_custom_model_tombstones.ts` before `20260820_000001_playground_conversations.ts` and also contains several other non-date-ordered entries. There are 68 migration imports in `defaults.ts`, but one imported module (`20261028_000001_custom_media_endpoint_identity.ts`) is not present in `DEFAULT_MIGRATIONS`; it is an unregistered migration candidate and must not be counted as applied until its omission is resolved. This is a source-registry discrepancy, not proof that the migration ran.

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

The initial audit identified 12 post-baseline tables. The later registered migrations add further tables including `key_monthly_usage`, `model_probe_status`, `search_requests`, `decision_requests`, `cloudflare_neuron_usage`, `user_oidc_identities`, `model_egress`, `playground_attachments`, and `routing_tiers`; monthly usage migrations also create triggers. See the addendum for the complete later effects.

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
- [ ] Compare original SQLite schema after all 67 registered migrations with the proposed Cloudflare schema using a sanitized fixture.
- [ ] Build a migration/import harness that can resume safely and verify row counts, key relationships and sensitive-field encryption.
- [ ] Test downgrade/rollback behavior for the migrations that intentionally refuse or avoid destructive rollback.

## Source files reviewed

- `server/src/db/migrate/defaults.ts` — authoritative ordered migration registry.
- `server/src/db/migrate/runner.ts` — migration tracking, synchronous transaction wrapper, and async dynamic loader.
- `server/src/db/types.ts` — synchronous database abstraction contract.
- All 66 registered incremental migration modules.
- `server/src/db/migrations/20260101_000000_legacy_baseline.ts` — baseline table/index inventory and migration structure.


## Registry refresh addendum — 2026-12-29 source snapshot

A fresh read of `server/src/db/migrate/defaults.ts` found 67 registered modules (1 baseline + 66 incremental), rather than the 33 modules in the first audit. The original 32-row table above remains valid for those earlier modules; the following 34 registered incremental modules were added later.

| # | File | Schema effect | Data/behavior effect |
|---:|---|---|---|
| 33 | `20260901_000003_request_caller.ts` | Adds `requests.caller` | Records the inference/API surface that produced a request |
| 34 | `20260904_000001_key_monthly_budget.ts` | Adds per-key monthly request and token cap columns | Enables key-specific monthly budget enforcement |
| 35 | `20260913_000001_request_model_attribution.ts` | Adds `requests.model_db_id` and index | Backfills request rows to their concrete model row |
| 36 | `20260914_000001_key_monthly_usage.ts` | Creates `key_monthly_usage` | Trigger-maintained monthly per-key request/token aggregates; preserve trigger semantics |
| 37 | `20260915_000001_quota_snapshot_freshness.ts` | Adds quota-balance lookup index | Reconciles freshness of existing quota snapshots; marks uncertain observations conservatively |
| 38 | `20260930_000001_custom_endpoint_group_label.ts` | Adds `api_keys.group_label` | Stores operator grouping labels for custom endpoints |
| 39 | `20261007_000001_model_probe_status.ts` | Creates `model_probe_status` and probe-time index | Persists model probe results/status |
| 40 | `20261013_000001_search_engines.ts` | Creates `search_requests` and two analytics indexes | Persists search-engine request analytics |
| 41 | `20261016_000001_decision_requests.ts` | Creates `decision_requests` and two analytics indexes | Persists decision-model request analytics |
| 42 | `20261017_000001_llmtr_reenable_keys.ts` | None | Re-enables eligible LLMTR keys and stores a one-time migration marker |
| 43 | `20261017_000002_remove_github_provider.ts` | None | Removes GitHub provider model/key data with preservation/rollback marker logic |
| 44 | `20261017_233153_request_failure_attribution.ts` | Adds `requests.failure_attribution` | Records provider-moment versus model-scoped failure classification |
| 45 | `20261019_000001_remove_auray_provider.ts` | None | Removes Auray provider rows and records a reversible migration snapshot/marker |
| 46 | `20261020_000001_key_last_healthy_at.ts` | Adds `api_keys.last_healthy_at` | Stores last successful key-health timestamp |
| 47 | `20261104_000001_cloudflare_neuron_usage.ts` | Creates `cloudflare_neuron_usage` | Persists Cloudflare Workers AI neuron consumption |
| 48 | `20261105_000001_key_verification_basis.ts` | Adds `api_keys.verification_basis` | Distinguishes how a key's verification state was established |
| 49 | `20261111_000001_model_monthly_usage.ts` | Creates `model_monthly_usage` | Trigger-maintained monthly per-model token aggregates |
| 50 | `20261111_000002_profile_routing_strategy.ts` | Adds `profiles.routing_strategy` | Persists per-profile routing strategy |
| 51 | `20261117_000001_embedding_rate_limits.ts` | Adds RPM/RPD/TPM/TPD columns to `embedding_models` | Enables embedding-specific rate-limit metadata |
| 52 | `20261117_000002_custom_embedding_input_type.ts` | Adds `embedding_models.input_type` | Preserves provider-specific embedding input mode |
| 53 | `20261118_000001_embedding_source_provenance.ts` | Adds `embedding_models.source` | Backfills user/catalog ownership so sync prunes only catalog-owned rows |
| 54 | `20261124_000001_oidc_identities.ts` | Creates `user_oidc_identities`; adds auth-source and reauthentication columns to users/sessions | Adds OIDC identity mapping and session auth provenance |
| 55 | `20261125_000001_media_source_provenance.ts` | Adds `media_models.source` | Backfills user/catalog ownership for safe media catalog pruning |
| 56 | `20261130_000001_custom_decision_format.ts` | Adds `media_models.decision_format` | Stores provider-specific decision response format |
| 57 | `20261201_000001_request_attempts_pointer.ts` | Adds `requests.attempts_request_id` | Points to the request row that owns the detailed attempt trace |
| 58 | `20261203_000001_chain_retirement_mark.ts` | Adds retirement markers to profile-chain tables and installs triggers | Distinguishes upstream retirement disables from operator disables; preserve trigger behavior |
| 59 | `20261209_000001_chain_keyword_rules.ts` | Adds profile chain keyword-rule columns | Persists routing-chain keyword rules |
| 60 | `20261209_000002_model_egress.ts` | Creates `model_egress` | Stores per-model direct/proxy egress policy |
| 61 | `20261211_000001_playground_attachments.ts` | Creates `playground_attachments` with content-hash uniqueness | Backfills attachment references in conversation JSON; stores attachment bytes in SQLite BLOBs today |
| 62 | `20261216_000001_tombstone_catalog_ack.ts` | Adds `catalog_model_tombstones.catalog_ack` | Tracks when a catalog has acknowledged upstream retirement |
| 63 | `20261222_000001_provider_daily_caps.ts` | Adds per-key daily request/token cap columns | Adds explicit provider-key daily cap overrides |
| 64 | `20261223_000001_routing_tiers.ts` | Creates `routing_tiers`; adds `profile_models.tier_id` and index | Adds ranked routing tiers within profiles |
| 65 | `20261224_000001_remove_logfare_provider.ts` | None | Removes Logfare provider rows with a reversible migration marker/snapshot |
| 66 | `20261227_000001_remove_onomeo_provider.ts` | None | Removes Onomeo provider rows with a reversible migration marker/snapshot |

### Imported but not registered

`defaults.ts` imports `20261028_000001_custom_media_endpoint_identity.ts`, but the module has no filename constant and is absent from `DEFAULT_MIGRATIONS`. Its source rebuilds `media_models` to add endpoint-scoped uniqueness, preserves the AUTOINCREMENT high-water mark, adds `requests.media_model_db_id`, and backfills modality-specific request attribution. Because it is not registered, the migration runner will not execute it through the default registry. The Cloudflare port must not silently assume those changes are present in every source database. Confirm whether this is an accidental registry omission, a deliberately staged migration, or superseded work before deciding how to include its schema/data effects.

### Registry validation rules

- Count only entries in `DEFAULT_MIGRATIONS` as registered migrations.
- Treat imports not referenced by the registry as orphan candidates requiring review.
- Preserve the exact array order, not filename sorting.
- Recompute this inventory against the source registry before generating Cloudflare migrations; the source is actively evolving.
- Rehearse the media endpoint identity rebuild separately because it changes uniqueness and request attribution, and its downgrade explicitly refuses duplicate identities.
