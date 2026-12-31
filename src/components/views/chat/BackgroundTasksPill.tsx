import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './styles/background-tasks-pill.css';
import { isTauriEnvironment } from '../../../lib/ipc/core';
import {
  BACKGROUND_TASKS_UPDATED_EVENT,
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
  /** Optional static preview tasks (for interactive UI labs without Tauri IPC). */
  previewTasks?: BackgroundTaskItem[];
}

interface BackgroundTasksUpdatedPayload {
  ownerThreadId?: string;
  threadId?: string;
  snapshot?: Partial<BackgroundTasksSnapshot>;
  tasks?: BackgroundTaskItem[];
  activeCount?: number;
  waitingCount?: number;
}

const POPOVER_WIDTH = 384;
const POPOVER_HEIGHT = 284;
const EMPTY_SNAPSHOT: BackgroundTasksSnapshot = { tasks: [], activeCount: 0, waitingCount: 0 };

const KIND_LABEL_KEY: Record<BackgroundTaskKind, BackgroundTasksMessageKey> = {
  thread: 'kindThread',
  teammate: 'kindTeammate',
  process: 'kindProcess',
  terminal: 'kindTerminal',
  provider_task: 'kindProviderTask',
};
const STATUS_WEIGHT: Record<BackgroundTaskStatus, number> = {
  waiting: 0,
  running: 1,
  error: 2,
  stopped: 3,
  done: 4,
};
const isActiveStatus = (s: BackgroundTaskStatus) => s === 'running' || s === 'waiting';
const shouldSkipThread = (id: string | null | undefined) => !id || id === 'draft' || isEphemeralDraftId(id);
const normalizeThreadKey = (id: string | null | undefined) => (id ?? '').trim().replace(/^thread:/, '');

