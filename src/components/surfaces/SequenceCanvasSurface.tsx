import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  ExternalLink,
  MessageSquarePlus,
  Plus,
  Redo2,
  Trash2,
  Undo2,
  UserPlus,
  X,
} from 'lucide-react';
import { useMessages } from '../../lib/i18n';
import { surfacesMessages } from '../../lib/i18n/messages/surfaces';
import { openFileInRightDock } from '../../lib/filePreviewNav';
import { layoutSequence, type Point } from '../../lib/surfaces/layoutEngine';
import { requestInsertComposerText } from '../../lib/surfaces/surfaceIpc';
import {
  formatCodeRef,
  SURFACE_COLORS,
  type SequenceMessage,
  type SequenceMessageKind,
  type SequenceParticipant,
  type SequenceParticipantKind,
  type SequenceSpec,
} from '../../lib/surfaces/types';
import {
  CanvasControlsBar,
  CanvasMinimap,
  openChevronPath,
  useCanvasViewport,
  useSurfaceSession,
  type InteractiveSurfaceProps,
  type MinimapItem,
} from './CanvasMinimap';
import { SurfaceCardFrame } from './SurfaceCardFrame';
import { resolveSurfaceIcon, resolveTintClass } from './surfaceIconMap';
import './surfaces-canvas.css';

const MESSAGE_KINDS: SequenceMessageKind[] = ['sync', 'async', 'return', 'self'];
const PARTICIPANT_KINDS: SequenceParticipantKind[] = [
  'service',
  'client',
  'database',
  'external',
  'queue',
  'actor',
];

function defaultParticipantColor(kind?: SequenceParticipantKind) {
  switch (kind) {
    case 'client':
      return 'pink' as const;
    case 'database':
      return 'green' as const;
    case 'queue':
      return 'yellow' as const;
    case 'external':
      return 'gray' as const;
    case 'actor':
      return 'purple' as const;
    default:
      return 'blue' as const;
  }
}

