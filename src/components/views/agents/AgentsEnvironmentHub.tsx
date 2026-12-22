import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  Clock,
  Copy,
  Download,
  Eye,
  EyeOff,
  LayoutTemplate,
  Loader2,
  MessageSquare,
  Pin,
  Plus,
  RefreshCw,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  AGENT_AVAILABILITY_CHANGED_EVENT,
  getToolJobForEngine,
  useAgentUpdates,
} from '../../../lib/agentUpdates';
import { invokeCommand } from '../../../lib/ipc';
import { translate, useMessages } from '../../../lib/i18n';
import { agentShellHubMessages } from '../../../lib/i18n/messages/agentShellHub';
import {
  installAgentTemplateWithParts,
  listAgentTemplateCatalog,
  type AgentTemplateCatalogItem,
} from '../../../lib/ipc/agentTemplates';
import { setAgentPinned } from '../../../lib/ipc/agents';
import { openSettingsTab } from '../../../lib/settingsNav';
import {
  setSidebarAgentHidden,
  unhideAllSidebarAgents,
  useSidebarAgentPrefs,
  writeSidebarAgentVisibilityMode,
  type SidebarAgentVisibilityMode,
} from '../../../lib/sidebarAgentPrefs';
import type { AgentProfile, Workspace } from '../../../types';
import { isArgosPrimaryAgent, type RosterAgentProfile } from './types';
import { AgentAvatar } from '../../AgentAvatar';
import { AgentReconcileBanner } from './sections/AgentReconcileBanner';
import { AgentsHubHero } from './sections/AgentsHubHero';
import {
  AgentTemplatesGallery,
  type CustomizeTemplatePayload,
  type InstallTemplateSubmission,
} from './AgentTemplatesGallery';
import { FALLBACK_AGENT_TEMPLATES, mergeTemplateCatalog } from './agentTemplatesCatalog';
import {
  BrandLogo,
  TEAMMATE_ENGINE_IDS,
  getEngineDisplayName,
  getEngineInstallCommand,
  getEngineInstallHint,
  getEngineInstallSupport,
  normalizeEngineKey,
} from './engineMetadata';
import './agent-templates.css';
import './agents-environment-hub.css';

export type AgentsHubTab = 'agents' | 'templates' | 'environment';
export type AgentRosterFilter = 'all' | 'pinned' | 'hidden';

export interface AgentsEnvironmentHubProps {
  agents: AgentProfile[];
  workspaces?: Workspace[];
  workspaceId?: string | null;
  tab?: AgentsHubTab;
  initialTab?: AgentsHubTab;
  onTabChange?: (tab: AgentsHubTab) => void;
  onOpenAgentChat: (agentId: string) => void;
  onOpenAgentSettings: (agentId: string) => void;
  onTogglePinAgent?: (agentId: string, pinned: boolean) => void | Promise<void>;
  onDeleteAgent?: (agentId: string) => void | Promise<void>;
  onAgentCreated?: (agent: AgentProfile) => void;
  onCreateCustomAgent: () => void;
  onCustomizeTemplate?: (payload: CustomizeTemplatePayload) => void;
  onOpenRooms?: () => void;
  onOpenRoutines?: () => void;
  onReconciled?: () => void;
  onClose?: () => void;
}

interface AvailabilityResponse {
  hasProbed?: boolean;
  phase?: string;
  teammates?: Array<{ engine?: string; installed?: boolean }>;
}

