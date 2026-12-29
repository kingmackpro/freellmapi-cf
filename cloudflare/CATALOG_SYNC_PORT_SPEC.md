# Signed catalog synchronization port specification

**Source:** `server/src/services/catalog-sync.ts`  
**Audit date:** 2026-12-29  
**Status:** source behavior captured; Worker implementation and signature verification tests not yet written.

## Current source contract

The original server treats the bundled migrations as a minimum baseline, then applies a separately published signed catalog when it is at least as new as the binary's minimum catalog version.

- Catalog base URL defaults to `https://api.freellmapi.co`; a local Node environment override can replace it.
- The current baseline floor is `2026.06.07`.
- The server requests `GET /v1/latest`, optionally sends the stored premium license as Bearer auth, and sends `since=<appliedVersion>` unless forced.
- A 304 response updates sync status without reapplying.
- Successful payloads require an `x-catalog-signature` header.
- The exact response bytes are verified with Ed25519 against a pinned public key (or an explicitly configured self-hosted catalog key) before JSON parsing.
- Missing/invalid signature, invalid JSON, invalid shape or a fetch error causes the document to be rejected and an error status recorded.
- Catalog versions older than `MIN_CATALOG_VERSION` are skipped to prevent a monthly snapshot from rolling back newer bundled migrations.
- The catalog tier is `live` or `monthly`. A license can affect which tier the service returns; the same version can be reapplied when the tier changes. The current source compares version strings directly against the `2026.06.07` floor and against the applied version; the Worker port must preserve the publisher's sortable version format or replace it with a tested parser that gives identical ordering.
- The verified JSON document is cached in settings so it can be reapplied on boot while offline.
- The original process schedules a boot-delayed sync and then syncs every 12 hours; it also refreshes cached license status.

## Catalog document families

The current source `Catalog` interface contains:
- `models[]`: chat models plus image/audio generative-media entries using `modality`; fields include platform/model ID, display name, intelligence/speed ranks, size, RPM/RPD/TPM/TPD, monthly budget, context, enabled, optional vision/tools flags and optional request style/media note.
- Optional `embeddings[]`: full snapshot of family, dimensions, max input tokens, priority, enabled, quota label and optional per-model RPM/RPD/TPM/TPD limits.
- Optional `transcriptionModels[]`: platform/model/display, priority, enabled, optional subtitle formats, max upload bytes, request style and quota label.
- Optional `videoModels[]`: platform/model/display, priority, enabled, quota label and optional provider-native model ID.
- Optional `searchEngines[]`: engine ID, display name, priority, enabled, quota label, credits/query, feature flags and premium-since metadata.
- Optional `decisionModels[]`: model ID, display name, priority, enabled, quota label, context window and premium-since metadata.
- Optional `specialistTextModels[]`: specialist-task registry rows.
- Optional `managedPlatforms[]`: platform names the catalog manages even if this tier contains no rows, preventing built-in discovery from repopulating intentionally empty or premium-gated catalogs.
- Required `quirks[]`: slug/title/body/severity and platform/model-glob selector targets.

Optional sections are backward-compatibility boundaries. An absent section does not necessarily mean an empty snapshot or permission to prune existing rows.

The optional modality-specific fields are compatibility-critical. Older catalogs may omit them, and omission does not mean delete those newer modality rows.

## Apply semantics that must be preserved

1. **Whole-apply transaction:** the original applies hundreds of statements in one transaction. A Worker port needs a safe equivalent without holding a database transaction open during network fetch or signature verification.
2. **Catalog-owned versus user-owned models:** user-created rows are not overwritten, adopted or pruned, even if a catalog later publishes the same platform/model identity.
3. **User overrides:** catalog metadata refreshes, then explicit field-level user overrides are reapplied.
4. **Enabled-state precedence:** catalog `enabled=false` force-disables a model; catalog `enabled=true` does not re-enable a model the user disabled.
5. **Tombstones:** user-deleted catalog models remain deleted. Upstream EOL/410 retirement is a separate reversible disable state; newer catalog evidence can reinstate it.
6. **Missing rows:** catalog-managed chat rows missing from a complete snapshot are pruned with fallback references removed first.
7. **Media families:** image/audio, video and transcription are separate snapshots with separate allowlists. Video/transcription rows are only pruned when their optional snapshot key is present. An omitted key leaves existing rows untouched.
8. **Embeddings:** omitted embeddings or an empty embeddings array preserves the bundled baseline; a non-empty full snapshot may prune missing catalog-managed embedding rows.
9. **Fallback/profile membership:** missing fallback rows are appended after the current max priority; all models are ensured in profiles. Existing priorities must not be regenerated from intelligence rank. Upstream-retirement acknowledgements are applied only when new catalog evidence arrives.
10. **Quirks:** catalog sync replaces the entire quirks/targets dataset wholesale. This differs from baseline migration behavior, which preserves operator-added unknown slugs. The port must preserve the current authoritative catalog semantics or explicitly define a separate operator-owned extension namespace.
11. **Specialist/search/decision registries:** these are separate data families with platform allowlists and must not be collapsed into ordinary chat-model rows. Their request analytics and metadata remain distinct.
12. **Catalog-owned provenance:** pruning is restricted to `source='catalog'`; user rows survive even on native provider platforms. Discovery rows are retired when the catalog declares that platform managed. Orphan key-bound rows are removed when their key no longer exists.

