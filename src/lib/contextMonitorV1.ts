export interface ContextV1DaemonView {
  online: boolean;
  pid: number | null;
  version: string | null;
  uptimeSecs: number;
  requestsServed: number;
  watchedRoots: number;
  cachedFiles: number;
  endpoint: string;
}

export interface ContextV1StorageView {
  splitActive: boolean;
  ctxDbBytes: number;
  memoryDbBytes: number;
}

export interface ContextV1GraphView {
  reposLoaded: number;
  snapshotsOnDisk: number;
  filesIndexed: number;
  symbolsIndexed: number;
  edgesIndexed: number;
  diskBytes: number;
  ramBytes: number;
  incrementalUpdates: number;
  epistemicTrackedSymbols: number;
  epistemicSessions: number;
}

export interface ContextV1SpeculativeView {
  hermeticHits: number;
  hermeticMisses: number;
  hermeticShadowHits: number;
  hermeticHitRatePct: number;
  hermeticPersistedEntries: number;
  shadowEnabled: boolean;
  shadowScheduled: number;
  shadowCompleted: number;
  shadowCacheWrites: number;
  shadowDiagnosticsDelivered: number;
  singleflightExecutions: number;
  singleflightCoalesced: number;
  singleflightWaitMsSaved: number;
}

export interface ContextV1KvPlaneView {
  swarmCohorts: number;
  swarmTurn1Hits: number;
  swarmTurn1Misses: number;
  swarmAvgTurn1HitPct: number;
  freeRideFolds: number;
  totalFolds: number;
  compRepayTokens: number;
  ttlRepayTokens: number;
  wireProxyLoopbackReady: boolean;
  wireProxyProviders: number;
}

