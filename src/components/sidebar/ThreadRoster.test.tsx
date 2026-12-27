import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAppLocaleForTests, setAppLocale } from '../../lib/i18n';
import { searchChatThreads } from '../../lib/ipc/chat';
import { setActiveSubagentInspection } from '../../lib/subagentNav';

vi.mock('../../lib/ipc/chat', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/ipc/chat')>();
  return {
    ...actual,
    searchChatThreads: vi.fn().mockResolvedValue({ query: '', matches: [] }),
  };
});

const mockUseRemoteNodes = vi.fn((): { nodes: unknown[]; connectedNodes: unknown[] } => ({
  nodes: [],
  connectedNodes: [],
}));
const mockUseAllRemoteThreads = vi.fn((_nodes?: unknown[]): unknown[] => []);
const mockPrefetchThread = vi.fn();
const mockOpenRemoteThread = vi.fn();
const mockOpenRemoteWorkspace = vi.fn();

vi.mock('../../hooks/useRemoteNodes', () => ({
  useRemoteNodes: () => mockUseRemoteNodes(),
}));

vi.mock('../../lib/remote/remoteNodeStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/remote/remoteNodeStore')>();
  return {
    ...actual,
    useAllRemoteThreads: (nodes: unknown[]) => mockUseAllRemoteThreads(nodes),
    useAllRemoteThreadSummaries: (nodes: unknown[]) => mockUseAllRemoteThreads(nodes),
    remoteNodeStore: {
      ...actual.remoteNodeStore,
      prefetchThread: (...args: unknown[]) => mockPrefetchThread(...args),
    },
  };
});

vi.mock('../../lib/remoteNodeNav', () => ({
  openRemoteThread: (...args: unknown[]) => mockOpenRemoteThread(...args),
  openRemoteWorkspace: (...args: unknown[]) => mockOpenRemoteWorkspace(...args),
}));
import {
  THREAD_GRID_CHANGED_EVENT,
  THREAD_SPLIT_ACTION_EVENT,
  clearPendingThreadSplit,
  type ThreadSplitActionDetail,
} from '../../lib/threadSplitNav';
import { ThreadRoster } from './ThreadRoster';
import { THREAD_MANUAL_ORDER_STORAGE_KEY } from './threadOrderPrefs';
import type { ChatThreadSummary, ContextMenuState } from './types';
import type { Workspace } from '../../types';

type RosterThread = ChatThreadSummary & {
  sideChat?: boolean;
  snoozedUntil?: number | null;
};

const workspace: Workspace = {
  id: 'ws',
  displayName: 'Kite',
  createdAtUnixMs: 1,
  lastOpenedAtUnixMs: 1,
  pinned: false,
  available: true,
};

function thread(partial: Partial<RosterThread> & Pick<RosterThread, 'id' | 'title'>): RosterThread {
  return {
    status: 'idle',
    ...partial,
  };
}

