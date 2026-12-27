import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAppLocaleForTests } from '../../../lib/i18n';
import {
  batchPublishModHostSlices,
  getModHostSnapshot,
  resetModHostStoreForTests,
} from '../../../lib/mods/modHostContext';
import { MOD_INTENT_EVENT, type ModIntentEventDetail } from '../../../lib/mods/modIntentDispatcher';
import { hasModRenderer } from '../../../lib/mods/modRendererRegistry';
import { validateModManifest } from '../../../lib/mods/modSchema';
import type { KiteModManifest, ModParameterizedIntent, ModRuntimeDataContext } from '../../../lib/mods/modTypes';
import { registerBuiltInModRenderers } from '../registerBuiltInModRenderers';
import { ContextRadarMiniMod } from './ContextRadarMiniMod';
import { McpHubMiniMod } from './McpHubMiniMod';

const ipcMocks = vi.hoisted(() => ({
  invokeCommand: vi.fn(),
  listInstalledPlugins: vi.fn(),
  testPluginMcpServer: vi.fn(),
  installCustomMcp: vi.fn(),
  installCustomMcpServer: vi.fn(),
  loadContextMonitor: vi.fn(),
  refreshContextMonitor: vi.fn(),
  getCtxEconomyConfig: vi.fn(),
}));

vi.mock('../../../lib/ipc', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc')>('../../../lib/ipc');
  return {
    ...actual,
    invokeCommand: ipcMocks.invokeCommand,
  };
});

vi.mock('../../../lib/ipc/pluginRuntime', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc/pluginRuntime')>(
    '../../../lib/ipc/pluginRuntime'
  );
  return {
    ...actual,
    listInstalledPlugins: ipcMocks.listInstalledPlugins,
    testPluginMcpServer: ipcMocks.testPluginMcpServer,
    installCustomMcp: ipcMocks.installCustomMcp,
    installCustomMcpServer: ipcMocks.installCustomMcpServer,
  };
});

vi.mock('../../../lib/contextMonitor', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/contextMonitor')>(
    '../../../lib/contextMonitor'
  );
  return {
    ...actual,
    loadContextMonitor: ipcMocks.loadContextMonitor,
    refreshContextMonitor: ipcMocks.refreshContextMonitor,
  };
});

vi.mock('../../../lib/ipc/browser', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc/browser')>(
    '../../../lib/ipc/browser'
  );
  return {
    ...actual,
    getCtxEconomyConfig: ipcMocks.getCtxEconomyConfig,
  };
});

function makeLegacyContextRadarFixture(): KiteModManifest {
  const res = validateModManifest({
    schemaVersion: 2,
    id: 'context-radar',
    name: 'Context Radar',
    version: '1.0.0',
    description: 'Legacy Context Radar compatibility fixture.',
    author: 'Kite Code',
    minKiteVersion: '0.1.0',
    category: 'telemetry',
    runtimeKind: 'declarative',
    tags: ['context'],
    iconName: 'gauge',
    allowedRegions: ['right-dock', 'sidebar', 'status-bar'],
    defaultRegion: 'status-bar',
    allowedSlots: ['titlebar.pill', 'right-dock', 'sidebar.mod-dock', 'status-bar'],
    defaultSlots: ['titlebar.pill'],
    dataSources: ['workspace'],
    dataSlices: ['context', 'session'],
    widgets: [
      { id: 'ctx-pill', kind: 'status-pill', label: 'Context', dataKey: 'context.occupancyPct', tone: 'accent' },
    ],
  });
  if (!res.ok) throw new Error(`Invalid fixture: ${res.errors.join(', ')}`);
  return res.manifest;
}

async function loadModManifest(modId: string): Promise<KiteModManifest> {
  const fs = (await import(/* @vite-ignore */ ['node', 'fs'].join(':'))) as {
    readFileSync: (p: string, enc: 'utf8') => string;
  };
  let raw: string;
  try {
    raw = fs.readFileSync(`template-packs/mods/${modId}/mod.json`, 'utf8');
  } catch {
    if (modId === 'context-radar') return makeLegacyContextRadarFixture();
    throw new Error(`Missing manifest for ${modId}`);
  }
  const res = validateModManifest(JSON.parse(raw), new TextEncoder().encode(raw).byteLength);
  if (!res.ok) throw new Error(`Invalid manifest ${modId}: ${res.errors.join(', ')}`);
  return res.manifest;
}

