import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ProjectMemoryTab } from './ProjectMemoryTab';
import { resetAppLocaleForTests } from '../../../lib/i18n';
import * as projectMemoryIpc from '../../../lib/ipc/projectMemory';
import * as remoteNodeStoreMod from '../../../lib/remote/remoteNodeStore';

vi.mock('../../../lib/remote/remoteNodeStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/remote/remoteNodeStore')>();
  return {
    ...actual,
    useRemoteMirrorStateIsolated: vi.fn(),
  };
});

vi.mock('../../../lib/ipc/projectMemory', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/ipc/projectMemory')>();
  return {
    ...actual,
    searchProjectMemoryFiltered: vi.fn(),
    listProjectMemoryReviewQueue: vi.fn(),
    listProjectMemoryConflicts: vi.fn(),
    judgeProjectMemoryConflict: vi.fn(),
    getProjectMemoryTimeline: vi.fn(),
    consolidateProjectMemoryObservations: vi.fn(),
    gitSyncProjectMemory: vi.fn(),
    diagnoseProjectMemory: vi.fn(),
    getProjectMemoryObservation: vi.fn(),
    pinProjectMemoryObservation: vi.fn(),
    markProjectMemoryReviewed: vi.fn(),
    syncProjectMemoryOdds: vi.fn(),
    importProjectMemoryDb: vi.fn(),
  };
});

const OBS_A: projectMemoryIpc.ProjectMemoryObservationDto = {
  id: 101,
  title: 'Use SQLite WAL mode for unified memory',
  content: 'WAL mode allows concurrent readers from external hosts.',
  obsType: 'architecture',
  topicKey: 'architecture/sqlite-wal',
  scope: 'project',
  pinned: true,
  status: 'active',
  revisionCount: 2,
};

const OBS_B: projectMemoryIpc.ProjectMemoryObservationDto = {
  id: 102,
  title: 'Set busy_timeout to 5000ms',
  content: 'Prevents SQLITE_BUSY under multi-host contention.',
  obsType: 'decision',
  topicKey: 'decision/busy-timeout',
  scope: 'project',
  pinned: false,
  status: 'active',
  revisionCount: 1,
};

const PENDING_CONFLICT: projectMemoryIpc.ProjectMemoryPendingJudgmentDto = {
  id: 501,
  syncId: 'rel-501',
  sourceId: 102,
  targetId: 101,
  relation: 'related',
  reason: 'Both touch SQLite concurrency config',
  evidence: '',
  confidence: 0.87,
  judgmentStatus: 'proposed',
  sourceTitle: 'Set busy_timeout to 5000ms',
  targetTitle: 'Use SQLite WAL mode for unified memory',
  targetSummary: 'WAL mode allows concurrent readers.',
  createdAt: 1000,
  updatedAt: 1000,
};

