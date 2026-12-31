# Provider identity and adapter registry design

## Why these are separate concepts

The original FreeLLMAPI registry keys provider implementations by their platform IDs (for example Google, Cohere, Groq, Tavily, and custom). A platform ID identifies the upstream service/account family. It does not, by itself, tell the Worker which wire protocol to execute or prove that an adapter has been ported.

The Worker therefore stores three separate fields on each provider row:

- platform_id: the canonical original platform identity (for existing MVP records, custom).
- adapter_type: the Worker implementation selected to execute the request (currently only openai_compatible is enabled).
- adapter_config_json: an object containing adapter-specific non-secret options. Credentials remain in api_key_enc; do not duplicate secrets here.

## Current safe behavior

Migration 0009_provider_adapter_identity.sql backfills every existing provider row as platform_id=custom and adapter_type=openai_compatible. This accurately describes the current MVP: its configured endpoints are generic OpenAI-compatible endpoints, not native Google or Anthropic adapters.

The existing provider create endpoint accepts only platform_id=custom and adapter_type=openai_compatible. Attempts to claim a native adapter are rejected until that adapter has a real implementation and tests. Existing configuration imports remain custom OpenAI-compatible providers. Admin provider list/detail responses expose the new metadata.

## Future registry contract

When a native adapter is ported, it should be added as an explicit Worker adapter implementation and registered under a stable adapter_type. A platform mapping should then connect canonical platform_id values to that adapter, including per-platform defaults and quirks. A registry entry is not considered supported merely because its ID appears in a map: it needs request/response/stream fixtures, auth and validation behavior, cancellation/error handling, and runtime verification.

Do not use a client-supplied adapter_type to dynamically import code or select arbitrary modules. Resolve it against a static allowlist. Keep custom endpoint URL validation at dispatch time. Preserve the distinction between chat, search, decision, embeddings/reranking, specialist, speech, transcription, image, and video contracts; do not route non-chat providers through the chat adapter.

## Migration safety

This migration is additive and gives existing rows explicit defaults. It does not read, rewrite, decrypt, or move any external database. It is not a migration of the user's existing FreeLLMAPI SQLite data; a separate reviewed export/import utility is still required.
