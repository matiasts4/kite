import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import { RightDock } from './RightDock';
import { computeResponsiveDockWidth } from './dock/dockConfig';
import { OPEN_RIGHT_DOCK_BROWSER_EVENT } from '../lib/terminalLinkNav';
import { OPEN_RIGHT_DOCK_SUBAGENT_EVENT } from '../lib/subagentNav';
import { getBrowserSurfaceSession } from './views/browser/browserSurfaceRegistry';

// Mock sub-views to avoid canvas / native / network dependencies in jsdom
vi.mock('./views/BrowserView', () => ({
  BrowserView: () => <div data-testid="mock-browser-view">Browser View</div>,
}));
vi.mock('./views/files/FilesExplorerPanel', () => ({
  FilesExplorerPanel: () => <div data-testid="mock-files-explorer-panel">Files Explorer Panel</div>,
}));
vi.mock('./views/diffs/DiffsView', () => ({
  DiffsView: () => <div data-testid="mock-diffs-view">Diffs View</div>,
}));
vi.mock('./views/TicketsView', () => ({
  TicketsView: () => <div data-testid="mock-tickets-view">Tickets View</div>,
}));
vi.mock('./mods/widgets/PromptDeckMod', () => ({
  PromptDeckMod: () => <div data-testid="mock-prompts-view">Prompts View</div>,
}));
vi.mock('./views/subagents/SubagentInspectorView', () => ({
  SubagentInspectorView: ({
    selectedThreadId,
    requestedTarget,
  }: {
    selectedThreadId?: string | null;
    requestedTarget?: {
      threadId?: string | null;
      subagentId?: string | null;
      swarmId?: string | null;
    } | null;
  }) => (
    <div
      data-testid="mock-subagent-inspector-view"
      data-selected-thread-id={selectedThreadId ?? ''}
      data-target-thread-id={requestedTarget?.threadId ?? ''}
      data-subagent-id={requestedTarget?.subagentId ?? ''}
      data-swarm-id={requestedTarget?.swarmId ?? ''}
    >
      Subagent Inspector View
    </div>
  ),
}));
vi.mock('./views/voice/VoiceTranscriptPane', () => ({
  VoiceTranscriptPane: ({
    callId,
    threadId,
  }: {
    callId?: string | null;
    threadId?: string | null;
  }) => (
    <div
      data-testid="voice-transcript-pane"
      data-call-id={callId ?? ''}
      data-thread-id={threadId ?? ''}
    >
      Voice Transcript Pane
    </div>
  ),
}));
const releaseTerminalMock = vi.fn();
vi.mock('./views/terminal/terminalSessionRegistry', () => ({
  releaseTerminal: (...args: unknown[]) => releaseTerminalMock(...args),
}));
vi.mock('./views/DockTerminalView', () => ({
  DockTerminalView: ({
    tabId,
    sessionId,
    title,
    engine,
    workspaceId,
    isFocused,
    onRenameTab,
    onChangeEngine,
    onNewTerminalTab,
  }: {
    tabId: string;
    sessionId: string;
    title: string;
    engine: string;
    workspaceId: string | null;
    isFocused?: boolean;
    onRenameTab: (nextTitle: string) => void;
    onChangeEngine: (nextEngine: string) => void;
    onNewTerminalTab: () => void;
  }) => (
    <div
      data-testid="mock-dock-terminal-view"
      data-tab-id={tabId}
      data-session-id={sessionId}
      data-title={title}
      data-engine={engine}
      data-workspace-id={workspaceId ?? ''}
      data-focused={String(Boolean(isFocused))}
    >
      Dock Terminal: {title}
      <button type="button" onClick={() => onRenameTab('Renamed Shell')}>
        mock-rename-terminal
      </button>
      <button type="button" onClick={() => onChangeEngine('gentle-shell')}>
        mock-switch-engine
      </button>
      <button type="button" onClick={onNewTerminalTab}>
        mock-new-terminal
      </button>
    </div>
  ),
}));
vi.mock('../lib/terminalRegistry', () => ({
  getActiveAgentTerminals: () => [],
}));

