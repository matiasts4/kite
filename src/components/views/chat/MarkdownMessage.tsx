import React, { useContext, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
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

export function isWorkspaceBareFolder(
  text: string,
  topLevelFolders?: ReadonlySet<string>,
): boolean {
  if (!topLevelFolders || topLevelFolders.size === 0) return false;
  const trimmed = text.trim().replace(/^['"`]+|['"`]+$/g, '').trim();
  const clean = splitTrailingPathPunctuation(trimmed).path;
  if (!clean || clean.length > 256 || /[\s/\\:?#]/.test(clean)) return false;
  return topLevelFolders.has(clean.toLowerCase());
}

export function isLikelyFolderPath(
  text: string,
  knownFolders?: ReadonlySet<string>,
): boolean {
  let trimmed = text.trim().replace(/^['"`]+|['"`]+$/g, '').trim();
  if (!trimmed) return false;
  trimmed = trimmed.replace(/^file:\/\/\/?/i, '');
  if (/(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)$/i.test(trimmed)) return false;
  if (knownFolders && knownFolders.size > 0) {
    const lookup = normalizeRelativeLookup(trimmed);
    if (lookup && knownFolders.has(lookup)) return true;
  }
  if (/[\\/]$/.test(trimmed)) return true;
  if (!/[\\/]/.test(trimmed)) return false;
  const lastSep = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  const base = trimmed.slice(lastSep + 1);
  if (!base || base === '.' || base === '..') return true;
  if (base.startsWith('.') || base.includes('.')) return false;
  return !EXTENSIONLESS_FILE_NAMES.has(base.toLowerCase());
}

export function isFilePathCandidate(text: string): boolean {
  let trimmed = text.trim();
  if (!trimmed || trimmed.length > 1024 || /[\r\n]/.test(trimmed)) return false;
  trimmed = trimmed.replace(/^['"`]+|['"`]+$/g, '').trim();
  trimmed = splitTrailingPathPunctuation(trimmed).path;
  if (!trimmed) return false;
  if (/^(?:https?|sidecar|mailto|tel|data|javascript):/i.test(trimmed)) return false;
  if (/^file:\/\//i.test(trimmed)) return true;
  if (/^[a-zA-Z]:[\\/]/.test(trimmed)) return true;
  if (/^\/[a-zA-Z0-9_@.-]+\//.test(trimmed)) return true;
  if (/^(\.{1,2}[\\/]|[a-zA-Z0-9_@.-]+[\\/])/.test(trimmed)) {
    if (/^\.{1,2}[\\/]$/.test(trimmed)) return false;
    if (/^\d+(?:\/\d+)+$/.test(trimmed)) return false;
    return true;
  }
  if (BARE_FILE_EXT_REGEX.test(trimmed)) return true;
  return false;
}

const PATH_REGEX = /((?:(?:https?|file|sidecar):\/\/[^\s"'`<>]+|[a-zA-Z]:[\\/][^\s"'`<>()]*|\/[a-zA-Z0-9_@.-]+\/[^\s"'`<>()]*|(?:\.{1,2}[\\/]|[a-zA-Z0-9_@.-]+[\\/])[^\s"'`<>()]*|[a-zA-Z0-9_.-]+\.(?:tsx|ts|jsx|json|js|mdx|md|rs|toml|css|scss|html|py|go|ya?ml|sh|bat|cmd|sql|xml|env|log|png|jpe?g|gif|webp|svg|ico|bmp|tiff?|avif|pdf|mp4|m4v|webm|mov|ogv|mkv|avi|mp3|wav|ogg|oga|opus|m4a|aac|flac)(?::\d+(?::\d+)?)?))/gi;

function renderPlainTextWithPaths(
  text: string,
  baseKey: string | number,
  workspaceId?: string | null,
  inTable = false,
  locale: AppLocale = getAppLocale(),
  knownFolders?: ReadonlySet<string>,
): React.ReactNode {
  const parts = text.split(PATH_REGEX);
  if (parts.length <= 1) return text;
  return parts.map((part, pIdx) => {
    if (isFilePathCandidate(part)) {
      const { path: pathToken, trailing } = splitTrailingPathPunctuation(part);
      const cleanCandidate = pathToken.replace(/^['"`]+|['"`]+$/g, '').trim();
      const folderHint = isLikelyFolderPath(cleanCandidate, knownFolders);
      const pathNode = (
        <span
          key={`${baseKey}-p-${pIdx}`}
          className={folderHint ? 'md-path md-path--folder' : 'md-path'}
          data-path-kind={folderHint ? 'folder' : 'file'}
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
}

function withPaths(
  children: React.ReactNode,
  workspaceId?: string | null,
  locale: AppLocale = getAppLocale(),
  knownFolders?: ReadonlySet<string>,
): React.ReactNode {
  return React.Children.map(children, (child, i) => {
    if (typeof child === 'string') {
      return renderPlainTextWithPaths(child, i, workspaceId, false, locale, knownFolders);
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
        withPaths(child.props.children, workspaceId, locale, knownFolders),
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
  knownFolders?: ReadonlySet<string>,
): React.ReactNode {
  return React.Children.map(children, (child, i) => {
    if (typeof child === 'string') {
      if (!/<br\s*\/?>/i.test(child)) {
        return renderPlainTextWithPaths(child, i, workspaceId, true, locale, knownFolders);
      }
      return child.split(TABLE_BR_REGEX).map((part, pIdx) => {
        if (!part) return null;
        if (/^<br\s*\/?>$/i.test(part)) {
          return <br key={`${i}-br-${pIdx}`} />;
        }
        return renderPlainTextWithPaths(part, `${i}-t-${pIdx}`, workspaceId, true, locale, knownFolders);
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
        withTableCellFormatting(child.props.children, workspaceId, locale, knownFolders),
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
          const folderHint = isLikelyFolderPath(href, workspaceEntries.folderSet);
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
      const isKnownBare = isWorkspaceBareFolder(inner, workspaceEntries.topLevelFolderSet);
      if (isFilePathCandidate(inner) || isKnownBare) {
        hasInteractive = true;
        const folderHint = isKnownBare || isLikelyFolderPath(inner, workspaceEntries.folderSet);
        return (
          <code
            key={`${baseKey}-uc-${idx}`}
            className={`md-inline-code md-inline-code--path${folderHint ? ' md-inline-code--folder' : ''}`}
            data-path-kind={folderHint ? 'folder' : 'file'}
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
      workspaceEntries.folderSet,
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
  return <p>{withPaths(children, workspaceId, locale, workspaceEntries.folderSet)}</p>;
};

const MarkdownLi: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
  const { locale } = useMessages(chatViewCoreMessages);
  const workspaceId = useContext(MarkdownWorkspaceContext);
  const workspaceEntries = useContext(MarkdownWorkspaceEntriesContext);
  return <li>{withPaths(children, workspaceId, locale, workspaceEntries.folderSet)}</li>;
};

const MarkdownTd: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
  const { locale } = useMessages(chatViewCoreMessages);
  const workspaceId = useContext(MarkdownWorkspaceContext);
  const workspaceEntries = useContext(MarkdownWorkspaceEntriesContext);
  return <td>{withTableCellFormatting(children, workspaceId, locale, workspaceEntries.folderSet)}</td>;
};

const MarkdownTh: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
  const { locale } = useMessages(chatViewCoreMessages);
  const workspaceId = useContext(MarkdownWorkspaceContext);
  const workspaceEntries = useContext(MarkdownWorkspaceEntriesContext);
  return <th>{withTableCellFormatting(children, workspaceId, locale, workspaceEntries.folderSet)}</th>;
};

function createPathHeading(Tag: 'h1' | 'h2' | 'h3' | 'h4'): React.FC<{ children?: React.ReactNode }> {
  const HeadingComponent: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
    const { locale } = useMessages(chatViewCoreMessages);
    const workspaceId = useContext(MarkdownWorkspaceContext);
    const workspaceEntries = useContext(MarkdownWorkspaceEntriesContext);
    return <Tag>{withPaths(children, workspaceId, locale, workspaceEntries.folderSet)}</Tag>;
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
  return <blockquote>{withPaths(children, workspaceId, locale, workspaceEntries.folderSet)}</blockquote>;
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
  const folderHint = isFile && isLikelyFolderPath(href, workspaceEntries.folderSet);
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
  const isKnownBareFolder = isWorkspaceBareFolder(raw, workspaceEntries.topLevelFolderSet);
  const isPath = isFilePathCandidate(raw) || isKnownBareFolder;
  const folderHint = isPath && (isKnownBareFolder || isLikelyFolderPath(raw, workspaceEntries.folderSet));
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

export const MarkdownMessage: React.FC<{ text: string; workspaceId?: string | null }> = React.memo(
  ({ text, workspaceId = null }) => {
    const workspaceEntries = useWorkspaceEntries(workspaceId);
    return (
      <MarkdownWorkspaceContext.Provider value={workspaceId ?? null}>
        <MarkdownWorkspaceEntriesContext.Provider value={workspaceEntries}>
          <div className="md-body">
            <ReactMarkdown
              remarkPlugins={REMARK_PLUGINS}
              urlTransform={identityUrlTransform}
              components={MARKDOWN_COMPONENTS}
            >
              {text}
            </ReactMarkdown>
          </div>
        </MarkdownWorkspaceEntriesContext.Provider>
      </MarkdownWorkspaceContext.Provider>
    );
  },
);
MarkdownMessage.displayName = 'MarkdownMessage';
