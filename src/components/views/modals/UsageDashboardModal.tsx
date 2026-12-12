import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { BarChart3, Bot, MessagesSquare, RefreshCw, Share2, X } from 'lucide-react';
import {
  getQuotaConsumptionReport,
  saveUsageShareCard,
  type QuotaConsumptionReport,
  type UsageOriginFilter,
  type UsagePeriod,
} from '../../../lib/ipc/usage';
import { subscriptionQuotaManager } from '../../../lib/quota/quotaManager';
import type { ProviderQuotaStatus } from '../../../lib/quota/types';
import { usePresence } from '../../../motion/usePresence';
import { motionSurfaceClass } from '../../../motion/surface';
import { SelectMenu, type SelectMenuRow } from '../../ui/SelectMenu';
import { Icon } from '../../ui/Icon';
import { useMessages } from '../../../lib/i18n';
import { ticketsPromptsWorkspacesMessages } from '../../../lib/i18n/messages/ticketsPromptsWorkspaces';
import { UsageOverviewTab } from './usage/UsageOverviewTab';
import { UsageAgentsTab } from './usage/UsageAgentsTab';
import { UsageThreadsTab } from './usage/UsageThreadsTab';
import { providerDisplayLabel } from './usage/usageFormat';
import './usageDashboard.css';

export interface UsageDashboardModalProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenThread?: (threadId: string) => void;
  onOpenAgent?: (agentId: string) => void;
}

type UsageTabId = 'overview' | 'agents' | 'threads';
const USAGE_TAB_ORDER: readonly UsageTabId[] = ['overview', 'agents', 'threads'];

