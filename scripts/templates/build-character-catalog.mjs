#!/usr/bin/env node
/**
 * Builds Kite's downloadable Character Packs Marketplace catalog:
 *   - Reads every pack under `template-packs/characters/<id>/`
 *   - Validates `character-pack.json`, `preview.png`, and all 42 PNG sprite strips
 *   - Packages deterministic Stored-ZIP (method 0) archives to `template-packs/dist/characters/<id>.zip`
 *   - Copies `preview.png` to `template-packs/previews/characters/<id>.png` and `template-packs/dist/previews/characters/<id>.png`
 *   - Writes `template-packs/dist/characters-catalog.json` with SHA-256 and exact byte sizes
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const RESERVED_IDS = new Set(['default', 'pack', 'prowl']);
const VALID_CATEGORIES = new Set(['pets', 'scifi', 'anime', 'monsters', 'figurines', 'fantasy']);
const CANONICAL_ARCHETYPES = [
  'coordinator',
  'alpha',
  'tracker',
  'hunter',
  'sentinel',
  'arctic',
  'watcher',
];
const CANONICAL_STATES = ['working', 'waiting', 'needs_you', 'done', 'issue', 'retired'];
const OPTIONAL_STATES = ['special'];
const CANONICAL_AURA_PHASES = ['idle', 'active', 'surge', 'alert'];
const CANONICAL_ARCHETYPE_SET = new Set(CANONICAL_ARCHETYPES);
const CANONICAL_AURA_PHASE_SET = new Set(CANONICAL_AURA_PHASES);
const AURA_PATH_RE = /^auras\/[a-z0-9][a-z0-9_-]{0,63}\.png$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function parseArgs(argv) {
  let sourceDir = path.join(REPO_ROOT, 'template-packs', 'characters');
  let previewsDir = path.join(REPO_ROOT, 'template-packs', 'previews');
  let outDir = path.join(REPO_ROOT, 'template-packs', 'dist');
  let baseUrl = '';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--source-dir' && argv[i + 1]) {
      sourceDir = path.resolve(REPO_ROOT, argv[++i]);
    } else if (arg === '--previews-dir' && argv[i + 1]) {
      previewsDir = path.resolve(REPO_ROOT, argv[++i]);
    } else if (arg === '--out-dir' && argv[i + 1]) {
      outDir = path.resolve(REPO_ROOT, argv[++i]);
    } else if (arg === '--base-url' && argv[i + 1]) {
      baseUrl = argv[++i].trim().replace(/\/+$/, '');
    }
  }
  return { sourceDir, previewsDir, outDir, baseUrl };
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

// Standard IEEE 802.3 CRC-32 table for ZIP headers
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Creates a deterministic Stored (method 0) ZIP archive compatible with kite-templates' pure-Rust unpacker.
 * PNG strips are already zlib-compressed, so method 0 gives fast zero-subprocess unpacking with near-identical size.
 */
