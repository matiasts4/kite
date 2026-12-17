import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  getShared,
  resetExtensionSharedBusForTests,
} from '../../lib/extensions/extensionSharedBus';
import { validateSurfaceTree } from '../../lib/templates/surfaceTreeTypes';
import type { AgentProfile, Workspace } from '../../types';
import type { ChatThreadSummary } from '../sidebar/types';
import { ZenBarBand, ZEN_CHROME_HIDDEN_KEY } from './ZenBarBand';
import { ZenDotRail } from './ZenDotRail';
import { ZenDotsBand } from './ZenDotsBand';

vi.mock('../../lib/mods/useModHostSlice', () => ({
  useModHostSlice: (slice: string) => {
    if (slice === 'git') return { workspaceId: null, changedCount: 0 };
    return [];
  },
}));

vi.mock('../../lib/templates/useSurfaceSlot', () => ({
  useEffectiveLayoutStructure: () => ({ stageArrangement: 'single' }),
  useLayoutOptions: () => ({}),
}));

const WORKSPACES: Workspace[] = [
  {
    id: 'ws-1',
    displayName: 'kite',
    createdAtUnixMs: 1000,
    lastOpenedAtUnixMs: 2000,
    pinned: false,
    available: true,
  },
];

const AGENTS: AgentProfile[] = [
  {
    id: 'agent-1',
    name: 'Kite Builder',
    engine: 'gemini',
    avatar: null,
    createdAtUnixMs: 1000,
    pinned: false,
    order: 0,
  },
];

const THREADS: ChatThreadSummary[] = [
  {
    id: 'thread-active',
    title: 'Active Focus Thread',
    workspaceId: 'ws-1',
    status: 'running',
    createdAtUnixMs: 1000,
    updatedAtUnixMs: 3000,
  },
  {
    id: 'thread-blocked',
    title: 'Migration Approval Needed',
    workspaceId: 'ws-1',
    status: 'waiting',
    pendingApproval: { requestId: 'req-1' },
    createdAtUnixMs: 1000,
    updatedAtUnixMs: 4000,
  },
];

