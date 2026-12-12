import type { AgentProfile, ProactivePosture } from '../../types';
import { invokeCommand } from './core';

export type TemplateCategoryId =
  | 'proactive'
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
  version?: number;
}

export interface SuggestedRoutineSummary {
  id: string;
  name: string;
  prompt: string;
  triggerType: 'schedule' | 'cron' | 'event' | string;
  cadence: Record<string, unknown>;
  permissionMode: string;
  defaultEnabled: boolean;
  routineMode?:
    | 'standard'
    | 'look_around'
    | 'watch_pr'
    | 'safe_background'
    | 'script_only'
    | string
    | null;
  backgroundPreset?: 'commit_safety' | 'reference_cleanup' | 'daily_commits' | 'custom' | string | null;
  precheckCommand?: string | null;
  precheckExpect?: 'zero' | 'nonzero' | string | null;
  isolationMode?: 'none' | 'worktree' | string | null;
  commitPolicy?: 'none' | 'local_only_guarded' | string | null;
  outputActions?: string[];
  missedRunPolicy?: 'skip' | 'catch_up_once' | string;
  scriptCommand?: string | null;
  scriptEscalateOnNonzero?: boolean;
  scriptEscalateOnPattern?: string | null;
}

export interface AgentTemplateCatalogItem {
  id: string;
  version?: number;
  name: string;
  engine: string;
  roleBadge: string;
  category: TemplateCategoryId;
  proactivePosture?: ProactivePosture;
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
  defaultModel?: string | null;
  memoryBudget?: number;
  reflectionMode?: string;
  memoryWriteApproval?: boolean;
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
    version?: number;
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
  activateRoutinesOnInstall?: boolean;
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
