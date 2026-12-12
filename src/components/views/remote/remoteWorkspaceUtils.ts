import type {
  RemoteLiveRunInfo,
  RemoteNodeStatus,
  RemoteThreadDetail,
  RemoteThreadSummary,
} from '../../../lib/ipc/remote';
import type { RemoteWorkspaceMessageKey } from '../../../lib/i18n/messages/remoteWorkspace';
import type { MessageParams } from '../../../lib/i18n';

export type TranslateFn = (key: RemoteWorkspaceMessageKey, params?: MessageParams) => string;

export const STATUS_DOT_CLASS: Record<string, string> = {
  connected: 'bg-emerald-500',
  reconnecting: 'bg-amber-500',
  connecting: 'bg-amber-500',
  error: 'bg-rose-500',
  disconnected: 'bg-[var(--text-faint)]',
};

export const STATUS_BADGE_CLASS: Record<string, string> = {
  connected: 'bg-emerald-500/15 text-emerald-400',
  reconnecting: 'bg-amber-500/15 text-amber-400',
  connecting: 'bg-amber-500/15 text-amber-400',
  error: 'bg-rose-500/15 text-rose-400',
  disconnected: 'bg-[var(--chip-fill)] text-[var(--text-secondary)]',
};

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

function pickFirstString(rec: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const val = rec[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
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
    'command',
    'cmd',
    'description',
    'reason',
    'path',
    'target',
  ]);
  const detail = rawDetail && rawDetail !== title ? rawDetail : undefined;

  return { approvalId, title, detail };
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
