import type {
  KiteTemplateManifest,
  LayoutOptionValues,
  LayoutResizeOverridePatch,
  LayoutResizeOverrides,
  LayoutScopeBindings,
  LayoutScopeKind,
  LayoutScopeMode,
  ResolveScopedLayoutInput,
  TemplateOptionValue,
} from './templateTypes';

export const LAYOUT_OPTIONS_STORAGE_KEY = 'kite.layoutOptions.v1';
export const LAYOUT_RESIZE_OVERRIDES_STORAGE_KEY = 'kite.layoutResizeOverrides.v1';
export const LAYOUT_SCOPE_BINDINGS_STORAGE_KEY = 'kite.layoutScopeBindings.v1';
export const LAYOUT_PREFERENCES_CHANGED_EVENT = 'kite:layout-preferences-changed';

export const LAYOUT_RESIZE_OVERRIDE_BOUNDS = {
  sidebarWidthPx: { min: 52, max: 520 },
  sideDockWidthPx: { min: 220, max: 960 },
  bottomDrawerHeightPx: { min: 120, max: 560 },
  topBandHeightPx: { min: 140, max: 460 },
  bottomBandHeightPx: { min: 110, max: 360 },
  companionRatioPct: { min: 22, max: 68 },
} as const;

export type LayoutPreferencesChangedDetail =
  | {
      kind: 'options';
      layoutId: string;
      optionId?: string;
      value?: TemplateOptionValue;
    }
  | {
      kind: 'resize';
      layoutId: string;
      overrides: LayoutResizeOverrides;
    }
  | {
      kind: 'scope';
      scope: LayoutScopeKind;
      id: string | null;
      targetKey?: string;
      bindings: LayoutScopeBindings;
    };

type LayoutPreferencesMutatedHook = (detail: LayoutPreferencesChangedDetail) => void;

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const UNSAFE_TEXT_RE = /[;{}<>]|[\x00-\x1f\x7f]/;

let onPreferencesMutated: LayoutPreferencesMutatedHook | null = null;

export function registerLayoutPreferencesMutatedHook(
  hook: LayoutPreferencesMutatedHook | null
): void {
  onPreferencesMutated = hook;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sanitizeSlug(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return SLUG_RE.test(trimmed) ? trimmed : null;
}

function sanitizeWorkspaceKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 256 || UNSAFE_TEXT_RE.test(trimmed)) return null;
  return trimmed;
}

function clampResizeNumber(
  key: Exclude<keyof LayoutResizeOverrides, 'surfaceNodeSizes'>,
  raw: unknown
): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  const bounds = LAYOUT_RESIZE_OVERRIDE_BOUNDS[key];
  return Math.min(bounds.max, Math.max(bounds.min, Math.round(raw)));
}

function sanitizeSurfaceNodeSizes(raw: unknown): Record<string, number> | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const clean: Record<string, number> = {};
  for (const [nodeId, val] of Object.entries(raw)) {
    if (!sanitizeSlug(nodeId) || nodeId.length > 49) continue;
    if (typeof val !== 'number' || !Number.isFinite(val)) continue;
    clean[nodeId] = Math.min(2400, Math.max(24, Math.round(val)));
  }
  return Object.keys(clean).length > 0 ? clean : undefined;
}

function readJsonRecord(storageKey: string): Record<string, unknown> {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return isPlainRecord(parsed) ? parsed : {};
  } catch (err) {
    console.warn(`[layoutPreferences] Ignoring corrupt storage for '${storageKey}':`, err);
    return {};
  }
}

function writeJsonRecord(storageKey: string, value: Record<string, unknown>): void {
  try {
    localStorage.setItem(storageKey, JSON.stringify(value));
  } catch (err) {
    console.warn(`[layoutPreferences] Failed writing '${storageKey}':`, err);
  }
}

function emitPreferencesChanged(detail: LayoutPreferencesChangedDetail): void {
  onPreferencesMutated?.(detail);
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<LayoutPreferencesChangedDetail>(LAYOUT_PREFERENCES_CHANGED_EVENT, {
      detail,
    })
  );
}

// ============================================================================
// Per-layout functional options (`kite.layoutOptions.v1`)
// ============================================================================

