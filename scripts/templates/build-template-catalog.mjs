import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertDistinctLayoutCatalog, assertPreviewCoverage } from './layout-quality-checks.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const INJECTION_RE =
  /(?:url\s*\(|@import|expression\s*\(|javascript\s*:|vbscript\s*:|data\s*:\s*text\/html|<script|<\/|[;{}]|[\x00-\x08\x0b\x0c\x0e-\x1f])/i;

const SUPPORTED_TEMPLATE_SCHEMA_VERSIONS = new Set([1, 2, 3]);
const SUPPORTED_MOD_SCHEMA_VERSIONS = new Set([1, 2, 3]);
const SURFACE_TREE_MAX_DEPTH = 5;
const SURFACE_TREE_MAX_NODES = 24;
const SURFACE_TREE_NODE_ID_RE = /^[a-z0-9][a-z0-9-]{0,48}$/;
const SURFACE_TREE_BUILTIN_TARGETS = new Set([
  'workspace',
  'files',
  'diffs',
  'browser',
  'show',
  'agents',
  'tasks',
  'terminal',
  'quotas',
  'skills',
  'odd-tracker',
  'project-roadmap',
]);
const SURFACE_TREE_PREFIXES = ['band:', 'mod:', 'plugin-sidecar:', 'plugin-mcp:'];
const MAX_TEMPLATE_OPTIONS = 3;
const MAX_OPTION_CHOICES = 6;
const MAX_MOD_CONFIG_FIELDS = 16;
const VALID_OPTION_KINDS = new Set(['switch', 'choice']);
const VALID_MOD_CATEGORIES = new Set(['telemetry', 'workflow', 'navigation', 'extension']);
const VALID_MOD_RUNTIMES = new Set(['declarative', 'sandboxed-sidecar', 'sandboxed-mcp']);
const VALID_MOD_SLOTS = new Set([
  'right-dock', 'bottom-drawer', 'sidebar', 'status-bar',
  'sidebar.top-bar', 'sidebar.mod-dock', 'sidebar.footer-slot',
  'thread-row.badge', 'workspace-row.badge', 'agent-row.badge',
  'composer.toolbar', 'command-palette.commands', 'titlebar.pill',
]);
const VALID_MOD_DATA_SLICES = new Set([
  'quotas', 'oddSpecs', 'tasks', 'skills', 'git', 'agents', 'asks', 'threads', 'ports', 'session',
  'mcp', 'context',
]);
const VALID_MOD_CONFIG_KINDS = new Set(['boolean', 'enum', 'number', 'string']);
const ALLOWED_PREVIEW_VARIANTS = ['default', 'thread', 'code', 'right-dock', 'sidebar', 'status-bar', 'composer', 'titlebar', 'context'];
const PREVIEW_EXTS = ['.webp', '.png'];
const BUILTIN_LAYOUT_IDS = ['default'];
const BUILTIN_MOD_IDS = ['show', 'odd-tracker', 'project-roadmap', 'quotas', 'skills'];

function normalizeCoarseModRegion(slot) {
  if (slot === 'right-dock' || slot === 'bottom-drawer') return 'right-dock';
  if (
    slot === 'sidebar' || slot === 'sidebar.top-bar' || slot === 'sidebar.mod-dock' ||
    slot === 'sidebar.footer-slot' || slot === 'thread-row.badge' ||
    slot === 'workspace-row.badge' || slot === 'agent-row.badge'
  ) {
    return 'sidebar';
  }
  if (slot === 'status-bar' || slot === 'composer.toolbar' || slot === 'command-palette.commands' || slot === 'titlebar.pill') {
    return 'status-bar';
  }
  return 'right-dock';
}

function parseArgs(argv) {
  let sourceDir = path.join(REPO_ROOT, 'template-packs', 'packs');
  let modsDir = path.join(REPO_ROOT, 'template-packs', 'mods');
  let previewsDir = path.join(REPO_ROOT, 'template-packs', 'previews');
  let outDir = path.join(REPO_ROOT, 'template-packs', 'dist');
  let baseUrl = '';
  let strictPreviews = false;
  let syncRust = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--source-dir' && argv[i + 1]) {
      sourceDir = path.resolve(REPO_ROOT, argv[++i]);
    } else if (arg === '--mods-dir' && argv[i + 1]) {
      modsDir = path.resolve(REPO_ROOT, argv[++i]);
    } else if (arg === '--previews-dir' && argv[i + 1]) {
      previewsDir = path.resolve(REPO_ROOT, argv[++i]);
    } else if (arg === '--no-previews') {
      previewsDir = null;
    } else if (arg === '--strict-previews') {
      strictPreviews = true;
    } else if (arg === '--sync-rust') {
      syncRust = true;
    } else if (arg === '--out-dir' && argv[i + 1]) {
      outDir = path.resolve(REPO_ROOT, argv[++i]);
    } else if (arg === '--base-url' && argv[i + 1]) {
      baseUrl = argv[++i].trim().replace(/\/+$/, '');
    }
  }
  return { sourceDir, modsDir, previewsDir, outDir, baseUrl, strictPreviews, syncRust };
}

