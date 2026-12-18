import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { FilesEntry } from '../../../types';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  ExternalLinkIcon,
  FilePlusIcon,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  FolderSearchIcon,
  PencilIcon,
  SearchIcon,
  TrashIcon,
  getFileIcon,
} from './FileIcons';
import { SidebarContextMenu } from '../../sidebar/SidebarFooter';
import type { ContextMenuState, MenuItem } from '../../sidebar/types';
import { getRevealTitle } from './CodeEditorPane';
import { formatByteSize } from './MediaPreviewPane';
import { translate, useMessages } from '../../../lib/i18n';
import { filesDiffsMessages } from '../../../lib/i18n/messages/filesDiffs';

export interface FlatTreeItem {
  entry: FilesEntry;
  depth: number;
  currentPath: string;
  parentId: string | null;
  isExpanded: boolean;
}

export function sortFilesEntries(entries: FilesEntry[]): FilesEntry[] {
  return [...entries].sort((a, b) => {
    const aDir = a.kind === 'directory' ? 1 : 0;
    const bDir = b.kind === 'directory' ? 1 : 0;
    if (aDir !== bDir) return bDir - aDir;
    const lowerCmp = a.displayName.toLowerCase().localeCompare(b.displayName.toLowerCase());
    if (lowerCmp !== 0) return lowerCmp;
    return a.displayName.localeCompare(b.displayName);
  });
}

function collectFilterMatches(
  parentId: string,
  folderChildren: Map<string, FilesEntry[]>,
  queryLower: string,
  ancestors = new Set<string>()
): Set<string> {
  const matched = new Set<string>();
  if (ancestors.has(parentId)) return matched;
  const nextAncestors = new Set(ancestors).add(parentId);
  const children = folderChildren.get(parentId);
  if (!children) return matched;

  for (const child of children) {
    if (child.entryId === parentId) continue;
    const nameMatch = child.displayName.toLowerCase().includes(queryLower);
    if (child.kind === 'directory') {
      const childMatches = collectFilterMatches(
        child.entryId,
        folderChildren,
        queryLower,
        nextAncestors
      );
      if (nameMatch || childMatches.size > 0) {
        matched.add(child.entryId);
        for (const id of childMatches) matched.add(id);
      }
    } else if (nameMatch) {
      matched.add(child.entryId);
    }
  }
  return matched;
}

interface PendingCreate {
  parentEntryId: string;
  parentPath: string;
  kind: 'file' | 'directory';
  depth: number;
}

interface PendingRename {
  entry: FilesEntry;
  relativePath: string;
}

interface PendingDelete {
  entry: FilesEntry;
  relativePath: string;
}

export interface FilesTreePanelProps {
  rootEntry: FilesEntry | null;
  folderChildren: Map<string, FilesEntry[]>;
  expandedFolders: Set<string>;
  loadingFolders: Set<string>;
  activeFileId: string | null;
  activeFolderEntryId?: string | null;
  activeFolderPath?: string;
  folderRevealTarget?: { entryId: string; nonce: number } | null;
  currentWsId: string | null;
  resourceId: string | null;
  loading: boolean;
  treeWidth: number;
  sectionRef?: React.RefObject<HTMLElement>;
  canMutate?: boolean;
  onToggleFolder: (folderEntryId: string, folderRelativePath: string) => void;
  onOpenFile: (entry: FilesEntry, parentPath?: string) => void;
  onSplitterPointerDown: (e: React.PointerEvent) => void;
  onRevealFile?: (relativePath: string) => void;
  onOpenDefaultApp?: (relativePath: string) => void;
  onCreateEntry?: (
    parentEntryId: string,
    parentPath: string,
    name: string,
    kind: 'file' | 'directory'
  ) => Promise<void> | void;
  onRenameEntry?: (
    entry: FilesEntry,
    relativePath: string,
    newName: string
  ) => Promise<void> | void;
  onDeleteEntry?: (
    entryId: string,
    relativePath: string,
    displayName: string
  ) => Promise<void> | void;
}

