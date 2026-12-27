import React, { useEffect, useReducer, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  createWorkbenchState,
  listAllGroups,
  selectAllMountedResourceKeys,
  workbenchReducer,
  type WorkbenchState,
  type WorkbenchTab,
} from '../../lib/workbench';
import {
  flipLegacyAxis,
  migrateLegacyCodePaneTree,
  migrateLegacyCodeWorkspaceLayout,
  migrateLegacyThreadSplitTree,
} from '../../lib/workbench/legacyMigration';
import type { PaneNode, WorkspaceLayout } from '../code/types';
import type { ThreadSplitNode } from '../views/chat/threadSplitTree';
import {
  RetainedSurfaceHost,
  RetainedSurfaceProvider,
  RetainedSurfaceSlot,
} from './RetainedSurfaceHost';
import { SnapDragOverlay } from './SnapDragOverlay';
import { resolveWorkbenchDropZone, WorkbenchStage } from './WorkbenchStage';

function makeTab(id: string, overrides: Partial<WorkbenchTab> = {}): WorkbenchTab {
  const kind = overrides.kind ?? 'thread';
  return {
    id,
    kind,
    title: overrides.title ?? `Tab ${id}`,
    resourceKey: overrides.resourceKey ?? `${kind}:${id}`,
    ...overrides,
  };
}

function StatefulWorkbenchHarness({
  initialState,
  onMount,
  onUnmount,
  rightDockToggle,
  dragRegionHandlers,
  onActiveTabChange,
  onDropThreadInGroup,
}: {
  initialState: WorkbenchState;
  onMount?: (key: string) => void;
  onUnmount?: (key: string) => void;
  rightDockToggle?: React.ReactNode;
  dragRegionHandlers?: { onMouseDown?: (event: React.MouseEvent<HTMLElement>) => void; onDoubleClick?: (event: React.MouseEvent<HTMLElement>) => void };
  onActiveTabChange?: (tab: WorkbenchTab | null) => void;
  onDropThreadInGroup?: (threadId: string, groupId: string, zone: 'left' | 'right' | 'top' | 'bottom' | 'center') => void;
}) {
  const [state, dispatch] = useReducer(workbenchReducer, initialState);
  const mountedKeys = selectAllMountedResourceKeys(state);

  return (
    <RetainedSurfaceProvider>
      <WorkbenchStage
        state={state}
        dispatch={dispatch}
        rightDockToggle={rightDockToggle}
        dragRegionHandlers={dragRegionHandlers}
        onActiveTabChange={onActiveTabChange}
        onDropThreadInGroup={onDropThreadInGroup}
        renderTabContent={(tab, _groupId, isActive) => (
          <RetainedSurfaceSlot resourceKey={tab.resourceKey} isActive={isActive} />
        )}
      />
      <SnapDragOverlay />
      <RetainedSurfaceHost
        resourceKeys={mountedKeys}
        renderSurface={(resourceKey) => (
          <TrackedSurface
            resourceKey={resourceKey}
            onMount={onMount}
            onUnmount={onUnmount}
          />
        )}
      />
    </RetainedSurfaceProvider>
  );
}