function sha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function findVariantPreviewFile(kindDir, id, variant) {
  const stem = variant === 'default' ? id : `${id}--${variant}`;
  for (const ext of PREVIEW_EXTS) {
    const fileName = `${stem}${ext}`;
    const fullPath = path.join(kindDir, fileName);
    if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
      return { fileName, fullPath };
    }
  }
  return null;
}

function discoverAndCopyPreviews(previewsDir, outPreviewsDir, kindPlural, id, baseUrl) {
  if (!previewsDir) return null;
  const kindSrcDir = path.join(previewsDir, kindPlural);
  if (!fs.existsSync(kindSrcDir)) return null;

  const previewImages = {};
  const variantSha256 = {};
  const copiedFiles = [];
  let primaryUrl = null;
  let primarySha256 = null;

  for (const variant of ALLOWED_PREVIEW_VARIANTS) {
    const found = findVariantPreviewFile(kindSrcDir, id, variant);
    if (!found) continue;

    const destDir = path.join(outPreviewsDir, kindPlural);
    fs.mkdirSync(destDir, { recursive: true });
    const bytes = fs.readFileSync(found.fullPath);
    fs.writeFileSync(path.join(destDir, found.fileName), bytes);

    const digest = sha256Hex(bytes);
    const relUrl = `previews/${kindPlural}/${found.fileName}`;
    const resolvedUrl = baseUrl ? `${baseUrl}/${relUrl}` : relUrl;
    previewImages[variant] = resolvedUrl;
    variantSha256[variant] = digest;
    copiedFiles.push({ variant, fileName: found.fileName, bytes: bytes.length });

    if (variant === 'default' || primaryUrl === null) {
      primaryUrl = resolvedUrl;
      primarySha256 = digest;
    }
  }

  if (copiedFiles.length === 0) return null;
  return {
    previewImageUrl: primaryUrl,
    previewImages,
    previewImageSha256: primarySha256,
    variantSha256,
    copiedFiles,
  };
}

function isValidSurfaceTarget(surface) {
  if (typeof surface !== 'string') return false;
  if (SURFACE_TREE_BUILTIN_TARGETS.has(surface)) return true;
  for (const prefix of SURFACE_TREE_PREFIXES) {
    if (surface.startsWith(prefix)) {
      return SLUG_RE.test(surface.slice(prefix.length));
    }
  }
  return false;
}

export function assertValidSurfaceTree(root, label = 'layout.surfaceTree') {
  const seenIds = new Set();
  let nodeCount = 0;
  let workspaceCount = 0;

  function visit(node, nodeLabel, depth) {
    if (depth > SURFACE_TREE_MAX_DEPTH) {
      throw new Error(`${nodeLabel} exceeds maximum depth of ${SURFACE_TREE_MAX_DEPTH}.`);
    }
    nodeCount += 1;
    if (nodeCount > SURFACE_TREE_MAX_NODES) {
      throw new Error(`${nodeLabel} exceeds maximum of ${SURFACE_TREE_MAX_NODES} nodes.`);
    }
    if (!node || typeof node !== 'object' || Array.isArray(node)) {
      throw new Error(`${nodeLabel} must be an object.`);
    }
    if (typeof node.id !== 'string' || !SURFACE_TREE_NODE_ID_RE.test(node.id)) {
      throw new Error(`${nodeLabel}.id '${node.id}' must match ^[a-z0-9][a-z0-9-]{0,48}$.`);
    }
    if (seenIds.has(node.id)) {
      throw new Error(`${label} contains duplicate node id '${node.id}'.`);
    }
    seenIds.add(node.id);

    if (node.kind === 'row' || node.kind === 'column') {
      if (!Array.isArray(node.children) || node.children.length === 0) {
        throw new Error(`${nodeLabel}.children must be a non-empty array.`);
      }
      node.children.forEach((child, idx) => visit(child, `${nodeLabel}.children[${idx}]`, depth + 1));
      return;
    }

    if (node.kind === 'stack') {
      if (!Array.isArray(node.children) || node.children.length === 0) {
        throw new Error(`${nodeLabel}.children must be a non-empty array.`);
      }
      if (typeof node.activeId !== 'string' || !SURFACE_TREE_NODE_ID_RE.test(node.activeId)) {
        throw new Error(`${nodeLabel}.activeId must be a valid node id.`);
      }
      node.children.forEach((child, idx) => visit(child, `${nodeLabel}.children[${idx}]`, depth + 1));
      if (!node.children.some((c) => c && c.id === node.activeId)) {
        throw new Error(`${nodeLabel}.activeId '${node.activeId}' must match a direct child id.`);
      }
      return;
    }

    if (node.kind === 'surface') {
      if (!isValidSurfaceTarget(node.surface)) {
        throw new Error(`${nodeLabel}.surface '${node.surface}' is not an allowlisted target.`);
      }
      if (node.surface === 'workspace') {
        workspaceCount += 1;
      }
      return;
    }

    throw new Error(`${nodeLabel}.kind '${node.kind}' must be row, column, stack, or surface.`);
  }

  visit(root, label, 1);
  if (workspaceCount !== 1) {
    throw new Error(`${label} must contain exactly one 'workspace' surface (found ${workspaceCount}).`);
  }
}

