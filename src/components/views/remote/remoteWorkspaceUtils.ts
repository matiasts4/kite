import type {
  RemoteApprovalDecision,
  RemoteLiveRunInfo,
  RemoteNodeStatus,
  RemoteThreadDetail,
  RemoteThreadItem,
  RemoteThreadSummary,
  RemoteWorkspaceChangeEntry,
} from '../../../lib/ipc/remote';
import type { RemoteWorkspaceMessageKey } from '../../../lib/i18n/messages/remoteWorkspace';
import type { MessageParams } from '../../../lib/i18n';
import type { DiffLineStat } from '../../../lib/diffs/diffRendering';
import type { ChatItem } from '../../../types';
import type { ApprovalDecision } from '../chat/ChatApprovalCard';
import type { ApprovalRequest, ApprovalSensitiveGate } from '../chat/types';
import type { GitFileChange, GitFileStatus } from '../files/gitTypes';

export type TranslateFn = (key: RemoteWorkspaceMessageKey, params?: MessageParams) => string;

export type CanonicalNodeStatus =
  | 'connected'
  | 'reconnecting'
  | 'connecting'
  | 'error'
  | 'disconnected';

export interface RemoteModelOption {
  id: string;
  label: string;
}

export function normalizeNodeStatus(status: string | null | undefined): CanonicalNodeStatus {
  switch (status) {
    case 'connected':
    case 'reconnecting':
    case 'connecting':
    case 'error':
      return status;
    default:
      return 'disconnected';
  }
}

export function getNodeStatusLabel(status: RemoteNodeStatus | string, t: TranslateFn): string {
  switch (status) {
    case 'connected':
      return t('statusConnected');
    case 'connecting':
      return t('statusConnecting');
    case 'reconnecting':
      return t('statusReconnecting');
    case 'error':
      return t('statusError');
    default:
      return t('statusDisconnected');
  }
}

export function formatRelativeLastSeen(
  lastConnectedAtUnixMs: number | null | undefined,
  t: TranslateFn,
  nowMs: number = Date.now()
): string | null {
  if (typeof lastConnectedAtUnixMs !== 'number' || !Number.isFinite(lastConnectedAtUnixMs)) {
    return null;
  }
  const diffSec = Math.max(0, Math.floor((nowMs - lastConnectedAtUnixMs) / 1000));
  if (diffSec < 10) return t('justNow');
  if (diffSec < 60) return t('secondsAgo', { count: diffSec });
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return t('minutesAgo', { count: diffMin });
  const diffHours = Math.floor(diffMin / 60);
  return t('hoursAgo', { count: diffHours });
}

