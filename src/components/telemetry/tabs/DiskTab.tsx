import React from 'react';
import {
  type SystemMetricsSnapshot,
  formatBytes,
} from '../../../lib/systemMetrics';
import { CircularGauge } from '../TelemetryGauges';
import { useMessages } from '../../../lib/i18n';
import { rightDockChromeMessages } from '../../../lib/i18n/messages/rightDockChrome';

export interface DiskTabProps {
  snapshot: SystemMetricsSnapshot;
  diskColor: string;
}

function getDiskHealth(usagePercent: number): {
  label: string;
  tone: 'healthy' | 'moderate' | 'high' | 'critical';
} {
  if (usagePercent >= 90) return { label: 'Critical', tone: 'critical' };
  if (usagePercent >= 75) return { label: 'High', tone: 'high' };
  if (usagePercent >= 55) return { label: 'Moderate', tone: 'moderate' };
  return { label: 'Healthy', tone: 'healthy' };
}

export const DiskTab: React.FC<DiskTabProps> = React.memo(({
  snapshot,
  diskColor,
}) => {
  const { t } = useMessages(rightDockChromeMessages);
  const { mountPoint, totalBytes, usedBytes, availableBytes, usagePercent, appCacheBytes } =
    snapshot.disk;
  const health = getDiskHealth(usagePercent);
  const freePercent = Math.max(0, 100 - usagePercent);
  const cachePctOfUsed =
    usedBytes > 0 ? ((appCacheBytes / usedBytes) * 100).toFixed(2) : '0.00';
  const cachePctOfTotal =
    totalBytes > 0 ? ((appCacheBytes / totalBytes) * 100).toFixed(2) : '0.00';
  const workspaceCount = snapshot.runtime.workspaces?.length ?? 0;

  const moderateLimit = totalBytes * 0.75;
  const criticalLimit = totalBytes * 0.9;
  const thresholdGuidance =
    totalBytes <= 0
      ? 'Volume capacity telemetry unavailable.'
      : usedBytes < moderateLimit
        ? `Headroom: ${formatBytes(moderateLimit - usedBytes, 1)} before 75% high · ${formatBytes(criticalLimit - usedBytes, 1)} before 90% critical.`
        : usedBytes < criticalLimit
          ? `Above 75% high threshold · ${formatBytes(criticalLimit - usedBytes, 1)} remaining before 90% critical.`
          : `Critical threshold (>=90%) reached · ${formatBytes(availableBytes, 1)} free remaining.`;

  return (
    <>
      <div className="tm-hero-card">
        <div className="tm-hero-top">
          <div className="tm-hero-left">
            <CircularGauge
              percentage={usagePercent}
              size={58}
              strokeWidth={4.5}
              color={diskColor}
              label={`${Math.round(usagePercent)}%`}
              caption={t('tabDisk')}
            />
            <div>
              <div className="tm-hero-label-row" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <div className="tm-hero-kicker">
                  {t('localStorageMount', { mount: mountPoint })}
                </div>
                <span
                  className={`tm-status-pill tm-status-pill--${health.tone}`}
                  data-testid="disk-health-badge"
                >
                  {health.label}
                </span>
              </div>
              <div className="tm-hero-value">
                {t('availableAmount', { val: formatBytes(availableBytes, 1) })}
              </div>
              <div className="tm-hero-sub">
                {t('usedOfTotal', {
                  used: formatBytes(usedBytes, 1),
                  total: formatBytes(totalBytes, 1),
                })}
              </div>
            </div>
          </div>
        </div>

        <div className="tp-meter tp-meter--md">
          <div
            className="tp-meter__fill"
            style={{
              width: `${Math.max(2, Math.min(100, usagePercent))}%`,
              backgroundColor: diskColor,
            }}
          />
        </div>

        <div className="tm-meter-markers" data-testid="disk-meter-markers">
          <span>
            Used {usagePercent.toFixed(1)}% ({formatBytes(usedBytes, 1)})
          </span>
          <span>
            Free {freePercent.toFixed(1)}% ({formatBytes(availableBytes, 1)})
          </span>
        </div>
      </div>

      <div className="tm-kpi-tiles" data-testid="disk-kpi-tiles">
        <div className="tm-kpi-tile">
          <span className="tm-kpi-tile__label">Used Space</span>
          <strong className="tm-kpi-tile__val">{formatBytes(usedBytes, 1)}</strong>
        </div>
        <div className="tm-kpi-tile">
          <span className="tm-kpi-tile__label">Available</span>
          <strong className="tm-kpi-tile__val tm-diag-cell__val--success">
            {formatBytes(availableBytes, 1)}
          </strong>
        </div>
        <div className="tm-kpi-tile">
          <span className="tm-kpi-tile__label">Total Capacity</span>
          <strong className="tm-kpi-tile__val">{formatBytes(totalBytes, 1)}</strong>
        </div>
        <div className="tm-kpi-tile">
          <span className="tm-kpi-tile__label">App Cache &amp; Scrollback</span>
          <strong className="tm-kpi-tile__val tm-diag-cell__val--violet">
            {formatBytes(appCacheBytes)} ({cachePctOfUsed}%)
          </strong>
        </div>
      </div>

      <div className="tm-spec-sheet">
        <div className="tm-spec-row">
          <span className="tm-spec-label">{t('workspaceDriveColon')}</span>
          <span className="tm-spec-val">{mountPoint}</span>
        </div>
        <div className="tm-spec-row">
          <span className="tm-spec-label">Usage / Free Ratio</span>
          <span className="tm-spec-val">
            {usagePercent.toFixed(1)}% used · {freePercent.toFixed(1)}% free
          </span>
        </div>
        <div className="tm-spec-row">
          <span className="tm-spec-label">{t('databasePtyScrollbackColon')}</span>
          <span className="tm-spec-val">{formatBytes(appCacheBytes)}</span>
        </div>
        <div className="tm-spec-row">
          <span className="tm-spec-label">App Cache Share of Total</span>
          <span className="tm-spec-val">{cachePctOfTotal}%</span>
        </div>
        <div className="tm-spec-row">
          <span className="tm-spec-label">Active Workspaces &amp; PTYs</span>
          <span className="tm-spec-val">
            {workspaceCount} workspaces · {snapshot.runtime.activeTerminals} PTYs
          </span>
        </div>
      </div>

      <div className="tm-callout" data-testid="disk-threshold-guidance">
        <span>{thresholdGuidance}</span>
      </div>
    </>
  );
});
