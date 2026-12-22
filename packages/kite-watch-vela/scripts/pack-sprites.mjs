/**
 * Pure-Node Pack sprite packer for Xiaomi Watch S4 (M2425W1, 466x466).
 *
 * Decodes each 48px-tall horizontal spritesheet (`384x48` or `576x48`),
 * extracts clean Frame 0 (`48x48`), upscales 3x nearest-neighbor to crisp
 * square `144x144` pixel-art PNGs (preventing Vela LVGL spritesheet stretching
 * and center-crop artifacts), copies the optional compact Argos badge, and
 * generates `src/lib/spriteManifest.js`.
 *
 * Zero external dependencies and zero child processes; uses only `node:fs`,
 * `node:path`, `node:url`, and `node:zlib`.
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PACKAGE_ROOT = path.resolve(__dirname, "..");
export const DEFAULT_SOURCE_SPRITES_DIR = path.resolve(
  PACKAGE_ROOT,
  "../../public/assets/pixelfx/chars"
);
export const DEFAULT_ARGOS_BADGE_SOURCE = path.resolve(
  PACKAGE_ROOT,
  "assets-src/argos-badge.png"
);
export const DEFAULT_TARGET_SPRITES_DIR = path.resolve(
  PACKAGE_ROOT,
  "src/common/sprites"
);
export const DEFAULT_MANIFEST_OUTPUT = path.resolve(
  PACKAGE_ROOT,
  "src/lib/spriteManifest.js"
);

export const MAX_TOTAL_ASSET_BYTES = 220 * 1024; // 220 KB hard budget
export const MAX_ARGOS_BADGE_BYTES = 25 * 1024; // 25 KB hard budget
export const SPRITE_FRAME_SCALE = 3; // 48x48 -> 144x144 crisp nearest-neighbor pixel art

export const CANONICAL_FIGURES = [
  "argos",
  "alpha",
  "tracker",
  "hunter",
  "sentinel",
  "scout",
  "watcher",
  "coordinator",
];

export const CANONICAL_LIVE_STATES = [
  "working",
  "waiting",
  "needs_you",
  "done",
  "issue",
  "retired",
  "special",
];

export const FIGURE_TO_FILE_PREFIX = {
  argos: "coordinator",
  alpha: "alpha",
  tracker: "tracker",
  hunter: "hunter",
  sentinel: "sentinel",
  scout: "arctic",
  watcher: "watcher",
  coordinator: "coordinator",
};

export const EXPECTED_BASE_SPRITE_COUNT = 49;

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Decodes an 8-bit RGBA non-interlaced PNG into `{ width, height, data }`.
 */
export function decodeRgbaPng(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error("Invalid PNG signature");
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatChunks = [];

  let offset = 8;
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) break;

    if (type === "IHDR") {
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8];
      colorType = buf[dataStart + 9];
      interlace = buf[dataStart + 12];
    } else if (type === "IDAT") {
      idatChunks.push(buf.subarray(dataStart, dataEnd));
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }

  if (width <= 0 || height <= 0 || bitDepth !== 8 || colorType !== 6 || interlace !== 0) {
    throw new Error(
      `Unsupported PNG format (${width}x${height} bd=${bitDepth} ct=${colorType} il=${interlace})`
    );
  }

  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const bpp = 4;
  const stride = width * bpp;
  const expectedLen = (stride + 1) * height;
  if (raw.length < expectedLen) {
    throw new Error(`Truncated PNG IDAT: expected ${expectedLen}, got ${raw.length}`);
  }

  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[rowIn + x];
      const a = x >= bpp ? pixels[rowOut + x - bpp] : 0;
      const b = y > 0 ? pixels[rowOut - stride + x] : 0;
      const c = x >= bpp && y > 0 ? pixels[rowOut - stride + x - bpp] : 0;
      let recon;
      if (filter === 0) recon = val;
      else if (filter === 1) recon = (val + a) & 0xff;
      else if (filter === 2) recon = (val + b) & 0xff;
      else if (filter === 3) recon = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) recon = (val + paethPredictor(a, b, c)) & 0xff;
      else throw new Error(`Unknown PNG filter type ${filter}`);
      pixels[rowOut + x] = recon;
    }
  }

  return { width, height, data: pixels };
}

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

/**
 * Encodes an 8-bit RGBA pixel buffer into a valid compressed PNG buffer.
 */
