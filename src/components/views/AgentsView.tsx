import React, { Suspense, lazy, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Plus, Sparkles } from 'lucide-react';
import './agents/agent-surface.css';
import './agents/agent-groups.css';
import './agents/agent-hub.css';
import { invokeCommand } from '../../lib/ipc';
import { translate, useMessages } from '../../lib/i18n';
import { agentShellHubMessages } from '../../lib/i18n/messages/agentShellHub';
import type { AgentGroupRoom } from '../../lib/ipc/agentGroups';
import type { AgentProfile } from '../../types';
import { ThemeHeroFigure } from '../theme/ThemeHeroFigure';
import type { AgentControlPanelTab, InspectedAgentEntry } from './agents/AgentControlPanel';
import type { ItemsFilterTab } from './agents/AgentItemsPanel';
import { BotIcon } from './agents/agentIcons';
import type { AgentsHubTab } from './agents/AgentsEnvironmentHub';
import type { CustomizeTemplatePayload } from './agents/AgentTemplatesGallery';
import { resolveAgentDefaultWorkspaceId } from './agents/agentWorkspace';
import {
  LearnedSkillDocument,
  AgentMindSnapshot,
  StarterSummary,
  FullAgentProfile,
  TabType,
  MemoryTarget,
  parseMemoryEntries,
} from './agents/types';
import {
  AgentChatSurface,
  AgentPaneLoadingFallback,
  CHAT_SUPPORTED_ENGINES,
  INSPECTOR_DESKTOP_MIN_WIDTH,
  INSPECTOR_STORAGE_KEY,
  createDefaultSettingsDraft,
  getEngineDisplayName,
  isLlmEngine,
  profileToSettingsDraft,
  readInitialInspectorOpen,
  type AgentChatSurfaceProps,
  type AgentSettingsDraft,
  type AgentViewMode,
  type AgentsViewProps,
} from './agents/view/agentsViewTypes';
import { useAgentsViewMutations } from './agents/view/useAgentsViewMutations';
import { useAgentsViewSync } from './agents/view/useAgentsViewSync';
import { AgentsViewHeader } from './agents/view/AgentsViewHeader';
import { AgentsViewContent } from './agents/view/AgentsViewContent';

const AgentCreatePane = lazy(() =>
  import('./agents/AgentCreatePane').then((m) => ({ default: m.AgentCreatePane })),
);
const AgentsEnvironmentHub = lazy(() =>
  import('./agents/AgentsEnvironmentHub').then((m) => ({ default: m.AgentsEnvironmentHub })),
);
const AgentTriageInbox = lazy(() =>
  import('./agents/AgentTriageInbox').then((m) => ({ default: m.AgentTriageInbox })),
);

export type {
  LearnedSkillDocument,
  AgentMindSnapshot,
  StarterSummary,
  FullAgentProfile,
  TabType,
  MemoryTarget,
  AgentChatSurfaceProps,
  AgentViewMode,
  AgentsViewProps,
};

