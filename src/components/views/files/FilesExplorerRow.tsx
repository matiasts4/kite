import React from 'react';
import { ChevronRight, Loader2 } from 'lucide-react';
import type { FilesEntry } from '../../../types';
import type { FlatTreeItem } from './FilesTreePanel';
import { FileTypeIcon, FolderTypeIcon } from './fileTypeIcons';
import { STATUS_LETTERS, type GitFileStatus } from './gitTypes';
import { formatByteSize } from './MediaPreviewPane';

function statusClassName(status: GitFileStatus | undefined): string {
  return status ? `files-explorer__git-${status}` : '';
}

function buildGuideStates(
  relPath: string,
  depth: number,
  activeAncestors: ReadonlySet<string>,
  lastOpenedFolderPath: string | null,
): boolean[] {
  if (depth <= 0) return [];
  const segments = relPath.split('/');
  const states: boolean[] = [];
  let prefix = '';
  for (let level = 0; level < depth; level += 1) {
    const seg = segments[level];
    if (seg === undefined) break;
    prefix = prefix ? `${prefix}/${seg}` : seg;
    states.push(activeAncestors.has(prefix) || lastOpenedFolderPath === prefix);
  }
  return states;
}

export interface FilesExplorerRowProps {
  entry: FilesEntry;
  depth: number;
  relPath: string;
  parentId: string;
  isExpanded: boolean;
  isFolderLoading: boolean;
  isSelected: boolean;
  isActiveFile: boolean;
  isActiveAncestor: boolean;
  isLastOpenedFolder: boolean;
  isFlashing: boolean;
  activeAncestors: ReadonlySet<string>;
  lastOpenedFolderPath: string | null;
  gitStatus?: GitFileStatus;
  workspaceId: string | null;
  resourceId: string | null;
  buttonRef: (el: HTMLButtonElement | null) => void;
  onToggleFolder: (entryId: string, relPath: string) => void;
  onOpenFile: (relPath: string) => void;
  onKeyDown: (event: React.KeyboardEvent, item: FlatTreeItem) => void;
  onContextMenu: (
    event: React.MouseEvent,
    entry: FilesEntry,
    relPath: string,
    depth: number,
  ) => void;
}

export const FilesExplorerRow: React.FC<FilesExplorerRowProps> = React.memo(
  ({
    entry,
    depth,
    relPath,
    parentId,
    isExpanded,
    isFolderLoading,
    isSelected,
    isActiveFile,
    isActiveAncestor,
    isLastOpenedFolder,
    isFlashing,
    activeAncestors,
    lastOpenedFolderPath,
    gitStatus,
    workspaceId,
    resourceId,
    buttonRef,
    onToggleFolder,
    onOpenFile,
    onKeyDown,
    onContextMenu,
  }) => {
    const isDir = entry.kind === 'directory';
    const showCollapsedActiveDot = isDir && !isExpanded && isActiveAncestor;
    const item: FlatTreeItem = { entry, depth, currentPath: relPath, parentId, isExpanded };
    const guideStates = buildGuideStates(relPath, depth, activeAncestors, lastOpenedFolderPath);

    const rowClasses = [
      'files-explorer__row',
      isDir ? 'files-explorer__row--dir' : '',
      isDir && isExpanded ? 'files-explorer__row--expanded' : '',
      isSelected ? 'files-explorer__row--selected' : '',
      !isDir && isActiveFile ? 'files-explorer__row--active-file' : '',
      isDir && isActiveAncestor ? 'files-explorer__row--ancestor' : '',
      isDir && isActiveAncestor && !isExpanded ? 'files-explorer__row--ancestor-collapsed' : '',
      isDir && isLastOpenedFolder ? 'files-explorer__row--last-opened' : '',
      isFlashing ? 'files-explorer__row--flashing' : '',
    ]
      .filter(Boolean)
      .join(' ');

    const pillLeftPx = depth > 0 ? depth * 16 + 2 : 0;
    const rowStyle = {
      paddingLeft: `${depth * 16 + 8}px`,
      '--row-pill-left': `${pillLeftPx}px`,
    } as React.CSSProperties;

    return (
      <button
        type="button"
        ref={buttonRef}
        className={rowClasses}
        data-testid="files-explorer-row"
        data-entry-kind={entry.kind}
        data-relative-path={relPath}
        aria-expanded={isDir ? isExpanded : undefined}
        data-expanded={isDir && isExpanded ? 'true' : undefined}
        data-active-file={!isDir && isActiveFile ? 'true' : undefined}
        data-active-ancestor={isDir && isActiveAncestor ? 'true' : undefined}
        data-last-opened={isDir && isLastOpenedFolder ? 'true' : undefined}
        data-flashing={isFlashing ? 'true' : undefined}
        style={rowStyle}
        draggable
        title={
          entry.byteSize !== undefined
            ? `${relPath} · ${formatByteSize(entry.byteSize)}`
            : relPath
        }
        onDragStart={(event) => {
          if (!workspaceId || !resourceId) return;
          event.dataTransfer.setData(
            'application/x-kite-files-entry',
            JSON.stringify({
              workspaceId,
              resourceId,
              entryId: entry.entryId,
              relativePath: relPath,
              kind: entry.kind,
              name: entry.displayName,
            }),
          );
          event.dataTransfer.effectAllowed = 'copy';
        }}
        onKeyDown={(event) => onKeyDown(event, item)}
        onContextMenu={(event) => onContextMenu(event, entry, relPath, depth)}
        onClick={() => {
          if (isDir) onToggleFolder(entry.entryId, relPath);
          else onOpenFile(relPath);
        }}
      >
        {guideStates.length > 0 ? (
          <span className="files-explorer__guides" aria-hidden="true">
            {guideStates.map((isGuideActive, level) => (
              <span
                key={level}
                className={`files-explorer__guide${isGuideActive ? ' files-explorer__guide--active' : ''}`}
                style={{ left: `${level * 16 + 13}px` }}
              />
            ))}
          </span>
        ) : null}
        <span
          className={`files-explorer__chevron${isExpanded ? ' files-explorer__chevron--expanded' : ''}`}
          aria-hidden="true"
        >
          {isDir ? <ChevronRight size={12} strokeWidth={1.75} /> : null}
        </span>
        <span className="files-explorer__icon" aria-hidden="true">
          {isFolderLoading ? (
            <Loader2 size={12} className="files-explorer__spin" />
          ) : isDir ? (
            <FolderTypeIcon open={isExpanded} size={13} />
          ) : (
            <FileTypeIcon filePath={entry.displayName} size={13} />
          )}
        </span>
        <span
          className={`files-explorer__name${gitStatus ? ` ${statusClassName(gitStatus)}` : ''}`}
        >
          {entry.displayName}
        </span>
        {showCollapsedActiveDot ? (
          <span
            className="files-explorer__active-dot"
            data-testid="files-explorer-active-dot"
            aria-hidden="true"
          />
        ) : null}
        {gitStatus ? (
          <span
            className={`files-explorer__git-letter ${statusClassName(gitStatus)}`}
            data-testid="files-explorer-git-status"
          >
            {STATUS_LETTERS[gitStatus]}
          </span>
        ) : null}
      </button>
    );
  },
);
