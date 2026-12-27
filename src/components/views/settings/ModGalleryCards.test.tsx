import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import {
  CatalogModCard,
  InstalledModCard,
  ModInventoryWarningsBanner,
  ModsPillarView,
  SideloadModControl,
} from './ModGalleryCards';
import { ModGlyph } from './modGalleryMeta';
import {
  DefaultTemplateCard,
  InstalledTemplateCard,
  MarketplaceTemplateCard,
} from './TemplateMarketplaceCards';
import { buildGalleryQuickPreviewItems } from './buildGalleryQuickPreviewItems';
import { clearGalleryPreviewImageCacheForTests } from './useGalleryPreviewImage';
import { registerInstalledMod, resetModRegistryForTests } from '../../../lib/mods/modRegistry';
import {
  registerModRendererComponent,
  resetModRendererRegistryForTests,
} from '../../../lib/mods/modRendererRegistry';
import {
  getModAssignedRegions,
  getModConfig,
  getModScope,
  isModEnabled,
  resetRegionModsState,
} from '../../../lib/mods/modRuntime';
import type { KiteModManifest, RegisteredModEntry } from '../../../lib/mods/modTypes';
import type { ModCatalogEntryDto } from '../../../lib/ipc/modCatalog';
import type { InstalledTemplateDto, TemplateCatalogEntryDto } from '../../../lib/ipc/templateCatalog';

const ipcMocks = vi.hoisted(() => ({
  readModState: vi.fn(),
  writeModState: vi.fn(),
  sideloadLocalModPack: vi.fn(),
  listInstalledModsWithWarnings: vi.fn(),
  readGalleryPreviewImage: vi.fn(),
}));

vi.mock('../../../lib/ipc/modCatalog', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc/modCatalog')>(
    '../../../lib/ipc/modCatalog'
  );
  return { ...actual, ...ipcMocks };
});

vi.mock('../../../lib/ipc/galleryPreviews', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc/galleryPreviews')>(
    '../../../lib/ipc/galleryPreviews'
  );
  return {
    ...actual,
    readGalleryPreviewImage: ipcMocks.readGalleryPreviewImage,
  };
});

const CONFIGURABLE_MOD_MANIFEST: KiteModManifest = {
  schemaVersion: 2,
  id: 'git-worktree-pulse',
  name: 'Git Worktree Pulse',
  version: '2.0.0',
  description: 'Branch, ahead/behind, and top modified files across regions.',
  author: 'Kite Code',
  minKiteVersion: '0.1.0',
  category: 'telemetry',
  runtimeKind: 'declarative',
  tags: ['git', 'worktree'],
  iconName: 'folder-git',
  allowedRegions: ['right-dock', 'sidebar', 'status-bar'],
  defaultRegion: 'sidebar',
  allowedSlots: [
    'right-dock', 'bottom-drawer', 'sidebar', 'status-bar',
    'workspace-row.badge', 'composer.toolbar',
  ],
  defaultSlots: ['sidebar'],
  dataSources: ['diffs'],
  dataSlices: ['git', 'oddSpecs', 'asks', 'ports'],
  widgets: [{ id: 'git-status', kind: 'metric-row', label: 'Cambios', dataKey: 'workspace.changedCount' }],
  configSchema: [
    { key: 'showWorktrees', label: 'Mostrar worktrees', kind: 'boolean', defaultValue: true },
    {
      key: 'density', label: 'Densidad', kind: 'enum', defaultValue: 'compact',
      options: [{ value: 'compact', label: 'Compacta' }, { value: 'detailed', label: 'Detallada' }],
    },
    { key: 'maxFiles', label: 'Máx. archivos', kind: 'number', defaultValue: 4, min: 1, max: 8 },
    { key: 'branchPrefix', label: 'Prefijo de rama', kind: 'string', defaultValue: 'feat/', maxLength: 32 },
  ],
};

