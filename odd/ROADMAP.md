# Kite Code Product Roadmap

WIP Limit: 2
Active Focus: none (2/2 WIP slots open — ready for explicit promotion)

Living product roadmap unifying all Kite Code ODD specifications into 9 coherent product modules. Focus selection follows strict WIP discipline (`WIP Limit: 2`), prioritizing modules where 1–3 remaining tasks unlock full module closure and unblock downstream capabilities.

## Focus Recommendation

1. **Five modules closed (`5/9` completed)**: `context-engine-and-agentic-qa` (`7/7`), `core-daemon-and-runtime-architecture` (`20/20` — `multiplexed-provider-daemons-and-mcp-hub` `T10` resolved & verified via `dispatch::` `192/192`, `dispatch_wire::` `37/37`, `ORCH-E2E-01` `PASS`, and Independent Verifier `APPROVE`), `autonomous-agents-and-proactive-platform` (`21/21` — `approvals-ui-overhaul-inline-and-lateral-panel` `T6` + all `7` v4 agent specs closed via consolidated Tier 3 `verify:gate` `VERDICT: PASS` and Independent Visual Verifiers `APPROVE`), `voice-and-argos-assistant` (`19` completed, `2` superseded), and `workbench-terminal-and-accounts` (`16/16`) are now `completed`.
2. **Open WIP Slots (`0/2` used — ready for explicit promotion)**: Recommended next candidates for promotion among the 4 remaining active modules: **`plugin-runtime-and-ecosystem`** (`4/5`, only `plugin-mcp-apps-hooks-and-catalog` `T4` gate) and **`marketplace-layouts-and-visual-system`** (`17/19`) or **`shell-navigation-and-settings`** (`9/14`, incl. newly mapped `global-bilingual-i18n-es-en`).

## Key Supersession Chains

- **Thread & Response Runtime:** `response-thread` (superseded index) and `thread-composer-enhancements` -> `thread-provider-runtime`, `thread-timeline-surface`, and `thread-composer-and-navigation`; `warm-provider-sessions` -> `thread-provider-runtime` & `unified-provider-runtime-and-acp-engine`.
- **Dispatch & Swarm:** `agent-dispatch` -> `agent-dispatch-parity` -> `thread-cross-provider-orchestration` & `thread-subagent-surface-and-dock`; `swarm-native-and-cross-provider` -> `kiteswarm-pack-unification` -> `kiteswarm-v2-optimization`.
- **Voice & Workspace Operator:** `assistant-reach` & `zed-assistant-overhaul` -> `seth-conversational-orchestrator` / `seth-voice-intelligence` (`seth-voice-latency-optimization` parked research) -> `argos-voice-mode-roadmap` & `argos-assistant-capabilities-v2` -> `argos-kite-ctx-and-tiered-orchestration`; `elevenlabs-voice-architecture` -> `elevenlabs-streaming-tts-zed` -> `elevenlabs-realtime-voice-agent` -> `voice-mode-experience-and-talker-architecture` -> `voice-mode-native-and-realtime-engine`.
- **Autonomous Agents & Proactive Loop:** `agent-autonomous-platform` -> `agents-platform-v2-autonomy` -> `agents-platform-v3-functional-specialists` -> `agents-v4-fixes-and-live-control`; `proactive-agents-dots-loop-and-odd-taste` -> `proactive-agents-v2-learning-routines-and-approval-dots` -> `proactive-agents-v3-autonomy-templates-and-voice-context`.
- **Context & Shell:** `context-engine` -> `context-engine-v3-acceleration`; `pro-sidebar-navigation-and-status-bar` -> `unified-thread-agents-sidebar-and-mode-switch` -> `unified-shell-and-sidebar`.

---

## Modules

### Context Engine & Agentic QA (`context-engine-and-agentic-qa`)

- Status: completed
- Priority: high
- Definition of Done: `kite-ctx` v3 hooks, CCR spillover, read cache, browser/Android context-reuse engines, Desktop CDP E2E runner, and the 4-lane Engineering Quality Gate pass all automated and visual CDP checks with zero open tasks.
- ODDs: context-engine, context-engine-v3-acceleration, antigravity-acp-scaling-and-ctx-expansion, agentic-browser-and-context-reuse, agentic-android-testing-and-context-reuse, desktop-e2e-automation, engineering-quality-gate-and-delivery-loop
- Next Milestone: Maintenance only — `context-engine` (`T29` verified via `TOPBAR-POPOVERS-01` `OverviewTab` + `ContextTab` at `1366x840`/`960x680`) and `agentic-browser-and-context-reuse` (`T23` verified across Rust/Vitest/CDP + Round 2 `APPROVE`) closed on `2026-12-08`. Manual QA tracking continues on `KITE-102`.
- Lifecycle: Completed (7/7): `context-engine`, `context-engine-v3-acceleration`, `antigravity-acp-scaling-and-ctx-expansion`, `agentic-browser-and-context-reuse`, `agentic-android-testing-and-context-reuse`, `desktop-e2e-automation`, `engineering-quality-gate-and-delivery-loop`. Zero open tasks.

