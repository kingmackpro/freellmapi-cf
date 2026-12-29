# Legacy baseline seed and data-effect audit

**Source:** `server/src/db/migrations/20260101_000000_legacy_baseline.ts`  
**Audit date:** 2026-12-29  
**Scope:** the baseline migration's 38 helper functions and their data effects. This is a behavior inventory, not a replacement catalog dataset.

## Key finding: the baseline is a versioned catalog importer

The legacy baseline does much more than create 17 tables. It contains a curated model catalog, a long sequence of versioned catalog corrections, embeddings seed data, a media schema, structured quirks and targets, fallback-chain backfills, a generated unified API key and a default-profile bootstrap.

A port that only creates the tables will boot with an empty or behaviorally different catalog. Conversely, copying the entire baseline seed as a one-time insert into D1 would miss its later corrections and could overwrite operator-managed state.

## Baseline helper inventory

| Helper | Data effect | Porting requirement |
|---|---|---|
| `createTables` | Creates the baseline relational tables and indexes | Final schema should be represented once in a D1/DO schema definition; avoid redundant guarded ALTER replay on fresh databases |
| `ensureRequestRequestedModelColumn` | Adds requested-model analytics field if missing | Schema compatibility |
| `ensureRequestTtfbColumn` | Adds first-byte latency field if missing | Schema compatibility |
| `ensureRequestKeyIdColumn` | Adds request key association and index | Preserve request attribution |
| `ensureApiKeysBaseUrlColumn` | Adds custom endpoint base URL | Preserve per-key custom endpoints |
| `ensureModelsKeyIdColumn` | Adds custom model key ownership and backfills legacy custom rows to the first custom key | Preserve endpoint-scoped custom model routing |
| `seedModels` | Seeds the initial model catalog only when models table is empty; seeds fallback rows ordered by intelligence rank | Fresh-install bootstrap only; do not overwrite existing operator state |
| `migrateModels` through `migrateModelsV25ZenDeadPromos` | Versioned catalog updates: rename IDs, correct ranks/quotas/context, insert/remove/disable models, add capability flags and prune dead promotional rows | Preserve the ordered data evolution or replace with a versioned catalog snapshot with tested equivalence |
| `migrateEmbeddingsV1` | Creates embedding table, adds request type, seeds curated embedding models and default family setting only if missing | Keep embedding catalog separate from chat candidates and preserve operator default |
| `migrateMediaV1` | Creates separate media model table; deliberately does not seed model rows | Media models arrive from catalog sync, not baseline static seeds |
| `migrateQuirksV1` | Creates quirks/selector tables, removes one superseded slug, upserts curated quirk records and replaces their selector targets while preserving unknown operator-added slugs | Preserve selector wildcard/GLOB semantics and operator-added records |
| `backfillFallback` | Adds missing models to fallback chain at the end, ordered by intelligence rank | Idempotent and preserve existing priorities |
| `ensureUnifiedKey` | Generates a random unified API key only when absent and prints it once to stdout | Cloudflare setup flow must generate/store securely and reveal once only through an authenticated setup response |
| `migrateProfilesInit` | Converts legacy builtin profiles to custom, creates Default profile from fallback config if missing, sets active profile only if unset, repairs default emoji | Preserve user profile edits and active-profile choice |

## Model catalog evolution

The baseline contains 25 named model migration stages after the initial seed. These stages are not interchangeable with a single catalog insert:

- Initial seed inserts the curated model pool only when the models table is empty.
- Early stages replace stale IDs in-place where possible to preserve model IDs and foreign references.
- Later stages insert only missing rows and append missing fallback entries.
- Several stages remove unavailable models and their fallback rows, while other stages disable rows instead of deleting them so they remain visible in the catalog.
- Rank-only stages update intelligence tiers without rebuilding the model table.
- Capability stages classify vision and tool support.
- Catalog refresh stages add or disable models based on live provider verification and promotion availability.
- Some changes alter model context windows, quota values, budget labels and model display names.
- The final baseline stages prune dead promotional models and disable expired promo rows rather than assuming all previously seeded entries remain available.

