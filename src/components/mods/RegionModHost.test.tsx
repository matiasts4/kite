import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAppLocaleForTests, setAppLocale } from '../../lib/i18n';
import * as showCanvasIpc from '../../lib/ipc/showCanvas';
import * as oddTrackerIpc from '../../lib/ipc/oddTracker';
import * as ticketsIpc from '../../lib/ipc/tickets';
import { clearShowViewsCache } from '../../lib/show/showStore';
import {
  getModHostSnapshot,
  resetModHostStoreForTests,
} from '../../lib/mods/modHostContext';
import {
  dispatchModIntent,
} from '../../lib/mods/modIntentDispatcher';
import {
  hasModRenderer,
  registerModRendererComponent,
  unregisterModRenderer,
} from '../../lib/mods/modRendererRegistry';
import {
  registerInstalledMod,
  resetModRegistryForTests,
} from '../../lib/mods/modRegistry';
import {
  disableMod,
  enableMod,
  resetRegionModsState,
  setModRegion,
} from '../../lib/mods/modRuntime';
import type { KiteModManifest } from '../../lib/mods/modTypes';
import type { ModRuntimeDataContext } from './DeclarativeModRenderer';
import { RegionModHost } from './RegionModHost';
import { registerBuiltInModRenderers } from './registerBuiltInModRenderers';
import { SidebarModStrip } from './SidebarModStrip';
import {
  WorkspaceStatusBar,
  computeToastBottomOffset,
  resolveStatusBarMounted,
  shouldTickSessionElapsed,
} from './WorkspaceStatusBar';
import { useModHostDataPublisher } from '../app/useModHostDataPublisher';

vi.mock('../views/SidecarPanelView', () => ({
  SidecarPanelView: ({
    sidecarId,
    viewPath,
    title,
    workspaceId,
  }: {
    sidecarId: string;
    viewPath?: string;
    title?: string;
    workspaceId?: string | null;
  }) => (
    <div
      data-testid="sidecar-panel-view"
      data-sidecar-id={sidecarId}
      data-view-path={viewPath ?? ''}
      data-title={title ?? ''}
      data-workspace-id={workspaceId ?? ''}
    >
      Sidecar Panel Mock
    </div>
  ),
}));

vi.mock('../views/plugins/McpAppFrame', () => ({
  McpAppFrame: ({
    serverName,
    resourceUri,
    toolName,
    title,
    mode,
  }: {
    serverName: string;
    resourceUri: string;
    toolName?: string;
    title?: string;
    mode?: string;
  }) => (
    <div
      data-testid="mcp-app-frame"
      data-server-name={serverName}
      data-resource-uri={resourceUri}
      data-tool-name={toolName ?? ''}
      data-title={title ?? ''}
      data-mode={mode ?? ''}
    >
      MCP App Frame Mock
    </div>
  ),
}));

const TEST_DATA: ModRuntimeDataContext = {
  workspaceName: 'kite',
  workspaceChangedCount: 4,
  agentsTotalCount: 3,
  agentsRunningCount: 1,
  agentsNeedsYouCount: 0,
  threadsTotalCount: 9,
  threadsActiveTitle: 'Active Thread',
  quotasSummaryPct: 42,
  quotasStatusTone: 'ok',
  quotasActiveLabel: 'Claude 42%',
  tasksPendingCount: 2,
  tasksInProgressCount: 1,
  tasksCompletedCount: 5,
  sessionElapsedLabel: '12m',
  skillsTotalCount: 8,
};

const SIDEBAR_CUSTOM_MOD: KiteModManifest = {
  schemaVersion: 1,
  id: 'git-pulse',
  name: 'Git Pulse',
  version: '1.0.0',
  description: 'Shows modified file count in sidebar.',
  author: 'Kite Code',
  minKiteVersion: '0.1.0',
  category: 'telemetry',
  runtimeKind: 'declarative',
  tags: ['git'],
  iconName: 'git-diff',
  allowedRegions: ['sidebar', 'status-bar'],
  defaultRegion: 'sidebar',
  dataSources: ['workspace'],
  widgets: [
    {
      id: 'changed-files',
      kind: 'metric-row',
      label: 'Changed Files',
      dataKey: 'workspace.changedCount',
      action: 'panel.open:diffs',
      compactInStatusBar: true,
    },
  ],
};

