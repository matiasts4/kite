# High-Signal Agent Suggestions, Silence-by-Default Filtering & Behavior-First Summaries

Objective: Eliminate low-value routine suggestion noise across all proactive agents by enforcing a silence-by-default (`HEARTBEAT_OK`) quality bar, backend significance filtering (`impact`), token-level semantic deduplication against both active pending and dismissed topics, strict per-run (`<=2`) and active-inbox (`<=5`) caps, and a clean 2-layer presentation separating plain-language behavioral summaries on suggestion cards from full technical evidence and executable specifications inside the Detail view.
Branch: `feat/agents-platform-v4`.
Status: completed
Module: autonomous-agents-and-proactive-platform
Agent Impact: Alters `src-tauri/src/dispatch/mcp.rs` (`kite_agent_suggest` schema adding `summary`, `technical_details`, `impact`), `src-tauri/src/agent_suggestions.rs` (Look-Around instruction suffix, significance gate, semantic dedup, inbox caps), `src-tauri/src/agent_mind/memory.rs` (high-signal suggestion & behavior-first summary rules), and role templates (`ship-guard`, `product-owner`, `evolution-architect`, `workspace-chief-of-staff`, `odd-architect`, `discovery-architect`) in both `src-tauri/src/agent_templates.rs` and `src/components/views/agents/agentTemplatesCatalog.ts`, bumps `AGENT_CONTRACT_VERSION` (`4 -> 5`) in `src-tauri/src/agent_reconcile.rs`, and requires passing `npm run verify:agent-contracts`.
Test runner: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 agent_suggestions:: dispatch::mcp:: agent_mind:: agent_templates:: agent_reconcile::`, `npx tsc --noEmit`, `npx vitest run src/components/views/agents/AgentSuggestionsPanel.test.tsx src/components/views/agents/AgentProposalDetailView.test.tsx src/components/views/agents/AgentTemplatesGallery.test.tsx src/lib/i18n/i18n.test.ts`, `npm run verify:ipc`, `npm run verify:agent-contracts`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`, Desktop CDP E2E (`agents-routines` / `campaigns`) + visual inspection.
Does not modify protected zones (`src/components/TitleBar.tsx`).

---

## Specs

### S1 — High-Signal Significance Gate, Semantic Deduplication & Noise Caps (`src-tauri/src/agent_suggestions.rs`, `src-tauri/src/dispatch/mcp.rs`)
- **Verbatim**:
  > "Uno de los temas que me gustaría también llegar a mejorar y corregir es el tema de las sugerencias. Creo que actualmente en cada una de las rutinas que se recorren se dan sugerencias. Y eso en sí no está tan, tan bien. Básicamente porque no toda sugerencia es buena. Debemos pasar ciertos filtros o cosas, por ejemplo. Si la sugerencia que me hace shipguard es, ok, tenemos bastantes archivos modificados líneas de código modificadas. Eh, deberíamos hacer commits y luego hacer push, básicamente. Si ese es el único tipo de sugerencia que me da, perfecto, está correcto. Pero si son cosas mucho más granulares o insignificantes pasan a ser como incorrectos y no deberíamos tener ruido en sugerencias que no son significantes. Lo mismo para cada uno de los agentes, entonces, si no se encuentra algo correcto en que hacer no debería dar las sugerencias como tal."
