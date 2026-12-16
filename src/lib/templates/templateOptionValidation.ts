import {
  sanitizeSurfaceTree,
  validateSurfaceTree,
} from './surfaceTreeTypes';
import {
  BOTTOM_DRAWER_HEIGHT_BOUNDS,
  BOTTOM_DRAWER_VISIBILITIES,
  LAYOUT_BOTTOM_BANDS,
  LAYOUT_TOP_BANDS,
  LAYOUT_WORKSPACE_COMPANIONS,
  MAX_TEMPLATE_OPTION_CHOICES,
  MAX_TEMPLATE_OPTIONS,
  normalizeDockPanelId,
  READING_MEASURES,
  REGION_VISIBILITIES,
  SHELL_COMPOSITION_BOUNDS,
  SIDEBAR_MODES,
  STAGE_ARRANGEMENTS,
  STATUS_BAR_MODES,
  TEMPLATE_OPTION_KINDS,
  type DockPanelId,
  type KiteTemplateOption,
  type KiteTemplateOptionChoice,
  type TemplateBottomDrawerConfig,
  type TemplateLayoutPatch,
  type TemplateShellComposition,
} from './templateTypes';

const BOTTOM_DRAWER_KEYS = new Set(['visibility', 'heightPx', 'defaultPanels']);
const SHELL_COMPOSITION_KEYS = new Set([
  'topBand',
  'topBandHeightPx',
  'bottomBand',
  'bottomBandHeightPx',
  'workspaceCompanion',
  'companionRatioPct',
  'frameWorkspace',
]);
const LAYOUT_PATCH_KEYS = new Set([
  'sidebarMode',
  'sidebarVisibility',
  'stageArrangement',
  'readingMeasure',
  'sideDockSplit',
  'bottomDrawer',
  'dockVisibility',
  'statusBar',
  'shellComposition',
  'surfaceTree',
]);
const OPTION_KEYS = new Set([
  'id',
  'label',
  'kind',
  'defaultValue',
  'choices',
  'truePatch',
  'falsePatch',
]);
const OPTION_CHOICE_KEYS = new Set(['value', 'label', 'patch']);
const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const EXECUTABLE_KEY_RE =
  /^(?:script|code|js|html|css|stylesheet|eval|component|render|on[A-Z].*)$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const INJECTION_RE =
  /(?:url\s*\(|@import|expression\s*\(|javascript\s*:|vbscript\s*:|data\s*:\s*text\/html|data\s*:\s*image\/svg\+xml|[;{}<>]|[\x00-\x1f\x7f])/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isEnumValue<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

function isSafeText(value: unknown, minLen: number, maxLen: number): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.length >= minLen && trimmed.length <= maxLen && !INJECTION_RE.test(trimmed);
}

function checkKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  path: string,
  errors: string[]
): void {
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (PROTOTYPE_KEYS.has(key)) {
      errors.push(`${path}: forbidden prototype key "${key}"`);
      continue;
    }
    if (!allowed.has(key)) {
      if (EXECUTABLE_KEY_RE.test(key)) {
        errors.push(`${path}: forbidden executable/style key "${key}"`);
      } else {
        errors.push(`${path}: unknown key "${key}"`);
      }
    }
  }
}

function resolveAllowedPanel(
  panelId: unknown,
  allowedPanels: ReadonlySet<string>
): DockPanelId | null {
  if (typeof panelId !== 'string') return null;
  const normalized = normalizeDockPanelId(panelId);
  if (allowedPanels.has(normalized)) return normalized as DockPanelId;
  if (allowedPanels.has(panelId)) return panelId as DockPanelId;
  return null;
}

