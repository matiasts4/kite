import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAppLocaleForTests, setAppLocale } from '../../lib/i18n';
import { SidebarFooter } from './SidebarFooter';

const mockUseRemoteNodes = vi.fn();

vi.mock('../../hooks/useAppUpdater', () => ({
  useAppUpdater: () => ({
    state: { status: 'idle' },
    check: vi.fn(),
    install: vi.fn(),
    restart: vi.fn(),
    updateAndRestart: vi.fn(),
    clearError: vi.fn(),
  }),
}));

vi.mock('../../hooks/useRemoteNodes', () => ({
  useRemoteNodes: () => mockUseRemoteNodes(),
}));

function makeEmptyRemoteNodesState() {
  return {
    nodes: [],
    loading: false,
    error: null,
    busyNodeId: null,
    busyAction: null,
    lastSyncByNodeId: {},
    refresh: vi.fn().mockResolvedValue(undefined),
    connect: vi.fn().mockResolvedValue(null),
    disconnect: vi.fn().mockResolvedValue(null),
    remove: vi.fn().mockResolvedValue(undefined),
    setAutoConnect: vi.fn().mockResolvedValue(null),
    syncConfig: vi.fn().mockResolvedValue(null),
  };
}

describe('SidebarFooter Component', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
    mockUseRemoteNodes.mockReturnValue(makeEmptyRemoteNodesState());
  });

  afterEach(() => {
    cleanup();
    resetAppLocaleForTests();
  });
  it('renders account name without plan tier or credits', () => {
    const onOpenSettings = vi.fn();
    const onToggleAppearance = vi.fn();

    render(
      <SidebarFooter
        accountName="Kite Developer"
        accountTier="PRO"
        accountTierPaid={true}
        creditsLabel="10,000"
        appearance="dark"
        onOpenSettings={onOpenSettings}
        onToggleAppearance={onToggleAppearance}
      />
    );

    // Verifies account name is rendered
    expect(screen.getByText('Kite Developer')).toBeInTheDocument();
    expect(screen.getByText('K')).toBeInTheDocument();

    // Verifies credits and subscription plan are NOT displayed in the sidebar
    expect(screen.queryByText('PRO')).not.toBeInTheDocument();
    expect(screen.queryByText('10,000')).not.toBeInTheDocument();
  });

  it('falls back to Kite and K avatar when account name is not provided', () => {
    render(
      <SidebarFooter
        appearance="dark"
        onOpenSettings={vi.fn()}
        onToggleAppearance={vi.fn()}
      />
    );

    expect(screen.getByText('Kite')).toBeInTheDocument();
    expect(screen.getByText('K')).toBeInTheDocument();
  });

  it('triggers onOpenSettings when clicking the account row', async () => {
    const user = userEvent.setup();
    const onOpenSettings = vi.fn();

    render(
      <SidebarFooter
        accountName="Alex"
        appearance="light"
        onOpenSettings={onOpenSettings}
        onToggleAppearance={vi.fn()}
      />
    );

    await user.click(screen.getByRole('button', { name: /Account/i }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('renders command palette button and running indicator pill when provided', async () => {
    const user = userEvent.setup();
    const onOpenCommandPalette = vi.fn();

    render(
      <SidebarFooter
        accountName="Alex"
        appearance="dark"
        onOpenSettings={vi.fn()}
        onToggleAppearance={vi.fn()}
        onOpenCommandPalette={onOpenCommandPalette}
        runningAgentsCount={3}
      />
    );

    expect(screen.getByTestId('sidebar-footer-running')).toHaveTextContent('3');
    await user.click(screen.getByRole('button', { name: 'Command palette' }));
    expect(onOpenCommandPalette).toHaveBeenCalledTimes(1);
  });

  it('renders Stage Home return pill when active layout uses a custom stagePreset and user is away from it', async () => {
    const user = userEvent.setup();
    const {
      TEMPLATE_CHANGED_EVENT,
      applyTemplateToDocument,
      resetTemplateRuntimeForTests,
    } = await import('../../lib/templates/templateRuntime');
    const { act } = await import('@testing-library/react');
    const { DEFAULT_KITE_TEMPLATE } = await import('../../lib/templates/templateSchema');
    const { OPEN_WORKSPACE_STAGE_EVENT } = await import('../../lib/stages/stageRegistry');

    const stageEvents: CustomEvent[] = [];
    const onStageEvent = (ev: Event) => stageEvents.push(ev as CustomEvent);
    window.addEventListener(OPEN_WORKSPACE_STAGE_EVENT, onStageEvent);

    try {
      applyTemplateToDocument({
        ...DEFAULT_KITE_TEMPLATE,
        schemaVersion: 2,
        id: 'mission-control',
        name: 'Mission Control',
        layout: {
          ...DEFAULT_KITE_TEMPLATE.layout,
          stagePreset: 'command-center',
        },
      });

      const { rerender } = render(
        <SidebarFooter
          accountName="Alex"
          appearance="dark"
          onOpenSettings={vi.fn()}
          onToggleAppearance={vi.fn()}
          activeWorkspaceStage="default"
        />
      );

      const pill = screen.getByTestId('sidebar-stage-home-pill');
      expect(pill).toHaveTextContent(/Command Center/i);
      await user.click(pill);
      expect(stageEvents).toHaveLength(1);
      expect(stageEvents[0].detail).toEqual({ stageId: 'command-center' });

      // Hidden when already on the custom stage
      rerender(
        <SidebarFooter
          accountName="Alex"
          appearance="dark"
          onOpenSettings={vi.fn()}
          onToggleAppearance={vi.fn()}
          activeWorkspaceStage="command-center"
        />
      );
      expect(screen.queryByTestId('sidebar-stage-home-pill')).not.toBeInTheDocument();

      // Hidden on default layout
      act(() => {
        resetTemplateRuntimeForTests();
        window.dispatchEvent(new CustomEvent(TEMPLATE_CHANGED_EVENT));
      });
      rerender(
        <SidebarFooter
          accountName="Alex"
          appearance="dark"
          onOpenSettings={vi.fn()}
          onToggleAppearance={vi.fn()}
          activeWorkspaceStage="default"
        />
      );
      expect(screen.queryByTestId('sidebar-stage-home-pill')).not.toBeInTheDocument();

      // Agent Board & Review Studio custom stages also render Stage Home pill
      act(() => {
        applyTemplateToDocument({
          ...DEFAULT_KITE_TEMPLATE,
          schemaVersion: 2,
          id: 'agent-kanban',
          name: 'Agent Board',
          layout: {
            ...DEFAULT_KITE_TEMPLATE.layout,
            stagePreset: 'agent-board',
          },
        });
        window.dispatchEvent(new CustomEvent(TEMPLATE_CHANGED_EVENT));
      });
      rerender(
        <SidebarFooter
          accountName="Alex"
          appearance="dark"
          onOpenSettings={vi.fn()}
          onToggleAppearance={vi.fn()}
          activeWorkspaceStage="default"
        />
      );
      expect(screen.getByTestId('sidebar-stage-home-pill')).toHaveTextContent(/Agent Board/i);

      act(() => {
        applyTemplateToDocument({
          ...DEFAULT_KITE_TEMPLATE,
          schemaVersion: 2,
          id: 'review-studio',
          name: 'Review Studio',
          layout: {
            ...DEFAULT_KITE_TEMPLATE.layout,
            stagePreset: 'review-studio',
          },
        });
        window.dispatchEvent(new CustomEvent(TEMPLATE_CHANGED_EVENT));
      });
      rerender(
        <SidebarFooter
          accountName="Alex"
          appearance="dark"
          onOpenSettings={vi.fn()}
          onToggleAppearance={vi.fn()}
          activeWorkspaceStage="default"
        />
      );
      expect(screen.getByTestId('sidebar-stage-home-pill')).toHaveTextContent(/Review Studio/i);
    } finally {
      window.removeEventListener(OPEN_WORKSPACE_STAGE_EVENT, onStageEvent);
      resetTemplateRuntimeForTests();
    }
  });

  it('mounts inline SidebarFooterSlot micro-chips inside account-row when enabled and renders nothing on default', async () => {
    const { act } = await import('@testing-library/react');
    const { registerInstalledMod, resetModRegistryForTests } = await import('../../lib/mods/modRegistry');
    const { enableMod, resetRegionModsState } = await import('../../lib/mods/modRuntime');
    const { batchPublishModHostSlices, resetModHostStoreForTests } = await import('../../lib/mods/modHostContext');
    resetModRegistryForTests();
    resetRegionModsState();
    resetModHostStoreForTests();

    try {
      const { unmount } = render(
        <SidebarFooter
          accountName="Alex"
          appearance="dark"
          onOpenSettings={vi.fn()}
          onToggleAppearance={vi.fn()}
          workspaceId="ws-1"
          effectiveMode="chat"
        />
      );
      expect(screen.queryByTestId('sidebar-footer-slot')).toBeNull();

      act(() => {
        batchPublishModHostSlices({
          quotas: { lowestRemainingPct: 55, summaryPct: 55, statusTone: 'warn', activeLabel: '55%', providers: [], updatedAtMs: 1 },
        });
        registerInstalledMod({
          schemaVersion: 2,
          id: 'footer-quota-chip',
          name: 'Quota Chip',
          version: '1.0.0',
          description: 'Compact footer quota chip',
          author: 'Kite Code',
          minKiteVersion: '0.1.0',
          category: 'telemetry',
          runtimeKind: 'declarative',
          tags: ['quotas'],
          iconName: 'gauge',
          allowedRegions: ['sidebar.footer-slot'],
          defaultRegion: 'sidebar.footer-slot',
          dataSources: ['quotas'],
          widgets: [{ id: 'q', kind: 'status-pill', label: 'Quota', dataKey: 'quotas.summaryPct', slots: ['sidebar.footer-slot'] }],
        });
        enableMod('footer-quota-chip', 'sidebar.footer-slot');
      });

      const slot = screen.getByTestId('sidebar-footer-slot');
      expect(slot.closest('.account-row')).not.toBeNull();
      expect(screen.getByTestId('sidebar-footer-chip-footer-quota-chip')).toHaveTextContent('55%');
      unmount();
    } finally {
      resetModRegistryForTests();
      resetRegionModsState();
      resetModHostStoreForTests();
    }
  });

  it('switches footer tooltips and aria-labels live between en and es', () => {
    render(
      <SidebarFooter
        accountName="Alex"
        appearance="dark"
        onOpenSettings={vi.fn()}
        onToggleAppearance={vi.fn()}
        onOpenCommandPalette={vi.fn()}
        runningAgentsCount={2}
      />
    );

    expect(screen.getByRole('button', { name: 'Account' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Command palette' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Use light theme' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByTestId('sidebar-footer-running')).toHaveAttribute('title', '2 running');

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('button', { name: 'Cuenta' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Paleta de comandos' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Usar tema claro' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Configuración' })).toBeInTheDocument();
    expect(screen.getByTestId('sidebar-footer-running')).toHaveAttribute('title', '2 en ejecución');

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument();
  });

  it('hides sidebar account footer while StatusBar is visible and restores it when StatusBar hides', async () => {
    document.documentElement.dataset.statusbarVisible = 'true';
    try {
      const { container } = render(
        <SidebarFooter
          accountName="Matias"
          appearance="dark"
          onOpenSettings={vi.fn()}
          onToggleAppearance={vi.fn()}
          onOpenCommandPalette={vi.fn()}
        />
      );
      expect(container.querySelector('.account-row')).toBeNull();

      await act(async () => {
        document.documentElement.dataset.statusbarVisible = 'false';
      });
      expect(container.querySelector('.account-row')).not.toBeNull();
    } finally {
      delete document.documentElement.dataset.statusbarVisible;
    }
  });

  it('does not render RemoteNodePill in sidebar footer even when remote nodes exist', () => {
    mockUseRemoteNodes.mockReturnValue({
      ...makeEmptyRemoteNodesState(),
      nodes: [
        {
          id: 'node-vps',
          name: 'Remote VPS',
          baseUrl: 'https://vps.tailnet.ts.net',
          deviceId: 'dev-1',
          hostName: 'vps',
          protocol: 'kite-remote/v1',
          appVersion: '0.1.123',
          status: 'connected',
          latencyMs: 22,
          lastConnectedAtUnixMs: 1730000000000,
          lastError: null,
          hasToken: true,
        },
      ],
    });

    render(
      <SidebarFooter
        accountName="Alex"
        appearance="dark"
        onOpenSettings={vi.fn()}
        onOpenRemoteSettings={vi.fn()}
        onToggleAppearance={vi.fn()}
      />
    );

    expect(screen.queryByTestId('remote-node-pill')).not.toBeInTheDocument();
  });
});
