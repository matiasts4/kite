import React, { useEffect, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import {
  openDiffInCenterWorkbench,
  openFileInCenterWorkbench,
} from '../../lib/filePreviewNav';
import {
  createWorkbenchState,
  saveWorkbenchState,
  workbenchReducer,
  type WorkbenchStorageLike,
  type WorkbenchTab,
} from '../../lib/workbench';
import { WorkbenchHost } from './WorkbenchHost';
import { FLOATING_TERMINAL_TOGGLE_EVENT } from './useWorkbenchController';

function createMemoryStorage(): WorkbenchStorageLike {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
    removeItem: (key) => { data.delete(key); },
  };
}

const TrackedTerminal: React.FC<{
  tab: WorkbenchTab;
  onMount?: (key: string) => void;
  onUnmount?: (key: string) => void;
}> = ({ tab, onMount, onUnmount }) => {
  const [count, setCount] = useState(0);
  useEffect(() => {
    onMount?.(tab.resourceKey);
    return () => onUnmount?.(tab.resourceKey);
  }, [onMount, onUnmount, tab.resourceKey]);
  return (
    <div data-testid={`term-surface-${tab.resourceKey}`}>
      <span>{tab.title}</span>
      <button type="button" onClick={() => setCount((value) => value + 1)}>
        Cmd:{count}
      </button>
    </div>
  );
};

function mockPaneRect(el: HTMLElement) {
  el.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      width: 400,
      height: 300,
      right: 400,
      bottom: 300,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;
}

