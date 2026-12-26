import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import type { FileDiffContentsLoader } from '@pierre/diffs';
import type { DiffData } from '../chat/types';
import { useMessages } from '../../../lib/i18n';
import { filesDiffsMessages } from '../../../lib/i18n/messages/filesDiffs';
import type {
  DiffCommentSide,
  DiffLineComment,
  DiffLineCommentDraft,
} from './DiffInlineComments';
import { useDiffInlineCommentsContext } from './DiffCommentBar';
import './diff-inline-comments.css';

const LazyKiteDiffView = React.lazy(() =>
  import('../../diffs/KiteDiffView').then((m) => ({ default: m.KiteDiffView }))
);

interface HoveredLineTarget {
  lineNumber: number;
  side: DiffCommentSide;
  fallbackText: string;
  topPx: number;
}

interface ComposerLineTarget {
  lineNumber: number;
  side: DiffCommentSide;
  linePreview: string;
  topPx: number;
}

export interface DiffCodeViewerProps {
  diff: DiffData | null;
  layout: 'unified' | 'split';
  wordWrap: boolean;
  ignoreWhitespace?: boolean;
  filePath?: string;
  oldPath?: string | null;
  status?: string;
  cacheKey?: string;
  loadDiffFiles?: FileDiffContentsLoader;
  comments?: readonly DiffLineComment[];
  onAddComment?: (draft: DiffLineCommentDraft) => void;
  onUpdateComment?: (commentId: string, body: string) => void;
  onDeleteComment?: (commentId: string) => void;
}

function findLinePreviewFromDiff(
  diff: DiffData | null,
  lineNumber: number,
  side: DiffCommentSide,
  fallbackText: string
): string {
  if (diff?.lines) {
    for (const line of diff.lines) {
      if (side === 'old' && line.oldNumber === lineNumber) {
        return line.text;
      }
      if (side === 'new' && line.newNumber === lineNumber) {
        return line.text;
      }
    }
  }
  return fallbackText.trim();
}

