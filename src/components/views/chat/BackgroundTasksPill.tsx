import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './styles/background-tasks-pill.css';
import { isTauriEnvironment } from '../../../lib/ipc/core';
import {
  BACKGROUND_TASKS_UPDATED_EVENT,
  clearCompletedBackgroundTasks,
  listThreadBackgroundTasks,
  normalizeBackgroundTasksSnapshot,
  stopBackgroundTask,
  unwatchBackgroundTask,
  type BackgroundTaskItem,
  type BackgroundTaskKind,
  type BackgroundTaskStatus,
  type BackgroundTasksSnapshot,
} from '../../../lib/ipc/backgroundTasks';
import { useMessages } from '../../../lib/i18n/react';
import {
  backgroundTasksMessages,
  type BackgroundTasksMessageKey,
} from '../../../lib/i18n/messages/backgroundTasks';
import { openSubagentInRightDock } from '../../../lib/subagentNav';
import { isEphemeralDraftId } from '../../../lib/ephemeralDraft';
import type { SubagentRun } from '../../../types';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  EyeIcon,
  SpinnerIcon,
  StopIcon,
} from './ChatIcons';
import { LiveElapsedClock } from './LiveElapsedClock';
import { dedupeSubagentRuns, isSuppressedNoiseRun } from './subagentRunHelpers';
import {
  anchoredPopoverPositionStyle,
  getAnchoredPopoverCoords,
  type PopoverCoords,
} from './composer/anchoredPosition';
import { composerMenuStyle } from './composer/composerMenu';

export interface BackgroundTasksPillProps {
  threadId: string | null | undefined;
  subagentRuns?: SubagentRun[] | null;
  className?: string;
}

interface BackgroundTasksUpdatedPayload {
  ownerThreadId?: string;
  threadId?: string;
  snapshot?: Partial<BackgroundTasksSnapshot>;
  tasks?: BackgroundTaskItem[];
  activeCount?: number;
  waitingCount?: number;
}

const POPOVER_WIDTH = 336;
const POPOVER_HEIGHT = 272;
const RECENT_SUBAGENT_WINDOW_MS = 10 * 60 * 1000;
const EMPTY_SNAPSHOT: BackgroundTasksSnapshot = { tasks: [], activeCount: 0, waitingCount: 0 };

const KIND_LABEL_KEY: Record<BackgroundTaskKind, BackgroundTasksMessageKey> = { thread: 'kindThread', subagent: 'kindSubagent', teammate: 'kindTeammate', process: 'kindProcess', terminal: 'kindTerminal' };
const STATUS_LABEL_KEY: Record<BackgroundTaskStatus, BackgroundTasksMessageKey> = { running: 'statusRunning', waiting: 'statusWaiting', done: 'statusDone', error: 'statusError', stopped: 'statusStopped' };
const STATUS_WEIGHT: Record<BackgroundTaskStatus, number> = { waiting: 0, running: 1, error: 2, stopped: 3, done: 4 };
const isActiveStatus = (s: BackgroundTaskStatus) => s === 'running' || s === 'waiting';
const isFinishedStatus = (s: BackgroundTaskStatus) => s === 'done' || s === 'error' || s === 'stopped';
const shouldSkipThread = (id: string | null | undefined) => !id || id === 'draft' || isEphemeralDraftId(id);

function mapSubagentStatus(raw?: string | null): BackgroundTaskStatus {
  const s = (raw ?? '').trim().toLowerCase();
  if (s === 'waiting' || s === 'needsinput' || s === 'blocked') return 'waiting';
  if (s === 'failed' || s === 'error') return 'error';
  if (s === 'killed' || s === 'cancelled' || s === 'canceled' || s === 'stopped') return 'stopped';
  if (s === 'completed' || s === 'done' || s === 'ok') return 'done';
  return 'running';
}

function taskMatchesRun(task: BackgroundTaskItem, run: SubagentRun): boolean {
  return Boolean(
    (run.childThreadId && task.targetId === run.childThreadId) ||
      (task.subagentId && task.subagentId === run.subagentId) ||
      task.id === run.subagentId ||
      task.targetId === run.subagentId,
  );
}

