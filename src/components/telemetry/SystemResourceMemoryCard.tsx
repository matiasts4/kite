import React from 'react';
import {
  type SystemMetricsSnapshot,
  formatBytes,
} from '../../lib/systemMetrics';
import { CircularGauge, Sparkline } from './TelemetryGauges';
import {
  ArrowRightIcon,
  InfoCircleIcon,
} from '../titlebar/TopbarPopoverIcons';
import { useMessages } from '../../lib/i18n';
import { rightDockChromeMessages } from '../../lib/i18n/messages/rightDockChrome';

export interface MemoryBreakdownItem {
  id: string;
  label: string;
  memoryBytes: number;
  processCount: number;
  pctOfApp: number;
  tone: string;
}

export interface SystemResourceMemoryCardProps {
  variant: 'overview' | 'memory';
  snapshot: SystemMetricsSnapshot;
  breakdownItems: MemoryBreakdownItem[];
  activeSegmentId?: string | null;
  onToggleSegment?: (id: string) => void;
  onInspectProcesses?: () => void;
  pressureColor?: string;
  appRamHistory?: number[];
  sampleCount?: number;
}

export const SystemResourceMemoryCard: React.FC<SystemResourceMemoryCardProps> = React.memo(({
  variant,
  snapshot,
  breakdownItems,
  activeSegmentId = null,
  onToggleSegment,
  onInspectProcesses,
  pressureColor = 'var(--accent)',
  appRamHistory = [],
  sampleCount = 0,
}) => {
  const { t } = useMessages(rightDockChromeMessages);
  const nonZeroSegments = breakdownItems.filter((group) => group.memoryBytes > 0);
  const processTotal = snapshot.runtime.processes?.length || snapshot.runtime.processCount;

  const specSheet = (
    <div className="tm-spec-sheet">
      <div className="tm-spec-row">
        <span className="tm-spec-label">{t('hostPhysicalRamColon')}</span>
        <span className="tm-spec-val">
          {formatBytes(snapshot.memory.systemUsedBytes)} /{' '}
          {formatBytes(snapshot.memory.systemTotalBytes)} ({snapshot.memory.systemUsagePercent}%)
        </span>
      </div>

      {snapshot.memory.jsHeapUsedBytes != null && (
        <div className="tm-spec-row">
          <span className="tm-spec-label">{t('jsHeapMemoryColon')}</span>
          <span className="tm-spec-val">
            {formatBytes(snapshot.memory.jsHeapUsedBytes)}
            {snapshot.memory.jsHeapLimitBytes
              ? ` / ${formatBytes(snapshot.memory.jsHeapLimitBytes, 0)}`
              : ''}
          </span>
        </div>
      )}
    </div>
  );

  if (variant === 'overview') {
    return (
      <div className="tm-hero-card tm-mem-card">
        <div className="tm-mem-card__head">
          <span className="tm-hero-kicker">{t('memoryAttribution')}</span>
          <div className="tm-mem-card__ratio">
            <strong>{formatBytes(snapshot.memory.appTotalBytes)}</strong>
            <span className="tm-mem-card__cap">
              / {formatBytes(snapshot.memory.systemTotalBytes, 0)}
            </span>
          </div>
        </div>

        {nonZeroSegments.length > 0 && (
          <div className="tm-alloc-bar tm-alloc-bar--thin" aria-hidden="true">
            {nonZeroSegments.map((group) => (
              <div
                key={group.id}
                data-dimmed={
                  activeSegmentId && activeSegmentId !== group.id ? 'true' : undefined
                }
                data-highlighted={activeSegmentId === group.id ? 'true' : undefined}
                className={`tm-alloc-seg tm-alloc-seg--${group.tone}`}
                style={{ width: `${Math.max(4, group.pctOfApp)}%` }}
              />
            ))}
          </div>
        )}

        <div className="tm-segments-legend tm-segments-legend--row">
          {breakdownItems.map((group) => {
            const isSelected = activeSegmentId === group.id;
            return (
              <button
                key={group.id}
                type="button"
                aria-pressed={isSelected}
                data-slot="resource-segment-chip"
                data-active={isSelected ? 'true' : undefined}
                className="tm-segment-chip tm-segment-chip--stacked"
                title={`${group.label}: ${formatBytes(group.memoryBytes)} (${group.pctOfApp}%)`}
                onClick={() => onToggleSegment?.(group.id)}
              >
                <span className="tm-segment-chip__head">
                  <span className={`tm-dot tm-dot--${group.tone}`} aria-hidden="true" />
                  <span className="tm-segment-chip__label">{group.label}</span>
                </span>
                <strong className="tm-segment-chip__val">
                  {formatBytes(group.memoryBytes)}
                </strong>
              </button>
            );
          })}
        </div>

        {onInspectProcesses && (
          <button
            type="button"
            className="tm-nav-row"
            onClick={onInspectProcesses}
          >
            <span>{t('viewSubprocessBreakdown', { count: processTotal })}</span>
            <span className="tm-nav-row__cta">
              <ArrowRightIcon size={12} />
            </span>
          </button>
        )}

        {specSheet}
      </div>
    );
  }

  return (
    <div className="tm-hero-card tm-mem-card">
      <div className="tm-hero-top">
        <div className="tm-hero-left">
          <CircularGauge
            percentage={snapshot.memory.systemUsagePercent}
            color={pressureColor}
            label={`${Math.round(snapshot.memory.systemUsagePercent)}%`}
          />
          <div>
            <div className="tm-hero-kicker">{t('appTotalRam')}</div>
            <div className="tm-mem-card__hero-ratio">
              <span className="tm-hero-value">
                {formatBytes(snapshot.memory.appTotalBytes)}
              </span>
              <span className="tm-mem-card__cap">
                / {formatBytes(snapshot.memory.systemTotalBytes, 0)}
              </span>
            </div>
            <div className="tm-hero-sub">
              {t('pctOfSystemRam', {
                pct: snapshot.memory.appShareOfSystemPercent,
                total: formatBytes(snapshot.memory.systemTotalBytes, 0),
              })}
              {snapshot.memory.appPrivateBytes != null && (
                <span className="tm-hero-sub--accent">
                  · {formatBytes(snapshot.memory.appPrivateBytes)} {t('privShort')}
                </span>
              )}
            </div>
            <div className="tm-hero-sub">
              {t('uiPlusCoreColon')} <strong>{formatBytes(snapshot.memory.appCoreBytes)}</strong>
              {' · '}
              {t('agentsColon')}{' '}
              <strong>
                {formatBytes(
                  snapshot.memory.appAgentsBytes ?? snapshot.memory.appTerminalsBytes
                )}
              </strong>
              {snapshot.memory.appMcpsBytes != null && snapshot.memory.appMcpsBytes > 0 && (
                <>
                  {' · '}
                  MCPs:{' '}
                  <strong className="tm-hero-sub--violet">
                    {formatBytes(snapshot.memory.appMcpsBytes)}
                  </strong>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="tm-hero-spark">
          <Sparkline
            values={appRamHistory}
            color={pressureColor}
            width={108}
            height={32}
          />
          <span className="tm-hero-spark__caption">
            {t('liveTrendSamples', { count: sampleCount })}
          </span>
        </div>
      </div>

      <div className="tm-callout">
        <InfoCircleIcon size={13} />
        <div>
          <strong>{t('whyDoesUsageVary')}</strong> <em>{t('memoryExplainPrivateLabel')}</em>{' '}
          {t('memoryExplainPart1')} <em>{t('memoryExplainWorkingSetLabel')}</em>{' '}
          {t('memoryExplainPart2')}
        </div>
      </div>

      <div className="tm-alloc-section">
        {nonZeroSegments.length > 0 && (
          <div className="tm-alloc-bar tm-alloc-bar--thin" aria-hidden="true">
            {nonZeroSegments.map((group) => (
              <div
                key={group.id}
                className={`tm-alloc-seg tm-alloc-seg--${group.tone}`}
                style={{ width: `${Math.max(4, group.pctOfApp)}%` }}
              />
            ))}
          </div>
        )}

        <div className="tm-breakdown-list">
          {breakdownItems.map((group) => (
            <div key={group.id} className="tm-breakdown-row">
              <div className="tm-breakdown-left">
                <span className={`tm-dot tm-dot--${group.tone}`} aria-hidden="true" />
                <span className="tm-breakdown-label">{group.label}</span>
                <span className="tm-breakdown-count">
                  {t('procCountParens', { count: group.processCount })}
                </span>
              </div>
              <div className="tm-breakdown-value">
                {formatBytes(group.memoryBytes)}{' '}
                <span className="tm-breakdown-pct">({group.pctOfApp}%)</span>
              </div>
            </div>
          ))}
        </div>

        {specSheet}
      </div>
    </div>
  );
});
