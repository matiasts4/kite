# Changelog

All notable changes to **Kite Code** will be documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [0.1.171] - 2026-12-31

> Thread Surface Craft, Unified Browser & State Reliability

### Added
- Unify Kite Browser onto a shared WebView2 runtime with default tracker blocking, automatic floating overlay cutouts, decoupled live drag resize, audio-safe tab discarding, and global domain approval prompts
- Unify GitBranchMenu across top thread header and composer context strip with bounded search, inline branch creation, and anchored portal positioning
- Upgrade thread tasks timeline and HUD with segmented progress pips and settings-configured AgentStatusIndicator
- Add human-friendly network and connection-drop error translation with collapsible diagnostics in ChatErrorCard and ThreadErrorBanner

### Changed
- Refine prompt hover action rail, rewind popover, minimal BackgroundTasksPill trigger, Approval card controls, Agent Questions, Proposed Plan sheet, and sibling mini-actions
- Replace glossy blue Argos orb with native StatusBar chip, remove redundant top header model pill, and tighten left sidebar max width

### Fixed
- Clear Needs you sidebar status immediately after approval or user-input resolution and acknowledge Failed status on thread open for local and remote threads
- Restore live WebView2 resize, clean browser surface teardown on tab close, and prevent premature dismissal of portaled branch menus

---

## [0.1.170] - 2026-12-30

> Desktop-Mobile LAN, Daemon Gateway Proxy & DHCP Auto-Discovery

### Added
- Add zero-config UDP LAN discovery responder (port 17421), continuous DHCP IP watcher while Kite Relay is active, and authenticated /api/v1/hub/peers and /api/v1/session candidateUrls endpoints

### Changed
- Remove lingering Tailscale labels from Listen Mode, QR pairing, detected addresses, and Remote Nodes settings while keeping Tailscale tucked under Advanced

### Fixed
- Allow RFC 1918 private LAN and .local WebSocket origins so Android direct LAN connections succeed instead of failing with HTTP 403
- Proxy remote gateway status, configuration, QR pairing, device listing, and revocation through kite-core --daemon to eliminate os error 10048 split-brain and STOPPED state in Settings

---

## [0.1.169] - 2026-12-29

> Multi-interface LAN detection & negotiated WebSocket gzip compression

### Added
- Negotiated WebSocket RFC 1952 gzip compression (`?compress=gzip`, `>= 2 KiB` threshold, `wsGzip` capability) cutting heavy thread payload size by 75–85%.

### Changed
- Enumerate all active non-virtual LAN IPv4 interfaces on Desktop and refresh Hub peer check-in when LAN IPs change
- Document ?compress=gzip framing in docs/remote-protocol-v1.md

---

## [0.1.168] - 2026-12-29

> Windows x64 Preview Release & Kite Relay v15

### Added
- Publish Windows 10/11 (x64) NSIS preview installer with SHA-256 checksum, Minisign updater signature, and GitHub Releases auto-updater feed

### Changed
- Migrate Kite Hub and Kite Relay defaults, placeholders, and remote protocol documentation from hub.kitecode.dev to tunnel.kitecode.dev

### Fixed
- Expand Desktop QR pairing encoder (qrSvg.ts) and URI budget (auth.rs) from Version 10 to ISO/IEC 18004 Version 15 Level M so long Kite Relay pairing URIs render cleanly
- Support /r/<nodeId> relay path prefixes in Desktop RemoteNodeStore URL normalization and pairing URI parsing (client.rs)

---

## [0.1.167] - 2026-12-29

> Kite Relay clean candidate URLs

### Changed
- Stop advertising Tailscale `*.ts.net` and `100.64.0.0/10` candidate URLs from Desktop when Tailscale mode is `off` so Kite Mobile uses Kite Relay (`hub.kitecode.dev/r/<nodeId>`) and LAN cleanly without legacy Tailscale routes lingering.

---

## [0.1.166] - 2026-12-29

> Kite Hub (hub.kitecode.dev), Binary Reverse Relay & Living Chat Tasks

### Added
- Native high-throughput binary multiplexed reverse relay (/ws/relay and /r/<nodeId>/*) with automatic Desktop outbound tunnel to hub.kitecode.dev and zero-re-pair endpoint sync
- Promote Kite Relay and kitecode.dev as primary external access in Remote Settings while keeping Tailscale available under an optional Advanced disclosure
- Unified single-line collapsible ChatWorkGroup folding and burst-anchored relocating living task list across thread, agent, and subagent transcripts

### Fixed
- Re-export Unix private file and directory permission helpers in persist.rs for clean Linux headless server builds

---

## [0.1.165] - 2026-12-28

> Idle RAM, Startup Speed & Multi-Thread Optimization

### Added
- Streaming v2 allowlist thread stubs + covering SQLite index idx_threads_updated_summary (cuts 2,252-thread boot DB scan 247.5x from 3,278ms to 13.2ms and shrinks stubs >34x)

### Changed
- Slim initial frontend boot bundle by 1.7 MB (-24.6%) by severing eager @pierre/highlights and react-markdown preloads and lazy-loading BrowserView, LayoutShellComposer, BottomDrawerHost, VoiceOverlayHost, and NotificationsView
- Add gzip cold-blob compaction for settled SQLite threads (3.2x ratio on settled blobs), incremental auto_vacuum, tighter SQLite pool pragmas, and automatic pre-reconcile backup pruning (max 2 lightweight snapshots)
- Right-size Rust and frontend multi-thread LRU caches, back off idle live-runs polling to 30s, throttle multi-workspace git focus refreshes, resolve cached npx MCP servers directly to node, and remove 1.45 MB of unused legacy PNG assets

### Fixed
- Eliminate kite-core --daemon split-brain startup race by binding named pipe first (single-instance ownership) without loading full PersistStores
- Remove unbounded full-item transcript cloning from THREAD_INDEX in favor of scalar metadata and SQLite FTS5

---

## [0.1.164] - 2026-12-27

> Safe Send-While-Compacting, Subtle Compaction Divider, and Aligned Tasks HUD

### Added
- Queue prompts sent during active context compaction without cancelling compaction, disable Steer and destructive Send now while keeping Edit and Remove available, and automatically dispatch queued prompts once compaction settles (including across thread switches and compaction fallback).

### Changed
- Make the inline compaction divider more compact and subtle in chat transcripts and suppress the duplicate Working activity indicator while compaction is running.

### Fixed
- Keep the chat transcript scrollbar flush against the right edge when the top-right Tasks HUD is open, and align the transcript, composer, and Jump-to-latest control along a shared gutter column.

---

## [0.1.163] - 2026-12-27

> Smooth Chat Scroll, Lag-Free Sidebars, and Clean Command Rows

### Changed
- Improve long-chat scrolling fluidity with measured-height viewport virtualization (> 40 rows), overscan hysteresis, plain semantic transcript rows, passive rAF-coalesced scroll tracking, an isolated Jump-to-latest control, and resting backdrop-filter suppression on hidden turn actions.
- Eliminate RightDock opening lag with GPU-composited transitions, cached left-sidebar width tracking, warm SWR and shell-catalog hydration for the default Agents panel, and deferred background IPC calls.
- Keep the Left Sidebar warm on hide and reopen with GPU transitions and deferred activity polling instead of unmounting and recreating the full sidebar DOM tree.
- Remove colored status pill badges from standalone command rows in chat transcripts while preserving plain status verbs, muted durations, and expandable output drawers.

### Fixed
- Keep the lateral Turn Rail aligned with virtualized long transcripts so clicking offscreen user turns jumps accurately without layout thrashing.

---

## [0.1.162] - 2026-12-27

> Chat Tasks HUD, Flat Tool Rows, Full Turn Rail and Stable Diff Totals

### Added
- Keep Swarm native in the RightDock sidebar with Three.js 3D pedestals and portrait-first spatial layout.

### Changed
- Dock the chat Tasks HUD to the top-right of wide transcripts with a unified collapsible card header and zero transcript overlap.
- Restore flat borderless standalone tool and file-edit rows while keeping inline +N -M diff stats, exit status badges, and indented diff/terminal drawers.

### Fixed
- Show every human user turn dot in the lateral turn rail on collapsed tail-sliced chats and expand and jump directly on click.
- Keep composer ChangedFilesCard totals accumulated across the full conversation and consistent between collapsed, frame-0, streaming, and expanded states, preserving tail-slice indices across metadata updates and local stubs.

---

## [0.1.161] - 2026-12-26

> Runtime Fluidity & Instant Thread Switching

### Changed
- perf: eliminate global StatusBar/observer forced layout reflows and isolate left-sidebar AgentStatusIndicator dots on compositor layers with zero localStorage reads
- perf: decouple App shell subscriptions, gate hidden mod timers, and add O(1) in-memory LRU caching + lazy companion split cold-restore for Workbench
- perf: remove ChatView DOM doubling, tighten initial transcript window, deduplicate loadChatThread IPCs, and coalesce subagent/swarm events on a 75ms scheduler
- perf: materialize SQLite summary_json + updated_at index + lossless >64KB cold-blob offloading, decouple persist/projection locks, and migrate 51 blocking Tauri commands to async spawn_blocking

---

## [0.1.160] - 2026-12-26

> Browser DPI & Warm Switching, Diffs UX, Auto-Archive & Unread Dot Fix

### Added
- Hardened embedded browser viewport DPI scaling, CDP action resilience, and warm surface switching when opening threads with active browser agents.
- Upgraded Diffs review UX with checkpoint diffs, worker-pool rendering, narrow toolbar polish, eager diff stat badges, and per-action thread navigation.
- Added configurable chat auto-archive with Settings controls and confirmation modal.

### Fixed
- Preserved the sidebar and agent-rail unread green dot and finished sort order across background auto and idle compaction without duplicate settle notifications.
- Hid the composer execution host selector after a thread starts and on remote threads.

---

## [0.1.159] - 2026-12-26

> Permissions & Agents Inbox Precision Console Overhaul

### Added
- Styled ComposerPendingUserInputPanel into a native console card with numbered keyboard keycaps (1-9), multi-select toggling, and working custom-answer submission.
- Added read-only git_workbench_worktree_diff IPC to hydrate real worktree file trees and unified diffs inside Agents Triage Ready to Review.

### Changed
- Redesigned permission and dangerous-command approval cards (ChatApprovalCard, MandateApprovalCard, BrowserApprovalBanner) with quiet translucent console surfaces, a 2px left semantic rail, mono evidence trays, and flat high-contrast action controls.
- Unified the Agents side Inbox (AgentControlPanel & AgentCockpitPanel) onto a single 36px header, removed the 360px width cap and dashed empty wireframe boxes, and added complete English/Spanish localization across Cockpit, Status Strip, and Settings Drill-In.
- Redesigned the full-view Agents Triage Inbox onto a single compact command bar and hairline master-detail layout, and extracted agent-proposal-detail.css.

### Fixed
- Prevented asynchronous diff hydration in ReadyToReviewTab from clearing draft steer text while typing.

---

## [0.1.158] - 2026-12-26

> Embedded Browser Overhaul, Studio 3D Presets, Unified Auth and Actionable KiteSpace

### Added
- Ship actionable KiteSpace Spaces lifecycle, unified Spaces mod, and swarm/campaign bridges
- Add Studio 3D bot presets, appearance controls, swarm pack overrides, live fluidity budget, perf HUD, and avatar interactions
- Unify Antigravity credential session and Account Vault sync across desktop accounts
- Add Customizations shell entry with LayoutPreviewHud, AgentHoverCard, file path copy trigger, workspace branch grouping in thread roster, and plugin sidecar availability diagnostics

### Fixed
- Harden embedded browser single-view auto-reuse, tab lifecycle, resize/viewport resolution sync, stale freeze backdrop eviction, and compact narrow dock tabs
- Harden chat context pipeline, turn settle, global run events, preview curated CDN asset notices, and sidebar resize aria-valuenow updates

---

## [0.1.157] - 2026-12-23

> kite-ctxd Live Auto-Boot & Post-Compaction Context Backfill

### Added
- Auto-boot resident kite-ctxd daemon at Desktop startup with workspace graph warm-up and route live MCP/CLI search, graph, and hermetic check operations through the shared daemon

### Fixed
- Populate post-compaction context occupancy immediately after native auto-compaction using 3-tier token backfill and atomic persistence before divider updates
- Harden chat composer textarea auto-resize across thread switches

---

## [0.1.156] - 2026-12-23

> KiteSpace Core Module, Semantic Peer Radar and Context Tab Polish

### Added
- Expose KiteSpace as a built-in Kite Core module in plugin runtime and Settings -> Plugins
- Surface kite-graph public signature deltas and semantic symbol conflicts in Desktop Swarm Peer Radar

### Fixed
- Scope epistemic peer inspection to the requesting caller session and canonical repository key to prevent cross-worker false unchanged stubs
- Fix ContextTab flex clipping and upgrade modular telemetry cards in Resource Monitor

---

## [0.1.155] - 2026-12-23

> kite-ctx v1.0 Engine, KiteSpace Bridge & Context Monitor Upgrade

### Added
- Ship kite-ctx v1.0 engine with split ctx.db/memory.db storage, native Rust kite-graph semantic code index, resident kite-ctxd daemon, epistemic Context Capsules, hermetic dependency-closure check cache, shadow verification, swarm singleflight, Turn-1 KV-prefix coalescing, Free-Ride cold-boundary compaction, and opt-in loopback wire proxy
- Integrate KiteSpace isolated workspace slots with kite-ctx v1.0 (B1-B5: slot-sound hermetic closures, Base+Overlay GraphPool, tool-scoped heavy check locking, post-breakpoint Ambient Peer Radar KV invariant, and Layer-2 semantic peer conflict detection)
- Upgrade Resource Monitor Context tab with kite-ctx v1.0.0 status pill and live Engine sub-tab covering daemon/storage split, semantic graph & epistemic ledger, hermetic/shadow/singleflight telemetry, and KV-plane/wire proxy readiness
- Add KiteSpace Desktop settings engine selector and SwarmBoardInspector live Peer Radar panel (K5)

---

## [0.1.154] - 2026-12-22

> Kite Code v0.1.154

### Fixed
- defer parent unread and completion notifications while async subagents or swarm workers remain active, suppress subagent and swarm child completion and tool approval notifications, and deduplicate backend routine, autopilot, attention, and dual-channel announce notifications

---

## [0.1.153] - 2026-12-22

> Fix chat composer overlap and transcript scroll containment

### Fixed
- restore flex column containment on ContextClearFade so chat transcripts stay bounded and scrollable above the docked composer without overlapping or drifting on scroll

---

## [0.1.152] - 2026-12-21

> Autonomous Agents v20 runtime, context occupancy and compaction v2, and mobile/wearable RPC parity

### Added
- Wire Autonomous Agents v20 live runtime hooks (Close Guard active one-shot waits, AgentWorkLink subagent tracking, PR Watch GitHub event evaluation, first-run setup-notes lifecycle, automatic usage-limit wait/resume, and Re-Add Guard owner-edit tracking)
- Extend kite_agent_items and kite_routine MCP/CLI tools with one-shot waits, deadlines, GitHub event triggers, PR Watch actions, work links, and monthly work journal queries
- Add Routines GitHub event triggers and one-shot wait toggle, Memory Monthly Work Journal section, Group Room cascade stop and reply modes, and 11 additive mobile/remote agent cockpit RPCs
- Add four-state active context occupancy separated from billing spend across providers, full /compact and /clear lifecycle with deterministic fallback, editorial compaction divider, and Chat Settings compaction controls
- Add compact watch.digest remote RPC/HTTP endpoint and optional agentId/threadId voice routing for wearable companions

### Changed
- Upgrade 5 GitHub-aware agent templates with TS catalog parity, add compiled runtime reliability contract, and bump agent reconciliation contract to v20
- Surface provider-native background tasks and thread watches in the compact BackgroundTasksPill popover above the composer

### Fixed
- Resolve sub-tab bar overlap in Agent Memory view, repair template installation contract version stamping, and preserve ephemeral browser tabs on background-thread dock reveals

---

## [0.1.151] - 2026-12-21

> Subagent mission-based naming, terminal recovery, and instant draft switching

### Added
- Separate subagent mission titles (title/titles/--title) from execution role profiles across MCP, CLI, ACP, and Swarm with deterministic task-derived fallback

### Changed
- Display mission titles and functional role badges (Explorer, Implementer, Reviewer, UI QA, Monitor) across chat cards, RightDock inspector, Center Workbench tabs, and Swarm roster while preserving Pack avatars and @handles
- Update kite-dispatch agent instructions and bump agent reconciliation contract to v19

### Fixed
- Recover blank initial terminal renders after layout or split moves with bounded resize reconciliation
- Smooth out multi-pane divider resizing across split workbench layouts
- Eliminate persistent loading spinners when switching between newly created draft thread tabs

---

## [0.1.150] - 2026-12-21

> Snap drag polish, instant new threads, and stable sidebar/tab layout

### Added
- Allow dragging transferable terminal and diffs tabs out of RightDock secondary bottom splits to Center Workbench or back to the top dock tab bar

### Changed
- Restyle snap-drag overlay and dragged tab previews to a refined neutral frosted-glass palette
- Hydrate sidebar thread summaries from local cache on frame 0 and load fresh summaries concurrently with bootstrap
- Add subtle frosted tonal backing and hairline borders to inactive workbench tabs and sidebar thread rows so they stay distinct from the backdrop

### Fixed
- Occlude native Browser WebView2 panes behind their freeze-frame backdrop during snap drags so the drop preview and floating tab render on top cleanly
- Hydrate ephemeral new threads synchronously in the primary view, self-heal missing split leaves, and vertically center transient thread loading spinners
- Lock workbench tab action dimensions and sidebar row padding on hover to eliminate layout shift and move the tab focus ring onto the outer tab wrapper

---

## [0.1.149] - 2026-12-20

> Cross-Surface Snap Drag, Terminal Handoff and Split Thread Isolation

### Added
- Cross-surface snap drag with Morphing Ghost Overlay, lifted floating tab ghost, balanced 4-direction splits, and bidirectional Terminal/Diffs transfers between Center Workbench and RightDock

### Changed
- Remove RightDock fullscreen mode while preserving vertical RightDock split and Code pane fullscreen
- Match Center Workbench terminal glass translucency with RightDock and preserve independent per-thread split and dock proportions

### Fixed
- Prevent infinite thread-switching loop when closing a non-anchor or draft thread in a fused Workbench view
- Isolate embedded split New thread panes from the global saved thread grid so new split threads open immediately as clean blank drafts without duplicating existing conversations
- Ref-count live terminal presentations across cross-surface transfers and refresh terminals on slot attach and split resize to eliminate blank or frozen terminals
- Stop selected RightDock tabs from stretching on narrow widths and size the subscription quota popover to fit its content cleanly

---

## [0.1.148] - 2026-12-20

> Subagent Row Polish, RightDock Detail & Per-Thread Workbench

### Added
- Route subagent card clicks to RightDock Agents by default with an optional Open in Split action and calmer Result/Failed detail layout
- Isolate Workbench views and RightDock scopes per thread by default with explicit symmetric thread fusion via Add Conversation and New pane
- Simplify RightDock core panels, move Browser to Center Workbench, add Prompts mod, declutter top chrome, and redesign the symmetrical 2x2 New pane launcher

### Fixed
- Move subagent row hover and focus actions inline before the diff chip so Stop and Open never overlap line counts, with stable 30px height and readable narrow role titles

---

## [0.1.147] - 2026-12-19

> Context Summary Redesign and Compaction Slash Routing

### Added
- Redesign the context occupancy popover with a floating-card layout, tabular hero readout, calm tonal segmented meter, anchored auto-compact threshold, aligned breakdown grid, 3-column kite-ctx telemetry strip, and full-width actions

### Fixed
- Bypass instruction envelopes, workspace snapshots, mind-update deltas, rolling history, and active-subagent notices when delivering standalone /compact or /compress commands
- Exclude unintercepted compaction commands advertised by Antigravity ACP so /compact is refused cleanly and Fresh context is offered instead of sending plain prose

---

## [0.1.146] - 2026-12-19

> CSP Restoration, Calm Subagents, Companion Splits and StatusBar Polish

### Added
- Add companion split Subagent pane in Center Workbench using standard translucent glass styling
- Move sidebar account footer controls into the bottom StatusBar left cluster and align mini-mods beside Quotas
- Add stale-while-revalidate disk model caching, picker-open revalidation, generic model display names, and compact thinking panel

### Changed
- Redesign chat subagent rows and groups into calm single-line disclosures with simplified inspector filters
- Lock System Resources, Notifications, and Quotas popovers to fixed dimensions with unified toggles and mini quota bars
- Optimize VirtualizedCodeViewer high-velocity scrolling with rAF coalescing, chunked windowing, and GPU layer transforms
- Remove legacy Remote Nodes pill and filter from the sidebar in favor of the bottom StatusBar Hosts popover

### Fixed
- Restore production WebView2 CSP for WASM highlighting and custom character pack, wallpaper, and media URI schemes
- Fix boot-time dynamic wallpaper sanitization race and Center Workbench file/media preview styling and resolution
- Keep generated and provider thread titles aligned with the conversation and app locale

---

## [0.1.145] - 2026-12-19

> Unified Center Workbench, Branch Cards & Tree-Only Inspector

### Added
- Unified 36px center tab strip at y=0, 30px thread sub-bar, recursive splits, and Project/Worktree Space scoping
- Collapsible Branch/Worktree group cards inside each Project with active rounded highlight and clean project header
- Persisted draggable Agents split height using maxHeight to remove empty gaps when few agents exist

### Changed
- Decomposed FilesView into a tree-only RightDock inspector and routed file/diff opens to Center Workbench

### Fixed
- Stopped seeding synthetic legacy agent profiles so fresh setups show Argos and user-created agents only
- Kept hidden selected threads auto-expanded when clearing an active search filter

---

## [0.1.144] - 2026-12-18

> Full-Height Shell Chrome, Minimalist StatusBar & Unified Workbench

### Added
- Full-height 3-column shell chrome aligned to y = 0 with lifted 36px active thread header and seamless Left Sidebar Kite header
- Sleek 26px bottom telemetry StatusBar consolidating Quotas, Context Ring, Hosts, System Resources, Argos Orb, Notifications, and Agent Updates on the right
- Minimalist upward Hosts & SSH popover listing Local Machine, paired Remote Nodes, and recent SSH endpoints with quick connect and management actions
- Redesigned minimalist Quotas and System Resources popovers with neutral meters, Detailed/Compact & Left/Used toggles, single-row 40px tabs-as-header bar, and segmented 4px memory attribution bar
- Unified Center Workbench adapter with split views, Unified Session Hierarchy sidebar adapter, Pro Markdown/Shiki/CSV/Image diff viewers, Calm Agent Cockpit, and Provider-Logo Subagent Identity
- Terminal UX quick commands, OSC-8 clickable links, Case-Sensitive (Aa) and Regex (.*) find matching, Browser Design Mode DOM grab & named profiles IPC, and Plugin Platform v2 manifest/capability/install commands

### Fixed
- Purged legacy seeded default agent profiles on startup while keeping Argos primary agent intact and preserving user-customized agents
- Resolved split-pane thread header text overlap, upward popover sizing/clamping, and status-bar badge alignment across standard and compact viewports

---

## [0.1.143] - 2026-12-18

> Instant External File Previews, Files Header Polish & Subagent Stall Supervisor

### Added
- Add grouped Back and Forward file history arrows to the Files viewer header with target-file tooltips and empty-state support
- Add a 2-stage subagent silence supervisor (5m stall warning and 20m auto-stop teardown), kite_subagent_stop MCP tool, and Stalled warning badges across Subagents views

### Changed
- Align Files tree and editor headers to 36px with 26px controls, flush Rendered/Source segmented pill, collapsed external breadcrumbs, borderless utility actions with narrow overflow menu, and a subtle loading progress bar

### Fixed
- Eliminate multi-second stalls when opening external Markdown files and linked images by resolving absolute paths directly, running all 11 Files disk-I/O Tauri commands asynchronously via spawn_blocking, using bounded BFS skipping heavy directories, restoring persisted tabs active-first in parallel, and memoizing Markdown preview rendering
- Absorb post-reply background-task idle exits so completed one-shot subagent turns are never misclassified as errors

---

## [0.1.142] - 2026-12-17

> Subagent Routing Resilience, Instant Settings & Queued Runs Strip

### Added
- Redesign queued messages as a flush-docked composer top strip with minimalist queued cards and image attachment preview tiles
- Redesign Providers pricing and Context Economy settings views with consistent switch knobs and shared hydration caching

### Changed
- Make Settings instantaneous across Subagents, Harness, Remote, Quotas, Lifecycle, Plugins, and Browser tabs with two-phase hydration, shared caching, dictation prewarming, transition tab switching, and detached dispatch skill sync

### Fixed
- Normalize human subagent model aliases before stack policy checks, add graceful fallback to configured defaults when an explicit target is unavailable, and remove multiplexed KITE_ADDRESS and hardcoded hook redirect traps
- Protect local subagent settings from being overwritten by empty or partial remote config sync payloads
- Load entire conversations in one click on Show earlier messages, pin crash/undo/quit overlays above StageBackdrop while clearing the running sentinel on updates, eliminate VPS header collisions and Harness vertical voids, and restore Browser switch knobs and Tier-1 thread glass parity

---

## [0.1.141] - 2026-12-17

> Fluidity Hardening, Zero Post-Send Freezes & Reliable Live Status

### Changed
- Project and tail-slice start_chat_turn and thread reconciliation payloads, skip redundant launch-choice persistence on unchanged sends, and keep live streaming markdown prefixes out of the settled LRU cache

### Fixed
- Eliminate post-send freezes on large SQLite databases by adding an O(log N) thread_search_fts_map rowid index (removing per-save FTS5 full table scans), raising WAL truncate threshold to 32 MB with a 60s cooldown, removing 48 MB lock-held clones in list_filtered_summaries, and caching O(1) hydrated thread byte sizes
- Keep composer footer popovers (Model Picker, Local/Remote, Permissions), conversation loading spinners, and live Working elapsed timer visible and animated across tray restores and battery-saver throttling
- Resolve initial-boot ChatView changedFilesSummary mapping crash and eliminate thread-switch flicker on Port to node, Local/Remote host selector, and Git branch controls
- Detect failed planner steps and demote false-green turns accurately

---

## [0.1.140] - 2026-12-17

> Instant Thread Switching, Tray Persistence & Flagship Mods v3

### Added
- Instant thread switching engine with dedicated SQLite WAL read pool (63.5x faster reads under write), domain-dirty async persistence, non-blocking background repairs, tail-first IPC paging, frame-0 summary shell, hover prefetch, and 32-thread/48MB Rust + 24-thread/32MB UI LRU caches
- Background System Tray persistence with close-to-tray, visibility and battery-saver throttling, Smart Quit Guard, Ctrl/Cmd+Shift+T undo-close reattach, unclean-exit crash recovery, and Master Remote Control plus granular context/memory sync controls
- Always-on daemon gateway lifecycle, multi-node hub, lazy media detachment for mobile conversation fluidity, Quick Notes & Ideas Inbox mod with CLI/MCP, OmniSearch, navigation history, session revive/fork, and inline diff line-comment batching

### Changed
- Add bounded LRU Markdown parse cache (3.19x faster revisit), shared event-driven voice receipt cache, coalesced thread summary refreshes, stable App shell callbacks, and non-blocking RightDock deferred transitions
- Rebuild flagship v3 layouts and developer/studio instrument mods (Git Workbench, Plan Map, Decisions Inbox, Browser Annotator, living KiteVerse v3) with synced offline catalog and previews

---

## [0.1.139] - 2026-12-16

> Mods, Layouts & Studio Gallery Previews Redesign

### Added
- Redesign KiteVerse with a 48px PixelFX studio stage fitting 640x400 and Git Timeline with a unified branch sync bar, worktree and semantic diff deltas, and sculpted commit rail
- Add first-class titlebar preview variant for TitleBar mini-mods (MCP Hub, Context Radar) and automated zero-duplicate preview guardrails

### Changed
- Upgrade visual craft across all 16 Mods, 8 Layouts, Marketplace studio matte cards, and Quick Preview modal in Dark and Light mode
- Regenerate all 80 gallery WebP previews (10 layout + 70 mod) with clean zero-tab-bar framing and synced SHA-256 catalogs

### Fixed
- Prevent sidebar Active Mods vertical crushing, fix live ODD spec discovery in Plans layout, and eliminate Spanish copy leakage in English mod widgets and Quick Preview

---

## [0.1.138] - 2026-12-16

> Transparent Royal Cobalt Desktop App Icon

### Changed
- Switch Windows and Linux desktop app icons to a background-free 94%-fill Royal Cobalt Swallowtail mark for sharp taskbar parity
- Upgrade browser and web favicons to the full-bleed transparent Swallowtail mark while preserving Obsidian HIG tiles on macOS, iOS, and Android

### Fixed
- Track src-tauri/icons changes in Rust build scripts and refresh pinned Windows Taskbar shortcuts and shell icon cache on update

---

## [0.1.137] - 2026-12-15

> Unified Memory & Harness, Native IOCP Engine, Workspace RAM Cache, DAG Checks & Smart Web Fetch

### Added
- Launch Kite Unified Memory v9 with standalone 24-tool MCP server, Multi-Host Harness Manager (backups, cutover, doctor), and bidirectional local-to-VPS delta sync
- Upgrade kite-exec to a Win32 IOCP and overlapped named-pipe engine with handle-list isolation, suspended Job Object assignment, orphan-pipe helper reaping, PATH/ENV caching, and smart console code-page decoding
- Add a 64 MB 16-way sharded CLOCK RAM workspace cache with overlapped ReadDirectoryChangesW watching, in-process batch search, cached outlines/slices, and watched-epoch git fingerprint memoization
- Add DAG dependencies (id, after, after_any, $OUT_*/$FILE_*), fail_fast cancellation, and per-job reserve_output_bytes budgeting to kite_run_checks while preserving HeavyCheckLockGuard serialization
- Add lightweight SSRF-hardened kite_web_fetch and smart_digest structural distiller with 1-hour RAM/disk caching, ETag 304 revalidation, BM25/section/find/lines retrieval, and CCR FTS5 spillover
- Add interactive stdin write, 1 MiB UTF-8-safe ring buffering, CRLF multiline regex and TCP port readiness wait_for probes, and FIFO consumer serialization to kite_bg_task

