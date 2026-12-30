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
        Both WebView2 and Blood Agent Runtime are turned off so no background browser processes
        consume memory. Re-enable whenever you want to browse or let AI agents inspect pages.
      </p>
      <div className="browser-settings__engine-actions">
        <button
          type="button"
          className="primary-button browser-settings__action-btn"
          data-testid="browser-disabled-enable-webview2"
          disabled={busy}
          onClick={() => onSelectEngine('webview2')}
        >
          Enable Browser (WebView2)
        </button>
      </div>
    </div>
  );
};