export const SequenceCanvasSurface: React.FC<InteractiveSurfaceProps<'sequence'>> = ({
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
  const layout = useMemo(() => layoutSequence(spec), [spec]);
  const viewport = useCanvasViewport(layout.bounds, { presentation, anchor: 'left-top' });

  const [selectedParticipantId, setSelectedParticipantId] = useState<string | null>(null);
  const [selectedMessageId, setSelectedMessageId] = useState<string | null>(null);
  const [draftMsg, setDraftMsg] = useState<{ fromId: string; start: Point; current: Point } | null>(null);

  const counterRef = useRef(1);
  const makeId = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${counterRef.current++}`;

  const commitSpec = (updater: (curr: SequenceSpec) => SequenceSpec) => {
    session.commit(updater(spec));
  };

  const selectedParticipant = useMemo(
    () => (selectedParticipantId ? spec.participants.find((p) => p.id === selectedParticipantId) ?? null : null),
    [selectedParticipantId, spec.participants]
  );

  const selectedMessage = useMemo(
    () => (selectedMessageId ? spec.messages.find((m) => m.id === selectedMessageId) ?? null : null),
    [selectedMessageId, spec.messages]
  );

  const minimapItems = useMemo<MinimapItem[]>(() => {
    const items: MinimapItem[] = [];
    for (const p of spec.participants) {
      const ll = layout.lifelines.get(p.id);
      if (ll) {
        items.push({
          id: p.id,
          rect: ll.headerRect,
          color: p.color ?? defaultParticipantColor(p.kind),
        });
      }
    }
    return items;
  }, [layout.lifelines, spec.participants]);

  const handleAddParticipant = () => {
    if (viewport.locked) return;
    const id = makeId('part');
    const next: SequenceParticipant = {
      id,
      label: `Service ${spec.participants.length + 1}`,
      kind: 'service',
    };
    commitSpec((curr) => ({ ...curr, participants: [...curr.participants, next] }));
    setSelectedParticipantId(id);
    setSelectedMessageId(null);
  };

  const handleAddMessage = () => {
    if (viewport.locked || spec.participants.length === 0) return;
    const from = spec.participants[0]!.id;
    const to = spec.participants[Math.min(1, spec.participants.length - 1)]!.id;
    const id = makeId('msg');
    const next: SequenceMessage = {
      id,
      from,
      to,
      label: 'request()',
      kind: from === to ? 'self' : 'sync',
    };
    commitSpec((curr) => ({ ...curr, messages: [...curr.messages, next] }));
    setSelectedMessageId(id);
    setSelectedParticipantId(null);
  };

  const handleParticipantDrag = (ev: React.MouseEvent, participant: SequenceParticipant, idx: number) => {
    ev.stopPropagation();
    setSelectedParticipantId(participant.id);
    setSelectedMessageId(null);
    if (viewport.locked || spec.participants.length < 2) return;

    const startX = ev.clientX;
    const onUp = (upEv: MouseEvent) => {
      window.removeEventListener('mouseup', onUp);
      const dx = (upEv.clientX - startX) / viewport.transform.scale;
      const laneShift = Math.round(dx / 176);
      if (laneShift === 0) return;
      const targetIdx = Math.max(0, Math.min(spec.participants.length - 1, idx + laneShift));
      if (targetIdx === idx) return;
      commitSpec((curr) => {
        const list = [...curr.participants];
        const [moved] = list.splice(idx, 1);
        if (moved) list.splice(targetIdx, 0, moved);
        return { ...curr, participants: list };
      });
    };
    window.addEventListener('mouseup', onUp);
  };

  const handleMessageDragReorder = (ev: React.MouseEvent, msg: SequenceMessage, idx: number) => {
    ev.stopPropagation();
    setSelectedMessageId(msg.id);
    setSelectedParticipantId(null);
    if (viewport.locked || spec.messages.length < 2) return;

    const startY = ev.clientY;
    const onUp = (upEv: MouseEvent) => {
      window.removeEventListener('mouseup', onUp);
      const dy = (upEv.clientY - startY) / viewport.transform.scale;
      const rowShift = Math.round(dy / 54);
      if (rowShift === 0) return;
      const targetIdx = Math.max(0, Math.min(spec.messages.length - 1, idx + rowShift));
      if (targetIdx === idx) return;
      commitSpec((curr) => {
        const list = [...curr.messages];
        const [moved] = list.splice(idx, 1);
        if (moved) list.splice(targetIdx, 0, moved);
        return { ...curr, messages: list };
      });
    };
    window.addEventListener('mouseup', onUp);
  };

  const handleLifelineDotMouseDown = (ev: React.MouseEvent, fromId: string, startPt: Point) => {
    ev.stopPropagation();
    if (viewport.locked) return;
    const vpRect = viewport.viewportRef.current?.getBoundingClientRect();
    if (!vpRect) return;

    setDraftMsg({ fromId, start: startPt, current: startPt });
    const toWorld = (clientX: number, clientY: number): Point => ({
      x: (clientX - vpRect.left - viewport.transform.x) / viewport.transform.scale,
      y: (clientY - vpRect.top - viewport.transform.y) / viewport.transform.scale,
    });

    const onMove = (moveEv: MouseEvent) => {
      setDraftMsg((prev) => (prev ? { ...prev, current: toWorld(moveEv.clientX, moveEv.clientY) } : null));
    };
    const onUp = (upEv: MouseEvent) => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      const drop = toWorld(upEv.clientX, upEv.clientY);
      setDraftMsg(null);

      let nearestId: string | null = null;
      let bestDist = 72;
      for (const [id, ll] of layout.lifelines.entries()) {
        const dist = Math.abs(drop.x - ll.x);
        if (dist < bestDist) {
          bestDist = dist;
          nearestId = id;
        }
      }
      if (!nearestId) return;
      const id = makeId('msg');
      const next: SequenceMessage = {
        id,
        from: fromId,
        to: nearestId,
        label: nearestId === fromId ? 'selfCall()' : 'call()',
        kind: nearestId === fromId ? 'self' : 'sync',
      };
      commitSpec((curr) => ({ ...curr, messages: [...curr.messages, next] }));
      setSelectedMessageId(id);
      setSelectedParticipantId(null);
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
        data-testid="sequence-add-participant"
        onClick={handleAddParticipant}
      >
        <UserPlus size={12} aria-hidden="true" />
        <span>{t('addParticipant')}</span>
      </button>
      <button
        type="button"
        className="ks-btn"
        disabled={viewport.locked || spec.participants.length === 0}
        data-testid="sequence-add-message"
        onClick={handleAddMessage}
      >
        <Plus size={12} aria-hidden="true" />
        <span>{t('addMessage')}</span>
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

  return (
    <SurfaceCardFrame
      id={snapshot.id}
      threadId={snapshot.threadId}
      kind="sequence"
      title={snapshot.title}
      version={snapshot.version}
      spec={spec}
      workspacePath={workspacePath}
      metaText={`${spec.participants.length} actors · ${spec.messages.length} messages`}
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
        data-testid="sequence-viewport"
        onWheel={viewport.handleWheel}
        onMouseDown={(ev) => {
          if (ev.button !== 0) return;
          setSelectedParticipantId(null);
          setSelectedMessageId(null);
          viewport.startBackgroundPan(ev);
        }}
      >
        <div
          className="ksc-world"
          style={{
            transform: `translate(${viewport.transform.x}px, ${viewport.transform.y}px) scale(${viewport.transform.scale})`,
          }}
        >
          {/* Fragments */}
          {layout.fragments.map((frag) => (
            <div
              key={frag.id}
              className="ksc-seq-fragment ks-tint--purple"
              data-testid={`sequence-fragment-${frag.id}`}
              style={{
                left: frag.rect.x,
                top: frag.rect.y,
                width: frag.rect.w,
                height: frag.rect.h,
              }}
            >
              <span className="ksc-seq-fragment__badge">
                {frag.kind} {frag.label}
              </span>
              {frag.dividers.map((div, dIdx) => (
                <div
                  key={dIdx}
                  className="ksc-seq-fragment__divider"
                  style={{ top: div.y - frag.rect.y }}
                >
                  [{div.label}]
                </div>
              ))}
            </div>
          ))}

          {/* SVG Lifelines, Activations, Message Arrows */}
          <svg
            className="ksc-svg-layer"
            width={Math.max(1, layout.bounds.w)}
            height={Math.max(1, layout.bounds.h)}
          >
            {spec.participants.map((p) => {
              const ll = layout.lifelines.get(p.id);
              if (!ll) return null;
              return (
                <line
                  key={`ll-${p.id}`}
                  className={`ksc-seq-lifeline ${resolveTintClass(p.color ?? defaultParticipantColor(p.kind))}`}
                  x1={ll.x}
                  y1={ll.lifelineTop}
                  x2={ll.x}
                  y2={ll.lifelineBottom}
                />
              );
            })}

            {layout.activations.map((act, idx) => (
              <rect
                key={`act-${act.participant}-${idx}`}
                className="ksc-seq-activation"
                x={act.x}
                y={act.y}
                width={act.w}
                height={act.h}
              />
            ))}

            {layout.messages.map((ml) => {
              const msg = spec.messages[ml.index];
              if (!msg) return null;
              const isSel = selectedMessageId === msg.id;
              const kind = msg.kind ?? (ml.isSelf ? 'self' : 'sync');
              const isDashed = kind === 'return' || kind === 'async';
              const d = ml.isSelf
                ? `M ${ml.fromX} ${ml.y} L ${ml.fromX + 46} ${ml.y} L ${ml.fromX + 46} ${ml.y + 24} L ${ml.fromX} ${ml.y + 24}`
                : `M ${ml.fromX} ${ml.y} L ${ml.toX} ${ml.y}`;
              const tip: Point = ml.isSelf ? { x: ml.fromX, y: ml.y + 24 } : { x: ml.toX, y: ml.y };
              const dir: Point = ml.isSelf
                ? { x: -1, y: 0 }
                : { x: ml.toX >= ml.fromX ? 1 : -1, y: 0 };

              return (
                <g key={msg.id} data-testid={`sequence-message-${msg.id}`}>
                  <path
                    className={`ksc-edge-path${kind === 'async' ? ' ksc-edge-path--animated' : ''}${isDashed && kind !== 'async' ? ' ksc-edge-path--dependency' : ''}${isSel ? ' ksc-edge-path--selected' : ''}`}
                    d={d}
                  />
                  <path
                    className={`ksc-edge-chevron${isSel ? ' ksc-edge-chevron--selected' : ''}`}
                    d={openChevronPath(tip, dir, 7)}
                  />
                  <path
                    className="ksc-svg-hit"
                    d={d}
                    onMouseDown={(ev) => handleMessageDragReorder(ev, msg, ml.index)}
                  />
                </g>
              );
            })}

            {draftMsg ? (
              <path
                className="ksc-edge-path ksc-edge-path--draft"
                d={`M ${draftMsg.start.x} ${draftMsg.start.y} L ${draftMsg.current.x} ${draftMsg.current.y}`}
              />
            ) : null}
          </svg>

          {/* Message Label Pills */}
          {layout.messages.map((ml) => {
            const msg = spec.messages[ml.index];
            if (!msg) return null;
            const isSel = selectedMessageId === msg.id;
            const lx = ml.isSelf ? ml.fromX + 52 : (ml.fromX + ml.toX) / 2;
            const ly = ml.isSelf ? ml.y + 12 : ml.y - 12;
            return (
              <div
                key={`mlbl-${msg.id}`}
                className={`ksc-edge-label${isSel ? ' ksc-edge-label--selected' : ''}`}
                data-testid={`sequence-msg-label-${msg.id}`}
                style={{ left: lx, top: ly }}
                onMouseDown={(ev) => handleMessageDragReorder(ev, msg, ml.index)}
              >
                {msg.label}
              </div>
            );
          })}

          {/* Participant Header Cards + Lifeline Connect Dots */}
          {spec.participants.map((p, idx) => {
            const ll = layout.lifelines.get(p.id);
            if (!ll) return null;
            const isSel = selectedParticipantId === p.id;
            const tint = p.color ?? defaultParticipantColor(p.kind);
            const IconComp = resolveSurfaceIcon(p.kind ?? 'service');
            const dotY = Math.min(ll.lifelineBottom - 16, ll.lifelineTop + 26);

            return (
              <React.Fragment key={p.id}>
                <div
                  className={`ksc-seq-header ${resolveTintClass(tint)}${isSel ? ' ksc-seq-header--selected' : ''}`}
                  data-testid={`sequence-participant-${p.id}`}
                  style={{
                    left: ll.headerRect.x,
                    top: ll.headerRect.y,
                    width: ll.headerRect.w,
                    height: ll.headerRect.h,
                  }}
                  onMouseDown={(ev) => handleParticipantDrag(ev, p, idx)}
                >
                  <span className="ksc-node__icon">
                    <IconComp size={13} aria-hidden="true" />
                  </span>
                  <span className="ksc-node__label" title={p.label}>
                    {p.label}
                  </span>
                </div>

                {!viewport.locked ? (
                  <button
                    type="button"
                    className="ksc-seq-dot"
                    style={{ left: ll.x, top: dotY }}
                    title={`Drag from ${p.label} to create message`}
                    aria-label={`Drag message from ${p.label}`}
                    data-testid={`sequence-dot-${p.id}`}
                    onMouseDown={(ev) =>
                      handleLifelineDotMouseDown(ev, p.id, { x: ll.x, y: dotY })
                    }
                  />
                ) : null}
              </React.Fragment>
            );
          })}
        </div>

        {/* Floating Inspector for Selected Participant or Message */}
        {selectedMessage || selectedParticipant ? (
          <aside
            className="ksc-inspector"
            data-testid="sequence-inspector"
            onMouseDown={(ev) => ev.stopPropagation()}
          >
            <div className="ksc-inspector__head">
              <span>{t('inspectorTitle')}</span>
              <button
                type="button"
                className="ks-icon-btn"
                aria-label="Close inspector"
                onClick={() => {
                  setSelectedMessageId(null);
                  setSelectedParticipantId(null);
                }}
              >
                <X size={13} aria-hidden="true" />
              </button>
            </div>
            <div className="ksc-inspector__body">
              {selectedMessage ? (
                <>
                  <label className="ksc-field">
                    <span className="ksc-field__label">{t('inspectorLabel')}</span>
                    <input
                      type="text"
                      className="ksc-field__input"
                      disabled={viewport.locked}
                      data-testid="sequence-msg-label-input"
                      value={selectedMessage.label}
                      onChange={(ev) =>
                        commitSpec((curr) => ({
                          ...curr,
                          messages: curr.messages.map((m) =>
                            m.id === selectedMessage.id ? { ...m, label: ev.target.value } : m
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
                      data-testid="sequence-msg-kind-select"
                      value={selectedMessage.kind ?? 'sync'}
                      onChange={(ev) =>
                        commitSpec((curr) => ({
                          ...curr,
                          messages: curr.messages.map((m) =>
                            m.id === selectedMessage.id
                              ? { ...m, kind: ev.target.value as SequenceMessageKind }
                              : m
                          ),
                        }))
                      }
                    >
                      {MESSAGE_KINDS.map((k) => (
                        <option key={k} value={k}>
                          {k}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="ksc-inspector__actions">
                    <button
                      type="button"
                      className="ks-btn"
                      data-testid="sequence-ask-btn"
                      onClick={() =>
                        requestInsertComposerText({
                          threadId: snapshot.threadId,
                          text: `Regarding sequence message "${selectedMessage.label}" (${selectedMessage.from} -> ${selectedMessage.to}) in "${snapshot.title}": `,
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
                      data-testid="sequence-delete-btn"
                      onClick={() => {
                        commitSpec((curr) => ({
                          ...curr,
                          messages: curr.messages.filter((m) => m.id !== selectedMessage.id),
                        }));
                        setSelectedMessageId(null);
                      }}
                    >
                      <Trash2 size={12} aria-hidden="true" />
                      <span>{t('inspectorDelete')}</span>
                    </button>
                  </div>
                </>
              ) : null}

              {selectedParticipant ? (
                <>
                  <label className="ksc-field">
                    <span className="ksc-field__label">{t('inspectorLabel')}</span>
                    <input
                      type="text"
                      className="ksc-field__input"
                      disabled={viewport.locked}
                      data-testid="sequence-part-label-input"
                      value={selectedParticipant.label}
                      onChange={(ev) =>
                        commitSpec((curr) => ({
                          ...curr,
                          participants: curr.participants.map((p) =>
                            p.id === selectedParticipant.id ? { ...p, label: ev.target.value } : p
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
                      value={selectedParticipant.kind ?? 'service'}
                      onChange={(ev) =>
                        commitSpec((curr) => ({
                          ...curr,
                          participants: curr.participants.map((p) =>
                            p.id === selectedParticipant.id
                              ? { ...p, kind: ev.target.value as SequenceParticipantKind }
                              : p
                          ),
                        }))
                      }
                    >
                      {PARTICIPANT_KINDS.map((k) => (
                        <option key={k} value={k}>
                          {k}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="ksc-field">
                    <span className="ksc-field__label">{t('inspectorColor')}</span>
                    <div className="ksc-swatches">
                      {SURFACE_COLORS.map((c) => (
                        <button
                          key={c}
                          type="button"
                          disabled={viewport.locked}
                          className={`ksc-swatch ${resolveTintClass(c)}${selectedParticipant.color === c ? ' ksc-swatch--active' : ''}`}
                          onClick={() =>
                            commitSpec((curr) => ({
                              ...curr,
                              participants: curr.participants.map((p) =>
                                p.id === selectedParticipant.id ? { ...p, color: c } : p
                              ),
                            }))
                          }
                        />
                      ))}
                    </div>
                  </div>
                  {selectedParticipant.ref ? (
                    <button
                      type="button"
                      className="ks-code-ref"
                      onClick={() =>
                        openFileInRightDock({
                          candidate: selectedParticipant.ref!.path,
                          workspaceId,
                          line: selectedParticipant.ref!.line,
                        })
                      }
                    >
                      <ExternalLink size={11} aria-hidden="true" />
                      <span>{formatCodeRef(selectedParticipant.ref)}</span>
                    </button>
                  ) : null}
                  <div className="ksc-inspector__actions">
                    <button
                      type="button"
                      className="ks-btn"
                      data-testid="sequence-ask-btn"
                      onClick={() =>
                        requestInsertComposerText({
                          threadId: snapshot.threadId,
                          text: `Regarding participant "${selectedParticipant.label}" in "${snapshot.title}": `,
                        })
                      }
                    >
                      <ArrowRight size={12} aria-hidden="true" />
                      <span>{t('askAboutThis')}</span>
                    </button>
                    <button
                      type="button"
                      className="ks-btn ks-btn--danger"
                      disabled={viewport.locked}
                      onClick={() => {
                        commitSpec((curr) => ({
                          ...curr,
                          participants: curr.participants.filter((p) => p.id !== selectedParticipant.id),
                          messages: curr.messages.filter(
                            (m) => m.from !== selectedParticipant.id && m.to !== selectedParticipant.id
                          ),
                        }));
                        setSelectedParticipantId(null);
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