### Changed
- Upgrade Agent Contracts to v15 with CommonMark fence-safe truncation, full Cow ANSI/OSC/DCS stripping, MCP eager-load metadata, client-aware inline MTU, atomic lock-retry config writes, and kite ctx doctor volume/cache profiling

### Fixed
- Resolve Windows orphan-pipe EOF deadlocks in kite_run_checks and kite ctx exec and ignore internal .git lock churn in the directory watcher

---

## [0.1.136] - 2026-12-14

> Argos Voice Fluency, Cross-Project Access, Lazy Sidebar Chats, Campaigns v11 and Character Auras

### Added
- Add conversational Voice Mode early acknowledgements, preamble TTS streaming for async plans, and automatic cross-project workspace delegation for Argos without folder-switch prompts
- Add selective Voice Mode to Argos persistence (ephemeral quick UI actions vs persisted substantive sessions) and lazy-loaded sidebar agent conversations (top 3 immediate plus strictly on-demand paginated Show more)
- Upgrade agent contracts to v11 with cross-agent semantic suggestion deduplication, 2-layer suggestion schema, dirty-checkout campaign slice auto-merge to kite/integration, parallel blind debate judges, auto-starting queued campaigns, and an Evolution workspace selector
- Ship Character Packs v1.2.0 with 336 on-demand phase aura strips, circular Orb aura clipping, and 34px optically framed sidebar agent avatars
- Add agent thread workspace placement with subdirectory resolution, kite_thread workspace controls, and 1-click Add as project confirmation for unregistered folders

### Fixed
- Stop hourly precheck-less look_around routine spam and duplicate bell notifications in favor of Argos single-voice routing, and isolate campaign stage threads from the sidebar agent rail
- Fix native WebView2 border overshoot when expanding the browser pane, restore live quota plan detection with official provider icons, and align all six Director boundAgentId guards

---

## [0.1.135] - 2026-12-14

> Argos Context Mirror, Character Powers, Unified Modals and Fluid Prompt Choreography

### Added
- Add Argos Context Mirror and non-destructive remote repository freshness checks with secret/path sanitization and primary host context injection
- Rework character art packs with Click-to-Cast PixelFX signature special powers, legible thread/subagent avatar sizing, and curated Mods v2 ecosystem
- Unify modal landscape geometry across standalone dialogs/sheets and add in-modal Back/Forward navigation with inline wide subviews in Settings
- Add per-provider CLI update tracking toggles in Accounts & Providers and an Auto-update switch in the top-bar updates popover
- Add Pin/Unpin controls for per-agent conversations in the sidebar agents band and AgentChatSwitcher

### Fixed
- Unify GPU-composited 260ms prompt send and draft-to-conversation transition choreography across Thread and Agent Chat without scroll bounce or footer snap
- Reconcile remote subagent lifecycle tracking, exclude internal learning-curator threads from Subagents, and filter delegated subagent threads from Background Tasks

---

## [0.1.134] - 2026-12-14

> Kite Code v0.1.134

### Changed
- Unified remote threads inside project roster with reactive cache, inline remote thread chat stage, and VPS on-demand automations kill-switch

---

## [0.1.133] - 2026-12-14

> Cross-OS Thread Porting & Always-On VPS

### Added
- Cross-OS active thread porting (Windows, Linux, macOS) with dirty-state patch transfer, HostProfile detection, and bidirectional Pull Back
- Agent-callable kite_thread transfer, pull_back, and remote launch plus unified Remote Threads sidebar and Host Selector pill
- Always-On VPS Waves 2-3 with remote Terminal tab, RightDock node previews, Routines and Campaigns node targeting, shared budgets and circuit breakers, live config sync, cursored event replay, and offline outbox

---

## [0.1.132] - 2026-12-13

> Kite Code v0.1.132

### Changed
- Installable Google Stitch MCP extension + sandboxed Show prototype block (verified E2E); Agents v5 Trust Ladder, Intent Backlog, Learning Loop v2 & Contract v9; Remote Terminal RPCs, Config Sync v2 hardening, and Desktop version-drift/pull/update controls; fixed nested dialog Escape propagation.

---

## [0.1.131] - 2026-12-13

> Kite Code v0.1.131

### Added
- Quarantined legacy Mobile v0.6.0 OTA upgrade bridge via Desktop Tailscale Funnel; added: 1-tap Connect VPS pairing handoff (remote_nodes.pair_handoff + system.pairing.create); fixed: Linux Antigravity OAuth discovery and remote subagent error text

