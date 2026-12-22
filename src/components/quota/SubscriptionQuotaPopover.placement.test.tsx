import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { SubscriptionQuotaPopover } from './SubscriptionQuotaPopover';
import { SystemResourcePopover } from '../telemetry/SystemResourcePopover';
import { SystemResourceBadge } from '../telemetry/SystemResourceBadge';
import { AgentUpdatesPopover } from '../updates/AgentUpdatesPopover';
import { AgentUpdatesBadge } from '../updates/AgentUpdatesBadge';
import type { QuotaPreferences } from '../../lib/quota/types';
import type { SystemMetricsSnapshot, SystemMetricsPreferences } from '../../lib/systemMetrics';
import type { AgentUpdatesSummary } from '../../types/agentUpdates';
import { resetAppLocaleForTests } from '../../lib/i18n';

vi.mock('../../lib/accounts/useAccountVault', () => ({
  useAccountVault: () => ({
    profiles: [],
    unregisteredLiveSession: null,
    authTelemetry: null,
    loading: false,
    switchingId: null,
    saving: false,
    renamingId: null,
    deletingId: null,
    closingProcesses: false,
    error: null,
    notice: null,
    busyConfirm: null,
    deleteConfirmProfile: null,
    overwritePrompt: null,
    lastFailedSwitch: null,
    autoSwitchPolicy: null,
    autoSwitchRuntimeStatus: null,
    pendingAutoSwitchConfirmations: [],
    autoSwitchResuming: false,
    clearFeedback: vi.fn(),
    switchAccount: vi.fn(),
    saveCurrentAccount: vi.fn(),
    renameProfile: vi.fn(),
    closeResidualProcesses: vi.fn(),
    resumeAutoSwitch: vi.fn(),
    alignIde: vi.fn(),
    confirmBusySwitch: vi.fn(),
    cancelBusySwitch: vi.fn(),
    confirmDeleteProfile: vi.fn(),
    cancelDeleteProfile: vi.fn(),
    confirmOverwriteUpdate: vi.fn(),
    confirmOverwriteRename: vi.fn(),
    cancelOverwritePrompt: vi.fn(),
  }),
}));

vi.mock('../../lib/ipc', () => ({
  getSystemMetrics: vi.fn().mockResolvedValue({
    timestampMs: Date.now(),
    pid: 1001,
    uptimeSeconds: 120,
    memory: {
      appTotalBytes: 256 * 1024 * 1024,
      appCoreBytes: 180 * 1024 * 1024,
      appTerminalsBytes: 76 * 1024 * 1024,
      systemTotalBytes: 16 * 1024 * 1024 * 1024,
      systemUsedBytes: 8 * 1024 * 1024 * 1024,
      systemAvailableBytes: 8 * 1024 * 1024 * 1024,
      systemUsagePercent: 50,
      appShareOfSystemPercent: 1.6,
      pressure: 'normal',
    },
    cpu: {
      appUsagePercent: 2.5,
      systemUsagePercent: 10.0,
      logicalCores: 8,
      model: 'Test CPU',
    },
    disk: {
      mountPoint: 'C:\\',
      totalBytes: 512 * 1024 * 1024 * 1024,
      usedBytes: 200 * 1024 * 1024 * 1024,
      availableBytes: 312 * 1024 * 1024 * 1024,
      usagePercent: 39,
      appCacheBytes: 10 * 1024 * 1024,
    },
    runtime: {
      activeTerminals: 1,
      processCount: 2,
      breakdown: [],
      processes: [],
    },
  }),
  isTauriEnvironment: vi.fn().mockReturnValue(false),
  invokeCommand: vi.fn().mockResolvedValue({ ok: false }),
}));