function assertSafeOptions(options, dirName) {
  if (options === undefined) return;
  if (!Array.isArray(options)) throw new Error(`Pack '${dirName}' field 'options' must be an array.`);
  if (options.length > MAX_TEMPLATE_OPTIONS) {
    throw new Error(`Pack '${dirName}' declares ${options.length} options; maximum allowed is ${MAX_TEMPLATE_OPTIONS}.`);
  }
  const seenOptionIds = new Set();
  for (const opt of options) {
    if (!opt || typeof opt !== 'object' || Array.isArray(opt)) {
      throw new Error(`Pack '${dirName}' contains an invalid option entry.`);
    }
    if (typeof opt.id !== 'string' || !SLUG_RE.test(opt.id)) {
      throw new Error(`Pack '${dirName}' option has invalid id '${opt.id}'.`);
    }
    if (seenOptionIds.has(opt.id)) throw new Error(`Pack '${dirName}' contains duplicate option id '${opt.id}'.`);
    seenOptionIds.add(opt.id);
    if (typeof opt.label !== 'string' || !opt.label.trim() || INJECTION_RE.test(opt.label)) {
      throw new Error(`Pack '${dirName}' option '${opt.id}' has missing or unsafe label.`);
    }
    if (!VALID_OPTION_KINDS.has(opt.kind)) {
      throw new Error(`Pack '${dirName}' option '${opt.id}' has invalid kind '${opt.kind}'.`);
    }
    if (opt.kind === 'switch') {
      if (typeof opt.defaultValue !== 'boolean') {
        throw new Error(`Pack '${dirName}' switch option '${opt.id}' must have boolean defaultValue.`);
      }
      if (opt.truePatch?.surfaceTree !== undefined) {
        assertValidSurfaceTree(opt.truePatch.surfaceTree, `Pack '${dirName}' option '${opt.id}'.truePatch.surfaceTree`);
      }
      if (opt.falsePatch?.surfaceTree !== undefined) {
        assertValidSurfaceTree(opt.falsePatch.surfaceTree, `Pack '${dirName}' option '${opt.id}'.falsePatch.surfaceTree`);
      }
      continue;
    }
    if (!Array.isArray(opt.choices) || opt.choices.length < 2 || opt.choices.length > MAX_OPTION_CHOICES) {
      throw new Error(`Pack '${dirName}' choice option '${opt.id}' must declare 2..${MAX_OPTION_CHOICES} choices.`);
    }
    const values = new Set();
    for (const choice of opt.choices) {
      if (!choice || typeof choice !== 'object') {
        throw new Error(`Pack '${dirName}' option '${opt.id}' contains an invalid choice.`);
      }
      if (typeof choice.value !== 'string' || !SLUG_RE.test(choice.value)) {
        throw new Error(`Pack '${dirName}' option '${opt.id}' has invalid choice value '${choice.value}'.`);
      }
      if (typeof choice.label !== 'string' || !choice.label.trim() || INJECTION_RE.test(choice.label)) {
        throw new Error(`Pack '${dirName}' option '${opt.id}' choice '${choice.value}' has unsafe label.`);
      }
      if (choice.patch?.surfaceTree !== undefined) {
        assertValidSurfaceTree(
          choice.patch.surfaceTree,
          `Pack '${dirName}' option '${opt.id}' choice '${choice.value}'.patch.surfaceTree`
        );
      }
      values.add(choice.value);
    }
    if (typeof opt.defaultValue !== 'string' || !values.has(opt.defaultValue)) {
      throw new Error(`Pack '${dirName}' choice option '${opt.id}' defaultValue '${opt.defaultValue}' must match a choice.`);
    }
  }
}

