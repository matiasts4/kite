import React from 'react';
import { Clock, Folder } from 'lucide-react';
import { SelectMenu } from '../../ui/SelectMenu';

export interface AgentsFilterMenusProps {
  showWorkspaceFilter: boolean;
  workspaceFilter: 'all' | 'current';
  workspaceAriaLabel: string;
  allProjectsLabel: string;
  thisProjectLabel: string;
  onChangeWorkspaceFilter: (next: 'all' | 'current') => void;
  showHistoryFilter: boolean;
  historyValue: 'session' | 'all';
  historyAriaLabel: string;
  thisSessionLabel: string;
  allHistoryLabel: string;
  onChangeHistoryScope: (next: 'session' | 'all') => void;
}

/**
 * Compact dual-SelectMenu strip replacing stacked binary segmented switch boxes
 * for Workspace and Session History filters inside the RightDock Agents panel.
 */
export const AgentsFilterMenus: React.FC<AgentsFilterMenusProps> = ({
  showWorkspaceFilter,
  workspaceFilter,
  workspaceAriaLabel,
  allProjectsLabel,
  thisProjectLabel,
  onChangeWorkspaceFilter,
  showHistoryFilter,
  historyValue,
  historyAriaLabel,
  thisSessionLabel,
  allHistoryLabel,
  onChangeHistoryScope,
}) => {
  if (!showWorkspaceFilter && !showHistoryFilter) return null;

  return (
    <div className="subagent-global__filter-menus">
      {showWorkspaceFilter && (
        <SelectMenu
          label={workspaceAriaLabel}
          variant="toolbar"
          className="subagent-global__select"
          value={workspaceFilter}
          triggerIcon={<Folder size={11} />}
          rows={[
            { id: 'all', title: allProjectsLabel },
            { id: 'current', title: thisProjectLabel },
          ]}
          onSelect={(id) => onChangeWorkspaceFilter(id === 'current' ? 'current' : 'all')}
        />
      )}

      {showHistoryFilter && (
        <SelectMenu
          label={historyAriaLabel}
          variant="toolbar"
          className="subagent-global__select"
          value={historyValue}
          triggerIcon={<Clock size={11} />}
          rows={[
            { id: 'session', title: thisSessionLabel },
            { id: 'all', title: allHistoryLabel },
          ]}
          onSelect={(id) => onChangeHistoryScope(id === 'all' ? 'all' : 'session')}
        />
      )}
    </div>
  );
};
