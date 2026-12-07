import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Eye } from 'lucide-react';
import type { GalleryPreviewImagesMap } from '../../../lib/ipc/galleryPreviews';
import {
  listInstalledModsWithWarnings,
  sideloadLocalModPack,
  type InstalledModDto,
  type InstalledModWarningDto,
  type ModCatalogEntryDto,
  type ModCatalogFetchResult,
} from '../../../lib/ipc/modCatalog';
import { getRegisteredModById, modAllowsDock } from '../../../lib/mods/modRegistry';
import { hasModRenderer } from '../../../lib/mods/modRendererRegistry';
import {
  REGION_MODS_CHANGED_EVENT,
  getModAssignedRegions,
  toggleModRegion,
} from '../../../lib/mods/modRuntime';
import {
  getManifestAllowedSlots,
  getManifestDefaultSlots,
} from '../../../lib/mods/modSchema';
import type {
  ModCategory,
  ModDataSliceKey,
  ModDataSource,
  ModExtensionSlot,
  ModIconName,
  ModRegion,
  ModRuntimeKind,
  RegisteredModEntry,
} from '../../../lib/mods/modTypes';
import { ModConfigForm } from './ModConfigForm';
import { ModPreviewMini } from './ModPreviewMini';
import {
  ModGalleryToolbar,
  matchesModFilters,
  type GallerySubTab,
  type ModCategoryFilter,
  type ModRegionFilter,
} from './ModGalleryToolbar';
import { formatBytes } from './TemplateMarketplaceCards';
import {
  AlertCircleIcon,
  ArrowDownToLineIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  GaugeIcon,
  PuzzleIcon,
  ScrollTextIcon,
  ShieldIcon,
  SparklesIcon,
  SquareTerminalIcon,
  TrashIcon,
  UploadIcon,
  XIcon,
} from './icons';

export const SLOT_LABELS: Record<ModExtensionSlot, string> = {
  'right-dock': 'Dock derecho',
  'bottom-drawer': 'Drawer inferior',
  sidebar: 'Barra lateral',
  'status-bar': 'Barra de estado',
  'sidebar.top-bar': 'Barra superior lateral',
  'sidebar.mod-dock': 'Dock lateral de mods',
  'sidebar.footer-slot': 'Pie lateral',
  'thread-row.badge': 'Insignia en hilos',
  'workspace-row.badge': 'Insignia en workspaces',
  'agent-row.badge': 'Insignia en agentes',
  'composer.toolbar': 'Barra del compositor',
  'command-palette.commands': 'Paleta de comandos',
};

export const SLOT_COMPACT_LABELS: Record<ModExtensionSlot, string> = {
  'right-dock': 'Dock',
  'bottom-drawer': 'Drawer inferior',
  sidebar: 'Barra lateral',
  'status-bar': 'Barra de estado',
  'sidebar.top-bar': 'Superior lateral',
  'sidebar.mod-dock': 'Dock lateral',
  'sidebar.footer-slot': 'Pie lateral',
  'thread-row.badge': 'En hilos',
  'workspace-row.badge': 'En workspaces',
  'agent-row.badge': 'En agentes',
  'composer.toolbar': 'Compositor',
  'command-palette.commands': 'Paleta',
};

const PRIMARY_REGION_SET = new Set<ModExtensionSlot>([
  'right-dock',
  'bottom-drawer',
  'sidebar',
  'status-bar',
]);

const CATEGORY_LABELS: Record<ModCategory, string> = {
  telemetry: 'Telemetría',
  workflow: 'Flujo',
  navigation: 'Navegación',
  extension: 'Extensión',
};

export const SOURCE_LABELS: Record<ModDataSource | ModDataSliceKey, string> = {
  agents: 'Agentes',
  subagents: 'Subagentes',
  threads: 'Hilos',
  quotas: 'Cuotas',
  tasks: 'Tareas',
  diffs: 'Diffs',
  workspace: 'Workspace',
  skills: 'Skills',
  oddSpecs: 'Specs ODD',
  git: 'Git',
  asks: 'Aprobaciones',
  ports: 'Puertos locales',
  session: 'Sesión',
};