function pickFirstString(rec: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const val = rec[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export interface ParsedApprovalInfo {
  approvalId?: string;
  title: string;
  detail?: string;
}

/**
 * Normalizes heterogeneous HITL approval records returned by `kite-remote/v1` threads/bootstrap.
 */
export function parseApprovalInfo(
  approval: Record<string, unknown> | null | undefined,
  fallbackTitle: string
): ParsedApprovalInfo {
  if (!approval || typeof approval !== 'object') {
    return { title: fallbackTitle };
  }

  const approvalId = pickFirstString(approval, ['id', 'approvalId', 'requestId']);
  const title =
    pickFirstString(approval, ['title', 'summary', 'toolName', 'tool', 'action', 'kind']) ??
    fallbackTitle;
  const rawDetail = pickFirstString(approval, [
    'diff',
    'patch',
    'command',
    'cmd',
    'detail',
    'description',
    'reason',
    'path',
    'target',
  ]);
  const detail = rawDetail && rawDetail !== title ? rawDetail : undefined;

  return { approvalId, title, detail };
}

function parseSensitiveGate(raw: unknown): ApprovalSensitiveGate | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const matchedModules = Array.isArray(rec.matchedModules)
    ? rec.matchedModules.filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
    : [];
  if (matchedModules.length === 0) return null;
  const matchedPaths = Array.isArray(rec.matchedPaths)
    ? rec.matchedPaths.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
    : undefined;
  return {
    matchedModules,
    ...(matchedPaths && matchedPaths.length > 0 ? { matchedPaths } : {}),
    ...(typeof rec.reason === 'string' && rec.reason.trim() ? { reason: rec.reason.trim() } : {}),
    ...(typeof rec.severity === 'string' && rec.severity.trim()
      ? { severity: rec.severity.trim() }
      : {}),
    ...(typeof rec.allowRiskyCommandsForSession === 'boolean'
      ? { allowRiskyCommandsForSession: rec.allowRiskyCommandsForSession }
      : {}),
  };
}

function inferApprovalRisk(rec: Record<string, unknown>, detail: string | null): string {
  const explicit = pickFirstString(rec, ['risk']);
  if (explicit) return explicit;
  if (detail && (detail.includes('@@') || detail.startsWith('diff --git'))) {
    return 'fileChange';
  }
  if (pickFirstString(rec, ['command', 'cmd'])) return 'command';
  const tool = (pickFirstString(rec, ['toolName', 'tool', 'kind']) ?? '').toLowerCase();
  if (tool.includes('shell') || tool.includes('exec') || tool.includes('command')) {
    return 'command';
  }
  if (tool.includes('write') || tool.includes('edit') || tool.includes('patch') || tool.includes('file')) {
    return 'fileChange';
  }
  return 'unknown';
}

/**
 * Adapts a heterogeneous remote approval payload into Kite's canonical `ApprovalRequest`
 * so remote views reuse the native `ChatApprovalCard` (5 decisions, diff previews, "Why did it ask?").
 */
export function toApprovalRequest(
  approval: Record<string, unknown> | null | undefined,
  fallbackTitle: string,
  fallbackId: string
): ApprovalRequest {
  const rec = approval && typeof approval === 'object' ? approval : {};
  const parsed = parseApprovalInfo(rec, fallbackTitle);
  const id = parsed.approvalId ?? fallbackId;
  const toolName =
    pickFirstString(rec, ['toolName', 'tool', 'action', 'kind']) ?? parsed.title;
  const detail = parsed.detail ?? null;
  const risk = inferApprovalRisk(rec, detail);
  const impact = pickFirstString(rec, ['impact', 'summary', 'description']) ?? '';
  const sensitiveGate = parseSensitiveGate(rec.sensitiveGate);
  const decidingLayer = pickFirstString(rec, ['decidingLayer']);
  const decidingLabel = pickFirstString(rec, ['decidingLabel']);
  const decisionReason = pickFirstString(rec, ['decisionReason', 'reason']);
  const providerClampNotice = pickFirstString(rec, ['providerClampNotice']);

  return {
    id,
    toolName,
    title: parsed.title,
    detail,
    risk,
    impact: impact !== parsed.title && impact !== detail ? impact : '',
    sensitiveGate,
    ...(decidingLayer ? { decidingLayer } : {}),
    ...(decidingLabel ? { decidingLabel } : {}),
    ...(decisionReason ? { decisionReason } : {}),
    ...(providerClampNotice ? { providerClampNotice } : {}),
  };
}

/**
 * Maps any native `ChatApprovalCard` decision to the `kite-remote/v1` approval decision enum.
 */
export function toRemoteApprovalDecision(decision: ApprovalDecision): RemoteApprovalDecision {
  if (decision === 'allowRiskyCommandsForSession') {
    return 'allowForSession';
  }
  return decision;
}

/**
 * Extracts normalized model choices from `bootstrap.providerModels[providerId]`.
 * Accepts both raw model ID strings and `{ id, label, name, displayName }` descriptors.
 */
export function extractProviderModelOptions(
  providerModels: Record<string, unknown[]> | undefined,
  providerId: string | undefined
): RemoteModelOption[] {
  if (!providerModels || !providerId) return [];
  const rawList = providerModels[providerId];
  if (!Array.isArray(rawList)) return [];

  const seen = new Set<string>();
  const out: RemoteModelOption[] = [];

  for (const entry of rawList) {
    if (typeof entry === 'string') {
      const id = entry.trim();
      if (id && !seen.has(id)) {
        seen.add(id);
        out.push({ id, label: id });
      }
      continue;
    }
    const rec = asRecord(entry);
    if (!rec) continue;
    const id = pickFirstString(rec, ['id', 'model', 'value', 'name']);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = pickFirstString(rec, ['label', 'displayName', 'name']) ?? id;
    out.push({ id, label });
  }

  return out;
}

export type RemoteTranscriptRow =
  | { kind: 'item'; id: string; item: ChatItem }
  | { kind: 'work'; id: string; items: ChatItem[] };

function normalizeRemoteItemStatus(
  rawStatus: string | undefined
): ChatItem['status'] {
  switch ((rawStatus ?? '').toLowerCase()) {
    case 'inprogress':
    case 'in_progress':
      return 'inProgress';
    case 'running':
      return 'running';
    case 'pending':
      return 'pending';
    case 'waiting':
      return 'waiting';
    case 'completed':
    case 'done':
    case 'ok':
    case 'success':
      return 'completed';
    case 'failed':
    case 'error':
      return 'failed';
    case 'ready':
      return 'ready';
    default:
      return null;
  }
}

function getRemoteItemBodyText(item: RemoteThreadItem): string {
  if (typeof item.text === 'string' && item.text.length > 0) return item.text;
  if (typeof item.content === 'string' && item.content.length > 0) return item.content;
  if (typeof item.summary === 'string' && item.summary.length > 0) return item.summary;
  if (typeof item.command === 'string' && item.command.length > 0) return item.command;
  if (typeof item.detail === 'string' && item.detail.length > 0) return item.detail;
  if (typeof item.title === 'string' && item.title.length > 0) return item.title;
  return '';
}

/**
 * Normalizes a `kite-remote/v1` thread item into Kite's native `ChatItem` structure
 * so remote transcripts render with native `MarkdownMessage` and `ChatWorkGroup` components.
 */
export function toRemoteChatItem(item: RemoteThreadItem): ChatItem {
  const rawKind = (item.kind || item.role || item.type || 'assistant').toLowerCase();
  const status = normalizeRemoteItemStatus(item.status);
  let kind: ChatItem['kind'] = 'assistant';

  if (rawKind === 'user') {
    kind = 'user';
  } else if (rawKind === 'error' || (rawKind !== 'tool' && rawKind !== 'command' && status === 'failed')) {
    kind = 'error';
  } else if (rawKind === 'reasoning' || rawKind === 'thinking') {
    kind = 'reasoning';
  } else if (rawKind === 'system' || rawKind === 'note') {
    kind = 'note';
  } else if (rawKind === 'command' || rawKind === 'exec') {
    kind = 'command';
  } else if (
    rawKind === 'tool' ||
    rawKind === 'tool_call' ||
    rawKind === 'toolcall'
  ) {
    kind = 'tool';
  }

  const rawTitle = typeof item.title === 'string' && item.title.trim() ? item.title.trim() : null;
  const rawDetail = typeof item.detail === 'string' && item.detail.trim() ? item.detail.trim() : null;
  const rawCommand = typeof item.command === 'string' && item.command.trim() ? item.command.trim() : null;
  const rawToolName =
    typeof item.toolName === 'string' && item.toolName.trim() ? item.toolName.trim() : null;
  const text = getRemoteItemBodyText(item);

  return {
    id: item.id,
    kind,
    text,
    title: rawTitle ?? (kind === 'command' ? rawCommand : rawToolName),
    detail: rawDetail ?? (kind === 'tool' && rawCommand ? rawCommand : null),
    status,
    streaming: Boolean(item.streaming) || status === 'running' || status === 'inProgress',
    exitCode: typeof item.exitCode === 'number' ? item.exitCode : null,
    createdAtUnixMs: typeof item.createdAtUnixMs === 'number' ? item.createdAtUnixMs : 0,
    attachments: Array.isArray(item.attachments) ? item.attachments : [],
    toolName: rawToolName,
    toolKind: typeof item.toolKind === 'string' ? item.toolKind : null,
    serverName: typeof item.serverName === 'string' ? item.serverName : null,
    command: rawCommand,
    filePath: typeof item.filePath === 'string' ? item.filePath : null,
    addedLines: typeof item.addedLines === 'number' ? item.addedLines : null,
    removedLines: typeof item.removedLines === 'number' ? item.removedLines : null,
    durationSeconds: typeof item.durationSeconds === 'number' ? item.durationSeconds : null,
  };
}

/**
 * Groups consecutive tool/command executions into collapsible work bursts (`ChatWorkGroup`)
 * matching Kite Code's native Threads transcript layout.
 */
export function groupRemoteTranscriptRows(items: RemoteThreadItem[]): RemoteTranscriptRow[] {
  const rows: RemoteTranscriptRow[] = [];
  let workBuffer: ChatItem[] = [];

  const flushWork = () => {
    if (workBuffer.length === 0) return;
    rows.push({
      kind: 'work',
      id: `work-${workBuffer[0].id}`,
      items: workBuffer,
    });
    workBuffer = [];
  };

  for (const raw of items) {
    const normalized = toRemoteChatItem(raw);
    if (normalized.kind === 'tool' || normalized.kind === 'command') {
      workBuffer.push(normalized);
    } else {
      flushWork();
      rows.push({ kind: 'item', id: normalized.id, item: normalized });
    }
  }
  flushWork();
  return rows;
}

function normalizeGitFileStatus(entry: RemoteWorkspaceChangeEntry): GitFileStatus {
  const raw = (entry.status || '').toLowerCase();
  if (entry.untracked || raw === 'untracked' || raw === '?') return 'untracked';
  if (raw === 'added' || raw === 'a') return 'added';
  if (raw === 'deleted' || raw === 'd') return 'deleted';
  if (raw === 'renamed' || raw === 'r') return 'renamed';
  if (raw === 'conflicted' || raw === 'u') return 'conflicted';
  return 'modified';
}

/**
 * Adapts remote `workspace.changes` entries to native `DiffFileTree` inputs (`GitFileChange[]` + stats map).
 */
export function toGitFileChanges(changes: RemoteWorkspaceChangeEntry[]): {
  files: GitFileChange[];
  stats: Map<string, DiffLineStat>;
  byPath: Map<string, RemoteWorkspaceChangeEntry>;
} {
  const files: GitFileChange[] = [];
  const stats = new Map<string, DiffLineStat>();
  const byPath = new Map<string, RemoteWorkspaceChangeEntry>();

  for (const entry of changes) {
    if (!entry.path) continue;
    byPath.set(entry.path, entry);
    files.push({
      path: entry.path,
      status: normalizeGitFileStatus(entry),
      oldPath: entry.oldPath ?? null,
      staged: Boolean(entry.staged),
      unstaged: entry.unstaged !== undefined ? Boolean(entry.unstaged) : !entry.staged,
    });
    if (typeof entry.additions === 'number' || typeof entry.deletions === 'number') {
      stats.set(entry.path, {
        additions: entry.additions ?? 0,
        deletions: entry.deletions ?? 0,
      });
    }
  }

  return { files, stats, byPath };
}

export function getThreadChangedFilesCount(summary: RemoteThreadSummary): number {
  const rec = summary.changedFilesSummary;
  if (!rec || typeof rec !== 'object') return 0;
  const candidate =
    rec.filesCount ?? rec.count ?? rec.total ?? (Array.isArray(rec.files) ? rec.files.length : 0);
  return typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0
    ? candidate
    : 0;
}

export function isThreadSummaryLive(
  summary: RemoteThreadSummary,
  liveRuns: RemoteLiveRunInfo[]
): boolean {
  if (summary.status === 'running') return true;
  return liveRuns.some(
    (run) => run.threadId === summary.id && (!run.status || run.status === 'running')
  );
}

export function isThreadDetailRunning(
  detail: RemoteThreadDetail | null,
  liveRuns: RemoteLiveRunInfo[]
): boolean {
  if (!detail) return false;
  if (detail.running || detail.status === 'running') return true;
  return liveRuns.some(
    (run) => run.threadId === detail.id && (!run.status || run.status === 'running')
  );
}

export function buildGitPullCommand(branch: string | null | undefined): string {
  const trimmed = branch?.trim();
  if (trimmed) {
    return `git fetch origin && git checkout ${trimmed}`;
  }
  return 'git pull --ff-only';
}

export interface RemoteVersionDriftInfo {
  hasDrift: boolean;
  desktopVersion: string;
  nodeVersion: string;
  label: string;
  direction: 'node_behind' | 'node_ahead' | 'mismatch';
}

export function normalizeSemverString(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/^v/i, '');
  return trimmed.length > 0 ? trimmed : null;
}

