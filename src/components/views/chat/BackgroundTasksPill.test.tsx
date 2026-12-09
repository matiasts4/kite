import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n/core';
import type { SubagentRun } from '../../../types';
import {
  BACKGROUND_TASKS_UPDATED_EVENT,
  clearCompletedBackgroundTasks,
  listThreadBackgroundTasks,
  stopBackgroundTask,
  unwatchBackgroundTask,
  type BackgroundTaskItem,
  type BackgroundTasksSnapshot,
} from '../../../lib/ipc/backgroundTasks';
import * as ipcCore from '../../../lib/ipc/core';
import {
  OPEN_RIGHT_DOCK_SUBAGENT_EVENT,
  setActiveSubagentInspection,
  type OpenRightDockSubagentDetail,
} from '../../../lib/subagentNav';
import { BackgroundTasksPill } from './BackgroundTasksPill';

const mockListen = vi.fn();

vi.mock('@tauri-apps/api/event', () => ({
  listen: (...args: unknown[]) => mockListen(...args),
}));

vi.mock('../../../lib/ipc/core', () => ({
  invokeCommand: vi.fn(),
  isTauriEnvironment: vi.fn(() => false),
}));

function makeTask(partial: Partial<BackgroundTaskItem> = {}): BackgroundTaskItem {
  const now = Date.now();
  return {
    id: 'task-1',
    ownerThreadId: 'thread-1',
    targetKind: 'process',
    targetId: 'proc-1',
    title: 'cargo test --bin kite-code',
    status: 'running',
    outlive: true,
    wakePolicy: 'on_each',
    batchGroup: null,
    command: 'cargo test --bin kite-code',
    cwd: '/repo',
    pid: 4242,
    exitCode: null,
    summary: 'Running unit tests',
    outputTail: 'test result: ok. 12 passed',
    startedAtUnixMs: now - 12_000,
    updatedAtUnixMs: now - 1_000,
    finishedAtUnixMs: null,
    subagentId: null,
    ...partial,
  };
}

function makeSubagentRun(partial: Partial<SubagentRun> = {}): SubagentRun {
  const now = Date.now();
  return {
    subagentId: 'sub-1',
    parentThreadId: 'thread-1',
    parentToolCallId: 'call-sub-1',
    role: 'Codebase Explorer',
    typeName: 'research',
    status: 'running',
    childThreadId: 'child-thread-1',
    latestActivity: 'Reading dispatch/policy',
    stepCount: 2,
    items: [],
    startedAtUnixMs: now - 8_000,
    updatedAtUnixMs: now - 1_000,
    completedAtUnixMs: null,
    ...partial,
  };
}

function mockSnapshot(tasks: BackgroundTaskItem[]): BackgroundTasksSnapshot {
  return {
    tasks,
    activeCount: tasks.filter((t) => t.status === 'running' || t.status === 'waiting').length,
    waitingCount: tasks.filter((t) => t.status === 'waiting').length,
  };
}

