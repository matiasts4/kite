import type { ExtendedChatThread } from '../../components/views/chat/types';
import { invokeCommand } from './core';

export interface ThreadOrchestrationSnapshot {
  threadId: string;
  title?: string | null;
  provider?: ExtendedChatThread['provider'] | null;
  model?: string | null;
  workspaceId?: string | null;
  status: ExtendedChatThread['status'];
  pendingApproval?: ExtendedChatThread['pendingApproval'];
  subagentRuns: NonNullable<ExtendedChatThread['subagentRuns']>;
  swarmState?: ExtendedChatThread['swarmState'];
}

export async function getThreadOrchestrationSnapshot(
  threadId: string,
): Promise<ThreadOrchestrationSnapshot | null> {
  const res = await invokeCommand<ThreadOrchestrationSnapshot | null>(
    'get_thread_orchestration_snapshot',
    { supportedSchemaVersion: 1, threadId },
  );
  if (!res || typeof res !== 'object') return null;
  const normalizedProvider =
    typeof res.provider === 'string' && res.provider.trim()
      ? (res.provider.trim() as ExtendedChatThread['provider'])
      : null;
  return {
    threadId: res.threadId || threadId,
    title: typeof res.title === 'string' ? res.title.trim() : null,
    provider: normalizedProvider,
    model: typeof res.model === 'string' && res.model.trim() ? res.model.trim() : null,
    workspaceId:
      typeof res.workspaceId === 'string' && res.workspaceId.trim()
        ? res.workspaceId.trim()
        : null,
    status: res.status || 'idle',
    pendingApproval: res.pendingApproval ?? null,
    subagentRuns: Array.isArray(res.subagentRuns) ? res.subagentRuns : [],
    swarmState: res.swarmState ?? null,
  };
}
