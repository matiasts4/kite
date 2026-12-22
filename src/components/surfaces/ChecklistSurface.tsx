import React, { useEffect, useMemo, useState } from 'react';
import {
  FileCode2,
  GripVertical,
  Indent,
  Outdent,
  Play,
  Plus,
  Redo2,
  SkipForward,
  Square,
  StepForward,
  Trash2,
  Undo2,
} from 'lucide-react';
import { openFileInRightDock } from '../../lib/filePreviewNav';
import { useMessages } from '../../lib/i18n';
import { surfacesMessages } from '../../lib/i18n/messages/surfaces';
import { computeSurfaceDiff, HistoryStack } from '../../lib/surfaces/surfaceDiff';
import { submitSurfaceEvent } from '../../lib/surfaces/surfaceIpc';
import {
  formatCodeRef,
  type ChecklistItem,
  type ChecklistItemStatus,
  type ChecklistSpec,
  type CodeRef,
  type SurfaceSnapshot,
} from '../../lib/surfaces/types';
import { SurfaceCardFrame, type SurfaceSendState } from './SurfaceCardFrame';
import type { InteractiveSurfaceProps } from './TableSurface';
import './surfaces-panels.css';

function statusPillClass(status?: ChecklistItemStatus): string {
  switch (status) {
    case 'done':
      return 'ksp-pill ksp-pill--ok';
    case 'running':
      return 'ksp-pill';
    case 'failed':
      return 'ksp-pill ksp-pill--danger';
    case 'skipped':
      return 'ksp-pill ksp-pill--warn';
    default:
      return 'ksp-pill ksp-pill--muted';
  }
}

function resolveItemStatus(item: ChecklistItem): ChecklistItemStatus {
  if (item.status) return item.status;
  if (item.skipped) return 'skipped';
  if (item.done) return 'done';
  return 'pending';
}

