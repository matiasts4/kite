import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { SidecarPanelView } from './SidecarPanelView';
import { DockNewTabMenu } from '../dock/DockNewTabMenu';
import { RightDock } from '../RightDock';
import { STORAGE_KEY_TABS } from '../dock/dockConfig';
import {
  clearKnownSidecars,
  consumePendingSidecarRequest,
  OPEN_RIGHT_DOCK_SIDECAR_EVENT,
  openSidecarInRightDock,
  parseSidecarUri,
  registerKnownSidecars,
} from '../../lib/sidecarNav';
import type { SidecarStatusSnapshot } from '../../lib/ipc/pluginRuntime';
import * as pluginRuntime from '../../lib/ipc/pluginRuntime';
import * as androidQaIpc from '../../lib/ipc/androidQa';
import * as nativeSwarmIpc from '../../lib/ipc/nativeSwarm';

const androidEventListeners = new Map<string, Array<(ev: { payload: unknown }) => void>>();

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (eventName: string, cb: (ev: { payload: unknown }) => void) => {
    const arr = androidEventListeners.get(eventName) ?? [];
    arr.push(cb);
    androidEventListeners.set(eventName, arr);
    return () => {
      const next = (androidEventListeners.get(eventName) ?? []).filter((fn) => fn !== cb);
      androidEventListeners.set(eventName, next);
    };
  }),
}));

vi.mock('../../lib/ipc/androidQa', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/ipc/androidQa')>();
  return {
    ...actual,
    getAndroidQaState: vi.fn(),
    takeoverAndroidQa: vi.fn(),
    resumeAndroidQa: vi.fn(),
    getAndroidCostMetrics: vi.fn(),
  };
});

vi.mock('../../lib/ipc/nativeSwarm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/ipc/nativeSwarm')>();
  return {
    ...actual,
    getThreadNativeSwarmInfo: vi.fn(),
    openNativeSwarmConversation: vi.fn(),
  };
});

vi.mock('../../lib/ipc/pluginRuntime', () => ({
  runSidecarAction: vi.fn(),
  fetchSidecarLogs: vi.fn(),
  listUiSidecars: vi.fn(),
  diagnoseSidecarAvailability: vi.fn(),
  getPluginRuntimeSettings: vi.fn(),
  savePluginRuntimeSettings: vi.fn(),
  setInstalledPluginEnabled: vi.fn(),
  pluginMcpAppListEntrypoints: vi.fn(),
  pluginMcpAppReadResource: vi.fn(),
  pluginMcpAppCallTool: vi.fn(),
}));
vi.mock('./plugins/McpAppFrame', () => ({
  McpAppFrame: (props: { serverName: string; resourceUri: string; toolName?: string }) => (
    <div
      data-testid="mock-mcp-app-frame"
      data-server={props.serverName}
      data-uri={props.resourceUri}
      data-tool={props.toolName}
    />
  ),
}));
vi.mock('./BrowserView', () => ({
  BrowserView: () => <div data-testid="mock-browser-view" />,
}));
vi.mock('./FilesView', () => ({
  FilesView: () => <div data-testid="mock-files-view" />,
}));
vi.mock('./diffs/DiffsView', () => ({
  DiffsView: () => <div data-testid="mock-diffs-view" />,
}));
vi.mock('./TicketsView', () => ({
  TicketsView: () => <div data-testid="mock-tickets-view" />,
}));
vi.mock('./subagents/SubagentInspectorView', () => ({
  SubagentInspectorView: () => <div data-testid="mock-subagent-view" />,
}));
vi.mock('./voice/VoiceTranscriptPane', () => ({
  VoiceTranscriptPane: () => <div data-testid="mock-voice-view" />,
}));
vi.mock('../../lib/terminalRegistry', () => ({
  getActiveAgentTerminals: () => [],
}));

const mockedRunSidecarAction = vi.mocked(pluginRuntime.runSidecarAction);
const mockedFetchSidecarLogs = vi.mocked(pluginRuntime.fetchSidecarLogs);
const mockedListUiSidecars = vi.mocked(pluginRuntime.listUiSidecars);
const mockedDiagnoseSidecarAvailability = vi.mocked(pluginRuntime.diagnoseSidecarAvailability);
const mockedGetPluginRuntimeSettings = vi.mocked(pluginRuntime.getPluginRuntimeSettings);
const mockedSavePluginRuntimeSettings = vi.mocked(pluginRuntime.savePluginRuntimeSettings);
const mockedSetInstalledPluginEnabled = vi.mocked(pluginRuntime.setInstalledPluginEnabled);
const mockedListMcpAppEntrypoints = vi.mocked(pluginRuntime.pluginMcpAppListEntrypoints);
const mockedGetAndroidQaState = vi.mocked(androidQaIpc.getAndroidQaState);
const mockedTakeoverAndroidQa = vi.mocked(androidQaIpc.takeoverAndroidQa);
const mockedResumeAndroidQa = vi.mocked(androidQaIpc.resumeAndroidQa);
const mockedGetAndroidCostMetrics = vi.mocked(androidQaIpc.getAndroidCostMetrics);
const mockedGetThreadNativeSwarmInfo = vi.mocked(nativeSwarmIpc.getThreadNativeSwarmInfo);
const mockedOpenNativeSwarmConversation = vi.mocked(nativeSwarmIpc.openNativeSwarmConversation);