const FilesTreePanelInner: React.FC<FilesTreePanelProps> = ({
  rootEntry,
  folderChildren,
  expandedFolders,
  loadingFolders,
  activeFileId,
  activeFolderEntryId,
  activeFolderPath = '',
  folderRevealTarget = null,
  currentWsId,
  resourceId,
  loading,
  treeWidth,
  sectionRef,
  canMutate = true,
  onToggleFolder,
  onOpenFile,
  onSplitterPointerDown,
  onRevealFile,
  onOpenDefaultApp,
  onCreateEntry,
  onRenameEntry,
  onDeleteEntry,
}) => {
  const { locale, t } = useMessages(filesDiffsMessages);
  const treeButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const inlineInputRef = useRef<HTMLInputElement | null>(null);
  const lastScrolledRevealNonceRef = useRef<number>(0);

  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [filterQuery, setFilterQuery] = useState<string>('');
  const [pendingCreate, setPendingCreate] = useState<PendingCreate | null>(null);
  const [pendingRename, setPendingRename] = useState<PendingRename | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [inlineDraft, setInlineDraft] = useState<string>('');
  const [mutating, setMutating] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const queryLower = filterQuery.trim().toLowerCase();
  const mutationsAllowed = Boolean(canMutate && currentWsId && currentWsId !== 'global-files');

  useEffect(() => {
    setFilterQuery('');
    setPendingCreate(null);
    setPendingRename(null);
    setPendingDelete(null);
    setActionError(null);
  }, [currentWsId]);

  useEffect(() => {
    if (!folderRevealTarget) return;
    setFilterQuery('');
  }, [folderRevealTarget]);

  useEffect(() => {
    if (!folderRevealTarget) return;
    if (lastScrolledRevealNonceRef.current === folderRevealTarget.nonce) return;
    const targetEl = treeButtonRefs.current.get(folderRevealTarget.entryId);
    if (targetEl && typeof targetEl.scrollIntoView === 'function') {
      lastScrolledRevealNonceRef.current = folderRevealTarget.nonce;
      targetEl.scrollIntoView({ block: 'center' });
    }
  }, [folderRevealTarget, queryLower, expandedFolders, folderChildren]);

  useEffect(() => {
    if (pendingCreate || pendingRename) {
      inlineInputRef.current?.focus();
      inlineInputRef.current?.select();
    }
  }, [pendingCreate, pendingRename]);

  useEffect(() => {
    if (!contextMenu) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('.ui-menu')) return;
      setContextMenu(null);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setContextMenu(null);
      }
    };

    const handleResize = () => {
      setContextMenu(null);
    };

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleResize);
    };
  }, [contextMenu]);

  const matchedIds = useMemo(() => {
    if (!rootEntry || !queryLower) return null;
    return collectFilterMatches(rootEntry.entryId, folderChildren, queryLower);
  }, [rootEntry, folderChildren, queryLower]);

  const startCreate = (
    parentEntryId: string,
    parentPath: string,
    kind: 'file' | 'directory',
    depth: number
  ) => {
    setActionError(null);
    setPendingRename(null);
    setPendingDelete(null);
    if (!expandedFolders.has(parentEntryId)) {
      onToggleFolder(parentEntryId, parentPath);
    }
    setInlineDraft('');
    setPendingCreate({ parentEntryId, parentPath, kind, depth });
  };

  const startRename = (entry: FilesEntry, relativePath: string) => {
    setActionError(null);
    setPendingCreate(null);
    setPendingDelete(null);
    setInlineDraft(entry.displayName);
    setPendingRename({ entry, relativePath });
  };

  const submitCreate = async () => {
    if (!pendingCreate || !onCreateEntry || mutating) return;
    const trimmed = inlineDraft.trim();
    if (!trimmed) {
      setPendingCreate(null);
      return;
    }
    setMutating(true);
    setActionError(null);
    try {
      await onCreateEntry(
        pendingCreate.parentEntryId,
        pendingCreate.parentPath,
        trimmed,
        pendingCreate.kind
      );
      setPendingCreate(null);
      setInlineDraft('');
    } catch (err: unknown) {
      const errObj = err as { message?: string };
      setActionError(errObj?.message || translate(filesDiffsMessages, 'errCreateEntry'));
    } finally {
      setMutating(false);
    }
  };

  const submitRename = async () => {
    if (!pendingRename || !onRenameEntry || mutating) return;
    const trimmed = inlineDraft.trim();
    if (!trimmed || trimmed === pendingRename.entry.displayName) {
      setPendingRename(null);
      return;
    }
    setMutating(true);
    setActionError(null);
    try {
      await onRenameEntry(pendingRename.entry, pendingRename.relativePath, trimmed);
      setPendingRename(null);
      setInlineDraft('');
    } catch (err: unknown) {
      const errObj = err as { message?: string };
      setActionError(errObj?.message || translate(filesDiffsMessages, 'errRenameEntry'));
    } finally {
      setMutating(false);
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete || !onDeleteEntry || mutating) return;
    setMutating(true);
    setActionError(null);
    try {
      await onDeleteEntry(
        pendingDelete.entry.entryId,
        pendingDelete.relativePath,
        pendingDelete.entry.displayName
      );
      setPendingDelete(null);
    } catch (err: unknown) {
      const errObj = err as { message?: string };
      setActionError(errObj?.message || translate(filesDiffsMessages, 'errDeleteEntryGeneric'));
    } finally {
      setMutating(false);
    }
  };

  const handleContextMenu = (
    e: React.MouseEvent,
    entry: FilesEntry,
    relativePath: string,
    depth: number
  ) => {
    const isDir = entry.kind === 'directory';
    const revealTitle = getRevealTitle(locale);

    const primaryActions: MenuItem[] = [
      {
        id: 'reveal-in-explorer',
        title: revealTitle,
        icon: <FolderSearchIcon size={14} />,
        action: () => {
          onRevealFile?.(relativePath);
        },
      },
    ];

    if (!isDir) {
      primaryActions.push({
        id: 'open-default-app',
        title: t('openWithDefaultApp'),
        icon: <ExternalLinkIcon size={14} />,
        action: () => {
          onOpenDefaultApp?.(relativePath);
        },
      });
    }

    const editActions: MenuItem[] = [];
    if (mutationsAllowed && isDir && onCreateEntry) {
      editActions.push(
        {
          id: 'new-file',
          title: t('newFileTitle'),
          icon: <FilePlusIcon size={14} />,
          action: () => startCreate(entry.entryId, relativePath, 'file', depth + 1),
        },
        {
          id: 'new-folder',
          title: t('newFolderTitle'),
          icon: <FolderPlusIcon size={14} />,
          action: () => startCreate(entry.entryId, relativePath, 'directory', depth + 1),
        }
      );
    }
    if (mutationsAllowed && onRenameEntry) {
      editActions.push({
        id: 'rename-entry',
        title: t('rename'),
        icon: <PencilIcon size={14} />,
        action: () => startRename(entry, relativePath),
      });
    }
    if (mutationsAllowed && onDeleteEntry) {
      editActions.push({
        id: 'delete-entry',
        title: t('delete'),
        icon: <TrashIcon size={14} />,
        action: () => {
          setActionError(null);
          setPendingCreate(null);
          setPendingRename(null);
          setPendingDelete({ entry, relativePath });
        },
      });
    }

    const secondaryActions: MenuItem[] = [
      {
        id: 'copy-relative-path',
        title: t('copyRelativePathTitle'),
        icon: <CopyIcon size={14} />,
        action: () => {
          void navigator.clipboard?.writeText(relativePath).catch((err) => {
            console.warn('[FilesTreePanel] Clipboard copy failed:', err);
          });
        },
      },
    ];

    const sections =
      editActions.length > 0
        ? [primaryActions, editActions, secondaryActions]
        : [primaryActions, secondaryActions];

    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      header: {
        title: entry.displayName,
        subtitle: relativePath,
      },
      sections,
      targetId: entry.entryId,
    });
  };

  // Flattened Tree Items for Keyboard Navigation
  const flatVisibleItems: FlatTreeItem[] = useMemo(() => {
    if (!rootEntry) return [];
    const items: FlatTreeItem[] = [];

    const visited = new Set<string>();
    const traverse = (parentId: string, depth: number, currentPath: string) => {
      if (visited.has(parentId) || depth > 40) return;
      visited.add(parentId);
      const rawChildren = folderChildren.get(parentId);
      if (!rawChildren) return;
      const children = sortFilesEntries(rawChildren);

      for (const child of children) {
        if (child.entryId === parentId) continue;
        if (matchedIds && !matchedIds.has(child.entryId)) continue;
        const isDir = child.kind === 'directory';
        const isExpanded = Boolean(queryLower) || expandedFolders.has(child.entryId);
        const childPath = currentPath ? `${currentPath}/${child.displayName}` : child.displayName;

        items.push({
          entry: child,
          depth,
          currentPath: childPath,
          parentId,
          isExpanded,
        });

        if (isDir && isExpanded && !visited.has(child.entryId)) {
          traverse(child.entryId, depth + 1, childPath);
        }
      }
    };

    traverse(rootEntry.entryId, 0, '');
    return items;
  }, [rootEntry, folderChildren, expandedFolders, matchedIds, queryLower]);

  const handleTreeKeyDown = (e: React.KeyboardEvent, item: FlatTreeItem) => {
    const idx = flatVisibleItems.findIndex((x) => x.entry.entryId === item.entry.entryId);
    if (idx === -1) return;

    switch (e.key) {
      case 'ArrowDown': {
        e.preventDefault();
        const next = flatVisibleItems[idx + 1];
        if (next) {
          treeButtonRefs.current.get(next.entry.entryId)?.focus();
        }
        break;
      }
      case 'ArrowUp': {
        e.preventDefault();
        const prev = flatVisibleItems[idx - 1];
        if (prev) {
          treeButtonRefs.current.get(prev.entry.entryId)?.focus();
        }
        break;
      }
      case 'ArrowRight': {
        e.preventDefault();
        if (item.entry.kind === 'directory') {
          if (!item.isExpanded) {
            onToggleFolder(item.entry.entryId, item.currentPath);
          } else {
            const next = flatVisibleItems[idx + 1];
            if (next && next.parentId === item.entry.entryId) {
              treeButtonRefs.current.get(next.entry.entryId)?.focus();
            }
          }
        }
        break;
      }
      case 'ArrowLeft': {
        e.preventDefault();
        if (item.entry.kind === 'directory' && item.isExpanded) {
          onToggleFolder(item.entry.entryId, item.currentPath);
        } else if (item.parentId && item.parentId !== rootEntry?.entryId) {
          treeButtonRefs.current.get(item.parentId)?.focus();
        }
        break;
      }
      case 'F2': {
        if (mutationsAllowed && onRenameEntry) {
          e.preventDefault();
          startRename(item.entry, item.currentPath);
        }
        break;
      }
      case 'Enter': {
        e.preventDefault();
        if (item.entry.kind === 'directory') {
          onToggleFolder(item.entry.entryId, item.currentPath);
        } else {
          const parentPath = item.currentPath.includes('/')
            ? item.currentPath.slice(0, item.currentPath.lastIndexOf('/'))
            : '';
          onOpenFile(item.entry, parentPath);
        }
        break;
      }
    }
  };

  const renderInlineCreateRow = (parentId: string, depth: number) => {
    if (!pendingCreate || pendingCreate.parentEntryId !== parentId) return null;
    return (
      <form
        className="files-tree-inline-form"
        style={{ paddingLeft: `${depth * 14 + 22}px` }}
        onSubmit={(e) => {
          e.preventDefault();
          void submitCreate();
        }}
      >
        <span className="files-tree-icon" aria-hidden="true">
          {pendingCreate.kind === 'directory' ? (
            <FolderIcon size={13} className="files-tree-icon-folder" />
          ) : (
            <FilePlusIcon size={13} />
          )}
        </span>
        <input
          ref={inlineInputRef}
          type="text"
          className="files-tree-inline-input"
          aria-label={pendingCreate.kind === 'directory' ? t('newFolderNameAria') : t('newFileNameAria')}
          placeholder={pendingCreate.kind === 'directory' ? t('newFolderPlaceholder') : t('newFilePlaceholder')}
          value={inlineDraft}
          disabled={mutating}
          onChange={(e) => setInlineDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              setPendingCreate(null);
              setActionError(null);
            }
          }}
        />
      </form>
    );
  };

  const renderTreeEntries = (
    parentId: string,
    depth = 0,
    currentPath = '',
    ancestors = new Set<string>()
  ): React.ReactNode => {
    if (ancestors.has(parentId) || depth > 40) {
      return null;
    }
    const currentAncestors = new Set(ancestors).add(parentId);
    const rawEntries = folderChildren.get(parentId);

    if (!rawEntries) {
      if (loadingFolders.has(parentId)) {
        return (
          <div
            className="files-tree-notice"
            style={{ paddingLeft: `${depth * 14 + 20}px` }}
          >
            {t('readingEllipsis')}
          </div>
        );
      }
      return renderInlineCreateRow(parentId, depth);
    }

    const sortedEntries = sortFilesEntries(rawEntries);
    const visibleEntries = matchedIds
      ? sortedEntries.filter((entry) => matchedIds.has(entry.entryId))
      : sortedEntries;

    if (visibleEntries.length === 0 && (!pendingCreate || pendingCreate.parentEntryId !== parentId)) {
      if (depth === 0 && queryLower) {
        return <div className="files-tree-notice">{t('noMatchingFiles')}</div>;
      }
      return (
        <div
          className="files-tree-notice"
          style={{ paddingLeft: `${depth * 14 + 20}px` }}
        >
          {t('emptyFolder')}
        </div>
      );
    }

    return (
      <>
        {renderInlineCreateRow(parentId, depth)}
        {visibleEntries.map((entry) => {
          const isDir = entry.kind === 'directory';
          const isExpanded = Boolean(queryLower) || expandedFolders.has(entry.entryId);
          const isSelected = activeFileId === entry.entryId;
          const isFocusedFolder =
            isDir &&
            entry.entryId === activeFolderEntryId &&
            (!activeFileId || folderRevealTarget?.entryId === entry.entryId);
          const pathForEntry = currentPath
            ? `${currentPath}/${entry.displayName}`
            : entry.displayName;
          const isRenaming = pendingRename?.entry.entryId === entry.entryId;

          const flatItem: FlatTreeItem = {
            entry,
            depth,
            currentPath: pathForEntry,
            parentId,
            isExpanded,
          };

          return (
            <React.Fragment key={entry.entryId}>
              {isRenaming ? (
                <form
                  className="files-tree-inline-form"
                  style={{ paddingLeft: `${depth * 14 + 22}px` }}
                  onSubmit={(e) => {
                    e.preventDefault();
                    void submitRename();
                  }}
                >
                  <span className="files-tree-icon" aria-hidden="true">
                    {isDir ? (
                      <FolderIcon size={13} className="files-tree-icon-folder" />
                    ) : (
                      getFileIcon(entry.displayName, 13)
                    )}
                  </span>
                  <input
                    ref={inlineInputRef}
                    type="text"
                    className="files-tree-inline-input"
                    aria-label={t('renameEntryAria', { name: entry.displayName })}
                    value={inlineDraft}
                    disabled={mutating}
                    onChange={(e) => setInlineDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        setPendingRename(null);
                        setActionError(null);
                      }
                    }}
                  />
                </form>
              ) : (
                <button
                  type="button"
                  ref={(el) => {
                    if (el) treeButtonRefs.current.set(entry.entryId, el);
                    else treeButtonRefs.current.delete(entry.entryId);
                  }}
                  draggable={true}
                  data-entry-kind={entry.kind}
                  data-relative-path={pathForEntry}
                  aria-current={isSelected || isFocusedFolder ? 'true' : undefined}
                  className={`files-tree-row${isSelected ? ' active' : ''}${
                    isFocusedFolder ? ' files-tree-row--folder-focused' : ''
                  }`}
                  style={{ paddingLeft: `${depth * 14 + 8}px` }}
                  onKeyDown={(e) => handleTreeKeyDown(e, flatItem)}
                  onDragStart={(event) => {
                    if (!currentWsId || !resourceId) return;
                    event.dataTransfer.setData(
                      'application/x-kite-files-entry',
                      JSON.stringify({
                        workspaceId: currentWsId,
                        resourceId,
                        entryId: entry.entryId,
                        relativePath: pathForEntry,
                        kind: entry.kind,
                        name: entry.displayName,
                      })
                    );
                    event.dataTransfer.effectAllowed = 'copy';
                  }}
                  onClick={() => {
                    if (isDir) {
                      onToggleFolder(entry.entryId, pathForEntry);
                    } else {
                      onOpenFile(entry, currentPath);
                    }
                  }}
                  onDoubleClick={(e) => {
                    e.preventDefault();
                    if (!isDir && onOpenDefaultApp) {
                      onOpenDefaultApp(pathForEntry);
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    handleContextMenu(e, entry, pathForEntry, depth);
                  }}
                  title={
                    entry.byteSize !== undefined
                      ? `${entry.displayName} · ${formatByteSize(entry.byteSize)}`
                      : entry.displayName
                  }
                >
                  <span aria-hidden="true" className="files-tree-chevron">
                    {isDir ? (
                      isExpanded ? (
                        <ChevronDownIcon size={11} />
                      ) : (
                        <ChevronRightIcon size={11} />
                      )
                    ) : null}
                  </span>
                  <span aria-hidden="true" className="files-tree-icon">
                    {isDir ? (
                      isExpanded ? (
                        <FolderOpenIcon size={13} className="files-tree-icon-folder" />
                      ) : (
                        <FolderIcon size={13} className="files-tree-icon-folder" />
                      )
                    ) : (
                      getFileIcon(entry.displayName, 13)
                    )}
                  </span>
                  <span className="files-tree-name">{entry.displayName}</span>
                  {entry.byteSize !== undefined && (
                    <span className="files-tree-size">
                      {formatByteSize(entry.byteSize)}
                    </span>
                  )}
                </button>
              )}
              {isDir &&
                isExpanded &&
                entry.entryId !== parentId &&
                !currentAncestors.has(entry.entryId) &&
                renderTreeEntries(entry.entryId, depth + 1, pathForEntry, currentAncestors)}
            </React.Fragment>
          );
        })}
      </>
    );
  };

  const targetCreateParentId = activeFolderEntryId || rootEntry?.entryId || null;
  const targetCreateDepth = activeFolderPath
    ? activeFolderPath.split('/').filter(Boolean).length
    : 0;

  return (
    <>
      <section
        ref={sectionRef}
        aria-label={t('workspaceFilesAria', { name: rootEntry?.displayName || t('workspaceFallback') })}
        className="files-tree-panel"
        style={{ width: `${treeWidth}px`, minWidth: '150px' }}
      >
        {rootEntry && (
          <div className="files-tree-header">
            <div className="files-tree-search">
              <SearchIcon size={12} className="files-tree-search-icon" />
              <input
                type="text"
                className="files-tree-search-input"
                aria-label={t('filterFilesAria')}
                placeholder={t('filterFilesPlaceholder')}
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && filterQuery) {
                    e.preventDefault();
                    setFilterQuery('');
                  }
                }}
              />
              {filterQuery && (
                <button
                  type="button"
                  className="files-tree-search-clear"
                  aria-label={t('clearFilterAria')}
                  onClick={() => setFilterQuery('')}
                >
                  <CloseIcon size={9} />
                </button>
              )}
            </div>
            {mutationsAllowed && onCreateEntry && targetCreateParentId && (
              <>
                <button
                  type="button"
                  className="files-tree-action-btn"
                  aria-label={t('newFileLowerAria')}
                  title={t('newFileLowerAria')}
                  onClick={() =>
                    startCreate(targetCreateParentId, activeFolderPath, 'file', targetCreateDepth)
                  }
                >
                  <FilePlusIcon size={13} />
                </button>
                <button
                  type="button"
                  className="files-tree-action-btn"
                  aria-label={t('newFolderLowerAria')}
                  title={t('newFolderLowerAria')}
                  onClick={() =>
                    startCreate(
                      targetCreateParentId,
                      activeFolderPath,
                      'directory',
                      targetCreateDepth
                    )
                  }
                >
                  <FolderPlusIcon size={13} />
                </button>
              </>
            )}
          </div>
        )}

        {actionError && (
          <div className="files-tree-inline-error" role="alert">
            {actionError}
          </div>
        )}

        {pendingDelete && (
          <div
            className="files-tree-confirm-bar"
            role="alertdialog"
            aria-label={t('confirmDeleteAria', { name: pendingDelete.entry.displayName })}
          >
            <span>
              {t('deletePermanentlyPrefix')} <strong>{pendingDelete.entry.displayName}</strong>{' '}
              {t('deletePermanentlySuffix')}
            </span>
            <div className="files-tree-confirm-actions">
              <button
                type="button"
                className="files-toolbar-btn"
                onClick={() => setPendingDelete(null)}
                disabled={mutating}
              >
                {t('cancel')}
              </button>
              <button
                type="button"
                className="files-toolbar-btn files-toolbar-btn--danger-solid"
                onClick={() => void confirmDelete()}
                disabled={mutating}
              >
                {mutating ? t('deletingEllipsis') : t('delete')}
              </button>
            </div>
          </div>
        )}

        <div
          className="files-tree scroll-quiet"
          role="tree"
          aria-label={t('filesAndFoldersAria')}
          tabIndex={0}
        >
          {rootEntry ? (
            renderTreeEntries(rootEntry.entryId, 0)
          ) : loading ? (
            <div className="files-tree-notice">{t('loadingWorkspaceEllipsis')}</div>
          ) : (
            <div className="files-tree-notice">{t('noFilesAvailable')}</div>
          )}
        </div>
      </section>

      {/* Draggable Splitter */}
      <div
        className="files-splitter"
        onPointerDown={onSplitterPointerDown}
      />

      <SidebarContextMenu
        contextMenu={contextMenu}
        onClose={() => setContextMenu(null)}
      />
    </>
  );
};

export const FilesTreePanel = React.memo(FilesTreePanelInner);
