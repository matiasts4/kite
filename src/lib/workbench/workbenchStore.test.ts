import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearWorkbenchState, createThreadTerminalHandoffTab, createWorkbenchState,
  findGroup, findTabLocation, getWorkbenchStorageKey, loadWorkbenchState,
  saveWorkbenchState, selectActiveGroup, selectActiveTab, selectAllMountedResourceKeys,
  selectGroupCount, selectIsGroupEmpty, selectMountedResourceKeysByKind, workbenchReducer,
  type WorkbenchStorageLike, type WorkbenchTab,
} from './index';
import {
  MAX_MEMORY_WORKBENCH_SCOPES,
  MAX_PERSISTED_WORKBENCH_SCOPES,
  WORKBENCH_INDEX_STORAGE_KEY,
  flushWorkbenchPersistenceNow,
  isDefaultSingleThreadLayout,
  resetWorkbenchMemoryCacheForTest,
} from './workbenchStore';

function createMemoryStorage(): WorkbenchStorageLike & { dump(): Map<string, string> } {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
    dump: () => data,
  };
}

function makeTab(id: string, overrides: Partial<WorkbenchTab> = {}): WorkbenchTab {
  return {
    id,
    kind: 'thread',
    title: `Thread ${id}`,
    resourceKey: `thread:${id}`,
    ...overrides,
  };
}

