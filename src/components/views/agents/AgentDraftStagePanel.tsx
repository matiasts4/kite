import React, { useRef } from 'react';
import {
  SparklesIcon,
  CheckIcon,
  CloseIcon,
  RotateCcwIcon,
  ArrowLeftIcon,
} from './agentIcons';
import { useMessages } from '../../../lib/i18n';
import { agentControlPanelMessages } from '../../../lib/i18n/messages/agentControlPanel';
import { agentShellHubMessages } from '../../../lib/i18n/messages/agentShellHub';
import { SelectMenu } from '../../ui/SelectMenu';
import { getEngineDisplayName } from './engineMetadata';
import {
  workspaceLabel,
  workspaceSelectRows,
  type WorkspaceLike,
} from './agentWorkspace';
import { SPECIALIST_AGENT_PRESETS, type SpecialistAgentPreset } from './agentPresets';

export interface AgentDraftResult {
  requestId: string;
  draft: { name: string; brief: string };
}

export type DraftStage =
  | { kind: 'idle'; seed: string }
  | { kind: 'drafting'; requestId: string; seed: string; cancelling: boolean }
  | {
      kind: 'ready';
      requestId: string;
      seed: string;
      draft: { name: string; brief: string };
      accepting: boolean;
      abandoning: boolean;
      error: string | null;
    }
  | { kind: 'cleanupRequired'; message: string; retrying: boolean }
  | { kind: 'error'; seed: string; message: string };

export interface AgentDraftStagePanelProps {
  stage: DraftStage;
  engine: string;
  workspaces?: WorkspaceLike[];
  selectedWorkspaceId?: string;
  onSelectWorkspaceId?: (id: string) => void;
  error: string | null;
  onStartDraft: (seedText: string) => void;
  onCancelDraft: () => void;
  onAbandonReady: (closeAfter: boolean) => void;
  onAcceptReady: () => void;
  onRetryCleanup: () => void;
  onBackToDetails: () => void;
  onUpdateDraftName: (name: string) => void;
  onUpdateDraftBrief: (brief: string) => void;
  onSelectPresetForDraft: (preset: SpecialistAgentPreset) => void;
}