describe('RegionModHost, WorkspaceStatusBar, and SidebarModStrip (S4)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetAppLocaleForTests();
    clearShowViewsCache();
    resetModRegistryForTests();
    resetRegionModsState();
    resetModHostStoreForTests();
    registerBuiltInModRenderers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetAppLocaleForTests();
  });

  it('returns null on sidebar and status-bar when no mods are enabled (zero DOM footprint)', () => {
    const onAction = vi.fn();
    const { container: sidebarContainer } = render(
      <RegionModHost region="sidebar" data={TEST_DATA} onAction={onAction} />
    );
    expect(sidebarContainer.firstChild).toBeNull();

    const { container: statusContainer } = render(
      <WorkspaceStatusBar
        data={TEST_DATA}
        onAction={onAction}
        activeLayoutName="Default"
        activeLayoutId="default"
        statusBarVisibleByLayout={false}
      />
    );
    expect(statusContainer.firstChild).toBeNull();

    const { container: stripContainer } = render(
      <SidebarModStrip data={TEST_DATA} onAction={onAction} />
    );
    expect(stripContainer.firstChild).toBeNull();
  });

  it('reacts to enabling, moving regions, and disabling mods live', () => {
    const onAction = vi.fn();
    registerInstalledMod({
      ...SIDEBAR_CUSTOM_MOD,
      id: 'status-pulse',
      allowedRegions: ['right-dock', 'status-bar'],
      allowedSlots: ['right-dock', 'status-bar'],
      defaultRegion: 'right-dock',
    });
    render(<RegionModHost region="status-bar" data={TEST_DATA} onAction={onAction} />);
    expect(screen.queryByTestId('region-mod-host-status-bar')).toBeNull();

    act(() => {
      enableMod('status-pulse', 'status-bar');
    });
    expect(screen.getByTestId('region-mod-host-status-bar')).toBeTruthy();
    expect(screen.getByTestId('declarative-mod-status-pulse')).toBeTruthy();

    act(() => {
      setModRegion('status-pulse', 'right-dock');
    });
    expect(screen.queryByTestId('region-mod-host-status-bar')).toBeNull();

    act(() => {
      disableMod('status-pulse');
    });
    expect(screen.queryByTestId('region-mod-host-status-bar')).toBeNull();
  });

  it('renders specific modId in right-dock host', () => {
    const onAction = vi.fn();
    render(
      <RegionModHost region="right-dock" modId="skills" data={TEST_DATA} onAction={onAction} />
    );

    expect(screen.getByTestId('region-mod-host-right-dock-skills')).toBeTruthy();
    expect(screen.getByTestId('declarative-mod-skills')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Abrir Skills' }));
    expect(onAction).toHaveBeenCalledWith('panel.open:skills');
  });

  it('renders WorkspaceStatusBar when layout shows status bar or status-bar mod is active', () => {
    const onAction = vi.fn();
    render(
      <WorkspaceStatusBar
        data={TEST_DATA}
        onAction={onAction}
        activeLayoutName="Obsidian Grid"
        activeLayoutId="obsidian-grid"
        statusBarVisibleByLayout={true}
      />
    );

    expect(screen.getByTestId('workspace-status-bar')).toBeTruthy();
    expect(screen.getByTestId('status-bar-baseline-telemetry')).toBeTruthy();

    const layoutPill = screen.getByTestId('workspace-status-bar-layout-pill');
    expect(layoutPill.textContent).toContain('Obsidian Grid');
    fireEvent.click(layoutPill);
    expect(onAction).toHaveBeenCalledWith('settings.open:customizations');

    act(() => {
      registerInstalledMod({
        ...SIDEBAR_CUSTOM_MOD,
        id: 'status-pulse',
        allowedRegions: ['right-dock', 'status-bar'],
        allowedSlots: ['right-dock', 'status-bar'],
        defaultRegion: 'right-dock',
      });
      enableMod('status-pulse', 'status-bar');
    });
    expect(screen.queryByTestId('status-bar-baseline-telemetry')).toBeNull();
    expect(screen.getByTestId('declarative-mod-status-pulse')).toBeTruthy();
  });

  it('renders collapsible SidebarModStrip when sidebar mod is enabled', () => {
    const onAction = vi.fn();
    act(() => {
      registerInstalledMod(SIDEBAR_CUSTOM_MOD);
      enableMod('git-pulse', 'sidebar');
    });

    render(<SidebarModStrip data={TEST_DATA} onAction={onAction} />);
    expect(screen.getByTestId('sidebar-mod-strip')).toBeTruthy();
    expect(screen.getByTestId('declarative-mod-git-pulse')).toBeTruthy();

    const toggle = screen.getByTestId('sidebar-mod-strip-toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('declarative-mod-git-pulse')).toBeNull();

    fireEvent.click(toggle);
    expect(screen.getByTestId('declarative-mod-git-pulse')).toBeTruthy();
  });

  it('lazy-mounts installed interactive Mods with full-bleed host class and dispatches kite:open-mod-tab from secondary projections', async () => {
    const onAction = vi.fn();
    const openEvents: string[] = [];
    const listener = (ev: Event) => {
      const modId = (ev as CustomEvent<{ modId?: string }>).detail?.modId;
      if (modId) openEvents.push(modId);
    };
    window.addEventListener('kite:open-mod-tab', listener);

    try {
      const focusTimerManifest: KiteModManifest = {
        schemaVersion: 1,
        id: 'focus-timer',
        name: 'Focus Timer',
        version: '1.0.0',
        description: 'Pomodoro and stopwatch focus timer.',
        author: 'Kite Code',
        minKiteVersion: '0.1.0',
        category: 'workflow',
        runtimeKind: 'declarative',
        tags: ['focus', 'timer'],
        iconName: 'timer',
        allowedRegions: ['right-dock', 'status-bar', 'sidebar'],
        defaultRegion: 'right-dock',
        dataSources: ['workspace'],
        widgets: [
          {
            id: 'focus-status',
            kind: 'status-pill',
            label: 'Focus Timer',
            dataKey: 'session.elapsedLabel',
            compactInStatusBar: true,
          },
        ],
      };

      act(() => {
        registerInstalledMod(focusTimerManifest);
        enableMod('focus-timer', 'status-bar');
      });

      const { rerender } = render(
        <RegionModHost region="right-dock" modId="focus-timer" data={TEST_DATA} onAction={onAction} />
      );

      const dockHost = screen.getByTestId('region-mod-host-right-dock-focus-timer');
      expect(dockHost.className).toContain('kite-region-mod-host--interactive');
      expect(await screen.findByTestId('mod-focus-timer')).toBeTruthy();

      rerender(<RegionModHost region="status-bar" data={TEST_DATA} onAction={onAction} />);
      const statusChip = await screen.findByTestId('mod-focus-timer-statusbar');
      fireEvent.click(statusChip);
      expect(openEvents).toEqual(['focus-timer']);
    } finally {
      window.removeEventListener('kite:open-mod-tab', listener);
    }
  });

  it('uses semantic .kite-mod-tone--ok class (never .kite-mod-pill--ok) on WorkspaceStatusBar running chip', () => {
    render(
      <WorkspaceStatusBar
        data={{ ...TEST_DATA, agentsRunningCount: 2 }}
        onAction={vi.fn()}
        activeLayoutName="Focus Studio"
        activeLayoutId="focus-studio"
        statusBarVisibleByLayout={true}
      />
    );

    const baseline = screen.getByTestId('status-bar-baseline-telemetry');
    const runningChip = baseline.querySelector('.kite-mod-tone--ok');
    expect(runningChip).not.toBeNull();
    expect(runningChip?.textContent).toContain('2 running');
    expect(baseline.querySelector('.kite-mod-pill--ok')).toBeNull();
  });

  it('persists SidebarModStrip collapse state in localStorage and caps strip height in mods.css', async () => {
    const onAction = vi.fn();
    act(() => {
      registerInstalledMod(SIDEBAR_CUSTOM_MOD);
      enableMod('git-pulse', 'sidebar');
    });

    const first = render(<SidebarModStrip data={TEST_DATA} onAction={onAction} />);
    const toggle = screen.getByTestId('sidebar-mod-strip-toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    first.unmount();

    // Remounting reads persisted collapsed state
    render(<SidebarModStrip data={TEST_DATA} onAction={onAction} />);
    expect(screen.getByTestId('sidebar-mod-strip-toggle').getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('declarative-mod-git-pulse')).toBeNull();

    const fsSpecifier = ['node', 'fs'].join(':');
    const fsMod = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const modsCss = fsMod.readFileSync('src/components/mods/mods.css', 'utf8');
    expect(modsCss).toMatch(/\.kite-sidebar-mod-strip\s*\{[^}]*max-height:\s*36%/s);
    expect(modsCss).toMatch(/\.kite-sidebar-mod-strip\s*\{[^}]*overflow-y:\s*auto/s);
  });

  it('returns null cleanly from SidebarModStrip when all mounted sidebar widgets collapse to empty', async () => {
    vi.spyOn(showCanvasIpc, 'listShowViews').mockResolvedValue([]);
    act(() => {
      enableMod('show', 'sidebar');
    });

    const { container, rerender } = render(
      <SidebarModStrip
        data={TEST_DATA}
        onAction={vi.fn()}
        threadId="thread-empty"
        effectiveMode="chat"
      />
    );

    await waitFor(() => {
      expect(showCanvasIpc.listShowViews).toHaveBeenCalledWith('thread-empty');
    });
    expect(container.firstChild).toBeNull();

    // Also collapses to null in code mode even if thread has views
    vi.spyOn(showCanvasIpc, 'listShowViews').mockResolvedValue([
      {
        pane: 'kpi-1',
        title: 'KPIs',
        threadId: 'thread-with-view',
        placement: 'right',
        at: 1000,
        updatedAt: 2000,
        blocks: [{ type: 'stats', items: [{ label: 'Tests', value: 10 }] }],
      },
    ]);

    rerender(
      <SidebarModStrip
        data={TEST_DATA}
        onAction={vi.fn()}
        threadId="thread-with-view"
        effectiveMode="code"
      />
    );
    expect(container.firstChild).toBeNull();

    // Switching back to chat mode with active views shows the strip and widget
    rerender(
      <SidebarModStrip
        data={TEST_DATA}
        onAction={vi.fn()}
        threadId="thread-with-view"
        effectiveMode="chat"
      />
    );
    expect(await screen.findByTestId('sidebar-mod-strip')).toBeTruthy();
    expect(await screen.findByTestId('show-sidebar-widget')).toBeTruthy();
  });

  it('computes toast +28px bottom offset and unfrozen sessionElapsed tick condition when status bar or mods are active', () => {
    expect(resolveStatusBarMounted(false, 0)).toBe(false);
    expect(resolveStatusBarMounted(true, 0)).toBe(true);
    expect(resolveStatusBarMounted(false, 1)).toBe(true);

    // Toast offsets: +28px whenever WorkspaceStatusBar is mounted
    expect(computeToastBottomOffset({ isVoiceSessionRunning: false, isStatusBarMounted: false })).toBe(20);
    expect(computeToastBottomOffset({ isVoiceSessionRunning: false, isStatusBarMounted: true })).toBe(48);
    expect(computeToastBottomOffset({ isVoiceSessionRunning: true, isStatusBarMounted: false })).toBe(108);
    expect(computeToastBottomOffset({ isVoiceSessionRunning: true, isStatusBarMounted: true })).toBe(136);

    // sessionElapsed ticks whenever status bar OR any active mod is enabled (even on default layout)
    expect(shouldTickSessionElapsed({ isStatusBarMounted: false, hasAnyEnabledMod: false })).toBe(false);
    expect(shouldTickSessionElapsed({ isStatusBarMounted: false, hasAnyEnabledMod: true })).toBe(true);
    expect(shouldTickSessionElapsed({ isStatusBarMounted: true, hasAnyEnabledMod: false })).toBe(true);
  });

  it('registers all active built-in renderers via registerModRenderer and supports dynamic custom renderers', () => {
    for (const id of ['odd-tracker', 'show', 'focus-timer', 'scratchpad', 'kite-verse']) {
      expect(hasModRenderer(id)).toBe(true);
    }
    expect(hasModRenderer('bomb-sprint')).toBe(false);

    const customManifest: KiteModManifest = {
      ...SIDEBAR_CUSTOM_MOD,
      id: 'custom-registered-mod',
      name: 'Custom Registered',
      allowedRegions: ['right-dock', 'sidebar'],
    };
    act(() => {
      registerInstalledMod(customManifest);
      registerModRendererComponent('custom-registered-mod', ({ manifest, region }) => (
        <div data-testid="custom-registered-renderer">
          {manifest.name}:{region}
        </div>
      ));
    });

    try {
      const { unmount } = render(
        <RegionModHost
          region="right-dock"
          modId="custom-registered-mod"
          data={TEST_DATA}
          onAction={vi.fn()}
        />
      );
      expect(screen.getByTestId('custom-registered-renderer').textContent).toBe(
        'Custom Registered:right-dock'
      );
      unmount();
    } finally {
      unregisterModRenderer('custom-registered-mod');
    }
  });

  it('mounts lazy SidecarPanelView and McpAppFrame directly in RegionModHost instead of dashed placeholders', async () => {
    const sidecarManifest: KiteModManifest = {
      ...SIDEBAR_CUSTOM_MOD,
      id: 'sidecar-inspector-mod',
      name: 'Sidecar Inspector',
      runtimeKind: 'sandboxed-sidecar',
      allowedRegions: ['right-dock', 'sidebar'],
      defaultRegion: 'right-dock',
      sandboxRef: { sidecarId: 'plugin-inspector', viewPath: 'overview' },
    };
    const mcpManifest: KiteModManifest = {
      ...SIDEBAR_CUSTOM_MOD,
      id: 'mcp-board-mod',
      name: 'MCP Board',
      runtimeKind: 'sandboxed-mcp',
      allowedRegions: ['right-dock', 'sidebar'],
      defaultRegion: 'right-dock',
      sandboxRef: {
        mcpServerName: 'kite-tasks',
        mcpToolName: 'board_view',
        viewPath: 'board',
      },
    };

    act(() => {
      registerInstalledMod(sidecarManifest);
      registerInstalledMod(mcpManifest);
    });

    const { rerender } = render(
      <RegionModHost
        region="right-dock"
        modId="sidecar-inspector-mod"
        workspaceId="ws-9"
        data={TEST_DATA}
        onAction={vi.fn()}
      />
    );

    const sidecarView = await screen.findByTestId('sidecar-panel-view');
    expect(sidecarView.getAttribute('data-sidecar-id')).toBe('plugin-inspector');
    expect(sidecarView.getAttribute('data-view-path')).toBe('overview');
    expect(sidecarView.getAttribute('data-workspace-id')).toBe('ws-9');
    expect(screen.queryByTestId('mod-sandbox-card-sidecar-inspector-mod')).toBeNull();

    rerender(
      <RegionModHost
        region="right-dock"
        modId="mcp-board-mod"
        workspaceId="ws-9"
        data={TEST_DATA}
        onAction={vi.fn()}
      />
    );

    const mcpView = await screen.findByTestId('mcp-app-frame');
    expect(mcpView.getAttribute('data-server-name')).toBe('kite-tasks');
    expect(mcpView.getAttribute('data-tool-name')).toBe('board_view');
    expect(mcpView.getAttribute('data-resource-uri')).toBe('ui://kite-tasks/board');
    expect(mcpView.getAttribute('data-mode')).toBe('dock');
    expect(screen.queryByTestId('mod-sandbox-card-mcp-board-mod')).toBeNull();
  });

  it('useModHostDataPublisher stays idle when slices unused, publishes live data when required, and wires host intent handlers', async () => {
    const scanOddSpy = vi.spyOn(oddTrackerIpc, 'scanOddSpecs').mockResolvedValue({
      workspacePath: '/repo',
      scannedAtMs: 1000,
      totalOddCount: 1,
      openCount: 1,
      inProgressCount: 1,
      completedCount: 0,
      totalTasks: 4,
      totalCompletedTasks: 1,
      totalPendingTasks: 3,
      specs: [
        {
          slug: 'mods-v2',
          title: 'Mods v2',
          objective: null,
          tier: 'public',
          relativePath: 'odd/tasks/mods-v2.md',
          status: 'in-progress',
          specsCount: 2,
          totalTasks: 4,
          completedTasks: 1,
          pendingTasks: 3,
          progressPct: 25,
          modifiedAtUnixMs: 1000,
          tasks: [],
        },
      ],
    });
    const ticketSpy = vi.spyOn(ticketsIpc, 'getTicketSnapshot').mockResolvedValue({
      schemaVersion: 1,
      revision: 1,
      issues: [],
    });

    const onFocusThread = vi.fn();
    const onFocusAgent = vi.fn();
    const onOpenFile = vi.fn();
    const onOpenBrowserUrl = vi.fn();
    const onResolveApproval = vi.fn();

    const latestRuntimeRef: { current: ModRuntimeDataContext | null } = { current: null };
    const PublisherHarness: React.FC = () => {
      latestRuntimeRef.current = useModHostDataPublisher({
        workspaces: [{ id: 'ws-1', displayName: 'Kite Repo', createdAtUnixMs: 1, lastOpenedAtUnixMs: 1, pinned: false, available: true }],
        selectedWorkspaceId: 'ws-1',
        effectiveDockWorkspaceId: 'ws-1',
        activeGitSummary: {
          isRepo: true,
          branch: 'feat/v2',
          changedCount: 3,
          stagedCount: 1,
          ahead: 1,
          behind: 0,
        },
        agents: [{ id: 'agent-1', name: 'Architect', engine: 'claude', avatar: null, createdAtUnixMs: 1, pinned: false, order: 0 }],
        threads: [
          {
            id: 'thread-1',
            title: 'Build Mod Platform',
            status: 'running',
            unread: true,
            pendingApproval: { requestId: 'appr-7', toolName: 'bash', reason: 'Run tests' },
          },
        ],
        selectedThreadId: 'thread-1',
        workMode: 'chat',
        statusRunningCount: 1,
        statusNeedsYouCount: 1,
        isStatusBarMounted: false,
        workspaceSessions: {},
        onFocusThread,
        onFocusAgent,
        onOpenFile,
        onOpenBrowserUrl,
        onResolveApproval,
      });
      return null;
    };

    render(<PublisherHarness />);

    // Zero mods enabled -> zero eager ODD / tickets IPC calls
    expect(scanOddSpy).not.toHaveBeenCalled();
    expect(ticketSpy).not.toHaveBeenCalled();

    // Enable a mod requiring skills + asks + threads
    act(() => {
      registerInstalledMod({
        ...SIDEBAR_CUSTOM_MOD,
        schemaVersion: 2,
        id: 'triage-v2',
        dataSources: ['skills', 'threads', 'agents'],
        dataSlices: ['skills', 'asks', 'threads', 'git'],
        allowedRegions: ['sidebar'],
        defaultRegion: 'sidebar',
      });
      enableMod('triage-v2', 'sidebar');
    });

    await waitFor(() => {
      expect(getModHostSnapshot().skills.length).toBeGreaterThan(0);
    });
    expect(getModHostSnapshot().asks.length).toBe(1);
    expect(getModHostSnapshot().asks[0]?.id).toBe('appr-7');
    expect(latestRuntimeRef.current?.skillsTotalCount).toBeGreaterThan(0);
    expect(latestRuntimeRef.current?.workspaceChangedCount).toBe(3);

    // Host intent handlers wire cleanly
    act(() => {
      dispatchModIntent({ type: 'thread.focus', threadId: 'thread-1' }, { explicitUserGesture: true });
      dispatchModIntent({ type: 'agent.focus', agentId: 'agent-1', threadId: 'thread-1' }, { explicitUserGesture: true });
      dispatchModIntent({ type: 'file.open', path: 'src/App.tsx', line: 42 }, { explicitUserGesture: true });
      dispatchModIntent({ type: 'url.openBrowser', url: 'http://localhost:5173' }, { explicitUserGesture: true });
      dispatchModIntent(
        { type: 'approval.resolve', approvalId: 'appr-7', decision: 'approve', threadId: 'thread-1' },
        { explicitUserGesture: true }
      );
    });

    expect(onFocusThread).toHaveBeenCalledWith('thread-1');
    expect(onFocusAgent).toHaveBeenCalledWith('agent-1', 'thread-1');
    expect(onOpenFile).toHaveBeenCalledWith('src/App.tsx', 42, undefined);
    expect(onOpenBrowserUrl).toHaveBeenCalledWith('http://localhost:5173');
    expect(onResolveApproval).toHaveBeenCalledWith({
      approvalId: 'appr-7',
      decision: 'approve',
      threadId: 'thread-1',
    });
  });

  it('switches sandboxed status-bar tooltip in RegionModHost live between en and es', () => {
    const mcpManifest: KiteModManifest = {
      ...SIDEBAR_CUSTOM_MOD,
      id: 'sandboxed-status-mod',
      name: 'MCP Tool',
      runtimeKind: 'sandboxed-mcp',
      allowedRegions: ['status-bar'],
      defaultRegion: 'status-bar',
      sandboxRef: { mcpServerName: 'kite-tasks', mcpToolName: 'list' },
    };
    act(() => {
      registerInstalledMod(mcpManifest);
      enableMod('sandboxed-status-mod', 'status-bar');
    });

    render(<RegionModHost region="status-bar" data={TEST_DATA} onAction={vi.fn()} />);

    expect(screen.getByTitle('Open MCP Tool in Dock')).toBeTruthy();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByTitle('Abrir MCP Tool en Dock')).toBeTruthy();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByTitle('Open MCP Tool in Dock')).toBeTruthy();
  });
});
