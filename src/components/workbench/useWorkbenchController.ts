import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type Dispatch } from 'react';
import {
  clearWorkbenchState, createThreadTerminalHandoffTab, findTabByResourceKey, findTabLocation, listAllGroups, listAllTabs, loadWorkbenchState, saveWorkbenchState,
  selectActiveGroup, selectAllMountedResourceKeys, workbenchReducer,
  type ThreadTerminalHandoffInput, type WorkbenchAction, type WorkbenchSplitDirection,
  type WorkbenchState, type WorkbenchStorageLike, type WorkbenchTab,
} from '../../lib/workbench';
import {
  WORKBENCH_OPEN_DIFF_EVENT, WORKBENCH_OPEN_FILE_EVENT,
  type WorkbenchOpenDiffRequest, type WorkbenchOpenFileRequest,
} from '../../lib/filePreviewNav';
import {
  WORKBENCH_OPEN_SUBAGENT_EVENT,
  type OpenRightDockSubagentDetail,
} from '../../lib/subagentNav';
import { parseFileTarget } from '../../lib/fileTarget';
import type { FloatingTerminalTab } from '../terminal-ux/FloatingTerminalDrawer';

export const FLOATING_TERMINAL_TOGGLE_EVENT = 'kite:toggle-floating-terminal';
const DEFAULT_PERSIST_DEBOUNCE_MS = 150;

export interface OpenThreadTabInput { threadId: string; title?: string; subtitle?: string; groupId?: string; metadata?: Record<string, unknown>; }
export interface OpenTerminalTabInput { terminalId: string; title?: string; cwd?: string | null; shell?: string; groupId?: string; metadata?: Record<string, unknown>; }
export interface OpenEditorTabInput {
  path: string;
  line?: number | null;
  column?: number | null;
  preview?: boolean;
  groupId?: string;
  metadata?: Record<string, unknown>;
  /** When true and the active group shows a thread, open in a companion horizontal split. */
  splitBesideThread?: boolean;
}
export interface OpenDiffTabInput {
  path: string;
  staged?: boolean;
  groupId?: string;
  metadata?: Record<string, unknown>;
  /** When true and the active group shows a thread, open in a companion horizontal split. */
  splitBesideThread?: boolean;
}
export interface OpenBrowserTabInput {
  url: string;
  title?: string;
  groupId?: string;
  workspaceId?: string;
  metadata?: Record<string, unknown>;
  /** When true and the active group shows a thread, open in a companion horizontal split. */
  splitBesideThread?: boolean;
  /** Optional explicit split direction when creating the first browser tab in this workbench. */
  splitDirection?: WorkbenchSplitDirection;
}
export interface OpenSubagentTabInput {
  threadId: string;
  subagentId: string;
  childThreadId?: string | null;
  role?: string | null;
  groupId?: string;
  metadata?: Record<string, unknown>;
  /** When true and the active group shows a thread, open in a companion horizontal split. */
  splitBesideThread?: boolean;
}
export type WorkbenchHandoffInput = Omit<ThreadTerminalHandoffInput, 'targetKind'> & { split?: WorkbenchSplitDirection | false; groupId?: string; };

export interface UseWorkbenchControllerOptions {
  workspaceId?: string;
  /** Raw workspace ID used to match file/diff navigation events when `workspaceId` is a composite spaceKey. */
  navWorkspaceId?: string;
  storage?: WorkbenchStorageLike | null; initialTab?: WorkbenchTab;
  persistDebounceMs?: number; defaultFloatingOpen?: boolean; initialFloatingTabs?: readonly FloatingTerminalTab[];
  enableGlobalHotkey?: boolean; enableNavEvents?: boolean;
  /** Optional predicate to skip persisting transient scopes (such as unsent drafts). */
  shouldPersistScope?: (scopeId: string | undefined) => boolean;
}

