#!/usr/bin/env python3
"""SQLite SQL-semantics smoke test for the storage prototype.

This is NOT a D1 or Durable Objects runtime test. It validates the SQL patterns
locally with Python's SQLite engine so failures are caught before Wrangler tests.
"""
import sqlite3
import unittest


SCHEMA = """
CREATE TABLE prototype_provider_credentials (
  tenant_id TEXT NOT NULL, credential_id TEXT NOT NULL, encrypted_value TEXT NOT NULL,
  updated_at INTEGER NOT NULL, PRIMARY KEY (tenant_id, credential_id)
);
CREATE TABLE prototype_models (
  tenant_id TEXT NOT NULL, model_id TEXT NOT NULL, provider_id TEXT NOT NULL,
  config_json TEXT NOT NULL CHECK (json_valid(config_json)), updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, model_id)
);
CREATE TABLE prototype_settings (
  tenant_id TEXT NOT NULL, setting_key TEXT NOT NULL,
  value_json TEXT NOT NULL CHECK (json_valid(value_json)), updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, setting_key)
);
CREATE TABLE prototype_cooldowns (
  tenant_id TEXT NOT NULL, key_id TEXT NOT NULL, cooldown_until INTEGER NOT NULL,
  updated_at INTEGER NOT NULL, PRIMARY KEY (tenant_id, key_id)
);
CREATE TABLE prototype_request_logs (
  tenant_id TEXT NOT NULL, request_id TEXT NOT NULL, model_id TEXT NOT NULL,
  provider_id TEXT, status_code INTEGER NOT NULL, duration_ms INTEGER NOT NULL,
  created_at INTEGER NOT NULL, PRIMARY KEY (tenant_id, request_id)
);
"""


class StorageSqlSemanticsTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.executescript(SCHEMA)
        self.now = 1_800_000_000_000

    def tearDown(self):
        self.db.close()

    def test_atomic_bundle_rolls_back_on_constraint_failure(self):
        with self.assertRaises(sqlite3.IntegrityError):
            with self.db:
                self.db.execute(
                    "INSERT INTO prototype_provider_credentials VALUES (?, ?, ?, ?)",
                    ("tenant-a", "key-a", "dummy-ciphertext", self.now),
                )
                self.db.execute(
                    "INSERT INTO prototype_models VALUES (?, ?, ?, ?, ?)",
                    ("tenant-a", "model-a", "key-a", "not-json", self.now),
                )
        row = self.db.execute(
            "SELECT 1 FROM prototype_provider_credentials WHERE tenant_id=? AND credential_id=?",
            ("tenant-a", "key-a"),
        ).fetchone()
        self.assertIsNone(row)

    def test_cooldown_claim_has_one_winner(self):
        sql = """
        INSERT INTO prototype_cooldowns (tenant_id, key_id, cooldown_until, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(tenant_id, key_id) DO UPDATE SET
          cooldown_until=excluded.cooldown_until, updated_at=excluded.updated_at
        WHERE prototype_cooldowns.cooldown_until <= excluded.updated_at
        RETURNING key_id
        """
        winners = 0
        for _ in range(40):
            row = self.db.execute(sql, ("tenant-a", "key-a", self.now + 30_000, self.now)).fetchone()
            winners += row is not None
        self.assertEqual(winners, 1)

    def test_tenant_scoped_primary_key_isolation(self):
        self.db.execute(
            "INSERT INTO prototype_provider_credentials VALUES (?, ?, ?, ?)",
            ("tenant-a", "key-a", "ciphertext", self.now),
        )
        row = self.db.execute(
            "SELECT encrypted_value FROM prototype_provider_credentials WHERE tenant_id=? AND credential_id=?",
            ("tenant-b", "key-a"),
        ).fetchone()
        self.assertIsNone(row)

    def test_request_log_insert_is_idempotent(self):
        sql = """
        INSERT INTO prototype_request_logs
          (tenant_id, request_id, model_id, provider_id, status_code, duration_ms, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(tenant_id, request_id) DO NOTHING
        """
        values = ("tenant-a", "request-a", "model-a", "provider-a", 200, 12, self.now)
        self.db.execute(sql, values)
        self.db.execute(sql, values)
        count = self.db.execute(
            "SELECT COUNT(*) FROM prototype_request_logs WHERE tenant_id=? AND request_id=?",
            ("tenant-a", "request-a"),
        ).fetchone()[0]
        self.assertEqual(count, 1)


    def test_model_catalog_deduplicates_aliases_using_highest_priority_provider(self):
        self.db.execute("""
          CREATE TABLE providers (
            id INTEGER PRIMARY KEY, name TEXT NOT NULL, model_alias TEXT NOT NULL,
            enabled INTEGER NOT NULL, priority INTEGER NOT NULL
          )
        """)
        self.db.executemany(
            "INSERT INTO providers VALUES (?, ?, ?, ?, ?)",
            [
                (1, "Fallback Provider", "shared-model", 1, 50),
                (2, "Primary Provider", "shared-model", 1, 10),
                (3, "Disabled Provider", "disabled-model", 0, 1),
                (4, "Other Provider", "other-model", 1, 20),
            ],
        )
        rows = self.db.execute("""
          SELECT p.model_alias AS id, 'model' AS object, p.name AS owned_by
          FROM providers p
          WHERE p.enabled = 1
            AND p.id = (
              SELECT p2.id FROM providers p2
              WHERE p2.enabled = 1 AND p2.model_alias = p.model_alias
              ORDER BY p2.priority ASC, p2.id ASC LIMIT 1
            )
          ORDER BY p.priority ASC, p.id ASC
        """).fetchall()
        self.assertEqual(rows, [
            ("shared-model", "model", "Primary Provider"),
            ("other-model", "model", "Other Provider"),
        ])


