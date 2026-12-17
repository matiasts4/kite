import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HarnessSection } from './HarnessSection';
import { resetAllSettingsHydrationCachesForTest } from './settingsHydrationCache';
import {
  HARNESS_HOSTS,
  type ApplyReport,
  type BackupManifest,
  type CutoverPreflight,
  type CutoverReport,
  type HarnessDoctorReport,
  type HarnessPlan,
  type ProfileApplyReport,
  type RollbackReport,
} from '../../../lib/ipc/harness';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';

const SAMPLE_DOCTOR: HarnessDoctorReport = {
  ok: true,
  detectedHosts: ['antigravity', 'claude', 'cursor'],
  ruleBudgets: [
    {
      host: 'antigravity',
      ruleDir: '/home/dev/.gemini/rules',
      totalBytes: 8704,
      estimatedTokens: 2176,
      warningThresholdBytes: 24576,
      overBudgetThresholdBytes: 40960,
      warning: false,
      overBudget: false,
      files: [],
    },
    {
      host: 'claude',
      ruleDir: '/home/dev/.claude/rules',
      totalBytes: 28672,
      estimatedTokens: 7168,
      warningThresholdBytes: 24576,
      overBudgetThresholdBytes: 40960,
      warning: true,
      overBudget: false,
      files: [],
    },
    {
      host: 'cursor',
      ruleDir: '/home/dev/.cursor/rules',
      totalBytes: 45056,
      estimatedTokens: 11264,
      warningThresholdBytes: 24576,
      overBudgetThresholdBytes: 40960,
      warning: true,
      overBudget: true,
      files: [],
    },
  ],
  checks: [
    {
      name: 'kite_memory_mcp_wired',
      status: 'warn',
      latencyMs: 2,
      detail: 'wired on 2/3 host(s); missing kite-memory MCP on: Cursor',
    },
    {
      name: 'split_brain_external_memory',
      status: 'warn',
      latencyMs: 1,
      detail: '1 legacy external memory MCP entry(ies) active (claude:legacy_mem_mcp)',
    },
    {
      name: 'always_on_rule_budget',
      status: 'warn',
      latencyMs: 1,
      detail: 'above 24 KiB warning cap: Claude Code (28672 B)',
    },
  ],
};

const SAMPLE_PLAN: HarnessPlan = {
  detectedHosts: ['antigravity', 'claude', 'cursor'],
  targetHosts: ['antigravity', 'claude', 'cursor'],
  profile: 'balanced',
  replaceExternalMemory: false,
  actions: [
    {
      host: 'antigravity',
      component: 'always_on_rules',
      kind: 'skip',
      path: '/home/dev/.gemini/rules/kite-memory.md',
      summary: 'Already matches desired Kite Unified Memory rule',
      diffPreview: null,
      currentBytes: 3500,
      desiredBytes: 3500,
    },
    {
      host: 'cursor',
      component: 'memory_mcp',
      kind: 'create',
      path: '/home/dev/.cursor/mcp.json',
      summary: 'Wire kite-memory stdio MCP server',
      diffPreview: '+ "kite-memory": { "command": "kite" }',
      currentBytes: 0,
      desiredBytes: 180,
    },
  ],
  ruleBudgets: SAMPLE_DOCTOR.ruleBudgets,
  createCount: 1,
  updateCount: 0,
  disableCount: 0,
  skipCount: 1,
  hasChanges: true,
  warnings: [],
};

const SAMPLE_BACKUPS: BackupManifest[] = [
  {
    backupId: 'bk-20261215-001',
    createdAt: 1765810000,
    homeDir: '/home/dev',
    profile: 'balanced',
    replaceExternalMemory: false,
    reason: 'Transact sync across 3 host(s)',
    files: [
      {
        index: 0,
        host: 'cursor',
        action: 'create',
        targetPath: '/home/dev/.cursor/mcp.json',
        backupFile: null,
        existed: false,
        sha256Before: null,
        sha256After: 'abc123',
      },
    ],
  },
];

