import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  BookOpen,
  Brain,
  ChevronRight,
  Clock,
  FlaskConical,
  FolderGit2,
  ListChecks,
  MessagesSquare,
  Package,
  Settings,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import { invokeCommand } from '../../../lib/ipc/core';
import { loadAgentSoul } from '../../../lib/ipc/agentHome';
import {
  getAgentLearningSummary,
  type AgentLearningSummary,
} from '../../../lib/ipc/agentLearning';
import type { AgentItemsRailSummary } from '../../../lib/ipc/agentItems';
import type { AgentSuggestion } from '../../../lib/ipc/agentSuggestions';
import type { AgentProfile, Workspace } from '../../../types';
import { formatAgentPurpose } from '../../sidebar/types';
import { AgentItemsPanel } from './AgentItemsPanel';
import { formatLearningSourceLabel } from './AgentLearningPanel';
import { AgentSuggestionsPanel } from './AgentSuggestionsPanel';
import { getEngineDisplayName } from './engineMetadata';
import {
  parseMemoryEntries,
  type AgentHomeSnapshot,
  type AgentMindSnapshot,
  type FullAgentProfile,
  type KnowledgePackSnapshot,
} from './types';
import './agent-hub.css';
import './agent-home.css';

export type AgentControlPanelTab = 'items' | 'suggestions' | 'overview';

export type AgentControlPanelModule =
  | 'settings'
  | 'skills'
  | 'memory'
  | 'playbooks'
  | 'audit'
  | 'items'
  | 'suggestions'
  | 'groups';

export interface AgentControlPanelProps {
  agent: AgentProfile;
  profile?: FullAgentProfile | null;
  mind?: AgentMindSnapshot | null;
  workspaces?: Workspace[];
  activeTab: AgentControlPanelTab;
  onTabChange: (tab: AgentControlPanelTab) => void;
  needsYouCount?: number;
  pendingSuggestionsCount?: number;
  onClose: () => void;
  onOpenThread?: (threadId: string) => void;
  onItemsSummaryChange?: (summary: AgentItemsRailSummary) => void;
  onStartSuggestionInChat?: (suggestion: AgentSuggestion) => void | Promise<void>;
  onOpenModule: (module: AgentControlPanelModule) => void;
  onInspectLearnings?: () => void;
  onOpenRoutines?: () => void;
  onOpenDryRunEval: () => void;
  onOpenBundleModal: () => void;
}

function formatDefaultMode(mode?: string | null): string {
  if (!mode || mode === 'default') return 'Automatic';
  if (mode === 'readOnly') return 'Read only';
  if (mode === 'acceptEdits') return 'Accept edits';
  if (mode === 'fullAccess') return 'Full access';
  return mode;
}

function formatLinkedSkillLabel(refKey: string): string {
  const colonIdx = refKey.indexOf(':');
  const rawSlug = colonIdx >= 0 ? refKey.slice(colonIdx + 1) : refKey;
  const cleaned = rawSlug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
  return cleaned || refKey;
}

function formatSoulPreview(rawSoul?: string | null): string {
  if (!rawSoul) return '';
  const lines = rawSoul
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
  const joined = lines.join(' ').replace(/\s+/g, ' ').trim();
  if (!joined) return '';
  return joined.length > 140 ? `${joined.slice(0, 140)}…` : joined;
}

