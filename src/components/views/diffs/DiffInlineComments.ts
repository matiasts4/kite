import { useCallback, useSyncExternalStore } from 'react';
import type { DiffData, DiffLine } from '../chat/types';
import {
  appendCommentAttachment,
  createDiffReviewComment,
  createDragSelectionRange,
  createImageAttachment,
  formatLineRangeLabel,
  formatReviewBatchForAgent,
  fromLegacyDiffLineComment,
  isAllowedImageAttachment,
  isLineInRange,
  normalizeLineRange,
  parseUnifiedHunks,
  remapCommentRangeAcrossHunks,
  remapCommentsAcrossPatch,
  resolveLineAttribution,
  setCommentResolved,
  toLegacyDiffLineComment,
  type DiffImageAttachment,
  type DiffLineAttribution,
  type DiffLineRange,
  type DiffReviewComment,
  type DiffReviewCommentDraft,
  type FormatReviewBatchOptions,
  type ReviewAuthorKind,
  type UnifiedDiffHunk,
} from '../../../lib/diffReview/diffReviewModel';

export {
  appendCommentAttachment,
  createDiffReviewComment,
  createDragSelectionRange,
  createImageAttachment,
  formatLineRangeLabel,
  formatReviewBatchForAgent,
  fromLegacyDiffLineComment,
  isAllowedImageAttachment,
  isLineInRange,
  normalizeLineRange,
  parseUnifiedHunks,
  remapCommentRangeAcrossHunks,
  remapCommentsAcrossPatch,
  resolveLineAttribution,
  setCommentResolved,
  toLegacyDiffLineComment,
};

export type {
  DiffImageAttachment,
  DiffLineAttribution,
  DiffLineRange,
  DiffReviewComment,
  DiffReviewCommentDraft,
  FormatReviewBatchOptions,
  ReviewAuthorKind,
  UnifiedDiffHunk,
};

export type DiffCommentSide = 'old' | 'new';

export interface DiffLineComment {
  id: string;
  filePath: string;
  lineNumber: number;
  side: DiffCommentSide;
  linePreview: string;
  body: string;
  createdAtMs: number;
  // Optional Pro diff review metadata
  startLine?: number;
  endLine?: number;
  attachments?: DiffImageAttachment[];
  resolved?: boolean;
  resolvedAtMs?: number;
  resolvedBy?: string;
  outdated?: boolean;
  authorKind?: ReviewAuthorKind;
  authorLabel?: string;
  agentId?: string;
  threadId?: string;
  updatedAtMs?: number;
}

export interface DiffLineCommentDraft {
  filePath: string;
  lineNumber: number;
  side: DiffCommentSide;
  linePreview: string;
  body: string;
  // Optional Pro diff review metadata
  startLine?: number;
  endLine?: number;
  attachments?: readonly Omit<DiffImageAttachment, 'id'>[];
  authorKind?: ReviewAuthorKind;
  authorLabel?: string;
  agentId?: string;
  threadId?: string;
}

export interface DiffPromptDispatchDetail {
  text: string;
  source: 'diff-inline-comments';
  submit: boolean;
}

const EMPTY_COMMENTS: readonly DiffLineComment[] = Object.freeze([]);

const commentsByWorkspace = new Map<string, readonly DiffLineComment[]>();
const listenersByWorkspace = new Map<string, Set<() => void>>();

let commentSeq = 0;

function normalizeWorkspaceKey(workspaceId: string | null | undefined): string {
  const trimmed = workspaceId?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : '__default__';
}

function generateCommentId(): string {
  commentSeq += 1;
  return `diff-comment-${Date.now()}-${commentSeq}`;
}

function notifyWorkspaceListeners(workspaceKey: string): void {
  const listeners = listenersByWorkspace.get(workspaceKey);
  if (!listeners) return;
  for (const listener of Array.from(listeners)) {
    listener();
  }
}

function compareCommentsWithinFile(a: DiffLineComment, b: DiffLineComment): number {
  const aStart = a.startLine ?? a.lineNumber;
  const bStart = b.startLine ?? b.lineNumber;
  if (aStart !== bStart) return aStart - bStart;
  const aEnd = a.endLine ?? aStart;
  const bEnd = b.endLine ?? bStart;
  if (aEnd !== bEnd) return aEnd - bEnd;
  if (a.side !== b.side) return a.side === 'old' ? -1 : 1;
  return a.createdAtMs - b.createdAtMs;
}

