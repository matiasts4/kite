import type {
  AgentHomeSnapshot,
  AgentMindDelta,
  MemoryTopicDocument,
  MemoryTopicSummary,
} from '../../components/views/agents/types';
import { invokeCommand, invokeFlatCommand } from './core';

export interface MemoryTopicsListResult {
  schemaVersion: number;
  agentId: string;
  topics: MemoryTopicSummary[];
  maxTopics: number;
  maxTopicBytes: number;
}

export interface DeleteMemoryTopicResult {
  deleted: boolean;
  agentId: string;
  slug: string;
  topics: MemoryTopicSummary[];
}

export interface ForgetMemoryFactResult {
  agentId: string;
  query: string;
  removedCount: number;
  affectedFiles: string[];
  removedLines: string[];
}

export interface AgentCalibrationBundle {
  globalMarkdown: string;
  agentMarkdown: string;
  effectiveMarkdown: string;
  globalChars: number;
  agentChars: number;
  maxLayerChars: number;
}

export async function getAgentCalibration(
  agentId: string | null = null,
): Promise<AgentCalibrationBundle> {
  return invokeFlatCommand<AgentCalibrationBundle>('get_agent_calibration', {
    agentId,
  });
}

export async function saveAgentCalibration(
  scope: 'global' | 'agent',
  content: string,
  agentId: string | null = null,
): Promise<AgentCalibrationBundle> {
  return invokeFlatCommand<AgentCalibrationBundle>('save_agent_calibration', {
    scope,
    agentId,
    content,
  });
}

export async function loadAgentSoul(agentId: string): Promise<AgentHomeSnapshot> {
  return invokeCommand<AgentHomeSnapshot>('load_agent_soul', { agentId });
}

export async function writeAgentSoul(
  agentId: string,
  soul: string,
  expectedRevision: string | null = null,
  confirmedByBuilder = true,
): Promise<AgentHomeSnapshot> {
  return invokeCommand<AgentHomeSnapshot>('write_agent_soul', {
    agentId,
    soul,
    expectedRevision,
    confirmedByBuilder,
  });
}

export async function listAgentMemoryTopics(agentId: string): Promise<MemoryTopicsListResult> {
  return invokeCommand<MemoryTopicsListResult>('list_agent_memory_topics', { agentId });
}

export async function readAgentMemoryTopic(
  agentId: string,
  slug: string,
): Promise<MemoryTopicDocument> {
  return invokeCommand<MemoryTopicDocument>('read_agent_memory_topic', { agentId, slug });
}

export async function writeAgentMemoryTopic(
  agentId: string,
  slug: string,
  content: string,
  expectedRevision: string | null = null,
  confirmedByBuilder = true,
): Promise<MemoryTopicDocument> {
  return invokeCommand<MemoryTopicDocument>('write_agent_memory_topic', {
    agentId,
    slug,
    content,
    expectedRevision,
    confirmedByBuilder,
  });
}

export async function deleteAgentMemoryTopic(
  agentId: string,
  slug: string,
  expectedRevision: string | null = null,
  confirmedByBuilder = true,
): Promise<DeleteMemoryTopicResult> {
  return invokeCommand<DeleteMemoryTopicResult>('delete_agent_memory_topic', {
    agentId,
    slug,
    expectedRevision,
    confirmedByBuilder,
  });
}

export async function forgetAgentMemoryFact(
  agentId: string,
  factQuery: string,
  confirmedByBuilder = true,
): Promise<ForgetMemoryFactResult> {
  return invokeCommand<ForgetMemoryFactResult>('forget_agent_memory_fact', {
    agentId,
    factQuery,
    confirmedByBuilder,
  });
}

export async function computeAgentMindTurnDelta(
  agentId: string,
  recordSnapshot = false,
): Promise<AgentMindDelta> {
  return invokeCommand<AgentMindDelta>('compute_agent_mind_turn_delta', {
    agentId,
    recordSnapshot,
  });
}
