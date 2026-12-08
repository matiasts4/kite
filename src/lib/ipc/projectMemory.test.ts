import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getProjectMemoryObservation,
  importProjectMemoryDb,
  listProjectMemoryReviewQueue,
  markProjectMemoryReviewed,
  pinProjectMemoryObservation,
  saveProjectMemoryObservation,
  searchProjectMemory,
  syncProjectMemoryOdds,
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
});
