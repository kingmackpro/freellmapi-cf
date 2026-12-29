# Legacy baseline schema manifest

**Source:** `kingmackpro/freellmapi/server/src/db/migrations/20260101_000000_legacy_baseline.ts`  
**Registry:** `server/src/db/migrate/defaults.ts`  
**Audit date:** 2026-12-29  
**Purpose:** first-pass extraction of the baseline relational schema. This manifest describes the schema created by the baseline migration, before the 32 incremental migrations are applied.

## Tables and columns

### `models`

| Column | Definition |
|---|---|
| `id` | INTEGER PRIMARY KEY AUTOINCREMENT |
| `platform` | TEXT NOT NULL |
| `model_id` | TEXT NOT NULL |
| `display_name` | TEXT NOT NULL |
| `intelligence_rank` | INTEGER NOT NULL |
| `speed_rank` | INTEGER NOT NULL |
| `size_label` | TEXT NOT NULL DEFAULT '' |
| `rpm_limit` | INTEGER |
| `rpd_limit` | INTEGER |
| `tpm_limit` | INTEGER |
| `tpd_limit` | INTEGER |
| `monthly_token_budget` | TEXT NOT NULL DEFAULT '' |
| `context_window` | INTEGER |
| `enabled` | INTEGER NOT NULL DEFAULT 1 |
| `supports_vision` | INTEGER NOT NULL DEFAULT 0 |
| `key_id` | Added by guarded baseline ALTER on older schema; nullable INTEGER |
| `supports_tools` | Added by guarded baseline ALTER; INTEGER NOT NULL DEFAULT 0 |
| `UNIQUE(platform, model_id)` | Baseline uniqueness; later changed by endpoint-identity migration |

### `api_keys`

| Column | Definition |
|---|---|
| `id` | INTEGER PRIMARY KEY AUTOINCREMENT |
| `platform` | TEXT NOT NULL |
| `label` | TEXT NOT NULL DEFAULT '' |
| `encrypted_key` | TEXT NOT NULL |
| `iv` | TEXT NOT NULL |
| `auth_tag` | TEXT NOT NULL |
| `status` | TEXT NOT NULL DEFAULT 'unknown' |
| `enabled` | INTEGER NOT NULL DEFAULT 1 |
| `created_at` | TEXT NOT NULL DEFAULT datetime('now') |
| `last_checked_at` | TEXT |
| `base_url` | Added by guarded baseline ALTER; nullable TEXT |

### `requests`

| Column | Definition |
|---|---|
| `id` | INTEGER PRIMARY KEY AUTOINCREMENT |
| `platform` | TEXT NOT NULL |
| `model_id` | TEXT NOT NULL |
| `key_id` | INTEGER; present in current baseline definition and guarded for older schemas |
| `status` | TEXT NOT NULL |
| `input_tokens` | INTEGER NOT NULL DEFAULT 0 |
| `output_tokens` | INTEGER NOT NULL DEFAULT 0 |
| `latency_ms` | INTEGER NOT NULL DEFAULT 0 |
| `error` | TEXT |
| `created_at` | TEXT NOT NULL DEFAULT datetime('now') |
| `requested_model` | Guarded baseline ALTER; nullable TEXT |
| `ttfb_ms` | Guarded baseline ALTER; nullable INTEGER |
| `request_type` | Guarded baseline ALTER; TEXT NOT NULL DEFAULT 'chat' |

### `rate_limit_usage`

| Column | Definition |
|---|---|
| `id` | INTEGER PRIMARY KEY AUTOINCREMENT |
| `platform` | TEXT NOT NULL |
| `model_id` | TEXT NOT NULL |
| `key_id` | INTEGER NOT NULL |
| `kind` | TEXT NOT NULL CHECK IN ('request', 'tokens') |
| `tokens` | INTEGER NOT NULL DEFAULT 0 |
| `created_at_ms` | INTEGER NOT NULL |
| `created_at` | TEXT NOT NULL DEFAULT datetime('now') |

### `rate_limit_cooldowns`

| Column | Definition |
|---|---|
| `platform` | TEXT NOT NULL |
| `model_id` | TEXT NOT NULL |
| `key_id` | INTEGER NOT NULL |
| `expires_at_ms` | INTEGER NOT NULL |
| `created_at` | TEXT NOT NULL DEFAULT datetime('now') |
| `PRIMARY KEY` | (platform, model_id, key_id) |

### `fallback_config`