describe('ProjectMemoryTab v2', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
    vi.clearAllMocks();
    vi.mocked(remoteNodeStoreMod.useRemoteMirrorStateIsolated).mockReturnValue({
      contextMirrorByNode: {},
      contextMirrorSyncingByNode: {},
      contextMirrorErrorByNode: {},
      memorySyncByNode: {},
      memorySyncingByNode: {},
      memorySyncErrorByNode: {},
      repoFreshnessByKey: {},
      repoFreshnessLoadingByKey: {},
      fastForwardingByKey: {},
      repoFreshnessErrorByKey: {},
    });
    vi.mocked(projectMemoryIpc.searchProjectMemoryFiltered).mockResolvedValue({
      projectKey: 'kite',
      allProjects: false,
      count: 2,
      observations: [OBS_A, OBS_B],
      stats: null,
    });
    vi.mocked(projectMemoryIpc.listProjectMemoryConflicts).mockResolvedValue({
      projectKey: 'kite',
      count: 1,
      judgments: [PENDING_CONFLICT],
    });
    vi.mocked(projectMemoryIpc.diagnoseProjectMemory).mockResolvedValue({
      healthy: true,
      schemaVersion: 9,
      nodeId: 'local-node',
      changeSeq: 12,
      projectKey: 'kite',
      observationCount: 2,
      ftsObservationCount: 2,
      promptCount: 0,
      ftsPromptCount: 0,
      pendingJudgmentCount: 1,
      overdueReviewCount: 0,
      syncCursorLag: 0,
      checks: [{ name: 'sqlite_integrity', status: 'ok', detail: 'ok' }],
    });
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('switches scope tabs (Project | Personal | All) driving searchProjectMemoryFiltered', async () => {
    render(<ProjectMemoryTab cwd="/repo/kite" />);

    await screen.findByTestId('pm-obs-card-101');
    expect(projectMemoryIpc.searchProjectMemoryFiltered).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: '/repo/kite', scope: 'project', allProjects: false })
    );

    fireEvent.click(screen.getByTestId('pm-scope-personal'));
    await waitFor(() => {
      expect(projectMemoryIpc.searchProjectMemoryFiltered).toHaveBeenCalledWith(
        expect.objectContaining({ cwd: '/repo/kite', scope: 'personal', allProjects: true })
      );
    });

    fireEvent.click(screen.getByTestId('pm-scope-all'));
    await waitFor(() => {
      expect(projectMemoryIpc.searchProjectMemoryFiltered).toHaveBeenCalledWith(
        expect.objectContaining({ cwd: '/repo/kite', scope: null, allProjects: true })
      );
    });
  });

  it('shows live Conflicts count badge and records 1-click verdict in Conflict Queue', async () => {
    const onSynced = vi.fn();
    vi.mocked(projectMemoryIpc.judgeProjectMemoryConflict).mockResolvedValue({
      judgmentId: 'rel-501',
      applied: true,
      targetSuperseded: false,
      message: 'Recorded',
    });

    render(<ProjectMemoryTab cwd="/repo/kite" onSynced={onSynced} />);

    const conflictsPill = await screen.findByTestId('pm-filter-conflicts');
    await waitFor(() => {
      expect(conflictsPill).toHaveTextContent('Conflicts (1)');
    });

    fireEvent.click(conflictsPill);
    const queue = await screen.findByTestId('pm-conflict-queue');
    expect(queue).toHaveTextContent('Set busy_timeout to 5000ms');
    expect(queue).toHaveTextContent('Use SQLite WAL mode for unified memory');
    expect(queue).toHaveTextContent('87% match');

    fireEvent.click(screen.getByTestId('pm-judge-compatible-501'));
    await waitFor(() => {
      expect(projectMemoryIpc.judgeProjectMemoryConflict).toHaveBeenCalledWith({
        judgmentId: 'rel-501',
        relation: 'compatible',
        reason: 'Both touch SQLite concurrency config',
        cwd: '/repo/kite',
        actor: 'user',
      });
      expect(screen.getByTestId('pm-notice')).toHaveTextContent('Verdict "Compatible" recorded.');
    });
    expect(onSynced).toHaveBeenCalled();
  });

  it('opens chronological timeline drawer and refocuses when clicking a neighboring observation', async () => {
    vi.mocked(projectMemoryIpc.getProjectMemoryTimeline)
      .mockResolvedValueOnce({
        projectKey: 'kite',
        focus: OBS_A,
        before: [{ ...OBS_B, id: 100, title: 'Initial SQLite Setup' }],
        after: [OBS_B],
        totalInProject: 3,
      })
      .mockResolvedValueOnce({
        projectKey: 'kite',
        focus: OBS_B,
        before: [OBS_A],
        after: [],
        totalInProject: 3,
      });

    render(<ProjectMemoryTab cwd="/repo/kite" />);
    await screen.findByTestId('pm-obs-card-101');

    fireEvent.click(screen.getByTestId('pm-timeline-btn-101'));
    const drawer = await screen.findByTestId('pm-timeline-drawer');
    expect(projectMemoryIpc.getProjectMemoryTimeline).toHaveBeenCalledWith('/repo/kite', 101, 5, 5);
    expect(drawer).toHaveTextContent('Initial SQLite Setup');
    expect(within(drawer).getByTestId('pm-timeline-focus-101')).toBeInTheDocument();

    fireEvent.click(within(drawer).getByTestId('pm-timeline-item-102'));
    await waitFor(() => {
      expect(projectMemoryIpc.getProjectMemoryTimeline).toHaveBeenCalledWith('/repo/kite', 102, 5, 5);
      expect(within(drawer).getByTestId('pm-timeline-focus-102')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('pm-timeline-close-btn'));
    expect(screen.queryByTestId('pm-timeline-drawer')).not.toBeInTheDocument();
  });

  it('runs multi-select consolidate flow with deterministic preview fingerprint and confirm', async () => {
    const onSynced = vi.fn();
    vi.mocked(projectMemoryIpc.consolidateProjectMemoryObservations)
      .mockResolvedValueOnce({
        applied: false,
        driftDetected: false,
        fingerprint: 'fp-sha256-9988',
        sourceIds: [101, 102],
        sourceTitles: [OBS_A.title, OBS_B.title],
        survivorId: null,
        survivor: null,
        previewContent: 'Canonical SQLite concurrency contract.',
        message: 'Preview generated',
      })
      .mockResolvedValueOnce({
        applied: true,
        driftDetected: false,
        fingerprint: 'fp-sha256-9988',
        sourceIds: [101, 102],
        sourceTitles: [OBS_A.title, OBS_B.title],
        survivorId: 205,
        survivor: { ...OBS_A, id: 205, title: 'SQLite Concurrency Standard' },
        previewContent: 'Canonical SQLite concurrency contract.',
        message: 'Consolidated',
      });

    render(<ProjectMemoryTab cwd="/repo/kite" onSynced={onSynced} />);
    await screen.findByTestId('pm-obs-card-101');

    fireEvent.click(screen.getByTestId('pm-select-obs-101'));
    expect(screen.getByTestId('pm-consolidate-open-btn')).toBeDisabled();

    fireEvent.click(screen.getByTestId('pm-select-obs-102'));
    const openBtn = screen.getByTestId('pm-consolidate-open-btn');
    expect(openBtn).toBeEnabled();
    fireEvent.click(openBtn);

    const modal = screen.getByTestId('pm-consolidate-modal');
    expect(within(modal).getByTestId('pm-consolidate-confirm-btn')).toBeDisabled();

    fireEvent.change(within(modal).getByLabelText('Merged title'), {
      target: { value: 'SQLite Concurrency Standard' },
    });
    fireEvent.click(within(modal).getByTestId('pm-consolidate-preview-btn'));

    const previewBox = await within(modal).findByTestId('pm-consolidate-preview');
    expect(previewBox).toHaveTextContent('fp-sha256-9988');
    expect(projectMemoryIpc.consolidateProjectMemoryObservations).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: '/repo/kite',
        sourceIds: [101, 102],
        title: 'SQLite Concurrency Standard',
        confirm: false,
      })
    );

    const confirmBtn = within(modal).getByTestId('pm-consolidate-confirm-btn');
    expect(confirmBtn).toBeEnabled();
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(projectMemoryIpc.consolidateProjectMemoryObservations).toHaveBeenCalledWith(
        expect.objectContaining({
          cwd: '/repo/kite',
          sourceIds: [101, 102],
          confirm: true,
          fingerprint: 'fp-sha256-9988',
        })
      );
      expect(screen.queryByTestId('pm-consolidate-modal')).not.toBeInTheDocument();
      expect(screen.getByTestId('pm-notice')).toHaveTextContent('Consolidated 2 observations into #205.');
    });
    expect(onSynced).toHaveBeenCalled();
  });

  it('executes Git Export / Git Import and shows doctor health badge when checks warn', async () => {
    vi.mocked(projectMemoryIpc.diagnoseProjectMemory).mockResolvedValue({
      healthy: false,
      schemaVersion: 9,
      nodeId: 'local-node',
      changeSeq: 12,
      projectKey: 'kite',
      observationCount: 2,
      ftsObservationCount: 1,
      promptCount: 0,
      ftsPromptCount: 0,
      pendingJudgmentCount: 1,
      overdueReviewCount: 0,
      syncCursorLag: 0,
      checks: [{ name: 'fts_parity', status: 'warn', detail: 'FTS row count mismatch' }],
    });
    vi.mocked(projectMemoryIpc.gitSyncProjectMemory)
      .mockResolvedValueOnce({
        projectKey: 'kite',
        memoryDir: '.kite/memory',
        exportedObservations: 6,
        exportedRelations: 2,
        skippedNonProjectScope: 1,
        chunkFiles: ['observations-0001.jsonl'],
        manifestSha256: 'abc',
      })
      .mockResolvedValueOnce({
        projectKey: 'kite',
        importedObservations: 3,
        updatedObservations: 1,
        skippedObservations: 2,
        importedRelations: 1,
        redactedCount: 0,
        blockedCount: 0,
      });

    render(<ProjectMemoryTab cwd="/repo/kite" />);
    const badge = await screen.findByTestId('pm-doctor-badge');
    expect(badge).toHaveTextContent('1 health issue');

    fireEvent.click(screen.getByTestId('pm-git-export-btn'));
    await waitFor(() => {
      expect(projectMemoryIpc.gitSyncProjectMemory).toHaveBeenCalledWith('export', '/repo/kite');
      expect(screen.getByTestId('pm-notice')).toHaveTextContent(
        'Exported 6 observations and 2 relations to .kite/memory/.'
      );
    });

    fireEvent.click(screen.getByTestId('pm-git-import-btn'));
    await waitFor(() => {
      expect(projectMemoryIpc.gitSyncProjectMemory).toHaveBeenCalledWith('import', '/repo/kite');
      expect(screen.getByTestId('pm-notice')).toHaveTextContent(
        'Git import complete: 3 imported, 1 updated, 2 skipped.'
      );
    });
  });

  it('clears selection when switching scopes so Consolidate (0) never renders', async () => {
    const personalObs: projectMemoryIpc.ProjectMemoryObservationDto = {
      ...OBS_A,
      id: 301,
      title: 'Personal Vim preference',
      scope: 'personal',
    };
    vi.mocked(projectMemoryIpc.searchProjectMemoryFiltered).mockImplementation(async (params) => {
      if (params?.scope === 'personal') {
        return {
          projectKey: null,
          allProjects: true,
          count: 1,
          observations: [personalObs],
          stats: null,
        };
      }
      return {
        projectKey: 'kite',
        allProjects: false,
        count: 2,
        observations: [OBS_A, OBS_B],
        stats: null,
      };
    });

    render(<ProjectMemoryTab cwd="/repo/kite" />);
    await screen.findByTestId('pm-obs-card-101');

    fireEvent.click(screen.getByTestId('pm-select-obs-101'));
    expect(screen.getByTestId('pm-consolidate-bar')).toHaveTextContent('Consolidate (1)');

    fireEvent.click(screen.getByTestId('pm-scope-personal'));
    await screen.findByTestId('pm-obs-card-301');
    expect(screen.queryByTestId('pm-consolidate-bar')).not.toBeInTheDocument();
    expect(screen.queryByText('Consolidate (0)')).not.toBeInTheDocument();
  });

  it('omits workspace cwd when opening Timeline in personal or all scope', async () => {
    const crossProjectObs: projectMemoryIpc.ProjectMemoryObservationDto = {
      ...OBS_A,
      id: 401,
      projectKey: 'other-repo',
      scope: 'personal',
      title: 'Cross-project personal note',
    };
    vi.mocked(projectMemoryIpc.searchProjectMemoryFiltered).mockResolvedValue({
      projectKey: null,
      allProjects: true,
      count: 1,
      observations: [crossProjectObs],
      stats: null,
    });
    vi.mocked(projectMemoryIpc.getProjectMemoryTimeline).mockResolvedValue({
      projectKey: 'other-repo',
      focus: crossProjectObs,
      before: [],
      after: [],
      totalInProject: 1,
    });

    render(<ProjectMemoryTab cwd="/repo/kite" />);
    await screen.findByTestId('pm-obs-card-401');

    fireEvent.click(screen.getByTestId('pm-scope-personal'));
    await screen.findByTestId('pm-obs-card-401');
    fireEvent.click(screen.getByTestId('pm-timeline-btn-401'));

    await screen.findByTestId('pm-timeline-drawer');
    expect(projectMemoryIpc.getProjectMemoryTimeline).toHaveBeenCalledWith('', 401, 5, 5);

    fireEvent.click(screen.getByTestId('pm-timeline-close-btn'));
    vi.mocked(projectMemoryIpc.getProjectMemoryTimeline).mockClear();

    fireEvent.click(screen.getByTestId('pm-scope-all'));
    await screen.findByTestId('pm-obs-card-401');
    fireEvent.click(screen.getByTestId('pm-timeline-btn-401'));

    await screen.findByTestId('pm-timeline-drawer');
    expect(projectMemoryIpc.getProjectMemoryTimeline).toHaveBeenCalledWith('', 401, 5, 5);
  });

  it('renders compact VPS Sync badge with pushed/pulled tooltip when a connected node has memory sync state', async () => {
    vi.mocked(remoteNodeStoreMod.useRemoteMirrorStateIsolated).mockReturnValue({
      contextMirrorByNode: {},
      contextMirrorSyncingByNode: {},
      contextMirrorErrorByNode: {},
      memorySyncByNode: {
        'vps-1': {
          nodeId: 'vps-1',
          peerId: 'vps-1',
          currentSeq: 15,
          cursors: [],
          pendingOutboundDeltas: 0,
          unresolvedConflicts: 0,
          lastSyncAt: 1_760_045_000,
          lastStatus: 'ok',
          lastError: null,
          supportsMemorySync: true,
          connected: true,
          lastReport: {
            nodeId: 'vps-1',
            localNodeId: 'desktop',
            remoteNodeId: 'vps-1',
            supported: true,
            pulledObservations: 4,
            pulledUpdatedObservations: 1,
            pulledConflicts: 0,
            pulledRelations: 2,
            pulledSessions: 0,
            pulledPrompts: 0,
            pushedObservations: 3,
            pushedUpdatedObservations: 0,
            pushedConflicts: 0,
            pushedRelations: 1,
            pushedSessions: 0,
            pushedPrompts: 0,
            pullPages: 1,
            pushPages: 1,
            lastPulledSeq: 14,
            lastPushedSeq: 15,
            syncedAtUnixSecs: 1_760_045_000,
            status: 'ok',
            error: null,
          },
        },
      },
      memorySyncingByNode: {},
      memorySyncErrorByNode: {},
      repoFreshnessByKey: {},
      repoFreshnessLoadingByKey: {},
      fastForwardingByKey: {},
      repoFreshnessErrorByKey: {},
    });

    render(<ProjectMemoryTab cwd="/repo/kite" />);
    const badge = await screen.findByTestId('pm-vps-sync-badge');
    expect(badge).toHaveTextContent('VPS Sync: Active');
    expect(badge).toHaveAttribute(
      'title',
      'Bidirectional VPS sync · 4 pushed · 7 pulled'
    );
  });

  it('formats singular/plural health issues and git export relations in EN and ES, and filters Review queue by scope', async () => {
    vi.mocked(projectMemoryIpc.diagnoseProjectMemory).mockResolvedValue({
      healthy: false,
      schemaVersion: 9,
      nodeId: 'local-node',
      changeSeq: 12,
      projectKey: 'kite',
      observationCount: 2,
      ftsObservationCount: 1,
      promptCount: 0,
      ftsPromptCount: 0,
      pendingJudgmentCount: 0,
      overdueReviewCount: 2,
      syncCursorLag: 0,
      checks: [
        { name: 'fts_parity', status: 'warn', detail: 'mismatch' },
        { name: 'sync_lag', status: 'warn', detail: 'lagging' },
      ],
    });
    vi.mocked(projectMemoryIpc.gitSyncProjectMemory).mockResolvedValueOnce({
      projectKey: 'kite',
      memoryDir: '.kite/memory',
      exportedObservations: 1,
      exportedRelations: 1,
      skippedNonProjectScope: 0,
      chunkFiles: ['observations-0001.jsonl'],
      manifestSha256: 'def',
    });
    vi.mocked(projectMemoryIpc.listProjectMemoryReviewQueue).mockResolvedValue([
      { ...OBS_A, id: 601, title: 'Project review item', scope: 'project', status: 'needs_review', needsReview: true },
      { ...OBS_B, id: 602, title: 'Personal review item', scope: 'personal', status: 'needs_review', needsReview: true },
    ]);

    const { unmount } = render(<ProjectMemoryTab cwd="/repo/kite" />);
    expect(await screen.findByTestId('pm-doctor-badge')).toHaveTextContent('2 health issues');

    fireEvent.click(screen.getByTestId('pm-git-export-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('pm-notice')).toHaveTextContent(
        'Exported 1 observation and 1 relation to .kite/memory/.'
      );
    });

    // Review queue filters by scopeTab (project vs personal vs all)
    fireEvent.click(screen.getByRole('button', { name: /^Review/i }));
    await screen.findByTestId('pm-obs-card-601');
    expect(screen.queryByTestId('pm-obs-card-602')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('pm-scope-personal'));
    await screen.findByTestId('pm-obs-card-602');
    expect(screen.queryByTestId('pm-obs-card-601')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('pm-scope-all'));
    await screen.findByTestId('pm-obs-card-601');
    expect(screen.getByTestId('pm-obs-card-602')).toBeInTheDocument();
    unmount();

    // Verify Spanish singular copy (1 aviso de salud, 1 relación)
    resetAppLocaleForTests('es');
    vi.mocked(projectMemoryIpc.diagnoseProjectMemory).mockResolvedValue({
      healthy: false,
      schemaVersion: 9,
      nodeId: 'local-node',
      changeSeq: 12,
      projectKey: 'kite',
      observationCount: 1,
      ftsObservationCount: 1,
      promptCount: 0,
      ftsPromptCount: 0,
      pendingJudgmentCount: 0,
      overdueReviewCount: 0,
      syncCursorLag: 0,
      checks: [{ name: 'fts_parity', status: 'warn', detail: 'mismatch' }],
    });
    vi.mocked(projectMemoryIpc.gitSyncProjectMemory).mockResolvedValueOnce({
      projectKey: 'kite',
      memoryDir: '.kite/memory',
      exportedObservations: 1,
      exportedRelations: 1,
      skippedNonProjectScope: 0,
      chunkFiles: ['observations-0001.jsonl'],
      manifestSha256: 'ghi',
    });

    render(<ProjectMemoryTab cwd="/repo/kite" />);
    expect(await screen.findByTestId('pm-doctor-badge')).toHaveTextContent('1 aviso de salud');
    fireEvent.click(screen.getByTestId('pm-git-export-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('pm-notice')).toHaveTextContent(
        'Exportado a .kite/memory/: 1 observación y 1 relación.'
      );
    });
  });
});