### Core Daemon & Runtime Architecture (`core-daemon-and-runtime-architecture`)

- Status: completed
- Priority: high
- Definition of Done: Detached `kite-core` binary IPC, multiplexed ACP provider daemons, centralized MCP hub, `kite-remote/v1` gateway, Rust workspace crate extraction, and startup/RAM/build optimizations are unified and verified under Desktop CDP `verify:gate`.
- ODDs: kite-core-daemon-and-framed-ipc, multiplexed-provider-daemons-and-mcp-hub, native-rust-agent-fast-lane, acp-swarm-sharding-and-rust-crate-extraction, rust-modularization-wave1-workspace-crates, native-gpu-surface-phase2-evaluation, native-deck-open-window-gate, grok-session-restore, remote-control-gateway, remote-tailscale-access, runtime-idle-cost, startup-responsiveness, startup-thread-mode-performance, baseline-ram-and-leak-elimination, memory-and-resource-optimization, mcp-pooling-and-ui-engine-optimization, ui-engine-cpu-ram-and-session-scoped-agents, ui-runtime-performance-optimization, build-bundle-and-test-pipeline-optimization, build-test-and-ui-mainthread-optimization
- Next Milestone: Maintenance only — `multiplexed-provider-daemons-and-mcp-hub` `T10` closed on `2026-12-08` after resolving `mcp_http` config rotation seeding + panic-safe `HubEnvTestGuard`, SQLite `busy_timeout`/WAL pragma ordering in `persist.rs`/`dispatch_wire/audit.rs`, `KITE_MULTIPLEXED_DAEMON=0` dedicated-thread isolation (`spawn.rs`/`sandbox.mjs`), and `sessionThreadActivity` boot-origin + live-thread retention (`dispatch::` `192/192`, `dispatch_wire::` `37/37`, consolidated Tier 3 `verify:gate` `VERDICT: PASS`, `ORCH-E2E-01` `PASS`, Independent Verifier `APPROVE`).
- Lifecycle: Completed (20/20): `kite-core-daemon-and-framed-ipc` (Phase 1 complete; optional `T9` prototype dedup deferred to Phase 2), `multiplexed-provider-daemons-and-mcp-hub` (`T10` verified `2026-12-08`), `remote-control-gateway` (`T5` verified via `remote::` 43/43 + `SETTINGS-TASKS-01` `RemoteTab`), `native-rust-agent-fast-lane`, `acp-swarm-sharding-and-rust-crate-extraction`, `rust-modularization-wave1-workspace-crates`, `native-gpu-surface-phase2-evaluation`, `native-deck-open-window-gate`, `grok-session-restore`, `remote-tailscale-access`, `runtime-idle-cost`, `startup-responsiveness`, `startup-thread-mode-performance`, `baseline-ram-and-leak-elimination`, `memory-and-resource-optimization`, `mcp-pooling-and-ui-engine-optimization`, `ui-engine-cpu-ram-and-session-scoped-agents`, `ui-runtime-performance-optimization`, `build-bundle-and-test-pipeline-optimization`, `build-test-and-ui-mainthread-optimization`. Zero open tasks.

### Autonomous Agents & Proactive Platform (`autonomous-agents-and-proactive-platform`)

