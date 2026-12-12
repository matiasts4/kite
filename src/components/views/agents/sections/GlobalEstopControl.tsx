import React, { useCallback, useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { OctagonAlert, Play, ShieldAlert } from 'lucide-react';
import {
  activateEstop,
  getEstopStatus,
  resumeEstop,
} from '../../../../lib/ipc/learningGovernance';
import { formatRelativeAge, type EstopStatus } from '../types';
import './governance.css';

function formatErr(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim()) return msg;
  }
  return fallback;
}

export interface GlobalEstopControlProps {
  compact?: boolean;
  bannerOnly?: boolean;
  confirmBeforeActivate?: boolean;
}

export const GlobalEstopControl: React.FC<GlobalEstopControlProps> = ({
  compact = false,
  bannerOnly = false,
  confirmBeforeActivate = false,
}) => {
  const [status, setStatus] = useState<EstopStatus>({ active: false });
  const [reasonDraft, setReasonDraft] = useState<string>('');
  const [confirming, setConfirming] = useState<boolean>(false);
  const [busy, setBusy] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    setError(null);
    try {
      const res = await getEstopStatus();
      if (res && typeof res.active === 'boolean') {
        setStatus(res);
      }
    } catch (err) {
      const msg = formatErr(err, 'Could not query E-STOP status.');
      console.error('[GlobalEstopControl] Failed to fetch E-STOP status:', err);
      setError(msg);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;

    try {
      if (typeof listen === 'function') {
        void Promise.resolve(
          listen<Partial<EstopStatus>>('kite:estop-changed', (event) => {
            if (cancelled) return;
            const payload = event?.payload;
            if (payload && typeof payload.active === 'boolean') {
              setStatus({
                active: payload.active,
                reason: payload.reason ?? null,
                activatedAtUnixMs: payload.activatedAtUnixMs ?? null,
                activatedBy: payload.activatedBy ?? null,
              });
              setConfirming(false);
            } else {
              void loadStatus();
            }
          }),
        )
          .then((fn) => {
            if (cancelled) {
              if (typeof fn === 'function') fn();
            } else {
              unlisten = fn;
            }
          })
          .catch((err) => {
            console.warn('[GlobalEstopControl] Event subscription unavailable:', err);
          });
      }
    } catch (err) {
      console.warn('[GlobalEstopControl] Could not attach E-STOP listener:', err);
    }

    return () => {
      cancelled = true;
      if (typeof unlisten === 'function') {
        try {
          unlisten();
        } catch (err) {
          console.warn('[GlobalEstopControl] Error during unlisten cleanup:', err);
        }
      }
    };
  }, [loadStatus]);

  const handleActivate = async () => {
    setBusy(true);
    setConfirming(false);
    setError(null);
    try {
      const trimmed = reasonDraft.trim();
      const next = await activateEstop(
        trimmed || 'Emergency stop triggered from desktop governance control',
        'user',
      );
      setStatus(next);
      setReasonDraft('');
    } catch (err) {
      const msg = formatErr(err, 'Could not activate E-STOP.');
      console.error('[GlobalEstopControl] Activate E-STOP failed:', err);
      setError(msg);
    } finally {
      setBusy(false);
    }
  };

  const handleResume = async () => {
    setBusy(true);
    setConfirming(false);
    setError(null);
    try {
      const next = await resumeEstop();
      setStatus(next);
    } catch (err) {
      const msg = formatErr(err, 'Could not resume from E-STOP.');
      console.error('[GlobalEstopControl] Resume E-STOP failed:', err);
      setError(msg);
    } finally {
      setBusy(false);
    }
  };

  if (bannerOnly && !status.active) {
    return null;
  }

  return (
    <div
      className={`gov-estop${bannerOnly ? ' gov-estop--banner-only' : ''}`}
      data-estop-active={status.active ? 'true' : 'false'}
    >
      {!bannerOnly ? (
        <div className="gov-estop__bar">
          {!compact && !status.active ? (
            <input
              type="text"
              className="gov-estop__reason-input"
              aria-label="E-STOP reason (optional)"
              placeholder="Optional stop reason..."
              value={reasonDraft}
              disabled={busy}
              onChange={(e) => setReasonDraft(e.currentTarget.value)}
            />
          ) : null}

          {!status.active && confirmBeforeActivate && confirming ? (
            <div className="gov-estop__confirm-group" role="group" aria-label="Confirm emergency stop">
              <button
                type="button"
                className="gov-estop__trigger gov-estop__trigger--active"
                aria-label="Confirm E-STOP"
                disabled={busy}
                onClick={() => void handleActivate()}
              >
                <OctagonAlert size={13} aria-hidden="true" />
                <span>{busy ? 'Stopping...' : 'Confirm E-STOP'}</span>
              </button>
              <button
                type="button"
                className="gov-btn-sm"
                aria-label="Cancel E-STOP"
                disabled={busy}
                onClick={() => setConfirming(false)}
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              className={`gov-estop__trigger${status.active ? ' gov-estop__trigger--active' : ''}`}
              aria-pressed={status.active}
              aria-label={status.active ? 'E-STOP Active' : 'Activate E-STOP'}
              disabled={busy || status.active}
              onClick={() => {
                if (confirmBeforeActivate) {
                  setConfirming(true);
                } else {
                  void handleActivate();
                }
              }}
            >
              <OctagonAlert size={13} aria-hidden="true" />
              <span>{status.active ? 'E-STOP ACTIVE' : 'E-STOP'}</span>
            </button>
          )}
        </div>
      ) : null}

      {status.active ? (
        <div
          className="gov-estop__banner"
          role="alert"
          aria-live="assertive"
          aria-label="Global Emergency Stop Active"
        >
          <div className="gov-estop__banner-copy">
            <span className="gov-estop__banner-title">
              <ShieldAlert size={14} aria-hidden="true" />
              Global Emergency Stop Active
            </span>
            <p className="gov-estop__banner-reason">
              {status.reason || 'All proactive routines and background agent dispatches are paused.'}
              {status.activatedAtUnixMs ? ` · ${formatRelativeAge(status.activatedAtUnixMs)}` : ''}
              {status.activatedBy ? ` · by ${status.activatedBy}` : ''}
            </p>
          </div>
          <button
            type="button"
            className="gov-btn-sm gov-btn--primary"
            disabled={busy}
            onClick={() => void handleResume()}
          >
            <Play size={12} aria-hidden="true" />
            {busy ? 'Resuming...' : 'Resume'}
          </button>
        </div>
      ) : null}

      {!bannerOnly && error ? (
        <div className="gov-alert gov-alert--error" role="alert">
          <span className="gov-alert__msg">{error}</span>
          <div className="gov-header__actions">
            <button type="button" className="gov-btn-xs" onClick={() => void loadStatus()}>
              Retry
            </button>
            <button type="button" className="gov-btn-xs" onClick={() => setError(null)}>
              Dismiss
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
};
