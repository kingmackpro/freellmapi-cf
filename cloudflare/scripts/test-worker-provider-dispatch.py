#!/usr/bin/env python3
"""Regression tests for Worker OpenAI-compatible provider dispatch."""
from pathlib import Path
import re
import sqlite3
import unittest

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / "worker" / "migrations"
WORKER_ENTRY = ROOT / "worker" / "src" / "index.ts"
DASHBOARD = ROOT / "worker" / "src" / "dashboard.ts"
SUPPORTED = ("custom", "groq", "cerebras", "bai", "anyapi", "powertokens", "mistral", "kilo", "ovh", "huggingface", "ollama", "llm7", "opencode", "agnes", "reka", "siliconflow", "bazaarlink", "ainative", "aion", "requesty", "nara", "sealion", "orcarouter", "unorouter", "qianfan", "volcengine", "longcat", "xfyun", "routeway", "navy", "xkiro", "cheapllm", "tokenreply", "radeon", "nvidia", "openrouter")


def load_chat_provider_query() -> str:
    source = WORKER_ENTRY.read_text(encoding="utf-8")
    match = re.search(
        r'async function chatCompletions\([\s\S]*?prepare\(\s*"'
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
        rows = [
            ("custom", "openai_compatible", 1, 10),
            ("groq", "openai_compatible", 1, 20),
            ("cerebras", "openai_compatible", 1, 30),
            ("bai", "openai_compatible", 1, 40),
            ("anyapi", "openai_compatible", 1, 50),
            ("powertokens", "openai_compatible", 1, 60),
            ("mistral", "openai_compatible", 1, 70),
            ("kilo", "openai_compatible", 1, 75),
            ("ovh", "openai_compatible", 1, 76),
            ("huggingface", "openai_compatible", 1, 77),
            ("ollama", "openai_compatible", 1, 78),
            ("llm7", "openai_compatible", 1, 79),
            ("opencode", "openai_compatible", 1, 80),
            ("agnes", "openai_compatible", 1, 81),
            ("reka", "openai_compatible", 1, 82),
            ("siliconflow", "openai_compatible", 1, 83),
            ("bazaarlink", "openai_compatible", 1, 84),
            ("ainative", "openai_compatible", 1, 85),
            ("aion", "openai_compatible", 1, 86),
            ("requesty", "openai_compatible", 1, 87),
            ("nara", "openai_compatible", 1, 88),
            ("sealion", "openai_compatible", 1, 89),
            ("orcarouter", "openai_compatible", 1, 90),
            ("unorouter", "openai_compatible", 1, 91),
            ("qianfan", "openai_compatible", 1, 92),
            ("volcengine", "openai_compatible", 1, 93),
            ("longcat", "openai_compatible", 1, 94),
            ("xfyun", "openai_compatible", 1, 95),
            ("routeway", "openai_compatible", 1, 96),
            ("navy", "openai_compatible", 1, 97),
            ("xkiro", "openai_compatible", 1, 98),
            ("cheapllm", "openai_compatible", 1, 99),
            ("tokenreply", "openai_compatible", 1, 100),
            ("radeon", "openai_compatible", 1, 101),
            ("nvidia", "openai_compatible", 1, 102),
            ("openrouter", "openai_compatible", 1, 103),
            ("google", "native_google", 1, 80),
            ("google", "openai_compatible", 1, 90),
            ("unknown", "openai_compatible", 1, 100),
            ("custom", "openai_compatible", 0, 110),
        ]
        for i, (platform, adapter, enabled, priority) in enumerate(rows, 1):
            self.db.execute(
                "INSERT INTO providers (id,name,base_url,model,model_alias,api_key_enc,enabled,priority,platform_id,adapter_type) "
                "VALUES (?,?,?,?,?,?,?,?,?,?)",
                (i, platform, "https://provider.example/v1", "upstream-model", "shared-alias",
                 "cipher", enabled, priority, platform, adapter),
            )

    def tearDown(self):
        self.db.close()

    def test_chat_query_selects_only_implemented_platforms(self):
        rows = self.db.execute(load_chat_provider_query(), ("shared-alias",)).fetchall()
        self.assertEqual([row[0] for row in rows], list(range(1, 8)) + list(range(12, 41)))
        self.assertEqual(tuple(SUPPORTED), tuple(row[8] for row in rows))

    def test_model_catalog_embeddings_and_moderation_share_allowlist(self):
        source = WORKER_ENTRY.read_text(encoding="utf-8")
        expected = "platform_id IN ('custom', 'groq', 'cerebras', 'bai', 'anyapi', 'powertokens', 'mistral', 'kilo', 'ovh', 'huggingface', 'ollama', 'llm7', 'opencode', 'agnes', 'reka', 'siliconflow', 'bazaarlink', 'ainative', 'aion', 'requesty', 'nara', 'sealion', 'orcarouter', 'unorouter', 'qianfan', 'volcengine', 'longcat', 'xfyun', 'routeway', 'navy', 'xkiro', 'cheapllm', 'tokenreply', 'radeon', 'nvidia', 'openrouter')"
        self.assertGreaterEqual(source.count(expected), 5)

    def test_provider_creation_checks_registered_platform_endpoint_and_admin_route(self):
        source = WORKER_ENTRY.read_text(encoding="utf-8")
        self.assertIn('import { DASHBOARD_HTML } from "./dashboard.js";', source)
        self.assertIn('url.pathname === "/admin" || url.pathname === "/admin/"', source)
        self.assertIn("isCanonicalProviderBaseUrl(adapterSelection.value.platformId, normalizedUrl)", source)
        self.assertIn("ensureDefaultKeylessProviders(env)", source)
        self.assertIn('apiKey === "no-key" && isKeylessProvider(provider.platform_id)', source)
        self.assertIn("adapterSelection.value.platformId, adapterSelection.value.configJson", source)

    def test_dashboard_exposes_the_same_six_platform_choices(self):
        source = DASHBOARD.read_text(encoding="utf-8")
        for platform in SUPPORTED[1:]:
            self.assertIn(f'value="{platform}"', source)
        self.assertIn("platform_id:$('pplatform').value", source)
        self.assertIn('id="adminEmail"', source)
        self.assertIn('id="setupCode"', source)
        self.assertIn("api('/api/auth/setup'", source)


if __name__ == "__main__":
    unittest.main(verbosity=2)
