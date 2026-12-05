import {
  DEFAULT_KITE_TEMPLATE,
  TEMPLATE_RADIUS_BOUNDS,
  validateTemplateManifest,
  type KiteTemplateManifest,
  type TemplateDensity,
  type TemplateIconProfile,
  type TemplateRadiusOverrides,
  type TemplateRadiusTier,
  type TemplateShapeProfile,
} from './templateSchema';
import {
  resolveEffectiveLayoutStructure,
  syncShellAndSlotAttributes,
} from './surfaceSlotRegistry';
import {
  registerLayoutPreferencesMutatedHook,
} from './layoutPreferences';

export { resolveEffectiveLayoutStructure };
export {
  LAYOUT_OPTIONS_STORAGE_KEY,
  LAYOUT_PREFERENCES_CHANGED_EVENT,
  LAYOUT_RESIZE_OVERRIDE_BOUNDS,
  LAYOUT_RESIZE_OVERRIDES_STORAGE_KEY,
  LAYOUT_SCOPE_BINDINGS_STORAGE_KEY,
  clearScopedLayoutBinding,
  getLayoutOptions,
  getLayoutResizeOverrides,
  getLayoutScopeBindings,
  resetLayoutOptions,
  resetLayoutPreferencesForTests,
  resetLayoutResizeOverrides,
  resolveLayoutOptionValues,
  resolveScopedLayoutId,
  setLayoutOption,
  setLayoutResizeOverride,
  setScopedLayoutBinding,
  type LayoutPreferencesChangedDetail,
} from './layoutPreferences';

export const ACTIVE_TEMPLATE_STORAGE_KEY = 'kite.activeTemplateId';
export const ACTIVE_TEMPLATE_SNAPSHOT_STORAGE_KEY = 'kite.activeTemplateSnapshot';
export const TEMPLATE_CHANGED_EVENT = 'kite:template-changed';

export const ICON_PROFILE_STROKE_WIDTHS: Record<TemplateIconProfile, string> = {
  'lucide-default': '1.75',
  'thin-editorial': '1.35',
  'bold-geometric': '2.25',
  rounded: '1.85',
};

export const SEMANTIC_RADIUS_SCALE = [0, 4, 6, 8, 12, 14] as const;

export const SHAPE_PROFILE_RADII: Record<
  Exclude<TemplateShapeProfile, 'default'>,
  Required<TemplateRadiusOverrides>
> = {
  sharp: { xs: 0, sm: 4, md: 4, lg: 6, xl: 8 },
  soft: { xs: 6, sm: 8, md: 8, lg: 14, xl: 14 },
  'pill-accent': { xs: 6, sm: 8, md: 12, lg: 14, xl: 14 },
};

export const DENSITY_METRICS: Record<
  TemplateDensity,
  { scale: string; paddingScale: string; gapScale: string }
> = {
  compact: { scale: '0.875', paddingScale: '0.85', gapScale: '0.8' },
  balanced: { scale: '1', paddingScale: '1', gapScale: '1' },
  spacious: { scale: '1.125', paddingScale: '1.15', gapScale: '1.2' },
};

export interface ApplyTemplateResult {
  manifest: KiteTemplateManifest;
  fellBack: boolean;
  errors?: string[];
}

export interface PreseedTemplateResult {
  manifest: KiteTemplateManifest;
  fellBack: boolean;
  fallbackReason?: string;
}

export interface PreviewTemplateResult {
  ok: boolean;
  manifest: KiteTemplateManifest;
  errors?: string[];
}

export interface TemplateChangedEventDetail {
  templateId: string;
  manifest: KiteTemplateManifest;
  isPreview: boolean;
}

export interface ActiveTemplateRuntimeState {
  activeTemplate: KiteTemplateManifest;
  isPreviewing: boolean;
  previewTemplateManifest: KiteTemplateManifest | null;
  activeAssetUrls: ReadonlyMap<string, string>;
}

