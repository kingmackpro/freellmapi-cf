-- Preserve one recoverable, encrypted unified API key for the original dashboard.
-- Ordinary client keys remain hash-only and are never retrievable.
ALTER TABLE client_keys ADD COLUMN key_enc TEXT;
ALTER TABLE client_keys ADD COLUMN is_unified INTEGER NOT NULL DEFAULT 0 CHECK (is_unified IN (0, 1));
CREATE UNIQUE INDEX idx_client_keys_single_unified
  ON client_keys(is_unified) WHERE is_unified = 1;
