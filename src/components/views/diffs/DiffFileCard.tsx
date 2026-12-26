import React, { useState, useEffect, useMemo, useRef } from 'react';
import type { FileDiffContentsLoader } from '@pierre/diffs';
import {
  getDiffDataLineStat,
  type DiffLineStat,
} from '../../../lib/diffs/diffRendering';
import type { GitFileChange, WorkspaceGitService } from '../files/gitTypes';
import { STATUS_LETTERS, splitPath } from '../files/gitTypes';
import { ExternalLink } from 'lucide-react';
import { FileTypeIcon } from '../files/fileTypeIcons';
import {
  ChevronDownIcon,
  PlusIcon,
  MinusIcon,
  Undo2Icon,
} from '../files/FileIcons';
import { DiffFilePathCopyButton } from '../../diffs/DiffFilePathCopyButton';
import { DiffStatBadge } from '../../diffs/DiffStatBadge';
import { SpinnerIcon } from '../chat/ChatIcons';
import { DiffCodeViewer } from './DiffCodeViewer';
import type { DiffData } from '../chat/types';
import { translate, useMessages } from '../../../lib/i18n';
import { filesDiffsMessages } from '../../../lib/i18n/messages/filesDiffs';

const STATUS_KEY_MAP: Record<string, keyof typeof filesDiffsMessages.en> = {
  modified: 'gitStatus_modified',
  added: 'gitStatus_added',
  deleted: 'gitStatus_deleted',
  renamed: 'gitStatus_renamed',
  untracked: 'gitStatus_untracked',
  conflicted: 'gitStatus_conflicted',
};

export interface DiffFileCardProps {
  file: GitFileChange;
  workspaceId: string;
  gitService: WorkspaceGitService;
  collapsed: boolean;
  layout: 'unified' | 'split';
  wordWrap: boolean;
  ignoreWhitespace?: boolean;
  loadDiffFiles?: FileDiffContentsLoader;
  refreshKey?: number;
  busy: boolean;
  onStatsComputed?: (filePath: string, stat: DiffLineStat) => void;
  onToggleCollapse: (filePath: string) => void;
  onToggleStage: (file: GitFileChange, isStaged: boolean) => void;
  onDiscard: (file: GitFileChange) => void;
  onOpenFile: (filePath: string) => void;
}

function isSameDiffData(a: DiffData | null, b: DiffData | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.truncated !== b.truncated) return false;
  if (a.rawPatch !== undefined || b.rawPatch !== undefined) {
    return a.rawPatch === b.rawPatch;
  }
  if (a.lines.length !== b.lines.length) return false;
  for (let i = 0; i < a.lines.length; i += 1) {
    const la = a.lines[i];
    const lb = b.lines[i];
    if (
      la.kind !== lb.kind ||
      la.text !== lb.text ||
      la.oldNumber !== lb.oldNumber ||
      la.newNumber !== lb.newNumber
    ) {
      return false;
    }
  }
  return true;
}