export function validateBottomDrawer(
  raw: unknown,
  path: string,
  allowedPanels: ReadonlySet<string>,
  errors: string[]
): TemplateBottomDrawerConfig | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) {
    errors.push(`${path} must be an object`);
    return undefined;
  }
  checkKeys(raw, BOTTOM_DRAWER_KEYS, path, errors);

  if (!isEnumValue(raw.visibility, BOTTOM_DRAWER_VISIBILITIES)) {
    errors.push(`${path}.visibility must be one of: ${BOTTOM_DRAWER_VISIBILITIES.join(', ')}`);
  }

  let heightPx: number | undefined;
  if (raw.heightPx !== undefined) {
    if (
      typeof raw.heightPx !== 'number' ||
      !Number.isFinite(raw.heightPx) ||
      raw.heightPx < BOTTOM_DRAWER_HEIGHT_BOUNDS.min ||
      raw.heightPx > BOTTOM_DRAWER_HEIGHT_BOUNDS.max
    ) {
      errors.push(
        `${path}.heightPx must be between ${BOTTOM_DRAWER_HEIGHT_BOUNDS.min} and ${BOTTOM_DRAWER_HEIGHT_BOUNDS.max}`
      );
    } else {
      heightPx = Math.round(raw.heightPx);
    }
  }

  let defaultPanels: DockPanelId[] | undefined;
  if (raw.defaultPanels !== undefined) {
    if (!Array.isArray(raw.defaultPanels) || raw.defaultPanels.length > 12) {
      errors.push(`${path}.defaultPanels must be an array of at most 12 panel IDs`);
    } else {
      const seen = new Set<string>();
      const clean: DockPanelId[] = [];
      raw.defaultPanels.forEach((pid, idx) => {
        const resolved = resolveAllowedPanel(pid, allowedPanels);
        if (!resolved) {
          errors.push(`${path}.defaultPanels[${idx}] references unknown panel "${String(pid)}"`);
        } else if (!seen.has(resolved)) {
          seen.add(resolved);
          clean.push(resolved);
        }
      });
      defaultPanels = clean;
    }
  }

  return {
    visibility: isEnumValue(raw.visibility, BOTTOM_DRAWER_VISIBILITIES) ? raw.visibility : 'closed',
    ...(heightPx !== undefined ? { heightPx } : {}),
    ...(defaultPanels !== undefined ? { defaultPanels } : {}),
  };
}

export function validateShellComposition(
  raw: unknown,
  path: string,
  errors: string[]
): TemplateShellComposition | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) {
    errors.push(`${path} must be an object`);
    return undefined;
  }
  checkKeys(raw, SHELL_COMPOSITION_KEYS, path, errors);

  const comp: TemplateShellComposition = {};
  if (raw.topBand !== undefined) {
    if (!isEnumValue(raw.topBand, LAYOUT_TOP_BANDS)) {
      errors.push(`${path}.topBand must be one of: ${LAYOUT_TOP_BANDS.join(', ')}`);
    } else {
      comp.topBand = raw.topBand;
    }
  }
  if (raw.topBandHeightPx !== undefined) {
    const b = SHELL_COMPOSITION_BOUNDS.topBandHeightPx;
    if (typeof raw.topBandHeightPx !== 'number' || !Number.isFinite(raw.topBandHeightPx) || raw.topBandHeightPx < b.min || raw.topBandHeightPx > b.max) {
      errors.push(`${path}.topBandHeightPx must be between ${b.min} and ${b.max}`);
    } else {
      comp.topBandHeightPx = Math.round(raw.topBandHeightPx);
    }
  }
  if (raw.bottomBand !== undefined) {
    if (!isEnumValue(raw.bottomBand, LAYOUT_BOTTOM_BANDS)) {
      errors.push(`${path}.bottomBand must be one of: ${LAYOUT_BOTTOM_BANDS.join(', ')}`);
    } else {
      comp.bottomBand = raw.bottomBand;
    }
  }
  if (raw.bottomBandHeightPx !== undefined) {
    const b = SHELL_COMPOSITION_BOUNDS.bottomBandHeightPx;
    if (typeof raw.bottomBandHeightPx !== 'number' || !Number.isFinite(raw.bottomBandHeightPx) || raw.bottomBandHeightPx < b.min || raw.bottomBandHeightPx > b.max) {
      errors.push(`${path}.bottomBandHeightPx must be between ${b.min} and ${b.max}`);
    } else {
      comp.bottomBandHeightPx = Math.round(raw.bottomBandHeightPx);
    }
  }
  if (raw.workspaceCompanion !== undefined) {
    if (!isEnumValue(raw.workspaceCompanion, LAYOUT_WORKSPACE_COMPANIONS)) {
      errors.push(`${path}.workspaceCompanion must be one of: ${LAYOUT_WORKSPACE_COMPANIONS.join(', ')}`);
    } else {
      comp.workspaceCompanion = raw.workspaceCompanion;
    }
  }
  if (raw.companionRatioPct !== undefined) {
    const b = SHELL_COMPOSITION_BOUNDS.companionRatioPct;
    if (typeof raw.companionRatioPct !== 'number' || !Number.isFinite(raw.companionRatioPct) || raw.companionRatioPct < b.min || raw.companionRatioPct > b.max) {
      errors.push(`${path}.companionRatioPct must be between ${b.min} and ${b.max}`);
    } else {
      comp.companionRatioPct = Math.round(raw.companionRatioPct);
    }
  }
  if (raw.frameWorkspace !== undefined) {
    if (typeof raw.frameWorkspace !== 'boolean') {
      errors.push(`${path}.frameWorkspace must be a boolean`);
    } else {
      comp.frameWorkspace = raw.frameWorkspace;
    }
  }
  return Object.keys(comp).length > 0 ? comp : {};
}

