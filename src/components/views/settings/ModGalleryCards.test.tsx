import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  CatalogModCard,
  InstalledModCard,
  ModInventoryWarningsBanner,
  SideloadModControl,
} from './ModGalleryCards';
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

const ipcMocks = vi.hoisted(() => ({
  readModState: vi.fn(),
  writeModState: vi.fn(),
  sideloadLocalModPack: vi.fn(),
  listInstalledModsWithWarnings: vi.fn(),
}));

vi.mock('../../../lib/ipc/modCatalog', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc/modCatalog')>(
    '../../../lib/ipc/modCatalog'
  );
  return { ...actual, ...ipcMocks };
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
    resetModRegistryForTests();
    resetModRendererRegistryForTests();
    resetRegionModsState();
    vi.clearAllMocks();
    ipcMocks.readModState.mockResolvedValue({ modId: 'git-worktree-pulse', workspaceId: null, values: {}, updatedAtMs: 0 });
    ipcMocks.writeModState.mockImplementation(async (modId, values, workspaceId) => ({
      modId, workspaceId: workspaceId ?? null, values, updatedAtMs: Date.now(),
    }));
    ipcMocks.listInstalledModsWithWarnings.mockResolvedValue({ mods: [], warnings: [] });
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
});
