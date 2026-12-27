import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  Circle,
  ExternalLink,
  Eye,
  GitBranch,
  Loader2,
  Mic,
  NotebookPen,
  Pencil,
  RotateCcw,
  Send,
  Smartphone,
  Sparkles,
  Tag,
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
  InstrumentShell,
  InstrumentTabs,
  type InstrumentTabItem,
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

const ICON_PROPS = { size: 14, strokeWidth: 1.5, 'aria-hidden': true as const };

function formatRelativeAge(createdAtMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - createdAtMs) / 1000));
  if (diffSec < 60) return 'now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function formatWorkspaceChipLabel(workspaceId: string): string {
  const trimmed = workspaceId.trim();
  const cleaned = trimmed.replace(/^ws[-_]/i, '');
  if (!cleaned) return trimmed;
  const segments = cleaned.split(/[\\/]/).filter(Boolean);
  return segments[segments.length - 1] || cleaned;
}

function resolveDefaultTarget(raw: unknown): TargetChoice {
  if (raw === 'evolution-architect' || raw === 'argos') return raw;
  return 'auto';
}

function noteDotTone(note: QuickNoteItem): 'neutral' | 'accent' | 'warn' | 'ok' {
  if (note.status === 'investigating') return 'warn';
  if (note.status === 'suggested') return 'ok';
  if (note.status === 'done') return 'neutral';
  if (note.targetAgent === 'argos') return 'warn';
  if (note.targetAgent === 'evolution-architect') return 'accent';
  return 'neutral';
}

function renderTargetIcon(target: TargetChoice) {
  if (target === 'evolution-architect') return <GitBranch {...ICON_PROPS} />;
  if (target === 'argos') return <Eye {...ICON_PROPS} />;
  return <Circle {...ICON_PROPS} />;
}