export const UsageDashboardModal: React.FC<UsageDashboardModalProps> = ({
  isOpen,
  onClose,
  onOpenThread,
  onOpenAgent,
}) => {
  const { t } = useMessages(ticketsPromptsWorkspacesMessages);
  const layerPresence = usePresence(isOpen);

  const [activeTab, setActiveTab] = useState<UsageTabId>('overview');
  const [period, setPeriod] = useState<UsagePeriod>('30d');
  const [origin, setOrigin] = useState<UsageOriginFilter>('all');
  const [provider, setProvider] = useState<string>('all');

  const [report, setReport] = useState<QuotaConsumptionReport | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState<boolean>(false);
  const shareBtnRef = useRef<HTMLButtonElement | null>(null);

  const [liveQuotas, setLiveQuotas] = useState<Record<string, ProviderQuotaStatus>>(() =>
    typeof subscriptionQuotaManager?.getAllQuotas === 'function'
      ? subscriptionQuotaManager.getAllQuotas()
      : {}
  );

  useEffect(() => {
    if (typeof subscriptionQuotaManager?.subscribe !== 'function') return;
    return subscriptionQuotaManager.subscribe((next) => {
      setLiveQuotas(next);
    });
  }, []);

  const fetchReport = useCallback(
    async (opts?: { manualRefresh?: boolean }) => {
      const isManual = Boolean(opts?.manualRefresh);
      try {
        setErrorMsg(null);
        if (isManual) {
          setRefreshing(true);
          setStatusMessage(t('usageRescanningStatus'));
        } else {
          setLoading(true);
        }
        const res = await getQuotaConsumptionReport({ period, provider, origin });
        if (res) {
          setReport(res);
        }
        if (isManual) {
          setStatusMessage(t('usageRescanComplete'));
          window.setTimeout(() => setStatusMessage(null), 3000);
        }
      } catch (err) {
        console.warn('[UsageDashboardModal] Failed to load consumption report:', err);
        setErrorMsg(t('usageLoadError'));
        if (isManual) {
          setStatusMessage(t('usageRescanFailed'));
          window.setTimeout(() => setStatusMessage(null), 3000);
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [origin, period, provider, t]
  );

  useEffect(() => {
    if (isOpen) {
      void fetchReport();
    }
  }, [isOpen, fetchReport]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (shareOpen) {
          setShareOpen(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose, shareOpen]);

  const handleSaveCard = async (cardPeriod: 'today' | 'week') => {
    setShareOpen(false);
    try {
      setStatusMessage(t('usageSavingCard'));
      await saveUsageShareCard(cardPeriod);
      setStatusMessage(
        t('usageCardSaved', {
          period: cardPeriod === 'today' ? t('usagePeriodToday') : t('usagePeriodWeek'),
        })
      );
      window.setTimeout(() => setStatusMessage(null), 3500);
    } catch (err) {
      console.warn('[UsageDashboardModal] Failed to save share card:', err);
      setStatusMessage(t('usageCardSaveFailed'));
      window.setTimeout(() => setStatusMessage(null), 3000);
    }
  };

  const providerRows = useMemo<SelectMenuRow[]>(() => {
    const base: SelectMenuRow[] = [
      {
        id: 'all',
        title: t('usageProviderAll'),
        selected: provider === 'all',
      },
    ];
    const providers = new Set<string>(report?.availableProviders ?? []);
    if (provider !== 'all') providers.add(provider);
    for (const p of Array.from(providers).sort()) {
      base.push({
        id: p,
        title: providerDisplayLabel(p),
        engine: p,
        selected: provider === p,
      });
    }
    return base;
  }, [provider, report?.availableProviders, t]);

  const handleJumpThread = useCallback(
    (threadId: string) => {
      onClose();
      onOpenThread?.(threadId);
    },
    [onClose, onOpenThread]
  );

  const handleJumpAgent = useCallback(
    (agentId: string) => {
      onClose();
      onOpenAgent?.(agentId);
    },
    [onClose, onOpenAgent]
  );

  const handleTabKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>, currentIdx: number) => {
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        setActiveTab(USAGE_TAB_ORDER[(currentIdx + 1) % USAGE_TAB_ORDER.length]);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setActiveTab(
          USAGE_TAB_ORDER[(currentIdx - 1 + USAGE_TAB_ORDER.length) % USAGE_TAB_ORDER.length]
        );
      } else if (e.key === 'Home') {
        e.preventDefault();
        setActiveTab(USAGE_TAB_ORDER[0]);
      } else if (e.key === 'End') {
        e.preventDefault();
        setActiveTab(USAGE_TAB_ORDER[USAGE_TAB_ORDER.length - 1]);
      }
    },
    []
  );

  if (!layerPresence.mounted) return null;

  const scrimMotion = motionSurfaceClass(layerPresence.phase, 'scrim');
  const modalMotion = motionSurfaceClass(layerPresence.phase, 'modal');

  const modalContent = (
    <div
      className={`usage-dash-portal-backdrop${scrimMotion ? ` ${scrimMotion}` : ''}`}
      onClick={onClose}
      role="presentation"
    >
      <dialog
        aria-describedby="usage-dash-desc"
        aria-labelledby="usage-dash-title"
        className={`ui-sheet usage-dash${modalMotion ? ` ${modalMotion}` : ''}`}
        data-testid="usage-dashboard-modal"
        onClick={(e) => e.stopPropagation()}
        open
      >
        <form className="ui-sheet__form" onSubmit={(e) => e.preventDefault()}>
          <header className="ui-sheet__heading">
            <h2 className="ui-sheet__title" id="usage-dash-title">
              {t('usageTitle')}
            </h2>
            <div className="ui-sheet__description" id="usage-dash-desc">
              {t('usageSubtitle')}
            </div>
          </header>

          <img
            alt=""
            aria-hidden="true"
            className="usage-dash__logo"
            src="/assets/kite-symbol.png"
            onError={(e) => {
              (e.currentTarget as HTMLImageElement).classList.add('usage-dash__logo--hidden');
            }}
          />

          <div className="usage-dash__actions">
            {refreshing && (
              <span className="usage-dash__scanning">
                <Icon icon={RefreshCw} size={12} className="animate-spin" />
                <span>{t('usageScanningShort')}</span>
              </span>
            )}

            <div className="usage-dash__share-wrap">
              <button
                aria-expanded={shareOpen}
                aria-haspopup="menu"
                className={`usage-dash__share${shareOpen ? ' usage-dash__share--open' : ''}`}
                disabled={loading}
                onClick={() => setShareOpen((v) => !v)}
                ref={shareBtnRef}
                title={t('usageShareTitle')}
                type="button"
              >
                <Icon icon={Share2} size={12} />
                <span>{t('usageShareBtn')}</span>
              </button>

              {shareOpen && (
                <div className="usage-dash__share-menu" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleSaveCard('today')}
                    className="usage-dash__share-item"
                  >
                    {t('usageSaveTodayCard')}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleSaveCard('week')}
                    className="usage-dash__share-item"
                  >
                    {t('usageSaveWeekCard')}
                  </button>
                </div>
              )}
            </div>

            <button
              className="usage-dash__icon-btn"
              disabled={refreshing || loading}
              onClick={() => void fetchReport({ manualRefresh: true })}
              title={t('usageRescanTitle')}
              aria-label={t('usageRescanTitle')}
              type="button"
            >
              <Icon icon={RefreshCw} size={13} className={refreshing ? 'animate-spin' : ''} />
            </button>

            <button
              className="usage-dash__icon-btn"
              onClick={onClose}
              title={t('commonClose')}
              aria-label={t('commonClose')}
              type="button"
            >
              <Icon icon={X} size={13} />
            </button>
          </div>

          <div aria-hidden="true" className="usage-dash__rule" />

          {/* Unified Filter & Tab Navigation Bar */}
          <div className="usage-dash__toolbar">
            <div className="usage-dash__tabs" role="tablist" aria-label={t('usageTabsAria')}>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'overview'}
                data-testid="usage-tab-btn-overview"
                className={`usage-dash__tab-btn${activeTab === 'overview' ? ' usage-dash__tab-btn--active' : ''}`}
                onClick={() => setActiveTab('overview')}
                onKeyDown={(e) => handleTabKeyDown(e, 0)}
              >
                <Icon icon={BarChart3} size={13} />
                <span>{t('usageTabOverview')}</span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'agents'}
                data-testid="usage-tab-btn-agents"
                className={`usage-dash__tab-btn${activeTab === 'agents' ? ' usage-dash__tab-btn--active' : ''}`}
                onClick={() => setActiveTab('agents')}
                onKeyDown={(e) => handleTabKeyDown(e, 1)}
              >
                <Icon icon={Bot} size={13} />
                <span>{t('usageTabAgents')}</span>
                {report && report.agents.length > 0 && (
                  <span className="usage-dash__tab-count">{report.agents.length}</span>
                )}
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'threads'}
                data-testid="usage-tab-btn-threads"
                className={`usage-dash__tab-btn${activeTab === 'threads' ? ' usage-dash__tab-btn--active' : ''}`}
                onClick={() => setActiveTab('threads')}
                onKeyDown={(e) => handleTabKeyDown(e, 2)}
              >
                <Icon icon={MessagesSquare} size={13} />
                <span>{t('usageTabThreads')}</span>
                {report && report.threads.length > 0 && (
                  <span className="usage-dash__tab-count">{report.threads.length}</span>
                )}
              </button>
            </div>

            <div className="usage-dash__filters">
              <div
                className="usage-dash__seg-toggle"
                role="group"
                aria-label={t('usagePeriodFilterAria')}
              >
                {(
                  [
                    ['today', t('usagePeriodToday')],
                    ['7d', t('usagePeriod7d')],
                    ['30d', t('usagePeriod30d')],
                    ['all', t('usagePeriodAll')],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    data-testid={`usage-period-${key}`}
                    className={`usage-dash__seg-btn${period === key ? ' usage-dash__seg-btn--active' : ''}`}
                    onClick={() => setPeriod(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div
                className="usage-dash__seg-toggle"
                role="group"
                aria-label={t('usageOriginFilterAria')}
              >
                {(
                  [
                    ['all', t('usageOriginAll')],
                    ['autonomous', t('usageOriginAutonomous')],
                    ['manual', t('usageOriginManual')],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    data-testid={`usage-origin-${key}`}
                    className={`usage-dash__seg-btn${origin === key ? ' usage-dash__seg-btn--active' : ''}`}
                    onClick={() => setOrigin(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="usage-dash__provider-select">
                <SelectMenu
                  label={t('usageProviderFilterLabel')}
                  value={provider}
                  rows={providerRows}
                  onSelect={(next) => setProvider(next)}
                  variant="toolbar"
                  triggerLabel={
                    provider === 'all' ? t('usageProviderAll') : providerDisplayLabel(provider)
                  }
                  triggerEngine={provider === 'all' ? undefined : provider}
                  minWidth={170}
                />
              </div>
            </div>
          </div>

          <div className="usage-dash__main">
            {statusMessage && (
              <p className="usage-dash__status" role="status">
                {statusMessage}
              </p>
            )}

            {errorMsg && (
              <p className="usage-dash__error" role="alert">
                {errorMsg}
              </p>
            )}

            {loading && !report ? (
              <p className="usage-dash__status" role="status">
                <Icon icon={RefreshCw} size={13} className="animate-spin" />
                <span>{t('usageLoadingFirstScan')}</span>
              </p>
            ) : report ? (
              <div className="usage-dash__scroll scroll-quiet">
                {activeTab === 'overview' && (
                  <UsageOverviewTab
                    report={report}
                    period={period}
                    liveQuotas={liveQuotas}
                    onSelectProviderFilter={(p) => setProvider(provider === p ? 'all' : p)}
                  />
                )}

                {activeTab === 'agents' && (
                  <UsageAgentsTab
                    agents={report.agents}
                    onOpenAgent={onOpenAgent ? handleJumpAgent : undefined}
                  />
                )}

                {activeTab === 'threads' && (
                  <UsageThreadsTab
                    threads={report.threads}
                    onOpenThread={onOpenThread ? handleJumpThread : undefined}
                  />
                )}

                <footer className="usage-dash__footnote">
                  {t('usageFootnoteExact', {
                    exact: report.summary.exactTurnCount,
                    estimated: report.summary.estimatedTurnCount,
                  })}
                </footer>
              </div>
            ) : null}
          </div>
        </form>
      </dialog>
    </div>
  );

  return createPortal(modalContent, document.body);
};