describe('ThreadRoster live shelves', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
    vi.mocked(searchChatThreads).mockReset().mockResolvedValue({ query: '', matches: [] });
    window.localStorage.removeItem(THREAD_MANUAL_ORDER_STORAGE_KEY);
  });

  afterEach(() => {
    cleanup();
    resetAppLocaleForTests();
  });
  it('hides side chats, keeps search and New thread, and does not mark an empty catalog as failed', () => {
    render(
      <ThreadRoster
        threads={[
          thread({ id: 'main', title: 'Main', workspaceId: 'ws' }),
          thread({ id: 'side', title: 'Side note', workspaceId: 'ws', sideChat: true }),
          thread({ id: 'broken', title: 'Broken', status: 'error' }),
          thread({ id: 'idle', title: 'Idle thread', status: 'idle', workspaceId: 'ws' }),
        ]}
        workspaces={[workspace]}
        selectedThreadId="main"
        onNewChatInWorkspace={() => undefined}
      />,
    );

    expect(screen.getByPlaceholderText('Search threads…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New thread in Kite' })).toBeInTheDocument();
    expect(screen.getByText('Main')).toBeInTheDocument();
    expect(screen.queryByText('Side note')).not.toBeInTheDocument();
    expect(screen.getByText('Failed')).toBeInTheDocument();
    expect(document.querySelectorAll('.chat-thread-row__dot--failed')).toHaveLength(1);
    expect(screen.getByText('Idle thread')).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('Search threads…'), { target: { value: 'broken' } });
    expect(screen.queryByText('Main')).not.toBeInTheDocument();
    expect(screen.queryByText('Side note')).not.toBeInTheDocument();
    expect(screen.getByText('Broken')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New thread in Kite' })).toBeInTheDocument();
  });

  it('asks for a new thread in that workspace from the workspace plus button', () => {
    const onNewChatInWorkspace = vi.fn();
    render(
      <ThreadRoster
        threads={[thread({ id: 'main', title: 'Main', workspaceId: 'ws' })]}
        workspaces={[workspace]}
        selectedThreadId="main"
        onNewChatInWorkspace={onNewChatInWorkspace}
      />,
    );

    const workspaceNewBtn = screen.getByRole('button', { name: 'New thread in Kite' });
    expect(workspaceNewBtn.querySelector('svg.lucide-plus')).toBeInTheDocument();
    expect(workspaceNewBtn.querySelector('svg.lucide-square-pen')).toBeNull();
    fireEvent.click(workspaceNewBtn);

    expect(onNewChatInWorkspace).toHaveBeenCalledTimes(1);
    expect(onNewChatInWorkspace).toHaveBeenCalledWith('ws');
  });

  it('keeps running and waiting threads inside their project without a separate Working shelf and renders status indicator inline', () => {
    const running = thread({
      id: 'busy',
      title: 'Busy',
      status: 'running',
      workspaceId: 'ws',
      lastTurnAtUnixMs: 200,
      updatedAtUnixMs: 200,
    });
    const waiting = thread({
      id: 'wait',
      title: 'Needs approval chat',
      status: 'waiting',
      workspaceId: 'ws',
      lastTurnAtUnixMs: 150,
      updatedAtUnixMs: 150,
    });
    const pinned = thread({
      id: 'pin',
      title: 'Pinned busy',
      status: 'running',
      pinned: true,
      workspaceId: 'ws',
      lastTurnAtUnixMs: 100,
      updatedAtUnixMs: 100,
    });
    const view = render(
      <ThreadRoster threads={[running, waiting, pinned]} workspaces={[workspace]} selectedThreadId={null} />,
    );

    expect(screen.queryByRole('region', { name: 'Working threads' })).not.toBeInTheDocument();
    const kiteRegion = screen.getByRole('region', { name: 'Kite threads' });
    expect(within(kiteRegion).getByText('Busy')).toBeInTheDocument();
    expect(within(kiteRegion).getByText('Needs approval chat')).toBeInTheDocument();
    expect(
      kiteRegion.querySelectorAll('[data-testid="agent-status-indicator"][data-status="running"]'),
    ).toHaveLength(1);
    expect(within(kiteRegion).queryByText('Pinned busy')).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Pinned threads' }).textContent).toContain('Pinned busy');
    expect(screen.getAllByText('Busy')).toHaveLength(1);

    view.rerender(
      <ThreadRoster
        threads={[{ ...running, status: 'idle' }, waiting, pinned]}
        workspaces={[workspace]}
        selectedThreadId={null}
      />,
    );
    expect(screen.queryByRole('region', { name: 'Working threads' })).not.toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Kite threads' })).getByText('Busy')).toBeInTheDocument();
  });

  it('caps each project at 6 threads when collapsed, expands independently, and auto-reveals on search or hidden selection', () => {
    const wsOther: Workspace = {
      id: 'ws-other',
      displayName: 'OtherRepo',
      createdAtUnixMs: 2,
      lastOpenedAtUnixMs: 2,
      pinned: false,
      available: true,
    };
    const wsSmall: Workspace = {
      id: 'ws-small',
      displayName: 'SmallRepo',
      createdAtUnixMs: 3,
      lastOpenedAtUnixMs: 3,
      pinned: false,
      available: true,
    };

    const kiteThreads = Array.from({ length: 8 }, (_, idx) =>
      thread({
        id: `k-${idx + 1}`,
        title: `Kite Chat ${idx + 1}`,
        workspaceId: 'ws',
        lastTurnAtUnixMs: (idx + 1) * 100,
        updatedAtUnixMs: (idx + 1) * 100,
      }),
    );
    const otherThreads = Array.from({ length: 7 }, (_, idx) =>
      thread({
        id: `o-${idx + 1}`,
        title: `Other Chat ${idx + 1}`,
        workspaceId: 'ws-other',
        lastTurnAtUnixMs: (idx + 1) * 100,
        updatedAtUnixMs: (idx + 1) * 100,
      }),
    );
    const smallThreads = Array.from({ length: 6 }, (_, idx) =>
      thread({
        id: `s-${idx + 1}`,
        title: `Small Chat ${idx + 1}`,
        workspaceId: 'ws-small',
        lastTurnAtUnixMs: (idx + 1) * 100,
        updatedAtUnixMs: (idx + 1) * 100,
      }),
    );

    const allThreads = [...kiteThreads, ...otherThreads, ...smallThreads];
    const view = render(
      <ThreadRoster
        threads={allThreads}
        workspaces={[workspace, wsOther, wsSmall]}
        selectedThreadId="k-8"
      />,
    );

    const kiteRegion = screen.getByRole('region', { name: 'Kite threads' });
    const otherRegion = screen.getByRole('region', { name: 'OtherRepo threads' });
    const smallRegion = screen.getByRole('region', { name: 'SmallRepo threads' });

    // Shows the 6 newest threads per project by default
    expect(within(kiteRegion).getByText('Kite Chat 8')).toBeInTheDocument();
    expect(within(kiteRegion).getByText('Kite Chat 3')).toBeInTheDocument();
    expect(within(kiteRegion).queryByText('Kite Chat 2')).not.toBeInTheDocument();
    expect(within(kiteRegion).queryByText('Kite Chat 1')).not.toBeInTheDocument();
    expect(within(kiteRegion).getByRole('button', { name: '+2 more' })).toBeInTheDocument();

    expect(within(otherRegion).getByText('Other Chat 7')).toBeInTheDocument();
    expect(within(otherRegion).queryByText('Other Chat 1')).not.toBeInTheDocument();
    expect(within(otherRegion).getByRole('button', { name: '+1 more' })).toBeInTheDocument();

    // Small project (<= 6) has no overflow toggle
    expect(within(smallRegion).getByText('Small Chat 1')).toBeInTheDocument();
    expect(within(smallRegion).queryByRole('button', { name: /more|Show less/ })).not.toBeInTheDocument();

    // Expanding Kite shows all 8 without expanding OtherRepo
    fireEvent.click(within(kiteRegion).getByRole('button', { name: '+2 more' }));
    expect(within(kiteRegion).getByText('Kite Chat 1')).toBeInTheDocument();
    expect(within(kiteRegion).getByRole('button', { name: 'Show less' })).toBeInTheDocument();
    expect(within(otherRegion).queryByText('Other Chat 1')).not.toBeInTheDocument();

    // Collapsing Kite returns to 6
    fireEvent.click(within(kiteRegion).getByRole('button', { name: 'Show less' }));
    expect(within(kiteRegion).queryByText('Kite Chat 1')).not.toBeInTheDocument();

    // Active search reveals older hidden matches
    fireEvent.change(screen.getByPlaceholderText('Search threads…'), { target: { value: 'Kite Chat 1' } });
    expect(within(kiteRegion).getByText('Kite Chat 1')).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('Search threads…'), { target: { value: '' } });
    expect(within(kiteRegion).queryByText('Kite Chat 1')).not.toBeInTheDocument();

    // Selecting a thread outside the top 6 auto-expands that project
    view.rerender(
      <ThreadRoster
        threads={allThreads}
        workspaces={[workspace, wsOther, wsSmall]}
        selectedThreadId="k-1"
      />,
    );
    expect(within(screen.getByRole('region', { name: 'Kite threads' })).getByText('Kite Chat 1')).toBeInTheDocument();
  });

  it('orders threads newest-first and keeps two concurrent working threads in stable order despite updatedAtUnixMs ticks', () => {
    const tOld = thread({
      id: 't-old',
      title: 'Oldest Idle',
      workspaceId: 'ws',
      status: 'idle',
      updatedAtUnixMs: 100,
    });
    const tWorkA = thread({
      id: 't-work-a',
      title: 'Working Alpha',
      workspaceId: 'ws',
      status: 'running',
      updatedAtUnixMs: 300,
    });
    const tWorkB = thread({
      id: 't-work-b',
      title: 'Working Beta',
      workspaceId: 'ws',
      status: 'running',
      updatedAtUnixMs: 500,
    });

    const rowTitlesInKite = () =>
      Array.from(
        screen.getByRole('region', { name: 'Kite threads' }).querySelectorAll('.chat-thread-row__title'),
      ).map((el) => el.textContent);

    const view = render(
      <ThreadRoster threads={[tOld, tWorkA, tWorkB]} workspaces={[workspace]} selectedThreadId={null} />,
    );

    expect(rowTitlesInKite()).toEqual(['Working Beta', 'Working Alpha', 'Oldest Idle']);

    // Simulate Working Alpha emitting a streaming touch() update with a newer updatedAtUnixMs while both remain running
    view.rerender(
      <ThreadRoster
        threads={[tOld, { ...tWorkA, updatedAtUnixMs: 9_999 }, tWorkB]}
        workspaces={[workspace]}
        selectedThreadId={null}
      />,
    );

    expect(rowTitlesInKite()).toEqual(['Working Beta', 'Working Alpha', 'Oldest Idle']);
  });

  it('parks a snoozed thread on the Snoozed shelf', () => {
    render(
      <ThreadRoster
        threads={[
          thread({
            id: 'later',
            title: 'Later',
            workspaceId: 'ws',
            snoozedUntil: Date.now() + 60_000,
          }),
        ]}
        workspaces={[workspace]}
      />,
    );
    expect(within(screen.getByRole('region', { name: 'Snoozed threads' })).getByText('Later')).toBeInTheDocument();
    expect(screen.getAllByText('Later')).toHaveLength(1);
  });

  it('offers Regenerate title only for the selected thread and disables it while pending', () => {
    const onRegenerateTitle = vi.fn();
    const threads = [
      thread({ id: 'main', title: 'Main' }),
      thread({ id: 'other', title: 'Other' }),
    ];
    const view = render(
      <ThreadRoster
        threads={threads}
        selectedThreadId="main"
        onRegenerateTitle={onRegenerateTitle}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Settled/i }));
    const button = screen.getByRole('button', { name: 'Regenerate title' });
    expect(screen.getAllByRole('button', { name: 'Regenerate title' })).toHaveLength(1);
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(onRegenerateTitle).toHaveBeenCalledTimes(1);
    expect(onRegenerateTitle).toHaveBeenCalledWith('main');

    onRegenerateTitle.mockClear();
    view.rerender(
      <ThreadRoster
        threads={threads}
        selectedThreadId="main"
        onRegenerateTitle={onRegenerateTitle}
        titlePending
      />,
    );
    expect(screen.getByRole('button', { name: 'Regenerate title' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate title' }));
    expect(onRegenerateTitle).not.toHaveBeenCalled();
  });

  it('does not render Regenerate title when the handler is missing', () => {
    render(
      <ThreadRoster
        threads={[thread({ id: 'main', title: 'Main' })]}
        selectedThreadId="main"
      />,
    );
    expect(screen.queryByRole('button', { name: 'Regenerate title' })).not.toBeInTheDocument();
  });

  it('tracks per-thread regeneratingThreadIds, shows manual-lock cue, supports context-menu regenerate on any thread, and applies shimmer class', () => {
    const onRegenerateTitle = vi.fn();
    const onOpenMenu = vi.fn();
    const threads = [
      thread({ id: 'main', title: 'Main', titleOrigin: 'user' }),
      thread({ id: 'other', title: 'Other', titleOrigin: 'llm' }),
    ];
    const view = render(
      <ThreadRoster
        threads={threads}
        selectedThreadId="main"
        onRegenerateTitle={onRegenerateTitle}
        onOpenMenu={onOpenMenu}
        regeneratingThreadIds={new Set(['other'])}
        recentlyUpdatedTitleIds={new Set(['main'])}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Settled/i }));

    const inlineBtn = screen.getByRole('button', { name: 'Regenerate title' });
    expect(inlineBtn).toBeEnabled();
    expect(inlineBtn).toHaveAttribute('title', 'Regenerate title (manual title is pinned)');
    expect(inlineBtn.querySelector('svg')).not.toHaveClass('animate-spin');

    const mainTitleEl = screen.getByText('Main');
    expect(mainTitleEl).toHaveClass('chat-thread-row__title--updated');

    // Context menu on non-selected thread ('other') has Regenerate title disabled while 'other' is regenerating
    const otherSelectBtn = screen.getByRole('button', { name: /^Other,/ });
    fireEvent.contextMenu(otherSelectBtn, { clientX: 50, clientY: 60 });
    expect(onOpenMenu).toHaveBeenCalledTimes(1);
    const otherItems = onOpenMenu.mock.calls[0][0].sections.flat();
    const otherRegen = otherItems.find((i: any) => i.id === 'regenerate-title');
    expect(otherRegen).toBeDefined();
    expect(otherRegen.disabled).toBe(true);

    // Context menu on 'main' shows manual-lock detail and allows regenerating
    onOpenMenu.mockClear();
    const mainSelectBtn = screen.getByRole('button', { name: /^Main,/ });
    fireEvent.contextMenu(mainSelectBtn, { clientX: 50, clientY: 60 });
    const mainItems = onOpenMenu.mock.calls[0][0].sections.flat();
    const mainRegen = mainItems.find((i: any) => i.id === 'regenerate-title');
    expect(mainRegen).toBeDefined();
    expect(mainRegen.disabled).toBe(false);
    expect(mainRegen.detail).toBe('Manual title is pinned');
    mainRegen.action();
    expect(onRegenerateTitle).toHaveBeenCalledWith('main');

    // Rerender with 'main' regenerating -> inline button disabled and spinning
    view.rerender(
      <ThreadRoster
        threads={threads}
        selectedThreadId="main"
        onRegenerateTitle={onRegenerateTitle}
        onOpenMenu={onOpenMenu}
        regeneratingThreadIds={new Set(['main'])}
      />,
    );
    const spinningBtn = screen.getByRole('button', { name: 'Regenerate title' });
    expect(spinningBtn).toBeDisabled();
    expect(spinningBtn.querySelector('svg')).toHaveClass('animate-spin');
  });

  it('undoes pin and archive from the toast and from Ctrl+Z or Cmd+Z', () => {
    const onPin = vi.fn();
    const onArchive = vi.fn();
    const onRestore = vi.fn();
    const view = render(
      <ThreadRoster
        threads={[thread({ id: 'main', title: 'Main' })]}
        onTogglePinThread={onPin}
        onDeleteThread={onArchive}
        onRestoreThread={onRestore}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Settled/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Pin Main' }));
    expect(onPin).toHaveBeenCalledWith('main', true);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(onPin).toHaveBeenLastCalledWith('main', false);
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();

    view.rerender(
      <ThreadRoster
        threads={[thread({ id: 'main', title: 'Main', pinned: true })]}
        onTogglePinThread={onPin}
        onDeleteThread={onArchive}
        onRestoreThread={onRestore}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Unpin Main' }));
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(onPin).toHaveBeenLastCalledWith('main', true);

    view.rerender(
      <ThreadRoster
        threads={[thread({ id: 'main', title: 'Main' })]}
        onTogglePinThread={onPin}
        onDeleteThread={onArchive}
        onRestoreThread={onRestore}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Archive Main' }));
    expect(onArchive).toHaveBeenCalledWith('main');
    fireEvent.keyDown(window, { key: 'Z', metaKey: true });
    expect(onRestore).toHaveBeenCalledWith('main');
  });

  it('does not treat Ctrl+Shift+Z as undo', () => {
    const onPin = vi.fn();
    render(
      <ThreadRoster
        threads={[thread({ id: 'main', title: 'Main' })]}
        onTogglePinThread={onPin}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Settled/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Pin Main' }));
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true, shiftKey: true });
    expect(onPin).toHaveBeenCalledTimes(1);
  });

  it('calls onArchiveThread when provided and exposes delete chat in context menu', () => {
    const onArchive = vi.fn();
    const onDelete = vi.fn();
    const onOpenMenu = vi.fn();
    render(
      <ThreadRoster
        threads={[thread({ id: 'th-1', title: 'Feature Alpha' })]}
        onArchiveThread={onArchive}
        onDeleteThread={onDelete}
        onOpenMenu={onOpenMenu}
        archivedCount={5}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Settled/i }));

    // Clicking archive hover button calls onArchive
    fireEvent.click(screen.getByRole('button', { name: 'Archive Feature Alpha' }));
    expect(onArchive).toHaveBeenCalledWith('th-1');

    // Context menu opens with both Archive and Delete actions
    const selectBtn = screen.getByRole('button', { name: /^Feature Alpha,/ });
    fireEvent.contextMenu(selectBtn, { clientX: 100, clientY: 200 });
    expect(onOpenMenu).toHaveBeenCalled();
    const menuState = onOpenMenu.mock.calls[0][0];
    const allItems = menuState.sections.flat();
    const archiveItem = allItems.find((i: any) => i.id === 'archive');
    const deleteItem = allItems.find((i: any) => i.id === 'delete');
    expect(archiveItem).toBeDefined();
    expect(deleteItem).toBeDefined();
    expect(deleteItem.role).toBe('destructive');

    // Executing delete action calls onDeleteThread
    deleteItem.action();
    expect(onDelete).toHaveBeenCalledWith('th-1');

    // Archived count badge is shown
    expect(screen.getByRole('button', { name: /Archived threads, 5 archived/ })).toBeInTheDocument();
  });

  it('nests active and approval-needing sideChat children under parent with rollup and 1-click dock nav, hiding settled children', () => {
    const onSelect = vi.fn();
    const dockEvents: CustomEvent[] = [];
    const listener = (ev: Event) => dockEvents.push(ev as CustomEvent);
    window.addEventListener('kite:open-right-dock-subagent', listener);
    try {
      render(
        <ThreadRoster
          threads={[
            thread({ id: 'parent-1', title: 'Main Orchestrator', status: 'idle', isSettled: true }),
            thread({
              id: 'child-run',
              title: 'Inspector Worker',
              subagentRole: 'Codebase Scout',
              provider: 'grok',
              status: 'running',
              parentThreadId: 'parent-1',
              startedByAgent: true,
              sideChat: true,
            }),
            thread({
              id: 'child-apr',
              title: 'Approval Child',
              subagentRole: 'Permission Check',
              provider: 'codex',
              status: 'idle',
              parentThreadId: 'parent-1',
              startedByAgent: false,
              sideChat: true,
              pendingApproval: { requestId: 'apr-99' },
            }),
            thread({
              id: 'child-settled',
              title: 'Finished Subagent',
              subagentRole: 'Done Worker',
              provider: 'grok',
              status: 'idle',
              parentThreadId: 'parent-1',
              startedByAgent: true,
              sideChat: true,
            }),
          ]}
          selectedThreadId="other-thread"
          onSelectThread={onSelect}
        />,
      );

      // Top-level settled child stays hidden; active children nest under parent with approval rollup
      expect(screen.queryByText('Finished Subagent')).not.toBeInTheDocument();
      expect(screen.queryByText('Done Worker')).not.toBeInTheDocument();

      const parentRow = screen.getByRole('button', { name: /Main Orchestrator, Needs approval/i });
      expect(parentRow).toBeInTheDocument();

      // Active children start collapsed by default while keeping the count badge & toggle pill
      expect(screen.queryByRole('button', { name: 'Permission Check, Needs approval' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Codebase Scout, Running' })).not.toBeInTheDocument();
      const expandBtn = screen.getByRole('button', { name: 'Expand subagents for Main Orchestrator' });
      expect(expandBtn).toHaveAttribute('aria-expanded', 'false');
      expect(expandBtn).toHaveTextContent('2');

      fireEvent.click(expandBtn);
      const childAprBtn = screen.getByRole('button', { name: 'Permission Check, Needs approval' });
      const childRunBtn = screen.getByRole('button', { name: 'Codebase Scout, Running' });
      expect(childAprBtn).toBeInTheDocument();
      expect(childRunBtn).toBeInTheDocument();

      fireEvent.click(childRunBtn);
      expect(onSelect).toHaveBeenCalledWith('parent-1');
      expect(dockEvents).toHaveLength(1);
      expect(dockEvents[0].detail).toMatchObject({
        threadId: 'parent-1',
        childThreadId: 'child-run',
        mode: 'subagent',
      });
    } finally {
      window.removeEventListener('kite:open-right-dock-subagent', listener);
    }
  });

  it('auto-expands a collapsed workspace folder when a thread is assigned to it', () => {
    const view = render(
      <ThreadRoster
        threads={[thread({ id: 'draft-1', title: 'Draft Thread', workspaceId: null })]}
        workspaces={[workspace]}
        selectedThreadId="draft-1"
      />
    );

    // Collapse Kite workspace folder
    const kiteToggle = screen.getByRole('button', { name: 'Kite' });
    fireEvent.click(kiteToggle);
    expect(screen.queryByText('No threads yet')).not.toBeInTheDocument();

    // Assigning draft-1 to Kite expands the Kite folder and moves the row under Kite
    view.rerender(
      <ThreadRoster
        threads={[thread({ id: 'draft-1', title: 'Draft Thread', workspaceId: 'ws' })]}
        workspaces={[workspace]}
        selectedThreadId="draft-1"
      />
    );
    expect(screen.getByText('Draft Thread')).toBeInTheDocument();

    // Explicit kite:thread-workspace-assigned also expands even if user re-collapsed first
    fireEvent.click(screen.getByRole('button', { name: 'Kite' }));
    expect(screen.queryByText('Draft Thread')).not.toBeInTheDocument();
    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:thread-workspace-assigned', {
          detail: { threadId: 'draft-1', workspaceId: 'ws' },
        })
      );
    });
    expect(screen.getByText('Draft Thread')).toBeInTheDocument();
  });

  it('surfaces native activeSubagents with orbital spinner, caps visible rows to 3 with +N more, syncs inspected highlight, and passes subagentId', () => {
    setActiveSubagentInspection(null);
    const dockEvents: CustomEvent[] = [];
    const listener = (ev: Event) => dockEvents.push(ev as CustomEvent);
    window.addEventListener('kite:open-right-dock-subagent', listener);
    try {
      render(
        <ThreadRoster
          threads={[
            thread({
              id: 'parent-native',
              title: 'Orchestrator Thread',
              status: 'running',
              activeSubagents: [
                { subagentId: 'sub-a', role: 'Backend Engineer', provider: 'antigravity', status: 'running' },
                { subagentId: 'sub-b', role: 'Frontend Engineer', provider: 'antigravity', status: 'running' },
                { subagentId: 'sub-c', role: 'Subagent', provider: 'grok', status: 'running', prompt: 'Check API schemas' },
                { subagentId: 'sub-d', role: 'Verifier', provider: 'claude', status: 'running', swarmId: 'swarm-1' },
                { subagentId: 'sub-e', role: 'Docs Writer', provider: 'codex', status: 'waiting' },
              ],
            }),
          ]}
          selectedThreadId="parent-native"
        />,
      );

      // Starts collapsed by default with count badge intact; expand on demand.
      expect(screen.queryByRole('button', { name: 'Docs Writer, Blocked' })).not.toBeInTheDocument();
      const expandNative = screen.getByRole('button', { name: 'Expand subagents for Orchestrator Thread' });
      expect(expandNative).toHaveAttribute('aria-expanded', 'false');
      expect(expandNative).toHaveTextContent('5');
      fireEvent.click(expandNative);

      // Priority sorts waiting ('Docs Writer') first, then 2 running items, capping at 3.
      expect(screen.getByRole('button', { name: 'Docs Writer, Blocked' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Backend Engineer, Running' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Frontend Engineer, Running' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Check API schemas, Running' })).not.toBeInTheDocument();

      // Active running indicator renders on active rows without literal "Running" text clutter.
      expect(
        document.querySelectorAll('[data-testid="agent-status-indicator"][data-status="running"]').length
      ).toBeGreaterThanOrEqual(2);
      expect(screen.queryByText('Running')).not.toBeInTheDocument();

      // Expand +2 more to reveal Check API schemas & Verifier.
      fireEvent.click(screen.getByRole('button', { name: '+2 more' }));
      const schemaBtn = screen.getByRole('button', { name: 'Check API schemas, Running' });
      expect(schemaBtn).toBeInTheDocument();

      // Clicking passes subagentId and highlights the inspected child row.
      fireEvent.click(schemaBtn);
      expect(dockEvents).toHaveLength(1);
      expect(dockEvents[0].detail).toMatchObject({
        threadId: 'parent-native',
        subagentId: 'sub-c',
        mode: 'subagent',
      });
      expect(schemaBtn.className).toContain('chat-thread-child-row--inspected');

      // Clicking a swarm worker with a subagentId inspects that worker in subagent mode.
      fireEvent.click(screen.getByRole('button', { name: 'Verifier, Running' }));
      expect(dockEvents).toHaveLength(2);
      expect(dockEvents[1].detail).toMatchObject({
        threadId: 'parent-native',
        subagentId: 'sub-d',
        swarmId: 'swarm-1',
        mode: 'subagent',
      });

      // Collapse entire child group via persistent chevron toggle.
      fireEvent.click(screen.getByRole('button', { name: 'Collapse subagents for Orchestrator Thread' }));
      expect(screen.queryByRole('button', { name: 'Backend Engineer, Running' })).not.toBeInTheDocument();
    } finally {
      setActiveSubagentInspection(null);
      window.removeEventListener('kite:open-right-dock-subagent', listener);
    }
  });

  it('filters threads by statusFilter (all, active, needsYou)', () => {
    const runningThread = thread({
      id: 'th-run',
      title: 'Running Build',
      workspaceId: 'ws',
      status: 'running',
    });
    const waitingThread = thread({
      id: 'th-wait',
      title: 'Awaiting Approval',
      workspaceId: 'ws',
      status: 'waiting',
    });
    const pendingInputThread = thread({
      id: 'th-input',
      title: 'Needs User Input',
      workspaceId: 'ws',
      status: 'idle',
      isSettled: true,
      pendingUserInput: { requestId: 'req-1' },
    });
    const settledThread = thread({
      id: 'th-settled',
      title: 'Finished Task',
      workspaceId: 'ws',
      status: 'idle',
      isSettled: true,
    });
    const unreadThread = thread({
      id: 'th-unread',
      title: 'Unread Reply',
      workspaceId: 'ws',
      status: 'idle',
      unread: true,
    });
    const warmThread = thread({
      id: 'th-warm',
      title: 'Warm Session',
      workspaceId: 'ws',
      status: 'idle',
      isWarm: true,
    });

    const threads = [runningThread, waitingThread, pendingInputThread, settledThread, unreadThread, warmThread];
    const view = render(
      <ThreadRoster threads={threads} workspaces={[workspace]} statusFilter="all" />,
    );

    expect(screen.getByText('Running Build')).toBeInTheDocument();
    expect(screen.getByText('Awaiting Approval')).toBeInTheDocument();
    expect(screen.getByText('Needs User Input')).toBeInTheDocument();
    expect(screen.getByText('Finished Task')).toBeInTheDocument();
    expect(screen.getByText('Unread Reply')).toBeInTheDocument();
    expect(screen.getByText('Warm Session')).toBeInTheDocument();

    view.rerender(
      <ThreadRoster threads={threads} workspaces={[workspace]} statusFilter="active" />,
    );
    expect(screen.getByText('Running Build')).toBeInTheDocument();
    expect(screen.getByText('Awaiting Approval')).toBeInTheDocument();
    expect(screen.getByText('Needs User Input')).toBeInTheDocument();
    expect(screen.getByText('Unread Reply')).toBeInTheDocument();
    expect(screen.queryByText('Warm Session')).not.toBeInTheDocument();
    expect(screen.queryByText('Finished Task')).not.toBeInTheDocument();

    view.rerender(
      <ThreadRoster threads={threads} workspaces={[workspace]} statusFilter="needsYou" />,
    );
    expect(screen.queryByText('Running Build')).not.toBeInTheDocument();
    expect(screen.getByText('Awaiting Approval')).toBeInTheDocument();
    expect(screen.getByText('Needs User Input')).toBeInTheDocument();
    expect(screen.queryByText('Unread Reply')).not.toBeInTheDocument();
    expect(screen.queryByText('Warm Session')).not.toBeInTheDocument();
    expect(screen.queryByText('Finished Task')).not.toBeInTheDocument();

    view.rerender(
      <ThreadRoster threads={[settledThread]} workspaces={[workspace]} statusFilter="needsYou" />,
    );
    expect(screen.getByText('No threads need your attention')).toBeInTheDocument();
  });

  it('renders single-row toolbar filter menu, add project, new thread, and bottom-anchored dock', () => {
    const onAddWorkspace = vi.fn();
    const onNewChat = vi.fn();
    const settledThread = thread({
      id: 'th-settled',
      title: 'Old Settled Thread',
      status: 'idle',
      isSettled: true,
    });
    const runningThread = thread({
      id: 'th-run',
      title: 'Live Task',
      workspaceId: 'ws',
      status: 'running',
    });

    render(
      <ThreadRoster
        threads={[runningThread, settledThread]}
        workspaces={[workspace]}
        onAddWorkspace={onAddWorkspace}
        onNewChat={onNewChat}
      />,
    );

    const toolbar = screen.getByTestId('thread-sidebar-toolbar');
    expect(within(toolbar).getByRole('textbox', { name: 'Search threads' })).toBeInTheDocument();

    fireEvent.click(within(toolbar).getByRole('button', { name: 'Add project' }));
    expect(onAddWorkspace).toHaveBeenCalledTimes(1);

    const toolbarNewBtn = within(toolbar).getByRole('button', { name: 'New thread' });
    expect(toolbarNewBtn.querySelector('svg.lucide-plus')).toBeInTheDocument();
    expect(toolbarNewBtn.querySelector('svg.lucide-square-pen')).toBeNull();
    fireEvent.click(toolbarNewBtn);
    expect(onNewChat).toHaveBeenCalledTimes(1);

    const filterBtn = within(toolbar).getByRole('button', { name: 'Filter threads' });
    fireEvent.click(filterBtn);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Active' }));

    expect(screen.getByText('Live Task')).toBeInTheDocument();
    expect(screen.queryByText('Old Settled Thread')).not.toBeInTheDocument();

    const bottomDock = screen.getByTestId('thread-rail-bottom');
    expect(within(bottomDock).getByRole('button', { name: 'Archived threads' })).toBeInTheDocument();
  });

  it('exposes Open in Split Right/Down in right-click menu, supports Ctrl+Click, drag data, and split-open indicator', () => {
    clearPendingThreadSplit();
    const onSelectThread = vi.fn();
    let capturedMenu: ContextMenuState | null = null;
    const splitEvents: ThreadSplitActionDetail[] = [];
    const onSplitAction = (e: Event) => {
      splitEvents.push((e as CustomEvent<ThreadSplitActionDetail>).detail);
    };
    window.addEventListener(THREAD_SPLIT_ACTION_EVENT, onSplitAction);

    const t1 = thread({ id: 'th-1', title: 'Alpha Thread', workspaceId: 'ws', updatedAtUnixMs: 200 });
    const t2 = thread({ id: 'th-2', title: 'Beta Thread', workspaceId: 'ws', updatedAtUnixMs: 100 });

    try {
      render(
        <ThreadRoster
          threads={[t1, t2]}
          workspaces={[workspace]}
          selectedThreadId="th-1"
          onSelectThread={onSelectThread}
          onOpenMenu={(menu) => {
            capturedMenu = menu;
          }}
        />,
      );

      // Context menu contains Open in Split Right and Open in Split Down
      const betaRow = document.querySelector('[data-thread-id="th-2"]') as HTMLElement;
      const betaBtn = betaRow?.querySelector('.chat-thread-row__select') as HTMLElement;
      expect(betaBtn).toBeTruthy();
      fireEvent.contextMenu(betaBtn);
      expect(capturedMenu).not.toBeNull();
      const firstSection = capturedMenu!.sections[0]!;
      expect(firstSection.map((item) => item.title)).toEqual([
        'Open in Split Right',
        'Open in Split Down',
      ]);
      firstSection[0]!.action();
      firstSection[1]!.action();
      expect(splitEvents).toEqual([
        { action: 'open-in-split', threadId: 'th-2', axis: 'vertical' },
        { action: 'open-in-split', threadId: 'th-2', axis: 'horizontal' },
      ]);

      // Ctrl+Click opens in Split Right without calling onSelectThread
      fireEvent.click(betaBtn, { ctrlKey: true });
      expect(onSelectThread).not.toHaveBeenCalled();
      expect(splitEvents[2]).toEqual({
        action: 'open-in-split',
        threadId: 'th-2',
        axis: 'vertical',
      });

      // Normal click selects thread in focused pane
      fireEvent.click(betaBtn);
      expect(onSelectThread).toHaveBeenCalledWith('th-2');

      // Row is draggable and sets application/x-kite-thread payload
      expect(betaRow).toHaveAttribute('draggable', 'true');
      const transferStore: Record<string, string> = {};
      fireEvent.dragStart(betaRow, {
        dataTransfer: {
          effectAllowed: '',
          setData: (type: string, value: string) => {
            transferStore[type] = value;
          },
        },
      });
      expect(transferStore['application/x-kite-thread']).toBe('th-2');

      // THREAD_GRID_CHANGED_EVENT marks non-selected open split threads with .chat-thread-row--in-split
      act(() => {
        window.dispatchEvent(
          new CustomEvent(THREAD_GRID_CHANGED_EVENT, {
            detail: { openThreadIds: ['th-1', 'th-2'], focusedThreadId: 'th-1' },
          }),
        );
      });
      expect(betaRow.className).toContain('chat-thread-row--in-split');
      const alphaRow = document.querySelector('[data-thread-id="th-1"]') as HTMLElement;
      expect(alphaRow.className).not.toContain('chat-thread-row--in-split');
    } finally {
      clearPendingThreadSplit();
      window.removeEventListener(THREAD_SPLIT_ACTION_EVENT, onSplitAction);
    }
  });

  it('renders child count toggle badge, SubagentRoleIcon, BrandLogo, and micro-activity preview on active child rows', () => {
    render(
      <ThreadRoster
        threads={[
          thread({
            id: 'parent-act',
            title: 'Orchestrator Host',
            status: 'running',
            activeSubagents: [
              {
                subagentId: 'sub-act-1',
                role: 'Security Auditor',
                typeName: 'review',
                provider: 'claude',
                status: 'running',
                latestActivity: 'Auditing inspector.css tokens',
              },
              {
                subagentId: 'sub-act-2',
                role: 'Code Explorer',
                typeName: 'explore',
                provider: 'gemini',
                status: 'waiting',
                latestActivity: 'Waiting on tool approval',
              },
            ],
          }),
        ]}
        selectedThreadId="parent-act"
      />,
    );

    const toggleBtn = screen.getByRole('button', {
      name: 'Expand subagents for Orchestrator Host',
    });
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
    expect(toggleBtn.querySelector('.chat-thread-row__children-count')).toHaveTextContent('2');
    expect(screen.queryByRole('button', { name: 'Security Auditor, Running' })).not.toBeInTheDocument();

    fireEvent.click(toggleBtn);
    expect(
      screen.getByRole('button', { name: 'Collapse subagents for Orchestrator Host' }),
    ).toHaveAttribute('aria-expanded', 'true');

    const childAuditBtn = screen.getByRole('button', { name: 'Security Auditor, Running' });
    expect(childAuditBtn.querySelector('[data-testid="subagent-role-icon"]')).toHaveAttribute(
      'data-role-kind',
      'review',
    );
    expect(
      childAuditBtn.querySelector('[data-testid="subagent-role-icon"] .brand-logo') ??
      childAuditBtn.querySelector('.chat-thread-row__logo')
    ).not.toBeNull();
    expect(childAuditBtn.querySelector('.chat-thread-child-row__activity')).toHaveTextContent(
      'Auditing inspector.css tokens',
    );
    expect(childAuditBtn).toHaveAttribute(
      'title',
      expect.stringContaining('Auditing inspector.css tokens'),
    );
  });

  it('merges live latestActivity from activeSubagents onto matching existing child thread rows', () => {
    render(
      <ThreadRoster
        threads={[
          thread({
            id: 'parent-merge',
            title: 'Parent Orchestrator',
            status: 'running',
            activeSubagents: [
              {
                subagentId: 'sub-merge-1',
                childThreadId: 'child-merge-1',
                role: 'Worker Alpha',
                provider: 'claude',
                model: 'claude-haiku-4-5',
                status: 'running',
                latestActivity: 'Running Vitest on chat-subagents',
                stepCount: 3,
              },
            ],
          }),
          thread({
            id: 'child-merge-1',
            title: 'Alpha task',
            subagentRole: 'Worker Alpha',
            provider: 'claude',
            status: 'running',
            parentThreadId: 'parent-merge',
            startedByAgent: true,
            sideChat: true,
          }),
        ]}
        selectedThreadId="parent-merge"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Expand subagents for Parent Orchestrator' }));
    const childBtn = screen.getByRole('button', { name: 'Worker Alpha, Running' });
    expect(childBtn.querySelector('.chat-thread-child-row__activity')).toHaveTextContent(
      'Running Vitest on chat-subagents',
    );
  });

  it('opens project options via button or context menu and supports pin, move, reveal, copy path, inline rename, and remove', () => {
    let capturedMenu: ContextMenuState | null = null;
    const onNewChatInWorkspace = vi.fn();
    const onTogglePinWorkspace = vi.fn();
    const onMoveWorkspace = vi.fn();
    const onRevealWorkspace = vi.fn();
    const onCopyWorkspacePath = vi.fn();
    const onRenameWorkspace = vi.fn();
    const onRemoveWorkspaceFromList = vi.fn();

    const wsAlpha: Workspace = {
      id: 'ws-a',
      displayName: 'Alpha Repo',
      createdAtUnixMs: 1,
      lastOpenedAtUnixMs: 1,
      pinned: false,
      available: true,
    };
    const wsBeta: Workspace = {
      id: 'ws-b',
      displayName: 'Beta Repo',
      createdAtUnixMs: 2,
      lastOpenedAtUnixMs: 2,
      pinned: true,
      available: true,
    };
    const wsGamma: Workspace = {
      id: 'ws-c',
      displayName: 'Gamma Repo',
      createdAtUnixMs: 3,
      lastOpenedAtUnixMs: 3,
      pinned: false,
      available: true,
    };

    render(
      <ThreadRoster
        threads={[]}
        workspaces={[wsAlpha, wsBeta, wsGamma]}
        onNewChatInWorkspace={onNewChatInWorkspace}
        onTogglePinWorkspace={onTogglePinWorkspace}
        onMoveWorkspace={onMoveWorkspace}
        onRevealWorkspace={onRevealWorkspace}
        onCopyWorkspacePath={onCopyWorkspacePath}
        onRenameWorkspace={onRenameWorkspace}
        onRemoveWorkspaceFromList={onRemoveWorkspaceFromList}
        onOpenMenu={(menu) => {
          capturedMenu = menu;
        }}
      />,
    );

    const projectToggles = Array.from(document.querySelectorAll('.chat-rail__workspace-branch .workspace-item__toggle'));
    expect(projectToggles.map((el) => el.textContent)).toEqual([
      expect.stringContaining('Beta Repo'),
      expect.stringContaining('Alpha Repo'),
      expect.stringContaining('Gamma Repo'),
    ]);

    const optionsBtn = screen.getByRole('button', { name: 'Project options for Alpha Repo' });
    fireEvent.click(optionsBtn);
    expect(capturedMenu).not.toBeNull();
    expect(capturedMenu!.targetId).toBe('ws-a');

    const flatItems = capturedMenu!.sections.flat();
    expect(flatItems.map((item) => item.id)).toEqual([
      'new-session',
      'pin',
      'move-up',
      'move-down',
      'reveal',
      'copy-path',
      'rename',
      'remove',
    ]);
    expect(flatItems.find((item) => item.id === 'move-up')?.disabled).toBe(true);
    expect(flatItems.find((item) => item.id === 'move-down')?.disabled).toBe(false);

    flatItems.find((item) => item.id === 'new-session')!.action();
    expect(onNewChatInWorkspace).toHaveBeenCalledWith('ws-a');

    flatItems.find((item) => item.id === 'pin')!.action();
    expect(onTogglePinWorkspace).toHaveBeenCalledWith('ws-a', true);

    act(() => {
      flatItems.find((item) => item.id === 'move-down')!.action();
    });
    expect(onMoveWorkspace).toHaveBeenCalledWith('ws-a', 2);

    flatItems.find((item) => item.id === 'reveal')!.action();
    expect(onRevealWorkspace).toHaveBeenCalledWith('ws-a');

    flatItems.find((item) => item.id === 'copy-path')!.action();
    expect(onCopyWorkspacePath).toHaveBeenCalledWith('ws-a');

    // Escape cancels inline rename without calling onRenameWorkspace
    act(() => {
      flatItems.find((item) => item.id === 'rename')!.action();
    });
    const escapeInput = screen.getByLabelText('Project name') as HTMLInputElement;
    expect(escapeInput.value).toBe('Alpha Repo');
    fireEvent.keyDown(escapeInput, { key: 'Escape' });
    expect(screen.queryByLabelText('Project name')).not.toBeInTheDocument();
    expect(onRenameWorkspace).not.toHaveBeenCalled();

    // Submitting trimmed rename calls onRenameWorkspace
    fireEvent.click(screen.getByRole('button', { name: 'Project options for Alpha Repo' }));
    act(() => {
      capturedMenu!.sections.flat().find((item) => item.id === 'rename')!.action();
    });
    const renameInput = screen.getByLabelText('Project name') as HTMLInputElement;
    fireEvent.change(renameInput, { target: { value: '  Alpha Renamed  ' } });
    fireEvent.submit(renameInput.closest('form')!);
    expect(onRenameWorkspace).toHaveBeenCalledWith('ws-a', 'Alpha Renamed');

    // Context menu on pinned Beta Repo offers Unpin and Remove
    const betaToggle = screen.getByText('Beta Repo').closest('button')!;
    fireEvent.contextMenu(betaToggle);
    expect(capturedMenu!.targetId).toBe('ws-b');
    const betaItems = capturedMenu!.sections.flat();
    expect(betaItems.find((item) => item.id === 'pin')?.title).toBe('Unpin Project');
    act(() => {
      betaItems.find((item) => item.id === 'remove')!.action();
    });
    expect(onRemoveWorkspaceFromList).toHaveBeenCalledWith('ws-b');
  });

  it('moves a pinned project to the preceding pinned index even when interleaved in input array', () => {
    let capturedMenu: ContextMenuState | null = null;
    const onMoveWorkspace = vi.fn();

    const wsP1: Workspace = { id: 'p1', displayName: 'Pin 1', createdAtUnixMs: 1, lastOpenedAtUnixMs: 1, pinned: true, available: true };
    const wsU1: Workspace = { id: 'u1', displayName: 'Unpinned 1', createdAtUnixMs: 2, lastOpenedAtUnixMs: 2, pinned: false, available: true };
    const wsP2: Workspace = { id: 'p2', displayName: 'Pin 2', createdAtUnixMs: 3, lastOpenedAtUnixMs: 3, pinned: true, available: true };

    render(
      <ThreadRoster
        threads={[]}
        workspaces={[wsP1, wsU1, wsP2]}
        onMoveWorkspace={onMoveWorkspace}
        onOpenMenu={(menu) => {
          capturedMenu = menu;
        }}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Project options for Pin 2' }));
    const items = capturedMenu!.sections.flat();
    expect(items.find((item) => item.id === 'move-up')?.disabled).toBe(false);
    expect(items.find((item) => item.id === 'move-down')?.disabled).toBe(true);
    act(() => {
      items.find((item) => item.id === 'move-up')!.action();
    });
    expect(onMoveWorkspace).toHaveBeenCalledWith('p2', 0);
  });

  it('reorders project folders via pointer drag-and-drop without toggling expansion on release', () => {
    const onMoveWorkspace = vi.fn();
    const wsU1: Workspace = { id: 'u1', displayName: 'Alpha', createdAtUnixMs: 1, lastOpenedAtUnixMs: 1, pinned: false, available: true };
    const wsP1: Workspace = { id: 'p1', displayName: 'Pinned', createdAtUnixMs: 2, lastOpenedAtUnixMs: 2, pinned: true, available: true };
    const wsU2: Workspace = { id: 'u2', displayName: 'Beta', createdAtUnixMs: 3, lastOpenedAtUnixMs: 3, pinned: false, available: true };
    const wsU3: Workspace = { id: 'u3', displayName: 'Gamma', createdAtUnixMs: 4, lastOpenedAtUnixMs: 4, pinned: false, available: true };

    const { container } = render(
      <ThreadRoster
        threads={[
          thread({ id: 't1', title: 'Alpha Thread', workspaceId: 'u1' }),
          thread({ id: 't2', title: 'Beta Thread', workspaceId: 'u2' }),
        ]}
        workspaces={[wsU1, wsP1, wsU2, wsU3]}
        onMoveWorkspace={onMoveWorkspace}
      />,
    );

    const headerById = new Map<string, HTMLElement>();
    container.querySelectorAll<HTMLElement>('.chat-rail__workspace-branch').forEach((branch) => {
      const id = branch.dataset.workspaceId;
      const header = branch.querySelector<HTMLElement>('.workspace-item');
      if (id && header) headerById.set(id, header);
    });

    // Visual order: Pinned (p1), Alpha (u1), Beta (u2), Gamma (u3)
    const tops: Record<string, number> = {
      p1: 0,
      u1: 40,
      u2: 140, // Alpha has expanded thread above Beta
      u3: 240,
    };
    headerById.forEach((header, id) => {
      vi.spyOn(header, 'getBoundingClientRect').mockReturnValue({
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

    const alphaHeader = headerById.get('u1')!;
    const alphaToggle = alphaHeader.querySelector<HTMLButtonElement>('.workspace-item__toggle')!;
    expect(alphaToggle).toHaveAttribute('aria-expanded', 'true');

    // Drag Alpha (raw index 0) down past Beta's header midpoint (156) but above Gamma (256)
    fireEvent.pointerDown(alphaToggle, { button: 0, isPrimary: true, pointerId: 3, clientX: 60, clientY: 56 });
    fireEvent.pointerMove(window, { pointerId: 3, clientX: 60, clientY: 165 });
    expect(screen.getByTestId('workspace-drag-ghost')).toHaveTextContent('Alpha');
    expect(
      container.querySelector('.chat-rail__workspace-branch[data-workspace-id="u2"]')
    ).toHaveAttribute('data-drop-position', 'after');
    fireEvent.pointerUp(window, { pointerId: 3, clientX: 60, clientY: 165 });

    // Interleaved raw array is [u1(0), p1(1), u2(2), u3(3)] -> moving u1 after u2 passes toIndex=2
    expect(onMoveWorkspace).toHaveBeenCalledTimes(1);
    expect(onMoveWorkspace).toHaveBeenCalledWith('u1', 2);

    // Trailing synthetic click right after drag release must NOT collapse Alpha
    fireEvent.click(alphaToggle);
    expect(alphaToggle).toHaveAttribute('aria-expanded', 'true');

    // Optimistic visual order places Alpha after Beta
    const visualOrder = Array.from(
      container.querySelectorAll('.chat-rail__workspace-branch .workspace-item__label')
    ).map((el) => el.textContent);
    expect(visualOrder).toEqual(['Pinned', 'Beta', 'Alpha', 'Gamma']);
  });

  it('ignores pointer drag started on folder action buttons in ThreadRoster', () => {
    const onMoveWorkspace = vi.fn();
    const wsA: Workspace = { id: 'a', displayName: 'Alpha', createdAtUnixMs: 1, lastOpenedAtUnixMs: 1, pinned: false, available: true };
    const wsB: Workspace = { id: 'b', displayName: 'Beta', createdAtUnixMs: 2, lastOpenedAtUnixMs: 2, pinned: false, available: true };

    render(
      <ThreadRoster
        threads={[]}
        workspaces={[wsA, wsB]}
        onMoveWorkspace={onMoveWorkspace}
      />,
    );

    const optionsBtn = screen.getByRole('button', { name: 'Project options for Alpha' });
    fireEvent.pointerDown(optionsBtn, { button: 0, isPrimary: true, pointerId: 4, clientX: 190, clientY: 20 });
    fireEvent.pointerMove(window, { pointerId: 4, clientX: 190, clientY: 120 });
    fireEvent.pointerUp(window, { pointerId: 4, clientX: 190, clientY: 120 });

    expect(screen.queryByTestId('workspace-drag-ghost')).not.toBeInTheDocument();
    expect(onMoveWorkspace).not.toHaveBeenCalled();
  });

  it('filters titles accent-insensitively and reveals matched threads inside collapsed workspaces', () => {
    render(
      <ThreadRoster
        threads={[
          thread({ id: 'th-es', title: 'Configuración de búsqueda', workspaceId: 'ws' }),
          thread({ id: 'th-other', title: 'Unrelated build log', workspaceId: 'ws' }),
        ]}
        workspaces={[workspace]}
      />,
    );

    // Collapse the workspace folder first
    fireEvent.click(screen.getByRole('button', { name: 'Kite' }));
    expect(screen.queryByText('Configuración de búsqueda')).not.toBeInTheDocument();

    // Accent-insensitive query finds the thread and reveals it even while workspace was collapsed
    fireEvent.change(screen.getByPlaceholderText('Search threads…'), {
      target: { value: 'busqueda' },
    });
    expect(screen.getByText('Configuración de búsqueda')).toBeInTheDocument();
    expect(screen.queryByText('Unrelated build log')).not.toBeInTheDocument();

    // Clearing search restores collapsed workspace state
    fireEvent.change(screen.getByPlaceholderText('Search threads…'), {
      target: { value: '' },
    });
    expect(screen.queryByText('Configuración de búsqueda')).not.toBeInTheDocument();
  });

  it('runs debounced search_chat_threads, renders highlighted content snippets, bypasses +N more, and dispatches scroll event on click', async () => {
    vi.useFakeTimers();
    const onSelectThread = vi.fn();
    const scrollEvents: CustomEvent[] = [];
    const onScrollEvent = (e: Event) => scrollEvents.push(e as CustomEvent);
    window.addEventListener('kite:scroll-to-thread-item', onScrollEvent);

    try {
      vi.mocked(searchChatThreads).mockResolvedValue({
        query: 'sqlite',
        matches: [
          {
            threadId: 'k-1',
            title: 'Kite Chat 1',
            matchSource: 'content',
            snippet: 'Migrated FTS5 SQLite index for fast queries',
            matchedItemId: 'item-42',
            matchedItemRole: 'assistant',
            rank: -1.5,
          },
        ],
      });

      const manyThreads = Array.from({ length: 8 }, (_, idx) =>
        thread({
          id: `k-${idx + 1}`,
          title: `Kite Chat ${idx + 1}`,
          workspaceId: 'ws',
          lastTurnAtUnixMs: (idx + 1) * 100,
          updatedAtUnixMs: (idx + 1) * 100,
        }),
      );

      render(
        <ThreadRoster
          threads={manyThreads}
          workspaces={[workspace]}
          onSelectThread={onSelectThread}
        />,
      );

      // k-1 is hidden behind +2 more collapse initially
      expect(screen.queryByText('Kite Chat 1')).not.toBeInTheDocument();

      fireEvent.change(screen.getByPlaceholderText('Search threads…'), {
        target: { value: 'sqlite' },
      });

      // Debounce hasn't fired yet at 100ms
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(searchChatThreads).not.toHaveBeenCalled();

      // Fires at 140ms
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(searchChatThreads).toHaveBeenCalledWith({ query: 'sqlite', limit: 50 });

      // Thread whose title ('Kite Chat 1') didn't match 'sqlite' now appears with highlighted snippet
      expect(screen.getByText('Kite Chat 1')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '+2 more' })).not.toBeInTheDocument();

      const snippetEl = document.querySelector('.chat-thread-row__snippet') as HTMLElement;
      expect(snippetEl).toBeTruthy();
      expect(snippetEl).toHaveTextContent('…FTS5 SQLite index for fast queries');
      expect(snippetEl).toHaveAttribute('title', 'Migrated FTS5 SQLite index for fast queries');
      const markEl = snippetEl.querySelector('mark.chat-thread-row__match-mark');
      expect(markEl).toHaveTextContent('SQLite');

      // Clicking row selects thread and dispatches kite:scroll-to-thread-item
      const rowBtn = screen.getByRole('button', { name: /^Kite Chat 1,/ });
      fireEvent.click(rowBtn);
      expect(onSelectThread).toHaveBeenCalledWith('k-1');
      expect(scrollEvents).toHaveLength(1);
      expect(scrollEvents[0].detail).toEqual({
        threadId: 'k-1',
        itemId: 'item-42',
        query: 'sqlite',
      });
    } finally {
      window.removeEventListener('kite:scroll-to-thread-item', onScrollEvent);
      vi.useRealTimers();
    }
  });

  it('discards stale async search_chat_threads responses when a newer query is typed', async () => {
    vi.useFakeTimers();
    try {
      let resolveFirst!: (val: { query: string; matches: any[] }) => void;
      const firstPromise = new Promise<{ query: string; matches: any[] }>((resolve) => {
        resolveFirst = resolve;
      });
      let resolveSecond!: (val: { query: string; matches: any[] }) => void;
      const secondPromise = new Promise<{ query: string; matches: any[] }>((resolve) => {
        resolveSecond = resolve;
      });

      vi.mocked(searchChatThreads)
        .mockImplementationOnce(() => firstPromise)
        .mockImplementationOnce(() => secondPromise);

      render(
        <ThreadRoster
          threads={[
            thread({ id: 'th-alpha', title: 'Alpha Session', workspaceId: 'ws' }),
            thread({ id: 'th-beta', title: 'Beta Session', workspaceId: 'ws' }),
          ]}
          workspaces={[workspace]}
        />,
      );

      const input = screen.getByPlaceholderText('Search threads…');
      fireEvent.change(input, { target: { value: 'firstq' } });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(150);
      });
      expect(searchChatThreads).toHaveBeenCalledTimes(1);

      // User types a newer query before the first IPC call resolves
      fireEvent.change(input, { target: { value: 'secondq' } });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(150);
      });
      expect(searchChatThreads).toHaveBeenCalledTimes(2);

      // Second (newer) resolves with th-beta
      await act(async () => {
        resolveSecond({
          query: 'secondq',
          matches: [
            {
              threadId: 'th-beta',
              title: 'Beta Session',
              matchSource: 'content',
              snippet: 'Fresh secondq snippet',
              matchedItemId: 'm-2',
              rank: -1,
            },
          ],
        });
        await Promise.resolve();
      });
      expect(screen.getByText('Beta Session')).toBeInTheDocument();
      expect(screen.queryByText('Alpha Session')).not.toBeInTheDocument();

      // First (stale) resolves late with th-alpha — must be ignored!
      await act(async () => {
        resolveFirst({
          query: 'firstq',
          matches: [
            {
              threadId: 'th-alpha',
              title: 'Alpha Session',
              matchSource: 'content',
              snippet: 'Stale firstq snippet',
              matchedItemId: 'm-1',
              rank: -1,
            },
          ],
        });
        await Promise.resolve();
      });
      expect(screen.getByText('Beta Session')).toBeInTheDocument();
      expect(screen.queryByText('Alpha Session')).not.toBeInTheDocument();
      expect(screen.queryByText(/Stale firstq snippet/)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('logs console.warn on search_chat_threads IPC failure and keeps instant title matches intact', async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      vi.mocked(searchChatThreads).mockRejectedValue(new Error('SQLite busy'));

      render(
        <ThreadRoster
          threads={[
            thread({ id: 'th-1', title: 'Deploy Pipeline', workspaceId: 'ws' }),
            thread({ id: 'th-2', title: 'Other Chat', workspaceId: 'ws' }),
          ]}
          workspaces={[workspace]}
        />,
      );

      fireEvent.change(screen.getByPlaceholderText('Search threads…'), {
        target: { value: 'deploy' },
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(150);
      });

      expect(warnSpy).toHaveBeenCalledWith(
        '[ThreadRoster] search_chat_threads failed:',
        expect.any(Error),
      );
      expect(screen.getByText('Deploy Pipeline')).toBeInTheDocument();
      expect(screen.queryByText('Other Chat')).not.toBeInTheDocument();
    } finally {
      warnSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('renders the solid green unread dot exclusively for unread replies and never for warm read threads', () => {
    const unreadThread = thread({
      id: 'th-unread-dot',
      title: 'Replied Thread',
      workspaceId: 'ws',
      status: 'idle',
      unread: true,
      isWarm: false,
    });
    const warmReadThread = thread({
      id: 'th-warm-read',
      title: 'Warm Read Thread',
      workspaceId: 'ws',
      status: 'idle',
      unread: false,
      isWarm: true,
      sessionState: 'warm',
    });

    const { container } = render(
      <ThreadRoster
        threads={[unreadThread, warmReadThread]}
        workspaces={[workspace]}
      />,
    );

    const unreadBtn = screen.getByText('Replied Thread').closest('button')!;
    const unreadDot = unreadBtn.querySelector('.chat-thread-row__dot');
    expect(unreadDot).toHaveClass('chat-thread-row__dot--unread');
    expect(unreadBtn.querySelector('.chat-thread-row__unread')).toBeNull();

    const warmBtn = screen.getByText('Warm Read Thread').closest('button')!;
    const warmDot = warmBtn.querySelector('.chat-thread-row__dot');
    expect(warmDot).toHaveClass('chat-thread-row__dot--settled');
    expect(warmDot).not.toHaveClass('chat-thread-row__dot--warm');
    expect(container.querySelector('.chat-thread-row__dot--warm')).toBeNull();
  });

  it('keeps the unread status dot solid green even when bundle.css loads after sidebar-pro.css', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const pathSpecifier = ['node', 'path'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const path = (await import(/* @vite-ignore */ pathSpecifier)) as {
      resolve: (...segments: string[]) => string;
    };
    const cwd = (globalThis as unknown as { process: { cwd: () => string } }).process.cwd();
    const sidebarCss = fs.readFileSync(
      path.resolve(cwd, 'src/components/sidebar/sidebar-pro.css'),
      'utf8',
    );
    const bundleCss = fs.readFileSync(
      path.resolve(cwd, 'src/bundle.css'),
      'utf8',
    );

    // Must out-rank bundle.css's single-class `.chat-thread-row__dot { background: var(--status-idle) }`.
    expect(sidebarCss).toMatch(
      /\.chat-thread-row__dot\.chat-thread-row__dot--unread\s*\{[^}]*background:\s*var\(--status-running\)/,
    );
    expect(sidebarCss).toMatch(
      /\.chat-thread-row__dot\.chat-thread-row__dot--warm\s*\{[^}]*background:\s*var\(--status-idle\)/,
    );

    // Verify computed cascade in DOM when sidebar-pro.css is mounted before bundle.css's base rule.
    const unreadRuleMatch = sidebarCss.match(
      /\.chat-thread-row__dot(?:\.chat-thread-row__dot--unread|--unread)\s*\{[^}]*\}/,
    );
    const baseRuleMatch = bundleCss.match(/\.chat-thread-row__dot\{[^}]*\}/);
    expect(unreadRuleMatch).not.toBeNull();
    expect(baseRuleMatch).not.toBeNull();

    const styleEl = document.createElement('style');
    styleEl.textContent = [
      unreadRuleMatch![0].replace(/var\(--status-running\)/g, 'rgb(74, 222, 128)'),
      baseRuleMatch![0].replace(/var\(--status-idle\)/g, 'rgb(128, 128, 128)'),
    ].join('\n');
    document.head.appendChild(styleEl);

    try {
      const unreadThread = thread({
        id: 'th-unread-cascade',
        title: 'Cascade Check',
        workspaceId: 'ws',
        status: 'idle',
        unread: true,
      });
      render(<ThreadRoster threads={[unreadThread]} workspaces={[workspace]} />);
      const dot = screen
        .getByText('Cascade Check')
        .closest('button')!
        .querySelector('.chat-thread-row__dot') as HTMLElement;
      expect(getComputedStyle(dot).backgroundColor).toBe('rgb(74, 222, 128)');
    } finally {
      styleEl.remove();
    }
  });

  it('keeps working threads above answered/unread threads inside a folder, drops finished threads below working, and ignores read/unread state for finished ordering', () => {
    const rowTitlesInKite = () =>
      Array.from(
        screen.getByRole('region', { name: 'Kite threads' }).querySelectorAll('.chat-thread-row__title'),
      ).map((el) => el.textContent);

    const w1 = thread({
      id: 'w-1',
      title: 'Working One',
      workspaceId: 'ws',
      status: 'running',
      lastTurnAtUnixMs: 1_000,
      updatedAtUnixMs: 1_000,
    });
    const w2 = thread({
      id: 'w-2',
      title: 'Working Two',
      workspaceId: 'ws',
      status: 'running',
      lastTurnAtUnixMs: 2_000,
      updatedAtUnixMs: 2_000,
    });
    const w3 = thread({
      id: 'w-3',
      title: 'Working Three',
      workspaceId: 'ws',
      status: 'waiting',
      lastTurnAtUnixMs: 3_000,
      updatedAtUnixMs: 3_000,
    });
    // Finished thread started AFTER w-2 and unread — must NEVER interleave between working threads.
    const doneFastUnread = thread({
      id: 'done-fast',
      title: 'Answered Pending',
      workspaceId: 'ws',
      status: 'idle',
      unread: true,
      lastTurnAtUnixMs: 2_500,
      lastCompletedAtUnixMs: 2_600,
      updatedAtUnixMs: 2_600,
    });
    // Older-started thread that finished AFTER doneFastUnread and is already reviewed (unread: false).
    const doneLaterRead = thread({
      id: 'done-later',
      title: 'Answered Later Read',
      workspaceId: 'ws',
      status: 'idle',
      unread: false,
      lastTurnAtUnixMs: 1_500,
      lastCompletedAtUnixMs: 3_500,
      updatedAtUnixMs: 3_500,
    });

    const view = render(
      <ThreadRoster
        threads={[w1, doneFastUnread, w2, doneLaterRead, w3]}
        workspaces={[workspace]}
        selectedThreadId={null}
      />,
    );

    expect(rowTitlesInKite()).toEqual([
      'Working Three',
      'Working Two',
      'Working One',
      'Answered Later Read',
      'Answered Pending',
    ]);

    // When Working Two finishes answering, it moves below the threads that are still working.
    view.rerender(
      <ThreadRoster
        threads={[
          w1,
          doneFastUnread,
          { ...w2, status: 'idle', unread: true, lastCompletedAtUnixMs: 4_000, updatedAtUnixMs: 4_000 },
          doneLaterRead,
          w3,
        ]}
        workspaces={[workspace]}
        selectedThreadId={null}
      />,
    );

    expect(rowTitlesInKite()).toEqual([
      'Working Three',
      'Working One',
      'Working Two',
      'Answered Later Read',
      'Answered Pending',
    ]);

    // Reading Working Two (unread: false) does not change its position.
    view.rerender(
      <ThreadRoster
        threads={[
          w1,
          doneFastUnread,
          { ...w2, status: 'idle', unread: false, lastCompletedAtUnixMs: 4_000, updatedAtUnixMs: 4_000 },
          doneLaterRead,
          w3,
        ]}
        workspaces={[workspace]}
        selectedThreadId="w-2"
      />,
    );

    expect(rowTitlesInKite()).toEqual([
      'Working Three',
      'Working One',
      'Working Two',
      'Answered Later Read',
      'Answered Pending',
    ]);
  });

  it('starts the Settled band collapsed even when Other threads is empty or a settled thread is selected, and expands on click or search', () => {
    const settledA = thread({
      id: 'set-a',
      title: 'Settled Alpha',
      status: 'idle',
      isSettled: true,
      lastCompletedAtUnixMs: 1_000,
    });
    const settledB = thread({
      id: 'set-b',
      title: 'Settled Beta',
      status: 'idle',
      isSettled: true,
      lastCompletedAtUnixMs: 2_000,
    });

    render(
      <ThreadRoster
        threads={[settledA, settledB]}
        workspaces={[workspace]}
        selectedThreadId="set-a"
      />,
    );

    const settledToggle = screen.getByRole('button', { name: /Settled/i });
    expect(settledToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('region', { name: 'Settled threads' })).not.toBeInTheDocument();
    expect(screen.queryByText('Settled Alpha')).not.toBeInTheDocument();

    // Clicking the toggle opens Settled with newest-first ordering.
    fireEvent.click(settledToggle);
    expect(settledToggle).toHaveAttribute('aria-expanded', 'true');
    const settledRegion = screen.getByRole('region', { name: 'Settled threads' });
    const titles = Array.from(settledRegion.querySelectorAll('.chat-thread-row__title')).map(
      (el) => el.textContent,
    );
    expect(titles).toEqual(['Settled Beta', 'Settled Alpha']);

    // Clicking again collapses it back.
    fireEvent.click(settledToggle);
    expect(settledToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('region', { name: 'Settled threads' })).not.toBeInTheDocument();

    // Typing a search query temporarily reveals matching settled threads, then returns to collapsed when cleared.
    const searchInput = screen.getByPlaceholderText('Search threads…');
    fireEvent.change(searchInput, { target: { value: 'Alpha' } });
    expect(screen.getByText('Settled Alpha')).toBeInTheDocument();
    fireEvent.change(searchInput, { target: { value: '' } });
    expect(settledToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Settled Alpha')).not.toBeInTheDocument();
  });

  it('reorders finished threads vertically by pointer drag, persists order across remount, and never lets finished rows move above working rows', () => {
    const rowTitlesInKite = () =>
      Array.from(
        screen.getByRole('region', { name: 'Kite threads' }).querySelectorAll('.chat-thread-row__title'),
      ).map((el) => el.textContent);

    const threadsList = [
      thread({
        id: 'w-top',
        title: 'Working Top',
        workspaceId: 'ws',
        status: 'running',
        lastTurnAtUnixMs: 1_000,
      }),
      thread({
        id: 'f-1',
        title: 'Finished One',
        workspaceId: 'ws',
        status: 'idle',
        lastCompletedAtUnixMs: 5_000,
      }),
      thread({
        id: 'f-2',
        title: 'Finished Two',
        workspaceId: 'ws',
        status: 'idle',
        lastCompletedAtUnixMs: 4_000,
      }),
      thread({
        id: 'f-3',
        title: 'Finished Three',
        workspaceId: 'ws',
        status: 'idle',
        lastCompletedAtUnixMs: 3_000,
      }),
    ];

    const view = render(
      <ThreadRoster threads={threadsList} workspaces={[workspace]} selectedThreadId={null} />,
    );

    expect(rowTitlesInKite()).toEqual([
      'Working Top',
      'Finished One',
      'Finished Two',
      'Finished Three',
    ]);

    const mockRect = (id: string, top: number) => {
      const el = document.querySelector(`[data-thread-id="${id}"]`) as HTMLElement;
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
        top,
        bottom: top + 30,
        height: 30,
        left: 0,
        right: 220,
        width: 220,
        x: 0,
        y: top,
        toJSON: () => ({}),
      });
      return el;
    };

    mockRect('w-top', 100);
    mockRect('f-1', 130);
    mockRect('f-2', 160);
    const f3Row = mockRect('f-3', 190);

    // Drag Finished Three all the way above Working Top (y = 80).
    // It should clamp to slot 0 of Finished (above Finished One), NEVER above Working Top!
    fireEvent.pointerDown(f3Row, { button: 0, isPrimary: true, pointerId: 7, clientX: 60, clientY: 205 });
    fireEvent.pointerMove(window, { pointerId: 7, clientX: 60, clientY: 80 });

    expect(screen.getByTestId('thread-drag-ghost').textContent).toContain('Finished Three');
    const f1Item = document.querySelector('[data-thread-id="f-1"]')?.closest('.chat-thread-item');
    const wTopItem = document.querySelector('[data-thread-id="w-top"]')?.closest('.chat-thread-item');
    expect(f1Item).toHaveAttribute('data-drop-position', 'before');
    expect(wTopItem).not.toHaveAttribute('data-drop-position');

    fireEvent.pointerUp(window, { pointerId: 7, clientX: 60, clientY: 80 });

    expect(rowTitlesInKite()).toEqual([
      'Working Top',
      'Finished Three',
      'Finished One',
      'Finished Two',
    ]);

    // Unmount and remount — persisted manual order survives reload.
    view.unmount();
    render(<ThreadRoster threads={threadsList} workspaces={[workspace]} selectedThreadId={null} />);
    expect(rowTitlesInKite()).toEqual([
      'Working Top',
      'Finished Three',
      'Finished One',
      'Finished Two',
    ]);
  });

  it('reorders working threads among themselves stably, cancels on Escape, ignores action buttons, and preserves horizontal drag for Split View', () => {
    const rowTitlesInKite = () =>
      Array.from(
        screen.getByRole('region', { name: 'Kite threads' }).querySelectorAll('.chat-thread-row__title'),
      ).map((el) => el.textContent);

    const wA = thread({
      id: 'w-a',
      title: 'Working Alpha',
      workspaceId: 'ws',
      status: 'running',
      lastTurnAtUnixMs: 2_000,
    });
    const wB = thread({
      id: 'w-b',
      title: 'Working Beta',
      workspaceId: 'ws',
      status: 'running',
      lastTurnAtUnixMs: 1_000,
    });
    const fIdle = thread({
      id: 'f-idle',
      title: 'Done Thread',
      workspaceId: 'ws',
      status: 'idle',
      lastCompletedAtUnixMs: 9_000,
    });

    const view = render(
      <ThreadRoster
        threads={[wA, wB, fIdle]}
        workspaces={[workspace]}
        selectedThreadId={null}
      />,
    );

    expect(rowTitlesInKite()).toEqual(['Working Alpha', 'Working Beta', 'Done Thread']);

    const mockRect = (id: string, top: number) => {
      const el = document.querySelector(`[data-thread-id="${id}"]`) as HTMLElement;
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
        top,
        bottom: top + 30,
        height: 30,
        left: 0,
        right: 220,
        width: 220,
        x: 0,
        y: top,
        toJSON: () => ({}),
      });
      return el;
    };

    const wARow = mockRect('w-a', 100);
    const wBRow = mockRect('w-b', 130);
    mockRect('f-idle', 160);

    // Drag Working Beta up above Working Alpha, then press Escape -> no reorder committed.
    fireEvent.pointerDown(wBRow, { button: 0, isPrimary: true, pointerId: 11, clientX: 50, clientY: 145 });
    fireEvent.pointerMove(window, { pointerId: 11, clientX: 50, clientY: 105 });
    expect(screen.getByTestId('thread-drag-ghost')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('thread-drag-ghost')).not.toBeInTheDocument();
    fireEvent.pointerUp(window, { pointerId: 11, clientX: 50, clientY: 105 });
    expect(rowTitlesInKite()).toEqual(['Working Alpha', 'Working Beta', 'Done Thread']);

    // Pointer down on row action button (Pin) must NOT start a drag.
    const pinBtn = screen.getByRole('button', { name: 'Pin Working Beta' });
    fireEvent.pointerDown(pinBtn, { button: 0, isPrimary: true, pointerId: 12, clientX: 190, clientY: 145 });
    fireEvent.pointerMove(window, { pointerId: 12, clientX: 190, clientY: 105 });
    expect(screen.queryByTestId('thread-drag-ghost')).not.toBeInTheDocument();
    fireEvent.pointerUp(window, { pointerId: 12, clientX: 190, clientY: 105 });

    // Drag Working Beta cleanly above Working Alpha and release -> commits order & survives streaming ticks.
    fireEvent.pointerDown(wBRow, { button: 0, isPrimary: true, pointerId: 13, clientX: 50, clientY: 145 });
    fireEvent.pointerMove(window, { pointerId: 13, clientX: 50, clientY: 105 });
    fireEvent.pointerUp(window, { pointerId: 13, clientX: 50, clientY: 105 });
    expect(rowTitlesInKite()).toEqual(['Working Beta', 'Working Alpha', 'Done Thread']);

    view.rerender(
      <ThreadRoster
        threads={[{ ...wA, updatedAtUnixMs: 99_999 }, wB, fIdle]}
        workspaces={[workspace]}
        selectedThreadId={null}
      />,
    );
    expect(rowTitlesInKite()).toEqual(['Working Beta', 'Working Alpha', 'Done Thread']);

    // Horizontal drag rightward immediately hands off to HTML5 drag (sets application/x-kite-thread).
    fireEvent.pointerDown(wARow, { button: 0, isPrimary: true, pointerId: 14, clientX: 50, clientY: 145 });
    fireEvent.pointerMove(window, { pointerId: 14, clientX: 55, clientY: 145 });
    const transferStore: Record<string, string> = {};
    fireEvent.dragStart(wARow, {
      clientX: 55,
      clientY: 145,
      dataTransfer: {
        effectAllowed: '',
        setData: (type: string, value: string) => {
          transferStore[type] = value;
        },
      },
    });
    expect(transferStore['application/x-kite-thread']).toBe('w-a');
    fireEvent.pointerUp(window, { pointerId: 14, clientX: 55, clientY: 145 });
  });
});

describe('ThreadRoster triage-inbox mode (S3)', () => {
  const wsAlpha: Workspace = {
    id: 'ws-alpha',
    displayName: 'Alpha',
    createdAtUnixMs: 1,
    lastOpenedAtUnixMs: 1,
    pinned: false,
    available: true,
  };
  const wsBeta: Workspace = {
    id: 'ws-beta',
    displayName: 'Beta',
    createdAtUnixMs: 2,
    lastOpenedAtUnixMs: 2,
    pinned: false,
    available: true,
  };

  beforeEach(() => {
    window.localStorage.removeItem('kite.triageInboxState.v1');
  });

  it('renders cross-workspace priority sections with workspace pill, diffstat chip, quick Settle/Snooze/Restore, and visual-order ArrowUp/ArrowDown keynav', () => {
    const onSelectThread = vi.fn();
    const threads: RosterThread[] = [
      thread({
        id: 't-needs',
        title: 'Approve migration',
        workspaceId: 'ws-alpha',
        status: 'waiting',
        pendingApproval: { requestId: 'req-42' },
        updatedAtUnixMs: 5_000,
      }),
      thread({
        id: 't-run',
        title: 'Run test matrix',
        workspaceId: 'ws-beta',
        status: 'running',
        updatedAtUnixMs: 4_000,
      }),
      thread({
        id: 't-done',
        title: 'Shipped release notes',
        workspaceId: 'ws-alpha',
        status: 'idle',
        isSettled: true,
        updatedAtUnixMs: 3_000,
      }),
    ];

    render(
      <ThreadRoster
        sidebarMode="triage-inbox"
        threads={threads}
        workspaces={[wsAlpha, wsBeta]}
        workspaceGitSummaries={{
          'ws-alpha': { branch: 'main', changedCount: 4 },
          'ws-beta': { branch: 'feat/ci', changedCount: 0 },
        }}
        selectedThreadId="t-needs"
        onSelectThread={onSelectThread}
      />
    );

    const nav = screen.getByRole('navigation', { name: 'Triage Inbox' });
    expect(nav).toHaveAttribute('data-sidebar-mode', 'triage-inbox');

    // Needs You -> Running visible; Settled foldable
    const needsSection = screen.getByTestId('triage-section-needsYou');
    const runningSection = screen.getByTestId('triage-section-running');
    expect(within(needsSection).getByText('Approve migration')).toBeInTheDocument();
    expect(within(needsSection).getByText('Alpha')).toBeInTheDocument();
    expect(within(needsSection).getByText(/4 changed/i)).toBeInTheDocument();
    expect(within(runningSection).getByText('Run test matrix')).toBeInTheDocument();
    expect(within(runningSection).getByText('Beta')).toBeInTheDocument();

    // Settled starts collapsed until toggled
    expect(screen.queryByText('Shipped release notes')).not.toBeInTheDocument();

    // ArrowDown moves from Needs You ('t-needs') -> Running ('t-run')
    fireEvent.keyDown(nav, { key: 'ArrowDown' });
    expect(onSelectThread).toHaveBeenCalledWith('t-run');

    // Quick Snooze (1h) on Running thread persists to localStorage and moves it to Snoozed
    fireEvent.click(screen.getByRole('button', { name: 'Snooze Run test matrix' }));
    fireEvent.click(screen.getByRole('button', { name: '1h' }));
    expect(window.localStorage.getItem('kite.triageInboxState.v1')).toContain('t-run');

    // Expand Snoozed and Restore back to active
    fireEvent.click(screen.getByRole('button', { name: /Snoozed/i }));
    const snoozedSection = screen.getByTestId('triage-section-snoozed');
    expect(within(snoozedSection).getByText('Run test matrix')).toBeInTheDocument();

    fireEvent.click(within(snoozedSection).getByRole('button', { name: 'Restore Run test matrix' }));
    expect(within(screen.getByTestId('triage-section-running')).getByText('Run test matrix')).toBeInTheDocument();

    // Quick Settle on unread/active thread moves to Settled
    fireEvent.click(screen.getByRole('button', { name: /Settled/i }));
    expect(screen.getByText('Shipped release notes')).toBeInTheDocument();
  });

  it('mounts thread-row.badge and workspace-row.badge decorators without interfering with row selection', async () => {
    const { registerInstalledMod, resetModRegistryForTests } = await import('../../lib/mods/modRegistry');
    const { enableMod, resetRegionModsState } = await import('../../lib/mods/modRuntime');
    const { batchPublishModHostSlices, resetModHostStoreForTests } = await import('../../lib/mods/modHostContext');
    resetModRegistryForTests();
    resetRegionModsState();
    resetModHostStoreForTests();

    const onSelectThread = vi.fn();
    try {
      const { unmount } = render(
        <ThreadRoster
          threads={[thread({ id: 'th-ctx', title: 'Context Heavy', workspaceId: 'ws' })]}
          workspaces={[workspace]}
          selectedThreadId={null}
          onSelectThread={onSelectThread}
        />
      );
      expect(screen.queryByTestId('row-badges-thread-row.badge-th-ctx')).toBeNull();

      act(() => {
        registerInstalledMod({
          schemaVersion: 2,
          id: 'tr-ctx-mod',
          name: 'Context Meter',
          version: '1.0.0',
          description: 'Context % badge',
          author: 'Kite Code',
          minKiteVersion: '0.1.0',
          category: 'telemetry',
          runtimeKind: 'declarative',
          tags: ['context'],
          iconName: 'gauge',
          allowedRegions: ['thread-row.badge'],
          defaultRegion: 'thread-row.badge',
          dataSources: ['threads'],
          widgets: [{ id: 'w1', kind: 'status-pill', label: 'Context', slots: ['thread-row.badge'] }],
        });
        enableMod('tr-ctx-mod', 'thread-row.badge');
        batchPublishModHostSlices({
          threads: [{ id: 'th-ctx', title: 'Context Heavy', workspaceId: 'ws', status: 'running', contextPct: 74 }],
        });
      });

      const badge = screen.getByTestId('row-badge-thread-row.badge-th-ctx-tr-ctx-mod');
      expect(badge).toHaveTextContent('74%');
      fireEvent.click(badge);
      expect(onSelectThread).not.toHaveBeenCalled();
      unmount();
    } finally {
      resetModRegistryForTests();
      resetRegionModsState();
      resetModHostStoreForTests();
    }
  });

  it('switches ThreadRoster labels, filter menu, and triage inbox copy live between en and es', () => {
    resetAppLocaleForTests('en');
    const threads: RosterThread[] = [
      thread({
        id: 't-pin',
        title: 'Pinned chat',
        pinned: true,
        status: 'idle',
      }),
      thread({
        id: 't-err',
        title: 'Broken chat',
        workspaceId: 'ws',
        status: 'error',
      }),
      thread({
        id: 't-settled',
        title: 'Done chat',
        status: 'idle',
        isSettled: true,
      }),
    ];

    const view = render(
      <ThreadRoster
        threads={threads}
        workspaces={[workspace]}
        onOpenRoutines={vi.fn()}
        onOpenCampaigns={vi.fn()}
        campaignsReadyCount={2}
        archivedCount={3}
      />
    );

    expect(screen.getByPlaceholderText('Search threads…')).toBeInTheDocument();
    expect(screen.getByText('Pinned threads')).toBeInTheDocument();
    expect(screen.getByText('Failed')).toBeInTheDocument();
    expect(screen.getByText('Settled')).toBeInTheDocument();
    expect(screen.getByText('Routines')).toBeInTheDocument();
    expect(screen.queryByText(/Campaigns/i)).toBeNull();
    expect(screen.getByText('Archived threads')).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByPlaceholderText('Buscar hilos…')).toBeInTheDocument();
    expect(screen.getByText('Hilos fijados')).toBeInTheDocument();
    expect(screen.getByText('Error')).toBeInTheDocument();
    expect(screen.getByText('Resueltos')).toBeInTheDocument();
    expect(screen.getByText('Rutinas')).toBeInTheDocument();
    expect(screen.queryByText(/Campañas/i)).toBeNull();
    expect(screen.getByText('Hilos archivados')).toBeInTheDocument();

    view.rerender(
      <ThreadRoster
        sidebarMode="triage-inbox"
        threads={[
          thread({
            id: 't-wait',
            title: 'Waiting task',
            workspaceId: 'ws',
            status: 'waiting',
            pendingApproval: { requestId: 'req-1' },
          }),
        ]}
        workspaces={[workspace]}
      />
    );

    expect(screen.getByRole('navigation', { name: 'Bandeja de entrada' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Buscar en la bandeja…')).toBeInTheDocument();
    expect(screen.getByTestId('triage-section-needsYou')).toHaveTextContent('Requiere tu atención');

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByRole('navigation', { name: 'Triage Inbox' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Search inbox…')).toBeInTheDocument();
    resetAppLocaleForTests();
  });
});

describe('ThreadRoster unified remote threads', () => {
  const remoteNode = {
    id: 'node-vps-1',
    name: 'Ubuntu VPS',
    baseUrl: 'https://vps.example.com',
    deviceId: 'dev-1',
    hostName: 'ubuntu-vps',
    protocol: 'kite-remote/v1',
    appVersion: '0.1.133',
    status: 'connected' as const,
    latencyMs: 22,
    lastConnectedAtUnixMs: 1700000000000,
    lastError: null,
    hasToken: true,
    hostProfile: {
      os: 'linux',
      arch: 'x86_64',
      defaultShell: 'bash',
      guiCapable: false,
      toolchains: ['cargo', 'node'],
      providers: ['claude'],
      mcpServers: [],
      hostName: 'ubuntu-vps',
      appVersion: '0.1.133',
      detectedAtUnixMs: 1700000000000,
    },
  };

  beforeEach(() => {
    resetAppLocaleForTests('en');
    mockUseRemoteNodes.mockReturnValue({ nodes: [], connectedNodes: [] });
    mockUseAllRemoteThreads.mockReturnValue([]);
    mockPrefetchThread.mockReset();
    mockOpenRemoteThread.mockReset();
    mockOpenRemoteWorkspace.mockReset();
  });

  afterEach(() => {
    cleanup();
    resetAppLocaleForTests();
  });

  it('hides the host filter when no remote nodes are paired', () => {
    render(
      <ThreadRoster
        threads={[thread({ id: 'local-1', title: 'Local Thread', workspaceId: 'ws' })]}
        workspaces={[workspace]}
      />,
    );

    expect(screen.queryByTestId('thread-host-filter')).not.toBeInTheDocument();
  });

  it('renders matched VPS threads inside their local project folder, prefetches on hover, and opens via onSelectRemoteThread or openRemoteThread', () => {
    const onSelectRemoteThread = vi.fn();
    mockUseRemoteNodes.mockReturnValue({
      nodes: [remoteNode],
      connectedNodes: [remoteNode],
    });
    mockUseAllRemoteThreads.mockReturnValue([
      {
        node: remoteNode,
        entry: {
          nodeId: 'node-vps-1',
          bootstrap: null,
          workspaces: [{ id: 'rws-kite', name: 'kite', displayName: 'Kite', path: '/srv/kite' }],
          agents: [],
          threads: [
            {
              id: 'rthr-1',
              title: 'VPS Build Fix',
              workspaceId: 'rws-kite',
              status: 'running',
              updatedAtUnixMs: 5000,
            },
          ],
          liveRuns: [{ threadId: 'rthr-1', status: 'running' }],
          pendingApprovals: [],
          hostProfile: remoteNode.hostProfile,
          pendingOutboxCount: 0,
          lastEventSeq: 1,
          syncState: 'idle',
          bootstrappedAtMs: 1700000000000,
          error: null,
          threadDetails: {},
        },
      },
    ]);

    const view = render(
      <ThreadRoster
        threads={[
          thread({
            id: 'local-1',
            title: 'Local UI Work',
            workspaceId: 'ws',
            updatedAtUnixMs: 3000,
          }),
        ]}
        workspaces={[workspace]}
        onSelectRemoteThread={onSelectRemoteThread}
      />,
    );

    const kiteRegion = screen.getByRole('region', { name: 'Kite threads' });
    expect(within(kiteRegion).getByText('Local UI Work')).toBeInTheDocument();
    expect(within(kiteRegion).getByText('VPS Build Fix')).toBeInTheDocument();
    const hostPill = within(kiteRegion).getByText('Ubuntu VPS');
    expect(hostPill).toBeInTheDocument();
    expect(hostPill.closest('.chat-thread-row__host-pill')).toHaveAttribute(
      'title',
      'Ubuntu VPS · linux',
    );

    const remoteBtn = within(kiteRegion).getByRole('button', { name: /VPS Build Fix/i });
    fireEvent.pointerEnter(remoteBtn);
    expect(mockPrefetchThread).toHaveBeenCalledWith('node-vps-1', 'rthr-1');

    fireEvent.click(remoteBtn);
    expect(onSelectRemoteThread).toHaveBeenCalledWith({
      nodeId: 'node-vps-1',
      workspaceId: 'rws-kite',
      threadId: 'rthr-1',
    });

    // Without onSelectRemoteThread prop, falls back to openRemoteThread
    view.rerender(
      <ThreadRoster
        threads={[
          thread({
            id: 'local-1',
            title: 'Local UI Work',
            workspaceId: 'ws',
            updatedAtUnixMs: 3000,
          }),
        ]}
        workspaces={[workspace]}
      />,
    );
    fireEvent.click(
      within(screen.getByRole('region', { name: 'Kite threads' })).getByRole('button', {
        name: /VPS Build Fix/i,
      }),
    );
    expect(mockOpenRemoteThread).toHaveBeenCalledWith({
      nodeId: 'node-vps-1',
      workspaceId: 'rws-kite',
      threadId: 'rthr-1',
    });
  });

  it('does not render host filter bar when remote nodes are paired and renders unmatched VPS-only projects with VPS badge', () => {
    mockUseRemoteNodes.mockReturnValue({
      nodes: [remoteNode],
      connectedNodes: [remoteNode],
    });
    mockUseAllRemoteThreads.mockReturnValue([
      {
        node: remoteNode,
        entry: {
          nodeId: 'node-vps-1',
          bootstrap: null,
          workspaces: [
            { id: 'rws-kite', name: 'kite', displayName: 'Kite', path: '/srv/kite' },
            { id: 'rws-infra', name: 'infra-ops', displayName: 'Infra Ops', path: '/srv/infra-ops' },
          ],
          agents: [],
          threads: [
            {
              id: 'rthr-matched',
              title: 'Matched VPS Thread',
              workspaceId: 'rws-kite',
              status: 'idle',
              updatedAtUnixMs: 4000,
            },
            {
              id: 'rthr-only',
              title: 'Terraform Apply',
              workspaceId: 'rws-infra',
              status: 'idle',
              updatedAtUnixMs: 3500,
            },
          ],
          liveRuns: [],
          pendingApprovals: [],
          hostProfile: remoteNode.hostProfile,
          pendingOutboxCount: 0,
          lastEventSeq: 1,
          syncState: 'idle',
          bootstrappedAtMs: 1700000000000,
          error: null,
          threadDetails: {},
        },
      },
    ]);

    render(
      <ThreadRoster
        threads={[
          thread({
            id: 'local-1',
            title: 'Local UI Work',
            workspaceId: 'ws',
            updatedAtUnixMs: 3000,
          }),
        ]}
        workspaces={[workspace]}
      />,
    );

    expect(screen.queryByTestId('thread-host-filter')).not.toBeInTheDocument();

    // All: both local & remote + VPS-only project visible
    expect(screen.getByText('Local UI Work')).toBeInTheDocument();
    expect(screen.getByText('Matched VPS Thread')).toBeInTheDocument();
    expect(screen.getByText('Infra Ops')).toBeInTheDocument();
    expect(screen.getByText('VPS')).toBeInTheDocument();
    expect(screen.getByText('Terraform Apply')).toBeInTheDocument();
  });

  it('keeps local and remote working threads above finished threads and sorts finished by completion time when matched remote threads exist', () => {
    mockUseRemoteNodes.mockReturnValue({
      nodes: [remoteNode],
      connectedNodes: [remoteNode],
    });
    mockUseAllRemoteThreads.mockReturnValue([
      {
        node: remoteNode,
        entry: {
          nodeId: 'node-vps-1',
          bootstrap: null,
          workspaces: [{ id: 'rws-kite', name: 'kite', displayName: 'Kite', path: '/srv/kite' }],
          agents: [],
          threads: [
            {
              id: 'rthr-run',
              title: 'Remote Working',
              workspaceId: 'rws-kite',
              status: 'running',
              updatedAtUnixMs: 6_000,
            },
            {
              id: 'rthr-old',
              title: 'Remote Old Idle',
              workspaceId: 'rws-kite',
              status: 'idle',
              updatedAtUnixMs: 500,
            },
          ],
          liveRuns: [{ threadId: 'rthr-run', status: 'running' }],
          pendingApprovals: [],
          hostProfile: remoteNode.hostProfile,
          pendingOutboxCount: 0,
          lastEventSeq: 1,
          syncState: 'idle',
          bootstrappedAtMs: 1700000000000,
          error: null,
          threadDetails: {},
        },
      },
    ]);

    render(
      <ThreadRoster
        threads={[
          thread({
            id: 'l-work-new',
            title: 'Local Working New',
            workspaceId: 'ws',
            status: 'running',
            lastTurnAtUnixMs: 10_000,
            updatedAtUnixMs: 10_000,
          }),
          thread({
            id: 'l-work-old-turn',
            title: 'Local Working Older Turn',
            workspaceId: 'ws',
            status: 'running',
            lastTurnAtUnixMs: 1_000,
            updatedAtUnixMs: 9_000,
          }),
          thread({
            id: 'l-done-started-later',
            title: 'Idle Started Later',
            workspaceId: 'ws',
            status: 'idle',
            lastTurnAtUnixMs: 7_000,
            lastCompletedAtUnixMs: 7_100,
            updatedAtUnixMs: 7_100,
          }),
          thread({
            id: 'l-done-finished-later',
            title: 'Idle Finished Later',
            workspaceId: 'ws',
            status: 'idle',
            lastTurnAtUnixMs: 5_000,
            lastCompletedAtUnixMs: 8_500,
            updatedAtUnixMs: 8_500,
          }),
        ]}
        workspaces={[workspace]}
      />,
    );

    const kiteRegion = screen.getByRole('region', { name: 'Kite threads' });
    const titles = Array.from(kiteRegion.querySelectorAll('.chat-thread-row__title')).map(
      (el) => el.textContent,
    );

    expect(titles).toEqual([
      'Local Working New',
      'Remote Working',
      'Local Working Older Turn',
      'Idle Finished Later',
      'Idle Started Later',
      'Remote Old Idle',
    ]);
  });

  it('shows unregistered workingDirectory folder tag in Other threads and exposes Add as project in context menu', async () => {
    resetAppLocaleForTests('en');
    const ipcCore = await import('../../lib/ipc/core');
    const addSpy = vi.spyOn(ipcCore, 'addWorkspaceByPath').mockResolvedValue({
      id: 'ws-mobile-confirmed',
      displayName: 'kite-mobile',
      createdAtUnixMs: 1,
      lastOpenedAtUnixMs: 1,
      pinned: false,
      available: true,
    });
    const onOpenMenu = vi.fn();

    try {
      render(
        <ThreadRoster
          threads={[
            thread({
              id: 'th-mobile-orphan',
              title: 'Fix Mobile Bugs',
              workspaceId: null,
              workingDirectory: 'C:\\Users\\PC\\Desktop\\Proyectos\\kite-mobile',
              status: 'running',
            }),
          ]}
          workspaces={[workspace]}
          onOpenMenu={onOpenMenu}
        />,
      );

      const otherRegion = screen.getByRole('region', { name: 'Other threads' });
      expect(within(otherRegion).getByText('Fix Mobile Bugs')).toBeInTheDocument();
      expect(within(otherRegion).getByText('kite-mobile')).toBeInTheDocument();

      const rowBtn = within(otherRegion).getByRole('button', { name: /^Fix Mobile Bugs,/ });
      fireEvent.contextMenu(rowBtn);
      expect(onOpenMenu).toHaveBeenCalled();

      const menuPayload = onOpenMenu.mock.calls[0][0];
      const flatItems = (menuPayload.sections as Array<Array<{ id: string; title: string; action: () => void }>>).flat();
      const addItem = flatItems.find((item) => item.id === 'add-folder-as-project');
      expect(addItem).toBeDefined();
      expect(addItem?.title).toBe('Add "kite-mobile" as project');

      addItem?.action();
      await act(async () => {
        await Promise.resolve();
      });
      expect(addSpy).toHaveBeenCalledWith('C:\\Users\\PC\\Desktop\\Proyectos\\kite-mobile');
    } finally {
      addSpy.mockRestore();
      resetAppLocaleForTests();
    }
  });

  it('groups workspace threads into collapsible branch/worktree cards under a clean project header with active card highlight', () => {
    const now = Date.now();
    render(
      <ThreadRoster
        selectedThreadId="t-wt"
        workspaces={[
          {
            id: 'ws-kite',
            displayName: 'Kite',
            pinned: false,
            available: true,
            createdAtUnixMs: now,
            lastOpenedAtUnixMs: now,
          },
        ]}
        workspaceGitSummaries={{
          'ws-kite': { branch: 'main', changedCount: 2 },
        }}
        threads={[
          {
            id: 't-default-1',
            title: 'Default thread one',
            workspaceId: 'ws-kite',
            status: 'idle',
            provider: 'antigravity',
            updatedAtUnixMs: now - 1000,
          },
          {
            id: 't-default-2',
            title: 'Default thread two',
            workspaceId: 'ws-kite',
            branch: 'main',
            status: 'idle',
            provider: 'antigravity',
            updatedAtUnixMs: now - 2000,
          },
          {
            id: 't-wt',
            title: 'Worktree feature',
            workspaceId: 'ws-kite',
            worktreePath: '/repos/kite-wt-sidebar',
            status: 'idle',
            provider: 'antigravity',
            updatedAtUnixMs: now - 3000,
          },
          {
            id: 't-branch',
            title: 'Hotfix branch',
            workspaceId: 'ws-kite',
            branch: 'fix/auth-race',
            status: 'idle',
            provider: 'antigravity',
            updatedAtUnixMs: now - 4000,
          },
        ]}
      />,
    );

    const projectHeader = screen.getByRole('button', { name: /^Kite$/ });
    expect(projectHeader).not.toHaveTextContent('main');

    const mainCard = screen.getByTestId('workspace-branch-group-ws-kite-main');
    expect(mainCard).not.toHaveAttribute('data-active');
    expect(screen.getByTestId('workspace-branch-ws-kite')).toHaveTextContent('main');
    expect(mainCard).toHaveTextContent('Default thread one');
    expect(mainCard).toHaveTextContent('Default thread two');
    expect(screen.queryByTestId('thread-branch-t-default-1')).toBeNull();
    expect(screen.queryByTestId('thread-branch-t-default-2')).toBeNull();

    const wtCard = screen.getByTestId('workspace-branch-group-ws-kite-kite-wt-sidebar');
    expect(wtCard).toHaveAttribute('data-active', 'true');
    expect(wtCard).toHaveTextContent('kite-wt-sidebar');
    expect(wtCard).toHaveTextContent('Worktree feature');

    const branchCard = screen.getByTestId('workspace-branch-group-ws-kite-fix-auth-race');
    expect(branchCard).not.toHaveAttribute('data-active');
    expect(branchCard).toHaveTextContent('fix/auth-race');
    expect(branchCard).toHaveTextContent('Hotfix branch');
    expect(screen.queryByTestId('thread-branch-t-branch')).toBeNull();
  });

  it('keeps the sidebar spinner quiet and excludes compacting threads from live counts when status is running with isCompacting', () => {
    const now = Date.now();
    render(
      <ThreadRoster
        workspaces={[
          {
            id: 'ws-kite',
            displayName: 'Kite',
            pinned: false,
            available: true,
            createdAtUnixMs: now,
            lastOpenedAtUnixMs: now,
          },
        ]}
        threads={[
          {
            id: 't-compact',
            title: 'Auto compacting thread',
            workspaceId: 'ws-kite',
            status: 'running',
            isCompacting: true,
            compactionTrigger: 'auto',
            provider: 'antigravity',
            updatedAtUnixMs: now - 1000,
          },
        ]}
      />,
    );

    expect(screen.getByText('Auto compacting thread')).toBeInTheDocument();
    expect(screen.queryByTestId('agent-status-indicator')).toBeNull();
    expect(screen.queryByText(/1 live/i)).toBeNull();
    const rowBtn = screen.getByRole('button', { name: /^Auto compacting thread,/ });
    expect(rowBtn.getAttribute('aria-label')).not.toMatch(/Working/i);
  });

  it('keeps the solid green unread dot visible when an unread finished thread enters auto-compaction', () => {
    const now = Date.now();
    render(
      <ThreadRoster
        workspaces={[
          {
            id: 'ws-kite',
            displayName: 'Kite',
            pinned: false,
            available: true,
            createdAtUnixMs: now,
            lastOpenedAtUnixMs: now,
          },
        ]}
        threads={[
          {
            id: 't-compact-unread',
            title: 'Finished unread auto-compacting thread',
            workspaceId: 'ws-kite',
            status: 'running',
            isCompacting: true,
            compactionTrigger: 'auto',
            unread: true,
            isSettled: false,
            provider: 'antigravity',
            updatedAtUnixMs: now - 1000,
          },
        ]}
      />,
    );

    const rowBtn = screen.getByRole('button', { name: /^Finished unread auto-compacting thread,/ });
    expect(screen.queryByTestId('agent-status-indicator')).toBeNull();
    const dot = rowBtn.querySelector('.chat-thread-row__dot');
    expect(dot).not.toBeNull();
    expect(dot).toHaveClass('chat-thread-row__dot--unread');
    expect(dot).toHaveAttribute('data-unread', 'true');
  });

  it('unifies remote VPS threads inside TriageInboxView across Needs You and Running with compact host pill and hover prefetch', () => {
    const onSelectRemoteThread = vi.fn();
    mockUseRemoteNodes.mockReturnValue({
      nodes: [remoteNode],
      connectedNodes: [remoteNode],
    });
    mockUseAllRemoteThreads.mockReturnValue([
      {
        node: remoteNode,
        entry: {
          nodeId: 'node-vps-1',
          bootstrap: null,
          workspaces: [
            { id: 'rws-kite', name: 'kite', displayName: 'Kite', path: '/srv/kite' },
            { id: 'rws-ops', name: 'ops', displayName: 'Infra Ops', path: '/srv/ops' },
          ],
          agents: [],
          threads: [
            {
              id: 'rthr-approve',
              title: 'Approve VPS Deploy',
              workspaceId: 'rws-kite',
              status: 'waiting',
              pendingApproval: true,
              updatedAtUnixMs: 9_000,
            },
            {
              id: 'rthr-run',
              title: 'Remote Cargo Build',
              workspaceId: 'rws-ops',
              status: 'running',
              updatedAtUnixMs: 8_000,
            },
          ],
          liveRuns: [{ threadId: 'rthr-run', status: 'running' }],
          pendingApprovals: [{ threadId: 'rthr-approve' }],
          hostProfile: remoteNode.hostProfile,
          pendingOutboxCount: 0,
          lastEventSeq: 2,
          syncState: 'idle',
          bootstrappedAtMs: 1700000000000,
          error: null,
          threadDetails: {},
        },
      },
    ]);

    render(
      <ThreadRoster
        sidebarMode="triage-inbox"
        threads={[
          thread({
            id: 'local-run',
            title: 'Local Running Task',
            workspaceId: 'ws',
            status: 'running',
            updatedAtUnixMs: 7_000,
          }),
        ]}
        workspaces={[workspace]}
        selectedRemoteThreadKey="node-vps-1::rthr-approve"
        onSelectRemoteThread={onSelectRemoteThread}
      />,
    );

    const needsSection = screen.getByTestId('triage-section-needsYou');
    expect(within(needsSection).getByText('Approve VPS Deploy')).toBeInTheDocument();
    expect(within(needsSection).getByText('Kite')).toBeInTheDocument();
    expect(within(needsSection).getByText('Ubuntu VPS')).toBeInTheDocument();

    const runningSection = screen.getByTestId('triage-section-running');
    expect(within(runningSection).getByText('Local Running Task')).toBeInTheDocument();
    expect(within(runningSection).getByText('Remote Cargo Build')).toBeInTheDocument();
    expect(within(runningSection).getByText('Infra Ops')).toBeInTheDocument();
    // Local rows do not render a host pill; only remote rows do
    expect(runningSection.querySelectorAll('.chat-thread-row__host-pill')).toHaveLength(1);

    // Live count includes both local and remote running threads
    expect(screen.getByText('2 live')).toBeInTheDocument();

    const remoteRunBtn = within(runningSection).getByRole('button', {
      name: /^Remote Cargo Build,/i,
    });
    fireEvent.pointerEnter(remoteRunBtn);
    expect(mockPrefetchThread).toHaveBeenCalledWith('node-vps-1', 'rthr-run');

    fireEvent.click(remoteRunBtn);
    expect(onSelectRemoteThread).toHaveBeenCalledWith({
      nodeId: 'node-vps-1',
      workspaceId: 'rws-ops',
      threadId: 'rthr-run',
    });
  });
});
