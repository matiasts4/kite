import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import { TemplateMarketplaceSection } from './TemplateMarketplaceSection';
import {
  getLayoutOptions,
  getLayoutScopeBindings,
  resetLayoutPreferencesForTests,
  resetTemplateRuntimeForTests,
} from '../../../lib/templates/templateRuntime';
import {
  DEFAULT_THEME_CUSTOMIZATIONS,
  readThemeCustomizations,
} from '../../../lib/themeCustomizations';
import {
  getRegisteredModById,
  resetModRegistryForTests,
} from '../../../lib/mods/modRegistry';
import { isModEnabled, resetRegionModsState } from '../../../lib/mods/modRuntime';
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
import type { KiteModManifest } from '../../../lib/mods/modTypes';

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
  return {
    ...actual,
    listTemplateCatalog: templateIpcMocks.listTemplateCatalog,
    listInstalledTemplates: templateIpcMocks.listInstalledTemplates,
    installTemplatePack: templateIpcMocks.installTemplatePack,
    uninstallTemplatePack: templateIpcMocks.uninstallTemplatePack,
    loadInstalledTemplateForRuntime: templateIpcMocks.loadInstalledTemplateForRuntime,
    setActiveTemplateId: templateIpcMocks.setActiveTemplateId,
  };
});

vi.mock('../../../lib/ipc/modCatalog', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc/modCatalog')>(
    '../../../lib/ipc/modCatalog'
  );
  return {
    ...actual,
    listModCatalog: modIpcMocks.listModCatalog,
    listInstalledMods: modIpcMocks.listInstalledMods,
    listInstalledModsWithWarnings: modIpcMocks.listInstalledModsWithWarnings,
    sideloadLocalModPack: modIpcMocks.sideloadLocalModPack,
    installModPack: modIpcMocks.installModPack,
    uninstallModPack: modIpcMocks.uninstallModPack,
    loadInstalledModForRuntime: modIpcMocks.loadInstalledModForRuntime,
    hydrateInstalledModsIntoRegistry: modIpcMocks.hydrateInstalledModsIntoRegistry,
  };
});

const SAMPLE_INSTALLED_LAYOUT: InstalledTemplateDto = {
  id: 'mission-control',
  name: 'Mission Control',
  version: '1.0.0',
  description: 'Layout de comando con rail compacto y telemetría.',
  author: 'Kite Code',
  tags: ['command-center', 'compact-rail'],
  diskSizeBytes: 24576,
  installedAt: 1700000000,
  previewWireframe: {
    sidebarPosition: 'left',
    dockPosition: 'right',
    surfaceStyle: 'flush-ide',
    stagePreset: 'command-center',
    sidebarVariant: 'compact-rail',
    statusBar: 'visible',
    dockRatioPct: 32,
    recommendedMods: ['agent-pulse', 'focus-hud'],
    accent: '#38bdf8',
    surface: '#090d14',
    ink: '#f1f5f9',
    muted: '#94a3b8',
  },
  swatches: ['#090d14', '#111927', '#38bdf8', '#f1f5f9'],
  previewImageUrl: null,
  previewImageAsset: null,
};

const SAMPLE_LAYOUT_MANIFEST: KiteTemplateManifest = {
  schemaVersion: 1,
  id: 'mission-control',
  name: 'Mission Control',
  version: '1.0.0',
  description: 'Layout de comando con rail compacto y telemetría.',
  author: 'Kite Code',
  minKiteVersion: '0.1.0',
  preview: {
    wireframe: 'flush-columns',
    swatches: ['#090d14', '#111927', '#38bdf8', '#f1f5f9'],
  },
  shapes: {
    profile: 'sharp',
    borderStyle: 'crisp',
  },
  density: 'compact',
  surfaceStyle: 'flush-ide',
  tabStyle: 'underline',
  iconProfile: 'bold-geometric',
  layout: {
    sidebarPosition: 'left',
    dockPosition: 'right',
    sidebarVariant: 'compact-rail',
    stagePreset: 'command-center',
    statusBar: 'visible',
    defaultDockPanels: ['agents', 'quotas'],
  },
};

