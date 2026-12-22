import type { RemoteNodeInfo } from '../../../lib/ipc/remote';
import type {
  RoutineEventKind,
  RoutineOutputAction,
  RoutinePermissionMode,
} from './types';

export interface RoutineBudgetPolicy {
  maxTokensPerDay?: number | null;
  maxWallTimeSecs?: number | null;
  maxRunsPerDay?: number | null;
  circuitBreakerThreshold: number;
}

export const DEFAULT_MAX_TOKENS_PER_DAY = 500000;
export const DEFAULT_MAX_RUNS_PER_DAY = 24;
export const DEFAULT_MAX_WALL_TIME_SECS = 1800;
export const DEFAULT_CIRCUIT_BREAKER_THRESHOLD = 3;

export function getNodeStatusColor(status: RemoteNodeInfo['status'] | string | undefined): string {
  if (status === 'connected') return 'var(--status-running)';
  if (status === 'error') return 'var(--status-failed)';
  if (status === 'connecting' || status === 'reconnecting') {
    return 'var(--warning-text, var(--accent))';
  }
  return 'var(--text-secondary)';
}

export function getNodeStatusMessageKey(
  status: RemoteNodeInfo['status'] | string | undefined,
):
  | 'editorExecutionHostStatusConnected'
  | 'editorExecutionHostStatusConnecting'
  | 'editorExecutionHostStatusReconnecting'
  | 'editorExecutionHostStatusError'
  | 'editorExecutionHostStatusDisconnected' {
  switch (status) {
    case 'connected':
      return 'editorExecutionHostStatusConnected';
    case 'connecting':
      return 'editorExecutionHostStatusConnecting';
    case 'reconnecting':
      return 'editorExecutionHostStatusReconnecting';
    case 'error':
      return 'editorExecutionHostStatusError';
    default:
      return 'editorExecutionHostStatusDisconnected';
  }
}

export type RemoteNodeWithPolicy = RemoteNodeInfo & {
  allowAutomations?: boolean;
  hostProfile?: (NonNullable<RemoteNodeInfo['hostProfile']> & {
    automationsEnabled?: boolean;
  }) | null;
};

export function isNodeEligibleForAutomations(node: RemoteNodeInfo): boolean {
  const policyNode = node as RemoteNodeWithPolicy;
  return (
    policyNode.allowAutomations === true &&
    policyNode.hostProfile?.automationsEnabled !== false
  );
}

export function toDatetimeLocalValue(timestampMs?: number | null): string {
  if (!timestampMs || !Number.isFinite(timestampMs)) return '';
  const d = new Date(timestampMs);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromDatetimeLocalValue(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = new Date(trimmed).getTime();
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function routinePermissionFromAgentMode(mode?: string | null): RoutinePermissionMode {
  const norm = (mode || '').trim().toLowerCase();
  if (norm === 'readonly' || norm === 'read-only' || norm === 'read_only' || norm === 'plan') {
    return 'readOnly';
  }
  if (norm === 'acceptedits' || norm === 'accept-edits' || norm === 'accept_edits' || norm === 'auto') {
    return 'auto';
  }
  return 'fullAccess';
}

export const CRON_PRESETS = [
  { id: 'cron-15m', label: 'Every 15m (UTC)', expr: '*/15 * * * *' },
  { id: 'cron-weekdays-9', label: 'Weekdays 09:00 UTC', expr: '0 9 * * 1-5' },
  { id: 'cron-daily-midnight', label: 'Daily 00:00 UTC', expr: '0 0 * * *' },
];

export const ROUTINE_EVENT_OPTIONS: Array<{ value: RoutineEventKind; label: string }> = [
  { value: 'on_git_commit', label: 'Git commit (on_git_commit)' },
  { value: 'on_branch_change', label: 'Branch change (on_branch_change)' },
  { value: 'on_task_state_change', label: 'Kite Task state change (on_task_state_change)' },
  { value: 'on_teammate_message', label: 'Teammate inbox message (on_teammate_message)' },
  { value: 'on_routine_complete', label: 'Chained routine completion (on_routine_complete)' },
  { value: 'on_session_open', label: 'Session open (on_session_open · 4h cooldown)' },
  { value: 'on_github_pr_review_requested', label: 'GitHub PR review requested (on_github_pr_review_requested)' },
  { value: 'on_github_ci_failed', label: 'GitHub CI failed (on_github_ci_failed)' },
  { value: 'on_github_pr_merged', label: 'GitHub PR merged (on_github_pr_merged)' },
  { value: 'on_github_issue_opened', label: 'GitHub issue opened (on_github_issue_opened)' },
];

export const OUTPUT_ACTION_OPTIONS: Array<{ id: RoutineOutputAction; label: string }> = [
  { id: 'notify_desktop', label: 'Desktop notification' },
  { id: 'announce_via_argos', label: 'Announce via Argos' },
  { id: 'create_kite_task_on_findings', label: 'Create Kite Task on findings' },
  { id: 'notify_teammate', label: 'Notify teammate' },
];

export const CANONICAL_CADENCE_PRESETS = [
  { id: 'every-hour', label: 'Every hour', cadence: { kind: 'interval' as const, seconds: 3600 } },
  { id: 'daily-nine', label: 'Every day at 9:00', cadence: { kind: 'clock' as const, hour: 9, minute: 0, weekdays: null } },
  { id: 'weekdays-nine', label: 'Weekdays at 9:00', cadence: { kind: 'clock' as const, hour: 9, minute: 0, weekdays: [2, 3, 4, 5, 6] } },
  { id: 'every-fifteen', label: 'Every 15 minutes', cadence: { kind: 'interval' as const, seconds: 900 } },
  { id: 'every-six-hours', label: 'Every 6 hours', cadence: { kind: 'interval' as const, seconds: 21600 } },
  { id: 'daily-midnight', label: 'Every day at midnight', cadence: { kind: 'clock' as const, hour: 0, minute: 0, weekdays: null } },
];
