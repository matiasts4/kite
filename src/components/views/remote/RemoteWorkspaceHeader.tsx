import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowUpCircle,
  Check,
  ChevronDown,
  Copy,
  FileDiff,
  GitBranch,
  LayoutGrid,
  MessageSquare,
  PanelLeft,
  PanelLeftClose,
  Plus,
  RefreshCw,
  Server,
  Settings2,
  ShieldAlert,
  Terminal,
} from 'lucide-react';
import type {
  HostProfile,
  RemoteNodeInfo,
  RemoteRepoFreshness,
  RemoteWorkspaceBranchesResult,
} from '../../../lib/ipc/remote';
import type { RemoteWorkspaceTab } from '../../../lib/remoteNodeNav';
import { SegmentedIndicator } from '../../ui/SegmentedIndicator';
import {
  buildGitPullCommand,
  computeVersionDrift,
  copyTextToClipboard,
  getNodeStatusLabel,
  normalizeNodeStatus,
  type TranslateFn,
} from './remoteWorkspaceUtils';

export function formatRepoFreshnessLabel(
  freshness: RemoteRepoFreshness,
  t: TranslateFn
): string {
  switch (freshness.status) {
    case 'up_to_date':
      return t('freshnessUpToDate');
    case 'behind':
      return freshness.remoteBehind > 0
        ? t('freshnessBehind', { count: freshness.remoteBehind })
        : t('freshnessBehindNoCount');
    case 'branch_mismatch':
      return t('freshnessBranchMismatch');
    case 'dirty':
      return freshness.remoteDirtyCount > 0
        ? t('freshnessDirty', { count: freshness.remoteDirtyCount })
        : t('freshnessDirtyNoCount');
    case 'diverged':
      return t('freshnessDiverged');
    default:
      return t('freshnessUnmatched');
  }
}

export function buildRepoFreshnessTooltip(
  freshness: RemoteRepoFreshness,
  t: TranslateFn
): string {
  const primaryDesc = freshness.primaryBranch
    ? `${freshness.primaryBranch}${freshness.primaryHeadSha ? ` (${freshness.primaryHeadSha.slice(0, 7)})` : ''}`
    : '—';
  const remoteDesc = `${freshness.remoteBranch}${freshness.remoteHeadSha ? ` (${freshness.remoteHeadSha.slice(0, 7)})` : ''}`;
  const compare = t('freshnessTooltipCompare', {
    primary: primaryDesc,
    remote: remoteDesc,
  });
  return freshness.reason ? `${compare} — ${freshness.reason}` : compare;
}

