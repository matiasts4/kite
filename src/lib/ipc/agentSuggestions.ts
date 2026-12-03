import { invokeCommand } from './core';

export type AgentSuggestionStatus = 'pending' | 'accepted' | 'dismissed';

export interface AgentSuggestion {
  id: string;
  agentId: string;
  title: string;
  why: string;
  ask: string;
  link?: string | null;
  workspaceId?: string | null;
  sourceRoutineId?: string | null;
  status: AgentSuggestionStatus | string;
  createdAtUnixMs: number;
  decidedAtUnixMs?: number | null;
}

export interface AgentSuggestionsListResponse {
  agentId: string;
  suggestions: AgentSuggestion[];
  dismissedTitles: string[];
  pendingCount: number;
}

export interface CreateAgentSuggestionParams {
  agentId: string;
  title: string;
  why: string;
  ask?: string;
  link?: string | null;
  workspaceId?: string | null;
  sourceRoutineId?: string | null;
}

export interface CreateAgentSuggestionResponse {
  created: boolean;
  suppressed: boolean;
  suggestion: AgentSuggestion | null;
  pendingCount: number;
}

export interface AcceptAgentSuggestionResponse {
  accepted: boolean;
  suggestion: AgentSuggestion;
  pendingCount: number;
}

export interface DismissAgentSuggestionResponse {
  dismissed: boolean;
  suggestion: AgentSuggestion;
  dismissedTitles: string[];
  pendingCount: number;
}

export interface ClearDismissedSuggestionsResponse {
  cleared: boolean;
  clearedCount: number;
  dismissedTitles: string[];
  pendingCount: number;
}

export async function listAgentSuggestions(
  agentId: string,
  status?: AgentSuggestionStatus | 'all',
): Promise<AgentSuggestionsListResponse> {
  return invokeCommand<AgentSuggestionsListResponse>('list_agent_suggestions', {
    agentId,
    ...(status ? { status } : {}),
  });
}

export async function createAgentSuggestion(
  params: CreateAgentSuggestionParams,
): Promise<CreateAgentSuggestionResponse> {
  return invokeCommand<CreateAgentSuggestionResponse>('create_agent_suggestion', {
    agentId: params.agentId,
    title: params.title,
    why: params.why,
    ask: params.ask ?? params.title,
    link: params.link ?? null,
    workspaceId: params.workspaceId ?? null,
    sourceRoutineId: params.sourceRoutineId ?? null,
  });
}

export async function acceptAgentSuggestion(
  agentId: string,
  suggestionId: string,
): Promise<AcceptAgentSuggestionResponse> {
  return invokeCommand<AcceptAgentSuggestionResponse>('accept_agent_suggestion', {
    agentId,
    suggestionId,
  });
}

export async function dismissAgentSuggestion(
  agentId: string,
  suggestionId: string,
): Promise<DismissAgentSuggestionResponse> {
  return invokeCommand<DismissAgentSuggestionResponse>('dismiss_agent_suggestion', {
    agentId,
    suggestionId,
  });
}

export async function clearDismissedSuggestions(
  agentId: string,
): Promise<ClearDismissedSuggestionsResponse> {
  return invokeCommand<ClearDismissedSuggestionsResponse>('clear_dismissed_suggestions', {
    agentId,
  });
}
