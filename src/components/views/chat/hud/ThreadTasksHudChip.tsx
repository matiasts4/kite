import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ListTodo,
} from 'lucide-react';
import {
  summarizeTaskListProgress,
  type NormalizedTaskList,
} from '../taskList/taskListModel';
import { TaskChecklistItems } from '../taskList/TaskChecklistItems';
import { AgentStatusIndicator } from '../../../ui/AgentStatusIndicator';
import { useMessages } from '../../../../lib/i18n';
import { chatViewCoreMessages } from '../../../../lib/i18n/messages/chatViewCore';

export interface ThreadTasksHudChipProps {
  threadId: string;
  taskList: NormalizedTaskList;
  running?: boolean;
  onOpenChange?: (open: boolean) => void;
}

const DOCKED_HUD_MIN_WIDTH_PX = 880;
const AUTO_COLLAPSE_WIDTH_PX = 420;
const MIN_POPOVER_HEIGHT_PX = 108;
const MAX_OVERLAY_POPOVER_HEIGHT_PX = 288;
const MAX_DOCKED_BODY_HEIGHT_PX = 420;

export const ThreadTasksHudChip: React.FC<ThreadTasksHudChipProps> = ({
  threadId,
  taskList,
  running: _running = false,
  onOpenChange,
}) => {
  const { t } = useMessages(chatViewCoreMessages);
  const [isDocked, setIsDocked] = useState(false);
  const [open, setOpen] = useState(false);
  const [popoverMaxHeight, setPopoverMaxHeight] = useState<number>(MAX_OVERLAY_POPOVER_HEIGHT_PX);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const lastWidthRef = useRef<number | null>(null);
  const userToggledRef = useRef(false);
  const popoverId = useId();

  const progress = useMemo(() => summarizeTaskListProgress(taskList), [taskList]);
  const doneCount = progress.completed + progress.skipped;

  const computeAvailableHeight = useCallback((dockedMode: boolean) => {
    const rootEl = rootRef.current;
    const bodyEl = rootEl?.closest('.chat-thread-layout__body') as HTMLElement | null;
    const maxCap = dockedMode ? MAX_DOCKED_BODY_HEIGHT_PX : MAX_OVERLAY_POPOVER_HEIGHT_PX;
    if (!rootEl || !bodyEl) {
      setPopoverMaxHeight(maxCap);
      return;
    }
    const bodyRect = bodyEl.getBoundingClientRect();
    const triggerRect = (triggerRef.current ?? rootEl).getBoundingClientRect();
    if (dockedMode) {
      const available = Math.floor(bodyRect.height - 84);
      const clamped = Math.max(MIN_POPOVER_HEIGHT_PX, Math.min(maxCap, available));
      setPopoverMaxHeight(Number.isFinite(clamped) && bodyRect.height > 0 ? clamped : maxCap);
      return;
    }
    const offsetBelowTrigger = Math.max(0, triggerRect.bottom - bodyRect.top);
    const available = Math.floor(bodyRect.height - offsetBelowTrigger - 16);
    const clamped = Math.max(MIN_POPOVER_HEIGHT_PX, Math.min(maxCap, available));
    setPopoverMaxHeight(Number.isFinite(clamped) && bodyRect.height > 0 ? clamped : maxCap);
  }, []);

  const syncLayoutForWidth = useCallback(
    (nextWidth: number) => {
      const prevWidth = lastWidthRef.current;
      lastWidthRef.current = nextWidth;
      const nextDocked = nextWidth >= DOCKED_HUD_MIN_WIDTH_PX;
      setIsDocked(nextDocked);

      if (nextDocked) {
        if (!userToggledRef.current) {
          setOpen(true);
        }
      } else {
        const leftDocked = prevWidth !== null && prevWidth >= DOCKED_HUD_MIN_WIDTH_PX;
        const shrankNarrow =
          prevWidth !== null &&
          prevWidth > AUTO_COLLAPSE_WIDTH_PX &&
          nextWidth > 0 &&
          nextWidth <= AUTO_COLLAPSE_WIDTH_PX;
        if (leftDocked || shrankNarrow) {
          setOpen(false);
        }
      }
      computeAvailableHeight(nextDocked);
    },
    [computeAvailableHeight],
  );

  // Reset per-thread toggle memory and apply initial docked/compact open state on thread switch.
  useEffect(() => {
    userToggledRef.current = false;
    const bodyEl = rootRef.current?.closest('.chat-thread-layout__body') as HTMLElement | null;
    const width = bodyEl?.clientWidth ?? 0;
    lastWidthRef.current = width;
    const docked = width >= DOCKED_HUD_MIN_WIDTH_PX;
    setIsDocked(docked);
    setOpen(docked);
    computeAvailableHeight(docked);
  }, [threadId, computeAvailableHeight]);

  // Continuously observe `.chat-thread-layout__body` to switch cleanly between docked (>= 880px)
  // and compact (< 880px) layouts and clamp checklist height on short horizontal splits.
  useEffect(() => {
    const bodyEl = rootRef.current?.closest('.chat-thread-layout__body') as HTMLElement | null;
    if (!bodyEl || typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      syncLayoutForWidth(entry.contentRect.width);
    });
    observer.observe(bodyEl);
    return () => observer.disconnect();
  }, [syncLayoutForWidth]);

  // Notify parent layout whenever open state changes so wide-pane gutter tracks expanded vs collapsed width.
  useEffect(() => {
    onOpenChange?.(open);
  }, [open, onOpenChange]);

  // Recompute available height whenever opened in either layout mode.
  useEffect(() => {
    if (!open) return;
    const bodyEl = rootRef.current?.closest('.chat-thread-layout__body') as HTMLElement | null;
    if (bodyEl && bodyEl.clientWidth > 0 && (lastWidthRef.current === null || lastWidthRef.current === 0)) {
      lastWidthRef.current = bodyEl.clientWidth;
    }
    computeAvailableHeight(isDocked);
  }, [open, isDocked, computeAvailableHeight]);

  // Dismiss overlay on outside click / Escape in compact mode; in docked mode keep open while
  // interacting with chat and collapse on Escape only when focus is inside the card.
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (isDocked) return;
      const target = event.target as Node | null;
      if (rootRef.current && target && !rootRef.current.contains(target)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (isDocked && rootRef.current && !rootRef.current.contains(document.activeElement)) {
        return;
      }
      event.stopPropagation();
      userToggledRef.current = true;
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, isDocked]);

  const tone =
    progress.failed > 0
      ? 'failed'
      : progress.allTerminal
        ? 'done'
        : progress.inProgress > 0
          ? 'active'
          : 'idle';

  const activeSnippet = progress.activeTask
    ? progress.activeTask.activeForm ?? progress.activeTask.content
    : progress.allTerminal
      ? t('tasksAllDone')
      : t('tasksTitle');

  const countAria = t('tasksCountAria', {
    completed: doneCount,
    total: progress.total,
  });

  const progressPct =
    progress.total > 0 ? Math.min(100, Math.round((doneCount / progress.total) * 100)) : 0;

  const popoverStyle = {
    '--thread-hud-popover-max-h': `${popoverMaxHeight}px`,
  } as React.CSSProperties;

  return (
    <div
      ref={rootRef}
      className={`thread-hud-tasks thread-hud-tasks--${tone}${open ? ' thread-hud-tasks--open' : ''}${isDocked ? ' thread-hud-tasks--docked' : ''}`}
      data-testid="thread-hud-tasks"
      data-tone={tone}
      data-open={open ? 'true' : 'false'}
      data-layout={isDocked ? 'docked' : 'compact'}
      style={{ '--task-progress': `${progressPct}%` } as React.CSSProperties}
    >
      <button
        ref={triggerRef}
        type="button"
        className="thread-hud-tasks__trigger"
        data-testid="thread-hud-tasks-trigger"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-label={`${open ? t('tasksCollapseAria') : t('tasksExpandAria')} (${countAria})`}
        title={`${t('tasksTitle')} · ${doneCount}/${progress.total} · ${activeSnippet}`}
        onClick={() => {
          userToggledRef.current = true;
          setOpen((prev) => !prev);
        }}
      >
        <span
          className="thread-hud-tasks__glyph"
          aria-hidden="true"
        >
          {tone === 'failed' ? (
            <AlertCircle size={13} strokeWidth={2} />
          ) : tone === 'done' ? (
            <CheckCircle2 size={13} strokeWidth={2} />
          ) : tone === 'active' ? (
            <AgentStatusIndicator status="running" size={12} />
          ) : (
            <ListTodo size={13} strokeWidth={2} />
          )}
        </span>
        <span className="thread-hud-tasks__title">{t('tasksTitle')}</span>
        <span className="thread-hud-tasks__count" data-testid="thread-hud-tasks-count">
          {doneCount}/{progress.total}
        </span>
        <ChevronDown
          size={12}
          strokeWidth={2}
          className={`thread-hud-tasks__chevron${open ? ' thread-hud-tasks__chevron--open' : ''}`}
          aria-hidden="true"
        />
        <span className="thread-hud-tasks__progress-track" aria-hidden="true">
          <span className="thread-hud-tasks__progress-fill" />
        </span>
      </button>

      {open ? (
        <div
          id={popoverId}
          className="thread-hud-tasks__popover"
          data-testid="thread-hud-tasks-popover"
          role={isDocked ? 'region' : 'dialog'}
          aria-label={t('tasksTitle')}
          style={popoverStyle}
        >
          {taskList.explanation ? (
            <p className="thread-hud-tasks__explanation">{taskList.explanation}</p>
          ) : null}
          <div className="thread-hud-tasks__popover-body">
            <TaskChecklistItems tasks={taskList.tasks} numbered />
          </div>
        </div>
      ) : null}
    </div>
  );
};
