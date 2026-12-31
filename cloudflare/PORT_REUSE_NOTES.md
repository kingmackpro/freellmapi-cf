# Reuse-first porting notes

**Working branch:** `port-reuse-adaptation`
**Base:** `cloudflare/worker-validation`
**Deployment policy:** this branch is for source changes and validation only. Do not deploy it to the existing Cloudflare Worker or change the Workers Builds production branch.

## Porting rule

Prefer this order:

1. Reuse upstream implementation when it is runtime-independent.
2. Adapt only the dependency boundary (database, fetch, crypto, storage, timers, process/runtime).
3. Rebuild a feature only when its upstream implementation cannot reasonably run on Workers.

The React client is already the original client workspace and should remain the source of truth. Avoid replacing existing components with parallel dashboard implementations.

## Initial source comparison

| Area | Upstream source | Worker state | Decision |
|---|---|---|---|
| Frontend | `client/` | Same workspace/build | Reuse; no frontend rewrite |
| Shared contracts | `shared/types.ts` | Some Worker-local types | Import/reuse shared contracts where compatible |
| Quota observation | `server/src/services/provider-quota.ts` | `cloudflare/worker/src/provider-quota.ts` | Port algorithms and preserve Worker D1 storage boundary |
| Provider adapters | `server/src/providers/*` | Generic and selected dedicated adapters | Reuse compatible provider logic; adapt fetch/stream/runtime dependencies |
| Database | `server/src/db/*` (SQLite) | D1 | Keep SQL/service semantics where compatible; adapt transaction and query APIs |
| HTTP routes | Express routers | Worker fetch router | Port handlers/contracts, not the Express server bootstrap |
| Filesystem/process | Node APIs | Not available in Worker runtime | Replace only these boundaries; keep unsupported desktop/local features out of hosted Worker |

## First port: provider quota

Compared upstream `server/src/services/provider-quota.ts` with the Worker quota module.

Changes started on this branch:

- Added the upstream provider quota-pool mapping, including shared account/free pools and model-specific fallbacks.
- Changed quota snapshots to use the inferred pool rather than always forcing `<platform>::account`.
- Ported parsing of compound duration reset headers such as `2m59.56s`, in addition to numeric timestamps and ISO timestamps.
- Added focused tests for shared pool selection, free-vs-paid pool separation, compound reset parsing, and invalid reset values.

Still not ported:

- Upstream observation identity includes key ID, account ID, model, endpoint and origin; current Worker schema primarily keys snapshots by provider row ID.
- Append-only observations include richer metadata and raw response context.
- Confidence precedence and coherent snapshot update rules.
- Key-level headroom calculations and invalidation cache.
- Quota observation hooks in each provider adapter and validation/probe endpoint.
- Provider-specific quota API endpoints, where supported.

Do not claim quota parity until these are implemented and tested.

## Validation and deployment guardrails

- Run Worker typecheck and the focused quota test before considering this first port complete.
- Inspect D1 migration compatibility before changing quota schema.
- Never apply migrations or deploy this branch to the existing Worker.
- Keep deployment and live D1 verification on the existing configured branch only.
