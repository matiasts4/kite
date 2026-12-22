import React from 'react';
import { AnimatePresence, motion, useIsPresent } from 'motion/react';
import { useReduceMotion } from '../../../motion/standard/context';
import { prefersReducedMotion } from '../../../motion/contract';
import { tweens } from '../../../motion/standard/tokens';
import { SpinnerIcon } from './ChatIcons';
import { SingleThreadPane } from './SingleThreadPane';
import { ThreadSplitPickerPane } from './pane/ThreadSplitPickerPane';
import { useMessages } from '../../../lib/i18n/react';
import {
  chatComposerToolsMessages,
  type ChatComposerToolsKey,
} from '../../../lib/i18n/messages/chatComposerTools';
import {
  MAX_THREAD_SPLIT_PANES,
  buildTreeFromThreadIds,
  findLeafById,
  findLeafByThreadId,
  getAllThreadLeaves,
  getRightmostTopLeafId,
  getThreadIdsInTree,
  resolveDropZone,
  type ThreadSplitAxis,
  type ThreadSplitDropZone,
  type ThreadSplitLeaf,
  type ThreadSplitNode,
} from './threadSplitTree';
import type {
  ExtendedChatThread,
  ChatAttachment,
  QueuedRunItem,
  ModelOption,
  OrchestratorCatalogConfig,
  OrchestratorSelection,
  ChatProvider,
  ChatMode,
} from './types';
import type { CatalogAvailability } from './hooks/useChatModels';
import type { PlanActionPayload } from './ChatPlanPanel';
import type { ApprovalDecision } from './ChatApprovalCard';
import type { DriverDeclaration, SessionProjection } from '../../../lib/session/types';

export interface ThreadGridProps {
  gridThreadIds: string[];
  focusedThreadId: string | null;
  splitTree?: ThreadSplitNode | null;
  focusedLeafId?: string | null;
  maximizedLeafId?: string | null;
  threadsMap: Record<string, ExtendedChatThread>;
  isRunning: Record<string, boolean>;
  attachmentsMap: Record<string, ChatAttachment[]>;
  promptMap: Record<string, string>;
  workspaceId: string | null;
  workspaceName?: string;
  workspaces?: Array<{ id: string; displayName?: string; name?: string }>;
  agents?: Array<{ id: string; name?: string; engine?: string }>;
  agentName?: string;
  engineLabel?: string;
  liveRunsCount: number;
  dynamicModelsMap: Record<string, ModelOption[]>;
  orchestratorConfig?: OrchestratorCatalogConfig | null;
  catalogStateMap?: Record<string, CatalogAvailability>;
  dynamicAgentsMap?: Record<string, any[]>;
  /** Session projections supplied by the caller, keyed by thread id. */
  sessionProjections?: Record<string, SessionProjection> | null;
  /** Driver declarations supplied by the caller, keyed by thread id. */
  driverDeclarations?: Record<string, DriverDeclaration> | null;
  ensureDynamicAgents?: (provider: ChatProvider) => void;
  ensureDynamicModels?: (provider: ChatProvider) => void;
  isRefreshingModels?: boolean;
  onRefreshModels?: (provider: ChatProvider) => void;
  activeDropdown: { threadId: string; type: 'provider' | 'model' | 'mode' } | null;
  editingTitleId: string | null;
  titleInput: string;
  showHistoryPopover: boolean;
  knownThreadsList: ExtendedChatThread[];
  onFocusThread: (threadId: string) => void;
  onClosePane: (threadId: string) => void;
  onFocusLeaf?: (leafId: string) => void;
  onSplitLeaf?: (
    targetLeafId: string,
    axis: ThreadSplitAxis,
    initialThreadId?: string | null
  ) => void;
  onCloseLeaf?: (leafId: string) => void;
  onAssignThreadToLeaf?: (leafId: string, threadId: string) => void;
  onCreateNewThreadInLeaf?: (leafId: string) => void;
  onResizeSplit?: (
    splitId: string,
    dividerIndex: number,
    deltaRatio: number,
    baselineTree?: ThreadSplitNode | null
  ) => void;
  onCommitSplitLayout?: () => void;
  onEqualizePanes?: () => void;
  onSwapPane?: (leafId: string, direction?: -1 | 1) => void;
  onToggleMaximizePane?: (leafId: string) => void;
  onToggleSplit: () => void;
  onToggleHistory: () => void;
  onNewThread: () => void;
  onSelectHistoryThread: (id: string) => void;
  onLoadEarlierItems?: (threadId: string) => void | Promise<void>;
  onEnsureFullHydrated?: (threadId: string) => void | Promise<void>;
  onPinThread: (id: string, e: React.MouseEvent) => void;
  onArchiveThread: (id: string, e: React.MouseEvent) => void;
  onStartRename: (id: string, currentTitle: string) => void;
  onSaveRename: (threadId: string) => void;
  onChangeTitleInput: (title: string) => void;
  onCancelRename: () => void;
  onRegenerateTitle?: (threadId: string) => void;
  regeneratingThreadIds?: ReadonlySet<string>;
  recentlyUpdatedTitleIds?: ReadonlySet<string>;
  onChangePrompt: (threadId: string, val: string) => void;
  onSend: (threadId: string, overridePrompt?: string, planAction?: PlanActionPayload) => Promise<boolean | void> | void;
  onEnsurePersistedThread?: (threadId: string) => Promise<string | null>;
  onQueuePrompt?: (threadId: string, text: string, attachments?: ChatAttachment[]) => void;
  onUpdateQueuedRuns?: (threadId: string, nextQueue: QueuedRunItem[], removedAttachments?: ChatAttachment[]) => void;
  onSendNowQueuedRun?: (threadId: string, rowId: string) => void;
  onSteerPrompt?: (threadId: string, text: string, attachments?: ChatAttachment[]) => void | Promise<boolean | void>;
  onSetAttachments?: (threadId: string, items: ChatAttachment[]) => void;
  onStop: (threadId: string) => void;
  onPickAttachments: (threadId: string, kind?: 'files' | 'folder') => void;
  onStageFiles: (threadId: string, files: File[]) => void;
  onStagePaths: (threadId: string, paths: string[]) => void;
  onRemoveAttachment: (threadId: string, resId: string) => void;
  onDropdownToggle: (threadId: string, type: 'provider' | 'model' | 'mode') => void;
  onUpdateConfig: (
    threadId: string,
    patch: {
      provider?: ChatProvider;
      mode?: ChatMode;
      model?: string | null;
      effort?: string | null;
      orchestrator?: OrchestratorSelection | null;
      plan?: boolean;
      connectionId?: string | null;
      agent?: string | null;
      workspaceId?: string | null;
    }
  ) => void;
  onApprovalDecision(
    threadId: string,
    decision: ApprovalDecision,
    reqId: string
  ): void;
  onRewindThread?: (threadId: string, messageId: string) => Promise<void>;
  onDropThread?: (
    targetThreadId: string,
    droppedThreadId: string,
    position: 'before' | 'replace' | 'after'
  ) => void;
  onDropThreadOnLeaf?: (
    targetLeafId: string,
    droppedThreadId: string,
    zone: ThreadSplitDropZone
  ) => void;
  embedded?: boolean;
}

