import type { SubagentRun } from '../../../../types';
import type { EarlierTurnIndexEntry, ExtendedChatThread } from '../types';
import {
  isInternalCompactionItem,
  isInternalDispatchItem,
  visibleAssistantText,
} from '../chatItemHelpers';
import { dedupeSubagentRuns, matchSubagentRun } from '../subagentRunHelpers';
import { openDiffsInRightDock, stripSubagentWorktreePrefix } from '../../../../lib/diffPreviewNav';
import type { ChangedFile } from '../ChangedFilesCard';

export function composeRewoundPrompt(draft: string, rewound: string): string {
  if (!draft.trim()) return rewound;
  if (draft.trim() === rewound.trim()) return rewound;
  return `${draft.replace(/\s+$/, '')}\n\n${rewound}`;
}

const FILE_CHANGE_TOOL_KINDS = new Set(['fileChange', 'edit', 'delete', 'move']);

function countUnifiedDiffLines(text?: string | null): { added: number; deleted: number } | null {
  if (!text) return null;
  const lines = text.split(/\r?\n/);
  let sawHeader = false;
  let added = 0;
  let deleted = 0;
  for (const line of lines) {
    if (
      line.startsWith('@@') ||
      line.startsWith('diff --git') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ')
    ) {
      sawHeader = true;
      continue;
    }
    if (line.startsWith('+')) {
      added += 1;
    } else if (line.startsWith('-')) {
      deleted += 1;
    }
  }
  if (!sawHeader || (added === 0 && deleted === 0)) {
    return null;
  }
  return { added, deleted };
}

