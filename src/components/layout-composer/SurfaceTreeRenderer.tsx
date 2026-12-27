import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  LayoutSurfaceTreeNode,
  LayoutSurfaceTreeStackNode,
  LayoutSurfaceTreeSurfaceNode,
  SurfacePaneHeaderSpec,
} from '../../lib/templates/surfaceTreeTypes';
import { setLayoutSurfaceNodeSize } from '../../lib/templates/layoutPreferences';
import { useExtensionSharedState } from '../../lib/extensions/extensionSharedBus';
import { resolveSurfaceNode, type SurfaceRenderContext } from '../../lib/surfaces/surfaceRegistry';
import './surface-tree.css';

export interface SurfaceTreeRendererProps {
  activeLayoutId: string;
  tree: LayoutSurfaceTreeNode;
  surfaceNodeSizes?: Record<string, number>;
  renderContext: SurfaceRenderContext;
  onDragStateChange?: (dragging: boolean) => void;
}

interface LiveResizeState {
  nodeId: string;
  px: number;
  axis: 'row' | 'column';
}

function containsSurfaceTarget(node: LayoutSurfaceTreeNode, target: string): boolean {
  if (node.kind === 'surface') {
    return node.surface === target;
  }
  return node.children.some((child) => containsSurfaceTarget(child, target));
}

function isNodeVisible(node: LayoutSurfaceTreeNode): boolean {
  if (!node.hidden) return true;
  // Never hide a subtree containing the live workspace slot.
  return containsSurfaceTarget(node, 'workspace');
}

function isResizableNode(node: LayoutSurfaceTreeNode | undefined): boolean {
  return Boolean(node && 'resizable' in node && node.resizable);
}

function getNodeLabel(node: LayoutSurfaceTreeNode): string {
  if (node.kind === 'surface') {
    return node.title?.trim() || node.surface;
  }
  return node.id;
}

function computeNodeStyle(
  node: LayoutSurfaceTreeNode,
  parentAxis: 'row' | 'column' | null,
  surfaceNodeSizes: Record<string, number> | undefined,
  liveResize: LiveResizeState | null
): React.CSSProperties {
  const style: React.CSSProperties = {};
  const overridePx =
    liveResize?.nodeId === node.id ? liveResize.px : surfaceNodeSizes?.[node.id];

  if (parentAxis === 'row') {
    if (overridePx !== undefined) {
      style.flex = '0 0 auto';
      style.width = `${overridePx}px`;
    } else if (node.size?.px !== undefined) {
      style.flex = '0 0 auto';
      style.width = `${node.size.px}px`;
    } else {
      style.flex = `${node.size?.weight ?? 1} 1 0%`;
    }
    if (node.minPx !== undefined) style.minWidth = `${node.minPx}px`;
    if (node.maxPx !== undefined) style.maxWidth = `${node.maxPx}px`;
  } else if (parentAxis === 'column') {
    if (overridePx !== undefined) {
      style.flex = '0 0 auto';
      style.height = `${overridePx}px`;
    } else if (node.size?.px !== undefined) {
      style.flex = '0 0 auto';
      style.height = `${node.size.px}px`;
    } else {
      style.flex = `${node.size?.weight ?? 1} 1 0%`;
    }
    if (node.minPx !== undefined) style.minHeight = `${node.minPx}px`;
    if (node.maxPx !== undefined) style.maxHeight = `${node.maxPx}px`;
  } else {
    style.flex = '1 1 0%';
  }

  if (node.kind === 'row' || node.kind === 'column') {
    if (node.gapPx !== undefined) style.gap = `${node.gapPx}px`;
    if (node.paddingPx !== undefined) style.padding = `${node.paddingPx}px`;
  }

  return style;
}

const SurfacePaneHeader: React.FC<{
  node: LayoutSurfaceTreeSurfaceNode;
  paneHeader: SurfacePaneHeaderSpec;
  renderContext: SurfaceRenderContext;
}> = ({ node, paneHeader, renderContext }) => {
  const ctxPct = renderContext.modRuntimeData?.contextOccupancyPct;
  const activeThread = useMemo(
    () => renderContext.threads.find((t) => t.id === renderContext.selectedThreadId) ?? null,
    [renderContext.threads, renderContext.selectedThreadId]
  );
  const subagentCount =
    activeThread?.liveSubagentCount ?? renderContext.modRuntimeData?.agentsRunningCount ?? 0;

  return (
    <div
      className={`st-pane-header${paneHeader.revealOnHover ? ' st-pane-header--hover-reveal' : ''}`}
      data-testid={`surface-pane-header-${node.id}`}
    >
      <span className="st-pane-header__title">{node.title?.trim() || node.surface}</span>
      <div className="st-pane-header__meta">
        {paneHeader.showContextPct && typeof ctxPct === 'number' && (
          <span className="st-pane-header__metric" data-testid={`surface-ctx-pct-${node.id}`}>
            ctx {Math.round(ctxPct)}%
          </span>
        )}
        {paneHeader.showSubagentCount && (
          <span className="st-pane-header__metric" data-testid={`surface-subagent-count-${node.id}`}>
            {subagentCount} {subagentCount === 1 ? 'agent' : 'agents'}
          </span>
        )}
      </div>
    </div>
  );
};

