import React, { useState, useRef } from 'react';
import { ArrowUpRightIcon } from '@canto-ui/icons';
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
    <div className={`agent-updates-container canto-kite-scope ${className}`.trim()}>
      <button
        ref={buttonRef}
        type="button"
        data-agent-updates-badge=""
        data-slot="agent-updates-pill"
        data-edition="renewed"
        data-active={isOpen ? 'true' : undefined}
        data-has-updates="true"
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
          <ArrowUpRightIcon size={13} className="agent-updates-badge__icon lucide" />
        </span>

        <span className="agent-updates-badge__label" aria-hidden="true">
          {t('updatesBadgeLabel')}
        </span>

        <span
          data-slot="agent-updates-count"
          className="agent-updates-badge__count canto-tabular"
        >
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
