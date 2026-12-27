import { useEffect, useMemo, useState } from 'react';
import { SelectMenu, type SelectMenuRow } from '../../ui/SelectMenu';
import { SegmentedIndicator } from '../../ui/SegmentedIndicator';
import {
  readDefaultFollowUp,
  writeDefaultFollowUp,
  type FollowUpMode,
} from '../chat/composerPrimaryAction';
import {
  readToolVisibility,
  writeToolVisibility,
  type ToolVisibilityMode,
} from '../chat/toolVisibility';
import { useMessages } from '../../../lib/i18n';
import {
  settingsCoreMessages,
  type SettingsCoreMessageKey,
} from '../../../lib/i18n/messages/settingsCore';
import { surfacesMessages } from '../../../lib/i18n/messages/surfaces';
import {
  getAgentUiMode,
  getCachedAgentUiMode,
  setAgentUiMode,
} from '../../../lib/surfaces/surfaceIpc';
import {
  DEFAULT_COMPACTION_SETTINGS,
  getCompactionSettings,
  setCompactionSettings,
  type CompactionSettings,
} from '../../../lib/ipc/compactionSettings';
import type { AgentUiMode } from '../../../lib/surfaces/types';
import { AutoArchiveSection } from './AutoArchiveSection';

const TOOL_VISIBILITY_ROWS: Array<{
  id: ToolVisibilityMode;
  titleKey: SettingsCoreMessageKey;
  detailKey: SettingsCoreMessageKey;
}> = [
  { id: 'show-all', titleKey: 'chatShowAllTitle', detailKey: 'chatShowAllDetail' },
  { id: 'hide-successful', titleKey: 'chatHideSuccessfulTitle', detailKey: 'chatHideSuccessfulDetail' },
  { id: 'hide-all', titleKey: 'chatHideAllTitle', detailKey: 'chatHideAllDetail' },
  { id: 'zen', titleKey: 'chatZenTitle', detailKey: 'chatZenDetail' },
];

const FOLLOW_UP_ROWS: Array<{
  id: FollowUpMode;
  shortKey: SettingsCoreMessageKey;
  detailKey: SettingsCoreMessageKey;
}> = [
  { id: 'queue', shortKey: 'chatQueueShort', detailKey: 'chatQueueDetail' },
  { id: 'steer', shortKey: 'chatSteerShort', detailKey: 'chatSteerDetail' },
];

const AGENT_UI_MODE_ROWS: Array<{
  id: AgentUiMode;
  titleKey: 'agentUiProactiveTitle' | 'agentUiAskedTitle' | 'agentUiOffTitle';
  detailKey: 'agentUiProactiveDetail' | 'agentUiAskedDetail' | 'agentUiOffDetail';
}> = [
  { id: 'proactive', titleKey: 'agentUiProactiveTitle', detailKey: 'agentUiProactiveDetail' },
  { id: 'asked', titleKey: 'agentUiAskedTitle', detailKey: 'agentUiAskedDetail' },
  { id: 'off', titleKey: 'agentUiOffTitle', detailKey: 'agentUiOffDetail' },
];

export interface ChatSettingsTabProps {
  onOpenArchivedChats?: () => void;
}

