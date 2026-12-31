import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { BrowserTab, resetBrowserPolicyCacheForTest } from './BrowserTab';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';

const ipcMocks = vi.hoisted(() => ({
  isTauriEnvironment: vi.fn(() => true),
  getBrowserPolicy: vi.fn(),
  updateBrowserPolicy: vi.fn(),
  clearBrowserSessionData: vi.fn(),
  getBrowserCostMetrics: vi.fn(),
  getCtxEconomyConfig: vi.fn(),
  setCtxEconomyConfig: vi.fn(),
  runHarnessDoctor: vi.fn(),
  planHarness: vi.fn(),
  listHarnessBackups: vi.fn(),
}));

vi.mock('../../../lib/ipc/harness', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc/harness')>('../../../lib/ipc/harness');
  return {
    ...actual,
    runHarnessDoctor: ipcMocks.runHarnessDoctor,
    planHarness: ipcMocks.planHarness,
    listHarnessBackups: ipcMocks.listHarnessBackups,
  };
});

vi.mock('../../../lib/ipc/browser', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc/browser')>('../../../lib/ipc/browser');
  return {
    ...actual,
    getBrowserCostMetrics: ipcMocks.getBrowserCostMetrics,
    getCtxEconomyConfig: ipcMocks.getCtxEconomyConfig,
    setCtxEconomyConfig: ipcMocks.setCtxEconomyConfig,
  };
});

vi.mock('../../../lib/ipc', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc')>('../../../lib/ipc');
  return {
    ...actual,
    isTauriEnvironment: ipcMocks.isTauriEnvironment,
    getBrowserPolicy: ipcMocks.getBrowserPolicy,
    updateBrowserPolicy: ipcMocks.updateBrowserPolicy,
    clearBrowserSessionData: ipcMocks.clearBrowserSessionData,
  };
});

