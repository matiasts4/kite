import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import servicesHubManifestJson from '../../../../template-packs/mods/services-hub/mod.json';
import { validateModManifest, type KiteModManifest } from '../../../lib/mods/modSchema';
import {
  MOD_INSERT_PROMPT_EVENT,
  MOD_OPEN_BROWSER_URL_EVENT,
} from '../../../lib/mods/modIntentDispatcher';
import { ServicesHubMod } from './ServicesHubMod';

const mockListServices = vi.fn();
const mockStartService = vi.fn();
const mockStopService = vi.fn();
const mockGetLogs = vi.fn();

vi.mock('../../../lib/ipc/servicesHub', () => ({
  listServicesHub: (...args: unknown[]) => mockListServices(...args),
  startManagedService: (...args: unknown[]) => mockStartService(...args),
  stopManagedService: (...args: unknown[]) => mockStopService(...args),
  getManagedServiceLogs: (...args: unknown[]) => mockGetLogs(...args),
}));

vi.mock('../../../lib/mods/useModHostSlice', () => ({
  useModHostSlice: (key: string) => {
    if (key === 'git') {
      return {
        workspaceId: 'ws-1',
        workspaceName: 'Kite Repo',
        branch: 'main',
        ahead: 0,
        behind: 0,
        changedCount: 0,
        modifiedFiles: [],
        worktrees: [{ path: '/repo/kite', branch: 'main', isMain: true }],
      };
    }
    if (key === 'session') {
      return {
        workspaceId: 'ws-1',
        workspaceName: 'Kite Repo',
        activeThreadId: 't-1',
        activeThreadTitle: 'Services',
        effectiveMode: 'code',
        elapsedMinutes: 8,
        elapsedLabel: '8m',
        startedAtMs: 0,
      };
    }
    if (key === 'ports') {
      return [
        {
          port: 8080,
          host: 'localhost',
          url: 'http://localhost:8080',
          processName: 'vite-ext',
          source: 'probe',
        },
      ];
    }
    return {};
  },
}));

const BASE_MANIFEST = servicesHubManifestJson as unknown as KiteModManifest;

const BASE_DATA = {
  workspaceName: 'Kite Repo',
  workspaceChangedCount: 0,
  agentsTotalCount: 0,
  agentsRunningCount: 0,
  agentsNeedsYouCount: 0,
  threadsTotalCount: 1,
  threadsActiveTitle: 'Services',
  quotasSummaryPct: null,
  quotasStatusTone: 'neutral' as const,
  quotasActiveLabel: '',
  tasksPendingCount: 0,
  tasksInProgressCount: 0,
  tasksCompletedCount: 0,
  sessionElapsedLabel: '8m',
  skillsTotalCount: 0,
};

