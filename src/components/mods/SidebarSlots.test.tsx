import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAppLocaleForTests, setAppLocale } from '../../lib/i18n';
import { batchPublishModHostSlices, resetModHostStoreForTests } from '../../lib/mods/modHostContext';
import {
  MOD_INTENT_EVENT, MOD_OPEN_SETTINGS_EVENT, type ModIntentEventDetail,
} from '../../lib/mods/modIntentDispatcher';
import { registerInstalledMod, resetModRegistryForTests } from '../../lib/mods/modRegistry';
import { enableMod, resetRegionModsState } from '../../lib/mods/modRuntime';
import type { ModExtensionSlot, ModRuntimeDataContext } from '../../lib/mods/modTypes';
import { RosterRowDecoratorBadges } from './RosterRowDecoratorBadges';
import { SidebarFooterSlot } from './SidebarFooterSlot';
import { SidebarModStrip } from './SidebarModStrip';
import { SidebarTopBarSlot } from './SidebarTopBarSlot';

const TEST_DATA: ModRuntimeDataContext = {
  workspaceName: 'kite', workspaceChangedCount: 3, agentsTotalCount: 2, agentsRunningCount: 1,
  agentsNeedsYouCount: 1, threadsTotalCount: 4, threadsActiveTitle: 'Ship v2',
  quotasSummaryPct: 68, quotasStatusTone: 'ok', quotasActiveLabel: 'Claude 68%',
  tasksPendingCount: 2, tasksInProgressCount: 1, tasksCompletedCount: 5,
  sessionElapsedLabel: '15m', skillsTotalCount: 6,
};

function registerSlotMod(
  id: string,
  name: string,
  slots: ModExtensionSlot[],
  widgets: unknown[],
  dataSources: string[] = ['workspace']
): void {
  const res = registerInstalledMod({
    schemaVersion: 2,
    id,
    name,
    version: '1.0.0',
    description: `${name} test mod`,
    author: 'Kite Code',
    minKiteVersion: '0.1.0',
    category: 'telemetry',
    runtimeKind: 'declarative',
    tags: ['test'],
    iconName: 'activity',
    allowedRegions: slots,
    defaultRegion: slots[0],
    dataSources,
    widgets,
  });
  expect(res.ok, res.ok ? '' : res.errors.join('; ')).toBe(true);
}