function makeSnapshot(overrides: Partial<SidecarStatusSnapshot> = {}): SidecarStatusSnapshot {
  return {
    namespacedId: 'android-cli-plugin/device-hub',
    sidecarId: 'device-hub',
    pluginId: 'android-cli-plugin',
    pluginName: 'android-cli',
    displayName: 'Android Device Hub',
    description: 'Mirror and manage devices',
    hasWebUi: true,
    views: [{ title: 'Device Hub', path: '/', entrypoint: 'aux_pane' }],
    state: 'running',
    pid: 4242,
    upstreamPort: 50001,
    proxyPort: 50002,
    proxyUrl: 'http://127.0.0.1:50002',
    entryUrl: 'http://127.0.0.1:50002/?__kite_token=tok123',
    logPath: 'C:/Users/dev/.kite/sidecar.log',
    restartCount: 0,
    lastError: null,
    startedAtMs: 1700000000000,
    builtin: null,
    ...overrides,
  };
}

describe('sidecarNav URI parser & event queue', () => {
  beforeEach(() => {
    clearKnownSidecars();
    consumePendingSidecarRequest();
  });

  it('parses namespaced and short sidecar:// URIs while preserving query params', () => {
    expect(parseSidecarUri('sidecar://android-cli-plugin/device-hub')).toEqual({
      sidecarId: 'android-cli-plugin/device-hub',
      viewPath: '/',
    });

    expect(parseSidecarUri('sidecar://android-cli-plugin/device-hub/?view=auxpane')).toEqual({
      sidecarId: 'android-cli-plugin/device-hub',
      viewPath: '/?view=auxpane',
    });

    expect(parseSidecarUri('sidecar://android-cli-plugin/device-hub/mirror?device=emulator-5554')).toEqual({
      sidecarId: 'android-cli-plugin/device-hub',
      viewPath: '/mirror?device=emulator-5554',
    });

    expect(parseSidecarUri('sidecar://device-hub?view=auxpane')).toEqual({
      sidecarId: 'device-hub',
      viewPath: '/?view=auxpane',
    });

    expect(parseSidecarUri('sidecar://device-hub/index.html?view=auxpane')).toEqual({
      sidecarId: 'device-hub',
      viewPath: '/index.html?view=auxpane',
    });

    registerKnownSidecars([{ namespacedId: 'android-cli-plugin/device-hub', sidecarId: 'device-hub' }]);
    expect(parseSidecarUri('sidecar://device-hub/mirror?view=auxpane')).toEqual({
      sidecarId: 'device-hub',
      viewPath: '/mirror?view=auxpane',
    });

    expect(parseSidecarUri('https://example.com')).toBeNull();
    expect(parseSidecarUri('sidecar://')).toBeNull();
  });

  it('queues pending sidecar request and dispatches OPEN_RIGHT_DOCK_SIDECAR_EVENT', () => {
    const listener = vi.fn();
    window.addEventListener(OPEN_RIGHT_DOCK_SIDECAR_EVENT, listener);

    openSidecarInRightDock({
      sidecarId: 'android-cli-plugin/device-hub',
      viewPath: '/?view=auxpane',
      title: 'Device Hub',
      workspaceId: 'ws-1',
    });

    expect(listener).toHaveBeenCalledTimes(1);
    const ev = listener.mock.calls[0][0] as CustomEvent;
    expect(ev.detail).toEqual({
      sidecarId: 'android-cli-plugin/device-hub',
      viewPath: '/?view=auxpane',
      title: 'Device Hub',
      workspaceId: 'ws-1',
    });

    expect(consumePendingSidecarRequest()).toEqual({
      sidecarId: 'android-cli-plugin/device-hub',
      viewPath: '/?view=auxpane',
      title: 'Device Hub',
      workspaceId: 'ws-1',
    });
    expect(consumePendingSidecarRequest()).toBeNull();

    window.removeEventListener(OPEN_RIGHT_DOCK_SIDECAR_EVENT, listener);
  });
});

