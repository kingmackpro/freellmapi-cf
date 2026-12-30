-- Provider credentials are independent of model catalog rows. A provider key
-- must be importable before a catalog sync has populated any models.
CREATE TABLE IF NOT EXISTS provider_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform_id TEXT NOT NULL,
  label TEXT NOT NULL,
  key_enc TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'unknown',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_checked_at TEXT,
  last_health_error TEXT,
  UNIQUE(platform_id, key_hash)
);
CREATE INDEX IF NOT EXISTS idx_provider_keys_platform_enabled
  ON provider_keys(platform_id, enabled, id);
CREATE INDEX IF NOT EXISTS idx_provider_keys_key_hash
  ON provider_keys(key_hash);
