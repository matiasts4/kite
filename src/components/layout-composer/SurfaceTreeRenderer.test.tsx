import React, { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { SurfaceTreeRenderer } from './SurfaceTreeRenderer';
import type { LayoutSurfaceTreeNode } from '../../lib/templates/surfaceTreeTypes';
import type { SurfaceRenderContext } from '../../lib/surfaces/surfaceRegistry';
import type { ModRuntimeDataContext } from '../../lib/mods/modTypes';
import {
  getLayoutResizeOverrides,
  resetLayoutPreferencesForTests,
} from '../../lib/templates/layoutPreferences';
import {
  getShared,
  resetExtensionSharedBusForTests,
  setShared,
} from '../../lib/extensions/extensionSharedBus';

vi.mock('../views/FilesView', () => ({
  FilesView: () => <div data-testid="mock-files-view">FilesView</div>,
}));

vi.mock('../views/diffs/DiffsView', () => ({
  DiffsView: () => <div data-testid="mock-diffs-view">DiffsView</div>,
}));

vi.mock('./IdeStatusBand', () => ({
  IdeStatusBand: () => <div data-testid="mock-ide-status">IDE Status</div>,
}));

const BASE_MOD_DATA: ModRuntimeDataContext = {
  workspaceName: 'Kite',
  workspaceChangedCount: 3,
  agentsTotalCount: 2,
  agentsRunningCount: 2,
  agentsNeedsYouCount: 0,
  threadsTotalCount: 1,
  threadsActiveTitle: 'Thread 1',
  quotasSummaryPct: 25,
  quotasStatusTone: 'ok',
  quotasActiveLabel: 'Claude',
  tasksPendingCount: 0,
  tasksInProgressCount: 1,
  tasksCompletedCount: 0,
  sessionElapsedLabel: '00:01:00',
  skillsTotalCount: 2,
  contextOccupancyPct: 47,
};

function makeRenderContext(workspaceNode: React.ReactNode): SurfaceRenderContext {
  return {
    workspaceNode,
    workspaces: [
      {
        id: 'ws-1',
        displayName: 'Kite',
        createdAtUnixMs: 1,
        lastOpenedAtUnixMs: 1,
        pinned: false,
        available: true,
      },
    ],
    threads: [
      {
        id: 'th-1',
        title: 'Thread 1',
        workspaceId: 'ws-1',
        status: 'running',
        liveSubagentCount: 3,
        updatedAtUnixMs: Date.now(),
      },
    ],
    agents: [],
    selectedWorkspaceId: 'ws-1',
    selectedThreadId: 'th-1',
    workMode: 'chat',
    scopeKey: 'thread:th-1',
    modRuntimeData: BASE_MOD_DATA,
    onModAction: vi.fn(),
    onSelectThread: vi.fn(),
  };
}

describe('SurfaceTreeRenderer', () => {
  beforeEach(() => {
    resetLayoutPreferencesForTests();
    resetExtensionSharedBusForTests();
  });

  afterEach(() => {
    resetLayoutPreferencesForTests();
    resetExtensionSharedBusForTests();
  });

  it('renders recursive column/row/surface tree with paneHeader telemetry', async () => {
    const tree: LayoutSurfaceTreeNode = {
      kind: 'column',
      id: 'root',
      children: [
        {
          kind: 'row',
          id: 'split',
          size: { weight: 1 },
          children: [
            {
              kind: 'surface',
              id: 'files-pane',
              surface: 'files',
              title: 'Files',
              size: { weight: 1 },
              minPx: 300,
              resizable: true,
            },
            {
              kind: 'surface',
              id: 'workspace-pane',
              surface: 'workspace',
              title: 'Workspace',
              size: { weight: 1 },
              minPx: 360,
              paneHeader: {
                visible: true,
                showContextPct: true,
                showSubagentCount: true,
              },
            },
          ],
        },
        {
          kind: 'surface',
          id: 'status-pane',
          surface: 'band:ide-status-strip',
          size: { px: 26 },
        },
      ],
    };

    render(
      <SurfaceTreeRenderer
        activeLayoutId="workbench"
        tree={tree}
        renderContext={makeRenderContext(<div data-testid="live-stage">LIVE</div>)}
      />
    );

    expect(await screen.findByTestId('mock-files-view')).toBeInTheDocument();
    expect(screen.getByTestId('layout-live-workspace-slot')).toBeInTheDocument();
    expect(screen.getByTestId('live-stage')).toBeInTheDocument();
    expect(screen.getByTestId('mock-ide-status')).toBeInTheDocument();
    expect(screen.getByTestId('surface-ctx-pct-workspace-pane')).toHaveTextContent('ctx 47%');
    expect(screen.getByTestId('surface-subagent-count-workspace-pane')).toHaveTextContent(
      '3 agents'
    );
  });

  it('switches stack tabs synced with extensionSharedBus without remounting workspace', async () => {
    let mountCount = 0;
    const MountTrackedWorkspace: React.FC = () => {
      useEffect(() => {
        mountCount += 1;
      }, []);
      return <div data-testid="tracked-workspace">LIVE</div>;
    };

    const tree: LayoutSurfaceTreeNode = {
      kind: 'row',
      id: 'root',
      children: [
        {
          kind: 'stack',
          id: 'aux-stack',
          activeId: 'files-tab',
          stateKey: 'workbench.aux.tab',
          size: { weight: 1 },
          children: [
            { kind: 'surface', id: 'files-tab', surface: 'files', title: 'Files' },
            { kind: 'surface', id: 'diffs-tab', surface: 'diffs', title: 'Diffs' },
          ],
        },
        {
          kind: 'surface',
          id: 'ws-node',
          surface: 'workspace',
          size: { weight: 1 },
        },
      ],
    };

    render(
      <SurfaceTreeRenderer
        activeLayoutId="workbench"
        tree={tree}
        renderContext={makeRenderContext(<MountTrackedWorkspace />)}
      />
    );

    expect(mountCount).toBe(1);
    expect(await screen.findByTestId('mock-files-view')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('surface-stack-tab-diffs-tab'));
    expect(await screen.findByTestId('mock-diffs-view')).toBeInTheDocument();
    expect(getShared('workbench.aux.tab')).toBe('diffs-tab');
    expect(mountCount).toBe(1);

    // External shared bus update switches back to files-tab
    act(() => {
      setShared('workbench.aux.tab', 'files-tab');
    });
    expect(await screen.findByTestId('mock-files-view')).toBeInTheDocument();
    expect(mountCount).toBe(1);
  });

  it('persists drag-resize width to layoutPreferences and resets on double-click', () => {
    const tree: LayoutSurfaceTreeNode = {
      kind: 'row',
      id: 'review-root',
      children: [
        {
          kind: 'surface',
          id: 'review-diffs',
          surface: 'diffs',
          title: 'Diffs',
          size: { px: 400 },
          minPx: 320,
          maxPx: 900,
          resizable: true,
        },
        {
          kind: 'surface',
          id: 'review-workspace',
          surface: 'workspace',
          size: { weight: 1 },
        },
      ],
    };

    render(
      <SurfaceTreeRenderer
        activeLayoutId="review"
        tree={tree}
        renderContext={makeRenderContext(<div data-testid="live-stage">LIVE</div>)}
      />
    );

    const gutter = screen.getByTestId('surface-gutter-review-diffs');
    fireEvent.pointerDown(gutter, { clientX: 400, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: 480, clientY: 100 });
    fireEvent.pointerUp(window);

    expect(getLayoutResizeOverrides('review').surfaceNodeSizes?.['review-diffs']).toBe(480);

    fireEvent.doubleClick(gutter);
    expect(getLayoutResizeOverrides('review').surfaceNodeSizes?.['review-diffs']).toBeUndefined();
  });
});
