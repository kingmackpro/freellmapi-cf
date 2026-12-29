# Effective provider platform-to-adapter map

**Audit date:** 2026-12-29  
**Source of truth:** `server/src/providers/index.ts` plus every provider module imported by that registry.  
**Purpose:** resolve the active adapter for each registered platform before porting provider transport. This is a source-level map, not a runtime health or feature-capability test.

## Registry mechanics and corrected count

- The registry contains **124 `register(new ...)` call sites** in the current `server/src/providers/index.ts`.
- The earlier 83-call-site figure in the transport inventory was an incomplete count caused by a parser that stopped at nested parentheses. It is superseded by this audit.
- `register(provider)` performs `providers.set(provider.platform, provider)`. A later registration with the same platform would replace the earlier instance; therefore call-site count must not be reported as a unique-platform count.
- The registry is a `Map<Platform, BaseProvider>`; platform identity comes from the constructor options, class field, or parameterized constructor. Comments and retired-provider references are not registrations.
- `custom` has a registered placeholder for lookup/list behavior, while `resolveProvider('custom', baseUrl)` creates a fresh `OpenAICompatProvider` per configured key using its stored base URL. That resolver instance is not another registry entry.
- This map resolves adapter identity. It does **not** prove every model supports streaming, tools, vision, embeddings, image/audio/video generation or any particular capability.

## OpenAI-compatible adapter registrations

The generic `OpenAICompatProvider` is registered for these platform IDs:

`groq`, `cerebras`, `bai`, `anyapi`, `powertokens`, `cheapllm`, `tokenreply`, `radeon`, `nvidia`, `mistral`, `openrouter`, `huggingface`, `ollama`, `kilo`, `llm7`, `opencode`, `ovh`, `agnes`, `reka`, `siliconflow`, `routeway`, `bazaarlink`, `ainative`, `aion`, `requesty`, `navy`, `nara`, `sealion`, `orcarouter`, `unorouter`, `xkiro`, `qianfan`, `volcengine`, `longcat`, `xfyun`, and `custom`.

There are 36 registration sites for this adapter. `custom` is a placeholder registration; actual custom endpoint instances are resolved per key. Preserve per-registration configuration such as custom base URLs, validation URLs, headers, keyless mode, tool-call constraints, and timeouts. Do not collapse all providers into one identical static URL/configuration.

## Parameterized adapter families

| Adapter | Registered platform IDs | Notes |
|---|---|---|
| `KeylessDecisionProvider` | `halx`, `aisense`, `classifierdev`, `tanod` | Constructor receives platform and display name |
| `DailyGateway` | `meganova`, `voidai`, `munito`, `kado` | Constructor selects per-gateway name and endpoint |
| `SpecialistProvider` | `cloudinary`, `nyckel`, `apiverve`, `toshiv`, `replicavox` | Shared specialist adapter; platform/name are constructor parameters |
| `FreeRouteProvider` | `mixlayer` | Explicit platform, endpoint and free-route suffix |
| `TypecastProvider` | `typecast` | Shares implementation module with Cartesia but has its own platform |
| `CartesiaProvider` | `cartesia` | Shares implementation module with Typecast but has its own platform |
| `ModelScopeProvider` | `modelscope` | Domestic ModelScope host and validation behavior |
| `ModelScopeIntlProvider` | `modelscopeintl` | Separate international host/account namespace |

## Dedicated provider classes and platform IDs

