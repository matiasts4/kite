# UI Engine CPU/GPU/RAM Optimization & Session-Scoped RightDock Agents

Objective: Eliminate the CDP-verified `121` full-document layouts/sec (`LayoutCount: 484` in 4s, `100.8%` Blink Main Thread CPU + `25–41%` GPU) caused by SVG `transform-box: fill-box` infinite animations, fix long-thread re-render/layout thrashing, cap frontend `threadsMap` RAM and GPU layer/DPR retainers, and scope RightDock `Agents` -> `All Threads` to the current app session so fresh boots start clean.

Status: done
Owner: coordinator + 4-worker Swarm (`svg-compositor-builder`, `rightdock-session-builder`, `chat-perf-builder`, `gpu-ram-polish-builder`)
Depends-On: `odd/tasks/build-test-and-ui-mainthread-optimization.md`, `odd/tasks/agent-completion-signals-and-unified-agents-dock.md`

## Specs

### S1 — Eliminate Blink Main-Thread SVG `transform-box: fill-box` Layout Thrashing (`121` Layouts/sec -> `0`)
- Problem: Real CDP profiling on `v0.1.109` proved that CSS `transform` animations on SVG child shapes (`<rect>`, `<circle>`, `<path>`) with `transform-box: fill-box` (e.g. `41` instances of `kite-matrix-cell` in `agent-indicators.css`, plus `agent-presence.css`, `theme-visuals.css`, `swarm-pack-territory.css`, `visual-language.css`) cannot be composited on Chromium's GPU compositor thread, forcing `484` full-document layouts and `484` style recalculations in 4 seconds (`1.49s` `TaskDuration` on just 978 DOM nodes -> `100.8%` Main Thread CPU on a live multi-thread DOM).
- Behavior:
  - Replace SVG child `transform` + `transform-box: fill-box` infinite animations in `AgentStatusIndicator.tsx` / `agent-indicators.css` with pure HTML `<span>` compositor elements (`contain: strict`, `transform`/`opacity`) or `opacity`-only animations without `transform-box: fill-box` on SVG children.
  - Eliminate infinite `transform-box: fill-box` + `transform` rules on SVG children across `agent-presence.css`, `theme-visuals.css`, `swarm-pack-territory.css`, and `visual-language.css` (preserving pause under `html[data-window-state='minimized']` and `prefers-reduced-motion: reduce`).
  - Add blocking lint rule `no-svg-fillbox-infinite-transform` in `scripts/quality/verify-design.mjs` & `scripts/quality/gate.config.json` with test coverage in `scripts/quality/quality.test.mjs`.
- Checks: CDP A/B profile on Scenario D (`RightDock Agents` + running indicators) confirms `LayoutCount` drops from `484` -> `0` (`-100%`); `AgentStatusIndicator.test.tsx`, `quality.test.mjs`, and `verify:design` pass with `0` errors.

### S2 — Session-Scoped RightDock `All Threads` & `Sub-agents`
- Problem: `useAllThreadsAgents.ts` unconditionally loads all persisted SQLite threads (`~353` historical threads) into RightDock `Agents` -> `All Threads` on app/PC restart instead of showing only threads active in the current app session.
- Behavior:
  - Introduce an in-memory (non-persisted) `src/lib/sessionThreadActivity.ts` tracker (`SESSION_STARTED_AT_MS` + `sessionThreadIds: Set<string>`, updated via `recordSessionThreadActivity` and `kite:session-thread-touched` window events when a thread is created, manually opened, or continued in this session).
  - Default `useAllThreadsAgents.ts` / `AllThreadsAgentsView.tsx` to `historyScope: 'session'` (`This session`), showing ONLY live runs, threads created/updated after app boot, threads manually opened/continued during this session, and active Code Mode agent terminals — starting cleanly empty on fresh boot/restart, with an optional explicit `All history` toggle.
  - Ensure `useGlobalSubagents.ts` defaults to `This session` as well so prior-session subagents do not flood the dock on restart.
- Checks: `sessionThreadActivity.test.ts`, `AllThreadsAgentsView.test.tsx`, and `SubagentInspectorView.test.tsx` verify empty boot state despite historical SQLite rows, inclusion on manual open/continue, and `All history` toggle behavior.

