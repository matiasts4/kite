import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  MessageSquarePlus,
  Play,
  Radio,
  RefreshCw,
  RotateCw,
  Search,
  Square,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import {
  getManagedServiceLogs,
  listServicesHub,
  startManagedService,
  stopManagedService,
  type ServiceEntryDto,
  type ServiceLogLineDto,
  type ServiceLogsDto,
  type ServiceRunner,
} from '../../../lib/ipc/servicesHub';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { InstrumentEmpty, InstrumentShell } from '../kit/InstrumentPrimitives';
import { isWindowVisiblyActive, subscribeWindowResume } from '../../app/windowVisibility';
import './services-hub-mod.css';

type StatusFilter = 'all' | 'running' | 'stopped';

const KNOWN_RUNNERS = new Set<ServiceRunner>([
  'npm',
  'pnpm',
  'yarn',
  'bun',
  'cargo',
  'make',
  'node',
  'python',
]);

function normalizeRunner(raw: string): ServiceRunner {
  return KNOWN_RUNNERS.has(raw as ServiceRunner) ? (raw as ServiceRunner) : 'npm';
}

function resolveWorkspacePath(
  gitWorktrees: ReadonlyArray<{ path: string; isMain?: boolean }>
): string | null {
  const main = gitWorktrees.find((wt) => wt.isMain) ?? gitWorktrees[0];
  if (main?.path) return main.path;
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem('kite.workspaces.v1');
    const selectedId = window.localStorage.getItem('kite.selectedWorkspaceId');
    if (raw) {
      const list = JSON.parse(raw) as Array<{ id?: string; path?: string }>;
      const match = (selectedId ? list.find((w) => w.id === selectedId) : list[0]) ?? list[0];
      if (match?.path) return match.path;
    }
  } catch (err) {
    console.warn('[services-hub] Unable to read saved workspace list:', err);
  }
  return null;
}

