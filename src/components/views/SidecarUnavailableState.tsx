import React from 'react';
import type { SidecarAvailabilityDto } from '../../lib/ipc/pluginRuntime';
import type { MarketplaceSubTab } from '../../lib/marketplaceNav';
import { useMessages } from '../../lib/i18n';
import { browserMarketplacePanelsMessages } from '../../lib/i18n/messages/browserMarketplacePanels';
import { TriangleAlertIcon } from './browser/browserIcons';
import { PuzzleIcon } from './plugins/pluginIcons';

export type SidecarDisplayState =
  | 'running'
  | 'starting'
  | 'stopped'
  | 'unavailable'
  | 'crashed';

export interface SidecarUnavailableStateProps {
  dotState: Exclude<SidecarDisplayState, 'running'>;
  resolvedTitle: string;
  sidecarId: string;
  effectiveError: string | null;
  availability: SidecarAvailabilityDto | null;
  busyAction: 'open' | 'start' | 'stop' | 'restart' | null;
  recovering: boolean;
  onRetryOrRestart: () => void;
  onStart: () => void;
  onOpenLogs: () => void;
  onEnableSharedRoots: () => void;
  onEnablePlugin: (pluginId: string) => void;
  onOpenPlugins: (subTab: MarketplaceSubTab) => void;
  onCloseTab?: () => void;
}