export interface GridCellRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function computeThreadGridRects(
  width: number,
  height: number,
  count: number,
  gap = 8
): GridCellRect[] {
  if (count <= 1 || width <= 0 || height <= 0) {
    return [{ left: 0, top: 0, width: Math.max(0, width), height: Math.max(0, height) }];
  }
  if (count === 2) {
    const colWidth = Math.max(0, Math.floor((width - gap) / 2));
    return [
      { left: 0, top: 0, width: colWidth, height },
      { left: colWidth + gap, top: 0, width: Math.max(0, width - colWidth - gap), height },
    ];
  }
  if (count === 3) {
    const colWidth = Math.max(0, Math.floor((width - 2 * gap) / 3));
    return [
      { left: 0, top: 0, width: colWidth, height },
      { left: colWidth + gap, top: 0, width: colWidth, height },
      { left: (colWidth + gap) * 2, top: 0, width: Math.max(0, width - 2 * (colWidth + gap)), height },
    ];
  }
  if (count === 4) {
    const colWidth = Math.max(0, Math.floor((width - gap) / 2));
    const rowHeight = Math.max(0, Math.floor((height - gap) / 2));
    return [
      { left: 0, top: 0, width: colWidth, height: rowHeight },
      { left: colWidth + gap, top: 0, width: Math.max(0, width - colWidth - gap), height: rowHeight },
      { left: 0, top: rowHeight + gap, width: colWidth, height: Math.max(0, height - rowHeight - gap) },
      { left: colWidth + gap, top: rowHeight + gap, width: Math.max(0, width - colWidth - gap), height: Math.max(0, height - rowHeight - gap) },
    ];
  }
  if (count === 5) {
    const rowHeight = Math.max(0, Math.floor((height - gap) / 2));
    const topColWidth = Math.max(0, Math.floor((width - gap) / 2));
    const bottomColWidth = Math.max(0, Math.floor((width - 2 * gap) / 3));
    return [
      { left: 0, top: 0, width: topColWidth, height: rowHeight },
      { left: topColWidth + gap, top: 0, width: Math.max(0, width - topColWidth - gap), height: rowHeight },
      { left: 0, top: rowHeight + gap, width: bottomColWidth, height: Math.max(0, height - rowHeight - gap) },
      { left: bottomColWidth + gap, top: rowHeight + gap, width: bottomColWidth, height: Math.max(0, height - rowHeight - gap) },
      { left: (bottomColWidth + gap) * 2, top: rowHeight + gap, width: Math.max(0, width - 2 * (bottomColWidth + gap)), height: Math.max(0, height - rowHeight - gap) },
    ];
  }
  // 6 cells (3 top, 3 bottom)
  const rowHeight = Math.max(0, Math.floor((height - gap) / 2));
  const colWidth = Math.max(0, Math.floor((width - 2 * gap) / 3));
  return [
    { left: 0, top: 0, width: colWidth, height: rowHeight },
    { left: colWidth + gap, top: 0, width: colWidth, height: rowHeight },
    { left: (colWidth + gap) * 2, top: 0, width: Math.max(0, width - 2 * (colWidth + gap)), height: rowHeight },
    { left: 0, top: rowHeight + gap, width: colWidth, height: Math.max(0, height - rowHeight - gap) },
    { left: colWidth + gap, top: rowHeight + gap, width: colWidth, height: Math.max(0, height - rowHeight - gap) },
    { left: (colWidth + gap) * 2, top: rowHeight + gap, width: Math.max(0, width - 2 * (colWidth + gap)), height: Math.max(0, height - rowHeight - gap) },
  ];
}

