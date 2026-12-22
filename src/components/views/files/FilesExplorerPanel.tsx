import React, { useCallback, useMemo } from 'react';
import { Search, X } from 'lucide-react';
import type { FilesEntry } from '../../../types';
import { SidebarContextMenu } from '../../sidebar/SidebarFooter';
import { FilesExplorerToolbar } from './FilesExplorerToolbar';
import { FilesExplorerRow } from './FilesExplorerRow';
import { buildExplorerContextMenu } from './filesExplorerActions';
import { splitRelativeDir, useFilesExplorerState } from './useFilesExplorerState';
import { FileTypeIcon, FolderTypeIcon } from './fileTypeIcons';
import { sortFilesEntries } from './FilesTreePanel';
import { STATUS_LETTERS, createWorkspaceGitService, type GitFileStatus } from './gitTypes';
import { useWorkspaceGit } from './useWorkspaceGit';
import { useMessages } from '../../../lib/i18n';
import { filesDiffsMessages } from '../../../lib/i18n/messages/filesDiffs';
import './files-explorer.css';

export interface FilesExplorerPanelProps {
  workspaceId: string | null;
  workspaces?: Array<{ id: string; name?: string; displayName?: string }>;
  onSelectWorkspace?: (workspaceId: string) => void;
}

function statusClassName(status: GitFileStatus | undefined): string {
  return status ? `files-explorer__git-${status}` : '';
}

