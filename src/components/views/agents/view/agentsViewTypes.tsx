import React from 'react';
import type { AgentProfile, ProactivePosture, Workspace } from '../../../../types';
import { ChatView } from '../../ChatView';
import type { AgentUnifiedHeaderConfig } from '../AgentChatShell';
import type { AgentsHubTab } from '../AgentsEnvironmentHub';
import { getEngineDisplayName as getCanonicalEngineDisplayName, supportsAgentChat } from '../engineMetadata';
import type {
  AgentMindSnapshot,
  FullAgentProfile,
  LearnedSkillDocument,
  MemoryTarget,
  StarterSummary,
  TabType,
} from '../types';

export type {
  LearnedSkillDocument,
  AgentMindSnapshot,
  StarterSummary,
  FullAgentProfile,
  TabType,
  MemoryTarget,
};

export const INSPECTOR_STORAGE_KEY = 'kite:agent-inspector-open';
export const INSPECTOR_DESKTOP_MIN_WIDTH = 1120;

export const CHAT_SUPPORTED_ENGINES = new Set([
  'claude-code',
  'claude',
  'codex',
  'antigravity',
  'grok',
  'open-code',
  'opencode',
  'cursor',
  'gemini',
]);

export function readInitialInspectorOpen(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const saved = window.localStorage.getItem(INSPECTOR_STORAGE_KEY);
    if (saved === 'true') return true;
  } catch (err) {
    console.warn('[AgentsView] Failed to read inspector preference from localStorage:', err);
  }
  return false;
}

export function getEngineDisplayName(engine?: string | null): string {
  return getCanonicalEngineDisplayName(engine);
}

export function isLlmEngine(engine?: string | null): boolean {
  return supportsAgentChat(engine);
}

export function mergeAgentUpdateIntoFullProfile(
  prev: FullAgentProfile,
  updated: AgentProfile,
): FullAgentProfile {
  return {
    ...prev,
    ...updated,
    defaultPlan:
      typeof updated.defaultPlan === 'boolean'
        ? updated.defaultPlan
        : updated.defaultPlan === 'true'
          ? true
          : updated.defaultPlan === 'false'
            ? false
            : prev.defaultPlan,
    reflectionMode: updated.reflectionMode ?? prev.reflectionMode,
    allowAgentScheduling: updated.allowAgentScheduling ?? prev.allowAgentScheduling,
    allowAgentMessaging: updated.allowAgentMessaging ?? prev.allowAgentMessaging,
    proactivePosture: updated.proactivePosture ?? prev.proactivePosture ?? 'on_demand',
  };
}

export interface AgentSettingsDraft {
  name: string;
  purpose: string;
  engine: string;
  memoryBudget: number;
  reflectionMode: string;
  allowAgentScheduling: boolean;
  allowAgentMessaging: boolean;
  proactivePosture?: ProactivePosture | null;
  syncStarterRoutines?: boolean;
  defaultMode?: string | null;
  defaultPlan?: boolean;
  defaultModel?: string | null;
  defaultProviderOptions?: unknown[];
  placeDisplayNames?: string[];
  disabledPluginIds?: string[];
  toolPolicies?: Record<string, 'allow' | 'ask' | 'deny'>;
  maxTurnsPerRun?: number | null;
  maxDurationSecs?: number | null;
  failoverEngines?: string[];
  sensitivePathRules?: string[];
  avatar?: any;
}

export function createDefaultSettingsDraft(): AgentSettingsDraft {
  return {
    name: '',
    purpose: '',
    engine: 'antigravity',
    memoryBudget: 2200,
    reflectionMode: 'ask',
    allowAgentScheduling: true,
    allowAgentMessaging: true,
    proactivePosture: 'on_demand',
    syncStarterRoutines: false,
    defaultMode: null,
    defaultPlan: false,
    defaultModel: null,
    defaultProviderOptions: [],
    placeDisplayNames: [],
    disabledPluginIds: [],
    toolPolicies: {},
    maxTurnsPerRun: null,
    maxDurationSecs: null,
    failoverEngines: [],
    sensitivePathRules: [],
    avatar: null,
  };
}

