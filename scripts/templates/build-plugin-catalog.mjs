import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_INLINE_LOGO_BYTES = 16 * 1024;
const DEFAULT_CDN_BASE_URL = 'https://templates.kitecode.dev/v1';

const LOGO_MIME_BY_EXT = {
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
};

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

// Standard IEEE 802.3 CRC-32 lookup table
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Builds a deterministic, cross-platform ZIP archive from `{ name, data }[]`
 * using `node:zlib` deflateRawSync (zero child_process spawns).
 */
export function buildDeterministicZip(entries) {
  // Fixed DOS time/date (2026-01-01 00:00:00) for reproducible builds
  const dosTime = 0x0000;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  for (const entry of sorted) {
    const nameBytes = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8');
    const uncompressed = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    const compressed = zlib.deflateRawSync(uncompressed, { level: 9 });
    const useDeflate = compressed.length < uncompressed.length;
    const payload = useDeflate ? compressed : uncompressed;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(uncompressed);

    const localHeader = Buffer.alloc(30 + nameBytes.length);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28);
    nameBytes.copy(localHeader, 30);

    localChunks.push(localHeader, payload);

    const centralHeader = Buffer.alloc(46 + nameBytes.length);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    nameBytes.copy(centralHeader, 46);

    centralChunks.push(centralHeader);
    offset += localHeader.length + payload.length;
  }

  const centralDirBuf = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(sorted.length, 8);
  eocd.writeUInt16LE(sorted.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralDirBuf, eocd]);
}

function collectPluginFiles(pluginDir, pluginId) {
  const collected = [];

  function walk(currentDir) {
    const dirEntries = fs
      .readdirSync(currentDir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    for (const entry of dirEntries) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.DS_Store') {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (entry.name.endsWith('.test.mjs') || entry.name.endsWith('.test.ts')) {
        continue;
      }
      const rel = path.relative(pluginDir, fullPath).replace(/\\/g, '/');
      collected.push({
        name: `${pluginId}/${rel}`,
        data: fs.readFileSync(fullPath),
      });
    }
  }

  walk(pluginDir);
  return collected;
}

function inspectPluginMetadata(pluginDir, manifest) {
  const capabilities = [];
  let transport = null;

  const mcpPath = path.join(pluginDir, 'mcp_config.json');
  if (fs.existsSync(mcpPath)) {
    const rawMcp = JSON.parse(fs.readFileSync(mcpPath, 'utf8'));
    const servers = rawMcp.mcpServers ?? rawMcp.mcp_servers ?? {};
    const entries = Object.values(servers).filter((v) => v && typeof v === 'object');
    if (entries.length > 0) {
      capabilities.push('mcp');
      let hasHttp = false;
      let hasStdio = false;
      for (const srv of entries) {
        if (srv.url || srv.serverUrl || srv.server_url) hasHttp = true;
        if (srv.command) hasStdio = true;
      }
      if (hasHttp && hasStdio) transport = 'mixed';
      else if (hasHttp) transport = 'http';
      else if (hasStdio) transport = 'stdio';
    }
  }

  const skillsDir = path.join(pluginDir, 'skills');
  if (fs.existsSync(skillsDir) && fs.statSync(skillsDir).isDirectory()) {
    const hasSkill = fs.readdirSync(skillsDir).length > 0;
    if (hasSkill) capabilities.push('skills');
  }
  if (fs.existsSync(path.join(pluginDir, 'hooks.json'))) {
    capabilities.push('hooks');
  }
  const sidecarsDir = path.join(pluginDir, 'sidecars');
  if (
    fs.existsSync(path.join(pluginDir, 'sidecars.json')) ||
    (fs.existsSync(sidecarsDir) && fs.statSync(sidecarsDir).isDirectory() && fs.readdirSync(sidecarsDir).length > 0)
  ) {
    capabilities.push('sidecar');
  }

  const requiresConfig =
    Array.isArray(manifest.configSchema) &&
    manifest.configSchema.some((field) => Boolean(field && field.required));

  return { capabilities, transport, requiresConfig };
}