export const QuickNotesMod: React.FC<ModRendererProps> = ({
  region,
  slot,
  config,
  workspaceId,
  onAction,
  onOpenInDock,
}) => {
  const { t, locale } = useMessages(quickNotesModMessages);
  const store = useQuickNotesStore();
  const trimmedWsId = workspaceId?.trim() || null;
  const isEs = locale === 'es';

  const ui = useMemo(
    () => ({
      capture: isEs ? 'Capturar' : 'Capture',
      capturePlaceholder: isEs
        ? 'Anotá una idea para Argos o Evolution Architect…'
        : 'Jot an idea for Argos or Evolution Architect…',
      mobileSynced: isEs ? 'Móvil sincronizado' : 'Mobile synced',
      mobileSyncedTitle: (count: number) =>
        count > 0
          ? isEs
            ? `${count} sincronizadas desde Kite Mobile`
            : `${count} synced from Kite Mobile`
          : isEs
            ? 'Sincronizado con Kite Mobile'
            : 'Synced with Kite Mobile',
      promote: isEs ? 'Promover' : 'Promote',
      resolve: isEs ? 'Resolver' : 'Resolve',
      reopenShort: isEs ? 'Reabrir' : 'Reopen',
      sidebarTitle: isEs ? 'Notas rápidas' : 'Quick notes',
      sidebarPlaceholder: isEs ? 'Agregar nota rápida…' : 'Add quick note…',
      pillShort: isEs ? 'Notas' : 'Notes',
      scopeHint: (isWorkspace: boolean) =>
        isWorkspace
          ? isEs
            ? 'Filtrado al workspace actual. Clic para ver todas.'
            : 'Scoped to current workspace. Click to view all.'
          : isEs
            ? 'Mostrando todos los workspaces. Clic para filtrar.'
            : 'Showing all workspaces. Click to scope to workspace.',
    }),
    [isEs]
  );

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
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const isPopover = slot === 'titlebar.pill';
  const isStatusBar = (region === 'status-bar' || slot === 'status-bar') && !isPopover;
  const isSidebar = region === 'sidebar' && !isPopover && !isStatusBar;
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

  const mobileCount = useMemo(
    () => store.notes.reduce((acc, note) => acc + (note.source === 'mobile' ? 1 : 0), 0),
    [store.notes]
  );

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

  const submitDraft = useCallback(async () => {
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
  }, [draft, effectiveScope, showBanner, submitting, t, target, trimmedWsId]);

  const handleCreate = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      e.stopPropagation();
      await submitDraft();
    },
    [submitDraft]
  );

  const handleComposerKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        void submitDraft();
      }
    },
    [submitDraft]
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

  const handleOpenOverlay = useCallback(() => {
    if (onOpenInDock) {
      onOpenInDock();
      return;
    }
    dispatchModIntent(
      {
        type: 'overlay.open',
        modId: 'quick-notes',
        title: 'Quick Notes & Ideas',
        widthPx: 420,
        heightPx: 540,
        overlayKind: 'popup',
      },
      {
        explicitUserGesture: true,
        sourceModId: 'quick-notes',
        onLegacyAction: onAction,
      }
    );
  }, [onAction, onOpenInDock]);

  if (isStatusBar) {
    return (
      <button
        type="button"
        className="qn-statusbar-pill"
        data-testid="mod-quick-notes-statusbar"
        onClick={handleOpenOverlay}
        title={t('pillTooltip', { open: tabCounts.open, suggested: tabCounts.suggested })}
        aria-label={`${t('title')}: ${t('sidebarOpenCount', { count: tabCounts.open })}`}
      >
        <NotebookPen {...ICON_PROPS} />
        <span className="qn-statusbar-pill__label">{ui.pillShort}</span>
        <span className="qn-statusbar-pill__sep" aria-hidden="true" />
        <span className="qn-statusbar-pill__count">{tabCounts.open}</span>
      </button>
    );
  }

  if (isSidebar) {
    const recentNotes = scopedNotes.filter((n) => n.status === 'open').slice(0, 2);
    const sidebarRows = recentNotes.length > 0 ? recentNotes : scopedNotes.slice(0, 2);

    return (
      <div
        className="qn-sidebar-card"
        data-testid="mod-quick-notes-sidebar"
        role="group"
        aria-label={t('title')}
        onClick={() => onOpenInDock?.()}
      >
        <div className="qn-sidebar-card__header">
          <span className="qn-sidebar-card__title">{ui.sidebarTitle}</span>
          <span className="qn-sidebar-card__count">
            {t('sidebarOpenCount', { count: tabCounts.open })}
          </span>
        </div>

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
            placeholder={ui.sidebarPlaceholder}
            aria-label={t('inputAria')}
            data-testid="quick-notes-sidebar-input"
          />
          <button
            type="submit"
            className="qn-sidebar-form__submit"
            disabled={!draft.trim() || submitting}
            aria-label={t('addButton')}
            title={t('addButton')}
          >
            {submitting ? <Loader2 {...ICON_PROPS} className="qn-spin" /> : <Send {...ICON_PROPS} />}
          </button>
        </form>

        {sidebarRows.length > 0 ? (
          <div className="qn-sidebar-list">
            {sidebarRows.map((note) => (
              <div key={note.id} className="qn-sidebar-row">
                <span className="qn-sidebar-row__text">{note.text}</span>
                <span className="qn-sidebar-row__age">
                  {formatRelativeAge(note.createdAtUnixMs)}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="qn-sidebar-card__empty">{t('sidebarEmpty')}</p>
        )}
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
      <header className="qn-header">
        <div className="qn-header__identity">
          <h2 className="qn-header__title">{t('title')}</h2>
          <span className="qn-header__count">
            {t('sidebarOpenCount', { count: tabCounts.open })}
          </span>
        </div>
        <span
          className="qn-header__sync"
          title={ui.mobileSyncedTitle(mobileCount)}
        >
          <Smartphone {...ICON_PROPS} />
          <span>{ui.mobileSynced}</span>
        </span>
      </header>

      <div className="qn-body">
        <form className="qn-composer" onSubmit={handleCreate} data-testid="quick-notes-form">
          <textarea
            ref={inputRef}
            className="qn-composer__input"
            rows={2}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleComposerKeyDown}
            placeholder={ui.capturePlaceholder}
            aria-label={t('inputAria')}
            data-testid="quick-notes-input"
          />

          <div className="qn-composer__toolbar">
            <div className="qn-composer__chips">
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
                    {renderTargetIcon(value)}
                    <span>{label}</span>
                  </button>
                ))}
              </div>

              {trimmedWsId ? (
                <button
                  type="button"
                  className={`qn-chip qn-chip--scope${effectiveScope === 'workspace' ? ' qn-chip--scoped' : ''}`}
                  data-testid="quick-notes-scope-chip"
                  title={ui.scopeHint(effectiveScope === 'workspace')}
                  onClick={() => setScope((prev) => (prev === 'workspace' ? 'all' : 'workspace'))}
                >
                  <Tag {...ICON_PROPS} />
                  <span>
                    {effectiveScope === 'workspace'
                      ? formatWorkspaceChipLabel(trimmedWsId)
                      : t('scopeAll')}
                  </span>
                </button>
              ) : null}
            </div>

            <button
              type="submit"
              className="qn-capture-btn"
              disabled={!draft.trim() || submitting}
              aria-label={t('addButton')}
              data-testid="quick-notes-add-btn"
            >
              {submitting ? <Loader2 {...ICON_PROPS} className="qn-spin" /> : null}
              <span>{ui.capture}</span>
            </button>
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
              <X {...ICON_PROPS} />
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
          className="qn-tabs"
        />

        <div className="qn-list scroll-quiet" data-testid="quick-notes-list">
          {visibleNotes.length === 0 ? (
            <InstrumentEmpty
              icon={<Sparkles {...ICON_PROPS} />}
              title={activeTab === 'open' ? t('emptyOpenTitle') : t('emptyFilterTitle')}
              hint={activeTab === 'open' ? t('emptyOpenDesc') : t('emptyFilterDesc')}
            />
          ) : (
            visibleNotes.map((note) => {
              const isBusy = store.busyIds.has(note.id);
              const isEditing = editingId === note.id;
              const hasDetail = Boolean(
                note.agentFeedback || note.linkedThreadId || note.linkedSuggestionId
              );

              return (
                <article
                  key={note.id}
                  className={`qn-row${isEditing ? ' qn-row--editing' : ''}`}
                  data-status={note.status}
                  data-busy={isBusy ? 'true' : undefined}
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
                          className="qn-capture-btn"
                          onClick={() => void handleSaveEdit(note.id)}
                          disabled={!editDraft.trim() || isBusy}
                        >
                          <Check {...ICON_PROPS} />
                          <span>{t('save')}</span>
                        </button>
                        <button
                          type="button"
                          className="qn-action-btn"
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
                      <div className="qn-row__main">
                        <span
                          className="qn-row__dot"
                          data-tone={noteDotTone(note)}
                          aria-hidden="true"
                        />
                        <span className="qn-row__text" title={note.text}>
                          {note.text}
                        </span>
                        {note.source === 'mobile' ? (
                          <span className="qn-row__source" title={t('sourceMobile')}>
                            <Smartphone {...ICON_PROPS} />
                          </span>
                        ) : note.source === 'voice' ? (
                          <span className="qn-row__source" title={t('sourceVoice')}>
                            <Mic {...ICON_PROPS} />
                          </span>
                        ) : null}
                        <span className="qn-row__age">
                          {formatRelativeAge(note.createdAtUnixMs)}
                        </span>

                        <div className="qn-row__actions">
                          {note.status === 'open' ? (
                            <>
                              <button
                                type="button"
                                className="qn-action-btn"
                                disabled={isBusy}
                                data-testid={`quick-note-dispatch-evo-${note.id}`}
                                onClick={() => void handleDispatch(note, 'evolution-architect')}
                                title={t('sendToEvolution')}
                              >
                                {isBusy ? (
                                  <Loader2 {...ICON_PROPS} className="qn-spin" />
                                ) : (
                                  <span>{ui.promote}</span>
                                )}
                              </button>
                              <button
                                type="button"
                                className="qn-icon-btn"
                                disabled={isBusy}
                                data-testid={`quick-note-dispatch-argos-${note.id}`}
                                onClick={() => void handleDispatch(note, 'argos')}
                                aria-label={t('sendToArgos')}
                                title={t('sendToArgos')}
                              >
                                <Eye {...ICON_PROPS} />
                              </button>
                            </>
                          ) : null}

                          <button
                            type="button"
                            className="qn-action-btn"
                            disabled={isBusy}
                            aria-label={note.status === 'done' ? t('reopen') : t('markDone')}
                            title={note.status === 'done' ? t('reopen') : t('markDone')}
                            data-testid={`quick-note-done-${note.id}`}
                            onClick={() => void handleToggleDone(note)}
                          >
                            {note.status === 'done' ? (
                              <>
                                <RotateCcw {...ICON_PROPS} />
                                <span>{ui.reopenShort}</span>
                              </>
                            ) : (
                              <span>{ui.resolve}</span>
                            )}
                          </button>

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
                            <Pencil {...ICON_PROPS} />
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
                            <Trash2 {...ICON_PROPS} />
                          </button>
                        </div>
                      </div>

                      {hasDetail ? (
                        <div className="qn-row__detail">
                          {note.agentFeedback ? (
                            <div className="qn-row__feedback">
                              <Sparkles {...ICON_PROPS} />
                              <span>{note.agentFeedback}</span>
                            </div>
                          ) : null}
                          <div className="qn-row__links">
                            {note.linkedThreadId ? (
                              <button
                                type="button"
                                className="qn-action-btn"
                                onClick={() => handleOpenThread(note.linkedThreadId!)}
                              >
                                <ArrowUpRight {...ICON_PROPS} />
                                <span>{t('openThread')}</span>
                              </button>
                            ) : null}
                            {note.linkedSuggestionId ? (
                              <button
                                type="button"
                                className="qn-action-btn"
                                onClick={() => handleOpenAgentsView(note.linkedAgentId)}
                              >
                                <ExternalLink {...ICON_PROPS} />
                                <span>{t('openAgents')}</span>
                              </button>
                            ) : null}
                          </div>
                        </div>
                      ) : null}
                    </>
                  )}
                </article>
              );
            })
          )}
        </div>
      </div>
    </InstrumentShell>
  );
};
