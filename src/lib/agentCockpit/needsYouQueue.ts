export type NeedsYouSource = 'live_approval' | 'pending_write' | 'work_item';

export type NeedsYouRiskLevel = 'low' | 'medium' | 'high' | 'critical';

export type NeedsYouReplyAction = 'approve' | 'deny' | 'reply';

export interface NeedsYouLiveApprovalInput {
  id: string;
  title: string;
  summary?: string | null;
  threadId?: string | null;
  approvalRequestId?: string | null;
  riskLevel?: NeedsYouRiskLevel | null;
  toolName?: string | null;
  createdAtUnixMs?: number | null;
}

export interface NeedsYouPendingWriteInput {
  id: string;
  title: string;
  summary?: string | null;
  targetKind?: string | null;
  targetId?: string | null;
  origin?: string | null;
  diffPreview?: string | null;
  approvalRequestId?: string | null;
  createdAtUnixMs?: number | null;
}

export interface NeedsYouWorkItemInput {
  id: string;
  title: string;
  summary?: string | null;
  threadId?: string | null;
  promptPreview?: string | null;
  gateKind?: string | null;
  approvalRequestId?: string | null;
  requiresReply?: boolean;
  createdAtUnixMs?: number | null;
}

export interface NeedsYouQueueInput {
  liveApprovals?: readonly NeedsYouLiveApprovalInput[];
  pendingWrites?: readonly NeedsYouPendingWriteInput[];
  workItems?: readonly NeedsYouWorkItemInput[];
}

export interface NeedsYouItem {
  id: string;
  source: NeedsYouSource;
  priority: 0 | 1 | 2;
  title: string;
  summary: string;
  threadId: string | null;
  approvalRequestId: string | null;
  riskLevel: NeedsYouRiskLevel | null;
  toolName: string | null;
  gateKind: string | null;
  targetKind: string | null;
  origin: string | null;
  diffPreview: string | null;
  requiresReply: boolean;
  createdAtUnixMs: number;
}

export interface NeedsYouReplyPayload {
  itemId: string;
  source: NeedsYouSource;
  action: NeedsYouReplyAction;
  threadId: string | null;
  approvalRequestId: string | null;
  text: string | null;
  submittedAtUnixMs: number;
}

const SOURCE_PRIORITY: Record<NeedsYouSource, 0 | 1 | 2> = {
  live_approval: 0,
  pending_write: 1,
  work_item: 2,
};

