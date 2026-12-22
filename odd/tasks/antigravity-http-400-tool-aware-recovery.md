# Antigravity HTTP 400 Tool-Aware Recovery & Memory Rule Hardening

- **Slug**: `antigravity-http-400-tool-aware-recovery`
- **Status**: `completed`
- **Module**: `src-tauri/src/chat/runtime/antigravity_recovery.rs`, `src-tauri/src/chat/runtime/antigravity_fallback.rs`, `src-tauri/crates/kite-ctx/src/harness/rules.rs`, `src-tauri/crates/kite-ctx/src/memory_mcp.rs`
- **Scope Tier**: Tier 1/2 (Runtime recovery contract, MCP tool schema parity, and host memory protocol rule)
- **Branch**: `feat/linux-port-and-remote-nodes`
- **Agent Impact**: Updates `KITE_MEMORY_PROTOCOL_RULE` (`kite-ctx` harness rule) to prefer parallel singular `mem_judge` over `mem_judge_many` over `call_mcp_tool` bridges, and adds the missing `relation` enum + deprecation notice to `mem_judge_many`'s MCP `inputSchema` while keeping the tool handler intact for compatibility. Run `npm run verify:agent-contracts` and resync host rules via `kite harness sync` (with backups).
- **Risk**: `item 3 (updates mem_judge_many MCP inputSchema metadata to match mem_judge enum and internal recovery prompt prefix contract shared with subagents/transcript.rs)`
- **Test runner**: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx memory_mcp harness`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 antigravity_recovery:: antigravity_planner_error::`, `npm run verify:agent-contracts`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`.

---

## Specs

- **S1 — Tool-aware continuation recovery for HTTP 400 `INVALID_ARGUMENT`**:
  - Verbatim:
    > "transport error (InvalidArgument, HTTP 400): Request contains an invalid argument.: INVALID_ARGUMENT (code 400): Request contains an invalid argument."
    > "Se supone que nosotros ya habíamos corregido este error, pero al parecer no se hizo tan bien. Tenemos que analizar qué pasó. Cómo corregir completamente y no volver a tener este error nunca más."
  - Behavior:
    - Extract failing tool signatures from `failed_step.tool_calls` (normalizing `call_mcp_tool` as `mcp:<ServerName>/<ToolName>` and ignoring built-in sibling tools when MCP calls are present, since 0/60,502 non-MCP steps hit HTTP 400 in local transcripts).
    - Count consecutive prior failed `PLANNER_RESPONSE` steps hitting overlapping failing tool signatures with HTTP 400 `INVALID_ARGUMENT`, skipping `USER_INPUT` and `SYSTEM_MESSAGE` steps so manual `"continua"` retries retain failure history, and stopping at the first `GENERIC` or successful `PLANNER_RESPONSE`.
    - Build a targeted continuation prompt:
      - No tool calls -> legacy generic `MID_STREAM_RECOVERY_PROMPT`.
      - Contains `mem_judge_many` -> immediately prohibit `mem_judge_many` on retry #1 (suggest singular `mem_judge` or skipping bookkeeping, preserving any independent sibling tool names); on repeated failure (`>= 2`), instruct skipping pending memory conflict judgments entirely and delivering the final reply.
      - Any other MCP tool -> name the failing tool(s); on retry #1 prohibit repeating the exact batched/nested call unchanged and ask to split/simplify; on repeated failure (`>= 2`), instruct skipping it if optional and delivering the response.
    - `is_internal_recovery_prompt` MUST match both the legacy exact prompt and any tool-aware prompt prefix so `chat/subagents/transcript.rs` continues filtering internal recovery prompts out of user chat bubbles.
  - Checks: `antigravity_recovery::` unit tests covering single & repeated `mem_judge_many` loop (including across manual `"continua"` `USER_INPUT`), mixed parallel batch (`update_steps` + `mem_judge_many` + `kite_subagent_run`), non-`mem_judge_many` nested MCP tool (`kite_swarm`), empty `tool_calls` legacy fallback, and `subagent_transcript_hides_internal_recovery_prompt_as_user_bubble`.

- **S2 — Eliminate the primary trigger (`mem_judge_many` over `call_mcp_tool`)**:
  - Verbatim:
    > "Eh, sí, quiero que continuemos con absolutamente todo eso. La idea sería llegar a corregir y, bueno, no obtener nunca más este tipo de errores. Realmente."
  - Behavior:
    - Keep `mem_judge_many` registered and functional in `memory_mcp.rs` for backward compatibility, remote sync, and direct callers.
    - Add the matching `relation` `enum` (`supersedes | fixes | conflicts_with | compatible | related | scoped | not_conflict`) to `mem_judge_many.inputSchema.properties.verdicts.items.properties.relation` and mark its `description` deprecated over tool-proxy bridges in favor of parallel singular `mem_judge` calls.
    - Update `KITE_MEMORY_PROTOCOL_RULE` in `src-tauri/crates/kite-ctx/src/harness/rules.rs` to instruct agents to resolve pending candidates via parallel singular `mem_judge` calls and avoid `mem_judge_many` over `call_mcp_tool` proxies.
    - Sync updated managed rule blocks to local host configs (`kite harness sync` / CLI) without touching unrelated custom rules.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx memory_mcp harness` and `npm run verify:agent-contracts`.

---

## Tasks