function runtimeBadgeLabel(kind: ModRuntimeKind, modId?: string): string {
  if (kind === 'sandboxed-mcp') return 'MCP aislado';
  if (kind === 'sandboxed-sidecar') return 'Sidecar aislado';
  if (modId && hasModRenderer(modId)) return 'Interactivo';
  return 'Declarativo';
}

const GlyphSvg: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <svg
    aria-hidden="true"
    fill="none"
    height={15}
    stroke="currentColor"
    strokeLinecap="round"
    strokeLinejoin="round"
    strokeWidth={1.75}
    viewBox="0 0 24 24"
    width={15}
  >
    {children}
  </svg>
);

export const ModGlyph: React.FC<{ iconName: ModIconName }> = ({ iconName }) => {
  switch (iconName) {
    case 'gauge':
      return <GaugeIcon aria-hidden="true" size={15} />;
    case 'sparkles':
      return <SparklesIcon aria-hidden="true" size={15} />;
    case 'list-todo':
      return <ScrollTextIcon aria-hidden="true" size={15} />;
    case 'git-diff':
    case 'folder-git':
      return <SquareTerminalIcon aria-hidden="true" size={15} />;
    case 'radar':
    case 'activity':
      return <GlyphSvg><path d="M22 12h-4l-3 9L9 3l-3 9H2" /></GlyphSvg>;
    case 'timer':
      return (
        <GlyphSvg>
          <circle cx="12" cy="13" r="8" />
          <path d="M12 9v4l2 2" />
          <path d="M5 3 2 6" />
          <path d="m22 6-3-3" />
        </GlyphSvg>
      );
    case 'layers':
      return (
        <GlyphSvg>
          <polygon points="12 2 2 7 12 12 22 7 12 2" />
          <polyline points="2 17 12 22 22 17" />
          <polyline points="2 12 12 17 22 12" />
        </GlyphSvg>
      );
    case 'notebook-pen':
      return (
        <GlyphSvg>
          <path d="M13.4 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7.4" />
          <path d="M2 6h4" /><path d="M2 10h4" /><path d="M2 14h4" /><path d="M2 18h4" />
          <path d="M21.378 5.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z" />
        </GlyphSvg>
      );
    case 'flame':
      return (
        <GlyphSvg>
          <path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z" />
        </GlyphSvg>
      );
    case 'presentation':
      return (
        <GlyphSvg>
          <path d="M2 3h20" />
          <path d="M21 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3" />
          <path d="m7 21 5-5 5 5" />
        </GlyphSvg>
      );
    default:
      return <PuzzleIcon aria-hidden="true" size={15} />;
  }
};

export interface InstalledModCardProps {
  entry: RegisteredModEntry;
  diskSizeBytes?: number;
  hasUpdate: boolean;
  isEnabled: boolean;
  assignedRegion?: ModRegion;
  assignedRegions?: ModExtensionSlot[];
  workspaceId?: string | null;
  previewImageUrl?: string | null;
  previewImages?: GalleryPreviewImagesMap | null;
  isBusy: boolean;
  onToggle: (id: string) => void;
  onSelectRegion?: (id: string, region: ModRegion) => void;
  onToggleRegion?: (id: string, region: ModExtensionSlot) => void;
  onUpdate?: (id: string) => void;
  onUninstall?: (id: string) => void;
  onQuickPreview?: () => void;
}