function normalizeText(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeId(value: string | null | undefined): string | null {
  const trimmed = normalizeText(value);
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeTimestamp(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function compareNeedsYouItems(a: NeedsYouItem, b: NeedsYouItem): number {
  if (a.priority !== b.priority) return a.priority - b.priority;
  if (a.createdAtUnixMs !== b.createdAtUnixMs) {
    return b.createdAtUnixMs - a.createdAtUnixMs;
  }
  return a.id.localeCompare(b.id);
}

/**
 * Merges live approvals, pending memory/skill writes, and actionable work items
 * into a single deterministic priority queue with ID and approvalRequestId deduplication.
 */
export function mergeNeedsYouQueue(input: NeedsYouQueueInput): NeedsYouItem[] {
  const liveApprovals = input.liveApprovals ?? [];
  const pendingWrites = input.pendingWrites ?? [];
  const workItems = input.workItems ?? [];

  const candidates: NeedsYouItem[] = [];

  for (const item of liveApprovals) {
    const id = normalizeId(item.id);
    if (!id) continue;
    const approvalRequestId = normalizeId(item.approvalRequestId) ?? id;
    candidates.push({
      id,
      source: 'live_approval',
      priority: SOURCE_PRIORITY.live_approval,
      title: normalizeText(item.title) || 'Tool approval required',
      summary: normalizeText(item.summary),
      threadId: normalizeId(item.threadId),
      approvalRequestId,
      riskLevel: item.riskLevel ?? null,
      toolName: normalizeId(item.toolName),
      gateKind: 'live_tool_approval',
      targetKind: null,
      origin: null,
      diffPreview: null,
      requiresReply: false,
      createdAtUnixMs: normalizeTimestamp(item.createdAtUnixMs),
    });
  }

  for (const item of pendingWrites) {
    const id = normalizeId(item.id);
    if (!id) continue;
    candidates.push({
      id,
      source: 'pending_write',
      priority: SOURCE_PRIORITY.pending_write,
      title: normalizeText(item.title) || 'Pending write review',
      summary: normalizeText(item.summary),
      threadId: null,
      approvalRequestId: normalizeId(item.approvalRequestId),
      riskLevel: null,
      toolName: null,
      gateKind: null,
      targetKind: normalizeId(item.targetKind),
      origin: normalizeId(item.origin),
      diffPreview: item.diffPreview ?? null,
      requiresReply: false,
      createdAtUnixMs: normalizeTimestamp(item.createdAtUnixMs),
    });
  }

  for (const item of workItems) {
    const id = normalizeId(item.id);
    if (!id) continue;
    const summary = normalizeText(item.summary) || normalizeText(item.promptPreview);
    candidates.push({
      id,
      source: 'work_item',
      priority: SOURCE_PRIORITY.work_item,
      title: normalizeText(item.title) || 'Action required',
      summary,
      threadId: normalizeId(item.threadId),
      approvalRequestId: normalizeId(item.approvalRequestId),
      riskLevel: null,
      toolName: null,
      gateKind: normalizeId(item.gateKind),
      targetKind: null,
      origin: null,
      diffPreview: null,
      requiresReply: Boolean(item.requiresReply ?? true),
      createdAtUnixMs: normalizeTimestamp(item.createdAtUnixMs),
    });
  }

  candidates.sort(compareNeedsYouItems);

  const seenIds = new Set<string>();
  const seenApprovalRequestIds = new Set<string>();
  const result: NeedsYouItem[] = [];

  for (const candidate of candidates) {
    if (seenIds.has(candidate.id)) continue;
    if (
      candidate.approvalRequestId &&
      seenApprovalRequestIds.has(candidate.approvalRequestId)
    ) {
      continue;
    }

    seenIds.add(candidate.id);
    if (candidate.approvalRequestId) {
      seenApprovalRequestIds.add(candidate.approvalRequestId);
    }
    result.push(candidate);
  }

  return result;
}

/**
 * Steps selection forward or backward across the unified Needs You queue,
 * wrapping cleanly at list boundaries for Alt+Meta+Up/Down navigation.
 */
export function stepNeedsYouSelection(
  items: readonly NeedsYouItem[],
  currentId: string | null,
  direction: 'next' | 'prev',
): string | null {
  if (items.length === 0) return null;
  if (!currentId) {
    return direction === 'next' ? items[0].id : items[items.length - 1].id;
  }

  const currentIndex = items.findIndex((item) => item.id === currentId);
  if (currentIndex < 0) {
    return direction === 'next' ? items[0].id : items[items.length - 1].id;
  }

  const delta = direction === 'next' ? 1 : -1;
  const nextIndex = (currentIndex + delta + items.length) % items.length;
  return items[nextIndex].id;
}

/**
 * Detects Alt+Meta+ArrowUp/Down (and Alt+Ctrl+ArrowUp/Down for non-macOS hosts)
 * for Needs You triage stepping.
 */
export function isNeedsYouStepShortcut(event: {
  altKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  key: string;
}): 'next' | 'prev' | null {
  if (!event.altKey || (!event.metaKey && !event.ctrlKey)) {
    return null;
  }
  if (event.key === 'ArrowDown') return 'next';
  if (event.key === 'ArrowUp') return 'prev';
  return null;
}

export const DEFAULT_NON_APPROVAL_VISIBLE_CAP = 5;

export interface PartitionedNeedsYouQueue {
  approvals: NeedsYouItem[];
  visibleNonApprovals: NeedsYouItem[];
  hiddenNonApprovals: NeedsYouItem[];
  hiddenCount: number;
}

/**
 * Splits a merged Needs You queue so live approvals are always pinned first and
 * never folded, while non-approval items cap at `nonApprovalCap` with a toggle.
 */
export function partitionNeedsYouQueue(
  queue: readonly NeedsYouItem[],
  nonApprovalCap: number = DEFAULT_NON_APPROVAL_VISIBLE_CAP,
  expanded: boolean = false,
): PartitionedNeedsYouQueue {
  const approvals: NeedsYouItem[] = [];
  const nonApprovals: NeedsYouItem[] = [];
  for (const item of queue) {
    if (item.source === 'live_approval') {
      approvals.push(item);
    } else {
      nonApprovals.push(item);
    }
  }
  const safeCap = Math.max(0, Math.floor(nonApprovalCap));
  if (expanded || nonApprovals.length <= safeCap) {
    return {
      approvals,
      visibleNonApprovals: nonApprovals,
      hiddenNonApprovals: [],
      hiddenCount: 0,
    };
  }
  return {
    approvals,
    visibleNonApprovals: nonApprovals.slice(0, safeCap),
    hiddenNonApprovals: nonApprovals.slice(safeCap),
    hiddenCount: nonApprovals.length - safeCap,
  };
}

/**
 * Builds a deterministic reply or approval decision payload for a Needs You item.
 * Returns null for text replies when the trimmed message is empty.
 */
export function buildNeedsYouReplyPayload(
  item: NeedsYouItem,
  action: NeedsYouReplyAction,
  rawText?: string,
  nowUnixMs: number = Date.now(),
): NeedsYouReplyPayload | null {
  const trimmed = normalizeText(rawText);
  if (action === 'reply' && trimmed.length === 0) {
    return null;
  }

  return {
    itemId: item.id,
    source: item.source,
    action,
    threadId: item.threadId,
    approvalRequestId: item.approvalRequestId,
    text: action === 'reply' ? trimmed : trimmed.length > 0 ? trimmed : null,
    submittedAtUnixMs: nowUnixMs,
  };
}
