import { describe, it, expect, beforeEach } from 'vitest';
import {
  DEFAULT_TABS,
  TAB_CONFIGS,
  STANDARD_MENU_TABS,
  STORAGE_KEY_TABS,
  loadInitialTabs,
  persistTabs,
  resolveTabDef,
  createTerminalDockTab,
  collectTerminalSessionIds,
  type DockTabItem,
} from './dockConfig';

describe('dockConfig agents anchor registration & migration', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('pins agents as the non-closable default anchor tab with Ctrl+Alt+S tooltip and removes dashboard', () => {
    expect(DEFAULT_TABS).toEqual([{ id: 'agents', kind: 'agents' }]);
    expect(TAB_CONFIGS.dashboard).toBeUndefined();
    expect(TAB_CONFIGS.subagents).toBeUndefined();
    expect(TAB_CONFIGS.agents).toBeDefined();
    expect(TAB_CONFIGS.agents.label).toBe('Agents');
    expect(TAB_CONFIGS.agents.closable).toBe(false);
    expect(TAB_CONFIGS.agents.tooltip).toContain('Ctrl+Alt+S');

    expect(STANDARD_MENU_TABS.some((t) => (t.kind as string) === 'dashboard')).toBe(false);
    expect(STANDARD_MENU_TABS.some((t) => (t.kind as string) === 'subagents')).toBe(false);
  });

  it('migrates persisted dashboard and subagents tabs from localStorage into a single pinned agents tab', () => {
    localStorage.setItem(
      STORAGE_KEY_TABS,
      JSON.stringify({
        tabs: [
          { id: 'dashboard', kind: 'dashboard' },
          { id: 'diffs', kind: 'diffs' },
          { id: 'subagents', kind: 'subagents' },
        ],
        selectedId: 'subagents',
      }),
    );

    const restored = loadInitialTabs();
    expect(restored.tabs.map((t) => ({ id: t.id, kind: t.kind }))).toEqual([
      { id: 'agents', kind: 'agents' },
      { id: 'diffs', kind: 'diffs' },
    ]);
    expect(restored.activeTabId).toBe('agents');
  });

  it('maps legacy dashboard selectedId to agents on restore', () => {
    localStorage.setItem(
      STORAGE_KEY_TABS,
      JSON.stringify({
        tabs: [
          { id: 'dashboard', kind: 'dashboard' },
          { id: 'files', kind: 'files' },
        ],
        selectedId: 'dashboard',
      }),
    );

    const restored = loadInitialTabs();
    expect(restored.tabs.map((t) => t.id)).toEqual(['agents', 'files']);
    expect(restored.activeTabId).toBe('agents');
  });
});

