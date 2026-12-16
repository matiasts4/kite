import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyHarness,
  listHarnessBackups,
  migrateHarnessMemory,
  normalizeHarnessProfile,
  planHarness,
  preflightHarnessCutover,
  rollbackHarnessBackup,
  runHarnessDoctor,
  setHarnessProfile,
  syncHarness,
} from './harness';

describe('harness IPC', () => {
  const invokeMock = vi.fn();

  beforeEach(() => {
    invokeMock.mockReset();
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });

  afterEach(() => {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    vi.restoreAllMocks();
  });

  it('returns safe graceful fallbacks outside Tauri without throwing', async () => {
    await expect(planHarness()).resolves.toMatchObject({
      detectedHosts: [],
      profile: 'balanced',
      hasChanges: false,
    });
    await expect(applyHarness({ profile: 'economic' })).resolves.toMatchObject({
      backupId: null,
      appliedCount: 0,
    });
    await expect(syncHarness()).resolves.toMatchObject({
      backupId: null,
      appliedCount: 0,
    });
    await expect(listHarnessBackups()).resolves.toEqual([]);
    await expect(rollbackHarnessBackup('bk-1')).resolves.toEqual({
      backupId: 'bk-1',
      restoredFiles: [],
      removedFiles: [],
      skippedFiles: [],
    });
    await expect(runHarnessDoctor('/repo/kite')).resolves.toEqual({
      ok: true,
      detectedHosts: [],
      ruleBudgets: [],
      checks: [],
    });
    await expect(setHarnessProfile('deep-audit')).resolves.toMatchObject({
      profile: 'deep_audit',
      scope: 'global',
    });
    await expect(preflightHarnessCutover()).resolves.toMatchObject({
      dbExists: false,
      observationCount: 0,
    });
    await expect(migrateHarnessMemory({ dbPath: '/tmp/legacy.db' })).resolves.toMatchObject({
      dbPath: '/tmp/legacy.db',
      importedObservations: 0,
      backupId: null,
    });
  });

  it('normalizes harness profile variants cleanly', () => {
    expect(normalizeHarnessProfile('economic')).toBe('economic');
    expect(normalizeHarnessProfile('balanced')).toBe('balanced');
    expect(normalizeHarnessProfile('deep-audit')).toBe('deep_audit');
    expect(normalizeHarnessProfile('deep_audit')).toBe('deep_audit');
    expect(normalizeHarnessProfile(undefined)).toBe('balanced');
  });

  it('invokes all 9 harness_* IPC commands with exact Rust parameter contracts', async () => {
    (
      window as unknown as { __TAURI_INTERNALS__: { invoke: typeof invokeMock } }
    ).__TAURI_INTERNALS__ = {
      invoke: invokeMock,
    };

    const samplePlan = {
      detectedHosts: ['antigravity', 'claude'],
      targetHosts: ['antigravity', 'claude'],
      profile: 'balanced',
      replaceExternalMemory: false,
      actions: [],
      ruleBudgets: [],
      createCount: 1,
      updateCount: 0,
      disableCount: 0,
      skipCount: 2,
      hasChanges: true,
      warnings: [],
    };

    // 1. harness_plan (request wrapper when options non-empty, empty object when omitted)
    invokeMock.mockResolvedValueOnce(samplePlan);
    await expect(
      planHarness({
        hosts: ['antigravity'],
        profile: 'deep-audit',
        includePermissionGuardrails: true,
      })
    ).resolves.toEqual(samplePlan);
    expect(invokeMock).toHaveBeenLastCalledWith(
      'harness_plan',
      {
        request: {
          hosts: ['antigravity'],
          profile: 'deep_audit',
          includePermissionGuardrails: true,
        },
      },
      undefined
    );

    invokeMock.mockResolvedValueOnce(samplePlan);
    await planHarness();
    expect(invokeMock).toHaveBeenLastCalledWith('harness_plan', {}, undefined);

    // 2. harness_apply
    const applyRes = {
      backupId: 'bk-2026-01',
      appliedCount: 2,
      createdCount: 1,
      updatedCount: 1,
      disabledCount: 0,
      skippedCount: 0,
      plan: samplePlan,
    };
    invokeMock.mockResolvedValueOnce(applyRes);
    await expect(applyHarness({ profile: 'economic', replaceExternalMemory: true })).resolves.toEqual(
      applyRes
    );
    expect(invokeMock).toHaveBeenLastCalledWith(
      'harness_apply',
      {
        request: {
          profile: 'economic',
          replaceExternalMemory: true,
        },
      },
      undefined
    );

    // 3. harness_sync
    invokeMock.mockResolvedValueOnce(applyRes);
    await expect(syncHarness({ includePermissionGuardrails: false })).resolves.toEqual(applyRes);
    expect(invokeMock).toHaveBeenLastCalledWith(
      'harness_sync',
      {
        request: {
          includePermissionGuardrails: false,
        },
      },
      undefined
    );

    // 4. harness_list_backups (unwraps { count, backups })
    const backup = {
      backupId: 'bk-2026-01',
      createdAt: 1765810000,
      homeDir: '/home/dev',
      profile: 'balanced',
      replaceExternalMemory: false,
      reason: 'harness sync',
      files: [],
    };
    invokeMock.mockResolvedValueOnce({ count: 1, backups: [backup] });
    await expect(listHarnessBackups()).resolves.toEqual([backup]);
    expect(invokeMock).toHaveBeenLastCalledWith('harness_list_backups', {}, undefined);

    // 5. harness_rollback (flat backupId)
    const rollbackRes = {
      backupId: 'bk-2026-01',
      restoredFiles: ['/home/dev/.gemini/config.json'],
      removedFiles: [],
      skippedFiles: [],
    };
    invokeMock.mockResolvedValueOnce(rollbackRes);
    await expect(rollbackHarnessBackup(' bk-2026-01 ')).resolves.toEqual(rollbackRes);
    expect(invokeMock).toHaveBeenLastCalledWith(
      'harness_rollback',
      { backupId: 'bk-2026-01' },
      undefined
    );

    // 6. harness_doctor (flat optional cwd)
    const doctorRes = {
      ok: true,
      detectedHosts: ['antigravity'],
      ruleBudgets: [],
      checks: [],
    };
    invokeMock.mockResolvedValueOnce(doctorRes);
    await expect(runHarnessDoctor(' /repo/kite ')).resolves.toEqual(doctorRes);
    expect(invokeMock).toHaveBeenLastCalledWith('harness_doctor', { cwd: '/repo/kite' }, undefined);

    invokeMock.mockResolvedValueOnce(doctorRes);
    await runHarnessDoctor();
    expect(invokeMock).toHaveBeenLastCalledWith('harness_doctor', {}, undefined);

    // 7. harness_set_profile (flat profile + optional cwd)
    const profileRes = {
      profile: 'deep_audit',
      scope: 'repo:kite',
      updatedKeys: [['fold_mode', 'off']],
      resolvedConfig: {},
      recommendedOptions: {
        hosts: [],
        components: [],
        profile: 'deep_audit',
        replaceExternalMemory: false,
        includePermissionGuardrails: true,
        kiteBin: 'kite',
        memoryHttpUrl: null,
        memoryHttpToken: null,
      },
    };
    invokeMock.mockResolvedValueOnce(profileRes);
    await expect(setHarnessProfile('deep-audit', '/repo/kite')).resolves.toEqual(profileRes);
    expect(invokeMock).toHaveBeenLastCalledWith(
      'harness_set_profile',
      { profile: 'deep_audit', cwd: '/repo/kite' },
      undefined
    );

    // 8. harness_cutover_preflight (flat optional dbPath)
    const preflightRes = {
      dbPath: '/home/dev/legacy/memory.db',
      dbExists: true,
      dbBytes: 65536,
      discoveredProjects: ['kite', 'canto-ui'],
      observationCount: 42,
      sessionCount: 6,
      relationCount: 9,
      promptCount: 15,
      harnessPlan: samplePlan,
      warnings: [],
    };
    invokeMock.mockResolvedValueOnce(preflightRes);
    await expect(preflightHarnessCutover(' /home/dev/legacy/memory.db ')).resolves.toEqual(
      preflightRes
    );
    expect(invokeMock).toHaveBeenLastCalledWith(
      'harness_cutover_preflight',
      { dbPath: '/home/dev/legacy/memory.db' },
      undefined
    );

    // 9. harness_migrate_memory (request wrapper with dbPath & targetProjectKey)
    const cutoverRes = {
      dbPath: '/home/dev/legacy/memory.db',
      importedProjects: ['kite'],
      importedObservations: 42,
      skippedObservations: 0,
      importedSessions: 6,
      importedRelations: 9,
      redactedCount: 0,
      verifiedObservationCount: 42,
      backupId: 'bk-cutover-01',
      applyReport: applyRes,
    };
    invokeMock.mockResolvedValueOnce(cutoverRes);
    await expect(
      migrateHarnessMemory({
        dbPath: '/home/dev/legacy/memory.db',
        targetProjectKey: 'kite',
        replaceExternalMemory: true,
        profile: 'balanced',
      })
    ).resolves.toEqual(cutoverRes);
    expect(invokeMock).toHaveBeenLastCalledWith(
      'harness_migrate_memory',
      {
        request: {
          profile: 'balanced',
          replaceExternalMemory: true,
          dbPath: '/home/dev/legacy/memory.db',
          targetProjectKey: 'kite',
        },
      },
      undefined
    );
  });
});
