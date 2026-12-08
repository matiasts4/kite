import React from 'react';
import type { DiscoveredBrowserServer } from '../../../lib/ipc';
import type { DockScopeKey } from '../../dock/dockScopeStore';
import { useMessages } from '../../../lib/i18n';
import { browserMarketplacePanelsMessages } from '../../../lib/i18n/messages/browserMarketplacePanels';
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
}) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  return (
    <div className="browser-start">
      <EarthIcon size={32} className="browser-start__icon" />
      <div>
        <h2>{t('browserTitle')}</h2>
        <p>
          {scopeKey && scopeKey.startsWith('thread:')
            ? t('browserStartThreadDesc')
            : t('browserStartCodeDesc')}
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
          {t('browserAddressPlaceholder')}
        </label>
        <input
          id="browser-address-app-browser"
          maxLength={BROWSER_ADDRESS_MAX_LENGTH}
          onChange={(e) => onChangeInput(e.target.value)}
          placeholder={t('browserAddressPlaceholder')}
          spellCheck={false}
          value={startInput}
        />
        <button aria-label={t('browserOpenAddressAria')} disabled={busy} type="submit">
          <ArrowRightIcon size={14} />
        </button>
      </form>
      {discoveredServers.length > 0 && (
        <fieldset className="browser-start__servers" data-testid="browser-start-servers">
          <legend className="browser-start__servers-label">
            {t('browserDetectedServersLegend')}
          </legend>
          <div className="browser-start__quick">
            {discoveredServers.map((srv) => (
              <button
                key={srv.url}
                type="button"
                disabled={busy}
                onClick={() => onOpenAddress(srv.url)}
              >
                {srv.frameworkHint || t('browserLocalChipFallback')} :{srv.port}
              </button>
            ))}
          </div>
        </fieldset>
      )}
      <fieldset className="browser-start__quick">
        <legend className="sr-only">{t('browserQuickDestinationsLegend')}</legend>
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
};