describe('WorkbenchHost', () => {
  it('claims openFileInCenterWorkbench and opens an Editor tab', () => {
    const storage = createMemoryStorage();
    const renderEditor = vi.fn((tab: WorkbenchTab) => (
      <div data-testid="editor-view" data-path={String(tab.metadata?.path ?? '')}>
        {tab.title}
      </div>
    ));

    render(<WorkbenchHost workspaceId="ws-editor" storage={storage} renderEditor={renderEditor} />);

    let claimed = false;
    act(() => {
      claimed = openFileInCenterWorkbench({ path: 'src/App.tsx', line: 12, column: 4 });
    });

    expect(claimed).toBe(true);
    expect(screen.getByRole('tab', { name: 'App.tsx' })).toBeTruthy();
    const editor = screen.getByTestId('editor-view');
    expect(editor.getAttribute('data-path')).toBe('src/App.tsx');
    expect(renderEditor).toHaveBeenCalled();
  });

  it('claims openDiffInCenterWorkbench and opens a Diff tab', () => {
    const storage = createMemoryStorage();
    const renderDiff = vi.fn((tab: WorkbenchTab) => (
      <div
        data-testid="diff-view"
        data-path={String(tab.metadata?.path ?? '')}
        data-staged={String(Boolean(tab.metadata?.staged))}
      >
        {tab.title}
      </div>
    ));

    render(<WorkbenchHost workspaceId="ws-diff" storage={storage} renderDiff={renderDiff} />);

    let claimed = false;
    act(() => {
      claimed = openDiffInCenterWorkbench({ path: 'src/App.tsx', staged: true });
    });

    expect(claimed).toBe(true);
    expect(screen.getByRole('tab', { name: 'Diff: App.tsx' })).toBeTruthy();
    const diff = screen.getByTestId('diff-view');
    expect(diff.getAttribute('data-path')).toBe('src/App.tsx');
    expect(diff.getAttribute('data-staged')).toBe('true');
    expect(renderDiff).toHaveBeenCalled();
  });

  it('toggles FloatingTerminalDrawer via Ctrl+Alt+A and custom event, then docks to center split', () => {
    const storage = createMemoryStorage();
    const initialTab: WorkbenchTab = {
      id: 'tab-thread-main',
      kind: 'thread',
      title: 'Main Thread',
      resourceKey: 'thread:main',
      workspaceId: 'ws-float',
      iconKey: 'thread',
    };

    render(
      <WorkbenchHost
        workspaceId="ws-float"
        storage={storage}
        initialTab={initialTab}
        initialFloatingTabs={[{ id: 'ft-1', title: 'Quick Shell', sessionId: 'sess-quick', cwd: 'C:/repo' }]}
        renderThread={(tab) => <div data-testid="thread-view">{tab.title}</div>}
        renderTerminal={(tab) => <div data-testid={`terminal-view-${tab.resourceKey}`}>{tab.title}</div>}
      />,
    );

    expect(screen.queryByRole('region', { name: 'Floating terminal drawer' })).toBeNull();

    // Open via Ctrl+Alt+A.
    fireEvent.keyDown(window, { key: 'a', ctrlKey: true, altKey: true });
    expect(screen.getByRole('region', { name: 'Floating terminal drawer' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Quick Shell' })).toBeTruthy();

    // Close via Ctrl+Alt+A (ensures no double-toggle).
    fireEvent.keyDown(window, { key: 'a', ctrlKey: true, altKey: true });
    expect(screen.queryByRole('region', { name: 'Floating terminal drawer' })).toBeNull();

    // Open via StatusBar custom event.
    act(() => {
      window.dispatchEvent(new CustomEvent(FLOATING_TERMINAL_TOGGLE_EVENT));
    });
    expect(screen.getByRole('region', { name: 'Floating terminal drawer' })).toBeTruthy();

    // Dock-to-Center promotes the floating terminal into a split tab and closes the drawer.
    fireEvent.click(screen.getByRole('button', { name: 'Dock to Center' }));
    expect(screen.queryByRole('region', { name: 'Floating terminal drawer' })).toBeNull();
    expect(screen.getByTestId('workbench-resizer-horizontal')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Quick Shell' })).toBeTruthy();
    expect(screen.getByTestId('terminal-view-terminal:sess-quick')).toBeTruthy();
    expect(screen.getByTestId('thread-view')).toBeTruthy();
  });

  it('preserves the Terminal DOM instance without remounting during a side-by-side split with a Thread tab', () => {
    const storage = createMemoryStorage();
    const mounts: string[] = [];
    const unmounts: string[] = [];
    const handleMount = (key: string) => { mounts.push(key); };
    const handleUnmount = (key: string) => { unmounts.push(key); };

    let initialState = createWorkbenchState(
      {
        id: 'tab-term-1',
        kind: 'terminal',
        title: 'Build Shell',
        resourceKey: 'terminal:build',
        workspaceId: 'ws-split',
        iconKey: 'terminal',
      },
      { workspaceId: 'ws-split', groupId: 'g1' },
    );
    initialState = workbenchReducer(initialState, {
      type: 'OPEN_TAB',
      groupId: 'g1',
      tab: {
        id: 'tab-thread-1',
        kind: 'thread',
        title: 'Review Thread',
        resourceKey: 'thread:review',
        workspaceId: 'ws-split',
        iconKey: 'thread',
      },
    });
    initialState = workbenchReducer(initialState, {
      type: 'FOCUS_TAB',
      groupId: 'g1',
      tabId: 'tab-term-1',
    });
    saveWorkbenchState(initialState, storage);

    render(
      <WorkbenchHost
        workspaceId="ws-split"
        storage={storage}
        renderThread={(tab) => <div data-testid="thread-pane">{tab.title}</div>}
        renderTerminal={(tab) => (
          <TrackedTerminal
            tab={tab}
            onMount={handleMount}
            onUnmount={handleUnmount}
          />
        )}
      />,
    );

    const terminalNode = screen.getByTestId('term-surface-terminal:build');
    const cmdButton = within(terminalNode).getByRole('button');
    fireEvent.click(cmdButton);
    expect(cmdButton.textContent).toBe('Cmd:1');
    expect(mounts.filter((key) => key === 'terminal:build')).toHaveLength(1);

    // Drag the Terminal tab to the right drop zone to create a side-by-side split with the Thread tab.
    const group = screen.getByTestId('workbench-group-g1');
    mockPaneRect(group);
    fireEvent.dragStart(screen.getByTestId('workbench-tab-tab-term-1'));
    fireEvent(group, new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 390, clientY: 150 }));

    const splitTerminalNode = screen.getByTestId('term-surface-terminal:build');
    expect(splitTerminalNode).toBe(terminalNode);
    expect(screen.getByTestId('workbench-resizer-horizontal')).toBeTruthy();
    expect(screen.getByTestId('thread-pane').textContent).toBe('Review Thread');
    expect(within(splitTerminalNode).getByRole('button').textContent).toBe('Cmd:1');
    expect(mounts.filter((key) => key === 'terminal:build')).toHaveLength(1);
    expect(unmounts).not.toContain('terminal:build');
  });

  it('splits once from a single thread view, then reuses the right pane without extra splits when already split', () => {
    const storage = createMemoryStorage();
    const initialThread: WorkbenchTab = {
      id: 'tab-thread-main',
      kind: 'thread',
      title: 'Main Chat',
      resourceKey: 'thread:main',
      workspaceId: 'ws-smart',
    };

    const first = render(
      <WorkbenchHost
        workspaceId="ws-smart"
        storage={storage}
        initialTab={initialThread}
        renderThread={(tab) => <div data-testid={`thread-${tab.id}`}>{tab.title}</div>}
        renderEditor={(tab) => <div data-testid="editor-preview">{tab.title}</div>}
        renderTerminal={(tab) => <div data-testid="terminal-pane">{tab.title}</div>}
      />,
    );

    // 1) Single conversation view -> splits into 2 panes (left thread, right preview)
    act(() => {
      openFileInCenterWorkbench({ path: 'src/Alpha.tsx', workspaceId: 'ws-smart' });
    });
    expect(screen.getAllByTestId('workbench-resizer-horizontal')).toHaveLength(1);
    expect(screen.getByRole('tab', { name: 'Alpha.tsx' })).toBeTruthy();

    first.unmount();

    // 2) Already split into 2 views (Left = Thread active, Right = Terminal) -> opens preview in Right pane without creating a 3rd pane!
    const storage2 = createMemoryStorage();
    let splitState = createWorkbenchState(
      {
        id: 'tab-thread-a',
        kind: 'thread',
        title: 'Chat A',
        resourceKey: 'thread:a',
        workspaceId: 'ws-two',
      },
      { workspaceId: 'ws-two', groupId: 'left-grp' },
    );
    splitState = workbenchReducer(splitState, {
      type: 'SPLIT_GROUP',
      groupId: 'left-grp',
      direction: 'horizontal',
      newGroupId: 'right-grp',
      newTab: {
        id: 'tab-term-right',
        kind: 'terminal',
        title: 'Shell',
        resourceKey: 'terminal:shell',
        workspaceId: 'ws-two',
      },
    });
    splitState = workbenchReducer(splitState, {
      type: 'FOCUS_GROUP',
      groupId: 'left-grp',
    });
    saveWorkbenchState(splitState, storage2);

    const second = render(
      <WorkbenchHost
        workspaceId="ws-two"
        storage={storage2}
        renderThread={(tab) => <div data-testid={`thread-${tab.id}`}>{tab.title}</div>}
        renderEditor={(tab) => <div data-testid="editor-preview">{tab.title}</div>}
        renderTerminal={(tab) => <div data-testid="terminal-pane">{tab.title}</div>}
      />,
    );

    act(() => {
      openFileInCenterWorkbench({ path: 'src/Beta.tsx', workspaceId: 'ws-two' });
    });

    // Still exactly 1 horizontal resizer (2 panes total), and Beta.tsx lives inside right-grp!
    expect(screen.getAllByTestId('workbench-resizer-horizontal')).toHaveLength(1);
    const rightGroup = screen.getByTestId('workbench-group-right-grp');
    expect(within(rightGroup).getByRole('tab', { name: 'Beta.tsx' })).toBeTruthy();

    second.unmount();

    // 3) Already split into 2 thread views (Left = Thread A, Right = Thread B active) -> reuses right-grp without splitting a 3rd time!
    const storage3 = createMemoryStorage();
    let twoThreadsState = createWorkbenchState(
      {
        id: 'tab-thread-1',
        kind: 'thread',
        title: 'Thread 1',
        resourceKey: 'thread:1',
        workspaceId: 'ws-threads',
      },
      { workspaceId: 'ws-threads', groupId: 'left-t' },
    );
    twoThreadsState = workbenchReducer(twoThreadsState, {
      type: 'SPLIT_GROUP',
      groupId: 'left-t',
      direction: 'horizontal',
      newGroupId: 'right-t',
      newTab: {
        id: 'tab-thread-2',
        kind: 'thread',
        title: 'Thread 2',
        resourceKey: 'thread:2',
        workspaceId: 'ws-threads',
      },
    });
    saveWorkbenchState(twoThreadsState, storage3);

    render(
      <WorkbenchHost
        workspaceId="ws-threads"
        storage={storage3}
        renderThread={(tab) => <div data-testid={`thread-${tab.id}`}>{tab.title}</div>}
        renderEditor={(tab) => <div data-testid="editor-preview">{tab.title}</div>}
      />,
    );

    act(() => {
      openFileInCenterWorkbench({ path: 'src/Gamma.tsx', workspaceId: 'ws-threads' });
    });

    expect(screen.getAllByTestId('workbench-resizer-horizontal')).toHaveLength(1);
    const rightThreadGroup = screen.getByTestId('workbench-group-right-t');
    expect(within(rightThreadGroup).getByRole('tab', { name: 'Gamma.tsx' })).toBeTruthy();
  });
});
