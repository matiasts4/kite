import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import {
  CHAT_GRID_STORAGE_KEY,
  CHAT_SUMMARIES_STORAGE_KEY,
  CHAT_THREAD_STORAGE_PREFIX,
  MAX_CACHED_THREADS_IN_MEMORY,
} from './hooks/useChatGridPersistence';
import {
  areSubagentRunsEquivalent,
  evictExcessHydratedThreads,
  MAX_HYDRATED_THREADS_IN_MEMORY,
  useChatSession,
} from './useChatSession';
import { clearThreadPrefetchCache } from './session/threadPrefetch';
import type { AgentProfile } from '../../../types';
import type { ExtendedChatThread } from './types';
import { invokeCommand } from '../../../lib/ipc';
import { requestNewThread } from '../../../lib/newThreadRequest';
import { toast } from '../../../lib/toast';

vi.mock('../../../lib/toast', () => ({
  toast: {
    info: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('../../../lib/ipc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/ipc')>();
  const invokeMock = vi.fn();
  return {
    ...actual,
    invokeCommand: invokeMock,
    regenerateChatThreadTitle: vi.fn((threadId: string, profileId?: string | null) =>
      invokeMock('regenerate_chat_thread_title', {
        supportedSchemaVersion: 1,
        threadId,
        ...(profileId ? { profileId } : {}),
      }),
    ),
    isTauriEnvironment: () => true,
    subscribeEvent: vi.fn().mockResolvedValue(() => {}),
    listConnections: vi.fn().mockResolvedValue([]),
  };
});

vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: vi.fn().mockResolvedValue(() => {}),
  }),
}));

