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
import { useMessages } from '../../../../lib/i18n';
import { agentCockpitMessages } from '../../../../lib/i18n/messages/agentCockpit';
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
  embedded?: boolean;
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

type CockpitMessageKey = keyof typeof agentCockpitMessages.en;

const SNOOZE_PRESET_ACTIONS: ReadonlyArray<{ preset: SnoozePreset; labelKey: CockpitMessageKey }> = [
  { preset: 'later', labelKey: 'snoozeLater' },
  { preset: 'tomorrow', labelKey: 'snoozeTomorrow' },
  { preset: 'week', labelKey: 'snoozeNextWeek' },
];

const SOURCE_LABEL_KEYS: Record<NeedsYouSource, CockpitMessageKey> = {
  live_approval: 'sourceLiveApproval',
  pending_write: 'sourcePendingWrite',
  work_item: 'sourceWorkItem',
};

const DEFAULT_STATUS_LABEL_KEYS: Record<AgentCockpitStatus, CockpitMessageKey> = {
  healthy: 'statusHealthy',
  idle: 'statusIdle',
  needs_you: 'statusNeedsYou',
  running: 'statusRunning',
  error: 'statusError',
};

const SUBPAGE_COPY_KEYS: Record<
  CockpitSettingsSubpageId,
  { titleKey: CockpitMessageKey; descKey: CockpitMessageKey }
