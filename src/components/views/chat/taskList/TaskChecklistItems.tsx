import React from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Circle,
  CircleDot,
  CircleMinus,
  Minus,
} from 'lucide-react';
import type { TaskListStatus } from '../../../../types';
import type { NormalizedTask } from './taskListModel';
import { useMessages } from '../../../../lib/i18n';
import { chatViewCoreMessages } from '../../../../lib/i18n/messages/chatViewCore';

export const TaskStatusGlyph: React.FC<{
  status: TaskListStatus;
  size?: number;
}> = ({ status, size = 13 }) => {
  switch (status) {
    case 'completed':
      return <CheckCircle2 size={size} strokeWidth={2} aria-hidden="true" />;
    case 'in_progress':
      return <CircleDot size={size} strokeWidth={2.1} aria-hidden="true" />;
    case 'skipped':
      return <CircleMinus size={size} strokeWidth={2} aria-hidden="true" />;
    case 'failed':
      return <AlertCircle size={size} strokeWidth={2} aria-hidden="true" />;
    default:
      return <Circle size={size} strokeWidth={1.8} aria-hidden="true" />;
  }
};

const TimelineNodeGlyph: React.FC<{ status: TaskListStatus }> = ({ status }) => {
  switch (status) {
    case 'completed':
      return <Check size={10} strokeWidth={2.75} aria-hidden="true" />;
    case 'in_progress':
      return <span className="chat-task-timeline__pulse-core" aria-hidden="true" />;
    case 'failed':
      return <AlertCircle size={11} strokeWidth={2.4} aria-hidden="true" />;
    case 'skipped':
      return <Minus size={10} strokeWidth={2.4} aria-hidden="true" />;
    default:
      return <span className="chat-task-timeline__pending-dot" aria-hidden="true" />;
  }
};

export const TaskChecklistItems: React.FC<{
  tasks: readonly NormalizedTask[];
  compact?: boolean;
  numbered?: boolean;
}> = ({ tasks, compact = false, numbered = false }) => {
  const { t } = useMessages(chatViewCoreMessages);

  const statusLabel = (status: TaskListStatus): string => {
    switch (status) {
      case 'completed':
        return t('taskStatusCompleted');
      case 'in_progress':
        return t('taskStatusInProgress');
      case 'skipped':
        return t('taskStatusSkipped');
      case 'failed':
        return t('taskStatusFailed');
      default:
        return t('taskStatusPending');
    }
  };

  if (numbered && !compact) {
    return (
      <ol className="chat-task-checklist chat-task-checklist--timeline" role="list">
        {tasks.map((task, idx) => {
          const displayLabel =
            task.status === 'in_progress' && task.activeForm ? task.activeForm : task.content;
          const stepNum = String(idx + 1).padStart(2, '0');
          const isFirst = idx === 0;
          const isLast = idx === tasks.length - 1;
          const prevStatus = idx > 0 ? tasks[idx - 1]?.status : undefined;
          const upperDone = prevStatus === 'completed' || prevStatus === 'skipped';
          const lowerDone = task.status === 'completed' || task.status === 'skipped';

          return (
            <li
              key={task.taskId ? `${task.taskId}-${idx}` : `${task.content}-${idx}`}
              className={`chat-task-checklist__item chat-task-timeline__step chat-task-checklist__item--${task.status}`}
              data-task-status={task.status}
            >
              <div className="chat-task-timeline__rail" aria-hidden="true">
                {!isFirst ? (
                  <span
                    className={`chat-task-timeline__stem chat-task-timeline__stem--top${
                      upperDone ? ' chat-task-timeline__stem--done' : ''
                    }`}
                  />
                ) : null}
                <span
                  className={`chat-task-timeline__node chat-task-timeline__node--${task.status}`}
                  title={statusLabel(task.status)}
                >
                  <TimelineNodeGlyph status={task.status} />
                </span>
                {!isLast ? (
                  <span
                    className={`chat-task-timeline__stem chat-task-timeline__stem--bottom${
                      lowerDone ? ' chat-task-timeline__stem--done' : ''
                    }`}
                  />
                ) : null}
              </div>

              <div className="chat-task-timeline__plate">
                <span className="chat-task-checklist__index" aria-hidden="true">
                  {stepNum}
                </span>
                <span className="chat-task-checklist__label" title={task.content}>
                  {displayLabel}
                </span>
                {task.status === 'in_progress' || task.status === 'failed' ? (
                  <span
                    className={`chat-task-timeline__state chat-task-timeline__state--${task.status}`}
                  >
                    {statusLabel(task.status)}
                  </span>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
    );
  }

  return (
    <ul
      className={`chat-task-checklist${compact ? ' chat-task-checklist--compact' : ''}`}
      role="list"
    >
      {tasks.map((task, idx) => {
        const displayLabel =
          task.status === 'in_progress' && task.activeForm ? task.activeForm : task.content;
        return (
          <li
            key={task.taskId ? `${task.taskId}-${idx}` : `${task.content}-${idx}`}
            className={`chat-task-checklist__item chat-task-checklist__item--${task.status}`}
            data-task-status={task.status}
          >
            <span
              className="chat-task-checklist__icon"
              title={statusLabel(task.status)}
              aria-label={statusLabel(task.status)}
            >
              <TaskStatusGlyph status={task.status} size={compact ? 12 : 14} />
            </span>
            <span className="chat-task-checklist__label" title={task.content}>
              {displayLabel}
            </span>
          </li>
        );
      })}
    </ul>
  );
};
