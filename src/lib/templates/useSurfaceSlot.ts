import { useEffect, useState } from 'react';
import {
  LAYOUT_PREFERENCES_CHANGED_EVENT,
  getLayoutOptions,
  getLayoutResizeOverrides,
  getLayoutScopeBindings,
} from './layoutPreferences';
import {
  resolveEffectiveLayoutStructure,
  resolveEffectiveShellLayout,
} from './surfaceSlotRegistry';
import type {
  EffectiveLayoutStructure,
  EffectiveShellLayout,
  LayoutOptionValues,
  LayoutResizeOverrides,
  LayoutScopeBindings,
} from './surfaceSlotTypes';
import { TEMPLATE_CHANGED_EVENT } from './templateRuntime';

function subscribeToTemplateEvents(onChange: () => void): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }
  window.addEventListener(TEMPLATE_CHANGED_EVENT, onChange);
  window.addEventListener(LAYOUT_PREFERENCES_CHANGED_EVENT, onChange);
  return () => {
    window.removeEventListener(TEMPLATE_CHANGED_EVENT, onChange);
    window.removeEventListener(LAYOUT_PREFERENCES_CHANGED_EVENT, onChange);
  };
}

function shallowEqualRecord(
  a: Record<string, unknown>,
  b: Record<string, unknown>
): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

function areLayoutStructuresEqual(
  prev: EffectiveLayoutStructure,
  next: EffectiveLayoutStructure
): boolean {
  return (
    prev.sidebarPosition === next.sidebarPosition &&
    prev.sidebarVariant === next.sidebarVariant &&
    prev.sidebarMode === next.sidebarMode &&
    prev.dockPosition === next.dockPosition &&
    prev.stagePreset === next.stagePreset &&
    prev.stageArrangement === next.stageArrangement &&
    prev.readingMeasure === next.readingMeasure &&
    prev.sidebarVisibility === next.sidebarVisibility &&
    prev.dockVisibility === next.dockVisibility &&
    prev.sideDockSplit === next.sideDockSplit &&
    prev.bottomDrawer.visibility === next.bottomDrawer.visibility &&
    prev.bottomDrawer.heightPx === next.bottomDrawer.heightPx &&
    (prev.bottomDrawer.defaultPanels?.join(',') ?? '') ===
      (next.bottomDrawer.defaultPanels?.join(',') ?? '') &&
    prev.statusBar === next.statusBar &&
    prev.proportions.sidebarWidthPx === next.proportions.sidebarWidthPx &&
    prev.proportions.dockRatioPct === next.proportions.dockRatioPct &&
    prev.proportions.bottomDockHeightPx === next.proportions.bottomDockHeightPx &&
    prev.defaultDockPanels.join(',') === next.defaultDockPanels.join(',') &&
    prev.recommendedMods.join(',') === next.recommendedMods.join(',') &&
    shallowEqualRecord(prev.activeOptions, next.activeOptions) &&
    shallowEqualRecord(
      (prev.resizeOverrides.surfaceNodeSizes ?? {}) as Record<string, unknown>,
      (next.resizeOverrides.surfaceNodeSizes ?? {}) as Record<string, unknown>
    ) &&
    shallowEqualRecord(
      { ...prev.resizeOverrides, surfaceNodeSizes: undefined } as Record<string, unknown>,
      { ...next.resizeOverrides, surfaceNodeSizes: undefined } as Record<string, unknown>
    ) &&
    shallowEqualRecord(
      (prev.shellComposition ?? {}) as Record<string, unknown>,
      (next.shellComposition ?? {}) as Record<string, unknown>
    ) &&
    (prev.surfaceTree === next.surfaceTree ||
      JSON.stringify(prev.surfaceTree ?? null) === JSON.stringify(next.surfaceTree ?? null))
  );
}

export function useEffectiveShellLayout(): EffectiveShellLayout {
  const [layout, setLayout] = useState<EffectiveShellLayout>(() =>
    resolveEffectiveShellLayout()
  );

  useEffect(() => {
    const sync = () => {
      const next = resolveEffectiveShellLayout();
      setLayout((prev) =>
        prev.sidebarPosition === next.sidebarPosition &&
        prev.sidebarVariant === next.sidebarVariant &&
        prev.dockPosition === next.dockPosition
          ? prev
          : next
      );
    };
    sync();
    return subscribeToTemplateEvents(sync);
  }, []);

  return layout;
}

export function useEffectiveLayoutStructure(): EffectiveLayoutStructure {
  const [structure, setStructure] = useState<EffectiveLayoutStructure>(() =>
    resolveEffectiveLayoutStructure()
  );

  useEffect(() => {
    const sync = () => {
      const next = resolveEffectiveLayoutStructure();
      setStructure((prev) => (areLayoutStructuresEqual(prev, next) ? prev : next));
    };
    sync();
    return subscribeToTemplateEvents(sync);
  }, []);

  return structure;
}

export function useLayoutOptions(layoutId: string): LayoutOptionValues {
  const [options, setOptions] = useState<LayoutOptionValues>(() => getLayoutOptions(layoutId));

  useEffect(() => {
    const sync = () => {
      const next = getLayoutOptions(layoutId);
      setOptions((prev) => (shallowEqualRecord(prev, next) ? prev : next));
    };
    sync();
    return subscribeToTemplateEvents(sync);
  }, [layoutId]);

  return options;
}

export function useLayoutResizeOverrides(layoutId: string): LayoutResizeOverrides {
  const [overrides, setOverrides] = useState<LayoutResizeOverrides>(() =>
    getLayoutResizeOverrides(layoutId)
  );

  useEffect(() => {
    const sync = () => {
      const next = getLayoutResizeOverrides(layoutId);
      setOverrides((prev) =>
        JSON.stringify(prev) === JSON.stringify(next) ? prev : next
      );
    };
    sync();
    return subscribeToTemplateEvents(sync);
  }, [layoutId]);

  return overrides;
}

export function useLayoutScopeBindings(): LayoutScopeBindings {
  const [bindings, setBindings] = useState<LayoutScopeBindings>(() => getLayoutScopeBindings());

  useEffect(() => {
    const sync = () => {
      const next = getLayoutScopeBindings();
      setBindings((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    sync();
    return subscribeToTemplateEvents(sync);
  }, []);

  return bindings;
}