function buildCatalogWireframe(manifest) {
  const wf = { ...(manifest.preview?.wireframe ?? {}) };
  const layout = manifest.layout && typeof manifest.layout === 'object' ? manifest.layout : null;
  if (layout) {
    const copyKeys = [
      'sidebarPosition', 'dockPosition', 'stagePreset', 'statusBar',
      'sidebarVariant', 'sidebarMode', 'stageArrangement', 'readingMeasure',
    ];
    for (const key of copyKeys) {
      if (wf[key] === undefined && layout[key]) wf[key] = layout[key];
    }
    if (wf.sideDockSplit === undefined && typeof layout.sideDockSplit === 'boolean') {
      wf.sideDockSplit = layout.sideDockSplit;
    }
    if (wf.bottomDrawerVisibility === undefined && layout.bottomDrawer?.visibility) {
      wf.bottomDrawerVisibility = layout.bottomDrawer.visibility;
    }
    if (wf.dockRatioPct === undefined && typeof layout.proportions?.dockRatioPct === 'number') {
      wf.dockRatioPct = layout.proportions.dockRatioPct;
    }
    if (wf.recommendedMods === undefined && Array.isArray(layout.recommendedMods) && layout.recommendedMods.length > 0) {
      wf.recommendedMods = [...layout.recommendedMods];
    }
    if (layout.shellComposition && typeof layout.shellComposition === 'object') {
      if (wf.topBand === undefined && layout.shellComposition.topBand) {
        wf.topBand = layout.shellComposition.topBand;
      }
      if (wf.bottomBand === undefined && layout.shellComposition.bottomBand) {
        wf.bottomBand = layout.shellComposition.bottomBand;
      }
      if (wf.workspaceCompanion === undefined && layout.shellComposition.workspaceCompanion) {
        wf.workspaceCompanion = layout.shellComposition.workspaceCompanion;
      }
      if (wf.frameWorkspace === undefined && typeof layout.shellComposition.frameWorkspace === 'boolean') {
        wf.frameWorkspace = layout.shellComposition.frameWorkspace;
      }
    }
  }
  if (wf.surfaceStyle === undefined) {
    const surfaceStyle = typeof manifest.surfaceStyle === 'string'
      ? manifest.surfaceStyle
      : manifest.surfaceStyle?.chrome;
    if (surfaceStyle) wf.surfaceStyle = surfaceStyle;
  }
  return wf;
}

function assertSafeManifest(manifest, dirName) {
  if (!manifest || typeof manifest !== 'object') throw new Error(`Pack '${dirName}' manifest must be a JSON object.`);
  if (!SUPPORTED_TEMPLATE_SCHEMA_VERSIONS.has(manifest.schemaVersion)) {
    throw new Error(`Pack '${dirName}' must declare schemaVersion 1, 2, or 3.`);
  }
  if (typeof manifest.id !== 'string' || !SLUG_RE.test(manifest.id) || manifest.id === 'default') {
    throw new Error(`Pack '${dirName}' has invalid or reserved id '${manifest.id}'.`);
  }
  if (manifest.id !== dirName) throw new Error(`Pack folder '${dirName}' must match manifest id '${manifest.id}'.`);
  for (const field of ['name', 'version', 'description']) {
    if (typeof manifest[field] !== 'string' || !manifest[field].trim()) {
      throw new Error(`Pack '${dirName}' missing non-empty '${field}'.`);
    }
    if (INJECTION_RE.test(manifest[field])) throw new Error(`Pack '${dirName}' field '${field}' failed safety check.`);
  }
  if (!manifest.preview || typeof manifest.preview.wireframe !== 'object') {
    throw new Error(`Pack '${dirName}' missing preview.wireframe object.`);
  }
  if (manifest.themeDefaults && typeof manifest.themeDefaults === 'object') {
    for (const legacyKey of ['translucent', 'opacity', 'blur', 'contrast']) {
      if (legacyKey in manifest.themeDefaults) {
        throw new Error(
          `Pack '${dirName}' themeDefaults uses deprecated key '${legacyKey}'; use 'surfaceTranslucent', 'surfaceOpacity', 'surfaceBlur', and 'surfaceContrast'.`
        );
      }
    }
  }
  if (manifest.layout?.surfaceTree !== undefined) {
    assertValidSurfaceTree(manifest.layout.surfaceTree, `Pack '${dirName}' layout.surfaceTree`);
  }
  assertSafeOptions(manifest.options, dirName);
}

