CREATE INDEX IF NOT EXISTS idx_provider_quota_state_pool_latest
  ON provider_quota_state(platform_id, quota_pool_key, metric, observed_at DESC);
