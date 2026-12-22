/**
 * Pure-Node Xiaomi Vela `.rpk` (ZIP) builder for Xiaomi Watch S4 (M2425W1).
 *
 * Uses only built-in Node modules (`node:fs`, `node:path`, `node:zlib`,
 * `node:crypto`, `node:url`) with zero child processes and deterministic
 * archive entry ordering and timestamps.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { PACKAGE_ROOT, packSprites } from "./pack-sprites.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const HARD_RPK_CEILING_BYTES = 512000; // 500 KB (512,000 bytes)
export const REQUIRED_DESIGN_WIDTH = 466;
export const REQUIRED_MIN_PLATFORM_VERSION = 1000;
export const REQUIRED_DEVICE_TYPE = "watch";
export const REQUIRED_FEATURE = "system.interconnect";
export const REQUIRED_PAGES = [
  "pages/index",
  "pages/chat",
  "pages/approvals",
  "pages/voice",
  "pages/smoke",
];

// Deterministic DOS timestamp: 2026-01-01 00:00:00
const DOS_MOD_TIME = 0x0000;
const DOS_MOD_DATE = 0x5c21;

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

/**
 * Standard IEEE 802.3 CRC-32 checksum.
 */
export function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc = CRC32_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Creates a standard PKZIP archive buffer from sorted `{ name, data }` entries.
 * Uses STORE (method 0) when already-compressed payloads do not shrink under DEFLATE.
 */