function normalizeTurnFileKey(filePath: string, workspaceName?: string | null): string {
  const cleaned = stripSubagentWorktreePrefix(
    filePath
      .trim()
      .replace(/^file:\/\//i, '')
      .replace(/^\\\\\?\\/, '')
      .replace(/\\/g, '/')
      .replace(/\/+$/, '')
      .replace(/^\.\//, ''),
  );
  if (!cleaned) return '';

  let relative = cleaned;
  const cleanWs = workspaceName?.trim().toLowerCase();
  if (cleanWs && (/^[A-Za-z]:\//.test(cleaned) || cleaned.startsWith('/'))) {
    const parts = cleaned.split('/').filter(Boolean);
    for (let i = parts.length - 2; i >= 0; i -= 1) {
      if (parts[i].toLowerCase() === cleanWs) {
        relative = parts.slice(i + 1).join('/');
        break;
      }
    }
  }

  return /^[A-Za-z]:\//.test(relative) ? relative.toLowerCase() : relative;
}

function recordTurnFile(
  files: Map<string, ChangedFile>,
  filePath: string,
  additions: number,
  deletions: number,
  workspaceName?: string | null,
) {
  const key = normalizeTurnFileKey(filePath, workspaceName);
  if (!key) return;
  const existing = files.get(key);
  if (existing) {
    existing.additions += additions;
    existing.deletions += deletions;
    if (/\.kite\/worktrees\//i.test(existing.path) && !/\.kite\/worktrees\//i.test(filePath)) {
      existing.path = filePath;
    }
  } else {
    files.set(key, {
      path: filePath,
      additions,
      deletions,
    });
  }
}

function collectFilesFromItems(
  items: ExtendedChatThread['items'],
  workspaceName?: string | null,
): ChangedFile[] {
  const files = new Map<string, ChangedFile>();
  for (const item of items) {
    if (!item.filePath) continue;
    const isFileTool =
      (item.toolKind && FILE_CHANGE_TOOL_KINDS.has(item.toolKind)) ||
      item.addedLines != null ||
      item.removedLines != null;
    if (!isFileTool) continue;
    const fallback =
      item.addedLines == null && item.removedLines == null
        ? countUnifiedDiffLines(item.text)
        : null;
    const added = item.addedLines ?? fallback?.added ?? 0;
    const deleted = item.removedLines ?? fallback?.deleted ?? 0;
    recordTurnFile(files, item.filePath, added, deleted, workspaceName);
  }
  return [...files.values()];
}

function subagentRunIdentityKey(run: SubagentRun): string {
  return run.subagentId || run.childThreadId || run.parentToolCallId;
}

function collectFilesForSubagentRun(
  run: SubagentRun,
  workspaceName?: string | null,
): ChangedFile[] {
  const itemFiles =
    Array.isArray(run.items) && run.items.length > 0
      ? collectFilesFromItems(run.items, workspaceName)
      : [];
  const summary = run.changedFilesSummary;
  const summaryFiles = Array.isArray(summary?.files) ? summary.files : [];

  if (summaryFiles.length > 0) {
    const itemTotals = itemFiles.reduce((sum, f) => sum + f.additions + f.deletions, 0);
    const summaryTotals = summaryFiles.reduce((sum, f) => sum + f.additions + f.deletions, 0);
    if (
      itemFiles.length === 0 ||
      summaryFiles.length > itemFiles.length ||
      (summaryFiles.length === itemFiles.length && summaryTotals >= itemTotals)
    ) {
      return summaryFiles.map((file) => ({
        path: file.path,
        additions: file.additions ?? 0,
        deletions: file.deletions ?? 0,
      }));
    }
  }

  if (itemFiles.length > 0) {
    return itemFiles;
  }

  if (summary && summary.paths?.length) {
    if (summary.paths.length === 1) {
      return [
        {
          path: summary.paths[0]!,
          additions: summary.addedLines ?? 0,
          deletions: summary.removedLines ?? 0,
        },
      ];
    }
    return summary.paths.map((path) => ({ path, additions: 0, deletions: 0 }));
  }

  return [];
}

export interface ChangedFilesForTurnOptions {
  subagentRuns?: SubagentRun[] | null;
  workspaceName?: string | null;
}

export function changedFilesForTurn(
  items: ExtendedChatThread['items'],
  options?: ChangedFilesForTurnOptions,
): ChangedFile[] {
  let start = 0;
  items.forEach((item, index) => {
    if (item.kind === 'user' && !isInternalDispatchItem(item)) start = index + 1;
  });
  const priorItems = items.slice(0, start);
  const turnItems = items.slice(start);
  const workspaceName = options?.workspaceName ?? null;
  const files = new Map<string, ChangedFile>();

  for (const file of collectFilesFromItems(turnItems, workspaceName)) {
    recordTurnFile(files, file.path, file.additions, file.deletions, workspaceName);
  }

  const dedupedRuns = dedupeSubagentRuns(options?.subagentRuns);
  if (dedupedRuns.length > 0) {
    const priorRuns = new Set<SubagentRun>();
    for (const item of priorItems) {
      if (item.toolKind === 'subagent' || item.subagentMeta) {
        const matched = matchSubagentRun(item, dedupedRuns);
        if (matched) priorRuns.add(matched);
      }
    }

    const turnRuns: SubagentRun[] = [];
    const seenRunKeys = new Set<string>();
    const addTurnRun = (run: SubagentRun) => {
      const key = subagentRunIdentityKey(run);
      if (key && seenRunKeys.has(key)) return;
      if (key) seenRunKeys.add(key);
      turnRuns.push(run);
    };

    for (const item of turnItems) {
      if (item.toolKind === 'subagent' || item.subagentMeta) {
        const matched = matchSubagentRun(item, dedupedRuns);
        if (matched) addTurnRun(matched);
      }
    }

    const turnUserTs = start > 0 ? (items[start - 1]?.createdAtUnixMs ?? 0) : 0;
    for (const run of dedupedRuns) {
      if (priorRuns.has(run)) continue;
      if (start === 0) {
        addTurnRun(run);
        continue;
      }
      if (turnUserTs > 0) {
        const runStartedMs =
          typeof run.startedAtUnixMs === 'number' && run.startedAtUnixMs > 0
            ? run.startedAtUnixMs
            : (run.updatedAtUnixMs ?? 0);
        if (runStartedMs >= turnUserTs) {
          addTurnRun(run);
        }
      }
    }

    for (const run of turnRuns) {
      for (const file of collectFilesForSubagentRun(run, workspaceName)) {
        recordTurnFile(files, file.path, file.additions, file.deletions, workspaceName);
      }
    }
  }

  return [...files.values()];
}

export function normalizeChangedFilesSummary(
  summary?: ExtendedChatThread['changedFilesSummary'],
): ChangedFile[] {
  if (!summary) return [];
  if (Array.isArray(summary)) {
    return summary
      .filter((f) => Boolean(f && typeof f.path === 'string' && f.path.trim().length > 0))
      .map((f) => ({
        path: f.path,
        additions: f.additions ?? 0,
        deletions: f.deletions ?? 0,
      }));
  }
  if (typeof summary === 'object') {
    const files = Array.isArray(summary.files) ? summary.files : [];
    if (files.length > 0) {
      return files
        .filter((f) => Boolean(f && typeof f.path === 'string' && f.path.trim().length > 0))
        .map((f) => ({
          path: f.path,
          additions: f.additions ?? 0,
          deletions: f.deletions ?? 0,
        }));
    }
    const paths = Array.isArray(summary.paths)
      ? summary.paths.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
      : [];
    if (paths.length === 1) {
      return [
        {
          path: paths[0]!,
          additions: summary.addedLines ?? 0,
          deletions: summary.removedLines ?? 0,
        },
      ];
    }
    if (paths.length > 1) {
      return paths.map((path) => ({ path, additions: 0, deletions: 0 }));
    }
  }
  return [];
}

export interface ChangedFilesForThreadOptions {
  subagentRuns?: SubagentRun[] | null;
  workspaceName?: string | null;
  earlierChangedFilesSummary?: ExtendedChatThread['changedFilesSummary'];
  hasEarlierItems?: boolean;
}

/**
 * Aggregates changed files and +/- line totals accumulated across the ENTIRE conversation:
 * sliced-off earlier prefix (`earlierChangedFilesSummary` when `hasEarlierItems`),
 * all loaded transcript `items`, and all deduplicated `subagentRuns`.
 */
export function changedFilesForThread(
  items: ExtendedChatThread['items'],
  options?: ChangedFilesForThreadOptions,
): ChangedFile[] {
  const workspaceName = options?.workspaceName ?? null;
  const files = new Map<string, ChangedFile>();

  if (options?.hasEarlierItems && options?.earlierChangedFilesSummary) {
    for (const file of normalizeChangedFilesSummary(options.earlierChangedFilesSummary)) {
      recordTurnFile(files, file.path, file.additions, file.deletions, workspaceName);
    }
  }

  for (const file of collectFilesFromItems(items, workspaceName)) {
    recordTurnFile(files, file.path, file.additions, file.deletions, workspaceName);
  }

  const dedupedRuns = dedupeSubagentRuns(options?.subagentRuns);
  for (const run of dedupedRuns) {
    for (const file of collectFilesForSubagentRun(run, workspaceName)) {
      recordTurnFile(files, file.path, file.additions, file.deletions, workspaceName);
    }
  }

  return [...files.values()];
}

export interface BuildComposerChangedFilesOptions {
  hasEarlierItems?: boolean;
  earlierChangedFilesSummary?: ExtendedChatThread['changedFilesSummary'];
}

/** Shared composer changed-files strip props opening RightDock Diffs scoped to the conversation. */
export function buildComposerChangedFilesProps(
  items: ExtendedChatThread['items'],
  workspaceId?: string | null,
  workspaceName?: string | null,
  subagentRuns?: SubagentRun[] | null,
  changedFilesSummary?: ExtendedChatThread['changedFilesSummary'],
  options?: BuildComposerChangedFilesOptions,
) {
  const hasEarlier = Boolean(options?.hasEarlierItems);
  const hasAuthoritativeEarlierSummary =
    hasEarlier && options?.earlierChangedFilesSummary !== undefined;

  let changedFiles: ChangedFile[];
  if (hasAuthoritativeEarlierSummary) {
    changedFiles = changedFilesForThread(items, {
      subagentRuns,
      workspaceName,
      hasEarlierItems: true,
      earlierChangedFilesSummary: options?.earlierChangedFilesSummary,
    });
  } else if (hasEarlier) {
    const fromSummary = normalizeChangedFilesSummary(changedFilesSummary);
    const fromTail = changedFilesForThread(items, { subagentRuns, workspaceName });
    if (fromSummary.length > 0) {
      const merged = new Map<string, ChangedFile>();
      for (const file of fromSummary) {
        recordTurnFile(merged, file.path, file.additions, file.deletions, workspaceName);
      }
      for (const file of fromTail) {
        const key = normalizeTurnFileKey(file.path, workspaceName);
        if (key && !merged.has(key)) {
          recordTurnFile(merged, file.path, file.additions, file.deletions, workspaceName);
        }
      }
      changedFiles = [...merged.values()];
    } else {
      changedFiles = fromTail;
    }
  } else {
    const fromThread = changedFilesForThread(items, { subagentRuns, workspaceName });
    changedFiles =
      fromThread.length > 0
        ? fromThread
        : normalizeChangedFilesSummary(changedFilesSummary);
  }
  return {
    changedFiles,
    changedFilesWorkspaceName: workspaceName ?? null,
    onOpenTurnDiff: () => {
      openDiffsInRightDock({
        workspaceId: workspaceId ?? null,
        workspaceName: workspaceName ?? null,
        focusPaths: changedFiles.map((file) => file.path),
      });
    },
    onOpenChangedFile: (path: string) => {
      openDiffsInRightDock({
        workspaceId: workspaceId ?? null,
        workspaceName: workspaceName ?? null,
        focusPaths: [path],
        selectedPath: path,
      });
    },
  };
}

const MAX_STUB_TURN_PROMPT_CHARS = 280;
const MAX_STUB_TURN_ASSISTANT_CHARS = 320;
const MAX_STUB_TURN_WORK_CHARS = 120;

function clipPreview(raw: string, maxChars: number): string {
  const collapsed = raw.trim().replace(/\s+/g, ' ');
  return collapsed.length > maxChars ? collapsed.slice(0, maxChars) : collapsed;
}

/**
 * Computes updated pagination metadata, `earlierTurnIndex`, and `earlierChangedFilesSummary`
 * when `toLocalHydrationStub` trims the oldest `trimStart` items off a thread before writing
 * a compact Frame-0 cache stub to `localStorage`.
 */
export function buildTrimmedStubIndices(
  thread: ExtendedChatThread,
  fullItems: ExtendedChatThread['items'],
  trimStart: number,
): Partial<ExtendedChatThread> {
  if (trimStart <= 0 || trimStart >= fullItems.length) {
    return {};
  }
  const userIndices: number[] = [];
  for (let i = 0; i < fullItems.length; i += 1) {
    const item = fullItems[i];
    if (
      item &&
      item.kind === 'user' &&
      !isInternalDispatchItem(item) &&
      !isInternalCompactionItem(item)
    ) {
      userIndices.push(i);
    }
  }

  const trimmedTurnEntries: EarlierTurnIndexEntry[] = [];
  for (let tIdx = 0; tIdx < userIndices.length; tIdx += 1) {
    const userIdx = userIndices[tIdx]!;
    if (userIdx >= trimStart) break;
    const userItem = fullItems[userIdx]!;
    if (!userItem.id) continue;
    const endIdx = tIdx + 1 < userIndices.length ? userIndices[tIdx + 1]! : fullItems.length;

    let assistantPreview = '';
    let workCount = 0;
    let lastWorkLabel = '';
    for (let j = userIdx + 1; j < endIdx; j += 1) {
      const next = fullItems[j];
      if (!next) continue;
      if (next.kind === 'assistant' && next.text) {
        const visible = visibleAssistantText(next.text).trim();
        if (visible && assistantPreview.length < MAX_STUB_TURN_ASSISTANT_CHARS) {
          assistantPreview = clipPreview(
            assistantPreview ? `${assistantPreview} ${visible}` : visible,
            MAX_STUB_TURN_ASSISTANT_CHARS,
          );
        }
      } else if (next.kind === 'tool' || next.kind === 'command' || next.kind === 'reasoning') {
        workCount += 1;
        const label = (next.title || next.filePath || '').trim();
        if (label) lastWorkLabel = label;
      }
    }

    const entry: EarlierTurnIndexEntry = {
      userItemId: userItem.id,
      promptText: clipPreview(userItem.text || '', MAX_STUB_TURN_PROMPT_CHARS),
    };
    if (assistantPreview) entry.assistantPreview = assistantPreview;
    if ((userItem.attachments?.length ?? 0) > 0) entry.hasAttachments = true;
    if (!assistantPreview && workCount > 0) {
      entry.hasWorkItems = true;
      if (lastWorkLabel) entry.workPreview = clipPreview(lastWorkLabel, MAX_STUB_TURN_WORK_CHARS);
    }
    if (typeof userItem.createdAtUnixMs === 'number' && userItem.createdAtUnixMs > 0) {
      entry.createdAtUnixMs = userItem.createdAtUnixMs;
    }
    trimmedTurnEntries.push(entry);
  }

  const seenIds = new Set<string>();
  const mergedTurns: EarlierTurnIndexEntry[] = [];
  for (const entry of [...(thread.earlierTurnIndex ?? []), ...trimmedTurnEntries]) {
    if (!entry?.userItemId || seenIds.has(entry.userItemId)) continue;
    seenIds.add(entry.userItemId);
    mergedTurns.push(entry);
  }

  const filesMap = new Map<string, ChangedFile>();
  if (thread.earlierChangedFilesSummary) {
    for (const file of normalizeChangedFilesSummary(thread.earlierChangedFilesSummary)) {
      recordTurnFile(filesMap, file.path, file.additions, file.deletions);
    }
  }
  for (const file of collectFilesFromItems(fullItems.slice(0, trimStart))) {
    recordTurnFile(filesMap, file.path, file.additions, file.deletions);
  }

  return {
    loadedFromIndex: (thread.loadedFromIndex ?? 0) + trimStart,
    hasEarlierItems: true,
    totalItemsCount: Math.max(
      thread.totalItemsCount ?? 0,
      (thread.loadedFromIndex ?? 0) + fullItems.length,
    ),
    ...(mergedTurns.length > 0 ? { earlierTurnIndex: mergedTurns } : {}),
    earlierChangedFilesSummary: [...filesMap.values()],
  };
}
