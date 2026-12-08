import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import { DEFAULT_KITE_TEMPLATE } from '../../../lib/templates/templateSchema';
import { resetLayoutPreferencesForTests, resetTemplateRuntimeForTests } from '../../../lib/templates/templateRuntime';
import { resetModRegistryForTests } from '../../../lib/mods/modRegistry';
import { resetRegionModsState } from '../../../lib/mods/modRuntime';
import type { ModCatalogEntryDto } from '../../../lib/ipc/modCatalog';
import type { TemplateCatalogEntryDto } from '../../../lib/ipc/templateCatalog';
import {
  GalleryQuickPreviewModal,
  type LayoutQuickPreviewItem,
  type ModQuickPreviewItem,
} from './GalleryQuickPreviewModal';
import { TemplateMarketplaceSection } from './TemplateMarketplaceSection';
import { clearGalleryPreviewImageCacheForTests } from './useGalleryPreviewImage';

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
      (({ defaultRegion }: { defaultRegion?: string }) => defaultRegion ?? 'right-dock'),
    resolveExpectedPreviewSha256:
      actualRecord.resolveExpectedPreviewSha256 ??
      (({ variant, primaryVariant, previewImageSha256 }: { variant?: string; primaryVariant?: string; previewImageSha256?: string | null }) =>
        variant === primaryVariant ? (previewImageSha256 ?? null) : null),
    ...galleryPreviewMocks,
  };
});

const SAMPLE_MOD_CATALOG_ENTRY: ModCatalogEntryDto = {
  id: 'approvals-triage',
  name: 'Cola de Aprobaciones',
  version: '2.0.0',
  description: 'Triaje rápido de permisos y preguntas.',
  author: 'Kite Code',
  minKiteVersion: '0.1.0',
  category: 'workflow',
  runtimeKind: 'declarative',
  iconName: 'activity',
  allowedRegions: ['right-dock', 'sidebar', 'status-bar'],
  defaultRegion: 'right-dock',
  allowedSlots: ['right-dock', 'sidebar.top-bar', 'status-bar'],
  defaultSlots: ['right-dock'],
  dataSources: ['tasks'],
  dataSlices: ['asks'],
  tags: ['triage'],
  packKind: 'manifest',
  downloadUrl: 'https://templates.kitecode.dev/v2/mods/approvals-triage.json',
  downloadSizeBytes: 2048,
  sha256: 'a'.repeat(64),
  installed: false,
  installedVersion: null,
  updateAvailable: false,
};

const SHOW_MOD_ITEM: ModQuickPreviewItem = {
  kind: 'mod',
  id: 'show',
  name: 'Show Canvas',
  version: '2.0.0',
  description: 'Lienzo interactivo con KPIs, gráficas y planos vivos.',
  category: 'workflow',
  runtimeKind: 'declarative',
  iconName: 'presentation',
  allowedRegions: ['right-dock', 'sidebar', 'status-bar'],
  allowedSlots: ['right-dock', 'sidebar.mod-dock', 'status-bar'],
  defaultRegion: 'right-dock',
  dataSlices: ['tasks', 'diffs'],
  sizeLabel: '0 B extra',
  isOfficial: true,
  isInstalled: true,
  isEnabled: false,
  hasUpdate: false,
};

const APPROVALS_MOD_ITEM: ModQuickPreviewItem = {
  kind: 'mod',
  id: 'approvals-triage',
  name: 'Cola de Aprobaciones',
  version: '2.0.0',
  description: 'Triaje rápido de permisos y preguntas.',
  category: 'workflow',
  runtimeKind: 'declarative',
  iconName: 'activity',
  allowedRegions: ['right-dock', 'sidebar', 'status-bar'],
  allowedSlots: ['right-dock', 'sidebar.top-bar', 'status-bar'],
  defaultRegion: 'right-dock',
  dataSlices: ['asks'],
  sizeLabel: '2 KB',
  isOfficial: false,
  isInstalled: false,
  isEnabled: false,
  hasUpdate: false,
  catalogEntry: SAMPLE_MOD_CATALOG_ENTRY,
};

const KITE_VERSE_ITEM: ModQuickPreviewItem = {
  kind: 'mod',
  id: 'kite-verse',
  name: 'KiteVerse',
  version: '2.0.0',
  description: 'Observatorio espacial de pods en vivo.',
  category: 'extension',
  runtimeKind: 'sandboxed-sidecar',
  iconName: 'radar',
  allowedRegions: ['right-dock', 'sidebar'],
  allowedSlots: ['right-dock', 'sidebar.mod-dock'],
  defaultRegion: 'right-dock',
  dataSlices: ['agents'],
  sizeLabel: '4 KB',
  isOfficial: false,
  isInstalled: true,
  isEnabled: true,
  hasUpdate: false,
};

