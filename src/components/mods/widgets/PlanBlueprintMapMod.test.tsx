import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import planBlueprintManifest from '../../../../template-packs/mods/plan-blueprint-map/mod.json';
import {
  batchPublishModHostSlices,
  deriveLegacyModRuntimeData,
  resetModHostStoreForTests,
} from '../../../lib/mods/modHostContext';
import { MOD_INSERT_PROMPT_EVENT } from '../../../lib/mods/modIntentDispatcher';
import { validateModManifest, type KiteModManifest } from '../../../lib/mods/modSchema';
import { PlanBlueprintMapMod } from './PlanBlueprintMapMod';

const rawManifest = planBlueprintManifest as unknown as KiteModManifest;

function makeProps(overrides: Partial<React.ComponentProps<typeof PlanBlueprintMapMod>> = {}) {
  return {
    manifest: rawManifest,
    region: 'right-dock' as const,
    slot: 'right-dock' as const,
    data: deriveLegacyModRuntimeData(),
    onAction: vi.fn(),
    onOpenFile: vi.fn(),
    onOpenInDock: vi.fn(),
    ...overrides,
  };
}

describe('PlanBlueprintMapMod', () => {
  afterEach(() => {
    resetModHostStoreForTests();
    vi.restoreAllMocks();
  });

  it('ships a valid schemaVersion 3 manifest with overlay, paletteCommands, and slots', () => {
    const res = validateModManifest(rawManifest);
    expect(res.ok, res.ok ? '' : res.errors.join('; ')).toBe(true);
    if (!res.ok) return;
    expect(res.manifest.schemaVersion).toBe(3);
    expect(res.manifest.version).toBe('1.1.0');
    expect(res.manifest.overlay?.kind).toBe('dialog');
    expect(res.manifest.overlay?.widthPx).toBe(980);
    expect(res.manifest.overlay?.heightPx).toBe(640);
    expect(res.manifest.paletteCommands?.[0]?.id).toBe('plan-blueprint-open');
  });

  it('renders Live Plan DAG with ODD nodes, live agent editing arcs, zoom controls, and node inspector actions', () => {
    batchPublishModHostSlices({
      oddSpecs: [
        {
          id: 'spec-1',
          slug: 'platform-core',
          title: 'Platform Core',
          relativePath: 'odd/tasks/platform-core.md',
          totalTasks: 4,
          completedTasks: 4,
          pendingTasks: 0,
          progressPct: 100,
        },
        {
          id: 'spec-2',
          slug: 'plan-blueprint-map',
          title: 'Plan Blueprint Map',
          relativePath: 'odd/tasks/plan-blueprint-map.md',
          totalTasks: 4,
          completedTasks: 2,
          pendingTasks: 2,
          progressPct: 50,
          activeTaskId: 'T2',
        },
      ],
      agents: [
        {
          id: 'agent-1',
          name: 'Frontend Worker',
          status: 'running',
          tool: 'edit_file',
          threadId: 'thread-9',
          elapsedMs: 12_000,
        },
        {
          id: 'agent-2',
          name: 'Verifier',
          status: 'completed',
          elapsedMs: 45_000,
        },
      ],
      threads: [
        {
          id: 'thread-9',
          title: 'Build Plan Blueprint Map',
          status: 'running',
          isActive: true,
        },
      ],
      git: {
        workspaceId: 'ws-1',
        workspaceName: 'kite',
        branch: 'feat/plan-blueprint',
        ahead: 1,
        behind: 0,
        changedCount: 2,
        modifiedFiles: [
          { path: 'src/components/mods/widgets/PlanBlueprintMapMod.tsx', status: 'M' },
          { path: 'src/components/mods/widgets/planBlueprintGraph.ts', status: 'A' },
        ],
        worktrees: [{ path: 'C:/repo/kite', branch: 'feat/plan-blueprint', isMain: true }],
      },
    });

    const onOpenFile = vi.fn();
    render(<PlanBlueprintMapMod {...makeProps({ onOpenFile })} />);

    expect(screen.getByTestId('plan-blueprint-map-root')).toBeTruthy();
    expect(screen.getByTestId('plan-node-spec:plan-blueprint-map')).toBeTruthy();
    expect(screen.getByTestId('agent-arc-agent-1').textContent).toContain('Editing ·');

    // Zoom controls (+ / - / Fit)
    expect(screen.getByTestId('plan-blueprint-zoom-value').textContent).toBe('100%');
    fireEvent.click(screen.getByTestId('plan-blueprint-zoom-in'));
    expect(screen.getByTestId('plan-blueprint-zoom-value').textContent).toBe('115%');
    fireEvent.click(screen.getByTestId('plan-blueprint-zoom-fit'));
    expect(screen.getByTestId('plan-blueprint-zoom-value').textContent).toBe('100%');

    // Node inspector drawer
    fireEvent.click(screen.getByTestId('plan-node-spec:plan-blueprint-map'));
    expect(screen.getByTestId('plan-node-inspector')).toBeTruthy();
    fireEvent.click(screen.getByTestId('inspector-open-spec'));
    expect(onOpenFile).toHaveBeenCalledWith('odd/tasks/plan-blueprint-map.md');
  });

  it('falls back to INFERRED git branch/worktree nodes when zero ODD specs exist', () => {
    batchPublishModHostSlices({
      oddSpecs: [],
      git: {
        workspaceId: 'ws-2',
        workspaceName: 'demo-app',
        branch: 'feat/inferred-dag',
        ahead: 0,
        behind: 0,
        changedCount: 1,
        modifiedFiles: [{ path: 'src/index.ts', status: 'M' }],
        worktrees: [{ path: 'C:/repo/demo-app', branch: 'feat/inferred-dag', isMain: true, dirtyCount: 1 }],
      },
    });

    render(<PlanBlueprintMapMod {...makeProps()} />);

    expect(screen.getAllByText('INFERRED').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByTestId('plan-node-inferred:branch:feat/inferred-dag')).toBeTruthy();
  });

  it('opens inline scoped edit prompt on pressing E in Architecture Blueprint and dispatches kite:insert-prompt', () => {
    const receivedPrompts: Array<{ text: string; submit?: boolean }> = [];
    const listener = (event: Event) => {
      const custom = event as CustomEvent<{ text: string; submit?: boolean }>;
      if (custom.detail) receivedPrompts.push(custom.detail);
    };
    window.addEventListener(MOD_INSERT_PROMPT_EVENT, listener);

    try {
      render(
        <PlanBlueprintMapMod
          {...makeProps({
            config: {
              defaultTab: 'blueprint',
              mermaidSource: 'flowchart LR\n  ui_canvas[Plan Canvas] --> ipc_bridge[IPC Bridge]',
            },
          })}
        />
      );

      const node = screen.getByTestId('blueprint-node-ui_canvas');
      fireEvent.click(node);
      expect(screen.getByTestId('blueprint-node-inspector')).toBeTruthy();
      expect(screen.getByText('Owner path')).toBeTruthy();
      expect(screen.getByText('Linked tasks')).toBeTruthy();
      expect(screen.getByTestId('blueprint-request-edit-btn').textContent).toContain('Dispatch edit to thread');

      // Press `E` to open inline scoped change prompt box
      fireEvent.keyDown(window, { key: 'E' });
      const input = screen.getByTestId('blueprint-scoped-edit-input');
      fireEvent.change(input, { target: { value: 'add minimap overview toggle' } });
      fireEvent.submit(screen.getByTestId('blueprint-scoped-edit-form'));

      expect(receivedPrompts).toHaveLength(1);
      expect(receivedPrompts[0].text).toBe(
        'Scoped architecture change on node Plan Canvas (ui_canvas): add minimap overview toggle'
      );
      expect(receivedPrompts[0].submit).toBe(true);
    } finally {
      window.removeEventListener(MOD_INSERT_PROMPT_EVENT, listener);
    }
  });

  it('renders compact summary views for sidebar and status-bar slots', () => {
    batchPublishModHostSlices({
      oddSpecs: [
        {
          id: 's1',
          slug: 'core-spec',
          title: 'Core Spec',
          relativePath: 'odd/tasks/core-spec.md',
          totalTasks: 2,
          completedTasks: 1,
          pendingTasks: 1,
          progressPct: 50,
        },
      ],
    });

    const { unmount } = render(
      <PlanBlueprintMapMod {...makeProps({ region: 'sidebar', slot: 'sidebar.mod-dock' })} />
    );
    expect(screen.getByTestId('plan-blueprint-sidebar')).toBeTruthy();
    expect(screen.getByText('Core Spec')).toBeTruthy();
    expect(screen.getByText('1/2 done')).toBeTruthy();
    unmount();

    render(<PlanBlueprintMapMod {...makeProps({ region: 'status-bar', slot: 'status-bar' })} />);
    expect(screen.getByTestId('plan-blueprint-statusbar')).toBeTruthy();
    expect(screen.getByTestId('plan-blueprint-statusbar').textContent).toContain('Plan 50%');
  });
});
