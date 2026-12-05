# Thread Smart Titles & Full-Text Conversation Search

Objective: Replace raw first-prompt truncation with a reliable, fast, multi-layer semantic thread title system (native provider titles + isolated ACP daemon / fast HTTP LLM engine + ES/EN local heuristic fallback) that establishes a strong initial title and evolves cleanly on real topic shifts (`KEEP` hysteresis), alongside persistent SQLite FTS5 full-text search with highlighted message snippets across all threads (including dehydrated ones) in the sidebar and chat rail.
Branch: `feat/agents-platform-v4`. Test runner: `cargo test --manifest-path src-tauri/Cargo.toml chat:: persist`, `npx vitest run src/components/sidebar/ThreadRoster.test.tsx src/components/views/chat`, `npm run verify:gate -- --rebuild-rust`.
Does not change protected zones (`TitleBar.tsx` mode switcher).

## Specs

- **S1 — Improved Local Heuristic & Filler Stripping (Provisional + Offline Fallback)**:
  - Verbatim:
    > "Y bueno, el nombre también no es muy... asociable a la conversación, sino que simplemente muestra las primeras palabras. Que le entrego el prompt."
  - Behavior:
    - Derive an instant `"provisional"` title on the first substantive human user prompt by stripping markdown markers, code fences, greetings, and ES/EN conversational filler preambles (e.g., `"Me gustaría..."`, `"Quiero que..."`, `"Podés..."`, `"Can you please..."`, `"I want to..."`) when substantive topic text remains, cleanly truncated to max 60 chars.
    - Serve as the deterministic offline/error fallback when background LLM title generation is unavailable, disabled, or times out.
    - Never overwrite manual user renames (`titleOrigin === "user"`).
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml chat::title_gen` and `chat::threads`.

- **S2 — Reliable 3-Layer Semantic Title Engine (Native Provider + Fast HTTP / Isolated ACP Daemon + Offline Fallback)**:
  - Verbatim:
    > "Prefiero lo recomendado que sería utilizar un modelo rápido en segundo plano, podríamos utilizar el. Gemini 4, Hydrogen en low."
    > "Porque como tal el sistema actualmente no está funcionando. Quiero decir, no me regenera los nombres. Eh, la idea es que me regenere nombres intuitivos."
  - Behavior:
    - **Layer 1 (Native Provider Title Ingestion — Zero Extra Cost)**: Add `TransportEvent::TitleUpdated(String)` and project `session_info_update.title` (Antigravity ACP, generic ACP engine, Grok) and `thread/name/updated` (Codex app-server) into live thread title updates (`titleOrigin: "provider"`) via `apply_provider_title_if_eligible`, ignoring low-signal greeting-only threads and never overwriting manual `"user"` renames.
    - **Layer 2 (Fast Direct HTTP + Isolated Warm ACP Daemon)**:
      - Fast HTTP path (`reqwest::blocking`) using configured Kite provider API keys (`gemini` / `openai` / `anthropic`) when available (~350 tokens, sub-second, 10s timeout).
      - Isolated warm ACP daemon pool (`agy acp --stdio --disable-telemetry --include-default-customizations=false` with `gemini-4-hydrogen-low`) that opens a clean `session/new`, runs one title prompt, and closes via `session/close` — keeping the daemon warm at 0ms boot with zero cross-thread history bleed and realistic timeouts (`30s` cold / `15s` warm) instead of the broken `12s` cold-kill timeout loop.
      - Log all worker/HTTP/timeout/sanitization failures explicitly via `chat_log` (zero silent error swallowing).
    - **Layer 3 (Deterministic Offline Fallback)**: Clean ES/EN filler-stripping heuristic marked `titleOrigin: "generated"` so it can later upgrade to `"llm"` when connectivity/quota returns.
    - Per-thread in-flight dedup guard; re-check `titleOrigin !== "user"` before persisting so manual renames are never clobbered.
    - Skip background auto-titling for subagent child threads (`parentThreadId`), swarm workers (`swarmId`), and side chats (`sideChat`).
    - On success, persist `title` + `titleOrigin` + evolution metadata without distorting sidebar turn-recency order, update FTS5 search index, and emit `chat-thread-title-updated` (`{ threadId, title, titleOrigin, updatedAtUnixMs }`).
    - Never mass-regenerate historical threads on startup; respect `KITE_DISABLE_LLM_TITLES=1` and keep test runs isolated from real CLI/network spawns.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml chat::title_gen chat::persistent chat::acp_engine chat::session`.

