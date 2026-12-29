# Provider transport runtime audit

**Audit date:** 2026-12-29  
**Sources:** `server/src/providers/index.ts`, `server/src/providers/base.ts`, `server/src/providers/openai-compat.ts`, `server/src/lib/proxy.ts`, `server/src/lib/url-guard.ts`, `server/src/lib/client-context.ts`, `server/src/lib/attempt-trace.ts`.

**Evidence boundary:** Source inspection only. No Worker bundling, typecheck, proxy relay, SSRF test, or streaming runtime test has been run.

## Fresh registry count

The current `providers/index.ts` snapshot contains **83 `register(...)` call sites**. This is a count of source registration calls, not a claim of 83 unique platform IDs: the registry is a `Map<Platform, BaseProvider>`, some registrations are constructed from provider-specific classes whose platform is declared in their module, and later registrations for the same platform would replace earlier ones. The older 44-registration table in `PROVIDER_TRANSPORT_INVENTORY.md` is therefore stale and should be treated as a historical snapshot until the effective map is resolved from class platform values.

The current registry imports substantially more dedicated provider classes than the earlier 10-class audit: search, decision, speech, transcription, voice, image, specialist and gateway providers now share the same registry. Provider parity must be measured by effective platform plus API modality, not by counting only chat adapters.

## Shared call path

`BaseProvider.fetchWithTimeout()` routes requests through `proxyFetch()`. The direct no-proxy path ultimately uses standard Fetch, but proxy modes branch into Node-specific transport implementations. `OpenAICompatProvider` also imports `node:crypto` for a synchronous SHA-256-derived user tag and reads `process.env.NOUS_USER_TAG`.

### Runtime-sensitive dependencies

| Source | Current dependency/behavior | Worker treatment |
|---|---|---|
| `lib/proxy.ts` | `node:http`, `node:https`, `node:child_process.execFileSync` | HTTP sockets and child processes are not a Worker transport. Keep desktop/system proxy discovery local-only. |
| `lib/proxy.ts` | `undici.ProxyAgent`, `socks-proxy-agent`, `http.request` SOCKS fallback | Replace with a supported authenticated egress relay or explicitly disable the mode in hosted Workers. Node agents are not a drop-in Worker API. |
| `lib/proxy.ts` | `AsyncLocalStorage` for per-key proxy and model egress | Prefer explicit request transport context. If retaining ALS under `nodejs_compat`, prove isolation under concurrent requests and streaming. |
| `lib/proxy.ts` | `execFileSync('scutil')` and `execFileSync('gsettings')` | Local OS proxy discovery only; not applicable to Cloudflare. |
| `lib/proxy.ts` | Undici global dispatcher mutation/cache | No Node process-global dispatcher lifecycle in Workers. Use an explicit per-request transport abstraction. |
| `lib/url-guard.ts` | `node:dns` lookup and `node:net` address classification | Cannot be carried over as-is. Worker fetch controls DNS resolution; design a Worker-compatible destination policy or relay-side enforcement. |
| `lib/url-guard.ts` | DNS check then later fetch re-resolves hostname | Existing source documents a DNS-rebinding window. A Worker port must not claim this is solved merely by replacing DNS lookup. |
| `providers/openai-compat.ts` | `node:crypto.createHash` synchronous SHA-256 | Replace with Web Crypto or a deterministic non-secret tag; preserve output format if provider behavior depends on it. |
| `providers/openai-compat.ts` | `process.env.NOUS_USER_TAG` | Worker binding/config access; no ambient process environment. |
| `lib/client-context.ts` | `AsyncLocalStorage`, Express request/response types, process env, request ID generation | Use a Worker request context explicitly passed from entrypoint. Preserve trusted proxy/IP handling and do not trust arbitrary forwarded headers. |
| `lib/attempt-trace.ts` | `AsyncLocalStorage` request attempt trace | Request-scoped trace object should be passed through fallback/provider callbacks or stored in a verified request-local context. |
| `providers/base.ts` | `AbortController`, timers, Web Streams, `TextDecoder` | Web APIs are compatible in principle; test client disconnect, timeout cleanup, stream cancellation and first-byte/stall deadlines. |

## URL and SSRF security boundary

