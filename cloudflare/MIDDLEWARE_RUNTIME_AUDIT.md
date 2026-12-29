# Express middleware and process-lifecycle compatibility audit

**Sources:** `server/src/app.ts`, `server/src/index.ts`, `server/src/middleware/*`, `server/src/lib/client-context.ts`, `server/src/env.ts`, and `server/src/lib/config.ts`  
**Audit date:** 2026-12-29  
**Status:** static source classification complete for the inspected middleware and boot path. Worker runtime behavior is not yet tested.

## Middleware classification

| Original middleware / behavior | Current implementation assumption | Cloudflare disposition |
|---|---|---|
| Express trust proxy | Uses Express `req.ip` and configured trust chain | Replace with a trusted edge client-IP resolver. Use Cloudflare's trusted client IP signal; do not trust arbitrary caller-supplied X-Forwarded-For values. |
| Helmet CSP/security headers | Sets CSP, COOP, Origin-Agent-Cluster and related headers with request-dependent secure-context logic | Reuse the policy intent, but author Fetch Response header middleware or verify the Express bridge behavior. Test CSP against the original Vite inline bootstrap and asset paths. |
| CORS | Express CORS callback allowlists local dev origins and configured dashboard origins | Reuse allowlist policy with a Fetch-compatible implementation. Hosted same-origin requests should not require permissive wildcard CORS. |
| express.json | Parses requests into memory with a larger configured limit for inference paths and 10 MB elsewhere | Do not assume equivalent memory behavior in Workers. Add explicit streaming/body-size enforcement and test large vision/tool payloads under Worker memory limits. |
| clientContextMiddleware | Stores IP/User-Agent in Node AsyncLocalStorage for downstream request logging | Replace with explicit request-scoped context or a verified supported mechanism. Use trusted Worker request metadata; never read `req.socket.remoteAddress` in the Worker path. |
| Proxy/admin rate limiters | Each limiter instance owns an in-memory Map keyed by IP | Replace with shared durable rate limiting. Per-isolate Maps are not globally consistent and reset when isolates are evicted. Preserve response headers and 429 error shape. |
| requireAuth | Reads Bearer or x-dashboard-token, then validates session via synchronous DB service | Preserve bearer/error contract but move session lookup to async repository and durable session storage. |
| Error handler | Express error middleware, checks `res.headersSent`, process.env and req.path, logs request failures | Implement Fetch-native error boundary. Preserve status, JSON error envelope, inference-specific 413 behavior, redaction and stream-safe handling. |
| compression | Express compression mounted after API routes and before static files; inference SSE streams are intentionally not compressed/buffered by it | Use Workers Static Assets for static compression/caching. Do not wrap provider SSE in a buffering compression transform. |
| express.static + SPA fallback | Serves `client/dist` from local filesystem and returns index.html for non-API paths | Replaced by Workers Static Assets and SPA fallback config; already represented in the Worker shell. |
| dotenv / env loading | `server/src/env.ts` reads a local .env path through dotenv | Do not bundle dotenv or filesystem paths into Worker. Use Worker bindings/secrets and an explicit typed Env adapter. |
| Config loading | `loadConfig()` reads process.env and contains Node host/port/dbPath/clientDist settings | Split portable config parsing from Node process config. Worker-specific settings come from Env bindings; omit host/port/local filesystem options. |

## Database initialization boundary

The original `server/src/index.ts` is the Node process entrypoint. It loads dotenv, starts process safety handling, constructs the Node scheduler, restores filesystem backups, calls `initDb()`, applies declarative configuration, loads persisted cache, restores proxy settings, constructs the Express app, opens a listening socket and starts background jobs after the socket is ready.

The `createApp()` function in `server/src/app.ts` builds middleware and mounts routers but does not call `initDb()` or start the process scheduler. The Cloudflare Worker entrypoint is separately maintained and does not import the original route tree. The isolated Express bridge spike also avoids importing the original app/DB bootstrap.

**Conclusion:** synchronous DB initialization is currently outside the Express bridge probe and outside the production Worker entrypoint. This isolation is intentional; importing `server/src/index.ts` or the original route tree into the Worker would reintroduce Node startup and database side effects.

## Node process lifecycle inventory

The Node entrypoint owns the following boot/process tasks:

- Log redaction installed at module load, before other startup logging.
- Config/env drift and routing override drift warnings.
- Process safety net for unhandled provider socket errors.
- NodeScheduler construction and lifecycle.
- Filesystem backup restore before DB initialization.
- DB initialization and synchronous migrations.
- Declarative config application.
- Persistent response-cache preload.
- Expired cooldown cleanup at boot.
- First-run setup code generation.
- Proxy settings restore from DB.
- HTTP server listen, keep-alive tuning and IPv4 fallback.
- Scheduled health checks, catalog sync, cooldown probing, DB backup pump, backup scheduler and custom model sync.
- Post-sleep wake detection, proxy dispatcher flush and forced provider re-probe.
- Process exit/error handling.

Workers do not provide a permanent process with a guaranteed startup callback or long-lived timers. These responsibilities must be split by trigger:
- Request-path work runs inside the Worker request lifecycle.
- Periodic work moves to Cron Triggers and/or Queues.
- Durable per-tenant/per-key coordination moves to D1 or Durable Objects.
- Backup restore/export moves to R2 plus a tested import/restore process.
- Local machine wake detection, process safety net, local updater and local proxy dispatcher recovery remain desktop/local-only or require a companion agent.

## Runtime compatibility tests still required

- [ ] Test Helmet/CSP, CORS, JSON body limits and error responses through the actual Worker/Express bridge.
- [ ] Test streaming response headers, first byte, mid-stream cancellation and client disconnect behavior.
- [ ] Test global rate-limit consistency across concurrent isolates and restarts.
- [ ] Test client IP extraction against direct requests and trusted Cloudflare proxy headers.
- [ ] Test auth/session lookup with the selected async storage repository.
- [ ] Verify Worker static asset caching and SPA fallback for every route class.
- [ ] Test Cron/Queue replacements for every original scheduled job, including duplicate delivery and retry behavior.

## Important non-equivalences

- An Express HTTP bridge does not make better-sqlite3, local files, child processes, Node sockets or process timers available in the Worker runtime.
- Node compatibility does not make an in-memory Map a shared rate limiter.
- A request-scoped async context helper does not solve the trusted client-IP problem.
- Static asset serving is already separated from the Node app in the Cloudflare shell, but original API routes remain incomplete.
- A Worker that can return `/health` is not evidence that the original app bootstrap or scheduled jobs have been ported.