function extractLogoAsset(pluginDir, id, manifest, outPreviewsDir, baseUrl) {
  const rawLogo = typeof manifest.logo === 'string' ? manifest.logo.trim() : '';
  if (!rawLogo) return null;
  const resolved = path.resolve(pluginDir, rawLogo);
  if (!resolved.startsWith(path.resolve(pluginDir) + path.sep) || !fs.existsSync(resolved)) {
    throw new Error(`Plugin '${id}' declares missing or unsafe logo '${rawLogo}'.`);
  }
  const ext = path.extname(resolved).toLowerCase();
  const mime = LOGO_MIME_BY_EXT[ext];
  if (!mime) {
    throw new Error(`Plugin '${id}' logo '${rawLogo}' has unsupported extension '${ext}'.`);
  }
  const bytes = fs.readFileSync(resolved);
  const logoFileName = `${id}${ext}`;
  const destDir = path.join(outPreviewsDir, 'plugins');
  fs.mkdirSync(destDir, { recursive: true });
  fs.writeFileSync(path.join(destDir, logoFileName), bytes);

  const relUrl = `previews/plugins/${logoFileName}`;
  const logoUrl = baseUrl ? `${baseUrl}/${relUrl}` : relUrl;
  const logoDataUri =
    bytes.length <= MAX_INLINE_LOGO_BYTES
      ? `data:${mime};base64,${bytes.toString('base64')}`
      : undefined;

  return { relUrl, logoUrl, logoDataUri };
}

function parseArgs(argv) {
  let sourceDir = path.join(REPO_ROOT, 'template-packs', 'plugins');
  let outDir = path.join(REPO_ROOT, 'template-packs', 'dist');
  let baseUrl = '';
  let syncOffline = true;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--source-dir' && argv[i + 1]) {
      sourceDir = path.resolve(REPO_ROOT, argv[++i]);
    } else if (arg === '--out-dir' && argv[i + 1]) {
      outDir = path.resolve(REPO_ROOT, argv[++i]);
    } else if (arg === '--base-url' && argv[i + 1]) {
      baseUrl = argv[++i].trim().replace(/\/+$/, '');
    } else if (arg === '--no-sync-offline') {
      syncOffline = false;
    }
  }
  return { sourceDir, outDir, baseUrl, syncOffline };
}