export function validateLayoutPatch(
  raw: unknown,
  path: string,
  allowedPanels: ReadonlySet<string>,
  errors: string[]
): TemplateLayoutPatch | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) {
    errors.push(`${path} must be an object`);
    return undefined;
  }
  checkKeys(raw, LAYOUT_PATCH_KEYS, path, errors);

  const patch: TemplateLayoutPatch = {};
  if (raw.sidebarMode !== undefined) {
    if (!isEnumValue(raw.sidebarMode, SIDEBAR_MODES)) {
      errors.push(`${path}.sidebarMode must be one of: ${SIDEBAR_MODES.join(', ')}`);
    } else {
      patch.sidebarMode = raw.sidebarMode;
    }
  }
  if (raw.sidebarVisibility !== undefined) {
    if (!isEnumValue(raw.sidebarVisibility, REGION_VISIBILITIES)) {
      errors.push(`${path}.sidebarVisibility must be one of: ${REGION_VISIBILITIES.join(', ')}`);
    } else {
      patch.sidebarVisibility = raw.sidebarVisibility;
    }
  }
  if (raw.stageArrangement !== undefined) {
    if (!isEnumValue(raw.stageArrangement, STAGE_ARRANGEMENTS)) {
      errors.push(`${path}.stageArrangement must be one of: ${STAGE_ARRANGEMENTS.join(', ')}`);
    } else {
      patch.stageArrangement = raw.stageArrangement;
    }
  }
  if (raw.readingMeasure !== undefined) {
    if (!isEnumValue(raw.readingMeasure, READING_MEASURES)) {
      errors.push(`${path}.readingMeasure must be one of: ${READING_MEASURES.join(', ')}`);
    } else {
      patch.readingMeasure = raw.readingMeasure;
    }
  }
  if (raw.sideDockSplit !== undefined) {
    if (typeof raw.sideDockSplit !== 'boolean') {
      errors.push(`${path}.sideDockSplit must be a boolean`);
    } else {
      patch.sideDockSplit = raw.sideDockSplit;
    }
  }
  if (raw.bottomDrawer !== undefined) {
    const drawer = validateBottomDrawer(
      raw.bottomDrawer,
      `${path}.bottomDrawer`,
      allowedPanels,
      errors
    );
    if (drawer) patch.bottomDrawer = drawer;
  }
  if (raw.dockVisibility !== undefined) {
    if (!isEnumValue(raw.dockVisibility, REGION_VISIBILITIES)) {
      errors.push(`${path}.dockVisibility must be one of: ${REGION_VISIBILITIES.join(', ')}`);
    } else {
      patch.dockVisibility = raw.dockVisibility;
    }
  }
  if (raw.statusBar !== undefined) {
    if (!isEnumValue(raw.statusBar, STATUS_BAR_MODES)) {
      errors.push(`${path}.statusBar must be one of: ${STATUS_BAR_MODES.join(', ')}`);
    } else {
      patch.statusBar = raw.statusBar;
    }
  }
  if (raw.shellComposition !== undefined) {
    const comp = validateShellComposition(raw.shellComposition, `${path}.shellComposition`, errors);
    if (comp) patch.shellComposition = comp;
  }
  if (raw.surfaceTree !== undefined) {
    const treeRes = validateSurfaceTree(raw.surfaceTree, `${path}.surfaceTree`);
    if (!treeRes.ok) {
      errors.push(...treeRes.errors);
    } else {
      patch.surfaceTree = treeRes.tree;
    }
  }

  return patch;
}

