import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Columns2,
  FileCode2,
  FileDiff,
  GitBranch,
  MessageSquarePlus,
  RefreshCw,
  Rows2,
  Search,
} from 'lucide-react';
import {
  readWorkspaceChanges,
  readWorkspaceFileDiff,
  stageWorkspaceChanges,
  unstageWorkspaceChanges,
  type DiffLine,
  type WorkspaceChanges,
  type WorkspaceFileChange,
} from '../../../lib/ipc/git';
import { isTauriEnvironment } from '../../../lib/ipc';
import { OPEN_RIGHT_DOCK_FILE_EVENT } from '../../../lib/filePreviewNav';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { useLayoutOptions } from '../../../lib/templates/useSurfaceSlot';
import { useMessages } from '../../../lib/i18n';
import { browserMarketplacePanelsMessages } from '../../../lib/i18n/messages/browserMarketplacePanels';
import './review-studio-stage.css';

export interface ReviewStudioStageProps {
  workspaceId: string | null;
  workspaceName?: string | null;
  onCloseStage: () => void;
}

type DiffViewMode = 'split' | 'unified';

const STATUS_BADGE: Record<WorkspaceFileChange['status'], { code: string; tone: string }> = {
  modified: { code: 'M', tone: 'warn' },
  added: { code: 'A', tone: 'ok' },
  deleted: { code: 'D', tone: 'danger' },
  renamed: { code: 'R', tone: 'accent' },
  untracked: { code: '?', tone: 'accent' },
  conflicted: { code: '!', tone: 'danger' },
};

function buildSplitPairs(lines: readonly DiffLine[]): Array<{ left: DiffLine | null; right: DiffLine | null }> {
  const pairs: Array<{ left: DiffLine | null; right: DiffLine | null }> = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.kind === 'context' || line.kind === 'hunk' || line.kind === 'meta') {
      pairs.push({ left: line, right: line });
      i += 1;
      continue;
    }
    const removed: DiffLine[] = [];
    const added: DiffLine[] = [];
    while (i < lines.length && lines[i].kind === 'removed') {
      removed.push(lines[i]);
      i += 1;
    }
    while (i < lines.length && lines[i].kind === 'added') {
      added.push(lines[i]);
      i += 1;
    }
    const maxLen = Math.max(removed.length, added.length);
    for (let k = 0; k < maxLen; k += 1) {
      pairs.push({ left: removed[k] ?? null, right: added[k] ?? null });
    }
  }
  return pairs;
}

