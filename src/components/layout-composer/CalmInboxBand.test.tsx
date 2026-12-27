import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  getShared,
  resetExtensionSharedBusForTests,
} from '../../lib/extensions/extensionSharedBus';
import { validateSurfaceTree } from '../../lib/templates/surfaceTreeTypes';
import {
  CALM_INBOX_NAV_MODE_KEY,
  CALM_INBOX_RIGHT_SURFACE_KEY,
  CALM_INBOX_STORAGE_KEY,
  CalmInboxBand,
} from './CalmInboxBand';
import type { AgentProfile, Workspace } from '../../types';
import type { ChatThreadSummary } from '../sidebar/types';

const fsSpecifier = ['node', 'fs'].join(':');
const pathSpecifier = ['node', 'path'].join(':');
const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
  readFileSync: (filePath: string, encoding: 'utf8') => string;
};
const path = (await import(/* @vite-ignore */ pathSpecifier)) as {
  resolve: (...segments: string[]) => string;
};

vi.mock('../../lib/mods/useModHostSlice', () => ({
  useModHostSlice: (slice: string) => {
    if (slice === 'git') {
      return { workspaceId: 'ws-1', changedCount: 3, branch: 'main' };
    }
    if (slice === 'asks') {
      return [
        {
          id: 'ask-1',
          threadId: 'th-needs',
          title: 'Approve database migration',
          summary: 'Run prisma migrate on staging schema',
          kind: 'approval',
        },
      ];
    }
    return [];
  },
}));

vi.mock('../../lib/panels/panelCommands', () => ({
  openPanelInRegion: vi.fn(),
}));

const WORKSPACES: Workspace[] = [
  {
    id: 'ws-1',
    displayName: 'Kite Core',
    createdAtUnixMs: 1,
    lastOpenedAtUnixMs: 1,
    pinned: false,
    available: true,
  },
  {
    id: 'ws-2',
    displayName: 'Billing API',
    createdAtUnixMs: 2,
    lastOpenedAtUnixMs: 2,
    pinned: false,
    available: true,
  },
];

const AGENTS: AgentProfile[] = [
  {
    id: 'ag-1',
    name: 'Orion',
    engine: 'claude',
    avatar: null,
    createdAtUnixMs: 1,
    pinned: false,
    order: 0,
  },
];

const THREADS: ChatThreadSummary[] = [
  {
    id: 'th-needs',
    title: 'Approve quota guard migration',
    workspaceId: 'ws-1',
    status: 'waiting',
    pendingApproval: { requestId: 'req-1', toolName: 'shell' },
    updatedAtUnixMs: Date.now() - 120_000,
  },
  {
    id: 'th-working',
    title: 'Refactor surface tree renderer',
    workspaceId: 'ws-1',
    status: 'running',
    updatedAtUnixMs: Date.now() - 30_000,
  },
  {
    id: 'th-settled',
    title: 'Audit theme contrast tokens',
    workspaceId: 'ws-2',
    status: 'idle',
    updatedAtUnixMs: Date.now() - 600_000,
  },
];