- Status: completed
- Priority: urgent
- Definition of Done: Autonomous Agents v4 (rooms, SOUL/MEMORY sync, work items, routines, templates gallery, bespoke approvals UI) plus native `kite-ctx` Project Memory, canonical `ROADMAP.md` engine, proactive `Product Owner`, and `Project Roadmap` mod pass full Tier 3 CDP E2E and `pro` audit.
- ODDs: agent-autonomous-platform, agents-platform-v2-autonomy, agents-platform-v3-functional-specialists, agents-v4-fixes-and-live-control, agents-environment-hub-and-sidebar-visibility, agents-hub-workspace-and-control-panel, agent-completion-signals-and-unified-agents-dock, agent-proposals-inspector-spanish-and-macro-approvals, agent-templates-gallery-and-bundled-skills, agent-group-rooms-and-mention-routing, agent-home-soul-and-turn-memory-sync, agent-work-items-needs-you-and-roster-signals, approvals-ui-overhaul-inline-and-lateral-panel, routines-precheck-waits-and-look-around-suggestions, proactive-agents-dots-loop-and-odd-taste, proactive-agents-v2-learning-routines-and-approval-dots, proactive-agents-v3-autonomy-templates-and-voice-context, autonomous-evolution-campaigns, project-memory-product-owner-and-roadmap, qa-task-handoff-and-tickets-ux, odd-tracker-region-mod
- Next Milestone: Maintenance only — `approvals-ui-overhaul-inline-and-lateral-panel` (`T6`) and all 7 v4 agent specs (`agents-platform-v3-functional-specialists`, `agents-v4-fixes-and-live-control`, `agent-templates-gallery-and-bundled-skills`, `agent-group-rooms-and-mention-routing`, `agent-home-soul-and-turn-memory-sync`, `agent-work-items-needs-you-and-roster-signals`, `routines-precheck-waits-and-look-around-suggestions`) closed on `2026-12-08` via consolidated Tier 3 `verify:gate` (`VERDICT: PASS`, `AGENTS-ROUTINES-01` & `UI-LAYOUT-01`, `consoleErrors=0, pageErrors=0`) and Independent Visual Verifiers (`APPROVE` across `38/38` Agents + Layout PNGs at `1366x840`/`960x680`).
- Lifecycle: Completed (21/21): `agent-autonomous-platform`, `agents-platform-v2-autonomy`, `agents-platform-v3-functional-specialists`, `agents-v4-fixes-and-live-control`, `agents-environment-hub-and-sidebar-visibility`, `agents-hub-workspace-and-control-panel`, `agent-completion-signals-and-unified-agents-dock`, `agent-proposals-inspector-spanish-and-macro-approvals`, `agent-templates-gallery-and-bundled-skills`, `agent-group-rooms-and-mention-routing`, `agent-home-soul-and-turn-memory-sync`, `agent-work-items-needs-you-and-roster-signals`, `approvals-ui-overhaul-inline-and-lateral-panel`, `routines-precheck-waits-and-look-around-suggestions`, `proactive-agents-dots-loop-and-odd-taste`, `proactive-agents-v2-learning-routines-and-approval-dots`, `proactive-agents-v3-autonomy-templates-and-voice-context`, `autonomous-evolution-campaigns`, `project-memory-product-owner-and-roadmap`, `qa-task-handoff-and-tickets-ux`, `odd-tracker-region-mod`. Zero open tasks.

### Thread Runtime & Cross-Provider Orchestration (`thread-runtime-and-orchestration`)

- Status: active
- Priority: urgent
- Definition of Done: Unified provider sessions, persistent session recovery, transcript/composer UX, `kite dispatch` cross-provider subagent/swarm orchestration, RightDock inspector, and word-level diff viewer run cleanly with zero timeline jumps or false-red subagent noise.
- ODDs: response-thread, thread-provider-runtime, thread-timeline-surface, thread-composer-and-navigation, thread-composer-enhancements, thread-session-recovery, thread-smart-titles-and-fulltext-search, thread-split-view, ephemeral-draft-threads, chat-folder-links-and-tree-visibility, agent-sessions, agent-sessions-t0, agent-provider-model-picker, provider-connections, warm-provider-sessions, warm-provider-sessions-t0, unified-provider-runtime-and-acp-engine, orchestrator-planner-executor-effort, agent-dispatch, agent-dispatch-parity, thread-cross-provider-orchestration, thread-subagent-surface-and-dock, swarm-native-and-cross-provider, kiteswarm-pack-unification, kiteswarm-v2-optimization, subagent-orchestration-visual-overhaul, diff-viewer-overhaul
- Next Milestone: Close `thread-subagent-surface-and-dock` `T33` (paired with `multiplexed-provider-daemons-and-mcp-hub` `T10`), finish `thread-cross-provider-orchestration` `T23–T24` and `thread-session-recovery` `T12–T13`, then resolve remaining `thread-timeline-surface` (`T20–T22`), `thread-composer-and-navigation` (`T20/T22–T24`), and `unified-provider-runtime-and-acp-engine` (`T8–T9`).
- Lifecycle: Completed (16): `thread-provider-runtime`, `thread-smart-titles-and-fulltext-search`, `thread-split-view`, `ephemeral-draft-threads`, `chat-folder-links-and-tree-visibility`, `agent-sessions`, `agent-sessions-t0`, `agent-provider-model-picker`, `provider-connections`, `warm-provider-sessions-t0`, `agent-dispatch-parity`, `swarm-native-and-cross-provider`, `kiteswarm-pack-unification`, `kiteswarm-v2-optimization`, `subagent-orchestration-visual-overhaul`, `diff-viewer-overhaul`. Active remaining (7): `thread-timeline-surface`, `thread-composer-and-navigation`, `thread-session-recovery`, `unified-provider-runtime-and-acp-engine`, `orchestrator-planner-executor-effort` (gate only), `thread-cross-provider-orchestration`, `thread-subagent-surface-and-dock`. Superseded (4): `response-thread` (split into 3 Thread ODDs), `thread-composer-enhancements`, `warm-provider-sessions`, `agent-dispatch`.