export function validateTemplateOptions(
  raw: unknown,
  allowedPanels: ReadonlySet<string>,
  errors: string[]
): KiteTemplateOption[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    errors.push('options must be an array');
    return undefined;
  }
  if (raw.length > MAX_TEMPLATE_OPTIONS) {
    errors.push(`options cannot exceed ${MAX_TEMPLATE_OPTIONS} items`);
    return undefined;
  }

  const seenIds = new Set<string>();
  const validated: KiteTemplateOption[] = [];

  raw.forEach((item, idx) => {
    const path = `options[${idx}]`;
    if (!isPlainObject(item)) {
      errors.push(`${path} must be an object`);
      return;
    }
    checkKeys(item, OPTION_KEYS, path, errors);

    if (typeof item.id !== 'string' || !SLUG_RE.test(item.id)) {
      errors.push(`${path}.id must match ^[a-z0-9][a-z0-9-]{0,62}$`);
    } else if (seenIds.has(item.id)) {
      errors.push(`${path}.id duplicates option "${item.id}"`);
    } else {
      seenIds.add(item.id);
    }

    if (!isSafeText(item.label, 1, 64)) {
      errors.push(`${path}.label must be a safe 1..64 char string`);
    }

    if (!isEnumValue(item.kind, TEMPLATE_OPTION_KINDS)) {
      errors.push(`${path}.kind must be "switch" or "choice"`);
      return;
    }

    if (item.kind === 'switch') {
      if (typeof item.defaultValue !== 'boolean') {
        errors.push(`${path}.defaultValue must be a boolean for kind "switch"`);
      }
      if (item.choices !== undefined) {
        errors.push(`${path}.choices is not allowed for kind "switch"`);
      }
      const truePatch = validateLayoutPatch(
        item.truePatch,
        `${path}.truePatch`,
        allowedPanels,
        errors
      );
      const falsePatch = validateLayoutPatch(
        item.falsePatch,
        `${path}.falsePatch`,
        allowedPanels,
        errors
      );
      if (typeof item.id === 'string' && isSafeText(item.label, 1, 64)) {
        validated.push({
          id: item.id,
          label: item.label.trim(),
          kind: 'switch',
          defaultValue: Boolean(item.defaultValue),
          ...(truePatch !== undefined ? { truePatch } : {}),
          ...(falsePatch !== undefined ? { falsePatch } : {}),
        });
      }
      return;
    }

    if (typeof item.defaultValue !== 'string' || !SLUG_RE.test(item.defaultValue)) {
      errors.push(`${path}.defaultValue must be a valid slug string for kind "choice"`);
    }
    if (item.truePatch !== undefined || item.falsePatch !== undefined) {
      errors.push(`${path}: truePatch and falsePatch are not allowed for kind "choice"`);
    }

    const choices: KiteTemplateOptionChoice[] = [];
    const seenValues = new Set<string>();
    if (
      !Array.isArray(item.choices) ||
      item.choices.length < 2 ||
      item.choices.length > MAX_TEMPLATE_OPTION_CHOICES
    ) {
      errors.push(`${path}.choices must contain between 2 and ${MAX_TEMPLATE_OPTION_CHOICES} items`);
    } else {
      item.choices.forEach((choiceRaw, cIdx) => {
        const cPath = `${path}.choices[${cIdx}]`;
        if (!isPlainObject(choiceRaw)) {
          errors.push(`${cPath} must be an object`);
          return;
        }
        checkKeys(choiceRaw, OPTION_CHOICE_KEYS, cPath, errors);
        if (typeof choiceRaw.value !== 'string' || !SLUG_RE.test(choiceRaw.value)) {
          errors.push(`${cPath}.value must be a valid slug`);
        } else if (seenValues.has(choiceRaw.value)) {
          errors.push(`${cPath}.value duplicates "${choiceRaw.value}"`);
        } else {
          seenValues.add(choiceRaw.value);
        }
        if (!isSafeText(choiceRaw.label, 1, 48)) {
          errors.push(`${cPath}.label must be a safe 1..48 char string`);
        }
        const patch =
          choiceRaw.patch === undefined
            ? (errors.push(`${cPath}.patch must be an object`), undefined)
            : validateLayoutPatch(choiceRaw.patch, `${cPath}.patch`, allowedPanels, errors);
        if (
          typeof choiceRaw.value === 'string' &&
          isSafeText(choiceRaw.label, 1, 48) &&
          patch !== undefined
        ) {
          choices.push({
            value: choiceRaw.value,
            label: choiceRaw.label.trim(),
            patch,
          });
        }
      });
    }

    if (typeof item.defaultValue === 'string' && !seenValues.has(item.defaultValue)) {
      errors.push(`${path}.defaultValue "${item.defaultValue}" must match one of its choices`);
    }

    if (typeof item.id === 'string' && isSafeText(item.label, 1, 64)) {
      validated.push({
        id: item.id,
        label: item.label.trim(),
        kind: 'choice',
        defaultValue: typeof item.defaultValue === 'string' ? item.defaultValue : '',
        choices,
      });
    }
  });

  return validated;
}