const TrackedSurface: React.FC<{
  resourceKey: string;
  onMount?: (key: string) => void;
  onUnmount?: (key: string) => void;
}> = ({ resourceKey, onMount, onUnmount }) => {
  const [count, setCount] = useState(0);
  useEffect(() => {
    onMount?.(resourceKey);
    return () => onUnmount?.(resourceKey);
  }, [onMount, onUnmount, resourceKey]);
  return (
    <div data-testid={`surface-${resourceKey}`}>
      <span>{resourceKey}</span>
      <button type="button" onClick={() => setCount((c) => c + 1)}>
        Count:{count}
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

describe('WorkbenchStage', () => {
  it('renders recursive horizontal and vertical splits and equalizes on divider double-click', () => {
    let state = createWorkbenchState(makeTab('t1'), { groupId: 'g1' });
    state = workbenchReducer(state, {
      type: 'SPLIT_GROUP',
      groupId: 'g1',
      direction: 'horizontal',
      newTab: makeTab('t2', { kind: 'terminal' }),
      newGroupId: 'g2',
    });
    state = workbenchReducer(state, {
      type: 'SPLIT_GROUP',
      groupId: 'g2',
      direction: 'vertical',
      newTab: makeTab('t3', { kind: 'editor', title: 'app.ts' }),
      newGroupId: 'g3',
    });
    const rootSplitId = state.layout.type === 'split' ? state.layout.id : '';
    state = workbenchReducer(state, { type: 'SET_SPLIT_RATIO', splitId: rootSplitId, ratio: 0.3 });

    render(<StatefulWorkbenchHarness initialState={state} />);
    const rootSplit = screen.getByTestId(`workbench-split-${rootSplitId}`);
    expect(rootSplit.getAttribute('data-split-direction')).toBe('horizontal');
    expect(rootSplit.getAttribute('data-split-ratio')).toBe('0.3');
    expect(screen.getByTestId('workbench-resizer-vertical')).toBeTruthy();

    fireEvent.doubleClick(screen.getByTestId('workbench-resizer-horizontal'));
    expect(screen.getByTestId(`workbench-split-${rootSplitId}`).getAttribute('data-split-ratio')).toBe('0.5');
  });

  it('computes 5-zone drag targets accurately and splits on drop', () => {
    const rect = { left: 100, top: 50, width: 400, height: 300 };
    expect(resolveWorkbenchDropZone(120, 200, rect)).toBe('left');
    expect(resolveWorkbenchDropZone(480, 200, rect)).toBe('right');
    expect(resolveWorkbenchDropZone(300, 60, rect)).toBe('top');
    expect(resolveWorkbenchDropZone(300, 340, rect)).toBe('bottom');
    expect(resolveWorkbenchDropZone(300, 200, rect)).toBe('center');
    expect(resolveWorkbenchDropZone(0, 0, { left: 0, top: 0, width: 0, height: 0 })).toBe('center');

    let state = createWorkbenchState(makeTab('a'), { groupId: 'g1' });
    state = workbenchReducer(state, { type: 'OPEN_TAB', groupId: 'g1', tab: makeTab('b') });
    render(<StatefulWorkbenchHarness initialState={state} />);

    const group = screen.getByTestId('workbench-group-g1');
    mockPaneRect(group);
    fireEvent.dragStart(screen.getByTestId('workbench-tab-b'));
    fireEvent(group, new MouseEvent('dragover', { bubbles: true, cancelable: true, clientX: 390, clientY: 150 }));
    expect(screen.queryByTestId('workbench-drop-overlay')).toBeNull();
    const preview = screen.getByTestId('snap-drag-preview');
    expect(preview.getAttribute('data-drop-surface')).toBe('center');
    expect(preview.getAttribute('data-drop-zone')).toBe('right');
    expect(preview.getAttribute('data-allowed')).toBe('true');
    expect(screen.getByTestId('snap-drag-badge').textContent).toBe('Split Right');
    fireEvent(group, new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 390, clientY: 150 }));

    expect(screen.getByTestId('workbench-resizer-horizontal')).toBeTruthy();
    expect(screen.getAllByRole('tab')).toHaveLength(2);
  });

  it('routes sidebar thread drags onto Center Workbench via onDropThreadInGroup with target zone', () => {
    const onDropThreadInGroup = vi.fn();
    const state = createWorkbenchState(makeTab('t-anchor', { kind: 'thread', title: 'Anchor' }), { groupId: 'g1' });
    render(<StatefulWorkbenchHarness initialState={state} onDropThreadInGroup={onDropThreadInGroup} />);

    const group = screen.getByTestId('workbench-group-g1');
    mockPaneRect(group);
    const dataTransfer = {
      types: ['application/x-kite-thread'],
      getData: (mime: string) => (mime === 'application/x-kite-thread' ? 'thread-2' : ''),
    };
    const dropEvent = new MouseEvent('drop', {
      bubbles: true,
      cancelable: true,
      clientX: 390,
      clientY: 150,
    });
    Object.defineProperty(dropEvent, 'dataTransfer', { value: dataTransfer });
    fireEvent(group, dropEvent);
    expect(onDropThreadInGroup).toHaveBeenCalledWith('thread-2', 'g1', 'right');
  });

  it('supports pointer-driven Center -> RightDock drag with floating tab ghost and bottom horizontal split', () => {
    let state = createWorkbenchState(makeTab('t1', { kind: 'thread', title: 'Thread 1' }), { groupId: 'g1' });
    state = workbenchReducer(state, {
      type: 'OPEN_TAB',
      groupId: 'g1',
      tab: makeTab('term-1', { kind: 'terminal', title: 'PowerShell', metadata: { sessionId: 'pty-7' } }),
    });

    const transfers: Array<{ direction: string; kind: string }> = [];
    const onTransfer = (ev: Event) => {
      const detail = (ev as CustomEvent<{ direction: string; payload: { kind: string } }>).detail;
      transfers.push({ direction: detail.direction, kind: detail.payload.kind });
    };
    window.addEventListener('kite:workbench:snap-transfer', onTransfer);

    try {
      render(
        <div>
          <StatefulWorkbenchHarness initialState={state} />
          <aside data-testid="app-browser-sidebar" data-scope-key="thread:t1" data-dock-tab-count="2">
            <div className="side-panel-header" />
            <div className="app-browser-sidebar__page" />
          </aside>
        </div>,
      );

      const group = screen.getByTestId('workbench-group-g1');
      const dock = screen.getByTestId('app-browser-sidebar');
      const dockHeader = dock.querySelector('.side-panel-header') as HTMLElement;
      const dockPage = dock.querySelector('.app-browser-sidebar__page') as HTMLElement;
      mockPaneRect(group);
      dock.getBoundingClientRect = () =>
        ({ left: 420, top: 0, width: 320, height: 300, right: 740, bottom: 300, x: 420, y: 0, toJSON: () => ({}) }) as DOMRect;
      dockHeader.getBoundingClientRect = () =>
        ({ left: 420, top: 0, width: 320, height: 36, right: 740, bottom: 36, x: 420, y: 0, toJSON: () => ({}) }) as DOMRect;
      dockPage.getBoundingClientRect = () =>
        ({ left: 420, top: 36, width: 320, height: 264, right: 740, bottom: 300, x: 420, y: 36, toJSON: () => ({}) }) as DOMRect;

      const termTab = screen.getByTestId('workbench-tab-term-1');
      fireEvent.pointerDown(termTab, { button: 0, isPrimary: true, pointerId: 1, clientX: 120, clientY: 18 });
      // Drag into lower band of Center group -> bottom horizontal split preview + lifted floating tab
      fireEvent(window, new MouseEvent('pointermove', { bubbles: true, clientX: 200, clientY: 265 }) as unknown as PointerEvent);
      // PointerEvent polyfill in jsdom needs pointerId matching the down event
      const moveBottom = Object.assign(new MouseEvent('pointermove', { bubbles: true, clientX: 200, clientY: 265 }), { pointerId: 1 });
      fireEvent(window, moveBottom);
      expect(termTab.getAttribute('data-dragging')).toBe('true');
      expect(screen.getByTestId('snap-drag-cursor-pill').textContent).toContain('PowerShell');
      expect(screen.getByTestId('snap-drag-preview').getAttribute('data-drop-zone')).toBe('bottom');

      // Continue dragging over RightDock -> snaps to right-dock and transfers on release
      const moveDock = Object.assign(new MouseEvent('pointermove', { bubbles: true, clientX: 520, clientY: 120 }), { pointerId: 1 });
      fireEvent(window, moveDock);
      expect(screen.getByTestId('snap-drag-preview').getAttribute('data-drop-surface')).toBe('right-dock');
      expect(screen.getByTestId('snap-drag-preview').getAttribute('data-allowed')).toBe('true');

      const upDock = Object.assign(new MouseEvent('pointerup', { bubbles: true, clientX: 520, clientY: 120 }), { pointerId: 1 });
      fireEvent(window, upDock);
      expect(transfers).toEqual([{ direction: 'to-right-dock', kind: 'terminal' }]);
    } finally {
      window.removeEventListener('kite:workbench:snap-transfer', onTransfer);
    }
  });

  it('keeps retained surfaces mounted across split, tab switch, and unmounts strictly on close', () => {
    const mounts: string[] = [];
    const unmounts: string[] = [];
    let state = createWorkbenchState(makeTab('term-1', { kind: 'terminal', title: 'Main Shell' }), {
      groupId: 'g1',
    });
    state = workbenchReducer(state, {
      type: 'OPEN_TAB',
      groupId: 'g1',
      tab: makeTab('thr-1', { kind: 'thread', title: 'Alpha Thread' }),
    });
    state = workbenchReducer(state, { type: 'FOCUS_TAB', groupId: 'g1', tabId: 'term-1' });

    render(
      <StatefulWorkbenchHarness
        initialState={state}
        onMount={(key) => mounts.push(key)}
        onUnmount={(key) => unmounts.push(key)}
      />,
    );

    const counterBtn = within(screen.getByTestId('surface-terminal:term-1')).getByRole('button');
    fireEvent.click(counterBtn);
    expect(counterBtn.textContent).toBe('Count:1');
    expect(mounts.filter((k) => k === 'terminal:term-1')).toHaveLength(1);

    // Switch tab -> terminal stays mounted inside parking bin.
    fireEvent.click(screen.getByRole('tab', { name: 'Alpha Thread' }));
    expect(unmounts).not.toContain('terminal:term-1');
    expect(screen.getByTestId('surface-terminal:term-1').textContent).toContain('Count:1');

    // Move terminal into a right split -> still zero remount and state preserved.
    const group = screen.getByTestId('workbench-group-g1');
    mockPaneRect(group);
    fireEvent.dragStart(screen.getByTestId('workbench-tab-term-1'));
    fireEvent.drop(group, { clientX: 390, clientY: 150 });
    expect(mounts.filter((k) => k === 'terminal:term-1')).toHaveLength(1);
    expect(unmounts).not.toContain('terminal:term-1');
    expect(within(screen.getByTestId('surface-terminal:term-1')).getByRole('button').textContent).toBe('Count:1');

    // Explicitly close terminal tab -> surface unmounts cleanly.
    fireEvent.click(screen.getByTestId('tab-close-term-1'));
    expect(unmounts).toContain('terminal:term-1');
    expect(screen.queryByTestId('surface-terminal:term-1')).toBeNull();
  });

  it('opens Terminal, Thread, Editor, Diff, and Browser tabs via the + Omnibox', () => {
    const state = createWorkbenchState(undefined, { groupId: 'g-root' });
    render(<StatefulWorkbenchHarness initialState={state} />);
    expect(screen.getByTestId('workbench-empty-pane')).toBeTruthy();

    const trigger = screen.getByTestId('workbench-create-menu-trigger');

    // Terminal via shell submenu.
    fireEvent.click(trigger);
    fireEvent.click(screen.getByTestId('create-menu-item-create:terminal'));
    fireEvent.click(screen.getByTestId('create-menu-item-shell:powershell'));
    expect(screen.getByRole('tab', { name: 'PowerShell' })).toBeTruthy();

    // Thread, Editor, Diff, Browser.
    fireEvent.click(trigger);
    fireEvent.click(screen.getByTestId('create-menu-item-create:thread'));
    expect(screen.getByRole('tab', { name: 'New Thread' })).toBeTruthy();

    fireEvent.click(trigger);
    fireEvent.click(screen.getByTestId('create-menu-item-create:editor'));
    expect(screen.getByRole('tab', { name: 'Untitled' })).toBeTruthy();

    fireEvent.click(trigger);
    fireEvent.click(screen.getByTestId('create-menu-item-create:diff'));
    expect(screen.getByRole('tab', { name: 'Diffs' })).toBeTruthy();

    fireEvent.click(trigger);
    fireEvent.click(screen.getByTestId('create-menu-item-create:browser'));
    expect(screen.getByRole('tab', { name: 'Browser' })).toBeTruthy();
  });

  it('propagates top-left and top-right chrome edges and renders rightDockToggle only in top-right strip', () => {
    const toggle = <button type="button" data-testid="mock-right-dock-toggle">Dock</button>;
    const singleState = createWorkbenchState(makeTab('s1'), { groupId: 'solo' });
    const { unmount } = render(
      <StatefulWorkbenchHarness initialState={singleState} rightDockToggle={toggle} />,
    );
    const soloStrip = within(screen.getByTestId('workbench-group-solo')).getByTestId('workbench-tab-strip');
    expect(soloStrip.getAttribute('data-top-left-chrome')).toBe('true');
    expect(soloStrip.getAttribute('data-top-right-chrome')).toBe('true');
    expect(soloStrip.hasAttribute('data-tauri-drag-region')).toBe(true);
    expect(within(soloStrip).getByTestId('mock-right-dock-toggle')).toBeTruthy();
    unmount();

    // Horizontal split (g1 | g2) with vertical split inside g2 (g2 / g3)
    let nestedState = createWorkbenchState(makeTab('t1'), { groupId: 'g1' });
    nestedState = workbenchReducer(nestedState, {
      type: 'SPLIT_GROUP',
      groupId: 'g1',
      direction: 'horizontal',
      newTab: makeTab('t2'),
      newGroupId: 'g2',
    });
    nestedState = workbenchReducer(nestedState, {
      type: 'SPLIT_GROUP',
      groupId: 'g2',
      direction: 'vertical',
      newTab: makeTab('t3'),
      newGroupId: 'g3',
    });

    const dragMouseDown = vi.fn();
    render(
      <StatefulWorkbenchHarness
        initialState={nestedState}
        rightDockToggle={toggle}
        dragRegionHandlers={{ onMouseDown: dragMouseDown }}
      />,
    );

    const g1Strip = within(screen.getByTestId('workbench-group-g1')).getByTestId('workbench-tab-strip');
    const g2Strip = within(screen.getByTestId('workbench-group-g2')).getByTestId('workbench-tab-strip');
    const g3Strip = within(screen.getByTestId('workbench-group-g3')).getByTestId('workbench-tab-strip');

    expect(g1Strip.getAttribute('data-top-left-chrome')).toBe('true');
    expect(g1Strip.getAttribute('data-top-right-chrome')).toBeNull();
    expect(g1Strip.hasAttribute('data-tauri-drag-region')).toBe(true);
    expect(within(g1Strip).queryByTestId('mock-right-dock-toggle')).toBeNull();

    expect(g2Strip.getAttribute('data-top-left-chrome')).toBeNull();
    expect(g2Strip.getAttribute('data-top-right-chrome')).toBe('true');
    expect(g2Strip.hasAttribute('data-tauri-drag-region')).toBe(true);
    const dockToggle = within(g2Strip).getByTestId('mock-right-dock-toggle');
    expect(dockToggle.closest('[data-no-drag]')).toBeTruthy();

    expect(g3Strip.getAttribute('data-top-left-chrome')).toBeNull();
    expect(g3Strip.getAttribute('data-top-right-chrome')).toBeNull();
    expect(g3Strip.hasAttribute('data-tauri-drag-region')).toBe(false);
    expect(within(g3Strip).queryByTestId('mock-right-dock-toggle')).toBeNull();

    // Clicking dock toggle or tab must not trigger native window drag
    fireEvent.mouseDown(dockToggle, { buttons: 1 });
    fireEvent.mouseDown(within(g1Strip).getByTestId('workbench-tab-t1'), { buttons: 1 });
    expect(dragMouseDown).not.toHaveBeenCalled();

    // Dragging empty drag space on top chrome strip triggers drag handler once
    fireEvent.mouseDown(within(g1Strip).getByTestId('workbench-tab-strip-drag-space'), { buttons: 1 });
    expect(dragMouseDown).toHaveBeenCalledTimes(1);
  });

  it('propagates both chrome flags to the top pane of a root vertical split', () => {
    const toggle = <button type="button" data-testid="mock-right-dock-toggle">Dock</button>;
    let state = createWorkbenchState(makeTab('top-tab'), { groupId: 'top' });
    state = workbenchReducer(state, {
      type: 'SPLIT_GROUP',
      groupId: 'top',
      direction: 'vertical',
      newTab: makeTab('bot-tab'),
      newGroupId: 'bottom',
    });

    render(<StatefulWorkbenchHarness initialState={state} rightDockToggle={toggle} />);
    const topStrip = within(screen.getByTestId('workbench-group-top')).getByTestId('workbench-tab-strip');
    const bottomStrip = within(screen.getByTestId('workbench-group-bottom')).getByTestId('workbench-tab-strip');

    expect(topStrip.getAttribute('data-top-left-chrome')).toBe('true');
    expect(topStrip.getAttribute('data-top-right-chrome')).toBe('true');
    expect(within(topStrip).getByTestId('mock-right-dock-toggle')).toBeTruthy();

    expect(bottomStrip.getAttribute('data-top-left-chrome')).toBeNull();
    expect(bottomStrip.getAttribute('data-top-right-chrome')).toBeNull();
    expect(bottomStrip.hasAttribute('data-tauri-drag-region')).toBe(false);
    expect(within(bottomStrip).queryByTestId('mock-right-dock-toggle')).toBeNull();
  });

  it('marks the middle pane of a 3-column horizontal split as a deep top-edge drag region while blocking tabs and trailing controls', () => {
    let state = createWorkbenchState(makeTab('t1'), { groupId: 'left' });
    state = workbenchReducer(state, {
      type: 'SPLIT_GROUP',
      groupId: 'left',
      direction: 'horizontal',
      newTab: makeTab('t2'),
      newGroupId: 'mid',
    });
    state = workbenchReducer(state, {
      type: 'SPLIT_GROUP',
      groupId: 'mid',
      direction: 'horizontal',
      newTab: makeTab('t3'),
      newGroupId: 'right',
    });

    render(<StatefulWorkbenchHarness initialState={state} />);
    const leftStrip = within(screen.getByTestId('workbench-group-left')).getByTestId('workbench-tab-strip');
    const midStrip = within(screen.getByTestId('workbench-group-mid')).getByTestId('workbench-tab-strip');
    const rightStrip = within(screen.getByTestId('workbench-group-right')).getByTestId('workbench-tab-strip');

    expect(leftStrip).toHaveAttribute('data-tauri-drag-region', 'deep');
    expect(midStrip).toHaveAttribute('data-tauri-drag-region', 'deep');
    expect(rightStrip).toHaveAttribute('data-tauri-drag-region', 'deep');
    expect(within(leftStrip).getByTestId('workbench-tab-t1')).toHaveAttribute(
      'data-tauri-drag-region',
      'false',
    );
    expect(leftStrip.querySelector('.workbench-tab-strip__trailing')).toHaveAttribute(
      'data-tauri-drag-region',
      'false',
    );
  });

  it('opens an empty split launcher on split button click and emits active tab changes', () => {
    const onActiveTabChange = vi.fn();
    let state = createWorkbenchState(makeTab('a', { title: 'Tab A' }), { groupId: 'g1' });
    state = workbenchReducer(state, {
      type: 'OPEN_TAB',
      groupId: 'g1',
      tab: makeTab('b', { title: 'Tab B' }),
    });

    render(
      <StatefulWorkbenchHarness initialState={state} onActiveTabChange={onActiveTabChange} />,
    );
    expect(onActiveTabChange).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'b' }));

    fireEvent.click(screen.getByRole('tab', { name: 'Tab A' }));
    expect(onActiveTabChange).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'a' }));

    fireEvent.click(screen.getByTestId('workbench-split-right'));
    expect(screen.getByTestId('workbench-empty-pane')).toBeTruthy();
    expect(onActiveTabChange).toHaveBeenLastCalledWith(null);

    const closePaneBtn = screen.getByTestId('workbench-close-pane');
    expect(closePaneBtn).toHaveAttribute('aria-label', 'Close pane');
    fireEvent.click(closePaneBtn);
    expect(screen.queryByTestId('workbench-empty-pane')).toBeNull();
    expect(screen.queryByTestId('workbench-close-pane')).toBeNull();
  });

  it('exposes pane "..." menu and tab right-click context menu with close left/right/others/all actions', () => {
    let state = createWorkbenchState(makeTab('t1', { title: 'Tab 1' }), { groupId: 'g1' });
    state = workbenchReducer(state, { type: 'OPEN_TAB', groupId: 'g1', tab: makeTab('t2', { title: 'Tab 2' }) });
    state = workbenchReducer(state, { type: 'OPEN_TAB', groupId: 'g1', tab: makeTab('t3', { title: 'Tab 3' }) });
    state = workbenchReducer(state, { type: 'OPEN_TAB', groupId: 'g1', tab: makeTab('t4', { title: 'Tab 4' }) });

    render(<StatefulWorkbenchHarness initialState={state} />);

    // Right-click Tab 2 -> Close to the right
    fireEvent.contextMenu(screen.getByTestId('workbench-tab-t2'));
    expect(screen.getByTestId('workbench-tab-context-menu')).toBeTruthy();
    fireEvent.click(screen.getByTestId('workbench-menu-close-right'));
    expect(screen.queryByTestId('workbench-tab-t3')).toBeNull();
    expect(screen.queryByTestId('workbench-tab-t4')).toBeNull();
    expect(screen.getByTestId('workbench-tab-t1')).toBeTruthy();
    expect(screen.getByTestId('workbench-tab-t2')).toBeTruthy();

    // Open pane "..." menu -> Close to the left (active is t2) -> leaves only t2
    fireEvent.click(screen.getByTestId('workbench-pane-menu-trigger'));
    expect(screen.getByTestId('workbench-pane-menu')).toBeTruthy();
    fireEvent.click(screen.getByTestId('workbench-menu-close-left'));
    expect(screen.queryByTestId('workbench-tab-t1')).toBeNull();
    expect(screen.getByTestId('workbench-tab-t2')).toBeTruthy();

    // Open pane "..." menu -> Close all in pane -> shows empty pane launcher
    fireEvent.click(screen.getByTestId('workbench-pane-menu-trigger'));
    fireEvent.click(screen.getByTestId('workbench-menu-close-all'));
    expect(screen.getByTestId('workbench-empty-pane')).toBeTruthy();
  });
});