export const InstalledModCard: React.FC<InstalledModCardProps> = ({
  entry,
  diskSizeBytes,
  hasUpdate,
  isEnabled,
  assignedRegion,
  assignedRegions,
  workspaceId,
  previewImageUrl,
  previewImages,
  isBusy,
  onToggle,
  onToggleRegion,
  onUpdate,
  onUninstall,
  onQuickPreview,
}) => {
  const { manifest, origin } = entry;
  const isOfficial = origin === 'built-in';
  const isSandboxed = manifest.runtimeKind !== 'declarative';
  const [configOpen, setConfigOpen] = useState(false);
  const [, setRuntimeTick] = useState(0);

  useEffect(() => {
    if (assignedRegions !== undefined || typeof window === 'undefined') return undefined;
    const onChanged = () => setRuntimeTick((t) => t + 1);
    window.addEventListener(REGION_MODS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(REGION_MODS_CHANGED_EVENT, onChanged);
  }, [assignedRegions]);

  const activeSlots: ModExtensionSlot[] =
    assignedRegions !== undefined
      ? assignedRegions
      : getRegisteredModById(manifest.id)
        ? getModAssignedRegions(manifest.id)
        : assignedRegion
          ? [assignedRegion]
          : getManifestDefaultSlots(manifest);

  const allowedSlots = getManifestAllowedSlots(manifest);
  const primarySlots = allowedSlots.filter((slot) => PRIMARY_REGION_SET.has(slot));
  const extensionSlots = allowedSlots.filter((slot) => !PRIMARY_REGION_SET.has(slot));
  const orderedSlots = [...primarySlots, ...extensionSlots];
  const dockCapable = modAllowsDock(manifest);
  const configCount = manifest.configSchema?.length ?? 0;

  const handleToggleSlot = (slot: ModExtensionSlot) => {
    if (onToggleRegion) {
      onToggleRegion(manifest.id, slot);
    } else {
      toggleModRegion(manifest.id, slot);
    }
  };

  return (
    <article
      className="mod-card"
      data-active={isEnabled ? 'true' : 'false'}
      data-testid={`mod-card-${manifest.id}`}
    >
      <div className="mod-card__head">
        <div className="mod-card__identity">
          <div className="mod-card__icon-box">
            <ModGlyph iconName={manifest.iconName} />
          </div>
          <div className="mod-card__title-block">
            <div className="mod-card__title-row">
              <h3 className="mod-card__name">{manifest.name}</h3>
              <span className="mod-card__version">v{manifest.version}</span>
            </div>
            <div className="mod-card__submeta">
              <span>{CATEGORY_LABELS[manifest.category]}</span>
              <span>·</span>
              <span>{isOfficial ? '0 B extra' : formatBytes(diskSizeBytes ?? 0)}</span>
            </div>
          </div>
        </div>

        <div className="mod-card__badges">
          {isOfficial && (
            <span className="mod-card__badge mod-card__badge--official">
              <ShieldIcon aria-hidden="true" size={10} />
              <span>Oficial</span>
            </span>
          )}
          <span className={`mod-card__badge${isSandboxed ? ' mod-card__badge--sandboxed' : ''}`}>
            <span>{runtimeBadgeLabel(manifest.runtimeKind, manifest.id)}</span>
          </span>
        </div>
      </div>

      <p className="mod-card__desc">{manifest.description}</p>

      <ModPreviewMini
        allowedRegions={manifest.allowedRegions}
        allowedSlots={allowedSlots}
        category={manifest.category}
        defaultRegion={manifest.defaultRegion}
        modId={manifest.id}
        name={manifest.name}
        onQuickPreview={onQuickPreview}
        previewImages={previewImages ?? manifest.previewImages ?? null}
        previewImageUrl={previewImageUrl ?? manifest.previewImageUrl ?? null}
        runtimeKind={manifest.runtimeKind}
        widgets={manifest.widgets}
      />

      <div className="mod-card__regions">
        <span className="mod-card__regions-label">Proyecciones activas</span>
        {orderedSlots.length > 0 && (
          <div
            aria-label={`Proyecciones de ${manifest.name}`}
            className="mod-card__slot-chips"
            data-testid={`mod-slots-${manifest.id}`}
            role="group"
          >
            {orderedSlots.map((slot) => {
              const fullLabel = SLOT_LABELS[slot];
              const pressed = activeSlots.includes(slot);
              const slotKind = PRIMARY_REGION_SET.has(slot) ? 'region' : 'extension';
              return (
                <button
                  key={slot}
                  aria-label={fullLabel}
                  aria-pressed={pressed}
                  className="mod-card__slot-pill"
                  data-region={slot}
                  data-slot-kind={slotKind}
                  disabled={isBusy}
                  onClick={() => handleToggleSlot(slot)}
                  title={fullLabel}
                  type="button"
                >
                  {SLOT_COMPACT_LABELS[slot]}
                </button>
              );
            })}
          </div>
        )}

        {dockCapable && (
          <p className="mod-card__dock-hint" data-testid={`mod-dock-hint-${manifest.id}`}>
            Siempre disponible en Nueva pestaña → Mods al activarse.
          </p>
        )}
      </div>

      {configCount > 0 && (
        <div className="mod-card__config-section">
          <button
            aria-expanded={configOpen}
            className="mod-card__config-toggle"
            data-testid={`mod-config-toggle-${manifest.id}`}
            disabled={isBusy}
            onClick={() => setConfigOpen((prev) => !prev)}
            type="button"
          >
            <span>Configuración ({configCount})</span>
            {configOpen ? (
              <ChevronUpIcon aria-hidden="true" size={13} />
            ) : (
              <ChevronDownIcon aria-hidden="true" size={13} />
            )}
          </button>
          {configOpen && (
            <ModConfigForm disabled={isBusy} manifest={manifest} workspaceId={workspaceId} />
          )}
        </div>
      )}

      <div className="mod-card__actions">
        <button
          aria-pressed={isEnabled}
          className={`${isEnabled ? 'primary-button' : 'secondary-button'} mod-card__btn`}
          data-action="toggle"
          disabled={isBusy}
          onClick={() => onToggle(manifest.id)}
          type="button"
        >
          {isEnabled && <CheckIcon aria-hidden="true" size={11} />}
          <span>{isEnabled ? 'Activado' : 'Desactivado'}</span>
        </button>

        {hasUpdate && onUpdate && (
          <button
            className="secondary-button mod-card__btn"
            data-action="update"
            disabled={isBusy}
            onClick={() => onUpdate(manifest.id)}
            type="button"
          >
            <ArrowDownToLineIcon aria-hidden="true" size={12} />
            <span>Actualizar</span>
          </button>
        )}

        {onQuickPreview && (
          <button
            className="ghost-button mod-card__btn"
            data-action="quick-preview"
            data-testid={`mod-quick-preview-btn-${manifest.id}`}
            disabled={isBusy}
            onClick={onQuickPreview}
            type="button"
          >
            <Eye aria-hidden="true" size={12} />
            <span>Vista rápida</span>
          </button>
        )}

        {!isOfficial && onUninstall && (
          <button
            aria-label={`Eliminar ${manifest.name}`}
            className="ghost-button mod-card__btn mod-card__btn--danger"
            data-action="remove"
            disabled={isBusy}
            onClick={() => onUninstall(manifest.id)}
            type="button"
          >
            <TrashIcon aria-hidden="true" size={12} />
            <span>Eliminar</span>
          </button>
        )}
      </div>
    </article>
  );
};

export interface CatalogModCardProps {
  entry: ModCatalogEntryDto;
  isEnabled: boolean;
  isBusy: boolean;
  onInstall: (entry: ModCatalogEntryDto, enableAfter: boolean) => void;
  onToggle: (id: string) => void;
  onQuickPreview?: () => void;
}

export const CatalogModCard: React.FC<CatalogModCardProps> = ({
  entry,
  isEnabled,
  isBusy,
  onInstall,
  onToggle,
  onQuickPreview,
}) => {
  const isSandboxed = entry.runtimeKind !== 'declarative';
  const slotsToShow: ModExtensionSlot[] =
    entry.allowedSlots && entry.allowedSlots.length > 0
      ? entry.allowedSlots
      : entry.allowedRegions;
  const sourcesToShow: Array<ModDataSource | ModDataSliceKey> =
    entry.dataSlices && entry.dataSlices.length > 0 ? entry.dataSlices : entry.dataSources;

  return (
    <article
      className="mod-card"
      data-active={isEnabled ? 'true' : 'false'}
      data-testid={`mod-card-${entry.id}`}
    >
      <div className="mod-card__head">
        <div className="mod-card__identity">
          <div className="mod-card__icon-box">
            <ModGlyph iconName={entry.iconName} />
          </div>
          <div className="mod-card__title-block">
            <div className="mod-card__title-row">
              <h3 className="mod-card__name">{entry.name}</h3>
              <span className="mod-card__version">v{entry.version}</span>
            </div>
            <div className="mod-card__submeta">
              <span>{CATEGORY_LABELS[entry.category]}</span>
              <span>·</span>
              <span>{formatBytes(entry.downloadSizeBytes)}</span>
            </div>
          </div>
        </div>

        <div className="mod-card__badges">
          <span className={`mod-card__badge${isSandboxed ? ' mod-card__badge--sandboxed' : ''}`}>
            <span>{runtimeBadgeLabel(entry.runtimeKind, entry.id)}</span>
          </span>
          {entry.installed && !entry.updateAvailable && (
            <span className="mod-card__badge mod-card__badge--installed">
              <CheckIcon aria-hidden="true" size={10} />
              <span>Instalado</span>
            </span>
          )}
        </div>
      </div>

      <p className="mod-card__desc">{entry.description}</p>

      <ModPreviewMini
        allowedRegions={entry.allowedRegions}
        allowedSlots={slotsToShow}
        category={entry.category}
        defaultRegion={entry.defaultRegion}
        modId={entry.id}
        name={entry.name}
        onQuickPreview={onQuickPreview}
        previewImages={entry.previewImages ?? null}
        previewImageUrl={entry.previewImageUrl ?? null}
        runtimeKind={entry.runtimeKind}
      />

      <div className="mod-card__chips">
        {slotsToShow.map((slot) => (
          <span key={slot} className="mod-card__chip mod-card__chip--region">
            {SLOT_LABELS[slot] ?? slot}
          </span>
        ))}
        {sourcesToShow.slice(0, 4).map((src) => (
          <span key={src} className="mod-card__chip">
            {SOURCE_LABELS[src] ?? src}
          </span>
        ))}
      </div>

      <div className="mod-card__actions">
        {!entry.installed || entry.updateAvailable ? (
          <>
            <button
              className="secondary-button mod-card__btn"
              data-action="install"
              disabled={isBusy}
              onClick={() => onInstall(entry, false)}
              type="button"
            >
              <ArrowDownToLineIcon aria-hidden="true" size={12} />
              <span>
                {isBusy ? 'Instalando...' : entry.updateAvailable ? 'Actualizar' : 'Instalar'}
              </span>
            </button>
            <button
              className="primary-button mod-card__btn"
              data-action="install-enable"
              disabled={isBusy}
              onClick={() => onInstall(entry, true)}
              type="button"
            >
              <span>Instalar y activar</span>
            </button>
          </>
        ) : (
          <button
            aria-pressed={isEnabled}
            className={`${isEnabled ? 'primary-button' : 'secondary-button'} mod-card__btn`}
            data-action="toggle"
            disabled={isBusy}
            onClick={() => onToggle(entry.id)}
            type="button"
          >
            {isEnabled && <CheckIcon aria-hidden="true" size={11} />}
            <span>{isEnabled ? 'Activado' : 'Desactivado'}</span>
          </button>
        )}

        {onQuickPreview && (
          <button
            className="ghost-button mod-card__btn"
            data-action="quick-preview"
            data-testid={`mod-quick-preview-btn-${entry.id}`}
            disabled={isBusy}
            onClick={onQuickPreview}
            type="button"
          >
            <Eye aria-hidden="true" size={12} />
            <span>Vista rápida</span>
          </button>
        )}
      </div>
    </article>
  );
};

export interface SideloadModControlProps {
  disabled?: boolean;
  onSideloaded?: (installed: InstalledModDto) => void;
}

export const SideloadModControl: React.FC<SideloadModControlProps> = ({
  disabled = false,
  onSideloaded,
}) => {
  const [folderPath, setFolderPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = folderPath.trim();
    if (!trimmed || busy || disabled) return;
    setBusy(true);
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      const dto = await sideloadLocalModPack(trimmed);
      setFolderPath('');
      setStatusMsg(`Mod "${dto.name}" v${dto.version} cargado localmente.`);
      onSideloaded?.(dto);
    } catch (err) {
      console.warn('[SideloadModControl] Failed sideloading local mod pack:', err);
      setErrorMsg(err instanceof Error ? err.message : 'No se pudo cargar el paquete local.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="mod-sideload"
      data-testid="mod-sideload-control"
      onSubmit={(e) => void handleSubmit(e)}
    >
      <div className="mod-sideload__row">
        <input
          aria-label="Ruta de carpeta de mod local"
          className="ui-field mod-sideload__input"
          disabled={disabled || busy}
          onChange={(e) => setFolderPath(e.target.value)}
          placeholder="Ruta de carpeta del mod local (manifest.json)..."
          type="text"
          value={folderPath}
        />
        <button
          className="secondary-button mod-sideload__btn"
          disabled={disabled || busy || !folderPath.trim()}
          type="submit"
        >
          <UploadIcon aria-hidden="true" size={12} />
          <span>{busy ? 'Cargando...' : 'Cargar mod local'}</span>
        </button>
      </div>
      {statusMsg && (
        <p className="mod-sideload__status" data-testid="mod-sideload-status" role="status">
          {statusMsg}
        </p>
      )}
      {errorMsg && (
        <p className="mod-sideload__error" data-testid="mod-sideload-error" role="alert">
          {errorMsg}
        </p>
      )}
    </form>
  );
};

export interface ModInventoryWarningsBannerProps {
  warnings?: InstalledModWarningDto[];
  autoLoad?: boolean;
  onDismiss?: () => void;
}

export const ModInventoryWarningsBanner: React.FC<ModInventoryWarningsBannerProps> = ({
  warnings,
  autoLoad = true,
  onDismiss,
}) => {
  const [loadedWarnings, setLoadedWarnings] = useState<InstalledModWarningDto[]>([]);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (warnings !== undefined || !autoLoad) return undefined;
    let cancelled = false;
    void listInstalledModsWithWarnings()
      .then((inv) => {
        if (!cancelled && Array.isArray(inv?.warnings)) {
          setLoadedWarnings(inv.warnings);
        }
      })
      .catch((err) => {
        console.warn('[ModInventoryWarningsBanner] Failed reading installed mod warnings:', err);
      });
    return () => {
      cancelled = true;
    };
  }, [warnings, autoLoad]);

  const activeWarnings = warnings ?? loadedWarnings;
  if (dismissed || activeWarnings.length === 0) return null;

  return (
    <div
      className="mod-warnings-banner"
      data-testid="mod-inventory-warnings-banner"
      role="alert"
    >
      <div className="mod-warnings-banner__head">
        <div className="mod-warnings-banner__title">
          <AlertCircleIcon aria-hidden="true" size={14} />
          <span>
            {activeWarnings.length === 1
              ? 'Se omitió 1 paquete de mod con errores'
              : `Se omitieron ${activeWarnings.length} paquetes de mod con errores`}
          </span>
        </div>
        <button
          aria-label="Cerrar avisos de mods"
          className="ghost-button mod-warnings-banner__close"
          onClick={() => {
            setDismissed(true);
            onDismiss?.();
          }}
          type="button"
        >
          <XIcon aria-hidden="true" size={12} />
        </button>
      </div>
      <ul className="mod-warnings-banner__list">
        {activeWarnings.map((w) => (
          <li key={`${w.dirName}:${w.reason}`} data-testid={`mod-warning-item-${w.dirName}`}>
            <strong>{w.dirName}</strong>: {w.reason}
          </li>
        ))}
      </ul>
    </div>
  );
};

