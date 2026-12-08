import { invokeCommand } from './core';

export interface SyncVoiceTurnRequest {
  threadId: string;
  voiceTurnId: string;
  userPrompt?: string;
  assistantReply?: string;
  source?: 'voz' | 'texto' | 'voice' | 'text';
  strategy?: string;
  createdAtUnixMs?: number;
  completedAtUnixMs?: number;
}

export interface SyncVoiceTurnResult {
  ok: boolean;
  threadId: string;
  voiceTurnId: string;
  updated: boolean;
}

export interface AgentVoiceContextResponse {
  agentId: string;
  agentName: string;
  engine: string;
  roleBrief?: string;
  soulSummary?: string;
  memorySummary?: string;
  learnedGuardrails?: string;
  enabledSkills?: Array<{ id: string; name: string; description: string }>;
  pendingNeedsYou?: Array<{ id: string; title: string; question: string }>;
  pendingSuggestions?: Array<{ id: string; title: string; why: string }>;
  recentMessages?: Array<{ role: 'user' | 'assistant'; text: string }>;
  compiledSummary: string;
}

export async function syncVoiceTurnToThread(
  request: SyncVoiceTurnRequest
): Promise<SyncVoiceTurnResult> {
  return invokeCommand<SyncVoiceTurnResult>('sync_voice_turn_to_thread', { ...request });
}

export async function getAgentVoiceContext(request: {
  agentId: string;
  threadId?: string | null;
  workspaceId?: string | null;
}): Promise<AgentVoiceContextResponse> {
  return invokeCommand<AgentVoiceContextResponse>('get_agent_voice_context', {
    agentId: request.agentId,
    ...(request.threadId ? { threadId: request.threadId } : {}),
    ...(request.workspaceId ? { workspaceId: request.workspaceId } : {}),
  });
}