export function ChatSettingsTab({ onOpenArchivedChats }: ChatSettingsTabProps = {}) {
  const { t } = useMessages(settingsCoreMessages);
  const { t: tSurfaces } = useMessages(surfacesMessages);
  const [mode, setMode] = useState<ToolVisibilityMode>(() => readToolVisibility());
  const [followUpMode, setFollowUpMode] = useState<FollowUpMode>(() => readDefaultFollowUp());
  const [agentUiMode, setAgentUiModeState] = useState<AgentUiMode>(() => getCachedAgentUiMode());
  const [compactionSettings, setCompactionSettingsState] = useState<CompactionSettings>(() => ({
    ...DEFAULT_COMPACTION_SETTINGS,
  }));

  useEffect(() => {
    let alive = true;
    void getAgentUiMode().then((resolved) => {
      if (alive) setAgentUiModeState(resolved);
    });
    void getCompactionSettings().then((resolved) => {
      if (alive) setCompactionSettingsState(resolved);
    });
    return () => {
      alive = false;
    };
  }, []);

  const handleToggleCompaction = (
    key: 'autoCompactionEnabled' | 'idleCompactionEnabled' | 'backgroundCompactionEnabled'
  ) => {
    const nextValue = !compactionSettings[key];
    const previous = compactionSettings;
    setCompactionSettingsState({ ...previous, [key]: nextValue });
    void setCompactionSettings({ [key]: nextValue })
      .then((persisted) => {
        if (persisted) setCompactionSettingsState(persisted);
      })
      .catch(() => {
        setCompactionSettingsState(previous);
      });
  };

  const autoThresholdRows: SelectMenuRow[] = useMemo(
    () => [
      { id: '200000', title: t('chatAutoCompactionPreset200k') },
      { id: '300000', title: t('chatAutoCompactionPreset300k') },
      { id: '400000', title: t('chatAutoCompactionPreset400k') },
      { id: '0', title: t('chatAutoCompactionPresetWindow') },
    ],
    [t]
  );

  const selectedThresholdValue = String(
    [200_000, 300_000, 400_000, 0].includes(compactionSettings.autoCompactionThresholdTokens)
      ? compactionSettings.autoCompactionThresholdTokens
      : 200_000
  );
  const selectedThresholdLabel =
    autoThresholdRows.find((r) => r.id === selectedThresholdValue)?.title ??
    t('chatAutoCompactionPreset200k');

  const handleSelectAutoThreshold = (id: string) => {
    const tokens = Number.parseInt(id, 10);
    if (!Number.isFinite(tokens) || tokens < 0) return;
    const previous = compactionSettings;
    setCompactionSettingsState({ ...previous, autoCompactionThresholdTokens: tokens });
    void setCompactionSettings({ autoCompactionThresholdTokens: tokens })
      .then((persisted) => {
        if (persisted) setCompactionSettingsState(persisted);
      })
      .catch(() => {
        setCompactionSettingsState(previous);
      });
  };

  const toolVisibilitySelectRows: SelectMenuRow[] = useMemo(
    () =>
      TOOL_VISIBILITY_ROWS.map((row) => ({
        id: row.id,
        title: t(row.titleKey),
        detail: t(row.detailKey),
      })),
    [t]
  );

  const activeToolVisibility =
    TOOL_VISIBILITY_ROWS.find((row) => row.id === mode) ?? TOOL_VISIBILITY_ROWS[0];
  const activeFollowUp =
    FOLLOW_UP_ROWS.find((row) => row.id === followUpMode) ?? FOLLOW_UP_ROWS[0];
  const activeAgentUi =
    AGENT_UI_MODE_ROWS.find((row) => row.id === agentUiMode) ?? AGENT_UI_MODE_ROWS[0];

  const handleSelectToolVisibility = (id: string) => {
    const matched = TOOL_VISIBILITY_ROWS.find((row) => row.id === id);
    if (!matched) return;
    setMode(matched.id);
    writeToolVisibility(matched.id);
  };

  return (
    <>
      <section className="settings-group" aria-labelledby="settings-chat-behavior">
        <h2 id="settings-chat-behavior" className="settings-group__title">
          {t('chatBehaviorSection')}
        </h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row" data-testid="chat-tool-visibility-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('chatVisibilitySection')}</h3>
              <p>{t(activeToolVisibility.detailKey)}</p>
            </div>
            <div className="settings-row__control settings-row__control--menu">
              <SelectMenu
                label={t('chatVisibilitySection')}
                variant="field"
                className="settings-select"
                value={mode}
                triggerLabel={t(activeToolVisibility.titleKey)}
                rows={toolVisibilitySelectRows}
                onSelect={handleSelectToolVisibility}
              />
            </div>
          </div>

          <div className="ui-card__row settings-row" data-testid="chat-followup-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('chatFollowUpSection')}</h3>
              <p>{t(activeFollowUp.detailKey)}</p>
            </div>
            <div className="settings-row__control">
              <fieldset aria-label={t('chatFollowUpSection')} className="ui-segmented">
                {FOLLOW_UP_ROWS.map((row) => {
                  const selected = followUpMode === row.id;
                  return (
                    <button
                      key={row.id}
                      type="button"
                      aria-pressed={selected}
                      data-testid={`chat-followup-${row.id}`}
                      className="ui-segmented__item"
                      onClick={() => {
                        setFollowUpMode(row.id);
                        writeDefaultFollowUp(row.id);
                      }}
                    >
                      {selected && <SegmentedIndicator group="settings-chat-followup" />}
                      <span>{t(row.shortKey)}</span>
                    </button>
                  );
                })}
              </fieldset>
            </div>
          </div>

          <div className="ui-card__row settings-row" data-testid="chat-agent-ui-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{tSurfaces('agentUiSection')}</h3>
              <p>{tSurfaces(activeAgentUi.detailKey)}</p>
            </div>
            <div className="settings-row__control">
              <fieldset aria-label={tSurfaces('agentUiSection')} className="ui-segmented">
                {AGENT_UI_MODE_ROWS.map((row) => {
                  const selected = agentUiMode === row.id;
                  return (
                    <button
                      key={row.id}
                      type="button"
                      aria-pressed={selected}
                      data-testid={`agent-ui-mode-${row.id}`}
                      className="ui-segmented__item"
                      onClick={() => {
                        setAgentUiModeState(row.id);
                        void setAgentUiMode(row.id);
                      }}
                    >
                      {selected && <SegmentedIndicator group="settings-chat-agent-ui" />}
                      <span>{tSurfaces(row.titleKey)}</span>
                    </button>
                  );
                })}
              </fieldset>
            </div>
          </div>
        </div>
      </section>

      <section className="settings-group" aria-labelledby="settings-chat-compaction">
        <h2 id="settings-chat-compaction" className="settings-group__title">
          {t('chatCompactionSection')}
        </h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('chatAutoCompactionTitle')}</h3>
              <p>{t('chatAutoCompactionDetail')}</p>
            </div>
            <div className="settings-row__control">
              <button
                type="button"
                role="switch"
                aria-checked={compactionSettings.autoCompactionEnabled}
                aria-label={t('chatAutoCompactionAria')}
                data-testid="compaction-auto-switch"
                className="ui-switch"
                onClick={() => handleToggleCompaction('autoCompactionEnabled')}
              >
                <span aria-hidden="true" className="ui-switch__knob" />
              </button>
            </div>
          </div>

          {compactionSettings.autoCompactionEnabled && (
            <div
              className="ui-card__row settings-row"
              data-testid="compaction-auto-threshold-row"
            >
              <div className="settings-row__copy">
                <h3 className="settings-row__title">{t('chatAutoCompactionLimitTitle')}</h3>
                <p>{t('chatAutoCompactionLimitDetail')}</p>
              </div>
              <div className="settings-row__control settings-row__control--menu">
                <SelectMenu
                  label={t('chatAutoCompactionLimitTitle')}
                  variant="field"
                  className="settings-select"
                  value={selectedThresholdValue}
                  triggerLabel={selectedThresholdLabel}
                  rows={autoThresholdRows}
                  onSelect={handleSelectAutoThreshold}
                />
              </div>
            </div>
          )}

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('chatIdleCompactionTitle')}</h3>
              <p>{t('chatIdleCompactionDetail')}</p>
            </div>
            <div className="settings-row__control">
              <button
                type="button"
                role="switch"
                aria-checked={compactionSettings.idleCompactionEnabled}
                aria-label={t('chatIdleCompactionAria')}
                data-testid="compaction-idle-switch"
                className="ui-switch"
                onClick={() => handleToggleCompaction('idleCompactionEnabled')}
              >
                <span aria-hidden="true" className="ui-switch__knob" />
              </button>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('chatBackgroundCompactionTitle')}</h3>
              <p>{t('chatBackgroundCompactionDetail')}</p>
            </div>
            <div className="settings-row__control">
              <button
                type="button"
                role="switch"
                aria-checked={compactionSettings.backgroundCompactionEnabled}
                aria-label={t('chatBackgroundCompactionAria')}
                data-testid="compaction-background-switch"
                className="ui-switch"
                onClick={() => handleToggleCompaction('backgroundCompactionEnabled')}
              >
                <span aria-hidden="true" className="ui-switch__knob" />
              </button>
            </div>
          </div>
        </div>
      </section>

      <AutoArchiveSection onOpenArchivedChats={onOpenArchivedChats} />
    </>
  );
}
