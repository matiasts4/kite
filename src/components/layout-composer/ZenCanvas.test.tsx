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

describe('Zen Canvas v3.3 (S5)', () => {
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
    expect(screen.queryByTestId('zen-rail-tooltip')).toBeNull();

    fireEvent.mouseEnter(rail);
    expect(rail).toHaveAttribute('data-revealed', 'true');

    const firstDot = screen.getByTestId('zen-rail-dot-thread-blocked');
    fireEvent.mouseEnter(firstDot);
    expect(screen.getByTestId('zen-rail-tooltip')).toHaveTextContent('Migration Approval Needed');

    fireEvent.mouseLeave(firstDot);
    expect(screen.queryByTestId('zen-rail-tooltip')).toBeNull();

    fireEvent.mouseLeave(rail);
    expect(rail).toHaveAttribute('data-revealed', 'false');

    fireEvent.focus(firstDot);
    expect(rail).toHaveAttribute('data-revealed', 'true');
    expect(screen.getByTestId('zen-rail-tooltip')).toHaveTextContent('Migration Approval Needed');

    fireEvent.blur(firstDot);
    expect(screen.queryByTestId('zen-rail-tooltip')).toBeNull();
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
    expect(rescuePill).toHaveTextContent('⌘K');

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

    expect(screen.getByTestId('zen-dots-counter')).toHaveTextContent('2 / 2');

    const dot = screen.getByTestId('zen-dot-thread-active');
    fireEvent.mouseEnter(dot);
    expect(screen.getByText(/Active Focus Thread/)).toBeInTheDocument();

    const blockedDot = screen.getByTestId('zen-dot-thread-blocked');
    fireEvent.mouseEnter(blockedDot);
    expect(screen.getByText(/Migration Approval Needed/)).toBeInTheDocument();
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
      version: string;
      name: string;
      preview: { wireframe: { surface: string; muted: string; accent: string; ink: string } };
      themeDefaults: { darkThemeId: string };
      layout: {
        readingMeasure: string;
        sidebarVisibility: string;
        dockVisibility: string;
        surfaceTree: unknown;
      };
      options: Array<{ choices?: Array<{ patch?: { surfaceTree?: unknown } }> }>;
    };

    expect(raw.schemaVersion).toBe(3);
    expect(raw.version).toBe('3.3.0');
    expect(raw.name).toBe('Zen Canvas');
    expect(raw.themeDefaults.darkThemeId).toBe('kite-dark');
    expect(raw.preview.wireframe.surface).toBe('#111318');
    expect(raw.preview.wireframe.muted).toBe('#171a21');
    expect(raw.preview.wireframe.accent).toBe('#a78bfa');
    expect(raw.preview.wireframe.ink).toBe('#f3f4f6');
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
