import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  beginSnapDrag,
  cancelSnapDrag,
  endSnapDrag,
  findGroup,
  findTabLocation,
  getSnapDragState,
  listAllGroups,
  listAllTabs,
  mapWorkbenchKindToSnapKind,
  resolveCenterSnapZone,
  updateSnapDragPointer,
  useSnapDragState,
  type WorkbenchAction,
  type WorkbenchDropZone,
  type WorkbenchGroupNode,
  type WorkbenchLayoutNode,
  type WorkbenchState,
  type WorkbenchTab,
  type WorkbenchTabKind,
} from '../../lib/workbench';
import { emitCrossSurfaceTransfer } from '../app/workbenchTabTransfer';
import { WorkbenchCreateMenu } from './WorkbenchCreateMenu';
import { WorkbenchDropOverlay } from './WorkbenchDropOverlay';
import { WorkbenchEmptyPane } from './WorkbenchEmptyPane';
import { WorkbenchSplitResizer } from './WorkbenchSplitResizer';
import { WorkbenchTabStrip } from './WorkbenchTabStrip';
import type {
  CreateMenuAction, ShellOption, WorkbenchLauncherKind,
  WorkbenchTabView, WorkbenchWindowDragProps,
} from './workbenchUiTypes';
import './workbench.css';

export const WORKBENCH_TAB_DRAG_MIME = 'application/x-kite-workbench-tab';

interface DraggedTabPayload { fromGroupId: string; tabId: string; }

export interface WorkbenchRecentThreadOption {
  id: string;
  title: string;
  provider?: string;
  workspaceName?: string;
  status?: string;
}

export interface CreateTabForKindOptions {
  groupId: string; query?: string; shell?: ShellOption;
  filePath?: string; url?: string; action?: CreateMenuAction;
}

export interface WorkbenchStageProps {
  state: WorkbenchState;
  dispatch: React.Dispatch<WorkbenchAction>;
  renderTabContent: (tab: WorkbenchTab, groupId: string, isActive: boolean) => React.ReactNode;
  createTabForKind?: (kind: WorkbenchTabKind, options?: CreateTabForKindOptions) => WorkbenchTab | null;
  onCommand?: (action: CreateMenuAction, groupId: string) => void;
  recentFiles?: ReadonlyArray<string>;
  recentThreads?: ReadonlyArray<WorkbenchRecentThreadOption>;
  shells?: ReadonlyArray<ShellOption>;
  createMenuActions?: ReadonlyArray<CreateMenuAction>;
  quickCommands?: ReadonlyArray<CreateMenuAction>;
  dragRegionHandlers?: WorkbenchWindowDragProps;
  rightDockToggle?: React.ReactNode;
  onSelectThreadInGroup?: (threadId: string, groupId: string) => void;
  onDropThreadInGroup?: (threadId: string, groupId: string, zone: WorkbenchDropZone) => void;
  onActiveTabChange?: (tab: WorkbenchTab | null) => void;
  ariaLabel?: string;
  className?: string;
}

const STAGE_STYLE: React.CSSProperties = {
  display: 'flex', flex: '1 1 auto', width: '100%', height: '100%',
  minWidth: 0, minHeight: 0, overflow: 'hidden', position: 'relative',
};
const GROUP_STYLE: React.CSSProperties = { ...STAGE_STYLE, flexDirection: 'column' };
const CONTENT_STYLE: React.CSSProperties = {
  display: 'flex', flexDirection: 'column', flex: '1 1 auto',
  minWidth: 0, minHeight: 0, overflow: 'hidden', position: 'relative',
};
const splitFlex = (ratio: number): React.CSSProperties => ({
  flexGrow: ratio, flexShrink: 1, flexBasis: 0, minWidth: 0, minHeight: 0, display: 'flex', position: 'relative',
});

