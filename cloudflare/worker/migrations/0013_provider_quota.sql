CREATE TABLE IF NOT EXISTS provider_quota_state (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_id INTEGER NOT NULL,
  platform_id TEXT NOT NULL,
  quota_pool_key TEXT NOT NULL,
  metric TEXT NOT NULL CHECK(metric IN ('requests','tokens','credits')),
  limit_value REAL,
  remaining_value REAL,
  reset_at TEXT,
  source TEXT NOT NULL,
  confidence REAL NOT NULL DEFAULT 0,
  status_code INTEGER,
  notes TEXT,
  observed_at TEXT NOT NULL,
  UNIQUE(provider_id,quota_pool_key,metric)
);
CREATE INDEX IF NOT EXISTS idx_provider_quota_state_platform ON provider_quota_state(platform_id,provider_id);
CREATE TABLE IF NOT EXISTS provider_quota_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_id INTEGER NOT NULL,
  platform_id TEXT NOT NULL,
  quota_pool_key TEXT NOT NULL,
  metric TEXT NOT NULL,
  limit_value REAL,
  remaining_value REAL,
  reset_at TEXT,
  source TEXT NOT NULL,
  confidence REAL NOT NULL DEFAULT 0,
  status_code INTEGER,
  notes TEXT,
  observed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_provider_quota_history_latest ON provider_quota_history(provider_id,quota_pool_key,metric,observed_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_provider_quota_state_identity ON provider_quota_state(provider_id,quota_pool_key,metric);

CREATE INDEX IF NOT EXISTS idx_provider_quota_state_pool_latest
  ON provider_quota_state(platform_id, quota_pool_key, metric, observed_at DESC);
