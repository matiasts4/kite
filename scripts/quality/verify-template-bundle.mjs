import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkOfflineCatalogSync } from '../templates/layout-quality-checks.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_REPO_ROOT = path.resolve(__dirname, '..', '..');

const ARCHIVE_EXT_RE = /\.(?:zip|tar|tgz|tar\.gz|7z)$/i;
const FORBIDDEN_DIR_NAMES = new Set([
  'templates',
  'template-packs',
  'template-previews',
  'marketplace-templates',
  'mods',
  'mod-packs',
  'wallpapers',
]);
const FORBIDDEN_PACK_FILES = new Set([
  'template.json',
  'catalog.json',
  'mod.json',
  'mods-catalog.json',
  'character-pack.json',
  'characters-catalog.json',
  'wallpaper.json',
  'wallpapers-catalog.json',
]);
const FORBIDDEN_PATH_FRAGMENT_RE =
  /(?:^|\/)(?:templates|template-packs|template-previews|marketplace-templates|mods|mod-packs)(?:\/|$)|template-pack|mod-pack|\.(?:template|mod)\.json$/i;

function walkFiles(dirPath, rootDir, findings, label) {
  if (!fs.existsSync(dirPath)) return;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    const relPath = path.relative(rootDir, fullPath).replace(/\\/g, '/');

    if (entry.isDirectory()) {
      if (FORBIDDEN_DIR_NAMES.has(entry.name.toLowerCase())) {
        findings.push({
          scope: label,
          path: relPath,
          reason: `Forbidden bundled template directory '${entry.name}'`,
        });
      }
      walkFiles(fullPath, rootDir, findings, label);
      continue;
    }

    if (!entry.isFile()) continue;

    const lowerName = entry.name.toLowerCase();
    if (ARCHIVE_EXT_RE.test(lowerName)) {
      findings.push({
        scope: label,
        path: relPath,
        reason: 'Forbidden bundled archive file in build/public assets',
      });
      continue;
    }

    if (FORBIDDEN_PACK_FILES.has(lowerName) || FORBIDDEN_PATH_FRAGMENT_RE.test(relPath)) {
      findings.push({
        scope: label,
        path: relPath,
        reason: 'Optional template pack or catalog artifact must not ship in builds',
      });
    }
  }
}

const ALLOWED_PREVIEW_RULES = [
  {
    sourceRe: /^(?:\.\.\/)+template-packs\/(?:dist\/)?previews\/(layouts|mods)\/(?:\*|[a-z0-9][a-z0-9._-]*)\.webp$/,
    targetRe: /^template-packs\/dist\/previews\/(layouts|mods)\/(?:[a-z0-9][a-z0-9._-]*\.webp)?$/,
  },
  {
    sourceRe: /^(?:\.\.\/)+template-packs\/(?:dist\/)?previews\/(characters)\/(?:\*|[a-z0-9][a-z0-9._-]*)\.png$/,
    targetRe: /^template-packs\/dist\/previews\/(characters)\/(?:[a-z0-9][a-z0-9._-]*\.png)?$/,
  },
  {
    sourceRe: /^(?:\.\.\/)+template-packs\/(?:dist\/)?previews\/(wallpapers)\/(?:\*|[a-z0-9][a-z0-9._-]*)\.(?:jpg|jpeg|webp)$/,
    targetRe: /^template-packs\/dist\/previews\/(wallpapers)\/(?:[a-z0-9][a-z0-9._-]*\.(?:jpg|jpeg|webp))?$/,
  },
];

function isAllowedPreviewResourceMapping(source, target) {
  if (typeof source !== 'string' || typeof target !== 'string') return false;
  const src = source.replace(/\\/g, '/').trim().toLowerCase();
  const dst = target.replace(/\\/g, '/').trim().toLowerCase();
  return ALLOWED_PREVIEW_RULES.some(({ sourceRe, targetRe }) => {
    const srcMatch = src.match(sourceRe);
    const dstMatch = dst.match(targetRe);
    return Boolean(srcMatch && dstMatch && srcMatch[1] === dstMatch[1]);
  });
}

function isForbiddenResourceString(entry) {
  const normalized = String(entry).replace(/\\/g, '/').trim().toLowerCase();
  return (
    ARCHIVE_EXT_RE.test(normalized) ||
    FORBIDDEN_PATH_FRAGMENT_RE.test(normalized) ||
    /(?:^|\/)packs(?:\/|$)/i.test(normalized) ||
    normalized.endsWith('/template.json') ||
    normalized.endsWith('/catalog.json') ||
    normalized.endsWith('/mod.json') ||
    normalized.endsWith('/mods-catalog.json') ||
    normalized === 'template.json' ||
    normalized === 'catalog.json' ||
    normalized === 'mod.json' ||
    normalized === 'mods-catalog.json' ||
    ((normalized.includes('template-packs') || normalized.includes('previews')) &&
      normalized.endsWith('.json'))
  );
}

function collectResourceStrings(resourcesValue, out = []) {
  if (typeof resourcesValue === 'string') {
    out.push(resourcesValue);
  } else if (Array.isArray(resourcesValue)) {
    for (const item of resourcesValue) {
      collectResourceStrings(item, out);
    }
  } else if (resourcesValue && typeof resourcesValue === 'object') {
    for (const [k, v] of Object.entries(resourcesValue)) {
      out.push(k);
      collectResourceStrings(v, out);
    }
  }
  return out;
}

