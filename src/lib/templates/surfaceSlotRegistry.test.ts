import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  resolveEffectiveLayoutStructure,
  resolveEffectiveShellLayout,
  syncShellAndSlotAttributes,
} from './surfaceSlotRegistry';
import {
  applyTemplateToDocument,
  previewTemplate,
  revertPreviewTemplate,
  setLayoutOption,
  setLayoutResizeOverride,
} from './templateRuntime';
import { DEFAULT_KITE_TEMPLATE, type KiteTemplateManifest } from './templateSchema';

function makeCustomLayoutManifest(
  overrides: Partial<KiteTemplateManifest['layout']> = {},
  manifestOverrides: Partial<KiteTemplateManifest> = {}
): KiteTemplateManifest {
  return {
    ...DEFAULT_KITE_TEMPLATE,
    schemaVersion: 2,
    id: 'mission-control',
    name: 'Mission Control',
    layout: {
      ...DEFAULT_KITE_TEMPLATE.layout,
      sidebarPosition: 'right',
      sidebarVariant: 'compact-rail',
      sidebarMode: 'icon-rail',
      dockPosition: 'bottom',
      stagePreset: 'command-center',
      stageArrangement: 'command-center',
      readingMeasure: 'focused',
      sidebarVisibility: 'collapsed',
      dockVisibility: 'visible',
      sideDockSplit: true,
      bottomDrawer: {
        visibility: 'peek-strip',
        heightPx: 228,
        defaultPanels: ['terminal', 'files'],
      },
      statusBar: 'visible',
      proportions: {
        sidebarWidthPx: 210,
        dockRatioPct: 36,
        bottomDockHeightPx: 260,
      },
      recommendedMods: ['odd-tracker', 'quotas'],
      defaultDockPanels: ['agents', 'quotas'],
      ...overrides,
    },
    options: [
      {
        id: 'sidebar-mode',
        label: 'Sidebar',
        kind: 'choice',
        defaultValue: 'icon-rail',
        choices: [
          {
            value: 'icon-rail',
            label: 'Icon Rail',
            patch: { sidebarMode: 'icon-rail', sidebarVisibility: 'collapsed' },
          },
          {
            value: 'hidden',
            label: 'Oculta',
            patch: { sidebarMode: 'hidden', sidebarVisibility: 'hidden' },
          },
        ],
      },
      {
        id: 'dock-split',
        label: 'Dividir dock',
        kind: 'switch',
        defaultValue: true,
        truePatch: { sideDockSplit: true },
        falsePatch: { sideDockSplit: false, bottomDrawer: { visibility: 'open' } },
      },
    ],
    slots: {
      subagentVisualizer: 'tactical-cards',
      chatComposer: 'floating-island',
      quotasVisualizer: 'radial-gauges',
    },
    ...manifestOverrides,
  };
}