vi.mock('../../lib/agentUpdates', () => ({
  useAgentUpdates: vi.fn(() => ({
    summary: {
      totalSupported: 4,
      installedCount: 2,
      outdatedCount: 1,
      advisories: {
        codex: {
          engine: 'codex',
          displayName: 'Codex',
          state: 'outdated',
          currentVersion: '0.1.0',
          latestVersion: '0.2.0',
          updateCommand: 'codex update',
          checkedAtUnixMs: Date.now(),
        },
      },
      lastCheckedUnixMs: Date.now(),
    } satisfies AgentUpdatesSummary,
    activeJobs: {},
    isChecking: false,
    refresh: vi.fn(),
    autoUpdate: false,
    setAutoUpdate: vi.fn(),
  })),
  triggerAgentToolJob: vi.fn(),
}));

const baseQuotaPrefs: QuotaPreferences = {
  enabled: true,
  pinnedProvider: 'auto',
  autoDetectActive: true,
  providerOrder: ['antigravity'],
  enabledProviders: ['antigravity'],
  displayMode: 'percent_remaining',
};

const baseSnapshot: SystemMetricsSnapshot = {
  timestampMs: Date.now(),
  pid: 1001,
  uptimeSeconds: 120,
  ipcLatencyMs: 2,
  memory: {
    appTotalBytes: 256 * 1024 * 1024,
    appCoreBytes: 180 * 1024 * 1024,
    appTerminalsBytes: 76 * 1024 * 1024,
    systemTotalBytes: 16 * 1024 * 1024 * 1024,
    systemUsedBytes: 8 * 1024 * 1024 * 1024,
    systemAvailableBytes: 8 * 1024 * 1024 * 1024,
    systemUsagePercent: 50,
    appShareOfSystemPercent: 1.6,
    jsHeapUsedBytes: 42 * 1024 * 1024,
    jsHeapLimitBytes: 512 * 1024 * 1024,
    pressure: 'normal',
  },
  cpu: {
    appUsagePercent: 2.5,
    systemUsagePercent: 10.0,
    logicalCores: 8,
    model: 'Test CPU',
  },
  disk: {
    mountPoint: 'C:\\',
    totalBytes: 512 * 1024 * 1024 * 1024,
    usedBytes: 200 * 1024 * 1024 * 1024,
    availableBytes: 312 * 1024 * 1024 * 1024,
    usagePercent: 39,
    appCacheBytes: 10 * 1024 * 1024,
  },
  runtime: {
    activeTerminals: 1,
    processCount: 2,
    breakdown: [],
    processes: [],
  },
};

const baseSystemPrefs: SystemMetricsPreferences = {
  refreshIntervalMs: 5000,
  badgeMode: 'ram_only',
};

const baseUpdatesSummary: AgentUpdatesSummary = {
  totalSupported: 4,
  installedCount: 2,
  outdatedCount: 1,
  advisories: {
    codex: {
      engine: 'codex',
      displayName: 'Codex',
      state: 'outdated',
      currentVersion: '0.1.0',
      latestVersion: '0.2.0',
      updateCommand: 'codex update',
      checkedAtUnixMs: Date.now(),
    },
  },
  lastCheckedUnixMs: Date.now(),
};

function makeRect(overrides: Partial<DOMRect>): DOMRect {
  return {
    x: 0,
    y: 0,
    top: 814,
    bottom: 840,
    left: 24,
    right: 120,
    width: 96,
    height: 26,
    toJSON: () => ({}),
    ...overrides,
  } as DOMRect;
}

