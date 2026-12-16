import {
  getLayoutResizeOverrides,
  resolveLayoutOptionValues,
} from './layoutPreferences';
import { getActiveTemplateState } from './templateRuntime';
import {
  BOTTOM_DRAWER_VISIBILITIES,
  LAYOUT_BOTTOM_BANDS,
  LAYOUT_TOP_BANDS,
  LAYOUT_WORKSPACE_COMPANIONS,
  READING_MEASURES,
  REGION_VISIBILITIES,
  SHELL_COMPOSITION_BOUNDS,
  SIDEBAR_MODES,
  SIDEBAR_VARIANTS,
  STAGE_ARRANGEMENTS,
  STAGE_PRESETS,
  STATUS_BAR_MODES,
  type DockPanelId,
  type EffectiveLayoutStructure,
  type EffectiveShellLayout,
  type ReadingMeasure,
  type RegionVisibility,
  type SidebarMode,
  type SidebarVariant,
  type StageArrangement,
  type StagePreset,
  type StatusBarMode,
  type TemplateBottomDrawerConfig,
  type TemplateLayoutPatch,
  type TemplateShellComposition,
} from './surfaceSlotTypes';
import {
  normalizeDockPanelId,
  type KiteTemplateManifest,
} from './templateTypes';

const SIDEBAR_POSITIONS = ['left', 'right'] as const;
const DOCK_POSITIONS = ['right', 'bottom'] as const;

function isAllowedValue<T extends string>(
  value: unknown,
  allowed: readonly T[]
): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

function getEffectiveManifest(manifest?: KiteTemplateManifest): KiteTemplateManifest | null {
  if (manifest) return manifest;
  const state = getActiveTemplateState();
  return state.previewTemplateManifest ?? state.activeTemplate;
}

function syncDomAttribute(targets: HTMLElement[], name: string, value: string | null): void {
  for (const target of targets) {
    if (value === null) {
      target.removeAttribute(name);
    } else {
      target.setAttribute(name, value);
    }
  }
}

function deriveDefaultStageArrangement(stagePreset: StagePreset): StageArrangement {
  if (stagePreset === 'command-center') return 'command-center';
  if (stagePreset === 'plans-board') return 'plans-board';
  return 'single';
}

function normalizeBottomDrawer(
  raw?: TemplateBottomDrawerConfig
): TemplateBottomDrawerConfig {
  if (!raw || !isAllowedValue(raw.visibility, BOTTOM_DRAWER_VISIBILITIES)) {
    return { visibility: 'closed' };
  }
  return {
    visibility: raw.visibility,
    ...(typeof raw.heightPx === 'number' && Number.isFinite(raw.heightPx)
      ? { heightPx: Math.round(raw.heightPx) }
      : {}),
    ...(Array.isArray(raw.defaultPanels)
      ? {
          defaultPanels: raw.defaultPanels.map(
            (id) => normalizeDockPanelId(id) as DockPanelId
          ),
        }
      : {}),
  };
}

function mergeBottomDrawer(
  base: TemplateBottomDrawerConfig,
  patch?: TemplateBottomDrawerConfig
): TemplateBottomDrawerConfig {
  if (!patch || !isAllowedValue(patch.visibility, BOTTOM_DRAWER_VISIBILITIES)) {
    return base;
  }
  return {
    ...base,
    visibility: patch.visibility,
    ...(typeof patch.heightPx === 'number' && Number.isFinite(patch.heightPx)
      ? { heightPx: Math.round(patch.heightPx) }
      : {}),
    ...(Array.isArray(patch.defaultPanels)
      ? {
          defaultPanels: patch.defaultPanels.map(
            (id) => normalizeDockPanelId(id) as DockPanelId
          ),
        }
      : {}),
  };
}

