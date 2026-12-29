# Storage architecture prototype

**Status: experimental only.** These files are isolated from the production Worker and production D1 migrations. No production binding is changed and no remote database migration is run.

## Goal

Compare the same persistence contract on D1 and SQLite-backed Durable Objects before selecting the primary storage architecture for the Cloudflare port.

## Operations represented

| Operation | D1 implementation | Durable Object implementation |
|---|---|---|
| Encrypted provider credential metadata | `D1StoragePrototype.putCredential/getCredential` | `TenantStoragePrototype.putCredential/getCredential` |
| Model metadata/config | `putModel/getModel` | `putModel/getModel` |
| Settings | `putSetting/getSetting` | `putSetting/getSetting` |
| Atomic cooldown claim | Single conditional UPSERT with `RETURNING` | Same conditional UPSERT inside one tenant object |
| Idempotent request log | Unique request ID + `ON CONFLICT DO NOTHING` | Same unique request ID behavior inside the tenant object |

The credential value in this harness is a dummy ciphertext string. Do not use real provider credentials in the prototype.

## Why both options remain open

### D1

- One relational database can hold the whole installation's keys, models, settings, cooldowns and logs.
- D1's `batch()` runs statements in order in one managed transaction; application code must not issue explicit `BEGIN`/`COMMIT` statements.
- Every repository call is asynchronous, which is the major difference from the original synchronous `Db` abstraction.
- Tenant identity is part of every prototype table's primary key. A real hosted multi-tenant service must derive tenant identity from authenticated server-side identity, never trust a caller-supplied tenant ID.

### SQLite-backed Durable Objects

- Each object's SQLite database is private to that object; the Worker must deterministically route a tenant/installation to its own object.
- Synchronous SQL and per-object transaction isolation are attractive for porting existing SQLite-oriented logic.
- A single installation object would serialize its storage operations. That may be acceptable for some workloads but needs load tests; it is not a reason to put provider network streaming inside the object.
- The prototype uses one object per tenant/installation name. It must not become a single global object shared by every customer.

## Local experiment

First run the local SQLite SQL-semantics check (Python 3 standard library; this is not a D1/DO runtime test):

```sh
python3 prototypes/storage/sqlite-smoke-test.py
```

From `cloudflare/worker`:

```sh
npm run storage:prototype:migrate:local
npm run storage:prototype:dev
```

Use the local Worker endpoint:

```sh
curl -sS http://localhost:8787/health
curl -sS -X POST http://localhost:8787/compare -H 'content-type: application/json' -d '{"backend":"d1","tenantId":"local-test","operation":"roundtrip"}'
curl -sS -X POST http://localhost:8787/compare -H 'content-type: application/json' -d '{"backend":"do","tenantId":"local-test","operation":"roundtrip"}'
curl -sS -X POST http://localhost:8787/compare -H 'content-type: application/json' -d '{"backend":"d1","tenantId":"local-test","operation":"cooldown-race","concurrency":40}'
curl -sS -X POST http://localhost:8787/compare -H 'content-type: application/json' -d '{"backend":"do","tenantId":"local-test","operation":"cooldown-race","concurrency":40}'
```

The cooldown race should report exactly one winner per generated key ID. Run each backend repeatedly and record the distribution rather than comparing one timing sample.

## What this prototype does not prove

- It is not a benchmark of production latency, throughput, billing or limits.
- It does not validate the complete FreeLLMAPI schema or migration history.
- It does not test transaction contention across all application features.
- The request-log sample models an insert after a provider operation. Production inference must perform provider fetch/streaming outside database transactions and persist usage/logs after completion or through a separately designed durable event path.
- It does not include backup/restore, import/export, encryption-key rotation, or tenant lifecycle management.
- It has not been run in this environment; typecheck and local Wrangler execution remain pending.

## Decision gate

Do not select D1 or Durable Objects until both prototypes pass the same local tests and the following evidence is recorded:

1. Key/model/settings round-trip correctness and tenant isolation.
2. Exactly one winner under concurrent cooldown claims.
3. Idempotent request-log insertion and bounded pagination behavior.
4. No database transaction or Durable Object concurrency lock held while awaiting provider network I/O.
5. Measured latency and throughput for realistic read/write mixes, including a hot tenant.
6. Recovery/backup strategy, migration complexity and operational cost.

Current decision: **OPEN**. D1 remains the likely default for the global relational catalog; Durable Objects remain a candidate for strongly coordinated per-tenant/per-key state if tests justify the extra boundary.
## Additional correctness probes

The harness also exposes `operation: "atomic-rollback"`. It deliberately writes a credential row, then violates a JSON validity constraint on a model row. Both backends should return `rolledBack: true`, proving the earlier write did not persist.

Example:

```sh
curl -sS -X POST http://localhost:8787/compare -H 'content-type: application/json' -d '{"backend":"d1","tenantId":"local-test","operation":"atomic-rollback"}'
curl -sS -X POST http://localhost:8787/compare -H 'content-type: application/json' -d '{"backend":"do","tenantId":"local-test","operation":"atomic-rollback"}'
```

D1 implements the atomic bundle with `DB.batch()`. The Durable Object uses `ctx.storage.transactionSync()` around synchronous SQL statements. Both are based on the current Cloudflare storage APIs; neither implementation should await provider network I/O inside the transaction.

## Expected results

- `roundtrip`: `roundtrip: true`, `tenantIsolation: true`, `idempotentLogRows: 1`, and `cooldownClaimed: true`.
- `atomic-rollback`: `rolledBack: true`.
- `cooldown-race` with concurrency 40: `winners: 1`.

The prototype Worker rejects non-local hostnames. It is not intended to be deployed or exposed publicly.

## Evidence log

| Check | D1 | SQLite Durable Object |
|---|---|---|
| Local Python SQLite SQL-semantics smoke test | PASS (4 tests) | SQL patterns only; not a DO runtime test |
| Wrangler round-trip + tenant isolation | PENDING | PENDING |
| Atomic rollback | PENDING | PENDING |
| 40-way cooldown race | PENDING | PENDING |
| Idempotent request log | PENDING | PENDING |
| Performance samples | PENDING | PENDING |

### SQL semantics smoke check (not a Workers runtime test)

A local Python SQLite 3.46.1 check exercised the cooldown conditional UPSERT, the JSON constraint rollback sequence, and duplicate request-log insertion. Results: first cooldown claim succeeded, duplicate claim returned no row, rollback left no credential row, and duplicate log inserts left one row. This verifies the SQL patterns against SQLite semantics only; it does **not** prove D1 batch behavior, Durable Object RPC, Wrangler configuration, or Worker type correctness.