- **Behavior**:
  1. **Additive Backwards-Compatible Schema (`AgentSuggestion`)**:
     - Add optional `#[serde(default)]` fields (camelCase JSON):
       - `summary: Option<String>` (`MAX_SUMMARY_CHARS = 360`) — concise plain-language behavior summary for the card face.
       - `technical_details: Option<String>` (`MAX_WHY_CHARS = 2000`) — detailed technical rationale, evidence, affected paths/symbols, and constraints for the Detail view.
       - `impact: Option<String>` — normalized to `"high"` or `"medium"`.
     - Preserve `title`, `why`, `ask`, `link` for 100% backwards compatibility with existing persisted `suggestions.json`. When `why` is empty on creation and `technical_details` or `summary` is supplied, populate `why` from `technical_details` (falling back to `summary`).
     - Support `summary`, `technicalDetails`/`technical_details`, and `impact` across `ParsedSuggestionPayload` (`:::suggestion`), `create_agent_suggestion_at`, `update_agent_suggestion_at`, and MCP `kite_agent_suggest`.
  2. **Low-Signal Rejection Gate**:
     - Any suggestion with `impact` matching `"low" | "trivial" | "minor" | "nit" | "nitpick" | "cosmetic" | "noise"` (case-insensitive) is rejected before persistence (`created: false, suppressed: true, reason: "Low-impact or granular finding suppressed; only high-signal proposals are surfaced."`) and ignored during `extract_suggestions_from_output_at`.
     - Normalize `"critical" | "major" | "high"` -> `"high"` and `"moderate" | "medium"` -> `"medium"`.
  3. **Token-Level Semantic Deduplication (`Jaccard >= 0.55` & `>= 2` shared topic tokens)**:
     - Normalize titles into topic token sets (lowercased, punctuation stripped, EN/ES stopwords and standalone numbers excluded so *"Commit 14 modified files"* and *"Commit 18 modified files"* match).
     - **Against `dismissed_titles`**: exact normalized match OR semantic match suppresses creation (`created: false, suppressed: true, reason: "...dismissed..."`).
     - **Against active `pending` suggestions**: exact normalized match OR semantic match **merges/refreshes the existing pending suggestion in place** (updating non-empty `summary`/`why`/`technical_details`/`ask`/`link`/`impact` and `updated_at_unix_ms`) instead of creating a duplicate card or firing a redundant desktop notification, returning `created: false, suppressed: true, updated: true, deduplicated: true, suggestion: updated`.
  4. **Hard Noise Caps**:
     - `MAX_SUGGESTIONS_PER_EXTRACTION: usize = 2`: `extract_suggestions_from_output_at` persists at most 2 new suggestions per routine run, sorting `"high"` impact candidates ahead of `"medium"`/unspecified.
     - `MAX_PENDING_SUGGESTIONS_PER_AGENT: usize = 5`: `create_agent_suggestion_at` and `extract_suggestions_from_output_at` suppress new creations when `count_pending(&store) >= 5` (after checking whether the candidate merges into an existing pending item), instructing the agent to `update`/`resolve`/`delete` existing items before adding new ones.
- **Checks**: Cargo unit tests in `agent_suggestions::tests` and `dispatch::mcp::tests` covering low-impact rejection, semantic dedup against dismissed & pending (including numeric count changes), in-place pending merge without inflating `pendingCount`, per-extraction cap (`<=2` with high-impact priority), and active pending cap (`<=5`).

### S2 — Silence-by-Default Look-Around Prompt, MCP Tool Guidance & Agent Mind Policy (`src-tauri/src/agent_suggestions.rs`, `src-tauri/src/dispatch/mcp.rs`, `src-tauri/src/agent_mind/memory.rs`)
- **Behavior**:
  1. Update `build_look_around_instruction_suffix_with_workspace_at`:
     - Put **Silence by Default (`HEARTBEAT_OK`)** first: most runs should produce zero suggestions and respond solely with `HEARTBEAT_OK`.
     - State explicit per-run (`max 1–2`) and active-inbox (`max 5`) budgets plus the high-signal role-aligned filter (forbid granular nitpicks, style tweaks, or minor incremental churn).
     - Specify the 2-layer payload format (`title`, behavior-focused `summary` with zero file paths/code internals, technical `technicalDetails`/`why`, executable `ask`, and `impact: "high" | "medium"`).
  2. Update `kite_agent_suggest` MCP definition in `src-tauri/src/dispatch/mcp.rs` with `summary`, `technical_details`, `impact` properties and concise silence-by-default + behavior-first card vs technical detail guidance.
  3. Update `src-tauri/src/agent_mind/memory.rs` (`## Proposal & Builder Language` & `## Autonomy & Macro-Approval Policy`) so ALL agents follow the high-signal filter (`HEARTBEAT_OK` when nothing material qualifies) and the behavior-summary vs technical-spec separation across every routine mode.