describe('legacyMigration', () => {
  it('inverts legacy divider axes to CSS flex-direction semantics', () => {
    expect(flipLegacyAxis('vertical')).toBe('horizontal');
    expect(flipLegacyAxis('horizontal')).toBe('vertical');
  });

  it('migrates n-ary ThreadSplitNode trees with axis flip, null leaves, and ratio preservation', () => {
    const legacy: ThreadSplitNode = {
      type: 'split',
      id: 'ts-root',
      axis: 'vertical',
      ratios: [0.2, 0.3, 0.5],
      children: [
        { type: 'leaf', id: 'l1', threadId: 'thr-1' },
        { type: 'leaf', id: 'l2', threadId: 'thr-2' },
        { type: 'leaf', id: 'l3', threadId: null },
      ],
    };

    const migrated = migrateLegacyThreadSplitTree(legacy, {
      workspaceId: 'ws-1',
      threadTitles: { 'thr-1': 'First', 'thr-2': 'Second' },
    });
    expect(migrated.type).toBe('split');
    if (migrated.type !== 'split') return;
    expect(migrated.direction).toBe('horizontal');
    expect(migrated.ratio).toBeCloseTo(0.2, 5);
    expect(migrated.second.type).toBe('split');
    if (migrated.second.type === 'split') {
      expect(migrated.second.direction).toBe('horizontal');
      expect(migrated.second.ratio).toBeCloseTo(0.375, 5);
    }

    const groups = listAllGroups(migrated);
    expect(groups).toHaveLength(3);
    expect(groups[0].tabs[0]).toMatchObject({ kind: 'thread', title: 'First', resourceKey: 'thread:thr-1', workspaceId: 'ws-1' });
    expect(groups[1].tabs[0]).toMatchObject({ kind: 'thread', title: 'Second', resourceKey: 'thread:thr-2' });
    expect(groups[2].tabs).toEqual([]);
  });

  it('migrates CodeWorkspace PaneNode & WorkspaceLayout with axis flip and clamped ratios', () => {
    const root: PaneNode = {
      type: 'split',
      id: 'cp-root',
      axis: 'horizontal',
      ratios: [0.02, 0.98],
      children: [
        { type: 'leaf', id: 'p1', occupant: { kind: 'terminal', sessionId: 's1', label: 'Build Shell', engine: 'pwsh' } },
        { type: 'leaf', id: 'p2', occupant: { kind: 'thread', threadId: 'thr-9', title: 'Review' } },
      ],
    };
    const migratedNode = migrateLegacyCodePaneTree(root, { workspaceId: 'ws-code' });
    expect(migratedNode.type).toBe('split');
    if (migratedNode.type === 'split') {
      expect(migratedNode.direction).toBe('vertical');
      expect(migratedNode.ratio).toBe(0.15);
    }

    const layout: WorkspaceLayout = {
      schemaVersion: 1,
      workspaceId: 'ws-code',
      activeTabId: 'wt-1',
      fullscreenLeafId: 'p2',
      tabs: [{ id: 'wt-1', title: 'Main', root, focusedLeafId: 'p1' }],
    };
    const migratedState = migrateLegacyCodeWorkspaceLayout(layout);
    expect(migratedState.workspaceId).toBe('ws-code');
    expect(migratedState.activeGroupId).toBe('p1');
    expect(migratedState.maximizedGroupId).toBe('p2');
    expect(selectAllMountedResourceKeys(migratedState)).toEqual(['terminal:s1', 'thread:thr-9']);
  });
});

