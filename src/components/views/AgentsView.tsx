import React, { Suspense, lazy, useState, useEffect, useCallback, useRef } from 'react';
import {
  BookOpen,
  Brain,
  ListChecks,
  MessagesSquare,
  PanelRight,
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
import { listAgentGroups, type AgentGroupRoom } from '../../lib/ipc/agentGroups';
import { listAgentWorkItems } from '../../lib/ipc/agentItems';
import { listAgentSuggestions, type AgentSuggestion } from '../../lib/ipc/agentSuggestions';
import { subscribeLiveChatRuns } from '../../lib/liveChatRunsStore';
import type { AgentProfile, Workspace } from '../../types';
import { AgentAvatar } from '../AgentAvatar';
import { ThemeHeroFigure } from '../theme/ThemeHeroFigure';
import { ChatView } from './ChatView';
import {
  AgentControlPanel,
  type AgentControlPanelTab,
} from './agents/AgentControlPanel';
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
const AgentItemsPanel = lazy(() =>
  import('./agents/AgentItemsPanel').then((m) => ({ default: m.AgentItemsPanel })),
);
const AgentSuggestionsPanel = lazy(() =>
  import('./agents/AgentSuggestionsPanel').then((m) => ({ default: m.AgentSuggestionsPanel })),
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
import type { AgentsHubTab } from './agents/AgentsEnvironmentHub';
import type { CustomizeTemplatePayload } from './agents/AgentTemplatesGallery';
import {
  getEngineDisplayName as getCanonicalEngineDisplayName,
  supportsAgentChat,
} from './agents/engineMetadata';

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
const INSPECTOR_DEFAULT_MIN_WIDTH = 1180;

function readInitialInspectorOpen(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const saved = window.localStorage.getItem(INSPECTOR_STORAGE_KEY);
    if (saved === 'true') return true;
    if (saved === 'false') return false;
  } catch (err) {
    console.warn('[AgentsView] Failed to read inspector preference from localStorage:', err);
  }
  return window.innerWidth >= INSPECTOR_DEFAULT_MIN_WIDTH;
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
}

export const AgentChatSurface: React.FC<AgentChatSurfaceProps> = ({
  agent,
  agents,
  workspaceId,
  workspaces,
  threadId,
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
    />
  );
};

export type AgentViewMode =
  | 'chats'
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
  const [internalAgents, setInternalAgents] = useState<AgentProfile[]>([]);
  const agents = agentsProp ?? internalAgents;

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

  const setViewMode = useCallback(
    (mode: AgentViewMode) => {
      setInternalViewMode(mode);
      onViewModeChange?.(mode);
    },
    [onViewModeChange]
  );

  const [lastSettingsTab, setLastSettingsTab] = useState<
    'settings' | 'memory' | 'skills' | 'playbooks' | 'audit' | 'items' | 'suggestions' | 'groups'
  >('settings');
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
    avatar?: any;
  }>({
    name: '',
    purpose: '',
    engine: 'antigravity',
    memoryBudget: 2200,
    reflectionMode: 'ask',
    allowAgentScheduling: true,
    allowAgentMessaging: true,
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
    avatar: null,
  });
  const [settingsDirty, setSettingsDirty] = useState<boolean>(false);
  const [internalCreatingAgent, setInternalCreatingAgent] = useState(false);
  const [createRequest, setCreateRequest] = useState<{
    mode: 'gallery' | 'custom';
    draft: CustomizeTemplatePayload | null;
  } | null>(null);
  const isCreating = Boolean(agentEditorOpen) || internalCreatingAgent;

  const [inspectorOpen, setInspectorOpenState] = useState<boolean>(readInitialInspectorOpen);
  const [inspectorTab, setInspectorTab] = useState<AgentControlPanelTab>('items');
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1366
  );
  const [needsYouCount, setNeedsYouCount] = useState<number>(0);
  const [pendingSuggestionsCount, setPendingSuggestionsCount] = useState<number>(0);

  const setInspectorOpen = useCallback((next: boolean) => {
    setInspectorOpenState(next);
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(INSPECTOR_STORAGE_KEY, String(next));
      } catch (err) {
        console.warn('[AgentsView] Failed to persist inspector preference:', err);
      }
    }
  }, []);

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
      setError(err instanceof Error ? err.message : 'Failed to connect to agent roster');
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
      setError(err instanceof Error ? err.message : 'Failed to load agent memory');
    }
  }, []);

  const activeAgentId = (agents.find((a) => a.id === selectedAgentId) || agents[0])?.id ?? null;

  useEffect(() => {
    const handleResize = () => {
      setViewportWidth(window.innerWidth);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    const handleOpenInspector = (event: Event) => {
      const detail = (event as CustomEvent<{ tab?: AgentControlPanelTab }>).detail;
      const nextTab: AgentControlPanelTab =
        detail?.tab === 'suggestions' || detail?.tab === 'overview' || detail?.tab === 'items'
          ? detail.tab
          : 'items';
      setInspectorTab(nextTab);
      if (typeof window !== 'undefined' && window.innerWidth < INSPECTOR_DESKTOP_MIN_WIDTH) {
        setViewMode(
          nextTab === 'suggestions' ? 'suggestions' : nextTab === 'overview' ? 'settings' : 'items'
        );
        return;
      }
      setViewMode('chats');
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
          if (typeof itemsRes.summary?.needsYouCount === 'number') {
            setNeedsYouCount(itemsRes.summary.needsYouCount);
          } else if (Array.isArray(itemsRes.items)) {
            const now = Date.now();
            setNeedsYouCount(
              itemsRes.items.filter(
                (item) =>
                  item.status === 'needs_you' &&
                  !(item.snoozeUntilUnixMs != null && item.snoozeUntilUnixMs > now)
              ).length
            );
          } else {
            setNeedsYouCount(0);
          }
        } else {
          setNeedsYouCount(0);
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

  const handleItemsSummaryChange = useCallback((summary: { needsYouCount: number }) => {
    itemsSeqRef.current += 1;
    setNeedsYouCount(summary.needsYouCount);
  }, []);

  useEffect(() => {
    void refreshInspectorSummaries(activeAgentId);
  }, [activeAgentId, refreshInspectorSummaries]);

  useEffect(() => {
    if (!activeAgentId) return;
    let cancelled = false;
    const onItemsChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<{ agentId?: string; summary?: { needsYouCount?: number } }>).detail;
      if (detail?.agentId && detail.agentId !== activeAgentId) return;
      if (typeof detail?.summary?.needsYouCount === 'number') {
        itemsSeqRef.current += 1;
        setNeedsYouCount(detail.summary.needsYouCount);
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
        setViewMode(detail.viewMode);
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
  }, [setViewMode]);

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
        const created = await invokeCommand<{ id?: string; thread?: { id?: string } }>('create_agent_chat', {
          agentId: targetAgentId,
          workspaceId: suggestion.workspaceId ?? workspaceId ?? null,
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
    [selectedAgentId, setViewMode, workspaceId]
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
      showNotification('Raw memory file saved.');
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to save raw memory:', err);
      setError(err instanceof Error ? err.message : 'Failed to save raw memory');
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
      showNotification('Note added to agent memory.');
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to add note:', err);
      setError(err instanceof Error ? err.message : 'Failed to add note');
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
      showNotification('Memory entry updated.');
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to edit entry:', err);
      setError(err instanceof Error ? err.message : 'Failed to update entry');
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
      showNotification('Memory entry removed.');
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to delete entry:', err);
      setError(err instanceof Error ? err.message : 'Failed to delete entry');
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
      showNotification('Restored deleted entry.');
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to undo delete:', err);
      setError(err instanceof Error ? err.message : 'Failed to restore entry');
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
      setError(err instanceof Error ? err.message : 'Failed to open skill');
    } finally {
      setSkillLoading(false);
    }
  };

  const handleSaveSkill = async (source: string) => {
    if (!profile || !skillDocument) return;
    if (source.trim().length === 0) {
      setError('Skill draft cannot be empty.');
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
      showNotification(`Skill "${skillDocument.name}" saved.`);
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to save skill:', err);
      setError(err instanceof Error ? err.message : 'Failed to save skill');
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
      showNotification(`Skill "${skillDocument.name}" deleted.`);
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to delete skill:', err);
      setError(err instanceof Error ? err.message : 'Failed to delete skill');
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
      showNotification(`Starter "${starterId}" installed successfully.`);
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to install starter:', err);
      setError(err instanceof Error ? err.message : 'Failed to install starter');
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
      });
      if (onAgentUpdated && updatedProfile) {
        onAgentUpdated(updatedProfile);
      } else {
        const updatedRoster = await invokeCommand<AgentProfile[]>('list_agent_profiles');
        setInternalAgents(updatedRoster);
      }
      setSettingsDirty(false);
      showNotification('Agent settings saved.');
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to save settings:', err);
      setError(err instanceof Error ? err.message : 'Failed to save settings');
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
      avatar: profile.avatar || null,
    });
    setSettingsDirty(false);
  };

  const handleSelectTab = (tab: AgentViewMode) => {
    setViewMode(tab);
    if (tab !== 'chats' && tab !== 'starters' && tab !== 'hub') {
      setLastSettingsTab(tab);
    }
  };

  const handleToggleSettings = () => {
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

  if (loading && agents.length === 0) {
    return (
      <section className="pane agent-pane">
        <div className="agent-detail-state">
          <div className="ui-status-notice" data-tone="loading" role="status">
            <div className="ui-status-notice__copy">
              <strong>Opening Agent view…</strong>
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
          <h1>No agents yet</h1>
          <p>
            An agent is a teammate you name — “X content expert”, “Release notes writer”, “Inbox triage” — and hand real work to. It remembers what it learns about your work and writes down the procedures it figures out, so it’s better next month than it is today. Claude Code or Codex is only the engine underneath.
          </p>
        </div>
        <div className="empty-surface__action agent-empty-actions">
          <button
            type="button"
            className="secondary-button"
            onClick={() => {
              handleHubTabChange('templates');
              setViewMode('hub');
            }}
          >
            <Sparkles size={14} aria-hidden="true" />
            <span>Browse Templates</span>
          </button>
          <button
            type="button"
            className="primary-button"
            onClick={() => setInternalCreatingAgent(true)}
          >
            <Plus size={14} aria-hidden="true" />
            <span>New Agent</span>
          </button>
        </div>
      </section>
    );
  }

  const memoryNoteCount = mind ? parseMemoryEntries(mind.memory).length + parseMemoryEntries(mind.user).length : 0;
  const skillsCount = mind ? mind.skills.length : 0;
  const currentRunningCount = runningCountProp ?? liveRunningCount;
  const isLlm = isLlmEngine(selectedAgent.engine);
  const inspectorVisible =
    viewMode === 'chats' && inspectorOpen && viewportWidth >= INSPECTOR_DESKTOP_MIN_WIDTH;

  const handleToggleInspector = () => {
    if (viewportWidth < INSPECTOR_DESKTOP_MIN_WIDTH) {
      setViewMode(
        inspectorTab === 'suggestions' ? 'suggestions' : inspectorTab === 'overview' ? 'settings' : 'items'
      );
      return;
    }
    setInspectorOpen(!inspectorOpen);
  };

  return (
    <section className="pane agent-pane">
      {/* Pane TitleBar Header */}
      <header className="agent-pane__header">
        <AgentAvatar
          id={selectedAgent.id}
          choice={selectedAgent.avatar}
          size={28}
          state={currentRunningCount > 0 ? 'running' : 'idle'}
        />

        <span className="agent-pane__identity">
          <h1>{profile?.id === selectedAgent.id && profile.name ? profile.name : selectedAgent.name}</h1>
          <small>
            Powered by {getEngineDisplayName(selectedAgent.engine)}
          </small>
        </span>

        <div className="agent-pane__header-actions">
          {viewMode === 'chats' && (
            <>
              <span className={`running-pill${currentRunningCount > 0 ? ' running-pill--live' : ''}`}>
                <i />
                {currentRunningCount} working
              </span>

              <button
                type="button"
                className="agent-header-btn"
                aria-label="Open agent rooms"
                title="Open multi-agent group conversation rooms"
                onClick={() => handleSelectTab('groups')}
              >
                <MessagesSquare size={13} aria-hidden="true" />
                <span>Rooms</span>
              </button>

              <button
                type="button"
                className={`agent-header-btn${inspectorVisible ? ' agent-header-btn--active' : ''}`}
                aria-label="Toggle agent inspector"
                aria-pressed={inspectorVisible}
                title={inspectorVisible ? 'Hide agent control panel' : 'Show agent control panel'}
                onClick={handleToggleInspector}
              >
                <PanelRight size={13} aria-hidden="true" />
                <span>Inspector</span>
                {needsYouCount > 0 && (
                  <span
                    className="agent-header-btn__dot"
                    aria-label={`${needsYouCount} items need you`}
                  />
                )}
              </button>
            </>
          )}

          <button
            type="button"
            className={`agent-edit-toggle${viewMode !== 'chats' ? ' agent-edit-toggle--active' : ''}`}
            onClick={handleToggleSettings}
            aria-label={viewMode === 'chats' ? 'Edit agent' : 'Back to chat'}
            aria-pressed={viewMode !== 'chats'}
            title={
              viewMode === 'chats'
                ? 'Edit settings, skills, memory, playbooks, and audit'
                : 'Return to agent chats'
            }
          >
            {viewMode === 'chats' ? (
              <>
                <Settings size={13} aria-hidden="true" />
                <span>Edit</span>
              </>
            ) : (
              <>
                <X size={13} aria-hidden="true" />
                <span>Back to chat</span>
              </>
            )}
          </button>
        </div>
      </header>

      <div className="agent-pane__rule" />

      {/* Configuration Modules (visible only while editing the agent) */}
      {viewMode !== 'chats' && (
        <nav aria-label={`${selectedAgent.name} sections`} className="agent-face-tabs ui-tabs">
          <div className="ui-tabs__list">
            <button
              type="button"
              aria-label="Agent Settings"
              className={viewMode === 'settings' ? 'ui-tab ui-tab--selected' : 'ui-tab'}
              onClick={() => handleSelectTab('settings')}
              aria-current={viewMode === 'settings' ? 'page' : undefined}
              title="Name, face, engine, brief, and the defaults new chats inherit"
            >
              <SlidersHorizontal size={13} aria-hidden="true" />
              <span className="ui-tab__label" data-label="Settings">Settings</span>
            </button>

            <button
              type="button"
              aria-label={skillsCount > 0 ? `Agent Skills, ${skillsCount}` : 'Agent Skills'}
              className={viewMode === 'skills' || viewMode === 'starters' ? 'ui-tab ui-tab--selected' : 'ui-tab'}
              onClick={() => {
                handleSelectTab('skills');
                setSelectedSkillId(null);
              }}
              aria-current={viewMode === 'skills' || viewMode === 'starters' ? 'page' : undefined}
              title={
                skillsCount > 0
                  ? `Procedures this agent wrote for itself — ${skillsCount}`
                  : 'Procedures this agent wrote for itself'
              }
            >
              <Wand2 size={13} aria-hidden="true" />
              <span className="ui-tab__label" data-label="Skills">Skills</span>
              {skillsCount > 0 && <span className="ui-tab__count" data-count="">{skillsCount}</span>}
            </button>

            <button
              type="button"
              aria-label={memoryNoteCount > 0 ? `Agent Memory, ${memoryNoteCount}` : 'Agent Memory'}
              className={viewMode === 'memory' ? 'ui-tab ui-tab--selected' : 'ui-tab'}
              onClick={() => handleSelectTab('memory')}
              aria-current={viewMode === 'memory' ? 'page' : undefined}
              title={
                memoryNoteCount > 0
                  ? `What this agent knows between chats — ${memoryNoteCount}`
                  : 'What this agent knows between chats'
              }
            >
              <Brain size={13} aria-hidden="true" />
              <span className="ui-tab__label" data-label="Memory">Memory</span>
              {memoryNoteCount > 0 && <span className="ui-tab__count" data-count="">{memoryNoteCount}</span>}
            </button>

            <button
              type="button"
              aria-label="Agent Playbooks"
              className={viewMode === 'playbooks' ? 'ui-tab ui-tab--selected' : 'ui-tab'}
              onClick={() => handleSelectTab('playbooks')}
              aria-current={viewMode === 'playbooks' ? 'page' : undefined}
              title="Multi-agent specialist Playbooks & handoff pipelines"
            >
              <BookOpen size={13} aria-hidden="true" />
              <span className="ui-tab__label" data-label="Playbooks">Playbooks</span>
            </button>

            <button
              type="button"
              aria-label="Agent Audit"
              className={viewMode === 'audit' ? 'ui-tab ui-tab--selected' : 'ui-tab'}
              onClick={() => handleSelectTab('audit')}
              aria-current={viewMode === 'audit' ? 'page' : undefined}
              title="Persistent tool call and policy audit log"
            >
              <ShieldCheck size={13} aria-hidden="true" />
              <span className="ui-tab__label" data-label="Audit">Audit</span>
            </button>

            <button
              type="button"
              aria-label="Agent Items"
              className={viewMode === 'items' ? 'ui-tab ui-tab--selected' : 'ui-tab'}
              onClick={() => handleSelectTab('items')}
              aria-current={viewMode === 'items' ? 'page' : undefined}
              title="Work items and structured Needs You decisions"
            >
              <ListChecks size={13} aria-hidden="true" />
              <span className="ui-tab__label" data-label="Items">Items</span>
            </button>

            <button
              type="button"
              aria-label="Agent Suggestions"
              className={viewMode === 'suggestions' ? 'ui-tab ui-tab--selected' : 'ui-tab'}
              onClick={() => handleSelectTab('suggestions')}
              aria-current={viewMode === 'suggestions' ? 'page' : undefined}
              title="Proactive Look-Around suggestions for this agent"
            >
              <Sparkles size={13} aria-hidden="true" />
              <span className="ui-tab__label" data-label="Suggestions">Suggestions</span>
            </button>

            <button
              type="button"
              aria-label="Agent Rooms"
              className={viewMode === 'groups' ? 'ui-tab ui-tab--selected' : 'ui-tab'}
              onClick={() => handleSelectTab('groups')}
              aria-current={viewMode === 'groups' ? 'page' : undefined}
              title="Persistent multi-agent group conversation rooms"
            >
              <MessagesSquare size={13} aria-hidden="true" />
              <span className="ui-tab__label" data-label="Rooms">Rooms</span>
            </button>
          </div>
        </nav>
      )}

      {/* Content Surfaces */}
      {viewMode === 'chats' && (
        <div className="agent-hub-layout">
          <div className="agent-hub-layout__chat">
            {isLlm ? (
              <AgentChatSurface
                agent={selectedAgent}
                agents={agents}
                workspaceId={workspaceId}
                workspaces={workspaces}
                threadId={selectedThreadId}
              />
            ) : (
              <Suspense fallback={null}>
                <AgentTerminalPane
                  agentId={selectedAgent.id}
                  agentName={selectedAgent.name}
                  engine={selectedAgent.engine}
                  workspaceId={workspaceId}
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
              activeTab={inspectorTab}
              onTabChange={setInspectorTab}
              needsYouCount={needsYouCount}
              pendingSuggestionsCount={pendingSuggestionsCount}
              onClose={() => setInspectorOpen(false)}
              onOpenThread={(tid) =>
                window.dispatchEvent(
                  new CustomEvent('kite:select-thread', { detail: { threadId: tid, mode: 'chat' } })
                )
              }
              onItemsSummaryChange={handleItemsSummaryChange}
              onStartSuggestionInChat={handleStartSuggestionInChat}
              onOpenModule={(module) => handleSelectTab(module)}
              onOpenRoutines={onOpenRoutines}
              onOpenDryRunEval={() => setIsEvalOpen(true)}
              onOpenBundleModal={() => setIsBundleOpen(true)}
            />
          )}
        </div>
      )}

      {viewMode === 'memory' && (
        <Suspense fallback={null}>
          <AgentMemoryTab
            agentId={selectedAgent.id}
            agentName={selectedAgent.name}
            workspaceId={workspaceId}
            workspaces={workspaces}
            placeDisplayNames={settingsDraft?.placeDisplayNames ?? selectedAgent.placeDisplayNames ?? []}
            mind={mind}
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
            workspaceId={workspaceId}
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

      {viewMode === 'playbooks' && (
        <Suspense fallback={null}>
          <AgentPlaybooksTab
            agentId={selectedAgent.id}
            agents={agents}
            workspaceId={workspaceId}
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

      {viewMode === 'items' && (
        <Suspense fallback={null}>
          <AgentItemsPanel
            agentId={selectedAgent.id}
            onOpenThread={(tid) =>
              window.dispatchEvent(
                new CustomEvent('kite:select-thread', { detail: { threadId: tid, mode: 'chat' } })
              )
            }
            onSummaryChange={handleItemsSummaryChange}
          />
        </Suspense>
      )}

      {viewMode === 'suggestions' && (
        <Suspense fallback={null}>
          <AgentSuggestionsPanel
            agentId={selectedAgent.id}
            onStartInChat={handleStartSuggestionInChat}
            onOpenRoutines={onOpenRoutines}
          />
        </Suspense>
      )}

      {viewMode === 'groups' && (
        <Suspense fallback={null}>
          <div className="agent-rooms-shell">
            <div className="agent-rooms-bar">
              <div className="agent-rooms-bar__list" role="tablist" aria-label="Agent group rooms">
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
                + New room
              </button>
            </div>

            {(() => {
              const activeRoom =
                groupRooms.find((r) => r.id === selectedGroupId) ?? groupRooms[0] ?? null;
              if (!activeRoom) {
                return (
                  <div className="agent-rooms-empty">
                    <h2>No agent group rooms yet</h2>
                    <p>
                      Create a shared room with two or more specialists to route @mentions and keep cross-agent discussions persistent.
                    </p>
                    <button
                      type="button"
                      className="primary-button"
                      onClick={() => {
                        setEditingGroupRoom(null);
                        setIsGroupModalOpen(true);
                      }}
                    >
                      Create group room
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
            workspaceId={workspaceId}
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
                Loading agent settings…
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
