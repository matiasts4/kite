import React, { useId, useMemo, useState } from 'react';
import { ChevronRight, ListTodo } from 'lucide-react';
import {
  summarizeTaskListProgress,
  type TaskChange,
  type TaskListTimelineEntry,
} from './taskListModel';
import { TaskChecklistItems, TaskStatusGlyph } from './TaskChecklistItems';
import { useMessages } from '../../../../lib/i18n';
import { chatViewCoreMessages } from '../../../../lib/i18n/messages/chatViewCore';

export interface TaskListTimelineRowProps {
  entry: TaskListTimelineEntry;
}

const MAX_INLINE_DIFF_LINES = 3;

type TaskChangeCopyKey =
  | 'taskChangeAdded'
  | 'taskChangeRemoved'
  | 'taskChangeStarted'
  | 'taskChangeCompleted'
  | 'taskChangeSkipped'
  | 'taskChangeFailed'
  | 'taskChangePending'
  | 'taskChangeUpdated';

function formatTaskChange(
  change: TaskChange,
  t: (key: TaskChangeCopyKey, params?: { task: string }) => string,
): string {
  const task = change.task.content;
  switch (change.kind) {
    case 'added':
      return t('taskChangeAdded', { task });
    case 'removed':
      return t('taskChangeRemoved', { task });
    case 'started':
      return t('taskChangeStarted', { task });
    case 'completed':
      return t('taskChangeCompleted', { task });
    case 'skipped':
      return t('taskChangeSkipped', { task });
    case 'failed':
      return t('taskChangeFailed', { task });
    case 'pending':
      return t('taskChangePending', { task });
    default:
      return t('taskChangeUpdated', { task });
  }
}

export const TaskListTimelineRow: React.FC<TaskListTimelineRowProps> = ({
  entry,
}) => {
  const { t } = useMessages(chatViewCoreMessages);
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();

  const { list, previous, changes } = entry;
  const progress = useMemo(() => summarizeTaskListProgress(list), [list]);
  const doneCount = progress.completed + progress.skipped;

  const headline = useMemo(() => {
    if (previous && changes.length === 1) {
      return formatTaskChange(changes[0]!, t);
    }
    if (previous && changes.length > 1) {
      const lead = formatTaskChange(changes[0]!, t);
      return `${lead} (${t('taskChangeMoreCount', { count: changes.length - 1 })})`;
    }
    if (list.explanation) {
      return list.explanation;
    }
    if (progress.activeTask) {
      return formatTaskChange({ kind: 'started', task: progress.activeTask }, t);
    }
    return t('tasksTitle');
  }, [previous, changes, list.explanation, progress.activeTask, t]);

  const showCompactDiffLines = !expanded && Boolean(previous) && changes.length > 1;
  const visibleDiffLines = showCompactDiffLines
    ? changes.slice(0, MAX_INLINE_DIFF_LINES)
    : [];
  const remainingDiffCount = showCompactDiffLines
    ? Math.max(0, changes.length - MAX_INLINE_DIFF_LINES)
    : 0;

  return (
    <div
      className={`chat-task-row${expanded ? ' chat-task-row--expanded' : ''}`}
      data-testid="chat-task-timeline-row"
      data-item-id={entry.itemId}
    >
      <button
        type="button"
        className="chat-task-row__trigger"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => setExpanded((prev) => !prev)}
      >
        <span className="chat-task-row__icon" aria-hidden="true">
          <ListTodo size={14} strokeWidth={1.9} />
        </span>
        <span className="chat-task-row__headline" title={headline}>
          {headline}
        </span>
        <span className="chat-task-row__count" data-testid="chat-task-row-count">
          {doneCount}/{progress.total}
        </span>
        <span className="chat-task-row__toggle-label">
          {expanded ? t('tasksHideFullList') : t('tasksShowFullList')}
        </span>
        <ChevronRight
          size={12}
          strokeWidth={2}
          className={`chat-task-row__chevron${expanded ? ' chat-task-row__chevron--open' : ''}`}
          aria-hidden="true"
        />
      </button>

      {visibleDiffLines.length > 0 ? (
        <ul className="chat-task-row__diffs" role="list" data-testid="chat-task-row-diffs">
          {visibleDiffLines.map((change, idx) => (
            <li
              key={`${change.kind}-${change.task.content}-${idx}`}
              className={`chat-task-row__diff chat-task-row__diff--${change.kind}`}
            >
              <span className="chat-task-row__diff-icon" aria-hidden="true">
                <TaskStatusGlyph status={change.task.status} size={11} />
              </span>
              <span className="chat-task-row__diff-text">{formatTaskChange(change, t)}</span>
            </li>
          ))}
          {remainingDiffCount > 0 ? (
            <li className="chat-task-row__diff chat-task-row__diff--more">
              {t('taskChangeMoreCount', { count: remainingDiffCount })}
            </li>
          ) : null}
        </ul>
      ) : null}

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
            <TaskChecklistItems tasks={list.tasks} compact />
          </div>
        </div>
      </div>
    </div>
  );
};