export const DiffFileCard = React.memo<DiffFileCardProps>(({
  file,
  workspaceId,
  gitService,
  collapsed,
  layout,
  wordWrap,
  ignoreWhitespace = false,
  loadDiffFiles,
  refreshKey = 0,
  busy,
  onStatsComputed,
  onToggleCollapse,
  onToggleStage,
  onDiscard,
  onOpenFile,
}) => {
  const { t } = useMessages(filesDiffsMessages);
  const [diff, setDiff] = useState<DiffData | null>(null);
  const [diffVersion, setDiffVersion] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [showDiscardConfirm, setShowDiscardConfirm] = useState<boolean>(false);
  const identityKey = `${workspaceId}\0${file.path}`;
  const loadedIdentityRef = useRef<string>(identityKey);
  const diffRef = useRef<DiffData | null>(null);
  diffRef.current = diff;

  const { name, directory } = useMemo(() => splitPath(file.path), [file.path]);
  const letter = STATUS_LETTERS[file.status] || 'M';

  // Fetch file diff when expanded (stale-while-revalidate avoids tearing down Shadow DOM on refresh)
  useEffect(() => {
    const identityChanged = loadedIdentityRef.current !== identityKey;
    if (identityChanged) {
      loadedIdentityRef.current = identityKey;
      diffRef.current = null;
      setDiff(null);
      setDiffVersion((v) => v + 1);
      setError(null);
    }
    if (collapsed) return;
    let cancelled = false;
    setLoading(true);
    setError(null);

    gitService
      .readWorkspaceFileDiff(workspaceId, file.path, file.status === 'untracked')
      .then((data) => {
        if (!cancelled && !isSameDiffData(diffRef.current, data)) {
          diffRef.current = data;
          setDiff(data);
          setDiffVersion((v) => v + 1);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          const msg = String((err as { message?: string })?.message || err || '');
          setError(msg || translate(filesDiffsMessages, 'errLoadFileDiff'));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [identityKey, workspaceId, file.path, file.status, gitService, collapsed, refreshKey]);

  const stats = useMemo(
    () =>
      getDiffDataLineStat(diff, {
        ignoreWhitespace,
        filePath: file.path,
        oldPath: file.oldPath,
        status: file.status,
      }),
    [diff, ignoreWhitespace, file.path, file.oldPath, file.status]
  );

  useEffect(() => {
    if (diff && onStatsComputed) {
      onStatsComputed(file.path, stats);
    }
  }, [diff, file.path, stats, onStatsComputed]);

  return (
    <article
      id={`diff-file-${encodeURIComponent(file.path)}`}
      className="diff-file-card"
      data-path={file.path}
      data-status={file.status}
      data-collapsed={collapsed ? 'true' : 'false'}
    >
      {/* Sticky Header (32px) */}
      <header className="diff-file-card-header">
        <div
          className="diff-file-card-title-group"
          onClick={() => onToggleCollapse(file.path)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onToggleCollapse(file.path);
            }
          }}
          role="button"
          tabIndex={0}
          aria-expanded={!collapsed}
          title={collapsed ? t('expandFileDiff') : t('collapseFileDiff')}
        >
          <button
            type="button"
            className={`diff-chevron-btn ${collapsed ? 'collapsed' : ''}`}
            aria-label={collapsed ? t('expand') : t('collapse')}
          >
            <ChevronDownIcon size={12} />
          </button>

          <span
            className={`diff-status-pill ${file.status}`}
            title={t('statusPillTitle', {
              status: STATUS_KEY_MAP[file.status] ? t(STATUS_KEY_MAP[file.status]) : file.status,
            })}
          >
            {letter}
          </span>

          <FileTypeIcon filePath={name} size={13} className="diff-file-type-icon" />

          <div className="diff-file-path">
            {directory ? (
              <span className="diff-file-dir" dir="rtl">
                <bdi dir="ltr">{directory}/</bdi>
              </span>
            ) : null}
            <span className="diff-file-name">{name}</span>
          </div>

          <DiffFilePathCopyButton path={file.path} className="diff-card-btn" />
        </div>

        {/* Right Actions & Stats */}
        <div className="diff-file-card-actions">
          <DiffStatBadge additions={stats.additions} deletions={stats.deletions} />

          {/* Open in Editor */}
          {file.status !== 'deleted' && (
            <button
              type="button"
              className="diff-card-btn"
              onClick={() => onOpenFile(file.path)}
              title={t('openFileInEditor')}
              aria-label={t('openFileInEditor')}
            >
              <ExternalLink size={12} strokeWidth={1.75} aria-hidden="true" />
            </button>
          )}

          {/* Discard changes */}
          {file.status !== 'untracked' && (
            <button
              type="button"
              className="diff-card-btn danger"
              disabled={busy}
              onClick={() => setShowDiscardConfirm(true)}
              title={t('discardChangesTitle')}
              aria-label={t('discardChangesTitle')}
            >
              <Undo2Icon size={12} />
            </button>
          )}

          {/* Stage / Unstage toggle */}
          <button
            type="button"
            className="diff-card-btn"
            disabled={busy}
            onClick={() => onToggleStage(file, file.staged)}
            title={file.staged ? t('unstageFile') : t('stageFile')}
            aria-label={file.staged ? t('unstageFile') : t('stageFile')}
          >
            {file.staged ? <MinusIcon size={12} /> : <PlusIcon size={12} />}
          </button>
        </div>
      </header>

      {/* Discard Confirmation Inline Alert */}
      {showDiscardConfirm && (
        <div className="diff-discard-banner">
          <span>
            {t('discardChangesPrefix')} <strong>{name}</strong>
            {t('discardEditsLostSuffix')}
          </span>
          <div className="diff-discard-actions">
            <button
              type="button"
              className="diffs-text-btn"
              onClick={() => setShowDiscardConfirm(false)}
            >
              {t('cancel')}
            </button>
            <button
              type="button"
              className="diffs-text-btn diff-discard-confirm"
              onClick={() => {
                setShowDiscardConfirm(false);
                onDiscard(file);
              }}
            >
              {t('confirmDiscardBtn')}
            </button>
          </div>
        </div>
      )}

      {/* Body / Code Content (rendered only when expanded) */}
      {!collapsed && (
        <div className="diff-file-card-content">
          {loading && diff === null ? (
            <div className="diff-card-loading">
              <SpinnerIcon size={13} />
              <span>{t('loadingDiffEllipsis')}</span>
            </div>
          ) : error && diff === null ? (
            <div className="diff-card-error">{error}</div>
          ) : (
            <DiffCodeViewer
              diff={diff}
              layout={layout}
              wordWrap={wordWrap}
              ignoreWhitespace={ignoreWhitespace}
              filePath={file.path}
              oldPath={file.oldPath}
              status={file.status}
              cacheKey={`${workspaceId}:${file.path}:${file.status}:${file.staged ? 's' : 'u'}:v${diffVersion}`}
              loadDiffFiles={loadDiffFiles}
            />
          )}
        </div>
      )}
    </article>
  );
});
