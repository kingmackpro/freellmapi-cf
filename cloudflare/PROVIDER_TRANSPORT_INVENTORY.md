# Provider adapter and outbound transport inventory

**Sources:** `server/src/providers/index.ts`, provider adapter modules, `server/src/providers/base.ts`, and `server/src/lib/proxy.ts`  
**Audit date:** 2026-12-29  
**Status:** registry and shared transport first-pass reviewed. Individual adapter request/response parity tests and every provider-specific capability are still pending.

## Registry size and adapter families

The first-pass provider table below records a historical 44-registration snapshot and is no longer a complete description of the current source. A corrected complete scan on 2026-12-29 found **124 `register(new Class(...))` call sites** in `server/src/providers/index.ts`. The earlier 83 figure was incomplete because the first parser stopped at nested constructor parentheses. This remains a call-site count, not a verified unique-platform count: the runtime registry is a `Map<Platform, BaseProvider>`, and several adapter classes define their platform internally or are parameterized at construction. The full source-level platform-to-adapter map is now documented in `cloudflare/PROVIDER_PLATFORM_ADAPTER_MAP.md`. The current registry imports a much broader family of dedicated adapters for search, decision, speech, transcription, voice, image, specialist and gateway APIs. Do not use the historical 44-row table as the complete provider scope for the Cloudflare port.

### Historical registered-platform subset (not authoritative)

| Platform | Adapter | Notes visible in registry |
|---|---|---|
| google | GoogleProvider | Native Gemini wire format; 60s registration timeout |
| groq | OpenAICompatProvider | OpenAI-compatible |
| cerebras | OpenAICompatProvider | OpenAI-compatible |
| sail | SailProvider | Responses API background jobs and polling |
| electronhub | ElectronHubProvider | Dedicated provider behavior |
| experiential | ExperientialProvider | Dedicated provider behavior |
| bai | OpenAICompatProvider | OpenAI-compatible |
| anyapi | OpenAICompatProvider | OpenAI-compatible |
| radeon | OpenAICompatProvider | OpenAI-compatible; single tool-call mode and 600s timeout |
| nvidia | OpenAICompatProvider | OpenAI-compatible; single tool-call mode and 180s timeout |
| mistral | OpenAICompatProvider | OpenAI-compatible |
| openrouter | OpenAICompatProvider | OpenAI-compatible with extra headers |
| github | OpenAICompatProvider | OpenAI-compatible GitHub Models endpoint |
| cohere | CohereProvider | Dedicated Cohere adapter |
| cloudflare | CloudflareProvider | Workers AI endpoint; key format is account ID plus token |
| zhipu | ZhipuProvider | Dedicated validation/autodetection behavior |
| huggingface | OpenAICompatProvider | Hugging Face Inference Providers router |
| ollama | OpenAICompatProvider | Ollama Cloud OpenAI-compatible endpoint |
| kilo | OpenAICompatProvider | Keyless anonymous gateway registration |
| pollinations | PollinationsProvider | Dedicated authenticated key-validation path |
| llm7 | OpenAICompatProvider | OpenAI-compatible |
| opencode | OpenAICompatProvider | OpenAI-compatible |
| ovh | OpenAICompatProvider | Keyless anonymous mode in the registry |
| agnes | OpenAICompatProvider | OpenAI-compatible |
| reka | OpenAICompatProvider | OpenAI-compatible |
| siliconflow | OpenAICompatProvider | OpenAI-compatible chat plus media catalog support |
| routeway | OpenAICompatProvider | OpenAI-compatible with browser-style User-Agent |
| bazaarlink | OpenAICompatProvider | OpenAI-compatible |
| ainative | OpenAICompatProvider | OpenAI-compatible |
| aion | OpenAICompatProvider | OpenAI-compatible |
| requesty | OpenAICompatProvider | OpenAI-compatible |
| navy | OpenAICompatProvider | OpenAI-compatible with explicit User-Agent |
| nara | OpenAICompatProvider | OpenAI-compatible |
| sealion | OpenAICompatProvider | OpenAI-compatible |
| orcarouter | OpenAICompatProvider | OpenAI-compatible |
| unorouter | OpenAICompatProvider | OpenAI-compatible |
| xkiro | OpenAICompatProvider | OpenAI-compatible with custom validation URL |
| modelscope | ModelScopeProvider | Dedicated key validation; inherits OpenAI-compatible chat |
| qianfan | OpenAICompatProvider | OpenAI-compatible |
| volcengine | OpenAICompatProvider | OpenAI-compatible |
| longcat | OpenAICompatProvider | OpenAI-compatible |
| xfyun | OpenAICompatProvider | OpenAI-compatible |
| aihorde | AIHordeProvider | Queue-based; no native upstream streaming; special request constraints |
| custom | OpenAICompatProvider | Placeholder; resolved per key using the saved base URL |