describe('SidecarPanelView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedFetchSidecarLogs.mockResolvedValue([]);
    mockedListUiSidecars.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('opens on mount, polls at 1500ms while starting, then renders iframe once running', async () => {
    vi.useFakeTimers();

    const startingSnap = makeSnapshot({ state: 'starting' });
    const runningSnap = makeSnapshot({
      state: 'running',
      entryUrl: 'http://127.0.0.1:50002/?view=auxpane&__kite_token=tok123',
    });

    mockedRunSidecarAction.mockResolvedValueOnce(startingSnap);
    mockedListUiSidecars.mockResolvedValueOnce([runningSnap]);
    mockedRunSidecarAction.mockResolvedValueOnce(runningSnap);

    await act(async () => {
      render(
        <SidecarPanelView
          sidecarId="android-cli-plugin/device-hub"
          viewPath="/?view=auxpane"
          workspaceId="ws-1"
        />,
      );
      await Promise.resolve();
    });

    expect(mockedRunSidecarAction).toHaveBeenCalledWith(
      'android-cli-plugin/device-hub',
      'open',
      { viewPath: '/?view=auxpane', workspaceId: 'ws-1' },
    );
    expect(screen.getByTestId('sidecar-status-dot')).toHaveAttribute('data-state', 'starting');
    expect(screen.getByText(/Starting Device Hub/i)).toBeInTheDocument();
    expect(screen.queryByTitle('Device Hub')).not.toBeInTheDocument();

    // Advance 1500ms to trigger startup readiness poll
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });

    expect(mockedListUiSidecars).toHaveBeenCalledWith('ws-1');
    const iframe = screen.getByTitle('Device Hub') as HTMLIFrameElement;
    expect(iframe).toBeInTheDocument();
    expect(iframe.tagName).toBe('IFRAME');
    expect(iframe.className).toBe('sidecar-panel__frame');
    expect(iframe.src).toBe('http://127.0.0.1:50002/?view=auxpane&__kite_token=tok123');
    expect(screen.getByTestId('sidecar-status-dot')).toHaveAttribute('data-state', 'running');

    // Fast 1500ms polling has stopped: advancing 1500ms more should NOT trigger another listUiSidecars call
    const callsAtReady = mockedListUiSidecars.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(mockedListUiSidecars).toHaveBeenCalledTimes(callsAtReady);
  });

  it('renders pointer-events resize shield only while isResizing is true', async () => {
    mockedRunSidecarAction.mockResolvedValue(makeSnapshot({ state: 'running' }));

    const { rerender } = render(
      <SidecarPanelView
        sidecarId="android-cli-plugin/device-hub"
        isResizing={false}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTitle('Device Hub')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('sidecar-resize-shield')).toBeNull();

    rerender(
      <SidecarPanelView
        sidecarId="android-cli-plugin/device-hub"
        isResizing={true}
      />,
    );

    expect(screen.getByTestId('sidecar-resize-shield')).toBeInTheDocument();
  });

  it('supports Reload, Stop/Start toggle, Restart, and Logs drawer', async () => {
    const runningSnap = makeSnapshot({ state: 'running' });
    const stoppedSnap = makeSnapshot({ state: 'stopped', pid: null, entryUrl: null });
    const restartedSnap = makeSnapshot({ state: 'running', restartCount: 1 });

    mockedRunSidecarAction
      .mockResolvedValueOnce(runningSnap)
      .mockResolvedValueOnce(stoppedSnap)
      .mockResolvedValueOnce(runningSnap)
      .mockResolvedValueOnce(restartedSnap);
    mockedFetchSidecarLogs.mockResolvedValue(['[stdout] listening on 50001', '[stdout] ready']);

    render(
      <SidecarPanelView
        sidecarId="android-cli-plugin/device-hub"
        workspaceId="ws-9"
      />,
    );

    const frameBefore = (await screen.findByTitle('Device Hub')) as HTMLIFrameElement;
    fireEvent.click(screen.getByRole('button', { name: 'Reload panel' }));
    const frameAfterReload = screen.getByTitle('Device Hub') as HTMLIFrameElement;
    expect(frameAfterReload).not.toBe(frameBefore);

    // Stop sidecar -> honest stopped state with Start button
    fireEvent.click(screen.getByRole('button', { name: 'Stop sidecar' }));
    expect(await screen.findByText(/Device Hub is stopped/i)).toBeInTheDocument();
    expect(mockedRunSidecarAction).toHaveBeenCalledWith(
      'android-cli-plugin/device-hub',
      'stop',
      { workspaceId: 'ws-9' },
    );

    // Start from stopped card
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => {
      expect(screen.getByTitle('Device Hub')).toBeInTheDocument();
    });
    expect(mockedRunSidecarAction).toHaveBeenCalledWith(
      'android-cli-plugin/device-hub',
      'start',
      { viewPath: undefined, workspaceId: 'ws-9' },
    );

    // Restart sidecar
    fireEvent.click(screen.getByRole('button', { name: 'Restart sidecar' }));
    await waitFor(() => {
      expect(mockedRunSidecarAction).toHaveBeenCalledWith(
        'android-cli-plugin/device-hub',
        'restart',
        { viewPath: undefined, workspaceId: 'ws-9' },
      );
    });

    // Toggle Logs drawer
    fireEvent.click(screen.getByRole('button', { name: 'Toggle logs' }));
    const drawer = await screen.findByTestId('sidecar-logs-drawer');
    expect(drawer).toBeInTheDocument();
    expect(mockedFetchSidecarLogs).toHaveBeenCalledWith('android-cli-plugin/device-hub', 200);
    await waitFor(() => {
      expect(drawer).toHaveTextContent('[stdout] listening on 50001');
    });
  });

  it('renders honest crashed state with actionable Retry and View Logs actions', async () => {
    mockedRunSidecarAction
      .mockResolvedValueOnce(
        makeSnapshot({
          state: 'crashed',
          entryUrl: null,
          lastError: 'Address already in use on loopback socket',
        }),
      )
      .mockResolvedValueOnce(makeSnapshot({ state: 'running' }));
    mockedFetchSidecarLogs.mockResolvedValue(['[stderr] fatal startup error']);

    render(<SidecarPanelView sidecarId="android-cli-plugin/device-hub" />);

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByText('Address already in use on loopback socket')).toBeInTheDocument();
    expect(screen.getByTestId('sidecar-status-dot')).toHaveAttribute('data-state', 'crashed');

    fireEvent.click(screen.getByRole('button', { name: 'View Logs' }));
    const drawer = await screen.findByTestId('sidecar-logs-drawer');
    await waitFor(() => {
      expect(drawer).toHaveTextContent('[stderr] fatal startup error');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(screen.getByTitle('Device Hub')).toBeInTheDocument();
    });
  });
});

