import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { InstalledPluginDrawer } from './InstalledPluginDrawer';
import * as pluginRuntime from '../../../lib/ipc/pluginRuntime';
import { resetAppLocaleForTests } from '../../../lib/i18n';

vi.mock('../../../lib/ipc/pluginRuntime', () => ({
  fetchSidecarLogs: vi.fn(),
  getPluginConfig: vi.fn(),
  savePluginConfig: vi.fn(),
  testPluginMcpServer: vi.fn(),
}));

function makePlugin(
  overrides: Partial<pluginRuntime.PluginRecordDto> = {},
): pluginRuntime.PluginRecordDto {
  return {
    dirId: 'demo-plugin',
    name: 'demo-plugin',
    displayName: 'Demo Plugin',
    description: 'Generic configurable plugin',
    version: '1.0.0',
    keywords: [],
    suggestedPrompts: [],
    source: 'globalKite',
    format: 'native',
    rootPath: '/plugins/demo-plugin',
    enabled: true,
    canUninstall: true,
    hasHooks: false,
    skills: [],
    ruleNames: [],
    agentSlugs: [],
    mcpServers: [
      {
        id: 'demo-plugin_api',
        serverName: 'api',
        transport: 'http',
        needsConfig: true,
      },
    ],
    sidecars: [],
    configSchema: [
      {
        key: 'API_KEY',
        label: 'API Key',
        description: 'Secret key for upstream API',
        secret: true,
        required: true,
      },
      {
        key: 'ENDPOINT',
        label: 'Endpoint',
        secret: false,
        required: false,
        defaultValue: 'https://api.example.com/mcp',
      },
    ],
    missingRequiredConfig: ['API_KEY'],
    ...overrides,
  };
}

describe('InstalledPluginDrawer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAppLocaleForTests('en');
  });

  afterEach(() => {
    resetAppLocaleForTests();
    vi.restoreAllMocks();
  });

  it('loads and renders generic configSchema fields, masks secrets, and saves/clears values', async () => {
    vi.mocked(pluginRuntime.getPluginConfig).mockResolvedValue([
      {
        key: 'API_KEY',
        label: 'API Key',
        description: 'Secret key for upstream API',
        secret: true,
        required: true,
        isSet: true,
        value: null,
      },
      {
        key: 'ENDPOINT',
        label: 'Endpoint',
        secret: false,
        required: false,
        defaultValue: 'https://api.example.com/mcp',
        isSet: true,
        value: 'https://custom.example.com/mcp',
      },
    ]);

    vi.mocked(pluginRuntime.savePluginConfig).mockResolvedValue({
      dirId: 'demo-plugin',
      missingRequiredConfig: [],
      fields: [
        {
          key: 'API_KEY',
          label: 'API Key',
          secret: true,
          required: true,
          isSet: true,
          value: null,
        },
        {
          key: 'ENDPOINT',
          label: 'Endpoint',
          secret: false,
          required: false,
          isSet: true,
          value: 'https://next.example.com/mcp',
        },
      ],
    });

    const onPluginsUpdated = vi.fn().mockResolvedValue(undefined);

    render(
      <InstalledPluginDrawer
        plugin={makePlugin()}
        isOpen={true}
        onClose={vi.fn()}
        onToggleEnabled={vi.fn().mockResolvedValue(undefined)}
        onSidecarAction={vi.fn().mockResolvedValue({} as pluginRuntime.SidecarStatusSnapshot)}
        onUninstall={vi.fn().mockResolvedValue(undefined)}
        onPluginsUpdated={onPluginsUpdated}
        agents={[]}
        isPluginEnabledForAgent={() => false}
        onTogglePluginForAgent={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const apiKeyInput = (await screen.findByTestId('plugin-cfg-input-API_KEY')) as HTMLInputElement;
    expect(apiKeyInput.type).toBe('password');
    expect(apiKeyInput.placeholder).toBe('Leave blank to keep current value');
    expect(screen.getByTestId('plugin-cfg-status-API_KEY').textContent).toBe('Configured');

    const endpointInput = screen.getByTestId('plugin-cfg-input-ENDPOINT') as HTMLInputElement;
    expect(endpointInput.type).toBe('text');
    expect(endpointInput.value).toBe('https://custom.example.com/mcp');

    fireEvent.change(apiKeyInput, { target: { value: 'sk-new-secret' } });
    fireEvent.change(endpointInput, { target: { value: 'https://next.example.com/mcp' } });
    fireEvent.click(screen.getByTestId('plugin-cfg-save-btn'));

    await waitFor(() => {
      expect(pluginRuntime.savePluginConfig).toHaveBeenCalledWith('demo-plugin', {
        API_KEY: 'sk-new-secret',
        ENDPOINT: 'https://next.example.com/mcp',
      });
    });
    expect(onPluginsUpdated).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId('plugin-cfg-saved-notice')).toBeTruthy();

    fireEvent.click(screen.getByTestId('plugin-cfg-clear-API_KEY'));
    await waitFor(() => {
      expect(pluginRuntime.savePluginConfig).toHaveBeenCalledWith(
        'demo-plugin',
        {},
        ['API_KEY']
      );
    });
  });

  it('displays needsConfig warning and runs MCP connection probe inline', async () => {
    vi.mocked(pluginRuntime.getPluginConfig).mockResolvedValue([]);
    vi.mocked(pluginRuntime.testPluginMcpServer)
      .mockResolvedValueOnce({
        serverId: 'demo-plugin_api',
        serverName: 'api',
        ok: true,
        transport: 'http',
        toolCount: 16,
        toolNames: ['generate_screen'],
        latencyMs: 240,
        message: 'Connected (16 tool(s) discovered).',
      })
      .mockResolvedValueOnce({
        serverId: 'demo-plugin_api',
        serverName: 'api',
        ok: false,
        transport: 'http',
        toolCount: 0,
        toolNames: [],
        latencyMs: 55,
        message: 'HTTP 401 Unauthorized',
      });

    render(
      <InstalledPluginDrawer
        plugin={makePlugin()}
        isOpen={true}
        onClose={vi.fn()}
        onToggleEnabled={vi.fn().mockResolvedValue(undefined)}
        onSidecarAction={vi.fn().mockResolvedValue({} as pluginRuntime.SidecarStatusSnapshot)}
        onUninstall={vi.fn().mockResolvedValue(undefined)}
        agents={[]}
        isPluginEnabledForAgent={() => false}
        onTogglePluginForAgent={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.getByTestId('plugin-mcp-needs-config-demo-plugin_api')).toBeTruthy();

    fireEvent.click(screen.getByTestId('plugin-mcp-test-demo-plugin_api'));
    const okResult = await screen.findByTestId('plugin-mcp-result-demo-plugin_api');
    expect(okResult.textContent).toBe('Connected · 16 tools (240 ms)');

    fireEvent.click(screen.getByTestId('plugin-mcp-test-demo-plugin_api'));
    await waitFor(() => {
      expect(screen.getByTestId('plugin-mcp-result-demo-plugin_api').textContent).toContain(
        'HTTP 401 Unauthorized'
      );
    });
  });
});
