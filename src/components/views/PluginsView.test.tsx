import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, act, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PluginsView, filterInstalledPlugins } from './PluginsView';
import { invoke } from '@tauri-apps/api/core';
import type { PluginRecordDto } from '../../lib/ipc/pluginRuntime';
import { resetAppLocaleForTests, setAppLocale } from '../../lib/i18n/core';
import * as installedPluginsHook from './plugins/useInstalledPlugins';
import * as pluginConnectionsHook from './plugins/usePluginConnections';
import * as pluginRuntime from '../../lib/ipc/pluginRuntime';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

function makeInstalledPlugin(overrides: Partial<PluginRecordDto> = {}): PluginRecordDto {
  return {
    dirId: 'alpha-tools',
    name: 'alpha-tools',
    displayName: 'Alpha Tools',
    description: 'Automation utilities for local workspaces.',
    version: '1.0.0',
    author: 'Kite Labs',
    homepage: null,
    repository: null,
    license: null,
    keywords: ['automation'],
    suggestedPrompts: [],
    logoDataUri: null,
    source: 'globalKite',
    format: 'native',
    rootPath: '/plugins/alpha-tools',
    enabled: true,
    canUninstall: true,
    hasHooks: false,
    skills: [],
    ruleNames: [],
    agentSlugs: [],
    mcpServers: [],
    sidecars: [],
    ...overrides,
  };
}

describe('PluginsView Component', () => {
  const mockInvoke = vi.mocked(invoke);
  const updateSettingsMock = vi.fn().mockResolvedValue({
    enableSharedSystemRoots: true,
    extraPluginDirs: [],
    autoStartUiSidecars: false,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    resetAppLocaleForTests('en');
    mockInvoke.mockResolvedValue([]);

    vi.spyOn(pluginConnectionsHook, 'usePluginConnections').mockReturnValue({
      connections: [],
      ready: true,
      error: null,
      pending: false,
      action: vi.fn().mockResolvedValue(undefined),
      refresh: vi.fn().mockResolvedValue(undefined),
    });

    vi.spyOn(installedPluginsHook, 'useInstalledPlugins').mockReturnValue({
      plugins: [],
      settings: {
        enableSharedSystemRoots: false,
        extraPluginDirs: [],
        autoStartUiSidecars: false,
      },
      loading: false,
      error: null,
      refresh: vi.fn().mockResolvedValue(undefined),
      toggleEnabled: vi.fn().mockResolvedValue([]),
      installFolder: vi.fn(),
      installGit: vi.fn(),
      installArchive: vi.fn(),
      uninstall: vi.fn().mockResolvedValue(undefined),
      updateSettings: updateSettingsMock,
      runSidecar: vi.fn(),
      getLogs: vi.fn().mockResolvedValue([]),
    });

    vi.spyOn(pluginRuntime, 'pluginCatalogFetch').mockResolvedValue({
      sources: [
        {
          id: 'official',
          name: 'Kite Official',
          url: 'template-packs/dist/plugins-catalog.json',
          enabled: true,
        },
      ],
      entries: [],
      errors: [],
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    resetAppLocaleForTests();
  });

  it('renders Kite Core (Built-in) and 0 third-party installed plugins on fresh install with no stub connectors', async () => {
    render(<PluginsView />);

    expect(screen.getByRole('tab', { name: 'Installed (0)' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Catalog' })).toHaveAttribute('aria-selected', 'false');
    expect(screen.queryByRole('tab', { name: /Connectors/i })).not.toBeInTheDocument();

    const coreSection = screen.getByTestId('kite-core-modules-section');
    expect(within(coreSection).getByText('Kite Core (Built-in)')).toBeInTheDocument();
    expect(within(coreSection).getByText('Kite Dispatch')).toBeInTheDocument();
    expect(within(coreSection).getByText('Kite Context Engine')).toBeInTheDocument();
    expect(within(coreSection).getByText('Kite Browser')).toBeInTheDocument();
    expect(within(coreSection).getByText('Kite Android')).toBeInTheDocument();

    const installedSection = screen.getByTestId('installed-plugins-section');
    expect(within(installedSection).getByTestId('plugins-empty-state')).toBeInTheDocument();
    expect(within(installedSection).getByText('No extensions installed yet')).toBeInTheDocument();

    // Zero legacy 29-connector stubs or preview/unavailable badges
    expect(screen.queryByText(/@kite_agent/i)).not.toBeInTheDocument();
    expect(screen.queryByText('Stripe')).not.toBeInTheDocument();
    expect(screen.queryByTestId('legacy-connectors-section')).not.toBeInTheDocument();

    expect(screen.getByText('0 installed · 4 core')).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });
    expect(screen.getByText('0 instalados · 4 nativos')).toBeInTheDocument();
    expect(screen.getByText('Kite Core (Nativo)')).toBeInTheDocument();
  });

  it('defaults external host plugin roots switch to false and calls updateSettings on toggle', async () => {
    const user = userEvent.setup();
    render(<PluginsView />);

    const optInCard = screen.getByTestId('shared-roots-optin-card');
    expect(within(optInCard).getByText('Import external host plugins')).toBeInTheDocument();

    const toggle = within(optInCard).getByRole('switch', { name: 'Enable shared system roots' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');

    await user.click(toggle);

    expect(updateSettingsMock).toHaveBeenCalledWith({
      enableSharedSystemRoots: true,
      extraPluginDirs: [],
      autoStartUiSidecars: false,
    });
  });

  it('switches to Catalog tab from top tab bar and from empty state Browse Catalog button', async () => {
    const user = userEvent.setup();
    render(<PluginsView />);

    // Click "Browse Catalog" inside empty state
    await user.click(screen.getByRole('button', { name: 'Browse Catalog' }));

    expect(screen.getByRole('tab', { name: 'Catalog' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByLabelText('Search catalog')).toBeInTheDocument();

    // Switch back to Installed tab
    await user.click(screen.getByRole('tab', { name: 'Installed (0)' }));
    expect(screen.getByTestId('installed-plugins-section')).toBeInTheDocument();

    // Switch to Catalog via top tab
    await user.click(screen.getByRole('tab', { name: 'Catalog' }));
    expect(await screen.findByLabelText('Search catalog')).toBeInTheDocument();
  });
});

describe('PluginsView - Installed Plugin Filtering', () => {
  it('filters installed plugins by displayName, description, and capabilities', () => {
    const plugins = [
      makeInstalledPlugin({ dirId: 'alpha', displayName: 'Alpha Tools', description: 'CLI helper' }),
      makeInstalledPlugin({ dirId: 'beta', displayName: 'Beta Sync', description: 'Cloud sync' }),
    ];

    expect(filterInstalledPlugins(plugins, 'sync').map((p) => p.dirId)).toEqual(['beta']);
    expect(filterInstalledPlugins(plugins, '').map((p) => p.dirId)).toEqual(['alpha', 'beta']);
  });
});
