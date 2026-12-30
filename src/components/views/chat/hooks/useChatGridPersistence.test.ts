import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { ExtendedChatThread } from '../types';
import {
  CHAT_GRID_STORAGE_KEY,
  CHAT_SUMMARIES_STORAGE_KEY,
  CHAT_THREAD_STORAGE_PREFIX,
  AGENT_SELECTED_THREAD_STORAGE_KEY,
  MAX_CACHED_THREADS_IN_MEMORY,
  MAX_LOCAL_HYDRATION_ITEM_TEXT_CHARS,
  MAX_LOCAL_HYDRATION_STUB_BYTES,
  MAX_LOCAL_HYDRATION_STUB_ITEMS,
  THREAD_LOCAL_PERSIST_DEBOUNCE_MS,
  hydrateInitialChatState,
  isCampaignStageThreadSummary,
  isRoutineThreadSummary,
  pickPreferredAgentThread,
  pruneThreadsMapLru,
  readCachedThread,
  readLastSelectedAgentThread,
  stripExternalizedAttachmentPreviews,
  toLocalHydrationStub,
  toThreadSummary,
  sortAgentSummariesByTabOrder,
  loadAgentTabOrder,
  loadChatSummariesWithFallback,
  loadSavedGrid,
  loadThreadWithFallback,
  useChatGridPersistence,
  writeLastSelectedAgentThread,
} from './useChatGridPersistence';
import {
  MAX_FILE_DIFF_CACHE_ENTRIES,
  createWorkspaceGitService,
} from '../../files/gitTypes';
import {
  MAX_OPEN_FILE_TABS,
  appendOpenFileTabLru,
  pruneMapLru,
} from '../../FilesView';
import { invokeCommand } from '../../../../lib/ipc';
import {
  MAX_DIFF_CONTENTS_CACHE_ENTRIES,
  createDiffFileContentsLoader,
} from '../../../../lib/diffs/diffFileContents';
import {
  MAX_VOICE_HISTORY_THREADS,
  voiceSessionStore,
} from '../../../../lib/operator/voice/voiceSessionStore';

vi.mock('../../../../lib/ipc', () => ({
  invokeCommand: vi.fn(),
}));