describe('useChatSession instant hydration', () => {
  beforeEach(() => {
    localStorage.clear();
    clearThreadPrefetchCache();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('hydrates cached grid and thread from localStorage without blocking behind initial spinner while backend refreshes', () => {
    const cachedThread = {
      id: 't-cached',
      title: 'Cached Thread',
      provider: 'claude',
      status: 'idle',
      items: [{ id: 'm1', kind: 'user', text: 'hello' }],
    };
    localStorage.setItem(CHAT_SUMMARIES_STORAGE_KEY, JSON.stringify([cachedThread]));
    localStorage.setItem(
      CHAT_GRID_STORAGE_KEY,
      JSON.stringify({ threadIds: ['t-cached'], focusedThreadId: 't-cached' })
    );
    localStorage.setItem(`${CHAT_THREAD_STORAGE_PREFIX}t-cached`, JSON.stringify(cachedThread));

    // Pending IPC promises simulate a slow backend response
    vi.mocked(invokeCommand).mockImplementation(() => new Promise(() => {}));

    const { result } = renderHook(() =>
      useChatSession({
        workspaceId: 'ws-1',
        threadId: null,
        agents: [],
        ownsNewThreadRequests: true,
      })
    );

    expect(result.current.isLoadingInitial).toBe(false);
    expect(result.current.gridThreadIds).toEqual(['t-cached']);
    expect(result.current.focusedThreadId).toBe('t-cached');
    expect(result.current.threadsMap['t-cached']?.title).toBe('Cached Thread');
  });

  it('still reconciles with backend on initial mount when initialThreadId is cached and clears stale summaries on empty IPC', async () => {
    const staleThread = {
      id: 't-init-cached',
      title: 'Stale Title',
      provider: 'claude',
      status: 'idle',
      items: [],
    };
    const freshThread = {
      ...staleThread,
      title: 'Fresh Title',
    };
    localStorage.setItem(CHAT_SUMMARIES_STORAGE_KEY, JSON.stringify([staleThread]));
    localStorage.setItem(`${CHAT_THREAD_STORAGE_PREFIX}t-init-cached`, JSON.stringify(staleThread));

    vi.mocked(invokeCommand).mockImplementation(async (cmd) => {
      if (cmd === 'list_chat_summaries') return { summaries: [] };
      if (cmd === 'load_chat_thread') return freshThread;
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      return null;
    });

    const { result } = renderHook(() =>
      useChatSession({
        workspaceId: 'ws-1',
        threadId: 't-init-cached',
        agents: [],
        ownsNewThreadRequests: true,
      })
    );

    expect(result.current.isLoadingInitial).toBe(false);
    expect(result.current.focusedThreadId).toBe('t-init-cached');

    await waitFor(() => {
      expect(result.current.threadsMap['t-init-cached']?.title).toBe('Fresh Title');
      expect(result.current.knownThreadsList).toEqual([]);
    });
  });

  it('switches to a cached thread synchronously without flashing initial spinner or refetching all summaries', async () => {
    const t1 = {
      id: 't-1',
      title: 'Thread One',
      provider: 'claude',
      status: 'idle',
      items: [{ id: 'm1', kind: 'user', text: 'first' }],
    };
    const t2Cached = {
      id: 't-2',
      title: 'Thread Two Cached',
      provider: 'claude',
      status: 'idle',
      items: [{ id: 'm2', kind: 'user', text: 'second cached' }],
    };
    const t2Fresh = {
      ...t2Cached,
      title: 'Thread Two Fresh',
    };
    localStorage.setItem(CHAT_SUMMARIES_STORAGE_KEY, JSON.stringify([t1, t2Cached]));
    localStorage.setItem(
      CHAT_GRID_STORAGE_KEY,
      JSON.stringify({ threadIds: ['t-1'], focusedThreadId: 't-1' })
    );
    localStorage.setItem(`${CHAT_THREAD_STORAGE_PREFIX}t-1`, JSON.stringify(t1));
    localStorage.setItem(`${CHAT_THREAD_STORAGE_PREFIX}t-2`, JSON.stringify(t2Cached));

    let resolveT2: ((value: unknown) => void) | undefined;
    vi.mocked(invokeCommand).mockImplementation((cmd, args) => {
      if (cmd === 'list_chat_summaries') return Promise.resolve({ summaries: [t1, t2Cached] });
      if (cmd === 'load_thread_grid') return Promise.resolve({ grid: { threadIds: ['t-1'], focusedThreadId: 't-1' } });
      if (cmd === 'load_chat_thread' && (args as { threadId?: string })?.threadId === 't-1') {
        return Promise.resolve(t1);
      }
      if (cmd === 'load_chat_thread' && (args as { threadId?: string })?.threadId === 't-2') {
        return new Promise((resolve) => {
          resolveT2 = resolve;
        });
      }
      if (cmd === 'list_chat_provider_models') return Promise.resolve({ models: [] });
      if (cmd === 'list_provider_agents') return Promise.resolve({ agents: [] });
      return Promise.resolve(null);
    });

    const { result, rerender } = renderHook(
      ({ threadId }: { threadId: string | null }) =>
        useChatSession({
          workspaceId: 'ws-1',
          threadId,
          agents: [],
          ownsNewThreadRequests: true,
        }),
      { initialProps: { threadId: 't-1' as string | null } }
    );

    await waitFor(() => {
      expect(result.current.focusedThreadId).toBe('t-1');
    });

    const summaryCallsBeforeSwitch = vi
      .mocked(invokeCommand)
      .mock.calls.filter(([cmd]) => cmd === 'list_chat_summaries').length;

    rerender({ threadId: 't-2' });

    // Immediate switch using cached snapshot, zero initial-loading flash, zero extra summary list waterfall
    expect(result.current.isLoadingInitial).toBe(false);
    expect(result.current.focusedThreadId).toBe('t-2');
    expect(result.current.gridThreadIds).toEqual(['t-2']);
    expect(result.current.threadsMap['t-2']?.title).toBe('Thread Two Cached');
    const summaryCallsAfterSwitch = vi
      .mocked(invokeCommand)
      .mock.calls.filter(([cmd]) => cmd === 'list_chat_summaries').length;
    expect(summaryCallsAfterSwitch).toBe(summaryCallsBeforeSwitch);

    resolveT2?.(t2Fresh);
    await waitFor(() => {
      expect(result.current.threadsMap['t-2']?.title).toBe('Thread Two Fresh');
    });
  });

  it('keeps the active thread mounted while a cold target loads and drops stale responses on rapid switches', async () => {
    const t1 = {
      id: 't-1',
      title: 'Thread One',
      provider: 'claude',
      status: 'idle',
      items: [{ id: 'm1', kind: 'user', text: 'first' }],
    };
    const t2 = {
      id: 't-2',
      title: 'Thread Two',
      provider: 'claude',
      status: 'idle',
      items: [{ id: 'm2', kind: 'user', text: 'second' }],
    };
    const t3 = {
      id: 't-3',
      title: 'Thread Three',
      provider: 'claude',
      status: 'idle',
      items: [{ id: 'm3', kind: 'user', text: 'third' }],
    };
    localStorage.setItem(CHAT_SUMMARIES_STORAGE_KEY, JSON.stringify([t1, t2, t3]));
    localStorage.setItem(`${CHAT_THREAD_STORAGE_PREFIX}t-1`, JSON.stringify(t1));

    let resolveT2: ((value: unknown) => void) | undefined;
    let resolveT3: ((value: unknown) => void) | undefined;
    vi.mocked(invokeCommand).mockImplementation((cmd, args) => {
      if (cmd === 'list_chat_summaries') return Promise.resolve({ summaries: [t1, t2, t3] });
      if (cmd === 'load_chat_thread') {
        const tid = (args as { threadId?: string })?.threadId;
        if (tid === 't-1') return Promise.resolve(t1);
        if (tid === 't-2') return new Promise((resolve) => { resolveT2 = resolve; });
        if (tid === 't-3') return new Promise((resolve) => { resolveT3 = resolve; });
      }
      if (cmd === 'list_chat_provider_models') return Promise.resolve({ models: [] });
      if (cmd === 'list_provider_agents') return Promise.resolve({ agents: [] });
      return Promise.resolve(null);
    });

    const { result, rerender } = renderHook(
      ({ threadId }: { threadId: string | null }) =>
        useChatSession({
          workspaceId: 'ws-1',
          threadId,
          agents: [],
          ownsNewThreadRequests: true,
        }),
      { initialProps: { threadId: 't-1' as string | null } }
    );

    await waitFor(() => {
      expect(result.current.focusedThreadId).toBe('t-1');
    });

    // Click t-2 (cold): switches on frame 0 with optimistic summary shell while IPC loads
    rerender({ threadId: 't-2' });
    expect(result.current.isLoadingInitial).toBe(false);
    expect(result.current.gridThreadIds).toEqual(['t-2']);
    expect(result.current.threadsMap['t-2']?.isHydratingTail).toBe(true);

    // Rapidly click t-3 before t-2 finishes
    rerender({ threadId: 't-3' });
    expect(result.current.isLoadingInitial).toBe(false);

    // Latest click resolves first
    await act(async () => {
      resolveT3?.(t3);
    });
    await waitFor(() => {
      expect(result.current.focusedThreadId).toBe('t-3');
      expect(result.current.gridThreadIds).toEqual(['t-3']);
    });

    // Stale t-2 resolves later -> must NOT overwrite t-3
    await act(async () => {
      resolveT2?.(t2);
    });
    expect(result.current.focusedThreadId).toBe('t-3');
    expect(result.current.gridThreadIds).toEqual(['t-3']);
  });

  it('re-attaches detached live runs on mount and reconciles threads when liveRuns transitions to idle', async () => {
    const runningThread = {
      id: 't-detached',
      title: 'Detached Long Turn',
      provider: 'antigravity',
      status: 'running',
      items: [
        { id: 'u1', kind: 'user', text: 'run suite', status: 'completed', streaming: false },
        {
          id: 'tool-npx',
          kind: 'tool',
          toolKind: 'commandExecution',
          toolName: 'run_command',
          command: 'npx vitest run',
          text: '',
          status: 'running',
          streaming: true,
        },
      ],
    };
    const settledThread = {
      ...runningThread,
      status: 'idle',
      items: [
        { id: 'u1', kind: 'user', text: 'run suite', status: 'completed', streaming: false },
        {
          id: 'tool-npx',
          kind: 'tool',
          toolKind: 'commandExecution',
          toolName: 'run_command',
          command: 'npx vitest run',
          text: 'All tests passed',
          status: 'completed',
          streaming: false,
        },
        {
          id: 'asst-final',
          kind: 'assistant',
          text: 'Verified everything passed.',
          status: 'completed',
          streaming: false,
        },
      ],
    };

    vi.mocked(invokeCommand).mockImplementation(async (cmd) => {
      if (cmd === 'list_chat_summaries') return { summaries: [runningThread] };
      if (cmd === 'load_thread_grid') {
        return { grid: { threadIds: ['t-detached'], focusedThreadId: 't-detached' } };
      }
      if (cmd === 'load_chat_thread') return runningThread;
      if (cmd === 'list_live_chat_runs') {
        return [
          {
            runId: 'run-detached-99',
            threadId: 't-detached',
            profileId: null,
            workspaceId: 'ws-1',
            provider: 'antigravity',
            title: 'Detached Long Turn',
            needsYou: false,
            startedAtUnixMs: 1000,
            nextSequence: 4,
            line: 'Running...',
          },
        ];
      }
      if (cmd === 'read_chat_turn_updates') {
        return {
          schemaVersion: 1,
          runId: 'run-detached-99',
          nextSequence: 6,
          finished: true,
          resyncRequired: false,
          events: [
            {
              sequence: 5,
              kind: 'upsert',
              item: settledThread.items[1],
            },
            {
              sequence: 6,
              kind: 'upsert',
              item: settledThread.items[2],
            },
          ],
        };
      }
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      return null;
    });

    const { result } = renderHook(() =>
      useChatSession({
        workspaceId: 'ws-1',
        threadId: null,
        agents: [],
        ownsNewThreadRequests: true,
      })
    );

    await waitFor(() => {
      expect(result.current.threadsMap['t-detached']?.status).toBe('idle');
    });
    expect(
      result.current.threadsMap['t-detached']?.items.some(
        (it) => it.text === 'Verified everything passed.'
      )
    ).toBe(true);
    expect(
      vi
        .mocked(invokeCommand)
        .mock.calls.some(
          ([cmd, args]) =>
            cmd === 'read_chat_turn_updates' &&
            (args as { runId?: string; afterSequence?: number })?.runId === 'run-detached-99' &&
            (args as { afterSequence?: number })?.afterSequence === 4
        )
    ).toBe(true);
  });

  it('reconciles a stale running thread immediately when liveRuns drops it without sending another message', async () => {
    vi.useFakeTimers();
    try {
      const runningThread = {
        id: 't-reconcile',
        title: 'Heartbeat Turn',
        provider: 'antigravity',
        status: 'running',
        items: [
          {
            id: 'tool-npx',
            kind: 'tool',
            toolKind: 'commandExecution',
            status: 'running',
            streaming: true,
            text: '',
          },
        ],
      };
      const finishedThread = {
        ...runningThread,
        status: 'idle',
        items: [
          {
            id: 'tool-npx',
            kind: 'tool',
            toolKind: 'commandExecution',
            status: 'completed',
            streaming: false,
            text: 'done',
          },
          {
            id: 'asst-1',
            kind: 'assistant',
            status: 'completed',
            streaming: false,
            text: 'Final response synced automatically.',
          },
        ],
      };

      let livePhase: 'active' | 'idle' = 'active';
      vi.mocked(invokeCommand).mockImplementation(async (cmd) => {
        if (cmd === 'list_chat_summaries') return { summaries: [runningThread] };
        if (cmd === 'load_thread_grid') {
          return { grid: { threadIds: ['t-reconcile'], focusedThreadId: 't-reconcile' } };
        }
        if (cmd === 'load_chat_thread') {
          return livePhase === 'active' ? runningThread : finishedThread;
        }
        if (cmd === 'list_live_chat_runs') {
          return livePhase === 'active'
            ? [
                {
                  // Intentionally omit runId to simulate an already-running heartbeat transition
                  threadId: 't-reconcile',
                  profileId: null,
                  workspaceId: 'ws-1',
                  provider: 'antigravity',
                  title: 'Heartbeat Turn',
                  needsYou: false,
                  startedAtUnixMs: 1000,
                  line: null,
                },
              ]
            : [];
        }
        if (cmd === 'list_chat_provider_models') return { models: [] };
        if (cmd === 'list_provider_agents') return { agents: [] };
        return null;
      });

      const { result } = renderHook(() =>
        useChatSession({
          workspaceId: 'ws-1',
          threadId: null,
          agents: [],
          ownsNewThreadRequests: true,
        })
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(result.current.threadsMap['t-reconcile']?.status).toBe('running');

      livePhase = 'idle';
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4100);
      });

      expect(result.current.threadsMap['t-reconcile']?.status).toBe('idle');
      expect(
        result.current.threadsMap['t-reconcile']?.items.some(
          (it) => it.text === 'Final response synced automatically.'
        )
      ).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('prevents initial mount initChatView from clobbering a new-thread request and assigns workspace / syncs titles cleanly', async () => {
    let resolveSavedGrid: ((val: unknown) => void) | null = null;
    const assignedEvents: Array<{ threadId?: string; workspaceId?: string | null }> = [];
    const onAssigned = (e: Event) =>
      assignedEvents.push((e as CustomEvent<{ threadId?: string; workspaceId?: string | null }>).detail);
    window.addEventListener('kite:thread-workspace-assigned', onAssigned);

    let summaryTitle = 'New Chat';
    let summaryWorkspaceId: string | null = 'ws-kite';

    const oldThread = {
      id: 't-old',
      title: 'Old Thread',
      provider: 'claude',
      status: 'idle',
      workspaceId: null,
      items: [],
    };
    const newWsThread = {
      id: 't-new-ws',
      title: 'New Chat',
      provider: 'claude',
      status: 'idle',
      workspaceId: 'ws-kite',
      items: [],
    };
    const createdNullThreads: Array<string | null> = [];

    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const params = (args ?? {}) as Record<string, any>;
      if (cmd === 'load_thread_grid') {
        return new Promise((resolve) => {
          resolveSavedGrid = resolve;
        });
      }
      if (cmd === 'list_chat_summaries') {
        return {
          summaries: [
            { ...newWsThread, title: summaryTitle, workspaceId: summaryWorkspaceId },
            oldThread,
          ],
        };
      }
      if (cmd === 'load_chat_thread') {
        return params.threadId === 't-new-ws' ? newWsThread : oldThread;
      }
      if (cmd === 'create_general_chat') {
        createdNullThreads.push(params.workspaceId ?? null);
        if (params.workspaceId === 'ws-other' || params.workspaceId === 'ws-kite') {
          return { ...newWsThread, workspaceId: params.workspaceId };
        }
        return {
          id: 't-unassigned',
          title: 'New Chat',
          provider: 'claude',
          status: 'idle',
          workspaceId: null,
          items: [],
        };
      }
      if (cmd === 'start_chat_turn') {
        return {
          schemaVersion: 1,
          runId: 'run-ws-1',
          thread: {
            ...newWsThread,
            workspaceId: summaryWorkspaceId,
            status: 'idle',
            items: [{ id: 'u1', kind: 'user', text: params.prompt }],
          },
        };
      }
      if (cmd === 'update_chat_configuration') {
        if (params.threadId === 't-new-ws') {
          summaryWorkspaceId = params.workspaceId ?? null;
          return {
            ...newWsThread,
            workspaceId: summaryWorkspaceId,
          };
        }
        return {
          id: params.threadId,
          title: 'New Chat',
          provider: 'claude',
          status: 'idle',
          workspaceId: params.workspaceId ?? null,
          items: [],
        };
      }
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      if (cmd === 'list_live_chat_runs') return [];
      return null;
    });

    try {
      const { result } = renderHook(() =>
        useChatSession({
          workspaceId: 'ws-code',
          threadId: null,
          agents: [],
          ownsNewThreadRequests: true,
        })
      );

      await act(async () => {
        requestNewThread('ws-kite');
        await Promise.resolve();
      });

      const initialDraftId = result.current.focusedThreadId;
      expect(initialDraftId?.startsWith('draft-')).toBe(true);
      expect(result.current.isLoadingInitial).toBe(false);
      expect(result.current.threadsMap[initialDraftId!]?.workspaceId).toBe('ws-kite');
      expect(createdNullThreads).toHaveLength(0);

      // Late resolution of initial saved grid must NOT clobber the ephemeral draft back to t-old
      await act(async () => {
        resolveSavedGrid?.({ grid: { threadIds: ['t-old'], focusedThreadId: 't-old' } });
        await Promise.resolve();
      });

      expect(result.current.focusedThreadId).toBe(initialDraftId);
      expect(result.current.gridThreadIds).toEqual([initialDraftId]);

      // Assigning another workspace via global event updates draft in memory + fires sidebar expansion event without IPC
      await act(async () => {
        window.dispatchEvent(
          new CustomEvent('kite:assign-thread-workspace', {
            detail: { threadId: initialDraftId, workspaceId: 'ws-other' },
          })
        );
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(result.current.threadsMap[initialDraftId!]?.workspaceId).toBe('ws-other');
      });
      expect(assignedEvents).toContainEqual({ threadId: initialDraftId, workspaceId: 'ws-other' });
      expect(createdNullThreads).toHaveLength(0);

      // Sending the first prompt materializes the draft with the assigned workspaceId
      summaryWorkspaceId = 'ws-other';
      await act(async () => {
        await result.current.handleSendPrompt(initialDraftId!, 'Hello persisted world');
      });

      await waitFor(() => {
        expect(result.current.focusedThreadId).toBe('t-new-ws');
        expect(result.current.threadsMap['t-new-ws']?.workspaceId).toBe('ws-other');
      });
      expect(createdNullThreads).toEqual(['ws-other']);
      expect(result.current.threadsMap[initialDraftId!]).toBeUndefined();

      // Regenerated / healed summary titles propagate into threadsMap on kite:threads-changed
      summaryTitle = 'Fix folder association on new threads';
      await act(async () => {
        window.dispatchEvent(new CustomEvent('kite:threads-changed'));
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(result.current.threadsMap['t-new-ws']?.title).toBe(
          'Fix folder association on new threads'
        );
      });

      // Calling handleCreateNewThread(null) stays unassigned despite Code-mode props.workspaceId = 'ws-code'
      let unassignedDraftId: string | undefined;
      await act(async () => {
        unassignedDraftId = await result.current.handleCreateNewThread(null);
      });
      expect(unassignedDraftId?.startsWith('draft-')).toBe(true);
      expect(result.current.threadsMap[unassignedDraftId!]?.workspaceId).toBeNull();
      expect(createdNullThreads).not.toContain('ws-code');
    } finally {
      window.removeEventListener('kite:thread-workspace-assigned', onAssigned);
    }
  });

  it('persists queued messages with attachments across thread switches and automatically dispatches FIFO when a turn settles', async () => {
    const imgAttachment = {
      resourceId: 'att-img-q',
      displayName: 'screenshot.png',
      isDirectory: false,
      byteSize: 4096,
      mimeType: 'image/png',
      path: 'C:/tmp/screenshot.png',
    };
    let serverRunningStatus: 'running' | 'idle' = 'running';
    let serverQueuedRuns: Array<{ id: string; text: string; attachments?: unknown[] }> = [];
    let resolveActiveRunPoll: ((val: unknown) => void) | null = null;
    const startedTurns: Array<{ threadId?: string; prompt?: string; attachments?: unknown[] }> = [];

    const runningThread = {
      id: 't-work',
      title: 'Working Thread',
      provider: 'claude',
      mode: 'acceptEdits',
      status: 'running',
      items: [{ id: 'u1', kind: 'user', text: 'Initial task' }],
      queuedRuns: [],
    };
    const otherThread = {
      id: 't-other',
      title: 'Other Thread',
      provider: 'claude',
      mode: 'acceptEdits',
      status: 'idle',
      items: [{ id: 'u2', kind: 'user', text: 'Other task' }],
      queuedRuns: [],
    };

    localStorage.setItem(CHAT_SUMMARIES_STORAGE_KEY, JSON.stringify([runningThread, otherThread]));
    localStorage.setItem(
      CHAT_GRID_STORAGE_KEY,
      JSON.stringify({ threadIds: ['t-work'], focusedThreadId: 't-work' })
    );
    localStorage.setItem(`${CHAT_THREAD_STORAGE_PREFIX}t-work`, JSON.stringify(runningThread));
    localStorage.setItem(`${CHAT_THREAD_STORAGE_PREFIX}t-other`, JSON.stringify(otherThread));

    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const params = (args ?? {}) as {
        threadId?: string;
        prompt?: string;
        attachments?: unknown[];
        queuedRuns?: Array<{ id: string; text: string; attachments?: unknown[] }>;
      };
      if (cmd === 'list_chat_summaries') {
        return {
          summaries: [
            { ...runningThread, status: serverRunningStatus, queuedRuns: serverQueuedRuns },
            otherThread,
          ],
        };
      }
      if (cmd === 'load_thread_grid') {
        return { grid: { threadIds: ['t-work'], focusedThreadId: 't-work' } };
      }
      if (cmd === 'load_chat_thread') {
        if (params.threadId === 't-other') return otherThread;
        // Simulate stale backend response before update_chat_configuration finishes
        return {
          ...runningThread,
          status: serverRunningStatus,
          queuedRuns: serverQueuedRuns,
        };
      }
      if (cmd === 'update_chat_configuration') {
        if (Array.isArray(params.queuedRuns)) {
          serverQueuedRuns = params.queuedRuns;
        }
        return {
          ...runningThread,
          status: serverRunningStatus,
          queuedRuns: serverQueuedRuns,
        };
      }
      if (cmd === 'start_chat_turn') {
        startedTurns.push({
          threadId: params.threadId,
          prompt: params.prompt,
          attachments: params.attachments,
        });
        serverRunningStatus = 'running';
        return {
          runId: `run-${startedTurns.length}`,
          thread: {
            ...runningThread,
            status: 'running',
            queuedRuns: serverQueuedRuns,
            items: [
              ...runningThread.items,
              { id: `u-next-${startedTurns.length}`, kind: 'user', text: params.prompt ?? '' },
            ],
          },
        };
      }
      if (cmd === 'read_chat_turn_updates') {
        const runId = (args as { runId?: string })?.runId;
        if (runId === 'run-live-1') {
          return new Promise((resolve) => {
            resolveActiveRunPoll = resolve;
          });
        }
        return new Promise(() => {});
      }
      if (cmd === 'list_live_chat_runs') {
        return serverRunningStatus === 'running'
          ? [{ threadId: 't-work', runId: 'run-live-1', nextSequence: 0 }]
          : [];
      }
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      return null;
    });

    const { result } = renderHook(() =>
      useChatSession({
        workspaceId: 'ws-1',
        threadId: 't-work',
        agents: [],
        ownsNewThreadRequests: true,
      })
    );

    await waitFor(() => {
      expect(result.current.focusedThreadId).toBe('t-work');
    });

    // Queue two messages while t-work is running
    act(() => {
      result.current.handleQueuePrompt('t-work', 'Queued step 1 with image', [imgAttachment]);
      result.current.handleQueuePrompt('t-work', 'Queued step 2');
    });

    expect(result.current.threadsMap['t-work']?.queuedRuns).toHaveLength(2);
    expect(result.current.threadsMap['t-work']?.queuedRuns?.[0]?.text).toBe(
      'Queued step 1 with image'
    );
    expect(result.current.threadsMap['t-work']?.queuedRuns?.[0]?.attachments).toEqual([
      imgAttachment,
    ]);

    // Switch to t-other and immediately back to t-work -> queuedRuns must NOT be lost
    await act(async () => {
      await result.current.handleLoadThread('t-other');
    });
    expect(result.current.focusedThreadId).toBe('t-other');

    await act(async () => {
      await result.current.handleLoadThread('t-work');
    });
    expect(result.current.focusedThreadId).toBe('t-work');
    expect(result.current.threadsMap['t-work']?.queuedRuns).toHaveLength(2);
    expect(result.current.threadsMap['t-work']?.queuedRuns?.[0]?.text).toBe(
      'Queued step 1 with image'
    );

    // Simulate active turn completing (running -> idle) -> FIFO auto-dispatches queuedRuns[0]
    serverRunningStatus = 'idle';
    await act(async () => {
      resolveActiveRunPoll?.({
        schemaVersion: 1,
        runId: 'run-live-1',
        nextSequence: 1,
        finished: true,
        resyncRequired: false,
        events: [],
      });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(startedTurns).toHaveLength(1);
    });
    expect(startedTurns[0]).toEqual({
      threadId: 't-work',
      prompt: 'Queued step 1 with image',
      attachments: [imgAttachment],
    });
    expect(result.current.threadsMap['t-work']?.queuedRuns).toHaveLength(1);
    expect(result.current.threadsMap['t-work']?.queuedRuns?.[0]?.text).toBe('Queued step 2');
  });

  it('steers and sends-now queued items cleanly across cancel->send without stale isRunning drop, FIFO steal, or queue resurrection, and preserves live items on config update', async () => {
    const imgAtt = {
      resourceId: 'att-steer-1',
      displayName: 'shot.png',
      isDirectory: false,
      byteSize: 512,
      mimeType: 'image/png',
    };
    const startedPrompts: Array<{ prompt?: string; attachments?: unknown[] }> = [];
    const cancelledThreads: string[] = [];

    const runningThread = {
      id: 't-live',
      title: 'Live Thread',
      provider: 'antigravity',
      mode: 'acceptEdits',
      model: 'gemini-2.5-pro',
      effort: 'medium',
      status: 'running',
      items: [
        { id: 'u1', kind: 'user', text: 'Initial prompt' },
        { id: 'a1', kind: 'assistant', text: 'Streaming response chunk...', streaming: true, status: 'running' },
      ],
      queuedRuns: [
        { id: 'q-1', text: 'Queued first' },
        { id: 'q-2', text: 'Queued second', attachments: [imgAtt] },
      ],
    };

    localStorage.setItem(CHAT_SUMMARIES_STORAGE_KEY, JSON.stringify([runningThread]));
    localStorage.setItem(
      CHAT_GRID_STORAGE_KEY,
      JSON.stringify({ threadIds: ['t-live'], focusedThreadId: 't-live' })
    );
    localStorage.setItem(`${CHAT_THREAD_STORAGE_PREFIX}t-live`, JSON.stringify(runningThread));

    let resolveStartTurn: ((val: unknown) => void) | null = null;
    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const params = (args ?? {}) as Record<string, any>;
      if (cmd === 'list_chat_summaries') return { summaries: [runningThread] };
      if (cmd === 'load_thread_grid') {
        return { grid: { threadIds: ['t-live'], focusedThreadId: 't-live' } };
      }
      if (cmd === 'load_chat_thread') return runningThread;
      if (cmd === 'list_live_chat_runs') {
        return [{ threadId: 't-live', runId: 'run-live', nextSequence: 0 }];
      }
      if (cmd === 'read_chat_turn_updates') {
        return new Promise(() => {});
      }
      if (cmd === 'cancel_chat_turn') {
        cancelledThreads.push(params.threadId);
        return undefined;
      }
      if (cmd === 'update_chat_configuration') {
        if (params.model) {
          // Simulate backend returning stale empty items & idle status while turn is streaming
          return {
            ...runningThread,
            model: params.model,
            effort: params.effort ?? runningThread.effort,
            status: 'idle',
            items: [{ id: 'u1', kind: 'user', text: 'Initial prompt' }],
            queuedRuns: [],
          };
        }
        return {
          ...runningThread,
          queuedRuns: params.queuedRuns ?? [],
        };
      }
      if (cmd === 'start_chat_turn') {
        startedPrompts.push({ prompt: params.prompt, attachments: params.attachments });
        if (startedPrompts.length === 1) {
          // Return stale server snapshot still holding q-2 to verify cleared queue doesn't resurrect
          return {
            schemaVersion: 1,
            runId: 'run-next-1',
            thread: {
              ...runningThread,
              status: 'running',
              queuedRuns: [{ id: 'q-1', text: 'Queued first' }, { id: 'q-2', text: 'Queued second', attachments: [imgAtt] }],
            },
          };
        }
        return new Promise((resolve) => {
          resolveStartTurn = resolve;
        });
      }
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      return null;
    });

    const { result } = renderHook(() =>
      useChatSession({
        workspaceId: 'ws-1',
        threadId: 't-live',
        agents: [],
        ownsNewThreadRequests: true,
      })
    );

    await waitFor(() => {
      expect(result.current.focusedThreadId).toBe('t-live');
    });

    // 1. Update config while running: must update model WITHOUT clobbering live streamed items, status, or queuedRuns
    await act(async () => {
      await result.current.handleUpdateConfig('t-live', { model: 'gemini-2.5-flash' });
    });
    expect(result.current.threadsMap['t-live']?.model).toBe('gemini-2.5-flash');
    expect(result.current.threadsMap['t-live']?.status).toBe('running');
    expect(result.current.threadsMap['t-live']?.items).toHaveLength(2);
    expect(result.current.threadsMap['t-live']?.items[1]?.text).toBe('Streaming response chunk...');
    expect(result.current.threadsMap['t-live']?.queuedRuns).toHaveLength(2);

    // 2. Send now on q-2 while q-1 is still queued -> cancels active turn and starts q-2 (NOT q-1!)
    await act(async () => {
      await result.current.handleSendNowQueuedRun('t-live', 'q-2');
    });
    expect(cancelledThreads).toEqual(['t-live']);
    expect(startedPrompts).toEqual([{ prompt: 'Queued second', attachments: [imgAtt] }]);
    expect(result.current.threadsMap['t-live']?.queuedRuns?.map((r) => r.id)).toEqual(['q-1']);

    // 3. Remove q-1 so queue is [], then Steer -> cancels active turn, starts steer prompt, does NOT resurrect q-1 or q-2
    act(() => {
      result.current.handleUpdateQueuedRuns('t-live', []);
    });
    expect(result.current.threadsMap['t-live']?.queuedRuns).toEqual([]);

    await act(async () => {
      const steerPromise = result.current.handleSteerPrompt('t-live', 'Steer immediately', [imgAtt]);
      await Promise.resolve();
      await Promise.resolve();
      resolveStartTurn?.({
        schemaVersion: 1,
        runId: 'run-steer-2',
        thread: {
          ...runningThread,
          status: 'running',
          queuedRuns: [{ id: 'q-1', text: 'Queued first' }],
        },
      });
      await steerPromise;
    });

    expect(startedPrompts).toHaveLength(2);
    expect(startedPrompts[1]).toEqual({ prompt: 'Steer immediately', attachments: [imgAtt] });
    expect(result.current.threadsMap['t-live']?.queuedRuns).toEqual([]);
  });

  it('ignores stale out-of-order handleUpdateConfig responses and preserves draft/queue if cancel fails during steer or sendNow', async () => {
    const imgAtt = {
      resourceId: 'att-res-fail',
      displayName: 'shot.png',
      isDirectory: false,
      byteSize: 512,
      mimeType: 'image/png',
    };
    const runningThread = {
      id: 't-race',
      title: 'Race Thread',
      provider: 'antigravity',
      mode: 'acceptEdits',
      model: 'initial-model',
      status: 'running',
      items: [],
      queuedRuns: [{ id: 'q-stay', text: 'Stay in queue', attachments: [imgAtt] }],
      createdAtUnixMs: 1,
      updatedAtUnixMs: 1,
    };

    localStorage.setItem(CHAT_SUMMARIES_STORAGE_KEY, JSON.stringify([runningThread]));
    localStorage.setItem(
      CHAT_GRID_STORAGE_KEY,
      JSON.stringify({ threadIds: ['t-race'], focusedThreadId: 't-race' })
    );
    localStorage.setItem(`${CHAT_THREAD_STORAGE_PREFIX}t-race`, JSON.stringify(runningThread));

    let resolveFirstConfig: ((v: unknown) => void) | null = null;
    vi.mocked(invokeCommand).mockImplementation(async (cmd, rawArgs) => {
      const params = (rawArgs ?? {}) as { model?: string; queuedRuns?: unknown[] };
      if (cmd === 'list_chat_summaries') return { summaries: [runningThread] };
      if (cmd === 'load_thread_grid') return { grid: { threadIds: ['t-race'], focusedThreadId: 't-race' } };
      if (cmd === 'load_chat_thread') return runningThread;
      if (cmd === 'list_live_chat_runs') return [];
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      if (cmd === 'cancel_chat_turn') throw new Error('cancel timeout');
      if (cmd === 'update_chat_configuration') {
        if (params.model === 'stale-first-model') {
          return new Promise((resolve) => {
            resolveFirstConfig = resolve;
          });
        }
        return { ...runningThread, model: params.model ?? 'second-newer-model', queuedRuns: params.queuedRuns ?? runningThread.queuedRuns };
      }
      return null;
    });

    const { result } = renderHook(() =>
      useChatSession({
        workspaceId: 'ws-1',
        threadId: 't-race',
        agents: [],
        ownsNewThreadRequests: true,
      })
    );

    await waitFor(() => {
      expect(result.current.focusedThreadId).toBe('t-race');
      expect(invokeCommand).toHaveBeenCalledWith('load_chat_thread', expect.anything());
      expect(invokeCommand).toHaveBeenCalledWith('list_live_chat_runs');
    });
    await act(async () => {});

    // Overlapping config updates: second completes first, slower first resolves later and must NOT clobber second
    await act(async () => {
      const p1 = result.current.handleUpdateConfig('t-race', { model: 'stale-first-model' });
      const p2 = result.current.handleUpdateConfig('t-race', { model: 'second-newer-model' });
      await p2;
      resolveFirstConfig?.({ ...runningThread, model: 'stale-first-model' });
      await p1;
    });
    expect(result.current.threadsMap['t-race']?.model).toBe('second-newer-model');

    // Failed cancel during handleSendNowQueuedRun restores queued item
    await act(async () => {
      await result.current.handleSendNowQueuedRun('t-race', 'q-stay');
    });
    expect(result.current.threadsMap['t-race']?.queuedRuns?.map((q) => q.id)).toEqual(['q-stay']);

    // Failed cancel during handleSteerPrompt preserves prompt & attachments
    act(() => {
      result.current.setPromptMap((prev) => ({ ...prev, 't-race': 'Do not drop me' }));
      result.current.writeAttachments('t-race', [imgAtt]);
    });
    await act(async () => {
      await result.current.handleSteerPrompt('t-race', 'Do not drop me', [imgAtt]);
    });
    expect(result.current.promptMap['t-race']).toBe('Do not drop me');
    expect(result.current.attachmentsMap['t-race']).toEqual([imgAtt]);
  });

  it('inherits agent defaultMode, defaultPlan, defaultModel, effort and preserves workspaceId when creating an agent thread (S1, S4)', async () => {
    let capturedCreateAgentChatReq: any = null;
    vi.mocked(invokeCommand).mockImplementation(async (cmd: string, args?: any) => {
      if (cmd === 'list_chat_summaries') return [];
      if (cmd === 'list_active_chat_runs') return [];
      if (cmd === 'create_agent_chat') {
        capturedCreateAgentChatReq = args;
        return {
          id: 't-agent-new',
          profileId: 'agent-launch-1',
          provider: args?.provider || 'antigravity',
          mode: args?.mode || 'acceptEdits',
          plan: Boolean(args?.plan),
          model: args?.model || null,
          effort: args?.effort || null,
          workspaceId: args?.workspaceId || null,
          items: [],
          status: 'idle',
        };
      }
      if (cmd === 'start_agent_chat_turn') {
        return {
          schemaVersion: 1,
          runId: 'run-agent-launch',
          thread: {
            id: 't-agent-new',
            profileId: 'agent-launch-1',
            provider: args?.provider || 'antigravity',
            mode: args?.mode || 'fullAccess',
            plan: true,
            model: 'gemini-2.5-pro',
            effort: 'high',
            workspaceId: 'ws-agent-repo',
            items: [{ id: 'u1', kind: 'user', text: args?.prompt }],
            status: 'idle',
          },
        };
      }
      return null;
    });

    const agent: AgentProfile = {
      id: 'agent-launch-1',
      name: 'Launch Specialist',
      engine: 'antigravity',
      purpose: 'Specialist tasks',
      avatar: null,
      createdAtUnixMs: 1,
      pinned: false,
      order: 0,
      defaultMode: 'fullAccess',
      defaultPlan: true,
      defaultModel: 'gemini-2.5-pro',
      defaultEffort: 'high',
    };

    const { result } = renderHook(() =>
      useChatSession({
        agentId: 'agent-launch-1',
        agentEngine: 'antigravity',
        agents: [agent],
        workspaceId: 'ws-agent-repo',
        ownsNewThreadRequests: true,
      })
    );

    // Initial draftConfig inherits agent defaults
    expect(result.current.draftConfig.mode).toBe('fullAccess');
    expect(result.current.draftConfig.plan).toBe(true);
    expect(result.current.draftConfig.model).toBe('gemini-2.5-pro');
    expect(result.current.draftConfig.effort).toBe('high');

    // Create new thread stays ephemeral in memory until the first message is sent
    let draftId: string | undefined;
    await act(async () => {
      draftId = await result.current.handleCreateNewThread();
    });
    expect(draftId?.startsWith('draft-')).toBe(true);
    expect(capturedCreateAgentChatReq).toBeNull();
    expect(result.current.threadsMap[draftId!]).toMatchObject({
      mode: 'fullAccess',
      plan: true,
      model: 'gemini-2.5-pro',
      effort: 'high',
      workspaceId: 'ws-agent-repo',
    });

    // Sending on the ephemeral draft materializes create_agent_chat with all inherited defaults
    await act(async () => {
      await result.current.handleSendPrompt(draftId!, 'Run specialist check');
    });

    expect(capturedCreateAgentChatReq).toMatchObject({
      agentId: 'agent-launch-1',
      mode: 'fullAccess',
      plan: true,
      model: 'gemini-2.5-pro',
      effort: 'high',
      workspaceId: 'ws-agent-repo',
    });

    // Starting a thread directly from draft home also preserves workspaceId
    capturedCreateAgentChatReq = null;
    await act(async () => {
      await result.current.handleStartThreadFromHome('Inspect workspace files');
    });

    expect(capturedCreateAgentChatReq).toMatchObject({
      agentId: 'agent-launch-1',
      mode: 'fullAccess',
      plan: true,
      model: 'gemini-2.5-pro',
      effort: 'high',
      workspaceId: 'ws-agent-repo',
    });
  });

  it('passes preserveChildren: true on Send now and Steer while keeping explicit Stop cascading without preserveChildren (S2, S9)', async () => {
    const runningThread = {
      id: 't-sub-live',
      title: 'Subagent Parent',
      provider: 'antigravity',
      mode: 'fullAccess',
      status: 'running',
      items: [{ id: 'u1', kind: 'user', text: 'Run subagent' }],
      queuedRuns: [{ id: 'q-now', text: 'Consider one more detail' }],
      subagentRuns: [
        {
          subagentId: 'sub-live-1',
          parentThreadId: 't-sub-live',
          parentToolCallId: 'tool-sub-1',
          role: 'Explorer',
          status: 'running',
          childThreadId: 'child-live-1',
          stepCount: 1,
          items: [],
          startedAtUnixMs: 1,
          updatedAtUnixMs: 2,
        },
      ],
      createdAtUnixMs: 1,
      updatedAtUnixMs: 2,
    };

    localStorage.setItem(CHAT_SUMMARIES_STORAGE_KEY, JSON.stringify([runningThread]));
    localStorage.setItem(
      CHAT_GRID_STORAGE_KEY,
      JSON.stringify({ threadIds: ['t-sub-live'], focusedThreadId: 't-sub-live' })
    );
    localStorage.setItem(`${CHAT_THREAD_STORAGE_PREFIX}t-sub-live`, JSON.stringify(runningThread));

    const cancelPayloads: Array<Record<string, unknown>> = [];
    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const params = (args ?? {}) as Record<string, unknown>;
      if (cmd === 'list_chat_summaries') return { summaries: [runningThread] };
      if (cmd === 'load_thread_grid') {
        return { grid: { threadIds: ['t-sub-live'], focusedThreadId: 't-sub-live' } };
      }
      if (cmd === 'load_chat_thread') return runningThread;
      if (cmd === 'list_live_chat_runs') {
        return [{ threadId: 't-sub-live', runId: 'run-sub-live', nextSequence: 0 }];
      }
      if (cmd === 'read_chat_turn_updates') return new Promise(() => {});
      if (cmd === 'cancel_chat_turn') {
        cancelPayloads.push(params);
        return undefined;
      }
      if (cmd === 'update_chat_configuration') {
        return { ...runningThread, queuedRuns: params.queuedRuns ?? [] };
      }
      if (cmd === 'start_chat_turn') {
        return {
          schemaVersion: 1,
          runId: `run-next-${cancelPayloads.length}`,
          thread: { ...runningThread, status: 'running', queuedRuns: [] },
        };
      }
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      return null;
    });

    const { result } = renderHook(() =>
      useChatSession({
        workspaceId: 'ws-1',
        threadId: 't-sub-live',
        agents: [],
        ownsNewThreadRequests: true,
      })
    );

    await waitFor(() => {
      expect(result.current.focusedThreadId).toBe('t-sub-live');
    });

    // 1. Send now must preserve running child subagents
    await act(async () => {
      await result.current.handleSendNowQueuedRun('t-sub-live', 'q-now');
    });
    expect(cancelPayloads[0]).toEqual({ threadId: 't-sub-live', preserveChildren: true });

    // 2. Steer must also preserve running child subagents
    await act(async () => {
      await result.current.handleSteerPrompt('t-sub-live', 'Also check edge cases');
    });
    expect(cancelPayloads[1]).toEqual({ threadId: 't-sub-live', preserveChildren: true });

    // 3. Explicit Stop (handleCancelTurn without options) must NOT set preserveChildren
    await act(async () => {
      await result.current.handleCancelTurn('t-sub-live');
    });
    expect(cancelPayloads[2]).toEqual({ threadId: 't-sub-live' });
  });

  it('sanitizes knownThreadsList to summaries without items or subagentRuns items across create, home, pin, rename, and config updates', async () => {
    let createdCount = 0;
    const backendThreads = new Map<string, any>();
    const makeFullThread = (id: string, title: string) => ({
      id,
      title,
      provider: 'claude',
      mode: 'acceptEdits',
      status: 'idle',
      pinned: false,
      items: [{ id: `item-${id}`, kind: 'user', text: 'LEAKED_FULL_ITEM' }],
      subagentRuns: [
        {
          subagentId: `sub-${id}`,
          parentThreadId: id,
          parentToolCallId: `call-${id}`,
          role: 'Explorer',
          status: 'completed',
          stepCount: 1,
          startedAtUnixMs: 1,
          updatedAtUnixMs: 2,
          items: [{ id: `sub-item-${id}`, kind: 'assistant', text: 'LEAKED_SUBAGENT_ITEM' }],
        },
      ],
    });

    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const params = (args ?? {}) as Record<string, any>;
      if (cmd === 'list_chat_summaries') {
        return { summaries: Array.from(backendThreads.values()) };
      }
      if (cmd === 'load_thread_grid') return { grid: null };
      if (cmd === 'list_live_chat_runs') return [];
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      if (cmd === 'create_general_chat') {
        createdCount += 1;
        const created = makeFullThread(`t-sum-${createdCount}`, `Created ${createdCount}`);
        backendThreads.set(created.id, created);
        return created;
      }
      if (cmd === 'start_chat_turn') {
        const next = makeFullThread(params.threadId, 'Started From Home');
        backendThreads.set(next.id, next);
        return {
          schemaVersion: 1,
          runId: `run-${params.threadId}`,
          thread: next,
        };
      }
      if (cmd === 'read_chat_turn_updates') {
        return {
          schemaVersion: 1,
          runId: params.runId,
          nextSequence: 1,
          finished: true,
          resyncRequired: false,
          events: [],
        };
      }
      if (cmd === 'load_chat_thread') {
        return backendThreads.get(params.threadId) ?? makeFullThread(params.threadId, 'Loaded Thread');
      }
      if (cmd === 'set_chat_thread_pinned') {
        const next = { ...makeFullThread(params.threadId, 'Pinned Thread'), pinned: params.pinned };
        backendThreads.set(next.id, next);
        return next;
      }
      if (cmd === 'rename_chat_thread') {
        const next = makeFullThread(params.threadId, params.title);
        backendThreads.set(next.id, next);
        return next;
      }
      if (cmd === 'update_chat_configuration') {
        const next = {
          ...makeFullThread(params.threadId, 'Configured Thread'),
          model: params.model ?? null,
        };
        backendThreads.set(next.id, next);
        return next;
      }
      return null;
    });

    const { result } = renderHook(() =>
      useChatSession({
        workspaceId: 'ws-1',
        threadId: null,
        agents: [],
        ownsNewThreadRequests: true,
      })
    );

    await waitFor(() => {
      expect(result.current.isLoadingInitial).toBe(false);
    });

    const assertKnownSummariesClean = () => {
      expect(result.current.knownThreadsList.length).toBeGreaterThan(0);
      for (const entry of result.current.knownThreadsList) {
        expect(entry.items).toBeUndefined();
        for (const run of entry.subagentRuns ?? []) {
          expect(run.items).toEqual([]);
        }
      }
    };

    // 1. handleStartThreadFromHome
    await act(async () => {
      await result.current.handleStartThreadFromHome('Start from home');
      await new Promise((r) => setTimeout(r, 50));
    });
    assertKnownSummariesClean();

    // 2. handleCreateNewThread
    await act(async () => {
      await result.current.handleCreateNewThread('ws-1');
    });
    assertKnownSummariesClean();

    // 3. handlePinThread
    await act(async () => {
      await result.current.handlePinThread('t-sum-2', { stopPropagation: () => {} } as unknown as React.MouseEvent);
    });
    assertKnownSummariesClean();

    // 3b. handlePinThread works on summary-only knownThreadsList entries (not hydrated in threadsMap)
    await act(async () => {
      result.current.setKnownThreadsList((prev) => [
        ...prev,
        {
          id: 't-summary-only',
          title: 'Summary Only Thread',
          provider: 'claude',
          mode: 'acceptEdits',
          plan: false,
          model: null,
          usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
          status: 'idle',
          pinned: false,
          schemaVersion: 1,
          revision: 'rev-sum-only',
          profileId: null,
          workspaceId: null,
          createdAtUnixMs: 1,
          updatedAtUnixMs: 2,
          items: undefined as unknown as ExtendedChatThread['items'],
          providerOptions: [],
          subagentRuns: [],
          availableCommands: [],
          plans: [],
        },
      ]);
    });
    expect(result.current.threadsMap['t-summary-only']).toBeUndefined();
    await act(async () => {
      await result.current.handlePinThread('t-summary-only', true);
    });
    expect(result.current.knownThreadsList.find((t) => t.id === 't-summary-only')?.pinned).toBe(true);
    expect(result.current.threadsMap['t-summary-only']).toBeUndefined();
    assertKnownSummariesClean();

    // 4. handleRenameThread
    await act(async () => {
      await result.current.handleRenameThread('t-sum-2', 'Renamed Clean');
    });
    assertKnownSummariesClean();

    // 5. handleUpdateConfig
    await act(async () => {
      await result.current.handleUpdateConfig('t-sum-2', { model: 'claude-sonnet-4' });
    });
    assertKnownSummariesClean();

    await waitFor(() => {
      const persisted = localStorage.getItem(CHAT_SUMMARIES_STORAGE_KEY) || '';
      expect(persisted).toContain('t-sum-2');
      expect(persisted).not.toContain('LEAKED_FULL_ITEM');
      expect(persisted).not.toContain('LEAKED_SUBAGENT_ITEM');
    });
  });

  it('enforces pruneThreadsMapLru across handleCreateNewThread, handleStartThreadFromHome, handleSendPrompt, and agent initChatView transitions', async () => {
    let seq = 0;
    const makeIdleThread = (id: string, profileId: string | null = null) => ({
      id,
      title: `Thread ${id}`,
      provider: 'claude',
      mode: 'acceptEdits',
      profileId,
      status: 'idle',
      items: [{ id: `u-${id}`, kind: 'user', text: 'non-empty' }],
    });

    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const params = (args ?? {}) as Record<string, any>;
      if (cmd === 'list_chat_summaries' || cmd === 'list_agent_chat_summaries') {
        return {
          summaries: params.agentId
            ? [makeIdleThread(`agent-init-${params.agentId}`, params.agentId)]
            : [],
        };
      }
      if (cmd === 'load_thread_grid') return { grid: null };
      if (cmd === 'list_live_chat_runs') return [];
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      if (cmd === 'create_general_chat' || cmd === 'create_agent_chat') {
        seq += 1;
        return makeIdleThread(`t-lru-gen-${seq}`, params.agentId ?? null);
      }
      if (cmd === 'load_agent_chat_thread') {
        return makeIdleThread(params.threadId, params.agentId);
      }
      if (cmd === 'start_chat_turn' || cmd === 'start_agent_chat_turn') {
        return {
          schemaVersion: 1,
          runId: `run-${params.threadId}`,
          thread: makeIdleThread(params.threadId, params.agentId ?? null),
        };
      }
      if (cmd === 'read_chat_turn_updates') {
        return {
          schemaVersion: 1,
          runId: params.runId,
          nextSequence: 1,
          finished: true,
          resyncRequired: false,
          events: [],
        };
      }
      return null;
    });

    const { result, rerender } = renderHook(
      ({ agentId }: { agentId?: string | null }) =>
        useChatSession({
          workspaceId: 'ws-1',
          agentId: agentId ?? null,
          threadId: null,
          agents: [],
          ownsNewThreadRequests: true,
        }),
      { initialProps: { agentId: null as string | null } }
    );

    await waitFor(() => {
      expect(result.current.isLoadingInitial).toBe(false);
    });

    // Create more than MAX_CACHED_THREADS_IN_MEMORY threads via create + home + send
    for (let i = 0; i < MAX_CACHED_THREADS_IN_MEMORY + 2; i += 1) {
      await act(async () => {
        if (i % 2 === 0) {
          await result.current.handleCreateNewThread('ws-1');
        } else {
          await result.current.handleStartThreadFromHome(`Prompt ${i}`);
          await new Promise((r) => setTimeout(r, 45));
        }
      });
    }
    expect(Object.keys(result.current.threadsMap).length).toBeLessThanOrEqual(
      MAX_CACHED_THREADS_IN_MEMORY
    );

    // handleSendPrompt with an overrideThread that was not yet in threadsMap still respects LRU cap
    const extraThread = makeIdleThread('t-send-overflow');
    await act(async () => {
      await result.current.handleSendPrompt('t-send-overflow', 'Overflow prompt', extraThread as any);
    });
    expect(result.current.threadsMap['t-send-overflow']).toBeDefined();
    expect(Object.keys(result.current.threadsMap).length).toBeLessThanOrEqual(
      MAX_CACHED_THREADS_IN_MEMORY
    );

    // Switching agents triggers agentChanged + initChatView and keeps threadsMap capped
    rerender({ agentId: 'agent-switch-a' });
    await waitFor(() => {
      expect(result.current.threadsMap['agent-init-agent-switch-a']).toBeDefined();
    });
    expect(Object.keys(result.current.threadsMap).length).toBeLessThanOrEqual(
      MAX_CACHED_THREADS_IN_MEMORY
    );
  });

  it('clears effort when switching to a non-effort model and clamps effort when switching to a narrower-tier model', async () => {
    const updateCalls: Array<Record<string, any>> = [];
    const initialThread = {
      id: 't-effort-reconcile',
      title: 'Effort Switch',
      provider: 'antigravity',
      mode: 'fullAccess',
      model: 'gemini-4-neon',
      effort: 'xhigh',
      status: 'idle',
      items: [],
    };
    const agyModels = [
      {
        id: 'gemini-4-neon',
        name: 'Gemini 4 Neon',
        supportsEffort: true,
        effortLevels: ['low', 'medium', 'high', 'xhigh'],
        defaultEffort: 'medium',
      },
      {
        id: 'gemini-4-argon',
        name: 'Gemini 4 Argon',
        supportsEffort: true,
        effortLevels: ['low', 'medium', 'high'],
        defaultEffort: 'medium',
      },
      {
        id: 'gemini-pro-orchestrator-neon',
        name: 'Orchestrator (Neon)',
        supportsEffort: false,
      },
    ];

    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const params = (args ?? {}) as Record<string, any>;
      if (cmd === 'list_chat_summaries') return { summaries: [initialThread] };
      if (cmd === 'load_thread_grid') {
        return { grid: { threadIds: [initialThread.id], focusedThreadId: initialThread.id } };
      }
      if (cmd === 'load_chat_thread') return initialThread;
      if (cmd === 'list_live_chat_runs') return [];
      if (cmd === 'list_chat_provider_models') {
        return { provider: 'antigravity', catalogState: 'ready', models: agyModels };
      }
      if (cmd === 'update_chat_configuration') {
        updateCalls.push(params);
        return {
          ...initialThread,
          model: params.model,
          effort: params.effort ?? null,
          providerOptions: params.providerOptions ?? [],
        };
      }
      return null;
    });

    const { result } = renderHook(() =>
      useChatSession({
        workspaceId: 'ws-1',
        agentId: null,
        threadId: initialThread.id,
        agents: [],
      })
    );

    await waitFor(() => {
      expect(result.current.threadsMap[initialThread.id]?.model).toBe('gemini-4-neon');
      expect(result.current.dynamicModelsMap.antigravity?.length).toBe(3);
    });

    // Switch to gemini-pro-orchestrator-neon (supportsEffort: false) -> effort must become null!
    await act(async () => {
      await result.current.handleUpdateConfig(initialThread.id, {
        model: 'gemini-pro-orchestrator-neon',
      });
    });

    expect(updateCalls[0]?.model).toBe('gemini-pro-orchestrator-neon');
    expect(updateCalls[0]?.effort).toBeNull();
    expect(result.current.threadsMap[initialThread.id]?.effort).toBeNull();

    // Switch back to gemini-4-neon with xhigh, then switch to gemini-4-argon (low|medium|high) -> clamps to high!
    await act(async () => {
      await result.current.handleUpdateConfig(initialThread.id, {
        model: 'gemini-4-neon',
        effort: 'xhigh',
      });
    });
    await act(async () => {
      await result.current.handleUpdateConfig(initialThread.id, {
        model: 'gemini-4-argon',
      });
    });

    const argonCall = updateCalls[updateCalls.length - 1];
    expect(argonCall?.model).toBe('gemini-4-argon');
    expect(argonCall?.effort).toBe('high');
    expect(result.current.threadsMap[initialThread.id]?.effort).toBe('high');
  });

  it('preserves backend-reconciled null effort when frontend model catalog is cold', async () => {
    const initialThread = {
      id: 't-cold-catalog-effort',
      title: 'Cold Catalog Effort',
      provider: 'antigravity',
      mode: 'fullAccess',
      model: 'gemini-4-neon',
      effort: 'high',
      status: 'idle',
      items: [],
    };

    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const params = (args ?? {}) as Record<string, any>;
      if (cmd === 'list_chat_summaries') return { summaries: [initialThread] };
      if (cmd === 'load_thread_grid') {
        return { grid: { threadIds: [initialThread.id], focusedThreadId: initialThread.id } };
      }
      if (cmd === 'load_chat_thread') return initialThread;
      if (cmd === 'list_live_chat_runs') return [];
      if (cmd === 'list_chat_provider_models') {
        // Cold / empty catalog on the frontend
        return { provider: 'antigravity', catalogState: 'ready', models: [] };
      }
      if (cmd === 'update_chat_configuration') {
        // Backend reconciles gemini-pro-orchestrator-neon to effort: null
        return {
          ...initialThread,
          model: params.model,
          effort: params.model === 'gemini-pro-orchestrator-neon' ? null : (params.effort ?? null),
          providerOptions: [],
        };
      }
      return null;
    });

    const { result } = renderHook(() =>
      useChatSession({
        workspaceId: 'ws-1',
        agentId: null,
        threadId: initialThread.id,
        agents: [],
      })
    );

    await waitFor(() => {
      expect(result.current.threadsMap[initialThread.id]?.model).toBe('gemini-4-neon');
    });

    await act(async () => {
      await result.current.handleUpdateConfig(initialThread.id, {
        model: 'gemini-pro-orchestrator-neon',
      });
    });

    expect(result.current.threadsMap[initialThread.id]?.model).toBe('gemini-pro-orchestrator-neon');
    expect(result.current.threadsMap[initialThread.id]?.effort).toBeNull();
  });

  it('captures orchestratorConfig from Antigravity catalog, merges role updates, and passes orchestrator on send', async () => {
    const initialThread = {
      id: 't-orch-roles',
      title: 'Orch Roles',
      provider: 'antigravity',
      mode: 'fullAccess',
      model: 'gemini-pro-orchestrator-neon',
      effort: null,
      orchestrator: null,
      status: 'idle',
      items: [],
    };
    const updateCalls: Array<Record<string, any>> = [];
    const sendCalls: Array<Record<string, any>> = [];
    const orchConfig = {
      planners: [
        { id: 'gemini-4-neon', name: 'Gemini 4 Neon', supportsEffort: true, effortLevels: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium' },
        { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', supportsEffort: true, effortLevels: ['low', 'medium', 'high'], defaultEffort: 'medium' },
      ],
      executors: [
        { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', supportsEffort: true, effortLevels: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium' },
        { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', supportsEffort: true, effortLevels: ['low', 'medium', 'high'], defaultEffort: 'medium' },
      ],
      current: {
        planner: { modelId: 'gemini-4-neon', effort: 'xhigh' },
        executor: { modelId: 'gemini-4-hydrogen', effort: 'xhigh' },
      },
      defaults: {
        planner: { modelId: 'gemini-4-neon', effort: 'xhigh' },
        executor: { modelId: 'gemini-4-hydrogen', effort: 'xhigh' },
      },
    };

    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const params = (args ?? {}) as Record<string, any>;
      if (cmd === 'list_chat_summaries') return { summaries: [initialThread] };
      if (cmd === 'load_thread_grid') {
        return { grid: { threadIds: [initialThread.id], focusedThreadId: initialThread.id } };
      }
      if (cmd === 'load_chat_thread') return initialThread;
      if (cmd === 'list_live_chat_runs') return [];
      if (cmd === 'list_chat_provider_models') {
        if (params.provider === 'antigravity') {
          return {
            provider: 'antigravity',
            catalogState: 'ready',
            models: [{ id: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)', supportsEffort: false }],
            orchestratorConfig: orchConfig,
          };
        }
        return { provider: params.provider, catalogState: 'ready', models: [] };
      }
      if (cmd === 'update_chat_configuration') {
        updateCalls.push(params);
        return {
          ...initialThread,
          model: params.model,
          effort: null,
          orchestrator: params.orchestrator ?? null,
        };
      }
      if (cmd === 'start_chat_turn') {
        sendCalls.push(params);
        return {
          schemaVersion: 1,
          runId: 'run-orch-1',
          thread: {
            ...initialThread,
            orchestrator: params.orchestrator ?? null,
            status: 'idle',
          },
        };
      }
      return null;
    });

    const { result } = renderHook(() =>
      useChatSession({
        workspaceId: 'ws-1',
        agentId: null,
        threadId: initialThread.id,
        agents: [],
      })
    );

    await waitFor(() => {
      expect(result.current.orchestratorConfig?.current?.planner?.modelId).toBe('gemini-4-neon');
    });

    await act(async () => {
      await result.current.handleUpdateConfig(initialThread.id, {
        orchestrator: { planner: { modelId: 'claude-opus-5-5', effort: 'high' } },
      });
    });

    await act(async () => {
      await result.current.handleUpdateConfig(initialThread.id, {
        orchestrator: { executor: { modelId: 'claude-sonnet-5-5', effort: 'medium' } },
      });
    });

    const latestUpdate = updateCalls[updateCalls.length - 1];
    expect(latestUpdate?.orchestrator).toEqual({
      planner: { modelId: 'claude-opus-5-5', effort: 'high' },
      executor: { modelId: 'claude-sonnet-5-5', effort: 'medium' },
    });
    expect(latestUpdate?.effort).toBeNull();

    await act(async () => {
      await result.current.handleSendPrompt(initialThread.id, 'Plan and execute this change');
    });

    expect(sendCalls[0]?.orchestrator).toEqual({
      planner: { modelId: 'claude-opus-5-5', effort: 'high' },
      executor: { modelId: 'claude-sonnet-5-5', effort: 'medium' },
    });
  });
});