export const ChecklistSurface: React.FC<InteractiveSurfaceProps<'checklist'>> = ({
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
  const [history, setHistory] = useState<HistoryStack<ChecklistSpec>>(() =>
    HistoryStack.create(snapshot.spec)
  );
  const [newItemText, setNewItemText] = useState('');
  const [editing, setEditing] = useState<{ itemId: string; subId?: string; draft: string } | null>(
    null
  );
  const [dragItemId, setDragItemId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [sendState, setSendState] = useState<SurfaceSendState>({ status: 'idle' });

  useEffect(() => {
    setHistory(HistoryStack.create(snapshot.spec));
    setEditing(null);
    setSendState({ status: 'idle' });
  }, [snapshot.id, snapshot.version, snapshot.spec]);

  const workingSpec = history.present;
  const runPlanEnabled = Boolean(workingSpec.runnable || workingSpec.run);

  const diff = useMemo(
    () => computeSurfaceDiff('checklist', snapshot.spec, workingSpec),
    [snapshot.spec, workingSpec]
  );

  const { doneCount, totalCount } = useMemo(() => {
    let done = 0;
    let total = 0;
    for (const item of workingSpec.items) {
      total += 1;
      if (item.done || item.status === 'done') done += 1;
      for (const sub of item.items ?? []) {
        total += 1;
        if (sub.done || sub.status === 'done') done += 1;
      }
    }
    return { doneCount: done, totalCount: total };
  }, [workingSpec.items]);

  const pct = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;

  const pushSpec = (next: ChecklistSpec) => {
    setHistory((prev) => prev.push(next));
    setSendState({ status: 'idle' });
  };

  const toggleItem = (itemId: string) => {
    const nextItems = workingSpec.items.map((it) => {
      if (it.id !== itemId) return it;
      const nextDone = !it.done;
      return {
        ...it,
        done: nextDone,
        status: nextDone ? ('done' as const) : it.skipped ? ('skipped' as const) : ('pending' as const),
      };
    });
    pushSpec({ ...workingSpec, items: nextItems });
  };

  const toggleSubItem = (itemId: string, subId: string) => {
    const nextItems = workingSpec.items.map((it) => {
      if (it.id !== itemId) return it;
      return {
        ...it,
        items: (it.items ?? []).map((sub) =>
          sub.id === subId
            ? { ...sub, done: !sub.done, status: !sub.done ? ('done' as const) : ('pending' as const) }
            : sub
        ),
      };
    });
    pushSpec({ ...workingSpec, items: nextItems });
  };

  const toggleSkip = (itemId: string) => {
    const nextItems = workingSpec.items.map((it) => {
      if (it.id !== itemId) return it;
      const nextSkipped = !it.skipped;
      return {
        ...it,
        skipped: nextSkipped,
        status: nextSkipped ? ('skipped' as const) : it.done ? ('done' as const) : ('pending' as const),
      };
    });
    pushSpec({ ...workingSpec, items: nextItems });
  };

  const addItem = () => {
    const label = newItemText.trim();
    if (!label) return;
    const id = `item-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    pushSpec({
      ...workingSpec,
      items: [...workingSpec.items, { id, label, done: false, status: 'pending' }],
    });
    setNewItemText('');
  };

  const removeItem = (itemId: string) => {
    pushSpec({
      ...workingSpec,
      items: workingSpec.items.filter((it) => it.id !== itemId),
    });
  };

  const indentItem = (index: number) => {
    if (index <= 0) return;
    const item = workingSpec.items[index];
    if (!item || (item.items && item.items.length > 0)) return;
    const prev = workingSpec.items[index - 1];
    const nextItems = workingSpec.items
      .filter((_, i) => i !== index)
      .map((it) =>
        it.id === prev.id
          ? {
              ...it,
              items: [
                ...(it.items ?? []),
                {
                  id: item.id,
                  label: item.label,
                  done: item.done,
                  status: item.status,
                  note: item.note,
                  ref: item.ref,
                },
              ],
            }
          : it
      );
    pushSpec({ ...workingSpec, items: nextItems });
  };

  const outdentSubItem = (parentIndex: number, subId: string) => {
    const parent = workingSpec.items[parentIndex];
    const sub = (parent?.items ?? []).find((s) => s.id === subId);
    if (!parent || !sub) return;
    const updatedParent: ChecklistItem = {
      ...parent,
      items: (parent.items ?? []).filter((s) => s.id !== subId),
    };
    const promoted: ChecklistItem = {
      id: sub.id,
      label: sub.label,
      done: sub.done,
      status: sub.status,
      note: sub.note,
      ref: sub.ref,
    };
    const nextItems = [...workingSpec.items];
    nextItems.splice(parentIndex, 1, updatedParent, promoted);
    pushSpec({ ...workingSpec, items: nextItems });
  };

  const reorderItems = (sourceId: string, targetId: string) => {
    if (sourceId === targetId) return;
    const srcIdx = workingSpec.items.findIndex((i) => i.id === sourceId);
    const dstIdx = workingSpec.items.findIndex((i) => i.id === targetId);
    if (srcIdx < 0 || dstIdx < 0) return;
    const nextItems = [...workingSpec.items];
    const [moved] = nextItems.splice(srcIdx, 1);
    nextItems.splice(dstIdx, 0, moved);
    pushSpec({ ...workingSpec, items: nextItems });
  };

  const commitRename = () => {
    if (!editing) return;
    const trimmed = editing.draft.trim();
    if (!trimmed) {
      setEditing(null);
      return;
    }
    const nextItems = workingSpec.items.map((it) => {
      if (it.id !== editing.itemId) return it;
      if (editing.subId) {
        return {
          ...it,
          items: (it.items ?? []).map((sub) =>
            sub.id === editing.subId ? { ...sub, label: trimmed } : sub
          ),
        };
      }
      return { ...it, label: trimmed };
    });
    setEditing(null);
    pushSpec({ ...workingSpec, items: nextItems });
  };

  const dispatchRunCommand = async (mode: 'all' | 'step' | 'stop') => {
    setSendState({ status: 'sending' });
    const nextPending = workingSpec.items.find(
      (it) => !it.done && !it.skipped && it.status !== 'done' && it.status !== 'skipped'
    );
    const changes =
      mode === 'stop'
        ? [{ op: 'stop' }]
        : [
            {
              op: 'run',
              mode,
              ...(mode === 'step' && nextPending ? { item: nextPending.id } : {}),
            },
          ];
    const nextSpec: ChecklistSpec = {
      ...workingSpec,
      run: mode === 'stop' ? 'idle' : mode,
      ...(mode === 'step' && nextPending ? { currentItemId: nextPending.id } : {}),
    };
    const summary =
      mode === 'stop'
        ? ['Stopped plan execution']
        : mode === 'step'
          ? [`Run next step${nextPending ? `: ${nextPending.label}` : ''}`]
          : ['Run all remaining plan steps'];

    try {
      const res = await submitSurfaceEvent(
        {
          threadId: snapshot.threadId,
          id: snapshot.id,
          baseVersion: snapshot.version,
          kind: 'checklist_run',
          spec: nextSpec,
          changes,
          summary,
        },
        'checklist'
      );
      if (res.conflict) {
        setSendState({ status: 'error', message: res.conflictMessage ?? 'Version conflict' });
        return;
      }
      setSendState({ status: 'sent' });
      onSnapshotUpdated?.(res.snapshot as SurfaceSnapshot<'checklist'>);
    } catch (err) {
      setSendState({
        status: 'error',
        message: err instanceof Error ? err.message : 'Run command failed',
      });
    }
  };

  const handleSend = async (note?: string) => {
    if (diff.count === 0) return;
    setSendState({ status: 'sending' });
    try {
      const res = await submitSurfaceEvent(
        {
          threadId: snapshot.threadId,
          id: snapshot.id,
          baseVersion: snapshot.version,
          kind: 'edit',
          spec: workingSpec,
          changes: diff.changes,
          summary: diff.summary,
          note,
        },
        'checklist'
      );
      if (res.conflict) {
        setSendState({ status: 'error', message: res.conflictMessage ?? 'Version conflict' });
        return;
      }
      setSendState({ status: 'sent' });
      onSnapshotUpdated?.(res.snapshot as SurfaceSnapshot<'checklist'>);
    } catch (err) {
      setSendState({
        status: 'error',
        message: err instanceof Error ? err.message : 'Failed to send edits',
      });
    }
  };

  const openCodeRef = (ref: CodeRef) => {
    openFileInRightDock({
      candidate: ref.path,
      line: ref.line ?? null,
      workspaceId,
    });
  };

  const toolbarExtra = (
    <>
      <button
        type="button"
        className="ks-icon-btn"
        title={t('undo')}
        aria-label={t('undo')}
        disabled={!history.canUndo()}
        onClick={() => setHistory((prev) => prev.undo())}
      >
        <Undo2 size={13} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="ks-icon-btn"
        title={t('redo')}
        aria-label={t('redo')}
        disabled={!history.canRedo()}
        onClick={() => setHistory((prev) => prev.redo())}
      >
        <Redo2 size={13} aria-hidden="true" />
      </button>
    </>
  );

  return (
    <SurfaceCardFrame
      id={snapshot.id}
      threadId={snapshot.threadId}
      kind="checklist"
      title={snapshot.title}
      version={snapshot.version}
      spec={workingSpec}
      workspacePath={workspacePath}
      metaText={`${doneCount} / ${totalCount} done`}
      bodyVariant="panel"
      toolbarExtra={toolbarExtra}
      pendingCount={diff.count}
      sendState={sendState}
      guideText="Check items, double-click to rename, or drag to reorder"
      onDiscard={() => {
        setHistory(HistoryStack.create(snapshot.spec));
        setSendState({ status: 'idle' });
      }}
      onSend={handleSend}
      pinned={pinned}
      expanded={expanded}
      presentation={presentation}
      onTogglePin={onTogglePin}
      onToggleExpand={onToggleExpand}
    >
      <div className="ksp-panel">
        <div className="ksp-checklist-head">
          <div className="ksp-checklist-meta">
            <span data-testid="checklist-progress-text">
              {doneCount} / {totalCount} done ({pct}%)
            </span>
            {runPlanEnabled ? (
              <div className="ksp-toolbar__group" data-testid="checklist-run-controls">
                <button
                  type="button"
                  className="ks-btn ks-btn--primary"
                  disabled={sendState.status === 'sending'}
                  onClick={() => void dispatchRunCommand('all')}
                >
                  <Play size={11} aria-hidden="true" />
                  <span>{t('runPlan')}</span>
                </button>
                <button
                  type="button"
                  className="ks-btn"
                  disabled={sendState.status === 'sending'}
                  onClick={() => void dispatchRunCommand('step')}
                >
                  <StepForward size={11} aria-hidden="true" />
                  <span>{t('runNext')}</span>
                </button>
                <button
                  type="button"
                  className="ks-btn ks-btn--danger"
                  disabled={sendState.status === 'sending'}
                  onClick={() => void dispatchRunCommand('stop')}
                >
                  <Square size={11} aria-hidden="true" />
                  <span>{t('stopPlan')}</span>
                </button>
              </div>
            ) : null}
          </div>
          <div className="ksp-progress" aria-hidden="true">
            <div className="ksp-progress__fill" style={{ width: `${pct}%` }} />
          </div>
        </div>

        <ul className="ksp-check-list">
          {workingSpec.items.map((item, idx) => {
            const status = resolveItemStatus(item);
            const isCurrent = workingSpec.currentItemId === item.id;
            const isEditingItem = editing?.itemId === item.id && !editing.subId;

            return (
              <li
                key={item.id}
                draggable
                onDragStart={() => setDragItemId(item.id)}
                onDragOver={(ev) => {
                  ev.preventDefault();
                  setDragOverId(item.id);
                }}
                onDragLeave={() => setDragOverId(null)}
                onDrop={(ev) => {
                  ev.preventDefault();
                  if (dragItemId) reorderItems(dragItemId, item.id);
                  setDragItemId(null);
                  setDragOverId(null);
                }}
                className={`ksp-check-item${isCurrent ? ' ksp-check-item--current' : ''}${
                  dragOverId === item.id ? ' ksp-check-item--dragover' : ''
                }`}
              >
                <div className="ksp-check-row">
                  <span className="ksp-check-grip" aria-hidden="true">
                    <GripVertical size={13} />
                  </span>
                  <input
                    type="checkbox"
                    aria-label={item.label}
                    checked={Boolean(item.done)}
                    onChange={() => toggleItem(item.id)}
                  />
                  {isEditingItem ? (
                    <input
                      type="text"
                      className="ksp-cell-input"
                      value={editing.draft}
                      onChange={(ev) =>
                        setEditing((prev) => (prev ? { ...prev, draft: ev.target.value } : null))
                      }
                      onBlur={commitRename}
                      onKeyDown={(ev) => {
                        if (ev.key === 'Enter') commitRename();
                        if (ev.key === 'Escape') setEditing(null);
                      }}
                      autoFocus
                    />
                  ) : (
                    <span
                      className={`ksp-check-label${item.done ? ' ksp-check-label--done' : ''}${
                        item.skipped ? ' ksp-check-label--skipped' : ''
                      }`}
                      onDoubleClick={() => setEditing({ itemId: item.id, draft: item.label })}
                    >
                      {item.label}
                    </span>
                  )}

                  {item.ref ? (
                    <button
                      type="button"
                      className="ks-code-ref"
                      title={t('openCodeRef', { ref: formatCodeRef(item.ref) })}
                      onClick={() => openCodeRef(item.ref!)}
                    >
                      <FileCode2 size={11} aria-hidden="true" />
                      <span>{formatCodeRef(item.ref)}</span>
                    </button>
                  ) : null}

                  {runPlanEnabled ? (
                    <span className={statusPillClass(status)}>{status}</span>
                  ) : null}

                  <div className="ksp-check-actions">
                    {runPlanEnabled ? (
                      <button
                        type="button"
                        className={`ks-icon-btn${item.skipped ? ' ks-icon-btn--active' : ''}`}
                        title={t('skipStep')}
                        aria-label={`${t('skipStep')} ${item.label}`}
                        onClick={() => toggleSkip(item.id)}
                      >
                        <SkipForward size={12} aria-hidden="true" />
                      </button>
                    ) : null}
                    {idx > 0 && (!item.items || item.items.length === 0) ? (
                      <button
                        type="button"
                        className="ks-icon-btn"
                        title="Indent as sub-item"
                        aria-label={`Indent ${item.label}`}
                        onClick={() => indentItem(idx)}
                      >
                        <Indent size={12} aria-hidden="true" />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="ks-icon-btn"
                      title={t('inspectorDelete')}
                      aria-label={`Delete ${item.label}`}
                      onClick={() => removeItem(item.id)}
                    >
                      <Trash2 size={12} aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {item.note ? <p className="ksp-check-note">{item.note}</p> : null}

                {item.items && item.items.length > 0 ? (
                  <ul className="ksp-check-sublist">
                    {item.items.map((sub) => {
                      const isEditingSub = editing?.itemId === item.id && editing.subId === sub.id;
                      return (
                        <li key={sub.id} className="ksp-check-row">
                          <input
                            type="checkbox"
                            aria-label={sub.label}
                            checked={Boolean(sub.done)}
                            onChange={() => toggleSubItem(item.id, sub.id)}
                          />
                          {isEditingSub ? (
                            <input
                              type="text"
                              className="ksp-cell-input"
                              value={editing.draft}
                              onChange={(ev) =>
                                setEditing((prev) =>
                                  prev ? { ...prev, draft: ev.target.value } : null
                                )
                              }
                              onBlur={commitRename}
                              onKeyDown={(ev) => {
                                if (ev.key === 'Enter') commitRename();
                                if (ev.key === 'Escape') setEditing(null);
                              }}
                              autoFocus
                            />
                          ) : (
                            <span
                              className={`ksp-check-label${
                                sub.done ? ' ksp-check-label--done' : ''
                              }`}
                              onDoubleClick={() =>
                                setEditing({ itemId: item.id, subId: sub.id, draft: sub.label })
                              }
                            >
                              {sub.label}
                            </span>
                          )}
                          {sub.ref ? (
                            <button
                              type="button"
                              className="ks-code-ref"
                              title={t('openCodeRef', { ref: formatCodeRef(sub.ref) })}
                              onClick={() => openCodeRef(sub.ref!)}
                            >
                              <FileCode2 size={11} aria-hidden="true" />
                              <span>{formatCodeRef(sub.ref)}</span>
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="ks-icon-btn"
                            title="Outdent sub-item"
                            aria-label={`Outdent ${sub.label}`}
                            onClick={() => outdentSubItem(idx, sub.id)}
                          >
                            <Outdent size={12} aria-hidden="true" />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </li>
            );
          })}
        </ul>

        <div className="ksp-check-add">
          <input
            type="text"
            className="ksp-input"
            value={newItemText}
            placeholder={t('addItemPlaceholder')}
            aria-label={t('addItemPlaceholder')}
            onChange={(ev) => setNewItemText(ev.target.value)}
            onKeyDown={(ev) => {
              if (ev.key === 'Enter') {
                ev.preventDefault();
                addItem();
              }
            }}
          />
          <button type="button" className="ks-btn" onClick={addItem}>
            <Plus size={12} aria-hidden="true" />
            <span>Add</span>
          </button>
        </div>
      </div>
    </SurfaceCardFrame>
  );
};
