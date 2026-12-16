import fs from 'node:fs';
import path from 'node:path';

export const LAYOUT_SIGNATURE_AXES = [
  'stagePreset',
  'stageArrangement',
  'sidebarMode',
  'sidebarPosition',
  'sideDockMode',
  'bottomDrawerVisibility',
  'readingMeasure',
  'topBand',
  'bottomBand',
  'workspaceCompanion',
  'surfaceTreeSignature',
];

export const DEFAULT_LAYOUT_SIGNATURE = Object.freeze({
  stagePreset: 'default',
  stageArrangement: 'single',
  sidebarMode: 'workspace-tree',
  sidebarPosition: 'left',
  sideDockMode: 'single',
  bottomDrawerVisibility: 'closed',
  readingMeasure: 'fluid',
  topBand: 'none',
  bottomBand: 'none',
  workspaceCompanion: 'none',
  surfaceTreeSignature: 'none',
});

export function computeSurfaceTreeSignature(surfaceTree) {
  if (!surfaceTree || typeof surfaceTree !== 'object') return 'none';
  if (surfaceTree.kind === 'surface') {
    return `surface:${surfaceTree.surface ?? 'unknown'}`;
  }
  const childSigs = Array.isArray(surfaceTree.children)
    ? surfaceTree.children.map((c) => computeSurfaceTreeSignature(c)).join(',')
    : '';
  return `${surfaceTree.kind ?? 'unknown'}(${childSigs})`;
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const TRUSTED_HTTPS_PREFIXES = [
  'https://templates.kitecode.dev/',
  'https://cdn.kitecode.dev/',
  'https://releases.kitecode.dev/',
  'https://kitecode.dev/',
];

/**
 * Computes the canonical 7-axis structural signature for a Layout manifest.
 */
export function computeLayoutStructuralSignature(manifest) {
  const layout = manifest?.layout && typeof manifest.layout === 'object' ? manifest.layout : {};
  const dockPosition = layout.dockPosition;
  const dockVisibility = layout.dockVisibility;
  const sideDockSplit = layout.sideDockSplit;
  const dockRatioPct = layout.proportions?.dockRatioPct;

  let sideDockMode = 'single';
  if (dockPosition === 'bottom' || dockVisibility === 'hidden' || dockVisibility === 'collapsed') {
    sideDockMode = 'hidden';
  } else if (sideDockSplit === true) {
    sideDockMode = 'split';
  } else if (typeof dockRatioPct === 'number' && dockRatioPct >= 36) {
    sideDockMode = 'wide';
  }

  return {
    stagePreset: layout.stagePreset ?? 'default',
    stageArrangement: layout.stageArrangement ?? 'single',
    sidebarMode: layout.sidebarMode ?? 'workspace-tree',
    sidebarPosition: layout.sidebarPosition ?? 'left',
    sideDockMode,
    bottomDrawerVisibility: layout.bottomDrawer?.visibility ?? 'closed',
    readingMeasure: layout.readingMeasure ?? 'fluid',
    topBand: layout.shellComposition?.topBand ?? 'none',
    bottomBand: layout.shellComposition?.bottomBand ?? 'none',
    workspaceCompanion: layout.shellComposition?.workspaceCompanion ?? 'none',
    surfaceTreeSignature: computeSurfaceTreeSignature(layout.surfaceTree),
  };
}

/**
 * Computes structural axis distance between two 7-axis layout signatures.
 */
export function computeStructuralDistance(sigA, sigB) {
  const differingAxes = [];
  for (const axis of LAYOUT_SIGNATURE_AXES) {
    if (sigA?.[axis] !== sigB?.[axis]) {
      differingAxes.push(axis);
    }
  }
  return {
    distance: differingAxes.length,
    differingAxes,
  };
}

/**
 * Validates that every pair of Layout manifests differs on at least 2 structural axes
 * (or introduces a catalog-unique non-default stagePreset or sidebarMode).
 */
export function assertDistinctLayoutCatalog(manifests, options = {}) {
  const includeDefault = options.includeDefault !== false;
  const entries = manifests.map((manifest) => ({
    id: manifest.id,
    sig: computeLayoutStructuralSignature(manifest),
  }));

  if (includeDefault) {
    entries.unshift({
      id: 'default',
      sig: { ...DEFAULT_LAYOUT_SIGNATURE },
    });
  }

  const stagePresetCounts = new Map();
  const sidebarModeCounts = new Map();
  const topBandCounts = new Map();
  const bottomBandCounts = new Map();
  const companionCounts = new Map();
  const surfaceTreeCounts = new Map();
  for (const entry of entries) {
    stagePresetCounts.set(entry.sig.stagePreset, (stagePresetCounts.get(entry.sig.stagePreset) ?? 0) + 1);
    sidebarModeCounts.set(entry.sig.sidebarMode, (sidebarModeCounts.get(entry.sig.sidebarMode) ?? 0) + 1);
    topBandCounts.set(entry.sig.topBand, (topBandCounts.get(entry.sig.topBand) ?? 0) + 1);
    bottomBandCounts.set(entry.sig.bottomBand, (bottomBandCounts.get(entry.sig.bottomBand) ?? 0) + 1);
    companionCounts.set(entry.sig.workspaceCompanion, (companionCounts.get(entry.sig.workspaceCompanion) ?? 0) + 1);
    surfaceTreeCounts.set(entry.sig.surfaceTreeSignature, (surfaceTreeCounts.get(entry.sig.surfaceTreeSignature) ?? 0) + 1);
  }

  const hasUniquePresetOrMode = (sig) => {
    const uniqueStagePreset = sig.stagePreset !== 'default' && stagePresetCounts.get(sig.stagePreset) === 1;
    const uniqueSidebarMode = sig.sidebarMode !== 'workspace-tree' && sidebarModeCounts.get(sig.sidebarMode) === 1;
    const uniqueTopBand = sig.topBand !== 'none' && topBandCounts.get(sig.topBand) === 1;
    const uniqueBottomBand = sig.bottomBand !== 'none' && bottomBandCounts.get(sig.bottomBand) === 1;
    const uniqueCompanion = sig.workspaceCompanion !== 'none' && companionCounts.get(sig.workspaceCompanion) === 1;
    const uniqueSurfaceTree = sig.surfaceTreeSignature !== 'none' && surfaceTreeCounts.get(sig.surfaceTreeSignature) === 1;
    return uniqueStagePreset || uniqueSidebarMode || uniqueTopBand || uniqueBottomBand || uniqueCompanion || uniqueSurfaceTree;
  };

  const pairs = [];
  const violations = [];

  for (let i = 0; i < entries.length; i += 1) {
    for (let j = i + 1; j < entries.length; j += 1) {
      const a = entries[i];
      const b = entries[j];
      const { distance, differingAxes } = computeStructuralDistance(a.sig, b.sig);
      const matchingAxes = LAYOUT_SIGNATURE_AXES.filter((axis) => !differingAxes.includes(axis));
      pairs.push({ a: a.id, b: b.id, distance, differingAxes, matchingAxes });

      if (distance < 2 && !hasUniquePresetOrMode(a.sig) && !hasUniquePresetOrMode(b.sig)) {
        violations.push(
          `${a.id} <-> ${b.id} (distance=${distance}; differing=[${differingAxes.join(', ') || 'none'}]; matching=[${matchingAxes.join(', ')}])`
        );
      }
    }
  }

  if (violations.length > 0) {
    throw new Error(
      `Layout structural distinction guardrail failed (requires >= 2 differing structural axes or a unique stagePreset/sidebarMode):\n  - ${violations.join('\n  - ')}`
    );
  }

  return { entries, pairs };
}

const SECONDARY_REGION_VARIANTS = ['right-dock', 'sidebar', 'status-bar', 'composer', 'titlebar', 'context'];

function resolvePrimaryRegionVariant(modEntry, variantSha256) {
  if (!modEntry) return 'right-dock';
  const defaultSlots = Array.isArray(modEntry.defaultSlots) ? modEntry.defaultSlots : [];
  const allowedSlots = Array.isArray(modEntry.allowedSlots) ? modEntry.allowedSlots : [];
  const allowedRegions = Array.isArray(modEntry.allowedRegions) ? modEntry.allowedRegions : [];
  const defaultRegion = modEntry.defaultRegion;
  const hasRightDock =
    defaultSlots.includes('right-dock') ||
    allowedSlots.includes('right-dock') ||
    allowedRegions.includes('right-dock') ||
    defaultRegion === 'right-dock';

  if (defaultSlots.includes('titlebar.pill') || defaultRegion === 'titlebar.pill') {
    return 'titlebar';
  }
  if (
    defaultSlots[0] === 'composer.toolbar' ||
    defaultRegion === 'composer.toolbar' ||
    (defaultSlots.includes('composer.toolbar') && !hasRightDock)
  ) {
    return 'composer';
  }
  if (defaultRegion === 'sidebar' && !hasRightDock && !variantSha256?.['right-dock']) {
    return 'sidebar';
  }
  if (defaultRegion === 'status-bar') {
    return 'status-bar';
  }
  return 'right-dock';
}

function expectedVariantsForMod(modEntry) {
  const hasExplicitSlots = Array.isArray(modEntry.allowedSlots) && modEntry.allowedSlots.length > 0;
  const slots = new Set([
    ...(hasExplicitSlots
      ? modEntry.allowedSlots
      : Array.isArray(modEntry.allowedRegions)
        ? modEntry.allowedRegions
        : []),
    ...(Array.isArray(modEntry.defaultSlots) ? modEntry.defaultSlots : []),
    ...(!hasExplicitSlots && modEntry.defaultRegion ? [modEntry.defaultRegion] : []),
  ]);
  const expected = new Set(['default']);
  for (const slot of slots) {
    if (slot === 'composer.toolbar') {
      expected.add('composer');
    } else if (slot === 'status-bar') {
      expected.add('status-bar');
    } else if (
      slot === 'sidebar' ||
      slot.startsWith('sidebar.') ||
      slot.endsWith('-row.badge')
    ) {
      expected.add('sidebar');
    }
  }
  if (
    (Array.isArray(modEntry.defaultSlots) && modEntry.defaultSlots.includes('titlebar.pill')) ||
    modEntry.defaultRegion === 'titlebar.pill'
  ) {
    expected.add('titlebar');
  }
  return [...expected];
}

/**
 * Verifies preview .webp coverage and 64-hex SHA-256 digests for all layouts, mods, and built-ins.
 */
export function assertPreviewCoverage({
  templates = [],
  mods = [],
  packagedPreviews = { layouts: {}, mods: {} },
  builtinLayoutIds = ['default'],
  builtinModIds = ['show', 'odd-tracker', 'project-roadmap', 'quotas', 'skills'],
  strictPreviews = false,
}) {
  const missing = [];
  const layoutIds = [...new Set([...builtinLayoutIds, ...templates.map((t) => t.id)])];
  for (const id of layoutIds) {
    const meta = packagedPreviews?.layouts?.[id];
    if (!meta || !meta.previewImages?.default) {
      missing.push(`layout '${id}' is missing primary 'default' preview image`);
      continue;
    }
    if (!String(meta.previewImages.default).endsWith('.webp')) {
      missing.push(`layout '${id}' primary preview must be .webp (got '${meta.previewImages.default}')`);
    }
    if (!SHA256_HEX_RE.test(meta.previewImageSha256 ?? '')) {
      missing.push(`layout '${id}' is missing valid 64-hex previewImageSha256`);
    }
  }

  const modEntriesById = new Map(mods.map((m) => [m.id, m]));
  const modIds = [...new Set([...builtinModIds, ...mods.map((m) => m.id)])];
  const seenPrimarySha = new Map();
  for (const id of modIds) {
    const meta = packagedPreviews?.mods?.[id];
    if (!meta || !meta.previewImages?.default) {
      missing.push(`mod '${id}' is missing primary 'default' preview image`);
      continue;
    }
    if (!String(meta.previewImages.default).endsWith('.webp')) {
      missing.push(`mod '${id}' primary preview must be .webp (got '${meta.previewImages.default}')`);
    }
    if (!SHA256_HEX_RE.test(meta.previewImageSha256 ?? '')) {
      missing.push(`mod '${id}' is missing valid 64-hex previewImageSha256`);
    }
    if (strictPreviews) {
      const modEntry = modEntriesById.get(id);
      if (modEntry) {
        for (const variant of expectedVariantsForMod(modEntry)) {
          if (!meta.previewImages[variant]) {
            missing.push(`mod '${id}' is missing '${variant}' preview variant required by its declared slots`);
          }
        }
      }
      if (SHA256_HEX_RE.test(meta.previewImageSha256 ?? '')) {
        const normPrimarySha = meta.previewImageSha256.toLowerCase();
        if (seenPrimarySha.has(normPrimarySha)) {
          missing.push(
            `mod '${id}' shares identical primary previewImageSha256 with mod '${seenPrimarySha.get(normPrimarySha)}'`
          );
        } else {
          seenPrimarySha.set(normPrimarySha, id);
        }
      }
      if (meta.variantSha256 && typeof meta.variantSha256 === 'object') {
        const seenRegionShas = new Map();
        for (const variant of SECONDARY_REGION_VARIANTS) {
          const sha = meta.variantSha256[variant];
          if (!sha) continue;
          const norm = String(sha).toLowerCase();
          if (seenRegionShas.has(norm)) {
            missing.push(
              `mod '${id}' has duplicate preview bytes for variants '${seenRegionShas.get(norm)}' and '${variant}'`
            );
          } else {
            seenRegionShas.set(norm, variant);
          }
        }
        if (meta.variantSha256.default) {
          const defaultSha = String(meta.variantSha256.default).toLowerCase();
          const primaryRegion = resolvePrimaryRegionVariant(modEntry, meta.variantSha256);
          for (const variant of SECONDARY_REGION_VARIANTS) {
            if (variant === primaryRegion) continue;
            const sha = meta.variantSha256[variant];
            if (sha && String(sha).toLowerCase() === defaultSha) {
              missing.push(
                `mod '${id}' secondary variant '${variant}' is byte-identical to 'default' (expected primary region '${primaryRegion}')`
              );
            }
          }
        }
      }
    }
  }

  if (missing.length > 0) {
    throw new Error(`Preview coverage check failed:\n  - ${missing.join('\n  - ')}`);
  }
}

function extractRustRawJsonConstant(rustSource, constName) {
  const re = new RegExp(`const\\s+${constName}\\s*:\\s*&str\\s*=\\s*r(#+)"([\\s\\S]*?)"\\1\\s*;`);
  const match = rustSource.match(re);
  if (!match) {
    throw new Error(`Could not locate raw JSON constant '${constName}'`);
  }
  return JSON.parse(match[2]);
}

function normalizePreviewRelPath(urlOrRel) {
  if (typeof urlOrRel !== 'string') return '';
  const idx = urlOrRel.indexOf('previews/');
  return idx >= 0 ? urlOrRel.slice(idx) : urlOrRel.replace(/^\/+/, '');
}

function isTrustedPreviewHttpsUrl(url) {
  return typeof url === 'string' && TRUSTED_HTTPS_PREFIXES.some((prefix) => url.startsWith(prefix));
}

function compareCatalogEntries({
  kindLabel,
  distEntries,
  rustEntries,
  findings,
}) {
  const rustById = new Map((rustEntries ?? []).map((entry) => [entry.id, entry]));

  for (const distEntry of distEntries ?? []) {
    const rustEntry = rustById.get(distEntry.id);
    if (!rustEntry) {
      findings.push({
        scope: 'offline-sync',
        path: `${kindLabel}:${distEntry.id}`,
        reason: `Missing entry '${distEntry.id}' in Rust offline fallback catalog`,
      });
      continue;
    }

    if (!SHA256_HEX_RE.test(distEntry.previewImageSha256 ?? '')) {
      findings.push({
        scope: 'offline-sync',
        path: `${kindLabel}:${distEntry.id}`,
        reason: 'dist entry is missing valid 64-hex previewImageSha256',
      });
    } else if (rustEntry.previewImageSha256 !== distEntry.previewImageSha256) {
      findings.push({
        scope: 'offline-sync',
        path: `${kindLabel}:${distEntry.id}`,
        reason: `previewImageSha256 mismatch (dist=${distEntry.previewImageSha256}, rust=${rustEntry.previewImageSha256 ?? 'none'})`,
      });
    }

    const distPrimaryRel = normalizePreviewRelPath(distEntry.previewImageUrl);
    const rustPrimaryRel = normalizePreviewRelPath(rustEntry.previewImageUrl);
    if (!isTrustedPreviewHttpsUrl(rustEntry.previewImageUrl) || rustPrimaryRel !== distPrimaryRel) {
      findings.push({
        scope: 'offline-sync',
        path: `${kindLabel}:${distEntry.id}`,
        reason: `previewImageUrl mismatch or untrusted URL (dist=${distEntry.previewImageUrl ?? 'none'}, rust=${rustEntry.previewImageUrl ?? 'none'})`,
      });
    }

    const distVariants = distEntry.previewImages ?? {};
    const rustVariants = rustEntry.previewImages ?? {};
    const distKeys = Object.keys(distVariants).sort();
    const rustKeys = Object.keys(rustVariants).sort();
    if (JSON.stringify(distKeys) !== JSON.stringify(rustKeys)) {
      findings.push({
        scope: 'offline-sync',
        path: `${kindLabel}:${distEntry.id}`,
        reason: `previewImages keys mismatch (dist=[${distKeys.join(',')}], rust=[${rustKeys.join(',')}])`,
      });
    } else {
      for (const variant of distKeys) {
        const distRel = normalizePreviewRelPath(distVariants[variant]);
        const rustRel = normalizePreviewRelPath(rustVariants[variant]);
        if (!isTrustedPreviewHttpsUrl(rustVariants[variant]) || rustRel !== distRel) {
          findings.push({
            scope: 'offline-sync',
            path: `${kindLabel}:${distEntry.id}:${variant}`,
            reason: `previewImages['${variant}'] mismatch or untrusted URL (dist=${distVariants[variant]}, rust=${rustVariants[variant]})`,
          });
        }
      }
    }
  }

  const distById = new Map((distEntries ?? []).map((entry) => [entry.id, entry]));
  for (const rustEntry of rustEntries ?? []) {
    if (!distById.has(rustEntry.id)) {
      findings.push({
        scope: 'offline-sync',
        path: `${kindLabel}:${rustEntry.id}`,
        reason: `Ghost entry '${rustEntry.id}' exists in Rust offline fallback catalog but is missing from dist`,
      });
    }
  }
}

/**
 * Checks that template-packs/dist/{catalog,mods-catalog}.json preview metadata
 * matches Rust BUNDLED_OFFLINE_{TEMPLATE,MOD}_CATALOG_JSON.
 */
export function checkOfflineCatalogSync(repoRoot) {
  const findings = [];
  const distCatalogPath = path.join(repoRoot, 'template-packs', 'dist', 'catalog.json');
  const distModsCatalogPath = path.join(repoRoot, 'template-packs', 'dist', 'mods-catalog.json');
  const rustCatalogPath = path.join(repoRoot, 'src-tauri', 'crates', 'kite-templates', 'src', 'catalog.rs');
  const rustModsCatalogPath = path.join(repoRoot, 'src-tauri', 'crates', 'kite-templates', 'src', 'mod_catalog.rs');

  for (const [label, filePath] of [
    ['dist/catalog.json', distCatalogPath],
    ['dist/mods-catalog.json', distModsCatalogPath],
    ['catalog.rs', rustCatalogPath],
    ['mod_catalog.rs', rustModsCatalogPath],
  ]) {
    if (!fs.existsSync(filePath)) {
      findings.push({
        scope: 'offline-sync',
        path: path.relative(repoRoot, filePath).replace(/\\/g, '/'),
        reason: `Required file missing for offline sync check (${label})`,
      });
    }
  }

  if (findings.length > 0) {
    return { ok: false, findings };
  }

  try {
    const distCatalog = JSON.parse(fs.readFileSync(distCatalogPath, 'utf8'));
    const distModsCatalog = JSON.parse(fs.readFileSync(distModsCatalogPath, 'utf8'));
    const rustCatalog = extractRustRawJsonConstant(
      fs.readFileSync(rustCatalogPath, 'utf8'),
      'BUNDLED_OFFLINE_TEMPLATE_CATALOG_JSON'
    );
    const rustModsCatalog = extractRustRawJsonConstant(
      fs.readFileSync(rustModsCatalogPath, 'utf8'),
      'BUNDLED_OFFLINE_MOD_CATALOG_JSON'
    );

    compareCatalogEntries({
      kindLabel: 'layout',
      distEntries: distCatalog.templates,
      rustEntries: rustCatalog.templates,
      findings,
    });
    compareCatalogEntries({
      kindLabel: 'mod',
      distEntries: distModsCatalog.mods,
      rustEntries: rustModsCatalog.mods,
      findings,
    });
  } catch (err) {
    findings.push({
      scope: 'offline-sync',
      path: 'offline-catalog',
      reason: err instanceof Error ? err.message : String(err),
    });
  }

  return {
    ok: findings.length === 0,
    findings,
  };
}
