import type {
  DiffCommentSide,
  DiffLineComment,
} from '../../components/views/diffs/DiffInlineComments';

export type { DiffCommentSide, DiffLineComment };

export type ReviewAuthorKind = 'ai' | 'human';

export interface DiffLineRange { startLine: number; endLine: number; side: DiffCommentSide; }
export interface DiffImageAttachment { id: string; name: string; mimeType: string; src: string; sizeBytes?: number; alt?: string; }
export interface DiffLineAttribution { startLine: number; endLine: number; side: DiffCommentSide; authorKind: ReviewAuthorKind; label?: string; agentId?: string; threadId?: string; }
export interface UnifiedDiffHunk { oldStart: number; oldCount: number; newStart: number; newCount: number; }

export interface DiffReviewComment {
  id: string;
  filePath: string;
  startLine: number;
  endLine: number;
  side: DiffCommentSide;
  linePreview: string;
  body: string;
  attachments: DiffImageAttachment[];
  resolved: boolean;
  resolvedAtMs?: number;
  resolvedBy?: string;
  outdated?: boolean;
  authorKind: ReviewAuthorKind;
  authorLabel?: string;
  agentId?: string;
  threadId?: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface DiffReviewCommentDraft {
  filePath: string;
  startLine: number;
  endLine?: number;
  side: DiffCommentSide;
  linePreview?: string;
  body: string;
  attachments?: readonly Omit<DiffImageAttachment, 'id'>[];
  authorKind?: ReviewAuthorKind;
  authorLabel?: string;
  agentId?: string;
  threadId?: string;
}

export interface FormatReviewBatchOptions {
  includeResolved?: boolean;
  includeOutdated?: boolean;
  attributions?: readonly DiffLineAttribution[];
  title?: string;
  instructions?: string;
}

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif', 'image/avif', 'image/svg+xml',
]);

const UNSAFE_SRC_SCHEME_RE = /^\s*(?:javascript|vbscript|data:(?!image\/))/i;
const HUNK_HEADER_RE = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/gm;

let seqCounter = 0;

function nextId(prefix: string): string {
  seqCounter += 1;
  return `${prefix}-${Date.now()}-${seqCounter}`;
}

function clampLine(line: number): number {
  if (!Number.isFinite(line)) return 1;
  return Math.max(1, Math.floor(line));
}

export function normalizeLineRange(
  startLine: number,
  endLine: number = startLine,
  side: DiffCommentSide = 'new'
): DiffLineRange {
  const a = clampLine(startLine);
  const b = clampLine(endLine);
  return {
    startLine: Math.min(a, b),
    endLine: Math.max(a, b),
    side: side === 'old' ? 'old' : 'new',
  };
}

export function createDragSelectionRange(
  anchorLine: number,
  currentLine: number,
  side: DiffCommentSide
): DiffLineRange {
  return normalizeLineRange(anchorLine, currentLine, side);
}

export function isLineInRange(range: DiffLineRange, line: number, side: DiffCommentSide): boolean {
  return range.side === side && line >= range.startLine && line <= range.endLine;
}

export function formatLineRangeLabel(range: Pick<DiffLineRange, 'startLine' | 'endLine'>): string {
  return range.startLine === range.endLine ? `L${range.startLine}` : `L${range.startLine}-L${range.endLine}`;
}

export function isAllowedImageAttachment(mimeType: string, src: string): boolean {
  if (!ALLOWED_IMAGE_MIME_TYPES.has(mimeType.trim().toLowerCase())) return false;
  const trimmedSrc = src.trim();
  return Boolean(trimmedSrc) && !UNSAFE_SRC_SCHEME_RE.test(trimmedSrc);
}