describe('layout structure resolution (surfaceSlotRegistry)', () => {
  beforeEach(() => {
    localStorage.clear();
    applyTemplateToDocument(DEFAULT_KITE_TEMPLATE);
  });

  afterEach(() => {
    revertPreviewTemplate();
    applyTemplateToDocument(DEFAULT_KITE_TEMPLATE);
    localStorage.clear();
  });

  it('resolves default shell layout and structure cleanly when default template is active', () => {
    expect(resolveEffectiveShellLayout()).toEqual({
      sidebarPosition: 'left',
      sidebarVariant: 'full',
      dockPosition: 'right',
    });

    expect(resolveEffectiveLayoutStructure()).toEqual({
      sidebarPosition: 'left',
      sidebarVariant: 'full',
      sidebarMode: 'workspace-tree',
      dockPosition: 'right',
      stagePreset: 'default',
      stageArrangement: 'single',
      readingMeasure: 'fluid',
      sidebarVisibility: 'visible',
      dockVisibility: 'visible',
      sideDockSplit: false,
      bottomDrawer: { visibility: 'closed' },
      statusBar: 'hidden',
      proportions: {},
      defaultDockPanels: ['agents'],
      recommendedMods: [],
      activeOptions: {},
      resizeOverrides: {},
    });
  });

  it('resolves structural layout properties and applies persisted functional options & resize overrides', () => {
    const custom = makeCustomLayoutManifest();
    applyTemplateToDocument(custom);

    expect(resolveEffectiveShellLayout()).toEqual({
      sidebarPosition: 'right',
      sidebarVariant: 'compact-rail',
      dockPosition: 'bottom',
    });

    expect(resolveEffectiveLayoutStructure()).toEqual({
      sidebarPosition: 'right',
      sidebarVariant: 'compact-rail',
      sidebarMode: 'icon-rail',
      dockPosition: 'bottom',
      stagePreset: 'command-center',
      stageArrangement: 'command-center',
      readingMeasure: 'focused',
      sidebarVisibility: 'collapsed',
      dockVisibility: 'visible',
      sideDockSplit: true,
      bottomDrawer: {
        visibility: 'peek-strip',
        heightPx: 228,
        defaultPanels: ['terminal', 'files'],
      },
      statusBar: 'visible',
      proportions: {
        sidebarWidthPx: 210,
        dockRatioPct: 36,
        bottomDockHeightPx: 260,
      },
      defaultDockPanels: ['agents', 'quotas'],
      recommendedMods: ['odd-tracker', 'quotas'],
      activeOptions: {
        'sidebar-mode': 'icon-rail',
        'dock-split': true,
      },
      resizeOverrides: {},
    });

    // Mutating persisted options patches effective layout structure AND updates DOM attributes live.
    setLayoutOption('mission-control', 'sidebar-mode', 'hidden');
    setLayoutOption('mission-control', 'dock-split', false);
    setLayoutResizeOverride('mission-control', { sidebarWidthPx: 260, bottomDrawerHeightPx: 300 });

    const patched = resolveEffectiveLayoutStructure();
    expect(patched.sidebarMode).toBe('hidden');
    expect(patched.sidebarVisibility).toBe('hidden');
    expect(patched.sideDockSplit).toBe(false);
    expect(patched.bottomDrawer).toEqual({
      visibility: 'open',
      heightPx: 228,
      defaultPanels: ['terminal', 'files'],
    });
    expect(patched.resizeOverrides).toEqual({
      sidebarWidthPx: 260,
      bottomDrawerHeightPx: 300,
    });
    expect(document.documentElement.getAttribute('data-shell-sidebar-mode')).toBe('hidden');
    expect(document.documentElement.getAttribute('data-shell-bottom-drawer')).toBe('open');
    expect(document.documentElement.getAttribute('data-shell-side-dock-split')).toBe('false');

    const preview = makeCustomLayoutManifest({
      sidebarPosition: 'left',
      stagePreset: 'plans-board',
      stageArrangement: 'plans-board',
      statusBar: 'hidden',
    });
    previewTemplate(preview);
    expect(resolveEffectiveLayoutStructure().stagePreset).toBe('plans-board');
    expect(resolveEffectiveLayoutStructure().stageArrangement).toBe('plans-board');
    expect(resolveEffectiveLayoutStructure().statusBar).toBe('hidden');
  });

  it('syncs all v2 data-shell-* attributes on non-default layouts and clears 100% on default', () => {
    document.documentElement.setAttribute('data-slot-composer', 'floating-island');
    document.documentElement.setAttribute('data-slot-subagents', 'tactical-cards');
    document.documentElement.setAttribute('data-slot-quotas', 'radial-gauges');

    const custom = makeCustomLayoutManifest();
    syncShellAndSlotAttributes(custom);

    expect(document.documentElement.getAttribute('data-shell-sidebar-pos')).toBe('right');
    expect(document.documentElement.getAttribute('data-shell-sidebar-variant')).toBe(
      'compact-rail'
    );
    expect(document.documentElement.getAttribute('data-shell-sidebar-mode')).toBe('icon-rail');
    expect(document.documentElement.getAttribute('data-shell-dock-pos')).toBe('bottom');
    expect(document.documentElement.getAttribute('data-shell-statusbar')).toBe('visible');
    expect(document.documentElement.getAttribute('data-shell-stage-preset')).toBe(
      'command-center'
    );
    expect(document.documentElement.getAttribute('data-shell-stage-arrangement')).toBe(
      'command-center'
    );
    expect(document.documentElement.getAttribute('data-shell-reading-measure')).toBe('focused');
    expect(document.documentElement.getAttribute('data-shell-bottom-drawer')).toBe('peek-strip');
    expect(document.documentElement.getAttribute('data-shell-side-dock-split')).toBe('true');
    expect(document.documentElement.getAttribute('data-shell-sidebar-visibility')).toBe(
      'collapsed'
    );
    expect(document.documentElement.hasAttribute('data-slot-composer')).toBe(false);
    expect(document.documentElement.hasAttribute('data-slot-subagents')).toBe(false);
    expect(document.documentElement.hasAttribute('data-slot-quotas')).toBe(false);

    syncShellAndSlotAttributes(DEFAULT_KITE_TEMPLATE);
    expect(document.documentElement.hasAttribute('data-shell-sidebar-pos')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-sidebar-variant')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-sidebar-mode')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-dock-pos')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-statusbar')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-stage-preset')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-stage-arrangement')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-reading-measure')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-bottom-drawer')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-side-dock-split')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-sidebar-visibility')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-dock-visibility')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-top-band')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-bottom-band')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-workspace-companion')).toBe(false);
  });

  it('resolves shellComposition, merges option patches, and clears composition attributes on default', () => {
    const composed = makeCustomLayoutManifest(
      {
        stagePreset: 'default',
        stageArrangement: 'single',
        sidebarMode: 'hidden',
        sidebarVisibility: 'hidden',
        dockVisibility: 'hidden',
        shellComposition: {
          topBand: 'agent-board',
          topBandHeightPx: 280,
          bottomBand: 'none',
          workspaceCompanion: 'none',
          frameWorkspace: true,
        },
      },
      {
        id: 'board',
        name: 'Agent Board',
        options: [
          {
            id: 'companion-mode',
            label: 'Vista',
            kind: 'choice',
            defaultValue: 'board-only',
            choices: [
              { value: 'board-only', label: 'Board', patch: {} },
              {
                value: 'with-spec',
                label: 'Con Spec',
                patch: {
                  shellComposition: { workspaceCompanion: 'spec-preview-right', companionRatioPct: 42 },
                },
              },
            ],
          },
        ],
      }
    );

    applyTemplateToDocument(composed);
    const resolved = resolveEffectiveLayoutStructure();
    expect(resolved.shellComposition).toEqual({
      topBand: 'agent-board',
      topBandHeightPx: 280,
      bottomBand: 'none',
      workspaceCompanion: 'none',
      frameWorkspace: true,
    });
    expect(document.documentElement.getAttribute('data-shell-top-band')).toBe('agent-board');
    expect(document.documentElement.hasAttribute('data-shell-workspace-companion')).toBe(false);

    setLayoutOption('board', 'companion-mode', 'with-spec');
    expect(resolveEffectiveLayoutStructure().shellComposition?.workspaceCompanion).toBe(
      'spec-preview-right'
    );
    expect(document.documentElement.getAttribute('data-shell-workspace-companion')).toBe(
      'spec-preview-right'
    );

    applyTemplateToDocument(DEFAULT_KITE_TEMPLATE);
    expect(document.documentElement.hasAttribute('data-shell-top-band')).toBe(false);
    expect(document.documentElement.hasAttribute('data-shell-workspace-companion')).toBe(false);
  });
});
