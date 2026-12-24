import React, { forwardRef, useCallback, useEffect, useRef, useState } from 'react';
import { PauseCircle } from 'lucide-react';
import { AgentHoverCard } from './AgentHoverCard';
import './agent-cockpit.css';

export type SidebarAgentRowStatus =
  | 'healthy'
  | 'idle'
  | 'needs_you'
  | 'running'
  | 'error'
  | 'usage_limit_paused';

export interface SidebarAgentRowProps {
  agentId: string;
  name: string;
  summary: string;
  status?: SidebarAgentRowStatus;
  needsYouCount?: number;
  activeModel?: string | null;
  lastActivityLabel?: string | null;
  active?: boolean;
  avatar?: React.ReactNode;
  hoverActions?: React.ReactNode;
  hoverDelayMs?: number;
  onSelect?: (agentId: string) => void;
}

const STATUS_LABELS: Record<SidebarAgentRowStatus, string> = {
  healthy: 'Healthy',
  idle: 'Idle',
  needs_you: 'Needs you',
  running: 'Running',
  error: 'Error',
  usage_limit_paused: 'Usage limit paused',
};

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'A';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

export const SidebarAgentRow = forwardRef<HTMLDivElement, SidebarAgentRowProps>(
  function SidebarAgentRow(
    {
      agentId,
      name,
      summary,
      status = 'healthy',
      needsYouCount = 0,
      activeModel,
      lastActivityLabel,
      active = false,
      avatar,
      hoverActions,
      hoverDelayMs = 350,
      onSelect,
    },
    ref,
  ) {
    const [hoverCardAnchor, setHoverCardAnchor] = useState<HTMLElement | null>(null);
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const clearTimer = useCallback(() => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    }, []);

    const dismissHoverCard = useCallback(() => {
      clearTimer();
      setHoverCardAnchor(null);
    }, [clearTimer]);

    const scheduleHoverCard = useCallback((anchorEl: HTMLElement) => {
      clearTimer();
      timerRef.current = setTimeout(() => {
        setHoverCardAnchor(anchorEl);
        timerRef.current = null;
      }, hoverDelayMs);
    }, [clearTimer, hoverDelayMs]);

    useEffect(() => clearTimer, [clearTimer]);

    useEffect(() => {
      if (!hoverCardAnchor) return undefined;
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') dismissHoverCard();
      };
      const onScroll = () => dismissHoverCard();
      window.addEventListener('keydown', onKeyDown);
      window.addEventListener('scroll', onScroll, { passive: true, capture: true });
      return () => {
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('scroll', onScroll, true);
      };
    }, [dismissHoverCard, hoverCardAnchor]);

    const hasExceptionIndicator =
      status === 'needs_you' ||
      status === 'running' ||
      status === 'error' ||
      status === 'usage_limit_paused';

    const showNeedsYouBadge = needsYouCount > 0 && status !== 'healthy' && status !== 'idle';

    return (
      <div
        ref={ref}
        className="ck-agent-row"
        data-agent-id={agentId}
        data-active={active ? 'true' : 'false'}
        data-status={status}
        onPointerEnter={(e) => scheduleHoverCard(e.currentTarget)}
        onMouseEnter={(e) => scheduleHoverCard(e.currentTarget)}
        onPointerLeave={dismissHoverCard}
        onMouseLeave={dismissHoverCard}
      >
        <button
          type="button"
          className="ck-agent-row__main"
          onClick={() => onSelect?.(agentId)}
        >
          <span
            className="ck-agent-row__avatar"
            data-gaze-tracking="false"
            aria-hidden="true"
          >
            {avatar ?? getInitials(name)}
            {hasExceptionIndicator && (
              <span
                className="ck-agent-row__indicator"
                data-status-indicator={status}
                title={STATUS_LABELS[status]}
              >
                {status === 'usage_limit_paused' ? (
                  <PauseCircle size={12} aria-hidden="true" />
                ) : (
                  <span className={`ck-agent-row__dot ck-agent-row__dot--${status}`} />
                )}
              </span>
            )}
          </span>
          <span className="ck-agent-row__lines">
            <span className="ck-agent-row__line1">
              <span className="ck-agent-row__name">{name}</span>
              {(showNeedsYouBadge || status === 'needs_you') && needsYouCount > 0 && (
                <span className="ck-count-badge ck-count-badge--warn">
                  {needsYouCount}
                </span>
              )}
            </span>
            <span className="ck-agent-row__summary">{summary}</span>
          </span>
        </button>

        {hoverActions && (
          <div className="ck-agent-row__actions">{hoverActions}</div>
        )}

        {hoverCardAnchor && (
          <AgentHoverCard
            anchorEl={hoverCardAnchor}
            name={name}
            statusLabel={STATUS_LABELS[status]}
            needsYouCount={needsYouCount}
            activeModel={activeModel}
            lastActivityLabel={lastActivityLabel}
            summary={summary}
          />
        )}
      </div>
    );
  },
);