describe('backgroundTasks IPC wrappers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('calls expected Tauri commands and logs console.warn on errors without throwing', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const invokeMock = vi.mocked(ipcCore.invokeCommand);

    invokeMock.mockResolvedValueOnce(mockSnapshot([makeTask()]));
    const snap = await listThreadBackgroundTasks('thread-1');
    expect(invokeMock).toHaveBeenCalledWith('list_thread_background_tasks', {
      threadId: 'thread-1',
    });
    expect(snap.tasks).toHaveLength(1);
    expect(snap.activeCount).toBe(1);

    invokeMock.mockResolvedValueOnce({ ok: true });
    await expect(stopBackgroundTask('task-1', 'thread-1')).resolves.toEqual({ ok: true });
    expect(invokeMock).toHaveBeenCalledWith('stop_background_task', {
      taskId: 'task-1',
      ownerThreadId: 'thread-1',
    });

    invokeMock.mockResolvedValueOnce({ ok: true });
    await expect(unwatchBackgroundTask('task-1', 'thread-1')).resolves.toEqual({ ok: true });
    expect(invokeMock).toHaveBeenCalledWith('unwatch_background_task', {
      taskId: 'task-1',
      ownerThreadId: 'thread-1',
    });

    invokeMock.mockResolvedValueOnce({ ok: true, cleared: 2 });
    await expect(clearCompletedBackgroundTasks('thread-1')).resolves.toEqual({
      ok: true,
      cleared: 2,
    });
    expect(invokeMock).toHaveBeenCalledWith('clear_completed_background_tasks', {
      ownerThreadId: 'thread-1',
    });

    invokeMock.mockRejectedValueOnce(new Error('ipc offline'));
    const fallbackSnap = await listThreadBackgroundTasks('thread-1');
    expect(fallbackSnap).toEqual({ tasks: [], activeCount: 0, waitingCount: 0 });
    expect(warnSpy).toHaveBeenCalled();

    invokeMock.mockRejectedValueOnce(new Error('stop failed'));
    const stopFail = await stopBackgroundTask('task-1');
    expect(stopFail).toEqual({ ok: false, error: 'stop failed' });

    invokeMock.mockRejectedValueOnce(new Error('unwatch failed'));
    const unwatchFail = await unwatchBackgroundTask('task-1');
    expect(unwatchFail).toEqual({ ok: false, error: 'unwatch failed' });

    invokeMock.mockRejectedValueOnce(new Error('clear failed'));
    const clearFail = await clearCompletedBackgroundTasks('thread-1');
    expect(clearFail).toEqual({ ok: false, error: 'clear failed' });

    warnSpy.mockRestore();
  });
});

