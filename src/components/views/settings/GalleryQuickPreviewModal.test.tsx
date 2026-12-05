import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
    resetTemplateRuntimeForTests();
    resetLayoutPreferencesForTests();
    resetModRegistryForTests();
    resetRegionModsState();
    vi.clearAllMocks();
    templateIpcMocks.listInstalledTemplates.mockResolvedValue([]);
    templateIpcMocks.setActiveTemplateId.mockImplementation(async (id: string) => id);
    modIpcMocks.listInstalledMods.mockResolvedValue([]);
    modIpcMocks.listInstalledModsWithWarnings.mockResolvedValue({ mods: [], warnings: [] });
    modIpcMocks.hydrateInstalledModsIntoRegistry.mockResolvedValue([]);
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
});
