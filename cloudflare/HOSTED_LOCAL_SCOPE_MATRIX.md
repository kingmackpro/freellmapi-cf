# Hosted Worker versus local companion feature scope

**Sources:** route inventory, provider transport inventory, middleware lifecycle audit, dashboard API map and catalog sync audit.  
**Audit date:** 2026-12-29  
**Purpose:** distinguish features that can run in a hosted Worker, features that need a Cloudflare-native replacement, and features that fundamentally require access to the user's local machine/network.

This is a compatibility classification, not a proposal to silently remove functionality. The goal remains to preserve the original user-facing product wherever a hosted implementation is technically valid. Where a feature requires local machine access, a secure companion agent or an explicit hosted limitation is required.

## Scope matrix

| Original feature | Hosted Worker path | Local companion requirement | Current decision/status |
|---|---|---|---|
| Original React dashboard | Workers Static Assets | None | Hosted; existing shell configured, build/runtime not verified |
| Dashboard auth and sessions | Worker + D1/DO | None | Hosted; auth MVP partial |
| Provider credentials and model routing | Worker + durable repository + Worker secrets | None for public provider APIs | Hosted target; not implemented |
| OpenAI/Anthropic/Gemini/Responses/MCP APIs | Worker Fetch + Web Streams | None for remote providers | Hosted target; parity not implemented |
| Provider health and quota probes | Worker scheduled work + Queues | None for remote provider APIs | Hosted target; not implemented |
| Catalog sync | Cron Trigger + verified Fetch + durable import | None | Hosted target; signature and import work specified, not implemented |
| Response cache/idempotency/request history | D1 or Durable Objects | None | Hosted target; storage choice open |
| Playground conversations | D1/DO metadata and transcript persistence | None for text-only | Hosted target |
| Playground attachments/backups/exports | R2 object storage with ownership/retention checks | None | Hosted target; R2 workflow not implemented |
| Image normalization using sharp | Worker-compatible WASM or approved image service | None if service is used | Hosted replacement required; exact transform parity unverified |
| Global admin/proxy rate limits | Durable shared state or approved rate-limit service | None | Hosted replacement required; in-memory Node Maps not portable |
| Per-key concurrency leases | Durable global/per-key coordination | None | Hosted replacement required if global caps are enabled |
| HTTP/HTTPS outbound proxy | Cloudflare-supported egress relay/service or approved transport | Potentially | Not drop-in; design and security review required |
| SOCKS4/5 proxy | Authenticated relay or dedicated egress service | Potentially local proxy bridge | Node SOCKS agents and socket APIs cannot run unchanged in Workers |
| Custom endpoint SSRF protection | Worker dispatch-time validation and supported outbound networking | None | Must preserve DNS/private/loopback protections; test required |
| Local Ollama endpoint | Not directly reachable from public Worker | Yes: authenticated companion tunnel/agent or explicit remote endpoint | Requires companion design; no open inbound port |
| Docker/local process endpoints | Not reachable from public Worker | Yes: local companion with scoped actions | Local-only unless a separate hosted container endpoint is configured |
| Local filesystem access | R2 for hosted files | Yes for arbitrary local files | Local-only through companion; R2 for hosted artifact workflows |
| Local DB backup/restore | R2 export/import workflow | Yes to import an existing laptop DB file | Hosted backup can be supported; local file selection requires companion/manual migration |
| Local Node self-update | Cannot update the user's local installation | Yes | Local-only; hide/disable in hosted UI and keep release metadata available |
| Process-global Undici dispatcher and macOS system proxy detection | Not available | Yes | Local-only transport behavior |
| Desktop-specific session/localhost auth | Worker cannot share local desktop process state | Yes | Local-only; hosted browser session is separate |
| Process lifecycle timers and Node scheduler | Cron Triggers/Queues for supported scheduled jobs | Yes for local machine lifecycle tasks | Replace catalog/health/quota/retention jobs; wake detection stays local |
| Local sleep/wake detection and proxy recovery | No equivalent Worker lifecycle | Yes | Local-only |
| Process signal handlers and child processes | No Worker process model | Yes | Local-only |
| CLI | Separate Node executable | Yes | Keep as local product; may target hosted API |
| Desktop app | Separate desktop runtime | Yes | Keep as local product; may target hosted API |

## Local companion security boundary

A companion agent is not a general-purpose reverse tunnel or unrestricted remote shell. If built, it must:
- authenticate the user and Worker using short-lived scoped credentials;
- bind each request to a specific registered local resource/operation;
- require explicit user consent for sensitive local actions;
- expose only allowlisted operations (for example, configured Ollama endpoint or a specific local backup file);
- reject arbitrary filesystem paths, arbitrary process execution and arbitrary outbound destinations;
- support revocation, rotation, audit logs and least-privilege permissions;
- avoid exposing a public unauthenticated listener on the user's home network;
- enforce request size, timeouts, rate limits and replay protection.

## Product behavior requirements

1. Never show a hosted control that silently fails because it assumes local filesystem/process access.
2. For local-only features, show a clear hosted-mode explanation and preserve the feature in the desktop/local build.
3. Keep release/version information available in hosted mode even when local self-update is not.
4. Hosted remote provider endpoints must not be described as supporting local Ollama/Docker automatically.
5. If a companion is implemented, its permissions must be narrower than a generic remote shell or open proxy.
6. Do not mark a feature complete until its hosted replacement or local companion path has tests.

## Decisions still required

- [ ] Decide whether local Ollama/Docker support is a required companion-agent milestone or an explicit hosted limitation.
- [ ] Decide whether HTTP/SOCKS proxy compatibility is a hosted requirement, a companion requirement or a documented limitation.
- [ ] Decide whether desktop app/CLI are maintained as separate local clients targeting the hosted API.
- [ ] Approve the exact local companion trust and permission model before any implementation.
