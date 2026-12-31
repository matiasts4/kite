import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n/core';
import {
  BACKGROUND_TASKS_UPDATED_EVENT,
  clearCompletedBackgroundTasks,
  listThreadBackgroundTasks,
  normalizeBackgroundTasksSnapshot,
  stopBackgroundTask,
  unwatchBackgroundTask,
  type BackgroundTaskItem,
  type BackgroundTasksSnapshot,
} from '../../../lib/ipc/backgroundTasks';
import * as ipcCore from '../../../lib/ipc/core';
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
    title: 'npm run dev',
    status: 'running',
    outlive: true,
    wakePolicy: 'on_each',
    batchGroup: null,
    command: 'npm run dev',
    cwd: '/repo',
    pid: 4242,
    exitCode: null,
    summary: 'Listening on http://localhost:5173',
    outputTail: 'VITE v5 ready in 120 ms',
    startedAtUnixMs: now - 12_000,
    updatedAtUnixMs: now - 1_000,
    finishedAtUnixMs: null,
    subagentId: null,
    ...partial,
  };
}

function mockSnapshot(tasks: BackgroundTaskItem[]): BackgroundTasksSnapshot {
  return normalizeBackgroundTasksSnapshot({ tasks });
}

describe('backgroundTasks IPC wrappers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('calls expected Tauri commands, strips any legacy subagent rows, and logs console.warn on errors without throwing', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const invokeMock = vi.mocked(ipcCore.invokeCommand);

    invokeMock.mockResolvedValueOnce({
      tasks: [
        makeTask(),
        {
          ...makeTask({ id: 'subagent:legacy-1', title: 'Legacy Subagent' }),
          targetKind: 'subagent',
        },
      ],
      activeCount: 2,
      waitingCount: 0,
    });
    const snap = await listThreadBackgroundTasks('thread-1');
    expect(invokeMock).toHaveBeenCalledWith('list_thread_background_tasks', {
      threadId: 'thread-1',
    });
    expect(snap.tasks).toHaveLength(1);
    expect(snap.tasks[0].id).toBe('task-1');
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
        makeTask({ id: 't2', status: 'waiting', targetKind: 'thread', title: 'Approval needed' }),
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
    // Minimal trigger: omits inline task title preview and elapsed clock on the pill itself
    expect(pill.querySelector('.bg-tasks-pill__lead')).toBeNull();
    expect(pill.querySelector('.bg-tasks-pill__clock')).toBeNull();
    expect(pill.textContent).not.toContain('npm run dev');

    await act(async () => {
      setAppLocale('es');
    });
    expect(pill).toHaveTextContent('2 tareas en segundo plano');
    expect(pill).toHaveTextContent('1 esperando');
  });

  it('hides finished, failed, and stopped tasks completely (live-only pill, never history)', async () => {
    const invokeMock = vi.mocked(ipcCore.invokeCommand);
    invokeMock.mockResolvedValueOnce(
      mockSnapshot([
        makeTask({ id: 't-err', status: 'error', exitCode: 1 }),
        makeTask({ id: 't-done', status: 'done', exitCode: 0 }),
        makeTask({ id: 't-stop', status: 'stopped', exitCode: 0 }),
      ]),
    );

    render(<BackgroundTasksPill threadId="thread-terminal-only" />);
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('list_thread_background_tasks', {
        threadId: 'thread-terminal-only',
      });
    });
    expect(screen.queryByTestId('background-tasks-pill')).toBeNull();

    // Even if a live event includes terminal rows alongside a running task,
    // only the live task appears and no history/clear UI is rendered.
    act(() => {
      window.dispatchEvent(
        new CustomEvent(BACKGROUND_TASKS_UPDATED_EVENT, {
          detail: {
            ownerThreadId: 'thread-terminal-only',
            snapshot: mockSnapshot([
              makeTask({ id: 't-live', ownerThreadId: 'thread-terminal-only', status: 'running', title: 'Live Dev Server' }),
              makeTask({ id: 't-done-2', ownerThreadId: 'thread-terminal-only', status: 'done', exitCode: 0, title: 'Finished Build' }),
              makeTask({ id: 't-err-2', ownerThreadId: 'thread-terminal-only', status: 'error', exitCode: 2, title: 'Failed Check' }),
              makeTask({ id: 't-stop-2', ownerThreadId: 'thread-terminal-only', status: 'stopped', exitCode: 0, title: 'Stopped Script' }),
            ]),
          },
        }),
      );
    });

    const pill = await screen.findByTestId('background-tasks-pill');
    expect(pill).toHaveTextContent('1 background task');
    fireEvent.click(pill);

    const popover = await screen.findByTestId('background-tasks-popover');
    expect(within(popover).getByTestId('background-task-row-t-live')).toBeInTheDocument();
    expect(within(popover).queryByTestId('background-task-row-t-done-2')).toBeNull();
    expect(within(popover).queryByTestId('background-task-row-t-err-2')).toBeNull();
    expect(within(popover).queryByTestId('background-task-row-t-stop-2')).toBeNull();
    expect(within(popover).queryByTestId('background-tasks-clear')).toBeNull();

    await act(async () => {
      setAppLocale('es');
    });
    expect(pill).toHaveTextContent('1 tarea en segundo plano');
  });

  it('never renders subagents even if an unexpected payload includes targetKind="subagent"', async () => {
    const invokeMock = vi.mocked(ipcCore.invokeCommand);
    invokeMock.mockResolvedValueOnce({
      tasks: [
        {
          ...makeTask({ id: 'subagent:s1', title: 'Codebase Explorer', status: 'running' }),
          targetKind: 'subagent',
        },
        {
          ...makeTask({ id: 'subagent:s2', title: 'Finished Subagent', status: 'done' }),
          targetKind: 'subagent',
        },
      ],
      activeCount: 1,
      waitingCount: 0,
    });

    render(<BackgroundTasksPill threadId="thread-sub-only" />);
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('list_thread_background_tasks', {
        threadId: 'thread-sub-only',
      });
    });
    expect(screen.queryByTestId('background-tasks-pill')).toBeNull();

    // Also verify live event payload carrying a subagent is ignored
    act(() => {
      window.dispatchEvent(
        new CustomEvent(BACKGROUND_TASKS_UPDATED_EVENT, {
          detail: {
            ownerThreadId: 'thread-sub-only',
            tasks: [
              {
                ...makeTask({ id: 'subagent:s3', title: 'Swarm Worker', status: 'running' }),
                targetKind: 'subagent',
              },
            ],
          },
        }),
      );
    });
    expect(screen.queryByTestId('background-tasks-pill')).toBeNull();
  });

  it('opens upward popover via portal, routes thread/teammate open actions, and toggles process output', async () => {
    const invokeMock = vi.mocked(ipcCore.invokeCommand);
    const selectThreadEvents: unknown[] = [];

    const onSelectThread = (ev: Event) => {
      selectThreadEvents.push((ev as CustomEvent).detail);
    };
    window.addEventListener('kite:select-thread', onSelectThread);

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
            id: 'bg-proc',
            targetKind: 'process',
            targetId: 'proc-11',
            title: 'Dev server',
            status: 'running',
            outputTail: 'VITE ready on http://localhost:5173',
          }),
        ]),
      );

      render(<BackgroundTasksPill threadId="thread-1" />);
      const pill = await screen.findByTestId('background-tasks-pill');

      fireEvent.click(pill);
      const popover = await screen.findByTestId('background-tasks-popover');
      expect(popover.parentElement).toBe(document.body);

      // Toggle process output inline without closing popover
      fireEvent.click(screen.getByTestId('background-task-preview-bg-proc'));
      const outputPre = screen.getByTestId('background-task-output-bg-proc');
      expect(outputPre.tagName).toBe('PRE');
      expect(outputPre).toHaveTextContent('VITE ready on http://localhost:5173');

      // Open thread -> dispatches kite:select-thread and closes popover
      fireEvent.click(screen.getByTestId('background-task-open-bg-thread'));
      expect(selectThreadEvents).toEqual([{ threadId: 'child-thread-99' }]);
      expect(screen.queryByTestId('background-tasks-popover')).toBeNull();

      // Re-open & open teammate -> dispatches kite:select-thread with preferAgentMode and closes popover
      fireEvent.click(pill);
      await screen.findByTestId('background-tasks-popover');
      fireEvent.click(screen.getByTestId('background-task-open-bg-team'));
      expect(selectThreadEvents).toEqual([
        { threadId: 'child-thread-99' },
        { threadId: 'teammate-thread-77', preferAgentMode: true },
      ]);
      expect(screen.queryByTestId('background-tasks-popover')).toBeNull();
    } finally {
      window.removeEventListener('kite:select-thread', onSelectThread);
    }
  });

  it('prevents silently unwatching an active hidden process, removes stopped tasks immediately, and supports Unwatch on non-process tasks', async () => {
    const invokeMock = vi.mocked(ipcCore.invokeCommand);
    let currentTasks: BackgroundTaskItem[] = [
      makeTask({ id: 'p1', targetKind: 'process', title: 'Vite Dev Server', status: 'running' }),
      makeTask({ id: 't2', targetKind: 'thread', targetId: 'child-2', title: 'Watched Thread', status: 'waiting' }),
      makeTask({ id: 'p3', targetKind: 'process', title: 'Build Done', status: 'done', exitCode: 0 }),
    ];

    let resolveStop!: (res: { ok: boolean }) => void;

    invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'list_thread_background_tasks') {
        return mockSnapshot(currentTasks);
      }
      if (cmd === 'stop_background_task') {
        const taskId = String(args?.taskId || '');
        if (taskId === 'p1') {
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
      return null;
    });

    render(<BackgroundTasksPill threadId="thread-1" />);
    const pill = await screen.findByTestId('background-tasks-pill');
    expect(pill).toHaveTextContent('2 background tasks');
    fireEvent.click(pill);

    // Active hidden process exposes Stop, NOT Unwatch (never leaks an orphan hidden process)
    expect(screen.getByTestId('background-task-stop-p1')).toBeInTheDocument();
    expect(screen.queryByTestId('background-task-unwatch-p1')).toBeNull();

    // Active thread watch exposes both Stop and Unwatch
    expect(screen.getByTestId('background-task-stop-t2')).toBeInTheDocument();
    expect(screen.getByTestId('background-task-unwatch-t2')).toHaveAttribute(
      'aria-label',
      'Stop watching (keeps running)',
    );

    // Finished process is never rendered in live-only popover and Clear button is absent
    expect(screen.queryByTestId('background-task-row-p3')).toBeNull();
    expect(screen.queryByTestId('background-tasks-clear')).toBeNull();

    // Footer "Stop all active" visible when >= 2 active tasks
    expect(screen.getByTestId('background-tasks-stop-all')).toBeInTheDocument();

    // Click Stop on p1 -> enters pending state
    fireEvent.click(screen.getByTestId('background-task-stop-p1'));
    expect(screen.getByTestId('background-task-stop-p1')).toBeDisabled();
    expect(screen.getByTestId('background-task-row-p1')).toHaveTextContent('Stopping…');

    await act(async () => {
      currentTasks = currentTasks.map((t) =>
        t.id === 'p1' ? { ...t, status: 'stopped', finishedAtUnixMs: Date.now() } : t,
      );
      resolveStop({ ok: true });
    });

    // Stopped task leaves the live-only popover immediately
    await waitFor(() => {
      expect(screen.queryByTestId('background-task-row-p1')).toBeNull();
      expect(screen.getByTestId('background-task-row-t2')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('background-tasks-stop-all')).toBeNull();

    // Unwatch remaining active thread task t2 -> pill disappears cleanly
    fireEvent.click(screen.getByTestId('background-task-unwatch-t2'));
    await waitFor(() => {
      expect(screen.queryByTestId('background-tasks-pill')).toBeNull();
    });
  });

  it('surfaces inline error alert instead of failing silently when stop IPC fails', async () => {
    const invokeMock = vi.mocked(ipcCore.invokeCommand);
    const task = makeTask({ id: 't-fail', status: 'running' });
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_thread_background_tasks') return mockSnapshot([task]);
      if (cmd === 'stop_background_task') return { ok: false, error: 'SQLite database locked' };
      return { ok: true };
    });

    render(<BackgroundTasksPill threadId="thread-1" />);
    fireEvent.click(await screen.findByTestId('background-tasks-pill'));
    fireEvent.click(screen.getByTestId('background-task-stop-t-fail'));

    const alert = await screen.findByTestId('background-tasks-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('SQLite database locked');
    expect(screen.getByTestId('background-task-row-t-fail')).toBeInTheDocument();
  });

  it('triggers Stop all active when 2+ active tasks exist and hides pill once stopped', async () => {
    const invokeMock = vi.mocked(ipcCore.invokeCommand);
    let currentTasks: BackgroundTaskItem[] = [
      makeTask({ id: 'a1', title: 'Server 1', status: 'running' }),
      makeTask({ id: 'a2', targetKind: 'thread', title: 'Worker 2', status: 'waiting' }),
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
      expect(screen.queryByTestId('background-tasks-pill')).toBeNull();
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
              makeTask({ id: 't2', targetKind: 'thread', status: 'waiting' }),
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

    // Tauri event without inline snapshot triggers IPC refresh (including `thread:` prefix normalization)
    invokeMock.mockResolvedValueOnce(
      mockSnapshot([
        makeTask({ id: 't1', status: 'done' }),
      ]),
    );
    await act(async () => {
      tauriCallback?.({ payload: { ownerThreadId: 'thread:thread-1' } });
    });
    await waitFor(() => {
      expect(screen.queryByTestId('background-tasks-pill')).toBeNull();
    });

    unmount();
    expect(unlistenMock).toHaveBeenCalledTimes(1);
  });

  it('refreshes immediately on running preview expand, polls every 2000ms while open & running, and cleans up on collapse or settle', async () => {
    vi.useFakeTimers();
    try {
      const invokeMock = vi.mocked(ipcCore.invokeCommand);
      let currentStatus: BackgroundTaskItem['status'] = 'running';
      let currentOutput = 'line 1: starting';

      invokeMock.mockImplementation(async (cmd: string) => {
        if (cmd === 'list_thread_background_tasks') {
          return mockSnapshot([
            makeTask({
              id: 'proc-live',
              ownerThreadId: 'thread-live',
              targetKind: 'process',
              targetId: 'proc-live',
              status: currentStatus,
              outputTail: currentOutput,
            }),
          ]);
        }
        return null;
      });

      render(<BackgroundTasksPill threadId="thread-live" />);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const listCallCount = () =>
        invokeMock.mock.calls.filter(([cmd]) => cmd === 'list_thread_background_tasks').length;

      expect(listCallCount()).toBe(1);

      const pill = screen.getByTestId('background-tasks-pill');
      fireEvent.click(pill);
      await act(async () => {
        await Promise.resolve();
      });

      // Open without expanded preview -> does not poll
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      expect(listCallCount()).toBe(1);

      // Expand preview -> triggers immediate refresh
      currentOutput = 'line 2: running step';
      fireEvent.click(screen.getByTestId('background-task-preview-proc-live'));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(listCallCount()).toBe(2);
      expect(screen.getByTestId('background-task-output-proc-live')).toHaveTextContent(
        'line 2: running step',
      );

      // 2000ms interval refreshes live output while open & running
      currentOutput = 'line 3: almost done';
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
        await Promise.resolve();
      });
      expect(listCallCount()).toBe(3);
      expect(screen.getByTestId('background-task-output-proc-live')).toHaveTextContent(
        'line 3: almost done',
      );

      // Collapse preview -> does not trigger extra immediate refresh and stops interval
      fireEvent.click(screen.getByTestId('background-task-preview-proc-live'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      expect(listCallCount()).toBe(3);

      // Re-expand and let task settle to done -> stops interval after settling
      fireEvent.click(screen.getByTestId('background-task-preview-proc-live'));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(listCallCount()).toBe(4);

      currentStatus = 'done';
      currentOutput = 'line 4: finished ok';
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
        await Promise.resolve();
      });
      expect(listCallCount()).toBe(5);
      expect(screen.queryByTestId('background-tasks-pill')).toBeNull();
      expect(screen.queryByTestId('background-tasks-popover')).toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      expect(listCallCount()).toBe(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders provider_task as read-only monitor with preview and immediate dismiss (zero prompt Stop)', async () => {
    setAppLocale('es');
    const invokeMock = vi.mocked(ipcCore.invokeCommand);
    const taskId = 'provider:antigravity:thread-1:conv-1/task-9';
    const task = makeTask({
      id: taskId,
      ownerThreadId: 'thread-1',
      targetKind: 'provider_task',
      targetId: 'conv-1/task-9',
      title: 'Start Vite server',
      status: 'running',
      stopRequested: false,
      outputTail: 'ready in 200ms',
    });

    invokeMock.mockImplementation(async (cmd) => {
      if (cmd === 'list_thread_background_tasks') {
        return mockSnapshot([task]);
      }
      if (cmd === 'unwatch_background_task') {
        return { ok: true };
      }
      return null;
    });

    render(<BackgroundTasksPill threadId="thread-1" />);
    await waitFor(() => {
      expect(screen.getByTestId('background-tasks-pill')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('background-tasks-pill'));
    const row = screen.getByTestId(`background-task-row-${taskId}`);
    expect(within(row).getByText('Tarea')).toBeInTheDocument();
    expect(screen.getByTestId(`background-task-preview-${taskId}`)).toBeInTheDocument();
    // Option A: no Stop button for provider-owned tasks (never sends a chat prompt).
    expect(screen.queryByTestId(`background-task-stop-${taskId}`)).not.toBeInTheDocument();
    // Immediate Dismiss is available and explains that the provider task keeps running.
    const dismissBtn = screen.getByTestId(`background-task-unwatch-${taskId}`);
    expect(dismissBtn).toHaveAttribute('aria-label', 'Ocultar (sigue corriendo en el proveedor)');

    fireEvent.click(dismissBtn);
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('unwatch_background_task', {
        taskId,
        ownerThreadId: 'thread-1',
      });
    });
    expect(invokeMock).not.toHaveBeenCalledWith('stop_background_task', expect.anything());
  });

  it('isolates pill rows and live event snapshots strictly to the active thread and excludes provider_task from Stop All', async () => {
    const invokeMock = vi.mocked(ipcCore.invokeCommand);
    const ownProcess = makeTask({
      id: 'proc-own',
      ownerThreadId: 'thread-1',
      targetKind: 'process',
      title: 'Own dev server',
      status: 'running',
    });
    const ownProvider = makeTask({
      id: 'provider:antigravity:thread-1:conv-1/task-2',
      ownerThreadId: 'thread-1',
      targetKind: 'provider_task',
      targetId: 'conv-1/task-2',
      title: 'Own provider task',
      status: 'running',
    });
    const foreignTask = makeTask({
      id: 'proc-foreign',
      ownerThreadId: 'thread-other',
      targetKind: 'process',
      title: 'Foreign thread server',
      status: 'running',
    });

    invokeMock.mockImplementation(async (cmd) => {
      if (cmd === 'list_thread_background_tasks') {
        return mockSnapshot([ownProcess, ownProvider, foreignTask]);
      }
      return { ok: true };
    });

    render(<BackgroundTasksPill threadId="thread-1" />);
    await waitFor(() => {
      expect(screen.getByTestId('background-tasks-pill')).toHaveTextContent('2 background tasks');
    });

    fireEvent.click(screen.getByTestId('background-tasks-pill'));
    expect(screen.getByText('Own dev server')).toBeInTheDocument();
    expect(screen.getByText('Own provider task')).toBeInTheDocument();
    expect(screen.queryByText('Foreign thread server')).not.toBeInTheDocument();
    // Only 1 directly stoppable task exists (ownProcess), so Stop All is hidden.
    expect(screen.queryByTestId('background-tasks-stop-all')).not.toBeInTheDocument();

    // Unscoped snapshot event without ownerThreadId must NOT inject foreign tasks; it triggers a scoped refresh instead.
    const callsBefore = invokeMock.mock.calls.filter(
      ([cmd]) => cmd === 'list_thread_background_tasks',
    ).length;
    act(() => {
      window.dispatchEvent(
        new CustomEvent(BACKGROUND_TASKS_UPDATED_EVENT, {
          detail: {
            snapshot: mockSnapshot([foreignTask]),
          },
        }),
      );
    });
    await waitFor(() => {
      const callsAfter = invokeMock.mock.calls.filter(
        ([cmd]) => cmd === 'list_thread_background_tasks',
      ).length;
      expect(callsAfter).toBeGreaterThan(callsBefore);
    });
    expect(screen.queryByText('Foreign thread server')).not.toBeInTheDocument();
  });
});
