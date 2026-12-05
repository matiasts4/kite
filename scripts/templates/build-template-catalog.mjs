import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const INJECTION_RE =
  /(?:url\s*\(|@import|expression\s*\(|javascript\s*:|vbscript\s*:|data\s*:\s*text\/html|<script|<\/|[;{}]|[\x00-\x08\x0b\x0c\x0e-\x1f])/i;

const SUPPORTED_TEMPLATE_SCHEMA_VERSIONS = new Set([1, 2]);
const SUPPORTED_MOD_SCHEMA_VERSIONS = new Set([1, 2]);
const MAX_TEMPLATE_OPTIONS = 3;
const MAX_OPTION_CHOICES = 6;
const MAX_MOD_CONFIG_FIELDS = 16;
const VALID_OPTION_KINDS = new Set(['switch', 'choice']);
const VALID_MOD_CATEGORIES = new Set(['telemetry', 'workflow', 'navigation', 'extension']);
const VALID_MOD_RUNTIMES = new Set(['declarative', 'sandboxed-sidecar', 'sandboxed-mcp']);
const VALID_MOD_SLOTS = new Set([
  'right-dock',
  'bottom-drawer',
  'sidebar',
  'status-bar',
  'sidebar.top-bar',
  'sidebar.mod-dock',
  'sidebar.footer-slot',
  'thread-row.badge',
  'workspace-row.badge',
  'agent-row.badge',
  'composer.toolbar',
  'command-palette.commands',
]);
const VALID_MOD_DATA_SLICES = new Set([
  'quotas',
  'oddSpecs',
  'tasks',
  'skills',
  'git',
  'agents',
  'asks',
  'threads',
  'ports',
  'session',
]);
const VALID_MOD_CONFIG_KINDS = new Set(['boolean', 'enum', 'number', 'string']);

function normalizeCoarseModRegion(slot) {
  switch (slot) {
    case 'right-dock':
    case 'bottom-drawer':
      return 'right-dock';
    case 'sidebar':
    case 'sidebar.top-bar':
    case 'sidebar.mod-dock':
    case 'sidebar.footer-slot':
    case 'thread-row.badge':
    case 'workspace-row.badge':
    case 'agent-row.badge':
      return 'sidebar';
    case 'status-bar':
    case 'composer.toolbar':
    case 'command-palette.commands':
      return 'status-bar';
    default:
      return 'right-dock';
  }
}

function parseArgs(argv) {
  let sourceDir = path.join(REPO_ROOT, 'template-packs', 'packs');
  let modsDir = path.join(REPO_ROOT, 'template-packs', 'mods');
  let outDir = path.join(REPO_ROOT, 'template-packs', 'dist');
  let baseUrl = '';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--source-dir' && argv[i + 1]) {
      sourceDir = path.resolve(REPO_ROOT, argv[++i]);
    } else if (arg === '--mods-dir' && argv[i + 1]) {
      modsDir = path.resolve(REPO_ROOT, argv[++i]);
    } else if (arg === '--out-dir' && argv[i + 1]) {
      outDir = path.resolve(REPO_ROOT, argv[++i]);
    } else if (arg === '--base-url' && argv[i + 1]) {
      baseUrl = argv[++i].trim().replace(/\/+$/, '');
    }
  }
  return { sourceDir, modsDir, outDir, baseUrl };
}

function assertSafeOptions(options, dirName) {
  if (options === undefined) return;
  if (!Array.isArray(options)) {
    throw new Error(`Pack '${dirName}' field 'options' must be an array.`);
  }
  if (options.length > MAX_TEMPLATE_OPTIONS) {
    throw new Error(
      `Pack '${dirName}' declares ${options.length} options; maximum allowed is ${MAX_TEMPLATE_OPTIONS}.`
    );
  }
  const seenOptionIds = new Set();
  for (const opt of options) {
    if (!opt || typeof opt !== 'object' || Array.isArray(opt)) {
      throw new Error(`Pack '${dirName}' contains an invalid option entry.`);
    }
    if (typeof opt.id !== 'string' || !SLUG_RE.test(opt.id)) {
      throw new Error(`Pack '${dirName}' option has invalid id '${opt.id}'.`);
    }
    if (seenOptionIds.has(opt.id)) {
      throw new Error(`Pack '${dirName}' contains duplicate option id '${opt.id}'.`);
    }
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
    } else {
      if (!Array.isArray(opt.choices) || opt.choices.length < 2 || opt.choices.length > MAX_OPTION_CHOICES) {
        throw new Error(
          `Pack '${dirName}' choice option '${opt.id}' must declare 2..${MAX_OPTION_CHOICES} choices.`
        );
      }
      const values = new Set();
      for (const choice of opt.choices) {
        if (!choice || typeof choice !== 'object') {
          throw new Error(`Pack '${dirName}' option '${opt.id}' contains an invalid choice.`);
        }
        if (typeof choice.value !== 'string' || !SLUG_RE.test(choice.value)) {
          throw new Error(`Pack '${dirName}' option '${opt.id}' has invalid choice value '${choice.value}'.`);
        }
        if (
          typeof choice.label !== 'string' ||
          !choice.label.trim() ||
          INJECTION_RE.test(choice.label)
        ) {
          throw new Error(`Pack '${dirName}' option '${opt.id}' choice '${choice.value}' has unsafe label.`);
        }
        values.add(choice.value);
      }
      if (typeof opt.defaultValue !== 'string' || !values.has(opt.defaultValue)) {
        throw new Error(
          `Pack '${dirName}' choice option '${opt.id}' defaultValue '${opt.defaultValue}' must match a choice.`
        );
      }
    }
  }
}

