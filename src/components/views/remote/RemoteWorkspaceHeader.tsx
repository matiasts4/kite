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
  STATUS_BADGE_CLASS,
  STATUS_DOT_CLASS,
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

  const statusDotClass = STATUS_DOT_CLASS[activeStatus] ?? STATUS_DOT_CLASS.disconnected;
  const statusBadgeClass = STATUS_BADGE_CLASS[activeStatus] ?? STATUS_BADGE_CLASS.disconnected;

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
    <header className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-[var(--separator)] bg-[var(--pane)]">
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        <div
          role="group"
          aria-label={t('nodeSwitcherLabel')}
          className="flex flex-wrap items-center gap-1.5 min-w-0"
        >
          {nodes.map((node) => {
            const selected = node.id === effectiveNodeId;
            const dotClass = STATUS_DOT_CLASS[node.status] ?? STATUS_DOT_CLASS.disconnected;
            return (
              <button
                key={node.id}
                type="button"
                onClick={() => onSelectNode(node.id)}
                data-testid={`remote-node-switcher-${node.id}`}
                aria-pressed={selected}
                className={`h-[var(--control-row)] px-2.5 rounded-control border text-xs font-medium inline-flex items-center gap-1.5 min-w-0 max-w-[190px] cursor-pointer ${
                  selected
                    ? 'border-[var(--accent)]/50 bg-[var(--selected-fill)] text-[var(--text-primary)]'
                    : 'border-[var(--control-stroke)] bg-[var(--control-fill)] text-[var(--text-secondary)] hover:bg-[var(--hover-fill)] hover:text-[var(--text-primary)]'
                }`}
              >
                <span aria-hidden="true" className={`w-2 h-2 rounded-full flex-none ${dotClass}`} />
                <span className="truncate">{node.name}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5 flex-none">
          <span
            data-testid="remote-active-status-badge"
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-xs text-[11px] font-semibold ${statusBadgeClass}`}
          >
            <span aria-hidden="true" className={`w-1.5 h-1.5 rounded-full ${statusDotClass}`} />
            <span>{getNodeStatusLabel(activeStatus, t)}</span>
          </span>

          {activeNode?.latencyMs != null && (
            <span
              data-testid="remote-active-latency"
              className="px-2 py-0.5 rounded-xs bg-[var(--chip-fill)] text-[11px] tabular-nums text-[var(--text-secondary)]"
            >
              {t('latencyBadge', { ms: activeNode.latencyMs })}
            </span>
          )}
        </div>

        {currentBranch && (
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              data-testid="remote-active-branch-badge"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-xs bg-[var(--chip-fill)] text-[11px] font-mono text-[var(--text-primary)] max-w-[180px]"
            >
              <GitBranch size={11} aria-hidden="true" className="text-[var(--accent)] flex-none" />
              <span className="truncate">{currentBranch}</span>
            </span>
            <button
              type="button"
              onClick={() => void handleCopyBranchPull()}
              data-testid="remote-header-copy-git-pull"
              className="h-[var(--vl-control-sm)] px-2 rounded-control border border-[var(--control-stroke)] bg-[var(--control-fill)] text-[11px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1 hover:bg-[var(--hover-fill)] cursor-pointer flex-none"
            >
              {copiedBranchPull ? (
                <>
                  <Check size={11} aria-hidden="true" className="text-emerald-400" />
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

      <div className="flex flex-wrap items-center gap-1.5 flex-none">
        <button
          type="button"
          disabled={!effectiveNodeId || isSyncBusy}
          onClick={() => void onSyncConfig()}
          data-testid="remote-sync-config-btn"
          className="h-[var(--control-row)] px-2.5 rounded-control border border-[var(--control-stroke)] bg-[var(--control-fill)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 hover:bg-[var(--hover-fill)] disabled:opacity-50 cursor-pointer"
        >
          <ArrowLeftRight size={12} aria-hidden="true" />
          <span>{isSyncBusy ? t('syncingConfig') : t('syncConfigButton')}</span>
        </button>

        <button
          type="button"
          disabled={!effectiveNodeId || sessionLoading}
          onClick={() => void onRefresh()}
          data-testid="remote-refresh-btn"
          className="h-[var(--control-row)] px-2.5 rounded-control border border-[var(--control-stroke)] bg-[var(--control-fill)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 hover:bg-[var(--hover-fill)] disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw
            size={12}
            aria-hidden="true"
            className={sessionLoading ? 'animate-spin' : undefined}
          />
          <span>{sessionLoading ? t('refreshingButton') : t('refreshButton')}</span>
        </button>

        <button
          type="button"
          onClick={onManageNodes}
          data-testid="remote-manage-nodes-btn"
          className="h-[var(--control-row)] px-2.5 rounded-control border border-[var(--control-stroke)] bg-[var(--control-fill)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 hover:bg-[var(--hover-fill)] cursor-pointer"
        >
          <Settings2 size={12} aria-hidden="true" />
          <span>{t('manageNodesButton')}</span>
        </button>

        <button
          type="button"
          onClick={onClose}
          data-testid="remote-back-to-local-btn"
          className="h-[var(--control-row)] px-2.5 rounded-control border border-[var(--control-stroke)] bg-[var(--control-fill)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 hover:bg-[var(--hover-fill)] cursor-pointer"
        >
          <ArrowLeft size={12} aria-hidden="true" />
          <span>{t('backToLocalButton')}</span>
        </button>
      </div>
    </header>
  );
};
