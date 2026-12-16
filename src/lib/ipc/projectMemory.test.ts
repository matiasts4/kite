import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  compareProjectMemoryObservations,
  consolidateProjectMemoryObservations,
  diagnoseProjectMemory,
  getProjectMemoryObservation,
  getProjectMemoryTimeline,
  gitSyncProjectMemory,
  importProjectMemoryDb,
  judgeProjectMemoryConflict,
  listProjectMemoryConflicts,
  listProjectMemoryProjects,
  listProjectMemoryReviewQueue,
  markProjectMemoryReviewed,
  pinProjectMemoryObservation,
  resolveProjectMemoryKey,
  saveProjectMemoryObservation,
  searchProjectMemory,
  searchProjectMemoryFiltered,
  syncProjectMemoryOdds,
  updateProjectMemoryObservation,
} from './projectMemory';

describe('projectMemory IPC', () => {
  const invokeMock = vi.fn();

  beforeEach(() => {
    invokeMock.mockReset();
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });

  afterEach(() => {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    vi.restoreAllMocks();
  });

  it('returns safe empty results for read queries outside Tauri without throwing', async () => {
    await expect(searchProjectMemory({ cwd: '/repo/kite', query: 'odd' })).resolves.toEqual([]);
    await expect(getProjectMemoryObservation(42)).resolves.toBeNull();
    await expect(listProjectMemoryReviewQueue('/repo/kite')).resolves.toEqual([]);
  });

  it('invokes all 8 project_memory_* flat IPC commands with expected payloads', async () => {
    (window as unknown as { __TAURI_INTERNALS__: { invoke: typeof invokeMock } }).__TAURI_INTERNALS__ = {
      invoke: invokeMock,
    };

    const obs = {
      id: 7,
      title: 'Use FTS5 porter unicode61',
      content: 'Indexed memory table with topic_key upsert.',
      obsType: 'architecture',
      topicKey: 'architecture/pm-fts5',
      pinned: true,
      status: 'active',
      revisionCount: 2,
    };

    invokeMock.mockResolvedValueOnce({ observations: [obs] });
    const searchRes = await searchProjectMemory({
      cwd: ' /repo/kite ',
      query: '  fts5 ',
      obsType: 'architecture',
      status: 'active',
      includeSuperseded: false,
      limit: 25,
    });
    expect(searchRes).toEqual([obs]);
    expect(invokeMock).toHaveBeenLastCalledWith(
      'project_memory_search',
      {
        cwd: '/repo/kite',
        query: 'fts5',
        obsType: 'architecture',
        status: 'active',
        includeSuperseded: false,
        limit: 25,
      },
      undefined
    );

    invokeMock.mockResolvedValueOnce({ observation: obs });
    await expect(getProjectMemoryObservation(7)).resolves.toEqual(obs);
    expect(invokeMock).toHaveBeenLastCalledWith('project_memory_get', { id: 7 }, undefined);

    invokeMock.mockResolvedValueOnce(obs);
    await saveProjectMemoryObservation({
      cwd: '/repo/kite',
      title: 'Decision A',
      content: 'Body',
      obsType: 'decision',
      topicKey: 'decision/a',
      scope: 'project',
      sourceRef: 'odd/ROADMAP.md',
      pinned: true,
    });
    expect(invokeMock).toHaveBeenLastCalledWith(
      'project_memory_save',
      {
        cwd: '/repo/kite',
        title: 'Decision A',
        content: 'Body',
        obsType: 'decision',
        topicKey: 'decision/a',
        scope: 'project',
        sourceRef: 'odd/ROADMAP.md',
        pinned: true,
      },
      undefined
    );

    invokeMock.mockResolvedValueOnce({ ok: true, pinned: true });
    await pinProjectMemoryObservation(7, true);
    expect(invokeMock).toHaveBeenLastCalledWith(
      'project_memory_pin',
      { id: 7, pinned: true },
      undefined
    );

    invokeMock.mockResolvedValueOnce([obs]);
    await expect(listProjectMemoryReviewQueue('/repo/kite', 15)).resolves.toEqual([obs]);
    expect(invokeMock).toHaveBeenLastCalledWith(
      'project_memory_review_list',
      { cwd: '/repo/kite', limit: 15 },
      undefined
    );

    invokeMock.mockResolvedValueOnce({ ok: true });
    await markProjectMemoryReviewed(7);
    expect(invokeMock).toHaveBeenLastCalledWith(
      'project_memory_mark_reviewed',
      { id: 7 },
      undefined
    );

    invokeMock.mockResolvedValueOnce({
      observations: [
        {
          id: 8,
          title: 'Rust Summary Row',
          summary: 'Compact FTS5 summary fallback',
          obsType: 'lesson',
          topicKey: 'odd/sample',
          pinned: false,
          status: 'active',
          revisionCount: 1,
        },
      ],
    });
    const summaryRes = await searchProjectMemory({ cwd: '/repo/kite', query: 'fts5' });
    expect(summaryRes[0].content).toBe('Compact FTS5 summary fallback');

    invokeMock.mockResolvedValueOnce({
      syncedFiles: 12,
      skippedFiles: 3,
      addedCount: 2,
      updatedCount: 1,
    });
    const syncRes = await syncProjectMemoryOdds('/repo/kite', true);
    expect(syncRes.syncedFiles).toBe(12);
    expect(invokeMock).toHaveBeenLastCalledWith(
      'project_memory_sync_odds',
      { cwd: '/repo/kite', force: true },
      undefined
    );

    invokeMock.mockResolvedValueOnce({
      projectKey: 'kite',
      importedObservations: 40,
      skippedObservations: 2,
      importedSessions: 4,
      importedRelations: 6,
      redactedCount: 1,
    });
    const importRes = await importProjectMemoryDb({
      dbPath: '  C:\\data\\memory.db  ',
      cwd: '/repo/kite',
      sourceProject: 'kite',
    });
    expect(importRes.importedObservations).toBe(40);
    expect(invokeMock).toHaveBeenLastCalledWith(
      'project_memory_import_db',
      {
        dbPath: 'C:\\data\\memory.db',
        cwd: '/repo/kite',
        sourceProject: 'kite',
      },
      undefined
    );
  });

  it('propagates IPC errors explicitly instead of swallowing failures', async () => {
    (window as unknown as { __TAURI_INTERNALS__: { invoke: typeof invokeMock } }).__TAURI_INTERNALS__ = {
      invoke: invokeMock,
    };
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    invokeMock.mockRejectedValueOnce(new Error('Database path is a symlink'));

    await expect(
      importProjectMemoryDb({ dbPath: '/tmp/link.db', cwd: '/repo/kite' })
    ).rejects.toThrow('Database path is a symlink');
    expect(warnSpy).toHaveBeenCalled();
  });

  it('returns safe empty/null fallbacks for v2 read queries outside Tauri', async () => {
    await expect(resolveProjectMemoryKey('/repo/kite')).resolves.toBeNull();
    await expect(searchProjectMemoryFiltered({ cwd: '/repo/kite', scope: 'personal' })).resolves.toEqual({
      projectKey: null,
      allProjects: false,
      count: 0,
      observations: [],
      stats: null,
    });
    await expect(getProjectMemoryTimeline('/repo/kite', 7)).resolves.toBeNull();
    await expect(listProjectMemoryConflicts('/repo/kite')).resolves.toEqual({
      projectKey: null,
      count: 0,
      judgments: [],
    });
    await expect(listProjectMemoryProjects()).resolves.toEqual({ count: 0, projects: [] });
    await expect(diagnoseProjectMemory('/repo/kite')).resolves.toBeNull();
  });

  it('invokes all 11 Memory v2 IPC commands with exact flat vs request-wrapped payloads', async () => {
    (window as unknown as { __TAURI_INTERNALS__: { invoke: typeof invokeMock } }).__TAURI_INTERNALS__ = {
      invoke: invokeMock,
    };

    const obs = {
      id: 11,
      title: 'Unified Memory Schema v9',
      summary: 'Adds delta sync and pending judgments.',
      obsType: 'architecture',
      topicKey: 'architecture/schema-v9',
      scope: 'project',
      pinned: true,
      status: 'active',
      revisionCount: 1,
    };

    // 1. project_memory_resolve_project (flat)
    invokeMock.mockResolvedValueOnce({
      cwd: '/repo/kite',
      project: 'kite',
      projectSource: 'git_remote',
      availableProjects: [],
      recoveryToken: null,
      knownInDb: true,
    });
    const resolved = await resolveProjectMemoryKey(' /repo/kite ');
    expect(resolved?.project).toBe('kite');
    expect(invokeMock).toHaveBeenLastCalledWith(
      'project_memory_resolve_project',
      { cwd: '/repo/kite' },
      undefined
    );

    // 2. project_memory_search_filtered (wrapped in request)
    invokeMock.mockResolvedValueOnce({
      projectKey: 'kite',
      allProjects: false,
      count: 1,
      observations: [obs],
      stats: null,
    });
    const filtered = await searchProjectMemoryFiltered({
      cwd: '/repo/kite',
      scope: 'personal',
      allProjects: true,
      matchMode: 'any',
      obsType: 'decision',
      query: 'schema',
      limit: 20,
    });
    expect(filtered.observations[0].content).toBe('Adds delta sync and pending judgments.');
    expect(invokeMock).toHaveBeenLastCalledWith(
      'project_memory_search_filtered',
      {
        request: {
          cwd: '/repo/kite',
          projectKey: null,
          allProjects: true,
          query: 'schema',
          scope: 'personal',
          obsType: 'decision',
          status: null,
          matchMode: 'any',
          includeSuperseded: false,
          limit: 20,
        },
      },
      undefined
    );

    // 3. project_memory_update (wrapped in request)
    invokeMock.mockResolvedValueOnce({ ...obs, content: 'Updated body' });
    const updated = await updateProjectMemoryObservation({
      id: 11,
      cwd: '/repo/kite',
      title: 'Updated Title',
      content: 'Updated body',
      pinned: false,
    });
    expect(updated.content).toBe('Updated body');
    expect(invokeMock).toHaveBeenLastCalledWith(
      'project_memory_update',
      {
        request: {
          id: 11,
          cwd: '/repo/kite',
          projectKey: null,
          title: 'Updated Title',
          content: 'Updated body',
          pinned: false,
        },
      },
      undefined
    );

    // 4. project_memory_timeline (flat)
    invokeMock.mockResolvedValueOnce({
      projectKey: 'kite',
      focus: obs,
      before: [{ ...obs, id: 10, title: 'Earlier' }],
      after: [{ ...obs, id: 12, title: 'Later' }],
      totalInProject: 3,
    });
    const timeline = await getProjectMemoryTimeline('/repo/kite', 11, 3, 4);
    expect(timeline?.focus.content).toBe('Adds delta sync and pending judgments.');
    expect(timeline?.before).toHaveLength(1);
    expect(invokeMock).toHaveBeenLastCalledWith(
      'project_memory_timeline',
      { cwd: '/repo/kite', id: 11, before: 3, after: 4 },
      undefined
    );

    // 5. project_memory_list_conflicts (flat)
    invokeMock.mockResolvedValueOnce({
      projectKey: 'kite',
      count: 1,
      judgments: [
        {
          id: 4,
          syncId: 'rel-abc',
          sourceId: 11,
          targetId: 9,
          relation: 'related',
          reason: 'Similar topic',
          evidence: '',
          confidence: 0.85,
          judgmentStatus: 'proposed',
          sourceTitle: 'New',
          targetTitle: 'Old',
          targetSummary: 'Old summary',
          createdAt: 100,
          updatedAt: 100,
        },
      ],
    });
    const conflicts = await listProjectMemoryConflicts('/repo/kite', 30);
    expect(conflicts.count).toBe(1);
    expect(invokeMock).toHaveBeenLastCalledWith(
      'project_memory_list_conflicts',
      { cwd: '/repo/kite', limit: 30 },
      undefined
    );

    // 6. project_memory_judge (wrapped in request)
    invokeMock.mockResolvedValueOnce({
      judgmentId: 'rel-abc',
      applied: true,
      targetSuperseded: true,
      message: 'ok',
    });
    await judgeProjectMemoryConflict({
      judgmentId: 'rel-abc',
      relation: 'supersedes',
      reason: 'Replaces old rule',
      cwd: '/repo/kite',
      actor: 'user',
    });
    expect(invokeMock).toHaveBeenLastCalledWith(
      'project_memory_judge',
      {
        request: {
          cwd: '/repo/kite',
          projectKey: null,
          judgmentId: 'rel-abc',
          relation: 'supersedes',
          reason: 'Replaces old rule',
          evidence: '',
          confidence: undefined,
          actor: 'user',
          modelProvenance: undefined,
        },
      },
      undefined
    );

    // 7. project_memory_compare (wrapped in request)
    invokeMock.mockResolvedValueOnce({
      relation: { id: 5, sourceId: 11, targetId: 9, relation: 'compatible' },
      syncId: 'rel-555',
      cachedNotConflict: false,
      targetSuperseded: false,
    });
    await compareProjectMemoryObservations({
      idA: 11,
      idB: 9,
      relation: 'compatible',
      confidence: 0.9,
      reasoning: 'Complementary',
      cwd: '/repo/kite',
    });
    expect(invokeMock).toHaveBeenLastCalledWith(
      'project_memory_compare',
      {
        request: {
          idA: 11,
          idB: 9,
          relation: 'compatible',
          confidence: 0.9,
          reasoning: 'Complementary',
          model: null,
          actor: null,
          cwd: '/repo/kite',
          projectKey: null,
        },
      },
      undefined
    );

    // 8. project_memory_consolidate (wrapped in request)
    invokeMock.mockResolvedValueOnce({
      applied: false,
      driftDetected: false,
      fingerprint: 'sha256-deadbeef',
      sourceIds: [11, 12],
      sourceTitles: ['A', 'B'],
      survivorId: null,
      survivor: null,
      previewContent: 'Merged preview',
      message: 'Preview ready',
    });
    const preview = await consolidateProjectMemoryObservations({
      cwd: '/repo/kite',
      sourceIds: [11, 12],
      title: 'Consolidated',
      content: 'Merged body',
      confirm: false,
    });
    expect(preview.fingerprint).toBe('sha256-deadbeef');
    expect(invokeMock).toHaveBeenLastCalledWith(
      'project_memory_consolidate',
      {
        request: {
          cwd: '/repo/kite',
          projectKey: null,
          sourceIds: [11, 12],
          title: 'Consolidated',
          content: 'Merged body',
          obsType: null,
          topicKey: null,
          scope: null,
          pinned: false,
          confirm: false,
          fingerprint: null,
          sourceAgent: null,
          sessionId: null,
        },
      },
      undefined
    );

    // 9. project_memory_list_projects (zero-arg flat)
    invokeMock.mockResolvedValueOnce({
      count: 1,
      projects: [{ projectKey: 'kite', observationCount: 10, activeCount: 8, pinnedCount: 2, sessionCount: 1, promptCount: 3, lastUpdatedAt: 999 }],
    });
    const projects = await listProjectMemoryProjects();
    expect(projects.count).toBe(1);
    expect(invokeMock).toHaveBeenLastCalledWith('project_memory_list_projects', {}, undefined);

    // 10. project_memory_git_sync (wrapped in request)
    invokeMock.mockResolvedValueOnce({
      projectKey: 'kite',
      memoryDir: '.kite/memory',
      exportedObservations: 5,
      exportedRelations: 2,
      skippedNonProjectScope: 1,
      chunkFiles: ['observations-0001.jsonl'],
      manifestSha256: 'abc',
    });
    await gitSyncProjectMemory('export', '/repo/kite');
    expect(invokeMock).toHaveBeenLastCalledWith(
      'project_memory_git_sync',
      { request: { mode: 'export', cwd: '/repo/kite', projectKey: null } },
      undefined
    );

    // 11. project_memory_doctor (flat)
    invokeMock.mockResolvedValueOnce({
      healthy: true,
      schemaVersion: 9,
      nodeId: 'local-1',
      changeSeq: 42,
      projectKey: 'kite',
      observationCount: 10,
      ftsObservationCount: 10,
      promptCount: 2,
      ftsPromptCount: 2,
      pendingJudgmentCount: 0,
      overdueReviewCount: 0,
      syncCursorLag: 0,
      checks: [{ name: 'sqlite_integrity', status: 'ok', detail: 'ok' }],
    });
    const doctor = await diagnoseProjectMemory('/repo/kite');
    expect(doctor?.schemaVersion).toBe(9);
    expect(invokeMock).toHaveBeenLastCalledWith(
      'project_memory_doctor',
      { cwd: '/repo/kite' },
      undefined
    );
  });
});
