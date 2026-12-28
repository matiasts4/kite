import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PanelBottom, PanelRight } from 'lucide-react';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { Icon } from '../ui/Icon';
import { isTauriEnvironment } from '../../lib/ipc';
import {
  WORKBENCH_OPEN_DIFF_EVENT, WORKBENCH_OPEN_FILE_EVENT,
  getActiveWorkbenchFile, normalizeWorkbenchFilePath, publishActiveWorkbenchFile,
  type WorkbenchOpenDiffRequest, type WorkbenchOpenFileRequest,
} from '../../lib/filePreviewNav';
import {
  WORKBENCH_OPEN_SUBAGENT_EVENT,
  type OpenRightDockSubagentDetail,
} from '../../lib/subagentNav';
import { WORKBENCH_QUERY_BROWSER_EVENT } from '../../lib/terminalLinkNav';
import { parseFileTarget } from '../../lib/fileTarget';
import { getHtmlOpenTarget, isHtmlFilePath } from '../../lib/htmlPreviewPreference';
import { requestNewThread } from '../../lib/newThreadRequest';
import { isEphemeralDraftId } from '../../lib/ephemeralDraft';
import {
  associateThreadIntoView, disassociateThreadFromView, findTabLocation, listAllTabs,
  normalizeThreadViewId, rebindThreadAssociation, scopeIdForThreadAnchor, selectActiveGroup,
  useThreadViewAnchor,
  type WorkbenchAction, type WorkbenchSplitDirection,
  type WorkbenchStorageLike, type WorkbenchTab, type WorkbenchTabKind,
} from '../../lib/workbench';
import {
  applyWorkbenchCloseTransition,
  isWorkbenchCloseAction,
  resolveWorkbenchTabThreadId,
} from './workbenchThreadClose';
import { rebindDockScopeState, type DockScopeKey } from '../dock/dockScopeStore';
import { useWindowDragHandlers } from '../chrome/useWindowDragHandlers';
import { WorkbenchHost, type WorkbenchRecentThreadOption, type WorkbenchSurfaceRenderer } from '../workbench/WorkbenchHost';
import { SnapDragOverlay } from '../workbench/SnapDragOverlay';
import { FileActionMenuHost } from '../workbench/FileActionMenuHost';
import { buildThreadDropAction, useCrossSurfaceSnapBridge } from './workbenchTabTransfer';
import { useWorkbenchSubagentBridge } from './useWorkbenchSubagentBridge';
import type { CreateTabForKindOptions } from '../workbench/WorkbenchStage';
import { deriveBrowserTabTitle, useWorkbenchController, type UseWorkbenchControllerResult } from '../workbench/useWorkbenchController';
import { STREAMABLE_MEDIA_RE } from '../views/files/fileMediaPatterns';
import { resolveWorkspaceFile, type ResolvedWorkbenchFile } from './resolveWorkbenchFile';
import type { MediaSourceInfo } from '../views/files/MediaPreviewPane';
import type { ChatThreadSummary } from '../sidebar/types';
import type { AgentProfile, Workspace } from '../../types';

const BrowserView = lazy(() => import('../views/BrowserView').then((m) => ({ default: m.BrowserView })));

export const WORKBENCH_OPEN_FILE_COLON_EVENT = 'kite:workbench:open-file';
export const WORKBENCH_OPEN_DIFF_COLON_EVENT = 'kite:workbench:open-diff';
export const WORKBENCH_OPEN_TERMINAL_EVENT = 'kite:workbench:open-terminal';
export const WORKBENCH_OPEN_BROWSER_EVENT = 'kite:workbench:open-browser';
export const WORKBENCH_OPEN_MOBILE_EVENT = 'kite:workbench:open-mobile';

export interface WorkbenchOpenTerminalRequest {
  terminalId?: string; title?: string; cwd?: string | null; shell?: string;
  workspaceId?: string | null; split?: WorkbenchSplitDirection;
}
export interface WorkbenchOpenBrowserRequest {
  url?: string; title?: string; surfaceId?: string; workspaceId?: string | null; split?: WorkbenchSplitDirection;
  placement?: 'right-dock' | 'workbench'; focusOnNavigation?: boolean;
}
export interface WorkbenchOpenMobileRequest {
  device?: string | null; title?: string; workspaceId?: string | null; split?: WorkbenchSplitDirection;
}
export interface WorkbenchOpenFileColonRequest extends WorkbenchOpenFileRequest { split?: WorkbenchSplitDirection; }
export interface WorkbenchOpenDiffColonRequest extends WorkbenchOpenDiffRequest { split?: WorkbenchSplitDirection; }

const TerminalView = lazy(() => import('../views/TerminalView').then((m) => ({ default: m.TerminalView })));
const VirtualizedCodeViewer = lazy(() => import('../views/files/VirtualizedCodeViewer').then((m) => ({ default: m.VirtualizedCodeViewer })));
const ProMarkdownSurface = lazy(() => import('../editor-pro/ProMarkdownSurface').then((m) => ({ default: m.ProMarkdownSurface })));
const WorkbenchHtmlSurface = lazy(() => import('./WorkbenchHtmlSurface').then((m) => ({ default: m.WorkbenchHtmlSurface })));
const CsvTableViewer = lazy(() => import('../editor-pro/CsvTableViewer').then((m) => ({ default: m.CsvTableViewer })));
const MediaPreviewPane = lazy(() => import('../views/files/MediaPreviewPane').then((m) => ({ default: m.MediaPreviewPane })));
const DiffsView = lazy(() => import('../views/diffs/DiffsView').then((m) => ({ default: m.DiffsView })));
const FilesView = lazy(() => import('../views/FilesView').then((m) => ({ default: m.FilesView })));
const ChatView = lazy(() => import('../views/ChatView').then((m) => ({ default: m.ChatView })));
const MobileEmulatorView = lazy(() =>
  import('../views/mobile/MobileEmulatorView').then((m) => ({ default: m.MobileEmulatorView })),
);

const MARKDOWN_EXT_RE = /\.(?:md|mdx)$/i;
const DELIMITED_EXT_RE = /\.(?:csv|tsv)$/i;

const FULL_FLEX: React.CSSProperties = { display: 'flex', width: '100%', height: '100%', minWidth: 0, minHeight: 0 };
const FULL_COL: React.CSSProperties = { ...FULL_FLEX, flexDirection: 'column', overflow: 'hidden' };
const EDITOR_HDR_STYLE: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 'var(--space-2, 8px)', height: 'var(--vl-control-sm, 26px)',
  padding: '0 var(--space-3, 12px)', borderBottom: '1px solid var(--shell-seam)', fontFamily: 'var(--font-mono)',
  fontSize: 'var(--text-meta)', color: 'var(--text-secondary)', flexShrink: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
};