export const AgentsEnvironmentHub: React.FC<AgentsEnvironmentHubProps> = ({
  agents,
  workspaces = [],
  workspaceId = null,
  tab,
  initialTab = 'agents',
  onTabChange,
  onOpenAgentChat,
  onOpenAgentSettings,
  onTogglePinAgent,
  onDeleteAgent,
  onAgentCreated,
  onCreateCustomAgent,
  onCustomizeTemplate,
  onOpenRooms,
  onOpenRoutines,
  onReconciled,
  onClose,
}) => {
  const { t } = useMessages(agentShellHubMessages);
  const [uncontrolledTab, setUncontrolledTab] = useState<AgentsHubTab>(tab ?? initialTab);
  const [searchQuery, setSearchQuery] = useState('');
  const [rosterFilter, setRosterFilter] = useState<AgentRosterFilter>('all');
  const [catalogTemplates, setCatalogTemplates] = useState<AgentTemplateCatalogItem[]>(
    FALLBACK_AGENT_TEMPLATES,
  );
  const [installingTemplate, setInstallingTemplate] = useState(false);
  const [templateError, setTemplateError] = useState<string | null>(null);
  const [availabilityMap, setAvailabilityMap] = useState<Record<string, boolean>>({});
  const [probingEngines, setProbingEngines] = useState(false);
  const [envNotice, setEnvNotice] = useState<string | null>(null);
  const [startingEngines, setStartingEngines] = useState<Record<string, boolean>>({});
  const [installErrors, setInstallErrors] = useState<Record<string, string>>({});
  const [copiedEngine, setCopiedEngine] = useState<string | null>(null);
  const { activeJobs, triggerJob } = useAgentUpdates();

  const { visibilityMode, hiddenIds, hiddenSet } = useSidebarAgentPrefs();

  useEffect(() => {
    setUncontrolledTab(initialTab);
  }, [initialTab]);

  const activeTab = tab ?? uncontrolledTab;
  const handleSelectTab = (nextTab: AgentsHubTab) => {
    setUncontrolledTab(nextTab);
    onTabChange?.(nextTab);
  };

  useEffect(() => {
    let active = true;
    listAgentTemplateCatalog()
      .then((res) => {
        if (!active) return;
        setCatalogTemplates(mergeTemplateCatalog(res?.categories, res?.templates));
      })
      .catch((err) => {
        console.warn('[AgentsEnvironmentHub] Using bundled template catalog:', err);
      });
    return () => {
      active = false;
    };
  }, []);

  const applyAvailability = useCallback((payload: AvailabilityResponse | null) => {
    if (!payload?.teammates) return;
    const next: Record<string, boolean> = {};
    for (const item of payload.teammates) {
      if (!item.engine) continue;
      const installed = item.installed === true;
      next[item.engine] = installed;
      next[normalizeEngineKey(item.engine)] = installed;
    }
    setAvailabilityMap(next);
  }, []);

  const refreshAvailability = useCallback(
    async (forceProbe: boolean) => {
      setProbingEngines(forceProbe);
      setEnvNotice(null);
      try {
        const res = await invokeCommand<AvailabilityResponse>(
          forceProbe ? 'probe_agent_availability' : 'get_agent_availability',
          forceProbe ? { supportedSchemaVersion: 1, force: true } : { supportedSchemaVersion: 1 },
        );
        applyAvailability(res);
      } catch (err) {
        console.warn('[AgentsEnvironmentHub] Engine availability check failed:', err);
        setEnvNotice(translate(agentShellHubMessages, 'hubAvailabilityError'));
      } finally {
        setProbingEngines(false);
      }
    },
    [applyAvailability],
  );

  useEffect(() => {
    void refreshAvailability(false);
  }, [refreshAvailability]);

  useEffect(() => {
    const handleAvailabilityChanged = (event: Event) => {
      const detail = (event as CustomEvent<AvailabilityResponse | undefined>).detail;
      if (detail?.teammates) {
        applyAvailability(detail);
      } else {
        void refreshAvailability(true);
      }
    };
    window.addEventListener(AGENT_AVAILABILITY_CHANGED_EVENT, handleAvailabilityChanged);
    return () => {
      window.removeEventListener(AGENT_AVAILABILITY_CHANGED_EVENT, handleAvailabilityChanged);
    };
  }, [applyAvailability, refreshAvailability]);

  const isEngineInstalled = useCallback(
    (engine: string): boolean | null => {
      const normalized = normalizeEngineKey(engine);
      if (engine in availabilityMap) return availabilityMap[engine];
      if (normalized in availabilityMap) return availabilityMap[normalized];
      return null;
    },
    [availabilityMap],
  );

  const pinnedCount = useMemo(
    () =>
      agents.filter(
        (a) => (isArgosPrimaryAgent(a) || a.pinned) && (!hiddenSet.has(a.id) || isArgosPrimaryAgent(a)),
      ).length,
    [agents, hiddenSet],
  );

  const visibleHiddenCount = useMemo(
    () => agents.filter((a) => !isArgosPrimaryAgent(a) && hiddenSet.has(a.id)).length,
    [agents, hiddenSet],
  );

  const filteredAgents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const matched = agents.filter((agent) => {
      const isPrimary = isArgosPrimaryAgent(agent);
      const isHidden = !isPrimary && hiddenSet.has(agent.id);
      const isPinned = isPrimary || Boolean(agent.pinned);
      if (rosterFilter === 'pinned' && (!isPinned || isHidden)) return false;
      if (rosterFilter === 'hidden' && !isHidden) return false;
      if (!q) return true;
      const engineName = getEngineDisplayName(agent.engine).toLowerCase();
      return (
        agent.name.toLowerCase().includes(q) ||
        (agent.engine ?? '').toLowerCase().includes(q) ||
        engineName.includes(q) ||
        (agent.purpose ?? agent.brief ?? '').toLowerCase().includes(q)
      );
    });
    return [...matched].sort((a, b) => {
      const aPrimary = isArgosPrimaryAgent(a);
      const bPrimary = isArgosPrimaryAgent(b);
      if (aPrimary !== bPrimary) return aPrimary ? -1 : 1;
      return 0;
    });
  }, [agents, hiddenSet, rosterFilter, searchQuery]);

  const handlePinToggle = async (agent: AgentProfile) => {
    if (isArgosPrimaryAgent(agent)) {
      return;
    }
    const nextPinned = !agent.pinned;
    if (nextPinned) {
      setSidebarAgentHidden(agent.id, false);
    }
    if (onTogglePinAgent) {
      await onTogglePinAgent(agent.id, nextPinned);
      return;
    }
    try {
      await setAgentPinned(agent.id, nextPinned);
    } catch (err) {
      console.warn('[AgentsEnvironmentHub] Failed to toggle agent pin:', err);
      setEnvNotice(translate(agentShellHubMessages, 'hubPinUpdateError', { name: agent.name }));
    }
  };

  const handleHideToggle = async (agent: AgentProfile) => {
    if (isArgosPrimaryAgent(agent)) {
      return;
    }
    const currentlyHidden = hiddenSet.has(agent.id);
    const nextHidden = !currentlyHidden;
    setSidebarAgentHidden(agent.id, nextHidden);
    if (nextHidden && agent.pinned) {
      if (onTogglePinAgent) {
        await onTogglePinAgent(agent.id, false);
      } else {
        try {
          await setAgentPinned(agent.id, false);
        } catch (err) {
          console.warn('[AgentsEnvironmentHub] Failed to unpin hidden agent:', err);
        }
      }
    }
  };

  const handleInstallTemplate = async (submission: InstallTemplateSubmission) => {
    if (installingTemplate) return;
    setInstallingTemplate(true);
    setTemplateError(null);
    try {
      const res = await installAgentTemplateWithParts({
        templateId: submission.template.id,
        customName: submission.customName,
        engine: submission.engine,
        ...(submission.workspacePath !== undefined ? { workspacePath: submission.workspacePath } : {}),
        enabledSkillIds: submission.enabledSkillIds,
        enabledRoutineIds: submission.enabledRoutineIds,
        activateRoutinesOnInstall: submission.activateRoutinesOnInstall,
        confirmedByBuilder: true,
      });
      if (res?.agent) {
        setSidebarAgentHidden(res.agent.id, false);
        onAgentCreated?.(res.agent);
        onOpenAgentChat(res.agent.id);
      }
    } catch (err: unknown) {
      console.warn('[AgentsEnvironmentHub] Template install failed:', err);
      setTemplateError(
        err instanceof Error
          ? err.message
          : translate(agentShellHubMessages, 'hubTemplateInstallError')
      );
    } finally {
      setInstallingTemplate(false);
    }
  };

  const handleCopyInstallCommand = async (engine: string, command: string) => {
    try {
      await navigator.clipboard?.writeText(command);
      setCopiedEngine(engine);
      window.setTimeout(() => {
        setCopiedEngine((cur) => (cur === engine ? null : cur));
      }, 2000);
    } catch {
      setEnvNotice(translate(agentShellHubMessages, 'hubCopyCommandManual', { command }));
    }
  };

  const handleInstallEngine = async (engine: string) => {
    setEnvNotice(null);
    setInstallErrors((prev) => {
      if (!(engine in prev)) return prev;
      const next = { ...prev };
      delete next[engine];
      return next;
    });
    setStartingEngines((prev) => ({ ...prev, [engine]: true }));
    try {
      const started = await triggerJob(engine, 'install');
      if (started?.status === 'failed') {
        const msg =
          started.error ||
          translate(agentShellHubMessages, 'hubInstallEngineError', {
            engine: getEngineDisplayName(engine),
          });
        setInstallErrors((prev) => ({ ...prev, [engine]: msg }));
        setEnvNotice(msg);
      } else if (started?.status === 'succeeded') {
        await refreshAvailability(true);
      }
    } catch (err) {
      const msg =
        err instanceof Error && err.message.trim()
          ? err.message
          : translate(agentShellHubMessages, 'hubLaunchInstallerError', {
              engine: getEngineDisplayName(engine),
            });
      console.warn('[AgentsEnvironmentHub] start_agent_tool_job failed:', err);
      setInstallErrors((prev) => ({ ...prev, [engine]: msg }));
      setEnvNotice(msg);
    } finally {
      setStartingEngines((prev) => {
        if (!(engine in prev)) return prev;
        const next = { ...prev };
        delete next[engine];
        return next;
      });
    }
  };

  const handleVisibilityModeChange = (mode: SidebarAgentVisibilityMode) => {
    writeSidebarAgentVisibilityMode(mode);
  };

  return (
    <section
      aria-labelledby="agents-hub-title"
      className="pane agents-hub"
      data-testid="agents-environment-hub"
    >
      <header className="pane-titlebar pane-titlebar--large agents-hub__header">
        <span aria-hidden="true" className="pane-titlebar__icon">
          <Users size={15} />
        </span>
        <span className="pane-titlebar__copy">
          <strong id="agents-hub-title">{t('hubTitle')}</strong>
          <small>{t('hubSubtitle')}</small>
        </span>
        <div className="agents-hub__header-actions">
          <button
            type="button"
            className="primary-button"
            onClick={onCreateCustomAgent}
          >
            <Plus size={14} aria-hidden="true" />
            <span>{t('newAgent')}</span>
          </button>
          {onClose && agents.length > 0 && (
            <button
              type="button"
              className="chrome-button"
              aria-label={t('hubBackToWorkspaceAria')}
              title={t('hubBackToChatTitle')}
              onClick={onClose}
            >
              <X size={14} aria-hidden="true" />
            </button>
          )}
        </div>
      </header>

      <div className="agents-hub__nav">
        <div className="agents-hub__tabs" role="tablist" aria-label={t('hubSectionsAria')}>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'agents'}
            className={`agents-hub__tab${activeTab === 'agents' ? ' agents-hub__tab--active' : ''}`}
            onClick={() => handleSelectTab('agents')}
          >
            <Users size={14} aria-hidden="true" />
            <span>{t('hubTabMyAgents')}</span>
            <span className="agents-hub__tab-count">{agents.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'templates'}
            className={`agents-hub__tab${activeTab === 'templates' ? ' agents-hub__tab--active' : ''}`}
            onClick={() => handleSelectTab('templates')}
          >
            <LayoutTemplate size={14} aria-hidden="true" />
            <span>{t('hubTabTemplates')}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'environment'}
            className={`agents-hub__tab${activeTab === 'environment' ? ' agents-hub__tab--active' : ''}`}
            onClick={() => handleSelectTab('environment')}
          >
            <SlidersHorizontal size={14} aria-hidden="true" />
            <span>{t('hubTabEnvironment')}</span>
          </button>
        </div>

        <div className="agents-hub__policy-inline" aria-label={t('hubSidebarPolicyAria')}>
          <span className="agents-hub__policy-label">{t('hubSidebarLabel')}</span>
          <div className="agents-hub__segmented" role="group" aria-label={t('hubSidebarGroupAria')}>
            <button
              type="button"
              aria-pressed={visibilityMode === 'auto'}
              className={`agents-hub__seg-btn${
                visibilityMode === 'auto' ? ' agents-hub__seg-btn--active' : ''
              }`}
              onClick={() => handleVisibilityModeChange('auto')}
            >
              {t('hubPolicyAutoShort')}
            </button>
            <button
              type="button"
              aria-pressed={visibilityMode === 'pinned-only'}
              className={`agents-hub__seg-btn${
                visibilityMode === 'pinned-only' ? ' agents-hub__seg-btn--active' : ''
              }`}
              onClick={() => handleVisibilityModeChange('pinned-only')}
            >
              {t('hubPolicyPinnedOnly')}
            </button>
          </div>
        </div>
      </div>

      {envNotice && (
        <div className="agents-hub__notice" role="status">
          <span>{envNotice}</span>
        </div>
      )}

      {activeTab === 'agents' && (
        <div className="agents-hub__body" role="tabpanel" aria-label={t('hubTabMyAgents')}>
          <AgentsHubHero
            agents={agents}
            templates={catalogTemplates}
            onOpenAgentChat={onOpenAgentChat}
            onOpenAgentSettings={onOpenAgentSettings}
            onOpenTemplates={() => handleSelectTab('templates')}
            onSelectTemplateSuggestion={
              onCustomizeTemplate
                ? (tpl) =>
                    onCustomizeTemplate({
                      template: tpl,
                      customName: tpl.name,
                      engine: tpl.engine || 'antigravity',
                    })
                : undefined
            }
          />

          <div className="agents-hub__toolbar">
            <input
              type="search"
              className="ui-field agents-hub__search"
              aria-label={t('hubFilterAgentsAria')}
              placeholder={t('hubSearchPlaceholder')}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            <div className="agents-hub__filters" role="group" aria-label={t('hubRosterFilterAria')}>
              {(['all', 'pinned', 'hidden'] as const).map((filterKey) => {
                const count =
                  filterKey === 'all'
                    ? agents.length
                    : filterKey === 'pinned'
                      ? pinnedCount
                      : visibleHiddenCount;
                const label =
                  filterKey === 'all'
                    ? t('all')
                    : filterKey === 'pinned'
                      ? t('hubFilterPinned')
                      : t('hubFilterHidden');
                return (
                  <button
                    key={filterKey}
                    type="button"
                    aria-pressed={rosterFilter === filterKey}
                    className={`agents-hub__filter-chip${
                      rosterFilter === filterKey ? ' agents-hub__filter-chip--active' : ''
                    }`}
                    onClick={() => setRosterFilter(filterKey)}
                  >
                    <span>{label}</span>
                    <span className="agents-hub__chip-count">{count}</span>
                  </button>
                );
              })}
            </div>
            {hiddenIds.length > 0 && (
              <button
                type="button"
                className="secondary-button agents-hub__unhide-btn"
                onClick={() => unhideAllSidebarAgents()}
              >
                <Eye size={13} aria-hidden="true" />
                <span>{t('hubShowAllHidden')}</span>
              </button>
            )}
          </div>

          <AgentReconcileBanner onReconciled={onReconciled} />

          {filteredAgents.length === 0 ? (
            <div className="agents-hub__empty">
              <p>
                {agents.length === 0
                  ? t('hubEmptyNoAgents')
                  : rosterFilter === 'pinned'
                    ? t('hubEmptyNoPinned')
                    : rosterFilter === 'hidden'
                      ? t('hubEmptyNoHidden')
                      : t('hubEmptyNoMatch')}
              </p>
              {agents.length === 0 && (
                <button
                  type="button"
                  className="primary-button"
                  onClick={() => handleSelectTab('templates')}
                >
                  <Sparkles size={14} aria-hidden="true" />
                  <span>{t('browseTemplates')}</span>
                </button>
              )}
            </div>
          ) : (
            <div className="agents-hub__cards">
              {filteredAgents.map((agent) => {
                const rosterAgent = agent as RosterAgentProfile;
                const isPrimary = isArgosPrimaryAgent(rosterAgent);
                const isNonDeletable = isPrimary || Boolean(rosterAgent.nonDeletable);
                const isHidden = !isPrimary && hiddenSet.has(agent.id);
                const isPinned = isPrimary || Boolean(agent.pinned);
                const installed = isEngineInstalled(agent.engine);
                const engineName = getEngineDisplayName(agent.engine);
                const summary = (agent.brief || agent.purpose || '').trim();

                return (
                  <article
                    key={agent.id}
                    className={`agents-hub__card${isHidden ? ' agents-hub__card--hidden' : ''}`}
                    data-testid={`hub-agent-card-${agent.id}`}
                  >
                    <div className="agents-hub__card-main">
                      <AgentAvatar id={agent.id} choice={agent.avatar} size={32} />
                      <div className="agents-hub__card-copy">
                        <div className="agents-hub__card-title-row">
                          <h3 className="agents-hub__card-name">{agent.name}</h3>
                          <span className="agents-hub__engine-pill">{engineName}</span>
                          {isPrimary && (
                            <span className="agents-hub__state-pill agents-hub__state-pill--accent">
                              Primary
                            </span>
                          )}
                          {installed === false && (
                            <span className="agents-hub__state-pill agents-hub__state-pill--warn">
                              {t('hubStateMissingEngine')}
                            </span>
                          )}
                          {isPinned && !isHidden && (
                            <span className="agents-hub__state-pill agents-hub__state-pill--accent">
                              {t('hubStatePinned')}
                            </span>
                          )}
                          {isHidden && (
                            <span className="agents-hub__state-pill agents-hub__state-pill--muted">
                              {t('hubStateHiddenInSidebar')}
                            </span>
                          )}
                        </div>
                        <p className="agents-hub__card-desc">
                          {summary || t('hubCardNoDescription')}
                        </p>
                      </div>
                    </div>

                    <div className="agents-hub__card-actions">
                      <button
                        type="button"
                        className="agents-hub__action-btn"
                        aria-label={t('hubActionChatAria', { name: agent.name })}
                        onClick={() => onOpenAgentChat(agent.id)}
                      >
                        <MessageSquare size={13} aria-hidden="true" />
                        <span>{t('chat')}</span>
                      </button>
                      <button
                        type="button"
                        aria-pressed={Boolean(isPinned && !isHidden)}
                        disabled={isPrimary}
                        title={
                          isPrimary
                            ? 'Primary system agent stays pinned across voice and chat'
                            : undefined
                        }
                        className={`agents-hub__action-btn${
                          isPinned && !isHidden ? ' agents-hub__action-btn--active' : ''
                        }`}
                        aria-label={
                          isPinned && !isHidden
                            ? t('hubActionUnpinAria', { name: agent.name })
                            : t('hubActionPinAria', { name: agent.name })
                        }
                        onClick={() => void handlePinToggle(agent)}
                      >
                        <Pin size={13} aria-hidden="true" />
                        <span>{isPinned && !isHidden ? t('hubStatePinned') : t('hubActionPinLabel')}</span>
                      </button>
                      {!isPrimary && (
                        <button
                          type="button"
                          aria-pressed={isHidden}
                          className={`agents-hub__action-btn${
                            isHidden ? ' agents-hub__action-btn--active' : ''
                          }`}
                          aria-label={
                            isHidden
                              ? t('hubActionShowAria', { name: agent.name })
                              : t('hubActionHideAria', { name: agent.name })
                          }
                          onClick={() => void handleHideToggle(agent)}
                        >
                          {isHidden ? (
                            <Eye size={13} aria-hidden="true" />
                          ) : (
                            <EyeOff size={13} aria-hidden="true" />
                          )}
                          <span>{isHidden ? t('hubActionShowLabel') : t('hubActionHideLabel')}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="agents-hub__action-btn"
                        aria-label={t('hubActionConfigureAria', { name: agent.name })}
                        onClick={() => onOpenAgentSettings(agent.id)}
                      >
                        <Settings size={13} aria-hidden="true" />
                        <span>{t('hubActionConfigureLabel')}</span>
                      </button>
                      {onDeleteAgent && !isNonDeletable && (
                        <button
                          type="button"
                          className="agents-hub__action-btn agents-hub__action-btn--danger"
                          aria-label={t('hubActionDeleteAria', { name: agent.name })}
                          title={t('hubActionDeleteAria', { name: agent.name })}
                          onClick={() => void onDeleteAgent(agent.id)}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {activeTab === 'templates' && (
        <div
          className="agents-hub__body agents-hub__body--gallery"
          role="tabpanel"
          aria-label={t('hubTabTemplates')}
        >
          <AgentTemplatesGallery
            templates={catalogTemplates}
            workspaces={workspaces}
            workspaceId={workspaceId}
            installing={installingTemplate}
            error={templateError}
            onInstallTemplate={(submission) => void handleInstallTemplate(submission)}
            onCustomizeInEditor={onCustomizeTemplate ?? (() => onCreateCustomAgent())}
            onSelectBlankAgent={onCreateCustomAgent}
          />
        </div>
      )}

      {activeTab === 'environment' && (
        <div className="agents-hub__body" role="tabpanel" aria-label={t('hubTabEnvironment')}>
          <div className="agents-hub__env-grid">
            <section className="agents-hub__env-card">
              <div className="agents-hub__env-head">
                <div>
                  <h3>{t('hubEnvPolicyTitle')}</h3>
                  <p>{t('hubEnvPolicySubtitle')}</p>
                </div>
                <span className="agents-hub__metrics">
                  {t('hubEnvMetrics', {
                    total: agents.length,
                    pinned: pinnedCount,
                    hidden: visibleHiddenCount,
                  })}
                </span>
              </div>
              <div className="agents-hub__policy-options">
                <button
                  type="button"
                  aria-pressed={visibilityMode === 'auto'}
                  className={`agents-hub__policy-option${
                    visibilityMode === 'auto' ? ' agents-hub__policy-option--active' : ''
                  }`}
                  onClick={() => handleVisibilityModeChange('auto')}
                >
                  <strong>{t('hubEnvAutoLongTitle')}</strong>
                  <span>{t('hubEnvAutoLongDesc')}</span>
                </button>
                <button
                  type="button"
                  aria-pressed={visibilityMode === 'pinned-only'}
                  className={`agents-hub__policy-option${
                    visibilityMode === 'pinned-only' ? ' agents-hub__policy-option--active' : ''
                  }`}
                  onClick={() => handleVisibilityModeChange('pinned-only')}
                >
                  <strong>{t('hubPolicyPinnedOnly')}</strong>
                  <span>{t('hubEnvPinnedLongDesc')}</span>
                </button>
              </div>
            </section>

            <section className="agents-hub__env-card">
              <div className="agents-hub__env-head">
                <div>
                  <h3>{t('hubEnvOrchestrationTitle')}</h3>
                  <p>{t('hubEnvOrchestrationSubtitle')}</p>
                </div>
              </div>
              <div className="agents-hub__shortcuts">
                <button
                  type="button"
                  className="agents-hub__shortcut-card"
                  onClick={() => openSettingsTab('subagents')}
                >
                  <SlidersHorizontal size={15} aria-hidden="true" />
                  <div>
                    <strong>{t('hubEnvSubagentStackTitle')}</strong>
                    <span>{t('hubEnvSubagentStackDesc')}</span>
                  </div>
                </button>
                {onOpenRooms && (
                  <button
                    type="button"
                    className="agents-hub__shortcut-card"
                    onClick={onOpenRooms}
                  >
                    <Users size={15} aria-hidden="true" />
                    <div>
                      <strong>{t('hubEnvGroupRoomsTitle')}</strong>
                      <span>{t('hubEnvGroupRoomsDesc')}</span>
                    </div>
                  </button>
                )}
                {onOpenRoutines && (
                  <button
                    type="button"
                    className="agents-hub__shortcut-card"
                    onClick={onOpenRoutines}
                  >
                    <Clock size={15} aria-hidden="true" />
                    <div>
                      <strong>{t('hubEnvRoutinesTitle')}</strong>
                      <span>{t('hubEnvRoutinesDesc')}</span>
                    </div>
                  </button>
                )}
              </div>
            </section>

            <section className="agents-hub__env-card agents-hub__env-card--wide">
              <div className="agents-hub__env-head">
                <div>
                  <h3>{t('hubEnvEnginesTitle')}</h3>
                  <p>{t('hubEnvEnginesSubtitle')}</p>
                </div>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={probingEngines}
                  onClick={() => void refreshAvailability(true)}
                >
                  <RefreshCw size={13} aria-hidden="true" />
                  <span>{probingEngines ? t('hubEnvCheckingEngines') : t('hubEnvRefreshEngines')}</span>
                </button>
              </div>
              <div className="agents-hub__engine-grid">
                {TEAMMATE_ENGINE_IDS.map((engineId) => {
                  const installed = isEngineInstalled(engineId);
                  const installSupport = getEngineInstallSupport(engineId);
                  const installCmd = getEngineInstallCommand(engineId);
                  const installHint = getEngineInstallHint(engineId);
                  const job = getToolJobForEngine(activeJobs, engineId);
                  const isRunning = Boolean(startingEngines[engineId]) || job?.status === 'running';
                  const errorMsg =
                    installErrors[engineId] ||
                    (job?.status === 'failed'
                      ? job.error || t('hubEngineInstallFailedDefault')
                      : null);
                  const isFailed = !isRunning && Boolean(errorMsg);
                  const isCopied = copiedEngine === engineId;

                  const statusText =
                    installed === true
                      ? t('hubEngineStatusInstalled')
                      : installed === false
                        ? isRunning
                          ? t('hubEngineStatusInstalling')
                          : isFailed
                            ? t('hubEngineStatusFailed')
                            : installSupport === 'manual'
                              ? t('hubEngineStatusManual')
                              : installSupport === 'unavailable'
                                ? t('hubEngineStatusUnavailable')
                                : t('hubEngineStatusNotInstalled')
                        : t('hubEngineStatusUnknown');

                  const statusClass =
                    installed === true
                      ? 'agents-hub__engine-status--ready'
                      : installed === false
                        ? isRunning
                          ? 'agents-hub__engine-status--active'
                          : isFailed
                            ? 'agents-hub__engine-status--error'
                            : installSupport === 'auto'
                              ? 'agents-hub__engine-status--missing'
                              : 'agents-hub__engine-status--unknown'
                        : 'agents-hub__engine-status--unknown';

                  return (
                    <div key={engineId} className="agents-hub__engine-item">
                      <div className="agents-hub__engine-top">
                        <BrandLogo engine={engineId} size={18} />
                        <div className="agents-hub__engine-meta">
                          <strong>{getEngineDisplayName(engineId)}</strong>
                          <span className={statusClass}>{statusText}</span>
                        </div>
                        {installed === false && (
                          <div className="agents-hub__engine-actions">
                            {installSupport === 'auto' && (
                              <button
                                type="button"
                                className="agents-hub__action-btn"
                                disabled={isRunning}
                                title={installHint}
                                onClick={() => void handleInstallEngine(engineId)}
                              >
                                {isRunning ? (
                                  <>
                                    <Loader2
                                      size={12}
                                      className="agents-hub__spin"
                                      aria-hidden="true"
                                    />
                                    <span>{t('hubEngineStatusInstalling')}</span>
                                  </>
                                ) : isFailed ? (
                                  <>
                                    <RefreshCw size={12} aria-hidden="true" />
                                    <span>{t('hubEngineRetry')}</span>
                                  </>
                                ) : (
                                  <>
                                    <Download size={12} aria-hidden="true" />
                                    <span>{t('hubEngineInstall')}</span>
                                  </>
                                )}
                              </button>
                            )}
                            {((installSupport === 'auto' && isFailed && installCmd) ||
                              (installSupport === 'manual' && installCmd)) && (
                              <button
                                type="button"
                                className="agents-hub__action-btn"
                                title={t('hubEngineCopyTitle', { command: installCmd })}
                                onClick={() => void handleCopyInstallCommand(engineId, installCmd)}
                              >
                                {isCopied ? (
                                  <>
                                    <Check size={12} aria-hidden="true" />
                                    <span>{t('copied')}</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy size={12} aria-hidden="true" />
                                    <span>{t('hubEngineCopyCmd')}</span>
                                  </>
                                )}
                              </button>
                            )}
                            {installSupport === 'manual' && !installCmd && (
                              <span className="agents-hub__engine-badge" title={installHint}>
                                {t('hubEngineDocs')}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                      {installed === false && isRunning && job?.lastLine && (
                        <div className="agents-hub__engine-log" title={job.lastLine}>
                          {job.lastLine}
                        </div>
                      )}
                      {installed === false && isFailed && errorMsg && (
                        <div className="agents-hub__engine-error" role="alert">
                          <AlertCircle size={12} aria-hidden="true" />
                          <span>{errorMsg}</span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        </div>
      )}
    </section>
  );
};

export default AgentsEnvironmentHub;
