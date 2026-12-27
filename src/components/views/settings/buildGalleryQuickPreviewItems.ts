import { getAppLocale } from '../../../lib/i18n';
import type {
  InstalledTemplateDto,
  TemplateCatalogEntryDto,
  TemplateCatalogFetchResult,
} from '../../../lib/ipc/templateCatalog';
import type { ModCatalogEntryDto } from '../../../lib/ipc/modCatalog';
import { getLocalizedModMeta } from '../../../lib/mods/modLocalization';
import { getManifestAllowedSlots } from '../../../lib/mods/modSchema';
import type { RegisteredModEntry } from '../../../lib/mods/modTypes';
import {
  DEFAULT_KITE_TEMPLATE,
  type KiteTemplateManifest,
} from '../../../lib/templates/templateSchema';
import { resolveEffectiveLayoutStructure } from '../../../lib/templates/templateRuntime';
import type { GalleryQuickPreviewItem } from './GalleryQuickPreviewModal';
import { formatBytes } from './TemplateMarketplaceCards';

export interface QuickPreviewState {
  source: 'layouts-installed' | 'layouts-catalog' | 'mods-installed' | 'mods-catalog';
  orderedIds: string[];
  activeId: string;
}

export interface BuildQuickPreviewItemsParams {
  quickPreview: QuickPreviewState | null;
  installedLayouts: InstalledTemplateDto[];
  manifestById: Map<string, KiteTemplateManifest>;
  isLayoutActiveForScope: (id: string) => boolean;
  layoutCatalogById: Map<string, TemplateCatalogEntryDto>;
  layoutCatalog: TemplateCatalogFetchResult | null;
  availableMods: ReadonlyArray<RegisteredModEntry>;
  installedModSizeById: Map<string, number>;
  isModEnabled: (id: string) => boolean;
  modCatalogById: Map<string, ModCatalogEntryDto>;
}

function buildDefaultLayoutQuickPreviewItem(params: {
  isActive: boolean;
  defaultCatalog?: TemplateCatalogEntryDto;
  allowRemoteImage: boolean;
}): GalleryQuickPreviewItem {
  const { isActive, defaultCatalog, allowRemoteImage } = params;
  const locale = getAppLocale();
  return {
    kind: 'layout',
    id: DEFAULT_KITE_TEMPLATE.id,
    name: locale === 'en' ? 'Default (Built-in)' : 'Default (Integrado)',
    version: DEFAULT_KITE_TEMPLATE.version,
    description:
      locale === 'en'
        ? 'Base Kite Code layout with split islands, standard sidebar, and right dock.'
        : 'Disposición base de Kite Code con paneles divididos, barra lateral estándar y dock derecho.',
    sizeLabel: '0 B extra',
    wireframe: {
      sidebarPosition: DEFAULT_KITE_TEMPLATE.layout.sidebarPosition,
      dockPosition: DEFAULT_KITE_TEMPLATE.layout.dockPosition,
      surfaceStyle: DEFAULT_KITE_TEMPLATE.surfaceStyle,
      stagePreset: 'default',
      stageArrangement: 'single',
      sidebarVariant: 'full',
      sidebarMode: 'workspace-tree',
      readingMeasure: 'fluid',
      sideDockSplit: false,
      bottomDrawerVisibility: 'closed',
      statusBar: 'hidden',
      accent: DEFAULT_KITE_TEMPLATE.preview.swatches[2],
      surface: DEFAULT_KITE_TEMPLATE.preview.swatches[0],
      ink: DEFAULT_KITE_TEMPLATE.preview.swatches[3],
      muted: DEFAULT_KITE_TEMPLATE.preview.swatches[1],
    },
    layout: DEFAULT_KITE_TEMPLATE.layout,
    swatches: DEFAULT_KITE_TEMPLATE.preview.swatches,
    tags: [],
    previewImageUrl:
      DEFAULT_KITE_TEMPLATE.preview.previewImageUrl ??
      defaultCatalog?.previewImageUrl ??
      null,
    previewImages:
      DEFAULT_KITE_TEMPLATE.preview.previewImages ??
      defaultCatalog?.previewImages ??
      null,
    previewImageSha256:
      defaultCatalog?.previewImageSha256 ??
      DEFAULT_KITE_TEMPLATE.preview.previewImageSha256 ??
      null,
    allowRemoteImage,
    isInstalled: true,
    isActive,
    hasUpdate: false,
    isDefault: true,
    ...(defaultCatalog ? { catalogEntry: defaultCatalog } : {}),
  };
}

