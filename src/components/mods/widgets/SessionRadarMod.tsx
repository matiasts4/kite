import React, { useMemo } from 'react';
import { Clock, Gauge, Minimize2, RefreshCw } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { modsSecondaryAndArgosUiMessages } from '../../../lib/i18n/messages/modsSecondaryAndArgosUi';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { PanelHeader, PanelShell } from '../../ui/PanelPrimitives';
import './high-utility-mods.css';
import './interactive-mods-v3.css';

const RING_RADIUS = 30;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export const SessionRadarMod: React.FC<ModRendererProps> = ({
  region,
  slot,
  config,
  onAction,
  onOpenInDock,
}) => {
  const { t } = useMessages(modsSecondaryAndArgosUiMessages);
  const quotas = useModHostSlice('quotas');
  const threads = useModHostSlice('threads');
  const session = useModHostSlice('session');
  const alertThreshold = typeof config?.alertThresholdPct === 'number' ? config.alertThresholdPct : 75;

  const activeThread = useMemo(
    () => threads.find((t) => t.isActive) ?? threads[0] ?? null,
    [threads]
  );
  const contextPct = Math.max(0, Math.min(100, Math.round(activeThread?.contextPct ?? 42)));
  const quotaPct = quotas.summaryPct ?? quotas.lowestRemainingPct ?? 100;
  const ctxTone =
    contextPct >= alertThreshold ? 'danger' : contextPct >= Math.max(45, alertThreshold - 15) ? 'warn' : 'ok';

  const ringOffset = RING_CIRCUMFERENCE * (1 - contextPct / 100);

  const intentOpts = {
    explicitUserGesture: true,
    sourceModId: 'session-radar',
    onLegacyAction: onAction,
  } as const;

  const handleCompactPrompt = () =>
    dispatchModIntent({ type: 'prompt.insert', text: '/compact' }, intentOpts);
  const handleRefreshQuotas = () =>
    dispatchModIntent({ type: 'command.run', commandId: 'quotas.refresh' }, intentOpts);

  if (slot === 'thread-row.badge') {
    return (
      <span className={`imv3-row-badge hum-tone--${ctxTone}`} data-testid="session-radar-thread-badge">
        Ctx {contextPct}%
      </span>
    );
  }

  if (slot === 'sidebar.footer-slot') {
    return (
      <button
        className={`imv3-footer-chip hum-tone--${quotas.statusTone}`}
        data-testid="session-radar-footer"
        onClick={() =>
          onOpenInDock
            ? onOpenInDock()
            : dispatchModIntent({ type: 'mod.openDock', modId: 'session-radar' }, intentOpts)
        }
        type="button"
      >
        <Gauge aria-hidden="true" size={11} />
        <span>{Math.round(quotaPct)}%</span>
      </button>
    );
  }

  if (region === 'status-bar') {
    return (
      <button
        className={`imv3-status-pill hum-tone--${ctxTone}`}
        data-testid="session-radar-statusbar"
        onClick={() =>
          onOpenInDock
            ? onOpenInDock()
            : dispatchModIntent({ type: 'mod.openDock', modId: 'session-radar' }, intentOpts)
        }
        type="button"
      >
        <Gauge aria-hidden="true" size={11} />
        <span>
          {t('sessionRadarStatusbar', {
            ctx: contextPct,
            quota: Math.round(quotaPct),
            elapsed: session.elapsedLabel,
          })}
        </span>
      </button>
    );
  }

  return (
    <PanelShell className="hum-panel" data-testid="session-radar-dock">
      <PanelHeader
        actions={
          <button
            aria-label={t('sessionRadarRefreshAria')}
            className="hum-btn"
            onClick={handleRefreshQuotas}
            type="button"
          >
            <RefreshCw aria-hidden="true" size={12} />
          </button>
        }
        icon={<Gauge size={15} />}
        subtitle={t('sessionRadarSubtitle', {
          workspace: session.workspaceName || t('sessionRadarSessionFallback'),
          elapsed: session.elapsedLabel,
        })}
        title={t('sessionRadarTitle')}
      />

      <div className="hum-body">
        <div className="imv3-radar-hero">
          <div
            className={`imv3-ring hum-tone--${ctxTone}`}
            aria-label={t('sessionRadarRingAria', { pct: contextPct })}
          >
            <svg className="imv3-ring__svg" height="74" viewBox="0 0 74 74" width="74">
              <circle className="imv3-ring__track" cx="37" cy="37" r={RING_RADIUS} />
              <circle
                className="imv3-ring__fill"
                cx="37"
                cy="37"
                r={RING_RADIUS}
                strokeDasharray={RING_CIRCUMFERENCE}
                strokeDashoffset={ringOffset}
              />
            </svg>
            <span className="imv3-ring__value">{contextPct}%</span>
          </div>

          <div className="imv3-radar-copy">
            <span className="imv3-radar-label">{t('sessionRadarContextPressure')}</span>
            <span className="imv3-radar-thread">
              {activeThread?.title || session.activeThreadTitle || t('sessionRadarActiveSessionFallback')}
            </span>
            <div className="imv3-radar-actions">
              <button
                className="hum-btn hum-btn--accent"
                data-testid="session-radar-compact-btn"
                onClick={handleCompactPrompt}
                type="button"
              >
                <Minimize2 aria-hidden="true" size={11} />
                <span>/compact</span>
              </button>
              <span className="hum-clock">
                <Clock aria-hidden="true" size={10} /> {session.elapsedLabel}
              </span>
            </div>
          </div>
        </div>

        <div className="imv3-subbox">
          <span className="imv3-subbox__label">{t('sessionRadarProviderHeadroom')}</span>
          {quotas.providers.length === 0 ? (
            <div className="imv3-empty-line">
              {quotas.activeLabel || t('sessionRadarNoTelemetry')}
            </div>
          ) : (
            <div className="imv3-provider-list">
              {quotas.providers.map((prov) => {
                const pct = Math.max(0, Math.min(100, Math.round(prov.remainingPct ?? 0)));
                return (
                  <div key={prov.provider} className={`imv3-prov-row hum-tone--${prov.tone}`}>
                    <div className="imv3-prov-top">
                      <span className="imv3-prov-name">{prov.label}</span>
                      <span className="hum-mono imv3-prov-pct">
                        {pct}%{prov.resetLabel ? ` · ${prov.resetLabel}` : ''}
                      </span>
                    </div>
                    <div className="imv3-prov-bar">
                      <span className="imv3-prov-fill" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </PanelShell>
  );
};
