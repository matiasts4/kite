import React, { Suspense, lazy } from 'react';
import { BookOpen, Clock, ShieldCheck } from 'lucide-react';
import { useMessages } from '../../../../lib/i18n';
import { agentShellHubMessages } from '../../../../lib/i18n/messages/agentShellHub';
import type { AgentGroupRoom } from '../../../../lib/ipc/agentGroups';
import type { AgentItemsRailSummary } from '../../../../lib/ipc/agentItems';
import type { AgentSuggestion } from '../../../../lib/ipc/agentSuggestions';
import type { AgentProfile, Workspace } from '../../../../types';
import {
  AgentControlPanel,
  type AgentControlPanelTab,
  type InspectedAgentEntry,
} from '../AgentControlPanel';
import type { ItemsFilterTab } from '../AgentItemsPanel';
import { GlobalEstopControl } from '../sections/GlobalEstopControl';
import type {
  AgentMindSnapshot,
  FullAgentProfile,
  LearnedSkillDocument,
  MemoryTarget,
  StarterSummary,
} from '../types';
import {
  AgentChatSurface,
  EstopErrorBoundary,
  mergeAgentUpdateIntoFullProfile,
  type AgentSettingsDraft,
  type AgentViewMode,
} from './agentsViewTypes';

const AgentMemoryTab = lazy(() =>
  import('../AgentMemoryTab').then((m) => ({ default: m.AgentMemoryTab })),
);
const AgentSkillsTab = lazy(() =>
  import('../AgentSkillsTab').then((m) => ({ default: m.AgentSkillsTab })),
);
const AgentStartersTab = lazy(() =>
  import('../AgentStartersTab').then((m) => ({ default: m.AgentStartersTab })),
);
const AgentSettingsTab = lazy(() =>
  import('../AgentSettingsTab').then((m) => ({ default: m.AgentSettingsTab })),
);
const AgentPlaybooksTab = lazy(() =>
  import('../AgentPlaybooksTab').then((m) => ({ default: m.AgentPlaybooksTab })),
);
const AgentAuditTab = lazy(() =>
  import('../AgentAuditTab').then((m) => ({ default: m.AgentAuditTab })),
);
const AgentEvalDrawer = lazy(() =>
  import('../AgentEvalDrawer').then((m) => ({ default: m.AgentEvalDrawer })),
);
const AgentBundleModal = lazy(() =>
  import('../AgentBundleModal').then((m) => ({ default: m.AgentBundleModal })),
);
const AgentTerminalPane = lazy(() =>
  import('../AgentTerminalPane').then((m) => ({ default: m.AgentTerminalPane })),
);
const AgentGroupChatView = lazy(() =>
  import('../AgentGroupChatView').then((m) => ({ default: m.AgentGroupChatView })),
);
const AgentGroupCreateModal = lazy(() =>
  import('../AgentGroupCreateModal').then((m) => ({ default: m.AgentGroupCreateModal })),
);

export interface AgentsViewContentProps {
  viewMode: AgentViewMode;
  selectedAgent: AgentProfile;
  agents: AgentProfile[];
  workspaces?: Workspace[];
  effectiveAgentWorkspaceId: string | null;
  selectedThreadId?: string | null;
  onSelectAgentThread?: (threadId: string | null) => void;
  isLlm: boolean;
  isDesktopViewport: boolean;
  inspectorVisible: boolean;
  inspectorTab: AgentControlPanelTab;
  setInspectorTab: (tab: AgentControlPanelTab) => void;
  setNarrowInspectorOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setInspectorOpen: (next: boolean) => void;
  profile: FullAgentProfile | null;
  setProfile: React.Dispatch<React.SetStateAction<FullAgentProfile | null>>;
  mind: AgentMindSnapshot | null;
  setMind: React.Dispatch<React.SetStateAction<AgentMindSnapshot | null>>;
  starters: StarterSummary[];
  memoryInitialView?: 'notes' | 'soul' | 'topics' | 'packs' | 'learned';
  memoryTarget: MemoryTarget;
  setMemoryTarget: (target: MemoryTarget) => void;
  memorySaving: boolean;
  lastDeletedEntry: { target: MemoryTarget; index: number; text: string } | null;
  selectedSkillId: string | null;
  skillDocument: LearnedSkillDocument | null;
  skillLoading: boolean;
  skillSaving: boolean;
  installingStarterId: string | null;
  settingsDraft: AgentSettingsDraft;
  setSettingsDraft: React.Dispatch<React.SetStateAction<AgentSettingsDraft>>;
  settingsDirty: boolean;
  setSettingsDirty: React.Dispatch<React.SetStateAction<boolean>>;
  error: string | null;
  successNotice: string | null;
  needsYouCount: number;
  sensitiveApprovalCount: number;
  sensitiveModules: string[];
  pendingSuggestionsCount: number;
  currentRunningCount: number;
  itemsFilterRequest: { filter: ItemsFilterTab; seq: number } | null;
  inspectedEntry: InspectedAgentEntry | null;
  setInspectedEntry: React.Dispatch<React.SetStateAction<InspectedAgentEntry | null>>;
  groupRooms: AgentGroupRoom[];
  setGroupRooms: React.Dispatch<React.SetStateAction<AgentGroupRoom[]>>;
  selectedGroupId: string | null;
  setSelectedGroupId: React.Dispatch<React.SetStateAction<string | null>>;
  isGroupModalOpen: boolean;
  setIsGroupModalOpen: React.Dispatch<React.SetStateAction<boolean>>;
  editingGroupRoom: AgentGroupRoom | null;
  setEditingGroupRoom: React.Dispatch<React.SetStateAction<AgentGroupRoom | null>>;
  isEvalOpen: boolean;
  setIsEvalOpen: React.Dispatch<React.SetStateAction<boolean>>;
  isBundleOpen: boolean;
  setIsBundleOpen: React.Dispatch<React.SetStateAction<boolean>>;
  onOpenRoutines?: () => void;
  onAgentUpdated?: (agent: AgentProfile) => void;
  setInternalAgents: React.Dispatch<React.SetStateAction<AgentProfile[]>>;
  handleToggleInspector: () => void;
  handleToggleSettings: () => void;
  handleSelectTab: (tab: AgentViewMode) => void;
  handleInspectLearnings: () => void;
  handleItemsSummaryChange: (summary: AgentItemsRailSummary) => void;
  handleStartSuggestionInChat: (suggestion: AgentSuggestion) => Promise<void>;
  handleSaveRawMemory: (draft: string) => Promise<void>;
  handleAddMemoryNote: (text: string) => Promise<void>;
  handleSaveInlineEntry: (index: number, draft: string) => Promise<void>;
  handleDeleteEntry: (index: number, text: string) => Promise<void>;
  handleUndoDeleteEntry: () => Promise<void>;
  handleSelectSkill: (skillId: string) => Promise<void>;
  handleSaveSkill: (source: string) => Promise<void>;
  handleDeleteSkill: () => Promise<void>;
  handleInstallStarter: (starterId: string) => Promise<void>;
  handleSaveSettings: () => Promise<void>;
  handleRevertSettings: () => void;
  onClearSelectedSkill: () => void;
  onBundleImported: () => void;
}