export const DiffCodeViewer = React.memo<DiffCodeViewerProps>(({
  diff,
  layout,
  wordWrap,
  ignoreWhitespace = false,
  filePath,
  oldPath,
  status,
  cacheKey,
  loadDiffFiles,
  comments: propComments,
  onAddComment: propOnAddComment,
  onUpdateComment: propOnUpdateComment,
  onDeleteComment: propOnDeleteComment,
}) => {
  const { t } = useMessages(filesDiffsMessages);
  const ctx = useDiffInlineCommentsContext();

  const resolvedAddComment = propOnAddComment ?? ctx?.addComment;
  const resolvedUpdateComment = propOnUpdateComment ?? ctx?.updateComment;
  const resolvedDeleteComment = propOnDeleteComment ?? ctx?.deleteComment;

  const fileComments = useMemo<readonly DiffLineComment[]>(() => {
    if (propComments) return propComments;
    if (!ctx || !filePath) return [];
    return ctx.comments
      .filter((c) => c.filePath === filePath)
      .sort((a, b) =>
        a.lineNumber !== b.lineNumber
          ? a.lineNumber - b.lineNumber
          : a.side !== b.side
          ? a.side === 'old'
            ? -1
            : 1
          : a.createdAtMs - b.createdAtMs
      );
  }, [propComments, ctx, filePath]);

  const commentingEnabled = Boolean(filePath && resolvedAddComment);

  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const hideTimerRef = useRef<number | null>(null);

  const [hoveredLine, setHoveredLine] = useState<HoveredLineTarget | null>(null);
  const [composerTarget, setComposerTarget] = useState<ComposerLineTarget | null>(null);
  const [draftBody, setDraftBody] = useState('');
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editingBody, setEditingBody] = useState('');

  const cancelHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const scheduleHideHovered = useCallback(() => {
    cancelHideTimer();
    hideTimerRef.current = window.setTimeout(() => {
      setHoveredLine(null);
    }, 180);
  }, [cancelHideTimer]);

  useEffect(() => {
    return () => cancelHideTimer();
  }, [cancelHideTimer]);

  // Shadow DOM hover bridge for @pierre/diffs lines -> crisp 20px `+` gutter button
  useEffect(() => {
    if (!commentingEnabled) {
      setHoveredLine(null);
      return;
    }
    const wrapperEl = wrapperRef.current;
    if (!wrapperEl) return;

    let attachedRoot: ShadowRoot | null = null;
    let lastLineEl: HTMLElement | null = null;
    let pendingLineEl: HTMLElement | null = null;
    let rafId: number | null = null;
    let mo: MutationObserver | null = null;

    const flushHoverUpdate = () => {
      rafId = null;
      const lineEl = pendingLineEl;
      pendingLineEl = null;
      if (!lineEl || !lineEl.isConnected) return;

      const rawNum =
        lineEl.getAttribute('data-line') ??
        lineEl.getAttribute('data-column-number') ??
        '';
      const lineNumber = Number.parseInt(rawNum, 10);
      if (!Number.isFinite(lineNumber) || lineNumber <= 0) return;

      const lineType = lineEl.getAttribute('data-line-type') ?? '';
      const side: DiffCommentSide =
        lineType === 'change-deletion' || Boolean(lineEl.closest('[data-deletions]'))
          ? 'old'
          : 'new';

      const wrapperRect = wrapperEl.getBoundingClientRect();
      const lineRect = lineEl.getBoundingClientRect();
      const topPx = Math.max(0, Math.round(lineRect.top - wrapperRect.top));
      const next: HoveredLineTarget = {
        lineNumber,
        side,
        fallbackText: lineEl.textContent ?? '',
        topPx,
      };

      setHoveredLine((prev) =>
        prev &&
        prev.lineNumber === next.lineNumber &&
        prev.side === next.side &&
        Math.abs(prev.topPx - next.topPx) <= 1
          ? prev
          : next
      );
    };

    const handlePointerOver = (event: Event) => {
      const target = event.target as HTMLElement | null;
      if (!target || typeof target.closest !== 'function') return;

      const lineEl = target.closest<HTMLElement>('[data-line], [data-column-number]');
      if (!lineEl) return;
      cancelHideTimer();
      if (lineEl === lastLineEl) return;
      lastLineEl = lineEl;
      pendingLineEl = lineEl;

      if (rafId === null) {
        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
          rafId = window.requestAnimationFrame(flushHoverUpdate);
        } else {
          flushHoverUpdate();
        }
      }
    };

    const handlePointerLeave = () => {
      lastLineEl = null;
      pendingLineEl = null;
      if (rafId !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      scheduleHideHovered();
    };

    const attachToShadow = () => {
      const diffsEl = wrapperEl.querySelector('diffs-container');
      const root = diffsEl?.shadowRoot ?? null;
      if (!root || root === attachedRoot) return;
      if (attachedRoot) {
        attachedRoot.removeEventListener('mouseover', handlePointerOver);
        attachedRoot.removeEventListener('mouseleave', handlePointerLeave);
      }
      attachedRoot = root;
      attachedRoot.addEventListener('mouseover', handlePointerOver);
      attachedRoot.addEventListener('mouseleave', handlePointerLeave);
      // Disconnect observer once attached to avoid running on every DOM mutation
      mo?.disconnect();
    };

    attachToShadow();

    if (!attachedRoot && typeof MutationObserver !== 'undefined') {
      mo = new MutationObserver(() => attachToShadow());
      mo.observe(wrapperEl, { childList: true, subtree: true });
    }

    return () => {
      mo?.disconnect();
      if (rafId !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (attachedRoot) {
        attachedRoot.removeEventListener('mouseover', handlePointerOver);
        attachedRoot.removeEventListener('mouseleave', handlePointerLeave);
      }
    };
  }, [commentingEnabled, cancelHideTimer, scheduleHideHovered]);

  const handleOpenComposer = useCallback(
    (target: HoveredLineTarget) => {
      const linePreview = findLinePreviewFromDiff(
        diff,
        target.lineNumber,
        target.side,
        target.fallbackText
      );
      setComposerTarget({
        lineNumber: target.lineNumber,
        side: target.side,
        linePreview,
        topPx: target.topPx,
      });
      setDraftBody('');
      setEditingCommentId(null);
    },
    [diff]
  );

  const handleSaveDraft = useCallback(() => {
    if (!composerTarget || !filePath || !resolvedAddComment) return;
    const trimmed = draftBody.trim();
    if (!trimmed) return;
    resolvedAddComment({
      filePath,
      lineNumber: composerTarget.lineNumber,
      side: composerTarget.side,
      linePreview: composerTarget.linePreview,
      body: trimmed,
    });
    setComposerTarget(null);
    setDraftBody('');
  }, [composerTarget, filePath, resolvedAddComment, draftBody]);

  const handleCancelDraft = useCallback(() => {
    setComposerTarget(null);
    setDraftBody('');
  }, []);

  const handleDraftKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleCancelDraft();
      } else if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleSaveDraft();
      }
    },
    [handleCancelDraft, handleSaveDraft]
  );

  const handleStartEdit = useCallback((comment: DiffLineComment) => {
    setEditingCommentId(comment.id);
    setEditingBody(comment.body);
    setComposerTarget(null);
  }, []);

  const handleSaveEdit = useCallback(() => {
    if (!editingCommentId || !resolvedUpdateComment) return;
    const trimmed = editingBody.trim();
    if (!trimmed) return;
    resolvedUpdateComment(editingCommentId, trimmed);
    setEditingCommentId(null);
    setEditingBody('');
  }, [editingCommentId, resolvedUpdateComment, editingBody]);

  const handleCancelEdit = useCallback(() => {
    setEditingCommentId(null);
    setEditingBody('');
  }, []);

  const handleEditKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleCancelEdit();
      } else if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleSaveEdit();
      }
    },
    [handleCancelEdit, handleSaveEdit]
  );

  return (
    <div
      className="diff-code-viewer"
      ref={wrapperRef}
      onMouseLeave={scheduleHideHovered}
    >
      <Suspense fallback={<div className="kite-diff-surface kite-diff-surface--loading" />}>
        <LazyKiteDiffView
          diff={diff}
          filePath={filePath}
          oldPath={oldPath}
          status={status}
          layout={layout}
          wordWrap={wordWrap}
          ignoreWhitespace={ignoreWhitespace}
          hideFileHeader={true}
          lineDiffType="word-alt"
          cacheKey={cacheKey}
          loadDiffFiles={loadDiffFiles}
          emptyMessage={t('diffNoChangesOrEmpty')}
        />
      </Suspense>

      {/* Hover-revealed 20px gutter `+` trigger */}
      {commentingEnabled && hoveredLine && (
        <button
          type="button"
          className="diff-gutter-comment-btn"
          style={{ top: `${hoveredLine.topPx}px` }}
          onMouseEnter={cancelHideTimer}
          onMouseLeave={scheduleHideHovered}
          onClick={() => handleOpenComposer(hoveredLine)}
          aria-label={`Add comment on line ${hoveredLine.lineNumber}`}
          title={`Comment on L${hoveredLine.lineNumber}`}
          data-testid="diff-gutter-comment-btn"
        >
          <Plus size={12} aria-hidden="true" />
        </button>
      )}

      {/* Inline Line-Comment Composer */}
      {commentingEnabled && composerTarget && (
        <div
          className="diff-inline-composer"
          role="region"
          aria-label={`Comment composer for line ${composerTarget.lineNumber}`}
          data-testid="diff-inline-composer"
        >
          <div className="diff-inline-composer__header">
            <span className="diff-inline-comment-badge">L{composerTarget.lineNumber}</span>
            <span className={`diff-inline-comment-side diff-inline-comment-side--${composerTarget.side}`}>
              {composerTarget.side}
            </span>
            {composerTarget.linePreview && (
              <code className="diff-inline-composer__preview">{composerTarget.linePreview}</code>
            )}
          </div>
          <textarea
            className="diff-inline-composer__input"
            value={draftBody}
            onChange={(e) => setDraftBody(e.target.value)}
            onKeyDown={handleDraftKeyDown}
            placeholder="Add a review comment for this line… (Enter to save, Esc to cancel)"
            rows={2}
            autoFocus
            data-testid="diff-inline-composer-input"
          />
          <div className="diff-inline-composer__footer">
            <span className="diff-inline-composer__hint">Enter to save · Shift+Enter newline · Esc cancel</span>
            <div className="diff-inline-composer__actions">
              <button
                type="button"
                className="diff-inline-composer__btn"
                onClick={handleCancelDraft}
              >
                Cancel
              </button>
              <button
                type="button"
                className="diff-inline-composer__btn diff-inline-composer__btn--save"
                disabled={!draftBody.trim()}
                onClick={handleSaveDraft}
                data-testid="diff-inline-composer-save"
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Saved Studio Inline Comment Cards */}
      {fileComments.length > 0 && (
        <div
          className="diff-inline-comments-list"
          role="list"
          aria-label="Inline line comments"
          data-testid="diff-inline-comments-list"
        >
          {fileComments.map((comment) => {
            const isEditing = editingCommentId === comment.id;
            return (
              <div
                key={comment.id}
                className="diff-inline-comment-card"
                role="listitem"
                data-testid={`diff-inline-comment-${comment.lineNumber}`}
              >
                <div className="diff-inline-comment-card__head">
                  <div className="diff-inline-comment-card__meta">
                    <span className="diff-inline-comment-badge">L{comment.lineNumber}</span>
                    <span className={`diff-inline-comment-side diff-inline-comment-side--${comment.side}`}>
                      {comment.side}
                    </span>
                    {comment.linePreview && (
                      <code className="diff-inline-comment-card__quote">{comment.linePreview}</code>
                    )}
                  </div>
                  {!isEditing && (resolvedUpdateComment || resolvedDeleteComment) && (
                    <div className="diff-inline-comment-card__actions">
                      {resolvedUpdateComment && (
                        <button
                          type="button"
                          className="diff-inline-comment-card__icon-btn"
                          onClick={() => handleStartEdit(comment)}
                          aria-label={`Edit comment on line ${comment.lineNumber}`}
                          title="Edit comment"
                        >
                          <Pencil size={11} aria-hidden="true" />
                        </button>
                      )}
                      {resolvedDeleteComment && (
                        <button
                          type="button"
                          className="diff-inline-comment-card__icon-btn diff-inline-comment-card__icon-btn--danger"
                          onClick={() => resolvedDeleteComment(comment.id)}
                          aria-label={`Delete comment on line ${comment.lineNumber}`}
                          title="Delete comment"
                        >
                          <Trash2 size={11} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {isEditing ? (
                  <div className="diff-inline-comment-card__edit">
                    <textarea
                      className="diff-inline-composer__input"
                      value={editingBody}
                      onChange={(e) => setEditingBody(e.target.value)}
                      onKeyDown={handleEditKeyDown}
                      rows={2}
                      autoFocus
                      data-testid="diff-inline-edit-input"
                    />
                    <div className="diff-inline-composer__actions">
                      <button
                        type="button"
                        className="diff-inline-composer__btn"
                        onClick={handleCancelEdit}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="diff-inline-composer__btn diff-inline-composer__btn--save"
                        disabled={!editingBody.trim()}
                        onClick={handleSaveEdit}
                      >
                        Save
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="diff-inline-comment-card__body">{comment.body}</p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});
