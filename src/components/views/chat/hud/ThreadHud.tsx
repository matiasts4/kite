import React, { useEffect, useState } from 'react';
import type { NormalizedTaskList } from '../taskList/taskListModel';
import type { ChangedFile } from '../ChangedFilesCard';
import { ThreadTasksHudChip } from './ThreadTasksHudChip';
import { ThreadChangedFilesHudChip } from './ThreadChangedFilesHudChip';
import { useMessages } from '../../../../lib/i18n';
import { chatViewCoreMessages } from '../../../../lib/i18n/messages/chatViewCore';

export interface ThreadHudProps {
  threadId: string;
  activeTaskList: NormalizedTaskList | null;
  running?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Changed workspace files for the thread, stacked directly above Tasks inside the top-right HUD. */
  changedFiles?: ChangedFile[];
  changedFilesWorkspaceName?: string | null;
  onOpenTurnDiff?: () => void;
  onOpenChangedFile?: (path: string) => void;
  /** Extensible slot area for future top-right thread indicators (background tasks, subagents). */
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
  changedFiles = [],
  changedFilesWorkspaceName,
  onOpenTurnDiff,
  onOpenChangedFile,
  extraSlots,
}) => {
  const { t } = useMessages(chatViewCoreMessages);
  const [tasksOpen, setTasksOpen] = useState(false);
  const [changesOpen, setChangesOpen] = useState(false);

  const hasChangedFiles = changedFiles.length > 0;
  const hasTasks = Boolean(activeTaskList);

  useEffect(() => {
    if (!hasTasks) setTasksOpen(false);
  }, [hasTasks]);

  useEffect(() => {
    if (!hasChangedFiles) setChangesOpen(false);
  }, [hasChangedFiles]);

  useEffect(() => {
    onOpenChange?.(Boolean((hasTasks && tasksOpen) || (hasChangedFiles && changesOpen)));
  }, [hasTasks, tasksOpen, hasChangedFiles, changesOpen, onOpenChange]);

  if (!hasTasks && !hasChangedFiles && !extraSlots) {
    return null;
  }

  return (
    <aside className="thread-hud" data-testid="thread-hud" aria-label={t('threadHudAria')}>
      <div className="thread-hud__strip">
        {extraSlots}
        {hasChangedFiles ? (
          <ThreadChangedFilesHudChip
            threadId={threadId}
            files={changedFiles}
            workspaceName={changedFilesWorkspaceName}
            onOpenTurnDiff={onOpenTurnDiff}
            onOpenFile={onOpenChangedFile}
            onOpenChange={setChangesOpen}
          />
        ) : null}
        {activeTaskList ? (
          <ThreadTasksHudChip
            threadId={threadId}
            taskList={activeTaskList}
            running={running}
            onOpenChange={setTasksOpen}
          />
        ) : null}
      </div>
    </aside>
  );
};