- **Checks**: Cargo tests in `agent_suggestions::tests`, `agent_mind::tests`, and `dispatch::mcp::tests`.

### S3 — Behavior-First Suggestion Cards vs Technical Specification Detail View (`src/lib/ipc/agentSuggestions.ts`, `AgentSuggestionsPanel.tsx`, `AgentProposalDetailView.tsx`, `agent-suggestions.css`, `agentControlPanel.ts`)
- **Verbatim**:
  > "Lo mismo también en el cómo se presentan las sugerencias. La idea es mostrar cosas bastante simplificadas o generales, por ejemplo. En el evolution architect, implementar mejoras en el sistema de contexto que implementamos. No tan específicas, tal vez, o no tan técnicas en cuanto a cómo las diga el agente en cuanto a sugerencias. Ahora, claro, las especificaciones sí tienen que ser técnicas claramente. O su detalle sí tiene que ser más técnico. Pero en cuanto a la explicación como tal, la idea es que sea como más en cuanto al comportamiento y no tanto a cómo va a ser implementada en profundidad en el código."
- **Behavior**:
  1. **Typed IPC (`src/lib/ipc/agentSuggestions.ts`)**: extend `AgentSuggestion`, `CreateAgentSuggestionParams`, `UpdateAgentSuggestionParams`, and `CreateAgentSuggestionResponse` with optional `summary`, `technicalDetails`, `impact`, `updated`, `deduplicated`, `reason`.
  2. **Clean Behavior-First Cards (`AgentSuggestionsPanel.tsx` & `agent-suggestions.css`)**:
     - Display `item.title` + behavior-level `summary` (falling back to a compact plain-text version of `item.why` for legacy items), clamped cleanly to 3 lines (`-webkit-line-clamp: 3`) with zero vertical bloat.
     - Show a subtle high-impact badge (`High impact` / `Alto impacto`) when `item.impact === 'high'`.
     - Keep raw local file paths (`src-tauri/...`, `src/...`) OFF the compact scanning card face (reserve local path chips and technical evidence for `AgentProposalDetailView`; external `https://` URLs remain cleanly accessible inside Detail view as well).
     - When queuing to a campaign (`To campaign`), forward the technical specification (`suggestion.technicalDetails || suggestion.why || suggestion.ask || suggestion.summary || suggestion.title`).
  3. **Technical Detail View (`AgentProposalDetailView.tsx`)**:
     - Render distinct structured sections when inspecting a suggestion:
       1. **Overview / What changes** (`suggestion.summary`, when present).
       2. **Technical Details & Evidence** (`suggestion.technicalDetails || suggestion.why`, omitting duplication if identical to `summary`), rendered as Markdown.
       3. **Technical Specification / Kickoff Prompt** (`suggestion.ask`) with `Copy prompt`.
       4. **Reference** (`suggestion.link`) with clickable file preview or external link.
  4. **Bilingual EN/ES Parity**: add localized keys in `src/lib/i18n/messages/agentControlPanel.ts` passing `i18n.test.ts`.
- **Checks**: Vitest `AgentSuggestionsPanel.test.tsx`, `AgentProposalDetailView.test.tsx`, `i18n.test.ts`, `npx tsc --noEmit`, `verify:design --strict`.

### S4 — Agent Surface Reconciliation (`AGENT_CONTRACT_VERSION` `4 -> 5`, Role-Specific Signal Thresholds in Rust & TS Templates)
- **Behavior**:
  1. Update `ship-guard`, `product-owner`, `evolution-architect`, `workspace-chief-of-staff`, `odd-architect`, and `discovery-architect` in BOTH `src-tauri/src/agent_templates.rs` and `src/components/views/agents/agentTemplatesCatalog.ts` (100% repo-agnostic, exact Rust/TS parity) to embed role-specific high-signal thresholds and silence-by-default discipline (`HEARTBEAT_OK` when no material threshold is met; behavior-first suggestion summaries with technical specs in detail).
  2. Bump template versions (`ship-guard`, `odd-architect`, `discovery-architect`: `2 -> 3`; `workspace-chief-of-staff`, `product-owner`, `evolution-architect`: `4 -> 5`) and bump `AGENT_CONTRACT_VERSION` (`4 -> 5`) in `src-tauri/src/agent_reconcile.rs`.
  3. Update affected contract tests (`agent_reconcile.rs`, `AgentTemplatesGallery.test.tsx`) and pass `npm run verify:agent-contracts`.
