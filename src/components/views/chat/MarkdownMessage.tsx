import React, { useContext, useMemo, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { getCachedMarkdownTree } from './markdownCache';
import { CheckIcon, CopyIcon, FolderIcon } from './ChatIcons';
import { openFileInRightDock } from '../../../lib/filePreviewNav';
import {
  EMPTY_WORKSPACE_ENTRIES,
  useWorkspaceEntries,
  type WorkspaceEntriesSnapshot,
} from '../../../lib/workspaceEntriesCache';
import { openSidecarInRightDock, parseSidecarUri } from '../../../lib/sidecarNav';
import {
  getOpenLinksInBuiltInBrowser,
  openBrowserInRightDock,
} from '../../../lib/terminalLinkNav';
import { MermaidDiagram } from '../../ui/MermaidDiagram';
import { toast } from '../../../lib/toast';
import { getAppLocale, translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { chatViewCoreMessages } from '../../../lib/i18n/messages/chatViewCore';

const MarkdownWorkspaceContext = React.createContext<string | null>(null);
const MarkdownWorkspaceEntriesContext =
  React.createContext<WorkspaceEntriesSnapshot>(EMPTY_WORKSPACE_ENTRIES);
const MarkdownInTableContext = React.createContext<boolean>(false);
const REMARK_PLUGINS = [remarkGfm];
const identityUrlTransform = (url: string) => url;

const SOFT_BREAK_MIN_LENGTH = 16;
const SOFT_BREAK_SPLIT_REGEX = /([/\\._:?&=]+)/;

/**
 * Inserts non-text `<wbr />` soft-break opportunities after path/URL/identifier delimiters
 * inside long table-cell tokens so CSS table auto-layout wraps cleanly on resize without
 * inflating `min-content`, splitting short words, or altering copied text.
 */
function renderTokenWithSoftBreaks(text: string, keyPrefix: string | number): React.ReactNode {
  if (text.length <= SOFT_BREAK_MIN_LENGTH || !SOFT_BREAK_SPLIT_REGEX.test(text)) {
    return text;
  }
  const parts = text.split(SOFT_BREAK_SPLIT_REGEX);
  if (parts.length <= 1) return text;
  const hasPathSlash = /[/\\]/.test(text);
  const nodes: React.ReactNode[] = [];
  for (let idx = 0; idx < parts.length; idx += 1) {
    const segment = parts[idx];
    if (!segment) continue;
    nodes.push(segment);
    const isDelimiter = idx % 2 === 1;
    const nextSegment = parts[idx + 1];
    if (!isDelimiter || !nextSegment) continue;
    // Keep short trailing file extensions (.tsx, .css, .json) attached to the filename
    // when earlier path slashes already provide clean wrap points.
    const isTrailingFileExt =
      hasPathSlash &&
      segment === '.' &&
      idx === parts.length - 2 &&
      nextSegment.length <= 5;
    if (!isTrailingFileExt) {
      nodes.push(<wbr key={`${keyPrefix}-wbr-${idx}`} />);
    }
  }
  return nodes;
}

const BARE_FILE_EXT_REGEX =
  /^[a-zA-Z0-9_.-]+\.(?:tsx|ts|jsx|json|js|mdx|md|rs|toml|css|scss|html|py|go|ya?ml|sh|bat|cmd|sql|xml|env|log|png|jpe?g|gif|webp|svg|ico|bmp|tiff?|avif|pdf|mp4|m4v|webm|mov|ogv|mkv|avi|mp3|wav|ogg|oga|opus|m4a|aac|flac)(?::\d+(?::\d+)?)?$/i;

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

function splitTrailingPathPunctuation(raw: string): { path: string; trailing: string } {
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

function hasActiveTextSelection(): boolean {
  if (typeof window === 'undefined' || typeof window.getSelection !== 'function') {
    return false;
  }
  const selection = window.getSelection();
  return Boolean(selection && !selection.isCollapsed && selection.toString().trim().length > 0);
}

const KNOWN_CODE_ROOT_DIRS = new Set([
  'src',
  'src-tauri',
  'app',
  'apps',
  'packages',
  'crates',
  'docs',
  'odd',
  'scripts',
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
  'template-packs',
  'cmd',
  'internal',
  'pkg',
  'android',
  'ios',
  'web',
  'mobile',
  'bin',
  'vendor',
  'migrations',
  'locales',
  'i18n',
  'fixtures',
  'examples',
  'benchmarks',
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
const LINE_ANCHOR_SUFFIX_RE = /(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)$/i;
const NUMERIC_OR_UNIT_RATIO_RE =
  /^(?:\d+(?:[./]\d+)+|\d+[a-z%]*\/\d+[a-z%]*|(?:[tvs]\d+|\d+)(?:\/(?:[tvs]\d+|\d+|n))+)$/i;
const VALID_FALLBACK_SEGMENT_RE = /^[a-zA-Z0-9_.-]+$/;

export type ChatPathKind = 'folder' | 'file';

function stripLineAnchor(text: string): { basePath: string; hasLineAnchor: boolean } {
  const stripped = text.replace(LINE_ANCHOR_SUFFIX_RE, '');
  return { basePath: stripped, hasLineAnchor: stripped !== text };
}

function normalizeRelativeLookup(text: string): string {
  return text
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
  let clean = text
    .trim()
    .replace(/^['"`]+|['"`]+$/g, '')
    .trim()
    .replace(/^file:\/\/\/?/i, '')
    .replace(/\\/g, '/');
  if (/^\/[a-zA-Z]:\//.test(clean)) {
    clean = clean.slice(1);
  }
  return clean.replace(/^\/\/\?\//, '').replace(/\/+$/, '').toLowerCase();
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
    const noScheme = normalized.replace(/^file:\/\/\/?/i, '');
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
    if (EXTENSIONLESS_FILE_NAMES.has(lastLower) && (firstSegment === '.' || firstSegment === '..' || KNOWN_CODE_ROOT_DIRS.has(firstLower))) {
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

  // Last segment must not look like a dotted file
  if (lastSegment.includes('.') && !lastSegment.startsWith('.')) return null;
  if (EXTENSIONLESS_FILE_NAMES.has(lastLower)) return null;

  const hasExplicitRelative = normalized.startsWith('./') || normalized.startsWith('../');
  const hasDotFolderRoot = firstSegment.startsWith('.') && firstSegment.length > 1 && firstSegment !== '..';
  const hasKnownRoot = KNOWN_CODE_ROOT_DIRS.has(firstLower);

  if (hasExplicitRelative || hasDotFolderRoot || hasKnownRoot) {
    return 'folder';
  }

  // Single lowercase folder token with explicit trailing slash inside inline code or href (e.g. `my-folder/`)
  if (
    hasTrailingSlash &&
    (context === 'code' || context === 'href') &&
    effectiveSegments.length === 1 &&
    /^[a-z][a-z0-9._-]{1,}$/.test(effectiveSegments[0])
  ) {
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
        // External path outside active workspace: only files are supported by resolve_link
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

    // 4. Truncated giant repo fallback: require verified top-level root or explicit relative prefix
    if (entries.truncated && hasExplicitSep) {
      const normalizedSlashes = basePath.replace(/\\/g, '/');
      const firstLower = normalizedSlashes.replace(/^\.{1,2}\//, '').split('/')[0]?.toLowerCase() ?? '';
      if (
        normalizedSlashes.startsWith('./') ||
        normalizedSlashes.startsWith('../') ||
        entries.topLevelFolderSet.has(firstLower)
      ) {
        return classifyFallbackPath(basePath, hasLineAnchor, context);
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

const PATH_REGEX = /((?:(?:https?|file|sidecar):\/\/[^\s"'`<>]+|[a-zA-Z]:[\\/][^\s"'`<>()[\]]*|\/[a-zA-Z0-9_@.-]+\/[^\s"'`<>()[\]]*|(?:\.{1,2}[\\/]|[a-zA-Z0-9_@.-]+[\\/])[^\s"'`<>()[\]]*|[a-zA-Z0-9_.-]+\.(?:tsx|ts|jsx|json|js|mdx|md|rs|toml|css|scss|html|py|go|ya?ml|sh|bat|cmd|sql|xml|env|log|png|jpe?g|gif|webp|svg|ico|bmp|tiff?|avif|pdf|mp4|m4v|webm|mov|ogv|mkv|avi|mp3|wav|ogg|oga|opus|m4a|aac|flac)(?::\d+(?::\d+)?)?))/gi;

function renderPlainTextWithPaths(
  text: string,
  baseKey: string | number,
  workspaceId?: string | null,
  inTable = false,
  locale: AppLocale = getAppLocale(),
  workspaceEntries: WorkspaceEntriesSnapshot = EMPTY_WORKSPACE_ENTRIES,
): React.ReactNode {
  const parts = text.split(PATH_REGEX);
  if (parts.length <= 1) return text;
  let matchedAny = false;
  const nodes = parts.map((part, pIdx) => {
    const kind = classifyChatPathCandidate(part, { entries: workspaceEntries, context: 'plain' });
    if (kind) {
      matchedAny = true;
      const { path: pathToken, trailing } = splitTrailingPathPunctuation(part);
      const cleanCandidate = pathToken.replace(/^['"`]+|['"`]+$/g, '').trim();
      const folderHint = kind === 'folder';
      const pathNode = (
        <span
          key={`${baseKey}-p-${pIdx}`}
          className={folderHint ? 'md-path md-path--folder' : 'md-path'}
          data-path-kind={kind}
          title={
            folderHint
              ? translate(chatViewCoreMessages, 'clickOpenFolder', undefined, locale)
              : translate(chatViewCoreMessages, 'clickOpenFile', undefined, locale)
          }
          onClick={(e) => {
            if (e.button === 0 && !e.altKey && !e.shiftKey && !hasActiveTextSelection()) {
              e.preventDefault();
              e.stopPropagation();
              openFileInRightDock({
                candidate: cleanCandidate,
                workspaceId: workspaceId || null,
              });
            }
          }}
        >
          {folderHint ? (
            <FolderIcon size={12} className="md-path__folder-icon" aria-hidden="true" />
          ) : null}
          {inTable ? renderTokenWithSoftBreaks(pathToken, `${baseKey}-pw-${pIdx}`) : pathToken}
        </span>
      );
      if (!trailing) return pathNode;
      return (
        <React.Fragment key={`${baseKey}-pf-${pIdx}`}>
          {pathNode}
          {trailing}
        </React.Fragment>
      );
    }
    return part;
  });
  return matchedAny ? nodes : text;
}

function withPaths(
  children: React.ReactNode,
  workspaceId?: string | null,
  locale: AppLocale = getAppLocale(),
  workspaceEntries: WorkspaceEntriesSnapshot = EMPTY_WORKSPACE_ENTRIES,
): React.ReactNode {
  return React.Children.map(children, (child, i) => {
    if (typeof child === 'string') {
      return renderPlainTextWithPaths(child, i, workspaceId, false, locale, workspaceEntries);
    }
    if (
      React.isValidElement<{ children?: React.ReactNode }>(child) &&
      typeof child.type === 'string' &&
      child.type !== 'code' &&
      child.type !== 'pre' &&
      child.type !== 'a' &&
      child.type !== 'button' &&
      child.props.children !== undefined
    ) {
      return React.cloneElement(
        child,
        undefined,
        withPaths(child.props.children, workspaceId, locale, workspaceEntries),
      );
    }
    return child;
  });
}

const TABLE_BR_REGEX = /(<br\s*\/?>)/gi;

/** Converts literal `<br>` tags inside GFM table cells into `<br />` elements while preserving code spans and file-path links. */
function withTableCellFormatting(
  children: React.ReactNode,
  workspaceId?: string | null,
  locale: AppLocale = getAppLocale(),
  workspaceEntries: WorkspaceEntriesSnapshot = EMPTY_WORKSPACE_ENTRIES,
): React.ReactNode {
  return React.Children.map(children, (child, i) => {
    if (typeof child === 'string') {
      if (!/<br\s*\/?>/i.test(child)) {
        return renderPlainTextWithPaths(child, i, workspaceId, true, locale, workspaceEntries);
      }
      return child.split(TABLE_BR_REGEX).map((part, pIdx) => {
        if (!part) return null;
        if (/^<br\s*\/?>$/i.test(part)) {
          return <br key={`${i}-br-${pIdx}`} />;
        }
        return renderPlainTextWithPaths(part, `${i}-t-${pIdx}`, workspaceId, true, locale, workspaceEntries);
      });
    }
    if (
      React.isValidElement<{ children?: React.ReactNode }>(child) &&
      typeof child.type === 'string' &&
      child.type !== 'code' &&
      child.type !== 'pre' &&
      child.type !== 'a' &&
      child.props.children !== undefined
    ) {
      return React.cloneElement(
        child,
        undefined,
        withTableCellFormatting(child.props.children, workspaceId, locale, workspaceEntries),
      );
    }
    return child;
  });
}

const USER_INLINE_LINK_OR_CODE_RE = /(\[[^\]\n]+\]\([^)\n]+\)|`[^`\n]+`)/g;

/**
 * Renders user bubble text with clickable folder/file mentions (`[label](path)`),
 * inline code paths, and plain-text paths while keeping non-path prose untouched.
 */
export function renderInteractiveUserText(
  text: string,
  baseKey: string | number,
  workspaceId?: string | null,
  locale: AppLocale = getAppLocale(),
  workspaceEntries: WorkspaceEntriesSnapshot = EMPTY_WORKSPACE_ENTRIES,
): React.ReactNode {
  if (!text) return text;
  const segments = text.split(USER_INLINE_LINK_OR_CODE_RE);
  let hasInteractive = false;

  const rendered = segments.map((segment, idx) => {
    if (!segment) return null;

    if (segment.startsWith('[') && segment.endsWith(')')) {
      const linkMatch = /^\[([^\]\n]+)\]\(([^)\n]+)\)$/.exec(segment);
      if (linkMatch) {
        const label = linkMatch[1];
        const href = linkMatch[2].trim();
        if (isFileHref(href)) {
          hasInteractive = true;
          const folderHint = isLikelyFolderPath(href, workspaceEntries);
          return (
            <button
              key={`${baseKey}-ul-${idx}`}
              type="button"
              className={
                folderHint
                  ? 'chat-user-path-link chat-user-path-link--folder'
                  : 'chat-user-path-link'
              }
              data-path-kind={folderHint ? 'folder' : 'file'}
              title={
                folderHint
                  ? translate(chatViewCoreMessages, 'clickOpenFolder', undefined, locale)
                  : translate(chatViewCoreMessages, 'clickOpenFile', undefined, locale)
              }
              onClick={(e) => {
                if (!hasActiveTextSelection()) {
                  e.preventDefault();
                  e.stopPropagation();
                  openFileInRightDock({
                    candidate: href,
                    workspaceId: workspaceId || null,
                  });
                }
              }}
            >
              {folderHint ? (
                <FolderIcon size={12} className="md-path__folder-icon" aria-hidden="true" />
              ) : null}
              <span>{label}</span>
            </button>
          );
        }
      }
    }

    if (segment.startsWith('`') && segment.endsWith('`') && segment.length > 2) {
      const inner = segment.slice(1, -1);
      const kind = classifyChatPathCandidate(inner, { entries: workspaceEntries, context: 'code' });
      if (kind) {
        hasInteractive = true;
        const folderHint = kind === 'folder';
        return (
          <code
            key={`${baseKey}-uc-${idx}`}
            className={`md-inline-code md-inline-code--path${folderHint ? ' md-inline-code--folder' : ''}`}
            data-path-kind={kind}
            title={
              folderHint
                ? translate(chatViewCoreMessages, 'clickOpenFolder', undefined, locale)
                : translate(chatViewCoreMessages, 'clickOpenFile', undefined, locale)
            }
            onClick={(e) => {
              if (e.button === 0 && !e.altKey && !e.shiftKey && !hasActiveTextSelection()) {
                e.preventDefault();
                e.stopPropagation();
                openFileInRightDock({
                  candidate: splitTrailingPathPunctuation(inner.trim()).path,
                  workspaceId: workspaceId || null,
                });
              }
            }}
          >
            {folderHint ? (
              <FolderIcon size={12} className="md-path__folder-icon" aria-hidden="true" />
            ) : null}
            {inner}
          </code>
        );
      }
      return segment;
    }

    const withPlainPaths = renderPlainTextWithPaths(
      segment,
      `${baseKey}-up-${idx}`,
      workspaceId,
      false,
      locale,
      workspaceEntries,
    );
    if (withPlainPaths !== segment) {
      hasInteractive = true;
    }
    return withPlainPaths;
  });

  return hasInteractive ? rendered : text;
}

const CodeBlock: React.FC<{ lang: string; code: string }> = ({ lang, code }) => {
  const { t } = useMessages(chatViewCoreMessages);
  const [copied, setCopied] = useState(false);
  const resolvedLang = lang || t('codeBlockFallbackLang');
  return (
    <div className="md-codeblock">
      <div className="md-codeblock__bar">
        <span className="md-codeblock__lang">{resolvedLang}</span>
        <button
          type="button"
          className="md-codeblock__copy"
          onClick={() => {
            void toast.copy(code, t('copiedCodeBlockToast', { lang: resolvedLang }));
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          }}
        >
          {copied ? <CheckIcon size={12} style={{ color: 'var(--status-running)' }} /> : <CopyIcon size={12} />}
          <span>{copied ? t('copied') : t('copy')}</span>
        </button>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
};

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

function extractNodeText(node: React.ReactNode): string | undefined {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    const joined = node.map(extractNodeText).filter(Boolean).join('');
    return joined || undefined;
  }
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractNodeText(node.props.children);
  }
  return undefined;
}

// Keep ReactMarkdown component identities stable across renders so updating text or
// toggling citation state never unmounts/remounts paragraph DOM nodes during selection.
const MarkdownP: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
  const { locale } = useMessages(chatViewCoreMessages);
  const workspaceId = useContext(MarkdownWorkspaceContext);
  const workspaceEntries = useContext(MarkdownWorkspaceEntriesContext);
  return <p>{withPaths(children, workspaceId, locale, workspaceEntries)}</p>;
};

const MarkdownLi: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
  const { locale } = useMessages(chatViewCoreMessages);
  const workspaceId = useContext(MarkdownWorkspaceContext);
  const workspaceEntries = useContext(MarkdownWorkspaceEntriesContext);
  return <li>{withPaths(children, workspaceId, locale, workspaceEntries)}</li>;
};

const MarkdownTd: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
  const { locale } = useMessages(chatViewCoreMessages);
  const workspaceId = useContext(MarkdownWorkspaceContext);
  const workspaceEntries = useContext(MarkdownWorkspaceEntriesContext);
  return <td>{withTableCellFormatting(children, workspaceId, locale, workspaceEntries)}</td>;
};

const MarkdownTh: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
  const { locale } = useMessages(chatViewCoreMessages);
  const workspaceId = useContext(MarkdownWorkspaceContext);
  const workspaceEntries = useContext(MarkdownWorkspaceEntriesContext);
  return <th>{withTableCellFormatting(children, workspaceId, locale, workspaceEntries)}</th>;
};

function createPathHeading(Tag: 'h1' | 'h2' | 'h3' | 'h4'): React.FC<{ children?: React.ReactNode }> {
  const HeadingComponent: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
    const { locale } = useMessages(chatViewCoreMessages);
    const workspaceId = useContext(MarkdownWorkspaceContext);
    const workspaceEntries = useContext(MarkdownWorkspaceEntriesContext);
    return <Tag>{withPaths(children, workspaceId, locale, workspaceEntries)}</Tag>;
  };
  HeadingComponent.displayName = `Markdown${Tag.toUpperCase()}`;
  return HeadingComponent;
}

const MarkdownH1 = createPathHeading('h1');
const MarkdownH2 = createPathHeading('h2');
const MarkdownH3 = createPathHeading('h3');
const MarkdownH4 = createPathHeading('h4');

const MarkdownBlockquote: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
  const { locale } = useMessages(chatViewCoreMessages);
  const workspaceId = useContext(MarkdownWorkspaceContext);
  const workspaceEntries = useContext(MarkdownWorkspaceEntriesContext);
  return <blockquote>{withPaths(children, workspaceId, locale, workspaceEntries)}</blockquote>;
};

const MarkdownTable: React.FC<{ children?: React.ReactNode }> = ({ children }) => (
  <MarkdownInTableContext.Provider value={true}>
    <div className="md-table-anchor">
      <div className="md-table-wrap">
        <table>{children}</table>
      </div>
    </div>
  </MarkdownInTableContext.Provider>
);

const MarkdownA: React.FC<{ href?: string; children?: React.ReactNode }> = ({
  href = '',
  children,
}) => {
  const { t } = useMessages(chatViewCoreMessages);
  const workspaceId = useContext(MarkdownWorkspaceContext);
  const workspaceEntries = useContext(MarkdownWorkspaceEntriesContext);
  const inTable = useContext(MarkdownInTableContext);
  const trimmedHref = href.trim();
  if (trimmedHref.toLowerCase().startsWith('sidecar://')) {
    const parsed = parseSidecarUri(trimmedHref);
    const rawLabel = extractNodeText(children)?.trim();
    const cleanTitle =
      rawLabel && !rawLabel.toLowerCase().startsWith('sidecar://') ? rawLabel : undefined;

    return (
      <button
        type="button"
        className="md-sidecar-pill"
        data-sidecar-uri={trimmedHref}
        title={
          parsed
            ? t('openSidecarTitle', { id: parsed.sidecarId, path: parsed.viewPath })
            : t('openExtensionPanel')
        }
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!parsed) return;
          openSidecarInRightDock({
            sidecarId: parsed.sidecarId,
            viewPath: parsed.viewPath,
            title: cleanTitle,
            workspaceId: workspaceId || null,
          });
        }}
      >
        <span className="md-sidecar-pill__dot" aria-hidden="true" />
        <span className="md-sidecar-pill__label">{children}</span>
      </button>
    );
  }

  const isFile = isFileHref(href);
  const folderHint = isFile && isLikelyFolderPath(href, workspaceEntries);
  const renderedChildren =
    inTable && typeof children === 'string' && !/\s/.test(children)
      ? renderTokenWithSoftBreaks(children, 'link')
      : children;
  return (
    <a
      href={href}
      className={folderHint ? 'md-link--folder' : undefined}
      data-path-kind={isFile ? (folderHint ? 'folder' : 'file') : undefined}
      title={
        isFile
          ? folderHint
            ? t('clickOpenFolder')
            : t('clickOpenFile')
          : undefined
      }
      target={isFile ? undefined : '_blank'}
      rel="noreferrer noopener"
      onClick={(e) => {
        if (isFile) {
          e.preventDefault();
          if (!hasActiveTextSelection()) {
            openFileInRightDock({
              candidate: href,
              workspaceId: workspaceId || null,
            });
          }
        } else if (
          href &&
          /^https?:\/\//i.test(href.trim()) &&
          getOpenLinksInBuiltInBrowser()
        ) {
          e.preventDefault();
          openBrowserInRightDock({
            url: href.trim(),
            workspaceId: workspaceId || null,
          });
        }
      }}
    >
      {folderHint ? (
        <FolderIcon size={12} className="md-path__folder-icon" aria-hidden="true" />
      ) : null}
      {renderedChildren}
    </a>
  );
};

const MarkdownPre: React.FC<{ children?: React.ReactNode }> = ({ children }) => <>{children}</>;

const MarkdownCode: React.FC<{ className?: string; children?: React.ReactNode }> = ({
  className,
  children,
}) => {
  const { t } = useMessages(chatViewCoreMessages);
  const workspaceId = useContext(MarkdownWorkspaceContext);
  const workspaceEntries = useContext(MarkdownWorkspaceEntriesContext);
  const inTable = useContext(MarkdownInTableContext);
  const raw = Array.isArray(children)
    ? children.map((part) => String(part ?? '')).join('')
    : String(children ?? '');
  const match = /language-([\w-]+)/.exec(className || '');
  const lang = (match?.[1] ?? '').toLowerCase();
  const isBlock = Boolean(match) || raw.includes('\n');
  if (isBlock) {
    if (lang === 'mermaid') {
      return <MermaidDiagram code={raw.replace(/\n$/, '')} />;
    }
    return <CodeBlock lang={match?.[1] ?? ''} code={raw.replace(/\n$/, '')} />;
  }
  const pathKind = classifyChatPathCandidate(raw, {
    entries: workspaceEntries,
    context: 'code',
  });
  const isPath = pathKind !== null;
  const folderHint = pathKind === 'folder';
  return (
    <code
      className={`md-inline-code${isPath ? ' md-inline-code--path' : ''}${
        folderHint ? ' md-inline-code--folder' : ''
      }`}
      data-path-kind={isPath ? (folderHint ? 'folder' : 'file') : undefined}
      title={
        isPath
          ? folderHint
            ? t('clickOpenFolder')
            : t('clickOpenFile')
          : undefined
      }
      onClick={
        isPath
          ? (e) => {
              if (e.button === 0 && !e.altKey && !e.shiftKey && !hasActiveTextSelection()) {
                e.preventDefault();
                e.stopPropagation();
                openFileInRightDock({
                  candidate: splitTrailingPathPunctuation(raw.trim()).path,
                  workspaceId: workspaceId || null,
                });
              }
            }
          : undefined
      }
    >
      {folderHint ? (
        <FolderIcon size={12} className="md-path__folder-icon" aria-hidden="true" />
      ) : null}
      {inTable ? renderTokenWithSoftBreaks(raw, 'code') : raw}
    </code>
  );
};

const MARKDOWN_COMPONENTS: Components = {
  p: MarkdownP,
  li: MarkdownLi,
  td: MarkdownTd,
  th: MarkdownTh,
  h1: MarkdownH1,
  h2: MarkdownH2,
  h3: MarkdownH3,
  h4: MarkdownH4,
  blockquote: MarkdownBlockquote,
  table: MarkdownTable,
  a: MarkdownA,
  pre: MarkdownPre,
  code: MarkdownCode,
};

export const MarkdownMessage: React.FC<{ text: string; workspaceId?: string | null; streaming?: boolean }> = React.memo(
  ({ text, workspaceId = null, streaming = false }) => {
    const workspaceEntries = useWorkspaceEntries(workspaceId);
    const renderedMarkdown = useMemo(() => {
      const build = () => ReactMarkdown({ remarkPlugins: REMARK_PLUGINS, urlTransform: identityUrlTransform, components: MARKDOWN_COMPONENTS, children: text });
      return streaming ? build() : getCachedMarkdownTree(text, build);
    }, [text, streaming]);
    return (
      <MarkdownWorkspaceContext.Provider value={workspaceId ?? null}>
        <MarkdownWorkspaceEntriesContext.Provider value={workspaceEntries}>
          <div className="md-body">{renderedMarkdown}</div>
        </MarkdownWorkspaceEntriesContext.Provider>
      </MarkdownWorkspaceContext.Provider>
    );
  },
);
MarkdownMessage.displayName = 'MarkdownMessage';