interface PreviewSnapshot {
  previousManifest: KiteTemplateManifest;
  previousAssetUrls: Record<string, string>;
  previewManifest: KiteTemplateManifest;
}

const ASSET_KEY_RE = /^[a-zA-Z0-9_-]{1,48}$/;
const SAFE_RUNTIME_ASSET_URL_RE = /^(?:blob:|https:\/\/)[^\s"'();<>\\]+$/;

let currentActiveTemplate: KiteTemplateManifest = DEFAULT_KITE_TEMPLATE;
const appliedCssVarKeys = new Set<string>();
const activeAssetUrls = new Map<string, string>();
let previewSnapshot: PreviewSnapshot | null = null;
let hasHydratedRuntime = false;
let lastBootFallbackReason: string | null = null;

function getDocumentStyleTargets(): HTMLElement[] {
  if (typeof document === 'undefined') return [];
  const root = document.documentElement;
  const targets: HTMLElement[] = [root];
  const frame = document.querySelector('.app-frame') as HTMLElement | null;
  const zoom = document.querySelector('.zoom-viewport') as HTMLElement | null;
  if (frame) targets.push(frame);
  if (zoom) targets.push(zoom);
  return targets;
}

function setAttrOnTargets(targets: HTMLElement[], name: string, value: string): void {
  for (const el of targets) {
    el.setAttribute(name, value);
  }
}

function setVarOnTargets(targets: HTMLElement[], prop: string, value: string): void {
  for (const el of targets) {
    el.style.setProperty(prop, value);
  }
  appliedCssVarKeys.add(prop);
}

function clearTrackedCssVars(targets: HTMLElement[]): void {
  for (const prop of appliedCssVarKeys) {
    for (const el of targets) {
      el.style.removeProperty(prop);
    }
  }
  appliedCssVarKeys.clear();
}

function revokeObjectUrls(urls: Iterable<string>, keepSet?: ReadonlySet<string>): void {
  if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return;
  for (const url of urls) {
    if (keepSet && keepSet.has(url)) continue;
    if (url.startsWith('blob:')) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore already-revoked or invalid blob URLs in runtime cleanup.
      }
    }
  }
}

function sanitizeRuntimeAssetMap(
  assetObjectUrls?: Record<string, string>
): Record<string, string> {
  if (!assetObjectUrls) return {};
  const clean: Record<string, string> = {};
  for (const [key, url] of Object.entries(assetObjectUrls)) {
    if (
      ASSET_KEY_RE.test(key) &&
      typeof url === 'string' &&
      SAFE_RUNTIME_ASSET_URL_RE.test(url)
    ) {
      clean[key] = url;
    }
  }
  return clean;
}

function computeNonDefaultRadii(
  manifest: KiteTemplateManifest
): Partial<Record<TemplateRadiusTier, number>> | null {
  const { profile, radiusOverrides } = manifest.shapes;
  if (profile === 'default' && !radiusOverrides) return null;

  const base =
    profile === 'default'
      ? {
          xs: TEMPLATE_RADIUS_BOUNDS.xs.default,
          sm: TEMPLATE_RADIUS_BOUNDS.sm.default,
          md: TEMPLATE_RADIUS_BOUNDS.md.default,
          lg: TEMPLATE_RADIUS_BOUNDS.lg.default,
          xl: TEMPLATE_RADIUS_BOUNDS.xl.default,
        }
      : SHAPE_PROFILE_RADII[profile];

  return {
    xs: radiusOverrides?.xs ?? base.xs,
    sm: radiusOverrides?.sm ?? base.sm,
    md: radiusOverrides?.md ?? base.md,
    lg: radiusOverrides?.lg ?? base.lg,
    xl: radiusOverrides?.xl ?? base.xl,
  };
}