const CATALOG_V2_ENTRY: ModCatalogEntryDto = {
  id: 'quality-gate-pulse',
  name: 'Quality Gate Pulse',
  version: '2.0.0',
  description: 'Estado del quality gate y fallo rápido al compositor.',
  author: 'Kite Code',
  minKiteVersion: '0.1.0',
  category: 'workflow',
  runtimeKind: 'declarative',
  iconName: 'activity',
  allowedRegions: ['sidebar', 'status-bar'],
  defaultRegion: 'sidebar',
  allowedSlots: ['sidebar.mod-dock', 'workspace-row.badge', 'status-bar', 'composer.toolbar', 'command-palette.commands'],
  defaultSlots: ['sidebar.mod-dock'],
  dataSources: ['tasks'],
  dataSlices: ['oddSpecs', 'asks', 'ports', 'session'],
  tags: ['qa'],
  packKind: 'manifest',
  downloadUrl: 'https://templates.kitecode.dev/v2/mods/quality-gate-pulse.json',
  downloadSizeBytes: 3072,
  sha256: 'c'.repeat(64),
  installed: false,
  installedVersion: null,
  updateAvailable: false,
};

describe('ModGalleryCards v2', () => {
  beforeEach(() => {
    localStorage.clear();
    resetAppLocaleForTests('es');
    resetModRegistryForTests();
    resetModRendererRegistryForTests();
    resetRegionModsState();
    clearGalleryPreviewImageCacheForTests();
    vi.clearAllMocks();
    ipcMocks.readModState.mockResolvedValue({ modId: 'git-worktree-pulse', workspaceId: null, values: {}, updatedAtMs: 0 });
    ipcMocks.writeModState.mockImplementation(async (modId, values, workspaceId) => ({
      modId, workspaceId: workspaceId ?? null, values, updatedAtMs: Date.now(),
    }));
    ipcMocks.listInstalledModsWithWarnings.mockResolvedValue({ mods: [], warnings: [] });
    ipcMocks.readGalleryPreviewImage.mockResolvedValue(null);
  });

  afterEach(() => {
    cleanup();
    resetAppLocaleForTests();
  });

  it('toggles multiple regions independently without force-enabling a disabled mod and displays Dock hint', async () => {
    const user = userEvent.setup();
    registerInstalledMod(CONFIGURABLE_MOD_MANIFEST);
    const entry: RegisteredModEntry = { manifest: CONFIGURABLE_MOD_MANIFEST, origin: 'installed' };

    render(<InstalledModCard entry={entry} hasUpdate={false} isBusy={false} isEnabled={false} onToggle={vi.fn()} />);

    const card = screen.getByTestId('mod-card-git-worktree-pulse');
    expect(screen.getByTestId('mod-dock-hint-git-worktree-pulse')).toHaveTextContent(/Nueva pestaña/i);

    const drawerBtn = within(card).getByRole('button', { name: 'Drawer inferior' });
    const statusBtn = within(card).getByRole('button', { name: 'Barra de estado' });
    const composerSlotBtn = within(card).getByRole('button', { name: 'Barra del compositor' });

    await user.click(statusBtn);
    await user.click(drawerBtn);
    await user.click(composerSlotBtn);

    expect(isModEnabled('git-worktree-pulse')).toBe(false);
    expect(getModAssignedRegions('git-worktree-pulse')).toEqual(
      expect.arrayContaining(['sidebar', 'status-bar', 'bottom-drawer', 'composer.toolbar'])
    );
    expect(statusBtn).toHaveAttribute('aria-pressed', 'true');
    expect(drawerBtn).toHaveAttribute('aria-pressed', 'true');
    expect(composerSlotBtn).toHaveAttribute('aria-pressed', 'true');
  });

  it('renders collapsible ModConfigForm (boolean, enum, number, string, Global|Workspace) synced to setModConfigValue and writeModState', async () => {
    const user = userEvent.setup();
    registerInstalledMod(CONFIGURABLE_MOD_MANIFEST);
    const entry: RegisteredModEntry = { manifest: CONFIGURABLE_MOD_MANIFEST, origin: 'installed' };

    render(
      <InstalledModCard entry={entry} hasUpdate={false} isBusy={false} isEnabled={true} onToggle={vi.fn()} workspaceId="ws-alpha" />
    );

    expect(screen.queryByTestId('mod-config-form-git-worktree-pulse')).toBeNull();
    await user.click(screen.getByTestId('mod-config-toggle-git-worktree-pulse'));

    const form = await screen.findByTestId('mod-config-form-git-worktree-pulse');
    expect(form.querySelector('select')).toBeNull();
    await waitFor(() => expect(ipcMocks.readModState).toHaveBeenCalledWith('git-worktree-pulse', null));

    const worktreesSwitch = within(form).getByRole('switch', { name: 'Mostrar worktrees' });
    await user.click(worktreesSwitch);
    expect(getModConfig('git-worktree-pulse').showWorktrees).toBe(false);
    await waitFor(() =>
      expect(ipcMocks.writeModState).toHaveBeenCalledWith('git-worktree-pulse', expect.objectContaining({ showWorktrees: false }), null)
    );

    await user.click(within(form).getByRole('button', { name: 'Detallada' }));
    expect(getModConfig('git-worktree-pulse').density).toBe('detailed');

    await user.click(within(form).getByRole('button', { name: 'Workspace' }));
    expect(getModScope('git-worktree-pulse')).toBe('workspace');

    fireEvent.change(within(form).getByLabelText('Máx. archivos'), { target: { value: '6' } });
    expect(getModConfig('git-worktree-pulse', CONFIGURABLE_MOD_MANIFEST, 'ws-alpha').maxFiles).toBe(6);
    await waitFor(() =>
      expect(ipcMocks.writeModState).toHaveBeenCalledWith('git-worktree-pulse', expect.objectContaining({ maxFiles: 6 }), 'ws-alpha')
    );

    fireEvent.change(within(form).getByLabelText('Prefijo de rama'), { target: { value: 'fix/' } });
    expect(getModConfig('git-worktree-pulse', CONFIGURABLE_MOD_MANIFEST, 'ws-alpha').branchPrefix).toBe('fix/');
  });

  it('renders Spanish labels for v2 extension slots, runtime badges, and live preview on CatalogModCard', async () => {
    const user = userEvent.setup();
    render(<CatalogModCard entry={CATALOG_V2_ENTRY} isBusy={false} isEnabled={false} onInstall={vi.fn()} onToggle={vi.fn()} />);

    const card = screen.getByTestId('mod-card-quality-gate-pulse');
    expect(card).toHaveTextContent('Barra del compositor');
    expect(card).toHaveTextContent('Paleta de comandos');
    expect(card).toHaveTextContent('Specs ODD');
    expect(card).toHaveTextContent('Aprobaciones');

    const preview = within(card).getByTestId('mod-preview-mini-quality-gate-pulse');
    expect(preview).toHaveAttribute('data-preview-region', 'sidebar');
    await user.click(within(preview).getByRole('tab', { name: 'Estado' }));
    expect(preview).toHaveAttribute('data-preview-region', 'status-bar');
  });

  it('mounts ModPreviewMini on InstalledModCard without colliding with region toggle buttons and uses Spanish runtime labels', async () => {
    const user = userEvent.setup();
    const mcpManifest: KiteModManifest = {
      ...CONFIGURABLE_MOD_MANIFEST,
      id: 'mcp-inspector',
      name: 'Inspector MCP',
      runtimeKind: 'sandboxed-mcp',
      sandboxRef: { mcpServerName: 'demo-mcp', mcpToolName: 'inspect' },
      widgets: [],
    };
    const entry: RegisteredModEntry = { manifest: mcpManifest, origin: 'installed' };
    render(<InstalledModCard entry={entry} hasUpdate={false} isBusy={false} isEnabled={false} onToggle={vi.fn()} />);

    const card = screen.getByTestId('mod-card-mcp-inspector');
    expect(card).toHaveTextContent('MCP aislado');
    const preview = within(card).getByTestId('mod-preview-mini-mcp-inspector');
    await user.click(within(preview).getByRole('tab', { name: 'Dock' }));
    expect(preview).toHaveAttribute('data-preview-region', 'right-dock');
  });

  it('sideloads local mod pack via SideloadModControl and surfaces broken-pack warnings via ModInventoryWarningsBanner', async () => {
    const user = userEvent.setup();
    const onSideloaded = vi.fn();
    ipcMocks.sideloadLocalModPack.mockResolvedValueOnce({
      id: 'local-custom-mod', name: 'Local Custom Mod', version: '1.2.0', description: 'Loaded from disk',
      category: 'workflow', runtimeKind: 'declarative', iconName: 'puzzle',
      allowedRegions: ['right-dock'], defaultRegion: 'right-dock', dataSources: ['workspace'],
      tags: ['local'], diskSizeBytes: 1024, sha256: 'd'.repeat(64), installedAtMs: 1700000000,
    });
    ipcMocks.listInstalledModsWithWarnings.mockResolvedValueOnce({
      mods: [],
      warnings: [{ dirName: 'broken-mod', reason: 'Invalid JSON manifest' }],
    });

    render(<><SideloadModControl onSideloaded={onSideloaded} /><ModInventoryWarningsBanner autoLoad={true} /></>);

    const banner = await screen.findByTestId('mod-inventory-warnings-banner');
    expect(banner).toHaveTextContent('broken-mod');
    expect(banner).toHaveTextContent('Invalid JSON manifest');

    await user.type(screen.getByLabelText(/Ruta de carpeta de mod local/i), 'C:/mods/local-custom-mod');
    await user.click(screen.getByRole('button', { name: /Cargar mod local/i }));

    await waitFor(() => {
      expect(ipcMocks.sideloadLocalModPack).toHaveBeenCalledWith('C:/mods/local-custom-mod');
      expect(onSideloaded).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId('mod-sideload-status')).toHaveTextContent('Local Custom Mod');
  });

  it('renders all primary and extension slots in one uniform wrapped chip row and labels registered interactive renderers as Interactivo', () => {
    const DummyRenderer = () => null;
    registerModRendererComponent('kite-verse', DummyRenderer, { interactiveInDock: true });

    const singlePrimaryManifest: KiteModManifest = {
      ...CONFIGURABLE_MOD_MANIFEST,
      id: 'kite-verse',
      name: 'KiteVerse (Showcase)',
      allowedRegions: ['right-dock'],
      defaultRegion: 'right-dock',
      allowedSlots: ['right-dock', 'sidebar.mod-dock', 'composer.toolbar'],
      defaultSlots: ['right-dock'],
    };

    const entry: RegisteredModEntry = { manifest: singlePrimaryManifest, origin: 'installed' };
    render(
      <>
        <InstalledModCard entry={entry} hasUpdate={false} isBusy={false} isEnabled={false} onToggle={vi.fn()} />
        <CatalogModCard
          entry={{ ...CATALOG_V2_ENTRY, id: 'kite-verse', name: 'KiteVerse (Showcase)' }}
          isBusy={false}
          isEnabled={false}
          onInstall={vi.fn()}
          onToggle={vi.fn()}
        />
        <CatalogModCard
          entry={CATALOG_V2_ENTRY}
          isBusy={false}
          isEnabled={false}
          onInstall={vi.fn()}
          onToggle={vi.fn()}
        />
      </>
    );

    const installedSlots = screen.getByTestId('mod-slots-kite-verse');
    const slotButtons = within(installedSlots).getAllByRole('button');
    expect(slotButtons).toHaveLength(3);
    for (const btn of slotButtons) {
      expect(btn.className).toBe('mod-card__slot-pill');
    }
    expect(installedSlots.closest('article')?.querySelector('.mod-card__region-pills')).toBeNull();
    expect(installedSlots.closest('article')?.querySelector('.mod-card__region-btn')).toBeNull();

    // Interactive renderer mods display "Interactivo" on both installed and catalog cards
    const kiteVerseCards = screen.getAllByTestId('mod-card-kite-verse');
    expect(kiteVerseCards).toHaveLength(2);
    for (const card of kiteVerseCards) {
      expect(card).toHaveTextContent('Interactivo');
      expect(card).not.toHaveTextContent('Declarativo');
    }

    // Pure declarative mod without registered renderer stays "Declarativo"
    expect(screen.getByTestId('mod-card-quality-gate-pulse')).toHaveTextContent('Declarativo');
  });

  it('renders real screenshot thumbnails on CatalogModCard and InstalledModCard, falls back when null, and triggers click-to-expand', async () => {
    const user = userEvent.setup();
    const onCatalogExpand = vi.fn();
    const onInstalledExpand = vi.fn();

    ipcMocks.readGalleryPreviewImage.mockImplementation(
      async ({ kind, id }: { kind: string; id: string }) => {
        if (kind === 'mod' && id === 'quality-gate-pulse') {
          return {
            dataUrl: 'data:image/webp;base64,MODCATALOGIMG',
            mimeType: 'image/webp',
            bytes: 1400,
            source: 'local-dist',
            variant: 'sidebar',
          };
        }
        return null;
      }
    );

    const installedEntry: RegisteredModEntry = {
      manifest: {
        ...CONFIGURABLE_MOD_MANIFEST,
        previewImageUrl: 'previews/mods/git-worktree-pulse.webp',
        previewImages: { sidebar: 'previews/mods/git-worktree-pulse-sidebar.webp' },
      },
      origin: 'installed',
    };

    render(
      <>
        <CatalogModCard
          entry={{
            ...CATALOG_V2_ENTRY,
            previewImageUrl: 'previews/mods/quality-gate-pulse.webp',
            previewImages: { sidebar: 'previews/mods/quality-gate-pulse-sidebar.webp' },
          }}
          isBusy={false}
          isEnabled={false}
          onInstall={vi.fn()}
          onQuickPreview={onCatalogExpand}
          onToggle={vi.fn()}
        />
        <InstalledModCard
          entry={installedEntry}
          hasUpdate={false}
          isBusy={false}
          isEnabled={true}
          onQuickPreview={onInstalledExpand}
          onToggle={vi.fn()}
        />
      </>
    );

    // Catalog card renders real <img> and expands on click
    const catalogCard = screen.getByTestId('mod-card-quality-gate-pulse');
    const catalogImg = await within(catalogCard).findByTestId('mod-preview-img-quality-gate-pulse');
    expect(catalogImg).toHaveAttribute('src', 'data:image/webp;base64,MODCATALOGIMG');
    expect(catalogCard).toHaveTextContent('Ampliar');
    await user.click(catalogImg);
    expect(onCatalogExpand).toHaveBeenCalledTimes(1);

    // Installed card falls back cleanly to schematic preview (zero broken <img>) and expands on click
    const installedCard = screen.getByTestId('mod-card-git-worktree-pulse');
    await waitFor(() => {
      expect(ipcMocks.readGalleryPreviewImage).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'mod',
          id: 'git-worktree-pulse',
          variant: 'sidebar',
          previewUrl: 'previews/mods/git-worktree-pulse-sidebar.webp',
        })
      );
    });
    expect(within(installedCard).queryByTestId('mod-preview-img-git-worktree-pulse')).toBeNull();
    expect(installedCard.querySelector('img')).toBeNull();
    await user.click(
      within(installedCard).getByRole('button', { name: /Abrir vista rápida de Git Worktree Pulse/i })
    );
    expect(onInstalledExpand).toHaveBeenCalledTimes(1);
  });

  it('renders real layout screenshot thumbnails on Default/Installed/Catalog cards with Ampliar pill, click-to-expand, and wireframe fallback', async () => {
    const user = userEvent.setup();
    const onDefaultExpand = vi.fn();
    const onInstalledExpand = vi.fn();
    const onCatalogExpand = vi.fn();

    ipcMocks.readGalleryPreviewImage.mockImplementation(
      async ({ kind, id }: { kind: string; id: string }) => {
        if (kind === 'layout' && id === 'default') {
          return {
            dataUrl: 'data:image/webp;base64,DEFAULTLAYOUT',
            mimeType: 'image/webp',
            bytes: 2048,
            source: 'local-dist',
            variant: 'default',
          };
        }
        if (kind === 'layout' && id === 'mission-control') {
          return {
            dataUrl: 'data:image/webp;base64,MISSIONLAYOUT',
            mimeType: 'image/webp',
            bytes: 2400,
            source: 'local-dist',
            variant: 'default',
          };
        }
        return null;
      }
    );

    const installedPack: InstalledTemplateDto = {
      id: 'mission-control',
      name: 'Mission Control',
      version: '2.0.0',
      description: 'Command center layout.',
      tags: ['command'],
      diskSizeBytes: 12000,
      installedAt: 1700000000,
      previewWireframe: { stagePreset: 'command-center', sidebarVariant: 'compact-rail' },
      swatches: ['#090d14', '#111927', '#38bdf8', '#f1f5f9'],
      previewImageUrl: 'previews/layouts/mission-control.webp',
      previewImages: { default: 'previews/layouts/mission-control.webp', code: 'previews/layouts/mission-control-code.webp' },
    };

    const catalogEntry: TemplateCatalogEntryDto = {
      id: 'focus-studio',
      name: 'Focus Studio',
      version: '2.0.0',
      description: 'Editorial focused layout.',
      tags: ['focus'],
      packKind: 'zip',
      downloadUrl: 'https://templates.kitecode.dev/v2/packs/focus-studio.zip',
      downloadSizeBytes: 14000,
      sha256: 'e'.repeat(64),
      previewImageUrl: 'previews/layouts/focus-studio.webp',
      previewImages: { default: 'previews/layouts/focus-studio.webp' },
      wireframe: { readingMeasure: 'focused', sidebarMode: 'icon-rail' },
      swatches: ['#090d14', '#111927', '#38bdf8', '#f1f5f9'],
      installed: false,
      installedVersion: null,
      updateAvailable: false,
    };

    render(
      <>
        <DefaultTemplateCard
          busy={false}
          isActive={true}
          onApply={vi.fn()}
          onImageError={vi.fn()}
          onQuickPreview={onDefaultExpand}
        />
        <InstalledTemplateCard
          hasUpdate={false}
          imageFailed={false}
          isActive={false}
          isBusy={false}
          onApply={vi.fn()}
          onChangeOptIns={vi.fn()}
          onImageError={vi.fn()}
          onPreview={vi.fn()}
          onQuickPreview={onInstalledExpand}
          onUninstall={vi.fn()}
          onUpdate={vi.fn()}
          optIns={{ applyRecommendedMods: false, applyThemeDefaults: false }}
          pack={installedPack}
        />
        <MarketplaceTemplateCard
          entry={catalogEntry}
          imageFailed={false}
          isActive={false}
          isBusy={false}
          offline={false}
          onApply={vi.fn()}
          onChangeOptIns={vi.fn()}
          onImageError={vi.fn()}
          onInstall={vi.fn()}
          onPreview={vi.fn()}
          onQuickPreview={onCatalogExpand}
          optIns={{ applyRecommendedMods: false, applyThemeDefaults: false }}
        />
      </>
    );

    const defaultCard = screen.getByTestId('template-installed-card-default');
    const defaultImg = await within(defaultCard).findByTestId('layout-preview-img-default');
    expect(defaultImg).toHaveAttribute('src', 'data:image/webp;base64,DEFAULTLAYOUT');
    expect(defaultImg).toHaveAttribute('alt', 'Vista previa real de Default (Integrado)');
    expect(defaultCard).toHaveTextContent('Ampliar');
    await user.click(defaultImg);
    expect(onDefaultExpand).toHaveBeenCalledTimes(1);

    const installedCard = screen.getByTestId('template-installed-card-mission-control');
    const installedImg = await within(installedCard).findByTestId('layout-preview-img-mission-control');
    expect(installedImg).toHaveAttribute('src', 'data:image/webp;base64,MISSIONLAYOUT');
    await user.click(installedImg);
    expect(onInstalledExpand).toHaveBeenCalledTimes(1);

    // Fallback: focus-studio returned null -> renders schematic wireframe, zero broken <img>
    const catalogCard = screen.getByTestId('template-marketplace-card-focus-studio');
    await waitFor(() => {
      expect(ipcMocks.readGalleryPreviewImage).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'layout',
          id: 'focus-studio',
          variant: 'default',
          previewUrl: 'previews/layouts/focus-studio.webp',
        })
      );
    });
    expect(catalogCard.querySelector('img')).toBeNull();
    expect(within(catalogCard).getByTestId('template-wireframe-focus-studio')).toBeInTheDocument();
    await user.click(
      within(catalogCard).getByRole('button', { name: /Abrir vista rápida de Focus Studio/i })
    );
    expect(onCatalogExpand).toHaveBeenCalledTimes(1);

    // buildGalleryQuickPreviewItems forwards previewImageUrl & previewImages for layouts & mods
    const layoutPreviewItems = buildGalleryQuickPreviewItems({
      quickPreview: {
        source: 'layouts-installed',
        orderedIds: ['default', 'mission-control'],
        activeId: 'mission-control',
      },
      installedLayouts: [installedPack],
      manifestById: new Map(),
      isLayoutActiveForScope: () => false,
      layoutCatalogById: new Map([[catalogEntry.id, catalogEntry]]),
      layoutCatalog: null,
      availableMods: [],
      installedModSizeById: new Map(),
      isModEnabled: () => false,
      modCatalogById: new Map(),
    });
    expect(layoutPreviewItems[1]).toMatchObject({
      kind: 'layout',
      id: 'mission-control',
      previewImageUrl: 'previews/layouts/mission-control.webp',
      previewImages: {
        default: 'previews/layouts/mission-control.webp',
        code: 'previews/layouts/mission-control-code.webp',
      },
    });

    const modPreviewItems = buildGalleryQuickPreviewItems({
      quickPreview: {
        source: 'mods-catalog',
        orderedIds: ['quality-gate-pulse'],
        activeId: 'quality-gate-pulse',
      },
      installedLayouts: [],
      manifestById: new Map(),
      isLayoutActiveForScope: () => false,
      layoutCatalogById: new Map(),
      layoutCatalog: null,
      availableMods: [],
      installedModSizeById: new Map(),
      isModEnabled: () => false,
      modCatalogById: new Map([
        [
          CATALOG_V2_ENTRY.id,
          {
            ...CATALOG_V2_ENTRY,
            previewImageUrl: 'previews/mods/quality-gate-pulse.webp',
            previewImages: { sidebar: 'previews/mods/quality-gate-pulse-sidebar.webp' },
          },
        ],
      ]),
    });
    expect(modPreviewItems[0]).toMatchObject({
      kind: 'mod',
      id: 'quality-gate-pulse',
      previewImageUrl: 'previews/mods/quality-gate-pulse.webp',
      previewImages: { sidebar: 'previews/mods/quality-gate-pulse-sidebar.webp' },
    });
  });

  it('switches InstalledModCard, CatalogModCard, and DefaultTemplateCard labels live between en and es', () => {
    resetAppLocaleForTests();
    registerInstalledMod(CONFIGURABLE_MOD_MANIFEST);
    const entry: RegisteredModEntry = { manifest: CONFIGURABLE_MOD_MANIFEST, origin: 'installed' };

    render(
      <>
        <InstalledModCard entry={entry} hasUpdate={false} isBusy={false} isEnabled={false} onToggle={vi.fn()} />
        <CatalogModCard entry={CATALOG_V2_ENTRY} isBusy={false} isEnabled={false} onInstall={vi.fn()} onToggle={vi.fn()} />
        <DefaultTemplateCard busy={false} isActive={true} onApply={vi.fn()} onImageError={vi.fn()} />
      </>
    );

    const installedCard = screen.getByTestId('mod-card-git-worktree-pulse');
    expect(installedCard).toHaveTextContent('Active projections');
    expect(installedCard).toHaveTextContent('Disabled');
    expect(screen.getByTestId('mod-card-quality-gate-pulse')).toHaveTextContent('Install & enable');
    expect(screen.getByTestId('template-installed-card-default')).toHaveTextContent('Default (Built-in)');

    act(() => {
      setAppLocale('es');
    });

    expect(installedCard).toHaveTextContent('Proyecciones activas');
    expect(installedCard).toHaveTextContent('Desactivado');
    expect(screen.getByTestId('mod-card-quality-gate-pulse')).toHaveTextContent('Instalar y activar');
    expect(screen.getByTestId('template-installed-card-default')).toHaveTextContent('Default (Integrado)');
  });

  it('renders distinct ModGlyph icons for v3 mod IDs, truthful Status bar pill labels, and externalFilters sections', () => {
    const { container: glyphContainer } = render(
      <>
        <span data-testid="glyph-gw"><ModGlyph iconName="folder-git" modId="git-workbench" /></span>
        <span data-testid="glyph-pb"><ModGlyph iconName="layers" modId="plan-blueprint-map" /></span>
        <span data-testid="glyph-di"><ModGlyph iconName="list-todo" modId="decisions-inbox" /></span>
      </>
    );
    const svgs = glyphContainer.querySelectorAll('svg');
    expect(svgs).toHaveLength(3);
    const paths = Array.from(svgs).map((svg) => svg.innerHTML);
    expect(new Set(paths).size).toBe(3);

    const statusPillManifest: KiteModManifest = {
      ...CONFIGURABLE_MOD_MANIFEST,
      id: 'git-workbench',
      name: 'Git Graph & PR Workbench',
      allowedSlots: ['right-dock', 'status-bar', 'titlebar.pill'],
      defaultSlots: ['right-dock'],
    };
    const installedEntry: RegisteredModEntry = { manifest: statusPillManifest, origin: 'installed' };
    const builtInEntry: RegisteredModEntry = {
      manifest: { ...CONFIGURABLE_MOD_MANIFEST, id: 'odd-tracker', name: 'ODD Tracker', category: 'navigation' },
      origin: 'built-in',
    };

    const { rerender } = render(
      <ModsPillarView
        availableMods={[installedEntry, builtInEntry]}
        busyPackId={null}
        externalFilters={{ query: '', regionFilter: 'all', categoryFilter: 'all', onReset: vi.fn() }}
        getModRegion={() => 'right-dock'}
        installedModSizeById={new Map()}
        installedModsLoading={false}
        isModEnabled={() => false}
        modCatalog={null}
        modCatalogById={new Map()}
        modCatalogLoading={false}
        onInstallMod={vi.fn()}
        onSelectRegion={vi.fn()}
        onSideloaded={vi.fn()}
        onToggleMod={vi.fn()}
        onUninstallMod={vi.fn()}
        subTab="installed"
        workspaceId={null}
      />
    );

    // externalFilters hides duplicate toolbar and splits Installed Mods vs Built-in Panels
    expect(screen.queryByTestId('mod-gallery-toolbar')).toBeNull();
    expect(screen.getByTestId('mods-installed-packs-section')).toBeInTheDocument();
    expect(screen.getByTestId('mods-builtin-panels-section')).toBeInTheDocument();

    // ES truthful label (no ghost Barra superior / TitleBar)
    const gwCard = screen.getByTestId('mod-card-git-workbench');
    expect(within(gwCard).getByTestId('mod-slots-git-workbench')).toHaveTextContent('Píldora');
    expect(gwCard.textContent).not.toMatch(/TitleBar|Barra superior/i);

    act(() => {
      setAppLocale('en');
    });
    rerender(
      <ModsPillarView
        availableMods={[installedEntry, builtInEntry]}
        busyPackId={null}
        externalFilters={{ query: '', regionFilter: 'all', categoryFilter: 'all', onReset: vi.fn() }}
        getModRegion={() => 'right-dock'}
        installedModSizeById={new Map()}
        installedModsLoading={false}
        isModEnabled={() => false}
        modCatalog={null}
        modCatalogById={new Map()}
        modCatalogLoading={false}
        onInstallMod={vi.fn()}
        onSelectRegion={vi.fn()}
        onSideloaded={vi.fn()}
        onToggleMod={vi.fn()}
        onUninstallMod={vi.fn()}
        subTab="installed"
        workspaceId={null}
      />
    );
    expect(within(screen.getByTestId('mod-card-git-workbench')).getByTestId('mod-slots-git-workbench')).toHaveTextContent('Status Pill');
    expect(screen.getByTestId('mod-card-git-workbench').textContent).not.toMatch(/TitleBar/i);
  });
});
