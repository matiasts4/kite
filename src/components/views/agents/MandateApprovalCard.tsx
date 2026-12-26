import React, { useEffect, useState } from 'react';
import {
  approveMandate,
  rejectMandate,
  type MandateRecord,
  type MandateStatus,
  type WorkLane,
} from '../../../lib/ipc/mandates';
import './mandates.css';

const LANE_LABELS: Record<WorkLane, string> = {
  free: 'Free lane',
  proposal: 'Proposal',
  builder: 'Builder mandate',
};

const STATUS_LABELS: Record<MandateStatus, string> = {
  proposed: 'Proposed',
  active: 'Active',
  paused_budget: 'Paused (Budget)',
  ready: 'Ready',
  merged: 'Merged',
  canceled: 'Canceled',
};

function readStr(obj: Record<string, unknown>, camel: string, snake: string): string | null {
  const val = obj[camel] ?? obj[snake];
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readNum(obj: Record<string, unknown>, camel: string, snake: string, fallback = 0): number {
  const val = obj[camel] ?? obj[snake];
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  return fallback;
}

function normalizeLane(raw: string | null): WorkLane {
  if (raw === 'free' || raw === 'proposal' || raw === 'builder') return raw;
  return 'proposal';
}

function normalizeStatus(raw: string | null): MandateStatus {
  if (
    raw === 'proposed' ||
    raw === 'active' ||
    raw === 'paused_budget' ||
    raw === 'ready' ||
    raw === 'merged' ||
    raw === 'canceled'
  ) {
    return raw;
  }
  return 'proposed';
}

/**
 * Normalizes desktop, mobile RPC, or voice-card mandate JSON payloads into a typed `MandateRecord`.
 */
export function normalizeMandatePayload(raw: unknown): MandateRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const id = readStr(obj, 'id', 'id');
  const title = readStr(obj, 'title', 'title');
  const scope = readStr(obj, 'scope', 'scope');
  if (!id || !title || !scope) {
    return null;
  }
  return {
    id,
    title,
    scope,
    lane: normalizeLane(readStr(obj, 'lane', 'lane')),
    linkedOdd: readStr(obj, 'linkedOdd', 'linked_odd'),
    budgetTokens: Math.max(0, readNum(obj, 'budgetTokens', 'budget_tokens', 0)),
    budgetMinutes: Math.max(0, readNum(obj, 'budgetMinutes', 'budget_minutes', 0)),
    budgetUsd: Math.max(0, readNum(obj, 'budgetUsd', 'budget_usd', 0)),
    spentTokens: Math.max(0, readNum(obj, 'spentTokens', 'spent_tokens', 0)),
    spentMinutes: Math.max(0, readNum(obj, 'spentMinutes', 'spent_minutes', 0)),
    spentUsd: Math.max(0, readNum(obj, 'spentUsd', 'spent_usd', 0)),
    host: readStr(obj, 'host', 'host') ?? 'local',
    worktreePath: readStr(obj, 'worktreePath', 'worktree_path'),
    worktreeBranch: readStr(obj, 'worktreeBranch', 'worktree_branch'),
    status: normalizeStatus(readStr(obj, 'status', 'status')),
    estimatedCostUsd: Math.max(0, readNum(obj, 'estimatedCostUsd', 'estimated_cost_usd', 0)),
    estimatedTokens: Math.max(0, readNum(obj, 'estimatedTokens', 'estimated_tokens', 0)),
    estimatedMinutes: Math.max(0, readNum(obj, 'estimatedMinutes', 'estimated_minutes', 0)),
    proposedByAgentId: readStr(obj, 'proposedByAgentId', 'proposed_by_agent_id'),
    approvedBy: readStr(obj, 'approvedBy', 'approved_by'),
    needsYouItemId: readStr(obj, 'needsYouItemId', 'needs_you_item_id'),
    createdAtUnixMs: readNum(obj, 'createdAtUnixMs', 'created_at_unix_ms', 0),
    updatedAtUnixMs: readNum(obj, 'updatedAtUnixMs', 'updated_at_unix_ms', 0),
  };
}

function formatError(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim()) return msg;
  }
  return 'Failed to update mandate.';
}

function computeBudgetPercent(mandate: MandateRecord): number {
  const ratios: number[] = [];
  if (mandate.budgetTokens > 0) {
    ratios.push(mandate.spentTokens / mandate.budgetTokens);
  }
  if (mandate.budgetMinutes > 0) {
    ratios.push(mandate.spentMinutes / mandate.budgetMinutes);
  }
  if (mandate.budgetUsd > 0) {
    ratios.push(mandate.spentUsd / mandate.budgetUsd);
  }
  if (ratios.length === 0) return 0;
  const maxRatio = Math.max(...ratios);
  return Math.max(0, Math.min(100, Math.round(maxRatio * 100)));
}

export interface MandateApprovalCardProps {
  mandate: MandateRecord;
  onAuthorized?: (mandate: MandateRecord) => void;
  onDeclined?: (mandate: MandateRecord) => void;
  onError?: (message: string) => void;
  onApproveOverride?: (mandate: MandateRecord) => Promise<MandateRecord>;
  onDeclineOverride?: (mandate: MandateRecord) => Promise<MandateRecord>;
}