LOGIN_LIMIT_SQL = """
INSERT INTO dashboard_login_attempts (email_hash, window_started_at, attempts, blocked_until)
VALUES (?, ?, 1, NULL)
ON CONFLICT(email_hash) DO UPDATE SET
  attempts = CASE
    WHEN dashboard_login_attempts.window_started_at <= ? THEN 1
    ELSE dashboard_login_attempts.attempts + 1
  END,
  window_started_at = CASE
    WHEN dashboard_login_attempts.window_started_at <= ? THEN ?
    ELSE dashboard_login_attempts.window_started_at
  END,
  blocked_until = CASE
    WHEN dashboard_login_attempts.blocked_until > ? THEN dashboard_login_attempts.blocked_until
    WHEN (CASE
      WHEN dashboard_login_attempts.window_started_at <= ? THEN 1
      ELSE dashboard_login_attempts.attempts + 1
    END) > ? THEN ?
    ELSE NULL
  END
RETURNING blocked_until
"""


class DashboardLoginLimitSqlTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.execute("""
          CREATE TABLE dashboard_login_attempts (
            email_hash TEXT PRIMARY KEY,
            window_started_at INTEGER NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0,
            blocked_until INTEGER
          )
        """)
        self.now = 1_800_000_000_000
        self.window_ms = 15 * 60 * 1000
        self.max_attempts = 5
        self.lockout_ms = 15 * 60 * 1000

    def tearDown(self):
        self.db.close()

    def consume(self, email_hash, now):
        return self.db.execute(LOGIN_LIMIT_SQL, (
            email_hash, now, now - self.window_ms, now - self.window_ms,
            now, now, now - self.window_ms, self.max_attempts,
            now + self.lockout_ms,
        )).fetchone()[0]

    def test_sixth_attempt_locks_account_and_lockout_is_persisted(self):
        for _ in range(5):
            self.assertIsNone(self.consume("sha256:account-a", self.now))
        blocked_until = self.consume("sha256:account-a", self.now)
        self.assertEqual(blocked_until, self.now + self.lockout_ms)
        self.assertEqual(self.consume("sha256:account-a", self.now + 1), blocked_until)

    def test_another_account_has_an_independent_bucket(self):
        for _ in range(6):
            self.consume("sha256:account-a", self.now)
        self.assertIsNone(self.consume("sha256:account-b", self.now))

    def test_expired_window_resets_attempt_counter_and_lockout(self):
        for _ in range(6):
            self.consume("sha256:account-a", self.now)
        after_window = self.now + self.window_ms
        self.assertIsNone(self.consume("sha256:account-a", after_window))
        row = self.db.execute(
            "SELECT attempts, blocked_until FROM dashboard_login_attempts WHERE email_hash=?",
            ("sha256:account-a",),
        ).fetchone()
        self.assertEqual(row, (1, None))

if __name__ == "__main__":
    unittest.main(verbosity=2)
