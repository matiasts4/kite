import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAppLocaleForTests, setAppLocale } from '../../lib/i18n';
import {
  batchPublishModHostSlices,
  resetModHostStoreForTests,
} from '../../lib/mods/modHostContext';
import { MOD_OPEN_BROWSER_URL_EVENT } from '../../lib/mods/modIntentDispatcher';
import { registerInstalledMod, resetModRegistryForTests } from '../../lib/mods/modRegistry';
import { enableMod, resetRegionModsState } from '../../lib/mods/modRuntime';
import type { KiteModManifest } from '../../lib/mods/modTypes';
import type { ModRuntimeDataContext } from './DeclarativeModRenderer';
import {
  WorkspaceStatusBar,
  computeToastBottomOffset,
  countVisibleStatusBarMods,
  resolveStatusBarMounted,
} from './WorkspaceStatusBar';
import { registerBuiltInModRenderers } from './registerBuiltInModRenderers';
import { getActiveModsForRegion } from '../../lib/mods/modRuntime';
import { getModHostSnapshot } from '../../lib/mods/modHostContext';

const BASE_DATA: ModRuntimeDataContext = {
  workspaceName: 'kite',
  workspaceChangedCount: 2,
  agentsTotalCount: 2,
  agentsRunningCount: 1,
  agentsNeedsYouCount: 0,
  threadsTotalCount: 4,
  threadsActiveTitle: 'Main Thread',
  quotasSummaryPct: 80,
  quotasStatusTone: 'ok',
  quotasActiveLabel: 'Claude 80%',
  tasksPendingCount: 1,
  tasksInProgressCount: 1,
  tasksCompletedCount: 3,
  sessionElapsedLabel: '14m',
  skillsTotalCount: 6,
};

const PORTS_POPOVER_MOD: KiteModManifest = {
  schemaVersion: 2,
  id: 'ports-bar-mod',
  name: 'Local Ports',
  version: '1.0.0',
  description: 'Shows active workspace dev servers in status bar with click popover.',
  author: 'Kite Code',
  minKiteVersion: '0.1.0',
  category: 'telemetry',
  runtimeKind: 'declarative',
  tags: ['ports'],
  iconName: 'activity',
  allowedRegions: ['status-bar', 'right-dock'],
  defaultRegion: 'status-bar',
  dataSources: ['workspace'],
  dataSlices: ['ports'],
  widgets: [
    {
      id: 'ports-list',
      kind: 'item-list',
      label: 'Ports',
      itemsSource: 'ports',
      maxItems: 5,
      compactInStatusBar: true,
      itemAction: {
        type: 'url.openBrowser',
        params: { url: '{{url}}' },
      },
    },
  ],
};

