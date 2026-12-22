import {
  EMPTY_WORKSPACE_ENTRIES,
  type WorkspaceEntriesSnapshot,
} from '../../../lib/workspaceEntriesCache';
import { BARE_FILE_EXT_REGEX, FILE_EXT_GROUP } from '../../../lib/security/markdownUrl';

export type ChatPathKind = 'folder' | 'file';

const EXTENSIONLESS_FILE_NAMES = new Set([
  'makefile',
  'dockerfile',
  'license',
  'readme',
  'changelog',
  'procfile',
  'justfile',
  'gemfile',
  'rakefile',
  'vagrantfile',
  'caddyfile',
]);

// Unambiguous source/repo root directories safe for fallback inference when no workspace index is loaded.
// Avoid prose-ambiguous words (client, server, web, mobile, public, core, shared, test, config, tools, app).
const UNAMBIGUOUS_CODE_ROOT_DIRS = new Set([
  'src',
  'src-tauri',
  'apps',
  'packages',
  'crates',
  'docs',
  'odd',
  'scripts',
  'template-packs',
  'migrations',
  'fixtures',
  'benchmarks',
  'locales',
  'i18n',
]);

// Additional roots accepted only when paired with an explicit trailing slash (e.g. `server/`, `public/`).
const TRAILING_SLASH_CODE_ROOT_DIRS = new Set([
  ...UNAMBIGUOUS_CODE_ROOT_DIRS,
  'app',
  'public',
  'assets',
  'components',
  'views',
  'pages',
  'routes',
  'lib',
  'libs',
  'hooks',
  'styles',
  'tests',
  'test',
  'spec',
  'specs',
  'server',
  'client',
  'config',
  'tools',
  'utils',
  'services',
  'modules',
  'core',
  'shared',
  'common',
  'video',
  'feed',
  'cmd',
  'internal',
  'pkg',
  'android',
  'ios',
  'web',
  'mobile',
  'bin',
  'vendor',
  'examples',
  'plugins',
  'mods',
  'skills',
]);

const GIT_BRANCH_PREFIXES = new Set([
  'feat',
  'feature',
  'fix',
  'bugfix',
  'hotfix',
  'chore',
  'refactor',
  'ci',
  'perf',
  'style',
  'revert',
  'release',
  'origin',
  'upstream',
  'remotes',
]);

const MIME_PREFIX_RE =
  /^(?:application|audio|font|image|message|model|multipart|text|video)\/[a-z0-9.+_-]+$/i;
const SCOPED_PACKAGE_RE = /^@[a-z0-9._-]+\/[a-z0-9._-]+(?:\/.*)?$/i;
const REAL_UNIX_OS_ROOT_RE =
  /^\/(?:Users|home|tmp|var|opt|etc|mnt|srv|Volumes|private|root|usr)\//;
