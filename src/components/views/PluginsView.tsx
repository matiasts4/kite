import React, { useState, useMemo, useCallback, useDeferredValue, useEffect } from 'react';
import { useMessages } from '../../lib/i18n';
import { routinesPluginsNotificationsMessages } from '../../lib/i18n/messages/routinesPluginsNotifications';
import {
  DEFAULT_KITE_CORE_MODULES,
  listKiteCoreModules,
  type KiteCoreModuleDto,
  type PluginRecordDto,
} from '../../lib/ipc/pluginRuntime';
import { InstalledPluginCard } from './plugins/InstalledPluginCard';
import { InstalledPluginDrawer } from './plugins/InstalledPluginDrawer';
import { InstallPluginModal } from './plugins/InstallPluginModal';
import { AddCustomMcpModal } from './plugins/AddCustomMcpModal';
import { openMarketplace } from '../../lib/marketplaceNav';
import {
  PuzzleIcon,
  SearchIcon,
  ClearIcon,
  LayersIcon,
  RefreshIcon,
} from './plugins/pluginIcons';
import { usePluginConnections } from './plugins/usePluginConnections';
import { useAgentPluginCoverage } from './plugins/useAgentPluginCoverage';
import { useInstalledPlugins } from './plugins/useInstalledPlugins';
import { useSettingsNavigation } from './settings/settingsNavigation';
import {
  areSettingsSnapshotsEqual,
  getPluginsHydrationCache,
  setPluginsHydrationCache,
} from './settings/settingsHydrationCache';
import './plugins/plugins.css';

export interface PluginsViewProps {
  embedded?: boolean;
}

const PlusIcon: React.FC = () => (
  <svg
    width="13"
    height="13"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M12 5v14" />
    <path d="M5 12h14" />
  </svg>
);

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

