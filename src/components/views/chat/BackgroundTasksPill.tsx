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
import { isEphemeralDraftId } from '../../../lib/ephemeralDraft';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  EyeIcon,
  SpinnerIcon,
  StopIcon,
} from './ChatIcons';
import { LiveElapsedClock } from './LiveElapsedClock';
import {
  anchoredPopoverPositionStyle,
  getAnchoredPopoverCoords,
  type PopoverCoords,
} from './composer/anchoredPosition';
import { composerMenuStyle } from './composer/composerMenu';

export interface BackgroundTasksPillProps {
  threadId: string | null | undefined;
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
const EMPTY_SNAPSHOT: BackgroundTasksSnapshot = { tasks: [], activeCount: 0, waitingCount: 0 };

const KIND_LABEL_KEY: Record<BackgroundTaskKind, BackgroundTasksMessageKey> = {
  thread: 'kindThread',
  teammate: 'kindTeammate',
  process: 'kindProcess',
  terminal: 'kindTerminal',
};
const STATUS_LABEL_KEY: Record<BackgroundTaskStatus, BackgroundTasksMessageKey> = {
  running: 'statusRunning',
  waiting: 'statusWaiting',
  done: 'statusDone',
  error: 'statusError',
  stopped: 'statusStopped',
};
const STATUS_WEIGHT: Record<BackgroundTaskStatus, number> = {
  waiting: 0,
  running: 1,
  error: 2,
  stopped: 3,
  done: 4,
};
const isActiveStatus = (s: BackgroundTaskStatus) => s === 'running' || s === 'waiting';
const isFinishedStatus = (s: BackgroundTaskStatus) => s === 'done' || s === 'error' || s === 'stopped';
const shouldSkipThread = (id: string | null | undefined) => !id || id === 'draft' || isEphemeralDraftId(id);
const normalizeThreadKey = (id: string | null | undefined) => (id ?? '').trim().replace(/^thread:/, '');

/** Compact composer pill + upward popover listing active/recent background tasks. */
export const BackgroundTasksPill: React.FC<BackgroundTasksPillProps> = ({
  threadId,
  className = '',
}) => {
  const { t } = useMessages(backgroundTasksMessages);
  const [snapshot, setSnapshot] = useState<BackgroundTasksSnapshot>(EMPTY_SNAPSHOT);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<PopoverCoords | null>(null);
  const [pendingById, setPendingById] = useState<Record<string, 'stopping' | 'unwatching'>>({});
  const [expandedOutputIds, setExpandedOutputIds] = useState<Record<string, boolean>>({});
  const [clearingFinished, setClearingFinished] = useState(false);
  const [stoppingAll, setStoppingAll] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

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
    setClearingFinished(false);
    setStoppingAll(false);
    setActionError(null);
    setSnapshot(EMPTY_SNAPSHOT);
    if (!isSkipThread) void refreshTasks();
  }, [threadId, isSkipThread, refreshTasks]);

  useEffect(() => {
    if (isSkipThread || !threadId) return;
    let cancelled = false;
    let unlistenTauri: (() => void) | null = null;
    const normalizedCurrent = normalizeThreadKey(threadId);

    const handlePayload = (payload: BackgroundTasksUpdatedPayload | null | undefined) => {
      if (cancelled || !mountedRef.current) return;
      const target = normalizeThreadKey(payload?.ownerThreadId ?? payload?.threadId);
      if (target && target !== normalizedCurrent) return;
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

  const visibleTasks = useMemo(() => {
    if (isSkipThread || !threadId) return [];
    return snapshot.tasks
      .filter((task) => String((task as { targetKind?: string }).targetKind ?? '').toLowerCase() !== 'subagent')
      .slice()
      .sort((a, b) => {
        const diff = STATUS_WEIGHT[a.status] - STATUS_WEIGHT[b.status];
        return diff !== 0 ? diff : (b.updatedAtUnixMs || b.startedAtUnixMs) - (a.updatedAtUnixMs || a.startedAtUnixMs);
      });
  }, [isSkipThread, threadId, snapshot.tasks]);

  const activeTasks = useMemo(() => visibleTasks.filter((task) => isActiveStatus(task.status)), [visibleTasks]);
  const waitingCount = useMemo(() => visibleTasks.filter((task) => task.status === 'waiting').length, [visibleTasks]);
  const failedCount = useMemo(() => visibleTasks.filter((task) => task.status === 'error').length, [visibleTasks]);
  const activeCount = activeTasks.length;
  const hasError = failedCount > 0;
  const hasFinishedTasks = useMemo(() => visibleTasks.some((task) => isFinishedStatus(task.status)), [visibleTasks]);

  useEffect(() => {
    if (visibleTasks.length === 0 && open) setOpen(false);
  }, [visibleTasks.length, open]);

  useEffect(() => {
    if (!open) setActionError(null);
  }, [open]);

  const hasExpandedRunningPreview = useMemo(
    () => open && visibleTasks.some((task) => Boolean(expandedOutputIds[task.id]) && task.status === 'running'),
    [open, visibleTasks, expandedOutputIds],
  );

  useEffect(() => {
    if (!hasExpandedRunningPreview || isSkipThread) return;
    const timer = window.setInterval(() => {
      void refreshTasks();
    }, 2000);
    return () => {
      window.clearInterval(timer);
    };
  }, [hasExpandedRunningPreview, isSkipThread, refreshTasks]);

  const updatePosition = useCallback(() => {
    if (!triggerRef.current) return;
    setCoords(getAnchoredPopoverCoords(triggerRef.current, POPOVER_WIDTH, POPOVER_HEIGHT, 8, 'top'));
  }, []);

  useLayoutEffect(() => {
    if (open) updatePosition();
    else setCoords(null);
  }, [open, updatePosition, visibleTasks.length, actionError]);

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
    if (task.targetKind === 'thread') {
      window.dispatchEvent(new CustomEvent('kite:select-thread', { detail: { threadId: task.targetId } }));
      setOpen(false);
    } else if (task.targetKind === 'teammate') {
      window.dispatchEvent(
        new CustomEvent('kite:select-thread', {
          detail: { threadId: task.targetId, preferAgentMode: true },
        }),
      );
      setOpen(false);
    }
  };

  const handleStopTask = async (task: BackgroundTaskItem) => {
    if (pendingById[task.id]) return;
    setActionError(null);
    setPendingById((prev) => ({ ...prev, [task.id]: 'stopping' }));
    try {
      const ownerId = task.ownerThreadId || threadId || undefined;
      const res = await stopBackgroundTask(task.id, ownerId);
      if (mountedRef.current) {
        if (res.ok) {
          setSnapshot((prev) =>
            normalizeBackgroundTasksSnapshot({
              tasks: prev.tasks.map((item) =>
                item.id === task.id
                  ? { ...item, status: 'stopped', finishedAtUnixMs: item.finishedAtUnixMs ?? Date.now() }
                  : item,
              ),
            }),
          );
        } else {
          setActionError(res.error || t('actionErrorFallback'));
        }
      }
      await refreshTasks();
    } finally {
      if (mountedRef.current) clearPendingId(task.id);
    }
  };

  const handleUnwatchTask = async (task: BackgroundTaskItem) => {
    if (pendingById[task.id]) return;
    setActionError(null);
    setPendingById((prev) => ({ ...prev, [task.id]: 'unwatching' }));
    try {
      const ownerId = task.ownerThreadId || threadId || undefined;
      const res = await unwatchBackgroundTask(task.id, ownerId);
      if (mountedRef.current) {
        if (res.ok) {
          setSnapshot((prev) =>
            normalizeBackgroundTasksSnapshot({ tasks: prev.tasks.filter((i) => i.id !== task.id) }),
          );
        } else {
          setActionError(res.error || t('actionErrorFallback'));
        }
      }
      await refreshTasks();
    } finally {
      if (mountedRef.current) clearPendingId(task.id);
    }
  };

  const handleClearFinished = async () => {
    if (!threadId || clearingFinished) return;
    setActionError(null);
    setClearingFinished(true);
    try {
      const res = await clearCompletedBackgroundTasks(threadId);
      if (mountedRef.current) {
        if (res.ok) {
          setSnapshot((prev) =>
            normalizeBackgroundTasksSnapshot({ tasks: prev.tasks.filter((i) => !isFinishedStatus(i.status)) }),
          );
        } else {
          setActionError(res.error || t('actionErrorFallback'));
        }
      }
      await refreshTasks();
    } finally {
      if (mountedRef.current) setClearingFinished(false);
    }
  };

  const handleStopAllActive = async () => {
    if (stoppingAll || activeTasks.length < 2) return;
    setActionError(null);
    setStoppingAll(true);
    setPendingById((prev) => {
      const next = { ...prev };
      for (const task of activeTasks) next[task.id] = 'stopping';
      return next;
    });
    try {
      const results = await Promise.allSettled(
        activeTasks.map((task) => stopBackgroundTask(task.id, task.ownerThreadId || threadId || undefined)),
      );
      if (mountedRef.current) {
        const failed = results.find(
          (r) => r.status === 'rejected' || (r.status === 'fulfilled' && !r.value.ok),
        );
        if (failed) {
          const message =
            failed.status === 'fulfilled'
              ? failed.value.error || t('actionErrorFallback')
              : t('actionErrorFallback');
          setActionError(message);
        }
      }
      await refreshTasks();
    } finally {
      if (mountedRef.current) {
        for (const task of activeTasks) clearPendingId(task.id);
        setStoppingAll(false);
      }
    }
  };

  if (visibleTasks.length === 0) return null;

  const dotVariant =
    waitingCount > 0 ? 'waiting' : activeCount > 0 ? 'running' : hasError ? 'error' : 'done';
  const pillLabel =
    activeCount > 0
      ? t(activeCount === 1 ? 'pillOne' : 'pillMany', { count: activeCount })
      : failedCount === visibleTasks.length
        ? t(visibleTasks.length === 1 ? 'pillFailedOne' : 'pillFailedMany', { count: visibleTasks.length })
        : t(visibleTasks.length === 1 ? 'pillFinishedOne' : 'pillFinishedMany', { count: visibleTasks.length });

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
        <span className="bg-tasks-pill__label">{pillLabel}</span>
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
                <span className="bg-tasks-popover__count">{visibleTasks.length}</span>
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

            {actionError && (
              <div
                role="alert"
                className="bg-tasks-popover__error"
                data-testid="background-tasks-error"
              >
                {actionError}
              </div>
            )}

            <div className="bg-tasks-popover__list" role="list">
              {visibleTasks.map((task) => {
                const isActive = isActiveStatus(task.status);
                const isPending = Boolean(pendingById[task.id]);
                const isStopping = pendingById[task.id] === 'stopping';
                const isOutputCapable = task.targetKind === 'process' || task.targetKind === 'terminal';
                const isOutputOpen = Boolean(expandedOutputIds[task.id]);
                const outputText = task.outputTail || task.summary || task.command || '';
                const canDismissOrUnwatch = !isActive || task.targetKind !== 'process';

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
                              onClick={() => {
                                const expanding = !expandedOutputIds[task.id];
                                setExpandedOutputIds((prev) => ({ ...prev, [task.id]: !prev[task.id] }));
                                if (expanding) {
                                  void refreshTasks();
                                }
                              }}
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

                          {canDismissOrUnwatch && (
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
                          )}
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
