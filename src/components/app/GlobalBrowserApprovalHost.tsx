import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import type { BrowserApprovalDecision, PendingBrowserApproval } from '../../types';
import {
  isTauriEnvironment,
  listBrowserApprovals,
  resolveBrowserApproval,
} from '../../lib/ipc';
import { useBrowserOverlayOcclusion } from '../../lib/browserOcclusion';
import { useMessages } from '../../lib/i18n';
import { browserMarketplacePanelsMessages } from '../../lib/i18n/messages/browserMarketplacePanels';
import { ShieldAlertIcon } from '../views/browser/browserIcons';
import './global-browser-approval-host.css';

export const BROWSER_APPROVAL_LOCAL_RESOLVED_EVENT = 'kite:browser-approval-local-resolved';

export interface BrowserApprovalResolvedPayload {
  id?: string;
  approvalId?: string;
  decision?: BrowserApprovalDecision | string;
  timedOut?: boolean;
  approval?: { id?: string } | null;
}

export function extractResolvedApprovalId(
  payload: BrowserApprovalResolvedPayload | null | undefined
): string | null {
  const id = payload?.approvalId || payload?.id || payload?.approval?.id;
  return typeof id === 'string' && id.trim().length > 0 ? id : null;
}

export interface GlobalBrowserApprovalHostProps {
  threads?: Array<{ id: string; title?: string | null }>;
}

/**
 * Always-mounted app-shell host for interactive browser domain/eval/download approvals.
 * Ensures pending permissions surface immediately via a non-blocking floating card,
 * Notification Center badge refresh, and browser-attention counter even when the lazy
 * `BrowserView` is unmounted or closed.
 */