const GLOB_OR_OPERATOR_RE = /[*?{}|=$<>]/;
const REGEX_LITERAL_RE = /^\/.+\/[gimsuvy]+$/;
const LINE_ANCHOR_SUFFIX_RE = /(?::\d+(?::\d+)?|#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?)$/i;
const NUMERIC_OR_UNIT_RATIO_RE =
  /^(?:\d+(?:[./]\d+)+|\d+[a-z%]*\/\d+[a-z%]*|(?:[tvs]\d+|\d+)(?:\/(?:[tvs]\d+|\d+|n))+)$/i;
const VALID_FALLBACK_SEGMENT_RE = /^[a-zA-Z0-9_.-]+$/;

export const PATH_REGEX = new RegExp(
  `((?:(?:https?|file|sidecar):\\/\\/[^\\s"'` +
    '`' +
    `<>]+|[a-zA-Z]:[\\\\/][^\\s"'` +
    '`' +
    `<>()[\\]]*|\\/[a-zA-Z0-9_@.-]+\\/[^\\s"'` +
    '`' +
    `<>()[\\]]*|(?:\\.{1,2}[\\\\/]|[a-zA-Z0-9_@.-]+[\\\\/])[^\\s"'` +
    '`' +
    `<>()[\\]]*|[a-zA-Z0-9_.-]+\\.(?:${FILE_EXT_GROUP})(?::\\d+(?::\\d+)?)?))`,
  'gi',
);

export function splitTrailingPathPunctuation(raw: string): { path: string; trailing: string } {
  let path = raw;
  let trailing = '';
  while (path.length > 1 && /[,;!?]$/.test(path)) {
    trailing = path.slice(-1) + trailing;
    path = path.slice(0, -1);
  }
  while (path.length > 2 && path.endsWith('.') && !path.endsWith('..')) {
    trailing = '.' + trailing;
    path = path.slice(0, -1);
  }
  if (path.length > 2 && path.endsWith(':') && !/^[a-zA-Z]:$/.test(path)) {
    trailing = ':' + trailing;
    path = path.slice(0, -1);
  }
  return { path, trailing };
}

function stripLineAnchor(text: string): { basePath: string; hasLineAnchor: boolean } {
  const stripped = text.replace(LINE_ANCHOR_SUFFIX_RE, '');
  return { basePath: stripped, hasLineAnchor: stripped !== text };
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function normalizeRelativeLookup(text: string): string {
  return safeDecode(text)
    .trim()
    .replace(/^['"`]+|['"`]+$/g, '')
    .trim()
    .replace(/^file:\/\/\/?/i, '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+|\/+$/g, '')
    .toLowerCase();
}

function isAbsoluteOsPath(text: string): boolean {
  if (/^file:\/\//i.test(text)) return true;
  if (/^[a-zA-Z]:[\\/]/.test(text)) return true;
  if (REAL_UNIX_OS_ROOT_RE.test(text)) return true;
  return false;
}

function normalizeAbsoluteForRootCompare(text: string): string {
  let clean = safeDecode(text)
    .trim()
    .replace(/^['"`]+|['"`]+$/g, '')
    .trim()
    .replace(/^file:\/\/localhost\//i, '/')
    .replace(/^file:\/\/\/?/i, '')
    .replace(/\\/g, '/');
  if (/^\/[a-zA-Z]:\//.test(clean)) {
    clean = clean.slice(1);
  }
  return clean.replace(/^\/\/\?\//, '').replace(/\/+$/, '').toLowerCase();
}

export function isFileHref(href: string): boolean {
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith('#')) return false;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('file://')) return true;
  if (/^[a-zA-Z]:[\\/]/.test(trimmed)) return true;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return false;
  return (
    trimmed.startsWith('/') ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('.')
  );
}

function classifyFallbackPath(
  basePath: string,
  hasLineAnchor: boolean,
  context: 'plain' | 'code' | 'href',
): ChatPathKind | null {
  const hasSep = /[\\/]/.test(basePath);
  const hasTrailingSlash = /[\\/]$/.test(basePath);
  const normalized = basePath.replace(/\\/g, '/');

  if (!hasSep) {
    if (BARE_FILE_EXT_REGEX.test(basePath)) return 'file';
    if (context === 'href' && EXTENSIONLESS_FILE_NAMES.has(basePath.toLowerCase())) return 'file';
    return null;
  }

  if (/^\.{1,2}[\\/]$/.test(basePath)) return null;

  // Absolute OS paths (file://, C:\..., /Users/..., /home/...)
  if (isAbsoluteOsPath(basePath)) {
    if (hasLineAnchor) return 'file';
    if (hasTrailingSlash) return 'folder';
    const noScheme = safeDecode(normalized).replace(/^file:\/\/\/?/i, '');
    const lastSegment = noScheme.split('/').filter(Boolean).pop() ?? '';
    if (!lastSegment || lastSegment === '.' || lastSegment === '..') return 'folder';
    if (
      BARE_FILE_EXT_REGEX.test(lastSegment) ||
      EXTENSIONLESS_FILE_NAMES.has(lastSegment.toLowerCase()) ||
      (lastSegment.includes('.') && !lastSegment.startsWith('.'))
    ) {
      return 'file';
    }
    return 'folder';
  }

  // Reject unanchored leading `/` paths (e.g. `/api/v1/users`, `/settings/profile`) in plain/code
  if (normalized.startsWith('/')) {
    if (context !== 'href') return null;
    if (hasLineAnchor) return 'file';
    if (hasTrailingSlash) return 'folder';
    const lastSeg = normalized.split('/').filter(Boolean).pop() ?? '';
    if (BARE_FILE_EXT_REGEX.test(lastSeg) || EXTENSIONLESS_FILE_NAMES.has(lastSeg.toLowerCase())) {
      return 'file';
    }
    return null;
  }

  const rawSegments = normalized.split('/').filter((s) => s.length > 0);
  if (rawSegments.length === 0) return null;
  const firstSegment = rawSegments[0];
  const firstLower = firstSegment.toLowerCase();
  const lastSegment = rawSegments[rawSegments.length - 1];
  const lastLower = lastSegment.toLowerCase();

  // Check if it's clearly a file by extension or well-known extensionless filename
  if (!hasTrailingSlash) {
    if (BARE_FILE_EXT_REGEX.test(lastSegment)) {
      if (rawSegments.some((seg) => seg !== '.' && seg !== '..' && !VALID_FALLBACK_SEGMENT_RE.test(seg))) {
        return null;
      }
      return 'file';
    }
    if (
      EXTENSIONLESS_FILE_NAMES.has(lastLower) &&
      (firstSegment === '.' || firstSegment === '..' || TRAILING_SLASH_CODE_ROOT_DIRS.has(firstLower))
    ) {
      return 'file';
    }
  }

  if (hasLineAnchor) return null;

  // Reject git branches (`feat/linux-port-and-remote-nodes`, `origin/main`, etc.)
  if (GIT_BRANCH_PREFIXES.has(firstLower)) return null;

  // Every segment must be a clean filesystem identifier (rejects Spanish accents, spaces, operators)
  const effectiveSegments = rawSegments.filter((seg) => seg !== '.' && seg !== '..');
  if (effectiveSegments.length === 0) return null;
  if (effectiveSegments.some((seg) => !VALID_FALLBACK_SEGMENT_RE.test(seg))) return null;

  // Reject all-caps abbreviation pairs like UI/UX, API/IPC, CPU/RAM
  if (effectiveSegments.every((seg) => /^[A-Z0-9]{1,5}$/.test(seg))) return null;

  // Dotted last segments without trailing slash look like files/versions, not folders.
  // With an explicit trailing slash (e.g. `src/v1.0/` or `v1.0/`), treat as folder.
  if (!hasTrailingSlash && lastSegment.includes('.') && !lastSegment.startsWith('.')) return null;
  if (!hasTrailingSlash && EXTENSIONLESS_FILE_NAMES.has(lastLower)) return null;

  const hasExplicitRelative = normalized.startsWith('./') || normalized.startsWith('../');
  const hasDotFolderRoot = firstSegment.startsWith('.') && firstSegment.length > 1 && firstSegment !== '..';

  if (hasExplicitRelative || hasDotFolderRoot) {
    return 'folder';
  }

  if (hasTrailingSlash) {
    if (TRAILING_SLASH_CODE_ROOT_DIRS.has(firstLower)) {
      return 'folder';
    }
    if (
      (context === 'code' || context === 'href') &&
      effectiveSegments.length === 1 &&
      /^[a-z][a-z0-9._-]{1,}$/.test(effectiveSegments[0])
    ) {
      return 'folder';
    }
    return null;
  }

  // Without trailing slash, only unambiguous source roots qualify as fallback folders
  if (UNAMBIGUOUS_CODE_ROOT_DIRS.has(firstLower) && effectiveSegments.length >= 2) {
    return 'folder';
  }

  return null;
}

export function classifyChatPathCandidate(
  text: string,
  options?: {
    entries?: WorkspaceEntriesSnapshot;
    context?: 'plain' | 'code' | 'href';
  },
): ChatPathKind | null {
  const entries = options?.entries ?? EMPTY_WORKSPACE_ENTRIES;
  const context = options?.context ?? 'plain';

  let trimmed = text.trim();
  if (!trimmed || trimmed.length > 1024 || /[\r\n]/.test(trimmed)) return null;
  trimmed = trimmed.replace(/^['"`]+|['"`]+$/g, '').trim();
  trimmed = splitTrailingPathPunctuation(trimmed).path;
  if (!trimmed) return null;

  if (/^(?:https?|sidecar|mailto|tel|data|javascript|ws|wss|ftp|thread|model|agent|terminal):/i.test(trimmed)) {
    return null;
  }

  if (context !== 'href') {
    if (GLOB_OR_OPERATOR_RE.test(trimmed)) return null;
    if (REGEX_LITERAL_RE.test(trimmed)) return null;
    if (/^\/[a-z0-9_-]+$/i.test(trimmed)) return null;
    if (NUMERIC_OR_UNIT_RATIO_RE.test(trimmed)) return null;
    if (/\s/.test(trimmed) && !isAbsoluteOsPath(trimmed)) {
      if (!(context === 'code' && entries.loaded)) return null;
    }
  }

  const { basePath, hasLineAnchor } = stripLineAnchor(trimmed);
  if (!basePath) return null;

  const hasExplicitSep = /[\\/]/.test(basePath);
  const hasTrailingSlash = /[\\/]$/.test(basePath);
  const norm = normalizeRelativeLookup(basePath);

  if (context !== 'href') {
    if (SCOPED_PACKAGE_RE.test(basePath)) {
      if (!(entries.loaded && (entries.folderSet.has(norm) || entries.fileSet.has(norm)))) {
        return null;
      }
    }
    if (MIME_PREFIX_RE.test(basePath)) {
      if (!(entries.loaded && (entries.folderSet.has(norm) || entries.fileSet.has(norm)))) {
        return null;
      }
    }
  }

  // Absolute OS paths (file://, C:\..., /Users/...)
  if (isAbsoluteOsPath(basePath)) {
    if (entries.loaded && entries.rootPath) {
      const absNorm = normalizeAbsoluteForRootCompare(basePath);
      if (absNorm === entries.rootPath) {
        return hasLineAnchor ? null : 'folder';
      }
      if (absNorm.startsWith(`${entries.rootPath}/`)) {
        const rel = absNorm.slice(entries.rootPath.length + 1);
        if (!hasLineAnchor && entries.folderSet.has(rel)) return 'folder';
        if (!hasTrailingSlash && entries.fileSet.has(rel)) return 'file';
        if (!entries.truncated && context !== 'href') return null;
      } else {
        const fallbackKind = classifyFallbackPath(basePath, hasLineAnchor, context);
        if (fallbackKind === 'file') return 'file';
        return context === 'href' ? fallbackKind : null;
      }
    }
    return classifyFallbackPath(basePath, hasLineAnchor, context);
  }

  // Workspace-verified classification (ground truth from list_workspace_entries)
  if (entries.loaded) {
    const strippedRoot =
      entries.rootNameLower && norm.startsWith(`${entries.rootNameLower}/`)
        ? norm.slice(entries.rootNameLower.length + 1)
        : null;

    // 1. Verified workspace folders (require explicit separator in plain/code; never bare words)
    if (!hasLineAnchor && (hasExplicitSep || context === 'href')) {
      if (entries.folderSet.has(norm) || (strippedRoot && entries.folderSet.has(strippedRoot))) {
        return 'folder';
      }
      if (entries.rootNameLower && norm === entries.rootNameLower && (hasTrailingSlash || context === 'href')) {
        return 'folder';
      }
      if (norm.includes('/') && entries.folderSuffixSet.has(norm)) {
        return 'folder';
      }
    }

    // 2. Verified workspace files
    if (!hasTrailingSlash) {
      if (entries.fileSet.has(norm) || (strippedRoot && entries.fileSet.has(strippedRoot))) {
        return 'file';
      }
      if (norm.includes('/') && entries.fileSuffixSet.has(norm)) {
        return 'file';
      }
      if (
        !norm.includes('/') &&
        (BARE_FILE_EXT_REGEX.test(basePath) || EXTENSIONLESS_FILE_NAMES.has(norm)) &&
        entries.fileBasenameSet.has(norm)
      ) {
        return 'file';
      }
    }

    // 3. Newly created source file under a verified top-level folder (before cache TTL refreshes)
    if (!hasTrailingSlash && hasExplicitSep) {
      const normalizedSlashes = basePath.replace(/\\/g, '/').replace(/^\.\//, '');
      const segments = normalizedSlashes.split('/').filter(Boolean);
      const firstLower = segments[0]?.toLowerCase() ?? '';
      const lastSegment = segments[segments.length - 1] ?? '';
      if (
        segments.length >= 2 &&
        entries.topLevelFolderSet.has(firstLower) &&
        BARE_FILE_EXT_REGEX.test(lastSegment)
      ) {
        return 'file';
      }
    }

    // 4. Truncated giant repo fallback: require strong structural evidence (trailing slash,
    // explicit relative prefix, >= 3 segments, or file extension) so prose pairs like
    // `server/client` or `public/private` are never misclassified as folders.
    if (entries.truncated && hasExplicitSep) {
      const normalizedSlashes = basePath.replace(/\\/g, '/');
      const cleaned = normalizedSlashes.replace(/^\.{1,2}\//, '');
      const segments = cleaned.split('/').filter(Boolean);
      const firstLower = segments[0]?.toLowerCase() ?? '';
      const lastSegment = segments[segments.length - 1] ?? '';
      const isUnderKnownTopLevel =
        normalizedSlashes.startsWith('./') ||
        normalizedSlashes.startsWith('../') ||
        entries.topLevelFolderSet.has(firstLower);
      if (isUnderKnownTopLevel) {
        const looksLikeFile = !hasTrailingSlash && BARE_FILE_EXT_REGEX.test(lastSegment);
        const strongFolderSignal =
          hasTrailingSlash ||
          normalizedSlashes.startsWith('./') ||
          normalizedSlashes.startsWith('../') ||
          segments.length >= 3;
        if (looksLikeFile || strongFolderSignal) {
          return classifyFallbackPath(basePath, hasLineAnchor, context);
        }
      }
    }

    // 5. Explicit markdown link `[label](href)` fallback (even if not yet indexed)
    if (context === 'href' && isFileHref(basePath)) {
      if (hasLineAnchor) return 'file';
      if (hasTrailingSlash) return 'folder';
      const fallbackKind = classifyFallbackPath(basePath, hasLineAnchor, 'href');
      return fallbackKind ?? 'file';
    }

    return null;
  }

  // Fallback when workspace index has not loaded yet or no workspaceId is bound
  return classifyFallbackPath(basePath, hasLineAnchor, context);
}

export function isLikelyFolderPath(
  text: string,
  entriesOrFolders?: WorkspaceEntriesSnapshot | ReadonlySet<string>,
): boolean {
  if (entriesOrFolders && 'loaded' in entriesOrFolders) {
    return classifyChatPathCandidate(text, { entries: entriesOrFolders, context: 'href' }) === 'folder';
  }
  const knownFolders = entriesOrFolders;
  let trimmed = text.trim().replace(/^['"`]+|['"`]+$/g, '').trim();
  if (!trimmed) return false;
  trimmed = splitTrailingPathPunctuation(trimmed).path;
  if (!trimmed) return false;
  if (LINE_ANCHOR_SUFFIX_RE.test(trimmed)) return false;
  if (knownFolders && knownFolders.size > 0) {
    const lookup = normalizeRelativeLookup(trimmed);
    if (lookup && knownFolders.has(lookup)) return true;
  }
  return classifyChatPathCandidate(trimmed, { context: 'href' }) === 'folder';
}

export function isFilePathCandidate(
  text: string,
  entries?: WorkspaceEntriesSnapshot,
): boolean {
  return classifyChatPathCandidate(text, { entries, context: 'plain' }) !== null;
}
