import {
  EPHEMERAL_DRAFT_PREFIX,
  createEphemeralDraftId,
  isDefaultDraftTitle,
  isEphemeralDraftId,
} from '../../../lib/ephemeralDraft';
import type { ExtendedChatThread } from './types';
import type { ChatDraftConfig } from './hooks/useChatDraftConfig';

export {
  EPHEMERAL_DRAFT_PREFIX,
  createEphemeralDraftId,
  isDefaultDraftTitle,
  isEphemeralDraftId,
};

export interface BuildEphemeralDraftOptions {
  id?: string;
  agentId?: string | null;
  workspaceId?: string | null;
  draftConfig: ChatDraftConfig;
  title?: string;
}

/**
 * Constructs a complete in-memory `ExtendedChatThread` representing an unsent
 * ephemeral draft. It is never persisted to SQLite or `localStorage` until the
 * user sends a first message or executes a voice turn.
 */
export function buildEphemeralDraftThread({
  id,
  agentId,
  workspaceId,
  draftConfig,
  title,
}: BuildEphemeralDraftOptions): ExtendedChatThread {
  const now = Date.now();
  const mode = draftConfig.mode;
  return {
    schemaVersion: 1,
    revision: '0',
    id: id ?? createEphemeralDraftId(),
    profileId: agentId ?? null,
    provider: draftConfig.provider,
    providerSessionId: null,
    title: title ?? (agentId ? 'New Agent Chat' : 'New Chat'),
    items: [],
    plans: [],
    subagentRuns: [],
    mode,
    plan: draftConfig.plan ?? (mode === 'readOnly'),
    model: draftConfig.model ?? null,
    effort: draftConfig.effort ?? null,
    orchestrator: draftConfig.orchestrator ?? null,
    agent: draftConfig.agent ?? null,
    status: 'idle',
    hasContent: false,
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
    },
    workspaceId: workspaceId ?? null,
    pinned: false,
    createdAtUnixMs: now,
    updatedAtUnixMs: now,
  };
}
