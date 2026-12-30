import React from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Circle,
  CircleDot,
  CircleMinus,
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

  return (
    <ul
      className={`chat-task-checklist${compact ? ' chat-task-checklist--compact' : ''}${
        numbered ? ' chat-task-checklist--numbered' : ''
      }`}
      role="list"
    >
      {tasks.map((task, idx) => {
        const displayLabel =
          task.status === 'in_progress' && task.activeForm ? task.activeForm : task.content;
        const stepNum = String(idx + 1).padStart(2, '0');
        return (
          <li
            key={task.taskId ? `${task.taskId}-${idx}` : `${task.content}-${idx}`}
            className={`chat-task-checklist__item chat-task-checklist__item--${task.status}`}
            data-task-status={task.status}
          >
            {numbered ? (
              <span className="chat-task-checklist__index" aria-hidden="true">
                {stepNum}
              </span>
            ) : null}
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
