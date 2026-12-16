import { invokeCommand, invokeFlatCommand, isTauriEnvironment } from './core';

export type HarnessHost =
  | 'antigravity'
  | 'claude'
  | 'opencode'
  | 'cursor'
  | 'codex'
  | 'gemini'
  | 'copilot'
  | 'grok';

export const HARNESS_HOSTS: readonly HarnessHost[] = [
  'antigravity',
  'claude',
  'opencode',
  'cursor',
  'codex',
  'gemini',
  'copilot',
  'grok',
] as const;

export const HARNESS_HOST_DISPLAY_NAMES: Record<HarnessHost, string> = {
  antigravity: 'Antigravity',
  claude: 'Claude Code',
  opencode: 'OpenCode',
  cursor: 'Cursor',
  codex: 'Codex',
  gemini: 'Gemini CLI',
  copilot: 'Copilot CLI',
  grok: 'Grok',
};

export type HarnessComponent =
  | 'memory_mcp'
  | 'always_on_rules'
  | 'hooks'
  | 'permission_guardrails';

export type HarnessProfile = 'economic' | 'balanced' | 'deep_audit';

export type HarnessProfileInput = HarnessProfile | 'deep-audit';

export type PlanActionKind = 'create' | 'update' | 'disable' | 'skip';

export interface HarnessOptionsInput {
  hosts?: HarnessHost[];
  components?: HarnessComponent[];
  profile?: HarnessProfileInput;
  replaceExternalMemory?: boolean;
  includePermissionGuardrails?: boolean;
  kiteBin?: string;
  memoryHttpUrl?: string | null;
  memoryHttpToken?: string | null;
}

export interface HarnessMigrateOptionsInput extends HarnessOptionsInput {
  dbPath?: string | null;
  targetProjectKey?: string | null;
}

export interface HarnessPlanAction {
  host: HarnessHost;
  component: HarnessComponent;
  kind: PlanActionKind;
  path: string;
  summary: string;
  diffPreview: string | null;
  currentBytes: number;
  desiredBytes: number;
}

export interface RuleFileStat {
  path: string;
  bytes: number;
  estimatedTokens: number;
  managedByKite: boolean;
}

export interface HostRuleBudget {
  host: HarnessHost;
  ruleDir: string;
  totalBytes: number;
  estimatedTokens: number;
  warningThresholdBytes: number;
  overBudgetThresholdBytes: number;
  warning: boolean;
  overBudget: boolean;
  files: RuleFileStat[];
}

export interface HarnessPlan {
  detectedHosts: HarnessHost[];
  targetHosts: HarnessHost[];
  profile: HarnessProfile;
  replaceExternalMemory: boolean;
  actions: HarnessPlanAction[];
  ruleBudgets: HostRuleBudget[];
  createCount: number;
  updateCount: number;
  disableCount: number;
  skipCount: number;
  hasChanges: boolean;
  warnings: string[];
}

export interface BackupFileEntry {
  index: number;
  host: HarnessHost;
  action: PlanActionKind;
  targetPath: string;
  backupFile: string | null;
  existed: boolean;
  sha256Before: string | null;
  sha256After: string | null;
}

export interface BackupManifest {
  backupId: string;
  createdAt: number;
  homeDir: string;
  profile: HarnessProfile;
  replaceExternalMemory: boolean;
  reason: string;
  files: BackupFileEntry[];
}

export interface HarnessBackupsResponse {
  count: number;
  backups: BackupManifest[];
}

export interface ApplyReport {
  backupId: string | null;
  appliedCount: number;
  createdCount: number;
  updatedCount: number;
  disabledCount: number;
  skippedCount: number;
  plan: HarnessPlan;
}

export interface RollbackReport {
  backupId: string;
  restoredFiles: string[];
  removedFiles: string[];
  skippedFiles: string[];
}

