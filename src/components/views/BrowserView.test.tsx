import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { BrowserSurfaceView } from '../../types';
import {
  acquireBrowserOcclusion,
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
  setBrowserGlobalOcclusion: vi.fn(async () => ({ ok: true, occluded: false, affected: 0 })),
  isTauriEnvironment: vi.fn(() => false),
  randomUuid: vi.fn(() => 'uuid-test-1'),
}));

vi.mock('../../lib/ipc', () => ipcMocks);
vi.mock('../../lib/terminalLinkNav', () => ({
  openExternalLink: vi.fn(),
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => {}),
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
    resetBrowserOcclusionForTests();
    ipcMocks.isTauriEnvironment.mockReturnValue(false);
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
        68,
        { recordCost: false, maxEdge: 1024 }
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
});
