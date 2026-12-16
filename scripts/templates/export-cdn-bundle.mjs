import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTemplateCatalog } from './build-template-catalog.mjs';
import { buildPluginCatalog } from './build-plugin-catalog.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

export const DEFAULT_CDN_BASE_URL = 'https://templates.kitecode.dev/v1';

const CONTENT_TYPES = {
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.zip': 'application/zip',
  '.txt': 'text/plain; charset=utf-8',
};

function sha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function validateBaseUrl(rawUrl, allowHttp = false) {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim().replace(/\/+$/, '') : '';
  if (!trimmed) {
    throw new Error('CDN export requires a non-empty --base-url.');
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid --base-url '${trimmed}'.`);
  }

  if (parsed.protocol !== 'https:' && !(allowHttp && parsed.protocol === 'http:')) {
    throw new Error(`--base-url must use https:// (received '${trimmed}').`);
  }

  return trimmed;
}

function resolveUrlToLocalPath(url, baseUrl, outDir) {
  const prefix = `${baseUrl}/`;
  if (!String(url).startsWith(prefix)) {
    throw new Error(`Expected CDN URL '${url}' to start with '${prefix}'.`);
  }
  const relPosix = String(url).slice(prefix.length);
  if (!relPosix || relPosix.includes('..')) {
    throw new Error(`Invalid relative CDN asset path in URL '${url}'.`);
  }
  const absPath = path.resolve(outDir, ...relPosix.split('/'));
  if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
    throw new Error(`CDN integrity check failed: missing emitted file for '${url}' (${absPath}).`);
  }
  return { relPosix, absPath };
}

function verifyCatalogIntegrity(catalogResult, baseUrl, outDir) {
  const entries = [
    ...catalogResult.templates.map((t) => ({ kind: 'template', entry: t })),
    ...catalogResult.mods.map((m) => ({ kind: 'mod', entry: m })),
  ];

  for (const { kind, entry } of entries) {
    const { absPath } = resolveUrlToLocalPath(entry.downloadUrl, baseUrl, outDir);
    const bytes = fs.readFileSync(absPath);
    const actualSha = sha256Hex(bytes);
    if (actualSha !== entry.sha256) {
      throw new Error(
        `SHA-256 mismatch for ${kind} '${entry.id}' (${entry.downloadUrl}): expected ${entry.sha256}, got ${actualSha}.`,
      );
    }

    if (entry.previewImageUrl && String(entry.previewImageUrl).startsWith(`${baseUrl}/`)) {
      const previewLoc = resolveUrlToLocalPath(entry.previewImageUrl, baseUrl, outDir);
      if (entry.previewImageSha256) {
        const previewSha = sha256Hex(fs.readFileSync(previewLoc.absPath));
        if (previewSha !== entry.previewImageSha256) {
          throw new Error(
            `Preview SHA-256 mismatch for ${kind} '${entry.id}' (${entry.previewImageUrl}): expected ${entry.previewImageSha256}, got ${previewSha}.`,
          );
        }
      }
    }

    if (entry.previewImages && typeof entry.previewImages === 'object') {
      for (const variantUrl of Object.values(entry.previewImages)) {
        if (typeof variantUrl === 'string' && variantUrl.startsWith(`${baseUrl}/`)) {
          resolveUrlToLocalPath(variantUrl, baseUrl, outDir);
        }
      }
    }
  }
}

function verifyPluginCatalogIntegrity(pluginCatalogResult, baseUrl, outDir) {
  for (const entry of pluginCatalogResult.plugins ?? []) {
    const { absPath } = resolveUrlToLocalPath(entry.installLocation, baseUrl, outDir);
    const bytes = fs.readFileSync(absPath);
    const actualSha = sha256Hex(bytes);
    if (entry.sha256 && actualSha !== entry.sha256) {
      throw new Error(
        `SHA-256 mismatch for plugin '${entry.id}' (${entry.installLocation}): expected ${entry.sha256}, got ${actualSha}.`,
      );
    }
    if (entry.logoUrl && String(entry.logoUrl).startsWith(`${baseUrl}/`)) {
      resolveUrlToLocalPath(entry.logoUrl, baseUrl, outDir);
    }
  }
}

