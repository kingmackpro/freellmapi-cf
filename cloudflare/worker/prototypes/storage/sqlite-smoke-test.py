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


if __name__ == "__main__":
    unittest.main(verbosity=2)
