import { DurableObject } from "cloudflare:workers";

/**
 * Experimental per-tenant SQLite Durable Object for the storage comparison.
 * It is not bound or used by the production Worker yet.
 */
function encodeJson(value: unknown): string {
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new TypeError("Value is not JSON-serializable");
  return encoded;
}
export class TenantStoragePrototype extends DurableObject<{}> {
  constructor(ctx: DurableObjectState, env: {}) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS provider_credentials (credential_id TEXT PRIMARY KEY, encrypted_value TEXT NOT NULL, updated_at INTEGER NOT NULL)");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS models (model_id TEXT PRIMARY KEY, provider_id TEXT NOT NULL, config_json TEXT NOT NULL CHECK (json_valid(config_json)), updated_at INTEGER NOT NULL)");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS settings (setting_key TEXT PRIMARY KEY, value_json TEXT NOT NULL CHECK (json_valid(value_json)), updated_at INTEGER NOT NULL)");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS cooldowns (key_id TEXT PRIMARY KEY, cooldown_until INTEGER NOT NULL, updated_at INTEGER NOT NULL)");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS request_logs (request_id TEXT PRIMARY KEY, model_id TEXT NOT NULL, provider_id TEXT, status_code INTEGER NOT NULL, duration_ms INTEGER NOT NULL, created_at INTEGER NOT NULL)");
    ctx.storage.sql.exec("CREATE INDEX IF NOT EXISTS idx_logs_created ON request_logs(created_at DESC)");
  }

  /** Three related writes committed in one synchronous SQLite transaction. */
  async putBundle(credentialId: string, encryptedValue: string, modelId: string, providerId: string, config: unknown, settingKey: string, settingValue: unknown, updatedAt: number): Promise<void> {
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(`INSERT INTO provider_credentials (credential_id, encrypted_value, updated_at) VALUES (?, ?, ?) ON CONFLICT(credential_id) DO UPDATE SET encrypted_value = excluded.encrypted_value, updated_at = excluded.updated_at`, credentialId, encryptedValue, updatedAt);
      this.ctx.storage.sql.exec(`INSERT INTO models (model_id, provider_id, config_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(model_id) DO UPDATE SET provider_id = excluded.provider_id, config_json = excluded.config_json, updated_at = excluded.updated_at`, modelId, providerId, encodeJson(config), updatedAt);
      this.ctx.storage.sql.exec(`INSERT INTO settings (setting_key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(setting_key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`, settingKey, encodeJson(settingValue), updatedAt);
    });
  }
  async putCredential(id: string, encryptedValue: string, updatedAt: number): Promise<void> {
    this.ctx.storage.sql.exec(`
      INSERT INTO provider_credentials (credential_id, encrypted_value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(credential_id) DO UPDATE SET encrypted_value = excluded.encrypted_value, updated_at = excluded.updated_at
    `, id, encryptedValue, updatedAt);
  }

  async getCredential(id: string): Promise<{ id: string; encryptedValue: string; updatedAt: number } | null> {
    const row = this.ctx.storage.sql.exec<{ credential_id: string; encrypted_value: string; updated_at: number }>(
      "SELECT credential_id, encrypted_value, updated_at FROM provider_credentials WHERE credential_id = ?", id
    ).toArray()[0];
    return row ? { id: row.credential_id, encryptedValue: row.encrypted_value, updatedAt: row.updated_at } : null;
  }

  async putModel(id: string, providerId: string, config: unknown, updatedAt: number): Promise<void> {
    this.ctx.storage.sql.exec(`
      INSERT INTO models (model_id, provider_id, config_json, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(model_id) DO UPDATE SET provider_id = excluded.provider_id, config_json = excluded.config_json, updated_at = excluded.updated_at
    `, id, providerId, encodeJson(config), updatedAt);
  }

  async getModel(id: string): Promise<{ id: string; providerId: string; config: unknown; updatedAt: number } | null> {
    const row = this.ctx.storage.sql.exec<{ model_id: string; provider_id: string; config_json: string; updated_at: number }>(
      "SELECT model_id, provider_id, config_json, updated_at FROM models WHERE model_id = ?", id
    ).toArray()[0];
    return row ? { id: row.model_id, providerId: row.provider_id, config: JSON.parse(row.config_json), updatedAt: row.updated_at } : null;
  }

  async putSetting(key: string, value: unknown, updatedAt: number): Promise<void> {
    this.ctx.storage.sql.exec(`
      INSERT INTO settings (setting_key, value_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(setting_key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
    `, key, encodeJson(value), updatedAt);
  }

  async getSetting(key: string): Promise<unknown | null> {
    const row = this.ctx.storage.sql.exec<{ value_json: string }>(
      "SELECT value_json FROM settings WHERE setting_key = ?", key
    ).toArray()[0];
    return row ? JSON.parse(row.value_json) as unknown : null;
  }

  /** Proves transactionSync rolls back the first write when a later constraint fails. */
  async verifyAtomicRollback(id: string, now: number): Promise<boolean> {
    try {
      this.ctx.storage.transactionSync(() => {
        this.ctx.storage.sql.exec("INSERT INTO provider_credentials (credential_id, encrypted_value, updated_at) VALUES (?, ?, ?)", id, "dummy-ciphertext", now);
        this.ctx.storage.sql.exec("INSERT INTO models (model_id, provider_id, config_json, updated_at) VALUES (?, ?, ?, ?)", `rollback-${id}`, id, "not-json", now);
      });
    } catch {
      return (await this.getCredential(id)) === null;
    }
    return false;
  }
  /** A single SQL statement makes the cooldown claim atomic within this tenant object. */
  async claimCooldown(keyId: string, now: number, until: number): Promise<boolean> {
    const rows = this.ctx.storage.sql.exec<{ key_id: string }>(`
      INSERT INTO cooldowns (key_id, cooldown_until, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key_id) DO UPDATE SET cooldown_until = excluded.cooldown_until, updated_at = excluded.updated_at
      WHERE cooldowns.cooldown_until <= excluded.updated_at
      RETURNING key_id
    `, keyId, until, now).toArray();
    return rows.length > 0;
  }

  async countRequestLogs(requestId: string): Promise<number> {
    const row = this.ctx.storage.sql.exec<{ count: number }>(
      "SELECT COUNT(*) AS count FROM request_logs WHERE request_id = ?", requestId
    ).toArray()[0];
    return row?.count ?? 0;
  }
  /** Call after the provider stream completes; the DO is not held across network I/O. */
  async recordRequestLog(log: { requestId: string; modelId: string; providerId: string | null; statusCode: number; durationMs: number; createdAt: number }): Promise<void> {
    this.ctx.storage.sql.exec(`
      INSERT INTO request_logs (request_id, model_id, provider_id, status_code, duration_ms, created_at)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(request_id) DO NOTHING
    `, log.requestId, log.modelId, log.providerId, log.statusCode, log.durationMs, log.createdAt);
  }
}
