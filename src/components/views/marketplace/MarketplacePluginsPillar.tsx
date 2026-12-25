import React, { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { browserMarketplacePanelsMessages } from '../../../lib/i18n/messages/browserMarketplacePanels';
import { routinesPluginsNotificationsMessages } from '../../../lib/i18n/messages/routinesPluginsNotifications';
import type { GallerySubTab } from '../settings/ModGalleryToolbar';
import { PluginCatalogTab } from '../plugins/PluginCatalogTab';
import { InstalledPluginCard } from '../plugins/InstalledPluginCard';
import { usePluginConnections } from '../plugins/usePluginConnections';
import {
  DEFAULT_KITE_CORE_MODULES,
  DEFAULT_PLUGIN_RUNTIME_SETTINGS,
  listKiteCoreModules,
  previewSharedRootPlugins,
  type KiteCoreModuleDto,
  type PluginRecordDto,
  type PluginRuntimeSettings,
  type SharedRootPluginPreviewDto,
} from '../../../lib/ipc/pluginRuntime';
import '../plugins/plugins.css';

export function filterInstalledPlugins(
  plugins: readonly PluginRecordDto[],
  searchQuery: string
): PluginRecordDto[] {
  const query = searchQuery.trim().toLowerCase();
  if (!query) return [...plugins];

  const tokens = query.split(/\s+/).filter(Boolean);
  return plugins.filter((plugin) => {
    const haystack = [
      plugin.displayName,
      plugin.name,
      plugin.description,
      plugin.author ?? '',
      ...plugin.keywords,
      ...plugin.skills.map((s) => `${s.name} ${s.description}`),
      ...plugin.mcpServers.map((m) => `${m.id} ${m.serverName}`),
      ...plugin.sidecars.map((s) => `${s.displayName} ${s.sidecarId}`),
    ]
      .join(' ')
      .toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

export interface MarketplacePluginsPillarProps {
  subTab: GallerySubTab;
  workspaceId: string | null;
  query: string;
  pluginRefreshToken: number;
  installedPlugins: PluginRecordDto[];
  pluginRuntimeSettings?: PluginRuntimeSettings;
  pluginRuntimeError?: string | null;
  onUpdatePluginRuntimeSettings?: (next: PluginRuntimeSettings) => Promise<unknown>;
  onSummaryChange: (summary: { total: number; installed: number }) => void;
  onRefreshPlugins: () => void;
  onOpenAddCustomMcp: () => void;
  onOpenInstallLocal: () => void;
  onExplorePlugins: () => void;
  onOpenPluginDetails: (dirId: string) => void;
  onTogglePluginEnabled: (dirId: string, enabled: boolean) => Promise<unknown> | void;
}

export const MarketplacePluginsPillar: React.FC<MarketplacePluginsPillarProps> = ({
  subTab,
  workspaceId,
  query,
  pluginRefreshToken,
  installedPlugins,
  pluginRuntimeSettings = DEFAULT_PLUGIN_RUNTIME_SETTINGS,
  pluginRuntimeError = null,
  onUpdatePluginRuntimeSettings,
  onSummaryChange,
  onRefreshPlugins,
  onOpenAddCustomMcp,
  onOpenInstallLocal,
  onExplorePlugins,
  onOpenPluginDetails,
  onTogglePluginEnabled,
}) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  const { t: tPlugins } = useMessages(routinesPluginsNotificationsMessages);
  const [coreModules, setCoreModules] = useState<KiteCoreModuleDto[]>(() => [
    ...DEFAULT_KITE_CORE_MODULES,
  ]);
  const [sharedRootCandidates, setSharedRootCandidates] = useState<SharedRootPluginPreviewDto[]>([]);
  const [savingRoots, setSavingRoots] = useState(false);
  const [legacyActionError, setLegacyActionError] = useState<string | null>(null);
  const { connections, action: legacyAction } = usePluginConnections();

  useEffect(() => {
    if (subTab !== 'installed') return;
    let mounted = true;
    void listKiteCoreModules()
      .then((modules) => {
        if (mounted && Array.isArray(modules) && modules.length > 0) {
          setCoreModules(modules);
        }
      })
      .catch((err) => {
        console.warn('[MarketplacePluginsPillar] Failed loading Kite Core modules:', err);
      });
    return () => {
      mounted = false;
    };
  }, [subTab]);

  useEffect(() => {
    if (subTab !== 'installed' || pluginRuntimeSettings.enableSharedSystemRoots) {
      setSharedRootCandidates([]);
      return;
    }
    if (typeof previewSharedRootPlugins !== 'function') return;
    let mounted = true;
    void previewSharedRootPlugins()
      .then((items) => {
        if (mounted) {
          setSharedRootCandidates(Array.isArray(items) ? items : []);
        }
      })
      .catch((err) => {
        if (mounted) {
          console.warn('[MarketplacePluginsPillar] Failed previewing external host plugins:', err);
        }
      });
    return () => {
      mounted = false;
    };
  }, [subTab, pluginRuntimeSettings.enableSharedSystemRoots, pluginRefreshToken]);

  const sharedRootCandidatePreviewText = useMemo(() => {
    if (sharedRootCandidates.length === 0) return null;
    const maxVisible = 4;
    const labels = sharedRootCandidates
      .slice(0, maxVisible)
      .map((item) => item.displayName || item.dirId);
    const remaining = sharedRootCandidates.length - labels.length;
    const names =
      remaining > 0
        ? `${labels.join(', ')} ${tPlugins('pluginsSharedRootsDetectedMore', { count: remaining })}`
        : labels.join(', ');
    return tPlugins('pluginsSharedRootsDetectedSummary', {
      count: sharedRootCandidates.length,
      names,
    });
  }, [sharedRootCandidates, tPlugins]);

  const deferredQuery = useDeferredValue(query);
  const filteredPlugins = useMemo(
    () => filterInstalledPlugins(installedPlugins, deferredQuery),
    [installedPlugins, deferredQuery]
  );

  const activeLegacyConnections = useMemo(
    () => connections.filter((c) => c.state === 'connected'),
    [connections]
  );

  const handleToggleSharedRoots = async () => {
    if (savingRoots || !onUpdatePluginRuntimeSettings) return;
    setSavingRoots(true);
    try {
      await onUpdatePluginRuntimeSettings({
        ...pluginRuntimeSettings,
        enableSharedSystemRoots: !pluginRuntimeSettings.enableSharedSystemRoots,
      });
    } catch (err) {
      console.warn('[MarketplacePluginsPillar] Failed to toggle shared system roots:', err);
    } finally {
      setSavingRoots(false);
    }
  };

  const handleDisconnectLegacy = (id: string) => {
    setLegacyActionError(null);
    legacyAction(id, 'disconnect').catch((err) => {
      const message = err instanceof Error ? err.message : String(err);
      console.warn('[MarketplacePluginsPillar] Legacy connector disconnect failed:', err);
      setLegacyActionError(message);
    });
  };

  if (subTab === 'gallery') {
    return (
      <div data-testid="marketplace-plugins-catalog">
        <PluginCatalogTab
          workspaceId={workspaceId}
          externalSearchQuery={query}
          hideInternalSearch
          externalRefreshToken={pluginRefreshToken}
          onSummaryChange={onSummaryChange}
          onInstalled={onRefreshPlugins}
        />
      </div>
    );
  }

  return (
    <div className="mkt-installed-wrap plugin-installed-stack" data-testid="marketplace-installed-plugins">
      <div className="plugin-toolbar__row">
        <button
          type="button"
          className="primary-button plugin-install-btn"
          data-testid="plugins-add-custom-mcp-btn"
          onClick={onOpenAddCustomMcp}
        >
          <span>+ {tPlugins('pluginsAddCustomMcpBtn')}</span>
        </button>
        <button
          type="button"
          className="secondary-button plugin-refresh-btn"
          data-testid="plugins-install-local-btn"
          onClick={onOpenInstallLocal}
        >
          <span>{tPlugins('pluginsInstallExtensionBtn')}</span>
        </button>
      </div>

      {pluginRuntimeError ? (
        <div role="alert" className="plugin-error-banner">
          <span>{pluginRuntimeError}</span>
        </div>
      ) : null}

      {/* 1. Installed Plugins */}
      <section
        className="plugin-section"
        data-testid="installed-plugins-section"
        aria-label={tPlugins('pluginsInstalledSectionTitle')}
      >
        <div className="plugin-section__header">
          <h3 className="plugin-section__title">{tPlugins('pluginsInstalledSectionTitle')}</h3>
          <span className="plugin-section__count">{installedPlugins.length}</span>
        </div>

        {installedPlugins.length === 0 ? (
          <div className="mkt-empty">
            <Sparkles aria-hidden="true" size={18} />
            <p>{t('mktInstalledPluginsEmpty')}</p>
            <div className="plugin-empty-card__actions">
              <button
                className="primary-button"
                onClick={onExplorePlugins}
                type="button"
              >
                {t('mktExplorePluginsBtn')}
              </button>
              {!pluginRuntimeSettings.enableSharedSystemRoots &&
              sharedRootCandidates.length > 0 &&
              onUpdatePluginRuntimeSettings ? (
                <button
                  className="secondary-button"
                  data-testid="plugins-empty-import-shared-btn"
                  disabled={savingRoots}
                  onClick={() => void handleToggleSharedRoots()}
                  type="button"
                >
                  {tPlugins(
                    sharedRootCandidates.length === 1
                      ? 'pluginsSharedRootsImportNowOne'
                      : 'pluginsSharedRootsImportNowBtn',
                    { count: sharedRootCandidates.length },
                  )}
                </button>
              ) : null}
            </div>
          </div>
        ) : filteredPlugins.length === 0 ? (
          <p className="plugin-grid__empty">
            {tPlugins('pluginsExtensionsSearchEmpty', { query: query.trim() })}
          </p>
        ) : (
          <div className="installed-plugin-grid">
            {filteredPlugins.map((plugin) => (
              <InstalledPluginCard
                key={plugin.dirId}
                plugin={plugin}
                onOpenDetails={(item) => onOpenPluginDetails(item.dirId)}
                onToggleEnabled={onTogglePluginEnabled}
              />
            ))}
          </div>
        )}
      </section>

      {/* 2. Kite Core (Built-in) */}
      <section
        className="plugin-section"
        data-testid="kite-core-modules-section"
        aria-label={tPlugins('pluginsCoreTitle')}
      >
        <div className="plugin-section__header">
          <h3 className="plugin-section__title">{tPlugins('pluginsCoreTitle')}</h3>
          <span className="plugin-core-badge">{tPlugins('pluginsCoreBadgeBuiltin')}</span>
        </div>

        <div className="plugin-core-grid">
          {coreModules.map((mod) => (
            <div key={mod.id} className="plugin-core-card">
              <div className="plugin-core-card__head">
                <strong className="plugin-core-card__name">{mod.name}</strong>
                <span className="plugin-core-card__category">{mod.category}</span>
                <span className="plugin-core-badge plugin-core-badge--active">
                  {tPlugins('pluginsCoreBadgeBuiltin')}
                </span>
              </div>
              <p className="plugin-core-card__desc">{mod.description}</p>
            </div>
          ))}
        </div>
      </section>

      {/* 3. External Host Plugin Roots (Opt-in) */}
      <section
        className="plugin-roots-card"
        data-testid="shared-roots-optin-card"
        aria-label={tPlugins('pluginsSharedRootsOptInTitle')}
      >
        <div className="plugin-roots-card__copy">
          <strong className="plugin-roots-card__title">
            {tPlugins('pluginsSharedRootsOptInTitle')}
          </strong>
          <p className="plugin-roots-card__desc">
            {tPlugins('pluginsSharedRootsOptInDesc')}
          </p>
          {!pluginRuntimeSettings.enableSharedSystemRoots && sharedRootCandidatePreviewText ? (
            <p
              className="plugin-roots-card__detected"
              data-testid="shared-roots-detected-preview"
            >
              {sharedRootCandidatePreviewText}
            </p>
          ) : null}
        </div>
        <button
          type="button"
          role="switch"
          aria-label={tPlugins('pluginsSharedRootsAria')}
          aria-checked={pluginRuntimeSettings.enableSharedSystemRoots}
          className="ui-switch"
          disabled={savingRoots || !onUpdatePluginRuntimeSettings}
          onClick={() => void handleToggleSharedRoots()}
        >
          <span className="ui-switch__knob" />
        </button>
      </section>

      {/* 4. Legacy Active Connectors (only rendered when genuinely connected) */}
      {activeLegacyConnections.length > 0 ? (
        <section
          className="plugin-legacy-card"
          data-testid="legacy-connectors-section"
          aria-label={tPlugins('pluginsLegacyConnectorsTitle')}
        >
          <div className="plugin-section__header">
            <h3 className="plugin-section__title">{tPlugins('pluginsLegacyConnectorsTitle')}</h3>
            <span className="plugin-section__count">{activeLegacyConnections.length}</span>
          </div>
          <p className="plugin-legacy-card__desc">{tPlugins('pluginsLegacyConnectorsDesc')}</p>

          {legacyActionError ? (
            <div role="alert" className="plugin-error-banner">
              <span>{legacyActionError}</span>
            </div>
          ) : null}

          <div className="plugin-legacy-list">
            {activeLegacyConnections.map((conn) => (
              <div key={conn.id} className="plugin-legacy-row">
                <div className="plugin-legacy-row__meta">
                  <strong className="plugin-legacy-row__id">{conn.id}</strong>
                  {conn.account ? (
                    <span className="plugin-legacy-row__account">{conn.account}</span>
                  ) : null}
                </div>
                <button
                  type="button"
                  className="secondary-button plugin-refresh-btn"
                  onClick={() => handleDisconnectLegacy(conn.id)}
                >
                  {tPlugins('pluginActionDisconnect')}
                </button>
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
};
