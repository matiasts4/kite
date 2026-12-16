import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PluginSetupModal } from './PluginSetupModal';
import { AddCustomMcpModal, parseShellArgs } from './AddCustomMcpModal';
import type { PluginRecordDto } from '../../../lib/ipc/pluginRuntime';

const mocks = vi.hoisted(() => ({
  getPluginConfig: vi.fn(),
  savePluginConfig: vi.fn(),
  testPluginMcpServer: vi.fn(),
  installCustomMcpServer: vi.fn(),
}));

vi.mock('../../../lib/ipc/pluginRuntime', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc/pluginRuntime')>(
    '../../../lib/ipc/pluginRuntime',
  );
  return {
    ...actual,
    getPluginConfig: mocks.getPluginConfig,
    savePluginConfig: mocks.savePluginConfig,
    testPluginMcpServer: mocks.testPluginMcpServer,
    installCustomMcpServer: mocks.installCustomMcpServer,
  };
});

function makePlugin(overrides: Partial<PluginRecordDto> = {}): PluginRecordDto {
  return {
    dirId: 'linear',
    name: 'linear',
    displayName: 'Linear',
    description: 'Linear MCP connector',
    version: '1.1.0',
    author: 'Linear',
    homepage: 'https://linear.app',
    repository: 'https://github.com/linear/linear',
    license: 'MIT',
    keywords: ['linear', 'mcp'],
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
    mcpServers: [
      { id: 'linear_linear', serverName: 'linear', transport: 'http', needsConfig: true },
    ],
    sidecars: [],
    configSchema: [
      {
        key: 'LINEAR_API_KEY',
        label: 'Linear API Key',
        description: 'Personal API key',
        placeholder: 'lin_api_...',
        secret: true,
        required: true,
      },
    ],
    missingRequiredConfig: ['LINEAR_API_KEY'],
    ...overrides,
  };
}

describe('parseShellArgs', () => {
  it('splits whitespace and preserves quoted strings', () => {
    expect(parseShellArgs('-y @modelcontextprotocol/server-sqlite "C:\\Program Files\\db.sqlite"')).toEqual([
      '-y',
      '@modelcontextprotocol/server-sqlite',
      'C:\\Program Files\\db.sqlite',
    ]);
  });
});

describe('PluginSetupModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('saves required config and enables live MCP connection testing', async () => {
    const plugin = makePlugin();
    mocks.getPluginConfig.mockResolvedValue([
      {
        key: 'LINEAR_API_KEY',
        label: 'Linear API Key',
        description: 'Personal API key',
        placeholder: 'lin_api_...',
        secret: true,
        required: true,
        isSet: false,
        value: null,
      },
    ]);
    mocks.savePluginConfig.mockResolvedValue({
      fields: [
        {
          key: 'LINEAR_API_KEY',
          label: 'Linear API Key',
          description: 'Personal API key',
          placeholder: 'lin_api_...',
          secret: true,
          required: true,
          isSet: true,
          value: null,
        },
      ],
      plugins: [makePlugin({ missingRequiredConfig: [] })],
    });
    mocks.testPluginMcpServer.mockResolvedValue({
      serverId: 'linear_linear',
      serverName: 'linear',
      ok: true,
      transport: 'http',
      toolCount: 4,
      toolNames: ['list_issues', 'create_issue', 'get_issue', 'update_issue'],
      latencyMs: 55,
      message: 'Connected (4 tool(s) discovered).',
    });

    const onConfigured = vi.fn();
    render(
      <PluginSetupModal
        open={true}
        plugin={plugin}
        onClose={vi.fn()}
        onConfigured={onConfigured}
      />,
    );

    const input = await screen.findByTestId('plugin-setup-input-LINEAR_API_KEY');
    const testBtnBefore = screen.getByTestId('plugin-setup-test-linear_linear') as HTMLButtonElement;
    expect(testBtnBefore.disabled).toBe(true);

    fireEvent.change(input, { target: { value: 'lin_api_live_secret' } });
    fireEvent.click(screen.getByTestId('plugin-setup-save-btn'));

    await waitFor(() => {
      expect(mocks.savePluginConfig).toHaveBeenCalledWith(
        'linear',
        { LINEAR_API_KEY: 'lin_api_live_secret' },
        undefined,
        undefined,
      );
    });
    expect(onConfigured).toHaveBeenCalled();

    const testBtnAfter = screen.getByTestId('plugin-setup-test-linear_linear') as HTMLButtonElement;
    expect(testBtnAfter.disabled).toBe(false);

    fireEvent.click(testBtnAfter);
    await waitFor(() => {
      expect(mocks.testPluginMcpServer).toHaveBeenCalledWith('linear_linear', undefined);
    });
    expect(await screen.findByTestId('plugin-setup-test-result-linear_linear')).toHaveTextContent(
      '4',
    );
  });
});

describe('AddCustomMcpModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('installs a stdio custom MCP server and lets the user test it immediately', async () => {
    mocks.installCustomMcpServer.mockResolvedValue(
      makePlugin({
        dirId: 'my-memory',
        name: 'my-memory',
        displayName: 'My Memory',
        mcpServers: [
          { id: 'my-memory_my-memory', serverName: 'my-memory', transport: 'stdio', needsConfig: false },
        ],
        configSchema: [],
        missingRequiredConfig: [],
      }),
    );

    const onInstalled = vi.fn();
    render(<AddCustomMcpModal open={true} onClose={vi.fn()} onInstalled={onInstalled} />);

    fireEvent.change(screen.getByTestId('custom-mcp-name-input'), {
      target: { value: 'My Memory' },
    });
    fireEvent.change(screen.getByTestId('custom-mcp-command-input'), {
      target: { value: 'npx' },
    });
    fireEvent.change(screen.getByTestId('custom-mcp-args-input'), {
      target: { value: '-y @modelcontextprotocol/server-memory' },
    });

    fireEvent.click(screen.getByTestId('custom-mcp-submit-btn'));

    await waitFor(() => {
      expect(mocks.installCustomMcpServer).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'My Memory',
          transport: 'stdio',
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-memory'],
        }),
        undefined,
      );
    });
    expect(onInstalled).toHaveBeenCalled();
    expect(await screen.findByTestId('custom-mcp-success-view')).toBeInTheDocument();
  });

  it('supports pasting raw mcpServers JSON', async () => {
    mocks.installCustomMcpServer.mockResolvedValue(
      makePlugin({
        dirId: 'docs-http',
        name: 'docs-http',
        displayName: 'Docs Http',
        mcpServers: [
          { id: 'docs-http_docs-http', serverName: 'docs-http', transport: 'http', needsConfig: false },
        ],
        configSchema: [],
        missingRequiredConfig: [],
      }),
    );

    render(<AddCustomMcpModal open={true} onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole('tab', { name: /paste json/i }));
    fireEvent.change(screen.getByTestId('custom-mcp-json-input'), {
      target: {
        value: JSON.stringify({ mcpServers: { 'docs-http': { url: 'https://docs.example.com/mcp' } } }),
      },
    });
    fireEvent.click(screen.getByTestId('custom-mcp-submit-btn'));

    await waitFor(() => {
      expect(mocks.installCustomMcpServer).toHaveBeenCalledWith(
        expect.objectContaining({
          transport: 'json',
        }),
        undefined,
      );
    });
  });
});