- **Checks**: `npm run verify:agent-contracts`, Cargo tests `agent_templates::` & `agent_reconcile::`, Vitest `AgentTemplatesGallery.test.tsx`.

---

## Tasks

- [x] **T1** (`S1, S2`, Risk: `item 1, item 3 (additive AgentSuggestion fields, semantic dedup & inbox caps, kite_agent_suggest MCP schema)`): Upgrade `src-tauri/src/agent_suggestions.rs` and `src-tauri/src/dispatch/mcp.rs` with `summary`/`technical_details`/`impact`, low-impact rejection, token-Jaccard semantic deduplication (suppress dismissed variants, merge/refresh pending variants in place), `<=2` per-extraction & `<=5` active-pending caps, silence-by-default 2-layer Look-Around prompt suffix, and Rust unit tests.
- [x] **T2** (`S3`, Risk: `item 3 (AgentSuggestionsPanel card simplification, AgentProposalDetailView behavior vs technical sections, typed IPC & EN/ES i18n)`): Update `src/lib/ipc/agentSuggestions.ts`, `AgentSuggestionsPanel.tsx`, `agent-suggestions.css`, `AgentProposalDetailView.tsx`, and `src/lib/i18n/messages/agentControlPanel.ts`, plus unit tests (`AgentSuggestionsPanel.test.tsx`, `AgentProposalDetailView.test.tsx`).
- [x] **T3** (`S4`, Risk: `item 3 (AGENT_CONTRACT_VERSION 4->5, agent_mind policy, Rust/TS template catalog parity)`): Update `src-tauri/src/agent_mind/memory.rs`, `src-tauri/src/agent_templates.rs`, `src/components/views/agents/agentTemplatesCatalog.ts`, and `src-tauri/src/agent_reconcile.rs` (`AGENT_CONTRACT_VERSION = 5`), passing `npm run verify:agent-contracts` and Cargo/Vitest suites.
- [x] **T4** (`S1–S4`, Risk: `item 2, item 3 (integrated Cargo/Vitest/IPC/design/agent-contracts/sanitizer gates & Desktop CDP visual verification)`): Run full integrated verification (`cargo test`, `vitest`, `tsc`, `verify:ipc`, `verify:agent-contracts`, `verify:design --strict`, `audit-references --check`, Desktop CDP E2E + PNG verification), confirm `TitleBar.tsx` untouched, and close ODD.

---

## Log

- **L1 (2026-12-10 — Diagnosis & User Authorization)**:
  > "Uno de los temas que me gustaría también llegar a mejorar y corregir es el tema de las sugerencias. Creo que actualmente en cada una de las rutinas que se recorren se dan sugerencias... Si la sugerencia que me hace shipguard es, ok, tenemos bastantes archivos modificados líneas de código modificadas, deberíamos hacer commits y luego hacer push... perfecto. Pero si son cosas mucho más granulares o insignificantes pasan a ser incorrectos y no deberíamos tener ruido... En cuanto a la explicación como tal, la idea es que sea más en cuanto al comportamiento y no tanto a cómo va a ser implementada en profundidad en el código. Ahora, las especificaciones sí tienen que ser técnicas claramente."
  > "si vamos con eso"
  - Verified root causes in `src-tauri/src/agent_suggestions.rs` (exact-title-only dedup, no impact gate, `MAX_SUGGESTIONS_PER_AGENT = 100` with no active cap, prompt pushing low-bar technical dumps) and `AgentSuggestionsPanel.tsx` / `agent-suggestions.css` (unclamped `why` + raw local paths on card face).
  - Authored `odd/tasks/high-signal-suggestions-and-behavior-summaries.md` (`S1–S4`, `T1–T4`) prior to editing source code.
