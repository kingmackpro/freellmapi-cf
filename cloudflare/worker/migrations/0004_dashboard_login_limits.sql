-- Privacy-preserving, durable per-account login throttling.
-- The email is stored only as a SHA-256 digest; no raw address is duplicated.
CREATE TABLE IF NOT EXISTS dashboard_login_attempts (
  email_hash TEXT PRIMARY KEY,
  window_started_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  blocked_until INTEGER
);
CREATE INDEX IF NOT EXISTS idx_dashboard_login_attempts_blocked
  ON dashboard_login_attempts(blocked_until);
