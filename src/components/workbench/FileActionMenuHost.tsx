import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Code2, Copy, ExternalLink, Eye, FileText, FolderOpen, FolderSearch, Globe } from 'lucide-react';
import {
  FILE_ACTION_MENU_EVENT,
  openFileInCenterWorkbench,
  openFolderInFiles,
  type FilePreviewRequest,
} from '../../lib/filePreviewNav';
import { isAbsoluteFilePath, parseFileTarget } from '../../lib/fileTarget';
import { getHtmlOpenTarget, isHtmlFilePath } from '../../lib/htmlPreviewPreference';
import {
  invokeCommand,
  isTauriEnvironment,
  openFileDefault,
  revealFile,
  startLocalHtmlPreview,
} from '../../lib/ipc';
import { getAppLocale } from '../../lib/i18n/core';
import { openBrowserInRightDock } from '../../lib/terminalLinkNav';
import type { ResolvedFileLink } from '../views/files/filesResolution';
import { writePathToClipboard } from '../views/files/FilePathCopyTrigger';
import './file-action-menu.css';

interface ActiveMenuState {
  req: FilePreviewRequest;
  x: number;
  y: number;
  resolvedKind?: 'file' | 'directory' | null;
  resolvedWorkspaceId?: string | null;
  resolvedRelativePath?: string | null;
}

const MENU_WIDTH = 228;
const MENU_HEIGHT = 180;
const VIEWPORT_MARGIN = 8;

function clampPosition(x: number, y: number): { x: number; y: number } {
  if (typeof window === 'undefined') return { x, y };
  return {
    x: Math.max(VIEWPORT_MARGIN, Math.min(x, window.innerWidth - MENU_WIDTH - VIEWPORT_MARGIN)),
    y: Math.max(VIEWPORT_MARGIN, Math.min(y, window.innerHeight - MENU_HEIGHT - VIEWPORT_MARGIN)),
  };
}

function getRevealLabel(isEs: boolean): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  if (/Macintosh|Mac OS X/i.test(ua)) return isEs ? 'Mostrar en Finder' : 'Reveal in Finder';
  if (/Linux/i.test(ua)) return isEs ? 'Abrir en gestor de archivos' : 'Open in File Manager';
  return isEs ? 'Mostrar en el Explorador' : 'Reveal in File Explorer';
}

function buildTargetParams(menu: ActiveMenuState): {
  workspaceId?: string | null;
  path?: string;
  relativePath?: string;
} {
  const { req, resolvedWorkspaceId, resolvedRelativePath } = menu;
  const parsed = parseFileTarget(req.candidate);
  const candidate = parsed.path;
  if (isAbsoluteFilePath(candidate)) {
    return { workspaceId: resolvedWorkspaceId ?? req.workspaceId ?? null, path: candidate };
  }
  return {
    workspaceId: resolvedWorkspaceId ?? req.workspaceId ?? null,
    relativePath: resolvedRelativePath || candidate,
  };
}

function formatActionError(err: unknown, fallback: string): string {
  if (typeof err === 'string' && err.trim()) return err.trim();
  if (err && typeof err === 'object' && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim()) return msg.trim();
  }
  return fallback;
}

export interface FileActionMenuHostProps {
  defaultWorkspaceId?: string | null;
}

/**
 * Global popover host triggered when clicking a file or folder link/chip in chat surfaces.
 * Files offer Open file, Reveal in File Explorer, and Open with default app.
 * Folders offer Open folder (reveals in Files tree) and Reveal in File Explorer.
 */
