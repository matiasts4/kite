import React from 'react';
import type { BrowserEngineMode } from '../../../types';
import { useMessages } from '../../../lib/i18n';
import { settingsRuntimeMessages } from '../../../lib/i18n/messages/settingsRuntime';

export interface BrowserDisabledScreenProps {
  busy: boolean;
  onSelectEngine: (mode: BrowserEngineMode) => void;
}

export const BrowserDisabledScreen: React.FC<BrowserDisabledScreenProps> = ({
  busy,
  onSelectEngine,
}) => {
  const { t } = useMessages(settingsRuntimeMessages);
  return (
    <div
      className="browser-preview-state"
      role="status"
      data-testid="browser-disabled-screen"
    >
      <strong>{t('browserDisabledTitle')}</strong>
      <p>{t('browserDisabledDesc')}</p>
      <div className="browser-settings__engine-actions">
        <button
          type="button"
          className="primary-button browser-settings__action-btn"
          data-testid="browser-disabled-enable-webview2"
          disabled={busy}
          onClick={() => onSelectEngine('webview2')}
        >
          {t('browserDisabledEnableBtn')}
        </button>
      </div>
    </div>
  );
};
