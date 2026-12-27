import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MarketplaceView } from './MarketplaceView';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import { clearGalleryPreviewImageCacheForTests } from '../settings/useGalleryPreviewImage';
import { resetLayoutPreferencesForTests, resetTemplateRuntimeForTests } from '../../../lib/templates/templateRuntime';
import { resetModRegistryForTests } from '../../../lib/mods/modRegistry';
import { resetRegionModsState } from '../../../lib/mods/modRuntime';
import {
  BUILT_IN_CANINE_ARCHETYPE_META,
  clearInstalledCharacterPacksForTest,
} from '../../../lib/pack/characterPackRegistry';
import { readStoredPackPixelPreset } from '../../../lib/pack/packPixelPack';
import {
  clearInstalledStudio3DPacksForTests,
  isStudio3DPackInstalled,
} from '../../../lib/pack/studio3dCharacterPacks';
import { clearInstalledWallpapersForTest } from '../../../lib/theme/wallpaperRegistry';
import { readThemeCustomizations } from '../../../lib/themeCustomizations';
import type {
  InstalledWallpaperDto,
  WallpaperCatalogEntryDto,
  WallpaperCatalogFetchResult,
} from '../../../lib/ipc/wallpaperCatalog';
import type {
  CharacterCatalogEntryDto,
  CharacterCatalogFetchResult,
  InstalledCharacterPackDto,
  KiteCharacterPackManifestDto,
} from '../../../lib/ipc/characterPackCatalog';
import type {
  InstalledTemplateDto,
  TemplateCatalogEntryDto,
  TemplateCatalogFetchResult,
} from '../../../lib/ipc/templateCatalog';
import type {
  InstalledModDto,
  ModCatalogEntryDto,
  ModCatalogFetchResult,
} from '../../../lib/ipc/modCatalog';
import type { KiteTemplateManifest } from '../../../lib/templates/templateSchema';

const galleryPreviewMocks = vi.hoisted(() => ({
  readGalleryPreviewImage: vi.fn(),
}));

const templateIpcMocks = vi.hoisted(() => ({
  listTemplateCatalog: vi.fn(),
  listInstalledTemplates: vi.fn(),
  installTemplatePack: vi.fn(),
  uninstallTemplatePack: vi.fn(),
  loadInstalledTemplateForRuntime: vi.fn(),
  setActiveTemplateId: vi.fn(),
}));

const modIpcMocks = vi.hoisted(() => ({
  listModCatalog: vi.fn(),
  listInstalledMods: vi.fn(),
  listInstalledModsWithWarnings: vi.fn(),
  sideloadLocalModPack: vi.fn(),
  installModPack: vi.fn(),
  uninstallModPack: vi.fn(),
  loadInstalledModForRuntime: vi.fn(),
  hydrateInstalledModsIntoRegistry: vi.fn(),
}));

const charIpcMocks = vi.hoisted(() => ({
  listCharacterPackCatalog: vi.fn(),
  listInstalledCharacterPacks: vi.fn(),
  installCharacterPack: vi.fn(),
  uninstallCharacterPack: vi.fn(),
  sideloadLocalCharacterPack: vi.fn(),
  readInstalledCharacterPack: vi.fn(),
}));

const pluginIpcMocks = vi.hoisted(() => ({
  pluginCatalogFetch: vi.fn(),
  pluginCatalogInstall: vi.fn(),
  pluginCatalogSaveSources: vi.fn(),
  listInstalledPlugins: vi.fn(),
  refreshInstalledPlugins: vi.fn(),
  getPluginRuntimeSettings: vi.fn(),
  savePluginRuntimeSettings: vi.fn(),
  listKiteCoreModules: vi.fn(),
  previewSharedRootPlugins: vi.fn(),
}));

const wallIpcMocks = vi.hoisted(() => ({
  listWallpaperCatalog: vi.fn(),
  listInstalledWallpapers: vi.fn(),
  installWallpaperPack: vi.fn(),
  uninstallWallpaperPack: vi.fn(),
  sideloadLocalWallpaperPack: vi.fn(),
}));

vi.mock('../../../lib/ipc/pluginRuntime', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc/pluginRuntime')>(
    '../../../lib/ipc/pluginRuntime'
  );
  return { ...actual, ...pluginIpcMocks };
});

vi.mock('../../../lib/ipc/wallpaperCatalog', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc/wallpaperCatalog')>(
    '../../../lib/ipc/wallpaperCatalog'
  );
  return { ...actual, ...wallIpcMocks };
});

vi.mock('../../../lib/ipc/characterPackCatalog', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc/characterPackCatalog')>(
    '../../../lib/ipc/characterPackCatalog'
  );
  return { ...actual, ...charIpcMocks };
});

vi.mock('../../../lib/ipc/templateCatalog', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc/templateCatalog')>(
    '../../../lib/ipc/templateCatalog'
  );
  return { ...actual, ...templateIpcMocks };
});

vi.mock('../../../lib/ipc/modCatalog', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc/modCatalog')>(
    '../../../lib/ipc/modCatalog'
  );
  return { ...actual, ...modIpcMocks };
});

vi.mock('../../../lib/ipc/galleryPreviews', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc/galleryPreviews')>(
    '../../../lib/ipc/galleryPreviews'
  );
  const actualRecord = actual as Record<string, unknown>;
  return {
    ...actual,
    resolvePrimaryModPreviewVariant:
      actualRecord.resolvePrimaryModPreviewVariant ??
      (({
        defaultRegion,
        allowedSlots,
        previewImages,
      }: {
        defaultRegion?: string;
        allowedSlots?: readonly string[];
        previewImages?: Record<string, string> | null;
      }) => {
        if (
          allowedSlots?.includes('composer.toolbar') &&
          previewImages?.composer &&
          defaultRegion !== 'right-dock'
        ) {
          return 'composer';
        }
        if (defaultRegion && previewImages?.[defaultRegion]) return defaultRegion;
        if (previewImages?.default) return 'default';
        return defaultRegion ?? 'right-dock';
      }),
    resolveExpectedPreviewSha256:
      actualRecord.resolveExpectedPreviewSha256 ??
      (({
        variant,
        primaryVariant,
        previewImageSha256,
      }: {
        variant?: string;
        primaryVariant?: string;
        previewImageSha256?: string | null;
      }) => (variant === primaryVariant || variant === 'default' ? (previewImageSha256 ?? null) : null)),
    ...galleryPreviewMocks,
  };
});

