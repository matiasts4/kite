import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Columns2,
  FileCode2,
  FileDiff,
  GitBranch,
  LayoutGrid,
  MessageSquarePlus,
  PanelLeft,
  RefreshCw,
  Rows2,
  Search,
} from 'lucide-react';
import { isTauriEnvironment } from '../../lib/ipc';
import {
  readWorkspaceChanges,
  readWorkspaceFileDiff,
  stageWorkspaceChanges,
  unstageWorkspaceChanges,
  type DiffLine,
  type WorkspaceChanges,
  type WorkspaceFileChange,
} from '../../lib/ipc/git';
import { useModHostSlice } from '../../lib/mods/useModHostSlice';
import { openLayoutsSettings } from './layoutComposerTypes';
import { useLayoutOptions } from '../../lib/templates/useSurfaceSlot';

export interface ReviewDiffCompanionProps {
  workspaceId: string | null;
  workspaceName?: string | null;
}

type DiffViewMode = 'unified' | 'split';

const STATUS_CODE: Record<WorkspaceFileChange['status'], { code: string; tone: string }> = {
  modified: { code: 'M', tone: 'warn' },
  added: { code: 'A', tone: 'ok' },
  deleted: { code: 'D', tone: 'danger' },
  renamed: { code: 'R', tone: 'accent' },
  untracked: { code: '?', tone: 'accent' },
  conflicted: { code: '!', tone: 'danger' },
};

