import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  applyTemplateToDocument,
  previewTemplate,
  revertPreviewTemplate,
  setLayoutOption,
  setLayoutResizeOverride,
} from './templateRuntime';
import { DEFAULT_KITE_TEMPLATE, type KiteTemplateManifest } from './templateSchema';
import {
  useEffectiveLayoutStructure,
  useEffectiveShellLayout,
  useLayoutOptions,
  useLayoutResizeOverrides,
} from './useSurfaceSlot';

const STRUCTURAL_MANIFEST: KiteTemplateManifest = {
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
      heightPx: 220,
      defaultPanels: ['terminal', 'odd-tracker'],
    },
    statusBar: 'visible',
    proportions: {
      sidebarWidthPx: 204,
      dockRatioPct: 34,
      bottomDockHeightPx: 256,
    },
    recommendedMods: ['odd-tracker'],
    defaultDockPanels: ['agents', 'quotas'],
  },
  options: [
    {
      id: 'reading-measure',
      label: 'Lectura',
      kind: 'choice',
      defaultValue: 'focused',
      choices: [
        { value: 'focused', label: 'Enfocada', patch: { readingMeasure: 'focused' } },
        { value: 'fluid', label: 'Completa', patch: { readingMeasure: 'fluid' } },
      ],
    },
  ],
};

describe('useEffectiveShellLayout & useEffectiveLayoutStructure', () => {
  beforeEach(() => {
    localStorage.clear();
    applyTemplateToDocument(DEFAULT_KITE_TEMPLATE);
  });

  afterEach(() => {
    revertPreviewTemplate();
    applyTemplateToDocument(DEFAULT_KITE_TEMPLATE);
    localStorage.clear();
  });

  it('tracks active, previewed, option-patched, resized, and reverted Gallery Layouts reactively', () => {
    const shellHook = renderHook(() => useEffectiveShellLayout());
    const structureHook = renderHook(() => useEffectiveLayoutStructure());
    const optionsHook = renderHook(() => useLayoutOptions('mission-control'));
    const resizeHook = renderHook(() => useLayoutResizeOverrides('mission-control'));

    expect(shellHook.result.current).toEqual({
      sidebarPosition: 'left',
      sidebarVariant: 'full',
      dockPosition: 'right',
    });
    expect(structureHook.result.current.stagePreset).toBe('default');
    expect(structureHook.result.current.sidebarMode).toBe('workspace-tree');
    expect(structureHook.result.current.stageArrangement).toBe('single');
    expect(structureHook.result.current.readingMeasure).toBe('fluid');
    expect(structureHook.result.current.sideDockSplit).toBe(false);
    expect(structureHook.result.current.bottomDrawer).toEqual({ visibility: 'closed' });
    expect(structureHook.result.current.statusBar).toBe('hidden');

    act(() => {
      previewTemplate(STRUCTURAL_MANIFEST);
    });

    expect(shellHook.result.current).toEqual({
      sidebarPosition: 'right',
      sidebarVariant: 'compact-rail',
      dockPosition: 'bottom',
    });
    expect(structureHook.result.current.stagePreset).toBe('command-center');
    expect(structureHook.result.current.sidebarMode).toBe('icon-rail');
    expect(structureHook.result.current.readingMeasure).toBe('focused');
    expect(structureHook.result.current.sideDockSplit).toBe(true);
    expect(structureHook.result.current.bottomDrawer.visibility).toBe('peek-strip');
    expect(structureHook.result.current.statusBar).toBe('visible');
    expect(structureHook.result.current.sidebarVisibility).toBe('collapsed');
    expect(structureHook.result.current.recommendedMods).toEqual(['odd-tracker']);

    act(() => {
      setLayoutOption('mission-control', 'reading-measure', 'fluid');
      setLayoutResizeOverride('mission-control', { sideDockWidthPx: 410 });
    });

    expect(structureHook.result.current.readingMeasure).toBe('fluid');
    expect(structureHook.result.current.activeOptions['reading-measure']).toBe('fluid');
    expect(optionsHook.result.current['reading-measure']).toBe('fluid');
    expect(structureHook.result.current.resizeOverrides.sideDockWidthPx).toBe(410);
    expect(resizeHook.result.current.sideDockWidthPx).toBe(410);

    act(() => {
      revertPreviewTemplate();
    });

    expect(shellHook.result.current).toEqual({
      sidebarPosition: 'left',
      sidebarVariant: 'full',
      dockPosition: 'right',
    });
    expect(structureHook.result.current.stagePreset).toBe('default');
    expect(structureHook.result.current.sidebarMode).toBe('workspace-tree');
    expect(structureHook.result.current.bottomDrawer.visibility).toBe('closed');
    expect(structureHook.result.current.statusBar).toBe('hidden');
  });
});
