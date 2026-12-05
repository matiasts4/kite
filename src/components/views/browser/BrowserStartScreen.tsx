import React from 'react';
import type { DiscoveredBrowserServer } from '../../../lib/ipc';
import type { DockScopeKey } from '../../dock/dockScopeStore';
import {
  BROWSER_ADDRESS_MAX_LENGTH,
  BROWSER_QUICK_DESTINATIONS,
} from './browserAddress';
import { ArrowRightIcon, EarthIcon } from './browserIcons';

export interface BrowserStartScreenProps {
  scopeKey?: DockScopeKey | null;
  startInput: string;
  busy: boolean;
  error: string | null;
  discoveredServers: DiscoveredBrowserServer[];
  onChangeInput: (value: string) => void;
  onOpenAddress: (url: string) => void;
}

export const BrowserStartScreen: React.FC<BrowserStartScreenProps> = ({
  scopeKey = null,
  startInput,
  busy,
  error,
  discoveredServers,
  onChangeInput,
  onOpenAddress,
}) => (
  <div className="browser-start">
    <EarthIcon size={32} className="browser-start__icon" />
    <div>
      <h2>Browser</h2>
      <p>
        {scopeKey && scopeKey.startsWith('thread:')
          ? 'Isolated browser context for this thread. Pages stay live in the background when you switch threads.'
          : 'Built-in browser for Code mode. Open local dev servers or web pages alongside your workspace.'}
      </p>
    </div>
    <form
      className="browser-start__form"
      onSubmit={(e) => {
        e.preventDefault();
        onOpenAddress(startInput);
      }}
    >
      <label className="sr-only" htmlFor="browser-address-app-browser">
        Address or search
      </label>
      <input
        id="browser-address-app-browser"
        maxLength={BROWSER_ADDRESS_MAX_LENGTH}
        onChange={(e) => onChangeInput(e.target.value)}
        placeholder="Address or search"
        spellCheck={false}
        value={startInput}
      />
      <button aria-label="Open address" disabled={busy} type="submit">
        <ArrowRightIcon size={14} />
      </button>
    </form>
    {discoveredServers.length > 0 && (
      <fieldset className="browser-start__servers" data-testid="browser-start-servers">
        <legend className="browser-start__servers-label">Detected local servers</legend>
        <div className="browser-start__quick">
          {discoveredServers.map((srv) => (
            <button
              key={srv.url}
              type="button"
              disabled={busy}
              onClick={() => onOpenAddress(srv.url)}
            >
              {srv.frameworkHint || 'Local'} :{srv.port}
            </button>
          ))}
        </div>
      </fieldset>
    )}
    <fieldset className="browser-start__quick">
      <legend className="sr-only">Quick destinations</legend>
      {BROWSER_QUICK_DESTINATIONS.map((destination) => (
        <button
          key={destination.target}
          type="button"
          disabled={busy}
          onClick={() => onOpenAddress(destination.target)}
        >
          {destination.label}
        </button>
      ))}
    </fieldset>
    {error && (
      <p className="browser-start__error" role="alert">
        {error}
      </p>
    )}
  </div>
);