The table above is retained as a historical first-pass subset only; it is not the current registry manifest. In particular, the old `github` row is retired and must not be treated as an active adapter. Use `cloudflare/PROVIDER_PLATFORM_ADAPTER_MAP.md` for the complete current source-level mapping. Comments about retired or rejected providers are not active registrations. Model availability and free/premium eligibility are maintained in the hosted catalog and catalog-sync, not as a static list of migration seed rows.

## Shared provider contract

`BaseProvider` defines:
- `chatCompletion`, `streamChatCompletion`, and `validateKey`.
- Shared upstream HTTP error creation with status and parsed retry-after information.
- Timeout composition with client abort signals.
- First-byte and mid-stream inactivity budgets.
- Shared SSE parsing, terminal/truncation detection, and think-tag extraction.
- Per-platform timeout overrides and provider-specific timeout defaults.

`OpenAICompatProvider` adds:
- OpenAI-compatible chat-completions request/response mapping.
- Streaming SSE handling through the base reader.
- Provider-specific headers, model URL and timeout configuration.
- Tool-call normalization/repair and reasoning extraction.
- Upstream error parsing and quota observation hooks.
- Key validation and model discovery behavior, with subclass overrides where a provider's public model endpoint gives false-positive validation.

The shared adapter is not a trivial pass-through. Its error classification, retry-after, cancellation, tool calling, streaming and quota behavior are part of the compatibility contract.

## Dedicated adapter differences

| Adapter | Important behavior to preserve |
|---|---|
| GoogleProvider | Native Gemini request/response/stream protocol, Gemini-specific content sanitization and quota observations |
| CohereProvider | Dedicated Cohere message/tool schema translation and streaming behavior |
| CloudflareProvider | Workers AI-specific request shape, key/account parsing and capability behavior |
| AIHordeProvider | Queue-based inference, long wait behavior, non-streaming upstream normalized into gateway output, tool restrictions and kudos-to-usage synthesis |
| SailProvider | Submits background jobs to a Responses endpoint, polls for completion and translates terminal Responses objects back to chat completions |
| ModelScopeProvider | Inherits OpenAI-compatible chat but overrides key validation because the public models endpoint can return 200 for invalid credentials |
| PollinationsProvider | Inherits OpenAI-compatible chat but validates through authenticated account/key endpoint rather than a public model list |
| ZhipuProvider | Inherits OpenAI-compatible chat and re-probes domestic/global console hosts during key validation |
| ElectronHubProvider | Dedicated request/stream overrides layered over OpenAICompatProvider |
| ExperientialProvider | Dedicated OpenAI-compatible subclass behavior |

Provider-specific capability claims must be confirmed from the adapter implementation and tests; a registry entry alone does not prove every model supports streaming, tools, vision, embeddings or media.

## Outbound transport dependency audit

### Current Node transport

`BaseProvider.fetchWithTimeout()` calls `proxyFetch()`, not bare `fetch()` directly. The shared proxy module imports or uses:
- `node:http` and `node:https`.
- `node:child_process.execFileSync` for local macOS system proxy discovery.
- `node:async_hooks.AsyncLocalStorage` for request-scoped context.
- Dynamic `undici.ProxyAgent` for HTTP/HTTPS proxies.
- `socks-proxy-agent` plus Node HTTP request fallback for SOCKS4/4a/5/5h.
- Per-key proxy dispatcher caches, process-level dispatcher manipulation, proxy bypass logic and optional fetch-relay transport.
- Custom URL/SSRF validation and DNS/loopback/private-address protections.

