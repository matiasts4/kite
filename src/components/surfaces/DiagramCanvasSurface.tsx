import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  ExternalLink,
  FolderPlus,
  Plus,
  Redo2,
  Undo2,
} from 'lucide-react';
import { useMessages } from '../../lib/i18n';
import { surfacesMessages } from '../../lib/i18n/messages/surfaces';
import { openFileInRightDock } from '../../lib/filePreviewNav';
import { layoutDiagram, type Point, type Rect } from '../../lib/surfaces/layoutEngine';
import {
  formatCodeRef,
  type DiagramEdge,
  type DiagramGroup,
  type DiagramNode,
  type DiagramSpec,
} from '../../lib/surfaces/types';
import {
  CanvasControlsBar,
  CanvasMinimap,
  openChevronPath,
  snapGrid,
  useCanvasViewport,
  useSurfaceSession,
  type InteractiveSurfaceProps,
  type MinimapItem,
} from './CanvasMinimap';
import { DiagramInspector } from './DiagramInspector';
import { SurfaceCardFrame } from './SurfaceCardFrame';
import {
  getDiagramNodeDefaultColor,
  getDiagramNodeDefaultIcon,
  resolveSurfaceIcon,
  resolveTintClass,
} from './surfaceIconMap';
import './surfaces-canvas.css';

interface DraftEdge {
  fromId: string;
  start: Point;
  current: Point;
}

interface MarqueeBox {
  startX: number;
  startY: number;
  currX: number;
  currY: number;
}