function assertSafeModManifest(manifest, dirName) {
  if (!manifest || typeof manifest !== 'object') throw new Error(`Mod '${dirName}' manifest must be a JSON object.`);
  if (!SUPPORTED_MOD_SCHEMA_VERSIONS.has(manifest.schemaVersion)) {
    throw new Error(`Mod '${dirName}' must declare schemaVersion 1, 2, or 3.`);
  }
  if (typeof manifest.id !== 'string' || !SLUG_RE.test(manifest.id) || manifest.id === 'default') {
    throw new Error(`Mod '${dirName}' has invalid or reserved id '${manifest.id}'.`);
  }
  if (manifest.id !== dirName) throw new Error(`Mod folder '${dirName}' must match manifest id '${manifest.id}'.`);
  for (const field of ['name', 'version', 'description', 'author', 'minKiteVersion']) {
    if (typeof manifest[field] !== 'string' || !manifest[field].trim()) {
      throw new Error(`Mod '${dirName}' missing non-empty '${field}'.`);
    }
    if (INJECTION_RE.test(manifest[field])) throw new Error(`Mod '${dirName}' field '${field}' failed safety check.`);
  }
  if (!VALID_MOD_CATEGORIES.has(manifest.category)) throw new Error(`Mod '${dirName}' has invalid category '${manifest.category}'.`);
  if (!VALID_MOD_RUNTIMES.has(manifest.runtimeKind)) throw new Error(`Mod '${dirName}' has invalid runtimeKind '${manifest.runtimeKind}'.`);
  if (!Array.isArray(manifest.allowedRegions) || manifest.allowedRegions.length === 0) {
    throw new Error(`Mod '${dirName}' must declare at least 1 allowedRegion.`);
  }
  const seenRegions = new Set();
  for (const region of manifest.allowedRegions) {
    if (!VALID_MOD_SLOTS.has(region)) throw new Error(`Mod '${dirName}' has invalid region '${region}'.`);
    if (seenRegions.has(region)) throw new Error(`Mod '${dirName}' has duplicate allowedRegion '${region}'.`);
    seenRegions.add(region);
  }
  let effectiveSlots = manifest.allowedRegions;
  if (manifest.allowedSlots !== undefined) {
    if (!Array.isArray(manifest.allowedSlots) || manifest.allowedSlots.length === 0) {
      throw new Error(`Mod '${dirName}' allowedSlots must be a non-empty array.`);
    }
    const seenSlots = new Set();
    for (const slot of manifest.allowedSlots) {
      if (!VALID_MOD_SLOTS.has(slot)) throw new Error(`Mod '${dirName}' has invalid allowedSlot '${slot}'.`);
      if (seenSlots.has(slot)) throw new Error(`Mod '${dirName}' has duplicate allowedSlot '${slot}'.`);
      seenSlots.add(slot);
    }
    effectiveSlots = manifest.allowedSlots;
  }
  if (!manifest.allowedRegions.includes(manifest.defaultRegion) || !effectiveSlots.includes(manifest.defaultRegion)) {
    throw new Error(`Mod '${dirName}' defaultRegion '${manifest.defaultRegion}' must be in allowedRegions and allowedSlots.`);
  }
  if (manifest.defaultSlots !== undefined) {
    if (!Array.isArray(manifest.defaultSlots) || manifest.defaultSlots.length === 0) {
      throw new Error(`Mod '${dirName}' defaultSlots must be a non-empty array.`);
    }
    for (const slot of manifest.defaultSlots) {
      if (!VALID_MOD_SLOTS.has(slot) || !effectiveSlots.includes(slot)) {
        throw new Error(`Mod '${dirName}' defaultSlot '${slot}' must be listed in allowedSlots.`);
      }
    }
  }
  if (manifest.dataSlices !== undefined) {
    if (!Array.isArray(manifest.dataSlices)) throw new Error(`Mod '${dirName}' dataSlices must be an array.`);
    const seenSlices = new Set();
    for (const slice of manifest.dataSlices) {
      if (!VALID_MOD_DATA_SLICES.has(slice)) throw new Error(`Mod '${dirName}' has invalid dataSlice '${slice}'.`);
      if (seenSlices.has(slice)) throw new Error(`Mod '${dirName}' has duplicate dataSlice '${slice}'.`);
      seenSlices.add(slice);
    }
  }
  if (manifest.configSchema !== undefined) {
    if (!Array.isArray(manifest.configSchema) || manifest.configSchema.length > MAX_MOD_CONFIG_FIELDS) {
      throw new Error(`Mod '${dirName}' configSchema must be an array of <= ${MAX_MOD_CONFIG_FIELDS} items.`);
    }
    const seenKeys = new Set();
    for (const field of manifest.configSchema) {
      if (!field || typeof field !== 'object' || Array.isArray(field)) {
        throw new Error(`Mod '${dirName}' configSchema contains invalid entry.`);
      }
      if (typeof field.key !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/.test(field.key) || seenKeys.has(field.key)) {
        throw new Error(`Mod '${dirName}' configSchema has invalid or duplicate key '${field.key}'.`);
      }
      seenKeys.add(field.key);
      if (!VALID_MOD_CONFIG_KINDS.has(field.kind)) {
        throw new Error(`Mod '${dirName}' configSchema '${field.key}' has invalid kind '${field.kind}'.`);
      }
    }
  }
  if (manifest.runtimeKind === 'declarative' && (!Array.isArray(manifest.widgets) || manifest.widgets.length === 0)) {
    throw new Error(`Declarative mod '${dirName}' must declare at least 1 widget.`);
  }
}