| Column | Definition |
|---|---|
| `id` | INTEGER PRIMARY KEY AUTOINCREMENT |
| `model_db_id` | INTEGER NOT NULL REFERENCES models(id) |
| `priority` | INTEGER NOT NULL |
| `enabled` | INTEGER NOT NULL DEFAULT 1 |
| `UNIQUE` | (model_db_id) |

### `profiles`

| Column | Definition |
|---|---|
| `id` | INTEGER PRIMARY KEY AUTOINCREMENT |
| `name` | TEXT NOT NULL |
| `emoji` | TEXT NOT NULL DEFAULT '' |
| `color` | TEXT NOT NULL DEFAULT '#6366f1' |
| `type` | TEXT NOT NULL DEFAULT 'custom' |
| `is_favorite` | INTEGER NOT NULL DEFAULT 0 |
| `sort_order` | INTEGER NOT NULL DEFAULT 0 |
| `auto_sort` | TEXT |
| `layout_config` | TEXT |
| `created_at` | TEXT NOT NULL DEFAULT datetime('now') |

### `profile_models`

| Column | Definition |
|---|---|
| `id` | INTEGER PRIMARY KEY AUTOINCREMENT |
| `profile_id` | INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE |
| `model_db_id` | INTEGER NOT NULL REFERENCES models(id) ON DELETE CASCADE |
| `priority` | INTEGER NOT NULL |
| `enabled` | INTEGER NOT NULL DEFAULT 1 |
| `UNIQUE` | (profile_id, model_db_id) |

### `settings`

| Column | Definition |
|---|---|
| `key` | TEXT PRIMARY KEY |
| `value` | TEXT NOT NULL |

### `users`

| Column | Definition |
|---|---|
| `id` | INTEGER PRIMARY KEY AUTOINCREMENT |
| `email` | TEXT NOT NULL UNIQUE |
| `password_hash` | TEXT NOT NULL |
| `created_at` | TEXT NOT NULL DEFAULT datetime('now') |

### `sessions`

| Column | Definition |
|---|---|
| `token_hash` | TEXT PRIMARY KEY |
| `user_id` | INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE |
| `expires_at_ms` | INTEGER NOT NULL |
| `created_at` | TEXT NOT NULL DEFAULT datetime('now') |

### `provider_quota_state`

| Column | Definition |
|---|---|
| `platform` | TEXT NOT NULL |
| `key_id` | INTEGER NOT NULL |
| `quota_pool_key` | TEXT NOT NULL |
| `metric` | TEXT NOT NULL |
| `limit_value` | INTEGER |
| `remaining_value` | INTEGER |
| `reset_at` | TEXT |
| `reset_strategy` | TEXT NOT NULL DEFAULT 'unknown' |
| `source` | TEXT NOT NULL DEFAULT 'probe' |
| `confidence` | REAL NOT NULL DEFAULT 0 |
| `notes` | TEXT |
| `observed_at` | TEXT NOT NULL DEFAULT datetime('now') |
| `updated_at` | TEXT NOT NULL DEFAULT datetime('now') |
| `PRIMARY KEY` | (platform, key_id, quota_pool_key, metric) |

### `provider_quota_observations`

| Column | Definition |
|---|---|
| `id` | TEXT PRIMARY KEY |
| `platform` | TEXT NOT NULL |
| `key_id` | INTEGER NOT NULL |
| `provider_account_id` | TEXT |
| `model_id` | TEXT |
| `quota_pool_key` | TEXT NOT NULL |
| `metric` | TEXT NOT NULL |
| `status_code` | INTEGER |
| `limit_value` | INTEGER |
| `remaining_value` | INTEGER |
| `reset_at` | TEXT |
| `retry_after_ms` | INTEGER |
| `reset_strategy` | TEXT NOT NULL DEFAULT 'unknown' |
| `source` | TEXT NOT NULL DEFAULT 'probe' |
| `confidence` | REAL NOT NULL DEFAULT 0 |
| `notes` | TEXT |
| `raw_json` | TEXT |
| `endpoint` | TEXT |
| `observed_at` | TEXT NOT NULL DEFAULT datetime('now') |
| `created_at` | TEXT NOT NULL DEFAULT datetime('now') |

### `embedding_models`

