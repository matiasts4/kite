import React from 'react';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { useMessages } from '../../../../lib/i18n';
import { agentBotStudioMessages } from '../../../../lib/i18n/messages/agentBotStudio';
import type { ProactivePosture } from '../../../../types';
import type { agentShellHubMessages } from '../../../../lib/i18n/messages/agentShellHub';

export type AgentCreateCustomStep = 'visual' | 'configure';

type AgentShellHubKey = keyof typeof agentShellHubMessages.en;

export const CREATE_PROACTIVE_POSTURE_OPTIONS: ReadonlyArray<{
  id: ProactivePosture;
  labelKey: AgentShellHubKey;
  hintKey: AgentShellHubKey;
  descKey: AgentShellHubKey;
}> = [
  {
    id: 'on_demand',
    labelKey: 'postureOnDemandLabel',
    hintKey: 'postureOnDemandHint',
    descKey: 'postureOnDemandDesc',
  },
  {
    id: 'proactive',
    labelKey: 'postureProactiveLabel',
    hintKey: 'postureProactiveHint',
    descKey: 'postureProactiveDesc',
  },
  {
    id: 'autonomous',
    labelKey: 'postureAutonomousLabel',
    hintKey: 'postureAutonomousHint',
    descKey: 'postureAutonomousDesc',
  },
];

export interface CreateCustomStepBarProps {
  step: AgentCreateCustomStep;
  disabled?: boolean;
  onChangeStep: (next: AgentCreateCustomStep) => void;
}

export const CreateCustomStepBar: React.FC<CreateCustomStepBarProps> = ({
  step,
  disabled = false,
  onChangeStep,
}) => {
  const { t } = useMessages(agentBotStudioMessages);

  return (
    <div className="agent-create-stepper" data-testid="agent-create-stepper">
      <div className="agent-create-stepper__pills" role="group" aria-label={t('tabsAria')}>
        <button
          type="button"
          aria-pressed={step === 'visual'}
          data-testid="agent-create-step-visual"
          className={`agent-create-stepper__pill${
            step === 'visual' ? ' agent-create-stepper__pill--active' : ''
          }`}
          disabled={disabled}
          onClick={() => onChangeStep('visual')}
        >
          {t('createStepVisual')}
        </button>
        <button
          type="button"
          aria-pressed={step === 'configure'}
          data-testid="agent-create-step-configure"
          className={`agent-create-stepper__pill${
            step === 'configure' ? ' agent-create-stepper__pill--active' : ''
          }`}
          disabled={disabled}
          onClick={() => onChangeStep('configure')}
        >
          {t('createStepConfigure')}
        </button>
      </div>

      <div className="agent-create-stepper__actions">
        {step === 'visual' ? (
          <>
            <button
              type="button"
              className="secondary-button action-button--row"
              data-testid="agent-create-step-skip"
              disabled={disabled}
              onClick={() => onChangeStep('configure')}
            >
              {t('createStepSkipBtn')}
            </button>
            <button
              type="button"
              className="primary-button action-button--row"
              data-testid="agent-create-step-next"
              disabled={disabled}
              onClick={() => onChangeStep('configure')}
            >
              <span>{t('createStepNextBtn')}</span>
              <ArrowRight size={13} aria-hidden="true" />
            </button>
          </>
        ) : (
          <button
            type="button"
            className="secondary-button action-button--row"
            data-testid="agent-create-step-back"
            disabled={disabled}
            onClick={() => onChangeStep('visual')}
          >
            <ArrowLeft size={13} aria-hidden="true" />
            <span>{t('createStepBackBtn')}</span>
          </button>
        )}
      </div>
    </div>
  );
};
