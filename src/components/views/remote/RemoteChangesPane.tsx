import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  FileDiff,
  FolderGit2,
  RefreshCw,
  WrapText,
} from 'lucide-react';
import type {
  RemoteWorkspaceBranchesResult,
  RemoteWorkspaceChangeEntry,
  RemoteWorkspaceInfo,
} from '../../../lib/ipc/remote';
import { DiffStatBadge } from '../../diffs/DiffStatBadge';
import { DiffWorkerPoolProvider } from '../../diffs/DiffWorkerPoolProvider';
import { UnifiedDiffView } from '../chat/UnifiedDiffView';
import { DiffFileTree } from '../diffs/DiffFileTree';
import { splitPath, STATUS_LABELS } from '../files/gitTypes';
import '../diffs/diffs.css';
import {
  buildGitPullCommand,
  copyTextToClipboard,
  toGitFileChanges,
  type TranslateFn,
} from './remoteWorkspaceUtils';

export interface RemoteChangesPaneProps {
  workspaces: RemoteWorkspaceInfo[];
  selectedWorkspaceId: string;
  branchInfo: RemoteWorkspaceBranchesResult | null;
  changesUpstream?: { ahead: number; behind: number } | null;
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

export const RemoteChangesPane: React.FC<RemoteChangesPaneProps> = ({
  workspaces,
  selectedWorkspaceId,
  branchInfo,
  changesUpstream,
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
  const [wordWrap, setWordWrap] = useState(true);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const { files: gitFiles, stats: fileStats, byPath } = useMemo(
    () => toGitFileChanges(changes),
    [changes]
  );

  const selectedEntry = selectedDiffPath ? byPath.get(selectedDiffPath) ?? null : null;
  const selectedGitFile = useMemo(
    () => (selectedDiffPath ? gitFiles.find((f) => f.path === selectedDiffPath) ?? null : null),
    [gitFiles, selectedDiffPath]
  );
  const selectedPathParts = useMemo(
    () => (selectedDiffPath ? splitPath(selectedDiffPath) : null),
    [selectedDiffPath]
  );

  if (selectedWorkspaceId === 'all') {
    return (
      <div
        data-testid="remote-changes-pick-workspace"
        className="remote-ws remote-ws--empty"
      >
        <div className="remote-ws__empty-icon">
          <FolderGit2 size={18} strokeWidth={1.6} aria-hidden="true" />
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

  const handleSelectTreeFile = (path: string) => {
    const entry = byPath.get(path);
    void onSelectDiffFile(path, entry?.untracked);
  };

  return (
    <div data-testid="remote-changes-pane" className="remote-ws__pane">
      <div className="remote-ws__changes-bar">
        <div className="remote-ws__changes-bar-lead">
          <span className="remote-ws__changes-count">
            {t('changesFilesCount', { count: changes.length })}
          </span>
          {changesUpstream && (changesUpstream.ahead > 0 || changesUpstream.behind > 0) && (
            <span
              data-testid="remote-changes-upstream"
              className="remote-ws__upstream-meta"
              title={[
                changesUpstream.ahead > 0
                  ? t('upstreamAhead', { count: changesUpstream.ahead })
                  : null,
                changesUpstream.behind > 0
                  ? t('upstreamBehind', { count: changesUpstream.behind })
                  : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            >
              {changesUpstream.ahead > 0 ? `↑${changesUpstream.ahead}` : ''}
              {changesUpstream.behind > 0 ? ` ↓${changesUpstream.behind}` : ''}
            </span>
          )}
          <span className="remote-ws__bar-sep" aria-hidden="true" />
          <code className="remote-ws__pull-code" title={gitPullCommand}>
            {gitPullCommand}
          </code>
          <button
            type="button"
            onClick={() => void handleCopyPull()}
            data-testid="changes-copy-git-pull"
            className="remote-ws__chrome-btn"
          >
            {copiedPull ? (
              <>
                <Check size={12} aria-hidden="true" className="remote-ws__check-icon" />
                <span>{t('copiedGitPull')}</span>
              </>
            ) : (
              <>
                <Copy size={12} aria-hidden="true" />
                <span>{t('copyGitPull')}</span>
              </>
            )}
          </button>
        </div>

        <div className="remote-ws__changes-bar-actions">
          <button
            type="button"
            aria-pressed={wordWrap}
            onClick={() => setWordWrap((prev) => !prev)}
            data-testid="changes-wrap-toggle"
            className={
              wordWrap ? 'remote-ws__chrome-btn is-active' : 'remote-ws__chrome-btn'
            }
          >
            <WrapText size={13} strokeWidth={1.6} aria-hidden="true" />
            <span>{t('changesWordWrap')}</span>
          </button>

          <button
            type="button"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
            data-testid="changes-refresh-btn"
            className="remote-ws__chrome-btn"
          >
            <RefreshCw
              size={13}
              strokeWidth={1.6}
              aria-hidden="true"
              className={refreshing ? 'remote-ws__icon--spin' : undefined}
            />
            <span>{t('changesRefreshButton')}</span>
          </button>
        </div>
      </div>

      {changes.length === 0 ? (
        <div
          data-testid="remote-changes-empty"
          className="remote-ws remote-ws--empty"
        >
          <div className="remote-ws__empty-icon">
            <FileDiff size={18} strokeWidth={1.6} aria-hidden="true" />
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
            className="remote-ws__changes-tree-host"
          >
            <DiffFileTree
              files={gitFiles}
              activePath={selectedDiffPath}
              onSelectFile={handleSelectTreeFile}
              fileStats={fileStats}
            />
          </div>

          <DiffWorkerPoolProvider>
            <div
              data-testid="remote-changes-diff-viewer"
              className="remote-ws__diff-pane"
            >
            {selectedDiffPath && selectedPathParts && (
              <div className="remote-ws__diff-file-head">
                <div className="remote-ws__diff-file-title">
                  {selectedPathParts.directory && (
                    <span className="remote-ws__diff-file-dir">
                      {selectedPathParts.directory}/
                    </span>
                  )}
                  <span className="remote-ws__diff-file-name">
                    {selectedPathParts.name}
                  </span>
                </div>
                <div className="remote-ws__diff-file-meta">
                  {selectedGitFile && (
                    <span className="remote-ws__diff-status-text">
                      {STATUS_LABELS[selectedGitFile.status]}
                    </span>
                  )}
                  {selectedEntry &&
                    (selectedEntry.additions !== undefined ||
                      selectedEntry.deletions !== undefined) && (
                      <DiffStatBadge
                        additions={selectedEntry.additions ?? 0}
                        deletions={selectedEntry.deletions ?? 0}
                      />
                    )}
                </div>
              </div>
            )}

            <div className="remote-ws__diff-body scroll-quiet">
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
                <>
                  {diffTruncated && (
                    <div className="remote-ws__diff-notice remote-ws__diff-notice--warning">
                      {t('diffTruncatedNotice')}
                    </div>
                  )}
                  <div className="remote-ws__diff-surface">
                    <UnifiedDiffView
                      diff={activeDiff}
                      filePath={selectedDiffPath}
                      oldPath={selectedEntry?.oldPath ?? null}
                      status={selectedGitFile?.status ?? selectedEntry?.status}
                      wordWrap={wordWrap}
                    />
                  </div>
                </>
              )}
            </div>
            </div>
          </DiffWorkerPoolProvider>
        </div>
      )}
    </div>
  );
};
