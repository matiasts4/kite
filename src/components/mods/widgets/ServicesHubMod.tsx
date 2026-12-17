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
  Square,
  Terminal,
  Trash2,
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
import {
  InstrumentEmpty,
  InstrumentHeader,
  InstrumentRow,
  InstrumentSection,
  InstrumentShell,
  InstrumentTelemetryStrip,
  type InstrumentTone,
} from '../kit/InstrumentPrimitives';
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
  try {
    const raw = localStorage.getItem('kite.workspaces.v1');
    const selectedId = localStorage.getItem('kite.selectedWorkspaceId');
    if (raw) {
      const list = JSON.parse(raw) as Array<{ id?: string; path?: string }>;
      const match = (selectedId ? list.find((w) => w.id === selectedId) : list[0]) ?? list[0];
      if (match?.path) return match.path;
    }
  } catch {
    // Ignore storage errors in restricted environments.
  }
  return null;
}

function statusToTone(status: string): InstrumentTone {
  if (status === 'running') return 'ok';
  if (status === 'error') return 'danger';
  if (status === 'exited') return 'warn';
  return 'neutral';
}

function formatLogTimestamp(tsMs: number): string {
  const d = new Date(tsMs);
  if (Number.isNaN(d.getTime())) return '--:--:--';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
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
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busyIds, setBusyIds] = useState<Record<string, boolean>>({});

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
    const interval = window.setInterval(() => {
      void loadLogs(selectedService.id);
    }, 2000);
    return () => window.clearInterval(interval);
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
      setSelectedId(started.id);
      void loadLogs(started.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : `Failed to restart ${service.name}`);
    } finally {
      setBusyIds((prev) => ({ ...prev, [service.id]: false }));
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
      } catch {
        // Proceed with service metadata even if log tail fetch fails.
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

  const visibleLogLines = useMemo(() => {
    if (!logsDto || !selectedService || logsDto.serviceId !== selectedService.id) return [];
    const offset = clearedOffsets[selectedService.id] ?? 0;
    const total = logsDto.totalLines;
    const startIdx = Math.max(0, offset - Math.max(0, total - logsDto.lines.length));
    return logsDto.lines.slice(startIdx);
  }, [logsDto, selectedService, clearedOffsets]);

  const handleCopyLogs = async () => {
    const text = visibleLogLines.map((l) => `[${l.stream}] ${l.text}`).join('\n');
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      }
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
    setCopiedLogs(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => setCopiedLogs(false), 1600);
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
  const errorCount = useMemo(
    () => services.filter((s) => s.status === 'error' || (s.exitCode !== null && s.exitCode !== 0)).length,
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

  if (region === 'status-bar') {
    return (
      <button
        type="button"
        className="sh-statusbar-chip"
        data-testid="services-hub-statusbar"
        onClick={openDockView}
        title="Open Services & Process Hub"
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
          <span className="sh-sidebar__title">
            <Activity size={13} aria-hidden="true" />
            <span>Services Hub</span>
          </span>
          <button type="button" className="sh-btn" onClick={openDockView}>
            Open
          </button>
        </div>
        <span className="sh-sidebar__summary" data-testid="services-hub-sidebar-summary">
          {summaryLabel}
        </span>
        {filteredServices.slice(0, 3).map((svc) => {
          const isRunning = svc.status === 'running';
          return (
            <InstrumentRow
              key={svc.id}
              leading={<span className="sh-status-dot" data-status={svc.status} />}
              primary={svc.name}
              secondary={svc.detectedPorts.length > 0 ? `:${svc.detectedPorts[0]}` : svc.runner}
              actions={
                <button
                  type="button"
                  className="sh-btn sh-btn--icon"
                  aria-label={isRunning ? `Stop ${svc.name}` : `Start ${svc.name}`}
                  disabled={Boolean(busyIds[svc.id])}
                  onClick={(e) => {
                    e.stopPropagation();
                    void (isRunning ? handleStop(svc) : handleStart(svc));
                  }}
                >
                  {isRunning ? <Square size={10} /> : <Play size={10} />}
                </button>
              }
              onClick={openDockView}
            />
          );
        })}
      </section>
    );
  }

  return (
    <InstrumentShell className="sh-shell" data-testid="services-hub-dock">
      <InstrumentHeader
        icon={<Activity size={14} />}
        title="Services & Process Hub"
        subtitle={workspaceLabel}
        badge={summaryLabel}
        tone={runningCount > 0 ? 'ok' : errorCount > 0 ? 'danger' : 'neutral'}
        actions={
          <>
            <div className="sh-filter-group" role="group" aria-label="Filter services">
              {(['all', 'running', 'stopped'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  className="sh-filter-btn"
                  aria-pressed={filter === f}
                  onClick={() => setFilter(f)}
                >
                  {f === 'all' ? 'All' : f === 'running' ? 'Running' : 'Stopped'}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="sh-btn sh-btn--icon"
              aria-label="Refresh services"
              disabled={loading}
              onClick={() => void loadServices()}
            >
              <RefreshCw size={12} aria-hidden="true" />
            </button>
          </>
        }
      />

      <InstrumentTelemetryStrip
        ariaLabel="Services hub telemetry"
        items={[
          { id: 'running', label: 'Running', value: runningCount, tone: runningCount > 0 ? 'ok' : 'neutral' },
          { id: 'ports', label: 'Ports', value: uniquePorts.length, tone: uniquePorts.length > 0 ? 'accent' : 'neutral' },
          { id: 'errors', label: 'Errors', value: errorCount, tone: errorCount > 0 ? 'danger' : 'neutral' },
          { id: 'total', label: 'Services', value: services.length, tone: 'neutral' },
        ]}
      />

      {errorMsg ? (
        <div className="sh-error-banner" role="alert" data-testid="services-hub-error">
          <AlertTriangle size={13} aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      ) : null}

      <div className="sh-split">
        <aside className="sh-process-pane" aria-label="Managed services">
          <InstrumentSection title={`Processes (${filteredServices.length})`} divider>
            {filteredServices.length === 0 ? (
              <span className="instrument-row__secondary">
                {loading ? 'Scanning workspace scripts…' : 'No services match current filter'}
              </span>
            ) : (
              filteredServices.map((svc) => {
                const isRunning = svc.status === 'running';
                const isBusy = Boolean(busyIds[svc.id]);
                const exitTone =
                  svc.exitCode === null ? 'neutral' : svc.exitCode === 0 ? 'ok' : 'danger';
                return (
                  <InstrumentRow
                    key={svc.id}
                    selected={selectedId === svc.id}
                    tone={statusToTone(svc.status)}
                    leading={
                      <span
                        className="sh-status-dot"
                        data-status={svc.status}
                        aria-label={`Status: ${svc.status}`}
                      />
                    }
                    primary={
                      <span className="sh-primary-line">
                        <span>{svc.name}</span>
                        <span className="sh-runner-badge">{svc.runner}</span>
                        {svc.exitCode !== null ? (
                          <span className="sh-exit-pill" data-tone={exitTone}>
                            exit {svc.exitCode}
                          </span>
                        ) : null}
                      </span>
                    }
                    secondary={
                      <span className="sh-secondary-line">
                        <span className="sh-cmd-text">{svc.command}</span>
                        {svc.detectedPorts.map((port) => (
                          <button
                            key={port}
                            type="button"
                            className="sh-port-chip"
                            data-testid={`sh-port-chip-${port}`}
                            title={`Open http://localhost:${port} in Browser`}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenPort(port);
                            }}
                          >
                            <span>:{port}</span>
                            <ExternalLink size={9} aria-hidden="true" />
                          </button>
                        ))}
                      </span>
                    }
                    actions={
                      <>
                        {isRunning ? (
                          <button
                            type="button"
                            className="sh-btn sh-btn--icon sh-btn--danger"
                            aria-label={`Stop ${svc.name}`}
                            title="Stop"
                            disabled={isBusy}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleStop(svc);
                            }}
                          >
                            <Square size={11} aria-hidden="true" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="sh-btn sh-btn--icon sh-btn--ok"
                            aria-label={`Start ${svc.name}`}
                            title="Start"
                            disabled={isBusy}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleStart(svc);
                            }}
                          >
                            <Play size={11} aria-hidden="true" />
                          </button>
                        )}
                        <button
                          type="button"
                          className="sh-btn sh-btn--icon"
                          aria-label={`Restart ${svc.name}`}
                          title="Restart"
                          disabled={isBusy}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleRestart(svc);
                          }}
                        >
                          <RotateCw size={11} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="sh-btn sh-btn--icon sh-btn--accent"
                          aria-label={`Send error logs for ${svc.name} to agent`}
                          title="Send error logs to agent"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleSendLogsToAgent(svc);
                          }}
                        >
                          <MessageSquarePlus size={11} aria-hidden="true" />
                        </button>
                      </>
                    }
                    onClick={() => setSelectedId(svc.id)}
                  />
                );
              })
            )}
          </InstrumentSection>

          {extraHostPorts.length > 0 ? (
            <InstrumentSection title={`External Ports (${extraHostPorts.length})`} divider={false}>
              {extraHostPorts.map((hp) => (
                <InstrumentRow
                  key={`${hp.host ?? 'localhost'}:${hp.port}`}
                  leading={<Radio size={12} aria-hidden="true" />}
                  primary={`:${hp.port}`}
                  secondary={hp.label || hp.processName || hp.url}
                  actions={
                    <button
                      type="button"
                      className="sh-btn sh-btn--ok"
                      onClick={() => handleOpenPort(hp.port, hp.url)}
                    >
                      <ExternalLink size={11} aria-hidden="true" />
                      <span>Open</span>
                    </button>
                  }
                />
              ))}
            </InstrumentSection>
          ) : null}
        </aside>

        <div className="sh-log-pane">
          {selectedService ? (
            <>
              <div className="sh-log-header">
                <div className="sh-log-title">
                  <span className="sh-status-dot" data-status={selectedService.status} />
                  <span>{selectedService.name}</span>
                  <span className="sh-runner-badge">{selectedService.runner}</span>
                  <span className="sh-log-meta" data-testid="sh-log-count">
                    {visibleLogLines.length} lines
                  </span>
                  {selectedService.pid ? (
                    <span className="sh-log-meta">PID {selectedService.pid}</span>
                  ) : null}
                </div>
                <div className="sh-log-actions">
                  <button
                    type="button"
                    className="sh-btn"
                    data-testid="sh-copy-logs-btn"
                    disabled={visibleLogLines.length === 0}
                    onClick={() => void handleCopyLogs()}
                  >
                    {copiedLogs ? <Check size={11} /> : <Copy size={11} />}
                    <span>{copiedLogs ? 'Copied' : 'Copy'}</span>
                  </button>
                  <button
                    type="button"
                    className="sh-btn"
                    data-testid="sh-clear-logs-btn"
                    disabled={visibleLogLines.length === 0}
                    onClick={handleClearLogView}
                  >
                    <Trash2 size={11} />
                    <span>Clear view</span>
                  </button>
                  <button
                    type="button"
                    className="sh-btn"
                    data-testid="sh-refresh-logs-btn"
                    disabled={loadingLogs}
                    onClick={() => void loadLogs(selectedService.id)}
                  >
                    <RefreshCw size={11} />
                    <span>Refresh logs</span>
                  </button>
                </div>
              </div>

              <div className="sh-log-stream" data-testid="sh-log-stream" role="log">
                {visibleLogLines.length === 0 ? (
                  <InstrumentEmpty
                    icon={<Terminal size={16} />}
                    title="No log output yet"
                    hint="Start the service or click Refresh logs to stream stdout and stderr."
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
              icon={<Activity size={16} />}
              title="Select a service"
              hint="Choose a workspace script or process on the left to inspect live logs, ports, and exit codes."
            />
          )}
        </div>
      </div>
    </InstrumentShell>
  );
};

export default ServicesHubMod;