export const PluginsView: React.FC<PluginsViewProps> = ({ embedded = false }) => {
  const { t } = useMessages(routinesPluginsNotificationsMessages);
  const settingsNav = useSettingsNavigation();
  const useInlineNav = embedded && settingsNav.isInSettings;

  const [extensionSearchQuery, setExtensionSearchQuery] = useState('');
  const [localInstalledDirId, setLocalInstalledDirId] = useState<string | null>(null);
  const [localInstallModalOpen, setLocalInstallModalOpen] = useState(false);
  const [customMcpModalOpen, setCustomMcpModalOpen] = useState(false);
  const [savingRoots, setSavingRoots] = useState(false);
  const [legacyActionError, setLegacyActionError] = useState<string | null>(null);
  const cachedPluginsSnapshot = getPluginsHydrationCache();
  const [coreModules, setCoreModules] = useState<KiteCoreModuleDto[]>(
    () => cachedPluginsSnapshot?.coreModules ?? [...DEFAULT_KITE_CORE_MODULES]
  );

  const { connections, action: legacyAction } = usePluginConnections();
  const coverage = useAgentPluginCoverage();
  const installedRuntime = useInstalledPlugins();

  const resolvedPlugins =
    installedRuntime.loading &&
    installedRuntime.plugins.length === 0 &&
    cachedPluginsSnapshot
      ? cachedPluginsSnapshot.plugins
      : installedRuntime.plugins;
  const resolvedPluginSettings =
    installedRuntime.loading && cachedPluginsSnapshot
      ? cachedPluginsSnapshot.settings
      : installedRuntime.settings;
  const resolvedPluginsLoading = installedRuntime.loading && !cachedPluginsSnapshot;

  useEffect(() => {
    if (!installedRuntime.loading) {
      setPluginsHydrationCache({
        plugins: installedRuntime.plugins,
        settings: installedRuntime.settings,
        coreModules,
      });
    }
  }, [installedRuntime.loading, installedRuntime.plugins, installedRuntime.settings, coreModules]);

  useEffect(() => {
    let mounted = true;
    void listKiteCoreModules().then((modules) => {
      if (mounted && Array.isArray(modules) && modules.length > 0) {
        setCoreModules((prev) => (areSettingsSnapshotsEqual(prev, modules) ? prev : modules));
      }
    });
    return () => {
      mounted = false;
    };
  }, []);

  const inlineSubviewKey = useInlineNav ? settingsNav.activeSubviewKey : null;
  const activeInstalledDirId = useInlineNav
    ? inlineSubviewKey?.startsWith('installed:')
      ? inlineSubviewKey.slice('installed:'.length)
      : null
    : localInstalledDirId;
  const isInstallModalOpen = useInlineNav
    ? inlineSubviewKey === 'install'
    : localInstallModalOpen;

  const openInstalledDetails = useCallback(
    (item: PluginRecordDto) => {
      if (useInlineNav) {
        settingsNav.pushSubview(`installed:${item.dirId}`, item.displayName || item.name);
      } else {
        setLocalInstalledDirId(item.dirId);
      }
    },
    [useInlineNav, settingsNav]
  );

  const openInstallFlow = useCallback(() => {
    if (useInlineNav) {
      settingsNav.pushSubview('install', t('installModalTitle'));
    } else {
      setLocalInstallModalOpen(true);
    }
  }, [useInlineNav, settingsNav, t]);

  const closeInstalledDetails = useCallback(() => {
    if (useInlineNav) {
      settingsNav.exitSubview();
    } else {
      setLocalInstalledDirId(null);
    }
  }, [useInlineNav, settingsNav]);

  const closeInstallFlow = useCallback(() => {
    if (useInlineNav) {
      settingsNav.exitSubview();
    } else {
      setLocalInstallModalOpen(false);
    }
  }, [useInlineNav, settingsNav]);

  const activeLegacyConnections = useMemo(
    () => connections.filter((c) => c.state === 'connected'),
    [connections]
  );

  const deferredExtensionSearch = useDeferredValue(extensionSearchQuery);
  const filteredExtensions = useMemo(
    () => filterInstalledPlugins(resolvedPlugins, deferredExtensionSearch),
    [resolvedPlugins, deferredExtensionSearch]
  );

  const activeInstalledPlugin = useMemo(() => {
    if (!activeInstalledDirId) return null;
    return resolvedPlugins.find((p) => p.dirId === activeInstalledDirId) ?? null;
  }, [resolvedPlugins, activeInstalledDirId]);

  useEffect(() => {
    if (
      useInlineNav &&
      activeInstalledDirId &&
      !resolvedPluginsLoading &&
      !activeInstalledPlugin
    ) {
      settingsNav.exitSubview({ replace: true });
    }
  }, [useInlineNav, activeInstalledDirId, resolvedPluginsLoading, activeInstalledPlugin, settingsNav]);

  const handleUninstallInstalled = useCallback(
    async (dirId: string) => {
      await installedRuntime.uninstall(dirId);
      if (useInlineNav) {
        settingsNav.exitSubview({ replace: true });
      }
    },
    [installedRuntime, useInlineNav, settingsNav]
  );

  const handleToggleSharedRoots = async () => {
    if (savingRoots) return;
    setSavingRoots(true);
    try {
      await installedRuntime.updateSettings({
        ...installedRuntime.settings,
        enableSharedSystemRoots: !installedRuntime.settings.enableSharedSystemRoots,
      });
    } catch (err) {
      console.warn('[PluginsView] Failed to toggle shared system roots:', err);
    } finally {
      setSavingRoots(false);
    }
  };

  const handleDisconnectLegacy = (id: string) => {
    setLegacyActionError(null);
    legacyAction(id, 'disconnect').catch((err) => {
      const message = err instanceof Error ? err.message : String(err);
      console.warn('[PluginsView] Legacy connector disconnect failed:', err);
      setLegacyActionError(message);
    });
  };

  const handleInstallFolder = async (path: string) => {
    return installedRuntime.installFolder(path);
  };

  const handleInstallGit = async (
    repoUrl: string,
    opts?: { gitRef?: string; subdir?: string }
  ) => {
    return installedRuntime.installGit(repoUrl, opts);
  };

  const handleInstallArchive = async (path: string) => {
    return installedRuntime.installArchive(path);
  };

  const openPluginsMarketplace = useCallback(() => {
    openMarketplace({ pillar: 'plugins', subTab: 'gallery' });
  }, []);

  const catalogueContent = (
    <div className="plugin-catalogue">
      {/* Streamlined Management Header: Explore Marketplace + Add Custom MCP + Install Local */}
      <div className="plugin-mode-bar">
        <button
          type="button"
          className="primary-button plugin-install-btn"
          data-testid="plugins-explore-marketplace-btn"
          onClick={openPluginsMarketplace}
        >
          <span>{t('pluginsExploreMarketplaceBtn')}</span>
        </button>

        <div className="plugin-catalog__toolbar-actions">
          <button
            type="button"
            className="secondary-button plugin-refresh-btn"
            data-testid="plugins-add-custom-mcp-btn"
            onClick={() => setCustomMcpModalOpen(true)}
          >
            <PlusIcon />
            <span>{t('pluginsAddCustomMcpBtn')}</span>
          </button>

          <button
            type="button"
            className="secondary-button plugin-refresh-btn"
            onClick={openInstallFlow}
          >
            <PlusIcon />
            <span>{t('pluginsInstallExtensionBtn')}</span>
          </button>
        </div>
      </div>

      <div className="plugin-installed-stack">
          {/* 1. Kite Core (Built-in) */}
          <section
            className="plugin-section"
            data-testid="kite-core-modules-section"
            aria-label={t('pluginsCoreTitle')}
          >
            <div className="plugin-section__header">
              <h3 className="plugin-section__title">{t('pluginsCoreTitle')}</h3>
              <span className="plugin-core-badge">{t('pluginsCoreBadgeBuiltin')}</span>
            </div>

            <div className="plugin-core-grid">
              {coreModules.map((mod) => (
                <div key={mod.id} className="plugin-core-card">
                  <div className="plugin-core-card__head">
                    <strong className="plugin-core-card__name">{mod.name}</strong>
                    <span className="plugin-core-card__category">{mod.category}</span>
                    <span className="plugin-core-badge plugin-core-badge--active">
                      {t('pluginsCoreBadgeBuiltin')}
                    </span>
                  </div>
                  <p className="plugin-core-card__desc">{mod.description}</p>
                </div>
              ))}
            </div>
          </section>

          {/* 2. Installed Plugins */}
          <section
            className="plugin-section"
            data-testid="installed-plugins-section"
            aria-label={t('pluginsInstalledSectionTitle')}
          >
            <div className="plugin-section__header">
              <h3 className="plugin-section__title">{t('pluginsInstalledSectionTitle')}</h3>
              <span className="plugin-section__count">{resolvedPlugins.length}</span>
            </div>

            <div className="plugin-toolbar">
              <div className="plugin-toolbar__row">
                <label className="plugin-search plugin-toolbar__search">
                  <SearchIcon size={13} />
                  <input
                    aria-label={t('pluginsSearchExtensionsAria')}
                    onChange={(e) => setExtensionSearchQuery(e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape' && extensionSearchQuery) {
                        e.preventDefault();
                        setExtensionSearchQuery('');
                      }
                    }}
                    placeholder={t('pluginsSearchExtensionsPlaceholder')}
                    type="search"
                    value={extensionSearchQuery}
                  />
                  {extensionSearchQuery ? (
                    <button
                      aria-label={t('pluginsClearExtensionsSearchAria')}
                      onClick={() => setExtensionSearchQuery('')}
                      type="button"
                    >
                      <ClearIcon size={12} />
                    </button>
                  ) : null}
                </label>

                <button
                  type="button"
                  className="secondary-button plugin-refresh-btn"
                  disabled={resolvedPluginsLoading}
                  onClick={() => void installedRuntime.refresh(true)}
                >
                  <RefreshIcon size={12} />
                  <span>{t('commonRefresh')}</span>
                </button>
              </div>
            </div>

            {installedRuntime.error ? (
              <div role="alert" className="plugin-error-banner">
                <span>{installedRuntime.error}</span>
              </div>
            ) : null}

            {resolvedPlugins.length === 0 ? (
              <div className="plugin-empty-card" data-testid="plugins-empty-state">
                <span aria-hidden="true" className="plugin-empty-card__icon">
                  <PuzzleIcon size={18} />
                </span>
                <h3 className="plugin-empty-card__title">
                  {resolvedPluginsLoading
                    ? t('pluginsExtensionsLoadingTitle')
                    : t('pluginsExtensionsEmptyTitle')}
                </h3>
                <p className="plugin-empty-card__copy">
                  {t('pluginsExtensionsEmptyDesc')}
                </p>
                {!resolvedPluginsLoading ? (
                  <div className="plugin-empty-card__actions">
                    <button
                      type="button"
                      className="primary-button plugin-install-btn"
                      onClick={openPluginsMarketplace}
                    >
                      <span>{t('pluginsExploreMarketplaceBtn')}</span>
                    </button>
                    <button
                      type="button"
                      className="secondary-button plugin-refresh-btn"
                      onClick={() => setCustomMcpModalOpen(true)}
                    >
                      <PlusIcon />
                      <span>{t('pluginsAddCustomMcpBtn')}</span>
                    </button>
                  </div>
                ) : null}
              </div>
            ) : filteredExtensions.length === 0 ? (
              <p className="plugin-grid__empty">
                {t('pluginsExtensionsSearchEmpty', { query: extensionSearchQuery.trim() })}
              </p>
            ) : (
              <div className="installed-plugin-grid">
                {filteredExtensions.map((plugin) => (
                  <InstalledPluginCard
                    key={plugin.dirId}
                    plugin={plugin}
                    onOpenDetails={openInstalledDetails}
                    onToggleEnabled={installedRuntime.toggleEnabled}
                  />
                ))}
              </div>
            )}
          </section>

          {/* 3. External Host Plugin Roots (Opt-in) */}
          <section
            className="plugin-roots-card"
            data-testid="shared-roots-optin-card"
            aria-label={t('pluginsSharedRootsOptInTitle')}
          >
            <div className="plugin-roots-card__copy">
              <strong className="plugin-roots-card__title">
                {t('pluginsSharedRootsOptInTitle')}
              </strong>
              <p className="plugin-roots-card__desc">
                {t('pluginsSharedRootsOptInDesc')}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-label={t('pluginsSharedRootsAria')}
              aria-checked={resolvedPluginSettings.enableSharedSystemRoots}
              className="ui-switch"
              disabled={savingRoots}
              onClick={() => void handleToggleSharedRoots()}
            >
              <span className="ui-switch__knob" />
            </button>
          </section>

          {/* 4. Legacy Active Connectors (only rendered if genuinely connected) */}
          {activeLegacyConnections.length > 0 ? (
            <section
              className="plugin-legacy-card"
              data-testid="legacy-connectors-section"
              aria-label={t('pluginsLegacyConnectorsTitle')}
            >
              <div className="plugin-section__header">
                <h3 className="plugin-section__title">{t('pluginsLegacyConnectorsTitle')}</h3>
                <span className="plugin-section__count">{activeLegacyConnections.length}</span>
              </div>
              <p className="plugin-legacy-card__desc">{t('pluginsLegacyConnectorsDesc')}</p>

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
                      {t('pluginActionDisconnect')}
                    </button>
                  </div>
                ))}
              </div>
            </section>
          ) : null}
      </div>

      <InstalledPluginDrawer
        plugin={activeInstalledPlugin}
        isOpen={Boolean(activeInstalledPlugin)}
        onClose={closeInstalledDetails}
        presentation={useInlineNav ? 'inline' : 'modal'}
        onToggleEnabled={installedRuntime.toggleEnabled}
        onSidecarAction={installedRuntime.runSidecar}
        onFetchLogs={installedRuntime.getLogs}
        onUninstall={handleUninstallInstalled}
        onPluginsUpdated={() => void installedRuntime.refresh(true)}
        agents={coverage.agents}
        isPluginEnabledForAgent={coverage.isPluginEnabledForAgent}
        onTogglePluginForAgent={coverage.togglePluginForAgent}
      />

      <InstallPluginModal
        open={isInstallModalOpen}
        onClose={closeInstallFlow}
        presentation={useInlineNav ? 'inline' : 'modal'}
        onInstallFolder={handleInstallFolder}
        onInstallGit={handleInstallGit}
        onInstallArchive={handleInstallArchive}
      />

      <AddCustomMcpModal
        open={customMcpModalOpen}
        onClose={() => setCustomMcpModalOpen(false)}
        onInstalled={() => void installedRuntime.refresh(true)}
      />
    </div>
  );

  if (embedded) {
    return catalogueContent;
  }

  return (
    <section className="pane destination-pane plugin-pane select-none">
      <header className="pane-titlebar pane-titlebar--large">
        <span aria-hidden="true" className="pane-titlebar__icon">
          <PuzzleIcon size={16} />
        </span>
        <span className="pane-titlebar__copy">
          <strong>{t('pluginsTitle')}</strong>
          <small>{t('pluginsSubtitle')}</small>
        </span>

        {/* Global info pill */}
        <span className="plugin-pane__count-pill">
          <LayersIcon size={12} />
          <span>
            {t('pluginsHeaderCountPill', {
              installed: resolvedPlugins.length,
              core: coreModules.length,
            })}
          </span>
        </span>
      </header>
      <div className="plugin-pane__body">
        <div className="plugin-pane__column">{catalogueContent}</div>
      </div>
    </section>
  );
};

export { PluginsView as PluginsPane };
export default PluginsView;
