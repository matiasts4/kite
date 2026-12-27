import {
  useState,
  useEffect,
  useRef,
  useCallback,
  useMemo,
  type MutableRefObject,
} from 'react';
import { listen } from '@tauri-apps/api/event';
import type { PendingBrowserApproval } from '../../types';
import { listBrowserApprovals } from '../../lib/ipc/browser';
import { getAndroidQaState, type AndroidQaStateResponse } from '../../lib/ipc/androidQa';
import type { OpenRightDockSubagentDetail } from '../../lib/subagentNav';
import { openSidecarInRightDock, registerKnownSidecars } from '../../lib/sidecarNav';
import { NATIVE_SWARM_SIDECAR_ID } from '../../lib/ipc/nativeSwarm';
import {
  listUiSidecars,
  pluginMcpAppListEntrypoints,
  type McpAppEntrypointDto,
  type SidecarStatusSnapshot,
} from '../../lib/ipc/pluginRuntime';
import { getThreadOrchestrationSnapshot } from '../../lib/ipc/chat';
import { countRunningSubagents } from '../views/chat/hooks/useSubagentEvents';
import { filterPanelMcpAppEntrypoints } from './DockNewTabMenu';
import { resolveDockScopeKey } from './dockScopeStore';
import { loadSubagentInspectorView } from './panelRegistry';

const SUBAGENT_COUNT_FALLBACK_DELAY_MS = 240;

export interface UseDockSidecarsParams {
  visible: boolean;
  deferFetch?: boolean;
  isNewTabMenuOpen: boolean;
  effectiveWorkspaceId: string | null;
  effectiveWorkspaceIdRef: MutableRefObject<string | null>;
  selectedThreadId: string | null;
  selectedThreadIdRef: MutableRefObject<string | null>;
  activeSubagentsCount?: number;
  materializedScopePairsRef?: MutableRefObject<Set<string>>;
}