The original URL guard resolves hostnames with Node DNS and classifies loopback, private, link-local and cloud metadata addresses. The source explicitly notes that the actual later fetch resolves DNS again, leaving a DNS-rebinding gap between validation and use.

A hosted implementation must not:
- accept arbitrary user-supplied URLs and assume a one-time DNS check is sufficient;
- rely on Worker DNS resolving to the same address that a separate validation request observed;
- permit redirects to private/metadata targets after validating only the original URL;
- expose a generic relay that can fetch arbitrary URLs.

Required design options to evaluate:
1. Restrict hosted custom endpoints to a clear hostname/port/protocol policy and revalidate redirect targets.
2. Route custom egress through a tightly scoped relay that enforces DNS/IP policy at connection time and authenticates each caller.
3. Keep local/private-network endpoints available only through an explicitly installed local companion with user-configured trust.

The original proxy code disables automatic redirects for custom provider requests because following a redirect can bypass the target guard. Preserve this rule or provide an equivalent redirect-by-redirect validation mechanism.

## Streaming and timeout invariants

The shared provider base distinguishes:
- header/request timeout before response headers arrive;
- first-byte timeout after dispatch;
- mid-stream inactivity/stall timeout while reading chunks;
- client abort/cancellation;
- terminal/truncated SSE detection.

These are separate controls. A single `AbortSignal.timeout()` around the initial fetch is not enough if the body stream remains open after headers. The Worker implementation must propagate cancellation through both the upstream fetch and the active reader, release reader locks, clear timers, and record a terminal attempt exactly once.

## Recommended Worker transport interface

Define a runtime-neutral transport contract before moving provider classes:

- `fetchProvider(input, init, context)`: direct Worker Fetch by default.
- `context.platform`, `context.requestType`, `context.keyId`: explicit metadata; do not infer from global state.
- `context.proxyPolicy`: one of `direct`, `managed-relay`, or `unsupported`; never a raw Node dispatcher.
- `context.egressPolicy`: per-model direct/proxy selection, validated before dispatch.
- `context.signal`: downstream cancellation signal composed with timeout.
- `context.onResponse`: quota observation hook after headers arrive.
- `context.onStreamEnd`: terminal/truncation/cancellation reporting hook.

Provider adapters should depend only on standard Fetch, Headers, Request/Response, AbortSignal, Web Streams and pure mapping helpers. Keep Node transport behind a separate local-only adapter for the original server/desktop.

## Validation gates

- [x] Build a source-level platform-to-adapter registry manifest for all 124 registrations, including dynamic gateways and specialist registrations; see `cloudflare/PROVIDER_PLATFORM_ADAPTER_MAP.md`.
- [ ] Audit every adapter's transitive imports and identify any remaining Node builtin, Buffer, process, filesystem, timer or socket use.
- [x] Implement the first hosted Worker Fetch transport boundary, route MVP chat inference through it, and add a pull-aware mid-stream inactivity watchdog. Golden adapter request/response fixtures and runtime validation remain open.
- [~] Source-level tests now cover header timeout, stream stall and downstream cancellation/reader cleanup. SSE framing, first-byte behavior, truncation and real Worker runtime behavior remain unverified.
- [~] Add source-level URL allow/deny and redirect tests for the hosted endpoint boundary. DNS-rebinding protection is not fully solved by hostname checks; connection-time egress policy remains a required security gate.
- [ ] Decide whether hosted proxy support is a managed relay or an explicitly unavailable feature.
- [ ] Confirm no provider key, relay credential, or proxy URL is exposed in logs or error messages.

## Source review result

The shared no-proxy Fetch/Web Streams path is the most reusable portion. A first Worker-native transport now enforces HTTPS-only public hostname policy, rejects embedded credentials/query strings/non-standard ports/IP literals/local domains, rejects redirects, applies a response-header deadline, a pull-aware 90-second mid-stream inactivity watchdog, and downstream cancellation with upstream reader cleanup. This is a conservative baseline, not complete SSRF/DNS-rebinding protection; Cloudflare connection-time egress controls or a managed relay are still required for stronger guarantees. The proxy and URL-guard modules remain the principal runtime/security rewrite boundary. Request context and attempt trace are also coupled to process-local AsyncLocalStorage and should be made explicit before porting routing and streaming.
