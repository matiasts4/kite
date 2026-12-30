import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckIcon, CopyIcon, FolderSearchIcon } from './FileIcons';
import { SidebarContextMenu } from '../../sidebar/SidebarFooter';
import type { ContextMenuState, MenuItem } from '../../sidebar/types';
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { filesDiffsMessages } from '../../../lib/i18n/messages/filesDiffs';
import '../files.css';

export function getRevealTitle(locale?: AppLocale): string {
  if (typeof navigator !== 'undefined') {
    const ua = navigator.userAgent || '';
    if (/Macintosh|Mac OS X/i.test(ua)) {
      return translate(filesDiffsMessages, 'revealInFinder', undefined, locale);
    }
    if (/Linux/i.test(ua)) {
      return translate(filesDiffsMessages, 'openInFileManager', undefined, locale);
    }
  }
  return translate(filesDiffsMessages, 'revealInFileExplorer', undefined, locale);
}

export function writePathToClipboard(path: string): void {
  if (!path) return;
  void navigator.clipboard?.writeText(path).catch((err) => {
    console.warn('[FilePathCopyTrigger] Clipboard copy failed:', err);
  });
}

function basenameOfPath(path: string): string {
  const clean = path.replace(/[\\/]+$/, '');
  const idx = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

let activePathMenuDismiss: (() => void) | null = null;

export function useFilePathContextMenu(onRevealInExplorer?: (path: string) => void) {
  const { locale, t } = useMessages(filesDiffsMessages);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  const closeMenu = useCallback(() => {
    setContextMenu(null);
  }, []);

  useEffect(() => {
    if (!contextMenu) return;
    activePathMenuDismiss = closeMenu;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('.ui-menu')) return;
      closeMenu();
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMenu();
    };
    const handleResize = () => closeMenu();

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleResize);
    return () => {
      if (activePathMenuDismiss === closeMenu) {
        activePathMenuDismiss = null;
      }
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleResize);
    };
  }, [closeMenu, contextMenu]);

  const openPathMenu = useCallback(
    (
      e: React.MouseEvent,
      path: string,
      options?: { title?: string; allowCopy?: boolean }
    ) => {
      const allowCopy = options?.allowCopy ?? Boolean(path);
      const items: MenuItem[] = [];
      if (allowCopy && path) {
        items.push({
          id: 'copy-path',
          title: t('copyPathMenu'),
          icon: <CopyIcon size={14} />,
          action: () => writePathToClipboard(path),
        });
      }
      if (onRevealInExplorer) {
        items.push({
          id: 'reveal-in-explorer',
          title: getRevealTitle(locale),
          icon: <FolderSearchIcon size={14} />,
          action: () => onRevealInExplorer(path),
        });
      }
      if (items.length === 0) return;

      e.preventDefault();
      e.stopPropagation();
      if (activePathMenuDismiss && activePathMenuDismiss !== closeMenu) {
        activePathMenuDismiss();
      }
      const title = options?.title || basenameOfPath(path) || path;
      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        header: {
          title,
          ...(path && path !== title ? { subtitle: path } : {}),
        },
        sections: [items],
        targetId: path || '__root__',
      });
    },
    [closeMenu, locale, onRevealInExplorer, t]
  );

  const contextMenuNode = (
    <SidebarContextMenu contextMenu={contextMenu} onClose={closeMenu} />
  );

  return { openPathMenu, contextMenuNode };
}

export interface FilePathCopyTriggerProps {
  path: string;
  className?: string;
  onRevealInExplorer?: (path: string) => void;
}

/**
 * Clickable file path label inside Files surfaces: left-click copies the path
 * to the clipboard with brief visual confirmation; right-click opens a context
 * menu to copy the path or reveal it in the system file manager.
 */
export const FilePathCopyTrigger: React.FC<FilePathCopyTriggerProps> = ({
  path,
  className = '',
  onRevealInExplorer,
}) => {
  const { t } = useMessages(filesDiffsMessages);
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { openPathMenu, contextMenuNode } = useFilePathContextMenu(onRevealInExplorer);

  useEffect(() => {
    setCopied(false);
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [path]);

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    writePathToClipboard(path);
    setCopied(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      setCopied(false);
      timerRef.current = null;
    }, 1500);
  };

  return (
    <>
      <button
        type="button"
        className={`files-path-trigger${copied ? ' files-path-trigger--copied' : ''}${
          className ? ` ${className}` : ''
        }`}
        data-copied={copied ? 'true' : undefined}
        onClick={handleClick}
        onContextMenu={(e) => openPathMenu(e, path)}
        title={copied ? t('copiedPathTooltip', { path }) : t('copyPathTitle', { path })}
        aria-label={copied ? t('copiedPathAria', { path }) : t('copyPathAria', { path })}
      >
        <span className="files-path-trigger__text">{path}</span>
        {copied ? (
          <span className="files-path-trigger__badge" aria-hidden="true">
            <CheckIcon size={10} />
            <span>{t('copiedBadge')}</span>
          </span>
        ) : null}
      </button>
      {contextMenuNode}
    </>
  );
};
