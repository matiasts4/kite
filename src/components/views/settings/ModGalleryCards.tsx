import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Eye } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { settingsCustomizationMessages } from '../../../lib/i18n/messages/settingsCustomization';
import type { GalleryPreviewImagesMap } from '../../../lib/ipc/galleryPreviews';
import {
  listInstalledModsWithWarnings,
  sideloadLocalModPack,
  type InstalledModDto,
  type InstalledModWarningDto,
  type ModCatalogEntryDto,
  type ModCatalogFetchResult,
} from '../../../lib/ipc/modCatalog';
import { getLocalizedModMeta } from '../../../lib/mods/modLocalization';
import { getRegisteredModById, modAllowsDock } from '../../../lib/mods/modRegistry';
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
  ModDataSliceKey,
  ModDataSource,
  ModExtensionSlot,
  ModRegion,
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
  ModGlyph,
  PRIMARY_REGION_SET,
  getModCategoryLabel,
  getSlotCompactLabel,
  getSlotLabel,
  getSourceLabel,
  runtimeBadgeLabel,
} from './modGalleryMeta';
import {
  AlertCircleIcon,
  ArrowDownToLineIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ShieldIcon,
  TrashIcon,
  UploadIcon,
  XIcon,
} from './icons';
import './mod-gallery.css';

