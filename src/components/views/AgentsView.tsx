import React, { Suspense, lazy, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  BookOpen,
  Brain,
  Clock,
  Inbox,
  MessagesSquare,
  Plus,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import './agents/agent-surface.css';
import './agents/agent-groups.css';
import './agents/agent-hub.css';
import { invokeCommand } from '../../lib/ipc';
import { translate, useMessages } from '../../lib/i18n';
import { agentShellHubMessages } from '../../lib/i18n/messages/agentShellHub';
import { listAgentGroups, type AgentGroupRoom } from '../../lib/ipc/agentGroups';
import {
  isSensitiveApprovalItem,
  listAgentWorkItems,
  type AgentItemsRailSummary,
  type AgentWorkItem,
} from '../../lib/ipc/agentItems';
import { listAgentSuggestions, type AgentSuggestion } from '../../lib/ipc/agentSuggestions';
import { subscribeLiveChatRuns } from '../../lib/liveChatRunsStore';
import type { AgentProfile, ProactivePosture, Workspace } from '../../types';
import { AgentAvatar } from '../AgentAvatar';
import { ThemeHeroFigure } from '../theme/ThemeHeroFigure';
import { ChatView } from './ChatView';
import type { AgentUnifiedHeaderConfig } from './agents/AgentChatShell';
import {
  AgentControlPanel,
  type AgentControlPanelTab,
  type InspectedAgentEntry,
} from './agents/AgentControlPanel';
import type { ItemsFilterTab } from './agents/AgentItemsPanel';
import {
  LearnedSkillDocument,
  AgentMindSnapshot,
  StarterSummary,
  FullAgentProfile,
  TabType,
  MemoryTarget,
  MEMORY_DELIMITER,
  parseMemoryEntries,
} from './agents/types';
const AgentMemoryTab = lazy(() =>
  import('./agents/AgentMemoryTab').then((m) => ({ default: m.AgentMemoryTab })),
);
const AgentSkillsTab = lazy(() =>
  import('./agents/AgentSkillsTab').then((m) => ({ default: m.AgentSkillsTab })),
);
const AgentStartersTab = lazy(() =>
  import('./agents/AgentStartersTab').then((m) => ({ default: m.AgentStartersTab })),
);
const AgentSettingsTab = lazy(() =>
  import('./agents/AgentSettingsTab').then((m) => ({ default: m.AgentSettingsTab })),
);
const AgentPlaybooksTab = lazy(() =>
  import('./agents/AgentPlaybooksTab').then((m) => ({ default: m.AgentPlaybooksTab })),
);
const AgentAuditTab = lazy(() =>
  import('./agents/AgentAuditTab').then((m) => ({ default: m.AgentAuditTab })),
);
const AgentEvalDrawer = lazy(() =>
  import('./agents/AgentEvalDrawer').then((m) => ({ default: m.AgentEvalDrawer })),
);
const AgentBundleModal = lazy(() =>
  import('./agents/AgentBundleModal').then((m) => ({ default: m.AgentBundleModal })),
);
const AgentTerminalPane = lazy(() =>
  import('./agents/AgentTerminalPane').then((m) => ({ default: m.AgentTerminalPane })),
);
const AgentCreatePane = lazy(() =>
  import('./agents/AgentCreatePane').then((m) => ({ default: m.AgentCreatePane })),
);
const AgentGroupChatView = lazy(() =>
  import('./agents/AgentGroupChatView').then((m) => ({ default: m.AgentGroupChatView })),
);
const AgentGroupCreateModal = lazy(() =>
  import('./agents/AgentGroupCreateModal').then((m) => ({ default: m.AgentGroupCreateModal })),
);
const AgentsEnvironmentHub = lazy(() =>
  import('./agents/AgentsEnvironmentHub').then((m) => ({ default: m.AgentsEnvironmentHub })),
);
const AgentTriageInbox = lazy(() =>
  import('./agents/AgentTriageInbox').then((m) => ({ default: m.AgentTriageInbox })),
);
import type { AgentsHubTab } from './agents/AgentsEnvironmentHub';
import type { CustomizeTemplatePayload } from './agents/AgentTemplatesGallery';
import {
  getEngineDisplayName as getCanonicalEngineDisplayName,
  supportsAgentChat,
} from './agents/engineMetadata';
import { GlobalEstopControl } from './agents/sections/GlobalEstopControl';
import { resolveAgentDefaultWorkspaceId } from './agents/agentWorkspace';

class EstopErrorBoundary extends React.Component<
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

const AgentPaneLoadingFallback: React.FC = () => (
  <div className="agent-pane__loading-fallback" role="status" aria-live="polite">
    <div className="loading-spinner" />
  </div>
);

export type {
  LearnedSkillDocument,
  AgentMindSnapshot,
  StarterSummary,
  FullAgentProfile,
  TabType,
  MemoryTarget,
};

import { BotIcon } from './agents/agentIcons';

const INSPECTOR_STORAGE_KEY = 'kite:agent-inspector-open';
const INSPECTOR_DESKTOP_MIN_WIDTH = 1120;

function readInitialInspectorOpen(): boolean {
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

export function isLlmEngine(engine?: string | null): boolean {
  return supportsAgentChat(engine);
}

// Subcomponent: AgentChatSurface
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

function mergeAgentUpdateIntoFullProfile(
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

const AgentsViewInner: React.FC<AgentsViewProps> = ({
  agents: agentsProp,
  workspaceId,
  workspaces,
  selectedAgentId,
  selectedThreadId,
  onSelectAgent,
  onSelectAgentThread,
  agentEditorOpen,
  onCloseAgentEditor,
  onAgentCreated,
  onAgentUpdated,
  onAgentDeleted: _onAgentDeleted,
  onTogglePinAgent,
  onDeleteAgent,
  initialMode = 'chats',
  viewMode: controlledViewMode,
  onViewModeChange,
  hubTab,
  onHubTabChange,
  onOpenRoutines,
  runningCount: runningCountProp,
}) => {
  const { t } = useMessages(agentShellHubMessages);
  const [internalAgents, setInternalAgents] = useState<AgentProfile[]>([]);
  const agents = agentsProp ?? internalAgents;

  const activeAgentForWorkspace = useMemo(
    () => agents.find((a) => a.id === selectedAgentId) || agents[0] || null,
    [agents, selectedAgentId]
  );
  const effectiveAgentWorkspaceId = useMemo(
    () => resolveAgentDefaultWorkspaceId(activeAgentForWorkspace, workspaces ?? [], workspaceId ?? null),
    [activeAgentForWorkspace, workspaces, workspaceId]
  );

  const [internalViewMode, setInternalViewMode] = useState<AgentViewMode>(controlledViewMode ?? initialMode);
  const [internalHubTab, setInternalHubTab] = useState<AgentsHubTab>(hubTab ?? 'agents');
  useEffect(() => {
    if (controlledViewMode !== undefined) {
      setInternalViewMode(controlledViewMode);
    }
  }, [controlledViewMode]);
  useEffect(() => {
    if (hubTab !== undefined) {
      setInternalHubTab(hubTab);
    }
  }, [hubTab]);
  const viewMode = internalViewMode;
  const activeHubTab = hubTab ?? internalHubTab;
  const handleHubTabChange = useCallback(
    (nextTab: AgentsHubTab) => {
      setInternalHubTab(nextTab);
      onHubTabChange?.(nextTab);
    },
    [onHubTabChange],
  );
  const [isEvalOpen, setIsEvalOpen] = useState(false);
  const [isBundleOpen, setIsBundleOpen] = useState(false);
  const [memoryInitialView, setMemoryInitialView] = useState<
    'notes' | 'soul' | 'topics' | 'packs' | 'learned' | undefined
  >(undefined);

  const setViewMode = useCallback(
    (mode: AgentViewMode) => {
      setInternalViewMode(mode);
      onViewModeChange?.(mode);
    },
    [onViewModeChange]
  );

  const [lastSettingsTab, setLastSettingsTab] = useState<
    'settings' | 'memory' | 'skills' | 'playbooks' | 'audit'
  >('settings');
  const [lastAutomationSubTab, setLastAutomationSubTab] = useState<'playbooks' | 'audit'>('playbooks');
  const [groupRooms, setGroupRooms] = useState<AgentGroupRoom[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [isGroupModalOpen, setIsGroupModalOpen] = useState(false);
  const [editingGroupRoom, setEditingGroupRoom] = useState<AgentGroupRoom | null>(null);
  const [loading, setLoading] = useState<boolean>(() => !(agentsProp && agentsProp.length > 0));
  const [error, setError] = useState<string | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);
  const [liveRunningCount, setLiveRunningCount] = useState<number>(0);

  // Active agent state
  const [profile, setProfile] = useState<FullAgentProfile | null>(null);
  const [mind, setMind] = useState<AgentMindSnapshot | null>(null);
  const [starters, setStarters] = useState<StarterSummary[]>([]);

  // Memory tab state
  const [memoryTarget, setMemoryTarget] = useState<MemoryTarget>('memory');
  const [lastDeletedEntry, setLastDeletedEntry] = useState<{ target: MemoryTarget; index: number; text: string } | null>(null);
  const [memorySaving, setMemorySaving] = useState<boolean>(false);

  // Skills tab state
  const [selectedSkillId, setSelectedSkillId] = useState<string | null>(null);
  const [skillDocument, setSkillDocument] = useState<LearnedSkillDocument | null>(null);
  const [skillLoading, setSkillLoading] = useState<boolean>(false);
  const [skillSaving, setSkillSaving] = useState<boolean>(false);

  // Starters tab state
  const [installingStarterId, setInstallingStarterId] = useState<string | null>(null);

  // Settings tab state
  const [settingsDraft, setSettingsDraft] = useState<{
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
  }>({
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
  });
  const [settingsDirty, setSettingsDirty] = useState<boolean>(false);
  const [internalCreatingAgent, setInternalCreatingAgent] = useState(false);
  const [createRequest, setCreateRequest] = useState<{
    mode: 'gallery' | 'ai' | 'custom';
    draft: CustomizeTemplatePayload | null;
  } | null>(null);
  const isCreating = Boolean(agentEditorOpen) || internalCreatingAgent;

  const [inspectorOpen, setInspectorOpenState] = useState<boolean>(readInitialInspectorOpen);
  const [narrowInspectorOpen, setNarrowInspectorOpen] = useState<boolean>(false);
  const [inspectorTab, setInspectorTab] = useState<AgentControlPanelTab>('items');
  const [inspectedEntry, setInspectedEntry] = useState<InspectedAgentEntry | null>(null);
  const [itemsFilterRequest, setItemsFilterRequest] = useState<{
    filter: ItemsFilterTab;
    seq: number;
  } | null>(null);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1366
  );
  const [needsYouCount, setNeedsYouCount] = useState<number>(0);
  const [sensitiveApprovalCount, setSensitiveApprovalCount] = useState<number>(0);
  const [sensitiveModules, setSensitiveModules] = useState<string[]>([]);
  const [pendingSuggestionsCount, setPendingSuggestionsCount] = useState<number>(0);

  const setInspectorOpen = useCallback((next: boolean) => {
    setInspectorOpenState(next);
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(INSPECTOR_STORAGE_KEY, String(next));
      } catch (err) {
        console.warn('[AgentsView] Failed to persist inspector preference:', err);
      }
      window.dispatchEvent(
        new CustomEvent('kite:agent-inspector-toggled', { detail: { open: next } })
      );
    }
  }, []);

  useEffect(() => {
    if (viewMode === 'items' || viewMode === 'suggestions') {
      setInspectorTab(viewMode);
      setViewMode('chats');
      if (typeof window !== 'undefined' && window.innerWidth < INSPECTOR_DESKTOP_MIN_WIDTH) {
        setNarrowInspectorOpen(true);
      } else {
        setInspectorOpen(true);
      }
    }
  }, [setInspectorOpen, setViewMode, viewMode]);

  const showNotification = useCallback((message: string) => {
    setSuccessNotice(message);
    setTimeout(() => {
      setSuccessNotice((current) => (current === message ? null : current));
    }, 3500);
  }, []);

  const onSelectAgentRef = useRef(onSelectAgent);
  onSelectAgentRef.current = onSelectAgent;

  const selectedAgentIdRef = useRef(selectedAgentId);
  selectedAgentIdRef.current = selectedAgentId;
  const loadedAgentDataRef = useRef<string | null>(null);
  const startersLoadedRef = useRef(false);

  const fetchStarters = useCallback(async (force: boolean = false) => {
    if (!force && startersLoadedRef.current) return;
    startersLoadedRef.current = true;
    try {
      const startersList = await invokeCommand<StarterSummary[]>('list_agent_starters', {
        supportedCatalogVersion: 1,
      }).catch(() => []);
      setStarters(startersList);
    } catch {
      startersLoadedRef.current = false;
    }
  }, []);

  // 1. Load initial agent roster without blocking on non-chat starter catalogs
  const fetchAgents = useCallback(async () => {
    if (agentsProp && agentsProp.length > 0) {
      setLoading(false);
    } else if (!agentsProp) {
      setLoading(true);
    }
    setError(null);
    try {
      const roster = agentsProp
        ? agentsProp
        : await invokeCommand<AgentProfile[]>('list_agent_profiles');
      if (!agentsProp) {
        setInternalAgents(roster);
      }

      if (roster.length > 0) {
        const currentSelected = selectedAgentIdRef.current;
        const targetId =
          currentSelected && roster.some((a) => a.id === currentSelected)
            ? currentSelected
            : roster[0].id;
        if (targetId !== currentSelected) {
          onSelectAgentRef.current(targetId);
        }
      }
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to load agents roster:', err);
      setError(err instanceof Error ? err.message : translate(agentShellHubMessages, 'rosterLoadError'));
    } finally {
      setLoading(false);
    }
  }, [agentsProp]);

  useEffect(() => {
    void fetchAgents();
  }, [fetchAgents]);

  useEffect(() => {
    const openCreate = () => setInternalCreatingAgent(true);
    window.addEventListener('studio-new-agent', openCreate);
    return () => window.removeEventListener('studio-new-agent', openCreate);
  }, []);

  useEffect(() => {
    setInternalCreatingAgent(false);
  }, [selectedAgentId]);

  // 2. Load selected agent profile and mind
  const loadAgentData = useCallback(async (agentId: string) => {
    setError(null);
    try {
      const [fullProf, mindSnap] = await Promise.all([
        invokeCommand<FullAgentProfile>('load_agent_profile', { agentId }).catch(() => null),
        invokeCommand<AgentMindSnapshot>('load_agent_mind', { agentId }),
      ]);

      if (fullProf) {
        setProfile(fullProf);
        setSettingsDraft({
          name: fullProf.name || '',
          purpose: fullProf.brief || fullProf.purpose || '',
          engine: fullProf.engine || 'antigravity',
          memoryBudget: fullProf.memoryBudget || 2200,
          reflectionMode: fullProf.reflectionMode || 'ask',
          allowAgentScheduling: fullProf.allowAgentScheduling ?? true,
          allowAgentMessaging: fullProf.allowAgentMessaging ?? true,
          proactivePosture: fullProf.proactivePosture ?? 'on_demand',
          syncStarterRoutines: false,
          defaultMode: fullProf.defaultMode || null,
          defaultPlan: Boolean(fullProf.defaultPlan),
          defaultModel: fullProf.defaultModel || null,
          defaultProviderOptions: fullProf.defaultProviderOptions ?? [],
          placeDisplayNames: fullProf.placeDisplayNames ?? [],
          disabledPluginIds: fullProf.disabledPluginIds ?? [],
          toolPolicies: fullProf.toolPolicies ?? {},
          maxTurnsPerRun: fullProf.maxTurnsPerRun ?? null,
          maxDurationSecs: fullProf.maxDurationSecs ?? null,
          failoverEngines: fullProf.failoverEngines ?? [],
          sensitivePathRules: fullProf.sensitivePathRules ?? [],
          avatar: fullProf.avatar || null,
        });
        setSettingsDirty(false);
      }
      setMind(mindSnap);
      setSelectedSkillId(null);
      setSkillDocument(null);
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to load agent mind/profile:', err);
      loadedAgentDataRef.current = null;
      setError(err instanceof Error ? err.message : translate(agentShellHubMessages, 'memoryLoadError'));
    }
  }, []);

  const activeAgentId = (agents.find((a) => a.id === selectedAgentId) || agents[0])?.id ?? null;

  useEffect(() => {
    setInspectedEntry(null);
  }, [activeAgentId]);

  useEffect(() => {
    const handleResize = () => {
      const nextWidth = window.innerWidth;
      setViewportWidth(nextWidth);
      if (nextWidth >= INSPECTOR_DESKTOP_MIN_WIDTH) {
        setNarrowInspectorOpen(false);
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    const handleOpenInspector = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          tab?: AgentControlPanelTab;
          filter?: ItemsFilterTab;
          suggestion?: AgentSuggestion;
          item?: AgentWorkItem;
        }>
      ).detail;
      const nextTab: AgentControlPanelTab = detail?.suggestion
        ? 'suggestions'
        : detail?.item
          ? 'items'
          : detail?.tab === 'suggestions' ||
              detail?.tab === 'evolution' ||
              detail?.tab === 'overview' ||
              detail?.tab === 'items'
            ? detail.tab
            : 'items';
      setInspectorTab(nextTab);
      if (detail?.filter) {
        setItemsFilterRequest({ filter: detail.filter, seq: Date.now() });
      }
      if (detail?.suggestion) {
        setInspectedEntry({ kind: 'suggestion', suggestion: detail.suggestion });
      } else if (detail?.item) {
        setInspectedEntry({ kind: 'item', item: detail.item });
      } else {
        setInspectedEntry(null);
      }
      setViewMode('chats');
      if (typeof window !== 'undefined' && window.innerWidth < INSPECTOR_DESKTOP_MIN_WIDTH) {
        setNarrowInspectorOpen(true);
        return;
      }
      setInspectorOpen(true);
    };
    window.addEventListener('kite:open-agent-inspector', handleOpenInspector);
    return () => window.removeEventListener('kite:open-agent-inspector', handleOpenInspector);
  }, [setInspectorOpen, setViewMode]);

  const itemsSeqRef = useRef<number>(0);
  const suggestionsSeqRef = useRef<number>(0);

  const refreshInspectorSummaries = useCallback(async (agentId: string | null) => {
    const itemsSeq = ++itemsSeqRef.current;
    const suggestionsSeq = ++suggestionsSeqRef.current;
    if (!agentId) {
      setNeedsYouCount(0);
      setSensitiveApprovalCount(0);
      setSensitiveModules([]);
      setPendingSuggestionsCount(0);
      return;
    }
    try {
      const [itemsRes, suggestionsRes] = await Promise.all([
        listAgentWorkItems(agentId).catch((err) => {
          console.warn('[AgentsView] Failed to load agent work items summary:', err);
          return null;
        }),
        listAgentSuggestions(agentId, 'pending').catch((err) => {
          console.warn('[AgentsView] Failed to load agent suggestions summary:', err);
          return null;
        }),
      ]);
      if (itemsSeqRef.current === itemsSeq) {
        if (itemsRes && typeof itemsRes === 'object') {
          const now = Date.now();
          const activeNeedsYouItems = Array.isArray(itemsRes.items)
            ? itemsRes.items.filter(
                (item) =>
                  item.status === 'needs_you' &&
                  !(item.snoozeUntilUnixMs != null && item.snoozeUntilUnixMs > now)
              )
            : [];
          if (typeof itemsRes.summary?.needsYouCount === 'number') {
            setNeedsYouCount(itemsRes.summary.needsYouCount);
          } else if (Array.isArray(itemsRes.items)) {
            setNeedsYouCount(activeNeedsYouItems.length);
          } else {
            setNeedsYouCount(0);
          }
          if (typeof itemsRes.summary?.sensitiveApprovalCount === 'number') {
            setSensitiveApprovalCount(itemsRes.summary.sensitiveApprovalCount);
          } else {
            setSensitiveApprovalCount(
              activeNeedsYouItems.filter((item) => isSensitiveApprovalItem(item)).length
            );
          }
          if (Array.isArray(itemsRes.summary?.sensitiveModules)) {
            setSensitiveModules(itemsRes.summary.sensitiveModules);
          } else {
            setSensitiveModules(
              Array.from(
                new Set(
                  activeNeedsYouItems
                    .flatMap((item) => item.sensitiveModules ?? [])
                    .filter(Boolean)
                )
              )
            );
          }
        } else {
          setNeedsYouCount(0);
          setSensitiveApprovalCount(0);
          setSensitiveModules([]);
        }
      }

      if (suggestionsSeqRef.current === suggestionsSeq) {
        if (suggestionsRes && typeof suggestionsRes === 'object') {
          if (typeof suggestionsRes.pendingCount === 'number') {
            setPendingSuggestionsCount(suggestionsRes.pendingCount);
          } else if (Array.isArray(suggestionsRes.suggestions)) {
            setPendingSuggestionsCount(
              suggestionsRes.suggestions.filter((s) => s.status === 'pending').length
            );
          } else {
            setPendingSuggestionsCount(0);
          }
        } else {
          setPendingSuggestionsCount(0);
        }
      }
    } catch (err) {
      console.warn('[AgentsView] Failed to refresh inspector summaries:', err);
    }
  }, []);

  const handleItemsSummaryChange = useCallback((summary: AgentItemsRailSummary) => {
    itemsSeqRef.current += 1;
    setNeedsYouCount(summary.needsYouCount);
    setSensitiveApprovalCount(summary.sensitiveApprovalCount ?? 0);
    setSensitiveModules(summary.sensitiveModules ?? []);
  }, []);

  useEffect(() => {
    void refreshInspectorSummaries(activeAgentId);
  }, [activeAgentId, refreshInspectorSummaries]);

  useEffect(() => {
    if (!activeAgentId) return;
    let cancelled = false;
    const onItemsChanged = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{
          agentId?: string;
          summary?: Partial<AgentItemsRailSummary>;
        }>
      ).detail;
      if (detail?.agentId && detail.agentId !== activeAgentId) return;
      if (typeof detail?.summary?.needsYouCount === 'number') {
        itemsSeqRef.current += 1;
        setNeedsYouCount(detail.summary.needsYouCount);
        if (typeof detail.summary.sensitiveApprovalCount === 'number') {
          setSensitiveApprovalCount(detail.summary.sensitiveApprovalCount);
        }
        if (Array.isArray(detail.summary.sensitiveModules)) {
          setSensitiveModules(detail.summary.sensitiveModules);
        }
      } else {
        void refreshInspectorSummaries(activeAgentId);
      }
    };
    const onSuggestionsChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<{ agentId?: string; pendingCount?: number }>).detail;
      if (detail?.agentId && detail.agentId !== activeAgentId) return;
      if (typeof detail?.pendingCount === 'number') {
        suggestionsSeqRef.current += 1;
        setPendingSuggestionsCount(detail.pendingCount);
      } else {
        void refreshInspectorSummaries(activeAgentId);
      }
    };
    const onTurnSettled = (ev: Event) => {
      const detail = (ev as CustomEvent<{ agentId?: string; profileId?: string }>).detail;
      const target = detail?.agentId || detail?.profileId;
      if (target && target !== activeAgentId) return;
      void refreshInspectorSummaries(activeAgentId);
      if (loadedAgentDataRef.current === activeAgentId) {
        void invokeCommand<AgentMindSnapshot>('load_agent_mind', { agentId: activeAgentId })
          .then((mindSnap) => {
            if (!cancelled && selectedAgentIdRef.current === activeAgentId && mindSnap) {
              setMind(mindSnap);
            }
          })
          .catch((err) => {
            console.warn('[AgentsView] Failed to refresh agent mind after turn settled:', err);
          });
      }
    };
    const onWindowFocus = () => {
      void refreshInspectorSummaries(activeAgentId);
    };
    window.addEventListener('kite:agent-items-changed', onItemsChanged);
    window.addEventListener('kite:agent-suggestions-changed', onSuggestionsChanged);
    window.addEventListener('kite:agent-turn-settled', onTurnSettled);
    window.addEventListener('focus', onWindowFocus);
    return () => {
      cancelled = true;
      window.removeEventListener('kite:agent-items-changed', onItemsChanged);
      window.removeEventListener('kite:agent-suggestions-changed', onSuggestionsChanged);
      window.removeEventListener('kite:agent-turn-settled', onTurnSettled);
      window.removeEventListener('focus', onWindowFocus);
    };
  }, [activeAgentId, refreshInspectorSummaries]);

  useEffect(() => {
    if (!selectedAgentId) return;
    const needsOverviewData =
      viewMode === 'chats' &&
      inspectorOpen &&
      viewportWidth >= INSPECTOR_DESKTOP_MIN_WIDTH &&
      inspectorTab === 'overview';
    if (viewMode === 'chats' && !isCreating && !isBundleOpen && !isEvalOpen && !needsOverviewData) return;
    if (loadedAgentDataRef.current === selectedAgentId) return;
    loadedAgentDataRef.current = selectedAgentId;
    void loadAgentData(selectedAgentId);
  }, [
    selectedAgentId,
    viewMode,
    isCreating,
    isBundleOpen,
    isEvalOpen,
    inspectorOpen,
    viewportWidth,
    inspectorTab,
    loadAgentData,
  ]);

  useEffect(() => {
    if (viewMode === 'skills' || viewMode === 'starters' || isBundleOpen) {
      void fetchStarters();
    }
  }, [viewMode, isBundleOpen, fetchStarters]);

  useEffect(() => {
    const openMode = (event: Event) => {
      const detail = (
        event as CustomEvent<{ viewMode?: AgentViewMode; createGroup?: boolean; groupId?: string }>
      ).detail;
      if (detail?.viewMode) {
        if (detail.viewMode === 'items' || detail.viewMode === 'suggestions') {
          setInspectorTab(detail.viewMode);
          setViewMode('chats');
          if (typeof window !== 'undefined' && window.innerWidth < INSPECTOR_DESKTOP_MIN_WIDTH) {
            setNarrowInspectorOpen(true);
          } else {
            setInspectorOpen(true);
          }
        } else {
          setViewMode(detail.viewMode);
          if (detail.viewMode === 'playbooks' || detail.viewMode === 'audit') {
            setLastAutomationSubTab(detail.viewMode);
          }
        }
      }
      if (detail?.groupId) {
        setSelectedGroupId(detail.groupId);
      }
      if (detail?.createGroup) {
        setEditingGroupRoom(null);
        setIsGroupModalOpen(true);
      }
    };
    window.addEventListener('studio-open-agent-mode', openMode);
    return () => window.removeEventListener('studio-open-agent-mode', openMode);
  }, [setInspectorOpen, setViewMode]);

  useEffect(() => {
    if (viewMode !== 'groups') return;
    let active = true;
    listAgentGroups()
      .then((rooms) => {
        if (!active || !Array.isArray(rooms)) return;
        setGroupRooms(rooms);
        setSelectedGroupId((prev) => (prev && rooms.some((r) => r.id === prev) ? prev : rooms[0]?.id ?? null));
      })
      .catch((err) => {
        console.warn('[AgentsView] Failed to load group rooms:', err);
      });
    return () => {
      active = false;
    };
  }, [viewMode]);

  const handleStartSuggestionInChat = useCallback(
    async (suggestion: AgentSuggestion) => {
      const targetAgentId = suggestion.agentId || selectedAgentId;
      const promptText = (suggestion.ask || suggestion.title || '').trim();
      setPendingSuggestionsCount((prev) => Math.max(0, prev - 1));
      setViewMode('chats');
      if (!targetAgentId || !promptText) return;
      try {
        const suggestionAgent = agents.find((a) => a.id === targetAgentId) ?? null;
        const resolvedSuggestionWs = resolveAgentDefaultWorkspaceId(
          suggestionAgent,
          workspaces ?? [],
          workspaceId ?? null
        );
        const created = await invokeCommand<{ id?: string; thread?: { id?: string } }>('create_agent_chat', {
          agentId: targetAgentId,
          workspaceId: suggestion.workspaceId ?? resolvedSuggestionWs ?? null,
          title: suggestion.title.slice(0, 72),
        });
        const nextThreadId = created?.thread?.id || created?.id;
        if (nextThreadId) {
          await invokeCommand('start_agent_chat_turn', {
            threadId: nextThreadId,
            agentId: targetAgentId,
            prompt: promptText,
            attachments: [],
          });
          window.dispatchEvent(
            new CustomEvent('kite:select-thread', {
              detail: { threadId: nextThreadId, agentId: targetAgentId, mode: 'agent' },
            })
          );
        }
      } catch (err) {
        console.warn('[AgentsView] Could not launch suggestion in agent chat:', err);
      }
    },
    [agents, selectedAgentId, setViewMode, workspaceId, workspaces]
  );

  // Poll live running tasks for active agent
  useEffect(() => {
    let isMounted = true;
    const applyRuns = (
      runs: Array<{ agentId?: string; profileId?: string | null; status?: string; needsYou?: boolean }>
    ) => {
      if (!isMounted || !selectedAgentId) return;
      const count = runs.filter(
        (r) =>
          (r.profileId ?? r.agentId) === selectedAgentId &&
          (!r.status || r.status === 'running' || r.status === 'waiting' || r.needsYou)
      ).length;
      setLiveRunningCount((prev) => (prev === count ? prev : count));
    };

    const unsubscribe = subscribeLiveChatRuns(applyRuns, { immediate: true });

    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, [selectedAgentId]);

  // 4. Memory Handlers
  const handleSaveRawMemory = async (draft: string) => {
    const activeRevision = memoryTarget === 'memory' ? mind?.memoryRevision : mind?.userRevision;
    if (!profile || !mind || !activeRevision) return;
    setMemorySaving(true);
    setError(null);
    try {
      const updatedMind = await invokeCommand<AgentMindSnapshot>('write_agent_memory', {
        agentId: profile.id,
        target: memoryTarget,
        text: draft,
        editKind: 'rawBuilderEdit',
        expectedRevision: activeRevision,
        confirmedByBuilder: true,
      });
      setMind(updatedMind);
      showNotification(translate(agentShellHubMessages, 'rawMemorySaved'));
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to save raw memory:', err);
      setError(err instanceof Error ? err.message : translate(agentShellHubMessages, 'rawMemorySaveError'));
    } finally {
      setMemorySaving(false);
    }
  };

  const handleAddMemoryNote = async (text: string) => {
    const activeText = memoryTarget === 'memory' ? mind?.memory : mind?.user;
    const activeRevision = memoryTarget === 'memory' ? mind?.memoryRevision : mind?.userRevision;
    if (!profile || !mind || !activeRevision) return;

    const currentEntries = parseMemoryEntries(activeText || '');
    if (currentEntries.includes(text)) return;

    const nextEntries = [...currentEntries, text];
    const joinedText = nextEntries.join(MEMORY_DELIMITER);

    setMemorySaving(true);
    setError(null);
    try {
      const updatedMind = await invokeCommand<AgentMindSnapshot>('write_agent_memory', {
        agentId: profile.id,
        target: memoryTarget,
        text: joinedText,
        editKind: 'structured',
        expectedRevision: activeRevision,
        confirmedByBuilder: true,
      });
      setMind(updatedMind);
      showNotification(translate(agentShellHubMessages, 'memoryNoteAdded'));
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to add note:', err);
      setError(err instanceof Error ? err.message : translate(agentShellHubMessages, 'memoryNoteAddError'));
    } finally {
      setMemorySaving(false);
    }
  };

  const handleSaveInlineEntry = async (index: number, draft: string) => {
    const activeText = memoryTarget === 'memory' ? mind?.memory : mind?.user;
    const activeRevision = memoryTarget === 'memory' ? mind?.memoryRevision : mind?.userRevision;
    if (!profile || !mind || !activeRevision) return;

    const currentEntries = parseMemoryEntries(activeText || '');
    const trimmed = draft.trim();
    const nextEntries = [...currentEntries];

    if (trimmed.length === 0) {
      nextEntries.splice(index, 1);
    } else {
      nextEntries[index] = trimmed;
    }
    const joinedText = nextEntries.join(MEMORY_DELIMITER);

    setMemorySaving(true);
    setError(null);
    try {
      const updatedMind = await invokeCommand<AgentMindSnapshot>('write_agent_memory', {
        agentId: profile.id,
        target: memoryTarget,
        text: joinedText,
        editKind: 'structured',
        expectedRevision: activeRevision,
        confirmedByBuilder: true,
      });
      setMind(updatedMind);
      showNotification(translate(agentShellHubMessages, 'memoryEntryUpdated'));
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to edit entry:', err);
      setError(err instanceof Error ? err.message : translate(agentShellHubMessages, 'memoryEntryUpdateError'));
    } finally {
      setMemorySaving(false);
    }
  };

  const handleDeleteEntry = async (index: number, text: string) => {
    const activeText = memoryTarget === 'memory' ? mind?.memory : mind?.user;
    const activeRevision = memoryTarget === 'memory' ? mind?.memoryRevision : mind?.userRevision;
    if (!profile || !mind || !activeRevision) return;

    const currentEntries = parseMemoryEntries(activeText || '');
    const nextEntries = [...currentEntries];
    nextEntries.splice(index, 1);
    const joinedText = nextEntries.join(MEMORY_DELIMITER);

    setMemorySaving(true);
    setError(null);
    try {
      const updatedMind = await invokeCommand<AgentMindSnapshot>('write_agent_memory', {
        agentId: profile.id,
        target: memoryTarget,
        text: joinedText,
        editKind: 'structured',
        expectedRevision: activeRevision,
        confirmedByBuilder: true,
      });
      setMind(updatedMind);
      setLastDeletedEntry({ target: memoryTarget, index, text });
      showNotification(translate(agentShellHubMessages, 'memoryEntryRemoved'));
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to delete entry:', err);
      setError(err instanceof Error ? err.message : translate(agentShellHubMessages, 'memoryEntryDeleteError'));
    } finally {
      setMemorySaving(false);
    }
  };

  const handleUndoDeleteEntry = async () => {
    const activeText = memoryTarget === 'memory' ? mind?.memory : mind?.user;
    const activeRevision = memoryTarget === 'memory' ? mind?.memoryRevision : mind?.userRevision;
    if (!lastDeletedEntry || lastDeletedEntry.target !== memoryTarget || !profile || !mind || !activeRevision) return;

    const currentEntries = parseMemoryEntries(activeText || '');
    const nextEntries = [...currentEntries];
    const targetIdx = Math.min(lastDeletedEntry.index, nextEntries.length);
    nextEntries.splice(targetIdx, 0, lastDeletedEntry.text);
    const joinedText = nextEntries.join(MEMORY_DELIMITER);

    setMemorySaving(true);
    setError(null);
    try {
      const updatedMind = await invokeCommand<AgentMindSnapshot>('write_agent_memory', {
        agentId: profile.id,
        target: memoryTarget,
        text: joinedText,
        editKind: 'structured',
        expectedRevision: activeRevision,
        confirmedByBuilder: true,
      });
      setMind(updatedMind);
      setLastDeletedEntry(null);
      showNotification(translate(agentShellHubMessages, 'memoryEntryRestored'));
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to undo delete:', err);
      setError(err instanceof Error ? err.message : translate(agentShellHubMessages, 'memoryEntryRestoreError'));
    } finally {
      setMemorySaving(false);
    }
  };

  // 5. Skills Handlers
  const handleSelectSkill = async (skillId: string) => {
    if (!profile) return;
    setSelectedSkillId(skillId);
    setSkillLoading(true);
    setError(null);
    try {
      const doc = await invokeCommand<LearnedSkillDocument>('load_agent_skill', {
        agentId: profile.id,
        skillId,
      });
      setSkillDocument(doc);
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to load skill document:', err);
      setError(err instanceof Error ? err.message : translate(agentShellHubMessages, 'skillOpenError'));
    } finally {
      setSkillLoading(false);
    }
  };

  const handleSaveSkill = async (source: string) => {
    if (!profile || !skillDocument) return;
    if (source.trim().length === 0) {
      setError(translate(agentShellHubMessages, 'skillEmptyError'));
      return;
    }
    setSkillSaving(true);
    setError(null);
    try {
      const updatedMind = await invokeCommand<AgentMindSnapshot>('write_agent_skill', {
        agentId: profile.id,
        skillId: skillDocument.id,
        source,
        expectedRevision: skillDocument.revision,
        confirmedByBuilder: true,
      });
      setMind(updatedMind);
      await handleSelectSkill(skillDocument.id);
      showNotification(translate(agentShellHubMessages, 'skillSaved', { name: skillDocument.name }));
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to save skill:', err);
      setError(err instanceof Error ? err.message : translate(agentShellHubMessages, 'skillSaveError'));
    } finally {
      setSkillSaving(false);
    }
  };

  const handleDeleteSkill = async () => {
    if (!profile || !skillDocument) return;
    setSkillSaving(true);
    setError(null);
    try {
      const result = await invokeCommand<{ removed: boolean; mind: AgentMindSnapshot }>('remove_agent_skill', {
        agentId: profile.id,
        skillId: skillDocument.id,
        expectedRevision: skillDocument.revision,
        confirmedByBuilder: true,
      });
      setMind(result.mind);
      setSelectedSkillId(null);
      setSkillDocument(null);
      showNotification(translate(agentShellHubMessages, 'skillDeleted', { name: skillDocument.name }));
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to delete skill:', err);
      setError(err instanceof Error ? err.message : translate(agentShellHubMessages, 'skillDeleteError'));
    } finally {
      setSkillSaving(false);
    }
  };

  // 6. Starters Handler
  const handleInstallStarter = async (starterId: string) => {
    if (!profile) return;
    setInstallingStarterId(starterId);
    setError(null);
    try {
      const res = await invokeCommand<{ installed: boolean; mind: AgentMindSnapshot }>('install_agent_starter', {
        agentId: profile.id,
        starterId,
        confirmedByBuilder: true,
      });
      setMind(res.mind);
      showNotification(translate(agentShellHubMessages, 'starterInstalled', { id: starterId }));
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to install starter:', err);
      setError(err instanceof Error ? err.message : translate(agentShellHubMessages, 'starterInstallError'));
    } finally {
      setInstallingStarterId(null);
    }
  };

  // 7. Settings Handlers
  const handleSaveSettings = async () => {
    if (!profile) return;
    setLoading(true);
    setError(null);
    try {
      const updatedProfile = await invokeCommand<AgentProfile>('update_agent_profile', {
        agentId: profile.id,
        name: settingsDraft.name,
        brief: settingsDraft.purpose,
        engine: settingsDraft.engine,
        avatar: settingsDraft.avatar ? (typeof settingsDraft.avatar === 'string' ? settingsDraft.avatar : JSON.stringify(settingsDraft.avatar)) : null,
        memoryBudget: settingsDraft.memoryBudget,
        reflectionMode: settingsDraft.reflectionMode,
        allowAgentScheduling: settingsDraft.allowAgentScheduling,
        allowAgentMessaging: settingsDraft.allowAgentMessaging,
        proactivePosture:
          settingsDraft.proactivePosture ?? profile.proactivePosture ?? 'on_demand',
        syncStarterRoutines: settingsDraft.syncStarterRoutines ?? true,
        defaultMode: settingsDraft.defaultMode,
        defaultPlan: settingsDraft.defaultPlan ? 'true' : 'false',
        defaultModel: settingsDraft.defaultModel,
        defaultProviderOptions: settingsDraft.defaultProviderOptions ?? [],
        placeDisplayNames: settingsDraft.placeDisplayNames ?? [],
        disabledPluginIds: settingsDraft.disabledPluginIds ?? [],
        toolPolicies: settingsDraft.toolPolicies ?? {},
        maxTurnsPerRun: settingsDraft.maxTurnsPerRun ?? null,
        maxDurationSecs: settingsDraft.maxDurationSecs ?? null,
        failoverEngines: settingsDraft.failoverEngines ?? [],
        sensitivePathRules: settingsDraft.sensitivePathRules ?? [],
      });
      if (updatedProfile) {
        setProfile((prev) =>
          prev && prev.id === updatedProfile.id
            ? mergeAgentUpdateIntoFullProfile(prev, updatedProfile)
            : prev,
        );
      }
      if (onAgentUpdated && updatedProfile) {
        onAgentUpdated(updatedProfile);
      } else {
        const updatedRoster = await invokeCommand<AgentProfile[]>('list_agent_profiles');
        setInternalAgents(updatedRoster);
      }
      setSettingsDirty(false);
      void loadAgentData(profile.id);
      window.dispatchEvent(new CustomEvent('kite:routines-changed'));
      showNotification(translate(agentShellHubMessages, 'settingsSaved'));
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to save settings:', err);
      setError(err instanceof Error ? err.message : translate(agentShellHubMessages, 'settingsSaveError'));
    } finally {
      setLoading(false);
    }
  };

  const handleRevertSettings = () => {
    if (!profile) return;
    setSettingsDraft({
      name: profile.name || '',
      purpose: profile.purpose || profile.brief || '',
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
    });
    setSettingsDirty(false);
  };

  const handleSelectTab = (tab: AgentViewMode) => {
    setMemoryInitialView(undefined);
    if (tab === 'items' || tab === 'suggestions') {
      setInspectorTab(tab);
      setViewMode('chats');
      if (typeof window !== 'undefined' && window.innerWidth < INSPECTOR_DESKTOP_MIN_WIDTH) {
        setNarrowInspectorOpen(true);
      } else {
        setInspectorOpen(true);
      }
      return;
    }
    setNarrowInspectorOpen(false);
    setViewMode(tab);
    if (tab === 'playbooks' || tab === 'audit') {
      setLastAutomationSubTab(tab);
    }
    if (
      tab === 'settings' ||
      tab === 'memory' ||
      tab === 'skills' ||
      tab === 'playbooks' ||
      tab === 'audit'
    ) {
      setLastSettingsTab(tab);
    }
  };

  const handleInspectLearnings = useCallback(() => {
    setMemoryInitialView('learned');
    setViewMode('memory');
    setLastSettingsTab('memory');
  }, [setViewMode]);

  const handleToggleSettings = () => {
    setNarrowInspectorOpen(false);
    if (viewMode === 'chats') {
      setViewMode(lastSettingsTab);
    } else {
      setViewMode('chats');
    }
  };

  if (isCreating) {
    return (
      <Suspense fallback={<AgentPaneLoadingFallback />}>
        <AgentCreatePane
          agents={agents}
          workspaces={workspaces}
          workspaceId={workspaceId}
          initialMode={createRequest?.mode ?? 'gallery'}
          initialTemplateDraft={createRequest?.draft ?? null}
          onCancel={() => {
            setCreateRequest(null);
            setInternalCreatingAgent(false);
            if (onCloseAgentEditor) {
              onCloseAgentEditor();
            }
          }}
          onCreated={(agent) => {
            if (onAgentCreated) {
              onAgentCreated(agent);
            } else {
              setInternalAgents((current) => (current.some((item) => item.id === agent.id) ? current : [...current, agent]));
            }
            onSelectAgent(agent.id);
            if (viewMode === 'hub') {
              setViewMode('chats');
            }
            setCreateRequest(null);
            setInternalCreatingAgent(false);
            if (onCloseAgentEditor) {
              onCloseAgentEditor();
            }
            window.dispatchEvent(new CustomEvent('studio-agent-created', { detail: agent }));
          }}
        />
      </Suspense>
    );
  }

  if (viewMode === 'hub') {
    return (
      <Suspense fallback={<AgentPaneLoadingFallback />}>
        <AgentsEnvironmentHub
          agents={agents}
          workspaces={workspaces}
          workspaceId={workspaceId}
          tab={activeHubTab}
          onTabChange={handleHubTabChange}
          onOpenAgentChat={(id) => {
            if (id !== selectedAgentId) {
              onSelectAgent(id);
            }
            setViewMode('chats');
          }}
          onOpenAgentSettings={(id) => {
            if (id !== selectedAgentId) {
              onSelectAgent(id);
            }
            setViewMode('settings');
          }}
          onTogglePinAgent={onTogglePinAgent}
          onDeleteAgent={onDeleteAgent}
          onAgentCreated={(agent) => {
            if (onAgentCreated) {
              onAgentCreated(agent);
            } else {
              setInternalAgents((current) =>
                current.some((item) => item.id === agent.id) ? current : [...current, agent],
              );
            }
            onSelectAgent(agent.id);
          }}
          onCreateCustomAgent={() => {
            setCreateRequest({ mode: 'custom', draft: null });
            setInternalCreatingAgent(true);
          }}
          onCustomizeTemplate={(payload) => {
            setCreateRequest({ mode: 'custom', draft: payload });
            setInternalCreatingAgent(true);
          }}
          onOpenRooms={() => setViewMode('groups')}
          onOpenRoutines={onOpenRoutines}
          onClose={agents.length > 0 ? () => setViewMode('chats') : undefined}
        />
      </Suspense>
    );
  }

  if (viewMode === 'triage') {
    return (
      <Suspense fallback={<AgentPaneLoadingFallback />}>
        <AgentTriageInbox
          agents={agents}
          onBackToChats={() => setViewMode('chats')}
          onOpenThread={(agentId, threadId) => {
            if (agentId && agentId !== selectedAgentId) {
              onSelectAgent(agentId);
            }
            setViewMode('chats');
            window.dispatchEvent(
              new CustomEvent('kite:select-thread', {
                detail: { threadId, agentId, mode: 'agent' },
              }),
            );
          }}
        />
      </Suspense>
    );
  }

  if (loading && agents.length === 0) {
    return (
      <section className="pane agent-pane">
        <div className="agent-detail-state">
          <div className="ui-status-notice" data-tone="loading" role="status">
            <div className="ui-status-notice__copy">
              <strong>{t('openingAgentView')}</strong>
            </div>
          </div>
        </div>
      </section>
    );
  }

  const selectedAgent = agents.find((a) => a.id === selectedAgentId) || agents[0] || null;

  if (!selectedAgent) {
    return (
      <section className="pane empty-roster-surface empty-surface">
        <ThemeHeroFigure variant="hero" />
        <span aria-hidden="true" className="empty-surface__icon">
          <BotIcon size={30} />
        </span>
        <div className="empty-surface__copy">
          <h1>{t('noAgentsYet')}</h1>
          <p>{t('noAgentsDescription')}</p>
        </div>
        <div className="empty-surface__action agent-empty-actions">
          <button
            type="button"
            className="secondary-button"
            onClick={() => {
              setCreateRequest({ mode: 'gallery', draft: null });
              setInternalCreatingAgent(true);
            }}
          >
            <Sparkles size={14} aria-hidden="true" />
            <span>{t('browseTemplates')}</span>
          </button>
          <button
            type="button"
            className="primary-button"
            onClick={() => {
              setCreateRequest({ mode: 'ai', draft: null });
              setInternalCreatingAgent(true);
            }}
          >
            <Plus size={14} aria-hidden="true" />
            <span>{t('newAgent')}</span>
          </button>
        </div>
      </section>
    );
  }

  const memoryNoteCount = mind ? parseMemoryEntries(mind.memory).length + parseMemoryEntries(mind.user).length : 0;
  const skillsCount = mind ? mind.skills.length : 0;
  const currentRunningCount = runningCountProp ?? liveRunningCount;
  const isLlm = isLlmEngine(selectedAgent.engine);
  const isDesktopViewport = viewportWidth >= INSPECTOR_DESKTOP_MIN_WIDTH;
  const inspectorVisible =
    viewMode === 'chats' && (isDesktopViewport ? inspectorOpen : narrowInspectorOpen);

  const handleToggleInspector = () => {
    if (!isDesktopViewport) {
      const nextDrawer = !narrowInspectorOpen;
      if (nextDrawer && (needsYouCount > 0 || sensitiveApprovalCount > 0)) {
        setInspectorTab('items');
        setItemsFilterRequest({ filter: 'needs_you', seq: Date.now() });
      }
      setNarrowInspectorOpen(nextDrawer);
      return;
    }
    const nextOpen = !inspectorOpen;
    if (nextOpen && (needsYouCount > 0 || sensitiveApprovalCount > 0)) {
      setInspectorTab('items');
      setItemsFilterRequest({ filter: 'needs_you', seq: Date.now() });
    }
    setInspectorOpen(nextOpen);
  };

  return (
    <section className="pane agent-pane">
      {/* Dedicated Rooms Header (standalone full-view header) */}
      {viewMode === 'groups' ? (
        <>
          <header className="agent-pane__header agent-pane__header--rooms">
            <span className="agent-rooms-header__icon" aria-hidden="true">
              <MessagesSquare size={16} />
            </span>

            <span className="agent-pane__identity">
              <h1>{t('rooms')}</h1>
            </span>

            <div className="agent-pane__header-actions">
              <button
                type="button"
                className="agent-edit-toggle agent-edit-toggle--active"
                onClick={() => setViewMode('chats')}
                aria-label={t('backToChatAria')}
                aria-pressed={true}
                title={t('backToChatTitle')}
              >
                <X size={13} aria-hidden="true" />
                <span>{t('backToChatAria')}</span>
              </button>
            </div>
          </header>
          <div className="agent-pane__rule" />
        </>
      ) : viewMode === 'chats' && isLlm ? null : (
        <>
          {/* Pane TitleBar Header for Edit modes and Terminal agents */}
          <header className="agent-pane__header">
            <AgentAvatar
              id={selectedAgent.id}
              choice={selectedAgent.avatar}
              size={32}
              state={currentRunningCount > 0 ? 'running' : 'idle'}
            />

            <span className="agent-pane__identity">
              <h1>{profile?.id === selectedAgent.id && profile.name ? profile.name : selectedAgent.name}</h1>
            </span>

            <div className="agent-pane__header-actions">
              {viewMode === 'chats' && (
                <>
                  {currentRunningCount > 0 ? (
                    <span className="running-pill running-pill--live">
                      <i />
                      {t('workingCount', { count: currentRunningCount })}
                    </span>
                  ) : null}

                  <button
                    type="button"
                    className="agent-header-btn"
                    aria-label={t('openAgentRoomsAria')}
                    title={t('openAgentRoomsTitle')}
                    onClick={() => handleSelectTab('groups')}
                  >
                    <MessagesSquare size={13} aria-hidden="true" />
                    <span>{t('rooms')}</span>
                  </button>

                  <button
                    type="button"
                    className={`agent-header-btn${inspectorVisible ? ' agent-header-btn--active' : ''} agent-pane__inspector-toggle`}
                    aria-label={t('toggleInspectorAria')}
                    aria-pressed={inspectorVisible}
                    title={inspectorVisible ? t('hideControlPanelTitle') : t('showControlPanelTitle')}
                    onClick={handleToggleInspector}
                  >
                    <Inbox size={13} aria-hidden="true" />
                    <span>{t('inspectorLabel')}</span>
                    {(needsYouCount > 0 || sensitiveApprovalCount > 0) ? (
                      <span
                        className={`agent-header-btn__count${sensitiveApprovalCount > 0 ? ' agent-header-btn__count--sensitive' : ''}`}
                        data-testid="agent-inspector-approval-count"
                        aria-label={
                          sensitiveApprovalCount > 0
                            ? sensitiveModules.length > 0
                              ? t(
                                  sensitiveApprovalCount === 1
                                    ? 'sensitiveApprovalOneWithModules'
                                    : 'sensitiveApprovalManyWithModules',
                                  { count: sensitiveApprovalCount, modules: sensitiveModules.join(', ') }
                                )
                              : t(
                                  sensitiveApprovalCount === 1
                                    ? 'sensitiveApprovalOne'
                                    : 'sensitiveApprovalMany',
                                  { count: sensitiveApprovalCount }
                                )
                            : t(needsYouCount === 1 ? 'itemsNeedYouOne' : 'itemsNeedYouMany', {
                                count: needsYouCount,
                              })
                        }
                      >
                        <span
                          className={`agent-header-btn__dot${sensitiveApprovalCount > 0 ? ' agent-header-btn__dot--sensitive' : ''}`}
                          aria-hidden="true"
                        />
                        <span>{sensitiveApprovalCount > 0 ? sensitiveApprovalCount : needsYouCount}</span>
                      </span>
                    ) : pendingSuggestionsCount > 0 ? (
                      <span
                        className="agent-header-btn__dot"
                        aria-label={t(
                          pendingSuggestionsCount === 1 ? 'pendingProposalOne' : 'pendingProposalMany',
                          { count: pendingSuggestionsCount }
                        )}
                      />
                    ) : null}
                  </button>
                </>
              )}

              <button
                type="button"
                className="agent-header-btn"
                aria-label={t('openTriageInboxAria')}
                title={t('openTriageInboxTitle')}
                onClick={() => handleSelectTab('triage')}
              >
                <Inbox size={13} aria-hidden="true" />
                <span>{t('triageInboxLabel')}</span>
              </button>

              <button
                type="button"
                className={`agent-edit-toggle${viewMode !== 'chats' ? ' agent-edit-toggle--active' : ''}`}
                onClick={handleToggleSettings}
                aria-label={viewMode === 'chats' ? t('editAgentAria') : t('backToChatAria')}
                aria-pressed={viewMode !== 'chats'}
                title={viewMode === 'chats' ? t('editAgentTitle') : t('backToChatTitle')}
              >
                {viewMode === 'chats' ? (
                  <>
                    <Settings size={13} aria-hidden="true" />
                    <span>{t('configureLabel')}</span>
                  </>
                ) : (
                  <>
                    <X size={13} aria-hidden="true" />
                    <span>{t('backToChatAria')}</span>
                  </>
                )}
              </button>
            </div>
          </header>

          <div className="agent-pane__rule" />
        </>
      )}

      {/* Configuration Modules (4 calm tabs while configuring an agent; hidden in chat & rooms) */}
      {viewMode !== 'chats' && viewMode !== 'groups' && (
        <nav aria-label={t('agentSectionsAria', { name: selectedAgent.name })} className="agent-face-tabs ui-tabs">
          <div className="ui-tabs__list">
            <button
              type="button"
              aria-label={t('agentGeneralAria')}
              className={viewMode === 'settings' ? 'ui-tab ui-tab--selected' : 'ui-tab'}
              onClick={() => handleSelectTab('settings')}
              aria-current={viewMode === 'settings' ? 'page' : undefined}
              title={t('agentGeneralTitle')}
            >
              <SlidersHorizontal size={13} aria-hidden="true" />
              <span className="ui-tab__label" data-label={t('general')}>{t('general')}</span>
            </button>

            <button
              type="button"
              aria-label={memoryNoteCount > 0 ? t('agentMemoryAriaCount', { count: memoryNoteCount }) : t('agentMemoryAria')}
              className={viewMode === 'memory' ? 'ui-tab ui-tab--selected' : 'ui-tab'}
              onClick={() => handleSelectTab('memory')}
              aria-current={viewMode === 'memory' ? 'page' : undefined}
              title={
                memoryNoteCount > 0
                  ? t('agentMemoryTitleCount', { count: memoryNoteCount })
                  : t('agentMemoryTitle')
              }
            >
              <Brain size={13} aria-hidden="true" />
              <span className="ui-tab__label" data-label={t('memory')}>{t('memory')}</span>
              {memoryNoteCount > 0 && <span className="ui-tab__count" data-count="">{memoryNoteCount}</span>}
            </button>

            <button
              type="button"
              aria-label={skillsCount > 0 ? t('agentSkillsAriaCount', { count: skillsCount }) : t('agentSkillsAria')}
              className={viewMode === 'skills' || viewMode === 'starters' ? 'ui-tab ui-tab--selected' : 'ui-tab'}
              onClick={() => {
                handleSelectTab('skills');
                setSelectedSkillId(null);
              }}
              aria-current={viewMode === 'skills' || viewMode === 'starters' ? 'page' : undefined}
              title={
                skillsCount > 0
                  ? t('agentSkillsTitleCount', { count: skillsCount })
                  : t('agentSkillsTitle')
              }
            >
              <Wand2 size={13} aria-hidden="true" />
              <span className="ui-tab__label" data-label={t('skills')}>{t('skills')}</span>
              {skillsCount > 0 && <span className="ui-tab__count" data-count="">{skillsCount}</span>}
            </button>

            <button
              type="button"
              aria-label={t('agentAutomationAria')}
              className={viewMode === 'playbooks' || viewMode === 'audit' ? 'ui-tab ui-tab--selected' : 'ui-tab'}
              onClick={() => handleSelectTab(lastAutomationSubTab)}
              aria-current={viewMode === 'playbooks' || viewMode === 'audit' ? 'page' : undefined}
              title={t('agentAutomationTitle')}
            >
              <ShieldCheck size={13} aria-hidden="true" />
              <span className="ui-tab__label" data-label={t('automation')}>{t('automation')}</span>
            </button>
          </div>
        </nav>
      )}

      {/* Show active Global Emergency Stop banner only when triggered */}
      {viewMode !== 'playbooks' && viewMode !== 'audit' && (
        <EstopErrorBoundary>
          <GlobalEstopControl bannerOnly />
        </EstopErrorBoundary>
      )}

      {/* Content Surfaces */}
      {viewMode === 'chats' && (
        <div className="agent-hub-layout">
          <div className="agent-hub-layout__chat">
            {isLlm ? (
              <AgentChatSurface
                agent={selectedAgent}
                agents={agents}
                workspaceId={effectiveAgentWorkspaceId}
                workspaces={workspaces}
                threadId={selectedThreadId}
                onSelectThread={onSelectAgentThread}
                unifiedHeader={{
                  inspectorVisible,
                  needsYouCount,
                  sensitiveApprovalCount,
                  sensitiveModules,
                  pendingSuggestionsCount,
                  currentRunningCount,
                  onToggleInspector: handleToggleInspector,
                  onToggleEdit: handleToggleSettings,
                  onOpenRooms: () => handleSelectTab('groups'),
                }}
              />
            ) : (
              <Suspense fallback={null}>
                <AgentTerminalPane
                  agentId={selectedAgent.id}
                  agentName={selectedAgent.name}
                  engine={selectedAgent.engine}
                  workspaceId={effectiveAgentWorkspaceId}
                />
              </Suspense>
            )}
          </div>

          {inspectorVisible && (
            <AgentControlPanel
              agent={selectedAgent}
              profile={profile}
              mind={mind}
              workspaces={workspaces}
              activeWorkspaceId={effectiveAgentWorkspaceId}
              activeTab={inspectorTab}
              onTabChange={setInspectorTab}
              needsYouCount={needsYouCount}
              sensitiveApprovalCount={sensitiveApprovalCount}
              sensitiveModules={sensitiveModules}
              pendingSuggestionsCount={pendingSuggestionsCount}
              itemsFilterRequest={itemsFilterRequest}
              isDrawer={!isDesktopViewport}
              onClose={() => {
                setNarrowInspectorOpen(false);
                if (isDesktopViewport) {
                  setInspectorOpen(false);
                }
              }}
              onOpenThread={(tid) =>
                window.dispatchEvent(
                  new CustomEvent('kite:select-thread', { detail: { threadId: tid, mode: 'chat' } })
                )
              }
              onItemsSummaryChange={handleItemsSummaryChange}
              onStartSuggestionInChat={handleStartSuggestionInChat}
              onOpenModule={(module) => handleSelectTab(module)}
              onInspectLearnings={handleInspectLearnings}
              onOpenRoutines={onOpenRoutines}
              onOpenDryRunEval={() => setIsEvalOpen(true)}
              onOpenBundleModal={() => setIsBundleOpen(true)}
              onAgentUpdated={(updated) => {
                setProfile((prev) =>
                  prev && prev.id === updated.id
                    ? mergeAgentUpdateIntoFullProfile(prev, updated)
                    : prev,
                );
                setSettingsDraft((prev) =>
                  profile?.id === updated.id || selectedAgent.id === updated.id
                    ? {
                        ...prev,
                        proactivePosture:
                          updated.proactivePosture ?? prev.proactivePosture ?? 'on_demand',
                      }
                    : prev,
                );
                if (onAgentUpdated) {
                  onAgentUpdated(updated);
                } else {
                  setInternalAgents((current) =>
                    current.map((item) =>
                      item.id === updated.id ? { ...item, ...updated } : item,
                    ),
                  );
                }
              }}
              inspectedEntry={inspectedEntry}
              onSelectEntry={setInspectedEntry}
            />
          )}
        </div>
      )}

      {viewMode === 'memory' && (
        <Suspense fallback={null}>
          <AgentMemoryTab
            agentId={selectedAgent.id}
            agentName={selectedAgent.name}
            workspaceId={effectiveAgentWorkspaceId}
            workspaces={workspaces}
            placeDisplayNames={settingsDraft?.placeDisplayNames ?? selectedAgent.placeDisplayNames ?? []}
            mind={mind}
            initialView={memoryInitialView}
            onOpenThread={(tid) =>
              window.dispatchEvent(
                new CustomEvent('kite:select-thread', { detail: { threadId: tid, mode: 'chat' } })
              )
            }
            memoryTarget={memoryTarget}
            setMemoryTarget={setMemoryTarget}
            memoryBudget={settingsDraft.memoryBudget}
            memorySaving={memorySaving}
            lastDeletedEntry={lastDeletedEntry}
            error={error}
            successMessage={successNotice}
            onSaveRawMemory={handleSaveRawMemory}
            onAddMemoryNote={handleAddMemoryNote}
            onSaveInlineEntry={handleSaveInlineEntry}
            onDeleteEntry={handleDeleteEntry}
            onUndoDeleteEntry={handleUndoDeleteEntry}
          />
        </Suspense>
      )}

      {viewMode === 'skills' && (
        <Suspense fallback={null}>
          <AgentSkillsTab
            agentId={selectedAgent.id}
            agentName={selectedAgent.name}
            workspaceId={effectiveAgentWorkspaceId}
            workspaces={workspaces}
            mind={mind}
            selectedSkillId={selectedSkillId}
            skillDocument={skillDocument}
            skillLoading={skillLoading}
            skillSaving={skillSaving}
            starters={starters}
            onInstallStarter={handleInstallStarter}
            onMindUpdated={setMind}
            onSelectSkill={handleSelectSkill}
            onSaveSkill={handleSaveSkill}
            onDeleteSkill={handleDeleteSkill}
            onClearSelectedSkill={() => {
              setSelectedSkillId(null);
              setSkillDocument(null);
            }}
            onNavigateToStarters={() => handleSelectTab('starters')}
          />
        </Suspense>
      )}

      {viewMode === 'starters' && (
        <Suspense fallback={null}>
          <AgentStartersTab
            agentName={selectedAgent.name}
            mind={mind}
            starters={starters}
            installingStarterId={installingStarterId}
            onInstallStarter={handleInstallStarter}
          />
        </Suspense>
      )}

      {(viewMode === 'playbooks' || viewMode === 'audit') && (
        <div className="agent-mind-bar agent-automation-bar">
          <div
            className="agent-automation-bar__segmented"
            role="tablist"
            aria-label={t('automationSectionsAria')}
          >
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'playbooks'}
              aria-label={t('agentPlaybooksAria')}
              title={t('agentPlaybooksTitle')}
              className={`agent-automation-bar__seg-btn${
                viewMode === 'playbooks' ? ' agent-automation-bar__seg-btn--active' : ''
              }`}
              onClick={() => handleSelectTab('playbooks')}
            >
              <BookOpen size={13} aria-hidden="true" />
              <span>{t('playbooks')}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'audit'}
              aria-label={t('agentAuditAria')}
              title={t('agentAuditTitle')}
              className={`agent-automation-bar__seg-btn${
                viewMode === 'audit' ? ' agent-automation-bar__seg-btn--active' : ''
              }`}
              onClick={() => handleSelectTab('audit')}
            >
              <ShieldCheck size={13} aria-hidden="true" />
              <span>{t('audit')}</span>
            </button>
          </div>
          {onOpenRoutines ? (
            <button
              type="button"
              className="chrome-button agent-automation-bar__routines-btn"
              onClick={onOpenRoutines}
            >
              <Clock size={13} aria-hidden="true" />
              <span>{t('routines')}</span>
            </button>
          ) : null}
        </div>
      )}

      {(viewMode === 'playbooks' || viewMode === 'audit') && (
        <div className="gov-estop-automation-strip">
          <EstopErrorBoundary>
            <GlobalEstopControl compact confirmBeforeActivate />
          </EstopErrorBoundary>
        </div>
      )}

      {viewMode === 'playbooks' && (
        <Suspense fallback={null}>
          <AgentPlaybooksTab
            agentId={selectedAgent.id}
            agents={agents}
            workspaceId={effectiveAgentWorkspaceId}
            onOpenThread={(tid) =>
              window.dispatchEvent(
                new CustomEvent('kite:select-thread', { detail: { threadId: tid, mode: 'chat' } })
              )
            }
          />
        </Suspense>
      )}

      {viewMode === 'audit' && (
        <Suspense fallback={null}>
          <AgentAuditTab
            agentId={selectedAgent.id}
            onOpenThread={(tid) =>
              window.dispatchEvent(
                new CustomEvent('kite:select-thread', { detail: { threadId: tid, mode: 'chat' } })
              )
            }
          />
        </Suspense>
      )}

      {viewMode === 'groups' && (
        <Suspense fallback={null}>
          <div className="agent-rooms-shell">
            <div className="agent-rooms-bar">
              <div className="agent-rooms-bar__list" role="tablist" aria-label={t('agentGroupRoomsAria')}>
                {groupRooms.map((room) => (
                  <button
                    key={room.id}
                    type="button"
                    role="tab"
                    aria-selected={selectedGroupId === room.id}
                    className={`agent-rooms-bar__pill${selectedGroupId === room.id ? ' agent-rooms-bar__pill--active' : ''}`}
                    onClick={() => setSelectedGroupId(room.id)}
                  >
                    {room.name}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="chrome-button agent-rooms-bar__create"
                onClick={() => {
                  setEditingGroupRoom(null);
                  setIsGroupModalOpen(true);
                }}
              >
                {t('newRoomButton')}
              </button>
            </div>

            {(() => {
              const activeRoom =
                groupRooms.find((r) => r.id === selectedGroupId) ?? groupRooms[0] ?? null;
              if (!activeRoom) {
                return (
                  <div className="agent-rooms-empty">
                    <h2>{t('noGroupRoomsTitle')}</h2>
                    <p>{t('noGroupRoomsDescription')}</p>
                    <button
                      type="button"
                      className="primary-button"
                      onClick={() => {
                        setEditingGroupRoom(null);
                        setIsGroupModalOpen(true);
                      }}
                    >
                      {t('createGroupRoomButton')}
                    </button>
                  </div>
                );
              }
              return (
                <AgentGroupChatView
                  room={activeRoom}
                  agents={agents}
                  onRoomUpdated={(updated) => {
                    setGroupRooms((prev) =>
                      prev.map((r) => (r.id === updated.id ? updated : r))
                    );
                    window.dispatchEvent(new CustomEvent('kite:agent-groups-changed'));
                  }}
                  onRoomDeleted={(deletedId) => {
                    setGroupRooms((prev) => {
                      const next = prev.filter((r) => r.id !== deletedId);
                      setSelectedGroupId(next[0]?.id ?? null);
                      return next;
                    });
                    window.dispatchEvent(new CustomEvent('kite:agent-groups-changed'));
                  }}
                  onEditRoom={() => {
                    setEditingGroupRoom(activeRoom);
                    setIsGroupModalOpen(true);
                  }}
                />
              );
            })()}
          </div>
        </Suspense>
      )}

      {isGroupModalOpen && (
        <Suspense fallback={null}>
          <AgentGroupCreateModal
            isOpen={isGroupModalOpen}
            agents={agents}
            workspaceId={effectiveAgentWorkspaceId}
            initialRoom={editingGroupRoom}
            onClose={() => {
              setIsGroupModalOpen(false);
              setEditingGroupRoom(null);
            }}
            onSaved={(saved) => {
              setGroupRooms((prev) => {
                const exists = prev.some((r) => r.id === saved.id);
                return exists
                  ? prev.map((r) => (r.id === saved.id ? saved : r))
                  : [saved, ...prev];
              });
              setSelectedGroupId(saved.id);
              setIsGroupModalOpen(false);
              setEditingGroupRoom(null);
              window.dispatchEvent(new CustomEvent('kite:agent-groups-changed'));
            }}
          />
        </Suspense>
      )}

      {viewMode === 'settings' && (
        <Suspense
          fallback={
            <div className="agent-detail-state">
              <div className="ui-status-notice" data-tone="loading" role="status">
                {t('loadingAgentSettings')}
              </div>
            </div>
          }
        >
          <AgentSettingsTab
            agentId={selectedAgent.id}
            settingsDraft={settingsDraft}
            setSettingsDraft={setSettingsDraft}
            settingsDirty={settingsDirty}
            setSettingsDirty={setSettingsDirty}
            workspaces={workspaces}
            error={error}
            successMessage={successNotice}
            onSaveSettings={handleSaveSettings}
            onRevertSettings={handleRevertSettings}
            onOpenRoutines={onOpenRoutines}
            onOpenDryRunEval={() => setIsEvalOpen(true)}
            onOpenBundleModal={() => setIsBundleOpen(true)}
          />
        </Suspense>
      )}

      {(viewMode !== 'chats' || isEvalOpen) && (
        <Suspense fallback={null}>
          <AgentEvalDrawer
            isOpen={isEvalOpen}
            agentId={selectedAgent.id}
            agentName={selectedAgent.name}
            onClose={() => setIsEvalOpen(false)}
          />
        </Suspense>
      )}

      {(viewMode !== 'chats' || isBundleOpen) && (
        <Suspense fallback={null}>
          <AgentBundleModal
            isOpen={isBundleOpen}
            agentId={selectedAgent.id}
            agentName={selectedAgent.name}
            onClose={() => setIsBundleOpen(false)}
            onImported={() => {
              window.dispatchEvent(new CustomEvent('kite:agents-changed'));
              loadedAgentDataRef.current = null;
              startersLoadedRef.current = false;
              void fetchAgents();
              void fetchStarters(true);
              if (selectedAgentId) {
                loadedAgentDataRef.current = selectedAgentId;
                void loadAgentData(selectedAgentId);
              }
            }}
          />
        </Suspense>
      )}
    </section>
  );
};

export const AgentsView = React.memo(AgentsViewInner);