function buildSplitPairs(
  lines: readonly DiffLine[]
): Array<{ left: DiffLine | null; right: DiffLine | null }> {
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

export const ReviewDiffCompanion: React.FC<ReviewDiffCompanionProps> = ({
  workspaceId,
  workspaceName,
}) => {
  const layoutOptions = useLayoutOptions('review');
  const defaultDiffMode: DiffViewMode =
    layoutOptions['diff-style'] === 'split' || layoutOptions['diff-view'] === 'split'
      ? 'split'
      : 'unified';
  const defaultFilesCollapsed = layoutOptions['file-list'] === 'collapsed';
  const gitSlice = useModHostSlice('git');

  const [changes, setChanges] = useState<WorkspaceChanges | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [diffLines, setDiffLines] = useState<DiffLine[]>([]);
  const [diffLoading, setDiffLoading] = useState(false);
  const [viewMode, setViewMode] = useState<DiffViewMode>(defaultDiffMode);
  const [filesCollapsed, setFilesCollapsed] = useState<boolean>(defaultFilesCollapsed);
  const [query, setQuery] = useState('');
  const [reviewedPaths, setReviewedPaths] = useState<Record<string, boolean>>({});
  const [busyStagePath, setBusyStagePath] = useState<string | null>(null);

  useEffect(() => {
    setViewMode(defaultDiffMode);
  }, [defaultDiffMode]);

  useEffect(() => {
    setFilesCollapsed(defaultFilesCollapsed);
  }, [defaultFilesCollapsed]);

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
          text: `Review the current diff in \`${activePath}\` and fix any issues you find.`,
        },
      })
    );
  };

  return (
    <section
      aria-label="Review diff companion"
      className={`lsc-review${filesCollapsed ? ' lsc-review--files-collapsed' : ''}`}
      data-files-collapsed={filesCollapsed ? 'true' : undefined}
      data-testid="layout-companion-review-diff"
    >
      <header className="lsc-review__head">
        <div className="lsc-review__identity">
          <button
            aria-label={filesCollapsed ? 'Show changed files list' : 'Hide changed files list'}
            aria-pressed={!filesCollapsed}
            className={`lsc-icon-btn${!filesCollapsed ? ' lsc-icon-btn--active' : ''}`}
            data-testid="layout-review-toggle-files"
            onClick={() => setFilesCollapsed((prev) => !prev)}
            title={filesCollapsed ? 'Show changed files' : 'Hide changed files for wider diff'}
            type="button"
          >
            <PanelLeft size={13} aria-hidden="true" />
          </button>
          <FileDiff size={13} className="lsc-review__icon" aria-hidden="true" />
          <span className="lsc-review__title">Review Diff</span>
          <span className="lsc-chip">
            <GitBranch size={10} aria-hidden="true" />
            <span>{branchLabel}</span>
          </span>
          <span className="lsc-review__progress">
            {reviewedCount}/{effectiveFiles.length} reviewed
          </span>
        </div>

        <div className="lsc-review__controls">
          <div className="lsc-seg" role="group" aria-label="Diff view mode">
            <button
              aria-pressed={viewMode === 'unified'}
              className={`lsc-seg__btn${viewMode === 'unified' ? ' lsc-seg__btn--active' : ''}`}
              onClick={() => setViewMode('unified')}
              type="button"
            >
              <Rows2 size={11} aria-hidden="true" />
              <span>Unified</span>
            </button>
            <button
              aria-pressed={viewMode === 'split'}
              className={`lsc-seg__btn${viewMode === 'split' ? ' lsc-seg__btn--active' : ''}`}
              onClick={() => setViewMode('split')}
              type="button"
            >
              <Columns2 size={11} aria-hidden="true" />
              <span>Split</span>
            </button>
          </div>
          <button
            aria-label="Refresh changes"
            className="lsc-icon-btn"
            disabled={loading}
            onClick={() => void loadChanges()}
            type="button"
          >
            <RefreshCw size={12} />
          </button>
          <button
            aria-label="Layouts & Mods"
            className="lsc-icon-btn"
            data-testid="layout-open-settings-btn"
            onClick={openLayoutsSettings}
            title="Switch layout or open Layouts & Mods"
            type="button"
          >
            <LayoutGrid size={12} aria-hidden="true" />
          </button>
        </div>
      </header>

      {/* Compact file picker shown automatically at narrow container widths */}
      {effectiveFiles.length > 0 && (
        <div className="lsc-review__compact-picker">
          <FileCode2 size={12} aria-hidden="true" />
          <select
            aria-label="Select changed file"
            className="lsc-review__select"
            onChange={(e) => setSelectedPath(e.target.value)}
            value={activePath ?? ''}
          >
            {effectiveFiles.map((file) => (
              <option key={file.path} value={file.path}>
                [{STATUS_CODE[file.status].code}] {file.path}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="lsc-review__body">
        <aside className="lsc-review__files" data-testid="layout-review-files">
          <label className="lsc-search lsc-search--full">
            <Search size={11} aria-hidden="true" />
            <input
              aria-label="Filter changed files"
              className="lsc-search__input"
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter files..."
              type="search"
              value={query}
            />
          </label>
          <div className="lsc-review__file-list">
            {filteredFiles.length === 0 ? (
              <div className="lsc-editor__empty">
                <CheckCircle2 size={14} aria-hidden="true" />
                <span>Clean tree</span>
              </div>
            ) : (
              filteredFiles.map((file) => {
                const badge = STATUS_CODE[file.status];
                const isSelected = file.path === activePath;
                const isReviewed = Boolean(reviewedPaths[file.path]);
                const lastSlash = file.path.lastIndexOf('/');
                const fileName = lastSlash >= 0 ? file.path.slice(lastSlash + 1) : file.path;
                const parentDir = lastSlash > 0 ? file.path.slice(0, lastSlash) : '';
                return (
                  <div
                    key={file.path}
                    className={`lsc-review__file-row${
                      isSelected ? ' lsc-review__file-row--active' : ''
                    }`}
                  >
                    <button
                      aria-label={`Mark ${file.path} reviewed`}
                      aria-pressed={isReviewed}
                      className={`lsc-review__check${
                        isReviewed ? ' lsc-review__check--done' : ''
                      }`}
                      onClick={() =>
                        setReviewedPaths((prev) => ({ ...prev, [file.path]: !prev[file.path] }))
                      }
                      type="button"
                    >
                      {isReviewed && <Check size={10} />}
                    </button>
                    <button
                      className="lsc-review__file-trigger"
                      onClick={() => setSelectedPath(file.path)}
                      title={file.path}
                      type="button"
                    >
                      <span className={`lsc-status-tag lsc-status-tag--${badge.tone}`}>
                        {badge.code}
                      </span>
                      <span className="lsc-review__file-meta">
                        <span className="lsc-review__file-name">{fileName}</span>
                        {parentDir && <span className="lsc-review__file-dir">{parentDir}</span>}
                      </span>
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </aside>

        <div className="lsc-review__diff-pane" data-testid="layout-review-diff-pane">
          {activeFile ? (
            <>
              <div className="lsc-review__file-bar">
                <span className="lsc-review__active-path" title={activeFile.path}>
                  {activeFile.path}
                </span>
                <div className="lsc-review__file-actions">
                  <button
                    className="lsc-action-btn"
                    disabled={busyStagePath === activeFile.path}
                    onClick={() => void handleToggleStage(activeFile)}
                    type="button"
                  >
                    {activeFile.staged ? 'Unstage' : 'Stage'}
                  </button>
                  <button
                    className="lsc-action-btn lsc-action-btn--primary"
                    data-testid="layout-review-ask-agent"
                    onClick={handleAskAgentReview}
                    type="button"
                  >
                    <MessageSquarePlus size={12} aria-hidden="true" />
                    <span>Ask agent</span>
                  </button>
                </div>
              </div>

              <div className="lsc-review__scroll">
                {diffLoading ? (
                  <div className="lsc-editor__empty">Loading diff...</div>
                ) : diffLines.length === 0 ? (
                  <div className="lsc-editor__empty">
                    {workspaceName ? `${workspaceName}: ` : ''}No diff hunks for {activeFile.path}.
                  </div>
                ) : viewMode === 'unified' ? (
                  <div className="lsc-code-lines">
                    {diffLines.map((line, idx) => (
                      <div key={idx} className={`lsc-diff-line lsc-diff-line--${line.kind}`}>
                        <span className="lsc-line-num">{line.oldNumber ?? ''}</span>
                        <span className="lsc-line-num">{line.newNumber ?? ''}</span>
                        <code className="lsc-line-code">{line.text}</code>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="lsc-diff-split">
                    {splitPairs.map((pair, idx) => (
                      <div key={idx} className="lsc-diff-split__row">
                        <div
                          className={`lsc-diff-split__cell lsc-diff-line--${
                            pair.left?.kind ?? 'empty'
                          }`}
                        >
                          <span className="lsc-line-num">{pair.left?.oldNumber ?? ''}</span>
                          <code className="lsc-line-code">{pair.left?.text ?? ''}</code>
                        </div>
                        <div
                          className={`lsc-diff-split__cell lsc-diff-line--${
                            pair.right?.kind ?? 'empty'
                          }`}
                        >
                          <span className="lsc-line-num">{pair.right?.newNumber ?? ''}</span>
                          <code className="lsc-line-code">{pair.right?.text ?? ''}</code>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="lsc-editor__empty">
              <FileDiff size={16} aria-hidden="true" />
              <span>No modified files to review in this workspace.</span>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