describe('grid sorting and helpers', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  it('sorts agent summaries by tabOrder ascending', () => {
    const list = [
      { id: 't-2', tabOrder: 2 } as unknown as ExtendedChatThread,
      { id: 't-1', tabOrder: 1 } as unknown as ExtendedChatThread,
      { id: 't-3' } as unknown as ExtendedChatThread,
    ];
    const sorted = sortAgentSummariesByTabOrder(list);
    expect(sorted.map((t) => t.id)).toEqual(['t-1', 't-2', 't-3']);
    expect(loadAgentTabOrder(list)).toEqual(['t-1', 't-2', 't-3']);
  });

  it('loads summaries from localStorage fallback when invokeCommand fails or is empty', async () => {
    vi.mocked(invokeCommand).mockRejectedValueOnce(new Error('fail'));
    localStorage.setItem(CHAT_SUMMARIES_STORAGE_KEY, JSON.stringify([{ id: 't-local' }]));

    const summaries = await loadChatSummariesWithFallback(null);
    expect(summaries).toHaveLength(1);
    expect(summaries[0].id).toBe('t-local');
  });

  it('loads saved grid from localStorage fallback', async () => {
    vi.mocked(invokeCommand).mockRejectedValueOnce(new Error('fail'));
    localStorage.setItem(
      CHAT_GRID_STORAGE_KEY,
      JSON.stringify({ threadIds: ['t-1', 't-2'], focusedThreadId: 't-2' })
    );

    const grid = await loadSavedGrid(null);
    expect(grid.threadIds).toEqual(['t-1', 't-2']);
    expect(grid.focusedThreadId).toBe('t-2');
  });

  it('loads single thread with localStorage fallback', async () => {
    vi.mocked(invokeCommand).mockRejectedValueOnce(new Error('fail'));
    localStorage.setItem(`${CHAT_THREAD_STORAGE_PREFIX}t-fallback`, JSON.stringify({ id: 't-fallback', title: 'Test' }));

    const thread = await loadThreadWithFallback('t-fallback', null);
    expect(thread?.id).toBe('t-fallback');
    expect(thread?.title).toBe('Test');
  });

  it('normalizes missing items array from IPC or cached threads', async () => {
    vi.mocked(invokeCommand).mockResolvedValueOnce({
      id: 'parent-done-test',
      title: 'Completed Thread',
    });

    const loadedFromIpc = await loadThreadWithFallback('parent-done-test', null);
    expect(Array.isArray(loadedFromIpc?.items)).toBe(true);
    expect(loadedFromIpc?.items).toEqual([]);

    vi.mocked(invokeCommand).mockRejectedValueOnce(new Error('offline'));
    localStorage.setItem(
      `${CHAT_THREAD_STORAGE_PREFIX}t-cache-no-items`,
      JSON.stringify({ id: 't-cache-no-items', title: 'Cached No Items' })
    );
    const loadedFromCache = await loadThreadWithFallback('t-cache-no-items', null);
    expect(Array.isArray(loadedFromCache?.items)).toBe(true);
    expect(loadedFromCache?.items).toEqual([]);
  });

  it('does not resurrect stale localStorage summaries or grid when IPC returns authoritative empty state', async () => {
    localStorage.setItem(
      CHAT_SUMMARIES_STORAGE_KEY,
      JSON.stringify([
        { id: 't-stale-general' },
        { id: 't-agent-keep', profileId: 'agent-1' },
      ])
    );
    localStorage.setItem(
      CHAT_GRID_STORAGE_KEY,
      JSON.stringify({ threadIds: ['t-stale-general'], focusedThreadId: 't-stale-general' })
    );

    vi.mocked(invokeCommand).mockImplementation(async (cmd) => {
      if (cmd === 'list_chat_summaries') return { summaries: [] };
      if (cmd === 'load_thread_grid') return { grid: null };
      return null;
    });

    const summaries = await loadChatSummariesWithFallback(null);
    const grid = await loadSavedGrid(null);

    expect(summaries).toEqual([]);
    expect(grid).toEqual({
      threadIds: [],
      focusedThreadId: null,
      root: null,
      focusedLeafId: null,
    });
    expect(JSON.parse(localStorage.getItem(CHAT_SUMMARIES_STORAGE_KEY) || '[]')).toEqual([
      { id: 't-agent-keep', profileId: 'agent-1' },
    ]);
    expect(JSON.parse(localStorage.getItem(CHAT_GRID_STORAGE_KEY) || '{}')).toMatchObject({
      threadIds: [],
      focusedThreadId: null,
    });
  });

  it('persists and restores per-agent selected thread across routine runs and remounts', () => {
    const routineThread = {
      id: 'thr-routine-running',
      profileId: 'agent-guard',
      routineId: 'routine-1',
      status: 'running',
      title: 'Routine: Ship Guard',
    } as unknown as ExtendedChatThread;
    const manualThread = {
      id: 'thr-manual-1',
      profileId: 'agent-guard',
      status: 'idle',
      title: 'Manual Chat',
    } as unknown as ExtendedChatThread;
    const summaries = [routineThread, manualThread];

    expect(isRoutineThreadSummary(routineThread)).toBe(true);
    expect(isRoutineThreadSummary(manualThread)).toBe(false);

    // Without saved selection, skips background routine runs and prefers first manual chat
    expect(pickPreferredAgentThread(summaries, 'agent-guard', null)?.id).toBe('thr-manual-1');

    // Selecting a routine/running chat saves it cleanly per agent and survives remount
    writeLastSelectedAgentThread('agent-guard', 'thr-routine-running');
    expect(readLastSelectedAgentThread('agent-guard')).toBe('thr-routine-running');
    expect(pickPreferredAgentThread(summaries, 'agent-guard', null)?.id).toBe('thr-routine-running');
    expect(pickPreferredAgentThread(summaries, 'agent-guard', 'thr-manual-1')?.id).toBe('thr-manual-1');

    // Ephemeral drafts are ignored and do not overwrite saved real selections
    writeLastSelectedAgentThread('agent-guard', 'draft-agent-guard-123');
    expect(readLastSelectedAgentThread('agent-guard')).toBe('thr-routine-running');

    localStorage.setItem(
      CHAT_SUMMARIES_STORAGE_KEY,
      JSON.stringify(summaries),
    );
    localStorage.setItem(
      `${CHAT_THREAD_STORAGE_PREFIX}thr-routine-running`,
      JSON.stringify(routineThread),
    );
    localStorage.setItem(
      `${CHAT_THREAD_STORAGE_PREFIX}thr-manual-1`,
      JSON.stringify(manualThread),
    );

    const hydrated = hydrateInitialChatState('agent-guard', null);
    expect(hydrated.hydrated).toBe(true);
    expect(hydrated.grid.focusedThreadId).toBe('thr-routine-running');

    writeLastSelectedAgentThread('agent-guard', null);
    expect(readLastSelectedAgentThread('agent-guard')).toBeNull();
    expect(JSON.parse(localStorage.getItem(AGENT_SELECTED_THREAD_STORAGE_KEY) || '{}')).toEqual({});
  });

  it('skips internal campaign stage and sideChat threads when picking default agent thread', () => {
    const stageThread = {
      id: 'thr-campaign-stage',
      profileId: 'agent-evo',
      campaignId: 'camp-1',
      campaignStage: 'scout',
      sideChat: true,
      status: 'running',
      title: 'Campaign Scout Stage',
    } as unknown as ExtendedChatThread;
    const snakeStageThread = {
      id: 'thr-campaign-snake',
      profileId: 'agent-evo',
      campaign_id: 'camp-2',
      campaign_stage: 'build',
      status: 'idle',
      title: 'Campaign Build Stage',
    } as unknown as ExtendedChatThread;
    const sideThread = {
      id: 'thr-side',
      profileId: 'agent-evo',
      sideChat: true,
      status: 'idle',
      title: 'Side Chat',
    } as unknown as ExtendedChatThread;
    const primaryThread = {
      id: 'thr-primary',
      profileId: 'agent-evo',
      status: 'idle',
      title: 'Primary Chat',
    } as unknown as ExtendedChatThread;

    expect(isCampaignStageThreadSummary(stageThread)).toBe(true);
    expect(isCampaignStageThreadSummary(snakeStageThread)).toBe(true);
    expect(isCampaignStageThreadSummary(primaryThread)).toBe(false);

    const summaries = [stageThread, snakeStageThread, sideThread, primaryThread];
    expect(pickPreferredAgentThread(summaries, 'agent-evo', null)?.id).toBe('thr-primary');
    // Explicit initialThreadId still opens a campaign stage thread directly
    expect(pickPreferredAgentThread(summaries, 'agent-evo', 'thr-campaign-stage')?.id).toBe(
      'thr-campaign-stage',
    );
  });
});

