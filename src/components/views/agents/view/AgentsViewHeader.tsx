import React from 'react';
import {
  Brain,
  Inbox,
  MessagesSquare,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Wand2,
  X,
} from 'lucide-react';
import { useMessages } from '../../../../lib/i18n';
import { agentShellHubMessages } from '../../../../lib/i18n/messages/agentShellHub';
import type { AgentProfile } from '../../../../types';
import { AgentAvatar } from '../../../AgentAvatar';
import type { FullAgentProfile } from '../types';
import type { AgentViewMode } from './agentsViewTypes';

export interface AgentsViewHeaderProps {
  selectedAgent: AgentProfile;
  profile: FullAgentProfile | null;
  viewMode: AgentViewMode;
  isLlm: boolean;
  currentRunningCount: number;
  inspectorVisible: boolean;
  needsYouCount: number;
  sensitiveApprovalCount: number;
  sensitiveModules: string[];
  pendingSuggestionsCount: number;
  memoryNoteCount: number;
  skillsCount: number;
  lastAutomationSubTab: 'playbooks' | 'audit';
  setViewMode: (mode: AgentViewMode) => void;
  handleSelectTab: (tab: AgentViewMode) => void;
  handleToggleInspector: () => void;
  handleToggleSettings: () => void;
  onClearSelectedSkill: () => void;
}

export const AgentsViewHeader: React.FC<AgentsViewHeaderProps> = ({
  selectedAgent,
  profile,
  viewMode,
  isLlm,
  currentRunningCount,
  inspectorVisible,
  needsYouCount,
  sensitiveApprovalCount,
  sensitiveModules,
  pendingSuggestionsCount,
  memoryNoteCount,
  skillsCount,
  lastAutomationSubTab,
  setViewMode,
  handleSelectTab,
  handleToggleInspector,
  handleToggleSettings,
  onClearSelectedSkill,
}) => {
  const { t } = useMessages(agentShellHubMessages);

  return (
    <>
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
                                  { count: sensitiveApprovalCount, modules: sensitiveModules.join(', ') },
                                )
                              : t(
                                  sensitiveApprovalCount === 1
                                    ? 'sensitiveApprovalOne'
                                    : 'sensitiveApprovalMany',
                                  { count: sensitiveApprovalCount },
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
                          { count: pendingSuggestionsCount },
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
                onClearSelectedSkill();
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
    </>
  );
};
