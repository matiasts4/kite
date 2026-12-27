import { afterEach, describe, expect, it, vi } from 'vitest';

const releaseTerminalMock = vi.fn();
const invokeCommandMock = vi.fn((..._args: unknown[]) => Promise.resolve());
vi.mock('../../lib/ipc', () => ({
  invokeCommand: (...args: unknown[]) => invokeCommandMock(...args),
  isTauriEnvironment: () => true,
}));
vi.mock('../views/terminal/terminalSessionRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../views/terminal/terminalSessionRegistry')>();
  return {
    ...actual,
    releaseTerminal: (...args: unknown[]) => releaseTerminalMock(...args),
  };
});

import {
  createWorkbenchState,
  listAllGroups,
  listAllTabs,
  loadWorkbenchState,
  saveWorkbenchState,
  workbenchReducer,
  type WorkbenchStorageLike,
  type WorkbenchTab,
} from '../../lib/workbench';
import {
  ensureDockScopeTab,
  getDockScopeState,
  resetDockScopeStoreForTest,
  setDockScopeWidth,
  setSideDockSplitRatio,
} from '../dock/dockScopeStore';
import {
  acquireTerminalPresentation,
  activeMountedSessions,
  finalizeTerminalPresentationUnmount,
  getTerminalPresentationCount,
  mountedPresentationCounts,
} from '../views/terminal/terminalSessionRegistry';
import {
  buildThreadDropAction,
  detachDockTabWithoutKill,
  transferDockTabToWorkbench,
  transferWorkbenchTabToRightDock,
} from './workbenchTabTransfer';

function createMemoryStorage(): WorkbenchStorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value); },
    removeItem: (key) => { map.delete(key); },
  };
}

const dummyRect = { left: 0, top: 0, width: 400, height: 600 };