function readAllLayoutOptions(): Record<string, LayoutOptionValues> {
  const raw = readJsonRecord(LAYOUT_OPTIONS_STORAGE_KEY);
  const clean: Record<string, LayoutOptionValues> = {};
  for (const [layoutId, entry] of Object.entries(raw)) {
    if (!sanitizeSlug(layoutId) || !isPlainRecord(entry)) continue;
    const values: LayoutOptionValues = {};
    for (const [optId, optVal] of Object.entries(entry)) {
      if (!sanitizeSlug(optId)) continue;
      if (typeof optVal === 'boolean') {
        values[optId] = optVal;
      } else if (typeof optVal === 'string' && sanitizeSlug(optVal)) {
        values[optId] = optVal.trim();
      }
    }
    if (Object.keys(values).length > 0) {
      clean[layoutId] = values;
    }
  }
  return clean;
}

export function getLayoutOptions(layoutId: string): LayoutOptionValues {
  const cleanId = sanitizeSlug(layoutId);
  if (!cleanId) return {};
  const all = readAllLayoutOptions();
  return all[cleanId] ? { ...all[cleanId] } : {};
}

export function setLayoutOption(
  layoutId: string,
  optionId: string,
  value: TemplateOptionValue
): LayoutOptionValues {
  const cleanLayoutId = sanitizeSlug(layoutId);
  const cleanOptionId = sanitizeSlug(optionId);
  if (!cleanLayoutId || !cleanOptionId) return {};

  const validValue: TemplateOptionValue | null =
    typeof value === 'boolean' ? value : sanitizeSlug(value);
  if (validValue === null) {
    return getLayoutOptions(cleanLayoutId);
  }

  const all = readAllLayoutOptions();
  const nextForLayout: LayoutOptionValues = {
    ...(all[cleanLayoutId] ?? {}),
    [cleanOptionId]: validValue,
  };
  all[cleanLayoutId] = nextForLayout;
  writeJsonRecord(LAYOUT_OPTIONS_STORAGE_KEY, all);
  emitPreferencesChanged({
    kind: 'options',
    layoutId: cleanLayoutId,
    optionId: cleanOptionId,
    value: validValue,
  });
  return { ...nextForLayout };
}

export function resetLayoutOptions(layoutId: string): void {
  const cleanLayoutId = sanitizeSlug(layoutId);
  if (!cleanLayoutId) return;
  const all = readAllLayoutOptions();
  if (!(cleanLayoutId in all)) return;
  delete all[cleanLayoutId];
  writeJsonRecord(LAYOUT_OPTIONS_STORAGE_KEY, all);
  emitPreferencesChanged({ kind: 'options', layoutId: cleanLayoutId });
}

export function resolveLayoutOptionValues(
  manifest?: KiteTemplateManifest | null
): LayoutOptionValues {
  if (!manifest || manifest.id === 'default' || !Array.isArray(manifest.options)) {
    return {};
  }
  const stored = getLayoutOptions(manifest.id);
  const resolved: LayoutOptionValues = {};
  for (const option of manifest.options) {
    const candidate = stored[option.id];
    if (option.kind === 'switch') {
      resolved[option.id] = typeof candidate === 'boolean' ? candidate : Boolean(option.defaultValue);
    } else {
      const validChoice =
        typeof candidate === 'string' && option.choices?.some((c) => c.value === candidate);
      resolved[option.id] = validChoice ? candidate : String(option.defaultValue);
    }
  }
  return resolved;
}

// ============================================================================
// Per-layoutId drag-resize overrides (`kite.layoutResizeOverrides.v1`)
// ============================================================================

function sanitizeResizeEntry(entry: unknown): LayoutResizeOverrides {
  if (!isPlainRecord(entry)) return {};
  const sidebarWidthPx = clampResizeNumber('sidebarWidthPx', entry.sidebarWidthPx);
  const sideDockWidthPx = clampResizeNumber('sideDockWidthPx', entry.sideDockWidthPx);
  const bottomDrawerHeightPx = clampResizeNumber(
    'bottomDrawerHeightPx',
    entry.bottomDrawerHeightPx
  );
  const topBandHeightPx = clampResizeNumber('topBandHeightPx', entry.topBandHeightPx);
  const bottomBandHeightPx = clampResizeNumber('bottomBandHeightPx', entry.bottomBandHeightPx);
  const companionRatioPct = clampResizeNumber('companionRatioPct', entry.companionRatioPct);
  const surfaceNodeSizes = sanitizeSurfaceNodeSizes(entry.surfaceNodeSizes);
  return {
    ...(sidebarWidthPx !== undefined ? { sidebarWidthPx } : {}),
    ...(sideDockWidthPx !== undefined ? { sideDockWidthPx } : {}),
    ...(bottomDrawerHeightPx !== undefined ? { bottomDrawerHeightPx } : {}),
    ...(topBandHeightPx !== undefined ? { topBandHeightPx } : {}),
    ...(bottomBandHeightPx !== undefined ? { bottomBandHeightPx } : {}),
    ...(companionRatioPct !== undefined ? { companionRatioPct } : {}),
    ...(surfaceNodeSizes ? { surfaceNodeSizes } : {}),
  };
}