| Column | Definition |
|---|---|
| `id` | INTEGER PRIMARY KEY AUTOINCREMENT |
| `family` | TEXT NOT NULL |
| `platform` | TEXT NOT NULL |
| `model_id` | TEXT NOT NULL |
| `display_name` | TEXT NOT NULL |
| `dimensions` | INTEGER NOT NULL |
| `max_input_tokens` | INTEGER |
| `priority` | INTEGER NOT NULL DEFAULT 0 |
| `enabled` | INTEGER NOT NULL DEFAULT 1 |
| `quota_label` | TEXT NOT NULL DEFAULT '' |
| `UNIQUE` | (platform, model_id) |

### `media_models`

| Column | Definition |
|---|---|
| `id` | INTEGER PRIMARY KEY AUTOINCREMENT |
| `platform` | TEXT NOT NULL |
| `model_id` | TEXT NOT NULL |
| `display_name` | TEXT NOT NULL |
| `modality` | TEXT NOT NULL |
| `priority` | INTEGER NOT NULL DEFAULT 0 |
| `enabled` | INTEGER NOT NULL DEFAULT 1 |
| `quota_label` | TEXT NOT NULL DEFAULT '' |
| `UNIQUE` | (platform, model_id) |

### `quirks`

| Column | Definition |
|---|---|
| `id` | INTEGER PRIMARY KEY AUTOINCREMENT |
| `slug` | TEXT NOT NULL UNIQUE |
| `title` | TEXT NOT NULL |
| `body` | TEXT NOT NULL DEFAULT '' |
| `severity` | TEXT NOT NULL DEFAULT 'info' |
| `created_at_ms` | INTEGER NOT NULL |
| `updated_at_ms` | INTEGER NOT NULL |

### `quirk_targets`

| Column | Definition |
|---|---|
| `id` | INTEGER PRIMARY KEY AUTOINCREMENT |
| `quirk_id` | INTEGER NOT NULL REFERENCES quirks(id) ON DELETE CASCADE |
| `platform` | TEXT |
| `model_glob` | TEXT |

## Baseline indexes

- `idx_sessions_user` — sessions(user_id)
- `idx_requests_created_at` — requests(created_at)
- `idx_requests_platform` — requests(platform)
- `idx_rate_limit_usage_lookup` — rate_limit_usage(platform, model_id, key_id, kind, created_at_ms)
- `idx_rate_limit_cooldowns_expires` — rate_limit_cooldowns(expires_at_ms)
- `idx_api_keys_platform` — api_keys(platform)
- `idx_provider_quota_state_platform` — provider_quota_state(platform, key_id, updated_at)
- `idx_provider_quota_state_reset_at` — provider_quota_state(reset_at)
- `idx_provider_quota_observations_platform` — provider_quota_observations(platform, key_id, observed_at)
- `idx_provider_quota_observations_reset_at` — provider_quota_observations(reset_at)
- `idx_requests_key_id` — requests(key_id)
- `idx_quirk_targets_quirk` — quirk_targets(quirk_id)

## Foreign-key relationships

- `fallback_config.model_db_id → models.id`
- `profile_models.profile_id → profiles.id ON DELETE CASCADE`
- `profile_models.model_db_id → models.id ON DELETE CASCADE`
- `sessions.user_id → users.id ON DELETE CASCADE`
- `quirk_targets.quirk_id → quirks.id ON DELETE CASCADE`

The baseline does not declare foreign keys for all columns that conceptually refer to provider keys or models. Do not invent them in the Cloudflare schema without an approved compatibility/data-integrity decision.

## Baseline compatibility observations

- The baseline performs guarded ALTERs for columns that may be missing in an older database. A fresh baseline table definition already contains some of these fields, so a D1 port should express the final schema once rather than replaying redundant ALTER statements blindly.
- The baseline includes a large curated catalog seed and quirk seed. It is application data, not throwaway sample data. A later task must inventory seed identities, upsert semantics and deletions before replacing it with a catalog import.
- The baseline's `down` implementation throws `Legacy baseline is irreversible - restore from backup`. Treat baseline rollback as unsupported unless a separately tested data-export/restore plan is approved.
- The final schema after the 32 incremental migrations includes additional columns/tables/indexes. Use `cloudflare/MIGRATION_INVENTORY.md` as the next layer of the schema map; this file is not the complete post-migration schema.

## Validation still required

- Re-run extraction against the exact source commit used for a migration/import test.
- Compare this manifest to `PRAGMA table_info`, `PRAGMA foreign_key_list`, `PRAGMA index_list` and `sqlite_master` from a sanitized database after all original migrations.
- Generate the equivalent D1 schema and compare table/column/constraint/index definitions automatically.
- Test baseline seed and backfill behavior on both a fresh database and an existing sanitized database.