export interface ProfileApplyReport {
  profile: HarnessProfile;
  scope: string;
  updatedKeys: Array<[string, string]>;
  resolvedConfig: Record<string, unknown>;
  recommendedOptions: {
    hosts: HarnessHost[];
    components: HarnessComponent[];
    profile: HarnessProfile;
    replaceExternalMemory: boolean;
    includePermissionGuardrails: boolean;
    kiteBin: string;
    memoryHttpUrl: string | null;
    memoryHttpToken: string | null;
  };
}

export interface CutoverPreflight {
  dbPath: string | null;
  dbExists: boolean;
  dbBytes: number;
  discoveredProjects: string[];
  observationCount: number;
  sessionCount: number;
  relationCount: number;
  promptCount: number;
  harnessPlan: HarnessPlan;
  warnings: string[];
}

export interface CutoverReport {
  dbPath: string;
  importedProjects: string[];
  importedObservations: number;
  skippedObservations: number;
  importedSessions: number;
  importedRelations: number;
  redactedCount: number;
  verifiedObservationCount: number;
  backupId: string | null;
  applyReport: ApplyReport;
}

export interface HarnessDoctorCheck {
  name: string;
  status: 'ok' | 'warn' | 'fail' | string;
  latencyMs: number;
  detail: string;
}

export interface HarnessDoctorReport {
  ok: boolean;
  detectedHosts: HarnessHost[];
  ruleBudgets: HostRuleBudget[];
  checks: HarnessDoctorCheck[];
}

export function normalizeHarnessProfile(profile?: HarnessProfileInput | null): HarnessProfile {
  if (profile === 'economic') return 'economic';
  if (profile === 'deep_audit' || profile === 'deep-audit') return 'deep_audit';
  return 'balanced';
}

export type HarnessHostStatus = 'connected' | 'needs_sync' | 'split_brain' | 'not_detected';

export interface HarnessHostMatrixRow {
  host: HarnessHost;
  displayName: string;
  detected: boolean;
  status: HarnessHostStatus;
  mcpWired: boolean;
  budget: HostRuleBudget | null;
}

export function deriveHarnessHostMatrix(
  doctor: HarnessDoctorReport | null,
  plan: HarnessPlan | null
): HarnessHostMatrixRow[] {
  const detectedSet = new Set<HarnessHost>(doctor?.detectedHosts ?? plan?.detectedHosts ?? []);
  const splitBrainSet = new Set<HarnessHost>();
  const missingMcpSet = new Set<HarnessHost>();

  const splitCheck = doctor?.checks.find((c) => c.name === 'split_brain_external_memory');
  if (splitCheck && splitCheck.status !== 'ok') {
    const lower = splitCheck.detail.toLowerCase();
    for (const host of HARNESS_HOSTS) {
      if (lower.includes(`${host}:`)) splitBrainSet.add(host);
    }
  }

  const mcpCheck = doctor?.checks.find((c) => c.name === 'kite_memory_mcp_wired');
  if (mcpCheck && mcpCheck.status !== 'ok') {
    const marker = 'missing kite-memory mcp on:';
    const lower = mcpCheck.detail.toLowerCase();
    const idx = lower.indexOf(marker);
    if (idx !== -1) {
      const tail = lower.slice(idx + marker.length);
      for (const host of HARNESS_HOSTS) {
        if (tail.includes(HARNESS_HOST_DISPLAY_NAMES[host].toLowerCase()) || tail.includes(host)) {
          missingMcpSet.add(host);
        }
      }
    }
  }

  const budgetByHost = new Map<HarnessHost, HostRuleBudget>();
  for (const item of plan?.ruleBudgets ?? []) budgetByHost.set(item.host, item);
  for (const item of doctor?.ruleBudgets ?? []) budgetByHost.set(item.host, item);

  return HARNESS_HOSTS.map((host) => {
    const detected = detectedSet.has(host);
    const hostActions = (plan?.actions ?? []).filter((a) => a.host === host);
    const hasPendingChanges = hostActions.some((a) => a.kind !== 'skip');
    const hasMcpPending = hostActions.some((a) => a.component === 'memory_mcp' && a.kind !== 'skip');
    const mcpWired = detected && !missingMcpSet.has(host) && !hasMcpPending;
    let status: HarnessHostStatus = 'not_detected';
    if (detected) {
      if (splitBrainSet.has(host)) status = 'split_brain';
      else if (hasPendingChanges || !mcpWired) status = 'needs_sync';
      else status = 'connected';
    }
    return {
      host,
      displayName: HARNESS_HOST_DISPLAY_NAMES[host],
      detected,
      status,
      mcpWired,
      budget: budgetByHost.get(host) ?? null,
    };
  });
}