describe('useChatGridPersistence hook', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  it('persists grid layout and provides split/drop/close actions', async () => {
    const setThreadsMap = vi.fn();
    const setKnownThreadsList = vi.fn();
    const threadWithResolvedBinding = (t: ExtendedChatThread) => t;
    const attachmentsMapRef = { current: {} };
    const writeAttachments = vi.fn();
    const isMountedRef = { current: true };

    const { result } = renderHook(() =>
      useChatGridPersistence({
        agentId: null,
        workspaceId: 'ws-1',
        draftConfig: { provider: 'antigravity', mode: 'acceptEdits', model: null, effort: null },
        threadsMap: { 't-1': { id: 't-1' } as unknown as ExtendedChatThread },
        setThreadsMap,
        knownThreadsList: [{ id: 't-1' } as unknown as ExtendedChatThread],
        setKnownThreadsList,
        threadWithResolvedBinding,
        attachmentsMapRef,
        writeAttachments,
        isMountedRef,
      })
    );

    await act(async () => {
      await result.current.persistGrid(['t-1'], 't-1');
    });

    expect(JSON.parse(localStorage.getItem(CHAT_GRID_STORAGE_KEY)!)).toMatchObject({
      schemaVersion: 2,
      threadIds: ['t-1'],
      focusedThreadId: 't-1',
    });

    act(() => {
      result.current.setGridThreadIds(['t-1', 't-2']);
      result.current.setFocusedThreadId('t-1');
    });

    act(() => {
      result.current.handleClosePane('t-1');
    });

    expect(result.current.gridThreadIds).toEqual(['t-2']);
    expect(result.current.focusedThreadId).toBe('t-2');
  });

  it('strips items from summaries, strips externalized attachment previews, and enforces LRU caps', async () => {
    const heavyThread = {
      id: 't-heavy',
      title: 'Heavy',
      status: 'idle',
      items: [
        {
          id: 'u1',
          kind: 'user',
          text: 'Huge transcript item',
          attachments: [
            {
              resourceId: 'res-1',
              displayName: 'shot.png',
              path: 'C:\\Users\\PC\\AppData\\Roaming\\Kite Code\\chat-attachments\\t-heavy\\res-1\\shot.png',
              previewDataUrl: 'data:image/png;base64,HUGE_BASE64',
            },
            {
              resourceId: '',
              displayName: 'legacy-inline.png',
              previewDataUrl: 'data:image/png;base64,LEGACY_KEEP',
            },
          ],
        },
      ],
    } as unknown as ExtendedChatThread;

    // 1. toThreadSummary strips heavy items[]
    const summary = toThreadSummary(heavyThread);
    expect(summary.id).toBe('t-heavy');
    expect(summary.items).toBeUndefined();

    // 2. stripExternalizedAttachmentPreviews strips base64 when path/resourceId exists, keeps legacy-only inline
    const cleaned = stripExternalizedAttachmentPreviews(heavyThread);
    const cleanedAtts = (cleaned.items[0] as unknown as { attachments: Array<{ previewDataUrl?: string }> }).attachments;
    expect(cleanedAtts[0].previewDataUrl).toBeUndefined();
    expect(cleanedAtts[1].previewDataUrl).toBe('data:image/png;base64,LEGACY_KEEP');

    // 3. pruneThreadsMapLru caps closed threads at MAX_CACHED_THREADS_IN_MEMORY while keeping protected/running
    const manyThreads: Record<string, ExtendedChatThread> = {};
    for (let i = 0; i < MAX_CACHED_THREADS_IN_MEMORY + 5; i += 1) {
      manyThreads[`t-${i}`] = {
        id: `t-${i}`,
        status: i === 0 ? 'running' : 'idle',
        items: [],
      } as unknown as ExtendedChatThread;
    }
    const pruned = pruneThreadsMapLru(manyThreads, ['t-1']);
    expect(Object.keys(pruned)).toHaveLength(MAX_CACHED_THREADS_IN_MEMORY);
    expect(pruned['t-0']).toBeDefined(); // running protected
    expect(pruned['t-1']).toBeDefined(); // open protected
    expect(pruned['t-2']).toBeUndefined(); // oldest closed evicted

    // 4. debounced dirty-only persistence writes only changed threads and strips externalized previews
    vi.useFakeTimers();
    try {
      const baseProps = {
        agentId: null,
        workspaceId: 'ws-1',
        draftConfig: { provider: 'antigravity' as const, mode: 'acceptEdits' as const, model: null, effort: null },
        setThreadsMap: vi.fn(),
        knownThreadsList: [heavyThread],
        setKnownThreadsList: vi.fn(),
        threadWithResolvedBinding: (t: ExtendedChatThread) => t,
        attachmentsMapRef: { current: {} },
        writeAttachments: vi.fn(),
        isMountedRef: { current: true },
      };
      const tA = { id: 't-a', title: 'A', items: [] } as unknown as ExtendedChatThread;
      const tB = heavyThread;
      const { rerender } = renderHook(
        ({ threadsMap }) => useChatGridPersistence({ ...baseProps, threadsMap }),
        { initialProps: { threadsMap: { 't-a': tA, 't-heavy': tB } } }
      );
      act(() => {
        vi.advanceTimersByTime(THREAD_LOCAL_PERSIST_DEBOUNCE_MS + 10);
      });
      expect(localStorage.getItem(`${CHAT_THREAD_STORAGE_PREFIX}t-heavy`)).not.toContain('HUGE_BASE64');
      expect(localStorage.getItem(CHAT_SUMMARIES_STORAGE_KEY)).not.toContain('Huge transcript item');

      // Remove t-heavy from localStorage; updating only t-a must NOT re-serialize untouched t-heavy.
      localStorage.removeItem(`${CHAT_THREAD_STORAGE_PREFIX}t-heavy`);
      const tA2 = { id: 't-a', title: 'A-updated', items: [] } as unknown as ExtendedChatThread;
      rerender({ threadsMap: { 't-a': tA2, 't-heavy': tB } });
      act(() => {
        vi.advanceTimersByTime(THREAD_LOCAL_PERSIST_DEBOUNCE_MS + 10);
      });
      expect(localStorage.getItem(`${CHAT_THREAD_STORAGE_PREFIX}t-a`)).toContain('A-updated');
      expect(localStorage.getItem(`${CHAT_THREAD_STORAGE_PREFIX}t-heavy`)).toBeNull();
    } finally {
      vi.useRealTimers();
    }

    // 5. Git diff cache LRU caps at MAX_FILE_DIFF_CACHE_ENTRIES
    vi.mocked(invokeCommand).mockResolvedValue({ diff: '' });
    const gitSvc = createWorkspaceGitService();
    for (let i = 0; i < MAX_FILE_DIFF_CACHE_ENTRIES + 5; i += 1) {
      await gitSvc.readWorkspaceFileDiff('ws-1', `file-${i}.ts`, false);
    }
    vi.mocked(invokeCommand).mockClear();
    // Oldest entry (file-0.ts) was evicted and must re-fetch; newest entry stays cached.
    await gitSvc.readWorkspaceFileDiff('ws-1', `file-${MAX_FILE_DIFF_CACHE_ENTRIES + 4}.ts`, false);
    expect(invokeCommand).not.toHaveBeenCalled();
    await gitSvc.readWorkspaceFileDiff('ws-1', 'file-0.ts', false);
    expect(invokeCommand).toHaveBeenCalledTimes(1);

    // 6. FilesView open tabs & map LRU helpers cap cleanly while keeping dirty tabs
    let tabs: Parameters<typeof appendOpenFileTabLru>[0] = [];
    for (let i = 0; i < MAX_OPEN_FILE_TABS + 4; i += 1) {
      tabs = appendOpenFileTabLru(tabs, {
        entryId: `e-${i}`,
        name: `f-${i}.ts`,
        relativePath: `f-${i}.ts`,
        revision: '1',
        draftText: i === 0 ? 'unsaved' : 'clean',
        initialText: 'clean',
        previewData: null,
      });
    }
    expect(tabs).toHaveLength(MAX_OPEN_FILE_TABS);
    expect(tabs.some((t) => t.entryId === 'e-0')).toBe(true); // unsaved preserved
    expect(tabs.some((t) => t.entryId === 'e-1')).toBe(false); // oldest clean evicted

    const m = new Map<string, number>([['a', 1], ['b', 2], ['c', 3]]);
    const prunedMap = pruneMapLru(m, 2, new Set(['a']));
    expect(prunedMap.size).toBe(2);
    expect(prunedMap.has('a')).toBe(true);
    expect(prunedMap.has('b')).toBe(false);
  });

  it('bounds toLocalHydrationStub below 150 KB, defers mid-turn streaming writes, and cleans evicted LRU keys', () => {
    const giantText = 'x'.repeat(20_000);
    const items = Array.from({ length: 60 }, (_, idx) => ({
      id: `item-${idx}`,
      kind: 'tool',
      title: `Tool ${idx}`,
      text: giantText,
      detail: giantText,
      status: 'completed',
      streaming: false,
      exitCode: null,
      createdAtUnixMs: idx,
      attachments: [],
    }));
    const massiveThread = {
      id: 't-massive',
      title: 'Massive Thread',
      status: 'idle',
      items,
      subagentRuns: [
        {
          subagentId: 'sub-1',
          parentThreadId: 't-massive',
          parentToolCallId: 'call-1',
          role: 'Explorer',
          status: 'completed',
          stepCount: 40,
          startedAtUnixMs: 1,
          updatedAtUnixMs: 2,
          items: items.slice(0, 20),
        },
      ],
    } as unknown as ExtendedChatThread;

    const stub = toLocalHydrationStub(massiveThread);
    const serialized = JSON.stringify(stub);
    expect(serialized.length).toBeLessThanOrEqual(MAX_LOCAL_HYDRATION_STUB_BYTES);
    expect(stub.items.length).toBeLessThanOrEqual(MAX_LOCAL_HYDRATION_STUB_ITEMS);
    expect(stub.items[stub.items.length - 1]?.id).toBe('item-59');
    expect(stub.items[0]?.text?.length).toBeLessThanOrEqual(MAX_LOCAL_HYDRATION_ITEM_TEXT_CHARS);
    expect(stub.subagentRuns?.[0]?.items).toEqual([]);
    expect(stub.subagentRuns?.[0]?.stepCount).toBe(40);

    // Trimming a multi-turn thread preserves earlierTurnIndex, earlierChangedFilesSummary, and pagination metadata
    const multiTurnItems = [
      { id: 'u-1', kind: 'user', text: 'First prompt', createdAtUnixMs: 1000, status: null, streaming: false, exitCode: null, title: null, detail: null, attachments: [] },
      { id: 'e-1', kind: 'tool', toolKind: 'edit', filePath: 'src/early.ts', addedLines: 9, removedLines: 2, text: '', title: 'Edit src/early.ts', detail: 'src/early.ts', status: 'completed', streaming: false, exitCode: null, createdAtUnixMs: 1005, attachments: [] },
      { id: 'a-1', kind: 'assistant', text: 'First reply', createdAtUnixMs: 1010, status: 'completed', streaming: false, exitCode: null, title: null, detail: null, attachments: [] },
      { id: 'u-int', kind: 'user', text: '[internal]', internalDispatch: true, createdAtUnixMs: 1015, status: null, streaming: false, exitCode: null, title: null, detail: null, attachments: [] },
      { id: 'u-cmp', kind: 'user', text: '/compact', internalCompaction: true, createdAtUnixMs: 1016, status: null, streaming: false, exitCode: null, title: null, detail: null, attachments: [] },
      ...Array.from({ length: MAX_LOCAL_HYDRATION_STUB_ITEMS + 4 }, (_, idx) => ({
        id: `filler-${idx}`,
        kind: idx % 5 === 0 ? 'user' : 'assistant',
        text: `msg-${idx}`,
        title: null,
        detail: null,
        status: 'completed',
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 2000 + idx,
        attachments: [],
      })),
    ];
    const multiStub = toLocalHydrationStub({
      id: 't-multi-stub',
      title: 'Multi Stub',
      status: 'idle',
      loadedFromIndex: 20,
      hasEarlierItems: true,
      totalItemsCount: 20 + multiTurnItems.length,
      earlierTurnIndex: [{ userItemId: 'u-0', promptText: 'Zero prompt', assistantPreview: 'Zero reply' }],
      earlierChangedFilesSummary: [{ path: 'src/zero.ts', additions: 3, deletions: 1 }],
      items: multiTurnItems,
    } as unknown as ExtendedChatThread);
    expect(multiStub.hasEarlierItems).toBe(true);
    expect(multiStub.items).toHaveLength(MAX_LOCAL_HYDRATION_STUB_ITEMS);
    expect(multiStub.loadedFromIndex).toBe(20 + (multiTurnItems.length - MAX_LOCAL_HYDRATION_STUB_ITEMS));
    expect(multiStub.earlierTurnIndex?.map((e) => e.userItemId)).toEqual(['u-0', 'u-1', 'filler-0']);
    expect(multiStub.earlierTurnIndex?.[1]?.assistantPreview).toBe('First reply');
    expect(multiStub.earlierChangedFilesSummary).toEqual([
      { path: 'src/zero.ts', additions: 3, deletions: 1 },
      { path: 'src/early.ts', additions: 9, deletions: 2 },
    ]);

    // LRU eviction also removes stale localStorage entries
    const manyThreads: Record<string, ExtendedChatThread> = {};
    for (let i = 0; i < MAX_CACHED_THREADS_IN_MEMORY + 3; i += 1) {
      const id = `t-lru-${i}`;
      localStorage.setItem(`${CHAT_THREAD_STORAGE_PREFIX}${id}`, '{}');
      manyThreads[id] = { id, status: 'idle', items: [] } as unknown as ExtendedChatThread;
    }
    pruneThreadsMapLru(manyThreads, []);
    expect(localStorage.getItem(`${CHAT_THREAD_STORAGE_PREFIX}t-lru-0`)).toBeNull();
    expect(localStorage.getItem(`${CHAT_THREAD_STORAGE_PREFIX}t-lru-1`)).toBeNull();
    expect(localStorage.getItem(`${CHAT_THREAD_STORAGE_PREFIX}t-lru-2`)).toBeNull();
    expect(
      localStorage.getItem(`${CHAT_THREAD_STORAGE_PREFIX}t-lru-${MAX_CACHED_THREADS_IN_MEMORY + 2}`)
    ).toBe('{}');

    // Mid-turn streaming deltas do not write to localStorage until the turn settles
    vi.useFakeTimers();
    try {
      const baseProps = {
        agentId: null,
        workspaceId: 'ws-1',
        draftConfig: { provider: 'antigravity' as const, mode: 'acceptEdits' as const, model: null, effort: null },
        setThreadsMap: vi.fn(),
        knownThreadsList: [],
        setKnownThreadsList: vi.fn(),
        threadWithResolvedBinding: (t: ExtendedChatThread) => t,
        attachmentsMapRef: { current: {} },
        writeAttachments: vi.fn(),
        isMountedRef: { current: true },
      };
      const settled0 = {
        id: 't-stream',
        title: 'Stream',
        status: 'idle',
        items: [{ id: 'm1', kind: 'assistant', text: 'v0', streaming: false }],
      } as unknown as ExtendedChatThread;

      const { rerender } = renderHook(
        ({ threadsMap }) => useChatGridPersistence({ ...baseProps, threadsMap }),
        { initialProps: { threadsMap: { 't-stream': settled0 } } }
      );
      act(() => {
        vi.advanceTimersByTime(THREAD_LOCAL_PERSIST_DEBOUNCE_MS + 10);
      });
      expect(localStorage.getItem(`${CHAT_THREAD_STORAGE_PREFIX}t-stream`)).toContain('"v0"');

      for (let step = 1; step <= 5; step += 1) {
        const streamingNext = {
          id: 't-stream',
          title: 'Stream',
          status: 'running',
          items: [{ id: 'm1', kind: 'assistant', text: `delta-${step}`, streaming: true }],
        } as unknown as ExtendedChatThread;
        rerender({ threadsMap: { 't-stream': streamingNext } });
        act(() => {
          vi.advanceTimersByTime(THREAD_LOCAL_PERSIST_DEBOUNCE_MS + 10);
        });
      }
      // Still holds the pre-stream 'v0' snapshot; zero mid-turn overwrites occurred
      expect(localStorage.getItem(`${CHAT_THREAD_STORAGE_PREFIX}t-stream`)).toContain('"v0"');
      expect(localStorage.getItem(`${CHAT_THREAD_STORAGE_PREFIX}t-stream`)).not.toContain('delta-');

      const settledFinal = {
        id: 't-stream',
        title: 'Stream',
        status: 'idle',
        items: [{ id: 'm1', kind: 'assistant', text: 'settled-final', streaming: false }],
      } as unknown as ExtendedChatThread;
      rerender({ threadsMap: { 't-stream': settledFinal } });
      act(() => {
        vi.advanceTimersByTime(THREAD_LOCAL_PERSIST_DEBOUNCE_MS + 10);
      });
      expect(localStorage.getItem(`${CHAT_THREAD_STORAGE_PREFIX}t-stream`)).toContain('settled-final');
    } finally {
      vi.useRealTimers();
    }
  });

  it('evicts dropped thread IDs from lastPersistedThreadsRef so re-added identical references persist again and strips subagentRuns items in summaries', () => {
    const heavySubagentThread = {
      id: 't-sub-strip',
      title: 'Sub Strip',
      status: 'idle',
      items: [{ id: 'm1', kind: 'user', text: 'parent msg' }],
      subagentRuns: [
        {
          subagentId: 'sub-1',
          parentThreadId: 't-sub-strip',
          parentToolCallId: 'call-1',
          role: 'Explorer',
          status: 'completed',
          stepCount: 2,
          startedAtUnixMs: 1,
          updatedAtUnixMs: 2,
          items: [{ id: 'sub-m1', kind: 'assistant', text: 'subagent heavy step' }],
        },
      ],
    } as unknown as ExtendedChatThread;

    const summary = toThreadSummary(heavySubagentThread);
    expect(summary.items).toBeUndefined();
    expect(summary.subagentRuns?.[0]?.items).toEqual([]);

    vi.useFakeTimers();
    try {
      const baseProps = {
        agentId: null,
        workspaceId: 'ws-1',
        draftConfig: { provider: 'antigravity' as const, mode: 'acceptEdits' as const, model: null, effort: null },
        setThreadsMap: vi.fn(),
        knownThreadsList: [],
        setKnownThreadsList: vi.fn(),
        threadWithResolvedBinding: (t: ExtendedChatThread) => t,
        attachmentsMapRef: { current: {} },
        writeAttachments: vi.fn(),
        isMountedRef: { current: true },
      };

      const tKeep = { id: 't-keep', title: 'Keep', items: [] } as unknown as ExtendedChatThread;
      const tEvict = { id: 't-evict', title: 'EvictMe', items: [] } as unknown as ExtendedChatThread;

      const { rerender } = renderHook(
        ({ threadsMap }) => useChatGridPersistence({ ...baseProps, threadsMap }),
        { initialProps: { threadsMap: { 't-keep': tKeep, 't-evict': tEvict } as Record<string, ExtendedChatThread> } }
      );

      act(() => {
        vi.advanceTimersByTime(THREAD_LOCAL_PERSIST_DEBOUNCE_MS + 10);
      });
      expect(localStorage.getItem(`${CHAT_THREAD_STORAGE_PREFIX}t-evict`)).toContain('EvictMe');

      // Simulate LRU eviction: t-evict is dropped from threadsMap and removed from localStorage.
      localStorage.removeItem(`${CHAT_THREAD_STORAGE_PREFIX}t-evict`);
      rerender({ threadsMap: { 't-keep': tKeep } });

      // Re-opening the exact same tEvict object reference must see it was evicted from lastPersistedThreadsRef
      // and write its snapshot back to localStorage.
      rerender({ threadsMap: { 't-keep': tKeep, 't-evict': tEvict } });
      act(() => {
        vi.advanceTimersByTime(THREAD_LOCAL_PERSIST_DEBOUNCE_MS + 10);
      });
      expect(localStorage.getItem(`${CHAT_THREAD_STORAGE_PREFIX}t-evict`)).toContain('EvictMe');
    } finally {
      vi.useRealTimers();
    }
  });

  it('applies pruneThreadsMapLru and toThreadSummary when handleToggleSplit creates a new thread', async () => {
    const initialMap: Record<string, ExtendedChatThread> = {};
    for (let i = 0; i < MAX_CACHED_THREADS_IN_MEMORY; i += 1) {
      initialMap[`t-${i}`] = {
        id: `t-${i}`,
        title: `Thread ${i}`,
        status: 'idle',
        items: [],
      } as unknown as ExtendedChatThread;
    }

    let currentThreadsMap = initialMap;
    const setThreadsMap = vi.fn((updater) => {
      currentThreadsMap = typeof updater === 'function' ? updater(currentThreadsMap) : updater;
    });
    let currentKnown: ExtendedChatThread[] = [initialMap['t-0']];
    const setKnownThreadsList = vi.fn((updater) => {
      currentKnown = typeof updater === 'function' ? updater(currentKnown) : updater;
    });

    const createdSplitThread = {
      id: 't-split-new',
      title: 'Split New',
      status: 'idle',
      items: [{ id: 'm-split', kind: 'user', text: 'SPLIT_FULL_ITEM' }],
      subagentRuns: [
        {
          subagentId: 'sub-split',
          parentThreadId: 't-split-new',
          parentToolCallId: 'call-split',
          role: 'Explorer',
          status: 'completed',
          stepCount: 1,
          startedAtUnixMs: 1,
          updatedAtUnixMs: 2,
          items: [{ id: 'sub-item', kind: 'assistant', text: 'SPLIT_SUBAGENT_ITEM' }],
        },
      ],
    } as unknown as ExtendedChatThread;

    vi.mocked(invokeCommand).mockImplementation(async (cmd) => {
      if (cmd === 'create_general_chat') return createdSplitThread;
      return undefined;
    });

    const { result } = renderHook(() =>
      useChatGridPersistence({
        agentId: null,
        workspaceId: 'ws-1',
        draftConfig: { provider: 'antigravity', mode: 'acceptEdits', model: null, effort: null },
        threadsMap: currentThreadsMap,
        setThreadsMap,
        knownThreadsList: currentKnown,
        setKnownThreadsList,
        threadWithResolvedBinding: (t) => t,
        attachmentsMapRef: { current: {} },
        writeAttachments: vi.fn(),
        isMountedRef: { current: true },
        initialGrid: { threadIds: ['t-0'], focusedThreadId: 't-0' },
      })
    );

    await act(async () => {
      await result.current.handleToggleSplit();
    });

    // handleToggleSplit opens an in-memory ephemeral draft (zero create_general_chat IPC, zero knownThreadsList pollution)
    expect(
      vi.mocked(invokeCommand).mock.calls.filter(([cmd]) => cmd === 'create_general_chat')
    ).toHaveLength(0);
    expect(
      vi.mocked(invokeCommand).mock.calls.filter(([cmd]) => cmd === 'save_thread_grid')
    ).toHaveLength(0);
    expect(Object.keys(currentThreadsMap)).toHaveLength(MAX_CACHED_THREADS_IN_MEMORY);
    expect(currentThreadsMap['t-0']).toBeDefined();
    const draftId = Object.keys(currentThreadsMap).find((id) => id.startsWith('draft-'));
    expect(draftId).toBeDefined();
    expect(currentThreadsMap['t-1']).toBeUndefined();
    expect(currentKnown.some((t) => t.id === draftId)).toBe(false);

    // persistGrid strips ephemeral draft leaves so only persisted thread IDs reach storage
    await act(async () => {
      await result.current.persistGrid(result.current.splitTree, draftId ?? null);
    });
    await vi.waitFor(() => {
      const saveCalls = vi.mocked(invokeCommand).mock.calls.filter(([cmd]) => cmd === 'save_thread_grid');
      expect(saveCalls).toHaveLength(1);
    });
    const saveCalls = vi.mocked(invokeCommand).mock.calls.filter(([cmd]) => cmd === 'save_thread_grid');
    const savedGridArg = (saveCalls[0][1] as { grid: { threadIds: string[]; focusedThreadId: string } }).grid;
    expect(savedGridArg.threadIds).toEqual(['t-0']);
    expect(savedGridArg.focusedThreadId).toBe('t-0');
    expect(localStorage.getItem(`${CHAT_THREAD_STORAGE_PREFIX}${draftId}`)).toBeNull();
  });

  it('bounds diffFileContents cache to MAX_DIFF_CONTENTS_CACHE_ENTRIES (24) and voiceSessionStore turnsByThread to MAX_VOICE_HISTORY_THREADS (8)', async () => {
    expect(MAX_DIFF_CONTENTS_CACHE_ENTRIES).toBe(24);
    expect(MAX_VOICE_HISTORY_THREADS).toBe(8);

    const fetchContents = vi.fn().mockResolvedValue({
      oldContent: 'old',
      newContent: 'new',
    });
    const loader = createDiffFileContentsLoader('ws-lru', fetchContents);
    const makeMeta = (idx: number) =>
      ({
        name: `src/file-${idx}.ts`,
        type: 'change',
        hunks: [],
        splitLineCount: 0,
        unifiedLineCount: 0,
        deletionLines: ['old'],
        additionLines: ['new'],
      }) as unknown as Parameters<typeof loader>[0];

    for (let i = 0; i < MAX_DIFF_CONTENTS_CACHE_ENTRIES; i += 1) {
      await loader(makeMeta(i));
    }
    // Touch file-0 so file-1 becomes the least recently used entry
    await loader(makeMeta(0));
    // Insert 25th entry -> must evict file-1
    await loader(makeMeta(MAX_DIFF_CONTENTS_CACHE_ENTRIES));

    fetchContents.mockClear();
    await loader(makeMeta(0));
    await loader(makeMeta(MAX_DIFF_CONTENTS_CACHE_ENTRIES));
    expect(fetchContents).not.toHaveBeenCalled();

    await loader(makeMeta(1));
    expect(fetchContents).toHaveBeenCalledTimes(1);

    const createdVoiceThreads: string[] = ['vt-bound'];
    try {
      voiceSessionStore.startSession('vt-bound', 'thread');
      voiceSessionStore.addThreadVoiceTurn('vt-bound', {
        turnId: 'turn-bound',
        userPrompt: 'bound prompt',
        source: 'voz',
        reply: 'bound reply',
        createdAt: 1,
      });

      for (let i = 0; i < MAX_VOICE_HISTORY_THREADS + 2; i += 1) {
        const tid = `vt-hist-${i}`;
        createdVoiceThreads.push(tid);
        voiceSessionStore.addThreadVoiceTurn(tid, {
          turnId: `turn-${i}`,
          userPrompt: `prompt ${i}`,
          source: 'voz',
          reply: `reply ${i}`,
          createdAt: 10 + i,
        });
      }

      const internalMap = (
        voiceSessionStore as unknown as { turnsByThread: Record<string, unknown[]> }
      ).turnsByThread;
      expect(Object.keys(internalMap).length).toBeLessThanOrEqual(MAX_VOICE_HISTORY_THREADS);
      expect(internalMap['vt-bound']).toBeDefined();
      expect(internalMap['vt-hist-0']).toBeUndefined();
      // Evicted inactive thread still reloads seamlessly from localStorage on demand
      expect(voiceSessionStore.getThreadVoiceTurns('vt-hist-0')).toHaveLength(1);
    } finally {
      voiceSessionStore.stopSession();
      for (const tid of createdVoiceThreads) {
        voiceSessionStore.clearThreadVoiceTurns(tid);
      }
    }
  });

  it('never persists isHydratingTail shells (debounced or on unmount) and self-heals poisoned localStorage stubs', () => {
    vi.useFakeTimers();
    try {
      const baseProps = {
        agentId: null,
        workspaceId: 'ws-1',
        draftConfig: { provider: 'antigravity' as const, mode: 'acceptEdits' as const, model: null, effort: null },
        setThreadsMap: vi.fn(),
        knownThreadsList: [],
        setKnownThreadsList: vi.fn(),
        threadWithResolvedBinding: (t: ExtendedChatThread) => t,
        attachmentsMapRef: { current: {} },
        writeAttachments: vi.fn(),
        isMountedRef: { current: true },
      };

      const hydratingShell = {
        id: 't-shell-only',
        title: 'Shell Only',
        status: 'idle',
        items: [],
        isHydratingTail: true,
      } as unknown as ExtendedChatThread;

      const { rerender, unmount } = renderHook(
        ({ threadsMap }) => useChatGridPersistence({ ...baseProps, threadsMap }),
        { initialProps: { threadsMap: { 't-shell-only': hydratingShell } } }
      );

      // Debounced flush must skip optimistic hydrating shells
      act(() => {
        vi.advanceTimersByTime(THREAD_LOCAL_PERSIST_DEBOUNCE_MS + 10);
      });
      expect(localStorage.getItem(`${CHAT_THREAD_STORAGE_PREFIX}t-shell-only`)).toBeNull();

      // Unmount flush must also skip optimistic hydrating shells
      const hydratingWithOptimistic = {
        ...hydratingShell,
        items: [{ id: 'u-opt', kind: 'user', text: 'continua' }],
        status: 'running',
      } as unknown as ExtendedChatThread;
      rerender({ threadsMap: { 't-shell-only': hydratingWithOptimistic } });
      unmount();
      expect(localStorage.getItem(`${CHAT_THREAD_STORAGE_PREFIX}t-shell-only`)).toBeNull();

      // Once hydrated (isHydratingTail: false), persistence writes the real thread cleanly
      const hydrated = {
        ...hydratingShell,
        isHydratingTail: false,
        items: [{ id: 'm-real', kind: 'user', text: 'real history' }],
      } as unknown as ExtendedChatThread;
      renderHook(() =>
        useChatGridPersistence({ ...baseProps, threadsMap: { 't-shell-only': hydrated } })
      );
      act(() => {
        vi.advanceTimersByTime(THREAD_LOCAL_PERSIST_DEBOUNCE_MS + 10);
      });
      expect(localStorage.getItem(`${CHAT_THREAD_STORAGE_PREFIX}t-shell-only`)).toContain('real history');

      // Legacy poisoned stub with isHydratingTail: true must be ignored and evicted on read
      localStorage.setItem(
        `${CHAT_THREAD_STORAGE_PREFIX}t-poisoned`,
        JSON.stringify({ id: 't-poisoned', title: 'Poisoned', items: [], isHydratingTail: true })
      );
      expect(readCachedThread('t-poisoned')).toBeNull();
      expect(localStorage.getItem(`${CHAT_THREAD_STORAGE_PREFIX}t-poisoned`)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