---

## [0.1.130] - 2026-12-13

> Unified Triage Inbox, Act-First Autonomy & VPS Execution Bridge

### Added
- Unified Triage and Decisions Inbox for Ready to Review, Needs You, and Automations with Undo log
- Act-first worktree autonomy under fullAccess with watermarked silent heartbeats and 3-failure circuit breaker
- ExecutionHost VPS dispatch bridge with host targeting on kite_subagent_run, subagent.run/wait RPCs, and Git remote workspace matching
- Hardened remote gateway with single-use ws-ticket auth, CORS allowlist, IP rate limiting, device scopes, ESTOP fan-out, and safe git fetch/pull RPCs

### Fixed
- Hardened remote git RPC validation, fail-closed revoked device scopes, ESTOP resume isolation, and Triage Inbox routine/merge IPC parity

---

## [0.1.129] - 2026-12-13

> On-Demand Character Packs & Wallpapers Marketplace

### Added
- Add on-demand Character Packs pillar in Marketplace with 48x48 animated PixelFX packs (Kittens, Owls, Astrobots, Spirits, Anime Legends, Pocket Monsters), SHA-256 ZIP install, local sideloading, and jailed kite-char-pack:// serving
- Upgrade built-in The Pack (48x48) and Side Prowl (64x48 quadruped) character strips with higher-detail silhouettes, animation frames, and live customization previews
- Add on-demand Wallpapers pillar in Marketplace (14 scenes with lightweight 384x216 previews, SHA-256 ZIP install, local sideloading, and jailed kite-wallpaper:// protocol) removing 2.80 MB of bundled wallpapers from the base installer

### Changed
- Render clean atmospheric CSS gradient fallback in StageBackdrop when a wallpaper is not downloaded yet and keep Settings Customizations focused on built-ins plus installed scenes

### Fixed
- Preserve sibling characters and wallpapers catalogs in template-packs/dist when rebuilding layout/mod catalogs and enforce zero bundled wallpapers in verify-template-bundle

---

## [0.1.128] - 2026-12-12

> Argos Primary Agent, Mandates, Live Layouts & Pipeline Hardening

### Added
- Promote Argos to the pinned, non-deletable primary agent with shared voice/agent mind identity, daemon residency, and full orchestration toolset
- Add Free, Proposal, and Builder work lanes with persisted SQLite mandates, budget auto-pause, approval cards, and configurable Free-Lane Daily Budget in Settings
- Add per-mandate isolated worktrees, serialized persistent kite/integration auto-merge worktree with conflict attribution, remote branch fetch, and shared Cargo build cache
- Add single-voice Argos morning/evening briefs, per-agent work digests, batched Needs You decisions, notification tiers with daily Now caps, and reactive time/condition reminders
- Consolidate agent team templates (Argos, Git Steward, Spec Keeper, Verifier on Gemini 4 Neon, on-demand Product Owner, Evolution Architect) and upgrade reconciliation contract to v7 preserving memory and SOUL
- Auto-checkpoint full-access turns with structured action ledger and one-click Undo while keeping irreversible actions gated
- Add Live Layout Composer, Right-Dock Terminal tab, usage attribution ledger, and smooth draft-to-conversation transition motion

### Changed
- Align all bundled full-access charters and tool policies with D1/D2 autonomy and add charter_autonomy_contradiction Doctor auto-fix

### Fixed
- Harden build/test/ctx pipelines with scalar-only .cargo/config.toml, worktree cache hygiene, Job-Object ctx exec, and scoped verification gates

### Security
- Narrow the built-in .kite/** sensitive-path veto to allow safe internal directories while continuing to block .env*, .kite/vps/**, private keys, sanitizer writes, and cwd traversal escapes

---

## [0.1.127] - 2026-12-12

> Unified Autonomy Resolver, Per-Workspace Auto-Commit Opt-In & Git Steward S1

### Added
- Unified effective-autonomy resolver (autonomy.rs) enforcing strict priority ordering across chat pipeline, agent tool policies, subagent inheritance, agent mind writes, and routine settlement, plus approval gate diagnostics counters.
- Per-workspace opt-in for automatic routine local commit and merge on non-protected feature branches (default OFF for every repository, configurable per workspace in Settings -> Subagents without hardcoding projects).
- Hard Git Steward S1 safety guards in code (git.rs) enforcing protected branch blocking (main/master), fail-closed non-human origin/actor checks, pre-staging hygiene and clean-room sanitizer pre-flight, and agent force/destructive push blocking.
- "Why did it ask?" deciding-layer reason strip and explicit provider clamp notice badge on ChatApprovalCard and approval work items with full EN/ES parity and WCAG AA contrast.

### Fixed
- Aligned fullAccess prompt compilation with runtime tool policy enforcement, fixed stale inherited thread modes and 3-hop subagent mode inheritance, enforced ESTOP on auto-applied low-risk memory writes with undo audit, and bumped AGENT_CONTRACT_VERSION to 6 with autonomy_mode_contradiction Doctor checks.

---

## [0.1.126] - 2026-12-12

> Native Semantic Styling for Remote Nodes & VPS Workspace

### Changed
- Upgraded Remote Node Workspace primary buttons and light-mode status badges to WCAG AA contrast, fixed Settings card action wrapping and container-query cascade order, and improved narrow-viewport (960x680) header wrapping and unified diff height.

### Fixed
- Migrated the sidebar Remote Node status pill and popover (remote-node-pill.css), Settings Remote Nodes cards (remote-tab.css), and the Remote Node Workspace execution view (remote-workspace.css) from uncompiled Tailwind utility classes to native token-backed semantic CSS stylesheets.
- Portaled the sidebar Remote Nodes popover into document.body with viewport-clamped fixed positioning so node cards and action buttons never clip inside the sidebar or truncate EN/ES labels.

---

## [0.1.125] - 2026-12-12

> Linux Port, Persistent Remote Nodes & Live Desktop Execution Surface

### Added
- Cross-platform Linux port (XDG paths, Unix shell/pipes, WebKitGTK CDP transport) and headless --server daemon mode
- Persistent BYO Remote Nodes (autoConnect, zero-polling WebSocket heartbeat/backoff, portable config.snapshot/config.apply sync, and SidebarFooter presence pill)
- Full-stage Remote Node Desktop Execution Surface (multiplexed remote_node_rpc, live streaming threads, HITL approvals inbox, and remote Git changes/diff viewer)
- Multi-agent browser concurrency, scale-factor sync, and smooth resize presentation improvements

---

## [0.1.124] - 2026-12-11

> Argos Companion Bar Overlay & Hotkey Toggle Fix

### Added
- Auto-focus input, visual context snapshot handoff, Escape dismissal, and non-destructive Close button on Argos Companion Bar

### Fixed
- Style Argos Companion Bar with a dedicated fixed-position semantic stylesheet above StageBackdrop so summoning via Alt+Space never shifts workspace layout or hides controls behind wallpapers
- Add focus-aware Alt+Space toggling in Rust and App.tsx, removing duplicate global hotkey dispatch and one-way lock-in

---

## [0.1.123] - 2026-12-10

> Agent-Native Continuous Evolution, Zero-Config Campaigns & Sidebar Polish

### Added
- Agent-native Continuous Evolution capability with multi-pass refinement loops (1x-3x) and Swarm-first orchestration inside AgentControlPanel
- Zero-config 1-step campaigns, isolated worktree trust boundary, 1-click Roadmap and Suggestions bridges, and Needs You campaign launch approval
- Bounded 1-hop kite_teammate anti-loop guard and AGENT_CONTRACT_VERSION v4 template reconciliation

### Changed
- Decluttered left sidebar by moving Group Rooms to the footer (replacing fixed Gallery) and removing standalone Campaigns entry

### Fixed
- Sticky modal header clearance in CampaignEditorDrawer and 4-tab legibility in 360px AgentControlPanel

---

## [0.1.122] - 2026-12-10

> Argos Director Sidebars, Split Focus, Orb Contrast & Standalone Subagents

### Added
- Support left-sidebar toggling, pinned RightDock collapse fallback, and threads keep_only split focus in Argos Director
- Surface standalone Argos-launched subagents in RightDock (All Threads, Sub-agents, direct inspector, live events, stop) and add agents.open_subagent

### Changed
- chore: Expand clean-artifacts temp cleanup rules and prune redundant installers from active feed and bundle folders

### Fixed
- Restrict remove_from_split strictly to currently open split panes using LiveStageSnapshot openThreads
- Render RightDock side-panel toggle only on the top-rightmost split pane
- Increase opacity and contrast of the Argos floating Orb control pill

---

## [0.1.121] - 2026-12-10

> Argos Hands-Free App Director, Embedded Browser Choreography & Toast Polish

### Added
- Add Argos Hands-Free App Director separating the persistent voice channel from live stage navigation with Argos-only authority gating
- Add progressive-disclosure 7-pack capability registry (stage, dock, threads, browser, agents, code_panes, planning) with full Realtime and Cascaded parity
- Route open_browser to Kite embedded RightDock Browser by default with parallel live QA subagent choreography, thread split controls, and one-click voice-to-thread materialization

### Fixed
- Dispatch Argos-launched threads as visible human turns with automatic provisional titles and immediate live-stream attachment in useChatSession
- Preserve Canto UI IslandToaster styles in Tailwind compilation and defensive toast viewport anchoring so notifications stay compact in corners
- Keep the floating Argos Orb HUD clean by removing floating text and latency badges beneath desktop controls

---

## [0.1.120] - 2026-12-09

> Agent Reconciliation Engine, Template Upgrades & Context Detox

### Added
- Add non-destructive Agent Reconciliation Engine with 3-way template sync, pre-upgrade backups, and Agent Doctor health diagnostics
- Prompt detox with pull-only project knowledge FTS5 index, Progressive Skill Disclosure, iterative kite_skill refinement, skill ledger rollback, and global ESTOP
- Add routine KV notepad, missed-run catch-up policy, script_only routines, rolling compaction, message pinning, and /btw side-questions

### Changed
- Upgrade all 25 built-in agent templates, 17 bundled skills, 5 starters, and frontend catalog to full parity with verify:agent-contracts enforcement

### Fixed
- Fix memoryWriteApproval creation persistence, bundled skill export, legacy ODD learning purge, and clean-room sanitizer skill guard false positive

---

## [0.1.119] - 2026-12-09

> Calm Agents UX, Connected Thread Continuity & Reactive Watches

### Added
- Add Option A unified 44px Agent header with searchable Chat Switcher isolating routine runs from manual conversations, single Inbox panel closed by default, and connected cross-thread recent conversation continuity in agent_mind
- Add reactive background task, thread, teammate, and process watches with SQLite persistence (kite_thread launch watch=true, kite_teammate send watch=true, kite_bg_task) and BackgroundTasksPill composer controls

### Changed
- Consolidate Agent Edit bar into 4 tabs (General, Memory, Skills, Automation), decouple Group Rooms with its own header, elevate top-level Create with AI mode, hide duplicate inline Briefing when Inbox is open, and streamline topbar popovers and settings navigation

### Fixed
- Resolve dropped reactive wakeups on blocked owner threads, premature on_all barriers on waiting siblings, stuck Waiting approval status, fast-settle watch races, teammate Open routing to Agents Mode, unclickable sidebar Needs You hover badge, and eager RightDock thread activity registration
- Support mutable agent suggestions without dismissing memory pollution and render localized compact chips for answered work items

### Security
- Restore Core Runtime & Security and Swarm into hard-protected veto zones under fullAccess and session proposal approval while preserving normal feature auto-approval

---

## [Unreleased]

> Wave 1–3 Consolidation: Hybrid Gallery Previews, Live `kite-ctx` Monitor, Argos `inspect_thread`, `kite-remote/v2`, Top-Bar & Settings Overhaul, Reactive Background Tasks & Public Release Pipeline

### Added
- **Hybrid Gallery Previews & `Project Roadmap` Mod**: Added hybrid `.webp`-only `bundle.resources` bundling, the official `Project Roadmap` region mod with 4 bundled WebP previews, and 93 Spotlight preview WebP captures.
- **Live `kite-ctx` Monitor & Mutable Agent UX**: Redesigned `ContextTab` into a compact 3-block live monitor backed by async `spawn_blocking` `fetch_context_monitor` / `refresh_context_monitor` and debounced `kite:context-monitor-updated` events; added optimistic live updates for mutable agent suggestions and structured `workItemAnswer` metadata rendered as localized synthetic event chips; relocated editable `ModelPricingSection` out of `ContextTab` into `Settings -> Browser`.
- **Argos Deep Thread Diagnosis & Dual-Layer Explorer Handoffs**: Added Rust `inspect_chat_thread_compact` and workspace-jailed batched `ctx_outline_slices` commands, a voice-safe `<= 450`-token ReAct envelope for `inspect_thread`, reload-persisted dual-layer explorer/delegated-thread handoffs (`findingsSummary` + `actionableDigest` + `<<ccr:HASH>>`) supporting global and Companion-bar scopes, and Realtime/Cascaded `mode`/`tier`/`handoffKey` parity.
- **Additive `kite-remote/v2` Mobile Parity**: Extended `kite-remote` with bilingual locale sync (`system.bootstrap.locale`, `system.set_locale`, `system.locale_changed`), lightweight `context.summary` + throttled `context.updated`, read-only `roadmap.snapshot` / `project_memory.{context,search}`, fast `thread.load(tailItems, includeSubagentFiles)` / `thread.mark_read` / aggregated `changedFilesSummary` + `thread.summary_updated`, and Voice Mode v2 / Argos RPCs (`voice.realtime.{tool_result,send_text}`, `voice.proactive.resolve`, `voice.proactive_event`).
- **Reactive Background Tasks & Persistent Watches**: Added SQLite `background_tasks` tracking for watched top-level threads, teammates, terminals, and hidden background processes with `on_each`/`on_all` reactive wakeups, `kite_bg_task`/`watch`/`unwatch` tools, and a compact composer tasks popover.
- **Browser Pro UX & Instant Dark Startup**: Added instant dark startup windowing, fluid resize handling, Pro embedded browser chrome, and faster CDP actuation control.
- **Dual-Channel Public Release & Template CDN Pipeline**: Added `--channel local|public` support (`scripts/release-channel.mjs`) with temporary non-mutating Tauri `--config` HTTPS overrides and minisign base64 `.sig` verification, plus `npm run templates:export-cdn` (`scripts/templates/export-cdn-bundle.mjs`) generating verified catalogs, SHA-256 `manifest.json`, and Cloudflare Pages `_headers`.

### Changed
- **Top-Bar Popovers Overhaul & Settings Consolidation**: Standardized expanded top-bar popovers with semantic Kite Studio CSS tokens, zero-emoji native SVG iconography, and `SelectMenu` controls (`AutoSwitchConfirmCard`); pruned orphaned `AboutTab` and `TelemetryTab` Dead UI while preserving active `RemoteTab` and `SubagentsTab`, fixed legacy `remote`/`about`/`telemetry` redirects, and polished progressive `ChangelogTab` pagination.
- **Full `kite-ctx` Runtime Adoption**: Routed Swarm posts/wakeups and non-browser thread tool payloads through `cmd_filters`/`SmartCrusher` + `<<ccr:HASH>>` spillover with real `kv_sessions` prefix hits, unblocked shared Project Memory for workspace-bound autonomous agent profiles, and migrated `android_qa.rs` and `browser_cdp.rs` onto `shared_context_engine()`.

### Fixed
- **3+ Minute Voice Transcription Truncation & Tail Latency**: Added rolling finalized-audio compaction and segment bounds for long streaming STT sessions to prevent 3+ minute truncation and tail latency spikes across desktop and remote voice pipelines.
- **Core Daemon, SQLite Contention & Orchestration Stability**: Resolved `mcp_http` hub blockers, SQLite audit contention, `ORCH-E2E-01` isolation failures, stale `any_signal` returns on sequential `kite_subagent_wait(children="any")` calls, and stale locale/policy/hub test assertions.

---

## [0.1.118] - 2026-12-08

> Global Full-Access Agent & Routine Defaults + Approval Gate Fix

### Added
- Add global defaultAccessMode setting (default fullAccess) in Settings -> Subagents with one-click propagation to existing agents, routines, and idle threads plus EN/ES localization

### Changed
- Default new agents, curated agent templates, and routines to fullAccess, remove forced readOnly locks on look_around and commit_safety routines while preserving commit_safety isolation and commit policies, and propagate agent defaultMode changes to child routines

### Fixed
- Add idempotent one-time SQLite migration (migrate_agents_routines_full_access_v1) to upgrade existing readOnly agents, routines, and idle threads to fullAccess and clear stale waiting_approval runs
- Eliminate false-positive read-only shell pipeline and fullAccess routine approval stalls across sensitive_guard and pipeline runtime while keeping hard safety vetos enforced

### Security
- Harden sensitive_guard shell inspection against flag/redirection .env reads, compound subexpression bypasses, and Windows backslash or PowerShell call-operator git.exe dangerous commands

---

## [0.1.116] - 2026-12-08

> Agent Transcript Hygiene, 3-Up Proposals & Clean Routine Toasts

### Changed
- Display up to 3 proactive proposals inline in AgentProactiveBriefing and route 4 or more proposals directly to the side Control Panel

### Fixed
- Strip single-line and multi-line :::suggestion and kite-agent-offer protocol directives from rendered chat messages
- Protect routine threads from auto-title overwrite, reject directive/markdown title noise, and self-heal corrupted :::suggestion routine tab titles
- Sanitize and clamp routine and agent notification bodies so toasts show concise plain-text summaries instead of full raw markdown

---

## [0.1.115] - 2026-12-08

> Shared Project Memory, ODD Roadmap Engine, Proactive Product Owner & Roadmap Mod

### Added
- Add native kite-ctx SQLite v6 Project Memory & Knowledge Graph with FTS5 search, topic_key revision history, relation tracking, secret scrubbing, and read-only external SQLite import
- Introduce two-layer memory separation keeping per-agent SOUL/MEMORY role-isolated while syncing workspace ODDs once into shared Project Memory and thread prompts
- Add canonical ODD lifecycle headers (active, completed, superseded, parked), reverse superseded_by links, stale signal suppression, and living odd/ROADMAP.md workspace engine
- Add repo-agnostic proactive Product Owner template with product-roadmap-steward skill, workspace-scoped on_session_open pulse, and 6h look_around concordance routine
- Add official Project Roadmap Region Mod with Roadmap and Memoria Base tabs, responsive KPI layout, graph detail inspection, and ODD Tracker Archivados lifecycle filter
- Extend kite_tasks with project and odd_path support and add kite_memory target project MCP and kite agent memory CLI parity

### Fixed
- Enforce strict per-project ownership, read-only tool and role boundaries, odd_path traversal protection, atomic schema v6 migrations, and duplicate key safety in ODD Tracker

---

## [0.1.114] - 2026-12-08

> Proactive Agents v3, Templates & Voice Context

### Added
- Add universal 3-level Proactive Posture (On Demand, Proactive, Autonomous) with Proactive Initiative Contract and profile/control-panel switchers
- Add Proactive template category first with 4 repo-agnostic templates, multi-section Souls, and opt-in starter routine activation
- Unify Voice Mode & Argos context with Autonomous Agents via idempotent sync_voice_turn_to_thread, stub thread hydration, get_agent_voice_context, and Agent Chat Voice Mode parity

### Fixed
- Isolate desktop active mic calls from mobile Voice Realtime RPCs and preserve stopSession interim transcripts and call receipts
- Fix Safe Background routine precheckExpect inversion, guarded working-tree daily commits, on_session_open startup cooldown, warm mind deltas, and durable child proposal approvals
- Fix RoutineEditorDrawer SelectMenu labels, voice tab close-button padding, compact 960x680 voice footer clearance, and Settings selector width truncation

---

## [0.1.113] - 2026-12-07

> Approvals UI Overhaul, Explicit Unread Persistence, Rust Crate Modularization & Smaller Releases

### Added
- Wave 1 Rust Workspace Modularization: Extracted five standalone pure-Rust crates (`kite-vt`, `kite-templates`, `kite-native-agent`, `kite-browser-core`, `kite-cli-core`) to isolate native subsystems and accelerate incremental Cargo builds and tests.

### Changed
- Approvals UI Overhaul & Lateral Agent Control Hub: Redesigned thread and Agent approvals with dual inline/docked placement, recessed flush composer geometry, split Allow scope menu, floating capsule minimized briefing bar, editorial proposal cards, bespoke AgentControlPanel tabs and detail views, and removed the Teammate Inbox strip from Agent chats.
- Build, Bundle & Release Pipeline Optimization: Compressed bundled wallpapers and installer payload, optimized `release:fast` incremental checks and artifact pruning, and synchronized companion `kite.exe` updates on local feed publishes.

### Fixed
- Explicit Unread Green-Dot Persistence: Stopped passive unread clearing when a turn settles inside the active thread or on window focus and visibility changes, so unread completion dots remain lit until explicitly clicked, switched, or resumed with a new prompt.

---

## [0.1.112] - 2026-12-07

> ChangedFilesCard Subagent Aggregation, Proactive Agents v2, and Voice Simplification

### Added
- Proactive Agents v2 — Continuous Learning, Safe Background Presets & Approval Dots: Add structured per-agent `learned.json` ODD and prompt learning with the `Learned` memory panel and Overview summary, three `safe_background` worktree presets (Commit Security Audit, Reference Cleanup, Daily Safe Commits) with deterministic hygiene/secret guardrails, and mandatory `Needs You` approval dots before edits touch Swarm, Chat, or protected zones.
- Argos Hands-Free Proactive Agent & Campaign Control: Extend live work radar, `peek_work_status`, and `resolve_proactive_item` across Cascaded and Realtime Voice Mode to inspect and act on Look-Around suggestions, Needs You decisions, and Evolution Campaign proposals with ambiguity and confirmation guards.

### Changed
- Simplified Voice Mode Bar & Live Subagent Parity: Replace stacked call bars, orb, and glow rings with a unified `VoiceModeFooterBar` and idle-clean `VoiceTeleprompterDock`, while projecting live `SubagentActivityCard` and `SubagentGroupRow` items inside Voice Mode timelines.

### Fixed
- Current-Turn Subagent Changed-Files Aggregation (`ChangedFilesCard`): Aggregate file edits across the main thread and current-turn subagents, swarm workers, worktrees, and nested child subagents across Threads and Agents views, preserving per-file diff stats (`SubagentChangedFilesSummary.files`), normalizing `.kite/worktrees/` paths, and maintaining focused Diffs navigation.

---

## [0.1.111] - 2026-12-07

> Swarm ACP Sharding Fix, Rust Workspace Crates & Monolith Test Guardrails

### Added
- Pure-Rust Workspace Crate Extraction (`kite-exec`, `kite-acp`, `kite-show`, `kite-tickets`): Extracted four standalone pure-Rust subsystems into workspace crates with test-isolated storage and MCP shims, eliminating eight duplicate `#[path]` module compilations from the companion `kite` CLI binary.

### Changed
- Rust Dev/Test Guardrails & Quality Gate Crate Routing: Configured `[profile.dev] codegen-units = 32`, reinforced agent role and workflow guardrails against unfiltered monolith workspace test runs, and upgraded `verify-gate` to route `src-tauri/crates/*` changes directly to fast `cargo test -p <crate>` checks.

### Fixed
- Swarm ACP Daemon Sharding & RAM Savings: Scrubbed `KITE_SUBAGENT_ROLE`, `KITE_SWARM_MEMBER`, and `KITE_ROLE` from shared ACP daemon environments and pool fingerprints while preserving per-session HTTP MCP headers (`X-Kite-Role`, `X-Kite-Swarm-Member`), allowing same-tier Swarm workers to multiplex onto shared ACP shards instead of spawning one daemon per worker.

---

## [0.1.110] - 2026-12-06

> UI Engine 121-Layouts/s Fix, RAM/GPU Cuts & Session-Scoped RightDock

### Changed
- UI Engine Main-Thread CPU Fix (LayoutCount -100%): Replaced Blink main-thread SVG `transform-box: fill-box` infinite animations in `AgentStatusIndicator`, `agent-presence`, `theme-visuals`, and `swarm-pack-territory` with GPU-composited HTML `<span>` / opacity-only animations, dropping 4s CDP `LayoutCount` from `484` to `0` (`-100%`), `TaskDuration` by `-86.7%`, and Main-Thread C++ burn by `14.4x`, backed by a new blocking `no-svg-fillbox-infinite-transform` design lint rule.
- Session-Scoped RightDock `All Threads` & `Sub-agents`: Added an in-memory per-boot session tracker (`sessionThreadActivity`) so RightDock `All Threads` defaults to `This session` (starting cleanly empty after an app or PC restart and listing only live runs, threads created this session, or historical threads explicitly opened/continued this session, with an optional `All history` toggle).
- Chat Streaming Re-Render & Layout Stability: Fixed `turnPolling` empty-events backoff, guarded `reconcileThread` `notifyThreadsChanged()` on no-op snapshots, memoized `ThreadGrid` and `ThreadTurnRail` with stable per-pane callbacks and bottom-pinned fast paths, unified `TurnActivityStatus` onto a single shared 1s ticker, and removed per-commit `clientHeight` layout reads in `useTranscriptMotion`.
- Frontend RAM & GPU Footprint Cuts: Added bounded LRU dehydration (`MAX_HYDRATED_THREADS_IN_MEMORY = 8`) for `threadsMap`, removed residual always-visible `backdrop-filter: blur(...)` surfaces in Show and Argos overlays, dropped `will-change` from infinite pulses, capped Terminal Canvas DPR at `<= 2`, and shortened idle `DiffWorkerPoolProvider` worker disposal from `60s` to `5s`.

---

## [0.1.109] - 2026-12-06

> Multi-Agent Build/Test Acceleration & UI Main-Thread Optimization

### Changed
- Multi-Agent Worktree Sharing & Resource Caps: Provisioned Swarm and Campaign worktrees now create safe `node_modules` junctions (with reparse-point-only cleanup), share a canonical `CARGO_TARGET_DIR`, apply `.cargo/config.toml` (`build.jobs = 6`), and cap child worker parallelism (`CARGO_BUILD_JOBS`, `RAYON_NUM_THREADS`, `VITEST_MAX_WORKERS`, `NODE_OPTIONS`).
- Cross-Worktree Context Cache & Heavy-Check Serialization: `kite-ctx` now normalizes workspace cache roots via `--git-common-dir` while preserving exact per-worktree dirty fingerprints, caps Swarm default check concurrency to 2, and serializes heavy build/test commands across processes via a panic-safe RAII lock.
- Faster Frontend Tests, Builds & Quality Gate: Vitest now honors `VITEST_MAX_WORKERS` and runs verified pure-Node `.test.ts` suites without `jsdom` or DOM setup (cutting pure TS test runs by up to 9.4x), Tailwind skips `*.test.*` files during builds, TypeScript uses incremental `.kite/cache/tsconfig.tsbuildinfo` (3.2x faster warm checks), and `verify-gate.mjs` targets changed files via `vitest related --run` with conditional `tsc`/Rust module filters.
- UI Engine Main-Thread & GPU CPU Reduction: Paused `PackRigCanvas` rAF loops on idle/waiting members, paced low-FPS rigs with `setTimeout` instead of every vsync, lowered small-canvas resampling overhead (`<= 96px`), replaced main-thread SMIL `<animateMotion>` loops in Swarm views with compositor-only CSS paused on minimize, tuned smooth streaming cadence (`33ms` / `2,500` chars), and suppressed no-op 4s `liveChatRunsStore` broadcasts.

---

## [0.1.108] - 2026-12-06

> External MCP Pooling, Dev Isolation & UI Engine Runtime Optimization

### Added
- enable default-on multi-path external stdio MCP pooling via SharedStdioMcpHub and transparent kite mcp-proxy CLI bridge with Slim-tier zero-spawn and standalone Windows shim fallback
- add mechanical no-noncompositor-infinite-animation lint rule to verify:design preventing CSS repaint regressions

### Changed
- pre-render blurred StageBackdrop wallpapers via downscaled offscreen LRU canvas cache and throttle background/minimized thread polling with PackRigCanvas minimized pause
- add periodic idle thread dehydration in background reaper to lower steady Rust host memory footprint

### Fixed
- route GUI plugin MCP calls through detached daemon HTTP Hub, deduplicate ACP session mcpServers, isolate Debug builds from global configs, attribute ACP MCP processes in Resource Monitor, and eliminate non-compositor infinite CSS animations

---

## [0.1.107] - 2026-12-06

> Antigravity ACP Scaling & Kite-Ctx Multi-Agent Expansion

### Added
- share Antigravity ACP daemons reliably across parallel subagents, roles, and workspaces via sharded pools and Slim customization tier
- activate default-on loopback MCP HTTP Hub with cross-process daemon sync and per-session ACP header injection
- expand kite-ctx with cross-session ReadCache safety, workspace-fingerprinted tool_cache, external MCP proxy pooling, and unified PreToolUse hooks

### Changed
- perf: add lock-free SessionManager polling, config RPC pipelining, Condvar event-driven turn pump, single-pass frame parsing, incremental catchup, and async SQLite flush

### Fixed
- enforce fail-closed agent Places and authorized roots across multiplexed MCP calls and PreToolUse write hooks

---

## [0.1.106] - 2026-12-05

> Swarm nativo + cross-provider y Plataforma de Layouts y Mods v2

### Added
- Integración de Swarm nativo de Antigravity en threads con detección automática del panel swarm/swarm_board en RightDock, shim ESM de sidecar_sdk sin dependencia de Antigravity Desktop y sincronización de tema, hilo activo y apertura de archivos/workers
- Paridad cross-provider de Kite Swarm con /swarm en todos los proveedores (/kite-swarm en Antigravity), sharding n/tasks, roles de sistema narrator y monitor, y tablero RightDock de 5 pestañas (Overview sandboxed, Board Feed con búsqueda/filtros/canales/no leídos, Roster agrupado, Activity Graph con replay y exportación GIF89a, y Raw)
- Plataforma de Layouts y Mods v2 con shell estructural de 5 regiones (side-dock con split y bottom-drawer), modos icon-rail y triage-inbox, vista previa no oclusiva (Preview Pill HUD) y dos nuevos layouts oficiales (code-cockpit y swarm-deck)
- Seis nuevos Mods oficiales multi-región (approvals-triage, git-worktree-pulse, swarm-mini-tree, quality-gate-pulse, context-cost-meter y local-ports-watcher) con suscripción perezosa por slices y persistencia dedicada en mods/state.json

### Changed
- Precedencia automática entre herramientas nativas de swarm y kite-dispatch en threads de Antigravity, y ordenamiento working-first con reordenación manual en la barra lateral de threads

### Fixed
- Confinamiento de swarm_id contra path traversal, validación de esquema y preservación de la última vista válida ante view.json/view.html inválidos o mayores a 64 KB, y refresco en vivo de alertas systemAttention

---

## [0.1.105] - 2026-12-04

> Galería de Layouts y Mods, ODD Tracker y Mods interactivos instalables

### Added
- Galería unificada de Layouts estructurales y Region Mods en Configuración -> Personalización con instalación verificada por SHA-256
- Nuevo Region Mod oficial ODD Tracker para visualizar specs ODD, ratios T# completadas/pendientes y handoff de continuación al hilo activo
- Cuatro Mods interactivos opcionales e instalables bajo demanda (Focus Timer, Scratchpad, Bomb Sprint y KiteVerse) con carga React.lazy y proyecciones en barra lateral y barra de estado

### Changed
- Eliminadas las mini-apps built-in del menú New tab y la sección Estructura y componentes por área de Personalización, dejando el entorno base limpio por defecto

### Fixed
- Corregido el colapso horizontal en paneles sobre PanelShell dentro del RightDock y el scroll automático de pestañas activas en la barra superior
- Corregida la serialización Rust Option::None/null en manifiestos de Mods instalados para garantizar validación consistente entre backend y frontend

---

## [0.1.104] - 2026-12-03

> Títulos semánticos y búsqueda full-text en conversaciones

### Added
- Títulos semánticos automáticos en segundo plano usando Gemini 4 Hydrogen (low) con fallback heurístico mejorado ES/EN y actualización en vivo sin recargar
- Búsqueda full-text persistente con SQLite FTS5 sobre todas las conversaciones (incluidos threads antiguos deshidratados), insensible a acentos y con extracto resaltado en sidebar y rail
- Regenerate title ahora genera títulos semánticos reales respetando siempre los renombrados manuales del usuario

### Changed
- Al hacer click en un resultado que coincide dentro del cuerpo del chat, abre el thread y salta al mensaje coincidente

### Fixed
- Corregido test de snapshot desfasado en chat::recipe respecto a Operating Context Rule

---

## [0.1.103] - 2026-12-01

> Agents Workspace Hub, Templates y visibilidad de agentes en sidebar

### Added
- Nuevo Agents Workspace Hub accesible desde la sidebar de Thread con pestañas My Agents, Templates y Environment
- Controles persistentes para pinear, ocultar y alternar la sidebar entre Auto (Top 3) y Pinned Only, incluyendo menú contextual Hide from Sidebar
- Galería de Templates embebida con instalación en 1 clic, Blank Agent y Customize in Editor precargado

### Changed
- Panel Environment con diagnóstico e instalación de engines CLI y accesos directos a Subagent Stack & Models, Group Rooms y Routines

---

## [0.1.102] - 2026-12-01

> Unificacion de Thread + Agentes en sidebar y nuevo switcher Code | Thread

### Added
- Banda fija de Agentes (top 3 prioritarios, desborde +N more y Group Rooms) integrada en la sidebar de Thread con filas destacadas de 38px y avatares de 26px

### Changed
- Simplificacion de la barra superior a dos modos (Code | Thread) con acceso unificado a Agentes y Routines desde Thread
- Nuevo switcher superior simetrico y centrado al pixel con diferenciacion de color por modo (azul/cian para Code y violeta para Thread), icono de matriz de 4 puntos para Thread y animacion de transicion mejorada

---

## [0.1.101] - 2026-12-01

> Mejoras en Agents Hub, Argos Voice Mode y Workbench

### Added
- Agents Hub, grupos de agentes, plantillas y control en vivo
- Mejoras en Argos Voice Mode, pipeline de audio y kite-ctx
- Split de threads, Code Workbench y soporte ACP/stream

---

## [0.1.100] - 2026-11-30

> Mejoras en Voice Mode, VAD adaptativo y control de subagentes

### Added
- VAD adaptativo, mejoras en transcripcion de voz (VoiceTranscriptPane) y seccion de latencia de Argos
- Mejoras en acciones de lanzamiento de threads y control/dispatch de subagentes desde Argos

### Changed
- Ajustes de credenciales, RPC remoto y sincronizacion de audio/configuracion de voz

### Fixed
- Correcciones en precalentamiento, fallback de ElevenLabs Realtime y manejo de fallos del operador

---

## [0.1.99] - 2026-11-29

> Split de Threads, confiabilidad de voz de Argos y mejoras en subagentes

### Added
- Division de paneles en Threads (ThreadSplitPickerPane y tree split) con navegacion por teclado
- Confiabilidad de voz de Argos, audio ducking por aplicacion y mejoras en captura de audio nativa

### Changed
- Refinamientos en la vista de subagentes, grafo de actividad Swarm y estilos del chat

### Fixed
- Correcciones en precalentamiento de sesion de voz, fallback de TTS y monitoreo de turnos

---

## [0.1.98] - 2026-11-28

> Argos Live Awareness, Voice Mode y mejoras en la plataforma de agentes

### Added
- Radar de trabajo en vivo para Argos (peek_work_status) con contexto en tiempo real de agentes, subagentes y threads
- Busqueda rapida difusa de threads (search_threads) y acoplamiento completo con Voice Mode

### Changed
- Mejoras en el shell unificado, workbench de codigo, barra lateral Pro y controles de esfuerzo Planner/Executor

### Fixed
- Correcciones de estabilidad en plataforma de agentes v4, alertas de cuota sin repeticion y watchdog de turnos

---

## [0.1.97] - 2026-11-28

> Ghosty definitivo, avatares reactivos y color personalizable

### Added
- Nueva mascota definitiva Ghosty con 8 ediciones modulares (Clasico, Mago, Astronauta, Royal, Dev, Chef, Explorador y Celestial), seguimiento suave del cursor y selector de color propio en Configuracion -> Personalizacion (color del tema, 7 presets y picker hex)
- Avatares reactivos de agentes con seguimiento del cursor, 4 auras redisenadas (Halo, Orbita 3D, Chispas y Radar), accesorios opcionales, vista previa interactiva en vivo y presencia individual por agente en Agent Chat

### Changed
- Reemplazo de la marca de agua de portada por una trama arquitectonica sutil CSS-only y consolidacion del layout fusionado con divisores hairline y barra lateral redimensionable

### Fixed
- Mejoras de estabilidad en la plataforma de agentes v4, alertas de cuota sin repeticion, ordenamiento del roster de subagentes y limpieza automatica de artefactos obsoletos de compilacion

---

## [0.1.96] - 2026-11-28

> Browser agentico, estabilidad de subagentes y sesiones ACP reanudadas

### Added
- Motor de browser agentico integrado in-process con WebView2 CDP, multiples pestanas por agente, herramienta MCP kite_browser, CLI kite browser, rol browser y cache semantico kite-ctx v3

### Fixed
- Bloqueo de replay de historial y notificaciones huerfanas al reanudar sesiones ACP (antigravity_acp, grok_pool y grok) para evitar respuestas previas duplicadas debajo del prompt en Agents y Threads
- Normalizacion de nombres de herramientas ACP en subagentes/fallback, manejo silencioso de timeouts parciales en wait, alineacion de conteo MCP (13 herramientas), limite <2KB en reglas dispatch y carga lazy en AgentsView

---

## [0.1.95] - 2026-11-27

> Runtime extensible de plugins, arranque lazy de sidecars y diagnostico de fallos

### Added
- Runtime extensible de plugins con soporte de manifiestos multi-formato, instalacion desde carpeta local, repositorio Git o archivo .zip, catalogo configurable por feeds, paneles Web UI de sidecars en RightDock, enlaces clicables sidecar:// en chat, integracion MCP/skills/reglas/perfiles de agente, MCP Apps sandboxeadas (ui://), hooks nativos de ciclo de vida y sidecars programados por cron.

### Changed
- Arranque bajo demanda (lazy) por defecto para sidecars Web UI (autoStartUiSidecars en false), inicializacion diferida del proxy loopback (2 workers Tokio solo cuando un sidecar esta activo), consulta diferida de MCP Apps al abrir el menu New tab y detencion automatica del sidecar al cerrar su ultima pestana en RightDock para reducir el consumo base de RAM.

### Fixed
- Persistencia de panics fatales en crash.log tambien en builds release y mejora del script update-and-launch.ps1 para limpiar bloqueos de WebView2 y lanzar la aplicacion en el escritorio interactivo del usuario.

---

## [0.1.94] - 2026-11-26

> Correccion de permisos ACP y cambio rapido entre modos

### Changed
- Reduccion drastica de latencia al cambiar entre Agent, Code y Thread mediante aislamiento con React.memo, callbacks estabilizados, carga diferida de subtabs y perfil/mente en AgentsView, fast-path sin reflow en ChatComposer, cache TTL en listConnections, cortocircuito en capas ocultas de useTranscriptMotion y agrupamiento memoizado en ThreadRoster.

### Fixed
- Correccion del flujo de permisos ACP (session/request_permission con params.toolCall, preservacion del tipo de id JSON-RPC, normalizacion camelCase/optionId y alcance de aprobacion por sesion) para evitar rechazos silenciosos en modo acceptEdits.
- Soporte para frames usage_update (used/size), preservacion de result.usage y stopReason en el adaptador persistente, y deduplicacion del fallback de transcript frente a llamadas call_* ya recibidas por ACP.

---

## [0.1.93] - 2026-11-26

> Optimizacion integral de RAM, daemons multiplexados, Hub MCP y Fast Lane nativo

### Added
- Motor Fast Lane nativo en Rust para API Keys oficiales y gateway OpenCode Go con herramientas de workspace sandboxeadas, cliente MCP HTTP/stdio, compactacion en 2 etapas y telemetria en tiempo real.
- Pools multiplexados compartidos para daemons persistentes (Antigravity ACP, OpenCode server y Grok ACP), Hub MCP HTTP/Stdio centralizado en kite-core, ProcessGovernor FIFO (limite configurable 1-8) y cierre inmediato de subagentes efimeros.

### Changed
- Reduccion del consumo base de RAM en Rust (-84% Private Bytes en pruebas aisladas) mediante stubs lazy de hilos (LRU de 8), aislamiento SQLite del daemon, compactacion unica de bloat legado, code-splitting de arranque (780 kB) y ventana inicial de 48 filas en AgentChatShell.

### Fixed
- Eliminacion de fugas de referencias LRU en chat, liberacion de workers de diff y canvas de terminal ocultos con tope DPR 1.5, cierre de WebViews secundarios por workspace inactivo y limpieza de listeners/timers en segundo plano.

---

## [0.1.92] - 2026-11-26

> Correcciones en Automated Routines y navegación de modos

### Fixed
- Botón Back, Escape y cambio de modo desde Automated Routines a Agent/Code/Thread, con estado activo en el sidebar.
- Migración automática del ID legacy de la rutina inicial a UUID válido para pausar/reanudar sin errores ni mensajes [object Object].
- Barra de filtros y Actionable only alineados sin solapamientos, acciones del footer visibles, eliminación de '+ +' en New routine y SelectMenu en editor de rutinas.

---

## [0.1.91] - 2026-11-26

> Modo Agent simplificado, aislamiento estricto con Thread y translucidez uniforme

### Changed
- Modo Agent en 2 filas limpias: se ocultó la barra de módulos durante el chat detrás del botón `Edit` (`Back to chat` para volver), se eliminó el switch `Chat | Terminal` en agentes conversacionales y se movieron `Open in Thread` y `Auto` al riel de pestañas.
- La tira `Teammate inbox` solo se muestra cuando el agente tiene mensajes reales o errores de carga, liberando espacio vertical en chats activos.
- Translucidez uniforme en Agent (`backdrop-filter: none` sobre `StageBackdrop`) para alinear la apariencia vidrio con los modos `Code` y `Thread`.

### Fixed
- Aislamiento estricto entre `Agent` y `Thread`: enviar mensajes o abrir nuevos chats de agente permanece en modo `Agent`, evita mutar `save_thread_grid` y bloquea la adopción silenciosa de `profileId` ajeno tanto en frontend como en backend SQLite (`load_thread` y `load_agent_chat_thread`).
- Corrección visual de los botones `Open in Thread` y `Routines` (sin restricción cuadrada fija) y limpieza de encabezados de contrato Markdown (`## Job`, `## Sources`, etc.) en el subtítulo del sidebar.

---

## [0.1.90] - 2026-11-26

> Plataforma Agents v3 funcional y especialistas Ship Guard y Discovery Architect

### Added
- Skills vinculables desde .agents/skills/ y raíces globales con gating de requisitos (requires), flags manual-only/context: fork y captura directa desde chats.
- Nuevo comando kite_thread launch para abrir Threads de primer nivel (con worktree y orquestador) desde un agente, menciones @agente en Thread mode y tabs visibles en Agents.
- Broker interactivo de aprobaciones con botón Always allow, hooks deterministas PreToolUse con bloqueo exit 2 (políticas y verificación clean-room) y Readiness Score de 8 pilares.
- Skill manual pre-push-cleanroom-gate y plantillas especializadas Ship Guard y Discovery Architect sobre Antigravity con instalación idempotente.

### Fixed
- Playbooks reales sin stub de Antigravity (espera de cierre, waves paralelas y worktrees), triggers de eventos y quiet ticks HEARTBEAT_OK en Routines, y ejecución .cmd en Windows para AutoPilot.

---

## [0.1.89] - 2026-11-25

> Asistente Argos: persistencia confiable del proveedor y limpieza automática de caché

### Fixed
- Limpieza automática no destructiva de cachés heredadas de hilos en `localStorage` (`>200 KB` al iniciar y recuperación progresiva en 3 fases ante `QuotaExceededError`) sin afectar configuraciones, temas, favoritos ni credenciales.
- Persistencia desacoplada entre `localStorage`, la bóveda SQLite (`operator_settings_json` con `updatedAtMs` monotónico y guardia contra condiciones de carrera) y eventos en vivo, evitando que cambiar el proveedor a Antigravity (`gemini-4-hydrogen-low`) vuelva a OpenCode.

### Changed
- Indicador completo de proveedor y modelo activo en la tarjeta superior de Ajustes del asistente (`Antigravity · <modelo>`, `Grok · <modelo>` y `Local · Heurístico`).

---

## [0.1.88] - 2026-11-25

> Modo de voz: errores claros de proveedor, dictado en vivo estable y teleprompter sin parpadeos

### Fixed
- Avisos claros cuando el proveedor del asistente rechaza una solicitud por permisos o suscripción (HTTP 401/403), preservando el detalle sin descartarlo por incluir URLs y alineando la migración del vault hacia gemini-4-hydrogen-low.
- Transcripción en vivo más fluida y sin reescrituras hacia atrás mediante normalización por palabra, estabilizador monótono de prefijo (LiveTranscriptStabilizer), prioridad estricta de streaming STT frente a WebSpeech/rolling WAV y scroll automático inferior en el compositor.
- Estabilización con histéresis en el panel superior del teleprompter para eliminar los cambios rápidos al iniciar la sesión de voz y mantener el indicador estable en Argos.

---

## [0.1.86] - 2026-11-25

> Modo de voz: escenario atmosférico, teleprompter editorial y transcripción en vivo

### Added
- Rediseño visual del Modo de Voz con escenario atmosférico en todo el panel, orbe cinético con retícula orbital, cinta acústica reactiva (VoiceWaveRibbon), teleprompter traslúcido editorial con karaoke y cápsula de entrada con haz de borde animado.

### Fixed
- Corregida la transcripción en vivo del usuario en modos Cascaded y Realtime: resolución de IDs de micrófono WebView2 a nombres WASAPI, VAD nativo más sensible (0.008 RMS) y previews cloud continuos mediante captura WAV no destructiva (voice_audio_snapshot_wav).
- Acumulación incremental de deltas de transcripción en Realtime (xAI, OpenAI y Gemini Live), aislamiento de eventos input_audio_transcription fuera de la respuesta del agente y visibilidad continua del texto del usuario (live-user-echo) y estado "Transcribiendo tu voz" en el teleprompter.

---

## [0.1.85] - 2026-11-25

> Personalización: selector de color integrado, figuras reactivas y fondos 2K

### Added
- Rediseñadas las 6 figuras de portada y la marca de agua con animaciones de saludo al abrir chat, reacciones al interactuar, seguimiento sutil del puntero y estado atento al escribir, respetando movimiento reducido y ventana minimizada.
- Renovados los fondos de escenario y atmósfera en 2K: nuevos Crepúsculo Alpino invernal, Horizonte de Eventos, Claro de Luna sobre océano abierto, Tokio Sakura, Pradera Celeste, Nebulosa Astral y Bosque de Niebla, conservando Horizonte Solar y Aurora Boreal.

### Changed
- Migrados los selectores tipográficos de Personalización al componente unificado SelectMenu y actualizadas las descripciones y miniaturas de la galería de escenarios.

### Fixed
- Reemplazado el selector de color nativo en Personalización por un popover integrado (ColorPickerPopover) con paleta, código hexadecimal y sincronización en vivo del indicador de actividad de agentes en cabeceras, turnos y enjambres.

---

## [0.1.84] - 2026-11-25

> Motor de contexto kite-ctx v0.2, búsqueda FTS5/BM25 y monitor renovado

### Added
- Contabilidad neta real en kite-ctx v0.2.0 (ahorro bruto menos recuperaciones CCR, excluyendo hits falsos de caché) y búsqueda indexada FTS5/BM25 por fragmentos con límite de 16K caracteres.
- Caché de comandos inmutables en git (tool_cache aislado por directorio y worktree), congelación KV por lotes en el historial de hilos (assemble_thread_context) y auditor estático Turn-0 (kite ctx audit --fix).
- Monitor de Contexto renovado en el popover de recursos con desglose neto/bruto, grilla de salud del motor (Caché real, KV Prefix Hits, CCR FTS5 y Tool Cache), tarjeta de Auditoría Turn-0 e IPC refresh_context_monitor.

### Changed
- Hooks fail-open de Windows optimizados con fast-path directo al binario en AppData (Kite Code/bin/kite.exe), apertura SQLite acelerada con PRAGMA user_version = 2 y caché de escaneos del host de 30s.

### Fixed
- Corregida fuga de stderr/Error en vitest con código de salida 0, truncamiento con preservación de errores finales en build/playwright/docker, seguridad UTF-8 en reescritura 2>&1 y exclusión de comandos gh/docker interactivos o streaming.

---

## [0.1.83] - 2026-11-25

> Modo de voz inmersivo, teleprompter sincronizado y arquitectura Talker multi-proveedor

### Added
- Anillo concéntrico y resplandor ambiental WebGL reactivo al volumen de voz y paleta activa en el compositor.
- Teleprompter acoplado con efecto vidrio esmerilado, animación de entrada/salida, karaoke sincronizado por audio a 60 fps y selector de velocidad 0.75x a 2.0x.
- Adaptadores Speech-to-Speech multi-proveedor en Rust (xAI Realtime, Google Gemini Live y OpenAI Realtime) con delegación asíncrona al Thinker y fallback automático a modo cascada.
- Auto-pausa configurable por inactividad para proteger cuota de audio, vaciado de silencio en mute y telemetría de segundos de stream.
- Tarjeta post-llamada con resumen asíncrono en español, visor completo de transcripción en RightDock y selector de 9 voces con paletas de color.

### Fixed
- Eliminados avisos falsos de silencio en modo voz continuo y corregido el montaje diferido de RightDock al abrir transcripciones.

---

## [0.1.82] - 2026-11-25

> Correccion de escucha nativa WASAPI, VAD adaptativo y barge-in en Argos

### Added
- Conectado el streaming STT nativo en Rust (voice:stt-partial y voice:stt-final) con pre-roll de 400 ms y fallback automatico a WAV.

### Fixed
- Corregida la deteccion de voz (VAD), endpointing automatico por silencio y transcripcion en el motor de captura nativa Rust WASAPI (cpal).
- Restaurado el barge-in acustico continuo con captura WASAPI persistente entre turnos, control de mute nativo y audio ducking.

---

## [0.1.81] - 2026-11-25

> Mejoras de contraste, bordes, uniformidad visual y barra superior translucida

### Changed
- Jerarquia de bordes y contraste renovada (--glass-border, --glass-card-border, --glass-inner-border, --glass-field-bg) con calibracion dedicada en modales y modo claro/oscuro.
- Selector superior Agent | Code | Thread adaptado al patron translucido consciente de tema y modo vidrio preservando su geometria y animacion.
- Diseno unificado entre Configuraciones, Plugins, Rutinas (con modo embebido) y vistas secundarias eliminando dobles marcos, alturas/radios arbitrarios y colores fijos de modo oscuro.

### Fixed
- Preservada la elevacion de superficies (--pane, --composer, --menu-plate) y --accent-fill solido en packs de temas, corregidos textos de error (--danger-ink) y el token --warning-text en Changelog.

---

## [0.1.80] - 2026-11-25

> Voice Mode v2 nativo y Realtime, Argos Assistant v2 y Agentes Autonomos v2

### Added
- Motor de voz v2 de baja latencia: split inmutable de cache KV (messages[0]), poda dinamica de herramientas por intencion, routing hibrido L0/L1/L2, pre-captura especulativa y HUD de latencia TTFA/cache en Ajustes.
- Streaming TTS persistente por WebSocket (stream-input) con fallback automatico y barge-in atomico menor a 50 ms, captura nativa Rust WASAPI (cpal) con STT offline local (Whisper/Parakeet) y modo opcional full-duplex Realtime 24 kHz.
- Configuracion unificada de Audio, Voz y Dictado con recibos persistentes post-llamada (voice-calls/*.json) e historial desplegable en Ajustes de Argos.
- Argos Assistant v2 con alcance total sobre el workspace: manage_tasks, control_subagent, coordinate_swarm, manage_routines, manage_memory, read_diff, run_check y navigate_view, planes consultivos multipaso y atajo global del sistema operativo.
- Plataforma de Agentes Autonomos v2: AutoPilot con LLM multi-proveedor para hilos y terminales con Verification Gates, herramientas kite_tasks/kite_ctx/kite_diff con politicas por agente, Knowledge Packs bajo demanda, rutinas por eventos con historial SQLite, Playbooks multi-agente, auditoria de herramientas y bundles portables.

### Fixed
- Eliminada la doble narracion TTS al transmitir por cola de streaming, corregido el truncado de observaciones ReAct con sobres estructurados kite-ctx y ampliada la cobertura E2E de Voice Mode.

---

## [0.1.79] - 2026-11-22

> Argos: asistente de voz consultivo unificado, streaming STT, kite-ctx y Companion Bar

### Added
- Unificacion del asistente de voz bajo Argos (Opcion A): sesion continua compartida entre el Stage y Footer de Thread y Agent, la capsula flotante ArgosStrip en Code y la nueva barra global ArgosCompanionBar (Alt+Space).
- Cerebro consultivo multi-turno con herramientas rapidas de inspeccion (peek_changes, peek_runs, peek_agents, peek_files, recall_conversations), tarjeta interactiva ConsultativeDraftCard (Confirmar, Refinar, Cancelar) y ejecucion DAG paralela.
- Compresion de contexto de voz con kite-ctx (< 250 tokens), alineacion de cache KV sin marcas de tiempo relativas y handoffs comprimidos <<ccr:HASH>> para subagentes.
- Streaming STT por WebSocket con parciales palabra por palabra, deteccion de clausulas abiertas en espanol (1950 ms), ventana manos libres anti-eco (180 ms) y rampa de barge-in de 20 ms con truncado exacto a lo escuchado.

### Fixed
- Orden cronologico real de tarjetas de subagentes e items de voz en el timeline del hilo (createdAtUnixMs y completedAt), deduplicacion de recibos spawn_subagent y diagnostico WASAPI de privacidad de microfono en Windows.

---

## [0.1.78] - 2026-11-21

> SETH orquestador conversacional con retorno de subagentes y captura VAD sin silencio

### Added
- Orquestador conversacional SETH con hilo de voz anclado y subagentes exploradores en solo lectura (explore vs odd/execute), reservando launch_thread para pedidos explicitos de hilo aparte.
- Lazo cerrado de retorno de subagentes (subagentReturnWatcher): al terminar un subagente hijo lee su salida real via dispatch_read, guarda hallazgos y los narra por voz respetando VoiceTurnArbitrator y barge-in.
- Memoria viva rodante de sesion larga (WorkingContext) por hilo de voz con tema actual, decisiones acordadas, hallazgos de subagentes y compactacion automatica de turnos antiguos mas alla de la ventana de 8 turnos.
- Lectura real de resultados de subagentes e hilos en narrate_summary (incluyendo consultas como "como va el subagente" o "que encontro el explorador") y hallazgos visibles en el roster del proyecto.

### Fixed
- Compuerta de captura PCM por VAD en modo de voz continuo con pre-roll de 400 ms y recorte de silencio final a 250 ms para evitar acumular silencio en RAM y facturar tiempo vacio en STT.

---

## [0.1.77] - 2026-11-21

> Nuevos fondos cosmicos de escenario y mejora de Aurora Boreal

### Added
- Nuevos fondos de escenario cosmicos: Horizonte de Eventos (agujero negro con disco de acrecion luminoso) y Claro de Luna (luna sobre oceano nocturno estrellado).

### Changed
- Renovado el fondo Aurora Boreal con cintas organicas luminosas sobre fiordo nordico reflejado en el agua.

### Fixed
- Permitida la invocacion directa del generador de imagenes integrado en Thread Mode dentro del hook de subagentes.

---

## [0.1.76] - 2026-11-20

> Modo de voz SETH: barge-in real, streaming de baja latencia e inteligencia contextual

### Added
- Barge-in acustico real durante la narracion TTS con captura AudioWorklet persistente, buffer pre-roll de 400 ms, VAD adaptativo por piso de ruido y arbitraje de turnos sin solapamientos ni reinicios cada 8 segundos.
- Streaming HTTP nativo en Rust con cliente pooled keep-alive (proxy_operator_http_stream), streaming LLM a TTS por oraciones en turnos conversacionales y telemetria completa de latencia de voz (vad, stt, llm.first_token, tts.first_audio).
- Conciencia estricta del workspace activo (terminales, hilos, subagentes y agentes autonomos sin fugas entre proyectos), memoria episodica persistente por workspace y recuperacion temporal para consultas entre sesiones.
- Normalizador fonetico STT en espanol, polaridad mixta por clausula, matriz de superficies hilo/subagente/agente/terminal y desambiguacion activa con maximo una pregunta concreta antes de delegar.

### Fixed
- Prosodia hablada limpia sin UUIDs, rutas de disco, URLs ni muletillas de plantilla, identidad SETH conectada al planner y preservacion de metricas tokenCounts en trazas y runLedger.

---

## [0.1.75] - 2026-11-20

> Envio instantaneo en Voice Mode, soporte en Agentes y sesion fijada al hilo

### Fixed
- En Voice Mode, el mensaje hablado aparece al instante como burbuja del usuario y limpia el cuadro de texto mientras el asistente piensa, evitando que parezca congelado durante respuestas largas.
- Fijado el hilo destino y el modo thread antes de invocar al planner para que las respuestas nunca se descarten si cambia la vista o se finaliza la sesion en curso.
- Soporte completo de turnos de voz, estado en vivo y envio hibrido en AgentChatShell (modo Agentes), y tecla Escape acotada solo al orbe flotante visible para no cerrar Voice Mode en hilos.

---

## [0.1.74] - 2026-11-20

> Estabilidad de Voice Mode, resumen hablado completo y delegacion ODD-first

### Added
- Orquestacion conversacional en Voice Mode con memoria por hilo y delegacion ODD-first a hilos, subagentes reales (dispatch_run) y agentes autonomos con recibos clicables en la conversacion.

### Changed
- Resumenes hablados concisos separados de los recibos tecnicos detallados, presupuesto del planner ampliado a 1400 tokens y recorte de resumenes en limites de oracion.

### Fixed
- Estabilidad de entrada y ciclo de vida en Voice Mode con corte automatico por silencio basado en energia RMS (VAD), manejo limpio de errores fatales de STT, respeto de microfono silenciado al rearmar, cierre limpio de sesion y eliminacion del orbe WebGL oculto duplicado.
- Eliminado el corte de narracion por tiempo en sintesis nativa, corregido el fallback automatico de ElevenLabs a voz nativa y resuelto el falso positivo del filtro de eco en respuestas conversacionales.

---

## [0.1.73] - 2026-11-20

> Refinamiento visual de burbujas, acciones flotantes y densidad glass en Thread

### Changed
- Estilo mate 3D sutil casi solido para burbujas de mensajes del usuario consistente en modo oscuro, claro y glass.
- Mayor densidad glass en el compositor, selector de modelo, tiras de archivos modificados y contexto, y tarjetas de subagentes en chat y RightDock.

### Fixed
- Reubicacion y placa esmerilada legible para acciones de mensajes del usuario junto con menu popover vertical estructurado para Edit from here.

---

## [0.1.72] - 2026-11-19

> Indicadores configurables de actividad de agentes y color

### Added
- Indicadores de actividad de agentes seleccionables en Configuracion -> Apariencia con 8 estilos geometricos (Matriz neural, Barras activas, Pulso sereno, Cometa Kite, Grilla 3x3, Pulso en linea, Anillo fluido y Flujo activo) y vista previa compacta en vivo.
- Selector de color configurable para el indicador de actividad con sincronizacion automatica al acento del tema, paleta rapida y color hexadecimal personalizado.

### Changed
- Reemplazo de la orbita anterior por Matriz neural como indicador predeterminado y soporte de animacion reducida en todas las variantes.

---

## [0.1.71] - 2026-11-19

> Optimizacion de contexto Fase 1: filtros sin fugas y Auto-CCR

### Added
- Techo universal Auto-CCR (16,000 chars) en comandos de kite-ctx que conserva cabecera, errores intermedios, cola y recuperacion <<ccr:HASH>>.

### Changed
- Filtros mejorados para git grep/rg (reparto por archivo + CCR), git diff/show (plegado de lockfiles y stat-first), git status por carpetas y cargo check/build con warnings deduplicados.

### Fixed
- Resolucion compartida de subcomandos con flags globales (npx --prefix, npm --prefix, git -C/-c, cargo --manifest-path) y omision de hooks en git -C commit.
- Descubrimiento de sesiones Antigravity en profundidad 4 con deteccion de reescrituras por hook, y atribucion de agentes en hilos por rol sin exponer titulos de usuario.

---

## [0.1.70] - 2026-11-19

> Estabilidad de subagentes, streaming fluido y eliminacion de consolas externas

### Changed
- Streaming de chat mas fluido con coalescencia de deltas a 24 ms, texto suavizado y mejoras en el renderizado del hilo y tarjetas de subagentes.

### Fixed
- Eliminacion de ventanas externas de consola en Windows al generar borradores de agentes mediante hidden_exec::run.
- Limpieza deterministica de arboles de procesos descendientes con Job Objects en hidden_exec::run para evitar procesos huerfanos y bloqueos de pipes.
- Aislamiento de pruebas unitarias del backend Rust para evitar ejecuciones reales de CLIs externas durante cargo test.
- Recuperacion y reconciliacion mas robusta de turnos y subagentes interrumpidos, paginacion completa de eventos y limpieza de estado tras errores.

---

## [0.1.69] - 2026-11-19

> Optimizacion profunda de memoria RAM, GPU y recursos en reposo

### Added
- Figuras interactivas de 8 modos en WebGL2 para Modo Voz y Asistente Zed con miniaturas PNG pre-renderizadas de bajo consumo.

### Changed
- Optimizacion integral de RAM y persistencia SQLite en Rust: eliminacion de duplicacion permanente del estado en memoria, guardado incremental solo de hilos modificados, checkpoint de WAL acotado y lecturas directas en el daemon sin cargar historiales de chat.
- Code-splitting y carga diferida de vistas de diffs, Mermaid, modales frios, monitor de recursos y Zed Strip, con pool unico compartido de workers de diffs, eliminacion de importaciones muertas de xterm y reduccion de iconos estaticos.
- Reduccion de capas GPU y compositor eliminando doble blur en fondos, sustituyendo backdrop-filter permanente en paneles por superficies tintadas, suspendiendo capas de modos inactivos y reemplazando miniaturas pesadas en Personalizaciones.
- Ajuste del pool persistente de sesiones con limite mas acotado, limpieza deterministica de arboles de procesos mediante Job Objects en Windows y limites acotados para historial de eventos y comandos.
- Externalizacion de vistas previas base64 de adjuntos con lectura bajo demanda y cache LRU, limpieza de adjuntos al enviar, resumenes livianos sin items en localStorage y limites LRU en cachés de hilos, archivos y git diffs.
- Optimizacion de memoria en terminal con cache LRU acotada sin clonado por frame de filas sin cambios, scrollback por defecto ajustado y runtime Tokio acotado en el daemon.

### Fixed
- Eliminacion de ciclos de polling y despertares en reposo en notificaciones, buzon de agentes, ejecuciones activas compartidas, panel derecho oculto, bucle TCP bloqueante de dispatch y planificadores reutilizables de terminal.

---

## [0.1.68] - 2026-11-18

> Plataforma autonoma de agentes, auto-scroll estable y mejoras visuales en Thread

### Added
- Plataforma autonoma de agentes multi-proveedor con enlace real de workspace y Places, memoria dinamica, user.txt compartido, indice incremental de hilos, creacion y edicion con borrador por IA, habilidades con telemetria y tarjetas de reflexion post-turno.
- Herramientas CLI y MCP de agente (kite_thread, kite_memory, kite_routine, kite_teammate) con control de permisos y plugins, resolucion de perfiles entre los 7 proveedores, activacion en frio por mensaje, rutinas en segundo plano, AutoPilot multi-turno e inbox con enlaces directos.

### Changed
- Tarjeta ChangedFilesCard acoplada al borde superior del compositor con despliegue hacia arriba e icono de microfono alineado opticamente en la barra de entrada.

### Fixed
- Auto-scroll continuo en vivo y seleccion estable de texto sin saltos ni reinicios al arrastrar en Thread, Agent Chat, inspector de subagentes y Swarm Board.
- Superficies opacas en selector de subagentes, vista previa del riel lateral y monitor de recursos sin filtracion de fondo, junto con silencio de avisos y sonidos al terminar subagentes y workers.

---

## [0.1.67] - 2026-11-18

> Inspector compacto de subagentes, organizacion lateral y estabilidad MCP

### Changed
- Reestructuracion compacta del inspector de subagentes en RightDock (header fijo en 2 filas, selector desplegable SubagentRunSwitcher con buscador, Task Brief a ancho completo, Jump to latest sin solapamiento y agrupacion de fallos vacios).
- Organizacion de subagentes en la barra lateral izquierda con resumen nativo de ejecuciones activas, indicador orbital limpio, toggle persistente, sincronizacion de resaltado y limite de 3 filas con +N more.
- Modelo predeterminado de subagentes configurado a gemini-4-hydrogen en Antigravity con configuracion editable desde Ajustes, enlace de workspace y Places en AgentsView, y preservacion de instrucciones de repositorio en modo Agents.

### Fixed
- Separacion de llamadas spawn frente a wait/read/send para eliminar tarjetas repetidas o fantasma con auto-reparacion de hilos persistidos, esquema PreToolUse compatible por agente, timeouts acotados en kite dispatch mcp (120s/150s) y reduccion de polling en dispatch_audit.

---

## [0.1.66] - 2026-11-18

> Plugin unificado kite-dispatch, MCP de subagentes y mejoras en Thread

### Added
- Servidor MCP nativo (kite dispatch mcp) con herramientas kite_subagent_run, kite_subagent_send, kite_subagent_wait, kite_subagent_read y kite_swarm, interceptor PreToolUse/BeforeTool (kite dispatch hook-subagent) y regla concisa rules/AGENTS.md sin skills sueltas.
- Delegacion paralela de multiples subagentes (--task repetible, --count y batch members en Swarm) y envio de tareas de seguimiento sobre subagentes existentes (kite dispatch send thread:<id> --wait) con tarjetas nativas en Thread y RightDock.

### Changed
- Ruteo unificado de subagentes y workers hacia el tier de modelos livianos (defaultDelegation -> stack -> modelo rapido) con limite seguro de effort y migracion de roles de ejemplo a command: auto.

### Fixed
- Supresion de avisos internos duplicados (wait --children all|any, internalDispatch), recuperacion de subagentes e hilos interrumpidos, y correccion de tablas Markdown en Thread (ancho en paneles amplios, columnas laterales y saltos <br>).

---

## [0.1.65] - 2026-11-18

> Hooks obligatorios de contexto, compresión in-process y proxy MCP

### Added
- proxy stdio ligero `kite ctx mcp-proxy` para comprimir respuestas extensas de servidores MCP sin demonios HTTP adicionales, junto con el auditor `kite ctx discover` y filtros declarativos personalizados (`.kite/ctx-filters.json`).

### Changed
- Hooks y plugins obligatorios (`PreToolUse`, `BeforeTool` y plugins nativos) en `kite ctx init` para Antigravity, Claude Code, Codex, Gemini CLI, Cursor, OpenCode y Copilot, con soporte para cadenas de comandos compuestas (`&&` y `;`) en `kite ctx hook-rewrite`.
- Compresión automática in-process en el runtime de Kite para historiales de conversación largos (`runtime:thread_history`) y handoffs de subagentes (`runtime:subagent_handoff`), preservando anclas de inicio/cierre y referencias reversibles `<<ccr:HASH>>`.

---

## [0.1.64] - 2026-11-18

> Motor de contexto kite-ctx, integracion multi-agente y ahorro por funcionalidad

### Added
- Motor modular de optimizacion de contexto en Rust puro sin dependencias ML (kite-ctx) con compresion sin perdida, compresor tabular JSON, deduplicacion de lecturas por sesion, recuperacion reversible CCR, handoffs compartidos y alineacion KV-cache.
- Comandos CLI kite ctx (read, exec, compress, retrieve, share, stats, init, hook-rewrite, kv-check) e instalacion automatica de hooks y skills en todos los agentes locales con atribucion de sesion, agente, proveedor, modelo y proyecto.
- Nueva pestana Contexto en el Monitor de Recursos con ahorro acumulado y por sesion, cuota preservada, desglose por agente, modelo, canal y por funcionalidad, mas acceso directo desde Resumen.

---

## [0.1.63] - 2026-11-17

> Recuperacion de turnos congelados en Antigravity, curado de errores post-respuesta y tarjetas unicas de subagente

### Changed
- Conservacion del identificador de conversacion durante el turno activo frente a cambios de cuenta y guardia contra cierre prematuro mientras haya subagentes o comandos en segundo plano en ejecucion.

### Fixed
- Recuperacion automatica de turnos de Antigravity desde su transcripcion en disco cuando se corta stdout tras errores transitorios, liquidando herramientas previas interrumpidas y podando en vivo el aviso de inactividad.
- Adopcion unica de subagentes para evitar tarjetas duplicadas por delegacion, lectura legible de reportes estructurados JSON y envoltura de chips en el inspector lateral.
- Curado idempotente de desconexiones posteriores a respuestas ya entregadas, limpieza de fallos previos al iniciar o completar turnos y recicle limpio de sesiones persistentes tras errores de red.

---

## [0.1.62] - 2026-11-17

> Entrega completa de imagenes adjuntas a agentes, cola FIFO persistente mientras trabaja el agente y asociacion de carpetas en Thread

### Added
- Miniaturas de previsualizacion para imagenes adjuntas en el compositor, el historial de mensajes y la cola de ejecucion, ademas de traspaso automatico de adjuntos desde borradores en Agent Chat.

### Changed
- Tarjetas de mensajes en cola ancladas sobre el compositor con edicion en el lugar conservando el borrador actual, envio inmediato (Send now / Steer) y control desplegable de elementos.

### Fixed
- Entrega real de imagenes pegadas y archivos adjuntos a todos los agentes conectados mediante resolucion de ruta en disco, inferencia MIME, banderas de archivo y soporte de turnos con solo imagenes.
- Cola persistente de mensajes enviados mientras el agente trabaja (QueuedRunsControl) sincronizada entre cambios de conversacion en Thread y Agent Chat, con despacho automatico FIFO al terminar el turno.
- Asociacion explicita de conversaciones a carpetas de proyecto, generacion automatica y regeneracion de titulos de conversacion, y agrupacion unificada en tiempo real de ejecucion de herramientas.

---

## [0.1.61] - 2026-11-17

> Translucidez global en 4 niveles, terminales cristalinas, transicion Code-Thread fluida y Settings en espanol

### Added
- Sistema reutilizable de vidrio esmerilado en 4 niveles (--glass-*) con adopcion global en Sidebar, Files, Diffs (incluido Shadow DOM), Settings, Quotas, Notificaciones, Composers, Modales y Popovers.
- Terminales translucidas en GhostGrid 2D mediante contexto alfa y limpieza selectiva sobre paneles esmerilados en modos Code y Agent.

### Changed
- Interfaz de Agent armonizada visualmente con Thread y traduccion completa al espanol en Customizations, Settings y Plugins.
- Limpieza de presets de wallpaper descartados y superposiciones SVG para mejorar el contraste sobre Aurora Mesh, Alpine Dusk y Solar Horizon.

### Fixed
- Transicion fluida entre Code y Thread conservando la posicion de scroll y dimensiones exactas sin doble parpadeo ni saltos al inicio de la conversacion.
- Fluidez de scroll en hilos largos eliminando animaciones continuas de fondo, desenfoques anidados en listas y mediciones sin throttle en ThreadTurnRail.

---

## [0.1.60] - 2026-11-17

> Wallpapers en alta resolucion, paneles con translucidez real y figuras tematicas en vistas activas

### Added
- Seis wallpapers tematicos en alta resolucion (1920x1080) integrados en StageBackdrop y en las previsualizaciones de Customizations (Aurora Mesh, Alpine Dusk, Solar Horizon, Cyber Prism, Architect Grid y Editorial Paper).
- Ilustraciones y figuras tematicas (ThemeHeroFigure) integradas en los estados iniciales de Thread, Agent y el dock de Subagentes.

### Changed
- Translucidez real de vidrio esmerilado en todos los paneles principales, chat central, inspector de subagentes, tarjetas y composer para que el fondo se aprecie a traves de toda la interfaz y no solo entre bordes.
- Activacion automatica de superficies translucidas al usar cualquier escena de fondo con opacidad predeterminada al 56% (ajustable de 15% a 95%) y atenuacion optimizada al 14%.

---

## [0.1.59] - 2026-11-16

> Temas visuales multicapa, fondos de escenario, vidrio esmerilado y mejoras de interfaz

### Added
- Sistema de temas visuales multicapa con paquetes de tema, fondos de escenario, figuras decorativas, efecto de vidrio esmerilado y control de contraste.
- Paleta daltonizada para diffs, sincronizacion cromatica en el canvas de terminal y panel de personalizacion con importacion y exportacion de perfiles.

### Changed
- Mejoras en el visor de diffs de columna unica y nuevos iconos orbitales de estado para agentes y subagentes laterales.
- Persistencia optimizada del modo de trabajo seleccionado al iniciar la aplicacion.

---

## [0.1.58] - 2026-11-16

> Estabilidad en Thread sin congelamientos, persistencia diferencial y sincronizacion de subagentes

### Changed
- Activado SQLite WAL con synchronous NORMAL y busy_timeout de 5000ms, sincronizacion diferencial de threads por revision y timestamp, y persistencia asincrona coalesced en persist_async

### Fixed
- Eliminados bloqueos y congelamientos en Thread (Application Hang 1002) corrigiendo el deadlock AB-BA entre persist y threads, desacople de locks en checkpoints, settle, swarm y dispatch_wire
- Pasados a async con spawn_blocking todos los comandos bloqueantes restantes en chat, git, handoff y actividad de agentes para evitar trabas en el hilo UI
- Aumentada la cola de eventos de transporte a 8192 preservando frames terminales, retencion de 120s tras cierre de turnos largos y reconciliacion resyncRequired sin cortar pollers activos
- Guards contra solapamiento de intervalos en live runs, dictado y agentes, proteccion contra regresiones de estado asentado en useChatSession y recarga en vivo del inspector de subagentes
- Separadas consultas de gestion de subagentes como llamadas dinamicas, soporte de payloads en arreglo y transcript URI nativos, herencia de modelo en inspector y ocultamiento de sobres internos de despacho

---

## [0.1.57] - 2026-11-15

> Cambio automático de cuenta al 0% de cuota y cierre seguro de procesos residuales

### Added
- Cambio automático de cuenta al alcanzar el 0% de cuota con política opt-in configurable por proveedor, circuit breaker y anti-rebote entre cuota y terminal
- Confirmación interactiva en notificaciones y toast con selector de modelo alternativo cuando la cuenta destino tiene un tier o catálogo distinto
- Continuación automática en Thread tras confirmar o ejecutar un cambio de cuenta y panel compartido en Cuentas, Cuotas y modal de cambio

### Fixed
- Detección y cierre selectivo de procesos residuales en segundo plano al cambiar de cuenta sin afectar la aplicación base
- Validación contra catálogo fresco al aprobar cambios pendientes y deduplicación por hilo de confirmaciones concurrentes

---

## [0.1.56] - 2026-11-14

> Configuraciones y Proveedores sin freezes, cache SWR y cambio fluido entre threads

### Changed
- Carga diferida (React.lazy) de las 15 pestañas en Configuraciones, diferimiento de IPCs de voz/audio hasta abrir la pestaña Voice y limpieza de capas backdrop-filter y SelectMenu
- Caché SWR instantánea y sondeos paralelos con invalidación por escritura para cuotas, cuentas CLI, modelos por thread, plugins y actualizaciones de agentes

### Fixed
- Eliminados freezes en Configuraciones, Proveedores, Cuotas, Cuentas, Subagentes y Notificaciones pasando comandos Rust bloqueantes a async (spawn_blocking) con lotes SQLite y locks acotados
- Eliminada inversión de bloqueo AB-BA en instantáneas de notificaciones bajo ejecución concurrente
- Persistencia con debounce de 350 ms y flush en Zed/Operator y transición suave entre threads sin parpadeo del indicador de carga

---

## [0.1.55] - 2026-11-14

> Optimización de arranque, Thread rápido y persistencia de vista

### Added
- Reapertura automática en la última vista activa (Agent, Code o Thread) al reiniciar
- Nuevo visor unificado de diffs con resaltado de sintaxis y mejoras de subagentes y swarm

### Changed
- Aislamiento de runtime en Vite para excluir chunks pesados de la precarga inicial

### Fixed
- Optimizado el arranque inicial con carga diferida de rutas, overlays, Mermaid y workers de diffs
- Eliminado el doble bootstrap al abrir la aplicación y reducido el splash mínimo a 250 ms
- Inicialización no bloqueante en Rust para dispatch wire, shims por metadatos y daemon sincronizado sin frenar la ventana
- Reparada la animación del spinner en Thread, hidratación instantánea desde caché y lecturas SQLite sin escrituras innecesarias

---

## [0.1.54] - 2026-11-12

> Correcciones en Thread: sidebar, diff stats y turn rail

### Fixed
- Restaurado listado completo de chats en la sidebar lateral
- Corregido calculo de estadisticas (+N -M) y visualizacion de archivos modificados
- Posicionamiento elevado del riel de turnos y margenes contra colision con iconos
- Perfeccionada geometria circular del indicador de actividad Working

---

## [0.1.53] - 2026-11-12

> Modularización y optimización arquitectónica

### Changed
- modularización de 15 módulos monolíticos de backend en submódulos cohesivos
- descomposición de páginas complejas en frontend React
- encapsulamiento de estado y extracción de módulos spawn y codec en terminal

---

## [0.1.52] - 2026-11-11

> Thread Voice Mode, Operator Traces and Archiving Overhaul

### Added
- live thread voice mode with trace timeline and locked assistant footer
- cross-cli chat index and thread dispatch reach

### Fixed
- route thread archiving correctly and overhaul archived chats modal
- permit tool execution in persistent plan mode
- pure CSS styling and background Zed engine wiring for voice mode

---

## [0.1.51] - 2026-11-07

> Delegation paste stability and canonical codename assignment

### Fixed
- wrap multiline terminal paste in bracketed paste to prevent queue flooding
- assign canonical codenames to delegated agents
- distinguish idle/done prompts from genuine blocked approvals

---

## [0.1.50] - 2026-11-07

> Dispatch manual CLI & skill roots fix

### Added
- Expand dispatch skill installation across OpenCode, Gemini, Copilot, Kimi, Amp, and shared agent skill directories

### Fixed
- Strip SKILL.md YAML frontmatter and guard leading hyphens when passing system prompts to Grok and Claude Code CLI

---

## [0.1.49] - 2026-11-07

> Dispatch skill channel

### Added
- The dispatch skill is installed into existing agent skill directories.

### Fixed
- Agents receive the dispatch manual as a skill file, not the first chat message.

---

## [0.1.48] - 2026-11-07

> Dispatch and local updates

### Added
- dispatch CLI to launch, send, wait, and kill agents
- agents receive the complete dispatch manual at start

### Fixed
- updater signing key for the local feed

---

## [0.1.47] - 2026-11-05

> Restore de terminales AntiGravity y Grok

### Added
- Restore de sesiones Grok con descubrimiento en ~/.grok/sessions y arranque con -r <id>

### Changed
- Cursor de puntero por defecto sobre las terminales

### Fixed
- Primer frame al restaurar terminales: espera geometría estable del pane, snapshot completo tras el resize del PTY y un empujón de una fila para que AntiGravity y OpenCode redibujen
- El canvas no pinta deltas vacíos hasta el primer frame completo
- Caret visible en AntiGravity al restaurar

---

## [0.1.46] - 2026-11-04

> Sidebar: nombres de ventana y remocion de badge de proveedor

### Fixed
- Reemplazar nombres de agente en la cabecera de ventana por 'Ventana N'
- Eliminar badge de texto de proveedor en subpaneles de la barra lateral

---

## [0.1.45] - 2026-11-04

> Kite Core Daemon framed IPC, terminal canvas binario y reordenamiento de paneles

### Added
- Arquitectura desacoplada 'kite-core' daemon con IPC framed binario de 9 bytes y control de flujo por créditos
- Codec de snapshot binario empaquetado para terminal con reutilización de memoria in-place en Canvas 2D
- Reordenamiento interactivo de paneles de terminal mediante arrastrar y soltar (drag & drop)
- Árbol de sesiones multiterminal colapsable en la barra lateral con insignias de marcas y jerarquía visual

### Changed
- Eliminación definitiva de la superficie DOM heredada (XtermDomSurface) en favor del motor Canvas exclusivo
- Telemetría de recursos del sistema con desglose detallado por proyecto y terminal en el monitor de memoria

### Fixed
- Recuperación y repintado forzado de pantalla completa ante pérdidas de secuencia de frames en el canvas

---

## [0.1.44] - 2026-11-02

> Estabilización de Terminal Canvas, Enfoque y Scroll en Agentes

### Changed
- removed: Retirada de badges e indicadores "GhostGrid 2D" en las cabeceras de paneles y barras de herramientas

### Fixed
- Restauración de captura de pulsaciones de teclado y auto-enfoque en terminal Canvas (GhostGrid 2D)
- Propagación y sincronización de isFocused en paneles de agentes y workspace (Antigravity, Cursor, etc.)
- Restauración de paquetes SGR para rueda de ratón y clics en aplicaciones TUI interactivas
- Prevención de desenfoque por defecto del navegador en mousedown sobre superficie de terminal

---

## [0.1.43] - 2026-11-02

> Arquitectura Modular, Estabilización de Terminal y Monitor de Recursos

### Added
- Módulos dedicados para renderizado de Canvas 2D, seguimiento de ratón, codificación de teclas y sincronización de sesiones PTY

### Changed
- Arquitectura modular y desacoplamiento de componentes centrales (TerminalView, TerminalCanvasSurface, CodeWorkspace, RightDock y SystemResourcePopover)
- Componentes de cuotas y selector de cuentas desacoplados en submódulos especializados

### Fixed
- Corrección del desplazamiento de viewport (scrollback) con deltaLines en motor Canvas 2D
- Sincronización de redimensionamiento PTY en superficie DOM de xterm
- Restauración completa de selección con ratón, auto-scroll y copia al portapapeles en terminal
- Soporte nativo para arrastre de archivos y pegado de imágenes en terminal
- Persistencia de configuración de filtros y procesos en monitor de recursos del sistema

---

## [0.1.42] - 2026-11-01

> Motor de Terminal 2D, Eliminación de Artefactos ConPTY y Streaming Continuo

### Added
- Superficie de renderizado procedural Canvas 2D con rasterizador de glifos box/block/braille
- Motor de terminal virtual nativo en Rust con snapshots atómicos y soporte de actualizaciones sincronizadas DEC 2026
- Polling en segundo plano para terminales aparcadas en memoria

### Changed
- Lanzamiento directo de ejecutables de agentes bajo ConPTY eliminando wrappers innecesarios
- Desactivar estrangulamiento de timers de WebView2 en segundo plano

### Fixed
- Desincronización de ancho de celda en glifos VS16 (`U+FE0F`) y secuencias ZWJ en Windows ConPTY que causaba fragmentos y caracteres desplazados
- Parpadeo y desincronización de scrollback al alternar entre motores de renderizado
- Eliminar congelamiento y aceleración x5 en terminales al cambiar de proyecto o ventana
- Omitir repintados costosos de xterm mientras la terminal no es visible

---

## [0.1.41] - 2026-10-29

> Ajuste Estabilizado de Terminal, Apariencia Personalizable y Enrutamiento de Atajos

### Added
- personalización de apariencia y tipografía en Settings (modo DOM ClearType vs WebGL GPU)
- cálculo geométrico y ajuste estabilizado de viewport ConPTY con StableCellFitAddon

### Fixed
- preservación de buffers al reconectar sesiones PTY activas
- delegación de tecla Escape a la terminal sin abortar asistentes u overlays
- aislamiento de directorio de datos WebView2 para desarrollo y producción

---

## [0.1.40] - 2026-10-28

> Estabilización ConPTY de Terminal, Paleta de Comandos y Mejoras en Zed

### Added
- Paleta de comandos integrada y enrutamiento global de atajos de teclado
- Persistencia local de preferencias de tema, paleta de colores y shell predeterminado
- Apertura nativa de archivos y opción de revelado en el explorador del sistema operativo
- Trazabilidad en tiempo real de ejecución del operador y handoff inteligente de terminales para Zed
- Detección de disponibilidad del terminal antes de despachar el proyectil de prompt

### Changed
- Consolidación y rediseño unificado de pestañas de configuración y cuentas
- Indicador activo optimizado para la lista de workspaces y limpieza del panel lateral

### Fixed
- Eliminación de ghosting de texto y sincronización geométrica de ConPTY en el terminal
- Renderizado continuo de filas y eliminación de huecos en arte ASCII y caracteres de bloque
- Prevención de congelamiento de texto residual al restaurar el buffer alternativo de pantalla
- Normalización de codificación de consola para agentes en terminales Windows

---

## [0.1.39] - 2026-10-27

> Voz Hiperrealista ElevenLabs para Zed, Composer Moderno y Control de Razonamiento

### Added
- Integración de ElevenLabs Streaming TTS para el asistente Zed con soporte v4 turbo y fallback nativo
- Selector y control de esfuerzo de razonamiento dinámico por modelo en el composer
- Configuración de voces curadas y personalizadas en Ajustes > Voz y Zed
- Sistema integrado de notificaciones toast flotantes con Sileo
- Telemetría de sistema con desglose granular de subprocesos y memoria privada

### Fixed
- Sincronización de repositorios y ramas Git entre vistas de Agente e Hilos sin desfase
- Posicionamiento anclado mediante portales y scroll optimizado en selectores de modelos

---

## [0.1.38] - 2026-10-26

> Gestión de Ramas Git en Hilos, Selector de Workspace y Optimización del Chat

### Added
- Selector interactivo de ramas Git con búsqueda y creación instantánea de nuevas ramas
- Selector desplegable de proyecto (workspace) en la cabecera para reasignar hilos de trabajo

### Changed
- Edición y guardado in-place del título del chat mediante clic directo
- Reemplazo del icono de nuevo chat por un icono de suma intuitivo

### Fixed
- Eliminación del panel lateral ThreadInspector y simplificación del frame de chat

---

## [0.1.37] - 2026-10-25

> Conmutación Asíncrona de Cuentas, Restauración de Sesiones y Estabilidad de Terminal

### Added
- Conmutador desplegable flotante de cuentas superpuesto en el popover de Cuotas
- Restauración automática de la conversación y sesión activa de AntiGravity al reiniciar o cambiar de cuenta

### Changed
- Optimización del apagado y reinicio de agentes reduciendo latencia y timeouts

### Fixed
- Eliminación del congelamiento de la interfaz durante el cambio de cuenta con ejecución asíncrona
- Corrección de caracteres fantasma y artefactos en la terminal reseteando el estado ANSI al reconectar
- Corrección del bloqueo de dimensiones de la terminal en 80 columnas sincronizando tamaño real de filas y columnas

---

## [0.1.36] - 2026-10-25

> Consolidacion de Sistema de Diseno y Pestanas Dinamicas

### Added
- Sistema unificado de border-radius y tokens semánticos en visual-language y Tailwind
- Pestañas Prompts y Tasks configurables y cerrables a demanda en RightDock

### Changed
- Estandarización de alturas y controles en paneles laterales a 32px y 28px
- Integración de directrices estrictas de diseño y arquitectura en AGENTS.md

### Fixed
- Rediseño visual del botón Commit en DiffsView alineado con el tema principal

---

## [0.1.35] - 2026-10-25

> Restauracion de ZedOrb WebGL2 y Fluidez en Barra de Tareas

### Changed
- feat(zed): Restaurar el renderizador WebGL2 de ZedOrb con optimizacion inteligente de tasa de cuadros y pausa en minimizado
- perf(taskbar): Eliminar mas de 110,000 escrituras sincronas en app.log durante eventos de ventana y restauracion
- perf(titlebar): Restaurar mini-orbe ligero acelerado por GPU eliminando animaciones CSS continuas y capas SVG pesadas
- perf(focus): Debounce en refreshGit (1.2s), metricas de sistema (2s) y cuotas (2.5s) al reactivar o enfocar la aplicacion
- perf(terminal): Cachear sesiones de proveedor ya vinculadas evitando re-resolucion innecesaria

---

## [0.1.34] - 2026-10-25

> Eliminacion de Bucles de E/S y Bloqueos de Arranque

### Changed
- perf: Reemplazar raymarching WebGL2 continuo en ZedOrb por esfera CSS acelerada por hardware
- perf: Reducir polling IPC inactivo de terminal de 90ms a 220ms conservando 40ms en escritura
- perf: Acelerar animacion de mini-orbe en barra de titulo con capas de composicion GPU

### Fixed
- Eliminar escaneo periodico de 70MB de transcripciones y contencion en terminal.rs
- Desactivar llamadas bloqueantes a Windows Restart Manager (rstrtmgr.dll) en resolucion de sesiones

---

## [0.1.33] - 2026-10-25

> Estabilización y Rendimiento de Arranque

### Changed
- Mejorar el lanzador de escritorio limpiando procesos residuales y liberando candados de EBWebView
- Sincronizar catalogo de modelos de Grok y Cursor con sus respectivas CLIs

### Fixed
- Eliminar shaders WebGL (ReadPixels) y loops de canvas raymarching en vistas de produccion para evitar bloqueos
- Resolver contencion en el bucle principal de WebView2 y limpiar procesos huerfanos al iniciar
- Optimizar animaciones de la orbe Zed en la barra de titulo con degradados acelerados por hardware

---

## [0.1.32] - 2026-10-25

> Gobernanza de Plugins y Asignación de Motores de IA

### Added
- Selector interactivo de proveedores para motores de IA
- Asignación granular por agente con switches sincronizados

### Changed
- Modal rediseñado con componente Sheet nativo y tokens de diseño

### Fixed
- Validación estricta de credenciales en plugins antes de conectar

---

## [0.1.31] - 2026-10-24

> Validación de Credenciales y Selección de Proveedores en Plugins

### Added
- Modal de detalles con Sheet oficial y pestañas para Configuración, Proveedores de IA y Agentes
- Selector interactivo de proveedores para habilitar/deshabilitar plugins por motor de IA (Claude, Codex, Antigravity, OpenCode, Cursor, Gemini, Grok)
- Asignación granular por agente con switches individuales y sincronización con perfiles

### Changed
- Reemplazo completo de modales flotantes por el componente Sheet nativo con tokens de diseño auténticos

### Fixed
- Validación estricta de credenciales en plugins antes de conectar, previniendo falsos estados activos

---

## [0.1.30] - 2026-10-24

> Refinamiento de UI y Proveedores en Plugins

### Added
- Visualización de proveedores y motores compatibles (Claude Code, Codex, Antigravity, OpenCode, Cursor, Gemini) en el modal de detalles

### Changed
- Diseño minimalista y limpio en las tarjetas del catálogo de Plugins
- Enrutamiento de gobernanza de plugins directamente a la pestaña Ajustes de cada agente

### Fixed
- Eliminación de elementos visuales saturados en las tarjetas del catálogo

---

## [0.1.29] - 2026-10-24

> Ecosistema de Plugins y Cobertura de Agentes

### Added
- Catálogo canónico de 29 plugins para servicios externos y herramientas de agentes
- Modal interactivo de configuración de credenciales (API keys / puertos MCP) y permisos por plugin
- Cobertura bidireccional de agentes con gobernanza granular de plugins
- Pila compacta de mini-avatares en tarjetas conectadas mostrando los agentes activos
- Sincronización en segundo plano cada 2000ms con detección de foco

### Changed
- Integración automática de plugins conectados en el catálogo MCP de Agent Settings

### Fixed
- Control de acceso en modo sólo lectura para herramientas con mutaciones

---

## [0.1.28] - 2026-10-24

> Laboratorio de Animaciones y Ajustes Visuales

### Added
- Laboratorio interactivo de efectos visuales y motion en el puerto 1430

### Changed
- Preservacion de la interfaz nativa y personalizacion del chat composer
- Sincronizacion de metricas de telemetria y cuotas en la barra superior

### Fixed
- Estabilizacion de dependencias WebGL y eliminacion de img-fx

---

## [0.1.26] - 2026-10-22

> Cuotas a tu medida: agregá, ordená y fijá proveedores

### Added
- Agregá proveedores de cuotas manualmente desde Configuración → Cuotas
- Reordená proveedores con flechas y fijá cuál se muestra en la barra

### Changed
- Todos los proveedores arrancan deshabilitados; solo se monitorean los que agregues
- La barra superior muestra solo el icono y el porcentaje, sin tiempo de reseteo
- La primera actualización reinicia la lista de proveedores monitoreados; tus claves y sesiones se conservan

### Fixed
- La pastilla de cuotas sigue visible aunque no tengas proveedores agregados
- Navegación con flechas y rueda en el popover cuando hay más de tres proveedores

---

## [0.1.25] - 2026-10-22

> OpenCode Go sincroniza su cuota real

### Added
- Detección automática de credenciales desde OpenCode (opencode.db y auth.json), OPENCODE_API_KEY y la configuración de OpenCode.
- Diagnóstico visible con fuente de credencial, endpoint, estado HTTP y errores por ventana.

### Changed
- La configuración de OpenCode Go usa una API key opcional y deja de pedir la cookie y el workspace legacy.

### Fixed
- OpenCode Go consulta la API oficial de uso y muestra las ventanas de 5 horas, semanal y mensual en lugar de un 0% fijo.

---

## [0.1.24] - 2026-10-22

> Soporte oficial para Gentle Shell

### Added
- Integración oficial de Gentle Shell en el catálogo de agentes y nueva sesión
- Detección y ciclo de vida de procesos de Gentle Shell en el backend

### Fixed
- Soporte para scroll nativo fluido en terminales de Gentle Shell evitando bloqueo de pantalla alterna

---

## [0.1.23] - 2026-10-20

> Zed suelta el microfono y devuelve el volumen

### Changed
- La transcripción ya no depende de una clave escrita en el programa; si falta la de Cloudflare o Grok, Ajustes lo dice.

### Fixed
- Pedir qué hay en una terminal ahora la narra, y si está vacía dice que no hay nada, en lugar de inyectar un comando.
- Después de una orden, un toque en Zed vuelve a abrir el micrófono y la siguiente instrucción no se pierde.
- Si el micrófono está ocupado, Zed suelta su propia captura y lo explica en español.
- El volumen de las otras apps vuelve al cerrar o minimizar Zed, si la escucha falla, y al salir de Kite.

---

## [0.1.22] - 2026-10-20

> Supresion de demonios huerfanos de Antigravity y aislamiento de procesos

### Fixed
- Inyección estricta de AGY_CLI_DISABLE_AUTO_UPDATE=true en Rust (main, quota, chat, terminal, hidden_exec) para suprimir el demonio en segundo plano de agy.
- Aislamiento total de ventanas de consola en Windows 11 impidiendo la delegación a WindowsTerminal.exe.

### Security
- Configuración persistente a nivel de usuario en Windows para evitar ejecuciones huérfanas de background updater.

---

## [0.1.21] - 2026-10-19

> Supresion de consolas en sesiones de agentes y servidores MCP

### Changed
- Sanitización de nombres de archivo de sesión en el gestor de portapapeles.

### Fixed
- Prevención de destellos de terminal en la inicialización de servidores MCP (windowsHide activado).
- Inyección de AGY_CLI_DISABLE_AUTO_UPDATE=1 en terminales y agentes ConPTY para bloquear daemons huérfanos de agy.

---

## [0.1.20] - 2026-10-19

> Eliminacion definitiva de delegacion de Windows Terminal con CREATE_NO_WINDOW

### Changed
- Supresión de asignación de consolas en la ejecución oculta de subprocesos y herramientas CLI

### Fixed
- Reemplazo definitivo de CREATE_NEW_CONSOLE por CREATE_NO_WINDOW en hidden_exec para impedir la delegación a Windows Terminal en Windows 11
- Aislamiento completo de procesos en segundo plano para consultas de cuotas de Antigravity y servidores MCP

---

## [0.1.19] - 2026-10-19

> Corrección de congelamiento en terminales y respuesta interactiva instantánea

### Fixed
- Elimina el bloqueo asíncrono en enqueueWrite que dejaba las terminales oscuras y no responsivas

---

## [0.1.18] - 2026-10-19

> Optimizaciones de Rendimiento y Prevencion de Congelamiento

### Changed
- Polling adaptativo en terminales integradas con reduccion del 75% en reposo y 95% en segundo plano
- Pausa automatica en el muestreo de procesos del sistema cuando la ventana esta oculta
- Debounce de 2.5s en comprobador de actualizaciones al recuperar foco de la ventana

### Fixed
- Prevenir congelamiento de UI tras periodos en segundo plano con banderas anti-suspension en WebView2
- Eliminar escritura sincrona a app.log en el bucle principal de eventos (MainEventsCleared)

---

## [0.1.17] - 2026-10-19

> Eliminacion de ventanas emergentes de consola y optimizacion en segundo plano

### Added
- Refinamiento de la barra de control de asistencia ZedStrip y renderizado suave de ZedOrb

### Changed
- Optimización del tiempo de respuesta en la comprobación periódica de cuotas de Antigravity

### Fixed
- Eliminación de ventanas emergentes de PowerShell y Windows Terminal al consultar cuotas de Antigravity
- Aislamiento estricto de procesos en segundo plano con flags CREATE_NO_WINDOW y CREATE_NEW_CONSOLE en hidden_exec
- Prevención de apertura de consolas al consultar modelos CLI de Antigravity

---

## [0.1.16] - 2026-10-18

> Estabilidad de doble instancia y optimización del Asistente

### Changed
- Optimización del renderizado de la esfera ZedOrb evitando WebGL en orbes pequeños y pausando en reposo

### Fixed
- Aislamiento completo de carpetas WebView2 entre desarrollo e instalada para evitar bloqueos y congelamientos
- Asistente Zed cerrado por defecto al abrir la aplicación sin píldora flotante automática
- Corrección en el script de desarrollo para preservar el bloqueo de la aplicación de producción

---

## [0.1.15] - 2026-10-18

### Added
- Floating Zed orb and interactive dock assistant with sound wave animations and drag controls.
- Operator protocol with autonomous subagent dispatcher and task runner.
- Settings Zed tab for operator configuration, microphone dictation, and speech toggles.

### Changed
- ConPTY terminal paste handler with bracketed paste mode and multiline sanitization.

### Fixed
- Stabilized background thread synchronization for IPC command channels.

---

## [0.1.14] - 2026-10-17

### Added
- Windows ConPTY terminal keepalive daemon and auto-reconnection on window resize.
- Standalone PowerShell desktop launch script (`scripts/launch-desktop-app.ps1`).

### Changed
- Pruned legacy release artifacts and build cache to optimize installer packaging.

### Fixed
- Fixed terminal cursor drift and background flicker during heavy process execution.

---

## [0.1.13] - 2026-10-16

### Added
- Hardware telemetry monitoring CPU, memory, and disk usage with real-time HUD badge.
- Auto-healing background feed server daemon (`scripts/feed-server.mjs`) on port 9101.

### Changed
- One-command atomic release pipeline (`scripts/release.mjs`) with NSIS bundling and Minisign verification.

### Fixed
- Eliminated feed server port collision and zombie child process leaks.

---

## [0.1.12] - 2026-10-16

### Added
- Persistent SQLite memory engine (`agent_mind.rs`) for long-term agent contextual memory.
- Autonomous local autopilot execution loop with step-by-step goal verification.

### Changed
- Configurable agent memory budgets and note caps in Agent Settings.

### Fixed
- Memory leak during repeated subagent task state serialization.

---

## [0.1.11] - 2026-10-16

### Added
- Unified sidebar navigation with dedicated views for Agents, Workspaces, Chat, and Settings.
- Custom modal system (What's New modal, Launch Preset modal, Keyboard Shortcuts).

### Changed
- Responsive view docking and collapsible rail navigation.

### Security
- Sanitized IPC layer and sandboxed WebView2 execution bounds.

---

## [0.1.10] - 2026-10-16

### Added
- Multi-account switcher with secure local token storage for AI providers.
- Live subscription quota monitor and token usage telemetry graphs.

### Fixed
- Token refresh race condition during simultaneous agent requests.

---

## [0.1.9] - 2026-10-15

### Added
- Native ticket management board and task dispatcher for autonomous coding runs.
- Model Context Protocol (MCP) server configuration manager and tool discovery.

### Changed
- Real-time ticket status updates synchronized with background agent actions.

---

## [0.1.8] - 2026-10-15

### Added
- Multi-agent roster supporting customized system prompts, engine selection, and role specializations.
- Background routine scheduler with interval and event-based triggers.

### Fixed
- Process cleanup on routine cancellation or engine timeout.

---

## [0.1.7] - 2026-10-15

### Added
- Native workspace filesystem explorer with recursive tree navigation and file search.
- Integrated code editor with markdown preview and diff visualization.

### Changed
- File watcher performance optimized with debounce and gitignore filtering.

---

## [0.1.6] - 2026-10-15

### Added
- Streaming Agent Communication Protocol (ACP) for low-latency token and tool output.
- Human-in-the-loop tool execution approval prompts with inline diff reviews.

### Changed
- Enhanced chat composer with multiline expansion and command palette autocomplete.

### Security
- Strict path traversal guards and execution approval enforcement.

---

## [0.1.5] - 2026-10-16

### Added
- Dynamic version synchronization across all Settings tabs (General, About, Changelog, Footer).
- Interactive Changelog view displaying complete release history with incoming update previews.

### Changed
- Synchronized What's New modal directly with Kite Code release ledger.

### Fixed
- Eliminated hardcoded legacy version numbers from GeneralTab, ChangelogTab, and modals.

---

## [0.1.4] - 2026-10-16

### Added
- Reactive updater singleton store synchronizing Sidebar, Circular indicator, and Settings in real time.
- Auto-healing feed server: background daemon automatically starts on update requests.

### Changed
- Replaced raster TitleBar logo with 100% crisp vector SVG full-bleed icon.

### Fixed
- Transparent update diagnostics: displays connection errors with one-click retry.
- Persistent feed directory configured to prevent build tools from clearing release artifacts.

---

## [0.1.3] - 2026-10-16

### Changed
- Redesigned terminal monogram mark with high-contrast chevron and terminal cursor.

### Fixed
- Enabled HTTP Content-Length headers for exact update download percentage calculation.
- Streamlined HEAD and OPTIONS request handling across local feed endpoints.

---

## [0.1.2] - 2026-10-16

### Added
- Brand identity: Kite Code with custom deep-sapphire and cyan identity.
- Air-gapped offline runtime and sanitized local persistent storage.

### Changed
- Interactive TitleBar with dedicated Agent, Code, and Thread mode switchers.

---

## [0.1.1] - 2026-10-15

### Added
- Native ConPTY Windows terminal daemon with hardware-accelerated rendering and automatic resizing.
- Multi-agent orchestration supporting local models and cloud providers in parallel.

### Fixed
- Eliminated terminal window flickering during background quota and process probing.

---

## [0.1.0] - 2026-10-15

### Added
- Embedded WebView2 browser surface with bounded layout preservation.
- Local Token and Subscription quota telemetry.

### Security
- Strict process isolation and secure minisign signature verification for updates.