| Adapter class | Platform ID |
|---|---|
| `GoogleProvider` | `google` |
| `CohereProvider` | `cohere` |
| `NutrientProvider` | `nutrient` |
| `SailProvider` | `sail` |
| `PuterProvider` | `puter` |
| `AclideProvider` | `aclide` |
| `SpekaProvider` | `speka` |
| `KenariProvider` | `kenari` |
| `KiosAPIProvider` | `kiosapi` |
| `TyphoonProvider` | `typhoon` |
| `PlugskyProvider` | `plugsky` |
| `InferbaseProvider` | `inferbase` |
| `SimpleLLMProvider` | `simplellm` |
| `LlmtrProvider` | `llmtr` |
| `GizmoProvider` | `gizmo` |
| `BlockRunProvider` | `blockrun` |
| `MoondreamProvider` | `moondream` |
| `JamaiProvider` | `jamai` |
| `NabhProvider` | `nabh` |
| `ZroProvider` | `zro` |
| `NovaiProvider` | `novai` |
| `ApifyProvider` | `apify` |
| `HFSpacesProvider` | `hfspaces` |
| `FreeInferenceProvider` | `freeinference` |
| `FreeModelProvider` | `freemodel` |
| `BeatApiProvider` | `beatapi` |
| `ApinexProvider` | `apinex` |
| `IteraComputeProvider` | `iteracompute` |
| `SerpSearchProvider` | `serpsearch` |
| `BraveProvider` | `brave` |
| `ElectronHubProvider` | `electronhub` |
| `ExperientialProvider` | `experiential` |
| `Router9Provider` | `router9` |
| `SeptorProvider` | `septor` |
| `ClodProvider` | `clod` |
| `SpeechifyProvider` | `speechify` |
| `VarosityProvider` | `varosity` |
| `RimeProvider` | `rime` |
| `SpeechFlowProvider` | `speechflow` |
| `StackbiltProvider` | `stackbilt` |
| `SttAiProvider` | `sttai` |
| `MeldportProvider` | `meldport` |
| `NumesProvider` | `numes` |
| `PineconeProvider` | `pinecone` |
| `GonkaBrokerProvider` | `gonkabroker` |
| `NagaAiProvider` | `nagaai` |
| `SixtyDbProvider` | `60db` |
| `SilvrProvider` | `silvr` |
| `FreeTtsProvider` | `freetts` |
| `FreeAiProvider` | `freeai` |
| `BlazeProvider` | `blaze` |
| `RoboflowProvider` | `roboflow` |
| `LucidityProvider` | `lucidity` |
| `AirforceProvider` | `airforce` |
| `DreamPromptingProvider` | `dreamprompting` |
| `WaterfallProvider` | `waterfall` |
| `LlmKiwiProvider` | `llmkiwi` |
| `TavilyProvider` | `tavily` |
| `ExaProvider` | `exa` |
| `FirecrawlProvider` | `firecrawl` |
| `LinkupProvider` | `linkup` |
| `ParallelProvider` | `parallel` |
| `KeenableProvider` | `keenable` |
| `OutcrawlProvider` | `outcrawl` |
| `TinyFishProvider` | `tinyfish` |
| `SerpApiProvider` | `serpapi` |
| `CloudflareProvider` | `cloudflare` |
| `ZhipuProvider` | `zhipu` |
| `PollinationsProvider` | `pollinations` |
| `AIHordeProvider` | `aihorde` |

## Important non-obvious behavior to preserve

- **Search adapters are not chat adapters:** Tavily, Exa, Firecrawl, Linkup, Parallel, Keenable, Outcrawl, TinyFish and SerpAPI implement search-oriented contracts and are used by search/agent features.
- **Decision adapters are distinct:** the four keyless decision platforms use a dedicated decision-only adapter, not generic chat completion.
- **ModelScope has two platform identities:** `modelscope` and `modelscopeintl` are separate hosts/account namespaces and must not be merged.
- **Voice and speech platforms are distinct:** Typecast, Cartesia, Speechify, Varosity, Rime, SpeechFlow, STT.ai, FreeTTS and other speech/media adapters have their own API contracts.
- **Specialist endpoints are not interchangeable with chat gateways:** Cloudinary, Nyckel, APIVerve, Toshiv and Replicavox share an adapter class but are distinct platform registrations.
- **Custom endpoints are data-driven:** the base URL is per API key, so a hosted port must validate the resolved URL at dispatch time and not trust a client-provided host.
- **SixtyDb uses platform ID `60db`**, not the TypeScript class spelling.

## Porting consequences

1. Preserve all 124 registration behaviors and each provider's platform identity; do not implement a 124-entry hard-coded generic OpenAI adapter.
2. Port the generic OpenAI-compatible adapter once, then preserve provider-specific options and subclasses.
3. Port search, decision, embeddings/reranking, specialist, speech, transcription, image/video and custom endpoint families as their actual contracts, not as chat aliases.
4. Keep per-key custom provider resolution separate from the global registry.
5. Add a registry test that instantiates the registry and asserts platform uniqueness, expected adapter class, and no accidental overwrite. The source audit alone cannot replace this runtime test.
6. Add per-family golden fixtures for request serialization, response normalization, streaming/event framing, errors, cancellation, auth and validation behavior.

## Evidence and limits

- The registry call-site count was recomputed using a complete scan of `register(new Class(...))` expressions, including nested constructor arguments.
- All imported provider module entry points were read to resolve class-level platform fields and constructor parameters.
- The registry's `Map.set(provider.platform, provider)` behavior was confirmed from source.
- No provider network requests, Worker runtime execution, TypeScript checks or golden tests were run as part of this source audit.
