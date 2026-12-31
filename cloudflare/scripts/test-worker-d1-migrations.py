#!/usr/bin/env python3
"""Dependency-free SQLite smoke test for the real Cloudflare Worker D1 migrations.

This checks migration ordering and SQL compatibility. It is not a substitute for
running the migrations in Wrangler against the actual D1 runtime.
"""
from pathlib import Path
import sqlite3
import unittest


MIGRATIONS = Path(__file__).resolve().parents[1] / "worker" / "migrations"


class WorkerD1MigrationsTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.files = sorted(MIGRATIONS.glob("[0-9][0-9][0-9][0-9]_*.sql"))
        self.assertEqual([p.name for p in self.files], [
            "0001_initial.sql",
            "0002_dashboard_auth.sql",
            "0003_dashboard_email.sql",
            "0004_dashboard_login_limits.sql",
            "0005_dashboard_password_resets.sql",
            "0006_dashboard_reset_attempts.sql",
            "0007_provider_cooldowns.sql",
            "0008_client_api_rate_limits.sql",
            "0009_provider_adapter_identity.sql",
        ])
        for path in self.files:
            self.db.executescript(path.read_text(encoding="utf-8"))

    def tearDown(self):
        self.db.close()

    def test_migration_chain_builds_expected_worker_schema(self):
        tables = {row[0] for row in self.db.execute(
            "SELECT name FROM sqlite_master WHERE type='table'"
        )}
        self.assertTrue({
            "providers", "client_keys", "system_secrets", "dashboard_admins",
            "dashboard_sessions", "dashboard_login_attempts",
            "dashboard_password_resets", "provider_cooldowns",
            "client_api_rate_limits",
        }.issubset(tables))
        reset_columns = {row[1] for row in self.db.execute(
            "PRAGMA table_info(dashboard_password_resets)"
        )}
        self.assertTrue({"id", "code_hash", "expires_at", "last_requested_at", "attempts"}.issubset(reset_columns))


    def test_provider_adapter_identity_migration_backfills_existing_rows(self):
        self.db.execute("""
          INSERT INTO providers (name, base_url, model, model_alias, api_key_enc)
          VALUES ('Legacy custom', 'https://example.com/v1', 'model-a', 'alias-a', 'ciphertext')
        """)
        row = self.db.execute("""
          SELECT platform_id, adapter_type, adapter_config_json
          FROM providers WHERE name='Legacy custom'
        """).fetchone()
        self.assertEqual(row, ("custom", "openai_compatible", "{}"))

    def test_provider_adapter_config_must_be_a_json_object(self):
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
              INSERT INTO providers
                (name, base_url, model, model_alias, api_key_enc, adapter_config_json)
              VALUES ('Bad config', 'https://example.com/v1', 'model-a', 'alias-a', 'ciphertext', '[]')
            """)
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
              INSERT INTO providers
                (name, base_url, model, model_alias, api_key_enc, adapter_config_json)
              VALUES ('Bad json', 'https://example.com/v1', 'model-a', 'alias-a', 'ciphertext', '{')
            """)

    def test_client_rpm_upsert_works_against_migrated_table(self):
        now = 1_800_000_000_000
        sql = """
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
        """
        first = self.db.execute(sql, ("key-hash", now, now - 60_000, now - 60_000, now)).fetchone()
        second = self.db.execute(sql, ("key-hash", now + 1, now - 60_000, now - 60_000, now + 1)).fetchone()
        reset = self.db.execute(sql, ("key-hash", now + 60_001, now + 1, now + 1, now + 60_001)).fetchone()
        self.assertEqual(first, (now, 1))
        self.assertEqual(second, (now, 2))
        self.assertEqual(reset, (now + 60_001, 1))


if __name__ == "__main__":
    unittest.main(verbosity=2)
