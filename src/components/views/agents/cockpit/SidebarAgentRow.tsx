import React, { forwardRef, useCallback, useEffect, useRef, useState } from 'react';
import { PauseCircle } from 'lucide-react';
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
    const [hoverCardOpen, setHoverCardOpen] = useState(false);
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const clearTimer = useCallback(() => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    }, []);

    const dismissHoverCard = useCallback(() => {
      clearTimer();
      setHoverCardOpen(false);
    }, [clearTimer]);

    const scheduleHoverCard = useCallback(() => {
      clearTimer();
      timerRef.current = setTimeout(() => {
        setHoverCardOpen(true);
        timerRef.current = null;
      }, hoverDelayMs);
    }, [clearTimer, hoverDelayMs]);

    useEffect(() => clearTimer, [clearTimer]);

    useEffect(() => {
      if (!hoverCardOpen) return undefined;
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
    }, [dismissHoverCard, hoverCardOpen]);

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
        onPointerEnter={scheduleHoverCard}
        onMouseEnter={scheduleHoverCard}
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

        {hoverCardOpen && (
          <div role="tooltip" className="ck-hover-card">
            <div className="ck-hover-card__title">{name}</div>
            <div className="ck-hover-card__meta">
              <span>{STATUS_LABELS[status]}</span>
              <span>{needsYouCount} needs you</span>
            </div>
            {activeModel && (
              <div className="ck-hover-card__meta">
                <span>Model</span>
                <span>{activeModel}</span>
              </div>
            )}
            {lastActivityLabel && (
              <div className="ck-hover-card__meta">
                <span>Last active</span>
                <span>{lastActivityLabel}</span>
              </div>
            )}
            <div className="ck-hover-card__summary">{summary}</div>
          </div>
        )}
      </div>
    );
  },
);