const SAMPLE_LAYOUT_CATALOG_ENTRY: TemplateCatalogEntryDto = {
  id: 'mission-control',
  name: 'Mission Control',
  version: '1.0.0',
  description: 'Layout de comando con rail compacto y telemetría.',
  author: 'Kite Code',
  minKiteVersion: '0.1.0',
  tags: ['command-center', 'compact-rail'],
  packKind: 'zip',
  downloadUrl: 'https://templates.kitecode.dev/v1/packs/mission-control.zip',
  downloadSizeBytes: 18432,
  sha256: 'a'.repeat(64),
  previewImageUrl: 'https://templates.kitecode.dev/v1/previews/mission-control.webp',
  wireframe: {
    sidebarPosition: 'left',
    dockPosition: 'right',
    surfaceStyle: 'flush-ide',
    stagePreset: 'command-center',
    sidebarVariant: 'compact-rail',
    statusBar: 'visible',
    dockRatioPct: 32,
    recommendedMods: ['agent-pulse', 'focus-hud'],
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

const SAMPLE_PLANS_ENTRY: TemplateCatalogEntryDto = {
  ...SAMPLE_LAYOUT_CATALOG_ENTRY,
  id: 'plans-workspace',
  name: 'Plans & Board',
  description: 'Tablero Kanban con dock inferior y barra de estado.',
  tags: ['plans', 'board'],
  previewImageUrl: null,
  wireframe: {
    sidebarPosition: 'left',
    dockPosition: 'bottom',
    surfaceStyle: 'editorial-minimal',
    stagePreset: 'plans-board',
    sidebarVariant: 'full',
    statusBar: 'visible',
    recommendedMods: ['workspace-vitals'],
  },
};

const SAMPLE_MOD_CATALOG_ENTRY: ModCatalogEntryDto = {
  id: 'agent-pulse',
  name: 'Agent Activity Monitor',
  version: '1.0.0',
  description: 'Monitorea ejecuciones activas de agentes y alertas en tiempo real.',
  author: 'Kite Code',
  minKiteVersion: '0.1.0',
  category: 'telemetry',
  runtimeKind: 'declarative',
  iconName: 'activity',
  allowedRegions: ['status-bar', 'right-dock'],
  defaultRegion: 'status-bar',
  dataSources: ['agents', 'subagents', 'workspace'],
  tags: ['agents', 'telemetry'],
  packKind: 'manifest',
  downloadUrl: 'https://templates.kitecode.dev/v1/mods/agent-pulse.json',
  downloadSizeBytes: 2048,
  sha256: 'b'.repeat(64),
  installed: false,
  installedVersion: null,
  updateAvailable: false,
};

const SAMPLE_SANDBOXED_MOD_ENTRY: ModCatalogEntryDto = {
  ...SAMPLE_MOD_CATALOG_ENTRY,
  id: 'review-radar',
  name: 'Review Radar',
  runtimeKind: 'sandboxed-sidecar',
  category: 'extension',
  allowedRegions: ['right-dock', 'sidebar'],
  defaultRegion: 'right-dock',
  dataSources: ['diffs'],
};

const SAMPLE_INSTALLED_MOD_DTO: InstalledModDto = {
  id: 'agent-pulse',
  name: 'Agent Activity Monitor',
  version: '1.0.0',
  description: 'Monitorea ejecuciones activas de agentes y alertas en tiempo real.',
  author: 'Kite Code',
  minKiteVersion: '0.1.0',
  category: 'telemetry',
  runtimeKind: 'declarative',
  iconName: 'activity',
  allowedRegions: ['status-bar', 'right-dock'],
  defaultRegion: 'status-bar',
  dataSources: ['agents', 'subagents', 'workspace'],
  tags: ['agents', 'telemetry'],
  diskSizeBytes: 2048,
  sha256: 'b'.repeat(64),
  installedAtMs: 1700000100,
};

const SAMPLE_MOD_MANIFEST: KiteModManifest = {
  schemaVersion: 1,
  id: 'agent-pulse',
  name: 'Agent Activity Monitor',
  version: '1.0.0',
  description: 'Monitorea ejecuciones activas de agentes y alertas en tiempo real.',
  author: 'Kite Code',
  minKiteVersion: '0.1.0',
  category: 'telemetry',
  runtimeKind: 'declarative',
  tags: ['agents', 'telemetry'],
  iconName: 'activity',
  allowedRegions: ['status-bar', 'right-dock'],
  defaultRegion: 'status-bar',
  dataSources: ['agents', 'subagents', 'workspace'],
  widgets: [
    {
      id: 'active-runs',
      kind: 'metric-row',
      label: 'Active Runs',
      dataKey: 'agents.runningCount',
      compactInStatusBar: true,
    },
  ],
};

describe('TemplateMarketplaceSection (Unified Layouts & Mods Gallery)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetAppLocaleForTests('es');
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

  afterEach(() => {
    cleanup();
    resetAppLocaleForTests();
  });

  it('opens on Layouts -> Instalados with Default (0 B extra) and never fetches remote catalogs on mount', async () => {
    render(<TemplateMarketplaceSection />);

    await waitFor(() => {
      expect(templateIpcMocks.listInstalledTemplates).toHaveBeenCalledTimes(1);
    });
    expect(templateIpcMocks.listTemplateCatalog).not.toHaveBeenCalled();
    expect(modIpcMocks.listModCatalog).not.toHaveBeenCalled();

    expect(screen.getByRole('heading', { name: /Galería de Layouts y Mods/i })).toBeInTheDocument();
    expect(screen.getByTestId('gallery-pillar-layouts')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('gallery-pillar-mods')).toHaveAttribute('aria-pressed', 'false');

    const defaultCard = screen.getByTestId('template-installed-card-default');
    expect(defaultCard).toHaveTextContent(/Default/i);
    expect(defaultCard).toHaveTextContent(/0 B/i);
    expect(defaultCard).toHaveTextContent(/Activo/i);
    expect(defaultCard.querySelector('[data-action="remove"]')).toBeNull();
    expect(screen.getByTestId('template-memory-strip')).toBeInTheDocument();
  });

  it('lazily fetches Layouts Galería, renders architectural wireframes + feature chips, and falls back offline', async () => {
    const user = userEvent.setup();
    const onlineFeed: TemplateCatalogFetchResult = {
      sourceUrl: 'https://templates.kitecode.dev/v1/catalog.json',
      entries: [SAMPLE_LAYOUT_CATALOG_ENTRY, SAMPLE_PLANS_ENTRY],
      offline: false,
      error: null,
      fetchedAtUnixMs: 1700000000000,
    };
    templateIpcMocks.listTemplateCatalog.mockResolvedValueOnce(onlineFeed);

    render(<TemplateMarketplaceSection />);
    await waitFor(() => expect(templateIpcMocks.listInstalledTemplates).toHaveBeenCalledTimes(1));
    expect(templateIpcMocks.listTemplateCatalog).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: /^Galería$/i }));
    await waitFor(() => {
      expect(templateIpcMocks.listTemplateCatalog).toHaveBeenCalledTimes(1);
    });

    const missionCard = await screen.findByTestId('template-marketplace-card-mission-control');
    expect(missionCard).toHaveTextContent('Mission Control');
    expect(missionCard).toHaveTextContent(/18(\.0)? KB/i);
    expect(missionCard).toHaveTextContent('Command Center');
    expect(missionCard).toHaveTextContent('Rail compacto');
    expect(missionCard).toHaveTextContent('Barra de estado');
    expect(missionCard).toHaveTextContent('+2 mods');

    const plansCard = screen.getByTestId('template-marketplace-card-plans-workspace');
    const plansWireframe = within(plansCard).getByTestId('template-wireframe-plans-workspace');
    expect(plansWireframe).toHaveAttribute('data-stage', 'plans-board');
    expect(plansWireframe).toHaveAttribute('data-dock', 'bottom');
    expect(plansWireframe).toHaveAttribute('data-status-bar', 'visible');
    expect(plansWireframe.querySelector('[data-wireframe-stage="plans-board"]')).not.toBeNull();
    expect(plansWireframe.querySelector('[data-wireframe-statusbar="true"]')).not.toBeNull();

    const thumbImg = missionCard.querySelector('img');
    expect(thumbImg).not.toBeNull();
    fireEvent.error(thumbImg!);

    await waitFor(() => {
      expect(missionCard.querySelector('img')).toBeNull();
      const wf = within(missionCard).getByTestId('template-wireframe-mission-control');
      expect(wf).toHaveAttribute('data-stage', 'command-center');
      expect(wf).toHaveAttribute('data-sidebar-variant', 'compact-rail');
      expect(wf.querySelector('[data-wireframe-stage="command-center"]')).not.toBeNull();
    });

    templateIpcMocks.listTemplateCatalog.mockResolvedValueOnce({
      sourceUrl: 'https://templates.kitecode.dev/v1/catalog.json',
      entries: [SAMPLE_LAYOUT_CATALOG_ENTRY],
      offline: true,
      error: 'Network unreachable',
      fetchedAtUnixMs: 1700000005000,
    });

    await user.click(screen.getByRole('button', { name: /Actualizar catálogo/i }));
    await waitFor(() => expect(templateIpcMocks.listTemplateCatalog).toHaveBeenCalledTimes(2));

    expect(screen.getByTestId('template-marketplace-offline-notice')).toHaveTextContent(
      /Network unreachable/i
    );
    const offlineCard = screen.getByTestId('template-marketplace-card-mission-control');
    expect(offlineCard.querySelector('img')).toBeNull();
    expect(within(offlineCard).getByTestId('template-wireframe-mission-control')).toBeInTheDocument();
  });

  it('installs, previews, reverts, commits, and uninstalls an active layout back to default', async () => {
    const user = userEvent.setup();
    templateIpcMocks.listTemplateCatalog.mockResolvedValue({
      sourceUrl: 'https://templates.kitecode.dev/v1/catalog.json',
      entries: [SAMPLE_LAYOUT_CATALOG_ENTRY],
      offline: false,
      error: null,
      fetchedAtUnixMs: 1700000000000,
    });
    templateIpcMocks.installTemplatePack.mockResolvedValue(SAMPLE_INSTALLED_LAYOUT);
    templateIpcMocks.loadInstalledTemplateForRuntime.mockResolvedValue(SAMPLE_LAYOUT_MANIFEST);
    templateIpcMocks.uninstallTemplatePack.mockResolvedValue({
      id: 'mission-control',
      removed: true,
      activeTemplateId: 'default',
      revertedToDefault: true,
    });

    render(<TemplateMarketplaceSection />);
    await waitFor(() => expect(templateIpcMocks.listInstalledTemplates).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole('button', { name: /^Galería$/i }));
    const card = await screen.findByTestId('template-marketplace-card-mission-control');
    await user.click(card.querySelector('[data-action="download-preview"]') as HTMLButtonElement);

    await waitFor(() => {
      expect(templateIpcMocks.installTemplatePack).toHaveBeenCalledWith('mission-control');
      expect(templateIpcMocks.loadInstalledTemplateForRuntime).toHaveBeenCalledWith(
        'mission-control'
      );
    });

    const previewBanner = await screen.findByTestId('template-preview-banner');
    expect(previewBanner).toHaveTextContent('Mission Control');
    expect(document.documentElement.getAttribute('data-surface-style')).toBe('flush-ide');

    await user.click(screen.getByRole('button', { name: /Revertir al predeterminado/i }));
    await waitFor(() => {
      expect(screen.queryByTestId('template-preview-banner')).not.toBeInTheDocument();
    });
    expect(document.documentElement.getAttribute('data-surface-style')).toBe('islands');

    await user.click(screen.getByRole('button', { name: /^Instalados$/i }));
    const installedCard = await screen.findByTestId('template-installed-card-mission-control');
    expect(installedCard).toHaveTextContent(/24 KB/i);

    await user.click(installedCard.querySelector('[data-action="preview"]') as HTMLButtonElement);
    await screen.findByTestId('template-preview-banner');
    await user.click(screen.getByRole('button', { name: /Confirmar y mantener/i }));

    await waitFor(() => {
      expect(templateIpcMocks.setActiveTemplateId).toHaveBeenCalledWith('mission-control');
      expect(screen.queryByTestId('template-preview-banner')).not.toBeInTheDocument();
    });
    expect(installedCard).toHaveTextContent(/Activo/i);
    expect(document.documentElement.getAttribute('data-surface-style')).toBe('flush-ide');

    await user.click(installedCard.querySelector('[data-action="remove"]') as HTMLButtonElement);
    await waitFor(() => {
      expect(templateIpcMocks.uninstallTemplatePack).toHaveBeenCalledWith('mission-control');
      expect(templateIpcMocks.setActiveTemplateId).toHaveBeenCalledWith('default');
    });
    expect(
      screen.queryByTestId('template-installed-card-mission-control')
    ).not.toBeInTheDocument();
    expect(screen.getByTestId('template-installed-card-default')).toHaveTextContent(/Activo/i);
    expect(document.documentElement.getAttribute('data-surface-style')).toBe('islands');
  });

  it('manages official and downloadable Mods: lazy catalog, install & enable, region switching, offline fallback, and uninstall', async () => {
    const user = userEvent.setup();
    const modCatalogResult: ModCatalogFetchResult = {
      sourceUrl: 'https://templates.kitecode.dev/v1/mods-catalog.json',
      fetchedAtMs: 1700000000000,
      entries: [SAMPLE_MOD_CATALOG_ENTRY, SAMPLE_SANDBOXED_MOD_ENTRY],
      offlineFallback: false,
      warning: null,
    };
    modIpcMocks.listModCatalog.mockResolvedValueOnce(modCatalogResult);
    modIpcMocks.installModPack.mockResolvedValue(SAMPLE_INSTALLED_MOD_DTO);
    modIpcMocks.loadInstalledModForRuntime.mockResolvedValue(SAMPLE_MOD_MANIFEST);
    modIpcMocks.uninstallModPack.mockResolvedValue({ id: 'agent-pulse', removed: true });

    render(<TemplateMarketplaceSection />);
    await waitFor(() => expect(templateIpcMocks.listInstalledTemplates).toHaveBeenCalledTimes(1));
    expect(modIpcMocks.listModCatalog).not.toHaveBeenCalled();

    // Switch to Mods pillar -> Instalados
    await user.click(screen.getByTestId('gallery-pillar-mods'));
    await waitFor(() => {
      expect(modIpcMocks.listInstalledMods).toHaveBeenCalledTimes(1);
      expect(modIpcMocks.hydrateInstalledModsIntoRegistry).toHaveBeenCalledTimes(1);
    });
    expect(modIpcMocks.listModCatalog).not.toHaveBeenCalled();

    const installedGrid = screen.getByTestId('mods-installed-grid');
    const quotasCard = within(installedGrid).getByTestId('mod-card-quotas');
    const skillsCard = within(installedGrid).getByTestId('mod-card-skills');
    expect(quotasCard).toHaveTextContent(/Oficial/i);
    expect(quotasCard).toHaveTextContent(/Declarativo/i);
    expect(quotasCard.querySelector('[data-action="remove"]')).toBeNull();
    expect(skillsCard).toHaveTextContent(/Oficial/i);

    // Switch quotas region to Dock lateral de mods (P0: changing region keeps disabled mod disabled)
    await user.click(within(quotasCard).getByRole('button', { name: 'Dock lateral de mods' }));
    expect(isModEnabled('quotas')).toBe(false);
    expect(within(quotasCard).getByRole('button', { name: 'Dock lateral de mods' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    // Explicitly toggle quotas on, then off
    await user.click(quotasCard.querySelector('[data-action="toggle"]') as HTMLButtonElement);
    expect(isModEnabled('quotas')).toBe(true);
    expect(within(quotasCard).getByRole('button', { name: /Activado/i })).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    await user.click(quotasCard.querySelector('[data-action="toggle"]') as HTMLButtonElement);
    expect(isModEnabled('quotas')).toBe(false);

    // Open Mods -> Galería (lazy fetch)
    await user.click(screen.getByRole('button', { name: /^Galería$/i }));
    await waitFor(() => {
      expect(modIpcMocks.listModCatalog).toHaveBeenCalledTimes(1);
    });

    const catalogGrid = await screen.findByTestId('mods-catalog-grid');
    const agentPulseCard = within(catalogGrid).getByTestId('mod-card-agent-pulse');
    const reviewRadarCard = within(catalogGrid).getByTestId('mod-card-review-radar');
    expect(agentPulseCard).toHaveTextContent('Declarativo');
    expect(agentPulseCard).toHaveTextContent('Barra de estado');
    expect(agentPulseCard).toHaveTextContent('Dock derecho');
    expect(reviewRadarCard).toHaveTextContent('Sidecar aislado');

    // 1-click Install & Enable
    await user.click(
      agentPulseCard.querySelector('[data-action="install-enable"]') as HTMLButtonElement
    );
    await waitFor(() => {
      expect(modIpcMocks.installModPack).toHaveBeenCalledWith('agent-pulse');
      expect(modIpcMocks.loadInstalledModForRuntime).toHaveBeenCalledWith('agent-pulse');
    });
    expect(getRegisteredModById('agent-pulse')).not.toBeNull();
    expect(isModEnabled('agent-pulse')).toBe(true);
    expect(agentPulseCard).toHaveTextContent(/Instalado/i);

    // Test offline fallback on Mods Galería refresh
    modIpcMocks.listModCatalog.mockResolvedValueOnce({
      sourceUrl: 'https://templates.kitecode.dev/v1/mods-catalog.json',
      fetchedAtMs: 1700000005000,
      entries: [],
      offlineFallback: true,
      warning: 'Mods feed offline',
    });
    await user.click(screen.getByRole('button', { name: /Actualizar catálogo/i }));
    await waitFor(() => expect(modIpcMocks.listModCatalog).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('mods-catalog-offline-notice')).toHaveTextContent(
      /Mods feed offline/i
    );

    // Return to Mods -> Instalados -> switch region -> uninstall
    await user.click(screen.getByRole('button', { name: /^Instalados$/i }));
    const installedPulse = await screen.findByTestId('mod-card-agent-pulse');
    expect(installedPulse).toHaveTextContent(/2 KB/i);

    await user.click(within(installedPulse).getByRole('button', { name: 'Dock derecho' }));
    expect(
      within(installedPulse).getByRole('button', { name: 'Dock derecho' })
    ).toHaveAttribute('aria-pressed', 'true');

    await user.click(installedPulse.querySelector('[data-action="remove"]') as HTMLButtonElement);
    await waitFor(() => {
      expect(modIpcMocks.uninstallModPack).toHaveBeenCalledWith('agent-pulse');
    });
    expect(getRegisteredModById('agent-pulse')).toBeNull();
    expect(isModEnabled('agent-pulse')).toBe(false);
    expect(screen.queryByTestId('mod-card-agent-pulse')).not.toBeInTheDocument();
  });

  it('derives WireframePreview from v2 manifest.layout (icon-rail, triage-inbox, split-pair, split-dock, simultaneous bottom drawer/peek, focused measure)', async () => {
    const focusManifest: KiteTemplateManifest = {
      ...SAMPLE_LAYOUT_MANIFEST,
      schemaVersion: 2,
      id: 'focus-studio',
      name: 'Focus Studio',
      surfaceStyle: 'editorial-minimal',
      layout: {
        sidebarPosition: 'left',
        dockPosition: 'bottom',
        sidebarVariant: 'compact-rail',
        sidebarMode: 'icon-rail',
        stagePreset: 'default',
        stageArrangement: 'single',
        readingMeasure: 'focused',
        dockVisibility: 'collapsed',
        sideDockSplit: false,
        bottomDrawer: { visibility: 'peek-strip', heightPx: 228, defaultPanels: ['terminal'] },
        statusBar: 'visible',
        defaultDockPanels: ['terminal'],
      },
    };
    const triageManifest: KiteTemplateManifest = {
      ...SAMPLE_LAYOUT_MANIFEST,
      schemaVersion: 2,
      id: 'threads-inbox',
      name: 'Threads & Review',
      layout: {
        sidebarPosition: 'left',
        dockPosition: 'right',
        sidebarMode: 'triage-inbox',
        stageArrangement: 'single',
        readingMeasure: 'fluid',
        dockVisibility: 'visible',
        sideDockSplit: false,
        bottomDrawer: { visibility: 'peek-strip', heightPx: 220, defaultPanels: ['terminal'] },
        proportions: { dockRatioPct: 40 },
        statusBar: 'visible',
        defaultDockPanels: ['diffs', 'files'],
      },
    };
    const cockpitManifest: KiteTemplateManifest = {
      ...SAMPLE_LAYOUT_MANIFEST,
      schemaVersion: 2,
      id: 'code-cockpit',
      name: 'Code Cockpit',
      layout: {
        sidebarPosition: 'left',
        dockPosition: 'right',
        sidebarVariant: 'compact-rail',
        sidebarMode: 'workspace-tree',
        stageArrangement: 'split-pair',
        readingMeasure: 'fluid',
        dockVisibility: 'visible',
        sideDockSplit: true,
        bottomDrawer: { visibility: 'open', heightPx: 200, defaultPanels: ['diffs'] },
        proportions: { sidebarWidthPx: 208, dockRatioPct: 36 },
        statusBar: 'visible',
        defaultDockPanels: ['browser'],
      },
    };

    const installedDtos: InstalledTemplateDto[] = [
      { ...SAMPLE_INSTALLED_LAYOUT, id: 'focus-studio', name: 'Focus Studio' },
      { ...SAMPLE_INSTALLED_LAYOUT, id: 'threads-inbox', name: 'Threads & Review' },
      { ...SAMPLE_INSTALLED_LAYOUT, id: 'code-cockpit', name: 'Code Cockpit' },
    ];
    templateIpcMocks.listInstalledTemplates.mockResolvedValue(installedDtos);
    templateIpcMocks.loadInstalledTemplateForRuntime.mockImplementation(async (id: string) => {
      if (id === 'focus-studio') return focusManifest;
      if (id === 'threads-inbox') return triageManifest;
      if (id === 'code-cockpit') return cockpitManifest;
      return null;
    });

    render(<TemplateMarketplaceSection />);

    // Focus Studio: real icon-rail, focused reading measure, bottom peek-strip, no side-dock
    const focusWf = await screen.findByTestId('template-wireframe-focus-studio');
    await waitFor(() => {
      expect(focusWf).toHaveAttribute('data-sidebar-mode', 'icon-rail');
      expect(focusWf).toHaveAttribute('data-reading-measure', 'focused');
      expect(focusWf).toHaveAttribute('data-bottom-drawer', 'peek-strip');
    });
    expect(focusWf.querySelector('[data-wireframe-sidebar="icon-rail"]')).not.toBeNull();
    expect(focusWf.querySelector('[data-wireframe-measure="focused"]')).not.toBeNull();
    expect(focusWf.querySelector('[data-wireframe-bottom-drawer="peek-strip"]')).not.toBeNull();

    // Threads & Review: triage-inbox cards + simultaneous wide side dock + bottom peek-strip
    const triageWf = screen.getByTestId('template-wireframe-threads-inbox');
    expect(triageWf).toHaveAttribute('data-sidebar-mode', 'triage-inbox');
    expect(triageWf).toHaveAttribute('data-dock-wide', 'true');
    expect(triageWf).toHaveAttribute('data-bottom-drawer', 'peek-strip');
    expect(triageWf.querySelector('[data-wireframe-sidebar="triage-inbox"]')).not.toBeNull();
    expect(triageWf.querySelector('[data-wireframe-dock="side"]')).not.toBeNull();
    expect(triageWf.querySelector('[data-wireframe-bottom-drawer="peek-strip"]')).not.toBeNull();

    // Code Cockpit: 208px workspace-tree (NOT icon-rail dots), split-pair stage, split side dock + open bottom drawer
    const cockpitWf = screen.getByTestId('template-wireframe-code-cockpit');
    expect(cockpitWf).toHaveAttribute('data-sidebar-mode', 'workspace-tree');
    expect(cockpitWf).toHaveAttribute('data-stage-arrangement', 'split-pair');
    expect(cockpitWf).toHaveAttribute('data-side-dock-split', 'true');
    expect(cockpitWf).toHaveAttribute('data-bottom-drawer', 'open');
    expect(cockpitWf.querySelector('[data-wireframe-sidebar="workspace-tree"]')).not.toBeNull();
    expect(cockpitWf.querySelector('[data-wireframe-sidebar="icon-rail"]')).toBeNull();
    expect(cockpitWf.querySelector('[data-wireframe-stage="split-pair"]')).not.toBeNull();
    expect(cockpitWf.querySelector('[data-wireframe-dock-split="true"]')).not.toBeNull();
    expect(cockpitWf.querySelector('[data-wireframe-bottom-drawer="open"]')).not.toBeNull();

    // SETTINGS-TASKS-01 contract: surface-slots-section stays strictly absent
    expect(screen.queryByTestId('surface-slots-section')).not.toBeInTheDocument();
  });

  it('renders per-layout functional options (choice + switch), persists via setLayoutOption, and updates wireframe live', async () => {
    const user = userEvent.setup();
    const manifestWithOptions: KiteTemplateManifest = {
      ...SAMPLE_LAYOUT_MANIFEST,
      schemaVersion: 2,
      id: 'focus-studio',
      name: 'Focus Studio',
      layout: {
        sidebarPosition: 'left',
        dockPosition: 'bottom',
        sidebarMode: 'icon-rail',
        stageArrangement: 'single',
        readingMeasure: 'focused',
        dockVisibility: 'collapsed',
        bottomDrawer: { visibility: 'peek-strip', defaultPanels: ['terminal'] },
        statusBar: 'visible',
        defaultDockPanels: ['terminal'],
      },
      options: [
        {
          id: 'sidebar-mode',
          label: 'Sidebar',
          kind: 'choice',
          defaultValue: 'icon-rail',
          choices: [
            { value: 'icon-rail', label: 'Icon Rail', patch: { sidebarMode: 'icon-rail' } },
            {
              value: 'hidden',
              label: 'Oculta',
              patch: { sidebarMode: 'hidden', sidebarVisibility: 'hidden' },
            },
          ],
        },
        {
          id: 'status-bar-toggle',
          label: 'Barra de estado',
          kind: 'switch',
          defaultValue: true,
          truePatch: { statusBar: 'visible' },
          falsePatch: { statusBar: 'hidden' },
        },
      ],
    };

    templateIpcMocks.listInstalledTemplates.mockResolvedValue([
      { ...SAMPLE_INSTALLED_LAYOUT, id: 'focus-studio', name: 'Focus Studio' },
    ]);
    templateIpcMocks.loadInstalledTemplateForRuntime.mockResolvedValue(manifestWithOptions);

    render(<TemplateMarketplaceSection />);

    const optionRow = await screen.findByTestId('layout-option-focus-studio-sidebar-mode');
    const iconRailBtn = within(optionRow).getByRole('button', { name: 'Icon Rail' });
    const hiddenBtn = within(optionRow).getByRole('button', { name: 'Oculta' });
    expect(iconRailBtn).toHaveAttribute('aria-pressed', 'true');
    expect(hiddenBtn).toHaveAttribute('aria-pressed', 'false');

    await user.click(hiddenBtn);
    expect(hiddenBtn).toHaveAttribute('aria-pressed', 'true');
    expect(getLayoutOptions('focus-studio')['sidebar-mode']).toBe('hidden');

    const wf = screen.getByTestId('template-wireframe-focus-studio');
    expect(wf).toHaveAttribute('data-sidebar-mode', 'hidden');
    expect(wf.querySelector('[data-wireframe-sidebar]')).toBeNull();

    const switchRow = screen.getByTestId('layout-option-focus-studio-status-bar-toggle');
    const statusSwitch = within(switchRow).getByRole('switch', { name: 'Barra de estado' });
    expect(statusSwitch).toHaveAttribute('aria-checked', 'true');
    await user.click(statusSwitch);
    expect(statusSwitch).toHaveAttribute('aria-checked', 'false');
    expect(getLayoutOptions('focus-studio')['status-bar-toggle']).toBe(false);
    expect(wf).toHaveAttribute('data-status-bar', 'hidden');
  });

  it('requires explicit opt-in checkboxes before enabling recommendedMods or applying themeDefaults on Apply', async () => {
    const user = userEvent.setup();
    const manifestWithCompanions: KiteTemplateManifest = {
      ...SAMPLE_LAYOUT_MANIFEST,
      schemaVersion: 2,
      id: 'threads-inbox',
      name: 'Threads & Review',
      layout: {
        sidebarPosition: 'left',
        dockPosition: 'right',
        sidebarMode: 'triage-inbox',
        recommendedMods: ['quotas', 'skills'],
        defaultDockPanels: ['diffs'],
      },
      themeDefaults: {
        appearanceMode: 'dark',
        darkThemeId: 'aurora-studio',
        accent: '#a855f7',
      },
    };

    templateIpcMocks.listInstalledTemplates.mockResolvedValue([
      { ...SAMPLE_INSTALLED_LAYOUT, id: 'threads-inbox', name: 'Threads & Review' },
    ]);
    templateIpcMocks.loadInstalledTemplateForRuntime.mockResolvedValue(manifestWithCompanions);

    render(<TemplateMarketplaceSection />);

    const card = await screen.findByTestId('template-installed-card-threads-inbox');
    const modsCheckbox = await within(card).findByRole('checkbox', {
      name: /Activar 2 mods recomendados/i,
    });
    const themeCheckbox = within(card).getByRole('checkbox', {
      name: /Aplicar tema sugerido/i,
    });

    // Both opt-in checkboxes default to unchecked
    expect(modsCheckbox).not.toBeChecked();
    expect(themeCheckbox).not.toBeChecked();

    // Apply without opt-ins -> mods stay disabled and user theme is untouched
    await user.click(card.querySelector('[data-action="apply"]') as HTMLButtonElement);
    await waitFor(() => {
      expect(templateIpcMocks.setActiveTemplateId).toHaveBeenCalledWith('threads-inbox');
    });
    expect(isModEnabled('quotas')).toBe(false);
    expect(isModEnabled('skills')).toBe(false);
    expect(readThemeCustomizations().darkThemeId).toBe(DEFAULT_THEME_CUSTOMIZATIONS.darkThemeId);

    // Switch back to Default, then opt in to both companions and re-apply
    await user.click(
      screen.getByTestId('template-installed-card-default').querySelector('[data-action="apply"]') as HTMLButtonElement
    );
    await waitFor(() => {
      expect(templateIpcMocks.setActiveTemplateId).toHaveBeenCalledWith('default');
    });

    await user.click(modsCheckbox);
    await user.click(themeCheckbox);
    expect(modsCheckbox).toBeChecked();
    expect(themeCheckbox).toBeChecked();

    await user.click(card.querySelector('[data-action="apply"]') as HTMLButtonElement);
    await waitFor(() => {
      expect(isModEnabled('quotas')).toBe(true);
      expect(isModEnabled('skills')).toBe(true);
    });
    expect(readThemeCustomizations().darkThemeId).toBe('aurora-studio');
    expect(readThemeCustomizations().overrides.accent).toBe('#a855f7');
  });

  it('supports Layout Scope selector (Global, Modo Code, Modo Thread, Workspace actual) with active pills and clear actions, and dispatches preview HUD event', async () => {
    const user = userEvent.setup();
    localStorage.setItem('kite.selectedWorkspaceId', 'ws-alpha');
    localStorage.setItem(
      'kite.cached_workspaces',
      JSON.stringify([{ id: 'ws-alpha', name: 'Kite Repo' }])
    );

    templateIpcMocks.listInstalledTemplates.mockResolvedValue([SAMPLE_INSTALLED_LAYOUT]);
    templateIpcMocks.loadInstalledTemplateForRuntime.mockResolvedValue(SAMPLE_LAYOUT_MANIFEST);

    const hudEvents: Array<Record<string, unknown>> = [];
    const onHud = (event: Event) => {
      hudEvents.push((event as CustomEvent<Record<string, unknown>>).detail);
    };
    window.addEventListener('kite:settings-preview-hud', onHud);

    render(<TemplateMarketplaceSection />);

    const scopeBar = await screen.findByTestId('layout-scope-bar');
    expect(within(scopeBar).getByRole('button', { name: /^Global$/i })).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    // Bind Mission Control to Modo Code
    await user.click(within(scopeBar).getByRole('button', { name: /^Modo Code$/i }));
    const missionCard = await screen.findByTestId('template-installed-card-mission-control');
    await user.click(missionCard.querySelector('[data-action="apply"]') as HTMLButtonElement);

    await waitFor(() => {
      expect(getLayoutScopeBindings().byMode?.code).toBe('mission-control');
    });
    const codePill = screen.getByTestId('layout-scope-pill-mode-code');
    expect(codePill).toHaveTextContent(/Modo Code/i);
    expect(codePill).toHaveTextContent(/Mission Control/i);

    // Bind Mission Control to Workspace actual
    await user.click(within(scopeBar).getByRole('button', { name: /^Workspace actual$/i }));
    await user.click(missionCard.querySelector('[data-action="apply"]') as HTMLButtonElement);

    await waitFor(() => {
      expect(getLayoutScopeBindings().byWorkspace?.['ws-alpha']).toBe('mission-control');
    });
    const wsPill = screen.getByTestId('layout-scope-pill-workspace-ws-alpha');
    expect(wsPill).toHaveTextContent(/Kite Repo/i);

    // Clear Modo Code scope binding via pill button
    await user.click(within(codePill).getByRole('button', { name: /Quitar alcance Modo Code/i }));
    expect(getLayoutScopeBindings().byMode?.code).toBeUndefined();
    expect(screen.queryByTestId('layout-scope-pill-mode-code')).not.toBeInTheDocument();

    // Clicking Vista previa dispatches kite:settings-preview-hud
    await user.click(missionCard.querySelector('[data-action="preview"]') as HTMLButtonElement);
    await waitFor(() => {
      expect(hudEvents.some((detail) => detail.active === true && detail.layoutId === 'mission-control')).toBe(
        true
      );
    });

    window.removeEventListener('kite:settings-preview-hud', onHud);
  });

  it('supports Mod Gallery search, region/category filters, SideloadModControl, ModInventoryWarningsBanner, and updated copy', async () => {
    const user = userEvent.setup();
    const catalogEntries: ModCatalogEntryDto[] = [
      SAMPLE_MOD_CATALOG_ENTRY,
      {
        ...SAMPLE_MOD_CATALOG_ENTRY,
        id: 'quality-gate-pulse',
        name: 'Pulso de Quality Gate',
        description: 'Verifica gate y envía fallos desde el compositor.',
        category: 'workflow',
        allowedRegions: ['sidebar', 'status-bar'],
        allowedSlots: ['sidebar.mod-dock', 'status-bar', 'composer.toolbar'],
        defaultRegion: 'sidebar',
        tags: ['qa', 'gate'],
      },
      SAMPLE_SANDBOXED_MOD_ENTRY,
    ];
    modIpcMocks.listModCatalog.mockResolvedValue({
      sourceUrl: 'https://templates.kitecode.dev/v2/mods-catalog.json',
      fetchedAtMs: 1700000000000,
      entries: catalogEntries,
      offlineFallback: false,
      warning: null,
    });
    modIpcMocks.listInstalledModsWithWarnings.mockResolvedValue({
      mods: [],
      warnings: [{ dirName: 'broken-pack', reason: 'Manifiesto inválido' }],
    });
    modIpcMocks.sideloadLocalModPack.mockResolvedValueOnce({
      ...SAMPLE_INSTALLED_MOD_DTO,
      id: 'local-pack',
      name: 'Local Pack',
    });

    render(<TemplateMarketplaceSection />);
    expect(screen.getByText(/declarativos, interactivos/i)).toBeInTheDocument();

    await user.click(screen.getByTestId('gallery-pillar-mods'));
    const warningsBanner = await screen.findByTestId('mod-inventory-warnings-banner');
    expect(warningsBanner).toHaveTextContent('broken-pack');
    expect(screen.getByTestId('mod-sideload-control')).toBeInTheDocument();

    // Filter installed mods by category Telemetría -> only quotas
    const catGroup = screen.getByTestId('mod-gallery-category-filters');
    await user.click(within(catGroup).getByRole('button', { name: 'Telemetría' }));
    const installedGrid = screen.getByTestId('mods-installed-grid');
    expect(within(installedGrid).getByTestId('mod-card-quotas')).toBeInTheDocument();
    expect(within(installedGrid).queryByTestId('mod-card-skills')).not.toBeInTheDocument();

    // Reset category and switch to Galería to test search + Composer region filter
    await user.click(within(catGroup).getByRole('button', { name: 'Todos' }));
    await user.click(screen.getByRole('button', { name: /^Galería$/i }));
    const catalogGrid = await screen.findByTestId('mods-catalog-grid');
    expect(within(catalogGrid).getByTestId('mod-card-quality-gate-pulse')).toBeInTheDocument();

    const regionGroup = screen.getByTestId('mod-gallery-region-filters');
    await user.click(within(regionGroup).getByRole('button', { name: 'Composer' }));
    expect(within(catalogGrid).getByTestId('mod-card-quality-gate-pulse')).toBeInTheDocument();
    expect(within(catalogGrid).queryByTestId('mod-card-agent-pulse')).not.toBeInTheDocument();

    const searchInput = screen.getByTestId('mod-gallery-search');
    await user.type(searchInput, 'inexistente-xyz');
    const emptyState = screen.getByTestId('mods-filter-empty');
    expect(emptyState).toBeInTheDocument();
    await user.click(within(emptyState).getByRole('button', { name: /Limpiar filtros/i }));
    expect(screen.getByTestId('mod-card-agent-pulse')).toBeInTheDocument();

    // Sideload local folder triggers installed-mods refresh
    await user.type(screen.getByLabelText(/Ruta de carpeta de mod local/i), 'C:/mods/local-pack');
    await user.click(screen.getByRole('button', { name: /Cargar mod local/i }));
    await waitFor(() => {
      expect(modIpcMocks.sideloadLocalModPack).toHaveBeenCalledWith('C:/mods/local-pack');
      expect(modIpcMocks.hydrateInstalledModsIntoRegistry).toHaveBeenCalledTimes(2);
    });
    expect(screen.queryByTestId('surface-slots-section')).not.toBeInTheDocument();
  });

  it('consumes deep-link storage hints (kite.gallery.initialPillar/initialSubTab) and clears them after opening Mods -> Galería', async () => {
    localStorage.setItem('kite.gallery.initialPillar', 'mods');
    localStorage.setItem('kite.gallery.initialSubTab', 'gallery');
    modIpcMocks.listModCatalog.mockResolvedValueOnce({
      sourceUrl: 'https://templates.kitecode.dev/v2/mods-catalog.json',
      fetchedAtMs: 1700000000000,
      entries: [SAMPLE_MOD_CATALOG_ENTRY],
      offlineFallback: false,
      warning: null,
    });

    render(<TemplateMarketplaceSection />);

    await waitFor(() => {
      expect(screen.getByTestId('gallery-pillar-mods')).toHaveAttribute('aria-pressed', 'true');
      expect(modIpcMocks.listModCatalog).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByTestId('mods-catalog-grid')).toBeInTheDocument();
    expect(localStorage.getItem('kite.gallery.initialPillar')).toBeNull();
    expect(localStorage.getItem('kite.gallery.initialSubTab')).toBeNull();

    // Also supports sessionStorage hints via kite:open-settings when already mounted
    sessionStorage.setItem('kite.gallery.initialPillar', 'layouts');
    sessionStorage.setItem('kite.gallery.initialSubTab', 'installed');
    fireEvent(window, new CustomEvent('kite:open-settings'));
    await waitFor(() => {
      expect(screen.getByTestId('gallery-pillar-layouts')).toHaveAttribute('aria-pressed', 'true');
    });
    expect(sessionStorage.getItem('kite.gallery.initialPillar')).toBeNull();
    expect(sessionStorage.getItem('kite.gallery.initialSubTab')).toBeNull();
  });

  it('opens full Marketplace via settings-open-full-marketplace header CTA preserving pillar and subTab', async () => {
    const user = userEvent.setup();
    const { OPEN_MARKETPLACE_EVENT } = await import('../../../lib/marketplaceNav');
    const events: Array<Record<string, unknown>> = [];
    const onOpen = (ev: Event) => {
      events.push((ev as CustomEvent<Record<string, unknown>>).detail ?? {});
    };
    window.addEventListener(OPEN_MARKETPLACE_EVENT, onOpen);

    try {
      render(<TemplateMarketplaceSection />);
      await user.click(screen.getByTestId('gallery-pillar-mods'));
      await user.click(screen.getByTestId('settings-open-full-marketplace'));

      expect(events).toHaveLength(1);
      expect(events[0]).toEqual({ pillar: 'mods', subTab: 'installed' });
    } finally {
      window.removeEventListener(OPEN_MARKETPLACE_EVENT, onOpen);
    }
  });

  it('surfaces legacy v1 layout packs (Editorial Atelier / Obsidian Grid) and removes them in 1 click (S9)', async () => {
    const user = userEvent.setup();
    templateIpcMocks.listInstalledTemplates.mockResolvedValue([
      {
        id: 'atelier-editorial',
        name: 'Editorial Atelier',
        version: '1.0.0',
        description: 'Legacy v1 theme pack',
        tags: ['editorial'],
        diskSizeBytes: 1636,
        installedAt: 1700000000,
        previewWireframe: {},
        swatches: [],
      },
      {
        id: 'obsidian-grid',
        name: 'Obsidian Grid',
        version: '1.0.0',
        description: 'Legacy v1 theme pack',
        tags: ['ide'],
        diskSizeBytes: 1580,
        installedAt: 1700000001,
        previewWireframe: {},
        swatches: [],
      },
    ]);
    templateIpcMocks.uninstallTemplatePack.mockImplementation(async (id: string) => ({
      id,
      removed: true,
      activeTemplateId: 'default',
      revertedToDefault: false,
    }));

    render(<TemplateMarketplaceSection />);

    const banner = await screen.findByTestId('legacy-v1-cleanup-banner');
    expect(banner).toHaveTextContent(/Editorial Atelier/i);
    expect(banner).toHaveTextContent(/Obsidian Grid/i);
    expect(screen.getByTestId('legacy-v1-badge-atelier-editorial')).toHaveTextContent('Legacy v1');
    expect(screen.getByTestId('legacy-v1-hint-obsidian-grid')).toHaveTextContent(/Code Workbench/i);

    await user.click(screen.getByTestId('cleanup-legacy-v1-btn'));

    await waitFor(() => {
      expect(templateIpcMocks.uninstallTemplatePack).toHaveBeenCalledWith('atelier-editorial');
      expect(templateIpcMocks.uninstallTemplatePack).toHaveBeenCalledWith('obsidian-grid');
    });
    await waitFor(() => {
      expect(screen.queryByTestId('legacy-v1-cleanup-banner')).not.toBeInTheDocument();
    });
  });

  it('renders English default copy and updates gallery headings, scope bar, and tabs live when switching to Spanish', async () => {
    resetAppLocaleForTests();
    render(<TemplateMarketplaceSection />);

    await waitFor(() => {
      expect(templateIpcMocks.listInstalledTemplates).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByRole('heading', { name: /Layouts & Mods Gallery/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Installed$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Gallery$/i })).toBeInTheDocument();
    expect(screen.getByTestId('layout-scope-bar')).toHaveTextContent('Apply scope');
    expect(screen.getByTestId('settings-open-full-marketplace')).toHaveTextContent('Open full Gallery');

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('heading', { name: /Galería de Layouts y Mods/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Instalados$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Galería$/i })).toBeInTheDocument();
    expect(screen.getByTestId('layout-scope-bar')).toHaveTextContent('Aplicar alcance');
    expect(screen.getByTestId('settings-open-full-marketplace')).toHaveTextContent('Abrir Galería completa');
  });
});
