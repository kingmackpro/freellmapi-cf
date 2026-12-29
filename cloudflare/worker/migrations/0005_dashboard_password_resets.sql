-- One active, short-lived password-reset code per dashboard installation.
-- Only a SHA-256 digest is persisted; the plaintext code is emitted once to
-- the Worker operator logs, matching the original local reset workflow.
CREATE TABLE IF NOT EXISTS dashboard_password_resets (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  code_hash TEXT,
  expires_at INTEGER,
  last_requested_at INTEGER NOT NULL
);
