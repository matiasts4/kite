import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import workbenchManifest from '../../../template-packs/packs/workbench/template.json';
import {
  getShared,
  resetExtensionSharedBusForTests,
  setShared,
} from '../../lib/extensions/extensionSharedBus';
import { resetLayoutPreferencesForTests } from '../../lib/templates/layoutPreferences';
import { getLayoutOptions } from '../../lib/templates/layoutPreferences';
import { validateSurfaceTree } from '../../lib/templates/surfaceTreeTypes';
import {
  normalizeBackendTemplateManifest,
  type BackendTemplateManifestDto,
} from '../../lib/ipc/templateCatalog';
import type { SurfaceRenderContext } from '../../lib/surfaces/surfaceRegistry';
import {
  consumePendingLayoutFileOpen,
  queuePendingLayoutFileOpen,
} from './layoutComposerTypes';
import { CODE_STUDIO_ACTIVE_FILE_PATH_KEY } from './CodeStudioHeader';
import { CODE_STUDIO_ACTIVE_SURFACE_KEY } from './IdeStatusBand';
import { SurfaceTreeRenderer } from './SurfaceTreeRenderer';

vi.mock('../views/FilesView', () => ({
  FilesView: ({
    defaultHideTree,
    hideToolbar,
  }: {
    defaultHideTree?: boolean;
    hideToolbar?: boolean;
  }) => (
    <div
      data-testid="mock-files-view"
      data-hide-tree={defaultHideTree ? 'true' : 'false'}
      data-hide-toolbar={hideToolbar ? 'true' : 'false'}
    >
      FilesView
    </div>
  ),
}));

vi.mock('../views/diffs/DiffsView', () => ({
  DiffsView: () => <div data-testid="mock-diffs-view">DiffsView</div>,
}));

vi.mock('../../lib/mods/useModHostSlice', () => ({
  useModHostSlice: (slice: string) => {
    if (slice === 'git') {
      return {
        workspaceId: 'ws-1',
        workspaceName: 'kite',
        branch: 'feat/code-studio',
        ahead: 3,
        behind: 0,
        changedCount: 4,
        modifiedFiles: [],
        worktrees: [
          { path: '/repo', branch: 'feat/code-studio', isMain: true },
          { path: '/repo-wt', branch: 'fix/other', isMain: false },
        ],
      };
    }
    if (slice === 'ports') {
      return [{ port: 5173, url: 'http://localhost:5173', workspaceId: 'ws-1' }];
    }
    return [];
  },
}));

function makeRenderContext(): SurfaceRenderContext {
  return {
    workspaceNode: <div data-testid="live-stage">LIVE</div>,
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
    threads: [{ id: 'th-1', title: 'Thread 1', workspaceId: 'ws-1', status: 'running', updatedAtUnixMs: 1 }],
    agents: [],
    selectedWorkspaceId: 'ws-1',
    selectedThreadId: 'th-1',
    workMode: 'chat',
    scopeKey: 'thread:th-1',
    modRuntimeData: {
      workspaceName: 'Kite',
      workspaceChangedCount: 4,
      agentsTotalCount: 1,
      agentsRunningCount: 1,
      agentsNeedsYouCount: 0,
      threadsTotalCount: 1,
      threadsActiveTitle: 'Thread 1',
      quotasSummaryPct: 20,
      quotasStatusTone: 'ok',
      quotasActiveLabel: 'Claude',
      tasksPendingCount: 0,
      tasksInProgressCount: 0,
      tasksCompletedCount: 0,
      sessionElapsedLabel: '00:01:00',
      skillsTotalCount: 1,
    },
    onModAction: vi.fn(),
    onSelectThread: vi.fn(),
  };
}

