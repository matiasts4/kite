import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  BellOff,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileCode2,
  GitPullRequest,
  Inbox,
  MessageSquare,
  Plus,
  RotateCcw,
  Send,
  ShieldAlert,
  X,
} from 'lucide-react';
import { useExtensionSharedState } from '../../../lib/extensions/extensionSharedBus';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import type { ModAskItem } from '../../../lib/mods/modTypes';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import {
  InstrumentEmpty,
  InstrumentRow,
  InstrumentShell,
  InstrumentTabs,
  type InstrumentTabItem,
  type InstrumentTone,
} from '../kit/InstrumentPrimitives';
import {
  DECISIONS_INBOX_FINDINGS_BUS_KEY,
  GIT_WORKBENCH_PR_SUMMARY_BUS_KEY,
  addLocalFinding,
  computeInboxCounts,
  dismissFinding,
  enrichAskItem,
  hydrateFindings,
  hydratePrSummary,
  markFindingConverted,
  pruneExpiredSnoozes,
  publishInboxCounts,
  restoreFinding,
  snoozeItem,
  useDecisionsInboxState,
  wakeItem,
  type DecisionFinding,
  type DecisionOption,
  type DecisionPrItem,
  type EnrichedDecisionAsk,
  type FindingSeverity,
} from './decisionsInboxStore';
import { isWindowVisiblyActive, subscribeWindowResume } from '../../app/windowVisibility';
import './decisions-inbox-mod.css';

type InboxTabId = 'asks' | 'finds' | 'prs';

const KIND_LABELS: Record<ModAskItem['kind'], string> = {
  approval: 'Approval',
  'show-question': 'Question',
  error: 'Error',
};

const PR_STATUS_LABELS: Record<DecisionPrItem['status'], string> = {
  'awaiting-review': 'Awaiting review',
  'changes-requested': 'Changes requested',
  'failing-checks': 'Checks failing',
  ready: 'Ready',
};

const SEVERITY_LABELS: Record<FindingSeverity, string> = {
  high: 'High',
  medium: 'Medium',
  low: 'Low',
};

const askTone = (ask: ModAskItem): InstrumentTone =>
  ask.kind === 'error' || ask.urgent ? 'danger' : ask.kind === 'approval' ? 'warn' : 'accent';

const askPriority = (ask: ModAskItem): number =>
  ask.kind === 'error' || ask.urgent ? 0 : ask.kind === 'approval' ? 1 : 2;