- [x] **T1** (`S1`, Risk: `item 3 (internal recovery prompt matcher shared with subagents/transcript.rs)`, route: `inline`): Write RED unit tests in `src-tauri/src/chat/runtime/antigravity_recovery_tests.rs` for tool-aware prompts, repeated-failure escalation across `USER_INPUT`, mixed batches, and transcript hiding.
- [x] **T2** (`S1`, Risk: `item 3 (antigravity_recovery internal contract)`, route: `inline`): Expose `pub(crate) fn extract_unquoted_arg_str` in `antigravity_fallback.rs` and implement tool extraction, consecutive-failure counting, `build_recovery_prompt`, and prefix matching in `antigravity_recovery.rs`.
- [x] **T3** (`S2`, Risk: `item 3 (mem_judge_many MCP inputSchema metadata and KITE_MEMORY_PROTOCOL_RULE)`, route: `inline`): Add `relation` enum + deprecation warning in `memory_mcp.rs` (with test in `memory_mcp_tests.rs`) and update `KITE_MEMORY_PROTOCOL_RULE` in `harness/rules.rs` (with harness assertion if appropriate).
- [x] **T4** (`S1, S2`, Risk: `item 6 (verification gates)`, route: `inline`): Run `kite-ctx` tests, `kite-code` `antigravity_recovery::` & `antigravity_planner_error::` tests, `npm run verify:agent-contracts`, `npm run verify:design`, and `node .kite/sanitizer/audit-references.mjs --check`.
- [x] **T5** (`S2`, Risk: `item 5 (host rule sync)`, route: `inline`): Sync updated `KITE_MEMORY_PROTOCOL_RULE` into host rules (verifying backup/diff safety), update ODD checkboxes and `## Log` with observed outputs, and note that rebuilding/installing `kite-code.exe` is needed to put the Rust runtime fix live in desktop.

---

## Log

- **L1 (2026-12-19 — Forensics)**:
  - Located thread `8c67cd56-2c05-48b8-9aad-1d0cf9ab108e` (`Consumo de contexto y compactación`, brain `3c63d0b5-e986-4002-9e9c-069922d05ac4`).
  - Surveyed all 70,137 local `PLANNER_RESPONSE` steps: 10/10 HTTP 400 `INVALID_ARGUMENT` aborts occurred on `call_mcp_tool` (0/60,502 non-MCP), 9/10 specifically on `mem_judge_many` (375 calls, 2.4%), 1/10 on `kite_swarm` (`view_json`, 10,185 output tokens), 0/117 on singular `mem_judge`, 0/15 on direct `mem_judge_many`, 0/2,208 on `kite_batch_search`.
  - In `3c63d0b5`, `b207e26` fired its 2 auto-retries twice (steps `263/266/269`, then user `"continua"`, then `272/275/278`, with `cache_read_tokens: 0` at step `272`) — 6/6 consecutive aborts because `MID_STREAM_RECOVERY_PROMPT` did not name or forbid repeating the failing `mem_judge_many` call.
  - User authorized implementation verbatim:
    > "Eh, sí, quiero que continuemos con absolutamente todo eso. La idea sería llegar a corregir y, bueno, no obtener nunca más este tipo de errores. Realmente."
- **L2 (2026-12-19 — RED -> GREEN Implementation, Gates & Host Rule Sync)**:
  - Observed RED before production edits:
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 antigravity_recovery::` failed compilation with 15 errors (`E0425`/`E0560`/`E0609`) for missing `build_recovery_prompt`, `failed_tools`, `consecutive_tool_failures`.
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx -- initialize_tools_list_and_content_length_framing managed_rule_modules_fit_budget_and_preserve_user_text` failed (`0 passed; 2 failed`).
  - Applied minimal fixes:
    - `src-tauri/src/chat/runtime/antigravity_fallback.rs`: widened `extract_unquoted_arg_str` to `pub(crate)`.
    - `src-tauri/src/chat/runtime/antigravity_recovery.rs`: added `TOOL_AWARE_RECOVERY_PREFIX`, updated `is_internal_recovery_prompt`, added `extract_failed_tool_signatures` (ignores built-in sibling tools when MCP calls exist), `count_consecutive_invalid_arg_tool_failures` (skips `USER_INPUT`/`SYSTEM_MESSAGE` so manual `"continua"` preserves streak), `build_recovery_prompt`, and wired into `try_recover_mid_stream_planner_error_with`.
    - `src-tauri/crates/kite-ctx/src/memory_mcp.rs`: added matching `relation` enum to `mem_judge_many` and deprecation note pointing callers to parallel singular `mem_judge`.
    - `src-tauri/crates/kite-ctx/src/harness/rules.rs`: updated `KITE_MEMORY_PROTOCOL_RULE` to mandate parallel singular `mem_judge` and warn against `mem_judge_many` over tool-proxy bridges.
  - Observed GREEN verification:
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx -- memory_mcp harness` -> `test result: ok. 20 passed; 0 failed`.
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 antigravity_recovery:: antigravity_planner_error::` -> `test result: ok. 17 passed; 0 failed; 0 ignored; 2387 filtered out`.
    - `npm run verify:agent-contracts` -> `[PASS] Zero agent contract or Rust/TS catalog parity violations.`
    - `npm run verify:design` -> `[PASS] Zero blocking design/hygiene violations in target scope.` (`Errors: 0`).
    - `node .kite/sanitizer/audit-references.mjs --check` -> `[AUDIT CLEAN] Scanned 725 file(s). Zero reference leaks detected.`
  - Synced the exact single managed `mem_judge` line to 7 local host rule files (`~/.gemini/config/rules/kite-01-memory.md`, `~/.gemini/GEMINI.md`, `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.cursor/rules/kite-memory.mdc`, `~/.config/opencode/AGENTS.md`, `~/.grok/GROK.md`) with full pre-edit backups saved in session scratch (`host-rule-backups/`).
  - Note: rebuilding/reinstalling `kite-code.exe` (and restarting Kite Code) is required to activate the updated Rust runtime recovery logic and refreshed `mem_judge_many.json` MCP schema in desktop sessions; host rules are already live for new sessions.