function readAllLayoutResizeOverrides(): Record<string, LayoutResizeOverrides> {
  const raw = readJsonRecord(LAYOUT_RESIZE_OVERRIDES_STORAGE_KEY);
  const clean: Record<string, LayoutResizeOverrides> = {};
  for (const [layoutId, entry] of Object.entries(raw)) {
    if (!sanitizeSlug(layoutId)) continue;
    const sanitized = sanitizeResizeEntry(entry);
    if (Object.keys(sanitized).length > 0) {
      clean[layoutId] = sanitized;
    }
  }
  return clean;
}

export function getLayoutResizeOverrides(layoutId: string): LayoutResizeOverrides {
  const cleanId = sanitizeSlug(layoutId);
  if (!cleanId) return {};
  const all = readAllLayoutResizeOverrides();
  return all[cleanId] ? { ...all[cleanId] } : {};
}

export function setLayoutResizeOverride(
  layoutId: string,
  patch: LayoutResizeOverridePatch
): LayoutResizeOverrides {
  const cleanId = sanitizeSlug(layoutId);
  if (!cleanId) return {};

  const all = readAllLayoutResizeOverrides();
  const next: LayoutResizeOverrides = { ...(all[cleanId] ?? {}) };
  const keys: Array<Exclude<keyof LayoutResizeOverrides, 'surfaceNodeSizes'>> = [
    'sidebarWidthPx',
    'sideDockWidthPx',
    'bottomDrawerHeightPx',
    'topBandHeightPx',
    'bottomBandHeightPx',
    'companionRatioPct',
  ];

  for (const key of keys) {
    if (!(key in patch)) continue;
    const val = patch[key];
    if (val === null || val === undefined) {
      delete next[key];
    } else {
      const clamped = clampResizeNumber(key, val);
      if (clamped !== undefined) {
        next[key] = clamped;
      }
    }
  }

  if ('surfaceNodeSizes' in patch) {
    const nodePatch = patch.surfaceNodeSizes;
    if (nodePatch === null || nodePatch === undefined) {
      delete next.surfaceNodeSizes;
    } else if (isPlainRecord(nodePatch)) {
      const merged: Record<string, number> = { ...(next.surfaceNodeSizes ?? {}) };
      for (const [nodeId, rawVal] of Object.entries(nodePatch)) {
        if (!sanitizeSlug(nodeId) || nodeId.length > 49) continue;
        if (rawVal === null || rawVal === undefined) {
          delete merged[nodeId];
        } else if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
          merged[nodeId] = Math.min(2400, Math.max(24, Math.round(rawVal)));
        }
      }
      if (Object.keys(merged).length > 0) {
        next.surfaceNodeSizes = merged;
      } else {
        delete next.surfaceNodeSizes;
      }
    }
  }

  if (Object.keys(next).length > 0) {
    all[cleanId] = next;
  } else {
    delete all[cleanId];
  }

  writeJsonRecord(LAYOUT_RESIZE_OVERRIDES_STORAGE_KEY, all);
  emitPreferencesChanged({ kind: 'resize', layoutId: cleanId, overrides: { ...next } });
  return { ...next };
}

export function setLayoutSurfaceNodeSize(
  layoutId: string,
  nodeId: string,
  sizePx: number | null
): LayoutResizeOverrides {
  return setLayoutResizeOverride(layoutId, {
    surfaceNodeSizes: { [nodeId]: sizePx },
  });
}

export function resetLayoutResizeOverrides(
  layoutId: string,
  key?: keyof LayoutResizeOverrides
): void {
  const cleanId = sanitizeSlug(layoutId);
  if (!cleanId) return;

  if (key) {
    setLayoutResizeOverride(cleanId, { [key]: null });
    return;
  }

  const all = readAllLayoutResizeOverrides();
  if (!(cleanId in all)) return;
  delete all[cleanId];
  writeJsonRecord(LAYOUT_RESIZE_OVERRIDES_STORAGE_KEY, all);
  emitPreferencesChanged({ kind: 'resize', layoutId: cleanId, overrides: {} });
}

