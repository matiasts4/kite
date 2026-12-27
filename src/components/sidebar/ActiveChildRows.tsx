import React, { useEffect, useState } from 'react';
import { Square } from 'lucide-react';
import { BrandLogo } from '../ui/BrandLogo';
import { AgentStatusIndicator } from '../ui/AgentStatusIndicator';
import { SubagentRoleIcon } from '../ui/SubagentRoleIcon';
import {
  getActiveSubagentInspection,
  openSubagentInRightDock,
  SUBAGENT_INSPECTION_CHANGE_EVENT,
  type OpenRightDockSubagentDetail,
} from '../../lib/subagentNav';
import { stopSubagentRun } from '../../lib/ipc/chat';
import { partitionSidebarChildRows } from '../../lib/subagentIdentity/subagentOrchestrationState';
import { normalizeProviderEngine } from '../../lib/subagentIdentity/subagentPresentation';
import { useMessages } from '../../lib/i18n/react';
import { sidebarNavigationMessages } from '../../lib/i18n/messages/sidebarNavigation';
import {
  humanizeActivityText,
  plainPreviewLine,
} from '../views/chat/subagentRunHelpers';
import {
  childDisplayLabel,
  classifyChildAttention,
  type ChildAttentionKind,
} from '../views/chat/threadInteraction';
import type { SidebarChildSubagentItem } from './types';

export const DEFAULT_VISIBLE_CHILD_ROWS = 3;

export interface ActiveChildRowsProps {
  parentId: string;
  parentTitle: string;
  workspaceId?: string | null;
  childrenList: SidebarChildSubagentItem[];
  selectedThreadId?: string | null;
  onSelectParent?: (parentId: string) => void;
}

function useActiveInspection(): OpenRightDockSubagentDetail | null {
  const [active, setActive] = useState<OpenRightDockSubagentDetail | null>(() =>
    getActiveSubagentInspection(),
  );
  useEffect(() => {
    const handler = (ev: Event) => {
      setActive((ev as CustomEvent<OpenRightDockSubagentDetail | null>).detail ?? null);
    };
    window.addEventListener(SUBAGENT_INSPECTION_CHANGE_EVENT, handler);
    return () => window.removeEventListener(SUBAGENT_INSPECTION_CHANGE_EVENT, handler);
  }, []);
  return active;
}