function mergeTasksWithSubagentRuns(
  backendTasks: BackgroundTaskItem[],
  subagentRuns: SubagentRun[] | null | undefined,
  threadId: string,
  dismissedIds: Set<string>,
  nowMs: number,
): BackgroundTaskItem[] {
  const dedupedRuns = dedupeSubagentRuns(subagentRuns).filter(
    (run, _idx, all) => !isSuppressedNoiseRun(run, all),
  );
  const merged = backendTasks.map((task) => {
    const run = dedupedRuns.find((item) => taskMatchesRun(task, item));
    if (!run || run.updatedAtUnixMs <= task.updatedAtUnixMs) return task;
    return {
      ...task,
      status: mapSubagentStatus(run.status),
      summary: task.summary || run.latestActivity || null,
      updatedAtUnixMs: run.updatedAtUnixMs,
      finishedAtUnixMs: task.finishedAtUnixMs ?? run.completedAtUnixMs ?? null,
    };
  });

  for (const run of dedupedRuns) {
    if (merged.some((task) => taskMatchesRun(task, run))) continue;
    if (dismissedIds.has(run.subagentId) || (run.childThreadId && dismissedIds.has(run.childThreadId))) {
      continue;
    }
    const status = mapSubagentStatus(run.status);
    const recencyTs = run.completedAtUnixMs ?? run.updatedAtUnixMs ?? run.startedAtUnixMs ?? 0;
    const recent = recencyTs > 0 && nowMs - recencyTs <= RECENT_SUBAGENT_WINDOW_MS;
    if (!isActiveStatus(status) && !recent) continue;
    merged.push({
      id: run.subagentId,
      ownerThreadId: threadId || run.parentThreadId,
      targetKind: 'subagent',
      targetId: run.childThreadId || run.subagentId,
      title: (run.role || run.typeName || run.swarmMemberName || 'Subagent').trim(),
      status,
      outlive: false,
      wakePolicy: 'on_each',
      summary: run.latestActivity ?? null,
      startedAtUnixMs: run.startedAtUnixMs,
      updatedAtUnixMs: run.updatedAtUnixMs,
      finishedAtUnixMs: run.completedAtUnixMs ?? null,
      subagentId: run.subagentId,
    });
  }

  return merged.sort((a, b) => {
    const diff = STATUS_WEIGHT[a.status] - STATUS_WEIGHT[b.status];
    return diff !== 0 ? diff : (b.updatedAtUnixMs || b.startedAtUnixMs) - (a.updatedAtUnixMs || a.startedAtUnixMs);
  });
}