- **S3 — Sliding-Window Context, Topic-Shift Evolution (`KEEP` Hysteresis) & End-to-End "Regenerate title"**:
  - Verbatim:
    > "En cuanto a los nombres asignados a las conversaciones... Quiero que trabajemos en, desarrollar mejoras a, toda esta parte."
    > "Que vayan acorde con lo que estuvimos haciendo... y, si es que, por ejemplo, la conversación sigue cambiando. Es decir, se enfoca en otro punto. O área distinta. Se actualiza después... la idea es que se genere un buen nombre desde el inicio."
  - Behavior:
    - **Sliding-Window `build_title_context`**: Build a bounded (~1,400 chars) representative transcript excerpt containing a short initial-goal anchor (Turn 1) PLUS the latest 2–3 substantive human prompts, recent completed assistant excerpts, and concise file/area touch hints from recent tool items — used for both background evolution and manual regeneration.
    - **Topic-Shift Evolution with Hysteresis**: Persist lightweight evolution fields (`titleTurnCount`, `titleRevision`, `titleAnchorTokens`) on the thread.
      - Establish an initial semantic title on the first substantive turn (leaving greeting-only threads in `"placeholder"` until a substantive prompt arrives).
      - Re-evaluate automatically only at evolution checkpoints (e.g., turn 3, then every +3 substantive turns up to max revision cap 4) when lexical Jaccard overlap between recent prompts and `titleAnchorTokens` drops below `0.20` (strong topic pivot signal).
      - Pass `Current title: "<title>"` in the evolution prompt instructing the model to reply exactly `KEEP` if the conversation remains within the same topic/goal, or output a concise 3–6 word updated title only on a genuine pivot. `KEEP` updates `titleTurnCount`/`titleAnchorTokens` without flickering the UI.
      - Never auto-overwrite `titleOrigin === "user"`.
    - **Manual `regenerate_chat_thread_title`**: Hydrates the thread, builds sliding-window context across the conversation's current focus (never passing `KEEP`), invokes Layer 2 semantic generator (or Layer 3 heuristic fallback), persists `titleOrigin: "llm"` (or `"generated"` on fallback) + updated evolution metadata, updates FTS5 search index, emits `chat-thread-title-updated`, and returns the updated thread.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml chat::title_gen chat::threads chat_commands_tests`.