export function createImageAttachment(
  input: Omit<DiffImageAttachment, 'id'> & { id?: string }
): DiffImageAttachment | null {
  const mimeType = input.mimeType.trim().toLowerCase();
  const src = input.src.trim();
  if (!isAllowedImageAttachment(mimeType, src)) return null;

  const fallbackName = src.startsWith('data:')
    ? 'pasted-image'
    : src.replace(/\\/g, '/').split('/').filter(Boolean).pop() || 'image';

  const name = input.name.trim() || fallbackName;
  const sizeBytes =
    typeof input.sizeBytes === 'number' && Number.isFinite(input.sizeBytes) && input.sizeBytes >= 0
      ? Math.floor(input.sizeBytes)
      : undefined;

  return {
    id: input.id?.trim() || nextId('diff-img'),
    name,
    mimeType,
    src,
    ...(sizeBytes !== undefined ? { sizeBytes } : {}),
    ...(input.alt?.trim() ? { alt: input.alt.trim() } : {}),
  };
}

export function createDiffReviewComment(
  draft: DiffReviewCommentDraft,
  nowMs: number = Date.now()
): DiffReviewComment | null {
  const filePath = draft.filePath.trim();
  const body = draft.body.trim();
  if (!filePath || !body) return null;

  const range = normalizeLineRange(draft.startLine, draft.endLine ?? draft.startLine, draft.side);
  const attachments: DiffImageAttachment[] = [];
  for (const rawAtt of draft.attachments ?? []) {
    const validated = createImageAttachment(rawAtt);
    if (validated) attachments.push(validated);
  }

  return {
    id: nextId('review-comment'),
    filePath,
    startLine: range.startLine,
    endLine: range.endLine,
    side: range.side,
    linePreview: (draft.linePreview ?? '').replace(/\r?\n/g, ' ').trim(),
    body,
    attachments,
    resolved: false,
    outdated: false,
    authorKind: draft.authorKind === 'ai' ? 'ai' : 'human',
    ...(draft.authorLabel?.trim() ? { authorLabel: draft.authorLabel.trim() } : {}),
    ...(draft.agentId?.trim() ? { agentId: draft.agentId.trim() } : {}),
    ...(draft.threadId?.trim() ? { threadId: draft.threadId.trim() } : {}),
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
  };
}

export function fromLegacyDiffLineComment(
  comment: DiffLineComment,
  authorKind: ReviewAuthorKind = 'human'
): DiffReviewComment {
  const line = clampLine(comment.lineNumber);
  return {
    id: comment.id,
    filePath: comment.filePath,
    startLine: line,
    endLine: line,
    side: comment.side,
    linePreview: comment.linePreview,
    body: comment.body,
    attachments: [],
    resolved: false,
    outdated: false,
    authorKind,
    createdAtMs: comment.createdAtMs,
    updatedAtMs: comment.createdAtMs,
  };
}

export function toLegacyDiffLineComment(comment: DiffReviewComment): DiffLineComment {
  return {
    id: comment.id,
    filePath: comment.filePath,
    lineNumber: comment.startLine,
    side: comment.side,
    linePreview: comment.linePreview,
    body: comment.body,
    createdAtMs: comment.createdAtMs,
  };
}

export function setCommentResolved(
  comment: DiffReviewComment,
  resolved: boolean,
  options?: { resolvedBy?: string; nowMs?: number }
): DiffReviewComment {
  const nowMs = options?.nowMs ?? Date.now();
  if (!resolved) {
    return { ...comment, resolved: false, resolvedAtMs: undefined, resolvedBy: undefined, updatedAtMs: nowMs };
  }
  return {
    ...comment,
    resolved: true,
    resolvedAtMs: nowMs,
    ...(options?.resolvedBy?.trim() ? { resolvedBy: options.resolvedBy.trim() } : {}),
    updatedAtMs: nowMs,
  };
}

export function appendCommentAttachment(
  comment: DiffReviewComment,
  attachment: Omit<DiffImageAttachment, 'id'> & { id?: string },
  nowMs: number = Date.now()
): DiffReviewComment | null {
  const validated = createImageAttachment(attachment);
  if (!validated) return null;
  return {
    ...comment,
    attachments: [...comment.attachments, validated],
    updatedAtMs: nowMs,
  };
}

