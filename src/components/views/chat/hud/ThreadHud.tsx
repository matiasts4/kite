import React from 'react';
import type { NormalizedTaskList } from '../taskList/taskListModel';
import { ThreadTasksHudChip } from './ThreadTasksHudChip';
import { useMessages } from '../../../../lib/i18n';
import { chatViewCoreMessages } from '../../../../lib/i18n/messages/chatViewCore';

export interface ThreadHudProps {
  threadId: string;
  activeTaskList: NormalizedTaskList | null;
  running?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Extensible slot area for future top-right thread indicators (changed files, background tasks, subagents). */
  extraSlots?: React.ReactNode;
}

/**
 * Top-right in-thread status HUD.
 * Pins top-right on wide panes (>= 880px) clear of the full-width transcript scrollbar while
 * reserving a unified right gutter shared by the transcript, composer, and jump-to-latest pill,
 * and switches to a right-aligned in-flow top strip above the transcript on compact/split panes (< 880px).
 */
export const ThreadHud: React.FC<ThreadHudProps> = ({
  threadId,
  activeTaskList,
  running = false,
  onOpenChange,
  extraSlots,
}) => {
  const { t } = useMessages(chatViewCoreMessages);

  if (!activeTaskList && !extraSlots) {
    return null;
  }

  return (
    <aside className="thread-hud" data-testid="thread-hud" aria-label={t('threadHudAria')}>
      <div className="thread-hud__strip">
        {extraSlots}
        {activeTaskList ? (
          <ThreadTasksHudChip
            threadId={threadId}
            taskList={activeTaskList}
            running={running}
            onOpenChange={onOpenChange}
          />
        ) : null}
      </div>
    </aside>
  );
};
