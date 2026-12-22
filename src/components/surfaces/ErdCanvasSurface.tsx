import React, { useMemo, useRef, useState } from 'react';
import {
  Database,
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
import { layoutErd, type Point, type Rect } from '../../lib/surfaces/layoutEngine';
import { requestInsertComposerText } from '../../lib/surfaces/surfaceIpc';
import {
  formatCodeRef,
  SURFACE_COLORS,
  type ErdCardinality,
  type ErdColumn,
  type ErdRelation,
  type ErdSpec,
  type ErdTable,
} from '../../lib/surfaces/types';
import {
  CanvasControlsBar,
  CanvasMinimap,
  snapGrid,
  useCanvasViewport,
  useSurfaceSession,
  type InteractiveSurfaceProps,
  type MinimapItem,
} from './CanvasMinimap';
import { SurfaceCardFrame } from './SurfaceCardFrame';
import { resolveTintClass } from './surfaceIconMap';
import './surfaces-canvas.css';

const CARDINALITIES: ErdCardinality[] = ['1-1', '1-n', 'n-1', 'n-n'];

function crowsFootPath(pt: Point, dir: Point, many: boolean): string {
  // dir points outward from the table border into the connector line
  const ox = dir.x;
  const oy = dir.y;
  const px = -oy;
  const py = ox;
  const tickBaseX = pt.x + ox * 9;
  const tickBaseY = pt.y + oy * 9;
  if (!many) {
    // Single perpendicular bar ("one")
    const x1 = tickBaseX + px * 6;
    const y1 = tickBaseY + py * 6;
    const x2 = tickBaseX - px * 6;
    const y2 = tickBaseY - py * 6;
    return `M ${x1} ${y1} L ${x2} ${y2}`;
  }
  // Crow's-foot fan ("many") from tickBase back to table edge
  const tx1 = pt.x + px * 7;
  const ty1 = pt.y + py * 7;
  const tx2 = pt.x - px * 7;
  const ty2 = pt.y - py * 7;
  return `M ${tickBaseX} ${tickBaseY} L ${tx1} ${ty1} M ${tickBaseX} ${tickBaseY} L ${tx2} ${ty2} M ${tickBaseX} ${tickBaseY} L ${pt.x} ${pt.y}`;
}

function pointInRect(px: number, py: number, r: Rect): boolean {
  return px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h;
}

export const ErdCanvasSurface: React.FC<InteractiveSurfaceProps<'erd'>> = ({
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
  const layout = useMemo(() => layoutErd(spec), [spec]);
  const viewport = useCanvasViewport(layout.bounds, { presentation, anchor: 'left-top' });

  const [selectedTableId, setSelectedTableId] = useState<string | null>(null);
  const [selectedRelId, setSelectedRelId] = useState<string | null>(null);
  const [dragPreview, setDragPreview] = useState<Map<string, Point>>(new Map());
  const [draftRel, setDraftRel] = useState<{
    fromTable: string;
    fromColumn: string;
    start: Point;
    current: Point;
  } | null>(null);

  const counterRef = useRef(1);
  const makeId = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${counterRef.current++}`;

  const commitSpec = (updater: (curr: ErdSpec) => ErdSpec) => {
    session.commit(updater(spec));
  };

  const selectedTable = useMemo(
    () => (selectedTableId ? spec.tables.find((tb) => tb.id === selectedTableId) ?? null : null),
    [selectedTableId, spec.tables]
  );

  const selectedRelation = useMemo(
    () => (selectedRelId ? spec.relations.find((r) => r.id === selectedRelId) ?? null : null),
    [selectedRelId, spec.relations]
  );

  const minimapItems = useMemo<MinimapItem[]>(() => {
    const items: MinimapItem[] = [];
    for (const tb of spec.tables) {
      const rect = layout.tables.get(tb.id);
      if (rect) {
        items.push({ id: tb.id, rect, color: tb.color ?? 'blue' });
      }
    }
    return items;
  }, [layout.tables, spec.tables]);

  const handleAddTable = () => {
    if (viewport.locked) return;
    const id = makeId('tbl');
    const wx = snapGrid((viewport.viewportSize.width / 2 - viewport.transform.x) / viewport.transform.scale - 120);
    const wy = snapGrid((viewport.viewportSize.height / 2 - viewport.transform.y) / viewport.transform.scale - 60);
    const next: ErdTable = {
      id,
      label: `table_${spec.tables.length + 1}`,
      x: wx,
      y: wy,
      color: 'blue',
      columns: [
        { name: 'id', type: 'uuid', pk: true },
        { name: 'created_at', type: 'timestamptz' },
      ],
    };
    commitSpec((curr) => ({ ...curr, tables: [...curr.tables, next] }));
    setSelectedTableId(id);
    setSelectedRelId(null);
  };

  const handleTableDrag = (ev: React.MouseEvent, table: ErdTable) => {
    ev.stopPropagation();
    setSelectedTableId(table.id);
    setSelectedRelId(null);
    if (viewport.locked) return;

    const baseRect = layout.tables.get(table.id);
    if (!baseRect) return;
    const startX = ev.clientX;
    const startY = ev.clientY;
    let moved = false;

    const onMove = (moveEv: MouseEvent) => {
      const dx = (moveEv.clientX - startX) / viewport.transform.scale;
      const dy = (moveEv.clientY - startY) / viewport.transform.scale;
      if (Math.hypot(dx, dy) >= 3) moved = true;
      setDragPreview(new Map([[table.id, { x: snapGrid(baseRect.x + dx), y: snapGrid(baseRect.y + dy) }]]));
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
        tables: curr.tables.map((tb) =>
          tb.id === table.id
            ? { ...tb, x: snapGrid(baseRect.x + dx), y: snapGrid(baseRect.y + dy) }
            : tb
        ),
      }));
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleColumnConnect = (
    ev: React.MouseEvent,
    tableId: string,
    columnName: string,
    anchor: Point
  ) => {
    ev.stopPropagation();
    if (viewport.locked) return;
    const vpRect = viewport.viewportRef.current?.getBoundingClientRect();
    if (!vpRect) return;

    setDraftRel({ fromTable: tableId, fromColumn: columnName, start: anchor, current: anchor });
    const toWorld = (cx: number, cy: number): Point => ({
      x: (cx - vpRect.left - viewport.transform.x) / viewport.transform.scale,
      y: (cy - vpRect.top - viewport.transform.y) / viewport.transform.scale,
    });

    const onMove = (moveEv: MouseEvent) => {
      setDraftRel((prev) => (prev ? { ...prev, current: toWorld(moveEv.clientX, moveEv.clientY) } : null));
    };
    const onUp = (upEv: MouseEvent) => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      const drop = toWorld(upEv.clientX, upEv.clientY);
      setDraftRel(null);

      let targetTable: ErdTable | null = null;
      for (const tb of spec.tables) {
        if (tb.id === tableId) continue;
        const r = layout.tables.get(tb.id);
        if (r && pointInRect(drop.x, drop.y, r)) {
          targetTable = tb;
          break;
        }
      }
      if (!targetTable) return;

      // Pick nearest column on target table
      const anchors = layout.columnAnchors.get(targetTable.id);
      let bestCol = targetTable.columns[0]?.name;
      let bestDist = Infinity;
      if (anchors) {
        for (const [colName, colAnchor] of anchors.entries()) {
          const d = Math.abs(drop.y - colAnchor.y);
          if (d < bestDist) {
            bestDist = d;
            bestCol = colName;
          }
        }
      }

      const relId = makeId('rel');
      const nextRel: ErdRelation = {
        id: relId,
        from: tableId,
        fromColumn: columnName,
        to: targetTable.id,
        toColumn: bestCol,
        cardinality: '1-n',
      };
      commitSpec((curr) => ({ ...curr, relations: [...curr.relations, nextRel] }));
      setSelectedRelId(relId);
      setSelectedTableId(null);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const updateTableColumn = (tableId: string, colIndex: number, patch: Partial<ErdColumn>) => {
    if (viewport.locked) return;
    commitSpec((curr) => ({
      ...curr,
      tables: curr.tables.map((tb) =>
        tb.id === tableId
          ? {
              ...tb,
              columns: tb.columns.map((c, idx) => (idx === colIndex ? { ...c, ...patch } : c)),
            }
          : tb
      ),
    }));
  };

  const toolbarExtra = (
    <>
      <button
        type="button"
        className="ks-btn"
        disabled={viewport.locked}
        data-testid="erd-add-table"
        onClick={handleAddTable}
      >
        <Plus size={12} aria-hidden="true" />
        <span>{t('addTable')}</span>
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
      kind="erd"
      title={snapshot.title}
      version={snapshot.version}
      spec={spec}
      workspacePath={workspacePath}
      metaText={`${spec.tables.length} tables · ${spec.relations.length} relations`}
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
        data-testid="erd-viewport"
        onWheel={viewport.handleWheel}
        onMouseDown={(ev) => {
          if (ev.button !== 0) return;
          setSelectedTableId(null);
          setSelectedRelId(null);
          viewport.startBackgroundPan(ev);
        }}
      >
        <div
          className="ksc-world"
          style={{
            transform: `translate(${viewport.transform.x}px, ${viewport.transform.y}px) scale(${viewport.transform.scale})`,
          }}
        >
          {/* SVG Crow's-Foot Relations */}
          <svg
            className="ksc-svg-layer"
            width={Math.max(1, layout.bounds.w + Math.abs(layout.bounds.x))}
            height={Math.max(1, layout.bounds.h + Math.abs(layout.bounds.y))}
          >
            {spec.relations.map((rel) => {
              const route = layout.relations.get(rel.id);
              if (!route) return null;
              const isSel = selectedRelId === rel.id;
              const startMany = rel.cardinality === 'n-1' || rel.cardinality === 'n-n';
              const endMany = rel.cardinality === '1-n' || rel.cardinality === 'n-n';
              return (
                <g key={rel.id} data-testid={`erd-relation-${rel.id}`}>
                  <path
                    className={`ksc-edge-path${isSel ? ' ksc-edge-path--selected' : ''}`}
                    d={route.d}
                  />
                  <path
                    className={`ksc-edge-chevron${isSel ? ' ksc-edge-chevron--selected' : ''}`}
                    d={crowsFootPath(route.start, route.startDir, startMany)}
                  />
                  <path
                    className={`ksc-edge-chevron${isSel ? ' ksc-edge-chevron--selected' : ''}`}
                    d={crowsFootPath(route.end, route.endDir, endMany)}
                  />
                  <path
                    className="ksc-svg-hit"
                    d={route.d}
                    onMouseDown={(ev) => {
                      ev.stopPropagation();
                      setSelectedRelId(rel.id);
                      setSelectedTableId(null);
                    }}
                  />
                </g>
              );
            })}
            {draftRel ? (
              <path
                className="ksc-edge-path ksc-edge-path--draft"
                d={`M ${draftRel.start.x} ${draftRel.start.y} L ${draftRel.current.x} ${draftRel.current.y}`}
              />
            ) : null}
          </svg>

          {/* Relation Cardinality Labels */}
          {spec.relations.map((rel) => {
            const route = layout.relations.get(rel.id);
            if (!route) return null;
            const isSel = selectedRelId === rel.id;
            return (
              <div
                key={`rlbl-${rel.id}`}
                className={`ksc-edge-label${isSel ? ' ksc-edge-label--selected' : ''}`}
                data-testid={`erd-rel-label-${rel.id}`}
                style={{ left: route.labelPos.x, top: route.labelPos.y }}
                onMouseDown={(ev) => {
                  ev.stopPropagation();
                  setSelectedRelId(rel.id);
                  setSelectedTableId(null);
                }}
              >
                {rel.label ? `${rel.label} · ${rel.cardinality}` : rel.cardinality}
              </div>
            );
          })}

          {/* Table Cards */}
          {spec.tables.map((table) => {
            const baseRect = layout.tables.get(table.id);
            if (!baseRect) return null;
            const preview = dragPreview.get(table.id);
            const rect = preview ? { ...baseRect, x: preview.x, y: preview.y } : baseRect;
            const isSel = selectedTableId === table.id;
            const anchors = layout.columnAnchors.get(table.id);

            return (
              <div
                key={table.id}
                className={`ksc-erd-table ${resolveTintClass(table.color, 'blue')}${isSel ? ' ksc-erd-table--selected' : ''}`}
                data-testid={`erd-table-${table.id}`}
                style={{ left: rect.x, top: rect.y, width: rect.w }}
                onMouseDown={(ev) => {
                  ev.stopPropagation();
                  setSelectedTableId(table.id);
                  setSelectedRelId(null);
                }}
              >
                <div
                  className="ksc-erd-table__header"
                  onMouseDown={(ev) => handleTableDrag(ev, table)}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                    <Database size={13} aria-hidden="true" />
                    <span className="ksc-node__label">{table.label}</span>
                  </span>
                  {table.ref ? (
                    <button
                      type="button"
                      className="ks-code-ref"
                      data-testid={`erd-table-ref-${table.id}`}
                      title={t('openCodeRef', { ref: formatCodeRef(table.ref) })}
                      onMouseDown={(ev) => ev.stopPropagation()}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        openFileInRightDock({
                          candidate: table.ref!.path,
                          workspaceId,
                          line: table.ref!.line,
                        });
                      }}
                    >
                      <ExternalLink size={10} aria-hidden="true" />
                    </button>
                  ) : null}
                </div>

                <div>
                  {table.columns.map((col, cIdx) => {
                    const colAnchor = anchors?.get(col.name);
                    return (
                      <div key={`${col.name}-${cIdx}`} className="ksc-erd-col">
                        <span className="ksc-erd-col__left">
                          {col.pk ? <span className="ksc-erd-badge ksc-erd-badge--pk">PK</span> : null}
                          {col.fk ? <span className="ksc-erd-badge ksc-erd-badge--fk">FK</span> : null}
                          {col.unique ? <span className="ksc-erd-badge ksc-erd-badge--uq">UQ</span> : null}
                          {col.nullable ? <span className="ksc-erd-badge ksc-erd-badge--null">NULL</span> : null}
                          <span className="ksc-erd-col__name">{col.name}</span>
                        </span>
                        {col.type ? <span className="ksc-erd-col__type">{col.type}</span> : null}

                        {!viewport.locked && colAnchor ? (
                          <button
                            type="button"
                            className="ksc-handle ksc-handle--right ksc-handle--visible"
                            aria-label={`Connect column ${table.label}.${col.name}`}
                            data-testid={`erd-col-handle-${table.id}-${col.name}`}
                            onMouseDown={(ev) =>
                              handleColumnConnect(ev, table.id, col.name, colAnchor.right)
                            }
                          />
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>

        {/* Floating Inspector for Selected Table or Relation */}
        {selectedTable || selectedRelation ? (
          <aside
            className="ksc-inspector"
            data-testid="erd-inspector"
            onMouseDown={(ev) => ev.stopPropagation()}
          >
            <div className="ksc-inspector__head">
              <span>{t('inspectorTitle')}</span>
              <button
                type="button"
                className="ks-icon-btn"
                aria-label="Close inspector"
                onClick={() => {
                  setSelectedTableId(null);
                  setSelectedRelId(null);
                }}
              >
                <X size={13} aria-hidden="true" />
              </button>
            </div>
            <div className="ksc-inspector__body">
              {selectedTable ? (
                <>
                  <label className="ksc-field">
                    <span className="ksc-field__label">{t('inspectorLabel')}</span>
                    <input
                      type="text"
                      className="ksc-field__input"
                      disabled={viewport.locked}
                      data-testid="erd-table-label-input"
                      value={selectedTable.label}
                      onChange={(ev) =>
                        commitSpec((curr) => ({
                          ...curr,
                          tables: curr.tables.map((tb) =>
                            tb.id === selectedTable.id ? { ...tb, label: ev.target.value } : tb
                          ),
                        }))
                      }
                    />
                  </label>

                  <div className="ksc-field">
                    <span className="ksc-field__label">{t('inspectorColor')}</span>
                    <div className="ksc-swatches">
                      {SURFACE_COLORS.map((c) => (
                        <button
                          key={c}
                          type="button"
                          disabled={viewport.locked}
                          className={`ksc-swatch ${resolveTintClass(c)}${selectedTable.color === c ? ' ksc-swatch--active' : ''}`}
                          onClick={() =>
                            commitSpec((curr) => ({
                              ...curr,
                              tables: curr.tables.map((tb) =>
                                tb.id === selectedTable.id ? { ...tb, color: c } : tb
                              ),
                            }))
                          }
                        />
                      ))}
                    </div>
                  </div>

                  <div className="ksc-field">
                    <span className="ksc-field__label">Columns</span>
                    {selectedTable.columns.map((col, idx) => (
                      <div key={idx} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                        <input
                          type="text"
                          className="ksc-field__input"
                          disabled={viewport.locked}
                          data-testid={`erd-col-name-${idx}`}
                          value={col.name}
                          onChange={(ev) =>
                            updateTableColumn(selectedTable.id, idx, { name: ev.target.value })
                          }
                        />
                        <button
                          type="button"
                          className={`ks-icon-btn${col.pk ? ' ks-icon-btn--active' : ''}`}
                          disabled={viewport.locked}
                          title="Toggle PK"
                          data-testid={`erd-col-pk-${idx}`}
                          onClick={() => updateTableColumn(selectedTable.id, idx, { pk: !col.pk })}
                        >
                          PK
                        </button>
                        <button
                          type="button"
                          className={`ks-icon-btn${col.nullable ? ' ks-icon-btn--active' : ''}`}
                          disabled={viewport.locked}
                          title="Toggle Nullable"
                          onClick={() =>
                            updateTableColumn(selectedTable.id, idx, { nullable: !col.nullable })
                          }
                        >
                          ?
                        </button>
                        <button
                          type="button"
                          className={`ks-icon-btn${col.unique ? ' ks-icon-btn--active' : ''}`}
                          disabled={viewport.locked}
                          title="Toggle Unique"
                          onClick={() =>
                            updateTableColumn(selectedTable.id, idx, { unique: !col.unique })
                          }
                        >
                          U
                        </button>
                        <button
                          type="button"
                          className="ks-icon-btn"
                          disabled={viewport.locked}
                          aria-label={`Delete column ${col.name}`}
                          onClick={() =>
                            commitSpec((curr) => ({
                              ...curr,
                              tables: curr.tables.map((tb) =>
                                tb.id === selectedTable.id
                                  ? { ...tb, columns: tb.columns.filter((_, i) => i !== idx) }
                                  : tb
                              ),
                            }))
                          }
                        >
                          <Trash2 size={11} aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                    <button
                      type="button"
                      className="ks-btn"
                      disabled={viewport.locked}
                      data-testid="erd-add-column"
                      onClick={() =>
                        commitSpec((curr) => ({
                          ...curr,
                          tables: curr.tables.map((tb) =>
                            tb.id === selectedTable.id
                              ? {
                                  ...tb,
                                  columns: [
                                    ...tb.columns,
                                    { name: `col_${tb.columns.length + 1}`, type: 'text' },
                                  ],
                                }
                              : tb
                          ),
                        }))
                      }
                    >
                      <Plus size={12} aria-hidden="true" />
                      <span>{t('addColumn')}</span>
                    </button>
                  </div>

                  <div className="ksc-inspector__actions">
                    <button
                      type="button"
                      className="ks-btn"
                      data-testid="erd-ask-btn"
                      onClick={() =>
                        requestInsertComposerText({
                          threadId: snapshot.threadId,
                          text: `Regarding table "${selectedTable.label}" in "${snapshot.title}": `,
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
                      data-testid="erd-delete-btn"
                      onClick={() => {
                        commitSpec((curr) => ({
                          ...curr,
                          tables: curr.tables.filter((tb) => tb.id !== selectedTable.id),
                          relations: curr.relations.filter(
                            (r) => r.from !== selectedTable.id && r.to !== selectedTable.id
                          ),
                        }));
                        setSelectedTableId(null);
                      }}
                    >
                      <Trash2 size={12} aria-hidden="true" />
                      <span>{t('inspectorDelete')}</span>
                    </button>
                  </div>
                </>
              ) : null}

              {selectedRelation ? (
                <>
                  <label className="ksc-field">
                    <span className="ksc-field__label">Cardinality</span>
                    <select
                      className="ksc-field__select"
                      disabled={viewport.locked}
                      data-testid="erd-rel-cardinality"
                      value={selectedRelation.cardinality}
                      onChange={(ev) =>
                        commitSpec((curr) => ({
                          ...curr,
                          relations: curr.relations.map((r) =>
                            r.id === selectedRelation.id
                              ? { ...r, cardinality: ev.target.value as ErdCardinality }
                              : r
                          ),
                        }))
                      }
                    >
                      {CARDINALITIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="ksc-field">
                    <span className="ksc-field__label">{t('inspectorLabel')}</span>
                    <input
                      type="text"
                      className="ksc-field__input"
                      disabled={viewport.locked}
                      value={selectedRelation.label ?? ''}
                      onChange={(ev) =>
                        commitSpec((curr) => ({
                          ...curr,
                          relations: curr.relations.map((r) =>
                            r.id === selectedRelation.id
                              ? { ...r, label: ev.target.value || undefined }
                              : r
                          ),
                        }))
                      }
                    />
                  </label>
                  <div className="ksc-inspector__actions">
                    <button
                      type="button"
                      className="ks-btn"
                      data-testid="erd-ask-btn"
                      onClick={() =>
                        requestInsertComposerText({
                          threadId: snapshot.threadId,
                          text: `Regarding relation ${selectedRelation.from} (${selectedRelation.cardinality}) ${selectedRelation.to} in "${snapshot.title}": `,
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
                          relations: curr.relations.filter((r) => r.id !== selectedRelation.id),
                        }));
                        setSelectedRelId(null);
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
