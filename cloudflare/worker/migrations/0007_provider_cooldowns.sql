-- Durable per-provider cooldowns shared across Worker isolates.
CREATE TABLE IF NOT EXISTS provider_cooldowns (
  provider_id INTEGER PRIMARY KEY REFERENCES providers(id) ON DELETE CASCADE,
  cooldown_until INTEGER NOT NULL,
  status_code INTEGER NOT NULL,
  retry_after_ms INTEGER NOT NULL,
  reason TEXT,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_provider_cooldowns_expiry
  ON provider_cooldowns(cooldown_until);
