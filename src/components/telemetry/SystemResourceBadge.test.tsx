import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SystemResourceBadge } from './SystemResourceBadge';
import {
  getActiveBrowserCutouts,
  isBrowserGloballyOccluded,
  resetBrowserOcclusionForTests,
} from '../../lib/browserOcclusion';
import { resetAppLocaleForTests, setAppLocale } from '../../lib/i18n';

const { mockCoreInvoke } = vi.hoisted(() => ({
  mockCoreInvoke: vi.fn(),
}));

vi.mock('../../lib/ipc/core', () => ({
  invokeCommand: mockCoreInvoke,
  isTauriEnvironment: vi.fn().mockReturnValue(true),
}));

vi.mock('../../lib/ipc', () => ({
  getSystemMetrics: vi.fn().mockResolvedValue({
    timestampMs: Date.now(),
    pid: 5120,
    uptimeSeconds: 340,
    memory: {
      appTotalBytes: 480 * 1024 * 1024,
      appCoreBytes: 360 * 1024 * 1024,
      appTerminalsBytes: 120 * 1024 * 1024,
      systemTotalBytes: 32 * 1024 * 1024 * 1024,
      systemUsedBytes: 14 * 1024 * 1024 * 1024,
      systemAvailableBytes: 18 * 1024 * 1024 * 1024,
      systemUsagePercent: 43.8,
      appShareOfSystemPercent: 1.5,
      pressure: 'normal',
    },
    cpu: {
      appUsagePercent: 3.4,
      systemUsagePercent: 12.8,
      logicalCores: 16,
      model: 'AMD Ryzen 9 16-Core Processor',
    },
    disk: {
      mountPoint: 'E:\\',
      totalBytes: 1024 * 1024 * 1024 * 1024,
      usedBytes: 412 * 1024 * 1024 * 1024,
      availableBytes: 612 * 1024 * 1024 * 1024,
      usagePercent: 40.2,
      appCacheBytes: 18 * 1024 * 1024,
    },
    runtime: {
      activeTerminals: 3,
      processCount: 5,
      breakdown: [
        { id: 'core', label: 'Núcleo Rust (Tauri Host)', memoryBytes: 85 * 1024 * 1024, processCount: 1 },
        { id: 'webview', label: 'Motor UI (WebView2 / GPU)', memoryBytes: 275 * 1024 * 1024, processCount: 1 },
        { id: 'terminals', label: 'Terminales PTY & Agentes', memoryBytes: 120 * 1024 * 1024, processCount: 3 },
      ],
      processes: [
        { pid: 5120, name: 'kite-code.exe', label: 'Núcleo Kite Code (Tauri Host)', category: 'core', memoryBytes: 85 * 1024 * 1024, privateBytes: 55 * 1024 * 1024 },
        { pid: 5124, name: 'msedgewebview2.exe', label: 'Motor UI (WebView2)', category: 'webview', memoryBytes: 275 * 1024 * 1024, privateBytes: 160 * 1024 * 1024 },
        { pid: 6100, name: 'node.exe', label: 'Antigravity CLI Agent', category: 'terminals', memoryBytes: 80 * 1024 * 1024, privateBytes: 60 * 1024 * 1024 },
        { pid: 6105, name: 'powershell.exe', label: 'PowerShell Shell', category: 'terminals', memoryBytes: 30 * 1024 * 1024, privateBytes: 20 * 1024 * 1024 },
        { pid: 6110, name: 'conhost.exe', label: 'Host de consola Windows (ConPTY)', category: 'terminals', memoryBytes: 10 * 1024 * 1024, privateBytes: 6 * 1024 * 1024 },
      ],
    },
  }),
  isTauriEnvironment: vi.fn().mockReturnValue(true),
  saveModelPricing: vi.fn().mockResolvedValue({ ok: true }),
  invokeCommand: vi.fn().mockResolvedValue({
    ok: true,
    engine_version: '0.1.0',
    lifetime: {
      requests: 3,
      raw_tokens: 10000,
      compressed_tokens: 2000,
      tokens_saved: 8000,
      savings_percent: 80,
      cache_hits: 1,
      cache_hit_rate: 33.3,
      estimated_usd_saved: 0.02,
    },
    session: {
      requests: 3,
      raw_tokens: 10000,
      compressed_tokens: 2000,
      tokens_saved: 8000,
      savings_percent: 80,
      cache_hits: 1,
      cache_hit_rate: 33.3,
      estimated_usd_saved: 0.02,
    },
    agents: [],
    models: [],
    categories: [],
    recent_sparkline: [],
    avg_overhead_ms: 1.2,
    ccr_entries: 1,
    shared_entries: 0,
    read_records: 2,
    quota_preservation: {
      saved_tokens_30d: 8000,
      pro_equivalent_pct: 0.16,
      tier_5x_pct: 0.03,
      tier_20x_pct: 0.01,
    },
  }),
}));

