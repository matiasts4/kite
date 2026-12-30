import React from 'react';
import type { BrowserEngineMode } from '../../../types';

export interface BrowserDisabledScreenProps {
  busy: boolean;
  onSelectEngine: (mode: BrowserEngineMode) => void;
}

export const BrowserDisabledScreen: React.FC<BrowserDisabledScreenProps> = ({
  busy,
  onSelectEngine,
}) => {
  return (
    <div
      className="browser-preview-state"
      role="status"
      data-testid="browser-disabled-screen"
    >
      <strong>Embedded Browser Disabled (0 RAM)</strong>
      <p>
        WebView2 and Blood Browser are both turned off so no background browser processes consume
        memory. Choose an engine whenever you need it.
      </p>
      <div className="browser-settings__engine-actions">
        <button
          type="button"
          className="primary-button browser-settings__action-btn"
          data-testid="browser-disabled-enable-blood"
          disabled={busy}
          onClick={() => onSelectEngine('blood')}
        >
          Use Blood Browser
        </button>
        <button
          type="button"
          className="secondary-button browser-settings__action-btn"
          data-testid="browser-disabled-enable-webview2"
          disabled={busy}
          onClick={() => onSelectEngine('webview2')}
        >
          Use WebView2
        </button>
      </div>
    </div>
  );
};