function applyManifestInternal(
  manifest: KiteTemplateManifest,
  assetObjectUrls: Record<string, string> | undefined,
  options: { revokePreviousAssets: boolean }
): void {
  const targets = getDocumentStyleTargets();
  const nextAssets = sanitizeRuntimeAssetMap(assetObjectUrls);
  const nextUrlSet = new Set(Object.values(nextAssets));

  // Unload all previous CSS overrides first so zero stale tokens leak across switches.
  clearTrackedCssVars(targets);

  if (options.revokePreviousAssets) {
    revokeObjectUrls(activeAssetUrls.values(), nextUrlSet);
  }
  activeAssetUrls.clear();
  for (const [key, url] of Object.entries(nextAssets)) {
    activeAssetUrls.set(key, url);
  }

  setAttrOnTargets(targets, 'data-layout-template', manifest.id);
  setAttrOnTargets(targets, 'data-density', manifest.density);
  setAttrOnTargets(targets, 'data-surface-style', manifest.surfaceStyle);
  setAttrOnTargets(targets, 'data-tab-style', manifest.tabStyle);
  setAttrOnTargets(targets, 'data-icon-pack', manifest.iconProfile);
  setAttrOnTargets(targets, 'data-shape-profile', manifest.shapes.profile);
  setAttrOnTargets(targets, 'data-border-style', manifest.shapes.borderStyle);
  setAttrOnTargets(targets, 'data-sidebar-position', manifest.layout.sidebarPosition);
  setAttrOnTargets(targets, 'data-dock-position', manifest.layout.dockPosition);

  currentActiveTemplate = manifest;
  hasHydratedRuntime = true;
  syncShellAndSlotAttributes(manifest);

  // Baseline 'default' removes all non-default inline overrides so visual-language.css owns styling.
  if (manifest.id === 'default') {
    for (const el of targets) {
      el.removeAttribute('data-tpl-surface-glass');
    }
    if (options.revokePreviousAssets) {
      revokeObjectUrls(nextUrlSet);
    }
    activeAssetUrls.clear();
    return;
  }

  const densityMetrics = DENSITY_METRICS[manifest.density];
  setVarOnTargets(targets, '--tpl-id', manifest.id);
  setVarOnTargets(targets, '--tpl-shape-profile', manifest.shapes.profile);
  setVarOnTargets(targets, '--tpl-border-style', manifest.shapes.borderStyle);
  setVarOnTargets(targets, '--tpl-density', manifest.density);
  setVarOnTargets(targets, '--tpl-density-scale', densityMetrics.scale);
  setVarOnTargets(targets, '--tpl-padding-scale', densityMetrics.paddingScale);
  setVarOnTargets(targets, '--tpl-gap-scale', densityMetrics.gapScale);
  setVarOnTargets(targets, '--tpl-surface-style', manifest.surfaceStyle);
  setVarOnTargets(targets, '--tpl-tab-style', manifest.tabStyle);
  setVarOnTargets(targets, '--tpl-sidebar-position', manifest.layout.sidebarPosition);
  setVarOnTargets(targets, '--tpl-dock-position', manifest.layout.dockPosition);

  const proportions = manifest.layout.proportions;
  if (typeof proportions?.sidebarWidthPx === 'number') {
    setVarOnTargets(targets, '--layout-sidebar-width', `${proportions.sidebarWidthPx}px`);
  }
  if (typeof proportions?.dockRatioPct === 'number') {
    setVarOnTargets(targets, '--layout-dock-ratio', `${proportions.dockRatioPct}%`);
  }
  const effectiveBottomHeight =
    typeof proportions?.bottomDockHeightPx === 'number'
      ? proportions.bottomDockHeightPx
      : manifest.layout.bottomDrawer?.heightPx;
  if (typeof effectiveBottomHeight === 'number') {
    setVarOnTargets(targets, '--layout-bottom-height', `${effectiveBottomHeight}px`);
  }

  if (manifest.iconProfile !== 'lucide-default') {
    setVarOnTargets(
      targets,
      '--icon-stroke-width',
      ICON_PROFILE_STROKE_WIDTHS[manifest.iconProfile]
    );
  }

  const radii = computeNonDefaultRadii(manifest);
  if (radii) {
    const tiers: TemplateRadiusTier[] = ['xs', 'sm', 'md', 'lg', 'xl'];
    for (const tier of tiers) {
      const value = radii[tier];
      if (value !== undefined) {
        setVarOnTargets(targets, `--vl-radius-${tier}`, `${value}px`);
      }
    }
    if (radii.md !== undefined) {
      setVarOnTargets(targets, '--control-radius', `${radii.md}px`);
    }
    if (radii.lg !== undefined) {
      setVarOnTargets(targets, '--card-radius', `${radii.lg}px`);
    }
    if (radii.xl !== undefined) {
      setVarOnTargets(targets, '--dialog-radius', `${radii.xl}px`);
    }
  }

  const themeDefaults = manifest.themeDefaults;
  if (themeDefaults?.accent) {
    const accent = themeDefaults.accent;
    setVarOnTargets(targets, '--tpl-accent', accent);
    setVarOnTargets(targets, '--accent', accent);
    setVarOnTargets(targets, '--accent-fill', accent);
    setVarOnTargets(targets, '--accent-tint', `color-mix(in srgb, ${accent} 16%, transparent)`);
    setVarOnTargets(targets, '--focus-ring', `color-mix(in srgb, ${accent} 55%, transparent)`);
  }
  if (typeof themeDefaults?.surfaceOpacity === 'number') {
    setVarOnTargets(targets, '--theme-surface-opacity', `${themeDefaults.surfaceOpacity}%`);
  }
  if (typeof themeDefaults?.surfaceBlur === 'number') {
    setVarOnTargets(targets, '--theme-surface-blur', `${themeDefaults.surfaceBlur}px`);
  }
  if (typeof themeDefaults?.surfaceContrast === 'number') {
    setVarOnTargets(targets, '--theme-contrast', `${themeDefaults.surfaceContrast}`);
  }
  if (typeof themeDefaults?.surfaceTranslucent === 'boolean') {
    setAttrOnTargets(targets, 'data-tpl-surface-glass', String(themeDefaults.surfaceTranslucent));
  } else {
    for (const el of targets) {
      el.removeAttribute('data-tpl-surface-glass');
    }
  }

  for (const [key, url] of Object.entries(nextAssets)) {
    setVarOnTargets(targets, `--tpl-asset-${key}`, `url(${url})`);
  }
}