const SAMPLE_LAYOUT_ENTRY: TemplateCatalogEntryDto = {
  id: 'mission-control',
  name: 'Mission Control',
  version: '2.0.0',
  description: 'Layout de comando 2x2 con rail compacto y barra de estado.',
  author: 'Kite Code',
  minKiteVersion: '0.1.0',
  tags: ['command-center', 'compact-rail'],
  packKind: 'zip',
  downloadUrl: 'https://templates.kitecode.dev/v2/packs/mission-control.zip',
  downloadSizeBytes: 18432,
  sha256: 'b'.repeat(64),
  previewImageUrl: null,
  wireframe: {
    sidebarPosition: 'left',
    dockPosition: 'right',
    surfaceStyle: 'flush-ide',
    stagePreset: 'command-center',
    stageArrangement: 'command-center',
    sidebarVariant: 'compact-rail',
    sidebarMode: 'icon-rail',
    readingMeasure: 'fluid',
    sideDockSplit: true,
    bottomDrawerVisibility: 'peek-strip',
    statusBar: 'visible',
    dockRatioPct: 32,
    recommendedMods: ['quotas', 'show'],
    accent: '#38bdf8',
    surface: '#090d14',
    ink: '#f1f5f9',
    muted: '#94a3b8',
  },
  swatches: ['#090d14', '#111927', '#38bdf8', '#f1f5f9'],
  installed: false,
  installedVersion: null,
  updateAvailable: false,
};

const SAMPLE_LAYOUT_ITEM: LayoutQuickPreviewItem = {
  kind: 'layout',
  id: 'mission-control',
  name: 'Mission Control',
  version: '2.0.0',
  description: 'Layout de comando 2x2 con rail compacto y barra de estado.',
  sizeLabel: '18 KB',
  wireframe: SAMPLE_LAYOUT_ENTRY.wireframe,
  swatches: SAMPLE_LAYOUT_ENTRY.swatches,
  tags: SAMPLE_LAYOUT_ENTRY.tags,
  allowRemoteImage: false,
  isInstalled: false,
  isActive: false,
  hasUpdate: false,
  recommendedMods: ['quotas', 'show'],
  catalogEntry: SAMPLE_LAYOUT_ENTRY,
};