export function buildGalleryQuickPreviewItems({
  quickPreview,
  installedLayouts,
  manifestById,
  isLayoutActiveForScope,
  layoutCatalogById,
  layoutCatalog,
  availableMods,
  installedModSizeById,
  isModEnabled,
  modCatalogById,
}: BuildQuickPreviewItemsParams): GalleryQuickPreviewItem[] {
  if (!quickPreview) return [];

  if (quickPreview.source === 'layouts-installed') {
    const installedById = new Map(installedLayouts.map((item) => [item.id, item]));
    const out: GalleryQuickPreviewItem[] = [];
    for (const id of quickPreview.orderedIds) {
      if (id === DEFAULT_KITE_TEMPLATE.id) {
        out.push(
          buildDefaultLayoutQuickPreviewItem({
            isActive: isLayoutActiveForScope(DEFAULT_KITE_TEMPLATE.id),
            defaultCatalog: layoutCatalogById.get(DEFAULT_KITE_TEMPLATE.id),
            allowRemoteImage: false,
          })
        );
        continue;
      }
      const pack = installedById.get(id);
      if (!pack) continue;
      const manifest = manifestById.get(id) ?? null;
      const catalogEntry = layoutCatalogById.get(pack.id);
      out.push({
        kind: 'layout',
        id: pack.id,
        name: pack.name,
        version: pack.version,
        description: catalogEntry?.description ?? pack.description,
        sizeLabel: formatBytes(pack.diskSizeBytes),
        wireframe: pack.previewWireframe,
        layout: manifest ? resolveEffectiveLayoutStructure(manifest) : null,
        swatches: pack.swatches,
        tags: pack.tags,
        previewImageUrl:
          catalogEntry?.previewImageUrl ??
          pack.previewImageUrl ??
          manifest?.preview.previewImageUrl ??
          null,
        previewImages:
          catalogEntry?.previewImages ??
          pack.previewImages ??
          manifest?.preview.previewImages ??
          null,
        previewImageSha256:
          catalogEntry?.previewImageSha256 ??
          pack.previewImageSha256 ??
          manifest?.preview.previewImageSha256 ??
          null,
        allowRemoteImage: false,
        isInstalled: true,
        isActive: isLayoutActiveForScope(pack.id),
        hasUpdate: Boolean(catalogEntry?.updateAvailable),
        themeDefaults: manifest?.themeDefaults ?? null,
        recommendedMods: manifest?.layout.recommendedMods ?? pack.previewWireframe.recommendedMods,
        catalogEntry,
      });
    }
    return out;
  }

  if (quickPreview.source === 'layouts-catalog') {
    const out: GalleryQuickPreviewItem[] = [];
    for (const id of quickPreview.orderedIds) {
      if (id === DEFAULT_KITE_TEMPLATE.id) {
        out.push(
          buildDefaultLayoutQuickPreviewItem({
            isActive: isLayoutActiveForScope(DEFAULT_KITE_TEMPLATE.id),
            defaultCatalog: layoutCatalogById.get(DEFAULT_KITE_TEMPLATE.id),
            allowRemoteImage: !layoutCatalog?.offline,
          })
        );
        continue;
      }
      const entry = layoutCatalogById.get(id);
      if (!entry) continue;
      const manifest = manifestById.get(id) ?? null;
      out.push({
        kind: 'layout',
        id: entry.id,
        name: entry.name,
        version: entry.version,
        description: entry.description,
        sizeLabel: formatBytes(entry.downloadSizeBytes),
        wireframe: entry.wireframe,
        layout: manifest ? resolveEffectiveLayoutStructure(manifest) : null,
        swatches: entry.swatches,
        tags: entry.tags,
        previewImageUrl: entry.previewImageUrl ?? manifest?.preview.previewImageUrl ?? null,
        previewImages: entry.previewImages ?? manifest?.preview.previewImages ?? null,
        previewImageSha256:
          entry.previewImageSha256 ?? manifest?.preview.previewImageSha256 ?? null,
        allowRemoteImage: !layoutCatalog?.offline,
        isInstalled: entry.installed,
        isActive: isLayoutActiveForScope(entry.id),
        hasUpdate: entry.updateAvailable,
        themeDefaults: manifest?.themeDefaults ?? null,
        recommendedMods: manifest?.layout.recommendedMods ?? entry.wireframe.recommendedMods,
        catalogEntry: entry,
      });
    }
    return out;
  }

  if (quickPreview.source === 'mods-installed') {
    const byId = new Map(availableMods.map((entry) => [entry.manifest.id, entry]));
    const out: GalleryQuickPreviewItem[] = [];
    for (const id of quickPreview.orderedIds) {
      const entry = byId.get(id);
      if (!entry) continue;
      const { manifest, origin } = entry;
      const isOfficial = origin === 'built-in';
      const catalogEntry = modCatalogById.get(manifest.id);
      const locale = getAppLocale();
      const modCopy = getLocalizedModMeta(
        manifest.id,
        manifest.name,
        manifest.description,
        locale
      );
      out.push({
        kind: 'mod',
        id: manifest.id,
        name: modCopy.name,
        version: manifest.version,
        description: modCopy.description,
        category: manifest.category,
        runtimeKind: manifest.runtimeKind,
        iconName: manifest.iconName,
        allowedRegions: manifest.allowedRegions,
        allowedSlots: getManifestAllowedSlots(manifest),
        defaultRegion: manifest.defaultRegion,
        defaultSlots: manifest.defaultSlots,
        dataSlices:
          manifest.dataSlices && manifest.dataSlices.length > 0
            ? manifest.dataSlices
            : manifest.dataSources,
        sizeLabel: isOfficial
          ? '0 B extra'
          : formatBytes(installedModSizeById.get(manifest.id) ?? 0),
        isOfficial,
        isInstalled: true,
        isEnabled: isModEnabled(manifest.id),
        hasUpdate: Boolean(catalogEntry?.updateAvailable),
        previewImageUrl: catalogEntry?.previewImageUrl ?? manifest.previewImageUrl ?? null,
        previewImages: catalogEntry?.previewImages ?? manifest.previewImages ?? null,
        previewImageSha256: catalogEntry?.previewImageSha256 ?? manifest.previewImageSha256 ?? null,
        widgets: manifest.widgets,
        catalogEntry,
      });
    }
    return out;
  }

  const builtInById = new Map(availableMods.map((entry) => [entry.manifest.id, entry]));
  const out: GalleryQuickPreviewItem[] = [];
  for (const id of quickPreview.orderedIds) {
    const entry = modCatalogById.get(id);
    if (!entry) {
      const registered = builtInById.get(id);
      if (!registered) continue;
      const { manifest, origin } = registered;
      const isOfficial = origin === 'built-in';
      const locale = getAppLocale();
      const modCopy = getLocalizedModMeta(manifest.id, manifest.name, manifest.description, locale);
      out.push({
        kind: 'mod',
        id: manifest.id,
        name: modCopy.name,
        version: manifest.version,
        description: modCopy.description,
        category: manifest.category,
        runtimeKind: manifest.runtimeKind,
        iconName: manifest.iconName,
        allowedRegions: manifest.allowedRegions,
        allowedSlots: getManifestAllowedSlots(manifest),
        defaultRegion: manifest.defaultRegion,
        defaultSlots: manifest.defaultSlots,
        dataSlices:
          manifest.dataSlices && manifest.dataSlices.length > 0
            ? manifest.dataSlices
            : manifest.dataSources,
        sizeLabel: isOfficial
          ? '0 B extra'
          : formatBytes(installedModSizeById.get(manifest.id) ?? 0),
        isOfficial,
        isInstalled: true,
        isEnabled: isModEnabled(manifest.id),
        hasUpdate: false,
        previewImageUrl: manifest.previewImageUrl ?? null,
        previewImages: manifest.previewImages ?? null,
        previewImageSha256: manifest.previewImageSha256 ?? null,
        widgets: manifest.widgets,
      });
      continue;
    }
    const locale = getAppLocale();
    const modCopy = getLocalizedModMeta(entry.id, entry.name, entry.description, locale);
    out.push({
      kind: 'mod',
      id: entry.id,
      name: modCopy.name,
      version: entry.version,
      description: modCopy.description,
      category: entry.category,
      runtimeKind: entry.runtimeKind,
      iconName: entry.iconName,
      allowedRegions: entry.allowedRegions,
      allowedSlots:
        entry.allowedSlots && entry.allowedSlots.length > 0
          ? entry.allowedSlots
          : entry.allowedRegions,
      defaultRegion: entry.defaultRegion,
      defaultSlots: entry.defaultSlots,
      dataSlices:
        entry.dataSlices && entry.dataSlices.length > 0 ? entry.dataSlices : entry.dataSources,
      sizeLabel: formatBytes(entry.downloadSizeBytes),
      isOfficial: false,
      isInstalled: entry.installed,
      isEnabled: isModEnabled(entry.id),
      hasUpdate: entry.updateAvailable,
      previewImageUrl: entry.previewImageUrl ?? null,
      previewImages: entry.previewImages ?? null,
      previewImageSha256: entry.previewImageSha256 ?? null,
      catalogEntry: entry,
    });
  }
  return out;
}
