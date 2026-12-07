import React, { useEffect, useState } from 'react';
import { Layers, ShieldCheck, SlidersHorizontal, Trash2 } from 'lucide-react';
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
import { SLOT_COMPACT_LABELS, SOURCE_LABELS } from './ModGalleryCards';
import {
  LayoutCompanionOptIns,
  LayoutOptionsInline,
  type LayoutApplyOptIns,
  type SelectedLayoutScope,
  type WorkspaceContextInfo,
} from './TemplateMarketplaceCards';
import './gallery-detail-inspector.css';

const PRIMARY_REGION_LABELS: Record<ModRegion, string> = {
  'right-dock': 'Dock derecho',
  sidebar: 'Barra lateral',
  'status-bar': 'Barra de estado',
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

    const scopeOptions: ReadonlyArray<{ id: SelectedLayoutScope; label: string; disabled?: boolean }> = [
      { id: 'global', label: 'Global' },
      { id: 'mode:code', label: 'Modo Code' },
      { id: 'mode:chat', label: 'Modo Thread' },
      { id: 'workspace', label: 'Workspace', disabled: !wsId },
    ];

    return (
      <div className="gdi-split" data-testid="gallery-detail-inspector-layout">
        <div className="gdi-main">
          <div className="gdi-section">
            <h3 className="gdi-section__heading">Descripción</h3>
            <p className="gdi-description">{item.description}</p>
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
                <span>Opciones del layout</span>
              </h3>
              <LayoutOptionsInline layoutId={item.id} options={options} />
            </div>
          )}
        </div>

        <aside className="gdi-rail">
          <div className="gdi-card">
            <div className="gdi-card__head">
              <ShieldCheck aria-hidden="true" size={13} />
              <span>Seguridad y alcance</span>
            </div>
            <p className="gdi-card__note">
              Paquete declarativo verificado por SHA-256. Nunca altera tus archivos ni tus sesiones.
            </p>

            {onSelectScope && (
              <div className="gdi-field">
                <span className="gdi-field__label">Alcance al aplicar</span>
                <div className="gdi-scope-pills" role="group" aria-label="Alcance al aplicar layout">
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
                <span>Desinstalar paquete</span>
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
          <h3 className="gdi-section__heading">Descripción y capacidades</h3>
          <p className="gdi-description">{item.description}</p>

          <div className="gdi-cap-grid">
            <div className="gdi-cap-group">
              <span className="gdi-cap-label">Superficies ({item.allowedSlots.length})</span>
              <div className="gdi-chip-list">
                {item.allowedSlots.map((slot) => (
                  <span key={slot} className="gdi-chip">
                    {SLOT_COMPACT_LABELS[slot] ?? slot}
                  </span>
                ))}
              </div>
            </div>
            {item.dataSlices.length > 0 && (
              <div className="gdi-cap-group">
                <span className="gdi-cap-label">Datos en vivo</span>
                <div className="gdi-chip-list">
                  {item.dataSlices.map((slice) => (
                    <span key={slice} className="gdi-chip gdi-chip--accent">
                      {SOURCE_LABELS[slice] ?? slice}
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
              <span>Configuración del mod</span>
            </h3>
            <ModConfigForm disabled={busy} manifest={manifest} />
          </div>
        )}
      </div>

      <aside className="gdi-rail">
        <div className="gdi-card">
          <div className="gdi-card__head">
            <Layers aria-hidden="true" size={13} />
            <span>Regiones y sandbox</span>
          </div>
          <p className="gdi-card__note">
            Ejecución aislada bajo el sandbox de Kite sin código arbitrario. Activa las regiones donde quieres proyectarlo.
          </p>

          {item.isInstalled && item.allowedRegions.length > 0 && (
            <div className="gdi-field">
              <span className="gdi-field__label">Proyecciones activas</span>
              <div className="gdi-scope-pills" role="group" aria-label="Regiones del mod">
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
                      {PRIMARY_REGION_LABELS[region] ?? region}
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
              <span>Desinstalar mod</span>
            </button>
          )}
        </div>
      </aside>
    </div>
  );
};