export {
  ModGlyph,
  getModCategoryLabel,
  getSlotCompactLabel,
  getSlotLabel,
  getSourceLabel,
} from './modGalleryMeta';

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
  const { locale, t } = useMessages(settingsCustomizationMessages);
  const { manifest, origin } = entry;
  const localizedMeta = getLocalizedModMeta(manifest.id, manifest.name, manifest.description, locale);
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
            <ModGlyph iconName={manifest.iconName} modId={manifest.id} />
          </div>
          <div className="mod-card__title-block">
            <div className="mod-card__title-row">
              <h3 className="mod-card__name">{localizedMeta.name}</h3>
              <span className="mod-card__version">v{manifest.version}</span>
            </div>
            <div className="mod-card__submeta">
              <span>{getModCategoryLabel(manifest.category, locale)}</span>
              <span>·</span>
              <span>{isOfficial ? t('zeroExtraBytes') : formatBytes(diskSizeBytes ?? 0)}</span>
            </div>
          </div>
        </div>

        <div className="mod-card__badges">
          {isOfficial && (
            <span className="mod-card__badge mod-card__badge--official">
              <ShieldIcon aria-hidden="true" size={10} />
              <span>{t('officialBadge')}</span>
            </span>
          )}
          <span className={`mod-card__badge${isSandboxed ? ' mod-card__badge--sandboxed' : ''}`}>
            <span>{runtimeBadgeLabel(manifest.runtimeKind, manifest.id, locale)}</span>
          </span>
        </div>
      </div>

      <p className="mod-card__desc">{localizedMeta.description}</p>

      <ModPreviewMini
        allowedRegions={manifest.allowedRegions}
        allowedSlots={allowedSlots}
        category={manifest.category}
        defaultRegion={manifest.defaultRegion}
        defaultSlots={manifest.defaultSlots}
        modId={manifest.id}
        name={localizedMeta.name}
        onQuickPreview={onQuickPreview}
        previewImages={previewImages ?? manifest.previewImages ?? null}
        previewImageSha256={manifest.previewImageSha256 ?? null}
        previewImageUrl={previewImageUrl ?? manifest.previewImageUrl ?? null}
        runtimeKind={manifest.runtimeKind}
        widgets={manifest.widgets}
      />

      <div className="mod-card__regions">
        <span className="mod-card__regions-label">{t('activeProjectionsLabel')}</span>
        {orderedSlots.length > 0 && (
          <div
            aria-label={t('projectionsForAria', { name: localizedMeta.name })}
            className="mod-card__slot-chips"
            data-testid={`mod-slots-${manifest.id}`}
            role="group"
          >
            {orderedSlots.map((slot) => {
              const fullLabel = getSlotLabel(slot, locale);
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
                  {getSlotCompactLabel(slot, locale)}
                </button>
              );
            })}
          </div>
        )}

        {dockCapable && (
          <p className="mod-card__dock-hint" data-testid={`mod-dock-hint-${manifest.id}`}>
            {t('dockHint')}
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
            <span>{t('modConfigToggle', { count: configCount })}</span>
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
          <span>{isEnabled ? t('enabledLabel') : t('disabledLabel')}</span>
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
            <span>{t('updateBtn')}</span>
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
            <span>{t('quickPreviewBtn')}</span>
          </button>
        )}

        {!isOfficial && onUninstall && (
          <button
            aria-label={t('removeItemAria', { name: localizedMeta.name })}
            className="ghost-button mod-card__btn mod-card__btn--danger"
            data-action="remove"
            disabled={isBusy}
            onClick={() => onUninstall(manifest.id)}
            type="button"
          >
            <TrashIcon aria-hidden="true" size={12} />
            <span>{t('removeBtn')}</span>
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
  const { locale, t } = useMessages(settingsCustomizationMessages);
  const localizedMeta = getLocalizedModMeta(entry.id, entry.name, entry.description, locale);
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
            <ModGlyph iconName={entry.iconName} modId={entry.id} />
          </div>
          <div className="mod-card__title-block">
            <div className="mod-card__title-row">
              <h3 className="mod-card__name">{localizedMeta.name}</h3>
              <span className="mod-card__version">v{entry.version}</span>
            </div>
            <div className="mod-card__submeta">
              <span>{getModCategoryLabel(entry.category, locale)}</span>
              <span>·</span>
              <span>{formatBytes(entry.downloadSizeBytes)}</span>
            </div>
          </div>
        </div>

        <div className="mod-card__badges">
          <span className={`mod-card__badge${isSandboxed ? ' mod-card__badge--sandboxed' : ''}`}>
            <span>{runtimeBadgeLabel(entry.runtimeKind, entry.id, locale)}</span>
          </span>
          {entry.installed && !entry.updateAvailable && (
            <span className="mod-card__badge mod-card__badge--installed">
              <CheckIcon aria-hidden="true" size={10} />
              <span>{t('installedBadge')}</span>
            </span>
          )}
        </div>
      </div>

      <p className="mod-card__desc">{localizedMeta.description}</p>

      <ModPreviewMini
        allowedRegions={entry.allowedRegions}
        allowedSlots={slotsToShow}
        category={entry.category}
        defaultRegion={entry.defaultRegion}
        defaultSlots={entry.defaultSlots}
        modId={entry.id}
        name={localizedMeta.name}
        onQuickPreview={onQuickPreview}
        previewImages={entry.previewImages ?? null}
        previewImageSha256={entry.previewImageSha256 ?? null}
        previewImageUrl={entry.previewImageUrl ?? null}
        runtimeKind={entry.runtimeKind}
      />

      <div className="mod-card__chips">
        {slotsToShow.map((slot) => (
          <span key={slot} className="mod-card__chip mod-card__chip--region">
            {getSlotLabel(slot, locale)}
          </span>
        ))}
        {sourcesToShow.slice(0, 4).map((src) => (
          <span key={src} className="mod-card__chip">
            {getSourceLabel(src, locale)}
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
                {isBusy ? t('installingBtn') : entry.updateAvailable ? t('updateBtn') : t('installBtn')}
              </span>
            </button>
            <button
              className="primary-button mod-card__btn"
              data-action="install-enable"
              disabled={isBusy}
              onClick={() => onInstall(entry, true)}
              type="button"
            >
              <span>{t('installEnableBtn')}</span>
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
            <span>{isEnabled ? t('enabledLabel') : t('disabledLabel')}</span>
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
            <span>{t('quickPreviewBtn')}</span>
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
  const { t } = useMessages(settingsCustomizationMessages);
  const [folderPath, setFolderPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadedMeta, setLoadedMeta] = useState<{ name: string; version: string } | null>(null);
  const [errorMsg, setErrorMsg] = useState<{ fallbackKey?: 'sideloadReadErr'; raw?: string } | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = folderPath.trim();
    if (!trimmed || busy || disabled) return;
    setBusy(true);
    setLoadedMeta(null);
    setErrorMsg(null);
    try {
      const dto = await sideloadLocalModPack(trimmed);
      setFolderPath('');
      setLoadedMeta({ name: dto.name, version: dto.version });
      onSideloaded?.(dto);
    } catch (err) {
      console.warn('[SideloadModControl] Failed sideloading local mod pack:', err);
      setErrorMsg(
        err instanceof Error ? { raw: err.message } : { fallbackKey: 'sideloadReadErr' }
      );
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
          aria-label={t('sideloadPathAria')}
          className="ui-field mod-sideload__input"
          disabled={disabled || busy}
          onChange={(e) => setFolderPath(e.target.value)}
          placeholder={t('sideloadPathPlaceholder')}
          type="text"
          value={folderPath}
        />
        <button
          className="secondary-button mod-sideload__btn"
          disabled={disabled || busy || !folderPath.trim()}
          type="submit"
        >
          <UploadIcon aria-hidden="true" size={12} />
          <span>{busy ? t('sideloadLoadingBtn') : t('sideloadLoadBtn')}</span>
        </button>
      </div>
      {loadedMeta && (
        <p className="mod-sideload__status" data-testid="mod-sideload-status" role="status">
          {t('sideloadLoadedStatus', loadedMeta)}
        </p>
      )}
      {errorMsg && (
        <p className="mod-sideload__error" data-testid="mod-sideload-error" role="alert">
          {errorMsg.raw ?? (errorMsg.fallbackKey ? t(errorMsg.fallbackKey) : '')}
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
  const { t } = useMessages(settingsCustomizationMessages);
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
              ? t('warningsSingle')
              : t('warningsPlural', { count: activeWarnings.length })}
          </span>
        </div>
        <button
          aria-label={t('closeWarningsAria')}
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

export interface ExternalModFilters {
  query: string;
  regionFilter: ModRegionFilter;
  categoryFilter: ModCategoryFilter;
  onReset: () => void;
}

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
  externalFilters?: ExternalModFilters;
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
  externalFilters,
  isModEnabled,
  getModRegion,
  onSelectRegion,
  onToggleMod,
  onInstallMod,
  onUninstallMod,
  onSideloaded,
  onQuickPreviewMod,
}) => {
  const { locale, t } = useMessages(settingsCustomizationMessages);
  const [localQuery, setLocalQuery] = useState('');
  const [localRegionFilter, setLocalRegionFilter] = useState<ModRegionFilter>('all');
  const [localCategoryFilter, setLocalCategoryFilter] = useState<ModCategoryFilter>('all');
  const [warningsVersion, setWarningsVersion] = useState(0);

  const query = externalFilters ? externalFilters.query : localQuery;
  const regionFilter = externalFilters ? externalFilters.regionFilter : localRegionFilter;
  const categoryFilter = externalFilters ? externalFilters.categoryFilter : localCategoryFilter;

  const resetFilters = useCallback(() => {
    if (externalFilters) {
      externalFilters.onReset();
      return;
    }
    setLocalQuery('');
    setLocalRegionFilter('all');
    setLocalCategoryFilter('all');
  }, [externalFilters]);

  const filteredInstalled = useMemo(
    () =>
      availableMods.filter((entry) => {
        const localized = getLocalizedModMeta(
          entry.manifest.id,
          entry.manifest.name,
          entry.manifest.description,
          locale
        );
        return matchesModFilters(
          {
            ...entry.manifest,
            name: `${localized.name} ${entry.manifest.name}`,
            description: `${localized.description} ${entry.manifest.description}`,
          },
          query,
          regionFilter,
          categoryFilter
        );
      }),
    [availableMods, query, regionFilter, categoryFilter, locale]
  );

  const filteredInstalledPacks = useMemo(
    () => filteredInstalled.filter((entry) => entry.origin === 'installed'),
    [filteredInstalled]
  );
  const filteredBuiltInPanels = useMemo(
    () => filteredInstalled.filter((entry) => entry.origin === 'built-in'),
    [filteredInstalled]
  );

  const filteredCatalog = useMemo(
    () =>
      (modCatalog?.entries ?? []).filter((entry) => {
        const localized = getLocalizedModMeta(entry.id, entry.name, entry.description, locale);
        return matchesModFilters(
          {
            ...entry,
            name: `${localized.name} ${entry.name}`,
            description: `${localized.description} ${entry.description}`,
          },
          query,
          regionFilter,
          categoryFilter
        );
      }),
    [modCatalog, query, regionFilter, categoryFilter, locale]
  );

  const handleSideloaded = useCallback(() => {
    setWarningsVersion((v) => v + 1);
    onSideloaded();
  }, [onSideloaded]);

  const renderInstalledCard = (entry: RegisteredModEntry) => {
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
  };

  return (
    <div className="tpl-marketplace">
      <ModInventoryWarningsBanner key={warningsVersion} />
      {!externalFilters && (
        <ModGalleryToolbar
          categoryFilter={localCategoryFilter}
          onCategoryChange={setLocalCategoryFilter}
          onQueryChange={setLocalQuery}
          onRegionChange={setLocalRegionFilter}
          onReset={resetFilters}
          query={localQuery}
          regionFilter={localRegionFilter}
        />
      )}

      {subTab === 'installed' ? (
        filteredInstalled.length === 0 && !installedModsLoading ? (
          <div className="tpl-marketplace__empty" data-testid="mods-filter-empty">
            <div>{t('emptyInstalledModsFiltered')}</div>
            <div className="mod-gallery__empty-actions">
              <button className="secondary-button mod-card__btn" onClick={resetFilters} type="button">
                {t('clearFiltersBtn')}
              </button>
            </div>
          </div>
        ) : (
          <div className="mod-gallery__sections" data-testid="mods-installed-grid">
            {filteredInstalledPacks.length > 0 && (
              <section className="mod-gallery__section" data-testid="mods-installed-packs-section">
                <header className="mod-gallery__section-head">
                  <h2 className="mod-gallery__section-title">
                    {locale === 'es' ? 'Mods instalados' : 'Installed Mods'}
                  </h2>
                  <span className="mod-gallery__section-count">{filteredInstalledPacks.length}</span>
                </header>
                <div className="mod-gallery__grid">
                  {filteredInstalledPacks.map(renderInstalledCard)}
                </div>
              </section>
            )}
            {filteredBuiltInPanels.length > 0 && (
              <section className="mod-gallery__section" data-testid="mods-builtin-panels-section">
                <header className="mod-gallery__section-head">
                  <h2 className="mod-gallery__section-title">
                    {locale === 'es' ? 'Paneles integrados' : 'Built-in Panels'}
                  </h2>
                  <span className="mod-gallery__section-count">{filteredBuiltInPanels.length}</span>
                </header>
                <div className="mod-gallery__grid">
                  {filteredBuiltInPanels.map(renderInstalledCard)}
                </div>
              </section>
            )}
            {installedModsLoading && (
              <div className="tpl-marketplace__empty">{t('syncingLocalMods')}</div>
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
                  {t('offlineModsNotice')} {modCatalog.warning ? `(${modCatalog.warning})` : ''}
                </span>
              </div>
            </div>
          )}
          {modCatalogLoading && !modCatalog ? (
            <div className="tpl-marketplace__empty">{t('fetchingModCatalog')}</div>
          ) : modCatalog && modCatalog.entries.length === 0 ? (
            <div className="tpl-marketplace__empty">
              {modCatalog.offlineFallback
                ? t('offlineModCatalogEmpty')
                : t('emptyModCatalog')}
            </div>
          ) : filteredCatalog.length === 0 ? (
            <div className="tpl-marketplace__empty" data-testid="mods-filter-empty">
              <div>{t('emptyCatalogModsFiltered')}</div>
              <div className="mod-gallery__empty-actions">
                <button className="secondary-button mod-card__btn" onClick={resetFilters} type="button">
                  {t('clearFiltersBtn')}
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