function compareSemverParts(a: string, b: string): number | null {
  const parse = (v: string): [number, number, number] | null => {
    const core = v.split('-')[0];
    const parts = core.split('.');
    if (parts.length < 2 || parts.length > 3) return null;
    const nums = parts.map((p) => Number(p));
    if (nums.some((n) => !Number.isInteger(n) || n < 0)) return null;
    return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0];
  };
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

/**
 * Compares the remote node's reported `appVersion` against the Desktop app version.
 * Returns `null` when versions match or either version is unavailable.
 */
export function computeVersionDrift(
  nodeVersion: string | null | undefined,
  desktopVersion: string | null | undefined
): RemoteVersionDriftInfo | null {
  const nodeNorm = normalizeSemverString(nodeVersion);
  const desktopNorm = normalizeSemverString(desktopVersion);
  if (!nodeNorm || !desktopNorm || nodeNorm === desktopNorm) {
    return null;
  }
  const cmp = compareSemverParts(nodeNorm, desktopNorm);
  const direction: RemoteVersionDriftInfo['direction'] =
    cmp === null ? 'mismatch' : cmp < 0 ? 'node_behind' : 'node_ahead';
  return {
    hasDrift: true,
    desktopVersion: desktopNorm,
    nodeVersion: nodeNorm,
    label: `v${nodeNorm} → v${desktopNorm}`,
    direction,
  };
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
    console.warn('[RemoteNodeWorkspaceView] Clipboard API is unavailable in this environment.');
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (err) {
    console.warn('[RemoteNodeWorkspaceView] Failed to copy text to clipboard:', err);
    return false;
  }
}
