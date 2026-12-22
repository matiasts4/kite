import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  FileCode2,
  Plus,
  Redo2,
  Send,
  Trash2,
  Undo2,
  Zap,
} from 'lucide-react';
import { openFileInRightDock } from '../../lib/filePreviewNav';
import { useMessages } from '../../lib/i18n';
import { surfacesMessages } from '../../lib/i18n/messages/surfaces';
import { computeSurfaceDiff, HistoryStack } from '../../lib/surfaces/surfaceDiff';
import { submitSurfaceEvent } from '../../lib/surfaces/surfaceIpc';
import {
  formatCodeRef,
  type CodeRef,
  type KanbanCard,
  type KanbanSpec,
  type SurfaceSnapshot,
} from '../../lib/surfaces/types';
import { SurfaceCardFrame, type SurfaceSendState } from './SurfaceCardFrame';
import { resolveTintClass } from './surfaceIconMap';
import type { InteractiveSurfaceProps } from './TableSurface';
import './surfaces-panels.css';

interface CardEditDraft {
  id: string;
  title: string;
  description: string;
  tags: string;
  assignee: string;
}

export const KanbanSurface: React.FC<InteractiveSurfaceProps<'kanban'>> = ({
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
  const [history, setHistory] = useState<HistoryStack<KanbanSpec>>(() =>
    HistoryStack.create(snapshot.spec)
  );
  const [addDrafts, setAddDrafts] = useState<Record<string, string>>({});
  const [editingCard, setEditingCard] = useState<CardEditDraft | null>(null);
  const [dragCardId, setDragCardId] = useState<string | null>(null);
  const [dragOverColId, setDragOverColId] = useState<string | null>(null);
  const [sendState, setSendState] = useState<SurfaceSendState>({ status: 'idle' });

  useEffect(() => {
    setHistory(HistoryStack.create(snapshot.spec));
    setEditingCard(null);
    setSendState({ status: 'idle' });
  }, [snapshot.id, snapshot.version, snapshot.spec]);

  const workingSpec = history.present;

  const diff = useMemo(
    () => computeSurfaceDiff('kanban', snapshot.spec, workingSpec),
    [snapshot.spec, workingSpec]
  );

  const pendingDispatchCardIds = useMemo(() => {
    const ids = new Set<string>();
    for (const ch of diff.changes) {
      if (ch.op === 'dispatch' && typeof ch.card === 'string') {
        ids.add(ch.card);
      }
    }
    return ids;
  }, [diff.changes]);

  const pushSpec = (next: KanbanSpec) => {
    setHistory((prev) => prev.push(next));
    setSendState({ status: 'idle' });
  };

  const moveCard = (cardId: string, targetColumnId: string, beforeCardId?: string) => {
    const existing = workingSpec.cards.find((c) => c.id === cardId);
    if (!existing) return;
    const without = workingSpec.cards.filter((c) => c.id !== cardId);
    const updated: KanbanCard = { ...existing, column: targetColumnId };
    if (beforeCardId) {
      const idx = without.findIndex((c) => c.id === beforeCardId);
      if (idx >= 0) {
        without.splice(idx, 0, updated);
        pushSpec({ ...workingSpec, cards: without });
        return;
      }
    }
    pushSpec({ ...workingSpec, cards: [...without, updated] });
  };

  const moveCardStep = (card: KanbanCard, delta: -1 | 1) => {
    const colIdx = workingSpec.columns.findIndex((c) => c.id === card.column);
    const target = workingSpec.columns[colIdx + delta];
    if (!target) return;
    moveCard(card.id, target.id);
  };

  const addCard = (columnId: string) => {
    const title = (addDrafts[columnId] ?? '').trim();
    if (!title) return;
    const id = `card-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    pushSpec({
      ...workingSpec,
      cards: [...workingSpec.cards, { id, column: columnId, title }],
    });
    setAddDrafts((prev) => ({ ...prev, [columnId]: '' }));
  };

  const startEditing = (card: KanbanCard) => {
    setEditingCard({
      id: card.id,
      title: card.title,
      description: card.description ?? '',
      tags: (card.tags ?? []).join(', '),
      assignee: card.assignee ?? '',
    });
  };

  const saveEdit = () => {
    if (!editingCard) return;
    const title = editingCard.title.trim();
    if (!title) return;
    const tags = editingCard.tags
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const nextCards = workingSpec.cards.map((c) =>
      c.id === editingCard.id
        ? {
            ...c,
            title,
            description: editingCard.description.trim() || undefined,
            tags: tags.length > 0 ? tags : undefined,
            assignee: editingCard.assignee.trim() || undefined,
          }
        : c
    );
    setEditingCard(null);
    pushSpec({ ...workingSpec, cards: nextCards });
  };

  const deleteCard = (cardId: string) => {
    setEditingCard(null);
    pushSpec({
      ...workingSpec,
      cards: workingSpec.cards.filter((c) => c.id !== cardId),
    });
  };

  const handleSend = async (note?: string) => {
    if (diff.count === 0) return;
    setSendState({ status: 'sending' });
    const hasDispatch = diff.changes.some((ch) => ch.op === 'dispatch');
    try {
      const res = await submitSurfaceEvent(
        {
          threadId: snapshot.threadId,
          id: snapshot.id,
          baseVersion: snapshot.version,
          kind: hasDispatch ? 'kanban_dispatch' : 'edit',
          spec: workingSpec,
          changes: diff.changes,
          summary: diff.summary,
          note,
        },
        'kanban'
      );
      if (res.conflict) {
        setSendState({ status: 'error', message: res.conflictMessage ?? 'Version conflict' });
        return;
      }
      setSendState({ status: 'sent' });
      onSnapshotUpdated?.(res.snapshot as SurfaceSnapshot<'kanban'>);
    } catch (err) {
      setSendState({
        status: 'error',
        message: err instanceof Error ? err.message : 'Failed to send board updates',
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
      kind="kanban"
      title={snapshot.title}
      version={snapshot.version}
      spec={workingSpec}
      workspacePath={workspacePath}
      metaText={`${workingSpec.cards.length} cards · ${workingSpec.columns.length} columns`}
      bodyVariant="panel"
      toolbarExtra={toolbarExtra}
      pendingCount={diff.count}
      sendState={sendState}
      guideText="Drag cards between columns or click a card to edit"
      onDiscard={() => {
        setHistory(HistoryStack.create(snapshot.spec));
        setEditingCard(null);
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
        <div className="ksp-kanban" data-testid="kanban-board">
          {workingSpec.columns.map((col, colIdx) => {
            const colCards = workingSpec.cards.filter((c) => c.column === col.id);
            const overLimit = typeof col.limit === 'number' && colCards.length > col.limit;
            const tintClass = resolveTintClass(col.color, 'blue');

            return (
              <section
                key={col.id}
                className={`ksp-kanban-col${dragOverColId === col.id ? ' ksp-kanban-col--over' : ''}`}
                data-testid={`kanban-col-${col.id}`}
                onDragOver={(ev) => {
                  ev.preventDefault();
                  setDragOverColId(col.id);
                }}
                onDragLeave={() => {
                  if (dragOverColId === col.id) setDragOverColId(null);
                }}
                onDrop={(ev) => {
                  ev.preventDefault();
                  const droppedId = dragCardId || ev.dataTransfer?.getData('text/plain');
                  if (droppedId) moveCard(droppedId, col.id);
                  setDragCardId(null);
                  setDragOverColId(null);
                }}
              >
                <div className="ksp-kanban-col__head">
                  <div className={`ksp-kanban-col__title ${tintClass}`}>
                    <span className="ksp-kanban-dot" aria-hidden="true" />
                    <span>{col.label}</span>
                  </div>
                  <span className={`ksp-kanban-wip${overLimit ? ' ksp-kanban-wip--over' : ''}`}>
                    {typeof col.limit === 'number'
                      ? `${colCards.length} / ${col.limit}`
                      : colCards.length}
                  </span>
                </div>

                {col.starts ? (
                  <div>
                    <span className="ksp-pill" data-testid={`kanban-dispatch-badge-${col.id}`}>
                      <Zap size={10} aria-hidden="true" />
                      <span>{t('dispatchColumnBadge')}</span>
                    </span>
                  </div>
                ) : null}

                <div className="ksp-kanban-cards">
                  {colCards.map((card) => {
                    const isEditing = editingCard?.id === card.id;
                    const needsQuickDispatch = pendingDispatchCardIds.has(card.id);

                    if (isEditing && editingCard) {
                      return (
                        <div key={card.id} className="ksp-kanban-card ksp-kanban-editor">
                          <input
                            type="text"
                            className="ksp-input"
                            aria-label="Card title"
                            value={editingCard.title}
                            onChange={(ev) =>
                              setEditingCard({ ...editingCard, title: ev.target.value })
                            }
                            autoFocus
                          />
                          <textarea
                            className="ksp-textarea"
                            aria-label="Card description"
                            placeholder="Description…"
                            value={editingCard.description}
                            onChange={(ev) =>
                              setEditingCard({ ...editingCard, description: ev.target.value })
                            }
                          />
                          <input
                            type="text"
                            className="ksp-input"
                            aria-label="Card tags"
                            placeholder="Tags (comma-separated)…"
                            value={editingCard.tags}
                            onChange={(ev) =>
                              setEditingCard({ ...editingCard, tags: ev.target.value })
                            }
                          />
                          <input
                            type="text"
                            className="ksp-input"
                            aria-label="Card assignee"
                            placeholder="Assignee…"
                            value={editingCard.assignee}
                            onChange={(ev) =>
                              setEditingCard({ ...editingCard, assignee: ev.target.value })
                            }
                          />
                          <div className="ksp-toolbar">
                            <button
                              type="button"
                              className="ks-btn ks-btn--danger"
                              onClick={() => deleteCard(card.id)}
                            >
                              <Trash2 size={11} aria-hidden="true" />
                              <span>{t('inspectorDelete')}</span>
                            </button>
                            <div className="ksp-toolbar__group">
                              <button
                                type="button"
                                className="ks-btn"
                                onClick={() => setEditingCard(null)}
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                className="ks-btn ks-btn--primary"
                                onClick={saveEdit}
                              >
                                Save
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    }

                    return (
                      <article
                        key={card.id}
                        draggable
                        data-testid={`kanban-card-${card.id}`}
                        className="ksp-kanban-card"
                        onDragStart={(ev) => {
                          setDragCardId(card.id);
                          ev.dataTransfer?.setData('text/plain', card.id);
                        }}
                        onDragEnd={() => {
                          setDragCardId(null);
                          setDragOverColId(null);
                        }}
                        onDragOver={(ev) => ev.preventDefault()}
                        onDrop={(ev) => {
                          ev.preventDefault();
                          ev.stopPropagation();
                          const droppedId = dragCardId || ev.dataTransfer?.getData('text/plain');
                          if (droppedId && droppedId !== card.id) {
                            moveCard(droppedId, col.id, card.id);
                          }
                          setDragCardId(null);
                          setDragOverColId(null);
                        }}
                      >
                        <div className="ksp-kanban-card__top">
                          <button
                            type="button"
                            className="ksp-kanban-card__title"
                            onClick={() => startEditing(card)}
                          >
                            {card.title}
                          </button>
                        </div>

                        {card.description ? (
                          <p className="ksp-kanban-card__desc">{card.description}</p>
                        ) : null}

                        <div className="ksp-kanban-card__meta">
                          {card.agentId ? (
                            <span className="ksp-pill ksp-pill--ok" data-testid={`kanban-agent-${card.id}`}>
                              <Bot size={11} aria-hidden="true" />
                              <span>
                                {t('subagentRunning')} · {card.agentId}
                              </span>
                            </span>
                          ) : null}
                          {(card.tags ?? []).map((tag) => (
                            <span key={tag} className="ksp-kanban-tag">
                              {tag}
                            </span>
                          ))}
                          {card.assignee ? (
                            <span className="ksp-kanban-tag">@{card.assignee}</span>
                          ) : null}
                          {card.ref ? (
                            <button
                              type="button"
                              className="ks-code-ref"
                              title={t('openCodeRef', { ref: formatCodeRef(card.ref) })}
                              onClick={() => openCodeRef(card.ref!)}
                            >
                              <FileCode2 size={11} aria-hidden="true" />
                              <span>{formatCodeRef(card.ref)}</span>
                            </button>
                          ) : null}
                        </div>

                        <div className="ksp-kanban-card__footer">
                          <div className="ksp-toolbar__group">
                            <button
                              type="button"
                              className="ks-icon-btn"
                              disabled={colIdx === 0}
                              title="Move to previous column"
                              aria-label={`Move ${card.title} left`}
                              onClick={() => moveCardStep(card, -1)}
                            >
                              <ArrowLeft size={12} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              className="ks-icon-btn"
                              disabled={colIdx === workingSpec.columns.length - 1}
                              title="Move to next column"
                              aria-label={`Move ${card.title} right`}
                              onClick={() => moveCardStep(card, 1)}
                            >
                              <ArrowRight size={12} aria-hidden="true" />
                            </button>
                          </div>
                          {needsQuickDispatch ? (
                            <button
                              type="button"
                              className="ks-btn ks-btn--primary"
                              disabled={sendState.status === 'sending'}
                              onClick={() => void handleSend()}
                            >
                              <Send size={11} aria-hidden="true" />
                              <span>Dispatch</span>
                            </button>
                          ) : null}
                        </div>
                      </article>
                    );
                  })}
                </div>

                <div className="ksp-kanban-add">
                  <input
                    type="text"
                    className="ksp-input"
                    value={addDrafts[col.id] ?? ''}
                    placeholder={t('addCardPlaceholder')}
                    aria-label={`${t('addCardPlaceholder')} (${col.label})`}
                    onChange={(ev) =>
                      setAddDrafts((prev) => ({ ...prev, [col.id]: ev.target.value }))
                    }
                    onKeyDown={(ev) => {
                      if (ev.key === 'Enter') {
                        ev.preventDefault();
                        addCard(col.id);
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="ks-icon-btn"
                    title={`Add card to ${col.label}`}
                    aria-label={`Add card to ${col.label}`}
                    onClick={() => addCard(col.id)}
                  >
                    <Plus size={13} aria-hidden="true" />
                  </button>
                </div>
              </section>
            );
          })}
        </div>
      </div>
    </SurfaceCardFrame>
  );
};
