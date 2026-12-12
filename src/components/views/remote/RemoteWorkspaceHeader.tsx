import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  Check,
  Copy,
  GitBranch,
  RefreshCw,
  Settings2,
} from 'lucide-react';
import type { RemoteNodeInfo } from '../../../lib/ipc/remote';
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
  isSyncBusy: boolean;
  sessionLoading: boolean;
  onSelectNode: (nodeId: string) => void;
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
  isSyncBusy,
  sessionLoading,
  onSelectNode,
  onSyncConfig,
  onRefresh,
  onManageNodes,
  onClose,
  t,
}) => {
  const [copiedBranchPull, setCopiedBranchPull] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const canonicalStatus = normalizeNodeStatus(activeStatus);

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
    <header className="remote-ws__header">
      <div className="remote-ws__header-left">
        <div
          role="group"
          aria-label={t('nodeSwitcherLabel')}
          className="remote-ws__node-switcher"
        >
          {nodes.map((node) => {
            const selected = node.id === effectiveNodeId;
            const nodeStatus = normalizeNodeStatus(node.status);
            return (
              <button
                key={node.id}
                type="button"
                onClick={() => onSelectNode(node.id)}
                data-testid={`remote-node-switcher-${node.id}`}
                aria-pressed={selected}
                className={selected ? 'remote-ws__node-pill is-active' : 'remote-ws__node-pill'}
              >
                <span
                  aria-hidden="true"
                  data-status={nodeStatus}
                  className="remote-ws__status-dot"
                />
                <span className="remote-ws__node-name">{node.name}</span>
              </button>
            );
          })}
        </div>

        <div className="remote-ws__status-group">
          <span
            data-testid="remote-active-status-badge"
            data-status={canonicalStatus}
            className="remote-ws__status-badge"
          >
            <span
              aria-hidden="true"
              data-status={canonicalStatus}
              className="remote-ws__status-dot remote-ws__status-dot--sm"
            />
            <span>{getNodeStatusLabel(activeStatus, t)}</span>
          </span>

          {activeNode?.latencyMs != null && (
            <span
              data-testid="remote-active-latency"
              className="remote-ws__latency"
            >
              {t('latencyBadge', { ms: activeNode.latencyMs })}
            </span>
          )}
        </div>

        {currentBranch && (
          <div className="remote-ws__branch-group">
            <span
              data-testid="remote-active-branch-badge"
              className="remote-ws__branch-chip"
            >
              <GitBranch size={11} aria-hidden="true" className="remote-ws__branch-icon" />
              <span className="remote-ws__truncate">{currentBranch}</span>
            </span>
            <button
              type="button"
              onClick={() => void handleCopyBranchPull()}
              data-testid="remote-header-copy-git-pull"
              className="remote-ws__btn remote-ws__btn--sm"
            >
              {copiedBranchPull ? (
                <>
                  <Check size={11} aria-hidden="true" className="remote-ws__check-icon" />
                  <span>{t('copiedGitPull')}</span>
                </>
              ) : (
                <>
                  <Copy size={11} aria-hidden="true" />
                  <span>{t('copyGitPull')}</span>
                </>
              )}
            </button>
          </div>
        )}
      </div>

      <div className="remote-ws__header-actions">
        <button
          type="button"
          disabled={!effectiveNodeId || isSyncBusy}
          onClick={() => void onSyncConfig()}
          data-testid="remote-sync-config-btn"
          className="remote-ws__btn remote-ws__btn--row"
        >
          <ArrowLeftRight size={12} aria-hidden="true" />
          <span>{isSyncBusy ? t('syncingConfig') : t('syncConfigButton')}</span>
        </button>

        <button
          type="button"
          disabled={!effectiveNodeId || sessionLoading}
          onClick={() => void onRefresh()}
          data-testid="remote-refresh-btn"
          className="remote-ws__btn remote-ws__btn--row"
        >
          <RefreshCw
            size={12}
            aria-hidden="true"
            className={sessionLoading ? 'remote-ws__icon--spin' : undefined}
          />
          <span>{sessionLoading ? t('refreshingButton') : t('refreshButton')}</span>
        </button>

        <button
          type="button"
          onClick={onManageNodes}
          data-testid="remote-manage-nodes-btn"
          className="remote-ws__btn remote-ws__btn--row"
        >
          <Settings2 size={12} aria-hidden="true" />
          <span>{t('manageNodesButton')}</span>
        </button>

        <button
          type="button"
          onClick={onClose}
          data-testid="remote-back-to-local-btn"
          className="remote-ws__btn remote-ws__btn--row"
        >
          <ArrowLeft size={12} aria-hidden="true" />
          <span>{t('backToLocalButton')}</span>
        </button>
      </div>
    </header>
  );
};
