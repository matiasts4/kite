import React, { useEffect, useMemo, useState } from 'react';
import { Activity, Clock, Gauge, SlidersHorizontal } from 'lucide-react';
import {
  toneForRemainingPct,
  useQuotasPanelData,
  type QuotaMetricWindow,
  type QuotaProviderSummary,
  type QuotaTone,
} from '../../../lib/panels/quotasPanelData';
import { subscriptionQuotaManager } from '../../../lib/quota/quotaManager';
import { getQuotaRefreshNotice } from '../../../lib/quota/providerState';
import type { ProviderQuotaStatus } from '../../../lib/quota/types';
import { Icon } from '../../ui/Icon';
import {
  PanelCard,
  PanelHeader,
  PanelShell,
  PanelToolbar,
} from '../../ui/PanelPrimitives';
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import {
  browserMarketplacePanelsMessages,
  type BrowserMarketplacePanelsMessageKey,
} from '../../../lib/i18n/messages/browserMarketplacePanels';
import './quotas-telemetry-panel.css';

export type QuotasVisualMode = 'bars' | 'radial-gauges' | 'compact-hud';

export interface QuotasTelemetryPanelProps {
  workspaceId?: string | null;
  initialMode?: QuotasVisualMode;
  activeMode?: QuotasVisualMode;
  onModeChange?: (mode: QuotasVisualMode) => void;
}

interface ModeOption {
  id: QuotasVisualMode;
  labelKey: BrowserMarketplacePanelsMessageKey;
  renderIcon: () => React.ReactNode;
}

const MODE_OPTIONS: readonly ModeOption[] = [
  {
    id: 'bars',
    labelKey: 'quotasModeBars',
    renderIcon: () => <Icon icon={SlidersHorizontal} size="xs" />,
  },
  {
    id: 'radial-gauges',
    labelKey: 'quotasModeRadial',
    renderIcon: () => <Icon icon={Gauge} size="xs" />,
  },
  {
    id: 'compact-hud',
    labelKey: 'quotasModeHud',
    renderIcon: () => <Icon icon={Activity} size="xs" />,
  },
];

const RADIAL_RADIUS = 34;
const RADIAL_CIRCUMFERENCE = 2 * Math.PI * RADIAL_RADIUS;
const HUD_PIP_COUNT = 5;

function formatCompactReset(resetLabel: string | null, locale: AppLocale): string | null {
  if (!resetLabel) return null;
  const trimmed = resetLabel.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toLocaleDateString(locale === 'es' ? 'es' : 'en', {
        month: 'short',
        day: 'numeric',
      });
    }
  }
  return trimmed;
}

function formatLastUpdated(iso: string | null, locale: AppLocale): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  const time = parsed.toLocaleTimeString(locale === 'es' ? 'es' : 'en', {
    hour: '2-digit',
    minute: '2-digit',
  });
  return translate(browserMarketplacePanelsMessages, 'quotasUpdatedAt', { time }, locale);
}

function resolveOverallAlertTone(providers: QuotaProviderSummary[]): QuotaTone {
  const hasCritical = providers.some(
    (p) => p.error !== null || (p.connected && p.tone === 'low')
  );
  return hasCritical ? 'low' : 'warn';
}

function litHudPips(pct: number): number {
  if (!Number.isFinite(pct) || pct <= 0) return 0;
  return Math.max(1, Math.min(HUD_PIP_COUNT, Math.round((pct / 100) * HUD_PIP_COUNT)));
}

/* -------------------------------------------------------------------------- */
/* Mode 1: Segmented Progress Bars                                            */
/* -------------------------------------------------------------------------- */