function clampCompositionInt(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function normalizeShellComposition(
  raw?: TemplateShellComposition
): TemplateShellComposition | undefined {
  if (!raw) return undefined;
  const topBand = isAllowedValue(raw.topBand, LAYOUT_TOP_BANDS) ? raw.topBand : undefined;
  const topBandHeightPx = clampCompositionInt(
    raw.topBandHeightPx,
    SHELL_COMPOSITION_BOUNDS.topBandHeightPx.min,
    SHELL_COMPOSITION_BOUNDS.topBandHeightPx.max
  );
  const bottomBand = isAllowedValue(raw.bottomBand, LAYOUT_BOTTOM_BANDS)
    ? raw.bottomBand
    : undefined;
  const bottomBandHeightPx = clampCompositionInt(
    raw.bottomBandHeightPx,
    SHELL_COMPOSITION_BOUNDS.bottomBandHeightPx.min,
    SHELL_COMPOSITION_BOUNDS.bottomBandHeightPx.max
  );
  const workspaceCompanion = isAllowedValue(raw.workspaceCompanion, LAYOUT_WORKSPACE_COMPANIONS)
    ? raw.workspaceCompanion
    : undefined;
  const companionRatioPct = clampCompositionInt(
    raw.companionRatioPct,
    SHELL_COMPOSITION_BOUNDS.companionRatioPct.min,
    SHELL_COMPOSITION_BOUNDS.companionRatioPct.max
  );
  const frameWorkspace = typeof raw.frameWorkspace === 'boolean' ? raw.frameWorkspace : undefined;

  const result: TemplateShellComposition = {
    ...(topBand !== undefined ? { topBand } : {}),
    ...(topBandHeightPx !== undefined ? { topBandHeightPx } : {}),
    ...(bottomBand !== undefined ? { bottomBand } : {}),
    ...(bottomBandHeightPx !== undefined ? { bottomBandHeightPx } : {}),
    ...(workspaceCompanion !== undefined ? { workspaceCompanion } : {}),
    ...(companionRatioPct !== undefined ? { companionRatioPct } : {}),
    ...(frameWorkspace !== undefined ? { frameWorkspace } : {}),
  };
  return Object.keys(result).length > 0 ? result : undefined;
}

function mergeShellComposition(
  base?: TemplateShellComposition,
  patch?: TemplateShellComposition
): TemplateShellComposition | undefined {
  const cleanPatch = normalizeShellComposition(patch);
  if (!cleanPatch) return base;
  return {
    ...(base ?? {}),
    ...cleanPatch,
  };
}

export function resolveEffectiveShellLayout(
  manifest?: KiteTemplateManifest
): EffectiveShellLayout {
  const targetManifest = getEffectiveManifest(manifest);

  const sidebarPosition: 'left' | 'right' = isAllowedValue(
    targetManifest?.layout?.sidebarPosition,
    SIDEBAR_POSITIONS
  )
    ? targetManifest.layout.sidebarPosition
    : 'left';

  const sidebarVariant: SidebarVariant = isAllowedValue(
    targetManifest?.layout?.sidebarVariant,
    SIDEBAR_VARIANTS
  )
    ? targetManifest.layout.sidebarVariant
    : 'full';

  const dockPosition: 'right' | 'bottom' = isAllowedValue(
    targetManifest?.layout?.dockPosition,
    DOCK_POSITIONS
  )
    ? targetManifest.layout.dockPosition
    : 'right';

  return {
    sidebarPosition,
    sidebarVariant,
    dockPosition,
  };
}

export function resolveEffectiveLayoutStructure(
  manifest?: KiteTemplateManifest
): EffectiveLayoutStructure {
  const targetManifest = getEffectiveManifest(manifest);
  const shell = resolveEffectiveShellLayout(targetManifest ?? undefined);

  const stagePreset: StagePreset = isAllowedValue(
    targetManifest?.layout?.stagePreset,
    STAGE_PRESETS
  )
    ? targetManifest.layout.stagePreset
    : 'default';

  let sidebarMode: SidebarMode = isAllowedValue(
    targetManifest?.layout?.sidebarMode,
    SIDEBAR_MODES
  )
    ? targetManifest.layout.sidebarMode
    : 'workspace-tree';

  let stageArrangement: StageArrangement = isAllowedValue(
    targetManifest?.layout?.stageArrangement,
    STAGE_ARRANGEMENTS
  )
    ? targetManifest.layout.stageArrangement
    : deriveDefaultStageArrangement(stagePreset);

  let readingMeasure: ReadingMeasure = isAllowedValue(
    targetManifest?.layout?.readingMeasure,
    READING_MEASURES
  )
    ? targetManifest.layout.readingMeasure
    : 'fluid';

  let sidebarVisibility: RegionVisibility = isAllowedValue(
    targetManifest?.layout?.sidebarVisibility,
    REGION_VISIBILITIES
  )
    ? targetManifest.layout.sidebarVisibility
    : 'visible';

  let dockVisibility: RegionVisibility = isAllowedValue(
    targetManifest?.layout?.dockVisibility,
    REGION_VISIBILITIES
  )
    ? targetManifest.layout.dockVisibility
    : 'visible';

  let sideDockSplit =
    typeof targetManifest?.layout?.sideDockSplit === 'boolean'
      ? targetManifest.layout.sideDockSplit
      : false;

  let bottomDrawer = normalizeBottomDrawer(targetManifest?.layout?.bottomDrawer);

  let statusBar: StatusBarMode = isAllowedValue(
    targetManifest?.layout?.statusBar,
    STATUS_BAR_MODES
  )
    ? targetManifest.layout.statusBar
    : 'hidden';

  let shellComposition = normalizeShellComposition(targetManifest?.layout?.shellComposition);
  let surfaceTree = targetManifest?.layout?.surfaceTree;

  const activeOptions = resolveLayoutOptionValues(targetManifest);

  if (
    targetManifest &&
    targetManifest.id !== 'default' &&
    Array.isArray(targetManifest.options)
  ) {
    for (const option of targetManifest.options) {
      let patch: TemplateLayoutPatch | undefined;
      if (option.kind === 'switch') {
        patch = activeOptions[option.id] === true ? option.truePatch : option.falsePatch;
      } else {
        const selectedVal = activeOptions[option.id];
        patch = option.choices?.find((choice) => choice.value === selectedVal)?.patch;
      }
      if (!patch) continue;

      if (isAllowedValue(patch.sidebarMode, SIDEBAR_MODES)) {
        sidebarMode = patch.sidebarMode;
      }
      if (isAllowedValue(patch.sidebarVisibility, REGION_VISIBILITIES)) {
        sidebarVisibility = patch.sidebarVisibility;
      }
      if (isAllowedValue(patch.stageArrangement, STAGE_ARRANGEMENTS)) {
        stageArrangement = patch.stageArrangement;
      }
      if (isAllowedValue(patch.readingMeasure, READING_MEASURES)) {
        readingMeasure = patch.readingMeasure;
      }
      if (typeof patch.sideDockSplit === 'boolean') {
        sideDockSplit = patch.sideDockSplit;
      }
      if (patch.bottomDrawer) {
        bottomDrawer = mergeBottomDrawer(bottomDrawer, patch.bottomDrawer);
      }
      if (isAllowedValue(patch.dockVisibility, REGION_VISIBILITIES)) {
        dockVisibility = patch.dockVisibility;
      }
      if (isAllowedValue(patch.statusBar, STATUS_BAR_MODES)) {
        statusBar = patch.statusBar;
      }
      if (patch.shellComposition) {
        shellComposition = mergeShellComposition(shellComposition, patch.shellComposition);
      }
      if (patch.surfaceTree) {
        surfaceTree = patch.surfaceTree;
      }
    }
  }

  const rawProportions = targetManifest?.layout?.proportions;
  const proportions = {
    ...(typeof rawProportions?.sidebarWidthPx === 'number'
      ? { sidebarWidthPx: rawProportions.sidebarWidthPx }
      : {}),
    ...(typeof rawProportions?.dockRatioPct === 'number'
      ? { dockRatioPct: rawProportions.dockRatioPct }
      : {}),
    ...(typeof rawProportions?.bottomDockHeightPx === 'number'
      ? { bottomDockHeightPx: rawProportions.bottomDockHeightPx }
      : {}),
  };

  const defaultDockPanels: DockPanelId[] =
    Array.isArray(targetManifest?.layout?.defaultDockPanels) &&
    targetManifest.layout.defaultDockPanels.length > 0
      ? targetManifest.layout.defaultDockPanels.map(
          (id) => normalizeDockPanelId(id) as DockPanelId
        )
      : ['agents'];

  const recommendedMods = Array.isArray(targetManifest?.layout?.recommendedMods)
    ? [...targetManifest.layout.recommendedMods]
    : [];

  const resizeOverrides = targetManifest ? getLayoutResizeOverrides(targetManifest.id) : {};

  return {
    ...shell,
    sidebarMode,
    stagePreset,
    stageArrangement,
    readingMeasure,
    sidebarVisibility,
    dockVisibility,
    sideDockSplit,
    bottomDrawer,
    statusBar,
    proportions,
    defaultDockPanels,
    recommendedMods,
    activeOptions,
    resizeOverrides,
    ...(shellComposition ? { shellComposition } : {}),
    ...(targetManifest?.layout?.regions ? { regions: targetManifest.layout.regions } : {}),
    ...(surfaceTree ? { surfaceTree } : {}),
  };
}

export function syncShellAndSlotAttributes(manifest?: KiteTemplateManifest): void {
  if (typeof document === 'undefined') return;
  const targetManifest = getEffectiveManifest(manifest);
  const targets = [document.documentElement, document.body].filter(
    (el): el is HTMLElement => Boolean(el)
  );
  if (targets.length === 0) return;

  const isDefault = !targetManifest || targetManifest.id === 'default';
  const layout = resolveEffectiveLayoutStructure(targetManifest ?? undefined);

  syncDomAttribute(
    targets,
    'data-shell-sidebar-pos',
    !isDefault && layout.sidebarPosition === 'right' ? 'right' : null
  );
  syncDomAttribute(
    targets,
    'data-shell-sidebar-variant',
    !isDefault && layout.sidebarVariant === 'compact-rail' ? 'compact-rail' : null
  );
  syncDomAttribute(
    targets,
    'data-shell-sidebar-mode',
    !isDefault ? layout.sidebarMode : null
  );
  syncDomAttribute(
    targets,
    'data-shell-dock-pos',
    !isDefault && layout.dockPosition === 'bottom' ? 'bottom' : null
  );
  syncDomAttribute(
    targets,
    'data-shell-statusbar',
    !isDefault && layout.statusBar === 'visible' ? 'visible' : null
  );
  syncDomAttribute(
    targets,
    'data-shell-stage-preset',
    !isDefault && layout.stagePreset !== 'default' ? layout.stagePreset : null
  );
  syncDomAttribute(
    targets,
    'data-shell-stage-arrangement',
    !isDefault ? layout.stageArrangement : null
  );
  syncDomAttribute(
    targets,
    'data-shell-reading-measure',
    !isDefault ? layout.readingMeasure : null
  );
  syncDomAttribute(
    targets,
    'data-shell-bottom-drawer',
    !isDefault ? layout.bottomDrawer.visibility : null
  );
  syncDomAttribute(
    targets,
    'data-shell-side-dock-split',
    !isDefault ? String(layout.sideDockSplit) : null
  );
  syncDomAttribute(
    targets,
    'data-shell-sidebar-visibility',
    !isDefault && layout.sidebarVisibility !== 'visible' ? layout.sidebarVisibility : null
  );
  syncDomAttribute(
    targets,
    'data-shell-dock-visibility',
    !isDefault && layout.dockVisibility !== 'visible' ? layout.dockVisibility : null
  );
  syncDomAttribute(
    targets,
    'data-shell-top-band',
    !isDefault && layout.shellComposition?.topBand && layout.shellComposition.topBand !== 'none'
      ? layout.shellComposition.topBand
      : null
  );
  syncDomAttribute(
    targets,
    'data-shell-bottom-band',
    !isDefault &&
      layout.shellComposition?.bottomBand &&
      layout.shellComposition.bottomBand !== 'none'
      ? layout.shellComposition.bottomBand
      : null
  );
  syncDomAttribute(
    targets,
    'data-shell-workspace-companion',
    !isDefault &&
      layout.shellComposition?.workspaceCompanion &&
      layout.shellComposition.workspaceCompanion !== 'none'
      ? layout.shellComposition.workspaceCompanion
      : null
  );

  // Actively clear any legacy per-area component slot attributes
  syncDomAttribute(targets, 'data-slot-composer', null);
  syncDomAttribute(targets, 'data-slot-subagents', null);
  syncDomAttribute(targets, 'data-slot-quotas', null);
}