export const AgentControlPanel: React.FC<AgentControlPanelProps> = ({
  agent,
  profile,
  mind,
  workspaces,
  activeTab,
  onTabChange,
  needsYouCount = 0,
  pendingSuggestionsCount = 0,
  onClose,
  onOpenThread,
  onItemsSummaryChange,
  onStartSuggestionInChat,
  onOpenModule,
  onInspectLearnings,
  onOpenRoutines,
  onOpenDryRunEval,
  onOpenBundleModal,
}) => {
  const [soulSnapshot, setSoulSnapshot] = useState<AgentHomeSnapshot | null>(null);
  const [knowledgeSnapshot, setKnowledgeSnapshot] = useState<KnowledgePackSnapshot | null>(null);
  const [learningSummary, setLearningSummary] = useState<AgentLearningSummary | null>(null);

  const loadLearningSummary = useCallback(async () => {
    if (!agent.id) return null;
    try {
      return await getAgentLearningSummary(agent.id);
    } catch (err) {
      console.warn('[AgentControlPanel] Failed to load learning summary:', err);
      return null;
    }
  }, [agent.id]);

  useEffect(() => {
    if (activeTab !== 'overview' || !agent.id) return;
    let active = true;
    Promise.all([
      loadAgentSoul(agent.id).catch((err) => {
        console.warn('[AgentControlPanel] Failed to load SOUL.md:', err);
        return null;
      }),
      invokeCommand<KnowledgePackSnapshot>('list_agent_knowledge_packs', {
        request: { agentId: agent.id },
      }).catch((err) => {
        console.warn('[AgentControlPanel] Failed to load knowledge packs:', err);
        return null;
      }),
      loadLearningSummary(),
    ])
      .then(([soul, packs, learnings]) => {
        if (!active) return;
        setSoulSnapshot(soul);
        setKnowledgeSnapshot(packs);
        setLearningSummary(learnings);
      })
      .catch((err) => {
        console.warn('[AgentControlPanel] Overview context refresh failed:', err);
      });
    return () => {
      active = false;
    };
  }, [activeTab, agent.id, loadLearningSummary]);

  useEffect(() => {
    if (activeTab !== 'overview' || !agent.id) return;
    let active = true;
    const refreshLearnings = (targetId?: string) => {
      if (targetId && targetId !== agent.id) return;
      void loadLearningSummary().then((summary) => {
        if (active && summary) {
          setLearningSummary(summary);
        }
      });
    };
    const onLearningUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<{ agentId?: string }>).detail;
      refreshLearnings(detail?.agentId);
    };
    const onTurnSettled = (ev: Event) => {
      const detail = (ev as CustomEvent<{ agentId?: string; profileId?: string }>).detail;
      refreshLearnings(detail?.agentId || detail?.profileId);
    };
    window.addEventListener('kite:agent-learning-updated', onLearningUpdated);
    window.addEventListener('kite:agent-turn-settled', onTurnSettled);
    return () => {
      active = false;
      window.removeEventListener('kite:agent-learning-updated', onLearningUpdated);
      window.removeEventListener('kite:agent-turn-settled', onTurnSettled);
    };
  }, [activeTab, agent.id, loadLearningSummary]);

  const displayName = (profile?.id === agent.id && profile.name) || agent.name;
  const rawBrief =
    (profile?.id === agent.id ? profile.brief || profile.purpose : undefined) ||
    agent.purpose ||
    '';
  const brief = rawBrief.trim()
    ? formatAgentPurpose({ ...agent, purpose: rawBrief })
    : 'No agent brief configured yet.';
  const engineLabel = getEngineDisplayName(agent.engine);
  const defaultModel =
    (profile?.id === agent.id ? profile.defaultModel : undefined) ||
    agent.defaultModel ||
    'Automatic';
  const defaultMode = formatDefaultMode(
    (profile?.id === agent.id ? profile.defaultMode : undefined) ?? agent.defaultMode,
  );
  const places =
    (profile?.id === agent.id ? profile.placeDisplayNames : undefined) ??
    agent.placeDisplayNames ??
    [];

  const memoryCount = mind
    ? parseMemoryEntries(mind.memory).length + parseMemoryEntries(mind.user).length
    : null;
  const skills = mind?.skills ?? [];
  const linkedSkillRefs = Array.from(
    new Set(mind?.linkedSkillRefs ?? (profile?.id === agent.id ? profile.linkedSkillRefs : undefined) ?? []),
  );
  const visibleSkills = skills.slice(0, 6);
  const hiddenSkillsCount = Math.max(0, skills.length - visibleSkills.length);
  const visibleLinkedRefs = linkedSkillRefs.slice(0, 6);
  const hiddenLinkedCount = Math.max(0, linkedSkillRefs.length - visibleLinkedRefs.length);

  const packCount =
    knowledgeSnapshot?.entries?.length ??
    knowledgeSnapshot?.packs?.filter((p) => p.enabled).length ??
    (profile?.id === agent.id ? profile.knowledgePacks?.filter((p) => p.enabled).length : undefined) ??
    0;
  const soulPreview = formatSoulPreview(soulSnapshot?.soul);

  const workspaceFallbackNote =
    workspaces && workspaces.length > 0
      ? `No pinned places — inherits from ${workspaces.length} active ${workspaces.length === 1 ? 'workspace' : 'workspaces'}.`
      : 'No pinned places — inherits active workspace context.';

  return (
    <aside
      className="agent-control-panel"
      data-testid="agent-control-panel"
      aria-label="Agent control panel"
    >
      <header className="agent-control-panel__header">
        <h2 className="agent-control-panel__title">Control Panel</h2>
        <div className="agent-control-panel__header-actions">
          <button
            type="button"
            className="agent-control-panel__icon-btn"
            aria-label="Open Routines"
            title="Open Routines"
            onClick={() => onOpenRoutines?.()}
          >
            <Clock size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="agent-control-panel__icon-btn"
            aria-label="Close agent inspector"
            title="Close control panel"
            onClick={onClose}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div
        className="agent-control-panel__tabs"
        role="tablist"
        aria-label="Control panel sections"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'items'}
          className={`agent-control-panel__tab${activeTab === 'items' ? ' agent-control-panel__tab--active' : ''}`}
          onClick={() => onTabChange('items')}
        >
          <ListChecks size={13} aria-hidden="true" />
          <span className="agent-control-panel__tab-label">Items</span>
          {needsYouCount > 0 && (
            <span
              className="agent-control-panel__badge agent-control-panel__badge--amber"
              data-testid="control-panel-needs-you-badge"
            >
              {needsYouCount}
            </span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'suggestions'}
          className={`agent-control-panel__tab${activeTab === 'suggestions' ? ' agent-control-panel__tab--active' : ''}`}
          onClick={() => onTabChange('suggestions')}
        >
          <Sparkles size={13} aria-hidden="true" />
          <span className="agent-control-panel__tab-label">Suggestions</span>
          {pendingSuggestionsCount > 0 && (
            <span
              className="agent-control-panel__badge agent-control-panel__badge--accent"
              data-testid="control-panel-suggestions-badge"
            >
              {pendingSuggestionsCount}
            </span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'overview'}
          className={`agent-control-panel__tab${activeTab === 'overview' ? ' agent-control-panel__tab--active' : ''}`}
          onClick={() => onTabChange('overview')}
        >
          <Activity size={13} aria-hidden="true" />
          <span className="agent-control-panel__tab-label">Overview</span>
        </button>
      </div>

      <div className="agent-control-panel__body">
        {activeTab === 'items' && (
          <AgentItemsPanel
            agentId={agent.id}
            onOpenThread={onOpenThread}
            onSummaryChange={onItemsSummaryChange}
          />
        )}

        {activeTab === 'suggestions' && (
          <AgentSuggestionsPanel
            agentId={agent.id}
            onStartInChat={onStartSuggestionInChat}
            onOpenRoutines={onOpenRoutines}
          />
        )}

        {activeTab === 'overview' && (
          <div className="agent-control-panel__overview">
            <section className="agent-overview-card" aria-label="Identity and engine">
              <div className="agent-overview-card__head">
                <span className="agent-overview-card__eyebrow">
                  <Activity size={12} aria-hidden="true" />
                  Identity &amp; Engine
                </span>
                <span className="agent-overview-card__engine-pill">{engineLabel}</span>
              </div>
              <h3 className="agent-overview-card__name">{displayName}</h3>
              <p className="agent-overview-card__purpose">{brief}</p>
              <div className="agent-overview-card__meta-grid">
                <div className="agent-overview-card__meta-item">
                  <span>Model</span>
                  <strong title={defaultModel}>{defaultModel}</strong>
                </div>
                <div className="agent-overview-card__meta-item">
                  <span>Mode</span>
                  <strong title={defaultMode}>{defaultMode}</strong>
                </div>
              </div>
            </section>

            <section className="agent-overview-card" aria-label="Knowledge and skills">
              <div className="agent-overview-card__head">
                <span className="agent-overview-card__eyebrow">
                  <Brain size={12} aria-hidden="true" />
                  Knowledge &amp; Skills
                </span>
              </div>
              <div className="agent-overview-chips">
                <button
                  type="button"
                  className="agent-overview-chip"
                  onClick={() => onOpenModule('memory')}
                >
                  <Brain size={12} aria-hidden="true" />
                  <span>
                    {memoryCount === null
                      ? 'Open Memory'
                      : `${memoryCount} memory ${memoryCount === 1 ? 'note' : 'notes'}`}
                  </span>
                </button>

                <button
                  type="button"
                  className="agent-overview-chip"
                  title={
                    knowledgeSnapshot?.totalChunks
                      ? `${knowledgeSnapshot.totalChunks} indexed chunks`
                      : 'Manage knowledge packs'
                  }
                  onClick={() => onOpenModule('memory')}
                >
                  <BookOpen size={12} aria-hidden="true" />
                  <span>
                    {packCount > 0
                      ? `${packCount} knowledge ${packCount === 1 ? 'pack' : 'packs'}`
                      : 'Knowledge Packs'}
                  </span>
                </button>

                {visibleSkills.map((skill) => (
                  <button
                    key={skill.id}
                    type="button"
                    className="agent-overview-chip"
                    title={skill.description || skill.name}
                    onClick={() => onOpenModule('skills')}
                  >
                    <Wand2 size={12} aria-hidden="true" />
                    <span>{skill.name}</span>
                  </button>
                ))}
                {hiddenSkillsCount > 0 && (
                  <button
                    type="button"
                    className="agent-overview-chip"
                    onClick={() => onOpenModule('skills')}
                  >
                    <span>+{hiddenSkillsCount} more skills</span>
                  </button>
                )}

                {visibleLinkedRefs.map((refKey) => (
                  <button
                    key={`linked:${refKey}`}
                    type="button"
                    className="agent-overview-chip"
                    title={refKey}
                    onClick={() => onOpenModule('skills')}
                  >
                    <Wand2 size={12} aria-hidden="true" />
                    <span>{formatLinkedSkillLabel(refKey)}</span>
                    <span className="agent-overview-chip__tag">Linked</span>
                  </button>
                ))}
                {hiddenLinkedCount > 0 && (
                  <button
                    type="button"
                    className="agent-overview-chip"
                    onClick={() => onOpenModule('skills')}
                  >
                    <span>+{hiddenLinkedCount} more linked</span>
                  </button>
                )}

                {skills.length === 0 && linkedSkillRefs.length === 0 && (
                  <button
                    type="button"
                    className="agent-overview-chip"
                    onClick={() => onOpenModule('skills')}
                  >
                    <Wand2 size={12} aria-hidden="true" />
                    <span>{mind ? '0 skills — Manage' : 'Open Skills'}</span>
                  </button>
                )}
              </div>

              {soulPreview ? (
                <button
                  type="button"
                  className="agent-overview-soul"
                  onClick={() => onOpenModule('memory')}
                  title="Edit SOUL.md in Memory"
                >
                  <span className="agent-overview-soul__label">SOUL.md</span>
                  <span className="agent-overview-soul__preview">{soulPreview}</span>
                </button>
              ) : null}
            </section>

            <section className="agent-overview-card" aria-label="What this agent learned">
              <div className="agent-overview-card__head">
                <span className="agent-overview-card__eyebrow">
                  <Sparkles size={12} aria-hidden="true" />
                  What This Agent Learned
                </span>
              </div>
              <p className="agent-overview-learnings__counts" data-testid="overview-learnings-counts">
                {`${learningSummary?.fromOddCount ?? 0} from ODDs · ${learningSummary?.fromPromptCount ?? 0} from prompts · ${learningSummary?.pendingReviewCount ?? 0} pending`}
              </p>
              {(() => {
                const topLearnings = (learningSummary?.recentEntries ?? [])
                  .filter((entry) => entry.status === 'active' || entry.pinned)
                  .sort((a, b) => Number(b.pinned) - Number(a.pinned))
                  .slice(0, 3);
                if (topLearnings.length === 0) {
                  return (
                    <p className="agent-overview-fallback">
                      No active learnings yet — sync ODDs or share preferences in chat.
                    </p>
                  );
                }
                return (
                  <ul className="agent-overview-learnings__list">
                    {topLearnings.map((entry) => (
                      <li key={entry.id} className="agent-overview-learnings__item">
                        <div className="agent-overview-learnings__item-head">
                          <span
                            className={`agent-overview-learnings__source agent-overview-learnings__source--${entry.sourceKind}`}
                            title={entry.sourceRef}
                          >
                            {formatLearningSourceLabel(entry)}
                          </span>
                          {entry.pinned ? (
                            <span className="agent-overview-chip__tag">Pinned</span>
                          ) : null}
                        </div>
                        <span className="agent-overview-learnings__text">
                          {entry.summary || entry.text}
                        </span>
                      </li>
                    ))}
                  </ul>
                );
              })()}
              <button
                type="button"
                className="agent-overview-learnings__inspect-btn"
                onClick={() => (onInspectLearnings ? onInspectLearnings() : onOpenModule('memory'))}
              >
                <span>Inspect learnings</span>
                <ChevronRight size={13} aria-hidden="true" />
              </button>
            </section>

            <section className="agent-overview-card" aria-label="Workspaces and places">
              <div className="agent-overview-card__head">
                <span className="agent-overview-card__eyebrow">
                  <FolderGit2 size={12} aria-hidden="true" />
                  Workspaces &amp; Places
                </span>
              </div>
              {places.length > 0 ? (
                <div className="agent-overview-chips">
                  {places.map((place) => (
                    <span key={place} className="agent-overview-place" title={place}>
                      <FolderGit2 size={12} aria-hidden="true" />
                      <span>{place}</span>
                    </span>
                  ))}
                </div>
              ) : (
                <p className="agent-overview-fallback">{workspaceFallbackNote}</p>
              )}
            </section>

            <section className="agent-overview-card" aria-label="Quick actions">
              <div className="agent-overview-card__head">
                <span className="agent-overview-card__eyebrow">Quick Actions</span>
              </div>
              <div className="agent-overview-actions">
                <button
                  type="button"
                  className="agent-overview-action-btn"
                  onClick={() => onOpenModule('groups')}
                >
                  <span className="agent-overview-action-btn__lead">
                    <MessagesSquare size={14} aria-hidden="true" />
                    <span>Group Rooms</span>
                  </span>
                  <ChevronRight size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="agent-overview-action-btn"
                  onClick={() => onOpenModule('settings')}
                >
                  <span className="agent-overview-action-btn__lead">
                    <Settings size={14} aria-hidden="true" />
                    <span>Settings &amp; Policies</span>
                  </span>
                  <ChevronRight size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="agent-overview-action-btn"
                  onClick={onOpenDryRunEval}
                >
                  <span className="agent-overview-action-btn__lead">
                    <FlaskConical size={14} aria-hidden="true" />
                    <span>Dry-Run Eval</span>
                  </span>
                  <ChevronRight size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="agent-overview-action-btn"
                  onClick={onOpenBundleModal}
                >
                  <span className="agent-overview-action-btn__lead">
                    <Package size={14} aria-hidden="true" />
                    <span>Agent Bundle</span>
                  </span>
                  <ChevronRight size={13} aria-hidden="true" />
                </button>
              </div>
            </section>
          </div>
        )}
      </div>
    </aside>
  );
};

export default AgentControlPanel;