function formatAgeLabel(createdAtMs: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((nowMs - createdAtMs) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const mins = Math.floor(diffSec / 60);
  return mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h`;
}

function formatSnoozeRemaining(untilMs: number | null, nowMs: number): string {
  return untilMs ? `${Math.max(1, Math.ceil((untilMs - nowMs) / 60_000))}m left` : '0m';
}

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return true;
  return target.isContentEditable || Boolean(target.closest('[contenteditable="true"]'));
}

export const DecisionsInboxMod: React.FC<ModRendererProps> = ({
  region,
  slot,
  config,
  onAction,
  onOpenInDock,
}) => {
  const asks = useModHostSlice('asks');
  const agents = useModHostSlice('agents');
  const threads = useModHostSlice('threads');
  const git = useModHostSlice('git');
  const persisted = useDecisionsInboxState();
  const [busFindings] = useExtensionSharedState<unknown>(DECISIONS_INBOX_FINDINGS_BUS_KEY, null);
  const [busPrSummary] = useExtensionSharedState<unknown>(GIT_WORKBENCH_PR_SUMMARY_BUS_KEY, null);

  const [activeTab, setActiveTab] = useState<InboxTabId>('asks');
  const [selectedAskId, setSelectedAskId] = useState<string | null>(null);
  const [snoozedOpen, setSnoozedOpen] = useState(false);
  const [dismissedOpen, setDismissedOpen] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const [newFindingSeverity, setNewFindingSeverity] = useState<FindingSeverity>('medium');
  const [newFindingSummary, setNewFindingSummary] = useState('');
  const [newFindingFile, setNewFindingFile] = useState('');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const showShowQuestions = config?.showShowQuestions !== false;
  const autoJumpOnResolve = config?.autoJumpOnResolve === true;
  const isCompactSlot = slot === 'sidebar.top-bar' || slot === 'titlebar.pill' || region === 'status-bar';

  useEffect(() => {
    const tick = () => {
      if (!isWindowVisiblyActive()) return;
      const nextNow = Date.now();
      setNowMs(nextNow);
      pruneExpiredSnoozes(nextNow);
    };
    const timer = window.setInterval(tick, 30_000);
    const unsubResume = subscribeWindowResume(tick);
    return () => {
      window.clearInterval(timer);
      unsubResume();
    };
  }, []);

  const threadTitleById = useMemo(() => new Map(threads.map((i) => [i.id, i.title])), [threads]);
  const agentNameById = useMemo(() => new Map(agents.map((i) => [i.id, i.name])), [agents]);

  const enrichedAsks = useMemo(() => {
    const allowed = showShowQuestions ? asks : asks.filter((i) => i.kind !== 'show-question');
    return allowed
      .map((item) => enrichAskItem(item, persisted.snoozedUntilById, nowMs))
      .sort((a, b) => askPriority(a) - askPriority(b) || b.createdAtMs - a.createdAtMs);
  }, [asks, nowMs, persisted.snoozedUntilById, showShowQuestions]);

  const unsnoozedAsks = useMemo(() => enrichedAsks.filter((i) => !i.isSnoozed), [enrichedAsks]);
  const snoozedAsks = useMemo(() => enrichedAsks.filter((i) => i.isSnoozed), [enrichedAsks]);
  const allFindings = useMemo(() => hydrateFindings(busFindings, persisted), [busFindings, persisted]);
  const activeFindings = useMemo(() => allFindings.filter((i) => !i.dismissed), [allFindings]);
  const dismissedFindings = useMemo(() => allFindings.filter((i) => i.dismissed), [allFindings]);
  const prs = useMemo(() => hydratePrSummary(busPrSummary, git), [busPrSummary, git]);
  const counts = useMemo(
    () => computeInboxCounts(enrichedAsks, allFindings, prs),
    [allFindings, enrichedAsks, prs]
  );

  useEffect(() => {
    publishInboxCounts(counts);
  }, [counts]);

  const effectiveSelectedAskId = useMemo(
    () =>
      selectedAskId && unsnoozedAsks.some((i) => i.id === selectedAskId)
        ? selectedAskId
        : unsnoozedAsks[0]?.id ?? null,
    [selectedAskId, unsnoozedAsks]
  );

  const intentOpts = useMemo(
    () => ({ explicitUserGesture: true, sourceModId: 'decisions-inbox', onLegacyAction: onAction }) as const,
    [onAction]
  );

  const openInboxOverlay = useCallback(() => {
    if (onOpenInDock) {
      onOpenInDock();
      return;
    }
    dispatchModIntent(
      {
        type: 'overlay.open',
        modId: 'decisions-inbox',
        overlayKind: 'popup',
        widthPx: 520,
        heightPx: 580,
        anchor: 'right',
        closeOnBackdrop: true,
      },
      intentOpts
    );
  }, [intentOpts, onOpenInDock]);

  const handleFocusThread = useCallback(
    (threadId: string) => dispatchModIntent({ type: 'thread.focus', threadId }, intentOpts),
    [intentOpts]
  );

  const handleOptionAction = useCallback(
    (ask: EnrichedDecisionAsk, option: DecisionOption) => {
      if (option.actionKind === 'approval' && option.decision) {
        const res = dispatchModIntent(
          { type: 'approval.resolve', approvalId: ask.id, decision: option.decision, threadId: ask.threadId },
          intentOpts
        );
        if (res.ok && autoJumpOnResolve && ask.threadId) handleFocusThread(ask.threadId);
        return;
      }
      if (option.actionKind === 'open-show') {
        dispatchModIntent('panel.open:show', intentOpts);
        return;
      }
      if (option.actionKind === 'focus-thread') {
        handleFocusThread(ask.threadId);
        return;
      }
      dispatchModIntent(
        {
          type: 'prompt.insert',
          text: option.promptText ?? `Decision for "${ask.title}": ${option.label}`,
          threadId: ask.threadId,
        },
        intentOpts
      );
    },
    [autoJumpOnResolve, handleFocusThread, intentOpts]
  );

  useEffect(() => {
    if (isCompactSlot || activeTab !== 'asks' || unsnoozedAsks.length === 0) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableEventTarget(event.target) || !/^[1-9]$/.test(event.key)) return;
      const targetAsk = unsnoozedAsks.find((i) => i.id === effectiveSelectedAskId) ?? unsnoozedAsks[0];
      const option = targetAsk?.options.find((opt) => opt.index === Number(event.key));
      if (!targetAsk || !option) return;
      event.preventDefault();
      handleOptionAction(targetAsk, option);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, effectiveSelectedAskId, handleOptionAction, isCompactSlot, unsnoozedAsks]);

  const handleSendFindingToAgent = useCallback(
    (finding: DecisionFinding) => {
      const loc = finding.filePath
        ? finding.line
          ? ` (${finding.filePath}:${finding.line})`
          : ` (${finding.filePath})`
        : '';
      const res = dispatchModIntent(
        {
          type: 'prompt.insert',
          text: `Follow up on [${finding.severity.toUpperCase()}] finding${loc}: ${finding.summary}`,
        },
        intentOpts
      );
      if (res.ok) markFindingConverted(finding.id);
    },
    [intentOpts]
  );

  const handleOpenFindingFile = useCallback(
    (finding: DecisionFinding) => {
      if (!finding.filePath) return;
      dispatchModIntent(
        { type: 'file.open', path: finding.filePath, ...(finding.line ? { line: finding.line } : {}) },
        intentOpts
      );
    },
    [intentOpts]
  );

  const handleAddFindingSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const created = addLocalFinding({
      severity: newFindingSeverity,
      summary: newFindingSummary,
      filePath: newFindingFile || undefined,
      source: 'Supervisor',
    });
    if (created) {
      setNewFindingSummary('');
      setNewFindingFile('');
      setComposerOpen(false);
    }
  };

  const handleOpenGitWorkbench = useCallback(() => {
    dispatchModIntent(
      {
        type: 'overlay.open',
        modId: 'git-workbench',
        overlayKind: 'popup',
        widthPx: 820,
        heightPx: 620,
        anchor: 'center',
        closeOnBackdrop: true,
      },
      intentOpts
    );
  }, [intentOpts]);

  const handleSendPrReviewComments = useCallback(
    (pr: DecisionPrItem) => {
      const prRef = pr.number ? `PR #${pr.number}` : 'PR';
      const note =
        pr.unresolvedComments > 0
          ? ` Address ${pr.unresolvedComments} unresolved review comment${pr.unresolvedComments === 1 ? '' : 's'}.`
          : '';
      dispatchModIntent(
        {
          type: 'prompt.insert',
          text: `Review ${prRef} ("${pr.title}"${pr.branch ? ` on ${pr.branch}` : ''}).${note}`,
        },
        intentOpts
      );
    },
    [intentOpts]
  );

  const aggregateTone: InstrumentTone =
    unsnoozedAsks.some((a) => a.kind === 'error' || a.urgent) || counts.highFindings > 0
      ? 'danger'
      : unsnoozedAsks.length > 0
        ? 'warn'
        : 'neutral';

  if (slot === 'sidebar.top-bar') {
    if (counts.urgentTotal === 0) return null;
    const firstApproval = unsnoozedAsks[0]?.kind === 'approval' ? unsnoozedAsks[0] : null;
    const parts: string[] = [];
    if (counts.unsnoozedAsks > 0) {
      parts.push(`${counts.unsnoozedAsks} ${counts.unsnoozedAsks === 1 ? 'ask' : 'asks'}`);
    }
    if (counts.highFindings > 0) {
      parts.push(`${counts.highFindings} high ${counts.highFindings === 1 ? 'finding' : 'findings'}`);
    }
    return (
      <div
        className="din-topbar-strip"
        data-tone={aggregateTone}
        data-testid="decisions-inbox-topbar"
        role="region"
        aria-label="Decisions inbox alerts"
      >
        <div className="din-topbar-strip__lead">
          <span className="din-status-dot" data-tone={aggregateTone} aria-hidden="true" />
          <ShieldAlert size={14} strokeWidth={1.5} className="din-topbar-strip__icon" aria-hidden="true" />
          <span className="din-topbar-strip__text">{parts.join(' · ')}</span>
        </div>
        <div className="din-topbar-strip__actions">
          {firstApproval ? (
            <button
              type="button"
              className="din-btn din-btn--primary din-btn--compact"
              data-testid="decisions-topbar-approve-first"
              onClick={() =>
                handleOptionAction(firstApproval, {
                  index: 1,
                  label: 'Approve',
                  decision: 'approve',
                  actionKind: 'approval',
                })
              }
            >
              <Check size={14} strokeWidth={1.5} aria-hidden="true" />
              <span>Approve #1</span>
            </button>
          ) : null}
          <button
            type="button"
            className="din-btn din-btn--compact"
            data-testid="decisions-topbar-open"
            onClick={openInboxOverlay}
          >
            <span>Open inbox</span>
          </button>
        </div>
      </div>
    );
  }

  if (slot === 'titlebar.pill') {
    if (counts.unsnoozedAsks === 0) return null;
    return (
      <button
        type="button"
        className="din-pill"
        data-tone={aggregateTone}
        data-testid="decisions-inbox-pill"
        onClick={openInboxOverlay}
        title={`${counts.unsnoozedAsks} pending ${counts.unsnoozedAsks === 1 ? 'decision' : 'decisions'}`}
      >
        <span className="din-status-dot" data-tone={aggregateTone} aria-hidden="true" />
        <Inbox size={14} strokeWidth={1.5} aria-hidden="true" />
        <span className="din-pill__count">{counts.unsnoozedAsks}</span>
      </button>
    );
  }

  if (region === 'status-bar') {
    if (counts.urgentTotal === 0) return null;
    return (
      <button
        type="button"
        className="din-pill din-pill--statusbar"
        data-tone={aggregateTone}
        data-testid="decisions-inbox-statusbar"
        onClick={openInboxOverlay}
        title="Open Decisions & Findings Inbox"
      >
        <span className="din-status-dot" data-tone={aggregateTone} aria-hidden="true" />
        <span>{counts.urgentTotal === 1 ? '1 decision' : `${counts.urgentTotal} decisions`}</span>
      </button>
    );
  }

  const tabs: InstrumentTabItem[] = [
    {
      id: 'asks',
      label: 'Asks',
      count: counts.unsnoozedAsks,
      icon:
        counts.unsnoozedAsks > 0 ? (
          <span className="din-status-dot" data-tone={aggregateTone} aria-hidden="true" />
        ) : undefined,
      controlsId: 'din-panel-asks',
    },
    {
      id: 'finds',
      label: 'Findings',
      count: counts.activeFindings,
      controlsId: 'din-panel-finds',
    },
    {
      id: 'prs',
      label: 'PRs',
      count: counts.awaitingPrs,
      controlsId: 'din-panel-prs',
    },
  ];

  return (
    <InstrumentShell
      surface="canvas"
      density="compact"
      className="din-shell"
      data-testid="decisions-inbox-console"
    >
      <header className="din-header">
        <InstrumentTabs
          tabs={tabs}
          activeId={activeTab}
          onChange={(id) => setActiveTab(id as InboxTabId)}
          variant="segmented"
          ariaLabel="Decisions inbox sections"
          className="din-header__tabs"
        />
        {activeTab === 'asks' && unsnoozedAsks.length > 0 ? (
          <span
            className="din-shortcut-hint"
            title="Press keys 1 through 9 to decide the selected ask"
          >
            <kbd className="din-kbd">1</kbd>
            <span className="din-shortcut-sep" aria-hidden="true">–</span>
            <kbd className="din-kbd">9</kbd>
            <span className="din-shortcut-label">quick decide</span>
          </span>
        ) : null}
      </header>

      {activeTab === 'asks' ? (
        <div id="din-panel-asks" role="tabpanel" className="din-body" data-testid="decisions-tab-asks">
          {unsnoozedAsks.length === 0 ? (
            <InstrumentEmpty
              icon={<CheckCircle2 size={14} strokeWidth={1.5} />}
              title="All clear"
              hint={
                snoozedAsks.length > 0
                  ? `${snoozedAsks.length} snoozed ${snoozedAsks.length === 1 ? 'decision' : 'decisions'} waiting below.`
                  : 'No blocking approvals, questions, or errors right now.'
              }
            />
          ) : (
            <ul className="din-card-list" data-testid="decisions-ask-list">
              {unsnoozedAsks.map((ask, idx) => {
                const tone = askTone(ask);
                const selected = ask.id === effectiveSelectedAskId;
                const threadLabel = ask.threadTitle || threadTitleById.get(ask.threadId) || ask.threadId;
                const agentLabel = ask.agentId ? agentNameById.get(ask.agentId) : null;
                const sourceLabel =
                  agentLabel && agentLabel !== threadLabel ? `${agentLabel} · ${threadLabel}` : threadLabel;
                const primaryIndex = ask.recommendedOptionIndex;
                const primaryOpt = ask.options.find((opt) => opt.index === primaryIndex) ?? ask.options[0];
                const secondaryOpts = ask.options.filter((opt) => opt.index !== primaryOpt?.index);
                const showSuggestedNote =
                  ask.recommendation &&
                  primaryOpt &&
                  ask.recommendation.trim().toLowerCase() !== primaryOpt.label.trim().toLowerCase();

                return (
                  <li
                    key={ask.id}
                    className="din-card"
                    data-tone={tone}
                    data-selected={selected ? 'true' : undefined}
                    data-testid={`decisions-ask-${ask.id}`}
                    onClick={() => setSelectedAskId(ask.id)}
                  >
                    <div className="din-card__top">
                      <div className="din-card__heading">
                        <span className="din-status-dot" data-tone={tone} aria-hidden="true" />
                        <span
                          className="din-card__rank"
                          title={`Queue position ${idx + 1}`}
                        >
                          {idx + 1}
                        </span>
                        <h3 className="din-card__title">{ask.title}</h3>
                      </div>
                      <div className="din-card__meta">
                        {ask.kind === 'error' ? (
                          <span className="din-meta-tag" data-tone="danger">
                            <AlertTriangle size={14} strokeWidth={1.5} aria-hidden="true" />
                            <span>{KIND_LABELS[ask.kind]}</span>
                          </span>
                        ) : ask.kind === 'show-question' ? (
                          <span className="din-meta-tag" data-tone="accent">
                            <MessageSquare size={14} strokeWidth={1.5} aria-hidden="true" />
                            <span>{KIND_LABELS[ask.kind]}</span>
                          </span>
                        ) : null}
                        <span className="din-card__source">{sourceLabel}</span>
                        <span aria-hidden="true">·</span>
                        <span className="din-card__age">{formatAgeLabel(ask.createdAtMs, nowMs)}</span>
                      </div>
                    </div>

                    <p className="din-rationale">
                      {showSuggestedNote ? (
                        <span className="din-suggested-prefix">{ask.recommendation}. </span>
                      ) : null}
                      {ask.rationale}
                    </p>

                    <div className="din-actions">
                      {primaryOpt ? (
                        <button
                          key={`${ask.id}-opt-${primaryOpt.index}`}
                          type="button"
                          className="din-btn din-btn--primary"
                          data-testid={`decisions-ask-${ask.id}-opt-${primaryOpt.index}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOptionAction(ask, primaryOpt);
                          }}
                        >
                          {selected ? (
                            <kbd className="din-kbd din-kbd--primary">{primaryOpt.index}</kbd>
                          ) : null}
                          <span>{primaryOpt.label}</span>
                        </button>
                      ) : null}

                      <button
                        type="button"
                        className="din-btn"
                        data-testid={`decisions-jump-${ask.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleFocusThread(ask.threadId);
                        }}
                        title="Inspect diff in thread"
                      >
                        <ArrowUpRight size={14} strokeWidth={1.5} aria-hidden="true" />
                        <span>Inspect diff</span>
                      </button>

                      <button
                        type="button"
                        className="din-btn"
                        data-testid={`decisions-snooze-${ask.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          snoozeItem(ask.id, 15, Date.now());
                        }}
                        title="Snooze for 15 minutes"
                      >
                        <BellOff size={14} strokeWidth={1.5} aria-hidden="true" />
                        <span>Snooze</span>
                      </button>

                      {secondaryOpts.map((opt) => (
                        <button
                          key={`${ask.id}-opt-${opt.index}`}
                          type="button"
                          className={`din-btn${opt.decision === 'deny' ? ' din-btn--deny-quiet' : ''}`}
                          data-testid={`decisions-ask-${ask.id}-opt-${opt.index}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOptionAction(ask, opt);
                          }}
                        >
                          {selected ? <kbd className="din-kbd">{opt.index}</kbd> : null}
                          <span>{opt.label}</span>
                        </button>
                      ))}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {snoozedAsks.length > 0 ? (
            <div className="din-shelf" data-testid="decisions-snoozed-shelf">
              <button
                type="button"
                className="din-shelf__toggle"
                data-testid="decisions-snoozed-toggle"
                aria-expanded={snoozedOpen}
                onClick={() => setSnoozedOpen((prev) => !prev)}
              >
                <span className="din-shelf__lead">
                  {snoozedOpen ? (
                    <ChevronDown size={14} strokeWidth={1.5} aria-hidden="true" />
                  ) : (
                    <ChevronRight size={14} strokeWidth={1.5} aria-hidden="true" />
                  )}
                  <BellOff size={14} strokeWidth={1.5} aria-hidden="true" />
                  <span>Snoozed ({snoozedAsks.length})</span>
                </span>
              </button>
              {snoozedOpen
                ? snoozedAsks.map((ask) => (
                    <InstrumentRow
                      key={`snoozed-${ask.id}`}
                      primary={ask.title}
                      secondary={formatSnoozeRemaining(ask.snoozedUntilMs, nowMs)}
                      actionsVisible
                      actions={
                        <button
                          type="button"
                          className="din-btn din-btn--compact"
                          data-testid={`decisions-wake-${ask.id}`}
                          onClick={() => wakeItem(ask.id)}
                        >
                          <RotateCcw size={14} strokeWidth={1.5} aria-hidden="true" />
                          <span>Wake</span>
                        </button>
                      }
                    />
                  ))
                : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {activeTab === 'finds' ? (
        <div id="din-panel-finds" role="tabpanel" className="din-body" data-testid="decisions-tab-finds">
          <div className="din-toolbar">
            <span className="din-toolbar__summary">Non-blocking follow-ups noticed mid-run</span>
            <button
              type="button"
              className="din-btn din-btn--compact"
              data-testid="decisions-add-finding-toggle"
              onClick={() => setComposerOpen((prev) => !prev)}
            >
              <Plus size={14} strokeWidth={1.5} aria-hidden="true" />
              <span>{composerOpen ? 'Close' : 'Log finding'}</span>
            </button>
          </div>

          {composerOpen ? (
            <form
              className="din-find-form"
              data-testid="decisions-finding-form"
              onSubmit={handleAddFindingSubmit}
            >
              <div className="din-find-form__row">
                <select
                  aria-label="Finding severity"
                  className="din-select"
                  value={newFindingSeverity}
                  onChange={(e) => setNewFindingSeverity(e.target.value as FindingSeverity)}
                >
                  <option value="high">High</option>
                  <option value="medium">Medium</option>
                  <option value="low">Low</option>
                </select>
                <input
                  type="text"
                  className="din-input"
                  placeholder="Optional file path (e.g. src/app.ts)"
                  value={newFindingFile}
                  onChange={(e) => setNewFindingFile(e.target.value)}
                />
              </div>
              <div className="din-find-form__row">
                <input
                  type="text"
                  className="din-input"
                  placeholder="Describe non-blocking bug or follow-up..."
                  value={newFindingSummary}
                  onChange={(e) => setNewFindingSummary(e.target.value)}
                  required
                />
                <button type="submit" className="din-btn din-btn--primary">
                  Save
                </button>
              </div>
            </form>
          ) : null}

          {activeFindings.length === 0 ? (
            <InstrumentEmpty
              icon={<Inbox size={14} strokeWidth={1.5} />}
              title="No open findings"
              hint="Non-blocking bugs, edge cases, and follow-ups noticed during runs will collect here."
            />
          ) : (
            <ul className="din-card-list" data-testid="decisions-findings-list">
              {activeFindings.map((finding) => {
                const severityTone: InstrumentTone =
                  finding.severity === 'high' ? 'danger' : finding.severity === 'medium' ? 'warn' : 'neutral';
                return (
                  <li key={finding.id} className="din-card din-card--compact" data-tone={severityTone}>
                    <div className="din-card__top">
                      <div className="din-card__heading">
                        <span
                          className="din-status-dot"
                          data-tone={severityTone}
                          title={`Severity: ${SEVERITY_LABELS[finding.severity]}`}
                        />
                        <span className="din-card__title">{finding.summary}</span>
                      </div>
                      <span className="din-severity-chip" data-severity={finding.severity}>
                        {SEVERITY_LABELS[finding.severity]}
                      </span>
                    </div>

                    <div className="din-card__footer">
                      <div className="din-card__meta">
                        {finding.filePath ? (
                          <button
                            type="button"
                            className="din-file-link"
                            data-testid={`decisions-find-file-${finding.id}`}
                            onClick={() => handleOpenFindingFile(finding)}
                          >
                            <FileCode2 size={14} strokeWidth={1.5} aria-hidden="true" />
                            <span>
                              {finding.filePath}
                              {finding.line ? `:${finding.line}` : ''}
                            </span>
                          </button>
                        ) : (
                          <span>{finding.source ?? SEVERITY_LABELS[finding.severity]}</span>
                        )}
                        {finding.convertedToPrompt ? (
                          <span className="din-converted-tag">Sent</span>
                        ) : null}
                      </div>

                      <div className="din-actions din-actions--inline">
                        <button
                          type="button"
                          className="din-btn din-btn--primary din-btn--compact"
                          data-testid={`decisions-find-send-${finding.id}`}
                          onClick={() => handleSendFindingToAgent(finding)}
                        >
                          <Send size={14} strokeWidth={1.5} aria-hidden="true" />
                          <span>Send to agent</span>
                        </button>
                        <button
                          type="button"
                          className="din-btn din-btn--ghost din-btn--icon din-btn--compact"
                          data-testid={`decisions-find-dismiss-${finding.id}`}
                          onClick={() => dismissFinding(finding.id)}
                          title="Dismiss finding"
                          aria-label="Dismiss finding"
                        >
                          <X size={14} strokeWidth={1.5} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {dismissedFindings.length > 0 ? (
            <div className="din-shelf">
              <button
                type="button"
                className="din-shelf__toggle"
                aria-expanded={dismissedOpen}
                onClick={() => setDismissedOpen((prev) => !prev)}
              >
                <span className="din-shelf__lead">
                  {dismissedOpen ? (
                    <ChevronDown size={14} strokeWidth={1.5} aria-hidden="true" />
                  ) : (
                    <ChevronRight size={14} strokeWidth={1.5} aria-hidden="true" />
                  )}
                  <span>Dismissed ({dismissedFindings.length})</span>
                </span>
              </button>
              {dismissedOpen
                ? dismissedFindings.map((finding) => (
                    <InstrumentRow
                      key={`dismissed-${finding.id}`}
                      primary={finding.summary}
                      secondary={finding.filePath}
                      actionsVisible
                      actions={
                        <button
                          type="button"
                          className="din-btn din-btn--compact"
                          onClick={() => restoreFinding(finding.id)}
                        >
                          <RotateCcw size={14} strokeWidth={1.5} aria-hidden="true" />
                          <span>Restore</span>
                        </button>
                      }
                    />
                  ))
                : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {activeTab === 'prs' ? (
        <div id="din-panel-prs" role="tabpanel" className="din-body" data-testid="decisions-tab-prs">
          {prs.length === 0 ? (
            <InstrumentEmpty
              icon={<GitPullRequest size={14} strokeWidth={1.5} />}
              title="No PRs awaiting review"
              hint="Pull requests needing your review or comment triage from Git Workbench appear here."
              action={
                <button
                  type="button"
                  className="din-btn din-btn--primary"
                  data-testid="decisions-open-git-workbench-empty"
                  onClick={handleOpenGitWorkbench}
                >
                  <GitPullRequest size={14} strokeWidth={1.5} aria-hidden="true" />
                  <span>Open Git Workbench</span>
                </button>
              }
            />
          ) : (
            <ul className="din-card-list" data-testid="decisions-prs-list">
              {prs.map((pr) => {
                const prTone: InstrumentTone =
                  pr.status === 'failing-checks'
                    ? 'danger'
                    : pr.status === 'changes-requested'
                      ? 'warn'
                      : pr.status === 'ready'
                        ? 'ok'
                        : 'accent';
                const prHeading = pr.number ? `PR #${pr.number} · ${pr.title}` : pr.title;
                const meta = [
                  pr.branch ?? '',
                  pr.unresolvedComments > 0
                    ? `${pr.unresolvedComments} ${pr.unresolvedComments === 1 ? 'comment' : 'comments'}`
                    : '',
                  pr.failingChecks > 0 ? `${pr.failingChecks} failing` : '',
                ].filter(Boolean);
                return (
                  <li key={pr.id} className="din-card din-card--compact" data-tone={prTone}>
                    <div className="din-card__top">
                      <div className="din-card__heading">
                        <GitPullRequest size={14} strokeWidth={1.5} className="din-card__icon" aria-hidden="true" />
                        <span className="din-card__title">{prHeading}</span>
                      </div>
                      <span className="din-pr-status" data-tone={prTone}>
                        <span className="din-status-dot" data-tone={prTone} aria-hidden="true" />
                        <span>{PR_STATUS_LABELS[pr.status]}</span>
                      </span>
                    </div>

                    <div className="din-card__footer">
                      <span className="din-card__meta">
                        {meta.join(' · ') || PR_STATUS_LABELS[pr.status]}
                      </span>
                      <div className="din-actions din-actions--inline">
                        <button
                          type="button"
                          className="din-btn din-btn--primary din-btn--compact"
                          data-testid={`decisions-pr-send-${pr.id}`}
                          onClick={() => handleSendPrReviewComments(pr)}
                        >
                          <Send size={14} strokeWidth={1.5} aria-hidden="true" />
                          <span>Send review comments</span>
                        </button>
                        <button
                          type="button"
                          className="din-btn din-btn--compact"
                          data-testid={`decisions-pr-workbench-${pr.id}`}
                          onClick={handleOpenGitWorkbench}
                        >
                          <span>Open Git Workbench</span>
                        </button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}
    </InstrumentShell>
  );
};

export default DecisionsInboxMod;
