import React from 'react';
import type {
  McpAppEntrypointDto,
  SidecarStatusSnapshot,
} from '../../lib/ipc/pluginRuntime';
import { getLocalizedModName } from '../../lib/mods/modLocalization';
import type { ActiveRegionMod } from '../../lib/mods/modTypes';
import { resolvePanelMenuLabel, type StandardMenuTabKind } from './dockConfig';
import { builtInPanelRegistry, renderModIconGlyph } from '../../lib/panels/builtInPanels';
import { PuzzleIcon } from '../views/plugins/pluginIcons';
import { useMessages } from '../../lib/i18n';
import { rightDockChromeMessages } from '../../lib/i18n/messages/rightDockChrome';
import '../views/sidecar-panel.css';

export interface DockNewTabMenuProps {
  isOpen: boolean;
  onClose: () => void;
  highlightedMenuId: string | null;
  setHighlightedMenuId: (id: string | null) => void;
  onOpenStandardTab: (kind: StandardMenuTabKind) => void;
  sidecars?: SidecarStatusSnapshot[];
  onOpenSidecarTab?: (sidecar: SidecarStatusSnapshot) => void;
  mcpAppEntrypoints?: McpAppEntrypointDto[];
  onOpenMcpAppTab?: (entry: McpAppEntrypointDto) => void;
  regionMods?: ActiveRegionMod[];
  onOpenModTab?: (entry: ActiveRegionMod) => void;
  onExploreMods?: () => void;
  menuRef?: React.RefObject<HTMLDivElement | null>;
}

function getSidecarDotTone(state: SidecarStatusSnapshot['state']): 'running' | 'starting' | 'crashed' | 'stopped' {
  if (state === 'running') return 'running';
  if (state === 'starting') return 'starting';
  if (state === 'crashed' || state === 'unhealthy') return 'crashed';
  return 'stopped';
}

export interface McpAppPluginGroup {
  pluginId: string;
  pluginName: string;
  entries: McpAppEntrypointDto[];
}

/**
 * Keeps only standalone panel-eligible MCP Apps (`aux_pane` or `global`) that
 * can open without mandatory tool arguments. Inline tool-result widgets stay in chat.
 */
export function filterPanelMcpAppEntrypoints(
  entrypoints: readonly McpAppEntrypointDto[],
): McpAppEntrypointDto[] {
  return entrypoints.filter(
    (entry) =>
      (entry.surface === 'aux_pane' || entry.surface === 'global') &&
      !entry.requiresInput,
  );
}

/**
 * Groups standalone MCP Apps by owning plugin in stable discovery order.
 */
export function groupMcpAppEntrypointsByPlugin(
  entrypoints: readonly McpAppEntrypointDto[],
): McpAppPluginGroup[] {
  const byPlugin = new Map<string, McpAppPluginGroup>();
  for (const entry of entrypoints) {
    const key = (entry.pluginId || entry.serverName || 'plugin').trim();
    const existing = byPlugin.get(key);
    if (existing) {
      existing.entries.push(entry);
    } else {
      byPlugin.set(key, {
        pluginId: key,
        pluginName: entry.pluginName?.trim() || key,
        entries: [entry],
      });
    }
  }
  return Array.from(byPlugin.values());
}

