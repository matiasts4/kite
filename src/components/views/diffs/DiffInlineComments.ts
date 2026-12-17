import { useCallback, useSyncExternalStore } from 'react';
import type { DiffData, DiffLine } from '../chat/types';

export type DiffCommentSide = 'old' | 'new';

export interface DiffLineComment {
  id: string;
  filePath: string;
  lineNumber: number;
  side: DiffCommentSide;
  linePreview: string;
  body: string;
  createdAtMs: number;
}

export interface DiffLineCommentDraft {
  filePath: string;
  lineNumber: number;
  side: DiffCommentSide;
  linePreview: string;
  body: string;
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
  if (a.lineNumber !== b.lineNumber) return a.lineNumber - b.lineNumber;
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
  const comment: DiffLineComment = {
    id: generateCommentId(),
    filePath: trimmedPath,
    lineNumber: Math.max(1, Math.floor(draft.lineNumber)),
    side: draft.side === 'old' ? 'old' : 'new',
    linePreview: draft.linePreview.replace(/\r?\n/g, ' ').trim(),
    body: trimmedBody,
    createdAtMs: Date.now(),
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
    updated = { ...item, body: trimmedBody };
    return updated;
  });

  if (!updated) return null;
  commentsByWorkspace.set(key, next);
  notifyWorkspaceListeners(key);
  return updated;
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

function formatInlineCodeSpan(raw: string): string {
  const cleaned = raw.replace(/\r?\n/g, ' ').trim();
  if (!cleaned.includes('`')) return `\`${cleaned}\``;
  return `\`\` ${cleaned} \`\``;
}

/**
 * Formats queued inline diff comments into a structured Markdown review batch
 * grouped by file path and ordered by line number, ready to insert or send to the agent.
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
      const sideLabel = item.side === 'old' ? 'removed' : 'new';
      sections.push(`- **L${item.lineNumber}** (${sideLabel}):`);
      if (item.linePreview.trim().length > 0) {
        sections.push(`  > ${formatInlineCodeSpan(item.linePreview)}`);
      }
      const bodyLines = item.body.split(/\r?\n/);
      for (const line of bodyLines) {
        sections.push(`  ${line}`);
      }
    }
  }

  return sections.join('\n');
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
 * Parses a raw unified diff patch string into `DiffData` so handoff patches
 * from external mods (e.g. Git Graph & PR Workbench) can be inspected inline.
 */
export function parseRawPatchToDiffData(rawPatch: string): DiffData {
  const rawLines = rawPatch.replace(/\r\n/g, '\n').split('\n');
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