describe('areSubagentRunsEquivalent', () => {
  const baseRun = {
    subagentId: 'sub-1',
    parentThreadId: 'thread-1',
    parentToolCallId: 'call-1',
    childThreadId: 'child-1',
    role: 'Explorer',
    status: 'running',
    stepCount: 4,
    latestActivity: 'Reading file',
    startedAtUnixMs: 1,
    updatedAtUnixMs: 10,
    items: [] as never[],
  };

  it('treats empty and missing run lists as equivalent', () => {
    expect(areSubagentRunsEquivalent(undefined, [])).toBe(true);
    expect(areSubagentRunsEquivalent(null, undefined)).toBe(true);
  });

  it('ignores step transcripts because IPC snapshots omit them', () => {
    const local = [{ ...baseRun, items: [{ id: 'a' }, { id: 'b' }] as never[] }];
    expect(areSubagentRunsEquivalent(local, [{ ...baseRun }])).toBe(true);
  });

  it('detects lifecycle and progress changes', () => {
    const current = [{ ...baseRun }];
    expect(areSubagentRunsEquivalent(current, [{ ...baseRun, status: 'completed' }])).toBe(false);
    expect(areSubagentRunsEquivalent(current, [{ ...baseRun, stepCount: 5 }])).toBe(false);
    expect(areSubagentRunsEquivalent(current, [{ ...baseRun, updatedAtUnixMs: 11 }])).toBe(false);
    expect(areSubagentRunsEquivalent(current, [{ ...baseRun, latestActivity: 'Done' }])).toBe(false);
    expect(areSubagentRunsEquivalent(current, [{ ...baseRun, subagentId: 'sub-2' }])).toBe(false);
    expect(areSubagentRunsEquivalent(current, [])).toBe(false);
  });
});

