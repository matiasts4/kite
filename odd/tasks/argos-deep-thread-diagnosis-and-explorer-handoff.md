# Argos Deep Thread Diagnosis & Explorer Handoff

Objective: Equip Argos with bounded, `kite-ctx`-compressed deep thread diagnosis (`inspect_thread`), batched `kite-ctx` `outline`/`slices` file inspection, voice-safe ReAct observation envelopes (`<= 450` tokens), dual actionable return handoffs for explorer subagents and delegated threads across reloads and global/Companion-bar scopes, and full Realtime/Cascaded delegation parity (`mode`, `tier`, project-scoped `handoffKey`).
Status: completed
Module: argos-voice-and-orchestration
Branch: `kite/subagent-59216c27`
Test runner: `npx vitest run src/lib/operator`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code chat_commands::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code ctx_bridge::`, `npx tsc --noEmit`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`.
Does not change protected zones (`src/components/TitleBar.tsx` mode switcher).

## Specs

- **S1 — Deep Bounded `inspect_thread` Tool & Batched `kite-ctx` File Peeks**:
  - Verbatim:
    > "Exponer acción read-only `inspect_thread` en `src/lib/operator/contract.ts`, `toolSuites.ts`, `executor/actions/peekWorkspace.ts`, `planner/prompt.ts` y `voice/realtimeBridge.ts` (`REALTIME_TOOL_NAMES`), aceptando `threadId` o `query` (resolviendo vía `searchWorkspaceThreads`), `allWorkspaces` y profundidad acotada (`maxTurns`, `includeTools`, `includeSubagents`)."
    > "Devolver diagnóstico acotado (status, provider/model/workspace, `pendingApproval`/`needs_you`, turnos recientes, tools fallidos/activos, resumen de `subagentRuns` y `<<ccr:HASH>>` para `read_finding`). Agregar helper compacto en Rust si evita traer transcripts enteros a JS y optimizar `executePeekFilesAction` para usar primitives batched de `kite-ctx` (`outline`/`slices`)."
  - Behavior:
    - Add `InspectThreadActionSchema` (`type: "inspect_thread"`, optional `threadId`, `query`, `allWorkspaces`, `maxTurns` clamped `1..12` default `4`, `includeTools` default `true`, `includeSubagents` default `true`) to `src/lib/operator/contract.ts`, `OPERATOR_NATIVE_TOOLS`, `src/lib/operator/planner/toolSuites.ts` (`inspect` suite), `src/lib/operator/planner/disambiguation.ts` (read-only peek actions), `src/lib/operator/planner/prompt.ts`, `src/lib/operator/executor/index.ts`, `src/lib/operator/executor/actions/peekWorkspace.ts`, and `REALTIME_TOOL_NAMES` in `src/lib/operator/voice/realtimeBridge.ts`.
    - Add minimal Rust Tauri command `inspect_chat_thread_compact` (`src-tauri/src/chat_commands/threads_cmd.rs`, exported in `chat_commands/mod.rs`, registered in `src-tauri/src/main.rs`, typed wrapper in `src/lib/ipc/chat.ts`) returning a bounded diagnostic snapshot (metadata, `status`, `provider`/`model`/`workspaceId`, `pendingApproval`/`pendingUserInput`/`needsYou`, last `maxTurns` turns, active/failed tool calls, bounded `subagentRuns` summary, and bounded digest text) without transferring full transcripts to JS.
    - When `inspect_thread` receives `query` without `threadId`, resolve via `searchWorkspaceThreads`; store the full diagnostic digest in `ctxClient.ccrStoreLocal(...)` (and project/session `sharePut('finding:<threadId>')`) returning `ccrHash` (`<<ccr:HASH>>`) for follow-up `read_finding`.
    - Add minimal Rust Tauri command `ctx_outline_slices` (`src-tauri/src/ctx_bridge.rs`, registered in `src-tauri/src/main.rs`) backed by `kite_ctx::tools::outline_slices::{execute_outline, execute_read_slices}` with strict workspace confinement, expose it in `ctxClient.ts`, and upgrade `executePeekFilesAction` (and `PeekFilesActionSchema` with optional `paths` / `ranges` while preserving single-`path` backwards compatibility) to use batched `outline`/`slices` primitives with graceful fallback.
  - Checks: Vitest tests in `src/lib/operator/contract.test.ts`, `src/lib/operator/planner/toolSuites.test.ts`, `src/lib/operator/executor/actions/argosV2Peek.test.ts`, and Rust tests in `chat_commands::` + `ctx_bridge::`.

