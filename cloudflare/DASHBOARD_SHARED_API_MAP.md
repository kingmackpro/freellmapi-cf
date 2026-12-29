# Dashboard shared components and dialog API map

**Sources:** `client/src/components/auth-gate.tsx`, `settings-dialog.tsx`, `update-reminder.tsx`, `keys/*`, `hooks/use-premium.ts`, and `lib/playground-conversations.ts`.  
**Audit date:** 2026-12-29  
**Status:** shared-shell and key/settings-dialog first-pass scan. Other reusable components and indirect child hooks may add endpoints.

## AuthGate and credential lifecycle

| Client operation | API path | Expected backend behavior |
|---|---|---|
| Initial auth status | `GET /api/auth/status` | Setup required/authenticated state |
| Setup or login | `POST /api/auth/setup`, `POST /api/auth/login` | Returns Bearer token; setup and login share UI form |
| Forgot password | `POST /api/auth/forgot-password` | Initiates reset workflow |
| Reset password | `POST /api/auth/reset-password` | Validates reset token and changes password |
| Change password | `POST /api/auth/change-password` | Authenticated password change |
| Change email | `POST /api/auth/change-email` | Authenticated email change |

The existing Worker auth MVP covers status/setup/login/logout/me only. The four password/email lifecycle endpoints above are still required by the original UI. The current UI's change-password/email paths must also preserve reauthentication and validation behavior from the original backend, not just accept a new string.

## Settings dialog and update reminder

| Feature | API paths |
|---|---|
| Compression settings | `GET/PUT /api/settings/compression` |
| Compression metrics | `GET /api/compression/stats` |
| Compression preview | `POST /api/compression/preview` |
| Update-check preference | `GET/PUT /api/settings/update-check` |
| Update status/check | `GET /api/update/status`, `POST /api/update/check` |
| Version and release reminder | `GET /api/settings/version`, `GET /api/update/release` |

Update endpoints are a hosted-scope issue: the original local app can check/retrieve releases and perform local self-update operations. A Worker cannot replace local binaries or spawn the original updater process. The hosted dashboard should clearly separate available release metadata from unsupported local installation/update actions.

## Provider keys and endpoints

| UI component | API paths |
|---|---|
| Add custom endpoint | `POST /api/keys/custom` |
| Add provider key | `POST /api/keys`; selected bulk import `POST /api/keys/import-selected` |
| Reveal stored key | `POST /api/keys/:keyId/reveal` |
| Export keys | `GET /api/keys/export` |
| Import preview | `POST /api/keys/preview` |
| Discover custom endpoint models | `POST /api/keys/custom/discover-models`, `POST /api/keys/custom` |
| Provider catalog | `GET /api/keys/providers` |
| Key list and health | `GET /api/keys`, `GET /api/health` |
| Proxy settings and probe | `GET/PUT /api/settings/proxy`, `POST /api/settings/proxy/test` |
| Key CRUD / platform actions | `/api/keys/:id`, `/api/keys/platform/:platform` |
| Key health actions | `POST /api/health/check/:keyId`, `POST /api/health/check-all` |
| Custom endpoint probe | `POST /api/keys/custom/probe` |
| Per-key model scope | `GET/PUT /api/keys/:id` |
| Unified API key | `GET /api/settings/api-key`, `POST /api/settings/api-key/regenerate` |

Key import/export/reveal are sensitive operations. Preserve original authentication, reauthentication, export safeguards, secret redaction and exact error behavior. Do not return plaintext credentials in normal list responses.

## Settings and protocol configuration

| Feature | API paths |
|---|---|
| Gemini model map | `GET/PUT /api/settings/gemini-map` |
| Anthropic model map | `GET/PUT /api/settings/anthropic-map` |
| Agent compatibility | `GET/PUT /api/settings/agent-compatibility` |
| MCP enable | `GET/PUT /api/settings/enable-mcp` |
| URL token lifecycle | `GET/POST /api/settings/url-tokens`, `DELETE /api/settings/url-tokens/:id` |
| Fallback preview/usage dependencies | `/api/fallback` |
| Premium status | `GET /api/premium` |

## Backups and restore

The original UI expects:
- `GET /api/backups/tables` to list eligible tables.
- `GET /api/backups?page=&pageSize=` to list metadata.
- `GET /api/backups/:id/download` to download an archive.
- `GET/PUT /api/backups/schedule` to inspect/update schedule.
- `POST /api/backups` to create a backup.
- `POST /api/backups/:id/restore` to restore.
- `DELETE /api/backups/:id` to delete a backup.

The original route uses filesystem backup archives. Cloudflare needs R2-backed objects and a restore/import process with explicit size, integrity and authorization checks. Metadata rows alone are not a backup.

## Client profiles and Playground persistence

- `/api/client-profiles` — list/create.
- `/api/client-profiles/:id` — read/update/delete.
- `/api/client-profiles/:id/rotate` — rotate delegated credential.
- `/api/conversations` — list/create.
- `/api/conversations/:id` — read/update/delete.
- Playground inference uses `POST /v1/chat/completions` and streams the response. Attachments and tool-call state are also handled by shared client helpers; inspect their upload/transport paths before declaring parity.

## Hosted feature classification from this scan