describe('CalmInboxBand (Phase 2 S1 — Calm Inbox v3)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetExtensionSharedBusForTests();
  });

  afterEach(() => {
    localStorage.clear();
    resetExtensionSharedBusForTests();
  });

  it('syncs Inbox <-> Workspaces nav toggle and right-drawer surface buttons via extensionSharedBus', () => {
    const onSelectWorkspace = vi.fn();
    const onToggleRightDock = vi.fn();

    render(
      <CalmInboxBand
        workspaces={WORKSPACES}
        threads={THREADS}
        agents={AGENTS}
        selectedWorkspaceId="ws-1"
        selectedThreadId="th-needs"
        workMode="chat"
        onSelectThread={vi.fn()}
        onSelectWorkspace={onSelectWorkspace}
        onToggleRightDock={onToggleRightDock}
        rightDockOpen
      />
    );

    // Switch nav mode to Workspaces
    fireEvent.click(screen.getByTestId('calm-inbox-tab-workspaces'));
    expect(getShared(CALM_INBOX_NAV_MODE_KEY)).toBe('workspaces');
    expect(screen.getByTestId('calm-inbox-workspaces-list')).toBeTruthy();

    fireEvent.click(screen.getByTestId('calm-inbox-workspace-ws-2'));
    expect(onSelectWorkspace).toHaveBeenCalledWith('ws-2');

    // Switch back to Inbox
    fireEvent.click(screen.getByTestId('calm-inbox-tab-inbox'));
    expect(getShared(CALM_INBOX_NAV_MODE_KEY)).toBe('inbox');

    // Right drawer buttons write to extensionSharedBus
    fireEvent.click(screen.getByTestId('calm-inbox-files-btn'));
    expect(getShared(CALM_INBOX_RIGHT_SURFACE_KEY)).toBe('calm-inbox-files');

    fireEvent.click(screen.getByTestId('calm-inbox-diffs-btn'));
    expect(getShared(CALM_INBOX_RIGHT_SURFACE_KEY)).toBe('calm-inbox-diffs');

    fireEvent.click(screen.getByTestId('calm-inbox-hide-btn'));
    expect(getShared(CALM_INBOX_RIGHT_SURFACE_KEY)).toBe('hidden');
    expect(onToggleRightDock).toHaveBeenCalledTimes(1);
  });

  it('accents Needs You pill only when >0, renders decision cards, and keeps shelves folded by default', () => {
    const onSelectThread = vi.fn();
    const { rerender } = render(
      <CalmInboxBand
        workspaces={WORKSPACES}
        threads={THREADS}
        agents={AGENTS}
        selectedWorkspaceId="ws-1"
        selectedThreadId="th-working"
        workMode="chat"
        onSelectThread={onSelectThread}
      />
    );

    const pill = screen.getByTestId('calm-inbox-needs-you-pill');
    expect(pill.getAttribute('data-active')).toBe('true');
    expect(pill.textContent).toContain('1');

    // Expanded Needs You card with Focus action
    const card = screen.getByTestId('calm-inbox-card-th-needs');
    expect(card.textContent).toContain('Approve quota guard migration');
    expect(card.textContent).toContain('Run prisma migrate on staging schema');
    expect(card.textContent).toContain('Kite Core');

    fireEvent.click(screen.getByTestId('calm-inbox-focus-th-needs'));
    expect(onSelectThread).toHaveBeenCalledWith('th-needs');

    // All three shelves start collapsed with accurate tabular counts
    expect(screen.getByTestId('calm-inbox-shelf-toggle-working').getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByTestId('calm-inbox-shelf-toggle-snoozed').getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByTestId('calm-inbox-shelf-toggle-settled').getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByTestId('calm-inbox-shelf-count-working').textContent).toBe('1');
    expect(screen.getByTestId('calm-inbox-shelf-count-snoozed').textContent).toBe('0');
    expect(screen.getByTestId('calm-inbox-shelf-count-settled').textContent).toBe('1');
    expect(screen.queryByTestId('calm-inbox-shelf-list-working')).toBeNull();

    // When no threads need attention, pill is calm (data-active="false")
    rerender(
      <CalmInboxBand
        workspaces={WORKSPACES}
        threads={[THREADS[1], THREADS[2]]}
        agents={AGENTS}
        selectedWorkspaceId="ws-1"
        selectedThreadId="th-working"
        workMode="chat"
        onSelectThread={onSelectThread}
      />
    );
    expect(screen.getByTestId('calm-inbox-needs-you-pill').getAttribute('data-active')).toBe('false');
  });

  it('persists Snooze (30m) and Wake across mounts, and supports Un-settle on Settled shelf', () => {
    const { unmount } = render(
      <CalmInboxBand
        workspaces={WORKSPACES}
        threads={THREADS}
        agents={AGENTS}
        selectedWorkspaceId="ws-1"
        selectedThreadId="th-working"
        workMode="chat"
        onSelectThread={vi.fn()}
      />
    );

    // Snooze the Needs You card
    fireEvent.click(screen.getByTestId('calm-inbox-snooze-th-needs'));
    expect(screen.queryByTestId('calm-inbox-card-th-needs')).toBeNull();
    expect(screen.getByTestId('calm-inbox-shelf-count-snoozed').textContent).toBe('1');

    const stored = JSON.parse(localStorage.getItem(CALM_INBOX_STORAGE_KEY) || '{}');
    expect(typeof stored.snoozedUntil?.['th-needs']).toBe('number');

    // Remount and verify snoozed state persisted
    unmount();
    render(
      <CalmInboxBand
        workspaces={WORKSPACES}
        threads={THREADS}
        agents={AGENTS}
        selectedWorkspaceId="ws-1"
        selectedThreadId="th-working"
        workMode="chat"
        onSelectThread={vi.fn()}
      />
    );
    expect(screen.getByTestId('calm-inbox-shelf-count-snoozed').textContent).toBe('1');

    // Expand Snoozed shelf and Wake the thread back to Needs You
    fireEvent.click(screen.getByTestId('calm-inbox-shelf-toggle-snoozed'));
    fireEvent.click(screen.getByTestId('calm-inbox-wake-th-needs'));
    expect(screen.getByTestId('calm-inbox-card-th-needs')).toBeTruthy();
    expect(screen.getByTestId('calm-inbox-shelf-count-snoozed').textContent).toBe('0');

    // Expand Settled shelf and Un-settle a settled thread back to Needs You
    fireEvent.click(screen.getByTestId('calm-inbox-shelf-toggle-settled'));
    fireEvent.click(screen.getByTestId('calm-inbox-unsettle-th-settled'));
    expect(screen.getByTestId('calm-inbox-card-th-settled')).toBeTruthy();
    expect(screen.getByTestId('calm-inbox-shelf-count-settled').textContent).toBe('0');
  });

  it('supports header filter pills to toggle shelves and Inspect action to open diffs', () => {
    const onSelectThread = vi.fn();
    render(
      <CalmInboxBand
        workspaces={WORKSPACES}
        threads={THREADS}
        agents={AGENTS}
        selectedWorkspaceId="ws-1"
        selectedThreadId="th-working"
        workMode="chat"
        onSelectThread={onSelectThread}
      />
    );

    const workingFilter = screen.getByTestId('calm-inbox-filter-working');
    expect(workingFilter.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(workingFilter);
    expect(workingFilter.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('calm-inbox-shelf-toggle-working').getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(screen.getByTestId('calm-inbox-inspect-th-needs'));
    expect(onSelectThread).toHaveBeenCalledWith('th-needs');
    expect(getShared(CALM_INBOX_RIGHT_SURFACE_KEY)).toBe('calm-inbox-diffs');
  });

  it('validates template-packs/packs/threads/template.json v3 surfaceTree and option patches strictly', () => {
    const manifestPath = path.resolve('template-packs', 'packs', 'threads', 'template.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      schemaVersion: number;
      version: string;
      name: string;
      preview: {
        wireframe: {
          surface: string;
          muted: string;
          accent: string;
          ink: string;
          palette: string[];
        };
      };
      themeDefaults: {
        darkThemeId: string;
      };
      layout: {
        readingMeasure: string;
        shellComposition: { frameWorkspace: boolean };
        surfaceTree: unknown;
      };
      options: Array<{
        id: string;
        choices?: Array<{ value: string; patch?: { surfaceTree?: unknown } }>;
      }>;
    };

    expect(manifest.schemaVersion).toBe(3);
    expect(manifest.version).toBe('3.3.0');
    expect(manifest.name).toBe('Calm Inbox');
    expect(manifest.themeDefaults.darkThemeId).toBe('kite-dark');
    expect(manifest.preview.wireframe.palette).toEqual([
      '#111318',
      '#171a21',
      '#60a5fa',
      '#f3f4f6',
    ]);
    expect(manifest.layout.readingMeasure).toBe('focused');
    expect(manifest.layout.shellComposition.frameWorkspace).toBe(false);

    const rootValidation = validateSurfaceTree(manifest.layout.surfaceTree, 'threads.surfaceTree');
    expect(rootValidation.ok, rootValidation.ok ? '' : rootValidation.errors.join('; ')).toBe(true);

    const reviewOpt = manifest.options.find((opt) => opt.id === 'review-pane');
    expect(reviewOpt?.choices).toHaveLength(2);
    for (const choice of reviewOpt?.choices ?? []) {
      const patchRes = validateSurfaceTree(
        choice.patch?.surfaceTree,
        `threads.options.review-pane.${choice.value}.surfaceTree`
      );
      expect(patchRes.ok, patchRes.ok ? '' : patchRes.errors.join('; ')).toBe(true);
    }
  });
});
