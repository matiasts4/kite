import { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import type {
  BrowserApprovalDecision,
  BrowserCostSummaryView,
  BrowserSurfaceView,
  PendingBrowserApproval,
} from '../../../types';
import {
  getBrowserCostMetrics,
  isTauriEnvironment,
  listBrowserApprovals,
  resolveBrowserApproval,
} from '../../../lib/ipc';
import {
  BROWSER_APPROVAL_LOCAL_RESOLVED_EVENT,
  extractResolvedApprovalId,
  type BrowserApprovalResolvedPayload,
} from '../../app/GlobalBrowserApprovalHost';

const COST_OPEN_DEBOUNCE_MS = 1500;
const COST_CLOSED_THROTTLE_MS = 5000;
const INITIAL_HYDRATION_GRACE_MS = 1000;

export function useBrowserApprovalsAndCost(
  surfaces: BrowserSurfaceView[],
  flashNotice: (message: string) => void
) {
  const [approvals, setApprovals] = useState<PendingBrowserApproval[]>([]);
  const [approvalBusy, setApprovalBusy] = useState<boolean>(false);
  const [costSummary, setCostSummary] = useState<BrowserCostSummaryView | null>(null);
  const [costStripMode, setCostStripMode] = useState<'open' | 'closed'>('closed');

  const mountedRef = useRef<boolean>(true);
  const mountedAtMsRef = useRef<number>(Date.now());
  const costTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastCostFetchMsRef = useRef<number>(0);

  const clearCostTimer = useCallback(() => {
    if (costTimerRef.current !== null) {
      clearTimeout(costTimerRef.current);
      costTimerRef.current = null;
    }
  }, []);

  const fetchCostMetricsSilent = useCallback(async () => {
    if (typeof getBrowserCostMetrics !== 'function') return;
    lastCostFetchMsRef.current = Date.now();
    try {
      const cost = await getBrowserCostMetrics({ limit: 10 });
      if (mountedRef.current && cost && cost.ok !== false && cost.lifetime) {
        setCostSummary(cost);
      }
    } catch (err) {
      console.warn('[BrowserView] Failed to refresh browser cost metrics:', err);
    }
  }, []);

  const refreshCostSummary = useCallback(async () => {
    clearCostTimer();
    try {
      if (typeof getBrowserCostMetrics === 'function') {
        lastCostFetchMsRef.current = Date.now();
        const next = await getBrowserCostMetrics({ limit: 10 });
        if (mountedRef.current && next && next.ok !== false && next.lifetime) {
          setCostSummary(next);
        }
      }
    } catch (err) {
      console.warn('[BrowserView] Failed to refresh browser cost summary:', err);
      flashNotice('Could not refresh browser cost metrics.');
    }
  }, [clearCostTimer, flashNotice]);

  useEffect(() => {
    mountedRef.current = true;
    mountedAtMsRef.current = Date.now();
    let active = true;
    const loadInitial = async () => {
      try {
        if (typeof listBrowserApprovals === 'function') {
          const res = await listBrowserApprovals();
          if (active) {
            setApprovals(Array.isArray(res?.pending) ? res.pending : []);
          }
        }
      } catch (err) {
        console.warn('[BrowserView] Failed to load pending browser approvals:', err);
      }
      try {
        if (typeof getBrowserCostMetrics === 'function') {
          lastCostFetchMsRef.current = Date.now();
          const cost = await getBrowserCostMetrics({ limit: 10 });
          if (active && cost && cost.ok !== false && cost.lifetime) {
            setCostSummary(cost);
          }
        }
      } catch (err) {
        console.warn('[BrowserView] Failed to load browser cost metrics:', err);
      }
    };

    void loadInitial();

    let unlistenReq: (() => void) | null = null;
    let unlistenRes: (() => void) | null = null;
    if (isTauriEnvironment()) {
      void listen<PendingBrowserApproval>('browser:approval-requested', (event) => {
        const incoming = event.payload;
        if (!active || !incoming?.id) return;
        setApprovals((prev) =>
          prev.some((a) => a.id === incoming.id) ? prev : [...prev, incoming]
        );
      })
        .then((fn) => {
          if (active) unlistenReq = fn;
          else fn();
        })
        .catch((err) => {
          console.warn('[BrowserView] Failed to subscribe to browser:approval-requested:', err);
        });

      void listen<BrowserApprovalResolvedPayload>('browser:approval-resolved', (event) => {
        const resolvedId = extractResolvedApprovalId(event.payload);
        if (!active || !resolvedId) return;
        setApprovals((prev) => prev.filter((a) => a.id !== resolvedId));
      })
        .then((fn) => {
          if (active) unlistenRes = fn;
          else fn();
        })
        .catch((err) => {
          console.warn('[BrowserView] Failed to subscribe to browser:approval-resolved:', err);
        });
    }

    const onLocalResolved = (event: Event) => {
      const detail = (event as CustomEvent<BrowserApprovalResolvedPayload>).detail;
      const resolvedId = extractResolvedApprovalId(detail);
      if (!active || !resolvedId) return;
      setApprovals((prev) => prev.filter((a) => a.id !== resolvedId));
    };
    window.addEventListener(BROWSER_APPROVAL_LOCAL_RESOLVED_EVENT, onLocalResolved);

    return () => {
      active = false;
      mountedRef.current = false;
      clearCostTimer();
      window.removeEventListener(BROWSER_APPROVAL_LOCAL_RESOLVED_EVENT, onLocalResolved);
      unlistenReq?.();
      unlistenRes?.();
    };
  }, [clearCostTimer]);

  const costStripVisible = costStripMode === 'open';
  const surfaceCount = surfaces.length;
  const activeAgentCount = surfaces.reduce((acc, s) => acc + (s.agentActive ? 1 : 0), 0);
  const openActivitySignature = costStripVisible
    ? surfaces.map((s) => `${s.surfaceId}:${s.revision}:${s.agentActive ? 1 : 0}`).join('|')
    : '';

  const hasSyncedSurfacesRef = useRef<boolean>(false);
  const prevSurfaceCountRef = useRef<number>(surfaceCount);
  const prevActiveAgentCountRef = useRef<number>(activeAgentCount);
  const prevOpenActivitySigRef = useRef<string>(openActivitySignature);
  const prevCostStripVisibleRef = useRef<boolean>(costStripVisible);

  // Gate cost SQLite IPC: debounce 1500ms when cost strip is open; when collapsed, ignore
  // revision churn and throttle to at most once per 5000ms on agent completion or tab count change.
  useEffect(() => {
    const prevCount = prevSurfaceCountRef.current;
    const prevActive = prevActiveAgentCountRef.current;
    const prevOpenSig = prevOpenActivitySigRef.current;
    const wasVisible = prevCostStripVisibleRef.current;

    prevSurfaceCountRef.current = surfaceCount;
    prevActiveAgentCountRef.current = activeAgentCount;
    prevOpenActivitySigRef.current = openActivitySignature;
    prevCostStripVisibleRef.current = costStripVisible;

    if (!hasSyncedSurfacesRef.current) {
      hasSyncedSurfacesRef.current = true;
      return;
    }

    if (costStripVisible) {
      if (!wasVisible) {
        clearCostTimer();
        return;
      }
      if (!openActivitySignature || openActivitySignature === prevOpenSig) {
        return;
      }
      if (costTimerRef.current !== null) return;
      costTimerRef.current = setTimeout(() => {
        costTimerRef.current = null;
        void fetchCostMetricsSilent();
      }, COST_OPEN_DEBOUNCE_MS);
      return;
    }

    if (wasVisible) {
      clearCostTimer();
      return;
    }

    if (prevCount === 0 && Date.now() - mountedAtMsRef.current < INITIAL_HYDRATION_GRACE_MS) {
      return;
    }

    const agentFinished = activeAgentCount < prevActive;
    const countChanged = surfaceCount !== prevCount;
    if (!agentFinished && !countChanged) {
      return;
    }

    if (costTimerRef.current !== null) return;
    const elapsed = Date.now() - lastCostFetchMsRef.current;
    const delay = Math.max(COST_CLOSED_THROTTLE_MS - elapsed, 250);
    costTimerRef.current = setTimeout(() => {
      costTimerRef.current = null;
      void fetchCostMetricsSilent();
    }, delay);
  }, [
    costStripVisible,
    surfaceCount,
    activeAgentCount,
    openActivitySignature,
    clearCostTimer,
    fetchCostMetricsSilent,
  ]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const pausedCount = surfaces.filter((s) => s.pausedForAuth).length;
    const activeCount = surfaces.filter(
      (s) => s.ownerKind === 'agent' && !s.takeoverRequested && !s.pausedForAuth
    ).length;
    window.dispatchEvent(
      new CustomEvent('kite:browser-attention-count', {
        detail: {
          pendingCount: approvals.length,
          pausedCount,
          activeCount,
        },
      })
    );
  }, [approvals.length, surfaces]);

  const handleResolveApproval = async (
    approvalId: string,
    decision: BrowserApprovalDecision
  ): Promise<void> => {
    if (approvalBusy) return;
    setApprovalBusy(true);
    try {
      const res = await resolveBrowserApproval({ approvalId, decision });
      if (res?.ok === false) {
        flashNotice(res.error || 'Could not apply browser approval decision.');
        return;
      }
      setApprovals((prev) => prev.filter((a) => a.id !== approvalId));
      window.dispatchEvent(
        new CustomEvent<BrowserApprovalResolvedPayload>(BROWSER_APPROVAL_LOCAL_RESOLVED_EVENT, {
          detail: { approvalId, id: approvalId, decision },
        })
      );
      const label =
        decision === 'allow_once'
          ? 'Approved once for this request.'
          : decision === 'allow_domain'
            ? 'Allowed domain for future runs.'
            : 'Denied browser request.';
      flashNotice(label);
    } catch (err) {
      console.warn('[BrowserView] Failed to resolve browser approval:', err);
      flashNotice('Could not resolve browser approval.');
    } finally {
      setApprovalBusy(false);
    }
  };

  const toggleCostStrip = () => {
    setCostStripMode((prev) => (prev === 'open' ? 'closed' : 'open'));
    void refreshCostSummary();
  };

  return {
    approvals,
    approvalBusy,
    costSummary,
    costStripVisible,
    toggleCostStrip,
    refreshCostSummary,
    handleResolveApproval,
  };
}