### Voice Mode & Argos Assistant (`voice-and-argos-assistant`)

- Status: completed
- Priority: medium
- Definition of Done: Sub-second full-duplex Voice Mode v2, ElevenLabs realtime/flash synthesis, per-app audio ducking, Argos 3-tier `kite-ctx` workspace orchestration, and non-spherical interactive Argos figures operate reliably across Thread, Agent, and Code modes.
- ODDs: assistant-reach, zed-assistant-overhaul, zed-assistant-execution-audit-guide, elevenlabs-voice-architecture, elevenlabs-streaming-tts-zed, elevenlabs-realtime-voice-agent, seth-conversational-orchestrator, seth-voice-intelligence, seth-voice-latency-optimization, argos-voice-mode-roadmap, argos-assistant-capabilities-v2, argos-kite-ctx-and-tiered-orchestration, argos-live-awareness-and-voice-coupling, argos-proactive-voice-control, argos-voice-iterative-qa-lab, argos-voice-reliability-and-per-app-ducking, thread-voice-mode, voice-mode-controls-and-badges-redesign, voice-mode-experience-and-talker-architecture, voice-mode-native-and-realtime-engine, voice-mode-visual-simplification
- Next Milestone: Maintenance only — `seth-voice-latency-optimization` explicitly archived as `Status: superseded` on `2026-12-08`. Zero active open tasks.
- Lifecycle: Completed (19): `assistant-reach`, `zed-assistant-overhaul`, `zed-assistant-execution-audit-guide`, `elevenlabs-streaming-tts-zed`, `elevenlabs-realtime-voice-agent`, `seth-conversational-orchestrator`, `seth-voice-intelligence`, `argos-voice-mode-roadmap`, `argos-assistant-capabilities-v2`, `argos-kite-ctx-and-tiered-orchestration`, `argos-live-awareness-and-voice-coupling`, `argos-proactive-voice-control`, `argos-voice-iterative-qa-lab`, `argos-voice-reliability-and-per-app-ducking`, `thread-voice-mode`, `voice-mode-controls-and-badges-redesign`, `voice-mode-experience-and-talker-architecture`, `voice-mode-native-and-realtime-engine`, `voice-mode-visual-simplification`. Superseded (2): `elevenlabs-voice-architecture`, `seth-voice-latency-optimization`. Zero active open tasks.

### Unified Shell, Navigation & Settings (`shell-navigation-and-settings`)

- Status: active
- Priority: medium
- Definition of Done: Edge-to-edge shell, unified sidebar, global bilingual i18n (`es`/`en`), terminal-aware notifications, standardized top-bar popovers (Updates, Resources, Quota, Notifications), consolidated Settings (`SelectMenu`), and configurable agent activity indicators pass Tier 3 visual QA.
- ODDs: unified-shell-and-sidebar, unified-thread-agents-sidebar-and-mode-switch, pro-sidebar-navigation-and-status-bar, primary-buttons-and-dock-menu-surface, startup-splash-cover, global-bilingual-i18n-es-en, notification-system, topbar-popovers-visual-overhaul, settings-consolidation-and-overhaul, settings-providers-performance, lateral-panels-controls-standardization, lateral-agent-icons-and-activity, ui-icon-system-and-copy-polish, granular-process-telemetry
- Next Milestone: Close gate-ready `unified-shell-and-sidebar` (`T7`) and `notification-system` (`T13`), then execute `topbar-popovers-visual-overhaul` (`T1–T6`) and `settings-consolidation-and-overhaul` (`T1–T7`) alongside `lateral-agent-icons-and-activity` (`T2–T3` dot follow-up).
- Lifecycle: Completed (9): `unified-thread-agents-sidebar-and-mode-switch`, `pro-sidebar-navigation-and-status-bar`, `primary-buttons-and-dock-menu-surface`, `startup-splash-cover`, `global-bilingual-i18n-es-en` (`4/4` verified), `settings-providers-performance`, `lateral-panels-controls-standardization`, `ui-icon-system-and-copy-polish`, `granular-process-telemetry`. Gate-ready (2): `unified-shell-and-sidebar` (`T7`), `notification-system` (`T13`). Active UI work (3): `topbar-popovers-visual-overhaul`, `settings-consolidation-and-overhaul`, `lateral-agent-icons-and-activity`.