/** Compact composer pill + upward popover listing live active background tasks only. */
export const BackgroundTasksPill: React.FC<BackgroundTasksPillProps> = ({
  threadId,
  className = '',
  previewTasks,
}) => {
  const { t } = useMessages(backgroundTasksMessages);
  const [snapshot, setSnapshot] = useState<BackgroundTasksSnapshot>(() =>
    previewTasks ? normalizeBackgroundTasksSnapshot({ tasks: previewTasks }) : EMPTY_SNAPSHOT,
  );
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<PopoverCoords | null>(null);
  const [pendingById, setPendingById] = useState<Record<string, 'stopping' | 'unwatching'>>({});
  const [expandedOutputIds, setExpandedOutputIds] = useState<Record<string, boolean>>({});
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

  const isPreviewMode = previewTasks !== undefined;

  useEffect(() => {
    if (!isPreviewMode) return;
    setSnapshot(normalizeBackgroundTasksSnapshot({ tasks: previewTasks ?? [] }));
  }, [isPreviewMode, previewTasks]);

  useEffect(() => {
    if (isPreviewMode) return;
    setOpen(false);
    setCoords(null);
    setPendingById({});
    setExpandedOutputIds({});
    setStoppingAll(false);
    setActionError(null);
    setSnapshot(EMPTY_SNAPSHOT);
    if (!isSkipThread) void refreshTasks();
  }, [threadId, isSkipThread, isPreviewMode, refreshTasks]);

  useEffect(() => {
    if (isPreviewMode || isSkipThread || !threadId) return;
    let cancelled = false;
    let unlistenTauri: (() => void) | null = null;
    const normalizedCurrent = normalizeThreadKey(threadId);

    const handlePayload = (payload: BackgroundTasksUpdatedPayload | null | undefined) => {
      if (cancelled || !mountedRef.current) return;
      const target = normalizeThreadKey(payload?.ownerThreadId ?? payload?.threadId);
      if (target && target !== normalizedCurrent) return;
      if (target === normalizedCurrent && payload?.snapshot && Array.isArray(payload.snapshot.tasks)) {
        setSnapshot(normalizeBackgroundTasksSnapshot(payload.snapshot));
        return;
      }
      if (target === normalizedCurrent && Array.isArray(payload?.tasks)) {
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

  const normalizedThreadKey = normalizeThreadKey(threadId);
  const visibleTasks = useMemo(() => {
    if (isPreviewMode) {
      return snapshot.tasks
        .filter((task) => isActiveStatus(task.status))
        .slice()
        .sort((a, b) => {
          const diff = STATUS_WEIGHT[a.status] - STATUS_WEIGHT[b.status];
          return diff !== 0 ? diff : (b.updatedAtUnixMs || b.startedAtUnixMs) - (a.updatedAtUnixMs || a.startedAtUnixMs);
        });
    }
    if (isSkipThread || !normalizedThreadKey) return [];
    return snapshot.tasks
      .filter(
        (task) =>
          String((task as { targetKind?: string }).targetKind ?? '').toLowerCase() !== 'subagent' &&
          isActiveStatus(task.status) &&
          normalizeThreadKey(task.ownerThreadId) === normalizedThreadKey,
      )
      .slice()
      .sort((a, b) => {
        const diff = STATUS_WEIGHT[a.status] - STATUS_WEIGHT[b.status];
        return diff !== 0 ? diff : (b.updatedAtUnixMs || b.startedAtUnixMs) - (a.updatedAtUnixMs || a.startedAtUnixMs);
      });
  }, [isPreviewMode, isSkipThread, normalizedThreadKey, snapshot.tasks]);

  const stoppableTasks = useMemo(
    () => visibleTasks.filter((task) => task.targetKind !== 'provider_task'),
    [visibleTasks],
  );

  const waitingCount = useMemo(() => visibleTasks.filter((task) => task.status === 'waiting').length, [visibleTasks]);
  const activeCount = visibleTasks.length;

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
    const handleScroll = (event: Event) => {
      if (popoverRef.current && event.target instanceof Node && popoverRef.current.contains(event.target)) {
        return;
      }
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > window.innerHeight) {
        setOpen(false);
        return;
      }
      updatePosition();
    };
    document.addEventListener('pointerdown', handleOutsidePointer);
    document.addEventListener('mousedown', handleOutsidePointer);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', handleScroll, true);
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointer);
      document.removeEventListener('mousedown', handleOutsidePointer);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', handleScroll, true);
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
    if (pendingById[task.id] || task.targetKind === 'provider_task' || !normalizedThreadKey) return;
    setActionError(null);
    setPendingById((prev) => ({ ...prev, [task.id]: 'stopping' }));
    try {
      const res = await stopBackgroundTask(task.id, normalizedThreadKey);
      if (mountedRef.current) {
        if (res.ok) {
          setSnapshot((prev) =>
            normalizeBackgroundTasksSnapshot({
              tasks: prev.tasks.filter((item) => item.id !== task.id),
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
    if (pendingById[task.id] || !normalizedThreadKey) return;
    setActionError(null);
    setPendingById((prev) => ({ ...prev, [task.id]: 'unwatching' }));
    try {
      const res = await unwatchBackgroundTask(task.id, normalizedThreadKey);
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

  const handleStopAllActive = async () => {
    if (stoppingAll || stoppableTasks.length < 2 || !normalizedThreadKey) return;
    setActionError(null);
    setStoppingAll(true);
    setPendingById((prev) => {
      const next = { ...prev };
      for (const task of stoppableTasks) next[task.id] = 'stopping';
      return next;
    });
    try {
      const results = await Promise.allSettled(
        stoppableTasks.map((task) => stopBackgroundTask(task.id, normalizedThreadKey)),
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
        for (const task of stoppableTasks) clearPendingId(task.id);
        setStoppingAll(false);
      }
    }
  };

  if (visibleTasks.length === 0) return null;

  const dotVariant = waitingCount > 0 ? 'waiting' : 'running';
  const pillLabel = t(activeCount === 1 ? 'pillOne' : 'pillMany', { count: activeCount });
  const leadTask = visibleTasks[0];
  const leadTaskTitle = leadTask?.title?.trim() || '';
  const extraCount = activeCount > 1 ? activeCount - 1 : 0;

  return (
    <div className={className ? `bg-tasks-strip ${className}` : 'bg-tasks-strip'}>
      <button
        ref={triggerRef}
        type="button"
        className={`bg-tasks-pill bg-tasks-pill--${dotVariant}${open ? ' bg-tasks-pill--open' : ''}`}
        data-testid="background-tasks-pill"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={t('ariaToggleLabel')}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className={`bg-tasks-pill__eq bg-tasks-pill__dot bg-tasks-pill__dot--${dotVariant}`} aria-hidden="true">
          <i />
          <i />
          <i />
        </span>

        <span className="bg-tasks-pill__label">{pillLabel}</span>

        {!open && leadTaskTitle ? (
          <span className="bg-tasks-pill__lead" title={leadTaskTitle}>
            <span className="bg-tasks-pill__lead-name">{leadTaskTitle}</span>
            {extraCount > 0 ? (
              <span className="bg-tasks-pill__extra">+{extraCount}</span>
            ) : null}
          </span>
        ) : null}

        <span className="bg-tasks-pill__right">
          {waitingCount > 0 && (
            <span className="bg-tasks-pill__waiting">{t('waitingBadge', { waiting: waitingCount })}</span>
          )}
          {leadTask && leadTask.startedAtUnixMs > 0 ? (
            <LiveElapsedClock
              running={true}
              startedAtUnixMs={leadTask.startedAtUnixMs}
              completedAtUnixMs={null}
              idleLabel=""
              className="bg-tasks-pill__clock"
            />
          ) : null}
          <ChevronDownIcon
            size={11}
            className={`bg-tasks-pill__chevron${open ? ' bg-tasks-pill__chevron--open' : ''}`}
          />
        </span>
      </button>

      {open &&
        coords &&
        createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label={t('ariaRegionLabel')}
            data-testid="background-tasks-popover"
            className="canto-kite-scope kite-floating-card bg-tasks-popover"
            style={composerMenuStyle(anchoredPopoverPositionStyle(coords))}
          >
            <div className="bg-tasks-popover__header">
              <div className="bg-tasks-popover__title-group">
                <span className="bg-tasks-popover__title">{t('headerTitle')}</span>
                <span className="bg-tasks-popover__count">{visibleTasks.length}</span>
              </div>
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
                const isPending = Boolean(pendingById[task.id]);
                const isProviderTask = task.targetKind === 'provider_task';
                const isStopping = !isProviderTask && pendingById[task.id] === 'stopping';
                const isOutputCapable =
                  task.targetKind === 'process' ||
                  task.targetKind === 'terminal' ||
                  isProviderTask;
                const isOutputOpen = Boolean(expandedOutputIds[task.id]);
                const outputText = task.outputTail || task.summary || task.command || '';
                const canDismissOrUnwatch = task.targetKind !== 'process';
                const dismissLabel = isProviderTask ? t('actionDismissProviderTask') : t('actionUnwatch');
                const statusLabel = isStopping
                  ? t('statusStopping')
                  : task.status === 'waiting'
                    ? t('statusWaiting')
                    : t('statusRunning');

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

                          {!isProviderTask && (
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
                              aria-label={dismissLabel}
                              title={dismissLabel}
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
                          <span>{statusLabel}</span>
                        </span>
                        {task.startedAtUnixMs > 0 && (
                          <LiveElapsedClock
                            running={true}
                            startedAtUnixMs={task.startedAtUnixMs}
                            completedAtUnixMs={null}
                            idleLabel=""
                            className="bg-tasks-row__clock"
                          />
                        )}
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

            {stoppableTasks.length >= 2 && (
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