function dispatchTemplateChanged(manifest: KiteTemplateManifest, isPreview: boolean): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<TemplateChangedEventDetail>(TEMPLATE_CHANGED_EVENT, {
      detail: {
        templateId: manifest.id,
        manifest,
        isPreview,
      },
    })
  );
}

/**
 * Applies a single active template to the document, validating it first and
 * unloading all CSS variables and blob object URLs from the previous template.
 */
export function applyTemplateToDocument(
  manifest: KiteTemplateManifest,
  assetObjectUrls?: Record<string, string>
): ApplyTemplateResult {
  const validation = validateTemplateManifest(manifest);
  if (!validation.ok) {
    applyManifestInternal(DEFAULT_KITE_TEMPLATE, undefined, { revokePreviousAssets: true });
    return {
      manifest: DEFAULT_KITE_TEMPLATE,
      fellBack: true,
      errors: validation.errors,
    };
  }

  applyManifestInternal(validation.manifest, assetObjectUrls, { revokePreviousAssets: true });
  return {
    manifest: validation.manifest,
    fellBack: false,
  };
}

export function readStoredActiveTemplateId(): string {
  try {
    const stored = localStorage.getItem(ACTIVE_TEMPLATE_STORAGE_KEY);
    return stored && stored.trim() ? stored.trim() : DEFAULT_KITE_TEMPLATE.id;
  } catch {
    return DEFAULT_KITE_TEMPLATE.id;
  }
}