export function buildPluginCatalog(options = {}) {
  const sourceDir = options.sourceDir ?? path.join(REPO_ROOT, 'template-packs', 'plugins');
  const outDir = options.outDir ?? path.join(REPO_ROOT, 'template-packs', 'dist');
  const baseUrl = (options.baseUrl ?? '').trim().replace(/\/+$/, '');
  const syncOffline =
    options.syncOffline !== undefined
      ? Boolean(options.syncOffline)
      : path.resolve(outDir) === path.resolve(REPO_ROOT, 'template-packs', 'dist');

  if (!fs.existsSync(sourceDir)) {
    throw new Error(`Plugins source directory not found: ${sourceDir}`);
  }

  const outPluginsDir = path.join(outDir, 'plugins');
  const outPreviewsDir = path.join(outDir, 'previews');
  fs.rmSync(outPluginsDir, { recursive: true, force: true });
  fs.rmSync(path.join(outPreviewsDir, 'plugins'), { recursive: true, force: true });
  fs.mkdirSync(outPluginsDir, { recursive: true });

  const pluginDirs = fs
    .readdirSync(sourceDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  const plugins = [];
  const offlinePlugins = [];

  for (const dirName of pluginDirs) {
    if (!SLUG_RE.test(dirName)) {
      throw new Error(`Plugin folder '${dirName}' has invalid slug.`);
    }
    const pluginDir = path.join(sourceDir, dirName);
    const manifestPath = path.join(pluginDir, 'plugin.json');
    if (!fs.existsSync(manifestPath)) continue;

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const id = String(manifest.name || dirName).trim();
    if (!SLUG_RE.test(id) || id !== dirName) {
      throw new Error(`Plugin '${dirName}' manifest name '${id}' must match folder slug.`);
    }
    const version = String(manifest.version || '1.0.0').trim();
    const displayName = String(manifest.displayName || id).trim();
    const description = String(manifest.description || '').trim();
    if (!description) {
      throw new Error(`Plugin '${id}' missing non-empty description.`);
    }

    const zipName = `${id}-${version}.zip`;
    const zipPath = path.join(outPluginsDir, zipName);
    const files = collectPluginFiles(pluginDir, id);
    const zipBytes = buildDeterministicZip(files);
    const sha256 = sha256Hex(zipBytes);
    fs.writeFileSync(zipPath, zipBytes);

    const { capabilities, transport, requiresConfig } = inspectPluginMetadata(pluginDir, manifest);
    const logoAsset = extractLogoAsset(pluginDir, id, manifest, outPreviewsDir, baseUrl);

    const relLocation = `plugins/${zipName}`;
    const installLocation = baseUrl ? `${baseUrl}/${relLocation}` : relLocation;
    const cdnLocation = `${DEFAULT_CDN_BASE_URL}/${relLocation}`;

    const baseEntry = {
      id,
      name: id,
      displayName,
      description,
      version,
      ...(manifest.category ? { category: String(manifest.category).trim() } : {}),
      ...(manifest.author ? { author: manifest.author } : {}),
      ...(manifest.homepage ? { homepage: manifest.homepage } : {}),
      ...(manifest.repository ? { repository: manifest.repository } : {}),
      ...(Array.isArray(manifest.keywords) ? { keywords: manifest.keywords } : {}),
      ...(Array.isArray(manifest.configSchema) && manifest.configSchema.length > 0
        ? { configSchema: manifest.configSchema }
        : {}),
      ...(transport ? { transport } : {}),
      ...(capabilities.length > 0 ? { capabilities } : {}),
      requiresConfig,
      sha256,
      downloadSizeBytes: zipBytes.length,
      ...(logoAsset?.logoDataUri ? { logoDataUri: logoAsset.logoDataUri } : {}),
      installKind: 'archive',
    };

    plugins.push({
      ...baseEntry,
      ...(logoAsset ? { logoUrl: logoAsset.logoUrl } : {}),
      installLocation,
    });

    offlinePlugins.push({
      ...baseEntry,
      ...(logoAsset ? { logoUrl: `${DEFAULT_CDN_BASE_URL}/${logoAsset.relUrl}` } : {}),
      installLocation: cdnLocation,
    });
  }

  const catalog = {
    schemaVersion: 1,
    plugins,
  };

  const catalogPath = path.join(outDir, 'plugins-catalog.json');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(catalogPath, `${JSON.stringify(catalog, null, 2)}\n`);

  let offlineSnapshotPath = null;
  if (syncOffline) {
    offlineSnapshotPath = path.join(
      REPO_ROOT,
      'src-tauri',
      'src',
      'plugin_runtime',
      'bundled_plugins_catalog.json',
    );
    fs.writeFileSync(
      offlineSnapshotPath,
      `${JSON.stringify({ schemaVersion: 1, plugins: offlinePlugins }, null, 2)}\n`,
    );
  }

  return { catalogPath, plugins, outPluginsDir, offlineSnapshotPath };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const args = parseArgs(process.argv.slice(2));
  const result = buildPluginCatalog(args);
  process.stdout.write(
    `Built plugin catalog (${result.plugins.length} plugin(s)) -> ${path.relative(REPO_ROOT, result.catalogPath)}\n`,
  );
  if (result.offlineSnapshotPath) {
    process.stdout.write(
      `Synced bundled offline snapshot -> ${path.relative(REPO_ROOT, result.offlineSnapshotPath)}\n`,
    );
  }
}
