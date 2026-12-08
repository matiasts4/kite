import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { act, cleanup, render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAppLocaleForTests, setAppLocale } from '../../lib/i18n';
import { WorkspaceRoster } from './WorkspaceRoster';
import type { Workspace } from '../../types';
import type { WorkspaceSessionTab } from './types';

describe('WorkspaceRoster - Behavioral Tests', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
  });

  afterEach(() => {
    cleanup();
    resetAppLocaleForTests();
  });
  const sampleWorkspaces: Workspace[] = [
    {
      id: 'ws-pinned',
      displayName: 'Main App',
      createdAtUnixMs: Date.now() - 100000,
      lastOpenedAtUnixMs: Date.now() - 1000,
      pinned: true,
      available: true,
    },
    {
      id: 'ws-unpinned',
      displayName: 'Docs Project',
      createdAtUnixMs: Date.now() - 200000,
      lastOpenedAtUnixMs: Date.now() - 50000,
      pinned: false,
      available: true,
    },
  ];

  const sampleSessions: Record<string, WorkspaceSessionTab[]> = {
    'ws-pinned': [
      { id: 'tab-1', title: 'Frontend Shell', isActive: true, paneCount: 2 },
      { id: 'tab-2', title: 'API Gateway', isActive: false, paneCount: 1 },
    ],
  };

  it('renders pinned and unpinned workspaces and session badges', () => {
    render(
      <WorkspaceRoster
        workspaces={sampleWorkspaces}
        selectedWorkspaceId="ws-pinned"
        onSelectWorkspace={vi.fn()}
        workspaceSessions={sampleSessions}
      />
    );

    expect(screen.getByText('Main App')).toBeInTheDocument();
    expect(screen.getByText('Docs Project')).toBeInTheDocument();

    // Auto-expanded session tabs for selected workspace
    expect(screen.getByText('Frontend Shell')).toBeInTheDocument();
    expect(screen.getByText('API Gateway')).toBeInTheDocument();
  });

  it('calls onSelectWorkspace when workspace row is clicked', async () => {
    const user = userEvent.setup();
    const onSelectWorkspace = vi.fn();

    render(
      <WorkspaceRoster
        workspaces={sampleWorkspaces}
        selectedWorkspaceId="ws-pinned"
        onSelectWorkspace={onSelectWorkspace}
      />
    );

    const docsRow = screen.getByText('Docs Project');
    await user.click(docsRow);

    expect(onSelectWorkspace).toHaveBeenCalledWith('ws-unpinned');
  });

  it('calls onSelectWorkspaceTab when a session tab is clicked', async () => {
    const user = userEvent.setup();
    const onSelectWorkspaceTab = vi.fn();

    render(
      <WorkspaceRoster
        workspaces={sampleWorkspaces}
        selectedWorkspaceId="ws-pinned"
        onSelectWorkspace={vi.fn()}
        onSelectWorkspaceTab={onSelectWorkspaceTab}
        workspaceSessions={sampleSessions}
      />
    );

    const apiTab = screen.getByText('API Gateway');
    await user.click(apiTab);

    expect(onSelectWorkspaceTab).toHaveBeenCalledWith('ws-pinned', 'tab-2');
  });

  it('renders empty state when workspaces list is empty', () => {
    render(
      <WorkspaceRoster
        workspaces={[]}
        selectedWorkspaceId={null}
        onSelectWorkspace={vi.fn()}
      />
    );

    expect(screen.getByText(/Add a folder or drop one here/i)).toBeInTheDocument();
  });

  it('only marks the active tab in the currently selected workspace, never in inactive workspaces', () => {
    const multiSessions: Record<string, WorkspaceSessionTab[]> = {
      'ws-pinned': [
        { id: 'tab-1', title: 'Window 4 Terminals', isActive: true, paneCount: 4 },
      ],
      'ws-unpinned': [
        { id: 'tab-2', title: 'Window 2 Terminals', isActive: true, paneCount: 2 },
      ],
    };

    const { rerender } = render(
      <WorkspaceRoster
        workspaces={sampleWorkspaces}
        selectedWorkspaceId="ws-pinned"
        onSelectWorkspace={vi.fn()}
        workspaceSessions={multiSessions}
      />
    );

    // When ws-pinned is selected, tab-1 is active; tab-2 in ws-unpinned must not be active
    const tab1Btn = screen.getByText('Window 4 Terminals').closest('button');
    expect(tab1Btn).toHaveAttribute('aria-current', 'page');
    expect(tab1Btn?.closest('.workspace-tab-row')).toHaveClass('workspace-tab-row--selected');

    // Switch selection to ws-unpinned
    rerender(
      <WorkspaceRoster
        workspaces={sampleWorkspaces}
        selectedWorkspaceId="ws-unpinned"
        onSelectWorkspace={vi.fn()}
        workspaceSessions={multiSessions}
      />
    );

    // Now tab-2 should be active, and tab-1 must NOT be active
    const tab2Btn = screen.getByText('Window 2 Terminals').closest('button');
    expect(tab2Btn).toHaveAttribute('aria-current', 'page');
    expect(tab2Btn?.closest('.workspace-tab-row')).toHaveClass('workspace-tab-row--selected');

    expect(tab1Btn).not.toHaveAttribute('aria-current', 'page');
    expect(tab1Btn?.closest('.workspace-tab-row')).not.toHaveClass('workspace-tab-row--selected');
  });

  it('marks only the first tab active as fallback when multiple tabs exist without explicit isActive, never all of them', () => {
    const fallbackSessions: Record<string, WorkspaceSessionTab[]> = {
      'ws-pinned': [
        { id: 'tab-1', title: 'Window 4 Terminals', paneCount: 4 },
        { id: 'tab-2', title: 'Window 2 Terminals', paneCount: 2 },
      ],
    };

    render(
      <WorkspaceRoster
        workspaces={sampleWorkspaces}
        selectedWorkspaceId="ws-pinned"
        onSelectWorkspace={vi.fn()}
        workspaceSessions={fallbackSessions}
      />
    );

    const tab1Btn = screen.getByText('Window 4 Terminals').closest('button');
    const tab2Btn = screen.getByText('Window 2 Terminals').closest('button');

    // Exactly one tab is active — tab 1 as fallback, tab 2 is NOT active
    expect(tab1Btn).toHaveAttribute('aria-current', 'page');
    expect(tab1Btn?.closest('.workspace-tab-row')).toHaveClass('workspace-tab-row--selected');

    expect(tab2Btn).not.toHaveAttribute('aria-current', 'page');
    expect(tab2Btn?.closest('.workspace-tab-row')).not.toHaveClass('workspace-tab-row--selected');
  });
  it('renders multi-pane session with disclosure chevron, brand logos, and individual pane sub-tree', async () => {
    const user = userEvent.setup();
    const onSelectWorkspaceTab = vi.fn();
    const dispatchSpy = vi.spyOn(window, 'dispatchEvent');

    const multiPaneSessions: Record<string, WorkspaceSessionTab[]> = {
      'ws-pinned': [
        {
          id: 'tab-multi',
          title: 'Orion (+2)',
          paneCount: 3,
          isActive: true,
          panes: [
            { id: 'pane-1', kind: 'terminal', label: 'Orion', engine: 'claude', isFocused: true },
            { id: 'pane-2', kind: 'terminal', label: 'Vega', engine: 'codex', isFocused: false },
            { id: 'pane-3', kind: 'terminal', label: 'Terminal 1', engine: 'powershell', isFocused: false },
          ],
        },
      ],
    };

    render(
      <WorkspaceRoster
        workspaces={sampleWorkspaces}
        selectedWorkspaceId="ws-pinned"
        onSelectWorkspace={vi.fn()}
        onSelectWorkspaceTab={onSelectWorkspaceTab}
        workspaceSessions={multiPaneSessions}
      />
    );

    // Main session row is rendered
    expect(screen.getByText('Window 1')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();

    // Auto-expanded sub-tree shows each individual terminal pane
    expect(screen.getByText('Orion')).toBeInTheDocument();
    expect(screen.getByText('Vega')).toBeInTheDocument();
    expect(screen.getByText('Terminal 1')).toBeInTheDocument();
    // Engine chips removed in favor of brand logos
    expect(screen.queryByText('claude')).not.toBeInTheDocument();
    expect(screen.queryByText('codex')).not.toBeInTheDocument();
    expect(screen.queryByText('shell')).not.toBeInTheDocument();

    // Clicking an individual pane focuses it via window event
    const vegaBtn = screen.getByText('Vega').closest('button');
    expect(vegaBtn).toBeTruthy();
    await user.click(vegaBtn!);

    expect(onSelectWorkspaceTab).toHaveBeenCalledWith('ws-pinned', 'tab-multi');
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'kite:operator-pane-layout',
        detail: {
          operation: 'focus',
          target: 'pane-2',
          workspaceId: 'ws-pinned',
        },
      })
    );

    // Toggle collapse/expand button
    const disclosureBtn = screen.getByLabelText(/Collapse.*terminals/i);
    await user.click(disclosureBtn);

    // Panes are collapsed
    expect(screen.queryByText('Vega')).not.toBeInTheDocument();

    dispatchSpy.mockRestore();
  });

  it('renders structured empty onboarding card with Add Local Folder and Connect SSH actions', async () => {
    const user = userEvent.setup();
    const onAddWorkspace = vi.fn();
    const onConnectSsh = vi.fn();

    render(
      <WorkspaceRoster
        workspaces={[]}
        selectedWorkspaceId={null}
        onSelectWorkspace={vi.fn()}
        onAddWorkspace={onAddWorkspace}
        onConnectSsh={onConnectSsh}
      />
    );

    expect(screen.getByText('No folders added')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Add Local Folder/i }));
    expect(onAddWorkspace).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: /Connect SSH/i }));
    expect(onConnectSsh).toHaveBeenCalledTimes(1);
  });

  it('renders compact git branch and dirty count pills when gitSummaries are provided', () => {
    render(
      <WorkspaceRoster
        workspaces={sampleWorkspaces}
        selectedWorkspaceId="ws-pinned"
        onSelectWorkspace={vi.fn()}
        gitSummaries={{
          'ws-pinned': { branch: 'feat/pro-nav', changedCount: 4 },
          'ws-unpinned': { branch: 'main', changedCount: 0 },
        }}
      />
    );

    expect(screen.getByText('feat/pro-nav')).toBeInTheDocument();
    expect(screen.getByText('+4')).toBeInTheDocument();
    expect(screen.getByText('main')).toBeInTheDocument();
    expect(screen.queryByText('+0')).not.toBeInTheDocument();
  });

  it('shows inline workspace filter when 4 or more workspaces exist and filters by name', async () => {
    const user = userEvent.setup();
    const fourWorkspaces: Workspace[] = [
      ...sampleWorkspaces,
      {
        id: 'ws-api',
        displayName: 'API Service',
        createdAtUnixMs: Date.now() - 300000,
        lastOpenedAtUnixMs: Date.now() - 10000,
        pinned: false,
        available: true,
      },
      {
        id: 'ws-web',
        displayName: 'Web Portal',
        createdAtUnixMs: Date.now() - 400000,
        lastOpenedAtUnixMs: Date.now() - 20000,
        pinned: false,
        available: true,
      },
    ];

    render(
      <WorkspaceRoster
        workspaces={fourWorkspaces}
        selectedWorkspaceId="ws-pinned"
        onSelectWorkspace={vi.fn()}
      />
    );

    const filterInput = screen.getByLabelText('Filter workspaces');
    await user.type(filterInput, 'Portal');

    expect(screen.getByText('Web Portal')).toBeInTheDocument();
    expect(screen.queryByText('Main App')).not.toBeInTheDocument();
    expect(screen.queryByText('API Service')).not.toBeInTheDocument();

    await user.click(screen.getByLabelText('Clear workspace filter'));
    expect(screen.getByText('Main App')).toBeInTheDocument();
    expect(screen.getByText('API Service')).toBeInTheDocument();
  });

  it('aligns folder icon inside workspace-row__headline above git branch and renders bottom dock actions', async () => {
    const user = userEvent.setup();
    const onAddWorkspace = vi.fn();
    const onConnectSsh = vi.fn();

    render(
      <WorkspaceRoster
        workspaces={sampleWorkspaces}
        selectedWorkspaceId="ws-pinned"
        onSelectWorkspace={vi.fn()}
        gitSummaries={{
          'ws-pinned': { branch: 'feat/geist-ui', changedCount: 2 },
        }}
        onAddWorkspace={onAddWorkspace}
        onConnectSsh={onConnectSsh}
      />
    );

    const pinnedBtn = screen.getByRole('button', { name: 'Main App' });
    const headline = pinnedBtn.querySelector('.workspace-row__headline');
    expect(headline).not.toBeNull();
    expect(headline?.querySelector('.workspace-row__icon')).not.toBeNull();
    expect(headline?.textContent).toContain('Main App');
    expect(pinnedBtn.querySelector('.workspace-row__git')?.parentElement).toBe(
      pinnedBtn.querySelector('.workspace-row__copy')
    );

    await user.click(screen.getByRole('button', { name: 'Add folder' }));
    expect(onAddWorkspace).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Connect SSH' }));
    expect(onConnectSsh).toHaveBeenCalledTimes(1);
  });

  it('opens workspace context menu in Code mode and supports rename and remove from list', async () => {
    const user = userEvent.setup();
    const onRenameWorkspace = vi.fn();
    const onRemoveWorkspaceFromList = vi.fn();

    render(
      <WorkspaceRoster
        workspaces={sampleWorkspaces}
        selectedWorkspaceId="ws-pinned"
        onSelectWorkspace={vi.fn()}
        onRenameWorkspace={onRenameWorkspace}
        onRemoveWorkspaceFromList={onRemoveWorkspaceFromList}
      />
    );

    const mainBtn = screen.getByRole('button', { name: 'Main App' });
    await user.pointer({ keys: '[MouseRight]', target: mainBtn });

    expect(screen.getByRole('menuitem', { name: 'New Session…' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Unpin Workspace' })).toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: 'Rename…' }));

    const input = screen.getByLabelText('Workspace name') as HTMLInputElement;
    await user.clear(input);
    await user.type(input, 'Updated Main{Enter}');
    expect(onRenameWorkspace).toHaveBeenCalledWith('ws-pinned', 'Updated Main');

    await user.pointer({ keys: '[MouseRight]', target: screen.getByRole('button', { name: 'Main App' }) });
    await user.click(screen.getByRole('menuitem', { name: /Remove from List/i }));
    expect(onRemoveWorkspaceFromList).toHaveBeenCalledWith('ws-pinned');
  });

  it('reorders folders via pointer drag-and-drop within the same group and suppresses trailing click', () => {
    const onMoveWorkspace = vi.fn();
    const onSelectWorkspace = vi.fn();
    const workspaces: Workspace[] = [
      { id: 'ws-p1', displayName: 'Pinned One', createdAtUnixMs: 1, lastOpenedAtUnixMs: 1, pinned: true, available: true },
      { id: 'ws-u1', displayName: 'Alpha', createdAtUnixMs: 2, lastOpenedAtUnixMs: 2, pinned: false, available: true },
      { id: 'ws-u2', displayName: 'Beta', createdAtUnixMs: 3, lastOpenedAtUnixMs: 3, pinned: false, available: true },
      { id: 'ws-u3', displayName: 'Gamma', createdAtUnixMs: 4, lastOpenedAtUnixMs: 4, pinned: false, available: true },
    ];

    const { container } = render(
      <WorkspaceRoster
        workspaces={workspaces}
        selectedWorkspaceId="ws-u1"
        onSelectWorkspace={onSelectWorkspace}
        onMoveWorkspace={onMoveWorkspace}
      />
    );

    const rowMap = new Map<string, HTMLElement>();
    container.querySelectorAll<HTMLElement>('.workspace-branch').forEach((branch) => {
      const id = branch.dataset.workspaceId;
      const row = branch.querySelector<HTMLElement>('.workspace-row');
      if (id && row) rowMap.set(id, row);
    });

    const tops: Record<string, number> = {
      'ws-p1': 0,
      'ws-u1': 60,
      'ws-u2': 100,
      'ws-u3': 140,
    };
    rowMap.forEach((row, id) => {
      vi.spyOn(row, 'getBoundingClientRect').mockReturnValue({
        top: tops[id],
        bottom: tops[id] + 32,
        left: 0,
        right: 220,
        width: 220,
        height: 32,
        x: 0,
        y: tops[id],
        toJSON: () => ({}),
      } as DOMRect);
    });

    const gammaRow = rowMap.get('ws-u3')!;
    // Drag Gamma above Alpha (y=64 < Alpha mid 76), even above Pinned One (y=10) -> clamps to top of unpinned (index 1 in raw workspaces)
    fireEvent.pointerDown(gammaRow, { button: 0, isPrimary: true, pointerId: 1, clientX: 80, clientY: 156 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 80, clientY: 10 });
    expect(screen.getByTestId('workspace-drag-ghost')).toHaveTextContent('Gamma');
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 80, clientY: 10 });

    expect(onMoveWorkspace).toHaveBeenCalledTimes(1);
    expect(onMoveWorkspace).toHaveBeenCalledWith('ws-u3', 1);

    // Trailing click fired immediately after drag release must not trigger selection
    fireEvent.click(screen.getByRole('button', { name: 'Gamma' }));
    expect(onSelectWorkspace).not.toHaveBeenCalled();

    // Optimistic order updates immediately in the DOM
    const unpinnedNames = Array.from(
      container.querySelectorAll('fieldset[aria-label="Folders"] .workspace-row__name')
    ).map((el) => el.textContent);
    expect(unpinnedNames).toEqual(['Gamma', 'Alpha', 'Beta']);
  });

  it('cancels folder pointer drag on Escape without calling onMoveWorkspace', () => {
    const onMoveWorkspace = vi.fn();
    const workspaces: Workspace[] = [
      { id: 'ws-u1', displayName: 'Alpha', createdAtUnixMs: 1, lastOpenedAtUnixMs: 1, pinned: false, available: true },
      { id: 'ws-u2', displayName: 'Beta', createdAtUnixMs: 2, lastOpenedAtUnixMs: 2, pinned: false, available: true },
    ];

    const { container } = render(
      <WorkspaceRoster
        workspaces={workspaces}
        selectedWorkspaceId="ws-u1"
        onSelectWorkspace={vi.fn()}
        onMoveWorkspace={onMoveWorkspace}
      />
    );

    const rows = Array.from(container.querySelectorAll<HTMLElement>('.workspace-row'));
    rows.forEach((row, index) => {
      const top = index * 40;
      vi.spyOn(row, 'getBoundingClientRect').mockReturnValue({
        top,
        bottom: top + 32,
        left: 0,
        right: 220,
        width: 220,
        height: 32,
        x: 0,
        y: top,
        toJSON: () => ({}),
      } as DOMRect);
    });

    fireEvent.pointerDown(rows[1], { button: 0, isPrimary: true, pointerId: 2, clientX: 60, clientY: 56 });
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 60, clientY: 8 });
    expect(screen.getByTestId('workspace-drag-ghost')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.pointerUp(window, { pointerId: 2, clientX: 60, clientY: 8 });

    expect(screen.queryByTestId('workspace-drag-ghost')).not.toBeInTheDocument();
    expect(onMoveWorkspace).not.toHaveBeenCalled();
  });

  it('keeps small pointer jitter under threshold as a normal click without dragging', () => {
    const onMoveWorkspace = vi.fn();
    const onSelectWorkspace = vi.fn();
    const workspaces: Workspace[] = [
      { id: 'ws-u1', displayName: 'Alpha', createdAtUnixMs: 1, lastOpenedAtUnixMs: 1, pinned: false, available: true },
      { id: 'ws-u2', displayName: 'Beta', createdAtUnixMs: 2, lastOpenedAtUnixMs: 2, pinned: false, available: true },
    ];

    render(
      <WorkspaceRoster
        workspaces={workspaces}
        selectedWorkspaceId="ws-u1"
        onSelectWorkspace={onSelectWorkspace}
        onMoveWorkspace={onMoveWorkspace}
      />
    );

    const betaBtn = screen.getByRole('button', { name: 'Beta' });
    fireEvent.pointerDown(betaBtn, { button: 0, isPrimary: true, pointerId: 5, clientX: 60, clientY: 50 });
    fireEvent.pointerMove(window, { pointerId: 5, clientX: 62, clientY: 53 });
    fireEvent.pointerUp(window, { pointerId: 5, clientX: 62, clientY: 53 });
    fireEvent.click(betaBtn);

    expect(screen.queryByTestId('workspace-drag-ghost')).not.toBeInTheDocument();
    expect(onMoveWorkspace).not.toHaveBeenCalled();
    expect(onSelectWorkspace).toHaveBeenCalledWith('ws-u2');
  });

  it('mounts workspace-row.badge decorator natively and clicking badge does not trigger workspace selection', async () => {
    const { act } = await import('@testing-library/react');
    const { registerInstalledMod, resetModRegistryForTests } = await import('../../lib/mods/modRegistry');
    const { enableMod, resetRegionModsState } = await import('../../lib/mods/modRuntime');
    const { batchPublishModHostSlices, resetModHostStoreForTests } = await import('../../lib/mods/modHostContext');
    resetModRegistryForTests();
    resetRegionModsState();
    resetModHostStoreForTests();

    const onSelectWorkspace = vi.fn();
    try {
      const { unmount } = render(
        <WorkspaceRoster
          workspaces={[sampleWorkspaces[0]]}
          selectedWorkspaceId="ws-pinned"
          onSelectWorkspace={onSelectWorkspace}
        />
      );
      expect(screen.queryByTestId('row-badges-workspace-row.badge-ws-pinned')).toBeNull();

      act(() => {
        registerInstalledMod({
          schemaVersion: 2,
          id: 'ws-git-badge',
          name: 'Git Pulse',
          version: '1.0.0',
          description: 'Workspace git badge',
          author: 'Kite Code',
          minKiteVersion: '0.1.0',
          category: 'telemetry',
          runtimeKind: 'declarative',
          tags: ['git'],
          iconName: 'git-diff',
          allowedRegions: ['workspace-row.badge'],
          defaultRegion: 'workspace-row.badge',
          dataSources: ['git'],
          widgets: [{ id: 'g', kind: 'status-pill', label: 'Git', action: 'panel.open:diffs', slots: ['workspace-row.badge'] }],
        });
        enableMod('ws-git-badge', 'workspace-row.badge');
        batchPublishModHostSlices({
          git: { workspaceId: 'ws-pinned', workspaceName: 'Main App', branch: 'main', ahead: 3, behind: 0, changedCount: 2, modifiedFiles: [], worktrees: [] },
        });
      });

      const badge = screen.getByTestId('row-badge-workspace-row.badge-ws-pinned-ws-git-badge');
      expect(badge).toHaveTextContent('↑3');
      fireEvent.click(badge);
      expect(onSelectWorkspace).not.toHaveBeenCalled();
      unmount();
    } finally {
      resetModRegistryForTests();
      resetRegionModsState();
      resetModHostStoreForTests();
    }
  });

  it('switches WorkspaceRoster section headings and bottom actions live between en and es', () => {
    render(
      <WorkspaceRoster
        workspaces={sampleWorkspaces}
        selectedWorkspaceId="ws-pinned"
        onSelectWorkspace={vi.fn()}
        onAddWorkspace={vi.fn()}
        onConnectSsh={vi.fn()}
      />
    );

    expect(screen.getByText('Pinned')).toBeInTheDocument();
    expect(screen.getByText('Folders')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add folder' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connect SSH' })).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByText('Fijados')).toBeInTheDocument();
    expect(screen.getByText('Carpetas')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Agregar carpeta' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Conectar SSH' })).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByText('Folders')).toBeInTheDocument();
  });
});

