import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  MessageSquare,
  RefreshCw,
  Send,
  X,
} from 'lucide-react';
import { useMessages } from '../../lib/i18n';
import { surfacesMessages } from '../../lib/i18n/messages/surfaces';
import { computeSurfaceDiff } from '../../lib/surfaces/surfaceDiff';
import { submitSurfaceEvent } from '../../lib/surfaces/surfaceIpc';
import type {
  ReviewFile,
  ReviewHunkDecision,
  ReviewSpec,
  SurfaceSnapshot,
} from '../../lib/surfaces/types';
import { SurfaceCardFrame, type SurfaceSendState } from './SurfaceCardFrame';
import type { InteractiveSurfaceProps } from './TableSurface';
import './surfaces-panels.css';

interface FlatHunkRef {
  filePath: string;
  hunkId: string;
  key: string;
}

function fileStatusClass(status?: ReviewFile['status']): string {
  switch (status) {
    case 'added':
      return 'ksp-pill ksp-pill--ok';
    case 'deleted':
      return 'ksp-pill ksp-pill--danger';
    case 'renamed':
      return 'ksp-pill';
    default:
      return 'ksp-pill ksp-pill--warn';
  }
}

export const ReviewSurface: React.FC<InteractiveSurfaceProps<'review'>> = ({
  snapshot,
  workspacePath,
  pinned,
  expanded,
  presentation,
  onTogglePin,
  onToggleExpand,
  onSnapshotUpdated,
}) => {
  const { t } = useMessages(surfacesMessages);
  const [workingSpec, setWorkingSpec] = useState<ReviewSpec>(snapshot.spec);
  const [collapsedFiles, setCollapsedFiles] = useState<Set<string>>(() => new Set());
  const [openComments, setOpenComments] = useState<Set<string>>(() => new Set());
  const [activeHunkIndex, setActiveHunkIndex] = useState(0);
  const [sendState, setSendState] = useState<SurfaceSendState>({ status: 'idle' });
  const commentRefs = useRef<Record<string, HTMLTextAreaElement | null>>({});

  useEffect(() => {
    setWorkingSpec(snapshot.spec);
    setSendState({ status: 'idle' });
  }, [snapshot.id, snapshot.version, snapshot.spec]);

  const flatHunks = useMemo<FlatHunkRef[]>(() => {
    const list: FlatHunkRef[] = [];
    for (const file of workingSpec.files) {
      for (const hunk of file.hunks) {
        list.push({ filePath: file.path, hunkId: hunk.id, key: `${file.path}::${hunk.id}` });
      }
    }
    return list;
  }, [workingSpec.files]);

  const { decidedCount, totalHunks } = useMemo(() => {
    let decided = 0;
    let total = 0;
    for (const file of workingSpec.files) {
      for (const hunk of file.hunks) {
        total += 1;
        if (hunk.decision || hunk.applied) decided += 1;
      }
    }
    return { decidedCount: decided, totalHunks: total };
  }, [workingSpec.files]);

  const diff = useMemo(
    () => computeSurfaceDiff('review', snapshot.spec, workingSpec),
    [snapshot.spec, workingSpec]
  );

  const pct = totalHunks > 0 ? Math.round((decidedCount / totalHunks) * 100) : 0;

  const setHunkDecision = (filePath: string, hunkId: string, decision: ReviewHunkDecision) => {
    setWorkingSpec((prev) => ({
      ...prev,
      files: prev.files.map((f) =>
        f.path !== filePath
          ? f
          : {
              ...f,
              hunks: f.hunks.map((h) => (h.id === hunkId ? { ...h, decision } : h)),
            }
      ),
    }));
    setSendState({ status: 'idle' });
  };

  const setHunkComment = (filePath: string, hunkId: string, comment: string) => {
    setWorkingSpec((prev) => ({
      ...prev,
      files: prev.files.map((f) =>
        f.path !== filePath
          ? f
          : {
              ...f,
              hunks: f.hunks.map((h) =>
                h.id === hunkId
                  ? { ...h, comment, decision: h.decision ?? 'comment' }
                  : h
              ),
            }
      ),
    }));
    setSendState({ status: 'idle' });
  };

  const setFileDecision = (filePath: string, decision: 'accept' | 'reject') => {
    setWorkingSpec((prev) => ({
      ...prev,
      files: prev.files.map((f) =>
        f.path !== filePath
          ? f
          : {
              ...f,
              hunks: f.hunks.map((h) => ({ ...h, decision })),
            }
      ),
    }));
    setSendState({ status: 'idle' });
  };

  const acceptAll = () => {
    setWorkingSpec((prev) => ({
      ...prev,
      files: prev.files.map((f) => ({
        ...f,
        hunks: f.hunks.map((h) => ({ ...h, decision: 'accept' as const })),
      })),
    }));
    setSendState({ status: 'idle' });
  };

  const toggleCommentBox = (key: string, focusLater = false) => {
    setOpenComments((prev) => {
      const next = new Set(prev);
      if (next.has(key) && !focusLater) next.delete(key);
      else next.add(key);
      return next;
    });
    if (focusLater) {
      window.setTimeout(() => commentRefs.current[key]?.focus(), 0);
    }
  };

  const handleKeyDown = (ev: React.KeyboardEvent<HTMLDivElement>) => {
    const tag = (ev.target as HTMLElement | null)?.tagName;
    if (tag === 'TEXTAREA' || tag === 'INPUT') return;
    if (flatHunks.length === 0) return;

    const current = flatHunks[Math.min(activeHunkIndex, flatHunks.length - 1)];
    if (!current) return;

    if (ev.key === 'j') {
      ev.preventDefault();
      setActiveHunkIndex((idx) => Math.min(flatHunks.length - 1, idx + 1));
    } else if (ev.key === 'k') {
      ev.preventDefault();
      setActiveHunkIndex((idx) => Math.max(0, idx - 1));
    } else if (ev.key === 'a') {
      ev.preventDefault();
      setHunkDecision(current.filePath, current.hunkId, 'accept');
    } else if (ev.key === 'r') {
      ev.preventDefault();
      setHunkDecision(current.filePath, current.hunkId, 'reject');
    } else if (ev.key === 'c') {
      ev.preventDefault();
      setHunkDecision(current.filePath, current.hunkId, 'comment');
      toggleCommentBox(current.key, true);
    }
  };

  const handleSend = async () => {
    if (diff.count === 0) return;
    setSendState({ status: 'sending' });
    try {
      const res = await submitSurfaceEvent(
        {
          threadId: snapshot.threadId,
          id: snapshot.id,
          baseVersion: snapshot.version,
          kind: 'review_decide',
          spec: workingSpec,
          changes: diff.changes,
          summary: diff.summary,
        },
        'review'
      );
      if (res.conflict) {
        setSendState({ status: 'error', message: res.conflictMessage ?? 'Version conflict' });
        return;
      }
      setSendState({ status: 'sent' });
      onSnapshotUpdated?.(res.snapshot as SurfaceSnapshot<'review'>);
    } catch (err) {
      setSendState({
        status: 'error',
        message: err instanceof Error ? err.message : 'Failed to send decisions',
      });
    }
  };

  const sending = sendState.status === 'sending';
  const sendError = sendState.status === 'error' ? sendState.message : null;

  const footerOverride = (
    <footer className="ks-footer" data-testid="surface-footer">
      {diff.count > 0 ? (
        <>
          <span className="ks-changes-pill" data-testid="surface-pending-count">
            {diff.count === 1 ? t('changeOne') : t('changeMany', { count: diff.count })}
          </span>
          {sendError ? (
            <span className="ks-footer__status ks-footer__status--err" title={sendError}>
              <AlertCircle size={13} aria-hidden="true" />
              <span>{sendError}</span>
            </span>
          ) : (
            <span className="ks-footer__guide">Shortcuts: j/k navigate · a accept · r reject · c comment</span>
          )}
          <button
            type="button"
            className="ks-btn"
            disabled={sending}
            onClick={() => {
              setWorkingSpec(snapshot.spec);
              setSendState({ status: 'idle' });
            }}
          >
            {t('discard')}
          </button>
          <button
            type="button"
            className="ks-btn ks-btn--primary"
            disabled={sending}
            data-testid="review-send-btn"
            onClick={() => void handleSend()}
          >
            {sending ? (
              <Loader2 size={12} className="ks-spin" aria-hidden="true" />
            ) : sendError ? (
              <RefreshCw size={12} aria-hidden="true" />
            ) : (
              <Send size={12} aria-hidden="true" />
            )}
            <span>{sending ? t('sending') : sendError ? t('retry') : t('sendDecisions')}</span>
          </button>
        </>
      ) : sendState.status === 'sent' ? (
        <span className="ks-footer__status ks-footer__status--ok" data-testid="surface-sent-status">
          <CheckCircle2 size={13} aria-hidden="true" />
          <span>{t('sent')}</span>
        </span>
      ) : (
        <span className="ks-footer__guide">
          Focus review and press j/k to navigate, a to accept, r to reject, c to comment
        </span>
      )}
    </footer>
  );

  let runningFlatIndex = -1;

  return (
    <SurfaceCardFrame
      id={snapshot.id}
      threadId={snapshot.threadId}
      kind="review"
      title={snapshot.title}
      version={snapshot.version}
      spec={workingSpec}
      workspacePath={workspacePath}
      metaText={t('hunksDecided', { decided: decidedCount, total: totalHunks })}
      bodyVariant="panel"
      footerOverride={footerOverride}
      pinned={pinned}
      expanded={expanded}
      presentation={presentation}
      onTogglePin={onTogglePin}
      onToggleExpand={onToggleExpand}
    >
      <div
        className="ksp-panel ksp-review"
        tabIndex={0}
        data-testid="review-surface-body"
        onKeyDown={handleKeyDown}
      >
        {workingSpec.summary ? <p className="ksp-review__summary">{workingSpec.summary}</p> : null}

        <div className="ksp-checklist-head">
          <div className="ksp-toolbar">
            <span data-testid="review-progress-text">
              {t('hunksDecided', { decided: decidedCount, total: totalHunks })}
            </span>
            <button
              type="button"
              className="ks-btn"
              data-testid="review-accept-all-btn"
              onClick={acceptAll}
            >
              <CheckCheck size={12} aria-hidden="true" />
              <span>{t('acceptAll')}</span>
            </button>
          </div>
          <div className="ksp-progress" aria-hidden="true">
            <div className="ksp-progress__fill" style={{ width: `${pct}%` }} />
          </div>
        </div>

        {workingSpec.files.map((file) => {
          const isCollapsed = collapsedFiles.has(file.path);
          let adds = 0;
          let dels = 0;
          for (const h of file.hunks) {
            for (const l of h.lines) {
              if (l.type === 'add') adds += 1;
              if (l.type === 'del') dels += 1;
            }
          }

          return (
            <section key={file.path} className="ksp-review-file">
              <div className="ksp-review-file__head">
                <button
                  type="button"
                  className="ksp-review-file__toggle"
                  aria-expanded={!isCollapsed}
                  onClick={() =>
                    setCollapsedFiles((prev) => {
                      const next = new Set(prev);
                      if (next.has(file.path)) next.delete(file.path);
                      else next.add(file.path);
                      return next;
                    })
                  }
                >
                  {isCollapsed ? (
                    <ChevronRight size={13} aria-hidden="true" />
                  ) : (
                    <ChevronDown size={13} aria-hidden="true" />
                  )}
                  <span>{file.path}</span>
                  {file.status ? (
                    <span className={fileStatusClass(file.status)}>{file.status}</span>
                  ) : null}
                </button>
                <div className="ksp-toolbar__group">
                  <span className="ksp-review-file__stats">
                    <span className="ksp-diff-add-count">+{adds}</span>
                    <span className="ksp-diff-del-count">-{dels}</span>
                  </span>
                  <button
                    type="button"
                    className="ks-btn"
                    onClick={() => setFileDecision(file.path, 'accept')}
                  >
                    {t('acceptFile')}
                  </button>
                  <button
                    type="button"
                    className="ks-btn"
                    onClick={() => setFileDecision(file.path, 'reject')}
                  >
                    {t('rejectFile')}
                  </button>
                </div>
              </div>

              {!isCollapsed
                ? file.hunks.map((hunk) => {
                    runningFlatIndex += 1;
                    const flatIdx = runningFlatIndex;
                    const hunkKey = `${file.path}::${hunk.id}`;
                    const isActive = flatIdx === activeHunkIndex;
                    const showComment = openComments.has(hunkKey) || Boolean(hunk.comment);

                    return (
                      <div
                        key={hunk.id}
                        data-testid={`review-hunk-${hunk.id}`}
                        className={`ksp-review-hunk${isActive ? ' ksp-review-hunk--active' : ''}`}
                        onClick={() => setActiveHunkIndex(flatIdx)}
                      >
                        <div className="ksp-review-hunk__bar">
                          <div className="ksp-toolbar__group">
                            <span className="ksp-review-hunk__header">{hunk.header}</span>
                            {hunk.applied ? (
                              <span
                                className="ksp-pill ksp-pill--ok"
                                data-testid={`hunk-applied-${hunk.id}`}
                              >
                                <Check size={10} aria-hidden="true" />
                                <span>{t('hunkApplied')}</span>
                              </span>
                            ) : null}
                          </div>
                          <div className="ksp-toolbar__group">
                            <button
                              type="button"
                              className={`ks-btn${
                                hunk.decision === 'accept' ? ' ksp-btn--decision-accept' : ''
                              }`}
                              aria-pressed={hunk.decision === 'accept'}
                              onClick={(ev) => {
                                ev.stopPropagation();
                                setHunkDecision(file.path, hunk.id, 'accept');
                              }}
                            >
                              <Check size={11} aria-hidden="true" />
                              <span>{t('acceptHunk')}</span>
                            </button>
                            <button
                              type="button"
                              className={`ks-btn${
                                hunk.decision === 'reject' ? ' ksp-btn--decision-reject' : ''
                              }`}
                              aria-pressed={hunk.decision === 'reject'}
                              onClick={(ev) => {
                                ev.stopPropagation();
                                setHunkDecision(file.path, hunk.id, 'reject');
                              }}
                            >
                              <X size={11} aria-hidden="true" />
                              <span>{t('rejectHunk')}</span>
                            </button>
                            <button
                              type="button"
                              className={`ks-btn${
                                hunk.decision === 'comment' ? ' ksp-btn--decision-comment' : ''
                              }`}
                              aria-pressed={showComment}
                              onClick={(ev) => {
                                ev.stopPropagation();
                                toggleCommentBox(hunkKey, true);
                              }}
                            >
                              <MessageSquare size={11} aria-hidden="true" />
                              <span>{t('commentHunk')}</span>
                            </button>
                          </div>
                        </div>

                        <div className="ksp-diff-lines">
                          {hunk.lines.map((line, lIdx) => (
                            <div
                              key={lIdx}
                              className={`ksp-diff-line ksp-diff-line--${line.type}`}
                            >
                              <span className="ksp-diff-line__num">{line.oldLine ?? ''}</span>
                              <span className="ksp-diff-line__num">{line.newLine ?? ''}</span>
                              <span className="ksp-diff-line__sign">
                                {line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '}
                              </span>
                              <span>{line.content}</span>
                            </div>
                          ))}
                        </div>

                        {showComment ? (
                          <div className="ksp-review-comment">
                            <textarea
                              ref={(el) => {
                                commentRefs.current[hunkKey] = el;
                              }}
                              className="ksp-textarea"
                              placeholder={t('commentPlaceholder')}
                              aria-label={`Comment for ${hunk.id}`}
                              value={hunk.comment ?? ''}
                              onChange={(ev) =>
                                setHunkComment(file.path, hunk.id, ev.target.value)
                              }
                            />
                          </div>
                        ) : null}
                      </div>
                    );
                  })
                : null}
            </section>
          );
        })}
      </div>
    </SurfaceCardFrame>
  );
};