const SurfaceStackNode: React.FC<{
  activeLayoutId: string;
  node: LayoutSurfaceTreeStackNode;
  style: React.CSSProperties;
  hideTabs?: boolean;
  renderChild: (child: LayoutSurfaceTreeNode, parentAxis: 'row' | 'column' | null) => React.ReactNode;
}> = ({ activeLayoutId, node, style, hideTabs = false, renderChild }) => {
  const visibleChildren = useMemo(() => node.children.filter(isNodeVisible), [node.children]);
  const [localActiveId, setLocalActiveId] = useState<string>(node.activeId);
  useEffect(() => {
    setLocalActiveId(node.activeId);
  }, [activeLayoutId, node.activeId]);
  const sharedKey = node.stateKey ?? `stack.local.${activeLayoutId}.${node.id}`;
  const [sharedActiveId, setSharedActiveId] = useExtensionSharedState<string>(
    sharedKey,
    node.activeId
  );

  const selectedId = node.stateKey ? sharedActiveId : localActiveId;
  const setSelectedId = node.stateKey ? setSharedActiveId : setLocalActiveId;

  const activeChild =
    visibleChildren.find((c) => c.id === selectedId) ?? visibleChildren[0] ?? null;

  if (!activeChild) return null;

  return (
    <div
      className="st-node st-stack"
      data-node-id={node.id}
      data-testid={`surface-stack-${node.id}`}
      style={style}
    >
      {!hideTabs && visibleChildren.length > 1 && (
        <div className="st-stack__tabs" role="tablist" aria-label={`Switch ${node.id} view`}>
          {visibleChildren.map((child) => {
            const isSelected = child.id === activeChild.id;
            return (
              <button
                key={child.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                className="st-stack__tab"
                data-testid={`surface-stack-tab-${child.id}`}
                onClick={() => setSelectedId(child.id)}
              >
                {getNodeLabel(child)}
              </button>
            );
          })}
        </div>
      )}
      <div className="st-stack__panel" role="tabpanel">
        {renderChild(activeChild, null)}
      </div>
    </div>
  );
};

export const SurfaceTreeRenderer: React.FC<SurfaceTreeRendererProps> = ({
  activeLayoutId,
  tree,
  surfaceNodeSizes,
  renderContext,
  onDragStateChange,
}) => {
  const [liveResize, setLiveResize] = useState<LiveResizeState | null>(null);
  const nodeElementsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  const registerNodeRef = useCallback(
    (nodeId: string) => (el: HTMLDivElement | null) => {
      if (el) {
        nodeElementsRef.current.set(nodeId, el);
      } else {
        nodeElementsRef.current.delete(nodeId);
      }
    },
    []
  );

  const startResizeDrag = useCallback(
    (
      axis: 'row' | 'column',
      targetNode: LayoutSurfaceTreeNode,
      direction: 1 | -1,
      event: React.PointerEvent
    ) => {
      event.preventDefault();
      dragCleanupRef.current?.();

      const el = nodeElementsRef.current.get(targetNode.id);
      const rect = el?.getBoundingClientRect();
      const measuredSize = rect ? (axis === 'row' ? rect.width : rect.height) : 0;
      const startSize =
        (measuredSize > 0 ? measuredSize : undefined) ??
        surfaceNodeSizes?.[targetNode.id] ??
        targetNode.size?.px ??
        320;
      const startCoord = axis === 'row' ? event.clientX : event.clientY;
      const minPx = targetNode.minPx ?? 120;
      const maxPx = targetNode.maxPx ?? 1600;

      let latestPx = Math.round(startSize);
      setLiveResize({ nodeId: targetNode.id, px: latestPx, axis });
      onDragStateChange?.(true);

      const onMove = (ev: PointerEvent) => {
        const currentCoord = axis === 'row' ? ev.clientX : ev.clientY;
        const delta = (currentCoord - startCoord) * direction;
        const clamped = Math.min(maxPx, Math.max(minPx, Math.round(startSize + delta)));
        latestPx = clamped;
        setLiveResize({ nodeId: targetNode.id, px: clamped, axis });
      };

      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        dragCleanupRef.current = null;
      };

      const onUp = () => {
        cleanup();
        setLiveResize(null);
        onDragStateChange?.(false);
        setLayoutSurfaceNodeSize(activeLayoutId, targetNode.id, latestPx);
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
      dragCleanupRef.current = cleanup;
    },
    [activeLayoutId, onDragStateChange, surfaceNodeSizes]
  );

  const hasCodeStudioHeader = useMemo(
    () => containsSurfaceTarget(tree, 'band:code-studio-header'),
    [tree]
  );

  const effectiveRenderContext = useMemo<SurfaceRenderContext>(
    () => ({
      ...renderContext,
      isResizing: Boolean(liveResize) || Boolean(renderContext.isResizing),
    }),
    [renderContext, liveResize]
  );

  const renderNode = useCallback(
    (node: LayoutSurfaceTreeNode, parentAxis: 'row' | 'column' | null): React.ReactNode => {
      if (!isNodeVisible(node)) return null;

      const style = computeNodeStyle(node, parentAxis, surfaceNodeSizes, liveResize);

      if (node.kind === 'surface') {
        const isWorkspace = node.surface === 'workspace';
        const reactKey = isWorkspace ? 'live-workspace-slot' : node.id;

        return (
          <div
            key={reactKey}
            ref={registerNodeRef(node.id)}
            className={`st-node st-surface${isWorkspace ? ' st-surface--workspace' : ''}`}
            data-node-id={node.id}
            data-surface={node.surface}
            data-testid={isWorkspace ? 'layout-live-workspace-slot' : `surface-node-${node.id}`}
            style={style}
          >
            {node.paneHeader?.visible && (
              <SurfacePaneHeader
                node={node}
                paneHeader={node.paneHeader}
                renderContext={effectiveRenderContext}
              />
            )}
            <div className="st-surface__body">
              {resolveSurfaceNode(node.surface, effectiveRenderContext, node.props)}
            </div>
          </div>
        );
      }

      if (node.kind === 'stack') {
        const hideTabs =
          hasCodeStudioHeader && node.stateKey === 'code-studio.active-surface';
        return (
          <SurfaceStackNode
            key={node.id}
            activeLayoutId={activeLayoutId}
            hideTabs={hideTabs}
            node={node}
            style={style}
            renderChild={renderNode}
          />
        );
      }

      const visibleChildren = node.children.filter(isNodeVisible);
      const chromeClass = node.chrome ? ` st-chrome--${node.chrome}` : '';

      return (
        <div
          key={node.id}
          ref={registerNodeRef(node.id)}
          className={`st-node st-container st-container--${node.kind}${chromeClass}`}
          data-node-id={node.id}
          data-testid={`surface-container-${node.id}`}
          style={style}
        >
          {visibleChildren.map((child, idx) => {
            const nextChild = visibleChildren[idx + 1];
            const canResizeLeft = isResizableNode(child);
            const canResizeRight = !canResizeLeft && isResizableNode(nextChild);
            const resizeTarget = canResizeLeft ? child : canResizeRight ? nextChild : null;
            const direction: 1 | -1 = canResizeLeft ? 1 : -1;

            return (
              <React.Fragment
                key={
                  child.kind === 'surface' && child.surface === 'workspace'
                    ? 'live-workspace-slot-frag'
                    : child.id
                }
              >
                {renderNode(child, node.kind)}
                {nextChild && resizeTarget && (
                  <div
                    role="separator"
                    tabIndex={0}
                    aria-label={`Resize ${getNodeLabel(resizeTarget)}`}
                    aria-orientation={node.kind === 'row' ? 'vertical' : 'horizontal'}
                    className={`st-gutter st-gutter--${node.kind === 'row' ? 'ew' : 'ns'}`}
                    data-dragging={liveResize?.nodeId === resizeTarget.id ? 'true' : undefined}
                    data-testid={`surface-gutter-${resizeTarget.id}`}
                    onPointerDown={(e) => startResizeDrag(node.kind, resizeTarget, direction, e)}
                    onDoubleClick={() =>
                      setLayoutSurfaceNodeSize(activeLayoutId, resizeTarget.id, null)
                    }
                  />
                )}
              </React.Fragment>
            );
          })}
        </div>
      );
    },
    [
      activeLayoutId,
      effectiveRenderContext,
      hasCodeStudioHeader,
      liveResize,
      registerNodeRef,
      startResizeDrag,
      surfaceNodeSizes,
    ]
  );

  return (
    <div className="st-root" data-testid="surface-tree-renderer">
      {renderNode(tree, null)}
      {liveResize && (
        <div
          aria-hidden="true"
          className={`st-drag-overlay st-drag-overlay--${liveResize.axis === 'row' ? 'ew' : 'ns'}`}
        />
      )}
    </div>
  );
};
