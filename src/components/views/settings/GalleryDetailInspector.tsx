import React, { useEffect, useState } from 'react';
import { Layers, ShieldCheck, SlidersHorizontal, Trash2 } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import {
  settingsCustomizationMessages,
  type SettingsCustomizationMessageKey,
} from '../../../lib/i18n/messages/settingsCustomization';
import { getRegisteredModById } from '../../../lib/mods/modRegistry';
import {
  REGION_MODS_CHANGED_EVENT,
  getModAssignedRegions,
  toggleModRegion,
} from '../../../lib/mods/modRuntime';
import type { ModRegion } from '../../../lib/mods/modTypes';
import type { KiteTemplateManifest } from '../../../lib/templates/templateSchema';
import type { GalleryQuickPreviewItem } from './GalleryQuickPreviewModal';
import { ModConfigForm } from './ModConfigForm';
import { getSlotCompactLabel, getSourceLabel } from './ModGalleryCards';
import {
  LayoutCompanionOptIns,
  LayoutOptionsInline,
  type LayoutApplyOptIns,
  type SelectedLayoutScope,
  type WorkspaceContextInfo,
} from './TemplateMarketplaceCards';
import './gallery-detail-inspector.css';

const PRIMARY_REGION_KEYS: Record<ModRegion, SettingsCustomizationMessageKey> = {
  'right-dock': 'slotRightDock',
  sidebar: 'slotSidebar',
  'status-bar': 'slotStatusBar',
};

export interface GalleryDetailInspectorProps {
  item: GalleryQuickPreviewItem;
  manifestById?: Map<string, KiteTemplateManifest>;
  selectedScope?: SelectedLayoutScope;
  onSelectScope?: (scope: SelectedLayoutScope) => void;
  workspaceContext?: WorkspaceContextInfo;
  layoutOptIns?: LayoutApplyOptIns;
  onChangeLayoutOptIns?: (next: LayoutApplyOptIns) => void;
  busy?: boolean;
  onUninstallLayout?: (id: string) => void;
  onUninstallMod?: (id: string) => void;
}

