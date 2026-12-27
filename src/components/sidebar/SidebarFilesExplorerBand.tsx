import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Braces,
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  MessageSquare,
  RefreshCw,
  Settings2,
  X,
} from 'lucide-react';
import { ensureFilesResource, listFilesDirectory } from '../../lib/ipc/files';
import { readWorkspaceChanges, type WorkspaceFileChange } from '../../lib/ipc/git';
import { isTauriEnvironment } from '../../lib/ipc';
import { OPEN_RIGHT_DOCK_FILE_EVENT } from '../../lib/filePreviewNav';
import { setShared, useExtensionSharedState } from '../../lib/extensions/extensionSharedBus';
import { CODE_STUDIO_ACTIVE_SURFACE_KEY } from '../layout-composer/IdeStatusBand';
import { CODE_STUDIO_ACTIVE_FILE_PATH_KEY } from '../layout-composer/CodeStudioHeader';
import {
  OPEN_LAYOUT_FILE_EVENT,
  queuePendingLayoutFileOpen,
} from '../layout-composer/layoutComposerTypes';
import { useEffectiveLayoutStructure } from '../../lib/templates/useSurfaceSlot';
import { useActiveLayoutId } from './useSidebarWidth';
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

function normalizeRelPath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\/+|^\.\//g, '');
}

function splitFilePath(relPath: string): { fileName: string; dirPrefix: string } {
  const normalized = normalizeRelPath(relPath);
  const slashIdx = normalized.lastIndexOf('/');
  if (slashIdx === -1) {
    return { fileName: normalized, dirPrefix: '' };
  }
  return {
    fileName: normalized.slice(slashIdx + 1),
    dirPrefix: normalized.slice(0, slashIdx + 1),
  };
}

function renderFileIcon(fileName: string): React.ReactNode {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.json') || lower.endsWith('.jsonc') || lower.endsWith('.json5')) {
    return <Braces aria-hidden="true" size={14} strokeWidth={1.5} />;
  }
  if (
    lower.endsWith('.md') ||
    lower.endsWith('.mdx') ||
    lower.endsWith('.txt') ||
    lower.endsWith('.rst')
  ) {
    return <FileText aria-hidden="true" size={14} strokeWidth={1.5} />;
  }
  if (
    lower.startsWith('.') ||
    lower.endsWith('.toml') ||
    lower.endsWith('.yaml') ||
    lower.endsWith('.yml') ||
    lower.endsWith('.ini') ||
    lower.endsWith('.env') ||
    lower.endsWith('.cfg') ||
    lower.endsWith('.conf') ||
    lower.endsWith('.lock') ||
    lower.includes('.config.')
  ) {
    return <Settings2 aria-hidden="true" size={14} strokeWidth={1.5} />;
  }
  return <FileCode2 aria-hidden="true" size={14} strokeWidth={1.5} />;
}