export function buildTemplateCatalog(options = {}) {
  const sourceDir = options.sourceDir ?? path.join(REPO_ROOT, 'template-packs', 'packs');
  const modsDir = options.modsDir ?? path.join(REPO_ROOT, 'template-packs', 'mods');
  const previewsDir =
    options.previewsDir === undefined ? path.join(REPO_ROOT, 'template-packs', 'previews') : options.previewsDir;
  const outDir = options.outDir ?? path.join(REPO_ROOT, 'template-packs', 'dist');
  const baseUrl = (options.baseUrl ?? '').trim().replace(/\/+$/, '');

  if (!fs.existsSync(sourceDir)) {
    throw new Error(`Template packs source directory not found: ${sourceDir}`);
  }

  const outPacksDir = path.join(outDir, 'packs');
  const outModsDir = path.join(outDir, 'mods');
  const outPreviewsDir = path.join(outDir, 'previews');
  // Clean only layout/mod directories owned by this packager so sibling pillars
  // (characters/, wallpapers/, and their catalogs/previews) are preserved.
  fs.rmSync(outPacksDir, { recursive: true, force: true });
  fs.rmSync(outModsDir, { recursive: true, force: true });
  fs.rmSync(path.join(outPreviewsDir, 'layouts'), { recursive: true, force: true });
  fs.rmSync(path.join(outPreviewsDir, 'mods'), { recursive: true, force: true });
  fs.mkdirSync(outPacksDir, { recursive: true });
  fs.mkdirSync(outModsDir, { recursive: true });

  const packagedPreviews = { layouts: {}, mods: {} };

  for (const builtinId of BUILTIN_LAYOUT_IDS) {
    const previewMeta = discoverAndCopyPreviews(previewsDir, outPreviewsDir, 'layouts', builtinId, baseUrl);
    if (previewMeta) packagedPreviews.layouts[builtinId] = previewMeta;
  }

  const packEntries = fs
    .readdirSync(sourceDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  const templates = [];
  const loadedManifests = [];
  for (const dirName of packEntries) {
    const manifestPath = path.join(sourceDir, dirName, 'template.json');
    if (!fs.existsSync(manifestPath)) continue;

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assertSafeManifest(manifest, dirName);
    loadedManifests.push(manifest);

    const previewMeta = discoverAndCopyPreviews(previewsDir, outPreviewsDir, 'layouts', manifest.id, baseUrl);
    if (previewMeta) packagedPreviews.layouts[manifest.id] = previewMeta;

    const resolvedPreviewUrl = previewMeta?.previewImageUrl ?? manifest.preview.previewImageUrl;
    const packagedManifest = previewMeta
      ? {
          ...manifest,
          preview: {
            ...manifest.preview,
            ...(resolvedPreviewUrl ? { previewImageUrl: resolvedPreviewUrl } : {}),
            previewImages: previewMeta.previewImages,
            previewImageSha256: previewMeta.previewImageSha256,
          },
        }
      : manifest;

    const packBytes = Buffer.from(`${JSON.stringify(packagedManifest, null, 2)}\n`, 'utf8');
    const sha256 = sha256Hex(packBytes);
    const packFileName = `${manifest.id}.json`;
    fs.writeFileSync(path.join(outPacksDir, packFileName), packBytes);

    templates.push({
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      description: manifest.description,
      ...(manifest.author ? { author: manifest.author } : {}),
      ...(manifest.minKiteVersion ? { minKiteVersion: manifest.minKiteVersion } : {}),
      tags: Array.isArray(manifest.tags) ? manifest.tags : [],
      packKind: 'manifest',
      downloadUrl: baseUrl ? `${baseUrl}/packs/${packFileName}` : `packs/${packFileName}`,
      downloadSizeBytes: packBytes.length,
      sha256,
      ...(resolvedPreviewUrl ? { previewImageUrl: resolvedPreviewUrl } : {}),
      ...(previewMeta ? { previewImages: previewMeta.previewImages, previewImageSha256: previewMeta.previewImageSha256 } : {}),
      wireframe: buildCatalogWireframe(manifest),
      swatches: Array.isArray(manifest.preview.swatches) ? manifest.preview.swatches : [],
    });
  }

  assertDistinctLayoutCatalog(loadedManifests);

  const catalogPath = path.join(outDir, 'catalog.json');
  fs.writeFileSync(catalogPath, `${JSON.stringify({ schemaVersion: 1, templates }, null, 2)}\n`, 'utf8');

  for (const builtinModId of BUILTIN_MOD_IDS) {
    const previewMeta = discoverAndCopyPreviews(previewsDir, outPreviewsDir, 'mods', builtinModId, baseUrl);
    if (previewMeta) packagedPreviews.mods[builtinModId] = previewMeta;
  }

  const mods = [];
  if (fs.existsSync(modsDir)) {
    const modEntries = fs
      .readdirSync(modsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();

    for (const dirName of modEntries) {
      const modManifestPath = path.join(modsDir, dirName, 'mod.json');
      if (!fs.existsSync(modManifestPath)) continue;

      const manifest = JSON.parse(fs.readFileSync(modManifestPath, 'utf8'));
      assertSafeModManifest(manifest, dirName);

      const previewMeta = discoverAndCopyPreviews(previewsDir, outPreviewsDir, 'mods', manifest.id, baseUrl);
      if (previewMeta) packagedPreviews.mods[manifest.id] = previewMeta;

      const resolvedPreviewUrl = previewMeta?.previewImageUrl ?? manifest.previewImageUrl;
      const packagedManifest = previewMeta
        ? {
            ...manifest,
            ...(resolvedPreviewUrl ? { previewImageUrl: resolvedPreviewUrl } : {}),
            previewImages: previewMeta.previewImages,
            previewImageSha256: previewMeta.previewImageSha256,
          }
        : manifest;

      const modBytes = Buffer.from(`${JSON.stringify(packagedManifest, null, 2)}\n`, 'utf8');
      const sha256 = sha256Hex(modBytes);
      const modFileName = `${manifest.id}.json`;
      fs.writeFileSync(path.join(outModsDir, modFileName), modBytes);

      const coarseAllowedRegions = [];
      for (const slot of manifest.allowedRegions) {
        const coarse = normalizeCoarseModRegion(slot);
        if (!coarseAllowedRegions.includes(coarse)) coarseAllowedRegions.push(coarse);
      }
      const allowedSlots =
        Array.isArray(manifest.allowedSlots) && manifest.allowedSlots.length > 0
          ? [...manifest.allowedSlots]
          : manifest.allowedRegions.some((r) => !['right-dock', 'sidebar', 'status-bar'].includes(r))
            ? [...manifest.allowedRegions]
            : undefined;
      const defaultSlots =
        Array.isArray(manifest.defaultSlots) && manifest.defaultSlots.length > 0
          ? [...manifest.defaultSlots]
          : undefined;
      const dataSlices =
        Array.isArray(manifest.dataSlices) && manifest.dataSlices.length > 0
          ? [...manifest.dataSlices]
          : undefined;

      mods.push({
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        description: manifest.description,
        author: manifest.author,
        minKiteVersion: manifest.minKiteVersion,
        category: manifest.category,
        runtimeKind: manifest.runtimeKind,
        iconName: manifest.iconName,
        allowedRegions: coarseAllowedRegions,
        defaultRegion: normalizeCoarseModRegion(manifest.defaultRegion),
        ...(allowedSlots ? { allowedSlots } : {}),
        ...(defaultSlots ? { defaultSlots } : {}),
        dataSources: Array.isArray(manifest.dataSources) ? manifest.dataSources : [],
        ...(dataSlices ? { dataSlices } : {}),
        tags: Array.isArray(manifest.tags) ? manifest.tags : [],
        packKind: 'manifest',
        downloadUrl: baseUrl ? `${baseUrl}/mods/${modFileName}` : `mods/${modFileName}`,
        downloadSizeBytes: modBytes.length,
        sha256,
        ...(resolvedPreviewUrl ? { previewImageUrl: resolvedPreviewUrl } : {}),
        ...(previewMeta ? { previewImages: previewMeta.previewImages, previewImageSha256: previewMeta.previewImageSha256 } : {}),
      });
    }
  }

  const modsCatalogPath = path.join(outDir, 'mods-catalog.json');
  fs.writeFileSync(modsCatalogPath, `${JSON.stringify({ schemaVersion: 1, mods }, null, 2)}\n`, 'utf8');

  if (previewsDir && options.requirePreviewCoverage !== false && fs.existsSync(previewsDir)) {
    assertPreviewCoverage({
      templates,
      mods,
      packagedPreviews,
      builtinLayoutIds: BUILTIN_LAYOUT_IDS,
      builtinModIds: BUILTIN_MOD_IDS,
      strictPreviews: Boolean(options.strictPreviews),
    });
  }

  if (options.syncRust) {
    syncRustOfflineCatalogs({
      repoRoot: REPO_ROOT,
      templates,
      mods,
      cdnBaseUrl: baseUrl && baseUrl.startsWith('https://') ? baseUrl : 'https://templates.kitecode.dev/v1',
    });
  }

  return { catalogPath, modsCatalogPath, outDir, templates, mods, previews: packagedPreviews };
}

function absolutizeCdnUrl(raw, cdnBaseUrl) {
  if (typeof raw !== 'string' || !raw.trim()) return raw;
  if (/^https?:\/\//i.test(raw)) return raw;
  return `${cdnBaseUrl.replace(/\/+$/, '')}/${raw.replace(/^\/+/, '')}`;
}

function withAbsoluteCdnUrls(entries, cdnBaseUrl) {
  return entries.map((entry) => {
    const clone = { ...entry };
    if (clone.downloadUrl) clone.downloadUrl = absolutizeCdnUrl(clone.downloadUrl, cdnBaseUrl);
    if (clone.previewImageUrl) clone.previewImageUrl = absolutizeCdnUrl(clone.previewImageUrl, cdnBaseUrl);
    if (clone.previewImages && typeof clone.previewImages === 'object') {
      const nextImages = {};
      for (const [variant, url] of Object.entries(clone.previewImages)) {
        nextImages[variant] = absolutizeCdnUrl(url, cdnBaseUrl);
      }
      clone.previewImages = nextImages;
    }
    return clone;
  });
}

function replaceRustRawJsonConst(filePath, constName, payloadObject) {
  const source = fs.readFileSync(filePath, 'utf8');
  const re = new RegExp(`(const\\s+${constName}\\s*:\\s*&str\\s*=\\s*r)(#+)"([\\s\\S]*?)"\\2(\\s*;)`);
  const match = source.match(re);
  if (!match) {
    throw new Error(`Could not locate raw JSON constant '${constName}' in ${filePath}`);
  }
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const jsonText = JSON.stringify(payloadObject, null, 2).replace(/\r?\n/g, eol);
  const hashes = match[2];
  const updated = source.replace(re, () => `${match[1]}${hashes}"${jsonText}"${hashes}${match[4]}`);
  fs.writeFileSync(filePath, updated, 'utf8');
}

export function syncRustOfflineCatalogs({
  repoRoot = REPO_ROOT,
  templates,
  mods,
  cdnBaseUrl = 'https://templates.kitecode.dev/v1',
}) {
  const rustCatalogPath = path.join(repoRoot, 'src-tauri', 'crates', 'kite-templates', 'src', 'catalog.rs');
  const rustModsCatalogPath = path.join(repoRoot, 'src-tauri', 'crates', 'kite-templates', 'src', 'mod_catalog.rs');
  replaceRustRawJsonConst(rustCatalogPath, 'BUNDLED_OFFLINE_TEMPLATE_CATALOG_JSON', {
    schemaVersion: 1,
    templates: withAbsoluteCdnUrls(templates, cdnBaseUrl),
  });
  replaceRustRawJsonConst(rustModsCatalogPath, 'BUNDLED_OFFLINE_MOD_CATALOG_JSON', {
    schemaVersion: 1,
    mods: withAbsoluteCdnUrls(mods, cdnBaseUrl),
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const opts = parseArgs(process.argv.slice(2));
  const result = buildTemplateCatalog(opts);
  const layoutPreviewCount = Object.values(result.previews.layouts).reduce((n, p) => n + p.copiedFiles.length, 0);
  const modPreviewCount = Object.values(result.previews.mods).reduce((n, p) => n + p.copiedFiles.length, 0);
  console.log(
    `[templates:build-catalog] Built ${result.templates.length} layout pack(s) -> ${path.relative(REPO_ROOT, result.catalogPath).replace(/\\/g, '/')}`
  );
  for (const t of result.templates) {
    const pCount = t.previewImages ? Object.keys(t.previewImages).length : 0;
    console.log(`  - ${t.id} v${t.version} (${t.downloadSizeBytes} B, sha256:${t.sha256.slice(0, 12)}..., previews:${pCount})`);
  }
  console.log(
    `[templates:build-catalog] Built ${result.mods.length} region mod(s) -> ${path.relative(REPO_ROOT, result.modsCatalogPath).replace(/\\/g, '/')}`
  );
  for (const m of result.mods) {
    const pCount = m.previewImages ? Object.keys(m.previewImages).length : 0;
    console.log(`  - ${m.id} v${m.version} (${m.downloadSizeBytes} B, sha256:${m.sha256.slice(0, 12)}..., previews:${pCount})`);
  }
  console.log(`[templates:build-catalog] Packaged ${layoutPreviewCount} layout preview(s) and ${modPreviewCount} mod preview(s) into dist/previews/.`);
}
