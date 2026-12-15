import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { AgentUpdatesBadge } from './AgentUpdatesBadge';
import { AgentUpdatesPopover } from './AgentUpdatesPopover';
import type { AgentUpdatesSummary } from '../../types/agentUpdates';
import { resetAppLocaleForTests, setAppLocale } from '../../lib/i18n';

vi.mock('../../lib/agentUpdates', () => {
  const mockSummary: AgentUpdatesSummary = {
    totalSupported: 8,
    installedCount: 4,
    outdatedCount: 2,
    advisories: {
      antigravity: {
        engine: 'antigravity',
        displayName: 'Antigravity',
        state: 'outdated',
        currentVersion: '1.4.5',
        latestVersion: '1.4.12',
        updateCommand: 'agy update',
        checkedAtUnixMs: Date.now(),
      },
      codex: {
        engine: 'codex',
        displayName: 'Codex',
        state: 'outdated',
        currentVersion: '0.164.0',
        latestVersion: '0.166.0',
        updateCommand: 'codex update',
        checkedAtUnixMs: Date.now(),
      },
      grok: {
        engine: 'grok',
        displayName: 'Grok Build',
        state: 'up_to_date',
        currentVersion: '1.0.70',
        latestVersion: '1.0.70',
        updateCommand: 'grok update',
        checkedAtUnixMs: Date.now(),
      },
    },
    lastCheckedUnixMs: Date.now(),
  };

  return {
    useAgentUpdates: vi.fn(() => ({
      summary: mockSummary,
      activeJobs: {},
      isChecking: false,
      refresh: vi.fn(),
      triggerJob: vi.fn(),
    })),
    triggerAgentToolJob: vi.fn().mockResolvedValue({
      jobId: 'mock-1',
      engine: 'antigravity',
      action: 'update',
      status: 'running',
      startedAtUnixMs: Date.now(),
    }),
  };
});

