import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  type SystemMetricsSnapshot,
  type SystemMetricsHistoryPoint,
  type SystemMetricsPreferences,
  type BadgeMetricDisplayMode,
  formatBytes,
  formatUptime,
  getPressureColors,
  saveSystemMetricsPreferences,
} from '../../lib/systemMetrics';
import { MOTION_EXIT_MS } from '../../motion/contract';
import { surfaceMotion } from '../../motion/standard/surfaces';
import { CircularGauge, Sparkline } from './TelemetryGauges';
import { MemoryProcessTab } from './tabs/MemoryProcessTab';
import { OverviewTab } from './tabs/OverviewTab';
import { CpuTab } from './tabs/CpuTab';
import { DiskTab } from './tabs/DiskTab';
import { ContextTab } from './tabs/ContextTab';
import {
  loadContextMonitor,
  refreshContextMonitor,
  resetContextMonitorStats,
  type ContextMonitorState,
} from '../../lib/contextMonitor';
import { getRuntimeTransportMetrics, type RuntimeTransportMetrics } from '../../lib/ipc/chat';
import { CpuChipIcon } from '@canto-ui/icons';
import {
  ArrowRightIcon,
  CloseIcon,
  InfoCircleIcon,
  RefreshIcon,
} from '../titlebar/TopbarPopoverIcons';
import '../titlebar/topbar-popovers.css';
import './telemetry-popover.css';
import { useMessages } from '../../lib/i18n';
import { rightDockChromeMessages } from '../../lib/i18n/messages/rightDockChrome';
import { useBrowserOverlayOcclusion } from '../../lib/browserOcclusion';

export interface SystemResourcePopoverProps {
  snapshot: SystemMetricsSnapshot;
  history: SystemMetricsHistoryPoint[];
  prefs: SystemMetricsPreferences;
  isRefreshing: boolean;
  onRefresh: () => void;
  onClose: () => void;
  anchorRect?: DOMRect | null;
  phase?: 'in' | 'out';
}

type ResourceTab = 'overview' | 'memory' | 'cpu' | 'disk' | 'context';

function getBreakdownTone(groupId: string): string {
  if (groupId === 'mcps') return 'mcps';
  if (groupId === 'agents') return 'agents';
  if (groupId === 'terminals') return 'terminals';
  if (groupId === 'webview') return 'webview';
  return 'core';
}

