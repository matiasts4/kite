import type {
  ReleaseCategory,
  RawReleaseItem,
  ReleaseItem,
  ReleaseNote,
  RawReleaseNote,
} from './changelog/types';
import { RELEASES_125_TO_149 } from './changelog/releases125To149';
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
    version: '0.1.171',
    tag: 'v0.1.171',
    date: 'Dec 30, 2026',
    title: 'Thread Surface Craft, Unified Browser & State Reliability',
    items: [
      {
        kind: 'added',
        description: 'Unify Kite Browser onto a shared WebView2 runtime with default tracker blocking, automatic floating overlay cutouts, audio-safe tab discarding, and global domain approval prompts',
      },
      {
        kind: 'added',
        description: 'Unify GitBranchMenu across top thread header and composer context strip with bounded search, inline branch creation, and anchored portal positioning',
      },
      {
        kind: 'added',
        description: 'Upgrade thread tasks timeline and HUD with segmented progress pips and settings-configured AgentStatusIndicator',
      },
      {
        kind: 'added',
        description: 'Add human-friendly network and connection-drop error translation with collapsible diagnostics in ChatErrorCard and ThreadErrorBanner',
      },
      {
        kind: 'changed',
        description: 'Refine prompt hover action rail, rewind popover, minimal BackgroundTasksPill trigger, Approval card controls, Agent Questions, Proposed Plan sheet, and sibling mini-actions',
      },
      {
        kind: 'changed',
        description: 'Replace glossy blue Argos orb with native StatusBar chip, remove redundant top header model pill, and tighten left sidebar max width',
      },
      {
        kind: 'fixed',
        description: 'Clear Needs you sidebar status immediately after approval or user-input resolution and acknowledge Failed status on thread open for local and remote threads',
      },
      {
        kind: 'fixed',
        description: 'Restore live WebView2 resize, clean browser surface teardown on tab close, and prevent premature dismissal of portaled branch menus',
      },
    ],
  },
  {
    version: '0.1.170',
    tag: 'v0.1.170',
    date: 'Dec 30, 2026',
    title: 'Desktop-Mobile LAN, Daemon Gateway Proxy & DHCP Auto-Discovery',
    items: [
      {
        kind: 'fixed',
        description: 'Allow RFC 1918 private LAN and .local WebSocket origins so Android direct LAN connections succeed instead of failing with HTTP 403',
      },
      {
        kind: 'fixed',
        description: 'Proxy remote gateway status, configuration, QR pairing, device listing, and revocation through kite-core --daemon to eliminate os error 10048 split-brain and STOPPED state in Settings',
      },
      {
        kind: 'added',
        description: 'Add zero-config UDP LAN discovery responder (port 17421), continuous DHCP IP watcher while Kite Relay is active, and authenticated /api/v1/hub/peers and /api/v1/session candidateUrls endpoints',
      },
      {
        kind: 'changed',
        description: 'Remove lingering Tailscale labels from Listen Mode, QR pairing, detected addresses, and Remote Nodes settings while keeping Tailscale tucked under Advanced',
      },
    ],
  },
  {
    version: '0.1.169',
    tag: 'v0.1.169',
    date: 'Dec 29, 2026',
    title: 'Multi-interface LAN detection & negotiated WebSocket gzip compression',
    items: [
      {
        kind: 'changed',
        description: 'Enumerate all active non-virtual LAN IPv4 interfaces on Desktop and refresh Hub peer check-in when LAN IPs change',
      },
      {
        kind: 'added',
        description: 'Negotiated WebSocket RFC 1952 gzip compression (?compress=gzip, >= 2 KiB threshold, wsGzip capability) cutting heavy thread payload size by 75-85%',
      },
      {
        kind: 'changed',
        description: 'Document ?compress=gzip framing in docs/remote-protocol-v1.md',
      },
    ],
  },
  {
    version: '0.1.168',
    tag: 'v0.1.168',
    date: 'Dec 29, 2026',
    title: 'Windows x64 Preview Release & Kite Relay v15',
    items: [
      {
        kind: 'added',
        description: 'Publish Windows 10/11 (x64) NSIS preview installer with SHA-256 checksum, Minisign updater signature, and GitHub Releases auto-updater feed',
      },
      {
        kind: 'changed',
        description: 'Migrate Kite Hub and Kite Relay defaults, placeholders, and remote protocol documentation from hub.kitecode.dev to tunnel.kitecode.dev',
      },
      {
        kind: 'fixed',
        description: 'Expand Desktop QR pairing encoder (qrSvg.ts) and URI budget (auth.rs) from Version 10 to ISO/IEC 18004 Version 15 Level M so long Kite Relay pairing URIs render cleanly',
      },
      {
        kind: 'fixed',
        description: 'Support /r/<nodeId> relay path prefixes in Desktop RemoteNodeStore URL normalization and pairing URI parsing (client.rs)',
      },
    ],
  },
  {
    version: '0.1.167',
    tag: 'v0.1.167',
    date: 'Dec 29, 2026',
    title: 'Kite Relay clean candidate URLs',
    items: [
      {
        kind: 'changed',
        description: 'Stop advertising Tailscale `*.ts.net` and `100.64.0.0/10` candidate URLs from Desktop when Tailscale mode is `off` so Kite Mobile uses Kite Relay (`hub.kitecode.dev/r/<nodeId>`) and LAN cleanly without legacy Tailscale routes lingering.',
      },
    ],
  },
  {
    version: '0.1.166',
    tag: 'v0.1.166',
    date: 'Dec 28, 2026',
    title: 'Kite Hub (hub.kitecode.dev), Binary Reverse Relay & Living Chat Tasks',
    items: [
      {
        kind: 'added',
        description: 'Native high-throughput binary multiplexed reverse relay (/ws/relay and /r/<nodeId>/*) with automatic Desktop outbound tunnel to hub.kitecode.dev and zero-re-pair endpoint sync',
      },
      {
        kind: 'added',
        description: 'Promote Kite Relay and kitecode.dev as primary external access in Remote Settings while keeping Tailscale available under an optional Advanced disclosure',
      },
      {
        kind: 'added',
        description: 'Unified single-line collapsible ChatWorkGroup folding and burst-anchored relocating living task list across thread, agent, and subagent transcripts',
      },
      {
        kind: 'fixed',
        description: 'Re-export Unix private file and directory permission helpers in persist.rs for clean Linux headless server builds',
      },
    ],
  },
  {
    version: '0.1.165',
    tag: 'v0.1.165',
    date: 'Dec 28, 2026',
    title: 'Idle RAM, Startup Speed & Multi-Thread Optimization',
    items: [
      {
        kind: 'added',
        description: 'Streaming v2 allowlist thread stubs + covering SQLite index idx_threads_updated_summary (cuts 2,252-thread boot DB scan 247.5x from 3,278ms to 13.2ms and shrinks stubs >34x)',
      },
      {
        kind: 'fixed',
        description: 'Eliminate kite-core --daemon split-brain startup race by binding named pipe first (single-instance ownership) without loading full PersistStores',
      },
      {
        kind: 'fixed',
        description: 'Remove unbounded full-item transcript cloning from THREAD_INDEX in favor of scalar metadata and SQLite FTS5',
      },
      {
        kind: 'changed',
        description: 'Slim initial frontend boot bundle by 1.7 MB (-24.6%) by severing eager @pierre/highlights and react-markdown preloads and lazy-loading BrowserView, LayoutShellComposer, BottomDrawerHost, VoiceOverlayHost, and NotificationsView',
      },
      {
        kind: 'changed',
        description: 'Add gzip cold-blob compaction for settled SQLite threads (3.2x ratio on settled blobs), incremental auto_vacuum, tighter SQLite pool pragmas, and automatic pre-reconcile backup pruning (max 2 lightweight snapshots)',
      },
      {
        kind: 'changed',
        description: 'Right-size Rust and frontend multi-thread LRU caches, back off idle live-runs polling to 30s, throttle multi-workspace git focus refreshes, resolve cached npx MCP servers directly to node, and remove 1.45 MB of unused legacy PNG assets',
      },
    ],
  },
  {
    version: '0.1.164',
    tag: 'v0.1.164',
    date: 'Dec 27, 2026',
    title: 'Safe Send-While-Compacting, Subtle Compaction Divider, and Aligned Tasks HUD',
    items: [
      {
        kind: 'added',
        description: 'Queue prompts sent during active context compaction without cancelling compaction, disable Steer and destructive Send now while keeping Edit and Remove available, and automatically dispatch queued prompts once compaction settles (including across thread switches and compaction fallback).',
      },
      {
        kind: 'changed',
        description: 'Make the inline compaction divider more compact and subtle in chat transcripts and suppress the duplicate Working activity indicator while compaction is running.',
      },
      {
        kind: 'fixed',
        description: 'Keep the chat transcript scrollbar flush against the right edge when the top-right Tasks HUD is open, and align the transcript, composer, and Jump-to-latest control along a shared gutter column.',
      },
    ],
  },
  {
    version: '0.1.163',
    tag: 'v0.1.163',
    date: 'Dec 27, 2026',
    title: 'Smooth Chat Scroll, Lag-Free Sidebars, and Clean Command Rows',
    items: [
      {
        kind: 'changed',
        description: 'Improve long-chat scrolling fluidity with measured-height viewport virtualization (> 40 rows), overscan hysteresis, plain semantic transcript rows, passive rAF-coalesced scroll tracking, an isolated Jump-to-latest control, and resting backdrop-filter suppression on hidden turn actions.',
      },
      {
        kind: 'changed',
        description: 'Eliminate RightDock opening lag with GPU-composited transitions, cached left-sidebar width tracking, warm SWR and shell-catalog hydration for the default Agents panel, and deferred background IPC calls.',
      },
      {
        kind: 'changed',
        description: 'Keep the Left Sidebar warm on hide and reopen with GPU transitions and deferred activity polling instead of unmounting and recreating the full sidebar DOM tree.',
      },
      {
        kind: 'changed',
        description: 'Remove colored status pill badges from standalone command rows in chat transcripts while preserving plain status verbs, muted durations, and expandable output drawers.',
      },
      {
        kind: 'fixed',
        description: 'Keep the lateral Turn Rail aligned with virtualized long transcripts so clicking offscreen user turns jumps accurately without layout thrashing.',
      },
    ],
  },
  {
    version: '0.1.162',
    tag: 'v0.1.162',
    date: 'Dec 27, 2026',
    title: 'Chat Tasks HUD, Flat Tool Rows, Full Turn Rail and Stable Diff Totals',
    items: [
      {
        kind: 'changed',
        description: 'Dock the chat Tasks HUD to the top-right of wide transcripts with a unified collapsible card header and zero transcript overlap.',
      },
      {
        kind: 'changed',
        description: 'Restore flat borderless standalone tool and file-edit rows while keeping inline +N -M diff stats, exit status badges, and indented diff/terminal drawers.',
      },
      {
        kind: 'fixed',
        description: 'Show every human user turn dot in the lateral turn rail on collapsed tail-sliced chats and expand and jump directly on click.',
      },
      {
        kind: 'fixed',
        description: 'Keep composer ChangedFilesCard totals accumulated across the full conversation and consistent between collapsed, frame-0, streaming, and expanded states, preserving tail-slice indices across metadata updates and local stubs.',
      },
      {
        kind: 'added',
        description: 'Keep Swarm native in the RightDock sidebar with Three.js 3D pedestals and portrait-first spatial layout.',
      },
    ],
  },
  {
    version: '0.1.161',
    tag: 'v0.1.161',
    date: 'Dec 26, 2026',
    title: 'Runtime Fluidity & Instant Thread Switching',
    items: [
      {
        kind: 'changed',
        description: 'perf: eliminate global StatusBar/observer forced layout reflows and isolate left-sidebar AgentStatusIndicator dots on compositor layers with zero localStorage reads',
      },
      {
        kind: 'changed',
        description: 'perf: decouple App shell subscriptions, gate hidden mod timers, and add O(1) in-memory LRU caching + lazy companion split cold-restore for Workbench',
      },
      {
        kind: 'changed',
        description: 'perf: remove ChatView DOM doubling, tighten initial transcript window, deduplicate loadChatThread IPCs, and coalesce subagent/swarm events on a 75ms scheduler',
      },
      {
        kind: 'changed',
        description: 'perf: materialize SQLite summary_json + updated_at index + lossless >64KB cold-blob offloading, decouple persist/projection locks, and migrate 51 blocking Tauri commands to async spawn_blocking',
      },
    ],
  },
  {
    version: '0.1.160',
    tag: 'v0.1.160',
    date: 'Dec 26, 2026',
    title: 'Browser DPI & Warm Switching, Diffs UX, Auto-Archive & Unread Dot Fix',
    items: [
      {
        kind: 'fixed',
        description: 'Preserved the sidebar and agent-rail unread green dot and finished sort order across background auto and idle compaction without duplicate settle notifications.',
      },
      {
        kind: 'added',
        description: 'Hardened embedded browser viewport DPI scaling, CDP action resilience, and warm surface switching when opening threads with active browser agents.',
      },
      {
        kind: 'added',
        description: 'Upgraded Diffs review UX with checkpoint diffs, worker-pool rendering, narrow toolbar polish, eager diff stat badges, and per-action thread navigation.',
      },
      {
        kind: 'added',
        description: 'Added configurable chat auto-archive with Settings controls and confirmation modal.',
      },
      {
        kind: 'fixed',
        description: 'Hid the composer execution host selector after a thread starts and on remote threads.',
      },
    ],
  },
  {
    version: '0.1.159',
    tag: 'v0.1.159',
    date: 'Dec 26, 2026',
    title: 'Permissions & Agents Inbox Precision Console Overhaul',
    items: [
      {
        kind: 'changed',
        description: 'Redesigned permission and dangerous-command approval cards (ChatApprovalCard, MandateApprovalCard, BrowserApprovalBanner) with quiet translucent console surfaces, a 2px left semantic rail, mono evidence trays, and flat high-contrast action controls.',
      },
      {
        kind: 'added',
        description: 'Styled ComposerPendingUserInputPanel into a native console card with numbered keyboard keycaps (1-9), multi-select toggling, and working custom-answer submission.',
      },
      {
        kind: 'changed',
        description: 'Unified the Agents side Inbox (AgentControlPanel & AgentCockpitPanel) onto a single 36px header, removed the 360px width cap and dashed empty wireframe boxes, and added complete English/Spanish localization across Cockpit, Status Strip, and Settings Drill-In.',
      },
      {
        kind: 'changed',
        description: 'Redesigned the full-view Agents Triage Inbox onto a single compact command bar and hairline master-detail layout, and extracted agent-proposal-detail.css.',
      },
      {
        kind: 'added',
        description: 'Added read-only git_workbench_worktree_diff IPC to hydrate real worktree file trees and unified diffs inside Agents Triage Ready to Review.',
      },
      {
        kind: 'fixed',
        description: 'Prevented asynchronous diff hydration in ReadyToReviewTab from clearing draft steer text while typing.',
      },
    ],
  },
  {
    version: '0.1.158',
    tag: 'v0.1.158',
    date: 'Dec 26, 2026',
    title: 'Embedded Browser Overhaul, Studio 3D Presets, Unified Auth and Actionable KiteSpace',
    items: [
      {
        kind: 'fixed',
        description: 'Harden embedded browser single-view auto-reuse, tab lifecycle, resize/viewport resolution sync, stale freeze backdrop eviction, and compact narrow dock tabs',
      },
      {
        kind: 'added',
        description: 'Ship actionable KiteSpace Spaces lifecycle, unified Spaces mod, and swarm/campaign bridges',
      },
      {
        kind: 'added',
        description: 'Add Studio 3D bot presets, appearance controls, swarm pack overrides, live fluidity budget, perf HUD, and avatar interactions',
      },
      {
        kind: 'added',
        description: 'Unify Antigravity credential session and Account Vault sync across desktop accounts',
      },
      {
        kind: 'added',
        description: 'Add Customizations shell entry with LayoutPreviewHud, AgentHoverCard, file path copy trigger, workspace branch grouping in thread roster, and plugin sidecar availability diagnostics',
      },
      {
        kind: 'fixed',
        description: 'Harden chat context pipeline, turn settle, global run events, preview curated CDN asset notices, and sidebar resize aria-valuenow updates',
      },
    ],
  },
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
  ...RELEASES_125_TO_149,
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