const BarsTelemetryView: React.FC<{
  providers: QuotaProviderSummary[];
  staleNoticeByProvider: Record<string, string>;
}> = ({ providers, staleNoticeByProvider }) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  return (
    <div className="quotas-bars" data-testid="quotas-mode-bars">
      {providers.map((provider) => {
        const toneKey = provider.connected ? provider.tone : 'offline';
        const staleMessage = staleNoticeByProvider[provider.providerId] ?? null;
        return (
          <PanelCard
            key={provider.providerId}
            surface="elevated"
            padding="sm"
            className="quotas-bars__card"
          >
            <div className="quotas-bars__card-head">
              <div className="quotas-bars__provider">
                <span
                  className={`quotas-led quotas-led--${toneKey}`}
                  aria-hidden="true"
                />
                <span className="quotas-bars__provider-name">
                  {provider.providerLabel}
                </span>
                {provider.planLabel && (
                  <span className="quotas-plan-chip">{provider.planLabel}</span>
                )}
              </div>
              <span
                className={`quotas-bars__summary-pct quotas-tone-text--${toneKey}`}
              >
                {provider.connected ? `${provider.lowestRemainingPct}%` : t('quotasOffline')}
              </span>
            </div>

            {provider.error && (
              <div className="quotas-bars__provider-error" role="status">
                <Icon name="alert" size="xs" />
                <span>{provider.error}</span>
              </div>
            )}

            {!provider.error && staleMessage && (
              <div className="quotas-bars__provider-error" role="status">
                <Icon name="alert" size="xs" />
                <span>{staleMessage}</span>
              </div>
            )}

            {provider.windows.length > 0 ? (
              <div className="quotas-bars__windows">
                {provider.windows.map((win) => (
                  <BarsWindowRow
                    key={win.id}
                    providerLabel={provider.providerLabel}
                    windowItem={win}
                  />
                ))}
              </div>
            ) : provider.connected ? (
              <BarsWindowRow
                providerLabel={provider.providerLabel}
                windowItem={{
                  id: `${provider.providerId}:overall`,
                  label: t('quotasCapacity'),
                  remainingPct: provider.lowestRemainingPct,
                  usedPct: Math.max(0, 100 - provider.lowestRemainingPct),
                  resetLabel: null,
                  tone: provider.tone,
                }}
              />
            ) : !provider.error ? (
              <p className="quotas-bars__provider-note">{t('quotasOfflineNote')}</p>
            ) : null}
          </PanelCard>
        );
      })}
    </div>
  );
};

