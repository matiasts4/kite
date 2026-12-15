import React, { useMemo, useState } from 'react';
import { AlertTriangle, ArrowUpRight, Check, CheckCircle2, MessageSquare, ShieldAlert, X } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { modsSecondaryAndArgosUiMessages } from '../../../lib/i18n/messages/modsSecondaryAndArgosUi';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import type { ModAskItem, ModTone } from '../../../lib/mods/modTypes';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { PanelHeader, PanelShell } from '../../ui/PanelPrimitives';
import './high-utility-mods.css';

type AskFilter = 'all' | ModAskItem['kind'];
const KIND_LABEL_KEYS = {
  approval: 'approvalsKindApproval',
  'show-question': 'approvalsKindShowQuestion',
  error: 'approvalsKindError',
} as const satisfies Record<ModAskItem['kind'], string>;
const FILTER_OPTIONS = [
  { id: 'all', labelKey: 'approvalsFilterAll' },
  { id: 'approval', labelKey: 'approvalsFilterApprovals' },
  { id: 'show-question', labelKey: 'approvalsFilterShow' },
  { id: 'error', labelKey: 'approvalsFilterErrors' },
] as const satisfies ReadonlyArray<{ id: AskFilter; labelKey: string }>;
const askTone = (ask: ModAskItem): ModTone => (ask.kind === 'error' || ask.urgent ? 'danger' : ask.kind === 'approval' ? 'warn' : 'accent');
const askPriority = (ask: ModAskItem): number => (ask.kind === 'error' || ask.urgent ? 0 : ask.kind === 'approval' ? 1 : 2);
function formatAgeLabel(createdAtMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - createdAtMs) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const mins = Math.floor(diffSec / 60);
  return mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h`;
}

export const ApprovalsTriageMod: React.FC<ModRendererProps> = ({
  region,
  slot,
  config,
  onAction,
  onOpenInDock,
}) => {
  const { t } = useMessages(modsSecondaryAndArgosUiMessages);
  const asks = useModHostSlice('asks');
  const agents = useModHostSlice('agents');
  const threads = useModHostSlice('threads');
  const [filter, setFilter] = useState<AskFilter>('all');

  const showShowQuestions = config?.showShowQuestions !== false;
  const autoJumpOnResolve = config?.autoJumpOnResolve === true;

  const threadTitleById = useMemo(() => new Map(threads.map((t) => [t.id, t.title])), [threads]);
  const agentNameById = useMemo(() => new Map(agents.map((a) => [a.id, a.name])), [agents]);
  const visibleAsks = useMemo(() => {
    const allowed = showShowQuestions ? asks : asks.filter((item) => item.kind !== 'show-question');
    return [...allowed].sort((a, b) => askPriority(a) - askPriority(b) || b.createdAtMs - a.createdAtMs);
  }, [asks, showShowQuestions]);
  const filteredAsks = useMemo(
    () => (filter === 'all' ? visibleAsks : visibleAsks.filter((item) => item.kind === filter)),
    [filter, visibleAsks]
  );
  const aggregateTone: ModTone =
    visibleAsks.some((a) => a.kind === 'error' || a.urgent) || visibleAsks.length >= 3 ? 'danger' : 'warn';
  const intentOpts = { explicitUserGesture: true, sourceModId: 'approvals-triage', onLegacyAction: onAction } as const;

  const openDockView = () => {
    if (onOpenInDock) { onOpenInDock(); return; }
    dispatchModIntent({ type: 'mod.openDock', modId: 'approvals-triage' }, intentOpts);
  };
  const handleFocusThread = (threadId: string) => dispatchModIntent({ type: 'thread.focus', threadId }, intentOpts);
  const handleResolveApproval = (ask: ModAskItem, decision: 'approve' | 'deny') => {
    const result = dispatchModIntent(
      { type: 'approval.resolve', approvalId: ask.id, decision, threadId: ask.threadId },
      intentOpts
    );
    if (result.ok && autoJumpOnResolve && ask.threadId) handleFocusThread(ask.threadId);
  };
  const handleOpenShow = () => dispatchModIntent('panel.open:show', intentOpts);

  if (slot === 'sidebar.top-bar') {
    if (visibleAsks.length === 0) return null;
    return (
      <button
        type="button"
        className={`hum-topbar-strip hum-tone--${aggregateTone}`}
        data-testid="approvals-triage-topbar"
        onClick={openDockView}
        title={
          visibleAsks.length === 1
            ? t('approvalsTopbarTitleOne')
            : t('approvalsTopbarTitleMany', { count: visibleAsks.length })
        }
      >
        <span className="hum-topbar-strip__lead">
          <span className="hum-dot" aria-hidden="true" />
          <ShieldAlert size={12} aria-hidden="true" />
          <span className="hum-topbar-strip__label">{t('approvalsTopbarLabel')}</span>
        </span>
        <span className="hum-badge">{visibleAsks.length}</span>
      </button>
    );
  }

  if (region === 'status-bar') {
    if (visibleAsks.length === 0) return null;
    return (
      <button
        type="button"
        className={`hum-status-chip hum-tone--${aggregateTone}`}
        data-testid="approvals-triage-statusbar"
        onClick={openDockView}
        title={t('approvalsStatusbarTitle')}
      >
        <span className="hum-dot" aria-hidden="true" />
        <span>
          {visibleAsks.length === 1
            ? t('approvalsStatusbarOne')
            : t('approvalsStatusbarMany', { count: visibleAsks.length })}
        </span>
      </button>
    );
  }

  if (region === 'sidebar') {
    if (visibleAsks.length === 0) return null;
    const preview = visibleAsks.slice(0, 3);
    return (
      <section
        className={`hum-sidebar-card hum-tone--${aggregateTone}`}
        data-testid="approvals-triage-sidebar"
        aria-label={t('approvalsTitle')}
      >
        <div className="hum-sidebar-head">
          <button
            type="button"
            className="hum-sidebar-title-btn"
            onClick={openDockView}
            title={t('approvalsSidebarOpenTitle')}
          >
            <ShieldAlert size={13} aria-hidden="true" />
            <span className="hum-sidebar-title-text">{t('approvalsTitle')}</span>
          </button>
          <span className={`hum-badge hum-tone--${aggregateTone}`}>{visibleAsks.length}</span>
        </div>

        <ul className="hum-list">
          {preview.map((ask) => {
            const tone = askTone(ask);
            const threadLabel = ask.threadTitle || threadTitleById.get(ask.threadId) || ask.threadId;
            return (
              <li key={ask.id} className={`hum-item hum-tone--${tone}`}>
                <div className="hum-item__top">
                  <div className="hum-item__titles">
                    <span className="hum-item__title">{ask.title}</span>
                    <span className="hum-item__meta">{threadLabel}</span>
                  </div>
                  <span className={`hum-badge hum-tone--${tone}`}>{t(KIND_LABEL_KEYS[ask.kind])}</span>
                </div>
                <div className="hum-item__actions">
                  {ask.kind === 'approval' && (
                    <>
                      <button
                        type="button"
                        className="hum-btn hum-btn--approve"
                        data-testid={`approvals-approve-${ask.id}`}
                        onClick={() => handleResolveApproval(ask, 'approve')}
                      >
                        <Check size={11} aria-hidden="true" />
                        <span>{t('approvalsApproveBtn')}</span>
                      </button>
                      <button
                        type="button"
                        className="hum-btn hum-btn--deny"
                        data-testid={`approvals-deny-${ask.id}`}
                        onClick={() => handleResolveApproval(ask, 'deny')}
                      >
                        <X size={11} aria-hidden="true" />
                        <span>{t('approvalsDenyBtn')}</span>
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="hum-btn hum-btn--ghost"
                    data-testid={`approvals-jump-${ask.id}`}
                    onClick={() => handleFocusThread(ask.threadId)}
                  >
                    <ArrowUpRight size={11} aria-hidden="true" />
                    <span>{t('approvalsGoToThreadBtn')}</span>
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </section>
    );
  }

  return (
    <PanelShell
      surface="nested"
      padded
      className="hum-panel hum-panel--triage"
      data-testid="approvals-triage-dock"
    >
      <PanelHeader
        compact
        icon={<ShieldAlert size={14} aria-hidden="true" />}
        title={t('approvalsTitle')}
        subtitle={
          visibleAsks.length === 0
            ? t('approvalsSubtitleEmpty')
            : visibleAsks.length === 1
              ? t('approvalsSubtitleOne')
              : t('approvalsSubtitleMany', { count: visibleAsks.length })
        }
      />

      <div className="hum-filter-row" role="tablist" aria-label={t('approvalsFilterAria')}>
        {FILTER_OPTIONS.map((opt) => {
          const active = filter === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              role="tab"
              aria-selected={active}
              className={`hum-filter-chip${active ? ' hum-filter-chip--active' : ''}`}
              onClick={() => setFilter(opt.id)}
            >
              {t(opt.labelKey)}
            </button>
          );
        })}
      </div>

      <div className="hum-body">
        {filteredAsks.length === 0 ? (
          <div className="hum-empty" data-testid="approvals-triage-empty">
            <CheckCircle2 size={18} aria-hidden="true" />
            <span>{t('approvalsEmpty')}</span>
          </div>
        ) : (
          <ul className="hum-list" data-testid="approvals-triage-list">
            {filteredAsks.map((ask) => {
              const tone = askTone(ask);
              const threadLabel = ask.threadTitle || threadTitleById.get(ask.threadId) || ask.threadId;
              const agentLabel = ask.agentId ? agentNameById.get(ask.agentId) : null;
              return (
                <li
                  key={ask.id}
                  className={`hum-item hum-tone--${tone}`}
                  data-testid={`approvals-item-${ask.id}`}
                >
                  <div className="hum-item__top">
                    <div className="hum-item__titles">
                      <span className="hum-item__title">{ask.title}</span>
                      <div className="hum-item__meta">
                        <span>{threadLabel}</span>
                        {agentLabel && agentLabel !== threadLabel && <span>· {agentLabel}</span>}
                        <span className="hum-clock">· {formatAgeLabel(ask.createdAtMs)}</span>
                      </div>
                    </div>
                    <span className={`hum-badge hum-tone--${tone}`}>
                      {ask.kind === 'error' && <AlertTriangle size={10} aria-hidden="true" />}
                      {ask.kind === 'show-question' && <MessageSquare size={10} aria-hidden="true" />}
                      <span>{t(KIND_LABEL_KEYS[ask.kind])}</span>
                    </span>
                  </div>

                  {ask.summary && <p className="hum-item__summary">{ask.summary}</p>}

                  <div className="hum-item__actions">
                    {ask.kind === 'approval' && (
                      <>
                        <button
                          type="button"
                          className="hum-btn hum-btn--approve"
                          data-testid={`approvals-approve-${ask.id}`}
                          onClick={() => handleResolveApproval(ask, 'approve')}
                        >
                          <Check size={12} aria-hidden="true" />
                          <span>{t('approvalsApproveBtn')}</span>
                        </button>
                        <button
                          type="button"
                          className="hum-btn hum-btn--deny"
                          data-testid={`approvals-deny-${ask.id}`}
                          onClick={() => handleResolveApproval(ask, 'deny')}
                        >
                          <X size={12} aria-hidden="true" />
                          <span>{t('approvalsDenyBtn')}</span>
                        </button>
                      </>
                    )}
                    {ask.kind === 'show-question' && (
                      <button
                        type="button"
                        className="hum-btn hum-btn--accent"
                        data-testid={`approvals-open-show-${ask.id}`}
                        onClick={handleOpenShow}
                      >
                        <MessageSquare size={12} aria-hidden="true" />
                        <span>{t('approvalsOpenShowBtn')}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="hum-btn hum-btn--ghost"
                      data-testid={`approvals-jump-${ask.id}`}
                      onClick={() => handleFocusThread(ask.threadId)}
                    >
                      <ArrowUpRight size={12} aria-hidden="true" />
                      <span>{t('approvalsGoToThreadBtn')}</span>
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </PanelShell>
  );
};

export default ApprovalsTriageMod;
