import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  MessageSquarePlus,
  Send,
  Trash2,
} from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { modsPrimaryMessages } from '../../../lib/i18n/messages/modsPrimary';
import {
  buildSplitRows,
  parseUnifiedDiff,
  type DiffFileStatus,
  type ParsedDiffFile,
  type ParsedDiffLine,
} from '../../../lib/show/diffParser';
import type { ShowDiffBlock as ShowDiffBlockType } from '../../../lib/show/types';
import './show-blocks-data.css';
import './show-panel.css';

export interface ShowDiffBlockProps {
  block: ShowDiffBlockType;
  onSubmitLineComment?: (path: string, line: number, text: string) => Promise<void> | void;
  onSubmitReviewBatch?: (summary: string) => Promise<void> | void;
  submitting?: boolean;
}

interface DraftComment {
  id: string;
  path: string;
  line: number;
  text: string;
}

interface ActiveCommentTarget {
  rowKey: string;
  path: string;
  line: number;
}

type ModsPrimaryKey = keyof typeof modsPrimaryMessages.en;

const STATUS_LABEL_KEYS: Record<DiffFileStatus, ModsPrimaryKey> = {
  added: 'showDiffStatusAdded',
  deleted: 'showDiffStatusDeleted',
  modified: 'showDiffStatusModified',
  renamed: 'showDiffStatusRenamed',
};

function resolveLineNumber(line: ParsedDiffLine): number | null {
  return line.newLine ?? line.oldLine;
}

function lineSign(type: ParsedDiffLine['type']): string {
  if (type === 'add') return '+';
  if (type === 'del') return '-';
  return ' ';
}

function buildReviewSummary(drafts: readonly DraftComment[]): string {
  return drafts
    .map((d) => `- ${d.path}:${d.line} — ${d.text}`)
    .join('\n');
}