function isThreadDragEvent(e: React.DragEvent): boolean {
  const types = Array.from(e.dataTransfer?.types ?? []);
  if (types.includes('application/x-kite-thread')) return true;
  if (types.includes('Files')) return false;
  return types.length === 0;
}

function dropZoneLabelKey(zone: ThreadSplitDropZone): ChatComposerToolsKey {
  switch (zone) {
    case 'left':
      return 'splitLeft';
    case 'right':
      return 'splitRight';
    case 'top':
      return 'splitUp';
    case 'bottom':
      return 'splitDown';
    default:
      return 'replacePane';
  }
}

function nodeContainsLeaf(node: ThreadSplitNode, leafId: string | null): boolean {
  if (!leafId) return false;
  return Boolean(findLeafById(node, leafId));
}

function getTopLeftLeafId(root: ThreadSplitNode | null | undefined): string | null {
  let node = root;
  while (node && node.type === 'split') {
    node = node.children[0] ?? null;
  }
  return node?.id ?? null;
}

interface ThreadGridCellMotionProps {
  threadId: string;
  className: string;
  style: React.CSSProperties;
  reducedMotion: boolean;
  onDragOver?: React.DragEventHandler<HTMLDivElement>;
  onDragLeave?: React.DragEventHandler<HTMLDivElement>;
  onDrop?: React.DragEventHandler<HTMLDivElement>;
  children: React.ReactNode;
}

const ThreadGridCellMotion: React.FC<ThreadGridCellMotionProps> = ({
  threadId,
  className,
  style,
  reducedMotion,
  onDragOver,
  onDragLeave,
  onDrop,
  children,
}) => {
  const isPresent = useIsPresent();
  const cellRef = React.useRef<HTMLDivElement>(null);

  React.useLayoutEffect(() => {
    const node = cellRef.current as (HTMLDivElement & { inert?: boolean }) | null;
    if (node) {
      node.inert = !isPresent;
    }
  }, [isPresent]);

  return (
    <motion.div
      ref={cellRef}
      className={className}
      data-thread-grid-cell={threadId}
      data-motion-present={isPresent ? 'true' : 'false'}
      aria-hidden={!isPresent || undefined}
      style={{
        ...style,
        zIndex: isPresent ? 1 : 0,
        pointerEvents: isPresent ? undefined : 'none',
      }}
      initial={{ opacity: 0 }}
      animate={{
        opacity: 1,
        transition: reducedMotion ? tweens.instant : tweens.fade,
      }}
      exit={{
        opacity: 0,
        transition: reducedMotion ? tweens.instant : tweens.swap,
      }}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {children}
    </motion.div>
  );
};

const EMPTY_ATTACHMENTS: ChatAttachment[] = [];
const EMPTY_DYNAMIC_MODELS: ModelOption[] = [];
const EMPTY_DYNAMIC_AGENTS: OrchestratorSelection[] = [];

interface CachedLeafPaneCallbacks {
  onFocus: () => void;
  onSplit: (axis: ThreadSplitAxis) => void;
  onSwapPane: () => void;
  onToggleMaximize: () => void;
  onClosePane: () => void;
  onSaveRename: () => void;
  onChangePrompt: (val: string) => void;
  onSend: (overridePrompt?: string, planAction?: PlanActionPayload) => Promise<boolean | void> | void;
  onQueuePrompt: (text: string, attachments?: ChatAttachment[]) => void;
  onUpdateQueuedRuns: (nextQueue: QueuedRunItem[], removedAttachments?: ChatAttachment[]) => void;
  onSendNowQueuedRun: (rowId: string) => void;
  onSteerPrompt: (text: string, attachments?: ChatAttachment[]) => void | Promise<boolean | void>;
  onSetAttachments: (items: ChatAttachment[]) => void;
  onStop: () => void;
  onPickAttachments: (kind?: 'files' | 'folder') => void;
  onStageFiles: (files: File[]) => void;
  onStagePaths: (paths: string[]) => void;
  onRemoveAttachment: (resId: string) => void;
  onDropdownToggle: (type: 'provider' | 'model' | 'mode') => void;
  onUpdateConfig: (patch: Parameters<ThreadGridProps['onUpdateConfig']>[1]) => void;
  onApprovalDecision: (decision: ApprovalDecision, requestId: string) => void;
  onChildApprovalDecision: (childThreadId: string, decision: ApprovalDecision, requestId: string) => void;
  onRewindThread?: (messageId: string) => Promise<void>;
  onLoadEarlierItems?: () => void | Promise<void>;
  onEnsureFullHydrated?: () => void | Promise<void>;
}