// ============================================================================
// Layout scope bindings (`kite.layoutScopeBindings.v1`)
// ============================================================================

export function getLayoutScopeBindings(): LayoutScopeBindings {
  const raw = readJsonRecord(LAYOUT_SCOPE_BINDINGS_STORAGE_KEY);
  const globalId = sanitizeSlug(raw.globalId) ?? 'default';

  const byMode: NonNullable<LayoutScopeBindings['byMode']> = {};
  if (isPlainRecord(raw.byMode)) {
    const codeId = sanitizeSlug(raw.byMode.code);
    const chatId = sanitizeSlug(raw.byMode.chat);
    if (codeId) byMode.code = codeId;
    if (chatId) byMode.chat = chatId;
  }

  const byWorkspace: Record<string, string> = {};
  if (isPlainRecord(raw.byWorkspace)) {
    for (const [wsKey, templateId] of Object.entries(raw.byWorkspace)) {
      const cleanWs = sanitizeWorkspaceKey(wsKey);
      const cleanTemplateId = sanitizeSlug(templateId);
      if (cleanWs && cleanTemplateId) {
        byWorkspace[cleanWs] = cleanTemplateId;
      }
    }
  }

  return {
    globalId,
    ...(Object.keys(byMode).length > 0 ? { byMode } : {}),
    ...(Object.keys(byWorkspace).length > 0 ? { byWorkspace } : {}),
  };
}

export function resolveScopedLayoutId(input: ResolveScopedLayoutInput = {}): string {
  const bindings = getLayoutScopeBindings();
  const cleanWorkspace = sanitizeWorkspaceKey(input.workspaceId);
  if (cleanWorkspace && bindings.byWorkspace?.[cleanWorkspace]) {
    return bindings.byWorkspace[cleanWorkspace];
  }
  const mode: LayoutScopeMode | null =
    input.mode === 'code' || input.mode === 'chat' ? input.mode : null;
  if (mode && bindings.byMode?.[mode]) {
    return bindings.byMode[mode]!;
  }
  return bindings.globalId || 'default';
}

export function setScopedLayoutBinding(
  scope: LayoutScopeKind,
  id: string | null,
  targetKey?: string
): LayoutScopeBindings {
  const current = getLayoutScopeBindings();
  const cleanId = id === null || id.trim() === '' ? null : sanitizeSlug(id);

  const nextByMode = { ...(current.byMode ?? {}) };
  const nextByWorkspace = { ...(current.byWorkspace ?? {}) };
  let nextGlobalId = current.globalId;

  if (scope === 'global') {
    nextGlobalId = cleanId ?? 'default';
  } else if (scope === 'mode') {
    if (targetKey === 'code' || targetKey === 'chat') {
      if (cleanId === null) {
        delete nextByMode[targetKey];
      } else {
        nextByMode[targetKey] = cleanId;
      }
    }
  } else if (scope === 'workspace') {
    const cleanWs = sanitizeWorkspaceKey(targetKey);
    if (cleanWs) {
      if (cleanId === null) {
        delete nextByWorkspace[cleanWs];
      } else {
        nextByWorkspace[cleanWs] = cleanId;
      }
    }
  }

  const next: LayoutScopeBindings = {
    globalId: nextGlobalId,
    ...(Object.keys(nextByMode).length > 0 ? { byMode: nextByMode } : {}),
    ...(Object.keys(nextByWorkspace).length > 0 ? { byWorkspace: nextByWorkspace } : {}),
  };

  writeJsonRecord(LAYOUT_SCOPE_BINDINGS_STORAGE_KEY, next as unknown as Record<string, unknown>);
  emitPreferencesChanged({
    kind: 'scope',
    scope,
    id: cleanId,
    ...(targetKey ? { targetKey } : {}),
    bindings: next,
  });
  return next;
}

export function clearScopedLayoutBinding(
  scope: Exclude<LayoutScopeKind, 'global'>,
  targetKey: string
): LayoutScopeBindings {
  return setScopedLayoutBinding(scope, null, targetKey);
}

export function resetLayoutPreferencesForTests(): void {
  try {
    localStorage.removeItem(LAYOUT_OPTIONS_STORAGE_KEY);
    localStorage.removeItem(LAYOUT_RESIZE_OVERRIDES_STORAGE_KEY);
    localStorage.removeItem(LAYOUT_SCOPE_BINDINGS_STORAGE_KEY);
  } catch {
    // Storage may be unavailable in restricted test contexts.
  }
}