const BASE_DATA: ModRuntimeDataContext = {
  workspaceName: 'kite',
  workspaceChangedCount: 0,
  agentsTotalCount: 1,
  agentsRunningCount: 1,
  agentsNeedsYouCount: 0,
  threadsTotalCount: 1,
  threadsActiveTitle: 'Mini-Mods Session',
  quotasSummaryPct: 60,
  quotasStatusTone: 'ok',
  quotasActiveLabel: 'Claude 60%',
  tasksPendingCount: 0,
  tasksInProgressCount: 1,
  tasksCompletedCount: 2,
  sessionElapsedLabel: '10m',
  skillsTotalCount: 3,
};

describe('Native Mini-Mods v4 (mcp-hub & context-radar — T7)', () => {
  let capturedIntents: ModParameterizedIntent[];
  let listener: (e: Event) => void;

  beforeEach(() => {
    localStorage.clear();
    resetAppLocaleForTests('en');
    resetModHostStoreForTests();
    registerBuiltInModRenderers();
    capturedIntents = [];
    listener = (e: Event) => {
      const detail = (e as CustomEvent<ModIntentEventDetail>).detail;
      if (detail?.intent) capturedIntents.push(detail.intent);
    };
    window.addEventListener(MOD_INTENT_EVENT, listener);

    ipcMocks.invokeCommand.mockResolvedValue({
      allServers: [
        {
          id: 'github:github',
          name: 'github',
          transport: 'http',
          status: 'connected',
          toolCount: 14,
          pluginId: 'github',
          latencyMs: 85,
        },
        {
          id: 'stripe:stripe',
          name: 'stripe',
          transport: 'http',
          status: 'needs_config',
          toolCount: 0,
          pluginId: 'stripe',
        },
      ],
    });
    ipcMocks.listInstalledPlugins.mockResolvedValue([]);
    ipcMocks.testPluginMcpServer.mockResolvedValue({
      serverId: 'github:github',
      ok: true,
      serverName: 'github',
      transport: 'http',
      toolCount: 2,
      toolNames: ['search_code', 'create_issue'],
      latencyMs: 62,
      error: null,
    });
    ipcMocks.installCustomMcpServer.mockResolvedValue({
      dirId: 'custom-fs',
      name: 'filesystem',
      enabled: true,
      mcpServers: [],
    });
    const sampleTotals = {
      requests: 12,
      rawTokens: 120_000,
      compressedTokens: 82_000,
      tokensSaved: 38_000,
      savingsPercent: 32,
      cacheHits: 9,
      cacheHitRate: 75,
    };
    ipcMocks.loadContextMonitor.mockResolvedValue({
      status: 'online',
      view: {
        session: sampleTotals,
        lifetime: sampleTotals,
      },
    });
    ipcMocks.refreshContextMonitor.mockResolvedValue({
      status: 'online',
      view: {
        session: { ...sampleTotals, requests: 13, cacheHitRate: 77 },
        lifetime: { ...sampleTotals, requests: 13, cacheHitRate: 77 },
      },
    });
    ipcMocks.getCtxEconomyConfig.mockResolvedValue({
      config: { enabled: true },
    });
  });

  afterEach(() => {
    window.removeEventListener(MOD_INTENT_EVENT, listener);
    resetAppLocaleForTests();
    vi.restoreAllMocks();
  });

  it('registers lazy renderers and validates mcp-hub and usage-insights manifests', async () => {
    const [mcpManifest, usageManifest] = await Promise.all([
      loadModManifest('mcp-hub'),
      loadModManifest('usage-insights'),
    ]);
    expect(mcpManifest.version).toBe('1.1.0');
    expect(mcpManifest.defaultSlots).toEqual(['titlebar.pill']);
    expect(usageManifest.defaultSlots).toContain('titlebar.pill');
    expect(mcpManifest.dataSlices).toContain('mcp');
    expect(usageManifest.dataSlices).toContain('context');
    expect(hasModRenderer('mcp-hub')).toBe(true);
    expect(hasModRenderer('context-radar')).toBe(true);
    expect(hasModRenderer('usage-insights')).toBe(true);
  });

  it('McpHubMiniMod lists real MCP servers, runs live connection probe, and opens Add Custom MCP modal', async () => {
    const user = userEvent.setup();
    const manifest = await loadModManifest('mcp-hub');

    render(
      <McpHubMiniMod
        manifest={manifest}
        region="right-dock"
        slot="titlebar.pill"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );

    expect(await screen.findByTestId('mcp-hub-server-github')).toHaveTextContent('14 tools');
    expect(screen.getByTestId('mcp-hub-server-stripe')).toHaveTextContent('Needs config');

    await user.click(screen.getByTestId('mcp-hub-test-github'));
    expect(ipcMocks.testPluginMcpServer).toHaveBeenCalledWith('github:github');
    expect(await screen.findByTestId('mcp-hub-test-notice')).toHaveTextContent('2 tools');

    await user.click(screen.getByTestId('mcp-hub-add-btn'));
    expect(await screen.findByTestId('add-custom-mcp-modal')).toBeInTheDocument();
  });

  it('McpHubMiniMod renders dock root, filters Ready/Issues, submits inline Add Server form, and projects status-bar pill', async () => {
    const user = userEvent.setup();
    const manifest = await loadModManifest('mcp-hub');

    const { rerender } = render(
      <McpHubMiniMod
        manifest={manifest}
        region="right-dock"
        slot="right-dock"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );

    expect(screen.getByTestId('mcp-hub-dock')).toBeInTheDocument();
    expect(screen.getByTestId('mcp-hub-content')).toBeInTheDocument();
    expect(await screen.findByTestId('mcp-hub-server-github')).toBeInTheDocument();
    expect(screen.getByTestId('mcp-hub-server-stripe')).toBeInTheDocument();

    await user.click(screen.getByTestId('mcp-hub-filter-ready'));
    expect(screen.getByTestId('mcp-hub-server-github')).toBeInTheDocument();
    expect(screen.queryByTestId('mcp-hub-server-stripe')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('mcp-hub-filter-issues'));
    expect(screen.queryByTestId('mcp-hub-server-github')).not.toBeInTheDocument();
    expect(screen.getByTestId('mcp-hub-server-stripe')).toBeInTheDocument();

    await user.click(screen.getByTestId('mcp-hub-filter-all'));
    expect(screen.getByTestId('mcp-hub-server-github')).toBeInTheDocument();

    // Open inline Add Server card, verify validation error, then submit valid stdio server
    await user.click(screen.getByTestId('mcp-hub-add-btn'));
    expect(await screen.findByTestId('add-custom-mcp-modal')).toBeInTheDocument();
    await user.click(screen.getByTestId('mcp-hub-add-submit'));
    expect(screen.getByTestId('mcp-hub-add-error')).toHaveTextContent('Enter a server name.');

    await user.type(screen.getByTestId('mcp-hub-add-name'), 'filesystem');
    await user.type(screen.getByTestId('mcp-hub-add-args'), '-y @modelcontextprotocol/server-filesystem');
    await user.click(screen.getByTestId('mcp-hub-add-submit'));
    await waitFor(() => {
      expect(ipcMocks.installCustomMcpServer).toHaveBeenCalledWith({
        name: 'filesystem',
        displayName: 'filesystem',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-filesystem'],
      });
    });
    expect(await screen.findByTestId('mcp-hub-test-notice')).toHaveTextContent('filesystem: added');

    // Status-bar pill projection
    rerender(
      <McpHubMiniMod
        manifest={manifest}
        region="status-bar"
        slot="status-bar"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );
    expect(screen.getByTestId('mcp-hub-statusbar')).toHaveTextContent('MCP1/2');
  });

  it('McpHubMiniMod deduplicates cross-provider MCP servers, ignores hashed session caches and disabled entries, and reports unique server count', async () => {
    const manifest = await loadModManifest('mcp-hub');
    ipcMocks.invokeCommand.mockResolvedValue({
      allServers: [
        {
          id: 'mcp:kite:kite-dispatch',
          name: 'kite-dispatch',
          provider: 'kite',
          transport: 'http',
          status: 'connected',
          toolCount: 16,
        },
        {
          id: 'mcp:codex:kite-dispatch',
          name: 'kite-dispatch',
          provider: 'codex',
          transport: 'toml',
          status: 'configured',
          toolCount: 0,
        },
        {
          id: 'mcp:antigravity:kite-dispatch_3619f333',
          name: 'kite-dispatch_3619f333',
          provider: 'antigravity',
          transport: 'native-schema',
          status: 'ready',
          toolCount: 16,
        },
        {
          id: 'mcp:antigravity:codegraph',
          name: 'codegraph',
          provider: 'antigravity',
          transport: 'stdio',
          status: 'configured',
          toolCount: 3,
        },
        {
          id: 'mcp:claude-code:codegraph',
          name: 'codegraph',
          provider: 'claude-code',
          transport: 'codegraph',
          status: 'configured',
          toolCount: 0,
        },
        {
          id: 'mcp:codex:codegraph',
          name: 'codegraph',
          provider: 'codex',
          transport: 'toml',
          status: 'configured',
          toolCount: 0,
        },
        {
          id: 'mcp:antigravity:context7_context7',
          name: 'context7_context7',
          provider: 'antigravity',
          transport: 'http',
          status: 'configured',
          toolCount: 2,
          pluginId: 'context7',
        },
        {
          id: 'mcp:cursor:context7',
          name: 'context7',
          provider: 'cursor',
          transport: 'https://mcp.context7.com/mcp',
          status: 'configured',
          toolCount: 0,
        },
        {
          id: 'mcp:opencode:remote-disabled',
          name: 'remote-disabled',
          provider: 'opencode',
          transport: 'https://mcp.example.com/sse',
          status: 'disabled',
          enabled: false,
          toolCount: 0,
        },
      ],
    });

    render(
      <McpHubMiniMod
        manifest={manifest}
        region="right-dock"
        slot="titlebar.pill"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );

    await waitFor(() => {
      const slice = getModHostSnapshot().mcp;
      expect(slice.totalCount).toBe(3);
      expect(slice.readyCount).toBe(3);
    });

    const slice = getModHostSnapshot().mcp;
    expect(slice.servers.map((s) => s.name)).toEqual(['kite-dispatch', 'codegraph', 'context7']);
    const codegraph = slice.servers.find((s) => s.name === 'codegraph');
    expect(codegraph?.toolCount).toBe(3);
    expect(codegraph?.providers).toEqual(['antigravity', 'claude-code', 'codex']);
    const ctx7 = slice.servers.find((s) => s.name === 'context7');
    expect(ctx7?.pluginId).toBe('context7');
    expect(ctx7?.toolCount).toBe(2);
    expect(screen.queryByTestId('mcp-hub-server-remote-disabled')).not.toBeInTheDocument();
    expect(screen.getByTestId('mcp-hub-summary')).toHaveTextContent('3/3 servers');
    expect(screen.getByTestId('mcp-hub-summary')).toHaveTextContent('21 tools');
  });

  it('ContextRadarMiniMod renders live thread occupancy, kite ctx savings, and dispatches one-click /compact', async () => {
    const user = userEvent.setup();
    const manifest = await loadModManifest('context-radar');

    act(() => {
      batchPublishModHostSlices({
        session: {
          workspaceId: 'ws-kite',
          workspaceName: 'kite',
          activeThreadId: 'th-1',
          activeThreadTitle: 'Mini-Mods Session',
          effectiveMode: 'chat',
          elapsedMinutes: 10,
          elapsedLabel: '10m',
          startedAtMs: Date.now() - 600_000,
        },
        threads: [
          { id: 'th-1', title: 'Mini-Mods Session', status: 'running', isActive: true, contextPct: 78 },
        ],
      });
    });

    const { rerender } = render(
      <ContextRadarMiniMod
        manifest={manifest}
        region="right-dock"
        slot="titlebar.pill"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('context-radar-pct-badge')).toHaveTextContent('78%');
      expect(screen.getByTestId('context-radar-saved')).toHaveTextContent('-32%');
    });

    await user.click(screen.getByTestId('context-radar-compact-btn'));
    expect(capturedIntents).toContainEqual({
      type: 'prompt.insert',
      text: '/compact',
      submit: true,
    });

    // Status-bar and sidebar projections render cleanly
    rerender(
      <ContextRadarMiniMod
        manifest={manifest}
        region="status-bar"
        slot="status-bar"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );
    expect(screen.getByTestId('context-radar-statusbar')).toHaveTextContent('CTX 78%');

    rerender(
      <ContextRadarMiniMod
        manifest={manifest}
        region="sidebar"
        slot="sidebar.mod-dock"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );
    expect(screen.getByTestId('context-radar-sidebar')).toBeInTheDocument();
  });
});