function formatLogTimestamp(tsMs: number): string {
  const d = new Date(tsMs);
  if (Number.isNaN(d.getTime())) return '--:--:--';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function formatUptime(startedAtMs: number | null, nowMs: number): string | null {
  if (!startedAtMs || !Number.isFinite(startedAtMs) || startedAtMs <= 0) return null;
  const elapsedSec = Math.max(0, Math.floor((nowMs - startedAtMs) / 1000));
  if (elapsedSec < 60) return `${elapsedSec}s`;
  const elapsedMin = Math.floor(elapsedSec / 60);
  if (elapsedMin < 60) return `${elapsedMin}m`;
  const hours = Math.floor(elapsedMin / 60);
  const mins = elapsedMin % 60;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

function buildErrorLogsPrompt(service: ServiceEntryDto, lines: readonly ServiceLogLineDto[]): string {
  const errorLines = lines.filter((l) => l.stream === 'stderr');
  const sample = (errorLines.length > 0 ? errorLines : lines).slice(-25);
  const logBlock =
    sample.length > 0
      ? sample.map((l) => `[${l.stream}] ${l.text}`).join('\n')
      : '(no log lines captured yet)';
  const exitSummary = service.exitCode !== null ? ` (exit code ${service.exitCode})` : '';
  return `Diagnose and fix the issue in managed service "${service.name}" (\`${service.command}\`, status: ${service.status}${exitSummary}).\n\nRecent logs:\n\`\`\`\n${logBlock}\n\`\`\``;
}

export const ServicesHubMod: React.FC<ModRendererProps> = ({
  region,
  slot,
  onAction,
  onOpenInDock,
}) => {
  const git = useModHostSlice('git');
  const session = useModHostSlice('session');
  const hostPorts = useModHostSlice('ports');
  const workspacePath = useMemo(() => resolveWorkspacePath(git.worktrees), [git.worktrees]);
  const workspaceLabel = session.workspaceName || git.workspaceName || 'Workspace';

  const [services, setServices] = useState<ServiceEntryDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [logFilter, setLogFilter] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busyIds, setBusyIds] = useState<Record<string, boolean>>({});
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [logsDto, setLogsDto] = useState<ServiceLogsDto | null>(null);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [clearedOffsets, setClearedOffsets] = useState<Record<string, number>>({});
  const [copiedLogs, setCopiedLogs] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const intentOpts = useMemo(
    () => ({
      explicitUserGesture: true,
      sourceModId: 'services-hub',
      onLegacyAction: onAction,
    }),
    [onAction]
  );

  const loadServices = useCallback(async () => {
    if (!workspacePath) {
      setServices([]);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const snapshot = await listServicesHub(workspacePath);
      const next = snapshot.services ?? [];
      setServices(next);
      setNowMs(Date.now());
      setSelectedId((current) => {
        if (current && next.some((s) => s.id === current)) return current;
        const runningFirst = next.find((s) => s.status === 'running') ?? next[0];
        return runningFirst ? runningFirst.id : null;
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to list workspace services');
    } finally {
      setLoading(false);
    }
  }, [workspacePath]);

  useEffect(() => {
    void loadServices();
  }, [loadServices]);

  const selectedService = useMemo(
    () => services.find((s) => s.id === selectedId) ?? null,
    [services, selectedId]
  );

  const loadLogs = useCallback(
    async (serviceId: string) => {
      if (!workspacePath) return;
      setLoadingLogs(true);
      try {
        const dto = await getManagedServiceLogs(workspacePath, serviceId, 300);
        setLogsDto(dto);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to load service logs');
      } finally {
        setLoadingLogs(false);
      }
    },
    [workspacePath]
  );

  useEffect(() => {
    if (!selectedId || !workspacePath) {
      setLogsDto(null);
      return;
    }
    void loadLogs(selectedId);
  }, [selectedId, workspacePath, loadLogs]);

  useEffect(() => {
    if (!selectedService || selectedService.status !== 'running' || !workspacePath) return;
    const poll = () => {
      if (!isWindowVisiblyActive()) return;
      setNowMs(Date.now());
      void loadLogs(selectedService.id);
    };
    const interval = window.setInterval(poll, 2000);
    const unsubResume = subscribeWindowResume(poll);
    return () => {
      window.clearInterval(interval);
      unsubResume();
    };
  }, [selectedService, workspacePath, loadLogs]);

  const upsertService = useCallback((updated: ServiceEntryDto) => {
    setServices((prev) => {
      const idx = prev.findIndex((s) => s.id === updated.id);
      if (idx === -1) return [...prev, updated];
      const next = [...prev];
      next[idx] = updated;
      return next;
    });
  }, []);

  const handleStart = async (service: ServiceEntryDto) => {
    if (!workspacePath) return;
    setBusyIds((prev) => ({ ...prev, [service.id]: true }));
    setErrorMsg(null);
    try {
      const updated = await startManagedService(
        workspacePath,
        service.id,
        service.name,
        service.command,
        normalizeRunner(service.runner)
      );
      upsertService(updated);
      setNowMs(Date.now());
      setSelectedId(updated.id);
      void loadLogs(updated.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : `Failed to start ${service.name}`);
    } finally {
      setBusyIds((prev) => ({ ...prev, [service.id]: false }));
    }
  };

  const handleStop = async (service: ServiceEntryDto) => {
    if (!workspacePath) return;
    setBusyIds((prev) => ({ ...prev, [service.id]: true }));
    setErrorMsg(null);
    try {
      const updated = await stopManagedService(workspacePath, service.id);
      upsertService(updated);
      if (selectedId === updated.id) {
        void loadLogs(updated.id);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : `Failed to stop ${service.name}`);
    } finally {
      setBusyIds((prev) => ({ ...prev, [service.id]: false }));
    }
  };

  const handleRestart = async (service: ServiceEntryDto) => {
    if (!workspacePath) return;
    setBusyIds((prev) => ({ ...prev, [service.id]: true }));
    setErrorMsg(null);
    try {
      if (service.status === 'running') {
        await stopManagedService(workspacePath, service.id);
      }
      const started = await startManagedService(
        workspacePath,
        service.id,
        service.name,
        service.command,
        normalizeRunner(service.runner)
      );
      upsertService(started);
      setNowMs(Date.now());
      setSelectedId(started.id);
      void loadLogs(started.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : `Failed to restart ${service.name}`);
    } finally {
      setBusyIds((prev) => ({ ...prev, [service.id]: false }));
    }
  };

  const handleStartAll = async () => {
    if (!workspacePath) return;
    const targets = services.filter((s) => s.status !== 'running');
    if (targets.length === 0) return;
    setBulkBusy(true);
    setErrorMsg(null);
    setBusyIds((prev) => {
      const next = { ...prev };
      for (const svc of targets) next[svc.id] = true;
      return next;
    });
    try {
      const results = await Promise.allSettled(
        targets.map((svc) =>
          startManagedService(
            workspacePath,
            svc.id,
            svc.name,
            svc.command,
            normalizeRunner(svc.runner)
          )
        )
      );
      const errors: string[] = [];
      let firstStartedId: string | null = null;
      results.forEach((res, idx) => {
        if (res.status === 'fulfilled') {
          upsertService(res.value);
          if (!firstStartedId) firstStartedId = res.value.id;
        } else {
          const reason =
            res.reason instanceof Error
              ? res.reason.message
              : `Failed to start ${targets[idx].name}`;
          errors.push(reason);
        }
      });
      setNowMs(Date.now());
      if (errors.length > 0) setErrorMsg(errors[0]);
      if (!selectedId && firstStartedId) setSelectedId(firstStartedId);
      if (selectedId) void loadLogs(selectedId);
    } finally {
      setBusyIds((prev) => {
        const next = { ...prev };
        for (const svc of targets) next[svc.id] = false;
        return next;
      });
      setBulkBusy(false);
    }
  };

  const handleStopAll = async () => {
    if (!workspacePath) return;
    const targets = services.filter((s) => s.status === 'running');
    if (targets.length === 0) return;
    setBulkBusy(true);
    setErrorMsg(null);
    setBusyIds((prev) => {
      const next = { ...prev };
      for (const svc of targets) next[svc.id] = true;
      return next;
    });
    try {
      const results = await Promise.allSettled(
        targets.map((svc) => stopManagedService(workspacePath, svc.id))
      );
      const errors: string[] = [];
      results.forEach((res, idx) => {
        if (res.status === 'fulfilled') {
          upsertService(res.value);
        } else {
          const reason =
            res.reason instanceof Error
              ? res.reason.message
              : `Failed to stop ${targets[idx].name}`;
          errors.push(reason);
        }
      });
      if (errors.length > 0) setErrorMsg(errors[0]);
      if (selectedId && targets.some((t) => t.id === selectedId)) {
        void loadLogs(selectedId);
      }
    } finally {
      setBusyIds((prev) => {
        const next = { ...prev };
        for (const svc of targets) next[svc.id] = false;
        return next;
      });
      setBulkBusy(false);
    }
  };

  const handleOpenPort = (port: number, customUrl?: string) => {
    const url = customUrl || `http://localhost:${port}`;
    dispatchModIntent({ type: 'url.openBrowser', url }, intentOpts);
  };

  const handleSendLogsToAgent = async (service: ServiceEntryDto) => {
    let lines: ServiceLogLineDto[] =
      logsDto && logsDto.serviceId === service.id ? logsDto.lines : [];
    if (lines.length === 0 && workspacePath) {
      try {
        const fetched = await getManagedServiceLogs(workspacePath, service.id, 100);
        lines = fetched.lines;
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : `Unable to fetch logs for ${service.name}`);
      }
    }
    dispatchModIntent(
      {
        type: 'prompt.insert',
        text: buildErrorLogsPrompt(service, lines),
      },
      intentOpts
    );
  };

  const sessionLogLines = useMemo(() => {
    if (!logsDto || !selectedService || logsDto.serviceId !== selectedService.id) return [];
    const offset = clearedOffsets[selectedService.id] ?? 0;
    const total = logsDto.totalLines;
    const startIdx = Math.max(0, offset - Math.max(0, total - logsDto.lines.length));
    return logsDto.lines.slice(startIdx);
  }, [logsDto, selectedService, clearedOffsets]);

  const normalizedLogQuery = logFilter.trim().toLowerCase();

  const visibleLogLines = useMemo(() => {
    if (!normalizedLogQuery) return sessionLogLines;
    return sessionLogLines.filter(
      (line) =>
        line.text.toLowerCase().includes(normalizedLogQuery) ||
        line.stream.toLowerCase().includes(normalizedLogQuery)
    );
  }, [sessionLogLines, normalizedLogQuery]);

  const handleCopyLogs = async () => {
    const text = visibleLogLines.map((l) => `[${l.stream}] ${l.text}`).join('\n');
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      setErrorMsg('Clipboard unavailable in this environment');
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setCopiedLogs(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopiedLogs(false), 1600);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to copy logs to clipboard');
    }
  };

  const handleClearLogView = () => {
    if (!selectedService || !logsDto) return;
    setClearedOffsets((prev) => ({
      ...prev,
      [selectedService.id]: logsDto.totalLines,
    }));
  };

  const openDockView = () => {
    if (onOpenInDock) {
      onOpenInDock();
      return;
    }
    dispatchModIntent({ type: 'mod.openDock', modId: 'services-hub' }, intentOpts);
  };

  const runningCount = useMemo(
    () => services.filter((s) => s.status === 'running').length,
    [services]
  );
  const stoppedCount = services.length - runningCount;
  const errorCount = useMemo(
    () =>
      services.filter((s) => s.status === 'error' || (s.exitCode !== null && s.exitCode !== 0))
        .length,
    [services]
  );

  const uniquePorts = useMemo(() => {
    const set = new Set<number>();
    for (const svc of services) {
      for (const p of svc.detectedPorts) set.add(p);
    }
    for (const hp of hostPorts) set.add(hp.port);
    return Array.from(set).sort((a, b) => a - b);
  }, [services, hostPorts]);

  const extraHostPorts = useMemo(() => {
    const managedPorts = new Set<number>();
    for (const svc of services) {
      for (const p of svc.detectedPorts) managedPorts.add(p);
    }
    return hostPorts.filter((hp) => !managedPorts.has(hp.port));
  }, [services, hostPorts]);

  const filteredServices = useMemo(() => {
    const list = services.filter((svc) => {
      if (filter === 'running') return svc.status === 'running';
      if (filter === 'stopped') return svc.status !== 'running';
      return true;
    });
    return [...list].sort((a, b) => {
      const ra = a.status === 'running' ? 0 : 1;
      const rb = b.status === 'running' ? 0 : 1;
      return ra - rb || a.name.localeCompare(b.name);
    });
  }, [services, filter]);

  const summaryLabel = `${runningCount} running · ${uniquePorts.length} ports`;
  const headerCountLabel =
    services.length > 0 ? `${runningCount} / ${services.length} running` : '0 running';
  const logCountLabel = normalizedLogQuery
    ? `${visibleLogLines.length} / ${sessionLogLines.length} lines`
    : `${visibleLogLines.length} lines`;

  if (region === 'status-bar') {
    return (
      <button
        type="button"
        className="sh-statusbar-chip"
        data-testid="services-hub-statusbar"
        onClick={openDockView}
        title={`Open Services & Ports (${workspaceLabel})`}
      >
        <span
          className="sh-status-dot"
          data-status={runningCount > 0 ? 'running' : errorCount > 0 ? 'error' : 'stopped'}
          aria-hidden="true"
        />
        <span>{summaryLabel}</span>
      </button>
    );
  }

  if (region === 'sidebar' || slot === 'sidebar.mod-dock') {
    return (
      <section className="sh-sidebar" data-testid="services-hub-sidebar">
        <div className="sh-sidebar__head">
          <div className="sh-sidebar__identity">
            <span className="sh-sidebar__title">
              <Activity size={14} strokeWidth={1.5} aria-hidden="true" />
              <span>Services & Ports</span>
            </span>
            <span className="sh-sidebar__summary" data-testid="services-hub-sidebar-summary">
              {summaryLabel}
            </span>
          </div>
          <button type="button" className="sh-btn" onClick={openDockView}>
            Open
          </button>
        </div>

        {filteredServices.length > 0 ? (
          <div className="sh-sidebar__list">
            {filteredServices.slice(0, 4).map((svc) => {
              const isRunning = svc.status === 'running';
              return (
                <div
                  key={svc.id}
                  className="sh-sidebar-row"
                  data-status={svc.status}
                  onClick={openDockView}
                >
                  <span className="sh-status-dot" data-status={svc.status} aria-hidden="true" />
                  <div className="sh-sidebar-row__meta">
                    <span className="sh-sidebar-row__name">{svc.name}</span>
                    <span className="sh-sidebar-row__detail">
                      {svc.detectedPorts.length > 0 ? `:${svc.detectedPorts[0]}` : svc.runner}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="sh-icon-btn"
                    aria-label={isRunning ? `Stop ${svc.name}` : `Start ${svc.name}`}
                    disabled={Boolean(busyIds[svc.id])}
                    onClick={(e) => {
                      e.stopPropagation();
                      void (isRunning ? handleStop(svc) : handleStart(svc));
                    }}
                  >
                    {isRunning ? (
                      <Square size={14} strokeWidth={1.5} aria-hidden="true" />
                    ) : (
                      <Play size={14} strokeWidth={1.5} aria-hidden="true" />
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="sh-sidebar__empty">
            {loading ? 'Scanning workspace scripts…' : 'No services detected'}
          </p>
        )}
      </section>
    );
  }

  const selectedPort = selectedService?.detectedPorts[0] ?? null;

  return (
    <InstrumentShell className="sh-shell" data-testid="services-hub-dock">
      <header className="sh-header">
        <div className="sh-header__identity">
          <h2 className="sh-header__title">Services & Ports</h2>
          <span
            className="sh-count-pill"
            data-tone={runningCount > 0 ? 'ok' : errorCount > 0 ? 'danger' : 'neutral'}
            title={workspaceLabel}
          >
            {headerCountLabel}
          </span>
        </div>
        <div className="sh-header__actions">
          <button
            type="button"
            className="sh-btn"
            data-testid="sh-start-all-btn"
            aria-label="Start all services"
            disabled={bulkBusy || stoppedCount === 0}
            onClick={() => void handleStartAll()}
          >
            <Play size={14} strokeWidth={1.5} aria-hidden="true" />
            <span className="sh-btn__label">Start all</span>
          </button>
          <button
            type="button"
            className="sh-btn"
            data-testid="sh-stop-all-btn"
            aria-label="Stop all services"
            disabled={bulkBusy || runningCount === 0}
            onClick={() => void handleStopAll()}
          >
            <Square size={14} strokeWidth={1.5} aria-hidden="true" />
            <span className="sh-btn__label">Stop all</span>
          </button>
          <button
            type="button"
            className="sh-btn"
            aria-label="Refresh services"
            disabled={loading}
            onClick={() => void loadServices()}
          >
            <RefreshCw size={14} strokeWidth={1.5} aria-hidden="true" />
            <span className="sh-btn__label">Refresh</span>
          </button>
        </div>
      </header>

      {errorMsg ? (
        <div className="sh-error-banner" role="alert" data-testid="services-hub-error">
          <AlertTriangle size={14} strokeWidth={1.5} aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      ) : null}

      <div className="sh-body">
        <aside className="sh-rail" aria-label="Managed services">
          <div className="sh-rail__toolbar">
            <div className="sh-filter-group" role="group" aria-label="Filter services">
              {(
                [
                  { id: 'all', label: 'All', count: services.length },
                  { id: 'running', label: 'Running', count: runningCount },
                  { id: 'stopped', label: 'Stopped', count: stoppedCount },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="sh-filter-btn"
                  aria-pressed={filter === item.id}
                  onClick={() => setFilter(item.id)}
                >
                  <span>{item.label}</span>
                  <span className="sh-filter-btn__count">{item.count}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="sh-rail__list">
            {filteredServices.length === 0 ? (
              <div className="sh-rail__empty">
                {loading ? 'Scanning workspace scripts…' : 'No services match current filter'}
              </div>
            ) : (
              filteredServices.map((svc) => {
                const isRunning = svc.status === 'running';
                const isSelected = selectedId === svc.id;
                const isBusy = Boolean(busyIds[svc.id]);
                const uptime = isRunning ? formatUptime(svc.startedAtMs, nowMs) : null;
                const exitTone =
                  svc.exitCode === null ? 'neutral' : svc.exitCode === 0 ? 'ok' : 'danger';

                return (
                  <div
                    key={svc.id}
                    className="sh-service-card"
                    data-selected={isSelected ? 'true' : undefined}
                    data-status={svc.status}
                  >
                    <button
                      type="button"
                      className="sh-service-card__select"
                      aria-pressed={isSelected}
                      onClick={() => setSelectedId(svc.id)}
                    >
                      <span
                        className="sh-status-dot"
                        data-status={svc.status}
                        aria-label={`Status: ${svc.status}`}
                      />
                      <span className="sh-service-card__info">
                        <span className="sh-service-card__name-row">
                          <span className="sh-service-card__name">{svc.name}</span>
                          <span className="sh-runner-tag">{svc.runner}</span>
                        </span>
                        <span className="sh-service-card__meta-row">
                          {svc.pid ? <span className="sh-meta-text">pid {svc.pid}</span> : null}
                          {uptime ? <span className="sh-meta-text">{uptime}</span> : null}
                          {svc.exitCode !== null ? (
                            <span className="sh-exit-pill" data-tone={exitTone}>
                              exit {svc.exitCode}
                            </span>
                          ) : null}
                          {!svc.pid && svc.exitCode === null && svc.detectedPorts.length === 0 ? (
                            <span className="sh-cmd-text">{svc.command}</span>
                          ) : null}
                        </span>
                      </span>
                    </button>

                    <div className="sh-service-card__ports-and-actions">
                      {svc.detectedPorts.length > 0 ? (
                        <div className="sh-port-list">
                          {svc.detectedPorts.map((port) => (
                            <button
                              key={port}
                              type="button"
                              className="sh-port-chip"
                              data-testid={`sh-port-chip-${port}`}
                              title={`Open http://localhost:${port} in Browser`}
                              onClick={() => handleOpenPort(port)}
                            >
                              <span>:{port}</span>
                            </button>
                          ))}
                        </div>
                      ) : (
                        <span />
                      )}

                      <div className="sh-service-actions">
                        {svc.detectedPorts.length > 0 ? (
                          <button
                            type="button"
                            className="sh-icon-btn"
                            aria-label={`Open ${svc.name} in browser`}
                            title={`Open http://localhost:${svc.detectedPorts[0]}`}
                            onClick={() => handleOpenPort(svc.detectedPorts[0])}
                          >
                            <ExternalLink size={14} strokeWidth={1.5} aria-hidden="true" />
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="sh-icon-btn"
                          aria-label={`Restart ${svc.name}`}
                          title="Restart"
                          disabled={isBusy}
                          onClick={() => void handleRestart(svc)}
                        >
                          <RotateCw size={14} strokeWidth={1.5} aria-hidden="true" />
                        </button>
                        {isRunning ? (
                          <button
                            type="button"
                            className="sh-icon-btn sh-icon-btn--stop"
                            aria-label={`Stop ${svc.name}`}
                            title="Stop"
                            disabled={isBusy}
                            onClick={() => void handleStop(svc)}
                          >
                            <Square size={14} strokeWidth={1.5} aria-hidden="true" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="sh-icon-btn sh-icon-btn--start"
                            aria-label={`Start ${svc.name}`}
                            title="Start"
                            disabled={isBusy}
                            onClick={() => void handleStart(svc)}
                          >
                            <Play size={14} strokeWidth={1.5} aria-hidden="true" />
                          </button>
                        )}
                        <button
                          type="button"
                          className="sh-icon-btn sh-icon-btn--agent"
                          aria-label={`Send error logs for ${svc.name} to agent`}
                          title="Send error logs to agent"
                          onClick={() => void handleSendLogsToAgent(svc)}
                        >
                          <MessageSquarePlus size={14} strokeWidth={1.5} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}

            {extraHostPorts.length > 0 ? (
              <div className="sh-external-ports">
                <div className="sh-external-ports__label">
                  <span>External ports</span>
                  <span className="sh-meta-text">{extraHostPorts.length}</span>
                </div>
                {extraHostPorts.map((hp) => (
                  <div
                    key={`${hp.host ?? 'localhost'}:${hp.port}`}
                    className="sh-external-port-row"
                  >
                    <Radio size={14} strokeWidth={1.5} className="sh-external-port-row__icon" aria-hidden="true" />
                    <div className="sh-external-port-row__info">
                      <span className="sh-external-port-row__port">:{hp.port}</span>
                      <span className="sh-meta-text">
                        {hp.label || hp.processName || hp.url}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="sh-icon-btn"
                      aria-label={`Open port ${hp.port} in browser`}
                      title={`Open ${hp.url || `http://localhost:${hp.port}`}`}
                      onClick={() => handleOpenPort(hp.port, hp.url)}
                    >
                      <ExternalLink size={14} strokeWidth={1.5} aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </aside>

        <section className="sh-log-pane" aria-label="Service logs">
          {selectedService ? (
            <>
              <div className="sh-log-header">
                <div className="sh-log-title">
                  <span className="sh-status-dot" data-status={selectedService.status} aria-hidden="true" />
                  <span className="sh-log-title__name">{selectedService.name}</span>
                  {selectedPort !== null ? (
                    <span className="sh-log-meta">· :{selectedPort}</span>
                  ) : null}
                  {selectedService.pid ? (
                    <span className="sh-log-meta">· pid {selectedService.pid}</span>
                  ) : null}
                  <span className="sh-log-count" data-testid="sh-log-count">
                    {logCountLabel}
                  </span>
                </div>

                <div className="sh-log-controls">
                  <label className="sh-log-filter">
                    <Search size={14} strokeWidth={1.5} aria-hidden="true" />
                    <input
                      type="search"
                      className="sh-log-filter__input"
                      data-testid="sh-log-filter"
                      aria-label="Filter logs"
                      placeholder="Filter logs…"
                      value={logFilter}
                      onChange={(e) => setLogFilter(e.target.value)}
                    />
                    {logFilter ? (
                      <button
                        type="button"
                        className="sh-log-filter__clear"
                        aria-label="Clear log filter"
                        onClick={() => setLogFilter('')}
                      >
                        <X size={14} strokeWidth={1.5} aria-hidden="true" />
                      </button>
                    ) : null}
                  </label>
                  <button
                    type="button"
                    className="sh-icon-btn sh-icon-btn--bordered"
                    data-testid="sh-copy-logs-btn"
                    aria-label={copiedLogs ? 'Copied logs' : 'Copy logs'}
                    title={copiedLogs ? 'Copied' : 'Copy logs'}
                    disabled={visibleLogLines.length === 0}
                    onClick={() => void handleCopyLogs()}
                  >
                    {copiedLogs ? (
                      <Check size={14} strokeWidth={1.5} aria-hidden="true" />
                    ) : (
                      <Copy size={14} strokeWidth={1.5} aria-hidden="true" />
                    )}
                  </button>
                  <button
                    type="button"
                    className="sh-icon-btn sh-icon-btn--bordered"
                    data-testid="sh-clear-logs-btn"
                    aria-label="Clear log view"
                    title="Clear view"
                    disabled={sessionLogLines.length === 0}
                    onClick={handleClearLogView}
                  >
                    <Trash2 size={14} strokeWidth={1.5} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="sh-icon-btn sh-icon-btn--bordered"
                    data-testid="sh-refresh-logs-btn"
                    aria-label="Refresh logs"
                    title="Refresh logs"
                    disabled={loadingLogs}
                    onClick={() => void loadLogs(selectedService.id)}
                  >
                    <RefreshCw size={14} strokeWidth={1.5} aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="sh-log-stream" data-testid="sh-log-stream" role="log">
                {visibleLogLines.length === 0 ? (
                  <InstrumentEmpty
                    icon={<Terminal size={14} strokeWidth={1.5} />}
                    title={normalizedLogQuery ? 'No matching log lines' : 'No log output yet'}
                    hint={
                      normalizedLogQuery
                        ? 'Try a different keyword or clear the filter to show all captured lines.'
                        : 'Start the service or click refresh to stream stdout and stderr.'
                    }
                    action={
                      normalizedLogQuery ? (
                        <button
                          type="button"
                          className="sh-btn"
                          onClick={() => setLogFilter('')}
                        >
                          Clear filter
                        </button>
                      ) : undefined
                    }
                  />
                ) : (
                  visibleLogLines.map((line, idx) => (
                    <div
                      key={`${line.tsMs}-${idx}`}
                      className="sh-log-line"
                      data-stream={line.stream}
                    >
                      <span className="sh-log-ts">{formatLogTimestamp(line.tsMs)}</span>
                      <span className="sh-log-text">{line.text}</span>
                    </div>
                  ))
                )}
              </div>
            </>
          ) : (
            <InstrumentEmpty
              icon={<Activity size={14} strokeWidth={1.5} />}
              title="Select a service"
              hint="Choose a workspace script or process to inspect live logs, ports, and exit codes."
            />
          )}
        </section>
      </div>
    </InstrumentShell>
  );
};

export default ServicesHubMod;