export interface ContextV1EngineView {
  daemon: ContextV1DaemonView;
  storage: ContextV1StorageView;
  graph: ContextV1GraphView;
  speculative: ContextV1SpeculativeView;
  kvPlane: ContextV1KvPlaneView;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function num(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function bool(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

export function formatBytesCompact(bytes: number): string {
  const safe = Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  if (safe >= 1024 * 1024 * 1024) return `${(safe / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  if (safe >= 1024 * 1024) return `${(safe / (1024 * 1024)).toFixed(1)} MB`;
  if (safe >= 1024) return `${(safe / 1024).toFixed(0)} KB`;
  return `${Math.round(safe)} B`;
}

export function formatUptimeCompact(secs: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(secs) ? secs : 0));
  if (safe < 60) return `${safe}s`;
  const mins = Math.floor(safe / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
}

export function parseContextV1Engine(raw: unknown): ContextV1EngineView | undefined {
  const root = asRecord(raw);
  if (!root) return undefined;

  const daemonRaw = asRecord(root.daemon);
  const storageRaw = asRecord(root.storage);
  const graphRaw = asRecord(root.graph);
  const specRaw = asRecord(root.speculative);
  const kvRaw = asRecord(root.kvPlane ?? root.kv_plane);

  const pidNum = daemonRaw?.pid != null ? num(daemonRaw.pid, -1) : -1;

  return {
    daemon: {
      online: bool(daemonRaw?.online),
      pid: pidNum > 0 ? Math.floor(pidNum) : null,
      version: text(daemonRaw?.version),
      uptimeSecs: num(daemonRaw?.uptimeSecs ?? daemonRaw?.uptime_secs),
      requestsServed: num(daemonRaw?.requestsServed ?? daemonRaw?.requests_served),
      watchedRoots: num(daemonRaw?.watchedRoots ?? daemonRaw?.watched_roots),
      cachedFiles: num(daemonRaw?.cachedFiles ?? daemonRaw?.cached_files),
      endpoint: text(daemonRaw?.endpoint) ?? '',
    },
    storage: {
      splitActive: bool(storageRaw?.splitActive ?? storageRaw?.split_active),
      ctxDbBytes: num(storageRaw?.ctxDbBytes ?? storageRaw?.ctx_db_bytes),
      memoryDbBytes: num(storageRaw?.memoryDbBytes ?? storageRaw?.memory_db_bytes),
    },
    graph: {
      reposLoaded: num(graphRaw?.reposLoaded ?? graphRaw?.repos_loaded),
      snapshotsOnDisk: num(graphRaw?.snapshotsOnDisk ?? graphRaw?.snapshots_on_disk),
      filesIndexed: num(graphRaw?.filesIndexed ?? graphRaw?.files_indexed),
      symbolsIndexed: num(graphRaw?.symbolsIndexed ?? graphRaw?.symbols_indexed),
      edgesIndexed: num(graphRaw?.edgesIndexed ?? graphRaw?.edges_indexed),
      diskBytes: num(graphRaw?.diskBytes ?? graphRaw?.disk_bytes),
      ramBytes: num(graphRaw?.ramBytes ?? graphRaw?.ram_bytes),
      incrementalUpdates: num(graphRaw?.incrementalUpdates ?? graphRaw?.incremental_updates),
      epistemicTrackedSymbols: num(
        graphRaw?.epistemicTrackedSymbols ?? graphRaw?.epistemic_tracked_symbols
      ),
      epistemicSessions: num(graphRaw?.epistemicSessions ?? graphRaw?.epistemic_sessions),
    },
    speculative: {
      hermeticHits: num(specRaw?.hermeticHits ?? specRaw?.hermetic_hits),
      hermeticMisses: num(specRaw?.hermeticMisses ?? specRaw?.hermetic_misses),
      hermeticShadowHits: num(specRaw?.hermeticShadowHits ?? specRaw?.hermetic_shadow_hits),
      hermeticHitRatePct: num(specRaw?.hermeticHitRatePct ?? specRaw?.hermetic_hit_rate_pct),
      hermeticPersistedEntries: num(
        specRaw?.hermeticPersistedEntries ?? specRaw?.hermetic_persisted_entries
      ),
      shadowEnabled: bool(specRaw?.shadowEnabled ?? specRaw?.shadow_enabled),
      shadowScheduled: num(specRaw?.shadowScheduled ?? specRaw?.shadow_scheduled),
      shadowCompleted: num(specRaw?.shadowCompleted ?? specRaw?.shadow_completed),
      shadowCacheWrites: num(specRaw?.shadowCacheWrites ?? specRaw?.shadow_cache_writes),
      shadowDiagnosticsDelivered: num(
        specRaw?.shadowDiagnosticsDelivered ?? specRaw?.shadow_diagnostics_delivered
      ),
      singleflightExecutions: num(
        specRaw?.singleflightExecutions ?? specRaw?.singleflight_executions
      ),
      singleflightCoalesced: num(
        specRaw?.singleflightCoalesced ?? specRaw?.singleflight_coalesced
      ),
      singleflightWaitMsSaved: num(
        specRaw?.singleflightWaitMsSaved ?? specRaw?.singleflight_wait_ms_saved
      ),
    },
    kvPlane: {
      swarmCohorts: num(kvRaw?.swarmCohorts ?? kvRaw?.swarm_cohorts),
      swarmTurn1Hits: num(kvRaw?.swarmTurn1Hits ?? kvRaw?.swarm_turn1_hits),
      swarmTurn1Misses: num(kvRaw?.swarmTurn1Misses ?? kvRaw?.swarm_turn1_misses),
      swarmAvgTurn1HitPct: num(kvRaw?.swarmAvgTurn1HitPct ?? kvRaw?.swarm_avg_turn1_hit_pct),
      freeRideFolds: num(kvRaw?.freeRideFolds ?? kvRaw?.free_ride_folds),
      totalFolds: num(kvRaw?.totalFolds ?? kvRaw?.total_folds),
      compRepayTokens: num(kvRaw?.compRepayTokens ?? kvRaw?.comp_repay_tokens),
      ttlRepayTokens: num(kvRaw?.ttlRepayTokens ?? kvRaw?.ttl_repay_tokens),
      wireProxyLoopbackReady: bool(
        kvRaw?.wireProxyLoopbackReady ?? kvRaw?.wire_proxy_loopback_ready
      ),
      wireProxyProviders: num(kvRaw?.wireProxyProviders ?? kvRaw?.wire_proxy_providers),
    },
  };
}
