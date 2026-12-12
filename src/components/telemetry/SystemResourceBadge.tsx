import React, { useState, useEffect, useRef, useCallback, Suspense, lazy } from 'react';
import { CpuChipIcon } from '@canto-ui/icons';
import {
  type SystemMetricsSnapshot,
  type SystemMetricsHistoryPoint,
  fetchSystemMetricsSnapshot,
  formatBytes,
  getPressureColors,
  readSystemMetricsPreferences,
  SYSTEM_METRICS_PREFS_EVENT,
} from '../../lib/systemMetrics';
import { usePresence } from '../../motion/usePresence';
import { useMessages } from '../../lib/i18n';
import { rightDockChromeMessages } from '../../lib/i18n/messages/rightDockChrome';
import './telemetry-popover.css';

const SystemResourcePopover = lazy(() =>
  import('./SystemResourcePopover').then((m) => ({ default: m.SystemResourcePopover }))
);

export interface SystemResourceBadgeProps {
  className?: string;
}

const MAX_HISTORY_POINTS = 24;
const IDLE_POLL_FLOOR_MS = 10000;

export const SystemResourceBadge: React.FC<SystemResourceBadgeProps> = ({ className = '' }) => {
  const { t } = useMessages(rightDockChromeMessages);
  const [snapshot, setSnapshot] = useState<SystemMetricsSnapshot | null>(null);
  const [history, setHistory] = useState<SystemMetricsHistoryPoint[]>([]);
  const [prefs, setPrefs] = useState(() => readSystemMetricsPreferences());
  const [isOpen, setIsOpen] = useState(false);
  const popoverPresence = usePresence(isOpen);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const mountedRef = useRef<boolean>(true);
  const inFlightRef = useRef<boolean>(false);
  const visibilityTimerRef = useRef<number | null>(null);

  const pollMetrics = useCallback(async (manual = false) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    if (manual && mountedRef.current) setIsRefreshing(true);
    try {
      const data = await fetchSystemMetricsSnapshot();
      if (!mountedRef.current) return;
      setSnapshot(data);
      setHistory((prev) => {
        const point: SystemMetricsHistoryPoint = {
          timestampMs: data.timestampMs,
          appRamMb: Math.round(data.memory.appTotalBytes / (1024 * 1024)),
          sysRamPct: data.memory.systemUsagePercent,
          appCpuPct: data.cpu.appUsagePercent,
          sysCpuPct: data.cpu.systemUsagePercent,
        };
        const next = [...prev, point];
        return next.length > MAX_HISTORY_POINTS ? next.slice(next.length - MAX_HISTORY_POINTS) : next;
      });
    } finally {
      inFlightRef.current = false;
      if (manual && mountedRef.current) setIsRefreshing(false);
    }
  }, []);

  // Defer initial poll so startup frames render instantly without process table scanning (0ms in tests)
  useEffect(() => {
    mountedRef.current = true;
    const isTest =
      typeof globalThis !== 'undefined' &&
      (globalThis as { process?: { env?: { NODE_ENV?: string } } }).process?.env?.NODE_ENV === 'test';
    const initialDelay = isTest ? 0 : 2500;
    const initialTimer = window.setTimeout(() => {
      if (mountedRef.current) {
        void pollMetrics(false);
      }
    }, initialDelay);

    return () => {
      mountedRef.current = false;
      window.clearTimeout(initialTimer);
    };
  }, [pollMetrics]);

  // Calm closed-popover polling (>=10s) vs full preference rate while popover is open
  const effectiveIntervalMs = isOpen
    ? prefs.refreshIntervalMs
    : Math.max(prefs.refreshIntervalMs, IDLE_POLL_FLOOR_MS);

  useEffect(() => {
    const intervalId = window.setInterval(() => {
      if (
        mountedRef.current &&
        (typeof document === 'undefined' || document.visibilityState !== 'hidden')
      ) {
        void pollMetrics(false);
      }
    }, effectiveIntervalMs);

    const handleVisibility = () => {
      if (visibilityTimerRef.current !== null) {
        window.clearTimeout(visibilityTimerRef.current);
        visibilityTimerRef.current = null;
      }
      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'visible' &&
        mountedRef.current
      ) {
        visibilityTimerRef.current = window.setTimeout(() => {
          visibilityTimerRef.current = null;
          if (mountedRef.current && document.visibilityState === 'visible') {
            void pollMetrics(false);
          }
        }, 2000);
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }

    return () => {
      window.clearInterval(intervalId);
      if (visibilityTimerRef.current !== null) {
        window.clearTimeout(visibilityTimerRef.current);
        visibilityTimerRef.current = null;
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
    };
  }, [effectiveIntervalMs, pollMetrics]);

  // Listen to preference updates from popover
  useEffect(() => {
    const handler = (e: any) => {
      if (e?.detail) {
        setPrefs(e.detail);
      }
    };
    window.addEventListener(SYSTEM_METRICS_PREFS_EVENT, handler);
    return () => window.removeEventListener(SYSTEM_METRICS_PREFS_EVENT, handler);
  }, []);

  const handleToggle = () => {
    if (!isOpen && buttonRef.current) {
      setAnchorRect(buttonRef.current.getBoundingClientRect());
    }
    setIsOpen((prev) => !prev);
  };

  const appRamFormatted = snapshot ? formatBytes(snapshot.memory.appTotalBytes) : '-- MB';
  const pressure = snapshot?.memory.pressure ?? 'normal';
  const pressureTheme = getPressureColors(pressure);
  const sysPct = snapshot?.memory.systemUsagePercent ?? 0;
  const isElevatedPressure = pressure === 'critical' || pressure === 'high';

  // Mini ring math (13x13 svg)
  const ringSize = 13;
  const ringStroke = 2;
  const radius = (ringSize - ringStroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const clampedPct = Math.max(6, Math.min(100, sysPct));
  const dashOffset = circumference - (clampedPct / 100) * circumference;

  const tooltipText = snapshot
    ? t('telemetryBadgeTooltip', {
        appRam: appRamFormatted,
        coreRam: formatBytes(snapshot.memory.appCoreBytes),
        termRam: formatBytes(snapshot.memory.appTerminalsBytes),
        sharePct: snapshot.memory.appShareOfSystemPercent,
        status: pressureTheme.label,
        cpuPct: snapshot.cpu.appUsagePercent.toFixed(1),
        freeDisk: formatBytes(snapshot.disk.availableBytes, 0),
      })
    : t('telemetryBadgeLoading');

  const badgeVars = {
    '--sr-pressure-color': pressureTheme.color,
    '--sr-pressure-stroke': pressureTheme.stroke,
  } as React.CSSProperties;

  return (
    <div className={`system-resource-container ${className}`.trim()}>
      <button
        ref={buttonRef}
        type="button"
        data-testid="system-resource-badge"
        onClick={handleToggle}
        title={tooltipText}
        aria-label={tooltipText}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        className="system-resource-badge"
        style={badgeVars}
      >
        <span
          aria-hidden="true"
          data-slot="resource-status-dot"
          data-pressure={pressure}
          className="system-resource-badge__status-dot"
        />

        <CpuChipIcon
          size={14}
          primaryColor={pressureTheme.color}
          secondaryColor={pressureTheme.color}
          className={`system-resource-badge__icon${isRefreshing ? ' system-resource-badge__icon--refreshing' : ''}`}
        />

        {/* Micro Progress Ring */}
        <svg
          width={ringSize}
          height={ringSize}
          className="system-resource-badge__ring"
          aria-hidden="true"
        >
          <circle
            cx={ringSize / 2}
            cy={ringSize / 2}
            r={radius}
            stroke="color-mix(in srgb, var(--text-secondary) 26%, transparent)"
            strokeWidth={ringStroke}
            fill="transparent"
          />
          <circle
            cx={ringSize / 2}
            cy={ringSize / 2}
            r={radius}
            stroke={pressureTheme.color}
            strokeWidth={ringStroke}
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            strokeLinecap="round"
            fill="transparent"
            className="system-resource-badge__ring-arc"
          />
        </svg>

        {/* Label & Primary RAM Metric */}
        <span className="system-resource-badge__label">RAM</span>

        <span
          data-testid="system-resource-ram-value"
          className={`system-resource-badge__ram${isElevatedPressure ? ' system-resource-badge__ram--elevated' : ''}`}
        >
          {prefs.badgeMode === 'ram_percent' && snapshot
            ? `${snapshot.memory.systemUsagePercent}%`
            : appRamFormatted}
        </span>

        {/* Optional CPU readout when badgeMode === 'ram_and_cpu' */}
        {prefs.badgeMode === 'ram_and_cpu' && snapshot && (
          <span className="system-resource-badge__cpu">
            <span>CPU</span>
            <strong>{snapshot.cpu.appUsagePercent.toFixed(1)}%</strong>
          </span>
        )}
      </button>

      {popoverPresence.mounted && snapshot && (
        <Suspense fallback={null}>
          <SystemResourcePopover
            snapshot={snapshot}
            history={history}
            prefs={prefs}
            isRefreshing={isRefreshing}
            onRefresh={() => void pollMetrics(true)}
            onClose={() => setIsOpen(false)}
            anchorRect={anchorRect}
            phase={popoverPresence.phase}
          />
        </Suspense>
      )}
    </div>
  );
};