describe('RetainedSurfaceHost lazy cold-restore & single rAF notify (S4)', () => {
  it('dispatches kite:retained-surface-attached once via requestAnimationFrame (no duplicate sync fire)', () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    const origRaf = window.requestAnimationFrame;
    const origCancelRaf = window.cancelAnimationFrame;
    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    window.cancelAnimationFrame = vi.fn();

    const attached: string[] = [];
    const onAttached = (e: Event) => {
      attached.push((e as CustomEvent<{ resourceKey: string }>).detail.resourceKey);
    };
    window.addEventListener('kite:retained-surface-attached', onAttached);

    try {
      render(
        <RetainedSurfaceProvider>
          <RetainedSurfaceSlot resourceKey="terminal:once" isActive />
          <RetainedSurfaceHost
            resourceKeys={['terminal:once']}
            activeResourceKeys={['terminal:once']}
            renderSurface={(key) => <div data-testid={`once-${key}`}>{key}</div>}
          />
        </RetainedSurfaceProvider>,
      );

      // Zero synchronous fire before rAF ticks.
      expect(attached).toEqual([]);
      act(() => {
        for (const cb of rafCallbacks.splice(0)) cb(16);
      });
      expect(attached).toEqual(['terminal:once']);
    } finally {
      window.removeEventListener('kite:retained-surface-attached', onAttached);
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCancelRaf;
    }
  });

  it('mounts only priorityKeys in frame 1, defers active companions post-paint, and skips inactive tabs until focused', async () => {
    const mounted: string[] = [];
    const onMount = (key: string) => { mounted.push(key); };

    const { rerender } = render(
      <RetainedSurfaceProvider>
        <RetainedSurfaceHost
          resourceKeys={['primary-chat-singleton', 'browser:active', 'terminal:bg']}
          activeResourceKeys={['primary-chat-singleton', 'browser:active']}
          priorityKeys={['primary-chat-singleton']}
          deferSecondary
          renderSurface={(key) => <TrackedSurface resourceKey={key} onMount={onMount} />}
        />
      </RetainedSurfaceProvider>,
    );

    // Frame 1: ONLY priority primary chat mounts.
    expect(mounted).toEqual(['primary-chat-singleton']);
    expect(screen.queryByTestId('surface-browser:active')).toBeNull();
    expect(screen.queryByTestId('surface-terminal:bg')).toBeNull();

    // Post-paint rAF + idle/timeout mounts active companion pane, NOT inactive background tab.
    await waitFor(() => {
      expect(mounted).toContain('browser:active');
    });
    expect(screen.queryByTestId('surface-terminal:bg')).toBeNull();

    // Focusing background tab mounts it lazily and retains already-mounted surfaces.
    rerender(
      <RetainedSurfaceProvider>
        <RetainedSurfaceHost
          resourceKeys={['primary-chat-singleton', 'browser:active', 'terminal:bg']}
          activeResourceKeys={['primary-chat-singleton', 'terminal:bg']}
          priorityKeys={['primary-chat-singleton']}
          deferSecondary
          renderSurface={(key) => <TrackedSurface resourceKey={key} onMount={onMount} />}
        />
      </RetainedSurfaceProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId('surface-terminal:bg')).toBeTruthy();
    }, { timeout: 2000 });
    expect(screen.getByTestId('surface-browser:active')).toBeTruthy();
    expect(mounted.filter((k) => k === 'primary-chat-singleton')).toHaveLength(1);
  });
});