describe('DockNewTabMenu Extensions section', () => {
  it('renders Extensions section with live status dots when sidecars are provided', () => {
    const onOpenSidecarTab = vi.fn();
    const sidecars = [
      makeSnapshot({ state: 'running' }),
      makeSnapshot({
        namespacedId: 'echo-plugin/echo-ui',
        sidecarId: 'echo-ui',
        displayName: 'Echo UI',
        views: [],
        state: 'crashed',
      }),
    ];

    render(
      <DockNewTabMenu
        isOpen={true}
        onClose={vi.fn()}
        highlightedMenuId={null}
        setHighlightedMenuId={vi.fn()}
        onOpenStandardTab={vi.fn()}
        sidecars={sidecars}
        onOpenSidecarTab={onOpenSidecarTab}
      />,
    );

    expect(screen.getByText('Extensions')).toBeInTheDocument();
    const deviceHubItem = screen.getByText('Device Hub').closest('[role="menuitem"]');
    const echoItem = screen.getByText('Echo UI').closest('[role="menuitem"]');
    expect(deviceHubItem).not.toBeNull();
    expect(echoItem).not.toBeNull();
    expect(deviceHubItem?.querySelector('[data-state="running"]')).not.toBeNull();
    expect(echoItem?.querySelector('[data-state="crashed"]')).not.toBeNull();

    fireEvent.click(deviceHubItem!);
    expect(onOpenSidecarTab).toHaveBeenCalledWith(sidecars[0]);
  });
});