const SAMPLE_PREFLIGHT: CutoverPreflight = {
  dbPath: '/home/dev/.legacy-mem/memory.db',
  dbExists: true,
  dbBytes: 98304,
  discoveredProjects: ['kite', 'canto-ui'],
  observationCount: 128,
  sessionCount: 14,
  relationCount: 23,
  promptCount: 40,
  harnessPlan: {
    ...SAMPLE_PLAN,
    replaceExternalMemory: true,
    disableCount: 1,
  },
  warnings: [],
};

describe('HarnessSection & HarnessBackupDrawer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAllSettingsHydrationCachesForTest();
    resetAppLocaleForTests();
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('renders all 8 hosts, status badges, rule token budgets, and doctor summary', () => {
    render(
      <HarnessSection
        initialDoctor={SAMPLE_DOCTOR}
        initialPlan={SAMPLE_PLAN}
        initialBackups={SAMPLE_BACKUPS}
      />
    );

    expect(screen.getByTestId('harness-settings-section')).toBeInTheDocument();
    expect(screen.getByTestId('harness-doctor-summary')).toBeInTheDocument();
    expect(screen.getByTestId('harness-host-matrix')).toBeInTheDocument();
    expect(screen.getByTestId('harness-cutover-card')).toBeInTheDocument();

    for (const host of HARNESS_HOSTS) {
      expect(screen.getByTestId(`harness-host-card-${host}`)).toBeInTheDocument();
    }

    expect(screen.getByTestId('harness-host-status-antigravity')).toHaveTextContent('Connected');
    expect(screen.getByTestId('harness-host-status-claude')).toHaveTextContent('Split-Brain');
    expect(screen.getByTestId('harness-host-status-cursor')).toHaveTextContent('Needs Sync');
    expect(screen.getByTestId('harness-host-status-grok')).toHaveTextContent('Not Detected');

    expect(screen.getByTestId('harness-host-budget-antigravity')).toHaveTextContent('8.5 KB / 24 KB');
    expect(screen.getByTestId('harness-host-budget-claude')).toHaveTextContent('28.0 KB / 24 KB');
    expect(screen.getByTestId('harness-host-budget-cursor')).toHaveTextContent('44.0 KB / 24 KB');

    // Expand doctor checks
    fireEvent.click(screen.getByTestId('harness-doctor-checks-toggle'));
    expect(screen.getByText('kite_memory_mcp_wired')).toBeInTheDocument();
    expect(screen.getByText('split_brain_external_memory')).toBeInTheDocument();
  });

  it('switches environment profile, toggles guardrails, previews plan diff, and runs transactional sync', async () => {
    const onSetProfile = vi.fn<
      (profile: 'economic' | 'balanced' | 'deep_audit', cwd?: string | null) => Promise<ProfileApplyReport>
    >(async (profile) => ({
      profile,
      scope: 'global',
      updatedKeys: [],
      resolvedConfig: {},
      recommendedOptions: {
        hosts: [],
        components: [],
        profile,
        replaceExternalMemory: false,
        includePermissionGuardrails: false,
        kiteBin: 'kite',
        memoryHttpUrl: null,
        memoryHttpToken: null,
      },
    }));
    const onPlanHarness = vi.fn(async () => SAMPLE_PLAN);
    const onSyncHarness = vi.fn<() => Promise<ApplyReport>>(async () => ({
      backupId: 'bk-sync-999',
      appliedCount: 1,
      createdCount: 1,
      updatedCount: 0,
      disabledCount: 0,
      skippedCount: 1,
      plan: { ...SAMPLE_PLAN, hasChanges: false, createCount: 0 },
    }));
    const onRunDoctor = vi.fn(async () => SAMPLE_DOCTOR);
    const onListBackups = vi.fn(async () => SAMPLE_BACKUPS);

    render(
      <HarnessSection
        initialDoctor={SAMPLE_DOCTOR}
        initialPlan={SAMPLE_PLAN}
        initialBackups={SAMPLE_BACKUPS}
        onSetProfile={onSetProfile}
        onPlanHarness={onPlanHarness}
        onSyncHarness={onSyncHarness}
        onRunDoctor={onRunDoctor}
        onListBackups={onListBackups}
      />
    );

    // Switch profile to Deep Audit
    expect(screen.getByTestId('harness-profile-selector')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('harness-profile-deep_audit'));
    await waitFor(() => {
      expect(onSetProfile).toHaveBeenCalledWith('deep_audit', null);
    });

    // Toggle permission guardrails (and verify visible switch knob)
    const guardrailsSwitch = screen.getByTestId('harness-guardrails-switch');
    expect(guardrailsSwitch.querySelector('.ui-switch__knob')).not.toBeNull();
    expect(guardrailsSwitch).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(guardrailsSwitch);
    expect(guardrailsSwitch).toHaveAttribute('aria-checked', 'true');

    // Preview plan opens inline diff
    fireEvent.click(screen.getByTestId('harness-preview-plan-btn'));
    await waitFor(() => {
      expect(onPlanHarness).toHaveBeenCalledWith({
        profile: 'deep_audit',
        includePermissionGuardrails: true,
      });
      expect(screen.getByTestId('harness-plan-preview')).toBeInTheDocument();
    });
    expect(screen.getByText('/home/dev/.cursor/mcp.json')).toBeInTheDocument();

    // Sync All Hosts displays created backupId
    fireEvent.click(screen.getByTestId('harness-sync-all-btn'));
    await waitFor(() => {
      expect(onSyncHarness).toHaveBeenCalledWith({
        profile: 'deep_audit',
        includePermissionGuardrails: true,
      });
      expect(screen.getByTestId('harness-settings-notice')).toHaveTextContent('bk-sync-999');
    });
  });

  it('opens Backups & Rollback drawer and performs confirmed rollback', async () => {
    const onRollbackBackup = vi.fn<(id: string) => Promise<RollbackReport>>(async (backupId) => ({
      backupId,
      restoredFiles: ['/home/dev/.gemini/rules/kite-memory.md'],
      removedFiles: ['/home/dev/.cursor/mcp.json'],
      skippedFiles: [],
    }));
    const onRunDoctor = vi.fn(async () => SAMPLE_DOCTOR);
    const onPlanHarness = vi.fn(async () => SAMPLE_PLAN);
    const onListBackups = vi.fn(async () => SAMPLE_BACKUPS);

    render(
      <HarnessSection
        initialDoctor={SAMPLE_DOCTOR}
        initialPlan={SAMPLE_PLAN}
        initialBackups={SAMPLE_BACKUPS}
        onRollbackBackup={onRollbackBackup}
        onRunDoctor={onRunDoctor}
        onPlanHarness={onPlanHarness}
        onListBackups={onListBackups}
      />
    );

    fireEvent.click(screen.getByTestId('harness-backups-btn'));
    const drawer = screen.getByTestId('harness-backup-drawer');
    expect(drawer).toBeInTheDocument();
    expect(drawer).toHaveClass('harness-drawer-panel');
    expect(drawer.parentElement).toHaveClass('harness-drawer-backdrop');
    expect(screen.getByTestId('harness-backup-item-bk-20261215-001')).toBeInTheDocument();

    // 1-click Rollback -> Confirm Rollback
    fireEvent.click(screen.getByTestId('harness-rollback-btn-bk-20261215-001'));
    fireEvent.click(screen.getByTestId('harness-rollback-confirm-bk-20261215-001'));

    await waitFor(() => {
      expect(onRollbackBackup).toHaveBeenCalledWith('bk-20261215-001');
      expect(onRunDoctor).toHaveBeenCalled();
      expect(onPlanHarness).toHaveBeenCalled();
      expect(screen.getByTestId('harness-settings-notice')).toHaveTextContent('bk-20261215-001');
    });
  });

  it('enforces safe 2-step external memory cutover (never auto-executes on load)', async () => {
    const onPreflightCutover = vi.fn(async () => SAMPLE_PREFLIGHT);
    const onMigrateMemory = vi.fn<() => Promise<CutoverReport>>(async () => ({
      dbPath: '/home/dev/.legacy-mem/memory.db',
      importedProjects: ['kite', 'canto-ui'],
      importedObservations: 128,
      skippedObservations: 0,
      importedSessions: 14,
      importedRelations: 23,
      redactedCount: 0,
      verifiedObservationCount: 128,
      backupId: 'bk-cutover-777',
      applyReport: {
        backupId: 'bk-cutover-777',
        appliedCount: 2,
        createdCount: 1,
        updatedCount: 0,
        disabledCount: 1,
        skippedCount: 0,
        plan: SAMPLE_PLAN,
      },
    }));
    const onRunDoctor = vi.fn(async () => SAMPLE_DOCTOR);
    const onListBackups = vi.fn(async () => SAMPLE_BACKUPS);

    render(
      <HarnessSection
        initialDoctor={SAMPLE_DOCTOR}
        initialPlan={SAMPLE_PLAN}
        initialBackups={SAMPLE_BACKUPS}
        onPreflightCutover={onPreflightCutover}
        onMigrateMemory={onMigrateMemory}
        onRunDoctor={onRunDoctor}
        onListBackups={onListBackups}
      />
    );

    // Step 2 button is hidden until Step 1 preflight is explicitly triggered
    expect(onPreflightCutover).not.toHaveBeenCalled();
    expect(onMigrateMemory).not.toHaveBeenCalled();
    expect(screen.queryByTestId('harness-cutover-execute-btn')).not.toBeInTheDocument();

    // Step 1: Preview Cutover Plan
    fireEvent.click(screen.getByTestId('harness-cutover-preview-btn'));
    await waitFor(() => {
      expect(onPreflightCutover).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('harness-cutover-preflight-summary')).toBeInTheDocument();
      expect(screen.getByTestId('harness-cutover-execute-btn')).toBeInTheDocument();
    });
    expect(screen.getByText('128')).toBeInTheDocument();

    // Step 2: Migrate & Unify (Reversible)
    fireEvent.click(screen.getByTestId('harness-cutover-execute-btn'));
    await waitFor(() => {
      expect(onMigrateMemory).toHaveBeenCalledWith({
        profile: 'balanced',
        includePermissionGuardrails: false,
        replaceExternalMemory: true,
        dbPath: '/home/dev/.legacy-mem/memory.db',
      });
      expect(screen.getByTestId('harness-settings-notice')).toHaveTextContent('bk-cutover-777');
    });
  });

  it('switches copy cleanly between English and Spanish', () => {
    render(
      <HarnessSection
        initialDoctor={SAMPLE_DOCTOR}
        initialPlan={SAMPLE_PLAN}
        initialBackups={SAMPLE_BACKUPS}
      />
    );

    expect(screen.getByText('Kite Harness & External Hosts')).toBeInTheDocument();
    expect(screen.getByText('External Memory Cutover')).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByText('Kite Harness y Hosts Externos')).toBeInTheDocument();
    expect(screen.getByText('Migración de Memoria Externa')).toBeInTheDocument();
    expect(screen.getByText(/Base de datos SQLite externa/)).toBeInTheDocument();
    expect(screen.getByText(/MCP de memoria externo heredado/)).toBeInTheDocument();
    expect(screen.queryByText(/External SQLite Memory DB/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Legacy External Memory MCP/)).not.toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByText('Kite Harness & External Hosts')).toBeInTheDocument();
  });

  it('uses Kite semantic CSS classes instead of uncompiled Tailwind layout utilities', () => {
    render(
      <HarnessSection
        initialDoctor={SAMPLE_DOCTOR}
        initialPlan={SAMPLE_PLAN}
        initialBackups={SAMPLE_BACKUPS}
      />
    );

    const section = screen.getByTestId('harness-settings-section');
    const hostMatrix = screen.getByTestId('harness-host-matrix');
    expect(hostMatrix).toHaveClass('harness-host-matrix');
    expect(hostMatrix.className).not.toMatch(/\b(grid-cols-|sm:grid-cols-)\b/);
    expect(section.querySelector('.settings-row--stacked')).not.toBeNull();
    expect(section.querySelector('.flex-col')).toBeNull();
  });
});