describe('BackgroundTasksPill', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAppLocaleForTests('en');
    vi.mocked(ipcCore.isTauriEnvironment).mockReturnValue(false);
    vi.mocked(ipcCore.invokeCommand).mockResolvedValue(mockSnapshot([]));
  });

  afterEach(() => {
    setActiveSubagentInspection(null);
    resetAppLocaleForTests();
  });

  it('skips IPC and renders null for missing or draft thread IDs and empty snapshots', async () => {
    const invokeMock = vi.mocked(ipcCore.invokeCommand);

    const { rerender, container } = render(<BackgroundTasksPill threadId={null} />);
    expect(container.firstChild).toBeNull();

    rerender(<BackgroundTasksPill threadId="draft" />);
    expect(container.firstChild).toBeNull();

    rerender(<BackgroundTasksPill threadId="draft-abc123" />);
    expect(container.firstChild).toBeNull();
    expect(invokeMock).not.toHaveBeenCalled();

    rerender(<BackgroundTasksPill threadId="thread-empty" />);
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('list_thread_background_tasks', {
        threadId: 'thread-empty',
      });
    });
    expect(screen.queryByTestId('background-tasks-pill')).toBeNull();
  });

  it('renders EN/ES pill counts, waiting badge, and dot priority states', async () => {
    const invokeMock = vi.mocked(ipcCore.invokeCommand);
    invokeMock.mockResolvedValue(
      mockSnapshot([
        makeTask({ id: 't1', status: 'running' }),
        makeTask({ id: 't2', status: 'waiting', title: 'Approval needed' }),
      ]),
    );

    await act(async () => {
      render(<BackgroundTasksPill threadId="thread-1" />);
      await Promise.resolve();
      await Promise.resolve();
    });

    const pill = await screen.findByTestId('background-tasks-pill');
    expect(pill).toHaveTextContent('2 background tasks');
    expect(pill).toHaveTextContent('1 waiting');
    expect(pill.querySelector('.bg-tasks-pill__dot--waiting')).not.toBeNull();

    await act(async () => {
      setAppLocale('es');
    });
    expect(pill).toHaveTextContent('2 tareas en segundo plano');
    expect(pill).toHaveTextContent('1 esperando');
  });

  it('renders error dot when only failed tasks exist and done dot when only done tasks exist', async () => {
    const invokeMock = vi.mocked(ipcCore.invokeCommand);
    invokeMock.mockResolvedValueOnce(
      mockSnapshot([makeTask({ id: 't-err', status: 'error', exitCode: 1 })]),
    );

    const { rerender } = render(<BackgroundTasksPill threadId="thread-err" />);
    const errPill = await screen.findByTestId('background-tasks-pill');
    expect(errPill).toHaveTextContent('1 background task');
    expect(errPill.querySelector('.bg-tasks-pill__dot--error')).not.toBeNull();

    invokeMock.mockResolvedValueOnce(
      mockSnapshot([makeTask({ id: 't-done', status: 'done', exitCode: 0 })]),
    );
    rerender(<BackgroundTasksPill threadId="thread-done" />);
    const donePill = await screen.findByTestId('background-tasks-pill');
    expect(donePill.querySelector('.bg-tasks-pill__dot--done')).not.toBeNull();
  });

  it('merges live subagentRuns immediately, dedupes against backend tasks, and ignores stale historical runs', async () => {
    const invokeMock = vi.mocked(ipcCore.invokeCommand);
    let resolvePending!: (val: BackgroundTasksSnapshot) => void;
    invokeMock.mockImplementationOnce(
      () =>
        new Promise<BackgroundTasksSnapshot>((resolve) => {
          resolvePending = resolve;
        }),
    );

    const staleCompletedRun = makeSubagentRun({
      subagentId: 'sub-old',
      childThreadId: 'child-old',
      role: 'Historical Worker',
      status: 'completed',
      startedAtUnixMs: 100,
      updatedAtUnixMs: 200,
      completedAtUnixMs: 200,
    });
    const liveRun = makeSubagentRun({
      subagentId: 'sub-live',
      childThreadId: 'child-live',
      role: 'Live Researcher',
      status: 'running',
    });

    render(
      <BackgroundTasksPill
        threadId="thread-1"
        subagentRuns={[staleCompletedRun, liveRun]}
      />,
    );

    // Appears immediately before IPC resolves, excluding stale completed run
    const pill = screen.getByTestId('background-tasks-pill');
    expect(pill).toHaveTextContent('1 background task');

    // Backend resolves with matching childThreadId -> deduped cleanly
    await act(async () => {
      resolvePending(
        mockSnapshot([
          makeTask({
            id: 'bg-sub-live',
            targetKind: 'subagent',
            targetId: 'child-live',
            subagentId: 'sub-live',
            title: 'Live Researcher',
            status: 'running',
            updatedAtUnixMs: Date.now() + 5_000,
          }),
        ]),
      );
    });

    expect(screen.getByTestId('background-tasks-pill')).toHaveTextContent('1 background task');
  });

  it('opens upward popover via portal, routes thread/teammate/subagent open actions, and toggles process output', async () => {
    const invokeMock = vi.mocked(ipcCore.invokeCommand);
    const selectThreadEvents: unknown[] = [];
    const subagentDockEvents: OpenRightDockSubagentDetail[] = [];

    const onSelectThread = (ev: Event) => {
      selectThreadEvents.push((ev as CustomEvent).detail);
    };
    const onOpenSubagent = (ev: Event) => {
      subagentDockEvents.push((ev as CustomEvent<OpenRightDockSubagentDetail>).detail);
    };
    window.addEventListener('kite:select-thread', onSelectThread);
    window.addEventListener(OPEN_RIGHT_DOCK_SUBAGENT_EVENT, onOpenSubagent);

    try {
      invokeMock.mockResolvedValue(
        mockSnapshot([
          makeTask({
            id: 'bg-thread',
            targetKind: 'thread',
            targetId: 'child-thread-99',
            title: 'Follow-up thread',
            status: 'running',
          }),
          makeTask({
            id: 'bg-team',
            targetKind: 'teammate',
            targetId: 'teammate-thread-77',
            title: 'Backend Teammate',
            status: 'waiting',
          }),
          makeTask({
            id: 'bg-sub',
            targetKind: 'subagent',
            targetId: 'sub-child-55',
            subagentId: 'sub-55',
            title: 'QA Reviewer',
            status: 'running',
          }),
          makeTask({
            id: 'bg-proc',
            targetKind: 'process',
            targetId: 'proc-11',
            title: 'Dev build',
            status: 'error',
            exitCode: 2,
            outputTail: 'error[E0425]: cannot find value',
          }),
        ]),
      );

      render(<BackgroundTasksPill threadId="thread-1" />);
      const pill = await screen.findByTestId('background-tasks-pill');

      fireEvent.click(pill);
      const popover = await screen.findByTestId('background-tasks-popover');
      expect(popover.parentElement).toBe(document.body);
      expect(within(popover).getByText('Exit 2')).toBeInTheDocument();

      // Toggle process output inline without closing popover
      fireEvent.click(screen.getByTestId('background-task-preview-bg-proc'));
      const outputPre = screen.getByTestId('background-task-output-bg-proc');
      expect(outputPre.tagName).toBe('PRE');
      expect(outputPre).toHaveTextContent('error[E0425]: cannot find value');

      // Open thread -> dispatches kite:select-thread and closes popover
      fireEvent.click(screen.getByTestId('background-task-open-bg-thread'));
      expect(selectThreadEvents).toEqual([{ threadId: 'child-thread-99' }]);
      expect(screen.queryByTestId('background-tasks-popover')).toBeNull();

      // Re-open & open teammate -> dispatches kite:select-thread and closes popover
      fireEvent.click(pill);
      await screen.findByTestId('background-tasks-popover');
      fireEvent.click(screen.getByTestId('background-task-open-bg-team'));
      expect(selectThreadEvents).toEqual([
        { threadId: 'child-thread-99' },
        { threadId: 'teammate-thread-77' },
      ]);
      expect(screen.queryByTestId('background-tasks-popover')).toBeNull();

      // Re-open & open subagent -> opens RightDock and closes popover
      fireEvent.click(pill);
      await screen.findByTestId('background-tasks-popover');
      fireEvent.click(screen.getByTestId('background-task-open-bg-sub'));
      expect(subagentDockEvents).toEqual([
        {
          threadId: 'thread-1',
          subagentId: 'sub-55',
          childThreadId: 'sub-child-55',
        },
      ]);
      expect(screen.queryByTestId('background-tasks-popover')).toBeNull();
    } finally {
      window.removeEventListener('kite:select-thread', onSelectThread);
      window.removeEventListener(OPEN_RIGHT_DOCK_SUBAGENT_EVENT, onOpenSubagent);
    }
  });

  it('handles per-row Stop pending state, Unwatch/Dismiss, Clear finished, and Stop all active', async () => {
    const invokeMock = vi.mocked(ipcCore.invokeCommand);
    let currentTasks: BackgroundTaskItem[] = [
      makeTask({ id: 't1', title: 'Task One', status: 'running' }),
      makeTask({ id: 't2', title: 'Task Two', status: 'waiting' }),
      makeTask({ id: 't3', title: 'Task Done', status: 'done', exitCode: 0 }),
    ];

    let resolveStop!: (res: { ok: boolean }) => void;

    invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'list_thread_background_tasks') {
        return mockSnapshot(currentTasks);
      }
      if (cmd === 'stop_background_task') {
        const taskId = String(args?.taskId || '');
        if (taskId === 't1') {
          return new Promise<{ ok: boolean }>((resolve) => {
            resolveStop = resolve;
          });
        }
        currentTasks = currentTasks.map((t) =>
          t.id === taskId ? { ...t, status: 'stopped', finishedAtUnixMs: Date.now() } : t,
        );
        return { ok: true };
      }
      if (cmd === 'unwatch_background_task') {
        const taskId = String(args?.taskId || '');
        currentTasks = currentTasks.filter((t) => t.id !== taskId);
        return { ok: true };
      }
      if (cmd === 'clear_completed_background_tasks') {
        currentTasks = currentTasks.filter(
          (t) => t.status === 'running' || t.status === 'waiting',
        );
        return { ok: true, cleared: 1 };
      }
      return null;
    });

    render(<BackgroundTasksPill threadId="thread-1" />);
    const pill = await screen.findByTestId('background-tasks-pill');
    fireEvent.click(pill);

    // Stop button only on active rows, hidden on done row
    expect(screen.getByTestId('background-task-stop-t1')).toBeInTheDocument();
    expect(screen.getByTestId('background-task-stop-t2')).toBeInTheDocument();
    expect(screen.queryByTestId('background-task-stop-t3')).toBeNull();

    // Active row unwatch tooltip vs finished row dismiss tooltip
    expect(screen.getByTestId('background-task-unwatch-t1')).toHaveAttribute(
      'aria-label',
      'Stop watching (keeps running)',
    );
    expect(screen.getByTestId('background-task-unwatch-t3')).toHaveAttribute(
      'aria-label',
      'Dismiss',
    );

    // Footer "Stop all active" visible when >= 2 active tasks
    expect(screen.getByTestId('background-tasks-stop-all')).toBeInTheDocument();

    // Click Stop on t1 -> enters pending state
    fireEvent.click(screen.getByTestId('background-task-stop-t1'));
    expect(screen.getByTestId('background-task-stop-t1')).toBeDisabled();
    expect(screen.getByTestId('background-task-unwatch-t1')).toBeDisabled();
    expect(screen.getByTestId('background-task-row-t1')).toHaveTextContent('Stopping…');

    await act(async () => {
      currentTasks = currentTasks.map((t) =>
        t.id === 't1' ? { ...t, status: 'stopped', finishedAtUnixMs: Date.now() } : t,
      );
      resolveStop({ ok: true });
    });

    await waitFor(() => {
      expect(screen.queryByTestId('background-task-stop-t1')).toBeNull();
    });
    // Now only 1 active task (t2) remains, so Stop all footer disappears
    expect(screen.queryByTestId('background-tasks-stop-all')).toBeNull();

    // Clear finished removes t1 (stopped) and t3 (done)
    fireEvent.click(screen.getByTestId('background-tasks-clear'));
    await waitFor(() => {
      expect(screen.queryByTestId('background-task-row-t1')).toBeNull();
      expect(screen.queryByTestId('background-task-row-t3')).toBeNull();
      expect(screen.getByTestId('background-task-row-t2')).toBeInTheDocument();
    });

    // Unwatch remaining active task t2 -> pill disappears cleanly
    fireEvent.click(screen.getByTestId('background-task-unwatch-t2'));
    await waitFor(() => {
      expect(screen.queryByTestId('background-tasks-pill')).toBeNull();
    });
  });

  it('triggers Stop all active when 2+ active tasks exist', async () => {
    const invokeMock = vi.mocked(ipcCore.invokeCommand);
    let currentTasks: BackgroundTaskItem[] = [
      makeTask({ id: 'a1', title: 'Worker 1', status: 'running' }),
      makeTask({ id: 'a2', title: 'Worker 2', status: 'waiting' }),
    ];

    invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'list_thread_background_tasks') {
        return mockSnapshot(currentTasks);
      }
      if (cmd === 'stop_background_task') {
        const taskId = String(args?.taskId || '');
        currentTasks = currentTasks.map((t) =>
          t.id === taskId ? { ...t, status: 'stopped' } : t,
        );
        return { ok: true };
      }
      return { ok: true };
    });

    render(<BackgroundTasksPill threadId="thread-1" />);
    fireEvent.click(await screen.findByTestId('background-tasks-pill'));

    const stopAllBtn = await screen.findByTestId('background-tasks-stop-all');
    fireEvent.click(stopAllBtn);

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('stop_background_task', {
        taskId: 'a1',
        ownerThreadId: 'thread-1',
      });
      expect(invokeMock).toHaveBeenCalledWith('stop_background_task', {
        taskId: 'a2',
        ownerThreadId: 'thread-1',
      });
    });

    await waitFor(() => {
      expect(screen.queryByTestId('background-tasks-stop-all')).toBeNull();
    });
  });

  it('closes popover on Escape, outside mousedown/pointerdown, and threadId change', async () => {
    const invokeMock = vi.mocked(ipcCore.invokeCommand);
    invokeMock.mockResolvedValue(mockSnapshot([makeTask({ id: 't1' })]));

    const { rerender } = render(<BackgroundTasksPill threadId="thread-1" />);
    const pill = await screen.findByTestId('background-tasks-pill');

    // Escape closes
    fireEvent.click(pill);
    expect(await screen.findByTestId('background-tasks-popover')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('background-tasks-popover')).toBeNull();

    // Outside mousedown closes
    fireEvent.click(pill);
    expect(await screen.findByTestId('background-tasks-popover')).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId('background-tasks-popover')).toBeNull();

    // threadId change closes and fetches new thread
    fireEvent.click(pill);
    expect(await screen.findByTestId('background-tasks-popover')).toBeInTheDocument();
    rerender(<BackgroundTasksPill threadId="thread-2" />);
    await waitFor(() => {
      expect(screen.queryByTestId('background-tasks-popover')).toBeNull();
      expect(invokeMock).toHaveBeenCalledWith('list_thread_background_tasks', {
        threadId: 'thread-2',
      });
    });
  });

  it('updates on window and Tauri background-tasks-updated events and cleans up listeners', async () => {
    const invokeMock = vi.mocked(ipcCore.invokeCommand);
    vi.mocked(ipcCore.isTauriEnvironment).mockReturnValue(true);
    const unlistenMock = vi.fn();
    let tauriCallback: ((ev: { payload: unknown }) => void) | null = null;
    mockListen.mockImplementation(async (_name: string, cb: (ev: { payload: unknown }) => void) => {
      tauriCallback = cb;
      return unlistenMock;
    });

    invokeMock.mockResolvedValueOnce(mockSnapshot([makeTask({ id: 't1', status: 'running' })]));

    const { unmount } = render(<BackgroundTasksPill threadId="thread-1" />);
    expect(await screen.findByTestId('background-tasks-pill')).toHaveTextContent(
      '1 background task',
    );

    await waitFor(() => {
      expect(mockListen).toHaveBeenCalledWith(
        BACKGROUND_TASKS_UPDATED_EVENT,
        expect.any(Function),
      );
    });

    // Window event carrying snapshot updates immediately
    act(() => {
      window.dispatchEvent(
        new CustomEvent(BACKGROUND_TASKS_UPDATED_EVENT, {
          detail: {
            ownerThreadId: 'thread-1',
            snapshot: mockSnapshot([
              makeTask({ id: 't1', status: 'running' }),
              makeTask({ id: 't2', status: 'waiting' }),
            ]),
          },
        }),
      );
    });
    expect(screen.getByTestId('background-tasks-pill')).toHaveTextContent('2 background tasks');
    expect(screen.getByTestId('background-tasks-pill')).toHaveTextContent('1 waiting');

    // Event for another thread is ignored
    act(() => {
      window.dispatchEvent(
        new CustomEvent(BACKGROUND_TASKS_UPDATED_EVENT, {
          detail: {
            ownerThreadId: 'thread-other',
            snapshot: mockSnapshot([]),
          },
        }),
      );
    });
    expect(screen.getByTestId('background-tasks-pill')).toHaveTextContent('2 background tasks');

    // Tauri event without inline snapshot triggers IPC refresh
    invokeMock.mockResolvedValueOnce(
      mockSnapshot([
        makeTask({ id: 't1', status: 'done' }),
      ]),
    );
    await act(async () => {
      tauriCallback?.({ payload: { ownerThreadId: 'thread-1' } });
    });
    await waitFor(() => {
      expect(screen.getByTestId('background-tasks-pill')).toHaveTextContent('1 background task');
    });

    unmount();
    expect(unlistenMock).toHaveBeenCalledTimes(1);
  });
});
