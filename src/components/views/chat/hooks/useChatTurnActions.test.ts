import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { ExtendedChatThread } from '../types';
import type { ChatItem } from '../../../../types';
import { useChatTurnActions } from './useChatTurnActions';
import { DEFAULT_TAIL_LIMIT } from '../session/threadPrefetch';
import { invokeCommand } from '../../../../lib/ipc';

vi.mock('../../../../lib/ipc', () => ({
  invokeCommand: vi.fn(),
}));

describe('useChatTurnActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('handles approval response correctly', async () => {
    const thread: ExtendedChatThread = {
      id: 't-1',
      provider: 'antigravity',
      mode: 'agent',
      status: 'waiting_for_approval',
      items: [],
    } as unknown as ExtendedChatThread;

    const updatedThread: ExtendedChatThread = {
      ...thread,
      status: 'running',
    };

    vi.mocked(invokeCommand).mockResolvedValueOnce(updatedThread);

    let threadsMap = { 't-1': thread };
    const setThreadsMap = vi.fn((updater) => {
      threadsMap = typeof updater === 'function' ? updater(threadsMap) : updater;
    });

    const promptMap = { 't-1': '' };
    const setPromptMap = vi.fn();
    const attachmentsMap = { 't-1': [] };
    const writeAttachments = vi.fn();
    const threadWithResolvedBinding = (t: ExtendedChatThread) => t;
    const notifyThreadsChanged = vi.fn();
    const isMountedRef = { current: true };
    const activePollRunsRef = { current: new Set<string>() };

    const { result } = renderHook(() =>
      useChatTurnActions({
        agentId: null,
        threadsMap,
        setThreadsMap,
        promptMap,
        setPromptMap,
        attachmentsMap,
        writeAttachments,
        threadWithResolvedBinding,
        notifyThreadsChanged,
        isMountedRef,
        activePollRunsRef,
      })
    );

    await act(async () => {
      await result.current.handleApproval('t-1', 'allowOnce', 'req-1');
    });

    expect(invokeCommand).toHaveBeenCalledWith('respond_chat_approval', {
      threadId: 't-1',
      decision: 'allowOnce',
      requestId: 'req-1',
    });
    expect(setThreadsMap).toHaveBeenCalled();
    expect(notifyThreadsChanged).toHaveBeenCalledTimes(1);
  });

  it('handles cancelling turn correctly', async () => {
    vi.mocked(invokeCommand).mockResolvedValueOnce(undefined);

    const thread: ExtendedChatThread = {
      id: 't-1',
      provider: 'antigravity',
      mode: 'agent',
      status: 'running',
      items: [],
    } as unknown as ExtendedChatThread;

    const setThreadsMap = vi.fn();
    const isMountedRef = { current: true };
    const activePollRunsRef = { current: new Set<string>(['run-1']) };

    const { result } = renderHook(() =>
      useChatTurnActions({
        agentId: null,
        threadsMap: { 't-1': thread },
        setThreadsMap,
        promptMap: {},
        setPromptMap: vi.fn(),
        attachmentsMap: {},
        writeAttachments: vi.fn(),
        threadWithResolvedBinding: (t) => t,
        notifyThreadsChanged: vi.fn(),
        isMountedRef,
        activePollRunsRef,
      })
    );

    await act(async () => {
      await result.current.handleCancelTurn('t-1');
    });

    expect(activePollRunsRef.current.size).toBe(0);
    expect(invokeCommand).toHaveBeenCalledWith('cancel_chat_turn', { threadId: 't-1' });
    expect(result.current.isRunning['t-1']).toBe(false);
  });

  it('handles user input response and notifies sidebar immediately', async () => {
    vi.mocked(invokeCommand).mockResolvedValueOnce(undefined);
    const notifyThreadsChanged = vi.fn();
    let threadsMap: Record<string, ExtendedChatThread> = {
      't-1': {
        id: 't-1',
        provider: 'antigravity',
        mode: 'agent',
        status: 'waiting',
        pendingUserInput: { requestId: 'u-1', questions: [] },
        items: [],
      } as unknown as ExtendedChatThread,
    };
    const setThreadsMap = vi.fn((updater) => {
      threadsMap = typeof updater === 'function' ? updater(threadsMap) : updater;
    });

    const { result } = renderHook(() =>
      useChatTurnActions({
        agentId: null,
        threadsMap,
        setThreadsMap,
        promptMap: {},
        setPromptMap: vi.fn(),
        attachmentsMap: {},
        writeAttachments: vi.fn(),
        threadWithResolvedBinding: (t) => t,
        notifyThreadsChanged,
        isMountedRef: { current: true },
        activePollRunsRef: { current: new Set() },
      })
    );

    await act(async () => {
      await result.current.handleUserInputResponse('t-1', { question1: 'answer1' });
    });

    expect(invokeCommand).toHaveBeenCalledWith('respond_chat_user_input', {
      threadId: 't-1',
      answers: { question1: 'answer1' },
    });
    expect(threadsMap['t-1']?.status).toBe('running');
    expect(threadsMap['t-1']?.pendingUserInput).toBeNull();
    expect(notifyThreadsChanged).toHaveBeenCalledTimes(1);
  });

  it('does not cancel pollers on other active threads when cancelling a thread without an active poller', async () => {
    vi.mocked(invokeCommand).mockResolvedValueOnce(undefined);
    const activePollRunsRef = { current: new Set<string>(['run-other-thread']) };
    const activePollThreadsRef = { current: new Map<string, string>([['t-other', 'run-other-thread']]) };

    const { result } = renderHook(() =>
      useChatTurnActions({
        agentId: null,
        threadsMap: {},
        setThreadsMap: vi.fn(),
        promptMap: {},
        setPromptMap: vi.fn(),
        attachmentsMap: {},
        writeAttachments: vi.fn(),
        threadWithResolvedBinding: (t) => t,
        notifyThreadsChanged: vi.fn(),
        isMountedRef: { current: true },
        activePollRunsRef,
        activePollThreadsRef,
      })
    );

    await act(async () => {
      await result.current.handleCancelTurn('t-1');
    });

    expect(activePollRunsRef.current.has('run-other-thread')).toBe(true);
    expect(activePollThreadsRef.current.get('t-other')).toBe('run-other-thread');
  });

  it('prevents overlapping list_live_chat_runs calls across 4000ms ticks and recovers after 5000ms timeout', async () => {
    vi.useFakeTimers();
    let resolveHanging!: (val: unknown) => void;
    const hangingPromise = new Promise((resolve) => {
      resolveHanging = resolve;
    });
    vi.mocked(invokeCommand)
      .mockReturnValueOnce(hangingPromise as Promise<any>)
      .mockResolvedValueOnce([{ threadId: 't-recovered', runId: 'r-1', status: 'running' }]);

    const { result, unmount } = renderHook(() =>
      useChatTurnActions({
        agentId: null,
        threadsMap: {},
        setThreadsMap: vi.fn(),
        promptMap: {},
        setPromptMap: vi.fn(),
        attachmentsMap: {},
        writeAttachments: vi.fn(),
        threadWithResolvedBinding: (t) => t,
        notifyThreadsChanged: vi.fn(),
        isMountedRef: { current: true },
        activePollRunsRef: { current: new Set() },
      })
    );

    // Tick 1 at 4000ms fires first hanging IPC call (withTimeout expires at 4000 + 5000 = 9000ms)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(invokeCommand).toHaveBeenCalledTimes(1);

    // Tick 2 at 8000ms AND a manual check while still in flight (< 9000ms) MUST NOT stack another IPC call
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
      await result.current.checkLiveRuns();
    });
    expect(invokeCommand).toHaveBeenCalledTimes(1);

    // Advance past t=9000ms so the 5000ms withTimeout rejects and finally resets isCheckingLiveRunsRef
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1100);
    });
    expect(result.current.hasCheckedLiveRuns).toBe(false);

    // Tick 3 at 12000ms recovers and invokes list_live_chat_runs again
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(invokeCommand).toHaveBeenCalledTimes(2);
    expect(result.current.hasCheckedLiveRuns).toBe(true);
    expect(result.current.liveRuns).toEqual([
      { threadId: 't-recovered', runId: 'r-1', status: 'running' },
    ]);

    resolveHanging([]);
    unmount();
  });

  it('optimistically clears stale turnFailure when sending a new prompt', async () => {
    let resolveStart!: (val: unknown) => void;
    const startPromise = new Promise((resolve) => {
      resolveStart = resolve;
    });
    vi.mocked(invokeCommand).mockReturnValueOnce(startPromise as Promise<any>);

    const failedThread: ExtendedChatThread = {
      id: 't-retry',
      provider: 'antigravity',
      mode: 'fullAccess',
      status: 'error',
      turnFailure: {
        kind: 'processError',
        message: 'API error (attempt 5): dial tcp: lookup daily-cloudcode-pa.googleapis.com: no such host',
      },
      items: [],
    } as unknown as ExtendedChatThread;

    let threadsMap: Record<string, ExtendedChatThread> = { 't-retry': failedThread };
    const setThreadsMap = vi.fn((updater) => {
      threadsMap = typeof updater === 'function' ? updater(threadsMap) : updater;
    });

    const { result, unmount } = renderHook(() =>
      useChatTurnActions({
        agentId: null,
        threadsMap,
        setThreadsMap,
        promptMap: { 't-retry': 'continue' },
        setPromptMap: vi.fn(),
        attachmentsMap: {},
        writeAttachments: vi.fn(),
        threadWithResolvedBinding: (t) => t,
        notifyThreadsChanged: vi.fn(),
        isMountedRef: { current: true },
        activePollRunsRef: { current: new Set() },
      })
    );

    let sendPromise!: Promise<boolean>;
    act(() => {
      sendPromise = result.current.handleSendPrompt('t-retry');
    });
    expect(threadsMap['t-retry'].status).toBe('running');
    expect(threadsMap['t-retry'].turnFailure).toBeUndefined();

    await act(async () => {
      resolveStart({
        schemaVersion: 1,
        runId: 'run-retry',
        thread: { ...failedThread, status: 'idle', turnFailure: undefined },
      });
      await sendPromise;
    });
    unmount();
  });

  it('does not drop handleSendPrompt after handleCancelTurn in the same async flow (isRunningRef) and preserves empty queue []', async () => {
    const runningThread: ExtendedChatThread = {
      id: 't-steer',
      provider: 'antigravity',
      mode: 'fullAccess',
      status: 'running',
      queuedRuns: [],
      items: [{ id: 'u1', kind: 'user', text: 'old', title: null, detail: null, status: 'completed', streaming: false, exitCode: null, createdAtUnixMs: 1, attachments: [] }],
    } as unknown as ExtendedChatThread;

    let threadsMap: Record<string, ExtendedChatThread> = { 't-steer': runningThread };
    const setThreadsMap = vi.fn((updater) => {
      threadsMap = typeof updater === 'function' ? updater(threadsMap) : updater;
    });

    vi.mocked(invokeCommand).mockImplementation(async (cmd) => {
      if (cmd === 'cancel_chat_turn') return undefined;
      if (cmd === 'start_chat_turn') {
        return {
          schemaVersion: 1,
          runId: 'run-steered',
          // Simulate stale server snapshot still carrying old queued item
          thread: {
            ...runningThread,
            status: 'running',
            queuedRuns: [{ id: 'q-stale', text: 'Should not resurrect' }],
          },
        };
      }
      if (cmd === 'read_chat_turn_updates') {
        return { schemaVersion: 1, runId: 'run-steered', nextSequence: 1, finished: true, resyncRequired: false, events: [] };
      }
      return null;
    });

    const { result, unmount } = renderHook(() =>
      useChatTurnActions({
        agentId: null,
        threadsMap,
        setThreadsMap,
        promptMap: {},
        setPromptMap: vi.fn(),
        attachmentsMap: {},
        writeAttachments: vi.fn(),
        threadWithResolvedBinding: (t) => t,
        notifyThreadsChanged: vi.fn(),
        isMountedRef: { current: true },
        activePollRunsRef: { current: new Set() },
      })
    );

    // Put thread into running state via setIsRunning
    act(() => {
      result.current.setIsRunning({ 't-steer': true });
    });
    expect(result.current.isRunning['t-steer']).toBe(true);

    // Run cancel -> send in ONE async closure (without waiting for React rerender)
    let sent = false;
    await act(async () => {
      await result.current.handleCancelTurn('t-steer');
      expect(threadsMap['t-steer'].stoppedByBuilder).toBe(true);
      sent = await result.current.handleSendPrompt(
        't-steer',
        'Steered prompt',
        { ...threadsMap['t-steer'], queuedRuns: [], status: 'idle', stoppedByBuilder: false },
        undefined,
        []
      );
    });

    expect(sent).toBe(true);
    expect(invokeCommand).toHaveBeenCalledWith(
      'start_chat_turn',
      expect.objectContaining({ threadId: 't-steer', prompt: 'Steered prompt' })
    );
    // Intentionally cleared [] must NOT be overwritten by stale server queuedRuns
    expect(threadsMap['t-steer'].queuedRuns).toEqual([]);
    unmount();
  });

  it('returns false from handleCancelTurn when cancel_chat_turn rejects and resumes stopped threads on empty send', async () => {
    vi.mocked(invokeCommand).mockImplementation(async (cmd) => {
      if (cmd === 'cancel_chat_turn') throw new Error('abort failed');
      if (cmd === 'start_chat_turn') {
        return {
          schemaVersion: 1,
          runId: 'run-resumed',
          thread: { ...threadsMap['t-stop'], status: 'running', stoppedByBuilder: false, queuedRuns: [] },
        };
      }
      return undefined;
    });

    let threadsMap: Record<string, ExtendedChatThread> = {
      't-stop': {
        id: 't-stop',
        title: 'Stopped thread',
        provider: 'antigravity',
        mode: 'fullAccess',
        status: 'idle',
        stoppedByBuilder: true,
        items: [],
        queuedRuns: [],
        createdAtUnixMs: 1,
        updatedAtUnixMs: 1,
      } as unknown as ExtendedChatThread,
    };

    const setThreadsMap = (updater: any) => {
      threadsMap = typeof updater === 'function' ? updater(threadsMap) : updater;
    };

    const { result, unmount } = renderHook(() =>
      useChatTurnActions({
        agentId: null,
        threadsMap,
        setThreadsMap,
        promptMap: {},
        setPromptMap: vi.fn(),
        attachmentsMap: {},
        writeAttachments: vi.fn(),
        threadWithResolvedBinding: (t) => t,
        notifyThreadsChanged: vi.fn(),
        isMountedRef: { current: true },
        activePollRunsRef: { current: new Set() },
      })
    );

    act(() => {
      result.current.setIsRunning({ 't-stop': true });
    });

    let cancelled = true;
    await act(async () => {
      cancelled = (await result.current.handleCancelTurn('t-stop')) as unknown as boolean;
    });
    expect(cancelled).toBe(false);
    expect(result.current.isRunning['t-stop']).toBe(true);

    act(() => {
      result.current.setIsRunning({ 't-stop': false });
    });

    let resumed = false;
    await act(async () => {
      resumed = await result.current.handleSendPrompt('t-stop', '');
    });
    expect(resumed).toBe(true);
    expect(invokeCommand).toHaveBeenCalledWith(
      'start_chat_turn',
      expect.objectContaining({ threadId: 't-stop', prompt: 'Continue' })
    );
    expect(threadsMap['t-stop'].stoppedByBuilder).toBe(false);
    unmount();
  });

  it('forwards preserveChildren: true without setting stoppedByBuilder when cancelling for steer/send-now', async () => {
    vi.mocked(invokeCommand).mockResolvedValue(undefined);

    let threadsMap: Record<string, ExtendedChatThread> = {
      't-1': {
        id: 't-1',
        provider: 'antigravity',
        mode: 'fullAccess',
        status: 'running',
        stoppedByBuilder: false,
        items: [],
      } as unknown as ExtendedChatThread,
    };
    const setThreadsMap = vi.fn((updater) => {
      threadsMap = typeof updater === 'function' ? updater(threadsMap) : updater;
    });

    const { result, unmount } = renderHook(() =>
      useChatTurnActions({
        agentId: 'agent-1',
        threadsMap,
        setThreadsMap,
        promptMap: {},
        setPromptMap: vi.fn(),
        attachmentsMap: {},
        writeAttachments: vi.fn(),
        threadWithResolvedBinding: (t) => t,
        notifyThreadsChanged: vi.fn(),
        isMountedRef: { current: true },
        activePollRunsRef: { current: new Set(['run-1']) },
      })
    );

    await act(async () => {
      await result.current.handleCancelTurn('t-1', { preserveChildren: true });
    });

    expect(invokeCommand).toHaveBeenCalledWith('cancel_agent_chat_turn', {
      threadId: 't-1',
      preserveChildren: true,
    });
    expect(threadsMap['t-1'].status).toBe('idle');
    expect(threadsMap['t-1'].stoppedByBuilder).toBe(false);
    unmount();
  });

  it('passes displayPrompt when expanding /kite-swarm prompts on start_chat_turn and start_agent_chat_turn', async () => {
    const cleanInput = '/kite-swarm Audit authentication module';
    vi.mocked(invokeCommand).mockImplementation(async (cmd) => {
      if (cmd === 'start_chat_turn' || cmd === 'start_agent_chat_turn') {
        return {
          schemaVersion: 1,
          runId: `run-${cmd}`,
          thread: {
            id: 't-swarm',
            provider: 'codex',
            mode: 'fullAccess',
            status: 'idle',
            items: [{ id: 'u-srv', kind: 'user', text: cleanInput }],
          },
        };
      }
      return undefined;
    });

    const baseThread: ExtendedChatThread = {
      id: 't-swarm',
      provider: 'codex',
      mode: 'fullAccess',
      status: 'idle',
      items: [],
    } as unknown as ExtendedChatThread;

    let threadsMap: Record<string, ExtendedChatThread> = { 't-swarm': baseThread };
    const setThreadsMap = vi.fn((updater) => {
      threadsMap = typeof updater === 'function' ? updater(threadsMap) : updater;
    });

    const { result, unmount } = renderHook(() =>
      useChatTurnActions({
        agentId: null,
        threadsMap,
        setThreadsMap,
        promptMap: { 't-swarm': cleanInput },
        setPromptMap: vi.fn(),
        attachmentsMap: {},
        writeAttachments: vi.fn(),
        threadWithResolvedBinding: (t) => t,
        notifyThreadsChanged: vi.fn(),
        isMountedRef: { current: true },
        activePollRunsRef: { current: new Set() },
      })
    );

    await act(async () => {
      await result.current.handleSendPrompt('t-swarm');
    });

    expect(invokeCommand).toHaveBeenCalledWith(
      'start_chat_turn',
      expect.objectContaining({
        threadId: 't-swarm',
        prompt: expect.stringContaining('[Kite Cross-Provider Swarm Mode]'),
        displayPrompt: cleanInput,
        userItemId: expect.any(String),
      }),
    );
    const optimisticCall = setThreadsMap.mock.calls.find((call) => {
      const updater = call[0];
      if (typeof updater !== 'function') return false;
      const next = updater({ 't-swarm': baseThread });
      return next['t-swarm']?.items?.length === 1;
    });
    expect(optimisticCall).toBeDefined();
    const optimisticId = (optimisticCall![0] as (prev: Record<string, ExtendedChatThread>) => Record<string, ExtendedChatThread>)({
      't-swarm': baseThread,
    })['t-swarm']!.items[0]!.id;
    expect(invokeCommand).toHaveBeenCalledWith(
      'start_chat_turn',
      expect.objectContaining({ userItemId: optimisticId }),
    );
    unmount();

    vi.mocked(invokeCommand).mockClear();
    const agentView = renderHook(() =>
      useChatTurnActions({
        agentId: 'agent-coord',
        threadsMap: { 't-swarm': baseThread },
        setThreadsMap,
        promptMap: { 't-swarm': cleanInput },
        setPromptMap: vi.fn(),
        attachmentsMap: {},
        writeAttachments: vi.fn(),
        threadWithResolvedBinding: (t) => t,
        notifyThreadsChanged: vi.fn(),
        isMountedRef: { current: true },
        activePollRunsRef: { current: new Set() },
      })
    );

    await act(async () => {
      await agentView.result.current.handleSendPrompt('t-swarm');
    });

    expect(invokeCommand).toHaveBeenCalledWith(
      'start_agent_chat_turn',
      expect.objectContaining({
        agentId: 'agent-coord',
        threadId: 't-swarm',
        prompt: expect.stringContaining('[Kite Cross-Provider Swarm Mode]'),
        displayPrompt: cleanInput,
      }),
    );
    agentView.unmount();
  });

  it('tracks inFlightSendsRef synchronously, attaches poller before notifyThreadsChanged, and never regresses newer streamed items', async () => {
    let resolveStart!: (val: unknown) => void;
    const startPromise = new Promise((resolve) => {
      resolveStart = resolve;
    });

    vi.mocked(invokeCommand).mockImplementation(async (cmd) => {
      if (cmd === 'start_chat_turn') return startPromise;
      if (cmd === 'poll_chat_turn') return { cursor: 0, finished: true, items: [], status: 'idle' };
      return null;
    });

    const baseThread: ExtendedChatThread = {
      id: 't-order',
      provider: 'claude',
      mode: 'fullAccess',
      status: 'idle',
      items: [],
    } as unknown as ExtendedChatThread;

    let threadsMap: Record<string, ExtendedChatThread> = { 't-order': baseThread };
    const threadsMapRef = { current: threadsMap };
    const setThreadsMap = vi.fn((updater) => {
      threadsMap = typeof updater === 'function' ? updater(threadsMap) : updater;
      threadsMapRef.current = threadsMap;
    });
    const activePollRunsRef = { current: new Set<string>() };
    const activePollThreadsRef = { current: new Map<string, string>() };
    const inFlightSendsRef = { current: new Map<string, { sendSeq: number; userItemId: string }>() };
    const sendSeqRef = { current: {} as Record<string, number> };
    const events: string[] = [];
    const notifyThreadsChanged = vi.fn(() => {
      events.push(
        `notify:poller=${activePollThreadsRef.current.get('t-order') ?? 'none'}:inFlight=${inFlightSendsRef.current.has('t-order')}`,
      );
    });

    const { result, unmount } = renderHook(() =>
      useChatTurnActions({
        agentId: null,
        threadsMap,
        threadsMapRef,
        setThreadsMap,
        promptMap: { 't-order': 'Preserve my prompt' },
        setPromptMap: vi.fn(),
        attachmentsMap: {},
        writeAttachments: vi.fn(),
        threadWithResolvedBinding: (t) => t,
        notifyThreadsChanged,
        isMountedRef: { current: true },
        activePollRunsRef,
        activePollThreadsRef,
        inFlightSendsRef,
        sendSeqRef,
      })
    );

    let sendPromise!: Promise<boolean>;
    act(() => {
      sendPromise = result.current.handleSendPrompt('t-order');
    });

    // In-flight ownership & optimistic thread snapshot must be set synchronously on frame 0.
    expect(inFlightSendsRef.current.has('t-order')).toBe(true);
    expect(sendSeqRef.current['t-order']).toBe(1);
    expect(threadsMapRef.current['t-order']?.status).toBe('running');
    const userItemId = inFlightSendsRef.current.get('t-order')!.userItemId;

    // Simulate a live poller already streaming richer assistant delta before start_chat_turn returns.
    activePollThreadsRef.current.set('t-order', 'run-order-1');
    threadsMap = {
      't-order': {
        ...threadsMap['t-order'],
        status: 'running',
        items: [
          {
            id: userItemId,
            kind: 'user',
            title: null,
            text: 'Preserve my prompt',
            detail: null,
            status: 'completed',
            streaming: false,
            exitCode: null,
            createdAtUnixMs: 1,
            attachments: [],
          },
          {
            id: 'a-live-1',
            kind: 'assistant',
            title: null,
            text: 'Already streamed rich delta',
            detail: null,
            status: 'running',
            streaming: true,
            exitCode: null,
            createdAtUnixMs: 2,
            attachments: [],
          },
        ],
      },
    };
    threadsMapRef.current = threadsMap;

    await act(async () => {
      resolveStart({
        schemaVersion: 1,
        runId: 'run-order-1',
        thread: {
          ...baseThread,
          status: 'running',
          items: [
            { id: userItemId, kind: 'user', text: 'Preserve my prompt' },
            { id: 'a-live-1', kind: 'assistant', text: '', streaming: true },
          ],
        },
      });
      await sendPromise;
    });

    // Poller must already be attached before notifyThreadsChanged fires, and in-flight cleared.
    expect(events).toEqual(['notify:poller=run-order-1:inFlight=false']);
    expect(inFlightSendsRef.current.has('t-order')).toBe(false);
    // Richer streamed assistant text must NOT be clobbered by stale empty assistant item from start_chat_turn.
    expect(threadsMap['t-order'].items.find((i) => i.id === 'a-live-1')?.text).toBe(
      'Already streamed rich delta',
    );
    unmount();
  });

  it('omits tailLimit on start_chat_turn when the thread is already fully hydrated so sending never re-truncates history', async () => {
    const fullCount = DEFAULT_TAIL_LIMIT + 15;
    const fullItems = Array.from({ length: fullCount }, (_, idx) => ({
      id: `full-item-${idx + 1}`,
      kind: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      title: null,
      text: `Message ${idx + 1}`,
      detail: null,
      status: 'completed',
      streaming: false,
      exitCode: null,
      createdAtUnixMs: 1000 + idx,
      attachments: [],
    }));
    const fullThread: ExtendedChatThread = {
      id: 't-full-expanded',
      provider: 'codex',
      mode: 'agent',
      status: 'idle',
      workspaceId: 'ws-1',
      items: fullItems,
      hasEarlierItems: false,
      loadedFromIndex: 0,
      totalItemsCount: fullCount,
    } as unknown as ExtendedChatThread;

    let threadsMap: Record<string, ExtendedChatThread> = { 't-full-expanded': fullThread };
    const threadsMapRef = { current: threadsMap };
    const setThreadsMap = vi.fn((updater: any) => {
      threadsMap = typeof updater === 'function' ? updater(threadsMap) : updater;
      threadsMapRef.current = threadsMap;
    });
    const invokedPayloads: Array<{ cmd: string; payload: any }> = [];
    (invokeCommand as any).mockImplementation(async (cmd: string, payload: any) => {
      invokedPayloads.push({ cmd, payload });
      if (cmd === 'start_chat_turn') {
        return {
          schemaVersion: 1,
          runId: 'run-full-1',
          thread: { ...fullThread, status: 'running' },
        };
      }
      return undefined;
    });

    const { result, unmount } = renderHook(() =>
      useChatTurnActions({
        agentId: null,
        threadsMap,
        threadsMapRef,
        setThreadsMap,
        promptMap: { 't-full-expanded': 'Follow-up after loading full history' },
        setPromptMap: vi.fn(),
        attachmentsMap: {},
        writeAttachments: vi.fn(),
        threadWithResolvedBinding: (t) => t,
        notifyThreadsChanged: vi.fn(),
        isMountedRef: { current: true },
        activePollRunsRef: { current: new Set<string>() },
        activePollThreadsRef: { current: new Map<string, string>() },
        inFlightSendsRef: { current: new Map() },
        sendSeqRef: { current: {} },
      }),
    );

    await act(async () => {
      await result.current.handleSendPrompt('t-full-expanded');
    });

    const startCall = invokedPayloads.find((c) => c.cmd === 'start_chat_turn');
    expect(startCall).toBeDefined();
    expect(startCall?.payload).not.toHaveProperty('tailLimit');
    unmount();
  });

  it('sends /compact without attaching or clearing staged composer attachments and marks optimistic user item internalCompaction', async () => {
    const thread: ExtendedChatThread = {
      id: 't-compact-att',
      provider: 'antigravity',
      mode: 'agent',
      status: 'idle',
      workspaceId: 'ws-1',
      items: [],
    } as unknown as ExtendedChatThread;

    let threadsMap: Record<string, ExtendedChatThread> = { 't-compact-att': thread };
    const threadsMapRef = { current: threadsMap };
    const optimisticItemsSnapshots: ChatItem[][] = [];
    const setThreadsMap = vi.fn((updater: any) => {
      threadsMap = typeof updater === 'function' ? updater(threadsMap) : updater;
      threadsMapRef.current = threadsMap;
      if (threadsMap['t-compact-att']?.items?.length) {
        optimisticItemsSnapshots.push([...threadsMap['t-compact-att'].items]);
      }
    });
    const writeAttachments = vi.fn();
    const invokedPayloads: Array<{ cmd: string; payload: any }> = [];
    (invokeCommand as any).mockImplementation(async (cmd: string, payload: any) => {
      invokedPayloads.push({ cmd, payload });
      if (cmd === 'start_chat_turn') {
        return {
          schemaVersion: 1,
          runId: 'run-cmp-att-1',
          thread: { ...thread, status: 'running' },
        };
      }
      return undefined;
    });

    const stagedImage = {
      resourceId: 'att-1',
      name: 'image.png',
      path: 'C:/tmp/image.png',
      mimeType: 'image/png',
    };

    const { result, unmount } = renderHook(() =>
      useChatTurnActions({
        agentId: null,
        threadsMap,
        threadsMapRef,
        setThreadsMap,
        promptMap: { 't-compact-att': 'draft prose' },
        setPromptMap: vi.fn(),
        attachmentsMap: { 't-compact-att': [stagedImage as any] },
        writeAttachments,
        threadWithResolvedBinding: (t) => t,
        notifyThreadsChanged: vi.fn(),
        isMountedRef: { current: true },
        activePollRunsRef: { current: new Set<string>() },
        activePollThreadsRef: { current: new Map<string, string>() },
        inFlightSendsRef: { current: new Map() },
        sendSeqRef: { current: {} },
      }),
    );

    await act(async () => {
      await result.current.handleSendPrompt('t-compact-att', '/compact');
    });

    const startCall = invokedPayloads.find((c) => c.cmd === 'start_chat_turn');
    expect(startCall).toBeDefined();
    expect(startCall?.payload.prompt).toBe('/compact');
    expect(startCall?.payload.attachments).toEqual([]);
    expect(writeAttachments).not.toHaveBeenCalled();
    const optimisticCompactUser = optimisticItemsSnapshots
      .flat()
      .find((it) => it.kind === 'user' && it.text === '/compact');
    expect(optimisticCompactUser?.internalCompaction).toBe(true);
    unmount();
  });

  it('reconciles queuedBehindCompaction by removing premature optimistic bubble and adopting server queuedRuns', async () => {
    const runningDivider: ChatItem = {
      id: 'cmp-race-1',
      kind: 'compaction',
      text: 'Compacting context…',
      title: null,
      detail: null,
      status: null,
      streaming: true,
      exitCode: null,
      createdAtUnixMs: 100,
      attachments: [],
      compaction: { state: 'running', mode: 'native', auto: true },
    };
    const thread: ExtendedChatThread = {
      id: 't-compact-race',
      provider: 'antigravity',
      mode: 'agent',
      status: 'idle',
      workspaceId: 'ws-1',
      items: [],
      queuedRuns: [],
    } as unknown as ExtendedChatThread;

    let threadsMap: Record<string, ExtendedChatThread> = { 't-compact-race': thread };
    const threadsMapRef = { current: threadsMap };
    const setThreadsMap = vi.fn((updater: any) => {
      threadsMap = typeof updater === 'function' ? updater(threadsMap) : updater;
      threadsMapRef.current = threadsMap;
    });
    const pendingQueuedRunsRef = { current: {} as Record<string, any> };

    (invokeCommand as any).mockImplementation(async (cmd: string) => {
      if (cmd === 'start_chat_turn') {
        return {
          schemaVersion: 1,
          runId: 'run-active-cmp-1',
          queuedBehindCompaction: true,
          queuedRunId: 'q-race-1',
          thread: {
            ...thread,
            status: 'running',
            items: [runningDivider],
            queuedRuns: [{ id: 'q-race-1', text: 'Send during 350ms race', createdAtUnixMs: 120 }],
          },
        };
      }
      return undefined;
    });

    const { result, unmount } = renderHook(() =>
      useChatTurnActions({
        agentId: null,
        threadsMap,
        threadsMapRef,
        setThreadsMap,
        promptMap: { 't-compact-race': 'Send during 350ms race' },
        setPromptMap: vi.fn(),
        attachmentsMap: {},
        writeAttachments: vi.fn(),
        threadWithResolvedBinding: (t) => t,
        notifyThreadsChanged: vi.fn(),
        isMountedRef: { current: true },
        activePollRunsRef: { current: new Set<string>() },
        activePollThreadsRef: { current: new Map<string, string>() },
        inFlightSendsRef: { current: new Map() },
        sendSeqRef: { current: {} },
        pendingQueuedRunsRef,
      }),
    );

    await act(async () => {
      await result.current.handleSendPrompt('t-compact-race', 'Send during 350ms race');
    });

    const reconciled = threadsMap['t-compact-race'];
    expect(reconciled.items.map((it) => it.id)).toEqual(['cmp-race-1']);
    expect(reconciled.queuedRuns).toEqual([
      { id: 'q-race-1', text: 'Send during 350ms race', createdAtUnixMs: 120 },
    ]);
    expect(pendingQueuedRunsRef.current['t-compact-race']).toEqual(reconciled.queuedRuns);
    unmount();
  });

  it('treats { error } or missing-thread start_chat_turn responses as failures instead of clearing threadsMap entry', async () => {
    const thread: ExtendedChatThread = {
      id: 't-err-payload',
      provider: 'antigravity',
      mode: 'agent',
      status: 'idle',
      workspaceId: 'ws-1',
      items: [],
    } as unknown as ExtendedChatThread;

    let threadsMap: Record<string, ExtendedChatThread> = { 't-err-payload': thread };
    const threadsMapRef = { current: threadsMap };
    const setThreadsMap = vi.fn((updater: any) => {
      threadsMap = typeof updater === 'function' ? updater(threadsMap) : updater;
      threadsMapRef.current = threadsMap;
    });
    const inFlightSendsRef = { current: new Map<string, { sendSeq: number; userItemId: string }>() };
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    vi.mocked(invokeCommand).mockResolvedValueOnce({
      error: 'start turn task failed: join error',
    });

    try {
      const { result, unmount } = renderHook(() =>
        useChatTurnActions({
          agentId: null,
          threadsMap,
          threadsMapRef,
          setThreadsMap,
          promptMap: { 't-err-payload': 'continua' },
          setPromptMap: vi.fn(),
          attachmentsMap: {},
          writeAttachments: vi.fn(),
          threadWithResolvedBinding: (t) => t,
          notifyThreadsChanged: vi.fn(),
          isMountedRef: { current: true },
          activePollRunsRef: { current: new Set<string>() },
          inFlightSendsRef,
        })
      );

      let ok = true;
      await act(async () => {
        ok = await result.current.handleSendPrompt('t-err-payload');
      });

      expect(ok).toBe(false);
      expect(result.current.isRunning['t-err-payload']).toBe(false);
      expect(inFlightSendsRef.current.has('t-err-payload')).toBe(false);
      expect(threadsMap['t-err-payload']).toBeDefined();
      expect(threadsMap['t-err-payload'].status).toBe('error');
      expect(
        threadsMap['t-err-payload'].items.some(
          (it) => it.kind === 'error' && it.text.includes('join error')
        )
      ).toBe(true);
      unmount();
    } finally {
      errSpy.mockRestore();
    }
  });
});