## Worker architecture

### Scheduled execution

- Use a Cloudflare Cron Trigger to initiate the scheduled catalog sync. Do not recreate the original 12-hour timer inside a Worker isolate.
- Use a Queue only if the catalog application must be split into bounded, resumable batches. If so, persist an import job/version and make each batch idempotent.
- Keep manual/on-demand sync behind dashboard authentication and rate limits.
- A scheduled invocation must tolerate duplicate delivery and Worker restarts.

### Trust boundary

- Fetch raw bytes with an explicit timeout and response-size ceiling.
- Verify the Ed25519 signature over the exact raw bytes before JSON parsing or trusting any field.
- Store the public verification key as a non-secret deployment configuration value only if pinned and review-controlled; the private signing key must never be present in this repository or Worker.
- Reject missing, malformed or invalid signatures and never fall back to unsigned catalog data.
- Support self-hosted public-key override only through an explicit trusted deployment configuration path; do not let dashboard users supply an arbitrary verification key.
- Compare versions using a defined semantic/version ordering, not a loose string comparison unless the catalog version format is formally guaranteed to be lexicographically sortable.
- Keep the last-known-good verified catalog and version. Failed fetches must not replace it.

### Persistence and atomicity

- Separate network fetch/signature verification from the database write transaction.
- Validate the entire catalog document and enforce limits on row counts, string lengths, numeric ranges and selector complexity before writing.
- Apply a versioned import in bounded batches or one transaction when size limits permit.
- Use a catalog import lock/claim so two Cron/manual runs cannot race.
- Store applied version, tier, document hash, last-sync timestamp and last error separately.
- Preserve a verified last-known-good payload in R2 if it exceeds D1 row limits; keep a content hash and object key in the primary DB.
- Make retries safe: a repeated version/tier/hash must be a no-op; a failed partial batch must be resumable or rolled back.

### License status

- The license key is a secret credential and must be encrypted at rest or stored as a Worker secret where operationally feasible.
- The license check is informational UI state; the catalog service itself enforces entitlement when selecting live/monthly data.
- Offline refresh failure preserves cached status. Do not accidentally expire a previously valid display state solely because the license service is temporarily unavailable.
- Never log the raw license key.

## Required tests

- [ ] Valid Ed25519 signature accepted over exact bytes.
- [ ] Modified payload, missing signature, malformed signature and wrong public key rejected.
- [ ] Invalid JSON and structurally invalid catalog rejected without mutating data.
- [ ] Older-than-baseline version skipped.
- [ ] Same version but different tier is applied.
- [ ] 304 does not mutate catalog rows.
- [ ] User model collision is preserved and never pruned.
- [ ] User-disabled model stays disabled when catalog says enabled.
- [ ] Catalog-disabled model becomes disabled.
- [ ] User tombstone stays deleted; upstream retirement can be reinstated by enabled catalog row.
- [ ] Optional media/video/transcription/embedding snapshot omission preserves existing rows.
- [ ] Empty embeddings array preserves bundled embedding baseline.
- [ ] Full catalog removal prunes only catalog-owned rows in the correct modality.
- [ ] Fallback priority and profile membership are preserved.
- [ ] Duplicate concurrent syncs do not race or apply twice.
- [ ] Worker restart during import leaves a consistent, recoverable state.
- [ ] Last-known-good catalog remains available after fetch or signature failure.

## Source/runtime gap

The original implementation uses Node crypto `crypto.verify`, Buffer, process.env and an in-process Scheduler. The Worker port must use supported Web Crypto Ed25519 verification and Uint8Array raw bytes, Worker bindings, and Cron Triggers. Do not import the Node catalog-sync module into the Worker as-is.

The current implementation wraps the complete catalog row mutation in one SQLite transaction. The applied version/tier/verified JSON and sync status settings are written after that transaction commits. A crash in this small gap can cause a safe replay of the same document; the port must keep the apply idempotent and must never mark a version applied before its row mutations are committed.

The baseline catalog manifest is now recorded at `cloudflare/catalog/baseline-catalog-manifest.json` (25 initial chat rows, 25 named model evolution stages and 12 embedding rows). It is historical provenance only. Do not package it as the current live catalog or bypass the signed publication feed.