describe('dockConfig sidecar and mcp-app schema v5 persistence', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('persists schemaVersion 5 and restores sidecar and mcp-app tabs', () => {
    const tabs: DockTabItem[] = [
      { id: 'agents', kind: 'agents' },
      {
        id: 'sidecar:android-cli-plugin/device-hub',
        kind: 'sidecar',
        sidecarId: 'android-cli-plugin/device-hub',
        viewPath: '/?view=auxpane',
        title: 'Device Hub',
      },
      {
        id: 'mcp-app:demo',
        kind: 'mcp-app',
        title: 'Inspector',
        mcpAppSpec: {
          serverName: 'demo-server',
          toolName: 'inspect_state',
          resourceUri: 'ui://demo/inspector',
          title: 'Inspector',
        },
      },
    ];

    persistTabs(tabs, 'sidecar:android-cli-plugin/device-hub');

    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY_TABS) || '{}');
    expect(raw.schemaVersion).toBe(5);

    const restored = loadInitialTabs();
    expect(restored.activeTabId).toBe('sidecar:android-cli-plugin/device-hub');
    const sidecarTab = restored.tabs.find((t) => t.kind === 'sidecar');
    expect(sidecarTab).toMatchObject({
      id: 'sidecar:android-cli-plugin/device-hub',
      kind: 'sidecar',
      sidecarId: 'android-cli-plugin/device-hub',
      viewPath: '/?view=auxpane',
      title: 'Device Hub',
    });

    const mcpTab = restored.tabs.find((t) => t.kind === 'mcp-app');
    expect(mcpTab).toMatchObject({
      id: 'mcp-app:demo',
      kind: 'mcp-app',
      title: 'Inspector',
      mcpAppSpec: {
        serverName: 'demo-server',
        toolName: 'inspect_state',
        resourceUri: 'ui://demo/inspector',
        title: 'Inspector',
      },
    });
  });

  it('skips malformed sidecar and mcp-app entries on load while keeping agents anchor', () => {
    localStorage.setItem(
      STORAGE_KEY_TABS,
      JSON.stringify({
        schemaVersion: 5,
        tabs: [
          { id: 'sidecar:broken', kind: 'sidecar', sidecarId: '' },
          { id: 'mcp-app:broken', kind: 'mcp-app', mcpAppSpec: { serverName: 'only-server' } },
        ],
        selectedId: 'sidecar:broken',
      }),
    );

    const restored = loadInitialTabs();
    expect(restored.tabs).toEqual([{ id: 'agents', kind: 'agents' }]);
    expect(restored.activeTabId).toBe('agents');
  });

  it('resolves dynamic labels, tooltips, and icons for sidecar and mcp-app tabs', () => {
    const sidecarDef = resolveTabDef({
      id: 'sidecar:android-cli-plugin/device-hub',
      kind: 'sidecar',
      sidecarId: 'android-cli-plugin/device-hub',
      title: 'Device Hub',
    });
    expect(sidecarDef.label).toBe('Device Hub');
    expect(sidecarDef.tooltip).toBe('Device Hub (android-cli-plugin/device-hub)');
    expect(sidecarDef.closable).toBe(true);
    expect(sidecarDef.renderIcon()).toBeTruthy();

    const fallbackSidecarDef = resolveTabDef({
      id: 'sidecar:echo-plugin/echo-ui',
      kind: 'sidecar',
      sidecarId: 'echo-plugin/echo-ui',
    });
    expect(fallbackSidecarDef.label).toBe('echo-ui');

    const mcpDef = resolveTabDef({
      id: 'mcp-app:ui',
      kind: 'mcp-app',
      mcpAppSpec: {
        serverName: 'weather',
        toolName: 'show_radar',
        resourceUri: 'ui://weather/radar',
      },
    });
    expect(mcpDef.label).toBe('show_radar');
    expect(mcpDef.tooltip).toBe('show_radar (weather)');
    expect(mcpDef.closable).toBe(true);
    expect(mcpDef.renderIcon()).toBeTruthy();
  });

  it('derives menu tabs strictly as files/diffs/terminal and prunes persisted browser and voice-transcript tabs from RightDock', async () => {
    const { VALID_TAB_KINDS } = await import('./dockConfig');
    const { builtInPanelRegistry } = await import('../../lib/panels/builtInPanels');

    expect(STANDARD_MENU_TABS.map((t) => t.kind)).toEqual(['files', 'diffs', 'terminal', 'mobile']);
    expect(STANDARD_MENU_TABS.map((t) => t.kind)).toEqual(
      builtInPanelRegistry.getStandardMenuPanels().map((p) => p.kind)
    );
    expect(Array.from(VALID_TAB_KINDS).sort()).toEqual(
      Array.from(builtInPanelRegistry.getValidTabKinds()).sort()
    );

    localStorage.setItem(
      STORAGE_KEY_TABS,
      JSON.stringify({
        schemaVersion: 5,
        tabs: [
          { id: 'agents', kind: 'agents' },
          { id: 'browser', kind: 'browser' },
          { id: 'voice-transcript', kind: 'voice-transcript' },
          { id: 'diffs', kind: 'diffs' },
        ],
        selectedId: 'browser',
      }),
    );

    const restored = loadInitialTabs();
    expect(restored.tabs.map((t) => t.kind)).toEqual(['agents', 'diffs']);
    expect(restored.activeTabId).toBe('agents');
  });

  it('creates sequential multi-instance terminal tabs and round-trips them through storage', () => {
    const first = createTerminalDockTab(DEFAULT_TABS, { sessionId: 'dock-term-1' });
    expect(first).toMatchObject({
      id: 'terminal:dock-term-1',
      kind: 'terminal',
      title: 'Terminal',
      terminalSessionId: 'dock-term-1',
      terminalEngine: 'powershell',
    });

    const second = createTerminalDockTab([...DEFAULT_TABS, first], {
      sessionId: 'dock-term-2',
      engine: 'gentle-shell',
    });
    expect(second).toMatchObject({
      id: 'terminal:dock-term-2',
      kind: 'terminal',
      title: 'Terminal 2',
      terminalSessionId: 'dock-term-2',
      terminalEngine: 'gentle-shell',
    });

    const third = createTerminalDockTab([...DEFAULT_TABS, first, second], {
      sessionId: 'dock-term-3',
    });
    expect(third.title).toBe('Terminal 3');

    // Closing Terminal 2 reuses the lowest available sequential label on the next creation
    const reused = createTerminalDockTab([...DEFAULT_TABS, first, third], {
      sessionId: 'dock-term-4',
    });
    expect(reused.title).toBe('Terminal 2');

    const tabs: DockTabItem[] = [...DEFAULT_TABS, first, second];
    expect(collectTerminalSessionIds(tabs)).toEqual(['dock-term-1', 'dock-term-2']);

    persistTabs(tabs, second.id);
    const restored = loadInitialTabs();
    expect(restored.activeTabId).toBe(second.id);
    expect(restored.tabs.filter((t) => t.kind === 'terminal')).toEqual([
      expect.objectContaining({
        id: 'terminal:dock-term-1',
        title: 'Terminal',
        terminalSessionId: 'dock-term-1',
        terminalEngine: 'powershell',
      }),
      expect.objectContaining({
        id: 'terminal:dock-term-2',
        title: 'Terminal 2',
        terminalSessionId: 'dock-term-2',
        terminalEngine: 'gentle-shell',
      }),
    ]);
  });
});