describe('AgentUpdatesBadge', () => {
  beforeEach(() => {
    resetAppLocaleForTests('es');
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('renders badge with count when outdated engines exist', () => {
    render(<AgentUpdatesBadge />);
    const badge = screen.getByRole('button', { name: /2 actualizaciones de agentes disponibles/i });
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveTextContent('2');
  });

  it('uses unified pill classes, Lucide icon, compact Updates label, and dialog semantics', () => {
    const { container } = render(<AgentUpdatesBadge />);
    const badge = screen.getByRole('button', { name: /2 actualizaciones de agentes disponibles/i });
    expect(badge).toHaveClass('agent-updates-badge');
    expect(badge).toHaveAttribute('aria-haspopup', 'dialog');
    expect(badge.querySelector('svg.lucide')).toBeInTheDocument();
    expect(badge.querySelector('.agent-updates-badge__label')).toHaveTextContent('Actualizaciones');
    expect(badge.querySelector('.agent-updates-badge__count')).toHaveTextContent('2');
    expect(container.querySelector('.agent-updates-container')).toBeInTheDocument();
  });

  it('opens AgentUpdatesPopover when clicked', () => {
    render(<AgentUpdatesBadge />);
    const badge = screen.getByRole('button', { name: /2 actualizaciones de agentes disponibles/i });
    fireEvent.click(badge);

    expect(screen.getByRole('dialog', { name: /actualizaciones de agentes/i })).toBeInTheDocument();
    expect(screen.getByText('Antigravity')).toBeInTheDocument();
    expect(screen.getByText('Codex')).toBeInTheDocument();
    expect(screen.queryByText('Grok Build')).not.toBeInTheDocument(); // Only outdated in popover
  });

  it('renders English by default and switches live to Spanish', () => {
    resetAppLocaleForTests('en');
    render(<AgentUpdatesBadge />);
    const badge = screen.getByRole('button', { name: /2 agent updates available/i });
    expect(badge).toBeInTheDocument();
    expect(badge.querySelector('.agent-updates-badge__label')).toHaveTextContent('Updates');

    act(() => {
      setAppLocale('es');
    });
    expect(screen.getByRole('button', { name: /2 actualizaciones de agentes disponibles/i })).toBeInTheDocument();
    expect(badge.querySelector('.agent-updates-badge__label')).toHaveTextContent('Actualizaciones');
  });

  it('adopts Canto AgentUpdatesPill craft, @canto-ui/icons ArrowUpRightIcon, and >=26px height', () => {
    const { container } = render(<AgentUpdatesBadge />);
    const wrapper = container.querySelector('.agent-updates-container');
    expect(wrapper).toHaveClass('canto-kite-scope');

    const badge = screen.getByRole('button', { name: /2 actualizaciones de agentes disponibles/i });
    expect(badge).toHaveAttribute('data-slot', 'agent-updates-pill');
    expect(badge).toHaveAttribute('data-edition', 'renewed');
    expect(badge).toHaveClass('canto-updates-pill');
    expect(badge.style.height).toContain('--vl-control-sm');
    expect(badge.querySelector('[data-slot="agent-updates-dot"]')).toBeInTheDocument();
    expect(badge.querySelector('svg[data-canto-icon="arrow-up-right"]')).toBeInTheDocument();
  });

  it('stays visible with updating state while an automatic background update job is running', async () => {
    const mod = await import('../../lib/agentUpdates');
    vi.mocked(mod.useAgentUpdates).mockReturnValueOnce({
      summary: {
        totalSupported: 1,
        installedCount: 1,
        outdatedCount: 0,
        advisories: {},
        lastCheckedUnixMs: Date.now(),
      },
      activeJobs: {
        antigravity: {
          jobId: 'auto-1',
          engine: 'antigravity',
          action: 'update',
          status: 'running',
          startedAtUnixMs: Date.now(),
        },
      },
      isChecking: false,
      preferences: { autoUpdate: true, disabledEngines: [] },
      autoUpdate: true,
      trackedEngines: ['antigravity'],
      isEngineTracked: () => true,
      isEngineUpdateDetectionEnabled: () => true,
      setAutoUpdate: vi.fn(),
      setEngineUpdateTracking: vi.fn(),
      refresh: vi.fn(),
      triggerJob: vi.fn(),
    });

    render(<AgentUpdatesBadge />);
    const badge = screen.getByRole('button', { name: /actualizando 1 agente en segundo plano/i });
    expect(badge).toHaveAttribute('data-updating', 'true');
    expect(badge.querySelector('.agent-updates-badge__label')).toHaveTextContent('Actualizando');
  });
});

describe('AgentUpdatesPopover', () => {
  beforeEach(() => {
    resetAppLocaleForTests('es');
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });
  const mockSummary: AgentUpdatesSummary = {
    totalSupported: 3,
    installedCount: 2,
    outdatedCount: 1,
    advisories: {
      antigravity: {
        engine: 'antigravity',
        displayName: 'Antigravity',
        state: 'outdated',
        currentVersion: '1.4.5',
        latestVersion: '1.4.12',
        updateCommand: 'agy update',
        checkedAtUnixMs: Date.now(),
      },
    },
    lastCheckedUnixMs: Date.now(),
  };

  it('renders outdated agent row and triggers update on click', async () => {
    const onClose = vi.fn();
    const onRefresh = vi.fn();
    render(
      <AgentUpdatesPopover
        summary={mockSummary}
        activeJobs={{}}
        isChecking={false}
        onRefresh={onRefresh}
        onClose={onClose}
      />
    );

    expect(screen.getByText('Antigravity')).toBeInTheDocument();
    expect(screen.getByText(/v1.4.5/)).toBeInTheDocument();
    expect(screen.getByText(/v1.4.12/)).toBeInTheDocument();

    const updateBtn = screen.getByRole('button', { name: /actualizar/i });
    fireEvent.click(updateBtn);
    expect(screen.getByText(/actualizando/i)).toBeInTheDocument();
    await act(async () => {
      await Promise.resolve();
    });
  });

  it('renders native SVG iconography without emojis in empty and outdated states', () => {
    const emptySummary: AgentUpdatesSummary = {
      totalSupported: 3,
      installedCount: 2,
      outdatedCount: 0,
      advisories: {},
      lastCheckedUnixMs: Date.now(),
    };

    const { rerender } = render(
      <AgentUpdatesPopover
        summary={emptySummary}
        activeJobs={{}}
        isChecking={false}
        onRefresh={vi.fn()}
        onClose={vi.fn()}
      />
    );

    const dialog = screen.getByRole('dialog', { name: /actualizaciones de agentes/i });
    expect(dialog.textContent).not.toMatch(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u);
    expect(dialog.querySelectorAll('svg').length).toBeGreaterThanOrEqual(4);

    rerender(
      <AgentUpdatesPopover
        summary={mockSummary}
        activeJobs={{}}
        isChecking={false}
        onRefresh={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(dialog.textContent).not.toMatch(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u);
  });

  it('clears loading state and displays error with Retry when update job fails after clicking Actualizar', async () => {
    const { rerender } = render(
      <AgentUpdatesPopover
        summary={mockSummary}
        activeJobs={{}}
        isChecking={false}
        onRefresh={vi.fn()}
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /actualizar/i }));
    await act(async () => {
      await Promise.resolve();
    });

    rerender(
      <AgentUpdatesPopover
        summary={mockSummary}
        activeJobs={{
          antigravity: {
            jobId: 'mock-1',
            engine: 'antigravity',
            action: 'update',
            status: 'failed',
            error: '"agy" no se reconoce como un comando interno o externo',
            startedAtUnixMs: Date.now(),
            finishedAtUnixMs: Date.now(),
          },
        }}
        isChecking={false}
        onRefresh={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(screen.queryByText(/actualizando\.\.\./i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /reintentar/i })).toBeInTheDocument();
    expect(
      screen.getByText(/"agy" no se reconoce como un comando interno o externo/i)
    ).toBeInTheDocument();
  });

  it('prefers new startError over stale failed job error on retry and falls back when error is empty', async () => {
    const mod = await import('../../lib/agentUpdates');
    const spy = vi.spyOn(mod, 'triggerAgentToolJob').mockRejectedValueOnce(new Error('IPC timeout'));

    render(
      <AgentUpdatesPopover
        summary={mockSummary}
        activeJobs={{
          antigravity: {
            jobId: 'old-job',
            engine: 'antigravity',
            action: 'update',
            status: 'failed',
            error: '',
            startedAtUnixMs: Date.now() - 1000,
            finishedAtUnixMs: Date.now() - 500,
          },
        }}
        isChecking={false}
        onRefresh={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText(/no se pudo completar la actualización/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /reintentar/i }));
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByText(/ipc timeout/i)).toBeInTheDocument();
    spy.mockRestore();
  });

  it('switches AgentUpdatesPopover live between English and Spanish', () => {
    resetAppLocaleForTests('en');
    render(
      <AgentUpdatesPopover
        summary={mockSummary}
        activeJobs={{}}
        isChecking={false}
        onRefresh={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByRole('dialog', { name: /agent updates/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Update$/i })).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });
    expect(screen.getByRole('dialog', { name: /actualizaciones de agentes/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Actualizar$/i })).toBeInTheDocument();
  });

  it('renders @canto-ui/icons and canto-kite-scope inside portaled popover', () => {
    render(
      <AgentUpdatesPopover
        summary={mockSummary}
        activeJobs={{}}
        isChecking={false}
        onRefresh={vi.fn()}
        onClose={vi.fn()}
      />
    );

    const dialog = screen.getByRole('dialog', { name: /actualizaciones de agentes/i });
    expect(dialog).toHaveClass('canto-kite-scope');
    expect(dialog).toHaveAttribute('data-runtime', 'desktop');
    expect(dialog.querySelector('svg[data-canto-icon="arrow-up-right"]')).toHaveAttribute('data-icon-pack', 'solid');
    expect(dialog.querySelector('svg.lucide-refresh-cw')).toBeInTheDocument();
    expect(dialog.querySelector('svg.lucide-x')).toBeInTheDocument();
    expect(dialog.querySelector('svg[data-canto-icon="arrow-right"]')).toHaveAttribute('data-icon-pack', 'solid');
    expect(dialog.querySelector('svg[data-canto-icon="download"]')).toHaveAttribute('data-icon-pack', 'solid');
    expect(dialog.querySelector('svg.lucide-chevron-right')).toBeInTheDocument();
  });

  it('renders the Auto-update switch in the popover and toggles it cleanly in EN and ES', () => {
    resetAppLocaleForTests('en');
    const onToggleAutoUpdate = vi.fn();
    const { rerender } = render(
      <AgentUpdatesPopover
        summary={mockSummary}
        activeJobs={{}}
        isChecking={false}
        autoUpdate={false}
        onToggleAutoUpdate={onToggleAutoUpdate}
        onRefresh={vi.fn()}
        onClose={vi.fn()}
      />
    );

    const toggle = screen.getByTestId('agent-updates-auto-switch');
    expect(toggle).toHaveAttribute('role', 'switch');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByText('Auto-update')).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(onToggleAutoUpdate).toHaveBeenCalledWith(true);

    rerender(
      <AgentUpdatesPopover
        summary={mockSummary}
        activeJobs={{}}
        isChecking={false}
        autoUpdate={true}
        onToggleAutoUpdate={onToggleAutoUpdate}
        onRefresh={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(screen.getByTestId('agent-updates-auto-switch')).toHaveAttribute('aria-checked', 'true');

    act(() => {
      setAppLocale('es');
    });
    expect(screen.getByText('Auto-actualizar')).toBeInTheDocument();
  });
});