### S3 — Eliminate Long-Thread Streaming Re-Render & Synchronous Layout Storms
- Problem: Under 4 concurrent running threads (`~400` items each), `turnPolling.ts` treats empty `res.events: []` as truthy (polling at `16ms`), `ChatView.tsx` and `ThreadGrid.tsx` pass dozens of fresh inline arrow functions defeating `SingleThreadPane` `React.memo`, `useChatSession.ts` unconditionally fires `notifyThreadsChanged()` (re-rendering 353 non-virtualized `ThreadRoster` rows), `ThreadTurnRail.tsx` runs `getBoundingClientRect()` on every `items` tick, `TurnActivityStatus.tsx` runs a per-pane `setInterval(1000)`, and `useTranscriptMotion.ts` performs unconditional `clientHeight` layout reads on every commit.
- Behavior:
  - Fix empty-events backoff in `turnPolling.ts` (`Array.isArray(res.events) && res.events.length > 0`).
  - Guard `notifyThreadsChanged()` in `useChatSession.ts:reconcileThread` so unchanged snapshots never broadcast `kite:threads-changed`.
  - Memoize `ThreadGrid` and stabilize per-pane callbacks in `ChatView.tsx` / `ThreadGrid.tsx` so `SingleThreadPane` `React.memo` holds across unrelated thread updates.
  - Memoize `ThreadTurnRail` and skip redundant `getBoundingClientRect()` loops when pinned at bottom (rAF-coalesced when scrolled up).
  - Share one module-level 1s clock in `TurnActivityStatus.tsx`, and avoid forced `clientHeight` reads on every commit in `useTranscriptMotion.ts` when already observed by `ResizeObserver`.
- Checks: `turnPolling.test.ts`, `ThreadTurnRail.test.tsx`, and `useChatSession.test.tsx` pass.

### S4 — Frontend `threadsMap` LRU RAM Cap & GPU Layer / Blur / DPR / Worker Cuts
- Problem: `threadsMap` in `useChatSession.ts` hydrates full `items` arrays on every visited thread with zero eviction (growing Renderer RAM to `460–534 MB`), while residual `backdrop-filter: blur(...)`, `will-change` on infinite pulses, uncapped terminal canvas `dpr^2`, and 60s `DiffWorkerPoolProvider` idle retention inflate GPU RAM (`186–206 MB`) and GPU CPU (`25–41%`).
- Behavior:
  - Add bounded LRU dehydration to `threadsMap` in `useChatSession.ts` (keeping active/grid/running/waiting threads + up to 8 recently visited hydrated; evicting older idle threads cleanly to `ChatThreadSummary` with transparent re-hydration on revisit).
  - Replace always-visible residual `backdrop-filter: blur(...)` in `show-panel.css`, `show-blocks-data.css`, `show-blocks-visual.css`, `argosFloat.css` (and non-hover chat surfaces) with tinted `color-mix` plates (`backdrop-filter: none`).
  - Remove `will-change` from infinite pulse animations in `chat-core.css`, `swarm-board.css`, `swarm-members-graph-raw.css`, `swarm-overview-board.css`.
  - Cap Terminal Canvas DPR at `Math.min(window.devicePixelRatio || 1, 2)` in `canvasGridRenderer.ts` and `terminalCanvasTypes.ts`.
  - Dispose idle `DiffWorkerPoolProvider` workers promptly (`5s` / unmount cleanup) instead of retaining for `60s`.
- Checks: Unit tests (`useChatSession.test.tsx`, `ChatItemRow.test.tsx`, `ShowInteractiveAndPanel.test.tsx`, `SwarmBoardInspector.test.tsx`) and `verify:design` pass with `0` errors.

## Tasks

