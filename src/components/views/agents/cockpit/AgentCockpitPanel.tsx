import React, { forwardRef, useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Clock, Mic, Send, Settings, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import type { AgentCockpitSummary, PrWatchRecord, SnoozePreset } from '../../../../lib/ipc/agentItems';
import {
  buildNeedsYouReplyPayload,
  DEFAULT_NON_APPROVAL_VISIBLE_CAP,
  isNeedsYouStepShortcut,
  mergeNeedsYouQueue,
  partitionNeedsYouQueue,
  stepNeedsYouSelection,
  type NeedsYouItem,
  type NeedsYouQueueInput,
  type NeedsYouReplyPayload,
  type NeedsYouSource,
} from '../../../../lib/agentCockpit/needsYouQueue';
import {
  CockpitStatusStrip,
  CloseGuardBanner,
  type CloseGuardPromptState,
} from './CockpitStatusStrip';
import {
  COCKPIT_SETTINGS_SUBPAGES,
  createCockpitSettingsNavState,
  getCockpitBreadcrumbs,
  handleCockpitEscape,
  navigateCockpitToSegment,
  openCockpitSettings,
  openCockpitSubpage,
  type CockpitSettingsNavState,
  type CockpitSettingsSubpageId,
} from '../../../../lib/agentCockpit/cockpitSettingsNav';
import './agent-cockpit.css';

export type AgentCockpitStatus = 'healthy' | 'idle' | 'needs_you' | 'running' | 'error';

export interface CockpitWorkRowItem { id: string; title: string; statusLabel: string; preview?: string; }
export interface CockpitSummaryRowItem { id: string; title: string; meta?: string; }
export interface CockpitTrustLadderProps {
  tierLabel: string;
  canPromote?: boolean;
  onPromote?: () => void;
  onDecline?: () => void;
}

export interface AgentCockpitPanelProps extends NeedsYouQueueInput {
  agentId: string;
  agentName: string;
  status?: AgentCockpitStatus;
  statusLabel?: string;
  isArgosPrimary?: boolean;
  workItemsList?: readonly CockpitWorkRowItem[];
  upcomingItems?: readonly CockpitSummaryRowItem[];
  proposalItems?: readonly CockpitSummaryRowItem[];
  needsYouCountOverride?: number;
  proposalsCountOverride?: number;
  trustLadder?: CockpitTrustLadderProps;
  cockpitSummary?: AgentCockpitSummary | null;
  activeWorkLinksCount?: number;
  prWatches?: readonly PrWatchRecord[];
  closeGuardPrompt?: CloseGuardPromptState | null;
  settingsNav?: CockpitSettingsNavState;
  onSettingsNavChange?: (next: CockpitSettingsNavState) => void;
  onNeedsYouReply?: (payload: NeedsYouReplyPayload) => void;
  onSelectWorkRow?: (item: CockpitWorkRowItem) => void;
  onSnoozeWorkItem?: (itemId: string, preset: SnoozePreset) => void;
  onCloseWorkItem?: (itemId: string) => void;
  onForceCloseWorkItem?: (itemId: string, reason: string) => void;
  onCancelForceClose?: () => void;
  onPausePrWatch?: (watchId: string) => void;
  onStartVoiceCall?: () => void;
  onEmergencyStop?: () => void;
  renderSettingsSubpage?: (
    subpage: CockpitSettingsSubpageId,
    controls: { onBack: () => void },
  ) => React.ReactNode;
}

const SNOOZE_PRESET_ACTIONS: ReadonlyArray<{ preset: SnoozePreset; label: string }> = [
  { preset: 'later', label: 'Later' },
  { preset: 'tomorrow', label: 'Tomorrow' },
  { preset: 'week', label: 'Next Week' },
];

const SOURCE_LABELS: Record<NeedsYouSource, string> = {
  live_approval: 'Live approval', pending_write: 'Pending write', work_item: 'Work item',
};
const DEFAULT_STATUS_LABELS: Record<AgentCockpitStatus, string> = {
  healthy: 'Healthy', idle: 'Idle', needs_you: 'Needs you', running: 'Running', error: 'Error',
};

function CollapsibleSummarySection(props: {
  label: string; emptyText: string; items: readonly CockpitSummaryRowItem[]; open: boolean; onToggle: () => void; badgeCount?: number; badgeTestId?: string;
}) {
  const { label, emptyText, items, open, onToggle, badgeCount, badgeTestId } = props;
  const shownCount = Math.max(items.length, badgeCount ?? 0);
  return (
    <section className="ck-section" aria-label={label}>
      <button type="button" className="ck-section__toggle" aria-expanded={open} onClick={onToggle}>
        <span className="ck-section__title-group">
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <span>{label}</span>
        </span>
        <span className="ck-count-badge" data-testid={badgeTestId}>{shownCount}</span>
      </button>
      {open && (items.length === 0 ? (
        <div className="ck-empty">{emptyText}</div>
      ) : (
        <div className="ck-work-list">
          {items.map((item) => (
            <div key={item.id} className="ck-work-row">
              <span className="ck-work-row__title">{item.title}</span>
              {item.meta && <span className="ck-work-row__status">{item.meta}</span>}
            </div>
          ))}
        </div>
      ))}
    </section>
  );
}

export const AgentCockpitPanel = forwardRef<HTMLElement, AgentCockpitPanelProps>(
  function AgentCockpitPanel(
    {
      agentId, agentName, status = 'idle', statusLabel, isArgosPrimary = false,
      liveApprovals, pendingWrites, workItems,
      workItemsList = [], upcomingItems = [], proposalItems = [],
      needsYouCountOverride, proposalsCountOverride, trustLadder,
      cockpitSummary, activeWorkLinksCount, prWatches = [], closeGuardPrompt,
      settingsNav, onSettingsNavChange, onNeedsYouReply, onSelectWorkRow,
      onSnoozeWorkItem, onCloseWorkItem, onForceCloseWorkItem, onCancelForceClose,
      onPausePrWatch, onStartVoiceCall, onEmergencyStop, renderSettingsSubpage,
    },
    ref,
  ) {
    const scrollRef = useRef<HTMLDivElement | null>(null);
    const replyInputRef = useRef<HTMLInputElement | null>(null);
    const [internalNav, setInternalNav] = useState<CockpitSettingsNavState>(createCockpitSettingsNavState);
    const nav = settingsNav ?? internalNav;
    const updateNav = (next: CockpitSettingsNavState) => {
      if (!settingsNav) setInternalNav(next);
      onSettingsNavChange?.(next);
    };

    const queue = useMemo(
      () => mergeNeedsYouQueue({ liveApprovals, pendingWrites, workItems }),
      [liveApprovals, pendingWrites, workItems],
    );
    const [selectedId, setSelectedId] = useState<string | null>(queue[0]?.id ?? null);
    const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
    const [queueExpanded, setQueueExpanded] = useState(false);
    const [upcomingOpen, setUpcomingOpen] = useState(upcomingItems.length > 0);
    const [proposalsOpen, setProposalsOpen] = useState(proposalItems.length > 0);

    const partitioned = useMemo(
      () => partitionNeedsYouQueue(queue, DEFAULT_NON_APPROVAL_VISIBLE_CAP, queueExpanded),
      [queue, queueExpanded],
    );
    const visibleQueue = useMemo(
      () => [...partitioned.approvals, ...partitioned.visibleNonApprovals],
      [partitioned],
    );

    useEffect(() => {
      if (queue.length === 0) setSelectedId(null);
      else if (!selectedId || !queue.some((item) => item.id === selectedId)) setSelectedId(queue[0].id);
    }, [queue, selectedId]);

    const effectiveStatus: AgentCockpitStatus = status === 'idle' && queue.length > 0 ? 'needs_you' : status;
    const effectiveStatusLabel = statusLabel ?? DEFAULT_STATUS_LABELS[effectiveStatus];
    const breadcrumbs = useMemo(() => getCockpitBreadcrumbs(agentName, nav), [agentName, nav]);

    const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
      if (event.key === 'Escape') {
        const result = handleCockpitEscape(nav);
        if (result.handled) {
          event.preventDefault();
          event.stopPropagation();
          updateNav(result.next);
        }
        return;
      }
      if (nav.level !== 'root') return;
      const direction = isNeedsYouStepShortcut(event);
      if (!direction) return;
      event.preventDefault();
      const nextId = stepNeedsYouSelection(queue, selectedId, direction);
      if (nextId && partitioned.hiddenNonApprovals.some((item) => item.id === nextId)) {
        setQueueExpanded(true);
      }
      setSelectedId(nextId);
    };

    const dispatchAction = (item: NeedsYouItem, action: 'approve' | 'deny' | 'reply', text?: string) => {
      const payload = buildNeedsYouReplyPayload(item, action, text);
      if (!payload) return;
      onNeedsYouReply?.(payload);
      if (action === 'reply') setReplyDrafts((prev) => ({ ...prev, [item.id]: '' }));
    };

    const openSettingsFromHeader = () => {
      updateNav(
        nav.level === 'root'
          ? openCockpitSettings(nav, scrollRef.current?.scrollTop ?? 0)
          : navigateCockpitToSegment(nav, { level: 'root', subpage: null }),
      );
    };

    return (
      <aside
        ref={ref}
        tabIndex={-1}
        aria-label={`${agentName} cockpit`}
        data-agent-id={agentId}
        data-argos-primary={isArgosPrimary ? 'true' : 'false'}
        className="ck-panel"
        onKeyDown={handleKeyDown}
      >
        <header className="ck-header">
          <div className="ck-header__identity">
            <span className={`ck-status-dot ck-status-dot--${effectiveStatus}`} aria-hidden="true" />
            <span className="ck-header__name">{agentName}</span>
            <span className="ck-header__status">{effectiveStatusLabel}</span>
          </div>
          <div className="ck-header__actions">
            {onStartVoiceCall && (
              <button
                type="button"
                className="ck-icon-btn"
                aria-label={isArgosPrimary ? 'Call Argos' : 'Start voice call'}
                onClick={onStartVoiceCall}
              >
                <Mic size={14} aria-hidden="true" />
              </button>
            )}
            {onEmergencyStop && (
              <button type="button" className="ck-icon-btn ck-icon-btn--danger" aria-label="Emergency stop" onClick={onEmergencyStop}>
                <ShieldAlert size={14} aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              className="ck-icon-btn"
              aria-label={nav.level === 'root' ? 'Open settings' : 'Close settings'}
              onClick={openSettingsFromHeader}
            >
              {nav.level === 'root' ? <Settings size={14} aria-hidden="true" /> : <X size={14} aria-hidden="true" />}
            </button>
          </div>
        </header>

        {nav.level !== 'root' ? (
          <>
            <nav aria-label="Settings breadcrumb" className="ck-drill-nav">
              {breadcrumbs.map((segment, index) => (
                <React.Fragment key={segment.id}>
                  {index > 0 && <ChevronRight size={12} aria-hidden="true" />}
                  <button
                    type="button"
                    className="ck-crumb"
                    aria-current={segment.isCurrent ? 'page' : undefined}
                    onClick={() => updateNav(navigateCockpitToSegment(nav, segment))}
                  >
                    {segment.label}
                  </button>
                </React.Fragment>
              ))}
            </nav>
            <div className="ck-scroll">
              {nav.level === 'settings' && (
                <div className="ck-settings-list">
                  {COCKPIT_SETTINGS_SUBPAGES.map((page) => (
                    <button key={page.id} type="button" className="ck-settings-item" onClick={() => updateNav(openCockpitSubpage(nav, page.id))}>
                      <span className="ck-settings-item__meta">
                        <span className="ck-settings-item__title">{page.label}</span>
                        <span className="ck-settings-item__desc">{page.description}</span>
                      </span>
                      <ChevronRight size={14} aria-hidden="true" />
                    </button>
                  ))}
                </div>
              )}
              {nav.level === 'subpage' && nav.subpage && (
                <div data-settings-subpage={nav.subpage}>
                  {renderSettingsSubpage ? renderSettingsSubpage(nav.subpage, {
                    onBack: () => updateNav(navigateCockpitToSegment(nav, { level: 'settings', subpage: null })),
                  }) : (
                    <div className="ck-empty">Settings panel ready for {nav.subpage}.</div>
                  )}
                </div>
              )}
            </div>
          </>
        ) : (
          <div ref={scrollRef} className="ck-scroll">
            <CockpitStatusStrip
              cockpitSummary={cockpitSummary}
              activeWorkLinksCount={activeWorkLinksCount}
              prWatches={prWatches}
              onPausePrWatch={onPausePrWatch}
            />

            {closeGuardPrompt && onForceCloseWorkItem && onCancelForceClose && (
              <CloseGuardBanner
                prompt={closeGuardPrompt}
                onForceClose={onForceCloseWorkItem}
                onCancel={onCancelForceClose}
              />
            )}

            <section className="ck-section" aria-label="Needs You">
              <div className="ck-section__head">
                <span className="ck-section__title-group">
                  <span className="ck-section__title">Needs You</span>
                  <span
                    className={`ck-count-badge${Math.max(queue.length, needsYouCountOverride ?? 0) > 0 ? ' ck-count-badge--warn' : ''}`}
                    data-testid="control-panel-needs-you-badge"
                  >
                    {Math.max(queue.length, needsYouCountOverride ?? 0)}
                  </span>
                </span>
                {queue.length > 1 && <span className="ck-section__hint">Alt+Cmd+Up/Down</span>}
              </div>
              {queue.length === 0 ? (
                <div className="ck-empty">All clear. Nothing needs your input.</div>
              ) : (
                <div role="listbox" aria-label="Needs You queue" className="ck-queue">
                  {visibleQueue.map((item) => {
                    const isSelected = item.id === selectedId;
                    const draft = replyDrafts[item.id] ?? '';
                    return (
                      <div
                        key={item.id}
                        role="option"
                        aria-selected={isSelected}
                        data-selected={isSelected ? 'true' : 'false'}
                        data-source={item.source}
                        className="ck-queue-card"
                        onClick={() => setSelectedId(item.id)}
                      >
                        <div className="ck-queue-card__top">
                          <span className={`ck-source-chip ck-source-chip--${item.source}`}>{SOURCE_LABELS[item.source]}</span>
                          {item.riskLevel && <span className="ck-section__hint">{item.riskLevel}</span>}
                        </div>
                        <div className="ck-queue-card__title">{item.title}</div>
                        {item.summary && <div className="ck-queue-card__summary">{item.summary}</div>}
                        {item.source !== 'work_item' && (
                          <div className="ck-queue-card__actions">
                            <button type="button" className="ck-btn ck-btn--primary" onClick={() => dispatchAction(item, 'approve')}>Approve</button>
                            <button type="button" className="ck-btn ck-btn--danger" onClick={() => dispatchAction(item, 'deny')}>Deny</button>
                          </div>
                        )}
                        {item.requiresReply && (
                          <form className="ck-reply-form" onSubmit={(e) => { e.preventDefault(); dispatchAction(item, 'reply', draft); }}>
                            <input
                              ref={isSelected ? replyInputRef : undefined}
                              type="text"
                              aria-label={`Reply to ${item.title}`}
                              className="ck-reply-input"
                              placeholder="Type instant reply..."
                              value={draft}
                              onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))}
                            />
                            <button type="submit" className="ck-btn ck-btn--primary" aria-label="Send reply">
                              <Send size={13} aria-hidden="true" />
                            </button>
                          </form>
                        )}
                        {item.source === 'work_item' && (onSnoozeWorkItem || onCloseWorkItem) && (
                          <div className="ck-snooze-row" aria-label={`Quick actions for ${item.title}`}>
                            {onSnoozeWorkItem && SNOOZE_PRESET_ACTIONS.map(({ preset, label }) => (
                              <button
                                key={preset}
                                type="button"
                                className="ck-btn ck-btn--inline"
                                aria-label={`Snooze ${item.title} ${label}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onSnoozeWorkItem(item.id, preset);
                                }}
                              >
                                <Clock size={11} aria-hidden="true" />
                                <span>{label}</span>
                              </button>
                            ))}
                            {onCloseWorkItem && (
                              <button
                                type="button"
                                className="ck-btn ck-btn--inline"
                                aria-label={`Mark ${item.title} done`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onCloseWorkItem(item.id);
                                }}
                              >
                                <Check size={11} aria-hidden="true" />
                                <span>Done</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {partitioned.hiddenCount > 0 && (
                    <button
                      type="button"
                      className="ck-btn ck-queue-expand"
                      data-testid="ck-needs-you-expand"
                      onClick={() => setQueueExpanded(true)}
                    >
                      Show {partitioned.hiddenCount} more
                    </button>
                  )}
                  {queueExpanded && queue.filter((i) => i.source !== 'live_approval').length > DEFAULT_NON_APPROVAL_VISIBLE_CAP && (
                    <button
                      type="button"
                      className="ck-btn ck-queue-expand"
                      data-testid="ck-needs-you-collapse"
                      onClick={() => setQueueExpanded(false)}
                    >
                      Show less
                    </button>
                  )}
                </div>
              )}
            </section>

            {trustLadder && (
              <div className="ck-trust-strip" aria-label="Trust ladder">
                <span className="ck-section__title-group">
                  <ShieldCheck size={13} aria-hidden="true" />
                  <span>{trustLadder.tierLabel}</span>
                </span>
                {trustLadder.canPromote && (
                  <span className="ck-header__actions">
                    {trustLadder.onPromote && <button type="button" className="ck-btn ck-btn--primary" onClick={trustLadder.onPromote}>Promote</button>}
                    {trustLadder.onDecline && <button type="button" className="ck-btn" onClick={trustLadder.onDecline}>Decline</button>}
                  </span>
                )}
              </div>
            )}

            <section className="ck-section" aria-label="Work">
              <div className="ck-section__head">
                <span className="ck-section__title">Work</span>
                <span className="ck-count-badge">{workItemsList.length}</span>
              </div>
              {workItemsList.length === 0 ? (
                <div className="ck-empty">No active work items.</div>
              ) : (
                <div className="ck-work-list">
                  {workItemsList.map((row) => (
                    <div key={row.id} className="ck-work-item-row">
                      <button type="button" className="ck-work-row" title={row.preview ?? row.title} onClick={() => onSelectWorkRow?.(row)}>
                        <span className="ck-work-row__title">{row.title}</span>
                        <span className="ck-work-row__status">{row.statusLabel}</span>
                      </button>
                      {(onSnoozeWorkItem || onCloseWorkItem) && (
                        <div className="ck-work-item-row__actions">
                          {onSnoozeWorkItem && (
                            <button
                              type="button"
                              className="ck-icon-btn"
                              aria-label={`Snooze ${row.title} later`}
                              title="Snooze later"
                              onClick={() => onSnoozeWorkItem(row.id, 'later')}
                            >
                              <Clock size={12} aria-hidden="true" />
                            </button>
                          )}
                          {onCloseWorkItem && (
                            <button
                              type="button"
                              className="ck-icon-btn"
                              aria-label={`Close ${row.title}`}
                              title="Mark done"
                              onClick={() => onCloseWorkItem(row.id)}
                            >
                              <Check size={12} aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            <CollapsibleSummarySection
              label="Upcoming"
              emptyText="No scheduled routines or campaigns."
              items={upcomingItems}
              open={upcomingOpen}
              onToggle={() => setUpcomingOpen((prev) => !prev)}
            />
            <CollapsibleSummarySection
              label="Proposals"
              emptyText="No pending proposals."
              items={proposalItems}
              badgeCount={proposalsCountOverride}
              badgeTestId="control-panel-suggestions-badge"
              open={proposalsOpen}
              onToggle={() => setProposalsOpen((prev) => !prev)}
            />
          </div>
        )}
      </aside>
    );
  },
);