describe('Zen Canvas v3 (S5)', () => {
  beforeEach(() => {
    resetExtensionSharedBusForTests();
  });

  it('toggles Zen chrome mode cleanly on Ctrl+Shift+Enter without double-toggling when bar and rail mount together', () => {
    const onSelectThread = vi.fn();
    render(
      <>
        <ZenBarBand
          agents={AGENTS}
          onSelectThread={onSelectThread}
          selectedThreadId="thread-active"
          selectedWorkspaceId="ws-1"
          threads={THREADS}
          workMode="code"
          workspaces={WORKSPACES}
        />
        <ZenDotRail
          agents={AGENTS}
          onSelectThread={onSelectThread}
          selectedThreadId="thread-active"
          selectedWorkspaceId="ws-1"
          threads={THREADS}
          workMode="code"
          workspaces={WORKSPACES}
        />
      </>
    );

    const bar = screen.getByTestId('layout-band-zen-bar');
    const rail = screen.getByTestId('layout-companion-zen-rail');

    expect(bar).toHaveAttribute('data-chrome-hidden', 'false');
    expect(rail).toHaveAttribute('data-chrome-hidden', 'false');
    expect(getShared<boolean>(ZEN_CHROME_HIDDEN_KEY)).toBeUndefined();

    // Press Ctrl+Shift+Enter once -> toggles true (not double-toggled back to false)
    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true, shiftKey: true });
    expect(getShared<boolean>(ZEN_CHROME_HIDDEN_KEY)).toBe(true);
    expect(bar).toHaveAttribute('data-chrome-hidden', 'true');
    expect(rail).toHaveAttribute('data-chrome-hidden', 'true');

    // Toggle button in ZenBarBand restores chrome
    fireEvent.click(screen.getByTestId('zen-chrome-toggle'));
    expect(getShared<boolean>(ZEN_CHROME_HIDDEN_KEY)).toBe(false);
    expect(bar).toHaveAttribute('data-chrome-hidden', 'false');
  });

  it('keeps ZenDotRail whisper-quiet until hovered or focused', () => {
    render(
      <ZenDotRail
        agents={AGENTS}
        onSelectThread={vi.fn()}
        selectedThreadId="thread-active"
        selectedWorkspaceId="ws-1"
        threads={THREADS}
        workMode="code"
        workspaces={WORKSPACES}
      />
    );

    const rail = screen.getByTestId('layout-companion-zen-rail');
    expect(rail).toHaveAttribute('data-hover-reveal', 'true');
    expect(rail).toHaveAttribute('data-revealed', 'false');

    fireEvent.mouseEnter(rail);
    expect(rail).toHaveAttribute('data-revealed', 'true');

    fireEvent.mouseLeave(rail);
    expect(rail).toHaveAttribute('data-revealed', 'false');

    const firstDot = screen.getByTestId('zen-rail-dot-thread-blocked');
    fireEvent.focus(firstDot);
    expect(rail).toHaveAttribute('data-revealed', 'true');
  });

  it('shows a single understated rescue pill when another agent is blocked and jumps on click', () => {
    const onSelectThread = vi.fn();
    const { rerender } = render(
      <ZenBarBand
        agents={AGENTS}
        onSelectThread={onSelectThread}
        selectedThreadId="thread-active"
        selectedWorkspaceId="ws-1"
        threads={THREADS}
        workMode="code"
        workspaces={WORKSPACES}
      />
    );

    const rescuePill = screen.getByTestId('zen-rescue-pill');
    expect(rescuePill).toHaveTextContent('1 agent needs you · Jump');

    fireEvent.click(rescuePill);
    expect(onSelectThread).toHaveBeenCalledWith('thread-blocked');

    // Once focused on the blocked thread, no redundant rescue pill is rendered
    rerender(
      <ZenBarBand
        agents={AGENTS}
        onSelectThread={onSelectThread}
        selectedThreadId="thread-blocked"
        selectedWorkspaceId="ws-1"
        threads={THREADS}
        workMode="code"
        workspaces={WORKSPACES}
      />
    );
    expect(screen.queryByTestId('zen-rescue-pill')).toBeNull();
  });

  it('renders ZenDotsBand with bottom rescue pill and hover caption', () => {
    const onSelectThread = vi.fn();
    render(
      <ZenDotsBand
        agents={AGENTS}
        onSelectThread={onSelectThread}
        selectedThreadId="thread-active"
        selectedWorkspaceId="ws-1"
        threads={THREADS}
        workMode="code"
        workspaces={WORKSPACES}
      />
    );

    const rescuePill = screen.getByTestId('zen-rescue-pill');
    expect(rescuePill).toHaveTextContent('1 agent needs you · Jump');
    fireEvent.click(rescuePill);
    expect(onSelectThread).toHaveBeenCalledWith('thread-blocked');

    const dot = screen.getByTestId('zen-dot-thread-active');
    fireEvent.mouseEnter(dot);
    expect(screen.getByText(/Active Focus Thread/)).toBeInTheDocument();
  });

  it('zen/template.json v3 surfaceTree and option patches pass validateSurfaceTree', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const pathSpecifier = ['node', 'path'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (p: string, enc: 'utf8') => string;
    };
    const path = (await import(/* @vite-ignore */ pathSpecifier)) as {
      resolve: (...segments: string[]) => string;
    };

    const raw = JSON.parse(
      fs.readFileSync(path.resolve('template-packs', 'packs', 'zen', 'template.json'), 'utf8')
    ) as {
      schemaVersion: number;
      name: string;
      layout: {
        readingMeasure: string;
        sidebarVisibility: string;
        dockVisibility: string;
        surfaceTree: unknown;
      };
      options: Array<{ choices?: Array<{ patch?: { surfaceTree?: unknown } }> }>;
    };

    expect(raw.schemaVersion).toBe(3);
    expect(raw.name).toBe('Zen Canvas');
    expect(raw.layout.readingMeasure).toBe('focused');
    expect(raw.layout.sidebarVisibility).toBe('hidden');
    expect(raw.layout.dockVisibility).toBe('hidden');
    expect(validateSurfaceTree(raw.layout.surfaceTree).ok).toBe(true);
    for (const opt of raw.options) {
      for (const choice of opt.choices ?? []) {
        if (choice.patch?.surfaceTree) {
          expect(validateSurfaceTree(choice.patch.surfaceTree).ok).toBe(true);
        }
      }
    }
  });
});
