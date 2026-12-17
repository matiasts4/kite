import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { MessageSquarePlus, Send, Trash2, X, GitCommitHorizontal, FileCode2 } from 'lucide-react';
import {
  addDiffComment,
  clearDiffComments,
  dispatchDiffCommentsToPrompt,
  parseRawPatchToDiffData,
  removeDiffComment,
  updateDiffComment,
  useWorkspaceDiffComments,
  type DiffLineComment,
  type DiffLineCommentDraft,
} from './DiffInlineComments';
import {
  deleteShared,
  setShared,
  useExtensionSharedState,
} from '../../../lib/extensions/extensionSharedBus';
import { DiffCodeViewer } from './DiffCodeViewer';
import './diff-inline-comments.css';

export const DIFFS_REQUESTED_PATCH_KEY = 'diffs.requested-patch';
export const DIFFS_REQUESTED_PATCH_LEGACY_KEY = 'diffs.requestedPatch';

export interface DiffRequestedPatchPayload {
  title?: string;
  filePath?: string;
  patch?: string;
  commitHash?: string;
  prNumber?: number;
}

export interface DiffInlineCommentsContextValue {
  workspaceId: string | null;
  comments: readonly DiffLineComment[];
  addComment: (draft: DiffLineCommentDraft) => DiffLineComment | null;
  updateComment: (commentId: string, body: string) => DiffLineComment | null;
  deleteComment: (commentId: string) => boolean;
  clearComments: () => void;
}

const DiffInlineCommentsContext = createContext<DiffInlineCommentsContextValue | null>(null);

export function useDiffInlineCommentsContext(): DiffInlineCommentsContextValue | null {
  return useContext(DiffInlineCommentsContext);
}

export const DiffInlineCommentsProvider: React.FC<{
  workspaceId: string | null;
  children: React.ReactNode;
}> = ({ workspaceId, children }) => {
  const comments = useWorkspaceDiffComments(workspaceId);

  const addComment = useCallback(
    (draft: DiffLineCommentDraft) => addDiffComment(workspaceId, draft),
    [workspaceId]
  );
  const updateComment = useCallback(
    (commentId: string, body: string) => updateDiffComment(workspaceId, commentId, body),
    [workspaceId]
  );
  const deleteComment = useCallback(
    (commentId: string) => removeDiffComment(workspaceId, commentId),
    [workspaceId]
  );
  const clearComments = useCallback(() => clearDiffComments(workspaceId), [workspaceId]);

  const value = useMemo<DiffInlineCommentsContextValue>(
    () => ({
      workspaceId,
      comments,
      addComment,
      updateComment,
      deleteComment,
      clearComments,
    }),
    [workspaceId, comments, addComment, updateComment, deleteComment, clearComments]
  );

  return (
    <DiffInlineCommentsContext.Provider value={value}>
      {children}
    </DiffInlineCommentsContext.Provider>
  );
};

export interface DiffCommentBarProps {
  comments: readonly DiffLineComment[];
  onClear: () => void;
}

export const DiffCommentBar: React.FC<DiffCommentBarProps> = ({ comments, onClear }) => {
  const [insertedFlash, setInsertedFlash] = useState(false);

  const fileCount = useMemo(() => {
    const files = new Set<string>();
    for (const c of comments) files.add(c.filePath);
    return files.size;
  }, [comments]);

  if (comments.length === 0) return null;

  const label =
    comments.length === 1
      ? '1 line comment queued'
      : `${comments.length} line comments queued`;

  const handleInsert = () => {
    if (dispatchDiffCommentsToPrompt(comments, { submit: false })) {
      setInsertedFlash(true);
      window.setTimeout(() => setInsertedFlash(false), 1600);
    }
  };

  const handleSendNow = () => {
    if (dispatchDiffCommentsToPrompt(comments, { submit: true })) {
      onClear();
    }
  };

  return (
    <div
      className="diffs-comment-bar"
      role="region"
      aria-label="Queued inline diff comments"
      data-testid="diffs-comment-bar"
    >
      <div className="diffs-comment-bar__meta">
        <MessageSquarePlus size={13} aria-hidden="true" className="diffs-comment-bar__icon" />
        <span className="diffs-comment-bar__count">{label}</span>
        {fileCount > 1 && (
          <span className="diffs-comment-bar__files">across {fileCount} files</span>
        )}
      </div>
      <div className="diffs-comment-bar__actions">
        <button
          type="button"
          className="diffs-comment-bar__btn"
          onClick={handleInsert}
          data-testid="diffs-comment-bar-insert"
        >
          <span>{insertedFlash ? 'Inserted' : 'Insert into prompt'}</span>
        </button>
        <button
          type="button"
          className="diffs-comment-bar__btn diffs-comment-bar__btn--primary"
          onClick={handleSendNow}
          data-testid="diffs-comment-bar-send"
        >
          <Send size={11} aria-hidden="true" />
          <span>Send to agent</span>
        </button>
        <button
          type="button"
          className="diffs-comment-bar__btn diffs-comment-bar__btn--ghost"
          onClick={onClear}
          title="Clear queued diff comments"
          aria-label="Clear"
          data-testid="diffs-comment-bar-clear"
        >
          <Trash2 size={11} aria-hidden="true" />
          <span>Clear</span>
        </button>
      </div>
    </div>
  );
};