const ThreadGridInner: React.FC<ThreadGridProps> = ({
  gridThreadIds,
  focusedThreadId,
  splitTree,
  focusedLeafId,
  maximizedLeafId = null,
  threadsMap,
  isRunning,
  attachmentsMap,
  promptMap,
  workspaceId,
  workspaceName,
  workspaces,
  agents = [],
  agentName,
  engineLabel,
  liveRunsCount,
  dynamicModelsMap,
  orchestratorConfig = null,
  catalogStateMap,
  dynamicAgentsMap,
  ensureDynamicAgents,
  ensureDynamicModels,
  sessionProjections,
  driverDeclarations,
  isRefreshingModels,
  onRefreshModels,
  activeDropdown,
  editingTitleId,
  titleInput,
  showHistoryPopover,
  knownThreadsList,
  embedded = false,
  onFocusThread,
  onClosePane,
  onFocusLeaf,
  onSplitLeaf,
  onCloseLeaf,
  onAssignThreadToLeaf,
  onCreateNewThreadInLeaf,
  onResizeSplit,
  onCommitSplitLayout,
  onEqualizePanes,
  onSwapPane,
  onToggleMaximizePane,
  onToggleHistory,
  onNewThread,
  onSelectHistoryThread,
  onLoadEarlierItems,
  onEnsureFullHydrated,
  onPinThread,
  onArchiveThread,
  onStartRename,
  onSaveRename,
  onChangeTitleInput,
  onCancelRename,
  onRegenerateTitle,
  regeneratingThreadIds,
  recentlyUpdatedTitleIds,
  onChangePrompt,
  onSend,
  onEnsurePersistedThread,
  onQueuePrompt,
  onUpdateQueuedRuns,
  onSendNowQueuedRun,
  onSteerPrompt,
  onSetAttachments,
  onStop,
  onPickAttachments,
  onStageFiles,
  onStagePaths,
  onRemoveAttachment,
  onDropdownToggle,
  onUpdateConfig,
  onApprovalDecision,
  onRewindThread,
  onDropThread,
  onDropThreadOnLeaf,
}) => {
  const { t } = useMessages(chatComposerToolsMessages);
  const effectiveTree = React.useMemo(
    () => splitTree ?? buildTreeFromThreadIds(gridThreadIds),
    [splitTree, gridThreadIds]
  );
  const leaves = React.useMemo(() => getAllThreadLeaves(effectiveTree), [effectiveTree]);
  const openThreadIds = React.useMemo(
    () => getThreadIdsInTree(effectiveTree),
    [effectiveTree]
  );
  const effectiveFocusedLeafId = React.useMemo(() => {
    if (!effectiveTree) return null;
    if (focusedLeafId && findLeafById(effectiveTree, focusedLeafId)) {
      return focusedLeafId;
    }
    if (focusedThreadId) {
      const match = findLeafByThreadId(effectiveTree, focusedThreadId);
      if (match) return match.id;
    }
    return leaves[0]?.id ?? null;
  }, [effectiveTree, focusedLeafId, focusedThreadId, leaves]);

  const activeMaximizedLeafId =
    maximizedLeafId && leaves.length > 1 && findLeafById(effectiveTree, maximizedLeafId)
      ? maximizedLeafId
      : null;

  const isMulti = leaves.length > 1;
  const rightDockToggleLeafId = activeMaximizedLeafId ?? getRightmostTopLeafId(effectiveTree);
  const topLeftLeafId = activeMaximizedLeafId ?? getTopLeftLeafId(effectiveTree);
  const canSplit = !embedded && leaves.length < MAX_THREAD_SPLIT_PANES;
  const contextReduceMotion = useReduceMotion();
  const reducedMotion = contextReduceMotion || prefersReducedMotion();
  const effectiveTreeRef = React.useRef(effectiveTree);
  effectiveTreeRef.current = effectiveTree;

  const [activeDividerKey, setActiveDividerKey] = React.useState<string | null>(null);
  const [dropTarget, setDropTarget] = React.useState<{
    leafId: string;
    zone: ThreadSplitDropZone;
  } | null>(null);

  React.useEffect(() => {
    if (!isMulti) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'w') {
        const activeEl = document.activeElement as HTMLElement | null;
        const activeTag = activeEl?.tagName?.toLowerCase();
        const insidePicker = Boolean(activeEl?.closest('.thread-split-picker'));
        if ((activeTag === 'input' || activeTag === 'textarea') && !insidePicker) return;
        e.preventDefault();
        e.stopPropagation();
        const targetLeafId = effectiveFocusedLeafId ?? leaves[0]?.id;
        if (targetLeafId) {
          if (onCloseLeaf) {
            onCloseLeaf(targetLeafId);
          } else {
            onClosePane(focusedThreadId || gridThreadIds[0]);
          }
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    isMulti,
    effectiveFocusedLeafId,
    leaves,
    focusedThreadId,
    gridThreadIds,
    onCloseLeaf,
    onClosePane,
  ]);

  const handleDragOverLeaf = (e: React.DragEvent, leafId: string) => {
    if (!isThreadDragEvent(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    const rect = e.currentTarget.getBoundingClientRect();
    const zone = resolveDropZone(e.clientX, e.clientY, rect);
    setDropTarget((prev) =>
      prev?.leafId === leafId && prev?.zone === zone ? prev : { leafId, zone }
    );
  };

  const handleDragLeaveLeaf = (e: React.DragEvent, leafId: string) => {
    const related = e.relatedTarget as Node | null;
    if (related && e.currentTarget.contains(related)) return;
    setDropTarget((prev) => (prev?.leafId === leafId ? null : prev));
  };

  const handleDropLeaf = (e: React.DragEvent, targetLeaf: ThreadSplitLeaf) => {
    if (!isThreadDragEvent(e)) return;
    e.preventDefault();
    const droppedId =
      e.dataTransfer.getData('application/x-kite-thread') ||
      e.dataTransfer.getData('text/plain');
    const rect = e.currentTarget.getBoundingClientRect();
    const zone =
      dropTarget?.leafId === targetLeaf.id
        ? dropTarget.zone
        : resolveDropZone(e.clientX, e.clientY, rect);
    setDropTarget(null);
    if (!droppedId) return;

    if (onDropThreadOnLeaf) {
      onDropThreadOnLeaf(targetLeaf.id, droppedId, zone);
      return;
    }
    if (onDropThread && targetLeaf.threadId) {
      const legacyPos: 'before' | 'replace' | 'after' =
        zone === 'left' || zone === 'top'
          ? 'before'
          : zone === 'right' || zone === 'bottom'
          ? 'after'
          : 'replace';
      onDropThread(targetLeaf.threadId, droppedId, legacyPos);
    }
  };

  const handleDividerPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    splitId: string,
    dividerIndex: number,
    axis: ThreadSplitAxis
  ) => {
    if (!onResizeSplit) return;
    e.preventDefault();
    e.stopPropagation();
    const baselineTree = effectiveTreeRef.current;
    if (!baselineTree) return;

    const isVertical = axis === 'vertical';
    const startPos = isVertical ? e.clientX : e.clientY;
    const parentElem = e.currentTarget.parentElement as HTMLElement | null;
    const totalSize = isVertical
      ? parentElem?.clientWidth || 1000
      : parentElem?.clientHeight || 700;
    const dividerKey = `${splitId}:${dividerIndex}`;
    setActiveDividerKey(dividerKey);

    let rafId: number | null = null;
    let latestDeltaRatio = 0;

    const commitFrame = () => {
      rafId = null;
      onResizeSplit(splitId, dividerIndex, latestDeltaRatio, baselineTree);
    };

    const handlePointerMove = (moveEvent: PointerEvent) => {
      const currentPos = isVertical ? moveEvent.clientX : moveEvent.clientY;
      latestDeltaRatio = (currentPos - startPos) / (totalSize || 1);
      if (rafId === null) {
        rafId = window.requestAnimationFrame(commitFrame);
      }
    };

    const handlePointerUp = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        commitFrame();
      }
      setActiveDividerKey(null);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      onCommitSplitLayout?.();
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
  };

  const latestCallbacks = {
    onFocusLeaf, onFocusThread, onSplitLeaf, onCloseLeaf, onClosePane,
    onSwapPane, onToggleMaximizePane, onSaveRename, onChangePrompt, onSend,
    onQueuePrompt, onUpdateQueuedRuns, onSendNowQueuedRun, onSteerPrompt,
    onSetAttachments, onStop, onPickAttachments, onStageFiles, onStagePaths,
    onRemoveAttachment, onDropdownToggle, onUpdateConfig, onApprovalDecision,
    onRewindThread, onLoadEarlierItems, onEnsureFullHydrated,
  };
  const latestCallbacksRef = React.useRef(latestCallbacks);
  latestCallbacksRef.current = latestCallbacks;

  const leafPaneCallbacksRef = React.useRef<Map<string, CachedLeafPaneCallbacks>>(new Map());
  React.useEffect(() => {
    const activeKeys = new Set<string>();
    for (const leaf of leaves) {
      if (leaf.threadId) activeKeys.add(`${leaf.id}:${leaf.threadId}`);
    }
    for (const key of leafPaneCallbacksRef.current.keys()) {
      if (!activeKeys.has(key)) {
        leafPaneCallbacksRef.current.delete(key);
      }
    }
  }, [leaves]);

  const getLeafPaneCallbacks = (leafId: string, tid: string): CachedLeafPaneCallbacks => {
    const cacheKey = `${leafId}:${tid}`;
    const existing = leafPaneCallbacksRef.current.get(cacheKey);
    if (existing) return existing;
    const created: CachedLeafPaneCallbacks = {
      onFocus: () => {
        const c = latestCallbacksRef.current;
        if (c.onFocusLeaf) c.onFocusLeaf(leafId);
        else c.onFocusThread(tid);
      },
      onSplit: (axis) => latestCallbacksRef.current.onSplitLeaf?.(leafId, axis, null),
      onSwapPane: () => latestCallbacksRef.current.onSwapPane?.(leafId, 1),
      onToggleMaximize: () => latestCallbacksRef.current.onToggleMaximizePane?.(leafId),
      onClosePane: () => {
        const c = latestCallbacksRef.current;
        if (c.onCloseLeaf) c.onCloseLeaf(leafId);
        else c.onClosePane(tid);
      },
      onSaveRename: () => latestCallbacksRef.current.onSaveRename(tid),
      onChangePrompt: (val) => latestCallbacksRef.current.onChangePrompt(tid, val),
      onSend: (overridePrompt, planAction) =>
        latestCallbacksRef.current.onSend(tid, overridePrompt, planAction),
      onQueuePrompt: (text, atts) => latestCallbacksRef.current.onQueuePrompt?.(tid, text, atts),
      onUpdateQueuedRuns: (nextQueue, removedAtts) =>
        latestCallbacksRef.current.onUpdateQueuedRuns?.(tid, nextQueue, removedAtts),
      onSendNowQueuedRun: (rowId) => latestCallbacksRef.current.onSendNowQueuedRun?.(tid, rowId),
      onSteerPrompt: (text, atts) =>
        latestCallbacksRef.current.onSteerPrompt
          ? latestCallbacksRef.current.onSteerPrompt(tid, text, atts)
          : Promise.resolve(false),
      onSetAttachments: (items) => latestCallbacksRef.current.onSetAttachments?.(tid, items),
      onStop: () => latestCallbacksRef.current.onStop(tid),
      onPickAttachments: (kind) => latestCallbacksRef.current.onPickAttachments(tid, kind),
      onStageFiles: (files) => latestCallbacksRef.current.onStageFiles(tid, files),
      onStagePaths: (paths) => latestCallbacksRef.current.onStagePaths(tid, paths),
      onRemoveAttachment: (resId) => latestCallbacksRef.current.onRemoveAttachment(tid, resId),
      onDropdownToggle: (type) => latestCallbacksRef.current.onDropdownToggle(tid, type),
      onUpdateConfig: (patch) => latestCallbacksRef.current.onUpdateConfig(tid, patch),
      onApprovalDecision: (decision, reqId) =>
        latestCallbacksRef.current.onApprovalDecision(tid, decision, reqId),
      onChildApprovalDecision: (childTid, decision, reqId) =>
        latestCallbacksRef.current.onApprovalDecision(childTid, decision, reqId),
      onRewindThread: latestCallbacksRef.current.onRewindThread
        ? (messageId) => latestCallbacksRef.current.onRewindThread!(tid, messageId)
        : undefined,
      onLoadEarlierItems: latestCallbacksRef.current.onLoadEarlierItems
        ? () => latestCallbacksRef.current.onLoadEarlierItems!(tid)
        : undefined,
      onEnsureFullHydrated: latestCallbacksRef.current.onEnsureFullHydrated
        ? () => latestCallbacksRef.current.onEnsureFullHydrated!(tid)
        : undefined,
    };
    leafPaneCallbacksRef.current.set(cacheKey, created);
    return created;
  };

  const focusLeafOrThread = (leaf: ThreadSplitLeaf) => {
    if (onFocusLeaf) {
      onFocusLeaf(leaf.id);
    } else if (leaf.threadId) {
      onFocusThread(leaf.threadId);
    }
  };

  const closeLeafOrThread = (leaf: ThreadSplitLeaf) => {
    if (onCloseLeaf) {
      onCloseLeaf(leaf.id);
    } else if (leaf.threadId) {
      onClosePane(leaf.threadId);
    }
  };

  const renderLeafBody = (leaf: ThreadSplitLeaf) => {
    const isFocused = effectiveFocusedLeafId === leaf.id;
    const isLeafMaximized = activeMaximizedLeafId === leaf.id;
    const tid = leaf.threadId;

    if (!tid) {
      return (
        <ThreadSplitPickerPane
          leafId={leaf.id}
          knownThreadsList={knownThreadsList}
          openThreadIds={openThreadIds}
          workspaces={workspaces}
          isFocused={isFocused}
          onFocus={() => focusLeafOrThread(leaf)}
          onSelectThread={(selectedTid) => onAssignThreadToLeaf?.(leaf.id, selectedTid)}
          onCreateNewThread={() => onCreateNewThreadInLeaf?.(leaf.id)}
          onClose={() => closeLeafOrThread(leaf)}
        />
      );
    }

    const thread = threadsMap[tid];
    if (!thread) {
      return (
        <div className="thread-split-picker" onClick={() => focusLeafOrThread(leaf)}>
          <div className="thread-split-picker__body thread-split-picker__body--loading">
            <SpinnerIcon size={24} />
          </div>
        </div>
      );
    }

    const running = Boolean(isRunning[tid]) || thread.status === 'running';
    const attachments = attachmentsMap[tid] || EMPTY_ATTACHMENTS;
    const prompt = promptMap[tid] || '';
    const paneCb = getLeafPaneCallbacks(leaf.id, tid);

    return (
      <SingleThreadPane
        thread={thread}
        workspaceId={workspaceId}
        workspaceName={workspaceName}
        workspaces={workspaces}
        agents={agents}
        agentName={agentName}
        engineLabel={engineLabel}
        isFocused={isFocused}
        isMulti={isMulti}
        showRightDockToggle={!isMulti || leaf.id === rightDockToggleLeafId}
        isTopLeftPane={!isMulti || leaf.id === topLeftLeafId}
        canSplit={canSplit}
        isMaximized={isLeafMaximized}
        embedded={embedded}
        running={running}
        prompt={prompt}
        attachments={attachments}
        liveRunsCount={liveRunsCount}
        dynamicModels={dynamicModelsMap[thread.provider] || EMPTY_DYNAMIC_MODELS}
        orchestratorConfig={thread.provider === 'antigravity' ? orchestratorConfig : null}
        catalogState={(() => {
          const state = catalogStateMap?.[thread.provider];
          return state && state !== 'ready' ? state : null;
        })()}
        dynamicAgents={dynamicAgentsMap?.[thread.provider] || EMPTY_DYNAMIC_AGENTS}
        ensureDynamicAgents={ensureDynamicAgents}
        ensureDynamicModels={ensureDynamicModels}
        driverDeclaration={driverDeclarations?.[tid] ?? null}
        session={sessionProjections?.[tid] ?? null}
        isRefreshingModels={isRefreshingModels}
        onRefreshModels={onRefreshModels}
        activeDropdown={activeDropdown}
        editingTitleId={editingTitleId}
        titleInput={titleInput}
        showHistoryPopover={showHistoryPopover}
        knownThreadsList={knownThreadsList}
        onFocus={paneCb.onFocus}
        onSplit={onSplitLeaf ? paneCb.onSplit : undefined}
        onSwapPane={onSwapPane && isMulti ? paneCb.onSwapPane : undefined}
        onEqualizePanes={onEqualizePanes && isMulti ? onEqualizePanes : undefined}
        onToggleMaximize={onToggleMaximizePane && isMulti ? paneCb.onToggleMaximize : undefined}
        onClosePane={paneCb.onClosePane}
        onToggleHistory={onToggleHistory}
        onNewThread={onNewThread}
        onSelectHistoryThread={onSelectHistoryThread}
        onPinThread={onPinThread}
        onArchiveThread={onArchiveThread}
        onStartRename={onStartRename}
        onSaveRename={paneCb.onSaveRename}
        onChangeTitleInput={onChangeTitleInput}
        onCancelRename={onCancelRename}
        onRegenerateTitle={onRegenerateTitle}
        regeneratingTitle={Boolean(regeneratingThreadIds?.has(tid))}
        titleRecentlyUpdated={Boolean(recentlyUpdatedTitleIds?.has(tid))}
        onChangePrompt={paneCb.onChangePrompt}
        onSend={paneCb.onSend}
        onEnsurePersistedThread={onEnsurePersistedThread}
        onQueuePrompt={onQueuePrompt ? paneCb.onQueuePrompt : undefined}
        onUpdateQueuedRuns={onUpdateQueuedRuns ? paneCb.onUpdateQueuedRuns : undefined}
        onSendNowQueuedRun={onSendNowQueuedRun ? paneCb.onSendNowQueuedRun : undefined}
        onSteerPrompt={onSteerPrompt ? paneCb.onSteerPrompt : undefined}
        onSetAttachments={onSetAttachments ? paneCb.onSetAttachments : undefined}
        onStop={paneCb.onStop}
        onStopThread={onStop}
        onPickAttachments={paneCb.onPickAttachments}
        onStageFiles={paneCb.onStageFiles}
        onStagePaths={paneCb.onStagePaths}
        onRemoveAttachment={paneCb.onRemoveAttachment}
        onDropdownToggle={paneCb.onDropdownToggle}
        onUpdateConfig={paneCb.onUpdateConfig}
        onApprovalDecision={paneCb.onApprovalDecision}
        onChildApprovalDecision={paneCb.onChildApprovalDecision}
        onRewindThread={paneCb.onRewindThread}
        onLoadEarlierItems={onLoadEarlierItems ? paneCb.onLoadEarlierItems : undefined}
        onEnsureFullHydrated={onEnsureFullHydrated ? paneCb.onEnsureFullHydrated : undefined}
      />
    );
  };

  const renderDropOverlay = (leaf: ThreadSplitLeaf) => {
    if (!dropTarget || dropTarget.leafId !== leaf.id) return null;
    return (
      <div className={`thread-split-drop thread-split-drop--${dropTarget.zone}`}>
        <span className="thread-split-drop__label">{t(dropZoneLabelKey(dropTarget.zone))}</span>
      </div>
    );
  };

  const renderSplitNode = (node: ThreadSplitNode): React.ReactNode => {
    if (node.type === 'leaf') {
      const isFocused = effectiveFocusedLeafId === node.id;
      const isHiddenByMax = Boolean(
        activeMaximizedLeafId && activeMaximizedLeafId !== node.id
      );
      return (
        <div
          key={node.id}
          className={`thread-split-leaf${
            isFocused ? ' thread-split-leaf--focused' : ''
          }${isHiddenByMax ? ' thread-split-leaf--hidden-by-maximize' : ''}`}
          data-thread-leaf-id={node.id}
          data-thread-grid-cell={node.threadId ?? `picker-${node.id}`}
          onDragOver={(e) => handleDragOverLeaf(e, node.id)}
          onDragLeave={(e) => handleDragLeaveLeaf(e, node.id)}
          onDrop={(e) => handleDropLeaf(e, node)}
        >
          {renderDropOverlay(node)}
          {renderLeafBody(node)}
        </div>
      );
    }

    const isVertical = node.axis === 'vertical';
    const maxChildIndex = activeMaximizedLeafId
      ? node.children.findIndex((child) => nodeContainsLeaf(child, activeMaximizedLeafId))
      : -1;
    const isFilteringForMax = maxChildIndex !== -1;

    const gutter = '1px';
    const gridTemplate = isFilteringForMax
      ? '1fr'
      : node.ratios
          .map((ratio, index) => {
            const share = `${Math.max(ratio, 0.12)}fr`;
            return index < node.ratios.length - 1 ? `${share} ${gutter}` : share;
          })
          .join(' ');

    return (
      <div
        key={node.id}
        className={`thread-split-tree thread-split-tree--${node.axis}`}
        data-split-id={node.id}
        style={{
          display: 'grid',
          gridTemplateColumns: isVertical ? gridTemplate : '1fr',
          gridTemplateRows: isVertical ? '1fr' : gridTemplate,
        }}
      >
        {node.children.map((child, idx) => {
          const hideBranchChild = isFilteringForMax && idx !== maxChildIndex;
          const dividerKey = `${node.id}:${idx}`;
          const isDividerActive = activeDividerKey === dividerKey;
          const ratioPercent = Math.round((node.ratios[idx] ?? 0.5) * 100);
          return (
            <React.Fragment key={child.id}>
              <div
                className={`thread-split-tree__child${
                  hideBranchChild ? ' thread-split-leaf--hidden-by-maximize' : ''
                }`}
              >
                {renderSplitNode(child)}
              </div>
              {!isFilteringForMax && idx < node.children.length - 1 && (
                <div
                  role="separator"
                  tabIndex={0}
                  data-testid="thread-split-divider"
                  aria-orientation={isVertical ? 'vertical' : 'horizontal'}
                  aria-label={
                    isVertical ? t('resizeLeftRightPanes') : t('resizeTopBottomPanes')
                  }
                  aria-valuemin={20}
                  aria-valuemax={80}
                  aria-valuenow={ratioPercent}
                  className={`thread-split-divider thread-split-divider--${node.axis}${
                    isDividerActive ? ' thread-split-divider--active' : ''
                  }`}
                  onPointerDown={(e) => handleDividerPointerDown(e, node.id, idx, node.axis)}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    onEqualizePanes?.();
                  }}
                  onKeyDown={(e) => {
                    if (!onResizeSplit) return;
                    const decKey = isVertical ? 'ArrowLeft' : 'ArrowUp';
                    const incKey = isVertical ? 'ArrowRight' : 'ArrowDown';
                    if (e.key === decKey) {
                      e.preventDefault();
                      onResizeSplit(node.id, idx, -0.05);
                      onCommitSplitLayout?.();
                    } else if (e.key === incKey) {
                      e.preventDefault();
                      onResizeSplit(node.id, idx, 0.05);
                      onCommitSplitLayout?.();
                    }
                  }}
                />
              )}
            </React.Fragment>
          );
        })}
      </div>
    );
  };

  const singleLeaf =
    leaves.length === 1 && leaves[0]?.threadId ? leaves[0] : null;

  return (
    <div
      className={`thread-grid ${isMulti ? 'thread-grid--multi' : ''}`}
      data-thread-count={openThreadIds.length}
      data-pane-count={leaves.length}
      style={{ flex: 1, minHeight: 0, position: 'relative', width: '100%', height: '100%' }}
    >
      <div
        className="thread-grid__canvas"
        style={{ width: '100%', height: '100%', position: 'relative' }}
      >
        {singleLeaf ? (
          <AnimatePresence initial={false}>
            <ThreadGridCellMotion
              key={singleLeaf.id}
              threadId={singleLeaf.threadId!}
              className="thread-grid__cell thread-grid__cell--focused"
              reducedMotion={reducedMotion}
              style={{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
              }}
              onDragOver={(e) => handleDragOverLeaf(e, singleLeaf.id)}
              onDragLeave={(e) => handleDragLeaveLeaf(e, singleLeaf.id)}
              onDrop={(e) => handleDropLeaf(e, singleLeaf)}
            >
              <div className="thread-split-leaf thread-split-leaf--focused">
                {renderDropOverlay(singleLeaf)}
                {renderLeafBody(singleLeaf)}
              </div>
            </ThreadGridCellMotion>
          </AnimatePresence>
        ) : effectiveTree ? (
          renderSplitNode(effectiveTree)
        ) : null}
      </div>
    </div>
  );
};

export const ThreadGrid = React.memo(ThreadGridInner);
ThreadGrid.displayName = 'ThreadGrid';
