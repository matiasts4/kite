import React, { useState, useRef } from 'react';
import { ArrowUp } from 'lucide-react';
import { useAgentUpdates } from '../../lib/agentUpdates';
import { Icon } from '../ui/Icon';
import { AgentUpdatesPopover } from './AgentUpdatesPopover';
import { useMessages } from '../../lib/i18n';
import { rightDockChromeMessages } from '../../lib/i18n/messages/rightDockChrome';
import './AgentUpdatesBadge.css';

export interface AgentUpdatesBadgeProps {
  className?: string;
}

export const AgentUpdatesBadge: React.FC<AgentUpdatesBadgeProps> = ({ className = '' }) => {
  const { t } = useMessages(rightDockChromeMessages);
  const { summary, activeJobs, isChecking, refresh } = useAgentUpdates();
  const [isOpen, setIsOpen] = useState(false);
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  const outdatedCount = summary?.outdatedCount ?? 0;

  // Discrete policy: Hide if 0 agents are outdated
  if (outdatedCount === 0) {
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

  const badgeTooltip =
    outdatedCount === 1
      ? t('agentUpdatesAvailableOne')
      : t('agentUpdatesAvailableMany', { count: outdatedCount });

  return (
    <div className={`agent-updates-container ${className}`.trim()}>
      <button
        ref={buttonRef}
        type="button"
        data-agent-updates-badge=""
        className="agent-updates-badge"
        aria-label={badgeTooltip}
        title={badgeTooltip}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        onClick={handleToggle}
      >
        <span className="agent-updates-badge__icon-wrap" aria-hidden="true">
          <Icon icon={ArrowUp} size={12} strokeWidth={2.25} className="agent-updates-badge__icon" />
        </span>

        <span className="agent-updates-badge__label" aria-hidden="true">
          {t('updatesBadgeLabel')}
        </span>

        <span className="agent-updates-badge__count">
          {outdatedCount}
        </span>
      </button>

      {isOpen && summary && (
        <AgentUpdatesPopover
          summary={summary}
          activeJobs={activeJobs}
          isChecking={isChecking}
          onRefresh={() => refresh(true)}
          onClose={() => setIsOpen(false)}
          anchorRect={anchorRect}
        />
      )}
    </div>
  );
};