export interface UseWorkbenchControllerResult {
  state: WorkbenchState; dispatch: Dispatch<WorkbenchAction>;
  mountedResourceKeys: string[]; activeResourceKeys: Set<string>;
  rebindWorkspaceScope: (nextScopeId: string, options?: { clearPrevious?: boolean }) => void;
  openThreadTab: (input: OpenThreadTabInput) => WorkbenchTab;
  openTerminalTab: (input: OpenTerminalTabInput) => WorkbenchTab;
  openEditorTab: (input: OpenEditorTabInput) => WorkbenchTab;
  openDiffTab: (input: OpenDiffTabInput) => WorkbenchTab;
  openBrowserTab: (input: OpenBrowserTabInput) => WorkbenchTab;
  openSubagentTab: (input: OpenSubagentTabInput) => WorkbenchTab;
  splitRight: (newTab?: WorkbenchTab, groupId?: string) => void;
  splitDown: (newTab?: WorkbenchTab, groupId?: string) => void;
  handoffThreadToTerminal: (input: WorkbenchHandoffInput) => WorkbenchTab;
  handoffTerminalToThread: (input: WorkbenchHandoffInput) => WorkbenchTab;
  floatingOpen: boolean; setFloatingOpen: (open: boolean) => void;
  floatingMinimized: boolean; setFloatingMinimized: (minimized: boolean) => void;
  floatingTabs: FloatingTerminalTab[]; activeFloatingTabId: string | null;
  selectFloatingTab: (tabId: string) => void; newFloatingTab: (title?: string) => FloatingTerminalTab;
  closeFloatingTab: (tabId: string) => void; dockFloatingTabToCenter: (tab: FloatingTerminalTab | null) => void;
  toggleFloatingTerminal: () => void;
}

const fileBasename = (path: string): string => path.replace(/\\/g, '/').split('/').pop() || path;
const normWs = (value?: string | null): string | undefined => value?.trim() || undefined;

export function deriveBrowserTabTitle(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return 'Browser';
  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') &&
      parsed.pathname.startsWith('/__kite_preview/')
    ) {
      const segments = parsed.pathname.split('/').filter(Boolean);
      const last = segments[segments.length - 1];
      if (last) return decodeURIComponent(last);
    }
  } catch {
    // Fall back to the raw URL label when non-URL text is provided.
  }
  return trimmed;
}
const makeFloatingTab = (seq: number, title?: string): FloatingTerminalTab => {
  const id = `float-term-${seq}`;
  return { id, title: title?.trim() || `Terminal ${seq}`, sessionId: id };
};

function resolveActiveResourceKeys(state: WorkbenchState): Set<string> {
  const active = new Set<string>();
  for (const group of listAllGroups(state.layout)) {
    if (state.maximizedGroupId && group.id !== state.maximizedGroupId) continue;
    const activeTab = group.tabs.find((t) => t.id === group.activeTabId) ?? group.tabs[0] ?? null;
    if (activeTab?.resourceKey) active.add(activeTab.resourceKey);
  }
  return active;
}

function resolveCompanionTarget(
  state: WorkbenchState,
  explicitGroupId?: string,
  splitBesideThread?: boolean,
  resourceKey?: string,
): { mode: 'group'; groupId?: string } | { mode: 'split'; groupId: string } {
  if (explicitGroupId || !splitBesideThread) return { mode: 'group', groupId: explicitGroupId };
  if (resourceKey) {
    const existing = findTabByResourceKey(state.layout, resourceKey);
    if (existing) return { mode: 'group', groupId: existing.group.id };
  }
  const groups = listAllGroups(state.layout);
  const activeGroup = selectActiveGroup(state);
  if (!activeGroup) return { mode: 'group' };
  const activeTab = activeGroup.tabs.find((t) => t.id === activeGroup.activeTabId) ?? activeGroup.tabs[0] ?? null;

  // Single view: split horizontally only when showing a thread so the conversation stays visible.
  if (groups.length <= 1) {
    if (activeTab?.kind === 'thread') return { mode: 'split', groupId: activeGroup.id };
    return { mode: 'group', groupId: activeGroup.id };
  }

  // Already split (>= 2 views): never create an additional split.
  if (activeTab && activeTab.kind !== 'thread') {
    return { mode: 'group', groupId: activeGroup.id };
  }
  const rightmostPreview = [...groups]
    .reverse()
    .find((g) => g.tabs.some((t) => t.kind === 'editor' || t.kind === 'diff' || t.kind === 'subagent' || t.kind === 'browser' || t.kind === 'mobile'));
  if (rightmostPreview) return { mode: 'group', groupId: rightmostPreview.id };
  return { mode: 'group', groupId: groups[groups.length - 1].id };
}

