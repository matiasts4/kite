import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, FileDiff, FolderGit2, RefreshCw } from 'lucide-react';
import type {
  RemoteWorkspaceBranchesResult,
  RemoteWorkspaceChangeEntry,
  RemoteWorkspaceInfo,
} from '../../../lib/ipc/remote';
import {
  buildGitPullCommand,
  copyTextToClipboard,
  type TranslateFn,
} from './remoteWorkspaceUtils';

export interface RemoteChangesPaneProps {
  workspaces: RemoteWorkspaceInfo[];
  selectedWorkspaceId: string;
  branchInfo: RemoteWorkspaceBranchesResult | null;
  changes: RemoteWorkspaceChangeEntry[];
  selectedDiffPath: string | null;
  activeDiff: string | null;
  diffBinary: boolean;
  diffTruncated: boolean;
  diffLoading: boolean;
  onSelectWorkspace: (workspaceId: string) => Promise<void>;
  onLoadChanges: (workspaceId?: string) => Promise<RemoteWorkspaceChangeEntry[]>;
  onSelectDiffFile: (path: string, untracked?: boolean) => Promise<string | null>;
  t: TranslateFn;
}

function getStatusBadgeInfo(entry: RemoteWorkspaceChangeEntry): {
  code: string;
  dataChange: 'untracked' | 'added' | 'deleted' | 'modified';
} {
  const raw = (entry.status || '').toLowerCase();
  if (entry.untracked || raw === 'untracked' || raw === '?') {
    return { code: '?', dataChange: 'untracked' };
  }
  if (raw === 'added' || raw === 'a') {
    return { code: 'A', dataChange: 'added' };
  }
  if (raw === 'deleted' || raw === 'd') {
    return { code: 'D', dataChange: 'deleted' };
  }
  return { code: 'M', dataChange: 'modified' };
}

function getDiffLineKind(line: string): 'meta' | 'add' | 'del' | 'hunk' | 'ctx' {
  if (line.startsWith('+++') || line.startsWith('---')) {
    return 'meta';
  }
  if (line.startsWith('+')) {
    return 'add';
  }
  if (line.startsWith('-')) {
    return 'del';
  }
  if (line.startsWith('@@')) {
    return 'hunk';
  }
  return 'ctx';
}