> = {
  identity: { titleKey: 'subpageIdentityTitle', descKey: 'subpageIdentityDesc' },
  engine: { titleKey: 'subpageEngineTitle', descKey: 'subpageEngineDesc' },
  autonomy: { titleKey: 'subpageAutonomyTitle', descKey: 'subpageAutonomyDesc' },
  memory: { titleKey: 'subpageMemoryTitle', descKey: 'subpageMemoryDesc' },
  voice: { titleKey: 'subpageVoiceTitle', descKey: 'subpageVoiceDesc' },
  routines: { titleKey: 'subpageRoutinesTitle', descKey: 'subpageRoutinesDesc' },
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
          {open ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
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
      agentId, agentName, embedded = false, status = 'idle', statusLabel, isArgosPrimary = false,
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
    const { t } = useMessages(agentCockpitMessages);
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
    const effectiveStatusLabel = statusLabel ?? t(DEFAULT_STATUS_LABEL_KEYS[effectiveStatus]);
    const breadcrumbs = useMemo(() => {
      return getCockpitBreadcrumbs(agentName, nav).map((segment) => {
        if (segment.level === 'settings') {
          return { ...segment, label: t('settingsRootLabel') };
        }
        if (segment.level === 'subpage' && segment.subpage) {
          return { ...segment, label: t(SUBPAGE_COPY_KEYS[segment.subpage].titleKey) };
        }
        return segment;
      });
    }, [agentName, nav, t]);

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

    const needsYouCount = Math.max(queue.length, needsYouCountOverride ?? 0);

    return (
      <aside
        ref={ref}
        tabIndex={-1}
        aria-label={t('cockpitAriaLabel', { agentName })}
        data-agent-id={agentId}
        data-argos-primary={isArgosPrimary ? 'true' : 'false'}
        className={`ck-panel${embedded ? ' ck-panel--embedded' : ''}`}
        onKeyDown={handleKeyDown}
      >
        {!embedded && (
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
                  aria-label={isArgosPrimary ? t('callArgosAria') : t('startVoiceCallAria')}
                  onClick={onStartVoiceCall}
                >
                  <Mic size={14} aria-hidden="true" />
                </button>
              )}
              {onEmergencyStop && (
                <button
                  type="button"
                  className="ck-icon-btn ck-icon-btn--danger"
                  aria-label={t('emergencyStopAria')}
                  onClick={onEmergencyStop}
                >
                  <ShieldAlert size={14} aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                className="ck-icon-btn"
                aria-label={nav.level === 'root' ? t('openSettingsAria') : t('closeSettingsAria')}
                onClick={openSettingsFromHeader}
              >
                {nav.level === 'root' ? <Settings size={14} aria-hidden="true" /> : <X size={14} aria-hidden="true" />}
              </button>
            </div>
          </header>
        )}

        {nav.level !== 'root' ? (
          <>
            <nav aria-label={t('settingsBreadcrumbAria')} className="ck-drill-nav">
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
                  {COCKPIT_SETTINGS_SUBPAGES.map((page) => {
                    const copy = SUBPAGE_COPY_KEYS[page.id];
                    return (
                      <button
                        key={page.id}
                        type="button"
                        className="ck-settings-item"
                        onClick={() => updateNav(openCockpitSubpage(nav, page.id))}
                      >
                        <span className="ck-settings-item__meta">
                          <span className="ck-settings-item__title">{t(copy.titleKey)}</span>
                          <span className="ck-settings-item__desc">{t(copy.descKey)}</span>
                        </span>
                        <ChevronRight size={14} aria-hidden="true" />
                      </button>
                    );
                  })}
                </div>
              )}
              {nav.level === 'subpage' && nav.subpage && (
                <div data-settings-subpage={nav.subpage}>
                  {renderSettingsSubpage ? renderSettingsSubpage(nav.subpage, {
                    onBack: () => updateNav(navigateCockpitToSegment(nav, { level: 'settings', subpage: null })),
                  }) : (
                    <div className="ck-empty">{t('settingsSubpageReady', { subpage: nav.subpage })}</div>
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

            <section className="ck-section" aria-label={t('needsYouHeading')}>
              <div className="ck-section__head">
                <span className="ck-section__title-group">
                  <span className="ck-section__title">{t('needsYouHeading')}</span>
                  <span
                    className={`ck-count-badge${needsYouCount > 0 ? ' ck-count-badge--warn' : ''}`}
                    data-testid="control-panel-needs-you-badge"
                  >
                    {needsYouCount}
                  </span>
                </span>
                {queue.length > 1 && <kbd className="ck-kbd">{t('shortcutStepHint')}</kbd>}
              </div>
              {queue.length === 0 ? (
                <div className="ck-empty">{t('needsYouEmpty')}</div>
              ) : (
                <div role="listbox" aria-label={t('needsYouQueueAria')} className="ck-queue">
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
                          <span className={`ck-source-chip ck-source-chip--${item.source}`}>
                            {t(SOURCE_LABEL_KEYS[item.source])}
                          </span>
                          {item.riskLevel && <span className="ck-section__hint">{item.riskLevel}</span>}
                        </div>
                        <div className="ck-queue-card__title">{item.title}</div>
                        {item.summary && <div className="ck-queue-card__summary">{item.summary}</div>}
                        {item.source !== 'work_item' && (
                          <div className="ck-queue-card__actions">
                            <button
                              type="button"
                              className="ck-btn ck-btn--primary"
                              onClick={() => dispatchAction(item, 'approve')}
                            >
                              {t('actionApprove')}
                            </button>
                            <button
                              type="button"
                              className="ck-btn ck-btn--danger"
                              onClick={() => dispatchAction(item, 'deny')}
                            >
                              {t('actionDeny')}
                            </button>
                          </div>
                        )}
                        {item.requiresReply && (
                          <form className="ck-reply-form" onSubmit={(e) => { e.preventDefault(); dispatchAction(item, 'reply', draft); }}>
                            <input
                              ref={isSelected ? replyInputRef : undefined}
                              type="text"
                              aria-label={t('replyToAria', { title: item.title })}
                              className="ck-reply-input"
                              placeholder={t('replyPlaceholder')}
                              value={draft}
                              onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))}
                            />
                            <button type="submit" className="ck-btn ck-btn--primary" aria-label={t('sendReplyAria')}>
                              <Send size={13} aria-hidden="true" />
                            </button>
                          </form>
                        )}
                        {item.source === 'work_item' && (onSnoozeWorkItem || onCloseWorkItem) && (
                          <div className="ck-snooze-row" aria-label={t('quickActionsAria', { title: item.title })}>
                            {onSnoozeWorkItem && SNOOZE_PRESET_ACTIONS.map(({ preset, labelKey }) => {
                              const presetLabel = t(labelKey);
                              return (
                                <button
                                  key={preset}
                                  type="button"
                                  className="ck-btn ck-btn--inline"
                                  aria-label={t('snoozeItemPresetAria', {
                                    title: item.title,
                                    preset: presetLabel,
                                  })}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onSnoozeWorkItem(item.id, preset);
                                  }}
                                >
                                  <Clock size={11} aria-hidden="true" />
                                  <span>{presetLabel}</span>
                                </button>
                              );
                            })}
                            {onCloseWorkItem && (
                              <button
                                type="button"
                                className="ck-btn ck-btn--inline"
                                aria-label={t('markDoneAria', { title: item.title })}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onCloseWorkItem(item.id);
                                }}
                              >
                                <Check size={11} aria-hidden="true" />
                                <span>{t('actionDone')}</span>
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
                      {t('showMoreCount', { count: partitioned.hiddenCount })}
                    </button>
                  )}
                  {queueExpanded && queue.filter((i) => i.source !== 'live_approval').length > DEFAULT_NON_APPROVAL_VISIBLE_CAP && (
                    <button
                      type="button"
                      className="ck-btn ck-queue-expand"
                      data-testid="ck-needs-you-collapse"
                      onClick={() => setQueueExpanded(false)}
                    >
                      {t('showLess')}
                    </button>
                  )}
                </div>
              )}
            </section>

            {trustLadder && (
              <div className="ck-trust-strip" aria-label={t('trustLadderAria')}>
                <span className="ck-section__title-group">
                  <ShieldCheck size={13} aria-hidden="true" />
                  <span>{trustLadder.tierLabel}</span>
                </span>
                {trustLadder.canPromote && (
                  <span className="ck-header__actions">
                    {trustLadder.onPromote && (
                      <button type="button" className="ck-btn ck-btn--primary" onClick={trustLadder.onPromote}>
                        {t('actionPromote')}
                      </button>
                    )}
                    {trustLadder.onDecline && (
                      <button type="button" className="ck-btn" onClick={trustLadder.onDecline}>
                        {t('actionDecline')}
                      </button>
                    )}
                  </span>
                )}
              </div>
            )}

            <section className="ck-section" aria-label={t('workHeading')}>
              <div className="ck-section__head">
                <span className="ck-section__title">{t('workHeading')}</span>
                <span className="ck-count-badge">{workItemsList.length}</span>
              </div>
              {workItemsList.length === 0 ? (
                <div className="ck-empty">{t('workEmpty')}</div>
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
                              aria-label={t('snoozeLaterAria', { title: row.title })}
                              title={t('snoozeLaterTitle')}
                              onClick={() => onSnoozeWorkItem(row.id, 'later')}
                            >
                              <Clock size={12} aria-hidden="true" />
                            </button>
                          )}
                          {onCloseWorkItem && (
                            <button
                              type="button"
                              className="ck-icon-btn"
                              aria-label={t('closeWorkRowAria', { title: row.title })}
                              title={t('markDoneTitle')}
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
              label={t('upcomingHeading')}
              emptyText={t('upcomingEmpty')}
              items={upcomingItems}
              open={upcomingOpen}
              onToggle={() => setUpcomingOpen((prev) => !prev)}
            />
            <CollapsibleSummarySection
              label={t('proposalsHeading')}
              emptyText={t('proposalsEmpty')}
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
