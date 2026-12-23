import type {
  ReleaseCategory,
  RawReleaseItem,
  ReleaseItem,
  ReleaseNote,
  RawReleaseNote,
} from './changelog/types';
import { RELEASES_100_TO_124 } from './changelog/releases100To124';
import { RELEASES_076_TO_099 } from './changelog/releases076To099';
import { RELEASES_053_TO_075 } from './changelog/releases053To075';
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
    version: '0.1.157',
    tag: 'v0.1.157',
    date: 'Dec 23, 2026',
    title: 'kite-ctxd Live Auto-Boot & Post-Compaction Context Backfill',
    items: [
      {
        kind: 'added',
        description: 'Auto-boot resident kite-ctxd daemon at Desktop startup with workspace graph warm-up and route live MCP/CLI search, graph, and hermetic check operations through the shared daemon',
      },
      {
        kind: 'fixed',
        description: 'Populate post-compaction context occupancy immediately after native auto-compaction using 3-tier token backfill and atomic persistence before divider updates',
      },
      {
        kind: 'fixed',
        description: 'Harden chat composer textarea auto-resize across thread switches',
      },
    ],
  },
  {
    version: '0.1.156',
    tag: 'v0.1.156',
    date: 'Dec 23, 2026',
    title: 'KiteSpace Core Module, Semantic Peer Radar and Context Tab Polish',
    items: [
      {
        kind: 'added',
        description: 'Expose KiteSpace as a built-in Kite Core module in plugin runtime and Settings -> Plugins',
      },
      {
        kind: 'added',
        description: 'Surface kite-graph public signature deltas and semantic symbol conflicts in Desktop Swarm Peer Radar',
      },
      {
        kind: 'fixed',
        description: 'Scope epistemic peer inspection to the requesting caller session and canonical repository key to prevent cross-worker false unchanged stubs',
      },
      {
        kind: 'fixed',
        description: 'Fix ContextTab flex clipping and upgrade modular telemetry cards in Resource Monitor',
      },
    ],
  },
  {
    version: '0.1.155',
    tag: 'v0.1.155',
    date: 'Dec 23, 2026',
    title: 'kite-ctx v1.0 Engine, KiteSpace Bridge & Context Monitor Upgrade',
    items: [
      {
        kind: 'added',
        description: 'Ship kite-ctx v1.0 engine with split ctx.db/memory.db storage, native Rust kite-graph semantic code index, resident kite-ctxd daemon, epistemic Context Capsules, hermetic dependency-closure check cache, shadow verification, swarm singleflight, Turn-1 KV-prefix coalescing, Free-Ride cold-boundary compaction, and opt-in loopback wire proxy',
      },
      {
        kind: 'added',
        description: 'Integrate KiteSpace isolated workspace slots with kite-ctx v1.0 (B1-B5: slot-sound hermetic closures, Base+Overlay GraphPool, tool-scoped heavy check locking, post-breakpoint Ambient Peer Radar KV invariant, and Layer-2 semantic peer conflict detection)',
      },
      {
        kind: 'added',
        description: 'Upgrade Resource Monitor Context tab with kite-ctx v1.0.0 status pill and live Engine sub-tab covering daemon/storage split, semantic graph & epistemic ledger, hermetic/shadow/singleflight telemetry, and KV-plane/wire proxy readiness',
      },
      {
        kind: 'added',
        description: 'Add KiteSpace Desktop settings engine selector and SwarmBoardInspector live Peer Radar panel (K5)',
      },
    ],
  },
  {
    version: '0.1.154',
    tag: 'v0.1.154',
    date: 'Dec 22, 2026',
    title: 'Kite Code v0.1.154',
    items: [
      {
        kind: 'fixed',
        description: 'defer parent unread and completion notifications while async subagents or swarm workers remain active, suppress subagent and swarm child completion and tool approval notifications, and deduplicate backend routine, autopilot, attention, and dual-channel announce notifications',
      },
    ],
  },
  {
    version: '0.1.153',
    tag: 'v0.1.153',
    date: 'Dec 21, 2026',
    title: 'Fix chat composer overlap and transcript scroll containment',
    items: [
      {
        kind: 'fixed',
        description: 'restore flex column containment on ContextClearFade so chat transcripts stay bounded and scrollable above the docked composer without overlapping or drifting on scroll',
      },
    ],
  },
  {
    version: '0.1.152',
    tag: 'v0.1.152',
    date: 'Dec 21, 2026',
    title: 'Autonomous Agents v20 runtime, context occupancy and compaction v2, and mobile/wearable RPC parity',
    items: [
      {
        kind: 'added',
        description: 'Wire Autonomous Agents v20 live runtime hooks (Close Guard active one-shot waits, AgentWorkLink subagent tracking, PR Watch GitHub event evaluation, first-run setup-notes lifecycle, automatic usage-limit wait/resume, and Re-Add Guard owner-edit tracking)',
      },
      {
        kind: 'added',
        description: 'Extend kite_agent_items and kite_routine MCP/CLI tools with one-shot waits, deadlines, GitHub event triggers, PR Watch actions, work links, and monthly work journal queries',
      },
      {
        kind: 'added',
        description: 'Add Routines GitHub event triggers and one-shot wait toggle, Memory Monthly Work Journal section, Group Room cascade stop and reply modes, and 11 additive mobile/remote agent cockpit RPCs',
      },
      {
        kind: 'added',
        description: 'Add four-state active context occupancy separated from billing spend across providers, full /compact and /clear lifecycle with deterministic fallback, editorial compaction divider, and Chat Settings compaction controls',
      },
      {
        kind: 'added',
        description: 'Add compact watch.digest remote RPC/HTTP endpoint and optional agentId/threadId voice routing for wearable companions',
      },
      {
        kind: 'changed',
        description: 'Upgrade 5 GitHub-aware agent templates with TS catalog parity, add compiled runtime reliability contract, and bump agent reconciliation contract to v20',
      },
      {
        kind: 'changed',
        description: 'Surface provider-native background tasks and thread watches in the compact BackgroundTasksPill popover above the composer',
      },
      {
        kind: 'fixed',
        description: 'Resolve sub-tab bar overlap in Agent Memory view, repair template installation contract version stamping, and preserve ephemeral browser tabs on background-thread dock reveals',
      },
    ],
  },
  {
    version: '0.1.151',
    tag: 'v0.1.151',
    date: 'Dec 21, 2026',
    title: 'Subagent mission-based naming, terminal recovery, and instant draft switching',
    items: [
      {
        kind: 'added',
        description: 'Separate subagent mission titles (title/titles/--title) from execution role profiles across MCP, CLI, ACP, and Swarm with deterministic task-derived fallback',
      },
      {
        kind: 'changed',
        description: 'Display mission titles and functional role badges (Explorer, Implementer, Reviewer, UI QA, Monitor) across chat cards, RightDock inspector, Center Workbench tabs, and Swarm roster while preserving Pack avatars and @handles',
      },
      {
        kind: 'changed',
        description: 'Update kite-dispatch agent instructions and bump agent reconciliation contract to v19',
      },
      {
        kind: 'fixed',
        description: 'Recover blank initial terminal renders after layout or split moves with bounded resize reconciliation',
      },
      {
        kind: 'fixed',
        description: 'Smooth out multi-pane divider resizing across split workbench layouts',
      },
      {
        kind: 'fixed',
        description: 'Eliminate persistent loading spinners when switching between newly created draft thread tabs',
      },
    ],
  },
  {
    version: '0.1.150',
    tag: 'v0.1.150',
    date: 'Dec 20, 2026',
    title: 'Snap drag polish, instant new threads, and stable sidebar/tab layout',
    items: [
      {
        kind: 'fixed',
        description: 'Occlude native Browser WebView2 panes behind their freeze-frame backdrop during snap drags so the drop preview and floating tab render on top cleanly',
      },
      {
        kind: 'changed',
        description: 'Restyle snap-drag overlay and dragged tab previews to a refined neutral frosted-glass palette',
      },
      {
        kind: 'fixed',
        description: 'Hydrate ephemeral new threads synchronously in the primary view, self-heal missing split leaves, and vertically center transient thread loading spinners',
      },
      {
        kind: 'changed',
        description: 'Hydrate sidebar thread summaries from local cache on frame 0 and load fresh summaries concurrently with bootstrap',
      },
      {
        kind: 'fixed',
        description: 'Lock workbench tab action dimensions and sidebar row padding on hover to eliminate layout shift and move the tab focus ring onto the outer tab wrapper',
      },
      {
        kind: 'changed',
        description: 'Add subtle frosted tonal backing and hairline borders to inactive workbench tabs and sidebar thread rows so they stay distinct from the backdrop',
      },
      {
        kind: 'added',
        description: 'Allow dragging transferable terminal and diffs tabs out of RightDock secondary bottom splits to Center Workbench or back to the top dock tab bar',
      },
    ],
  },
  {
    version: '0.1.149',
    tag: 'v0.1.149',
    date: 'Dec 20, 2026',
    title: 'Cross-Surface Snap Drag, Terminal Handoff and Split Thread Isolation',
    items: [
      {
        kind: 'added',
        description: 'Cross-surface snap drag with Morphing Ghost Overlay, lifted floating tab ghost, balanced 4-direction splits, and bidirectional Terminal/Diffs transfers between Center Workbench and RightDock',
      },
      {
        kind: 'changed',
        description: 'Remove RightDock fullscreen mode while preserving vertical RightDock split and Code pane fullscreen',
      },
      {
        kind: 'changed',
        description: 'Match Center Workbench terminal glass translucency with RightDock and preserve independent per-thread split and dock proportions',
      },
      {
        kind: 'fixed',
        description: 'Prevent infinite thread-switching loop when closing a non-anchor or draft thread in a fused Workbench view',
      },
      {
        kind: 'fixed',
        description: 'Isolate embedded split New thread panes from the global saved thread grid so new split threads open immediately as clean blank drafts without duplicating existing conversations',
      },
      {
        kind: 'fixed',
        description: 'Ref-count live terminal presentations across cross-surface transfers and refresh terminals on slot attach and split resize to eliminate blank or frozen terminals',
      },
      {
        kind: 'fixed',
        description: 'Stop selected RightDock tabs from stretching on narrow widths and size the subscription quota popover to fit its content cleanly',
      },
    ],
  },
  {
    version: '0.1.148',
    tag: 'v0.1.148',
    date: 'Dec 20, 2026',
    title: 'Subagent Row Polish, RightDock Detail & Per-Thread Workbench',
    items: [
      {
        kind: 'fixed',
        description: 'Move subagent row hover and focus actions inline before the diff chip so Stop and Open never overlap line counts, with stable 30px height and readable narrow role titles',
      },
      {
        kind: 'added',
        description: 'Route subagent card clicks to RightDock Agents by default with an optional Open in Split action and calmer Result/Failed detail layout',
      },
      {
        kind: 'added',
        description: 'Isolate Workbench views and RightDock scopes per thread by default with explicit symmetric thread fusion via Add Conversation and New pane',
      },
      {
        kind: 'added',
        description: 'Simplify RightDock core panels, move Browser to Center Workbench, add Prompts mod, declutter top chrome, and redesign the symmetrical 2x2 New pane launcher',
      },
    ],
  },
  {
    version: '0.1.147',
    tag: 'v0.1.147',
    date: 'Dec 19, 2026',
    title: 'Context Summary Redesign and Compaction Slash Routing',
    items: [
      {
        kind: 'added',
        description: 'Redesign the context occupancy popover with a floating-card layout, tabular hero readout, calm tonal segmented meter, anchored auto-compact threshold, aligned breakdown grid, 3-column kite-ctx telemetry strip, and full-width actions',
      },
      {
        kind: 'fixed',
        description: 'Bypass instruction envelopes, workspace snapshots, mind-update deltas, rolling history, and active-subagent notices when delivering standalone /compact or /compress commands',
      },
      {
        kind: 'fixed',
        description: 'Exclude unintercepted compaction commands advertised by Antigravity ACP so /compact is refused cleanly and Fresh context is offered instead of sending plain prose',
      },
    ],
  },
  {
    version: '0.1.146',
    tag: 'v0.1.146',
    date: 'Dec 19, 2026',
    title: 'CSP Restoration, Calm Subagents, Companion Splits and StatusBar Polish',
    items: [
      {
        kind: 'fixed',
        description: 'Restore production WebView2 CSP for WASM highlighting and custom character pack, wallpaper, and media URI schemes',
      },
      {
        kind: 'fixed',
        description: 'Fix boot-time dynamic wallpaper sanitization race and Center Workbench file/media preview styling and resolution',
      },
      {
        kind: 'added',
        description: 'Add companion split Subagent pane in Center Workbench using standard translucent glass styling',
      },
      {
        kind: 'changed',
        description: 'Redesign chat subagent rows and groups into calm single-line disclosures with simplified inspector filters',
      },
      {
        kind: 'added',
        description: 'Move sidebar account footer controls into the bottom StatusBar left cluster and align mini-mods beside Quotas',
      },
      {
        kind: 'changed',
        description: 'Lock System Resources, Notifications, and Quotas popovers to fixed dimensions with unified toggles and mini quota bars',
      },
      {
        kind: 'added',
        description: 'Add stale-while-revalidate disk model caching, picker-open revalidation, generic model display names, and compact thinking panel',
      },
      {
        kind: 'changed',
        description: 'Optimize VirtualizedCodeViewer high-velocity scrolling with rAF coalescing, chunked windowing, and GPU layer transforms',
      },
      {
        kind: 'fixed',
        description: 'Keep generated and provider thread titles aligned with the conversation and app locale',
      },
      {
        kind: 'changed',
        description: 'Remove legacy Remote Nodes pill and filter from the sidebar in favor of the bottom StatusBar Hosts popover',
      },
    ],
  },
  {
    version: '0.1.145',
    tag: 'v0.1.145',
    date: 'Dec 19, 2026',
    title: 'Unified Center Workbench, Branch Cards & Tree-Only Inspector',
    items: [
      {
        kind: 'added',
        description: 'Unified 36px center tab strip at y=0, 30px thread sub-bar, recursive splits, and Project/Worktree Space scoping',
      },
      {
        kind: 'added',
        description: 'Collapsible Branch/Worktree group cards inside each Project with active rounded highlight and clean project header',
      },
      {
        kind: 'added',
        description: 'Persisted draggable Agents split height using maxHeight to remove empty gaps when few agents exist',
      },
      {
        kind: 'changed',
        description: 'Decomposed FilesView into a tree-only RightDock inspector and routed file/diff opens to Center Workbench',
      },
      {
        kind: 'fixed',
        description: 'Stopped seeding synthetic legacy agent profiles so fresh setups show Argos and user-created agents only',
      },
      {
        kind: 'fixed',
        description: 'Kept hidden selected threads auto-expanded when clearing an active search filter',
      },
    ],
  },
  {
    version: '0.1.144',
    tag: 'v0.1.144',
    date: 'Dec 18, 2026',
    title: 'Full-Height Shell Chrome, Minimalist StatusBar & Unified Workbench',
    items: [
      {
        kind: 'added',
        description: 'Full-height 3-column shell chrome aligned to y = 0 with lifted 36px active thread header and seamless Left Sidebar Kite header',
      },
      {
        kind: 'added',
        description: 'Sleek 26px bottom telemetry StatusBar consolidating Quotas, Context Ring, Hosts, System Resources, Argos Orb, Notifications, and Agent Updates on the right',
      },
      {
        kind: 'added',
        description: 'Minimalist upward Hosts & SSH popover listing Local Machine, paired Remote Nodes, and recent SSH endpoints with quick connect and management actions',
      },
      {
        kind: 'added',
        description: 'Redesigned minimalist Quotas and System Resources popovers with neutral meters, Detailed/Compact & Left/Used toggles, single-row 40px tabs-as-header bar, and segmented 4px memory attribution bar',
      },
      {
        kind: 'added',
        description: 'Unified Center Workbench adapter with split views, Unified Session Hierarchy sidebar adapter, Pro Markdown/Shiki/CSV/Image diff viewers, Calm Agent Cockpit, and Provider-Logo Subagent Identity',
      },
      {
        kind: 'added',
        description: 'Terminal UX quick commands, OSC-8 clickable links, Case-Sensitive (Aa) and Regex (.*) find matching, Browser Design Mode DOM grab & named profiles IPC, and Plugin Platform v2 manifest/capability/install commands',
      },
      {
        kind: 'fixed',
        description: 'Purged legacy seeded default agent profiles on startup while keeping Argos primary agent intact and preserving user-customized agents',
      },
      {
        kind: 'fixed',
        description: 'Resolved split-pane thread header text overlap, upward popover sizing/clamping, and status-bar badge alignment across standard and compact viewports',
      },
    ],
  },
  {
    version: '0.1.143',
    tag: 'v0.1.143',
    date: 'Dec 17, 2026',
    title: 'Instant External File Previews, Files Header Polish & Subagent Stall Supervisor',
    items: [
      {
        kind: 'added',
        description: 'Add grouped Back and Forward file history arrows to the Files viewer header with target-file tooltips and empty-state support',
      },
      {
        kind: 'added',
        description: 'Add a 2-stage subagent silence supervisor (5m stall warning and 20m auto-stop teardown), kite_subagent_stop MCP tool, and Stalled warning badges across Subagents views',
      },
      {
        kind: 'changed',
        description: 'Align Files tree and editor headers to 36px with 26px controls, flush Rendered/Source segmented pill, collapsed external breadcrumbs, borderless utility actions with narrow overflow menu, and a subtle loading progress bar',
      },
      {
        kind: 'fixed',
        description: 'Eliminate multi-second stalls when opening external Markdown files and linked images by resolving absolute paths directly, running all 11 Files disk-I/O Tauri commands asynchronously via spawn_blocking, using bounded BFS skipping heavy directories, restoring persisted tabs active-first in parallel, and memoizing Markdown preview rendering',
      },
      {
        kind: 'fixed',
        description: 'Absorb post-reply background-task idle exits so completed one-shot subagent turns are never misclassified as errors',
      },
    ],
  },
  {
    version: '0.1.142',
    tag: 'v0.1.142',
    date: 'Dec 17, 2026',
    title: 'Subagent Routing Resilience, Instant Settings & Queued Runs Strip',
    items: [
      {
        kind: 'added',
        description: 'Redesign queued messages as a flush-docked composer top strip with minimalist queued cards and image attachment preview tiles',
      },
      {
        kind: 'added',
        description: 'Redesign Providers pricing and Context Economy settings views with consistent switch knobs and shared hydration caching',
      },
      {
        kind: 'changed',
        description: 'Make Settings instantaneous across Subagents, Harness, Remote, Quotas, Lifecycle, Plugins, and Browser tabs with two-phase hydration, shared caching, dictation prewarming, transition tab switching, and detached dispatch skill sync',
      },
      {
        kind: 'fixed',
        description: 'Normalize human subagent model aliases before stack policy checks, add graceful fallback to configured defaults when an explicit target is unavailable, and remove multiplexed KITE_ADDRESS and hardcoded hook redirect traps',
      },
      {
        kind: 'fixed',
        description: 'Protect local subagent settings from being overwritten by empty or partial remote config sync payloads',
      },
      {
        kind: 'fixed',
        description: 'Load entire conversations in one click on Show earlier messages, pin crash/undo/quit overlays above StageBackdrop while clearing the running sentinel on updates, eliminate VPS header collisions and Harness vertical voids, and restore Browser switch knobs and Tier-1 thread glass parity',
      },
    ],
  },
  {
    version: '0.1.141',
    tag: 'v0.1.141',
    date: 'Dec 17, 2026',
    title: 'Fluidity Hardening, Zero Post-Send Freezes & Reliable Live Status',
    items: [
      {
        kind: 'fixed',
        description: 'Eliminate post-send freezes on large SQLite databases by adding an O(log N) thread_search_fts_map rowid index (removing per-save FTS5 full table scans), raising WAL truncate threshold to 32 MB with a 60s cooldown, removing 48 MB lock-held clones in list_filtered_summaries, and caching O(1) hydrated thread byte sizes',
      },
      {
        kind: 'fixed',
        description: 'Keep composer footer popovers (Model Picker, Local/Remote, Permissions), conversation loading spinners, and live Working elapsed timer visible and animated across tray restores and battery-saver throttling',
      },
      {
        kind: 'fixed',
        description: 'Resolve initial-boot ChatView changedFilesSummary mapping crash and eliminate thread-switch flicker on Port to node, Local/Remote host selector, and Git branch controls',
      },
      {
        kind: 'fixed',
        description: 'Detect failed planner steps and demote false-green turns accurately',
      },
      {
        kind: 'changed',
        description: 'Project and tail-slice start_chat_turn and thread reconciliation payloads, skip redundant launch-choice persistence on unchanged sends, and keep live streaming markdown prefixes out of the settled LRU cache',
      },
    ],
  },
  {
    version: '0.1.140',
    tag: 'v0.1.140',
    date: 'Dec 17, 2026',
    title: 'Instant Thread Switching, Tray Persistence & Flagship Mods v3',
    items: [
      {
        kind: 'added',
        description: 'Instant thread switching engine with dedicated SQLite WAL read pool (63.5x faster reads under write), domain-dirty async persistence, non-blocking background repairs, tail-first IPC paging, frame-0 summary shell, hover prefetch, and 32-thread/48MB Rust + 24-thread/32MB UI LRU caches',
      },
      {
        kind: 'added',
        description: 'Background System Tray persistence with close-to-tray, visibility and battery-saver throttling, Smart Quit Guard, Ctrl/Cmd+Shift+T undo-close reattach, unclean-exit crash recovery, and Master Remote Control plus granular context/memory sync controls',
      },
      {
        kind: 'added',
        description: 'Always-on daemon gateway lifecycle, multi-node hub, lazy media detachment for mobile conversation fluidity, Quick Notes & Ideas Inbox mod with CLI/MCP, OmniSearch, navigation history, session revive/fork, and inline diff line-comment batching',
      },
      {
        kind: 'changed',
        description: 'Add bounded LRU Markdown parse cache (3.19x faster revisit), shared event-driven voice receipt cache, coalesced thread summary refreshes, stable App shell callbacks, and non-blocking RightDock deferred transitions',
      },
      {
        kind: 'changed',
        description: 'Rebuild flagship v3 layouts and developer/studio instrument mods (Git Workbench, Plan Map, Decisions Inbox, Browser Annotator, living KiteVerse v3) with synced offline catalog and previews',
      },
    ],
  },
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
  ...RELEASES_100_TO_124,
  ...RELEASES_076_TO_099,
  ...RELEASES_053_TO_075,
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
