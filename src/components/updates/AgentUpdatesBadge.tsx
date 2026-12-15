import React, { useState, useRef } from 'react';
import { ArrowUpRightIcon } from '@canto-ui/icons';
import { RefreshCw } from 'lucide-react';
import { Icon } from '../ui/Icon';
import { useAgentUpdates } from '../../lib/agentUpdates';
import { AgentUpdatesPopover } from './AgentUpdatesPopover';
import { useMessages } from '../../lib/i18n';
import { rightDockChromeMessages } from '../../lib/i18n/messages/rightDockChrome';
import './AgentUpdatesBadge.css';

export interface AgentUpdatesBadgeProps {
  className?: string;
}

export const AgentUpdatesBadge: React.FC<AgentUpdatesBadgeProps> = ({ className = '' }) => {
  const { t } = useMessages(rightDockChromeMessages);
  const {
    summary,
    activeJobs = {},
    isChecking = false,
    refresh,
    autoUpdate = false,
    setAutoUpdate,
  } = useAgentUpdates();
  const [isOpen, setIsOpen] = useState(false);
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  const outdatedCount = summary?.outdatedCount ?? 0;
  const updateJobs = Object.values(activeJobs).filter((job) => job.action === 'update');
  const runningUpdateCount = updateJobs.filter((job) => job.status === 'running').length;
  const failedUpdateCount = updateJobs.filter((job) => job.status === 'failed').length;

  // Discrete policy: Hide if 0 tracked agents are outdated and no update job is active/failed
  if (outdatedCount === 0 && runningUpdateCount === 0 && failedUpdateCount === 0 && !isOpen) {
    return null;
  }

  const handleToggle = () => {
    if (!isOpen && buttonRef.current) {
      setAnchorRect(buttonRef.current.getBoundingClientRect());
      setIsOpen(true);
    } else {
      setIsOpen(false);
    }
  };

  const isUpdatingNow = runningUpdateCount > 0;
  const displayCount = isUpdatingNow
    ? Math.max(outdatedCount, runningUpdateCount)
    : outdatedCount > 0
      ? outdatedCount
      : failedUpdateCount;

  const badgeTooltip = isUpdatingNow
    ? runningUpdateCount === 1
      ? t('agentUpdatesRunningOne')
      : t('agentUpdatesRunningMany', { count: runningUpdateCount })
    : outdatedCount > 0
      ? outdatedCount === 1
        ? t('agentUpdatesAvailableOne')
        : t('agentUpdatesAvailableMany', { count: outdatedCount })
      : failedUpdateCount === 1
        ? t('agentUpdatesFailedOne')
        : t('agentUpdatesFailedMany', { count: failedUpdateCount });

  return (
    <div className={`agent-updates-container canto-kite-scope ${className}`.trim()}>
      <button
        ref={buttonRef}
        type="button"
        data-agent-updates-badge=""
        data-slot="agent-updates-pill"
        data-edition="renewed"
        data-active={isOpen ? 'true' : undefined}
        data-updating={isUpdatingNow ? 'true' : undefined}
        data-has-updates={outdatedCount > 0 ? 'true' : undefined}
        className="agent-updates-badge canto-updates-pill canto-focus"
        aria-label={badgeTooltip}
        title={badgeTooltip}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        onClick={handleToggle}
        style={{
          height: 'var(--vl-control-sm, 26px)',
          minHeight: 'var(--vl-control-sm, 26px)',
        }}
      >
        <span
          aria-hidden="true"
          data-slot="agent-updates-dot"
          className="canto-updates-pill__dot"
        />

        <span
          className="agent-updates-badge__icon-wrap canto-updates-pill__arrow"
          aria-hidden="true"
        >
          {isUpdatingNow ? (
            <Icon icon={RefreshCw} size={12} className="agent-updates-badge__icon tp-spin" />
          ) : (
            <ArrowUpRightIcon size={13} className="agent-updates-badge__icon lucide" />
          )}
        </span>

        <span className="agent-updates-badge__label" aria-hidden="true">
          {isUpdatingNow ? t('updatingBadgeLabel') : t('updatesBadgeLabel')}
        </span>

        {displayCount > 0 && (
          <span
            data-slot="agent-updates-count"
            className="agent-updates-badge__count canto-tabular"
          >
            {displayCount}
          </span>
        )}
      </button>

      {isOpen && summary && (
        <AgentUpdatesPopover
          summary={summary}
          activeJobs={activeJobs}
          isChecking={isChecking}
          autoUpdate={autoUpdate}
          onToggleAutoUpdate={(enabled) => setAutoUpdate?.(enabled)}
          onRefresh={() => refresh(true)}
          onClose={() => setIsOpen(false)}
          anchorRect={anchorRect}
        />
      )}
    </div>
  );
};
