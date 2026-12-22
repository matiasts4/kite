import React, { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  TicketIssue,
  TicketState,
  TicketPriority,
  TaskExecutionRun,
  TicketSnapshot,
  COLUMNS,
} from './types';
import { PriorityGlyph, StateGlyph, TicketAvatar } from './TicketCard';
import { readStoredLabels, readStoredProjects } from './ticketStorage';
import { TagGlyph } from './ticketIcons';
import { openFileInCenterWorkbench } from '../../../lib/filePreviewNav';
import { SelectMenu } from '../../ui/SelectMenu';
import { ChevronLeftGlyph, ChevronRightGlyph, MoreHorizontalGlyph } from '../../dockIcons';
import { useMessages } from '../../../lib/i18n';
import {
  getExecutionStateLabel,
  getTicketPriorityLabel,
  getTicketStateLabel,
  ticketsPromptsWorkspacesMessages,
} from '../../../lib/i18n/messages/ticketsPromptsWorkspaces';

const ODD_PATH_SPLIT_RE = /((?:odd|\.kite)\/tasks\/[a-z0-9._-]+\.md)/g;

function renderDescriptionWithOddLinks(text: string): React.ReactNode {
  const parts = text.split(ODD_PATH_SPLIT_RE);
  if (parts.length === 1) return text;
  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <button
        key={`${idx}-${part}`}
        type="button"
        className="ticket-odd-link"
        onClick={() => openFileInCenterWorkbench({ path: part, preview: true })}
      >
        {part}
      </button>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    )
  );
}

const KITE_THREAD_ID_RE =
  /^(?:thr[-_][a-z0-9-]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

function parseSourceThread(raw?: string | null): {
  raw: string;
  isKiteThread: boolean;
  threadId: string;
} | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('thread:')) {
    const stripped = trimmed.slice('thread:'.length).trim();
    return {
      raw: trimmed,
      isKiteThread: Boolean(stripped),
      threadId: stripped,
    };
  }
  return {
    raw: trimmed,
    isKiteThread: KITE_THREAD_ID_RE.test(trimmed),
    threadId: trimmed,
  };
}

export interface TicketDetailViewProps {
  issue: TicketIssue;
  snapshot?: TicketSnapshot | null;
  run?: TaskExecutionRun | null;
  busy?: boolean;
  onBack: () => void;
  onSave: (tool: string, args: any) => Promise<boolean | void>;
  onArchive: (issue: TicketIssue) => void;
  onRestore?: (issue: TicketIssue) => void;
  onDispatch?: (issue: TicketIssue) => void;
}

const PRIORITY_ROWS: Array<{ id: string; value: string; priority: number }> = [
  { id: '0', value: 'No priority', priority: 0 },
  { id: '1', value: 'Urgent', priority: 1 },
  { id: '2', value: 'High', priority: 2 },
  { id: '3', value: 'Normal', priority: 3 },
  { id: '4', value: 'Low', priority: 4 },
];

function getPriorityId(priority: TicketPriority): string {
  if (typeof priority === 'number') return String(priority);
  switch (priority) {
    case 'Urgent':
      return '1';
    case 'High':
      return '2';
    case 'Medium':
    case 'Normal':
      return '3';
    case 'Low':
      return '4';
    default:
      return '0';
  }
}

const BotGlyph: React.FC<{ size?: number }> = ({ size = 13 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.8}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M12 8V4H8" />
    <rect width="16" height="12" x="4" y="8" rx="2" />
    <path d="M2 14h2" />
    <path d="M20 14h2" />
    <path d="M15 13v2" />
    <path d="M9 13v2" />
  </svg>
);

const ArchiveGlyph: React.FC<{ size?: number }> = ({ size = 13 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.8}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect width="20" height="5" x="2" y="3" rx="1" />
    <path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" />
    <path d="M10 12h4" />
  </svg>
);

const ArchiveRestoreGlyph: React.FC<{ size?: number }> = ({ size = 13 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.8}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect width="20" height="5" x="2" y="3" rx="1" />
    <path d="M4 8v11a2 2 0 0 0 2 2h2" />
    <path d="M20 8v11a2 2 0 0 1-2 2h-2" />
    <path d="m9 15 3-3 3 3" />
    <path d="M12 12v9" />
  </svg>
);