export interface DiffHandoffBannerProps {
  layout: 'unified' | 'split';
  wordWrap: boolean;
  ignoreWhitespace: boolean;
  onSelectFilePath?: (filePath: string) => void;
}

export const DiffHandoffBanner: React.FC<DiffHandoffBannerProps> = ({
  layout,
  wordWrap,
  ignoreWhitespace,
  onSelectFilePath,
}) => {
  const [primaryPayload] = useExtensionSharedState<DiffRequestedPatchPayload | null>(
    DIFFS_REQUESTED_PATCH_KEY,
    null
  );
  const [legacyPayload] = useExtensionSharedState<DiffRequestedPatchPayload | null>(
    DIFFS_REQUESTED_PATCH_LEGACY_KEY,
    null
  );
  const payload = primaryPayload ?? legacyPayload;
  const [showPatchPreview, setShowPatchPreview] = useState(true);

  const parsedPatch = useMemo(() => {
    if (!payload?.patch || !payload.patch.trim()) return null;
    return parseRawPatchToDiffData(payload.patch);
  }, [payload?.patch]);

  const handleDismiss = useCallback(() => {
    setShared(DIFFS_REQUESTED_PATCH_KEY, null);
    deleteShared(DIFFS_REQUESTED_PATCH_KEY);
    deleteShared(DIFFS_REQUESTED_PATCH_LEGACY_KEY);
  }, []);

  if (!payload) return null;

  const handoffTitle =
    payload.title?.trim() ||
    (payload.prNumber ? `PR #${payload.prNumber}` : undefined) ||
    (payload.commitHash ? `Commit ${payload.commitHash.slice(0, 7)}` : undefined) ||
    payload.filePath?.trim() ||
    'Requested patch';

  return (
    <div className="diffs-handoff-wrap" data-testid="diffs-handoff-banner">
      <div className="diffs-handoff-banner" role="status" aria-label={`Viewing handoff: ${handoffTitle}`}>
        <div className="diffs-handoff-banner__left">
          <GitCommitHorizontal size={13} aria-hidden="true" className="diffs-handoff-banner__icon" />
          <span className="diffs-handoff-banner__label">
            Viewing handoff: <strong>{handoffTitle}</strong>
          </span>
          {payload.commitHash && (
            <span className="diffs-handoff-banner__chip">{payload.commitHash.slice(0, 7)}</span>
          )}
          {payload.prNumber !== undefined && (
            <span className="diffs-handoff-banner__chip">PR #{payload.prNumber}</span>
          )}
        </div>
        <div className="diffs-handoff-banner__actions">
          {payload.filePath && onSelectFilePath && (
            <button
              type="button"
              className="diffs-handoff-banner__btn"
              onClick={() => onSelectFilePath(payload.filePath!)}
            >
              <FileCode2 size={11} aria-hidden="true" />
              <span>Select file</span>
            </button>
          )}
          {parsedPatch && (
            <button
              type="button"
              className="diffs-handoff-banner__btn"
              onClick={() => setShowPatchPreview((prev) => !prev)}
            >
              {showPatchPreview ? 'Hide patch' : 'View patch'}
            </button>
          )}
          <button
            type="button"
            className="diffs-handoff-banner__dismiss"
            onClick={handleDismiss}
            aria-label="Dismiss handoff banner"
            title="Dismiss handoff"
          >
            <X size={12} aria-hidden="true" />
          </button>
        </div>
      </div>

      {parsedPatch && showPatchPreview && (
        <div className="diffs-handoff-patch">
          <DiffCodeViewer
            diff={parsedPatch}
            layout={layout}
            wordWrap={wordWrap}
            ignoreWhitespace={ignoreWhitespace}
            filePath={payload.filePath || handoffTitle}
            cacheKey={`handoff:${payload.commitHash ?? ''}:${payload.prNumber ?? ''}:${handoffTitle}`}
          />
        </div>
      )}
    </div>
  );
};