describe('WorkspaceStatusBar v2 progressive shedding and click popovers (S5)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetAppLocaleForTests();
    resetModRegistryForTests();
    resetRegionModsState();
    resetModHostStoreForTests();
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('defines @container statusbar progressive shedding rules without hex colors in mods.css', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const fsMod = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const modsCss = fsMod.readFileSync('src/components/mods/mods.css', 'utf8');

    expect(modsCss).toMatch(/container-name:\s*statusbar/);
    expect(modsCss).toMatch(/@container\s+statusbar\s*\(/);
    expect(modsCss).toMatch(/\.kite-status-bar__popover/);
    expect(modsCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('opens a compact item-list popover above the status bar, dispatches itemAction, and closes on Escape', () => {
    const openedUrls: string[] = [];
    const onUrl = (ev: Event) => {
      const url = (ev as CustomEvent<{ url?: string }>).detail?.url;
      if (url) openedUrls.push(url);
    };
    window.addEventListener(MOD_OPEN_BROWSER_URL_EVENT, onUrl);

    try {
      act(() => {
        batchPublishModHostSlices({
          ports: [
            { port: 5173, url: 'http://localhost:5173', label: 'Vite Dev', source: 'terminal' },
            { port: 8080, url: 'http://localhost:8080', label: 'API Server', source: 'sidecar' },
          ],
        });
        registerInstalledMod(PORTS_POPOVER_MOD);
        enableMod('ports-bar-mod', 'status-bar');
      });

      render(
        <WorkspaceStatusBar
          data={BASE_DATA}
          onAction={vi.fn()}
          activeLayoutName="Focus Studio"
          activeLayoutId="focus-studio"
          statusBarVisibleByLayout={true}
        />
      );

      const trigger = screen.getByTestId('status-bar-popover-trigger-ports-bar-mod');
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(trigger.textContent).toContain('2');
      expect(screen.queryByTestId('status-bar-mod-popover')).toBeNull();

      // Open popover on click
      fireEvent.click(trigger);
      expect(trigger.getAttribute('aria-expanded')).toBe('true');

      const popover = screen.getByTestId('status-bar-mod-popover');
      expect(popover.textContent).toContain('Vite Dev');
      expect(popover.textContent).toContain('API Server');

      // Clicking a popover item dispatches url.openBrowser with explicitUserGesture and closes popover
      const firstItem = popover.querySelector('[data-testid^="status-bar-popover-item-"]');
      expect(firstItem).not.toBeNull();
      fireEvent.click(firstItem!);

      expect(openedUrls).toEqual(['http://localhost:5173']);
      expect(screen.queryByTestId('status-bar-mod-popover')).toBeNull();

      // Reopen and close with Escape
      fireEvent.click(trigger);
      expect(screen.getByTestId('status-bar-mod-popover')).toBeTruthy();
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(screen.queryByTestId('status-bar-mod-popover')).toBeNull();
    } finally {
      window.removeEventListener(MOD_OPEN_BROWSER_URL_EVENT, onUrl);
    }
  });

  it('returns null (0px, baseline toast offset) on default layout when only empty conditional status-bar mods are enabled, and mounts once live data arrives', () => {
    registerBuiltInModRenderers();

    const approvalsManifest: KiteModManifest = {
      schemaVersion: 2,
      id: 'approvals-triage',
      name: 'Cola de Aprobaciones',
      version: '1.0.0',
      description: 'Conditional approvals queue.',
      author: 'Kite Code',
      minKiteVersion: '0.1.0',
      category: 'workflow',
      runtimeKind: 'declarative',
      tags: ['approvals'],
      iconName: 'radar',
      allowedRegions: ['status-bar', 'right-dock'],
      defaultRegion: 'status-bar',
      allowedSlots: ['sidebar.top-bar', 'status-bar', 'right-dock'],
      defaultSlots: ['sidebar.top-bar', 'status-bar'],
      dataSources: ['agents', 'threads'],
      dataSlices: ['asks', 'agents', 'threads'],
      widgets: [
        {
          id: 'pending-approvals-strip',
          kind: 'status-pill',
          label: 'Aprobaciones pendientes',
          itemsSource: 'asks',
          showWhen: { key: 'asks.length', op: 'gt', value: 0 },
          compactInStatusBar: true,
          slots: ['status-bar'],
        },
      ],
    };

    const agentPulseManifest: KiteModManifest = {
      schemaVersion: 2,
      id: 'agent-pulse',
      name: 'Pulso de Agentes',
      version: '2.0.0',
      description: 'Conditional attention alert.',
      author: 'Kite Code',
      minKiteVersion: '0.1.0',
      category: 'telemetry',
      runtimeKind: 'declarative',
      tags: ['agents'],
      iconName: 'activity',
      allowedRegions: ['status-bar'],
      defaultRegion: 'status-bar',
      dataSources: ['agents'],
      dataSlices: ['agents', 'asks'],
      widgets: [
        {
          id: 'needs-you-pill',
          kind: 'status-pill',
          label: 'Requieren atención',
          dataKey: 'agents.needsYouCount',
          showWhen: { key: 'agents.needsYouCount', op: 'gt', value: 0 },
          compactInStatusBar: true,
        },
      ],
    };

    act(() => {
      registerInstalledMod(approvalsManifest);
      registerInstalledMod(agentPulseManifest);
      enableMod('approvals-triage', 'status-bar');
      enableMod('agent-pulse', 'status-bar');
      enableMod('show', 'status-bar');
    });

    const activeStatusBarMods = getActiveModsForRegion('status-bar');
    expect(activeStatusBarMods.length).toBe(3);

    // Zero live asks / needsYou -> zero visible status-bar mods -> must NOT mount phantom bar
    const emptyVisibleCount = countVisibleStatusBarMods(activeStatusBarMods, getModHostSnapshot());
    expect(emptyVisibleCount).toBe(0);
    expect(resolveStatusBarMounted(false, emptyVisibleCount)).toBe(false);
    expect(
      computeToastBottomOffset({
        isVoiceSessionRunning: false,
        isStatusBarMounted: resolveStatusBarMounted(false, emptyVisibleCount),
      })
    ).toBe(20);

    const { container } = render(
      <WorkspaceStatusBar
        data={{ ...BASE_DATA, agentsNeedsYouCount: 0 }}
        onAction={vi.fn()}
        activeLayoutName="Kite Default"
        activeLayoutId="default"
        statusBarVisibleByLayout={false}
      />
    );
    expect(container.firstChild).toBeNull();

    // Once a live approval arrives, WorkspaceStatusBar mounts with live content
    act(() => {
      batchPublishModHostSlices({
        asks: [
          {
            id: 'live-approval:orion',
            kind: 'approval',
            title: 'Orion requiere aprobación',
            threadId: 'thread-orion',
            createdAtMs: Date.now(),
            urgent: true,
          },
        ],
      });
    });

    const liveVisibleCount = countVisibleStatusBarMods(activeStatusBarMods, getModHostSnapshot());
    expect(liveVisibleCount).toBeGreaterThan(0);
    expect(resolveStatusBarMounted(false, liveVisibleCount)).toBe(true);
    expect(screen.getByTestId('workspace-status-bar')).toBeTruthy();
    expect(
      computeToastBottomOffset({
        isVoiceSessionRunning: false,
        isStatusBarMounted: resolveStatusBarMounted(false, liveVisibleCount),
      })
    ).toBe(48);

    // Clearing asks unmounts the status bar back to null
    act(() => {
      batchPublishModHostSlices({ asks: [] });
    });
    expect(screen.queryByTestId('workspace-status-bar')).toBeNull();
  });

  it('switches WorkspaceStatusBar baseline labels live between en and es', () => {
    render(
      <WorkspaceStatusBar
        data={BASE_DATA}
        onAction={vi.fn()}
        activeLayoutName="Default"
        activeLayoutId="default"
        statusBarVisibleByLayout={true}
      />
    );

    const baseline = screen.getByTestId('status-bar-baseline-telemetry');
    expect(baseline.textContent).toContain('2 changed');
    expect(baseline.textContent).toContain('1 running');
    expect(screen.getByTitle('Open Layouts & Mods customization')).toBeTruthy();

    act(() => {
      setAppLocale('es');
    });

    expect(baseline.textContent).toContain('2 cambios');
    expect(baseline.textContent).toContain('1 activos');
    expect(screen.getByTitle('Abrir personalización de diseños y mods')).toBeTruthy();

    act(() => {
      setAppLocale('en');
    });

    expect(baseline.textContent).toContain('2 changed');
  });
});
