import React from 'react';
import {
  AlertCircle,
  BookOpen,
  Brain,
  ChevronRight,
  FlaskConical,
  FolderGit2,
  Hand,
  MessagesSquare,
  Package,
  Settings,
  ShieldAlert,
  Wand2,
} from 'lucide-react';
import type { ProactivePosture } from '../../../../types';
import type { AgentLearningSummary } from '../../../../lib/ipc/agentLearning';
import type { agentControlPanelMessages } from '../../../../lib/i18n/messages/agentControlPanel';
import { formatLearningSourceLabel } from '../AgentLearningPanel';
import type { AgentControlPanelModule } from '../AgentControlPanel';
import type { AgentMindSnapshot, KnowledgePackSnapshot } from '../types';

type AgentControlPanelMessageKey = keyof typeof agentControlPanelMessages.en;

export interface OverviewPostureOption {
  id: ProactivePosture;
  labelKey: AgentControlPanelMessageKey;
  descriptionKey: AgentControlPanelMessageKey;
  Icon: typeof Hand;
}

export interface AgentOverviewTabProps {
  t: (key: AgentControlPanelMessageKey, params?: Record<string, string | number>) => string;
  needsYouCount: number;
  sensitiveApprovalCount: number;
  sensitiveModules: string[];
  displayName: string;
  brief: string;
  engineLabel: string;
  defaultModel: string;
  defaultMode: string;
  postureOptions: readonly OverviewPostureOption[];
  postureState: ProactivePosture;
  savingPosture: boolean;
  postureError: string | null;
  postureRadioRefs: React.MutableRefObject<Array<HTMLButtonElement | null>>;
  isEvolutionEnabled: boolean;
  enablingEvolution: boolean;
  evolutionEnableError: string | null;
  mind?: AgentMindSnapshot | null;
  memoryCount: number | null;
  packCount: number;
  knowledgeSnapshot: KnowledgePackSnapshot | null;
  visibleSkills: NonNullable<AgentMindSnapshot['skills']>;
  hiddenSkillsCount: number;
  visibleLinkedRefs: string[];
  hiddenLinkedCount: number;
  skillsLength: number;
  linkedSkillRefsLength: number;
  soulPreview: string;
  learningSummary: AgentLearningSummary | null;
  places: string[];
  workspaceFallbackNote: string;
  formatLinkedSkillLabel: (refKey: string) => string;
  onReviewApprovals: () => void;
  onSelectPosture: (posture: ProactivePosture) => void;
  onPostureKeyDown: (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => void;
  onEnableEvolution: () => void;
  onOpenModule: (module: AgentControlPanelModule) => void;
  onInspectLearnings?: () => void;
  onOpenDryRunEval: () => void;
  onOpenBundleModal: () => void;
}

export const AgentOverviewTab: React.FC<AgentOverviewTabProps> = ({
  t,
  needsYouCount,
  sensitiveApprovalCount,
  sensitiveModules,
  displayName,
  brief,
  engineLabel,
  defaultModel,
  defaultMode,
  postureOptions,
  postureState,
  savingPosture,
  postureError,
  postureRadioRefs,
  isEvolutionEnabled,
  enablingEvolution,
  evolutionEnableError,
  mind,
  memoryCount,
  packCount,
  knowledgeSnapshot,
  visibleSkills,
  hiddenSkillsCount,
  visibleLinkedRefs,
  hiddenLinkedCount,
  skillsLength,
  linkedSkillRefsLength,
  soulPreview,
  learningSummary,
  places,
  workspaceFallbackNote,
  formatLinkedSkillLabel,
  onReviewApprovals,
  onSelectPosture,
  onPostureKeyDown,
  onEnableEvolution,
  onOpenModule,
  onInspectLearnings,
  onOpenDryRunEval,
  onOpenBundleModal,
}) => {
  return (
    <div className="agent-control-panel__overview">
      {(needsYouCount > 0 || sensitiveApprovalCount > 0) && (
        <section
          className={`agent-overview-approvals-banner${
            sensitiveApprovalCount > 0 ? ' agent-overview-approvals-banner--sensitive' : ''
          }`}
          data-testid="control-panel-overview-approvals-banner"
          aria-label={t('overviewApprovalsAriaLabel')}
        >
          <div className="agent-overview-approvals-banner__info">
            {sensitiveApprovalCount > 0 ? (
              <ShieldAlert size={14} aria-hidden="true" />
            ) : (
              <AlertCircle size={14} aria-hidden="true" />
            )}
            <div className="agent-overview-approvals-banner__copy">
              <strong>
                {sensitiveApprovalCount > 0
                  ? t(
                      sensitiveApprovalCount === 1
                        ? 'overviewSensitiveWaitingOne'
                        : 'overviewSensitiveWaitingMany',
                      { count: sensitiveApprovalCount },
                    )
                  : t(
                      needsYouCount === 1
                        ? 'overviewDecisionsWaitingOne'
                        : 'overviewDecisionsWaitingMany',
                      { count: needsYouCount },
                    )}
              </strong>
              {sensitiveApprovalCount > 0 && sensitiveModules.length > 0 ? (
                <span>
                  {t('overviewProtectedModules', {
                    modules: sensitiveModules.join(', '),
                  })}
                </span>
              ) : null}
            </div>
          </div>
          <button
            type="button"
            className="agent-overview-approvals-banner__btn"
            onClick={onReviewApprovals}
          >
            {t('overviewReviewAction')}
          </button>
        </section>
      )}
      <section className="agent-overview-card agent-overview-card--identity" aria-label={t('overviewIdentityAriaLabel')}>
        <div className="agent-overview-card__head">
          <span className="agent-overview-card__eyebrow">{t('overviewIdentityHeading')}</span>
          <span className="agent-overview-card__engine-pill">{engineLabel}</span>
        </div>
        <h3 className="agent-overview-card__name">{displayName}</h3>
        <p className="agent-overview-card__purpose">{brief}</p>
        <div className="agent-overview-card__meta-grid">
          <div className="agent-overview-card__meta-item"><span>{t('overviewModelLabel')}</span><strong title={defaultModel}>{defaultModel}</strong></div>
          <div className="agent-overview-card__meta-item"><span>{t('overviewModeLabel')}</span><strong title={defaultMode}>{defaultMode}</strong></div>
        </div>
      </section>

      <section className="agent-overview-card agent-overview-card--posture" aria-label={t('overviewPostureAriaLabel')}>
        <div className="agent-overview-card__head">
          <span className="agent-overview-card__eyebrow">{t('overviewPostureHeading')}</span>
          {savingPosture ? <span className="agent-overview-card__saving-status">{t('overviewPostureSaving')}</span> : null}
        </div>
        <div className="agent-posture-selector" role="radiogroup" aria-label={t('overviewPostureRadiogroupAriaLabel')} data-testid="control-panel-proactive-posture">
          {postureOptions.map((opt, idx) => {
            const active = postureState === opt.id;
            const OptionIcon = opt.Icon;
            return (
              <button
                key={opt.id}
                ref={(el) => { postureRadioRefs.current[idx] = el; }}
                type="button" role="radio" aria-checked={active} tabIndex={active ? 0 : -1} disabled={savingPosture}
                data-testid={`proactive-posture-${opt.id}`} data-posture={opt.id}
                className={`agent-posture-card${active ? ' agent-posture-card--active' : ''}`}
                title={t(opt.descriptionKey)}
                onClick={() => onSelectPosture(opt.id)}
                onKeyDown={(e) => onPostureKeyDown(e, idx)}
              >
                <span className="agent-posture-card__dot" aria-hidden="true" />
                <span className="agent-posture-card__icon" aria-hidden="true"><OptionIcon size={15} strokeWidth={1.75} /></span>
                <span className="agent-posture-card__label">{t(opt.labelKey)}</span>
              </button>
            );
          })}
        </div>
        <div className="agent-posture-detail" data-testid="agent-posture-detail" data-posture={postureState}>
          <p className="agent-posture-detail__copy">
            {(() => {
              const activeOpt = postureOptions.find((opt) => opt.id === postureState);
              return activeOpt ? t(activeOpt.descriptionKey) : null;
            })()}
          </p>
        </div>
        {postureError ? <p className="agent-feedback agent-feedback--error" role="alert">{postureError}</p> : null}
      </section>

      {!isEvolutionEnabled && (
        <section className="agent-overview-card" data-testid="control-panel-enable-evolution-card" aria-label={t('overviewEvolutionAriaLabel')}>
          <div className="agent-overview-card__head">
            <span className="agent-overview-card__eyebrow">{t('overviewEvolutionHeading')}</span>
            <button type="button" className="primary-button agent-evolution-btn-sm" data-testid="control-panel-enable-evolution" disabled={enablingEvolution} onClick={onEnableEvolution}>
              {enablingEvolution ? t('overviewEnablingEvolutionBtn') : t('overviewEnableEvolutionBtn')}
            </button>
          </div>
          <p className="agent-overview-fallback">{t('overviewEvolutionDescription')}</p>
          {evolutionEnableError ? <p className="agent-feedback agent-feedback--error" role="alert">{evolutionEnableError}</p> : null}
        </section>
      )}

      <section className="agent-overview-card" aria-label={t('overviewKnowledgeAriaLabel')}>
        <div className="agent-overview-card__head"><span className="agent-overview-card__eyebrow">{t('overviewKnowledgeHeading')}</span></div>
        <div className="agent-overview-stats">
          <button type="button" className="agent-overview-stat" onClick={() => onOpenModule('memory')}>
            <Brain size={13} aria-hidden="true" />
            <span>{memoryCount === null ? t('overviewOpenMemory') : t(memoryCount === 1 ? 'overviewMemoryNoteOne' : 'overviewMemoryNoteMany', { count: memoryCount })}</span>
          </button>
          <button
            type="button"
            className="agent-overview-stat"
            title={knowledgeSnapshot?.totalChunks ? t('overviewKnowledgeChunksTitle', { count: knowledgeSnapshot.totalChunks }) : t('overviewKnowledgeManageTitle')}
            onClick={() => onOpenModule('memory')}
          >
            <BookOpen size={13} aria-hidden="true" />
            <span>{packCount > 0 ? t(packCount === 1 ? 'overviewKnowledgePackOne' : 'overviewKnowledgePackMany', { count: packCount }) : t('overviewKnowledgePacksEmpty')}</span>
          </button>
        </div>
        <div className="agent-overview-chips">
          {visibleSkills.map((skill) => (
            <button key={skill.id} type="button" className="agent-overview-chip" title={skill.description || skill.name} onClick={() => onOpenModule('skills')}>
              <Wand2 size={12} aria-hidden="true" /><span>{skill.name}</span>
            </button>
          ))}
          {hiddenSkillsCount > 0 && (
            <button type="button" className="agent-overview-chip" onClick={() => onOpenModule('skills')}>
              <span>{t('overviewMoreSkills', { count: hiddenSkillsCount })}</span>
            </button>
          )}
          {visibleLinkedRefs.map((refKey) => (
            <button key={`linked:${refKey}`} type="button" className="agent-overview-chip" title={refKey} onClick={() => onOpenModule('skills')}>
              <Wand2 size={12} aria-hidden="true" /><span>{formatLinkedSkillLabel(refKey)}</span><span className="agent-overview-chip__tag">{t('overviewSkillLinkedTag')}</span>
            </button>
          ))}
          {hiddenLinkedCount > 0 && (
            <button type="button" className="agent-overview-chip" onClick={() => onOpenModule('skills')}>
              <span>{t('overviewMoreLinkedSkills', { count: hiddenLinkedCount })}</span>
            </button>
          )}
          {skillsLength === 0 && linkedSkillRefsLength === 0 && (
            <button type="button" className="agent-overview-chip" onClick={() => onOpenModule('skills')}>
              <Wand2 size={12} aria-hidden="true" /><span>{mind ? t('overviewZeroSkillsManage') : t('overviewOpenSkills')}</span>
            </button>
          )}
        </div>
        {soulPreview ? (
          <button type="button" className="agent-overview-soul" onClick={() => onOpenModule('memory')} title={t('overviewEditSoulTitle')}>
            <span className="agent-overview-soul__label">SOUL.md</span>
            <span className="agent-overview-soul__preview">{soulPreview}</span>
          </button>
        ) : null}
      </section>

      <section className="agent-overview-card" aria-label={t('overviewLearnedAriaLabel')}>
        <div className="agent-overview-card__head"><span className="agent-overview-card__eyebrow">{t('overviewLearnedHeading')}</span></div>
        <p className="agent-overview-learnings__counts" data-testid="overview-learnings-counts">
          {t('overviewLearnedCounts', { oddCount: learningSummary?.fromOddCount ?? 0, promptCount: learningSummary?.fromPromptCount ?? 0, pendingCount: learningSummary?.pendingReviewCount ?? 0 })}
        </p>
        {(() => {
          const topLearnings = (learningSummary?.recentEntries ?? [])
            .filter((entry) => entry.status === 'active' || entry.pinned)
            .sort((a, b) => Number(b.pinned) - Number(a.pinned)).slice(0, 3);
          if (topLearnings.length === 0) return <p className="agent-overview-fallback">{t('overviewLearnedEmpty')}</p>;
          return (
            <ul className="agent-overview-learnings__list">
              {topLearnings.map((entry) => (
                <li key={entry.id} className="agent-overview-learnings__item">
                  <div className="agent-overview-learnings__item-head">
                    <span className={`agent-overview-learnings__source agent-overview-learnings__source--${entry.sourceKind}`} title={entry.sourceRef}>{formatLearningSourceLabel(entry)}</span>
                    {entry.pinned ? <span className="agent-overview-chip__tag">{t('overviewLearnedPinnedTag')}</span> : null}
                  </div>
                  <span className="agent-overview-learnings__text">{entry.summary || entry.text}</span>
                </li>
              ))}
            </ul>
          );
        })()}
        <button type="button" className="agent-overview-learnings__inspect-btn" onClick={() => (onInspectLearnings ? onInspectLearnings() : onOpenModule('memory'))}>
          <span>{t('overviewInspectLearnings')}</span><ChevronRight size={13} aria-hidden="true" />
        </button>
      </section>

      <section className="agent-overview-card" aria-label={t('overviewWorkspacesAriaLabel')}>
        <div className="agent-overview-card__head"><span className="agent-overview-card__eyebrow">{t('overviewWorkspacesHeading')}</span></div>
        {places.length > 0 ? (
          <div className="agent-overview-chips">
            {places.map((place) => (
              <span key={place} className="agent-overview-place" title={place}><FolderGit2 size={12} aria-hidden="true" /><span>{place}</span></span>
            ))}
          </div>
        ) : <p className="agent-overview-fallback">{workspaceFallbackNote}</p>}
      </section>

      <section className="agent-overview-card" aria-label={t('overviewQuickActionsAriaLabel')}>
        <div className="agent-overview-card__head"><span className="agent-overview-card__eyebrow">{t('overviewQuickActionsHeading')}</span></div>
        <div className="agent-overview-actions">
          <button type="button" className="agent-overview-action-btn" onClick={() => onOpenModule('groups')}>
            <span className="agent-overview-action-btn__lead"><MessagesSquare size={14} aria-hidden="true" /><span>{t('overviewActionGroupRooms')}</span></span><ChevronRight size={13} aria-hidden="true" />
          </button>
          <button type="button" className="agent-overview-action-btn" onClick={() => onOpenModule('settings')}>
            <span className="agent-overview-action-btn__lead"><Settings size={14} aria-hidden="true" /><span>{t('overviewActionSettingsPolicies')}</span></span><ChevronRight size={13} aria-hidden="true" />
          </button>
          <button type="button" className="agent-overview-action-btn" onClick={onOpenDryRunEval}>
            <span className="agent-overview-action-btn__lead"><FlaskConical size={14} aria-hidden="true" /><span>{t('overviewActionDryRunEval')}</span></span><ChevronRight size={13} aria-hidden="true" />
          </button>
          <button type="button" className="agent-overview-action-btn" onClick={onOpenBundleModal}>
            <span className="agent-overview-action-btn__lead"><Package size={14} aria-hidden="true" /><span>{t('overviewActionAgentBundle')}</span></span><ChevronRight size={13} aria-hidden="true" />
          </button>
        </div>
      </section>
    </div>
  );
};
