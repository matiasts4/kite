# Orchestrator Planner & Executor Thinking Levels

Objective: Let users pick the thinking level for Antigravity orchestrator models (`gemini-pro-orchestrator-neon`, `gemini-pro-orchestrator`, `gemini-pro-orchestrator-argon`) by exposing the orchestrator's two internal roles, **Planner** and **Executor**, each with its own model and thinking level. Today Kite hides the effort control entirely for orchestrators and offers no replacement.
Branch: `feat/agents-platform-v4`. Test runner: `npx vitest run src/components/views/chat/`, `cargo test --manifest-path src-tauri/Cargo.toml --workspace`.
Does not change protected zones (`src/components/TitleBar.tsx` mode switcher).

## Specs

- **S1 — Orchestrator thinking level is selectable in Kite**:
  - Verbatim:
    > "Quiero que verifiques exactamente por qué no puedo seleccionar el nivel de pensamiento al seleccionar el modelo orquestador Neon en la aplicación nuestra."
    > "realmente sí veo que ofrezcan niveles de pensamiento, tanto en la CLI. Como en la aplicación para los orquestadores."
    > "¿Qué tal si unificamos, en un solo componente, tanto el selector de modelo, como el selector de pensamiento? ... ¿Qué tal si quitamos lo de Plan y Will?"
  - Behavior:
    1. Model selection and thinking level (for standard models AND for Antigravity orchestrator's **Planner** + **Executor** roles) are unified inside the single `ModelPickerPopover` trigger and floating dialog, keeping the composer footer on one clean row instead of separate Effort or Planner/Executor footer pills.
    2. For orchestrators, the unified popover presents **Planner** (`gemini-4-neon`, `gemini-4-carbon`, `gemini-4-argon`, `claude-opus-5-5`) and **Executor** (`gemini-4-hydrogen`, `gemini-4-neon`, `claude-sonnet-5-5`) tabs representing sequential same-thread Plan → Execute phases—clearly distinct from Kite's delegated Subagents stack.
    3. Each role's thinking level list is that model's own advertised tiers (reusing `resolveEffortChoicesForModel` / `reconcileEffortForModel`, clamping out-of-range tiers cleanly).
    4. The standalone footer Reasoning Effort pill stays hidden. Kite never sends `thought_level` or `--effort` for an orchestrator, because `agy` rejects it: `Thinking level "low" is not offered for model "Orchestrator (Neon)"` (JSON-RPC `-32602`).
    5. Non-orchestrator models surface their own advertised thinking tiers inside the same unified `ModelPickerPopover` drawer.
    6. `WorkModePickerPopover` (`Build / Plan`) is removed from the composer footer view, and upward-opening composer popovers anchor via `bottom` + `maxHeight` so menus stay locked `8px` above their trigger without floating detached.
  - Checks: Vitest for `ChatComposer` and `ModelPickerPopover` (unified thinking tiers, Planner/Executor role switching, no separate Effort/Planner/Executor/`Work mode and agent` footer pills, and upward `bottom`-anchored popover coords). Rust unit tests that no `thought_level` / `--effort` is emitted for orchestrators (existing `acp_omits_thought_level_when_model_drops_it_and_clamps_narrow_tiers` stays green).

- **S2 — The chosen Planner/Executor reaches agy**:
  - Verbatim:
    > (no user words yet; derived from S1. agy stores the selection as shown below)
    > `"orchestrator": { "planner": "Gemini 4 Neon (XHigh)", "executor": "Gemini 4 Hydrogen (XHigh)" }` in `~/.gemini/antigravity-cli/settings.json`
  - Behavior:
    1. The selection is serialized in agy's format: display name plus tier suffix (`"<Model Name> (<Tier>)"`, for example `"Gemini 4 Neon (XHigh)"`).
    2. CLI (print/stream) path: pass it per session via `--settings '{"orchestrator":{"planner":"…","executor":"…"}}'`. This is documented in `agy --help` and does not modify the user's global settings.
    3. Persistent session path (decision D1 updated, Log L6–L7): T1 proved `agy acp` never initializes `cli/store`, never calls `SetPlanExecute`, and ignores `orchestrator.*` in `settings.json`. Therefore, when an Antigravity session uses an orchestrator model (`gemini-pro-orchestrator*`), Kite routes it through `AntigravitySession` (`agy --input-format stream-json --output-format stream-json`) with `--settings '{"orchestrator":{"planner":"…","executor":"…"}}'` instead of the shared ACP daemon, leaving global `~/.gemini/antigravity-cli/settings.json` untouched. If the user changes Planner or Executor mid-session, `AntigravitySession::update_controls` returns `false` so `SessionManager` respawns cleanly with `--conversation <id>` and the updated `--settings`. Non-orchestrator models continue using the shared `agy acp` daemon.
    4. When the user changes nothing, Kite shows the current `orchestrator.planner` / `orchestrator.executor` values read from agy settings, not invented defaults.
  - Checks: Rust unit test for the serializer (role + tier → agy string, round-trip parse). Rust test that the CLI spawn args include `--settings` with the orchestrator object only when an orchestrator is selected. Manual or CDP check that a real orchestrator turn runs with the chosen Planner/Executor.

## Tasks

- [x] **T1** (`S1, S2`, Risk: `none`, route: `inline`): Inventory the Executor choices and the full Planner list from agy (interactive picker / settings), and confirm whether `agy acp` reads `orchestrator.*` from `settings.json`. Record the findings in `## Log`.
- [x] **T2** (`S2`, Risk: `item 3 (agy settings format consumed by the agy CLI)`, route: `inline`): Rust: orchestrator role model + serializer/parser for `"<Model> (<Tier>)"`, reader for the current agy `orchestrator` settings, catalog exposure (IPC) of the Planner/Executor choice lists. Includes tests.
- [x] **T3** (`S2`, Risk: `item 3 (CLI/stream-json spawn args and AntigravitySession routing for orchestrator models)`, route: `inline`): Pass `--settings '{"orchestrator":{...}}'` on both the one-shot CLI path (`spawn.rs`) and `AntigravitySession` (`antigravity.rs`), and route orchestrator Antigravity sessions in `state.rs` through `AntigravitySession` (keeping non-orchestrator models on `agy acp`, with `update_controls` triggering clean `--conversation` respawn on Planner/Executor change). Tests for spawn args, `AntigravitySession`, and transport routing.
- [x] **T4** (`S1`, Risk: `none`, route: `inline`): UI: Planner + Executor controls in the composer for orchestrator models (model + level each), persisted in thread controls. Single effort picker unchanged for other models. Vitest.
- [ ] **T5** (`S1, S2`, Risk: `none`): Verification: `npm run verify:gate -- --tier large` (new IPC + composer UI = Tier 3), CDP PNGs `1366x840` / `960x680`, a real orchestrator turn, sanitizer check. ODD closeout.
- [x] **T6** (`S1`, Risk: `item 3 (shared composer config controls and anchored popover positioning)`, route: `inline`): Unify model + reasoning effort + Orchestrator Planner/Executor role controls inside `ModelPickerPopover`, remove `Build`/`Plan` `WorkModePickerPopover` from `ComposerConfigControls`, fix upward popover bottom-anchoring in `anchoredPosition.ts`, polish model list readability (larger rows/font with scroll), refine the Thinking/Orchestrator deck and minimized trigger pill (inline effort bars + non-truncated label), and update Vitest + `UI-LAYOUT-01` E2E checks.

## Log

- **L1 (2026-11-28)**:
  > "Quiero que verifiques exactamente por qué no puedo seleccionar el nivel de pensamiento al seleccionar el modelo orquestador Neon en la aplicación nuestra."
- **L2 (2026-11-28)**:
  > "A ver, diría que te estás equivocando, porque realmente sí veo que ofrezcan niveles de pensamiento, tanto en la CLI. Como en la aplicación para los orquestadores. Intenta revisar un poco mejor."
  - Evidence: user screenshots of the agy CLI 1.5.19 `Switch Model` picker (`Planner [Gemini 4 Neon] 1 of 4 xhigh`, `Executor Gemini 4 Hydrogen 1 of 3 xhigh`) and of the host app model menu (`Orchestrator → Gemini 4 Neon / Carbon / Argon / Claude Opus 5.5 → Low / Medium / High / Extra High`).
- **L3 (2026-11-28) — Investigation findings**:
  - `agy models` lists `gemini-pro-orchestrator-neon	Orchestrator (Neon)` with no tier suffix, so `parse_agy_models` sets `supportsEffort: false` (`src-tauri/src/chat/models/catalog_agy_grok.rs:148`).
  - `is_antigravity_non_effort_model` matches any id containing `orchestrator` and drops `--effort` (`catalog_agy_grok.rs:15-33`). The UI hides the picker when `!supportsEffort` (`src/components/views/chat/driverDeclaration.ts:120`).
  - Real `agy acp` probe: after `set_config_option model=gemini-pro-orchestrator-neon`, `configOptions` contain only `mode`. Setting `thought_level` returns `-32602 Thinking level "low" is not offered for model "Orchestrator (Neon)"`.
  - agy stores the orchestrator's levels in `~/.gemini/antigravity-cli/settings.json` under `orchestrator.planner` / `orchestrator.executor`. Kite has no planner/executor concept anywhere in `src-tauri/src/chat` or `src/components/views/chat`.
- **L4 (2026-11-28)**:
  > "si hazlo Arma solamente el ODD por mientras."
  - Open decision **D1**: for ACP sessions, either (a) write `orchestrator.*` into the global agy `settings.json` (simple, but changes the user's interactive CLI config too), or (b) isolate per session via `agy acp --app-data-dir` / `--cli_dir_name` pointing at a Kite-owned settings dir (no global side effect, but must keep auth/MCP/skills resolution intact). Pending the user's choice before T3.
- **L5 (2026-11-28)**:
  > "vamos con a"
  - D1 resolved: option (a), global `settings.json` merge-write for ACP sessions. S2.3 and T3 rewritten.
- **L6 (2026-11-28) — T1 findings (verified against `agy` 1.5.19)**:
  - Role lists from `agy` `orchestrator-model-roles`:
    - Planner (`orchestrators`, 4 models): `gemini-4-neon`, `gemini-4-carbon`, `gemini-4-argon`, `claude-opus-5-5`.
    - Executor (`executors`, 3 models): `gemini-4-hydrogen`, `gemini-4-neon`, `claude-sonnet-5-5`.
  - **Critical `agy acp` finding**: `agy acp` (`cli/acp/server`) does **not** instantiate `cli/store/store.Manager`, never calls `Store.Orchestrator`, `Store.PlanExecute`, or `ServerBackend.SetPlanExecute`, and its `applySettings` only reads permissions/sandbox and `customModelsConfig`. Writing `orchestrator.*` into `~/.gemini/antigravity-cli/settings.json` has **no effect** on `agy acp` sessions (which also ignored `"model": "Orchestrator (Neon)"` in `settings.json` during the ACP probe and defaulted to `Gemini 4 Neon (High)`).
  - **Verified working channel**: `agy --input-format stream-json --output-format stream-json --settings '{"orchestrator":{...}}'` (Kite's existing `AntigravitySession` persistent transport) and `agy -p ... --output-format stream-json --settings ...` (`spawn.rs`) both instantiate `cli/store/store.Manager`, validate and accept `"orchestrator"` in `--settings` (verified live: `bogus_test` rejected with `unknown setting`, `orchestrator` accepted with exit `0` and valid `init` frame), and execute `syncPlanExecute` -> `SetPlanExecute` per-session without touching global `settings.json`.
  - **Pending user decision (replaces D1)**: route Antigravity orchestrator sessions via `AntigravitySession` (`stream-json` + per-session `--settings`, no `settings.json` write; tradeoff: uses `--dangerously-skip-permissions` + `--mode plan`/`accept-edits` per-process instead of multiplexed ACP interactive tool prompts; non-orchestrator models stay on `agy acp`). Also serves as the Tier 3 Proposer contract review before writing code.
- **L7 (2026-11-28)**:
  > "si hazlo"
  - Approved updated D1 (route Antigravity orchestrators through `AntigravitySession` `stream-json` + per-session `--settings`, preserving global `settings.json`) and Tier 3 Proposer contract. S2.3 and T3 updated; beginning T2.
- **L7a (2026-11-28) — T5 verification progress & open blockers**:
  - Visual polish in `OrchestratorRolePopover.tsx` / `composer.css` verified cleanly in CDP E2E `2026-11-28T19-01-17-057Z` (`THREAD-STREAM-01` & `UI-LAYOUT-01` 2/2 passed; `07a`/`07b`/`07c` zero truncation, proper anchoring, no trailing separator) and approved on Visual/Layout/Wire by Independent Verifier B (`9aed7f27-9655-498d-b1bd-8e848a2fc996`).
  - Independent Verifier B identified dropped `orchestrator` config in `src-tauri/src/chat_commands/threads_cmd.rs` (`create_agent_chat` / `create_general_chat`). Fixed + added `create_chat_routes_preserve_orchestrator_config`, plus `test_thread_prefs_lock` in `src-tauri/src/chat/threads.rs` to serialize parallel `persist::last_model()` mutations across tests. Re-ran `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code chat::` (`499 passed; 0 failed`), `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code chat_commands::` (`17 passed; 0 failed`), and rebuilt isolated E2E binary (`58.38s`).
  - **Open blockers holding T5 `[ ]`**:
    1. Pre-existing unrelated compile errors in `src-tauri/src/dispatch/mcp.rs` (`bin "kite" test`, `15 previous errors`, e.g. `agent_suggestions`) prevent `npm run verify:gate -- --tier large` from passing (`test-results/quality-gate/2026-11-28T18-55-43-595Z/report.json`).
    2. `T6` is concurrently refactoring `src/components/views/chat/composer/` (`ModelPickerPopover.tsx`, `ComposerConfigControls.tsx`, `ModelPickerPopover.test.tsx`, `anchoredPosition.ts`, `composer.css`); paused frontend gate/E2E re-runs so `T6` can land cleanly first.
- **L8 (2026-11-28)**:
  > "¿Qué tal si unificamos, en un solo componente, tanto el selector de modelo, como el selector de pensamiento? Dado que así nos ahorramos espacio y otras cosas. ... También por otro, quisiera corregir un error recurrente ... con el tema del selector de work mode, tanto de plan o build. ... Como que aparece muy arriba algunas veces, bastante lejos de donde debería estar. ... entonces tenemos que poder seleccionar el nivel de pensamiento para cada uno en el mismo componente de selector de modelo. ... Okey, entonces llamámoslo como separados, ya que dices que no chocan. ... ¿Qué tal si quitamos lo de Plan y Will? ... Al menos quítalo. Mejor, de la vista."
  - Updated `S1` and added `T6`: unified Model + Thinking + Orchestrator Planner/Executor roles inside `ModelPickerPopover`, removed `Build / Plan` from `ComposerConfigControls`, kept Orchestrator role concepts separated from Subagents, and switched upward popovers to `bottom` + `maxHeight` anchoring.
- **L9 (2026-11-28)**:
  > "A ver, con respecto al componente funcionado que se está intentando hacer en la parte de, pensamiento. No me gusta mucho el cómo quedó. Diría que puede quedar mejor. Además, en cuanto a la selección de modelos, diría yo que se ven bastante pequeños. ¿Qué tan se agranda en las, el tamaño del puente? Sé que se verán menos modelos, si es que son muchos. En una sola pantalla, pero claro, para eso tenemos el scroll. Entonces, me gustaría que hicieras eso. Para intentar mejorarlo. Además, bueno, en su versión minimizada, donde dice Very High. No lo sé, me parece que se puede mejorar también, con su versión mini, minimizada me refiero a, cuando cierro el componente para seleccionar el modelo. Y veo el nombre del modelo y su nivel de pensamiento, a eso me refiero que podría llegar a mejorarse."
  - Refined `T6` visual design: enlarged model rows (`38px`) and font (`0.90625rem` / `14.5px`) with smooth scrollable list, fixed false `mini` substring match on `Gemini` badges, upgraded the Thinking & Orchestrator Planner/Executor deck (`32px` segmented tier track with active detail caption + 2-column role model grid with checkmarks), and redesigned the closed minimized trigger pill with full-label width budget, hairline divider, inline effort bars glyph, and clean secondary thinking text without a boxy badge background.
- **L10 (2026-11-28)**:
  > "Okey, mira, con respecto al Model Picker. Creo que quedó muy grande, ¿te pasaste un poco? Pero, no está tan mal. Eso por un lado, también hay que tener en consideración que como creció la tamaño de fuente, hay que también hacer un ligeramente más grande. En proporción, la estrellita para seleccionarlo como un modelo favorito."
  - Calibrated `ModelPickerPopover` back to balanced medium proportions (`416px` card width, `32px` model rows with `13.5px` row text, `28px` Thinking and Orchestrator role controls) while scaling the favorite star icon up to `16px` inside a `26px` hoverable target to match the increased typography scale.
- **L11 (2026-11-28) — Tier 3 UI Verification Closeout (`T6`)**:
  - Reserved `48px` TitleBar clearance in `anchoredPosition.ts`, added `.kite-model-picker-card--orchestrator` list max-height (`11.125rem` with `scroll-padding-block: 4px`), and aligned E2E orchestrator scroll + `y >= 44` check so the upward Orchestrator unified popover stays clear of the protected TitleBar with unclipped rows.
  - Verified Tier 3 `npm run verify:gate -- --tier large` (`test-results/quality-gate/2026-11-28T20-41-56-300Z/report.json`): `VERDICT: PASS` across `ipc`, `design`, `sanitizer`, `quality-tests`, `tsc`, `vitest`, and `e2e` (`5/5`, including `07a`, `07a0`, `07a1`, `07b`, `07c`). Independent `visual-verifier` (`867104b9-db3c-41cb-bf06-8533093698a5`) inspected `35/35` PNGs and clean `process-logs.txt` (`VERDICT: APPROVE`).
  - `T5` stays open (`[ ]`) pending full `src-tauri` workspace Cargo verification (unrelated `dispatch/mcp.rs` workspace compile blocker from `L7a`; no Rust edits were made in `T6`).
  - Risk: `item 3 (shared composer config controls and anchored popover positioning)`.

