import type {
  ReleaseCategory,
  RawReleaseItem,
  ReleaseItem,
  ReleaseNote,
  RawReleaseNote,
} from './changelog/types';
import { RELEASES_RECENT } from './changelog/releasesRecent';
import { RELEASES_EARLY } from './changelog/releasesEarly';

export type {
  ReleaseCategory,
  RawReleaseItem,
  ReleaseItem,
  ReleaseNote,
  RawReleaseNote,
};

/** Official historical and current releases for Kite Code Desktop */
export const KITE_RELEASES: RawReleaseNote[] = [
  {
    version: '0.1.139',
    tag: 'v0.1.139',
    date: 'Dec 16, 2026',
    title: 'Mods, Layouts & Studio Gallery Previews Redesign',
    items: [
      {
        kind: 'added',
        description: 'Redesign KiteVerse with a 48px PixelFX studio stage fitting 640x400 and Git Timeline with a unified branch sync bar, worktree and semantic diff deltas, and sculpted commit rail',
      },
      {
        kind: 'added',
        description: 'Add first-class titlebar preview variant for TitleBar mini-mods (MCP Hub, Context Radar) and automated zero-duplicate preview guardrails',
      },
      {
        kind: 'changed',
        description: 'Upgrade visual craft across all 16 Mods, 8 Layouts, Marketplace studio matte cards, and Quick Preview modal in Dark and Light mode',
      },
      {
        kind: 'changed',
        description: 'Regenerate all 80 gallery WebP previews (10 layout + 70 mod) with clean zero-tab-bar framing and synced SHA-256 catalogs',
      },
      {
        kind: 'fixed',
        description: 'Prevent sidebar Active Mods vertical crushing, fix live ODD spec discovery in Plans layout, and eliminate Spanish copy leakage in English mod widgets and Quick Preview',
      },
    ],
  },
  {
    version: '0.1.138',
    tag: 'v0.1.138',
    date: 'Dec 16, 2026',
    title: 'Transparent Royal Cobalt Desktop App Icon',
    items: [
      {
        kind: 'changed',
        description: 'Switch Windows and Linux desktop app icons to a background-free 94%-fill Royal Cobalt Swallowtail mark for sharp taskbar parity',
      },
      {
        kind: 'changed',
        description: 'Upgrade browser and web favicons to the full-bleed transparent Swallowtail mark while preserving Obsidian HIG tiles on macOS, iOS, and Android',
      },
      {
        kind: 'fixed',
        description: 'Track src-tauri/icons changes in Rust build scripts and refresh pinned Windows Taskbar shortcuts and shell icon cache on update',
      },
    ],
  },
  {
    version: '0.1.137',
    tag: 'v0.1.137',
    date: 'Dec 15, 2026',
    title: 'Unified Memory & Harness, Native IOCP Engine, Workspace RAM Cache, DAG Checks & Smart Web Fetch',
    items: [
      {
        kind: 'added',
        description: 'Launch Kite Unified Memory v9 with standalone 24-tool MCP server, Multi-Host Harness Manager (backups, cutover, doctor), and bidirectional local-to-VPS delta sync',
      },
      {
        kind: 'added',
        description: 'Upgrade kite-exec to a Win32 IOCP and overlapped named-pipe engine with handle-list isolation, suspended Job Object assignment, orphan-pipe helper reaping, PATH/ENV caching, and smart console code-page decoding',
      },
      {
        kind: 'added',
        description: 'Add a 64 MB 16-way sharded CLOCK RAM workspace cache with overlapped ReadDirectoryChangesW watching, in-process batch search, cached outlines/slices, and watched-epoch git fingerprint memoization',
      },
      {
        kind: 'added',
        description: 'Add DAG dependencies (id, after, after_any, $OUT_*/$FILE_*), fail_fast cancellation, and per-job reserve_output_bytes budgeting to kite_run_checks while preserving HeavyCheckLockGuard serialization',
      },
      {
        kind: 'added',
        description: 'Add lightweight SSRF-hardened kite_web_fetch and smart_digest structural distiller with 1-hour RAM/disk caching, ETag 304 revalidation, BM25/section/find/lines retrieval, and CCR FTS5 spillover',
      },
      {
        kind: 'added',
        description: 'Add interactive stdin write, 1 MiB UTF-8-safe ring buffering, CRLF multiline regex and TCP port readiness wait_for probes, and FIFO consumer serialization to kite_bg_task',
      },
      {
        kind: 'changed',
        description: 'Upgrade Agent Contracts to v15 with CommonMark fence-safe truncation, full Cow ANSI/OSC/DCS stripping, MCP eager-load metadata, client-aware inline MTU, atomic lock-retry config writes, and kite ctx doctor volume/cache profiling',
      },
      {
        kind: 'fixed',
        description: 'Resolve Windows orphan-pipe EOF deadlocks in kite_run_checks and kite ctx exec and ignore internal .git lock churn in the directory watcher',
      },
    ],
  },
  {
    version: '0.1.136',
    tag: 'v0.1.136',
    date: 'Dec 14, 2026',
    title: 'Argos Voice Fluency, Cross-Project Access, Lazy Sidebar Chats, Campaigns v11 and Character Auras',
    items: [
      {
        kind: 'added',
        description: 'Add conversational Voice Mode early acknowledgements, preamble TTS streaming for async plans, and automatic cross-project workspace delegation for Argos without folder-switch prompts',
      },
      {
        kind: 'added',
        description: 'Add selective Voice Mode to Argos persistence (ephemeral quick UI actions vs persisted substantive sessions) and lazy-loaded sidebar agent conversations (top 3 immediate plus strictly on-demand paginated Show more)',
      },
      {
        kind: 'added',
        description: 'Upgrade agent contracts to v11 with cross-agent semantic suggestion deduplication, 2-layer suggestion schema, dirty-checkout campaign slice auto-merge to kite/integration, parallel blind debate judges, auto-starting queued campaigns, and an Evolution workspace selector',
      },
      {
        kind: 'added',
        description: 'Ship Character Packs v1.2.0 with 336 on-demand phase aura strips, circular Orb aura clipping, and 34px optically framed sidebar agent avatars',
      },
      {
        kind: 'added',
        description: 'Add agent thread workspace placement with subdirectory resolution, kite_thread workspace controls, and 1-click Add as project confirmation for unregistered folders',
      },
      {
        kind: 'fixed',
        description: 'Stop hourly precheck-less look_around routine spam and duplicate bell notifications in favor of Argos single-voice routing, and isolate campaign stage threads from the sidebar agent rail',
      },
      {
        kind: 'fixed',
        description: 'Fix native WebView2 border overshoot when expanding the browser pane, restore live quota plan detection with official provider icons, and align all six Director boundAgentId guards',
      },
    ],
  },
  {
    version: '0.1.135',
    tag: 'v0.1.135',
    date: 'Dec 14, 2026',
    title: 'Argos Context Mirror, Character Powers, Unified Modals and Fluid Prompt Choreography',
    items: [
      {
        kind: 'added',
        description: 'Add Argos Context Mirror and non-destructive remote repository freshness checks with secret/path sanitization and primary host context injection',
      },
      {
        kind: 'added',
        description: 'Rework character art packs with Click-to-Cast PixelFX signature special powers, legible thread/subagent avatar sizing, and curated Mods v2 ecosystem',
      },
      {
        kind: 'added',
        description: 'Unify modal landscape geometry across standalone dialogs/sheets and add in-modal Back/Forward navigation with inline wide subviews in Settings',
      },
      {
        kind: 'added',
        description: 'Add per-provider CLI update tracking toggles in Accounts & Providers and an Auto-update switch in the top-bar updates popover',
      },
      {
        kind: 'added',
        description: 'Add Pin/Unpin controls for per-agent conversations in the sidebar agents band and AgentChatSwitcher',
      },
      {
        kind: 'fixed',
        description: 'Unify GPU-composited 260ms prompt send and draft-to-conversation transition choreography across Thread and Agent Chat without scroll bounce or footer snap',
      },
      {
        kind: 'fixed',
        description: 'Reconcile remote subagent lifecycle tracking, exclude internal learning-curator threads from Subagents, and filter delegated subagent threads from Background Tasks',
      },
    ],
  },
  {
    version: '0.1.134',
    tag: 'v0.1.134',
    date: 'Dec 13, 2026',
    title: 'Kite Code v0.1.134',
    items: [
      {
        kind: 'changed',
        description: 'Unified remote threads inside project roster with reactive cache, inline remote thread chat stage, and VPS on-demand automations kill-switch',
      },
    ],
  },
  {
    version: '0.1.133',
    tag: 'v0.1.133',
    date: 'Dec 13, 2026',
    title: 'Cross-OS Thread Porting & Always-On VPS',
    items: [
      {
        kind: 'added',
        description: 'Cross-OS active thread porting (Windows, Linux, macOS) with dirty-state patch transfer, HostProfile detection, and bidirectional Pull Back',
      },
      {
        kind: 'added',
        description: 'Agent-callable kite_thread transfer, pull_back, and remote launch plus unified Remote Threads sidebar and Host Selector pill',
      },
      {
        kind: 'added',
        description: 'Always-On VPS Waves 2-3 with remote Terminal tab, RightDock node previews, Routines and Campaigns node targeting, shared budgets and circuit breakers, live config sync, cursored event replay, and offline outbox',
      },
    ],
  },
  {
    version: '0.1.132',
    tag: 'v0.1.132',
    date: 'Dec 13, 2026',
    title: 'Kite Code v0.1.132',
    items: [
      {
        kind: 'changed',
        description: 'Installable Google Stitch MCP extension + sandboxed Show prototype block (verified E2E); Agents v5 Trust Ladder, Intent Backlog, Learning Loop v2 & Contract v9; Remote Terminal RPCs, Config Sync v2 hardening, and Desktop version-drift/pull/update controls; fixed nested dialog Escape propagation.',
      },
    ],
  },
  {
    version: '0.1.131',
    tag: 'v0.1.131',
    date: 'Dec 13, 2026',
    title: 'Kite Code v0.1.131',
    items: [
      {
        kind: 'added',
        description: 'Quarantined legacy Mobile v0.6.0 OTA upgrade bridge via Desktop Tailscale Funnel; added: 1-tap Connect VPS pairing handoff (remote_nodes.pair_handoff + system.pairing.create); fixed: Linux Antigravity OAuth discovery and remote subagent error text',
      },
    ],
  },
  {
    version: '0.1.130',
    tag: 'v0.1.130',
    date: 'Dec 13, 2026',
    title: 'Unified Triage Inbox, Act-First Autonomy & VPS Execution Bridge',
    items: [
      {
        kind: 'added',
        description: 'Unified Triage and Decisions Inbox for Ready to Review, Needs You, and Automations with Undo log',
      },
      {
        kind: 'added',
        description: 'Act-first worktree autonomy under fullAccess with watermarked silent heartbeats and 3-failure circuit breaker',
      },
      {
        kind: 'added',
        description: 'ExecutionHost VPS dispatch bridge with host targeting on kite_subagent_run, subagent.run/wait RPCs, and Git remote workspace matching',
      },
      {
        kind: 'added',
        description: 'Hardened remote gateway with single-use ws-ticket auth, CORS allowlist, IP rate limiting, device scopes, ESTOP fan-out, and safe git fetch/pull RPCs',
      },
      {
        kind: 'fixed',
        description: 'Hardened remote git RPC validation, fail-closed revoked device scopes, ESTOP resume isolation, and Triage Inbox routine/merge IPC parity',
      },
    ],
  },
  {
    version: '0.1.129',
    tag: 'v0.1.129',
    date: 'Dec 12, 2026',
    title: 'On-Demand Character Packs & Wallpapers Marketplace',
    items: [
      {
        kind: 'added',
        description: 'Add on-demand Character Packs pillar in Marketplace with 48x48 animated PixelFX packs (Kittens, Owls, Astrobots, Spirits, Anime Legends, Pocket Monsters), SHA-256 ZIP install, local sideloading, and jailed kite-char-pack:// serving',
      },
      {
        kind: 'added',
        description: 'Upgrade built-in The Pack (48x48) and Side Prowl (64x48 quadruped) character strips with higher-detail silhouettes, animation frames, and live customization previews',
      },
      {
        kind: 'added',
        description: 'Add on-demand Wallpapers pillar in Marketplace (14 scenes with lightweight 384x216 previews, SHA-256 ZIP install, local sideloading, and jailed kite-wallpaper:// protocol) removing 2.80 MB of bundled wallpapers from the base installer',
      },
      {
        kind: 'changed',
        description: 'Render clean atmospheric CSS gradient fallback in StageBackdrop when a wallpaper is not downloaded yet and keep Settings Customizations focused on built-ins plus installed scenes',
      },
      {
        kind: 'fixed',
        description: 'Preserve sibling characters and wallpapers catalogs in template-packs/dist when rebuilding layout/mod catalogs and enforce zero bundled wallpapers in verify-template-bundle',
      },
    ],
  },
  {
    version: '0.1.128',
    tag: 'v0.1.128',
    date: 'Dec 12, 2026',
    title: 'Argos Primary Agent, Mandates, Live Layouts & Pipeline Hardening',
    items: [
      {
        kind: 'added',
        description: 'Promote Argos to the pinned, non-deletable primary agent with shared voice/agent mind identity, daemon residency, and full orchestration toolset',
      },
      {
        kind: 'added',
        description: 'Add Free, Proposal, and Builder work lanes with persisted SQLite mandates, budget auto-pause, approval cards, and configurable Free-Lane Daily Budget in Settings',
      },
      {
        kind: 'added',
        description: 'Add per-mandate isolated worktrees, serialized persistent kite/integration auto-merge worktree with conflict attribution, remote branch fetch, and shared Cargo build cache',
      },
      {
        kind: 'added',
        description: 'Add single-voice Argos morning/evening briefs, per-agent work digests, batched Needs You decisions, notification tiers with daily Now caps, and reactive time/condition reminders',
      },
      {
        kind: 'added',
        description: 'Consolidate agent team templates (Argos, Git Steward, Spec Keeper, Verifier on Gemini 4 Neon, on-demand Product Owner, Evolution Architect) and upgrade reconciliation contract to v7 preserving memory and SOUL',
      },
      {
        kind: 'added',
        description: 'Auto-checkpoint full-access turns with structured action ledger and one-click Undo while keeping irreversible actions gated',
      },
      {
        kind: 'added',
        description: 'Add Live Layout Composer, Right-Dock Terminal tab, usage attribution ledger, and smooth draft-to-conversation transition motion',
      },
      {
        kind: 'changed',
        description: 'Align all bundled full-access charters and tool policies with D1/D2 autonomy and add charter_autonomy_contradiction Doctor auto-fix',
      },
      {
        kind: 'security',
        description: 'Narrow the built-in .kite/** sensitive-path veto to allow safe internal directories while continuing to block .env*, .kite/vps/**, private keys, sanitizer writes, and cwd traversal escapes',
      },
      {
        kind: 'fixed',
        description: 'Harden build/test/ctx pipelines with scalar-only .cargo/config.toml, worktree cache hygiene, Job-Object ctx exec, and scoped verification gates',
      },
    ],
  },
  {
    version: '0.1.127',
    tag: 'v0.1.127',
    date: 'Dec 12, 2026',
    title: 'Unified Autonomy Resolver, Per-Workspace Auto-Commit Opt-In & Git Steward S1',
    items: [
      {
        kind: 'added',
        description: 'Unified effective-autonomy resolver (autonomy.rs) enforcing strict priority ordering across chat pipeline, agent tool policies, subagent inheritance, agent mind writes, and routine settlement, plus approval gate diagnostics counters.',
      },
      {
        kind: 'added',
        description: 'Per-workspace opt-in for automatic routine local commit and merge on non-protected feature branches (default OFF for every repository, configurable per workspace in Settings -> Subagents without hardcoding projects).',
      },
      {
        kind: 'added',
        description: 'Hard Git Steward S1 safety guards in code (git.rs) enforcing protected branch blocking (main/master), fail-closed non-human origin/actor checks, pre-staging hygiene and clean-room sanitizer pre-flight, and agent force/destructive push blocking.',
      },
      {
        kind: 'added',
        description: '"Why did it ask?" deciding-layer reason strip and explicit provider clamp notice badge on ChatApprovalCard and approval work items with full EN/ES parity and WCAG AA contrast.',
      },
      {
        kind: 'fixed',
        description: 'Aligned fullAccess prompt compilation with runtime tool policy enforcement, fixed stale inherited thread modes and 3-hop subagent mode inheritance, enforced ESTOP on auto-applied low-risk memory writes with undo audit, and bumped AGENT_CONTRACT_VERSION to 6 with autonomy_mode_contradiction Doctor checks.',
      },
    ],
  },
  {
    version: '0.1.126',
    tag: 'v0.1.126',
    date: 'Dec 12, 2026',
    title: 'Native Semantic Styling for Remote Nodes & VPS Workspace',
    items: [
      {
        kind: 'fixed',
        description: 'Migrated the sidebar Remote Node status pill and popover (remote-node-pill.css), Settings Remote Nodes cards (remote-tab.css), and the Remote Node Workspace execution view (remote-workspace.css) from uncompiled Tailwind utility classes to native token-backed semantic CSS stylesheets.',
      },
      {
        kind: 'fixed',
        description: 'Portaled the sidebar Remote Nodes popover into document.body with viewport-clamped fixed positioning so node cards and action buttons never clip inside the sidebar or truncate EN/ES labels.',
      },
      {
        kind: 'changed',
        description: 'Upgraded Remote Node Workspace primary buttons and light-mode status badges to WCAG AA contrast, fixed Settings card action wrapping and container-query cascade order, and improved narrow-viewport (960x680) header wrapping and unified diff height.',
      },
    ],
  },
  {
    version: '0.1.125',
    tag: 'v0.1.125',
    date: 'Dec 11, 2026',
    title: 'Linux Port, Persistent Remote Nodes & Live Desktop Execution Surface',
    items: [
      {
        kind: 'added',
        description: 'Cross-platform Linux port (XDG paths, Unix shell/pipes, WebKitGTK CDP transport) and headless --server daemon mode',
      },
      {
        kind: 'added',
        description: 'Persistent BYO Remote Nodes (autoConnect, zero-polling WebSocket heartbeat/backoff, portable config.snapshot/config.apply sync, and SidebarFooter presence pill)',
      },
      {
        kind: 'added',
        description: 'Full-stage Remote Node Desktop Execution Surface (multiplexed remote_node_rpc, live streaming threads, HITL approvals inbox, and remote Git changes/diff viewer)',
      },
      {
        kind: 'added',
        description: 'Multi-agent browser concurrency, scale-factor sync, and smooth resize presentation improvements',
      },
    ],
  },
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
  {
    version: '0.1.99',
    tag: 'v0.1.99',
    date: 'Nov 29, 2026',
    title: 'Split de Threads, confiabilidad de voz de Argos y mejoras en subagentes',
    items: [
      {
        kind: 'added',
        description: 'Division de paneles en Threads (ThreadSplitPickerPane y tree split) con navegacion por teclado',
      },
      {
        kind: 'added',
        description: 'Confiabilidad de voz de Argos, audio ducking por aplicacion y mejoras en captura de audio nativa',
      },
      {
        kind: 'changed',
        description: 'Refinamientos en la vista de subagentes, grafo de actividad Swarm y estilos del chat',
      },
      {
        kind: 'fixed',
        description: 'Correcciones en precalentamiento de sesion de voz, fallback de TTS y monitoreo de turnos',
      },
    ],
  },
  {
    version: '0.1.98',
    tag: 'v0.1.98',
    date: 'Nov 28, 2026',
    title: 'Argos Live Awareness, Voice Mode y mejoras en la plataforma de agentes',
    items: [
      {
        kind: 'added',
        description: 'Radar de trabajo en vivo para Argos (peek_work_status) con contexto en tiempo real de agentes, subagentes y threads',
      },
      {
        kind: 'added',
        description: 'Busqueda rapida difusa de threads (search_threads) y acoplamiento completo con Voice Mode',
      },
      {
        kind: 'changed',
        description: 'Mejoras en el shell unificado, workbench de codigo, barra lateral Pro y controles de esfuerzo Planner/Executor',
      },
      {
        kind: 'fixed',
        description: 'Correcciones de estabilidad en plataforma de agentes v4, alertas de cuota sin repeticion y watchdog de turnos',
      },
    ],
  },
  {
    version: '0.1.97',
    tag: 'v0.1.97',
    date: 'Nov 28, 2026',
    title: 'Ghosty definitivo, avatares reactivos y color personalizable',
    items: [
      {
        kind: 'added',
        description: 'Nueva mascota definitiva Ghosty con 8 ediciones modulares (Clasico, Mago, Astronauta, Royal, Dev, Chef, Explorador y Celestial), seguimiento suave del cursor y selector de color propio en Configuracion -> Personalizacion (color del tema, 7 presets y picker hex)',
      },
      {
        kind: 'added',
        description: 'Avatares reactivos de agentes con seguimiento del cursor, 4 auras redisenadas (Halo, Orbita 3D, Chispas y Radar), accesorios opcionales, vista previa interactiva en vivo y presencia individual por agente en Agent Chat',
      },
      {
        kind: 'changed',
        description: 'Reemplazo de la marca de agua de portada por una trama arquitectonica sutil CSS-only y consolidacion del layout fusionado con divisores hairline y barra lateral redimensionable',
      },
      {
        kind: 'fixed',
        description: 'Mejoras de estabilidad en la plataforma de agentes v4, alertas de cuota sin repeticion, ordenamiento del roster de subagentes y limpieza automatica de artefactos obsoletos de compilacion',
      },
    ],
  },
  {
    version: '0.1.96',
    tag: 'v0.1.96',
    date: 'Nov 27, 2026',
    title: 'Browser agentico, estabilidad de subagentes y sesiones ACP reanudadas',
    items: [
      {
        kind: 'added',
        description: 'Motor de browser agentico integrado in-process con WebView2 CDP, multiples pestanas por agente, herramienta MCP kite_browser, CLI kite browser, rol browser y cache semantico kite-ctx v3',
      },
      {
        kind: 'fixed',
        description: 'Bloqueo de replay de historial y notificaciones huerfanas al reanudar sesiones ACP (antigravity_acp, grok_pool y grok) para evitar respuestas previas duplicadas debajo del prompt en Agents y Threads',
      },
      {
        kind: 'fixed',
        description: 'Normalizacion de nombres de herramientas ACP en subagentes/fallback, manejo silencioso de timeouts parciales en wait, alineacion de conteo MCP (13 herramientas), limite <2KB en reglas dispatch y carga lazy en AgentsView',
      },
    ],
  },
  {
    version: '0.1.95',
    tag: 'v0.1.95',
    date: 'Nov 27, 2026',
    title: 'Runtime extensible de plugins, arranque lazy de sidecars y diagnostico de fallos',
    items: [
      {
        kind: 'added',
        description: 'Runtime extensible de plugins con soporte de manifiestos multi-formato, instalacion desde carpeta local, repositorio Git o archivo .zip, catalogo configurable por feeds, paneles Web UI de sidecars en RightDock, enlaces clicables sidecar:// en chat, integracion MCP/skills/reglas/perfiles de agente, MCP Apps sandboxeadas (ui://), hooks nativos de ciclo de vida y sidecars programados por cron.',
      },
      {
        kind: 'changed',
        description: 'Arranque bajo demanda (lazy) por defecto para sidecars Web UI (autoStartUiSidecars en false), inicializacion diferida del proxy loopback (2 workers Tokio solo cuando un sidecar esta activo), consulta diferida de MCP Apps al abrir el menu New tab y detencion automatica del sidecar al cerrar su ultima pestana en RightDock para reducir el consumo base de RAM.',
      },
      {
        kind: 'fixed',
        description: 'Persistencia de panics fatales en crash.log tambien en builds release y mejora del script update-and-launch.ps1 para limpiar bloqueos de WebView2 y lanzar la aplicacion en el escritorio interactivo del usuario.',
      },
    ],
  },
  {
    version: '0.1.94',
    tag: 'v0.1.94',
    date: 'Nov 26, 2026',
    title: 'Correccion de permisos ACP y cambio rapido entre modos',
    items: [
      {
        kind: 'fixed',
        description: 'Correccion del flujo de permisos ACP (session/request_permission con params.toolCall, preservacion del tipo de id JSON-RPC, normalizacion camelCase/optionId y alcance de aprobacion por sesion) para evitar rechazos silenciosos en modo acceptEdits.',
      },
      {
        kind: 'fixed',
        description: 'Soporte para frames usage_update (used/size), preservacion de result.usage y stopReason en el adaptador persistente, y deduplicacion del fallback de transcript frente a llamadas call_* ya recibidas por ACP.',
      },
      {
        kind: 'changed',
        description: 'Reduccion drastica de latencia al cambiar entre Agent, Code y Thread mediante aislamiento con React.memo, callbacks estabilizados, carga diferida de subtabs y perfil/mente en AgentsView, fast-path sin reflow en ChatComposer, cache TTL en listConnections, cortocircuito en capas ocultas de useTranscriptMotion y agrupamiento memoizado en ThreadRoster.',
      },
    ],
  },
  {
    version: '0.1.93',
    tag: 'v0.1.93',
    date: 'Nov 26, 2026',
    title: 'Optimizacion integral de RAM, daemons multiplexados, Hub MCP y Fast Lane nativo',
    items: [
      {
        kind: 'added',
        description: 'Motor Fast Lane nativo en Rust para API Keys oficiales y gateway OpenCode Go con herramientas de workspace sandboxeadas, cliente MCP HTTP/stdio, compactacion en 2 etapas y telemetria en tiempo real.',
      },
      {
        kind: 'added',
        description: 'Pools multiplexados compartidos para daemons persistentes (Antigravity ACP, OpenCode server y Grok ACP), Hub MCP HTTP/Stdio centralizado en kite-core, ProcessGovernor FIFO (limite configurable 1-8) y cierre inmediato de subagentes efimeros.',
      },
      {
        kind: 'changed',
        description: 'Reduccion del consumo base de RAM en Rust (-84% Private Bytes en pruebas aisladas) mediante stubs lazy de hilos (LRU de 8), aislamiento SQLite del daemon, compactacion unica de bloat legado, code-splitting de arranque (780 kB) y ventana inicial de 48 filas en AgentChatShell.',
      },
      {
        kind: 'fixed',
        description: 'Eliminacion de fugas de referencias LRU en chat, liberacion de workers de diff y canvas de terminal ocultos con tope DPR 1.5, cierre de WebViews secundarios por workspace inactivo y limpieza de listeners/timers en segundo plano.',
      },
    ],
  },
  {
    version: '0.1.92',
    tag: 'v0.1.92',
    date: 'Nov 26, 2026',
    title: 'Correcciones en Automated Routines y navegación de modos',
    items: [
      {
        kind: 'fixed',
        description: 'Botón Back, Escape y cambio de modo desde Automated Routines a Agent/Code/Thread, con estado activo en el sidebar.',
      },
      {
        kind: 'fixed',
        description: 'Migración automática del ID legacy de la rutina inicial a UUID válido para pausar/reanudar sin errores ni mensajes [object Object].',
      },
      {
        kind: 'fixed',
        description: 'Barra de filtros y Actionable only alineados sin solapamientos, acciones del footer visibles, eliminación de \'+ +\' en New routine y SelectMenu en editor de rutinas.',
      },
    ],
  },
  {
    version: '0.1.91',
    tag: 'v0.1.91',
    date: 'Nov 26, 2026',
    title: 'Modo Agent simplificado, aislamiento estricto con Thread y translucidez uniforme',
    items: [
      {
        kind: 'changed',
        description: 'Modo Agent en 2 filas limpias: módulos ocultos detrás del botón Edit (Back to chat para volver), eliminación del toggle Chat | Terminal en agentes conversacionales y acciones Open in Thread + Auto integradas en el riel de pestañas.',
      },
      {
        kind: 'changed',
        description: 'Teammate inbox auto-oculto cuando no hay mensajes y translucidez vidrio uniforme (backdrop-filter: none) igualada a los modos Code y Thread.',
      },
      {
        kind: 'fixed',
        description: 'Aislamiento estricto entre Agent y Thread sin saltos inesperados de modo al enviar prompts ni mezcla de hilos ajenos en SQLite o pestañas.',
      },
      {
        kind: 'fixed',
        description: 'Corrección de layout en Open in Thread y Routines del sidebar más limpieza de encabezados Markdown (## Job, etc.) en subtítulos de agentes.',
      },
    ],
  },
  {
    version: '0.1.90',
    tag: 'v0.1.90',
    date: 'Nov 26, 2026',
    title: 'Plataforma Agents v3 funcional y especialistas Ship Guard y Discovery Architect',
    items: [
      {
        kind: 'added',
        description: 'Skills vinculables desde .agents/skills/ y raíces globales con gating de requisitos (requires), flags manual-only/context: fork y captura directa desde chats.',
      },
      {
        kind: 'added',
        description: 'Nuevo comando kite_thread launch para abrir Threads de primer nivel (con worktree y orquestador) desde un agente, menciones @agente en Thread mode y tabs visibles en Agents.',
      },
      {
        kind: 'added',
        description: 'Broker interactivo de aprobaciones con botón Always allow, hooks deterministas PreToolUse con bloqueo exit 2 (políticas y verificación clean-room) y Readiness Score de 8 pilares.',
      },
      {
        kind: 'added',
        description: 'Skill manual pre-push-cleanroom-gate y plantillas especializadas Ship Guard y Discovery Architect sobre Antigravity con instalación idempotente.',
      },
      {
        kind: 'fixed',
        description: 'Playbooks reales sin stub de Antigravity (espera de cierre, waves paralelas y worktrees), triggers de eventos y quiet ticks HEARTBEAT_OK en Routines, y ejecución .cmd en Windows para AutoPilot.',
      },
    ],
  },
  {
    version: '0.1.89',
    tag: 'v0.1.89',
    date: 'Nov 25, 2026',
    title: 'Asistente Argos: persistencia confiable del proveedor y limpieza automática de caché',
    items: [
      {
        kind: 'fixed',
        description: 'Limpieza automática no destructiva de cachés heredadas de hilos en localStorage (>200 KB al iniciar y recuperación progresiva en 3 fases ante QuotaExceededError) sin afectar configuraciones, temas, favoritos ni credenciales.',
      },
      {
        kind: 'fixed',
        description: 'Persistencia desacoplada entre localStorage, la bóveda SQLite (operator_settings_json con updatedAtMs monotónico y guardia contra condiciones de carrera) y eventos en vivo, evitando que cambiar el proveedor a Antigravity (gemini-4-hydrogen-low) vuelva a OpenCode.',
      },
      {
        kind: 'changed',
        description: 'Indicador completo de proveedor y modelo activo en la tarjeta superior de Ajustes del asistente (Antigravity · <modelo>, Grok · <modelo> y Local · Heurístico).',
      },
    ],
  },
  {
    version: '0.1.88',
    tag: 'v0.1.88',
    date: 'Nov 25, 2026',
    title: 'Modo de voz: errores claros de proveedor, dictado en vivo estable y teleprompter sin parpadeos',
    items: [
      {
        kind: 'fixed',
        description: 'Avisos claros cuando el proveedor del asistente rechaza una solicitud por permisos o suscripción (HTTP 401/403), preservando el detalle sin descartarlo por incluir URLs y alineando la migración del vault hacia gemini-4-hydrogen-low.',
      },
      {
        kind: 'fixed',
        description: 'Transcripción en vivo más fluida y sin reescrituras hacia atrás mediante normalización por palabra, estabilizador monótono de prefijo (LiveTranscriptStabilizer), prioridad estricta de streaming STT frente a WebSpeech/rolling WAV y scroll automático inferior en el compositor.',
      },
      {
        kind: 'fixed',
        description: 'Estabilización con histéresis en el panel superior del teleprompter para eliminar los cambios rápidos al iniciar la sesión de voz y mantener el indicador estable en Argos.',
      },
    ],
  },
  {
    version: '0.1.87',
    tag: 'v0.1.87',
    date: 'Nov 25, 2026',
    title: 'Modo de voz: teleprompter exclusivo de Argos, modelos Antigravity y errores claros',
    items: [
      {
        kind: 'changed',
        description: 'Teleprompter superior reservado exclusivamente para Argos (onda reactiva, estados de escucha/transcripción/pensamiento y karaoke), manteniendo la transcripción en vivo del usuario solo en el cuadro de entrada inferior sin duplicación.',
      },
      {
        kind: 'added',
        description: 'Catálogo dinámico y seleccionable de modelos de suscripción de Antigravity CLI en Ajustes → Argos → Proveedor (por defecto gemini-4-hydrogen-low con precalentamiento automático al iniciar Voice Mode, delegando tareas pesadas a modelos Thinker).',
      },
      {
        kind: 'fixed',
        description: 'Exposición clara de errores reales del proveedor/CLI en lugar del fallback genérico y preservación de la precedencia de PATH en Windows (terminal/launcher.rs).',
      },
    ],
  },
  {
    version: '0.1.86',
    tag: 'v0.1.86',
    date: 'Nov 25, 2026',
    title: 'Modo de voz: escenario atmosférico, teleprompter editorial y transcripción en vivo',
    items: [
      {
        kind: 'added',
        description: 'Rediseño visual del Modo de Voz con escenario atmosférico en todo el panel, orbe cinético con retícula orbital, cinta acústica reactiva (VoiceWaveRibbon), teleprompter traslúcido editorial con karaoke y cápsula de entrada con haz de borde animado.',
      },
      {
        kind: 'fixed',
        description: 'Corregida la transcripción en vivo del usuario en modos Cascaded y Realtime: resolución de IDs de micrófono WebView2 a nombres WASAPI, VAD nativo más sensible (0.008 RMS) y previews cloud continuos mediante captura WAV no destructiva (voice_audio_snapshot_wav).',
      },
      {
        kind: 'fixed',
        description: 'Acumulación incremental de deltas de transcripción en Realtime (xAI, OpenAI y Gemini Live), aislamiento de eventos input_audio_transcription fuera de la respuesta del agente y visibilidad continua del texto del usuario (live-user-echo) y estado "Transcribiendo tu voz" en el teleprompter.',
      },
    ],
  },
  {
    version: '0.1.85',
    tag: 'v0.1.85',
    date: 'Nov 25, 2026',
    title: 'Personalización: selector de color integrado, figuras reactivas y fondos 2K',
    items: [
      {
        kind: 'fixed',
        description: 'Reemplazado el selector de color nativo en Personalización por un popover integrado (ColorPickerPopover) con paleta, código hexadecimal y sincronización en vivo del indicador de actividad de agentes en cabeceras, turnos y enjambres.',
      },
      {
        kind: 'added',
        description: 'Rediseñadas las 6 figuras de portada y la marca de agua con animaciones de saludo al abrir chat, reacciones al interactuar, seguimiento sutil del puntero y estado atento al escribir, respetando movimiento reducido y ventana minimizada.',
      },
      {
        kind: 'added',
        description: 'Renovados los fondos de escenario y atmósfera en 2K: nuevos Crepúsculo Alpino invernal, Horizonte de Eventos, Claro de Luna sobre océano abierto, Tokio Sakura, Pradera Celeste, Nebulosa Astral y Bosque de Niebla, conservando Horizonte Solar y Aurora Boreal.',
      },
      {
        kind: 'changed',
        description: 'Migrados los selectores tipográficos de Personalización al componente unificado SelectMenu y actualizadas las descripciones y miniaturas de la galería de escenarios.',
      },
    ],
  },
  {
    version: '0.1.84',
    tag: 'v0.1.84',
    date: 'Nov 25, 2026',
    title: 'Motor de contexto kite-ctx v0.2, búsqueda FTS5/BM25 y monitor renovado',
    items: [
      {
        kind: 'added',
        description: 'Contabilidad neta real en kite-ctx v0.2.0 (ahorro bruto menos recuperaciones CCR, excluyendo hits falsos de caché) y búsqueda indexada FTS5/BM25 por fragmentos con límite de 16K caracteres.',
      },
      {
        kind: 'added',
        description: 'Caché de comandos inmutables en git (tool_cache aislado por directorio y worktree), congelación KV por lotes en el historial de hilos (assemble_thread_context) y auditor estático Turn-0 (kite ctx audit --fix).',
      },
      {
        kind: 'added',
        description: 'Monitor de Contexto renovado en el popover de recursos con desglose neto/bruto, grilla de salud del motor (Caché real, KV Prefix Hits, CCR FTS5 y Tool Cache), tarjeta de Auditoría Turn-0 e IPC refresh_context_monitor.',
      },
      {
        kind: 'changed',
        description: 'Hooks fail-open de Windows optimizados con fast-path directo al binario en AppData (Kite Code/bin/kite.exe), apertura SQLite acelerada con PRAGMA user_version = 2 y caché de escaneos del host de 30s.',
      },
      {
        kind: 'fixed',
        description: 'Corregida fuga de stderr/Error en vitest con código de salida 0, truncamiento con preservación de errores finales en build/playwright/docker, seguridad UTF-8 en reescritura 2>&1 y exclusión de comandos gh/docker interactivos o streaming.',
      },
    ],
  },
  {
    version: '0.1.83',
    tag: 'v0.1.83',
    date: 'Nov 25, 2026',
    title: 'Modo de voz inmersivo, teleprompter sincronizado y arquitectura Talker multi-proveedor',
    items: [
      {
        kind: 'added',
        description: 'Anillo concéntrico y resplandor ambiental WebGL reactivo al volumen de voz y paleta activa en el compositor.',
      },
      {
        kind: 'added',
        description: 'Teleprompter acoplado con efecto vidrio esmerilado, animación de entrada/salida, karaoke sincronizado por audio a 60 fps y selector de velocidad 0.75x a 2.0x.',
      },
      {
        kind: 'added',
        description: 'Adaptadores Speech-to-Speech multi-proveedor en Rust (xAI Realtime, Google Gemini Live y OpenAI Realtime) con delegación asíncrona al Thinker y fallback automático a modo cascada.',
      },
      {
        kind: 'added',
        description: 'Auto-pausa configurable por inactividad para proteger cuota de audio, vaciado de silencio en mute y telemetría de segundos de stream.',
      },
      {
        kind: 'added',
        description: 'Tarjeta post-llamada con resumen asíncrono en español, visor completo de transcripción en RightDock y selector de 9 voces con paletas de color.',
      },
      {
        kind: 'fixed',
        description: 'Eliminados avisos falsos de silencio en modo voz continuo y corregido el montaje diferido de RightDock al abrir transcripciones.',
      },
    ],
  },
  {
    version: '0.1.82',
    tag: 'v0.1.82',
    date: 'Nov 25, 2026',
    title: 'Correccion de escucha nativa WASAPI, VAD adaptativo y barge-in en Argos',
    items: [
      {
        kind: 'fixed',
        description: 'Corregida la deteccion de voz (VAD), endpointing automatico por silencio y transcripcion en el motor de captura nativa Rust WASAPI (cpal).',
      },
      {
        kind: 'fixed',
        description: 'Restaurado el barge-in acustico continuo con captura WASAPI persistente entre turnos, control de mute nativo y audio ducking.',
      },
      {
        kind: 'added',
        description: 'Conectado el streaming STT nativo en Rust (voice:stt-partial y voice:stt-final) con pre-roll de 400 ms y fallback automatico a WAV.',
      },
    ],
  },
  {
    version: '0.1.81',
    tag: 'v0.1.81',
    date: 'Nov 25, 2026',
    title: 'Mejoras de contraste, bordes, uniformidad visual y barra superior translucida',
    items: [
      {
        kind: 'changed',
        description: 'Jerarquia de bordes y contraste renovada (--glass-border, --glass-card-border, --glass-inner-border, --glass-field-bg) con calibracion dedicada en modales y modo claro/oscuro.',
      },
      {
        kind: 'changed',
        description: 'Selector superior Agent | Code | Thread adaptado al patron translucido consciente de tema y modo vidrio preservando su geometria y animacion.',
      },
      {
        kind: 'changed',
        description: 'Diseno unificado entre Configuraciones, Plugins, Rutinas (con modo embebido) y vistas secundarias eliminando dobles marcos, alturas/radios arbitrarios y colores fijos de modo oscuro.',
      },
      {
        kind: 'fixed',
        description: 'Preservada la elevacion de superficies (--pane, --composer, --menu-plate) y --accent-fill solido en packs de temas, corregidos textos de error (--danger-ink) y el token --warning-text en Changelog.',
      },
    ],
  },
  {
    version: '0.1.80',
    tag: 'v0.1.80',
    date: 'Nov 25, 2026',
    title: 'Voice Mode v2 nativo y Realtime, Argos Assistant v2 y Agentes Autonomos v2',
    items: [
      {
        kind: 'added',
        description: 'Motor de voz v2 de baja latencia: split inmutable de cache KV (messages[0]), poda dinamica de herramientas por intencion, routing hibrido L0/L1/L2, pre-captura especulativa y HUD de latencia TTFA/cache en Ajustes.',
      },
      {
        kind: 'added',
        description: 'Streaming TTS persistente por WebSocket (stream-input) con fallback automatico y barge-in atomico menor a 50 ms, captura nativa Rust WASAPI (cpal) con STT offline local (Whisper/Parakeet) y modo opcional full-duplex Realtime 24 kHz.',
      },
      {
        kind: 'added',
        description: 'Configuracion unificada de Audio, Voz y Dictado con recibos persistentes post-llamada (voice-calls/*.json) e historial desplegable en Ajustes de Argos.',
      },
      {
        kind: 'added',
        description: 'Argos Assistant v2 con alcance total sobre el workspace: manage_tasks, control_subagent, coordinate_swarm, manage_routines, manage_memory, read_diff, run_check y navigate_view, planes consultivos multipaso y atajo global del sistema operativo.',
      },
      {
        kind: 'added',
        description: 'Plataforma de Agentes Autonomos v2: AutoPilot con LLM multi-proveedor para hilos y terminales con Verification Gates, herramientas kite_tasks/kite_ctx/kite_diff con politicas por agente, Knowledge Packs bajo demanda, rutinas por eventos con historial SQLite, Playbooks multi-agente, auditoria de herramientas y bundles portables.',
      },
      {
        kind: 'fixed',
        description: 'Eliminada la doble narracion TTS al transmitir por cola de streaming, corregido el truncado de observaciones ReAct con sobres estructurados kite-ctx y ampliada la cobertura E2E de Voice Mode.',
      },
    ],
  },
  {
    version: '0.1.79',
    tag: 'v0.1.79',
    date: 'Nov 22, 2026',
    title: 'Argos: asistente de voz consultivo unificado, streaming STT, kite-ctx y Companion Bar',
    items: [
      {
        kind: 'added',
        description: 'Unificacion del asistente de voz bajo Argos (Opcion A): sesion continua compartida entre el Stage y Footer de Thread y Agent, la capsula flotante ArgosStrip en Code y la nueva barra global ArgosCompanionBar (Alt+Space).',
      },
      {
        kind: 'added',
        description: 'Cerebro consultivo multi-turno con herramientas rapidas de inspeccion (peek_changes, peek_runs, peek_agents, peek_files, recall_conversations), tarjeta interactiva ConsultativeDraftCard (Confirmar, Refinar, Cancelar) y ejecucion DAG paralela.',
      },
      {
        kind: 'added',
        description: 'Compresion de contexto de voz con kite-ctx (< 250 tokens), alineacion de cache KV sin marcas de tiempo relativas y handoffs comprimidos <<ccr:HASH>> para subagentes.',
      },
      {
        kind: 'added',
        description: 'Streaming STT por WebSocket con parciales palabra por palabra, deteccion de clausulas abiertas en espanol (1950 ms), ventana manos libres anti-eco (180 ms) y rampa de barge-in de 20 ms con truncado exacto a lo escuchado.',
      },
      {
        kind: 'fixed',
        description: 'Orden cronologico real de tarjetas de subagentes e items de voz en el timeline del hilo (createdAtUnixMs y completedAt), deduplicacion de recibos spawn_subagent y diagnostico WASAPI de privacidad de microfono en Windows.',
      },
    ],
  },
  {
    version: '0.1.78',
    tag: 'v0.1.78',
    date: 'Nov 21, 2026',
    title: 'SETH orquestador conversacional con retorno de subagentes y captura VAD sin silencio',
    items: [
      {
        kind: 'added',
        description: 'Orquestador conversacional SETH con hilo de voz anclado y subagentes exploradores en solo lectura (explore vs odd/execute), reservando launch_thread para pedidos explicitos de hilo aparte.',
      },
      {
        kind: 'added',
        description: 'Lazo cerrado de retorno de subagentes (subagentReturnWatcher): al terminar un subagente hijo lee su salida real via dispatch_read, guarda hallazgos y los narra por voz respetando VoiceTurnArbitrator y barge-in.',
      },
      {
        kind: 'added',
        description: 'Memoria viva rodante de sesion larga (WorkingContext) por hilo de voz con tema actual, decisiones acordadas, hallazgos de subagentes y compactacion automatica de turnos antiguos mas alla de la ventana de 8 turnos.',
      },
      {
        kind: 'added',
        description: 'Lectura real de resultados de subagentes e hilos en narrate_summary (incluyendo consultas como "como va el subagente" o "que encontro el explorador") y hallazgos visibles en el roster del proyecto.',
      },
      {
        kind: 'fixed',
        description: 'Compuerta de captura PCM por VAD en modo de voz continuo con pre-roll de 400 ms y recorte de silencio final a 250 ms para evitar acumular silencio en RAM y facturar tiempo vacio en STT.',
      },
    ],
  },
  {
    version: '0.1.77',
    tag: 'v0.1.77',
    date: 'Nov 21, 2026',
    title: 'Nuevos fondos cosmicos de escenario y mejora de Aurora Boreal',
    items: [
      {
        kind: 'added',
        description: 'Nuevos fondos de escenario cosmicos: Horizonte de Eventos (agujero negro con disco de acrecion luminoso) y Claro de Luna (luna sobre oceano nocturno estrellado).',
      },
      {
        kind: 'changed',
        description: 'Renovado el fondo Aurora Boreal con cintas organicas luminosas sobre fiordo nordico reflejado en el agua.',
      },
      {
        kind: 'fixed',
        description: 'Permitida la invocacion directa del generador de imagenes integrado en Thread Mode dentro del hook de subagentes.',
      },
    ],
  },
  {
    version: '0.1.76',
    tag: 'v0.1.76',
    date: 'Nov 20, 2026',
    title: 'Modo de voz SETH: barge-in real, streaming de baja latencia e inteligencia contextual',
    items: [
      {
        kind: 'added',
        description: 'Barge-in acustico real durante la narracion TTS con captura AudioWorklet persistente, buffer pre-roll de 400 ms, VAD adaptativo por piso de ruido y arbitraje de turnos sin solapamientos ni reinicios cada 8 segundos.',
      },
      {
        kind: 'added',
        description: 'Streaming HTTP nativo en Rust con cliente pooled keep-alive (proxy_operator_http_stream), streaming LLM a TTS por oraciones en turnos conversacionales y telemetria completa de latencia de voz (vad, stt, llm.first_token, tts.first_audio).',
      },
      {
        kind: 'added',
        description: 'Conciencia estricta del workspace activo (terminales, hilos, subagentes y agentes autonomos sin fugas entre proyectos), memoria episodica persistente por workspace y recuperacion temporal para consultas entre sesiones.',
      },
      {
        kind: 'added',
        description: 'Normalizador fonetico STT en espanol, polaridad mixta por clausula, matriz de superficies hilo/subagente/agente/terminal y desambiguacion activa con maximo una pregunta concreta antes de delegar.',
      },
      {
        kind: 'fixed',
        description: 'Prosodia hablada limpia sin UUIDs, rutas de disco, URLs ni muletillas de plantilla, identidad SETH conectada al planner y preservacion de metricas tokenCounts en trazas y runLedger.',
      },
    ],
  },
  {
    version: '0.1.75',
    tag: 'v0.1.75',
    date: 'Nov 20, 2026',
    title: 'Envio instantaneo en Voice Mode, soporte en Agentes y sesion fijada al hilo',
    items: [
      {
        kind: 'fixed',
        description: 'En Voice Mode, el mensaje hablado aparece al instante como burbuja del usuario y limpia el cuadro de texto mientras el asistente piensa, evitando que parezca congelado durante respuestas largas.',
      },
      {
        kind: 'fixed',
        description: 'Fijado el hilo destino y el modo thread antes de invocar al planner para que las respuestas nunca se descarten si cambia la vista o se finaliza la sesion en curso.',
      },
      {
        kind: 'fixed',
        description: 'Soporte completo de turnos de voz, estado en vivo y envio hibrido en AgentChatShell (modo Agentes), y tecla Escape acotada solo al orbe flotante visible para no cerrar Voice Mode en hilos.',
      },
    ],
  },
  {
    version: '0.1.74',
    tag: 'v0.1.74',
    date: 'Nov 20, 2026',
    title: 'Estabilidad de Voice Mode, resumen hablado completo y delegacion ODD-first',
    items: [
      {
        kind: 'added',
        description: 'Orquestacion conversacional en Voice Mode con memoria por hilo y delegacion ODD-first a hilos, subagentes reales (dispatch_run) y agentes autonomos con recibos clicables en la conversacion.',
      },
      {
        kind: 'changed',
        description: 'Resumenes hablados concisos separados de los recibos tecnicos detallados, presupuesto del planner ampliado a 1400 tokens y recorte de resumenes en limites de oracion.',
      },
      {
        kind: 'fixed',
        description: 'Estabilidad de entrada y ciclo de vida en Voice Mode con corte automatico por silencio basado en energia RMS (VAD), manejo limpio de errores fatales de STT, respeto de microfono silenciado al rearmar, cierre limpio de sesion y eliminacion del orbe WebGL oculto duplicado.',
      },
      {
        kind: 'fixed',
        description: 'Eliminado el corte de narracion por tiempo en sintesis nativa, corregido el fallback automatico de ElevenLabs a voz nativa y resuelto el falso positivo del filtro de eco en respuestas conversacionales.',
      },
    ],
  },
  {
    version: '0.1.73',
    tag: 'v0.1.73',
    date: 'Nov 19, 2026',
    title: 'Refinamiento visual de burbujas, acciones flotantes y densidad glass en Thread',
    items: [
      {
        kind: 'changed',
        description: 'Estilo mate 3D sutil casi solido para burbujas de mensajes del usuario consistente en modo oscuro, claro y glass.',
      },
      {
        kind: 'changed',
        description: 'Mayor densidad glass en el compositor, selector de modelo, tiras de archivos modificados y contexto, y tarjetas de subagentes en chat y RightDock.',
      },
      {
        kind: 'fixed',
        description: 'Reubicacion y placa esmerilada legible para acciones de mensajes del usuario junto con menu popover vertical estructurado para Edit from here.',
      },
    ],
  },
  {
    version: '0.1.72',
    tag: 'v0.1.72',
    date: 'Nov 19, 2026',
    title: 'Indicadores configurables de actividad de agentes y color',
    items: [
      {
        kind: 'added',
        description: 'Indicadores de actividad de agentes seleccionables en Configuracion -> Apariencia con 8 estilos geometricos (Matriz neural, Barras activas, Pulso sereno, Cometa Kite, Grilla 3x3, Pulso en linea, Anillo fluido y Flujo activo) y vista previa compacta en vivo.',
      },
      {
        kind: 'added',
        description: 'Selector de color configurable para el indicador de actividad con sincronizacion automatica al acento del tema, paleta rapida y color hexadecimal personalizado.',
      },
      {
        kind: 'changed',
        description: 'Reemplazo de la orbita anterior por Matriz neural como indicador predeterminado y soporte de animacion reducida en todas las variantes.',
      },
    ],
  },
  {
    version: '0.1.71',
    tag: 'v0.1.71',
    date: 'Nov 19, 2026',
    title: 'Optimizacion de contexto Fase 1: filtros sin fugas y Auto-CCR',
    items: [
      {
        kind: 'added',
        description: 'Techo universal Auto-CCR (16,000 chars) en comandos de kite-ctx que conserva cabecera, errores intermedios, cola y recuperacion <<ccr:HASH>>.',
      },
      {
        kind: 'fixed',
        description: 'Resolucion compartida de subcomandos con flags globales (npx --prefix, npm --prefix, git -C/-c, cargo --manifest-path) y omision de hooks en git -C commit.',
      },
      {
        kind: 'changed',
        description: 'Filtros mejorados para git grep/rg (reparto por archivo + CCR), git diff/show (plegado de lockfiles y stat-first), git status por carpetas y cargo check/build con warnings deduplicados.',
      },
      {
        kind: 'fixed',
        description: 'Descubrimiento de sesiones Antigravity en profundidad 4 con deteccion de reescrituras por hook, y atribucion de agentes en hilos por rol sin exponer titulos de usuario.',
      },
    ],
  },
  {
    version: '0.1.70',
    tag: 'v0.1.70',
    date: 'Nov 19, 2026',
    title: 'Estabilidad de subagentes, streaming fluido y eliminacion de consolas externas',
    items: [
      {
        kind: 'fixed',
        description: 'Eliminacion de ventanas externas de consola en Windows al generar borradores de agentes mediante hidden_exec::run.',
      },
      {
        kind: 'fixed',
        description: 'Limpieza deterministica de arboles de procesos descendientes con Job Objects en hidden_exec::run para evitar procesos huerfanos y bloqueos de pipes.',
      },
      {
        kind: 'fixed',
        description: 'Aislamiento de pruebas unitarias del backend Rust para evitar ejecuciones reales de CLIs externas durante cargo test.',
      },
      {
        kind: 'changed',
        description: 'Streaming de chat mas fluido con coalescencia de deltas a 24 ms, texto suavizado y mejoras en el renderizado del hilo y tarjetas de subagentes.',
      },
      {
        kind: 'fixed',
        description: 'Recuperacion y reconciliacion mas robusta de turnos y subagentes interrumpidos, paginacion completa de eventos y limpieza de estado tras errores.',
      },
    ],
  },
  {
    version: '0.1.69',
    tag: 'v0.1.69',
    date: 'Nov 19, 2026',
    title: 'Optimizacion profunda de memoria RAM, GPU y recursos en reposo',
    items: [
      {
        kind: 'changed',
        description: 'Optimizacion integral de RAM y persistencia SQLite en Rust: eliminacion de duplicacion permanente del estado en memoria, guardado incremental solo de hilos modificados, checkpoint de WAL acotado y lecturas directas en el daemon sin cargar historiales de chat.',
      },
      {
        kind: 'changed',
        description: 'Code-splitting y carga diferida de vistas de diffs, Mermaid, modales frios, monitor de recursos y Zed Strip, con pool unico compartido de workers de diffs, eliminacion de importaciones muertas de xterm y reduccion de iconos estaticos.',
      },
      {
        kind: 'changed',
        description: 'Reduccion de capas GPU y compositor eliminando doble blur en fondos, sustituyendo backdrop-filter permanente en paneles por superficies tintadas, suspendiendo capas de modos inactivos y reemplazando miniaturas pesadas en Personalizaciones.',
      },
      {
        kind: 'changed',
        description: 'Ajuste del pool persistente de sesiones con limite mas acotado, limpieza deterministica de arboles de procesos mediante Job Objects en Windows y limites acotados para historial de eventos y comandos.',
      },
      {
        kind: 'changed',
        description: 'Externalizacion de vistas previas base64 de adjuntos con lectura bajo demanda y cache LRU, limpieza de adjuntos al enviar, resumenes livianos sin items en localStorage y limites LRU en cachés de hilos, archivos y git diffs.',
      },
      {
        kind: 'changed',
        description: 'Optimizacion de memoria en terminal con cache LRU acotada sin clonado por frame de filas sin cambios, scrollback por defecto ajustado y runtime Tokio acotado en el daemon.',
      },
      {
        kind: 'fixed',
        description: 'Eliminacion de ciclos de polling y despertares en reposo en notificaciones, buzon de agentes, ejecuciones activas compartidas, panel derecho oculto, bucle TCP bloqueante de dispatch y planificadores reutilizables de terminal.',
      },
      {
        kind: 'added',
        description: 'Figuras interactivas de 8 modos en WebGL2 para Modo Voz y Asistente Zed con miniaturas PNG pre-renderizadas de bajo consumo.',
      },
    ],
  },
  {
    version: '0.1.68',
    tag: 'v0.1.68',
    date: 'Nov 18, 2026',
    title: 'Plataforma autonoma de agentes, auto-scroll estable y mejoras visuales en Thread',
    items: [
      {
        kind: 'added',
        description: 'Plataforma autonoma de agentes multi-proveedor con enlace real de workspace y Places, memoria dinamica, user.txt compartido, indice incremental de hilos, creacion y edicion con borrador por IA, habilidades con telemetria y tarjetas de reflexion post-turno.',
      },
      {
        kind: 'added',
        description: 'Herramientas CLI y MCP de agente (kite_thread, kite_memory, kite_routine, kite_teammate) con control de permisos y plugins, resolucion de perfiles entre los 7 proveedores, activacion en frio por mensaje, rutinas en segundo plano, AutoPilot multi-turno e inbox con enlaces directos.',
      },
      {
        kind: 'changed',
        description: 'Tarjeta ChangedFilesCard acoplada al borde superior del compositor con despliegue hacia arriba e icono de microfono alineado opticamente en la barra de entrada.',
      },
      {
        kind: 'fixed',
        description: 'Auto-scroll continuo en vivo y seleccion estable de texto sin saltos ni reinicios al arrastrar en Thread, Agent Chat, inspector de subagentes y Swarm Board.',
      },
      {
        kind: 'fixed',
        description: 'Superficies opacas en selector de subagentes, vista previa del riel lateral y monitor de recursos sin filtracion de fondo, junto con silencio de avisos y sonidos al terminar subagentes y workers.',
      },
    ],
  },
  {
    version: '0.1.67',
    tag: 'v0.1.67',
    date: 'Nov 18, 2026',
    title: 'Inspector compacto de subagentes, organizacion lateral y estabilidad MCP',
    items: [
      {
        kind: 'changed',
        description: 'Reestructuracion compacta del inspector de subagentes en RightDock (header fijo en 2 filas, selector desplegable SubagentRunSwitcher con buscador, Task Brief a ancho completo, Jump to latest sin solapamiento y agrupacion de fallos vacios).',
      },
      {
        kind: 'changed',
        description: 'Organizacion de subagentes en la barra lateral izquierda con resumen nativo de ejecuciones activas, indicador orbital limpio, toggle persistente, sincronizacion de resaltado y limite de 3 filas con +N more.',
      },
      {
        kind: 'changed',
        description: 'Modelo predeterminado de subagentes configurado a gemini-4-hydrogen en Antigravity con configuracion editable desde Ajustes, enlace de workspace y Places en AgentsView, y preservacion de instrucciones de repositorio en modo Agents.',
      },
      {
        kind: 'fixed',
        description: 'Separacion de llamadas spawn frente a wait/read/send para eliminar tarjetas repetidas o fantasma con auto-reparacion de hilos persistidos, esquema PreToolUse compatible por agente, timeouts acotados en kite dispatch mcp (120s/150s) y reduccion de polling en dispatch_audit.',
      },
    ],
  },
  {
    version: '0.1.66',
    tag: 'v0.1.66',
    date: 'Nov 18, 2026',
    title: 'Plugin unificado kite-dispatch, MCP de subagentes y mejoras en Thread',
    items: [
      {
        kind: 'added',
        description: 'Servidor MCP nativo (kite dispatch mcp) con herramientas kite_subagent_run, kite_subagent_send, kite_subagent_wait, kite_subagent_read y kite_swarm, interceptor PreToolUse/BeforeTool (kite dispatch hook-subagent) y regla concisa rules/AGENTS.md sin skills sueltas.',
      },
      {
        kind: 'added',
        description: 'Delegacion paralela de multiples subagentes (--task repetible, --count y batch members en Swarm) y envio de tareas de seguimiento sobre subagentes existentes (kite dispatch send thread:<id> --wait) con tarjetas nativas en Thread y RightDock.',
      },
      {
        kind: 'changed',
        description: 'Ruteo unificado de subagentes y workers hacia el tier de modelos livianos (defaultDelegation -> stack -> modelo rapido) con limite seguro de effort y migracion de roles de ejemplo a command: auto.',
      },
      {
        kind: 'fixed',
        description: 'Supresion de avisos internos duplicados (wait --children all|any, internalDispatch), recuperacion de subagentes e hilos interrumpidos, y correccion de tablas Markdown en Thread (ancho en paneles amplios, columnas laterales y saltos <br>).',
      },
    ],
  },
  {
    version: '0.1.65',
    tag: 'v0.1.65',
    date: 'Nov 18, 2026',
    title: 'Hooks obligatorios de contexto, compresión in-process y proxy MCP',
    items: [
      {
        kind: 'changed',
        description: 'Hooks y plugins obligatorios (`PreToolUse`, `BeforeTool` y plugins nativos) en `kite ctx init` para Antigravity, Claude Code, Codex, Gemini CLI, Cursor, OpenCode y Copilot, con soporte para cadenas de comandos compuestas (`&&` y `;`) en `kite ctx hook-rewrite`.',
      },
      {
        kind: 'changed',
        description: 'Compresión automática in-process en el runtime de Kite para historiales de conversación largos (`runtime:thread_history`) y handoffs de subagentes (`runtime:subagent_handoff`), preservando anclas de inicio/cierre y referencias reversibles `<<ccr:HASH>>`.',
      },
      {
        kind: 'added',
        description: 'proxy stdio ligero `kite ctx mcp-proxy` para comprimir respuestas extensas de servidores MCP sin demonios HTTP adicionales, junto con el auditor `kite ctx discover` y filtros declarativos personalizados (`.kite/ctx-filters.json`).',
      },
    ],
  },
  {
    version: '0.1.64',
    tag: 'v0.1.64',
    date: 'Nov 18, 2026',
    title: 'Motor de contexto kite-ctx, integracion multi-agente y ahorro por funcionalidad',
    items: [
      {
        kind: 'added',
        description: 'Motor modular de optimizacion de contexto en Rust puro sin dependencias ML (kite-ctx) con compresion sin perdida, compresor tabular JSON, deduplicacion de lecturas por sesion, recuperacion reversible CCR, handoffs compartidos y alineacion KV-cache.',
      },
      {
        kind: 'added',
        description: 'Comandos CLI kite ctx (read, exec, compress, retrieve, share, stats, init, hook-rewrite, kv-check) e instalacion automatica de hooks y skills en todos los agentes locales con atribucion de sesion, agente, proveedor, modelo y proyecto.',
      },
      {
        kind: 'added',
        description: 'Nueva pestana Contexto en el Monitor de Recursos con ahorro acumulado y por sesion, cuota preservada, desglose por agente, modelo, canal y por funcionalidad, mas acceso directo desde Resumen.',
      },
    ],
  },
  {
    version: '0.1.63',
    tag: 'v0.1.63',
    date: 'Nov 17, 2026',
    title: 'Recuperacion de turnos congelados en Antigravity, curado de errores post-respuesta y tarjetas unicas de subagente',
    items: [
      {
        kind: 'fixed',
        description: 'Recuperacion automatica de turnos de Antigravity desde su transcripcion en disco cuando se corta stdout tras errores transitorios, liquidando herramientas previas interrumpidas y podando en vivo el aviso de inactividad.',
      },
      {
        kind: 'changed',
        description: 'Conservacion del identificador de conversacion durante el turno activo frente a cambios de cuenta y guardia contra cierre prematuro mientras haya subagentes o comandos en segundo plano en ejecucion.',
      },
      {
        kind: 'fixed',
        description: 'Adopcion unica de subagentes para evitar tarjetas duplicadas por delegacion, lectura legible de reportes estructurados JSON y envoltura de chips en el inspector lateral.',
      },
      {
        kind: 'fixed',
        description: 'Curado idempotente de desconexiones posteriores a respuestas ya entregadas, limpieza de fallos previos al iniciar o completar turnos y recicle limpio de sesiones persistentes tras errores de red.',
      },
    ],
  },
  {
    version: '0.1.62',
    tag: 'v0.1.62',
    date: 'Nov 17, 2026',
    title: 'Entrega completa de imagenes adjuntas a agentes, cola FIFO persistente mientras trabaja el agente y asociacion de carpetas en Thread',
    items: [
      {
        kind: 'fixed',
        description: 'Entrega real de imagenes pegadas y archivos adjuntos a todos los agentes conectados mediante resolucion de ruta en disco, inferencia MIME, banderas de archivo y soporte de turnos con solo imagenes.',
      },
      {
        kind: 'added',
        description: 'Miniaturas de previsualizacion para imagenes adjuntas en el compositor, el historial de mensajes y la cola de ejecucion, ademas de traspaso automatico de adjuntos desde borradores en Agent Chat.',
      },
      {
        kind: 'fixed',
        description: 'Cola persistente de mensajes enviados mientras el agente trabaja (QueuedRunsControl) sincronizada entre cambios de conversacion en Thread y Agent Chat, con despacho automatico FIFO al terminar el turno.',
      },
      {
        kind: 'changed',
        description: 'Tarjetas de mensajes en cola ancladas sobre el compositor con edicion en el lugar conservando el borrador actual, envio inmediato (Send now / Steer) y control desplegable de elementos.',
      },
      {
        kind: 'fixed',
        description: 'Asociacion explicita de conversaciones a carpetas de proyecto, generacion automatica y regeneracion de titulos de conversacion, y agrupacion unificada en tiempo real de ejecucion de herramientas.',
      },
    ],
  },
  {
    version: '0.1.61',
    tag: 'v0.1.61',
    date: 'Nov 17, 2026',
    title: 'Translucidez global en 4 niveles, terminales cristalinas, transicion Code-Thread fluida y Settings en espanol',
    items: [
      {
        kind: 'added',
        description: 'Sistema reutilizable de vidrio esmerilado en 4 niveles (--glass-*) con adopcion global en Sidebar, Files, Diffs (incluido Shadow DOM), Settings, Quotas, Notificaciones, Composers, Modales y Popovers.',
      },
      {
        kind: 'added',
        description: 'Terminales translucidas en GhostGrid 2D mediante contexto alfa y limpieza selectiva sobre paneles esmerilados en modos Code y Agent.',
      },
      {
        kind: 'changed',
        description: 'Interfaz de Agent armonizada visualmente con Thread y traduccion completa al espanol en Customizations, Settings y Plugins.',
      },
      {
        kind: 'changed',
        description: 'Limpieza de presets de wallpaper descartados y superposiciones SVG para mejorar el contraste sobre Aurora Mesh, Alpine Dusk y Solar Horizon.',
      },
      {
        kind: 'fixed',
        description: 'Transicion fluida entre Code y Thread conservando la posicion de scroll y dimensiones exactas sin doble parpadeo ni saltos al inicio de la conversacion.',
      },
      {
        kind: 'fixed',
        description: 'Fluidez de scroll en hilos largos eliminando animaciones continuas de fondo, desenfoques anidados en listas y mediciones sin throttle en ThreadTurnRail.',
      },
    ],
  },
  {
    version: '0.1.60',
    tag: 'v0.1.60',
    date: 'Nov 17, 2026',
    title: 'Wallpapers en alta resolucion, paneles con translucidez real y figuras tematicas en vistas activas',
    items: [
      {
        kind: 'added',
        description: 'Seis wallpapers tematicos en alta resolucion (1920x1080) integrados en StageBackdrop y en las previsualizaciones de Customizations (Aurora Mesh, Alpine Dusk, Solar Horizon, Cyber Prism, Architect Grid y Editorial Paper).',
      },
      {
        kind: 'changed',
        description: 'Translucidez real de vidrio esmerilado en todos los paneles principales, chat central, inspector de subagentes, tarjetas y composer para que el fondo se aprecie a traves de toda la interfaz y no solo entre bordes.',
      },
      {
        kind: 'changed',
        description: 'Activacion automatica de superficies translucidas al usar cualquier escena de fondo con opacidad predeterminada al 56% (ajustable de 15% a 95%) y atenuacion optimizada al 14%.',
      },
      {
        kind: 'added',
        description: 'Ilustraciones y figuras tematicas (ThemeHeroFigure) integradas en los estados iniciales de Thread, Agent y el dock de Subagentes.',
      },
    ],
  },
  {
    version: '0.1.59',
    tag: 'v0.1.59',
    date: 'Nov 16, 2026',
    title: 'Temas visuales multicapa, fondos de escenario, vidrio esmerilado y mejoras de interfaz',
    items: [
      {
        kind: 'added',
        description: 'Sistema de temas visuales multicapa con paquetes de tema, fondos de escenario, figuras decorativas, efecto de vidrio esmerilado y control de contraste.',
      },
      {
        kind: 'added',
        description: 'Paleta daltonizada para diffs, sincronizacion cromatica en el canvas de terminal y panel de personalizacion con importacion y exportacion de perfiles.',
      },
      {
        kind: 'changed',
        description: 'Mejoras en el visor de diffs de columna unica y nuevos iconos orbitales de estado para agentes y subagentes laterales.',
      },
      {
        kind: 'changed',
        description: 'Persistencia optimizada del modo de trabajo seleccionado al iniciar la aplicacion.',
      },
    ],
  },
  {
    version: '0.1.58',
    tag: 'v0.1.58',
    date: 'Nov 16, 2026',
    title: 'Estabilidad en Thread sin congelamientos, persistencia diferencial y sincronizacion de subagentes',
    items: [
      {
        kind: 'fixed',
        description: 'Eliminados bloqueos y congelamientos en Thread (Application Hang 1002) corrigiendo el deadlock AB-BA entre persist y threads, desacople de locks en checkpoints, settle, swarm y dispatch_wire',
      },
      {
        kind: 'changed',
        description: 'Activado SQLite WAL con synchronous NORMAL y busy_timeout de 5000ms, sincronizacion diferencial de threads por revision y timestamp, y persistencia asincrona coalesced en persist_async',
      },
      {
        kind: 'fixed',
        description: 'Pasados a async con spawn_blocking todos los comandos bloqueantes restantes en chat, git, handoff y actividad de agentes para evitar trabas en el hilo UI',
      },
      {
        kind: 'fixed',
        description: 'Aumentada la cola de eventos de transporte a 8192 preservando frames terminales, retencion de 120s tras cierre de turnos largos y reconciliacion resyncRequired sin cortar pollers activos',
      },
      {
        kind: 'fixed',
        description: 'Guards contra solapamiento de intervalos en live runs, dictado y agentes, proteccion contra regresiones de estado asentado en useChatSession y recarga en vivo del inspector de subagentes',
      },
      {
        kind: 'fixed',
        description: 'Separadas consultas de gestion de subagentes como llamadas dinamicas, soporte de payloads en arreglo y transcript URI nativos, herencia de modelo en inspector y ocultamiento de sobres internos de despacho',
      },
    ],
  },
  {
    version: '0.1.57',
    tag: 'v0.1.57',
    date: 'Nov 15, 2026',
    title: 'Cambio automático de cuenta al 0% de cuota y cierre seguro de procesos residuales',
    items: [
      {
        kind: 'added',
        description: 'Cambio automático de cuenta al alcanzar el 0% de cuota con política opt-in configurable por proveedor, circuit breaker y anti-rebote entre cuota y terminal',
      },
      {
        kind: 'added',
        description: 'Confirmación interactiva en notificaciones y toast con selector de modelo alternativo cuando la cuenta destino tiene un tier o catálogo distinto',
      },
      {
        kind: 'added',
        description: 'Continuación automática en Thread tras confirmar o ejecutar un cambio de cuenta y panel compartido en Cuentas, Cuotas y modal de cambio',
      },
      {
        kind: 'fixed',
        description: 'Detección y cierre selectivo de procesos residuales en segundo plano al cambiar de cuenta sin afectar la aplicación base',
      },
      {
        kind: 'fixed',
        description: 'Validación contra catálogo fresco al aprobar cambios pendientes y deduplicación por hilo de confirmaciones concurrentes',
      },
    ],
  },
  {
    version: '0.1.56',
    tag: 'v0.1.56',
    date: 'Nov 14, 2026',
    title: 'Configuraciones y Proveedores sin freezes, cache SWR y cambio fluido entre threads',
    items: [
      {
        kind: 'fixed',
        description: 'Eliminados freezes en Configuraciones, Proveedores, Cuotas, Cuentas, Subagentes y Notificaciones pasando comandos Rust bloqueantes a async (spawn_blocking) con lotes SQLite y locks acotados',
      },
      {
        kind: 'fixed',
        description: 'Eliminada inversión de bloqueo AB-BA en instantáneas de notificaciones bajo ejecución concurrente',
      },
      {
        kind: 'changed',
        description: 'Carga diferida (React.lazy) de las 15 pestañas en Configuraciones, diferimiento de IPCs de voz/audio hasta abrir la pestaña Voice y limpieza de capas backdrop-filter y SelectMenu',
      },
      {
        kind: 'changed',
        description: 'Caché SWR instantánea y sondeos paralelos con invalidación por escritura para cuotas, cuentas CLI, modelos por thread, plugins y actualizaciones de agentes',
      },
      {
        kind: 'fixed',
        description: 'Persistencia con debounce de 350 ms y flush en Zed/Operator y transición suave entre threads sin parpadeo del indicador de carga',
      },
    ],
  },
  {
    version: '0.1.55',
    tag: 'v0.1.55',
    date: 'Nov 13, 2026',
    title: 'Optimización de arranque, Thread rápido y persistencia de vista',
    items: [
      {
        kind: 'fixed',
        description: 'Optimizado el arranque inicial con carga diferida de rutas, overlays, Mermaid y workers de diffs',
      },
      {
        kind: 'changed',
        description: 'Aislamiento de runtime en Vite para excluir chunks pesados de la precarga inicial',
      },
      {
        kind: 'fixed',
        description: 'Eliminado el doble bootstrap al abrir la aplicación y reducido el splash mínimo a 250 ms',
      },
      {
        kind: 'fixed',
        description: 'Inicialización no bloqueante en Rust para dispatch wire, shims por metadatos y daemon sincronizado sin frenar la ventana',
      },
      {
        kind: 'fixed',
        description: 'Reparada la animación del spinner en Thread, hidratación instantánea desde caché y lecturas SQLite sin escrituras innecesarias',
      },
      {
        kind: 'added',
        description: 'Reapertura automática en la última vista activa (Agent, Code o Thread) al reiniciar',
      },
      {
        kind: 'added',
        description: 'Nuevo visor unificado de diffs con resaltado de sintaxis y mejoras de subagentes y swarm',
      },
    ],
  },
  {
    version: '0.1.54',
    tag: 'v0.1.54',
    date: 'Nov 12, 2026',
    title: 'Correcciones en Thread: sidebar, diff stats y turn rail',
    items: [
      {
        kind: 'fixed',
        description: 'Restaurado listado completo de chats en la sidebar lateral',
      },
      {
        kind: 'fixed',
        description: 'Corregido calculo de estadisticas (+N -M) y visualizacion de archivos modificados',
      },
      {
        kind: 'fixed',
        description: 'Posicionamiento elevado del riel de turnos y margenes contra colision con iconos',
      },
      {
        kind: 'fixed',
        description: 'Perfeccionada geometria circular del indicador de actividad Working',
      },
    ],
  },
  {
    version: '0.1.53',
    tag: 'v0.1.53',
    date: 'Nov 12, 2026',
    title: 'Modularización y optimización arquitectónica',
    items: [
      {
        kind: 'changed',
        description: 'modularización de 15 módulos monolíticos de backend en submódulos cohesivos',
      },
      {
        kind: 'changed',
        description: 'descomposición de páginas complejas en frontend React',
      },
      {
        kind: 'changed',
        description: 'encapsulamiento de estado y extracción de módulos spawn y codec en terminal',
      },
    ],
  },
  ...RELEASES_RECENT,
  ...RELEASES_EARLY,
];

