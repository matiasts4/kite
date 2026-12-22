import React from 'react';
import { ChevronRight } from 'lucide-react';
import type { ProactivePosture, RoutineItem } from '../../../../types';
import type { CockpitSettingsSubpageId } from '../../../../lib/agentCockpit/cockpitSettingsNav';
import type { agentControlPanelMessages } from '../../../../lib/i18n/messages/agentControlPanel';
import type { AgentControlPanelModule } from '../AgentControlPanel';

type AgentControlPanelMessageKey = keyof typeof agentControlPanelMessages.en;

export interface PostureOption {
  id: ProactivePosture;
  labelKey: AgentControlPanelMessageKey;
  descriptionKey: AgentControlPanelMessageKey;
}

export interface CockpitSettingsSubpageRendererProps {
  subpage: CockpitSettingsSubpageId;
  displayName: string;
  brief: string;
  engineLabel: string;
  defaultModel: string;
  defaultMode: string;
  postureState: ProactivePosture;
  postureOptions: readonly PostureOption[];
  savingPosture: boolean;
  memoryCount: number | null;
  skillsCount: number;
  packCount: number;
  routines: readonly RoutineItem[];
  t: (key: AgentControlPanelMessageKey) => string;
  onSelectPosture: (posture: ProactivePosture) => void;
  onOpenModule: (module: AgentControlPanelModule) => void;
  onInspectLearnings?: () => void;
  onOpenRoutines?: () => void;
  onOpenDryRunEval: () => void;
  onOpenBundleModal: () => void;
  onStartVoiceCall?: () => void;
  onEmergencyStop?: () => void;
}

function SubpageCard({
  heading,
  body,
  actions,
}: {
  heading: string;
  body: string;
  actions: React.ReactNode;
}) {
  return (
    <section className="agent-overview-card">
      <div className="agent-overview-card__head">
        <span className="agent-overview-card__eyebrow">{heading}</span>
      </div>
      <p className="agent-overview-fallback">{body}</p>
      <div className="agent-overview-actions">{actions}</div>
    </section>
  );
}

export const CockpitSettingsSubpageRenderer: React.FC<CockpitSettingsSubpageRendererProps> = ({
  subpage,
  displayName,
  brief,
  engineLabel,
  defaultModel,
  defaultMode,
  postureState,
  postureOptions,
  savingPosture,
  memoryCount,
  skillsCount,
  packCount,
  routines,
  t,
  onSelectPosture,
  onOpenModule,
  onInspectLearnings,
  onOpenRoutines,
  onOpenDryRunEval,
  onOpenBundleModal,
  onStartVoiceCall,
  onEmergencyStop,
}) => {
  if (subpage === 'identity') {
    return (
      <SubpageCard
        heading={displayName}
        body={brief}
        actions={
          <>
            <button type="button" className="agent-overview-action-btn" onClick={() => onOpenModule('settings')}>
              <span>Identity & Character Pack</span>
              <ChevronRight size={13} aria-hidden="true" />
            </button>
            <button type="button" className="agent-overview-action-btn" onClick={onOpenBundleModal}>
              <span>{t('overviewActionAgentBundle')}</span>
              <ChevronRight size={13} aria-hidden="true" />
            </button>
          </>
        }
      />
    );
  }

  if (subpage === 'engine') {
    return (
      <SubpageCard
        heading={engineLabel}
        body={`${defaultModel} · ${defaultMode}`}
        actions={
          <>
            <button type="button" className="agent-overview-action-btn" onClick={() => onOpenModule('settings')}>
              <span>Engine & Model Settings</span>
              <ChevronRight size={13} aria-hidden="true" />
            </button>
            <button type="button" className="agent-overview-action-btn" onClick={onOpenDryRunEval}>
              <span>{t('overviewActionDryRunEval')}</span>
              <ChevronRight size={13} aria-hidden="true" />
            </button>
          </>
        }
      />
    );
  }

  if (subpage === 'autonomy') {
    return (
      <SubpageCard
        heading={t('overviewPostureHeading')}
        body={`Posture: ${postureState}`}
        actions={
          <>
            <div className="agent-posture-selector" role="radiogroup" aria-label={t('overviewPostureRadiogroupAriaLabel')}>
              {postureOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={postureState === opt.id}
                  disabled={savingPosture}
                  className={`agent-posture-card${postureState === opt.id ? ' agent-posture-card--active' : ''}`}
                  onClick={() => onSelectPosture(opt.id)}
                >
                  <span className="agent-posture-card__label">{t(opt.labelKey)}</span>
                </button>
              ))}
            </div>
            <button type="button" className="agent-overview-action-btn" onClick={() => onOpenModule('settings')}>
              <span>{t('overviewActionSettingsPolicies')}</span>
              <ChevronRight size={13} aria-hidden="true" />
            </button>
          </>
        }
      />
    );
  }

  if (subpage === 'memory') {
    return (
      <SubpageCard
        heading={t('overviewKnowledgeHeading')}
        body={`${memoryCount ?? 0} memory notes · ${skillsCount} skills · ${packCount} packs`}
        actions={
          <>
            <button type="button" className="agent-overview-action-btn" onClick={() => onOpenModule('memory')}>
              <span>{t('overviewOpenMemory')}</span>
              <ChevronRight size={13} aria-hidden="true" />
            </button>
            <button type="button" className="agent-overview-action-btn" onClick={() => onOpenModule('skills')}>
              <span>{t('overviewOpenSkills')}</span>
              <ChevronRight size={13} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="agent-overview-action-btn"
              onClick={() => (onInspectLearnings ? onInspectLearnings() : onOpenModule('memory'))}
            >
              <span>{t('overviewInspectLearnings')}</span>
              <ChevronRight size={13} aria-hidden="true" />
            </button>
          </>
        }
      />
    );
  }

  if (subpage === 'voice') {
    return (
      <SubpageCard
        heading="Voice & Argos"
        body="Voice handoff and group room routing stay active while chat stays mounted."
        actions={
          <>
            {onStartVoiceCall && (
              <button type="button" className="agent-overview-action-btn" onClick={onStartVoiceCall}>
                <span>Start Voice Call</span>
                <ChevronRight size={13} aria-hidden="true" />
              </button>
            )}
            <button type="button" className="agent-overview-action-btn" onClick={() => onOpenModule('groups')}>
              <span>{t('overviewActionGroupRooms')}</span>
              <ChevronRight size={13} aria-hidden="true" />
            </button>
          </>
        }
      />
    );
  }

  return (
    <SubpageCard
      heading="Routines & Safety"
      body={`${routines.filter((r) => r.enabled).length} active routines configured.`}
      actions={
        <>
          {onOpenRoutines && (
            <button type="button" className="agent-overview-action-btn" onClick={onOpenRoutines}>
              <span>{t('openRoutinesLabel')}</span>
              <ChevronRight size={13} aria-hidden="true" />
            </button>
          )}
          <button type="button" className="agent-overview-action-btn" onClick={() => onOpenModule('audit')}>
            <span>Audit Trail</span>
            <ChevronRight size={13} aria-hidden="true" />
          </button>
          {onEmergencyStop && (
            <button type="button" className="agent-overview-action-btn" onClick={onEmergencyStop}>
              <span>Emergency Stop</span>
              <ChevronRight size={13} aria-hidden="true" />
            </button>
          )}
        </>
      }
    />
  );
};