export function useDockSidecars({
  visible,
  deferFetch = false,
  isNewTabMenuOpen,
  effectiveWorkspaceId,
  effectiveWorkspaceIdRef,
  selectedThreadId,
  selectedThreadIdRef,
  activeSubagentsCount,
  materializedScopePairsRef: externalMaterializedScopePairsRef,
}: UseDockSidecarsParams) {
  const [requestedSubagentTarget, setRequestedSubagentTarget] =
    useState<OpenRightDockSubagentDetail | null>(null);
  const [liveSubagentsCount, setLiveSubagentsCount] = useState<number>(0);
  const [browserAttention, setBrowserAttention] = useState<{
    pendingCount: number;
    pausedCount: number;
    activeCount: number;
  }>({ pendingCount: 0, pausedCount: 0, activeCount: 0 });
  const [androidAttention, setAndroidAttention] = useState<{
    pausedCount: number;
    activeCount: number;
  }>({ pausedCount: 0, activeCount: 0 });
  const [agentsDockSummary, setAgentsDockSummary] = useState<{
    runningCount: number;
    waitingCount: number;
    unreadCount: number;
  }>({ runningCount: 0, waitingCount: 0, unreadCount: 0 });
  const [requestedVoiceCallId, setRequestedVoiceCallId] = useState<string | null>(null);
  const [requestedVoiceThreadId, setRequestedVoiceThreadId] = useState<string | null>(null);

  const [uiSidecars, setUiSidecars] = useState<SidecarStatusSnapshot[]>([]);
  const [mcpAppEntrypoints, setMcpAppEntrypoints] = useState<McpAppEntrypointDto[]>([]);
  const uiSidecarsRef = useRef<SidecarStatusSnapshot[]>(uiSidecars);
  uiSidecarsRef.current = uiSidecars;

  const trackedSubagentThreadId = requestedSubagentTarget?.threadId ?? selectedThreadId;
  const trackedSubagentThreadIdRef = useRef<string | null>(trackedSubagentThreadId);
  trackedSubagentThreadIdRef.current = trackedSubagentThreadId;
  const prevSelectedThreadIdRef = useRef<string | null>(selectedThreadId);
  const autoOpenedNativeSwarmsRef = useRef<Set<string>>(new Set());
  const internalMaterializedScopePairsRef = useRef<Set<string>>(new Set());
  const materializedScopePairsRef =
    externalMaterializedScopePairsRef ?? internalMaterializedScopePairsRef;
  const lastSidecarsWorkspaceRef = useRef<string | null | undefined>(undefined);
  const lastReportedSubagentThreadRef = useRef<string | null>(null);

  useEffect(() => {
    if (prevSelectedThreadIdRef.current === selectedThreadId) return;
    prevSelectedThreadIdRef.current = selectedThreadId;
    setRequestedSubagentTarget((prev) => {
      if (!prev) return null;
      return prev.threadId === selectedThreadId ? prev : null;
    });
  }, [selectedThreadId]);

  useEffect(() => {
    const onThreadMaterialized = (e: Event) => {
      const detail = (e as CustomEvent<{ draftId?: string; realId?: string } | undefined>).detail;
      const draftId = detail?.draftId;
      const realId = detail?.realId;
      if (!draftId || !realId) return;
      const pairKey = `${resolveDockScopeKey('chat', draftId)}->${resolveDockScopeKey('chat', realId)}`;
      materializedScopePairsRef.current.add(pairKey);
      if (materializedScopePairsRef.current.size > 32) {
        const oldest = materializedScopePairsRef.current.values().next().value;
        if (oldest) materializedScopePairsRef.current.delete(oldest);
      }
      setRequestedSubagentTarget((prev) =>
        prev && prev.threadId === draftId ? { ...prev, threadId: realId } : prev
      );
      if (lastReportedSubagentThreadRef.current === draftId) {
        lastReportedSubagentThreadRef.current = realId;
      }
    };
    window.addEventListener('kite:thread-materialized', onThreadMaterialized);
    return () => window.removeEventListener('kite:thread-materialized', onThreadMaterialized);
  }, []);

  const refreshUiSidecars = useCallback(async () => {
    try {
      const sidecars = await listUiSidecars(effectiveWorkspaceId);
      setUiSidecars(sidecars);
      registerKnownSidecars(sidecars);
    } catch (err) {
      console.warn('[RightDock] Failed to load UI sidecars:', err);
    }
  }, [effectiveWorkspaceId]);

  const refreshMcpAppEntrypoints = useCallback(async () => {
    try {
      const entrypoints = await pluginMcpAppListEntrypoints(effectiveWorkspaceId);
      setMcpAppEntrypoints(entrypoints);
    } catch (err) {
      console.warn('[RightDock] Failed to load MCP App entrypoints:', err);
    }
  }, [effectiveWorkspaceId]);

  useEffect(() => {
    void loadSubagentInspectorView().catch(() => {});
  }, []);

  useEffect(() => {
    if (!visible) return;
    if (!deferFetch || isNewTabMenuOpen) {
      if (lastSidecarsWorkspaceRef.current !== effectiveWorkspaceId || isNewTabMenuOpen) {
        lastSidecarsWorkspaceRef.current = effectiveWorkspaceId;
        void refreshUiSidecars();
      }
    }
    const handlePluginsUpdated = () => {
      lastSidecarsWorkspaceRef.current = effectiveWorkspaceId;
      void refreshUiSidecars();
    };
    window.addEventListener('kite:plugins-updated', handlePluginsUpdated);
    return () => {
      window.removeEventListener('kite:plugins-updated', handlePluginsUpdated);
    };
  }, [visible, deferFetch, isNewTabMenuOpen, effectiveWorkspaceId, refreshUiSidecars]);

  useEffect(() => {
    if (!visible || !isNewTabMenuOpen) return;
    void refreshMcpAppEntrypoints();
    const handlePluginsUpdated = () => {
      void refreshMcpAppEntrypoints();
    };
    window.addEventListener('kite:plugins-updated', handlePluginsUpdated);
    return () => {
      window.removeEventListener('kite:plugins-updated', handlePluginsUpdated);
    };
  }, [visible, isNewTabMenuOpen, refreshMcpAppEntrypoints]);

  const panelMcpAppEntrypoints = useMemo(
    () => filterPanelMcpAppEntrypoints(mcpAppEntrypoints),
    [mcpAppEntrypoints]
  );

  useEffect(() => {
    const onAgentsSummary = (e: Event) => {
      const custom = e as CustomEvent<{
        runningCount?: number;
        waitingCount?: number;
        unreadCount?: number;
      }>;
      const d = custom.detail;
      if (!d) return;
      setAgentsDockSummary((prev) => {
        const nextRunning =
          typeof d.runningCount === 'number' ? Math.max(0, d.runningCount) : prev.runningCount;
        const nextWaiting =
          typeof d.waitingCount === 'number' ? Math.max(0, d.waitingCount) : prev.waitingCount;
        const nextUnread =
          typeof d.unreadCount === 'number' ? Math.max(0, d.unreadCount) : prev.unreadCount;
        if (
          prev.runningCount === nextRunning &&
          prev.waitingCount === nextWaiting &&
          prev.unreadCount === nextUnread
        ) {
          return prev;
        }
        return {
          runningCount: nextRunning,
          waitingCount: nextWaiting,
          unreadCount: nextUnread,
        };
      });
    };
    window.addEventListener('kite:agents-dock-summary', onAgentsSummary);
    return () => {
      window.removeEventListener('kite:agents-dock-summary', onAgentsSummary);
    };
  }, []);

  useEffect(() => {
    const onBrowserAttention = (e: Event) => {
      const custom = e as CustomEvent<{
        pendingCount?: number;
        pausedCount?: number;
        activeCount?: number;
      }>;
      const d = custom.detail;
      if (!d) return;
      setBrowserAttention((prev) => ({
        pendingCount: typeof d.pendingCount === 'number' ? Math.max(0, d.pendingCount) : prev.pendingCount,
        pausedCount: typeof d.pausedCount === 'number' ? Math.max(0, d.pausedCount) : prev.pausedCount,
        activeCount: typeof d.activeCount === 'number' ? Math.max(0, d.activeCount) : prev.activeCount,
      }));
    };
    window.addEventListener('kite:browser-attention-count', onBrowserAttention);

    let active = true;
    const unlisteners: Array<() => void> = [];
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      const refreshPending = async () => {
        try {
          if (typeof listBrowserApprovals === 'function') {
            const res = await listBrowserApprovals();
            if (active) {
              setBrowserAttention((prev) => ({
                ...prev,
                pendingCount: Array.isArray(res?.pending) ? res.pending.length : 0,
              }));
            }
          }
        } catch (err) {
          console.warn('[RightDock] Failed to query pending browser approvals:', err);
        }
      };
      void refreshPending();
      void listen<PendingBrowserApproval>('browser:approval-requested', () => {
        if (active) void refreshPending();
      })
        .then((stop) => {
          if (active) unlisteners.push(stop);
          else stop();
        })
        .catch((err) => {
          console.warn('[RightDock] Failed to listen browser:approval-requested:', err);
        });
      void listen<unknown>('browser:approval-resolved', () => {
        if (active) void refreshPending();
      })
        .then((stop) => {
          if (active) unlisteners.push(stop);
          else stop();
        })
        .catch((err) => {
          console.warn('[RightDock] Failed to listen browser:approval-resolved:', err);
        });
    }

    return () => {
      active = false;
      window.removeEventListener('kite:browser-attention-count', onBrowserAttention);
      for (const stop of unlisteners) stop();
    };
  }, []);

  useEffect(() => {
    const onAndroidAttention = (e: Event) => {
      const custom = e as CustomEvent<{ activeCount?: number; pausedCount?: number }>;
      const d = custom.detail;
      if (!d) return;
      setAndroidAttention((prev) => ({
        pausedCount: typeof d.pausedCount === 'number' ? Math.max(0, d.pausedCount) : prev.pausedCount,
        activeCount: typeof d.activeCount === 'number' ? Math.max(0, d.activeCount) : prev.activeCount,
      }));
    };
    window.addEventListener('kite:android-attention-count', onAndroidAttention);

    let active = true;
    let unlistenAndroid: (() => void) | null = null;
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      const applyPayload = (payload?: Partial<AndroidQaStateResponse> | null) => {
        if (!active || !payload) return;
        const list = Array.isArray(payload.sessions) ? payload.sessions : [];
        const pausedCount =
          typeof payload.pausedCount === 'number'
            ? Math.max(0, payload.pausedCount)
            : list.filter((s) => s.pausedForAuth).length;
        const activeCount =
          typeof payload.activeCount === 'number'
            ? Math.max(0, payload.activeCount)
            : list.filter((s) => s.agentActive && !s.takeoverRequested && !s.pausedForAuth).length;
        setAndroidAttention({ pausedCount, activeCount });
      };
      if (typeof getAndroidQaState === 'function') {
        void getAndroidQaState()
          .then((res) => applyPayload(res))
          .catch((err) => {
            console.warn('[RightDock] Failed to query Android QA state:', err);
          });
      }
      void listen<AndroidQaStateResponse>('android:session-updated', (ev) => {
        applyPayload(ev.payload);
      })
        .then((stop) => {
          if (active) unlistenAndroid = stop;
          else stop();
        })
        .catch((err) => {
          console.warn('[RightDock] Failed to listen android:session-updated:', err);
        });
    }

    return () => {
      active = false;
      window.removeEventListener('kite:android-attention-count', onAndroidAttention);
      unlistenAndroid?.();
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) {
      return;
    }
    let active = true;
    let unlistenSwarm: (() => void) | null = null;
    void listen<{
      kind?: string;
      threadId?: string;
      swarmState?: { swarmId?: string; engine?: 'native' | 'kite' | null };
    }>('chat-swarm-event', (ev) => {
      if (!active) return;
      const payload = ev.payload;
      if (!payload || payload.kind !== 'swarmStateUpdated') return;
      if (!payload.threadId || payload.threadId !== selectedThreadIdRef.current) return;
      if (payload.swarmState?.engine !== 'native') return;
      const swarmId = payload.swarmState.swarmId?.trim();
      if (!swarmId || autoOpenedNativeSwarmsRef.current.has(swarmId)) return;
      autoOpenedNativeSwarmsRef.current.add(swarmId);
      openSidecarInRightDock({
        sidecarId: NATIVE_SWARM_SIDECAR_ID,
        title: 'Swarm',
        workspaceId: effectiveWorkspaceIdRef.current,
      });
    })
      .then((stop) => {
        if (active) unlistenSwarm = stop;
        else stop();
      })
      .catch((err) => {
        console.warn('[RightDock] Failed to listen chat-swarm-event:', err);
      });
    return () => {
      active = false;
      unlistenSwarm?.();
    };
  }, [effectiveWorkspaceIdRef, selectedThreadIdRef]);

  useEffect(() => {
    if (activeSubagentsCount !== undefined) return;
    setLiveSubagentsCount(0);
    if (!visible || !trackedSubagentThreadId) {
      return;
    }
    if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) {
      return;
    }
    let cancelled = false;
    const targetThreadId = trackedSubagentThreadId;
    const timer = window.setTimeout(() => {
      if (cancelled || lastReportedSubagentThreadRef.current === targetThreadId) {
        return;
      }
      void getThreadOrchestrationSnapshot(targetThreadId)
        .then((snap) => {
          if (!cancelled && snap && trackedSubagentThreadIdRef.current === targetThreadId) {
            setLiveSubagentsCount(
              countRunningSubagents({
                id: targetThreadId,
                status: snap.status,
                subagentRuns: snap.subagentRuns,
                swarmState: snap.swarmState ?? null,
                items: [],
              } as Parameters<typeof countRunningSubagents>[0]),
            );
          }
        })
        .catch((err) => {
          if (!cancelled) {
            console.warn('[RightDock] Failed to load orchestration snapshot for subagent count:', err);
          }
        });
    }, SUBAGENT_COUNT_FALLBACK_DELAY_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [visible, trackedSubagentThreadId, activeSubagentsCount]);

  return {
    requestedSubagentTarget,
    setRequestedSubagentTarget,
    liveSubagentsCount,
    setLiveSubagentsCount,
    browserAttention,
    androidAttention,
    agentsDockSummary,
    requestedVoiceCallId,
    setRequestedVoiceCallId,
    requestedVoiceThreadId,
    setRequestedVoiceThreadId,
    uiSidecars,
    uiSidecarsRef,
    panelMcpAppEntrypoints,
    refreshUiSidecars,
    trackedSubagentThreadIdRef,
    lastReportedSubagentThreadRef,
    materializedScopePairsRef,
  };
}
