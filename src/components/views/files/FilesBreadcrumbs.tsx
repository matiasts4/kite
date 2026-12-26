import React, { useMemo } from 'react';
import type { FilesEntry } from '../../../types';
import type { OpenFileTab } from './CodeEditorPane';
import { useMessages } from '../../../lib/i18n';
import { filesDiffsMessages } from '../../../lib/i18n/messages/filesDiffs';
import { useFilePathContextMenu } from './FilePathCopyTrigger';

export interface BreadcrumbSegment {
  name: string;
  path: string;
  entryId?: string;
  isFolder: boolean;
  isFile: boolean;
  isEllipsis?: boolean;
  fullTitle?: string;
}

export interface FilesBreadcrumbsProps {
  workspaceName?: string;
  rootEntry?: FilesEntry | null;
  activeTab: OpenFileTab | null;
  activeFolderPath?: string;
  pathToEntryId?: Map<string, string>;
  expandedFolders?: Set<string>;
  inline?: boolean;
  isModified?: boolean;
  onSelectActiveFile?: (entryId: string) => void;
  onSetActiveFolderPath?: (path: string) => void;
  onToggleFolder?: (folderEntryId: string, folderRelativePath: string) => void;
  onRevealInExplorer?: (path: string) => void;
}

export const FilesBreadcrumbs: React.FC<FilesBreadcrumbsProps> = ({
  workspaceName,
  rootEntry = null,
  activeTab,
  activeFolderPath = '',
  pathToEntryId,
  expandedFolders,
  inline = false,
  isModified = false,
  onSelectActiveFile,
  onSetActiveFolderPath,
  onToggleFolder,
  onRevealInExplorer,
}) => {
  const { t } = useMessages(filesDiffsMessages);
  const { openPathMenu, contextMenuNode } = useFilePathContextMenu(onRevealInExplorer);
  const breadcrumbSegments: BreadcrumbSegment[] = useMemo(() => {
    const rootName = workspaceName || (rootEntry ? rootEntry.displayName : t('workspaceFallback'));
    const rootSeg: BreadcrumbSegment = {
      name: rootName,
      path: '',
      entryId: rootEntry?.entryId,
      isFolder: true,
      isFile: false,
    };

    const targetPath = activeTab ? activeTab.relativePath : activeFolderPath;
    if (!targetPath) return [rootSeg];

    const normalizedTarget = targetPath.replace(/\\/g, '/');
    const isExternalAbsolute =
      /^[a-zA-Z]:\//.test(normalizedTarget) || normalizedTarget.startsWith('/');
    const parts = normalizedTarget.split('/').filter(Boolean);
    if (parts.length === 0) return [rootSeg];

    const buildPartSeg = (index: number): BreadcrumbSegment => {
      const part = parts[index];
      const accumulated = isExternalAbsolute
        ? normalizedTarget.startsWith('/')
          ? `/${parts.slice(0, index + 1).join('/')}`
          : parts.slice(0, index + 1).join('/')
        : parts.slice(0, index + 1).join('/');
      const isLast = index === parts.length - 1;
      const isFile = isLast && activeTab !== null && activeTab.relativePath === targetPath;
      return {
        name: part,
        path: accumulated,
        entryId: isExternalAbsolute ? undefined : pathToEntryId?.get(accumulated),
        isFolder: !isFile,
        isFile,
        fullTitle: isFile ? targetPath : accumulated,
      };
    };

    // In inline single-row headers, collapse deep or external paths so the active filename stays readable.
    if (inline && isExternalAbsolute) {
      const fileSeg = buildPartSeg(parts.length - 1);
      if (parts.length <= 2) {
        return parts.map((_, idx) => buildPartSeg(idx));
      }
      const parentSeg = buildPartSeg(parts.length - 2);
      const ellipsisSeg: BreadcrumbSegment = {
        name: '…',
        path: '__external_ellipsis__',
        isFolder: true,
        isFile: false,
        isEllipsis: true,
        fullTitle: normalizedTarget,
      };
      return [ellipsisSeg, parentSeg, fileSeg];
    }

    if (inline && parts.length > 3) {
      const parentSeg = buildPartSeg(parts.length - 2);
      const leafSeg = buildPartSeg(parts.length - 1);
      const ellipsisSeg: BreadcrumbSegment = {
        name: '…',
        path: '__workspace_ellipsis__',
        isFolder: true,
        isFile: false,
        isEllipsis: true,
        fullTitle: normalizedTarget,
      };
      return [rootSeg, ellipsisSeg, parentSeg, leafSeg];
    }

    const segs: BreadcrumbSegment[] = isExternalAbsolute ? [] : [rootSeg];
    for (let i = 0; i < parts.length; i++) {
      segs.push(buildPartSeg(i));
    }
    return segs;
  }, [workspaceName, rootEntry, activeTab, activeFolderPath, pathToEntryId, inline, t]);

  const handleBreadcrumbClick = (seg: BreadcrumbSegment) => {
    if (seg.isEllipsis) return;
    if (seg.isFile && activeTab) {
      onSelectActiveFile?.(activeTab.entryId);
      return;
    }
    if (seg.path === '') {
      onSetActiveFolderPath?.('');
      if (rootEntry && expandedFolders && !expandedFolders.has(rootEntry.entryId)) {
        onToggleFolder?.(rootEntry.entryId, '');
      }
      return;
    }
    const folderEntryId = seg.entryId || pathToEntryId?.get(seg.path);
    if (folderEntryId) {
      onToggleFolder?.(folderEntryId, seg.path);
    } else {
      onSetActiveFolderPath?.(seg.path);
    }
  };

  return (
    <>
      <nav
        aria-label={t('breadcrumbsAria')}
        className={inline ? 'files-breadcrumbs files-breadcrumbs--inline' : 'files-breadcrumbs'}
      >
        {breadcrumbSegments.map((seg, idx) => {
          const isLast = idx === breadcrumbSegments.length - 1;
          const menuPath = seg.isFile && activeTab ? activeTab.relativePath : seg.path;
          return (
            <React.Fragment key={seg.path || 'root'}>
              {idx > 0 && (
                <span className="files-breadcrumb-sep" aria-hidden="true">
                  /
                </span>
              )}
              {seg.isEllipsis ? (
                <span
                  className="files-breadcrumb-ellipsis"
                  title={seg.fullTitle || seg.name}
                  aria-hidden="true"
                >
                  {seg.name}
                </span>
              ) : (
                <button
                  type="button"
                  className={`files-breadcrumb-btn${isLast ? ' active' : ''}${
                    seg.isFile && activeTab?.isPreview ? ' files-breadcrumb-btn--preview' : ''
                  }`}
                  onClick={() => handleBreadcrumbClick(seg)}
                  onContextMenu={(e) =>
                    openPathMenu(e, menuPath, {
                      title: seg.name,
                      allowCopy: Boolean(menuPath),
                    })
                  }
                  title={seg.fullTitle || seg.path || seg.name}
                >
                  {seg.isFile && isModified && (
                    <span className="files-tab-dot" title={t('modifiedTitle')} />
                  )}
                  <span className="files-breadcrumb-label">{seg.name}</span>
                </button>
              )}
            </React.Fragment>
          );
        })}
      </nav>
      {contextMenuNode}
    </>
  );
};