- **S2 — Structured ReAct Envelope & Voice-Safe Synthesis (`reactEnvelope.ts`)**:
  - Verbatim:
    > "Formateador dedicado para `inspect_thread` (`<= 450` tokens por salto) preservando estado, causa de error, target de aprobación y `<<ccr:HASH>>` sin obligar a Argos a leer UUIDs ni rutas crudas en voz alta."
  - Behavior:
    - Add a dedicated `inspect_thread` formatter branch in `src/lib/operator/context/reactEnvelope.ts` bounded strictly to `<= 450` tokens (`REACT_OBSERVATION_MAX_TOKENS`), preserving thread title/status/provider/model/workspace, error cause and failed/active tool labels, `pendingApproval` / `pendingUserInput` / `needs_you` target, recent turn & subagent summaries, and `<<ccr:HASH>>` reference.
    - Keep spoken summaries and formatted labels voice-safe (human-readable thread title, basenames/labels, no raw UUIDs or deep filesystem paths forced into speech).
  - Checks: Vitest tests in `src/lib/operator/context/reactEnvelope.test.ts` verifying `<= 450` token budget, preserved failure/approval/CCR pointer fields, and absence of raw UUIDs/paths in spoken summary.

- **S3 — Dual Actionable Returns & Reload Persistence for Subagents and Delegated Threads**:
  - Verbatim:
    > "Al cerrarse un subagente o thread delegado, guardar: (a) output completo en `ccrStoreLocal` + `sharePut('finding:<threadId>')` con `<<ccr:HASH>>`, y (b) registro accionable en `WorkingContext` con `findingsSummary` (voz) + `actionableDigest` (`<= 450` chars) + `ccrHash`."
    > "Persistir `trackedSubagents` entre recargas (igual que `delegatedThreadWatcher.ts`) y soportar scopes globales/Companion-bar sin `boundThreadId`."
  - Behavior:
    - Extend `SubagentFindingRecord` in `src/lib/operator/context/workingContext.ts` with `actionableDigest?: string` (clamped `<= 450` chars) and surface it concisely alongside `findingsSummary` and `<<ccr:HASH>>` in `formatWorkingContextForPrompt`.
    - In `src/lib/operator/subagentReturnWatcher.ts`: persist `trackedSubagents` in `localStorage` across reloads (lazy hydration + TTL/size pruning mirroring `delegatedThreadWatcher.ts`), store full output in `ctxClient.ccrStoreLocal(...)` + `ctxClient.sharePut('finding:<childThreadId>', ...)` with `<<ccr:HASH>>`, write `findingsSummary` + `actionableDigest` (`<= 450` chars) + `ccrHash` into `WorkingContext`, and support global/Companion-bar scopes when `boundThreadId` is absent (using a stable scope key such as `global` / `companion:<workspaceId>`).
    - In `src/lib/operator/delegatedThreadWatcher.ts`: on settlement, perform the exact same dual persistence (`ccrStoreLocal` + `sharePut('finding:<threadId>')` with `<<ccr:HASH>>`, and `WorkingContext` entry with `findingsSummary`, `actionableDigest <= 450` chars, and `ccrHash`), and support global/Companion-bar scopes without requiring `boundThreadId`.
  - Checks: Vitest tests in `src/lib/operator/subagentReturnWatcher.test.ts`, `src/lib/operator/delegatedThreadWatcher.test.ts`, and `src/lib/operator/context/contextMemoryPhase2.test.ts`.