export const RemoteChangesPane: React.FC<RemoteChangesPaneProps> = ({
  workspaces,
  selectedWorkspaceId,
  branchInfo,
  changes,
  selectedDiffPath,
  activeDiff,
  diffBinary,
  diffTruncated,
  diffLoading,
  onSelectWorkspace,
  onLoadChanges,
  onSelectDiffFile,
  t,
}) => {
  const [copiedPull, setCopiedPull] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  if (selectedWorkspaceId === 'all') {
    return (
      <div
        data-testid="remote-changes-pick-workspace"
        className="remote-ws remote-ws--empty"
      >
        <div className="remote-ws__empty-icon">
          <FolderGit2 size={18} aria-hidden="true" />
        </div>
        <div className="remote-ws__empty-desc">
          {t('changesSelectWorkspaceHint')}
        </div>
        {workspaces.length > 0 && (
          <div className="remote-ws__changes-pick-list">
            {workspaces.map((ws) => (
              <button
                key={ws.id}
                type="button"
                onClick={() => {
                  void onSelectWorkspace(ws.id);
                }}
                data-testid={`changes-pick-workspace-${ws.id}`}
                className="remote-ws__btn remote-ws__btn--row"
              >
                {ws.displayName || ws.name}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  const gitPullCommand = buildGitPullCommand(branchInfo?.current);

  const handleCopyPull = async () => {
    const ok = await copyTextToClipboard(gitPullCommand);
    if (!ok) return;
    setCopiedPull(true);
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = setTimeout(() => {
      setCopiedPull(false);
    }, 2000);
  };

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await onLoadChanges(selectedWorkspaceId);
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div data-testid="remote-changes-pane" className="remote-ws__pane">
      <div className="remote-ws__pane-head">
        <div className="remote-ws__changes-pull-bar">
          <span className="remote-ws__pull-label">
            {t('diffPullHintLabel')}
          </span>
          <code className="remote-ws__pull-code">
            {gitPullCommand}
          </code>
          <button
            type="button"
            onClick={() => void handleCopyPull()}
            data-testid="changes-copy-git-pull"
            className="remote-ws__btn remote-ws__btn--sm"
          >
            {copiedPull ? (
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

        <button
          type="button"
          disabled={refreshing}
          onClick={() => void handleRefresh()}
          data-testid="changes-refresh-btn"
          className="remote-ws__btn remote-ws__btn--sm"
        >
          <RefreshCw
            size={12}
            aria-hidden="true"
            className={refreshing ? 'remote-ws__icon--spin' : undefined}
          />
          <span>{t('changesRefreshButton')}</span>
        </button>
      </div>

      {changes.length === 0 ? (
        <div
          data-testid="remote-changes-empty"
          className="remote-ws remote-ws--empty"
        >
          <div className="remote-ws__empty-icon">
            <FileDiff size={18} aria-hidden="true" />
          </div>
          <div className="remote-ws__empty-subtitle">
            {t('changesEmptyTitle')}
          </div>
          <div className="remote-ws__empty-desc">
            {t('changesEmptyDesc')}
          </div>
        </div>
      ) : (
        <div className="remote-ws__changes-split">
          <div
            data-testid="remote-changes-file-list"
            className="remote-ws__changes-files scroll-quiet"
          >
            {changes.map((entry) => {
              const badge = getStatusBadgeInfo(entry);
              const isSelected = selectedDiffPath === entry.path;

              return (
                <button
                  key={entry.path}
                  type="button"
                  onClick={() => void onSelectDiffFile(entry.path, entry.untracked)}
                  data-testid={`remote-change-file-${entry.path}`}
                  title={entry.path}
                  className={isSelected ? 'remote-ws__file-row is-active' : 'remote-ws__file-row'}
                >
                  <div className="remote-ws__file-row-top">
                    <span
                      data-change={badge.dataChange}
                      className="remote-ws__file-badge"
                    >
                      {badge.code}
                    </span>
                    <span className="remote-ws__file-path">
                      {entry.path}
                    </span>
                  </div>
                  <div className="remote-ws__file-meta">
                    {entry.untracked && <span>{t('changesUntrackedBadge')}</span>}
                    {entry.staged && <span>{t('changesStagedBadge')}</span>}
                    {entry.unstaged && <span>{t('changesUnstagedBadge')}</span>}
                    {(entry.additions !== undefined || entry.deletions !== undefined) && (
                      <span className="remote-ws__file-counts">
                        {entry.additions !== undefined && (
                          <span className="remote-ws__count-add">+{entry.additions}</span>
                        )}
                        {entry.deletions !== undefined && (
                          <span className="remote-ws__count-del">-{entry.deletions}</span>
                        )}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          <div
            data-testid="remote-changes-diff-viewer"
            className="remote-ws__diff-viewer scroll-quiet"
          >
            {diffLoading ? (
              <div className="remote-ws__threads-empty">{t('diffLoading')}</div>
            ) : !selectedDiffPath ? (
              <div className="remote-ws__threads-empty">
                {t('diffSelectFilePrompt')}
              </div>
            ) : diffBinary ? (
              <div className="remote-ws__diff-notice">
                {t('diffBinaryNotice')}
              </div>
            ) : !activeDiff ? (
              <div className="remote-ws__diff-notice">
                {t('diffEmptyContent')}
              </div>
            ) : (
              <div>
                {diffTruncated && (
                  <div className="remote-ws__diff-notice remote-ws__diff-notice--warning">
                    {t('diffTruncatedNotice')}
                  </div>
                )}
                <pre className="remote-ws__diff-pre">
                  {activeDiff.split('\n').map((line, index) => (
                    <div
                      key={`${index}-${line.slice(0, 12)}`}
                      data-diff={getDiffLineKind(line)}
                      className="remote-ws__diff-line"
                    >
                      {line || ' '}
                    </div>
                  ))}
                </pre>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