function pointInRect(px: number, py: number, rect: Rect): boolean {
  return px >= rect.x && px <= rect.x + rect.w && py >= rect.y && py <= rect.y + rect.h;
}
function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export const DiagramCanvasSurface: React.FC<InteractiveSurfaceProps<'diagram'>> = ({
  snapshot,
  workspaceId,
  workspacePath,
  pinned,
  expanded,
  presentation,
  onTogglePin,
  onToggleExpand,
  onSnapshotUpdated,
}) => {
  const { t } = useMessages(surfacesMessages);
  const session = useSurfaceSession(snapshot, onSnapshotUpdated);
  const spec = session.workingSpec;
  const layout = useMemo(() => layoutDiagram(spec), [spec]);
  const viewport = useCanvasViewport(layout.bounds, {
    presentation,
    anchor: spec.direction === 'TB' ? 'top-center' : 'left-top',
  });

  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>([]);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorStartsEditing, setInspectorStartsEditing] = useState(false);
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  const [dragPreview, setDragPreview] = useState<Map<string, Point>>(new Map());
  const [draftEdge, setDraftEdge] = useState<DraftEdge | null>(null);
  const [marquee, setMarquee] = useState<MarqueeBox | null>(null);
  const [renaming, setRenaming] = useState<{
    type: 'node' | 'edge' | 'group';
    id: string;
    value: string;
  } | null>(null);

  const nextCounterRef = useRef(1);
  const makeId = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${nextCounterRef.current++}`;

  const effectiveNodeRect = (id: string): Rect | undefined => {
    const base = layout.nodes.get(id);
    if (!base) return undefined;
    const preview = dragPreview.get(id);
    return preview ? { ...base, x: preview.x, y: preview.y } : base;
  };

  const minimapItems = useMemo<MinimapItem[]>(() => {
    const items: MinimapItem[] = [];
    for (const n of spec.nodes) {
      const rect = layout.nodes.get(n.id);
      if (rect) {
        items.push({
          id: n.id,
          rect,
          color: n.color ?? getDiagramNodeDefaultColor(n.kind),
        });
      }
    }
    return items;
  }, [layout.nodes, spec.nodes]);

  const selectedNodes = useMemo(
    () => spec.nodes.filter((n) => selectedNodeIds.includes(n.id)),
    [selectedNodeIds, spec.nodes]
  );
  const selectedEdge = useMemo(
    () => (selectedEdgeId ? spec.edges.find((e) => e.id === selectedEdgeId) ?? null : null),
    [selectedEdgeId, spec.edges]
  );
  const selectedGroup = useMemo(
    () => (selectedGroupId ? (spec.groups ?? []).find((g) => g.id === selectedGroupId) ?? null : null),
    [selectedGroupId, spec.groups]
  );

  const clearSelection = () => {
    setSelectedNodeIds([]);
    setSelectedEdgeId(null);
    setSelectedGroupId(null);
    setInspectorOpen(false);
    setInspectorStartsEditing(false);
  };

  useEffect(() => {
    if (!inspectorOpen || renaming) return;
    const onWinKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      setInspectorOpen(false);
    };
    window.addEventListener('keydown', onWinKeyDown, true);
    return () => window.removeEventListener('keydown', onWinKeyDown, true);
  }, [inspectorOpen, renaming]);

  const commitSpec = (updater: (curr: DiagramSpec) => DiagramSpec) => session.commit(updater(spec));

  const handleAddNode = () => {
    if (viewport.locked) return;
    const id = makeId('node');
    const worldCx = snapGrid(
      (viewport.viewportSize.width / 2 - viewport.transform.x) / viewport.transform.scale - 100
    );
    const worldCy = snapGrid(
      (viewport.viewportSize.height / 2 - viewport.transform.y) / viewport.transform.scale - 44
    );
    const nextNode: DiagramNode = {
      id,
      label: `Service ${spec.nodes.length + 1}`,
      kind: 'service',
      x: worldCx,
      y: worldCy,
    };
    commitSpec((curr) => ({ ...curr, nodes: [...curr.nodes, nextNode] }));
    setSelectedNodeIds([id]);
    setSelectedEdgeId(null);
    setSelectedGroupId(null);
    setInspectorOpen(true);
    setInspectorStartsEditing(true);
  };

  const handleGroupSelected = () => {
    if (viewport.locked || selectedNodeIds.length === 0) return;
    const gid = makeId('group');
    const newGroup: DiagramGroup = {
      id: gid,
      label: `Group ${(spec.groups?.length ?? 0) + 1}`,
      color: 'blue',
    };
    commitSpec((curr) => ({
      ...curr,
      groups: [...(curr.groups ?? []), newGroup],
      nodes: curr.nodes.map((n) => (selectedNodeIds.includes(n.id) ? { ...n, group: gid } : n)),
    }));
    setSelectedNodeIds([]);
    setSelectedEdgeId(null);
    setSelectedGroupId(gid);
    setInspectorOpen(true);
    setInspectorStartsEditing(true);
  };

  const handleUngroup = (groupId: string) => {
    if (viewport.locked) return;
    commitSpec((curr) => ({
      ...curr,
      groups: (curr.groups ?? []).filter((g) => g.id !== groupId),
      nodes: curr.nodes.map((n) => (n.group === groupId ? { ...n, group: undefined } : n)),
    }));
    setSelectedGroupId(null);
  };

  const handleFlipDirection = () => {
    if (viewport.locked) return;
    commitSpec((curr) => ({
      ...curr,
      direction: curr.direction === 'LR' ? 'TB' : 'LR',
      nodes: curr.nodes.map((n) => ({ ...n, x: undefined, y: undefined })),
    }));
  };

  const handleDeleteSelected = () => {
    if (viewport.locked) return;
    if (selectedNodeIds.length > 0) {
      const removed = new Set(selectedNodeIds);
      commitSpec((curr) => ({
        ...curr,
        nodes: curr.nodes.filter((n) => !removed.has(n.id)),
        edges: curr.edges.filter((e) => !removed.has(e.from) && !removed.has(e.to)),
      }));
      clearSelection();
    } else if (selectedEdgeId) {
      commitSpec((curr) => ({
        ...curr,
        edges: curr.edges.filter((e) => e.id !== selectedEdgeId),
      }));
      setSelectedEdgeId(null);
    } else if (selectedGroupId) {
      handleUngroup(selectedGroupId);
    }
  };

  const handleUpdateNode = (id: string, patch: Partial<DiagramNode>) => {
    if (!viewport.locked) commitSpec((curr) => ({ ...curr, nodes: curr.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) }));
  };
  const handleUpdateEdge = (id: string, patch: Partial<DiagramEdge>) => {
    if (!viewport.locked) commitSpec((curr) => ({ ...curr, edges: curr.edges.map((e) => (e.id === id ? { ...e, ...patch } : e)) }));
  };
  const handleUpdateGroup = (id: string, patch: Partial<DiagramGroup>) => {
    if (!viewport.locked) commitSpec((curr) => ({ ...curr, groups: (curr.groups ?? []).map((g) => (g.id === id ? { ...g, ...patch } : g)) }));
  };

  const commitRename = () => {
    if (!renaming) return;
    const trimmed = renaming.value.trim();
    if (renaming.type === 'node' && trimmed) {
      handleUpdateNode(renaming.id, { label: trimmed });
    } else if (renaming.type === 'edge') {
      handleUpdateEdge(renaming.id, { label: trimmed || undefined });
    } else if (renaming.type === 'group' && trimmed) {
      handleUpdateGroup(renaming.id, { label: trimmed });
    }
    setRenaming(null);
  };

  const handleViewportMouseDown = (ev: React.MouseEvent<HTMLDivElement>) => {
    if (ev.button !== 0) return;
    if (ev.shiftKey) {
      const vpRect = viewport.viewportRef.current?.getBoundingClientRect();
      if (!vpRect) return;
      const startX = ev.clientX - vpRect.left;
      const startY = ev.clientY - vpRect.top;
      setMarquee({ startX, startY, currX: startX, currY: startY });

      const onMove = (moveEv: MouseEvent) => {
        setMarquee((prev) =>
          prev
            ? { ...prev, currX: moveEv.clientX - vpRect.left, currY: moveEv.clientY - vpRect.top }
            : null
        );
      };
      const onUp = (upEv: MouseEvent) => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        const endX = upEv.clientX - vpRect.left;
        const endY = upEv.clientY - vpRect.top;
        const minX = (Math.min(startX, endX) - viewport.transform.x) / viewport.transform.scale;
        const maxX = (Math.max(startX, endX) - viewport.transform.x) / viewport.transform.scale;
        const minY = (Math.min(startY, endY) - viewport.transform.y) / viewport.transform.scale;
        const maxY = (Math.max(startY, endY) - viewport.transform.y) / viewport.transform.scale;
        const worldBox: Rect = { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
        const hitIds = spec.nodes
          .filter((n) => {
            const r = layout.nodes.get(n.id);
            return r ? rectsIntersect(r, worldBox) : false;
          })
          .map((n) => n.id);
        setSelectedNodeIds(hitIds);
        setSelectedEdgeId(null);
        setSelectedGroupId(null);
        setInspectorOpen(hitIds.length > 0);
        setInspectorStartsEditing(false);
        setMarquee(null);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      return;
    }

    clearSelection();
    viewport.startBackgroundPan(ev);
  };

  const handleNodeMouseDown = (ev: React.MouseEvent, node: DiagramNode) => {
    ev.stopPropagation();
    if (ev.button !== 0) return;

    let activeIds: string[];
    if (ev.shiftKey) {
      activeIds = selectedNodeIds.includes(node.id)
        ? selectedNodeIds.filter((id) => id !== node.id)
        : [...selectedNodeIds, node.id];
      setSelectedNodeIds(activeIds);
    } else if (selectedNodeIds.includes(node.id)) {
      activeIds = selectedNodeIds;
    } else {
      activeIds = [node.id];
      setSelectedNodeIds(activeIds);
    }
    setSelectedEdgeId(null);
    setSelectedGroupId(null);

    if (viewport.locked) {
      setInspectorStartsEditing(false);
      setInspectorOpen(true);
      return;
    }

    const startClientX = ev.clientX;
    const startClientY = ev.clientY;
    const initialPositions = new Map<string, Point>();
    for (const id of activeIds) {
      const r = layout.nodes.get(id);
      if (r) initialPositions.set(id, { x: r.x, y: r.y });
    }
    let moved = false;

    const onMove = (moveEv: MouseEvent) => {
      const screenDist = Math.hypot(moveEv.clientX - startClientX, moveEv.clientY - startClientY);
      if (!moved && screenDist < 4) return;
      if (!moved) {
        moved = true;
        setDraggingNodeId(node.id);
      }
      const dx = (moveEv.clientX - startClientX) / viewport.transform.scale;
      const dy = (moveEv.clientY - startClientY) / viewport.transform.scale;
      const nextPreview = new Map<string, Point>();
      for (const [id, pt] of initialPositions.entries()) {
        nextPreview.set(id, { x: snapGrid(pt.x + dx), y: snapGrid(pt.y + dy) });
      }
      setDragPreview(nextPreview);
    };

    const onUp = (upEv: MouseEvent) => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      setDraggingNodeId(null);
      setDragPreview(new Map());
      if (!moved) {
        setInspectorStartsEditing(false);
        setInspectorOpen(true);
        return;
      }

      const dx = (upEv.clientX - startClientX) / viewport.transform.scale;
      const dy = (upEv.clientY - startClientY) / viewport.transform.scale;
      commitSpec((curr) => ({
        ...curr,
        nodes: curr.nodes.map((n) => {
          const orig = initialPositions.get(n.id);
          if (!orig) return n;
          const nx = snapGrid(orig.x + dx);
          const ny = snapGrid(orig.y + dy);
          const baseRect = layout.nodes.get(n.id);
          const cx = nx + (baseRect?.w ?? 212) / 2;
          const cy = ny + (baseRect?.h ?? 92) / 2;
          let detectedGroup: string | undefined = undefined;
          for (const [gid, gRect] of layout.groups.entries()) {
            if (pointInRect(cx, cy, gRect)) {
              detectedGroup = gid;
              break;
            }
          }
          return { ...n, x: nx, y: ny, group: detectedGroup };
        }),
      }));
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleHandleMouseDown = (ev: React.MouseEvent, fromNodeId: string, anchorPt: Point) => {
    ev.stopPropagation();
    if (viewport.locked) return;
    const vpRect = viewport.viewportRef.current?.getBoundingClientRect();
    if (!vpRect) return;

    setDraftEdge({ fromId: fromNodeId, start: anchorPt, current: anchorPt });

    const toWorld = (clientX: number, clientY: number): Point => ({
      x: (clientX - vpRect.left - viewport.transform.x) / viewport.transform.scale,
      y: (clientY - vpRect.top - viewport.transform.y) / viewport.transform.scale,
    });

    const onMove = (moveEv: MouseEvent) => {
      setDraftEdge((prev) =>
        prev ? { ...prev, current: toWorld(moveEv.clientX, moveEv.clientY) } : null
      );
    };

    const onUp = (upEv: MouseEvent) => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      const dropPt = toWorld(upEv.clientX, upEv.clientY);
      setDraftEdge(null);

      let targetId: string | null = null;
      for (const [id, r] of layout.nodes.entries()) {
        if (id !== fromNodeId && pointInRect(dropPt.x, dropPt.y, r)) {
          targetId = id;
          break;
        }
      }
      if (!targetId) return;

      const edgeId = makeId('edge');
      const nextEdge: DiagramEdge = {
        id: edgeId,
        from: fromNodeId,
        to: targetId,
        style: 'sync',
      };
      commitSpec((curr) => ({ ...curr, edges: [...curr.edges, nextEdge] }));
      setSelectedNodeIds([]);
      setSelectedEdgeId(edgeId);
      setSelectedGroupId(null);
      setInspectorStartsEditing(true);
      setInspectorOpen(true);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const toolbarExtra = (
    <>
      <button
        type="button"
        className="ks-btn"
        disabled={viewport.locked}
        data-testid="diagram-add-node"
        onClick={handleAddNode}
      >
        <Plus size={12} aria-hidden="true" />
        <span className="ks-btn__label">{t('addNode')}</span>
      </button>
      <button
        type="button"
        className="ks-icon-btn"
        disabled={viewport.locked || selectedNodeIds.length === 0}
        title={t('addGroup')}
        aria-label={t('addGroup')}
        data-testid="diagram-group-btn"
        onClick={handleGroupSelected}
      >
        <FolderPlus size={13} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="ks-icon-btn"
        disabled={viewport.locked}
        title={t('flipDirection')}
        aria-label={t('flipDirection')}
        data-testid="diagram-flip-btn"
        onClick={handleFlipDirection}
      >
        <ArrowLeftRight size={13} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="ks-icon-btn"
        disabled={!session.canUndo}
        title={t('undo')}
        aria-label={t('undo')}
        data-testid="canvas-undo"
        onClick={session.undo}
      >
        <Undo2 size={13} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="ks-icon-btn"
        disabled={!session.canRedo}
        title={t('redo')}
        aria-label={t('redo')}
        data-testid="canvas-redo"
        onClick={session.redo}
      >
        <Redo2 size={13} aria-hidden="true" />
      </button>
    </>
  );

  const isLR = spec.direction === 'LR';

  return (
    <SurfaceCardFrame
      id={snapshot.id}
      threadId={snapshot.threadId}
      kind="diagram"
      title={snapshot.title}
      version={snapshot.version}
      spec={spec}
      workspacePath={workspacePath}
      metaText={`${spec.nodes.length} nodes · ${spec.edges.length} edges · ${spec.direction}`}
      bodyVariant="canvas"
      toolbarExtra={toolbarExtra}
      pendingCount={session.pendingCount}
      sendState={session.sendState}
      guideText={viewport.locked ? t('guideLocked') : t('guideInteractive')}
      onDiscard={session.discard}
      onSend={(note) => void session.send(note)}
      pinned={pinned}
      expanded={expanded}
      presentation={presentation}
      onTogglePin={onTogglePin}
      onToggleExpand={onToggleExpand}
    >
      <div
        ref={viewport.viewportRef}
        className={`ksc-viewport${viewport.panning ? ' ksc-viewport--panning' : ''}${viewport.locked ? ' ksc-viewport--locked' : ''}`}
        data-testid="diagram-viewport"
        tabIndex={0}
        onWheel={viewport.handleWheel}
        onMouseDown={handleViewportMouseDown}
        onKeyDown={(ev) => {
          const targetTag = (ev.target as HTMLElement | null)?.tagName;
          const isEditingField =
            targetTag === 'INPUT' || targetTag === 'TEXTAREA' || targetTag === 'SELECT';
          if (ev.key === 'Escape' && inspectorOpen && !renaming) {
            ev.stopPropagation();
            setInspectorOpen(false);
            return;
          }
          if ((ev.key === 'Delete' || ev.key === 'Backspace') && !renaming && !isEditingField) {
            handleDeleteSelected();
          }
        }}
      >
        <div
          className="ksc-world"
          style={{
            transform: `translate(${viewport.transform.x}px, ${viewport.transform.y}px) scale(${viewport.transform.scale})`,
          }}
        >
          {/* Groups */}
          {(spec.groups ?? []).map((group) => {
            const rect = layout.groups.get(group.id);
            if (!rect) return null;
            const isSel = selectedGroupId === group.id;
            const isRenamingGroup = renaming?.type === 'group' && renaming.id === group.id;
            return (
              <div
                key={group.id}
                className={`ksc-group ${resolveTintClass(group.color, 'blue')}${isSel ? ' ksc-group--selected' : ''}`}
                data-testid={`diagram-group-${group.id}`}
                style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
                onMouseDown={(ev) => {
                  ev.stopPropagation();
                  setSelectedGroupId(group.id);
                  setSelectedNodeIds([]);
                  setSelectedEdgeId(null);
                  setInspectorStartsEditing(false);
                  setInspectorOpen(true);
                }}
              >
                <div
                  className="ksc-group__tag"
                  onDoubleClick={(ev) => {
                    ev.stopPropagation();
                    if (!viewport.locked) {
                      setRenaming({ type: 'group', id: group.id, value: group.label });
                    }
                  }}
                >
                  {isRenamingGroup ? (
                    <input
                      type="text"
                      className="ksc-inline-input"
                      value={renaming.value}
                      autoFocus
                      onChange={(ev) => setRenaming({ ...renaming, value: ev.target.value })}
                      onBlur={commitRename}
                      onKeyDown={(ev) => {
                        if (ev.key === 'Enter') commitRename();
                        if (ev.key === 'Escape') setRenaming(null);
                      }}
                    />
                  ) : (
                    group.label
                  )}
                </div>
              </div>
            );
          })}

          {/* SVG Edges */}
          <svg
            className="ksc-svg-layer"
            width={Math.max(1, layout.bounds.w + Math.abs(layout.bounds.x))}
            height={Math.max(1, layout.bounds.h + Math.abs(layout.bounds.y))}
          >
            {spec.edges.map((edge) => {
              const route = layout.edges.get(edge.id);
              if (!route) return null;
              const isSel = selectedEdgeId === edge.id;
              const animated = edge.style === 'async' || edge.style === 'data';
              const dep = edge.style === 'dependency';
              const tintClass = edge.color ? resolveTintClass(edge.color) : '';
              return (
                <g key={edge.id} className={tintClass} data-testid={`diagram-edge-${edge.id}`}>
                  <path
                    className={`ksc-edge-path${animated ? ' ksc-edge-path--animated' : ''}${dep ? ' ksc-edge-path--dependency' : ''}${isSel ? ' ksc-edge-path--selected' : ''}`}
                    d={route.d}
                  />
                  <path
                    className={`ksc-edge-chevron${isSel ? ' ksc-edge-chevron--selected' : ''}`}
                    d={openChevronPath(route.tip, route.dir, 7)}
                  />
                  <path
                    className="ksc-svg-hit"
                    d={route.d}
                    onMouseDown={(ev) => {
                      ev.stopPropagation();
                      setSelectedEdgeId(edge.id);
                      setSelectedNodeIds([]);
                      setSelectedGroupId(null);
                      setInspectorStartsEditing(false);
                      setInspectorOpen(true);
                    }}
                    onDoubleClick={(ev) => {
                      ev.stopPropagation();
                      if (!viewport.locked) {
                        setRenaming({ type: 'edge', id: edge.id, value: edge.label ?? '' });
                      }
                    }}
                  />
                </g>
              );
            })}
            {draftEdge ? (
              <path
                className="ksc-edge-path ksc-edge-path--draft"
                d={`M ${draftEdge.start.x} ${draftEdge.start.y} L ${draftEdge.current.x} ${draftEdge.current.y}`}
              />
            ) : null}
          </svg>

          {/* Edge Label Pills */}
          {spec.edges.map((edge) => {
            const route = layout.edges.get(edge.id);
            if (!route) return null;
            const isSel = selectedEdgeId === edge.id;
            const isRenamingEdge = renaming?.type === 'edge' && renaming.id === edge.id;
            if (!edge.label && !isRenamingEdge) return null;
            return (
              <div
                key={`lbl-${edge.id}`}
                className={`ksc-edge-label${isSel ? ' ksc-edge-label--selected' : ''}`}
                style={{ left: route.labelPos.x, top: route.labelPos.y }}
                onMouseDown={(ev) => {
                  ev.stopPropagation();
                  setSelectedEdgeId(edge.id);
                  setSelectedNodeIds([]);
                  setSelectedGroupId(null);
                  setInspectorStartsEditing(false);
                  setInspectorOpen(true);
                }}
                onDoubleClick={(ev) => {
                  ev.stopPropagation();
                  if (!viewport.locked) {
                    setRenaming({ type: 'edge', id: edge.id, value: edge.label ?? '' });
                  }
                }}
              >
                {isRenamingEdge ? (
                  <input
                    type="text"
                    className="ksc-inline-input"
                    value={renaming.value}
                    autoFocus
                    onChange={(ev) => setRenaming({ ...renaming, value: ev.target.value })}
                    onBlur={commitRename}
                    onKeyDown={(ev) => {
                      if (ev.key === 'Enter') commitRename();
                      if (ev.key === 'Escape') setRenaming(null);
                    }}
                  />
                ) : (
                  edge.label
                )}
              </div>
            );
          })}

          {/* Nodes */}
          {spec.nodes.map((node) => {
            const rect = effectiveNodeRect(node.id);
            if (!rect) return null;
            const isSel = selectedNodeIds.includes(node.id);
            const isRenamingNode = renaming?.type === 'node' && renaming.id === node.id;
            const tint = node.color ?? getDiagramNodeDefaultColor(node.kind);
            const IconComp = node.icon
              ? resolveSurfaceIcon(node.icon, getDiagramNodeDefaultIcon(node.kind))
              : getDiagramNodeDefaultIcon(node.kind);
            const statusClass = node.status ? ` ksc-node--${node.status}` : '';
            const handleA: Point = isLR
              ? { x: rect.x, y: rect.y + rect.h / 2 }
              : { x: rect.x + rect.w / 2, y: rect.y };
            const handleB: Point = isLR
              ? { x: rect.x + rect.w, y: rect.y + rect.h / 2 }
              : { x: rect.x + rect.w / 2, y: rect.y + rect.h };

            return (
              <div
                key={node.id}
                className={`ksc-node ${resolveTintClass(tint)}${statusClass}${isSel ? ' ksc-node--selected' : ''}${draggingNodeId === node.id ? ' ksc-node--dragging' : ''}`}
                data-testid={`diagram-node-${node.id}`}
                style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
                onMouseDown={(ev) => handleNodeMouseDown(ev, node)}
                onDoubleClick={(ev) => {
                  ev.stopPropagation();
                  if (!viewport.locked) {
                    setRenaming({ type: 'node', id: node.id, value: node.label });
                  }
                }}
              >
                <div className="ksc-node__head">
                  <span className="ksc-node__icon">
                    <IconComp size={14} aria-hidden="true" />
                  </span>
                  <div className="ksc-node__title-wrap">
                    {isRenamingNode ? (
                      <input
                        type="text"
                        className="ksc-inline-input"
                        data-testid={`diagram-rename-input-${node.id}`}
                        value={renaming.value}
                        autoFocus
                        onMouseDown={(ev) => ev.stopPropagation()}
                        onChange={(ev) => setRenaming({ ...renaming, value: ev.target.value })}
                        onBlur={commitRename}
                        onKeyDown={(ev) => {
                          if (ev.key === 'Enter') commitRename();
                          if (ev.key === 'Escape') setRenaming(null);
                        }}
                      />
                    ) : (
                      <span className="ksc-node__label" title={node.label}>
                        {node.label}
                      </span>
                    )}
                  </div>
                </div>

                {node.description ? <p className="ksc-node__desc">{node.description}</p> : null}

                <div className="ksc-node__foot">
                  <span className="ksc-node__meta">
                    {node.status ? (
                      <span className={`ksc-status-dot ksc-status-dot--${node.status}`} />
                    ) : null}
                    <span>
                      {node.kind.toUpperCase()}
                      {node.tech ? ` · ${node.tech}` : ''}
                    </span>
                  </span>
                  {node.ref ? (
                    <button
                      type="button"
                      className="ks-code-ref"
                      data-testid={`diagram-node-ref-${node.id}`}
                      title={t('openCodeRef', { ref: formatCodeRef(node.ref) })}
                      onMouseDown={(ev) => ev.stopPropagation()}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        openFileInRightDock({
                          candidate: node.ref!.path,
                          workspaceId,
                          line: node.ref!.line,
                        });
                      }}
                    >
                      <ExternalLink size={10} aria-hidden="true" />
                    </button>
                  ) : null}
                </div>

                <button
                  type="button"
                  className={`ksc-handle ${isLR ? 'ksc-handle--left' : 'ksc-handle--top'}`}
                  aria-label={`Connect from ${node.label}`}
                  data-testid={`diagram-handle-in-${node.id}`}
                  onMouseDown={(ev) => handleHandleMouseDown(ev, node.id, handleA)}
                />
                <button
                  type="button"
                  className={`ksc-handle ${isLR ? 'ksc-handle--right' : 'ksc-handle--bottom'}`}
                  aria-label={`Connect out from ${node.label}`}
                  data-testid={`diagram-handle-out-${node.id}`}
                  onMouseDown={(ev) => handleHandleMouseDown(ev, node.id, handleB)}
                />
              </div>
            );
          })}
        </div>

        {marquee ? (
          <div
            className="ksc-marquee"
            style={{
              left: Math.min(marquee.startX, marquee.currX),
              top: Math.min(marquee.startY, marquee.currY),
              width: Math.abs(marquee.currX - marquee.startX),
              height: Math.abs(marquee.currY - marquee.startY),
            }}
          />
        ) : null}

        {inspectorOpen ? (
          <DiagramInspector
            threadId={snapshot.threadId}
            surfaceTitle={snapshot.title}
            workspaceId={workspaceId}
            locked={viewport.locked}
            initialEditing={inspectorStartsEditing}
            selectedNodes={selectedNodes}
            selectedEdge={selectedEdge}
            selectedGroup={selectedGroup}
            groups={spec.groups ?? []}
            onClose={() => setInspectorOpen(false)}
            onUpdateNode={handleUpdateNode}
            onUpdateEdge={handleUpdateEdge}
            onUpdateGroup={handleUpdateGroup}
            onStartRename={(target) => {
              const label =
                target.type === 'node'
                  ? spec.nodes.find((n) => n.id === target.id)?.label
                  : target.type === 'edge'
                    ? spec.edges.find((e) => e.id === target.id)?.label ?? ''
                    : (spec.groups ?? []).find((g) => g.id === target.id)?.label;
              if (label !== undefined) setRenaming({ ...target, value: label });
            }}
            onGroupSelected={handleGroupSelected}
            onUngroup={handleUngroup}
            onDeleteSelected={handleDeleteSelected}
          />
        ) : null}

        <CanvasControlsBar
          scale={viewport.transform.scale}
          locked={viewport.locked}
          onZoomIn={() => viewport.zoomBy(1.18)}
          onZoomOut={() => viewport.zoomBy(1 / 1.18)}
          onResetZoom={viewport.resetZoom}
          onFit={() => viewport.fitToBounds(layout.bounds)}
          onToggleLock={() => viewport.setLocked((v) => !v)}
        />

        <CanvasMinimap
          bounds={layout.bounds}
          items={minimapItems}
          transform={viewport.transform}
          viewportSize={viewport.viewportSize}
          onPanTo={viewport.panToWorldPoint}
        />
      </div>
    </SurfaceCardFrame>
  );
};
