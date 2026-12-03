import type { AgentProfile } from '../../types';
import { invokeCommand } from './core';

export type TemplateCategoryId =
  | 'coding'
  | 'releases'
  | 'support'
  | 'planning'
  | 'ops'
  | 'personal';

export interface TemplateCategoryMeta {
  id: TemplateCategoryId;
  label: string;
}

export interface BundledSkillSummary {
  id: string;
  name: string;
  description: string;
  contextMode: 'inline' | 'fork' | string;
  defaultEnabled: boolean;
}

export interface SuggestedRoutineSummary {
  id: string;
  name: string;
  prompt: string;
  triggerType: 'schedule' | 'cron' | 'event' | string;
  cadence: Record<string, unknown>;
  permissionMode: string;
  defaultEnabled: boolean;
}

export interface AgentTemplateCatalogItem {
  id: string;
  name: string;
  engine: string;
  roleBadge: string;
  category: TemplateCategoryId;
  summary: string;
  watches: string;
  does: string;
  reports: string;
  brief: string;
  soulTemplate: string;
  bundledSkills: BundledSkillSummary[];
  suggestedRoutines: SuggestedRoutineSummary[];
  suggestedEvents: string[];
  examplePrompts: [string, string];
  needsSetup?: string | null;
  defaultMode?: string;
  memoryBudget?: number;
  reflectionMode?: string;
  maxTurnsPerRun?: number;
  maxDurationSecs?: number;
  linkedSkillRefs?: string[];
  toolPolicies?: Record<string, string>;
  knowledgePackGlobs?: string[];
}

export interface AgentTemplateCatalogResponse {
  schemaVersion: number;
  categories: TemplateCategoryMeta[];
  skills: Array<{
    id: string;
    name: string;
    description: string;
    contextMode: string;
    markdown: string;
  }>;
  templates: AgentTemplateCatalogItem[];
}

export interface InstallAgentTemplateRequest {
  templateId: string;
  customName?: string;
  engine?: string;
  workspacePath?: string | null;
  extraPlaces?: string[];
  enabledSkillIds?: string[];
  enabledRoutineIds?: string[];
  confirmedByBuilder?: boolean;
}

export interface InstallAgentTemplateResponse {
  installed: boolean;
  created: boolean;
  templateId: string;
  agentId: string;
  agent?: AgentProfile;
  installedSkillIds: string[];
  seededRoutineIds: string[];
  soulWritten: boolean;
  readinessScore?: number;
  readinessPillars?: Array<Record<string, unknown>>;
}

export async function listAgentTemplateCatalog(): Promise<AgentTemplateCatalogResponse> {
  return invokeCommand<AgentTemplateCatalogResponse>('list_agent_template_catalog');
}

export async function installAgentTemplateWithParts(
  request: InstallAgentTemplateRequest
): Promise<InstallAgentTemplateResponse> {
  return invokeCommand<InstallAgentTemplateResponse>('install_agent_template_with_parts', {
    ...request,
    confirmedByBuilder: request.confirmedByBuilder ?? true,
  });
}
