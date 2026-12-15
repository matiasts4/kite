import React, { useCallback, useEffect, useState } from 'react';
import { useMessages } from '../../../../lib/i18n';
import { agentMemoryAutopilotMessages } from '../../../../lib/i18n/messages/agentMemoryAutopilot';
import {
  getAgentCalibration,
  saveAgentCalibration,
  type AgentCalibrationBundle,
} from '../../../../lib/ipc/agentHome';

export interface AgentCalibrationSectionProps {
  agentId?: string;
  agentName?: string;
  readOnly?: boolean;
}

export const AgentCalibrationSection: React.FC<AgentCalibrationSectionProps> = ({
  agentId,
  agentName,
  readOnly = false,
}) => {
  const { t } = useMessages(agentMemoryAutopilotMessages);
  const [bundle, setBundle] = useState<AgentCalibrationBundle | null>(null);
  const [globalDraft, setGlobalDraft] = useState<string>('');
  const [agentDraft, setAgentDraft] = useState<string>('');
  const [busyScope, setBusyScope] = useState<'load' | 'global' | 'agent' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const loadCalibration = useCallback(async () => {
    setBusyScope('load');
    setError(null);
    try {
      const next = await getAgentCalibration(agentId ?? null);
      setBundle(next);
      setGlobalDraft(next.globalMarkdown ?? '');
      setAgentDraft(next.agentMarkdown ?? '');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('calibrationLoadError'));
    } finally {
      setBusyScope(null);
    }
  }, [agentId, t]);

  useEffect(() => {
    void loadCalibration();
  }, [loadCalibration]);

  const handleSave = async (scope: 'global' | 'agent', e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    if (scope === 'agent' && !agentId) return;
    setBusyScope(scope);
    setError(null);
    setStatus(null);
    try {
      const content = scope === 'global' ? globalDraft : agentDraft;
      const updated = await saveAgentCalibration(scope, content, agentId ?? null);
      setBundle(updated);
      setGlobalDraft(updated.globalMarkdown ?? '');
      setAgentDraft(updated.agentMarkdown ?? '');
      setStatus(t('calibrationSaveSuccess'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('calibrationSaveError'));
    } finally {
      setBusyScope(null);
    }
  };

  const maxChars = bundle?.maxLayerChars ?? 1600;
  const resolvedAgentLabel = agentName?.trim() || agentId || t('thisAgent');
  const isBusy = busyScope !== null;

  return (
    <div className="agent-memory__room" id="agent-calibration-room" role="tabpanel">
      <div className="agent-mind-column agent-home__panel">
        <p className="agent-mind-lede">
          {t('calibrationLedePrefix')}
          <code>CALIBRATION.md</code>
          {t('calibrationLedeSuffix')}
        </p>

        {error ? (
          <p className="agent-feedback agent-feedback--error" role="alert">
            {error}
          </p>
        ) : null}

        {status ? (
          <p className="agent-home__status" role="status">
            {status}
          </p>
        ) : null}

        <form className="ui-card agent-home__card" onSubmit={(e) => void handleSave('global', e)}>
          <div className="agent-home__header">
            <h2 className="agent-home__title">{t('calibrationGlobalTitle')}</h2>
            <span className="agent-home__meta">
              {t('calibrationBudget', {
                used: [...globalDraft].length,
                max: maxChars,
              })}
            </span>
          </div>
          <label className="sr-only" htmlFor="agent-calibration-global-editor">
            {t('calibrationGlobalLabel')}
          </label>
          <textarea
            id="agent-calibration-global-editor"
            className="agent-home__textarea"
            aria-label={t('calibrationGlobalLabel')}
            placeholder={t('calibrationGlobalPlaceholder')}
            value={globalDraft}
            disabled={isBusy || readOnly}
            onChange={(e) => setGlobalDraft(e.currentTarget.value)}
          />
          <div className="agent-home__actions">
            <button
              type="submit"
              className="primary-button"
              disabled={isBusy || readOnly}
            >
              {busyScope === 'global' ? t('saving') : t('calibrationSaveGlobal')}
            </button>
          </div>
        </form>

        <form className="ui-card agent-home__card" onSubmit={(e) => void handleSave('agent', e)}>
          <div className="agent-home__header">
            <h2 className="agent-home__title">
              {t('calibrationAgentTitle', { agent: resolvedAgentLabel })}
            </h2>
            <span className="agent-home__meta">
              {t('calibrationBudget', {
                used: [...agentDraft].length,
                max: maxChars,
              })}
            </span>
          </div>
          <label className="sr-only" htmlFor="agent-calibration-agent-editor">
            {t('calibrationAgentLabel')}
          </label>
          <textarea
            id="agent-calibration-agent-editor"
            className="agent-home__textarea"
            aria-label={t('calibrationAgentLabel')}
            placeholder={t('calibrationAgentPlaceholder')}
            value={agentDraft}
            disabled={isBusy || readOnly || !agentId}
            onChange={(e) => setAgentDraft(e.currentTarget.value)}
          />
          <div className="agent-home__actions">
            <button
              type="submit"
              className="primary-button"
              disabled={isBusy || readOnly || !agentId}
            >
              {busyScope === 'agent' ? t('saving') : t('calibrationSaveAgent')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