export function encodeRgbaPng(width, height, pixels) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filter
  ihdr[12] = 0; // no interlace

  const stride = width * 4;
  const scanlines = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    scanlines[y * (stride + 1)] = 0; // filter None (best for flat nearest-neighbor pixel art)
    pixels.copy(scanlines, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(scanlines, { level: 9 });

  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", idat),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Extracts square Frame 0 (`height x height`) from a horizontal spritesheet PNG,
 * centers the visible character horizontally within the square frame, and scales
 * nearest-neighbor by `scale` for razor-sharp display on 466x466 Watch S4 AMOLED.
 */
export function extractSingleFramePng(sheetBuf, scale = SPRITE_FRAME_SCALE) {
  const { width, height, data } = decodeRgbaPng(sheetBuf);
  const frameW = width >= height ? height : width;
  const frameH = height;

  // Measure horizontal non-transparent bounds in Frame 0 to center cleanly.
  let minX = frameW;
  let maxX = -1;
  for (let y = 0; y < frameH; y++) {
    for (let x = 0; x < frameW; x++) {
      const alpha = data[(y * width + x) * 4 + 3];
      if (alpha > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
  }

  let shiftX = 0;
  if (maxX >= minX) {
    const contentW = maxX - minX + 1;
    const desiredLeft = Math.floor((frameW - contentW) / 2);
    shiftX = desiredLeft - minX;
  }

  const outW = frameW * scale;
  const outH = frameH * scale;
  const outPixels = Buffer.alloc(outW * outH * 4);

  for (let y = 0; y < frameH; y++) {
    for (let x = 0; x < frameW; x++) {
      const dstX = x + shiftX;
      if (dstX < 0 || dstX >= frameW) continue;
      const srcIdx = (y * width + x) * 4;
      const r = data[srcIdx];
      const g = data[srcIdx + 1];
      const b = data[srcIdx + 2];
      const a = data[srcIdx + 3];
      if (a === 0) continue;

      for (let sy = 0; sy < scale; sy++) {
        const oy = y * scale + sy;
        for (let sx = 0; sx < scale; sx++) {
          const ox = dstX * scale + sx;
          const dstIdx = (oy * outW + ox) * 4;
          outPixels[dstIdx] = r;
          outPixels[dstIdx + 1] = g;
          outPixels[dstIdx + 2] = b;
          outPixels[dstIdx + 3] = a;
        }
      }
    }
  }

  return encodeRgbaPng(outW, outH, outPixels);
}

/**
 * Generates deterministic ESM source for `src/lib/spriteManifest.js`.
 */
export function buildSpriteManifestSource(availableFiles, hasArgosBadge) {
  const fileSet = new Set(availableFiles);
  const matrix = {};

  for (const figureId of CANONICAL_FIGURES) {
    const prefix = FIGURE_TO_FILE_PREFIX[figureId];
    matrix[figureId] = {};
    for (const liveState of CANONICAL_LIVE_STATES) {
      const filename = `${prefix}-${liveState}.png`;
      if (!fileSet.has(filename)) {
        throw new Error(
          `Missing packed sprite "${filename}" for figure="${figureId}" state="${liveState}"`
        );
      }
      matrix[figureId][liveState] = `/common/sprites/${filename}`;
    }
  }

  const badgePath = hasArgosBadge ? "/common/sprites/argos-badge.png" : null;
  const fallbackSprite = "/common/sprites/alpha-waiting.png";

  return [
    "// AUTO-GENERATED by scripts/pack-sprites.mjs — do not edit manually.",
    "",
    `export const CANONICAL_FIGURES = ${JSON.stringify(CANONICAL_FIGURES)};`,
    "",
    `export const CANONICAL_LIVE_STATES = ${JSON.stringify(CANONICAL_LIVE_STATES)};`,
    "",
    `export const ARGOS_BADGE_PATH = ${JSON.stringify(badgePath)};`,
    "",
    `export const FALLBACK_SPRITE_PATH = ${JSON.stringify(fallbackSprite)};`,
    "",
    `export const SPRITE_MANIFEST = ${JSON.stringify(matrix, null, 2)};`,
    "",
    "/**",
    " * Resolves a canonical Pack sprite path for `(figureId, liveState)`.",
    " * Falls back deterministically to `alpha` and `waiting` when unknown.",
    " */",
    "export function lookupSpritePath(figureId, liveState) {",
    "  const normFig = typeof figureId === 'string' ? figureId.toLowerCase().trim() : '';",
    "  const normState = typeof liveState === 'string' ? liveState.toLowerCase().trim() : '';",
    "  const figKey = SPRITE_MANIFEST[normFig] ? normFig : 'alpha';",
    "  const states = SPRITE_MANIFEST[figKey];",
    "  return states[normState] || states.waiting || FALLBACK_SPRITE_PATH;",
    "}",
    "",
  ].join("\n");
}

/**
 * Crops and scales all 49 Pack sprites into crisp single-frame square PNGs,
 * writes `manifestOutput`, and enforces asset budgets.
 */
export function packSprites(options = {}) {
  const sourceDir = options.sourceDir || DEFAULT_SOURCE_SPRITES_DIR;
  const argosBadgeSource = options.argosBadgeSource || DEFAULT_ARGOS_BADGE_SOURCE;
  const targetDir = options.targetDir || DEFAULT_TARGET_SPRITES_DIR;
  const manifestOutput = options.manifestOutput || DEFAULT_MANIFEST_OUTPUT;
  const maxTotalBytes = options.maxTotalBytes ?? MAX_TOTAL_ASSET_BYTES;
  const scale = options.scale ?? SPRITE_FRAME_SCALE;

  if (!fs.existsSync(sourceDir)) {
    throw new Error(`Source sprite directory not found: ${sourceDir}`);
  }

  const pngFiles = fs
    .readdirSync(sourceDir)
    .filter((name) => name.toLowerCase().endsWith(".png"))
    .sort();

  if (pngFiles.length !== EXPECTED_BASE_SPRITE_COUNT) {
    throw new Error(
      `Expected ${EXPECTED_BASE_SPRITE_COUNT} base sprites in ${sourceDir}, found ${pngFiles.length}`
    );
  }

  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(targetDir, { recursive: true });
  fs.mkdirSync(path.dirname(manifestOutput), { recursive: true });

  let totalBytes = 0;
  const copiedFiles = [];

  for (const filename of pngFiles) {
    const srcPath = path.join(sourceDir, filename);
    const dstPath = path.join(targetDir, filename);
    const rawBuf = fs.readFileSync(srcPath);
    const outBuf = extractSingleFramePng(rawBuf, scale);
    fs.writeFileSync(dstPath, outBuf);
    totalBytes += outBuf.length;
    copiedFiles.push(filename);
  }

  let hasArgosBadge = false;
  let argosBadgeBytes = 0;
  if (fs.existsSync(argosBadgeSource)) {
    const badgeBuf = fs.readFileSync(argosBadgeSource);
    if (badgeBuf.length > MAX_ARGOS_BADGE_BYTES) {
      throw new Error(
        `Argos badge exceeds ${MAX_ARGOS_BADGE_BYTES} bytes (${badgeBuf.length} bytes): ${argosBadgeSource}`
      );
    }
    const dstBadge = path.join(targetDir, "argos-badge.png");
    fs.writeFileSync(dstBadge, badgeBuf);
    totalBytes += badgeBuf.length;
    argosBadgeBytes = badgeBuf.length;
    copiedFiles.push("argos-badge.png");
    hasArgosBadge = true;
  }

  if (totalBytes > maxTotalBytes) {
    throw new Error(
      `Packed sprite assets exceed ${maxTotalBytes} bytes budget: ${totalBytes} bytes`
    );
  }

  const manifestSource = buildSpriteManifestSource(copiedFiles, hasArgosBadge);
  fs.writeFileSync(manifestOutput, manifestSource, "utf8");

  return {
    baseSpriteCount: pngFiles.length,
    spriteCount: copiedFiles.length,
    hasArgosBadge,
    argosBadgeBytes,
    totalBytes,
    maxTotalBytes,
    targetDir,
    manifestOutput,
    framePixels: 48 * scale,
  };
}

const isCliEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isCliEntry) {
  const result = packSprites();
  console.log(
    `[pack-sprites] Packed ${result.spriteCount} single-frame ${result.framePixels}x${result.framePixels} sprites ` +
      `(${result.baseSpriteCount} base${result.hasArgosBadge ? " + argos-badge.png" : ""}), ` +
      `${result.totalBytes} bytes (budget: ${result.maxTotalBytes} bytes).`
  );
}