/**
 * Normalizes release notes with current version tagging and incoming update preview.
 */
export function getReleases(
  currentVersion: string,
  updateInfo?: { available?: boolean; version?: string | null; notes?: string | null } | null
): ReleaseNote[] {
  const normCurrent = currentVersion.replace(/^v/, '').trim();
  const list: ReleaseNote[] = KITE_RELEASES.map((rel) => ({
    ...rel,
    isCurrent: rel.version === normCurrent,
    items: rel.items.map((it) => ({
      ...it,
      category: it.kind,
      text: it.description,
    })),
  }));

  // If there's an available update not yet in the static list, prepend it dynamically!
  if (updateInfo?.available && updateInfo.version) {
    const incomingVer = updateInfo.version.replace(/^v/, '').trim();
    const alreadyPresent = list.some((r) => r.version === incomingVer);
    if (!alreadyPresent) {
      const dynamicItems: ReleaseItem[] = updateInfo.notes
        ? updateInfo.notes
            .split('\n')
            .map((line) => line.trim().replace(/^[-*•]\s*/, ''))
            .filter(Boolean)
            .map((desc) => {
              const lower = desc.toLowerCase();
              const kind: ReleaseCategory = lower.startsWith('fix')
                ? 'fixed'
                : lower.startsWith('sec')
                ? 'security'
                : lower.startsWith('add') || lower.startsWith('feat')
                ? 'added'
                : 'changed';
              return { kind, category: kind, description: desc, text: desc };
            })
        : [
            {
              kind: 'added',
              category: 'added',
              description: `Actualización oficial Kite Code v${incomingVer} lista para instalar.`,
              text: `Actualización oficial Kite Code v${incomingVer} lista para instalar.`,
            },
          ];

      list.unshift({
        version: incomingVer,
        tag: `v${incomingVer}`,
        date: 'Próxima actualización',
        title: `Versión ${incomingVer} (Disponible)`,
        isCurrent: false,
        isIncoming: true,
        items: dynamicItems,
      });
    }
  }

  return list;
}