describe('Code Studio v3.3 pilot layout', () => {
  beforeEach(() => {
    resetExtensionSharedBusForTests();
    resetLayoutPreferencesForTests();
    consumePendingLayoutFileOpen();
  });

  afterEach(() => {
    resetExtensionSharedBusForTests();
    resetLayoutPreferencesForTests();
  });

  it('validates workbench/template.json with hideToolbar, neutral kite-dark defaults, and zero ide-status-strip', () => {
    const res = validateSurfaceTree(workbenchManifest.layout.surfaceTree);
    expect(res.ok).toBe(true);
    expect(workbenchManifest.layout.shellComposition.bottomBand).toBe('none');
    expect(workbenchManifest.preview.wireframe.bottomBand).toBe('none');

    const raw = JSON.stringify(workbenchManifest.layout.surfaceTree);
    expect(raw).not.toContain('band:ide-status-strip');
    expect(raw).toContain('band:code-studio-header');
    expect(raw).toContain('"hideTreeByDefault":true');
    expect(raw).toContain('"hideToolbar":true');
    expect(raw).toContain('"title":"Agent Thread"');

    const fullRaw = JSON.stringify(workbenchManifest);
    const matches = fullRaw.match(/"hideToolbar":true/g) ?? [];
    expect(matches.length).toBe(5);

    expect(workbenchManifest.themeDefaults).toMatchObject({
      appearanceMode: 'dark',
      darkThemeId: 'kite-dark',
      backdropPreset: 'none',
      accent: null,
      surfaceTranslucent: false,
    });
  });

  it('renders unified CodeStudioHeader with live breadcrumb and switches Code | Review + Split mode', async () => {
    const res = validateSurfaceTree(workbenchManifest.layout.surfaceTree);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    render(
      <SurfaceTreeRenderer
        activeLayoutId="workbench"
        tree={res.tree}
        renderContext={makeRenderContext()}
      />
    );

    expect(screen.getByTestId('code-studio-header')).toBeInTheDocument();
    expect(screen.queryByTestId('surface-stack-tab-code-studio-files')).toBeNull();
    expect(screen.queryByTestId('code-studio-breadcrumb')).toBeNull();
    expect(screen.getByTestId('code-studio-changed-count')).toHaveTextContent('4');
    expect(screen.getByTestId('code-studio-worktrees')).toHaveTextContent('2');
    expect(screen.getByTestId('code-studio-port-btn')).toHaveTextContent(':5173');
    const filesMock = await screen.findByTestId('mock-files-view');
    expect(filesMock).toHaveAttribute('data-hide-tree', 'true');
    expect(filesMock).toHaveAttribute('data-hide-toolbar', 'true');

    act(() => {
      setShared(CODE_STUDIO_ACTIVE_FILE_PATH_KEY, 'src/quota.ts');
    });
    expect(screen.getByTestId('code-studio-breadcrumb')).toHaveTextContent('src/quota.ts');

    act(() => {
      setShared(CODE_STUDIO_ACTIVE_FILE_PATH_KEY, null);
    });
    expect(screen.queryByTestId('code-studio-breadcrumb')).toBeNull();

    fireEvent.click(screen.getByTestId('code-studio-toggle-review'));
    expect(getShared(CODE_STUDIO_ACTIVE_SURFACE_KEY)).toBe('code-studio-diffs');
    expect(await screen.findByTestId('mock-diffs-view')).toBeInTheDocument();

    act(() => {
      setShared(CODE_STUDIO_ACTIVE_SURFACE_KEY, 'code-studio-files');
    });
    expect(await screen.findByTestId('mock-files-view')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('code-studio-split-toggle'));
    expect(getLayoutOptions('workbench')['editor-position']).toBe('stacked');
  });

  it('queues and consumes pending layout file opens once', () => {
    queuePendingLayoutFileOpen({ relativePath: 'src/quota.ts', workspaceId: 'ws-1' });
    expect(consumePendingLayoutFileOpen()).toEqual({
      relativePath: 'src/quota.ts',
      workspaceId: 'ws-1',
    });
    expect(consumePendingLayoutFileOpen()).toBeNull();
  });

  it('preserves layout.surfaceTree and option patch surfaceTree in normalizeBackendTemplateManifest', () => {
    const normalized = normalizeBackendTemplateManifest({
      id: 'workbench',
      packDir: '/tmp/workbench',
      assets: [],
      diskSizeBytes: 1234,
      manifest: workbenchManifest as unknown as BackendTemplateManifestDto,
    });
    expect(normalized).not.toBeNull();
    expect(normalized?.layout.surfaceTree).toEqual(workbenchManifest.layout.surfaceTree);
    const editorOpt = normalized?.options?.find((opt) => opt.id === 'editor-position');
    expect(editorOpt?.kind).toBe('choice');
    const stackedChoice =
      editorOpt?.kind === 'choice'
        ? editorOpt.choices?.find((choice) => choice.value === 'stacked')
        : undefined;
    expect(stackedChoice?.patch.surfaceTree).toBeDefined();
    expect(JSON.stringify(stackedChoice?.patch.surfaceTree)).toContain('band:code-studio-header');
  });
});