- **S4 — Persistent SQLite FTS5 Full-Text Search (`studio.sqlite`)**:
  - Verbatim:
    > "Bueno, básicamente no puedo buscar, por ejemplo, una palabra que esté en alguna de las conversaciones, sino que tiene que ser simplemente el nombre. Cosa que, no es de mucha ayuda."
  - Behavior:
    - Add rebuildable FTS5 virtual table `thread_search_fts` (`tokenize = 'unicode61 remove_diacritics 2'`) indexing `thread_id`, `workspace_id`, `profile_id`, `archived`, `updated_at_unix_ms`, `title`, `provider_model`, and concatenated human `user` + `assistant` message text.
    - Auto-backfill from persisted `threads` table on startup when unindexed so dehydrated old threads are searchable immediately.
    - Keep `thread_search_fts` transactionally synced in `persist.rs` (`upsert_threads_into_tx` and `prune_absent_threads`).
    - Sanitize arbitrary user queries safely (no FTS5 syntax errors on quotes, punctuation, paths, hyphens, or reserved operators), support accent-insensitive + prefix matching (`term*`), BM25 ranking (title > provider/model > body, recency tie-break), and return matched snippet + `matchedItemId` + `matchedItemRole` for content hits.
    - Expose `#[tauri::command] search_chat_threads(request: Option<Value>)` registered in `src-tauri/src/main.rs` returning `{ query, matches: [{ threadId, title, matchSource, snippet, matchedItemId, matchedItemRole, rank }] }`.
    - Unify `chat::thread_index::search_threads` with FTS5 so dispatch/MCP search also sees dehydrated threads.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml chat::search_fts persist chat::thread_index`.

- **S5 — Sidebar & Rail Full-Content Search UI + Live Title Sync**:
  - Verbatim:
    > "también a lo que sería la búsqueda de los nombres en los threads. O conversaciones. Bueno, básicamente no puedo buscar, por ejemplo, una palabra que esté en alguna de las conversaciones, sino que tiene que ser simplemente el nombre."
  - Behavior:
    - Add typed `searchChatThreads` in `src/lib/ipc/chat.ts` via `invokeCommand('search_chat_threads', ...)`.
    - Subscribe to `chat-thread-title-updated` in `src/App.tsx` and `src/components/views/chat/useChatSession.ts` to patch thread titles live without full reload.
    - In `ThreadRoster.tsx` and `ChatRail.tsx`, keep instant client-side accent-insensitive title/provider/model filter and run debounced (~140ms) `searchChatThreads` with stale-response cancellation for queries >= 2 chars; log IPC failures explicitly (zero silent `catch {}`).
    - Display a compact 1-line highlighted snippet (`<mark>`) below the thread title for content matches using `visual-language.css` tokens (trimming excessive lead-in text so the highlighted match remains visible inside the 216–252px sidebar while preserving the full excerpt on `title` hover), bypass `+N more` collapse during active search, use compact non-clipping placeholder `"Search threads…"` with `aria-label="Search threads"` and `title="Search threads and message content"`, and on click open the thread and scroll to `matchedItemId` when present.
  - Checks: `npx vitest run src/components/sidebar/ThreadRoster.test.tsx src/components/views/chat` and `npm run verify:design` + `npm run verify:ipc`.

- **S6 — Tier 3 Verification Gate, CDP E2E & Visual Audit**:
  - Verbatim:
    > "si continua completamente, Puedes implementar utilizando varias subagentes en paralelo igualmente"
  - Behavior:
    - Add/extend Desktop CDP E2E scenario proving full-content sidebar search (matching body text absent from title, showing snippet, opening thread) and title updates cleanly at `1366x840` and `960x680`.
    - Pass `npm run verify:gate -- --rebuild-rust`, Independent Visual Verifier audit (`APPROVE`), and `node .kite/sanitizer/audit-references.mjs --check`.
  - Checks: `npm run verify:gate -- --rebuild-rust`, `node .kite/sanitizer/audit-references.mjs --check`.

- **S7 — Internal Origin Hygiene & Intuitive Title UX (Sidebar + Thread Header)**:
  - Verbatim:
    > "como podemos mejorar el sistema de cambio de nombre de los threads? la idea esque sea algo bastante intuitivo... si hagamoslo"
  - Behavior:
    - Support optional `origin` (`"user"` default, or `"provisional"`) in `rename_thread_with_origin` / `rename_chat_thread` / `rename_agent_chat_thread` so Voice Mode (`"Sesión de voz"` and raw first-line draft) and automated `launch_thread` set `titleOrigin: "provisional"` instead of permanently locking `"user"`.
    - Expose `titleOrigin` in `summary_of` (`ChatThreadSummary`), `ChatThread` / `ExtendedChatThread`, and `chat-thread-title-updated` live updates.
    - Track regeneration pending state per thread (`regeneratingThreadIds`) rather than disabling all threads globally while keeping backward-compatible `titlePending`.
    - Add a compact 26px **Regenerate title** button in `SingleThreadHeader.tsx` alongside the inline rename control (with subtle spinning state while regenerating and manual-lock tooltip when `titleOrigin === "user"`), enable context-menu regeneration on any thread in `ThreadRoster.tsx`, add a brief token-compliant title-update shimmer animation when a live title update arrives, and show non-intrusive toast feedback when a manual regenerate falls back to local heuristics.
    - Never touch protected `TitleBar.tsx` mode switcher; strictly follow `AGENTS.md` semantic radius/height tokens.
  - Checks: `npx tsc --noEmit`, `npx vitest run`, `npm run verify:design`, `npm run verify:ipc`, Desktop CDP E2E & Independent Visual Verifier.

## Tasks

- [x] **T1** (`S1`, Risk: `none`, route: `delegated` — parallel Worker A): Implement ES/EN conversational filler-stripping heuristic title derivation (`src-tauri/src/chat/title_gen.rs` + `src-tauri/src/chat/threads.rs`) and deterministic unit tests. (Verified: `chat::title_gen` 9/9 + `chat::threads` 17/17 PASS.)
- [x] **T2** (`S2, S3`, Risk: `item 4 (async background title worker, warm process pool lifecycle, and race guard against user renames)`, route: `delegated` — parallel Worker A + parent wiring): Implement dedicated warm `gemini-4-hydrogen --effort low` title worker, post-turn async trigger (`settle.rs`), `chat-thread-title-updated` event emission, upgraded `regenerate_chat_thread_title`, app-exit shutdown hook, and Rust unit/race tests. (Verified: `chat::title_gen` 9/9 + `chat_commands` 17/17 PASS.)
- [x] **T3** (`S4`, Risk: `item 1 (new rebuildable FTS5 virtual table & startup backfill in studio.sqlite) & item 3 (shared persist.rs & thread_index.rs search contract)`, route: `delegated` — parallel Worker B + parent wiring): Implement `src-tauri/src/chat/search_fts.rs`, SQLite FTS5 schema/backfill/transactional sync in `src-tauri/src/persist.rs`, unified `thread_index.rs` search, and `search_chat_threads` IPC command in `chat_commands` + `main.rs` with Rust tests (dehydrated stubs, accents, punctuation). (Verified: `chat::search_fts` 6/6 + `chat::thread_index` 1/1 + `persist` 16/16 + `verify:ipc` PASS.)
- [x] **T4** (`S5`, Risk: `item 3 (shared ThreadRoster, ChatRail, App, and useChatSession state)`, route: `delegated` — parallel Worker C): Implement `searchChatThreads` IPC wrapper, `chat-thread-title-updated` live listener, debounced full-content search + highlighted snippet UI in `ThreadRoster.tsx` & `ChatRail.tsx`, scroll-to-matched-item handler, and Vitest tests. (Verified: 127/127 Vitest + `tsc --noEmit` + `verify:design` 0 errors.)
- [x] **T5** (`S6`, Risk: `none`, route: `inline`): Add/extend Desktop CDP E2E coverage (`scripts/e2e/specs/thread-search-titles.e2e.mjs`, `scripts/e2e/fake-driver/{setup.mjs,driver.mjs}`, `scripts/quality/gate.config.json`, `docs/qa/catalog.md`) for full-content thread search and title live-update. (Verified: `2026-12-03T20-18-48-351Z` 3/3 PASS [`THREAD-SEARCH-TITLES-01`, `THREAD-STREAM-01`, `UI-LAYOUT-01`]; `2026-12-03T20-21-08-371Z` 1/1 PASS with centered `<mark>` snippet; `2026-12-03T20-42-09-490Z` `DESKTOP-SMOKE-01` & `THREAD-SEARCH-TITLES-01` PASS.)
- [x] **T6** (`S6`, Risk: `none`, route: `delegated` — Independent Verifier): Superseded by **T10** after the v2 3-layer title engine, topic-shift evolution, and UX upgrade.
- [x] **T7** (`S2, S3, S7`, Risk: `item 4 (warm ACP daemon pool lifecycle, timeouts, and async title evolution race guards) & item 3 (shared threads.rs summary_of and rename_chat_thread optional origin contract)`, route: `delegated` — parallel Worker 1): Upgrade `src-tauri/src/chat/title_gen.rs` to 3-layer engine (fast HTTP with configured keys + isolated `agy acp --stdio --disable-telemetry --include-default-customizations=false` daemon pool with 30s cold / 15s warm timeout + explicit `chat_log` diagnostics + sliding-window context + topic-shift Jaccard hysteresis & `KEEP` protocol + subagent/swarm exclusion + `apply_provider_title_if_eligible`), update `threads.rs` (`rename_thread_with_origin`, `titleOrigin` in `summary_of`), `threads_cmd.rs`, and `settle.rs`, with comprehensive Rust unit tests. (Verified: `cargo test` 114/114 PASS across `chat::title_gen`, `chat::threads`, `chat::session`, `chat_commands_tests`, `chat::acp_engine`, `antigravity_acp`, `grok`, `codex_app_server`.)
- [x] **T8** (`S2`, Risk: `item 3 (shared SessionTransport TransportEvent enum and ACP/Codex/Grok frame parsers)`, route: `delegated` — parallel Worker 2): Add `TransportEvent::TitleUpdated(String)` in `session/types.rs` and `session/manager.rs`, project native `session_info_update.title` (`antigravity_acp.rs`, `acp_engine/transport.rs`, `grok.rs`) and `thread/name/updated` (`codex_app_server.rs`), and wire `"titleUpdated"` in `runtime/turn.rs` to `apply_provider_title_if_eligible`, with Rust parser & transport tests. (Verified: included in 114/114 Rust PASS.)
- [x] **T9** (`S7`, Risk: `item 3 (shared ThreadRoster, ChatRail, SingleThreadHeader, App, useChatSession, Voice & launchThread callers)`, route: `delegated` — parallel Worker 3): Expose `titleOrigin` across TS types & live event sync, switch to per-thread `regeneratingThreadIds`, add compact 26px Regenerate Title button & manual-lock cue in `SingleThreadHeader.tsx`, enable any-thread regenerate & live shimmer in `ThreadRoster.tsx`/`ChatRail.tsx`, surface fallback toast feedback in `useAppSidebarHandlers.ts`, and pass `origin: 'provisional'` from Voice (`SingleThreadPane.tsx`, `AgentChatShell.tsx`) and `launchThread.ts`, with Vitest tests. (Verified: `tsc --noEmit` PASS, Vitest 7/7 files / 163/163 PASS, `verify:ipc` PASS, `verify:design` 0 errors, `audit-references.mjs` CLEAN.)
- [x] **T10** (`S2, S3, S6, S7`, Risk: `none`, route: `inline + delegated Independent Verifier`): Updated fake ACP E2E driver (`scripts/e2e/fake-driver/{driver.mjs,setup.mjs}`) and `scripts/e2e/specs/thread-search-titles.e2e.mjs` (covering live ACP title + header Regenerate button on manual legacy thread + FTS5 search), verified live 2-turn `agy acp --stdio --disable-telemetry --include-default-customizations=false` (`INIT 219ms`, cold turn `9135ms` `closeOk=True`, warm isolated turn `4280ms` `closeOk=True` with topic shift), ran Desktop CDP E2E (`THREAD-SEARCH-TITLES-01` & `UI-LAYOUT-01` 2/2 PASS in `2026-12-04T16-20-59-509Z`, `consoleErrors=0, pageErrors=0`), and passed Independent Visual & QA Verifier (`VERDICT: APPROVE` across all 7 screenshots at `1366x840` & `960x680` + `driver-calls.jsonl`).

## Log

- **L1 (2026-12-03)**:
  > "Me gustaría trabajar, en una mejora de cosas puntuales con respecto a los nombres. De las conversaciones. Y, básicamente creo que hay un problema grande que tenemos nosotros. En cuanto a los nombres asignados a las conversaciones y también a lo que sería la búsqueda de los nombres en los threads. O conversaciones. Bueno, básicamente no puedo buscar, por ejemplo, una palabra que esté en alguna de las conversaciones, sino que tiene que ser simplemente el nombre. Cosa que, no es de mucha ayuda. Y bueno, el nombre también no es muy... asociable a la conversación, sino que simplemente muestra las primeras palabras. Que le entrego el prompt. Quiero que trabajemos en, desarrollar mejoras a, toda esta parte."
- **L2 (2026-12-03)**:
  > "Prefiero lo recomendado que sería utilizar un modelo rápido en segundo plano, podríamos utilizar el. Gemini 4, Hydrogen en low. ¿Para eso? ¿Baja en barato? Eh, y bueno, continuar con todo eso. Con todo lo que comenté anteriormente, pero quiero que plantees un OTT bastante bueno para esto."
- **L3 (2026-12-03)**:
  > "si continua completamente, Puedes implementar utilizando varias subagentes en paralelo igualmente"
- **L4 (2026-12-03 — Visual QA polish)**:
  > Observed during Desktop CDP screenshot inspection that `"Search threads & messages..."` clipped to `"Search threads & r"` inside the 252px sidebar and 40-char snippet lead-in pushed `<mark>` highlights past the ellipsis. Refined S5 to use `"Search threads…"` (with `title="Search threads and message content"`) and smart frontend lead-trimming (`maxLeadChars = 10`, full excerpt in hover `title`).
- **L5 (2026-12-03 — Verification evidence & external blockers)**:
  > Feature checks all green (`chat::title_gen` 9/9, `chat::search_fts` 6/6, `chat::thread_index` 1/1, `chat::threads` 17/17, `persist` 16/16, `chat_commands` 17/17; Vitest `views/chat` + `ThreadRoster` + `TitleBar` + `Sidebar` PASS; `verify:ipc` PASS; `verify:design` 0 errors; sanitizer CLEAN; `quality-tests` 19/19 PASS; `THREAD-SEARCH-TITLES-01`, `THREAD-STREAM-01`, `UI-LAYOUT-01` 3/3 PASS in `2026-12-03T20-18-48-351Z`; Independent Visual Verifier confirmed all 6 screenshots at `1366x840` & `960x680` visually clean with 0 console/page errors). Left `T6` pending because unified `verify:gate` (`2026-12-03T20-39-27-550Z`) hit 2 unrelated external issues on `feat/agents-platform-v4`: pre-existing `src-tauri/src/chat/recipe.rs:223` snapshot mismatch vs `agent_mind/memory.rs:400`, and concurrent session edits in `src/lib/terminalRegistry.ts:76` (TS6133) + unbuilt `mark_chat_thread_read`.
- **L6 (2026-12-03 — `recipe.rs` fix & `v0.1.104` signed release)**:
  > "Eh, quiero que generes la actualización de la aplicación. Sí, sí, si quieres puedes corregir ese test."
  > Fixed stale expected string in `src-tauri/src/chat/recipe.rs:223` (`chat::` 530/530 PASS), verified `tsc --noEmit` PASS, `verify:ipc` PASS (498 commands, 0 new broken), `audit-references.mjs --check` CLEAN (324 files), Vitest 130/130 PASS. Built, signed, and published `Kite Code v0.1.104` (`Kite Code_0.1.104_x64-setup.exe`, 42.49 MiB + `.sig`) to local feed `http://127.0.0.1:9101` (`studio: feed OK (0.1.104)`).