export const DockNewTabMenu: React.FC<DockNewTabMenuProps> = ({
  isOpen,
  onClose,
  highlightedMenuId,
  setHighlightedMenuId,
  onOpenStandardTab,
  sidecars = [],
  onOpenSidecarTab,
  mcpAppEntrypoints = [],
  onOpenMcpAppTab,
  regionMods = [],
  onOpenModTab,
  onExploreMods,
  menuRef,
}) => {
  const { locale, t } = useMessages(rightDockChromeMessages);

  if (!isOpen) return null;

  const panelMcpApps = filterPanelMcpAppEntrypoints(mcpAppEntrypoints);
  const groupedMcpApps = groupMcpAppEntrypointsByPlugin(panelMcpApps);

  return (
    <>
      <div
        data-no-drag
        data-dock-menu-backdrop="true"
        style={{ position: 'fixed', inset: 0, zIndex: 59 }}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={onClose}
      />
      <div
        ref={menuRef as any}
        role="menu"
        aria-label={t('newTab')}
        data-no-drag
        className="ui-menu side-panel-add-menu scroll-quiet"
        onMouseDown={(e) => e.stopPropagation()}
        onMouseLeave={() => setHighlightedMenuId(null)}
        style={{
          position: 'absolute',
          top: 'calc(var(--pane-header-height, 36px) + 2px)',
          right: 0,
          zIndex: 60,
        }}
      >
        <div className="ui-menu__header" role="presentation">
          <span className="ui-menu__title">{t('newTab')}</span>
        </div>
        <div aria-hidden="true" className="ui-menu__rule" />

        {builtInPanelRegistry.getStandardMenuPanels().map((def) => {
          const kind = def.kind as StandardMenuTabKind;
          const id = `std-${kind}`;
          const isHighlighted = highlightedMenuId === id;
          const icon = builtInPanelRegistry.resolveTabDef({ id: def.id, kind: def.kind }).renderIcon();
          const label = resolvePanelMenuLabel(def.id, def.menuLabel ?? def.title, locale);
          return (
            <div
              key={kind}
              role="menuitem"
              tabIndex={-1}
              className="ui-menu__row"
              data-highlighted={isHighlighted ? 'true' : undefined}
              onMouseEnter={() => setHighlightedMenuId(id)}
              onClick={() => onOpenStandardTab(kind)}
            >
              <span aria-hidden="true" className="ui-menu__icon">
                {icon}
              </span>
              <span className="ui-menu__label">
                <span className="ui-menu__row-title">{label}</span>
              </span>
              {def.shortcut && (
                <span aria-hidden="true" className="ui-menu__shortcut">
                  {def.shortcut}
                </span>
              )}
            </div>
          );
        })}

        {sidecars.length > 0 && (
          <>
            <div aria-hidden="true" className="ui-menu__rule" />
            <div className="ui-menu__heading" role="presentation">
              {t('extensions')}
            </div>

            {sidecars.map((sidecar) => {
              const id = `sidecar-${sidecar.namespacedId}`;
              const isHighlighted = highlightedMenuId === id;
              const label =
                sidecar.views[0]?.title?.trim() ||
                sidecar.displayName ||
                sidecar.sidecarId;
              const dotTone = getSidecarDotTone(sidecar.state);
              return (
                <div
                  key={sidecar.namespacedId}
                  role="menuitem"
                  tabIndex={-1}
                  className="ui-menu__row"
                  data-highlighted={isHighlighted ? 'true' : undefined}
                  onMouseEnter={() => setHighlightedMenuId(id)}
                  onClick={() => onOpenSidecarTab?.(sidecar)}
                >
                  <span aria-hidden="true" className="ui-menu__icon">
                    <span
                      className={`sidecar-status-dot sidecar-status-dot--${dotTone}`}
                      data-state={sidecar.state}
                    />
                  </span>
                  <span className="ui-menu__label">
                    <span className="ui-menu__row-title">{label}</span>
                  </span>
                </div>
              );
            })}
          </>
        )}

        {groupedMcpApps.length > 0 && (
          <>
            <div aria-hidden="true" className="ui-menu__rule" />
            <div className="ui-menu__heading" role="presentation">
              {t('mcpApps')}
            </div>

            {groupedMcpApps.map((group) => {
              const showGroupSubheading = groupedMcpApps.length > 1 || group.entries.length > 1;
              return (
                <React.Fragment key={`mcp-group-${group.pluginId}`}>
                  {showGroupSubheading && (
                    <div
                      className="ui-menu__subheading"
                      role="presentation"
                      data-testid={`dock-mcp-app-group-${group.pluginId}`}
                      style={{
                        padding: '4px 10px 2px',
                        fontSize: '10px',
                        fontWeight: 600,
                        letterSpacing: '0.03em',
                        color: 'var(--text-tertiary)',
                        opacity: 0.9,
                      }}
                    >
                      {group.pluginName}
                    </div>
                  )}
                  {group.entries.map((entry) => {
                    const id = `mcp-app-${entry.id}`;
                    const isHighlighted = highlightedMenuId === id;
                    const label = entry.title?.trim() || entry.toolName;
                    return (
                      <div
                        key={entry.id}
                        role="menuitem"
                        tabIndex={-1}
                        className="ui-menu__row"
                        data-highlighted={isHighlighted ? 'true' : undefined}
                        onMouseEnter={() => setHighlightedMenuId(id)}
                        onClick={() => onOpenMcpAppTab?.(entry)}
                      >
                        <span aria-hidden="true" className="ui-menu__icon">
                          <PuzzleIcon size={13} />
                        </span>
                        <span className="ui-menu__label">
                          <span className="ui-menu__row-title">{label}</span>
                        </span>
                        {!showGroupSubheading && group.pluginName && (
                          <span
                            aria-hidden="true"
                            className="ui-menu__shortcut"
                            style={{ fontSize: '10px' }}
                          >
                            {group.pluginName}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </React.Fragment>
              );
            })}
          </>
        )}

        {(regionMods.length > 0 || Boolean(onExploreMods)) && (
          <>
            <div aria-hidden="true" className="ui-menu__rule" />
            <div className="ui-menu__heading" role="presentation">
              {t('mods')}
            </div>

            {regionMods.map((entry) => {
              const id = `mod-${entry.manifest.id}`;
              const isHighlighted = highlightedMenuId === id;
              return (
                <div
                  key={entry.manifest.id}
                  role="menuitem"
                  tabIndex={-1}
                  className="ui-menu__row"
                  data-highlighted={isHighlighted ? 'true' : undefined}
                  onMouseEnter={() => setHighlightedMenuId(id)}
                  onClick={() => onOpenModTab?.(entry)}
                >
                  <span aria-hidden="true" className="ui-menu__icon">
                    {renderModIconGlyph(entry.manifest.iconName)}
                  </span>
                  <span className="ui-menu__label">
                    <span className="ui-menu__row-title">
                      {getLocalizedModName(entry.manifest.id, entry.manifest.name, locale)}
                    </span>
                  </span>
                </div>
              );
            })}

            {onExploreMods && (
              <div
                key="mod-explore"
                role="menuitem"
                tabIndex={-1}
                className="ui-menu__row"
                data-testid="dock-new-tab-explore-mods"
                data-highlighted={highlightedMenuId === 'mod-explore' ? 'true' : undefined}
                onMouseEnter={() => setHighlightedMenuId('mod-explore')}
                onClick={() => onExploreMods()}
              >
                <span aria-hidden="true" className="ui-menu__icon">
                  <PuzzleIcon size={13} />
                </span>
                <span className="ui-menu__label">
                  <span className="ui-menu__row-title">{t('exploreMods')}</span>
                </span>
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
};