describe('workbenchReducer and selectors', () => {
  it('manages open, focus, split, move, update, maximize, equalize, and reset actions', () => {
    let state = createWorkbenchState(makeTab('t1'), { workspaceId: 'ws-1', groupId: 'g1' });
    expect(selectGroupCount(state)).toBe(1);
    expect(selectActiveGroup(state)?.id).toBe('g1');
    expect(selectActiveTab(state)?.id).toBe('t1');

    // No-op focus on unknown group preserves referential identity and revision.
    const unchanged = workbenchReducer(state, { type: 'FOCUS_GROUP', groupId: 'missing' });
    expect(unchanged).toBe(state);
    expect(unchanged.revision).toBe(0);

    // Split opens a new horizontal pane and focuses it.
    state = workbenchReducer(state, {
      type: 'SPLIT_GROUP',
      direction: 'horizontal',
      newTab: makeTab('term1', { kind: 'terminal', title: 'Shell', resourceKey: 'terminal:term1' }),
      newGroupId: 'g2',
    });
    expect(selectGroupCount(state)).toBe(2);
    expect(state.activeGroupId).toBe('g2');
    expect(state.revision).toBe(1);

    // Toggle maximize and clear automatically on split or closing down to 1 group.
    state = workbenchReducer(state, { type: 'TOGGLE_MAXIMIZE_GROUP', groupId: 'g2' });
    expect(state.maximizedGroupId).toBe('g2');
    state = workbenchReducer(state, { type: 'TOGGLE_MAXIMIZE_GROUP', groupId: 'g2' });
    expect(state.maximizedGroupId).toBeNull();

    // Update tab metadata/dirty state without losing pinned guard.
    state = workbenchReducer(state, {
      type: 'UPDATE_TAB',
      tabId: 'term1',
      patch: { title: 'Main Shell', isDirty: true },
    });
    expect(selectActiveTab(state)?.title).toBe('Main Shell');
    expect(selectActiveTab(state)?.isDirty).toBe(true);

    // Open browser tab in g2 and resize + equalize.
    state = workbenchReducer(state, {
      type: 'OPEN_TAB',
      tab: makeTab('b1', { kind: 'browser', title: 'Docs', resourceKey: 'browser:b1' }),
    });
    const splitId = state.layout.type === 'split' ? state.layout.id : '';
    state = workbenchReducer(state, { type: 'SET_SPLIT_RATIO', splitId, ratio: 0.3 });
    expect(state.layout.type === 'split' ? state.layout.ratio : null).toBe(0.3);
    state = workbenchReducer(state, { type: 'EQUALIZE_SPLITS' });
    expect(state.layout.type === 'split' ? state.layout.ratio : null).toBe(0.5);

    // Move browser tab to center of g1; resource keys stay stable.
    const keysBeforeMove = [...selectAllMountedResourceKeys(state)].sort();
    state = workbenchReducer(state, {
      type: 'MOVE_TAB', fromGroupId: 'g2', tabId: 'b1', toGroupId: 'g1', zone: 'center',
    });
    expect(selectAllMountedResourceKeys(state).sort()).toEqual(keysBeforeMove);
    expect(selectMountedResourceKeysByKind(state, 'terminal')).toEqual(['terminal:term1']);
    expect(selectMountedResourceKeysByKind(state, 'browser')).toEqual(['browser:b1']);

    // Closing g2 leaves only g1 and clears maximize if active.
    state = workbenchReducer(state, { type: 'TOGGLE_MAXIMIZE_GROUP', groupId: 'g2' });
    state = workbenchReducer(state, { type: 'CLOSE_GROUP', groupId: 'g2' });
    expect(selectGroupCount(state)).toBe(1);
    expect(state.activeGroupId).toBe('g1');
    expect(state.maximizedGroupId).toBeNull();

    // Closing last tab yields empty picker state.
    state = workbenchReducer(state, { type: 'CLOSE_TAB', groupId: 'g1', tabId: 't1' });
    state = workbenchReducer(state, { type: 'CLOSE_TAB', groupId: 'g1', tabId: 'b1' });
    expect(selectIsGroupEmpty(state, 'g1')).toBe(true);
    expect(selectAllMountedResourceKeys(state)).toEqual([]);

    // Reset increments revision and preserves workspaceId.
    const reset = workbenchReducer(state, { type: 'RESET_WORKBENCH', initialTab: makeTab('fresh') });
    expect(reset.workspaceId).toBe('ws-1');
    expect(reset.revision).toBe(state.revision + 1);
    expect(selectActiveTab(reset)?.id).toBe('fresh');
  });

  it('deduplicates resource keys for RetainedSurfaceHost portal parking', () => {
    let state = createWorkbenchState(makeTab('t1', { resourceKey: 'thread:shared' }), { groupId: 'g1' });
    state = workbenchReducer(state, {
      type: 'OPEN_TAB',
      tab: makeTab('t2', { resourceKey: 'thread:shared' }),
      opts: { searchScope: 'group', deduplicate: false },
    });
    expect(findGroup(state.layout, 'g1')?.tabs.length).toBe(2);
    expect(selectAllMountedResourceKeys(state)).toEqual(['thread:shared']);

    // FOCUS_TAB targets exact tabId even when resourceKey repeats.
    state = workbenchReducer(state, { type: 'FOCUS_TAB', groupId: 'g1', tabId: 't2' });
    expect(selectActiveTab(state)?.id).toBe('t2');
    state = workbenchReducer(state, { type: 'FOCUS_TAB', groupId: 'g1', tabId: 't1' });
    expect(selectActiveTab(state)?.id).toBe('t1');
  });

  it('supports pin, promote preview, and reorder actions through the reducer', () => {
    let state = createWorkbenchState(makeTab('a'), { groupId: 'g1' });
    state = workbenchReducer(state, { type: 'OPEN_TAB', tab: makeTab('b', { isPreview: true }) });
    state = workbenchReducer(state, { type: 'PROMOTE_PREVIEW_TAB', groupId: 'g1', tabId: 'b' });
    expect(findTabLocation(state.layout, 'b')?.tab.isPreview).toBe(false);

    state = workbenchReducer(state, { type: 'TOGGLE_PIN_TAB', groupId: 'g1', tabId: 'b' });
    expect(findGroup(state.layout, 'g1')?.tabs.map((t) => t.id)).toEqual(['b', 'a']);

    state = workbenchReducer(state, { type: 'OPEN_TAB', tab: makeTab('c') });
    state = workbenchReducer(state, { type: 'REORDER_TAB', groupId: 'g1', fromIndex: 2, toIndex: 1 });
    expect(findGroup(state.layout, 'g1')?.tabs.map((t) => t.id)).toEqual(['b', 'c', 'a']);
  });
});

