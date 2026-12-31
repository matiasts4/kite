import React, { useId, useMemo, useState } from 'react';
import {
  Check,
  ChevronRight,
  ListTodo,
  X,
} from 'lucide-react';
import {
  summarizeTaskListProgress,
  type TaskListTimelineEntry,
} from './taskListModel';
import { TaskChecklistItems } from './TaskChecklistItems';
import { AgentStatusIndicator } from '../../../ui/AgentStatusIndicator';
import type { AgentActivityIndicatorStyle } from '../../../../lib/kitePrefs';
import { useMessages } from '../../../../lib/i18n';
import { chatViewCoreMessages } from '../../../../lib/i18n/messages/chatViewCore';

export interface TaskListTimelineRowProps {
  entry: TaskListTimelineEntry;
  defaultExpanded?: boolean;
  /** Optional preview override; defaults to the user's configured Settings indicator. */
  indicatorVariant?: AgentActivityIndicatorStyle;
}

const MAX_SEGMENT_PIPS = 10;

export const TaskListTimelineRow: React.FC<TaskListTimelineRowProps> = ({
  entry,
  defaultExpanded = false,
  indicatorVariant,
}) => {
  const { t } = useMessages(chatViewCoreMessages);
  const [expanded, setExpanded] = useState(defaultExpanded);
  const panelId = useId();

  const { list } = entry;
  const progress = useMemo(() => summarizeTaskListProgress(list), [list]);
  const doneCount = progress.completed + progress.skipped;
  const progressPct =
    progress.total > 0 ? Math.min(100, Math.round((doneCount / progress.total) * 100)) : 0;

  const tone =
    progress.failed > 0
      ? 'failed'
      : progress.allTerminal
        ? 'done'
        : progress.inProgress > 0
          ? 'active'
          : 'idle';

  const headline = useMemo(() => {
    if (progress.activeTask) {
      return progress.activeTask.activeForm ?? progress.activeTask.content;
    }
    if (progress.failed > 0) {
      const failedTask = list.tasks.find((task) => task.status === 'failed');
      if (failedTask) {
        return t('taskChangeFailed', { task: failedTask.content });
      }
    }
    if (progress.allTerminal) {
      return t('tasksAllDone');
    }
    if (list.explanation) {
      return list.explanation;
    }
    const firstPending = list.tasks.find((task) => task.status === 'pending');
    if (firstPending) {
      return firstPending.content;
    }
    return t('tasksTitle');
  }, [list.explanation, list.tasks, progress.activeTask, progress.allTerminal, progress.failed, t]);

  const countAria = t('tasksCountAria', {
    completed: doneCount,
    total: progress.total,
  });

  const showSegments = list.tasks.length > 0 && list.tasks.length <= MAX_SEGMENT_PIPS;

  return (
    <div
      className={`chat-task-row chat-task-row--${tone}${expanded ? ' chat-task-row--expanded' : ''}`}
      data-testid="chat-task-timeline-row"
      data-item-id={entry.itemId}
      data-lifecycle-id={entry.lifecycleId}
      data-tone={tone}
      style={{ '--task-progress': `${progressPct}%` } as React.CSSProperties}
    >
      <button
        type="button"
        className="chat-task-row__trigger"
        aria-expanded={expanded}
        aria-controls={panelId}
        title={`${t('tasksTitle')} · ${doneCount}/${progress.total} · ${headline}`}
        onClick={() => setExpanded((prev) => !prev)}
      >
        <span className={`chat-task-row__lead-glyph chat-task-row__lead-glyph--${tone}`} aria-hidden="true">
          {tone === 'active' ? (
            <AgentStatusIndicator
              status="running"
              size={13}
              variant={indicatorVariant}
            />
          ) : tone === 'done' ? (
            <span className="chat-task-row__badge-icon chat-task-row__badge-icon--done">
              <Check size={10} strokeWidth={2.7} />
            </span>
          ) : tone === 'failed' ? (
            <span className="chat-task-row__badge-icon chat-task-row__badge-icon--failed">
              <X size={10} strokeWidth={2.7} />
            </span>
          ) : (
            <ListTodo size={13} strokeWidth={1.9} />
          )}
        </span>

        <span className="chat-task-row__copy">
          <span className="chat-task-row__headline">{headline}</span>
        </span>

        <span className="chat-task-row__trailing">
          {showSegments ? (
            <span className="chat-task-row__segments" aria-hidden="true">
              {list.tasks.map((task, idx) => (
                <span
                  key={task.taskId ? `${task.taskId}-${idx}` : idx}
                  className={`chat-task-row__seg chat-task-row__seg--${task.status}`}
                />
              ))}
            </span>
          ) : null}
          <span
            className="chat-task-row__count"
            data-testid="chat-task-row-count"
            aria-label={countAria}
          >
            {doneCount}/{progress.total}
          </span>
          <span className="chat-task-row__toggle-label">
            {expanded ? t('tasksHideFullList') : t('tasksShowFullList')}
          </span>
          <ChevronRight
            size={11}
            strokeWidth={2}
            className={`chat-task-row__chevron${expanded ? ' chat-task-row__chevron--open' : ''}`}
            aria-hidden="true"
          />
        </span>

        {!showSegments ? (
          <span className="chat-task-row__progress-track" aria-hidden="true">
            <span className="chat-task-row__progress-fill" />
          </span>
        ) : null}
      </button>

      <div
        id={panelId}
        className={`chat-collapsible${expanded ? ' chat-collapsible--open' : ''}`}
        aria-hidden={!expanded}
      >
        <div className="chat-collapsible__inner">
          <div className="chat-task-row__full" data-testid="chat-task-row-full">
            {list.explanation ? (
              <p className="chat-task-row__explanation">{list.explanation}</p>
            ) : null}
            <TaskChecklistItems tasks={list.tasks} numbered indicatorVariant={indicatorVariant} />
          </div>
        </div>
      </div>
    </div>
  );
};