export const SidebarFilesExplorerBand: React.FC<SidebarFilesExplorerBandProps> = ({
  workspaceId,
  onOpenFile,
  onSwitchToThreads,
}) => {
  const [resourceId, setResourceId] = useState<string | null>(null);
  const [entriesByParent, setEntriesByParent] = useState<Record<string, FilesEntry[]>>({});
  const [rootId, setRootId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [changes, setChanges] = useState<WorkspaceFileChange[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [localActiveFile, setLocalActiveFile] = useState<string | null>(null);
  const autoExpandedWsRef = useRef<string | null>(null);
  const { t } = useMessages(sidebarNavigationMessages);
  const activeLayoutId = useActiveLayoutId();
  const layoutStructure = useEffectiveLayoutStructure();
  const [sharedActiveFile] = useExtensionSharedState<string | null>(
    CODE_STUDIO_ACTIVE_FILE_PATH_KEY,
    null
  );
  const activeFilePath = normalizeRelPath(sharedActiveFile || localActiveFile || '');
  const hasCodeCompanion =
    activeLayoutId === 'workbench' ||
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
      const dirRes = await listFilesDirectory(workspaceId, nextResourceId, nextRootId);
      const rootEntries = (dirRes.entries ?? []).filter((e) => e.displayName !== '.git');
      const nextMap: Record<string, FilesEntry[]> = { [nextRootId]: rootEntries };

      if (autoExpandedWsRef.current !== workspaceId) {
        autoExpandedWsRef.current = workspaceId;
        const srcEntry = rootEntries.find(
          (entry) => entry.kind === 'directory' && entry.displayName === 'src'
        );
        if (srcEntry) {
          try {
            const srcRes = await listFilesDirectory(workspaceId, nextResourceId, srcEntry.entryId);
            nextMap[srcEntry.entryId] = (srcRes.entries ?? []).filter(
              (e) => e.displayName !== '.git'
            );
            setExpanded((prev) => ({ ...prev, [srcEntry.entryId]: true }));
          } catch {
            setExpanded((prev) => ({ ...prev, [srcEntry.entryId]: true }));
          }
        }
      }

      setEntriesByParent(nextMap);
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
        setEntriesByParent((prev) => ({
          ...prev,
          [entry.entryId]: (res.entries ?? []).filter((e) => e.displayName !== '.git'),
        }));
      } catch {
        // leave empty on error
      }
    }
  };

  const handleSelectFile = (relativePath: string) => {
    const normalized = normalizeRelPath(relativePath);
    setLocalActiveFile(normalized);
    if (hasCodeCompanion && typeof window !== 'undefined') {
      const detail = { relativePath: normalized, workspaceId };
      if (activeLayoutId === 'workbench') {
        queuePendingLayoutFileOpen(detail);
        setShared(CODE_STUDIO_ACTIVE_FILE_PATH_KEY, normalized);
        setShared(CODE_STUDIO_ACTIVE_SURFACE_KEY, 'code-studio-files');
      }
      window.dispatchEvent(new CustomEvent(OPEN_LAYOUT_FILE_EVENT, { detail }));
      return;
    }
    if (onOpenFile) {
      onOpenFile(normalized);
      return;
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent(OPEN_RIGHT_DOCK_FILE_EVENT, { detail: { relativePath: normalized } })
      );
    }
  };

  const normalizedQuery = query.trim().toLowerCase();
  const changedByPath = useMemo(
    () => new Map(changes.map((c) => [normalizeRelPath(c.path), c.status])),
    [changes]
  );

  const visibleChanges = useMemo(() => {
    if (!normalizedQuery) return changes;
    return changes.filter((file) => file.path.toLowerCase().includes(normalizedQuery));
  }, [changes, normalizedQuery]);

  const renderTree = (parentId: string, parentRelPath: string, depth: number): React.ReactNode => {
    const list = (entriesByParent[parentId] ?? []).filter((entry) => entry.displayName !== '.git');
    const sorted = [...list].sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
      return a.displayName.localeCompare(b.displayName);
    });
    return sorted
      .filter((entry) => {
        if (!normalizedQuery) return true;
        return (
          entry.displayName.toLowerCase().includes(normalizedQuery) || entry.kind === 'directory'
        );
      })
      .map((entry) => {
        const isDir = entry.kind === 'directory';
        const isOpen = Boolean(expanded[entry.entryId]);
        const relPath = parentRelPath ? `${parentRelPath}/${entry.displayName}` : entry.displayName;
        const normalizedRel = normalizeRelPath(relPath);
        const gitStatus = changedByPath.get(normalizedRel);
        const statusLetter = gitStatus ? gitStatus[0].toUpperCase() : null;
        const isActive = !isDir && activeFilePath !== '' && activeFilePath === normalizedRel;
        return (
          <div key={entry.entryId} className="sfe-node">
            <button
              aria-current={isActive ? 'true' : undefined}
              className="sfe-row"
              data-active={isActive ? 'true' : undefined}
              data-depth={Math.min(depth, 5)}
              onClick={() => (isDir ? void toggleFolder(entry) : handleSelectFile(normalizedRel))}
              title={normalizedRel}
              type="button"
            >
              {isDir ? (
                <span aria-hidden="true" className="sfe-row__chevron">
                  {isOpen ? (
                    <ChevronDown size={12} strokeWidth={1.5} />
                  ) : (
                    <ChevronRight size={12} strokeWidth={1.5} />
                  )}
                </span>
              ) : (
                <span aria-hidden="true" className="sfe-row__chevron" />
              )}
              <span aria-hidden="true" className="sfe-row__icon">
                {isDir ? (
                  isOpen ? (
                    <FolderOpen size={14} strokeWidth={1.5} />
                  ) : (
                    <Folder size={14} strokeWidth={1.5} />
                  )
                ) : (
                  renderFileIcon(entry.displayName)
                )}
              </span>
              <span className="sfe-row__name">{entry.displayName}</span>
              {statusLetter && (
                <span className="sfe-row__git" data-git-status={statusLetter}>
                  {statusLetter}
                </span>
              )}
            </button>
            {isDir && isOpen && (
              <div className="sfe-children" data-depth={Math.min(depth + 1, 5)}>
                {renderTree(entry.entryId, normalizedRel, depth + 1)}
              </div>
            )}
          </div>
        );
      });
  };

  return (
    <div className="sfe-band" data-testid="sidebar-files-explorer-band">
      <div className="sfe-head">
        <span className="sfe-head__title">
          <Folder aria-hidden="true" size={14} strokeWidth={1.5} />
          <span>{t('files')}</span>
        </span>
        <div className="sfe-head__actions">
          <button
            aria-label={t('threadsHeading')}
            className="sfe-icon-btn"
            data-testid="sidebar-files-to-threads"
            disabled={!onSwitchToThreads}
            onClick={onSwitchToThreads}
            title={t('threadsHeading')}
            type="button"
          >
            <MessageSquare aria-hidden="true" size={14} strokeWidth={1.5} />
          </button>
          <button
            aria-label={t('refreshExplorer')}
            className="sfe-icon-btn"
            data-loading={loading ? 'true' : undefined}
            disabled={loading}
            onClick={() => void loadRoot()}
            title={t('refreshExplorer')}
            type="button"
          >
            <RefreshCw aria-hidden="true" size={14} strokeWidth={1.5} />
          </button>
        </div>
      </div>

      <div className="sfe-search-wrap">
        <label className="sfe-search">
          <input
            aria-label={t('filterWorkspaceFilesAria')}
            className="sfe-search__input"
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter files..."
            type="text"
            value={query}
          />
          {query ? (
            <button
              aria-label="Clear filter"
              className="sfe-search__clear"
              onClick={() => setQuery('')}
              type="button"
            >
              <X aria-hidden="true" size={12} strokeWidth={1.5} />
            </button>
          ) : (
            <kbd aria-hidden="true" className="sfe-search__kbd">
              ⌘P
            </kbd>
          )}
        </label>
      </div>

      {visibleChanges.length > 0 && (
        <div className="sfe-changes">
          <span className="sfe-section-label">{`Changed · ${visibleChanges.length}`}</span>
          {visibleChanges.slice(0, 5).map((file) => {
            const normalizedPath = normalizeRelPath(file.path);
            const { fileName, dirPrefix } = splitFilePath(normalizedPath);
            const statusLetter = file.status[0]?.toUpperCase() || 'M';
            const isActive = activeFilePath !== '' && activeFilePath === normalizedPath;
            return (
              <button
                key={file.path}
                aria-current={isActive ? 'true' : undefined}
                className="sfe-change-row"
                data-active={isActive ? 'true' : undefined}
                onClick={() => handleSelectFile(normalizedPath)}
                title={normalizedPath}
                type="button"
              >
                <span aria-hidden="true" className="sfe-row__icon">
                  {renderFileIcon(fileName)}
                </span>
                <span className="sfe-change-row__label">
                  <span className="sfe-change-row__file">{fileName}</span>
                  {dirPrefix && <span className="sfe-change-row__dir">{dirPrefix}</span>}
                </span>
                <span className="sfe-row__git" data-git-status={statusLetter}>
                  {statusLetter}
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div className="sfe-tree" data-testid="sidebar-files-tree">
        <span className="sfe-section-label">{t('files')}</span>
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