- **S4 — Realtime & Cascaded Delegation Parity (`realtimeBridge.ts`, `launchThread.ts`)**:
  - Verbatim:
    > "Extender `TALKER_THINKER_TOOLS` (`call_thinker_agent`) con `mode: 'explore' | 'execute' | 'odd'` y `tier: 'worker' | 'orchestrator'`, y asegurar que `launch_thread` publique siempre `handoffKey` por proyecto cuando exista workspace."
  - Behavior:
    - Add `'inspect_thread'` to `REALTIME_TOOL_NAMES` in `src/lib/operator/voice/realtimeBridge.ts`.
    - Extend `call_thinker_agent` parameters in `TALKER_THINKER_TOOLS` with `mode` (`enum: ['explore', 'execute', 'odd']`) and `tier` (`enum: ['worker', 'orchestrator']`), and propagate both cleanly in `executeThinkerCall` (e.g., `mode: 'odd'` sets `oddMode: true` on `launch_thread`, `mode: 'explore'` routes explorer behavior, `tier` forwards cleanly to the validated action).
    - Ensure `executeLaunchThreadAction` (`src/lib/operator/executor/actions/launchThread.ts`) always publishes a project-scoped `handoffKey` via `ctxClient.sharePut(key, ..., { scope: 'project', scopeId: resolvedWorkspaceId })` whenever a workspace exists (synthesizing a deterministic key when the caller omitted one) and returns `handoffKey` in `receipt.data`.
  - Checks: Vitest tests in `src/lib/operator/voice/realtimeBridge.test.ts` and `src/lib/operator/executor/executor.test.ts` / `argosV2Peek.test.ts`.

## Tasks

- [x] **T1** (`S1`, Risk: `item 3 (Shared Contracts — new Tauri IPC commands inspect_chat_thread_compact and ctx_outline_slices + operator contract schema)`): Add Rust `inspect_chat_thread_compact` and `ctx_outline_slices` helpers + typed IPC wrappers + `inspect_thread` action across contract, toolSuites, disambiguation, planner prompt, peekWorkspace (including batched `outline`/`slices` for `executePeekFilesAction`), executor, and `realtimeBridge.ts` with RED->GREEN unit tests.
- [x] **T2** (`S2`, Risk: `none`): Add dedicated `<= 450`-token voice-safe `inspect_thread` formatter in `src/lib/operator/context/reactEnvelope.ts` with unit tests.
- [x] **T3** (`S3`, Risk: `item 4 (Concurrency — reload-persisted watcher maps and settlement deduplication across global/Companion-bar scopes)`): Implement dual CCR/share + `WorkingContext` (`findingsSummary` + `actionableDigest <= 450` chars + `ccrHash`) handoffs, `trackedSubagents` localStorage reload persistence, and global/Companion-bar scope support in `workingContext.ts`, `subagentReturnWatcher.ts`, and `delegatedThreadWatcher.ts` with RED->GREEN tests.
- [x] **T4** (`S4`, Risk: `item 3 (Shared Contracts — TALKER_THINKER_TOOLS schema and launch_thread handoffKey publication)`): Extend `call_thinker_agent` with `mode` and `tier`, add `inspect_thread` to `REALTIME_TOOL_NAMES`, and guarantee project-scoped `handoffKey` publication in `launchThread.ts` with unit tests.
- [x] **T5** (`S1-S4`, Risk: `none`): Register new Tauri commands in `src-tauri/src/main.rs`, run Vitest, targeted Cargo tests, `tsc --noEmit`, `verify:ipc`, `verify:design`, `audit-references.mjs --check`, and independent read-only `sentinel` review.

## Log