function buildStoredZip(files) {
  const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name));
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of sorted) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const dataBuf = file.data;
    const sum = crc32(dataBuf);
    const size = dataBuf.length;

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0); // Local file header signature
    local.writeUInt16LE(20, 4); // Version needed (2.0)
    local.writeUInt16LE(0x0800, 6); // UTF-8 flag
    local.writeUInt16LE(0, 8); // Compression method 0 = stored
    local.writeUInt16LE(0, 10); // Fixed DOS time (deterministic)
    local.writeUInt16LE(0x5421, 12); // Fixed DOS date (2022-01-01)
    local.writeUInt32LE(sum, 14);
    local.writeUInt32LE(size, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    localParts.push(local, dataBuf);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0); // Central directory header signature
    central.writeUInt16LE(20, 4); // Version made by (DOS / generic)
    central.writeUInt16LE(20, 6); // Version needed
    central.writeUInt16LE(0x0800, 8); // UTF-8 flag
    central.writeUInt16LE(0, 10); // Stored
    central.writeUInt16LE(0, 12); // DOS time
    central.writeUInt16LE(0x5421, 14); // DOS date
    central.writeUInt32LE(sum, 16);
    central.writeUInt32LE(size, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30); // extra len
    central.writeUInt16LE(0, 32); // comment len
    central.writeUInt16LE(0, 34); // disk start
    central.writeUInt16LE(0, 36); // internal attrs
    central.writeUInt32LE(0, 38); // external attrs (regular file)
    central.writeUInt32LE(offset, 42); // local header offset
    nameBuf.copy(central, 46);

    centralParts.push(central);
    offset += local.length + dataBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(sorted.length, 8);
  eocd.writeUInt16LE(sorted.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function assertPng(buf, label) {
  if (!buf || buf.length < 24 || !buf.subarray(0, 8).equals(PNG_MAGIC)) {
    throw new Error(`${label} is missing valid PNG magic header.`);
  }
}

function validateAndCollectPack(packDir, dirName) {
  const manifestPath = path.join(packDir, 'character-pack.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Character pack '${dirName}' is missing character-pack.json.`);
  }
  const rawManifestBytes = fs.readFileSync(manifestPath);
  const manifest = JSON.parse(rawManifestBytes.toString('utf8'));

  if (manifest.schemaVersion !== 1) {
    throw new Error(`Character pack '${dirName}' schemaVersion must be 1.`);
  }
  if (
    typeof manifest.id !== 'string' ||
    !SLUG_RE.test(manifest.id) ||
    RESERVED_IDS.has(manifest.id)
  ) {
    throw new Error(`Character pack '${dirName}' has invalid or reserved id '${manifest.id}'.`);
  }
  if (manifest.id !== dirName) {
    throw new Error(`Character pack dir '${dirName}' does not match manifest.id '${manifest.id}'.`);
  }
  if (!VALID_CATEGORIES.has(manifest.category)) {
    throw new Error(`Character pack '${dirName}' has unsupported category '${manifest.category}'.`);
  }

  const zipFiles = [{ name: 'character-pack.json', data: rawManifestBytes }];

  const collectSprite = (arch, st, rel) => {
    if (typeof rel !== 'string' || !/^sprites\/[a-z0-9_-]+\.png$/.test(rel)) {
      throw new Error(
        `Character pack '${dirName}' has invalid sprite path '${rel}' for ${arch}/${st}.`,
      );
    }
    const abs = path.join(packDir, rel);
    if (!fs.existsSync(abs)) {
      throw new Error(`Character pack '${dirName}' is missing sprite file '${rel}'.`);
    }
    const pngBytes = fs.readFileSync(abs);
    assertPng(pngBytes, `${dirName}/${rel}`);
    zipFiles.push({ name: rel, data: pngBytes });
  };

  for (const arch of CANONICAL_ARCHETYPES) {
    if (!manifest.archetypes?.[arch]?.label || !manifest.archetypes?.[arch]?.subtitle) {
      throw new Error(`Character pack '${dirName}' is missing archetype metadata for '${arch}'.`);
    }
    const statesObj = manifest.sprites?.[arch];
    if (!statesObj || typeof statesObj !== 'object') {
      throw new Error(`Character pack '${dirName}' is missing sprites map for '${arch}'.`);
    }
    for (const st of CANONICAL_STATES) {
      collectSprite(arch, st, statesObj[st]);
    }
    for (const st of OPTIONAL_STATES) {
      if (statesObj[st] !== undefined) {
        collectSprite(arch, st, statesObj[st]);
      }
    }
  }

  const assertOptionalIntRange = (field, value, min, max) => {
    if (value === undefined) return;
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new Error(
        `Character pack '${dirName}' has invalid ${field} (${value}); expected integer in ${min}..=${max}.`,
      );
    }
  };
  assertOptionalIntRange('auraWidth', manifest.auraWidth, 48, 128);
  assertOptionalIntRange('auraHeight', manifest.auraHeight, 48, 128);
  assertOptionalIntRange('auraFrames', manifest.auraFrames, 1, 16);
  assertOptionalIntRange('auraFps', manifest.auraFps, 1, 24);

  if (manifest.auras !== undefined) {
    if (!manifest.auras || typeof manifest.auras !== 'object' || Array.isArray(manifest.auras)) {
      throw new Error(`Character pack '${dirName}' has invalid auras map (expected object).`);
    }
    const seenAuraPaths = new Set();
    for (const [arch, phasesObj] of Object.entries(manifest.auras)) {
      if (!CANONICAL_ARCHETYPE_SET.has(arch)) {
        throw new Error(
          `Character pack '${dirName}' auras contains unknown archetype '${arch}'.`,
        );
      }
      if (!phasesObj || typeof phasesObj !== 'object' || Array.isArray(phasesObj)) {
        throw new Error(
          `Character pack '${dirName}' auras.${arch} must be an object of aura phases.`,
        );
      }
      for (const [phase, layerSpec] of Object.entries(phasesObj)) {
        if (!CANONICAL_AURA_PHASE_SET.has(phase)) {
          throw new Error(
            `Character pack '${dirName}' auras.${arch} contains unknown phase '${phase}'.`,
          );
        }
        if (!layerSpec || typeof layerSpec !== 'object' || Array.isArray(layerSpec)) {
          throw new Error(
            `Character pack '${dirName}' auras.${arch}.${phase} must be an object.`,
          );
        }
        if (layerSpec.back === undefined && layerSpec.front === undefined) {
          throw new Error(
            `Character pack '${dirName}' auras.${arch}.${phase} must specify at least one of 'back' or 'front'.`,
          );
        }
        if (
          layerSpec.accent !== undefined &&
          (typeof layerSpec.accent !== 'string' || !HEX_COLOR_RE.test(layerSpec.accent))
        ) {
          throw new Error(
            `Character pack '${dirName}' auras.${arch}.${phase}.accent ('${layerSpec.accent}') must be a #rrggbb hex color.`,
          );
        }
        for (const layerKey of ['back', 'front']) {
          const rel = layerSpec[layerKey];
          if (rel === undefined) continue;
          if (typeof rel !== 'string' || !AURA_PATH_RE.test(rel)) {
            throw new Error(
              `Character pack '${dirName}' has invalid aura path '${rel}' for ${arch}/${phase}.${layerKey}.`,
            );
          }
          const abs = path.join(packDir, rel);
          if (!fs.existsSync(abs)) {
            throw new Error(`Character pack '${dirName}' is missing aura file '${rel}'.`);
          }
          const pngBytes = fs.readFileSync(abs);
          assertPng(pngBytes, `${dirName}/${rel}`);
          if (!seenAuraPaths.has(rel)) {
            seenAuraPaths.add(rel);
            zipFiles.push({ name: rel, data: pngBytes });
          }
        }
      }
    }
  }

  const previewRel = manifest.preview?.previewImage;
  if (typeof previewRel !== 'string' || !/^[a-z0-9_-]+\.(png|webp)$/.test(previewRel)) {
    throw new Error(`Character pack '${dirName}' has invalid previewImage '${previewRel}'.`);
  }
  const previewAbs = path.join(packDir, previewRel);
  if (!fs.existsSync(previewAbs)) {
    throw new Error(`Character pack '${dirName}' is missing preview image '${previewRel}'.`);
  }
  const previewBytes = fs.readFileSync(previewAbs);
  if (previewRel.endsWith('.png')) {
    assertPng(previewBytes, `${dirName}/${previewRel}`);
  }
  zipFiles.push({ name: previewRel, data: previewBytes });

  return { manifest, zipFiles, previewBytes, previewExt: path.extname(previewRel) };
}

