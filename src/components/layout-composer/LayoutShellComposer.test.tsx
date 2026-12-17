import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import {
  TEMPLATE_CHANGED_EVENT,
  applyTemplateToDocument,
} from '../../lib/templates/templateRuntime';
import { DEFAULT_KITE_TEMPLATE, type KiteTemplateManifest } from '../../lib/templates/templateSchema';
import { LayoutShellComposer } from './LayoutShellComposer';
import { OPEN_LAYOUT_FILE_EVENT } from './layoutComposerTypes';
import type { AgentProfile, Workspace } from '../../types';
import type { ChatThreadSummary } from '../sidebar/types';

vi.mock('../../lib/stages/plansBoardData', () => ({
  usePlansBoardData: () => ({
    columns: {
      pending: [{ id: 't-1', source: 'ticket', title: 'Audit retry budget', column: 'pending', statusLabel: 'Pending', completedChecks: 0, totalChecks: 2 }],
      'in-progress': [{ id: 's-1', source: 'spec', title: 'Layout Shell Composer', column: 'in-progress', statusLabel: 'In Progress', path: 'odd/tasks/layout-shell-composer-and-live-layouts.md', completedChecks: 2, totalChecks: 6 }],
      done: [],
    },
    totalCount: 2,
    loading: false,
    error: null,
    refresh: vi.fn(),
  }),
  filterPlansBoardColumns: (cols: unknown) => cols,
}));

const WORKSPACES: Workspace[] = [
  {
    id: 'ws-1',
    displayName: 'Quota API',
    createdAtUnixMs: 1,
    lastOpenedAtUnixMs: 1,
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
    id: 'th-blocked',
    title: 'Approve quota guard migration',
    workspaceId: 'ws-1',
    status: 'waiting',
    pendingApproval: { requestId: 'req-1', toolName: 'shell' },
    updatedAtUnixMs: Date.now() - 120_000,
  },
  {
    id: 'th-working',
    title: 'Implement live layout bands',
    workspaceId: 'ws-1',
    status: 'running',
    updatedAtUnixMs: Date.now() - 30_000,
  },
  {
    id: 'th-done',
    title: 'Verify preview pipeline',
    workspaceId: 'ws-1',
    status: 'idle',
    unread: true,
    updatedAtUnixMs: Date.now() - 600_000,
  },
];

function makeComposedManifest(
  id: string,
  shellComposition: NonNullable<KiteTemplateManifest['layout']['shellComposition']>
): KiteTemplateManifest {
  return {
    ...DEFAULT_KITE_TEMPLATE,
    schemaVersion: 2,
    id,
    name: id,
    layout: {
      ...DEFAULT_KITE_TEMPLATE.layout,
      stagePreset: 'default',
      sidebarMode: 'hidden',
      sidebarVisibility: 'hidden',
      dockVisibility: 'hidden',
      shellComposition,
    },
  };
}