function trimOptional(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function buildHarnessOptionsPayload(options?: HarnessOptionsInput): Record<string, unknown> {
  if (!options) return {};
  const payload: Record<string, unknown> = {};
  if (Array.isArray(options.hosts) && options.hosts.length > 0) {
    payload.hosts = options.hosts;
  }
  if (Array.isArray(options.components) && options.components.length > 0) {
    payload.components = options.components;
  }
  if (options.profile) {
    payload.profile = normalizeHarnessProfile(options.profile);
  }
  if (typeof options.replaceExternalMemory === 'boolean') {
    payload.replaceExternalMemory = options.replaceExternalMemory;
  }
  if (typeof options.includePermissionGuardrails === 'boolean') {
    payload.includePermissionGuardrails = options.includePermissionGuardrails;
  }
  const kiteBin = trimOptional(options.kiteBin);
  if (kiteBin) {
    payload.kiteBin = kiteBin;
  }
  const memoryHttpUrl = trimOptional(options.memoryHttpUrl);
  if (memoryHttpUrl) {
    payload.memoryHttpUrl = memoryHttpUrl;
  }
  const memoryHttpToken = trimOptional(options.memoryHttpToken);
  if (memoryHttpToken) {
    payload.memoryHttpToken = memoryHttpToken;
  }
  return payload;
}

function emptyHarnessPlan(profile: HarnessProfile = 'balanced', replaceExternalMemory = false): HarnessPlan {
  return {
    detectedHosts: [],
    targetHosts: [],
    profile,
    replaceExternalMemory,
    actions: [],
    ruleBudgets: [],
    createCount: 0,
    updateCount: 0,
    disableCount: 0,
    skipCount: 0,
    hasChanges: false,
    warnings: [],
  };
}

function emptyApplyReport(profile: HarnessProfile = 'balanced', replaceExternalMemory = false): ApplyReport {
  return {
    backupId: null,
    appliedCount: 0,
    createdCount: 0,
    updatedCount: 0,
    disabledCount: 0,
    skippedCount: 0,
    plan: emptyHarnessPlan(profile, replaceExternalMemory),
  };
}

export async function planHarness(options?: HarnessOptionsInput): Promise<HarnessPlan> {
  const profile = normalizeHarnessProfile(options?.profile);
  if (!isTauriEnvironment()) {
    return emptyHarnessPlan(profile, Boolean(options?.replaceExternalMemory));
  }
  return invokeCommand<HarnessPlan>('harness_plan', buildHarnessOptionsPayload(options));
}

export async function applyHarness(options?: HarnessOptionsInput): Promise<ApplyReport> {
  const profile = normalizeHarnessProfile(options?.profile);
  if (!isTauriEnvironment()) {
    return emptyApplyReport(profile, Boolean(options?.replaceExternalMemory));
  }
  return invokeCommand<ApplyReport>('harness_apply', buildHarnessOptionsPayload(options));
}

export async function syncHarness(options?: HarnessOptionsInput): Promise<ApplyReport> {
  const profile = normalizeHarnessProfile(options?.profile);
  if (!isTauriEnvironment()) {
    return emptyApplyReport(profile, Boolean(options?.replaceExternalMemory));
  }
  return invokeCommand<ApplyReport>('harness_sync', buildHarnessOptionsPayload(options));
}

export async function listHarnessBackups(): Promise<BackupManifest[]> {
  if (!isTauriEnvironment()) {
    return [];
  }
  const res = await invokeFlatCommand<HarnessBackupsResponse | BackupManifest[]>('harness_list_backups', {});
  if (Array.isArray(res)) {
    return res;
  }
  return Array.isArray(res?.backups) ? res.backups : [];
}

export async function rollbackHarnessBackup(backupId: string): Promise<RollbackReport> {
  const trimmed = backupId.trim();
  if (!isTauriEnvironment()) {
    return {
      backupId: trimmed,
      restoredFiles: [],
      removedFiles: [],
      skippedFiles: [],
    };
  }
  return invokeFlatCommand<RollbackReport>('harness_rollback', { backupId: trimmed });
}

export async function runHarnessDoctor(cwd?: string | null): Promise<HarnessDoctorReport> {
  if (!isTauriEnvironment()) {
    return {
      ok: true,
      detectedHosts: [],
      ruleBudgets: [],
      checks: [],
    };
  }
  const trimmedCwd = trimOptional(cwd);
  return invokeFlatCommand<HarnessDoctorReport>(
    'harness_doctor',
    trimmedCwd ? { cwd: trimmedCwd } : {}
  );
}

export async function setHarnessProfile(
  profile: HarnessProfileInput,
  cwd?: string | null
): Promise<ProfileApplyReport> {
  const normalized = normalizeHarnessProfile(profile);
  if (!isTauriEnvironment()) {
    return {
      profile: normalized,
      scope: 'global',
      updatedKeys: [],
      resolvedConfig: {},
      recommendedOptions: {
        hosts: [],
        components: [],
        profile: normalized,
        replaceExternalMemory: false,
        includePermissionGuardrails: false,
        kiteBin: 'kite',
        memoryHttpUrl: null,
        memoryHttpToken: null,
      },
    };
  }
  const trimmedCwd = trimOptional(cwd);
  return invokeFlatCommand<ProfileApplyReport>(
    'harness_set_profile',
    trimmedCwd ? { profile: normalized, cwd: trimmedCwd } : { profile: normalized }
  );
}

export async function preflightHarnessCutover(dbPath?: string | null): Promise<CutoverPreflight> {
  if (!isTauriEnvironment()) {
    return {
      dbPath: trimOptional(dbPath) ?? null,
      dbExists: false,
      dbBytes: 0,
      discoveredProjects: [],
      observationCount: 0,
      sessionCount: 0,
      relationCount: 0,
      promptCount: 0,
      harnessPlan: emptyHarnessPlan('balanced', true),
      warnings: [],
    };
  }
  const trimmedPath = trimOptional(dbPath);
  return invokeFlatCommand<CutoverPreflight>(
    'harness_cutover_preflight',
    trimmedPath ? { dbPath: trimmedPath } : {}
  );
}

export async function migrateHarnessMemory(
  options?: HarnessMigrateOptionsInput
): Promise<CutoverReport> {
  const profile = normalizeHarnessProfile(options?.profile);
  if (!isTauriEnvironment()) {
    return {
      dbPath: trimOptional(options?.dbPath) ?? '',
      importedProjects: [],
      importedObservations: 0,
      skippedObservations: 0,
      importedSessions: 0,
      importedRelations: 0,
      redactedCount: 0,
      verifiedObservationCount: 0,
      backupId: null,
      applyReport: emptyApplyReport(profile, true),
    };
  }
  const payload = buildHarnessOptionsPayload(options);
  const dbPath = trimOptional(options?.dbPath);
  if (dbPath) {
    payload.dbPath = dbPath;
  }
  const targetProjectKey = trimOptional(options?.targetProjectKey);
  if (targetProjectKey) {
    payload.targetProjectKey = targetProjectKey;
  }
  return invokeCommand<CutoverReport>('harness_migrate_memory', payload);
}