describe('GalleryQuickPreviewModal', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetAppLocaleForTests('es');
    resetTemplateRuntimeForTests();
    resetLayoutPreferencesForTests();
    resetModRegistryForTests();
    resetRegionModsState();
    clearGalleryPreviewImageCacheForTests();
    vi.clearAllMocks();
    galleryPreviewMocks.readGalleryPreviewImage.mockResolvedValue(null);
    templateIpcMocks.listInstalledTemplates.mockResolvedValue([]);
    templateIpcMocks.setActiveTemplateId.mockImplementation(async (id: string) => id);
    modIpcMocks.listInstalledMods.mockResolvedValue([]);
    modIpcMocks.listInstalledModsWithWarnings.mockResolvedValue({ mods: [], warnings: [] });
    modIpcMocks.hydrateInstalledModsIntoRegistry.mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
    resetAppLocaleForTests();
  });

  it('renders Show native components (Stats, Chart, Blueprint, SidebarWidget) and switches regions', async () => {
    const user = userEvent.setup();
    const onToggleMod = vi.fn();

    render(
      <GalleryQuickPreviewModal
        activeIndex={0}
        activeTemplate={DEFAULT_KITE_TEMPLATE}
        busyPackId={null}
        isOpen={true}
        items={[SHOW_MOD_ITEM, APPROVALS_MOD_ITEM]}
        onClose={vi.fn()}
        onSelectIndex={vi.fn()}
        onToggleMod={onToggleMod}
      />
    );

    const modal = screen.getByTestId('gallery-quick-preview-modal');
    expect(modal).toHaveTextContent('Show Canvas');
    expect(screen.getByTestId('gallery-preview-counter')).toHaveTextContent('1 / 2');

    // Native Show blocks inside RightDock preview
    expect(within(modal).getByTestId('quick-preview-show-native')).toBeInTheDocument();
    expect(within(modal).getByTestId('show-stats-block')).toBeInTheDocument();
    expect(within(modal).getByTestId('show-chart-block')).toBeInTheDocument();
    expect(within(modal).getByTestId('show-blueprint-block')).toBeInTheDocument();

    // Clicking a blueprint node opens its composer inside preview
    await user.click(within(modal).getByTestId('show-blueprint-node-C'));
    expect(within(modal).getByTestId('show-blueprint-composer')).toBeInTheDocument();

    // Switch to Barra lateral -> ShowSidebarWidget
    await user.click(within(modal).getByTestId('gallery-mod-region-sidebar'));
    expect(within(modal).getByTestId('show-sidebar-widget')).toBeInTheDocument();

    // Switch to Barra de estado -> ShowSidebarWidget statusbar chip
    await user.click(within(modal).getByTestId('gallery-mod-region-status-bar'));
    expect(within(modal).getByTestId('show-statusbar-chip')).toBeInTheDocument();

    // Footer toggle action
    await user.click(within(modal).getByTestId('gallery-preview-action-toggle'));
    expect(onToggleMod).toHaveBeenCalledWith('show');
  });

  it('supports keyboard ArrowRight/ArrowLeft stepping, Esc close, and interactive mod actions', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onSelectIndex = vi.fn();
    const onInstallMod = vi.fn();

    const { rerender } = render(
      <GalleryQuickPreviewModal
        activeIndex={0}
        activeTemplate={DEFAULT_KITE_TEMPLATE}
        busyPackId={null}
        isOpen={true}
        items={[APPROVALS_MOD_ITEM, KITE_VERSE_ITEM]}
        onClose={onClose}
        onInstallMod={onInstallMod}
        onSelectIndex={onSelectIndex}
      />
    );

    await user.keyboard('{ArrowRight}');
    expect(onSelectIndex).toHaveBeenCalledWith(1);

    rerender(
      <GalleryQuickPreviewModal
        activeIndex={1}
        activeTemplate={DEFAULT_KITE_TEMPLATE}
        busyPackId={null}
        isOpen={true}
        items={[APPROVALS_MOD_ITEM, KITE_VERSE_ITEM]}
        onClose={onClose}
        onInstallMod={onInstallMod}
        onSelectIndex={onSelectIndex}
      />
    );

    expect(screen.getByTestId('gallery-preview-counter')).toHaveTextContent('2 / 2');
    expect(screen.getByTestId('gallery-quick-preview-modal')).toHaveTextContent('KiteVerse');
    expect(screen.getByLabelText('Observatorio KiteVerse')).toBeInTheDocument();

    await user.keyboard('{ArrowLeft}');
    expect(onSelectIndex).toHaveBeenCalledWith(0);

    const parentBubbleEscape = vi.fn();
    window.addEventListener('keydown', parentBubbleEscape);
    try {
      await user.keyboard('{Escape}');
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(parentBubbleEscape).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', parentBubbleEscape);
    }
  });

  it('renders Layout Quick Preview with Modo Thread/Code switcher, zone highlights, and comparison diff', async () => {
    const user = userEvent.setup();
    const onInstallLayout = vi.fn();

    render(
      <GalleryQuickPreviewModal
        activeIndex={0}
        activeTemplate={DEFAULT_KITE_TEMPLATE}
        busyPackId={null}
        isOpen={true}
        items={[SAMPLE_LAYOUT_ITEM]}
        onClose={vi.fn()}
        onInstallLayout={onInstallLayout}
        onSelectIndex={vi.fn()}
      />
    );

    const stage = screen.getByTestId('gallery-layout-preview-stage');
    expect(stage).toHaveTextContent('Command Center (2×2)');
    const diffBox = screen.getByTestId('layout-preview-diff');
    expect(diffBox).toHaveTextContent(/Barra lateral/i);
    expect(diffBox).toHaveTextContent(/Command Center/i);
    expect(diffBox).toHaveTextContent(/Dock derecho dividido/i);
    expect(diffBox).toHaveTextContent(/Barra de estado/i);

    await user.click(within(stage).getByTestId('layout-preview-mode-code'));
    expect(within(stage).getByTestId('layout-preview-mode-code')).toHaveAttribute('aria-pressed', 'true');
    expect(stage).toHaveTextContent('Code · Workspace');

    await user.click(within(stage).getByRole('button', { name: 'Dock derecho' }));
    expect(within(stage).getByTestId('layout-preview-zone-caption')).toHaveTextContent(/Dock derecho dividido/i);

    await user.click(screen.getByTestId('gallery-preview-action-download'));
    expect(onInstallLayout).toHaveBeenCalledWith(SAMPLE_LAYOUT_ENTRY, false);
  });

  it('opens Quick Preview from both Layouts and Mods galleries without downloading or mutating shell', async () => {
    const user = userEvent.setup();
    templateIpcMocks.listTemplateCatalog.mockResolvedValue({
      sourceUrl: 'https://templates.kitecode.dev/v2/catalog.json',
      entries: [SAMPLE_LAYOUT_ENTRY],
      offline: false,
      error: null,
      fetchedAtUnixMs: 1700000000000,
    });
    modIpcMocks.listModCatalog.mockResolvedValue({
      sourceUrl: 'https://templates.kitecode.dev/v2/mods.json',
      fetchedAtMs: 1700000000000,
      entries: [SAMPLE_MOD_CATALOG_ENTRY],
      offlineFallback: false,
      warning: null,
    });

    render(<TemplateMarketplaceSection />);
    await waitFor(() => expect(templateIpcMocks.listInstalledTemplates).toHaveBeenCalledTimes(1));

    // Layouts -> Galería -> Vista rápida on uninstalled card
    await user.click(screen.getByRole('button', { name: /^Galería$/i }));
    const quickLayoutBtn = await screen.findByTestId('layout-quick-preview-btn-mission-control');
    await user.click(quickLayoutBtn);

    const layoutModal = screen.getByTestId('gallery-quick-preview-modal');
    expect(layoutModal).toHaveTextContent('Mission Control');
    expect(templateIpcMocks.installTemplatePack).not.toHaveBeenCalled();

    await user.click(within(layoutModal).getByTestId('gallery-preview-close'));
    expect(screen.queryByTestId('gallery-quick-preview-modal')).toBeNull();

    // Mods -> Instalados -> filter -> Vista rápida -> step with →
    await user.click(screen.getByTestId('gallery-pillar-mods'));
    await waitFor(() => expect(modIpcMocks.listInstalledMods).toHaveBeenCalledTimes(1));

    const showQuickBtn = screen.getByTestId('mod-quick-preview-btn-show');
    await user.click(showQuickBtn);

    const modModal = screen.getByTestId('gallery-quick-preview-modal');
    expect(modModal).toHaveTextContent('Show Canvas');
    expect(within(modModal).getByTestId('quick-preview-show-native')).toBeInTheDocument();
  });

  it('renders Layout real screenshot by default, switches Thread/Code variants, toggles zoom, and switches to schematic', async () => {
    const user = userEvent.setup();
    const layoutWithImages: LayoutQuickPreviewItem = {
      ...SAMPLE_LAYOUT_ITEM,
      previewImageUrl: 'previews/layouts/mission-control/default.webp',
      previewImages: {
        default: 'previews/layouts/mission-control/default.webp',
        code: 'previews/layouts/mission-control/code.webp',
      },
    };

    galleryPreviewMocks.readGalleryPreviewImage.mockImplementation(async (params) => {
      if (params.kind === 'layout' && params.id === 'mission-control' && params.variant === 'default') {
        return {
          dataUrl: 'data:image/webp;base64,LAYOUT_DEFAULT',
          mimeType: 'image/webp',
          bytes: 4096,
          source: 'local-dist',
          variant: 'default',
        };
      }
      if (params.kind === 'layout' && params.id === 'mission-control' && params.variant === 'code') {
        return {
          dataUrl: 'data:image/webp;base64,LAYOUT_CODE',
          mimeType: 'image/webp',
          bytes: 4200,
          source: 'local-dist',
          variant: 'code',
        };
      }
      return null;
    });

    render(
      <GalleryQuickPreviewModal
        activeIndex={0}
        activeTemplate={DEFAULT_KITE_TEMPLATE}
        busyPackId={null}
        isOpen={true}
        items={[layoutWithImages]}
        onClose={vi.fn()}
        onSelectIndex={vi.fn()}
      />
    );

    const stage = screen.getByTestId('gallery-layout-preview-stage');
    const realImg = await within(stage).findByTestId('layout-real-preview-img');
    expect(realImg).toHaveAttribute('src', 'data:image/webp;base64,LAYOUT_DEFAULT');
    expect(within(stage).getByTestId('layout-preview-view-image')).toHaveAttribute('aria-pressed', 'true');
    expect(within(stage).getByTestId('layout-preview-diff')).toHaveTextContent(/Command Center/i);
    expect(stage).toHaveTextContent('+quotas');
    expect(galleryPreviewMocks.readGalleryPreviewImage).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'layout',
        id: 'mission-control',
        variant: 'default',
        previewUrl: 'previews/layouts/mission-control/default.webp',
      })
    );

    // Toggle zoom on via button and off via image click
    const zoomBtn = within(stage).getByTestId('layout-preview-zoom-toggle');
    expect(zoomBtn).toHaveAttribute('aria-pressed', 'false');
    await user.click(zoomBtn);
    expect(zoomBtn).toHaveAttribute('aria-pressed', 'true');
    expect(within(stage).getByTestId('layout-real-preview-frame')).toHaveAttribute('data-zoomed', 'true');

    await user.click(realImg);
    expect(zoomBtn).toHaveAttribute('aria-pressed', 'false');
    expect(within(stage).getByTestId('layout-real-preview-frame')).toHaveAttribute('data-zoomed', 'false');

    // Switch Modo Thread -> Modo Code -> requests code variant
    await user.click(within(stage).getByTestId('layout-preview-mode-code'));
    await waitFor(() => {
      expect(within(stage).getByTestId('layout-real-preview-img')).toHaveAttribute(
        'src',
        'data:image/webp;base64,LAYOUT_CODE'
      );
    });
    expect(galleryPreviewMocks.readGalleryPreviewImage).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'layout',
        id: 'mission-control',
        variant: 'code',
        previewUrl: 'previews/layouts/mission-control/code.webp',
      })
    );

    // Switch to Esquema y cambios and back to Captura real
    await user.click(within(stage).getByTestId('layout-preview-view-schematic'));
    expect(within(stage).getByTestId('layout-preview-view-schematic')).toHaveAttribute('aria-pressed', 'true');
    expect(within(stage).queryByTestId('layout-real-preview-img')).toBeNull();
    expect(stage).toHaveTextContent('Code · Workspace');

    await user.click(within(stage).getByTestId('layout-preview-view-image'));
    expect(within(stage).getByTestId('layout-real-preview-img')).toHaveAttribute(
      'src',
      'data:image/webp;base64,LAYOUT_CODE'
    );
  });

  it('falls back gracefully to primary layout capture with caption when Modo Code capture is absent', async () => {
    const user = userEvent.setup();
    const layoutOnlyDefault: LayoutQuickPreviewItem = {
      ...SAMPLE_LAYOUT_ITEM,
      previewImageUrl: 'previews/layouts/mission-control/default.webp',
    };

    galleryPreviewMocks.readGalleryPreviewImage.mockImplementation(async (params) => {
      if (params.kind === 'layout' && params.variant === 'default') {
        return {
          dataUrl: 'data:image/webp;base64,LAYOUT_PRIMARY_ONLY',
          mimeType: 'image/webp',
          bytes: 3800,
          source: 'local-dist',
          variant: 'default',
        };
      }
      return null;
    });

    render(
      <GalleryQuickPreviewModal
        activeIndex={0}
        activeTemplate={DEFAULT_KITE_TEMPLATE}
        busyPackId={null}
        isOpen={true}
        items={[layoutOnlyDefault]}
        onClose={vi.fn()}
        onSelectIndex={vi.fn()}
      />
    );

    const stage = screen.getByTestId('gallery-layout-preview-stage');
    await within(stage).findByTestId('layout-real-preview-img');

    await user.click(within(stage).getByTestId('layout-preview-mode-code'));
    const fallbackCaption = await within(stage).findByTestId('layout-preview-fallback-caption');
    expect(fallbackCaption).toBeInTheDocument();
    expect(within(stage).getByTestId('layout-real-preview-img')).toHaveAttribute(
      'src',
      'data:image/webp;base64,LAYOUT_PRIMARY_ONLY'
    );
  });

  it('renders Mod real screenshot by default, switches region captures, toggles zoom, and falls back to interactive view', async () => {
    const user = userEvent.setup();
    const showWithImages: ModQuickPreviewItem = {
      ...SHOW_MOD_ITEM,
      previewImageUrl: 'previews/mods/show/default.webp',
      previewImages: {
        default: 'previews/mods/show/default.webp',
        sidebar: 'previews/mods/show/sidebar.webp',
      },
    };

    galleryPreviewMocks.readGalleryPreviewImage.mockImplementation(async (params) => {
      if (params.kind === 'mod' && params.id === 'show' && params.variant === 'right-dock') {
        return {
          dataUrl: 'data:image/webp;base64,MOD_SHOW_DOCK',
          mimeType: 'image/webp',
          bytes: 5120,
          source: 'local-dist',
          variant: 'right-dock',
        };
      }
      if (params.kind === 'mod' && params.id === 'show' && params.variant === 'sidebar') {
        return {
          dataUrl: 'data:image/webp;base64,MOD_SHOW_SIDEBAR',
          mimeType: 'image/webp',
          bytes: 3400,
          source: 'local-dist',
          variant: 'sidebar',
        };
      }
      return null;
    });

    render(
      <GalleryQuickPreviewModal
        activeIndex={0}
        activeTemplate={DEFAULT_KITE_TEMPLATE}
        busyPackId={null}
        isOpen={true}
        items={[showWithImages]}
        onClose={vi.fn()}
        onSelectIndex={vi.fn()}
      />
    );

    const stage = screen.getByTestId('gallery-mod-preview-stage');
    const modImg = await within(stage).findByTestId('mod-real-preview-img');
    expect(modImg).toHaveAttribute('src', 'data:image/webp;base64,MOD_SHOW_DOCK');
    expect(within(stage).getByTestId('mod-preview-view-image')).toHaveAttribute('aria-pressed', 'true');
    expect(stage).not.toHaveTextContent(SHOW_MOD_ITEM.description);
    expect(screen.getByTestId('gallery-detail-inspector-mod')).toHaveTextContent(
      SHOW_MOD_ITEM.description
    );
    expect(galleryPreviewMocks.readGalleryPreviewImage).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'mod',
        id: 'show',
        variant: 'right-dock',
        previewUrl: 'previews/mods/show/default.webp',
      })
    );

    // Zoom toggle
    const zoomBtn = within(stage).getByTestId('mod-preview-zoom-toggle');
    await user.click(zoomBtn);
    expect(zoomBtn).toHaveAttribute('aria-pressed', 'true');
    expect(within(stage).getByTestId('mod-real-preview-frame')).toHaveAttribute('data-zoomed', 'true');

    // Switch to Barra lateral -> loads sidebar real capture & resets zoom
    await user.click(within(stage).getByTestId('gallery-mod-region-sidebar'));
    await waitFor(() => {
      expect(within(stage).getByTestId('mod-real-preview-img')).toHaveAttribute(
        'src',
        'data:image/webp;base64,MOD_SHOW_SIDEBAR'
      );
    });
    expect(within(stage).getByTestId('mod-real-preview-frame')).toHaveAttribute('data-zoomed', 'false');
    expect(galleryPreviewMocks.readGalleryPreviewImage).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'mod',
        id: 'show',
        variant: 'sidebar',
        previewUrl: 'previews/mods/show/sidebar.webp',
      })
    );

    // Switch to Vista interactiva and back to Captura real
    await user.click(within(stage).getByTestId('mod-preview-view-interactive'));
    expect(within(stage).getByTestId('mod-preview-view-interactive')).toHaveAttribute('aria-pressed', 'true');
    expect(within(stage).queryByTestId('mod-real-preview-img')).toBeNull();
    expect(within(stage).getByTestId('show-sidebar-widget')).toBeInTheDocument();

    await user.click(within(stage).getByTestId('mod-preview-view-image'));
    expect(within(stage).getByTestId('mod-real-preview-img')).toHaveAttribute(
      'src',
      'data:image/webp;base64,MOD_SHOW_SIDEBAR'
    );

    // Switch to Barra de estado (no capture -> null) -> graceful interactive fallback with zero broken <img>
    await user.click(within(stage).getByTestId('gallery-mod-region-status-bar'));
    await waitFor(() => {
      expect(within(stage).getByTestId('show-statusbar-chip')).toBeInTheDocument();
    });
    expect(within(stage).queryByTestId('mod-real-preview-img')).toBeNull();
    expect(within(stage).getByTestId('mod-preview-view-image')).toBeDisabled();
  });

  it('defaults code-cockpit quick preview to Modo Code when code capture exists and switches cleanly to Modo Thread', async () => {
    const user = userEvent.setup();
    const codeCockpitItem: LayoutQuickPreviewItem = {
      ...SAMPLE_LAYOUT_ITEM,
      id: 'code-cockpit',
      name: 'Code Cockpit',
      previewImageUrl: 'previews/layouts/code-cockpit.webp',
      previewImages: {
        default: 'previews/layouts/code-cockpit.webp',
        code: 'previews/layouts/code-cockpit--code.webp',
      },
    };

    galleryPreviewMocks.readGalleryPreviewImage.mockImplementation(async (params) => {
      if (params.kind === 'layout' && params.id === 'code-cockpit' && params.variant === 'code') {
        return {
          dataUrl: 'data:image/webp;base64,COCKPIT_CODE',
          mimeType: 'image/webp',
          bytes: 4096,
          source: 'local-dist',
          variant: 'code',
        };
      }
      if (params.kind === 'layout' && params.id === 'code-cockpit' && params.variant === 'default') {
        return {
          dataUrl: 'data:image/webp;base64,COCKPIT_THREAD',
          mimeType: 'image/webp',
          bytes: 4000,
          source: 'local-dist',
          variant: 'default',
        };
      }
      return null;
    });

    render(
      <GalleryQuickPreviewModal
        activeIndex={0}
        activeTemplate={DEFAULT_KITE_TEMPLATE}
        busyPackId={null}
        isOpen={true}
        items={[codeCockpitItem]}
        onClose={vi.fn()}
        onSelectIndex={vi.fn()}
      />
    );

    const stage = screen.getByTestId('gallery-layout-preview-stage');
    const codeImg = await within(stage).findByTestId('layout-real-preview-img');
    expect(codeImg).toHaveAttribute('src', 'data:image/webp;base64,COCKPIT_CODE');
    expect(within(stage).getByTestId('layout-preview-mode-code')).toHaveAttribute('aria-pressed', 'true');
    expect(within(stage).getByTestId('layout-preview-mode-thread')).toHaveAttribute('aria-pressed', 'false');
    expect(stage).toHaveTextContent('Code Cockpit · Modo Code');
    expect(within(stage).queryByTestId('layout-preview-fallback-caption')).toBeNull();

    await user.click(within(stage).getByTestId('layout-preview-mode-thread'));
    await waitFor(() => {
      expect(within(stage).getByTestId('layout-real-preview-img')).toHaveAttribute(
        'src',
        'data:image/webp;base64,COCKPIT_THREAD'
      );
    });
    expect(stage).toHaveTextContent('Code Cockpit · Modo Thread');
    expect(within(stage).queryByTestId('layout-preview-fallback-caption')).toBeNull();
  });

  it('renders Compositor region tab and switches between Primer plano (spotlight) and En contexto captures', async () => {
    const user = userEvent.setup();
    const promptDeckItem: ModQuickPreviewItem = {
      kind: 'mod',
      id: 'prompt-deck',
      name: 'Prompt Deck',
      version: '2.0.0',
      description: 'Macros de prompts reutilizables.',
      category: 'workflow',
      runtimeKind: 'declarative',
      iconName: 'sparkles',
      allowedRegions: ['right-dock', 'sidebar'],
      allowedSlots: ['right-dock', 'sidebar.mod-dock', 'composer.toolbar'],
      defaultRegion: 'right-dock',
      dataSlices: ['git'],
      sizeLabel: '3 KB',
      isOfficial: false,
      isInstalled: true,
      isEnabled: true,
      hasUpdate: false,
      previewImages: {
        'right-dock': 'previews/mods/prompt-deck--right-dock.webp',
        composer: 'previews/mods/prompt-deck--composer.webp',
        context: 'previews/mods/prompt-deck--context.webp',
      },
    };

    galleryPreviewMocks.readGalleryPreviewImage.mockImplementation(async (params: { variant?: string }) => {
      if (params.variant === 'right-dock') {
        return {
          dataUrl: 'data:image/webp;base64,SPOTLIGHT_DOCK',
          mimeType: 'image/webp',
          bytes: 2048,
          source: 'local-dist',
          variant: 'right-dock',
        };
      }
      if (params.variant === 'context') {
        return {
          dataUrl: 'data:image/webp;base64,FULL_CONTEXT',
          mimeType: 'image/webp',
          bytes: 4096,
          source: 'local-dist',
          variant: 'context',
        };
      }
      return null;
    });

    render(
      <GalleryQuickPreviewModal
        activeIndex={0}
        activeTemplate={DEFAULT_KITE_TEMPLATE}
        busyPackId={null}
        isOpen={true}
        items={[promptDeckItem]}
        onClose={vi.fn()}
        onSelectIndex={vi.fn()}
        onToggleMod={vi.fn()}
      />
    );

    const stage = screen.getByTestId('gallery-mod-preview-stage');
    const img = await within(stage).findByTestId('mod-real-preview-img');
    expect(img).toHaveAttribute('src', 'data:image/webp;base64,SPOTLIGHT_DOCK');
    expect(img).toHaveAttribute('data-preview-frame-mode', 'spotlight');

    const spotlightBtn = within(stage).getByTestId('mod-preview-frame-spotlight');
    const contextBtn = within(stage).getByTestId('mod-preview-frame-context');
    expect(spotlightBtn).toHaveAttribute('aria-pressed', 'true');
    expect(contextBtn).toHaveAttribute('aria-pressed', 'false');

    await user.click(contextBtn);
    await waitFor(() => {
      expect(within(stage).getByTestId('mod-real-preview-img')).toHaveAttribute(
        'src',
        'data:image/webp;base64,FULL_CONTEXT'
      );
    });
    expect(within(stage).getByTestId('mod-preview-frame-context')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(within(stage).getByTestId('mod-real-preview-img')).toHaveAttribute(
      'data-preview-frame-mode',
      'context'
    );

    // Switch to Compositor region tab (no real composer image mocked -> falls back to interactive composer view)
    const composerTab = within(stage).getByTestId('gallery-mod-region-composer');
    expect(composerTab).toHaveTextContent('Compositor');
    await user.click(composerTab);
    await waitFor(() => {
      expect(stage).toHaveTextContent('Compositor · Prompt Deck');
    });
  });

  it('renders project-roadmap real spotlight/context previews, region tabs, and interactive fallback cleanly', async () => {
    const user = userEvent.setup();
    const projectRoadmapItem: ModQuickPreviewItem = {
      kind: 'mod',
      id: 'project-roadmap',
      name: 'Project Roadmap',
      version: '1.0.0',
      description: 'Mapa maestro de módulos, límite WIP, progreso de ODDs y Memoria Base FTS5.',
      category: 'workflow',
      runtimeKind: 'declarative',
      iconName: 'layers',
      allowedRegions: ['right-dock', 'sidebar', 'status-bar'],
      allowedSlots: ['right-dock', 'bottom-drawer', 'sidebar.mod-dock', 'status-bar'],
      defaultRegion: 'right-dock',
      dataSlices: ['oddSpecs', 'tasks'],
      sizeLabel: '0 B extra',
      isOfficial: true,
      isInstalled: true,
      isEnabled: false,
      hasUpdate: false,
      previewImageUrl: 'https://templates.kitecode.dev/v1/previews/mods/project-roadmap.webp',
      previewImages: {
        default: 'https://templates.kitecode.dev/v1/previews/mods/project-roadmap.webp',
        sidebar: 'https://templates.kitecode.dev/v1/previews/mods/project-roadmap--sidebar.webp',
        'status-bar': 'https://templates.kitecode.dev/v1/previews/mods/project-roadmap--status-bar.webp',
        context: 'https://templates.kitecode.dev/v1/previews/mods/project-roadmap--context.webp',
      },
    };

    galleryPreviewMocks.readGalleryPreviewImage.mockImplementation(async (params: { variant?: string }) => {
      if (params.variant === 'right-dock') {
        return {
          dataUrl: 'data:image/webp;base64,ROADMAP_DOCK',
          mimeType: 'image/webp',
          bytes: 2048,
          source: 'cache',
          variant: 'right-dock',
        };
      }
      if (params.variant === 'context') {
        return {
          dataUrl: 'data:image/webp;base64,ROADMAP_CONTEXT',
          mimeType: 'image/webp',
          bytes: 4096,
          source: 'cache',
          variant: 'context',
        };
      }
      if (params.variant === 'sidebar') {
        return {
          dataUrl: 'data:image/webp;base64,ROADMAP_SIDEBAR',
          mimeType: 'image/webp',
          bytes: 1800,
          source: 'cache',
          variant: 'sidebar',
        };
      }
      return null;
    });

    render(
      <GalleryQuickPreviewModal
        activeIndex={0}
        activeTemplate={DEFAULT_KITE_TEMPLATE}
        busyPackId={null}
        isOpen={true}
        items={[projectRoadmapItem]}
        onClose={vi.fn()}
        onSelectIndex={vi.fn()}
        onToggleMod={vi.fn()}
      />
    );

    const stage = screen.getByTestId('gallery-mod-preview-stage');
    const img = await within(stage).findByTestId('mod-real-preview-img');
    expect(img).toHaveAttribute('src', 'data:image/webp;base64,ROADMAP_DOCK');
    expect(galleryPreviewMocks.readGalleryPreviewImage).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'mod',
        id: 'project-roadmap',
        variant: 'right-dock',
        previewUrl: 'https://templates.kitecode.dev/v1/previews/mods/project-roadmap.webp',
      })
    );

    await user.click(within(stage).getByTestId('mod-preview-frame-context'));
    await waitFor(() => {
      expect(within(stage).getByTestId('mod-real-preview-img')).toHaveAttribute(
        'src',
        'data:image/webp;base64,ROADMAP_CONTEXT'
      );
    });

    await user.click(within(stage).getByTestId('gallery-mod-region-sidebar'));
    await waitFor(() => {
      expect(within(stage).getByTestId('mod-real-preview-img')).toHaveAttribute(
        'src',
        'data:image/webp;base64,ROADMAP_SIDEBAR'
      );
    });

    // Switch to interactive view and verify project-roadmap Dock/StatusBar fallback content
    await user.click(within(stage).getByTestId('mod-preview-view-interactive'));
    expect(stage).toHaveTextContent('Roadmap · WIP 2/2 módulos');

    await user.click(within(stage).getByTestId('gallery-mod-region-right-dock'));
    expect(stage).toHaveTextContent('Context Engine & QA');

    await user.click(within(stage).getByTestId('gallery-mod-region-status-bar'));
    expect(stage).toHaveTextContent('Roadmap: 4/9 módulos · WIP 2/2');
  });

  it('switches GalleryQuickPreviewModal, stage, and inspector copy live between en and es', () => {
    resetAppLocaleForTests();
    render(
      <GalleryQuickPreviewModal
        activeIndex={0}
        activeTemplate={DEFAULT_KITE_TEMPLATE}
        busyPackId={null}
        isOpen={true}
        items={[SAMPLE_LAYOUT_ITEM]}
        onClose={vi.fn()}
        onInstallLayout={vi.fn()}
        onSelectIndex={vi.fn()}
      />
    );

    const modal = screen.getByTestId('gallery-quick-preview-modal');
    expect(modal).toHaveTextContent('Structural layout · 18 KB');
    expect(within(modal).getByTestId('layout-preview-mode-thread')).toHaveTextContent('Thread Mode');
    expect(within(modal).getByTestId('gallery-detail-inspector-layout')).toHaveTextContent('Security & scope');
    expect(within(modal).getByTestId('gallery-preview-action-download')).toHaveTextContent('Download');

    act(() => {
      setAppLocale('es');
    });

    expect(modal).toHaveTextContent('Layout estructural · 18 KB');
    expect(within(modal).getByTestId('layout-preview-mode-thread')).toHaveTextContent('Modo Thread');
    expect(within(modal).getByTestId('gallery-detail-inspector-layout')).toHaveTextContent('Seguridad y alcance');
    expect(within(modal).getByTestId('gallery-preview-action-download')).toHaveTextContent('Descargar');
  });
});