export function writeStoredActiveTemplate(manifest: KiteTemplateManifest): void {
  const validation = validateTemplateManifest(manifest);
  const safeManifest = validation.ok ? validation.manifest : DEFAULT_KITE_TEMPLATE;
  try {
    localStorage.setItem(ACTIVE_TEMPLATE_STORAGE_KEY, safeManifest.id);
    if (safeManifest.id === 'default') {
      localStorage.removeItem(ACTIVE_TEMPLATE_SNAPSHOT_STORAGE_KEY);
    } else {
      localStorage.setItem(ACTIVE_TEMPLATE_SNAPSHOT_STORAGE_KEY, JSON.stringify(safeManifest));
    }
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
}

export function clearStoredActiveTemplate(): void {
  try {
    localStorage.setItem(ACTIVE_TEMPLATE_STORAGE_KEY, DEFAULT_KITE_TEMPLATE.id);
    localStorage.removeItem(ACTIVE_TEMPLATE_SNAPSHOT_STORAGE_KEY);
  } catch {
    // Storage may be unavailable.
  }
}

/**
 * Synchronous boot preseed helper for src/main.tsx.
 * Hydrates only the single persisted active template snapshot, or falls back
 * immediately to DEFAULT_KITE_TEMPLATE when missing or corrupt.
 */
export function preseedTemplateOnBoot(): PreseedTemplateResult {
  try {
    const storedId = readStoredActiveTemplateId();
    if (!storedId || storedId === 'default') {
      lastBootFallbackReason = null;
      applyManifestInternal(DEFAULT_KITE_TEMPLATE, undefined, { revokePreviousAssets: true });
      return { manifest: DEFAULT_KITE_TEMPLATE, fellBack: false };
    }

    const rawSnapshot = localStorage.getItem(ACTIVE_TEMPLATE_SNAPSHOT_STORAGE_KEY);
    if (!rawSnapshot) {
      clearStoredActiveTemplate();
      lastBootFallbackReason = `Cached snapshot for template "${storedId}" was missing; restored default.`;
      applyManifestInternal(DEFAULT_KITE_TEMPLATE, undefined, { revokePreviousAssets: true });
      return {
        manifest: DEFAULT_KITE_TEMPLATE,
        fellBack: true,
        fallbackReason: lastBootFallbackReason,
      };
    }

    const parsed: unknown = JSON.parse(rawSnapshot);
    const validation = validateTemplateManifest(parsed, rawSnapshot.length);
    if (!validation.ok || validation.manifest.id !== storedId) {
      clearStoredActiveTemplate();
      lastBootFallbackReason = `Cached template "${storedId}" failed validation; restored default.`;
      applyManifestInternal(DEFAULT_KITE_TEMPLATE, undefined, { revokePreviousAssets: true });
      return {
        manifest: DEFAULT_KITE_TEMPLATE,
        fellBack: true,
        fallbackReason: lastBootFallbackReason,
      };
    }

    lastBootFallbackReason = null;
    applyManifestInternal(validation.manifest, undefined, { revokePreviousAssets: true });
    return { manifest: validation.manifest, fellBack: false };
  } catch {
    clearStoredActiveTemplate();
    lastBootFallbackReason = 'Stored template data was corrupt; restored default.';
    applyManifestInternal(DEFAULT_KITE_TEMPLATE, undefined, { revokePreviousAssets: true });
    return {
      manifest: DEFAULT_KITE_TEMPLATE,
      fellBack: true,
      fallbackReason: lastBootFallbackReason,
    };
  }
}

export function ensureTemplateBootPreseeded(): PreseedTemplateResult {
  if (hasHydratedRuntime) {
    return {
      manifest: previewSnapshot ? previewSnapshot.previousManifest : currentActiveTemplate,
      fellBack: lastBootFallbackReason !== null,
      ...(lastBootFallbackReason ? { fallbackReason: lastBootFallbackReason } : {}),
    };
  }
  return preseedTemplateOnBoot();
}

/**
 * Applies a validated candidate template ephemerally without touching persisted storage.
 * Call commitPreviewTemplate() to persist or revertPreviewTemplate() to restore prior state.
 */
export function previewTemplate(
  manifest: KiteTemplateManifest,
  assetObjectUrls?: Record<string, string>
): PreviewTemplateResult {
  const validation = validateTemplateManifest(manifest);
  if (!validation.ok) {
    return {
      ok: false,
      manifest: currentActiveTemplate,
      errors: validation.errors,
    };
  }

  if (!previewSnapshot) {
    const previousAssetUrls: Record<string, string> = {};
    for (const [k, v] of activeAssetUrls.entries()) {
      previousAssetUrls[k] = v;
    }
    previewSnapshot = {
      previousManifest: currentActiveTemplate,
      previousAssetUrls,
      previewManifest: validation.manifest,
    };
  } else {
    // Revoke assets from an earlier uncommitted preview before replacing preview.
    const nextUrls = new Set(Object.values(sanitizeRuntimeAssetMap(assetObjectUrls)));
    const keepUrls = new Set([
      ...nextUrls,
      ...Object.values(previewSnapshot.previousAssetUrls),
    ]);
    revokeObjectUrls(activeAssetUrls.values(), keepUrls);
    previewSnapshot = {
      ...previewSnapshot,
      previewManifest: validation.manifest,
    };
  }

  // Retain previousManifest's blob URLs until commit or revert decides their fate.
  applyManifestInternal(validation.manifest, assetObjectUrls, { revokePreviousAssets: false });
  dispatchTemplateChanged(validation.manifest, true);

  return {
    ok: true,
    manifest: validation.manifest,
  };
}

/**
 * Commits an active ephemeral preview, persists it, and revokes any superseded blobs.
 */
export function commitPreviewTemplate(): KiteTemplateManifest {
  if (!previewSnapshot) {
    return currentActiveTemplate;
  }

  const committed = previewSnapshot.previewManifest;
  const activeUrls = new Set(activeAssetUrls.values());
  revokeObjectUrls(Object.values(previewSnapshot.previousAssetUrls), activeUrls);
  previewSnapshot = null;

  writeStoredActiveTemplate(committed);
  dispatchTemplateChanged(committed, false);
  return committed;
}

/**
 * Cancels an active ephemeral preview, revokes preview-only blobs, and restores the
 * exact prior template manifest, attributes, CSS variables, and asset URLs.
 */
export function revertPreviewTemplate(): KiteTemplateManifest {
  if (!previewSnapshot) {
    return currentActiveTemplate;
  }

  const { previousManifest, previousAssetUrls } = previewSnapshot;
  const previousUrlSet = new Set(Object.values(previousAssetUrls));
  revokeObjectUrls(activeAssetUrls.values(), previousUrlSet);
  previewSnapshot = null;

  applyManifestInternal(previousManifest, previousAssetUrls, { revokePreviousAssets: false });
  dispatchTemplateChanged(previousManifest, false);
  return previousManifest;
}

export function getActiveTemplateState(): ActiveTemplateRuntimeState {
  return {
    activeTemplate: previewSnapshot ? previewSnapshot.previousManifest : currentActiveTemplate,
    isPreviewing: previewSnapshot !== null,
    previewTemplateManifest: previewSnapshot ? previewSnapshot.previewManifest : null,
    activeAssetUrls: new Map(activeAssetUrls),
  };
}

export function resetTemplateRuntimeForTests(): void {
  const targets = getDocumentStyleTargets();
  clearTrackedCssVars(targets);
  if (previewSnapshot) {
    revokeObjectUrls(Object.values(previewSnapshot.previousAssetUrls));
  }
  revokeObjectUrls(activeAssetUrls.values());
  activeAssetUrls.clear();
  previewSnapshot = null;
  currentActiveTemplate = DEFAULT_KITE_TEMPLATE;
  hasHydratedRuntime = false;
  lastBootFallbackReason = null;
  syncShellAndSlotAttributes(DEFAULT_KITE_TEMPLATE);
}

registerLayoutPreferencesMutatedHook((detail) => {
  if (detail.kind !== 'options') return;
  const effective = previewSnapshot ? previewSnapshot.previewManifest : currentActiveTemplate;
  if (effective.id !== detail.layoutId) return;
  syncShellAndSlotAttributes(effective);
});