/** Pure 5-zone hit test mapping pointer coordinates inside a pane rect to a drop zone. */
export function resolveWorkbenchDropZone(
  clientX: number,
  clientY: number,
  rect: Pick<DOMRectReadOnly, 'left' | 'top' | 'width' | 'height'>,
): WorkbenchDropZone {
  return resolveCenterSnapZone(clientX, clientY, rect);
}

const toTabView = (tab: WorkbenchTab): WorkbenchTabView => ({
  id: tab.id, kind: tab.kind, title: tab.title, subtitle: tab.subtitle,
  path: typeof tab.metadata?.path === 'string' ? tab.metadata.path : undefined,
  url: typeof tab.metadata?.url === 'string' ? tab.metadata.url : undefined,
  pinned: tab.isPinned, preview: tab.isPreview, dirty: tab.isDirty, closable: true,
});

const fileBasename = (p: string): string => p.replace(/\\/g, '/').split('/').pop() || p;

function buildDefaultTab(kind: WorkbenchTabKind, opts: CreateTabForKindOptions, seq: number): WorkbenchTab {
  const uid = `${Date.now().toString(36)}-${seq}`;
  if (kind === 'diff') {
    return { id: 'tab-diff-working-tree', kind, title: 'Diffs', resourceKey: 'diff:working-tree', iconKey: kind };
  }
  if (kind === 'terminal') {
    return {
      id: `tab-terminal-${uid}`, kind, resourceKey: `terminal:${uid}`, iconKey: kind,
      title: opts.shell?.label ?? (opts.query?.trim() || 'Terminal'),
      metadata: {
        sessionId: uid,
        ...(opts.shell ? { shell: opts.shell.id, ...(opts.shell.command ? { command: opts.shell.command } : {}) } : {}),
      },
    };
  }
  if (kind === 'thread') {
    return { id: `tab-thread-${uid}`, kind, title: opts.query?.trim() || 'New Thread', resourceKey: `thread:${uid}`, iconKey: kind };
  }
  if (kind === 'editor') {
    const path = opts.filePath?.trim() || opts.query?.trim() || '';
    return {
      id: `tab-editor-${uid}`, kind, title: path ? fileBasename(path) : 'Untitled',
      resourceKey: path ? `editor:${path}` : `editor:${uid}`, iconKey: kind,
      metadata: path ? { path } : undefined,
    };
  }
  if (kind === 'browser') {
    const url = opts.url?.trim() || opts.query?.trim() || '';
    return {
      id: `tab-browser-${uid}`, kind, title: url || 'Browser',
      resourceKey: url ? `browser:${url}` : `browser:${uid}`, iconKey: kind,
      metadata: url ? { url } : undefined,
    };
  }
  if (kind === 'mobile') {
    return {
      id: 'tab-mobile-emulator', kind, title: 'Mobile',
      resourceKey: 'mobile:emulator', iconKey: kind,
    };
  }
  const key = opts.action?.id ?? (opts.query?.trim() || uid);
  return { id: `tab-panel-${uid}`, kind, title: opts.action?.label ?? (opts.query?.trim() || 'Panel'), resourceKey: `panel:${key}`, iconKey: kind };
}

function readDragPayload(fallback: DraggedTabPayload | null, dt: DataTransfer | null): DraggedTabPayload | null {
  if (fallback) return fallback;
  try {
    const raw = dt?.getData(WORKBENCH_TAB_DRAG_MIME);
    const parsed = raw ? (JSON.parse(raw) as Partial<DraggedTabPayload>) : null;
    if (parsed && typeof parsed.fromGroupId === 'string' && typeof parsed.tabId === 'string') {
      return { fromGroupId: parsed.fromGroupId, tabId: parsed.tabId };
    }
  } catch {
    return null;
  }
  return null;
}

const hasTabDragMime = (dt: DataTransfer | null): boolean => {
  if (!dt?.types) return false;
  const types = Array.from(dt.types);
  return types.includes(WORKBENCH_TAB_DRAG_MIME) || types.includes('application/x-kite-thread');
};

