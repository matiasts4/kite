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
  className: string;
} {
  const raw = (entry.status || '').toLowerCase();
  if (entry.untracked || raw === 'untracked' || raw === '?') {
    return { code: '?', className: 'bg-sky-500/15 text-sky-400' };
  }
  if (raw === 'added' || raw === 'a') {
    return { code: 'A', className: 'bg-emerald-500/15 text-emerald-400' };
  }
  if (raw === 'deleted' || raw === 'd') {
    return { code: 'D', className: 'bg-rose-500/15 text-rose-400' };
  }
  return { code: 'M', className: 'bg-amber-500/15 text-amber-400' };
}

function getDiffLineClass(line: string): string {
  if (line.startsWith('+++') || line.startsWith('---')) {
    return 'text-[var(--text-secondary)] font-semibold';
  }
  if (line.startsWith('+')) {
    return 'bg-emerald-500/10 text-emerald-300';
  }
  if (line.startsWith('-')) {
    return 'bg-rose-500/10 text-rose-300';
  }
  if (line.startsWith('@@')) {
    return 'bg-[var(--selected-fill)] text-[var(--accent)]';
  }
  return 'text-[var(--text-secondary)]';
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
        className="flex-1 min-h-0 flex flex-col items-center justify-center p-6 text-center gap-3"
      >
        <div className="w-10 h-10 rounded-card border border-[var(--block-stroke)] bg-[var(--block-fill)] flex items-center justify-center text-[var(--text-secondary)]">
          <FolderGit2 size={18} aria-hidden="true" />
        </div>
        <div className="text-xs text-[var(--text-secondary)] max-w-sm">
          {t('changesSelectWorkspaceHint')}
        </div>
        {workspaces.length > 0 && (
          <div className="flex flex-wrap items-center justify-center gap-2">
            {workspaces.map((ws) => (
              <button
                key={ws.id}
                type="button"
                onClick={() => {
                  void onSelectWorkspace(ws.id);
                }}
                data-testid={`changes-pick-workspace-${ws.id}`}
                className="h-[var(--control-row)] px-3 rounded-control border border-[var(--control-stroke)] bg-[var(--control-fill)] text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--hover-fill)] cursor-pointer"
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
    <div data-testid="remote-changes-pane" className="flex-1 min-h-0 flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-[var(--separator)]">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="text-[11px] font-medium text-[var(--text-secondary)]">
            {t('diffPullHintLabel')}
          </span>
          <code className="px-2 py-0.5 rounded-xs bg-[var(--chip-fill)] text-[11px] font-mono text-[var(--text-primary)] truncate max-w-[280px]">
            {gitPullCommand}
          </code>
          <button
            type="button"
            onClick={() => void handleCopyPull()}
            data-testid="changes-copy-git-pull"
            className="h-[var(--vl-control-sm)] px-2 rounded-control border border-[var(--control-stroke)] bg-[var(--control-fill)] text-[11px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1 hover:bg-[var(--hover-fill)] cursor-pointer"
          >
            {copiedPull ? (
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

        <button
          type="button"
          disabled={refreshing}
          onClick={() => void handleRefresh()}
          data-testid="changes-refresh-btn"
          className="h-[var(--vl-control-sm)] px-2.5 rounded-control border border-[var(--control-stroke)] bg-[var(--control-fill)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 hover:bg-[var(--hover-fill)] disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw
            size={12}
            aria-hidden="true"
            className={refreshing ? 'animate-spin' : undefined}
          />
          <span>{t('changesRefreshButton')}</span>
        </button>
      </div>

      {changes.length === 0 ? (
        <div
          data-testid="remote-changes-empty"
          className="flex-1 min-h-0 flex flex-col items-center justify-center p-6 text-center gap-2"
        >
          <div className="w-10 h-10 rounded-card border border-[var(--block-stroke)] bg-[var(--block-fill)] flex items-center justify-center text-[var(--text-secondary)]">
            <FileDiff size={18} aria-hidden="true" />
          </div>
          <div className="text-sm font-semibold text-[var(--text-primary)]">
            {t('changesEmptyTitle')}
          </div>
          <div className="text-xs text-[var(--text-secondary)] max-w-sm">
            {t('changesEmptyDesc')}
          </div>
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex flex-col xl:flex-row">
          <div
            data-testid="remote-changes-file-list"
            className="w-full xl:w-64 shrink-0 border-b xl:border-b-0 xl:border-r border-[var(--separator)] overflow-y-auto scroll-quiet p-2 flex flex-col gap-1 max-h-56 xl:max-h-none"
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
                  className={`w-full min-w-0 rounded-control px-2.5 py-2 text-left flex flex-col gap-1 border cursor-pointer ${
                    isSelected
                      ? 'border-[var(--accent)]/45 bg-[var(--selected-fill)]'
                      : 'border-transparent hover:bg-[var(--hover-fill)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={`px-1.5 py-0.5 rounded-xs text-[10px] font-bold flex-none ${badge.className}`}
                      >
                        {badge.code}
                      </span>
                      <span className="text-xs font-mono text-[var(--text-primary)] truncate">
                        {entry.path}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 text-[10px] tabular-nums text-[var(--text-secondary)]">
                    {entry.untracked && <span>{t('changesUntrackedBadge')}</span>}
                    {entry.staged && <span>{t('changesStagedBadge')}</span>}
                    {entry.unstaged && <span>{t('changesUnstagedBadge')}</span>}
                    {(entry.additions !== undefined || entry.deletions !== undefined) && (
                      <span className="ml-auto flex items-center gap-1.5">
                        {entry.additions !== undefined && (
                          <span className="text-emerald-400">+{entry.additions}</span>
                        )}
                        {entry.deletions !== undefined && (
                          <span className="text-rose-400">-{entry.deletions}</span>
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
            className="flex-1 min-w-0 min-h-0 overflow-auto scroll-quiet p-3 bg-[var(--pane)]"
          >
            {diffLoading ? (
              <div className="text-xs text-[var(--text-secondary)] p-4">{t('diffLoading')}</div>
            ) : !selectedDiffPath ? (
              <div className="text-xs text-[var(--text-secondary)] p-4">
                {t('diffSelectFilePrompt')}
              </div>
            ) : diffBinary ? (
              <div className="rounded-control border border-[var(--block-stroke)] bg-[var(--block-fill)] p-3 text-xs text-[var(--text-secondary)]">
                {t('diffBinaryNotice')}
              </div>
            ) : !activeDiff ? (
              <div className="rounded-control border border-[var(--block-stroke)] bg-[var(--block-fill)] p-3 text-xs text-[var(--text-secondary)]">
                {t('diffEmptyContent')}
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {diffTruncated && (
                  <div className="rounded-control border border-amber-500/35 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-300">
                    {t('diffTruncatedNotice')}
                  </div>
                )}
                <pre className="rounded-card border border-[var(--block-stroke)] bg-[var(--block-fill)] p-3 text-[11px] font-mono leading-relaxed overflow-x-auto">
                  {activeDiff.split('\n').map((line, index) => (
                    <div key={`${index}-${line.slice(0, 12)}`} className={`px-1 ${getDiffLineClass(line)}`}>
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
