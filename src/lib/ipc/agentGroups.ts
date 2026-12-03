import { invokeCommand } from './core';

export type AgentGroupSenderKind = 'builder' | 'agent' | 'system';

export interface AgentGroupRoom {
  id: string;
  name: string;
  description: string;
  memberAgentIds: string[];
  workspaceId: string | null;
  createdAtUnixMs: number;
  updatedAtUnixMs: number;
}

export interface AgentGroupMessage {
  id: string;
  groupId: string;
  senderKind: AgentGroupSenderKind;
  senderId: string;
  senderName: string;
  body: string;
  mentionedAgentIds: string[];
  audience: string[];
  turnDepth: number;
  createdAtUnixMs: number;
}

export interface AgentGroupPostResult {
  message: AgentGroupMessage;
  routedAgentIds: string[];
}

export interface CreateAgentGroupInput {
  name: string;
  description?: string;
  memberAgentIds: string[];
  workspaceId?: string | null;
}

export interface UpdateAgentGroupInput {
  groupId: string;
  name: string;
  description?: string;
  memberAgentIds: string[];
  workspaceId?: string | null;
}

export interface PostAgentGroupMessageInput {
  groupId: string;
  body: string;
  senderKind?: AgentGroupSenderKind;
  senderId?: string;
  senderName?: string;
  replyAudience?: string[];
  turnDepth?: number;
}

export async function listAgentGroups(workspaceId?: string | null): Promise<AgentGroupRoom[]> {
  if (workspaceId && workspaceId.trim()) {
    return invokeCommand<AgentGroupRoom[]>('list_agent_groups', { workspaceId });
  }
  return invokeCommand<AgentGroupRoom[]>('list_agent_groups');
}

export async function createAgentGroup(input: CreateAgentGroupInput): Promise<AgentGroupRoom> {
  return invokeCommand<AgentGroupRoom>('create_agent_group', {
    name: input.name,
    description: input.description ?? '',
    memberAgentIds: input.memberAgentIds,
    workspaceId: input.workspaceId ?? null,
  });
}

export async function updateAgentGroup(input: UpdateAgentGroupInput): Promise<AgentGroupRoom> {
  return invokeCommand<AgentGroupRoom>('update_agent_group', {
    groupId: input.groupId,
    name: input.name,
    description: input.description,
    memberAgentIds: input.memberAgentIds,
    workspaceId: input.workspaceId,
  });
}

export async function deleteAgentGroup(
  groupId: string
): Promise<{ deleted: boolean; groupId: string }> {
  return invokeCommand<{ deleted: boolean; groupId: string }>('delete_agent_group', {
    groupId,
  });
}

export async function loadAgentGroupMessages(groupId: string): Promise<AgentGroupMessage[]> {
  return invokeCommand<AgentGroupMessage[]>('load_agent_group_messages', { groupId });
}

export async function postAgentGroupMessage(
  input: PostAgentGroupMessageInput
): Promise<AgentGroupPostResult> {
  return invokeCommand<AgentGroupPostResult>('post_agent_group_message', {
    groupId: input.groupId,
    body: input.body,
    senderKind: input.senderKind ?? 'builder',
    senderId: input.senderId,
    senderName: input.senderName,
    replyAudience: input.replyAudience ?? [],
    turnDepth: input.turnDepth ?? 0,
  });
}