describe('ServicesHubMod', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListServices.mockResolvedValue({
      workspacePath: '/repo/kite',
      services: [
        {
          id: 'npm:dev',
          name: 'dev',
          command: 'npm run dev',
          runner: 'npm',
          sourceFile: 'package.json',
          category: 'dev',
          status: 'running',
          pid: 4242,
          exitCode: null,
          detectedPorts: [5173],
          startedAtMs: 1700000000000,
          logCount: 2,
        },
        {
          id: 'cargo:api',
          name: 'api',
          command: 'cargo run --bin api',
          runner: 'cargo',
          sourceFile: 'Cargo.toml',
          category: 'dev',
          status: 'error',
          pid: null,
          exitCode: 101,
          detectedPorts: [],
          startedAtMs: null,
          logCount: 1,
        },
      ],
    });
    mockGetLogs.mockResolvedValue({
      serviceId: 'npm:dev',
      status: 'running',
      totalLines: 2,
      lines: [
        { tsMs: 1700000001000, stream: 'stdout', text: 'VITE ready on http://localhost:5173' },
        { tsMs: 1700000002000, stream: 'stderr', text: 'Warning: slow transform' },
      ],
    });
    mockStartService.mockResolvedValue({
      id: 'cargo:api',
      name: 'api',
      command: 'cargo run --bin api',
      runner: 'cargo',
      sourceFile: 'Cargo.toml',
      category: 'dev',
      status: 'running',
      pid: 9001,
      exitCode: null,
      detectedPorts: [3000],
      startedAtMs: 1700000005000,
      logCount: 0,
    });
    mockStopService.mockResolvedValue({
      id: 'npm:dev',
      name: 'dev',
      command: 'npm run dev',
      runner: 'npm',
      sourceFile: 'package.json',
      category: 'dev',
      status: 'stopped',
      pid: null,
      exitCode: 0,
      detectedPorts: [],
      startedAtMs: null,
      logCount: 2,
    });
  });

  it('validates template-packs/mods/services-hub/mod.json as a v3 manifest v1.1.0', () => {
    const result = validateModManifest(servicesHubManifestJson);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.manifest.schemaVersion).toBe(3);
    expect(result.manifest.version).toBe('1.1.0');
    expect(result.manifest.overlay?.kind).toBe('dialog');
    expect(result.manifest.overlay?.widthPx).toBe(920);
    expect(result.manifest.overlay?.heightPx).toBe(600);
    expect(result.manifest.paletteCommands?.[0]?.id).toBe('services-hub-open');
  });

  it('renders quiet header, process cards, port chips, exit codes, and inline streaming logs', async () => {
    render(
      <ServicesHubMod
        manifest={BASE_MANIFEST}
        region="right-dock"
        slot="right-dock"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(mockListServices).toHaveBeenCalledWith('/repo/kite');
      expect(mockGetLogs).toHaveBeenCalledWith('/repo/kite', 'npm:dev', 300);
    });

    expect(screen.getByText('Services & Ports')).toBeTruthy();
    expect(screen.getByText('1 / 2 running')).toBeTruthy();
    expect(screen.getByText('exit 101')).toBeTruthy();
    expect(screen.getByTestId('sh-port-chip-5173')).toBeTruthy();
    expect(screen.getByText('VITE ready on http://localhost:5173')).toBeTruthy();
    expect(screen.getByText('Warning: slow transform')).toBeTruthy();
    expect(screen.getByTestId('sh-log-count').textContent).toContain('2 lines');
  });

  it('opens listening port in Browser, controls lifecycle, and sends error logs to agent', async () => {
    const browserSpy = vi.fn();
    const promptSpy = vi.fn();
    window.addEventListener(MOD_OPEN_BROWSER_URL_EVENT, browserSpy);
    window.addEventListener(MOD_INSERT_PROMPT_EVENT, promptSpy);

    render(
      <ServicesHubMod
        manifest={BASE_MANIFEST}
        region="right-dock"
        slot="right-dock"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );

    await waitFor(() => expect(screen.getByTestId('sh-port-chip-5173')).toBeTruthy());

    fireEvent.click(screen.getByTestId('sh-port-chip-5173'));
    expect(browserSpy).toHaveBeenCalledTimes(1);
    expect((browserSpy.mock.calls[0][0] as CustomEvent<{ url: string }>).detail.url).toBe(
      'http://localhost:5173'
    );

    fireEvent.click(screen.getByLabelText('Start api'));
    await waitFor(() => {
      expect(mockStartService).toHaveBeenCalledWith(
        '/repo/kite',
        'cargo:api',
        'api',
        'cargo run --bin api',
        'cargo'
      );
    });

    fireEvent.click(screen.getByLabelText('Stop dev'));
    await waitFor(() => {
      expect(mockStopService).toHaveBeenCalledWith('/repo/kite', 'npm:dev');
    });

    fireEvent.click(screen.getByLabelText('Send error logs for dev to agent'));
    await waitFor(() => expect(promptSpy).toHaveBeenCalledTimes(1));
    const promptDetail = (promptSpy.mock.calls[0][0] as CustomEvent<{ text: string }>).detail;
    expect(promptDetail.text).toContain('Warning: slow transform');

    window.removeEventListener(MOD_OPEN_BROWSER_URL_EVENT, browserSpy);
    window.removeEventListener(MOD_INSERT_PROMPT_EVENT, promptSpy);
  });

  it('supports Start all and Stop all bulk header controls', async () => {
    render(
      <ServicesHubMod
        manifest={BASE_MANIFEST}
        region="right-dock"
        slot="right-dock"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );

    await waitFor(() => expect(screen.getByTestId('sh-start-all-btn')).toBeTruthy());

    fireEvent.click(screen.getByTestId('sh-start-all-btn'));
    await waitFor(() => {
      expect(mockStartService).toHaveBeenCalledWith(
        '/repo/kite',
        'cargo:api',
        'api',
        'cargo run --bin api',
        'cargo'
      );
    });

    fireEvent.click(screen.getByTestId('sh-stop-all-btn'));
    await waitFor(() => {
      expect(mockStopService).toHaveBeenCalledWith('/repo/kite', 'npm:dev');
    });
  });

  it('filters log lines and supports copy, clear view, and refresh', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    render(
      <ServicesHubMod
        manifest={BASE_MANIFEST}
        region="right-dock"
        slot="right-dock"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );

    await waitFor(() => expect(screen.getByText('VITE ready on http://localhost:5173')).toBeTruthy());

    fireEvent.change(screen.getByTestId('sh-log-filter'), { target: { value: 'transform' } });
    expect(screen.getByTestId('sh-log-count').textContent).toBe('1 / 2 lines');
    expect(screen.queryByText('VITE ready on http://localhost:5173')).toBeNull();
    expect(screen.getByText('Warning: slow transform')).toBeTruthy();

    fireEvent.click(screen.getByTestId('sh-copy-logs-btn'));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('[stderr] Warning: slow transform');
    });

    fireEvent.click(screen.getByLabelText('Clear log filter'));
    expect(screen.getByTestId('sh-log-count').textContent).toBe('2 lines');

    fireEvent.click(screen.getByTestId('sh-clear-logs-btn'));
    expect(screen.getByTestId('sh-log-count').textContent).toContain('0 lines');

    fireEvent.click(screen.getByTestId('sh-refresh-logs-btn'));
    await waitFor(() => expect(mockGetLogs).toHaveBeenCalledTimes(2));
  });

  it('renders N running · M ports summary in status-bar and sidebar slots', async () => {
    const { rerender } = render(
      <ServicesHubMod
        manifest={BASE_MANIFEST}
        region="status-bar"
        slot="status-bar"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('services-hub-statusbar').textContent).toContain(
        '1 running · 2 ports'
      );
    });

    rerender(
      <ServicesHubMod
        manifest={BASE_MANIFEST}
        region="sidebar"
        slot="sidebar.mod-dock"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );

    expect(screen.getByTestId('services-hub-sidebar-summary').textContent).toContain(
      '1 running · 2 ports'
    );
  });
});