- **L7 (2026-12-04 — Root-cause audit & v2 requirements)**:
  > "como podemos mejorar el sistema de cambio de nombre de los threads? la idea esque sea algo bastante intuitivo o no lo se puntos de mejora, Creo que hagas un análisis exhaustivo y me propongas mejoras concretas. Porque como tal el sistema actualmente no está funcionando. Quiero decir, no me regenera los nombres. Eh, la idea es que me regenere nombres intuitivos. Que vayan acorde con lo que estuvimos haciendo... y, si es que, por ejemplo, la conversación sigue cambiando. Es decir, se enfoca en otro punto. O área distinta. Se actualiza después. La idea es que lleguemos a un punto bastante similar a eso. Eh, mira, la conversación como tal tiene que llegar a un punto donde alcance un buen nombre. No sé si se debe establecer un nombre al inicio, que diga que es correcto. Quiero decir, ¿se debe generar un nombre al inicio? ¿Acorde? Luego ya se puede cambiar, pero, claro, la idea es que se genere un buen nombre desde el inicio."
  > Verified live root causes: `TITLE_GEN_TIMEOUT=12s` killed every cold `agy stream-json` worker (14.15–14.76s cold, 30–34k tokens) in an infinite loop; errors silently swallowed; native ACP `session_info_update.title` (~1.69s, 0 extra tokens) and Codex `thread/name/updated` discarded; `titleOrigin == "llm"` froze forever and `build_title_context` only read first 2 user prompts; Voice & `launchThread` locked `titleOrigin = "user"`; subagents not skipped; header missing regenerate button & per-thread pending state.
