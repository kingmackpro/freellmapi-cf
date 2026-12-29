-- Separate the original FreeLLMAPI platform identity from the Worker transport.
-- Existing MVP rows are custom OpenAI-compatible endpoints, not native adapters.
ALTER TABLE providers ADD COLUMN platform_id TEXT NOT NULL DEFAULT 'custom';
ALTER TABLE providers ADD COLUMN adapter_type TEXT NOT NULL DEFAULT 'openai_compatible';
ALTER TABLE providers ADD COLUMN adapter_config_json TEXT NOT NULL DEFAULT '{}'
  CHECK (json_valid(adapter_config_json) AND json_type(adapter_config_json) = 'object');

CREATE INDEX IF NOT EXISTS idx_providers_platform_adapter_enabled
  ON providers(platform_id, adapter_type, enabled, priority);