describe('SystemResourceBadge & SystemResourcePopover', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetBrowserOcclusionForTests();
    mockCoreInvoke.mockReset();
    mockCoreInvoke.mockResolvedValue(undefined);
    localStorage.clear();
  });

  it('displays total application RAM usage in the top bar badge', async () => {
    render(<SystemResourceBadge />);

    await waitFor(() => {
      expect(screen.getByTestId('system-resource-ram-value')).toHaveTextContent('480 MB');
    });
  });

  it('opens the resource monitor popover with RAM, CPU, and Disk breakdown when clicked', async () => {
    const user = userEvent.setup();
    render(<SystemResourceBadge />);

    await waitFor(() => {
      expect(screen.getByTestId('system-resource-ram-value')).toHaveTextContent('480 MB');
    });

    const badgeBtn = screen.getByTestId('system-resource-badge');
    await user.click(badgeBtn);

    expect(
      await screen.findByRole(
        'dialog',
        { name: /system and application resource monitor/i },
        { timeout: 5000 }
      )
    ).toBeInTheDocument();

    // Verifies process tree breakdown & system cards are shown
    expect(screen.getByText(/App Total RAM/i)).toBeInTheDocument();
    expect(screen.getByText(/Rust Core \(Tauri Host\)/i)).toBeInTheDocument();
    expect(screen.getByText(/UI Engine \(WebView2 \/ GPU\)/i)).toBeInTheDocument();
    expect(screen.getByText(/PTY Terminals & Agents/i)).toBeInTheDocument();
    expect(screen.getByText(/Processor \(CPU\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Disk \(E:\\\)/i)).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Headroom' })).not.toBeInTheDocument();

    // Switch to CPU tab
    await user.click(screen.getByRole('tab', { name: 'CPU' }));
    expect(screen.getByText(/Processor Load \(CPU\)/i)).toBeInTheDocument();
    expect(screen.getByText(/AMD Ryzen 9 16-Core Processor/i)).toBeInTheDocument();

    // Switch to Disk tab
    await user.click(screen.getByRole('tab', { name: 'Disk' }));
    expect(screen.getByText(/Local Storage \(E:\\\)/i)).toBeInTheDocument();

    // Switch to Context tab
    await user.click(screen.getByRole('tab', { name: 'Context' }));
    expect(await screen.findByText(/Net Savings/i)).toBeInTheDocument();

    // Toggle badge display mode to RAM + CPU
    await user.click(screen.getByRole('button', { name: 'RAM + CPU' }));
    expect(badgeBtn).toHaveTextContent('3.4%');
  });

  it('displays detailed process breakdown and private memory in the RAM tab', async () => {
    const user = userEvent.setup();
    render(<SystemResourceBadge />);

    await waitFor(() => {
      expect(screen.getByTestId('system-resource-ram-value')).toHaveTextContent('480 MB');
    });

    const badgeBtn = screen.getByTestId('system-resource-badge');
    await user.click(badgeBtn);

    // Switch to RAM tab
    await user.click(await screen.findByRole('tab', { name: 'RAM' }, { timeout: 5000 }));

    // Verifies explanatory note is displayed
    expect(screen.getByText(/Why does usage vary\?/i)).toBeInTheDocument();
    expect(screen.getByText(/Active Subprocesses/i)).toBeInTheDocument();

    // Verifies individual processes are listed
    expect(screen.getByText('PID 6100')).toBeInTheDocument();
    expect(screen.getByText(/Antigravity CLI Agent/i)).toBeInTheDocument();
    expect(screen.getByText('PID 5120')).toBeInTheDocument();
  });

  it('evaluates memory state relative to the machine capacity', async () => {
    const { evaluateMemoryPressure, getPressureColors } = await import('../../lib/systemMetrics');

    // 1. Light usage (<4% and <650MB) -> Low usage
    const lowState = evaluateMemoryPressure(
      400 * 1024 * 1024,
      32 * 1024 * 1024 * 1024,
      20 * 1024 * 1024 * 1024,
      37.5
    );
    expect(lowState).toBe('low');
    expect(getPressureColors(lowState).label).toBe('Low usage');

    // 2. Healthy normal work (1.8 GB on 32GB machine = 5.6%) -> Healthy
    const normalState = evaluateMemoryPressure(
      1800 * 1024 * 1024,
      32 * 1024 * 1024 * 1024,
      12 * 1024 * 1024 * 1024,
      62.5
    );
    expect(normalState).toBe('normal');
    expect(getPressureColors(normalState).label).toBe('Healthy');

    // 3. Intensive multi-process workload (>14% or >4GB) -> Active usage
    const moderateState = evaluateMemoryPressure(
      4500 * 1024 * 1024,
      32 * 1024 * 1024 * 1024,
      8 * 1024 * 1024 * 1024,
      75.0
    );
    expect(moderateState).toBe('moderate');
    expect(getPressureColors(moderateState).label).toBe('Active usage');

    // 4. Truly exhausted system (<900MB free and 95% full) -> Critical
    const criticalState = evaluateMemoryPressure(
      6000 * 1024 * 1024,
      32 * 1024 * 1024 * 1024,
      500 * 1024 * 1024,
      98.4
    );
    expect(criticalState).toBe('critical');
    expect(getPressureColors(criticalState).label).toBe('Critical');
  });

  it('supports grouping by project and by terminal with granular breakdown in RAM tab', async () => {
    const { getSystemMetrics } = await import('../../lib/ipc');
    (getSystemMetrics as any).mockResolvedValueOnce({
      timestampMs: Date.now(),
      pid: 5120,
      uptimeSeconds: 340,
      memory: {
        appTotalBytes: 800 * 1024 * 1024,
        appCoreBytes: 300 * 1024 * 1024,
        appTerminalsBytes: 500 * 1024 * 1024,
        systemTotalBytes: 32 * 1024 * 1024 * 1024,
        systemUsedBytes: 14 * 1024 * 1024 * 1024,
        systemAvailableBytes: 18 * 1024 * 1024 * 1024,
        systemUsagePercent: 43.8,
        appShareOfSystemPercent: 2.5,
        pressure: 'normal',
      },
      cpu: {
        appUsagePercent: 3.4,
        systemUsagePercent: 12.8,
        logicalCores: 16,
        model: 'AMD Ryzen 9 16-Core Processor',
      },
      disk: {
        mountPoint: 'E:\\',
        totalBytes: 1024 * 1024 * 1024 * 1024,
        usedBytes: 412 * 1024 * 1024 * 1024,
        availableBytes: 612 * 1024 * 1024 * 1024,
        usagePercent: 40.2,
        appCacheBytes: 18 * 1024 * 1024,
      },
      runtime: {
        activeTerminals: 2,
        processCount: 4,
        breakdown: [
          { id: 'core', label: 'Núcleo Rust (Tauri Host)', memoryBytes: 80 * 1024 * 1024, processCount: 1 },
          { id: 'webview', label: 'Motor UI (WebView2 / GPU)', memoryBytes: 220 * 1024 * 1024, processCount: 1 },
          { id: 'terminals', label: 'Terminales PTY & Agentes', memoryBytes: 500 * 1024 * 1024, processCount: 2 },
        ],
        workspaces: [
          {
            workspaceId: 'kite-core',
            displayName: 'kite-core',
            memoryBytes: 500 * 1024 * 1024,
            privateBytes: 350 * 1024 * 1024,
            processCount: 2,
            terminalCount: 1,
          },
        ],
        terminals: [
          {
            sessionId: 'term-agent-orion',
            title: 'Agente Antigravity',
            engine: 'antigravity',
            workspaceId: 'kite-core',
            isAgent: true,
            rootPid: 6200,
            memoryBytes: 500 * 1024 * 1024,
            privateBytes: 350 * 1024 * 1024,
            processCount: 2,
          },
        ],
        processes: [
          { pid: 5120, name: 'kite-code.exe', label: 'Núcleo Kite Code', category: 'core', role: 'core', memoryBytes: 80 * 1024 * 1024 },
          { pid: 5124, name: 'msedgewebview2.exe', label: 'Motor UI', category: 'webview', role: 'webview', memoryBytes: 220 * 1024 * 1024 },
          { pid: 6200, name: 'node.exe', label: 'Antigravity CLI Agent', category: 'terminals', role: 'agent', sessionId: 'term-agent-orion', workspaceId: 'kite-core', memoryBytes: 200 * 1024 * 1024 },
          { pid: 6250, name: 'rustc.exe', label: 'Compilador Rust', category: 'terminals', role: 'build', sessionId: 'term-agent-orion', workspaceId: 'kite-core', memoryBytes: 300 * 1024 * 1024 },
        ],
      },
    });

    const user = userEvent.setup();
    render(<SystemResourceBadge />);

    await waitFor(() => {
      expect(screen.getByTestId('system-resource-ram-value')).toHaveTextContent('800 MB');
    });

    await user.click(screen.getByTestId('system-resource-badge'));
    const dialog = await screen.findByRole('dialog', {
      name: /system and application resource monitor/i,
    });
    expect(dialog.textContent).not.toMatch(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u);

    await user.click(screen.getByRole('tab', { name: 'CPU' }));
    expect(dialog.textContent).not.toMatch(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u);

    await user.click(screen.getByRole('tab', { name: 'Disk' }));
    expect(dialog.textContent).not.toMatch(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u);

    await user.click(screen.getByRole('tab', { name: 'RAM' }));

    // Verifies workspace grouping is shown by default when workspaces exist
    expect(screen.getByText('kite-core')).toBeInTheDocument();
    expect(screen.getByText('PID 6250')).toBeInTheDocument();
    expect(screen.getByText('Build')).toBeInTheDocument();

    // Switch to "By Terminal" view
    await user.click(screen.getByRole('button', { name: /By Terminal/i }));
    expect(screen.getByText(/AI Agent/i)).toBeInTheDocument();
    expect(screen.getByText(/Agente Antigravity/i)).toBeInTheDocument();

    // Switch to "Full List" flat view
    await user.click(screen.getByRole('button', { name: /Full List/i }));
    expect(screen.getByText('PID 6200')).toBeInTheDocument();

    // Native SVG iconography only — zero emojis across Overview, CPU, Disk, and RAM tab views
    expect(dialog.textContent).not.toMatch(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u);
    expect(dialog.querySelector('.tm-alloc-bar')).not.toBeNull();
  });

  it('isolates popover scroll container on its own compositor layer without stacked backdrop-filter or nested scroll traps', async () => {
    const user = userEvent.setup();
    render(<SystemResourceBadge />);

    await waitFor(() => {
      expect(screen.getByTestId('system-resource-ram-value')).toHaveTextContent('480 MB');
    });

    await user.click(screen.getByTestId('system-resource-badge'));

    const dialog = await screen.findByRole(
      'dialog',
      {
        name: /system and application resource monitor/i,
      },
      { timeout: 5000 }
    );
    expect(dialog.style.backdropFilter).toBe('none');

    const scrollViewport = dialog.querySelector('.system-resource-popover__scroll') as HTMLElement | null;
    expect(scrollViewport).not.toBeNull();
    expect(scrollViewport?.style.willChange).toBe('scroll-position');
    expect(scrollViewport?.style.transform).toBe('translateZ(0)');

    // Switch to RAM tab and ensure process lists do not create nested overflow-y: auto scroll traps
    await user.click(screen.getByRole('tab', { name: 'RAM' }));
    const nestedAutoScrollers = Array.from(scrollViewport?.querySelectorAll('*') ?? []).filter(
      (el) => (el as HTMLElement).style?.overflowY === 'auto'
    );
    expect(nestedAutoScrollers).toHaveLength(0);

    // Must use an opaque solid plate instead of translucent --glass-modal-bg / --glass-overlay-bg
    expect(dialog.style.background).toContain('var(--menu-plate');
    expect(dialog.style.background).not.toContain('var(--glass-modal-bg');
    expect(dialog.style.background).not.toContain('var(--glass-overlay-bg');

    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const visualLangCss = fs.readFileSync('src/visual-language.css', 'utf8');
    const popoverRule =
      visualLangCss.match(/body\.kite-app \.system-resource-popover\s*\{[^}]*\}/)?.[0] ?? '';
    expect(popoverRule).toContain('var(--menu-plate');
    expect(popoverRule).not.toContain('var(--glass-modal-bg');
    expect(popoverRule).not.toContain('var(--glass-overlay-bg');
  });

  it('displays live runtime transport telemetry breakdown in the Overview tab', async () => {
    mockCoreInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_runtime_transport_metrics') {
        return {
          activeMuxDaemons: 3,
          agyAcp: { daemons: 1, sessions: 4 },
          opencode: { servers: 1, leases: 2 },
          grok: { daemons: 1, sessions: 1 },
          mcpHub: {
            httpRunning: true,
            port: 43120,
            requestCount: 19,
            pooledStdioServers: 2,
          },
          activeFastLaneSessions: 5,
          governor: {
            heavyActive: 2,
            heavyLimit: 4,
            multiplexedActive: 7,
            multiplexedLimit: 16,
            heavyQueued: 1,
          },
          settings: {
            fastLaneEnabled: true,
            mcpHttpHubEnabled: true,
            maxHeavyProcesses: 4,
          },
        };
      }
      return undefined;
    });

    const user = userEvent.setup();
    render(<SystemResourceBadge />);

    await waitFor(() => {
      expect(screen.getByTestId('system-resource-ram-value')).toHaveTextContent('480 MB');
    });

    await user.click(screen.getByTestId('system-resource-badge'));
    await screen.findByRole(
      'dialog',
      { name: /system and application resource monitor/i },
      { timeout: 5000 }
    );

    await waitFor(() => {
      expect(mockCoreInvoke).toHaveBeenCalledWith('get_runtime_transport_metrics');
    });

    expect(await screen.findByText('Multiplexed daemons')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
    expect(screen.getByText('7 mux sessions')).toBeInTheDocument();
    expect(screen.getByText('MCP Pool')).toBeInTheDocument();
    expect(screen.getByText('2 servers · HTTP active')).toBeInTheDocument();
    expect(screen.getByText('Fast Lane')).toBeInTheDocument();
    expect(screen.getByText('5 sessions')).toBeInTheDocument();
    expect(screen.getByText('Heavy concurrency')).toBeInTheDocument();
    expect(screen.getByText('2/4')).toBeInTheDocument();
  });

  it('falls back cleanly to zeroed runtime transport metrics when IPC rejects or returns undefined', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockCoreInvoke.mockRejectedValue(new Error('backend unavailable'));

    const user = userEvent.setup();
    render(<SystemResourceBadge />);

    await waitFor(() => {
      expect(screen.getByTestId('system-resource-ram-value')).toHaveTextContent('480 MB');
    });

    await user.click(screen.getByTestId('system-resource-badge'));
    await screen.findByRole(
      'dialog',
      { name: /system and application resource monitor/i },
      { timeout: 5000 }
    );

    expect(await screen.findByText('Multiplexed daemons')).toBeInTheDocument();
    expect(screen.getByText('0 mux sessions')).toBeInTheDocument();
    expect(screen.getByText('0 servers · HTTP idle')).toBeInTheDocument();
    expect(screen.getByText('0 sessions')).toBeInTheDocument();
    expect(screen.getByText('0/0')).toBeInTheDocument();
    warnSpy.mockRestore();
  });

  it('registers a live browser occlusion cutout while the resource popover is open and releases it on close', async () => {
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute('role') === 'dialog') {
        return {
          x: 860,
          y: 44,
          left: 860,
          top: 44,
          right: 1220,
          bottom: 424,
          width: 360,
          height: 380,
          toJSON: () => ({}),
        } as DOMRect;
      }
      return {
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        width: 0,
        height: 0,
        toJSON: () => ({}),
      } as DOMRect;
    });
    try {
      const user = userEvent.setup();
      render(<SystemResourceBadge />);

      await waitFor(() => {
        expect(screen.getByTestId('system-resource-ram-value')).toHaveTextContent('480 MB');
      });

      expect(isBrowserGloballyOccluded()).toBe(false);
      expect(getActiveBrowserCutouts()).toEqual([]);
      await user.click(screen.getByTestId('system-resource-badge'));

      await screen.findByRole(
        'dialog',
        { name: /system and application resource monitor/i },
        { timeout: 5000 }
      );
      await waitFor(() => {
        expect(getActiveBrowserCutouts()).toEqual([
          { x: 860, y: 44, width: 360, height: 380, radius: 14 },
        ]);
      });
      expect(isBrowserGloballyOccluded()).toBe(false);

      await user.click(screen.getByTestId('system-resource-badge'));
      await waitFor(() => {
        expect(getActiveBrowserCutouts()).toEqual([]);
      });
    } finally {
      rectSpy.mockRestore();
    }
  });

  it('switches SystemResourceBadge and SystemResourcePopover copy live between English and Spanish', async () => {
    resetAppLocaleForTests('en');
    try {
      const user = userEvent.setup();
      render(<SystemResourceBadge />);

      await waitFor(() => {
        expect(screen.getByTestId('system-resource-ram-value')).toHaveTextContent('480 MB');
      });

      await user.click(screen.getByTestId('system-resource-badge'));
      await screen.findByRole(
        'dialog',
        { name: /system and application resource monitor/i },
        { timeout: 5000 }
      );
      expect(screen.getByText('Resource Monitor')).toBeInTheDocument();

      act(() => {
        setAppLocale('es');
      });

      expect(
        screen.getByRole('dialog', { name: /monitor de recursos del sistema y la aplicación/i })
      ).toBeInTheDocument();
      expect(screen.getByText('Monitor de recursos')).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'Resumen' })).toBeInTheDocument();
    } finally {
      resetAppLocaleForTests();
    }
  });

  it('renders Canto CpuChipIcon static fast-path and normalizes both legacy Spanish and English telemetry labels', async () => {
    render(<SystemResourceBadge />);
    await waitFor(() => {
      expect(screen.getByTestId('system-resource-ram-value')).toHaveTextContent('480 MB');
    });

    const badge = screen.getByTestId('system-resource-badge');
    const cantoCpuSvg = badge.querySelector('svg[data-canto-icon="cpu-chip"]');
    expect(cantoCpuSvg).not.toBeNull();
    expect(cantoCpuSvg).toHaveAttribute('data-animated', 'false');

    const { normalizeTelemetryLabel, fetchSystemMetricsSnapshot } = await import('../../lib/systemMetrics');
    expect(normalizeTelemetryLabel('Motor UI (WebView2 / GPU)')).toBe('UI Engine (WebView2 / GPU)');
    expect(normalizeTelemetryLabel('Motor UI (WebView / GPU)')).toBe('UI Engine (WebView / GPU)');
    expect(normalizeTelemetryLabel('Motor Persistente (kite-core --daemon)')).toBe(
      'Persistent Core (kite-core --daemon)'
    );
    expect(normalizeTelemetryLabel('Servidor MCP (engram)')).toBe('MCP Server (engram)');
    expect(normalizeTelemetryLabel('Rust Core (Tauri Host)')).toBe('Rust Core (Tauri Host)');
    expect(normalizeTelemetryLabel('MCP Servers & Tools')).toBe('MCP Servers & Tools');

    const { getSystemMetrics } = await import('../../lib/ipc');
    (getSystemMetrics as any).mockResolvedValueOnce({
      timestampMs: Date.now(),
      pid: 5120,
      uptimeSeconds: 120,
      memory: {
        appTotalBytes: 400 * 1024 * 1024,
        appPrivateBytes: 380 * 1024 * 1024,
        appWorkingSetBytes: 640 * 1024 * 1024,
        appCoreBytes: 250 * 1024 * 1024,
        appTerminalsBytes: 100 * 1024 * 1024,
        appMcpsBytes: 50 * 1024 * 1024,
        systemTotalBytes: 32 * 1024 * 1024 * 1024,
        systemUsedBytes: 12 * 1024 * 1024 * 1024,
        systemAvailableBytes: 20 * 1024 * 1024 * 1024,
        systemUsagePercent: 37.5,
      },
      runtime: {
        activeTerminals: 1,
        processCount: 4,
        breakdown: [
          { id: 'core', label: 'Rust Core (Tauri Host)', memoryBytes: 100 * 1024 * 1024, processCount: 1 },
          { id: 'webview', label: 'UI Engine (WebView2 / GPU)', memoryBytes: 150 * 1024 * 1024, processCount: 1 },
          { id: 'terminals', label: 'PTY Terminals & Agents', memoryBytes: 100 * 1024 * 1024, processCount: 1 },
          { id: 'mcps', label: 'MCP Servers & Tools', memoryBytes: 50 * 1024 * 1024, processCount: 1 },
        ],
        processes: [
          {
            pid: 5120,
            name: 'kite-code.exe',
            label: 'Kite Code Core (Tauri Host)',
            category: 'core',
            memoryBytes: 100 * 1024 * 1024,
            privateBytes: 95 * 1024 * 1024,
            workingSetBytes: 180 * 1024 * 1024,
          },
        ],
      },
    });

    const snap = await fetchSystemMetricsSnapshot();
    expect(snap.memory.appWorkingSetBytes).toBe(640 * 1024 * 1024);
    expect(snap.runtime.processes?.[0].workingSetBytes).toBe(180 * 1024 * 1024);
    expect(snap.runtime.processes?.[0].privateBytes).toBe(95 * 1024 * 1024);
    const totalBreakdown = snap.runtime.breakdown.reduce((sum, g) => sum + g.memoryBytes, 0);
    expect(totalBreakdown).toBe(snap.memory.appTotalBytes);
  });

  it('guards overlapping pollMetrics calls with inFlightRef, uses >=10s idle polling when closed, and clears visibility timer on unmount', async () => {
    const { getSystemMetrics } = await import('../../lib/ipc');
    vi.useFakeTimers();
    const originalVisibilityDesc = Object.getOwnPropertyDescriptor(document, 'visibilityState');

    try {
      let resolveFirst!: (val: any) => void;
      const pendingFirst = new Promise((resolve) => {
        resolveFirst = resolve;
      });
      (getSystemMetrics as any).mockReturnValueOnce(pendingFirst);

      const { unmount } = render(<SystemResourceBadge />);

      // Initial poll starts at 0ms in tests; second trigger via visibilitychange while in-flight must NOT stack
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(getSystemMetrics).toHaveBeenCalledTimes(1);

      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'visible',
      });
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(getSystemMetrics).toHaveBeenCalledTimes(1);

      // Settle first call
      await act(async () => {
        resolveFirst({
          timestampMs: Date.now(),
          pid: 5120,
          uptimeSeconds: 10,
          memory: {
            appTotalBytes: 480 * 1024 * 1024,
            appCoreBytes: 360 * 1024 * 1024,
            appTerminalsBytes: 120 * 1024 * 1024,
            systemTotalBytes: 32 * 1024 * 1024 * 1024,
            systemUsedBytes: 14 * 1024 * 1024 * 1024,
            systemAvailableBytes: 18 * 1024 * 1024 * 1024,
            systemUsagePercent: 43.8,
          },
          cpu: { appUsagePercent: 2.0, systemUsagePercent: 10.0, logicalCores: 8, model: 'CPU' },
          disk: { mountPoint: 'C:\\', totalBytes: 100, usedBytes: 40, availableBytes: 60, usagePercent: 40, appCacheBytes: 0 },
          runtime: { activeTerminals: 0, processCount: 1, breakdown: [] },
        });
        await Promise.resolve();
      });

      const callsAfterFirst = (getSystemMetrics as any).mock.calls.length;

      // With popover closed and default 3s pref, idle background polling backs off to >= 10s
      await act(async () => {
        await vi.advanceTimersByTimeAsync(7500);
      });
      expect((getSystemMetrics as any).mock.calls.length).toBe(callsAfterFirst);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect((getSystemMetrics as any).mock.calls.length).toBeGreaterThan(callsAfterFirst);

      // Schedule a visibility timer and immediately unmount before 2s -> must be cancelled cleanly
      const callsBeforeUnmount = (getSystemMetrics as any).mock.calls.length;
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      unmount();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect((getSystemMetrics as any).mock.calls.length).toBe(callsBeforeUnmount);
    } finally {
      if (originalVisibilityDesc) {
        Object.defineProperty(document, 'visibilityState', originalVisibilityDesc);
      } else {
        delete (document as any).visibilityState;
      }
      vi.useRealTimers();
    }
  });

  it('pauses FPS rAF loop when hidden, refreshes transportMetrics on manual refresh, and memoizes MemoryProcessTab workspace JSON parse', async () => {
    localStorage.setItem(
      'kite.cached_workspaces',
      JSON.stringify([
        { id: 'ws-a', displayName: 'Alpha Workspace' },
        { id: 'ws-b', displayName: 'Beta Workspace' },
      ])
    );

    const { getSystemMetrics } = await import('../../lib/ipc');
    const previousMockImpl = (getSystemMetrics as any).getMockImplementation();
    (getSystemMetrics as any).mockResolvedValue({
      timestampMs: Date.now(),
      pid: 5120,
      uptimeSeconds: 340,
      memory: {
        appTotalBytes: 800 * 1024 * 1024,
        appCoreBytes: 300 * 1024 * 1024,
        appTerminalsBytes: 500 * 1024 * 1024,
        systemTotalBytes: 32 * 1024 * 1024 * 1024,
        systemUsedBytes: 14 * 1024 * 1024 * 1024,
        systemAvailableBytes: 18 * 1024 * 1024 * 1024,
        systemUsagePercent: 43.8,
        appShareOfSystemPercent: 2.5,
        pressure: 'normal',
      },
      cpu: { appUsagePercent: 3.4, systemUsagePercent: 12.8, logicalCores: 16, model: 'CPU' },
      disk: { mountPoint: 'E:\\', totalBytes: 1000, usedBytes: 400, availableBytes: 600, usagePercent: 40, appCacheBytes: 10 },
      runtime: {
        activeTerminals: 2,
        processCount: 4,
        breakdown: [
          { id: 'core', label: 'Rust Core (Tauri Host)', memoryBytes: 300 * 1024 * 1024, processCount: 1 },
          { id: 'terminals', label: 'PTY Terminals & Agents', memoryBytes: 500 * 1024 * 1024, processCount: 3 },
        ],
        workspaces: [
          { workspaceId: 'ws-a', displayName: 'ws-a', memoryBytes: 250 * 1024 * 1024, processCount: 2, terminalCount: 1 },
          { workspaceId: 'ws-b', displayName: 'ws-b', memoryBytes: 250 * 1024 * 1024, processCount: 1, terminalCount: 1 },
        ],
        terminals: [
          { sessionId: 't1', title: 'Agent One', engine: 'antigravity', workspaceId: 'ws-a', isAgent: true, rootPid: 6200, memoryBytes: 250 * 1024 * 1024, processCount: 2 },
          { sessionId: 't2', title: 'Shell Two', engine: 'pwsh', workspaceId: 'ws-b', isAgent: false, rootPid: 6300, memoryBytes: 250 * 1024 * 1024, processCount: 1 },
        ],
        processes: [
          { pid: 6200, name: 'agy.exe', label: 'Antigravity CLI Agent', category: 'terminals', role: 'agent', sessionId: 't1', workspaceId: 'ws-a', memoryBytes: 150 * 1024 * 1024 },
          { pid: 6201, name: 'node.exe', label: 'MCP Server (engram)', category: 'terminals', role: 'mcp', sessionId: 't1', workspaceId: 'ws-a', memoryBytes: 100 * 1024 * 1024 },
          { pid: 6300, name: 'pwsh.exe', label: 'PowerShell Shell', category: 'terminals', role: 'terminal', sessionId: 't2', workspaceId: 'ws-b', memoryBytes: 250 * 1024 * 1024 },
        ],
      },
    });

    const cancelRafSpy = vi.spyOn(window, 'cancelAnimationFrame');
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame');
    const originalVisibilityDesc = Object.getOwnPropertyDescriptor(document, 'visibilityState');

    try {
      const user = userEvent.setup();
      render(<SystemResourceBadge />);

      await waitFor(() => {
        expect(screen.getByTestId('system-resource-ram-value')).toHaveTextContent('800 MB');
      });

      await user.click(screen.getByTestId('system-resource-badge'));
      await screen.findByRole('dialog', { name: /system and application resource monitor/i });

      await waitFor(() => {
        expect(mockCoreInvoke).toHaveBeenCalledWith('get_runtime_transport_metrics');
      });
      const initialTransportCalls = mockCoreInvoke.mock.calls.filter(
        ([cmd]) => cmd === 'get_runtime_transport_metrics'
      ).length;

      // Manual refresh must trigger an updated transportMetrics fetch on Overview
      await user.click(screen.getByRole('button', { name: /Refresh metrics now/i }));
      await waitFor(() => {
        const nextTransportCalls = mockCoreInvoke.mock.calls.filter(
          ([cmd]) => cmd === 'get_runtime_transport_metrics'
        ).length;
        expect(nextTransportCalls).toBeGreaterThan(initialTransportCalls);
      });

      // Hidden document state must pause the FPS rAF loop cleanly and resume when visible
      const cancelCountBeforeHide = cancelRafSpy.mock.calls.length;
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'hidden',
      });
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(cancelRafSpy.mock.calls.length).toBeGreaterThan(cancelCountBeforeHide);

      const rafCountBeforeVisible = rafSpy.mock.calls.length;
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'visible',
      });
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(rafSpy.mock.calls.length).toBeGreaterThan(rafCountBeforeVisible);

      // Spy on window.localStorage.getItem & JSON.parse before opening RAM tab -> must parse kite.cached_workspaces once, not per row
      const getItemSpy = vi.spyOn(window.localStorage, 'getItem');
      const jsonParseSpy = vi.spyOn(JSON, 'parse');
      await user.click(screen.getByRole('tab', { name: 'RAM' }));
      expect(screen.getByText('Alpha Workspace')).toBeInTheDocument();
      expect(screen.getByText('Beta Workspace')).toBeInTheDocument();

      const wsReadsOnOpen = getItemSpy.mock.calls.filter(([k]) => k === 'kite.cached_workspaces').length;
      expect(wsReadsOnOpen).toBe(1);
      expect(jsonParseSpy).toHaveBeenCalledTimes(1);

      // Switching between By Terminal & Full List with same snapshot must NOT re-parse localStorage
      await user.click(screen.getByRole('button', { name: /By Terminal/i }));
      await user.click(screen.getByRole('button', { name: /Full List/i }));
      const wsReadsAfterTabs = getItemSpy.mock.calls.filter(([k]) => k === 'kite.cached_workspaces').length;
      expect(wsReadsAfterTabs).toBe(1);
      expect(jsonParseSpy).toHaveBeenCalledTimes(1);
    } finally {
      if (previousMockImpl) {
        (getSystemMetrics as any).mockImplementation(previousMockImpl);
      }
      vi.restoreAllMocks();
      if (originalVisibilityDesc) {
        Object.defineProperty(document, 'visibilityState', originalVisibilityDesc);
      } else {
        delete (document as any).visibilityState;
      }
    }
  });

  it('renders renewed multi-gauge Overview layout with Now/Peak stats and interactive memory breakdown chips', async () => {
    const { getSystemMetrics } = await import('../../lib/ipc');
    const previousMockImpl = (getSystemMetrics as any).getMockImplementation();
    (getSystemMetrics as any).mockResolvedValue({
      timestampMs: Date.now(),
      pid: 5120,
      uptimeSeconds: 340,
      memory: {
        appTotalBytes: 480 * 1024 * 1024,
        appCoreBytes: 360 * 1024 * 1024,
        appTerminalsBytes: 120 * 1024 * 1024,
        systemTotalBytes: 32 * 1024 * 1024 * 1024,
        systemUsedBytes: 14 * 1024 * 1024 * 1024,
        systemAvailableBytes: 18 * 1024 * 1024 * 1024,
        systemUsagePercent: 43.8,
        appShareOfSystemPercent: 1.5,
        pressure: 'normal',
      },
      cpu: {
        appUsagePercent: 3.4,
        systemUsagePercent: 12.8,
        logicalCores: 16,
        model: 'AMD Ryzen 9 16-Core Processor',
      },
      disk: {
        mountPoint: 'E:\\',
        totalBytes: 1024 * 1024 * 1024 * 1024,
        usedBytes: 412 * 1024 * 1024 * 1024,
        availableBytes: 612 * 1024 * 1024 * 1024,
        usagePercent: 40.2,
        appCacheBytes: 18 * 1024 * 1024,
      },
      runtime: {
        activeTerminals: 3,
        processCount: 5,
        breakdown: [
          { id: 'core', label: 'Rust Core (Tauri Host)', memoryBytes: 85 * 1024 * 1024, processCount: 1 },
          { id: 'webview', label: 'UI Engine (WebView2 / GPU)', memoryBytes: 275 * 1024 * 1024, processCount: 1 },
          { id: 'terminals', label: 'PTY Terminals & Agents', memoryBytes: 120 * 1024 * 1024, processCount: 3 },
        ],
        processes: [],
      },
    });

    try {
      const user = userEvent.setup();
      render(<SystemResourceBadge />);

      await waitFor(() => {
        expect(screen.getByTestId('system-resource-ram-value')).toHaveTextContent('480 MB');
      });

      await user.click(screen.getByTestId('system-resource-badge'));
      const dialog = await screen.findByRole('dialog', {
        name: /system and application resource monitor/i,
      });

      const gauges = dialog.querySelectorAll('[data-slot="circular-gauge"]');
      expect(gauges.length).toBeGreaterThanOrEqual(3);

      const trendStats = dialog.querySelectorAll('[data-slot="resource-trend-stats"]');
      expect(trendStats).toHaveLength(2);
      expect(trendStats[0]).toHaveTextContent(/Now 44%/);
      expect(trendStats[0]).toHaveTextContent(/Peak 44%/);
      expect(trendStats[1]).toHaveTextContent(/Now 13%/);
      expect(trendStats[1]).toHaveTextContent(/Peak 13%/);

      const kpiTiles = dialog.querySelector('[data-slot="resource-kpi-tiles"]');
      expect(kpiTiles).not.toBeNull();

      const chips = dialog.querySelectorAll('[data-slot="resource-segment-chip"]');
      expect(chips.length).toBeGreaterThanOrEqual(3);

      await user.click(chips[0]);
      expect(chips[0]).toHaveAttribute('aria-pressed', 'true');
      expect(chips[0]).toHaveAttribute('data-active', 'true');
      expect(dialog.querySelector('.tm-alloc-seg[data-highlighted="true"]')).not.toBeNull();
      expect(dialog.querySelector('.tm-alloc-seg[data-dimmed="true"]')).not.toBeNull();

      await user.click(chips[0]);
      expect(chips[0]).toHaveAttribute('aria-pressed', 'false');
      expect(dialog.querySelector('.tm-alloc-seg[data-highlighted="true"]')).toBeNull();
    } finally {
      if (previousMockImpl) {
        (getSystemMetrics as any).mockImplementation(previousMockImpl);
      }
    }
  });

  it('renders enriched CpuTab and DiskTab metrics and enforces fixed popover dimensions in CSS', async () => {
    const user = userEvent.setup();
    render(<SystemResourceBadge />);

    await waitFor(() => {
      expect(screen.getByTestId('system-resource-ram-value')).toHaveTextContent('480 MB');
    });

    await user.click(screen.getByTestId('system-resource-badge'));
    await screen.findByRole('dialog', {
      name: /system and application resource monitor/i,
    });

    // CPU tab enriched views (without Recent CPU Samples noise)
    await user.click(screen.getByRole('tab', { name: 'CPU' }));
    expect(screen.getByTestId('cpu-trend-stats')).toHaveTextContent(/Now 13%/);
    expect(screen.getByTestId('cpu-dual-bars')).toHaveTextContent('App CPU Share');
    expect(screen.getByTestId('cpu-dual-bars')).toHaveTextContent('Total System CPU');
    expect(screen.getByTestId('cpu-kpi-tiles')).toHaveTextContent('16 threads');
    expect(screen.queryByTestId('cpu-history-strip')).not.toBeInTheDocument();
    expect(screen.queryByText(/Recent CPU Samples/i)).not.toBeInTheDocument();

    // Disk tab enriched views
    await user.click(screen.getByRole('tab', { name: 'Disk' }));
    expect(screen.getByTestId('disk-health-badge')).toHaveTextContent('Healthy');
    expect(screen.getByTestId('disk-meter-markers')).toHaveTextContent(/Used 40\.2%/);
    expect(screen.getByTestId('disk-meter-markers')).toHaveTextContent(/Free 59\.8%/);
    expect(screen.getByTestId('disk-kpi-tiles')).toHaveTextContent('App Cache & Scrollback');
    expect(screen.getByTestId('disk-threshold-guidance')).toHaveTextContent(/before 75% high/);

    // Verify fixed dimensions and zero hardcoded hex colors in telemetry CSS files
    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const baseCss = fs.readFileSync('src/components/telemetry/telemetry-popover.css', 'utf8');
    const compactCss = fs.readFileSync(
      'src/components/telemetry/telemetry-popover-compact.css',
      'utf8'
    );
    expect(baseCss).toContain('width: min(416px, calc(100vw - 24px));');
    expect(baseCss).toContain('height: 430px;');
    expect(baseCss).toContain('min-height: 430px;');
    expect(baseCss).toContain('max-height: 430px;');
    expect(compactCss).toContain('height: min(390px, calc(100vh - 156px));');
    expect(compactCss).toContain('min-height: min(390px, calc(100vh - 156px));');
    expect(compactCss).toContain('max-height: min(390px, calc(100vh - 156px));');
    expect(baseCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(compactCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