export function parseUnifiedHunks(rawPatch: string): UnifiedDiffHunk[] {
  const hunks: UnifiedDiffHunk[] = [];
  HUNK_HEADER_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = HUNK_HEADER_RE.exec(rawPatch)) !== null) {
    hunks.push({
      oldStart: Number.parseInt(match[1], 10),
      oldCount: match[2] !== undefined ? Number.parseInt(match[2], 10) : 1,
      newStart: Number.parseInt(match[3], 10),
      newCount: match[4] !== undefined ? Number.parseInt(match[4], 10) : 1,
    });
  }
  return hunks.sort((a, b) => a.oldStart - b.oldStart);
}

/**
 * Remaps a comment line range across ordered unified diff hunks (old -> new coordinates).
 * Comments anchored to `old` stay untouched. Comments on `new` shift when hunks occur
 * strictly above them, and are marked `outdated` when a hunk overlaps their range.
 */
export function remapCommentRangeAcrossHunks(
  range: Pick<DiffLineRange, 'startLine' | 'endLine' | 'side'>,
  hunks: readonly UnifiedDiffHunk[]
): { startLine: number; endLine: number; outdated: boolean } {
  const normalized = normalizeLineRange(range.startLine, range.endLine, range.side);
  if (normalized.side === 'old' || hunks.length === 0) {
    return { startLine: normalized.startLine, endLine: normalized.endLine, outdated: false };
  }

  let delta = 0;
  let outdated = false;

  for (const hunk of hunks) {
    const hunkStart = hunk.oldStart === 0 ? 1 : hunk.oldStart;
    const hunkEnd = hunk.oldCount === 0 ? hunkStart - 1 : hunk.oldStart + hunk.oldCount - 1;
    const hunkDelta = hunk.newCount - hunk.oldCount;

    if (hunk.oldCount === 0) {
      // Pure insertion occurs immediately after hunk.oldStart.
      if (hunk.oldStart < normalized.startLine) {
        delta += hunkDelta;
      } else if (hunk.oldStart >= normalized.startLine && hunk.oldStart < normalized.endLine) {
        outdated = true;
        delta += hunkDelta;
      }
      continue;
    }

    if (hunkEnd < normalized.startLine) {
      delta += hunkDelta;
    } else if (hunkStart <= normalized.endLine) {
      outdated = true;
      return {
        startLine: clampLine(normalized.startLine + delta),
        endLine: clampLine(Math.max(normalized.startLine + delta, normalized.endLine + delta)),
        outdated: true,
      };
    }
  }

  const nextStart = clampLine(normalized.startLine + delta);
  const nextEnd = clampLine(Math.max(nextStart, normalized.endLine + delta));
  return { startLine: nextStart, endLine: nextEnd, outdated };
}

export function remapCommentsAcrossPatch(
  comments: readonly DiffReviewComment[],
  filePath: string,
  rawPatch: string
): DiffReviewComment[] {
  const hunks = parseUnifiedHunks(rawPatch);
  if (hunks.length === 0) return [...comments];

  return comments.map((comment) => {
    if (comment.filePath !== filePath) return comment;
    const remapped = remapCommentRangeAcrossHunks(comment, hunks);
    if (
      remapped.startLine === comment.startLine &&
      remapped.endLine === comment.endLine &&
      remapped.outdated === Boolean(comment.outdated)
    ) {
      return comment;
    }
    return {
      ...comment,
      startLine: remapped.startLine,
      endLine: remapped.endLine,
      outdated: remapped.outdated,
    };
  });
}

export function resolveLineAttribution(
  attributions: readonly DiffLineAttribution[] | undefined,
  range: Pick<DiffLineRange, 'startLine' | 'endLine' | 'side'>
): DiffLineAttribution | null {
  if (!attributions || attributions.length === 0) return null;
  for (const attr of attributions) {
    if (attr.side !== range.side) continue;
    if (attr.startLine <= range.endLine && attr.endLine >= range.startLine) {
      return attr;
    }
  }
  return null;
}