export interface ModsPillarViewProps {
  subTab: GallerySubTab;
  availableMods: RegisteredModEntry[];
  installedModsLoading: boolean;
  installedModSizeById: Map<string, number>;
  modCatalog: ModCatalogFetchResult | null;
  modCatalogLoading: boolean;
  modCatalogById: Map<string, ModCatalogEntryDto>;
  busyPackId: string | null;
  workspaceId: string | null;
  isModEnabled: (id: string) => boolean;
  getModRegion: (id: string) => ModRegion | null | undefined;
  onSelectRegion: (id: string, region: ModRegion) => void;
  onToggleMod: (id: string) => void;
  onInstallMod: (entry: ModCatalogEntryDto, enableAfter: boolean) => void;
  onUninstallMod: (id: string) => void;
  onSideloaded: () => void;
  onQuickPreviewMod?: (id: string, orderedIds: string[]) => void;
}

export const ModsPillarView: React.FC<ModsPillarViewProps> = ({
  subTab,
  availableMods,
  installedModsLoading,
  installedModSizeById,
  modCatalog,
  modCatalogLoading,
  modCatalogById,
  busyPackId,
  workspaceId,
  isModEnabled,
  getModRegion,
  onSelectRegion,
  onToggleMod,
  onInstallMod,
  onUninstallMod,
  onSideloaded,
  onQuickPreviewMod,
}) => {
  const [query, setQuery] = useState('');
  const [regionFilter, setRegionFilter] = useState<ModRegionFilter>('all');
  const [categoryFilter, setCategoryFilter] = useState<ModCategoryFilter>('all');
  const [warningsVersion, setWarningsVersion] = useState(0);

  const resetFilters = useCallback(() => {
    setQuery('');
    setRegionFilter('all');
    setCategoryFilter('all');
  }, []);

  const filteredInstalled = useMemo(
    () =>
      availableMods.filter((entry) =>
        matchesModFilters(entry.manifest, query, regionFilter, categoryFilter)
      ),
    [availableMods, query, regionFilter, categoryFilter]
  );

  const filteredCatalog = useMemo(
    () =>
      (modCatalog?.entries ?? []).filter((entry) =>
        matchesModFilters(entry, query, regionFilter, categoryFilter)
      ),
    [modCatalog, query, regionFilter, categoryFilter]
  );

  const handleSideloaded = useCallback(() => {
    setWarningsVersion((v) => v + 1);
    onSideloaded();
  }, [onSideloaded]);

  return (
    <div className="tpl-marketplace">
      <ModInventoryWarningsBanner key={warningsVersion} />
      <ModGalleryToolbar
        categoryFilter={categoryFilter}
        onCategoryChange={setCategoryFilter}
        onQueryChange={setQuery}
        onRegionChange={setRegionFilter}
        onReset={resetFilters}
        query={query}
        regionFilter={regionFilter}
      />

      {subTab === 'installed' ? (
        filteredInstalled.length === 0 && !installedModsLoading ? (
          <div className="tpl-marketplace__empty" data-testid="mods-filter-empty">
            <div>Ningún mod instalado coincide con los filtros activos.</div>
            <div className="mod-gallery__empty-actions">
              <button className="secondary-button mod-card__btn" onClick={resetFilters} type="button">
                Limpiar filtros
              </button>
            </div>
          </div>
        ) : (
          <div className="mod-gallery__grid" data-testid="mods-installed-grid">
            {filteredInstalled.map((entry) => {
              const catalogEntry = modCatalogById.get(entry.manifest.id);
              return (
                <InstalledModCard
                  key={entry.manifest.id}
                  assignedRegion={getModRegion(entry.manifest.id) ?? entry.manifest.defaultRegion}
                  diskSizeBytes={installedModSizeById.get(entry.manifest.id)}
                  entry={entry}
                  hasUpdate={Boolean(catalogEntry?.updateAvailable)}
                  isBusy={busyPackId === entry.manifest.id}
                  isEnabled={isModEnabled(entry.manifest.id)}
                  onQuickPreview={
                    onQuickPreviewMod
                      ? () =>
                          onQuickPreviewMod(
                            entry.manifest.id,
                            filteredInstalled.map((item) => item.manifest.id)
                          )
                      : undefined
                  }
                  onSelectRegion={onSelectRegion}
                  onToggle={onToggleMod}
                  onUninstall={entry.origin === 'installed' ? onUninstallMod : undefined}
                  onUpdate={(id) => {
                    const target = modCatalogById.get(id);
                    if (target) onInstallMod(target, false);
                  }}
                  previewImages={catalogEntry?.previewImages ?? entry.manifest.previewImages ?? null}
                  previewImageUrl={
                    catalogEntry?.previewImageUrl ?? entry.manifest.previewImageUrl ?? null
                  }
                  workspaceId={workspaceId}
                />
              );
            })}
            {installedModsLoading && (
              <div className="tpl-marketplace__empty">Sincronizando mods locales...</div>
            )}
          </div>
        )
      ) : (
        <>
          {modCatalog?.offlineFallback && (
            <div
              className="tpl-marketplace__banner tpl-marketplace__banner--notice"
              data-testid="mods-catalog-offline-notice"
            >
              <div className="tpl-marketplace__banner-copy">
                <AlertCircleIcon aria-hidden="true" size={14} />
                <span>
                  Modo sin conexión para Mods. {modCatalog.warning ? `(${modCatalog.warning})` : ''}
                </span>
              </div>
            </div>
          )}
          {modCatalogLoading && !modCatalog ? (
            <div className="tpl-marketplace__empty">Consultando galería de mods...</div>
          ) : modCatalog && modCatalog.entries.length === 0 ? (
            <div className="tpl-marketplace__empty">
              {modCatalog.offlineFallback
                ? 'No se pudo conectar con la galería de mods. Los mods oficiales y locales siguen disponibles en Instalados.'
                : 'No hay mods disponibles en la galería en este momento.'}
            </div>
          ) : filteredCatalog.length === 0 ? (
            <div className="tpl-marketplace__empty" data-testid="mods-filter-empty">
              <div>Ningún mod de la galería coincide con los filtros activos.</div>
              <div className="mod-gallery__empty-actions">
                <button className="secondary-button mod-card__btn" onClick={resetFilters} type="button">
                  Limpiar filtros
                </button>
              </div>
            </div>
          ) : (
            <div className="mod-gallery__grid" data-testid="mods-catalog-grid">
              {filteredCatalog.map((entry) => (
                <CatalogModCard
                  key={entry.id}
                  entry={entry}
                  isBusy={busyPackId === entry.id}
                  isEnabled={isModEnabled(entry.id)}
                  onInstall={onInstallMod}
                  onQuickPreview={
                    onQuickPreviewMod
                      ? () =>
                          onQuickPreviewMod(
                            entry.id,
                            filteredCatalog.map((item) => item.id)
                          )
                      : undefined
                  }
                  onToggle={onToggleMod}
                />
              ))}
            </div>
          )}
        </>
      )}

      <SideloadModControl disabled={busyPackId !== null} onSideloaded={handleSideloaded} />
    </div>
  );
};