- **L1 (2026-12-08)**:
  > "ODD 1 — `odd/tasks/argos-deep-thread-diagnosis-and-explorer-handoff.md` (crear antes de editar código)
  > 1. Tool `inspect_thread` profunda y comprimida con `kite-ctx`: Exponer acción read-only `inspect_thread` en `src/lib/operator/contract.ts`, `toolSuites.ts`, `executor/actions/peekWorkspace.ts`, `planner/prompt.ts` y `voice/realtimeBridge.ts` (`REALTIME_TOOL_NAMES`), aceptando `threadId` o `query` (resolviendo vía `searchWorkspaceThreads`), `allWorkspaces` y profundidad acotada (`maxTurns`, `includeTools`, `includeSubagents`). Devolver diagnóstico acotado (status, provider/model/workspace, `pendingApproval`/`needs_you`, turnos recientes, tools fallidos/activos, resumen de `subagentRuns` y `<<ccr:HASH>>` para `read_finding`). Agregar helper compacto en Rust si evita traer transcripts enteros a JS y optimizar `executePeekFilesAction` para usar primitives batched de `kite-ctx` (`outline`/`slices`).
  > 2. Envelope ReAct estructurado & síntesis voice-safe (`src/lib/operator/context/reactEnvelope.ts`): Formateador dedicado para `inspect_thread` (`<= 450` tokens por salto) preservando estado, causa de error, target de aprobación y `<<ccr:HASH>>` sin obligar a Argos a leer UUIDs ni rutas crudas en voz alta.
  > 3. Retornos duales accionables para subagentes de exploración y threads delegados (`subagentReturnWatcher.ts`, `delegatedThreadWatcher.ts`): Al cerrarse un subagente o thread delegado, guardar: (a) output completo en `ccrStoreLocal` + `sharePut('finding:<threadId>')` con `<<ccr:HASH>>`, y (b) registro accionable en `WorkingContext` con `findingsSummary` (voz) + `actionableDigest` (`<= 450` chars) + `ccrHash`. Persistir `trackedSubagents` entre recargas (igual que `delegatedThreadWatcher.ts`) y soportar scopes globales/Companion-bar sin `boundThreadId`.
  > 4. Paridad Realtime & Cascaded (`realtimeBridge.ts`, `launchThread.ts`): Extender `TALKER_THINKER_TOOLS` (`call_thinker_agent`) con `mode: 'explore' | 'execute' | 'odd'` y `tier: 'worker' | 'orchestrator'`, y asegurar que `launch_thread` publique siempre `handoffKey` por proyecto cuando exista workspace."
- **L2 (2026-12-08 — Verification & Closeout Evidence)**:
  - Rust unit suites (`--bin kite-code`): `ctx_bridge::` 9/9 passed; `chat_commands:: -- --test-threads=1` 27/27 passed.
  - Vitest (`src/lib/operator/**` full operator matrix): 59 test files, 629 tests passed (42 subdir files / 411 tests + 5 root files / 85 tests + 12 remaining files / 133 tests, including new RED->GREEN tests for `inspect_thread`, `executePeekFilesAction` batched `outline`/`slices`, `reactEnvelope`, `workingContext`, `subagentReturnWatcher`, `delegatedThreadWatcher`, `realtimeBridge`, and `launchThread`).
  - Static gates: `npx tsc --noEmit` PASS; `npm run verify:ipc` PASS (0 broken IPC contracts); `npm run verify:design` PASS (0 errors, 0 warnings); `audit-references.mjs --check` PASS (0 reference leaks).
  - Independent read-only Sentinel review (`thread:5763505e-ac2e-4cfb-a564-f8f5e956b3cf`): `VERDICT: APPROVE`.
  - Risk: item 3 (Shared Contracts — new Tauri commands `inspect_chat_thread_compact` & `ctx_outline_slices`, additive `inspect_thread` / `call_thinker_agent` schema extensions; covered by `verify:ipc`, `tsc`, Cargo & Vitest suites) and item 4 (Concurrency — persisted `trackedSubagents` watcher & settlement deduplication; covered by reload/settlement Vitest tests).
