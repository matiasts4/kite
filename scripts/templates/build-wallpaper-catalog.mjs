#!/usr/bin/env node
/**
 * Builds Kite's downloadable Wallpaper Packs Marketplace catalog:
 *   - Reads every pack under `template-packs/wallpapers/<id>/`
 *   - Validates `wallpaper.json`, `wallpaper.{jpg,jpeg,png,webp}`, and `preview.{jpg,jpeg,png,webp}` magic bytes
 *   - Packages deterministic Stored-ZIP (method 0) archives to `template-packs/dist/wallpapers/<id>.zip`
 *   - Copies `preview.<ext>` to `template-packs/previews/wallpapers/<id>.<ext>` and `template-packs/dist/previews/wallpapers/<id>.<ext>`
 *   - Writes `template-packs/dist/wallpapers-catalog.json` with SHA-256 and exact byte sizes
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const IMAGE_NAME_RE = /^wallpaper\.(jpg|jpeg|png|webp)$/;
const PREVIEW_NAME_RE = /^preview\.(jpg|jpeg|png|webp)$/;

const RESERVED_IDS = new Set(['theme-default', 'none', 'custom-image']);
const VALID_CATEGORIES = new Set(['atmospheric', 'nature', 'cosmos', 'light', 'pack']);
const VALID_TONES = new Set(['dark', 'light']);
const ALLOWED_MANIFEST_FIELDS = new Set([
  'schemaVersion',
  'id',
  'name',
  'version',
  'description',
  'author',
  'minKiteVersion',
  'category',
  'tone',
  'tags',
  'image',
  'previewImage',
  'width',
  'height',
  'previewGradient',
  'swatches',
]);

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
const RIFF_MAGIC = Buffer.from('RIFF', 'ascii');
const WEBP_MAGIC = Buffer.from('WEBP', 'ascii');

function parseArgs(argv) {
  let sourceDir = path.join(REPO_ROOT, 'template-packs', 'wallpapers');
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
 * JPEG/PNG/WebP assets are already compressed, so method 0 gives fast zero-subprocess unpacking with minimal overhead.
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

function assertImageMagic(buf, filename, label) {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') {
    if (!buf || buf.length < 16 || !buf.subarray(0, 3).equals(JPEG_MAGIC)) {
      throw new Error(`${label} is missing valid JPEG magic header.`);
    }
    return;
  }
  if (ext === '.png') {
    if (!buf || buf.length < 24 || !buf.subarray(0, 8).equals(PNG_MAGIC)) {
      throw new Error(`${label} is missing valid PNG magic header.`);
    }
    return;
  }
  if (ext === '.webp') {
    if (
      !buf ||
      buf.length < 16 ||
      !buf.subarray(0, 4).equals(RIFF_MAGIC) ||
      !buf.subarray(8, 12).equals(WEBP_MAGIC)
    ) {
      throw new Error(`${label} is missing valid WebP magic header.`);
    }
    return;
  }
  throw new Error(`${label} has unsupported image extension '${ext}'.`);
}

function validateAndCollectPack(packDir, dirName) {
  const manifestPath = path.join(packDir, 'wallpaper.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Wallpaper pack '${dirName}' is missing wallpaper.json.`);
  }
  const rawManifestBytes = fs.readFileSync(manifestPath);
  const manifest = JSON.parse(rawManifestBytes.toString('utf8'));

  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error(`Wallpaper pack '${dirName}' manifest must be a JSON object.`);
  }
  for (const key of Object.keys(manifest)) {
    if (!ALLOWED_MANIFEST_FIELDS.has(key)) {
      throw new Error(`Wallpaper pack '${dirName}' has unknown manifest field '${key}'.`);
    }
  }
  if (manifest.schemaVersion !== 1) {
    throw new Error(`Wallpaper pack '${dirName}' schemaVersion must be 1.`);
  }
  if (
    typeof manifest.id !== 'string' ||
    !SLUG_RE.test(manifest.id) ||
    RESERVED_IDS.has(manifest.id)
  ) {
    throw new Error(`Wallpaper pack '${dirName}' has invalid or reserved id '${manifest.id}'.`);
  }
  if (manifest.id !== dirName) {
    throw new Error(`Wallpaper pack dir '${dirName}' does not match manifest.id '${manifest.id}'.`);
  }
  for (const field of ['name', 'description', 'author', 'previewGradient']) {
    if (typeof manifest[field] !== 'string' || manifest[field].trim().length === 0) {
      throw new Error(`Wallpaper pack '${dirName}' is missing non-empty '${field}'.`);
    }
  }
  if (typeof manifest.version !== 'string' || !SEMVER_RE.test(manifest.version)) {
    throw new Error(`Wallpaper pack '${dirName}' has invalid semver version '${manifest.version}'.`);
  }
  if (typeof manifest.minKiteVersion !== 'string' || !SEMVER_RE.test(manifest.minKiteVersion)) {
    throw new Error(
      `Wallpaper pack '${dirName}' has invalid semver minKiteVersion '${manifest.minKiteVersion}'.`,
    );
  }
  if (!VALID_CATEGORIES.has(manifest.category)) {
    throw new Error(`Wallpaper pack '${dirName}' has unsupported category '${manifest.category}'.`);
  }
  if (!VALID_TONES.has(manifest.tone)) {
    throw new Error(`Wallpaper pack '${dirName}' has unsupported tone '${manifest.tone}'.`);
  }
  if (
    !Array.isArray(manifest.tags) ||
    manifest.tags.length > 8 ||
    manifest.tags.some((t) => typeof t !== 'string' || t.trim().length === 0)
  ) {
    throw new Error(`Wallpaper pack '${dirName}' has invalid tags array.`);
  }
  if (
    !Array.isArray(manifest.swatches) ||
    manifest.swatches.length === 0 ||
    manifest.swatches.length > 8 ||
    manifest.swatches.some((s) => typeof s !== 'string' || !HEX_COLOR_RE.test(s))
  ) {
    throw new Error(`Wallpaper pack '${dirName}' has invalid swatches array.`);
  }
  if (
    !Number.isInteger(manifest.width) ||
    manifest.width < 64 ||
    manifest.width > 16384 ||
    !Number.isInteger(manifest.height) ||
    manifest.height < 64 ||
    manifest.height > 16384
  ) {
    throw new Error(
      `Wallpaper pack '${dirName}' has invalid dimensions ${manifest.width}x${manifest.height}.`,
    );
  }

  const imageRel = manifest.image;
  if (typeof imageRel !== 'string' || !IMAGE_NAME_RE.test(imageRel)) {
    throw new Error(`Wallpaper pack '${dirName}' has invalid image '${imageRel}'.`);
  }
  const imageAbs = path.join(packDir, imageRel);
  if (!fs.existsSync(imageAbs)) {
    throw new Error(`Wallpaper pack '${dirName}' is missing image file '${imageRel}'.`);
  }
  const imageBytes = fs.readFileSync(imageAbs);
  assertImageMagic(imageBytes, imageRel, `${dirName}/${imageRel}`);

  const previewRel = manifest.previewImage;
  if (typeof previewRel !== 'string' || !PREVIEW_NAME_RE.test(previewRel)) {
    throw new Error(`Wallpaper pack '${dirName}' has invalid previewImage '${previewRel}'.`);
  }
  const previewAbs = path.join(packDir, previewRel);
  if (!fs.existsSync(previewAbs)) {
    throw new Error(`Wallpaper pack '${dirName}' is missing preview image '${previewRel}'.`);
  }
  const previewBytes = fs.readFileSync(previewAbs);
  assertImageMagic(previewBytes, previewRel, `${dirName}/${previewRel}`);

  const zipFiles = [
    { name: 'wallpaper.json', data: rawManifestBytes },
    { name: imageRel, data: imageBytes },
    { name: previewRel, data: previewBytes },
  ];

  return {
    manifest,
    zipFiles,
    previewBytes,
    previewExt: path.extname(previewRel).toLowerCase(),
  };
}

export function buildWallpaperCatalog(options = {}) {
  const {
    sourceDir = path.join(REPO_ROOT, 'template-packs', 'wallpapers'),
    previewsDir = path.join(REPO_ROOT, 'template-packs', 'previews'),
    outDir = path.join(REPO_ROOT, 'template-packs', 'dist'),
    baseUrl = '',
  } = options;

  if (!fs.existsSync(sourceDir)) {
    console.log(
      `[build-wallpaper-catalog] No source directory at ${sourceDir}; writing empty catalog.`,
    );
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(
      path.join(outDir, 'wallpapers-catalog.json'),
      JSON.stringify({ schemaVersion: 1, wallpapers: [] }, null, 2) + '\n',
    );
    return { entries: [] };
  }

  const outWallpapersDir = path.join(outDir, 'wallpapers');
  const outPreviewsDir = path.join(outDir, 'previews', 'wallpapers');
  const srcPreviewsDir = path.join(previewsDir, 'wallpapers');
  fs.mkdirSync(outWallpapersDir, { recursive: true });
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
    const { manifest, zipFiles, previewBytes, previewExt } = validateAndCollectPack(
      packDir,
      dirName,
    );

    const zipBuf = buildStoredZip(zipFiles);
    const zipFilename = `${manifest.id}.zip`;
    fs.writeFileSync(path.join(outWallpapersDir, zipFilename), zipBuf);
    const zipSha256 = sha256Hex(zipBuf);

    const previewFilename = `${manifest.id}${previewExt}`;
    fs.writeFileSync(path.join(srcPreviewsDir, previewFilename), previewBytes);
    fs.writeFileSync(path.join(outPreviewsDir, previewFilename), previewBytes);
    const previewSha256 = sha256Hex(previewBytes);

    const relDownload = `wallpapers/${zipFilename}`;
    const relPreview = `previews/wallpapers/${previewFilename}`;
    entries.push({
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      description: manifest.description,
      author: manifest.author,
      minKiteVersion: manifest.minKiteVersion,
      category: manifest.category,
      tone: manifest.tone,
      tags: manifest.tags ?? [],
      image: manifest.image,
      width: manifest.width,
      height: manifest.height,
      previewGradient: manifest.previewGradient,
      swatches: manifest.swatches ?? [],
      downloadUrl: baseUrl ? `${baseUrl}/${relDownload}` : relDownload,
      downloadSizeBytes: zipBuf.length,
      sha256: zipSha256,
      previewImageUrl: baseUrl ? `${baseUrl}/${relPreview}` : relPreview,
      previewImageSha256: previewSha256,
    });
  }

  const catalogPayload = {
    schemaVersion: 1,
    wallpapers: entries,
  };
  const catalogPath = path.join(outDir, 'wallpapers-catalog.json');
  fs.writeFileSync(catalogPath, JSON.stringify(catalogPayload, null, 2) + '\n');

  console.log(
    `[build-wallpaper-catalog] Built ${entries.length} wallpaper pack(s) -> ${path.relative(REPO_ROOT, catalogPath)}`,
  );
  for (const e of entries) {
    console.log(
      `  • ${e.id.padEnd(22)} ${String(e.width).padStart(4)}x${String(e.height).padEnd(4)}  zip=${(e.downloadSizeBytes / 1024).toFixed(1).padStart(5)} KB  sha=${e.sha256.slice(0, 12)}`,
    );
  }
  return { entries, catalogPath };
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isDirectRun) {
  buildWallpaperCatalog(parseArgs(process.argv.slice(2)));
}
