/**
 * Experimental D1 repository used only by the storage architecture comparison.
 * It is deliberately not imported by the production Worker entry point.
 */
export interface PrototypeCredential { id: string; encryptedValue: string; updatedAt: number }
export interface PrototypeModel { id: string; providerId: string; config: unknown; updatedAt: number }
export interface PrototypeRequestLog {
  requestId: string; modelId: string; providerId: string | null;
  statusCode: number; durationMs: number; createdAt: number;
}

function encodeJson(value: unknown): string {
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new TypeError("Value is not JSON-serializable");
  return encoded;
}
export class D1StoragePrototype {
  constructor(private readonly db: D1Database) {}

  /** Three related writes committed atomically by D1.batch(). */
  async putBundle(tenantId: string, credential: PrototypeCredential, model: PrototypeModel, settingKey: string, settingValue: unknown, updatedAt: number): Promise<void> {
    await this.db.batch([
      this.db.prepare(`INSERT INTO prototype_provider_credentials (tenant_id, credential_id, encrypted_value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(tenant_id, credential_id) DO UPDATE SET encrypted_value = excluded.encrypted_value, updated_at = excluded.updated_at`).bind(tenantId, credential.id, credential.encryptedValue, credential.updatedAt),
      this.db.prepare(`INSERT INTO prototype_models (tenant_id, model_id, provider_id, config_json, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(tenant_id, model_id) DO UPDATE SET provider_id = excluded.provider_id, config_json = excluded.config_json, updated_at = excluded.updated_at`).bind(tenantId, model.id, model.providerId, encodeJson(model.config), model.updatedAt),
      this.db.prepare(`INSERT INTO prototype_settings (tenant_id, setting_key, value_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(tenant_id, setting_key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`).bind(tenantId, settingKey, encodeJson(settingValue), updatedAt),
    ]);
  }
  async putCredential(tenantId: string, value: PrototypeCredential): Promise<void> {
    await this.db.prepare(`
      INSERT INTO prototype_provider_credentials (tenant_id, credential_id, encrypted_value, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(tenant_id, credential_id) DO UPDATE SET
        encrypted_value = excluded.encrypted_value, updated_at = excluded.updated_at
    `).bind(tenantId, value.id, value.encryptedValue, value.updatedAt).run();
  }

  async getCredential(tenantId: string, id: string): Promise<PrototypeCredential | null> {
    const row = await this.db.prepare(`
      SELECT credential_id, encrypted_value, updated_at
      FROM prototype_provider_credentials WHERE tenant_id = ? AND credential_id = ?
    `).bind(tenantId, id).first<{ credential_id: string; encrypted_value: string; updated_at: number }>();
    return row ? { id: row.credential_id, encryptedValue: row.encrypted_value, updatedAt: row.updated_at } : null;
  }

  async putModel(tenantId: string, model: PrototypeModel): Promise<void> {
    await this.db.prepare(`
      INSERT INTO prototype_models (tenant_id, model_id, provider_id, config_json, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(tenant_id, model_id) DO UPDATE SET
        provider_id = excluded.provider_id, config_json = excluded.config_json, updated_at = excluded.updated_at
    `).bind(tenantId, model.id, model.providerId, encodeJson(model.config), model.updatedAt).run();
  }

  async getModel(tenantId: string, id: string): Promise<PrototypeModel | null> {
    const row = await this.db.prepare(`
      SELECT model_id, provider_id, config_json, updated_at FROM prototype_models
      WHERE tenant_id = ? AND model_id = ?
    `).bind(tenantId, id).first<{ model_id: string; provider_id: string; config_json: string; updated_at: number }>();
    return row ? { id: row.model_id, providerId: row.provider_id, config: JSON.parse(row.config_json), updatedAt: row.updated_at } : null;
  }

  async putSetting(tenantId: string, key: string, value: unknown, updatedAt: number): Promise<void> {
    await this.db.prepare(`
      INSERT INTO prototype_settings (tenant_id, setting_key, value_json, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(tenant_id, setting_key) DO UPDATE SET
        value_json = excluded.value_json, updated_at = excluded.updated_at
    `).bind(tenantId, key, encodeJson(value), updatedAt).run();
  }

  async getSetting<T>(tenantId: string, key: string): Promise<T | null> {
    const row = await this.db.prepare(
      "SELECT value_json FROM prototype_settings WHERE tenant_id = ? AND setting_key = ?"
    ).bind(tenantId, key).first<{ value_json: string }>();
    return row ? JSON.parse(row.value_json) as T : null;
  }

  /**
   * Deliberately violate the model JSON CHECK after a credential insert.
   * A false result means the batch rolled back the earlier credential write.
   */
  async verifyAtomicRollback(tenantId: string, id: string, now: number): Promise<boolean> {
    try {
      await this.db.batch([
        this.db.prepare("INSERT INTO prototype_provider_credentials (tenant_id, credential_id, encrypted_value, updated_at) VALUES (?, ?, ?, ?)").bind(tenantId, id, "dummy-ciphertext", now),
        this.db.prepare("INSERT INTO prototype_models (tenant_id, model_id, provider_id, config_json, updated_at) VALUES (?, ?, ?, ?, ?)").bind(tenantId, `rollback-${id}`, id, "not-json", now),
      ]);
    } catch {
      return (await this.getCredential(tenantId, id)) === null;
    }
    return false;
  }
  /** Atomic single-statement claim; false means another request owns the cooldown. */
  async claimCooldown(tenantId: string, keyId: string, now: number, until: number): Promise<boolean> {
    const row = await this.db.prepare(`
      INSERT INTO prototype_cooldowns (tenant_id, key_id, cooldown_until, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(tenant_id, key_id) DO UPDATE SET
        cooldown_until = excluded.cooldown_until, updated_at = excluded.updated_at
      WHERE prototype_cooldowns.cooldown_until <= excluded.updated_at
      RETURNING key_id
    `).bind(tenantId, keyId, until, now).first<{ key_id: string }>();
    return !!row;
  }

  async countRequestLogs(tenantId: string, requestId: string): Promise<number> {
    const row = await this.db.prepare(
      "SELECT COUNT(*) AS count FROM prototype_request_logs WHERE tenant_id = ? AND request_id = ?"
    ).bind(tenantId, requestId).first<{ count: number }>();
    return row?.count ?? 0;
  }
  /** Call after the provider stream finishes; never keep a DB transaction open during fetch/streaming. */
  async recordRequestLog(tenantId: string, log: PrototypeRequestLog): Promise<void> {
    await this.db.prepare(`
      INSERT INTO prototype_request_logs
        (tenant_id, request_id, model_id, provider_id, status_code, duration_ms, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(tenant_id, request_id) DO NOTHING
    `).bind(tenantId, log.requestId, log.modelId, log.providerId, log.statusCode, log.durationMs, log.createdAt).run();
  }
}