describe('Phase 2 Wave 2B Sidebar Extension Slots & Row Decorators', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetAppLocaleForTests();
    resetModRegistryForTests();
    resetRegionModsState();
    resetModHostStoreForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetAppLocaleForTests();
  });

  it('SidebarTopBarSlot returns null when empty or showWhen is false, and renders max 1 strip when active', () => {
    const intents: ModIntentEventDetail[] = [];
    const onIntent = (e: Event) => intents.push((e as CustomEvent<ModIntentEventDetail>).detail);
    window.addEventListener(MOD_INTENT_EVENT, onIntent);

    try {
      const { container } = render(<SidebarTopBarSlot workspaceId="ws-1" effectiveMode="chat" />);
      expect(container.firstChild).toBeNull();

      act(() => {
        registerSlotMod('approvals-triage', 'Approvals Triage', ['sidebar.top-bar', 'right-dock'], [
          {
            id: 'asks-alert',
            kind: 'status-pill',
            label: 'Pending approvals',
            itemsSource: 'asks',
            showWhen: { key: 'asks.length', op: 'gt', value: 0 },
            toneRules: [{ when: { key: 'asks.length', op: 'gt', value: 0 }, tone: 'warn' }],
            intent: { type: 'panel.open', panelId: 'agents' },
            slots: ['sidebar.top-bar'],
          },
        ], ['asks']);
        enableMod('approvals-triage', 'sidebar.top-bar');
      });
      expect(container.firstChild).toBeNull();

      act(() => {
        registerSlotMod('secondary-alert', 'Secondary Alert', ['sidebar.top-bar'], [
          { id: 'always-on', kind: 'status-pill', label: 'Always On', dataKey: 'session.elapsedLabel', slots: ['sidebar.top-bar'] },
        ]);
        enableMod('secondary-alert', 'sidebar.top-bar');
        batchPublishModHostSlices({
          asks: [{ id: 'ask-1', kind: 'approval', title: 'Run cargo test', threadId: 'th-1', createdAtMs: 1000, urgent: true }],
        });
      });

      expect(screen.getAllByTestId(/^sidebar-top-bar-strip-/)).toHaveLength(1);
      const strip = screen.getByTestId('sidebar-top-bar-strip-approvals-triage');
      expect(strip).toHaveTextContent(/Pending approvals/i);
      expect(strip).toHaveTextContent('1');

      fireEvent.click(strip);
      expect(intents).toHaveLength(1);
      expect(intents[0].explicitUserGesture).toBe(true);
      expect(intents[0].intent).toEqual({ type: 'panel.open', panelId: 'agents' });
    } finally {
      window.removeEventListener(MOD_INTENT_EVENT, onIntent);
    }
  });

  it('SidebarModStrip bridges sidebar.mod-dock, reorders items via up/down buttons, and opens Mods gallery via + button', async () => {
    const onAction = vi.fn();
    const settingsEvents: Array<{ tab?: string }> = [];
    const onSettings = (e: Event) => settingsEvents.push((e as CustomEvent<{ tab?: string }>).detail);
    window.addEventListener(MOD_OPEN_SETTINGS_EVENT, onSettings);

    try {
      act(() => {
        registerSlotMod('mod-alpha', 'Alpha Mod', ['sidebar.mod-dock'], [
          { id: 'a-w', kind: 'metric-row', label: 'Alpha', dataKey: 'workspace.changedCount' },
        ]);
        registerSlotMod('mod-beta', 'Beta Mod', ['sidebar'], [
          { id: 'b-w', kind: 'metric-row', label: 'Beta', dataKey: 'agents.runningCount' },
        ]);
        enableMod('mod-alpha', 'sidebar.mod-dock');
        enableMod('mod-beta', 'sidebar');
      });

      render(<SidebarModStrip data={TEST_DATA} onAction={onAction} workspaceId="ws-1" effectiveMode="chat" />);
      const getOrder = () =>
        Array.from(document.querySelectorAll('[data-testid^="sidebar-mod-item-"]')).map((el) => el.getAttribute('data-mod-id'));
      expect(getOrder()).toEqual(['mod-alpha', 'mod-beta']);

      fireEvent.click(screen.getByTestId('sidebar-mod-move-up-mod-beta'));
      expect(getOrder()).toEqual(['mod-beta', 'mod-alpha']);

      fireEvent.click(screen.getByTestId('sidebar-mod-move-down-mod-beta'));
      expect(getOrder()).toEqual(['mod-alpha', 'mod-beta']);

      fireEvent.click(screen.getByTitle('Explore mods'));
      expect(sessionStorage.getItem('kite.gallery.initialPillar')).toBe('mods');
      expect(sessionStorage.getItem('kite.gallery.initialSubTab')).toBe('gallery');
      expect(onAction).toHaveBeenCalledWith('settings.open:customizations');
      expect(settingsEvents).toHaveLength(1);
      expect(settingsEvents[0].tab).toBe('layouts-mods');

      const fsMod = (await import(/* @vite-ignore */ ['node', 'fs'].join(':'))) as {
        readFileSync: (filePath: string, encoding: 'utf8') => string;
      };
      const slotsCss = fsMod.readFileSync('src/components/mods/mods-slots.css', 'utf8');
      expect(slotsCss).toContain('container-type: inline-size');
      expect(slotsCss).toContain('container-name: sidebar');
      expect(slotsCss).toMatch(/@container\s+sidebar\s*\(\s*max-width:\s*220px\s*\)/);
    } finally {
      window.removeEventListener(MOD_OPEN_SETTINGS_EVENT, onSettings);
    }
  });

  it('SidebarFooterSlot returns null when empty and mounts at most 2 clickable micro-chips', () => {
    const intents: ModIntentEventDetail[] = [];
    const onIntent = (e: Event) => intents.push((e as CustomEvent<ModIntentEventDetail>).detail);
    window.addEventListener(MOD_INTENT_EVENT, onIntent);

    try {
      const { container } = render(<SidebarFooterSlot workspaceId="ws-1" effectiveMode="chat" />);
      expect(container.firstChild).toBeNull();

      act(() => {
        batchPublishModHostSlices({
          quotas: { lowestRemainingPct: 72, summaryPct: 72, statusTone: 'ok', activeLabel: 'Claude 72%', providers: [], updatedAtMs: 1000 },
          ports: [{ port: 5173, url: 'http://localhost:5173', workspaceId: 'ws-1' }],
        });
        registerSlotMod('footer-cost', 'Cost Meter', ['sidebar.footer-slot'], [
          { id: 'q-chip', kind: 'status-pill', label: 'Quota', dataKey: 'quotas.summaryPct', action: 'panel.open:quotas', slots: ['sidebar.footer-slot'] },
        ], ['quotas']);
        registerSlotMod('footer-ports', 'Ports', ['sidebar.footer-slot'], [
          { id: 'p-chip', kind: 'status-pill', label: 'Ports', itemsSource: 'ports', slots: ['sidebar.footer-slot'] },
        ], ['ports']);
        registerSlotMod('footer-extra', 'Extra Chip', ['sidebar.footer-slot'], [
          { id: 'e-chip', kind: 'status-pill', label: 'Extra', dataKey: 'session.elapsedLabel', slots: ['sidebar.footer-slot'] },
        ]);
        enableMod('footer-cost', 'sidebar.footer-slot');
        enableMod('footer-ports', 'sidebar.footer-slot');
        enableMod('footer-extra', 'sidebar.footer-slot');
      });

      const chips = screen.getAllByTestId(/^sidebar-footer-chip-/);
      expect(chips).toHaveLength(2);
      expect(chips[0]).toHaveTextContent('72%');
      expect(chips[1]).toHaveTextContent(':5173');

      fireEvent.click(chips[0]);
      expect(intents).toHaveLength(1);
      expect(intents[0].intent).toEqual({ type: 'panel.open', panelId: 'quotas' });
    } finally {
      window.removeEventListener(MOD_INTENT_EVENT, onIntent);
    }
  });

  it('RosterRowDecoratorBadges returns null when empty and renders entity badges for thread, workspace, and agent rows', () => {
    const intents: ModIntentEventDetail[] = [];
    const onIntent = (e: Event) => intents.push((e as CustomEvent<ModIntentEventDetail>).detail);
    window.addEventListener(MOD_INTENT_EVENT, onIntent);

    try {
      const empty = render(<RosterRowDecoratorBadges slot="thread-row.badge" entityId="th-1" />);
      expect(empty.container.firstChild).toBeNull();
      empty.unmount();

      act(() => {
        registerSlotMod('context-meter', 'Context Meter', ['thread-row.badge'], [
          { id: 'ctx', kind: 'status-pill', label: 'Context', slots: ['thread-row.badge'] },
        ], ['threads', 'asks']);
        registerSlotMod('git-pulse-ws', 'Git Pulse', ['workspace-row.badge'], [
          { id: 'git-w', kind: 'status-pill', label: 'Git', action: 'panel.open:diffs', slots: ['workspace-row.badge'] },
        ], ['git']);
        registerSlotMod('swarm-tree', 'Swarm Tree', ['agent-row.badge'], [
          { id: 'ag-w', kind: 'status-pill', label: 'Swarm', slots: ['agent-row.badge'] },
        ], ['agents']);
        enableMod('context-meter', 'thread-row.badge');
        enableMod('git-pulse-ws', 'workspace-row.badge');
        enableMod('swarm-tree', 'agent-row.badge');
        batchPublishModHostSlices({
          threads: [{ id: 'th-1', title: 'Main', status: 'running', contextPct: 88, workspaceId: 'ws-1' }],
          git: { workspaceId: 'ws-1', workspaceName: 'Kite', branch: 'feat/v2', ahead: 2, behind: 1, changedCount: 4, modifiedFiles: [], worktrees: [] },
          agents: [
            { id: 'ag-1', name: 'Coordinator', status: 'running', tool: 'rg', threadId: 'th-1', elapsedMs: 125_000 },
            { id: 'ag-child', name: 'Worker', status: 'running', parentId: 'ag-1' },
          ],
        });
      });

      const parentClick = vi.fn();
      render(
        <div onClick={parentClick}>
          <RosterRowDecoratorBadges slot="thread-row.badge" entityId="th-1" workspaceId="ws-1" />
          <RosterRowDecoratorBadges slot="workspace-row.badge" entityId="ws-1" workspaceId="ws-1" />
          <RosterRowDecoratorBadges slot="agent-row.badge" entityId="ag-1" />
          <RosterRowDecoratorBadges slot="agent-row.badge" entityId="ag-idle-missing" />
        </div>
      );

      const threadBadge = screen.getByTestId('row-badge-thread-row.badge-th-1-context-meter');
      expect(threadBadge).toHaveTextContent('88%');
      expect(threadBadge.className).toContain('kite-mod-tone--danger');

      const wsBadge = screen.getByTestId('row-badge-workspace-row.badge-ws-1-git-pulse-ws');
      expect(wsBadge).toHaveTextContent('↑2↓1');

      expect(screen.getByTestId('row-badge-agent-row.badge-ag-1-swarm-tree')).toHaveTextContent('1w');
      expect(screen.queryByTestId('row-badge-agent-row.badge-ag-idle-missing-swarm-tree')).toBeNull();

      fireEvent.click(wsBadge);
      expect(parentClick).not.toHaveBeenCalled();
      expect(intents).toHaveLength(1);
      expect(intents[0].intent).toEqual({ type: 'panel.open', panelId: 'diffs' });
    } finally {
      window.removeEventListener(MOD_INTENT_EVENT, onIntent);
    }
  });

  it('switches SidebarModStrip and SidebarFooterSlot UI labels live between en and es', () => {
    act(() => {
      registerSlotMod('mod-alpha', 'Alpha Mod', ['sidebar.mod-dock'], [
        { id: 'a-w', kind: 'metric-row', label: 'Alpha', dataKey: 'workspace.changedCount' },
      ]);
      registerSlotMod('footer-run', 'Run Meter', ['sidebar.footer-slot'], [
        { id: 'r-chip', kind: 'status-pill', label: 'Running', dataKey: 'agents.runningCount', slots: ['sidebar.footer-slot'] },
      ]);
      enableMod('mod-alpha', 'sidebar.mod-dock');
      enableMod('footer-run', 'sidebar.footer-slot');
    });

    render(
      <>
        <SidebarModStrip data={TEST_DATA} onAction={vi.fn()} workspaceId="ws-1" effectiveMode="chat" />
        <SidebarFooterSlot workspaceId="ws-1" effectiveMode="chat" />
      </>
    );

    expect(screen.getByText('Active Mods')).toBeTruthy();
    expect(screen.getByTitle('Explore mods')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Sidebar footer mods' })).toBeTruthy();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByText('Mods activos')).toBeTruthy();
    expect(screen.getByTitle('Explorar mods')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Mods del pie de la barra lateral' })).toBeTruthy();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByText('Active Mods')).toBeTruthy();
  });

  it('collapses SidebarModStrip to null when conditional sidebar mods have no active items', () => {
    act(() => {
      registerSlotMod('approvals-triage', 'Approvals', ['sidebar.mod-dock'], [
        { id: 'ap-w', kind: 'metric-row', label: 'Asks', dataKey: 'agents.needsYouCount' },
      ], ['asks']);
      registerSlotMod('local-ports-watcher', 'Ports', ['sidebar.mod-dock'], [
        { id: 'lp-w', kind: 'metric-row', label: 'Ports', dataKey: 'workspace.changedCount' },
      ], ['ports']);
      enableMod('approvals-triage', 'sidebar.mod-dock');
      enableMod('local-ports-watcher', 'sidebar.mod-dock');
      batchPublishModHostSlices({ asks: [], ports: [] });
    });

    const { container } = render(
      <SidebarModStrip data={TEST_DATA} onAction={vi.fn()} workspaceId="ws-1" effectiveMode="chat" />
    );
    expect(container.querySelector('[data-testid="sidebar-mod-strip"]')).toBeNull();
  });
});