export function getDiffComments(workspaceId: string | null | undefined): readonly DiffLineComment[] {
  const key = normalizeWorkspaceKey(workspaceId);
  return commentsByWorkspace.get(key) ?? EMPTY_COMMENTS;
}

export function getDiffCommentsForFile(
  workspaceId: string | null | undefined,
  filePath: string | null | undefined
): DiffLineComment[] {
  if (!filePath) return [];
  return getDiffComments(workspaceId)
    .filter((c) => c.filePath === filePath)
    .sort(compareCommentsWithinFile);
}

export function getDiffCommentsCount(workspaceId: string | null | undefined): number {
  return getDiffComments(workspaceId).length;
}

export function getDiffCommentsCountByFile(
  workspaceId: string | null | undefined
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const c of getDiffComments(workspaceId)) {
    counts.set(c.filePath, (counts.get(c.filePath) ?? 0) + 1);
  }
  return counts;
}

export function addDiffComment(
  workspaceId: string | null | undefined,
  draft: DiffLineCommentDraft
): DiffLineComment | null {
  const trimmedBody = draft.body.trim();
  if (!trimmedBody) return null;
  const trimmedPath = draft.filePath.trim();
  if (!trimmedPath) return null;

  const key = normalizeWorkspaceKey(workspaceId);
  const existing = commentsByWorkspace.get(key) ?? EMPTY_COMMENTS;
  const normalizedSide: DiffCommentSide = draft.side === 'old' ? 'old' : 'new';
  const hasExplicitRange = draft.startLine !== undefined || draft.endLine !== undefined;
  const range = normalizeLineRange(
    draft.startLine ?? draft.lineNumber,
    draft.endLine ?? draft.lineNumber,
    normalizedSide
  );

  const validAttachments: DiffImageAttachment[] = [];
  if (draft.attachments && draft.attachments.length > 0) {
    for (const rawAtt of draft.attachments) {
      const validated = createImageAttachment(rawAtt);
      if (validated) validAttachments.push(validated);
    }
  }

  const nowMs = Date.now();
  const comment: DiffLineComment = {
    id: generateCommentId(),
    filePath: trimmedPath,
    lineNumber: range.startLine,
    side: normalizedSide,
    linePreview: draft.linePreview.replace(/\r?\n/g, ' ').trim(),
    body: trimmedBody,
    createdAtMs: nowMs,
    ...(hasExplicitRange ? { startLine: range.startLine, endLine: range.endLine } : {}),
    ...(validAttachments.length > 0 ? { attachments: validAttachments } : {}),
    ...(draft.authorKind ? { authorKind: draft.authorKind === 'ai' ? 'ai' : 'human' } : {}),
    ...(draft.authorLabel?.trim() ? { authorLabel: draft.authorLabel.trim() } : {}),
    ...(draft.agentId?.trim() ? { agentId: draft.agentId.trim() } : {}),
    ...(draft.threadId?.trim() ? { threadId: draft.threadId.trim() } : {}),
  };

  commentsByWorkspace.set(key, [...existing, comment]);
  notifyWorkspaceListeners(key);
  return comment;
}

export function updateDiffComment(
  workspaceId: string | null | undefined,
  commentId: string,
  nextBody: string
): DiffLineComment | null {
  const trimmedBody = nextBody.trim();
  if (!trimmedBody) return null;

  const key = normalizeWorkspaceKey(workspaceId);
  const existing = commentsByWorkspace.get(key);
  if (!existing || existing.length === 0) return null;

  let updated: DiffLineComment | null = null;
  const next = existing.map((item) => {
    if (item.id !== commentId) return item;
    updated = { ...item, body: trimmedBody, updatedAtMs: Date.now() };
    return updated;
  });

  if (!updated) return null;
  commentsByWorkspace.set(key, next);
  notifyWorkspaceListeners(key);
  return updated;
}