describe('workbenchTabTransfer', () => {
  afterEach(() => {
    localStorage.clear();
    resetDockScopeStoreForTest();
    releaseTerminalMock.mockClear();
    invokeCommandMock.mockClear();
    mountedPresentationCounts.clear();
    activeMountedSessions.clear();
  });

  it('transfers terminal and diffs bidirectionally while preserving terminalSessionId without killing PTY', () => {
    const initialTermTab: WorkbenchTab = {
      id: 'tab-terminal-pty-42',
      kind: 'terminal',
      title: 'Build Shell',
      resourceKey: 'terminal:pty-42',
      workspaceId: 'ws-1',
      iconKey: 'terminal',
      metadata: { sessionId: 'pty-42', shell: 'powershell' },
    };
    let wbState = createWorkbenchState(initialTermTab, { workspaceId: 'thread:t-1', groupId: 'grp-1' });
    const dispatch = (action: Parameters<typeof workbenchReducer>[1]) => {
      wbState = workbenchReducer(wbState, action);
    };

    // Center -> RightDock (bottom split)
    const movedToDock = transferWorkbenchTabToRightDock({
      payload: {
        kind: 'terminal',
        sourceSurface: 'center',
        title: 'Build Shell',
        tabId: initialTermTab.id,
        groupId: 'grp-1',
        terminalSessionId: 'pty-42',
        terminalEngine: 'powershell',
      },
      target: {
        surface: 'right-dock',
        zone: 'dock-split-bottom',
        scopeKey: 'thread:t-1',
        previewRect: dummyRect,
        allowed: true,
        label: 'Move & Split Right Dock',
      },
      fallbackScopeKey: 'thread:t-1',
      dispatch,
    });

    expect(movedToDock).toBe(true);
    expect(listAllTabs(wbState.layout)).toHaveLength(0);
    const dockAfter = getDockScopeState('thread:t-1');
    expect(dockAfter.visible).toBe(true);
    expect(dockAfter.tabs.some((t) => t.id === 'terminal:pty-42' && t.terminalSessionId === 'pty-42')).toBe(true);
    expect(dockAfter.sideDockSplit.enabled).toBe(true);
    expect(dockAfter.sideDockSplit.secondaryTabId).toBe('terminal:pty-42');
    expect(releaseTerminalMock).not.toHaveBeenCalled();

    // RightDock -> Center (horizontal split right) keeps live sessionId & does NOT call releaseTerminal
    const movedBack = transferDockTabToWorkbench({
      payload: {
        kind: 'terminal',
        sourceSurface: 'right-dock',
        title: 'Build Shell',
        tabId: 'terminal:pty-42',
        terminalSessionId: 'pty-42',
        terminalEngine: 'powershell',
      },
      target: {
        surface: 'center',
        zone: 'right',
        groupId: 'grp-1',
        previewRect: dummyRect,
        allowed: true,
        label: 'Split Right',
      },
      sourceScopeKey: 'thread:t-1',
      fallbackWorkspaceId: 'ws-1',
      layout: wbState.layout,
      dispatch,
    });

    expect(movedBack).toBe(true);
    expect(listAllGroups(wbState.layout)).toHaveLength(1);
    expect(listAllTabs(wbState.layout)).toHaveLength(1);
    expect(listAllTabs(wbState.layout)[0].metadata?.sessionId).toBe('pty-42');
    expect(getDockScopeState('thread:t-1').tabs.some((t) => t.id === 'terminal:pty-42')).toBe(false);
    expect(releaseTerminalMock).not.toHaveBeenCalled();

    // Direct detach helper also preserves live PTY
    ensureDockScopeTab('thread:t-1', { id: 'terminal:pty-99', kind: 'terminal', terminalSessionId: 'pty-99' }, { activate: true });
    detachDockTabWithoutKill('thread:t-1', 'terminal:pty-99');
    expect(getDockScopeState('thread:t-1').tabs.some((t) => t.id === 'terminal:pty-99')).toBe(false);
    expect(releaseTerminalMock).not.toHaveBeenCalled();

    // Diffs bidirectional
    ensureDockScopeTab('thread:t-1', { id: 'diffs', kind: 'diffs' }, { activate: true });
    expect(
      transferDockTabToWorkbench({
        payload: { kind: 'diffs', sourceSurface: 'right-dock', title: 'Diffs', tabId: 'diffs' },
        target: { surface: 'center', zone: 'left', groupId: 'grp-1', previewRect: dummyRect, allowed: true, label: 'Split Left' },
        sourceScopeKey: 'thread:t-1',
        fallbackWorkspaceId: 'ws-1',
        layout: wbState.layout,
        dispatch,
      }),
    ).toBe(true);
    expect(listAllGroups(wbState.layout)).toHaveLength(2);
    expect(listAllTabs(wbState.layout).some((t) => t.kind === 'diff')).toBe(true);
    expect(getDockScopeState('thread:t-1').tabs.some((t) => t.id === 'diffs')).toBe(false);

    // Mobile Emulator bidirectional transfer across RightDock split <-> Center Workbench split
    ensureDockScopeTab('thread:t-1', { id: 'mobile', kind: 'mobile' }, { activate: true });
    expect(
      transferDockTabToWorkbench({
        payload: { kind: 'mobile', sourceSurface: 'right-dock', title: 'Mobile', tabId: 'mobile' },
        target: { surface: 'center', zone: 'right', groupId: 'grp-1', previewRect: dummyRect, allowed: true, label: 'Split Right' },
        sourceScopeKey: 'thread:t-1',
        fallbackWorkspaceId: 'ws-1',
        layout: wbState.layout,
        dispatch,
      }),
    ).toBe(true);
    expect(listAllTabs(wbState.layout).some((t) => t.kind === 'mobile')).toBe(true);
    expect(getDockScopeState('thread:t-1').tabs.some((t) => t.id === 'mobile')).toBe(false);

    const mobileTab = listAllTabs(wbState.layout).find((t) => t.kind === 'mobile')!;
    const mobileGroup = listAllGroups(wbState.layout).find((g) => g.tabs.some((t) => t.id === mobileTab.id))!;
    expect(
      transferWorkbenchTabToRightDock({
        payload: { kind: 'mobile', sourceSurface: 'center', title: 'Mobile', tabId: mobileTab.id, groupId: mobileGroup.id },
        target: { surface: 'right-dock', zone: 'dock-split-bottom', scopeKey: 'thread:t-1', previewRect: dummyRect, allowed: true, label: 'Move & Split Right Dock' },
        fallbackScopeKey: 'thread:t-1',
        dispatch,
      }),
    ).toBe(true);
    expect(listAllTabs(wbState.layout).some((t) => t.kind === 'mobile')).toBe(false);
    expect(getDockScopeState('thread:t-1').tabs.some((t) => t.id === 'mobile')).toBe(true);
    expect(getDockScopeState('thread:t-1').sideDockSplit.secondaryTabId).toBe('mobile');
  });

  it('rejects disallowed cross-surface transfers (thread, browser, editor, files, agents)', () => {
    let wbState = createWorkbenchState(undefined, { workspaceId: 'thread:t-1', groupId: 'grp-1' });
    const dispatch = (action: Parameters<typeof workbenchReducer>[1]) => {
      wbState = workbenchReducer(wbState, action);
    };

    expect(
      transferWorkbenchTabToRightDock({
        payload: { kind: 'browser', sourceSurface: 'center', title: 'Local App', tabId: 'tab-browser-1', groupId: 'grp-1' },
        target: { surface: 'right-dock', zone: 'dock-tab', scopeKey: 'thread:t-1', previewRect: dummyRect, allowed: true, label: 'Move' },
        fallbackScopeKey: 'thread:t-1',
        dispatch,
      }),
    ).toBe(false);

    expect(
      transferWorkbenchTabToRightDock({
        payload: { kind: 'thread', sourceSurface: 'center', title: 'Plan', tabId: 'tab-thread-t-1', groupId: 'grp-1' },
        target: { surface: 'right-dock', zone: 'dock-tab', scopeKey: 'thread:t-1', previewRect: dummyRect, allowed: true, label: 'Move' },
        fallbackScopeKey: 'thread:t-1',
        dispatch,
      }),
    ).toBe(false);

    expect(
      transferDockTabToWorkbench({
        payload: { kind: 'files', sourceSurface: 'right-dock', title: 'Files', tabId: 'files' },
        target: { surface: 'center', zone: 'center', groupId: 'grp-1', previewRect: dummyRect, allowed: true, label: 'Move' },
        sourceScopeKey: 'thread:t-1',
        fallbackWorkspaceId: 'ws-1',
        dispatch,
      }),
    ).toBe(false);

    expect(
      transferDockTabToWorkbench({
        payload: { kind: 'agents', sourceSurface: 'right-dock', title: 'Agents', tabId: 'agents' },
        target: { surface: 'center', zone: 'right', groupId: 'grp-1', previewRect: dummyRect, allowed: true, label: 'Split Right' },
        sourceScopeKey: 'thread:t-1',
        fallbackWorkspaceId: 'ws-1',
        dispatch,
      }),
    ).toBe(false);

    const dropSplit = buildThreadDropAction({ threadId: 't-2', title: 'Fix', groupId: 'grp-1', zone: 'right', workspaceId: 'ws-1' });
    expect(dropSplit.type).toBe('SPLIT_GROUP');
  });

  it('preserves independent Center split ratios and RightDock width/split ratios across unlinked thread switches', () => {
    const storage = createMemoryStorage();

    // Thread A: 68% / 32% Center horizontal split, 600px dock width, 35% dock vertical split
    let stateA = createWorkbenchState(
      { id: 'tab-thread-a', kind: 'thread', title: 'A', resourceKey: 'thread:a' },
      { workspaceId: 'thread:a', groupId: 'grp-a' },
    );
    stateA = workbenchReducer(stateA, {
      type: 'SPLIT_GROUP',
      groupId: 'grp-a',
      direction: 'horizontal',
      newTab: { id: 'tab-terminal-a', kind: 'terminal', title: 'Term A', resourceKey: 'terminal:a', metadata: { sessionId: 'a' } },
    });
    if (stateA.layout.type === 'split') {
      stateA = workbenchReducer(stateA, { type: 'SET_SPLIT_RATIO', splitId: stateA.layout.id, ratio: 0.68 });
    }
    saveWorkbenchState(stateA, storage);
    setDockScopeWidth('thread:a', 600, 1400);
    setSideDockSplitRatio('thread:a', 35);

    // Thread B: 30% / 70% Center horizontal split, 380px dock width, 65% dock vertical split
    let stateB = createWorkbenchState(
      { id: 'tab-thread-b', kind: 'thread', title: 'B', resourceKey: 'thread:b' },
      { workspaceId: 'thread:b', groupId: 'grp-b' },
    );
    stateB = workbenchReducer(stateB, {
      type: 'SPLIT_GROUP',
      groupId: 'grp-b',
      direction: 'horizontal',
      newTab: { id: 'tab-diff-b', kind: 'diff', title: 'Git Diffs', resourceKey: 'diff:workspace:unstaged' },
    });
    if (stateB.layout.type === 'split') {
      stateB = workbenchReducer(stateB, { type: 'SET_SPLIT_RATIO', splitId: stateB.layout.id, ratio: 0.3 });
    }
    saveWorkbenchState(stateB, storage);
    setDockScopeWidth('thread:b', 380, 1400);
    setSideDockSplitRatio('thread:b', 65);

    // Reloading each unlinked thread restores its exact independent proportions.
    const reloadedA = loadWorkbenchState(storage, 'thread:a');
    const reloadedB = loadWorkbenchState(storage, 'thread:b');
    expect(reloadedA.layout.type === 'split' ? reloadedA.layout.ratio : null).toBeCloseTo(0.68, 2);
    expect(reloadedB.layout.type === 'split' ? reloadedB.layout.ratio : null).toBeCloseTo(0.3, 2);
    expect(getDockScopeState('thread:a').widthRatio).toBeCloseTo(600 / 1400, 3);
    expect(getDockScopeState('thread:a').sideDockSplit.ratioPct).toBe(35);
    expect(getDockScopeState('thread:b').widthRatio).toBeCloseTo(380 / 1400, 3);
    expect(getDockScopeState('thread:b').sideDockSplit.ratioPct).toBe(65);
  });

  it('ref-counts terminal presentation handoffs so cross-surface moves never send live:false to a newly mounted surface', async () => {
    expect(acquireTerminalPresentation('pty-handoff')).toBe(1);
    expect(acquireTerminalPresentation('pty-handoff')).toBe(2);

    // Unmounting old RightDock surface while new Center surface is mounted keeps live:true
    finalizeTerminalPresentationUnmount('pty-handoff');
    expect(getTerminalPresentationCount('pty-handoff')).toBe(1);
    expect(activeMountedSessions.has('pty-handoff')).toBe(true);
    expect(invokeCommandMock).not.toHaveBeenCalledWith('set_terminal_presentation', {
      sessionId: 'pty-handoff',
      live: false,
    });
    expect(invokeCommandMock).toHaveBeenCalledWith('set_terminal_presentation', {
      sessionId: 'pty-handoff',
      live: true,
    });
    expect(invokeCommandMock).toHaveBeenCalledWith('replenish_terminal_credit', {
      sessionId: 'pty-handoff',
      amount: 2,
    });

    // Closing the final remaining surface pauses presentation cleanly
    finalizeTerminalPresentationUnmount('pty-handoff');
    expect(getTerminalPresentationCount('pty-handoff')).toBe(0);
    expect(activeMountedSessions.has('pty-handoff')).toBe(false);
    expect(invokeCommandMock).toHaveBeenCalledWith('set_terminal_presentation', {
      sessionId: 'pty-handoff',
      live: false,
    });

    // Verify Center Workbench terminal wrapper matches RightDock glass translucency token
    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (p: string, enc: string) => string;
    };
    const workbenchCss = fs.readFileSync('src/components/workbench/workbench.css', 'utf8');
    expect(workbenchCss).toContain('.workbench-terminal-surface');
    expect(workbenchCss).toContain('var(--glass-sidebar-bg)');
  });
});