const normWs = (value?: string | null): string | undefined => value?.trim() || undefined;
const resolveStorageScopeId = (
  selectedWorkspaceId: string | null,
  spaceKey?: string | null,
  worktreePath?: string | null,
): string | undefined => {
  const trimmedSpace = spaceKey?.trim() || '';
  if (trimmedSpace && (worktreePath?.trim() || trimmedSpace.includes('::wt:') || trimmedSpace.startsWith('node:'))) {
    return trimmedSpace;
  }
  return normWs(selectedWorkspaceId);
};
const resolveThreadTabTitle = (threadId: string | null | undefined, matchedTitle?: string | null): string => {
  const cleaned = matchedTitle?.trim();
  if (cleaned) return cleaned;
  if (!threadId || threadId === 'draft') return 'Threads';
  return isEphemeralDraftId(threadId) ? 'New thread' : 'Thread';
};
const PRIMARY_CHAT_RETAINED_KEY = 'primary-chat-singleton';
const basename = (path: string): string => path.replace(/\\/g, '/').split('/').pop() || path;
const resolveFilePath = (tab: WorkbenchTab): string => {
  const raw = tab.metadata?.path ?? tab.metadata?.filePath;
  return typeof raw === 'string' ? raw.trim() : '';
};
const resolveThreadId = resolveWorkbenchTabThreadId;
const readAppearance = (): 'light' | 'dark' =>
  typeof document !== 'undefined' && (document.documentElement.dataset?.theme ?? document.documentElement.getAttribute('data-theme')) === 'light'
    ? 'light'
    : 'dark';

const WorkbenchSurfaceFallback: React.FC = () => (
  <div style={{ ...FULL_FLEX, alignItems: 'center', justifyContent: 'center', background: 'var(--glass-island-bg, var(--pane))' }}>
    <div className="loading-spinner" style={{ width: 'var(--vl-control-sm, 26px)', height: 'var(--vl-control-sm, 26px)', borderWidth: '2px' }} />
  </div>
);

const WorkbenchEditorSurface: React.FC<{ workspaceId: string | null; filePath: string; targetLine: number | null; viewMode?: 'preview' | 'code' }> = ({
  workspaceId, filePath, targetLine, viewMode,
}) => {
  const target = useMemo(() => parseFileTarget(filePath), [filePath]);
  const cleanPath = target.path;
  const effectiveLine = targetLine ?? target.line;
  const isMedia = STREAMABLE_MEDIA_RE.test(cleanPath);
  const previewKind = isMedia ? 'media' : MARKDOWN_EXT_RE.test(cleanPath) ? 'markdown' : isHtmlFilePath(cleanPath) ? 'html' : DELIMITED_EXT_RE.test(cleanPath) ? 'table' : 'code';
  const [content, setContent] = useState('');
  const [media, setMedia] = useState<MediaSourceInfo | null>(null);
  const [resolvedMeta, setResolvedMeta] = useState<{ kind: ResolvedWorkbenchFile['kind']; name: string; path: string; workspaceId?: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!cleanPath || !isTauriEnvironment()) {
      setContent(''); setMedia(null); setResolvedMeta(null); setError(null); setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true); setError(null);
    const fail = () => {
      if (!cancelled) {
        setError(`Unable to load ${cleanPath}`);
        setContent('');
        setMedia(null);
        setResolvedMeta(null);
      }
    };
    resolveWorkspaceFile(workspaceId, target, isMedia)
      .then((res) => {
        if (cancelled) return;
        if (!res) {
          fail();
          return;
        }
        setResolvedMeta({
          kind: res.kind,
          name: res.name,
          path: res.path,
          ...(res.kind === 'directory' ? { workspaceId: res.workspaceId } : {}),
        });
        if (res.kind === 'media') {
          setMedia(res.media);
          setContent('');
        } else if (res.kind === 'text') {
          setContent(res.text);
          setMedia(null);
        } else {
          setContent('');
          setMedia(null);
        }
      })
      .catch(fail)
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [workspaceId, target, cleanPath, isMedia]);

  if (!cleanPath) {
    return (
      <div data-testid="workbench-editor-surface" data-file-path="" data-preview-kind="files" style={{ ...FULL_COL, background: 'var(--glass-island-bg, var(--pane))' }}>
        <Suspense fallback={<WorkbenchSurfaceFallback />}>
          <FilesView workspaceId={workspaceId} />
        </Suspense>
      </div>
    );
  }

  if (resolvedMeta?.kind === 'directory') {
    const targetWsId = resolvedMeta.workspaceId ?? workspaceId;
    return (
      <div data-testid="workbench-editor-surface" data-file-path={resolvedMeta.path} data-preview-kind="files" style={{ ...FULL_COL, background: 'var(--glass-island-bg, var(--pane))' }}>
        <Suspense fallback={<WorkbenchSurfaceFallback />}>
          <FilesView
            workspaceId={targetWsId}
            initialRevealRequest={{
              candidate: resolvedMeta.path,
              workspaceId: targetWsId,
              isDirectory: true,
              collapseTree: false,
            }}
          />
        </Suspense>
      </div>
    );
  }

  const renderKind = resolvedMeta?.kind === 'media'
    ? 'media'
    : resolvedMeta?.kind === 'binary'
      ? 'binary'
      : previewKind;

  if (renderKind === 'html' && !loading && !error) {
    const htmlMode = viewMode ?? (getHtmlOpenTarget() === 'code' ? 'code' : 'preview');
    return (
      <div data-testid="workbench-editor-surface" data-file-path={cleanPath} data-preview-kind="html" style={{ ...FULL_COL, background: 'var(--glass-island-bg, var(--pane))' }}>
        <Suspense fallback={<WorkbenchSurfaceFallback />}>
          <WorkbenchHtmlSurface title={resolvedMeta?.name || target.basename} filePath={resolvedMeta?.path || cleanPath} content={content} workspaceId={workspaceId} targetLine={effectiveLine} defaultMode={htmlMode} />
        </Suspense>
      </div>
    );
  }
  if (renderKind === 'markdown' && !loading && !error) {
    return (
      <div data-testid="workbench-editor-surface" data-file-path={cleanPath} data-preview-kind="markdown" style={{ ...FULL_COL, background: 'var(--glass-island-bg, var(--pane))' }}>
        <Suspense fallback={<WorkbenchSurfaceFallback />}>
          <ProMarkdownSurface value={content} sourcePath={cleanPath} defaultMode="preview" readOnly appearance={readAppearance()} />
        </Suspense>
      </div>
    );
  }
  return (
    <div data-testid="workbench-editor-surface" data-file-path={cleanPath} data-preview-kind={renderKind} style={{ ...FULL_COL, background: 'var(--glass-island-bg, var(--pane))' }}>
      <div style={EDITOR_HDR_STYLE}>
        <span>{cleanPath || 'Untitled'}</span>
        {renderKind === 'code' && effectiveLine != null ? <span>:{effectiveLine}</span> : null}
      </div>
      <div style={{ flex: 1, minHeight: 0, minWidth: 0, overflow: 'auto', display: 'flex', flexDirection: 'column' }}>
        {loading ? <WorkbenchSurfaceFallback /> : error ? (
          <div style={{ padding: 'var(--space-4, 16px)', color: 'var(--text-secondary)', fontSize: 'var(--text-caption)' }}>{error}</div>
        ) : (
          <Suspense fallback={<WorkbenchSurfaceFallback />}>
            {renderKind === 'media' ? (
              media ? <MediaPreviewPane name={resolvedMeta?.name || target.basename} relativePath={resolvedMeta?.path || cleanPath} media={media} revealTitle="Reveal in Explorer" /> : null
            ) : renderKind === 'binary' ? (
              <div style={{ padding: 'var(--space-4, 16px)', color: 'var(--text-secondary)', fontSize: 'var(--text-caption)' }}>
                Preview is not available for binary file: {resolvedMeta?.name || target.basename}
              </div>
            ) : renderKind === 'table' ? (
              <CsvTableViewer content={content} filePath={cleanPath} />
            ) : (
              <VirtualizedCodeViewer text={content} filePath={cleanPath} targetLine={effectiveLine} />
            )}
          </Suspense>
        )}
      </div>
    </div>
  );
};

