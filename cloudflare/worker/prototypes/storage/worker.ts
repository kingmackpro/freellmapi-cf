import { D1StoragePrototype } from "./d1-repository";
import { TenantStoragePrototype } from "./durable-object";

interface Env {
  DB: D1Database;
  TENANT_STORAGE: DurableObjectNamespace<TenantStoragePrototype>;
}

function json(value: unknown, status = 200): Response {
  return Response.json(value, { status, headers: { "cache-control": "no-store" } });
}

function tenantFrom(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const tenant = value.trim();
  return tenant.length > 0 && tenant.length <= 128 ? tenant : null;
}

export { TenantStoragePrototype };

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (!["localhost", "127.0.0.1", "::1"].includes(url.hostname)) {
      return json({ error: "The storage comparison harness is local-development only." }, 403);
    }
    if (url.pathname === "/health") return json({ ok: true, prototype: "storage-comparison" });
    if (request.method !== "POST" || url.pathname !== "/compare") {
      return json({ error: "POST /compare expected" }, 404);
    }

    let input: { backend?: unknown; tenantId?: unknown; operation?: unknown; concurrency?: unknown };
    try { input = await request.json() as typeof input; }
    catch { return json({ error: "Invalid JSON" }, 400); }
    const tenantId = tenantFrom(input.tenantId);
    if (!tenantId) return json({ error: "tenantId must be 1-128 characters" }, 400);
    if (input.backend !== "d1" && input.backend !== "do") return json({ error: "backend must be d1 or do" }, 400);
    const operation = input.operation ?? "roundtrip";
    if (operation !== "roundtrip" && operation !== "cooldown-race" && operation !== "atomic-rollback") {
      return json({ error: "operation must be roundtrip, cooldown-race, or atomic-rollback" }, 400);
    }
    const started = performance.now();
    const now = Date.now();
    const suffix = crypto.randomUUID();
    const credentialId = `credential-${suffix}`;
    const modelId = `model-${suffix}`;
    const requestId = `request-${suffix}`;

    if (input.backend === "d1") {
      const store = new D1StoragePrototype(env.DB);
      if (operation === "atomic-rollback") {
        const rolledBack = await store.verifyAtomicRollback(tenantId, "rollback-" + suffix, now);
        return json({ backend: "d1", operation, rolledBack, durationMs: performance.now() - started });
      }
      if (operation === "cooldown-race") {
        const count = Number.isInteger(input.concurrency) ? Math.min(100, Math.max(1, Number(input.concurrency))) : 20;
        const claims = await Promise.all(Array.from({ length: count }, () =>
          store.claimCooldown(tenantId, `race-${suffix}`, now, now + 30_000)
        ));
        return json({ backend: "d1", operation, attempts: count, winners: claims.filter(Boolean).length, durationMs: performance.now() - started });
      }
      await store.putBundle(tenantId,
        { id: credentialId, encryptedValue: "prototype-ciphertext-only", updatedAt: now },
        { id: modelId, providerId: credentialId, config: { enabled: true, supportsStreaming: true }, updatedAt: now },
        "prototype.mode", { value: "comparison" }, now
      );
      const claimed = await store.claimCooldown(tenantId, credentialId, now, now + 30_000);
      await store.recordRequestLog(tenantId, { requestId, modelId, providerId: credentialId, statusCode: 200, durationMs: Math.round(performance.now() - started), createdAt: Date.now() });
      const otherTenant = new D1StoragePrototype(env.DB);
      const [credential, model, setting, foreignCredential] = await Promise.all([
        store.getCredential(tenantId, credentialId), store.getModel(tenantId, modelId), store.getSetting(tenantId, "prototype.mode"),
        otherTenant.getCredential(`${tenantId}-other`, credentialId)
      ]);
      await store.recordRequestLog(tenantId, { requestId, modelId, providerId: credentialId, statusCode: 200, durationMs: Math.round(performance.now() - started), createdAt: Date.now() });
      const requestLogRows = await store.countRequestLogs(tenantId, requestId);
      return json({ backend: "d1", operation, roundtrip: !!credential && !!model && !!setting, tenantIsolation: foreignCredential === null, idempotentLogRows: requestLogRows, cooldownClaimed: claimed, durationMs: performance.now() - started });
    }

    const id = env.TENANT_STORAGE.idFromName(tenantId);
    const store = env.TENANT_STORAGE.get(id);
    if (operation === "atomic-rollback") {
      const rolledBack = await store.verifyAtomicRollback("rollback-" + suffix, now);
      return json({ backend: "do", operation, rolledBack, durationMs: performance.now() - started });
    }
    if (operation === "cooldown-race") {
      const count = Number.isInteger(input.concurrency) ? Math.min(100, Math.max(1, Number(input.concurrency))) : 20;
      const claims = await Promise.all(Array.from({ length: count }, () =>
        store.claimCooldown(`race-${suffix}`, now, now + 30_000)
      ));
      return json({ backend: "do", operation, attempts: count, winners: claims.filter(Boolean).length, durationMs: performance.now() - started });
    }
    await store.putBundle(credentialId, "prototype-ciphertext-only", modelId, credentialId,
      { enabled: true, supportsStreaming: true }, "prototype.mode", { value: "comparison" }, now);
    const claimed = await store.claimCooldown(credentialId, now, now + 30_000);
    await store.recordRequestLog({ requestId, modelId, providerId: credentialId, statusCode: 200, durationMs: Math.round(performance.now() - started), createdAt: Date.now() });
    const otherStore = env.TENANT_STORAGE.get(env.TENANT_STORAGE.idFromName(`${tenantId}-other`));
    const [credential, model, setting, foreignCredential] = await Promise.all([
      store.getCredential(credentialId), store.getModel(modelId), store.getSetting("prototype.mode"), otherStore.getCredential(credentialId)
    ]);
    await store.recordRequestLog({ requestId, modelId, providerId: credentialId, statusCode: 200, durationMs: Math.round(performance.now() - started), createdAt: Date.now() });
    const requestLogRows = await store.countRequestLogs(requestId);
    return json({ backend: "do", operation, roundtrip: !!credential && !!model && !!setting, tenantIsolation: foreignCredential === null, idempotentLogRows: requestLogRows, cooldownClaimed: claimed, durationMs: performance.now() - started });
  },
} satisfies ExportedHandler<Env>;
