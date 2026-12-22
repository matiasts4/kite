import React, { useEffect, useRef } from 'react';
import {
  Check,
  Eye,
  EyeOff,
  FilePlus,
  FolderPlus,
  FolderSearch,
  ListCollapse,
  LocateFixed,
  MoreHorizontal,
  RefreshCw,
  Search,
} from 'lucide-react';
import type { FilesEntry } from '../../../types';
import { FolderTypeIcon } from './fileTypeIcons';
import { getRevealTitle } from './CodeEditorPane';
import { useMessages } from '../../../lib/i18n';
import { filesDiffsMessages } from '../../../lib/i18n/messages/filesDiffs';

export interface FilesExplorerToolbarProps {
  workspaceId: string | null;
  activeWorkspaceName: string;
  workspaces: ReadonlyArray<{ id: string; name?: string; displayName?: string }>;
  rootEntry: FilesEntry | null;
  loading: boolean;
  searchOpen: boolean;
  canCollapseAll: boolean;
  activeFilePath?: string | null;
  showDotfiles: boolean;
  moreMenuOpen: boolean;
  setMoreMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  onToggleSearch: () => void;
  onRevealActiveFile?: () => void;
  onCollapseAll: () => void;
  onRefresh: () => void;
  onToggleDotfiles: () => void;
  onCreateRootEntry: (kind: 'file' | 'directory') => void;
  onRevealRoot: () => void;
  onSelectWorkspace?: (workspaceId: string) => void;
}

export const FilesExplorerToolbar: React.FC<FilesExplorerToolbarProps> = ({
  workspaceId,
  activeWorkspaceName,
  workspaces,
  rootEntry,
  loading,
  searchOpen,
  canCollapseAll,
  activeFilePath = null,
  showDotfiles,
  moreMenuOpen,
  setMoreMenuOpen,
  onToggleSearch,
  onRevealActiveFile,
  onCollapseAll,
  onRefresh,
  onToggleDotfiles,
  onCreateRootEntry,
  onRevealRoot,
  onSelectWorkspace,
}) => {
  const { locale, t } = useMessages(filesDiffsMessages);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const activeFileName = activeFilePath ? activeFilePath.split('/').pop() || activeFilePath : null;
  const revealActiveTitle = activeFileName
    ? t('revealActiveFileNamed', { name: activeFileName })
    : t('revealActiveFile');

  useEffect(() => {
    if (!moreMenuOpen) return;
    const onDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMoreMenuOpen(false);
    };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [moreMenuOpen, setMoreMenuOpen]);

  return (
    <header className="files-explorer__toolbar">
      <span className="files-explorer__title" title={activeWorkspaceName}>
        {activeWorkspaceName}
      </span>
      <button
        type="button"
        className={`files-explorer__tool-btn${searchOpen ? ' files-explorer__tool-btn--active' : ''}`}
        data-testid="files-explorer-search-toggle"
        aria-label={t('filterFilesAria')}
        aria-expanded={searchOpen}
        title={t('filterFilesAria')}
        onClick={onToggleSearch}
      >
        <Search size={13} strokeWidth={1.75} />
      </button>
      {onRevealActiveFile ? (
        <button
          type="button"
          className="files-explorer__tool-btn"
          data-testid="files-explorer-reveal-active"
          disabled={!activeFilePath}
          aria-label={revealActiveTitle}
          title={revealActiveTitle}
          onClick={onRevealActiveFile}
        >
          <LocateFixed size={13} strokeWidth={1.75} />
        </button>
      ) : null}
      <button
        type="button"
        className="files-explorer__tool-btn"
        data-testid="files-explorer-collapse-all"
        disabled={!canCollapseAll}
        aria-label={locale === 'es' ? 'Contraer todo' : 'Collapse all'}
        title={locale === 'es' ? 'Contraer todo' : 'Collapse all'}
        onClick={onCollapseAll}
      >
        <ListCollapse size={13} strokeWidth={1.75} />
      </button>
      <button
        type="button"
        className="files-explorer__tool-btn"
        data-testid="files-explorer-refresh"
        aria-label={t('refresh')}
        title={t('refresh')}
        onClick={onRefresh}
      >
        <RefreshCw size={13} strokeWidth={1.75} className={loading ? 'files-explorer__spin' : undefined} />
      </button>
      <div className="files-explorer__menu-wrap" ref={menuRef}>
        <button
          type="button"
          className={`files-explorer__tool-btn${moreMenuOpen ? ' files-explorer__tool-btn--active' : ''}`}
          data-testid="files-explorer-more-btn"
          aria-label={locale === 'es' ? 'Más opciones' : 'More options'}
          aria-haspopup="menu"
          aria-expanded={moreMenuOpen}
          onClick={() => setMoreMenuOpen((prev) => !prev)}
        >
          <MoreHorizontal size={13} strokeWidth={1.75} />
        </button>
        {moreMenuOpen ? (
          <div className="files-explorer__menu" role="menu" data-testid="files-explorer-more-menu">
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={showDotfiles}
              data-testid="files-explorer-toggle-dotfiles"
              className="files-explorer__menu-item"
              onClick={() => {
                onToggleDotfiles();
                setMoreMenuOpen(false);
              }}
            >
              {showDotfiles ? <Eye size={13} /> : <EyeOff size={13} />}
              <span>{locale === 'es' ? 'Mostrar archivos ocultos' : 'Show dotfiles'}</span>
              {showDotfiles ? <Check size={12} className="files-explorer__menu-check" /> : null}
            </button>
            {rootEntry ? (
              <>
                <button
                  type="button"
                  role="menuitem"
                  className="files-explorer__menu-item"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onCreateRootEntry('file');
                  }}
                >
                  <FilePlus size={13} />
                  <span>{t('newFileLowerAria')}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="files-explorer__menu-item"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onCreateRootEntry('directory');
                  }}
                >
                  <FolderPlus size={13} />
                  <span>{t('newFolderLowerAria')}</span>
                </button>
              </>
            ) : null}
            <button
              type="button"
              role="menuitem"
              className="files-explorer__menu-item"
              onClick={() => {
                setMoreMenuOpen(false);
                onRevealRoot();
              }}
            >
              <FolderSearch size={13} />
              <span>{getRevealTitle()}</span>
            </button>
            {workspaces.length > 1 && onSelectWorkspace ? (
              <>
                <div className="files-explorer__menu-sep" role="separator" />
                {workspaces.map((ws) => (
                  <button
                    key={ws.id}
                    type="button"
                    role="menuitem"
                    className="files-explorer__menu-item"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      onSelectWorkspace(ws.id);
                    }}
                  >
                    <FolderTypeIcon size={13} />
                    <span>{ws.displayName || ws.name || ws.id}</span>
                    {ws.id === workspaceId ? <Check size={12} className="files-explorer__menu-check" /> : null}
                  </button>
                ))}
              </>
            ) : null}
          </div>
        ) : null}
      </div>
    </header>
  );
};