export interface UseAppWorkbenchActivationOptions {
  controller: UseWorkbenchControllerResult;
  selectedWorkspaceId: string | null;
  alwaysActive?: boolean;
  onActiveChange?: (active: boolean) => void;
}
export interface UseAppWorkbenchActivationResult {
  active: boolean; activate: () => void; deactivate: () => void; tabCount: number;
}

export function useAppWorkbenchActivation({
  controller, selectedWorkspaceId, alwaysActive = false, onActiveChange,
}: UseAppWorkbenchActivationOptions): UseAppWorkbenchActivationResult {
  const { dispatch, openBrowserTab, openDiffTab, openEditorTab, openTerminalTab, state } = controller;
  const [active, setActive] = useState(false);
  const termSeqRef = useRef(1);
  const browserSeqRef = useRef(1);
  const layoutRef = useRef(state.layout);
  layoutRef.current = state.layout;
  const tabCount = listAllTabs(state.layout).length;
  const prevTabCountRef = useRef(tabCount);
  const lastReportedRef = useRef<boolean | null>(null);

  const activate = useCallback(() => setActive(true), []);
  const deactivate = useCallback(() => setActive(false), []);

  useEffect(() => {
    if (lastReportedRef.current === active) return;
    lastReportedRef.current = active;
    onActiveChange?.(active);
  }, [active, onActiveChange]);

  useEffect(() => {
    if (!alwaysActive && active && prevTabCountRef.current > 0 && tabCount === 0) setActive(false);
    prevTabCountRef.current = tabCount;
  }, [active, alwaysActive, tabCount]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const ws = normWs(selectedWorkspaceId);
    const matchesWs = (reqWs?: string | null) => !normWs(reqWs) || !ws || normWs(reqWs) === ws;
    const splitTab = (tab: WorkbenchTab, split: WorkbenchSplitDirection) =>
      dispatch({ type: 'SPLIT_GROUP', direction: split, newTab: tab });

    const onHyphenOpenFile = (e: Event) => {
      const d = (e as CustomEvent<WorkbenchOpenFileRequest>).detail;
      if (d?.path?.trim() && matchesWs(d.workspaceId)) setActive(true);
    };
    const onHyphenOpenDiff = (e: Event) => {
      const d = (e as CustomEvent<WorkbenchOpenDiffRequest>).detail;
      if (d?.path?.trim() && matchesWs(d.workspaceId)) setActive(true);
    };
    const onHyphenOpenSubagent = (e: Event) => {
      const d = (e as CustomEvent<OpenRightDockSubagentDetail>).detail;
      if (d && d.mode !== 'swarm' && d.threadId?.trim() && matchesWs(d.workspaceId)) setActive(true);
    };
    const onColonOpenFile = (e: Event) => {
      const d = (e as CustomEvent<WorkbenchOpenFileColonRequest>).detail ?? {};
      if (!matchesWs(d.workspaceId)) return;
      const parsed = parseFileTarget(d.path || '');
      const path = parsed.path;
      const line = d.line ?? parsed.line;
      const column = d.column ?? parsed.column;
      e.preventDefault();
      if (!path) {
        const browseTab: WorkbenchTab = {
          id: 'tab-editor-browse', kind: 'editor', title: 'Files', resourceKey: 'editor:browse',
          workspaceId: normWs(d.workspaceId) ?? ws, iconKey: 'editor',
        };
        if (d.split) splitTab(browseTab, d.split);
        else dispatch({ type: 'OPEN_TAB', tab: browseTab });
        setActive(true);
        return;
      }
      if (d.split) {
        splitTab({
          id: `tab-editor-${path}`, kind: 'editor', title: parsed.basename || basename(path), resourceKey: `editor:${path}`,
          workspaceId: normWs(d.workspaceId) ?? ws, iconKey: 'editor', isPreview: d.preview ?? true,
          metadata: { path, ...(d.preview !== undefined ? { viewMode: d.preview ? 'preview' : 'code' } : {}), ...(line != null ? { line } : {}), ...(column != null ? { column } : {}) },
        }, d.split);
      } else openEditorTab({ path, line, column, preview: d.preview, splitBesideThread: true });
      setActive(true);
    };
    const onColonOpenDiff = (e: Event) => {
      const d = (e as CustomEvent<WorkbenchOpenDiffColonRequest>).detail ?? {};
      if (!matchesWs(d.workspaceId)) return;
      const path = d.path?.trim() || '';
      e.preventDefault();
      const staged = Boolean(d.staged);
      const scope = staged ? 'staged' : 'unstaged';
      if (!path) {
        const wsDiffTab: WorkbenchTab = {
          id: `tab-diff-workspace-${scope}`, kind: 'diff', title: 'Git Diffs',
          subtitle: staged ? 'Staged' : 'Working tree', resourceKey: `diff:workspace:${scope}`,
          workspaceId: normWs(d.workspaceId) ?? ws, iconKey: 'diff', metadata: { path: '', staged },
        };
        if (d.split) splitTab(wsDiffTab, d.split);
        else dispatch({ type: 'OPEN_TAB', tab: wsDiffTab });
        setActive(true);
        return;
      }
      if (d.split) {
        splitTab({
          id: `tab-diff-${path}-${scope}`, kind: 'diff', title: `Diff: ${basename(path)}`,
          subtitle: staged ? 'Staged' : 'Working tree', resourceKey: `diff:${path}:${scope}`,
          workspaceId: normWs(d.workspaceId) ?? ws, iconKey: 'diff', metadata: { path, staged },
        }, d.split);
      } else openDiffTab({ path, staged, splitBesideThread: true });
      setActive(true);
    };
    const onOpenTerminal = (e: Event) => {
      const d = (e as CustomEvent<WorkbenchOpenTerminalRequest>).detail ?? {};
      if (!matchesWs(d.workspaceId)) return;
      e.preventDefault();
      const explicitSessionId = d.terminalId?.trim() || '';
      const terminalId = explicitSessionId || `wb-term-${termSeqRef.current++}`;
      const title = d.title?.trim() || 'Terminal';
      const metadata = {
        ...(explicitSessionId ? { sessionId: explicitSessionId } : {}),
        ...(d.cwd ? { cwd: d.cwd } : {}),
        ...(d.shell ? { shell: d.shell } : {}),
      };
      if (d.split) {
        splitTab({
          id: `tab-terminal-${terminalId}`, kind: 'terminal', title, resourceKey: `terminal:${terminalId}`,
          workspaceId: normWs(d.workspaceId) ?? ws, iconKey: 'terminal',
          metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
        }, d.split);
      } else openTerminalTab({ terminalId, title, cwd: d.cwd, shell: d.shell, metadata: explicitSessionId ? { sessionId: explicitSessionId } : undefined });
      setActive(true);
    };
    const onQueryBrowser = (e: Event) => {
      if (listAllTabs(layoutRef.current).some((t) => t.kind === 'browser')) {
        e.preventDefault();
      }
    };
    const onOpenBrowser = (e: Event) => {
      const d = (e as CustomEvent<WorkbenchOpenBrowserRequest>).detail ?? {};
      if (d.placement === 'right-dock') return;
      if (!matchesWs(d.workspaceId)) return;
      e.preventDefault();
      const url = d.url?.trim() || '';
      const surfaceId = d.surfaceId?.trim() || '';
      const navSeq = browserSeqRef.current++;
      const title = d.title?.trim() || deriveBrowserTabTitle(url);
      const metadata = surfaceId
        ? { attachedSurfaceId: surfaceId }
        : url
          ? { url, navSeq }
          : undefined;
      openBrowserTab({
        url: surfaceId ? '' : url,
        title,
        workspaceId: normWs(d.workspaceId) ?? ws,
        splitBesideThread: !d.split && Boolean(surfaceId || url),
        splitDirection: d.split,
        metadata,
      });
      setActive(true);
    };
  const onOpenMobile = (e: Event) => {
      const d = (e as CustomEvent<WorkbenchOpenMobileRequest>).detail ?? {};
      if (!matchesWs(d.workspaceId)) return;
      e.preventDefault();
      const existing = listAllTabs(layoutRef.current).find((t) => t.kind === 'mobile');
      if (existing) {
        const loc = findTabLocation(layoutRef.current, existing.id);
        if (loc) dispatch({ type: 'FOCUS_TAB', groupId: loc.group.id, tabId: existing.id });
        setActive(true);
        return;
      }
      const tab: WorkbenchTab = { id: 'tab-mobile-emulator', kind: 'mobile', title: d.title?.trim() || 'Mobile', resourceKey: 'mobile:emulator', workspaceId: normWs(d.workspaceId) ?? ws, iconKey: 'mobile', metadata: d.device ? { device: d.device } : undefined };
      if (d.split) splitTab(tab, d.split); else dispatch({ type: 'OPEN_TAB', tab });
      setActive(true);
    };

    window.addEventListener(WORKBENCH_OPEN_FILE_EVENT, onHyphenOpenFile);
    window.addEventListener(WORKBENCH_OPEN_DIFF_EVENT, onHyphenOpenDiff);
    window.addEventListener(WORKBENCH_OPEN_SUBAGENT_EVENT, onHyphenOpenSubagent);
    window.addEventListener(WORKBENCH_OPEN_FILE_COLON_EVENT, onColonOpenFile);
    window.addEventListener(WORKBENCH_OPEN_DIFF_COLON_EVENT, onColonOpenDiff);
    window.addEventListener(WORKBENCH_OPEN_TERMINAL_EVENT, onOpenTerminal);
    window.addEventListener(WORKBENCH_OPEN_BROWSER_EVENT, onOpenBrowser);
    window.addEventListener(WORKBENCH_OPEN_MOBILE_EVENT, onOpenMobile);
    window.addEventListener(WORKBENCH_QUERY_BROWSER_EVENT, onQueryBrowser);
    return () => {
      window.removeEventListener(WORKBENCH_OPEN_FILE_EVENT, onHyphenOpenFile);
      window.removeEventListener(WORKBENCH_OPEN_DIFF_EVENT, onHyphenOpenDiff);
      window.removeEventListener(WORKBENCH_OPEN_SUBAGENT_EVENT, onHyphenOpenSubagent);
      window.removeEventListener(WORKBENCH_OPEN_FILE_COLON_EVENT, onColonOpenFile);
      window.removeEventListener(WORKBENCH_OPEN_DIFF_COLON_EVENT, onColonOpenDiff);
      window.removeEventListener(WORKBENCH_OPEN_TERMINAL_EVENT, onOpenTerminal);
      window.removeEventListener(WORKBENCH_OPEN_BROWSER_EVENT, onOpenBrowser);
      window.removeEventListener(WORKBENCH_OPEN_MOBILE_EVENT, onOpenMobile);
      window.removeEventListener(WORKBENCH_QUERY_BROWSER_EVENT, onQueryBrowser);
    };
  }, [dispatch, openBrowserTab, openDiffTab, openEditorTab, openTerminalTab, selectedWorkspaceId]);

  return { active, activate, deactivate, tabCount };
}