export const SystemResourcePopover: React.FC<SystemResourcePopoverProps> = ({
  snapshot,
  history,
  prefs,
  isRefreshing,
  onRefresh,
  onClose,
  anchorRect,
  phase = 'in',
}) => {
  const { locale, t } = useMessages(rightDockChromeMessages);
  const popoverRef = useRef<HTMLDivElement>(null);
  useBrowserOverlayOcclusion(true, 'resource-monitor', {
    elementRef: popoverRef,
    radius: 14,
  });
  const [activeTab, setActiveTab] = useState<ResourceTab>('overview');
  const [activeSegmentId, setActiveSegmentId] = useState<string | null>(null);
  const [uiFps, setUiFps] = useState<number>(60);
  const [procCategoryFilter, setProcCategoryFilter] = useState<'all' | 'agents' | 'mcp' | 'terminals' | 'webview' | 'core' | 'build'>('all');
  const [procSearchQuery, setProcSearchQuery] = useState<string>('');
  const hasWorkspaces = Boolean(snapshot?.runtime.workspaces && snapshot.runtime.workspaces.length > 0);
  const [procViewMode, setProcViewMode] = useState<'projects' | 'terminals' | 'flat'>(hasWorkspaces ? 'projects' : 'flat');
  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({});
  const [contextState, setContextState] = useState<ContextMonitorState | { status: 'loading' }>({
    status: 'loading',
  });
  const [contextUpdatedAt, setContextUpdatedAt] = useState<number | null>(null);
  const [transportMetrics, setTransportMetrics] = useState<RuntimeTransportMetrics | null>(null);

  const fetchSharedContext = useCallback(async () => {
    try {
      const res = await loadContextMonitor();
      setContextState(res);
      setContextUpdatedAt(Date.now());
      return res;
    } catch (err) {
      console.warn('[SystemResourcePopover] Failed to load context monitor:', err);
      return { status: 'offline' as const, message: 'Context engine has no recorded activity yet.' };
    }
  }, []);

  const handleRefreshContext = useCallback(async () => {
    try {
      const res = await refreshContextMonitor();
      setContextState(res);
      setContextUpdatedAt(Date.now());
      return res;
    } catch (err) {
      console.warn('[SystemResourcePopover] Failed to refresh context monitor:', err);
      return { status: 'offline' as const, message: 'Context engine has no recorded activity yet.' };
    }
  }, []);

  const handleResetContext = useCallback(async () => {
    try {
      const ok = await resetContextMonitorStats();
      if (ok) {
        await fetchSharedContext();
      }
      return ok;
    } catch (err) {
      console.warn('[SystemResourcePopover] Failed to reset context monitor:', err);
      return false;
    }
  }, [fetchSharedContext]);

  useEffect(() => {
    let active = true;
    const runFetch = () => {
      void loadContextMonitor()
        .then((res) => {
          if (active) {
            setContextState(res);
            setContextUpdatedAt(Date.now());
          }
        })
        .catch((err) => {
          console.warn('[SystemResourcePopover] Failed to load context monitor:', err);
        });
    };

    runFetch();
    const onLiveUpdate = () => {
      if (active) runFetch();
    };
    window.addEventListener('kite:context-monitor-updated', onLiveUpdate);

    const fallbackMs = prefs.refreshIntervalMs;
    const timer =
      fallbackMs > 0
        ? window.setInterval(() => {
            if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
              runFetch();
            }
          }, fallbackMs)
        : null;

    return () => {
      active = false;
      window.removeEventListener('kite:context-monitor-updated', onLiveUpdate);
      if (timer !== null) {
        window.clearInterval(timer);
      }
    };
  }, [prefs.refreshIntervalMs]);

  const contextSummary = useMemo(() => {
    if (contextState.status !== 'online') return null;
    return {
      tokensSaved: contextState.view.lifetime.tokensSaved,
      savingsPercent: contextState.view.lifetime.savingsPercent,
      requests: contextState.view.lifetime.requests,
      wastedTurn0Tokens: contextState.view.audit.wastedTokens,
    };
  }, [contextState]);

  const fetchTransportMetrics = useCallback(async () => {
    try {
      const metrics = await getRuntimeTransportMetrics();
      return metrics ?? null;
    } catch (err) {
      console.warn('[SystemResourcePopover] Failed to load runtime transport metrics:', err);
      return null;
    }
  }, []);

  useEffect(() => {
    if (activeTab !== 'overview' || phase !== 'in') {
      return;
    }
    let active = true;
    const run = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      void fetchTransportMetrics().then((metrics) => {
        if (active) {
          setTransportMetrics(metrics);
        }
      });
    };

    run();
    const timer =
      prefs.refreshIntervalMs > 0 ? window.setInterval(run, prefs.refreshIntervalMs) : null;
    return () => {
      active = false;
      if (timer !== null) {
        window.clearInterval(timer);
      }
    };
  }, [activeTab, fetchTransportMetrics, phase, prefs.refreshIntervalMs, snapshot]);

  const handleManualRefresh = useCallback(() => {
    onRefresh();
    if (activeTab === 'overview' && phase === 'in') {
      void fetchTransportMetrics().then((metrics) => {
        setTransportMetrics(metrics);
      });
    }
  }, [activeTab, fetchTransportMetrics, onRefresh, phase]);

  // Measure live UI frame rate only while open, visible, and on tabs that render the FPS readout
  useEffect(() => {
    if (phase !== 'in' || (activeTab !== 'overview' && activeTab !== 'cpu')) {
      return;
    }
    let frameCount = 0;
    let lastTime = performance.now();
    let rafId = 0;
    let running = false;

    const stopLoop = () => {
      if (running) {
        window.cancelAnimationFrame(rafId);
        running = false;
      }
    };

    const tick = (now: number) => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        running = false;
        return;
      }
      frameCount += 1;
      const elapsed = now - lastTime;
      if (elapsed >= 600) {
        const currentFps = Math.min(144, Math.max(1, Math.round((frameCount * 1000) / elapsed)));
        setUiFps((prev) => (prev === currentFps ? prev : currentFps));
        frameCount = 0;
        lastTime = now;
      }
      rafId = window.requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (running) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      frameCount = 0;
      lastTime = performance.now();
      running = true;
      rafId = window.requestAnimationFrame(tick);
    };

    const handleVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        stopLoop();
      } else {
        startLoop();
      }
    };

    startLoop();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }
    return () => {
      stopLoop();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
    };
  }, [activeTab, phase]);

  // Position anchored to the TitleBar pill
  const [position, setPosition] = useState<{ top: number; right: number }>({ top: 44, right: 80 });

  useEffect(() => {
    if (anchorRect) {
      const top = Math.round(anchorRect.bottom + 6);
      const right = Math.max(12, Math.round(window.innerWidth - anchorRect.right));
      setPosition({ top, right });
    }
  }, [anchorRect]);

  // Close on click outside or Escape
  useEffect(() => {
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (popoverRef.current && !popoverRef.current.contains(target)) {
        if (!target.closest('.system-resource-badge')) {
          onClose();
        }
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose]);

  const pressureTheme = useMemo(
    () => getPressureColors(snapshot.memory.pressure),
    [snapshot.memory.pressure]
  );
  const appRamHistory = useMemo(() => history.map((h) => h.appRamMb), [history]);
  const sysRamHistory = useMemo(() => history.map((h) => h.sysRamPct), [history]);
  const appCpuHistory = useMemo(() => history.map((h) => h.appCpuPct), [history]);
  const sysCpuHistory = useMemo(() => history.map((h) => h.sysCpuPct), [history]);
  const memPeak = useMemo(
    () => Math.round(Math.max(...sysRamHistory, snapshot.memory.systemUsagePercent)),
    [sysRamHistory, snapshot.memory.systemUsagePercent]
  );
  const cpuPeak = useMemo(
    () => Math.round(Math.max(...sysCpuHistory, snapshot.cpu.systemUsagePercent)),
    [sysCpuHistory, snapshot.cpu.systemUsagePercent]
  );

  const cpuColor =
    snapshot.cpu.systemUsagePercent > 80
      ? 'var(--status-failed)'
      : snapshot.cpu.systemUsagePercent > 50
        ? 'var(--warning-text)'
        : 'var(--accent)';

  const diskColor =
    snapshot.disk.usagePercent > 90
      ? 'var(--status-failed)'
      : snapshot.disk.usagePercent > 75
        ? 'var(--warning-text)'
        : 'var(--tm-violet)';

  const intervals: Array<2000 | 3000 | 5000 | 10000> = [2000, 3000, 5000, 10000];
  const badgeModes: Array<{ id: BadgeMetricDisplayMode; label: string }> = [
    { id: 'ram_only', label: t('badgeModeRamOnly') },
    { id: 'ram_and_cpu', label: t('badgeModeRamAndCpu') },
    { id: 'ram_percent', label: t('badgeModeSystemPct') },
  ];

  const breakdownItems = snapshot.runtime.breakdown.map((group) => {
    const pctOfApp =
      snapshot.memory.appTotalBytes > 0
        ? Math.round((group.memoryBytes / snapshot.memory.appTotalBytes) * 100)
        : 0;
    return {
      ...group,
      pctOfApp,
      tone: getBreakdownTone(group.id),
    };
  });

  const popoverNode = (
    <motion.div
      {...surfaceMotion('popover', { exitMs: MOTION_EXIT_MS })}
      ref={popoverRef}
      role="dialog"
      aria-label={t('telemetryDialogAria')}
      className="tp-popover tp-popover--opaque system-resource-popover"
      style={{
        top: `${position.top}px`,
        right: `${position.right}px`,
        background: 'var(--menu-plate, var(--pane))',
        backdropFilter: 'none',
        WebkitBackdropFilter: 'none',
        contain: 'layout style paint',
      }}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Top Header */}
      <div className="tp-popover__header">
        <div className="tp-popover__identity">
          <div
            className="tm-emblem"
            style={{
              backgroundColor: pressureTheme.tint,
              borderColor: pressureTheme.stroke,
              color: pressureTheme.color,
            }}
            aria-hidden="true"
          >
            <CpuChipIcon
              size={15}
              primaryColor={pressureTheme.color}
              secondaryColor={pressureTheme.color}
            />
          </div>
          <div className="tp-popover__title-group">
            <div className="tp-popover__title-row">
              <h3 className="tp-popover__title">{t('resourceMonitorTitle')}</h3>
              <span
                className="tm-pressure-pill"
                style={{
                  backgroundColor: pressureTheme.tint,
                  color: pressureTheme.color,
                  borderColor: pressureTheme.stroke,
                }}
              >
                <span className="tm-pressure-pill__dot" aria-hidden="true" />
                {pressureTheme.label}
              </span>
            </div>
            <div className="tp-popover__subtitle">
              {t('telemetryHeaderMeta', {
                pid: snapshot.pid,
                uptime: formatUptime(snapshot.uptimeSeconds),
                latency: snapshot.ipcLatencyMs,
              })}
            </div>
          </div>
        </div>

        {/* Refresh & Close Controls */}
        <div className="tp-popover__actions">
          <button
            type="button"
            className="tp-icon-btn"
            onClick={handleManualRefresh}
            title={t('refreshMetricsNow')}
            aria-label={t('refreshMetricsNow')}
          >
            <RefreshIcon size={13} className={isRefreshing ? 'tp-spin' : undefined} />
          </button>

          <button
            type="button"
            className="tp-icon-btn"
            onClick={onClose}
            title={t('close')}
            aria-label={t('closeResourceMonitor')}
          >
            <CloseIcon size={14} />
          </button>
        </div>
      </div>

      {/* Category Switcher Tabs */}
      <div className="tm-tabs-wrap">
        <div
          role="tablist"
          aria-label={t('resourceCategoriesAria')}
          className="tp-segmented tm-tabs"
        >
          {(
            [
              { id: 'overview', label: t('tabOverview') },
              { id: 'memory', label: t('tabRam') },
              { id: 'cpu', label: t('tabCpu') },
              { id: 'disk', label: t('tabDisk') },
              { id: 'context', label: t('tabContext') },
            ] as const
          ).map((tab) => {
            const isSelected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                onClick={() => setActiveTab(tab.id)}
                className="tp-segmented__item"
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Content Area — compositor-isolated single scroll viewport */}
      <div
        className="system-resource-popover__scroll scroll-quiet"
        style={{
          transform: 'translateZ(0)',
          willChange: 'scroll-position',
          contain: 'content',
          overscrollBehavior: 'contain',
        }}
      >
        {/* OVERVIEW CIRCULAR GAUGES + INTERACTIVE MEMORY ALLOCATION */}
        {activeTab === 'overview' && (
          <>
            <div className="tm-gauges-grid">
              <button
                type="button"
                className="tm-gauge-card"
                onClick={() => setActiveTab('memory')}
              >
                <CircularGauge
                  percentage={snapshot.memory.systemUsagePercent}
                  size={62}
                  strokeWidth={5}
                  color={pressureTheme.color}
                  label={`${Math.round(snapshot.memory.systemUsagePercent)}%`}
                  caption={t('tabRam')}
                />
                <div className="tm-gauge-card__meta">
                  <span className="tm-hero-kicker">{t('appTotalRam')}</span>
                  <span className="tm-gauge-card__value">
                    {formatBytes(snapshot.memory.appTotalBytes)}
                  </span>
                  <span className="tm-gauge-card__sub">
                    {t('pctOfSystemRam', {
                      pct: snapshot.memory.appShareOfSystemPercent,
                      total: formatBytes(snapshot.memory.systemTotalBytes, 0),
                    })}
                  </span>
                  <div className="tm-trend-stats" data-slot="resource-trend-stats">
                    <span>
                      {locale === 'es' ? 'Ahora' : 'Now'}{' '}
                      <strong>{Math.round(snapshot.memory.systemUsagePercent)}%</strong>
                    </span>
                    <span>
                      {locale === 'es' ? 'Pico' : 'Peak'} <strong>{memPeak}%</strong>
                    </span>
                  </div>
                  <Sparkline
                    values={appRamHistory}
                    color={pressureTheme.color}
                    width={156}
                    height={28}
                    label="Memory utilization trend"
                  />
                </div>
              </button>

              <button
                type="button"
                className="tm-gauge-card"
                onClick={() => setActiveTab('cpu')}
              >
                <CircularGauge
                  percentage={snapshot.cpu.systemUsagePercent}
                  size={62}
                  strokeWidth={5}
                  color={cpuColor}
                  label={`${Math.round(snapshot.cpu.systemUsagePercent)}%`}
                  caption={t('tabCpu')}
                />
                <div className="tm-gauge-card__meta">
                  <span className="tm-hero-kicker">{t('processorCpuTitle')}</span>
                  <span className="tm-gauge-card__value">
                    {snapshot.cpu.appUsagePercent.toFixed(1)}%
                  </span>
                  <span className="tm-gauge-card__sub">
                    {t('appSystemCpuSub', { pct: snapshot.cpu.systemUsagePercent.toFixed(1) })}
                  </span>
                  <div className="tm-trend-stats" data-slot="resource-trend-stats">
                    <span>
                      {locale === 'es' ? 'Ahora' : 'Now'}{' '}
                      <strong>{Math.round(snapshot.cpu.systemUsagePercent)}%</strong>
                    </span>
                    <span>
                      {locale === 'es' ? 'Pico' : 'Peak'} <strong>{cpuPeak}%</strong>
                    </span>
                  </div>
                  <Sparkline
                    values={appCpuHistory}
                    maxVal={100}
                    color={cpuColor}
                    width={156}
                    height={28}
                    label="CPU utilization trend"
                  />
                </div>
              </button>
            </div>

            <div className="tm-hero-card tm-segments-card">
              <div className="tm-alloc-section tm-alloc-section--flush">
                {breakdownItems.some((group) => group.memoryBytes > 0) && (
                  <div className="tm-alloc-bar" aria-hidden="true">
                    {breakdownItems
                      .filter((group) => group.memoryBytes > 0)
                      .map((group) => (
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

                <div className="tm-segments-legend">
                  {breakdownItems.map((group) => {
                    const isSelected = activeSegmentId === group.id;
                    return (
                      <button
                        key={group.id}
                        type="button"
                        aria-pressed={isSelected}
                        data-slot="resource-segment-chip"
                        data-active={isSelected ? 'true' : undefined}
                        className="tm-segment-chip"
                        onClick={() =>
                          setActiveSegmentId((prev) => (prev === group.id ? null : group.id))
                        }
                      >
                        <span className={`tm-dot tm-dot--${group.tone}`} aria-hidden="true" />
                        <span className="tm-segment-chip__label">{group.label}</span>
                        <strong className="tm-segment-chip__val">
                          {formatBytes(group.memoryBytes)}{' '}
                          <span className="tm-breakdown-pct">({group.pctOfApp}%)</span>
                        </strong>
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  className="tm-nav-row"
                  onClick={() => setActiveTab('memory')}
                >
                  <span>
                    {t('viewSubprocessBreakdown', {
                      count: snapshot.runtime.processes?.length || snapshot.runtime.processCount,
                    })}
                  </span>
                  <span className="tm-nav-row__cta">
                    <ArrowRightIcon size={12} />
                  </span>
                </button>

                <div className="tm-spec-sheet">
                  <div className="tm-spec-row">
                    <span className="tm-spec-label">{t('hostPhysicalRamColon')}</span>
                    <span className="tm-spec-val">
                      {formatBytes(snapshot.memory.systemUsedBytes)} /{' '}
                      {formatBytes(snapshot.memory.systemTotalBytes)} (
                      {snapshot.memory.systemUsagePercent}%)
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
              </div>
            </div>
          </>
        )}

        {/* HERO CARD: App Total RAM (Visible in Memory tab) */}
        {activeTab === 'memory' && (
          <div className="tm-hero-card">
            <div className="tm-hero-top">
              <div className="tm-hero-left">
                <CircularGauge
                  percentage={snapshot.memory.systemUsagePercent}
                  color={pressureTheme.color}
                  label={`${Math.round(snapshot.memory.systemUsagePercent)}%`}
                />
                <div>
                  <div className="tm-hero-kicker">{t('appTotalRam')}</div>
                  <div className="tm-hero-value">
                    {formatBytes(snapshot.memory.appTotalBytes)}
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
                  color={pressureTheme.color}
                  width={114}
                  height={34}
                />
                <span className="tm-hero-spark__caption">
                  {t('liveTrendSamples', { count: history.length })}
                </span>
              </div>
            </div>

            {/* Explanatory note in Memory Tab */}
            <div className="tm-callout">
              <InfoCircleIcon size={13} />
              <div>
                <strong>{t('whyDoesUsageVary')}</strong> <em>{t('memoryExplainPrivateLabel')}</em>{' '}
                {t('memoryExplainPart1')} <em>{t('memoryExplainWorkingSetLabel')}</em>{' '}
                {t('memoryExplainPart2')}
              </div>
            </div>

            {/* Unified Segmented Memory Allocation Bar & Legend */}
            <div className="tm-alloc-section">
              {breakdownItems.some((group) => group.memoryBytes > 0) && (
                <div className="tm-alloc-bar" aria-hidden="true">
                  {breakdownItems
                    .filter((group) => group.memoryBytes > 0)
                    .map((group) => (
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

              {/* System Host RAM & JS Heap Spec Sheet */}
              <div className="tm-spec-sheet">
                <div className="tm-spec-row">
                  <span className="tm-spec-label">{t('hostPhysicalRamColon')}</span>
                  <span className="tm-spec-val">
                    {formatBytes(snapshot.memory.systemUsedBytes)} /{' '}
                    {formatBytes(snapshot.memory.systemTotalBytes)} (
                    {snapshot.memory.systemUsagePercent}%)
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
            </div>
          </div>
        )}

        {/* DETAILED PROCESS BREAKDOWN (Exclusively in Memory Tab) */}
        {activeTab === 'memory' && (
          <MemoryProcessTab
            snapshot={snapshot}
            onRefresh={handleManualRefresh}
            procCategoryFilter={procCategoryFilter}
            setProcCategoryFilter={setProcCategoryFilter}
            procSearchQuery={procSearchQuery}
            setProcSearchQuery={setProcSearchQuery}
            procViewMode={procViewMode}
            setProcViewMode={setProcViewMode}
            expandedSections={expandedSections}
            setExpandedSections={setExpandedSections}
          />
        )}

        {/* OVERVIEW DISK GAUGE, RUNTIME KPI TILES & HEALTH CARDS */}
        {activeTab === 'overview' && (
          <OverviewTab
            snapshot={snapshot}
            diskColor={diskColor}
            uiFps={uiFps}
            contextSummary={contextSummary}
            transportMetrics={transportMetrics}
            onSelectTab={setActiveTab}
          />
        )}

        {/* DETAILED CPU TAB */}
        {activeTab === 'cpu' && (
          <CpuTab
            snapshot={snapshot}
            sysCpuHistory={sysCpuHistory}
            cpuColor={cpuColor}
            uiFps={uiFps}
          />
        )}

        {/* DETAILED DISK TAB */}
        {activeTab === 'disk' && (
          <DiskTab
            snapshot={snapshot}
            diskColor={diskColor}
          />
        )}

        {/* CONTEXT ENGINE TELEMETRY TAB */}
        {activeTab === 'context' && (
          <ContextTab
            externalState={contextState}
            lastUpdatedAt={contextUpdatedAt}
            onRefresh={handleRefreshContext}
            onReset={handleResetContext}
            intervalMs={prefs.refreshIntervalMs}
          />
        )}
      </div>

      {/* Footer Controls: Update Frequency & Badge Display Mode */}
      <div className="tm-footer">
        <div className="tm-footer__row">
          <span className="tm-footer__label">{t('topBarDisplayColon')}</span>
          <div className="tm-footer-seg">
            {badgeModes.map((m) => {
              const active = prefs.badgeMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  className={`tm-footer-seg__btn${active ? ' tm-footer-seg__btn--active' : ''}`}
                  onClick={() => saveSystemMetricsPreferences({ badgeMode: m.id })}
                >
                  {m.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="tm-footer__row">
          <span className="tm-footer__label">{t('refreshIntervalColon')}</span>
          <div className="tm-footer-seg">
            {intervals.map((ms) => {
              const active = prefs.refreshIntervalMs === ms;
              return (
                <button
                  key={ms}
                  type="button"
                  className={`tm-footer-seg__btn${active ? ' tm-footer-seg__btn--active' : ''}`}
                  onClick={() => saveSystemMetricsPreferences({ refreshIntervalMs: ms })}
                >
                  {ms / 1000}s
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </motion.div>
  );

  return createPortal(
    <AnimatePresence>{phase === 'in' && popoverNode}</AnimatePresence>,
    document.body
  );
};