export const ShowDiffBlock: React.FC<ShowDiffBlockProps> = ({
  block,
  onSubmitLineComment,
  onSubmitReviewBatch,
  submitting = false,
}) => {
  const { t } = useMessages(modsPrimaryMessages);
  const extended = block as ShowDiffBlockType & {
    resolved_patch?: string;
    resolvedPatch?: string;
  };
  const patchText = extended.resolved_patch ?? extended.resolvedPatch ?? block.patch ?? '';

  const files = useMemo<ParsedDiffFile[]>(() => parseUnifiedDiff(patchText), [patchText]);

  const totals = useMemo(() => {
    let additions = 0;
    let deletions = 0;
    for (const file of files) {
      additions += file.additions;
      deletions += file.deletions;
    }
    return { additions, deletions };
  }, [files]);

  const [mode, setMode] = useState<'unified' | 'split'>(block.viewMode ?? 'unified');
  const [collapsedByPath, setCollapsedByPath] = useState<Record<string, boolean>>({});
  const [activeTarget, setActiveTarget] = useState<ActiveCommentTarget | null>(null);
  const [commentText, setCommentText] = useState('');
  const [drafts, setDrafts] = useState<DraftComment[]>([]);

  const allCollapsed =
    files.length > 0 && files.every((file) => Boolean(collapsedByPath[file.displayPath]));

  const toggleAllFiles = () => {
    const nextValue = !allCollapsed;
    const next: Record<string, boolean> = {};
    for (const file of files) {
      next[file.displayPath] = nextValue;
    }
    setCollapsedByPath(next);
  };

  const toggleFile = (path: string) => {
    setCollapsedByPath((prev) => ({ ...prev, [path]: !prev[path] }));
  };

  const openComposer = (rowKey: string, path: string, line: number | null) => {
    if (line === null) return;
    setActiveTarget((prev) => (prev?.rowKey === rowKey ? null : { rowKey, path, line }));
    setCommentText('');
  };

  const handleQueueDraft = () => {
    const trimmed = commentText.trim();
    if (!activeTarget || !trimmed) return;
    setDrafts((prev) => [
      ...prev,
      {
        id: `${activeTarget.path}:${activeTarget.line}:${Date.now()}:${prev.length}`,
        path: activeTarget.path,
        line: activeTarget.line,
        text: trimmed,
      },
    ]);
    setCommentText('');
    setActiveTarget(null);
  };

  const handleSendImmediate = async () => {
    const trimmed = commentText.trim();
    if (!activeTarget || !trimmed) return;
    await onSubmitLineComment?.(activeTarget.path, activeTarget.line, trimmed);
    setCommentText('');
    setActiveTarget(null);
  };

  const handleRemoveDraft = (id: string) => {
    setDrafts((prev) => prev.filter((d) => d.id !== id));
  };

  const handleSubmitBatch = async () => {
    if (drafts.length === 0) return;
    const summary = buildReviewSummary(drafts);
    await onSubmitReviewBatch?.(summary);
    setDrafts([]);
  };

  const renderCommentComposer = (target: ActiveCommentTarget) => (
    <div className="show-diff__comment-box" data-testid="show-diff-comment-box">
      <div className="show-row--between">
        <span className="show-diff__draft-loc">
          {t('showDiffCommentLocation', { path: target.path, line: target.line })}
        </span>
      </div>
      <textarea
        className="show-textarea"
        aria-label={t('showDiffCommentAria', { path: target.path, line: target.line })}
        placeholder={t('showDiffCommentPlaceholder')}
        value={commentText}
        onChange={(e) => setCommentText(e.target.value)}
        disabled={submitting}
      />
      <div className="show-row show-row--wrap">
        <button
          type="button"
          className="show-btn show-btn--primary"
          disabled={submitting || !commentText.trim()}
          onClick={() => void handleSendImmediate()}
        >
          <Send size={12} aria-hidden="true" />
          <span>{t('showDiffSendComment')}</span>
        </button>
        <button
          type="button"
          className="show-btn"
          disabled={submitting || !commentText.trim()}
          onClick={handleQueueDraft}
        >
          <MessageSquarePlus size={12} aria-hidden="true" />
          <span>{t('showDiffAddToReview')}</span>
        </button>
        <button
          type="button"
          className="show-btn"
          onClick={() => {
            setActiveTarget(null);
            setCommentText('');
          }}
        >
          {t('cancel')}
        </button>
      </div>
    </div>
  );

  const renderLineDrafts = (path: string, line: number | null) => {
    if (line === null) return null;
    const matching = drafts.filter((d) => d.path === path && d.line === line);
    if (matching.length === 0) return null;
    return (
      <div className="show-diff__inline-drafts">
        {matching.map((draft) => (
          <div key={draft.id} className="show-diff__draft-row">
            <span>{draft.text}</span>
            <button
              type="button"
              className="show-btn show-btn--icon"
              aria-label={t('showDiffDeleteDraftAria')}
              onClick={() => handleRemoveDraft(draft.id)}
            >
              <Trash2 size={12} aria-hidden="true" />
            </button>
          </div>
        ))}
      </div>
    );
  };

  return (
    <section className="show-block show-diff" data-testid="show-diff-block">
      <div className="show-diff__toolbar">
        <div className="show-diff__stats">
          <span className="show-block__badge">
            {t(files.length === 1 ? 'showDiffFileCountOne' : 'showDiffFileCountMany', {
              count: files.length,
            })}
          </span>
          <span className="show-diff__stat-add">+{totals.additions}</span>
          <span className="show-diff__stat-del">-{totals.deletions}</span>
        </div>

        <div className="show-row show-row--wrap">
          <div className="show-segmented" role="group" aria-label={t('showDiffViewModeAria')}>
            <button
              type="button"
              className="show-segmented__item"
              aria-pressed={mode === 'unified'}
              onClick={() => setMode('unified')}
            >
              {t('showDiffUnified')}
            </button>
            <button
              type="button"
              className="show-segmented__item"
              aria-pressed={mode === 'split'}
              onClick={() => setMode('split')}
            >
              {t('showDiffSplit')}
            </button>
          </div>

          {files.length > 0 ? (
            <button type="button" className="show-btn" onClick={toggleAllFiles}>
              {allCollapsed ? t('showDiffExpandAll') : t('showDiffCollapseAll')}
            </button>
          ) : null}

          {drafts.length > 0 ? (
            <button
              type="button"
              className="show-btn show-btn--primary"
              disabled={submitting}
              onClick={() => void handleSubmitBatch()}
              data-testid="show-diff-submit-review"
            >
              <Send size={12} aria-hidden="true" />
              <span>{t('showDiffSubmitReview', { count: drafts.length })}</span>
            </button>
          ) : null}
        </div>
      </div>

      {drafts.length > 0 ? (
        <div className="show-diff__drafts" data-testid="show-diff-drafts">
          {drafts.map((draft) => (
            <div key={draft.id} className="show-diff__draft-row">
              <span>
                <span className="show-diff__draft-loc">
                  {draft.path}:{draft.line}
                </span>{' '}
                {draft.text}
              </span>
              <button
                type="button"
                className="show-btn show-btn--icon"
                aria-label={t('showDiffRemoveCommentAria', { path: draft.path, line: draft.line })}
                onClick={() => handleRemoveDraft(draft.id)}
              >
                <Trash2 size={12} aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      ) : null}

      {files.length === 0 ? (
        <p className="show-muted-note">{t('showDiffEmpty')}</p>
      ) : (
        files.map((file) => {
          const isCollapsed = Boolean(collapsedByPath[file.displayPath]);
          return (
            <div key={file.displayPath} className="show-diff__file" data-testid="show-diff-file">
              <button
                type="button"
                className="show-diff__file-header"
                aria-expanded={!isCollapsed}
                onClick={() => toggleFile(file.displayPath)}
              >
                <span className="show-diff__file-left">
                  {isCollapsed ? (
                    <ChevronRight size={14} aria-hidden="true" />
                  ) : (
                    <ChevronDown size={14} aria-hidden="true" />
                  )}
                  <span className={`show-diff__status show-diff__status--${file.status}`}>
                    {t(STATUS_LABEL_KEYS[file.status])}
                  </span>
                  <span className="show-diff__file-path" title={file.displayPath}>
                    {file.displayPath}
                  </span>
                </span>
                <span className="show-diff__stats">
                  <span className="show-diff__stat-add">+{file.additions}</span>
                  <span className="show-diff__stat-del">-{file.deletions}</span>
                </span>
              </button>

              {!isCollapsed ? (
                file.binary ? (
                  <div className="show-diff__hunk-hdr">{t('showDiffBinaryFile')}</div>
                ) : (
                  <div className="show-diff__hunks">
                    {file.hunks.map((hunk, hunkIdx) => (
                      <div key={`${file.displayPath}-h-${hunkIdx}`}>
                        <div className="show-diff__hunk-hdr">{hunk.header}</div>

                        {mode === 'unified'
                          ? hunk.lines.map((line, lineIdx) => {
                              const rowKey = `${file.displayPath}:${hunkIdx}:${lineIdx}`;
                              const ln = resolveLineNumber(line);
                              const interactive = line.type !== 'meta' && ln !== null;
                              const isActive = activeTarget?.rowKey === rowKey;
                              return (
                                <React.Fragment key={rowKey}>
                                  <button
                                    type="button"
                                    className={`show-diff__line show-diff__line--${line.type}`}
                                    disabled={!interactive}
                                    onClick={() => openComposer(rowKey, file.displayPath, ln)}
                                  >
                                    <span className="show-diff__ln">{line.oldLine ?? ''}</span>
                                    <span className="show-diff__ln">{line.newLine ?? ''}</span>
                                    <span className="show-diff__sign">{lineSign(line.type)}</span>
                                    <span className="show-diff__code">{line.content || ' '}</span>
                                  </button>
                                  {renderLineDrafts(file.displayPath, ln)}
                                  {isActive && activeTarget ? renderCommentComposer(activeTarget) : null}
                                </React.Fragment>
                              );
                            })
                          : buildSplitRows(hunk).map((row, rowIdx) => {
                              const rowKey = `${file.displayPath}:${hunkIdx}:split:${rowIdx}`;
                              const leftLine = row.left ? resolveLineNumber(row.left) : null;
                              const rightLine = row.right ? resolveLineNumber(row.right) : null;
                              const isActive =
                                activeTarget?.rowKey === `${rowKey}:L` ||
                                activeTarget?.rowKey === `${rowKey}:R`;
                              const activeLn = rightLine ?? leftLine;

                              return (
                                <React.Fragment key={rowKey}>
                                  <div className="show-diff__split-row" data-testid="show-diff-split-row">
                                    <button
                                      type="button"
                                      className={`show-diff__split-cell ${
                                        row.left ? `show-diff__split-cell--${row.left.type}` : 'show-diff__split-cell--empty'
                                      }`}
                                      disabled={!row.left || leftLine === null}
                                      onClick={() =>
                                        openComposer(`${rowKey}:L`, file.displayPath, leftLine)
                                      }
                                    >
                                      <span className="show-diff__ln">{row.left?.oldLine ?? ''}</span>
                                      <span className="show-diff__code">{row.left?.content ?? ''}</span>
                                    </button>
                                    <button
                                      type="button"
                                      className={`show-diff__split-cell ${
                                        row.right ? `show-diff__split-cell--${row.right.type}` : 'show-diff__split-cell--empty'
                                      }`}
                                      disabled={!row.right || rightLine === null}
                                      onClick={() =>
                                        openComposer(`${rowKey}:R`, file.displayPath, rightLine)
                                      }
                                    >
                                      <span className="show-diff__ln">{row.right?.newLine ?? ''}</span>
                                      <span className="show-diff__code">{row.right?.content ?? ''}</span>
                                    </button>
                                  </div>
                                  {renderLineDrafts(file.displayPath, activeLn)}
                                  {isActive && activeTarget ? renderCommentComposer(activeTarget) : null}
                                </React.Fragment>
                              );
                            })}
                      </div>
                    ))}
                  </div>
                )
              ) : null}
            </div>
          );
        })
      )}
    </section>
  );
};
