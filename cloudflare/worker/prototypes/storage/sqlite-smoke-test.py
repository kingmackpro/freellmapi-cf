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
            enabled INTEGER NOT NULL, priority INTEGER NOT NULL,
            created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
          )
        """)
        self.db.executemany(
            "INSERT INTO providers (id, name, model_alias, enabled, priority) VALUES (?, ?, ?, ?, ?)",
            [
                (1, "Fallback Provider", "shared-model", 1, 50),
                (2, "Primary Provider", "shared-model", 1, 10),
                (3, "Disabled Provider", "disabled-model", 0, 1),
                (4, "Other Provider", "other-model", 1, 20),
            ],
        )
        rows = self.db.execute("""
          SELECT p.model_alias AS id, 'model' AS object,
            COALESCE(CAST(strftime('%s', p.created_at) AS INTEGER), 0) AS created,
            p.name AS owned_by
          FROM providers p
          WHERE p.enabled = 1
            AND p.id = (
              SELECT p2.id FROM providers p2
              WHERE p2.enabled = 1 AND p2.model_alias = p.model_alias
              ORDER BY p2.priority ASC, p2.id ASC LIMIT 1
            )
          ORDER BY p.priority ASC, p.id ASC
        """).fetchall()
        self.assertEqual([row[0] for row in rows], ["shared-model", "other-model"])
        self.assertGreater(rows[0][2], 0)
        self.assertEqual(rows[0][3], "Primary Provider")
        self.assertEqual(rows[1][3], "Other Provider")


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


class DashboardPasswordResetSqlTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.executescript("""
          CREATE TABLE dashboard_admins(id INTEGER PRIMARY KEY, password_salt TEXT, password_hash TEXT);
          CREATE TABLE dashboard_sessions(token_hash TEXT PRIMARY KEY);
          CREATE TABLE dashboard_password_resets(
            id INTEGER PRIMARY KEY CHECK(id=1), code_hash TEXT, expires_at INTEGER,
            last_requested_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0
          );
          INSERT INTO dashboard_admins VALUES(1, 'old-salt', 'old-hash');
          INSERT INTO dashboard_sessions VALUES('session-a');
          INSERT INTO dashboard_sessions VALUES('session-b');
          INSERT INTO dashboard_password_resets (id, code_hash, expires_at, last_requested_at) VALUES(1, 'valid-code-hash', 1800000900000, 1800000000000);
        """)
        self.now = 1_800_000_000_000

    def tearDown(self):
        self.db.close()

    def consume_reset(self, supplied_hash):
        with self.db:
            updated = self.db.execute("""
              UPDATE dashboard_admins SET password_salt=?, password_hash=?
              WHERE id=1 AND EXISTS (
                SELECT 1 FROM dashboard_password_resets
                WHERE id=1 AND code_hash=? AND expires_at>?
              )
            """, ("new-salt", "new-hash", supplied_hash, self.now)).rowcount
            self.db.execute("""
              DELETE FROM dashboard_sessions WHERE EXISTS (
                SELECT 1 FROM dashboard_password_resets
                WHERE id=1 AND code_hash=? AND expires_at>?
              )
            """, (supplied_hash, self.now))
            self.db.execute(
                "DELETE FROM dashboard_password_resets WHERE id=1 AND code_hash=? AND expires_at>?",
                (supplied_hash, self.now),
            )
        return updated

    def test_fifth_invalid_code_guess_invalidates_active_code(self):
        for expected in range(1, 5):
            self.db.execute("""
              UPDATE dashboard_password_resets SET attempts=attempts+1,
                code_hash=CASE WHEN attempts+1>=5 THEN NULL ELSE code_hash END,
                expires_at=CASE WHEN attempts+1>=5 THEN NULL ELSE expires_at END
              WHERE id=1 AND code_hash=? AND expires_at>?
            """, ("valid-code-hash", self.now))
            row = self.db.execute(
                "SELECT attempts, code_hash, expires_at FROM dashboard_password_resets WHERE id=1"
            ).fetchone()
            self.assertEqual(row[0], expected)
            self.assertEqual(row[1], "valid-code-hash")
        self.db.execute("""
          UPDATE dashboard_password_resets SET attempts=attempts+1,
            code_hash=CASE WHEN attempts+1>=5 THEN NULL ELSE code_hash END,
            expires_at=CASE WHEN attempts+1>=5 THEN NULL ELSE expires_at END
          WHERE id=1 AND expires_at>?
        """, (self.now,))
        row = self.db.execute(
            "SELECT attempts, code_hash, expires_at FROM dashboard_password_resets WHERE id=1"
        ).fetchone()
        self.assertEqual(row, (5, None, None))

    def test_valid_reset_changes_password_invalidates_sessions_and_consumes_code(self):
        self.assertEqual(self.consume_reset("valid-code-hash"), 1)
        self.assertEqual(self.db.execute("SELECT password_hash FROM dashboard_admins WHERE id=1").fetchone()[0], "new-hash")
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM dashboard_sessions").fetchone()[0], 0)
        self.assertIsNone(self.db.execute("SELECT 1 FROM dashboard_password_resets WHERE id=1").fetchone())

    def test_invalid_reset_does_not_change_password_or_delete_sessions(self):
        self.assertEqual(self.consume_reset("wrong-code-hash"), 0)
        self.assertEqual(self.db.execute("SELECT password_hash FROM dashboard_admins WHERE id=1").fetchone()[0], "old-hash")
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM dashboard_sessions").fetchone()[0], 2)
        self.assertIsNotNone(self.db.execute("SELECT 1 FROM dashboard_password_resets WHERE id=1").fetchone())


class ClientApiRateLimitSqlTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.execute("""
          CREATE TABLE client_api_rate_limits (
            key_hash TEXT PRIMARY KEY,
            window_started_at INTEGER NOT NULL,
            request_count INTEGER NOT NULL DEFAULT 0
          )
        """)
        self.window_ms = 60_000

    def tearDown(self):
        self.db.close()

    def consume(self, key_hash, now):
        return self.db.execute("""
          INSERT INTO client_api_rate_limits (key_hash, window_started_at, request_count)
          VALUES (?, ?, 1)
          ON CONFLICT(key_hash) DO UPDATE SET
            request_count = CASE
              WHEN client_api_rate_limits.window_started_at <= ? THEN 1
              ELSE client_api_rate_limits.request_count + 1
            END,
            window_started_at = CASE
              WHEN client_api_rate_limits.window_started_at <= ? THEN ?
              ELSE client_api_rate_limits.window_started_at
            END
          RETURNING window_started_at, request_count
        """, (
            key_hash, now, now - self.window_ms, now - self.window_ms, now,
        )).fetchone()

    def test_per_key_rpm_limit_and_key_isolation(self):
        now = 1_800_000_000_000
        self.assertEqual(self.consume("hash-a", now), (now, 1))
        self.assertEqual(self.consume("hash-a", now + 1), (now, 2))
        self.assertEqual(self.consume("hash-a", now + 2), (now, 3))
        self.assertEqual(self.consume("hash-b", now + 2), (now + 2, 1))

    def test_request_window_resets_after_one_minute(self):
        now = 1_800_000_000_000
        self.consume("hash-a", now)
        self.consume("hash-a", now + 30_000)
        self.assertEqual(self.consume("hash-a", now + self.window_ms + 1), (now + self.window_ms + 1, 1))

if __name__ == "__main__":
    unittest.main(verbosity=2)