export const AgentDraftStagePanel: React.FC<AgentDraftStagePanelProps> = ({
  stage,
  engine,
  workspaces = [],
  selectedWorkspaceId = '',
  onSelectWorkspaceId,
  error,
  onStartDraft,
  onCancelDraft,
  onAbandonReady,
  onAcceptReady,
  onRetryCleanup,
  onBackToDetails,
  onUpdateDraftName,
  onUpdateDraftBrief,
  onSelectPresetForDraft,
}) => {
  const { t } = useMessages(agentControlPanelMessages);
  const { t: tHub } = useMessages(agentShellHubMessages);
  const seedInputRef = useRef<HTMLTextAreaElement>(null);

  const renderWorkspaceSelector = () => {
    if (!workspaces.length || !onSelectWorkspaceId) return null;
    const selectedWs = workspaces.find((w) => w.id === selectedWorkspaceId);
    return (
      <div className="form-field" style={{ marginTop: '8px' }}>
        <label>{tHub('galleryProjectLabel')}</label>
        <SelectMenu
          variant="field"
          label={tHub('galleryProjectLabel')}
          value={selectedWorkspaceId || '__home__'}
          triggerLabel={
            selectedWorkspaceId === '__home__' || !selectedWorkspaceId
              ? tHub('galleryProjectHomeOnly')
              : workspaceLabel(selectedWs) || selectedWorkspaceId
          }
          rows={[
            ...workspaceSelectRows(workspaces),
            { id: '__home__', title: tHub('galleryProjectHomeOnly') },
          ]}
          onSelect={(id) => onSelectWorkspaceId(id)}
        />
      </div>
    );
  };

  if (stage.kind === 'idle') {
    return (
      <form
        className="ai-create-stage"
        data-state="idle"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            void onStartDraft(String(fd.get('seed') ?? ''));
          }
        }}
        onSubmit={(e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          void onStartDraft(String(fd.get('seed') ?? ''));
        }}
      >
        <div className="ai-create-stage__scroll">
          <div className="ai-create-stage__column">
            <div className="ai-create-stage__intro">
              <span aria-hidden="true" className="ai-create-stage__mark">
                <SparklesIcon size={22} />
              </span>
              <div>
                <h2>{t('draftIdleHeading')}</h2>
                <p>
                  {t('draftIdleDescription')}
                </p>
              </div>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '4px' }}>
              {SPECIALIST_AGENT_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className="secondary-button"
                  style={{ height: '24px', fontSize: '11px', padding: '0 8px' }}
                  onClick={() => {
                    if (seedInputRef.current) {
                      seedInputRef.current.value = `${preset.roleBadge}: ${preset.summary}`;
                      seedInputRef.current.focus();
                    }
                    onSelectPresetForDraft(preset);
                  }}
                >
                  + {preset.roleBadge}
                </button>
              ))}
            </div>

            <label htmlFor="agent-ai-seed">{t('draftIdleSeedLabel')}</label>
            <textarea
              ref={seedInputRef}
              defaultValue={stage.seed}
              id="agent-ai-seed"
              maxLength={8192}
              name="seed"
              rows={7}
              placeholder={t('draftIdleSeedPlaceholder')}
            />
            <p className="ai-create-stage__engine">
              {t('draftIdleEnginePrefix')} <strong>{getEngineDisplayName(engine)}</strong>.
            </p>
            {renderWorkspaceSelector()}
            {error ? (
              <p className="form-error" role="alert">
                {error}
              </p>
            ) : null}
          </div>
        </div>
        <footer className="agent-editor__footer">
          <p>{t('draftIdleFooterHint')}</p>
          <button
            type="button"
            className="secondary-button action-button--row"
            onClick={onBackToDetails}
          >
            <span aria-hidden="true" className="action-button__icon">
              <ArrowLeftIcon />
            </span>
            {t('draftBackToDetails')}
          </button>
          <button type="submit" className="primary-button action-button--row">
            <span aria-hidden="true" className="action-button__icon">
              <SparklesIcon strokeWidth={2.25} />
            </span>
            {t('draftStartButton')}
          </button>
        </footer>
      </form>
    );
  }

  if (stage.kind === 'drafting') {
    return (
      <div aria-busy="true" className="ai-create-stage ai-create-stage--center" data-state="drafting">
        <div aria-live="polite" className="ai-create-stage__working" role="status">
          <span aria-hidden="true" className="loading-spinner ai-create-stage__spinner" />
          <h2>{stage.cancelling ? t('draftingCancellingHeading') : t('draftingWorkingHeading')}</h2>
          <p>
            {stage.cancelling ? t('draftingCancellingDesc') : t('draftingWorkingDesc')}
          </p>
        </div>
        <footer className="agent-editor__footer">
          <p>{t('draftingFooterHint')}</p>
          <button
            type="button"
            className="secondary-button action-button--row"
            disabled={stage.cancelling}
            onClick={onCancelDraft}
          >
            {stage.cancelling ? t('draftingCancellingButton') : t('draftingCancelButton')}
          </button>
        </footer>
      </div>
    );
  }

  if (stage.kind === 'ready') {
    return (
      <div className="ai-create-stage" data-state="ready">
        <div className="ai-create-stage__scroll">
          <div className="ai-create-stage__column ai-create-stage__column--ready">
            <div aria-live="polite" className="ai-create-stage__ready-heading" role="status">
              <span aria-hidden="true">
                <CheckIcon size={16} />
              </span>
              <div>
                <h2>{t('draftReadyHeading', { name: stage.draft.name })}</h2>
                <p>{t('draftReadySubtitle')}</p>
              </div>
            </div>
            <div className="ai-draft-preview" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div>
                <span>{t('draftReadyNameLabel')}</span>
                <input
                  type="text"
                  className="ui-field"
                  aria-label={t('draftReadyNameLabel')}
                  value={stage.draft.name}
                  onChange={(e) => onUpdateDraftName(e.target.value)}
                  style={{ marginTop: '4px', width: '100%' }}
                />
              </div>
              <div>
                <span>{t('draftReadyBriefLabel')}</span>
                <textarea
                  className="ui-field ui-field--area"
                  aria-label={t('draftReadyBriefLabel')}
                  rows={6}
                  value={stage.draft.brief}
                  onChange={(e) => onUpdateDraftBrief(e.target.value)}
                  style={{ marginTop: '4px', width: '100%' }}
                />
              </div>
              <div>
                <span>{t('draftReadyPoweredByLabel')}</span>
                <strong>{getEngineDisplayName(engine)}</strong>
              </div>
              {renderWorkspaceSelector()}
            </div>
            {stage.error ? (
              <p className="form-error" role="alert">
                {stage.error}
              </p>
            ) : null}
          </div>
        </div>
        <footer className="agent-editor__footer">
          <p>{t('draftReadyFooterHint')}</p>
          <button
            type="button"
            className="secondary-button action-button--row"
            disabled={stage.accepting || stage.abandoning}
            onClick={() => onAbandonReady(false)}
          >
            {stage.abandoning ? t('draftReadyCleaningUp') : t('draftReadyDiscard')}
          </button>
          <button
            type="button"
            className="primary-button action-button--row"
            disabled={stage.accepting || stage.abandoning || !stage.draft.name.trim()}
            onClick={onAcceptReady}
          >
            {stage.accepting ? <span aria-hidden="true" className="button-spinner" /> : null}
            {stage.accepting ? t('draftReadySaving') : t('draftReadyAccept')}
          </button>
        </footer>
      </div>
    );
  }

  if (stage.kind === 'cleanupRequired') {
    return (
      <div className="ai-create-stage ai-create-stage--center" data-state="cleanup-required">
        <div aria-live="assertive" className="ai-create-stage__problem" role="alert">
          <RotateCcwIcon size={22} />
          <h2>{t('draftCleanupHeading')}</h2>
          <p>{stage.message}</p>
          <p>{t('draftCleanupDesc')}</p>
          <button
            type="button"
            className="primary-button"
            disabled={stage.retrying}
            onClick={onRetryCleanup}
          >
            <RotateCcwIcon size={13} />
            {stage.retrying ? t('draftCleanupRetrying') : t('draftCleanupRetry')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="ai-create-stage ai-create-stage--center" data-state="error">
      <div aria-live="assertive" className="ai-create-stage__problem" role="alert">
        <CloseIcon size={22} />
        <h2>{t('draftErrorHeading')}</h2>
        <p>{stage.message}</p>
        <div className="ai-create-stage__problem-actions">
          <button
            type="button"
            className="secondary-button"
            onClick={onBackToDetails}
          >
            {t('draftBackToDetails')}
          </button>
          <button
            type="button"
            className="primary-button"
            onClick={() => onStartDraft(stage.seed)}
          >
            <RotateCcwIcon size={13} />
            {t('draftErrorTryAgain')}
          </button>
        </div>
      </div>
    </div>
  );
};