| Feature | Hosted Worker status |
|---|---|
| Dashboard login/setup | Supported target; implementation partial |
| Password reset/change/email | Implemented at Worker source level; D1 runtime and browser validation pending |
| Provider key CRUD/discovery/health | Required; not yet ported |
| Provider proxy settings | Requires redesign; Node ProxyAgent/SOCKS semantics are not directly portable |
| Compression settings/stats/preview | Required; core compression may be reusable if runtime-neutral |
| Backups/download/restore | Required; replace local files with R2 and safe import |
| Premium/license status | Required; preserve license secrecy and offline cached status |
| Release metadata | Can be hosted |
| Local self-update | Not supported by Worker; retain as local-only or remove/hide in hosted mode |
| Client profiles | Required; preserve encryption and delegated auth |
| Playground conversations | Required; D1/DO persistence plus R2 if attachments are persisted |


## Page-child and shared-feature scan — additional findings (2026-12-29)

The following reusable components were inspected after the first screen map. These calls are easy to miss when scanning only top-level page modules.

### Keys screen child components

| Component | API dependencies observed |
|---|---|
| `provider-list.tsx` | `GET /api/keys`, `GET /api/health`, `GET/PUT /api/settings/proxy`, `DELETE /api/keys/:id`, custom-model delete path, `DELETE /api/keys/:keyId/cooldowns/checkin`, `POST /api/health/check/:keyId`, `POST /api/keys/custom/probe`, `/api/keys/platform/:platform`, `PATCH /api/keys/:id` |
| `provider-checklist-section.tsx` | `GET /api/keys/providers` |
| `client-profiles-section.tsx` | `GET/POST /api/client-profiles`, `PATCH/DELETE /api/client-profiles/:id`, `POST /api/client-profiles/:id/rotate` |
| `proxy-settings-section.tsx` | `GET/PUT /api/settings/proxy`, `GET /api/keys`, `GET /api/fallback`, `PATCH /api/models/:id` to clear per-model egress, `POST /api/settings/proxy/test` |
| `backups-section.tsx` | `GET /api/backups/tables`, paginated `GET /api/backups`, `GET/PUT /api/backups/schedule`, `POST /api/backups`, `POST /api/backups/:id/restore`, `DELETE /api/backups/:id`, and raw authenticated `GET /api/backups/:id/download` |
| `anthropic-section.tsx` | `GET/PUT /api/settings/anthropic-map`, `GET /api/fallback` |
| `unified-key-section.tsx` | `GET /api/settings/api-key`, `POST /api/settings/api-key/regenerate` |
| `agent-compatibility-section.tsx` | `GET/PUT /api/settings/gemini-map`, `GET/PUT /api/settings/agent-compatibility`, `GET/PUT /api/settings/enable-mcp`, `GET/POST /api/settings/url-tokens`, `DELETE /api/settings/url-tokens/:id`, `GET /api/fallback` |
| `export-keys-dialog.tsx` | Raw authenticated `GET /api/keys/export`, `GET /api/auth/status`, `GET /api/keys`, and `POST /api/auth/oidc/reauth/start` before sensitive export |

The export dialog's OIDC reauthentication start endpoint was not in the earlier shared API inventory. Treat export as a sensitive operation: preserve the original reauthentication requirement rather than simply allowing the download after ordinary login.

### Media screen shared component

`media-models.tsx` supplies the Image, Video and Audio screens. It calls:
- `GET /api/media`.
- `GET /api/media/usage?modality=:modality` and the transcription usage variant.
- `PUT /api/media/:id` to toggle model enablement.
- `DELETE /api/media/custom/:id` for custom media models.

The same component exposes public inference endpoint paths for image generation, video generation, text-to-speech and transcription. The page wrappers themselves contain no API calls because this shared component owns the data access.

### Analytics and Playground child/shared helpers

- `AnalyticsPage.tsx` additionally calls `GET /api/analytics/wrapped/status` and `GET /api/analytics/search`, beyond the first-pass list. It also reads request detail and analytics filters using dynamic query strings.
- `playground-attachments.ts` constructs `/api/conversations/attachments/:sha` and uses raw `fetch` for attachment transfer rather than `apiFetch`. Preserve the Bearer token and content-type behavior on this path.
- `playground-conversations.ts` owns conversation list/create/read/update/delete calls: `/api/conversations` and `/api/conversations/:id`.
- `PlaygroundPage.tsx` uses `cancellableFetch` for `POST /v1/search` and `POST /v1/chat/completions`; cancellation and streaming must remain connected to the underlying request.
- `conversation-sidebar.tsx` delegates persistence to the shared conversation helper and contains no direct API call in the inspected source.
- `add-key-dialog.tsx` delegates its mutations through parent callbacks; it contained no direct API call in the inspected source.

### Scope boundary

This is a verified first-pass scan of the named components and files, not proof that every client component, lazy-loaded page, or dynamically assembled URL has been exhausted. The broader page-child scan remains open until the remaining component tree and all indirect helpers are reconciled against the 28 backend route modules.

## Remaining shared-client scan

- [ ] Scan remaining shared components and hooks for API calls and mutation paths.
- [ ] Scan every page child component for dynamic API paths not visible in the page module.
- [ ] Verify exact HTTP method, request/response shape and auth/re-auth requirement for every operation.
- [ ] Add the missing original auth lifecycle and settings/backup/key endpoint contracts to the Worker feature parity matrix.