/** Compact composer pill + upward popover listing active/recent background tasks. */
export const BackgroundTasksPill: React.FC<BackgroundTasksPillProps> = ({
  threadId,
  subagentRuns,
  className = '',
}) => {
  const { t } = useMessages(backgroundTasksMessages);
  const [snapshot, setSnapshot] = useState<BackgroundTasksSnapshot>(EMPTY_SNAPSHOT);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<PopoverCoords | null>(null);
  const [pendingById, setPendingById] = useState<Record<string, 'stopping' | 'unwatching'>>({});
  const [expandedOutputIds, setExpandedOutputIds] = useState<Record<string, boolean>>({});
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(() => new Set());
  const [clearingFinished, setClearingFinished] = useState(false);
  const [stoppingAll, setStoppingAll] = useState(false);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  const activeThreadIdRef = useRef<string | null | undefined>(threadId);
  activeThreadIdRef.current = threadId;

  const isSkipThread = shouldSkipThread(threadId);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshTasks = useCallback(async () => {
    const targetId = activeThreadIdRef.current;
    if (!targetId || shouldSkipThread(targetId)) return;
    const next = await listThreadBackgroundTasks(targetId);
    if (!mountedRef.current || activeThreadIdRef.current !== targetId) return;
    setSnapshot(next);
  }, []);

  useEffect(() => {
    setOpen(false);
    setCoords(null);
    setPendingById({});
    setExpandedOutputIds({});
    setDismissedIds(new Set());
    setClearingFinished(false);
    setStoppingAll(false);
    setSnapshot(EMPTY_SNAPSHOT);
    if (!isSkipThread) void refreshTasks();
  }, [threadId, isSkipThread, refreshTasks]);

  useEffect(() => {
    if (isSkipThread || !threadId) return;
    let cancelled = false;
    let unlistenTauri: (() => void) | null = null;

    const handlePayload = (payload: BackgroundTasksUpdatedPayload | null | undefined) => {
      if (cancelled || !mountedRef.current) return;
      const target = payload?.ownerThreadId ?? payload?.threadId;
      if (target && target !== threadId) return;
      if (payload?.snapshot && Array.isArray(payload.snapshot.tasks)) {
        setSnapshot(normalizeBackgroundTasksSnapshot(payload.snapshot));
        return;
      }
      if (Array.isArray(payload?.tasks)) {
        setSnapshot(normalizeBackgroundTasksSnapshot(payload));
        return;
      }
      void refreshTasks();
    };

    const onWindowEvent = (ev: Event) => {
      handlePayload((ev as CustomEvent<BackgroundTasksUpdatedPayload | undefined>).detail);
    };
    window.addEventListener(BACKGROUND_TASKS_UPDATED_EVENT, onWindowEvent);

    if (isTauriEnvironment()) {
      void import('@tauri-apps/api/event')
        .then(async ({ listen }) => {
          const stop = await listen<BackgroundTasksUpdatedPayload>(
            BACKGROUND_TASKS_UPDATED_EVENT,
            (event) => handlePayload(event.payload),
          );
          if (cancelled) stop();
          else unlistenTauri = stop;
        })
        .catch((err) => {
          console.warn('[BackgroundTasksPill] Failed to subscribe to Tauri event:', err);
        });
    }

    return () => {
      cancelled = true;
      window.removeEventListener(BACKGROUND_TASKS_UPDATED_EVENT, onWindowEvent);
      unlistenTauri?.();
    };
  }, [threadId, isSkipThread, refreshTasks]);

  const mergedTasks = useMemo(() => {
    if (isSkipThread || !threadId) return [];
    return mergeTasksWithSubagentRuns(snapshot.tasks, subagentRuns, threadId, dismissedIds, Date.now());
  }, [isSkipThread, threadId, snapshot.tasks, subagentRuns, dismissedIds]);

  const activeTasks = useMemo(() => mergedTasks.filter((t) => isActiveStatus(t.status)), [mergedTasks]);
  const waitingCount = useMemo(() => mergedTasks.filter((t) => t.status === 'waiting').length, [mergedTasks]);
  const activeCount = activeTasks.length;
  const hasError = useMemo(() => mergedTasks.some((t) => t.status === 'error'), [mergedTasks]);
  const hasFinishedTasks = useMemo(() => mergedTasks.some((t) => isFinishedStatus(t.status)), [mergedTasks]);

  useEffect(() => {
    if (mergedTasks.length === 0 && open) setOpen(false);
  }, [mergedTasks.length, open]);

  const updatePosition = useCallback(() => {
    if (!triggerRef.current) return;
    setCoords(getAnchoredPopoverCoords(triggerRef.current, POPOVER_WIDTH, POPOVER_HEIGHT, 8, 'top'));
  }, []);

  useLayoutEffect(() => {
    if (open) updatePosition();
    else setCoords(null);
  }, [open, updatePosition, mergedTasks.length]);

  useEffect(() => {
    if (!open) return;
    const handleOutsidePointer = (e: MouseEvent | PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (
        triggerRef.current &&
        !triggerRef.current.contains(target) &&
        popoverRef.current &&
        !popoverRef.current.contains(target)
      ) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', handleOutsidePointer);
    document.addEventListener('mousedown', handleOutsidePointer);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', updatePosition);
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointer);
      document.removeEventListener('mousedown', handleOutsidePointer);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', updatePosition);
    };
  }, [open, updatePosition]);

  const clearPendingId = (id: string) => {
    setPendingById((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const handleOpenTask = (task: BackgroundTaskItem) => {
    if (task.targetKind === 'thread' || task.targetKind === 'teammate') {
      window.dispatchEvent(new CustomEvent('kite:select-thread', { detail: { threadId: task.targetId } }));
      setOpen(false);
    } else if (task.targetKind === 'subagent') {
      openSubagentInRightDock({
        threadId: task.ownerThreadId,
        subagentId: task.subagentId || task.targetId,
        childThreadId: task.targetId,
      });
      setOpen(false);
    }
  };

  const handleStopTask = async (task: BackgroundTaskItem) => {
    if (pendingById[task.id]) return;
    setPendingById((prev) => ({ ...prev, [task.id]: 'stopping' }));
    try {
      const res = await stopBackgroundTask(task.id, task.ownerThreadId);
      if (res.ok && mountedRef.current) {
        setSnapshot((prev) => ({
          ...prev,
          tasks: prev.tasks.map((item) =>
            item.id === task.id
              ? { ...item, status: 'stopped', finishedAtUnixMs: item.finishedAtUnixMs ?? Date.now() }
              : item,
          ),
        }));
      }
      await refreshTasks();
    } finally {
      if (mountedRef.current) clearPendingId(task.id);
    }
  };

  const handleUnwatchTask = async (task: BackgroundTaskItem) => {
    if (pendingById[task.id]) return;
    setPendingById((prev) => ({ ...prev, [task.id]: 'unwatching' }));
    try {
      const res = await unwatchBackgroundTask(task.id, task.ownerThreadId);
      const isSynthetic = !snapshot.tasks.some((item) => item.id === task.id);
      if (mountedRef.current && (res.ok || isSynthetic)) {
        setDismissedIds((prev) => {
          const next = new Set(prev);
          next.add(task.id);
          if (task.subagentId) next.add(task.subagentId);
          if (task.targetId) next.add(task.targetId);
          return next;
        });
        setSnapshot((prev) =>
          normalizeBackgroundTasksSnapshot({ tasks: prev.tasks.filter((i) => i.id !== task.id) }),
        );
      }
      await refreshTasks();
    } finally {
      if (mountedRef.current) clearPendingId(task.id);
    }
  };

  const handleClearFinished = async () => {
    if (!threadId || clearingFinished) return;
    setClearingFinished(true);
    try {
      const res = await clearCompletedBackgroundTasks(threadId);
      if (mountedRef.current) {
        const finishedSyntheticIds = mergedTasks
          .filter((item) => isFinishedStatus(item.status) && !snapshot.tasks.some((b) => b.id === item.id))
          .flatMap((item) => [item.id, item.subagentId, item.targetId].filter(Boolean) as string[]);
        if (finishedSyntheticIds.length > 0) {
          setDismissedIds((prev) => new Set([...prev, ...finishedSyntheticIds]));
        }
        if (res.ok) {
          setSnapshot((prev) =>
            normalizeBackgroundTasksSnapshot({ tasks: prev.tasks.filter((i) => !isFinishedStatus(i.status)) }),
          );
        }
      }
      await refreshTasks();
    } finally {
      if (mountedRef.current) setClearingFinished(false);
    }
  };

  const handleStopAllActive = async () => {
    if (stoppingAll || activeTasks.length < 2) return;
    setStoppingAll(true);
    setPendingById((prev) => {
      const next = { ...prev };
      for (const task of activeTasks) next[task.id] = 'stopping';
      return next;
    });
    try {
      await Promise.allSettled(activeTasks.map((task) => stopBackgroundTask(task.id, task.ownerThreadId)));
      await refreshTasks();
    } finally {
      if (mountedRef.current) {
        for (const task of activeTasks) clearPendingId(task.id);
        setStoppingAll(false);
      }
    }
  };

  if (mergedTasks.length === 0) return null;

  const displayCount = activeCount > 0 ? activeCount : mergedTasks.length;
  const dotVariant =
    waitingCount > 0 ? 'waiting' : activeCount > 0 ? 'running' : hasError ? 'error' : 'done';

  return (
    <div className={className ? `bg-tasks-strip ${className}` : 'bg-tasks-strip'}>
      <button
        ref={triggerRef}
        type="button"
        className={`bg-tasks-pill${open ? ' bg-tasks-pill--open' : ''}`}
        data-testid="background-tasks-pill"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={t('ariaToggleLabel')}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className={`bg-tasks-pill__dot bg-tasks-pill__dot--${dotVariant}`} aria-hidden="true" />
        <span className="bg-tasks-pill__label">
          {t(displayCount === 1 ? 'pillOne' : 'pillMany', { count: displayCount })}
        </span>
        {waitingCount > 0 && (
          <span className="bg-tasks-pill__waiting">{t('waitingBadge', { waiting: waitingCount })}</span>
        )}
        <ChevronDownIcon
          size={11}
          className={`bg-tasks-pill__chevron${open ? ' bg-tasks-pill__chevron--open' : ''}`}
        />
      </button>

      {open &&
        coords &&
        createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label={t('ariaRegionLabel')}
            data-testid="background-tasks-popover"
            className="kite-floating-card bg-tasks-popover"
            style={composerMenuStyle(anchoredPopoverPositionStyle(coords))}
          >
            <div className="bg-tasks-popover__header">
              <div className="bg-tasks-popover__title-group">
                <span className="bg-tasks-popover__title">{t('headerTitle')}</span>
                <span className="bg-tasks-popover__count">{mergedTasks.length}</span>
              </div>
              {hasFinishedTasks && (
                <button
                  type="button"
                  className="bg-tasks-header__clear"
                  data-testid="background-tasks-clear"
                  disabled={clearingFinished}
                  onClick={() => void handleClearFinished()}
                >
                  {t('actionClearFinished')}
                </button>
              )}
            </div>

            <div className="bg-tasks-popover__list" role="list">
              {mergedTasks.map((task) => {
                const isActive = isActiveStatus(task.status);
                const isPending = Boolean(pendingById[task.id]);
                const isStopping = pendingById[task.id] === 'stopping';
                const isOutputCapable = task.targetKind === 'process' || task.targetKind === 'terminal';
                const isOutputOpen = Boolean(expandedOutputIds[task.id]);
                const outputText = task.outputTail || task.summary || task.command || '';

                return (
                  <div
                    key={task.id}
                    role="listitem"
                    className={`bg-tasks-row bg-tasks-row--${task.status}`}
                    data-testid={`background-task-row-${task.id}`}
                  >
                    <div className="bg-tasks-row__main">
                      <div className="bg-tasks-row__top">
                        <span className={`bg-tasks-row__kind bg-tasks-row__kind--${task.targetKind}`}>
                          {t(KIND_LABEL_KEY[task.targetKind])}
                        </span>
                        <span className="bg-tasks-row__title" title={task.title}>
                          {task.title}
                        </span>
                        <div className="bg-tasks-row__actions">
                          {isOutputCapable ? (
                            <button
                              type="button"
                              className={`bg-tasks-row__action${isOutputOpen ? ' bg-tasks-row__action--active' : ''}`}
                              data-testid={`background-task-preview-${task.id}`}
                              aria-label={isOutputOpen ? t('actionHideOutput') : t('actionPreviewOutput')}
                              aria-pressed={isOutputOpen}
                              title={isOutputOpen ? t('actionHideOutput') : t('actionPreviewOutput')}
                              onClick={() => setExpandedOutputIds((prev) => ({ ...prev, [task.id]: !prev[task.id] }))}
                            >
                              <EyeIcon size={12} />
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="bg-tasks-row__action"
                              data-testid={`background-task-open-${task.id}`}
                              aria-label={t('actionOpen')}
                              title={t('actionOpen')}
                              onClick={() => handleOpenTask(task)}
                            >
                              <ChevronRightIcon size={12} />
                            </button>
                          )}

                          {isActive && (
                            <button
                              type="button"
                              className="bg-tasks-row__action bg-tasks-row__action--danger"
                              data-testid={`background-task-stop-${task.id}`}
                              aria-label={isStopping ? t('statusStopping') : t('actionStop')}
                              title={isStopping ? t('statusStopping') : t('actionStop')}
                              disabled={isPending}
                              onClick={() => void handleStopTask(task)}
                            >
                              {isStopping ? <SpinnerIcon size={11} /> : <StopIcon size={11} />}
                            </button>
                          )}

                          <button
                            type="button"
                            className="bg-tasks-row__action"
                            data-testid={`background-task-unwatch-${task.id}`}
                            aria-label={isActive ? t('actionUnwatch') : t('actionDismiss')}
                            title={isActive ? t('actionUnwatch') : t('actionDismiss')}
                            disabled={isPending}
                            onClick={() => void handleUnwatchTask(task)}
                          >
                            <CloseIcon size={11} />
                          </button>
                        </div>
                      </div>

                      <div className="bg-tasks-row__meta">
                        <span className={`bg-tasks-row__status bg-tasks-row__status--${task.status}`}>
                          <i className="bg-tasks-row__status-dot" aria-hidden="true" />
                          <span>{isStopping ? t('statusStopping') : t(STATUS_LABEL_KEY[task.status])}</span>
                        </span>
                        {!isActive && task.exitCode !== null && task.exitCode !== undefined ? (
                          <span className="bg-tasks-row__exit">
                            {t('exitCodeLabel', { code: task.exitCode })}
                          </span>
                        ) : task.startedAtUnixMs > 0 ? (
                          <LiveElapsedClock
                            running={isActive}
                            startedAtUnixMs={task.startedAtUnixMs}
                            completedAtUnixMs={task.finishedAtUnixMs ?? null}
                            idleLabel=""
                            className="bg-tasks-row__clock"
                          />
                        ) : null}
                      </div>
                    </div>

                    {isOutputCapable && isOutputOpen && (
                      <pre className="bg-tasks-row__output" data-testid={`background-task-output-${task.id}`}>
                        {outputText || t('emptyOutputFallback')}
                      </pre>
                    )}
                  </div>
                );
              })}
            </div>

            {activeTasks.length >= 2 && (
              <div className="bg-tasks-popover__footer">
                <button
                  type="button"
                  className="bg-tasks-footer__stop-all"
                  data-testid="background-tasks-stop-all"
                  disabled={stoppingAll}
                  onClick={() => void handleStopAllActive()}
                >
                  {stoppingAll ? <SpinnerIcon size={11} /> : <StopIcon size={11} />}
                  <span>{stoppingAll ? t('statusStopping') : t('actionStopAllActive')}</span>
                </button>
              </div>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
};