const BarsWindowRow: React.FC<{
  providerLabel: string;
  windowItem: QuotaMetricWindow;
}> = ({ providerLabel, windowItem }) => {
  const { locale, t } = useMessages(browserMarketplacePanelsMessages);
  const compactReset = formatCompactReset(windowItem.resetLabel, locale);
  const fillStyle = {
    '--quota-pct': `${windowItem.remainingPct}%`,
  } as React.CSSProperties;

  return (
    <div className="quotas-bars__window">
      <div className="quotas-bars__window-meta">
        <span className="quotas-bars__window-label">{windowItem.label}</span>
        <span className="quotas-bars__window-stats">
          {compactReset && (
            <span
              className="quotas-bars__reset"
              title={windowItem.resetLabel ?? undefined}
            >
              <Icon icon={Clock} size={11} />
              <span>{compactReset}</span>
            </span>
          )}
          <span
            className={`quotas-bars__pct quotas-tone-text--${windowItem.tone}`}
          >
            {windowItem.remainingPct}%
          </span>
        </span>
      </div>
      <div
        className="quotas-bars__track"
        role="progressbar"
        aria-label={t('quotasBarAria', {
          provider: providerLabel,
          label: windowItem.label,
        })}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={windowItem.remainingPct}
      >
        <div
          className={`quotas-bars__fill quotas-bars__fill--${windowItem.tone}`}
          style={fillStyle}
        />
        <span className="quotas-bars__segments-overlay" aria-hidden="true" />
      </div>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Mode 2: SVG Radial Gauges                                                  */
/* -------------------------------------------------------------------------- */

const RadialGaugesView: React.FC<{ providers: QuotaProviderSummary[] }> = ({
  providers,
}) => {
  const { locale, t } = useMessages(browserMarketplacePanelsMessages);
  return (
    <div className="quotas-radial-grid" data-testid="quotas-mode-radial">
      {providers.map((provider) => {
        const toneKey = provider.connected ? provider.tone : 'offline';
        const pct = provider.connected ? provider.lowestRemainingPct : 0;
        const dashOffset = RADIAL_CIRCUMFERENCE * (1 - pct / 100);

        return (
          <PanelCard
            key={provider.providerId}
            surface="elevated"
            padding="sm"
            className="quotas-radial-card"
          >
            <div className="quotas-radial-card__head">
              <span
                className="quotas-radial-card__title"
                title={provider.providerLabel}
              >
                {provider.providerLabel}
              </span>
              {provider.planLabel && (
                <span className="quotas-plan-chip">{provider.planLabel}</span>
              )}
            </div>

            <div
              className="quotas-radial__dial"
              role="img"
              aria-label={
                provider.connected
                  ? t('quotasDialOnlineAria', {
                      provider: provider.providerLabel,
                      pct,
                    })
                  : t('quotasDialOfflineAria', {
                      provider: provider.providerLabel,
                    })
              }
            >
              <svg
                className="quotas-radial__svg"
                viewBox="0 0 86 86"
                width="86"
                height="86"
                aria-hidden="true"
              >
                <circle
                  className="quotas-radial__halo"
                  cx="43"
                  cy="43"
                  r="40"
                />
                <circle
                  className="quotas-radial__track"
                  cx="43"
                  cy="43"
                  r={RADIAL_RADIUS}
                />
                <circle
                  className={`quotas-radial__arc quotas-radial__arc--${toneKey}`}
                  cx="43"
                  cy="43"
                  r={RADIAL_RADIUS}
                  transform="rotate(-90 43 43)"
                  strokeDasharray={RADIAL_CIRCUMFERENCE.toFixed(2)}
                  strokeDashoffset={dashOffset.toFixed(2)}
                />
              </svg>
              <div className="quotas-radial__center">
                <span
                  className={`quotas-radial__value quotas-tone-text--${toneKey}`}
                >
                  {provider.connected ? `${pct}%` : '—'}
                </span>
                <span className="quotas-radial__caption">
                  {provider.connected
                    ? t('quotasRemainingCaption')
                    : t('quotasOffline').toLowerCase()}
                </span>
              </div>
            </div>

            {provider.windows.length > 0 && (
              <div className="quotas-radial__chips">
                {provider.windows.map((win) => {
                  const compactReset = formatCompactReset(win.resetLabel, locale);
                  return (
                    <div
                      key={win.id}
                      className="quotas-radial__chip"
                      title={
                        win.resetLabel
                          ? t('quotasChipTitleReset', {
                              label: win.label,
                              pct: win.remainingPct,
                              reset: win.resetLabel,
                            })
                          : t('quotasChipTitle', {
                              label: win.label,
                              pct: win.remainingPct,
                            })
                      }
                    >
                      <span className="quotas-radial__chip-left">
                        <span
                          className={`quotas-led quotas-led--${win.tone}`}
                          aria-hidden="true"
                        />
                        <span className="quotas-radial__chip-name">
                          {win.label}
                        </span>
                      </span>
                      <span className="quotas-radial__chip-right">
                        {compactReset && (
                          <span className="quotas-radial__chip-reset">
                            {compactReset}
                          </span>
                        )}
                        <span
                          className={`quotas-radial__chip-pct quotas-tone-text--${win.tone}`}
                        >
                          {win.remainingPct}%
                        </span>
                      </span>
                    </div>
                  );
                })}
              </div>
            )}

            {provider.error && (
              <div
                className="quotas-radial__error-chip"
                title={provider.error}
                role="status"
              >
                {provider.error}
              </div>
            )}
          </PanelCard>
        );
      })}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Mode 3: Compact Mission Telemetry HUD                                      */
/* -------------------------------------------------------------------------- */

interface HudRow {
  key: string;
  providerLabel: string;
  windowLabel: string;
  toneKey: QuotaTone | 'offline';
  pct: number | null;
  pctText: string;
  resetText: string;
  resetTitle?: string;
}

const CompactHudView: React.FC<{
  providers: QuotaProviderSummary[];
  alertCount: number;
}> = ({ providers, alertCount }) => {
  const { locale, t } = useMessages(browserMarketplacePanelsMessages);
  const rows = useMemo<HudRow[]>(() => {
    const flattened: HudRow[] = [];
    for (const provider of providers) {
      if (provider.windows.length > 0) {
        for (const win of provider.windows) {
          const compactReset = formatCompactReset(win.resetLabel, locale);
          flattened.push({
            key: win.id,
            providerLabel: provider.providerLabel,
            windowLabel: win.label,
            toneKey: provider.connected ? win.tone : 'offline',
            pct: provider.connected ? win.remainingPct : null,
            pctText: provider.connected ? `${win.remainingPct}%` : 'OFF',
            resetText: compactReset ?? '—',
            resetTitle: win.resetLabel ?? undefined,
          });
        }
      } else {
        const hasError = provider.error !== null;
        flattened.push({
          key: `${provider.providerId}:summary`,
          providerLabel: provider.providerLabel,
          windowLabel: hasError
            ? provider.error ?? t('quotasHudError')
            : provider.connected
              ? t('quotasHudGeneral')
              : t('quotasHudDisconnected'),
          toneKey: hasError
            ? 'low'
            : provider.connected
              ? provider.tone
              : 'offline',
          pct: provider.connected ? provider.lowestRemainingPct : null,
          pctText: hasError
            ? 'ERR'
            : provider.connected
              ? `${provider.lowestRemainingPct}%`
              : 'OFF',
          resetText: '—',
        });
      }
    }
    return flattened;
  }, [locale, providers, t]);

  return (
    <PanelCard
      surface="elevated"
      padding="none"
      className="quotas-hud"
      data-testid="quotas-mode-hud"
    >
      <div className="quotas-hud__header-row" aria-hidden="true">
        <span>{t('quotasHudColSource')}</span>
        <span>{t('quotasHudColLevel')}</span>
        <span className="quotas-hud__col-right">{t('quotasHudColRemaining')}</span>
        <span className="quotas-hud__col-right">{t('quotasHudColReset')}</span>
      </div>

      <div className="quotas-hud__rows" role="list" aria-label={t('quotasHudRowsAria')}>
        {rows.map((row) => {
          const litCount = row.pct === null ? 0 : litHudPips(row.pct);
          return (
            <div key={row.key} className="quotas-hud__row" role="listitem">
              <div
                className="quotas-hud__identity"
                title={`${row.providerLabel} · ${row.windowLabel}`}
              >
                <span
                  className={`quotas-led quotas-led--${row.toneKey}`}
                  aria-hidden="true"
                />
                <span className="quotas-hud__provider">{row.providerLabel}</span>
                <span className="quotas-hud__sep" aria-hidden="true">
                  /
                </span>
                <span className="quotas-hud__window">{row.windowLabel}</span>
              </div>

              <div className="quotas-hud__spark" aria-hidden="true">
                {Array.from({ length: HUD_PIP_COUNT }, (_, idx) => {
                  const isLit = idx < litCount && row.toneKey !== 'offline';
                  return (
                    <span
                      key={idx}
                      className={
                        isLit
                          ? `quotas-hud__pip quotas-hud__pip--${row.toneKey}`
                          : 'quotas-hud__pip'
                      }
                    />
                  );
                })}
              </div>

              <span
                className={`quotas-hud__pct quotas-tone-text--${row.toneKey}`}
              >
                {row.pctText}
              </span>

              <span className="quotas-hud__reset" title={row.resetTitle}>
                {row.resetText}
              </span>
            </div>
          );
        })}
      </div>

      <div className="quotas-hud__footer">
        <span>
          {t(providers.length === 1 ? 'quotasProviderOne' : 'quotasProviderMany', {
            count: providers.length,
          })}{' '}
          ·{' '}
          {t(rows.length === 1 ? 'quotasWindowOne' : 'quotasWindowMany', {
            count: rows.length,
          })}
        </span>
        <span>
          {alertCount > 0
            ? t(alertCount === 1 ? 'quotasAlertOne' : 'quotasAlertMany', {
                count: alertCount,
              })
            : t('quotasNormal')}
        </span>
      </div>
    </PanelCard>
  );
};

/* -------------------------------------------------------------------------- */
/* Main Panel Component                                                       */
/* -------------------------------------------------------------------------- */

export const QuotasTelemetryPanel: React.FC<QuotasTelemetryPanelProps> = ({
  workspaceId,
  initialMode = 'bars',
  activeMode,
  onModeChange,
}) => {
  const { locale, t } = useMessages(browserMarketplacePanelsMessages);
  const {
    providers,
    overallLowestPct,
    alertCount,
    lastUpdatedAt,
    loading,
    error,
    refresh,
  } = useQuotasPanelData();

  const [managerQuotas, setManagerQuotas] = useState<Record<string, ProviderQuotaStatus>>(() =>
    subscriptionQuotaManager.getAllQuotas()
  );

  useEffect(() => {
    return subscriptionQuotaManager.subscribe((nextQuotas) => {
      setManagerQuotas(nextQuotas);
    });
  }, []);

  const staleNoticeByProvider = useMemo(() => {
    const map: Record<string, string> = {};
    for (const provider of providers) {
      const notice = getQuotaRefreshNotice(managerQuotas[provider.providerId]);
      if (notice) {
        map[provider.providerId] = notice.message;
      }
    }
    return map;
  }, [managerQuotas, providers]);

  const [mode, setMode] = useState<QuotasVisualMode>(activeMode ?? initialMode);

  useEffect(() => {
    if (activeMode !== undefined) {
      setMode(activeMode);
    }
  }, [activeMode]);

  const handleSelectMode = (nextMode: QuotasVisualMode) => {
    setMode(nextMode);
    onModeChange?.(nextMode);
  };

  const handleTabKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number
  ) => {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      handleSelectMode(MODE_OPTIONS[(index + 1) % MODE_OPTIONS.length].id);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      handleSelectMode(
        MODE_OPTIONS[(index - 1 + MODE_OPTIONS.length) % MODE_OPTIONS.length].id
      );
    } else if (event.key === 'Home') {
      event.preventDefault();
      handleSelectMode(MODE_OPTIONS[0].id);
    } else if (event.key === 'End') {
      event.preventDefault();
      handleSelectMode(MODE_OPTIONS[MODE_OPTIONS.length - 1].id);
    }
  };

  const subtitle = loading
    ? t('quotasUpdating')
    : formatLastUpdated(lastUpdatedAt, locale) ?? t('quotasSubtitleLive');

  const statusPill = useMemo(() => {
    if (alertCount > 0) {
      const alertTone = resolveOverallAlertTone(providers);
      return {
        tone: alertTone,
        label: t(alertCount === 1 ? 'quotasAlertOne' : 'quotasAlertMany', {
          count: alertCount,
        }),
      };
    }
    if (overallLowestPct !== null) {
      return {
        tone: toneForRemainingPct(overallLowestPct),
        label: t('quotasMinPct', { pct: overallLowestPct }),
      };
    }
    return {
      tone: null,
      label: loading ? t('quotasSyncing') : t('quotasIdle'),
    };
  }, [alertCount, loading, overallLowestPct, providers, t]);

  const isEmpty = providers.length === 0 && !loading;
  const isInitialLoading = providers.length === 0 && loading;

  return (
    <PanelShell
      surface="island"
      padded
      className="quotas-panel"
      data-testid="quotas-telemetry-panel"
      data-workspace-id={workspaceId ?? undefined}
    >
      <PanelHeader
        compact
        sticky
        icon={
          <span className="quotas-panel__brand-icon" aria-hidden="true">
            <Icon icon={Gauge} size="sm" />
          </span>
        }
        title={t('quotasTitle')}
        subtitle={subtitle}
        actions={
          <>
            <span
              className={
                statusPill.tone
                  ? `quotas-panel__status-pill quotas-panel__status-pill--${statusPill.tone}`
                  : 'quotas-panel__status-pill'
              }
              data-testid="quotas-status-pill"
            >
              {statusPill.tone && (
                <span
                  className={`quotas-led quotas-led--${statusPill.tone}`}
                  aria-hidden="true"
                />
              )}
              <span>{statusPill.label}</span>
            </span>

            <button
              type="button"
              className="quotas-panel__refresh-btn"
              onClick={() => void refresh()}
              disabled={loading}
              aria-label={t('quotasRefreshAria')}
              title={t('quotasRefreshAria')}
              data-testid="quotas-refresh-btn"
            >
              <Icon
                name="refresh"
                size="sm"
                className={
                  loading ? 'quotas-panel__refresh-icon--spinning' : undefined
                }
              />
            </button>
          </>
        }
      />

      <PanelToolbar
        align="between"
        size="sm"
        wrap={false}
        className="quotas-panel__toolbar"
        aria-label={t('quotasToolbarAria')}
      >
        <div
          className="quotas-panel__mode-tabs"
          role="tablist"
          aria-label={t('quotasStyleTabsAria')}
        >
          {MODE_OPTIONS.map((opt, index) => {
            const isSelected = mode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                tabIndex={isSelected ? 0 : -1}
                className="quotas-panel__mode-tab"
                data-mode={opt.id}
                onClick={() => handleSelectMode(opt.id)}
                onKeyDown={(e) => handleTabKeyDown(e, index)}
              >
                {opt.renderIcon()}
                <span>{t(opt.labelKey)}</span>
              </button>
            );
          })}
        </div>
      </PanelToolbar>

      <div className="quotas-panel__body">
        {error && (
          <div
            className="quotas-panel__error-banner"
            role="alert"
            data-testid="quotas-error-banner"
          >
            <div className="quotas-panel__error-content">
              <Icon
                name="alert"
                size="sm"
                className="quotas-panel__error-icon"
              />
              <span className="quotas-panel__error-text">{error}</span>
            </div>
            <button
              type="button"
              className="quotas-panel__retry-btn"
              onClick={() => void refresh()}
              disabled={loading}
              data-testid="quotas-retry-btn"
            >
              {t('commonRetry')}
            </button>
          </div>
        )}

        {isInitialLoading && (
          <div
            className="quotas-panel__skeleton-list"
            aria-busy="true"
            aria-label={t('quotasLoadingAria')}
            data-testid="quotas-loading-state"
          >
            <div className="quotas-panel__skeleton-card" />
            <div className="quotas-panel__skeleton-card" />
          </div>
        )}

        {isEmpty && (
          <div
            className="quotas-panel__empty"
            data-testid="quotas-empty-state"
          >
            <span className="quotas-panel__empty-icon" aria-hidden="true">
              <Icon icon={Gauge} size="md" />
            </span>
            <h3 className="quotas-panel__empty-title">{t('quotasEmptyTitle')}</h3>
            <p className="quotas-panel__empty-desc">{t('quotasEmptyDesc')}</p>
            <button
              type="button"
              className="quotas-panel__empty-btn"
              onClick={() => void refresh()}
            >
              <Icon name="refresh" size="xs" />
              <span>{t('quotasCheckAgain')}</span>
            </button>
          </div>
        )}

        {providers.length > 0 && (
          <>
            {mode === 'bars' && (
              <BarsTelemetryView
                providers={providers}
                staleNoticeByProvider={staleNoticeByProvider}
              />
            )}
            {mode === 'radial-gauges' && (
              <RadialGaugesView providers={providers} />
            )}
            {mode === 'compact-hud' && (
              <CompactHudView providers={providers} alertCount={alertCount} />
            )}
          </>
        )}
      </div>
    </PanelShell>
  );
};

export default QuotasTelemetryPanel;
