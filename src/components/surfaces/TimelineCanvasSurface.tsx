import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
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
import {
  formatUtcDay,
  layoutTimeline,
  parseUtcDay,
} from '../../lib/surfaces/layoutEngine';
import { requestInsertComposerText } from '../../lib/surfaces/surfaceIpc';
import {
  formatCodeRef,
  SURFACE_COLORS,
  type TimelineSpec,
  type TimelineTask,
} from '../../lib/surfaces/types';
import {
  CanvasControlsBar,
  openChevronPath,
  useCanvasViewport,
  useSurfaceSession,
  type InteractiveSurfaceProps,
} from './CanvasMinimap';
import { SurfaceCardFrame } from './SurfaceCardFrame';
import { resolveTintClass } from './surfaceIconMap';
import './surfaces-canvas.css';

function shortDayLabel(dayIndex: number): string {
  const iso = formatUtcDay(dayIndex);
  return iso.slice(5); // MM-DD
}

export const TimelineCanvasSurface: React.FC<InteractiveSurfaceProps<'timeline'>> = ({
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
  const layout = useMemo(() => layoutTimeline(spec), [spec]);
  const viewport = useCanvasViewport(layout.bounds, { presentation, anchor: 'left-top' });

  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [dragDeltaDays, setDragDeltaDays] = useState<{
    id: string;
    mode: 'move' | 'resize';
    delta: number;
  } | null>(null);

  const counterRef = useRef(1);
  const makeId = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${counterRef.current++}`;

  const commitSpec = (updater: (curr: TimelineSpec) => TimelineSpec) => {
    session.commit(updater(spec));
  };

  const selectedTask = useMemo(
    () => (selectedTaskId ? spec.tasks.find((tk) => tk.id === selectedTaskId) ?? null : null),
    [selectedTaskId, spec.tasks]
  );

  const todayX = useMemo(() => {
    const todayDay = spec.today
      ? parseUtcDay(spec.today)
      : Math.floor(Date.now() / 86_400_000);
    if (todayDay < layout.minDay || todayDay > layout.maxDay) return null;
    return layout.dayToX(todayDay) + layout.dayWidth / 2;
  }, [layout, spec.today]);

  const handleAddTask = () => {
    if (viewport.locked) return;
    const id = makeId('task');
    const startDay = layout.maxDay;
    const next: TimelineTask = {
      id,
      label: `Task ${spec.tasks.length + 1}`,
      start: formatUtcDay(startDay),
      end: formatUtcDay(startDay + 2),
      progress: 0,
      color: 'blue',
    };
    commitSpec((curr) => ({ ...curr, tasks: [...curr.tasks, next] }));
    setSelectedTaskId(id);
  };

  const handleBarDrag = (
    ev: React.MouseEvent,
    task: TimelineTask,
    mode: 'move' | 'resize'
  ) => {
    ev.stopPropagation();
    setSelectedTaskId(task.id);
    if (viewport.locked) return;

    const startClientX = ev.clientX;
    const origStart = parseUtcDay(task.start);
    const origEnd = Math.max(origStart, parseUtcDay(task.end));

    const computeDelta = (clientX: number): number => {
      const dxWorld = (clientX - startClientX) / viewport.transform.scale;
      return Math.round(dxWorld / layout.dayWidth);
    };

    const onMove = (moveEv: MouseEvent) => {
      setDragDeltaDays({ id: task.id, mode, delta: computeDelta(moveEv.clientX) });
    };

    const onUp = (upEv: MouseEvent) => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      const delta = computeDelta(upEv.clientX);
      setDragDeltaDays(null);
      if (delta === 0) return;

      commitSpec((curr) => ({
        ...curr,
        tasks: curr.tasks.map((tk) => {
          if (tk.id !== task.id) return tk;
          if (mode === 'move') {
            return {
              ...tk,
              start: formatUtcDay(origStart + delta),
              end: formatUtcDay(origEnd + delta),
            };
          }
          const nextEnd = Math.max(origStart, origEnd + delta);
          return {
            ...tk,
            end: formatUtcDay(nextEnd),
          };
        }),
      }));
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
        data-testid="timeline-add-task"
        onClick={handleAddTask}
      >
        <Plus size={12} aria-hidden="true" />
        <span>{t('addTask')}</span>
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

  const dayStep = layout.totalDays > 24 ? 3 : layout.totalDays > 12 ? 2 : 1;

  return (
    <SurfaceCardFrame
      id={snapshot.id}
      threadId={snapshot.threadId}
      kind="timeline"
      title={snapshot.title}
      version={snapshot.version}
      spec={spec}
      workspacePath={workspacePath}
      metaText={`${spec.tasks.length} tasks · ${layout.totalDays}d`}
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
        data-testid="timeline-viewport"
        onWheel={viewport.handleWheel}
        onMouseDown={(ev) => {
          if (ev.button !== 0) return;
          setSelectedTaskId(null);
          viewport.startBackgroundPan(ev);
        }}
      >
        <div
          className="ksc-world"
          style={{
            width: layout.bounds.w,
            height: layout.bounds.h,
            transform: `translate(${viewport.transform.x}px, ${viewport.transform.y}px) scale(${viewport.transform.scale})`,
          }}
        >
          {/* Date Header Axis */}
          <div className="ksc-tl-header" style={{ height: layout.headerHeight }}>
            <div
              style={{
                width: layout.labelColWidth,
                padding: '0 10px',
                fontSize: 11,
                fontWeight: 700,
                color: 'var(--text-muted)',
                boxSizing: 'border-box',
              }}
            >
              Tasks
            </div>
            {Array.from({ length: layout.totalDays }, (_, i) => {
              const day = layout.minDay + i;
              const x = layout.dayToX(day);
              return (
                <div
                  key={day}
                  className="ksc-tl-day-cell"
                  style={{ left: x, width: layout.dayWidth }}
                >
                  {i % dayStep === 0 ? shortDayLabel(day) : ''}
                </div>
              );
            })}
          </div>

          {/* Today Marker */}
          {todayX !== null ? (
            <div
              className="ksc-tl-today"
              data-testid="timeline-today-marker"
              style={{ left: todayX, top: layout.headerHeight }}
            >
              <span className="ksc-tl-today__pill">{t('todayMarker')}</span>
            </div>
          ) : null}

          {/* Dependency SVG Arrows */}
          <svg
            className="ksc-svg-layer"
            width={Math.max(1, layout.bounds.w)}
            height={Math.max(1, layout.bounds.h)}
          >
            {spec.tasks.map((task) => {
              const dst = layout.tasks.get(task.id);
              if (!dst) return null;
              return (task.dependsOn ?? []).map((depId) => {
                const src = layout.tasks.get(depId);
                if (!src) return null;
                const sx = src.rect.x + src.rect.w;
                const sy = src.rect.y + src.rect.h / 2;
                const dx = dst.rect.x;
                const dy = dst.rect.y + dst.rect.h / 2;
                const midX = sx + 12;
                const d =
                  dx >= midX
                    ? `M ${sx} ${sy} L ${midX} ${sy} L ${midX} ${dy} L ${dx} ${dy}`
                    : `M ${sx} ${sy} L ${midX} ${sy} L ${midX} ${(sy + dy) / 2} L ${dx - 12} ${(sy + dy) / 2} L ${dx - 12} ${dy} L ${dx} ${dy}`;
                return (
                  <g key={`${depId}->${task.id}`}>
                    <path className="ksc-edge-path" d={d} />
                    <path
                      className="ksc-edge-chevron"
                      d={openChevronPath({ x: dx, y: dy }, { x: 1, y: 0 }, 6)}
                    />
                  </g>
                );
              });
            })}
          </svg>

          {/* Task Rows + Bars / Milestones */}
          {spec.tasks.map((task) => {
            const tl = layout.tasks.get(task.id);
            if (!tl) return null;
            const isSel = selectedTaskId === task.id;
            const rowTop = layout.headerHeight + tl.rowIndex * layout.rowHeight;
            const previewShift =
              dragDeltaDays && dragDeltaDays.id === task.id && dragDeltaDays.mode === 'move'
                ? dragDeltaDays.delta * layout.dayWidth
                : 0;
            const previewResize =
              dragDeltaDays && dragDeltaDays.id === task.id && dragDeltaDays.mode === 'resize'
                ? dragDeltaDays.delta * layout.dayWidth
                : 0;
            const barX = tl.rect.x + previewShift;
            const barW = Math.max(layout.dayWidth, tl.rect.w + previewResize);
            const progressPct = Math.max(0, Math.min(100, task.progress ?? 0));

            return (
              <React.Fragment key={task.id}>
                <div
                  className={`ksc-tl-row-label${isSel ? ' ksc-tl-row-label--selected' : ''}`}
                  data-testid={`timeline-row-${task.id}`}
                  style={{ top: rowTop, width: layout.labelColWidth, height: layout.rowHeight }}
                  onMouseDown={(ev) => {
                    ev.stopPropagation();
                    setSelectedTaskId(task.id);
                  }}
                >
                  <span className="ksc-node__label" style={{ flex: '1 1 auto' }}>
                    {task.group ? `${task.group} · ${task.label}` : task.label}
                  </span>
                  {tl.lateReason ? (
                    <span
                      className="ksc-tl-late-chip"
                      title={t('lateTask')}
                      data-testid={`timeline-late-${task.id}`}
                    >
                      <AlertTriangle size={10} aria-hidden="true" />
                    </span>
                  ) : null}
                  {task.ref ? (
                    <button
                      type="button"
                      className="ks-code-ref"
                      data-testid={`timeline-task-ref-${task.id}`}
                      title={t('openCodeRef', { ref: formatCodeRef(task.ref) })}
                      onMouseDown={(ev) => ev.stopPropagation()}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        openFileInRightDock({
                          candidate: task.ref!.path,
                          workspaceId,
                          line: task.ref!.line,
                        });
                      }}
                    >
                      <ExternalLink size={10} aria-hidden="true" />
                    </button>
                  ) : null}
                </div>

                {tl.isMilestone ? (
                  <div
                    className={`ksc-tl-milestone ${resolveTintClass(task.color, 'gold')}${isSel ? ' ksc-tl-bar--selected' : ''}${tl.isCritical ? ' ksc-tl-bar--critical' : ''}`}
                    data-testid={`timeline-bar-${task.id}`}
                    title={`${task.label} (${task.start})`}
                    style={{
                      left: barX + 3,
                      top: tl.rect.y + 3,
                      width: 16,
                      height: 16,
                    }}
                    onMouseDown={(ev) => handleBarDrag(ev, task, 'move')}
                  />
                ) : (
                  <div
                    className={`ksc-tl-bar ${resolveTintClass(task.color, 'blue')}${isSel ? ' ksc-tl-bar--selected' : ''}${tl.isCritical ? ' ksc-tl-bar--critical' : ''}`}
                    data-testid={`timeline-bar-${task.id}`}
                    style={{
                      left: barX,
                      top: tl.rect.y,
                      width: barW,
                      height: tl.rect.h,
                    }}
                    onMouseDown={(ev) => handleBarDrag(ev, task, 'move')}
                  >
                    <div
                      className="ksc-tl-bar__progress"
                      style={{ width: `${progressPct}%` }}
                    />
                    <span className="ksc-tl-bar__text">
                      {task.label}
                      {progressPct > 0 ? ` (${progressPct}%)` : ''}
                    </span>
                    {!viewport.locked ? (
                      <div
                        className="ksc-tl-bar__resize"
                        data-testid={`timeline-resize-${task.id}`}
                        onMouseDown={(ev) => handleBarDrag(ev, task, 'resize')}
                      />
                    ) : null}
                  </div>
                )}
              </React.Fragment>
            );
          })}
        </div>

        {/* Floating Inspector for Selected Task */}
        {selectedTask ? (
          <aside
            className="ksc-inspector"
            data-testid="timeline-inspector"
            onMouseDown={(ev) => ev.stopPropagation()}
          >
            <div className="ksc-inspector__head">
              <span>{t('inspectorTitle')}</span>
              <button
                type="button"
                className="ks-icon-btn"
                aria-label="Close inspector"
                onClick={() => setSelectedTaskId(null)}
              >
                <X size={13} aria-hidden="true" />
              </button>
            </div>
            <div className="ksc-inspector__body">
              <label className="ksc-field">
                <span className="ksc-field__label">{t('inspectorLabel')}</span>
                <input
                  type="text"
                  className="ksc-field__input"
                  disabled={viewport.locked}
                  data-testid="timeline-label-input"
                  value={selectedTask.label}
                  onChange={(ev) =>
                    commitSpec((curr) => ({
                      ...curr,
                      tasks: curr.tasks.map((tk) =>
                        tk.id === selectedTask.id ? { ...tk, label: ev.target.value } : tk
                      ),
                    }))
                  }
                />
              </label>

              <label className="ksc-field">
                <span className="ksc-field__label">
                  Progress ({selectedTask.progress ?? 0}%)
                </span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  disabled={viewport.locked}
                  data-testid="timeline-progress-input"
                  value={selectedTask.progress ?? 0}
                  onChange={(ev) =>
                    commitSpec((curr) => ({
                      ...curr,
                      tasks: curr.tasks.map((tk) =>
                        tk.id === selectedTask.id
                          ? { ...tk, progress: Number(ev.target.value) }
                          : tk
                      ),
                    }))
                  }
                />
              </label>

              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5 }}>
                <input
                  type="checkbox"
                  disabled={viewport.locked}
                  data-testid="timeline-milestone-toggle"
                  checked={Boolean(selectedTask.milestone)}
                  onChange={(ev) =>
                    commitSpec((curr) => ({
                      ...curr,
                      tasks: curr.tasks.map((tk) =>
                        tk.id === selectedTask.id
                          ? { ...tk, milestone: ev.target.checked }
                          : tk
                      ),
                    }))
                  }
                />
                <span>Milestone</span>
              </label>

              <div className="ksc-field">
                <span className="ksc-field__label">Dependencies</span>
                <select
                  className="ksc-field__select"
                  disabled={viewport.locked}
                  data-testid="timeline-dep-select"
                  value={selectedTask.dependsOn?.[0] ?? ''}
                  onChange={(ev) =>
                    commitSpec((curr) => ({
                      ...curr,
                      tasks: curr.tasks.map((tk) =>
                        tk.id === selectedTask.id
                          ? { ...tk, dependsOn: ev.target.value ? [ev.target.value] : [] }
                          : tk
                      ),
                    }))
                  }
                >
                  <option value="">{t('inspectorNone')}</option>
                  {spec.tasks
                    .filter((other) => other.id !== selectedTask.id)
                    .map((other) => (
                      <option key={other.id} value={other.id}>
                        {other.label}
                      </option>
                    ))}
                </select>
              </div>

              <div className="ksc-field">
                <span className="ksc-field__label">{t('inspectorColor')}</span>
                <div className="ksc-swatches">
                  {SURFACE_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      disabled={viewport.locked}
                      className={`ksc-swatch ${resolveTintClass(c)}${selectedTask.color === c ? ' ksc-swatch--active' : ''}`}
                      onClick={() =>
                        commitSpec((curr) => ({
                          ...curr,
                          tasks: curr.tasks.map((tk) =>
                            tk.id === selectedTask.id ? { ...tk, color: c } : tk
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
                  data-testid="timeline-ask-btn"
                  onClick={() =>
                    requestInsertComposerText({
                      threadId: snapshot.threadId,
                      text: `Regarding timeline task "${selectedTask.label}" (${selectedTask.start}..${selectedTask.end}) in "${snapshot.title}": `,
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
                  data-testid="timeline-delete-btn"
                  onClick={() => {
                    commitSpec((curr) => ({
                      ...curr,
                      tasks: curr.tasks
                        .filter((tk) => tk.id !== selectedTask.id)
                        .map((tk) => ({
                          ...tk,
                          dependsOn: (tk.dependsOn ?? []).filter((d) => d !== selectedTask.id),
                        })),
                    }));
                    setSelectedTaskId(null);
                  }}
                >
                  <Trash2 size={12} aria-hidden="true" />
                  <span>{t('inspectorDelete')}</span>
                </button>
              </div>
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
      </div>
    </SurfaceCardFrame>
  );
};