export function buildCharacterCatalog(options = {}) {
  const {
    sourceDir = path.join(REPO_ROOT, 'template-packs', 'characters'),
    previewsDir = path.join(REPO_ROOT, 'template-packs', 'previews'),
    outDir = path.join(REPO_ROOT, 'template-packs', 'dist'),
    baseUrl = '',
  } = options;

  if (!fs.existsSync(sourceDir)) {
    console.log(`[build-character-catalog] No source directory at ${sourceDir}; writing empty catalog.`);
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(
      path.join(outDir, 'characters-catalog.json'),
      JSON.stringify({ schemaVersion: 1, characters: [] }, null, 2) + '\n',
    );
    return { entries: [] };
  }

  const outCharsDir = path.join(outDir, 'characters');
  const outPreviewsDir = path.join(outDir, 'previews', 'characters');
  const srcPreviewsDir = path.join(previewsDir, 'characters');
  fs.mkdirSync(outCharsDir, { recursive: true });
  fs.mkdirSync(outPreviewsDir, { recursive: true });
  fs.mkdirSync(srcPreviewsDir, { recursive: true });

  const dirNames = fs
    .readdirSync(sourceDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  const entries = [];
  for (const dirName of dirNames) {
    const packDir = path.join(sourceDir, dirName);
    const { manifest, zipFiles, previewBytes, previewExt } = validateAndCollectPack(packDir, dirName);

    const zipBuf = buildStoredZip(zipFiles);
    const zipFilename = `${manifest.id}.zip`;
    fs.writeFileSync(path.join(outCharsDir, zipFilename), zipBuf);
    const zipSha256 = sha256Hex(zipBuf);

    const previewFilename = `${manifest.id}${previewExt}`;
    fs.writeFileSync(path.join(srcPreviewsDir, previewFilename), previewBytes);
    fs.writeFileSync(path.join(outPreviewsDir, previewFilename), previewBytes);
    const previewSha256 = sha256Hex(previewBytes);

    const relDownload = `characters/${zipFilename}`;
    const relPreview = `previews/characters/${previewFilename}`;
    entries.push({
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      description: manifest.description,
      author: manifest.author,
      minKiteVersion: manifest.minKiteVersion,
      category: manifest.category,
      tags: manifest.tags ?? [],
      frameWidth: manifest.frameWidth,
      frameHeight: manifest.frameHeight,
      frames: manifest.frames,
      fps: manifest.fps,
      ...(manifest.specialFrames != null ? { specialFrames: manifest.specialFrames } : {}),
      ...(manifest.specialFps != null ? { specialFps: manifest.specialFps } : {}),
      archetypes: manifest.archetypes,
      swatches: manifest.preview?.swatches ?? [],
      downloadUrl: baseUrl ? `${baseUrl}/${relDownload}` : relDownload,
      downloadSizeBytes: zipBuf.length,
      sha256: zipSha256,
      previewImageUrl: baseUrl ? `${baseUrl}/${relPreview}` : relPreview,
      previewImageSha256: previewSha256,
    });
  }

  const catalogPayload = {
    schemaVersion: 1,
    characters: entries,
  };
  const catalogPath = path.join(outDir, 'characters-catalog.json');
  fs.writeFileSync(catalogPath, JSON.stringify(catalogPayload, null, 2) + '\n');

  console.log(
    `[build-character-catalog] Built ${entries.length} character pack(s) -> ${path.relative(REPO_ROOT, catalogPath)}`,
  );
  for (const e of entries) {
    console.log(
      `  • ${e.id.padEnd(18)} ${e.frameWidth}x${e.frameHeight}x${e.frames}f  zip=${(e.downloadSizeBytes / 1024).toFixed(1)} KB  sha=${e.sha256.slice(0, 12)}`,
    );
  }
  return { entries, catalogPath };
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isDirectRun) {
  buildCharacterCatalog(parseArgs(process.argv.slice(2)));
}