describe('RightDock sidecar integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    clearKnownSidecars();
    consumePendingSidecarRequest();
    mockedFetchSidecarLogs.mockResolvedValue([]);
    mockedListUiSidecars.mockResolvedValue([makeSnapshot({ state: 'running' })]);
    mockedRunSidecarAction.mockResolvedValue(makeSnapshot({ state: 'running' }));
    mockedListMcpAppEntrypoints.mockResolvedValue([]);
  });

  it('consumes queued sidecar request on mount, persists schema v5 tab, and renders SidecarPanelView', async () => {
    openSidecarInRightDock({
      sidecarId: 'android-cli-plugin/device-hub',
      viewPath: '/?view=auxpane',
      title: 'Device Hub',
      workspaceId: 'ws-dock',
    });

    render(<RightDock visible={true} onClose={vi.fn()} workspaceId="ws-dock" />);

    const panel = await screen.findByTestId('sidecar-panel-view');
    expect(panel).toHaveAttribute('data-sidecar-id', 'android-cli-plugin/device-hub');
    expect(await screen.findByTitle('Device Hub')).toBeInTheDocument();

    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY_TABS) || '{}');
    expect(stored.schemaVersion).toBe(5);
    expect(stored.selectedId).toBe('sidecar:android-cli-plugin/device-hub');
    expect(stored.tabs.some((t: any) => t.id === 'sidecar:android-cli-plugin/device-hub')).toBe(true);
  });

  it('opens sidecar from Extensions section in New tab menu and logs listUiSidecars errors with console.warn', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockedListUiSidecars
      .mockRejectedValueOnce(new Error('runtime unavailable'))
      .mockResolvedValue([makeSnapshot({ state: 'running' })]);

    render(<RightDock visible={true} onClose={vi.fn()} workspaceId="ws-menu" />);

    await waitFor(() => {
      expect(warnSpy).toHaveBeenCalledWith(
        '[RightDock] Failed to load UI sidecars:',
        expect.any(Error),
      );
    });

    fireEvent.click(screen.getByLabelText('New tab'));
    const extensionRow = await screen.findByText('Device Hub');
    fireEvent.click(extensionRow.closest('[role="menuitem"]')!);

    expect(await screen.findByTestId('sidecar-panel-view')).toBeInTheDocument();
    warnSpy.mockRestore();
  });

  it('opens an MCP App entrypoint from New tab menu into McpAppFrame', async () => {
    mockedListUiSidecars.mockResolvedValue([]);
    mockedListMcpAppEntrypoints.mockResolvedValue([
      {
        id: 'demo-plugin:server:inspector',
        pluginId: 'demo-plugin',
        pluginName: 'Demo Plugin',
        serverName: 'demo-server',
        toolName: 'inspector',
        title: 'Demo Inspector',
        description: 'Inspect state',
        resourceUri: 'ui://demo-server/inspector.html',
        surface: 'aux_pane',
      },
    ]);

    render(<RightDock visible={true} onClose={vi.fn()} workspaceId="ws-app" />);

    fireEvent.click(screen.getByLabelText('New tab'));
    const entryRow = await screen.findByText('Demo Inspector');
    fireEvent.click(entryRow.closest('[role="menuitem"]')!);

    const frame = await screen.findByTestId('mock-mcp-app-frame');
    expect(frame).toHaveAttribute('data-server', 'demo-server');
    expect(frame).toHaveAttribute('data-uri', 'ui://demo-server/inspector.html');
  });

  it('does not probe MCP App entrypoints until the New tab menu is opened', async () => {
    mockedListUiSidecars.mockResolvedValue([makeSnapshot({ state: 'stopped', entryUrl: null })]);
    mockedListMcpAppEntrypoints.mockResolvedValue([]);

    render(<RightDock visible={true} onClose={vi.fn()} workspaceId="ws-lazy" />);

    await waitFor(() => {
      expect(mockedListUiSidecars).toHaveBeenCalledWith('ws-lazy');
    });
    expect(mockedListMcpAppEntrypoints).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText('New tab'));
    await waitFor(() => {
      expect(mockedListMcpAppEntrypoints).toHaveBeenCalledWith('ws-lazy');
    });
  });

  it('stops a UI sidecar when its last RightDock tab is closed', async () => {
    openSidecarInRightDock({
      sidecarId: 'android-cli-plugin/device-hub',
      viewPath: '/?view=auxpane',
      title: 'Device Hub',
      workspaceId: 'ws-close',
    });

    render(<RightDock visible={true} onClose={vi.fn()} workspaceId="ws-close" />);

    expect(await screen.findByTestId('sidecar-panel-view')).toBeInTheDocument();
    mockedRunSidecarAction.mockClear();

    fireEvent.click(screen.getByRole('button', { name: 'Close Device Hub' }));

    await waitFor(() => {
      expect(mockedRunSidecarAction).toHaveBeenCalledWith(
        'android-cli-plugin/device-hub',
        'stop',
        { workspaceId: 'ws-close' },
      );
    });
  });

  it('renders live Android agent aura, takeover/resume controls, cost strip, and RightDock sidecar badge', async () => {
    const win = window as Window & { __TAURI_INTERNALS__?: unknown };
    const prevTauri = win.__TAURI_INTERNALS__;
    win.__TAURI_INTERNALS__ = {};
    androidEventListeners.clear();

    const activeSession = {
      deviceSerial: 'emulator-5554',
      package: 'dev.kite.mobile',
      activity: 'MainActivity',
      agentActive: true,
      activeAction: 'batch',
      pausedForAuth: false,
      sensitiveKind: null,
      takeoverRequested: false,
      crashCount: 0,
      visitedScreens: ['android://dev.kite.mobile/MainActivity'],
      updatedAtMs: 1700000000000,
    };
    const pausedSession = {
      ...activeSession,
      agentActive: false,
      activeAction: null,
      pausedForAuth: true,
      sensitiveKind: 'biometric_or_keyguard',
    };

    mockedRunSidecarAction.mockResolvedValue(makeSnapshot({ state: 'running' }));
    mockedGetAndroidQaState.mockResolvedValue({
      ok: true,
      sessions: [activeSession],
      activeCount: 1,
      pausedCount: 0,
    });
    mockedTakeoverAndroidQa.mockResolvedValue({
      ok: true,
      sessions: [{ ...activeSession, agentActive: false, takeoverRequested: true }],
      activeCount: 0,
      pausedCount: 0,
    });
    mockedResumeAndroidQa.mockResolvedValue({
      ok: true,
      sessions: [{ ...activeSession, agentActive: false, pausedForAuth: false, takeoverRequested: false }],
      activeCount: 0,
      pausedCount: 0,
    });
    mockedGetAndroidCostMetrics.mockResolvedValue({
      ok: true,
      lifetime: {
        runs: 1,
        actionCount: 4,
        rawTokens: 2000,
        deliveredTokens: 320,
        tokensSaved: 1680,
        savingsPercent: 84,
        screenshotCount: 1,
        screenshotDedupHits: 1,
        recipeReplays: 2,
        axStubs: 1,
        axDiffs: 2,
        chromeStrips: 1,
        baselineUsd: 0.04,
        actualUsd: 0.008,
        savedUsd: 0.032,
        costReductionPct: 80,
      },
      session: {
        runs: 1,
        actionCount: 4,
        rawTokens: 2000,
        deliveredTokens: 320,
        tokensSaved: 1680,
        savingsPercent: 84,
        screenshotCount: 1,
        screenshotDedupHits: 1,
        recipeReplays: 2,
        axStubs: 1,
        axDiffs: 2,
        chromeStrips: 1,
        baselineUsd: 0.04,
        actualUsd: 0.008,
        savedUsd: 0.032,
        costReductionPct: 80,
      },
      recentRuns: [],
      pricing: [],
    });

    try {
      openSidecarInRightDock({
        sidecarId: 'android-cli-plugin/device-hub',
        viewPath: '/',
        title: 'Device Hub',
        workspaceId: 'ws-android',
      });

      render(<RightDock visible={true} onClose={vi.fn()} workspaceId="ws-android" />);

      const stopBtn = await screen.findByTestId('sidecar-android-takeover-btn');
      expect(stopBtn).toBeInTheDocument();
      expect(screen.getByTestId('right-dock-sidecar-badge')).toBeInTheDocument();

      const body = document.querySelector('[data-agent-controlled="true"]');
      expect(body).not.toBeNull();

      // Toggle Android cost strip
      fireEvent.click(screen.getByTestId('sidecar-android-cost-btn'));
      expect(await screen.findByTestId('browser-cost-strip')).toBeInTheDocument();

      // Take manual control
      fireEvent.click(stopBtn);
      await waitFor(() => {
        expect(mockedTakeoverAndroidQa).toHaveBeenCalledWith('emulator-5554');
      });
      expect(await screen.findByTestId('sidecar-android-agent-banner')).toBeInTheDocument();

      // Simulate paused-for-auth update via Tauri event and resume
      act(() => {
        for (const cb of androidEventListeners.get('android:session-updated') ?? []) {
          cb({
            payload: {
              sessions: [pausedSession],
              activeCount: 0,
              pausedCount: 1,
            },
          });
        }
      });

      const banner = await screen.findByTestId('sidecar-android-agent-banner');
      expect(banner.textContent).toContain('Paused for auth');
      expect(banner.textContent).toContain('biometric_or_keyguard');

      fireEvent.click(screen.getByTestId('sidecar-android-resume-btn'));
      await waitFor(() => {
        expect(mockedResumeAndroidQa).toHaveBeenCalledWith('emulator-5554');
      });
    } finally {
      if (prevTauri === undefined) {
        delete win.__TAURI_INTERNALS__;
      } else {
        win.__TAURI_INTERNALS__ = prevTauri;
      }
    }
  });
});