- **L2 (2026-12-10 — Implementation, Visual Polish & Full Verification Closeout)**:
  - Implemented `S1–S4` across `agent_suggestions.rs`, `dispatch/mcp.rs`, `agent_mind/memory.rs`, `agent_templates.rs`, `agent_reconcile.rs` (`AGENT_CONTRACT_VERSION = 5`), `agentTemplatesCatalog.ts`, `agentSuggestions.ts`, `AgentSuggestionsPanel.tsx`, `agent-suggestions.css`, `AgentProposalDetailView.tsx`, `agent-hub.css`, and `agentControlPanel.ts`.
  - Visual PNG inspection of `01b2-agent-proposal-detail-1366x840.png` caught a 2-line wrap on the `Copy prompt` button beside the long spec heading; polished heading to `Technical Specification` / `Especificación técnica` and added `white-space: nowrap; flex-shrink: 0;` on `.agent-proposal-detail__copy-btn`.
  - **Observed Verification Results (`T1–T4` all `[x]`)**:
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 agent_suggestions:: agent_templates:: agent_reconcile:: agent_mind::tests::instruction_document agent_mind::tests::compiled_instructions agent_items_and_suggestions_mcp` -> **PASS (`23/23` tests, `0` failed)**.
    - `cargo build --manifest-path src-tauri/Cargo.toml --bin kite-code` -> **PASS** (`Finished dev profile`).
    - `npx tsc --noEmit` -> **PASS (`0` errors)**.
    - `npx vitest run` (`AgentSuggestionsPanel`, `AgentProposalDetailView`, `AgentControlPanel`, `AgentTemplatesGallery`, `i18n`) -> **PASS (`5/5` files, `39/39` tests; post-polish re-run `4/4` files, `26/26` tests)**.
    - `npm run verify:ipc` -> **PASS**; `npm run verify:agent-contracts` -> **PASS (`25` templates, `17` skills, `5` starters, `0` violations)**; `verify:design --strict` -> **PASS (`0` errors, `0` warnings)**; `audit-references --check` -> **PASS (`[AUDIT CLEAN]`, `578` files)**; `TitleBar.tsx` -> **untouched**.
    - Desktop CDP E2E `AGENTS-ROUTINES-01` -> **PASS (`71.4s`)** (`test-results/e2e/2026-12-10T23-59-09-553Z/AGENTS-ROUTINES-01`) + visual PNG verification of `01b1-agent-suggestions-populated-1366x840.png` & `01b2-agent-proposal-detail-1366x840.png`.
  - **Risk**: `item 1, item 2, item 3` (additive `AgentSuggestion` persistence schema, semantic dedup & inbox caps, MCP `kite_agent_suggest` schema, `AGENT_CONTRACT_VERSION = 5`) mitigated by `23/23` Cargo tests, `39/39` Vitest tests, `verify:agent-contracts`, `verify:ipc`, `verify:design --strict`, `[AUDIT CLEAN]`, and live Desktop CDP E2E + PNG inspection.
- **L3 (2026-12-10 — Backlog Cleanup, Stale Auto-Expiry, Noise Gate & Batch Dismiss)**:
  > "Al mostrarme todas las propuestas, noto mucha complejidad visual... todas las propuestas son, no actualizables, quiero decir que no se van como descartando. La idea sería que no se generaran tantas... no hay que mandar propuestas o sugerencias simplemente en cada discusión... si se detecta cosas pequeñas, no deberían llegar a proponerse y ni colocarse como sugerencias."
  - Added 7-day stale pending auto-expiration (`STALE_PENDING_TTL_MS`) and legacy overflow capping (`MAX_PENDING_SUGGESTIONS_PER_AGENT = 5`, keeping highest-impact/newest) in `prune_stale_and_excess_pending` invoked on `list_agent_suggestions_at` and `create_agent_suggestion_at`.
  - Strengthened `is_granular_nitpick_noise` gate for non-`high` impact proposals across both `create_agent_suggestion_at` and `extract_suggestions_from_output_at`.
  - Added `dismiss_all_agent_suggestions_at` / `dismiss_all_agent_suggestions` and exposed `agent.suggestions.dismiss_all` over Remote RPC (`src-tauri/src/remote/rpc.rs`).
