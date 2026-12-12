import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  Check,
  ChevronDown,
  Copy,
  FileDiff,
  GitBranch,
  MessageSquare,
  RefreshCw,
  Server,
  Settings2,
  ShieldAlert,
} from 'lucide-react';
import type { RemoteNodeInfo } from '../../../lib/ipc/remote';
import type { RemoteWorkspaceTab } from '../../../lib/remoteNodeNav';
import {
  buildGitPullCommand,
  copyTextToClipboard,
  getNodeStatusLabel,
  normalizeNodeStatus,
  type TranslateFn,
} from './remoteWorkspaceUtils';

export interface RemoteWorkspaceHeaderProps {
  nodes: RemoteNodeInfo[];
  effectiveNodeId: string;
  activeNode: RemoteNodeInfo | null;
  activeStatus: string;
  currentBranch: string | null;
  activeTab: RemoteWorkspaceTab;
  pendingApprovalsCount: number;
  changesCount: number;
  isSyncBusy: boolean;
  sessionLoading: boolean;
  onSelectNode: (nodeId: string) => void;
  onSwitchTab: (tab: RemoteWorkspaceTab) => void;
  onSyncConfig: () => Promise<void>;
  onRefresh: () => Promise<void>;
  onManageNodes: () => void;
  onClose: () => void;
  t: TranslateFn;
}

