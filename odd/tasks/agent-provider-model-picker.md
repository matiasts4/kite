# Agent provider and model picker

Objective: in the Agent chat surface, the provider and model chosen before the first message must survive thread creation, changing provider must not leave the previous provider's model selected, and dynamic models must load automatically and stay in memory for the session.
Branch: `feat/provider-connections`. Do not commit on `main`.
Delivery strategy: `ask-on-risk`. This slice is UI-only and under 400 authored lines.
Risk: item 3 (additive optional `stale?: boolean` on `list_chat_provider_models` response), item 6 (compact thinking panel layout change in `ModelPickerPopover`)
Agent Impact: none — UI compaction, display-only model name formatting, and additive stale-while-revalidate cache metadata preserve all model IDs, MCP schemas, prompts, and policies.
Test runner: `npm test` (`vitest run`). Test-first: one RED test per rule, then GREEN.

## Specs

S1. The Agent draft must honor the selected provider. User words: "intento seleccionar el proveedor. No me deja seleccionar ningún otro que no sea Anti-Gravity."
Current fact: with no active thread, `ChatView` gates `onUpdateConfig` behind `activeThreadId && ...`, so the change is dropped. `onSendInitial` and `handleCreateNewThread` create the thread with `session.defaultProvider`, which is the agent engine. The agent engine in the report is Antigravity.
Acceptance:
- Changing provider or model before the first send updates a draft config, not a no-op.
- The first thread is created with the draft provider, mode, and model. It does not fall back to the agent engine when the user chose another provider.
- The same draft config survives `handleCreateNewThread` and split creation.
- With an existing thread, changing provider or model still persists through the existing commands.

S2. Changing provider must reset the model. User words: "selecciono modelo. No me deja seleccionar ninguno que no sea anti-gravity claramente."
Current fact: `handleUpdateConfig` keeps `thread.model` when `patch.model` is absent, so a new provider inherits the previous provider's model id.
Acceptance:
- When the provider changes and the patch does not name a model, the model becomes `null` (Automatic) and the composer shows the new provider's default.
- A model id from another provider is never sent as the new provider's selection.
- Same-provider model changes and explicit model patches are preserved.
- The connection binding rule from T10 still clears on provider change.

S3. Dynamic models load without a manual refresh and stay in memory, revalidated when the model picker opens. (Rewritten by L4.) Original user words: "No me gusta que, siempre tenga que haber un botón grande. Que diga refresh models. Estaría bastante bueno que se consultaran los modelos. Antes que yo la apretara. Para no tener que estar retardando siempre. Y bueno, que se almacenen. En memoria. Los modelos."
Current fact: `ChatComposer` adds a `Refresh available models…` row to the model menu. `useChatModels` fetches only the initial provider and the provider the user changes to. The native `provider_models` already caches for 15 minutes.
L4 user words: "que se consulte cada vez que abro el selector de modelos. Eso es uno."
Current fact (L4): `useChatModels` marks a provider as requested after the first good list and never asks again while mounted, so a model released mid-session (`gemini-helium`, listed by `agy models`) never reaches the picker.
Acceptance:
- The model menu has no large refresh row (see S4 for the subtle icon).
- Dynamic providers are prefetched once when the chat session mounts, without blocking the UI.
- Opening the model picker (or switching its rail tab) revalidates the shown provider with a forced native fetch when its list is older than `MODEL_REVALIDATE_AFTER_MS` (30 s). Within that window no extra CLI call is made.
- A revalidation keeps the current list visible: no `loading` flash, and an empty or failed revalidation never clears a good list nor changes its catalog state.
- Concurrent requests for the same provider share one in-flight call, forced or not.
- If a fetch fails or is empty, the static `PROVIDER_CATALOG` list remains usable.
- No new localStorage key and no new persisted cache.
Risk: none.

