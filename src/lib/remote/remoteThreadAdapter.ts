import type {
  RemotePendingApprovalInfo,
  RemoteThreadDetail,
  RemoteThreadSummary,
} from '../ipc/remote';
import type { ChatItem } from '../../types';
import {
  isChatProvider,
  type ApprovalRequest,
  type ChatMode,
  type ChatProvider,
  type ExtendedChatThread,
  type ModelOption,
  type RemoteThreadHostMeta,
} from '../../components/views/chat/types';
import {
  extractProviderModelOptions,
  toApprovalRequest,
  toRemoteChatItem,
} from '../../components/views/remote/remoteWorkspaceUtils';

const VALID_MODES: ReadonlySet<string> = new Set(['acceptEdits', 'fullAccess', 'readOnly']);

function normalizeRemoteProvider(raw?: string | null): ChatProvider {
  const candidate = (raw ?? '').trim().toLowerCase();
  if (isChatProvider(candidate)) return candidate;
  return 'antigravity';
}

function normalizeRemoteMode(raw?: unknown): ChatMode {
  const candidate = typeof raw === 'string' ? raw.trim() : '';
  if (VALID_MODES.has(candidate)) return candidate as ChatMode;
  return 'acceptEdits';
}

export interface AdaptRemoteThreadParams {
  thread: RemoteThreadDetail | null;
  summary?: RemoteThreadSummary | null;
  fallbackThreadId: string;
  fallbackTitle: string;
  streamingDelta: string;
  pendingApprovals: RemotePendingApprovalInfo[];
  isRunning: boolean;
  hostMeta: RemoteThreadHostMeta;
}

/**
 * Pure adapter projecting a remote `kite-remote/v1` thread snapshot into Kite's
 * native `ExtendedChatThread` contract so `SingleThreadPane` renders VPS threads
 * with zero duplicated chat/composer UI.
 */
export function adaptRemoteThreadToExtended(
  params: AdaptRemoteThreadParams
): ExtendedChatThread {
  const {
    thread,
    summary,
    fallbackThreadId,
    fallbackTitle,
    streamingDelta,
    pendingApprovals,
    isRunning,
    hostMeta,
  } = params;

  const threadId = thread?.id || summary?.id || fallbackThreadId;
  const rawItems = Array.isArray(thread?.items) ? thread.items : [];
  const items: ChatItem[] = rawItems.map((item) => toRemoteChatItem(item));

  if (streamingDelta) {
    const last = items[items.length - 1];
    if (last && last.kind === 'assistant' && last.streaming) {
      if (!last.text.endsWith(streamingDelta)) {
        items[items.length - 1] = {
          ...last,
          text: `${last.text}${streamingDelta}`,
        };
      }
    } else {
      items.push(
        toRemoteChatItem({
          id: `remote-stream-${threadId}`,
          kind: 'assistant',
          text: streamingDelta,
          streaming: true,
        })
      );
    }
  }

  const threadApprovals: ApprovalRequest[] = pendingApprovals
    .filter((entry) => !entry.threadId || entry.threadId === threadId)
    .map((entry, idx) =>
      toApprovalRequest(
        entry.approval,
        entry.title || 'Approval required',
        `remote-approval-${threadId}-${idx}`
      )
    );
  if (threadApprovals.length === 0 && thread?.pendingApproval) {
    threadApprovals.push(
      toApprovalRequest(
        thread.pendingApproval,
        thread.title || fallbackTitle,
        `remote-approval-${threadId}-active`
      )
    );
  }

  const rawStatus = thread?.status ?? summary?.status ?? 'idle';
  const status: ExtendedChatThread['status'] = isRunning
    ? 'running'
    : threadApprovals.length > 0
      ? 'waiting'
      : rawStatus === 'running' || rawStatus === 'waiting' || rawStatus === 'error'
        ? rawStatus
        : 'idle';

  const detailRecord = thread as Record<string, unknown> | null;
  const summaryRecord = summary as Record<string, unknown> | null;
  const provider = normalizeRemoteProvider(thread?.provider ?? summary?.provider);
  const mode = normalizeRemoteMode(detailRecord?.mode ?? summaryRecord?.mode);
  const title = thread?.title?.trim() || summary?.title?.trim() || fallbackTitle;
  const model = thread?.model ?? summary?.model ?? null;
  const workspaceId =
    thread?.workspaceId ?? summary?.workspaceId ?? hostMeta.remoteWorkspaceId ?? null;
  const updatedAtUnixMs = summary?.updatedAtUnixMs ?? Date.now();
  const totalItems =
    typeof thread?.totalItems === 'number' ? thread.totalItems : items.length;
  const hasEarlierItems = Boolean(thread?.truncated || totalItems > items.length);
  const earlierTurnIndex =
    hasEarlierItems && Array.isArray(thread?.earlierTurnIndex) && thread.earlierTurnIndex.length > 0
      ? thread.earlierTurnIndex
      : undefined;
  const changedFilesSummary = (thread?.changedFilesSummary ??
    summary?.changedFilesSummary ??
    undefined) as ExtendedChatThread['changedFilesSummary'];
  const earlierChangedFilesSummary =
    hasEarlierItems && thread?.earlierChangedFilesSummary !== undefined
      ? thread.earlierChangedFilesSummary
      : undefined;

  return {
    schemaVersion: 1,
    revision: String(thread?.revision ?? '0'),
    id: threadId,
    profileId: thread?.profileId ?? null,
    title,
    workspaceId,
    provider,
    model,
    mode,
    plan: Boolean(detailRecord?.plan),
    status,
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
    },
    pinned: false,
    items,
    hasContent: items.length > 0,
    hasEarlierItems,
    ...(earlierTurnIndex ? { earlierTurnIndex } : {}),
    ...(changedFilesSummary !== undefined ? { changedFilesSummary } : {}),
    ...(earlierChangedFilesSummary !== undefined ? { earlierChangedFilesSummary } : {}),
    totalItemsCount: totalItems,
    updatedAtUnixMs,
    createdAtUnixMs: updatedAtUnixMs,
    pendingApproval: threadApprovals[0] ?? null,
    pendingApprovals: threadApprovals.length > 0 ? threadApprovals : null,
    remoteHost: hostMeta,
  };
}

export function extractRemoteDynamicModels(
  providerModels: Record<string, unknown[]> | undefined,
  provider: string
): ModelOption[] {
  return extractProviderModelOptions(providerModels, provider).map((entry) => ({
    id: entry.id,
    name: entry.label,
  }));
}