describe('localStorage persistence helpers', () => {
  it('saves, loads, scopes by workspaceId, and clears cleanly', () => {
    const storage = createMemoryStorage();
    const state = createWorkbenchState(makeTab('t1'), { workspaceId: 'repo-a', groupId: 'g1' });

    expect(getWorkbenchStorageKey()).toBe('kite.workbench.layout.v1:default');
    expect(getWorkbenchStorageKey('repo-a')).toBe('kite.workbench.layout.v1:repo-a');
    expect(saveWorkbenchState(state, storage)).toBe(true);

    const loaded = loadWorkbenchState(storage, 'repo-a');
    expect(loaded).toEqual(state);

    const fallback = loadWorkbenchState(storage, 'repo-b', makeTab('fb'));
    expect(fallback.workspaceId).toBe('repo-b');
    expect(selectActiveTab(fallback)?.id).toBe('fb');

    expect(clearWorkbenchState('repo-a', storage)).toBe(true);
    expect(storage.dump().size).toBe(0);
  });

  it('recovers gracefully from corrupt storage entries and throwing storage backends', () => {
    const corrupt = createMemoryStorage();
    corrupt.setItem(getWorkbenchStorageKey('ws-bad'), 'not-json');
    const recovered = loadWorkbenchState(corrupt, 'ws-bad', makeTab('safe'));
    expect(selectActiveTab(recovered)?.id).toBe('safe');

    const throwing: WorkbenchStorageLike = {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('quota'); },
      removeItem: () => { throw new Error('blocked'); },
    };
    expect(saveWorkbenchState(recovered, throwing)).toBe(false);
    expect(clearWorkbenchState('ws-bad', throwing)).toBe(false);
    expect(selectActiveTab(loadWorkbenchState(throwing, 'ws-bad', makeTab('safe2')))?.id).toBe('safe2');
    expect(saveWorkbenchState(recovered, null)).toBe(false);
    expect(clearWorkbenchState('ws-bad', null)).toBe(false);
  });
});

describe('createThreadTerminalHandoffTab', () => {
  it('builds deterministic paired terminal and thread handoff tabs', () => {
    const terminalTab = createThreadTerminalHandoffTab({
      targetKind: 'terminal',
      sourceId: 'thr-42',
      sourceTitle: 'Refactor Layout',
      workspaceId: 'ws-kite',
      cwd: '/repo/kite',
      engine: 'shell',
      subtitle: 'paired session',
    });
    expect(terminalTab).toEqual({
      id: 'tab-terminal-thr-42',
      kind: 'terminal',
      title: 'Refactor Layout Terminal',
      subtitle: 'paired session',
      resourceKey: 'terminal:thr-42',
      workspaceId: 'ws-kite',
      iconKey: 'terminal',
      metadata: {
        handoffFromKind: 'thread',
        handoffFromId: 'thr-42',
        cwd: '/repo/kite',
        engine: 'shell',
      },
    });

    const threadTab = createThreadTerminalHandoffTab({
      targetKind: 'thread',
      sourceId: 'pty-9',
      sourceTitle: 'Build Logs',
      targetResourceId: 'thr-origin',
      tabId: 'custom-tab-id',
      metadata: { originPanel: 'center' },
    });
    expect(threadTab).toEqual({
      id: 'custom-tab-id',
      kind: 'thread',
      title: 'Build Logs Thread',
      resourceKey: 'thread:thr-origin',
      iconKey: 'thread',
      metadata: {
        originPanel: 'center',
        handoffFromKind: 'terminal',
        handoffFromId: 'pty-9',
      },
    });
  });
});