export const GalleryDetailInspector: React.FC<GalleryDetailInspectorProps> = ({
  item,
  manifestById,
  selectedScope = 'global',
  onSelectScope,
  workspaceContext,
  layoutOptIns,
  onChangeLayoutOptIns,
  busy = false,
  onUninstallLayout,
  onUninstallMod,
}) => {
  const { locale, t } = useMessages(settingsCustomizationMessages);
  const [, setRegionTick] = useState(0);

  useEffect(() => {
    if (item.kind !== 'mod' || typeof window === 'undefined') return undefined;
    const onChange = () => setRegionTick((n) => n + 1);
    window.addEventListener(REGION_MODS_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(REGION_MODS_CHANGED_EVENT, onChange);
  }, [item.kind]);

  if (item.kind === 'layout') {
    const manifest = manifestById?.get(item.id) ?? null;
    const options = manifest?.options ?? [];
    const recommendedMods = item.recommendedMods ?? manifest?.layout.recommendedMods ?? [];
    const hasThemeDefaults = Boolean(item.themeDefaults ?? manifest?.themeDefaults);
    const wsId = workspaceContext?.currentWorkspaceId ?? null;
    const displayDescription = item.isDefault ? t('defaultLayoutDescription') : item.description;

    const scopeOptions: ReadonlyArray<{ id: SelectedLayoutScope; label: string; disabled?: boolean }> = [
      { id: 'global', label: t('scopeGlobal') },
      { id: 'mode:code', label: t('scopeModeCode') },
      { id: 'mode:chat', label: t('scopeModeThread') },
      { id: 'workspace', label: t('modConfigWorkspace'), disabled: !wsId },
    ];

    return (
      <div className="gdi-split" data-testid="gallery-detail-inspector-layout">
        <div className="gdi-main">
          <div className="gdi-section">
            <h3 className="gdi-section__heading">{t('descriptionHeading')}</h3>
            <p className="gdi-description">{displayDescription}</p>
            {item.tags.length > 0 && (
              <div className="gdi-chip-list">
                {item.tags.map((tag) => (
                  <span key={tag} className="gdi-chip">
                    {tag}
                  </span>
                ))}
              </div>
            )}
          </div>

          {item.isInstalled && !item.isDefault && options.length > 0 && (
            <div className="gdi-section">
              <h3 className="gdi-section__heading">
                <SlidersHorizontal aria-hidden="true" size={12} />
                <span>{t('layoutOptionsHeading')}</span>
              </h3>
              <LayoutOptionsInline layoutId={item.id} options={options} />
            </div>
          )}
        </div>

        <aside className="gdi-rail">
          <div className="gdi-card">
            <div className="gdi-card__head">
              <ShieldCheck aria-hidden="true" size={13} />
              <span>{t('securityScopeHeading')}</span>
            </div>
            <p className="gdi-card__note">{t('securityLayoutNote')}</p>

            {onSelectScope && (
              <div className="gdi-field">
                <span className="gdi-field__label">{t('applyScopeLabel')}</span>
                <div className="gdi-scope-pills" role="group" aria-label={t('applyLayoutScopeAria')}>
                  {scopeOptions.map((opt) => (
                    <button
                      key={opt.id}
                      aria-pressed={selectedScope === opt.id}
                      className={`gdi-pill-btn${selectedScope === opt.id ? ' gdi-pill-btn--active' : ''}`}
                      disabled={opt.disabled}
                      onClick={() => onSelectScope(opt.id)}
                      type="button"
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {layoutOptIns && onChangeLayoutOptIns && (recommendedMods.length > 0 || hasThemeDefaults) && (
              <LayoutCompanionOptIns
                hasThemeDefaults={hasThemeDefaults}
                layoutId={item.id}
                onChange={onChangeLayoutOptIns}
                optIns={layoutOptIns}
                recommendedModsCount={recommendedMods.length}
              />
            )}

            {item.isInstalled && !item.isDefault && onUninstallLayout && (
              <button
                className="secondary-button gdi-danger-btn"
                data-testid="gallery-preview-action-uninstall"
                disabled={busy}
                onClick={() => onUninstallLayout(item.id)}
                type="button"
              >
                <Trash2 aria-hidden="true" size={12} />
                <span>{t('uninstallPackBtn')}</span>
              </button>
            )}
          </div>
        </aside>
      </div>
    );
  }

  // Mod Detail Inspector
  const registeredMod = getRegisteredModById(item.id);
  const manifest = registeredMod?.manifest ?? null;
  const assignedRegions = item.isInstalled ? getModAssignedRegions(item.id) : [];
  const hasConfigSchema = Boolean(manifest?.configSchema && manifest.configSchema.length > 0);

  return (
    <div className="gdi-split" data-testid="gallery-detail-inspector-mod">
      <div className="gdi-main">
        <div className="gdi-section">
          <h3 className="gdi-section__heading">{t('descCapabilitiesHeading')}</h3>
          <p className="gdi-description">{item.description}</p>

          <div className="gdi-cap-grid">
            <div className="gdi-cap-group">
              <span className="gdi-cap-label">
                {t('inspectorSurfacesHeading', { count: item.allowedSlots.length })}
              </span>
              <div className="gdi-chip-list">
                {item.allowedSlots.map((slot) => (
                  <span key={slot} className="gdi-chip">
                    {getSlotCompactLabel(slot, locale)}
                  </span>
                ))}
              </div>
            </div>
            {item.dataSlices.length > 0 && (
              <div className="gdi-cap-group">
                <span className="gdi-cap-label">{t('liveDataHeading')}</span>
                <div className="gdi-chip-list">
                  {item.dataSlices.map((slice) => (
                    <span key={slice} className="gdi-chip gdi-chip--accent">
                      {getSourceLabel(slice, locale)}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {item.isInstalled && manifest && hasConfigSchema && (
          <div className="gdi-section">
            <h3 className="gdi-section__heading">
              <SlidersHorizontal aria-hidden="true" size={12} />
              <span>{t('modConfigHeading')}</span>
            </h3>
            <ModConfigForm disabled={busy} manifest={manifest} />
          </div>
        )}
      </div>

      <aside className="gdi-rail">
        <div className="gdi-card">
          <div className="gdi-card__head">
            <Layers aria-hidden="true" size={13} />
            <span>{t('regionsSandboxHeading')}</span>
          </div>
          <p className="gdi-card__note">{t('sandboxNote')}</p>

          {item.isInstalled && item.allowedRegions.length > 0 && (
            <div className="gdi-field">
              <span className="gdi-field__label">{t('activeProjectionsLabel')}</span>
              <div className="gdi-scope-pills" role="group" aria-label={t('modRegionsAria')}>
                {item.allowedRegions.map((region) => {
                  const active = assignedRegions.includes(region);
                  return (
                    <button
                      key={region}
                      aria-pressed={active}
                      className={`gdi-pill-btn${active ? ' gdi-pill-btn--active' : ''}`}
                      data-testid={`gallery-detail-mod-region-${region}`}
                      disabled={busy}
                      onClick={() => toggleModRegion(item.id, region)}
                      type="button"
                    >
                      {PRIMARY_REGION_KEYS[region] ? t(PRIMARY_REGION_KEYS[region]) : region}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {item.isInstalled && !item.isOfficial && onUninstallMod && (
            <button
              className="secondary-button gdi-danger-btn"
              data-testid="gallery-preview-action-uninstall"
              disabled={busy}
              onClick={() => onUninstallMod(item.id)}
              type="button"
            >
              <Trash2 aria-hidden="true" size={12} />
              <span>{t('uninstallModBtn')}</span>
            </button>
          )}
        </div>
      </aside>
    </div>
  );
};