function makeTerminalTab(id: string, title: string, workspaceId?: string, metadata?: Record<string, unknown>): WorkbenchTab {
  return {
    id: `tab-terminal-${id}`, kind: 'terminal', title, resourceKey: `terminal:${id}`,
    workspaceId, iconKey: 'terminal', metadata: metadata && Object.keys(metadata).length > 0 ? metadata : undefined,
  };
}

export function useWorkbenchController(options: UseWorkbenchControllerOptions = {}): UseWorkbenchControllerResult {
  const {
    storage, initialTab, persistDebounceMs = DEFAULT_PERSIST_DEBOUNCE_MS,
    defaultFloatingOpen = false, initialFloatingTabs, enableGlobalHotkey = true, enableNavEvents = true,
    shouldPersistScope,
  } = options;
  const shouldPersistScopeRef = useRef(shouldPersistScope);
  shouldPersistScopeRef.current = shouldPersistScope;
  const workspaceId = normWs(options.workspaceId);
  const navWorkspaceId = normWs(options.navWorkspaceId) ?? workspaceId;
  const storageRef = useRef(storage);
  const initialTabRef = useRef(initialTab);
  storageRef.current = storage;
  initialTabRef.current = initialTab;

  const [state, dispatch] = useReducer(workbenchReducer, undefined, () =>
    loadWorkbenchState(storageRef.current, workspaceId, initialTabRef.current),
  );
  const stateRef = useRef(state);
  stateRef.current = state;

  const loadedWorkspaceRef = useRef<string | undefined>(workspaceId);
  const floatingSeqRef = useRef((initialFloatingTabs?.length ?? 0) + 1);
  const [floatingOpen, setFloatingOpenState] = useState(defaultFloatingOpen);
  const [floatingMinimized, setFloatingMinimized] = useState(false);
  const [floatingTabs, setFloatingTabs] = useState<FloatingTerminalTab[]>(() =>
    initialFloatingTabs ? [...initialFloatingTabs] : [makeFloatingTab(1)],
  );
  const [activeFloatingTabId, setActiveFloatingTabId] = useState<string | null>(
    () => initialFloatingTabs?.[0]?.id ?? 'float-term-1',
  );
  const floatingTabsRef = useRef(floatingTabs);
  const activeFloatingIdRef = useRef(activeFloatingTabId);
  floatingTabsRef.current = floatingTabs;
  activeFloatingIdRef.current = activeFloatingTabId;

  // Scope switch reads/writes the bounded in-memory LRU cache in O(1);
  // storage persistence is deferred to idle/lifecycle flush (zero sync localStorage I/O here).
  useLayoutEffect(() => {
    if (loadedWorkspaceRef.current === workspaceId) return;
    if (
      stateRef.current.revision > 0 &&
      normWs(stateRef.current.workspaceId) === loadedWorkspaceRef.current &&
      (shouldPersistScopeRef.current?.(loadedWorkspaceRef.current) ?? true)
    ) {
      saveWorkbenchState(stateRef.current, storageRef.current);
    }
    loadedWorkspaceRef.current = workspaceId;
    dispatch({ type: 'REPLACE_STATE', state: loadWorkbenchState(storageRef.current, workspaceId, initialTabRef.current) });
  }, [workspaceId]);

  useEffect(() => {
    if (
      state.revision === 0 ||
      normWs(state.workspaceId) !== workspaceId ||
      !(shouldPersistScopeRef.current?.(workspaceId) ?? true)
    ) {
      return undefined;
    }
    const timer = window.setTimeout(() => saveWorkbenchState(state, storageRef.current), persistDebounceMs);
    return () => window.clearTimeout(timer);
  }, [persistDebounceMs, state, workspaceId]);

  const setFloatingOpen = useCallback((open: boolean) => {
    setFloatingOpenState(open);
    if (!open) return;
    setFloatingMinimized(false);
    if (floatingTabsRef.current.length === 0) {
      const created = makeFloatingTab(floatingSeqRef.current++);
      setFloatingTabs([created]);
      setActiveFloatingTabId(created.id);
    }
  }, []);

  const toggleFloatingTerminal = useCallback(() => {
    if (floatingOpen && floatingMinimized) setFloatingMinimized(false);
    else setFloatingOpen(!floatingOpen);
  }, [floatingMinimized, floatingOpen, setFloatingOpen]);

  const openTab = useCallback((tab: WorkbenchTab, groupId?: string): WorkbenchTab => {
    dispatch({ type: 'OPEN_TAB', groupId, tab });
    return tab;
  }, []);

  const openThreadTab = useCallback((input: OpenThreadTabInput) => openTab({
    id: `tab-thread-${input.threadId}`, kind: 'thread', title: input.title?.trim() || 'Thread',
    subtitle: input.subtitle, resourceKey: `thread:${input.threadId}`, workspaceId, iconKey: 'thread', metadata: input.metadata,
  }, input.groupId), [openTab, workspaceId]);

  const openTerminalTab = useCallback((input: OpenTerminalTabInput) => {
    const metadata: Record<string, unknown> = { ...(input.metadata ?? {}) };
    if (input.cwd) metadata.cwd = input.cwd;
    if (input.shell) metadata.shell = input.shell;
    return openTab(makeTerminalTab(input.terminalId, input.title?.trim() || 'Terminal', workspaceId, metadata), input.groupId);
  }, [openTab, workspaceId]);

  const dispatchTracked = useCallback((action: WorkbenchAction) => {
    stateRef.current = workbenchReducer(stateRef.current, action);
    dispatch(action);
  }, []);

  const rebindWorkspaceScope = useCallback(
    (nextScopeId: string, options?: { clearPrevious?: boolean }) => {
      const normalizedNext = normWs(nextScopeId);
      const prevScope = loadedWorkspaceRef.current;
      if (!normalizedNext || normalizedNext === prevScope) return;
      loadedWorkspaceRef.current = normalizedNext;
      const reboundState: WorkbenchState = {
        ...stateRef.current,
        workspaceId: normalizedNext,
        revision: Math.max(1, stateRef.current.revision + 1),
      };
      stateRef.current = reboundState;
      if (options?.clearPrevious && prevScope) {
        clearWorkbenchState(prevScope, storageRef.current);
      }
      saveWorkbenchState(reboundState, storageRef.current);
      dispatch({ type: 'REBIND_SCOPE', workspaceId: normalizedNext });
    },
    [],
  );

  const openEditorTab = useCallback((input: OpenEditorTabInput) => {
    const parsed = parseFileTarget(input.path);
    const path = parsed.path;
    const line = input.line ?? parsed.line;
    const column = input.column ?? parsed.column;
    const metadata: Record<string, unknown> = { ...(input.metadata ?? {}), path };
    if (line != null) metadata.line = line;
    if (column != null) metadata.column = column;
    if (input.preview !== undefined) metadata.viewMode = input.preview ? 'preview' : 'code';
    const candidate: WorkbenchTab = {
      id: `tab-editor-${path}`, kind: 'editor', title: parsed.basename || fileBasename(path), resourceKey: `editor:${path}`,
      workspaceId: navWorkspaceId ?? workspaceId, iconKey: 'editor', isPreview: input.preview ?? true, metadata,
    };
    const target = resolveCompanionTarget(
      stateRef.current,
      input.groupId,
      input.splitBesideThread,
      candidate.resourceKey,
    );
    if (target.mode === 'split') {
      dispatchTracked({ type: 'SPLIT_GROUP', groupId: target.groupId, direction: 'horizontal', newTab: candidate });
      return candidate;
    }
    dispatchTracked({ type: 'OPEN_TAB', groupId: target.groupId, tab: candidate });
    if (line != null || column != null || input.preview !== undefined) {
      dispatchTracked({ type: 'UPDATE_TAB', tabId: candidate.id, patch: { metadata } });
    }
    return candidate;
  }, [dispatchTracked, navWorkspaceId, workspaceId]);

  const openDiffTab = useCallback((input: OpenDiffTabInput) => {
    const parsed = parseFileTarget(input.path);
    const path = parsed.path;
    const staged = Boolean(input.staged);
    const scope = staged ? 'staged' : 'unstaged';
    const candidate: WorkbenchTab = {
      id: `tab-diff-${path}-${scope}`, kind: 'diff', title: `Diff: ${parsed.basename || fileBasename(path)}`,
      subtitle: staged ? 'Staged' : 'Working tree', resourceKey: `diff:${path}:${scope}`,
      workspaceId, iconKey: 'diff', metadata: { ...(input.metadata ?? {}), path, staged },
    };
    const target = resolveCompanionTarget(
      stateRef.current,
      input.groupId,
      input.splitBesideThread,
      candidate.resourceKey,
    );
    if (target.mode === 'split') {
      dispatchTracked({ type: 'SPLIT_GROUP', groupId: target.groupId, direction: 'horizontal', newTab: candidate });
      return candidate;
    }
    dispatchTracked({ type: 'OPEN_TAB', groupId: target.groupId, tab: candidate });
    return candidate;
  }, [dispatchTracked, workspaceId]);

  const openBrowserTab = useCallback((input: OpenBrowserTabInput) => {
    const url = input.url.trim();
    const title = input.title?.trim() || deriveBrowserTabTitle(url);
    const existingBrowser = listAllTabs(stateRef.current.layout).find((t) => t.kind === 'browser') ?? null;
    if (existingBrowser) {
      const loc = findTabLocation(stateRef.current.layout, existingBrowser.id);
      const nextMetadata: Record<string, unknown> = {
        ...(existingBrowser.metadata ?? {}),
        ...(input.metadata ?? {}),
      };
      if (url) {
        nextMetadata.url = url;
      } else {
        delete nextMetadata.url;
        delete nextMetadata.navSeq;
      }
      dispatchTracked({
        type: 'UPDATE_TAB',
        tabId: existingBrowser.id,
        patch: { title, metadata: nextMetadata },
      });
      if (loc) {
        dispatchTracked({ type: 'FOCUS_TAB', groupId: loc.group.id, tabId: existingBrowser.id });
      }
      return { ...existingBrowser, title, metadata: nextMetadata };
    }
    const candidate: WorkbenchTab = {
      id: `tab-browser-${url || 'new'}`,
      kind: 'browser',
      title,
      resourceKey: `browser:${url || 'new'}`,
      workspaceId: input.workspaceId ?? navWorkspaceId ?? workspaceId,
      iconKey: 'browser',
      metadata: { ...(input.metadata ?? {}), ...(url ? { url } : {}) },
    };
    if (input.splitDirection) {
      dispatchTracked({
        type: 'SPLIT_GROUP',
        groupId: input.groupId,
        direction: input.splitDirection,
        newTab: candidate,
      });
      return candidate;
    }
    const target = resolveCompanionTarget(
      stateRef.current,
      input.groupId,
      input.splitBesideThread,
      candidate.resourceKey,
    );
    if (target.mode === 'split') {
      dispatchTracked({ type: 'SPLIT_GROUP', groupId: target.groupId, direction: 'horizontal', newTab: candidate });
      return candidate;
    }
    dispatchTracked({ type: 'OPEN_TAB', groupId: target.groupId, tab: candidate });
    return candidate;
  }, [dispatchTracked, workspaceId]);

  const openSubagentTab = useCallback((input: OpenSubagentTabInput) => {
    const threadId = input.threadId.trim();
    const subagentId = input.subagentId.trim();
    const title = input.role?.trim() || 'Subagent';
    const metadata: Record<string, unknown> = {
      ...(input.metadata ?? {}),
      threadId,
      subagentId,
      ...(input.childThreadId ? { childThreadId: input.childThreadId } : {}),
      ...(input.role ? { role: input.role } : {}),
    };
    const candidate: WorkbenchTab = {
      id: `tab-subagent-${threadId}-${subagentId}`, kind: 'subagent', title,
      resourceKey: `subagent:${threadId}:${subagentId}`, workspaceId, iconKey: 'subagent', metadata,
    };
    const target = resolveCompanionTarget(
      stateRef.current,
      input.groupId,
      input.splitBesideThread,
      candidate.resourceKey,
    );
    if (target.mode === 'split') {
      dispatchTracked({ type: 'SPLIT_GROUP', groupId: target.groupId, direction: 'horizontal', newTab: candidate });
      return candidate;
    }
    dispatchTracked({ type: 'OPEN_TAB', groupId: target.groupId, tab: candidate });
    return candidate;
  }, [dispatchTracked, workspaceId]);

  const splitRight = useCallback((newTab?: WorkbenchTab, groupId?: string) => {
    dispatch({ type: 'SPLIT_GROUP', groupId, direction: 'horizontal', newTab });
  }, []);
  const splitDown = useCallback((newTab?: WorkbenchTab, groupId?: string) => {
    dispatch({ type: 'SPLIT_GROUP', groupId, direction: 'vertical', newTab });
  }, []);

  const runHandoff = useCallback((targetKind: 'terminal' | 'thread', input: WorkbenchHandoffInput): WorkbenchTab => {
    const tab = createThreadTerminalHandoffTab({ ...input, targetKind, workspaceId: input.workspaceId ?? workspaceId });
    if (input.split) dispatch({ type: 'SPLIT_GROUP', groupId: input.groupId, direction: input.split, newTab: tab });
    else dispatch({ type: 'OPEN_TAB', groupId: input.groupId, tab });
    return tab;
  }, [workspaceId]);

  const handoffThreadToTerminal = useCallback((input: WorkbenchHandoffInput) => runHandoff('terminal', input), [runHandoff]);
  const handoffTerminalToThread = useCallback((input: WorkbenchHandoffInput) => runHandoff('thread', input), [runHandoff]);

  const newFloatingTab = useCallback((title?: string): FloatingTerminalTab => {
    const created = makeFloatingTab(floatingSeqRef.current++, title);
    setFloatingTabs((prev) => [...prev, created]);
    setActiveFloatingTabId(created.id);
    return created;
  }, []);

  const closeFloatingTab = useCallback((tabId: string) => {
    const next = floatingTabsRef.current.filter((item) => item.id !== tabId);
    setFloatingTabs(next);
    if (activeFloatingIdRef.current === tabId) setActiveFloatingTabId(next[0]?.id ?? null);
  }, []);

  const dockFloatingTabToCenter = useCallback((tab: FloatingTerminalTab | null) => {
    const tabs = floatingTabsRef.current;
    const target = tab ?? tabs.find((item) => item.id === activeFloatingIdRef.current) ?? tabs[0] ?? null;
    if (!target) return;
    const dockedTab = makeTerminalTab(target.sessionId?.trim() || target.id, target.title, workspaceId, {
      ...(target.cwd ? { cwd: target.cwd } : {}), ...(target.sessionId ? { sessionId: target.sessionId } : {}),
      dockedFromFloating: true,
    });
    const activeGroup = selectActiveGroup(stateRef.current);
    if (activeGroup && activeGroup.tabs.length > 0) dispatch({ type: 'SPLIT_GROUP', groupId: activeGroup.id, direction: 'horizontal', newTab: dockedTab });
    else dispatch({ type: 'OPEN_TAB', groupId: activeGroup?.id, tab: dockedTab });
    closeFloatingTab(target.id);
    setFloatingOpenState(false);
  }, [closeFloatingTab, workspaceId]);

  useEffect(() => {
    if (!enableNavEvents || typeof window === 'undefined') return undefined;
    const matchesWs = (reqWs?: string | null) => !normWs(reqWs) || !navWorkspaceId || normWs(reqWs) === navWorkspaceId;
    const onOpenFile = (event: Event) => {
      const detail = (event as CustomEvent<WorkbenchOpenFileRequest>).detail;
      if (!detail?.path?.trim() || !matchesWs(detail.workspaceId)) return;
      event.preventDefault();
      openEditorTab({
        path: detail.path,
        line: detail.line,
        column: detail.column,
        preview: detail.preview,
        splitBesideThread: detail.splitBesideThread ?? true,
      });
    };
    const onOpenDiff = (event: Event) => {
      const detail = (event as CustomEvent<WorkbenchOpenDiffRequest>).detail;
      if (!detail?.path?.trim() || !matchesWs(detail.workspaceId)) return;
      event.preventDefault();
      openDiffTab({
        path: detail.path,
        staged: detail.staged,
        splitBesideThread: detail.splitBesideThread ?? true,
      });
    };
    const onOpenSubagent = (event: Event) => {
      const detail = (event as CustomEvent<OpenRightDockSubagentDetail>).detail;
      if (!detail || detail.mode === 'swarm' || !detail.threadId?.trim() || !matchesWs(detail.workspaceId)) return;
      const subagentId = detail.subagentId?.trim() || detail.childThreadId?.trim() || '';
      if (!subagentId) return;
      event.preventDefault();
      openSubagentTab({
        threadId: detail.threadId,
        subagentId,
        childThreadId: detail.childThreadId ?? null,
        role: detail.role ?? null,
        splitBesideThread: detail.splitBesideThread ?? true,
      });
    };
    window.addEventListener(WORKBENCH_OPEN_FILE_EVENT, onOpenFile);
    window.addEventListener(WORKBENCH_OPEN_DIFF_EVENT, onOpenDiff);
    window.addEventListener(WORKBENCH_OPEN_SUBAGENT_EVENT, onOpenSubagent);
    return () => {
      window.removeEventListener(WORKBENCH_OPEN_FILE_EVENT, onOpenFile);
      window.removeEventListener(WORKBENCH_OPEN_DIFF_EVENT, onOpenDiff);
      window.removeEventListener(WORKBENCH_OPEN_SUBAGENT_EVENT, onOpenSubagent);
    };
  }, [enableNavEvents, navWorkspaceId, openDiffTab, openEditorTab, openSubagentTab]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onToggle = () => toggleFloatingTerminal();
    const onKeyDown = (event: KeyboardEvent) => {
      if (enableGlobalHotkey && event.ctrlKey && event.altKey && !event.shiftKey && !event.metaKey && event.key.toLowerCase() === 'a') {
        event.preventDefault();
        toggleFloatingTerminal();
      }
    };
    window.addEventListener(FLOATING_TERMINAL_TOGGLE_EVENT, onToggle);
    window.addEventListener('keydown', onKeyDown);
    return () => { window.removeEventListener(FLOATING_TERMINAL_TOGGLE_EVENT, onToggle); window.removeEventListener('keydown', onKeyDown); };
  }, [enableGlobalHotkey, toggleFloatingTerminal]);

  const mountedResourceKeys = useMemo(() => selectAllMountedResourceKeys(state), [state]);
  const activeResourceKeys = useMemo(() => resolveActiveResourceKeys(state), [state]);

  return {
    state, dispatch: dispatchTracked, mountedResourceKeys, activeResourceKeys, rebindWorkspaceScope,
    openThreadTab, openTerminalTab, openEditorTab, openDiffTab, openBrowserTab, openSubagentTab,
    splitRight, splitDown, handoffThreadToTerminal, handoffTerminalToThread,
    floatingOpen, setFloatingOpen, floatingMinimized, setFloatingMinimized,
    floatingTabs, activeFloatingTabId, selectFloatingTab: setActiveFloatingTabId,
    newFloatingTab, closeFloatingTab, dockFloatingTabToCenter, toggleFloatingTerminal,
  };
}