function compareReviewComments(a: DiffReviewComment, b: DiffReviewComment): number {
  if (a.startLine !== b.startLine) return a.startLine - b.startLine;
  if (a.endLine !== b.endLine) return a.endLine - b.endLine;
  if (a.side !== b.side) return a.side === 'old' ? -1 : 1;
  return a.createdAtMs - b.createdAtMs;
}

function formatInlineCode(raw: string): string {
  const cleaned = raw.replace(/\r?\n/g, ' ').trim();
  if (!cleaned.includes('`')) return `\`${cleaned}\``;
  return `\`\` ${cleaned} \`\``;
}

function formatAuthorTag(comment: DiffReviewComment, attr: DiffLineAttribution | null): string {
  const kind = attr?.authorKind ?? comment.authorKind;
  const label = attr?.label ?? comment.authorLabel ?? (kind === 'ai' ? 'AI' : 'Human');
  const suffix = attr?.agentId ?? comment.agentId;
  return suffix ? `${kind}:${label} (${suffix})` : `${kind}:${label}`;
}

/**
 * Generates a structured Markdown batch prompt ready for "Send review to agent".
 * Groups comments by file path, sorts by range, includes attribution tags, outdated/resolved
 * markers, code previews, and validated image attachment references.
 */
export function formatReviewBatchForAgent(
  comments: readonly DiffReviewComment[],
  options?: FormatReviewBatchOptions
): string {
  const includeResolved = options?.includeResolved ?? false;
  const includeOutdated = options?.includeOutdated ?? true;

  const selected = comments.filter((comment) => {
    if (!includeResolved && comment.resolved) return false;
    if (!includeOutdated && comment.outdated) return false;
    return true;
  });

  if (selected.length === 0) return '';

  const grouped = new Map<string, DiffReviewComment[]>();
  for (const comment of selected) {
    const existing = grouped.get(comment.filePath);
    if (existing) {
      existing.push(comment);
    } else {
      grouped.set(comment.filePath, [comment]);
    }
  }

  const fileCount = grouped.size;
  const commentNoun = selected.length === 1 ? 'comment' : 'comments';
  const fileNoun = fileCount === 1 ? 'file' : 'files';
  const heading =
    options?.title?.trim() ||
    `## Code Review Batch (${selected.length} ${commentNoun} across ${fileCount} ${fileNoun})`;
  const instructions =
    options?.instructions?.trim() ||
    'Please review and address each item below, keeping unrelated code unchanged:';

  const lines: string[] = [heading, '', instructions];

  for (const [filePath, items] of grouped.entries()) {
    const sorted = [...items].sort(compareReviewComments);
    lines.push('', `### \`${filePath}\``);
    for (const item of sorted) {
      const rangeLabel = formatLineRangeLabel(item);
      const sideLabel = item.side === 'old' ? 'removed' : 'new';
      const attr = resolveLineAttribution(options?.attributions, item);
      const flags: string[] = [sideLabel, formatAuthorTag(item, attr)];
      if (item.resolved) flags.push('resolved');
      if (item.outdated) flags.push('outdated');
      lines.push(`- **${rangeLabel}** [${flags.join(' | ')}]:`);
      if (item.linePreview) {
        lines.push(`  > ${formatInlineCode(item.linePreview)}`);
      }
      for (const bodyLine of item.body.split(/\r?\n/)) {
        lines.push(`  ${bodyLine}`);
      }
      for (const att of item.attachments) {
        const alt = att.alt ?? att.name;
        const sizeNote = att.sizeBytes !== undefined ? ` (${att.sizeBytes} bytes)` : '';
        lines.push(`  - Attachment: ![${alt}](${att.src})${sizeNote}`);
      }
    }
  }

  return lines.join('\n');
}
