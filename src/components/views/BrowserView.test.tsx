import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { BrowserSurfaceView } from '../../types';
import {
  acquireBrowserOcclusion,
  getActiveBrowserCutouts,
  isBrowserGloballyOccluded,
  resetBrowserOcclusionForTests,
} from '../../lib/browserOcclusion';
import { requestAttachBrowserSurface } from './browser/browserSurfaceRegistry';
import {
  formatContextCategoryLabel,
  formatContextFeatureLabel,
  formatPercent,
} from '../../lib/contextMonitor';

const ipcMocks = vi.hoisted(() => ({
  listBrowserSurfaces: vi.fn(),
  listBrowserApprovals: vi.fn(),
  resolveBrowserApproval: vi.fn(),
  getBrowserCostMetrics: vi.fn(),
  takeoverBrowserSurface: vi.fn(),
  resumeBrowserSurface: vi.fn(),
  discoverBrowserServers: vi.fn(),
  captureBrowserSurfaceScreenshot: vi.fn(),
  closeBrowserSurface: vi.fn(),
  createBrowserSurface: vi.fn(),
  navigateBrowserSurface: vi.fn(),
  controlBrowserSurface: vi.fn(),
  readBrowserSurface: vi.fn(),
  updateBrowserSurfacePresentation: vi.fn(),
  resizeBrowserSurfaceBounds: vi.fn(async () => ({ ok: true })),
  findInBrowserSurface: vi.fn(),
  getBrowserDiagnostics: vi.fn(),
  clearBrowserSessionData: vi.fn(),
  invokeCommand: vi.fn(),
  setBrowserGlobalOcclusion: vi.fn(async () => ({ ok: true, occluded: false, affected: 0 })),
  isTauriEnvironment: vi.fn(() => false),
  randomUuid: vi.fn(() => 'uuid-test-1'),
}));

const tauriListeners = vi.hoisted(() => new Map<string, Set<(event: { payload: unknown }) => void>>());

vi.mock('../../lib/ipc', () => ipcMocks);
vi.mock('../../lib/terminalLinkNav', () => ({
  openExternalLink: vi.fn(),
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (eventName: string, handler: (event: { payload: unknown }) => void) => {
    let set = tauriListeners.get(eventName);
    if (!set) {
      set = new Set();
      tauriListeners.set(eventName, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
    };
  }),
}));

import { ATTACH_BROWSER_SCREENSHOT_EVENT, BrowserView } from './BrowserView';

function makeSurface(overrides: Partial<BrowserSurfaceView> = {}): BrowserSurfaceView {
  return {
    schemaVersion: 1,
    surfaceId: 'tab-user-1',
    descriptorId: 'desc-user-1',
    workspaceId: 'ws-browser-test',
    revision: 1,
    displayUrl: 'http://localhost:5173/',
    transportSecurity: 'local',
    title: 'Kite App',
    loading: false,
    canGoBack: false,
    canGoForward: false,
    visible: true,
    designMode: false,
    ownerKind: 'user',
    ownerThreadId: null,
    agentActive: false,
    statusPill: null,
    pausedForAuth: false,
    pauseReason: null,
    takeoverRequested: false,
    isolated: false,
    ...overrides,
  };
}