describe('Native Swarm bridge & helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    consumePendingSidecarRequest();
    mockedFetchSidecarLogs.mockResolvedValue([]);
    mockedListUiSidecars.mockResolvedValue([]);
  });

  it('normalizes file:// URIs, detects native swarm sidecars, and maps Kite theme CSS tokens', () => {
    expect(nativeSwarmIpc.isNativeSwarmSidecar('swarm/swarm_board')).toBe(true);
    expect(nativeSwarmIpc.isNativeSwarmSidecar('SWARM_BOARD')).toBe(true);
    expect(nativeSwarmIpc.isNativeSwarmSidecar('android-cli-plugin/device-hub')).toBe(false);

    expect(nativeSwarmIpc.fileUriToLocalPath('file:///C:/Users/dev/my%20file.ts')).toBe(
      'C:/Users/dev/my file.ts',
    );
    expect(nativeSwarmIpc.fileUriToLocalPath('file:///home/dev/repo/app.ts')).toBe(
      '/home/dev/repo/app.ts',
    );
    expect(nativeSwarmIpc.fileUriToLocalPath('https://example.com/a.ts')).toBeNull();
    expect(nativeSwarmIpc.fileUriToLocalPath('javascript:alert(1)')).toBeNull();
    expect(nativeSwarmIpc.fileUriToLocalPath('file://remote-host/share/a.ts')).toBeNull();

    const fakeRoot = document.createElement('div');
    fakeRoot.setAttribute('data-theme', 'dark');
    fakeRoot.style.setProperty('--background', '#101216');
    fakeRoot.style.setProperty('--text-primary', '#f4f5f7');
    fakeRoot.style.setProperty('--accent', '#3b82f6');
    const vars = nativeSwarmIpc.buildSidecarThemeCssVariables(fakeRoot);
    expect(vars['--background']).toBe('#101216');
    expect(vars['--foreground']).toBe('#f4f5f7');
    expect(vars['--primary']).toBe('#3b82f6');
    expect(Object.keys(vars)).toEqual([
      '--background',
      '--foreground',
      '--card',
      '--card-foreground',
      '--popover',
      '--popover-foreground',
      '--primary',
      '--primary-foreground',
      '--secondary',
      '--secondary-foreground',
      '--muted',
      '--muted-foreground',
      '--accent',
      '--accent-foreground',
      '--destructive',
      '--border',
      '--input',
      '--ring',
      '--font-family',
      '--font-mono',
    ]);
  });

  it('bridges theme-change, conversation-change, toggle-conversation, and toggle-aux-pane with source check', async () => {
    const win = window as unknown as { __TAURI_INTERNALS__?: unknown };
    const prevTauri = win.__TAURI_INTERNALS__;
    win.__TAURI_INTERNALS__ = {};
    androidEventListeners.clear();

    mockedRunSidecarAction.mockResolvedValue(
      makeSnapshot({
        namespacedId: 'swarm/swarm_board',
        sidecarId: 'swarm_board',
        pluginId: 'swarm',
        pluginName: 'swarm',
        displayName: 'Swarm Board',
        views: [{ title: 'Swarm', path: '/', entrypoint: 'aux_pane' }],
        state: 'running',
      }),
    );
    mockedGetThreadNativeSwarmInfo
      .mockResolvedValueOnce({
        ok: true,
        threadId: 'thread-agy-1',
        provider: 'antigravity',
        providerSessionId: 'conv-native-1',
        hasNativeSwarm: true,
        sidecarId: 'swarm/swarm_board',
      })
      .mockResolvedValueOnce({
        ok: true,
        threadId: 'thread-agy-1',
        provider: 'antigravity',
        providerSessionId: 'conv-native-2',
        hasNativeSwarm: true,
        sidecarId: 'swarm/swarm_board',
      });
    mockedOpenNativeSwarmConversation.mockResolvedValue({
      ok: true,
      threadId: 'thread-worker-9',
      existing: false,
      memberName: 'researcher',
    });

    const onOpenFileInEditor = vi.fn();
    const selectedThreads: string[] = [];
    const onSelectThread = (ev: Event) => {
      const detail = (ev as CustomEvent<{ threadId?: string }>).detail;
      if (detail?.threadId) selectedThreads.push(detail.threadId);
    };
    window.addEventListener('kite:select-thread', onSelectThread);

    try {
      render(
        <SidecarPanelView
          sidecarId="swarm/swarm_board"
          title="Swarm"
          workspaceId="ws-swarm"
          selectedThreadId="thread-agy-1"
          onOpenFileInEditor={onOpenFileInEditor}
        />,
      );

      const iframe = (await screen.findByTitle('Swarm')) as HTMLIFrameElement;
      const postMessageSpy = vi.fn();
      const mockContentWindow = { postMessage: postMessageSpy } as unknown as Window;
      Object.defineProperty(iframe, 'contentWindow', {
        configurable: true,
        get: () => mockContentWindow,
      });

      await waitFor(() => {
        expect(mockedGetThreadNativeSwarmInfo).toHaveBeenCalledWith('thread-agy-1');
      });

      fireEvent.load(iframe);
      expect(postMessageSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'theme-change',
          payload: expect.objectContaining({
            cssVariables: expect.objectContaining({ '--background': expect.any(String) }),
          }),
        }),
        '*',
      );
      expect(postMessageSpy).toHaveBeenCalledWith(
        {
          type: 'conversation-change',
          payload: { conversationId: 'conv-native-1' },
        },
        '*',
      );

      // Theme change event pushes updated CSS variables
      postMessageSpy.mockClear();
      act(() => {
        window.dispatchEvent(new CustomEvent('kite:theme-changed'));
      });
      expect(postMessageSpy).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'theme-change' }),
        '*',
      );

      // Spoofed message from a different source must be ignored
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: { type: 'toggle-aux-pane', payload: { tabType: 'fileView', uri: 'file:///C:/evil.ts' } },
            source: window,
          }),
        );
      });
      expect(onOpenFileInEditor).not.toHaveBeenCalled();

      // Preload ready from iframe posts theme + conversation
      postMessageSpy.mockClear();
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: { type: 'sidecar-preload-ready' },
            source: mockContentWindow,
          }),
        );
      });
      expect(postMessageSpy).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'theme-change' }),
        '*',
      );
      expect(postMessageSpy).toHaveBeenCalledWith(
        { type: 'conversation-change', payload: { conversationId: 'conv-native-1' } },
        '*',
      );

      // toggle-aux-pane opens local file in editor
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              type: 'toggle-aux-pane',
              payload: { tabType: 'fileView', uri: 'file:///C:/repo/src/app.ts' },
            },
            source: mockContentWindow,
          }),
        );
      });
      expect(onOpenFileInEditor).toHaveBeenCalledWith('C:/repo/src/app.ts');

      // toggle-conversation opens worker thread and selects it
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              type: 'toggle-conversation',
              payload: { conversationId: 'worker-conv-9' },
            },
            source: mockContentWindow,
          }),
        );
      });
      await waitFor(() => {
        expect(mockedOpenNativeSwarmConversation).toHaveBeenCalledWith({
          conversationId: 'worker-conv-9',
          parentThreadId: 'thread-agy-1',
          workspaceId: 'ws-swarm',
        });
      });
      await waitFor(() => {
        expect(selectedThreads).toContain('thread-worker-9');
      });

      // Tauri chat-swarm-event re-resolves conversationId and pushes update
      postMessageSpy.mockClear();
      act(() => {
        for (const cb of androidEventListeners.get('chat-swarm-event') ?? []) {
          cb({ payload: { kind: 'swarmStateUpdated', threadId: 'thread-agy-1' } });
        }
      });
      await waitFor(() => {
        expect(postMessageSpy).toHaveBeenCalledWith(
          { type: 'conversation-change', payload: { conversationId: 'conv-native-2' } },
          '*',
        );
      });
    } finally {
      window.removeEventListener('kite:select-thread', onSelectThread);
      if (prevTauri === undefined) {
        delete win.__TAURI_INTERNALS__;
      } else {
        win.__TAURI_INTERNALS__ = prevTauri;
      }
    }
  });

  it('auto-reveals swarm/swarm_board in RightDock once per native swarm event', async () => {
    const win = window as unknown as { __TAURI_INTERNALS__?: unknown };
    const prevTauri = win.__TAURI_INTERNALS__;
    win.__TAURI_INTERNALS__ = {};
    androidEventListeners.clear();

    const swarmSnap = makeSnapshot({
      namespacedId: 'swarm/swarm_board',
      sidecarId: 'swarm_board',
      pluginId: 'swarm',
      pluginName: 'swarm',
      displayName: 'Swarm Board',
      views: [{ title: 'Swarm', path: '/', entrypoint: 'aux_pane' }],
      state: 'running',
    });
    mockedListUiSidecars.mockResolvedValue([swarmSnap]);
    mockedRunSidecarAction.mockResolvedValue(swarmSnap);
    mockedGetThreadNativeSwarmInfo.mockResolvedValue({
      ok: true,
      threadId: 'thread-agy-auto',
      provider: 'antigravity',
      providerSessionId: 'conv-auto-1',
      hasNativeSwarm: true,
      sidecarId: 'swarm/swarm_board',
    });

    try {
      render(
        <RightDock
          visible={true}
          onClose={vi.fn()}
          workspaceId="ws-auto"
          selectedThreadId="thread-agy-auto"
        />,
      );

      await waitFor(() => {
        expect((androidEventListeners.get('chat-swarm-event') ?? []).length).toBeGreaterThan(0);
      });

      act(() => {
        for (const cb of androidEventListeners.get('chat-swarm-event') ?? []) {
          cb({
            payload: {
              kind: 'swarmStateUpdated',
              threadId: 'thread-agy-auto',
              swarmState: { swarmId: 'swarm-native-1', engine: 'native', title: 'Swarm', members: [], posts: [], channels: [] },
            },
          });
        }
      });

      expect(await screen.findByTitle('Swarm')).toBeInTheDocument();
      const panel = await screen.findByTestId('sidecar-panel-view');
      expect(panel).toHaveAttribute('data-sidecar-id', 'swarm/swarm_board');
    } finally {
      if (prevTauri === undefined) {
        delete win.__TAURI_INTERNALS__;
      } else {
        win.__TAURI_INTERNALS__ = prevTauri;
      }
    }
  });
});