### Marketplace, Layouts & Visual System (`marketplace-layouts-and-visual-system`)

- Status: active
- Priority: medium
- Definition of Done: Slot-based layouts, official and installable region mods, SHA-256 visual template marketplace with reliable WebP quick previews and layout distinction bar, Pack sculpted hero figures, and unified design/motion tokens pass gallery and visual gates.
- ODDs: surface-slot-registry-and-shell-layouts, workspace-stage-registry-and-modes, modular-panel-registry-and-shell-primitives, layouts-and-mods-v2-platform, malleable-design-template-architecture, first-party-template-packs-and-catalog-builder, visual-template-marketplace-and-lazy-packs, marketplace-visual-experience-and-new-packs, gallery-quick-preview-and-show-polish, gallery-preview-spotlight-and-layout-bar, interactive-show-canvas-mod, installable-interactive-mods, visual-themes-and-customizations, reactive-agent-presences-and-hero-figures, corner-radius-consolidation, visual-language-rollout, motion-standard-rollout, animate-ui-preview, libraries-dev-preview
- Next Milestone: Execute `gallery-preview-spotlight-and-layout-bar` (`T1–T6`) and finish `reactive-agent-presences-and-hero-figures` (`T13–T15` Pack figures, alpha-matting, and wallpapers).
- Lifecycle: Completed (17): `surface-slot-registry-and-shell-layouts`, `workspace-stage-registry-and-modes`, `modular-panel-registry-and-shell-primitives`, `layouts-and-mods-v2-platform`, `malleable-design-template-architecture`, `first-party-template-packs-and-catalog-builder`, `visual-template-marketplace-and-lazy-packs`, `marketplace-visual-experience-and-new-packs`, `gallery-quick-preview-and-show-polish`, `interactive-show-canvas-mod`, `installable-interactive-mods`, `visual-themes-and-customizations`, `corner-radius-consolidation`, `visual-language-rollout`, `motion-standard-rollout`, `animate-ui-preview`, `libraries-dev-preview`. Active remaining (2): `gallery-preview-spotlight-and-layout-bar`, `reactive-agent-presences-and-hero-figures`.

### Plugin Runtime & Ecosystem (`plugin-runtime-and-ecosystem`)

- Status: active
- Priority: low
- Definition of Done: Sandboxed extensible plugin runtime, sidecar supervisor, loopback proxy, MCP Apps, native lifecycle hooks, scheduled sidecars, and launch trailer assets pass all security, IPC, and Tier 3 verification gates.
- ODDs: plugin-system, extensible-plugin-runtime, plugin-ui-surfaces-and-agent-wiring, plugin-mcp-apps-hooks-and-catalog, product-launch-trailer
- Next Milestone: Close `plugin-mcp-apps-hooks-and-catalog` `T4` (re-run `verify:gate -- --rebuild-rust` once unrelated working-tree style blockers are cleared).
- Lifecycle: Completed (4): `plugin-system`, `extensible-plugin-runtime`, `plugin-ui-surfaces-and-agent-wiring`, `product-launch-trailer`. Gate-ready (1): `plugin-mcp-apps-hooks-and-catalog` (`T4`).

### Code Workbench, Terminal & Accounts (`workbench-terminal-and-accounts`)

- Status: completed
- Priority: low
- Definition of Done: Multi-pane Code Workbench, VT/xterm rendering reliability (VS-16, appearance prefs, drag reorder, per-thread RightDock isolation), terminal benchmarks, Account Vault live switching, and quota/update telemetry are verified complete.
- ODDs: code-workbench-tabbar-and-pane-polish, files-media-and-header-polish, right-dock-terminal-tab, per-thread-right-dock-isolation, terminal-appearance-settings, terminal-ghosting-and-redraw-fix, terminal-pane-drag-reorder, terminal-runtime-benchmark-harness, terminal-session-artifact, account-quota-auto-switch, account-vault-terminal-orchestration, antigravity-account-management-overhaul, antigravity-multi-account-reliability-and-ux, agent-update-management, composable-quotas-and-skills-panels, model-quota-alerts
- Next Milestone: Maintenance only — ongoing expanded-popover visual updates for quotas and updates are tracked under `shell-navigation-and-settings` (`topbar-popovers-visual-overhaul`).
- Lifecycle: Completed (16/16). Zero open tasks.
