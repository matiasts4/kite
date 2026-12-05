import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  PANEL_COMMAND_EVENT,
  dispatchPanelCommand,
  subscribePanelCommands,
  validatePanelCommand,
  panelCommandFromUiRequest,
  uiNavigateFromPanelCommand,
  openPanelInRegion,
  closePanelInRegion,
  togglePanelInRegion,
  toggleRegionDock,
  type ResolvedPanelCommand,
} from './panelCommands';
import {
  OPEN_RIGHT_DOCK_BROWSER_EVENT,
  openBrowserInRightDock,
  consumePendingBrowserRequest,
} from '../terminalLinkNav';
import {
  OPEN_RIGHT_DOCK_DIFFS_EVENT,
  OPEN_DIFFS_EVENT,
  openDiffsInRightDock,
  consumePendingDiffPreview,
} from '../diffPreviewNav';
import {
  OPEN_RIGHT_DOCK_FILE_EVENT,
  openFileInRightDock,
  consumePendingFilePreview,
} from '../filePreviewNav';
import {
  OPEN_RIGHT_DOCK_SIDECAR_EVENT,
  openSidecarInRightDock,
  consumePendingSidecarRequest,
} from '../sidecarNav';

describe('panelCommands unified command bus', () => {
  beforeEach(() => {
    consumePendingBrowserRequest();
    consumePendingDiffPreview();
    consumePendingFilePreview();
    consumePendingSidecarRequest();
  });

  it('validates commands against PanelRegistry and rejects invalid panelIds, regions, or closing pinned panels', () => {
    expect(validatePanelCommand({ type: 'panel.open', panelId: 'diffs' })).toMatchObject({
      ok: true,
      panelId: 'diffs',
    });

    expect(validatePanelCommand({ type: 'panel.open', panelId: 'subagents' })).toMatchObject({
      ok: true,
      panelId: 'agents',
    });

    expect(validatePanelCommand({ type: 'panel.open', panelId: 'odd-tracker' })).toMatchObject({
      ok: true,
      panelId: 'odd-tracker',
    });

    expect(validatePanelCommand({ type: 'panel.open', panelId: 'focusTimer' })).toEqual({
      ok: false,
      reason: 'unknown-panel',
    });

    expect(validatePanelCommand({ type: 'panel.open', panelId: 'unknown-xyz' })).toEqual({
      ok: false,
      reason: 'unknown-panel',
    });

    expect(
      validatePanelCommand({ type: 'panel.open', panelId: 'diffs', region: 'main-stage' })
    ).toEqual({
      ok: false,
      reason: 'region-not-allowed',
    });

    expect(validatePanelCommand({ type: 'panel.close', panelId: 'agents' })).toEqual({
      ok: false,
      reason: 'panel-pinned',
    });

    expect(validatePanelCommand({ type: 'dock.toggle' })).toMatchObject({
      ok: true,
    });
  });

  it('dispatches valid commands on PANEL_COMMAND_EVENT and skips invalid commands', () => {
    const received: ResolvedPanelCommand[] = [];
    const unsubscribe = subscribePanelCommands((cmd) => {
      received.push(cmd);
    });

    const bad = dispatchPanelCommand({ type: 'panel.open', panelId: 'non-existent' });
    expect(bad.ok).toBe(false);
    expect(received).toHaveLength(0);

    const good = dispatchPanelCommand({
      type: 'panel.toggle',
      panelId: 'diffs',
      region: 'right-dock',
    });
    expect(good.ok).toBe(true);
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      type: 'panel.toggle',
      panelId: 'diffs',
      region: 'right-dock',
    });

    unsubscribe();
    dispatchPanelCommand({ type: 'dock.toggle', visible: true });
    expect(received).toHaveLength(1);
  });

  it('keeps legacy *Nav.ts callers 100% compatible while bridging to the unified command bus', () => {
    const commands: ResolvedPanelCommand[] = [];
    const unsubscribe = subscribePanelCommands((cmd) => commands.push(cmd));

    const browserListener = vi.fn();
    const diffsListener = vi.fn();
    const diffsLegacyListener = vi.fn();
    const fileListener = vi.fn();
    const sidecarListener = vi.fn();

    window.addEventListener(OPEN_RIGHT_DOCK_BROWSER_EVENT, browserListener);
    window.addEventListener(OPEN_RIGHT_DOCK_DIFFS_EVENT, diffsListener);
    window.addEventListener(OPEN_DIFFS_EVENT, diffsLegacyListener);
    window.addEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, fileListener);
    window.addEventListener(OPEN_RIGHT_DOCK_SIDECAR_EVENT, sidecarListener);

    openBrowserInRightDock({ url: 'https://kite.dev', workspaceId: 'ws-1' });
    openDiffsInRightDock({ workspaceId: 'ws-1', selectedPath: 'src/App.tsx' });
    openFileInRightDock({ candidate: 'src/main.ts', workspaceId: 'ws-1' });
    openSidecarInRightDock({ sidecarId: 'plugin/ui', viewPath: '/panel', title: 'Plugin UI' });

    expect(browserListener).toHaveBeenCalledTimes(1);
    expect(diffsListener).toHaveBeenCalledTimes(1);
    expect(diffsLegacyListener).toHaveBeenCalledTimes(1);
    expect(fileListener).toHaveBeenCalledTimes(1);
    expect(sidecarListener).toHaveBeenCalledTimes(1);

    expect(commands.map((c) => (c.type === 'dock.toggle' ? c.type : c.panelId))).toEqual([
      'browser',
      'diffs',
      'files',
      'sidecar',
    ]);

    expect(consumePendingBrowserRequest()).toMatchObject({ url: 'https://kite.dev' });
    expect(consumePendingDiffPreview()).toMatchObject({ selectedPath: 'src/App.tsx' });
    expect(consumePendingFilePreview()).toMatchObject({ candidate: 'src/main.ts' });
    expect(consumePendingSidecarRequest()).toMatchObject({ sidecarId: 'plugin/ui' });

    window.removeEventListener(OPEN_RIGHT_DOCK_BROWSER_EVENT, browserListener);
    window.removeEventListener(OPEN_RIGHT_DOCK_DIFFS_EVENT, diffsListener);
    window.removeEventListener(OPEN_DIFFS_EVENT, diffsLegacyListener);
    window.removeEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, fileListener);
    window.removeEventListener(OPEN_RIGHT_DOCK_SIDECAR_EVENT, sidecarListener);
    unsubscribe();
  });

  it('maps between UI Bus navigate-view requests and panelCommands cleanly', () => {
    const diffsCmd = panelCommandFromUiRequest('navigate-view', {
      view: 'diffs',
      workspaceId: 'ws-2',
    });
    expect(diffsCmd).toEqual({
      type: 'panel.open',
      panelId: 'diffs',
      region: 'right-dock',
      source: 'ui-bus',
      payload: { view: 'diffs', workspaceId: 'ws-2' },
    });

    const tasksCmd = panelCommandFromUiRequest('navigate-view', {
      view: 'tasks',
      taskId: 't-42',
    });
    expect(tasksCmd).toEqual({
      type: 'panel.open',
      panelId: 'tasks',
      region: 'right-dock',
      source: 'ui-bus',
      payload: { view: 'tasks', taskId: 't-42' },
    });

    expect(panelCommandFromUiRequest('navigate-view', { view: 'settings' })).toBeNull();

    expect(uiNavigateFromPanelCommand({ type: 'panel.open', panelId: 'diffs' })).toEqual({
      view: 'diffs',
    });
    expect(uiNavigateFromPanelCommand({ type: 'panel.open', panelId: 'tasks' })).toEqual({
      view: 'tasks',
    });
    expect(uiNavigateFromPanelCommand({ type: 'panel.open', panelId: 'files' })).toEqual({
      view: 'code',
    });
  });

  it('exposes PANEL_COMMAND_EVENT constant', () => {
    expect(PANEL_COMMAND_EVENT).toBe('kite:panel-command');
  });

  it('validates and dispatches bottom-drawer commands via region helpers', () => {
    const received: ResolvedPanelCommand[] = [];
    const unsubscribe = subscribePanelCommands((cmd) => received.push(cmd));

    try {
      const opened = openPanelInRegion('terminal', 'bottom-drawer', {
        source: 'layout-seed',
        payload: { cwd: '/repo' },
      });
      expect(opened.ok).toBe(true);
      if (opened.ok) {
        expect(opened.command).toMatchObject({
          type: 'panel.open',
          panelId: 'terminal',
          region: 'bottom-drawer',
          source: 'layout-seed',
        });
      }

      // Disallowed panel in bottom-drawer is rejected without firing event
      const disallowed = openPanelInRegion('prompts', 'bottom-drawer');
      expect(disallowed).toMatchObject({ ok: false, reason: 'region-not-allowed' });

      // Closing agents is allowed in bottom-drawer (only pinned in right-dock defaultRegion)
      const closeAgentsBottom = closePanelInRegion('agents', 'bottom-drawer');
      expect(closeAgentsBottom.ok).toBe(true);
      const closeAgentsRight = closePanelInRegion('agents', 'right-dock');
      expect(closeAgentsRight).toMatchObject({ ok: false, reason: 'panel-pinned' });

      const toggledPanel = togglePanelInRegion('diffs', 'bottom-drawer');
      expect(toggledPanel.ok).toBe(true);

      const toggledDock = toggleRegionDock('bottom-drawer', { visible: true, source: 'titlebar' });
      expect(toggledDock.ok).toBe(true);
      if (toggledDock.ok) {
        expect(toggledDock.command).toMatchObject({
          type: 'dock.toggle',
          region: 'bottom-drawer',
          visible: true,
        });
      }

      expect(received).toHaveLength(4);
      expect(received.map((c) => `${c.type}:${c.region}`)).toEqual([
        'panel.open:bottom-drawer',
        'panel.close:bottom-drawer',
        'panel.toggle:bottom-drawer',
        'dock.toggle:bottom-drawer',
      ]);
    } finally {
      unsubscribe();
    }
  });
});
