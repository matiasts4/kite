import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  FileCode2,
  FileDiff,
  MessageSquarePlus,
  RefreshCw,
  X,
} from 'lucide-react';
import { isTauriEnvironment } from '../../lib/ipc';
import {
  readWorkspaceChanges,
  readWorkspaceFileDiff,
  type DiffLine,
  type WorkspaceFileChange,
} from '../../lib/ipc/git';
import { useModHostSlice } from '../../lib/mods/useModHostSlice';
import {
  OPEN_LAYOUT_FILE_EVENT,
  type OpenLayoutFileDetail,
} from './layoutComposerTypes';
import {
  listWorkspaceTopFiles,
  readWorkspaceRelativeFile,
} from './readWorkspaceRelativeFile';

export interface WorkbenchEditorCompanionProps {
  workspaceId: string | null;
  workspaceName?: string | null;
  orientation?: 'side' | 'top';
  collapsed: boolean;
  onToggleCollapse: () => void;
}

interface OpenCodeTab {
  path: string;
  name: string;
  isModified: boolean;
}

function baseName(p: string): string {
  const parts = p.split('/');
  return parts[parts.length - 1] || p;
}

export const WorkbenchEditorCompanion: React.FC<WorkbenchEditorCompanionProps> = ({
  workspaceId,
  workspaceName,
  orientation = 'top',
  collapsed,
  onToggleCollapse,
}) => {
  const gitSlice = useModHostSlice('git');
  const [changes, setChanges] = useState<WorkspaceFileChange[]>([]);
  const [openTabs, setOpenTabs] = useState<OpenCodeTab[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'code' | 'diff'>('code');
  const [fileText, setFileText] = useState<string>('');
  const [diffLines, setDiffLines] = useState<DiffLine[]>([]);
  const [loading, setLoading] = useState(false);

  const modifiedMap = useMemo(
    () => new Map(changes.map((c) => [c.path, c])),
    [changes]
  );

  const openFileTab = useCallback(
    (relPath: string, preferDiff?: boolean) => {
      const clean = relPath.replace(/\\/g, '/').replace(/^\/+/, '').trim();
      if (!clean) return;
      setOpenTabs((prev) => {
        if (prev.some((t) => t.path === clean)) return prev;
        return [
          ...prev.slice(-5),
          { path: clean, name: baseName(clean), isModified: modifiedMap.has(clean) },
        ];
      });
      setActivePath(clean);
      if (preferDiff !== undefined) {
        setViewMode(preferDiff ? 'diff' : 'code');
      }
    },
    [modifiedMap]
  );

  // Listen to file selections from SidebarFilesExplorerBand
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onOpenFile = (event: Event) => {
      const detail = (event as CustomEvent<OpenLayoutFileDetail | undefined>).detail;
      if (!detail?.relativePath) return;
      if (detail.workspaceId && workspaceId && detail.workspaceId !== workspaceId) return;
      openFileTab(detail.relativePath, detail.preferDiff ?? false);
    };
    window.addEventListener(OPEN_LAYOUT_FILE_EVENT, onOpenFile);
    return () => window.removeEventListener(OPEN_LAYOUT_FILE_EVENT, onOpenFile);
  }, [openFileTab, workspaceId]);

  // Seed initial file tabs when workspace changes
  const seedInitialFiles = useCallback(async () => {
    if (!workspaceId || !isTauriEnvironment()) {
      setChanges([]);
      return;
    }
    try {
      const [gitRes, rootFiles] = await Promise.all([
        readWorkspaceChanges(workspaceId).catch(() => null),
        listWorkspaceTopFiles(workspaceId).catch((): string[] => []),
      ]);
      const nextChanges = gitRes?.files ?? [];
      setChanges(nextChanges);

      const candidates: OpenCodeTab[] = [];
      for (const ch of nextChanges.slice(0, 3)) {
        candidates.push({ path: ch.path, name: baseName(ch.path), isModified: true });
      }
      if (candidates.length === 0) {
        const preferred = ['README.md', 'package.json', 'Cargo.toml'];
        for (const name of preferred) {
          if (rootFiles.includes(name)) {
            candidates.push({ path: name, name, isModified: false });
          }
        }
        if (candidates.length === 0 && rootFiles[0]) {
          candidates.push({ path: rootFiles[0], name: rootFiles[0], isModified: false });
        }
      }
      setOpenTabs(candidates);
      setActivePath((prev) =>
        prev && candidates.some((c) => c.path === prev) ? prev : candidates[0]?.path ?? null
      );
      setViewMode('code');
    } catch {
      setChanges([]);
    }
  }, [workspaceId]);

  useEffect(() => {
    void seedInitialFiles();
  }, [seedInitialFiles]);

  // Load text or diff for active file
  useEffect(() => {
    if (!workspaceId || !activePath || collapsed || !isTauriEnvironment()) {
      return;
    }
    let cancelled = false;
    setLoading(true);
    const modEntry = modifiedMap.get(activePath);

    const load = async () => {
      if (viewMode === 'diff' && modEntry) {
        const diffRes = await readWorkspaceFileDiff(
          workspaceId,
          activePath,
          modEntry.status === 'untracked'
        ).catch(() => null);
        if (!cancelled) {
          setDiffLines(diffRes?.lines ?? []);
          setLoading(false);
        }
      } else {
        const textRes = await readWorkspaceRelativeFile(workspaceId, activePath);
        if (!cancelled) {
          setFileText(textRes?.text ?? '');
          setLoading(false);
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [workspaceId, activePath, viewMode, collapsed, modifiedMap]);

  const activeIsModified = Boolean(
    activePath &&
      (modifiedMap.has(activePath) ||
        gitSlice.modifiedFiles.some((f) => f.path === activePath))
  );

  const codeLines = useMemo(() => {
    if (!fileText) return [];
    return fileText.split(/\r?\n/).slice(0, 400);
  }, [fileText]);

  const handleCloseTab = (e: React.MouseEvent, tabPath: string) => {
    e.stopPropagation();
    setOpenTabs((prev) => {
      const next = prev.filter((t) => t.path !== tabPath);
      if (activePath === tabPath) {
        setActivePath(next[0]?.path ?? null);
      }
      return next;
    });
  };

  const handleAskAgent = () => {
    if (!activePath || typeof window === 'undefined') return;
    window.dispatchEvent(
      new CustomEvent('kite:insert-composer-text', {
        detail: { text: `Inspect \`${activePath}\` and explain or update what is needed.` },
      })
    );
  };

  return (
    <section
      aria-label="Workbench code viewer"
      className={`lsc-editor${orientation === 'side' ? ' lsc-editor--side' : ''}${
        collapsed ? ' lsc-editor--collapsed' : ''
      }`}
      data-orientation={orientation}
      data-testid="layout-companion-workbench-editor"
    >
      <div className="lsc-editor__bar">
        <div className="lsc-editor__tabs" role="tablist" aria-label="Open files">
          {openTabs.length === 0 ? (
            <span className="lsc-editor__empty-tab">
              <FileCode2 size={12} aria-hidden="true" />
              <span>{workspaceName || 'Select a file from Explorer'}</span>
            </span>
          ) : (
            openTabs.map((tab) => {
              const isSelected = tab.path === activePath;
              return (
                <div
                  key={tab.path}
                  aria-selected={isSelected}
                  className={`lsc-editor__tab${isSelected ? ' lsc-editor__tab--active' : ''}`}
                  onClick={() => setActivePath(tab.path)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setActivePath(tab.path);
                    }
                  }}
                  role="tab"
                  tabIndex={0}
                  title={tab.path}
                >
                  <FileCode2 size={11} aria-hidden="true" />
                  <span className="lsc-editor__tab-name">{tab.name}</span>
                  {tab.isModified && <span className="lsc-editor__mod-dot" aria-hidden="true" />}
                  <button
                    aria-label={`Close ${tab.name}`}
                    className="lsc-editor__tab-close"
                    onClick={(e) => handleCloseTab(e, tab.path)}
                    type="button"
                  >
                    <X size={10} />
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="lsc-editor__actions">
          {activeIsModified && !collapsed && (
            <div className="lsc-seg" role="group" aria-label="Code or Diff mode">
              <button
                aria-pressed={viewMode === 'code'}
                className={`lsc-seg__btn${viewMode === 'code' ? ' lsc-seg__btn--active' : ''}`}
                onClick={() => setViewMode('code')}
                type="button"
              >
                Code
              </button>
              <button
                aria-pressed={viewMode === 'diff'}
                className={`lsc-seg__btn${viewMode === 'diff' ? ' lsc-seg__btn--active' : ''}`}
                onClick={() => setViewMode('diff')}
                type="button"
              >
                <FileDiff size={11} aria-hidden="true" />
                <span>Diff</span>
              </button>
            </div>
          )}
          {activePath && !collapsed && (
            <button
              className="lsc-action-btn"
              onClick={handleAskAgent}
              title="Reference active file in agent composer"
              type="button"
            >
              <MessageSquarePlus size={12} aria-hidden="true" />
              <span>Ask agent</span>
            </button>
          )}
          <button
            aria-label="Reload file"
            className="lsc-icon-btn"
            onClick={() => void seedInitialFiles()}
            type="button"
          >
            <RefreshCw size={12} />
          </button>
          {orientation === 'top' && (
            <button
              aria-label={collapsed ? 'Expand code viewer' : 'Collapse code viewer'}
              className="lsc-icon-btn"
              onClick={onToggleCollapse}
              type="button"
            >
              {collapsed ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
            </button>
          )}
        </div>
      </div>

      {!collapsed && (
        <>
          {activePath && (
            <div className="lsc-editor__crumb">
              <span>{workspaceName || 'workspace'}</span>
              <span aria-hidden="true">/</span>
              <span className="lsc-editor__crumb-path">{activePath}</span>
            </div>
          )}

          <div className="lsc-editor__body" data-testid="workbench-editor-body">
            {loading ? (
              <div className="lsc-editor__empty">Loading {activePath}...</div>
            ) : !activePath ? (
              <div className="lsc-editor__empty">
                Click any file in the Explorer on the left to inspect it{' '}
                {orientation === 'side' ? 'beside' : 'above'} your live agent.
              </div>
            ) : viewMode === 'diff' && diffLines.length > 0 ? (
              <div className="lsc-code-lines">
                {diffLines.slice(0, 400).map((line, idx) => (
                  <div key={idx} className={`lsc-diff-line lsc-diff-line--${line.kind}`}>
                    <span className="lsc-line-num">{line.oldNumber ?? ''}</span>
                    <span className="lsc-line-num">{line.newNumber ?? ''}</span>
                    <code className="lsc-line-code">{line.text}</code>
                  </div>
                ))}
              </div>
            ) : codeLines.length > 0 ? (
              <div className="lsc-code-lines">
                {codeLines.map((line, idx) => (
                  <div key={idx} className="lsc-code-line">
                    <span className="lsc-line-num">{idx + 1}</span>
                    <code className="lsc-line-code">{line || ' '}</code>
                  </div>
                ))}
              </div>
            ) : (
              <div className="lsc-editor__empty">
                Preview unavailable for {activePath}.
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
};