export function setDiffCommentResolved(
  workspaceId: string | null | undefined,
  commentId: string,
  resolved: boolean,
  options?: { resolvedBy?: string; nowMs?: number }
): DiffLineComment | null {
  const key = normalizeWorkspaceKey(workspaceId);
  const existing = commentsByWorkspace.get(key);
  if (!existing || existing.length === 0) return null;

  let updated: DiffLineComment | null = null;
  const next = existing.map((item) => {
    if (item.id !== commentId) return item;
    const review = setCommentResolved(toDiffReviewComment(item), resolved, options);
    updated = {
      ...item,
      resolved: review.resolved,
      resolvedAtMs: review.resolvedAtMs,
      resolvedBy: review.resolvedBy,
      updatedAtMs: review.updatedAtMs,
    };
    return updated;
  });

  if (!updated) return null;
  commentsByWorkspace.set(key, next);
  notifyWorkspaceListeners(key);
  return updated;
}

export function attachDiffCommentImage(
  workspaceId: string | null | undefined,
  commentId: string,
  attachment: Omit<DiffImageAttachment, 'id'> & { id?: string },
  nowMs: number = Date.now()
): DiffLineComment | null {
  const validated = createImageAttachment(attachment);
  if (!validated) return null;

  const key = normalizeWorkspaceKey(workspaceId);
  const existing = commentsByWorkspace.get(key);
  if (!existing || existing.length === 0) return null;

  let updated: DiffLineComment | null = null;
  const next = existing.map((item) => {
    if (item.id !== commentId) return item;
    updated = {
      ...item,
      attachments: [...(item.attachments ?? []), validated],
      updatedAtMs: nowMs,
    };
    return updated;
  });

  if (!updated) return null;
  commentsByWorkspace.set(key, next);
  notifyWorkspaceListeners(key);
  return updated;
}

/**
 * Remaps all stored inline comments for `filePath` across a unified diff patch.
 * Shifts `lineNumber`/`startLine`/`endLine` when hunks occur above a comment and
 * marks overlapping comments as `outdated`.
 */
export function remapCommentsAcrossEdits(
  workspaceId: string | null | undefined,
  filePath: string,
  rawPatch: string
): readonly DiffLineComment[] {
  const key = normalizeWorkspaceKey(workspaceId);
  const existing = commentsByWorkspace.get(key);
  if (!existing || existing.length === 0) return EMPTY_COMMENTS;

  const hunks = parseUnifiedHunks(rawPatch);
  if (hunks.length === 0) return existing;

  let changed = false;
  const next = existing.map((item) => {
    if (item.filePath !== filePath) return item;
    const remapped = remapCommentRangeAcrossHunks(
      {
        startLine: item.startLine ?? item.lineNumber,
        endLine: item.endLine ?? item.lineNumber,
        side: item.side,
      },
      hunks
    );
    const prevStart = item.startLine ?? item.lineNumber;
    const prevEnd = item.endLine ?? item.lineNumber;
    if (
      remapped.startLine === prevStart &&
      remapped.endLine === prevEnd &&
      remapped.outdated === Boolean(item.outdated)
    ) {
      return item;
    }
    changed = true;
    return {
      ...item,
      lineNumber: remapped.startLine,
      startLine: remapped.startLine,
      endLine: remapped.endLine,
      outdated: remapped.outdated,
      updatedAtMs: Date.now(),
    };
  });

  if (!changed) return existing;
  commentsByWorkspace.set(key, next);
  notifyWorkspaceListeners(key);
  return next;
}

export function removeDiffComment(
  workspaceId: string | null | undefined,
  commentId: string
): boolean {
  const key = normalizeWorkspaceKey(workspaceId);
  const existing = commentsByWorkspace.get(key);
  if (!existing || existing.length === 0) return false;

  const next = existing.filter((item) => item.id !== commentId);
  if (next.length === existing.length) return false;

  if (next.length === 0) {
    commentsByWorkspace.delete(key);
  } else {
    commentsByWorkspace.set(key, next);
  }
  notifyWorkspaceListeners(key);
  return true;
}

export function clearDiffComments(workspaceId: string | null | undefined): void {
  const key = normalizeWorkspaceKey(workspaceId);
  if (!commentsByWorkspace.has(key)) return;
  commentsByWorkspace.delete(key);
  notifyWorkspaceListeners(key);
}