describe('Settings BrowserTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetBrowserPolicyCacheForTest();
    localStorage.clear();
    resetAppLocaleForTests();
    ipcMocks.isTauriEnvironment.mockReturnValue(true);
    ipcMocks.getBrowserPolicy.mockResolvedValue({
      ok: true,
      policy: {
        rules: [{ pattern: 'localhost:5173', decision: 'allow' }],
        autoAllowDiscoveredLoopback: true,
        jsEvalPolicy: 'ask',
        jsEvalAllowedDomains: ['localhost:5173'],
        allowCrossOriginIframes: false,
        downloadRules: [],
        downloadDir: null,
        discardPolicy: {
          maxLiveUserTabs: 2,
          maxLiveAgentTabs: 2,
          agentDiscardIdleSecs: 15,
          userDiscardIdleSecs: 45,
          blockMediaInAgentTabs: true,
          blockTrackersInHumanTabs: true,
        },
      },
    });
    ipcMocks.updateBrowserPolicy.mockImplementation(async (patch) => ({
      ok: true,
      policy: {
        rules: patch.addAllowRule
          ? [{ pattern: 'localhost:5173', decision: 'allow' }, { pattern: patch.addAllowRule, decision: 'allow' }]
          : [{ pattern: 'localhost:5173', decision: 'allow' }],
        autoAllowDiscoveredLoopback: true,
        jsEvalPolicy: patch.jsEvalPolicy ?? 'ask',
        jsEvalAllowedDomains: ['localhost:5173'],
        allowCrossOriginIframes: false,
        downloadRules: patch.addDownloadAllowRule
          ? [{ pattern: patch.addDownloadAllowRule, decision: 'allow' }]
          : [],
        downloadDir: null,
        discardPolicy: {
          maxLiveUserTabs: 2,
          maxLiveAgentTabs: 2,
          agentDiscardIdleSecs: 15,
          userDiscardIdleSecs: 45,
          blockMediaInAgentTabs: patch.discardPolicy?.blockMediaInAgentTabs ?? true,
          blockTrackersInHumanTabs: patch.discardPolicy?.blockTrackersInHumanTabs ?? true,
        },
      },
    }));
    ipcMocks.clearBrowserSessionData.mockResolvedValue({
      ok: true,
      clearedSurfaces: 2,
      clearedProfile: true,
    });
    ipcMocks.getBrowserCostMetrics.mockResolvedValue({
      pricing: [],
      recentRuns: [],
    });
    ipcMocks.getCtxEconomyConfig.mockResolvedValue({
      ok: true,
      config: {
        enabled: true,
        shadow: false,
        loop_guard: 'on',
        loop_guard_level: 'default',
        loop_guard_nudges: 1,
        env_facts: 'envfacts',
        env_facts_propose_every: 3,
        env_facts_max_facts: 4,
        env_facts_max_tokens: 150,
        tool_prune: 'auto',
        tool_prune_evidence: 10,
        tool_prune_min_sessions: 2,
        tool_prune_sessions: 5,
        tool_prune_quiet_minutes: 60,
        history_import: false,
      },
      facts: [],
      toolPrune: { summary: { applied_count: 0 } },
      loopGuard: { nudges: 0 },
    });
    ipcMocks.setCtxEconomyConfig.mockResolvedValue({ ok: true });
    ipcMocks.runHarnessDoctor.mockResolvedValue({
      ok: true,
      detectedHosts: ['antigravity'],
      ruleBudgets: [],
      checks: [],
    });
    ipcMocks.planHarness.mockResolvedValue({
      detectedHosts: ['antigravity'],
      targetHosts: ['antigravity'],
      profile: 'balanced',
      replaceExternalMemory: false,
      actions: [],
      ruleBudgets: [],
      createCount: 0,
      updateCount: 0,
      disableCount: 0,
      skipCount: 0,
      hasChanges: false,
      warnings: [],
    });
    ipcMocks.listHarnessBackups.mockResolvedValue([]);
  });

  it('loads policy, updates JS eval and domain/download rules, toggles built-in links, and clears session data', async () => {
    render(<BrowserTab />);

    await waitFor(() => {
      expect(ipcMocks.getBrowserPolicy).toHaveBeenCalledTimes(1);
    });
    expect(screen.getAllByText('localhost:5173').length).toBeGreaterThan(0);

    // Toggle open links in built-in browser
    const linksSwitch = screen.getByTestId('browser-setting-open-links-switch');
    expect(linksSwitch).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(linksSwitch);
    expect(linksSwitch).toHaveAttribute('aria-checked', 'false');

    // Toggle default-on ad/tracker blocking (hidden agent media saving is automatic with no toggle)
    const trackersSwitch = screen.getByTestId('browser-setting-block-trackers-switch');
    expect(trackersSwitch).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(trackersSwitch);
    await waitFor(() => {
      expect(ipcMocks.updateBrowserPolicy).toHaveBeenCalledWith({
        discardPolicy: { blockTrackersInHumanTabs: false },
      });
    });
    expect(screen.queryByTestId('browser-master-switch')).not.toBeInTheDocument();
    expect(screen.queryByTestId('browser-setting-agent-media-switch')).not.toBeInTheDocument();

    // Change default HTML file open action
    expect(screen.getByTestId('browser-html-target-preview')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByTestId('browser-html-target-browser'));
    expect(screen.getByTestId('browser-html-target-browser')).toHaveAttribute('aria-pressed', 'true');
    expect(localStorage.getItem('kite.htmlOpenTarget')).toBe('browser');

    // Change JS eval policy
    fireEvent.click(screen.getByTestId('browser-jseval-deny'));
    await waitFor(() => {
      expect(ipcMocks.updateBrowserPolicy).toHaveBeenCalledWith({ jsEvalPolicy: 'deny' });
    });

    // Add domain allow rule
    fireEvent.change(screen.getByTestId('browser-domain-rule-input'), {
      target: { value: 'staging.example.com' },
    });
    fireEvent.click(screen.getByTestId('browser-domain-allow-btn'));
    await waitFor(() => {
      expect(ipcMocks.updateBrowserPolicy).toHaveBeenCalledWith({
        addAllowRule: 'staging.example.com',
      });
    });

    // Expand collapsed Advanced options to verify download rules
    const advancedDetails = screen.getByTestId('browser-advanced-settings');
    expect(advancedDetails).not.toHaveAttribute('open');
    fireEvent.click(advancedDetails.querySelector('summary')!);

    // Add download allow rule
    fireEvent.change(screen.getByTestId('browser-download-rule-input'), {
      target: { value: 'cdn.example.com' },
    });
    fireEvent.click(screen.getByTestId('browser-download-allow-btn'));
    await waitFor(() => {
      expect(ipcMocks.updateBrowserPolicy).toHaveBeenCalledWith({
        addDownloadAllowRule: 'cdn.example.com',
      });
    });

    // Clear session data
    fireEvent.click(screen.getByTestId('browser-clear-session-btn'));
    await waitFor(() => {
      expect(ipcMocks.clearBrowserSessionData).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('browser-settings-notice')).toHaveTextContent('2 tab(s)');
    });

    // Model pricing, context economy & harness sections were relocated out of Browser settings
    expect(screen.queryByTestId('settings-model-pricing')).not.toBeInTheDocument();
    expect(screen.queryByTestId('harness-settings-section')).not.toBeInTheDocument();
  });

  it('renders switch knobs on all switches and hydrates from cache on remount', async () => {
    const { container, unmount } = render(<BrowserTab />);

    const switches = container.querySelectorAll('button[role="switch"].ui-switch');
    expect(switches).toHaveLength(4);
    switches.forEach((sw) => {
      expect(sw.querySelector('.ui-switch__knob')).not.toBeNull();
    });

    await waitFor(() => {
      expect(ipcMocks.getBrowserPolicy).toHaveBeenCalledTimes(1);
    });

    unmount();

    // Remount with pending IPC should render cached policy immediately (switches enabled)
    let resolveDelayed!: (val: unknown) => void;
    ipcMocks.getBrowserPolicy.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveDelayed = resolve;
      })
    );
    const remounted = render(<BrowserTab />);
    const remountSwitches = remounted.container.querySelectorAll('button[role="switch"].ui-switch');
    expect(remountSwitches[1]).not.toBeDisabled();
    expect(screen.getAllByText('localhost:5173').length).toBeGreaterThan(0);

    await act(async () => {
      resolveDelayed({ ok: true, policy: { rules: [], autoAllowDiscoveredLoopback: true } });
    });
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('switches copy live between English and Spanish', async () => {
    render(<BrowserTab />);

    await waitFor(() => {
      expect(ipcMocks.getBrowserPolicy).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByText('General')).toBeInTheDocument();
    expect(screen.getByText('Agent permissions')).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByText('General')).toBeInTheDocument();
    expect(screen.getByText('Permisos de agentes')).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByText('Agent permissions')).toBeInTheDocument();
  });
});