export interface AppWorkbenchAdapterProps {
  selectedWorkspaceId: string | null;
  spaceKey?: string | null;
  worktreePath?: string | null;
  selectedThreadId?: string | null;
  threads?: ChatThreadSummary[];
  workspaces: Workspace[];
  agents: AgentProfile[];
  onThreadsChanged?: () => void;
  onSelectThread?: (threadId: string) => void;
  onNewThread?: () => void;
  rightDockVisible?: boolean;
  dockPosition?: 'right' | 'bottom';
  onToggleRightDock?: () => void;
  isObscured?: boolean;
  isVisible?: boolean;
  onActiveChange?: (active: boolean) => void;
  storage?: WorkbenchStorageLike | null;
  renderPrimaryChat?: () => React.ReactNode;
  renderThread?: WorkbenchSurfaceRenderer;
  alwaysActive?: boolean;
}

const AppWorkbenchAdapterInner: React.FC<AppWorkbenchAdapterProps> = ({
  selectedWorkspaceId, spaceKey = null, worktreePath = null, selectedThreadId = null, threads = [], workspaces, agents,
  onThreadsChanged, onSelectThread, onNewThread,
  rightDockVisible = false, dockPosition = 'right', onToggleRightDock,
  isObscured = false, isVisible: isVisibleProp, onActiveChange, storage,
  renderPrimaryChat, renderThread: customRenderThread, alwaysActive = false,
}) => {
  const dragRegionHandlers = useWindowDragHandlers();
  const primaryThreadKey = selectedThreadId?.trim() || 'draft';
  const pendingNewThreadAnchorRef = useRef<string | null>(null);
  const resolvedViewAnchor = useThreadViewAnchor(selectedThreadId);
  const effectiveViewAnchor =
    alwaysActive &&
    pendingNewThreadAnchorRef.current &&
    (!selectedThreadId || isEphemeralDraftId(selectedThreadId))
      ? pendingNewThreadAnchorRef.current
      : resolvedViewAnchor;
  const workbenchViewScopeId = scopeIdForThreadAnchor(effectiveViewAnchor);
  const storageWorkspaceId = alwaysActive
    ? workbenchViewScopeId
    : resolveStorageScopeId(selectedWorkspaceId, spaceKey, worktreePath);

  const threadsById = useMemo(() => {
    const map = new Map<string, ChatThreadSummary>();
    for (const thread of threads) map.set(thread.id, thread);
    return map;
  }, [threads]);
  const threadsByIdRef = useRef(threadsById);
  threadsByIdRef.current = threadsById;

  const initialThreadTab = useMemo<WorkbenchTab | undefined>(() => {
    if (!alwaysActive) return undefined;
    const matched = selectedThreadId ? threadsByIdRef.current.get(selectedThreadId) : undefined;
    return {
      id: `tab-thread-${primaryThreadKey}`, kind: 'thread',
      title: resolveThreadTabTitle(selectedThreadId, matched?.title),
      resourceKey: `thread:${primaryThreadKey}`, workspaceId: normWs(selectedWorkspaceId),
      iconKey: 'thread', metadata: { ...(selectedThreadId ? { threadId: selectedThreadId } : {}), isPrimary: true },
    };
  }, [alwaysActive, primaryThreadKey, selectedThreadId, selectedWorkspaceId]);

  const shouldPersistWorkbenchScope = useCallback(
    (scopeId: string | undefined): boolean => {
      if (!alwaysActive || !scopeId) return true;
      const rawId = scopeId.startsWith('thread:') ? scopeId.slice('thread:'.length) : scopeId;
      return !isEphemeralDraftId(rawId);
    },
    [alwaysActive],
  );

  const controller = useWorkbenchController({
    workspaceId: storageWorkspaceId, navWorkspaceId: normWs(selectedWorkspaceId), storage, initialTab: initialThreadTab,
    enableGlobalHotkey: false, enableNavEvents: true, shouldPersistScope: shouldPersistWorkbenchScope,
  });
  const { active } = useAppWorkbenchActivation({ controller, selectedWorkspaceId, alwaysActive, onActiveChange });
  const { dispatch, openEditorTab, openThreadTab, rebindWorkspaceScope, state } = controller;
  const stateRef = useRef(state);
  stateRef.current = state;
  const selectedThreadIdRef = useRef(selectedThreadId);
  selectedThreadIdRef.current = selectedThreadId;

  const isRendered = alwaysActive || active;
  const isVisible = isRendered && !(isObscured || isVisibleProp === false);

  const lastSyncedThreadIdRef = useRef<string | null>(alwaysActive ? primaryThreadKey : null);
  const lastPropThreadIdRef = useRef<string | null>(selectedThreadId?.trim() || null);
  const lastSyncedSpaceRef = useRef<string | undefined>(storageWorkspaceId);
  const ensuredThreadTabRef = useRef<boolean>(false);

  // If the user explicitly clicked "+ -> Agent Thread" inside an existing view and a fresh draft-* ID arrives,
  // fuse that draft into the initiating view immediately before scope effects run.
  useEffect(() => {
    if (!alwaysActive) return;
    const anchor = pendingNewThreadAnchorRef.current;
    if (!anchor) return;
    const normalized = selectedThreadId?.trim() || null;
    if (!normalized) return;
    pendingNewThreadAnchorRef.current = null;
    if (isEphemeralDraftId(normalized)) {
      associateThreadIntoView(anchor, normalized);
      disassociateThreadFromView('none', [anchor, normalized]);
    }
  }, [alwaysActive, selectedThreadId]);

  // Preserve solo scope or fused view membership when an ephemeral draft materializes into a real thread ID.
  useEffect(() => {
    if (!alwaysActive || typeof window === 'undefined') return undefined;
    const onThreadMaterialized = (event: Event) => {
      const detail = (event as CustomEvent<{ draftId?: string; realId?: string } | undefined>).detail;
      const draftId = detail?.draftId?.trim();
      const realId = detail?.realId?.trim();
      if (!draftId || !realId || draftId === realId) return;
      const rebind = rebindThreadAssociation(draftId, realId);
      if (rebind.anchorChanged && stateRef.current.workspaceId === rebind.previousScopeId) {
        rebindWorkspaceScope(rebind.nextScopeId, { clearPrevious: true });
        lastSyncedSpaceRef.current = rebind.nextScopeId;
      }
    };
    window.addEventListener('kite:thread-materialized', onThreadMaterialized);
    return () => window.removeEventListener('kite:thread-materialized', onThreadMaterialized);
  }, [alwaysActive, rebindWorkspaceScope]);

  useEffect(() => {
    if (!alwaysActive) return;
    // Wait for useWorkbenchController's REPLACE_STATE to commit after switching thread views
    // so we never leak the newly clicked thread into the previous view's layout.
    if (storageWorkspaceId && state.workspaceId && state.workspaceId !== storageWorkspaceId) return;
    const normalizedPropThreadId = selectedThreadId?.trim() || null;
    const spaceChanged = lastSyncedSpaceRef.current !== storageWorkspaceId;
    if (spaceChanged) {
      lastSyncedSpaceRef.current = storageWorkspaceId;
      lastSyncedThreadIdRef.current = null;
      lastPropThreadIdRef.current = normalizedPropThreadId;
      ensuredThreadTabRef.current = false;
    }
    const propThreadChanged = lastPropThreadIdRef.current !== normalizedPropThreadId;
    if (propThreadChanged) lastPropThreadIdRef.current = normalizedPropThreadId;
    const prevKey = lastSyncedThreadIdRef.current;
    const targetTabId = `tab-thread-${primaryThreadKey}`;
    const existingLoc = findTabLocation(state.layout, targetTabId);
    const needsInitialEnsure = !ensuredThreadTabRef.current && !existingLoc;
    ensuredThreadTabRef.current = true;
    if (!spaceChanged && !propThreadChanged && !needsInitialEnsure) return;
    if (prevKey === primaryThreadKey && !needsInitialEnsure) return;

    if (existingLoc) {
      if (existingLoc.group.activeTabId !== targetTabId || state.activeGroupId !== existingLoc.group.id) {
        dispatch({ type: 'FOCUS_TAB', groupId: existingLoc.group.id, tabId: targetTabId });
      }
    } else {
      const title = resolveThreadTabTitle(selectedThreadId, selectedThreadId ? threadsById.get(selectedThreadId)?.title : null);
      openThreadTab({
        threadId: primaryThreadKey, title,
        metadata: { ...(selectedThreadId ? { threadId: selectedThreadId } : {}), isPrimary: true },
      });
    }
    if (prevKey && (prevKey === 'draft' || isEphemeralDraftId(prevKey)) && primaryThreadKey !== prevKey) {
      const oldDraftTabId = `tab-thread-${prevKey}`;
      const draftLoc = findTabLocation(state.layout, oldDraftTabId);
      if (draftLoc) dispatch({ type: 'CLOSE_TAB', groupId: draftLoc.group.id, tabId: oldDraftTabId });
    }
    lastSyncedThreadIdRef.current = primaryThreadKey;
  }, [alwaysActive, dispatch, openThreadTab, primaryThreadKey, selectedThreadId, state.activeGroupId, state.layout, state.workspaceId, storageWorkspaceId, threadsById]);

  useEffect(() => {
    if (!alwaysActive && !active) return;
    for (const tab of listAllTabs(state.layout)) {
      if (tab.kind !== 'thread') continue;
      const tid = resolveThreadId(tab);
      if (!tid || tid === 'draft') continue;
      const latestTitle = threadsById.get(tid)?.title?.trim();
      if (latestTitle && latestTitle !== tab.title) dispatch({ type: 'UPDATE_TAB', tabId: tab.id, patch: { title: latestTitle } });
    }
  }, [active, alwaysActive, dispatch, state.layout, threadsById]);

  const handleActiveTabChange = useCallback((tab: WorkbenchTab | null) => {
    if (!tab) return;
    if (tab.kind === 'editor') {
      const filePath = resolveFilePath(tab);
      if (filePath) {
        publishActiveWorkbenchFile({
          workspaceId: tab.workspaceId ?? selectedWorkspaceId,
          path: filePath,
        });
      }
      return;
    }
    if (tab.kind !== 'thread') return;
    // Ignore stale focusedTab emissions while useWorkbenchController / Effect 2 are still
    // reconciling a thread-view scope switch so we never bounce selection back to the old view.
    if (
      alwaysActive &&
      ((storageWorkspaceId && stateRef.current.workspaceId !== storageWorkspaceId) ||
        lastSyncedSpaceRef.current !== storageWorkspaceId)
    ) {
      return;
    }
    const tid = resolveThreadId(tab);
    if (!tid || tid === lastSyncedThreadIdRef.current) return;
    lastSyncedThreadIdRef.current = tid;
    if (tid === 'draft') {
      if (onNewThread) onNewThread();
      else requestNewThread(selectedWorkspaceId);
    } else {
      onSelectThread?.(tid);
    }
  }, [alwaysActive, onNewThread, onSelectThread, selectedWorkspaceId, storageWorkspaceId]);

  useEffect(() => {
    if (!alwaysActive && !active) return;
    const editorTabs = listAllTabs(state.layout).filter((t) => t.kind === 'editor' && Boolean(resolveFilePath(t)));
    if (editorTabs.length === 0) {
      publishActiveWorkbenchFile({ workspaceId: selectedWorkspaceId, path: null });
      return;
    }
    const activeGroup = selectActiveGroup(state);
    const activeTab = activeGroup?.tabs.find((t) => t.id === activeGroup.activeTabId) ?? null;
    if (activeTab?.kind === 'editor') {
      const filePath = resolveFilePath(activeTab);
      if (filePath) {
        publishActiveWorkbenchFile({
          workspaceId: activeTab.workspaceId ?? selectedWorkspaceId,
          path: filePath,
        });
        return;
      }
    }
    const current = getActiveWorkbenchFile();
    const stillOpen = current.path
      ? editorTabs.some(
          (t) =>
            (t.workspaceId ?? selectedWorkspaceId ?? null) === current.workspaceId &&
            normalizeWorkbenchFilePath(resolveFilePath(t)) === current.path,
        )
      : false;
    if (!stillOpen) {
      const activeWs = selectedWorkspaceId ?? null;
      const fallback = editorTabs.find((t) => (t.workspaceId ?? selectedWorkspaceId ?? null) === activeWs) ?? editorTabs[0];
      publishActiveWorkbenchFile({
        workspaceId: fallback.workspaceId ?? selectedWorkspaceId,
        path: resolveFilePath(fallback),
      });
    }
  }, [active, alwaysActive, selectedWorkspaceId, state]);

  const handleSelectThreadInGroup = useCallback((threadId: string, groupId: string) => {
    if (alwaysActive) {
      const currentAnchor = effectiveViewAnchor ?? normalizeThreadViewId(selectedThreadId);
      associateThreadIntoView(currentAnchor, threadId);
    }
    lastSyncedThreadIdRef.current = threadId;
    openThreadTab({ threadId, title: threadsById.get(threadId)?.title?.trim() || 'Thread', groupId, metadata: { threadId } });
    onSelectThread?.(threadId);
  }, [alwaysActive, effectiveViewAnchor, onSelectThread, openThreadTab, selectedThreadId, threadsById]);

  const handleDropThreadInGroup = useCallback(
    (threadId: string, groupId: string, zone: 'left' | 'right' | 'top' | 'bottom' | 'center') => {
      if (alwaysActive) associateThreadIntoView(effectiveViewAnchor ?? normalizeThreadViewId(selectedThreadId), threadId);
      lastSyncedThreadIdRef.current = threadId;
      dispatch(buildThreadDropAction({
        threadId, title: threadsById.get(threadId)?.title?.trim() || 'Thread',
        groupId, zone, workspaceId: normWs(selectedWorkspaceId),
      }));
      onSelectThread?.(threadId);
    },
    [alwaysActive, dispatch, effectiveViewAnchor, onSelectThread, selectedThreadId, selectedWorkspaceId, threadsById],
  );

  useCrossSurfaceSnapBridge({ enabled: alwaysActive, fallbackScopeKey: workbenchViewScopeId as DockScopeKey, fallbackWorkspaceId: selectedWorkspaceId, layout: state.layout, dispatch, onDropThreadInGroup: handleDropThreadInGroup });

  const handleCreateTabForKind = useCallback((kind: WorkbenchTabKind, _options?: CreateTabForKindOptions): WorkbenchTab | null => {
    if (kind !== 'thread' || !alwaysActive) return null;
    const currentAnchor = effectiveViewAnchor ?? normalizeThreadViewId(selectedThreadId);
    if (currentAnchor !== 'none') {
      pendingNewThreadAnchorRef.current = currentAnchor;
      associateThreadIntoView(currentAnchor, 'none');
    }
    if (onNewThread) onNewThread();
    else requestNewThread(selectedWorkspaceId);
    lastSyncedThreadIdRef.current = 'draft';
    return {
      id: 'tab-thread-draft', kind: 'thread', title: 'Threads', resourceKey: 'thread:draft',
      workspaceId: normWs(selectedWorkspaceId), iconKey: 'thread', metadata: { isPrimary: true },
    };
  }, [alwaysActive, effectiveViewAnchor, onNewThread, selectedThreadId, selectedWorkspaceId]);

  // Intercept tab/group close actions to symmetrically disassociate closed threads from fused views
  // and rebind surviving view + RightDock state in-place without flicker.
  const handleWorkbenchDispatch = useCallback((action: WorkbenchAction) => {
    if (!alwaysActive || !isWorkbenchCloseAction(action)) {
      dispatch(action);
      return;
    }

    const prevState = stateRef.current;
    dispatch(action);

    let preselectedId: string | null = null;
    const transition = applyWorkbenchCloseTransition({
      prevState,
      action,
      currentSelectedThreadId: selectedThreadIdRef.current,
      onSelectThreadBeforeDisassociate: (tid) => {
        preselectedId = tid;
        lastSyncedThreadIdRef.current = tid;
        onSelectThread?.(tid);
      },
    });

    if (transition.clearPendingNewThreadAnchor) {
      pendingNewThreadAnchorRef.current = null;
    }
    if (transition.reboundScope) {
      rebindWorkspaceScope(transition.reboundScope.nextScopeId, { clearPrevious: true });
      rebindDockScopeState(
        transition.reboundScope.previousScopeId as DockScopeKey,
        transition.reboundScope.nextScopeId as DockScopeKey,
        { overwrite: true },
      );
      lastSyncedSpaceRef.current = transition.reboundScope.nextScopeId;
    }
    if (transition.nextSelectedThreadId && transition.nextSelectedThreadId !== preselectedId) {
      lastSyncedThreadIdRef.current = transition.nextSelectedThreadId;
      onSelectThread?.(transition.nextSelectedThreadId);
    }
  }, [alwaysActive, dispatch, onSelectThread, rebindWorkspaceScope]);

  const hostController = useMemo(
    () => ({ ...controller, dispatch: handleWorkbenchDispatch }),
    [controller, handleWorkbenchDispatch],
  );

  const recentThreads = useMemo<WorkbenchRecentThreadOption[]>(() => {
    if (threads.length === 0) return [];
    const wsNames = new Map<string, string>();
    for (const ws of workspaces) wsNames.set(ws.id, ws.displayName || ws.id);
    return threads.slice(0, 40).map((t) => ({
      id: t.id, title: t.title?.trim() || 'Untitled thread', provider: t.provider,
      workspaceName: t.workspaceId ? wsNames.get(t.workspaceId) : undefined, status: t.status,
    }));
  }, [threads, workspaces]);

  const rightDockToggle = useMemo(() => {
    if (!isVisible || rightDockVisible || !onToggleRightDock) return undefined;
    const DockToggleIcon = dockPosition === 'bottom' ? PanelBottom : PanelRight;
    const dockLabel = dockPosition === 'bottom' ? 'Bottom panel' : 'Side panel';
    return (
      <button
        type="button" aria-label={dockLabel} aria-pressed={false} aria-keyshortcuts="Control+Shift+B"
        className="chrome-button" data-testid="side-panel-toggle" data-dock-position={dockPosition}
        onClick={onToggleRightDock} title={`${dockLabel} (Ctrl+Shift+B)`}
      >
        <Icon icon={DockToggleIcon} size={14} strokeWidth={1.75} />
      </button>
    );
  }, [dockPosition, isVisible, onToggleRightDock, rightDockVisible]);

  const renderTerminal = useCallback<WorkbenchSurfaceRenderer>((tab, isActive) => {
    const sid = (typeof tab.metadata?.sessionId === 'string' && tab.metadata.sessionId.trim()) || (tab.resourceKey.startsWith('terminal:') ? tab.resourceKey.slice('terminal:'.length) : undefined);
    return (
      <div className="workbench-terminal-surface" data-testid="workbench-terminal-surface">
        <ErrorBoundary name="WorkbenchTerminal">
          <Suspense fallback={<WorkbenchSurfaceFallback />}>
            <TerminalView key={sid ?? tab.id} paneId={tab.id} sessionId={sid} workspaceId={tab.workspaceId ?? selectedWorkspaceId} initialEngine={typeof tab.metadata?.shell === 'string' ? tab.metadata.shell : undefined} chrome="pane" compact isFocused={isActive && isVisible} />
          </Suspense>
        </ErrorBoundary>
      </div>
    );
  }, [isVisible, selectedWorkspaceId]);

  const renderEditor = useCallback<WorkbenchSurfaceRenderer>((tab) => (
    <ErrorBoundary name="WorkbenchEditor">
      <WorkbenchEditorSurface workspaceId={tab.workspaceId ?? selectedWorkspaceId} filePath={resolveFilePath(tab)} targetLine={typeof tab.metadata?.line === 'number' ? tab.metadata.line : null} viewMode={tab.metadata?.viewMode === 'code' || tab.metadata?.viewMode === 'preview' ? tab.metadata.viewMode : undefined} />
    </ErrorBoundary>
  ), [selectedWorkspaceId]);

  const renderDiff = useCallback<WorkbenchSurfaceRenderer>((tab) => {
    const diffPath = resolveFilePath(tab);
    const diffStaged = Boolean(tab.metadata?.staged);
    return (
      <div data-testid="workbench-diff-surface" data-diff-path={diffPath} data-diff-staged={String(diffStaged)} style={FULL_FLEX}>
        <ErrorBoundary name="WorkbenchDiffs">
          <Suspense fallback={<WorkbenchSurfaceFallback />}>
            <DiffsView
              workspaceId={tab.workspaceId ?? selectedWorkspaceId}
              workspaces={workspaces}
              surfaceRole="workbench"
              initialFocusPath={diffPath || null}
              initialFilter={diffStaged ? 'staged' : 'all'}
              onOpenFileInEditor={(path) => openEditorTab({ path, preview: true })}
            />
          </Suspense>
        </ErrorBoundary>
      </div>
    );
  }, [openEditorTab, selectedWorkspaceId, workspaces]);

  const renderBrowser = useCallback<WorkbenchSurfaceRenderer>((tab, isActive) => {
    const requestedUrl = typeof tab.metadata?.url === 'string' ? tab.metadata.url : null;
    const navigationNonce = typeof tab.metadata?.navSeq === 'number' ? tab.metadata.navSeq : undefined;
    return (
      <ErrorBoundary name="WorkbenchBrowser">
        <Suspense fallback={<WorkbenchSurfaceFallback />}>
          <BrowserView
            workspaceId={tab.workspaceId ?? selectedWorkspaceId}
            scopeKey={alwaysActive ? (workbenchViewScopeId as DockScopeKey) : null}
            isOccluded={!isActive || !isVisible}
            hostKind="workbench"
            requestedUrl={requestedUrl}
            navigationNonce={navigationNonce}
          />
        </Suspense>
      </ErrorBoundary>
    );
  }, [alwaysActive, isVisible, selectedWorkspaceId, workbenchViewScopeId]);

  const renderMobile = useCallback<WorkbenchSurfaceRenderer>((tab, isActive) => (
    <ErrorBoundary name="WorkbenchMobile">
      <Suspense fallback={<WorkbenchSurfaceFallback />}>
        <MobileEmulatorView workspaceId={tab.workspaceId ?? selectedWorkspaceId} surfaceRole="workbench" isActive={isActive && isVisible} isOccluded={!isActive || !isVisible} requestedDevice={typeof tab.metadata?.device === 'string' ? tab.metadata.device : null} />
      </Suspense>
    </ErrorBoundary>
  ), [isVisible, selectedWorkspaceId]);

  const surfaceFallback = useMemo(() => <WorkbenchSurfaceFallback />, []);
  const { renderSubagent } = useWorkbenchSubagentBridge({
    dispatch, stateRef, selectedWorkspaceId, fallback: surfaceFallback,
  });

  const primaryPortalTabId = useMemo(() => {
    if (!renderPrimaryChat) return null;
    const wanted = `tab-thread-${primaryThreadKey}`;
    if (findTabLocation(state.layout, wanted)) return wanted;
    if (!alwaysActive) return null;
    const fallback = listAllTabs(state.layout).find((t) => t.kind === 'thread' && t.metadata?.isPrimary === true);
    return fallback?.id ?? null;
  }, [alwaysActive, primaryThreadKey, renderPrimaryChat, state.layout]);

  const renderThread = useCallback<WorkbenchSurfaceRenderer>((tab, isActive) => {
    if (customRenderThread) return customRenderThread(tab, isActive);
    const tid = resolveThreadId(tab);
    if (renderPrimaryChat && tab.id === primaryPortalTabId) {
      return <React.Fragment key="primary">{renderPrimaryChat()}</React.Fragment>;
    }
    // Avoid spawning redundant hidden ChatView instances for inactive background thread tabs.
    if (!isActive) return null;
    return (
      <ErrorBoundary key="embedded" name="WorkbenchThread">
        <Suspense fallback={<WorkbenchSurfaceFallback />}>
          <ChatView
            embedded ownsNewThreadRequests={false} workspaceId={tab.workspaceId ?? selectedWorkspaceId}
            threadId={tid === 'draft' ? `draft-${tab.id}` : tid} agents={agents} workspaces={workspaces} onThreadsChanged={onThreadsChanged}
          />
        </Suspense>
      </ErrorBoundary>
    );
  }, [agents, customRenderThread, onThreadsChanged, primaryPortalTabId, renderPrimaryChat, selectedWorkspaceId, workspaces]);

  const resolveRetainedKey = useCallback(
    (tab: WorkbenchTab): string =>
      renderPrimaryChat && tab.id === primaryPortalTabId ? PRIMARY_CHAT_RETAINED_KEY : tab.resourceKey,
    [primaryPortalTabId, renderPrimaryChat],
  );
  const prioritySurfaceKeys = useMemo(
    () => (renderPrimaryChat ? [PRIMARY_CHAT_RETAINED_KEY] : undefined),
    [renderPrimaryChat],
  );

  if (!isRendered) return null;

  return (
    <div className={`mode-layer${isVisible ? ' mode-layer--visible' : ''}`} aria-hidden={!isVisible} data-testid="unified-workbench-stage-layer">
      <div style={FULL_FLEX}>
        <WorkbenchHost
          controller={hostController} workspaceId={selectedWorkspaceId ?? undefined}
          enableFloatingTerminal={false} enableGlobalHotkey={false} enableNavEvents={false}
          dragRegionHandlers={dragRegionHandlers} rightDockToggle={rightDockToggle} recentThreads={recentThreads}
          createTabForKind={handleCreateTabForKind} onSelectThreadInGroup={handleSelectThreadInGroup}
          onDropThreadInGroup={handleDropThreadInGroup}
          onActiveTabChange={handleActiveTabChange} resolveRetainedKey={resolveRetainedKey}
          prioritySurfaceKeys={prioritySurfaceKeys} deferSecondarySurfaces={alwaysActive}
          renderThread={renderThread} renderTerminal={renderTerminal} renderEditor={renderEditor}
          renderDiff={renderDiff} renderBrowser={renderBrowser} renderMobile={renderMobile}
          renderSubagent={renderSubagent}
        />
        <FileActionMenuHost defaultWorkspaceId={selectedWorkspaceId} />
        {alwaysActive ? <SnapDragOverlay /> : null}
      </div>
    </div>
  );
};
export const AppWorkbenchAdapter = React.memo(AppWorkbenchAdapterInner);
AppWorkbenchAdapter.displayName = 'AppWorkbenchAdapter';