describe('SidecarPanelView unavailable recovery states', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedFetchSidecarLogs.mockResolvedValue([]);
    mockedListUiSidecars.mockResolvedValue([]);
    mockedGetPluginRuntimeSettings.mockResolvedValue({
      enableSharedSystemRoots: false,
      extraPluginDirs: [],
      autoStartUiSidecars: false,
    });
    mockedSavePluginRuntimeSettings.mockImplementation(async (next) => next);
    mockedSetInstalledPluginEnabled.mockResolvedValue([]);
  });

  it('renders calm sharedRootsDisabled state (not Crashed) and recovers in 1 click', async () => {
    mockedRunSidecarAction
      .mockRejectedValueOnce(new Error("Sidecar 'android-cli-plugin/device-hub' was not found among active plugins."))
      .mockResolvedValueOnce(makeSnapshot({ state: 'running' }));
    mockedDiagnoseSidecarAvailability.mockResolvedValueOnce({
      requestedId: 'android-cli-plugin/device-hub',
      resolvedNamespacedId: 'android-cli-plugin/device-hub',
      status: 'sharedRootsDisabled',
      pluginId: 'android-cli-plugin',
      pluginName: 'android-cli-plugin',
      pluginDisplayName: 'Android CLI',
      sidecarDisplayName: 'Device Hub',
      source: 'sharedSystem',
      rootPath: 'C:/Users/dev/.gemini/config/plugins/android-cli-plugin',
      sharedRootsEnabled: false,
      reason: 'Hidden because external host plugins are disabled.',
    });

    render(<SidecarPanelView sidecarId="android-cli-plugin/device-hub" workspaceId="ws-1" />);

    const unavailable = await screen.findByTestId('sidecar-unavailable-state');
    expect(unavailable).toHaveAttribute('data-availability-status', 'sharedRootsDisabled');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByTestId('sidecar-status-dot')).toHaveAttribute('data-state', 'unavailable');

    fireEvent.click(screen.getByTestId('sidecar-enable-shared-roots-btn'));

    await waitFor(() => {
      expect(mockedSavePluginRuntimeSettings).toHaveBeenCalledWith(
        expect.objectContaining({ enableSharedSystemRoots: true }),
        'ws-1',
      );
    });
    expect(await screen.findByTitle('Device Hub')).toBeInTheDocument();
  });

  it('renders pluginDisabled state and recovers via 1-click Enable plugin', async () => {
    mockedRunSidecarAction
      .mockRejectedValueOnce(new Error("Plugin 'Android CLI' is disabled."))
      .mockResolvedValueOnce(makeSnapshot({ state: 'running' }));
    mockedDiagnoseSidecarAvailability.mockResolvedValueOnce({
      requestedId: 'android-cli-plugin/device-hub',
      resolvedNamespacedId: 'android-cli-plugin/device-hub',
      status: 'pluginDisabled',
      pluginId: 'android-cli-plugin',
      pluginName: 'android-cli-plugin',
      pluginDisplayName: 'Android CLI',
      sidecarDisplayName: 'Device Hub',
      source: 'sharedSystem',
      rootPath: 'C:/Users/dev/.gemini/config/plugins/android-cli-plugin',
      sharedRootsEnabled: true,
      reason: "Plugin 'Android CLI' is disabled.",
    });

    render(<SidecarPanelView sidecarId="android-cli-plugin/device-hub" workspaceId="ws-2" />);

    const unavailable = await screen.findByTestId('sidecar-unavailable-state');
    expect(unavailable).toHaveAttribute('data-availability-status', 'pluginDisabled');

    fireEvent.click(screen.getByTestId('sidecar-enable-plugin-btn'));

    await waitFor(() => {
      expect(mockedSetInstalledPluginEnabled).toHaveBeenCalledWith('android-cli-plugin', true, 'ws-2');
    });
    expect(await screen.findByTitle('Device Hub')).toBeInTheDocument();
  });

  it('renders notInstalled state with Browse Plugins and Close tab actions, and auto-recovers on kite:plugins-updated', async () => {
    const onCloseTab = vi.fn();
    mockedRunSidecarAction
      .mockRejectedValueOnce(new Error("Sidecar 'missing-plugin/ui' was not found among active plugins."))
      .mockResolvedValueOnce(makeSnapshot({ namespacedId: 'missing-plugin/ui', sidecarId: 'ui', state: 'running' }));
    mockedDiagnoseSidecarAvailability.mockResolvedValueOnce({
      requestedId: 'missing-plugin/ui',
      status: 'notInstalled',
      sharedRootsEnabled: true,
      reason: "Sidecar 'missing-plugin/ui' was not found in any installed plugin.",
    });

    render(<SidecarPanelView sidecarId="missing-plugin/ui" onCloseTab={onCloseTab} />);

    const unavailable = await screen.findByTestId('sidecar-unavailable-state');
    expect(unavailable).toHaveAttribute('data-availability-status', 'notInstalled');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('sidecar-close-tab-btn'));
    expect(onCloseTab).toHaveBeenCalledTimes(1);

    // Simulating an external plugin install/toggle in Marketplace revives the open sidecar automatically.
    act(() => {
      window.dispatchEvent(new CustomEvent('kite:plugins-updated'));
    });

    await waitFor(() => {
      expect(mockedRunSidecarAction).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByTitle('Device Hub')).toBeInTheDocument();
  });
});