/**
 * Verifies that zero optional marketplace template archives, catalogs, or bundled
 * preview packs are shipped in `public/`, `dist/` (when present), or `tauri.conf.json`.
 */
export function verifyTemplateBundle(repoRoot = DEFAULT_REPO_ROOT, options = {}) {
  const { requireDist = false, checkOfflineSync = false } = options;
  const findings = [];

  const publicDir = path.join(repoRoot, 'public');
  const distDir = path.join(repoRoot, 'dist');
  const tauriConfPath = path.join(repoRoot, 'src-tauri', 'tauri.conf.json');

  walkFiles(publicDir, repoRoot, findings, 'public');

  const distPresent = fs.existsSync(distDir) && fs.statSync(distDir).isDirectory();
  if (distPresent) {
    walkFiles(distDir, repoRoot, findings, 'dist');
  } else if (requireDist) {
    findings.push({
      scope: 'dist',
      path: 'dist',
      reason: 'dist/ directory is missing while --require-dist was specified',
    });
  }

  if (fs.existsSync(tauriConfPath)) {
    try {
      const conf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8'));
      const resources = conf?.bundle?.resources;
      if (resources !== undefined) {
        if (resources && typeof resources === 'object' && !Array.isArray(resources)) {
          for (const [source, target] of Object.entries(resources)) {
            if (isAllowedPreviewResourceMapping(source, target)) {
              continue;
            }
            const candidates =
              typeof target === 'string'
                ? [source, target]
                : [source, ...collectResourceStrings(target)];
            const flagged = candidates.find((entry) => isForbiddenResourceString(entry));
            if (flagged !== undefined) {
              findings.push({
                scope: 'tauri.conf.json',
                path: `src-tauri/tauri.conf.json (bundle.resources: ${source} -> ${String(target)})`,
                reason:
                  'Tauri bundle.resources references a forbidden template/mod pack, catalog, archive, or non-.webp preview resource',
              });
            }
          }
        } else {
          const resourceEntries = collectResourceStrings(resources);
          for (const entry of resourceEntries) {
            if (isForbiddenResourceString(entry)) {
              findings.push({
                scope: 'tauri.conf.json',
                path: `src-tauri/tauri.conf.json (bundle.resources: ${entry})`,
                reason: 'Tauri bundle.resources references an optional template pack or archive',
              });
            }
          }
        }
      }
    } catch (err) {
      findings.push({
        scope: 'tauri.conf.json',
        path: 'src-tauri/tauri.conf.json',
        reason: `Failed to parse tauri.conf.json: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  if (checkOfflineSync) {
    const syncResult = checkOfflineCatalogSync(repoRoot);
    findings.push(...syncResult.findings);

    const distPrevsDir = path.join(repoRoot, 'template-packs', 'dist', 'previews');
    for (const [catalogFile, key] of [
      ['catalog.json', 'templates'],
      ['mods-catalog.json', 'mods'],
    ]) {
      const catPath = path.join(repoRoot, 'template-packs', 'dist', catalogFile);
      if (!fs.existsSync(catPath)) continue;
      const parsed = JSON.parse(fs.readFileSync(catPath, 'utf8'));
      for (const entry of parsed[key] ?? []) {
        const variants = entry.previewImages ?? {};
        for (const [variant, url] of Object.entries(variants)) {
          const idx = String(url).indexOf('previews/');
          const rel = idx >= 0 ? String(url).slice(idx + 'previews/'.length) : '';
          const filePath = rel ? path.join(distPrevsDir, rel) : '';
          if (!rel || !fs.existsSync(filePath) || !rel.endsWith('.webp')) {
            findings.push({
              scope: 'offline-sync',
              path: `${catalogFile}:${entry.id}:${variant}`,
              reason: `Missing or non-.webp packaged preview file in template-packs/dist/previews/ (${url})`,
            });
          }
        }
      }
    }
  }

  return {
    ok: findings.length === 0,
    distChecked: distPresent,
    offlineSyncChecked: checkOfflineSync,
    findings,
  };
}

function runCli() {
  const args = process.argv.slice(2);
  const requireDist = args.includes('--require-dist');
  const checkOfflineSync = args.includes('--check-offline-sync');
  const json = args.includes('--json');

  const result = verifyTemplateBundle(DEFAULT_REPO_ROOT, { requireDist, checkOfflineSync });
  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.ok) {
    const distNote = result.distChecked ? 'dist/ scanned' : 'dist/ not present (skipped)';
    const syncNote = checkOfflineSync ? ', offline catalog & preview SHA-256 synced' : '';
    console.log(
      `[PASS] verify-template-bundle: zero optional template archives or packs in public/, ${distNote}, and src-tauri/tauri.conf.json${syncNote}.`
    );
  } else {
    console.error(`[ERROR] verify-template-bundle found ${result.findings.length} violation(s):`);
    for (const f of result.findings) {
      console.error(`  - [${f.scope}] ${f.path}: ${f.reason}`);
    }
  }

  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  runCli();
}