export const ReviewStudioStage: React.FC<ReviewStudioStageProps> = ({
  workspaceId,
  workspaceName,
  onCloseStage,
}) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  const layoutOptions = useLayoutOptions('review-studio');
  const defaultDiffMode: DiffViewMode = layoutOptions['diff-mode'] === 'unified' ? 'unified' : 'split';
  const gitSlice = useModHostSlice('git');

  const [changes, setChanges] = useState<WorkspaceChanges | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [diffLines, setDiffLines] = useState<DiffLine[]>([]);
  const [diffLoading, setDiffLoading] = useState(false);
  const [viewMode, setViewMode] = useState<DiffViewMode>(defaultDiffMode);
  const [query, setQuery] = useState('');
  const [reviewedPaths, setReviewedPaths] = useState<Record<string, boolean>>({});
  const [busyStagePath, setBusyStagePath] = useState<string | null>(null);

  useEffect(() => {
    setViewMode(defaultDiffMode);
  }, [defaultDiffMode]);

  const loadChanges = useCallback(async () => {
    if (!workspaceId || !isTauriEnvironment()) {
      setChanges(null);
      return;
    }
    setLoading(true);
    try {
      const next = await readWorkspaceChanges(workspaceId);
      setChanges(next);
      setSelectedPath((prev) =>
        prev && next.files.some((f) => f.path === prev) ? prev : next.files[0]?.path ?? null
      );
    } catch {
      setChanges(null);
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    void loadChanges();
  }, [loadChanges]);

  // Fallback display files derived from ModHostContext git slice when running outside Tauri
  const effectiveFiles = useMemo<WorkspaceFileChange[]>(() => {
    if (changes?.files && changes.files.length > 0) return changes.files;
    if (gitSlice.modifiedFiles.length > 0) {
      return gitSlice.modifiedFiles.map((file) => ({
        path: file.path,
        status: 'modified',
        oldPath: null,
        staged: false,
        unstaged: true,
      }));
    }
    return [];
  }, [changes, gitSlice.modifiedFiles]);

  const activePath = selectedPath ?? effectiveFiles[0]?.path ?? null;
  const activeFile = effectiveFiles.find((f) => f.path === activePath) ?? null;

  useEffect(() => {
    if (!workspaceId || !activePath || !isTauriEnvironment()) {
      setDiffLines([]);
      return;
    }
    let cancelled = false;
    setDiffLoading(true);
    void readWorkspaceFileDiff(workspaceId, activePath, activeFile?.status === 'untracked')
      .then((res) => {
        if (!cancelled) setDiffLines(res.lines ?? []);
      })
      .catch(() => {
        if (!cancelled) setDiffLines([]);
      })
      .finally(() => {
        if (!cancelled) setDiffLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, activePath, activeFile?.status]);

  const normalizedQuery = query.trim().toLowerCase();
  const filteredFiles = useMemo(
    () =>
      normalizedQuery
        ? effectiveFiles.filter((f) => f.path.toLowerCase().includes(normalizedQuery))
        : effectiveFiles,
    [effectiveFiles, normalizedQuery]
  );

  const reviewedCount = useMemo(
    () => effectiveFiles.filter((f) => reviewedPaths[f.path]).length,
    [effectiveFiles, reviewedPaths]
  );

  const splitPairs = useMemo(() => buildSplitPairs(diffLines), [diffLines]);
  const branchLabel = changes?.branch || gitSlice.branch || 'main';

  const handleToggleStage = async (file: WorkspaceFileChange) => {
    if (!workspaceId || !isTauriEnvironment()) return;
    setBusyStagePath(file.path);
    try {
      const updated = file.staged
        ? await unstageWorkspaceChanges(workspaceId, [file.path])
        : await stageWorkspaceChanges(workspaceId, [file.path]);
      setChanges(updated);
    } finally {
      setBusyStagePath(null);
    }
  };

  const handleAskAgentReview = () => {
    if (!activePath || typeof window === 'undefined') return;
    window.dispatchEvent(
      new CustomEvent('kite:insert-composer-text', {
        detail: {
          text: t('rsAskReviewPrompt', { path: activePath }),
        },
      })
    );
  };

  const handleOpenFile = () => {
    if (!activePath || typeof window === 'undefined') return;
    window.dispatchEvent(
      new CustomEvent(OPEN_RIGHT_DOCK_FILE_EVENT, {
        detail: { relativePath: activePath },
      })
    );
  };

  return (
    <section
      aria-label={t('rsAria')}
      className="rs-stage"
      data-testid="review-studio-stage"
    >
      <header className="rs-header">
        <div className="rs-header__left">
          <div className="rs-header__icon">
            <FileDiff aria-hidden="true" size={16} />
          </div>
          <div className="rs-header__titles">
            <div className="rs-header__title-row">
              <h1 className="rs-header__title">{t('rsTitle')}</h1>
              <span className="rs-branch-pill">
                <GitBranch aria-hidden="true" size={11} />
                <span>{branchLabel}</span>
              </span>
              <span className="rs-progress-pill" data-testid="review-studio-progress">
                {t('rsReviewedCount', {
                  reviewed: reviewedCount,
                  total: effectiveFiles.length,
                })}
              </span>
            </div>
            <p className="rs-header__sub">
              {workspaceName ? `${workspaceName} · ` : ''}
              {t('rsSubtitle')}
            </p>
          </div>
        </div>

        <div className="rs-header__actions">
          <div className="rs-segmented" role="group" aria-label={t('rsDiffModeAria')}>
            <button
              aria-pressed={viewMode === 'split'}
              className={`rs-seg-btn${viewMode === 'split' ? ' rs-seg-btn--active' : ''}`}
              onClick={() => setViewMode('split')}
              type="button"
            >
              <Columns2 aria-hidden="true" size={13} />
              <span>{t('rsModeSplit')}</span>
            </button>
            <button
              aria-pressed={viewMode === 'unified'}
              className={`rs-seg-btn${viewMode === 'unified' ? ' rs-seg-btn--active' : ''}`}
              onClick={() => setViewMode('unified')}
              type="button"
            >
              <Rows2 aria-hidden="true" size={13} />
              <span>{t('rsModeUnified')}</span>
            </button>
          </div>

          <button
            className="secondary-button rs-btn"
            disabled={loading}
            onClick={() => void loadChanges()}
            type="button"
          >
            <RefreshCw aria-hidden="true" size={13} />
            <span>{t('commonRefresh')}</span>
          </button>

          <button
            className="secondary-button rs-btn"
            data-testid="review-studio-close"
            onClick={onCloseStage}
            type="button"
          >
            <ArrowLeft aria-hidden="true" size={13} />
            <span>{t('commonBack')}</span>
          </button>
        </div>
      </header>

      <div className="rs-body">
        <aside className="rs-files" data-testid="review-studio-files">
          <label className="rs-files__search">
            <Search aria-hidden="true" size={12} />
            <input
              aria-label={t('rsFilterFilesAria')}
              className="rs-files__input"
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('rsFilterFilesPlaceholder')}
              type="search"
              value={query}
            />
          </label>

          <div className="rs-files__list">
            {filteredFiles.length === 0 ? (
              <div className="rs-empty">
                <CheckCircle2 aria-hidden="true" size={16} />
                <span>{t('rsNoPendingChanges')}</span>
              </div>
            ) : (
              filteredFiles.map((file) => {
                const badge = STATUS_BADGE[file.status];
                const isSelected = file.path === activePath;
                const isReviewed = Boolean(reviewedPaths[file.path]);
                return (
                  <div
                    key={file.path}
                    className={`rs-file-row${isSelected ? ' rs-file-row--active' : ''}`}
                  >
                    <button
                      aria-label={t('rsMarkReviewedAria', { path: file.path })}
                      aria-pressed={isReviewed}
                      className={`rs-check-btn${isReviewed ? ' rs-check-btn--done' : ''}`}
                      onClick={() =>
                        setReviewedPaths((prev) => ({ ...prev, [file.path]: !prev[file.path] }))
                      }
                      type="button"
                    >
                      {isReviewed && <Check size={11} />}
                    </button>
                    <button
                      className="rs-file-row__trigger"
                      onClick={() => setSelectedPath(file.path)}
                      type="button"
                    >
                      <span className={`rs-status-tag rs-status-tag--${badge.tone}`}>{badge.code}</span>
                      <span className="rs-file-row__path" title={file.path}>
                        {file.path}
                      </span>
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </aside>

        <main className="rs-diff-pane" data-testid="review-studio-diff-pane">
          {activeFile ? (
            <>
              <div className="rs-diff-bar">
                <div className="rs-diff-bar__file">
                  <FileCode2 aria-hidden="true" size={14} />
                  <span className="rs-diff-bar__path">{activeFile.path}</span>
                  {activeFile.staged && <span className="rs-staged-pill">{t('rsStaged')}</span>}
                </div>
                <div className="rs-diff-bar__actions">
                  <button
                    className="secondary-button rs-mini-btn"
                    disabled={busyStagePath === activeFile.path}
                    onClick={() => void handleToggleStage(activeFile)}
                    type="button"
                  >
                    {activeFile.staged ? t('rsUnstage') : t('rsStage')}
                  </button>
                  <button
                    className="secondary-button rs-mini-btn"
                    onClick={handleOpenFile}
                    type="button"
                  >
                    {t('rsOpenFile')}
                  </button>
                  <button
                    className="primary-button rs-mini-btn"
                    data-testid="review-studio-ask-agent"
                    onClick={handleAskAgentReview}
                    type="button"
                  >
                    <MessageSquarePlus aria-hidden="true" size={12} />
                    <span>{t('rsAskReview')}</span>
                  </button>
                </div>
              </div>

              <div className="rs-diff-scroll">
                {diffLoading ? (
                  <div className="rs-empty">{t('rsLoadingDiff', { path: activeFile.path })}</div>
                ) : diffLines.length === 0 ? (
                  <div className="rs-empty">
                    <span>{t('rsSelectModifiedHint')}</span>
                  </div>
                ) : viewMode === 'unified' ? (
                  <div className="rs-diff-unified">
                    {diffLines.map((line, idx) => (
                      <div key={idx} className={`rs-diff-line rs-diff-line--${line.kind}`}>
                        <span className="rs-diff-num">{line.oldNumber ?? ''}</span>
                        <span className="rs-diff-num">{line.newNumber ?? ''}</span>
                        <code className="rs-diff-code">{line.text}</code>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="rs-diff-split">
                    {splitPairs.map((pair, idx) => (
                      <div key={idx} className="rs-split-row">
                        <div className={`rs-split-cell rs-diff-line--${pair.left?.kind ?? 'empty'}`}>
                          <span className="rs-diff-num">{pair.left?.oldNumber ?? ''}</span>
                          <code className="rs-diff-code">{pair.left?.text ?? ''}</code>
                        </div>
                        <div className={`rs-split-cell rs-diff-line--${pair.right?.kind ?? 'empty'}`}>
                          <span className="rs-diff-num">{pair.right?.newNumber ?? ''}</span>
                          <code className="rs-diff-code">{pair.right?.text ?? ''}</code>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="rs-empty">
              <FileDiff aria-hidden="true" size={20} />
              <span>{t('rsNoModifiedSelected')}</span>
            </div>
          )}
        </main>
      </div>
    </section>
  );
};