describe('RightDock - Fullscreen & Maximized Behavior Tests', () => {
  it('renders nothing when visible is false', () => {
    const { container } = render(
      <RightDock
        visible={false}
        onClose={vi.fn()}
        workspaceId="ws-1"
      />
    );
    expect(container.firstChild).toBeNull();
  });

  it('toggles visible from false to true without violating rules of hooks', () => {
    const { rerender } = render(
      <RightDock
        visible={false}
        onClose={vi.fn()}
        workspaceId="ws-1"
      />
    );
    expect(screen.queryByTestId('app-browser-sidebar')).toBeNull();

    rerender(
      <RightDock
        visible={true}
        onClose={vi.fn()}
        workspaceId="ws-1"
      />
    );
    expect(screen.getByTestId('app-browser-sidebar')).toBeInTheDocument();
  });

  it('renders dock aside with resize grip when visible is true and omits fullscreen mode', () => {
    render(
      <div className="workspace-shell">
        <div data-testid="sibling-pane">Main Pane</div>
        <RightDock
          visible={true}
          onClose={vi.fn()}
          workspaceId="ws-1"
        />
      </div>
    );

    const aside = screen.getByTestId('app-browser-sidebar');
    expect(aside).toBeInTheDocument();
    expect(aside.classList.contains('app-browser-sidebar--fullscreen')).toBe(false);
    expect(document.querySelector('.app-browser-sidebar__spacer')).toBeNull();
    expect(screen.getByLabelText('Resize side panel')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('dock-more-actions-btn'));
    const overflowMenu = screen.getByTestId('dock-more-actions-menu');
    expect(within(overflowMenu).queryByTestId('dock-fullscreen-toggle')).toBeNull();
    expect(within(overflowMenu).queryByTitle('Full screen')).toBeNull();
    expect(within(overflowMenu).getByTestId('side-dock-split-toggle')).toBeInTheDocument();
    expect(screen.getByTestId('sibling-pane').hasAttribute('inert')).toBe(false);
  });

  it('keeps selected RightDock tab content-fitted in narrow containers instead of stretching', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const headerCss = fs.readFileSync('src/components/dock/dock-header.css', 'utf8');
    const selectedRule = headerCss.match(/\.side-panel-tab--selected\s*\{[^}]*\}/)?.[0] ?? '';
    expect(selectedRule).toContain('flex: 0 1 auto;');
    expect(selectedRule).toContain('min-width: 0;');
    expect(selectedRule).not.toContain('flex: 1 1 auto');
  });

  it('declutters DockTabBar into +, overflow menu, and Hide panel while exposing Move to Center inside overflow', async () => {
    localStorage.clear();
    const { resetDockScopeStoreForTest } = await import('./dock/dockScopeStore');
    resetDockScopeStoreForTest();

    render(
      <RightDock
        visible={true}
        onClose={vi.fn()}
        workspaceId="ws-menu"
      />
    );

    // Open Diffs so Move to Center is eligible
    fireEvent.keyDown(window, { key: 'd', ctrlKey: true, altKey: true });
    expect(await screen.findByTestId('mock-diffs-view')).toBeInTheDocument();

    const header = document.querySelector('.side-panel-header');
    expect(header?.querySelectorAll('.side-panel-header__action')).toHaveLength(3);
    expect(screen.queryByTestId('dock-move-to-center-btn')).toBeNull();

    fireEvent.click(screen.getByTestId('dock-more-actions-btn'));
    const overflowMenu = screen.getByTestId('dock-more-actions-menu');
    expect(within(overflowMenu).getByTestId('dock-move-to-center-btn')).toBeInTheDocument();
    expect(within(overflowMenu).getByTestId('side-dock-split-toggle')).toBeInTheDocument();
    expect(within(overflowMenu).queryByTestId('dock-fullscreen-toggle')).toBeNull();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('dock-more-actions-menu')).toBeNull();
  });

  it('opens and renders DiffsView when triggered via Ctrl+Alt+D shortcut', async () => {
    render(
      <RightDock
        visible={true}
        onClose={vi.fn()}
        workspaceId="ws-1"
      />
    );

    // Trigger shortcut Ctrl+Alt+D
    fireEvent.keyDown(window, { key: 'd', ctrlKey: true, altKey: true });

    expect(await screen.findByTestId('mock-diffs-view')).toBeInTheDocument();
  });

  it('opens New tab menu with lightweight core items (Files, Diffs, Terminal) plus Explore mods and handles Escape', () => {
    render(
      <RightDock
        visible={true}
        onClose={vi.fn()}
        workspaceId="ws-1"
      />
    );

    const newTabBtn = screen.getByLabelText('New tab');
    expect(newTabBtn).toBeInTheDocument();

    // Click to open menu
    fireEvent.click(newTabBtn);

    const menu = screen.getByRole('menu', { name: 'New tab' });
    expect(menu).toBeInTheDocument();
    expect(menu.classList.contains('side-panel-add-menu')).toBe(true);
    expect(menu.classList.contains('ui-menu')).toBe(true);

    // Core RightDock menu exposes Files, Diffs, Terminal, Mobile (+ Explore mods...)
    const menuItems = screen.getAllByRole('menuitem');
    expect(menuItems).toHaveLength(5);
    expect(screen.getByRole('menuitem', { name: /Mobile|Móvil/i })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /Browser/i })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /Voice Transcript|Transcripción de voz/i })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /Tasks/i })).toBeNull();

    const filesItem = screen.getByText('Files').closest('[role="menuitem"]');
    expect(filesItem).not.toBeNull();
    expect(filesItem?.classList.contains('ui-menu__row')).toBe(true);
    expect(filesItem?.querySelector('.ui-menu__icon')).not.toBeNull();
    expect(filesItem?.querySelector('.ui-menu__row-title')).toHaveTextContent('Files');

    // Arrow navigation
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(filesItem?.getAttribute('data-highlighted')).toBe('true');

    // Press Escape to close menu
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'New tab' })).toBeNull();
  });

  it('styles New tab menu with an opaque --menu-plate surface and zero backdrop translucency bleed', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const indexCss = fs.readFileSync('src/index.css', 'utf8');
    const visualLangCss = fs.readFileSync('src/visual-language.css', 'utf8');

    const addMenuBlock = indexCss.match(/\.ui-menu\.side-panel-add-menu\s*\{[^}]*\}/)?.[0] ?? '';
    expect(addMenuBlock).toContain('var(--menu-plate');
    expect(addMenuBlock).not.toContain('var(--glass-overlay-bg');

    const glassMenuBlock =
      visualLangCss.match(
        /html\[data-surface-glass='true'\] body\.kite-app \.ui-menu\.side-panel-add-menu[\s\S]*?\{[^}]*\}/
      )?.[0] ?? '';
    expect(glassMenuBlock).toContain('var(--menu-plate');
    expect(glassMenuBlock).not.toContain('var(--glass-overlay-bg');
  });

  it('routes OPEN_RIGHT_DOCK_BROWSER_EVENT to Center Workbench instead of mounting Browser in RightDock', () => {
    const workbenchBrowserEvents: Array<{ url?: string; workspaceId?: string | null }> = [];
    const listener = (ev: Event) => {
      ev.preventDefault();
      workbenchBrowserEvents.push((ev as CustomEvent).detail ?? {});
    };
    window.addEventListener('kite:workbench:open-browser', listener);

    try {
      render(
        <RightDock
          visible={true}
          onClose={vi.fn()}
          workspaceId="ws-1"
        />
      );

      act(() => {
        window.dispatchEvent(
          new CustomEvent(OPEN_RIGHT_DOCK_BROWSER_EVENT, {
            detail: { url: 'https://example.com' },
          })
        );
      });

      expect(workbenchBrowserEvents).toEqual([
        { url: 'https://example.com', workspaceId: 'ws-1' },
      ]);
      expect(screen.queryByTestId('mock-browser-view')).toBeNull();
    } finally {
      window.removeEventListener('kite:workbench:open-browser', listener);
    }
  });

  it('pins Agents as default non-closable anchor tab and focuses it via Ctrl+Alt+S shortcut', () => {
    localStorage.clear();
    const { container } = render(
      <RightDock
        visible={true}
        onClose={vi.fn()}
        workspaceId="ws-1"
      />
    );

    const agentsTab = container.querySelector('.side-panel-tab[data-kind="agents"]');
    expect(agentsTab).not.toBeNull();
    expect(container.querySelector('.side-panel-tab[data-kind="dashboard"]')).toBeNull();
    expect(agentsTab?.querySelector('.side-panel-tab__close')).toBeNull();
    expect(screen.getByTestId('mock-subagent-inspector-view')).toBeInTheDocument();

    // Switch away to Diffs, then focus Agents back via Ctrl+Alt+S
    fireEvent.keyDown(window, { key: 'd', ctrlKey: true, altKey: true });
    fireEvent.keyDown(window, { key: 's', ctrlKey: true, altKey: true });

    expect(screen.getByTestId('mock-subagent-inspector-view')).toBeInTheDocument();
  });

  it('switches to agents anchor tab and forwards target on OPEN_RIGHT_DOCK_SUBAGENT_EVENT with running badge count', () => {
    localStorage.clear();
    const { container } = render(
      <RightDock
        visible={true}
        onClose={vi.fn()}
        workspaceId="ws-1"
        activeSubagentsCount={3}
      />
    );

    act(() => {
      window.dispatchEvent(
        new CustomEvent(OPEN_RIGHT_DOCK_SUBAGENT_EVENT, {
          detail: { threadId: 't-1', subagentId: 'call_sub_1', swarmId: 'swarm_1' },
        })
      );
    });

    const inspector = screen.getByTestId('mock-subagent-inspector-view');
    expect(inspector).toBeInTheDocument();
    expect(inspector.getAttribute('data-subagent-id')).toBe('call_sub_1');
    expect(inspector.getAttribute('data-swarm-id')).toBe('swarm_1');

    const agentsTab = container.querySelector('.side-panel-tab[data-kind="agents"]');
    expect(agentsTab).not.toBeNull();
    expect(agentsTab?.querySelector('.side-panel-tab__count')?.textContent).toBe('3');
    expect(
      agentsTab?.querySelector('[data-testid="agent-status-indicator"][data-status="running"]')
    ).not.toBeNull();
  });

  it('updates Agents tab badge dynamically on kite:subagent-activity-count and omits legacy Dashboard/Subagents from New tab menu', () => {
    localStorage.clear();
    const { container } = render(
      <RightDock
        visible={true}
        onClose={vi.fn()}
        workspaceId="ws-1"
      />
    );

    fireEvent.click(screen.getByLabelText('New tab'));
    expect(screen.queryByText('Dashboard')).toBeNull();
    expect(screen.queryByText('Subagents')).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });

    act(() => {
      window.dispatchEvent(new CustomEvent('kite:subagent-activity-count', { detail: { count: 4 } }));
    });

    const tabCount = container.querySelector('.side-panel-tab[data-kind="agents"] .side-panel-tab__count');
    expect(tabCount?.textContent).toBe('4');
  });

  it('clears stale requestedSubagentTarget when switching to a different selectedThreadId while preserving same-thread child opens', () => {
    localStorage.clear();
    const { rerender, container } = render(
      <RightDock
        visible={true}
        onClose={vi.fn()}
        workspaceId="ws-1"
        selectedThreadId="thread-a"
      />
    );

    act(() => {
      window.dispatchEvent(
        new CustomEvent(OPEN_RIGHT_DOCK_SUBAGENT_EVENT, {
          detail: { threadId: 'thread-a', subagentId: 'sub-a' },
        })
      );
    });

    const inspector = screen.getByTestId('mock-subagent-inspector-view');
    expect(inspector.getAttribute('data-selected-thread-id')).toBe('thread-a');
    expect(inspector.getAttribute('data-target-thread-id')).toBe('thread-a');
    expect(inspector.getAttribute('data-subagent-id')).toBe('sub-a');

    // Background thread count event should NOT override thread-a's badge.
    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:subagent-activity-count', { detail: { threadId: 'thread-a', count: 2 } })
      );
      window.dispatchEvent(
        new CustomEvent('kite:subagent-activity-count', { detail: { threadId: 'thread-other', count: 0 } })
      );
    });
    expect(
      container.querySelector('.side-panel-tab[data-kind="agents"] .side-panel-tab__count')?.textContent
    ).toBe('2');

    // Switching selectedThreadId to thread-b clears stale thread-a target and badge count.
    rerender(
      <RightDock
        visible={true}
        onClose={vi.fn()}
        workspaceId="ws-1"
        selectedThreadId="thread-b"
      />
    );
    expect(inspector.getAttribute('data-selected-thread-id')).toBe('thread-b');
    expect(inspector.getAttribute('data-target-thread-id')).toBe('');
    expect(inspector.getAttribute('data-subagent-id')).toBe('');
    expect(
      container.querySelector('.side-panel-tab[data-kind="agents"] .side-panel-tab__count')
    ).toBeNull();

    // When no thread is tracked, thread-scoped count events from other threads are ignored.
    rerender(
      <RightDock
        visible={true}
        onClose={vi.fn()}
        workspaceId="ws-1"
        selectedThreadId={null}
      />
    );
    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:subagent-activity-count', { detail: { threadId: 'thread-other', count: 5 } })
      );
    });
    expect(
      container.querySelector('.side-panel-tab[data-kind="agents"] .side-panel-tab__count')
    ).toBeNull();

    // Clicking an active child row from thread-c selects thread-c and opens its target synchronously.
    act(() => {
      window.dispatchEvent(
        new CustomEvent(OPEN_RIGHT_DOCK_SUBAGENT_EVENT, {
          detail: { threadId: 'thread-c', childThreadId: 'child-c1', mode: 'subagent' },
        })
      );
    });
    rerender(
      <RightDock
        visible={true}
        onClose={vi.fn()}
        workspaceId="ws-1"
        selectedThreadId="thread-c"
      />
    );
    expect(inspector.getAttribute('data-selected-thread-id')).toBe('thread-c');
    expect(inspector.getAttribute('data-target-thread-id')).toBe('thread-c');
  });

  it('preserves requestedSubagentTarget across kite:thread-materialized when selectedThreadId upgrades from draftId to realId', async () => {
    localStorage.clear();
    const { rerender } = render(
      <RightDock
        visible={true}
        onClose={vi.fn()}
        workspaceId="ws-1"
        selectedThreadId="draft-swarm-1"
      />
    );

    act(() => {
      window.dispatchEvent(
        new CustomEvent(OPEN_RIGHT_DOCK_SUBAGENT_EVENT, {
          detail: { threadId: 'draft-swarm-1', mode: 'subagent', swarmId: 'swarm-draft' },
        })
      );
    });

    const inspector = await screen.findByTestId('mock-subagent-inspector-view');
    expect(inspector.getAttribute('data-target-thread-id')).toBe('draft-swarm-1');
    expect(inspector.getAttribute('data-swarm-id')).toBe('swarm-draft');

    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:thread-materialized', {
          detail: { draftId: 'draft-swarm-1', realId: 'thread-swarm-real' },
        })
      );
    });

    rerender(
      <RightDock
        visible={true}
        onClose={vi.fn()}
        workspaceId="ws-1"
        selectedThreadId="thread-swarm-real"
      />
    );

    expect(inspector.getAttribute('data-selected-thread-id')).toBe('thread-swarm-real');
    expect(inspector.getAttribute('data-target-thread-id')).toBe('thread-swarm-real');
    expect(inspector.getAttribute('data-swarm-id')).toBe('swarm-draft');
  });

  it('opens ephemeral voice-transcript pane on demand on kite:open-voice-transcript', () => {
    localStorage.clear();
    render(
      <RightDock
        visible={true}
        onClose={vi.fn()}
        workspaceId="ws-1"
        selectedThreadId="thread-v1"
      />
    );

    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:open-voice-transcript', {
          detail: { callId: 'call-99', threadId: 'thread-v1' },
        })
      );
    });

    const pane = screen.getByTestId('voice-transcript-pane');
    expect(pane).toBeInTheDocument();
    expect(pane.getAttribute('data-call-id')).toBe('call-99');
    expect(pane.getAttribute('data-thread-id')).toBe('thread-v1');
  });

  it('clamps RightDock width responsively at narrow viewports while preserving 440px at 1366px', () => {
    expect(computeResponsiveDockWidth(440, 1366)).toBe(440);
    expect(computeResponsiveDockWidth(440, 1024)).toBe(440);
    expect(computeResponsiveDockWidth(440, 960)).toBe(380);
    expect(computeResponsiveDockWidth(440, 780)).toBe(260);
  });

  it('closes dormant browser surfaces for inactive workspaces on switch and tab close', async () => {
    const ws1Session = getBrowserSurfaceSession('ws-switch-1');
    const ws2Session = getBrowserSurfaceSession('ws-switch-2');
    const closeSpy1 = vi.spyOn(ws1Session, 'close');
    const closeSpy2 = vi.spyOn(ws2Session, 'close');

    const { rerender } = render(
      <RightDock
        visible={true}
        onClose={vi.fn()}
        workspaceId="ws-switch-1"
      />
    );

    await waitFor(() => {
      expect(closeSpy2).toHaveBeenCalledTimes(1);
    });
    expect(closeSpy1).not.toHaveBeenCalled();

    const freshWs2 = getBrowserSurfaceSession('ws-switch-2');
    const freshCloseSpy2 = vi.spyOn(freshWs2, 'close');

    rerender(
      <RightDock
        visible={true}
        onClose={vi.fn()}
        workspaceId="ws-switch-2"
      />
    );

    await waitFor(() => {
      expect(closeSpy1).toHaveBeenCalledTimes(1);
    });
    expect(freshCloseSpy2).not.toHaveBeenCalled();
  });

  it('avoids repeated localStorage reads during hidden renders when visible is false', () => {
    localStorage.clear();
    localStorage.setItem('kite.selectedWorkspaceId', 'ws-saved');
    const getItemSpy = vi.spyOn(localStorage, 'getItem');

    const { rerender } = render(
      <RightDock
        visible={false}
        onClose={vi.fn()}
        workspaceId={null}
        workspaces={[{ id: 'ws-saved', name: 'Saved' } as any]}
      />
    );

    const callsAfterMount = getItemSpy.mock.calls.filter(
      ([key]) => key === 'kite.selectedWorkspaceId'
    ).length;
    expect(callsAfterMount).toBe(0);

    rerender(
      <RightDock
        visible={false}
        onClose={vi.fn()}
        workspaceId={null}
        workspaces={[{ id: 'ws-saved', name: 'Saved' } as any]}
      />
    );

    const callsAfterHiddenRerender = getItemSpy.mock.calls.filter(
      ([key]) => key === 'kite.selectedWorkspaceId'
    ).length;
    expect(callsAfterHiddenRerender).toBe(0);
    getItemSpy.mockRestore();
  });

  it('surfaces enabled official built-in-panel Mods (such as Prompts) under New tab -> Mods and opens their native panel', async () => {
    localStorage.clear();
    const { enableMod, resetRegionModsState } = await import('../lib/mods/modRuntime');
    resetRegionModsState();

    try {
      act(() => {
        enableMod('prompts', 'right-dock');
      });

      render(
        <RightDock
          visible={true}
          onClose={vi.fn()}
          workspaceId="ws-mod-prompts"
        />
      );

      fireEvent.click(screen.getByLabelText('New tab'));
      const promptsModItem = screen.getByRole('menuitem', { name: 'Prompts' });
      expect(promptsModItem).toBeInTheDocument();

      fireEvent.click(promptsModItem);
      expect(await screen.findByTestId('mock-prompts-view')).toBeInTheDocument();
    } finally {
      resetRegionModsState();
    }
  });

  it('isolates tabs, active tab, width/aspect ratio, and live browser sessions per thread while keeping Code mode separate', async () => {
    localStorage.clear();
    const {
      getDockScopeState,
      setDockScopeWidth,
      resetDockScopeStoreForTest,
    } = await import('./dock/dockScopeStore');
    const { resetBrowserSurfaceRegistryForTest } = await import(
      './views/browser/browserSurfaceRegistry'
    );
    resetDockScopeStoreForTest();
    resetBrowserSurfaceRegistryForTest();

    const sessionA = getBrowserSurfaceSession('ws-iso', 'thread:thread-a');
    const sessionB = getBrowserSurfaceSession('ws-iso', 'thread:thread-b');
    const closeSpyA = vi.spyOn(sessionA, 'close');
    const closeSpyB = vi.spyOn(sessionB, 'close');
    const anchorSpyA = vi.spyOn(sessionA, 'setAnchor');

    const prevInnerWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { value: 1366, configurable: true, writable: true });
    try {
      // Thread A: open Browser + Files tabs, widen to 680px on 1366px viewport (~0.50 ratio)
      setDockScopeWidth('thread:thread-a', 680, 1366);
      setDockScopeWidth('thread:thread-b', 360, 1366);

      const { rerender } = render(
        <RightDock
          visible={true}
          onClose={vi.fn()}
          workspaceId="ws-iso"
          selectedThreadId="thread-a"
          scopeKey="thread:thread-a"
        />
      );

      act(() => {
        window.dispatchEvent(new CustomEvent('kite:open-right-dock-file'));
      });
      expect(screen.getByRole('tab', { name: /Files/i })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByTestId('app-browser-sidebar')).toHaveStyle({ width: '680px' });

      // Switch to Thread B: Files tab from Thread A is NOT present, width switches to Thread B's ratio,
      // and Thread A's browser session is hidden offscreen (NOT closed!).
      rerender(
        <RightDock
          visible={true}
          onClose={vi.fn()}
          workspaceId="ws-iso"
          selectedThreadId="thread-b"
          scopeKey="thread:thread-b"
        />
      );

      expect(screen.queryByRole('tab', { name: /Files/i })).toBeNull();
      expect(screen.getByRole('tab', { name: /Agents/i })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByTestId('app-browser-sidebar')).toHaveStyle({ width: '360px' });
      expect(anchorSpyA).toHaveBeenCalledWith(null, false);
      expect(closeSpyA).not.toHaveBeenCalled();

      // Open Diffs only in Thread B
      act(() => {
        window.dispatchEvent(new CustomEvent('kite:open-right-dock-diffs'));
      });
      expect(screen.getByRole('tab', { name: /Diffs/i })).toHaveAttribute('aria-selected', 'true');

      // Switch to Code mode: independent of both threads
      rerender(
        <RightDock
          visible={true}
          onClose={vi.fn()}
          workspaceId="ws-iso"
          selectedThreadId={null}
          scopeKey="code"
        />
      );
      expect(screen.queryByRole('tab', { name: /Files/i })).toBeNull();
      expect(screen.queryByRole('tab', { name: /Diffs/i })).toBeNull();
      expect(closeSpyA).not.toHaveBeenCalled();
      expect(closeSpyB).not.toHaveBeenCalled();

      // Return to Thread A: Files tab & wide width are intact, Diffs from B is absent
      rerender(
        <RightDock
          visible={true}
          onClose={vi.fn()}
          workspaceId="ws-iso"
          selectedThreadId="thread-a"
          scopeKey="thread:thread-a"
        />
      );
      expect(screen.getByRole('tab', { name: /Files/i })).toHaveAttribute('aria-selected', 'true');
      expect(screen.queryByRole('tab', { name: /Diffs/i })).toBeNull();
      expect(screen.getByTestId('app-browser-sidebar')).toHaveStyle({ width: '680px' });
      expect(getDockScopeState('thread:thread-a').widthRatio).toBeCloseTo(680 / 1366, 3);
      expect(closeSpyB).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, 'innerWidth', {
        value: prevInnerWidth,
        configurable: true,
        writable: true,
      });
    }
  });

  it('handles unified panelCommands (open, focus, toggle, close, dock.toggle) and enforces pinned agents guard', async () => {
    localStorage.clear();
    const { resetDockScopeStoreForTest } = await import('./dock/dockScopeStore');
    const { dispatchPanelCommand } = await import('../lib/panels/panelCommands');
    resetDockScopeStoreForTest();

    const onClose = vi.fn();
    render(
      <RightDock
        visible={true}
        onClose={onClose}
        workspaceId="ws-cmd"
      />
    );

    act(() => {
      const res = dispatchPanelCommand({ type: 'panel.open', panelId: 'prompts' });
      expect(res.ok).toBe(true);
    });
    expect(screen.getByTestId('mock-prompts-view')).toBeInTheDocument();

    act(() => {
      const res = dispatchPanelCommand({ type: 'panel.open', panelId: 'tasks' });
      expect(res.ok).toBe(true);
    });
    expect(screen.getByTestId('mock-tickets-view')).toBeInTheDocument();

    act(() => {
      const res = dispatchPanelCommand({ type: 'panel.focus', panelId: 'prompts' });
      expect(res.ok).toBe(true);
    });
    expect(screen.getByTestId('mock-prompts-view')).toBeInTheDocument();

    act(() => {
      const res = dispatchPanelCommand({ type: 'panel.toggle', panelId: 'prompts' });
      expect(res.ok).toBe(true);
    });
    expect(screen.queryByTestId('mock-prompts-view')).toBeNull();

    const closePinned = dispatchPanelCommand({ type: 'panel.close', panelId: 'agents' });
    expect(closePinned).toEqual({
      ok: false,
      reason: 'panel-pinned',
      command: { type: 'panel.close', panelId: 'agents' },
    });
    expect(screen.getByRole('tab', { name: /Agents/i })).toBeInTheDocument();

    act(() => {
      dispatchPanelCommand({ type: 'dock.toggle', visible: false });
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('bridges openDiffsInRightDock and openFileInRightDock into RightDock cleanly', async () => {
    localStorage.clear();
    const { resetDockScopeStoreForTest } = await import('./dock/dockScopeStore');
    const { openDiffsInRightDock } = await import('../lib/diffPreviewNav');
    const { openFileInRightDock } = await import('../lib/filePreviewNav');
    resetDockScopeStoreForTest();

    render(
      <RightDock
        visible={true}
        onClose={vi.fn()}
        workspaceId="ws-nav"
      />
    );

    act(() => {
      openDiffsInRightDock({ workspaceId: 'ws-nav' });
    });
    expect(await screen.findByTestId('mock-diffs-view')).toBeInTheDocument();

    act(() => {
      openFileInRightDock({ candidate: 'src/App.tsx', workspaceId: 'ws-nav' });
    });
    expect(await screen.findByTestId('mock-files-explorer-panel')).toBeInTheDocument();
  });

  it('keeps dock smoothly closing on same-thread visible=false and interrupts cleanly when reopened', async () => {
    vi.useFakeTimers();
    const prevInnerWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { value: 1366, configurable: true, writable: true });
    try {
      localStorage.clear();
      const { resetDockScopeStoreForTest, setDockScopeWidth } = await import('./dock/dockScopeStore');
      resetDockScopeStoreForTest();
      setDockScopeWidth('thread:smooth-a', 540, 1366);

      const { rerender } = render(
        <RightDock
          visible={true}
          onClose={vi.fn()}
          workspaceId="ws-smooth"
          selectedThreadId="smooth-a"
          scopeKey="thread:smooth-a"
        />
      );

      const aside = screen.getByTestId('app-browser-sidebar');
      expect(aside).toHaveAttribute('data-dock-motion', 'open');
      expect(aside).toHaveStyle({ width: '540px' });

      // Toggling closed within the SAME thread starts a smooth closing glide instead of instant unmount
      rerender(
        <RightDock
          visible={false}
          onClose={vi.fn()}
          workspaceId="ws-smooth"
          selectedThreadId="smooth-a"
          scopeKey="thread:smooth-a"
        />
      );

      const closingAside = screen.getByTestId('app-browser-sidebar');
      expect(closingAside).toHaveAttribute('data-dock-motion', 'closing');
      // GPU-composited close keeps layout width steady and animates transform/opacity only (zero per-frame width reflow)
      expect(closingAside).toHaveStyle({ width: '540px', opacity: '0', transform: 'translate3d(24px, 0, 0)' });

      // Interrupting mid-close by reopening within the same thread restores 'open' smoothly
      rerender(
        <RightDock
          visible={true}
          onClose={vi.fn()}
          workspaceId="ws-smooth"
          selectedThreadId="smooth-a"
          scopeKey="thread:smooth-a"
        />
      );
      expect(screen.getByTestId('app-browser-sidebar')).toHaveAttribute('data-dock-motion', 'open');
      expect(screen.getByTestId('app-browser-sidebar')).toHaveStyle({ width: '540px' });

      // Completing a full same-thread close unmounts cleanly after the short close transition
      rerender(
        <RightDock
          visible={false}
          onClose={vi.fn()}
          workspaceId="ws-smooth"
          selectedThreadId="smooth-a"
          scopeKey="thread:smooth-a"
        />
      );
      act(() => {
        vi.advanceTimersByTime(220);
      });
      expect(screen.queryByTestId('app-browser-sidebar')).toBeNull();
    } finally {
      Object.defineProperty(window, 'innerWidth', {
        value: prevInnerWidth,
        configurable: true,
        writable: true,
      });
      vi.useRealTimers();
    }
  });

  it('snaps instantaneously on any conversation or mode switch without animation while preserving smooth toggles inside a thread', async () => {
    vi.useFakeTimers();
    const prevInnerWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { value: 1366, configurable: true, writable: true });
    try {
      localStorage.clear();
      const { resetDockScopeStoreForTest, setDockScopeWidth } = await import('./dock/dockScopeStore');
      resetDockScopeStoreForTest();
      setDockScopeWidth('thread:mode-a', 520, 1366);
      setDockScopeWidth('code', 420, 1366);
      setDockScopeWidth('thread:mode-b', 560, 1366);

      // 1 & 2. Code (closed) -> Thread A (open, 520px) -> Thread B (closed) -> Thread A (open) -> Code (closed):
      // every scope/thread change snaps directly without entering, closing, or width glide animations.
      const first = render(
        <RightDock
          visible={false}
          onClose={vi.fn()}
          workspaceId="ws-mode"
          selectedThreadId={null}
          scopeKey="code"
        />
      );
      first.rerender(
        <RightDock
          visible={true}
          onClose={vi.fn()}
          workspaceId="ws-mode"
          selectedThreadId="mode-a"
          scopeKey="thread:mode-a"
        />
      );
      const threadOpenAside = screen.getByTestId('app-browser-sidebar');
      expect(threadOpenAside).toHaveAttribute('data-dock-motion', 'open');
      expect(threadOpenAside).toHaveStyle({ width: '520px' });
      expect(threadOpenAside).not.toHaveClass('app-browser-sidebar--transitioning');
      expect(threadOpenAside).not.toHaveClass('app-browser-sidebar--closing');
      expect(threadOpenAside).not.toHaveClass('app-browser-sidebar--width-gliding');

      // Thread A (open) -> Thread B (closed) hides immediately with NO closing animation
      first.rerender(
        <RightDock
          visible={false}
          onClose={vi.fn()}
          workspaceId="ws-mode"
          selectedThreadId="mode-b"
          scopeKey="thread:mode-b"
        />
      );
      expect(screen.queryByTestId('app-browser-sidebar')).toBeNull();

      // Thread B (closed) -> Thread A (open) spawns immediately at full width with NO entering animation
      first.rerender(
        <RightDock
          visible={true}
          onClose={vi.fn()}
          workspaceId="ws-mode"
          selectedThreadId="mode-a"
          scopeKey="thread:mode-a"
        />
      );
      const respawnedAside = screen.getByTestId('app-browser-sidebar');
      expect(respawnedAside).toHaveAttribute('data-dock-motion', 'open');
      expect(respawnedAside).toHaveStyle({ width: '520px' });
      expect(respawnedAside).not.toHaveClass('app-browser-sidebar--transitioning');
      expect(respawnedAside).not.toHaveClass('app-browser-sidebar--closing');
      expect(respawnedAside).not.toHaveClass('app-browser-sidebar--width-gliding');

      // Thread A (open, 520px) -> Thread B (open, 560px) snaps width immediately with NO width glide
      first.rerender(
        <RightDock
          visible={true}
          onClose={vi.fn()}
          workspaceId="ws-mode"
          selectedThreadId="mode-b"
          scopeKey="thread:mode-b"
        />
      );
      const threadSwitchWidthAside = screen.getByTestId('app-browser-sidebar');
      expect(threadSwitchWidthAside).toHaveAttribute('data-dock-motion', 'open');
      expect(threadSwitchWidthAside).toHaveStyle({ width: '560px' });
      expect(threadSwitchWidthAside).not.toHaveClass('app-browser-sidebar--width-gliding');
      expect(threadSwitchWidthAside).not.toHaveClass('app-browser-sidebar--transitioning');

      first.rerender(
        <RightDock
          visible={false}
          onClose={vi.fn()}
          workspaceId="ws-mode"
          selectedThreadId={null}
          scopeKey="code"
        />
      );
      expect(screen.queryByTestId('app-browser-sidebar')).toBeNull();
      first.unmount();

      // 3. Code (open, 420px) -> Thread B (open, 560px) snaps width immediately with no width glide
      const second = render(
        <RightDock
          visible={true}
          onClose={vi.fn()}
          workspaceId="ws-mode"
          selectedThreadId={null}
          scopeKey="code"
        />
      );
      expect(screen.getByTestId('app-browser-sidebar')).toHaveStyle({ width: '420px' });

      second.rerender(
        <RightDock
          visible={true}
          onClose={vi.fn()}
          workspaceId="ws-mode"
          selectedThreadId="mode-b"
          scopeKey="thread:mode-b"
        />
      );
      const switchedAside = screen.getByTestId('app-browser-sidebar');
      expect(switchedAside).toHaveAttribute('data-dock-motion', 'open');
      expect(switchedAside).toHaveStyle({ width: '560px' });
      expect(switchedAside).not.toHaveClass('app-browser-sidebar--width-gliding');
      expect(switchedAside).not.toHaveClass('app-browser-sidebar--transitioning');
      second.unmount();

      // 4. Same-scope toggle (collapse/expand within Thread C) still animates smoothly
      const third = render(
        <RightDock
          visible={false}
          onClose={vi.fn()}
          workspaceId="ws-mode"
          selectedThreadId={null}
          scopeKey="code"
        />
      );
      third.rerender(
        <RightDock
          visible={false}
          onClose={vi.fn()}
          workspaceId="ws-mode"
          selectedThreadId="mode-c"
          scopeKey="thread:mode-c"
        />
      );
      third.rerender(
        <RightDock
          visible={true}
          onClose={vi.fn()}
          workspaceId="ws-mode"
          selectedThreadId="mode-c"
          scopeKey="thread:mode-c"
        />
      );
      const manualOpenAside = screen.getByTestId('app-browser-sidebar');
      expect(manualOpenAside).toHaveAttribute('data-dock-motion', 'entering');
      expect(manualOpenAside).toHaveClass('app-browser-sidebar--transitioning');
      third.unmount();
    } finally {
      Object.defineProperty(window, 'innerWidth', {
        value: prevInnerWidth,
        configurable: true,
        writable: true,
      });
      vi.useRealTimers();
    }
  });

  it('opens multiple isolated Terminal tabs from + New tab, preserves PTYs across tab/thread switches, and releases PTYs on close or engine switch', async () => {
    localStorage.clear();
    releaseTerminalMock.mockClear();
    const { resetDockScopeStoreForTest, getDockScopeState } = await import('./dock/dockScopeStore');
    resetDockScopeStoreForTest();

    const { rerender } = render(
      <RightDock
        visible={true}
        onClose={vi.fn()}
        workspaceId="ws-term"
        selectedThreadId="thread-term-1"
        scopeKey="thread:thread-term-1"
      />
    );

    // Open first Terminal via + New tab menu
    fireEvent.click(screen.getByRole('button', { name: 'New tab' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Terminal/i }));

    const firstView = await screen.findByTestId('mock-dock-terminal-view');
    const firstSessionId = firstView.getAttribute('data-session-id');
    expect(firstSessionId).toBeTruthy();
    expect(firstView).toHaveAttribute('data-title', 'Terminal');
    expect(firstView).toHaveAttribute('data-workspace-id', 'ws-term');

    // Open second Terminal via + New tab menu -> Terminal 2 (Terminal 1 stays mounted & hidden)
    fireEvent.click(screen.getByRole('button', { name: 'New tab' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Terminal/i }));

    const getFocusedTerminalView = async () => {
      let found: HTMLElement | undefined;
      await waitFor(() => {
        found = screen
          .getAllByTestId('mock-dock-terminal-view')
          .find((el) => el.getAttribute('data-focused') === 'true');
        expect(found).toBeTruthy();
      });
      return found!;
    };

    const secondView = await getFocusedTerminalView();
    const secondSessionId = secondView.getAttribute('data-session-id');
    expect(secondSessionId).toBeTruthy();
    expect(secondSessionId).not.toBe(firstSessionId);
    expect(secondView).toHaveAttribute('data-title', 'Terminal 2');

    // Switching away to Agents tab does NOT terminate either PTY
    fireEvent.click(screen.getByRole('tab', { name: /Agents/i }));
    expect(screen.getByTestId('mock-subagent-inspector-view')).toBeInTheDocument();
    expect(releaseTerminalMock).not.toHaveBeenCalled();

    // Ctrl+Alt+T focuses existing Terminal 2 without spawning a third terminal
    fireEvent.keyDown(window, { key: 't', ctrlKey: true, altKey: true });
    expect(await getFocusedTerminalView()).toHaveAttribute(
      'data-session-id',
      secondSessionId!
    );
    expect(
      getDockScopeState('thread:thread-term-1').tabs.filter((t) => t.kind === 'terminal')
    ).toHaveLength(2);

    // Switching to another thread isolates terminal tabs and does NOT kill Thread 1's PTYs
    rerender(
      <RightDock
        visible={true}
        onClose={vi.fn()}
        workspaceId="ws-term"
        selectedThreadId="thread-term-2"
        scopeKey="thread:thread-term-2"
      />
    );
    expect(screen.queryByRole('tab', { name: /Terminal/i })).toBeNull();
    expect(releaseTerminalMock).not.toHaveBeenCalled();

    // Return to Thread 1 -> Terminal 2 is still active with same sessionId
    rerender(
      <RightDock
        visible={true}
        onClose={vi.fn()}
        workspaceId="ws-term"
        selectedThreadId="thread-term-1"
        scopeKey="thread:thread-term-1"
      />
    );
    expect(await getFocusedTerminalView()).toHaveAttribute(
      'data-session-id',
      secondSessionId!
    );

    // Switching engine releases the previous PTY and assigns a fresh sessionId
    const activeBeforeSwitch = await getFocusedTerminalView();
    fireEvent.click(within(activeBeforeSwitch).getByText('mock-switch-engine'));
    expect(releaseTerminalMock).toHaveBeenCalledWith(secondSessionId);
    const switchedView = await getFocusedTerminalView();
    const switchedSessionId = switchedView.getAttribute('data-session-id');
    expect(switchedSessionId).toBeTruthy();
    expect(switchedSessionId).not.toBe(secondSessionId);
    expect(switchedView).toHaveAttribute('data-engine', 'gentle-shell');

    // Closing Terminal 2 releases ONLY switchedSessionId; Terminal 1 stays alive
    releaseTerminalMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Close Terminal 2' }));
    expect(releaseTerminalMock).toHaveBeenCalledTimes(1);
    expect(releaseTerminalMock).toHaveBeenCalledWith(switchedSessionId);
    expect(await getFocusedTerminalView()).toHaveAttribute('data-session-id', firstSessionId!);
  });

  it('keeps visited Terminal tabs mounted in hidden keep-alive wrappers on tab switch and gates divider drag during RightDock resize', async () => {
    localStorage.clear();
    const { resetDockScopeStoreForTest } = await import('./dock/dockScopeStore');
    const { isTerminalDividerDragging } = await import('../lib/terminalViewport');
    resetDockScopeStoreForTest();

    render(
      <RightDock
        visible={true}
        onClose={vi.fn()}
        workspaceId="ws-keep"
        selectedThreadId="thread-keep-1"
        scopeKey="thread:thread-keep-1"
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'New tab' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Terminal/i }));

    const termNode = await screen.findByTestId('mock-dock-terminal-view');
    const sessionId = termNode.getAttribute('data-session-id');
    expect(termNode).toHaveAttribute('data-focused', 'true');

    // Switch to Agents tab: terminal stays mounted (exact same DOM node) inside aria-hidden wrapper.
    fireEvent.click(screen.getByRole('tab', { name: /Agents/i }));
    expect(screen.getByTestId('mock-subagent-inspector-view')).toBeInTheDocument();
    expect(screen.getByTestId('mock-dock-terminal-view')).toBe(termNode);
    expect(termNode).toHaveAttribute('data-focused', 'false');
    expect(termNode.closest('[aria-hidden="true"]')).not.toBeNull();

    // Switch back to Terminal: exact same DOM node becomes visible and focused immediately.
    fireEvent.click(screen.getByRole('tab', { name: /^Terminal$/i }));
    expect(screen.getByTestId('mock-dock-terminal-view')).toBe(termNode);
    expect(termNode).toHaveAttribute('data-session-id', sessionId!);
    expect(termNode).toHaveAttribute('data-focused', 'true');
    expect(termNode.closest('[aria-hidden="true"]')).toBeNull();

    // RightDock horizontal resize grip brackets setTerminalDividerDragging(true/false).
    const grip = screen.getByLabelText('Resize side panel');
    expect(isTerminalDividerDragging()).toBe(false);
    fireEvent.pointerDown(grip, { button: 0, clientX: 900, pointerId: 1 });
    expect(isTerminalDividerDragging()).toBe(true);
    fireEvent.pointerMove(window, { clientX: 820 });
    fireEvent.pointerUp(window);
    expect(isTerminalDividerDragging()).toBe(false);
  });

  it('wires onInsertTrigger on SkillsLauncherPanel so clicking Use dispatches kite:insert-prompt', async () => {
    localStorage.clear();
    await import('./views/panels/SkillsLauncherPanel');
    const { resetDockScopeStoreForTest } = await import('./dock/dockScopeStore');
    const { dispatchPanelCommand } = await import('../lib/panels/panelCommands');
    resetDockScopeStoreForTest();

    const insertEvents: Array<{ text?: string; source?: string }> = [];
    const listener = (ev: Event) => {
      insertEvents.push((ev as CustomEvent<{ text?: string; source?: string }>).detail ?? {});
    };
    window.addEventListener('kite:insert-prompt', listener);

    try {
      render(
        <RightDock
          visible={true}
          onClose={vi.fn()}
          workspaceId="ws-skills"
          scopeKey="thread:thread-skills"
        />
      );

      act(() => {
        dispatchPanelCommand({
          type: 'panel.open',
          panelId: 'skills',
          region: 'right-dock',
          source: 'test',
        });
      });

      const panel = await screen.findByTestId('skills-launcher-panel', {}, { timeout: 5000 });
      expect(panel).toBeInTheDocument();

      const useButtons = screen.getAllByRole('button', { name: /^(?:Use|Usar)(?:\s|$)/i });
      expect(useButtons.length).toBeGreaterThan(0);
      fireEvent.click(useButtons[0]);

      await waitFor(() => {
        expect(insertEvents).toHaveLength(1);
      });
      expect(typeof insertEvents[0].text).toBe('string');
      expect(insertEvents[0].text!.length).toBeGreaterThan(0);
      expect(useButtons[0]).toHaveTextContent(/^(?:Inserted|Insertado)$/);
    } finally {
      window.removeEventListener('kite:insert-prompt', listener);
    }
  });

  it('supports 2-pane vertical sideDockSplit with secondary tab switcher, divider drag + reset, and <=960px auto-collapse', async () => {
    localStorage.clear();
    const {
      resetDockScopeStoreForTest,
      getDockScopeState,
      ensureDockScopeTab,
    } = await import('./dock/dockScopeStore');
    resetDockScopeStoreForTest();

    const prevInnerWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { value: 1366, configurable: true, writable: true });

    try {
      ensureDockScopeTab('code', { id: 'diffs', kind: 'diffs' }, { activate: false });
      ensureDockScopeTab('code', { id: 'tasks', kind: 'tasks' }, { activate: false });

      render(
        <RightDock
          visible={true}
          onClose={vi.fn()}
          workspaceId="ws-split"
          scopeKey="code"
        />
      );

      // Initially tabbed (1 pane), split toggle is inside overflow menu and enabled because >=2 tabs and width > 960
      fireEvent.click(screen.getByTestId('dock-more-actions-btn'));
      const splitBtn = screen.getByTestId('side-dock-split-toggle');
      expect(splitBtn).not.toBeDisabled();
      expect(splitBtn).toHaveAttribute('aria-pressed', 'false');
      expect(screen.queryByTestId('side-dock-split-secondary')).toBeNull();

      // Enable split
      fireEvent.click(splitBtn);
      fireEvent.click(screen.getByTestId('dock-more-actions-btn'));
      expect(screen.getByTestId('side-dock-split-toggle')).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(screen.getByTestId('dock-more-actions-btn'));
      expect(screen.getByTestId('side-dock-split-primary')).toBeInTheDocument();
      expect(screen.getByTestId('side-dock-split-secondary')).toBeInTheDocument();
      expect(await screen.findByTestId('mock-subagent-inspector-view')).toBeInTheDocument();
      expect(await screen.findByTestId('mock-diffs-view')).toBeInTheDocument();

      // Switch secondary tab to Tasks via secondary picker
      const secondaryHeader = screen.getByRole('tablist', { name: 'Secondary split pane tabs' });
      const tasksBtn = secondaryHeader.querySelector('button[title="Tasks"]');
      expect(tasksBtn).not.toBeNull();
      fireEvent.click(tasksBtn!);
      expect(await screen.findByTestId('mock-tickets-view')).toBeInTheDocument();

      // Drag divider down -> updates ratio; double-click resets to 50%
      const divider = screen.getByTestId('side-dock-split-divider');
      fireEvent.pointerDown(divider, { button: 0, clientY: 250, pointerId: 1 });
      fireEvent.pointerMove(window, { clientY: 325 });
      fireEvent.pointerUp(window);
      expect(getDockScopeState('code').sideDockSplit.ratioPct).toBeGreaterThan(50);

      fireEvent.doubleClick(divider);
      expect(getDockScopeState('code').sideDockSplit.ratioPct).toBe(50);

      // Auto-collapses to tabbed at <=960px viewport width
      act(() => {
        Object.defineProperty(window, 'innerWidth', { value: 960, configurable: true, writable: true });
        window.dispatchEvent(new Event('resize'));
      });
      expect(screen.queryByTestId('side-dock-split-secondary')).toBeNull();
      fireEvent.click(screen.getByTestId('dock-more-actions-btn'));
      expect(screen.getByTestId('side-dock-split-toggle')).toBeDisabled();
    } finally {
      Object.defineProperty(window, 'innerWidth', {
        value: prevInnerWidth,
        configurable: true,
        writable: true,
      });
    }
  });

  it('uses layout-seeded dockRatioPct on non-default layouts, persists per-layout drag width, and resets on grip double-click', async () => {
    localStorage.clear();
    const { resetDockScopeStoreForTest } = await import('./dock/dockScopeStore');
    const {
      getLayoutResizeOverrides,
      resetLayoutPreferencesForTests,
    } = await import('../lib/templates/layoutPreferences');
    resetDockScopeStoreForTest();
    resetLayoutPreferencesForTests();

    const prevInnerWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { value: 1366, configurable: true, writable: true });

    try {
      render(
        <RightDock
          visible={true}
          onClose={vi.fn()}
          workspaceId="ws-seed"
          scopeKey="code"
          activeLayoutId="threads-inbox"
          seededDockRatioPct={40}
        />
      );

      // 40% of 1366 = 546px
      const aside = screen.getByTestId('app-browser-sidebar');
      expect(aside).toHaveStyle({ width: '546px' });

      // Drag left by 40px -> width increases by 40px to 586px and persists per-layoutId
      const grip = screen.getByLabelText('Resize side panel');
      fireEvent.pointerDown(grip, { button: 0, clientX: 820, pointerId: 2 });
      fireEvent.pointerMove(window, { clientX: 780 });
      fireEvent.pointerUp(window);

      expect(getLayoutResizeOverrides('threads-inbox').sideDockWidthPx).toBe(586);

      // Double-click resets override cleanly back to seeded width (546px)
      fireEvent.doubleClick(grip);
      expect(getLayoutResizeOverrides('threads-inbox').sideDockWidthPx).toBeUndefined();
      expect(screen.getByTestId('app-browser-sidebar')).toHaveStyle({ width: '546px' });
    } finally {
      Object.defineProperty(window, 'innerWidth', {
        value: prevInnerWidth,
        configurable: true,
        writable: true,
      });
    }
  });

  it('keeps Dock-capable installed mods in New tab -> Mods even when projected only to sidebar/status-bar and exposes Explorar mods...', async () => {
    localStorage.clear();
    const { registerInstalledMod, resetModRegistryForTests } = await import('../lib/mods/modRegistry');
    const { enableMod, resetRegionModsState, setModRegions } = await import('../lib/mods/modRuntime');
    const { OPEN_MARKETPLACE_EVENT } = await import('../lib/marketplaceNav');
    resetModRegistryForTests();
    resetRegionModsState();

    const marketplaceEvents: Array<{ pillar?: string; subTab?: string }> = [];
    const onOpenMarketplace = (ev: Event) => marketplaceEvents.push((ev as CustomEvent).detail ?? {});
    window.addEventListener(OPEN_MARKETPLACE_EVENT, onOpenMarketplace);

    try {
      act(() => {
        registerInstalledMod({
          schemaVersion: 2,
          id: 'workspace-pinboard',
          name: 'Workspace Pinboard',
          version: '1.0.0',
          description: 'Dock & sidebar pinboard',
          author: 'Kite Code',
          minKiteVersion: '0.1.0',
          category: 'workflow',
          runtimeKind: 'declarative',
          tags: ['notes'],
          iconName: 'notebook-pen',
          allowedRegions: ['right-dock', 'sidebar', 'status-bar'],
          defaultRegion: 'sidebar',
          dataSources: ['workspace'],
          widgets: [{ id: 'notes-row', kind: 'metric-row', label: 'Notes', dataKey: 'workspace.name' }],
        });
        enableMod('workspace-pinboard', 'sidebar');
        setModRegions('workspace-pinboard', ['sidebar']);
      });

      const onModAction = vi.fn();
      render(
        <RightDock
          visible={true}
          onClose={vi.fn()}
          workspaceId="ws-mods"
          onModAction={onModAction}
        />
      );

      fireEvent.click(screen.getByLabelText('New tab'));

      // Mod remains visible in New tab -> Mods despite being projected ONLY to sidebar!
      const pinboardItem = screen.getByRole('menuitem', { name: 'Workspace Pinboard' });
      expect(pinboardItem).toBeInTheDocument();

      // "Explore mods..." opens Gallery -> Mods -> Explore directly
      const exploreItem = screen.getByRole('menuitem', { name: /^(?:Explore mods…|Explorar mods…|Explore mods\.\.\.|Explorar mods\.\.\.)$/i });
      expect(exploreItem).toBeInTheDocument();
      fireEvent.click(exploreItem);

      expect(marketplaceEvents).toContainEqual({ pillar: 'mods', subTab: 'gallery' });
      expect(screen.queryByRole('menu', { name: 'New tab' })).toBeNull();
    } finally {
      window.removeEventListener(OPEN_MARKETPLACE_EVENT, onOpenMarketplace);
      resetModRegistryForTests();
      resetRegionModsState();
    }
  });

  it('ignores transient minimized/iconic viewport resizes and avoids width-gliding class on OS window resize', async () => {
    const prevInnerWidth = window.innerWidth;
    const prevInnerHeight = window.innerHeight;
    const setViewport = (w: number, h: number) => {
      Object.defineProperty(window, 'innerWidth', {
        value: w,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(window, 'innerHeight', {
        value: h,
        configurable: true,
        writable: true,
      });
    };

    try {
      localStorage.clear();
      const { resetDockScopeStoreForTest, setDockScopeWidth } = await import('./dock/dockScopeStore');
      resetDockScopeStoreForTest();
      setViewport(1366, 840);
      document.documentElement.setAttribute('data-window-state', 'focused');
      setDockScopeWidth('thread:stable-a', 600, 1366);
      setDockScopeWidth('thread:stable-b', 360, 960);

      const { rerender } = render(
        <RightDock
          visible={true}
          onClose={vi.fn()}
          workspaceId="ws-stable"
          selectedThreadId="stable-a"
          scopeKey="thread:stable-a"
        />
      );

      const aside = screen.getByTestId('app-browser-sidebar');
      expect(aside).toHaveStyle({ width: '600px' });
      expect(aside).not.toHaveClass('app-browser-sidebar--width-gliding');

      // Win32 iconic minimized viewport (160x28) must NOT shrink RightDock or animate it
      setViewport(160, 28);
      fireEvent(window, new Event('resize'));
      expect(aside).toHaveStyle({ width: '600px' });
      expect(aside).not.toHaveClass('app-browser-sidebar--width-gliding');

      // Intentional OS window resize clamps immediately without setting width-gliding animation class
      setViewport(960, 680);
      fireEvent(window, new Event('resize'));
      expect(aside).toHaveStyle({ width: '380px' });
      expect(aside).not.toHaveClass('app-browser-sidebar--width-gliding');

      // Switching between threads snaps width immediately without width-gliding animation
      rerender(
        <RightDock
          visible={true}
          onClose={vi.fn()}
          workspaceId="ws-stable"
          selectedThreadId="stable-b"
          scopeKey="thread:stable-b"
        />
      );
      expect(screen.getByTestId('app-browser-sidebar')).toHaveStyle({ width: '360px' });
      expect(screen.getByTestId('app-browser-sidebar')).not.toHaveClass('app-browser-sidebar--width-gliding');

      // Double-clicking grip inside the same thread smoothly glides to the clamped default width (380px at 960px viewport)
      fireEvent.doubleClick(screen.getByLabelText('Resize side panel'));
      expect(screen.getByTestId('app-browser-sidebar')).toHaveStyle({ width: '380px' });
      expect(screen.getByTestId('app-browser-sidebar')).toHaveClass('app-browser-sidebar--width-gliding');
    } finally {
      document.documentElement.removeAttribute('data-window-state');
      setViewport(prevInnerWidth, prevInnerHeight);
    }
  });

  it('dispatches kite:browser-drag-state, updates aside width via rAF without width glide on release, and toggles setBrowserDragPassthrough on splitter drag', async () => {
    const browserIpc = await import('../lib/ipc/browser');
    const passthroughSpy = vi
      .spyOn(browserIpc, 'setBrowserDragPassthrough')
      .mockResolvedValue({ ok: true, enabled: true, affected: 1 });

    const dragStates: boolean[] = [];
    const onDragState = (ev: Event) => {
      dragStates.push(Boolean((ev as CustomEvent<{ dragging?: boolean }>).detail?.dragging));
    };
    window.addEventListener('kite:browser-drag-state', onDragState);

    const prevInnerWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { value: 1366, configurable: true, writable: true });

    try {
      render(
        <RightDock
          visible={true}
          onClose={vi.fn()}
          workspaceId="ws-drag"
          scopeKey="code"
        />
      );

      const aside = screen.getByTestId('app-browser-sidebar');
      const grip = screen.getByLabelText('Resize side panel');

      fireEvent.pointerDown(grip, { button: 0, clientX: 820, pointerId: 3 });
      expect(passthroughSpy).toHaveBeenCalledWith(true);
      expect(dragStates).toEqual([true]);

      fireEvent.pointerMove(window, { clientX: 770 });
      await waitFor(() => expect(aside.style.width).toBe('490px'));

      fireEvent.pointerUp(window);
      expect(passthroughSpy).toHaveBeenLastCalledWith(false);
      expect(dragStates).toEqual([true, false]);
      expect(aside).toHaveStyle({ width: '490px' });
      expect(aside).not.toHaveClass('app-browser-sidebar--width-gliding');

      // Verify window blur mid-drag also cleans up drag passthrough safely.
      const dragBoundsSpy = vi.fn();
      window.addEventListener('kite:browser-drag-bounds', dragBoundsSpy);
      try {
        fireEvent.pointerDown(grip, { button: 0, clientX: 770, pointerId: 4 });
        fireEvent.pointerMove(window, { clientX: 720 });
        await waitFor(() => expect(dragBoundsSpy).toHaveBeenCalled());
        fireEvent.blur(window);
        expect(passthroughSpy).toHaveBeenLastCalledWith(false);
      } finally {
        window.removeEventListener('kite:browser-drag-bounds', dragBoundsSpy);
      }
    } finally {
      window.removeEventListener('kite:browser-drag-state', onDragState);
      passthroughSpy.mockRestore();
      Object.defineProperty(window, 'innerWidth', {
        value: prevInnerWidth,
        configurable: true,
        writable: true,
      });
    }
  });

  it('S5: updates split primary DOM flexBasis via rAF with kite:browser-drag-bounds and commits state before drag-end event', async () => {
    localStorage.clear();
    const {
      resetDockScopeStoreForTest,
      getDockScopeState,
      ensureDockScopeTab,
    } = await import('./dock/dockScopeStore');
    resetDockScopeStoreForTest();

    const prevInnerWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { value: 1366, configurable: true, writable: true });

    const dragBoundsSpy = vi.fn();
    let ratioAtDragEnd: number | null = null;
    let widthAtGripEnd: number | null = null;
    const onDragState = (ev: Event) => {
      const dragging = Boolean((ev as CustomEvent<{ dragging?: boolean }>).detail?.dragging);
      if (!dragging) {
        ratioAtDragEnd = getDockScopeState('code').sideDockSplit.ratioPct;
        widthAtGripEnd = Math.round((getDockScopeState('code').widthRatio ?? 0) * 1366);
      }
    };
    window.addEventListener('kite:browser-drag-bounds', dragBoundsSpy);
    window.addEventListener('kite:browser-drag-state', onDragState);

    try {
      ensureDockScopeTab('code', { id: 'diffs', kind: 'diffs' }, { activate: false });

      render(
        <RightDock
          visible={true}
          onClose={vi.fn()}
          workspaceId="ws-s5-dock"
          scopeKey="code"
        />
      );

      // 1. Horizontal grip drag commits width BEFORE dispatching dragging: false
      const grip = screen.getByLabelText('Resize side panel');
      fireEvent.pointerDown(grip, { button: 0, clientX: 820, pointerId: 10 });
      fireEvent.pointerMove(window, { clientX: 740 });
      fireEvent.pointerUp(window);
      expect(widthAtGripEnd).toBe(520);

      // 2. Vertical split divider drag updates primary DOM flexBasis in rAF + dispatches browser-drag-bounds without premature store commit
      fireEvent.click(screen.getByTestId('dock-more-actions-btn'));
      fireEvent.click(screen.getByTestId('side-dock-split-toggle'));
      const primaryPane = screen.getByTestId('side-dock-split-primary');
      const divider = screen.getByTestId('side-dock-split-divider');
      dragBoundsSpy.mockClear();

      fireEvent.pointerDown(divider, { button: 0, clientY: 250, pointerId: 11 });
      fireEvent.pointerMove(window, { clientY: 325 });
      await waitFor(() => {
        expect(dragBoundsSpy).toHaveBeenCalled();
        expect(Number.parseInt(primaryPane.style.flexBasis, 10)).toBeGreaterThan(50);
      });
      // Store ratio is committed once on pointerup, not mid-drag
      expect(getDockScopeState('code').sideDockSplit.ratioPct).toBe(50);

      fireEvent.pointerUp(window);
      expect(ratioAtDragEnd).toBeGreaterThan(50);
      expect(getDockScopeState('code').sideDockSplit.ratioPct).toBe(ratioAtDragEnd);
    } finally {
      window.removeEventListener('kite:browser-drag-bounds', dragBoundsSpy);
      window.removeEventListener('kite:browser-drag-state', onDragState);
      Object.defineProperty(window, 'innerWidth', {
        value: prevInnerWidth,
        configurable: true,
        writable: true,
      });
    }
  });

  it('defers inherited --app-browser-width updates until drag release and skips tab scrollIntoView when tabs do not overflow', async () => {
    localStorage.clear();
    const { resetDockScopeStoreForTest, setDockScopeWidth } = await import('./dock/dockScopeStore');
    resetDockScopeStoreForTest();

    const prevInnerWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { value: 1366, configurable: true, writable: true });

    const scrollIntoViewSpy = vi.fn();
    const origScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoViewSpy;

    const resizeCallbacks: ResizeObserverCallback[] = [];
    const OrigRO = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class MockRO {
      constructor(cb: ResizeObserverCallback) {
        resizeCallbacks.push(cb);
      }
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    } as unknown as typeof ResizeObserver;

    try {
      setDockScopeWidth('code', 440, 1366);
      render(
        <RightDock
          visible={true}
          onClose={vi.fn()}
          workspaceId="ws-hotpath"
          scopeKey="code"
        />
      );

      const aside = screen.getByTestId('app-browser-sidebar');
      const grip = screen.getByLabelText('Resize side panel');
      const tablist = screen.getByRole('tablist', { name: 'Sidebar tabs' });

      // Simulate non-overflowing tablist (scrollWidth === clientWidth)
      Object.defineProperty(tablist, 'scrollWidth', { value: 200, configurable: true });
      Object.defineProperty(tablist, 'clientWidth', { value: 400, configurable: true });

      scrollIntoViewSpy.mockClear();
      act(() => {
        for (const cb of resizeCallbacks) cb([], {} as ResizeObserver);
      });
      expect(scrollIntoViewSpy).not.toHaveBeenCalled();

      // During active drag: inline width/minWidth update live, while --app-browser-width stays deferred until release
      expect(aside.style.getPropertyValue('--app-browser-width')).toBe('440px');
      fireEvent.pointerDown(grip, { button: 0, clientX: 820, pointerId: 21 });
      fireEvent.pointerMove(window, { clientX: 720 });
      await waitFor(() => expect(aside.style.width).toBe('540px'));
      expect(aside.style.minWidth).toBe('540px');
      expect(aside.style.getPropertyValue('--app-browser-width')).toBe('440px');

      // On pointerup: --app-browser-width settles to final width for future open/close transitions
      fireEvent.pointerUp(window);
      expect(aside.style.getPropertyValue('--app-browser-width')).toBe('540px');
    } finally {
      Element.prototype.scrollIntoView = origScrollIntoView;
      globalThis.ResizeObserver = OrigRO;
      Object.defineProperty(window, 'innerWidth', {
        value: prevInnerWidth,
        configurable: true,
        writable: true,
      });
    }
  });

  it('reads cached left sidebar width without DOM getComputedStyle during render and uses GPU transform/opacity on open without width:0 reflow', async () => {
    const {
      publishVisibleLeftSidebarWidth,
      resetSidebarWidthCacheForTest,
    } = await import('./sidebar/sidebarWidthCache');
    const getComputedStyleSpy = vi.spyOn(window, 'getComputedStyle');
    const prevInnerWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { value: 1366, configurable: true, writable: true });

    try {
      publishVisibleLeftSidebarWidth(252);
      getComputedStyleSpy.mockClear();

      const { rerender } = render(
        <RightDock
          visible={false}
          onClose={vi.fn()}
          workspaceId="ws-gpu"
          selectedThreadId="gpu-1"
          scopeKey="thread:gpu-1"
        />
      );

      rerender(
        <RightDock
          visible={true}
          onClose={vi.fn()}
          workspaceId="ws-gpu"
          selectedThreadId="gpu-1"
          scopeKey="thread:gpu-1"
        />
      );

      const aside = screen.getByTestId('app-browser-sidebar');
      expect(aside).toHaveAttribute('data-dock-motion', 'entering');
      expect(aside).toHaveClass('app-browser-sidebar--transitioning');
      expect(aside).not.toHaveClass('app-browser-sidebar--width-gliding');
      // Width is snapped to target immediately (zero width: 0px -> target layout thrash)
      expect(aside.style.width).not.toBe('0px');
      expect(aside.style.transform).toBe('translate3d(24px, 0, 0)');
      expect(aside.style.opacity).toBe('0');
      expect(getComputedStyleSpy).not.toHaveBeenCalled();
    } finally {
      resetSidebarWidthCacheForTest();
      getComputedStyleSpy.mockRestore();
      Object.defineProperty(window, 'innerWidth', {
        value: prevInnerWidth,
        configurable: true,
        writable: true,
      });
    }
  });
});