The initial seed's quota and availability notes are dated and are not an authoritative current catalog for a 2026-12-29 deployment. The port should use the original project's current catalog publication/sync path and preserve the baseline only as a compatibility bootstrap for old databases.

## Fallback ordering semantics

The baseline seeds fallback rows by ascending `intelligence_rank` with sequential priorities. Subsequent model additions do not re-sort the existing fallback chain; they append missing rows after the current maximum priority, ordered by intelligence rank. That distinction is important: the rank is a model attribute, while fallback priority is an operator-visible routing order.

Do not regenerate the entire fallback chain from rank on every Worker startup. Doing so would silently discard user ordering and enabled/disabled choices.

## Embeddings and media

- Embedding models live in `embedding_models`, not `models`, so chat routing and chat budgets do not accidentally include embeddings.
- The baseline seeds a curated set of embedding families and a default family only when no default is present.
- Cohere embedding is disabled by default because it shares a small trial request allowance with chat.
- Media models use a separate `media_models` table and are explicitly schema-only in the baseline; catalog sync supplies their rows.
- Request `request_type` distinguishes chat, embedding and media usage for budget/analytics accounting.

## Quirks: structured selectors and operator ownership

Each curated quirk has a stable slug, title, body and severity. Its targets are selectors:
- both selector fields null: global quirk;
- platform set, model glob null: all models for that platform;
- platform and model glob set: matching model IDs within that platform;
- platform null and model glob set: matching IDs across platforms.

The baseline upserts curated slugs and replaces their targets on each run so code changes to curated entries take effect. Unknown slugs are left intact as operator-added quirks. A previous curated NVIDIA slug is explicitly deleted as superseded. Preserve this curated-versus-operator ownership boundary.

## Unified key and profile bootstrap

The unified API key is generated only if no value exists. It is a credential, not a deterministic seed. The Worker must never derive it from a public constant, include it in logs, or regenerate it on every deployment. Setup should generate a cryptographically secure random value, persist it atomically, return it once to the authenticated setup caller and store only appropriate secret material.

Default profile bootstrap is conditional. Existing profile rows, priorities, enabled states and an existing active profile are not to be reset. Legacy builtin profiles are converted to custom profiles. The Default profile's emoji is repaired without rewriting its model order.

## Proposed Cloudflare migration strategy

1. Define a final schema version that includes baseline plus all incremental columns/tables/indexes. Keep the ordered source history in the migration inventory for provenance.
2. Separate schema migrations from catalog content. Schema changes are D1 SQL migrations; large catalog snapshots should be versioned data assets or a controlled import job.
3. Use idempotent upserts with explicit catalog version and source hash. Do not run the original 2026 April/June/September catalog seed on every Worker cold start.
4. Preserve operator-owned tables and fields: provider credentials, custom endpoints, fallback priorities, profiles, settings, overrides, tombstones, user-added quirks and custom models.
5. Treat destructive catalog pruning as a versioned decision with a dry-run diff and rollback/export artifact.
6. Migrate the generated unified key and all provider credentials only through a local, explicit, authenticated secret migration workflow. Never place decrypted values in repository files or chat.
7. Rehearse on sanitized old and fresh databases, compare row counts and foreign-key references, and test a second run for idempotence.

## Verification still open

- [x] Extract exact historical baseline model seed and catalog-stage tuple identities into `cloudflare/catalog/baseline-catalog-manifest.json` (25 initial chat rows, 25 model migration stages, 12 embedding rows).
- [ ] Compare the current catalog sync data model and publication process with the baseline seed.
- [ ] Build a sanitized fixture with operator-modified fallback priorities, profiles, settings, quirks and custom endpoints; prove the import preserves them.
- [ ] Verify repeated migration/import execution is idempotent.
- [ ] Verify generated key is returned once and never logged or exposed in diagnostics.
- [ ] Verify catalog delete/disable/tombstone behavior against current API and dashboard semantics.