export function sanitizeBottomDrawer(
  raw: unknown,
  allowedPanels: ReadonlySet<string>
): TemplateBottomDrawerConfig | undefined {
  if (!isPlainObject(raw) || !isEnumValue(raw.visibility, BOTTOM_DRAWER_VISIBILITIES)) {
    return undefined;
  }
  const heightPx =
    typeof raw.heightPx === 'number' && Number.isFinite(raw.heightPx)
      ? Math.min(
          BOTTOM_DRAWER_HEIGHT_BOUNDS.max,
          Math.max(BOTTOM_DRAWER_HEIGHT_BOUNDS.min, Math.round(raw.heightPx))
        )
      : undefined;
  const defaultPanels = Array.isArray(raw.defaultPanels)
    ? Array.from(
        new Set(
          raw.defaultPanels
            .map((pid) => resolveAllowedPanel(pid, allowedPanels))
            .filter((pid): pid is DockPanelId => pid !== null)
        )
      ).slice(0, 12)
    : undefined;
  return {
    visibility: raw.visibility,
    ...(heightPx !== undefined ? { heightPx } : {}),
    ...(defaultPanels !== undefined ? { defaultPanels } : {}),
  };
}

export function sanitizeShellComposition(raw: unknown): TemplateShellComposition | undefined {
  if (!isPlainObject(raw)) return undefined;
  const comp: TemplateShellComposition = {};
  if (isEnumValue(raw.topBand, LAYOUT_TOP_BANDS)) comp.topBand = raw.topBand;
  if (typeof raw.topBandHeightPx === 'number' && Number.isFinite(raw.topBandHeightPx)) {
    const b = SHELL_COMPOSITION_BOUNDS.topBandHeightPx;
    comp.topBandHeightPx = Math.min(b.max, Math.max(b.min, Math.round(raw.topBandHeightPx)));
  }
  if (isEnumValue(raw.bottomBand, LAYOUT_BOTTOM_BANDS)) comp.bottomBand = raw.bottomBand;
  if (typeof raw.bottomBandHeightPx === 'number' && Number.isFinite(raw.bottomBandHeightPx)) {
    const b = SHELL_COMPOSITION_BOUNDS.bottomBandHeightPx;
    comp.bottomBandHeightPx = Math.min(b.max, Math.max(b.min, Math.round(raw.bottomBandHeightPx)));
  }
  if (isEnumValue(raw.workspaceCompanion, LAYOUT_WORKSPACE_COMPANIONS)) {
    comp.workspaceCompanion = raw.workspaceCompanion;
  }
  if (typeof raw.companionRatioPct === 'number' && Number.isFinite(raw.companionRatioPct)) {
    const b = SHELL_COMPOSITION_BOUNDS.companionRatioPct;
    comp.companionRatioPct = Math.min(b.max, Math.max(b.min, Math.round(raw.companionRatioPct)));
  }
  if (typeof raw.frameWorkspace === 'boolean') comp.frameWorkspace = raw.frameWorkspace;
  return Object.keys(comp).length > 0 ? comp : undefined;
}

