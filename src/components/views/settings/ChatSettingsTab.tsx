import { useState } from 'react';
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
  titleKey: SettingsCoreMessageKey;
  detailKey: SettingsCoreMessageKey;
}> = [
  { id: 'queue', titleKey: 'chatQueueTitle', detailKey: 'chatQueueDetail' },
  { id: 'steer', titleKey: 'chatSteerTitle', detailKey: 'chatSteerDetail' },
];

export function ChatSettingsTab() {
  const { t } = useMessages(settingsCoreMessages);
  const [mode, setMode] = useState<ToolVisibilityMode>(() => readToolVisibility());
  const [followUpMode, setFollowUpMode] = useState<FollowUpMode>(() => readDefaultFollowUp());

  return (
    <>
      <section className="settings-group" aria-labelledby="settings-chat-visibility">
        <h2 id="settings-chat-visibility" className="settings-group__title">
          {t('chatVisibilitySection')}
        </h2>
        <div className="ui-card" role="radiogroup" aria-labelledby="settings-chat-visibility">
          {TOOL_VISIBILITY_ROWS.map((row) => {
            const selected = mode === row.id;
            return (
              <button
                key={row.id}
                type="button"
                role="radio"
                aria-checked={selected}
                className={`ui-card__row settings-row settings-choice-row${selected ? ' is-selected' : ''}`}
                onClick={() => {
                  setMode(row.id);
                  writeToolVisibility(row.id);
                }}
              >
                <div className="settings-row__copy">
                  <h3 className="settings-row__title">{t(row.titleKey)}</h3>
                  <p>{t(row.detailKey)}</p>
                </div>
                <div className="settings-row__control">
                  <span
                    className={`settings-radio-dot${selected ? ' is-selected' : ''}`}
                    aria-hidden="true"
                  />
                </div>
              </button>
            );
          })}
        </div>
      </section>

      <section className="settings-group" aria-labelledby="settings-chat-followup">
        <h2 id="settings-chat-followup" className="settings-group__title">
          {t('chatFollowUpSection')}
        </h2>
        <div className="ui-card" role="radiogroup" aria-labelledby="settings-chat-followup">
          {FOLLOW_UP_ROWS.map((row) => {
            const selected = followUpMode === row.id;
            return (
              <button
                key={row.id}
                type="button"
                role="radio"
                aria-checked={selected}
                className={`ui-card__row settings-row settings-choice-row${selected ? ' is-selected' : ''}`}
                onClick={() => {
                  setFollowUpMode(row.id);
                  writeDefaultFollowUp(row.id);
                }}
              >
                <div className="settings-row__copy">
                  <h3 className="settings-row__title">{t(row.titleKey)}</h3>
                  <p>{t(row.detailKey)}</p>
                </div>
                <div className="settings-row__control">
                  <span
                    className={`settings-radio-dot${selected ? ' is-selected' : ''}`}
                    aria-hidden="true"
                  />
                </div>
              </button>
            );
          })}
        </div>
      </section>
    </>
  );
}