const SAMPLE_LAYOUTS: TemplateCatalogEntryDto[] = [
  {
    id: 'agent-kanban',
    name: 'Agent Board',
    version: '2.0.0',
    description: 'Tablero Kanban de agentes y aprobaciones multi-workspace.',
    author: 'Kite Code',
    minKiteVersion: '0.1.0',
    tags: ['board', 'kanban', 'multi-agente'],
    packKind: 'zip',
    downloadUrl: 'https://templates.kitecode.dev/v2/packs/agent-kanban.zip',
    downloadSizeBytes: 24576,
    sha256: 'a'.repeat(64),
    previewImageUrl: null,
    wireframe: {
      sidebarPosition: 'left',
      dockPosition: 'right',
      surfaceStyle: 'flush-ide',
      stagePreset: 'agent-board',
      sidebarMode: 'icon-rail',
      statusBar: 'visible',
      dockRatioPct: 34,
      recommendedMods: ['approvals-triage', 'agent-trail'],
      accent: '#38bdf8',
      surface: '#0b111b',
      ink: '#f1f5f9',
      muted: '#94a3b8',
    },
    swatches: ['#0b111b', '#131d2d', '#38bdf8', '#f1f5f9'],
    installed: false,
    installedVersion: null,
    updateAvailable: false,
  },
  {
    id: 'ide-workbench',
    name: 'IDE Workbench',
    version: '2.0.0',
    description: 'Explorador de archivos primero con drawer inferior de terminal.',
    author: 'Kite Code',
    minKiteVersion: '0.1.0',
    tags: ['code', 'ide', 'files'],
    packKind: 'zip',
    downloadUrl: 'https://templates.kitecode.dev/v2/packs/ide-workbench.zip',
    downloadSizeBytes: 12288,
    sha256: 'b'.repeat(64),
    previewImageUrl: null,
    wireframe: {
      sidebarPosition: 'left',
      dockPosition: 'right',
      surfaceStyle: 'flush-ide',
      stagePreset: 'default',
      stageArrangement: 'split-pair',
      sidebarMode: 'files-first',
      bottomDrawerVisibility: 'open',
      statusBar: 'visible',
      dockRatioPct: 28,
      recommendedMods: ['scripts-runner', 'git-timeline'],
      accent: '#22c55e',
      surface: '#0d1117',
      ink: '#f8fafc',
      muted: '#94a3b8',
    },
    swatches: ['#0d1117', '#161b22', '#22c55e', '#f8fafc'],
    installed: true,
    installedVersion: '2.0.0',
    updateAvailable: false,
  },
  {
    id: 'review-studio',
    name: 'Review Studio',
    version: '2.0.0',
    description: 'Estudio centrado en diffs y revisión de cambios.',
    author: 'Kite Code',
    minKiteVersion: '0.1.0',
    tags: ['review', 'diff'],
    packKind: 'zip',
    downloadUrl: 'https://templates.kitecode.dev/v2/packs/review-studio.zip',
    downloadSizeBytes: 16384,
    sha256: 'c'.repeat(64),
    previewImageUrl: null,
    wireframe: {
      sidebarPosition: 'left',
      dockPosition: 'right',
      surfaceStyle: 'flush-ide',
      stagePreset: 'review-studio',
      sidebarMode: 'triage-inbox',
      bottomDrawerVisibility: 'peek-strip',
      statusBar: 'visible',
      dockRatioPct: 34,
      recommendedMods: ['git-timeline'],
      accent: '#f59e0b',
      surface: '#0f1016',
      ink: '#f8fafc',
      muted: '#94a3b8',
    },
    swatches: ['#0f1016', '#181a24', '#f59e0b', '#f8fafc'],
    installed: false,
    installedVersion: null,
    updateAvailable: false,
  },
];

const INSTALLED_LAYOUT_DTO: InstalledTemplateDto = {
  id: 'ide-workbench',
  name: 'IDE Workbench',
  version: '2.0.0',
  description: 'Explorador de archivos primero con drawer inferior de terminal.',
  author: 'Kite Code',
  tags: ['code', 'ide'],
  diskSizeBytes: 12288,
  installedAt: 1700000000,
  previewWireframe: SAMPLE_LAYOUTS[1].wireframe,
  swatches: SAMPLE_LAYOUTS[1].swatches,
  previewImageUrl: null,
  previewImageAsset: null,
};

const INSTALLED_LAYOUT_MANIFEST: KiteTemplateManifest = {
  schemaVersion: 2,
  id: 'ide-workbench',
  name: 'IDE Workbench',
  version: '2.0.0',
  description: 'Explorador de archivos primero con drawer inferior de terminal.',
  author: 'Kite Code',
  minKiteVersion: '0.1.0',
  layout: {
    sidebarPosition: 'left',
    dockPosition: 'right',
    stagePreset: 'default',
    stageArrangement: 'split-pair',
    sidebarMode: 'files-first',
    bottomDrawer: { visibility: 'open', defaultPanels: ['terminal', 'diffs'] },
    statusBar: 'visible',
    proportions: { dockRatioPct: 28 },
    defaultDockPanels: ['agents', 'skills'],
    recommendedMods: ['scripts-runner'],
  },
  shapes: { profile: 'default', borderStyle: 'hairline' },
  density: 'balanced',
  surfaceStyle: 'flush-ide',
  tabStyle: 'underline',
  iconProfile: 'lucide-default',
  options: [
    {
      id: 'sidebar-mode',
      label: 'Panel lateral',
      kind: 'choice',
      defaultValue: 'files-first',
      choices: [
        { value: 'files-first', label: 'Archivos primero', patch: { sidebarMode: 'files-first' } },
        { value: 'workspace-tree', label: 'Workspaces', patch: { sidebarMode: 'workspace-tree' } },
      ],
    },
  ],
  preview: {
    wireframe: 'flush-columns',
    swatches: ['#0d1117', '#161b22', '#22c55e', '#f8fafc'],
  },
};

const SAMPLE_MODS: ModCatalogEntryDto[] = [
  {
    id: 'scripts-runner',
    name: 'Ejecutor de Scripts',
    version: '2.0.0',
    description: 'Ejecuta scripts npm, cargo y make en 1 clic.',
    author: 'Kite Code',
    minKiteVersion: '0.1.0',
    category: 'workflow',
    runtimeKind: 'declarative',
    iconName: 'sparkles',
    allowedRegions: ['right-dock', 'sidebar'],
    defaultRegion: 'right-dock',
    allowedSlots: ['right-dock', 'bottom-drawer', 'sidebar.mod-dock', 'composer.toolbar'],
    defaultSlots: ['right-dock'],
    dataSources: ['diffs'],
    dataSlices: ['git'],
    tags: ['scripts', 'terminal'],
    packKind: 'manifest',
    downloadUrl: 'https://templates.kitecode.dev/v2/mods/scripts-runner.json',
    downloadSizeBytes: 4096,
    sha256: 'd'.repeat(64),
    installed: false,
    installedVersion: null,
    updateAvailable: false,
  },
  {
    id: 'session-radar',
    name: 'Radar de Sesión y Cuotas',
    version: '2.0.0',
    description: 'Indicador radial de ventana de contexto y barras de cuotas.',
    author: 'Kite Code',
    minKiteVersion: '0.1.0',
    category: 'telemetry',
    runtimeKind: 'declarative',
    iconName: 'gauge',
    allowedRegions: ['right-dock', 'sidebar', 'status-bar'],
    defaultRegion: 'right-dock',
    allowedSlots: ['right-dock', 'sidebar.footer-slot', 'status-bar', 'thread-row.badge'],
    defaultSlots: ['right-dock', 'status-bar'],
    dataSources: ['quotas'],
    dataSlices: ['quotas', 'threads', 'session'],
    tags: ['telemetry', 'quotas'],
    packKind: 'manifest',
    downloadUrl: 'https://templates.kitecode.dev/v2/mods/session-radar.json',
    downloadSizeBytes: 2048,
    sha256: 'e'.repeat(64),
    installed: false,
    installedVersion: null,
    updateAvailable: false,
  },
];