export const RemoteWorkspaceHeader: React.FC<RemoteWorkspaceHeaderProps> = ({
  nodes,
  effectiveNodeId,
  activeNode,
  activeStatus,
  currentBranch,
  activeTab,
  pendingApprovalsCount,
  changesCount,
  isSyncBusy,
  sessionLoading,
  onSelectNode,
  onSwitchTab,
  onSyncConfig,
  onRefresh,
  onManageNodes,
  onClose,
  t,
}) => {
  const [copiedBranchPull, setCopiedBranchPull] = useState(false);
  const [nodeMenuOpen, setNodeMenuOpen] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nodeMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!nodeMenuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (!nodeMenuRef.current?.contains(event.target as Node)) {
        setNodeMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setNodeMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [nodeMenuOpen]);

  const canonicalStatus = normalizeNodeStatus(activeStatus);
  const hasMultipleNodes = nodes.length > 1;

  const handleCopyBranchPull = async () => {
    const cmd = buildGitPullCommand(currentBranch);
    const ok = await copyTextToClipboard(cmd);
    if (!ok) return;
    setCopiedBranchPull(true);
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = setTimeout(() => {
      setCopiedBranchPull(false);
    }, 2000);
  };

  return (
    <header className="remote-ws__header" role="toolbar" aria-label={t('viewTitle')}>
      <div className="remote-ws__header-lead">
        {/* Signature remote node identity + compact switcher popover */}
        <div className="remote-ws__menu-anchor" ref={nodeMenuRef}>
          <button
            type="button"
            onClick={() => {
              if (hasMultipleNodes) setNodeMenuOpen((prev) => !prev);
            }}
            aria-haspopup={hasMultipleNodes ? 'menu' : undefined}
            aria-expanded={hasMultipleNodes ? nodeMenuOpen : undefined}
            aria-label={t('nodeSwitcherLabel')}
            data-testid="remote-node-picker-trigger"
            className={
              hasMultipleNodes
                ? 'remote-ws__node-trigger remote-ws__node-trigger--interactive'
                : 'remote-ws__node-trigger'
            }
          >
            <span
              aria-hidden="true"
              data-status={canonicalStatus}
              className="remote-ws__status-dot"
            />
            <Server size={13} strokeWidth={1.6} aria-hidden="true" className="remote-ws__node-icon" />
            <span className="remote-ws__node-title">
              {activeNode?.name || t('nodeSwitcherPlaceholder')}
            </span>
            {activeNode?.latencyMs != null && (
              <span
                data-testid="remote-active-latency"
                className="remote-ws__header-latency"
              >
                {t('latencyBadge', { ms: activeNode.latencyMs })}
              </span>
            )}
            {hasMultipleNodes && (
              <ChevronDown
                size={12}
                aria-hidden="true"
                className={
                  nodeMenuOpen
                    ? 'remote-ws__chevron remote-ws__chevron--open'
                    : 'remote-ws__chevron'
                }
              />
            )}
          </button>

          {nodeMenuOpen && hasMultipleNodes && (
            <div
              role="menu"
              aria-label={t('nodeSwitcherLabel')}
              data-testid="remote-node-picker-menu"
              className="remote-ws__popover-menu remote-ws__popover-menu--nodes"
            >
              {nodes.map((node) => {
                const selected = node.id === effectiveNodeId;
                const nodeStatus = normalizeNodeStatus(node.status);
                return (
                  <button
                    key={node.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    onClick={() => {
                      setNodeMenuOpen(false);
                      onSelectNode(node.id);
                    }}
                    data-testid={`remote-node-switcher-${node.id}`}
                    className={
                      selected
                        ? 'remote-ws__popover-item is-selected'
                        : 'remote-ws__popover-item'
                    }
                  >
                    <span
                      aria-hidden="true"
                      data-status={nodeStatus}
                      className="remote-ws__status-dot"
                    />
                    <span className="remote-ws__popover-item-copy">
                      <span className="remote-ws__truncate">{node.name}</span>
                      {node.hostName && (
                        <span className="remote-ws__popover-item-sub remote-ws__truncate">
                          {node.hostName}
                        </span>
                      )}
                    </span>
                    {node.latencyMs != null && (
                      <span className="remote-ws__popover-item-meta">
                        {t('latencyBadge', { ms: node.latencyMs })}
                      </span>
                    )}
                    {selected && (
                      <Check size={12} aria-hidden="true" className="remote-ws__popover-check" />
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <span
          data-testid="remote-active-status-badge"
          data-status={canonicalStatus}
          className="remote-ws__header-status"
        >
          {getNodeStatusLabel(activeStatus, t)}
        </span>

        {currentBranch && (
          <>
            <span className="remote-ws__bar-sep" aria-hidden="true" />
            <div className="remote-ws__branch-group">
              <span
                data-testid="remote-active-branch-badge"
                className="remote-ws__branch-label"
                title={currentBranch}
              >
                <GitBranch size={12} strokeWidth={1.6} aria-hidden="true" className="remote-ws__branch-icon" />
                <span className="remote-ws__truncate">{currentBranch}</span>
              </span>
              <button
                type="button"
                onClick={() => void handleCopyBranchPull()}
                data-testid="remote-header-copy-git-pull"
                title={buildGitPullCommand(currentBranch)}
                className="remote-ws__chrome-btn remote-ws__chrome-btn--compact"
              >
                {copiedBranchPull ? (
                  <>
                    <Check size={12} aria-hidden="true" className="remote-ws__check-icon" />
                    <span className="remote-ws__action-label">{t('copiedGitPull')}</span>
                  </>
                ) : (
                  <>
                    <Copy size={12} aria-hidden="true" />
                    <span className="remote-ws__action-label">{t('copyGitPull')}</span>
                  </>
                )}
              </button>
            </div>
          </>
        )}
      </div>

      {/* Unified segmented navigation tabs inside the single header */}
      <div
        role="tablist"
        aria-label={t('viewTitle')}
        className="remote-ws__segmented-tabs"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'thread'}
          onClick={() => onSwitchTab('thread')}
          data-testid="remote-tab-thread"
          className={
            activeTab === 'thread'
              ? 'remote-ws__seg-tab is-active'
              : 'remote-ws__seg-tab'
          }
        >
          <MessageSquare size={13} strokeWidth={1.6} aria-hidden="true" />
          <span>{t('tabThread')}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'approvals'}
          onClick={() => onSwitchTab('approvals')}
          data-testid="remote-tab-approvals"
          className={
            activeTab === 'approvals'
              ? 'remote-ws__seg-tab is-active'
              : 'remote-ws__seg-tab'
          }
        >
          <ShieldAlert size={13} strokeWidth={1.6} aria-hidden="true" />
          <span>{t('tabApprovals')}</span>
          {pendingApprovalsCount > 0 && (
            <span className="remote-ws__seg-count remote-ws__seg-count--amber">
              {pendingApprovalsCount}
            </span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'changes'}
          onClick={() => onSwitchTab('changes')}
          data-testid="remote-tab-changes"
          className={
            activeTab === 'changes'
              ? 'remote-ws__seg-tab is-active'
              : 'remote-ws__seg-tab'
          }
        >
          <FileDiff size={13} strokeWidth={1.6} aria-hidden="true" />
          <span>{t('tabChanges')}</span>
          {changesCount > 0 && (
            <span className="remote-ws__seg-count">{changesCount}</span>
          )}
        </button>
      </div>

      <div className="remote-ws__header-actions">
        <button
          type="button"
          disabled={!effectiveNodeId || isSyncBusy}
          onClick={() => void onSyncConfig()}
          data-testid="remote-sync-config-btn"
          title={t('syncConfigButton')}
          className="remote-ws__chrome-btn"
        >
          <ArrowLeftRight size={13} strokeWidth={1.6} aria-hidden="true" />
          <span className="remote-ws__action-label">
            {isSyncBusy ? t('syncingConfig') : t('syncConfigButton')}
          </span>
        </button>

        <button
          type="button"
          disabled={!effectiveNodeId || sessionLoading}
          onClick={() => void onRefresh()}
          data-testid="remote-refresh-btn"
          title={t('refreshButton')}
          aria-label={sessionLoading ? t('refreshingButton') : t('refreshButton')}
          className="remote-ws__chrome-btn remote-ws__chrome-btn--icon"
        >
          <RefreshCw
            size={13}
            strokeWidth={1.6}
            aria-hidden="true"
            className={sessionLoading ? 'remote-ws__icon--spin' : undefined}
          />
        </button>

        <button
          type="button"
          onClick={onManageNodes}
          data-testid="remote-manage-nodes-btn"
          title={t('manageNodesButton')}
          aria-label={t('manageNodesButton')}
          className="remote-ws__chrome-btn remote-ws__chrome-btn--icon"
        >
          <Settings2 size={13} strokeWidth={1.6} aria-hidden="true" />
        </button>

        <span className="remote-ws__bar-sep" aria-hidden="true" />

        <button
          type="button"
          onClick={onClose}
          data-testid="remote-back-to-local-btn"
          className="remote-ws__chrome-btn"
        >
          <ArrowLeft size={13} strokeWidth={1.6} aria-hidden="true" />
          <span>{t('backToLocalButton')}</span>
        </button>
      </div>
    </header>
  );
};
