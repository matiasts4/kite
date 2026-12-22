import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  ExternalLink,
  MessageSquarePlus,
  Plus,
  Redo2,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { useMessages } from '../../lib/i18n';
import { surfacesMessages } from '../../lib/i18n/messages/surfaces';
import { openFileInRightDock } from '../../lib/filePreviewNav';
import { layoutState, type Point, type Rect } from '../../lib/surfaces/layoutEngine';
import { requestInsertComposerText } from '../../lib/surfaces/surfaceIpc';
import {
  formatCodeRef,
  SURFACE_COLORS,
  type StateNode,
  type StateNodeKind,
  type StateSpec,
  type StateTransition,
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
import { SurfaceCardFrame } from './SurfaceCardFrame';
import { resolveTintClass } from './surfaceIconMap';
import './surfaces-canvas.css';

const STATE_KINDS: StateNodeKind[] = ['initial', 'normal', 'choice', 'final'];

function formatTransitionLabel(tr: StateTransition): string {
  const parts: string[] = [];
  if (tr.event) parts.push(tr.event);
  if (tr.guard) parts.push(`[${tr.guard}]`);
  if (tr.action) parts.push(`/ ${tr.action}`);
  return parts.join(' ');
}

function pointInRect(px: number, py: number, r: Rect): boolean {
  return px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h;
}

export const StateCanvasSurface: React.FC<InteractiveSurfaceProps<'state'>> = ({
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
  const layout = useMemo(() => layoutState(spec), [spec]);
  const viewport = useCanvasViewport(layout.bounds, {
    presentation,
    anchor: spec.direction === 'TB' ? 'top-center' : 'left-top',
  });

  const [selectedStateId, setSelectedStateId] = useState<string | null>(null);
  const [selectedTransId, setSelectedTransId] = useState<string | null>(null);
  const [dragPreview, setDragPreview] = useState<Map<string, Point>>(new Map());
  const [draftTrans, setDraftTrans] = useState<{ fromId: string; start: Point; current: Point } | null>(null);

  const counterRef = useRef(1);
  const makeId = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${counterRef.current++}`;

  const commitSpec = (updater: (curr: StateSpec) => StateSpec) => {
    session.commit(updater(spec));
  };

  const selectedState = useMemo(
    () => (selectedStateId ? spec.states.find((s) => s.id === selectedStateId) ?? null : null),
    [selectedStateId, spec.states]
  );

  const selectedTransition = useMemo(
    () => (selectedTransId ? spec.transitions.find((tr) => tr.id === selectedTransId) ?? null : null),
    [selectedTransId, spec.transitions]
  );

  const minimapItems = useMemo<MinimapItem[]>(() => {
    const items: MinimapItem[] = [];
    for (const s of spec.states) {
      const rect = layout.nodes.get(s.id);
      if (rect) {
        items.push({ id: s.id, rect, color: s.color ?? (spec.current === s.id ? 'green' : 'blue') });
      }
    }
    return items;
  }, [layout.nodes, spec.current, spec.states]);

  const handleAddState = () => {
    if (viewport.locked) return;
    const id = makeId('st');
    const wx = snapGrid((viewport.viewportSize.width / 2 - viewport.transform.x) / viewport.transform.scale - 90);
    const wy = snapGrid((viewport.viewportSize.height / 2 - viewport.transform.y) / viewport.transform.scale - 32);
    const next: StateNode = {
      id,
      label: `State ${spec.states.length + 1}`,
      kind: 'normal',
      x: wx,
      y: wy,
    };
    commitSpec((curr) => ({ ...curr, states: [...curr.states, next] }));
    setSelectedStateId(id);
    setSelectedTransId(null);
  };

  const handleFlipDirection = () => {
    if (viewport.locked) return;
    commitSpec((curr) => ({
      ...curr,
      direction: curr.direction === 'LR' ? 'TB' : 'LR',
      states: curr.states.map((s) => ({ ...s, x: undefined, y: undefined })),
    }));
  };

  const handleStateDrag = (ev: React.MouseEvent, st: StateNode) => {
    ev.stopPropagation();
    setSelectedStateId(st.id);
    setSelectedTransId(null);
    if (viewport.locked) return;
    const baseRect = layout.nodes.get(st.id);
    if (!baseRect) return;

    const startX = ev.clientX;
    const startY = ev.clientY;
    let moved = false;

    const onMove = (moveEv: MouseEvent) => {
      const dx = (moveEv.clientX - startX) / viewport.transform.scale;
      const dy = (moveEv.clientY - startY) / viewport.transform.scale;
      if (Math.hypot(dx, dy) >= 3) moved = true;
      setDragPreview(new Map([[st.id, { x: snapGrid(baseRect.x + dx), y: snapGrid(baseRect.y + dy) }]]));
    };
    const onUp = (upEv: MouseEvent) => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      setDragPreview(new Map());
      if (!moved) return;
      const dx = (upEv.clientX - startX) / viewport.transform.scale;
      const dy = (upEv.clientY - startY) / viewport.transform.scale;
      commitSpec((curr) => ({
        ...curr,
        states: curr.states.map((s) =>
          s.id === st.id
            ? { ...s, x: snapGrid(baseRect.x + dx), y: snapGrid(baseRect.y + dy) }
            : s
        ),
      }));
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleConnect = (ev: React.MouseEvent, fromId: string, startPt: Point) => {
    ev.stopPropagation();
    if (viewport.locked) return;
    const vpRect = viewport.viewportRef.current?.getBoundingClientRect();
    if (!vpRect) return;

    setDraftTrans({ fromId, start: startPt, current: startPt });
    const toWorld = (cx: number, cy: number): Point => ({
      x: (cx - vpRect.left - viewport.transform.x) / viewport.transform.scale,
      y: (cy - vpRect.top - viewport.transform.y) / viewport.transform.scale,
    });

    const onMove = (moveEv: MouseEvent) => {
      setDraftTrans((prev) => (prev ? { ...prev, current: toWorld(moveEv.clientX, moveEv.clientY) } : null));
    };
    const onUp = (upEv: MouseEvent) => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      const drop = toWorld(upEv.clientX, upEv.clientY);
      setDraftTrans(null);

      let targetId: string | null = null;
      for (const [id, r] of layout.nodes.entries()) {
        if (pointInRect(drop.x, drop.y, r)) {
          targetId = id;
          break;
        }
      }
      if (!targetId) return;
      const tid = makeId('tr');
      const next: StateTransition = { id: tid, from: fromId, to: targetId, event: 'onEvent' };
      commitSpec((curr) => ({ ...curr, transitions: [...curr.transitions, next] }));
      setSelectedTransId(tid);
      setSelectedStateId(null);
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
        data-testid="state-add-btn"
        onClick={handleAddState}
      >
        <Plus size={12} aria-hidden="true" />
        <span>{t('addState')}</span>
      </button>
      <button
        type="button"
        className="ks-icon-btn"
        disabled={viewport.locked}
        title={t('flipDirection')}
        aria-label={t('flipDirection')}
        data-testid="state-flip-btn"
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
      kind="state"
      title={snapshot.title}
      version={snapshot.version}
      spec={spec}
      workspacePath={workspacePath}
      metaText={`${spec.states.length} states · ${spec.transitions.length} transitions`}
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
        data-testid="state-viewport"
        onWheel={viewport.handleWheel}
        onMouseDown={(ev) => {
          if (ev.button !== 0) return;
          setSelectedStateId(null);
          setSelectedTransId(null);
          viewport.startBackgroundPan(ev);
        }}
      >
        <div
          className="ksc-world"
          style={{
            transform: `translate(${viewport.transform.x}px, ${viewport.transform.y}px) scale(${viewport.transform.scale})`,
          }}
        >
          {/* Composite State Groups */}
          {(spec.groups ?? []).map((group) => {
            const rect = layout.groups.get(group.id);
            if (!rect) return null;
            return (
              <div
                key={group.id}
                className={`ksc-group ${resolveTintClass(group.color, 'purple')}`}
                style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
              >
                <span className="ksc-group__tag">{group.label}</span>
              </div>
            );
          })}

          {/* SVG Transitions */}
          <svg
            className="ksc-svg-layer"
            width={Math.max(1, layout.bounds.w + Math.abs(layout.bounds.x))}
            height={Math.max(1, layout.bounds.h + Math.abs(layout.bounds.y))}
          >
            {spec.transitions.map((tr) => {
              const route = layout.edges.get(tr.id);
              if (!route) return null;
              const isSel = selectedTransId === tr.id;
              return (
                <g key={tr.id} data-testid={`state-transition-${tr.id}`}>
                  <path
                    className={`ksc-edge-path${isSel ? ' ksc-edge-path--selected' : ''}`}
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
                      setSelectedTransId(tr.id);
                      setSelectedStateId(null);
                    }}
                  />
                </g>
              );
            })}
            {draftTrans ? (
              <path
                className="ksc-edge-path ksc-edge-path--draft"
                d={`M ${draftTrans.start.x} ${draftTrans.start.y} L ${draftTrans.current.x} ${draftTrans.current.y}`}
              />
            ) : null}
          </svg>

          {/* Transition Labels */}
          {spec.transitions.map((tr) => {
            const route = layout.edges.get(tr.id);
            if (!route) return null;
            const text = formatTransitionLabel(tr);
            if (!text) return null;
            const isSel = selectedTransId === tr.id;
            return (
              <div
                key={`tlbl-${tr.id}`}
                className={`ksc-edge-label${isSel ? ' ksc-edge-label--selected' : ''}`}
                data-testid={`state-trans-label-${tr.id}`}
                style={{ left: route.labelPos.x, top: route.labelPos.y }}
                onMouseDown={(ev) => {
                  ev.stopPropagation();
                  setSelectedTransId(tr.id);
                  setSelectedStateId(null);
                }}
              >
                {text}
              </div>
            );
          })}

          {/* State Nodes */}
          {spec.states.map((st) => {
            const baseRect = layout.nodes.get(st.id);
            if (!baseRect) return null;
            const preview = dragPreview.get(st.id);
            const rect = preview ? { ...baseRect, x: preview.x, y: preview.y } : baseRect;
            const isSel = selectedStateId === st.id;
            const isCurrent = spec.current === st.id;
            const outAnchor: Point = isLR
              ? { x: rect.x + rect.w, y: rect.y + rect.h / 2 }
              : { x: rect.x + rect.w / 2, y: rect.y + rect.h };

            if (st.kind === 'initial') {
              return (
                <div
                  key={st.id}
                  className={`ksc-state-initial ${resolveTintClass(st.color, 'blue')}${isSel ? ' ksc-state-node--selected' : ''}`}
                  data-testid={`state-node-${st.id}`}
                  title={st.label}
                  style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
                  onMouseDown={(ev) => handleStateDrag(ev, st)}
                >
                  <span className="ksc-state-initial__dot" />
                  <button
                    type="button"
                    className={`ksc-handle ${isLR ? 'ksc-handle--right' : 'ksc-handle--bottom'} ksc-handle--visible`}
                    aria-label={`Connect from ${st.label}`}
                    data-testid={`state-handle-${st.id}`}
                    onMouseDown={(ev) => handleConnect(ev, st.id, outAnchor)}
                  />
                </div>
              );
            }

            if (st.kind === 'final') {
              return (
                <div
                  key={st.id}
                  className={`ksc-state-final ${resolveTintClass(st.color, 'gray')}${isSel ? ' ksc-state-node--selected' : ''}`}
                  data-testid={`state-node-${st.id}`}
                  title={st.label}
                  style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
                  onMouseDown={(ev) => handleStateDrag(ev, st)}
                >
                  <span className="ksc-state-final__inner" />
                </div>
              );
            }

            if (st.kind === 'choice') {
              return (
                <div
                  key={st.id}
                  className={`ksc-state-choice ${resolveTintClass(st.color, 'yellow')}${isSel ? ' ksc-state-node--selected' : ''}`}
                  data-testid={`state-node-${st.id}`}
                  title={st.label}
                  style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
                  onMouseDown={(ev) => handleStateDrag(ev, st)}
                >
                  <span className="ksc-state-choice__diamond" />
                  <button
                    type="button"
                    className={`ksc-handle ${isLR ? 'ksc-handle--right' : 'ksc-handle--bottom'} ksc-handle--visible`}
                    aria-label={`Connect from ${st.label}`}
                    data-testid={`state-handle-${st.id}`}
                    onMouseDown={(ev) => handleConnect(ev, st.id, outAnchor)}
                  />
                </div>
              );
            }

            return (
              <div
                key={st.id}
                className={`ksc-state-node ${resolveTintClass(st.color, 'blue')}${isSel ? ' ksc-state-node--selected' : ''}${isCurrent ? ' ksc-state-node--current' : ''}`}
                data-testid={`state-node-${st.id}`}
                style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
                onMouseDown={(ev) => handleStateDrag(ev, st)}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <span className="ksc-node__label">{st.label}</span>
                  {isCurrent ? (
                    <span className="ksc-state-current-badge" data-testid={`state-current-badge-${st.id}`}>
                      Active
                    </span>
                  ) : null}
                </div>
                {st.description ? <p className="ksc-node__desc">{st.description}</p> : null}
                {st.ref ? (
                  <button
                    type="button"
                    className="ks-code-ref"
                    style={{ marginTop: 4, alignSelf: 'flex-start' }}
                    data-testid={`state-node-ref-${st.id}`}
                    onMouseDown={(ev) => ev.stopPropagation()}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      openFileInRightDock({
                        candidate: st.ref!.path,
                        workspaceId,
                        line: st.ref!.line,
                      });
                    }}
                  >
                    <ExternalLink size={10} aria-hidden="true" />
                    <span>{formatCodeRef(st.ref)}</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  className={`ksc-handle ${isLR ? 'ksc-handle--right' : 'ksc-handle--bottom'}`}
                  aria-label={`Connect from ${st.label}`}
                  data-testid={`state-handle-${st.id}`}
                  onMouseDown={(ev) => handleConnect(ev, st.id, outAnchor)}
                />
              </div>
            );
          })}
        </div>

        {/* Floating Inspector for State or Transition */}
        {selectedState || selectedTransition ? (
          <aside
            className="ksc-inspector"
            data-testid="state-inspector"
            onMouseDown={(ev) => ev.stopPropagation()}
          >
            <div className="ksc-inspector__head">
              <span>{t('inspectorTitle')}</span>
              <button
                type="button"
                className="ks-icon-btn"
                aria-label="Close inspector"
                onClick={() => {
                  setSelectedStateId(null);
                  setSelectedTransId(null);
                }}
              >
                <X size={13} aria-hidden="true" />
              </button>
            </div>
            <div className="ksc-inspector__body">
              {selectedState ? (
                <>
                  <label className="ksc-field">
                    <span className="ksc-field__label">{t('inspectorLabel')}</span>
                    <input
                      type="text"
                      className="ksc-field__input"
                      disabled={viewport.locked}
                      data-testid="state-label-input"
                      value={selectedState.label}
                      onChange={(ev) =>
                        commitSpec((curr) => ({
                          ...curr,
                          states: curr.states.map((s) =>
                            s.id === selectedState.id ? { ...s, label: ev.target.value } : s
                          ),
                        }))
                      }
                    />
                  </label>
                  <label className="ksc-field">
                    <span className="ksc-field__label">{t('inspectorKind')}</span>
                    <select
                      className="ksc-field__select"
                      disabled={viewport.locked}
                      data-testid="state-kind-select"
                      value={selectedState.kind}
                      onChange={(ev) =>
                        commitSpec((curr) => ({
                          ...curr,
                          states: curr.states.map((s) =>
                            s.id === selectedState.id
                              ? { ...s, kind: ev.target.value as StateNodeKind }
                              : s
                          ),
                        }))
                      }
                    >
                      {STATE_KINDS.map((k) => (
                        <option key={k} value={k}>
                          {k}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5 }}>
                    <input
                      type="checkbox"
                      disabled={viewport.locked}
                      data-testid="state-current-toggle"
                      checked={spec.current === selectedState.id}
                      onChange={(ev) =>
                        commitSpec((curr) => ({
                          ...curr,
                          current: ev.target.checked ? selectedState.id : undefined,
                        }))
                      }
                    />
                    <span>Current active state</span>
                  </label>
                  <div className="ksc-field">
                    <span className="ksc-field__label">{t('inspectorColor')}</span>
                    <div className="ksc-swatches">
                      {SURFACE_COLORS.map((c) => (
                        <button
                          key={c}
                          type="button"
                          disabled={viewport.locked}
                          className={`ksc-swatch ${resolveTintClass(c)}${selectedState.color === c ? ' ksc-swatch--active' : ''}`}
                          onClick={() =>
                            commitSpec((curr) => ({
                              ...curr,
                              states: curr.states.map((s) =>
                                s.id === selectedState.id ? { ...s, color: c } : s
                              ),
                            }))
                          }
                        />
                      ))}
                    </div>
                  </div>
                  <div className="ksc-inspector__actions">
                    <button
                      type="button"
                      className="ks-btn"
                      data-testid="state-ask-btn"
                      onClick={() =>
                        requestInsertComposerText({
                          threadId: snapshot.threadId,
                          text: `Regarding state "${selectedState.label}" in "${snapshot.title}": `,
                        })
                      }
                    >
                      <MessageSquarePlus size={12} aria-hidden="true" />
                      <span>{t('askAboutThis')}</span>
                    </button>
                    <button
                      type="button"
                      className="ks-btn ks-btn--danger"
                      disabled={viewport.locked}
                      data-testid="state-delete-btn"
                      onClick={() => {
                        commitSpec((curr) => ({
                          ...curr,
                          current: curr.current === selectedState.id ? undefined : curr.current,
                          states: curr.states.filter((s) => s.id !== selectedState.id),
                          transitions: curr.transitions.filter(
                            (tr) => tr.from !== selectedState.id && tr.to !== selectedState.id
                          ),
                        }));
                        setSelectedStateId(null);
                      }}
                    >
                      <Trash2 size={12} aria-hidden="true" />
                      <span>{t('inspectorDelete')}</span>
                    </button>
                  </div>
                </>
              ) : null}

              {selectedTransition ? (
                <>
                  <label className="ksc-field">
                    <span className="ksc-field__label">Event</span>
                    <input
                      type="text"
                      className="ksc-field__input"
                      disabled={viewport.locked}
                      data-testid="state-tr-event"
                      value={selectedTransition.event ?? ''}
                      onChange={(ev) =>
                        commitSpec((curr) => ({
                          ...curr,
                          transitions: curr.transitions.map((tr) =>
                            tr.id === selectedTransition.id
                              ? { ...tr, event: ev.target.value || undefined }
                              : tr
                          ),
                        }))
                      }
                    />
                  </label>
                  <label className="ksc-field">
                    <span className="ksc-field__label">Guard</span>
                    <input
                      type="text"
                      className="ksc-field__input"
                      disabled={viewport.locked}
                      data-testid="state-tr-guard"
                      value={selectedTransition.guard ?? ''}
                      onChange={(ev) =>
                        commitSpec((curr) => ({
                          ...curr,
                          transitions: curr.transitions.map((tr) =>
                            tr.id === selectedTransition.id
                              ? { ...tr, guard: ev.target.value || undefined }
                              : tr
                          ),
                        }))
                      }
                    />
                  </label>
                  <label className="ksc-field">
                    <span className="ksc-field__label">Action</span>
                    <input
                      type="text"
                      className="ksc-field__input"
                      disabled={viewport.locked}
                      data-testid="state-tr-action"
                      value={selectedTransition.action ?? ''}
                      onChange={(ev) =>
                        commitSpec((curr) => ({
                          ...curr,
                          transitions: curr.transitions.map((tr) =>
                            tr.id === selectedTransition.id
                              ? { ...tr, action: ev.target.value || undefined }
                              : tr
                          ),
                        }))
                      }
                    />
                  </label>
                  <div className="ksc-inspector__actions">
                    <button
                      type="button"
                      className="ks-btn"
                      data-testid="state-ask-btn"
                      onClick={() =>
                        requestInsertComposerText({
                          threadId: snapshot.threadId,
                          text: `Regarding transition ${selectedTransition.from} -> ${selectedTransition.to} in "${snapshot.title}": `,
                        })
                      }
                    >
                      <MessageSquarePlus size={12} aria-hidden="true" />
                      <span>{t('askAboutThis')}</span>
                    </button>
                    <button
                      type="button"
                      className="ks-btn ks-btn--danger"
                      disabled={viewport.locked}
                      onClick={() => {
                        commitSpec((curr) => ({
                          ...curr,
                          transitions: curr.transitions.filter((tr) => tr.id !== selectedTransition.id),
                        }));
                        setSelectedTransId(null);
                      }}
                    >
                      <Trash2 size={12} aria-hidden="true" />
                      <span>{t('inspectorDelete')}</span>
                    </button>
                  </div>
                </>
              ) : null}
            </div>
          </aside>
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
