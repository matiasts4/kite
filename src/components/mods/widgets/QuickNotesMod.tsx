import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Mic,
  NotebookPen,
  Pencil,
  Plus,
  RotateCcw,
  Send,
  Smartphone,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { quickNotesModMessages } from '../../../lib/i18n/messages/quickNotesMod';
import type { QuickNoteItem, QuickNoteStatus } from '../../../lib/ipc/quickNotes';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import {
  InstrumentEmpty,
  InstrumentHeader,
  InstrumentShell,
  InstrumentTabs,
  type InstrumentTabItem,
  type InstrumentTone,
} from '../kit/InstrumentPrimitives';
import {
  addQuickNoteItem,
  dispatchQuickNoteItem,
  patchQuickNoteItem,
  refreshQuickNotes,
  removeQuickNoteItem,
  useQuickNotesStore,
} from './quickNotesStore';
import './quick-notes-mod.css';

type FilterTabId = 'open' | 'investigating' | 'suggested' | 'done';
type TargetChoice = 'auto' | 'evolution-architect' | 'argos';
type ScopeChoice = 'workspace' | 'all';

function formatRelativeAge(createdAtMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - createdAtMs) / 1000));
  if (diffSec < 60) return 'now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function resolveDefaultTarget(raw: unknown): TargetChoice {
  if (raw === 'evolution-architect' || raw === 'argos') return raw;
  return 'auto';
}

function statusTone(status: QuickNoteStatus): InstrumentTone {
  switch (status) {
    case 'open':
      return 'accent';
    case 'investigating':
      return 'warn';
    case 'suggested':
      return 'ok';
    default:
      return 'neutral';
  }
}

