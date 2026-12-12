import { invokeCommand } from './core';

export interface DoctorFinding {
  severity: 'info' | 'warning' | 'error' | string;
  code: string;
  agentId?: string | null;
  agentName?: string | null;
  message: string;
  autoFixable: boolean;
}

export interface ReconcileActionItem {
  agentId: string;
  agentName: string;
  lane: 'auto_applied' | 'staged_for_review' | 'skipped' | string;
  targetKind: string;
  targetId: string;
  summary: string;
}

export interface ReconcileReport {
  contractVersion: number;
  appVersion: string;
  dryRun: boolean;
  backupPath?: string | null;
  agentsChecked: number;
  autoAppliedCount: number;
  stagedCount: number;
  oddEntriesPurged: number;
  orphansFound: number;
  orphansCleaned: number;
  actions: ReconcileActionItem[];
  doctorFindings: DoctorFinding[];
}

export interface RunReconcileRequest {
  dryRun?: boolean;
  agentId?: string;
  cleanupOrphans?: boolean;
  fixDoctorIssues?: boolean;
  createBackup?: boolean;
}

export async function inspectAgentReconciliation(
  req?: RunReconcileRequest,
): Promise<ReconcileReport> {
  return invokeCommand<ReconcileReport>(
    'inspect_agent_reconciliation',
    req ? { ...req } : {},
  );
}

export async function runAgentReconciliation(
  req?: RunReconcileRequest,
): Promise<ReconcileReport> {
  return invokeCommand<ReconcileReport>(
    'run_agent_reconciliation',
    req ? { ...req } : {},
  );
}
