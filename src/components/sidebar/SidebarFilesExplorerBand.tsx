import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  Folder,
  FolderOpen,
  GitBranch,
  RefreshCw,
  Search,
} from 'lucide-react';
import { ensureFilesResource, listFilesDirectory } from '../../lib/ipc/files';
import { readWorkspaceChanges, type WorkspaceFileChange } from '../../lib/ipc/git';
import { isTauriEnvironment } from '../../lib/ipc';
import { OPEN_RIGHT_DOCK_FILE_EVENT } from '../../lib/filePreviewNav';
import { OPEN_LAYOUT_FILE_EVENT } from '../layout-composer/layoutComposerTypes';
import { useEffectiveLayoutStructure } from '../../lib/templates/useSurfaceSlot';
import { useMessages } from '../../lib/i18n/react';
import { sidebarNavigationMessages } from '../../lib/i18n/messages/sidebarNavigation';
import type { FilesEntry } from '../../types';
import './sidebar-files-explorer.css';

export interface SidebarFilesExplorerBandProps {
  workspaceId: string | null;
  workspaceName?: string | null;
  onOpenFile?: (relativePath: string) => void;
  onSwitchToThreads?: () => void;
}

export const SidebarFilesExplorerBand: React.FC<SidebarFilesExplorerBandProps> = ({
  workspaceId,
  workspaceName,
  onOpenFile,
  onSwitchToThreads,
}) => {
  const [resourceId, setResourceId] = useState<string | null>(null);
  const [entriesByParent, setEntriesByParent] = useState<Record<string, FilesEntry[]>>({});
  const [rootId, setRootId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [changes, setChanges] = useState<WorkspaceFileChange[]>([]);
  const [branch, setBranch] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const { t } = useMessages(sidebarNavigationMessages);
  const layoutStructure = useEffectiveLayoutStructure();
  const hasCodeCompanion =
    layoutStructure.shellComposition?.workspaceCompanion === 'code-editor-left' ||
    layoutStructure.shellComposition?.workspaceCompanion === 'code-editor-top';

  const loadRoot = useCallback(async () => {
    if (!workspaceId || !isTauriEnvironment()) {
      setEntriesByParent({});
      setRootId(null);
      setChanges([]);
      return;
    }
    setLoading(true);
    try {
      const [resourceRes, gitRes] = await Promise.all([
        ensureFilesResource(workspaceId),
        readWorkspaceChanges(workspaceId).catch(() => null),
      ]);
      const nextResourceId = resourceRes.resourceId;
      const nextRootId = resourceRes.root.entryId;
      setResourceId(nextResourceId);
      setRootId(nextRootId);
      setChanges(gitRes?.files ?? []);
      setBranch(gitRes?.branch ?? null);
      const dirRes = await listFilesDirectory(workspaceId, nextResourceId, nextRootId);
      setEntriesByParent({ [nextRootId]: dirRes.entries ?? [] });
    } catch {
      setEntriesByParent({});
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    void loadRoot();
  }, [loadRoot]);

  const toggleFolder = async (entry: FilesEntry) => {
    const nextOpen = !expanded[entry.entryId];
    setExpanded((prev) => ({ ...prev, [entry.entryId]: nextOpen }));
    if (nextOpen && !entriesByParent[entry.entryId] && workspaceId && resourceId) {
      try {
        const res = await listFilesDirectory(workspaceId, resourceId, entry.entryId);
        setEntriesByParent((prev) => ({ ...prev, [entry.entryId]: res.entries ?? [] }));
      } catch {
        // leave empty on error
      }
    }
  };

  const handleSelectFile = (relativePath: string) => {
    if (hasCodeCompanion && typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent(OPEN_LAYOUT_FILE_EVENT, {
          detail: { relativePath, workspaceId },
        })
      );
      return;
    }
    if (onOpenFile) {
      onOpenFile(relativePath);
      return;
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent(OPEN_RIGHT_DOCK_FILE_EVENT, { detail: { relativePath } })
      );
    }
  };

  const normalizedQuery = query.trim().toLowerCase();
  const changedByPath = useMemo(() => new Map(changes.map((c) => [c.path, c.status])), [changes]);

  const renderTree = (parentId: string, parentRelPath: string, depth: number): React.ReactNode => {
    const list = entriesByParent[parentId] ?? [];
    const sorted = [...list].sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
      return a.displayName.localeCompare(b.displayName);
    });
    return sorted
      .filter((entry) => {
        if (!normalizedQuery) return true;
        return entry.displayName.toLowerCase().includes(normalizedQuery) || entry.kind === 'directory';
      })
      .map((entry) => {
        const isDir = entry.kind === 'directory';
        const isOpen = Boolean(expanded[entry.entryId]);
        const relPath = parentRelPath ? `${parentRelPath}/${entry.displayName}` : entry.displayName;
        const gitStatus = changedByPath.get(relPath);
        return (
          <div key={entry.entryId} className="sfe-node">
            <button
              className="sfe-row"
              data-depth={Math.min(depth, 4)}
              onClick={() => (isDir ? void toggleFolder(entry) : handleSelectFile(relPath))}
              title={relPath}
              type="button"
            >
              <span className="sfe-row__chevron" aria-hidden="true">
                {isDir ? isOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} /> : null}
              </span>
              <span className="sfe-row__icon" aria-hidden="true">
                {isDir ? (
                  isOpen ? <FolderOpen size={13} /> : <Folder size={13} />
                ) : (
                  <FileCode2 size={13} />
                )}
              </span>
              <span className="sfe-row__name">{entry.displayName}</span>
              {gitStatus && <span className="sfe-row__git">{gitStatus[0].toUpperCase()}</span>}
            </button>
            {isDir && isOpen && renderTree(entry.entryId, relPath, depth + 1)}
          </div>
        );
      });
  };

  return (
    <div className="sfe-band" data-testid="sidebar-files-explorer-band">
      <div className="sfe-head">
        <div className="sfe-head__meta">
          <span className="sfe-head__title">{workspaceName || t('files')}</span>
          {branch && (
            <span className="sfe-head__branch">
              <GitBranch aria-hidden="true" size={10} />
              <span>{branch}</span>
            </span>
          )}
        </div>
        <div className="sfe-head__actions">
          <button
            aria-label={t('refreshExplorer')}
            className="sfe-icon-btn"
            disabled={loading}
            onClick={() => void loadRoot()}
            type="button"
          >
            <RefreshCw size={12} />
          </button>
          {onSwitchToThreads && (
            <button
              className="sfe-switch-btn"
              data-testid="sidebar-files-to-threads"
              onClick={onSwitchToThreads}
              type="button"
            >
              {t('threadsHeading')}
            </button>
          )}
        </div>
      </div>

      <label className="sfe-search">
        <Search aria-hidden="true" size={12} />
        <input
          aria-label={t('filterWorkspaceFilesAria')}
          className="sfe-search__input"
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('searchFilePlaceholder')}
          type="search"
          value={query}
        />
      </label>

      {changes.length > 0 && (
        <div className="sfe-changes">
          <span className="sfe-section-label">{t('changesCount', { count: changes.length })}</span>
          {changes.slice(0, 5).map((file) => (
            <button
              key={file.path}
              className="sfe-change-row"
              onClick={() => handleSelectFile(file.path)}
              title={file.path}
              type="button"
            >
              <span className="sfe-row__git">{file.status[0].toUpperCase()}</span>
              <span className="sfe-row__name">{file.path}</span>
            </button>
          ))}
        </div>
      )}

      <div className="sfe-tree" data-testid="sidebar-files-tree">
        <span className="sfe-section-label">{t('explorerHeading')}</span>
        {rootId ? (
          renderTree(rootId, '', 0)
        ) : (
          <div className="sfe-empty">
            {workspaceId ? t('loadingFiles') : t('selectWorkspaceToExplore')}
          </div>
        )}
      </div>
    </div>
  );
};