describe('BrowserView (Multi-Tab, Agent Takeover/Resume, Dev-Server Picker & Screenshot Capture)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tauriListeners.clear();
    resetBrowserOcclusionForTests();
    window.localStorage?.clear();
    ipcMocks.isTauriEnvironment.mockReturnValue(false);
    ipcMocks.findInBrowserSurface.mockResolvedValue({ ok: true, activeIndex: 1, totalMatches: 3 });
    ipcMocks.getBrowserDiagnostics.mockResolvedValue({ ok: true, console: [], network: [] });
    ipcMocks.clearBrowserSessionData.mockResolvedValue({ ok: true });
    ipcMocks.listBrowserSurfaces.mockResolvedValue({ surfaces: [] });
    ipcMocks.listBrowserApprovals.mockResolvedValue({ ok: true, pending: [] });
    ipcMocks.resolveBrowserApproval.mockResolvedValue({ ok: true });
    ipcMocks.getBrowserCostMetrics.mockResolvedValue({
      ok: true,
      lifetime: {
        runs: 0,
        actionCount: 0,
        rawTokens: 0,
        deliveredTokens: 0,
        tokensSaved: 0,
        savingsPercent: 0,
        screenshotCount: 0,
        screenshotDedupHits: 0,
        recipeReplays: 0,
        axStubs: 0,
        axDiffs: 0,
        chromeStrips: 0,
        baselineUsd: 0,
        actualUsd: 0,
        savedUsd: 0,
        costReductionPct: 0,
      },
      session: {
        runs: 0,
        actionCount: 0,
        rawTokens: 0,
        deliveredTokens: 0,
        tokensSaved: 0,
        savingsPercent: 0,
        screenshotCount: 0,
        screenshotDedupHits: 0,
        recipeReplays: 0,
        axStubs: 0,
        axDiffs: 0,
        chromeStrips: 0,
        baselineUsd: 0,
        actualUsd: 0,
        savedUsd: 0,
        costReductionPct: 0,
      },
      recentRuns: [],
      pricing: [],
    });
    ipcMocks.discoverBrowserServers.mockResolvedValue({
      servers: [
        {
          url: 'http://localhost:5173',
          host: 'localhost',
          port: 5173,
          frameworkHint: 'Vite',
          titleHint: 'Kite Dev',
          reachable: true,
          source: 'port-probe',
        },
      ],
    });
    ipcMocks.closeBrowserSurface.mockResolvedValue({ closed: true });
    ipcMocks.updateBrowserSurfacePresentation.mockResolvedValue(makeSurface());
    ipcMocks.resizeBrowserSurfaceBounds.mockResolvedValue({ ok: true });
  });

  it('discovers local dev servers on the start screen and toolbar popover', async () => {
    render(<BrowserView workspaceId="ws-start-servers" />);

    await waitFor(() => {
      expect(screen.getByTestId('browser-start-servers')).toBeInTheDocument();
    });
    expect(screen.getByText('Vite :5173')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('browser-local-servers-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('browser-servers-popover')).toBeInTheDocument();
    });
    expect(screen.getByText('http://localhost:5173')).toBeInTheDocument();
  });

  it('renders user and parallel agent tabs, switches tabs, and supports Stop/Take Over and Resume Agent', async () => {
    const userTab = makeSurface({
      surfaceId: 'tab-u1',
      title: 'Docs',
      displayUrl: 'http://localhost:3000/docs',
      ownerKind: 'user',
    });
    const agentTab = makeSurface({
      surfaceId: 'tab-a1',
      descriptorId: 'desc-agent-1',
      title: 'Checkout Flow',
      displayUrl: 'http://localhost:5173/checkout',
      ownerKind: 'agent',
      ownerThreadId: 'thread-qa-1',
      agentActive: true,
      statusPill: 'Step 2/4: fill',
    });
    const takenOverTab = makeSurface({
      ...agentTab,
      ownerKind: 'user',
      agentActive: false,
      takeoverRequested: true,
      statusPill: 'Manual control',
    });
    const resumedTab = makeSurface({
      ...agentTab,
      ownerKind: 'agent',
      agentActive: true,
      takeoverRequested: false,
      pausedForAuth: false,
      statusPill: 'Agent resumed',
    });

    ipcMocks.listBrowserSurfaces.mockResolvedValue({ surfaces: [userTab, agentTab] });
    ipcMocks.takeoverBrowserSurface.mockResolvedValue(takenOverTab);
    ipcMocks.resumeBrowserSurface.mockResolvedValue(resumedTab);

    render(<BrowserView workspaceId="ws-agent-tabs" />);

    await waitFor(() => {
      expect(screen.getByTestId('browser-tabbar')).toBeInTheDocument();
    });
    expect(screen.getByTestId('browser-tab-tab-u1')).toBeInTheDocument();
    expect(screen.getByTestId('browser-tab-tab-a1')).toBeInTheDocument();
    expect(screen.getByText('Agent')).toBeInTheDocument();

    // Switch to the parallel agent tab — zero extra top or bottom bars; edge glow + icon fallback Stop
    fireEvent.click(screen.getByTestId('browser-tab-tab-a1'));
    await waitFor(() => {
      expect(screen.getByTestId('browser-takeover-btn')).toBeInTheDocument();
    });
    expect(screen.getByTestId('browser-takeover-btn')).toHaveAttribute(
      'aria-label',
      'Stop agent control'
    );
    expect(screen.queryByTestId('browser-agent-banner')).toBeNull();
    expect(screen.queryByTestId('browser-agent-control-dock')).toBeNull();
    expect(document.querySelector('.browser-pane-content--agent-controlled')).not.toBeNull();

    // Stop (Take Over)
    fireEvent.click(screen.getByTestId('browser-takeover-btn'));
    await waitFor(() => {
      expect(ipcMocks.takeoverBrowserSurface).toHaveBeenCalledWith('tab-a1');
      expect(screen.getByTestId('browser-resume-btn')).toBeInTheDocument();
    });

    // Resume Agent
    fireEvent.click(screen.getByTestId('browser-resume-btn'));
    await waitFor(() => {
      expect(ipcMocks.resumeBrowserSurface).toHaveBeenCalledWith('tab-a1', 'thread-qa-1');
    });
  });

  it('captures a screenshot and dispatches kite:attach-browser-screenshot for the active thread composer', async () => {
    const activeTab = makeSurface({
      surfaceId: 'tab-cap-1',
      displayUrl: 'http://localhost:5173/preview',
      title: 'Preview',
    });
    ipcMocks.listBrowserSurfaces.mockResolvedValue({ surfaces: [activeTab] });
    ipcMocks.captureBrowserSurfaceScreenshot.mockResolvedValue({
      ok: true,
      surfaceId: 'tab-cap-1',
      mimeType: 'image/png',
      format: 'png',
      sha256: 'abc123',
      dataBase64: 'iVBORw0KGgo=',
    });

    const received: unknown[] = [];
    const listener = (event: Event) => {
      received.push((event as CustomEvent).detail);
    };
    window.addEventListener(ATTACH_BROWSER_SCREENSHOT_EVENT, listener);

    try {
      render(<BrowserView workspaceId="ws-capture-test" />);
      await waitFor(() => {
        expect(screen.getByTestId('browser-tab-tab-cap-1')).toBeInTheDocument();
      });
      fireEvent.click(screen.getByTestId('browser-tab-tab-cap-1'));
      await waitFor(() => {
        expect(screen.getByTestId('browser-capture-screenshot-btn')).not.toBeDisabled();
      });

      fireEvent.click(screen.getByTestId('browser-capture-screenshot-btn'));
      await waitFor(() => {
        expect(ipcMocks.captureBrowserSurfaceScreenshot).toHaveBeenCalledWith('tab-cap-1', 'png', 90);
        expect(received).toHaveLength(1);
      });
      expect(received[0]).toMatchObject({
        dataBase64: 'iVBORw0KGgo=',
        mimeType: 'image/png',
        url: 'http://localhost:5173/preview',
        sha256: 'abc123',
      });
    } finally {
      window.removeEventListener(ATTACH_BROWSER_SCREENSHOT_EVENT, listener);
    }
  });

  it('formats browser:* telemetry categories and features cleanly for ContextTab', () => {
    expect(formatContextCategoryLabel('browser')).toBe('Browser');
    expect(formatContextFeatureLabel('browser:snapshot_stub')).toContain('snapshot');
    expect(formatContextFeatureLabel('browser:ax_diff')).toContain('AX delta');
    expect(formatContextFeatureLabel('browser:chrome_strip')).toContain('chrome');
    expect(formatContextFeatureLabel('browser:network_crush')).toContain('network');
    expect(formatContextFeatureLabel('browser:screenshot_dedup')).toContain('dedup');
    expect(formatContextFeatureLabel('browser:recipe_replay')).toContain('0 tokens');
  });

  it('renders pending approval banner, resolves Allow Once / Allow Domain / Deny, and toggles live cost strip', async () => {
    ipcMocks.listBrowserApprovals.mockResolvedValue({
      ok: true,
      pending: [
        {
          id: 'apr-1',
          kind: 'navigation',
          url: 'https://staging.example.com/app',
          ruleHint: 'https://staging.example.com',
          reason: 'Navigation to staging requires approval',
          surfaceId: 'tab-u1',
          threadId: 'thread-1',
          createdAtMs: 1000,
        },
        {
          id: 'apr-2',
          kind: 'js_eval',
          url: 'http://localhost:5173/',
          ruleHint: 'http://localhost:5173',
          reason: 'JavaScript evaluation requires approval',
          surfaceId: 'tab-u1',
          threadId: 'thread-1',
          createdAtMs: 2000,
        },
      ],
    });
    ipcMocks.getBrowserCostMetrics.mockResolvedValue({
      ok: true,
      lifetime: {
        runs: 1,
        actionCount: 5,
        rawTokens: 15000,
        deliveredTokens: 2100,
        tokensSaved: 12900,
        savingsPercent: 86,
        screenshotCount: 1,
        screenshotDedupHits: 1,
        recipeReplays: 1,
        axStubs: 1,
        axDiffs: 2,
        chromeStrips: 2,
        baselineUsd: 0.05,
        actualUsd: 0.006,
        savedUsd: 0.044,
        costReductionPct: 88,
      },
      session: {
        runs: 1,
        actionCount: 5,
        rawTokens: 15000,
        deliveredTokens: 2100,
        tokensSaved: 12900,
        savingsPercent: 86,
        screenshotCount: 1,
        screenshotDedupHits: 1,
        recipeReplays: 1,
        axStubs: 1,
        axDiffs: 2,
        chromeStrips: 2,
        baselineUsd: 0.05,
        actualUsd: 0.006,
        savedUsd: 0.044,
        costReductionPct: 88,
      },
      recentRuns: [
        {
          sessionId: 'sess-e2e',
          agent: 'browser-agent',
          provider: 'antigravity',
          model: 'gemini-3-flash',
          lastOrigin: 'http://localhost:5173',
          actionCount: 5,
          rawTokens: 15000,
          deliveredTokens: 2100,
          tokensSaved: 12900,
          screenshotCount: 1,
          screenshotDedupHits: 1,
          recipeReplays: 1,
          axStubs: 1,
          axDiffs: 2,
          chromeStrips: 2,
          baselineUsd: 0.05,
          actualUsd: 0.006,
          savedUsd: 0.044,
          costReductionPct: 88,
          startedAt: 100,
          updatedAt: 200,
        },
      ],
      pricing: [],
    });

    render(<BrowserView workspaceId="ws-v2-test" />);

    expect(await screen.findByTestId('browser-approval-banner')).toBeInTheDocument();
    expect(screen.getByText('Domain Approval (+1)')).toBeInTheDocument();

    // BrowserCostStrip is collapsed by default to preserve vertical viewport height
    expect(screen.queryByTestId('browser-cost-strip')).toBeNull();
    const costToggle = screen.getByTestId('browser-cost-toggle-btn');
    expect(costToggle).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(screen.getByTestId('browser-approval-allow-once'));
    await waitFor(() => {
      expect(ipcMocks.resolveBrowserApproval).toHaveBeenCalledWith({
        approvalId: 'apr-1',
        decision: 'allow_once',
      });
    });

    expect(await screen.findByText('JS Eval Approval')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('browser-approval-deny'));
    await waitFor(() => {
      expect(ipcMocks.resolveBrowserApproval).toHaveBeenCalledWith({
        approvalId: 'apr-2',
        decision: 'deny',
      });
    });

    fireEvent.click(costToggle);
    expect(await screen.findByTestId('browser-cost-strip')).toBeInTheDocument();
    expect(screen.getByText(/gemini-3-flash/)).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`${formatPercent(88)} saved`))).toBeInTheDocument();
    expect(costToggle).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(costToggle);
    expect(screen.queryByTestId('browser-cost-strip')).toBeNull();
  });

  it('auto-attaches revealed agent surfaces and shows zero-cost freeze-frame backdrop under global occlusion', async () => {
    const revealedTab = makeSurface({
      surfaceId: 'tab-bg-1',
      descriptorId: 'agent-desc-bg-1',
      title: 'CRM App',
      displayUrl: 'http://localhost:3000/dashboard',
      ownerKind: 'agent',
      agentActive: false,
      statusPill: 'Revealed live',
      visible: false,
    });
    ipcMocks.isTauriEnvironment.mockReturnValue(true);
    ipcMocks.listBrowserSurfaces.mockResolvedValue({ surfaces: [revealedTab] });
    ipcMocks.captureBrowserSurfaceScreenshot.mockResolvedValue({
      ok: true,
      surfaceId: 'tab-bg-1',
      mimeType: 'image/jpeg',
      format: 'jpeg',
      sha256: 'bg123',
      dataBase64: 'ZmFrZWpwZWc=',
    });

    render(<BrowserView workspaceId="ws-reveal-test" />);

    await waitFor(() => {
      expect(screen.getByTestId('browser-tab-tab-bg-1')).toBeInTheDocument();
    });

    act(() => {
      requestAttachBrowserSurface({ surface: revealedTab });
    });

    await waitFor(() => {
      expect(screen.getByTestId('browser-takeover-btn')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('browser-agent-banner')).toBeNull();
    expect(screen.queryByTestId('browser-agent-control-dock')).toBeNull();
    expect(document.querySelector('.browser-pane-content--agent-controlled')).not.toBeNull();

    let release: () => void = () => {};
    act(() => {
      release = acquireBrowserOcclusion('test-resource-monitor');
    });

    await waitFor(() => {
      expect(ipcMocks.captureBrowserSurfaceScreenshot).toHaveBeenCalledWith(
        'tab-bg-1',
        'jpeg',
        92,
        { recordCost: false, maxEdge: 1920 }
      );
      expect(screen.getByTestId('browser-freeze-backdrop')).toBeInTheDocument();
    });

    const hiddenPresentationCalls = ipcMocks.updateBrowserSurfacePresentation.mock.calls.filter(
      ([, , , visible]) => visible === false
    );
    expect(hiddenPresentationCalls).toHaveLength(0);

    act(() => {
      release();
    });

    await waitFor(() => {
      expect(screen.queryByTestId('browser-freeze-backdrop')).toBeNull();
      expect(screen.getByTestId('browser-freeze-underlay')).toBeInTheDocument();
    });
  });

  it('shows agent emulatedViewport pill and dispatches resetViewport on click', async () => {
    const emulatedTab = makeSurface({
      surfaceId: 'tab-emu-1',
      descriptorId: 'desc-emu-1',
      ownerKind: 'agent',
      agentActive: true,
      emulatedViewport: { width: 390, height: 844, mobile: true },
    });
    const clearedTab = makeSurface({
      ...emulatedTab,
      revision: 2,
      emulatedViewport: null,
    });
    ipcMocks.isTauriEnvironment.mockReturnValue(true);
    ipcMocks.listBrowserSurfaces.mockResolvedValue({ surfaces: [emulatedTab] });
    ipcMocks.controlBrowserSurface.mockResolvedValue(clearedTab);

    render(<BrowserView workspaceId="ws-emu-test" />);

    await waitFor(() => {
      expect(screen.getByTestId('browser-tab-tab-emu-1')).toBeInTheDocument();
    });
    act(() => {
      requestAttachBrowserSurface({ surface: emulatedTab });
    });

    const chip = await screen.findByTestId('browser-emulated-viewport-btn');
    expect(chip).toHaveTextContent('390×844');

    fireEvent.click(chip);

    await waitFor(() => {
      expect(ipcMocks.controlBrowserSurface).toHaveBeenCalledWith(
        'tab-emu-1',
        'desc-emu-1',
        'resetViewport'
      );
    });
  });

  it('scopes listBrowserSurfaces and isolates tabs strictly by thread scopeKey', async () => {
    const tabThreadA = makeSurface({
      surfaceId: 'tab-thread-a',
      descriptorId: 'desc-a',
      workspaceId: 'ws-shared',
      ownerThreadId: 'thread-a',
      title: 'Thread A Preview',
    });
    const tabThreadB = makeSurface({
      surfaceId: 'tab-thread-b',
      descriptorId: 'desc-b',
      workspaceId: 'ws-shared',
      ownerThreadId: 'thread-b',
      title: 'Thread B Preview',
    });

    ipcMocks.listBrowserSurfaces.mockImplementation(
      async (_ws: string | null, opts?: { ownerThreadId?: string | null; scope?: string }) => {
        if (opts?.ownerThreadId === 'thread-a') return { surfaces: [tabThreadA] };
        if (opts?.ownerThreadId === 'thread-b') return { surfaces: [tabThreadB] };
        return { surfaces: [] };
      }
    );

    const { rerender } = render(
      <BrowserView workspaceId="ws-shared" scopeKey="thread:thread-a" />
    );

    await waitFor(() => {
      expect(screen.getByTestId('browser-tab-tab-thread-a')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('browser-tab-tab-thread-b')).toBeNull();
    expect(ipcMocks.listBrowserSurfaces).toHaveBeenCalledWith('ws-shared', {
      ownerThreadId: 'thread-a',
      scope: 'thread',
    });

    rerender(<BrowserView workspaceId="ws-shared" scopeKey="thread:thread-b" />);

    await waitFor(() => {
      expect(screen.getByTestId('browser-tab-tab-thread-b')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('browser-tab-tab-thread-a')).toBeNull();
    expect(ipcMocks.listBrowserSurfaces).toHaveBeenCalledWith('ws-shared', {
      ownerThreadId: 'thread-b',
      scope: 'thread',
    });
  });

  it('retains scope tabs and freeze-frame backdrop immediately when switching back across threads', async () => {
    const tabA = makeSurface({
      surfaceId: 'tab-persist-a',
      descriptorId: 'desc-persist-a',
      workspaceId: 'ws-persist',
      ownerThreadId: 'thread-persist-a',
      title: 'Thread A Instant Tab',
    });
    const tabB = makeSurface({
      surfaceId: 'tab-persist-b',
      descriptorId: 'desc-persist-b',
      workspaceId: 'ws-persist',
      ownerThreadId: 'thread-persist-b',
      title: 'Thread B Instant Tab',
    });

    let resolveSecondListA: ((value: { surfaces: BrowserSurfaceView[] }) => void) | null = null;
    let listACount = 0;

    ipcMocks.isTauriEnvironment.mockReturnValue(true);
    ipcMocks.captureBrowserSurfaceScreenshot.mockResolvedValue({
      ok: true,
      mimeType: 'image/jpeg',
      dataBase64: 'ZmFrZS1mcmVlemUtZnJhbWU=',
    });
    ipcMocks.listBrowserSurfaces.mockImplementation(
      async (_ws: string | null, opts?: { ownerThreadId?: string | null }) => {
        if (opts?.ownerThreadId === 'thread-persist-a') {
          listACount += 1;
          if (listACount === 1) return { surfaces: [tabA] };
          return new Promise((resolve) => {
            resolveSecondListA = resolve;
          });
        }
        if (opts?.ownerThreadId === 'thread-persist-b') {
          return { surfaces: [tabB] };
        }
        return { surfaces: [] };
      }
    );

    const { rerender, unmount } = render(
      <BrowserView workspaceId="ws-persist" scopeKey="thread:thread-persist-a" isOccluded={true} />
    );

    await waitFor(() => {
      expect(screen.getByTestId('browser-tab-tab-persist-a')).toBeInTheDocument();
    });

    act(() => {
      requestAttachBrowserSurface({
        surface: tabA,
        ownerThreadId: 'thread-persist-a',
        scopeKey: 'thread:thread-persist-a',
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('browser-freeze-backdrop')).toBeInTheDocument();
    });

    // Switch to thread B, then unmount/remount back onto thread A while listBrowserSurfaces is still pending
    rerender(
      <BrowserView workspaceId="ws-persist" scopeKey="thread:thread-persist-b" isOccluded={false} />
    );
    await waitFor(() => {
      expect(screen.getByTestId('browser-tab-tab-persist-b')).toBeInTheDocument();
    });
    unmount();

    ipcMocks.captureBrowserSurfaceScreenshot.mockClear();
    render(
      <BrowserView workspaceId="ws-persist" scopeKey="thread:thread-persist-a" isOccluded={true} />
    );

    // Cached tab list and decoded freeze-frame backdrop must render synchronously on frame 0
    // before the background listBrowserSurfaces reconciliation resolves.
    expect(screen.getByTestId('browser-tab-tab-persist-a')).toBeInTheDocument();
    expect(screen.getByTestId('browser-freeze-backdrop')).toBeInTheDocument();

    act(() => {
      resolveSecondListA?.({ surfaces: [tabA] });
    });
  });

  it('renders custom Kite navigation error view with retry and localhost server discovery', async () => {
    const erroredTab = makeSurface({
      surfaceId: 'tab-nav-err',
      workspaceId: 'ws-err',
      displayUrl: 'http://localhost:5173/dashboard',
      navigationError: {
        code: 'ERR_CONNECTION_REFUSED',
        title: "Local server isn't running",
        message: 'Nothing is responding at http://localhost:5173/dashboard.',
        url: 'http://localhost:5173/dashboard',
        isLocalhost: true,
        occurredAtMs: Date.now(),
      },
      zoomFactor: 1.2,
    });

    ipcMocks.isTauriEnvironment.mockReturnValue(true);
    ipcMocks.listBrowserSurfaces.mockResolvedValue({ surfaces: [erroredTab] });
    ipcMocks.discoverBrowserServers.mockResolvedValue({
      servers: [{ url: 'http://127.0.0.1:4173/', port: 4173, source: 'probe', frameworkHint: 'Vite' }],
    });
    ipcMocks.controlBrowserSurface.mockResolvedValue({
      ...erroredTab,
      revision: 2,
      navigationError: null,
      zoomFactor: 1,
    });

    render(<BrowserView workspaceId="ws-err" scopeKey="code" isOccluded={false} />);

    await waitFor(() => {
      expect(screen.getByTestId('browser-tab-tab-nav-err')).toBeInTheDocument();
    });

    act(() => {
      requestAttachBrowserSurface({ surface: erroredTab, scopeKey: 'code' });
    });

    await waitFor(() => {
      expect(screen.getByTestId('browser-navigation-error')).toBeInTheDocument();
    });
    expect(screen.getByText('ERR_CONNECTION_REFUSED')).toBeInTheDocument();
    expect(screen.getByText("Local server isn't running")).toBeInTheDocument();
    expect(screen.getByTestId('browser-zoom-reset-btn')).toHaveTextContent('120%');
    expect(screen.getByTestId('browser-devtools-btn')).toBeInTheDocument();
    expect(screen.getByTestId('browser-quote-selection-btn')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('browser-nav-error-retry'));
    await waitFor(() => {
      expect(ipcMocks.controlBrowserSurface).toHaveBeenCalledWith(
        'tab-nav-err',
        erroredTab.descriptorId,
        'reload'
      );
    });
  });

  it('supports omnibox autocomplete suggestions and bookmark star toggle', async () => {
    const activeTab = makeSurface({
      surfaceId: 'tab-omni-1',
      descriptorId: 'desc-omni-1',
      workspaceId: 'ws-omni',
      displayUrl: 'https://docs.example.com/guide',
      title: 'Example Guide',
    });
    ipcMocks.isTauriEnvironment.mockReturnValue(true);
    ipcMocks.listBrowserSurfaces.mockResolvedValue({ surfaces: [activeTab] });

    render(<BrowserView workspaceId="ws-omni" />);

    await waitFor(() => {
      expect(screen.getByTestId('browser-tab-tab-omni-1')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('browser-tab-tab-omni-1'));

    const bookmarkBtn = await screen.findByTestId('browser-omnibox-bookmark-btn');
    expect(bookmarkBtn).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(bookmarkBtn);
    expect(bookmarkBtn).toHaveAttribute('aria-pressed', 'true');

    const input = document.querySelector('#browser-toolbar-address-app-browser') as HTMLInputElement;
    expect(input).not.toBeNull();
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'docs.example.com' } });

    await waitFor(() => {
      expect(screen.getByTestId('browser-omnibox-suggestions')).toBeInTheDocument();
    });
  });

  it('toggles Find-in-Page bar with Ctrl+F, queries findInBrowserSurface, and clears on close', async () => {
    const activeTab = makeSurface({
      surfaceId: 'tab-find-1',
      descriptorId: 'desc-find-1',
      workspaceId: 'ws-find',
      displayUrl: 'http://localhost:5173/',
    });
    ipcMocks.isTauriEnvironment.mockReturnValue(true);
    ipcMocks.listBrowserSurfaces.mockResolvedValue({ surfaces: [activeTab] });
    ipcMocks.findInBrowserSurface.mockResolvedValue({ ok: true, activeIndex: 2, totalMatches: 5 });

    render(<BrowserView workspaceId="ws-find" />);

    await waitFor(() => {
      expect(screen.getByTestId('browser-tab-tab-find-1')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('browser-tab-tab-find-1'));
    await waitFor(() => {
      expect(screen.getByTestId('browser-omnibox-bookmark-btn')).toBeInTheDocument();
    });

    const pane = screen.getByTestId('app-browser-pane');
    fireEvent.keyDown(pane, { key: 'f', ctrlKey: true });

    const findInput = await screen.findByTestId('browser-find-input');
    fireEvent.change(findInput, { target: { value: 'checkout' } });

    await waitFor(() => {
      expect(ipcMocks.findInBrowserSurface).toHaveBeenCalledWith({
        surfaceId: 'tab-find-1',
        query: 'checkout',
        forward: true,
        clear: false,
      });
      expect(screen.getByTestId('browser-find-count')).toHaveTextContent('2 / 5');
    });

    fireEvent.click(screen.getByTestId('browser-find-close-btn'));
    await waitFor(() => {
      expect(screen.queryByTestId('browser-find-bar')).toBeNull();
      expect(ipcMocks.findInBrowserSurface).toHaveBeenCalledWith({
        surfaceId: 'tab-find-1',
        query: '',
        forward: true,
        clear: true,
      });
    });
  });

  it('opens Inspector Drawer from overflow menu, fetches diagnostics only when open, and streams browser:agent-step', async () => {
    const activeTab = makeSurface({
      surfaceId: 'tab-insp-1',
      descriptorId: 'desc-insp-1',
      workspaceId: 'ws-insp',
    });
    ipcMocks.isTauriEnvironment.mockReturnValue(true);
    ipcMocks.listBrowserSurfaces.mockResolvedValue({ surfaces: [activeTab] });
    ipcMocks.getBrowserDiagnostics.mockResolvedValue({
      ok: true,
      console: [{ id: 'c1', level: 'error', text: 'Uncaught ReferenceError: foo is not defined' }],
      network: [{ id: 'n1', method: 'POST', url: 'http://localhost:5173/api/pay', status: 500, failed: true }],
    });

    render(<BrowserView workspaceId="ws-insp" />);

    await waitFor(() => {
      expect(screen.getByTestId('browser-tab-tab-insp-1')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('browser-tab-tab-insp-1'));
    await waitFor(() => {
      expect(screen.getByTestId('browser-omnibox-bookmark-btn')).toBeInTheDocument();
    });

    // Diagnostics must NOT be polled while drawer is closed
    expect(ipcMocks.getBrowserDiagnostics).not.toHaveBeenCalled();

    // Emit live agent step event
    act(() => {
      const listeners = tauriListeners.get('browser:agent-step');
      listeners?.forEach((cb) =>
        cb({
          payload: {
            surfaceId: 'tab-insp-1',
            stepIndex: 1,
            totalSteps: 3,
            action: 'click',
            label: 'Click Checkout',
            status: 'ok',
            elapsedMs: 42,
          },
        }),
      );
    });

    fireEvent.click(screen.getByTestId('browser-overflow-btn'));
    const popover = await screen.findByTestId('browser-overflow-popover');
    fireEvent.click(popover.querySelectorAll('button[role="menuitem"]')[1]);

    await waitFor(() => {
      expect(screen.getByTestId('browser-inspector-drawer')).toBeInTheDocument();
      expect(ipcMocks.getBrowserDiagnostics).toHaveBeenCalledWith('tab-insp-1');
    });
    expect(screen.getByText('Uncaught ReferenceError: foo is not defined')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('browser-inspector-tab-steps'));
    expect(screen.getByText('Click Checkout')).toBeInTheDocument();
  });

  it('shows Downloads badge and popover on browser:download-event and supports Viewport menu', async () => {
    const activeTab = makeSurface({
      surfaceId: 'tab-dl-1',
      descriptorId: 'desc-dl-1',
      workspaceId: 'ws-dl',
    });
    ipcMocks.isTauriEnvironment.mockReturnValue(true);
    ipcMocks.listBrowserSurfaces.mockResolvedValue({ surfaces: [activeTab] });

    render(<BrowserView workspaceId="ws-dl" />);

    await waitFor(() => {
      expect(screen.getByTestId('browser-tab-tab-dl-1')).toBeInTheDocument();
    });

    expect(screen.queryByTestId('browser-downloads-btn')).toBeNull();

    act(() => {
      const listeners = tauriListeners.get('browser:download-event');
      listeners?.forEach((cb) =>
        cb({
          payload: {
            status: 'started',
            surfaceId: 'tab-dl-1',
            filename: 'report.pdf',
            url: 'http://localhost:5173/report.pdf',
          },
        }),
      );
    });

    const dlBtn = await screen.findByTestId('browser-downloads-btn');
    expect(dlBtn).toHaveTextContent('1');
    fireEvent.click(dlBtn);
    expect(await screen.findByTestId('browser-downloads-popover')).toBeInTheDocument();
    expect(screen.getByText('report.pdf')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('browser-viewport-menu-btn'));
    expect(await screen.findByTestId('browser-viewport-popover')).toBeInTheDocument();
  });

  it('reveals the native browser surface (visible: true) when transitioning from animated occluded mount to unoccluded', async () => {
    const tab = makeSurface({
      surfaceId: 'tab-anim-reveal',
      descriptorId: 'desc-anim-reveal',
      workspaceId: 'ws-anim-reveal',
      visible: false,
    });
    ipcMocks.isTauriEnvironment.mockReturnValue(true);
    ipcMocks.listBrowserSurfaces.mockResolvedValue({ surfaces: [tab] });
    ipcMocks.updateBrowserSurfacePresentation.mockImplementation(
      async (_sid: string, _desc: string, _bounds: unknown, visible: boolean) => ({
        ...tab,
        revision: visible ? 3 : 2,
        visible,
      }),
    );

    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 420,
      y: 80,
      left: 420,
      top: 80,
      right: 1320,
      bottom: 820,
      width: 900,
      height: 740,
      toJSON: () => ({}),
    } as DOMRect);

    try {
      const { rerender } = render(
        <BrowserView workspaceId="ws-anim-reveal" scopeKey="code" isOccluded={true} />,
      );

      await waitFor(() => {
        expect(screen.getByTestId('browser-tab-tab-anim-reveal')).toBeInTheDocument();
      });

      act(() => {
        requestAttachBrowserSurface({ surface: tab, scopeKey: 'code' });
      });

      await waitFor(() => {
        expect(ipcMocks.updateBrowserSurfacePresentation).toHaveBeenCalledWith(
          'tab-anim-reveal',
          'desc-anim-reveal',
          expect.objectContaining({ width: expect.any(Number), height: expect.any(Number) }),
          false,
        );
      });

      ipcMocks.updateBrowserSurfacePresentation.mockClear();

      // RightDock entry animation completes -> isOccluded flips to false -> native surface MUST become visible!
      rerender(<BrowserView workspaceId="ws-anim-reveal" scopeKey="code" isOccluded={false} />);

      await waitFor(() => {
        expect(ipcMocks.updateBrowserSurfacePresentation).toHaveBeenCalledWith(
          'tab-anim-reveal',
          'desc-anim-reveal',
          expect.objectContaining({ width: expect.any(Number), height: expect.any(Number) }),
          true,
        );
      });
    } finally {
      rectSpy.mockRestore();
    }
  });

  it('releases omnibox occlusion on blur and allows clicking Stop loading', async () => {
    const loadingTab = makeSurface({
      surfaceId: 'tab-loading-stop',
      descriptorId: 'desc-loading-stop',
      workspaceId: 'ws-loading-stop',
      displayUrl: 'https://slow.example.com/',
      loading: true,
    });
    const stoppedTab = makeSurface({
      ...loadingTab,
      revision: 2,
      loading: false,
    });
    ipcMocks.isTauriEnvironment.mockReturnValue(true);
    ipcMocks.listBrowserSurfaces.mockResolvedValue({ surfaces: [loadingTab] });
    ipcMocks.controlBrowserSurface.mockResolvedValue(stoppedTab);

    const originalGetRect = HTMLElement.prototype.getBoundingClientRect;
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this.dataset?.testid === 'browser-omnibox-suggestions') {
          return {
            x: 680,
            y: 84,
            left: 680,
            top: 84,
            width: 340,
            height: 168,
            right: 1020,
            bottom: 252,
            toJSON: () => ({}),
          } as DOMRect;
        }
        return originalGetRect.call(this);
      });

    try {
      render(<BrowserView workspaceId="ws-loading-stop" />);
      await waitFor(() => {
        expect(screen.getByTestId('browser-tab-tab-loading-stop')).toBeInTheDocument();
      });
      fireEvent.click(screen.getByTestId('browser-tab-tab-loading-stop'));

      const input = document.querySelector('#browser-toolbar-address-app-browser') as HTMLInputElement;
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: 'localhost' } });
      await waitFor(() => {
        expect(screen.getByTestId('browser-omnibox-suggestions')).toBeInTheDocument();
        expect(isBrowserGloballyOccluded()).toBe(false);
        expect(getActiveBrowserCutouts()).toEqual([
          { x: 680, y: 84, width: 340, height: 168, radius: 12 },
        ]);
      });

      fireEvent.blur(input);
      await waitFor(() => {
        expect(screen.queryByTestId('browser-omnibox-suggestions')).toBeNull();
        expect(isBrowserGloballyOccluded()).toBe(false);
        expect(getActiveBrowserCutouts()).toEqual([]);
      });

      const stopBtn = screen.getByTestId('browser-omnibox-reload-btn');
      expect(stopBtn).not.toBeDisabled();
      fireEvent.click(stopBtn);
      await waitFor(() => {
        expect(ipcMocks.controlBrowserSurface).toHaveBeenCalledWith(
          'tab-loading-stop',
          'desc-loading-stop',
          'stop',
        );
      });
    } finally {
      rectSpy.mockRestore();
    }
  });

  it('maps Rust console url/line fields and dispatches diagnostic kind on Inspector Send to Chat', async () => {
    const tab = makeSurface({
      surfaceId: 'tab-diag-send',
      descriptorId: 'desc-diag-send',
      workspaceId: 'ws-diag-send',
    });
    ipcMocks.isTauriEnvironment.mockReturnValue(true);
    ipcMocks.listBrowserSurfaces.mockResolvedValue({ surfaces: [tab] });
    ipcMocks.getBrowserDiagnostics.mockResolvedValue({
      ok: true,
      console: [
        {
          level: 'error',
          text: 'TypeError: cannot read x',
          url: 'http://localhost:5173/main.tsx',
          line: 88,
          tsMs: 1700000000,
        },
      ],
      network: [],
    });

    const received: Array<{ kind?: string; source?: string; text?: string }> = [];
    const onCtx = (ev: Event) => {
      received.push((ev as CustomEvent).detail);
    };
    window.addEventListener('kite:attach-browser-context', onCtx);

    try {
      render(<BrowserView workspaceId="ws-diag-send" />);
      await waitFor(() => {
        expect(screen.getByTestId('browser-tab-tab-diag-send')).toBeInTheDocument();
      });
      fireEvent.click(screen.getByTestId('browser-tab-tab-diag-send'));
      await waitFor(() => {
        expect(screen.getByTestId('browser-omnibox-bookmark-btn')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByTestId('browser-overflow-btn'));
      const popover = await screen.findByTestId('browser-overflow-popover');
      fireEvent.click(popover.querySelectorAll('button[role="menuitem"]')[1]);

      await waitFor(() => {
        expect(screen.getByText('http://localhost:5173/main.tsx:88')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByTestId('browser-inspector-send-chat-btn'));
      expect(received).toHaveLength(1);
      expect(received[0]).toMatchObject({
        kind: 'diagnostic',
        source: 'console',
      });
      expect(received[0].text).toContain('TypeError: cannot read x');
      expect(received[0].text).toContain('http://localhost:5173/main.tsx:88');
    } finally {
      window.removeEventListener('kite:attach-browser-context', onCtx);
    }
  });

  it('keeps browser chrome, buttons, and floating menus opaque without translucent glass bleed tokens', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const pathSpecifier = ['node', 'path'].join(':');
    const fsMod = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const pathMod = (await import(/* @vite-ignore */ pathSpecifier)) as {
      resolve: (...segments: string[]) => string;
    };
    const browserCss = fsMod.readFileSync(pathMod.resolve('src/components/views/browser.css'), 'utf8');
    const browserV2Css = fsMod.readFileSync(pathMod.resolve('src/components/views/browser/browser-v2.css'), 'utf8');
    const browserProCss = fsMod.readFileSync(pathMod.resolve('src/components/views/browser/browser-pro.css'), 'utf8');
    const combined = `${browserCss}\n${browserV2Css}\n${browserProCss}`;

    expect(combined).not.toContain('var(--glass-nested-bg');
    expect(combined).not.toContain('var(--glass-elevated-bg');
    expect(browserProCss).toMatch(
      /\.browser-omnibox__dropdown[\s\S]*?background:\s*var\(--browser-surface-bg,\s*var\(--menu-plate,\s*var\(--pane\)\)\)/,
    );
    expect(browserV2Css).toMatch(
      /\.browser-pane-host\s*\{[\s\S]*?--browser-chrome-bg:\s*var\(--pane\);/,
    );
  });

  it('S4: gates getBrowserCostMetrics on revision ticks when collapsed and debounces when cost strip is open', async () => {
    vi.useFakeTimers();
    try {
      const agentTab = makeSurface({
        surfaceId: 'tab-cost-hygiene',
        descriptorId: 'desc-cost-hygiene',
        workspaceId: 'ws-cost-hygiene',
        ownerKind: 'agent',
        agentActive: true,
        revision: 1,
      });
      ipcMocks.isTauriEnvironment.mockReturnValue(true);
      ipcMocks.listBrowserSurfaces.mockResolvedValue({ surfaces: [agentTab] });

      render(<BrowserView workspaceId="ws-cost-hygiene" />);

      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(ipcMocks.getBrowserCostMetrics).toHaveBeenCalledTimes(1);
      ipcMocks.getBrowserCostMetrics.mockClear();

      // Emit 5 rapid revision ticks while costStripVisible === false -> ZERO cost IPC calls!
      for (let rev = 2; rev <= 6; rev += 1) {
        act(() => {
          tauriListeners.get('browser:surface-updated')?.forEach((cb) =>
            cb({
              payload: {
                ...agentTab,
                revision: rev,
                statusPill: `Step ${rev}`,
                agentActive: true,
              },
            }),
          );
        });
      }
      await act(async () => {
        vi.advanceTimersByTime(6000);
        await Promise.resolve();
      });
      expect(ipcMocks.getBrowserCostMetrics).toHaveBeenCalledTimes(0);

      // Agent finishes (agentActive transitions true -> false) while collapsed -> throttled refresh fires once.
      act(() => {
        tauriListeners.get('browser:surface-updated')?.forEach((cb) =>
          cb({
            payload: {
              ...agentTab,
              revision: 7,
              statusPill: 'Done',
              agentActive: false,
            },
          }),
        );
      });
      await act(async () => {
        vi.advanceTimersByTime(5100);
        await Promise.resolve();
      });
      expect(ipcMocks.getBrowserCostMetrics).toHaveBeenCalledTimes(1);
      ipcMocks.getBrowserCostMetrics.mockClear();

      // Open cost strip -> immediate fetch on explicit toggle.
      fireEvent.click(screen.getByTestId('browser-cost-toggle-btn'));
      await act(async () => {
        await Promise.resolve();
      });
      expect(ipcMocks.getBrowserCostMetrics).toHaveBeenCalledTimes(1);
      ipcMocks.getBrowserCostMetrics.mockClear();

      // 5 rapid revision ticks while cost strip is open -> collapse into exactly 1 IPC call after 1500ms!
      for (let rev = 8; rev <= 12; rev += 1) {
        act(() => {
          tauriListeners.get('browser:surface-updated')?.forEach((cb) =>
            cb({
              payload: {
                ...agentTab,
                revision: rev,
                statusPill: `Open step ${rev}`,
                agentActive: true,
              },
            }),
          );
        });
      }
      expect(ipcMocks.getBrowserCostMetrics).toHaveBeenCalledTimes(0);
      await act(async () => {
        vi.advanceTimersByTime(1550);
        await Promise.resolve();
      });
      expect(ipcMocks.getBrowserCostMetrics).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('S4: buffers browser:agent-step in ref with zero re-renders while inspector is closed or for background tabs', async () => {
    const { useBrowserProFeatures } = await import('./browser/useBrowserProFeatures');
    ipcMocks.isTauriEnvironment.mockReturnValue(true);

    let renderCount = 0;
    let latestHook!: ReturnType<typeof useBrowserProFeatures>;
    function Harness({ activeSurfaceId }: { activeSurfaceId: string | null }) {
      renderCount += 1;
      latestHook = useBrowserProFeatures(activeSurfaceId);
      return null;
    }

    render(<Harness activeSurfaceId="surf-active" />);
    await waitFor(() => {
      expect(tauriListeners.get('browser:agent-step')?.size).toBe(1);
    });

    const rendersBeforeClosedSteps = renderCount;
    act(() => {
      tauriListeners.get('browser:agent-step')?.forEach((cb) => {
        cb({ payload: { surfaceId: 'surf-active', stepIndex: 1, action: 'click', label: 'Buffered Step' } });
        cb({ payload: { surfaceId: 'surf-bg', stepIndex: 1, action: 'fill', label: 'Background Step' } });
      });
    });
    // Zero re-renders while inspector is closed!
    expect(renderCount).toBe(rendersBeforeClosedSteps);

    // Opening inspector immediately hydrates buffered steps for active surface.
    act(() => {
      latestHook.setInspectorOpen(true);
    });
    expect(latestHook.activeAgentSteps.map((s) => s.label)).toEqual(['Buffered Step']);

    // Background tab step while inspector is open triggers ZERO re-renders!
    const rendersBeforeBgStep = renderCount;
    act(() => {
      tauriListeners.get('browser:agent-step')?.forEach((cb) => {
        cb({ payload: { surfaceId: 'surf-bg', stepIndex: 2, action: 'click', label: 'BG Step 2' } });
      });
    });
    expect(renderCount).toBe(rendersBeforeBgStep);

    // Clearing steps clears ref buffer too so toggling inspector does not resurrect cleared steps.
    act(() => {
      latestHook.clearInspectorTab('steps');
    });
    expect(latestHook.activeAgentSteps).toEqual([]);
    act(() => {
      latestHook.setInspectorOpen(false);
    });
    act(() => {
      latestHook.setInspectorOpen(true);
    });
    expect(latestHook.activeAgentSteps).toEqual([]);
  });

  it('S4: skips unoccluded background screenshot polling, warmup, and mouseleave captures while viewAgentActive is true', async () => {
    vi.useFakeTimers();
    try {
      const liveAgentTab = makeSurface({
        surfaceId: 'tab-live-agent-shot',
        descriptorId: 'desc-live-agent-shot',
        workspaceId: 'ws-live-agent-shot',
        ownerKind: 'agent',
        agentActive: true,
        loading: false,
        statusPill: 'Clicking CTA',
      });
      ipcMocks.isTauriEnvironment.mockReturnValue(true);
      ipcMocks.listBrowserSurfaces.mockResolvedValue({ surfaces: [liveAgentTab] });
      ipcMocks.readBrowserSurface.mockResolvedValue(liveAgentTab);
      ipcMocks.captureBrowserSurfaceScreenshot.mockResolvedValue({
        ok: true,
        surfaceId: 'tab-live-agent-shot',
        mimeType: 'image/jpeg',
        dataBase64: 'ZmFrZQ==',
      });

      const { rerender } = render(<BrowserView workspaceId="ws-live-agent-shot" />);

      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      act(() => {
        requestAttachBrowserSurface({ surface: liveAgentTab });
      });

      await act(async () => {
        vi.advanceTimersByTime(5000);
        await Promise.resolve();
      });

      fireEvent.mouseLeave(screen.getByTestId('app-browser-pane'), { clientX: 600 });
      await act(async () => {
        vi.advanceTimersByTime(2000);
        await Promise.resolve();
      });

      // Zero background screenshots while unoccluded agent is active!
      expect(ipcMocks.captureBrowserSurfaceScreenshot).not.toHaveBeenCalled();

      // Local thread/tab-switch occlusion while agent is active MUST NOT fire competing CDP captures.
      rerender(<BrowserView workspaceId="ws-live-agent-shot" isOccluded={true} />);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(ipcMocks.captureBrowserSurfaceScreenshot).not.toHaveBeenCalled();

      // Return unoccluded, then full foreground modal occlusion still triggers a single on-demand capture.
      rerender(<BrowserView workspaceId="ws-live-agent-shot" isOccluded={false} />);
      let release: () => void = () => {};
      act(() => {
        release = acquireBrowserOcclusion('modal-check');
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(ipcMocks.captureBrowserSurfaceScreenshot).toHaveBeenCalledTimes(1);
      act(() => {
        release();
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('S4 & S5: bails out on visually identical browser:surface-updated and flushes authoritative present on drag end and window resize', async () => {
    const { getCachedScopeSurfaces } = await import('./browser/browserSurfaceRegistry');
    const tab = makeSurface({
      surfaceId: 'tab-s4-s5',
      descriptorId: 'desc-s4-s5',
      workspaceId: 'ws-s4-s5',
      revision: 1,
    });
    ipcMocks.isTauriEnvironment.mockReturnValue(true);
    ipcMocks.listBrowserSurfaces.mockResolvedValue({ surfaces: [tab] });
    ipcMocks.readBrowserSurface.mockResolvedValue(tab);
    ipcMocks.updateBrowserSurfacePresentation.mockImplementation(
      async (_sid: string, _desc: string, _bounds: unknown, visible: boolean) => ({
        ...tab,
        revision: 2,
        visible,
      }),
    );

    let anchorWidth = 500;
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      () =>
        ({
          x: 200,
          y: 80,
          left: 200,
          top: 80,
          right: 200 + anchorWidth,
          bottom: 680,
          width: anchorWidth,
          height: 600,
          toJSON: () => ({}),
        }) as DOMRect,
    );

    try {
      render(<BrowserView workspaceId="ws-s4-s5" scopeKey="code" isOccluded={false} />);

      await waitFor(() => {
        expect(screen.getByTestId('browser-tab-tab-s4-s5')).toBeInTheDocument();
      });

      act(() => {
        requestAttachBrowserSurface({ surface: tab, scopeKey: 'code' });
      });

      await waitFor(() => {
        expect(ipcMocks.updateBrowserSurfacePresentation).toHaveBeenCalled();
      });

      // S4.4: Visually identical browser:surface-updated (only revision bumped) must bail out with same cached array reference.
      const cachedBefore = getCachedScopeSurfaces('ws-s4-s5', 'code');
      act(() => {
        tauriListeners.get('browser:surface-updated')?.forEach((cb) =>
          cb({
            payload: {
              ...tab,
              revision: 99,
            },
          }),
        );
      });
      expect(getCachedScopeSurfaces('ws-s4-s5', 'code')).toBe(cachedBefore);

      // S5: Outward live expand waits for paint-commit frames (never jumping ahead of the divider line),
      // while inward shrink applies immediately, and drag end runs authoritative present settle flush.
      ipcMocks.updateBrowserSurfacePresentation.mockClear();
      ipcMocks.resizeBrowserSurfaceBounds.mockClear();

      act(() => {
        window.dispatchEvent(new CustomEvent('kite:browser-drag-state', { detail: { dragging: true } }));
        anchorWidth = 560;
        window.dispatchEvent(new Event('kite:browser-drag-bounds'));
      });
      // Must NOT jump outward synchronously before the parent WebView2 paints the expanded border.
      expect(ipcMocks.resizeBrowserSurfaceBounds).not.toHaveBeenCalled();
      await waitFor(() => {
        expect(ipcMocks.resizeBrowserSurfaceBounds).toHaveBeenCalledWith(
          'tab-s4-s5',
          'desc-s4-s5',
          expect.objectContaining({ width: 560 }),
        );
      });
      expect(ipcMocks.updateBrowserSurfacePresentation).not.toHaveBeenCalled();

      act(() => {
        window.dispatchEvent(new CustomEvent('kite:browser-drag-state', { detail: { dragging: false } }));
      });
      await waitFor(() => {
        expect(ipcMocks.updateBrowserSurfacePresentation).toHaveBeenCalledWith(
          'tab-s4-s5',
          'desc-s4-s5',
          expect.objectContaining({ width: 560 }),
          true,
        );
      });

      // S5: window resize shrinking inward triggers immediate sync + debounced authoritative settle present.
      ipcMocks.updateBrowserSurfacePresentation.mockClear();
      ipcMocks.resizeBrowserSurfaceBounds.mockClear();
      act(() => {
        anchorWidth = 520;
        window.dispatchEvent(new Event('resize'));
      });
      expect(ipcMocks.resizeBrowserSurfaceBounds).toHaveBeenCalledWith(
        'tab-s4-s5',
        'desc-s4-s5',
        expect.objectContaining({ width: 520 }),
      );
      await waitFor(
        () => {
          expect(ipcMocks.updateBrowserSurfacePresentation).toHaveBeenCalledWith(
            'tab-s4-s5',
            'desc-s4-s5',
            expect.objectContaining({ width: 520 }),
            true,
          );
        },
        { timeout: 1000 },
      );
    } finally {
      rectSpy.mockRestore();
    }
  });

  it('auto-navigates to requestedUrl on mount, updates on navigationNonce changes, and never hijacks an active agent tab', async () => {
    ipcMocks.isTauriEnvironment.mockReturnValue(true);
    const previewUrlA = 'http://127.0.0.1:45678/__kite_preview/tokA/index.html';
    const previewUrlB = 'http://127.0.0.1:45679/__kite_preview/tokB/variant-b.html';

    const surfaceA = makeSurface({
      surfaceId: 'tab-preview-a',
      descriptorId: 'uuid-test-1',
      workspaceId: 'ws-req-url',
      ownerKind: 'user',
      ownerThreadId: 't-req-url',
      displayUrl: previewUrlA,
      revision: 1,
    });
    const surfaceB = makeSurface({
      ...surfaceA,
      displayUrl: previewUrlB,
      revision: 2,
    });

    ipcMocks.createBrowserSurface.mockResolvedValue(surfaceA);
    ipcMocks.navigateBrowserSurface.mockResolvedValue(surfaceB);
    ipcMocks.updateBrowserSurfacePresentation.mockResolvedValue(surfaceA);
    ipcMocks.controlBrowserSurface.mockResolvedValue({ ...surfaceB, revision: 3 });

    const { rerender, unmount } = render(
      <BrowserView
        workspaceId="ws-req-url"
        scopeKey="thread:t-req-url"
        requestedUrl={previewUrlA}
        navigationNonce={1}
      />,
    );

    await waitFor(() => {
      expect(ipcMocks.createBrowserSurface).toHaveBeenCalledWith(
        previewUrlA,
        expect.objectContaining({ width: expect.any(Number), height: expect.any(Number) }),
        false,
        'ws-req-url',
        'uuid-test-1',
        'uuid-test-1',
        't-req-url',
      );
    });

    // Updating requestedUrl + navigationNonce navigates the active user tab to URL B
    rerender(
      <BrowserView
        workspaceId="ws-req-url"
        scopeKey="thread:t-req-url"
        requestedUrl={previewUrlB}
        navigationNonce={2}
      />,
    );

    await waitFor(() => {
      expect(ipcMocks.navigateBrowserSurface).toHaveBeenCalledWith(
        'tab-preview-a',
        'uuid-test-1',
        previewUrlB,
      );
    });

    // Remounting with the same (requestedUrl, navigationNonce) must NOT re-navigate or reload
    unmount();
    ipcMocks.createBrowserSurface.mockClear();
    ipcMocks.navigateBrowserSurface.mockClear();
    ipcMocks.controlBrowserSurface.mockClear();

    render(
      <BrowserView
        workspaceId="ws-req-url"
        scopeKey="thread:t-req-url"
        requestedUrl={previewUrlB}
        navigationNonce={2}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(ipcMocks.createBrowserSurface).not.toHaveBeenCalled();
    expect(ipcMocks.navigateBrowserSurface).not.toHaveBeenCalled();
    expect(ipcMocks.controlBrowserSurface).not.toHaveBeenCalled();
  });

  it('detaches into a fresh user tab instead of navigating an active agent-controlled surface', async () => {
    ipcMocks.isTauriEnvironment.mockReturnValue(true);
    const agentSurface = makeSurface({
      surfaceId: 'tab-agent-live',
      descriptorId: 'desc-agent-live',
      workspaceId: 'ws-agent-req',
      ownerKind: 'agent',
      ownerThreadId: 't-agent-req',
      agentActive: true,
      takeoverRequested: false,
      displayUrl: 'https://example.com/',
      revision: 1,
    });
    const previewUrl = 'http://127.0.0.1:45680/__kite_preview/tokC/index.html';
    const userSurface = makeSurface({
      surfaceId: 'tab-user-preview',
      descriptorId: 'uuid-test-1',
      workspaceId: 'ws-agent-req',
      ownerKind: 'user',
      ownerThreadId: 't-agent-req',
      displayUrl: previewUrl,
      revision: 1,
    });

    ipcMocks.listBrowserSurfaces.mockResolvedValue({ surfaces: [agentSurface] });
    ipcMocks.createBrowserSurface.mockResolvedValue(userSurface);
    ipcMocks.updateBrowserSurfacePresentation.mockResolvedValue(userSurface);

    const { rerender } = render(
      <BrowserView
        workspaceId="ws-agent-req"
        scopeKey="thread:t-agent-req"
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('browser-tab-tab-agent-live')).toHaveAttribute('aria-selected', 'true');
    });

    rerender(
      <BrowserView
        workspaceId="ws-agent-req"
        scopeKey="thread:t-agent-req"
        requestedUrl={previewUrl}
        navigationNonce={1}
      />,
    );

    await waitFor(() => {
      expect(ipcMocks.createBrowserSurface).toHaveBeenCalledWith(
        previewUrl,
        expect.objectContaining({ width: expect.any(Number), height: expect.any(Number) }),
        false,
        'ws-agent-req',
        'uuid-test-1',
        'uuid-test-1',
        't-agent-req',
      );
    });
    expect(ipcMocks.navigateBrowserSurface).not.toHaveBeenCalled();
  });

  it('keeps WebView2 live and hides freeze underlay during splitter drag', async () => {
    ipcMocks.isTauriEnvironment.mockReturnValue(true);
    const tab = makeSurface({
      surfaceId: 'tab-live-drag',
      descriptorId: 'desc-live-drag',
      workspaceId: 'ws-live-drag',
      ownerThreadId: 't-live-drag',
      displayUrl: 'https://example.com/',
      engine: 'webview2',
    });
    ipcMocks.listBrowserSurfaces.mockResolvedValue({ surfaces: [tab] });
    ipcMocks.updateBrowserSurfacePresentation.mockResolvedValue(tab);
    ipcMocks.captureBrowserSurfaceScreenshot.mockResolvedValue({
      ok: true,
      mimeType: 'image/jpeg',
      dataBase64: 'ZmFrZQ==',
      viewportWidth: 800,
      viewportHeight: 600,
    });

    render(<BrowserView workspaceId="ws-live-drag" scopeKey="thread:t-live-drag" />);
    act(() => {
      requestAttachBrowserSurface({ surface: tab, scopeKey: 'thread:t-live-drag' });
    });

    await waitFor(() => {
      expect(screen.getByTestId('browser-tab-tab-live-drag')).toHaveAttribute('aria-selected', 'true');
    });

    // Warm the freeze frame via brief occlusion so freezeFrameSrc is populated before drag starts.
    let releaseOcclusion: () => void = () => {};
    act(() => {
      releaseOcclusion = acquireBrowserOcclusion('test-warm-drag');
    });
    await waitFor(() => {
      expect(screen.getByTestId('browser-freeze-backdrop')).toBeInTheDocument();
    });
    act(() => {
      releaseOcclusion();
    });
    await waitFor(() => {
      expect(screen.getByTestId('browser-freeze-underlay')).toBeInTheDocument();
    });

    ipcMocks.updateBrowserSurfacePresentation.mockClear();

    // Starting a splitter drag must keep WebView2 live (never present visible=false) and hide the stale underlay.
    act(() => {
      window.dispatchEvent(new CustomEvent('kite:browser-drag-state', { detail: { dragging: true } }));
    });
    expect(screen.queryByTestId('browser-freeze-underlay')).toBeNull();
    expect(screen.queryByTestId('browser-freeze-backdrop')).toBeNull();
    const hiddenCalls = ipcMocks.updateBrowserSurfacePresentation.mock.calls.filter(
      ([, , , visible]) => visible === false,
    );
    expect(hiddenCalls).toHaveLength(0);

    act(() => {
      window.dispatchEvent(new CustomEvent('kite:browser-drag-state', { detail: { dragging: false } }));
    });
  });
});