export const TicketDetailView: React.FC<TicketDetailViewProps> = ({
  issue,
  snapshot,
  run,
  busy = false,
  onBack,
  onSave,
  onArchive,
  onRestore,
  onDispatch,
}) => {
  const { locale, t } = useMessages(ticketsPromptsWorkspacesMessages);
  const [title, setTitle] = useState(issue.title);
  const [description, setDescription] = useState(issue.description || '');
  const [isEditingDescription, setIsEditingDescription] = useState(false);
  const [state, setState] = useState<TicketState>(issue.state);
  const [priority, setPriority] = useState<TicketPriority>(issue.priority);
  const [assignee, setAssignee] = useState(issue.assignee || '');
  const [delegate, setDelegate] = useState(issue.delegate || '');
  const [dueDate, setDueDate] = useState(issue.dueDate || '');
  const [actionsMenuOpen, setActionsMenuOpen] = useState(false);
  const [copiedThread, setCopiedThread] = useState(false);
  const actionsBtnRef = useRef<HTMLButtonElement>(null);

  const [comments, setComments] = useState<
    Array<{ id: string; author: string; text: string; time: string; isSystemCreated?: boolean; isCurrentUser?: boolean; isJustNow?: boolean }>
  >([
    {
      id: 'c1',
      author: 'Kite',
      text: '',
      isSystemCreated: true,
      time: new Date(issue.createdAt).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      }),
    },
  ]);
  const [commentText, setCommentText] = useState('');

  useEffect(() => {
    setTitle(issue.title);
    setDescription(issue.description || '');
    setState(issue.state);
    setPriority(issue.priority);
    setAssignee(issue.assignee || '');
    setDelegate(issue.delegate || '');
    setDueDate(issue.dueDate || '');
    setCopiedThread(false);
  }, [issue]);

  const handleTitleBlur = () => {
    if (!title.trim()) {
      setTitle(issue.title);
      return;
    }
    if (title.trim() !== issue.title) {
      void onSave('save_issue', { id: issue.id, title: title.trim() });
    }
  };

  const handleSaveDescription = async () => {
    await onSave('save_issue', { id: issue.id, description });
    setIsEditingDescription(false);
  };

  const handleStateChange = (newStateId: string) => {
    const next = newStateId as TicketState;
    setState(next);
    void onSave('save_issue', { id: issue.id, state: next });
  };

  const handlePriorityChange = (newPrioId: string) => {
    const row = PRIORITY_ROWS.find((r) => r.id === newPrioId);
    const next = row ? row.value : 'Normal';
    setPriority(next as TicketPriority);
    void onSave('save_issue', { id: issue.id, priority: next });
  };

  const handleAssigneeBlur = () => {
    void onSave('save_issue', { id: issue.id, assignee: assignee.trim() || null });
  };

  const handleDelegateBlur = () => {
    void onSave('save_issue', { id: issue.id, delegate: delegate.trim() || null });
  };

  const handleDueDateBlur = () => {
    void onSave('save_issue', { id: issue.id, dueDate: dueDate.trim() || null });
  };

  const handleToggleLabel = (labelName: string) => {
    const current = issue.labels || [];
    const next = current.includes(labelName)
      ? current.filter((l) => l !== labelName)
      : [...current, labelName];
    void onSave('save_issue', { id: issue.id, labels: next });
  };

  const handleAddComment = (e: React.FormEvent) => {
    e.preventDefault();
    if (!commentText.trim() || busy) return;
    setComments((prev) => [
      ...prev,
      {
        id: `c-${Date.now()}`,
        author: 'You',
        isCurrentUser: true,
        text: commentText.trim(),
        time: 'now',
        isJustNow: true,
      },
    ]);
    void onSave('save_comment', { issueId: issue.id, body: commentText.trim() });
    setCommentText('');
  };

  const handleCopySourceThread = async (value: string) => {
    try {
      await navigator.clipboard?.writeText(value);
      setCopiedThread(true);
    } catch {
      // ignore clipboard errors
    }
  };

  const rawLabels =
    snapshot?.labels && snapshot.labels.length > 0 ? snapshot.labels : readStoredLabels();
  const baseLabels = rawLabels.map((l) =>
    typeof l === 'string' ? { id: l, name: l } : { id: l.id, name: l.name }
  );
  const availableLabels = [...baseLabels];
  for (const existing of issue.labels ?? []) {
    if (!availableLabels.some((l) => l.name.toLowerCase() === existing.toLowerCase())) {
      availableLabels.push({ id: existing, name: existing });
    }
  }

  const availableProjects =
    snapshot?.projects && snapshot.projects.length > 0
      ? snapshot.projects
      : readStoredProjects();
  const parsedThread = parseSourceThread(issue.sourceThreadId);
  const otherIssues = (snapshot?.issues ?? []).filter(
    (t) => t.id !== issue.id && !t.archivedAt
  );

  const blockedByIssues = (snapshot?.issues ?? []).filter((t) =>
    (t.blocks ?? []).includes(issue.id)
  );

  const activeProject = availableProjects.find((p) => p.id === issue.projectId);

  return (
    <article aria-label={`${issue.id} ${title}`} className="ticket-detail">
      {/* Main Column */}
      <div className="ticket-detail__main">
        <header className="ticket-detail__bar">
          <button type="button" className="ticket-detail__back" onClick={onBack}>
            <ChevronLeftGlyph size={14} strokeWidth={2} />
            {t('tasksModuleTitle')}
          </button>
          <span className="ticket-detail__crumb">
            <ChevronRightGlyph size={11} strokeWidth={2} />
            <span className="ticket-detail__id">{issue.id}</span>
            {issue.archivedAt ? (
              <span className="ticket-detail__archived">{t('ticketsDetailArchivedBadge')}</span>
            ) : null}
          </span>
          <span className="ticket-row__spacer" />

          {onDispatch ? (
            <button
              type="button"
              className="secondary-button action-button--row"
              disabled={busy}
              onClick={() => onDispatch(issue)}
              title={t('ticketsDetailDispatchTitle')}
            >
              <span className="action-button__icon">
                <BotGlyph size={12} />
              </span>
              {t('ticketsDispatchButton')}
            </button>
          ) : null}

          <button
            ref={actionsBtnRef}
            type="button"
            className={`chrome-button${actionsMenuOpen ? ' chrome-button--selected' : ''}`}
            aria-expanded={actionsMenuOpen}
            aria-haspopup="menu"
            disabled={busy}
            onClick={() => setActionsMenuOpen((v) => !v)}
            title={t('ticketsTaskActionsAria')}
            aria-label={t('ticketsTaskActionsAria')}
          >
            <MoreHorizontalGlyph size={14} />
          </button>

          {actionsMenuOpen &&
            typeof document !== 'undefined' &&
            createPortal(
              <>
                <div
                  style={{ position: 'fixed', inset: 0, zIndex: 59 }}
                  onClick={() => setActionsMenuOpen(false)}
                />
                <div
                  role="menu"
                  aria-label={t('ticketsTaskActionsAria')}
                  className="ui-menu scroll-quiet"
                  style={(() => {
                    const rect = actionsBtnRef.current?.getBoundingClientRect();
                    return {
                      left: rect ? `${Math.max(8, rect.right - 180)}px` : '0px',
                      top: rect ? `${rect.bottom + 4}px` : '0px',
                      '--menu-origin': 'top right',
                    } as React.CSSProperties;
                  })()}
                >
                  {issue.archivedAt ? (
                    <div
                      role="menuitem"
                      tabIndex={-1}
                      className="ui-menu__row"
                      onClick={() => {
                        setActionsMenuOpen(false);
                        onRestore?.(issue);
                      }}
                    >
                      <span aria-hidden="true" className="ui-menu__icon">
                        <ArchiveRestoreGlyph size={13} />
                      </span>
                      <span className="ui-menu__label">
                        <span className="ui-menu__row-title">{t('ticketsActionRestore')}</span>
                      </span>
                    </div>
                  ) : (
                    <div
                      role="menuitem"
                      tabIndex={-1}
                      className="ui-menu__row"
                      onClick={() => {
                        setActionsMenuOpen(false);
                        onArchive(issue);
                      }}
                    >
                      <span aria-hidden="true" className="ui-menu__icon">
                        <ArchiveGlyph size={13} />
                      </span>
                      <span className="ui-menu__label">
                        <span className="ui-menu__row-title">{t('ticketsActionArchive')}</span>
                      </span>
                    </div>
                  )}
                </div>
              </>,
              document.querySelector('.app-frame--scaled') ?? document.body
            )}
        </header>

        <p className="ticket-detail__state">
          <StateGlyph state={state} size={14} />
          {getTicketStateLabel(state, locale)}
        </p>

        <input
          aria-label={t('ticketsTitleLabel')}
          className="ticket-detail__title"
          disabled={busy}
          maxLength={512}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={handleTitleBlur}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.currentTarget.blur();
            } else if (e.key === 'Escape') {
              setTitle(issue.title);
            }
          }}
        />

        {(issue.oddPath || issue.sourceAgent || parsedThread) ? (
          <div aria-label={t('ticketsDetailTraceabilityAria')} className="ticket-traceability">
            {issue.oddPath ? (
              <span className="ticket-traceability__item">
                <span className="ticket-traceability__label">ODD</span>
                <button
                  type="button"
                  className="ticket-traceability__btn ticket-traceability__btn--path"
                  title={t('ticketsDetailOpenOddTitle', { path: issue.oddPath })}
                  onClick={() => openFileInCenterWorkbench({ path: issue.oddPath!, preview: true })}
                >
                  <span className="ticket-traceability__btn-text">{issue.oddPath}</span>
                </button>
              </span>
            ) : null}

            {issue.sourceAgent ? (
              <span className="ticket-traceability__item">
                <span className="ticket-traceability__label">{t('ticketsAgentLabel')}</span>
                <span className="ticket-traceability__badge">{issue.sourceAgent}</span>
              </span>
            ) : null}

            {parsedThread ? (
              <span className="ticket-traceability__item">
                <span className="ticket-traceability__label">{t('ticketsDetailThreadLabel')}</span>
                {parsedThread.isKiteThread ? (
                  <button
                    type="button"
                    className="ticket-traceability__btn"
                    title={t('ticketsDetailOpenThreadTitle', { threadId: parsedThread.threadId })}
                    onClick={() => {
                      window.dispatchEvent(new CustomEvent('kite:navigate-mode', { detail: 'chat' }));
                      window.dispatchEvent(
                        new CustomEvent('kite:select-thread', {
                          detail: { threadId: parsedThread.threadId, mode: 'chat' },
                        })
                      );
                    }}
                  >
                    {t('ticketsDetailOpenThread')}
                  </button>
                ) : (
                  <>
                    <code className="ticket-traceability__code" title={parsedThread.raw}>
                      {parsedThread.raw}
                    </code>
                    <button
                      type="button"
                      className="ticket-traceability__btn"
                      onClick={() => void handleCopySourceThread(parsedThread.raw)}
                    >
                      {copiedThread ? t('commonCopied') : t('commonCopy')}
                    </button>
                  </>
                )}
              </span>
            ) : null}
          </div>
        ) : null}

        <section aria-label={t('ticketsDescriptionLabel')} className="ticket-description">
          {isEditingDescription ? (
            <>
              <textarea
                aria-label={t('ticketsDescriptionLabel')}
                disabled={busy}
                maxLength={65536}
                rows={6}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
              <div className="ticket-composer__actions">
                <button
                  type="button"
                  className="secondary-button action-button--row"
                  disabled={busy}
                  onClick={() => {
                    setDescription(issue.description || '');
                    setIsEditingDescription(false);
                  }}
                >
                  {t('ticketsDetailCancelDescription')}
                </button>
                <button
                  type="button"
                  className="primary-button action-button--row"
                  disabled={busy || description === (issue.description || '')}
                  onClick={() => void handleSaveDescription()}
                >
                  {t('ticketsDetailSaveDescription')}
                </button>
              </div>
            </>
          ) : (
            <>
              <p
                className={`ticket-detail__body${
                  description ? '' : ' ticket-detail__body--empty'
                }`}
              >
                {description ? renderDescriptionWithOddLinks(description) : t('ticketsDetailNoDescription')}
              </p>
              <button
                type="button"
                className="secondary-button action-button--row"
                disabled={busy}
                onClick={() => setIsEditingDescription(true)}
              >
                {t('ticketsDetailEditDescription')}
              </button>
            </>
          )}
        </section>

        {/* Execution Status Block (if a run exists for this task) */}
        {run ? (
          <section
            aria-label={t('ticketsDetailExecutionAria', { id: issue.id })}
            className="task-execution"
            style={{ marginBottom: 'var(--space-6)' }}
          >
            <p className="task-execution__title">
              {t('ticketsDetailExecutionAttempt', { attempt: run.attempt ?? 1 })}
            </p>
            <p className="task-execution__state">{getExecutionStateLabel(run.state, locale)}</p>
            {run.branch ? <p className="task-execution__branch">{run.branch}</p> : null}
            {run.summary ? <p className="task-execution__summary">{run.summary}</p> : null}
          </section>
        ) : null}

        {/* Activity & Comments Stream */}
        <section aria-label={t('ticketsDetailActivityHeading')} className="ticket-activity">
          <h2>{t('ticketsDetailActivityHeading')}</h2>
          <ol className="ticket-activity__list">
            {comments.map((c) => {
              const displayAuthor = c.isCurrentUser ? t('ticketsDetailAuthorYou') : c.author;
              const displayTime = c.isJustNow ? t('ticketsDetailTimeNow') : c.time;
              const displayText = c.isSystemCreated
                ? t('ticketsDetailCreatedActivity', { status: getTicketStateLabel(issue.state, locale) })
                : c.text;
              return (
                <li key={c.id} className="ticket-activity__entry">
                  <TicketAvatar name={displayAuthor} kind="Assignee" size={20} />
                  <div className="ticket-activity__content">
                    <p className="ticket-activity__meta">
                      <strong>{displayAuthor}</strong>
                      <time>{displayTime}</time>
                    </p>
                    <p className="ticket-activity__body">{displayText}</p>
                  </div>
                </li>
              );
            })}
          </ol>

          <form className="ticket-composer" onSubmit={handleAddComment}>
            <textarea
              aria-label={t('ticketsDetailCommentLabel')}
              maxLength={65536}
              placeholder={t('ticketsDetailCommentPlaceholder')}
              rows={3}
              value={commentText}
              onChange={(e) => setCommentText(e.target.value)}
            />
            <div className="ticket-composer__actions">
              <button
                type="submit"
                className="primary-button action-button--row"
                disabled={busy || !commentText.trim()}
              >
                {t('ticketsDetailCommentButton')}
              </button>
            </div>
          </form>
        </section>
      </div>

      {/* Properties Sidebar */}
      <aside aria-label={t('ticketsDetailPropertiesHeading')} className="ticket-properties">
        <h2>{t('ticketsDetailPropertiesHeading')}</h2>

        <div className="ticket-properties__row">
          <span className="ticket-properties__label">{t('ticketsStatusLabel')}</span>
          <span className="ticket-properties__value">
            <SelectMenu
              disabled={busy}
              label={t('ticketsStatusLabel')}
              variant="field"
              minWidth={220}
              value={state}
              triggerIcon={<StateGlyph state={state} />}
              triggerLabel={getTicketStateLabel(state, locale)}
              rows={COLUMNS.map((col) => ({
                id: col,
                title: getTicketStateLabel(col, locale),
                icon: <StateGlyph state={col} />,
              }))}
              onSelect={handleStateChange}
            />
          </span>
        </div>

        <div className="ticket-properties__row">
          <span className="ticket-properties__label">{t('ticketsPriorityLabel')}</span>
          <span className="ticket-properties__value">
            <SelectMenu
              disabled={busy}
              label={t('ticketsPriorityLabel')}
              variant="field"
              minWidth={220}
              value={getPriorityId(priority)}
              triggerIcon={<PriorityGlyph priority={priority} />}
              triggerLabel={getTicketPriorityLabel(priority, locale)}
              rows={PRIORITY_ROWS.map((r) => ({
                id: r.id,
                title: getTicketPriorityLabel(r.id, locale),
                icon: <PriorityGlyph priority={r.priority} />,
              }))}
              onSelect={handlePriorityChange}
            />
          </span>
        </div>

        <div className="ticket-properties__row">
          <span className="ticket-properties__label">{t('ticketsAssigneeLabel')}</span>
          <span className="ticket-properties__value">
            <span className="ticket-inline">
              <TicketAvatar name={assignee || null} kind="Assignee" size={18} />
              <input
                aria-label={t('ticketsAssigneeLabel')}
                className="ticket-inline__input"
                disabled={busy}
                maxLength={160}
                placeholder={t('ticketsDetailNobody')}
                value={assignee}
                onChange={(e) => setAssignee(e.target.value)}
                onBlur={handleAssigneeBlur}
              />
            </span>
          </span>
        </div>

        <div className="ticket-properties__row">
          <span className="ticket-properties__label">{t('ticketsDetailDelegateLabel')}</span>
          <span className="ticket-properties__value">
            <span className="ticket-inline">
              <TicketAvatar name={delegate || null} kind="Delegate" size={18} />
              <input
                aria-label={t('ticketsDetailDelegateLabel')}
                className="ticket-inline__input"
                disabled={busy}
                maxLength={160}
                placeholder={t('ticketsDetailNoAgent')}
                value={delegate}
                onChange={(e) => setDelegate(e.target.value)}
                onBlur={handleDelegateBlur}
              />
            </span>
          </span>
        </div>

        <div className="ticket-properties__row">
          <span className="ticket-properties__label">{t('ticketsLabelsLabel')}</span>
          <span className="ticket-properties__value">
            <SelectMenu
              disabled={busy}
              label={t('ticketsLabelsLabel')}
              variant="field"
              minWidth={220}
              closeOnSelect={false}
              value=""
              triggerLabel={
                (issue.labels ?? []).length > 0 ? issue.labels.join(', ') : t('ticketsDetailAddLabel')
              }
              rows={availableLabels.map((lbl) => ({
                id: lbl.name,
                title: lbl.name,
                icon: <TagGlyph size={12} />,
                selected: (issue.labels ?? []).includes(lbl.name),
              }))}
              onSelect={handleToggleLabel}
            />
          </span>
        </div>

        <div className="ticket-properties__row">
          <span className="ticket-properties__label">{t('ticketsProjectLabel')}</span>
          <span className="ticket-properties__value">
            <SelectMenu
              disabled={busy}
              label={t('ticketsProjectLabel')}
              variant="field"
              minWidth={220}
              value={issue.projectId ?? ''}
              triggerLabel={activeProject?.name ?? t('ticketsNoProject')}
              rows={[
                { id: '', title: t('ticketsNoProject') },
                ...availableProjects.map((p) => ({ id: p.id, title: p.name })),
              ]}
              onSelect={(id) =>
                void onSave('save_issue', { id: issue.id, projectId: id || null })
              }
            />
          </span>
        </div>

        <div className="ticket-properties__row">
          <span className="ticket-properties__label">{t('ticketsDueDateLabel')}</span>
          <span className="ticket-properties__value">
            <span className="ticket-inline">
              <input
                aria-label={t('ticketsDueDateLabel')}
                className="ticket-inline__input"
                disabled={busy}
                maxLength={160}
                placeholder={t('ticketsDueDatePlaceholder')}
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                onBlur={handleDueDateBlur}
              />
            </span>
          </span>
        </div>

        <div aria-hidden="true" className="ticket-properties__rule" />

        <div className="ticket-properties__row">
          <span className="ticket-properties__label">{t('ticketsDetailParentLabel')}</span>
          <span className="ticket-properties__value">
            <SelectMenu
              disabled={busy || otherIssues.length === 0}
              label={t('ticketsDetailParentLabel')}
              variant="field"
              minWidth={220}
              value={issue.parentId ?? ''}
              triggerLabel={issue.parentId ?? t('ticketsDetailNoParent')}
              rows={[
                { id: '', title: t('ticketsDetailNoParent') },
                ...otherIssues.map((t) => ({
                  id: t.id,
                  title: t.id,
                  detail: t.title,
                  icon: <StateGlyph state={t.state} />,
                })),
              ]}
              onSelect={(id) =>
                void onSave('save_issue', { id: issue.id, parentId: id || null })
              }
            />
          </span>
        </div>

        <div className="ticket-properties__row">
          <span className="ticket-properties__label">{t('ticketsDetailBlocksLabel')}</span>
          <span className="ticket-properties__value">
            <SelectMenu
              disabled={busy || otherIssues.length === 0}
              label={t('ticketsDetailBlocksLabel')}
              variant="field"
              minWidth={220}
              closeOnSelect={false}
              value=""
              triggerLabel={
                (issue.blocks ?? []).length > 0
                  ? (issue.blocks ?? []).join(', ')
                  : t('ticketsDetailNothing')
              }
              rows={otherIssues.map((t) => ({
                id: t.id,
                title: t.id,
                detail: t.title,
                icon: <StateGlyph state={t.state} />,
                selected: (issue.blocks ?? []).includes(t.id),
              }))}
              onSelect={(id) => {
                const cur = issue.blocks ?? [];
                const next = cur.includes(id)
                  ? cur.filter((x) => x !== id)
                  : [...cur, id];
                void onSave('save_issue', { id: issue.id, blocks: next });
              }}
            />
          </span>
        </div>

        <div className="ticket-properties__row">
          <span className="ticket-properties__label">{t('ticketsDetailBlockedByLabel')}</span>
          <span className="ticket-properties__value">
            <span className="ticket-properties__static">
              {blockedByIssues.length > 0
                ? blockedByIssues.map((t) => t.id).join(', ')
                : t('ticketsDetailNothing')}
            </span>
          </span>
        </div>

        <div className="ticket-properties__row">
          <span className="ticket-properties__label">{t('ticketsDetailRelatedLabel')}</span>
          <span className="ticket-properties__value">
            <SelectMenu
              disabled={busy || otherIssues.length === 0}
              label={t('ticketsDetailRelatedLabel')}
              variant="field"
              minWidth={220}
              closeOnSelect={false}
              value=""
              triggerLabel={
                (issue.relatedTo ?? []).length > 0
                  ? (issue.relatedTo ?? []).join(', ')
                  : t('ticketsDetailNothing')
              }
              rows={otherIssues.map((t) => ({
                id: t.id,
                title: t.id,
                detail: t.title,
                icon: <StateGlyph state={t.state} />,
                selected: (issue.relatedTo ?? []).includes(t.id),
              }))}
              onSelect={(id) => {
                const cur = issue.relatedTo ?? [];
                const next = cur.includes(id)
                  ? cur.filter((x) => x !== id)
                  : [...cur, id];
                void onSave('save_issue', { id: issue.id, relatedTo: next });
              }}
            />
          </span>
        </div>

        <div className="ticket-properties__row">
          <span className="ticket-properties__label">{t('ticketsDetailDuplicateOfLabel')}</span>
          <span className="ticket-properties__value">
            <SelectMenu
              disabled={busy || otherIssues.length === 0}
              label={t('ticketsDetailDuplicateOfLabel')}
              variant="field"
              minWidth={220}
              value={issue.duplicateOf ?? ''}
              triggerLabel={issue.duplicateOf ?? t('ticketsDetailNotDuplicate')}
              rows={[
                { id: '', title: t('ticketsDetailNotDuplicate') },
                ...otherIssues.map((t) => ({
                  id: t.id,
                  title: t.id,
                  detail: t.title,
                  icon: <StateGlyph state={t.state} />,
                })),
              ]}
              onSelect={(id) =>
                void onSave('save_issue', { id: issue.id, duplicateOf: id || null })
              }
            />
          </span>
        </div>
      </aside>
    </article>
  );
};