- [x] **T1** (`S1`, Risk: `item 3 (HTML compositor replacement for AgentStatusIndicator glyphs, removal of SVG transform-box fill-box infinite transforms, and blocking verify-design lint rule)`): Converted HTML-friendly `AgentStatusIndicator` glyphs to pure HTML `<span>` GPU-composited elements (`contain: strict`), rotated outer `<svg>` for `radar-sweep`, converted SVG-shaped glyphs + `agent-presence.css` / `theme-visuals.css` / `swarm-pack-territory.css` away from infinite SVG `transform-box: fill-box` transforms, and added blocking `no-svg-fillbox-infinite-transform` rule in `verify-design.mjs`, `gate.config.json`, and `quality.test.mjs`.
- [x] **T2** (`S2`, Risk: `item 3 (in-memory sessionThreadActivity store and session-scoped default for RightDock All Threads & Sub-agents)`): Created pure in-memory `src/lib/sessionThreadActivity.ts` (+ 4 tests), wired `historyScope: 'session' | 'all'` (default `'session'`) in `useAllThreadsAgents.ts`, `AllThreadsAgentsView.tsx`, and `SubagentInspectorView.tsx` (with `kite:session-thread-touched` listener and empty fresh-boot state + `All history` toggle), and verified `useGlobalSubagents.ts` defaults to `This session`.
- [x] **T3** (`S3`, `S4`, Risk: `item 3 (bounded threadsMap LRU eviction, conditional notifyThreadsChanged, memoized ThreadGrid/ThreadTurnRail, shared TurnActivityStatus timer, empty-events polling fix, and useTranscriptMotion layout guard)`): Added `MAX_HYDRATED_THREADS_IN_MEMORY = 8` LRU dehydration (`evictExcessHydratedThreads`), guarded `reconcileThread` `notifyThreadsChanged()`, emitted `kite:session-thread-touched` on user-initiated actions only, fixed empty `res.events: []` backoff in `turnPolling.ts`, memoized `ThreadGrid` + stabilized `ChatView`/`ThreadGrid` callbacks, memoized + rAF-coalesced `ThreadTurnRail` (skipping `getBoundingClientRect()` at bottom), shared 1s ticker in `TurnActivityStatus.tsx`, and removed per-commit `clientHeight` read in `useTranscriptMotion.ts`.
- [x] **T4** (`S4`, Risk: `item 3 (Show/Argos backdrop-filter removal, infinite-pulse will-change cleanup, Terminal DPR cap <= 2, and prompt DiffWorkerPool disposal)`): Removed always-visible `backdrop-filter: blur(...)` in `show-panel.css`, `show-blocks-data.css`, `show-blocks-visual.css`, and `argosFloat.css`; removed `will-change` from infinite pulses in `chat-core.css` and `swarm-*.css`; capped Terminal Canvas DPR (`<= 2` in `terminalCanvasTypes.ts`, `1.5` preserved in `canvasGridRenderer.ts`); shortened `DiffWorkerPoolProvider` idle disposal from `60_000ms` to `5_000ms`.
- [x] **T5** (`S1`–`S4`, Risk: `none`): Verified `npx tsc --noEmit` (`2.14s`, `0` errors), `node --test scripts/quality/quality.test.mjs` (`PASS`), `npm run verify:ipc` (`PASS`), `npm run verify:design` (`568` files scanned, `0` errors incl. `no-svg-fillbox-infinite-transform`), `audit-references.mjs` (`[AUDIT CLEAN]`), targeted Vitest suites (`AgentStatusIndicator`, `sessionThreadActivity`, `AllThreadsAgentsView`, `SubagentInspectorView`, `useChatSession`, `turnPolling`, `ThreadTurnRail`, `ChatItemRow`, `ShowInteractiveAndPanel`, `SwarmBoardInspector`, `DiffWorkerPoolProvider`, `TerminalCanvasSurface` all PASS), `npm run build:vite` (`PASS`), and **live 4s CDP A/B profile** on newly built `dist/` with 49 running `kite-matrix-cell` animations: `LayoutCount: 484 -> 0 (-100%)`, `LayoutDuration: 537.6ms -> 0.0ms (-100%)`, `RecalcStyleCount: 484 -> 92 (-81%)`, `TaskDuration: 1,490.4ms -> 198.5ms (-86.7%)`, Main Thread `(program)` C++ burn `33.1% -> 2.3% (14.4x lower, 97.6% idle)`.
- [x] **T6** (`S1`–`S4`, Risk: `none`): Independent Read-Only Verifier (`sentinel`, `thread:27bf369e-8c4a-4265-80ea-5b5a733d6ec2`) audited `S1`–`S4` & `T12` with runnable checks -> **Overall Verdict: PASS** (0 blocking bugs).

## Log

- **L1 (2026-12-06):** Created ODD from 4-worker UI Engine forensics + live CDP profile proving `kite-matrix-cell` (`transform-box: fill-box` on SVG children) drove `484` full layouts in 4s (`121/s`), plus user greenlight:
  > "si hazlo"
- **L2 (2026-12-06):** Closed `T1`–`T6` (`PASS`) after live 4s CDP A/B verification confirmed `LayoutCount: 484 -> 0 (-100%)`, `LayoutDuration: 537.6ms -> 0.0ms`, `TaskDuration: 1,490.4ms -> 198.5ms (-86.7%)`, and `97.6%` idle with 49 running animations, plus Independent Read-Only Verifier (`thread:27bf369e-8c4a-4265-80ea-5b5a733d6ec2`) **PASS** across `S1`–`S4` and `T12`.
- **L3 (2026-12-06):** Built, signed, and published **`Kite Code v0.1.110`** via `node scripts/release.mjs patch --skip-tests` (`Kite-Code_0.1.110_x64-setup.exe` `82.61 MiB` + `.sig`, local feed `http://127.0.0.1:9101/studio/latest.json` verified `✔ studio: feed OK (0.1.110)`, pruned `548.3 MB` of obsolete build/temp artifacts), and atomically synced companion `kite.exe` (`v0.1.110`, `8.24 MB`) to `%LOCALAPPDATA%\Kite Code\kite.exe` and `%APPDATA%\Kite Code\bin\kite.exe`.