function buildCatalogWireframe(manifest) {
  const wf = { ...(manifest.preview?.wireframe ?? {}) };
  const layout = manifest.layout && typeof manifest.layout === 'object' ? manifest.layout : null;
  if (layout) {
    if (wf.sidebarPosition === undefined && layout.sidebarPosition) {
      wf.sidebarPosition = layout.sidebarPosition;
    }
    if (wf.dockPosition === undefined && layout.dockPosition) {
      wf.dockPosition = layout.dockPosition;
    }
    if (wf.stagePreset === undefined && layout.stagePreset) {
      wf.stagePreset = layout.stagePreset;
    }
    if (wf.statusBar === undefined && layout.statusBar) {
      wf.statusBar = layout.statusBar;
    }
    if (wf.sidebarVariant === undefined && layout.sidebarVariant) {
      wf.sidebarVariant = layout.sidebarVariant;
    }
    if (wf.sidebarMode === undefined && layout.sidebarMode) {
      wf.sidebarMode = layout.sidebarMode;
    }
    if (wf.stageArrangement === undefined && layout.stageArrangement) {
      wf.stageArrangement = layout.stageArrangement;
    }
    if (wf.readingMeasure === undefined && layout.readingMeasure) {
      wf.readingMeasure = layout.readingMeasure;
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
    if (
      wf.recommendedMods === undefined &&
      Array.isArray(layout.recommendedMods) &&
      layout.recommendedMods.length > 0
    ) {
      wf.recommendedMods = [...layout.recommendedMods];
    }
  }
  if (wf.surfaceStyle === undefined) {
    const surfaceStyle =
      typeof manifest.surfaceStyle === 'string'
        ? manifest.surfaceStyle
        : manifest.surfaceStyle?.chrome;
    if (surfaceStyle) {
      wf.surfaceStyle = surfaceStyle;
    }
  }
  return wf;
}

function assertSafeManifest(manifest, dirName) {
  if (!manifest || typeof manifest !== 'object') {
    throw new Error(`Pack '${dirName}' manifest must be a JSON object.`);
  }
  if (!SUPPORTED_TEMPLATE_SCHEMA_VERSIONS.has(manifest.schemaVersion)) {
    throw new Error(`Pack '${dirName}' must declare schemaVersion 1 or 2.`);
  }
  if (typeof manifest.id !== 'string' || !SLUG_RE.test(manifest.id) || manifest.id === 'default') {
    throw new Error(`Pack '${dirName}' has invalid or reserved id '${manifest.id}'.`);
  }
  if (manifest.id !== dirName) {
    throw new Error(`Pack folder '${dirName}' must match manifest id '${manifest.id}'.`);
  }
  for (const field of ['name', 'version', 'description']) {
    if (typeof manifest[field] !== 'string' || !manifest[field].trim()) {
      throw new Error(`Pack '${dirName}' missing non-empty '${field}'.`);
    }
    if (INJECTION_RE.test(manifest[field])) {
      throw new Error(`Pack '${dirName}' field '${field}' failed safety check.`);
    }
  }
  if (!manifest.preview || typeof manifest.preview.wireframe !== 'object') {
    throw new Error(`Pack '${dirName}' missing preview.wireframe object.`);
  }
  assertSafeOptions(manifest.options, dirName);
}

function assertSafeModManifest(manifest, dirName) {
  if (!manifest || typeof manifest !== 'object') {
    throw new Error(`Mod '${dirName}' manifest must be a JSON object.`);
  }
  if (!SUPPORTED_MOD_SCHEMA_VERSIONS.has(manifest.schemaVersion)) {
    throw new Error(`Mod '${dirName}' must declare schemaVersion 1 or 2.`);
  }
  if (typeof manifest.id !== 'string' || !SLUG_RE.test(manifest.id) || manifest.id === 'default') {
    throw new Error(`Mod '${dirName}' has invalid or reserved id '${manifest.id}'.`);
  }
  if (manifest.id !== dirName) {
    throw new Error(`Mod folder '${dirName}' must match manifest id '${manifest.id}'.`);
  }
  for (const field of ['name', 'version', 'description', 'author', 'minKiteVersion']) {
    if (typeof manifest[field] !== 'string' || !manifest[field].trim()) {
      throw new Error(`Mod '${dirName}' missing non-empty '${field}'.`);
    }
    if (INJECTION_RE.test(manifest[field])) {
      throw new Error(`Mod '${dirName}' field '${field}' failed safety check.`);
    }
  }
  if (!VALID_MOD_CATEGORIES.has(manifest.category)) {
    throw new Error(`Mod '${dirName}' has invalid category '${manifest.category}'.`);
  }
  if (!VALID_MOD_RUNTIMES.has(manifest.runtimeKind)) {
    throw new Error(`Mod '${dirName}' has invalid runtimeKind '${manifest.runtimeKind}'.`);
  }
  if (!Array.isArray(manifest.allowedRegions) || manifest.allowedRegions.length === 0) {
    throw new Error(`Mod '${dirName}' must declare at least 1 allowedRegion.`);
  }
  const seenRegions = new Set();
  for (const region of manifest.allowedRegions) {
    if (!VALID_MOD_SLOTS.has(region)) {
      throw new Error(`Mod '${dirName}' has invalid region '${region}'.`);
    }
    if (seenRegions.has(region)) {
      throw new Error(`Mod '${dirName}' has duplicate allowedRegion '${region}'.`);
    }
    seenRegions.add(region);
  }
  let effectiveSlots = manifest.allowedRegions;
  if (manifest.allowedSlots !== undefined) {
    if (!Array.isArray(manifest.allowedSlots) || manifest.allowedSlots.length === 0) {
      throw new Error(`Mod '${dirName}' allowedSlots must be a non-empty array.`);
    }
    const seenSlots = new Set();
    for (const slot of manifest.allowedSlots) {
      if (!VALID_MOD_SLOTS.has(slot)) {
        throw new Error(`Mod '${dirName}' has invalid allowedSlot '${slot}'.`);
      }
      if (seenSlots.has(slot)) {
        throw new Error(`Mod '${dirName}' has duplicate allowedSlot '${slot}'.`);
      }
      seenSlots.add(slot);
    }
    effectiveSlots = manifest.allowedSlots;
  }
  if (!manifest.allowedRegions.includes(manifest.defaultRegion) || !effectiveSlots.includes(manifest.defaultRegion)) {
    throw new Error(
      `Mod '${dirName}' defaultRegion '${manifest.defaultRegion}' must be in allowedRegions and allowedSlots.`
    );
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
    if (!Array.isArray(manifest.dataSlices)) {
      throw new Error(`Mod '${dirName}' dataSlices must be an array.`);
    }
    const seenSlices = new Set();
    for (const slice of manifest.dataSlices) {
      if (!VALID_MOD_DATA_SLICES.has(slice)) {
        throw new Error(`Mod '${dirName}' has invalid dataSlice '${slice}'.`);
      }
      if (seenSlices.has(slice)) {
        throw new Error(`Mod '${dirName}' has duplicate dataSlice '${slice}'.`);
      }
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
  if (manifest.runtimeKind === 'declarative') {
    if (!Array.isArray(manifest.widgets) || manifest.widgets.length === 0) {
      throw new Error(`Declarative mod '${dirName}' must declare at least 1 widget.`);
    }
  }
}

export function buildTemplateCatalog(options = {}) {
  const sourceDir = options.sourceDir ?? path.join(REPO_ROOT, 'template-packs', 'packs');
  const modsDir = options.modsDir ?? path.join(REPO_ROOT, 'template-packs', 'mods');
  const outDir = options.outDir ?? path.join(REPO_ROOT, 'template-packs', 'dist');
  const baseUrl = (options.baseUrl ?? '').trim().replace(/\/+$/, '');

  if (!fs.existsSync(sourceDir)) {
    throw new Error(`Template packs source directory not found: ${sourceDir}`);
  }

  const outPacksDir = path.join(outDir, 'packs');
  const outModsDir = path.join(outDir, 'mods');
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outPacksDir, { recursive: true });
  fs.mkdirSync(outModsDir, { recursive: true });

  const packEntries = fs
    .readdirSync(sourceDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  const templates = [];

  for (const dirName of packEntries) {
    const manifestPath = path.join(sourceDir, dirName, 'template.json');
    if (!fs.existsSync(manifestPath)) continue;

    const rawText = fs.readFileSync(manifestPath, 'utf8');
    const manifest = JSON.parse(rawText);
    assertSafeManifest(manifest, dirName);

    const canonicalJson = `${JSON.stringify(manifest, null, 2)}\n`;
    const packBytes = Buffer.from(canonicalJson, 'utf8');
    const sha256 = crypto.createHash('sha256').update(packBytes).digest('hex');

    const packFileName = `${manifest.id}.json`;
    fs.writeFileSync(path.join(outPacksDir, packFileName), packBytes);

    const downloadUrl = baseUrl ? `${baseUrl}/packs/${packFileName}` : `packs/${packFileName}`;

    templates.push({
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      description: manifest.description,
      ...(manifest.author ? { author: manifest.author } : {}),
      ...(manifest.minKiteVersion ? { minKiteVersion: manifest.minKiteVersion } : {}),
      tags: Array.isArray(manifest.tags) ? manifest.tags : [],
      packKind: 'manifest',
      downloadUrl,
      downloadSizeBytes: packBytes.length,
      sha256,
      ...(manifest.preview.previewImageUrl
        ? { previewImageUrl: manifest.preview.previewImageUrl }
        : {}),
      wireframe: buildCatalogWireframe(manifest),
      swatches: Array.isArray(manifest.preview.swatches) ? manifest.preview.swatches : [],
    });
  }

  const catalog = {
    schemaVersion: 1,
    templates,
  };

  const catalogPath = path.join(outDir, 'catalog.json');
  fs.writeFileSync(catalogPath, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8');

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

      const rawText = fs.readFileSync(modManifestPath, 'utf8');
      const manifest = JSON.parse(rawText);
      assertSafeModManifest(manifest, dirName);

      const canonicalJson = `${JSON.stringify(manifest, null, 2)}\n`;
      const modBytes = Buffer.from(canonicalJson, 'utf8');
      const sha256 = crypto.createHash('sha256').update(modBytes).digest('hex');

      const modFileName = `${manifest.id}.json`;
      fs.writeFileSync(path.join(outModsDir, modFileName), modBytes);

      const downloadUrl = baseUrl ? `${baseUrl}/mods/${modFileName}` : `mods/${modFileName}`;

      const coarseAllowedRegions = [];
      for (const slot of manifest.allowedRegions) {
        const coarse = normalizeCoarseModRegion(slot);
        if (!coarseAllowedRegions.includes(coarse)) {
          coarseAllowedRegions.push(coarse);
        }
      }
      const coarseDefaultRegion = normalizeCoarseModRegion(manifest.defaultRegion);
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
        defaultRegion: coarseDefaultRegion,
        ...(allowedSlots ? { allowedSlots } : {}),
        ...(defaultSlots ? { defaultSlots } : {}),
        dataSources: Array.isArray(manifest.dataSources) ? manifest.dataSources : [],
        ...(dataSlices ? { dataSlices } : {}),
        tags: Array.isArray(manifest.tags) ? manifest.tags : [],
        packKind: 'manifest',
        downloadUrl,
        downloadSizeBytes: modBytes.length,
        sha256,
      });
    }
  }

  const modsCatalog = {
    schemaVersion: 1,
    mods,
  };

  const modsCatalogPath = path.join(outDir, 'mods-catalog.json');
  fs.writeFileSync(modsCatalogPath, `${JSON.stringify(modsCatalog, null, 2)}\n`, 'utf8');

  return { catalogPath, modsCatalogPath, outDir, templates, mods };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const opts = parseArgs(process.argv.slice(2));
  const result = buildTemplateCatalog(opts);
  console.log(
    `[templates:build-catalog] Built ${result.templates.length} layout pack(s) -> ${path.relative(REPO_ROOT, result.catalogPath).replace(/\\/g, '/')}`
  );
  for (const t of result.templates) {
    console.log(`  - ${t.id} v${t.version} (${t.downloadSizeBytes} B, sha256:${t.sha256.slice(0, 12)}...)`);
  }
  console.log(
    `[templates:build-catalog] Built ${result.mods.length} region mod(s) -> ${path.relative(REPO_ROOT, result.modsCatalogPath).replace(/\\/g, '/')}`
  );
  for (const m of result.mods) {
    console.log(`  - ${m.id} v${m.version} (${m.downloadSizeBytes} B, sha256:${m.sha256.slice(0, 12)}...)`);
  }
}