describe('S4 persistence hygiene & in-memory LRU cache', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetWorkbenchMemoryCacheForTest();
    localStorage.clear();
  });

  it('serves warm A<->B thread switches from memory with 0 sync localStorage ops', () => {
    const stateA = createWorkbenchState(makeTab('a', { resourceKey: 'thread:a' }), {
      workspaceId: 'thread:a',
      groupId: 'g-a',
    });
    const stateB = createWorkbenchState(makeTab('b', { resourceKey: 'thread:b' }), {
      workspaceId: 'thread:b',
      groupId: 'g-b',
    });
    saveWorkbenchState(stateA);
    saveWorkbenchState(stateB);

    const getSpy = vi.spyOn(globalThis.localStorage, 'getItem');
    const setSpy = vi.spyOn(globalThis.localStorage, 'setItem');

    for (let i = 0; i < 10; i += 1) {
      const loadedA = loadWorkbenchState(undefined, 'thread:a');
      saveWorkbenchState({ ...loadedA, revision: loadedA.revision + 1 });
      const loadedB = loadWorkbenchState(undefined, 'thread:b');
      saveWorkbenchState({ ...loadedB, revision: loadedB.revision + 1 });
    }

    expect(getSpy).not.toHaveBeenCalled();
    expect(setSpy).not.toHaveBeenCalled();
  });

  it('omits persisting default 1-tab thread layouts and removes stale keys on collapse', () => {
    const storage = createMemoryStorage();
    const defaultThread = createWorkbenchState(makeTab('t1', { resourceKey: 'thread:t1' }), {
      workspaceId: 'thread:t1',
      groupId: 'g1',
    });
    expect(isDefaultSingleThreadLayout(defaultThread)).toBe(true);
    saveWorkbenchState(defaultThread, storage);
    expect(storage.getItem(getWorkbenchStorageKey('thread:t1'))).toBeNull();

    // Split layout IS persisted.
    const splitThread = workbenchReducer(defaultThread, {
      type: 'SPLIT_GROUP',
      direction: 'horizontal',
      newTab: makeTab('ed1', { kind: 'editor', title: 'a.ts', resourceKey: 'editor:a.ts' }),
      newGroupId: 'g2',
    });
    expect(isDefaultSingleThreadLayout(splitThread)).toBe(false);
    saveWorkbenchState(splitThread, storage);
    expect(storage.getItem(getWorkbenchStorageKey('thread:t1'))).not.toBeNull();

    // Collapsing back to default removes the stale key and clears the index entry.
    const collapsed = workbenchReducer(splitThread, { type: 'CLOSE_GROUP', groupId: 'g2' });
    expect(isDefaultSingleThreadLayout(collapsed)).toBe(true);
    saveWorkbenchState(collapsed, storage);
    expect(storage.getItem(getWorkbenchStorageKey('thread:t1'))).toBeNull();
    expect(storage.getItem(WORKBENCH_INDEX_STORAGE_KEY)).toBeNull();
  });

  it('enforces the 90-scope persisted LRU index and evicts oldest thread layouts', () => {
    const storage = createMemoryStorage();
    const total = MAX_PERSISTED_WORKBENCH_SCOPES + 5;
    for (let i = 0; i < total; i += 1) {
      const ws = `thread:lru-${i}`;
      let state = createWorkbenchState(makeTab(`t-${i}`, { resourceKey: ws }), { workspaceId: ws });
      state = workbenchReducer(state, {
        type: 'SPLIT_GROUP',
        direction: 'horizontal',
        newTab: makeTab(`e-${i}`, { kind: 'editor', resourceKey: `editor:${i}` }),
      });
      saveWorkbenchState(state, storage);
    }

    const index = JSON.parse(storage.getItem(WORKBENCH_INDEX_STORAGE_KEY) || '[]') as string[];
    expect(index).toHaveLength(MAX_PERSISTED_WORKBENCH_SCOPES);
    expect(storage.getItem(getWorkbenchStorageKey('thread:lru-0'))).toBeNull();
    expect(storage.getItem(getWorkbenchStorageKey('thread:lru-4'))).toBeNull();
    expect(storage.getItem(getWorkbenchStorageKey(`thread:lru-${total - 1}`))).not.toBeNull();
  });

  it('flushes dirty scopes when evicted from the 64-scope memory cache and on explicit flush', () => {
    for (let i = 0; i < MAX_MEMORY_WORKBENCH_SCOPES + 2; i += 1) {
      const ws = `thread:mem-${i}`;
      let state = createWorkbenchState(makeTab(`m-${i}`, { resourceKey: ws }), { workspaceId: ws });
      state = workbenchReducer(state, {
        type: 'SPLIT_GROUP',
        direction: 'horizontal',
        newTab: makeTab(`e-${i}`, { kind: 'editor', resourceKey: `editor:m-${i}` }),
      });
      saveWorkbenchState(state);
    }

    // Oldest dirty scope was flushed synchronously upon memory LRU eviction.
    expect(localStorage.getItem(getWorkbenchStorageKey('thread:mem-0'))).not.toBeNull();
    // Explicit flush persists the rest.
    const flushed = flushWorkbenchPersistenceNow();
    expect(flushed).toBeGreaterThan(0);
    expect(
      localStorage.getItem(getWorkbenchStorageKey(`thread:mem-${MAX_MEMORY_WORKBENCH_SCOPES + 1}`)),
    ).not.toBeNull();
  });
});