describe('LayoutShellComposer (Live-Workspace Layouts v3)', () => {
  beforeEach(() => {
    localStorage.clear();
    applyTemplateToDocument(DEFAULT_KITE_TEMPLATE);
  });

  afterEach(() => {
    applyTemplateToDocument(DEFAULT_KITE_TEMPLATE);
    localStorage.clear();
  });

  it('passes through transparently on default without mounting any layout bands', () => {
    render(
      <LayoutShellComposer
        activeLayoutId="default"
        agents={AGENTS}
        onSelectThread={vi.fn()}
        selectedThreadId="th-working"
        selectedWorkspaceId="ws-1"
        threads={THREADS}
        workMode="chat"
        workspaces={WORKSPACES}
      >
        <div data-testid="live-stage">LIVE CHAT</div>
      </LayoutShellComposer>
    );

    expect(screen.getByTestId('live-stage')).toBeInTheDocument();
    expect(screen.queryByTestId('layout-shell-composer')).not.toBeInTheDocument();
  });

  it('renders AgentBoardBand above the always-visible live workspace and focuses threads in place', () => {
    const onSelectThread = vi.fn();
    applyTemplateToDocument(
      makeComposedManifest('board', {
        topBand: 'agent-board',
        topBandHeightPx: 272,
        frameWorkspace: true,
      })
    );

    render(
      <LayoutShellComposer
        activeLayoutId="board"
        agents={AGENTS}
        onSelectThread={onSelectThread}
        selectedThreadId="th-working"
        selectedWorkspaceId="ws-1"
        threads={THREADS}
        workMode="chat"
        workspaces={WORKSPACES}
      >
        <div data-testid="live-stage">LIVE CHAT</div>
      </LayoutShellComposer>
    );

    expect(screen.getByTestId('layout-band-agent-board')).toBeInTheDocument();
    expect(screen.getByTestId('layout-live-workspace-slot')).toBeInTheDocument();
    expect(screen.getByTestId('live-stage')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('layout-board-card-th-blocked'));
    expect(onSelectThread).toHaveBeenCalledWith('th-blocked');
  });

  it('renders MissionHeaderBand + live feed + MissionArrayBand and promotes clicked tiles', () => {
    const onSelectThread = vi.fn();
    applyTemplateToDocument(
      makeComposedManifest('mission', {
        topBand: 'mission-header',
        topBandHeightPx: 74,
        bottomBand: 'mission-array',
        bottomBandHeightPx: 176,
        frameWorkspace: true,
      })
    );

    render(
      <LayoutShellComposer
        activeLayoutId="mission"
        agents={AGENTS}
        onSelectThread={onSelectThread}
        selectedThreadId="th-working"
        selectedWorkspaceId="ws-1"
        threads={THREADS}
        workMode="chat"
        workspaces={WORKSPACES}
      >
        <div data-testid="live-stage">LIVE FEED</div>
      </LayoutShellComposer>
    );

    expect(screen.getByTestId('layout-band-mission-header')).toBeInTheDocument();
    expect(screen.getByTestId('layout-band-mission-array')).toBeInTheDocument();
    expect(screen.getByTestId('live-stage')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('mission-array-tile-th-blocked'));
    expect(onSelectThread).toHaveBeenCalledWith('th-blocked');
  });

  it('renders ZenBarBand + live workspace + ZenDotsBand with needs-you jump and dot switching', () => {
    const onSelectThread = vi.fn();
    applyTemplateToDocument(
      makeComposedManifest('zen', {
        topBand: 'zen-bar',
        topBandHeightPx: 42,
        bottomBand: 'zen-dots',
        bottomBandHeightPx: 40,
        frameWorkspace: true,
      })
    );

    render(
      <LayoutShellComposer
        activeLayoutId="zen"
        agents={AGENTS}
        onSelectThread={onSelectThread}
        selectedThreadId="th-working"
        selectedWorkspaceId="ws-1"
        threads={THREADS}
        workMode="chat"
        workspaces={WORKSPACES}
      >
        <div data-testid="live-stage">ZEN WORKSPACE</div>
      </LayoutShellComposer>
    );

    expect(screen.getByTestId('layout-band-zen-bar')).toBeInTheDocument();
    expect(screen.getByTestId('layout-band-zen-dots')).toBeInTheDocument();
    expect(screen.getByTestId('live-stage')).toBeInTheDocument();

    fireEvent.click(
      within(screen.getByTestId('layout-band-zen-bar')).getByTestId('zen-rescue-pill')
    );
    expect(onSelectThread).toHaveBeenCalledWith('th-blocked');

    fireEvent.click(screen.getByTestId('zen-dot-th-done'));
    expect(onSelectThread).toHaveBeenCalledWith('th-done');
  });

  it('renders Workbench editor above live workspace, IDE status below, and opens files via event', () => {
    applyTemplateToDocument(
      makeComposedManifest('workbench', {
        workspaceCompanion: 'code-editor-top',
        companionRatioPct: 44,
        bottomBand: 'ide-status-strip',
        bottomBandHeightPx: 26,
      })
    );

    render(
      <LayoutShellComposer
        activeLayoutId="workbench"
        agents={AGENTS}
        onSelectThread={vi.fn()}
        selectedThreadId="th-working"
        selectedWorkspaceId="ws-1"
        threads={THREADS}
        workMode="code"
        workspaces={WORKSPACES}
      >
        <div data-testid="live-stage">CODE TERMINAL</div>
      </LayoutShellComposer>
    );

    expect(screen.getByTestId('layout-companion-workbench-editor')).toBeInTheDocument();
    expect(screen.getByTestId('layout-band-ide-status')).toBeInTheDocument();
    expect(screen.getByTestId('live-stage')).toBeInTheDocument();

    fireEvent(
      window,
      new CustomEvent(OPEN_LAYOUT_FILE_EVENT, {
        detail: { relativePath: 'src/quota.ts', workspaceId: 'ws-1' },
      })
    );
    expect(screen.getByText('quota.ts')).toBeInTheDocument();
  });

  it('renders ReviewSplit diff companion beside live workspace and suppresses bands when overlays open', () => {
    applyTemplateToDocument(
      makeComposedManifest('review', {
        workspaceCompanion: 'review-diff-left',
        companionRatioPct: 54,
      })
    );

    const { rerender } = render(
      <LayoutShellComposer
        activeLayoutId="review"
        agents={AGENTS}
        onSelectThread={vi.fn()}
        selectedThreadId="th-working"
        selectedWorkspaceId="ws-1"
        threads={THREADS}
        workMode="chat"
        workspaces={WORKSPACES}
      >
        <div data-testid="live-stage">LIVE AGENT</div>
      </LayoutShellComposer>
    );

    expect(screen.getByTestId('layout-companion-review-diff')).toBeInTheDocument();
    expect(screen.getByTestId('live-stage')).toBeInTheDocument();

    rerender(
      <LayoutShellComposer
        activeLayoutId="review"
        agents={AGENTS}
        onSelectThread={vi.fn()}
        selectedThreadId="th-working"
        selectedWorkspaceId="ws-1"
        suppressed
        threads={THREADS}
        workMode="chat"
        workspaces={WORKSPACES}
      >
        <div data-testid="live-stage">MARKETPLACE OVERLAY</div>
      </LayoutShellComposer>
    );

    expect(screen.queryByTestId('layout-companion-review-diff')).not.toBeInTheDocument();
    expect(screen.getByTestId('live-stage')).toBeInTheDocument();
  });

  it('renders PlansStripBand above live workspace + SpecPreviewCompanion on the right', () => {
    applyTemplateToDocument(
      makeComposedManifest('plans', {
        topBand: 'plans-strip',
        topBandHeightPx: 236,
        workspaceCompanion: 'spec-preview-right',
        companionRatioPct: 38,
        frameWorkspace: true,
      })
    );

    render(
      <LayoutShellComposer
        activeLayoutId="plans"
        agents={AGENTS}
        onSelectThread={vi.fn()}
        selectedThreadId="th-working"
        selectedWorkspaceId="ws-1"
        threads={THREADS}
        workMode="chat"
        workspaces={WORKSPACES}
      >
        <div data-testid="live-stage">LIVE THREAD</div>
      </LayoutShellComposer>
    );

    expect(screen.getByTestId('layout-band-plans-strip')).toBeInTheDocument();
    expect(screen.getByTestId('layout-companion-spec-preview')).toBeInTheDocument();
    expect(screen.getByTestId('live-stage')).toBeInTheDocument();
  });

  it('renders side-by-side Zen Focus (`zen-rail-left`) with vertical dot rail, zero top/bottom bars, and floating needs-you pill', () => {
    const onSelectThread = vi.fn();
    applyTemplateToDocument(
      makeComposedManifest('zen', {
        topBand: 'none',
        bottomBand: 'none',
        workspaceCompanion: 'zen-rail-left',
        frameWorkspace: false,
      })
    );

    render(
      <LayoutShellComposer
        activeLayoutId="zen"
        agents={AGENTS}
        onSelectThread={onSelectThread}
        selectedThreadId="th-working"
        selectedWorkspaceId="ws-1"
        threads={THREADS}
        workMode="chat"
        workspaces={WORKSPACES}
      >
        <div data-testid="live-stage">ZEN SIDE-BY-SIDE</div>
      </LayoutShellComposer>
    );

    expect(screen.getByTestId('layout-companion-zen-rail')).toBeInTheDocument();
    expect(screen.queryByTestId('layout-band-zen-bar')).not.toBeInTheDocument();
    expect(screen.queryByTestId('layout-band-zen-dots')).not.toBeInTheDocument();
    expect(screen.queryByTestId('layout-live-workspace-rail')).not.toBeInTheDocument();
    expect(screen.getByTestId('live-stage')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('zen-needs-you-pill'));
    expect(onSelectThread).toHaveBeenCalledWith('th-blocked');

    fireEvent.click(screen.getByTestId('zen-rail-dot-th-done'));
    expect(onSelectThread).toHaveBeenCalledWith('th-done');
  });

  it('renders side-by-side Agent Board (`agent-board-left`) beside flush live workspace', () => {
    const onSelectThread = vi.fn();
    applyTemplateToDocument(
      makeComposedManifest('board', {
        topBand: 'none',
        bottomBand: 'none',
        workspaceCompanion: 'agent-board-left',
        companionRatioPct: 46,
        frameWorkspace: false,
      })
    );

    render(
      <LayoutShellComposer
        activeLayoutId="board"
        agents={AGENTS}
        onSelectThread={onSelectThread}
        selectedThreadId="th-working"
        selectedWorkspaceId="ws-1"
        threads={THREADS}
        workMode="chat"
        workspaces={WORKSPACES}
      >
        <div data-testid="live-stage">FLUSH LIVE WORKSPACE</div>
      </LayoutShellComposer>
    );

    const board = screen.getByTestId('layout-band-agent-board');
    expect(board).toHaveAttribute('data-orientation', 'side');
    expect(screen.queryByTestId('layout-live-workspace-rail')).not.toBeInTheDocument();
    expect(screen.getByTestId('live-stage')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('layout-board-card-th-blocked'));
    expect(onSelectThread).toHaveBeenCalledWith('th-blocked');
  });

  it('renders Mission Control (`mission-header` + `mission-array-right`) side-by-side without bottom stacking', () => {
    const onSelectThread = vi.fn();
    applyTemplateToDocument(
      makeComposedManifest('mission', {
        topBand: 'mission-header',
        topBandHeightPx: 36,
        bottomBand: 'none',
        workspaceCompanion: 'mission-array-right',
        companionRatioPct: 34,
        frameWorkspace: false,
      })
    );

    render(
      <LayoutShellComposer
        activeLayoutId="mission"
        agents={AGENTS}
        onSelectThread={onSelectThread}
        selectedThreadId="th-working"
        selectedWorkspaceId="ws-1"
        threads={THREADS}
        workMode="chat"
        workspaces={WORKSPACES}
      >
        <div data-testid="live-stage">LIVE COMMAND FEED</div>
      </LayoutShellComposer>
    );

    expect(screen.getByTestId('layout-band-mission-header')).toBeInTheDocument();
    const array = screen.getByTestId('layout-band-mission-array');
    expect(array).toHaveAttribute('data-orientation', 'side');
    expect(screen.queryByTestId('layout-live-workspace-rail')).not.toBeInTheDocument();
    expect(screen.getByTestId('live-stage')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('mission-array-tile-th-blocked'));
    expect(onSelectThread).toHaveBeenCalledWith('th-blocked');
  });

  it('renders side-by-side Code Workbench (`code-editor-left`) and Plans 3-column split (`plans-split`) without remounting live workspace', () => {
    const onMount = vi.fn();
    const Probe: React.FC = () => {
      React.useEffect(() => {
        onMount();
      }, []);
      return <div data-testid="live-stage">INVARIANT STAGE</div>;
    };

    applyTemplateToDocument(
      makeComposedManifest('workbench', {
        topBand: 'none',
        bottomBand: 'ide-status-strip',
        bottomBandHeightPx: 26,
        workspaceCompanion: 'code-editor-left',
        companionRatioPct: 50,
        frameWorkspace: false,
      })
    );

    const { rerender } = render(
      <LayoutShellComposer
        activeLayoutId="workbench"
        agents={AGENTS}
        onSelectThread={vi.fn()}
        selectedThreadId="th-working"
        selectedWorkspaceId="ws-1"
        threads={THREADS}
        workMode="chat"
        workspaces={WORKSPACES}
      >
        <Probe />
      </LayoutShellComposer>
    );

    expect(screen.getByTestId('layout-companion-workbench-editor')).toHaveAttribute(
      'data-orientation',
      'side'
    );
    expect(onMount).toHaveBeenCalledTimes(1);

    const plansManifest = makeComposedManifest('plans', {
      topBand: 'none',
      bottomBand: 'none',
      workspaceCompanion: 'plans-split',
      companionRatioPct: 30,
      frameWorkspace: false,
    });
    applyTemplateToDocument(plansManifest);
    fireEvent(
      window,
      new CustomEvent(TEMPLATE_CHANGED_EVENT, {
        detail: { templateId: 'plans', manifest: plansManifest, isPreview: false },
      })
    );

    rerender(
      <LayoutShellComposer
        activeLayoutId="plans"
        agents={AGENTS}
        onSelectThread={vi.fn()}
        selectedThreadId="th-working"
        selectedWorkspaceId="ws-1"
        threads={THREADS}
        workMode="chat"
        workspaces={WORKSPACES}
      >
        <Probe />
      </LayoutShellComposer>
    );

    expect(screen.getByTestId('layout-band-plans-strip')).toHaveAttribute('data-orientation', 'side');
    expect(screen.getByTestId('layout-companion-spec-preview')).toBeInTheDocument();
    expect(onMount).toHaveBeenCalledTimes(1);
  });

  it('toggles Review Split changed-files drawer cleanly via header button', () => {
    applyTemplateToDocument(
      makeComposedManifest('review', {
        workspaceCompanion: 'review-diff-left',
        companionRatioPct: 54,
        frameWorkspace: false,
      })
    );

    render(
      <LayoutShellComposer
        activeLayoutId="review"
        agents={AGENTS}
        onSelectThread={vi.fn()}
        selectedThreadId="th-working"
        selectedWorkspaceId="ws-1"
        threads={THREADS}
        workMode="chat"
        workspaces={WORKSPACES}
      >
        <div data-testid="live-stage">REVIEW STAGE</div>
      </LayoutShellComposer>
    );

    const reviewRoot = screen.getByTestId('layout-companion-review-diff');
    expect(reviewRoot).not.toHaveAttribute('data-files-collapsed');

    fireEvent.click(screen.getByTestId('layout-review-toggle-files'));
    expect(reviewRoot).toHaveAttribute('data-files-collapsed', 'true');
  });

  it('renders SurfaceTreeRenderer for schemaVersion 3 manifests and passes through when suppressed', () => {
    const v3Manifest: KiteTemplateManifest = {
      ...DEFAULT_KITE_TEMPLATE,
      schemaVersion: 3,
      id: 'review',
      name: 'Review Split',
      layout: {
        ...DEFAULT_KITE_TEMPLATE.layout,
        stagePreset: 'default',
        sidebarMode: 'hidden',
        sidebarVisibility: 'hidden',
        dockVisibility: 'hidden',
        surfaceTree: {
          kind: 'row',
          id: 'review-root',
          children: [
            {
              kind: 'surface',
              id: 'review-tasks',
              surface: 'tasks',
              title: 'Tasks',
              size: { weight: 1 },
              minPx: 300,
              resizable: true,
            },
            {
              kind: 'surface',
              id: 'review-workspace',
              surface: 'workspace',
              size: { weight: 1 },
              minPx: 360,
            },
          ],
        },
      },
    };
    applyTemplateToDocument(v3Manifest);

    const { rerender } = render(
      <LayoutShellComposer
        activeLayoutId="review"
        agents={AGENTS}
        onSelectThread={vi.fn()}
        selectedThreadId="th-working"
        selectedWorkspaceId="ws-1"
        threads={THREADS}
        workMode="chat"
        workspaces={WORKSPACES}
      >
        <div data-testid="live-stage">LIVE V3 WORKSPACE</div>
      </LayoutShellComposer>
    );

    expect(screen.getByTestId('layout-shell-composer')).toHaveAttribute('data-composed', 'true');
    expect(screen.getByTestId('surface-tree-renderer')).toBeInTheDocument();
    expect(screen.getByTestId('layout-live-workspace-slot')).toBeInTheDocument();
    expect(screen.getByTestId('live-stage')).toBeInTheDocument();

    rerender(
      <LayoutShellComposer
        activeLayoutId="review"
        agents={AGENTS}
        onSelectThread={vi.fn()}
        selectedThreadId="th-working"
        selectedWorkspaceId="ws-1"
        suppressed
        threads={THREADS}
        workMode="chat"
        workspaces={WORKSPACES}
      >
        <div data-testid="live-stage">LIVE V3 WORKSPACE</div>
      </LayoutShellComposer>
    );

    expect(screen.queryByTestId('surface-tree-renderer')).not.toBeInTheDocument();
    expect(screen.getByTestId('live-stage')).toBeInTheDocument();
  });
});
