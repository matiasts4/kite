import { describe, it, expect } from 'vitest';
import {
  createPanelRegistry,
  type PanelDefinition,
} from './panelRegistry';
import {
  BUILT_IN_PANELS,
  builtInPanelRegistry,
} from './builtInPanels';

describe('PanelRegistry & builtInPanels', () => {
  it('registers all 15 first-party built-in RightDock surfaces and extension hosts (zero legacy app:* built-ins)', () => {
    const ids = builtInPanelRegistry.list().map((p) => p.id);
    expect(ids).toEqual([
      'agents',
      'browser',
      'files',
      'diffs',
      'terminal',
      'mobile',
      'tasks',
      'prompts',
      'voice-transcript',
      'quotas',
      'skills',
      'odd-tracker',
      'project-roadmap',
      'show',
      'sidecar',
      'mcp-app',
      'mod',
    ]);
    expect(BUILT_IN_PANELS).toHaveLength(17);
  });

  it('enforces a closed, frozen first-party trust boundary', () => {
    expect(Object.isFrozen(builtInPanelRegistry)).toBe(true);
    expect(Object.isFrozen(BUILT_IN_PANELS)).toBe(true);
    expect((builtInPanelRegistry as unknown as Record<string, unknown>).register).toBeUndefined();
    expect((builtInPanelRegistry as unknown as Record<string, unknown>).unregister).toBeUndefined();

    expect(() =>
      createPanelRegistry([
        {
          id: 'dup',
          kind: 'browser',
          title: 'A',
          iconName: 'globe',
          category: 'tool',
          allowMultiple: false,
          allowedRegions: ['right-dock'],
          defaultRegion: 'right-dock',
        },
        {
          id: 'dup',
          kind: 'files',
          title: 'B',
          iconName: 'folder',
          category: 'workspace',
          allowMultiple: false,
          allowedRegions: ['right-dock'],
          defaultRegion: 'right-dock',
        },
      ])
    ).toThrow(/Duplicate panel definition id/i);

    expect(() =>
      createPanelRegistry([
        {
          id: 'bad-region',
          kind: 'browser',
          title: 'Bad',
          iconName: 'globe',
          category: 'tool',
          allowMultiple: false,
          allowedRegions: ['right-dock'],
          defaultRegion: 'main-stage',
        } as PanelDefinition,
      ])
    ).toThrow(/defaultRegion/i);
  });

  it('derives standard menu tabs strictly as files, diffs, and terminal plus pinned agents', () => {
    const standard = builtInPanelRegistry.getStandardMenuPanels();
    expect(standard.map((p) => p.kind)).toEqual([
      'files',
      'diffs',
      'terminal',
      'mobile',
    ]);

    const pinned = builtInPanelRegistry.getPinnedPanels();
    expect(pinned.map((p) => p.id)).toEqual(['agents']);
  });

  it('sanitizes stored tabs, migrates legacy dashboard/subagents, and rejects invalid entries', () => {
    const result = builtInPanelRegistry.sanitizeStoredTabs(
      [
        { id: 'dashboard', kind: 'dashboard' },
        { id: 'files', kind: 'files' },
        { id: 'subagents', kind: 'subagents' },
        { id: 'unknown', kind: 'evil-eval-panel' },
        { id: 'app-bad', kind: 'app', appId: 'not-real' },
        { id: 'app-focusTimer', kind: 'app', appId: 'focusTimer' },
        { id: 'sidecar-bad', kind: 'sidecar', sidecarId: '   ' },
        {
          id: 'sidecar:android-cli-plugin/device-hub',
          kind: 'sidecar',
          sidecarId: 'android-cli-plugin/device-hub',
          viewPath: '/?view=aux',
          title: 'Device Hub',
        },
        {
          id: 'mcp-app:demo',
          kind: 'mcp-app',
          mcpAppSpec: {
            serverName: 'demo',
            toolName: 'inspect',
            resourceUri: 'ui://demo/inspect',
          },
        },
        { id: 'files', kind: 'files' },
      ],
      'subagents'
    );

    expect(result.activeTabId).toBe('agents');
    expect(result.tabs.map((t) => t.id)).toEqual([
      'agents',
      'files',
      'sidecar:android-cli-plugin/device-hub',
      'mcp-app:demo',
    ]);
  });

  it('resolves tab labels, tooltips, closable flags, and icons from definitions', () => {
    const agentsDef = builtInPanelRegistry.resolveTabDef({
      id: 'agents',
      kind: 'agents',
    });
    expect(agentsDef.label).toBe('Agents');
    expect(agentsDef.tooltip).toContain('Ctrl+Alt+S');
    expect(agentsDef.closable).toBe(false);
    expect(agentsDef.renderIcon()).toBeTruthy();

    const voiceDef = builtInPanelRegistry.resolveTabDef({
      id: 'voice-transcript',
      kind: 'voice-transcript',
    });
    expect(voiceDef.label).toBe('Voz');
    expect(voiceDef.tooltip).toBe('Transcripción de voz');

    const sidecarDef = builtInPanelRegistry.resolveTabDef({
      id: 'sidecar:plugin/tool',
      kind: 'sidecar',
      sidecarId: 'plugin/tool',
    });
    expect(sidecarDef.label).toBe('tool');
    expect(sidecarDef.closable).toBe(true);

    const quotasDef = builtInPanelRegistry.resolveTabDef({
      id: 'quotas',
      kind: 'quotas' as any,
    });
    expect(quotasDef.label).toBe('Cuotas y Costo');
    expect(quotasDef.tooltip).toBe('Telemetría de Cuotas y Costo');
    expect(quotasDef.closable).toBe(true);
    expect(quotasDef.renderIcon()).toBeTruthy();

    const skillsDef = builtInPanelRegistry.resolveTabDef({
      id: 'skills',
      kind: 'skills' as any,
    });
    expect(skillsDef.label).toBe('Skills');
    expect(skillsDef.tooltip).toBe('Skills & Quick Actions');
    expect(skillsDef.closable).toBe(true);
    expect(skillsDef.renderIcon()).toBeTruthy();

    const oddTrackerDef = builtInPanelRegistry.resolveTabDef({
      id: 'odd-tracker',
      kind: 'odd-tracker',
    });
    expect(oddTrackerDef.label).toBe('ODD Tracker');
    expect(oddTrackerDef.tooltip).toBe('ODD Progress Tracker');
    expect(oddTrackerDef.closable).toBe(true);
    expect(oddTrackerDef.renderIcon()).toBeTruthy();

    const roadmapDef = builtInPanelRegistry.resolveTabDef({
      id: 'project-roadmap',
      kind: 'project-roadmap',
    });
    expect(roadmapDef.label).toBe('Roadmap');
    expect(roadmapDef.tooltip).toBe('Project Roadmap & Base Memory');
    expect(roadmapDef.closable).toBe(true);
    expect(roadmapDef.renderIcon()).toBeTruthy();

    const terminalPanel = builtInPanelRegistry.getById('terminal');
    expect(terminalPanel?.allowMultiple).toBe(true);
    expect(terminalPanel?.showInNewTabMenu).toBe(true);
    expect(builtInPanelRegistry.resolveCommandTarget('terminal:dock-term-1')?.id).toBe('terminal');

    const terminalDef = builtInPanelRegistry.resolveTabDef({
      id: 'terminal:dock-term-1',
      kind: 'terminal',
      title: 'Terminal 2',
      terminalSessionId: 'dock-term-1',
      terminalEngine: 'gentle-shell',
    });
    expect(terminalDef.label).toBe('Terminal 2');
    expect(terminalDef.tooltip).toContain('gentle-shell');
    expect(terminalDef.closable).toBe(true);
    expect(terminalDef.renderIcon()).toBeTruthy();
  });

  it('validates multi-instance terminal tabs and skips terminal tabs missing terminalSessionId', () => {
    const result = builtInPanelRegistry.sanitizeStoredTabs(
      [
        { id: 'agents', kind: 'agents' },
        { id: 'terminal:broken', kind: 'terminal', title: 'Broken' },
        {
          id: 'terminal:dock-term-a',
          kind: 'terminal',
          title: 'Terminal',
          terminalSessionId: 'dock-term-a',
          terminalEngine: 'powershell',
        },
        {
          id: 'terminal:dock-term-b',
          kind: 'terminal',
          title: 'Terminal 2',
          terminalSessionId: 'dock-term-b',
        },
      ],
      'terminal:dock-term-b'
    );

    expect(result.activeTabId).toBe('terminal:dock-term-b');
    expect(result.tabs).toEqual([
      { id: 'agents', kind: 'agents', url: null },
      {
        id: 'terminal:dock-term-a',
        kind: 'terminal',
        url: null,
        title: 'Terminal',
        terminalSessionId: 'dock-term-a',
        terminalEngine: 'powershell',
      },
      {
        id: 'terminal:dock-term-b',
        kind: 'terminal',
        url: null,
        title: 'Terminal 2',
        terminalSessionId: 'dock-term-b',
        terminalEngine: 'powershell',
      },
    ]);
  });

  it('supports bottom-drawer region on all 12 bottom-compatible panels and excludes right-dock-only panels', () => {
    const allowedInBottom = [
      'terminal',
      'diffs',
      'files',
      'tasks',
      'odd-tracker',
      'project-roadmap',
      'agents',
      'quotas',
      'show',
      'browser',
      'sidecar',
      'mcp-app',
      'mod',
    ] as const;

    for (const id of allowedInBottom) {
      expect(builtInPanelRegistry.isAllowedInRegion(id, 'bottom-drawer')).toBe(true);
      if (id === 'browser') {
        expect(builtInPanelRegistry.isAllowedInRegion(id, 'right-dock')).toBe(false);
        expect(builtInPanelRegistry.isAllowedInRegion(id, 'main-stage')).toBe(true);
      } else {
        expect(builtInPanelRegistry.isAllowedInRegion(id, 'right-dock')).toBe(true);
      }
    }

    // Dynamic prefixed targets also resolve bottom-drawer eligibility
    expect(builtInPanelRegistry.isAllowedInRegion('terminal:dock-term-1', 'bottom-drawer')).toBe(true);
    expect(builtInPanelRegistry.isAllowedInRegion('mod:focus-timer', 'bottom-drawer')).toBe(true);
    expect(builtInPanelRegistry.isAllowedInRegion('sidecar:plugin/view', 'bottom-drawer')).toBe(true);
    expect(builtInPanelRegistry.isAllowedInRegion('mcp-app:demo', 'bottom-drawer')).toBe(true);

    // Right-dock-only and overlay-only panels stay excluded from bottom-drawer; voice-transcript excluded from right-dock
    expect(builtInPanelRegistry.isAllowedInRegion('prompts', 'bottom-drawer')).toBe(false);
    expect(builtInPanelRegistry.isAllowedInRegion('voice-transcript', 'bottom-drawer')).toBe(false);
    expect(builtInPanelRegistry.isAllowedInRegion('voice-transcript', 'right-dock')).toBe(false);
    expect(builtInPanelRegistry.isAllowedInRegion('skills', 'bottom-drawer')).toBe(false);

    const bottomPanels = builtInPanelRegistry.getPanelsForRegion('bottom-drawer').map((p) => p.id);
    expect(bottomPanels).toHaveLength(14);
    expect(bottomPanels).toContain('mobile');
    expect(bottomPanels).toContain('terminal');
    expect(bottomPanels).toContain('mod');
    expect(bottomPanels).not.toContain('prompts');
  });

  it('sanitizes bottom-drawer tabs without injecting right-dock pinned anchors and filters disallowed panels', () => {
    const empty = builtInPanelRegistry.sanitizeTabsForRegion('bottom-drawer', []);
    expect(empty).toEqual({ tabs: [], activeTabId: null });

    const result = builtInPanelRegistry.sanitizeTabsForRegion(
      'bottom-drawer',
      [
        { id: 'prompts', kind: 'prompts' },
        { id: 'diffs', kind: 'diffs' },
        { id: 'odd-tracker', kind: 'odd-tracker' },
        { id: 'terminal:broken', kind: 'terminal' },
        {
          id: 'terminal:b1',
          kind: 'terminal',
          terminalSessionId: 'b1',
          title: 'Build',
        },
        { id: 'diffs', kind: 'diffs' },
      ],
      'odd-tracker'
    );

    expect(result.activeTabId).toBe('odd-tracker');
    expect(result.tabs.map((t) => t.id)).toEqual(['diffs', 'odd-tracker', 'terminal:b1']);
  });
});