S4. A subtle refresh icon forces a model re-sync. User words: "agregar la actualización automática y también algún icono de refresco? Pero que sea sutil, no me gustan cosas muy eh, grandes." / "habría que agregar este pequeño icono en alguna esquina bastante sutil."
Acceptance:
- A small icon-only button sits in the right corner of the picker's section header, muted until hover, using existing control tokens (no arbitrary radii or heights).
- It has a localized `aria-label`/`title`, forces a native refresh of the shown provider (or the favorites' providers), and spins while refreshing.
- It is hidden when no refresh handler is wired.
Risk: none.

S5. The native cache must not make stale lists look fresh. User words: "Y bueno, corregir esas cosas realmente."
Current fact (L4): `provider_models_for` promotes a disk entry (4 h TTL) into memory with `cached_at = Instant::now()`, restarting the 15-minute memory TTL for data that may already be hours old.
Acceptance:
- Promoting a disk entry into memory keeps the entry's original age.
- A Rust unit test proves the promoted entry's age matches the disk timestamp.
Risk: none.

S6. Compact model picker thinking section without shrinking the rail bar itself. User words (L5): "Es el tema del selector de modelos. Siento que está como muy grande, me refiero en cuanto a altura. [...] Como tal el componente de una barrita, ¿le gustan sus dimensiones? pero, como tal el fondo, es decir toda la cajita como de co selector de pensamiento en su totalidad. Tiene como mucho espacio, hay como una, inclusive, especificación de cada nivel de pensamiento, por ejemplo, intensive, multi-step reasoning and verification. Ese tipo de cosas podrían llegar a quitarlas y bueno, compactar un poquito más."
Acceptance:
- `ModelPickerPopover` renders `<ThinkingEffortSelector showDescription={false} />` for both standard and orchestrator selectors so the caption/description row is omitted inside the model picker while standalone selectors retain their default `showDescription={true}`.
- `.kite-model-thinking-panel` and its nested selector header/gaps are tightened vertically while preserving the existing rail bar dimensions (`--thinking-track-h`, `.kite-thinking-rail` height, thumb size) and existing glass opacity token (`76%`).
- `PANEL_HEIGHT` default anchor fallback and E2E/unit assertions match the compact layout.
Risk: item 6 (scoped visual layout adjustment in `ModelPickerPopover`).

S7. Model catalogs survive restarts without requiring a manual refresh, and picker-open revalidation is actually wired end-to-end. User words (L5): "Básicamente cuando reinicio el equipo no quedan guardados los, eh modelos, por así decirlo. Y bueno, tiene que estar haciendo como un refresh. Estricto. Para, eh, que me aparezcan realmente. O a veces me aparece el último que quedó."
Current fact (L5): (a) `ensureDynamicModels` was implemented in `useChatModels` (T3) but never returned from `useChatSession` or passed through `ChatView`, `ThreadGrid`, `SingleThreadPane`, or `AgentChatShell`; (b) `provider_models_for` discards disk entries older than `DISK_CACHE_TTL_MS` (4 h) on cold restart and returns empty if the CLI probe times out or fails at boot.
Acceptance:
- `provider_models_for` serves valid-schema disk entries even past `DISK_CACHE_TTL_MS` as stale-while-revalidate (`cached: true, stale: true`) whenever the provider binary exists, and falls back to the valid-schema disk entry if a live fetch returns empty.
- Disk entries older than `MODEL_CACHE_TTL` (15 m) return `stale: true` while keeping their original age in memory.
- `useChatModels` renders stale models immediately with no loading flash, does not mark them freshly fetched, and triggers one silent background `forceRefresh: true` revalidation per mount (without re-entrant lock contention or clearing good lists on failure).
- `ensureDynamicModels` is wired end-to-end from `useChatSession` through `ChatView`, `ThreadGrid`, `SingleThreadPane`, and `AgentChatShell` into `ChatComposer` and `ModelPickerPopover`.
Risk: item 3 (additive optional `stale?: boolean` field on `list_chat_provider_models` JSON payload).

S8. Generic, future-proof model display name formatting across picker, conversations, subagents, and CLI catalogs. User words (L5): "Por ejemplo, ahora mismo está Gemini Helium. Pero me aparece sin el formato de siempre. O, me aparecía, perdón. Sin el formato de siempre, por ejemplo, sin mayúsculas, con un guión. Es decir, que no estaba correctamente formateado. Eh, me ha pasado harto últimamente, incluso en las conversaciones también se ve a veces así. No se ve como formateado. La idea sería poder dar soporte a estos. Correctos formatos, inclusive si es que no se tiene. Eh, en memoria por ejemplo si es que, sale un nuevo modelo, quiero poder darle soporte sin tener que estar configurando específicamente los modelos. Siempre"
Current fact (L5): `SingleThreadPane`, `ModelPickerPopover`, `catalog_agy_grok.rs`, and `catalog_other.rs` display raw model IDs when no catalog label exists (or for CLIs that output raw slugs like `grok-4.7` / `opencode/deepseek-v4.1-flash-free`); `formatCompactModelLabel` and `formatInspectorModelName` duplicate regexes requiring a version digit (`gemini-\d+`), so unversioned or brand-new models like `gemini-helium` fall through unformatted.
Acceptance:
- A shared pure TypeScript formatter (`src/lib/modelDisplayName.ts`) and matching pure Rust formatter (`format_model_display_name` in `src-tauri/src/chat/models/catalog_other.rs`) humanize any unseen raw model slug algorithmically (preserving already-formatted display names like `"Orchestrator (Neon)"` and `"Claude Opus 5.5"`, Title-Casing unknown words, stripping trailing effort suffixes and `models/` prefix, pairing simple version segments like `5-5` -> `5.5`, preserving technical casing like `GPT`, `OSS`, `VL`, `R1`, `xAI`, `DeepSeek`, `OpenCode`, `120B`, and formatting `namespace/model` as `"Namespace · Model"`).
- Raw model IDs remain untouched for IPC, validation, persistence, and `title` tooltips.
- Used across `ModelPickerPopover`, `SingleThreadPane` (and header badge), `subagentNav.ts`, `swarmBoardHelpers.ts`, and Rust CLI catalog row creation (`model_row`).
Risk: none.

## Tasks

- T1. Agent draft provider, mode, and model; reset model on provider change. S1, S2. Route: delegated. Status: done. Evidence: `npm test -- src/components/views/chat/hooks/useChatDraftConfig.test.ts` 10 passed; `npm test -- src/components/views/chat` 37 passed; `cargo test chat_commands::` 6 passed. The draft inherits the agent's `defaultModel` when configured. `create_agent_chat` now honors the request provider over the agent engine.
- T2. Automatic dynamic-model prefetch and remove the manual refresh row. S3. Route: delegated. Status: done. Evidence: `npm test -- src/components/views/chat/hooks/useChatModels.test.ts src/components/views/chat/ChatComposer.test.tsx` 16 passed. Models prefetch once per mounted session per dynamic provider; the manual refresh row is gone.
- [x] T3. Revalidate on picker open + shared in-flight + silent revalidation in `useChatModels`. S3. Risk: none. Evidence: `npx vitest run useChatModels.test.ts ModelPickerPopover.test.tsx ChatComposer.test.tsx` 3 files / 79 passed; sabotage (`ensureDynamicModels` never forcing) fails `revalidates with a forced fetch when ensured after the revalidation window`, then restored.
- [x] T4. Subtle refresh icon in the picker section header (extracted `ModelPickerSectionHeader.tsx`), wired through `ChatComposer` -> `ComposerConfigControls` -> `ModelPickerPopover`. S4. Risk: none. Evidence: same Vitest run; `npm run verify:design` has no findings on touched files (`ModelPickerPopover.tsx` 1288 lines, under its 1293 ratchet); `npx tsc --noEmit` no errors in touched files. [NEEDS LOCAL VISUAL CHECK] in the desktop app.
- [x] T5. Preserve disk entry age when promoting to the in-memory cache. S5. Risk: none. Evidence: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 chat::models::tests::disk_model_cache` 2 passed.
- [x] T6. Generic future-proof model display name formatter in TS (`src/lib/modelDisplayName.ts`) and Rust (`format_model_display_name` in `catalog_other.rs`), wired into `ModelPickerPopover`, `SingleThreadPane`, `subagentNav.ts`, `swarmBoardHelpers.ts`, and `model_row`. S8. Risk: none. Evidence: `npx vitest run src/lib/modelDisplayName.test.ts ...` (all passed), `ModelPickerPopover.test.tsx` 16 passed, `SubagentActivityCard.test.tsx` 17 passed, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 chat::models::tests::` 29 passed.
- [x] T7. Stale-while-revalidate disk cache (`stale?: boolean`) in `cache.rs` / `providers.rs` and `useChatModels.ts`, with silent background refresh and fallback on empty live fetch. S7. Risk: item 3 (additive optional `stale?: boolean` on IPC payload). Evidence: `useChatModels.test.ts` passed (including stale-while-revalidate test), `npm run verify:ipc` PASS (zero new broken IPC contracts), `cargo test ... chat::models::tests::` 29 passed (including `disk_model_cache_stale_loader_preserves_expired_valid_schema_entries`).
- [x] T8. Wire `ensureDynamicModels` end-to-end from `useChatSession` -> `ChatView` -> `ThreadGrid` / `SingleThreadPane` / `AgentChatShell` -> `ChatComposer` (closing the L5 wiring gap from T3). S3, S7. Risk: none. Evidence: `npx tsc --noEmit` exit 0, `npm run verify:design` PASS (0 errors).
- [x] T9. Compact model picker thinking panel (`showDescription={false}` in `ModelPickerPopover`, tighter vertical padding/gaps in `composer.css` without altering rail bar dimensions) + update affected unit/E2E assertions. S6. Risk: item 6 (scoped visual check). Evidence: `ModelPickerPopover.test.tsx` 16 passed, `ThinkingEffortSelector.test.tsx` passed, `ChatComposer.test.tsx` passed, `npm run verify:design` PASS (0 errors), `node .kite/sanitizer/audit-references.mjs --check` clean; `[NEEDS LOCAL VISUAL CHECK]` in desktop app (updated `scripts/e2e/specs/ui-layout.e2e.mjs` assertions not yet executed against a rebuilt app). Pre-existing unrelated failure observed in `composerMenu.test.ts:103` due to dirty `src/visual-language.css` (`clamp(90%, ...)`).

## Invariants

- English identifiers and comments. UI copy follows the component's existing language.
- Do not edit Rust beyond the S5 cache-age fix. Do not edit the provider connection registry or its binding rules.
- Do not treat a provider id as permission to send a model the provider does not accept.
- Do not add a second model cache outside React state and the existing native cache.
- Preserve unrelated dirty changes in every touched file.

## Verification

- T1: a pure draft-config test proves provider change resets the model, and the thread request uses the draft provider and model instead of the agent engine default.
- T2: a test proves the refresh row is absent and a provider's models are requested once per session while a failed fetch keeps the static catalog.
- Focused test, then the touched suite, once each. Do not invent a runner.

## Log

L1. 2026-10-23. User request, verbatim:

"Quiero que corrijas una parte que funciona tanto mal. En agent, y bueno. respectivamente. En. Bueno, en agent funciona de una parte mal. Básicamente intento seleccionar el proveedor. No me deja seleccionar ningún otro que no sea Anti-Gravity. Luego le doy en, selecciono modelo. No me deja seleccionar ninguno que no sea anti-gravity claramente. Y también hay un problema bastante grande que, me molesta mucho con respecto a, los modelos que aparecen por cada proveedor. No me gusta que, siempre tenga que haber un. Botón grande. Que diga refresh models. Estaría bastante bueno que se consultaran los modelos. Antes que yo la apretara. Para no tener que estar. Retardando siempre. Y bueno, que se almacenen. En memoria. Los modelos."

L2. 2026-10-23. Evidence: `ChatView.tsx` computes `activeThread?.provider || session.defaultProvider` and calls `onUpdateConfig` only when `activeThreadId` is set. `useChatSession.handleStartThreadFromHome` and `handleCreateNewThread` pass `defaultProvider` from the agent engine. `handleUpdateConfig` keeps `thread.model` when the patch has no model. `ChatComposer` renders a `__refresh_models__` row. `useChatModels` only fetches the initial provider and on provider change. The native `provider_models` cache has a 15-minute TTL.

L3. 2026-10-23. T1 and T2 implemented by workers. A third worker fixed the real backend blocker: `create_agent_chat` ignored the request provider and always used the agent engine. Parent spot-checks: chat suite 37 passed, `chat_commands::` 6 passed, `npx tsc --noEmit` exit 0. Known limit: an existing empty draft loaded from `handleCreateNewThread` is not rewritten with the current draft, so the user must change provider on that thread. Not committed.

L4. 2026-12-18. User report, verbatim: "me hace un poco de ruido el hecho de que no se actualice? Automáticamente. Lo que serían los modelos disponibles. [...] ahora salió un modelo nuevo de Gemini, o sea de anti-gravity. Que se llama Gemini Elite. Helium. Y no lo estoy pudiendo seleccionar ni ver, es decir, no se está autoactualizando." Follow-up, verbatim: "¿podrías agregar la actualización automática y también algún icono de refresco? Pero que sea sutil, no me gustan cosas muy eh, grandes. O que se consulte cada vez que abro el selector de modelo. [...] que se consulte cada vez que abro el selector de modelos. Eso es uno. También habría que agregar este pequeño icono en alguna esquina bastante sutil. Y bueno, corregir esas cosas realmente."
Evidence: `agy models` prints `gemini-helium-{high,xhigh,medium,low}`; `provider_models_cache.json` key `antigravity|` held 7 models cached at 11:25 without Helium; `useChatModels.requestedProvidersRef` blocks re-fetch for the mounted session; disk-to-memory promotion resets `cached_at`. S3 rewritten, S4 and S5 added, T3-T5 opened.

L5. 2026-12-19. User request, verbatim:

"Mira, hay algo bastante ligero que me gustaría mejorar y corregir. Es el tema del selector de modelos. Siento que está como muy grande, me refiero en cuanto a altura. Siento que está muy grande. La parte de selector de pensamiento ocupa mucho espacio. Entonces podríamos llegar a reducir. Juntar un poco más todo. Eso es lo que siento al menos. Em Con juntar un poco más todo me refiero a compactar un poco la parte de selector de pensamiento. En cuanto a altura. En lo que respecta al selector de nivel de pensamiento. Como tal el componente de una barrita, ¿le gustan sus dimensiones? pero, como tal el fondo, es decir toda la cajita como de co selector de pensamiento en su totalidad. Tiene como mucho espacio, hay como una, inclusive, especificación de cada nivel de pensamiento, por ejemplo, intensive, multi-step reasoning and verification. Ese tipo de cosas podrían llegar a quitarlas y bueno, compactar un poquito más. Me gustaría que serás eso. También hay un mal comportamiento que se tiene actualmente. Con respecto a esto de los modelos. O selectores. Y me pasa bastante últimamente. Básicamente cuando reinicio el equipo no quedan guardados los, eh modelos, por así decirlo. Y bueno, tiene que estar haciendo como un refresh. Estricto. Para, eh, que me aparezcan realmente. O a veces me aparece el último que quedó. Por ejemplo, ahora mismo está Gemini Helium. Pero me aparece sin el formato de siempre. O, me aparecía, perdón. Sin el formato de siempre, por ejemplo, sin mayúsculas, con un guión. Es decir, que no estaba correctamente formateado. Eh, me ha pasado harto últimamente, incluso en las conversaciones también se ve a veces así. No se ve como formateado. La idea sería poder dar soporte a estos. Correctos formatos, inclusive si es que no se tiene. Eh, en memoria por ejemplo si es que, sale un nuevo modelo, quiero poder darle soporte sin tener que estar configurando específicamente los modelos. Siempre, entonces, son cosas que tenemos que llegar a corregir."

Evidence (L5):
- `ensureDynamicModels` was never destructured or returned by `useChatSession.ts:138-145,621-629` and never passed through `ChatView.tsx`, `ThreadGrid.tsx`, `SingleThreadPane.tsx`, or `AgentChatShell.tsx` (so T3's picker-open revalidation never ran in the real app).
- `src-tauri/src/chat/models/cache.rs:135` drops disk entries older than `DISK_CACHE_TTL_MS` (4 h) on restart; `provider_models_for` has no stale-while-revalidate fallback when a cold-boot probe is slow or fails.
- `<app_data_dir>/provider_models_cache.json` holds `antigravity|` with `gemini-helium` -> `"Gemini Helium"`, `grok|` with raw `"grok-4.7"`, and `opencode|` with raw `"opencode/deepseek-v4.1-flash-free"` / `"xai/grok-4.7"`.
- `SingleThreadPane.tsx:697` and `ModelPickerPopover.tsx:460,637` fall back to raw model IDs; `subagentNav.ts:80` and `swarmBoardHelpers.ts:66` use regexes requiring a version digit (`gemini-\d+`), so `gemini-helium` and brand-new unseen models stay raw.
- `ModelPickerPopover.tsx:1243,1263` leaves `showDescription` at default `true`, rendering the caption row inside `.kite-model-thinking-panel` (`padding: 12px`, `gap: 8px`).
S6-S8 and T6-T9 opened.