export const SidecarUnavailableState: React.FC<SidecarUnavailableStateProps> = ({
  dotState,
  resolvedTitle,
  sidecarId,
  effectiveError,
  availability,
  busyAction,
  recovering,
  onRetryOrRestart,
  onStart,
  onOpenLogs,
  onEnableSharedRoots,
  onEnablePlugin,
  onOpenPlugins,
  onCloseTab,
}) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);

  if (dotState === 'starting') {
    return (
      <div className="sidecar-panel__state sidecar-panel__state--starting" role="status">
        <span className="loading-spinner" aria-hidden="true" />
        <p className="sidecar-panel__state-title">
          {t('sidecarStartingTitle', { title: resolvedTitle })}
        </p>
        <p className="sidecar-panel__state-message">{t('sidecarStartingMessage')}</p>
        <div className="sidecar-panel__state-actions">
          <button
            type="button"
            className="secondary-button sidecar-panel__state-btn"
            onClick={onOpenLogs}
          >
            {t('sidecarViewLogs')}
          </button>
        </div>
      </div>
    );
  }

  if (dotState === 'unavailable' && availability && availability.status !== 'active') {
    const pluginLabel =
      availability.pluginDisplayName?.trim() ||
      availability.pluginName?.trim() ||
      availability.pluginId?.trim() ||
      resolvedTitle;
    const isBusy = recovering || busyAction !== null;

    if (availability.status === 'sharedRootsDisabled') {
      return (
        <div
          className="sidecar-panel__state sidecar-panel__state--unavailable"
          data-testid="sidecar-unavailable-state"
          data-availability-status="sharedRootsDisabled"
          role="status"
        >
          <span className="sidecar-panel__state-glyph" aria-hidden="true">
            <PuzzleIcon size={24} strokeWidth={1.5} />
          </span>
          <p className="sidecar-panel__state-title">
            {t('sidecarUnavailableSharedRootsTitle', { title: resolvedTitle })}
          </p>
          <p className="sidecar-panel__state-message">
            {t('sidecarUnavailableSharedRootsMessage', { plugin: pluginLabel })}
          </p>
          <span className="sidecar-panel__state-meta">{sidecarId}</span>
          <div className="sidecar-panel__state-actions">
            <button
              type="button"
              className="primary-button sidecar-panel__state-btn"
              data-testid="sidecar-enable-shared-roots-btn"
              disabled={isBusy}
              onClick={onEnableSharedRoots}
            >
              {recovering ? t('sidecarEnabling') : t('sidecarEnableSharedRootsBtn')}
            </button>
            <button
              type="button"
              className="secondary-button sidecar-panel__state-btn"
              onClick={() => onOpenPlugins('installed')}
            >
              {t('sidecarOpenPluginsBtn')}
            </button>
            {onCloseTab ? (
              <button
                type="button"
                className="secondary-button sidecar-panel__state-btn"
                data-testid="sidecar-close-tab-btn"
                onClick={onCloseTab}
              >
                {t('sidecarCloseTabBtn')}
              </button>
            ) : null}
          </div>
        </div>
      );
    }

    if (availability.status === 'pluginDisabled') {
      return (
        <div
          className="sidecar-panel__state sidecar-panel__state--unavailable"
          data-testid="sidecar-unavailable-state"
          data-availability-status="pluginDisabled"
          role="status"
        >
          <span className="sidecar-panel__state-glyph" aria-hidden="true">
            <PuzzleIcon size={24} strokeWidth={1.5} />
          </span>
          <p className="sidecar-panel__state-title">
            {t('sidecarUnavailableDisabledTitle', { plugin: pluginLabel })}
          </p>
          <p className="sidecar-panel__state-message">
            {t('sidecarUnavailableDisabledMessage', { title: resolvedTitle })}
          </p>
          <span className="sidecar-panel__state-meta">{sidecarId}</span>
          <div className="sidecar-panel__state-actions">
            {availability.pluginId ? (
              <button
                type="button"
                className="primary-button sidecar-panel__state-btn"
                data-testid="sidecar-enable-plugin-btn"
                disabled={isBusy}
                onClick={() => onEnablePlugin(availability.pluginId!)}
              >
                {recovering ? t('sidecarEnabling') : t('sidecarEnablePluginBtn')}
              </button>
            ) : null}
            <button
              type="button"
              className="secondary-button sidecar-panel__state-btn"
              onClick={() => onOpenPlugins('installed')}
            >
              {t('sidecarOpenPluginsBtn')}
            </button>
            {onCloseTab ? (
              <button
                type="button"
                className="secondary-button sidecar-panel__state-btn"
                data-testid="sidecar-close-tab-btn"
                onClick={onCloseTab}
              >
                {t('sidecarCloseTabBtn')}
              </button>
            ) : null}
          </div>
        </div>
      );
    }

    return (
      <div
        className="sidecar-panel__state sidecar-panel__state--unavailable"
        data-testid="sidecar-unavailable-state"
        data-availability-status="notInstalled"
        role="status"
      >
        <span className="sidecar-panel__state-glyph" aria-hidden="true">
          <PuzzleIcon size={24} strokeWidth={1.5} />
        </span>
        <p className="sidecar-panel__state-title">
          {t('sidecarUnavailableNotInstalledTitle', { title: resolvedTitle })}
        </p>
        <p className="sidecar-panel__state-message">
          {t('sidecarUnavailableNotInstalledMessage')}
        </p>
        <span className="sidecar-panel__state-meta">{sidecarId}</span>
        <div className="sidecar-panel__state-actions">
          <button
            type="button"
            className="primary-button sidecar-panel__state-btn"
            data-testid="sidecar-browse-plugins-btn"
            onClick={() => onOpenPlugins('gallery')}
          >
            {t('sidecarBrowsePluginsBtn')}
          </button>
          {onCloseTab ? (
            <button
              type="button"
              className="secondary-button sidecar-panel__state-btn"
              data-testid="sidecar-close-tab-btn"
              onClick={onCloseTab}
            >
              {t('sidecarCloseTabBtn')}
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  if (dotState === 'crashed') {
    return (
      <div className="sidecar-panel__state sidecar-panel__state--crashed" role="alert">
        <span className="sidecar-panel__state-glyph" aria-hidden="true">
          <TriangleAlertIcon size={24} />
        </span>
        <p className="sidecar-panel__state-title">
          {t('sidecarCrashedTitle', { title: resolvedTitle })}
        </p>
        <p className="sidecar-panel__state-error">
          {effectiveError || t('sidecarCrashedFallback')}
        </p>
        <div className="sidecar-panel__state-actions">
          <button
            type="button"
            className="primary-button sidecar-panel__state-btn"
            disabled={busyAction !== null}
            onClick={onRetryOrRestart}
          >
            {t('commonRetry')}
          </button>
          <button
            type="button"
            className="secondary-button sidecar-panel__state-btn"
            onClick={onOpenLogs}
          >
            {t('sidecarViewLogs')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="sidecar-panel__state sidecar-panel__state--stopped">
      <span className="sidecar-panel__state-glyph" aria-hidden="true">
        <PuzzleIcon size={24} strokeWidth={1.5} />
      </span>
      <p className="sidecar-panel__state-title">
        {t('sidecarStoppedTitle', { title: resolvedTitle })}
      </p>
      <p className="sidecar-panel__state-message">
        {effectiveError || t('sidecarStoppedFallback')}
      </p>
      <div className="sidecar-panel__state-actions">
        <button
          type="button"
          className="primary-button sidecar-panel__state-btn"
          disabled={busyAction !== null}
          onClick={onStart}
        >
          {t('sidecarStart')}
        </button>
        <button
          type="button"
          className="secondary-button sidecar-panel__state-btn"
          onClick={onOpenLogs}
        >
          {t('sidecarViewLogs')}
        </button>
      </div>
    </div>
  );
};
