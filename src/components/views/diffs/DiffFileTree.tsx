import React, { useState, useMemo, useCallback, useRef } from 'react';
import { ChevronRight } from 'lucide-react';
import type { DiffLineStat } from '../../../lib/diffs/diffRendering';
import type { GitFileChange } from '../files/gitTypes';
import { STATUS_LETTERS } from '../files/gitTypes';
import { FileTypeIcon, FolderTypeIcon } from '../files/fileTypeIcons';
import { DiffStatBadge } from '../../diffs/DiffStatBadge';
import { buildDiffFileTree, type DiffTreeNode } from './diffFileTree.logic';
import { openDiffInCenterWorkbench } from '../../../lib/filePreviewNav';
import { useMessages } from '../../../lib/i18n';
import { filesDiffsMessages } from '../../../lib/i18n/messages/filesDiffs';

export interface DiffFileTreeProps {
  files: GitFileChange[];
  activePath: string | null;
  onSelectFile: (path: string) => void;
  fileStats?: ReadonlyMap<string, DiffLineStat>;
  workspaceId?: string | null;
  compact?: boolean;
  overlay?: boolean;
}

export const DiffFileTree: React.FC<DiffFileTreeProps> = ({
  files,
  activePath,
  onSelectFile,
  fileStats,
  workspaceId = null,
  compact = false,
  overlay = false,
}) => {
  const { t } = useMessages(filesDiffsMessages);
  const asideRef = useRef<HTMLElement | null>(null);
  const [search, setSearch] = useState('');
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set());

  const handleSelectFile = useCallback(
    (file: GitFileChange) => {
      const isDockInspector =
        compact || Boolean(asideRef.current?.closest('[data-testid="app-browser-sidebar"]'));
      if (isDockInspector) {
        const claimed = openDiffInCenterWorkbench({
          path: file.path,
          workspaceId,
          staged: file.staged,
        });
        if (claimed) return;
      }
      onSelectFile(file.path);
    },
    [compact, onSelectFile, workspaceId]
  );

  const treeNodes = useMemo(() => buildDiffFileTree(files, search), [files, search]);

  const filteredCount = useMemo(() => {
    if (!search.trim()) return files.length;
    const query = search.trim().toLowerCase();
    return files.filter((f) => f.path.toLowerCase().includes(query)).length;
  }, [files, search]);

  const toggleFolder = useCallback((folderPath: string) => {
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(folderPath)) {
        next.delete(folderPath);
      } else {
        next.add(folderPath);
      }
      return next;
    });
  }, []);

  const renderNodes = (nodes: DiffTreeNode[], depth: number): React.ReactNode => {
    return nodes.map((node) => {
      const indentPx = 8 + depth * 12;

      if (node.kind === 'folder') {
        const isCollapsed = !search.trim() && collapsedFolders.has(node.path);
        return (
          <li key={node.id} className="diffs-tree-folder">
            <button
              type="button"
              className="diffs-tree-folder-btn"
              style={{ paddingLeft: `${indentPx}px` }}
              onClick={() => toggleFolder(node.path)}
              aria-expanded={!isCollapsed}
              title={
                node.fileCount === 1
                  ? t('folderFileCountOne', { path: node.path })
                  : t('folderFileCountMany', { path: node.path, count: node.fileCount })
              }
            >
              <span
                className={`diffs-tree-folder-chevron${isCollapsed ? ' collapsed' : ''}`}
                aria-hidden="true"
              >
                <ChevronRight size={12} strokeWidth={1.75} />
              </span>
              <FolderTypeIcon open={!isCollapsed} size={12} className="diffs-tree-icon" />
              <span className="diffs-tree-folder-label">{node.name}</span>
              <span className="diffs-tree-folder-count" aria-hidden="true">{node.fileCount}</span>
            </button>
            {!isCollapsed && (
              <ul className="diffs-tree-list diffs-tree-list--nested">
                {renderNodes(node.children, depth + 1)}
              </ul>
            )}
          </li>
        );
      }

      const { file } = node;
      const letter = STATUS_LETTERS[file.status] || 'M';
      const isSelected = activePath === file.path;
      const stat = fileStats?.get(file.path);

      return (
        <li key={node.id}>
          <button
            type="button"
            className={`diffs-tree-item${isSelected ? ' selected' : ''}`}
            style={{ paddingLeft: `${indentPx + 12}px` }}
            onClick={() => handleSelectFile(file)}
            title={file.path}
          >
            <FileTypeIcon filePath={node.name} size={12} className="diffs-tree-icon" />
            <span className="diffs-tree-file-name">{node.name}</span>
            {stat && (
              <DiffStatBadge additions={stat.additions} deletions={stat.deletions} compact />
            )}
            {file.staged && (
              <span
                className="diffs-tree-staged-dot"
                title={t('stagedLabel')}
                aria-label={t('stagedLabel')}
              />
            )}
            <span className={`diffs-tree-status-letter ${file.status}`}>
              {letter}
            </span>
          </button>
        </li>
      );
    });
  };

  return (
    <aside
      ref={asideRef}
      className={`diffs-file-tree${overlay ? ' diffs-file-tree--overlay' : ''}`}
      aria-label={t('modifiedFilesNavAria')}
    >
      <div className="diffs-file-tree-header">
        <div className="diffs-file-tree-title-row">
          <span>{t('filesLabel')}</span>
          <span className="diffs-file-tree-count">
            {t('countOfTotal', { filtered: filteredCount, total: files.length })}
          </span>
        </div>
        <input
          type="text"
          className="diffs-tree-search"
          placeholder={t('filterFilesPlaceholder')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label={t('filterFilesAria')}
        />
      </div>

      <ul className="diffs-tree-list scroll-quiet">{renderNodes(treeNodes, 0)}</ul>
    </aside>
  );
};