export interface RemoteWorkspaceHeaderProps {
  nodes: RemoteNodeInfo[];
  effectiveNodeId: string;
  activeNode: RemoteNodeInfo | null;
  activeStatus: string;
  hostProfile?: HostProfile | null;
  pendingOutboxCount?: number;
  nodeAppVersion?: string | null;
  desktopAppVersion?: string | null;
  currentBranch: string | null;
  branchInfo?: RemoteWorkspaceBranchesResult | null;
  changesUpstream?: { ahead: number; behind: number } | null;
  repoFreshness?: RemoteRepoFreshness | null;
  fastForwardingWorkspace?: boolean;
  onFastForwardWorkspace?: () => Promise<unknown> | void;
  activeTab: RemoteWorkspaceTab;
  railCollapsed?: boolean;
  pendingApprovalsCount: number;
  changesCount: number;
  isSyncBusy: boolean;
  sessionLoading: boolean;
  onSelectNode: (nodeId: string) => void;
  onSwitchTab: (tab: RemoteWorkspaceTab) => void;
  onToggleRail?: () => void;
  onNewThread?: () => void;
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
  hostProfile,
  pendingOutboxCount = 0,
  nodeAppVersion,
  desktopAppVersion,
  currentBranch,
  branchInfo,
  changesUpstream,
  repoFreshness,
  fastForwardingWorkspace = false,
  onFastForwardWorkspace,
  activeTab,
  railCollapsed = false,
  pendingApprovalsCount,
  changesCount,
  isSyncBusy,
  sessionLoading,
  onSelectNode,
  onSwitchTab,
  onToggleRail,
  onNewThread,
  onSyncConfig,
  onRefresh,
  onManageNodes,
  onClose,
  t,
}) => {
  const [copiedBranchPull, setCopiedBranchPull] = useState(false);
  const [copiedMenuBranch, setCopiedMenuBranch] = useState<string | null>(null);
  const [nodeMenuOpen, setNodeMenuOpen] = useState(false);
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nodeMenuRef = useRef<HTMLDivElement>(null);
  const branchMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!nodeMenuOpen && !branchMenuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (nodeMenuOpen && !nodeMenuRef.current?.contains(target)) {
        setNodeMenuOpen(false);
      }
      if (branchMenuOpen && !branchMenuRef.current?.contains(target)) {
        setBranchMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setNodeMenuOpen(false);
        setBranchMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [nodeMenuOpen, branchMenuOpen]);

  const canonicalStatus = normalizeNodeStatus(activeStatus);
  const effectiveNodeVersion = nodeAppVersion ?? activeNode?.appVersion ?? null;
  const versionDrift = computeVersionDrift(effectiveNodeVersion, desktopAppVersion);
  const hasMultipleNodes = nodes.length > 1;
  const availableBranches = Array.isArray(branchInfo?.branches) ? branchInfo.branches : [];
  const hasBranchMenu = availableBranches.length > 1;

  const handleCopyBranchPull = async (targetBranch?: string | null) => {
    const branch = targetBranch !== undefined ? targetBranch : currentBranch;
    const cmd = buildGitPullCommand(branch);
    const ok = await copyTextToClipboard(cmd);
    if (!ok) return;
    if (targetBranch !== undefined) {
      setCopiedMenuBranch(targetBranch || '__default__');
    } else {
      setCopiedBranchPull(true);
    }
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = setTimeout(() => {
      setCopiedBranchPull(false);
      setCopiedMenuBranch(null);
    }, 2000);
  };

  return (
    <header className="remote-ws__header" role="toolbar" aria-label={t('viewTitle')}>
      <div className="remote-ws__header-lead">
        {onToggleRail && (
          <button
            type="button"
            onClick={onToggleRail}
            data-testid="remote-rail-toggle-btn"
            aria-label={railCollapsed ? t('toggleRailExpand') : t('toggleRailCollapse')}
            aria-pressed={!railCollapsed}
            title={railCollapsed ? t('toggleRailExpand') : t('toggleRailCollapse')}
            className={
              railCollapsed
                ? 'remote-ws__chrome-btn remote-ws__rail-toggle'
                : 'remote-ws__chrome-btn remote-ws__rail-toggle is-active'
            }
          >
            {railCollapsed ? (
              <PanelLeft size={14} strokeWidth={1.6} aria-hidden="true" />
            ) : (
              <PanelLeftClose size={14} strokeWidth={1.6} aria-hidden="true" />
            )}
            <span className="remote-ws__action-label">{t('workspacesRailTitle')}</span>
          </button>
        )}

        {/* Signature remote node identity + compact switcher popover */}
        <div className="remote-ws__menu-anchor" ref={nodeMenuRef}>
          <button
            type="button"
            onClick={() => {
              setBranchMenuOpen(false);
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

        {hostProfile?.os && (
          <span
            data-testid="remote-header-host-profile"
            aria-label={t('hostProfileAria', {
              os: hostProfile.arch ? `${hostProfile.os} · ${hostProfile.arch}` : hostProfile.os,
            })}
            className="remote-ws__header-host-pill"
          >
            {hostProfile.arch ? `${hostProfile.os} · ${hostProfile.arch}` : hostProfile.os}
          </span>
        )}

        {pendingOutboxCount > 0 && (
          <span
            data-testid="remote-header-outbox-badge"
            className="remote-ws__header-outbox-badge"
          >
            {t('outboxQueuedBadge', { count: pendingOutboxCount })}
          </span>
        )}

        {versionDrift && (
          <button
            type="button"
            onClick={() => onSwitchTab('overview')}
            data-testid="remote-header-version-drift"
            title={t('versionDriftTooltip', {
              node: versionDrift.nodeVersion,
              desktop: versionDrift.desktopVersion,
            })}
            className="remote-ws__version-drift-badge"
          >
            <ArrowUpCircle size={12} strokeWidth={1.6} aria-hidden="true" />
            <span>
              {t('versionDriftBadgeLabel', {
                node: versionDrift.nodeVersion,
                desktop: versionDrift.desktopVersion,
              })}
            </span>
          </button>
        )}

        {currentBranch && (
          <>
            <span className="remote-ws__bar-sep" aria-hidden="true" />
            <div className="remote-ws__branch-group">
              <div className="remote-ws__menu-anchor" ref={branchMenuRef}>
                {hasBranchMenu ? (
                  <button
                    type="button"
                    onClick={() => {
                      setNodeMenuOpen(false);
                      setBranchMenuOpen((prev) => !prev);
                    }}
                    aria-haspopup="menu"
                    aria-expanded={branchMenuOpen}
                    data-testid="remote-active-branch-badge"
                    className="remote-ws__branch-trigger"
                    title={currentBranch}
                  >
                    <GitBranch size={12} strokeWidth={1.6} aria-hidden="true" className="remote-ws__branch-icon" />
                    <span className="remote-ws__truncate">{currentBranch}</span>
                    {changesUpstream && (changesUpstream.ahead > 0 || changesUpstream.behind > 0) && (
                      <span className="remote-ws__upstream-meta">
                        {changesUpstream.ahead > 0 ? `↑${changesUpstream.ahead}` : ''}
                        {changesUpstream.behind > 0 ? `↓${changesUpstream.behind}` : ''}
                      </span>
                    )}
                    <ChevronDown
                      size={11}
                      aria-hidden="true"
                      className={
                        branchMenuOpen
                          ? 'remote-ws__chevron remote-ws__chevron--open'
                          : 'remote-ws__chevron'
                      }
                    />
                  </button>
                ) : (
                  <span
                    data-testid="remote-active-branch-badge"
                    className="remote-ws__branch-label"
                    title={currentBranch}
                  >
                    <GitBranch size={12} strokeWidth={1.6} aria-hidden="true" className="remote-ws__branch-icon" />
                    <span className="remote-ws__truncate">{currentBranch}</span>
                    {changesUpstream && (changesUpstream.ahead > 0 || changesUpstream.behind > 0) && (
                      <span className="remote-ws__upstream-meta">
                        {changesUpstream.ahead > 0 ? `↑${changesUpstream.ahead}` : ''}
                        {changesUpstream.behind > 0 ? `↓${changesUpstream.behind}` : ''}
                      </span>
                    )}
                  </span>
                )}

                {branchMenuOpen && hasBranchMenu && (
                  <div
                    role="menu"
                    aria-label={t('branchesListTitle')}
                    data-testid="remote-branches-menu"
                    className="remote-ws__popover-menu remote-ws__popover-menu--branches"
                  >
                    <div className="remote-ws__popover-head">{t('branchesListTitle')}</div>
                    {availableBranches.map((branch) => {
                      const isCurrent = branch === currentBranch;
                      const isCopied = copiedMenuBranch === branch;
                      return (
                        <button
                          key={branch}
                          type="button"
                          role="menuitem"
                          onClick={() => void handleCopyBranchPull(branch)}
                          title={buildGitPullCommand(branch)}
                          className={
                            isCurrent
                              ? 'remote-ws__popover-item is-selected'
                              : 'remote-ws__popover-item'
                          }
                        >
                          <GitBranch size={12} strokeWidth={1.6} aria-hidden="true" className="remote-ws__branch-icon" />
                          <span className="remote-ws__truncate remote-ws__popover-branch-name">
                            {branch}
                          </span>
                          <span className="remote-ws__popover-item-meta">
                            {isCopied ? (
                              <Check size={12} aria-hidden="true" className="remote-ws__check-icon" />
                            ) : (
                              <Copy size={11} aria-hidden="true" />
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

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

        {repoFreshness && (
          <div className="remote-ws__freshness-group" data-testid="remote-header-freshness-group">
            <span
              className="remote-ws__freshness-pill"
              data-freshness={repoFreshness.status}
              data-testid="remote-header-freshness-pill"
              title={buildRepoFreshnessTooltip(repoFreshness, t)}
            >
              {formatRepoFreshnessLabel(repoFreshness, t)}
            </span>
            {repoFreshness.canFastForward && onFastForwardWorkspace && (
              <button
                type="button"
                disabled={fastForwardingWorkspace}
                onClick={() => void onFastForwardWorkspace()}
                aria-label={t('freshnessFastForwardAria')}
                data-testid="remote-header-fast-forward-btn"
                className="remote-ws__freshness-ff-btn"
              >
                <RefreshCw
                  size={11}
                  strokeWidth={1.7}
                  aria-hidden="true"
                  className={fastForwardingWorkspace ? 'remote-ws__icon--spin' : undefined}
                />
                <span>
                  {fastForwardingWorkspace
                    ? t('freshnessFastForwardingBtn')
                    : t('freshnessFastForwardBtn')}
                </span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Unified native sliding segmented tabs inside the single header */}
      <div
        role="tablist"
        aria-label={t('viewTitle')}
        className="ui-segmented remote-ws__segmented-tabs"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'overview'}
          onClick={() => onSwitchTab('overview')}
          data-testid="remote-tab-overview"
          className={
            activeTab === 'overview'
              ? 'ui-segmented__item remote-ws__seg-tab is-active'
              : 'ui-segmented__item remote-ws__seg-tab'
          }
        >
          {activeTab === 'overview' && <SegmentedIndicator group="remote-workspace-tabs" />}
          <span className="remote-ws__seg-content">
            <LayoutGrid size={13} strokeWidth={1.6} aria-hidden="true" />
            <span>{t('tabOverview')}</span>
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'thread'}
          onClick={() => onSwitchTab('thread')}
          data-testid="remote-tab-thread"
          className={
            activeTab === 'thread'
              ? 'ui-segmented__item remote-ws__seg-tab is-active'
              : 'ui-segmented__item remote-ws__seg-tab'
          }
        >
          {activeTab === 'thread' && <SegmentedIndicator group="remote-workspace-tabs" />}
          <span className="remote-ws__seg-content">
            <MessageSquare size={13} strokeWidth={1.6} aria-hidden="true" />
            <span>{t('tabThread')}</span>
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'approvals'}
          onClick={() => onSwitchTab('approvals')}
          data-testid="remote-tab-approvals"
          className={
            activeTab === 'approvals'
              ? 'ui-segmented__item remote-ws__seg-tab is-active'
              : 'ui-segmented__item remote-ws__seg-tab'
          }
        >
          {activeTab === 'approvals' && <SegmentedIndicator group="remote-workspace-tabs" />}
          <span className="remote-ws__seg-content">
            <ShieldAlert size={13} strokeWidth={1.6} aria-hidden="true" />
            <span>{t('tabApprovals')}</span>
            {pendingApprovalsCount > 0 && (
              <span className="remote-ws__seg-count remote-ws__seg-count--amber">
                {pendingApprovalsCount}
              </span>
            )}
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'changes'}
          onClick={() => onSwitchTab('changes')}
          data-testid="remote-tab-changes"
          className={
            activeTab === 'changes'
              ? 'ui-segmented__item remote-ws__seg-tab is-active'
              : 'ui-segmented__item remote-ws__seg-tab'
          }
        >
          {activeTab === 'changes' && <SegmentedIndicator group="remote-workspace-tabs" />}
          <span className="remote-ws__seg-content">
            <FileDiff size={13} strokeWidth={1.6} aria-hidden="true" />
            <span>{t('tabChanges')}</span>
            {changesCount > 0 && (
              <span className="remote-ws__seg-count">{changesCount}</span>
            )}
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'terminal'}
          onClick={() => onSwitchTab('terminal')}
          data-testid="remote-tab-terminal"
          className={
            activeTab === 'terminal'
              ? 'ui-segmented__item remote-ws__seg-tab is-active'
              : 'ui-segmented__item remote-ws__seg-tab'
          }
        >
          {activeTab === 'terminal' && <SegmentedIndicator group="remote-workspace-tabs" />}
          <span className="remote-ws__seg-content">
            <Terminal size={13} strokeWidth={1.6} aria-hidden="true" />
            <span>{t('tabTerminal')}</span>
          </span>
        </button>
      </div>

      <div className="remote-ws__header-actions">
        {onNewThread && (
          <button
            type="button"
            onClick={onNewThread}
            data-testid="remote-header-new-thread-btn"
            title={t('newThreadButton')}
            aria-label={t('newThreadButton')}
            className="remote-ws__chrome-btn remote-ws__header-new-btn"
          >
            <Plus size={13} strokeWidth={1.8} aria-hidden="true" />
            <span className="remote-ws__action-label">{t('newThreadButton')}</span>
          </button>
        )}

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