export {
  getEngineDisplayName,
  CHAT_SUPPORTED_ENGINES,
  isLlmEngine,
  AgentChatSurface,
};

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
    [agents, selectedAgentId],
  );
  const effectiveAgentWorkspaceId = useMemo(
    () => resolveAgentDefaultWorkspaceId(activeAgentForWorkspace, workspaces ?? [], workspaceId ?? null),
    [activeAgentForWorkspace, workspaces, workspaceId],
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
    [onViewModeChange],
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

  const [profile, setProfile] = useState<FullAgentProfile | null>(null);
  const [mind, setMind] = useState<AgentMindSnapshot | null>(null);
  const [starters, setStarters] = useState<StarterSummary[]>([]);

  const [memoryTarget, setMemoryTarget] = useState<MemoryTarget>('memory');
  const [lastDeletedEntry, setLastDeletedEntry] = useState<{
    target: MemoryTarget;
    index: number;
    text: string;
  } | null>(null);
  const [memorySaving, setMemorySaving] = useState<boolean>(false);

  const [selectedSkillId, setSelectedSkillId] = useState<string | null>(null);
  const [skillDocument, setSkillDocument] = useState<LearnedSkillDocument | null>(null);
  const [skillLoading, setSkillLoading] = useState<boolean>(false);
  const [skillSaving, setSkillSaving] = useState<boolean>(false);
  const [installingStarterId, setInstallingStarterId] = useState<string | null>(null);

  const [settingsDraft, setSettingsDraft] = useState<AgentSettingsDraft>(createDefaultSettingsDraft);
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
    typeof window !== 'undefined' ? window.innerWidth : 1366,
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
        new CustomEvent('kite:agent-inspector-toggled', { detail: { open: next } }),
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

  const loadAgentData = useCallback(async (agentId: string) => {
    setError(null);
    try {
      const [fullProf, mindSnap] = await Promise.all([
        invokeCommand<FullAgentProfile>('load_agent_profile', { agentId }).catch(() => null),
        invokeCommand<AgentMindSnapshot>('load_agent_mind', { agentId }),
      ]);
      if (fullProf) {
        setProfile(fullProf);
        setSettingsDraft(profileToSettingsDraft(fullProf));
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

  const { handleItemsSummaryChange } = useAgentsViewSync({
    activeAgentId,
    selectedAgentId,
    selectedAgentIdRef,
    loadedAgentDataRef,
    viewMode,
    inspectorOpen,
    viewportWidth,
    inspectorTab,
    isCreating,
    isBundleOpen,
    isEvalOpen,
    setInspectorOpen,
    setNarrowInspectorOpen,
    setInspectorTab,
    setInspectedEntry,
    setItemsFilterRequest,
    setViewportWidth,
    setViewMode,
    setLastAutomationSubTab,
    setGroupRooms,
    setSelectedGroupId,
    setEditingGroupRoom,
    setIsGroupModalOpen,
    setNeedsYouCount,
    setSensitiveApprovalCount,
    setSensitiveModules,
    setPendingSuggestionsCount,
    setMind,
    setLiveRunningCount,
    loadAgentData,
    fetchStarters,
  });

  const mutations = useAgentsViewMutations({
    profile,
    mind,
    memoryTarget,
    lastDeletedEntry,
    skillDocument,
    settingsDraft,
    agents,
    workspaces,
    workspaceId,
    selectedAgentId,
    onAgentUpdated,
    setInternalAgents,
    setProfile,
    setMind,
    setLoading,
    setError,
    setMemorySaving,
    setLastDeletedEntry,
    setSelectedSkillId,
    setSkillDocument,
    setSkillLoading,
    setSkillSaving,
    setInstallingStarterId,
    setSettingsDraft,
    setSettingsDirty,
    setPendingSuggestionsCount,
    setViewMode,
    loadAgentData,
    showNotification,
  });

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

  const isDesktopViewport = viewportWidth >= INSPECTOR_DESKTOP_MIN_WIDTH;
  const inspectorVisible =
    viewMode === 'chats' && (isDesktopViewport ? inspectorOpen : narrowInspectorOpen);

  const handleToggleSettings = () => {
    // When right-rail Cockpit/Inspector panel is open during chat, drill into
    // in-place Cockpit Settings instead of hiding the active chat transcript.
    if (viewMode === 'chats' && inspectorVisible) {
      setInspectorTab('overview');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('kite:open-cockpit-settings', {
            detail: { agentId: activeAgentId },
          }),
        );
      }
      return;
    }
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
            if (onCloseAgentEditor) onCloseAgentEditor();
          }}
          onCreated={(agent) => {
            if (onAgentCreated) {
              onAgentCreated(agent);
            } else {
              setInternalAgents((current) =>
                current.some((item) => item.id === agent.id) ? current : [...current, agent],
              );
            }
            onSelectAgent(agent.id);
            if (viewMode === 'hub') setViewMode('chats');
            setCreateRequest(null);
            setInternalCreatingAgent(false);
            if (onCloseAgentEditor) onCloseAgentEditor();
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
            if (id !== selectedAgentId) onSelectAgent(id);
            setViewMode('chats');
          }}
          onOpenAgentSettings={(id) => {
            if (id !== selectedAgentId) onSelectAgent(id);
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
            if (agentId && agentId !== selectedAgentId) onSelectAgent(agentId);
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

  const memoryNoteCount = mind
    ? parseMemoryEntries(mind.memory).length + parseMemoryEntries(mind.user).length
    : 0;
  const skillsCount = mind ? mind.skills.length : 0;
  const currentRunningCount = runningCountProp ?? liveRunningCount;
  const isLlm = isLlmEngine(selectedAgent.engine);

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
      <AgentsViewHeader
        selectedAgent={selectedAgent}
        profile={profile}
        viewMode={viewMode}
        isLlm={isLlm}
        currentRunningCount={currentRunningCount}
        inspectorVisible={inspectorVisible}
        needsYouCount={needsYouCount}
        sensitiveApprovalCount={sensitiveApprovalCount}
        sensitiveModules={sensitiveModules}
        pendingSuggestionsCount={pendingSuggestionsCount}
        memoryNoteCount={memoryNoteCount}
        skillsCount={skillsCount}
        lastAutomationSubTab={lastAutomationSubTab}
        setViewMode={setViewMode}
        handleSelectTab={handleSelectTab}
        handleToggleInspector={handleToggleInspector}
        handleToggleSettings={handleToggleSettings}
        onClearSelectedSkill={() => {
          setSelectedSkillId(null);
          setSkillDocument(null);
        }}
      />

      <AgentsViewContent
        viewMode={viewMode}
        selectedAgent={selectedAgent}
        agents={agents}
        workspaces={workspaces}
        effectiveAgentWorkspaceId={effectiveAgentWorkspaceId}
        selectedThreadId={selectedThreadId}
        onSelectAgentThread={onSelectAgentThread}
        isLlm={isLlm}
        isDesktopViewport={isDesktopViewport}
        inspectorVisible={inspectorVisible}
        inspectorTab={inspectorTab}
        setInspectorTab={setInspectorTab}
        setNarrowInspectorOpen={setNarrowInspectorOpen}
        setInspectorOpen={setInspectorOpen}
        profile={profile}
        setProfile={setProfile}
        mind={mind}
        setMind={setMind}
        starters={starters}
        memoryInitialView={memoryInitialView}
        memoryTarget={memoryTarget}
        setMemoryTarget={setMemoryTarget}
        memorySaving={memorySaving}
        lastDeletedEntry={lastDeletedEntry}
        selectedSkillId={selectedSkillId}
        skillDocument={skillDocument}
        skillLoading={skillLoading}
        skillSaving={skillSaving}
        installingStarterId={installingStarterId}
        settingsDraft={settingsDraft}
        setSettingsDraft={setSettingsDraft}
        settingsDirty={settingsDirty}
        setSettingsDirty={setSettingsDirty}
        error={error}
        successNotice={successNotice}
        needsYouCount={needsYouCount}
        sensitiveApprovalCount={sensitiveApprovalCount}
        sensitiveModules={sensitiveModules}
        pendingSuggestionsCount={pendingSuggestionsCount}
        currentRunningCount={currentRunningCount}
        itemsFilterRequest={itemsFilterRequest}
        inspectedEntry={inspectedEntry}
        setInspectedEntry={setInspectedEntry}
        groupRooms={groupRooms}
        setGroupRooms={setGroupRooms}
        selectedGroupId={selectedGroupId}
        setSelectedGroupId={setSelectedGroupId}
        isGroupModalOpen={isGroupModalOpen}
        setIsGroupModalOpen={setIsGroupModalOpen}
        editingGroupRoom={editingGroupRoom}
        setEditingGroupRoom={setEditingGroupRoom}
        isEvalOpen={isEvalOpen}
        setIsEvalOpen={setIsEvalOpen}
        isBundleOpen={isBundleOpen}
        setIsBundleOpen={setIsBundleOpen}
        onOpenRoutines={onOpenRoutines}
        onAgentUpdated={onAgentUpdated}
        setInternalAgents={setInternalAgents}
        handleToggleInspector={handleToggleInspector}
        handleToggleSettings={handleToggleSettings}
        handleSelectTab={handleSelectTab}
        handleInspectLearnings={handleInspectLearnings}
        handleItemsSummaryChange={handleItemsSummaryChange}
        onClearSelectedSkill={() => {
          setSelectedSkillId(null);
          setSkillDocument(null);
        }}
        onBundleImported={() => {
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
        {...mutations}
      />
    </section>
  );
};

export const AgentsView = React.memo(AgentsViewInner);