describe('Upward Popover Placement & Status-Bar Badge Variants (S3 / T1)', () => {
  const originalWidth = window.innerWidth;
  const originalHeight = window.innerHeight;

  beforeEach(() => {
    resetAppLocaleForTests('en');
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1366 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 840 });
  });

  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: originalWidth });
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: originalHeight });
    resetAppLocaleForTests();
    vi.restoreAllMocks();
  });

  it('anchors SubscriptionQuotaPopover upward with bottom, maxHeight, and left clamping when placement="top" and align="auto" on left half', () => {
    render(
      <SubscriptionQuotaPopover
        allQuotas={{}}
        selectedProvider="antigravity"
        onSelectProvider={vi.fn()}
        onRefresh={vi.fn()}
        onClose={vi.fn()}
        prefs={baseQuotaPrefs}
        anchorRect={makeRect({ top: 814, bottom: 840, left: 4, right: 90 })}
        placement="top"
        align="auto"
      />
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('data-placement', 'top');
    expect(dialog.style.bottom).toBe('32px');
    expect(dialog.style.top).toBe('');
    expect(dialog.style.maxHeight).toBe('calc(100vh - 72px)');
    expect(dialog.style.left).toBe('12px');
    expect(dialog.style.right).toBe('');
  });

  it('anchors SubscriptionQuotaPopover downward by default with right clamping', () => {
    render(
      <SubscriptionQuotaPopover
        allQuotas={{}}
        selectedProvider="antigravity"
        onSelectProvider={vi.fn()}
        onRefresh={vi.fn()}
        onClose={vi.fn()}
        prefs={baseQuotaPrefs}
        anchorRect={makeRect({ top: 8, bottom: 34, left: 1180, right: 1280 })}
      />
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('data-placement', 'bottom');
    expect(dialog.style.top).toBe('40px');
    expect(dialog.style.bottom).toBe('');
    expect(dialog.style.right).toBe('86px');
  });

  it('anchors SystemResourcePopover upward with viewport clamping when placement="top"', () => {
    render(
      <SystemResourcePopover
        snapshot={baseSnapshot}
        history={[]}
        prefs={baseSystemPrefs}
        isRefreshing={false}
        onRefresh={vi.fn()}
        onClose={vi.fn()}
        anchorRect={makeRect({ top: 800, bottom: 826, left: 1200, right: 1360 })}
        placement="top"
        align="right"
      />
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('data-placement', 'top');
    expect(dialog.style.bottom).toBe('46px');
    expect(dialog.style.top).toBe('');
    expect(dialog.style.maxHeight).toBe('calc(100vh - 72px)');
    expect(dialog.style.right).toBe('12px');
  });

  it('renders SystemResourceBadge in compact borderless status-bar surface and forwards placement="top"', async () => {
    render(<SystemResourceBadge placement="top" surface="status-bar" />);
    const badge = screen.getByTestId('system-resource-badge');
    expect(badge).toHaveAttribute('data-surface', 'status-bar');
    expect(badge.className).toContain('system-resource-badge--status-bar');

    vi.spyOn(badge, 'getBoundingClientRect').mockReturnValue(
      makeRect({ top: 814, bottom: 840, left: 1120, right: 1220 })
    );

    await waitFor(() => {
      expect(screen.getByTestId('system-resource-ram-value')).not.toHaveTextContent('-- MB');
    });

    fireEvent.click(badge);
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveAttribute('data-placement', 'top');
    expect(dialog.style.bottom).toBe('32px');
    expect(dialog.style.top).toBe('');
  });

  it('anchors AgentUpdatesPopover upward and applies status-bar surface on AgentUpdatesBadge', () => {
    render(
      <AgentUpdatesPopover
        summary={baseUpdatesSummary}
        activeJobs={{}}
        onRefresh={vi.fn()}
        onClose={vi.fn()}
        anchorRect={makeRect({ top: 814, bottom: 840, left: 1260, right: 1358 })}
        placement="top"
        align="right"
      />
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('data-placement', 'top');
    expect(dialog.style.bottom).toBe('32px');
    expect(dialog.style.top).toBe('');
    expect(dialog.style.maxHeight).toBe('calc(100vh - 72px)');
    expect(dialog.style.right).toBe('12px');

    const { container } = render(<AgentUpdatesBadge placement="top" surface="status-bar" />);
    const badge = container.querySelector('[data-agent-updates-badge]') as HTMLElement;
    expect(badge).toHaveAttribute('data-surface', 'status-bar');
    expect(badge.style.height).toBe('20px');
  });
});
