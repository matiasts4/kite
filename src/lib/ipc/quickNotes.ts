import { invokeCommand } from './core';

export type QuickNoteStatus = 'open' | 'investigating' | 'suggested' | 'done' | 'archived';

export interface QuickNoteItem {
  id: string;
  title: string;
  text: string;
  workspaceId?: string | null;
  targetAgent?: string | null;
  status: QuickNoteStatus;
  source: 'desktop' | 'mobile' | 'voice' | 'agent' | string;
  linkedSuggestionId?: string | null;
  linkedAgentId?: string | null;
  linkedCampaignId?: string | null;
  linkedThreadId?: string | null;
  agentFeedback?: string | null;
  createdAtUnixMs: number;
  updatedAtUnixMs: number;
}

export interface QuickNotesCounts {
  open: number;
  investigating: number;
  suggested: number;
  done: number;
  archived: number;
  total: number;
}

export interface ListQuickNotesParams {
  workspaceId?: string | null;
  includeGlobal?: boolean;
  status?: QuickNoteStatus;
  targetAgent?: string;
  includeArchived?: boolean;
  limit?: number;
}

export interface ListQuickNotesResponse {
  modInstalled: boolean;
  notes: QuickNoteItem[];
  counts: QuickNotesCounts;
}

export interface CreateQuickNoteParams {
  text: string;
  title?: string;
  workspaceId?: string | null;
  targetAgent?: string | null;
  source?: 'desktop' | 'mobile' | 'voice' | 'agent';
}

export interface UpdateQuickNoteParams {
  id: string;
  title?: string;
  text?: string;
  workspaceId?: string | null;
  targetAgent?: string | null;
  status?: QuickNoteStatus;
  linkedSuggestionId?: string | null;
  linkedAgentId?: string | null;
  linkedCampaignId?: string | null;
  linkedThreadId?: string | null;
  agentFeedback?: string | null;
}

export interface DispatchQuickNoteResult {
  note: QuickNoteItem;
  dispatched: boolean;
  agentId?: string | null;
  agentName?: string | null;
  threadId?: string | null;
  reason?: string | null;
}

export async function listQuickNotes(
  params: ListQuickNotesParams = {}
): Promise<ListQuickNotesResponse> {
  return invokeCommand<ListQuickNotesResponse>('list_quick_notes', { ...params });
}

export async function createQuickNote(
  params: CreateQuickNoteParams
): Promise<{ note: QuickNoteItem }> {
  return invokeCommand<{ note: QuickNoteItem }>('create_quick_note', { ...params });
}

export async function updateQuickNote(
  params: UpdateQuickNoteParams
): Promise<{ note: QuickNoteItem }> {
  return invokeCommand<{ note: QuickNoteItem }>('update_quick_note', { ...params });
}

export async function deleteQuickNote(id: string): Promise<{ deleted: boolean; id: string }> {
  return invokeCommand<{ deleted: boolean; id: string }>('delete_quick_note', { id });
}

export async function dispatchQuickNote(
  id: string,
  targetAgent?: string | null
): Promise<DispatchQuickNoteResult> {
  return invokeCommand<DispatchQuickNoteResult>('dispatch_quick_note', {
    id,
    ...(targetAgent ? { targetAgent } : {}),
  });
}