function collectFilesDeterministic(outDir) {
  const collected = [];

  function walk(currentDir) {
    const entries = fs
      .readdirSync(currentDir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      const relPosix = path.relative(outDir, fullPath).replace(/\\/g, '/');
      if (relPosix === 'manifest.json' || relPosix === '_headers') continue;
      const bytes = fs.readFileSync(fullPath);
      const ext = path.extname(entry.name).toLowerCase();
      collected.push({
        path: relPosix,
        sha256: sha256Hex(bytes),
        bytes: bytes.length,
        contentType: CONTENT_TYPES[ext] || 'application/octet-stream',
      });
    }
  }

  walk(outDir);
  collected.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return collected;
}

function buildCloudflareHeadersContent() {
  return [
    '/catalog.json',
    '  Access-Control-Allow-Origin: *',
    '  Cache-Control: public, max-age=60, stale-while-revalidate=300',
    '',
    '/mods-catalog.json',
    '  Access-Control-Allow-Origin: *',
    '  Cache-Control: public, max-age=60, stale-while-revalidate=300',
    '',
    '/plugins-catalog.json',
    '  Access-Control-Allow-Origin: *',
    '  Cache-Control: public, max-age=60, stale-while-revalidate=300',
    '',
    '/manifest.json',
    '  Access-Control-Allow-Origin: *',
    '  Cache-Control: public, max-age=60, stale-while-revalidate=300',
    '',
    '/packs/*',
    '  Access-Control-Allow-Origin: *',
    '  Cache-Control: public, max-age=3600, stale-while-revalidate=86400',
    '',
    '/mods/*',
    '  Access-Control-Allow-Origin: *',
    '  Cache-Control: public, max-age=3600, stale-while-revalidate=86400',
    '',
    '/plugins/*',
    '  Access-Control-Allow-Origin: *',
    '  Cache-Control: public, max-age=3600, stale-while-revalidate=86400',
    '',
    '/previews/*',
    '  Access-Control-Allow-Origin: *',
    '  Cache-Control: public, max-age=86400, immutable',
    '',
  ].join('\n');
}

function parseArgs(argv) {
  let baseUrl = DEFAULT_CDN_BASE_URL;
  let outDir = path.join(REPO_ROOT, 'template-packs', 'dist');
  let sourceDir;
  let modsDir;
  let previewsDir;
  let strictPreviews = false;
  let headers = true;
  let allowHttp = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--base-url=')) {
      baseUrl = arg.slice('--base-url='.length);
    } else if (arg === '--base-url' && argv[i + 1]) {
      baseUrl = argv[++i];
    } else if (arg.startsWith('--out-dir=')) {
      outDir = path.resolve(REPO_ROOT, arg.slice('--out-dir='.length));
    } else if (arg === '--out-dir' && argv[i + 1]) {
      outDir = path.resolve(REPO_ROOT, argv[++i]);
    } else if (arg.startsWith('--source-dir=')) {
      sourceDir = path.resolve(REPO_ROOT, arg.slice('--source-dir='.length));
    } else if (arg === '--source-dir' && argv[i + 1]) {
      sourceDir = path.resolve(REPO_ROOT, argv[++i]);
    } else if (arg.startsWith('--mods-dir=')) {
      modsDir = path.resolve(REPO_ROOT, arg.slice('--mods-dir='.length));
    } else if (arg === '--mods-dir' && argv[i + 1]) {
      modsDir = path.resolve(REPO_ROOT, argv[++i]);
    } else if (arg.startsWith('--previews-dir=')) {
      previewsDir = path.resolve(REPO_ROOT, arg.slice('--previews-dir='.length));
    } else if (arg === '--previews-dir' && argv[i + 1]) {
      previewsDir = path.resolve(REPO_ROOT, argv[++i]);
    } else if (arg === '--no-previews') {
      previewsDir = null;
    } else if (arg === '--strict-previews') {
      strictPreviews = true;
    } else if (arg === '--no-headers') {
      headers = false;
    } else if (arg === '--allow-http') {
      allowHttp = true;
    }
  }

  return {
    baseUrl,
    outDir,
    sourceDir,
    modsDir,
    previewsDir,
    strictPreviews,
    headers,
    allowHttp,
  };
}

