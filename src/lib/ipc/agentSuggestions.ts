import { invokeCommand } from './core';

export type AgentSuggestionStatus = 'pending' | 'accepted' | 'dismissed' | 'resolved';
export type AgentSuggestionImpact = 'high' | 'medium';

export interface AgentSuggestion {
  id: string;
  agentId: string;
  title: string;
  summary?: string | null;
  why: string;
  technicalDetails?: string | null;
  ask: string;
  impact?: AgentSuggestionImpact | string | null;
  link?: string | null;
  workspaceId?: string | null;
  sourceRoutineId?: string | null;
  status: AgentSuggestionStatus | string;
  createdAtUnixMs: number;
  updatedAtUnixMs?: number | null;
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
  summary?: string;
  why: string;
  technicalDetails?: string;
  ask?: string;
  impact?: AgentSuggestionImpact;
  link?: string | null;
  workspaceId?: string | null;
  sourceRoutineId?: string | null;
}

export interface CreateAgentSuggestionResponse {
  created: boolean;
  suppressed: boolean;
  updated?: boolean;
  deduplicated?: boolean;
  reason?: string;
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

export interface UpdateAgentSuggestionParams {
  agentId: string;
  suggestionId: string;
  title?: string;
  summary?: string | null;
  why?: string;
  technicalDetails?: string | null;
  ask?: string;
  impact?: AgentSuggestionImpact | null;
  link?: string | null;
}

export interface UpdateAgentSuggestionResponse {
  updated: boolean;
  suggestion: AgentSuggestion;
  pendingCount: number;
}

export interface ResolveAgentSuggestionResponse {
  resolved: boolean;
  suggestion: AgentSuggestion;
  pendingCount: number;
}

export interface DeleteAgentSuggestionResponse {
  deleted: boolean;
  suggestionId: string;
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
    ...(params.summary !== undefined ? { summary: params.summary } : {}),
    why: params.why,
    ...(params.technicalDetails !== undefined ? { technicalDetails: params.technicalDetails } : {}),
    ask: params.ask ?? params.title,
    ...(params.impact !== undefined ? { impact: params.impact } : {}),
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

export async function updateAgentSuggestion(
  params: UpdateAgentSuggestionParams,
): Promise<UpdateAgentSuggestionResponse> {
  return invokeCommand<UpdateAgentSuggestionResponse>('update_agent_suggestion', {
    agentId: params.agentId,
    suggestionId: params.suggestionId,
    ...(params.title !== undefined ? { title: params.title } : {}),
    ...(params.summary !== undefined ? { summary: params.summary } : {}),
    ...(params.why !== undefined ? { why: params.why } : {}),
    ...(params.technicalDetails !== undefined ? { technicalDetails: params.technicalDetails } : {}),
    ...(params.ask !== undefined ? { ask: params.ask } : {}),
    ...(params.impact !== undefined ? { impact: params.impact } : {}),
    ...(params.link !== undefined ? { link: params.link } : {}),
  });
}

export async function resolveAgentSuggestion(
  agentId: string,
  suggestionId: string,
): Promise<ResolveAgentSuggestionResponse> {
  return invokeCommand<ResolveAgentSuggestionResponse>('resolve_agent_suggestion', {
    agentId,
    suggestionId,
  });
}

export async function deleteAgentSuggestion(
  agentId: string,
  suggestionId: string,
): Promise<DeleteAgentSuggestionResponse> {
  return invokeCommand<DeleteAgentSuggestionResponse>('delete_agent_suggestion', {
    agentId,
    suggestionId,
  });
}