export const FilesExplorerPanel: React.FC<FilesExplorerPanelProps> = React.memo(
  ({ workspaceId, workspaces = [], onSelectWorkspace }) => {
    const { locale, t } = useMessages(filesDiffsMessages);
    const gitService = useMemo(() => createWorkspaceGitService(), []);
    const { gitChanges, refreshGit } = useWorkspaceGit(workspaceId, gitService);

    const state = useFilesExplorerState(workspaceId, refreshGit, onSelectWorkspace);
    const {
      resourceId,
      rootEntry,
      folderChildren,
      expandedFolders,
      setExpandedFolders,
      loadingFolders,
      loading,
      errorMessage,
      selectedPath,
      effectiveActiveFilePath,
      activeAncestors,
      lastOpenedFolderPath,
      flashingPath,
      searchOpen,
      setSearchOpen,
      searchQuery,
      setSearchQuery,
      normalizedQuery,
      searchMatches,
      searchLoading,
      showDotfiles,
      toggleShowDotfiles,
      moreMenuOpen,
      setMoreMenuOpen,
      contextMenu,
      setContextMenu,
      pendingCreate,
      setPendingCreate,
      pendingRename,
      setPendingRename,
      pendingDelete,
      setPendingDelete,
      inlineDraft,
      setInlineDraft,
      mutating,
      treeButtonRefs,
      inlineInputRef,
      searchInputRef,
      handleRefresh,
      handleToggleFolder,
      openFileInCenter,
      handleRevealActiveFile,
      handleReveal,
      handleOpenDefault,
      submitCreate,
      submitRename,
      confirmDelete,
      handleTreeKeyDown,
    } = state;

    const activeWorkspaceName = useMemo(() => {
      if (!workspaceId) return t('noFolder');
      const ws = workspaces.find((w) => w.id === workspaceId);
      return ws?.displayName || ws?.name || rootEntry?.displayName || t('workspaceFallback');
    }, [workspaceId, workspaces, rootEntry?.displayName, t]);

    const gitStatusByPath = useMemo(() => {
      const map = new Map<string, GitFileStatus>();
      for (const file of gitChanges?.files ?? []) {
        map.set(file.path.replace(/\\/g, '/'), file.status);
      }
      return map;
    }, [gitChanges?.files]);

    const handleContextMenu = useCallback(
      (event: React.MouseEvent, entry: FilesEntry, relativePath: string, depth: number) => {
        event.preventDefault();
        event.stopPropagation();
        setContextMenu(
          buildExplorerContextMenu({
            x: event.clientX,
            y: event.clientY,
            entry,
            relativePath,
            depth,
            rootEntryId: rootEntry?.entryId,
            locale,
            newFileLabel: t('newFileLowerAria'),
            newFolderLabel: t('newFolderLowerAria'),
            onOpenInCenter: openFileInCenter,
            onOpenDefault: handleOpenDefault,
            onReveal: handleReveal,
            onStartCreate: (parentEntryId, parentPath, kind, nextDepth) => {
              setInlineDraft('');
              setPendingRename(null);
              setPendingDelete(null);
              setPendingCreate({ parentEntryId, parentPath, kind, depth: nextDepth });
              if (entry.kind === 'directory' && !expandedFolders.has(entry.entryId)) {
                handleToggleFolder(entry.entryId, relativePath);
              }
            },
            onStartRename: (target, rel) => {
              setPendingCreate(null);
              setPendingDelete(null);
              setInlineDraft(target.displayName);
              setPendingRename({ entry: target, relativePath: rel });
            },
            onStartDelete: (target, rel) => {
              setPendingCreate(null);
              setPendingRename(null);
              setPendingDelete({ entry: target, relativePath: rel });
            },
          }),
        );
      },
      [
        expandedFolders,
        handleOpenDefault,
        handleReveal,
        handleToggleFolder,
        locale,
        openFileInCenter,
        rootEntry?.entryId,
        setContextMenu,
        setInlineDraft,
        setPendingCreate,
        setPendingDelete,
        setPendingRename,
        t,
      ],
    );

    const renderInlineCreate = (parentId: string, depth: number) => {
      if (!pendingCreate || pendingCreate.parentEntryId !== parentId) return null;
      return (
        <form
          className="files-explorer__inline-form"
          style={{ paddingLeft: `${depth * 16 + 22}px` }}
          onSubmit={(event) => {
            event.preventDefault();
            void submitCreate();
          }}
        >
          <span className="files-explorer__icon" aria-hidden="true">
            {pendingCreate.kind === 'directory' ? (
              <FolderTypeIcon size={13} />
            ) : (
              <FileTypeIcon filePath={inlineDraft || 'file.txt'} size={13} />
            )}
          </span>
          <input
            ref={inlineInputRef}
            type="text"
            className="files-explorer__inline-input"
            aria-label={pendingCreate.kind === 'directory' ? t('newFolderNameAria') : t('newFileNameAria')}
            placeholder={pendingCreate.kind === 'directory' ? t('newFolderPlaceholder') : t('newFilePlaceholder')}
            value={inlineDraft}
            disabled={mutating}
            onChange={(event) => setInlineDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setPendingCreate(null);
            }}
          />
        </form>
      );
    };

    const renderTreeBranch = (parentId: string, depth = 0, currentPath = ''): React.ReactNode => {
      const raw = folderChildren.get(parentId);
      if (!raw) {
        if (loadingFolders.has(parentId)) {
          return (
            <div className="files-explorer__notice" style={{ paddingLeft: `${depth * 16 + 22}px` }}>
              {t('readingEllipsis')}
            </div>
          );
        }
        return renderInlineCreate(parentId, depth);
      }

      const entries = sortFilesEntries(raw).filter((entry) =>
        showDotfiles ? true : !entry.displayName.startsWith('.'),
      );

      return (
        <>
          {renderInlineCreate(parentId, depth)}
          {entries.length === 0 && !pendingCreate ? (
            <div className="files-explorer__notice" style={{ paddingLeft: `${depth * 16 + 22}px` }}>
              {t('emptyFolder')}
            </div>
          ) : null}
          {entries.map((entry) => {
            const isDir = entry.kind === 'directory';
            const isExpanded = expandedFolders.has(entry.entryId);
            const relPath = currentPath ? `${currentPath}/${entry.displayName}` : entry.displayName;
            const gitStatus = !isDir ? gitStatusByPath.get(relPath) : undefined;
            const isRenaming = pendingRename?.entry.entryId === entry.entryId;

            if (isRenaming) {
              return (
                <form
                  key={entry.entryId}
                  className="files-explorer__inline-form"
                  style={{ paddingLeft: `${depth * 16 + 22}px` }}
                  onSubmit={(event) => {
                    event.preventDefault();
                    void submitRename();
                  }}
                >
                  <span className="files-explorer__icon" aria-hidden="true">
                    {isDir ? (
                      <FolderTypeIcon open={isExpanded} size={13} />
                    ) : (
                      <FileTypeIcon filePath={inlineDraft || entry.displayName} size={13} />
                    )}
                  </span>
                  <input
                    ref={inlineInputRef}
                    type="text"
                    className="files-explorer__inline-input"
                    aria-label={t('renameEntryAria', { name: entry.displayName })}
                    value={inlineDraft}
                    disabled={mutating}
                    onChange={(event) => setInlineDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') setPendingRename(null);
                    }}
                  />
                </form>
              );
            }

            return (
              <React.Fragment key={entry.entryId}>
                <FilesExplorerRow
                  entry={entry}
                  depth={depth}
                  relPath={relPath}
                  parentId={parentId}
                  isExpanded={isExpanded}
                  isFolderLoading={isDir && loadingFolders.has(entry.entryId)}
                  isSelected={selectedPath === relPath}
                  isActiveFile={!isDir && effectiveActiveFilePath === relPath}
                  isActiveAncestor={isDir && activeAncestors.has(relPath)}
                  isLastOpenedFolder={isDir && lastOpenedFolderPath === relPath}
                  isFlashing={flashingPath === relPath}
                  activeAncestors={activeAncestors}
                  lastOpenedFolderPath={lastOpenedFolderPath}
                  gitStatus={gitStatus}
                  workspaceId={workspaceId}
                  resourceId={resourceId}
                  buttonRef={(el) => {
                    if (el) treeButtonRefs.current.set(entry.entryId, el);
                    else treeButtonRefs.current.delete(entry.entryId);
                  }}
                  onToggleFolder={handleToggleFolder}
                  onOpenFile={openFileInCenter}
                  onKeyDown={handleTreeKeyDown}
                  onContextMenu={handleContextMenu}
                />
                {isDir && isExpanded ? renderTreeBranch(entry.entryId, depth + 1, relPath) : null}
              </React.Fragment>
            );
          })}
        </>
      );
    };

    return (
      <section
        className="files-explorer"
        data-testid="files-explorer-panel"
        aria-label={t('workspaceFilesAria', { name: activeWorkspaceName })}
      >
        <FilesExplorerToolbar
          workspaceId={workspaceId}
          activeWorkspaceName={activeWorkspaceName}
          workspaces={workspaces}
          rootEntry={rootEntry}
          loading={loading}
          searchOpen={searchOpen}
          canCollapseAll={expandedFolders.size > 0}
          activeFilePath={effectiveActiveFilePath}
          showDotfiles={showDotfiles}
          moreMenuOpen={moreMenuOpen}
          setMoreMenuOpen={setMoreMenuOpen}
          onToggleSearch={() => {
            setSearchOpen((prev) => {
              if (prev) setSearchQuery('');
              return !prev;
            });
          }}
          onRevealActiveFile={() => void handleRevealActiveFile()}
          onCollapseAll={() => setExpandedFolders(new Set())}
          onRefresh={handleRefresh}
          onToggleDotfiles={toggleShowDotfiles}
          onCreateRootEntry={(kind) => {
            if (!rootEntry) return;
            setInlineDraft('');
            setPendingCreate({ parentEntryId: rootEntry.entryId, parentPath: '', kind, depth: 0 });
          }}
          onRevealRoot={() => handleReveal('')}
          onSelectWorkspace={onSelectWorkspace}
        />

        {searchOpen ? (
          <div className="files-explorer__search-bar">
            <Search size={12} strokeWidth={1.75} aria-hidden="true" />
            <input
              ref={searchInputRef}
              type="text"
              className="files-explorer__search-input"
              data-testid="files-explorer-search-input"
              aria-label={t('filterFilesAria')}
              placeholder={locale === 'es' ? 'Buscar archivos...' : 'Search files...'}
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  if (searchQuery) setSearchQuery('');
                  else setSearchOpen(false);
                }
              }}
            />
            {searchQuery ? (
              <button
                type="button"
                className="files-explorer__search-clear"
                aria-label={t('clearFilterAria')}
                onClick={() => setSearchQuery('')}
              >
                <X size={11} />
              </button>
            ) : null}
          </div>
        ) : null}

        {pendingDelete ? (
          <div className="files-explorer__banner" role="alert">
            <span>{pendingDelete.entry.displayName}</span>
            <div className="files-explorer__banner-actions">
              <button type="button" className="files-explorer__banner-btn" onClick={() => setPendingDelete(null)}>
                {locale === 'es' ? 'Cancelar' : 'Cancel'}
              </button>
              <button
                type="button"
                className="files-explorer__banner-btn files-explorer__banner-btn--danger"
                disabled={mutating}
                onClick={() => void confirmDelete()}
              >
                {locale === 'es' ? 'Eliminar' : 'Delete'}
              </button>
            </div>
          </div>
        ) : null}

        {errorMessage ? (
          <div
            className="files-explorer__notice files-explorer__notice--error"
            data-testid="files-explorer-error"
            role="alert"
          >
            <span>{errorMessage}</span>
            {workspaceId ? (
              <button
                type="button"
                className="files-explorer__banner-btn"
                data-testid="files-explorer-retry"
                onClick={handleRefresh}
              >
                {locale === 'es' ? 'Reintentar' : 'Retry'}
              </button>
            ) : null}
          </div>
        ) : null}

        <div className="files-explorer__tree scroll-quiet" role="tree" aria-label={activeWorkspaceName}>
          {!workspaceId ? (
            <div className="files-explorer__notice">{t('noFolder')}</div>
          ) : normalizedQuery ? (
            searchLoading && searchMatches.length === 0 ? (
              <div className="files-explorer__notice">{t('readingEllipsis')}</div>
            ) : searchMatches.length === 0 ? (
              <div className="files-explorer__notice">{t('noMatchingFiles')}</div>
            ) : (
              searchMatches.map((relPath) => {
                const { name, dir } = splitRelativeDir(relPath);
                const gitStatus = gitStatusByPath.get(relPath);
                const isActive = effectiveActiveFilePath === relPath;
                return (
                  <button
                    key={relPath}
                    type="button"
                    className={`files-explorer__row${selectedPath === relPath ? ' files-explorer__row--selected' : ''}${isActive ? ' files-explorer__row--active-file' : ''}`}
                    data-testid="files-explorer-search-row"
                    data-active-file={isActive ? 'true' : undefined}
                    style={{ paddingLeft: '10px' }}
                    title={relPath}
                    onClick={() => openFileInCenter(relPath)}
                  >
                    <span className="files-explorer__icon" aria-hidden="true">
                      <FileTypeIcon filePath={name} size={13} />
                    </span>
                    <span className={`files-explorer__name${gitStatus ? ` ${statusClassName(gitStatus)}` : ''}`}>
                      {name}
                    </span>
                    {dir ? <span className="files-explorer__dir-hint">{dir}</span> : null}
                    {gitStatus ? (
                      <span className={`files-explorer__git-letter ${statusClassName(gitStatus)}`}>
                        {STATUS_LETTERS[gitStatus]}
                      </span>
                    ) : null}
                  </button>
                );
              })
            )
          ) : loading && !rootEntry ? (
            <div className="files-explorer__notice">{t('readingEllipsis')}</div>
          ) : rootEntry ? (
            renderTreeBranch(rootEntry.entryId, 0, '')
          ) : null}
        </div>

        <SidebarContextMenu contextMenu={contextMenu} onClose={() => setContextMenu(null)} />
      </section>
    );
  },
);
