-- Experimental storage comparison only. This file is NOT in the production migrations directory.
-- Apply only to an isolated local D1 database while evaluating the D1 repository.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS prototype_provider_credentials (
  tenant_id TEXT NOT NULL,
  credential_id TEXT NOT NULL,
  encrypted_value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, credential_id)
);

CREATE TABLE IF NOT EXISTS prototype_models (
  tenant_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  config_json TEXT NOT NULL CHECK (json_valid(config_json)),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, model_id)
);

CREATE TABLE IF NOT EXISTS prototype_settings (
  tenant_id TEXT NOT NULL,
  setting_key TEXT NOT NULL,
  value_json TEXT NOT NULL CHECK (json_valid(value_json)),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, setting_key)
);

CREATE TABLE IF NOT EXISTS prototype_cooldowns (
  tenant_id TEXT NOT NULL,
  key_id TEXT NOT NULL,
  cooldown_until INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, key_id)
);

CREATE TABLE IF NOT EXISTS prototype_request_logs (
  tenant_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  provider_id TEXT,
  status_code INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, request_id)
);
CREATE INDEX IF NOT EXISTS idx_proto_logs_tenant_created
  ON prototype_request_logs(tenant_id, created_at DESC);