export const GlobalBrowserApprovalHost: React.FC<GlobalBrowserApprovalHostProps> = React.memo(
  ({ threads = [] }) => {
    const { t } = useMessages(browserMarketplacePanelsMessages);
    const [approvals, setApprovals] = useState<PendingBrowserApproval[]>([]);
    const [busy, setBusy] = useState<boolean>(false);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const cardRef = useRef<HTMLDivElement>(null);

    const current = approvals[0] ?? null;
    useBrowserOverlayOcclusion(Boolean(current), 'global-browser-approval-host', {
      elementRef: cardRef,
      radius: 12,
    });

    const threadTitleById = useMemo(() => {
      const map = new Map<string, string>();
      for (const item of threads) {
        const title = item.title?.trim();
        if (item.id && title) {
          map.set(item.id, title);
        }
      }
      return map;
    }, [threads]);

    useEffect(() => {
      let active = true;
      const hydrate = async () => {
        try {
          if (typeof listBrowserApprovals === 'function') {
            const res = await listBrowserApprovals();
            if (active) {
              setApprovals(Array.isArray(res?.pending) ? res.pending : []);
            }
          }
        } catch (err) {
          console.warn('[GlobalBrowserApprovalHost] Failed to hydrate browser approvals:', err);
        }
      };
      void hydrate();

      const onLocalResolved = (event: Event) => {
        const detail = (event as CustomEvent<BrowserApprovalResolvedPayload>).detail;
        const resolvedId = extractResolvedApprovalId(detail);
        if (!active || !resolvedId) return;
        setApprovals((prev) => prev.filter((item) => item.id !== resolvedId));
      };
      window.addEventListener(BROWSER_APPROVAL_LOCAL_RESOLVED_EVENT, onLocalResolved);

      let unlistenReq: (() => void) | null = null;
      let unlistenRes: (() => void) | null = null;

      if (isTauriEnvironment()) {
        void listen<PendingBrowserApproval>('browser:approval-requested', (event) => {
          const incoming = event.payload;
          if (!active || !incoming?.id) return;
          setErrorMessage(null);
          setApprovals((prev) =>
            prev.some((item) => item.id === incoming.id) ? prev : [...prev, incoming]
          );
          window.dispatchEvent(new CustomEvent('kite:notifications-refresh'));
        })
          .then((stop) => {
            if (active) unlistenReq = stop;
            else stop();
          })
          .catch((err) => {
            console.warn(
              '[GlobalBrowserApprovalHost] Failed to subscribe to browser:approval-requested:',
              err
            );
          });

        void listen<BrowserApprovalResolvedPayload>('browser:approval-resolved', (event) => {
          const resolvedId = extractResolvedApprovalId(event.payload);
          if (!active || !resolvedId) return;
          setErrorMessage(null);
          setApprovals((prev) => prev.filter((item) => item.id !== resolvedId));
          window.dispatchEvent(new CustomEvent('kite:notifications-refresh'));
        })
          .then((stop) => {
            if (active) unlistenRes = stop;
            else stop();
          })
          .catch((err) => {
            console.warn(
              '[GlobalBrowserApprovalHost] Failed to subscribe to browser:approval-resolved:',
              err
            );
          });
      }

      return () => {
        active = false;
        window.removeEventListener(BROWSER_APPROVAL_LOCAL_RESOLVED_EVENT, onLocalResolved);
        unlistenReq?.();
        unlistenRes?.();
      };
    }, []);

    useEffect(() => {
      if (typeof window === 'undefined') return;
      window.dispatchEvent(
        new CustomEvent('kite:browser-attention-count', {
          detail: { pendingCount: approvals.length },
        })
      );
    }, [approvals.length]);

    const handleResolve = useCallback(
      async (approvalId: string, decision: BrowserApprovalDecision) => {
        if (busy) return;
        setBusy(true);
        setErrorMessage(null);
        try {
          const res = await resolveBrowserApproval({ approvalId, decision });
          if (res?.ok === false) {
            setErrorMessage(res.error || 'Could not apply browser approval decision.');
            return;
          }
          setApprovals((prev) => prev.filter((item) => item.id !== approvalId));
          window.dispatchEvent(
            new CustomEvent<BrowserApprovalResolvedPayload>(
              BROWSER_APPROVAL_LOCAL_RESOLVED_EVENT,
              { detail: { approvalId, id: approvalId, decision } }
            )
          );
          window.dispatchEvent(new CustomEvent('kite:notifications-refresh'));
        } catch (err) {
          console.warn('[GlobalBrowserApprovalHost] Failed to resolve browser approval:', err);
          setErrorMessage('Could not resolve browser approval.');
        } finally {
          setBusy(false);
        }
      },
      [busy]
    );

    if (!current) return null;

    const isJsEval = current.kind === 'js_eval';
    const isDownload = current.kind === 'download';
    const isInlineDownload =
      isDownload &&
      (current.ruleHint.startsWith('blob:') ||
        current.ruleHint.startsWith('data:') ||
        current.url.startsWith('blob:') ||
        current.url.startsWith('data:'));
    const kindLabel = isJsEval
      ? t('browserApprovalJsEval')
      : isDownload
        ? t('browserApprovalDownload')
        : t('browserApprovalDomain');
    const remaining = approvals.length > 1 ? ` (+${approvals.length - 1})` : '';
    const threadLabel = current.threadId
      ? threadTitleById.get(current.threadId) || `Thread ${current.threadId.slice(0, 8)}`
      : null;

    return (
      <div
        ref={cardRef}
        className="global-browser-approval-host"
        data-testid="global-browser-approval-host"
        role="alert"
        aria-live="assertive"
      >
        <div className="global-browser-approval-host__header">
          <div className="global-browser-approval-host__title-row">
            <span className="global-browser-approval-host__icon" aria-hidden="true">
              <ShieldAlertIcon size={14} />
            </span>
            <span className="global-browser-approval-host__badge">
              {kindLabel}
              {remaining}
            </span>
            {threadLabel && (
              <span className="global-browser-approval-host__thread" title={threadLabel}>
                {threadLabel}
              </span>
            )}
          </div>
        </div>
        <div className="global-browser-approval-host__body">
          <div className="global-browser-approval-host__target" title={current.url}>
            {current.ruleHint || current.url}
          </div>
          <div className="global-browser-approval-host__reason" title={current.reason}>
            {current.reason}
          </div>
          {errorMessage && (
            <div className="global-browser-approval-host__error" role="status">
              {errorMessage}
            </div>
          )}
        </div>
        <div className="global-browser-approval-host__actions">
          <button
            type="button"
            className="global-browser-approval-host__btn global-browser-approval-host__btn--primary"
            data-testid="global-browser-approval-allow-once"
            disabled={busy}
            onClick={() => void handleResolve(current.id, 'allow_once')}
          >
            {t('browserApprovalAllowOnce')}
          </button>
          {!isInlineDownload && (
            <button
              type="button"
              className="global-browser-approval-host__btn"
              data-testid="global-browser-approval-allow-domain"
              disabled={busy}
              onClick={() => void handleResolve(current.id, 'allow_domain')}
            >
              {t('browserApprovalAllowDomain')}
            </button>
          )}
          <button
            type="button"
            className="global-browser-approval-host__btn global-browser-approval-host__btn--deny"
            data-testid="global-browser-approval-deny"
            disabled={busy}
            onClick={() => void handleResolve(current.id, 'deny')}
          >
            {t('commonDeny')}
          </button>
        </div>
      </div>
    );
  }
);
GlobalBrowserApprovalHost.displayName = 'GlobalBrowserApprovalHost';