export const FileActionMenuHost: React.FC<FileActionMenuHostProps> = ({
  defaultWorkspaceId = null,
}) => {
  const [menu, setMenu] = useState<ActiveMenuState | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPointerRef = useRef<{ x: number; y: number }>({ x: 320, y: 240 });
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const clearCopiedTimer = useCallback(() => {
    if (copiedTimerRef.current) {
      clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = null;
    }
  }, []);

  const close = useCallback(() => {
    clearCopiedTimer();
    setCopiedPath(false);
    setActionError(null);
    setMenu(null);
  }, [clearCopiedTimer]);

  useEffect(() => clearCopiedTimer, [clearCopiedTimer]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const recordPointer = (e: MouseEvent | PointerEvent) => {
      if (e.clientX === 0 && e.clientY === 0) return;
      lastPointerRef.current = { x: e.clientX, y: e.clientY };
    };

    const onMenuEvent = (event: Event) => {
      const detail = (event as CustomEvent<FilePreviewRequest>).detail;
      if (!detail?.candidate?.trim()) return;
      const parsed = parseFileTarget(detail.candidate);
      if (!parsed.path) return;
      event.preventDefault();
      const rawPoint = detail.anchorPoint ?? lastPointerRef.current;
      const pos = clampPosition(rawPoint.x + 4, rawPoint.y + 8);
      const isDirHint = Boolean(detail.isDirectory) || /[\\/]$/.test(parsed.path);
      clearCopiedTimer();
      setCopiedPath(false);
      setActionError(null);
      setMenu({
        req: {
          ...detail,
          candidate: parsed.path,
          ...(isDirHint ? { isDirectory: true } : {}),
          line: detail.line ?? parsed.line ?? null,
          column: detail.column ?? parsed.column ?? null,
          workspaceId: detail.workspaceId ?? defaultWorkspaceId,
        },
        x: pos.x,
        y: pos.y,
        resolvedKind: null,
      });
    };

    window.addEventListener('pointerdown', recordPointer, true);
    window.addEventListener('click', recordPointer, true);
    window.addEventListener(FILE_ACTION_MENU_EVENT, onMenuEvent);
    return () => {
      window.removeEventListener('pointerdown', recordPointer, true);
      window.removeEventListener('click', recordPointer, true);
      window.removeEventListener(FILE_ACTION_MENU_EVENT, onMenuEvent);
    };
  }, [clearCopiedTimer, defaultWorkspaceId]);

  // Always probe the real filesystem when running in Tauri so heuristic guesses
  // (both file and directory) are corrected to ground truth and canonical paths are resolved.
  const menuCandidate = menu?.req.candidate ?? '';
  const menuWorkspaceId = menu?.req.workspaceId ?? null;
  const menuNeedsProbe = Boolean(menu && !menu.resolvedKind && isTauriEnvironment());
  useEffect(() => {
    if (!menuNeedsProbe || !menuCandidate) return undefined;
    let cancelled = false;
    const origin = menuWorkspaceId
      ? { kind: 'workspace' as const, workspaceId: menuWorkspaceId }
      : { kind: 'global' as const };
    void invokeCommand<ResolvedFileLink>('resolve_file_link', {
      supportedSchemaVersion: 1,
      origin,
      candidate: menuCandidate,
    })
      .then((resolved) => {
        if (cancelled || !resolved?.kind) return;
        setMenu((prev) => {
          if (!prev || prev.req.candidate !== menuCandidate) return prev;
          return {
            ...prev,
            resolvedKind: resolved.kind,
            resolvedWorkspaceId: resolved.workspaceId || prev.resolvedWorkspaceId,
            resolvedRelativePath:
              typeof resolved.relativePath === 'string'
                ? resolved.relativePath
                : prev.resolvedRelativePath,
          };
        });
      })
      .catch(() => {
        // Keep initial menu state; explicit action clicks surface errors if the target cannot be opened.
      });
    return () => {
      cancelled = true;
    };
  }, [menuCandidate, menuNeedsProbe, menuWorkspaceId]);

  useEffect(() => {
    if (!menu) return undefined;
    const activeItems = itemRefs.current.filter((el): el is HTMLButtonElement => Boolean(el && el.isConnected));
    const preferred = activeItems.find((el) => el.dataset.default === 'true') ?? activeItems[0];
    preferred?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const items = itemRefs.current.filter((el): el is HTMLButtonElement => Boolean(el && el.isConnected));
        if (items.length === 0) return;
        const idx = items.indexOf(document.activeElement as HTMLButtonElement);
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        const nextIdx = (idx + delta + items.length) % items.length;
        items[nextIdx]?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [close, menu]);

  if (!menu || typeof document === 'undefined') return null;

  const isEs = getAppLocale() === 'es';
  const parsed = parseFileTarget(menu.req.candidate);
  const candidate = parsed.path;
  const name = parsed.basename || candidate;
  const isFolder =
    menu.resolvedKind !== null && menu.resolvedKind !== undefined
      ? menu.resolvedKind === 'directory'
      : Boolean(menu.req.isDirectory) || /[\\/]$/.test(candidate.trim());
  const isHtmlFile = !isFolder && isHtmlFilePath(candidate);
  const defaultHtmlTarget = isHtmlFile ? getHtmlOpenTarget() : 'preview';

  const handleOpen = (previewOverride?: boolean) => {
    const req = menu.req;
    const target = parseFileTarget(req.candidate);
    const targetWs = menu.resolvedWorkspaceId ?? req.workspaceId ?? null;
    const canonicalRel = menu.resolvedRelativePath;
    close();
    if (isFolder) {
      openFolderInFiles({
        candidate: canonicalRel !== undefined && canonicalRel !== null ? canonicalRel : target.path,
        workspaceId: targetWs,
        isDirectory: true,
        collapseTree: false,
      });
      return;
    }
    openFileInCenterWorkbench({
      path: canonicalRel || target.path,
      line: req.line ?? target.line ?? null,
      column: req.column ?? target.column ?? null,
      preview: previewOverride ?? req.preferRendered ?? true,
      workspaceId: targetWs,
      splitBesideThread: true,
    });
  };

  const handleOpenInBrowser = () => {
    if (!isTauriEnvironment()) {
      setActionError(
        isEs
          ? 'Abrir HTML local en el navegador requiere la app de escritorio.'
          : 'Opening local HTML in the built-in browser requires the desktop app.',
      );
      return;
    }
    const params = buildTargetParams(menu);
    const targetWs = menu.resolvedWorkspaceId ?? menu.req.workspaceId ?? null;
    setActionError(null);
    void startLocalHtmlPreview(params)
      .then((session) => {
        close();
        openBrowserInRightDock({
          url: session.url,
          workspaceId: targetWs,
        });
      })
      .catch((err) => {
        console.warn('[FileActionMenuHost] start_local_html_preview failed:', err);
        setActionError(
          formatActionError(
            err,
            isEs
              ? 'No se pudo iniciar la vista previa local.'
              : 'Could not start local preview server.',
          ),
        );
      });
  };

  const handleReveal = () => {
    const params = buildTargetParams(menu);
    setActionError(null);
    void revealFile(params)
      .then(() => {
        close();
      })
      .catch((err) => {
        console.warn('[FileActionMenuHost] reveal_file failed:', err);
        setActionError(
          formatActionError(
            err,
            isEs
              ? 'No se pudo mostrar en el Explorador.'
              : 'Could not reveal in File Explorer.',
          ),
        );
      });
  };

  const handleOpenDefault = () => {
    const params = buildTargetParams(menu);
    setActionError(null);
    void openFileDefault(params)
      .then(() => {
        close();
      })
      .catch((err) => {
        console.warn('[FileActionMenuHost] open_file_default failed:', err);
        setActionError(
          formatActionError(
            err,
            isEs
              ? 'No se pudo abrir con la aplicación predeterminada.'
              : 'Could not open with default app.',
          ),
        );
      });
  };

  const handleCopyPathHeader = () => {
    writePathToClipboard(candidate);
    setCopiedPath(true);
    clearCopiedTimer();
    copiedTimerRef.current = setTimeout(() => {
      setCopiedPath(false);
      copiedTimerRef.current = null;
    }, 1500);
  };

  const handleCopyPathMenu = () => {
    writePathToClipboard(candidate);
    close();
  };

  const copyPathItemIdx = isHtmlFile ? 5 : isFolder ? 2 : 3;

  return createPortal(
    <>
      <div
        className="file-action-menu__backdrop"
        data-testid="file-action-menu-backdrop"
        onMouseDown={close}
      />
      <div
        ref={menuRef}
        role="menu"
        aria-label={
          isFolder
            ? isEs
              ? 'Acciones de la carpeta'
              : 'Folder actions'
            : isEs
              ? 'Acciones del archivo'
              : 'File actions'
        }
        data-testid="file-action-menu"
        data-path-kind={isFolder ? 'folder' : 'file'}
        className="file-action-menu"
        style={{ left: `${menu.x}px`, top: `${menu.y}px` }}
      >
        <div className="file-action-menu__header" role="presentation">
          <span className="file-action-menu__name" title={name}>
            {name}
          </span>
          <button
            type="button"
            data-testid="file-action-header-path"
            data-copied={copiedPath ? 'true' : undefined}
            className={`file-action-menu__path${copiedPath ? ' file-action-menu__path--copied' : ''}`}
            title={
              copiedPath
                ? isEs
                  ? `Copiado: ${candidate}`
                  : `Copied ${candidate}`
                : isEs
                  ? `Copiar ruta: ${candidate}`
                  : `Copy path: ${candidate}`
            }
            aria-label={
              copiedPath
                ? isEs
                  ? `Copiado ${candidate}`
                  : `Copied ${candidate}`
                : isEs
                  ? `Copiar ruta ${candidate}`
                  : `Copy path ${candidate}`
            }
            onClick={handleCopyPathHeader}
          >
            <span className="file-action-menu__path-text">{candidate}</span>
            {copiedPath ? (
              <span className="file-action-menu__copied" aria-hidden="true">
                <Check size={10} />
                <span>{isEs ? 'Copiado' : 'Copied'}</span>
              </span>
            ) : null}
          </button>
        </div>

        {isHtmlFile ? (
          <>
            <button
              ref={(el) => {
                itemRefs.current[0] = el;
              }}
              type="button"
              role="menuitem"
              data-testid="file-action-preview-html"
              data-default={defaultHtmlTarget === 'preview' ? 'true' : undefined}
              className="file-action-menu__item"
              onClick={() => handleOpen(true)}
            >
              <Eye size={13} aria-hidden="true" />
              <span>{isEs ? 'Previsualizar HTML' : 'Preview HTML'}</span>
            </button>

            <button
              ref={(el) => {
                itemRefs.current[1] = el;
              }}
              type="button"
              role="menuitem"
              data-testid="file-action-open-browser"
              data-default={defaultHtmlTarget === 'browser' ? 'true' : undefined}
              className="file-action-menu__item"
              onClick={handleOpenInBrowser}
            >
              <Globe size={13} aria-hidden="true" />
              <span>{isEs ? 'Abrir en Browser de Kite' : 'Open in Kite Browser'}</span>
            </button>

            <button
              ref={(el) => {
                itemRefs.current[2] = el;
              }}
              type="button"
              role="menuitem"
              data-testid="file-action-open-source"
              data-default={defaultHtmlTarget === 'code' ? 'true' : undefined}
              className="file-action-menu__item"
              onClick={() => handleOpen(false)}
            >
              <Code2 size={13} aria-hidden="true" />
              <span>{isEs ? 'Ver código' : 'View source'}</span>
            </button>
          </>
        ) : (
          <button
            ref={(el) => {
              itemRefs.current[0] = el;
            }}
            type="button"
            role="menuitem"
            data-testid="file-action-open"
            className="file-action-menu__item"
            onClick={() => handleOpen()}
          >
            {isFolder ? (
              <FolderOpen size={13} aria-hidden="true" />
            ) : (
              <FileText size={13} aria-hidden="true" />
            )}
            <span>
              {isFolder
                ? isEs
                  ? 'Abrir carpeta'
                  : 'Open folder'
                : isEs
                  ? 'Abrir archivo'
                  : 'Open file'}
            </span>
          </button>
        )}

        <button
          ref={(el) => {
            itemRefs.current[isHtmlFile ? 3 : 1] = el;
          }}
          type="button"
          role="menuitem"
          data-testid="file-action-reveal"
          className="file-action-menu__item"
          onClick={handleReveal}
        >
          <FolderSearch size={13} aria-hidden="true" />
          <span>{getRevealLabel(isEs)}</span>
        </button>

        {!isFolder ? (
          <button
            ref={(el) => {
              itemRefs.current[isHtmlFile ? 4 : 2] = el;
            }}
            type="button"
            role="menuitem"
            data-testid="file-action-default-app"
            className="file-action-menu__item"
            onClick={handleOpenDefault}
          >
            <ExternalLink size={13} aria-hidden="true" />
            <span>{isEs ? 'Abrir con app predeterminada' : 'Open with default app'}</span>
          </button>
        ) : null}

        <button
          ref={(el) => {
            itemRefs.current[copyPathItemIdx] = el;
          }}
          type="button"
          role="menuitem"
          data-testid="file-action-copy-path"
          className="file-action-menu__item"
          onClick={handleCopyPathMenu}
        >
          <Copy size={13} aria-hidden="true" />
          <span>{isEs ? 'Copiar ruta' : 'Copy path'}</span>
        </button>

        {actionError ? (
          <p
            role="alert"
            data-testid="file-action-error"
            className="file-action-menu__error"
          >
            {actionError}
          </p>
        ) : null}
      </div>
    </>,
    document.body,
  );
};