- **L8 (2026-12-04 — Go-ahead for full 4-block v2 upgrade)**:
  > "si hagamoslo"
- **L9 (2026-12-04 — v2 Implementation & Tier 3 Verification Complete)**:
  > Implemented T7–T10 via 3 disjoint parallel workers + parent seam verification. Observed checks: `cargo check --bin kite-code` PASS; `cargo test --bin kite-code` 114/114 PASS (`chat::title_gen`, `chat::threads`, `chat::session`, `chat_commands_tests`, `chat::acp_engine`, `antigravity_acp`, `grok`, `codex_app_server`); `npx tsc --noEmit` PASS; Vitest 7/7 files / 163/163 PASS; `verify:ipc` PASS; `verify:design` PASS (0 errors); `audit-references.mjs --check` CLEAN; live `agy acp` 2-turn smoke PASS (`INIT 219ms`, cold `9135ms` `closeOk=True`, warm isolated pivot `4280ms` `closeOk=True`); Desktop CDP E2E (`THREAD-SEARCH-TITLES-01` + `UI-LAYOUT-01`) 2/2 PASS (`2026-12-04T16-20-59-509Z`, `consoleErrors=0, pageErrors=0`); Independent Visual & QA Verifier `VERDICT: APPROVE` across all 7 screenshots at `1366x840` and `960x680` + `driver-calls.jsonl`.