describe('useChatSession split view', () => {
  beforeEach(() => {
    localStorage.clear();
    clearThreadPrefetchCache();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('hydrates legacy v1 multi-thread grid into a vertical splitTree and preserves sibling panes when switching threads', async () => {
    const t1 = {
      id: 't-1',
      title: 'Thread One',
      provider: 'claude',
      status: 'idle',
      items: [{ id: 'm1', kind: 'user', text: 'first' }],
    };
    const t2 = {
      id: 't-2',
      title: 'Thread Two',
      provider: 'claude',
      status: 'idle',
      items: [{ id: 'm2', kind: 'user', text: 'second' }],
    };
    const t3 = {
      id: 't-3',
      title: 'Thread Three',
      provider: 'claude',
      status: 'idle',
      items: [{ id: 'm3', kind: 'user', text: 'third' }],
    };

    const savedGrids: Array<Record<string, unknown>> = [];
    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      if (cmd === 'list_chat_summaries') return { summaries: [t1, t2, t3] };
      if (cmd === 'load_thread_grid') {
        return { grid: { threadIds: ['t-1', 't-2'], focusedThreadId: 't-1' } };
      }
      if (cmd === 'save_thread_grid') {
        savedGrids.push((args as { grid?: Record<string, unknown> })?.grid ?? {});
        return null;
      }
      if (cmd === 'load_chat_thread') {
        const tid = (args as { threadId?: string })?.threadId;
        if (tid === 't-1') return t1;
        if (tid === 't-2') return t2;
        if (tid === 't-3') return t3;
      }
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      return null;
    });

    const { result, rerender } = renderHook(
      ({ threadId }: { threadId: string | null }) =>
        useChatSession({
          workspaceId: 'ws-1',
          threadId,
          agents: [],
          ownsNewThreadRequests: true,
        }),
      { initialProps: { threadId: 't-1' as string | null } }
    );

    await waitFor(() => {
      expect(result.current.gridThreadIds).toEqual(['t-1', 't-2']);
      expect(result.current.splitTree?.type).toBe('split');
    });

    // Clicking t-3 in sidebar replaces ONLY the focused leaf (t-1), keeping t-2 intact.
    rerender({ threadId: 't-3' });

    await waitFor(() => {
      expect(result.current.gridThreadIds).toEqual(['t-3', 't-2']);
      expect(result.current.focusedThreadId).toBe('t-3');
    });

    // Clicking t-2 (already open in the right pane) focuses it without duplicating.
    rerender({ threadId: 't-2' });

    await waitFor(() => {
      expect(result.current.gridThreadIds).toEqual(['t-3', 't-2']);
      expect(result.current.focusedThreadId).toBe('t-2');
    });

    await waitFor(() => {
      const lastSaved = savedGrids[savedGrids.length - 1];
      expect(lastSaved?.schemaVersion).toBe(2);
      expect(lastSaved?.threadIds).toEqual(['t-3', 't-2']);
      expect(lastSaved?.root).toBeTruthy();
    });
  });

  it('opens a second thread in split, loads its messages, and removes only the closed pane', async () => {
    const t1 = {
      id: 't-1',
      title: 'Thread One',
      provider: 'claude',
      status: 'idle',
      items: [{ id: 'm1', kind: 'user', text: 'alpha' }],
    };
    const t2 = {
      id: 't-2',
      title: 'Thread Two',
      provider: 'claude',
      status: 'idle',
      items: [{ id: 'm2', kind: 'user', text: 'beta' }],
    };

    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      if (cmd === 'list_chat_summaries') return { summaries: [t1, t2] };
      if (cmd === 'load_thread_grid') {
        return { grid: { threadIds: ['t-1'], focusedThreadId: 't-1' } };
      }
      if (cmd === 'load_chat_thread') {
        const tid = (args as { threadId?: string })?.threadId;
        if (tid === 't-1') return t1;
        if (tid === 't-2') return t2;
      }
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      return null;
    });

    const { result } = renderHook(() =>
      useChatSession({
        workspaceId: 'ws-1',
        threadId: null,
        agents: [],
        ownsNewThreadRequests: true,
      })
    );

    await waitFor(() => {
      expect(result.current.gridThreadIds).toEqual(['t-1']);
    });

    act(() => {
      result.current.handleOpenThreadInSplit('t-2', 'vertical');
    });

    await waitFor(() => {
      expect(result.current.gridThreadIds).toEqual(['t-1', 't-2']);
      expect(result.current.threadsMap['t-2']?.items).toHaveLength(1);
    });

    act(() => {
      result.current.handleClosePane('t-2');
    });

    expect(result.current.gridThreadIds).toEqual(['t-1']);
    expect(result.current.focusedThreadId).toBe('t-1');
  });

  it('keeps New Thread ephemeral until first send, discards abandoned drafts with attachments, and materializes custom title + config cleanly', async () => {
    const createCalls: Array<Record<string, unknown>> = [];
    const renameCalls: Array<Record<string, unknown>> = [];
    const releasedAttachments: Array<Record<string, unknown>> = [];
    const startedTurns: Array<Record<string, unknown>> = [];
    const savedGrids: Array<unknown> = [];

    const existingThread = {
      id: 't-existing',
      title: 'Existing Thread',
      provider: 'claude',
      mode: 'fullAccess',
      status: 'idle',
      workspaceId: 'ws-1',
      items: [{ id: 'm1', kind: 'user', text: 'already sent' }],
    };
    const persistedThreads: Array<Record<string, any>> = [existingThread];

    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const params = (args ?? {}) as Record<string, any>;
      if (cmd === 'list_chat_summaries') return { summaries: [...persistedThreads] };
      if (cmd === 'load_thread_grid') {
        return { grid: { threadIds: ['t-existing'], focusedThreadId: 't-existing' } };
      }
      if (cmd === 'load_chat_thread') return existingThread;
      if (cmd === 'save_thread_grid') {
        savedGrids.push(params.grid);
        return null;
      }
      if (cmd === 'create_general_chat') {
        createCalls.push(params);
        const created = {
          id: 't-materialized-1',
          title: 'New Chat',
          provider: params.provider,
          mode: params.mode,
          model: params.model,
          effort: params.effort,
          workspaceId: params.workspaceId ?? null,
          status: 'idle',
          items: [],
        };
        persistedThreads.unshift(created);
        return created;
      }
      if (cmd === 'rename_chat_thread') {
        renameCalls.push(params);
        const found = persistedThreads.find((t) => t.id === params.threadId);
        if (found) found.title = params.title;
        return {
          id: params.threadId,
          title: params.title,
          provider: 'claude',
          mode: 'acceptEdits',
          model: 'claude-sonnet-4-5',
          effort: 'medium',
          workspaceId: 'ws-custom',
          status: 'idle',
          items: [],
        };
      }
      if (cmd === 'release_chat_attachment') {
        releasedAttachments.push(params);
        return null;
      }
      if (cmd === 'start_chat_turn') {
        startedTurns.push(params);
        return {
          schemaVersion: 1,
          runId: 'run-mat-1',
          thread: {
            id: params.threadId,
            title: 'Custom Draft Title',
            provider: params.provider,
            mode: params.mode,
            model: params.model,
            effort: params.effort,
            workspaceId: 'ws-custom',
            status: 'idle',
            items: [{ id: 'u-mat', kind: 'user', text: params.prompt, attachments: params.attachments }],
          },
        };
      }
      if (cmd === 'list_live_chat_runs') return [];
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      return null;
    });

    const { result } = renderHook(() =>
      useChatSession({
        workspaceId: null,
        threadId: null,
        agents: [],
        ownsNewThreadRequests: true,
      })
    );

    await waitFor(() => {
      expect(result.current.focusedThreadId).toBe('t-existing');
    });

    // 1. Open ephemeral draft -> zero persistence, zero sidebar pollution, zero save_thread_grid
    let abandonedDraftId = '';
    await act(async () => {
      abandonedDraftId = (await result.current.handleCreateNewThread('ws-1')) || '';
    });
    expect(abandonedDraftId.startsWith('draft-')).toBe(true);
    expect(createCalls).toHaveLength(0);
    expect(savedGrids).toHaveLength(0);
    expect(result.current.knownThreadsList.some((t) => t.id === abandonedDraftId)).toBe(false);
    expect(localStorage.getItem(`kite.chat.thread.${abandonedDraftId}`)).toBeNull();

    // Stage attachment & empty submit -> must NOT materialize
    act(() => {
      result.current.writeAttachments(abandonedDraftId, [
        { resourceId: 'att-discard-1', displayName: 'temp.png', isDirectory: false, byteSize: 128, path: 'C:/tmp/temp.png' },
      ]);
    });
    const emptySendResult = await act(async () => result.current.handleSendPrompt(abandonedDraftId, '   ', undefined, undefined, []));
    expect(emptySendResult).toBe(false);
    expect(createCalls).toHaveLength(0);

    // Switch back to existing thread -> abandoned draft is discarded and its attachment is released
    await act(async () => {
      await result.current.handleLoadThread('t-existing');
    });
    await waitFor(() => {
      expect(result.current.threadsMap[abandonedDraftId]).toBeUndefined();
    });
    expect(releasedAttachments).toContainEqual({
      threadId: abandonedDraftId,
      resourceId: 'att-discard-1',
    });
    expect(createCalls).toHaveLength(0);

    // 2. Open a second draft, edit config/workspace/title in memory, stage attachment, and send -> materializes once
    let sentDraftId = '';
    await act(async () => {
      sentDraftId = (await result.current.handleCreateNewThread(null)) || '';
    });
    const originalLeafId = result.current.focusedLeafId;

    await act(async () => {
      await result.current.handleUpdateConfig(sentDraftId, {
        provider: 'claude',
        mode: 'acceptEdits',
        model: 'claude-sonnet-4-5',
        effort: 'medium',
        workspaceId: 'ws-custom',
      });
      await result.current.handleRenameThread(sentDraftId, 'Custom Draft Title');
      result.current.writeAttachments(sentDraftId, [
        { resourceId: 'att-keep-1', displayName: 'spec.md', isDirectory: false, byteSize: 256, path: 'C:/tmp/spec.md' },
      ]);
    });
    expect(createCalls).toHaveLength(0);
    expect(renameCalls).toHaveLength(0);

    let sent = false;
    await act(async () => {
      sent = await result.current.handleSendPrompt(sentDraftId, 'Ship ephemeral drafts');
    });
    expect(sent).toBe(true);
    expect(createCalls).toHaveLength(1);
    expect(createCalls[0]).toMatchObject({
      provider: 'claude',
      mode: 'acceptEdits',
      model: 'claude-sonnet-4-5',
      effort: 'medium',
      workspaceId: 'ws-custom',
    });
    expect(renameCalls).toEqual([{ threadId: 't-materialized-1', title: 'Custom Draft Title' }]);
    expect(startedTurns).toHaveLength(1);
    expect(startedTurns[0]).toMatchObject({
      threadId: 't-materialized-1',
      prompt: 'Ship ephemeral drafts',
      attachments: [
        { resourceId: 'att-keep-1', displayName: 'spec.md', isDirectory: false, byteSize: 256, path: 'C:/tmp/spec.md' },
      ],
    });
    expect(result.current.focusedThreadId).toBe('t-materialized-1');
    expect(result.current.focusedLeafId).toBe(originalLeafId);
    expect(result.current.threadsMap[sentDraftId]).toBeUndefined();
    expect(result.current.knownThreadsList.some((t) => t.id === 't-materialized-1')).toBe(true);
    expect(releasedAttachments.some((r) => r.resourceId === 'att-keep-1')).toBe(false);
  });

  it('preserves typed unsent ephemeral draft prompt, attachments, and config across conversation switches and restores it on New Chat', async () => {
    const releasedAttachments: Array<{ threadId: string; resourceId: string }> = [];
    const existingThread = {
      id: 't-existing-preserve',
      title: 'Existing Conversation',
      provider: 'claude',
      mode: 'acceptEdits',
      status: 'idle',
      workspaceId: 'ws-1',
      items: [{ id: 'u1', kind: 'user', text: 'Existing question' }],
      pinned: false,
      createdAtUnixMs: 1000,
      updatedAtUnixMs: 1000,
    };

    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const params = (args ?? {}) as Record<string, unknown>;
      if (cmd === 'list_chat_summaries') {
        return {
          summaries: [
            {
              id: existingThread.id,
              title: existingThread.title,
              provider: existingThread.provider,
              mode: existingThread.mode,
              status: existingThread.status,
              workspaceId: existingThread.workspaceId,
              hasContent: true,
              pinned: false,
              createdAtUnixMs: existingThread.createdAtUnixMs,
              updatedAtUnixMs: existingThread.updatedAtUnixMs,
            },
          ],
        };
      }
      if (cmd === 'load_chat_thread') {
        return params.threadId === existingThread.id ? existingThread : null;
      }
      if (cmd === 'load_thread_grid') {
        return { grid: { threadIds: ['t-existing-preserve'], focusedThreadId: 't-existing-preserve' } };
      }
      if (cmd === 'list_live_chat_runs') return [];
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      if (cmd === 'release_chat_attachment') {
        releasedAttachments.push({
          threadId: String(params.threadId ?? ''),
          resourceId: String(params.resourceId ?? ''),
        });
        return { ok: true };
      }
      return null;
    });

    const { result } = renderHook(() =>
      useChatSession({
        workspaceId: null,
        threadId: null,
        agents: [],
        ownsNewThreadRequests: true,
      })
    );

    await waitFor(() => {
      expect(result.current.focusedThreadId).toBe('t-existing-preserve');
    });

    // 1. Open New Chat (global scope), type a prompt, stage an attachment, and customize mode
    let typedDraftId = '';
    await act(async () => {
      typedDraftId = (await result.current.handleCreateNewThread(null)) || '';
    });
    expect(typedDraftId.startsWith('draft-')).toBe(true);

    act(() => {
      result.current.setPromptMap((prev) => ({
        ...prev,
        [typedDraftId]: 'Investigate sidebar draft preservation',
      }));
      result.current.writeAttachments(typedDraftId, [
        { resourceId: 'att-typed-1', displayName: 'notes.md', isDirectory: false, byteSize: 64, path: 'C:/tmp/notes.md' },
      ]);
    });
    await act(async () => {
      await result.current.handleUpdateConfig(typedDraftId, { mode: 'readOnly', plan: true });
    });

    // 2. Switch to an existing conversation WITHOUT sending -> typed draft remains parked in memory (zero sidebar pollution)
    await act(async () => {
      await result.current.handleLoadThread('t-existing-preserve');
    });
    expect(result.current.focusedThreadId).toBe('t-existing-preserve');
    expect(result.current.promptMap[typedDraftId]).toBe('Investigate sidebar draft preservation');
    expect(result.current.threadsMap[typedDraftId]).toBeDefined();
    expect(releasedAttachments).toHaveLength(0);
    expect(result.current.knownThreadsList.some((t) => t.id === typedDraftId)).toBe(false);

    // 3. Click New Chat (+) again -> restores the SAME parked draft with typed prompt, attachment, and plan mode intact
    let restoredDraftId = '';
    await act(async () => {
      restoredDraftId = (await result.current.handleCreateNewThread(null)) || '';
    });
    expect(restoredDraftId).toBe(typedDraftId);
    expect(result.current.focusedThreadId).toBe(typedDraftId);
    expect(result.current.promptMap[typedDraftId]).toBe('Investigate sidebar draft preservation');
    expect(result.current.attachmentsMap[typedDraftId]).toHaveLength(1);
    expect(result.current.threadsMap[typedDraftId]?.plan).toBe(true);

    // 4. Clearing the typed text and switching away discards the now-empty draft and releases its attachment
    act(() => {
      result.current.setPromptMap((prev) => ({ ...prev, [typedDraftId]: '   ' }));
    });
    await act(async () => {
      await result.current.handleLoadThread('t-existing-preserve');
    });
    await waitFor(() => {
      expect(result.current.threadsMap[typedDraftId]).toBeUndefined();
    });
    expect(releasedAttachments).toContainEqual({
      threadId: typedDraftId,
      resourceId: 'att-typed-1',
    });
  });

  it('tracks regeneratingThreadIds, recentlyUpdatedTitleIds, titleOrigin, and fallback toast in handleRegenerateThreadTitle', async () => {
    let persistedThread = {
      id: 't-regen-1',
      title: 'Initial Title',
      titleOrigin: 'provisional',
      provider: 'claude',
      mode: 'acceptEdits',
      status: 'idle',
      items: [],
      workspaceId: 'ws-1',
      pinned: false,
      createdAtUnixMs: 1000,
      updatedAtUnixMs: 1000,
    };

    let resolveRegen!: (val: unknown) => void;
    vi.mocked(invokeCommand).mockImplementation((cmd) => {
      if (cmd === 'list_chat_summaries') return Promise.resolve({ summaries: [persistedThread] });
      if (cmd === 'load_chat_thread') return Promise.resolve(persistedThread);
      if (cmd === 'load_thread_grid') return Promise.resolve(null);
      if (cmd === 'list_live_chat_runs') return Promise.resolve([]);
      if (cmd === 'list_chat_provider_models') return Promise.resolve({ models: [] });
      if (cmd === 'list_provider_agents') return Promise.resolve({ agents: [] });
      if (cmd === 'regenerate_chat_thread_title') {
        return new Promise((resolve) => {
          resolveRegen = resolve;
        });
      }
      return Promise.resolve(null);
    });

    const { result } = renderHook(() =>
      useChatSession({
        workspaceId: 'ws-1',
        threadId: 't-regen-1',
        agents: [],
        ownsNewThreadRequests: true,
      }),
    );

    await waitFor(() => {
      expect(result.current.threadsMap['t-regen-1']?.title).toBe('Initial Title');
    });

    let regenPromise!: Promise<void>;
    act(() => {
      regenPromise = result.current.handleRegenerateThreadTitle('t-regen-1');
    });

    expect(result.current.regeneratingThreadIds.has('t-regen-1')).toBe(true);

    await act(async () => {
      persistedThread = {
        ...persistedThread,
        title: 'Fallback Derived Title',
        titleOrigin: 'generated',
        updatedAtUnixMs: 2000,
      };
      resolveRegen(persistedThread);
      await regenPromise;
    });

    expect(result.current.regeneratingThreadIds.has('t-regen-1')).toBe(false);
    expect(result.current.recentlyUpdatedTitleIds.has('t-regen-1')).toBe(true);
    expect(result.current.threadsMap['t-regen-1']?.title).toBe('Fallback Derived Title');
    expect(result.current.threadsMap['t-regen-1']?.titleOrigin).toBe('generated');
    expect(toast.info).toHaveBeenCalledWith('Title updated using local fallback');
  });

  it('commits optimistic user item immediately before create_general_chat resolves and preserves dock scope across draft->real handoff', async () => {
    let resolveCreate!: (thread: unknown) => void;
    const createPromise = new Promise((resolve) => {
      resolveCreate = resolve;
    });
    let capturedUserItemId: string | undefined;
    const materializedEvents: Array<{ draftId: string; realId: string }> = [];
    const onMaterialized = (ev: Event) => {
      materializedEvents.push((ev as CustomEvent<{ draftId: string; realId: string }>).detail);
    };
    let threadsChangedCount = 0;
    const onThreadsChanged = () => {
      threadsChangedCount += 1;
    };
    window.addEventListener('kite:thread-materialized', onMaterialized);
    window.addEventListener('kite:threads-changed', onThreadsChanged);

    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const params = (args ?? {}) as Record<string, unknown>;
      if (cmd === 'list_chat_summaries') return { summaries: [] };
      if (cmd === 'load_thread_grid') return null;
      if (cmd === 'list_live_chat_runs') return [];
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      if (cmd === 'create_general_chat') return createPromise;
      if (cmd === 'start_chat_turn') {
        capturedUserItemId = typeof params.userItemId === 'string' ? params.userItemId : undefined;
        return {
          schemaVersion: 1,
          runId: 'run-swarm-1',
          thread: {
            id: 't-swarm-real-1',
            title: 'Swarm Thread',
            provider: 'antigravity',
            mode: 'fullAccess',
            status: 'running',
            items: [{ id: capturedUserItemId ?? 'fallback', kind: 'user', text: String(params.prompt ?? '') }],
          },
        };
      }
      return null;
    });

    const { result } = renderHook(() =>
      useChatSession({
        workspaceId: 'ws-1',
        threadId: null,
        agents: [],
        ownsNewThreadRequests: true,
      })
    );

    let draftId = '';
    await act(async () => {
      draftId = (await result.current.handleCreateNewThread('ws-1')) || '';
    });
    expect(draftId.startsWith('draft-')).toBe(true);

    act(() => {
      result.current.setPromptMap((prev) => ({ ...prev, [draftId]: '/swarm Audit UI' }));
    });

    let sendPromise!: Promise<boolean>;
    act(() => {
      sendPromise = result.current.handleSendPrompt(draftId);
    });

    // Synchronously on frame 0 (while create_general_chat is still pending):
    // prompt is cleared and draft thread already holds the optimistic user item + running state!
    expect(result.current.promptMap[draftId] ?? '').toBe('');
    expect(result.current.isRunning[draftId]).toBe(true);
    const optimisticDraft = result.current.threadsMap[draftId];
    expect(optimisticDraft?.status).toBe('running');
    expect(optimisticDraft?.items).toHaveLength(1);
    expect(optimisticDraft?.items?.[0]).toMatchObject({
      kind: 'user',
      text: '/swarm Audit UI',
    });
    const optimisticId = optimisticDraft!.items![0]!.id;

    await act(async () => {
      resolveCreate({
        id: 't-swarm-real-1',
        title: 'New Chat',
        provider: 'antigravity',
        mode: 'fullAccess',
        status: 'idle',
        workspaceId: 'ws-1',
        items: [],
      });
      await sendPromise;
    });

    window.removeEventListener('kite:thread-materialized', onMaterialized);
    window.removeEventListener('kite:threads-changed', onThreadsChanged);
    expect(capturedUserItemId).toBe(optimisticId);
    expect(materializedEvents).toEqual([{ draftId, realId: 't-swarm-real-1' }]);
    // Emits kite:threads-changed once (after start_chat_turn) instead of twice mid-animation
    expect(threadsChangedCount).toBe(1);
    expect(result.current.focusedThreadId).toBe('t-swarm-real-1');
    expect(result.current.threadsMap['t-swarm-real-1']?.items?.[0]?.id).toBe(optimisticId);
  });

  it('evicts oldest idle hydrated threads above MAX_HYDRATED_THREADS_IN_MEMORY while keeping protected, running, waiting, and draft threads', () => {
    expect(MAX_HYDRATED_THREADS_IN_MEMORY).toBe(10);
    const makeThread = (id: string, status: 'idle' | 'running' | 'waiting' = 'idle') =>
      ({
        id,
        title: `Thread ${id}`,
        provider: 'antigravity',
        mode: 'fullAccess',
        status,
        items: [{ id: `u-${id}`, kind: 'user', text: 'hi' }],
      }) as any;

    const map: Record<string, any> = {};
    const lruOrder: string[] = [];
    for (let i = 1; i <= 26; i += 1) {
      const id = `t-idle-${i}`;
      map[id] = makeThread(id, 'idle');
      lruOrder.push(id);
    }
    map['t-running'] = makeThread('t-running', 'running');
    map['t-waiting'] = makeThread('t-waiting', 'waiting');
    map['draft-active'] = makeThread('draft-active', 'idle');

    const evicted = evictExcessHydratedThreads(
      map,
      ['t-idle-1'], // protected even though oldest
      lruOrder,
      MAX_HYDRATED_THREADS_IN_MEMORY
    );

    expect(Object.keys(evicted)).toHaveLength(MAX_HYDRATED_THREADS_IN_MEMORY);
    expect(evicted['t-idle-1']).toBeDefined();
    expect(evicted['t-running']).toBeDefined();
    expect(evicted['t-waiting']).toBeDefined();
    expect(evicted['draft-active']).toBeDefined();
    // Oldest unprotected idle threads (2..20) evicted; newest 6 idle threads (21..26) kept
    expect(evicted['t-idle-2']).toBeUndefined();
    expect(evicted['t-idle-20']).toBeUndefined();
    expect(evicted['t-idle-21']).toBeDefined();
    expect(evicted['t-idle-26']).toBeDefined();
  });

  it('does not fire kite:threads-changed on no-op reconcileThread and emits kite:session-thread-touched only on user-initiated switch', async () => {
    const threadA = {
      id: 't-noop-a',
      title: 'Thread A',
      provider: 'antigravity',
      model: 'gemini-4-hydrogen',
      mode: 'fullAccess',
      status: 'idle',
      items: [{ id: 'u-a', kind: 'user', text: 'hello' }],
    };
    const threadB = {
      id: 't-noop-b',
      title: 'Thread B',
      provider: 'antigravity',
      model: 'gemini-4-hydrogen',
      mode: 'fullAccess',
      status: 'idle',
      items: [{ id: 'u-b', kind: 'user', text: 'world' }],
    };

    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const params = (args ?? {}) as Record<string, any>;
      if (cmd === 'list_chat_summaries') {
        return { summaries: [threadA, threadB] };
      }
      if (cmd === 'load_thread_grid') {
        return { grid: { threadIds: ['t-noop-a'], focusedThreadId: 't-noop-a' } };
      }
      if (cmd === 'load_chat_thread') {
        return params.threadId === 't-noop-b' ? threadB : threadA;
      }
      if (cmd === 'list_live_chat_runs') return [];
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      return null;
    });

    const touchedIds: string[] = [];
    const onTouched = (e: Event) => {
      touchedIds.push((e as CustomEvent<{ threadId: string }>).detail.threadId);
    };
    window.addEventListener('kite:session-thread-touched', onTouched);

    const { result } = renderHook(() =>
      useChatSession({
        workspaceId: 'ws-1',
        agentId: null,
        threadId: null,
        agents: [],
        ownsNewThreadRequests: true,
      })
    );

    await waitFor(() => {
      expect(result.current.isLoadingInitial).toBe(false);
    });

    // Silent initial boot restore must NOT emit kite:session-thread-touched
    expect(touchedIds).toEqual([]);

    // Prime once so any initial binding normalization is settled, then verify no-op reconcileThread
    await act(async () => {
      await result.current.reconcileThread('t-noop-a');
    });

    const threadsChangedSpy = vi.fn();
    window.addEventListener('kite:threads-changed', threadsChangedSpy);
    const markReadIds: string[] = [];
    const onMarkRead = (e: Event) => {
      const tid = (e as CustomEvent<{ threadId?: string }>).detail?.threadId;
      if (tid) markReadIds.push(tid);
    };
    window.addEventListener('kite:mark-thread-read', onMarkRead);

    // No-op reconcileThread with equivalent snapshot must NOT fire kite:threads-changed
    await act(async () => {
      await result.current.reconcileThread('t-noop-a');
    });
    expect(threadsChangedSpy).not.toHaveBeenCalled();
    expect(markReadIds).toEqual([]);

    // User-initiated switch via handleLoadThread DOES emit kite:session-thread-touched and kite:mark-thread-read
    await act(async () => {
      await result.current.handleLoadThread('t-noop-b');
    });
    expect(touchedIds).toEqual(['t-noop-b']);
    expect(markReadIds).toEqual(['t-noop-b']);

    window.removeEventListener('kite:mark-thread-read', onMarkRead);
    window.removeEventListener('kite:threads-changed', threadsChangedSpy);
    window.removeEventListener('kite:session-thread-touched', onTouched);
  });

  it('refreshes live runs immediately when switching to a running thread or receiving running kite:threads-changed', async () => {
    let runningSummary = {
      id: 't-dispatched-run',
      title: 'Count tests in repo',
      provider: 'antigravity',
      model: 'gemini-4-hydrogen',
      mode: 'fullAccess',
      status: 'idle' as const,
      items: [{ id: 'u1', kind: 'user' as const, text: 'Initial prompt' }],
    };

    const switchedRunningThread = {
      id: 't-new-launched',
      title: 'Count exact tests',
      provider: 'antigravity',
      model: 'gemini-4-hydrogen',
      mode: 'fullAccess',
      status: 'running' as const,
      items: [
        { id: 'u-launch', kind: 'user' as const, text: 'Tell me the exact number of tests.' },
        { id: 'a-launch', kind: 'assistant' as const, text: '', streaming: true },
      ],
    };

    let liveRunsFetchCount = 0;
    let liveRunsPayload: Array<{ threadId: string; runId: string; nextSequence: number }> = [];
    const pollRunIds: string[] = [];

    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const params = (args ?? {}) as Record<string, any>;
      if (cmd === 'list_chat_summaries') {
        return { summaries: [runningSummary, switchedRunningThread] };
      }
      if (cmd === 'load_thread_grid') {
        return { grid: { threadIds: ['t-dispatched-run'], focusedThreadId: 't-dispatched-run' } };
      }
      if (cmd === 'load_chat_thread') {
        if (params.threadId === 't-new-launched') {
          return switchedRunningThread;
        }
        return runningSummary;
      }
      if (cmd === 'list_live_chat_runs') {
        liveRunsFetchCount += 1;
        return liveRunsPayload;
      }
      if (cmd === 'read_chat_turn_updates') {
        pollRunIds.push(String(params.runId ?? ''));
        return { events: [], finished: true, nextSequence: 1 };
      }
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      return null;
    });

    const { result } = renderHook(() =>
      useChatSession({
        workspaceId: 'ws-1',
        agentId: null,
        threadId: null,
        agents: [],
        ownsNewThreadRequests: true,
      })
    );

    await waitFor(() => {
      expect(result.current.isLoadingInitial).toBe(false);
    });

    const baselineFetches = liveRunsFetchCount;
    runningSummary = {
      ...runningSummary,
      status: 'running' as any,
      items: [...runningSummary.items, { id: 'u2', kind: 'user' as const, text: 'External dispatch prompt' }],
    };
    liveRunsPayload = [{ threadId: 't-dispatched-run', runId: 'run-ext-1', nextSequence: 0 }];

    act(() => {
      window.dispatchEvent(new CustomEvent('kite:threads-changed'));
    });

    await waitFor(() => {
      expect(liveRunsFetchCount).toBeGreaterThan(baselineFetches);
      expect(pollRunIds).toContain('run-ext-1');
    });

    const afterEventFetches = liveRunsFetchCount;
    liveRunsPayload = [{ threadId: 't-new-launched', runId: 'run-ext-2', nextSequence: 0 }];

    await act(async () => {
      await result.current.handleLoadThread('t-new-launched');
    });

    await waitFor(() => {
      expect(liveRunsFetchCount).toBeGreaterThan(afterEventFetches);
      expect(pollRunIds).toContain('run-ext-2');
    });
  });

  it('forwards handleDraftConfigChange({ workspaceId }) on home start and resets/syncs draft workspace across agentId or workspaceId changes', async () => {
    let createdReq: any = null;
    vi.mocked(invokeCommand).mockImplementation(async (cmd: string, args?: any) => {
      if (cmd === 'list_chat_summaries') return [];
      if (cmd === 'list_active_chat_runs') return [];
      if (cmd === 'create_agent_chat') {
        createdReq = args;
        return {
          id: 't-draft-ws',
          profileId: args?.agentId,
          provider: 'antigravity',
          mode: args?.mode || 'fullAccess',
          workspaceId: args?.workspaceId ?? null,
          items: [],
          status: 'idle',
        };
      }
      if (cmd === 'start_agent_chat_turn') {
        return {
          schemaVersion: 1,
          runId: 'run-ws-1',
          thread: {
            id: 't-draft-ws',
            profileId: args?.agentId,
            provider: 'antigravity',
            mode: 'fullAccess',
            workspaceId: createdReq?.workspaceId ?? null,
            items: [{ id: 'u1', kind: 'user', text: args?.prompt }],
            status: 'idle',
          },
        };
      }
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      return null;
    });

    const agents: AgentProfile[] = [
      {
        id: 'agent-a',
        name: 'Agent A',
        engine: 'antigravity',
        purpose: 'A',
        avatar: null,
        createdAtUnixMs: 1,
        pinned: false,
        order: 0,
      },
      {
        id: 'agent-b',
        name: 'Agent B',
        engine: 'antigravity',
        purpose: 'B',
        avatar: null,
        createdAtUnixMs: 2,
        pinned: false,
        order: 1,
      },
    ];

    const { result, rerender } = renderHook(
      (props: { agentId: string; workspaceId: string | null }) =>
        useChatSession({
          agentId: props.agentId,
          agentEngine: 'antigravity',
          agents,
          workspaceId: props.workspaceId,
          ownsNewThreadRequests: true,
        }),
      { initialProps: { agentId: 'agent-a', workspaceId: 'ws-crm' as string | null } }
    );

    expect(result.current.draftConfig.workspaceId).toBe('ws-crm');

    // Updating workspaceId prop for the same agent syncs draftConfig.workspaceId
    rerender({ agentId: 'agent-a', workspaceId: 'ws-kite' });
    await waitFor(() => {
      expect(result.current.draftConfig.workspaceId).toBe('ws-kite');
    });

    // Explicit draft override wins when starting a thread from Home
    act(() => {
      result.current.handleDraftConfigChange({ workspaceId: 'ws-override' });
    });
    expect(result.current.draftConfig.workspaceId).toBe('ws-override');

    await act(async () => {
      await result.current.handleStartThreadFromHome('Launch in override workspace');
    });
    expect(createdReq).toMatchObject({
      agentId: 'agent-a',
      workspaceId: 'ws-override',
    });

    // Switching agents resets draftConfig.workspaceId to the new agent's workspaceId
    rerender({ agentId: 'agent-b', workspaceId: 'ws-kite' });
    await waitFor(() => {
      expect(result.current.draftConfig.workspaceId).toBe('ws-kite');
    });
  });

  it('commits optimistic user item on frame 0 in handleStartThreadFromHome and rolls back prompt & attachments on failure', async () => {
    let resolveCreate!: (thread: unknown) => void;
    let rejectCreate!: (err: Error) => void;
    let failNextCreate = false;
    const materializedEvents: Array<{ draftId: string; realId: string }> = [];
    const onMaterialized = (ev: Event) => {
      materializedEvents.push((ev as CustomEvent<{ draftId: string; realId: string }>).detail);
    };
    let threadsChangedCount = 0;
    const onThreadsChanged = () => {
      threadsChangedCount += 1;
    };
    window.addEventListener('kite:thread-materialized', onMaterialized);
    window.addEventListener('kite:threads-changed', onThreadsChanged);

    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const params = (args ?? {}) as Record<string, unknown>;
      if (cmd === 'list_agent_chat_summaries') return { summaries: [] };
      if (cmd === 'list_live_chat_runs') return [];
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      if (cmd === 'create_agent_chat') {
        return new Promise((resolve, reject) => {
          resolveCreate = resolve;
          rejectCreate = reject;
          if (failNextCreate) {
            // Leave pending for manual rejection inside the test
          }
        });
      }
      if (cmd === 'start_agent_chat_turn') {
        return {
          schemaVersion: 1,
          runId: 'run-agent-home-1',
          thread: {
            id: 'agent-real-home-1',
            title: 'Agent Chat',
            provider: 'antigravity',
            mode: 'acceptEdits',
            profileId: 'agent-home',
            status: 'running',
            items: [{ id: params.userItemId, kind: 'user', text: String(params.prompt ?? '') }],
          },
        };
      }
      return null;
    });

    const agents = [
      { id: 'agent-home', name: 'Home Agent', engine: 'antigravity', defaultMode: 'acceptEdits', workspaceId: 'ws-kite' },
    ];
    const { result } = renderHook(() =>
      useChatSession({
        agentId: 'agent-home',
        agentEngine: 'antigravity',
        agents,
        workspaceId: 'ws-kite',
        ownsNewThreadRequests: true,
      })
    );

    await waitFor(() => {
      expect(result.current.isLoadingInitial).toBe(false);
    });

    const draftKey = 'draft-agent-home';
    const att = { resourceId: 'res-1', displayName: 'spec.md', isDirectory: false, byteSize: 42 };
    act(() => {
      result.current.setPromptMap((prev) => ({ ...prev, [draftKey]: 'Ship without flash' }));
      result.current.writeAttachments(draftKey, [att as any]);
    });

    let startPromise!: Promise<void>;
    act(() => {
      startPromise = result.current.handleStartThreadFromHome('Ship without flash');
    });

    // Frame 0 while create_agent_chat IPC is still pending:
    const optimisticId = result.current.focusedThreadId;
    expect(optimisticId?.startsWith('draft-')).toBe(true);
    expect(result.current.promptMap[draftKey] ?? '').toBe('');
    expect(result.current.attachmentsMap[draftKey] ?? []).toEqual([]);
    expect(result.current.isRunning[optimisticId!]).toBe(true);
    const optimisticThread = result.current.threadsMap[optimisticId!];
    expect(optimisticThread?.status).toBe('running');
    expect(optimisticThread?.items).toHaveLength(1);
    expect(optimisticThread?.items?.[0]).toMatchObject({
      kind: 'user',
      text: 'Ship without flash',
      attachments: [att],
    });
    const seededItemId = optimisticThread!.items![0]!.id;

    await act(async () => {
      resolveCreate({
        id: 'agent-real-home-1',
        title: 'New Agent Chat',
        provider: 'antigravity',
        mode: 'acceptEdits',
        profileId: 'agent-home',
        status: 'idle',
        workspaceId: 'ws-kite',
        items: [],
      });
      await startPromise;
    });

    expect(materializedEvents).toEqual([{ draftId: optimisticId, realId: 'agent-real-home-1' }]);
    expect(result.current.focusedThreadId).toBe('agent-real-home-1');
    expect(result.current.threadsMap[optimisticId!]).toBeUndefined();
    expect(result.current.threadsMap['agent-real-home-1']?.items?.[0]?.id).toBe(seededItemId);

    // Failure rollback path restores prompt & attachments if create_agent_chat rejects
    failNextCreate = true;
    const { result: rollbackResult } = renderHook(() =>
      useChatSession({
        agentId: 'agent-home',
        agentEngine: 'antigravity',
        agents,
        workspaceId: 'ws-kite',
        ownsNewThreadRequests: true,
      })
    );
    await waitFor(() => {
      expect(rollbackResult.current.isLoadingInitial).toBe(false);
    });
    act(() => {
      rollbackResult.current.setPromptMap((prev) => ({ ...prev, [draftKey]: 'Preserve me on error' }));
      rollbackResult.current.writeAttachments(draftKey, [att as any]);
    });
    let failedPromise!: Promise<void>;
    act(() => {
      failedPromise = rollbackResult.current.handleStartThreadFromHome('Preserve me on error');
    });
    const failedOptimisticId = rollbackResult.current.focusedThreadId;
    expect(failedOptimisticId?.startsWith('draft-')).toBe(true);

    await act(async () => {
      rejectCreate(new Error('IPC unavailable'));
      await failedPromise;
    });

    expect(rollbackResult.current.focusedThreadId).toBeNull();
    expect(rollbackResult.current.threadsMap[failedOptimisticId!]).toBeUndefined();
    expect(rollbackResult.current.promptMap[draftKey]).toBe('Preserve me on error');
    expect(rollbackResult.current.attachmentsMap[draftKey]).toEqual([att]);
    window.removeEventListener('kite:thread-materialized', onMaterialized);
  });

  it('keeps optimistic draft user prompt visible while start_chat_turn is pending even if liveRuns already checked and load_chat_thread returns empty idle thread', async () => {
    let resolveStartTurn!: (res: unknown) => void;
    const startTurnPromise = new Promise((resolve) => {
      resolveStartTurn = resolve;
    });
    let loadThreadCalls = 0;

    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const params = (args ?? {}) as Record<string, unknown>;
      if (cmd === 'list_chat_summaries') return { summaries: [] };
      if (cmd === 'load_thread_grid') return { grid: null };
      if (cmd === 'list_live_chat_runs') return [];
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      if (cmd === 'create_general_chat') {
        return {
          id: 't-draft-race-1',
          title: 'New Chat',
          provider: 'antigravity',
          mode: 'fullAccess',
          status: 'idle',
          workspaceId: 'ws-1',
          items: [],
        };
      }
      if (cmd === 'load_chat_thread' && params.threadId === 't-draft-race-1') {
        loadThreadCalls += 1;
        return {
          id: 't-draft-race-1',
          title: 'New Chat',
          provider: 'antigravity',
          mode: 'fullAccess',
          status: 'idle',
          workspaceId: 'ws-1',
          items: [],
        };
      }
      if (cmd === 'start_chat_turn') {
        return startTurnPromise;
      }
      if (cmd === 'read_chat_turn_updates') {
        return { schemaVersion: 1, runId: 'run-draft-race-1', nextSequence: 1, events: [], finished: false };
      }
      return null;
    });

    const { result } = renderHook(() =>
      useChatSession({
        workspaceId: 'ws-1',
        threadId: null,
        agents: [],
        ownsNewThreadRequests: true,
      })
    );

    await waitFor(() => {
      expect(result.current.isLoadingInitial).toBe(false);
    });
    // Ensure initial checkLiveRuns completed so hasCheckedLiveRuns is true (matches live desktop app).
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    let draftId = '';
    await act(async () => {
      draftId = (await result.current.handleCreateNewThread('ws-1')) || '';
    });
    act(() => {
      result.current.setPromptMap((prev) => ({ ...prev, [draftId]: 'Keep my draft prompt visible' }));
    });

    let sendPromise!: Promise<boolean>;
    await act(async () => {
      sendPromise = result.current.handleSendPrompt(draftId);
      // Let create_general_chat + gridThreadIds update + effects flush while start_chat_turn stays pending.
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.focusedThreadId).toBe('t-draft-race-1');
    expect(loadThreadCalls).toBe(0);
    expect(result.current.isRunning['t-draft-race-1']).toBe(true);
    expect(result.current.threadsMap['t-draft-race-1']?.status).toBe('running');
    expect(result.current.threadsMap['t-draft-race-1']?.items).toHaveLength(1);
    expect(result.current.threadsMap['t-draft-race-1']?.items?.[0]).toMatchObject({
      kind: 'user',
      text: 'Keep my draft prompt visible',
    });
    const optimisticId = result.current.threadsMap['t-draft-race-1']!.items![0]!.id;

    await act(async () => {
      resolveStartTurn({
        schemaVersion: 1,
        runId: 'run-draft-race-1',
        thread: {
          id: 't-draft-race-1',
          title: 'Keep my draft prompt visible',
          provider: 'antigravity',
          mode: 'fullAccess',
          status: 'running',
          workspaceId: 'ws-1',
          items: [
            { id: optimisticId, kind: 'user', text: 'Keep my draft prompt visible' },
            { id: 'a-draft-race-1', kind: 'assistant', text: '', streaming: true },
          ],
        },
      });
      await sendPromise;
    });

    expect(result.current.threadsMap['t-draft-race-1']?.items?.[0]?.id).toBe(optimisticId);
  });

  it('keeps optimistic agent home prompt visible while start_agent_chat_turn is pending even if load_agent_chat_thread returns empty idle thread', async () => {
    let resolveStartTurn!: (res: unknown) => void;
    const startTurnPromise = new Promise((resolve) => {
      resolveStartTurn = resolve;
    });
    let loadAgentThreadCalls = 0;

    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const params = (args ?? {}) as Record<string, unknown>;
      if (cmd === 'list_agent_chat_summaries') return { summaries: [] };
      if (cmd === 'list_live_chat_runs') return [];
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      if (cmd === 'create_agent_chat') {
        return {
          id: 'agent-race-real-1',
          title: 'New Agent Chat',
          provider: 'antigravity',
          mode: 'acceptEdits',
          profileId: 'agent-race',
          status: 'idle',
          workspaceId: 'ws-kite',
          items: [],
        };
      }
      if (cmd === 'load_agent_chat_thread' && params.threadId === 'agent-race-real-1') {
        loadAgentThreadCalls += 1;
        return {
          id: 'agent-race-real-1',
          title: 'New Agent Chat',
          provider: 'antigravity',
          mode: 'acceptEdits',
          profileId: 'agent-race',
          status: 'idle',
          workspaceId: 'ws-kite',
          items: [],
        };
      }
      if (cmd === 'start_agent_chat_turn') {
        return startTurnPromise;
      }
      if (cmd === 'read_agent_chat_turn_updates') {
        return { schemaVersion: 1, runId: 'run-agent-race-1', nextSequence: 1, events: [], finished: false };
      }
      return null;
    });

    const agents = [
      { id: 'agent-race', name: 'Race Agent', engine: 'antigravity', defaultMode: 'acceptEdits', workspaceId: 'ws-kite' },
    ];
    const { result } = renderHook(() =>
      useChatSession({
        agentId: 'agent-race',
        agentEngine: 'antigravity',
        agents,
        workspaceId: 'ws-kite',
        ownsNewThreadRequests: true,
      })
    );

    await waitFor(() => {
      expect(result.current.isLoadingInitial).toBe(false);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    let startPromise!: Promise<void>;
    await act(async () => {
      startPromise = result.current.handleStartThreadFromHome('Keep my agent prompt visible');
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.focusedThreadId).toBe('agent-race-real-1');
    expect(loadAgentThreadCalls).toBe(0);
    expect(result.current.isRunning['agent-race-real-1']).toBe(true);
    expect(result.current.threadsMap['agent-race-real-1']?.status).toBe('running');
    expect(result.current.threadsMap['agent-race-real-1']?.items).toHaveLength(1);
    expect(result.current.threadsMap['agent-race-real-1']?.items?.[0]).toMatchObject({
      kind: 'user',
      text: 'Keep my agent prompt visible',
    });
    const optimisticId = result.current.threadsMap['agent-race-real-1']!.items![0]!.id;

    await act(async () => {
      resolveStartTurn({
        schemaVersion: 1,
        runId: 'run-agent-race-1',
        thread: {
          id: 'agent-race-real-1',
          title: 'Keep my agent prompt visible',
          provider: 'antigravity',
          mode: 'acceptEdits',
          profileId: 'agent-race',
          status: 'running',
          workspaceId: 'ws-kite',
          items: [
            { id: optimisticId, kind: 'user', text: 'Keep my agent prompt visible' },
            { id: 'a-agent-race-1', kind: 'assistant', text: '', streaming: true },
          ],
        },
      });
      await startPromise;
    });

    expect(result.current.threadsMap['agent-race-real-1']?.items?.[0]?.id).toBe(optimisticId);
  });

  it('keeps optimistic follow-up prompt in an active thread when stale reconcileThread or liveRuns tick resolves during in-flight start_chat_turn', async () => {
    const preSendThread = {
      id: 't-active-race-1',
      title: 'Existing Thread',
      provider: 'antigravity',
      mode: 'fullAccess',
      status: 'idle',
      workspaceId: 'ws-1',
      items: [
        { id: 'u-prev-1', kind: 'user', text: 'Turn 1' },
        { id: 'a-prev-1', kind: 'assistant', text: 'Reply 1' },
      ],
    };

    let resolveStaleLoad!: (thread: unknown) => void;
    let deferNextLoad = false;
    let resolveStartTurn!: (res: unknown) => void;
    const startTurnPromise = new Promise((resolve) => {
      resolveStartTurn = resolve;
    });

    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const params = (args ?? {}) as Record<string, unknown>;
      if (cmd === 'list_chat_summaries') return { summaries: [preSendThread] };
      if (cmd === 'load_thread_grid') {
        return {
          grid: {
            schemaVersion: 2,
            threadIds: ['t-active-race-1'],
            focusedThreadId: 't-active-race-1',
          },
        };
      }
      if (cmd === 'load_chat_thread' && params.threadId === 't-active-race-1') {
        if (deferNextLoad) {
          deferNextLoad = false;
          return new Promise((resolve) => {
            resolveStaleLoad = resolve;
          });
        }
        return preSendThread;
      }
      if (cmd === 'list_live_chat_runs') return [];
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      if (cmd === 'start_chat_turn') {
        return startTurnPromise;
      }
      if (cmd === 'read_chat_turn_updates') {
        return { schemaVersion: 1, runId: 'run-active-race-2', nextSequence: 1, events: [], finished: false };
      }
      return null;
    });

    const { result } = renderHook(() =>
      useChatSession({
        workspaceId: 'ws-1',
        threadId: 't-active-race-1',
        agents: [],
        ownsNewThreadRequests: true,
      })
    );

    await waitFor(() => {
      expect(result.current.threadsMap['t-active-race-1']?.items).toHaveLength(2);
    });

    // Start a pre-send reconcileThread (e.g. from previous turn settlement) that will resolve late.
    deferNextLoad = true;
    let staleReconcilePromise!: Promise<void>;
    act(() => {
      staleReconcilePromise = result.current.reconcileThread('t-active-race-1');
    });

    // User immediately sends follow-up turn while start_chat_turn is slow/pending.
    act(() => {
      result.current.setPromptMap((prev) => ({ ...prev, 't-active-race-1': 'Second turn must never vanish' }));
    });
    let sendPromise!: Promise<boolean>;
    act(() => {
      sendPromise = result.current.handleSendPrompt('t-active-race-1');
    });

    expect(result.current.threadsMap['t-active-race-1']?.items).toHaveLength(3);
    const followUpId = result.current.threadsMap['t-active-race-1']!.items![2]!.id;

    // Late stale reconcile resolves with old 2-item idle snapshot, and a fresh reconcileThread fires mid-send.
    await act(async () => {
      resolveStaleLoad(preSendThread);
      await staleReconcilePromise;
      await result.current.reconcileThread('t-active-race-1');
    });

    expect(result.current.isRunning['t-active-race-1']).toBe(true);
    expect(result.current.threadsMap['t-active-race-1']?.status).toBe('running');
    expect(result.current.threadsMap['t-active-race-1']?.items).toHaveLength(3);
    expect(result.current.threadsMap['t-active-race-1']?.items?.[2]).toMatchObject({
      id: followUpId,
      kind: 'user',
      text: 'Second turn must never vanish',
    });

    await act(async () => {
      resolveStartTurn({
        schemaVersion: 1,
        runId: 'run-active-race-2',
        thread: {
          ...preSendThread,
          status: 'running',
          items: [
            ...preSendThread.items,
            { id: followUpId, kind: 'user', text: 'Second turn must never vanish' },
            { id: 'a-active-race-2', kind: 'assistant', text: '', streaming: true },
          ],
        },
      });
      await sendPromise;
    });

    expect(result.current.threadsMap['t-active-race-1']?.items?.[2]?.id).toBe(followUpId);
  });

  it('keeps optimistic follow-up prompt when late switchToThread load resolves during in-flight start_chat_turn', async () => {
    const cachedThread = {
      id: 't-switch-race-1',
      title: 'Cached Thread',
      provider: 'antigravity',
      mode: 'fullAccess',
      status: 'idle',
      workspaceId: 'ws-1',
      items: [
        { id: 'u-sw-1', kind: 'user', text: 'First question' },
        { id: 'a-sw-1', kind: 'assistant', text: 'First answer' },
      ],
    };
    localStorage.setItem('kite.chat.thread.t-switch-race-1', JSON.stringify(cachedThread));

    let resolveSwitchLoad!: (thread: unknown) => void;
    let resolveStartTurn!: (res: unknown) => void;
    const startTurnPromise = new Promise((resolve) => {
      resolveStartTurn = resolve;
    });

    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const params = (args ?? {}) as Record<string, unknown>;
      if (cmd === 'list_chat_summaries') return { summaries: [cachedThread] };
      if (cmd === 'load_thread_grid') return { grid: null };
      if (cmd === 'list_live_chat_runs') return [];
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      if (cmd === 'load_chat_thread' && params.threadId === 't-switch-race-1') {
        return new Promise((resolve) => {
          resolveSwitchLoad = resolve;
        });
      }
      if (cmd === 'start_chat_turn') {
        return startTurnPromise;
      }
      if (cmd === 'read_chat_turn_updates') {
        return { schemaVersion: 1, runId: 'run-sw-2', nextSequence: 1, events: [], finished: false };
      }
      return null;
    });

    const { result } = renderHook(() =>
      useChatSession({
        workspaceId: 'ws-1',
        threadId: null,
        agents: [],
        ownsNewThreadRequests: true,
      })
    );

    await waitFor(() => {
      expect(result.current.isLoadingInitial).toBe(false);
    });

    // Switch to cached thread (renders immediately while load_chat_thread is still pending).
    let switchPromise!: Promise<void>;
    act(() => {
      switchPromise = result.current.handleLoadThread('t-switch-race-1');
    });
    expect(result.current.threadsMap['t-switch-race-1']?.items).toHaveLength(2);

    // User immediately sends follow-up while load_chat_thread AND start_chat_turn are in flight.
    act(() => {
      result.current.setPromptMap((prev) => ({ ...prev, 't-switch-race-1': 'Immediate follow-up' }));
    });
    let sendPromise!: Promise<boolean>;
    act(() => {
      sendPromise = result.current.handleSendPrompt('t-switch-race-1');
    });
    expect(result.current.threadsMap['t-switch-race-1']?.items).toHaveLength(3);
    const followUpId = result.current.threadsMap['t-switch-race-1']!.items![2]!.id;

    // Stale switch load resolves with old 2-item idle snapshot — must NOT erase followUpId!
    await act(async () => {
      resolveSwitchLoad(cachedThread);
      await switchPromise;
    });

    expect(result.current.isRunning['t-switch-race-1']).toBe(true);
    expect(result.current.threadsMap['t-switch-race-1']?.items).toHaveLength(3);
    expect(result.current.threadsMap['t-switch-race-1']?.items?.[2]?.id).toBe(followUpId);

    await act(async () => {
      resolveStartTurn({
        schemaVersion: 1,
        runId: 'run-sw-2',
        thread: {
          ...cachedThread,
          status: 'running',
          items: [
            ...cachedThread.items,
            { id: followUpId, kind: 'user', text: 'Immediate follow-up' },
            { id: 'a-sw-2', kind: 'assistant', text: '', streaming: true },
          ],
        },
      });
      await sendPromise;
    });

    expect(result.current.threadsMap['t-switch-race-1']?.items?.[2]?.id).toBe(followUpId);
  });

  it('merges hydrated history ahead of an optimistic prompt sent during isHydratingTail and ignores poisoned hydrating stubs', async () => {
    const poisonedSummary = {
      id: 't-opt-race',
      title: 'Long Thread',
      provider: 'claude',
      status: 'idle',
    };
    const realThread = {
      id: 't-opt-race',
      title: 'Long Thread',
      provider: 'claude',
      status: 'idle',
      hasEarlierItems: true,
      loadedFromIndex: 100,
      totalItemsCount: 102,
      items: [
        { id: 'old-1', kind: 'user', text: 'Original prompt' },
        { id: 'old-2', kind: 'assistant', text: 'Original answer' },
      ],
    };
    // Seed a legacy poisoned localStorage stub (empty + isHydratingTail: true)
    localStorage.setItem(CHAT_SUMMARIES_STORAGE_KEY, JSON.stringify([poisonedSummary]));
    localStorage.setItem(
      `${CHAT_THREAD_STORAGE_PREFIX}t-opt-race`,
      JSON.stringify({ ...poisonedSummary, items: [], isHydratingTail: true })
    );

    let resolveSwitchLoad!: (val: unknown) => void;
    let resolveStartTurn!: (val: unknown) => void;
    vi.mocked(invokeCommand).mockImplementation((cmd, args) => {
      if (cmd === 'list_chat_summaries') return Promise.resolve({ summaries: [poisonedSummary] });
      if (cmd === 'load_chat_thread') {
        const tid = (args as { threadId?: string })?.threadId;
        if (tid === 't-opt-race') {
          return new Promise((resolve) => {
            resolveSwitchLoad = resolve;
          });
        }
      }
      if (cmd === 'start_chat_turn') {
        return new Promise((resolve) => {
          resolveStartTurn = resolve;
        });
      }
      if (cmd === 'list_chat_provider_models') return Promise.resolve({ models: [] });
      if (cmd === 'list_provider_agents') return Promise.resolve({ agents: [] });
      if (cmd === 'list_live_chat_runs') return Promise.resolve([]);
      return Promise.resolve(null);
    });

    const { result } = renderHook(() =>
      useChatSession({
        workspaceId: 'ws-1',
        threadId: null,
        agents: [],
        ownsNewThreadRequests: true,
      })
    );

    await waitFor(() => {
      expect(result.current.knownThreadsList.some((t) => t.id === 't-opt-race')).toBe(true);
    });

    let switchPromise!: Promise<void>;
    act(() => {
      switchPromise = result.current.handleLoadThread('t-opt-race');
    });
    expect(result.current.threadsMap['t-opt-race']?.isHydratingTail).toBe(true);

    // User sends "continua" while load_chat_thread is still pending
    act(() => {
      result.current.setPromptMap((prev) => ({ ...prev, 't-opt-race': 'continua' }));
    });
    let sendPromise!: Promise<boolean>;
    act(() => {
      sendPromise = result.current.handleSendPrompt('t-opt-race');
    });
    const sentId = result.current.threadsMap['t-opt-race']?.items?.[0]?.id;
    expect(sentId).toBeTruthy();

    // Real history resolves while start_chat_turn is still in flight: MUST merge old items BEFORE sentId
    await act(async () => {
      resolveSwitchLoad(realThread);
      await switchPromise;
    });

    const merged = result.current.threadsMap['t-opt-race'];
    expect(merged?.isHydratingTail).toBe(false);
    expect(merged?.hasEarlierItems).toBe(true);
    expect(merged?.status).toBe('running');
    expect(merged?.items?.map((it) => it.id)).toEqual(['old-1', 'old-2', sentId]);

    await act(async () => {
      resolveStartTurn({
        schemaVersion: 1,
        runId: 'run-opt-race',
        thread: {
          ...realThread,
          status: 'running',
          items: [
            ...realThread.items,
            { id: sentId, kind: 'user', text: 'continua' },
          ],
        },
      });
      await sendPromise;
    });
  });

  it('drops stale load_chat_thread response if start_chat_turn already hydrated the thread first', async () => {
    const summary = {
      id: 't-opt-send-wins',
      title: 'Send Wins Thread',
      provider: 'claude',
      status: 'idle',
    };
    const realThread = {
      id: 't-opt-send-wins',
      title: 'Send Wins Thread',
      provider: 'claude',
      status: 'idle',
      items: [{ id: 'old-1', kind: 'user', text: 'Old message' }],
    };
    localStorage.setItem(CHAT_SUMMARIES_STORAGE_KEY, JSON.stringify([summary]));

    let resolveSwitchLoad!: (val: unknown) => void;
    let resolveStartTurn!: (val: unknown) => void;
    vi.mocked(invokeCommand).mockImplementation((cmd, args) => {
      if (cmd === 'list_chat_summaries') return Promise.resolve({ summaries: [summary] });
      if (cmd === 'load_chat_thread') {
        const tid = (args as { threadId?: string })?.threadId;
        if (tid === 't-opt-send-wins') {
          return new Promise((resolve) => {
            resolveSwitchLoad = resolve;
          });
        }
      }
      if (cmd === 'start_chat_turn') {
        return new Promise((resolve) => {
          resolveStartTurn = resolve;
        });
      }
      if (cmd === 'list_chat_provider_models') return Promise.resolve({ models: [] });
      if (cmd === 'list_provider_agents') return Promise.resolve({ agents: [] });
      if (cmd === 'list_live_chat_runs') return Promise.resolve([]);
      return Promise.resolve(null);
    });

    const { result } = renderHook(() =>
      useChatSession({
        workspaceId: 'ws-1',
        threadId: null,
        agents: [],
        ownsNewThreadRequests: true,
      })
    );

    await waitFor(() => {
      expect(result.current.knownThreadsList.some((t) => t.id === 't-opt-send-wins')).toBe(true);
    });

    let switchPromise!: Promise<void>;
    act(() => {
      switchPromise = result.current.handleLoadThread('t-opt-send-wins');
    });
    act(() => {
      result.current.setPromptMap((prev) => ({ ...prev, 't-opt-send-wins': 'First to finish' }));
    });
    let sendPromise!: Promise<boolean>;
    act(() => {
      sendPromise = result.current.handleSendPrompt('t-opt-send-wins');
    });
    const sentId = result.current.threadsMap['t-opt-send-wins']!.items![0]!.id;

    // start_chat_turn finishes BEFORE the stale load_chat_thread
    await act(async () => {
      resolveStartTurn({
        schemaVersion: 1,
        runId: 'run-wins',
        thread: {
          ...realThread,
          status: 'running',
          items: [
            ...realThread.items,
            { id: sentId, kind: 'user', text: 'First to finish' },
            { id: 'a-new', kind: 'assistant', text: 'Live answer', streaming: true },
          ],
        },
      });
      await sendPromise;
    });

    // Stale load_chat_thread resolves last — must NOT clobber the newer hydrated thread
    await act(async () => {
      resolveSwitchLoad(realThread);
      await switchPromise;
    });

    expect(result.current.threadsMap['t-opt-send-wins']?.status).toBe('running');
    expect(result.current.threadsMap['t-opt-send-wins']?.items?.map((it) => it.id)).toEqual([
      'old-1',
      sentId,
      'a-new',
    ]);
  });
});