function readThreadDragId(dt: DataTransfer | null): string | null {
  if (!dt) return null;
  try {
    const raw = dt.getData('application/x-kite-thread');
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

function buildCenterSnapPayload(tab: WorkbenchTab, group: WorkbenchGroupNode) {
  const threadId =
    typeof tab.metadata?.threadId === 'string'
      ? tab.metadata.threadId
      : tab.resourceKey.startsWith('thread:')
        ? tab.resourceKey.slice('thread:'.length)
        : undefined;
  const terminalSessionId =
    typeof tab.metadata?.sessionId === 'string'
      ? tab.metadata.sessionId
      : tab.resourceKey.startsWith('terminal:')
        ? tab.resourceKey.slice('terminal:'.length)
        : undefined;
  return {
    kind: mapWorkbenchKindToSnapKind(tab.kind),
    sourceSurface: 'center' as const,
    title: tab.title,
    tabId: tab.id,
    groupId: group.id,
    threadId,
    terminalSessionId,
    terminalEngine: typeof tab.metadata?.shell === 'string' ? tab.metadata.shell : undefined,
    workspaceId: tab.workspaceId ?? null,
    diffPath: typeof tab.metadata?.path === 'string' ? tab.metadata.path : undefined,
    diffStaged: typeof tab.metadata?.staged === 'boolean' ? tab.metadata.staged : undefined,
    isOnlyTabInSourceGroup: group.tabs.length <= 1,
  };
}

/** Recursive `WorkbenchLayoutNode` renderer with tab strips, omnibox, drag-to-split, and resizers. */
export const WorkbenchStage: React.FC<WorkbenchStageProps> = ({
  state, dispatch, renderTabContent, createTabForKind, onCommand,
  recentFiles, recentThreads, shells, createMenuActions, quickCommands, dragRegionHandlers,
  rightDockToggle, onSelectThreadInGroup, onDropThreadInGroup, onActiveTabChange,
  ariaLabel = 'Workbench stage', className,
}) => {
  const snapDrag = useSnapDragState();
  const [openMenuGroupId, setOpenMenuGroupId] = useState<string | null>(null);
  const [menuInitialQuery, setMenuInitialQuery] = useState('');
  const [dropPreview, setDropPreview] = useState<{ groupId: string; zone: WorkbenchDropZone } | null>(null);
  const dragPayloadRef = useRef<DraggedTabPayload | null>(null);
  const tabSeqRef = useRef(1);
  const onActiveTabChangeRef = useRef(onActiveTabChange);
  onActiveTabChangeRef.current = onActiveTabChange;

  const allTabViews = useMemo(() => listAllTabs(state.layout).map(toTabView), [state.layout]);
  const totalGroups = useMemo(() => listAllGroups(state.layout).length, [state.layout]);
  const focusedTab = useMemo(() => {
    const targetId = state.maximizedGroupId ?? state.activeGroupId;
    const group = findGroup(state.layout, targetId) ?? findGroup(state.layout, state.activeGroupId);
    if (!group) return null;
    return group.tabs.find((tab) => tab.id === group.activeTabId) ?? group.tabs[0] ?? null;
  }, [state.activeGroupId, state.layout, state.maximizedGroupId]);

  useEffect(() => {
    onActiveTabChangeRef.current?.(focusedTab);
  }, [focusedTab]);

  const closeCreateMenu = useCallback(() => {
    setOpenMenuGroupId(null);
    setMenuInitialQuery('');
  }, []);

  useEffect(() => {
    if (!openMenuGroupId) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-testid="workbench-create-menu"], [data-testid="workbench-create-menu-trigger"]')) return;
      closeCreateMenu();
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [closeCreateMenu, openMenuGroupId]);

  const openTabForKind = useCallback(
    (kind: WorkbenchTabKind, options: CreateTabForKindOptions) => {
      const tab = createTabForKind?.(kind, options) ?? buildDefaultTab(kind, options, tabSeqRef.current++);
      dispatch({ type: 'OPEN_TAB', groupId: options.groupId, tab });
    },
    [createTabForKind, dispatch],
  );

  const handleMenuCommand = useCallback(
    (action: CreateMenuAction, group: WorkbenchGroupNode) => {
      if (action.id === 'cmd:split-right') dispatch({ type: 'SPLIT_GROUP', groupId: group.id, direction: 'horizontal' });
      else if (action.id === 'cmd:split-down') dispatch({ type: 'SPLIT_GROUP', groupId: group.id, direction: 'vertical' });
      else if (action.id === 'cmd:equalize-splits') dispatch({ type: 'EQUALIZE_SPLITS' });
      else if (action.id === 'cmd:toggle-pin' && group.activeTabId) dispatch({ type: 'TOGGLE_PIN_TAB', groupId: group.id, tabId: group.activeTabId });
      else if (action.id === 'cmd:close-tab' && group.activeTabId) dispatch({ type: 'CLOSE_TAB', groupId: group.id, tabId: group.activeTabId });
      onCommand?.(action, group.id);
    },
    [dispatch, onCommand],
  );

  const launchInGroup = useCallback(
    (
      groupId: string,
      kind: WorkbenchLauncherKind,
      options?: { query?: string; shell?: ShellOption },
    ) => {
      if (kind === 'command') {
        setOpenMenuGroupId(groupId);
        setMenuInitialQuery(options?.query ?? '');
      } else {
        openTabForKind(kind, {
          groupId,
          query: options?.query,
          shell: options?.shell,
        });
      }
    },
    [openTabForKind],
  );

  const renderGroup = (
    group: WorkbenchGroupNode,
    isMaximized: boolean,
    isTopLeft: boolean,
    isTopRight: boolean,
    isTopEdge: boolean,
  ): React.ReactNode => {
    const isGroupActive = group.id === state.activeGroupId;
    const activeTab = group.tabs.find((tab) => tab.id === group.activeTabId) ?? group.tabs[0] ?? null;
    const activeDropZone = dropPreview?.groupId === group.id ? dropPreview.zone : null;

    const createMenuNode = openMenuGroupId === group.id ? (
      <WorkbenchCreateMenu
        open
        onClose={closeCreateMenu}
        openTabs={allTabViews}
        recentThreads={recentThreads}
        recentFiles={recentFiles}
        shells={shells}
        actions={createMenuActions}
        quickCommands={quickCommands}
        initialQuery={menuInitialQuery}
        onSelectAction={(action) => {
          if (action.category === 'command') handleMenuCommand(action, group);
          else if (action.kind) openTabForKind(action.kind, { groupId: group.id, filePath: action.path, url: action.url, action });
        }}
        onSelectShell={(shell) => openTabForKind('terminal', { groupId: group.id, shell })}
        onOpenUrl={(url) => openTabForKind('browser', { groupId: group.id, url })}
        onOpenFile={(filePath) => openTabForKind('editor', { groupId: group.id, filePath })}
        onSelectThread={(threadId) => onSelectThreadInGroup?.(threadId, group.id)}
        onFocusTab={(tabId) => {
          const loc = findTabLocation(state.layout, tabId);
          if (loc) dispatch({ type: 'FOCUS_TAB', groupId: loc.group.id, tabId });
        }}
      />
    ) : undefined;

    return (
      <section
        key={group.id}
        data-testid={`workbench-group-${group.id}`}
        data-group-id={group.id}
        data-tab-count={group.tabs.length}
        data-active={isGroupActive ? 'true' : 'false'}
        data-maximized={isMaximized ? 'true' : 'false'}
        className="workbench-group"
        style={GROUP_STYLE}
        onPointerDown={() => { if (!isGroupActive) dispatch({ type: 'FOCUS_GROUP', groupId: group.id }); }}
        onDragOver={(event) => {
          const snapActive = getSnapDragState().active;
          if (!dragPayloadRef.current && !hasTabDragMime(event.dataTransfer) && !snapActive) return;
          if (snapActive) {
            const target = updateSnapDragPointer(event.clientX, event.clientY);
            if (!target || target.allowed) {
              event.preventDefault();
            }
            setDropPreview(null);
            return;
          }
          event.preventDefault();
          const zone = resolveWorkbenchDropZone(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect());
          setDropPreview((prev) => (prev?.groupId === group.id && prev.zone === zone ? prev : { groupId: group.id, zone }));
        }}
        onDragLeave={(event) => {
          const related = event.relatedTarget as Node | null;
          if (!related || !event.currentTarget.contains(related)) {
            setDropPreview((prev) => (prev?.groupId === group.id ? null : prev));
          }
        }}
        onDrop={(event) => {
          const payload = readDragPayload(dragPayloadRef.current, event.dataTransfer);
          const sidebarThreadId = !payload ? readThreadDragId(event.dataTransfer) : null;
          const snapResult = getSnapDragState().active ? endSnapDrag() : null;
          dragPayloadRef.current = null;
          setDropPreview(null);
          if (sidebarThreadId) {
            event.preventDefault();
            const zone = resolveWorkbenchDropZone(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect());
            if (onDropThreadInGroup) onDropThreadInGroup(sidebarThreadId, group.id, zone);
            else onSelectThreadInGroup?.(sidebarThreadId, group.id);
            return;
          }
          if (!payload) return;
          if (snapResult?.target && (!snapResult.target.allowed || snapResult.target.surface !== 'center')) {
            return;
          }
          event.preventDefault();
          const targetTabId = (event.target as HTMLElement | null)?.closest?.('[data-tab-id]')?.getAttribute('data-tab-id');
          if (payload.fromGroupId === group.id && targetTabId && targetTabId !== payload.tabId) {
            const fromIndex = group.tabs.findIndex((t) => t.id === payload.tabId);
            const toIndex = group.tabs.findIndex((t) => t.id === targetTabId);
            if (fromIndex !== -1 && toIndex !== -1) {
              dispatch({ type: 'REORDER_TAB', groupId: group.id, fromIndex, toIndex });
              return;
            }
          }
          const zone = resolveWorkbenchDropZone(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect());
          dispatch({ type: 'MOVE_TAB', fromGroupId: payload.fromGroupId, tabId: payload.tabId, toGroupId: group.id, zone });
        }}
      >
        <WorkbenchTabStrip
          paneId={group.id}
          tabs={group.tabs.map(toTabView)}
          activeTabId={activeTab?.id ?? null}
          ariaLabel={`Workbench group ${group.id} tabs`}
          isTopLeftChrome={isTopLeft}
          isTopRightChrome={isTopRight}
          isTopEdge={isTopEdge}
          rightDockToggle={isTopRight ? rightDockToggle : undefined}
          dragRegionHandlers={isTopEdge ? dragRegionHandlers : undefined}
          createMenuContent={createMenuNode}
          onSelectTab={(tabId) => dispatch({ type: 'FOCUS_TAB', groupId: group.id, tabId })}
          onCloseTab={(tabId) => dispatch({ type: 'CLOSE_TAB', groupId: group.id, tabId })}
          onCloseOtherTabs={(tabId) => dispatch({ type: 'CLOSE_OTHER_TABS', groupId: group.id, tabId })}
          onCloseTabsLeft={(tabId) => dispatch({ type: 'CLOSE_TABS_TO_SIDE', groupId: group.id, tabId, side: 'left' })}
          onCloseTabsRight={(tabId) => dispatch({ type: 'CLOSE_TABS_TO_SIDE', groupId: group.id, tabId, side: 'right' })}
          onCloseAllTabs={() => dispatch({ type: 'CLOSE_ALL_TABS_IN_GROUP', groupId: group.id })}
          onTogglePin={(tabId) => dispatch({ type: 'TOGGLE_PIN_TAB', groupId: group.id, tabId })}
          onPromotePreview={(tabId) => dispatch({ type: 'PROMOTE_PREVIEW_TAB', groupId: group.id, tabId })}
          onOpenCreateMenu={() => {
            setMenuInitialQuery('');
            setOpenMenuGroupId((prev) => (prev === group.id ? null : group.id));
          }}
          onSplitRight={() => dispatch({ type: 'SPLIT_GROUP', groupId: group.id, direction: 'horizontal' })}
          onSplitDown={() => dispatch({ type: 'SPLIT_GROUP', groupId: group.id, direction: 'vertical' })}
          isMaximized={isMaximized}
          canClosePane={totalGroups > 1}
          onToggleMaximizePane={totalGroups > 1 ? () => dispatch({ type: 'TOGGLE_MAXIMIZE_GROUP', groupId: group.id }) : undefined}
          onClosePane={totalGroups > 1 ? () => dispatch({ type: 'CLOSE_GROUP', groupId: group.id }) : undefined}
          draggingTabId={
            snapDrag.active &&
            snapDrag.payload?.sourceSurface === 'center' &&
            snapDrag.payload.groupId === group.id
              ? (snapDrag.payload.tabId ?? null)
              : null
          }
          onTabPointerDragStart={(tab, pos) => {
            const sourceTab = group.tabs.find((item) => item.id === tab.id);
            if (!sourceTab) return;
            dragPayloadRef.current = { fromGroupId: group.id, tabId: tab.id };
            beginSnapDrag(buildCenterSnapPayload(sourceTab, group), pos.clientX, pos.clientY);
          }}
          onTabPointerDragMove={(_tab, pos) => {
            if (getSnapDragState().active) {
              updateSnapDragPointer(pos.clientX, pos.clientY);
            }
          }}
          onTabPointerDragEnd={(tab, pos) => {
            dragPayloadRef.current = null;
            setDropPreview(null);
            if (!getSnapDragState().active) return;
            updateSnapDragPointer(pos.clientX, pos.clientY);
            const { payload, target } = endSnapDrag();
            if (!payload || !target || !target.allowed) return;
            if (target.surface === 'right-dock') {
              emitCrossSurfaceTransfer({ direction: 'to-right-dock', payload, target });
              return;
            }
            if (target.surface === 'center' && target.groupId) {
              if (target.zone === 'tab-bar' && target.groupId === group.id && typeof document.elementFromPoint === 'function') {
                const hit = document.elementFromPoint(pos.clientX, pos.clientY);
                const targetTabId = hit?.closest?.('[data-tab-id]')?.getAttribute('data-tab-id');
                if (targetTabId && targetTabId !== tab.id) {
                  const fromIndex = group.tabs.findIndex((t) => t.id === tab.id);
                  const toIndex = group.tabs.findIndex((t) => t.id === targetTabId);
                  if (fromIndex !== -1 && toIndex !== -1) {
                    dispatch({ type: 'REORDER_TAB', groupId: group.id, fromIndex, toIndex });
                    return;
                  }
                }
              }
              const dropZone: WorkbenchDropZone =
                target.zone === 'left' ||
                target.zone === 'right' ||
                target.zone === 'top' ||
                target.zone === 'bottom'
                  ? target.zone
                  : 'center';
              dispatch({
                type: 'MOVE_TAB',
                fromGroupId: group.id,
                tabId: tab.id,
                toGroupId: target.groupId,
                zone: dropZone,
              });
            }
          }}
          onTabPointerDragCancel={() => {
            dragPayloadRef.current = null;
            setDropPreview(null);
            if (getSnapDragState().active) cancelSnapDrag();
          }}
          onTabDragStart={(tab, event) => {
            const payload: DraggedTabPayload = { fromGroupId: group.id, tabId: tab.id };
            dragPayloadRef.current = payload;
            try {
              event.dataTransfer?.setData(WORKBENCH_TAB_DRAG_MIME, JSON.stringify(payload));
              if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
            } catch {
              // Synthetic drag events in tests may expose a read-only dataTransfer stub.
            }
            const sourceTab = group.tabs.find((item) => item.id === tab.id);
            if (sourceTab) {
              beginSnapDrag(buildCenterSnapPayload(sourceTab, group), event.clientX ?? 0, event.clientY ?? 0);
            }
          }}
          onTabDragEnd={() => {
            dragPayloadRef.current = null;
            setDropPreview(null);
            if (getSnapDragState().active) endSnapDrag();
          }}
        />
        <div data-testid={`workbench-group-content-${group.id}`} style={CONTENT_STYLE}>
          {activeTab ? (
            renderTabContent(activeTab, group.id, isGroupActive)
          ) : (
            <WorkbenchEmptyPane
              onLaunch={(kind, query) => launchInGroup(group.id, kind, { query })}
              onLaunchTerminal={(shell) => launchInGroup(group.id, 'terminal', { shell })}
              onSelectThread={
                onSelectThreadInGroup
                  ? (threadId) => onSelectThreadInGroup(threadId, group.id)
                  : undefined
              }
              recentThreads={recentThreads}
              shells={shells}
              onOpenCreateMenu={(initialQuery) => {
                setOpenMenuGroupId(group.id);
                setMenuInitialQuery(initialQuery ?? '');
              }}
              onClosePane={totalGroups > 1 ? () => dispatch({ type: 'CLOSE_GROUP', groupId: group.id }) : undefined}
            />
          )}
        </div>
        <WorkbenchDropOverlay activeZone={snapDrag.active ? null : activeDropZone} />
      </section>
    );
  };

  const renderNode = (
    node: WorkbenchLayoutNode,
    isTopLeft: boolean,
    isTopRight: boolean,
    isTopEdge: boolean,
  ): React.ReactNode => {
    if (node.type === 'group') return renderGroup(node, false, isTopLeft, isTopRight, isTopEdge);
    const firstTopLeft = isTopLeft;
    const firstTopRight = node.direction === 'vertical' ? isTopRight : false;
    const firstTopEdge = isTopEdge;
    const secondTopLeft = false;
    const secondTopRight = node.direction === 'horizontal' ? isTopRight : false;
    const secondTopEdge = node.direction === 'horizontal' ? isTopEdge : false;
    return (
      <div
        key={node.id}
        data-testid={`workbench-split-${node.id}`}
        data-split-direction={node.direction}
        data-split-ratio={node.ratio}
        className={`workbench-split workbench-split--${node.direction}`}
        style={{ ...STAGE_STYLE, flexDirection: node.direction === 'horizontal' ? 'row' : 'column' }}
      >
        <div style={splitFlex(node.ratio)}>{renderNode(node.first, firstTopLeft, firstTopRight, firstTopEdge)}</div>
        <WorkbenchSplitResizer
          direction={node.direction}
          ratio={node.ratio}
          onResize={(nextRatio) => dispatch({ type: 'SET_SPLIT_RATIO', splitId: node.id, ratio: nextRatio })}
          onEqualize={() => dispatch({ type: 'EQUALIZE_SPLITS' })}
        />
        <div style={splitFlex(1 - node.ratio)}>{renderNode(node.second, secondTopLeft, secondTopRight, secondTopEdge)}</div>
      </div>
    );
  };

  const maximizedGroup = state.maximizedGroupId ? findGroup(state.layout, state.maximizedGroupId) : null;

  return (
    <div
      className={className ? `workbench-stage ${className}` : 'workbench-stage'}
      role="region"
      aria-label={ariaLabel}
      data-testid="workbench-stage"
      style={STAGE_STYLE}
    >
      {maximizedGroup ? renderGroup(maximizedGroup, true, true, true, true) : renderNode(state.layout, true, true, true)}
    </div>
  );
};
