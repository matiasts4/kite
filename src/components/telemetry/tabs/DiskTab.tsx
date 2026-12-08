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

export const DiskTab: React.FC<DiskTabProps> = React.memo(({
  snapshot,
  diskColor,
}) => {
  const { t } = useMessages(rightDockChromeMessages);
  return (
    <div className="tm-hero-card">
      <div className="tm-hero-left">
        <CircularGauge
          percentage={snapshot.disk.usagePercent}
          color={diskColor}
          label={`${Math.round(snapshot.disk.usagePercent)}%`}
        />
        <div>
          <div className="tm-hero-kicker">
            {t('localStorageMount', { mount: snapshot.disk.mountPoint })}
          </div>
          <div className="tm-hero-value">
            {t('availableAmount', { val: formatBytes(snapshot.disk.availableBytes, 1) })}
          </div>
          <div className="tm-hero-sub">
            {t('usedOfTotal', {
              used: formatBytes(snapshot.disk.usedBytes, 1),
              total: formatBytes(snapshot.disk.totalBytes, 1),
            })}
          </div>
        </div>
      </div>

      <div className="tp-meter tp-meter--md">
        <div
          className="tp-meter__fill"
          style={{
            width: `${Math.max(2, Math.min(100, snapshot.disk.usagePercent))}%`,
            backgroundColor: diskColor,
          }}
        />
      </div>

      <div className="tm-spec-sheet">
        <div className="tm-spec-row">
          <span className="tm-spec-label">{t('workspaceDriveColon')}</span>
          <span className="tm-spec-val">{snapshot.disk.mountPoint}</span>
        </div>
        <div className="tm-spec-row">
          <span className="tm-spec-label">{t('databasePtyScrollbackColon')}</span>
          <span className="tm-spec-val">{formatBytes(snapshot.disk.appCacheBytes)}</span>
        </div>
      </div>
    </div>
  );
});