export const AgentsViewContent: React.FC<AgentsViewContentProps> = (props) => {
  const {
    viewMode,
    selectedAgent,
    agents,
    workspaces,
    effectiveAgentWorkspaceId,
    selectedThreadId,
    onSelectAgentThread,
    isLlm,
    isDesktopViewport,
    inspectorVisible,
    inspectorTab,
    setInspectorTab,
    setNarrowInspectorOpen,
    setInspectorOpen,
    profile,
    setProfile,
    mind,
    setMind,
    starters,
    memoryInitialView,
    memoryTarget,
    setMemoryTarget,
    memorySaving,
    lastDeletedEntry,
    selectedSkillId,
    skillDocument,
    skillLoading,
    skillSaving,
    installingStarterId,
    settingsDraft,
    setSettingsDraft,
    settingsDirty,
    setSettingsDirty,
    error,
    successNotice,
    needsYouCount,
    sensitiveApprovalCount,
    sensitiveModules,
    pendingSuggestionsCount,
    currentRunningCount,
    itemsFilterRequest,
    inspectedEntry,
    setInspectedEntry,
    groupRooms,
    setGroupRooms,
    selectedGroupId,
    setSelectedGroupId,
    isGroupModalOpen,
    setIsGroupModalOpen,
    editingGroupRoom,
    setEditingGroupRoom,
    isEvalOpen,
    setIsEvalOpen,
    isBundleOpen,
    setIsBundleOpen,
    onOpenRoutines,
    onAgentUpdated,
    setInternalAgents,
    handleToggleInspector,
    handleToggleSettings,
    handleSelectTab,
    handleInspectLearnings,
    handleItemsSummaryChange,
    handleStartSuggestionInChat,
    handleSaveRawMemory,
    handleAddMemoryNote,
    handleSaveInlineEntry,
    handleDeleteEntry,
    handleUndoDeleteEntry,
    handleSelectSkill,
    handleSaveSkill,
    handleDeleteSkill,
    handleInstallStarter,
    handleSaveSettings,
    handleRevertSettings,
    onClearSelectedSkill,
    onBundleImported,
  } = props;

  const { t } = useMessages(agentShellHubMessages);

  const openChatThread = (tid: string) => {
    window.dispatchEvent(
      new CustomEvent('kite:select-thread', { detail: { threadId: tid, mode: 'chat' } }),
    );
  };

  return (
    <>
      {viewMode !== 'playbooks' && viewMode !== 'audit' && (
        <EstopErrorBoundary>
          <GlobalEstopControl bannerOnly />
        </EstopErrorBoundary>
      )}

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
              onOpenThread={openChatThread}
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
            onOpenThread={openChatThread}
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
            onClearSelectedSkill={onClearSelectedSkill}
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
        <>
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

          <div className="gov-estop-automation-strip">
            <EstopErrorBoundary>
              <GlobalEstopControl compact confirmBeforeActivate />
            </EstopErrorBoundary>
          </div>
        </>
      )}

      {viewMode === 'playbooks' && (
        <Suspense fallback={null}>
          <AgentPlaybooksTab
            agentId={selectedAgent.id}
            agents={agents}
            workspaceId={effectiveAgentWorkspaceId}
            onOpenThread={openChatThread}
          />
        </Suspense>
      )}

      {viewMode === 'audit' && (
        <Suspense fallback={null}>
          <AgentAuditTab agentId={selectedAgent.id} onOpenThread={openChatThread} />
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
                      prev.map((r) => (r.id === updated.id ? updated : r)),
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
            onImported={onBundleImported}
          />
        </Suspense>
      )}
    </>
  );
};
