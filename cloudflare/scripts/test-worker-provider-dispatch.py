#!/usr/bin/env python3
"""Exercise the exact chat-provider SQL against the ordered Worker migrations.

This is a focused regression test for adapter dispatch isolation. It extracts
the SQL used by the Worker handler, applies the real D1 migration chain to an
in-memory SQLite database, and proves that unported adapters never enter the
generic OpenAI-compatible chat route.
"""
from pathlib import Path
import re
import sqlite3
import unittest

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / "worker" / "migrations"
WORKER_ENTRY = ROOT / "worker" / "src" / "index.ts"


def load_chat_provider_query() -> str:
    source = WORKER_ENTRY.read_text(encoding="utf-8")
    match = re.search(
        r'async function chatCompletions\\([\\s\\S]*?prepare\\(\\s*"'
        r'(SELECT id, name, base_url, model, model_alias, api_key_enc, enabled, '
        r'priority, platform_id, adapter_type, adapter_config_json FROM providers '
        r'WHERE .*?ORDER BY priority ASC, id ASC)',
        source,
    )
    if not match:
        raise AssertionError("Could not find the chatCompletions provider query in Worker source")
    return match.group(1)


class WorkerProviderDispatchTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        for migration in sorted(MIGRATIONS.glob("[0-9][0-9][0-9][0-9]_*.sql")):
            self.db.executescript(migration.read_text(encoding="utf-8"))

    def tearDown(self):
        self.db.close()

    def test_chat_query_only_selects_enabled_custom_openai_compatible_rows(self):
        rows = [
            ("Supported custom", "https://custom.example/v1", "m-a", "shared", "enc", 1, 20, "custom", "openai_compatible", "{}"),
            ("Native Google", "https://google.example/v1", "gemini", "shared", "enc", 1, 1, "google", "google_native", "{}"),
            ("Unknown adapter", "https://unknown.example/v1", "m-b", "shared", "enc", 1, 2, "custom", "unknown", "{}"),
            ("Disabled custom", "https://disabled.example/v1", "m-c", "shared", "enc", 0, 3, "custom", "openai_compatible", "{}"),
        ]
        self.db.executemany(
            """INSERT INTO providers
               (name, base_url, model, model_alias, api_key_enc, enabled, priority,
                platform_id, adapter_type, adapter_config_json)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            rows,
        )

        selected = self.db.execute(load_chat_provider_query(), ("shared",)).fetchall()
        self.assertEqual([row[1] for row in selected], ["Supported custom"])
        self.assertEqual(selected[0][8:10], ("custom", "openai_compatible"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
