import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  STORAGE_KEY_BROWSER,
  STORAGE_KEY_TABS,
} from './dockConfig';
import {
  STORAGE_KEY_DOCK_SCOPES,
  STORAGE_KEY_VISIBLE,
  resolveDockScopeKey,
  threadIdFromDockScopeKey,
  getDockScopeState,
  setDockScopeVisible,
  ensureDockScopeTab,
  updateDockScopeTabs,
  setDockScopeWidth,
  resolveScopedDockWidth,
  updateDockScopeFiles,
  updateDockScopeDiffs,
  deleteDockScopeState,
  rebindDockScopeState,
  openOrCreateDockTerminalTab,
  updateDockTerminalTab,
  subscribeDockScopeRemovals,
  setBottomDrawerVisibility,
  setBottomDrawerHeight,
  openBottomDrawerTab,
  closeBottomDrawerTab,
  setBottomDrawerActiveTab,
  toggleBottomDrawerPeek,
  setSideDockSplit,
  toggleSideDockSplit,
  setSideDockSplitRatio,
  setSideDockSecondaryTab,
  seedDockStateFromLayout,
  restorePreLayoutDockSnapshot,
  getPreLayoutDockSnapshotLayoutId,
  DEFAULT_BOTTOM_DRAWER_HEIGHT_PX,
  MIN_BOTTOM_DRAWER_HEIGHT_PX,
  MAX_BOTTOM_DRAWER_HEIGHT_PX,
  resetDockScopeStoreForTest,
  subscribeDockScope,
  useDockShellFlags,
} from './dockScopeStore';
import { renderHook, act } from '@testing-library/react';

