import type { RawReleaseNote } from './types';

export const RELEASES_100_TO_124: RawReleaseNote[] = [
  {
    version: '0.1.124',
    tag: 'v0.1.124',
    date: 'Dec 11, 2026',
    title: 'Argos Companion Bar Overlay & Hotkey Toggle Fix',
    items: [
      {
        kind: 'fixed',
        description: 'Style Argos Companion Bar with a dedicated fixed-position semantic stylesheet above StageBackdrop so summoning via Alt+Space never shifts workspace layout or hides controls behind wallpapers',
      },
      {
        kind: 'fixed',
        description: 'Add focus-aware Alt+Space toggling in Rust and App.tsx, removing duplicate global hotkey dispatch and one-way lock-in',
      },
      {
        kind: 'added',
        description: 'Auto-focus input, visual context snapshot handoff, Escape dismissal, and non-destructive Close button on Argos Companion Bar',
      },
    ],
  },
  {
    version: '0.1.123',
    tag: 'v0.1.123',
    date: 'Dec 10, 2026',
    title: 'Agent-Native Continuous Evolution, Zero-Config Campaigns & Sidebar Polish',
    items: [
      {
        kind: 'added',
        description: 'Agent-native Continuous Evolution capability with multi-pass refinement loops (1x-3x) and Swarm-first orchestration inside AgentControlPanel',
      },
      {
        kind: 'added',
        description: 'Zero-config 1-step campaigns, isolated worktree trust boundary, 1-click Roadmap and Suggestions bridges, and Needs You campaign launch approval',
      },
      {
        kind: 'added',
        description: 'Bounded 1-hop kite_teammate anti-loop guard and AGENT_CONTRACT_VERSION v4 template reconciliation',
      },
      {
        kind: 'changed',
        description: 'Decluttered left sidebar by moving Group Rooms to the footer (replacing fixed Gallery) and removing standalone Campaigns entry',
      },
      {
        kind: 'fixed',
        description: 'Sticky modal header clearance in CampaignEditorDrawer and 4-tab legibility in 360px AgentControlPanel',
      },
    ],
  },
  {
    version: '0.1.122',
    tag: 'v0.1.122',
    date: 'Dec 10, 2026',
    title: 'Argos Director Sidebars, Split Focus, Orb Contrast & Standalone Subagents',
    items: [
      {
        kind: 'added',
        description: 'Support left-sidebar toggling, pinned RightDock collapse fallback, and threads keep_only split focus in Argos Director',
      },
      {
        kind: 'added',
        description: 'Surface standalone Argos-launched subagents in RightDock (All Threads, Sub-agents, direct inspector, live events, stop) and add agents.open_subagent',
      },
      {
        kind: 'fixed',
        description: 'Restrict remove_from_split strictly to currently open split panes using LiveStageSnapshot openThreads',
      },
      {
        kind: 'fixed',
        description: 'Render RightDock side-panel toggle only on the top-rightmost split pane',
      },
      {
        kind: 'fixed',
        description: 'Increase opacity and contrast of the Argos floating Orb control pill',
      },
      {
        kind: 'changed',
        description: 'chore: Expand clean-artifacts temp cleanup rules and prune redundant installers from active feed and bundle folders',
      },
    ],
  },
  {
    version: '0.1.121',
    tag: 'v0.1.121',
    date: 'Dec 10, 2026',
    title: 'Argos Hands-Free App Director, Embedded Browser Choreography & Toast Polish',
    items: [
      {
        kind: 'added',
        description: 'Add Argos Hands-Free App Director separating the persistent voice channel from live stage navigation with Argos-only authority gating',
      },
      {
        kind: 'added',
        description: 'Add progressive-disclosure 7-pack capability registry (stage, dock, threads, browser, agents, code_panes, planning) with full Realtime and Cascaded parity',
      },
      {
        kind: 'added',
        description: 'Route open_browser to Kite embedded RightDock Browser by default with parallel live QA subagent choreography, thread split controls, and one-click voice-to-thread materialization',
      },
      {
        kind: 'fixed',
        description: 'Dispatch Argos-launched threads as visible human turns with automatic provisional titles and immediate live-stream attachment in useChatSession',
      },
      {
        kind: 'fixed',
        description: 'Preserve Canto UI IslandToaster styles in Tailwind compilation and defensive toast viewport anchoring so notifications stay compact in corners',
      },
      {
        kind: 'fixed',
        description: 'Keep the floating Argos Orb HUD clean by removing floating text and latency badges beneath desktop controls',
      },
    ],
  },
  {
    version: '0.1.120',
    tag: 'v0.1.120',
    date: 'Dec 9, 2026',
    title: 'Agent Reconciliation Engine, Template Upgrades & Context Detox',
    items: [
      {
        kind: 'added',
        description: 'Add non-destructive Agent Reconciliation Engine with 3-way template sync, pre-upgrade backups, and Agent Doctor health diagnostics',
      },
      {
        kind: 'added',
        description: 'Prompt detox with pull-only project knowledge FTS5 index, Progressive Skill Disclosure, iterative kite_skill refinement, skill ledger rollback, and global ESTOP',
      },
      {
        kind: 'added',
        description: 'Add routine KV notepad, missed-run catch-up policy, script_only routines, rolling compaction, message pinning, and /btw side-questions',
      },
      {
        kind: 'changed',
        description: 'Upgrade all 25 built-in agent templates, 17 bundled skills, 5 starters, and frontend catalog to full parity with verify:agent-contracts enforcement',
      },
      {
        kind: 'fixed',
        description: 'Fix memoryWriteApproval creation persistence, bundled skill export, legacy ODD learning purge, and clean-room sanitizer skill guard false positive',
      },
    ],
  },
  {
    version: '0.1.119',
    tag: 'v0.1.119',
    date: 'Dec 9, 2026',
    title: 'Calm Agents UX, Connected Thread Continuity & Reactive Watches',
    items: [
      {
        kind: 'added',
        description: 'Add Option A unified 44px Agent header with searchable Chat Switcher isolating routine runs from manual conversations, single Inbox panel closed by default, and connected cross-thread recent conversation continuity in agent_mind',
      },
      {
        kind: 'added',
        description: 'Add reactive background task, thread, teammate, and process watches with SQLite persistence (kite_thread launch watch=true, kite_teammate send watch=true, kite_bg_task) and BackgroundTasksPill composer controls',
      },
      {
        kind: 'changed',
        description: 'Consolidate Agent Edit bar into 4 tabs (General, Memory, Skills, Automation), decouple Group Rooms with its own header, elevate top-level Create with AI mode, hide duplicate inline Briefing when Inbox is open, and streamline topbar popovers and settings navigation',
      },
      {
        kind: 'fixed',
        description: 'Resolve dropped reactive wakeups on blocked owner threads, premature on_all barriers on waiting siblings, stuck Waiting approval status, fast-settle watch races, teammate Open routing to Agents Mode, unclickable sidebar Needs You hover badge, and eager RightDock thread activity registration',
      },
      {
        kind: 'fixed',
        description: 'Support mutable agent suggestions without dismissing memory pollution and render localized compact chips for answered work items',
      },
      {
        kind: 'security',
        description: 'Restore Core Runtime & Security and Swarm into hard-protected veto zones under fullAccess and session proposal approval while preserving normal feature auto-approval',
      },
    ],
  },
  {
    version: '0.1.118',
    tag: 'v0.1.118',
    date: 'Dec 8, 2026',
    title: 'Global Full-Access Agent & Routine Defaults + Approval Gate Fix',
    items: [
      {
        kind: 'added',
        description: 'Add global defaultAccessMode setting (default fullAccess) in Settings -> Subagents with one-click propagation to existing agents, routines, and idle threads plus EN/ES localization',
      },
      {
        kind: 'changed',
        description: 'Default new agents, curated agent templates, and routines to fullAccess, remove forced readOnly locks on look_around and commit_safety routines while preserving commit_safety isolation and commit policies, and propagate agent defaultMode changes to child routines',
      },
      {
        kind: 'fixed',
        description: 'Add idempotent one-time SQLite migration (migrate_agents_routines_full_access_v1) to upgrade existing readOnly agents, routines, and idle threads to fullAccess and clear stale waiting_approval runs',
      },
      {
        kind: 'fixed',
        description: 'Eliminate false-positive read-only shell pipeline and fullAccess routine approval stalls across sensitive_guard and pipeline runtime while keeping hard safety vetos enforced',
      },
      {
        kind: 'security',
        description: 'Harden sensitive_guard shell inspection against flag/redirection .env reads, compound subexpression bypasses, and Windows backslash or PowerShell call-operator git.exe dangerous commands',
      },
    ],
  },
  {
    version: '0.1.117',
    tag: 'v0.1.117',
    date: 'Dec 8, 2026',
    title: 'Global Bilingual UI (ES / EN) & Agent Unread Green Dots',
    items: [
      {
        kind: 'added',
        description: 'Add typed bilingual (Español / English) i18n engine across 21 namespaces with a live Settings -> General language switcher persisted via kite.locale',
      },
      {
        kind: 'changed',
        description: 'Unify module names, tab labels, headings, controls, and descriptions across Settings, Control Panel, Agents, Sidebar, RightDock, Chat, Code, Files, Diffs, and Mods without altering skills or prompts',
      },
      {
        kind: 'fixed',
        description: 'Restore unread agent green notification dots across sidebar rows, collapsed icon-rail and flyout, AgentRoster, and unselected AgentChatShell tabs with clean read sync and archived-thread exclusion',
      },
    ],
  },
  {
    version: '0.1.116',
    tag: 'v0.1.116',
    date: 'Dec 8, 2026',
    title: 'Agent Transcript Hygiene, 3-Up Proposals & Clean Routine Toasts',
    items: [
      {
        kind: 'fixed',
        description: 'Strip single-line and multi-line :::suggestion and kite-agent-offer protocol directives from rendered chat messages',
      },
      {
        kind: 'fixed',
        description: 'Protect routine threads from auto-title overwrite, reject directive/markdown title noise, and self-heal corrupted :::suggestion routine tab titles',
      },
      {
        kind: 'changed',
        description: 'Display up to 3 proactive proposals inline in AgentProactiveBriefing and route 4 or more proposals directly to the side Control Panel',
      },
      {
        kind: 'fixed',
        description: 'Sanitize and clamp routine and agent notification bodies so toasts show concise plain-text summaries instead of full raw markdown',
      },
    ],
  },
  {
    version: '0.1.115',
    tag: 'v0.1.115',
    date: 'Dec 8, 2026',
    title: 'Shared Project Memory, ODD Roadmap Engine, Proactive Product Owner & Roadmap Mod',
    items: [
      {
        kind: 'added',
        description: 'Add native kite-ctx SQLite v6 Project Memory & Knowledge Graph with FTS5 search, topic_key revision history, relation tracking, secret scrubbing, and read-only external SQLite import',
      },
      {
        kind: 'added',
        description: 'Introduce two-layer memory separation keeping per-agent SOUL/MEMORY role-isolated while syncing workspace ODDs once into shared Project Memory and thread prompts',
      },
      {
        kind: 'added',
        description: 'Add canonical ODD lifecycle headers (active, completed, superseded, parked), reverse superseded_by links, stale signal suppression, and living odd/ROADMAP.md workspace engine',
      },
      {
        kind: 'added',
        description: 'Add repo-agnostic proactive Product Owner template with product-roadmap-steward skill, workspace-scoped on_session_open pulse, and 6h look_around concordance routine',
      },
      {
        kind: 'added',
        description: 'Add official Project Roadmap Region Mod with Roadmap and Memoria Base tabs, responsive KPI layout, graph detail inspection, and ODD Tracker Archivados lifecycle filter',
      },
      {
        kind: 'added',
        description: 'Extend kite_tasks with project and odd_path support and add kite_memory target project MCP and kite agent memory CLI parity',
      },
      {
        kind: 'fixed',
        description: 'Enforce strict per-project ownership, read-only tool and role boundaries, odd_path traversal protection, atomic schema v6 migrations, and duplicate key safety in ODD Tracker',
      },
    ],
  },
  {
    version: '0.1.114',
    tag: 'v0.1.114',
    date: 'Dec 7, 2026',
    title: 'Proactive Agents v3, Templates & Voice Context',
    items: [
      {
        kind: 'added',
        description: 'Add universal 3-level Proactive Posture (On Demand, Proactive, Autonomous) with Proactive Initiative Contract and profile/control-panel switchers',
      },
      {
        kind: 'added',
        description: 'Add Proactive template category first with 4 repo-agnostic templates, multi-section Souls, and opt-in starter routine activation',
      },
      {
        kind: 'added',
        description: 'Unify Voice Mode & Argos context with Autonomous Agents via idempotent sync_voice_turn_to_thread, stub thread hydration, get_agent_voice_context, and Agent Chat Voice Mode parity',
      },
      {
        kind: 'fixed',
        description: 'Isolate desktop active mic calls from mobile Voice Realtime RPCs and preserve stopSession interim transcripts and call receipts',
      },
      {
        kind: 'fixed',
        description: 'Fix Safe Background routine precheckExpect inversion, guarded working-tree daily commits, on_session_open startup cooldown, warm mind deltas, and durable child proposal approvals',
      },
      {
        kind: 'fixed',
        description: 'Fix RoutineEditorDrawer SelectMenu labels, voice tab close-button padding, compact 960x680 voice footer clearance, and Settings selector width truncation',
      },
    ],
  },
  {
    version: '0.1.113',
    tag: 'v0.1.113',
    date: 'Dec 7, 2026',
    title: 'Approvals UI Overhaul, Explicit Unread Persistence, Rust Crate Modularization & Smaller Releases',
    items: [
      {
        kind: 'changed',
        description: 'Approvals UI Overhaul & Lateral Agent Control Hub: Redesigned thread and Agent approvals with dual inline/docked placement, recessed flush composer geometry, split Allow scope menu, floating capsule minimized briefing bar, editorial proposal cards, bespoke AgentControlPanel tabs and detail views, and removed the Teammate Inbox strip from Agent chats.',
      },
      {
        kind: 'fixed',
        description: 'Explicit Unread Green-Dot Persistence: Stopped passive unread clearing when a turn settles inside the active thread or on window focus and visibility changes, so unread completion dots remain lit until explicitly clicked, switched, or resumed with a new prompt.',
      },
      {
        kind: 'added',
        description: 'Wave 1 Rust Workspace Modularization: Extracted five standalone pure-Rust crates (`kite-vt`, `kite-templates`, `kite-native-agent`, `kite-browser-core`, `kite-cli-core`) to isolate native subsystems and accelerate incremental Cargo builds and tests.',
      },
      {
        kind: 'changed',
        description: 'Build, Bundle & Release Pipeline Optimization: Compressed bundled wallpapers and installer payload, optimized `release:fast` incremental checks and artifact pruning, and synchronized companion `kite.exe` updates on local feed publishes.',
      },
    ],
  },
  {
    version: '0.1.112',
    tag: 'v0.1.112',
    date: 'Dec 7, 2026',
    title: 'ChangedFilesCard Subagent Aggregation, Proactive Agents v2, and Voice Simplification',
    items: [
      {
        kind: 'fixed',
        description: 'Current-Turn Subagent Changed-Files Aggregation (`ChangedFilesCard`): Aggregate file edits across the main thread and current-turn subagents, swarm workers, worktrees, and nested child subagents across Threads and Agents views, preserving per-file diff stats (`SubagentChangedFilesSummary.files`), normalizing `.kite/worktrees/` paths, and maintaining focused Diffs navigation.',
      },
      {
        kind: 'added',
        description: 'Proactive Agents v2 — Continuous Learning, Safe Background Presets & Approval Dots: Add structured per-agent `learned.json` ODD and prompt learning with the `Learned` memory panel and Overview summary, three `safe_background` worktree presets (Commit Security Audit, Reference Cleanup, Daily Safe Commits) with deterministic hygiene/secret guardrails, and mandatory `Needs You` approval dots before edits touch Swarm, Chat, or protected zones.',
      },
      {
        kind: 'added',
        description: 'Argos Hands-Free Proactive Agent & Campaign Control: Extend live work radar, `peek_work_status`, and `resolve_proactive_item` across Cascaded and Realtime Voice Mode to inspect and act on Look-Around suggestions, Needs You decisions, and Evolution Campaign proposals with ambiguity and confirmation guards.',
      },
      {
        kind: 'changed',
        description: 'Simplified Voice Mode Bar & Live Subagent Parity: Replace stacked call bars, orb, and glow rings with a unified `VoiceModeFooterBar` and idle-clean `VoiceTeleprompterDock`, while projecting live `SubagentActivityCard` and `SubagentGroupRow` items inside Voice Mode timelines.',
      },
    ],
  },
  {
    version: '0.1.111',
    tag: 'v0.1.111',
    date: 'Dec 6, 2026',
    title: 'Swarm ACP Sharding Fix, Rust Workspace Crates & Monolith Test Guardrails',
    items: [
      {
        kind: 'fixed',
        description: 'Swarm ACP Daemon Sharding & RAM Savings: Scrubbed `KITE_SUBAGENT_ROLE`, `KITE_SWARM_MEMBER`, and `KITE_ROLE` from shared ACP daemon environments and pool fingerprints while preserving per-session HTTP MCP headers (`X-Kite-Role`, `X-Kite-Swarm-Member`), allowing same-tier Swarm workers to multiplex onto shared ACP shards instead of spawning one daemon per worker.',
      },
      {
        kind: 'added',
        description: 'Pure-Rust Workspace Crate Extraction (`kite-exec`, `kite-acp`, `kite-show`, `kite-tickets`): Extracted four standalone pure-Rust subsystems into workspace crates with test-isolated storage and MCP shims, eliminating eight duplicate `#[path]` module compilations from the companion `kite` CLI binary.',
      },
      {
        kind: 'changed',
        description: 'Rust Dev/Test Guardrails & Quality Gate Crate Routing: Configured `[profile.dev] codegen-units = 32`, reinforced agent role and workflow guardrails against unfiltered monolith workspace test runs, and upgraded `verify-gate` to route `src-tauri/crates/*` changes directly to fast `cargo test -p <crate>` checks.',
      },
    ],
  },
  {
    version: '0.1.110',
    tag: 'v0.1.110',
    date: 'Dec 6, 2026',
    title: 'UI Engine 121-Layouts/s Fix, RAM/GPU Cuts & Session-Scoped RightDock',
    items: [
      {
        kind: 'changed',
        description: 'UI Engine Main-Thread CPU Fix (LayoutCount -100%): Replaced Blink main-thread SVG `transform-box: fill-box` infinite animations in `AgentStatusIndicator`, `agent-presence`, `theme-visuals`, and `swarm-pack-territory` with GPU-composited HTML `<span>` / opacity-only animations, dropping 4s CDP `LayoutCount` from `484` to `0` (`-100%`), `TaskDuration` by `-86.7%`, and Main-Thread C++ burn by `14.4x`, backed by a new blocking `no-svg-fillbox-infinite-transform` design lint rule.',
      },
      {
        kind: 'changed',
        description: 'Session-Scoped RightDock `All Threads` & `Sub-agents`: Added an in-memory per-boot session tracker (`sessionThreadActivity`) so RightDock `All Threads` defaults to `This session` (starting cleanly empty after an app or PC restart and listing only live runs, threads created this session, or historical threads explicitly opened/continued this session, with an optional `All history` toggle).',
      },
      {
        kind: 'changed',
        description: 'Chat Streaming Re-Render & Layout Stability: Fixed `turnPolling` empty-events backoff, guarded `reconcileThread` `notifyThreadsChanged()` on no-op snapshots, memoized `ThreadGrid` and `ThreadTurnRail` with stable per-pane callbacks and bottom-pinned fast paths, unified `TurnActivityStatus` onto a single shared 1s ticker, and removed per-commit `clientHeight` layout reads in `useTranscriptMotion`.',
      },
      {
        kind: 'changed',
        description: 'Frontend RAM & GPU Footprint Cuts: Added bounded LRU dehydration (`MAX_HYDRATED_THREADS_IN_MEMORY = 8`) for `threadsMap`, removed residual always-visible `backdrop-filter: blur(...)` surfaces in Show and Argos overlays, dropped `will-change` from infinite pulses, capped Terminal Canvas DPR at `<= 2`, and shortened idle `DiffWorkerPoolProvider` worker disposal from `60s` to `5s`.',
      },
    ],
  },
  {
    version: '0.1.109',
    tag: 'v0.1.109',
    date: 'Dec 6, 2026',
    title: 'Multi-Agent Build/Test Acceleration & UI Main-Thread Optimization',
    items: [
      {
        kind: 'changed',
        description: 'Multi-Agent Worktree Sharing & Resource Caps: Provisioned Swarm and Campaign worktrees now create safe `node_modules` junctions (with reparse-point-only cleanup), share a canonical `CARGO_TARGET_DIR`, apply `.cargo/config.toml` (`build.jobs = 6`), and cap child worker parallelism (`CARGO_BUILD_JOBS`, `RAYON_NUM_THREADS`, `VITEST_MAX_WORKERS`, `NODE_OPTIONS`).',
      },
      {
        kind: 'changed',
        description: 'Cross-Worktree Context Cache & Heavy-Check Serialization: `kite-ctx` now normalizes workspace cache roots via `--git-common-dir` while preserving exact per-worktree dirty fingerprints, caps Swarm default check concurrency to 2, and serializes heavy build/test commands across processes via a panic-safe RAII lock.',
      },
      {
        kind: 'changed',
        description: 'Faster Frontend Tests, Builds & Quality Gate: Vitest now honors `VITEST_MAX_WORKERS` and runs verified pure-Node `.test.ts` suites without `jsdom` or DOM setup (cutting pure TS test runs by up to 9.4x), Tailwind skips `*.test.*` files during builds, TypeScript uses incremental `.kite/cache/tsconfig.tsbuildinfo` (3.2x faster warm checks), and `verify-gate.mjs` targets changed files via `vitest related --run` with conditional `tsc`/Rust module filters.',
      },
      {
        kind: 'changed',
        description: 'UI Engine Main-Thread & GPU CPU Reduction: Paused `PackRigCanvas` rAF loops on idle/waiting members, paced low-FPS rigs with `setTimeout` instead of every vsync, lowered small-canvas resampling overhead (`<= 96px`), replaced main-thread SMIL `<animateMotion>` loops in Swarm views with compositor-only CSS paused on minimize, tuned smooth streaming cadence (`33ms` / `2,500` chars), and suppressed no-op 4s `liveChatRunsStore` broadcasts.',
      },
    ],
  },
  {
    version: '0.1.108',
    tag: 'v0.1.108',
    date: 'Dec 6, 2026',
    title: 'External MCP Pooling, Dev Isolation & UI Engine Runtime Optimization',
    items: [
      {
        kind: 'added',
        description: 'enable default-on multi-path external stdio MCP pooling via SharedStdioMcpHub and transparent kite mcp-proxy CLI bridge with Slim-tier zero-spawn and standalone Windows shim fallback',
      },
      {
        kind: 'added',
        description: 'add mechanical no-noncompositor-infinite-animation lint rule to verify:design preventing CSS repaint regressions',
      },
      {
        kind: 'changed',
        description: 'pre-render blurred StageBackdrop wallpapers via downscaled offscreen LRU canvas cache and throttle background/minimized thread polling with PackRigCanvas minimized pause',
      },
      {
        kind: 'changed',
        description: 'add periodic idle thread dehydration in background reaper to lower steady Rust host memory footprint',
      },
      {
        kind: 'fixed',
        description: 'route GUI plugin MCP calls through detached daemon HTTP Hub, deduplicate ACP session mcpServers, isolate Debug builds from global configs, attribute ACP MCP processes in Resource Monitor, and eliminate non-compositor infinite CSS animations',
      },
    ],
  },
  {
    version: '0.1.107',
    tag: 'v0.1.107',
    date: 'Dec 6, 2026',
    title: 'Antigravity ACP Scaling & Kite-Ctx Multi-Agent Expansion',
    items: [
      {
        kind: 'added',
        description: 'share Antigravity ACP daemons reliably across parallel subagents, roles, and workspaces via sharded pools and Slim customization tier',
      },
      {
        kind: 'added',
        description: 'activate default-on loopback MCP HTTP Hub with cross-process daemon sync and per-session ACP header injection',
      },
      {
        kind: 'added',
        description: 'expand kite-ctx with cross-session ReadCache safety, workspace-fingerprinted tool_cache, external MCP proxy pooling, and unified PreToolUse hooks',
      },
      {
        kind: 'changed',
        description: 'perf: add lock-free SessionManager polling, config RPC pipelining, Condvar event-driven turn pump, single-pass frame parsing, incremental catchup, and async SQLite flush',
      },
      {
        kind: 'fixed',
        description: 'enforce fail-closed agent Places and authorized roots across multiplexed MCP calls and PreToolUse write hooks',
      },
    ],
  },
  {
    version: '0.1.106',
    tag: 'v0.1.106',
    date: 'Dec 5, 2026',
    title: 'Swarm nativo + cross-provider y Plataforma de Layouts y Mods v2',
    items: [
      {
        kind: 'added',
        description: 'Integración de Swarm nativo de Antigravity en threads con detección automática del panel swarm/swarm_board en RightDock, shim ESM de sidecar_sdk sin dependencia de Antigravity Desktop y sincronización de tema, hilo activo y apertura de archivos/workers',
      },
      {
        kind: 'added',
        description: 'Paridad cross-provider de Kite Swarm con /swarm en todos los proveedores (/kite-swarm en Antigravity), sharding n/tasks, roles de sistema narrator y monitor, y tablero RightDock de 5 pestañas (Overview sandboxed, Board Feed con búsqueda/filtros/canales/no leídos, Roster agrupado, Activity Graph con replay y exportación GIF89a, y Raw)',
      },
      {
        kind: 'added',
        description: 'Plataforma de Layouts y Mods v2 con shell estructural de 5 regiones (side-dock con split y bottom-drawer), modos icon-rail y triage-inbox, vista previa no oclusiva (Preview Pill HUD) y dos nuevos layouts oficiales (code-cockpit y swarm-deck)',
      },
      {
        kind: 'added',
        description: 'Seis nuevos Mods oficiales multi-región (approvals-triage, git-worktree-pulse, swarm-mini-tree, quality-gate-pulse, context-cost-meter y local-ports-watcher) con suscripción perezosa por slices y persistencia dedicada en mods/state.json',
      },
      {
        kind: 'changed',
        description: 'Precedencia automática entre herramientas nativas de swarm y kite-dispatch en threads de Antigravity, y ordenamiento working-first con reordenación manual en la barra lateral de threads',
      },
      {
        kind: 'fixed',
        description: 'Confinamiento de swarm_id contra path traversal, validación de esquema y preservación de la última vista válida ante view.json/view.html inválidos o mayores a 64 KB, y refresco en vivo de alertas systemAttention',
      },
    ],
  },
  {
    version: '0.1.105',
    tag: 'v0.1.105',
    date: 'Dec 4, 2026',
    title: 'Galería de Layouts y Mods, ODD Tracker y Mods interactivos instalables',
    items: [
      {
        kind: 'added',
        description: 'Galería unificada de Layouts estructurales y Region Mods en Configuración -> Personalización con instalación verificada por SHA-256',
      },
      {
        kind: 'added',
        description: 'Nuevo Region Mod oficial ODD Tracker para visualizar specs ODD, ratios T# completadas/pendientes y handoff de continuación al hilo activo',
      },
      {
        kind: 'added',
        description: 'Cuatro Mods interactivos opcionales e instalables bajo demanda (Focus Timer, Scratchpad, Bomb Sprint y KiteVerse) con carga React.lazy y proyecciones en barra lateral y barra de estado',
      },
      {
        kind: 'changed',
        description: 'Eliminadas las mini-apps built-in del menú New tab y la sección Estructura y componentes por área de Personalización, dejando el entorno base limpio por defecto',
      },
      {
        kind: 'fixed',
        description: 'Corregido el colapso horizontal en paneles sobre PanelShell dentro del RightDock y el scroll automático de pestañas activas en la barra superior',
      },
      {
        kind: 'fixed',
        description: 'Corregida la serialización Rust Option::None/null en manifiestos de Mods instalados para garantizar validación consistente entre backend y frontend',
      },
    ],
  },
  {
    version: '0.1.104',
    tag: 'v0.1.104',
    date: 'Dec 3, 2026',
    title: 'Títulos semánticos y búsqueda full-text en conversaciones',
    items: [
      {
        kind: 'added',
        description: 'Títulos semánticos automáticos en segundo plano usando Gemini 4 Hydrogen (low) con fallback heurístico mejorado ES/EN y actualización en vivo sin recargar',
      },
      {
        kind: 'added',
        description: 'Búsqueda full-text persistente con SQLite FTS5 sobre todas las conversaciones (incluidos threads antiguos deshidratados), insensible a acentos y con extracto resaltado en sidebar y rail',
      },
      {
        kind: 'added',
        description: 'Regenerate title ahora genera títulos semánticos reales respetando siempre los renombrados manuales del usuario',
      },
      {
        kind: 'changed',
        description: 'Al hacer click en un resultado que coincide dentro del cuerpo del chat, abre el thread y salta al mensaje coincidente',
      },
      {
        kind: 'fixed',
        description: 'Corregido test de snapshot desfasado en chat::recipe respecto a Operating Context Rule',
      },
    ],
  },
  {
    version: '0.1.103',
    tag: 'v0.1.103',
    date: 'Dec 1, 2026',
    title: 'Agents Workspace Hub, Templates y visibilidad de agentes en sidebar',
    items: [
      {
        kind: 'added',
        description: 'Nuevo Agents Workspace Hub accesible desde la sidebar de Thread con pestañas My Agents, Templates y Environment',
      },
      {
        kind: 'added',
        description: 'Controles persistentes para pinear, ocultar y alternar la sidebar entre Auto (Top 3) y Pinned Only, incluyendo menú contextual Hide from Sidebar',
      },
      {
        kind: 'added',
        description: 'Galería de Templates embebida con instalación en 1 clic, Blank Agent y Customize in Editor precargado',
      },
      {
        kind: 'changed',
        description: 'Panel Environment con diagnóstico e instalación de engines CLI y accesos directos a Subagent Stack & Models, Group Rooms y Routines',
      },
    ],
  },
  {
    version: '0.1.102',
    tag: 'v0.1.102',
    date: 'Dec 1, 2026',
    title: 'Unificacion de Thread + Agentes en sidebar y nuevo switcher Code | Thread',
    items: [
      {
        kind: 'added',
        description: 'Banda fija de Agentes (top 3 prioritarios, desborde +N more y Group Rooms) integrada en la sidebar de Thread con filas destacadas de 38px y avatares de 26px',
      },
      {
        kind: 'changed',
        description: 'Simplificacion de la barra superior a dos modos (Code | Thread) con acceso unificado a Agentes y Routines desde Thread',
      },
      {
        kind: 'changed',
        description: 'Nuevo switcher superior simetrico y centrado al pixel con diferenciacion de color por modo (azul/cian para Code y violeta para Thread), icono de matriz de 4 puntos para Thread y animacion de transicion mejorada',
      },
    ],
  },
  {
    version: '0.1.101',
    tag: 'v0.1.101',
    date: 'Dec 1, 2026',
    title: 'Mejoras en Agents Hub, Argos Voice Mode y Workbench',
    items: [
      {
        kind: 'added',
        description: 'Agents Hub, grupos de agentes, plantillas y control en vivo',
      },
      {
        kind: 'added',
        description: 'Mejoras en Argos Voice Mode, pipeline de audio y kite-ctx',
      },
      {
        kind: 'added',
        description: 'Split de threads, Code Workbench y soporte ACP/stream',
      },
    ],
  },
  {
    version: '0.1.100',
    tag: 'v0.1.100',
    date: 'Nov 29, 2026',
    title: 'Mejoras en Voice Mode, VAD adaptativo y control de subagentes',
    items: [
      {
        kind: 'added',
        description: 'VAD adaptativo, mejoras en transcripcion de voz (VoiceTranscriptPane) y seccion de latencia de Argos',
      },
      {
        kind: 'added',
        description: 'Mejoras en acciones de lanzamiento de threads y control/dispatch de subagentes desde Argos',
      },
      {
        kind: 'changed',
        description: 'Ajustes de credenciales, RPC remoto y sincronizacion de audio/configuracion de voz',
      },
      {
        kind: 'fixed',
        description: 'Correcciones en precalentamiento, fallback de ElevenLabs Realtime y manejo de fallos del operador',
      },
    ],
  },
];