export const QuickNotesMod: React.FC<ModRendererProps> = ({
  region,
  slot,
  config,
  workspaceId,
  onOpenInDock,
}) => {
  const { t } = useMessages(quickNotesModMessages);
  const store = useQuickNotesStore();
  const trimmedWsId = workspaceId?.trim() || null;

  const defaultScope: ScopeChoice =
    trimmedWsId && config?.scopeToWorkspaceByDefault !== false ? 'workspace' : 'all';
  const [scope, setScope] = useState<ScopeChoice>(defaultScope);
  const [target, setTarget] = useState<TargetChoice>(() =>
    resolveDefaultTarget(config?.defaultTargetAgent)
  );
  const [activeTab, setActiveTab] = useState<FilterTabId>('open');
  const [draft, setDraft] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [feedbackBanner, setFeedbackBanner] = useState<{
    tone: 'ok' | 'warn' | 'danger';
    text: string;
  } | null>(null);

  const bannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const isPopover = slot === 'titlebar.pill';
  const isSidebar = region === 'sidebar' && !isPopover;
  const effectiveScope: ScopeChoice = trimmedWsId ? scope : 'all';

  useEffect(() => {
    if (!store.hydrated && !store.loading) {
      void refreshQuickNotes();
    }
  }, [store.hydrated, store.loading]);

  useEffect(
    () => () => {
      if (bannerTimerRef.current !== null) clearTimeout(bannerTimerRef.current);
    },
    []
  );

  const showBanner = useCallback((tone: 'ok' | 'warn' | 'danger', text: string) => {
    setFeedbackBanner({ tone, text });
    if (bannerTimerRef.current !== null) clearTimeout(bannerTimerRef.current);
    bannerTimerRef.current = setTimeout(() => {
      setFeedbackBanner(null);
      bannerTimerRef.current = null;
    }, 4500);
  }, []);

  const scopedNotes = useMemo(() => {
    if (effectiveScope === 'all' || !trimmedWsId) return store.notes;
    return store.notes.filter((n) => !n.workspaceId || n.workspaceId === trimmedWsId);
  }, [effectiveScope, store.notes, trimmedWsId]);

  const tabCounts = useMemo(() => {
    const counts = { open: 0, investigating: 0, suggested: 0, done: 0 };
    for (const note of scopedNotes) {
      if (note.status === 'open') counts.open += 1;
      else if (note.status === 'investigating') counts.investigating += 1;
      else if (note.status === 'suggested') counts.suggested += 1;
      else if (note.status === 'done') counts.done += 1;
    }
    return counts;
  }, [scopedNotes]);

  const visibleNotes = useMemo(
    () => scopedNotes.filter((n) => n.status === activeTab),
    [activeTab, scopedNotes]
  );

  const tabs = useMemo<InstrumentTabItem[]>(
    () => [
      { id: 'open', label: t('tabOpen'), count: tabCounts.open },
      { id: 'investigating', label: t('tabActive'), count: tabCounts.investigating },
      { id: 'suggested', label: t('tabSuggested'), count: tabCounts.suggested },
      { id: 'done', label: t('tabDone'), count: tabCounts.done },
    ],
    [t, tabCounts]
  );

  const handleCreate = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const text = draft.trim();
      if (!text || submitting) return;
      setSubmitting(true);
      try {
        await addQuickNoteItem({
          text,
          workspaceId: effectiveScope === 'workspace' ? trimmedWsId : null,
          targetAgent: target === 'auto' ? null : target,
          source: 'desktop',
        });
        setDraft('');
        setActiveTab('open');
        inputRef.current?.focus();
      } catch (err) {
        console.warn('[QuickNotesMod] Failed to create quick note:', err);
        showBanner('danger', t('errorCreate'));
      } finally {
        setSubmitting(false);
      }
    },
    [draft, effectiveScope, showBanner, submitting, t, target, trimmedWsId]
  );

  const handleDispatch = useCallback(
    async (note: QuickNoteItem, explicitTarget?: TargetChoice) => {
      const targetArg =
        explicitTarget && explicitTarget !== 'auto'
          ? explicitTarget
          : note.targetAgent || (target === 'auto' ? undefined : target);
      try {
        const res = await dispatchQuickNoteItem(note.id, targetArg);
        if (res.dispatched) {
          showBanner('ok', t('dispatchedBanner', { agent: res.agentName || 'Agent' }));
          setActiveTab('investigating');
        } else {
          showBanner('warn', t('dispatchFallbackBanner', { reason: res.reason || '' }));
        }
      } catch (err) {
        console.warn('[QuickNotesMod] Failed to dispatch quick note:', err);
        showBanner('danger', t('errorDispatch'));
      }
    },
    [showBanner, t, target]
  );

  const handleToggleDone = useCallback(
    async (note: QuickNoteItem) => {
      const nextStatus: QuickNoteStatus = note.status === 'done' ? 'open' : 'done';
      try {
        await patchQuickNoteItem({ id: note.id, status: nextStatus });
      } catch (err) {
        console.warn('[QuickNotesMod] Failed to toggle note status:', err);
        showBanner('danger', t('errorUpdate'));
      }
    },
    [showBanner, t]
  );

  const handleSaveEdit = useCallback(
    async (id: string) => {
      const clean = editDraft.trim();
      if (!clean) return;
      try {
        await patchQuickNoteItem({ id, text: clean });
        setEditingId(null);
        setEditDraft('');
      } catch (err) {
        console.warn('[QuickNotesMod] Failed to save note edit:', err);
        showBanner('danger', t('errorUpdate'));
      }
    },
    [editDraft, showBanner, t]
  );

  const handleDelete = useCallback(
    async (id: string) => {
      try {
        await removeQuickNoteItem(id);
      } catch (err) {
        console.warn('[QuickNotesMod] Failed to delete quick note:', err);
        showBanner('danger', t('errorDelete'));
      }
    },
    [showBanner, t]
  );

  const handleOpenThread = useCallback((threadId: string) => {
    dispatchModIntent(
      { type: 'thread.focus', threadId },
      { explicitUserGesture: true, sourceModId: 'quick-notes' }
    );
  }, []);

  const handleOpenAgentsView = useCallback((agentId?: string | null) => {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(
      new CustomEvent('kite:navigate-mode', {
        detail: { mode: 'agents', ...(agentId ? { agentId } : {}) },
      })
    );
  }, []);

  if (isSidebar) {
    const latestOpen = scopedNotes.find((n) => n.status === 'open') ?? scopedNotes[0] ?? null;
    return (
      <div
        className="qn-sidebar-card"
        data-testid="mod-quick-notes-sidebar"
        role="group"
        aria-label={t('title')}
        onClick={() => onOpenInDock?.()}
      >
        <div className="qn-sidebar-card__header">
          <span className="qn-sidebar-card__brand">
            <NotebookPen size={12} aria-hidden="true" />
            <span className="qn-sidebar-card__title">{t('title')}</span>
          </span>
          <span className="qn-sidebar-card__count">
            {t('sidebarOpenCount', { count: tabCounts.open })}
          </span>
        </div>
        <p className="qn-sidebar-card__preview">
          {latestOpen ? latestOpen.text : t('sidebarEmpty')}
        </p>
        <form
          className="qn-sidebar-form"
          onClick={(e) => e.stopPropagation()}
          onSubmit={handleCreate}
        >
          <input
            type="text"
            className="qn-sidebar-form__input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={t('inputPlaceholder')}
            aria-label={t('inputAria')}
            data-testid="quick-notes-sidebar-input"
          />
          <button
            type="submit"
            className="qn-icon-btn qn-icon-btn--accent"
            disabled={!draft.trim() || submitting}
            aria-label={t('addButton')}
            title={t('addButton')}
          >
            <Plus size={12} aria-hidden="true" />
          </button>
        </form>
      </div>
    );
  }

  return (
    <InstrumentShell
      surface={isPopover ? 'elevated' : 'canvas'}
      density="compact"
      className={`qn-mod${isPopover ? ' qn-mod--popover' : ''}`}
      data-testid="mod-quick-notes"
    >
      {!isPopover && (
        <InstrumentHeader
          icon={<NotebookPen size={14} />}
          title={t('title')}
          subtitle={t('subtitle')}
          count={tabCounts.open}
          tone={tabCounts.open > 0 ? 'accent' : 'neutral'}
          actions={
            trimmedWsId ? (
              <div className="qn-scope-pills" role="group" aria-label={t('scopeWorkspace')}>
                <button
                  type="button"
                  className={`qn-chip${effectiveScope === 'workspace' ? ' qn-chip--active' : ''}`}
                  onClick={() => setScope('workspace')}
                >
                  {t('scopeWorkspace')}
                </button>
                <button
                  type="button"
                  className={`qn-chip${effectiveScope === 'all' ? ' qn-chip--active' : ''}`}
                  onClick={() => setScope('all')}
                >
                  {t('scopeAll')}
                </button>
              </div>
            ) : undefined
          }
        />
      )}

      <form className="qn-composer" onSubmit={handleCreate} data-testid="quick-notes-form">
        <div className="qn-composer__row">
          <input
            ref={inputRef}
            type="text"
            className="qn-composer__input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={t('inputPlaceholder')}
            aria-label={t('inputAria')}
            data-testid="quick-notes-input"
          />
          <button
            type="submit"
            className="qn-composer__submit"
            disabled={!draft.trim() || submitting}
            aria-label={t('addButton')}
            data-testid="quick-notes-add-btn"
          >
            {submitting ? <Loader2 size={13} className="qn-spin" /> : <Plus size={13} />}
          </button>
        </div>

        <div className="qn-composer__meta">
          <div className="qn-target-pills" role="radiogroup" aria-label={t('targetAny')}>
            {(
              [
                ['auto', t('targetAny')],
                ['evolution-architect', t('targetEvolution')],
                ['argos', t('targetArgos')],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={target === value}
                className={`qn-chip${target === value ? ' qn-chip--active' : ''}`}
                data-testid={`quick-notes-target-${value}`}
                onClick={() => setTarget(value)}
              >
                {label}
              </button>
            ))}
          </div>

          {isPopover && trimmedWsId ? (
            <button
              type="button"
              className={`qn-chip${effectiveScope === 'workspace' ? ' qn-chip--active' : ''}`}
              onClick={() => setScope((prev) => (prev === 'workspace' ? 'all' : 'workspace'))}
            >
              {effectiveScope === 'workspace' ? t('scopeWorkspace') : t('scopeAll')}
            </button>
          ) : null}
        </div>
      </form>

      {feedbackBanner ? (
        <div
          className="qn-banner"
          data-tone={feedbackBanner.tone}
          role="status"
          data-testid="quick-notes-banner"
        >
          <span>{feedbackBanner.text}</span>
          <button
            type="button"
            className="qn-banner__close"
            onClick={() => setFeedbackBanner(null)}
            aria-label={t('cancel')}
          >
            <X size={11} />
          </button>
        </div>
      ) : null}

      {store.error ? (
        <div className="qn-banner" data-tone="danger" role="alert">
          <span>{store.error || t('errorLoad')}</span>
        </div>
      ) : null}

      <InstrumentTabs
        tabs={tabs}
        activeId={activeTab}
        onChange={(id) => setActiveTab(id as FilterTabId)}
        variant="underline"
        ariaLabel={t('title')}
      />

      <div className="qn-list scroll-quiet" data-testid="quick-notes-list">
        {visibleNotes.length === 0 ? (
          <InstrumentEmpty
            icon={<Sparkles size={16} />}
            title={activeTab === 'open' ? t('emptyOpenTitle') : t('emptyFilterTitle')}
            hint={activeTab === 'open' ? t('emptyOpenDesc') : t('emptyFilterDesc')}
          />
        ) : (
          visibleNotes.map((note) => {
            const isBusy = store.busyIds.has(note.id);
            const isEditing = editingId === note.id;
            const targetLabel =
              note.targetAgent === 'evolution-architect'
                ? t('targetEvolution')
                : note.targetAgent === 'argos'
                  ? t('targetArgos')
                  : null;

            return (
              <article
                key={note.id}
                className="qn-card"
                data-status={note.status}
                data-testid={`quick-note-item-${note.id}`}
              >
                {isEditing ? (
                  <div className="qn-edit">
                    <textarea
                      className="qn-edit__textarea"
                      value={editDraft}
                      onChange={(e) => setEditDraft(e.target.value)}
                      rows={2}
                      data-testid="quick-note-edit-textarea"
                    />
                    <div className="qn-edit__actions">
                      <button
                        type="button"
                        className="qn-btn qn-btn--primary"
                        onClick={() => void handleSaveEdit(note.id)}
                        disabled={!editDraft.trim() || isBusy}
                      >
                        <Check size={11} />
                        <span>{t('save')}</span>
                      </button>
                      <button
                        type="button"
                        className="qn-btn"
                        onClick={() => {
                          setEditingId(null);
                          setEditDraft('');
                        }}
                      >
                        {t('cancel')}
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="qn-card__top">
                      <p className="qn-card__text">{note.text}</p>
                    </div>

                    <div className="qn-card__meta">
                      <span className="qn-pill" data-tone={statusTone(note.status)}>
                        {note.status === 'open'
                          ? t('statusOpen')
                          : note.status === 'investigating'
                            ? t('statusInvestigating')
                            : note.status === 'suggested'
                              ? t('statusSuggested')
                              : t('statusDone')}
                      </span>

                      {targetLabel ? <span className="qn-meta-tag">{targetLabel}</span> : null}

                      {note.source === 'mobile' ? (
                        <span className="qn-meta-tag">
                          <Smartphone size={10} aria-hidden="true" />
                          {t('sourceMobile')}
                        </span>
                      ) : note.source === 'voice' ? (
                        <span className="qn-meta-tag">
                          <Mic size={10} aria-hidden="true" />
                          {t('sourceVoice')}
                        </span>
                      ) : null}

                      <span className="qn-meta-age">{formatRelativeAge(note.createdAtUnixMs)}</span>
                    </div>

                    {note.agentFeedback ? (
                      <div className="qn-card__feedback">
                        <Sparkles size={11} className="qn-card__feedback-icon" aria-hidden="true" />
                        <span>{note.agentFeedback}</span>
                      </div>
                    ) : null}

                    <div className="qn-card__actions">
                      {note.status === 'open' ? (
                        <>
                          <button
                            type="button"
                            className="qn-btn qn-btn--accent"
                            disabled={isBusy}
                            data-testid={`quick-note-dispatch-evo-${note.id}`}
                            onClick={() => void handleDispatch(note, 'evolution-architect')}
                            title={t('sendToEvolution')}
                          >
                            {isBusy ? (
                              <Loader2 size={11} className="qn-spin" />
                            ) : (
                              <Send size={11} />
                            )}
                            <span>{t('targetEvolution')}</span>
                          </button>
                          <button
                            type="button"
                            className="qn-btn"
                            disabled={isBusy}
                            data-testid={`quick-note-dispatch-argos-${note.id}`}
                            onClick={() => void handleDispatch(note, 'argos')}
                            title={t('sendToArgos')}
                          >
                            <Sparkles size={11} />
                            <span>{t('targetArgos')}</span>
                          </button>
                        </>
                      ) : null}

                      {note.linkedThreadId ? (
                        <button
                          type="button"
                          className="qn-btn"
                          onClick={() => handleOpenThread(note.linkedThreadId!)}
                        >
                          <ArrowUpRight size={11} />
                          <span>{t('openThread')}</span>
                        </button>
                      ) : null}

                      {note.linkedSuggestionId ? (
                        <button
                          type="button"
                          className="qn-btn qn-btn--ok"
                          onClick={() => handleOpenAgentsView(note.linkedAgentId)}
                        >
                          <ExternalLink size={11} />
                          <span>{t('openAgents')}</span>
                        </button>
                      ) : null}

                      <span className="qn-card__spacer" />

                      <button
                        type="button"
                        className="qn-icon-btn"
                        disabled={isBusy}
                        aria-label={t('edit')}
                        title={t('edit')}
                        onClick={() => {
                          setEditingId(note.id);
                          setEditDraft(note.text);
                        }}
                      >
                        <Pencil size={11} />
                      </button>

                      <button
                        type="button"
                        className="qn-icon-btn"
                        disabled={isBusy}
                        aria-label={note.status === 'done' ? t('reopen') : t('markDone')}
                        title={note.status === 'done' ? t('reopen') : t('markDone')}
                        data-testid={`quick-note-done-${note.id}`}
                        onClick={() => void handleToggleDone(note)}
                      >
                        {note.status === 'done' ? (
                          <RotateCcw size={11} />
                        ) : (
                          <CheckCircle2 size={11} />
                        )}
                      </button>

                      <button
                        type="button"
                        className="qn-icon-btn qn-icon-btn--danger"
                        disabled={isBusy}
                        aria-label={t('delete')}
                        title={t('delete')}
                        data-testid={`quick-note-delete-${note.id}`}
                        onClick={() => void handleDelete(note.id)}
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
                  </>
                )}
              </article>
            );
          })
        )}
      </div>
    </InstrumentShell>
  );
};
