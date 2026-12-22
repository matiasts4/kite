export type RoutineTriggerType = 'schedule' | 'cron' | 'webhook' | 'event' | 'manual' | 'on_session_open';
export type RoutinePermissionMode = 'readOnly' | 'auto' | 'fullAccess';
export type RoutinePrecheckExpect = 'zero' | 'nonzero';
export type RoutineMode = 'standard' | 'look_around' | 'watch_pr' | 'safe_background';
export type SafeBackgroundPreset = 'commit_safety' | 'reference_cleanup' | 'daily_commits' | 'custom';
export type RoutineIsolationMode = 'none' | 'worktree';
export type RoutineCommitPolicy = 'none' | 'local_only_guarded';
export type RoutineSensitiveApprovalPolicy = 'inherit_strict' | 'always_ask';
export type RoutineEventKind =
  | 'on_git_commit'
  | 'on_branch_change'
  | 'on_task_state_change'
  | 'on_teammate_message'
  | 'on_routine_complete'
  | 'on_session_open'
  | 'on_github_pr_review_requested'
  | 'on_github_ci_failed'
  | 'on_github_pr_merged'
  | 'on_github_issue_opened';

export type RoutineOutputAction =
  | 'notify_desktop'
  | 'announce_via_argos'
  | 'create_kite_task_on_findings'
  | 'notify_teammate';

export type RoutineCadence =
  | { kind: 'interval'; seconds: number }
  | { kind: 'clock'; hour: number; minute: number; weekdays: number[] | null }
  | { kind: 'cron'; expr: string }
  | { kind: 'event'; eventKind: RoutineEventKind; debounceSecs?: number; sourceRoutineId?: string | null }
  | { kind: 'on_session_open' };

export interface RoutineRunRecord {
  runId: string;
  routineId: string;
  agentId: string;
  triggerKind: string;
  status: 'running' | 'succeeded' | 'failed' | 'skipped' | 'cancelled' | 'quiet' | 'waiting_approval' | string;
  startedAtUnixMs: number;
  finishedAtUnixMs: number | null;
  threadId: string | null;
  summary: string | null;
  changedFilesCount: number;
  retryAttempt: number;
  error: string | null;
  worktreeBranch?: string | null;
  worktreePath?: string | null;
  commitSha?: string | null;
  approvalItemId?: string | null;
}

export interface RoutineItem {
  id: string;
  agentId: string;
  name: string;
  prompt: string;
  cadence: RoutineCadence;
  enabled: boolean;
  author: 'builder' | 'agent' | { kind: string } | string;
  workspaceId: string | null;
  createdAtUnixMs: number;
  nextRunAtUnixMs: number;
  lastRunAtUnixMs: number | null;
  lastRunThreadId: string | null;
  lastError: string | null;
  permissionMode?: RoutinePermissionMode;
  triggerType?: RoutineTriggerType;
  maxRetries?: number;
  outputActions?: RoutineOutputAction[];
  notifyTeammateId?: string | null;
  precheckCommand?: string | null;
  precheckExpect?: RoutinePrecheckExpect;
  oneShot?: boolean;
  once?: boolean;
  onceCompletedReason?: string | null;
  linkedItemId?: string | null;
  deadlineUnixMs?: number | null;
  routineMode?: RoutineMode | null;
  backgroundPreset?: SafeBackgroundPreset | null;
  isolationMode?: RoutineIsolationMode | null;
  linkedSkillRefs?: string[];
  commitPolicy?: RoutineCommitPolicy | null;
  sensitiveApprovalPolicy?: RoutineSensitiveApprovalPolicy | null;
  lastRunStatus?: string | null;
  pendingApprovalItemId?: string | null;
  nodeId?: string | null;
  budgetPolicy?: {
    maxTokensPerDay?: number | null;
    maxWallTimeSecs?: number | null;
    maxRunsPerDay?: number | null;
    circuitBreakerThreshold: number;
  } | null;
}

export interface RoutineAgentRevision {
  agentId: string;
  revision: string;
}

export interface RoutineRunNowAvailability {
  available: boolean;
  reason: string;
}

export interface RoutineCollection {
  schemaVersion: number;
  routines: RoutineItem[];
  agentRevisions: RoutineAgentRevision[];
  runNowAvailability: RoutineRunNowAvailability;
}

export interface CadencePreset {
  id: string;
  label: string;
  title: string;
  cadence: RoutineCadence;
}

export interface RoutineDraft {
  name: string;
  prompt: string;
  agentId: string;
  triggerType: RoutineTriggerType;
  cadence: RoutineCadence;
  workspaceId: string | null;
  permissionMode?: RoutinePermissionMode;
  maxRetries?: number;
  outputActions?: RoutineOutputAction[];
  notifyTeammateId?: string | null;
  precheckCommand?: string | null;
  precheckExpect?: RoutinePrecheckExpect;
  oneShot?: boolean;
  once?: boolean;
  onceCompletedReason?: string | null;
  linkedItemId?: string | null;
  deadlineUnixMs?: number | null;
  nodeId?: string | null;
  budgetPolicy?: {
    maxTokensPerDay?: number | null;
    maxWallTimeSecs?: number | null;
    maxRunsPerDay?: number | null;
    circuitBreakerThreshold: number;
  } | null;
  routineMode?: RoutineMode | null;
  backgroundPreset?: SafeBackgroundPreset | null;
  isolationMode?: RoutineIsolationMode | null;
  linkedSkillRefs?: string[];
  commitPolicy?: RoutineCommitPolicy | null;
  sensitiveApprovalPolicy?: RoutineSensitiveApprovalPolicy | null;
}
