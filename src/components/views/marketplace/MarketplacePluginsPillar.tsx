import React from 'react';
import { Sparkles } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { browserMarketplacePanelsMessages } from '../../../lib/i18n/messages/browserMarketplacePanels';
import { routinesPluginsNotificationsMessages } from '../../../lib/i18n/messages/routinesPluginsNotifications';
import type { GallerySubTab } from '../settings/ModGalleryToolbar';
import { PluginCatalogTab } from '../plugins/PluginCatalogTab';
import { InstalledPluginCard } from '../plugins/InstalledPluginCard';
import type { PluginRecordDto } from '../../../lib/ipc/pluginRuntime';

export interface MarketplacePluginsPillarProps {
  subTab: GallerySubTab;
  workspaceId: string | null;
  query: string;
  pluginRefreshToken: number;
  installedPlugins: PluginRecordDto[];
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
    <div className="mkt-installed-wrap" data-testid="marketplace-installed-plugins">
      <div className="plugin-toolbar__row">
        <button
          type="button"
          className="primary-button plugin-install-btn"
          onClick={onOpenAddCustomMcp}
        >
          <span>+ {tPlugins('pluginsAddCustomMcpBtn')}</span>
        </button>
        <button
          type="button"
          className="secondary-button plugin-refresh-btn"
          onClick={onOpenInstallLocal}
        >
          <span>{tPlugins('pluginsInstallExtensionBtn')}</span>
        </button>
      </div>
      {installedPlugins.length === 0 ? (
        <div className="mkt-empty">
          <Sparkles aria-hidden="true" size={18} />
          <p>{t('mktInstalledPluginsEmpty')}</p>
          <button
            className="primary-button"
            onClick={onExplorePlugins}
            type="button"
          >
            {t('mktExplorePluginsBtn')}
          </button>
        </div>
      ) : (
        <div className="installed-plugin-grid">
          {installedPlugins.map((plugin) => (
            <InstalledPluginCard
              key={plugin.dirId}
              plugin={plugin}
              onOpenDetails={(item) => onOpenPluginDetails(item.dirId)}
              onToggleEnabled={onTogglePluginEnabled}
            />
          ))}
        </div>
      )}
    </div>
  );
};