/** Nested active or attention-needing child subagent rows rendered under a parent thread. */
export const ActiveChildRows: React.FC<ActiveChildRowsProps> = React.memo(({
  parentId,
  parentTitle,
  workspaceId,
  childrenList,
  selectedThreadId,
  onSelectParent,
}) => {
  const [showAll, setShowAll] = useState(false);
  const [showSettled, setShowSettled] = useState(false);
  const [hoveredRowId, setHoveredRowId] = useState<string | null>(null);
  const [focusedRowId, setFocusedRowId] = useState<string | null>(null);
  const [stoppingIds, setStoppingIds] = useState<Record<string, boolean>>({});
  const activeInspection = useActiveInspection();
  const { t } = useMessages(sidebarNavigationMessages);

  const getAttentionLabel = (kind: ChildAttentionKind): string => {
    switch (kind) {
      case 'approval':
        return t('childAttentionApproval');
      case 'input':
        return t('childAttentionInput');
      case 'running':
        return t('childAttentionRunning');
      case 'blocked':
        return t('childAttentionBlocked');
    }
  };

  const partition = partitionSidebarChildRows(childrenList, {
    expanded: showSettled,
  });

  useEffect(() => {
    if (partition.activeRows.length <= DEFAULT_VISIBLE_CHILD_ROWS && showAll) {
      setShowAll(false);
    }
  }, [partition.activeRows.length, showAll]);

  useEffect(() => {
    if (!partition.showSummaryPill && showSettled) {
      setShowSettled(false);
    }
  }, [partition.showSummaryPill, showSettled]);

  if (childrenList.length === 0) return null;

  const activeHasOverflow =
    !showSettled && partition.activeRows.length > DEFAULT_VISIBLE_CHILD_ROWS;
  const visibleChildren = activeHasOverflow && !showAll
    ? partition.activeRows.slice(0, DEFAULT_VISIBLE_CHILD_ROWS)
    : partition.visible;
  const hiddenCount = partition.activeRows.length - Math.min(partition.activeRows.length, visibleChildren.length);

  const handleStopChild = async (
    ev: React.MouseEvent<HTMLButtonElement>,
    subagentId: string,
    rowKey: string,
  ) => {
    ev.stopPropagation();
    if (stoppingIds[rowKey]) return;
    setStoppingIds((prev) => ({ ...prev, [rowKey]: true }));
    try {
      await stopSubagentRun(parentId, subagentId);
    } catch (error) {
      console.warn('[ActiveChildRows] Failed to stop child subagent', {
        parentId,
        subagentId,
        error,
      });
    } finally {
      setStoppingIds((prev) => {
        const next = { ...prev };
        delete next[rowKey];
        return next;
      });
    }
  };

  return (
    <div
      className="chat-thread-children"
      role="group"
      aria-label={t('activeSubagentsFor', { title: parentTitle })}
    >
      {visibleChildren.map((child) => {
        const rowKey = child.subagentId || child.id;
        const attention = classifyChildAttention(child);
        const statusLabel = getAttentionLabel(attention);
        const label = childDisplayLabel(child);
        const activityPreview = child.latestActivity
          ? plainPreviewLine(humanizeActivityText(child.latestActivity))
          : '';
        const showActivity = Boolean(
          activityPreview && activityPreview.toLowerCase() !== label.toLowerCase(),
        );
        const childThreadId =
          child.childThreadId ?? (child.subagentId ? undefined : child.id);
        const isInspected = Boolean(
          activeInspection &&
            activeInspection.threadId === parentId &&
            ((child.subagentId && activeInspection.subagentId === child.subagentId) ||
              (childThreadId && activeInspection.childThreadId === childThreadId)),
        );
        const dotMod =
          attention === 'approval' || attention === 'input' || attention === 'blocked'
            ? 'waiting'
            : 'settled';
        const rawChildStatus = (child.status ?? '').trim().toLowerCase();
        const hasPendingApproval =
          Boolean(child.pendingApproval) ||
          rawChildStatus === 'pendingapproval' ||
          rawChildStatus === 'pending_approval' ||
          rawChildStatus === 'waiting_approval' ||
          rawChildStatus === 'waitingapproval' ||
          rawChildStatus === 'awaiting_approval';
        const hasPendingUserInput =
          Boolean(child.pendingUserInput) ||
          rawChildStatus === 'needsinput' ||
          rawChildStatus === 'needs_input' ||
          rawChildStatus === 'waiting_input' ||
          rawChildStatus === 'waitinginput' ||
          rawChildStatus === 'awaiting_input';
        const iconStatus = hasPendingApproval
          ? 'waiting_approval'
          : hasPendingUserInput
            ? 'waiting_input'
            : attention === 'running'
              ? 'running'
              : rawChildStatus === 'completed' || rawChildStatus === 'done'
                ? 'completed'
                : rawChildStatus === 'failed' || rawChildStatus === 'error'
                  ? 'failed'
                  : rawChildStatus === 'killed' ||
                      rawChildStatus === 'cancelled' ||
                      rawChildStatus === 'stopped'
                    ? 'stopped'
                    : 'waiting';
        const leadingHasProviderLogo =
          normalizeProviderEngine(child.provider, child.model) !== null;
        const canStopChild =
          Boolean(child.subagentId) &&
          (iconStatus === 'running' ||
            iconStatus === 'waiting_approval' ||
            iconStatus === 'waiting_input' ||
            iconStatus === 'waiting');
        const showStopControl =
          canStopChild && (hoveredRowId === rowKey || focusedRowId === rowKey);

        return (
          <div
            key={rowKey}
            className="chat-thread-child-row-wrap"
            style={{
              display: 'flex',
              alignItems: 'center',
              minWidth: 0,
            }}
            onMouseEnter={() => setHoveredRowId(rowKey)}
            onMouseLeave={() => setHoveredRowId((prev) => (prev === rowKey ? null : prev))}
            onFocus={() => setFocusedRowId(rowKey)}
            onBlur={(ev) => {
              if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) {
                setFocusedRowId((prev) => (prev === rowKey ? null : prev));
              }
            }}
          >
            <button
              type="button"
              className={`chat-thread-child-row chat-thread-child-row--${attention}${
                showActivity ? ' chat-thread-child-row--with-activity' : ''
              }${
                isInspected ? ' chat-thread-child-row--inspected' : ''
              }`}
              style={{ flex: '1 1 auto', minWidth: 0 }}
              aria-label={`${label}, ${statusLabel}`}
              title={
                showActivity
                  ? t('inspectSubagentWithActivity', {
                      label,
                      provider: child.provider || 'antigravity',
                      activity: activityPreview,
                    })
                  : t('inspectSubagentInDock', {
                      label,
                      provider: child.provider || 'antigravity',
                    })
              }
              onClick={() => {
                if (selectedThreadId !== parentId) {
                  onSelectParent?.(parentId);
                }
                openSubagentInRightDock({
                  threadId: parentId,
                  subagentId: child.subagentId ?? undefined,
                  childThreadId,
                  mode:
                    child.swarmId && !child.subagentId && !childThreadId
                      ? 'swarm'
                      : 'subagent',
                  swarmId: child.swarmId ?? undefined,
                  workspaceId: workspaceId ?? undefined,
                });
              }}
            >
              <SubagentRoleIcon
                scope="subagent"
                provider={child.provider}
                model={child.model}
                typeName={child.typeName}
                role={label}
                id={rowKey}
                status={iconStatus}
                hasPendingApproval={hasPendingApproval}
                hasPendingUserInput={hasPendingUserInput}
                size={16}
              />
              {child.provider && !leadingHasProviderLogo ? (
                <BrandLogo
                  engine={child.provider}
                  size={11}
                  className="chat-thread-row__logo"
                />
              ) : null}
              <span className="chat-thread-child-row__copy">
                <span className="chat-thread-child-row__title">{label}</span>
                {showActivity && (
                  <span className="chat-thread-child-row__activity">{activityPreview}</span>
                )}
              </span>
              {attention === 'running' ? (
                <AgentStatusIndicator status="running" size={11} />
              ) : (
                <span className="chat-thread-child-row__attention">
                  <i aria-hidden="true" className={`chat-thread-row__dot chat-thread-row__dot--${dotMod}`} />
                  <span className={`chat-thread-child-row__status chat-thread-child-row__status--${attention}`}>
                    {statusLabel}
                  </span>
                </span>
              )}
            </button>
            <span
              className="chat-thread-child-row__stop-slot"
              style={{
                flex: '0 0 22px',
                width: '22px',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              {canStopChild ? (
                <button
                  type="button"
                  className="chat-thread-child-row__stop-btn"
                  data-testid="sidebar-child-stop-btn"
                  aria-label={`Stop ${label}`}
                  title={`Stop ${label}`}
                  disabled={Boolean(stoppingIds[rowKey])}
                  style={{
                    width: '20px',
                    height: '20px',
                    padding: 0,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    border: 'none',
                    borderRadius: 'var(--vl-radius-sm)',
                    background: 'transparent',
                    color: 'var(--text-secondary)',
                    cursor: 'pointer',
                    opacity: showStopControl ? 1 : 0,
                    pointerEvents: showStopControl ? 'auto' : 'none',
                    transition: 'opacity 120ms ease',
                  }}
                  onClick={(ev) => {
                    void handleStopChild(ev, child.subagentId!, rowKey);
                  }}
                >
                  <Square size={9} strokeWidth={2} fill="currentColor" aria-hidden="true" />
                </button>
              ) : null}
            </span>
          </div>
        );
      })}

      {activeHasOverflow && (
        <button
          type="button"
          className="chat-thread-children__more"
          aria-expanded={showAll}
          onClick={() => setShowAll((prev) => !prev)}
        >
          {showAll ? t('showLess') : t('moreCount', { count: hiddenCount })}
        </button>
      )}

      {partition.showSummaryPill && (
        <div
          className="chat-thread-children__fold-slot"
          data-preserve-slot={partition.preserveSlot ? 'true' : undefined}
          style={{
            minHeight: '24px',
            display: 'flex',
            alignItems: 'center',
          }}
        >
          <button
            type="button"
            className="chat-thread-children__more"
            data-testid="sidebar-child-fold-pill"
            aria-expanded={partition.ariaExpanded}
            onClick={() => setShowSettled((prev) => !prev)}
          >
            {partition.summaryLabel}
          </button>
        </div>
      )}
    </div>
  );
});
ActiveChildRows.displayName = 'ActiveChildRows';