export function profileToSettingsDraft(profile: FullAgentProfile): AgentSettingsDraft {
  return {
    name: profile.name || '',
    purpose: profile.brief || profile.purpose || '',
    engine: profile.engine || 'antigravity',
    memoryBudget: profile.memoryBudget || 2200,
    reflectionMode: profile.reflectionMode || 'ask',
    allowAgentScheduling: profile.allowAgentScheduling ?? true,
    allowAgentMessaging: profile.allowAgentMessaging ?? true,
    proactivePosture: profile.proactivePosture ?? 'on_demand',
    syncStarterRoutines: false,
    defaultMode: profile.defaultMode || null,
    defaultPlan: Boolean(profile.defaultPlan),
    defaultModel: profile.defaultModel || null,
    defaultProviderOptions: profile.defaultProviderOptions ?? [],
    placeDisplayNames: profile.placeDisplayNames ?? [],
    disabledPluginIds: profile.disabledPluginIds ?? [],
    toolPolicies: profile.toolPolicies ?? {},
    maxTurnsPerRun: profile.maxTurnsPerRun ?? null,
    maxDurationSecs: profile.maxDurationSecs ?? null,
    failoverEngines: profile.failoverEngines ?? [],
    sensitivePathRules: profile.sensitivePathRules ?? [],
    avatar: profile.avatar || null,
  };
}

export class EstopErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: unknown): { hasError: boolean; message: string } {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : 'E-STOP control unavailable.',
    };
  }

  componentDidCatch(error: unknown) {
    console.warn('[AgentsView] GlobalEstopControl boundary caught error:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="gov-alert gov-alert--error" role="alert">
          <span className="gov-alert__msg">{this.state.message}</span>
        </div>
      );
    }
    return this.props.children;
  }
}

export const AgentPaneLoadingFallback: React.FC = () => (
  <div className="agent-pane__loading-fallback" role="status" aria-live="polite">
    <div className="loading-spinner" />
  </div>
);

export interface AgentChatSurfaceProps {
  agent: AgentProfile;
  agents: AgentProfile[];
  workspaceId?: string | null;
  workspaces?: Workspace[];
  threadId?: string | null;
  onSelectThread?: (threadId: string | null) => void;
  unifiedHeader?: AgentUnifiedHeaderConfig;
}

export const AgentChatSurface: React.FC<AgentChatSurfaceProps> = ({
  agent,
  agents,
  workspaceId,
  workspaces,
  threadId,
  onSelectThread,
  unifiedHeader,
}) => {
  return (
    <ChatView
      workspaceId={workspaceId ?? null}
      workspaces={workspaces}
      threadId={threadId ?? null}
      agentId={agent.id}
      agentName={agent.name}
      agentAvatar={agent.avatar ?? null}
      agentEngine={agent.engine}
      engineLabel={getEngineDisplayName(agent.engine)}
      agents={agents}
      unifiedHeader={unifiedHeader}
      onActiveAgentThreadChange={onSelectThread}
    />
  );
};

export type AgentViewMode =
  | 'chats'
  | 'triage'
  | 'settings'
  | 'memory'
  | 'skills'
  | 'starters'
  | 'playbooks'
  | 'audit'
  | 'items'
  | 'suggestions'
  | 'groups'
  | 'hub';

export interface AgentsViewProps {
  agents?: AgentProfile[];
  workspaceId?: string | null;
  workspaces?: Workspace[];
  selectedAgentId: string | null;
  selectedThreadId?: string | null;
  onSelectAgent: (id: string) => void;
  onSelectAgentThread?: (threadId: string | null) => void;
  agentEditorOpen?: boolean;
  onCloseAgentEditor?: () => void;
  onAgentCreated?: (agent: AgentProfile) => void;
  onAgentUpdated?: (agent: AgentProfile) => void;
  onAgentDeleted?: (agentId: string) => void;
  onTogglePinAgent?: (id: string, pinned: boolean) => void | Promise<void>;
  onDeleteAgent?: (id: string) => void | Promise<void>;
  initialMode?: AgentViewMode;
  viewMode?: AgentViewMode;
  onViewModeChange?: (mode: AgentViewMode) => void;
  hubTab?: AgentsHubTab;
  onHubTabChange?: (tab: AgentsHubTab) => void;
  onOpenRoutines?: () => void;
  runningCount?: number;
}