export function buildZipArchive(entries) {
  const sorted = [...entries].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  );

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of sorted) {
    const entryName = entry.name.replace(/\\/g, "/").replace(/^\/+/, "");
    const nameBuf = Buffer.from(entryName, "utf8");
    const rawData = Buffer.isBuffer(entry.data)
      ? entry.data
      : Buffer.from(entry.data);
    const checksum = crc32(rawData);
    const deflated = zlib.deflateRawSync(rawData, { level: 9 });

    const useDeflate = deflated.length < rawData.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? deflated : rawData;

    // Local file header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // Signature
    localHeader.writeUInt16LE(20, 4); // Version needed (2.0)
    localHeader.writeUInt16LE(0, 6); // General purpose flags
    localHeader.writeUInt16LE(method, 8); // Compression method
    localHeader.writeUInt16LE(DOS_MOD_TIME, 10);
    localHeader.writeUInt16LE(DOS_MOD_DATE, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // Extra field length

    localParts.push(localHeader, nameBuf, payload);

    // Central directory header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // Signature
    centralHeader.writeUInt16LE(20, 4); // Version made by
    centralHeader.writeUInt16LE(20, 6); // Version needed
    centralHeader.writeUInt16LE(0, 8); // Flags
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(DOS_MOD_TIME, 12);
    centralHeader.writeUInt16LE(DOS_MOD_DATE, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // Extra length
    centralHeader.writeUInt16LE(0, 32); // Comment length
    centralHeader.writeUInt16LE(0, 34); // Disk number start
    centralHeader.writeUInt16LE(0, 36); // Internal attributes
    centralHeader.writeUInt32LE(0, 38); // External attributes
    centralHeader.writeUInt32LE(offset, 42); // Local header offset

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);

  // End of central directory record (22 bytes)
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // Signature
  eocd.writeUInt16LE(0, 4); // Disk number
  eocd.writeUInt16LE(0, 6); // Disk with CD
  eocd.writeUInt16LE(sorted.length, 8); // Entries on disk
  eocd.writeUInt16LE(sorted.length, 10); // Total entries
  eocd.writeUInt32LE(centralDirBuf.length, 12); // CD size
  eocd.writeUInt32LE(offset, 16); // CD offset
  eocd.writeUInt16LE(0, 20); // Comment length

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

/**
 * Pure-Node ZIP reader/validator for integrity verification in tests & builds.
 */
export function parseZipArchive(zipBuffer) {
  if (!Buffer.isBuffer(zipBuffer) || zipBuffer.length < 22) {
    throw new Error("Invalid ZIP buffer: too short");
  }

  // Locate EOCD signature scanning backwards from end.
  let eocdOffset = -1;
  const minOffset = Math.max(0, zipBuffer.length - 65557);
  for (let i = zipBuffer.length - 22; i >= minOffset; i--) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("Invalid ZIP buffer: EOCD signature not found");
  }

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);
  const entries = [];

  let cursor = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (zipBuffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error(`Invalid central directory header at offset ${cursor}`);
    }
    const method = zipBuffer.readUInt16LE(cursor + 10);
    const expectedCrc = zipBuffer.readUInt32LE(cursor + 16);
    const compSize = zipBuffer.readUInt32LE(cursor + 20);
    const uncompSize = zipBuffer.readUInt32LE(cursor + 24);
    const nameLen = zipBuffer.readUInt16LE(cursor + 28);
    const extraLen = zipBuffer.readUInt16LE(cursor + 30);
    const commentLen = zipBuffer.readUInt16LE(cursor + 32);
    const localOffset = zipBuffer.readUInt32LE(cursor + 42);
    const name = zipBuffer.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");

    if (zipBuffer.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`Invalid local file header for "${name}" at offset ${localOffset}`);
    }
    const localNameLen = zipBuffer.readUInt16LE(localOffset + 26);
    const localExtraLen = zipBuffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compSlice = zipBuffer.subarray(dataStart, dataStart + compSize);

    let data;
    if (method === 0) {
      data = Buffer.from(compSlice);
    } else if (method === 8) {
      data = zlib.inflateRawSync(compSlice);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for "${name}"`);
    }

    if (data.length !== uncompSize) {
      throw new Error(
        `Size mismatch for "${name}": expected ${uncompSize}, got ${data.length}`
      );
    }
    const actualCrc = crc32(data);
    if (actualCrc !== expectedCrc) {
      throw new Error(
        `CRC32 mismatch for "${name}": expected 0x${expectedCrc.toString(16)}, got 0x${actualCrc.toString(16)}`
      );
    }

    entries.push({ name, method, compSize, uncompSize, crc32: actualCrc, data });
    cursor += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

/**
 * Validates Xiaomi Vela `manifest.json` against Watch S4 (`M2425W1`) requirements.
 */
export function validateVelaManifest(manifest, { requireAllPages = true } = {}) {
  const errors = [];
  if (!manifest || typeof manifest !== "object") {
    return { valid: false, errors: ["manifest must be a JSON object"] };
  }

  if (typeof manifest.package !== "string" || !manifest.package.trim()) {
    errors.push("manifest.package is required");
  }
  if (typeof manifest.name !== "string" || !manifest.name.trim()) {
    errors.push("manifest.name is required");
  }
  if (
    typeof manifest.minPlatformVersion !== "number" ||
    manifest.minPlatformVersion < REQUIRED_MIN_PLATFORM_VERSION
  ) {
    errors.push(
      `manifest.minPlatformVersion must be >= ${REQUIRED_MIN_PLATFORM_VERSION}`
    );
  }
  const deviceTypeList = manifest.deviceTypeList;
  if (
    !Array.isArray(deviceTypeList) ||
    !deviceTypeList.includes(REQUIRED_DEVICE_TYPE)
  ) {
    errors.push(
      `manifest.deviceTypeList must include "${REQUIRED_DEVICE_TYPE}" for Xiaomi Vela VELA_UX compilation`
    );
  }
  if (manifest.config?.designWidth !== REQUIRED_DESIGN_WIDTH) {
    errors.push(`manifest.config.designWidth must equal ${REQUIRED_DESIGN_WIDTH}`);
  }
  const features = Array.isArray(manifest.features) ? manifest.features : [];
  const featureNames = features
    .map((f) => (typeof f === "string" ? f : f?.name))
    .filter(Boolean);
  if (!featureNames.includes(REQUIRED_FEATURE)) {
    errors.push(`manifest.features must declare "${REQUIRED_FEATURE}"`);
  }

  const pages = manifest.router?.pages;
  if (!pages || typeof pages !== "object") {
    errors.push("manifest.router.pages is required");
  } else if (requireAllPages) {
    for (const page of REQUIRED_PAGES) {
      if (!pages[page]) {
        errors.push(`manifest.router.pages missing required page "${page}"`);
      }
    }
  } else if (!pages["pages/smoke"]) {
    errors.push('manifest.router.pages missing required smoke page "pages/smoke"');
  }

  const entry = manifest.router?.entry;
  if (!entry || !pages?.[entry]) {
    errors.push(`manifest.router.entry "${entry}" is not registered in router.pages`);
  }

  return { valid: errors.length === 0, errors };
}

function collectFilesRecursive(dirPath, prefix = "") {
  const results = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const abs = path.join(dirPath, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursive(abs, rel));
    } else if (entry.isFile()) {
      results.push({ name: rel.replace(/\\/g, "/"), data: fs.readFileSync(abs) });
    }
  }
  return results;
}

function sha256Hex(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function buildSmokeManifest(baseManifest) {
  return {
    ...baseManifest,
    name: "Kite Watch Smoke",
    router: {
      entry: "pages/smoke",
      pages: {
        "pages/smoke": baseManifest.router.pages["pages/smoke"] || {
          component: "index",
        },
      },
    },
  };
}

function writeAndCheckRpk(outPath, entries, label) {
  const archive = buildZipArchive(entries);
  if (archive.length >= HARD_RPK_CEILING_BYTES) {
    throw new Error(
      `${label} exceeds hard ceiling < ${HARD_RPK_CEILING_BYTES} bytes: ${archive.length} bytes`
    );
  }
  fs.writeFileSync(outPath, archive);
  return {
    file: path.basename(outPath),
    bytes: archive.length,
    sha256: sha256Hex(archive),
    entryCount: entries.length,
  };
}

/**
 * Validates manifest, packs sprites, and builds full + smoke `.rpk` archives.
 */
export function buildRpk(options = {}) {
  const rootDir = options.rootDir || PACKAGE_ROOT;
  const smokeOnly = Boolean(options.smokeOnly);
  const srcDir = path.join(rootDir, "src");
  const distDir = path.join(rootDir, "dist");
  const manifestPath = path.join(srcDir, "manifest.json");

  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Manifest not found: ${manifestPath}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const validation = validateVelaManifest(manifest, { requireAllPages: true });
  if (!validation.valid) {
    throw new Error(`Invalid Vela manifest:\n- ${validation.errors.join("\n- ")}`);
  }

  const spriteResult = packSprites({
    targetDir: path.join(srcDir, "common/sprites"),
    manifestOutput: path.join(srcDir, "lib/spriteManifest.js"),
    ...(options.spriteOptions || {}),
  });

  fs.mkdirSync(distDir, { recursive: true });

  // Build minimal T1 smoke-probe RPK (1 Pack sprite + smoke page + transport libs)
  const smokeManifest = buildSmokeManifest(manifest);
  const smokeValidation = validateVelaManifest(smokeManifest, {
    requireAllPages: false,
  });
  if (!smokeValidation.valid) {
    throw new Error(
      `Invalid smoke manifest:\n- ${smokeValidation.errors.join("\n- ")}`
    );
  }

  const smokeEntries = [
    { name: "manifest.json", data: Buffer.from(JSON.stringify(smokeManifest, null, 2)) },
    { name: "app.ux", data: fs.readFileSync(path.join(srcDir, "app.ux")) },
    {
      name: "pages/smoke/index.ux",
      data: fs.readFileSync(path.join(srcDir, "pages/smoke/index.ux")),
    },
    {
      name: "lib/protocol.js",
      data: fs.readFileSync(path.join(srcDir, "lib/protocol.js")),
    },
    {
      name: "lib/interconnect.js",
      data: fs.readFileSync(path.join(srcDir, "lib/interconnect.js")),
    },
    {
      name: "lib/store.js",
      data: fs.readFileSync(path.join(srcDir, "lib/store.js")),
    },
    {
      name: "lib/spriteManifest.js",
      data: fs.readFileSync(path.join(srcDir, "lib/spriteManifest.js")),
    },
    {
      name: "common/sprites/coordinator-working.png",
      data: fs.readFileSync(path.join(srcDir, "common/sprites/coordinator-working.png")),
    },
  ];

  const smokeArtifact = writeAndCheckRpk(
    path.join(distDir, "kite-watch-s4-smoke.rpk"),
    smokeEntries,
    "kite-watch-s4-smoke.rpk"
  );

  let fullArtifact = null;
  if (!smokeOnly) {
    const fullEntries = collectFilesRecursive(srcDir);
    fullArtifact = writeAndCheckRpk(
      path.join(distDir, "kite-watch-s4.rpk"),
      fullEntries,
      "kite-watch-s4.rpk"
    );
  }

  const buildManifest = {
    package: manifest.package,
    name: manifest.name,
    version: manifest.versionName || "0.1.0",
    versionCode: manifest.versionCode || 1,
    targetDevice: "Xiaomi Watch S4 (M2425W1)",
    screen: { width: 466, height: 466, designWidth: REQUIRED_DESIGN_WIDTH },
    minPlatformVersion: manifest.minPlatformVersion,
    hardCeilingBytes: HARD_RPK_CEILING_BYTES,
    spriteCount: spriteResult.spriteCount,
    baseSpriteCount: spriteResult.baseSpriteCount,
    hasArgosBadge: spriteResult.hasArgosBadge,
    spriteAssetsBytes: spriteResult.totalBytes,
    artifacts: {
      ...(fullArtifact ? { full: fullArtifact } : {}),
      smoke: smokeArtifact,
    },
  };

  fs.writeFileSync(
    path.join(distDir, "build-manifest.json"),
    JSON.stringify(buildManifest, null, 2) + "\n",
    "utf8"
  );

  return buildManifest;
}

const isCliEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isCliEntry) {
  const smokeOnly = process.argv.includes("--smoke");
  const result = buildRpk({ smokeOnly });
  if (result.artifacts.full) {
    console.log(
      `[build-rpk] ${result.artifacts.full.file}: ${result.artifacts.full.bytes} bytes ` +
        `(${result.artifacts.full.entryCount} entries, sha256:${result.artifacts.full.sha256.slice(0, 12)})`
    );
  }
  console.log(
    `[build-rpk] ${result.artifacts.smoke.file}: ${result.artifacts.smoke.bytes} bytes ` +
      `(${result.artifacts.smoke.entryCount} entries, sha256:${result.artifacts.smoke.sha256.slice(0, 12)})`
  );
}