/**
 * Exports a verified public CDN bundle for template packs, mods, previews, `manifest.json`, and `_headers`.
 */
export function exportCdnBundle(options = {}) {
  const allowHttp = Boolean(options.allowHttp);
  const baseUrl = validateBaseUrl(options.baseUrl ?? DEFAULT_CDN_BASE_URL, allowHttp);
  const outDir = options.outDir ?? path.join(REPO_ROOT, 'template-packs', 'dist');
  const writeHeaders = options.headers !== false;

  const catalogResult = buildTemplateCatalog({
    ...(options.sourceDir !== undefined ? { sourceDir: options.sourceDir } : {}),
    ...(options.modsDir !== undefined ? { modsDir: options.modsDir } : {}),
    ...(options.previewsDir !== undefined ? { previewsDir: options.previewsDir } : {}),
    ...(options.requirePreviewCoverage !== undefined ? { requirePreviewCoverage: options.requirePreviewCoverage } : {}),
    outDir,
    baseUrl,
    strictPreviews: Boolean(options.strictPreviews),
  });

  verifyCatalogIntegrity(catalogResult, baseUrl, outDir);

  const pluginsSourceDir = options.pluginsDir ?? path.join(REPO_ROOT, 'template-packs', 'plugins');
  const pluginCatalogResult = fs.existsSync(pluginsSourceDir)
    ? buildPluginCatalog({
        sourceDir: pluginsSourceDir,
        outDir,
        baseUrl,
        syncOffline: false,
      })
    : { plugins: [] };
  verifyPluginCatalogIntegrity(pluginCatalogResult, baseUrl, outDir);

  const files = collectFilesDeterministic(outDir);
  const previewFilesCount = files.filter((f) => f.path.startsWith('previews/')).length;
  const totalBytes = files.reduce((sum, f) => sum + f.bytes, 0);

  const manifest = {
    schemaVersion: 1,
    channel: 'public',
    baseUrl,
    generatedAt: new Date().toISOString(),
    counts: {
      templates: catalogResult.templates.length,
      mods: catalogResult.mods.length,
      plugins: pluginCatalogResult.plugins.length,
      previews: previewFilesCount,
      totalFiles: files.length,
    },
    totalBytes,
    files,
  };

  const manifestPath = path.join(outDir, 'manifest.json');
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  let headersPath = null;
  if (writeHeaders) {
    headersPath = path.join(outDir, '_headers');
    fs.writeFileSync(headersPath, buildCloudflareHeadersContent(), 'utf8');
  }

  return {
    outDir,
    baseUrl,
    manifestPath,
    headersPath,
    manifest,
    catalogResult,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const opts = parseArgs(process.argv.slice(2));
  const result = exportCdnBundle(opts);
  const { counts, totalBytes } = result.manifest;
  console.log(
    `[templates:export-cdn] Exported ${counts.templates} template(s), ${counts.mods} mod(s), ${counts.previews} preview(s) (${counts.totalFiles} files, ${totalBytes} B) -> ${result.outDir}`,
  );
  console.log(`[templates:export-cdn] Base URL: ${result.baseUrl}`);
  console.log(`[templates:export-cdn] Manifest: ${result.manifestPath}`);
  if (result.headersPath) {
    console.log(`[templates:export-cdn] Headers: ${result.headersPath}`);
  }
}
