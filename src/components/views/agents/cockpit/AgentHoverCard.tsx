import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const CARD_WIDTH = 240;
const CARD_ESTIMATED_HEIGHT = 128;
const CARD_GAP = 8;
const VIEWPORT_PADDING = 8;

function computeHoverCardCoords(
  anchorEl: HTMLElement,
  cardHeight: number,
): { left: number; top: number } {
  const rect = anchorEl.getBoundingClientRect();
  const preferredLeft = rect.right + CARD_GAP;
  const maxRight = window.innerWidth - VIEWPORT_PADDING;
  const left =
    preferredLeft + CARD_WIDTH <= maxRight
      ? preferredLeft
      : Math.max(VIEWPORT_PADDING, rect.left - CARD_WIDTH - CARD_GAP);
  const maxTop = Math.max(
    VIEWPORT_PADDING,
    window.innerHeight - cardHeight - VIEWPORT_PADDING,
  );
  const top = Math.max(VIEWPORT_PADDING, Math.min(rect.top, maxTop));
  return { left, top };
}

export interface AgentHoverCardProps {
  anchorEl: HTMLElement | null;
  name: string;
  statusLabel: string;
  needsYouCount?: number;
  activeModel?: string | null;
  lastActivityLabel?: string | null;
  summary: string;
}

/**
 * Portaled hover summary card anchored beside a sidebar agent row so overflow-clipped
 * scroll containers neither crop the tooltip nor inflate scrollable height.
 */
export const AgentHoverCard: React.FC<AgentHoverCardProps> = ({
  anchorEl,
  name,
  statusLabel,
  needsYouCount = 0,
  activeModel,
  lastActivityLabel,
  summary,
}) => {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(() => {
    if (typeof window === 'undefined' || !anchorEl || !anchorEl.isConnected) return null;
    return computeHoverCardCoords(anchorEl, CARD_ESTIMATED_HEIGHT);
  });

  useLayoutEffect(() => {
    if (typeof window === 'undefined' || !anchorEl || !anchorEl.isConnected) {
      setCoords(null);
      return;
    }
    const measuredHeight =
      cardRef.current?.getBoundingClientRect().height || CARD_ESTIMATED_HEIGHT;
    const next = computeHoverCardCoords(anchorEl, measuredHeight);
    setCoords((prev) =>
      prev && prev.left === next.left && prev.top === next.top ? prev : next,
    );
  }, [anchorEl, name, statusLabel, needsYouCount, activeModel, lastActivityLabel, summary]);

  if (typeof document === 'undefined' || !anchorEl || !anchorEl.isConnected || !coords) {
    return null;
  }

  return createPortal(
    <div
      ref={cardRef}
      role="tooltip"
      className="ck-hover-card"
      style={{ left: `${coords.left}px`, top: `${coords.top}px` }}
    >
      <div className="ck-hover-card__title">{name}</div>
      <div className="ck-hover-card__meta">
        <span>{statusLabel}</span>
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
    </div>,
    document.body,
  );
};
