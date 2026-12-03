import { useCallback, useEffect, useState } from 'react';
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

export function useBrowserApprovalsAndCost(
  surfaces: BrowserSurfaceView[],
  flashNotice: (message: string) => void
) {
  const [approvals, setApprovals] = useState<PendingBrowserApproval[]>([]);
  const [approvalBusy, setApprovalBusy] = useState<boolean>(false);
  const [costSummary, setCostSummary] = useState<BrowserCostSummaryView | null>(null);
  const [costStripMode, setCostStripMode] = useState<'open' | 'closed'>('closed');

  const refreshCostSummary = useCallback(async () => {
    try {
      if (typeof getBrowserCostMetrics === 'function') {
        const next = await getBrowserCostMetrics({ limit: 10 });
        if (next && next.ok !== false && next.lifetime) {
          setCostSummary(next);
        }
      }
    } catch (err) {
      console.warn('[BrowserView] Failed to refresh browser cost summary:', err);
      flashNotice('Could not refresh browser cost metrics.');
    }
  }, [flashNotice]);

  useEffect(() => {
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

      void listen<{ id?: string; approvalId?: string }>('browser:approval-resolved', (event) => {
        const resolvedId = event.payload?.approvalId || event.payload?.id;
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

    return () => {
      active = false;
      unlistenReq?.();
      unlistenRes?.();
    };
  }, []);

  // Re-fetch browser cost whenever surface count / agent activity updates.
  const surfaceSignature = surfaces
    .map((s) => `${s.surfaceId}:${s.revision}:${s.agentActive ? 1 : 0}`)
    .join('|');

  useEffect(() => {
    if (!surfaceSignature) return;
    let active = true;
    if (typeof getBrowserCostMetrics === 'function') {
      void getBrowserCostMetrics({ limit: 10 })
        .then((cost) => {
          if (active && cost && cost.ok !== false && cost.lifetime) {
            setCostSummary(cost);
          }
        })
        .catch((err) => {
          console.warn('[BrowserView] Failed to refresh browser cost metrics:', err);
        });
    }
    return () => {
      active = false;
    };
  }, [surfaceSignature]);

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

  const costStripVisible = costStripMode === 'open';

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