export const MandateApprovalCard: React.FC<MandateApprovalCardProps> = ({
  mandate,
  onAuthorized,
  onDeclined,
  onError,
  onApproveOverride,
  onDeclineOverride,
}) => {
  const [current, setCurrent] = useState<MandateRecord>(mandate);
  const [busyAction, setBusyAction] = useState<'approve' | 'decline' | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setCurrent(mandate);
    setError(null);
    setBusyAction(null);
  }, [mandate]);

  const showProgress =
    current.status === 'active' ||
    current.status === 'paused_budget' ||
    current.status === 'ready';
  const showActions =
    current.status === 'proposed' || current.status === 'paused_budget';
  const budgetPercent = computeBudgetPercent(current);

  const handleAuthorize = async () => {
    if (busyAction) return;
    setBusyAction('approve');
    setError(null);
    try {
      const updated = onApproveOverride
        ? await onApproveOverride(current)
        : (await approveMandate({ id: current.id })).mandate;
      setCurrent(updated);
      onAuthorized?.(updated);
    } catch (err: unknown) {
      const message = formatError(err);
      console.warn('[MandateApprovalCard] Failed to authorize mandate:', err);
      setError(message);
      onError?.(message);
    } finally {
      setBusyAction(null);
    }
  };

  const handleDecline = async () => {
    if (busyAction) return;
    setBusyAction('decline');
    setError(null);
    try {
      const updated = onDeclineOverride
        ? await onDeclineOverride(current)
        : (await rejectMandate({ id: current.id })).mandate;
      setCurrent(updated);
      onDeclined?.(updated);
    } catch (err: unknown) {
      const message = formatError(err);
      console.warn('[MandateApprovalCard] Failed to decline mandate:', err);
      setError(message);
      onError?.(message);
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <section
      className={`mandate-card mandate-card--${current.status}`}
      aria-label={`Mandate: ${current.title}`}
      data-testid="mandate-approval-card"
    >
      <div className="mandate-card__main">
        <div className="mandate-card__header">
          <div className="mandate-card__badges">
            <span
              className={`mandate-card__status-dot mandate-card__status-dot--${current.status}`}
              aria-hidden="true"
            />
            <span className={`mandate-card__status-text mandate-card__status-text--${current.status}`}>
              {STATUS_LABELS[current.status]}
            </span>
            <span className={`mandate-card__badge mandate-card__badge--lane-${current.lane}`}>
              {LANE_LABELS[current.lane]}
            </span>
          </div>
          <span className="mandate-card__host">{current.host || 'local'}</span>
        </div>

        <h4 className="mandate-card__title">{current.title}</h4>
        <p className="mandate-card__scope">{current.scope}</p>

        <div className="mandate-card__meta-grid">
          {current.linkedOdd ? (
            <div className="mandate-card__meta-item">
              <span className="mandate-card__meta-label">ODD</span>
              <span className="mandate-card__meta-value">{current.linkedOdd}</span>
            </div>
          ) : null}
          <div className="mandate-card__meta-item">
            <span className="mandate-card__meta-label">Est. Cost</span>
            <span className="mandate-card__meta-value">
              ${current.estimatedCostUsd.toFixed(2)}
            </span>
          </div>
          <div className="mandate-card__meta-item">
            <span className="mandate-card__meta-label">Est. Time</span>
            <span className="mandate-card__meta-value">{current.estimatedMinutes} min</span>
          </div>
          <div className="mandate-card__meta-item">
            <span className="mandate-card__meta-label">Est. Tokens</span>
            <span className="mandate-card__meta-value">
              {current.estimatedTokens.toLocaleString('en-US')} tok
            </span>
          </div>
          {current.worktreeBranch ? (
            <div className="mandate-card__meta-item">
              <span className="mandate-card__meta-label">Branch</span>
              <span className="mandate-card__meta-value">{current.worktreeBranch}</span>
            </div>
          ) : null}
        </div>

        {showProgress ? (
          <div className="mandate-card__progress-wrap">
            <div className="mandate-card__progress-head">
              <span>
                Budget used: {current.spentTokens.toLocaleString('en-US')} /{' '}
                {current.budgetTokens.toLocaleString('en-US')} tok · {current.spentMinutes} /{' '}
                {current.budgetMinutes} min
              </span>
              <span>
                ${current.spentUsd.toFixed(2)} / ${current.budgetUsd.toFixed(2)} ({budgetPercent}%)
              </span>
            </div>
            <div
              className="mandate-card__progress-track"
              role="progressbar"
              aria-label="Mandate budget usage"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={budgetPercent}
            >
              <div
                className={`mandate-card__progress-fill${
                  current.status === 'paused_budget' ? ' mandate-card__progress-fill--paused' : ''
                }`}
                style={{ '--mandate-progress': `${budgetPercent}%` } as React.CSSProperties}
              />
            </div>
          </div>
        ) : null}

        {error ? (
          <p className="mandate-card__error" role="alert">
            {error}
          </p>
        ) : null}
      </div>

      {showActions ? (
        <div className="mandate-card__actions">
          <button
            type="button"
            className="secondary-button mandate-card__action-btn"
            disabled={busyAction !== null}
            onClick={() => void handleDecline()}
          >
            {busyAction === 'decline' ? 'Declining...' : 'Decline'}
          </button>
          <button
            type="button"
            className="primary-button mandate-card__action-btn"
            disabled={busyAction !== null}
            onClick={() => void handleAuthorize()}
          >
            {busyAction === 'approve'
              ? 'Authorizing...'
              : current.status === 'paused_budget'
                ? 'Resume Mandate'
                : 'Authorize Mandate'}
          </button>
        </div>
      ) : null}
    </section>
  );
};
