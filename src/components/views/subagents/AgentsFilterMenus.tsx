import React from 'react';
import { Clock, Filter, Folder } from 'lucide-react';
import { SelectMenu } from '../../ui/SelectMenu';

export interface AgentsStatusFilterOption {
  id: string;
  label: string;
}

export interface AgentsFilterMenusProps {
  statusFilter?: string;
  statusAriaLabel?: string;
  statusOptions?: AgentsStatusFilterOption[];
  onChangeStatusFilter?: (next: string) => void;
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
 * Unified compact SelectMenu toolbar replacing stacked segmented switch boxes
 * for Status, Workspace, and Session History filters inside the RightDock Agents panel.
 */
export const AgentsFilterMenus: React.FC<AgentsFilterMenusProps> = ({
  statusFilter,
  statusAriaLabel,
  statusOptions,
  onChangeStatusFilter,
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
  const showStatusFilter = Boolean(statusOptions && statusOptions.length > 0 && onChangeStatusFilter);
  if (!showStatusFilter && !showWorkspaceFilter && !showHistoryFilter) return null;

  return (
    <div className="subagent-global__filter-menus">
      {showStatusFilter && statusOptions && onChangeStatusFilter && (
        <SelectMenu
          label={statusAriaLabel || 'Filter status'}
          variant="toolbar"
          className="subagent-global__select"
          value={statusFilter ?? statusOptions[0].id}
          triggerIcon={<Filter size={11} />}
          rows={statusOptions.map((opt) => ({ id: opt.id, title: opt.label }))}
          onSelect={onChangeStatusFilter}
        />
      )}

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