describe('MarketplaceView', () => {
  const originalIO = globalThis.IntersectionObserver;

  beforeEach(() => {
    localStorage.clear();
    resetAppLocaleForTests('es');
    clearGalleryPreviewImageCacheForTests();
    resetLayoutPreferencesForTests();
    resetTemplateRuntimeForTests();
    resetModRegistryForTests();
    resetRegionModsState();
    clearInstalledCharacterPacksForTest();
    clearInstalledWallpapersForTest();

    const animeArchetypes = {
      ...BUILT_IN_CANINE_ARCHETYPE_META,
      coordinator: { label: 'Goku', subtitle: 'Super Saiyan · Ki Aura' },
      alpha: { label: 'Naruto', subtitle: 'Hidden Leaf · Rasengan' },
      tracker: { label: 'Luffy', subtitle: 'Straw Hat · Captain' },
      hunter: { label: 'Ichigo', subtitle: 'Soul Reaper · Zangetsu' },
    };
    const sampleAnimeEntry: CharacterCatalogEntryDto = {
      id: 'anime-legends',
      name: 'Anime Legends',
      version: '1.0.0',
      description: '7 iconic shonen anime heroes sculpted in 48x48 animated PixelFX.',
      author: 'Kite Studio',
      minKiteVersion: '0.1.128',
      category: 'anime',
      tags: ['anime', '48px'],
      frameWidth: 48,
      frameHeight: 48,
      frames: 8,
      fps: 8,
      archetypes: animeArchetypes,
      swatches: ['#f59e0b', '#ef4444'],
      downloadUrl: 'characters/anime-legends.zip',
      downloadSizeBytes: 105_000,
      sha256: 'f'.repeat(64),
      previewImageUrl: 'previews/characters/anime-legends.png',
      previewImageSha256: '1'.repeat(64),
      installed: false,
      installedVersion: null,
      updateAvailable: false,
    };
    const makeStates = (arch: string) => ({
      working: `sprites/${arch}-working.png`,
      waiting: `sprites/${arch}-waiting.png`,
      needs_you: `sprites/${arch}-needs_you.png`,
      done: `sprites/${arch}-done.png`,
      issue: `sprites/${arch}-issue.png`,
      retired: `sprites/${arch}-retired.png`,
    });
    const sampleAnimeManifest: KiteCharacterPackManifestDto = {
      schemaVersion: 1,
      id: 'anime-legends',
      name: 'Anime Legends',
      version: '1.0.0',
      description: sampleAnimeEntry.description,
      author: 'Kite Studio',
      minKiteVersion: '0.1.128',
      category: 'anime',
      tags: ['anime', '48px'],
      frameWidth: 48,
      frameHeight: 48,
      frames: 8,
      fps: 8,
      archetypes: animeArchetypes,
      sprites: {
        coordinator: makeStates('coordinator'),
        alpha: makeStates('alpha'),
        tracker: makeStates('tracker'),
        hunter: makeStates('hunter'),
        sentinel: makeStates('sentinel'),
        arctic: makeStates('arctic'),
        watcher: makeStates('watcher'),
      },
      preview: { previewImage: 'preview.png', swatches: ['#f59e0b'] },
    };
    const sampleAnimeInstalled: InstalledCharacterPackDto = {
      id: 'anime-legends',
      name: 'Anime Legends',
      version: '1.0.0',
      description: sampleAnimeEntry.description,
      author: 'Kite Studio',
      minKiteVersion: '0.1.128',
      category: 'anime',
      tags: ['anime', '48px'],
      frameWidth: 48,
      frameHeight: 48,
      frames: 8,
      fps: 8,
      archetypes: animeArchetypes,
      swatches: ['#f59e0b'],
      diskSizeBytes: 105_000,
      sha256: 'f'.repeat(64),
      installedAtMs: 1700000000,
    };
    const charCatalogResult: CharacterCatalogFetchResult = {
      sourceUrl: 'bundled://characters/characters-catalog.json',
      fetchedAtMs: 1700000000,
      entries: [sampleAnimeEntry],
      offlineFallback: false,
      warning: null,
    };
    charIpcMocks.listCharacterPackCatalog.mockResolvedValue(charCatalogResult);
    charIpcMocks.listInstalledCharacterPacks.mockResolvedValue([]);
    charIpcMocks.installCharacterPack.mockResolvedValue(sampleAnimeInstalled);
    charIpcMocks.readInstalledCharacterPack.mockResolvedValue({
      id: 'anime-legends',
      manifest: sampleAnimeManifest,
      diskSizeBytes: 105_000,
    });
    charIpcMocks.uninstallCharacterPack.mockResolvedValue({
      id: 'anime-legends',
      removed: true,
      revertedToDefault: true,
    });

    const sampleWallpaperEntry: WallpaperCatalogEntryDto = {
      id: 'tokyo-rain',
      name: 'Tokyo Rain',
      version: '1.0.0',
      description: 'Rainy neon Tokyo skyline with sakura reflections.',
      author: 'Kite Studio',
      minKiteVersion: '0.1.128',
      category: 'atmospheric',
      tone: 'dark',
      tags: ['tokyo', 'neon', 'rain'],
      image: 'wallpaper.jpg',
      width: 1920,
      height: 1080,
      previewGradient: 'linear-gradient(135deg, #1a0b2e 0%, #3b1c5a 100%)',
      swatches: ['#1a0b2e', '#3b1c5a', '#f472b6'],
      downloadUrl: 'wallpapers/tokyo-rain.zip',
      downloadSizeBytes: 613_100,
      sha256: '2'.repeat(64),
      previewImageUrl: 'previews/wallpapers/tokyo-rain.jpg',
      previewImageSha256: '3'.repeat(64),
      installed: false,
      installedVersion: null,
      updateAvailable: false,
    };
    const sampleInstalledWallpaper: InstalledWallpaperDto = {
      id: 'tokyo-rain',
      name: 'Tokyo Rain',
      version: '1.0.0',
      description: sampleWallpaperEntry.description,
      author: 'Kite Studio',
      minKiteVersion: '0.1.128',
      category: 'atmospheric',
      tone: 'dark',
      tags: ['tokyo', 'neon', 'rain'],
      image: 'wallpaper.jpg',
      previewImage: 'preview.jpg',
      width: 1920,
      height: 1080,
      previewGradient: sampleWallpaperEntry.previewGradient,
      swatches: sampleWallpaperEntry.swatches,
      diskSizeBytes: 613_100,
      sha256: '2'.repeat(64),
      installedAtMs: 1700000000,
    };
    const wallCatalogResult: WallpaperCatalogFetchResult = {
      sourceUrl: 'bundled://wallpapers/wallpapers-catalog.json',
      fetchedAtMs: 1700000000,
      entries: [sampleWallpaperEntry],
      offlineFallback: false,
      warning: null,
    };
    wallIpcMocks.listWallpaperCatalog.mockResolvedValue(wallCatalogResult);
    wallIpcMocks.listInstalledWallpapers.mockResolvedValue([]);
    wallIpcMocks.installWallpaperPack.mockResolvedValue(sampleInstalledWallpaper);
    wallIpcMocks.uninstallWallpaperPack.mockResolvedValue({
      id: 'tokyo-rain',
      removed: true,
      revertedToDefault: true,
    });

    pluginIpcMocks.pluginCatalogFetch.mockResolvedValue({
      sources: [
        {
          id: 'kite-official',
          name: 'Kite Official Extensions',
          url: 'https://templates.kitecode.dev/v1/plugins-catalog.json',
          enabled: true,
        },
      ],
      entries: [
        {
          id: 'github',
          sourceId: 'kite-official',
          sourceName: 'Kite Official Extensions',
          name: 'github',
          displayName: 'GitHub',
          description: 'Official GitHub MCP server.',
          version: '1.1.0',
          author: 'GitHub',
          homepage: 'https://github.com/github/github-mcp-server',
          repository: 'https://github.com/github/github-mcp-server',
          keywords: ['github', 'mcp'],
          installKind: 'archive',
          installLocation: 'https://templates.kitecode.dev/v1/plugins/github-1.1.0.zip',
          gitRef: null,
          subdir: null,
          installed: false,
          installedVersion: null,
          updateAvailable: false,
          category: 'developer',
          transport: 'http',
          capabilities: ['mcp'],
          requiresConfig: true,
          logoDataUri: 'data:image/svg+xml;base64,PHN2Zy8+',
        },
      ],
      errors: [],
      offlineFallback: false,
    });
    pluginIpcMocks.listInstalledPlugins.mockResolvedValue([]);
    pluginIpcMocks.refreshInstalledPlugins.mockResolvedValue([]);
    pluginIpcMocks.getPluginRuntimeSettings.mockResolvedValue({
      enableSharedSystemRoots: false,
      extraPluginDirs: [],
      autoStartUiSidecars: false,
    });
    pluginIpcMocks.savePluginRuntimeSettings.mockImplementation(async (next) => next);
    pluginIpcMocks.previewSharedRootPlugins.mockResolvedValue([]);
    pluginIpcMocks.listKiteCoreModules.mockResolvedValue([
      {
        id: 'kite-dispatch',
        name: 'Kite Dispatch',
        category: 'Orchestration',
        description: 'Built-in subagent and swarm dispatch runtime.',
        builtin: true,
      },
    ]);

    (globalThis as unknown as { IntersectionObserver?: unknown }).IntersectionObserver = undefined;

    galleryPreviewMocks.readGalleryPreviewImage.mockImplementation(
      async ({ kind, id, variant }: { kind: string; id: string; variant?: string }) => ({
        dataUrl: `data:image/webp;base64,${kind}-${id}-${variant ?? 'default'}`,
        mimeType: 'image/webp',
        bytes: 512,
        source: 'local-dist',
        variant: variant ?? 'default',
      })
    );

    const layoutCatalogResult: TemplateCatalogFetchResult = {
      sourceUrl: 'bundled://templates-catalog.json',
      fetchedAtUnixMs: 1700000000,
      offline: false,
      entries: SAMPLE_LAYOUTS,
    };
    templateIpcMocks.listTemplateCatalog.mockResolvedValue(layoutCatalogResult);
    templateIpcMocks.listInstalledTemplates.mockResolvedValue([INSTALLED_LAYOUT_DTO]);
    templateIpcMocks.loadInstalledTemplateForRuntime.mockResolvedValue(INSTALLED_LAYOUT_MANIFEST);
    templateIpcMocks.installTemplatePack.mockResolvedValue({
      ...INSTALLED_LAYOUT_DTO,
      id: 'agent-kanban',
      name: 'Agent Board',
    });
    templateIpcMocks.uninstallTemplatePack.mockResolvedValue({ removed: true, revertedToDefault: false });
    templateIpcMocks.setActiveTemplateId.mockResolvedValue(undefined);

    const modCatalogResult: ModCatalogFetchResult = {
      sourceUrl: 'bundled://mods-catalog.json',
      fetchedAtMs: 1700000000,
      offlineFallback: false,
      entries: SAMPLE_MODS,
    };
    modIpcMocks.listModCatalog.mockResolvedValue(modCatalogResult);
    modIpcMocks.listInstalledMods.mockResolvedValue([] as InstalledModDto[]);
    modIpcMocks.listInstalledModsWithWarnings.mockResolvedValue({ items: [], warnings: [] });
    modIpcMocks.hydrateInstalledModsIntoRegistry.mockResolvedValue([]);
    modIpcMocks.installModPack.mockResolvedValue({
      id: 'scripts-runner',
      name: 'Ejecutor de Scripts',
      version: '2.0.0',
      description: 'Ejecuta scripts npm, cargo y make en 1 clic.',
      author: 'Kite Code',
      category: 'workflow',
      runtimeKind: 'declarative',
      iconName: 'sparkles',
      allowedRegions: ['right-dock', 'sidebar'],
      defaultRegion: 'right-dock',
      dataSources: ['diffs'],
      tags: ['scripts'],
      diskSizeBytes: 4096,
      sha256: 'd'.repeat(64),
      installedAtMs: 1700000000,
    });
    modIpcMocks.loadInstalledModForRuntime.mockResolvedValue(null);
  });

  afterEach(() => {
    resetAppLocaleForTests();
    (globalThis as unknown as { IntersectionObserver?: unknown }).IntersectionObserver = originalIO;
    vi.clearAllMocks();
  });

  it('renders unified 5-pillar Marketplace defaulting to Plugins & MCPs, search input, and handles onClose', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();

    render(<MarketplaceView onClose={onClose} />);

    expect(screen.getByTestId('marketplace-view')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Marketplace' })).toBeInTheDocument();
    expect(screen.getByText('Servidores MCP verificados, herramientas y extensiones.')).toBeInTheDocument();

    expect(screen.getByTestId('marketplace-pillar-plugins')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('marketplace-pillar-mods')).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByTestId('marketplace-pillar-layouts')).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByTestId('marketplace-subtab-gallery')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('marketplace-subtab-installed')).toHaveAttribute('aria-selected', 'false');
    expect(await screen.findByRole('article', { name: /GitHub/i })).toBeInTheDocument();

    const searchInput = screen.getByTestId('marketplace-search-input');
    expect(searchInput).toBeInTheDocument();

    // '/' keyboard shortcut focuses the search input
    fireEvent.keyDown(window, { key: '/' });
    expect(document.activeElement).toBe(searchInput);

    // Switching to Layouts exposes the sort SelectMenu
    await user.click(screen.getByTestId('marketplace-pillar-layouts'));
    expect(screen.getByText('Espacios completos para tu ventana.')).toBeInTheDocument();
    expect(screen.getByTestId('marketplace-sort-select')).toBeInTheDocument();

    // Back button closes MarketplaceView
    await user.click(screen.getByTestId('marketplace-back-btn'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders 16:10 poster tiles, filters by search and flow chips, sorts via SelectMenu, and opens Layout Quick Preview Modal', async () => {
    const user = userEvent.setup();
    render(<MarketplaceView onClose={vi.fn()} />);

    await user.click(screen.getByTestId('marketplace-pillar-layouts'));
    const grid = await screen.findByTestId('marketplace-layouts-grid');
    await waitFor(() => {
      expect(within(grid).getByTestId('marketplace-layout-tile-default')).toBeInTheDocument();
      expect(within(grid).getByTestId('marketplace-layout-tile-agent-kanban')).toBeInTheDocument();
      expect(within(grid).getByTestId('marketplace-layout-tile-ide-workbench')).toBeInTheDocument();
      expect(within(grid).getByTestId('marketplace-layout-tile-review-studio')).toBeInTheDocument();
    });

    // Real preview image rendered cleanly via mocked readGalleryPreviewImage
    await waitFor(() => {
      const kanbanTile = within(grid).getByTestId('marketplace-layout-tile-agent-kanban');
      const img = within(kanbanTile).getByRole('img', { name: /Vista previa implementada de Agent Board/i });
      expect(img).toHaveAttribute('src', 'data:image/webp;base64,layout-agent-kanban-default');
    });

    // Flow filter chip narrows tiles
    await user.click(screen.getByTestId('marketplace-layout-filter-review'));
    expect(within(grid).getByTestId('marketplace-layout-tile-review-studio')).toBeInTheDocument();
    expect(within(grid).queryByTestId('marketplace-layout-tile-agent-kanban')).not.toBeInTheDocument();

    // Reset to all and filter by search query
    await user.click(screen.getByTestId('marketplace-layout-filter-all'));
    const searchInput = screen.getByTestId('marketplace-search-input');
    await user.type(searchInput, 'kanban');
    expect(within(grid).getByTestId('marketplace-layout-tile-agent-kanban')).toBeInTheDocument();
    expect(within(grid).queryByTestId('marketplace-layout-tile-review-studio')).not.toBeInTheDocument();

    // Clear search and test SelectMenu sort control (Nombre A–Z)
    await user.clear(searchInput);
    const sortTrigger = within(screen.getByTestId('marketplace-sort-select')).getByRole('combobox', {
      name: 'Ordenar galería',
    });
    await user.click(sortTrigger);
    await user.click(await screen.findByRole('option', { name: /Nombre A–Z/i }));
    expect(sortTrigger).toHaveTextContent('Nombre A–Z');

    // Clicking a layout tile opens GalleryQuickPreviewModal + GalleryDetailInspector
    await user.click(
      within(screen.getByTestId('marketplace-layout-tile-agent-kanban')).getByRole('button')
    );

    const modal = await screen.findByTestId('gallery-quick-preview-modal');
    expect(modal).toHaveAttribute('data-preview-kind', 'layout');
    expect(modal).toHaveAttribute('data-preview-item-id', 'agent-kanban');

    const inspector = within(modal).getByTestId('gallery-detail-inspector-layout');
    expect(within(inspector).getByRole('group', { name: 'Alcance al aplicar layout' })).toBeInTheDocument();
    expect(within(modal).getByTestId('gallery-preview-action-download')).toBeInTheDocument();
    expect(within(modal).getByTestId('gallery-preview-action-download-preview')).toBeInTheDocument();

    await user.click(within(modal).getByTestId('gallery-preview-close'));
    await waitFor(() => {
      expect(screen.queryByTestId('gallery-quick-preview-modal')).not.toBeInTheDocument();
    });
  });

  it('switches to Mods pillar, filters by category/region, and opens Mod Detail Inspector with capabilities & actions', async () => {
    const user = userEvent.setup();
    render(<MarketplaceView onClose={vi.fn()} />);

    await user.click(screen.getByTestId('marketplace-pillar-mods'));
    expect(screen.getByText('Piezas interactivas para tu espacio.')).toBeInTheDocument();

    const modsGrid = await screen.findByTestId('marketplace-mods-grid');
    expect(within(modsGrid).getByTestId('marketplace-mod-tile-scripts-runner')).toBeInTheDocument();
    expect(within(modsGrid).getByTestId('marketplace-mod-tile-session-radar')).toBeInTheDocument();

    // Filter by region (composer -> matches scripts-runner, excludes session-radar)
    await user.click(screen.getByTestId('marketplace-mod-region-composer'));
    expect(within(modsGrid).getByTestId('marketplace-mod-tile-scripts-runner')).toBeInTheDocument();
    expect(within(modsGrid).queryByTestId('marketplace-mod-tile-session-radar')).not.toBeInTheDocument();

    // Filter by category
    await user.click(screen.getByTestId('marketplace-mod-region-all'));
    await user.click(screen.getByTestId('marketplace-mod-cat-telemetry'));
    expect(within(modsGrid).getByTestId('marketplace-mod-tile-session-radar')).toBeInTheDocument();
    expect(within(modsGrid).queryByTestId('marketplace-mod-tile-scripts-runner')).not.toBeInTheDocument();

    // Open Mod Quick Preview Modal
    await user.click(
      within(screen.getByTestId('marketplace-mod-tile-session-radar')).getByRole('button')
    );

    const modal = await screen.findByTestId('gallery-quick-preview-modal');
    expect(modal).toHaveAttribute('data-preview-kind', 'mod');
    expect(modal).toHaveAttribute('data-preview-item-id', 'session-radar');

    const inspector = within(modal).getByTestId('gallery-detail-inspector-mod');
    expect(within(inspector).getByText(/Superficies/i)).toBeInTheDocument();
    expect(within(inspector).getByText(/Datos en vivo/i)).toBeInTheDocument();
    expect(within(modal).getByTestId('gallery-preview-action-install')).toBeInTheDocument();
    expect(within(modal).getByTestId('gallery-preview-action-install-enable')).toBeInTheDocument();
  });

  it('switches to Instalados tab and renders LayoutScopeBar + installed layouts management grid cleanly', async () => {
    const user = userEvent.setup();
    render(<MarketplaceView onClose={vi.fn()} />);

    await user.click(screen.getByTestId('marketplace-pillar-layouts'));
    await waitFor(() => {
      expect(templateIpcMocks.listInstalledTemplates).toHaveBeenCalled();
    });

    await user.click(screen.getByTestId('marketplace-subtab-installed'));

    expect(screen.getByRole('group', { name: /Alcance/i })).toBeInTheDocument();
    const installedGrid = screen.getByTestId('marketplace-installed-layouts-grid');
    expect(within(installedGrid).getByTestId('template-installed-card-default')).toBeInTheDocument();
    expect(within(installedGrid).getByText('IDE Workbench')).toBeInTheDocument();
  });

  it('falls back to wireframe/mini preview when MarketplaceLayoutTile or MarketplaceModTile image fires onError', async () => {
    const user = userEvent.setup();
    galleryPreviewMocks.readGalleryPreviewImage.mockImplementation(
      async ({ kind, id }: { kind: string; id: string }) => ({
        dataUrl: `data:image/webp;base64,BROKEN_${kind}_${id}`,
        mimeType: 'image/webp',
        bytes: 128,
        source: 'local-dist',
        variant: 'default',
      })
    );

    render(<MarketplaceView onClose={vi.fn()} />);

    await user.click(screen.getByTestId('marketplace-pillar-layouts'));
    const layoutTile = await screen.findByTestId('marketplace-layout-tile-agent-kanban');
    const layoutImg = await within(layoutTile).findByRole('img', {
      name: /Vista previa implementada de Agent Board/i,
    });
    fireEvent.error(layoutImg);
    await waitFor(() => {
      expect(within(layoutTile).queryByRole('img')).toBeNull();
    });

    await user.click(screen.getByTestId('marketplace-pillar-mods'));
    const modTile = await screen.findByTestId('marketplace-mod-tile-scripts-runner');
    const modImg = await within(modTile).findByRole('img', {
      name: /Vista previa implementada de Ejecutor de Scripts/i,
    });
    expect(modImg).toHaveClass('mkt-tile__img--spotlight');
    expect(modImg).toHaveAttribute('data-preview-variant');

    fireEvent.error(modImg);
    await waitFor(() => {
      expect(within(modTile).queryByRole('img')).toBeNull();
    });
    expect(within(modTile).getByTestId('mod-preview-mini-scripts-runner')).toBeInTheDocument();
  });

  it('uses primary region variant dynamically on MarketplaceModTile and opens Default modal from Explorar', async () => {
    const user = userEvent.setup();
    modIpcMocks.listModCatalog.mockResolvedValueOnce({
      sourceUrl: 'https://templates.kitecode.dev/v2/mods-catalog.json',
      fetchedAtUnixMs: 1700000000,
      offline: false,
      entries: [
        {
          ...SAMPLE_MODS[0],
          id: 'prompt-deck',
          name: 'Prompt Deck',
          defaultRegion: 'composer' as unknown as ModCatalogEntryDto['defaultRegion'],
          allowedSlots: ['composer.toolbar', 'sidebar.mod-dock'],
          previewImages: {
            composer: 'previews/mods/prompt-deck--composer.webp',
          },
        },
      ],
    });
    galleryPreviewMocks.readGalleryPreviewImage.mockResolvedValue({
      dataUrl: 'data:image/webp;base64,SPOTLIGHT_OK',
      mimeType: 'image/webp',
      bytes: 1024,
      source: 'local-dist',
      variant: 'composer',
    });

    render(<MarketplaceView onClose={vi.fn()} />);

    // Clicking Default in Layouts Explorar opens the modal
    await user.click(screen.getByTestId('marketplace-pillar-layouts'));
    const defaultTile = await screen.findByTestId('marketplace-layout-tile-default');
    await user.click(within(defaultTile).getByRole('button'));
    const modal = await screen.findByTestId('gallery-quick-preview-modal');
    expect(modal).toHaveAttribute('data-preview-kind', 'layout');
    await user.click(within(modal).getByTestId('gallery-preview-close'));

    // Switch to Mods and verify prompt-deck resolves composer variant
    await user.click(screen.getByTestId('marketplace-pillar-mods'));
    const modTile = await screen.findByTestId('marketplace-mod-tile-prompt-deck');
    const modImg = await within(modTile).findByRole('img', {
      name: /Vista previa implementada de Biblioteca de Prompts/i,
    });
    expect(modImg).toHaveAttribute('data-preview-variant', 'composer');
    expect(modImg).toHaveClass('mkt-tile__img--spotlight');
  });

  it('switches live between en and es locales in MarketplaceView', async () => {
    act(() => {
      resetAppLocaleForTests('en');
    });

    render(<MarketplaceView onClose={vi.fn()} />);

    expect(screen.getByRole('heading', { name: 'Marketplace' })).toBeInTheDocument();
    expect(screen.getByText('Verified MCP servers, tools, and agent extensions.')).toBeInTheDocument();
    expect(screen.getByTestId('marketplace-subtab-gallery')).toHaveTextContent('Explore');
    expect(screen.getByTestId('marketplace-subtab-installed')).toHaveTextContent('Installed');

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('heading', { name: 'Marketplace' })).toBeInTheDocument();
    expect(screen.getByText('Servidores MCP verificados, herramientas y extensiones.')).toBeInTheDocument();
    expect(screen.getByTestId('marketplace-subtab-gallery')).toHaveTextContent('Explorar');
    expect(screen.getByTestId('marketplace-subtab-installed')).toHaveTextContent('Instalados');
  });

  it('supports the Characters pillar: Studio 3D built-in & installable collections, filter, and pixel pack install/uninstall fallback to studio3d', async () => {
    clearInstalledStudio3DPacksForTests();
    window.localStorage.removeItem('kite:pack-pixel-preset');
    const user = userEvent.setup();
    render(<MarketplaceView onClose={vi.fn()} />);

    await user.click(screen.getByTestId('marketplace-pillar-characters'));
    const grid = await screen.findByTestId('marketplace-characters-grid');
    const studioTile = within(grid).getByTestId('marketplace-character-tile-studio3d');
    const plushTile = within(grid).getByTestId('marketplace-character-tile-studio3d-plush');
    const packTile = within(grid).getByTestId('marketplace-character-tile-pack');
    expect(studioTile).toBeInTheDocument();
    expect(plushTile).toBeInTheDocument();
    expect(packTile).toBeInTheDocument();
    expect(within(grid).getByTestId('marketplace-character-tile-prowl')).toBeInTheDocument();

    // Clicking a Studio 3D bot on the tile shows its signature power toast
    await user.click(within(studioTile).getByTestId('marketplace-char-actor-studio3d-coordinator'));
    expect(within(studioTile).getByTestId('marketplace-char-power-toast-studio3d')).toHaveTextContent(
      'Studio Pulse'
    );

    // Install & activate curated Studio 3D collection (Plush Crew) offline
    await user.click(within(plushTile).getByTestId('marketplace-char-install-studio3d-plush'));
    await waitFor(() => {
      expect(isStudio3DPackInstalled('studio3d-plush')).toBe(true);
      expect(readStoredPackPixelPreset()).toBe('studio3d-plush');
    });

    // Uninstall curated Studio 3D collection reverts cleanly back to built-in 'studio3d'
    await user.click(await within(plushTile).findByTestId('marketplace-char-uninstall-studio3d-plush'));
    await waitFor(() => {
      expect(isStudio3DPackInstalled('studio3d-plush')).toBe(false);
      expect(readStoredPackPixelPreset()).toBe('studio3d');
    });

    // Clicking a pixel character on a live Marketplace stage still casts its signature power
    await user.click(within(packTile).getByTestId('marketplace-char-actor-pack-coordinator'));
    expect(within(packTile).getByTestId('marketplace-char-power-toast-pack')).toHaveTextContent(
      'Cobalt Howl'
    );

    const animeTile = await within(grid).findByTestId('marketplace-character-tile-anime-legends');
    expect(animeTile).toHaveTextContent('Goku');
    expect(animeTile).toHaveTextContent('Naruto');

    // Install & activate Anime Legends
    await user.click(within(animeTile).getByTestId('marketplace-char-install-anime-legends'));
    await waitFor(() => {
      expect(charIpcMocks.installCharacterPack).toHaveBeenCalledWith('anime-legends');
      expect(readStoredPackPixelPreset()).toBe('anime-legends');
    });

    // Uninstall reverts active preset cleanly back to default 'studio3d'
    const uninstallBtn = await within(animeTile).findByTestId('marketplace-char-uninstall-anime-legends');
    await user.click(uninstallBtn);
    await waitFor(() => {
      expect(charIpcMocks.uninstallCharacterPack).toHaveBeenCalledWith('anime-legends', 'anime-legends');
      expect(readStoredPackPixelPreset()).toBe('studio3d');
    });
    clearInstalledStudio3DPacksForTests();
  });

  it('supports the Wallpapers pillar: previews, install & apply, and uninstall fallback to Clean Canvas', async () => {
    const user = userEvent.setup();
    render(<MarketplaceView onClose={vi.fn()} />);

    await user.click(screen.getByTestId('marketplace-pillar-wallpapers'));
    const grid = await screen.findByTestId('marketplace-wallpapers-grid');
    const tokyoTile = await within(grid).findByTestId('marketplace-wallpaper-tile-tokyo-rain');
    expect(tokyoTile).toHaveTextContent('Tokyo Rain');
    expect(tokyoTile).toHaveTextContent('1920×1080');

    // Preview image resolves via readGalleryPreviewImage('wallpaper', 'tokyo-rain')
    await waitFor(() => {
      const img = within(tokyoTile).getByRole('img', { name: /Tokyo Rain/i });
      expect(img).toHaveAttribute('src', 'data:image/webp;base64,wallpaper-tokyo-rain-default');
    });

    // Install & apply Tokyo Rain
    await user.click(within(tokyoTile).getByTestId('marketplace-wall-install-tokyo-rain'));
    await waitFor(() => {
      expect(wallIpcMocks.installWallpaperPack).toHaveBeenCalledWith('tokyo-rain');
      expect(readThemeCustomizations().backdrop.preset).toBe('tokyo-rain');
    });

    // Uninstall reverts active backdrop cleanly back to 'none'
    const uninstallBtn = await within(tokyoTile).findByTestId('marketplace-wall-uninstall-tokyo-rain');
    await user.click(uninstallBtn);
    await waitFor(() => {
      expect(wallIpcMocks.uninstallWallpaperPack).toHaveBeenCalledWith('tokyo-rain', 'tokyo-rain');
      expect(readThemeCustomizations().backdrop.preset).toBe('none');
    });
  });

  it('migrates Kite Core Modules, Shared System Roots opt-in toggle, and installed plugin search into Plugins -> Installed', async () => {
    const user = userEvent.setup();
    pluginIpcMocks.listInstalledPlugins.mockResolvedValue([
      {
        dirId: 'ext-github',
        name: 'github',
        displayName: 'GitHub MCP',
        version: '1.1.0',
        description: 'GitHub pull requests and issues',
        author: 'GitHub',
        homepage: null,
        repository: null,
        license: null,
        keywords: ['git', 'mcp'],
        suggestedPrompts: [],
        logoDataUri: null,
        source: 'globalKite',
        format: 'native',
        rootPath: '/plugins/github',
        enabled: true,
        canUninstall: true,
        hasHooks: false,
        skills: [],
        ruleNames: [],
        agentSlugs: [],
        mcpServers: [],
        sidecars: [],
      },
      {
        dirId: 'ext-linear',
        name: 'linear',
        displayName: 'Linear Issues',
        version: '1.0.0',
        description: 'Linear issue tracker integration',
        author: 'Linear',
        homepage: null,
        repository: null,
        license: null,
        keywords: ['tickets'],
        suggestedPrompts: [],
        logoDataUri: null,
        source: 'globalKite',
        format: 'native',
        rootPath: '/plugins/linear',
        enabled: true,
        canUninstall: true,
        hasHooks: false,
        skills: [],
        ruleNames: [],
        agentSlugs: [],
        mcpServers: [],
        sidecars: [],
      },
    ]);

    render(<MarketplaceView onClose={vi.fn()} />);

    await user.click(screen.getByTestId('marketplace-subtab-installed'));

    // Kite Core built-in modules section renders inside Gallery -> Plugins -> Installed
    const coreSection = await screen.findByTestId('kite-core-modules-section');
    expect(coreSection).toHaveTextContent('Kite Dispatch');

    // Both installed plugins render, and Gallery search filters them client-side
    const installedWrap = screen.getByTestId('marketplace-installed-plugins');
    expect(await within(installedWrap).findByText('GitHub MCP')).toBeInTheDocument();
    expect(within(installedWrap).getByText('Linear Issues')).toBeInTheDocument();

    const searchInput = screen.getByTestId('marketplace-search-input');
    await user.type(searchInput, 'linear');
    await waitFor(() => {
      expect(within(installedWrap).queryByText('GitHub MCP')).not.toBeInTheDocument();
      expect(within(installedWrap).getByText('Linear Issues')).toBeInTheDocument();
    });

    // External Host Plugin Roots opt-in switch persists via savePluginRuntimeSettings
    const rootsCard = screen.getByTestId('shared-roots-optin-card');
    const toggle = within(rootsCard).getByRole('switch');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    await user.click(toggle);
    await waitFor(() => {
      expect(pluginIpcMocks.savePluginRuntimeSettings).toHaveBeenCalled();
      expect(pluginIpcMocks.savePluginRuntimeSettings.mock.calls[0]?.[0]).toMatchObject({
        enableSharedSystemRoots: true,
      });
    });
  });

  it('surfaces detected external host plugins preview and 1-click import CTA when shared roots are off', async () => {
    const user = userEvent.setup();
    pluginIpcMocks.listInstalledPlugins.mockResolvedValue([]);
    pluginIpcMocks.previewSharedRootPlugins.mockResolvedValue([
      {
        dirId: 'android-cli-plugin',
        name: 'android-cli-plugin',
        displayName: 'Android CLI',
        description: 'Android Device Hub and Compose Preview',
        rootPath: 'C:/Users/dev/.gemini/config/plugins/android-cli-plugin',
        sidecarCount: 2,
        mcpServerCount: 0,
        skillCount: 3,
      },
      {
        dirId: 'chrome-devtools-plugin',
        name: 'chrome-devtools-plugin',
        displayName: 'Chrome DevTools',
        description: 'Browser DevTools extension',
        rootPath: 'C:/Users/dev/.gemini/config/plugins/chrome-devtools-plugin',
        sidecarCount: 0,
        mcpServerCount: 1,
        skillCount: 2,
      },
    ]);

    render(<MarketplaceView onClose={vi.fn()} />);
    await user.click(screen.getByTestId('marketplace-subtab-installed'));

    const detected = await screen.findByTestId('shared-roots-detected-preview');
    expect(detected).toHaveTextContent('Android CLI');
    expect(detected).toHaveTextContent('Chrome DevTools');

    const importBtn = await screen.findByTestId('plugins-empty-import-shared-btn');
    expect(importBtn).toHaveTextContent(
      /^(Import 2 external host plugins|Importar 2 plugins de hosts externos)$/,
    );
    await user.click(importBtn);
    await waitFor(() => {
      expect(pluginIpcMocks.savePluginRuntimeSettings).toHaveBeenCalledWith(
        expect.objectContaining({ enableSharedSystemRoots: true }),
        undefined,
      );
    });
  });

  it('uses singular grammar when exactly 1 external host plugin is detected', async () => {
    const user = userEvent.setup();
    pluginIpcMocks.listInstalledPlugins.mockResolvedValue([]);
    pluginIpcMocks.previewSharedRootPlugins.mockResolvedValue([
      {
        dirId: 'android-cli-plugin',
        name: 'android-cli-plugin',
        displayName: 'Android CLI',
        description: 'Android Device Hub and Compose Preview',
        rootPath: 'C:/Users/dev/.gemini/config/plugins/android-cli-plugin',
        sidecarCount: 2,
        mcpServerCount: 0,
        skillCount: 3,
      },
    ]);

    render(<MarketplaceView onClose={vi.fn()} />);
    await user.click(screen.getByTestId('marketplace-subtab-installed'));

    const importBtn = await screen.findByTestId('plugins-empty-import-shared-btn');
    expect(importBtn).toHaveTextContent(
      /^(Import 1 external host plugin|Importar 1 plugin de host externo)$/,
    );
    expect(importBtn).not.toHaveTextContent(/plugins/i);
  });

  it('unifies Mods -> Installed filters, matches titlebar.pill under Status Bar, populates Navigation, and opens built-in Quick Preview from Explore', async () => {
    const user = userEvent.setup();
    modIpcMocks.listModCatalog.mockResolvedValueOnce({
      sourceUrl: 'bundled://mods-catalog.json',
      fetchedAtMs: 1700000000,
      offlineFallback: false,
      entries: [
        ...SAMPLE_MODS,
        {
          ...SAMPLE_MODS[0],
          id: 'decisions-inbox',
          name: 'Decisions Inbox',
          description: 'Compact approvals pill in the bottom status bar.',
          category: 'workflow',
          allowedRegions: ['status-bar'],
          defaultRegion: 'status-bar',
          allowedSlots: ['titlebar.pill'],
          defaultSlots: ['titlebar.pill'],
        },
      ],
    });

    render(<MarketplaceView onClose={vi.fn()} />);

    await user.click(screen.getByTestId('marketplace-pillar-mods'));
    const exploreGrid = await screen.findByTestId('marketplace-mods-grid');

    // Duplicate 'titlebar' chip is removed; Status Bar chip matches both status-bar and titlebar.pill
    expect(screen.queryByTestId('marketplace-mod-region-titlebar')).toBeNull();
    await user.click(screen.getByTestId('marketplace-mod-region-status-bar'));
    expect(within(exploreGrid).getByTestId('marketplace-mod-tile-session-radar')).toBeInTheDocument();
    expect(within(exploreGrid).getByTestId('marketplace-mod-tile-decisions-inbox')).toBeInTheDocument();
    expect(within(exploreGrid).queryByTestId('marketplace-mod-tile-scripts-runner')).not.toBeInTheDocument();

    // Navigation category returns built-in Navigation mods (odd-tracker, project-roadmap)
    await user.click(screen.getByTestId('marketplace-mod-region-all'));
    await user.click(screen.getByTestId('marketplace-mod-cat-navigation'));
    expect(within(exploreGrid).getByTestId('marketplace-mod-tile-odd-tracker')).toBeInTheDocument();
    expect(within(exploreGrid).getByTestId('marketplace-mod-tile-project-roadmap')).toBeInTheDocument();

    // Opening Quick Preview on a built-in mod in Explore uses mods-catalog ordering cleanly
    await user.click(within(screen.getByTestId('marketplace-mod-tile-odd-tracker')).getByRole('button'));
    const modal = await screen.findByTestId('gallery-quick-preview-modal');
    expect(modal).toHaveAttribute('data-preview-kind', 'mod');
    expect(modal).toHaveAttribute('data-preview-item-id', 'odd-tracker');
    await user.click(within(modal).getByTestId('gallery-preview-close'));

    // Reset category and switch to Mods -> Installed
    await user.click(screen.getByTestId('marketplace-mod-cat-all'));
    await user.click(screen.getByTestId('marketplace-subtab-installed'));

    expect(screen.getByTestId('marketplace-search-input')).toBeInTheDocument();
    expect(screen.getByTestId('marketplace-mod-cat-navigation')).toBeInTheDocument();
    expect(screen.queryByTestId('mod-gallery-toolbar')).toBeNull();
    expect(screen.getByTestId('mods-builtin-panels-section')).toBeInTheDocument();
  });
});