The normal no-proxy path uses standard `fetch()`, but the proxy-enabled paths are not portable to Workers as written.

### Cloudflare classification

| Existing behavior | Cloudflare treatment |
|---|---|
| Direct outbound Fetch | Reuse standard Worker `fetch` |
| AbortSignal cancellation and timeouts | Reuse Web APIs; test cancellation through upstream response body and SSE iteration |
| SSE parsing and Web Streams | Reuse where provider code is runtime-neutral; avoid Node stream adapters |
| HTTP/HTTPS ProxyAgent dispatcher | Not a drop-in Worker feature; evaluate Cloudflare-supported egress/proxy service or explicit hosted limitation |
| SOCKS proxy via `socks-proxy-agent` and `http.request` | Node socket path cannot be carried over unchanged; requires a separate supported relay or explicit unsupported status |
| macOS `scutil --proxy` detection | Local-desktop-only; no Worker equivalent |
| Process-global Undici dispatcher replacement | No process-global Node dispatcher lifecycle in Workers; redesign per-request transport |
| AsyncLocalStorage | Node compatibility may expose parts of the API, but request context should use explicit parameters or supported request-scoped facilities and be tested |
| Per-key proxy URL cache | Replace with bounded isolate-local cache only if safe; it is an optimization, never source of truth |
| Custom provider URL guard | Preserve validation, and separately enforce safe outbound destination rules at actual dispatch; Worker DNS/network behavior must be tested |
| Fetch relay | Could be a transport option only with authenticated, tightly scoped relay semantics; never expose an open proxy |

### Non-negotiable transport invariants

1. Provider requests must never leak API keys or proxy credentials into logs or error bodies.
2. Custom endpoint SSRF protection must remain effective at dispatch time, not only when a URL is saved.
3. Provider cancellation must abort upstream fetch and stream reads when the downstream client disconnects.
4. Header timeout, first-byte timeout and mid-stream inactivity timeout are distinct semantics; do not collapse them into one deadline.
5. Retry-After and provider-stated retry hints must continue to influence cooldown behavior.
6. Never hold a D1 transaction or Durable Object storage transaction across provider network I/O.
7. Preserve provider-specific validation behavior; a public `/models` endpoint that returns 200 for invalid keys is not a successful credential check.

## Porting work still open

- [ ] Build a provider-by-provider matrix of request shape, response shape, streaming format, tool/vision/media support, auth headers, timeout and validation behavior.
- [ ] Identify every direct Node-only dependency reachable from each adapter, including shared helpers and transitive imports.
- [ ] Extract a runtime-neutral provider transport interface backed by standard Fetch/Web Streams.
- [ ] Add golden request/response/stream fixtures for every dedicated adapter and representative OpenAI-compatible provider.
- [ ] Test retry-after, cancellation, first-byte timeout, mid-stream stall and truncated-stream behavior in Workers.
- [ ] Prototype HTTP proxy, SOCKS relay and custom endpoint SSRF behavior; document any hosted limitation explicitly.

## Source review notes

- The historical 44-registration list was enumerated from an earlier `providers/index.ts` snapshot. The current source has 124 registration call sites; the complete platform-to-adapter map is in `cloudflare/PROVIDER_PLATFORM_ADAPTER_MAP.md`.
- The shared base contract and OpenAI-compatible adapter were inspected.
- All provider modules imported by the active registry were inspected to resolve class-level platform fields, parameterized constructors and adapter inheritance. A source-level identity test was added at `server/src/providers/registry.test.ts`; it has not yet been executed.
- `lib/proxy.ts` and `lib/url-guard.ts` were inspected in detail for Node built-ins, proxy agents, SOCKS socket fallback, DNS resolution/SSRF boundaries, AsyncLocalStorage and process-global dispatcher assumptions.
- Detailed findings and Worker transport boundaries are recorded in `cloudflare/PROVIDER_TRANSPORT_RUNTIME_AUDIT.md`.
- Runtime execution and Worker typecheck have not been performed in this environment.
