# Original dashboard screen and API dependency map

**Source:** `client/src/App.tsx`, `client/src/pages/*.tsx`, `client/src/lib/api.ts`  
**Audit date:** 2026-12-29  
**Status:** first-pass route/screen map. The page-level literal API paths below were extracted from page modules; shared hooks, components, SettingsDialog, AuthGate and indirect requests still need a full repository-wide scan.

## App route structure

The original React dashboard is routed by React Router in `App.tsx`:

| Browser route | Screen/component | Notes |
|---|---|---|
| `/` | Redirect to `/models/chat` | Main landing route |
| `/models` | Redirect to `/models/chat` | Models landing |
| `/models/chat` | `FallbackPage` | Chat model list and routing/fallback controls |
| `/models/chat/:id` | `ModelDetailPage` | Per-model details and controls |
| `/models/fusion` | `FusionPage` | Fusion model and unified routing settings |
| `/models/embeddings` | `EmbeddingsPage` | Embedding catalog and usage |
| `/models/embeddings/:id` | `EmbeddingDetailPage` | Embedding model details |
| `/models/image` | `ImagePage` | Image model catalog |
| `/models/image/:id` | `MediaDetailPage(modality=image)` | Image model detail |
| `/models/video` | `VideoPage` | Video model catalog |
| `/models/video/:id` | `MediaDetailPage(modality=video)` | Video model detail |
| `/models/audio` | `AudioPage` | Audio model catalog |
| `/models/audio/:id` | `MediaDetailPage(modality=audio)` | Audio model detail |
| `/models/transcription/:id` | `MediaDetailPage(modality=transcription)` | Transcription model detail |
| `/playground` | `PlaygroundPage` | Full-bleed interactive chat playground |
| `/keys` | `KeysPage` | Provider keys, endpoint discovery and health |
| `/agents` | `AgentsPage` | Agent/client configuration |
| `/fallback` | Redirect to `/models/chat` | Legacy alias |
| `/analytics` | `AnalyticsPage` | Usage and request analytics |
| `/logs` | `LogsPage` | Server log viewer |
| `/premium` | `PremiumPage` | Premium/license management |
| `/test` | Redirect to `/playground` | Legacy alias |
| `/health` | Redirect to `/keys` | Legacy alias |
| `*` | `NotFoundPage` | Unknown route |

Global shell features outside the page routes include `AuthGate`, `ChangeCredentialsModal`, `SettingsDialog`, `CommandPalette`, `UpdateReminder`, `usePremium`, theme/i18n providers and global toast handling.

## Page-level API paths observed

Paths below are the literal page-level `apiFetch` / `fetch` calls found in each screen module. Dynamic path segments and query strings are shown as authored; shared hooks and child components may add more calls.

| Screen | Observed API dependencies |
|---|---|
| Agents | `GET /api/settings/api-key`; `GET /api/analytics/by-client?range=30d` |
| Analytics | `/api/analytics/summary`, `by-platform`, `by-client`, `timeline`, `by-model`, `by-key`, `errors`, `error-distribution`, `requests`, `requests/:requestId`; `/api/cache/stats` |
| Embedding detail | `/api/embeddings`; `/api/settings/api-key` |
| Embeddings | `/api/embeddings`; `/api/embeddings/usage`; `/api/embeddings/custom/:id` |
| Chat models / Fallback | `/api/profiles/active`; `/api/fallback/token-usage`; `/api/fallback/routing`; `/api/fallback/rate-limit-usage`; `/api/fallback` |
| Fusion | `/api/settings/fusion`; `/api/fallback`; `/api/settings/unify` |
| Keys | `/api/keys`; `/api/health`; `/api/health/check-all` |
| Logs | `/api/logs/clear` |
| Media detail | `/api/media`; `/api/settings/api-key`; `/api/media/:mediaId` |
| Model detail | `/api/fallback`; `/api/fallback/routing`; `/api/settings/api-key`; `/api/settings/unify`; `/api/fallback/rate-limit-usage`; `/api/models/:modelDbId` |
| Playground | `/api/settings/api-key`; `/api/fallback`; `/api/profiles`; inference `POST /v1/chat/completions` |
| Premium | `/api/premium/key`; `/api/premium/sync`; `/api/premium/portal` |
| Image / Video / Audio | Shared `media-models.tsx`: `GET /api/media`; `GET /api/media/usage?modality=:modality`; `PUT /api/media/:id`; `DELETE /api/media/custom/:id`. The page wrappers delegate to this shared component. | |

## Shared client API contract

`client/src/lib/api.ts` defines the same-origin API helper:

- Prefixes paths with Vite `BASE_URL`.
- Stores the dashboard bearer token in localStorage under `freellmapi_dashboard_token`.
- Sends `Authorization: Bearer <token>` for dashboard API calls.
- Adds JSON content type unless the body is FormData.
- On a 401 with `error.type === 'authentication_error'`, clears the token and emits `freellmapi:unauthorized`.
- Treats HTTP 204 as an empty successful result.
- Rejects non-JSON responses with a specific message explaining that the API may have been served by the SPA fallback instead of the backend.

The Cloudflare port must preserve this contract or intentionally version the client and server together. Do not silently change auth storage, 401 semantics, or error payloads.

## Immediate parity implications

1. Serving the original React assets preserves the UI, but it does not make the dashboard functional. Every route above needs its API dependencies ported.
2. The global SettingsDialog and AuthGate are not page routes; they are shared shell dependencies and must be included in the endpoint map.
3. The app's update reminder and update API cannot assume a hosted Worker can spawn a local process or update local binaries. Hosted behavior needs a clear supported state rather than a broken action.
4. Playground depends on the public inference surface as well as admin endpoints. Shared helpers also call `/api/conversations/attachments/:sha` using raw authenticated `fetch`, and `/api/conversations` CRUD. Streaming and cancellation behavior must be tested independently from ordinary JSON admin APIs.
5. Analytics has many endpoints and should be validated as a group, including pagination/filter parameters, wrapped analytics status, search analytics and cache stats. The current child scan found `/api/analytics/wrapped/status` and `/api/analytics/search` in addition to the first-pass list.
6. The original client API helper is bearer-token based. The existing Cloudflare auth MVP is only partial parity until change credentials, reset, lockout, OIDC and all browser flows are implemented.

## Remaining work

- [~] Continue scanning all remaining client source files (pages, hooks, components and dialogs) for API calls and complete the screen-to-endpoint matrix. The 2026-12-29 first-pass child scan covered Keys, shared Media, Analytics and Playground helpers; remaining component trees are not yet exhausted.
- [ ] Map every endpoint to its route module and service/repository dependency.
- [ ] Verify all enabled screen read/write workflows against the Cloudflare implementation.
- [ ] Mark local-only controls (desktop updates, filesystem backup/restore, local-network endpoints) as hosted unsupported or implement a secure companion path.