export function sanitizeLayoutPatch(
  raw: unknown,
  allowedPanels: ReadonlySet<string>
): TemplateLayoutPatch | undefined {
  if (!isPlainObject(raw)) return undefined;
  const patch: TemplateLayoutPatch = {};
  if (isEnumValue(raw.sidebarMode, SIDEBAR_MODES)) patch.sidebarMode = raw.sidebarMode;
  if (isEnumValue(raw.sidebarVisibility, REGION_VISIBILITIES)) {
    patch.sidebarVisibility = raw.sidebarVisibility;
  }
  if (isEnumValue(raw.stageArrangement, STAGE_ARRANGEMENTS)) {
    patch.stageArrangement = raw.stageArrangement;
  }
  if (isEnumValue(raw.readingMeasure, READING_MEASURES)) {
    patch.readingMeasure = raw.readingMeasure;
  }
  if (typeof raw.sideDockSplit === 'boolean') patch.sideDockSplit = raw.sideDockSplit;
  const drawer = sanitizeBottomDrawer(raw.bottomDrawer, allowedPanels);
  if (drawer) patch.bottomDrawer = drawer;
  if (isEnumValue(raw.dockVisibility, REGION_VISIBILITIES)) {
    patch.dockVisibility = raw.dockVisibility;
  }
  if (isEnumValue(raw.statusBar, STATUS_BAR_MODES)) patch.statusBar = raw.statusBar;
  const comp = sanitizeShellComposition(raw.shellComposition);
  if (comp) patch.shellComposition = comp;
  const tree = sanitizeSurfaceTree(raw.surfaceTree);
  if (tree) patch.surfaceTree = tree;
  return patch;
}

export function sanitizeTemplateOptions(
  raw: unknown,
  allowedPanels: ReadonlySet<string>
): KiteTemplateOption[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seenIds = new Set<string>();
  const clean: KiteTemplateOption[] = [];

  for (const item of raw) {
    if (clean.length >= MAX_TEMPLATE_OPTIONS) break;
    if (!isPlainObject(item)) continue;
    if (typeof item.id !== 'string' || !SLUG_RE.test(item.id) || seenIds.has(item.id)) continue;
    if (!isSafeText(item.label, 1, 64)) continue;

    if (item.kind === 'switch' && typeof item.defaultValue === 'boolean') {
      const truePatch = sanitizeLayoutPatch(item.truePatch, allowedPanels);
      const falsePatch = sanitizeLayoutPatch(item.falsePatch, allowedPanels);
      seenIds.add(item.id);
      clean.push({
        id: item.id,
        label: item.label.trim(),
        kind: 'switch',
        defaultValue: item.defaultValue,
        ...(truePatch ? { truePatch } : {}),
        ...(falsePatch ? { falsePatch } : {}),
      });
    } else if (item.kind === 'choice' && Array.isArray(item.choices)) {
      const seenValues = new Set<string>();
      const choices: KiteTemplateOptionChoice[] = [];
      for (const c of item.choices.slice(0, MAX_TEMPLATE_OPTION_CHOICES)) {
        if (!isPlainObject(c)) continue;
        if (typeof c.value !== 'string' || !SLUG_RE.test(c.value) || seenValues.has(c.value)) {
          continue;
        }
        if (!isSafeText(c.label, 1, 48)) continue;
        const patch = sanitizeLayoutPatch(c.patch, allowedPanels) ?? {};
        seenValues.add(c.value);
        choices.push({ value: c.value, label: c.label.trim(), patch });
      }
      if (choices.length >= 2) {
        const defaultValue =
          typeof item.defaultValue === 'string' && seenValues.has(item.defaultValue)
            ? item.defaultValue
            : choices[0].value;
        seenIds.add(item.id);
        clean.push({
          id: item.id,
          label: item.label.trim(),
          kind: 'choice',
          defaultValue,
          choices,
        });
      }
    }
  }

  return clean.length > 0 ? clean : undefined;
}