export function subscribeDiffComments(
  workspaceId: string | null | undefined,
  listener: () => void
): () => void {
  const key = normalizeWorkspaceKey(workspaceId);
  let set = listenersByWorkspace.get(key);
  if (!set) {
    set = new Set();
    listenersByWorkspace.set(key, set);
  }
  set.add(listener);
  return () => {
    const current = listenersByWorkspace.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      listenersByWorkspace.delete(key);
    }
  };
}

export function useWorkspaceDiffComments(
  workspaceId: string | null | undefined
): readonly DiffLineComment[] {
  const subscribe = useCallback(
    (onStoreChange: () => void) => subscribeDiffComments(workspaceId, onStoreChange),
    [workspaceId]
  );
  const getSnapshot = useCallback(() => getDiffComments(workspaceId), [workspaceId]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function toDiffReviewComment(
  comment: DiffLineComment,
  defaultAuthorKind: ReviewAuthorKind = 'human'
): DiffReviewComment {
  const base = fromLegacyDiffLineComment(comment, comment.authorKind ?? defaultAuthorKind);
  const range = normalizeLineRange(
    comment.startLine ?? comment.lineNumber,
    comment.endLine ?? comment.lineNumber,
    comment.side
  );
  return {
    ...base,
    startLine: range.startLine,
    endLine: range.endLine,
    attachments: comment.attachments ? [...comment.attachments] : [],
    resolved: Boolean(comment.resolved),
    ...(comment.resolvedAtMs !== undefined ? { resolvedAtMs: comment.resolvedAtMs } : {}),
    ...(comment.resolvedBy ? { resolvedBy: comment.resolvedBy } : {}),
    outdated: Boolean(comment.outdated),
    ...(comment.authorLabel ? { authorLabel: comment.authorLabel } : {}),
    ...(comment.agentId ? { agentId: comment.agentId } : {}),
    ...(comment.threadId ? { threadId: comment.threadId } : {}),
    updatedAtMs: comment.updatedAtMs ?? comment.createdAtMs,
  };
}

function formatInlineCodeSpan(raw: string): string {
  const cleaned = raw.replace(/\r?\n/g, ' ').trim();
  if (!cleaned.includes('`')) return `\`${cleaned}\``;
  return `\`\` ${cleaned} \`\``;
}

/**
 * Formats queued inline diff comments into a structured Markdown review batch
 * grouped by file path and ordered by line range, ready to insert or send to the agent.
 */
export function formatBatchedDiffCommentsPrompt(
  comments: readonly DiffLineComment[]
): string {
  if (comments.length === 0) return '';

  const grouped = new Map<string, DiffLineComment[]>();
  for (const comment of comments) {
    const list = grouped.get(comment.filePath);
    if (list) {
      list.push(comment);
    } else {
      grouped.set(comment.filePath, [comment]);
    }
  }

  const fileCount = grouped.size;
  const commentNoun = comments.length === 1 ? 'comment' : 'comments';
  const fileNoun = fileCount === 1 ? 'file' : 'files';

  const sections: string[] = [
    `## Diff Review Comments (${comments.length} ${commentNoun} across ${fileCount} ${fileNoun})`,
    '',
    'Please address the following inline diff review comments:',
  ];

  for (const [filePath, fileComments] of grouped.entries()) {
    const sorted = [...fileComments].sort(compareCommentsWithinFile);
    sections.push('', `### \`${filePath}\``);
    for (const item of sorted) {
      const rangeLabel = formatLineRangeLabel({
        startLine: item.startLine ?? item.lineNumber,
        endLine: item.endLine ?? item.lineNumber,
      });
      const sideLabel = item.side === 'old' ? 'removed' : 'new';
      const metaTags: string[] = [sideLabel];
      if (item.authorKind) {
        const label = item.authorLabel ?? (item.authorKind === 'ai' ? 'AI' : 'Human');
        metaTags.push(item.agentId ? `${item.authorKind}:${label} (${item.agentId})` : `${item.authorKind}:${label}`);
      }
      if (item.resolved) metaTags.push('resolved');
      if (item.outdated) metaTags.push('outdated');

      sections.push(`- **${rangeLabel}** (${metaTags.join(' | ')}):`);
      if (item.linePreview.trim().length > 0) {
        sections.push(`  > ${formatInlineCodeSpan(item.linePreview)}`);
      }
      const bodyLines = item.body.split(/\r?\n/);
      for (const line of bodyLines) {
        sections.push(`  ${line}`);
      }
      if (item.attachments && item.attachments.length > 0) {
        for (const att of item.attachments) {
          const alt = att.alt ?? att.name;
          const sizeNote = att.sizeBytes !== undefined ? ` (${att.sizeBytes} bytes)` : '';
          sections.push(`  - Attachment: ![${alt}](${att.src})${sizeNote}`);
        }
      }
    }
  }

  return sections.join('\n');
}

/**
 * Formats workspace diff comments using the Pro structured review batch generator
 * (filtering resolved comments by default and including attribution & attachments).
 */
export function formatReviewBatchPrompt(
  comments: readonly DiffLineComment[],
  options?: FormatReviewBatchOptions
): string {
  const reviewComments = comments.map((item) => toDiffReviewComment(item));
  return formatReviewBatchForAgent(reviewComments, options);
}

/**
 * Dispatches formatted diff review comments into the active chat prompt via `kite:insert-prompt`.
 */
export function dispatchDiffCommentsToPrompt(
  comments: readonly DiffLineComment[],
  options?: { submit?: boolean }
): boolean {
  const text = formatBatchedDiffCommentsPrompt(comments);
  if (!text || typeof window === 'undefined') return false;

  const detail: DiffPromptDispatchDetail = {
    text,
    source: 'diff-inline-comments',
    submit: Boolean(options?.submit),
  };

  window.dispatchEvent(new CustomEvent<DiffPromptDispatchDetail>('kite:insert-prompt', { detail }));
  return true;
}

/**
 * Dispatches a Pro structured review batch ("Send review to agent") via `kite:insert-prompt`.
 */
export function dispatchReviewBatchToAgent(
  comments: readonly DiffLineComment[],
  options?: FormatReviewBatchOptions & { submit?: boolean }
): boolean {
  const text = formatReviewBatchPrompt(comments, options);
  if (!text || typeof window === 'undefined') return false;

  const detail: DiffPromptDispatchDetail = {
    text,
    source: 'diff-inline-comments',
    submit: Boolean(options?.submit),
  };

  window.dispatchEvent(new CustomEvent<DiffPromptDispatchDetail>('kite:insert-prompt', { detail }));
  return true;
}

/**
 * Parses a raw unified diff patch string into `DiffData` so handoff patches
 * from external mods (e.g. Git Graph & PR Workbench) can be inspected inline.
 */
export function parseRawPatchToDiffData(rawPatch: string): DiffData {
  const rawLines = rawPatch.replace(/\r?\n/g, '\n').split('\n');
  const lines: DiffLine[] = [];
  let oldNum = 0;
  let newNum = 0;

  for (const line of rawLines) {
    if (
      line.startsWith('diff --git ') ||
      line.startsWith('index ') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ')
    ) {
      lines.push({ kind: 'meta', oldNumber: null, newNumber: null, text: line });
      continue;
    }

    const hunkMatch = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(line);
    if (hunkMatch) {
      oldNum = Number(hunkMatch[1]);
      newNum = Number(hunkMatch[2]);
      lines.push({ kind: 'hunk', oldNumber: null, newNumber: null, text: line });
      continue;
    }

    if (line.startsWith('+')) {
      lines.push({ kind: 'added', oldNumber: null, newNumber: newNum++, text: line.slice(1) });
      continue;
    }

    if (line.startsWith('-')) {
      lines.push({ kind: 'removed', oldNumber: oldNum++, newNumber: null, text: line.slice(1) });
      continue;
    }

    if (line.startsWith(' ')) {
      lines.push({ kind: 'context', oldNumber: oldNum++, newNumber: newNum++, text: line.slice(1) });
      continue;
    }

    if (line.length > 0 && !line.startsWith('\\ No newline')) {
      lines.push({ kind: 'context', oldNumber: oldNum || null, newNumber: newNum || null, text: line });
    }
  }

  return {
    lines,
    truncated: false,
    rawPatch,
  };
}

export function resetDiffCommentsStoreForTests(): void {
  commentsByWorkspace.clear();
  listenersByWorkspace.clear();
  commentSeq = 0;
}
