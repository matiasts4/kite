import React, { useState, useEffect } from 'react';
import { invokeCommand } from '../../../../lib/ipc';
import { useMessages } from '../../../../lib/i18n';
import { agentConfigSkillsMessages } from '../../../../lib/i18n/messages/agentConfigSkills';
import { SelectMenu } from '../../../ui/SelectMenu';
import { EffortPicker } from '../../chat/EffortPicker';
import { reconcileEffortForModel, resolveEffortChoicesForModel } from '../../chat/driverDeclaration';
import {
  supportsAgentChat,
  getEngineDisplayName,
} from '../engineMetadata';
import { engineToChatProvider, type ModelOption } from '../../chat/types';
import type { AgentSettingsDraft } from '../AgentSettingsTab';

export const AUTOMATIC_MODEL_ID = 'automatic';

export interface AgentModelDefaultsSectionProps {
  settingsDraft: AgentSettingsDraft;
  setSettingsDraft: React.Dispatch<React.SetStateAction<AgentSettingsDraft>>;
  setSettingsDirty: (dirty: boolean) => void;
  readOnly?: boolean;
  saving?: boolean;
}

export const AgentModelDefaultsSection: React.FC<AgentModelDefaultsSectionProps> = ({
  settingsDraft,
  setSettingsDraft,
  setSettingsDirty,
  readOnly = false,
  saving = false,
}) => {
  const { t } = useMessages(agentConfigSkillsMessages);
  const isChatCapableEngine = supportsAgentChat(settingsDraft.engine);
  const currentChatProvider = engineToChatProvider(settingsDraft.engine);
  const [liveModels, setLiveModels] = useState<ModelOption[]>([]);
  const [hasNoModels, setHasNoModels] = useState<boolean>(false);

  useEffect(() => {
    let mounted = true;
    setLiveModels([]);
    setHasNoModels(false);
    invokeCommand<{ models?: ModelOption[] }>('list_chat_provider_models', {
      provider: currentChatProvider,
      forceRefresh: false,
    })
      .then((res) => {
        if (!mounted) return;
        const models = Array.isArray(res?.models) ? res.models : [];
        setLiveModels(models.filter((model) => model.id && model.id !== AUTOMATIC_MODEL_ID));
        setHasNoModels(models.length === 0);
      })
      .catch(() => {
        if (!mounted) return;
        setLiveModels([]);
        setHasNoModels(true);
      });
    return () => {
      mounted = false;
    };
  }, [currentChatProvider]);

  const modelRows = [
    {
      id: AUTOMATIC_MODEL_ID,
      title: t('modelDefaultsAutoModelTitle'),
      detail: t('modelDefaultsAutoModelDetail'),
    },
    ...liveModels.map((model) => ({
      id: model.id,
      title: model.name,
      detail: model.description || t('modelDefaultsListedByProgram'),
    })),
  ];
  const selectedLiveModel = liveModels.find((model) => model.id === settingsDraft.defaultModel);

  return (
    <section className="agent-setting-group">
      <h2 className="agent-setting-label">{t('modelDefaultsHeading')}</h2>
      <div className="ui-card agent-settings__rows">
        {isChatCapableEngine ? (
          <>
            <div className="agent-settings__row">
              <span className="agent-settings__row-copy">
                <strong>{t('modelDefaultsAccessLabel')}</strong>
                <small>{t('modelDefaultsAccessDesc')}</small>
              </span>
              <span className="agent-settings__control">
                <SelectMenu
                  variant="field"
                  label={t('modelDefaultsAccessLabel')}
                  value={settingsDraft.defaultMode || 'automatic'}
                  triggerLabel={
                    settingsDraft.defaultMode === 'fullAccess'
                      ? t('modelDefaultsAccessFullTitle')
                      : settingsDraft.defaultMode === 'readOnly'
                      ? t('modelDefaultsAccessReadOnlyTitle')
                      : settingsDraft.defaultMode === 'acceptEdits'
                      ? t('modelDefaultsAccessAcceptEditsTitle')
                      : t('modelDefaultsAccessAutoTitle')
                  }
                  disabled={readOnly || saving}
                  rows={[
                    {
                      id: 'automatic',
                      title: t('modelDefaultsAccessAutoTitle'),
                      detail: t('modelDefaultsAccessAutoDetail'),
                    },
                    {
                      id: 'acceptEdits',
                      title: t('modelDefaultsAccessAcceptEditsTitle'),
                      detail: t('modelDefaultsAccessAcceptEditsDetail'),
                    },
                    {
                      id: 'fullAccess',
                      title: t('modelDefaultsAccessFullTitle'),
                      detail: t('modelDefaultsAccessFullDetail'),
                    },
                    {
                      id: 'readOnly',
                      title: t('modelDefaultsAccessReadOnlyTitle'),
                      detail: t('modelDefaultsAccessReadOnlyDetail'),
                    },
                  ]}
                  onSelect={(id) => {
                    setSettingsDraft((prev: any) => ({ ...prev, defaultMode: id === 'automatic' ? null : id }));
                    setSettingsDirty(true);
                  }}
                />
              </span>
            </div>
            {(settingsDraft.engine === 'claude-code' || settingsDraft.engine === 'antigravity') ? (
              <div className="agent-settings__row">
                <span className="agent-settings__row-copy">
                  <strong>{t('modelDefaultsPlanLabel')}</strong>
                  <small>{t('modelDefaultsPlanDesc')}</small>
                </span>
                <span className="agent-settings__control">
                  <button
                    type="button"
                    role="switch"
                    aria-label={t('modelDefaultsPlanLabel')}
                    aria-checked={Boolean(settingsDraft.defaultPlan)}
                    className="ui-switch"
                    disabled={readOnly || saving}
                    onClick={() => {
                      setSettingsDraft((prev: any) => ({
                        ...prev,
                        defaultPlan: !prev.defaultPlan,
                      }));
                      setSettingsDirty(true);
                    }}
                  >
                    <span aria-hidden="true" className="ui-switch__knob" />
                  </button>
                </span>
              </div>
            ) : null}
            <div className="agent-settings__row">
              <span className="agent-settings__row-copy">
                <strong>{t('modelDefaultsModelLabel')}</strong>
                <small>{t('modelDefaultsModelDesc', { engine: getEngineDisplayName(settingsDraft.engine) })}</small>
              </span>
              <span className="agent-settings__control">
                <SelectMenu
                  variant="field"
                  label={t('modelDefaultsModelLabel')}
                  value={settingsDraft.defaultModel || AUTOMATIC_MODEL_ID}
                  triggerLabel={
                    modelRows.find((r) => r.id === (settingsDraft.defaultModel || AUTOMATIC_MODEL_ID))?.title ||
                    settingsDraft.defaultModel ||
                    t('modelDefaultsAutoModelTitle')
                  }
                  disabled={readOnly || saving}
                  rows={modelRows}
                  onSelect={(id) => {
                    const nextModelId = id === AUTOMATIC_MODEL_ID ? null : id;
                    const nextModelMeta = nextModelId
                      ? liveModels.find((model) => model.id === nextModelId)
                      : null;
                    setSettingsDraft((prev: any) => {
                      const currentEffort =
                        prev.defaultEffort ||
                        prev.defaultProviderOptions?.find((o: any) => o?.effort)?.effort ||
                        null;
                      const reconciledEffort =
                        nextModelId === null || nextModelMeta
                          ? reconcileEffortForModel(nextModelMeta, currentEffort)
                          : currentEffort;
                      const opts = Array.isArray(prev.defaultProviderOptions)
                        ? prev.defaultProviderOptions
                            .map((o: any) => {
                              if (!o || !('effort' in o)) return o;
                              if (reconciledEffort) {
                                return { ...o, effort: reconciledEffort };
                              }
                              const { effort: _removed, ...rest } = o;
                              return Object.keys(rest).length > 0 ? rest : null;
                            })
                            .filter(Boolean)
                        : [];
                      return {
                        ...prev,
                        defaultModel: nextModelId,
                        defaultEffort: reconciledEffort,
                        defaultProviderOptions: opts,
                      };
                    });
                    setSettingsDirty(true);
                  }}
                />
                {hasNoModels ? <small>{t('modelDefaultsNoModelsListed')}</small> : null}
              </span>
            </div>
            {selectedLiveModel?.supportsEffort ? (
              <div className="agent-settings__row">
                <span className="agent-settings__row-copy">
                  <strong>{t('modelDefaultsEffortLabel')}</strong>
                  <small>{t('modelDefaultsEffortDesc')}</small>
                </span>
                <span className="agent-settings__control">
                  <EffortPicker
                    variant="field"
                    label={t('modelDefaultsEffortLabel')}
                    detail={t('modelDefaultsEffortDesc')}
                    disabled={readOnly || saving}
                    choices={resolveEffortChoicesForModel(selectedLiveModel)?.choices}
                    value={
                      settingsDraft.defaultEffort ||
                      settingsDraft.defaultProviderOptions?.find((o: any) => o.effort)?.effort ||
                      resolveEffortChoicesForModel(selectedLiveModel)?.defaultEffort ||
                      'medium'
                    }
                    onSelect={(effortId) => {
                      setSettingsDraft((prev: any) => {
                        const opts = Array.isArray(prev.defaultProviderOptions) ? [...prev.defaultProviderOptions] : [];
                        const provider = prev.engine === 'codex' ? 'openai' : prev.engine === 'claude-code' ? 'anthropic' : prev.engine;
                        const existingIdx = opts.findIndex((o: any) => o.provider === provider || o.effort);
                        if (existingIdx !== -1) {
                          opts[existingIdx] = { ...opts[existingIdx], effort: effortId };
                        } else {
                          opts.push({ provider, effort: effortId });
                        }
                        return {
                          ...prev,
                          defaultEffort: effortId,
                          defaultProviderOptions: opts,
                        };
                      });
                      setSettingsDirty(true);
                    }}
                  />
                </span>
              </div>
            ) : null}
          </>
        ) : (
          <div className="agent-settings__row">
            <span className="agent-settings__row-copy">
              <strong>{t('modelDefaultsChatDefaultsLabel')}</strong>
              <small>{t('modelDefaultsTerminalReleaseDesc', { engine: getEngineDisplayName(settingsDraft.engine) })}</small>
            </span>
            <span className="agent-settings__control">
              <strong className="agent-settings__row-value">{t('modelDefaultsNotApplicable')}</strong>
            </span>
          </div>
        )}
      </div>
    </section>
  );
};