describe('dockScopeStore', () => {
  beforeEach(() => {
    localStorage.clear();
    resetDockScopeStoreForTest();
  });

  it('resolves code mode to global "code" scope and chat mode to per-thread scope', () => {
    expect(resolveDockScopeKey('code', 'thread-1')).toBe('code');
    expect(resolveDockScopeKey('code', null)).toBe('code');
    expect(resolveDockScopeKey('chat', 'thread-1')).toBe('thread:thread-1');
    expect(resolveDockScopeKey('agent', 'thread-2')).toBe('thread:thread-2');
    expect(resolveDockScopeKey('chat', null)).toBe('thread:none');
    expect(resolveDockScopeKey('chat', '   ')).toBe('thread:none');

    expect(threadIdFromDockScopeKey('code')).toBeNull();
    expect(threadIdFromDockScopeKey('thread:none')).toBeNull();
    expect(threadIdFromDockScopeKey('thread:abc-123')).toBe('abc-123');
  });

  it('starts untouched threads closed with default agents anchor tab and does not inherit other threads', () => {
    const scopeA = resolveDockScopeKey('chat', 'thread-a');
    const scopeB = resolveDockScopeKey('chat', 'thread-b');

    setDockScopeVisible(scopeA, true);
    ensureDockScopeTab(scopeA, { id: 'diffs', kind: 'diffs' }, { activate: true });
    ensureDockScopeTab(scopeA, { id: 'files', kind: 'files' }, { activate: false });
    setDockScopeWidth(scopeA, 700, 1400);

    const stateA = getDockScopeState(scopeA);
    expect(stateA.visible).toBe(true);
    expect(stateA.tabs.map((t) => t.id)).toEqual(['agents', 'diffs', 'files']);
    expect(stateA.activeTabId).toBe('diffs');
    expect(stateA.width).toBe(700);
    expect(stateA.widthRatio).toBeCloseTo(0.5, 3);

    const stateB = getDockScopeState(scopeB);
    expect(stateB.visible).toBe(false);
    expect(stateB.tabs.map((t) => t.id)).toEqual(['agents']);
    expect(stateB.activeTabId).toBe('agents');
    expect(stateB.widthRatio).toBeNull();
  });

  it('preserves independent aspect ratio per thread across viewport sizes', () => {
    const scopeA = resolveDockScopeKey('chat', 'thread-wide');
    const scopeB = resolveDockScopeKey('chat', 'thread-narrow');

    setDockScopeWidth(scopeA, 700, 1400); // 0.50 ratio
    setDockScopeWidth(scopeB, 420, 1400); // 0.30 ratio

    const widthAOn1600 = resolveScopedDockWidth(getDockScopeState(scopeA), 1600);
    const widthBOn1600 = resolveScopedDockWidth(getDockScopeState(scopeB), 1600);
    expect(widthAOn1600).toBe(800);
    expect(widthBOn1600).toBe(480);
    expect(widthAOn1600).toBeGreaterThan(widthBOn1600);
  });

  it('hydrates code scope from legacy localStorage keys and mirrors code writes back', () => {
    localStorage.setItem(STORAGE_KEY_VISIBLE, 'true');
    localStorage.setItem(
      STORAGE_KEY_TABS,
      JSON.stringify({
        schemaVersion: 5,
        tabs: [
          { id: 'dashboard', kind: 'dashboard' },
          { id: 'diffs', kind: 'diffs' },
        ],
        selectedId: 'diffs',
      })
    );
    localStorage.setItem(STORAGE_KEY_BROWSER, JSON.stringify({ width: 580 }));
    resetDockScopeStoreForTest();

    const codeState = getDockScopeState('code');
    expect(codeState.visible).toBe(true);
    expect(codeState.tabs.map((t) => t.id)).toEqual(['agents', 'diffs']);
    expect(codeState.activeTabId).toBe('diffs');
    expect(codeState.width).toBe(580);

    // Thread scopes remain isolated from legacy global keys
    const threadState = getDockScopeState('thread:fresh-1');
    expect(threadState.visible).toBe(false);
    expect(threadState.tabs.map((t) => t.id)).toEqual(['agents']);

    // Mutating code mirrors back to legacy keys
    setDockScopeVisible('code', false);
    ensureDockScopeTab('code', { id: 'files', kind: 'files' }, { activate: true });
    setDockScopeWidth('code', 620, 1400);

    expect(localStorage.getItem(STORAGE_KEY_VISIBLE)).toBe('false');
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY_TABS) || '{}').selectedId).toBe('files');
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY_BROWSER) || '{}').width).toBe(620);
  });

  it('persists files and diffs context per thread and cleans up on thread delete', () => {
    const scopeA = resolveDockScopeKey('chat', 'thread-files-a');
    const scopeB = resolveDockScopeKey('chat', 'thread-files-b');

    updateDockScopeFiles(scopeA, {
      workspaceId: 'ws-1',
      mode: 'files',
      openPaths: ['src/App.tsx', 'src/index.css'],
      activePath: 'src/App.tsx',
      showTree: true,
      treeWidth: 240,
    });
    updateDockScopeDiffs(scopeA, {
      workspaceId: 'ws-1',
      selectedDiffPath: 'src/App.tsx',
      filter: 'unstaged',
      expandedFiles: ['src/App.tsx'],
    });

    // Reload from localStorage to verify persistence
    resetDockScopeStoreForTest();
    expect(getDockScopeState(scopeA).files?.openPaths).toEqual(['src/App.tsx', 'src/index.css']);
    expect(getDockScopeState(scopeA).diffs?.selectedDiffPath).toBe('src/App.tsx');
    expect(getDockScopeState(scopeB).files).toBeUndefined();
    expect(getDockScopeState(scopeB).diffs).toBeUndefined();

    deleteDockScopeState(scopeA);
    resetDockScopeStoreForTest();
    expect(getDockScopeState(scopeA).files).toBeUndefined();
    expect(getDockScopeState(scopeA).visible).toBe(false);
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY_DOCK_SCOPES) || '{}');
    expect(stored.scopes?.[scopeA]).toBeUndefined();
  });

  it('keeps agents anchored when tabs are updated and prunes disallowed browser tabs from RightDock', () => {
    const scopeA = resolveDockScopeKey('chat', 'thread-anchor');
    updateDockScopeTabs(scopeA, () => ({
      tabs: [{ id: 'diffs', kind: 'diffs' }, { id: 'browser', kind: 'browser' }],
      activeTabId: 'diffs',
    }));
    const state = getDockScopeState(scopeA);
    expect(state.tabs.map((t) => t.id)).toEqual(['agents', 'diffs']);
    expect(state.activeTabId).toBe('diffs');
  });

  it('serves hydrated snapshots from memory without repeated localStorage.getItem calls while still rehydrating on clear or storage event', () => {
    const scopeA = resolveDockScopeKey('chat', 'thread-fast');
    setDockScopeVisible(scopeA, true);

    const getItemSpy = vi.spyOn(localStorage, 'getItem');
    try {
      for (let i = 0; i < 10; i += 1) {
        expect(getDockScopeState(scopeA).visible).toBe(true);
      }
      expect(getItemSpy).not.toHaveBeenCalled();

      // External clear (e.g. test reset or storage wipe) is still detected cleanly
      localStorage.clear();
      expect(getDockScopeState(scopeA).visible).toBe(false);
    } finally {
      getItemSpy.mockRestore();
    }
  });

  it('creates isolated multi-instance terminal tabs per thread, supports rename/engine update, and notifies removals', () => {
    const scopeA = resolveDockScopeKey('chat', 'thread-term-a');
    const scopeB = resolveDockScopeKey('chat', 'thread-term-b');
    const removedEvents: Array<{ scopeKey: string; sessionIds: string[] }> = [];
    const unsubscribe = subscribeDockScopeRemovals((scopeKey, removed) => {
      removedEvents.push({
        scopeKey,
        sessionIds: removed.tabs
          .filter((t) => t.kind === 'terminal' && t.terminalSessionId)
          .map((t) => t.terminalSessionId!),
      });
    });

    try {
      const term1 = openOrCreateDockTerminalTab(scopeA, {
        alwaysCreate: true,
        openDock: true,
        sessionId: 'dock-term-a1',
      });
      const term2 = openOrCreateDockTerminalTab(scopeA, {
        alwaysCreate: true,
        openDock: true,
        sessionId: 'dock-term-a2',
      });

      expect(term1.title).toBe('Terminal');
      expect(term2.title).toBe('Terminal 2');
      expect(getDockScopeState(scopeA).visible).toBe(true);
      expect(getDockScopeState(scopeA).activeTabId).toBe(term2.id);
      expect(getDockScopeState(scopeB).tabs.map((t) => t.id)).toEqual(['agents']);

      // Focus-existing mode (shortcut) focuses existing terminal without spawning a third
      updateDockScopeTabs(scopeA, (tabs) => ({ tabs, activeTabId: 'agents' }));
      const focused = openOrCreateDockTerminalTab(scopeA, {
        alwaysCreate: false,
        openDock: true,
      });
      expect(focused.id).toBe(term2.id);
      expect(getDockScopeState(scopeA).activeTabId).toBe(term2.id);
      expect(getDockScopeState(scopeA).tabs.filter((t) => t.kind === 'terminal')).toHaveLength(2);

      // Rename & engine update persist on the specific terminal tab
      updateDockTerminalTab(scopeA, term1.id, {
        title: 'Dev Server',
        terminalEngine: 'gentle-shell',
      });
      const updated = getDockScopeState(scopeA).tabs.find((t) => t.id === term1.id);
      expect(updated?.title).toBe('Dev Server');
      expect(updated?.terminalEngine).toBe('gentle-shell');

      // Deleting scope fires removal callback with every owned terminalSessionId
      deleteDockScopeState(scopeA);
      expect(removedEvents).toEqual([
        {
          scopeKey: scopeA,
          sessionIds: ['dock-term-a1', 'dock-term-a2'],
        },
      ]);
    } finally {
      unsubscribe();
    }
  });

  it('persists bottom-drawer visibility, clamped height, tabs, active tab, and peek toggling per scope', () => {
    const scopeA = resolveDockScopeKey('chat', 'thread-bottom-a');
    const scopeB = resolveDockScopeKey('chat', 'thread-bottom-b');

    expect(getDockScopeState(scopeA).bottomDrawerVisibility).toBe('closed');
    expect(getDockScopeState(scopeA).bottomDrawerHeightPx).toBe(DEFAULT_BOTTOM_DRAWER_HEIGHT_PX);
    expect(getDockScopeState(scopeA).bottomDrawerTabs).toEqual([]);
    expect(getDockScopeState(scopeA).bottomDrawerActiveTabId).toBeNull();

    openBottomDrawerTab(scopeA, { id: 'diffs', kind: 'diffs' });
    openBottomDrawerTab(scopeA, 'odd-tracker', { activate: false });
    openBottomDrawerTab(scopeA, 'prompts'); // disallowed in bottom-drawer — ignored

    let stateA = getDockScopeState(scopeA);
    expect(stateA.bottomDrawerVisibility).toBe('open');
    expect(stateA.bottomDrawerTabs.map((t) => t.id)).toEqual(['diffs', 'odd-tracker']);
    expect(stateA.bottomDrawerActiveTabId).toBe('diffs');

    // Clamp height bounds
    setBottomDrawerHeight(scopeA, 50);
    expect(getDockScopeState(scopeA).bottomDrawerHeightPx).toBe(MIN_BOTTOM_DRAWER_HEIGHT_PX);
    setBottomDrawerHeight(scopeA, 999);
    expect(getDockScopeState(scopeA).bottomDrawerHeightPx).toBe(MAX_BOTTOM_DRAWER_HEIGHT_PX);
    setBottomDrawerHeight(scopeA, 240);
    expect(getDockScopeState(scopeA).bottomDrawerHeightPx).toBe(240);

    // Switch active tab & toggle peek <-> open
    setBottomDrawerActiveTab(scopeA, 'odd-tracker');
    expect(getDockScopeState(scopeA).bottomDrawerActiveTabId).toBe('odd-tracker');
    expect(toggleBottomDrawerPeek(scopeA)).toBe('peek-strip');
    expect(toggleBottomDrawerPeek(scopeA)).toBe('open');
    setBottomDrawerVisibility(scopeA, 'closed');
    expect(toggleBottomDrawerPeek(scopeA)).toBe('peek-strip');

    // Persists across reload and stays isolated from scopeB
    resetDockScopeStoreForTest();
    stateA = getDockScopeState(scopeA);
    expect(stateA.bottomDrawerVisibility).toBe('peek-strip');
    expect(stateA.bottomDrawerHeightPx).toBe(240);
    expect(stateA.bottomDrawerTabs.map((t) => t.id)).toEqual(['diffs', 'odd-tracker']);
    expect(stateA.bottomDrawerActiveTabId).toBe('odd-tracker');
    expect(getDockScopeState(scopeB).bottomDrawerTabs).toEqual([]);

    // Closing tabs falls back cleanly and closes open drawer when last tab is closed
    setBottomDrawerVisibility(scopeA, 'open');
    closeBottomDrawerTab(scopeA, 'odd-tracker');
    expect(getDockScopeState(scopeA).bottomDrawerActiveTabId).toBe('diffs');
    closeBottomDrawerTab(scopeA, 'diffs');
    expect(getDockScopeState(scopeA).bottomDrawerTabs).toEqual([]);
    expect(getDockScopeState(scopeA).bottomDrawerActiveTabId).toBeNull();
    expect(getDockScopeState(scopeA).bottomDrawerVisibility).toBe('closed');
  });

  it('manages 2-pane vertical side-dock split state, clamps ratio, validates secondary tab, and persists', () => {
    const scope = resolveDockScopeKey('chat', 'thread-split');
    ensureDockScopeTab(scope, { id: 'quotas', kind: 'quotas' }, { activate: false, openDock: true });
    ensureDockScopeTab(scope, { id: 'diffs', kind: 'diffs' }, { activate: false });

    expect(getDockScopeState(scope).sideDockSplit).toEqual({
      enabled: false,
      secondaryTabId: null,
      ratioPct: 50,
    });

    const splitOn = toggleSideDockSplit(scope);
    expect(splitOn.enabled).toBe(true);
    expect(splitOn.secondaryTabId).toBe('quotas');

    setSideDockSecondaryTab(scope, 'diffs');
    expect(getDockScopeState(scope).sideDockSplit.secondaryTabId).toBe('diffs');

    // Invalid or identical-to-primary secondary tab is ignored
    setSideDockSecondaryTab(scope, 'agents');
    expect(getDockScopeState(scope).sideDockSplit.secondaryTabId).toBe('diffs');
    setSideDockSecondaryTab(scope, 'non-existent');
    expect(getDockScopeState(scope).sideDockSplit.secondaryTabId).toBe('diffs');

    // Ratio clamping [25..75]
    setSideDockSplitRatio(scope, 10);
    expect(getDockScopeState(scope).sideDockSplit.ratioPct).toBe(25);
    setSideDockSplitRatio(scope, 95);
    expect(getDockScopeState(scope).sideDockSplit.ratioPct).toBe(75);
    setSideDockSplit(scope, { ratioPct: 40 });
    expect(getDockScopeState(scope).sideDockSplit.ratioPct).toBe(40);

    // Activating the secondary tab as primary swaps cleanly so both panes remain distinct
    updateDockScopeTabs(scope, (tabs) => ({ tabs, activeTabId: 'diffs' }));
    expect(getDockScopeState(scope).activeTabId).toBe('diffs');
    expect(getDockScopeState(scope).sideDockSplit.secondaryTabId).toBe('agents');

    // Persists across reload
    resetDockScopeStoreForTest();
    expect(getDockScopeState(scope).sideDockSplit).toEqual({
      enabled: true,
      secondaryTabId: 'agents',
      ratioPct: 40,
    });

    expect(toggleSideDockSplit(scope).enabled).toBe(false);
  });

  it('deterministically seeds side/bottom docks from layout specs and restores pre-layout thread-scoped tabs on default', () => {
    const scopeA = resolveDockScopeKey('chat', 'thread-layout-a');
    const scopeB = resolveDockScopeKey('chat', 'thread-layout-b');

    // User baseline in default layout
    setDockScopeVisible(scopeA, true);
    ensureDockScopeTab(scopeA, { id: 'files', kind: 'files' }, { activate: true });
    setDockScopeVisible(scopeB, false);
    ensureDockScopeTab(scopeB, { id: 'show', kind: 'show' }, { activate: true });

    // Switch to threads-inbox (auto-opened right dock + bottom peek-strip)
    seedDockStateFromLayout({
      layoutId: 'threads-inbox',
      defaultDockPanels: ['diffs', 'files', 'agents'],
      dockVisibility: 'visible',
      sideDockSplit: false,
      bottomDrawer: {
        visibility: 'peek-strip',
        heightPx: 228,
        defaultPanels: ['terminal', 'odd-tracker'],
      },
    });

    expect(getPreLayoutDockSnapshotLayoutId()).toBe('threads-inbox');
    const inboxA = getDockScopeState(scopeA);
    expect(inboxA.visible).toBe(true);
    expect(inboxA.tabs.map((t) => t.id)).toEqual(['agents', 'diffs', 'files']);
    expect(inboxA.activeTabId).toBe('diffs');
    expect(inboxA.sideDockSplit.enabled).toBe(false);
    expect(inboxA.bottomDrawerVisibility).toBe('peek-strip');
    expect(inboxA.bottomDrawerHeightPx).toBe(228);
    expect(inboxA.bottomDrawerTabs.map((t) => t.kind)).toEqual(['terminal', 'odd-tracker']);
    expect(inboxA.bottomDrawerActiveTabId).toBe(inboxA.bottomDrawerTabs[0].id);

    // Switch directly to mission-control (split side dock, no bottom drawer) — must NOT clobber baseline snapshot
    seedDockStateFromLayout({
      layoutId: 'mission-control',
      defaultDockPanels: ['agents', 'quotas', 'diffs'],
      dockVisibility: 'visible',
      sideDockSplit: true,
      bottomDrawer: null,
    });

    const mcA = getDockScopeState(scopeA);
    expect(mcA.visible).toBe(true);
    expect(mcA.tabs.map((t) => t.id)).toEqual(['agents', 'quotas', 'diffs']);
    expect(mcA.activeTabId).toBe('agents');
    expect(mcA.sideDockSplit).toMatchObject({ enabled: true, secondaryTabId: 'quotas', ratioPct: 50 });
    expect(mcA.bottomDrawerVisibility).toBe('closed');
    expect(mcA.bottomDrawerTabs).toEqual([]);

    // Snapshot survives reload before returning to default
    resetDockScopeStoreForTest();
    expect(getPreLayoutDockSnapshotLayoutId()).toBe('mission-control');

    // Switching back to default restores pre-layout tabs for every thread without clobbering
    const restore = restorePreLayoutDockSnapshot();
    expect(restore.restored).toBe(true);
    expect(getPreLayoutDockSnapshotLayoutId()).toBeNull();

    const restoredA = getDockScopeState(scopeA);
    expect(restoredA.visible).toBe(true);
    expect(restoredA.tabs.map((t) => t.id)).toEqual(['agents', 'files']);
    expect(restoredA.activeTabId).toBe('files');
    expect(restoredA.sideDockSplit.enabled).toBe(false);
    expect(restoredA.bottomDrawerVisibility).toBe('closed');
    expect(restoredA.bottomDrawerTabs).toEqual([]);

    const restoredB = getDockScopeState(scopeB);
    expect(restoredB.visible).toBe(false);
    expect(restoredB.tabs.map((t) => t.id)).toEqual(['agents', 'show']);
    expect(restoredB.activeTabId).toBe('show');

    // Second restore is a safe no-op
    expect(restorePreLayoutDockSnapshot().restored).toBe(false);

    // Calling seedDockStateFromLayout({ layoutId: 'default' }) also auto-restores (and prunes disallowed browser from right-dock)
    seedDockStateFromLayout({
      scopeKey: scopeA,
      layoutId: 'code-cockpit',
      defaultDockPanels: ['browser', 'show'],
      dockVisibility: 'visible',
      bottomDrawer: {
        visibility: 'open',
        heightPx: 200,
        defaultPanels: ['diffs', 'odd-tracker', 'tasks'],
      },
    });
    expect(getDockScopeState(scopeA).activeTabId).toBe('show');
    expect(getDockScopeState(scopeA).bottomDrawerVisibility).toBe('open');
    expect(getDockScopeState(scopeA).bottomDrawerTabs.map((t) => t.id)).toEqual([
      'diffs',
      'odd-tracker',
      'tasks',
    ]);

    seedDockStateFromLayout({ layoutId: 'default' });
    expect(getDockScopeState(scopeA).tabs.map((t) => t.id)).toEqual(['agents', 'files']);
    expect(getDockScopeState(scopeA).activeTabId).toBe('files');
    expect(getDockScopeState(scopeA).bottomDrawerVisibility).toBe('closed');
  });

  it('rebinds ephemeral draft dock scope visibility, tabs, width, and runtime snapshots to the materialized thread scope', () => {
    const draftScope = resolveDockScopeKey('chat', 'draft-99');
    const realScope = resolveDockScopeKey('chat', 't-real-99');

    setDockScopeVisible(draftScope, true);
    ensureDockScopeTab(
      draftScope,
      { id: 'sidecar:swarm/swarm_board', kind: 'sidecar', sidecarId: 'swarm/swarm_board', title: 'Swarm' },
      { activate: true, openDock: true }
    );
    setDockScopeWidth(draftScope, 520, 1366);

    const moved = rebindDockScopeState(draftScope, realScope);
    expect(moved).toBe(true);
    const realState = getDockScopeState(realScope);
    expect(realState.visible).toBe(true);
    expect(realState.activeTabId).toBe('sidecar:swarm/swarm_board');
    expect(realState.tabs.some((t) => t.id === 'sidecar:swarm/swarm_board')).toBe(true);
    expect(realState.width).toBe(520);
    expect(getDockScopeState(draftScope).visible).toBe(false);
  });

  it('replaces an existing destination dock scope when rebindDockScopeState is called with overwrite: true', () => {
    const scopeA = resolveDockScopeKey('chat', 'thread-fuse-a');
    const scopeB = resolveDockScopeKey('chat', 'thread-fuse-b');

    setDockScopeVisible(scopeA, true);
    ensureDockScopeTab(scopeA, { id: 'diffs', kind: 'diffs' }, { activate: true });
    setDockScopeVisible(scopeB, false);
    ensureDockScopeTab(scopeB, { id: 'files', kind: 'files' }, { activate: true });

    const moved = rebindDockScopeState(scopeA, scopeB, { overwrite: true });
    expect(moved).toBe(true);
    expect(getDockScopeState(scopeB).visible).toBe(true);
    expect(getDockScopeState(scopeB).tabs.map((t) => t.id)).toEqual(['agents', 'diffs']);
    expect(getDockScopeState(scopeA).visible).toBe(false);
    expect(getDockScopeState(scopeA).tabs.map((t) => t.id)).toEqual(['agents']);
  });

  it('causes zero re-hydrations on unrelated localStorage writes', () => {
    const scopeA = resolveDockScopeKey('chat', 'thread-no-rehydrate');
    setDockScopeVisible(scopeA, true);

    const getItemSpy = vi.spyOn(localStorage, 'getItem');
    try {
      for (let i = 0; i < 10; i += 1) {
        localStorage.setItem(`kite.workbench.layout.v1:thread-${i}`, JSON.stringify({ panes: [] }));
        expect(getDockScopeState(scopeA).visible).toBe(true);
      }
      expect(getItemSpy).not.toHaveBeenCalled();
    } finally {
      getItemSpy.mockRestore();
    }
  });

  it('isolates per-scope subscribeDockScope notifications and keeps useDockShellFlags referentially stable', () => {
    const scopeA = resolveDockScopeKey('chat', 'thread-iso-a');
    const scopeB = resolveDockScopeKey('chat', 'thread-iso-b');

    const listenerA = vi.fn();
    const listenerB = vi.fn();
    const unsubA = subscribeDockScope(scopeA, listenerA);
    const unsubB = subscribeDockScope(scopeB, listenerB);

    const { result } = renderHook(() => useDockShellFlags(scopeA));
    const initialFlags = result.current;
    expect(initialFlags).toEqual({ visible: false, bottomOpen: false, bottomTabCount: 0 });

    try {
      // Mutating scopeB must NOT notify scopeA listeners or change scopeA flags
      act(() => {
        setDockScopeVisible(scopeB, true);
      });
      expect(listenerB).toHaveBeenCalledTimes(1);
      expect(listenerA).not.toHaveBeenCalled();
      expect(result.current).toBe(initialFlags);

      // Mutating non-shell-flag field (width) on scopeA notifies listenerA, but keeps flags ref stable
      act(() => {
        setDockScopeWidth(scopeA, 600, 1200);
      });
      expect(listenerA).toHaveBeenCalledTimes(1);
      expect(result.current).toBe(initialFlags);

      // Mutating shell flag (visible) updates flags reference
      act(() => {
        setDockScopeVisible(scopeA, true);
      });
      expect(result.current).not.toBe(initialFlags);
      expect(result.current).toEqual({ visible: true, bottomOpen: false, bottomTabCount: 0 });

      const visibleFlags = result.current;
      // Opening bottom drawer updates bottomOpen + bottomTabCount
      act(() => {
        openBottomDrawerTab(scopeA, { id: 'diffs', kind: 'diffs' });
      });
      expect(result.current).not.toBe(visibleFlags);
      expect(result.current).toEqual({ visible: true, bottomOpen: true, bottomTabCount: 1 });
    } finally {
      unsubA();
      unsubB();
    }
  });
});
