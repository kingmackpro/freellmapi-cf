ALTER TABLE provider_keys ADD COLUMN last_healthy_at TEXT;
ALTER TABLE provider_keys ADD COLUMN last_latency_ms INTEGER;
