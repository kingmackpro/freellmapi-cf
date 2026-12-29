# Shared dashboard shell and cross-cutting API audit

**Audit date:** 2026-12-29  
**Sources:** client/src/App.tsx, client/src/lib/api.ts, auth-gate.tsx, settings-dialog.tsx, updates-dialog.tsx, update-reminder.tsx, command-palette.tsx, use-premium.ts and desktop-login-item.ts.

**Scope:** Shared shell, auth gate, settings, updates, premium badge and command palette. This does not replace page-by-page API tracing in DASHBOARD_SCREEN_MAP.md.

## Dashboard HTTP contract

- API_BASE is Vite's BASE_URL with its trailing slash removed; API paths are joined to this base.
- apiFetch reads the dashboard session token from localStorage key freellmapi_dashboard_token and sends it as Authorization: Bearer ...
- The wrapper preserves JSON and non-JSON error behavior, response status and structured error codes; callers branch on codes such as setup_code_required.
- A 401 dispatches the shared unauthorized event so the auth gate can refresh its state.
- Logout calls /api/auth/logout, clears the token and can return an OIDC end-session URL.
- The original client is same-origin; it does not expect a separate API hostname or a browser-visible D1 credential.

## Shared shell and cross-cutting endpoint inventory

### Authentication gate — auth-gate.tsx

| Endpoint | Purpose | Worker MVP status |
|---|---|---|
| GET /api/auth/status | Setup/login/authenticated state, local password and public OIDC status | Partially implemented; OIDC status missing |
| POST /api/auth/setup | First administrator creation; sends email/password and optional setup code | Partially implemented; validate exact request/response shape and setup-code flow |
| POST /api/auth/login | Password login | Implemented in MVP; validate lockout and browser behavior |
| POST /api/auth/logout | Revoke Bearer session; may return OIDC end-session URL | Implemented for token session; OIDC logout absent |
| GET /api/auth/me | Current identity and auth source | Implemented as password-only shape |
| POST /api/auth/desktop-session | Exchange desktop shell local session for dashboard token | Missing; desktop-only bridge |
| POST /api/auth/forgot-password | Start password reset | Missing |
| POST /api/auth/reset-password | Complete reset; may return a token | Missing |
| POST /api/auth/change-password | Change local password | Missing |
| POST /api/auth/change-email | Change administrator email | Missing |
| GET /api/auth/oidc/login | Begin OIDC login redirect | Missing |
| POST /api/auth/oidc/exchange | Exchange callback code for dashboard session | Missing |
| GET /api/auth/oidc/callback | Identity provider callback route | Missing |

OIDC status also controls whether password login is hidden, whether SSO auto-redirects, whether accounts can be provisioned and whether reauthentication is required. The Worker MVP must not report a password-only auth state as full parity while the dashboard's OIDC controls remain visible.

### Settings dialog — settings-dialog.tsx

| Endpoint | Purpose | Hosted treatment |
|---|---|---|
| GET/PUT /api/settings/compression | Compression configuration | Port if feature remains supported |
| GET /api/compression/stats | Compression statistics | Port if feature remains supported |
| POST /api/compression/preview | Preview compression result | Port; preserve body limits and output shape |
| GET/PUT /api/settings/system-date | System date mode | Preserve only if date-mode feature remains supported |
| GET/PUT /api/settings/models-ready-only | Restrict model listing/routing to ready models | Port |
| GET/PUT /api/settings/models-provider-qualified | Include provider-qualified model names | Port |
| GET/PUT /api/settings/graceful-midstream-close | Mid-stream close policy | Port; affects stream behavior |

The dialog also calls useDesktopLoginItem(), which accesses optional window.__FREEAPI_LOGIN_ITEM__. This is an OS-level startup preference, not a Worker API. Hide the control in hosted/browser mode when the bridge is absent; do not emulate it with a server setting.

### Update dialog and reminder

| Endpoint | Purpose | Hosted treatment |
|---|---|---|
| GET /api/update/check (optional ?force=1) | Check whether a new application release is available | Local binary self-update is not a Worker capability; expose release metadata/check-only behavior or hide this workflow |
| GET/PUT /api/settings/update-check | Enable/disable update checks | Port only if hosted release notifications remain useful |
| GET /api/settings/version | Current application version | Return a Worker build/release identifier, not a fake local server version |
| GET /api/update/release | Release metadata for reminder pill | Can be supported as metadata-only |
| Browser visibility/focus polling | Recheck update status when app wakes | UI behavior can remain, but should not imply the Worker can update the user's local desktop binary |

The UI may reload the page after an update in the desktop/local product. A hosted Worker release must not claim to replace or update a user's desktop installation.

### Premium status — use-premium.ts

- GET /api/premium returns hasKey, masked key, license status, catalog sync state and site URL.
- The catalog status contains base URL, applied version/tier, last sync timestamp and last error.
- Keep the license key secret; only return masked form. Premium entitlement remains enforced by the signed catalog service, not by a client-side badge.

### Command palette — command-palette.tsx

- GET /api/fallback: command palette fallback/model list.
- GET /api/settings/api-key: returns the unified API key so the user can copy it.
- The second endpoint is secret-bearing and must require an authenticated administrator session, must not be cacheable by shared caches, and must never be included in logs or telemetry.

## Route shell and screens

The original React shell uses React Router and code-splits these page routes: model chat/detail, fusion, embeddings/detail, image/detail, video/detail, audio/detail, transcription detail, search, decision, Playground, keys, agents, connect-agent, analytics, logs, premium and not-found. The /playground route is full-bleed. The top navigation and shell are not merely a static dashboard landing page.

The shared shell has global QueryClient behavior: 30-second query staleness, mutation error toasts and a global unauthorized event. Keep these client behaviors; Worker API responses must match the shapes/status codes the existing components expect.

## Required follow-up work

- [ ] Implement the missing auth lifecycle and decide OIDC support/security policy.
- [ ] Add browser tests for setup, login, logout, 401 refresh, change credentials and reset.
- [ ] Port settings APIs and verify compression preview limits and output shape.
- [ ] Split update APIs into hosted release metadata versus local desktop self-update; hide unsupported actions clearly.
- [ ] Port premium and fallback/key endpoints with correct authorization and no-store secret handling.
- [ ] Confirm desktop-only bridge controls are hidden in hosted browser mode.
- [ ] Continue page-by-page scan for indirect API calls and dynamic route construction.
