import { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import * as ipc from '../../../lib/ipc';
import { isTauriEnvironment } from '../../../lib/ipc';
import type {
  BrowserAgentStepEntry,
  BrowserConsoleEntry,
  BrowserInspectorTab,
  BrowserNetworkEntry,
} from './BrowserInspectorDrawer';
import type { BrowserDownloadItem } from './BrowserToolbarMenus';

const MAX_AGENT_STEPS_PER_SURFACE = 50;
const MAX_DOWNLOAD_ITEMS = 30;
const DIAGNOSTICS_POLL_INTERVAL_MS = 2000;

interface FindInPageResponse {
  ok?: boolean;
  activeIndex?: number;
  totalMatches?: number;
}

interface DiagnosticsResponse {
  ok?: boolean;
  console?: Array<
    Partial<BrowserConsoleEntry> & { url?: string; line?: number; tsMs?: number }
  >;
  network?: Array<Partial<BrowserNetworkEntry> & { tsMs?: number }>;
}

async function callFindInBrowserSurface(params: {
  surfaceId: string;
  query: string;
  forward?: boolean;
  clear?: boolean;
}): Promise<FindInPageResponse> {
  const fn = (ipc as Record<string, unknown>).findInBrowserSurface as
    | ((input: typeof params) => Promise<FindInPageResponse>)
    | undefined;
  if (typeof fn === 'function') {
    return fn(params);
  }
  return ipc.invokeCommand<FindInPageResponse>('browser_find_in_page', {
    supportedSchemaVersion: 1,
    ...params,
  });
}

async function callGetBrowserDiagnostics(surfaceId: string): Promise<DiagnosticsResponse> {
  const fn = (ipc as Record<string, unknown>).getBrowserDiagnostics as
    | ((id: string) => Promise<DiagnosticsResponse>)
    | undefined;
  if (typeof fn === 'function') {
    return fn(surfaceId);
  }
  return ipc.invokeCommand<DiagnosticsResponse>('get_browser_diagnostics', {
    supportedSchemaVersion: 1,
    surfaceId,
  });
}

export function useBrowserProFeatures(activeSurfaceId: string | null) {
  const [findOpen, setFindOpen] = useState<boolean>(false);
  const [findQuery, setFindQuery] = useState<string>('');
  const [findMatch, setFindMatch] = useState<{ activeIndex: number; totalMatches: number }>({
    activeIndex: 0,
    totalMatches: 0,
  });
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(false);
  const [inspectorTab, setInspectorTab] = useState<BrowserInspectorTab>('console');
  const [consoleEntries, setConsoleEntries] = useState<BrowserConsoleEntry[]>([]);
  const [networkEntries, setNetworkEntries] = useState<BrowserNetworkEntry[]>([]);
  const [agentStepsBySurface, setAgentStepsBySurface] = useState<
    Record<string, BrowserAgentStepEntry[]>
  >({});
  const agentStepsRef = useRef<Record<string, BrowserAgentStepEntry[]>>({});
  const inspectorOpenRef = useRef<boolean>(inspectorOpen);
  inspectorOpenRef.current = inspectorOpen;
  const activeSurfaceIdRef = useRef<string | null>(activeSurfaceId);
  activeSurfaceIdRef.current = activeSurfaceId;
  const [downloads, setDownloads] = useState<BrowserDownloadItem[]>([]);

  useEffect(() => {
    if (!isTauriEnvironment()) return undefined;
    let active = true;
    const unlisteners: Array<() => void> = [];

    const register = (promise: Promise<() => void>, label: string) => {
      promise
        .then((unlisten) => {
          if (active) unlisteners.push(unlisten);
          else unlisten();
        })
        .catch((err) => {
          console.warn(`[useBrowserProFeatures] Failed to subscribe to ${label}:`, err);
        });
    };

    register(
      listen<{
        status?: string;
        surfaceId?: string;
        url?: string;
        filename?: string;
        reason?: string;
      }>('browser:download-event', (event) => {
        if (!active || !event.payload) return;
        const payload = event.payload;
        const filename = payload.filename || 'download';
        const url = payload.url || '';
        const status = payload.status || 'started';
        const id = `${payload.surfaceId ?? 'global'}:${filename}:${url}`;
        setDownloads((prev) => {
          const filtered = prev.filter((item) => item.id !== id);
          return [
            { id, filename, url, status, reason: payload.reason },
            ...filtered,
          ].slice(0, MAX_DOWNLOAD_ITEMS);
        });
      }),
      'browser:download-event',
    );

    register(
      listen<{
        surfaceId?: string;
        stepIndex?: number;
        totalSteps?: number;
        action?: string;
        label?: string;
        status?: string;
        elapsedMs?: number;
      }>('browser:agent-step', (event) => {
        if (!active || !event.payload?.surfaceId) return;
        const p = event.payload;
        const sid = p.surfaceId!;
        const stepIndex = p.stepIndex ?? 0;
        const action = p.action ?? 'step';
        const entry: BrowserAgentStepEntry = {
          id: `${sid}:${stepIndex}:${action}`,
          stepIndex,
          totalSteps: p.totalSteps,
          action,
          label: p.label ?? action,
          status: p.status ?? 'running',
          elapsedMs: p.elapsedMs,
        };
        const existing = agentStepsRef.current[sid] ?? [];
        const idx = existing.findIndex((item) => item.id === entry.id);
        const next =
          idx >= 0
            ? [...existing.slice(0, idx), entry, ...existing.slice(idx + 1)]
            : [...existing, entry].slice(-MAX_AGENT_STEPS_PER_SURFACE);
        agentStepsRef.current = { ...agentStepsRef.current, [sid]: next };
        if (inspectorOpenRef.current && sid === activeSurfaceIdRef.current) {
          setAgentStepsBySurface((prev) => ({ ...prev, [sid]: next }));
        }
      }),
      'browser:agent-step',
    );

    return () => {
      active = false;
      for (const unlisten of unlisteners) {
        unlisten();
      }
    };
  }, []);

  const fetchDiagnostics = useCallback(async (surfaceId: string) => {
    try {
      const res = await callGetBrowserDiagnostics(surfaceId);
      if (Array.isArray(res?.console)) {
        setConsoleEntries(
          res.console.map((entry, idx) => {
            const ts = entry.timestampMs ?? entry.tsMs ?? 0;
            const source =
              entry.source ??
              (entry.url ? `${entry.url}${entry.line ? `:${entry.line}` : ''}` : undefined);
            return {
              id: entry.id ?? `console-${idx}-${ts}`,
              level: entry.level ?? 'log',
              text: entry.text ?? '',
              source,
              timestampMs: ts || undefined,
            };
          }),
        );
      }
      if (Array.isArray(res?.network)) {
        setNetworkEntries(
          res.network.map((entry, idx) => {
            const ts = entry.timestampMs ?? entry.tsMs ?? 0;
            return {
              id: entry.id ?? `net-${idx}-${ts}`,
              method: entry.method ?? 'GET',
              url: entry.url ?? '',
              status: entry.status ?? null,
              durationMs: entry.durationMs ?? null,
              failed: entry.failed,
              errorText: entry.errorText,
              timestampMs: ts || undefined,
            };
          }),
        );
      }
    } catch (err) {
      console.warn('[useBrowserProFeatures] Failed to fetch browser diagnostics:', err);
    }
  }, []);

  useEffect(() => {
    if (!inspectorOpen) return;
    setAgentStepsBySurface({ ...agentStepsRef.current });
  }, [inspectorOpen, activeSurfaceId]);

  useEffect(() => {
    if (!inspectorOpen || !activeSurfaceId) return undefined;
    void fetchDiagnostics(activeSurfaceId);
    const timer = setInterval(() => {
      void fetchDiagnostics(activeSurfaceId);
    }, DIAGNOSTICS_POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [inspectorOpen, activeSurfaceId, fetchDiagnostics]);

  const runFindInPage = useCallback(
    async (query: string, forward: boolean, clear: boolean) => {
      if (!activeSurfaceId) return;
      try {
        const res = await callFindInBrowserSurface({
          surfaceId: activeSurfaceId,
          query,
          forward,
          clear,
        });
        setFindMatch({
          activeIndex: res.activeIndex ?? 0,
          totalMatches: res.totalMatches ?? 0,
        });
      } catch (err) {
        console.warn('[useBrowserProFeatures] Find in page failed:', err);
      }
    },
    [activeSurfaceId],
  );

  const handleCloseFind = useCallback(() => {
    setFindOpen(false);
    setFindMatch({ activeIndex: 0, totalMatches: 0 });
    if (activeSurfaceId) {
      void runFindInPage('', true, true);
    }
  }, [activeSurfaceId, runFindInPage]);

  const handleToggleFind = useCallback(() => {
    setFindOpen((prev) => {
      if (prev) {
        setFindMatch({ activeIndex: 0, totalMatches: 0 });
        if (activeSurfaceId) {
          void runFindInPage('', true, true);
        }
        return false;
      }
      return true;
    });
  }, [activeSurfaceId, runFindInPage]);

  const clearInspectorTab = useCallback(
    (tab: BrowserInspectorTab) => {
      if (tab === 'console') setConsoleEntries([]);
      else if (tab === 'network') setNetworkEntries([]);
      else if (activeSurfaceId) {
        agentStepsRef.current = { ...agentStepsRef.current, [activeSurfaceId]: [] };
        setAgentStepsBySurface((prev) => ({ ...prev, [activeSurfaceId]: [] }));
      }
    },
    [activeSurfaceId],
  );

  const activeAgentSteps = activeSurfaceId ? agentStepsBySurface[activeSurfaceId] ?? [] : [];

  return {
    findOpen,
    setFindOpen,
    findQuery,
    setFindQuery,
    findMatch,
    setFindMatch,
    runFindInPage,
    handleCloseFind,
    handleToggleFind,
    inspectorOpen,
    setInspectorOpen,
    inspectorTab,
    setInspectorTab,
    consoleEntries,
    networkEntries,
    activeAgentSteps,
    fetchDiagnostics,
    clearInspectorTab,
    downloads,
    clearDownloads: () => setDownloads([]),
  };
}
