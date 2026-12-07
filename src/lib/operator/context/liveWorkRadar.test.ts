import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as ipc from '../../ipc';
import {
  buildLiveWorkRadar,
  formatLiveWorkBriefingEs,
  sortThreadsRunningFirst,
  unwrapChatSummaries,
} from './liveWorkRadar';
import {
  fetchWorkspaceSnapshot,
  formatWorkspaceRosterForPrompt,
  resetWorkspaceSnapshotCacheForTests,
} from './workspaceSnapshot';
import { formatReactObservation } from '../index';

vi.mock('../../ipc', async () => {
  const actual = await vi.importActual<typeof import('../../ipc')>('../../ipc');
  return {
    ...actual,
    isTauriEnvironment: vi.fn(() => true),
    invokeCommand: vi.fn(async () => ({ summaries: [] })),
    listChatSummaries: vi.fn(async () => []),
    listLiveChatRuns: vi.fn(async () => []),
    listAgentProfiles: vi.fn(async () => []),
    listAllSubagentRuns: vi.fn(async () => ({ runs: [], totalCount: 0 })),
    listAgentSuggestions: vi.fn(async () => ({
      agentId: '',
      suggestions: [],
      dismissedTitles: [],
      pendingCount: 0,
    })),
    getCampaignReviewDigest: vi.fn(async () => ({
      readyForReviewCount: 0,
      awaitingApprovalCount: 0,
      needsYouCount: 0,
      debateRejectedCount: 0,
      readySlices: [],
      awaitingApprovalSlices: [],
      campaignsCount: 0,
    })),
    listAgentWorkItems: vi.fn(async () => ({
      agentId: '',
      items: [],
      summary: {
        needsYouCount: 0,
        snoozedCount: 0,
        activeItemCount: 0,
        workingCount: 0,
        waitingCount: 0,
        plannedCount: 0,
        doneCount: 0,
      },
    })),
  };
});

describe('liveWorkRadar & workspaceSnapshot live awareness (S1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetWorkspaceSnapshotCacheForTests();
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(true);
  });

  afterEach(() => {
    resetWorkspaceSnapshotCacheForTests();
  });

  it('unwraps both { summaries: [...] } and legacy arrays from chat summary IPCs', () => {
    expect(unwrapChatSummaries({ summaries: [{ id: 'a', title: 'Alpha' }] })).toHaveLength(1);
    expect(unwrapChatSummaries([{ id: 'b', title: 'Beta' }])).toHaveLength(1);
    expect(unwrapChatSummaries(null)).toEqual([]);
  });

  it('merges live runs, unwrapped agent chats, work items needs_you, and concise replies into a spoken briefing', async () => {
    const now = Date.now();
    vi.mocked(ipc.listLiveChatRuns).mockResolvedValueOnce([
      {
        runId: 'run-1',
        threadId: 'th-nova',
        profileId: 'agent-nova',
        workspaceId: 'ws-kite',
        provider: 'claude',
        title: 'Audit auth',
        needsYou: false,
        startedAtUnixMs: now - 5_000,
        nextSequence: 12,
        line: 'Revisando middleware de permisos en auth.rs',
      },
      {
        runId: 'run-2',
        threadId: 'th-voice-live',
        profileId: null,
        workspaceId: 'ws-kite',
        provider: 'antigravity',
        title: 'Voice Mode Realtime',
        needsYou: true,
        startedAtUnixMs: now - 2_000,
        nextSequence: 4,
        line: 'Esperando confirmación para ejecutar pruebas',
      },
    ] as any);

    vi.mocked(ipc.listAgentProfiles).mockResolvedValueOnce([
      { id: 'agent-nova', name: 'Nova', engine: 'claude' } as any,
      { id: 'agent-orion', name: 'Orion', engine: 'codex' } as any,
    ]);

    vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd: string, args?: any) => {
      if (cmd === 'list_agent_chat_summaries' && args?.agentId === 'agent-orion') {
        return {
          summaries: [
            {
              id: 'th-orion',
              profileId: 'agent-orion',
              title: 'Orion: refactor tests',
              workspaceId: 'ws-kite',
              provider: 'codex',
              status: 'idle',
              hasContent: true,
              updatedAtUnixMs: now - 30_000,
            },
          ],
        };
      }
      return { summaries: [] };
    });

    vi.mocked(ipc.listAgentWorkItems).mockImplementation(async (agentId: string) => {
      if (agentId === 'agent-orion') {
        return {
          agentId,
          items: [],
          summary: {
            needsYouCount: 0,
            snoozedCount: 0,
            activeItemCount: 0,
            workingCount: 0,
            waitingCount: 0,
            plannedCount: 0,
            doneCount: 1,
          },
        };
      }
      return {
        agentId,
        items: [
          {
            id: 'wi-1',
            agentId,
            title: 'Revisar permisos de auth',
            status: 'working',
            options: [],
            version: 1,
            createdAtUnixMs: now - 6_000,
            updatedAtUnixMs: now - 1_000,
          },
        ],
        summary: {
          needsYouCount: 0,
          snoozedCount: 0,
          activeItemCount: 1,
          workingCount: 1,
          waitingCount: 0,
          plannedCount: 0,
          doneCount: 0,
        },
      };
    });

    vi.mocked(ipc.listChatSummaries).mockResolvedValueOnce([
      {
        id: 'th-voice-live',
        title: 'Voice Mode Realtime',
        workspaceId: 'ws-kite',
        provider: 'antigravity',
        status: 'running',
        pendingApproval: { toolName: 'run_tests', reason: 'ejecutar vitest en operator' },
        updatedAtUnixMs: now - 2_000,
      },
    ] as any);

    const radar = await buildLiveWorkRadar({
      workspaceId: 'ws-kite',
      includeReplies: true,
      readReply: async (tid) =>
        tid === 'th-orion'
          ? 'Se consolidaron los helpers de sesión y pasaron los 42 tests en verde.'
          : '',
    });

    expect(radar.runningCount).toBe(1);
    expect(radar.needsYouCount).toBe(1);
    expect(radar.agents.find((a) => a.name === 'Nova')?.status).toBe('running');
    expect(radar.agents.find((a) => a.name === 'Nova')?.liveLine).toContain('Revisando middleware de permisos');
    expect(radar.agents.find((a) => a.name === 'Nova')?.liveLine).not.toContain('auth.rs');
    expect(radar.agents.find((a) => a.name === 'Orion')?.status).toBe('completed');
    expect(radar.agents.find((a) => a.name === 'Orion')?.lastReplyPreview).toContain('42 tests');

    const briefing = formatLiveWorkBriefingEs(radar, { scope: 'all' });
    expect(briefing).toContain('Voice Mode Realtime');
    expect(briefing).toContain('esperando tu confirmación');
    expect(briefing).toContain('Nova sigue trabajando');
    expect(briefing).not.toContain('auth.rs');
    expect(briefing).toContain('Orion ya respondió');
    expect(briefing).not.toContain('th-orion');
  });

  it('sorts running threads ahead of newer idle threads so active work never drops off the 8-thread cap', async () => {
    const now = Date.now();
    const summaries = [
      ...Array.from({ length: 10 }, (_, i) => ({
        id: `idle-${i}`,
        title: `Idle Chat ${i}`,
        workspaceId: 'ws-kite',
        provider: 'claude',
        status: 'idle' as const,
        updatedAtUnixMs: now - i * 1_000,
      })),
      {
        id: 'running-old',
        title: 'Long Running Migration',
        workspaceId: 'ws-kite',
        provider: 'codex',
        status: 'running' as const,
        updatedAtUnixMs: now - 900_000,
      },
    ];

    const sorted = sortThreadsRunningFirst(summaries as any);
    expect(sorted[0].id).toBe('running-old');

    vi.mocked(ipc.listChatSummaries).mockResolvedValueOnce(summaries as any);
    vi.mocked(ipc.listLiveChatRuns).mockResolvedValueOnce([
      {
        runId: 'r-mig',
        threadId: 'running-old',
        workspaceId: 'ws-kite',
        provider: 'codex',
        title: 'Long Running Migration',
        needsYou: false,
        startedAtUnixMs: now - 900_000,
        nextSequence: 9,
        line: 'Applying schema batch 4/5',
      },
    ] as any);
    vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd: string, args?: any) => {
      if (cmd === 'list_agent_profiles') {
        return [{ id: 'p-1', name: 'Sentinel', engine: 'claude' }];
      }
      if (cmd === 'list_agent_chat_summaries' && args?.agentId === 'p-1') {
        return {
          summaries: [
            {
              id: 'agent-chat-1',
              profileId: 'p-1',
              title: 'Sentinel audit',
              workspaceId: 'ws-kite',
              provider: 'claude',
              status: 'running',
              updatedAtUnixMs: now - 500,
            },
          ],
        };
      }
      return { summaries: [] };
    });

    const snap = await fetchWorkspaceSnapshot('ws-kite', { forceRefresh: true });
    expect(snap.activeThreads[0].id).toBe('running-old');
    expect(snap.activeThreads[0].liveLine).toContain('schema batch');
    expect(snap.autonomousAgents[0].status).toBe('running');

    const promptRoster = formatWorkspaceRosterForPrompt({
      workspaceId: 'ws-kite',
      activeThreads: snap.activeThreads,
      autonomousAgents: snap.autonomousAgents,
      activeTerminals: [],
    });
    expect(promptRoster).toContain('EN EJECUCIÓN');
    expect(promptRoster).toContain('Long Running Migration');
    expect(promptRoster).toContain('Sentinel');
  });

  it('wires reactEnvelope into index.ts formatReactObservation so observations preserve >400 chars without raw JSON chopping', () => {
    const formatted = formatReactObservation([
      {
        actionIdx: 0,
        type: 'peek_work_status',
        ok: true,
        summaryEs: 'Hay 2 agentes trabajando y 2 hilos con resultados recientes.',
        data: {
          agents: [
            {
              name: 'Nova',
              status: 'running',
              provider: 'claude',
              liveLine: 'Analizando rutas de autorización en src-tauri/src/agents.rs y validando permisos.',
            },
            {
              name: 'Orion',
              status: 'completed',
              provider: 'codex',
              lastReplyPreview: 'Terminó la auditoría de memoria y propuso compactar el cache de hilos para reducir latencia.',
            },
          ],
          threads: [
            {
              name: 'Voice Mode Realtime',
              status: 'needs_you',
              needsYou: true,
              provider: 'antigravity',
              pendingQuestion: 'Confirmar ejecución de suite de integración en operator.',
            },
            {
              name: 'Refactor permisos workspace',
              status: 'running',
              provider: 'claude',
              liveLine: 'Corriendo verificación de contratos de IPC en chat_commands.',
            },
          ],
        },
      },
    ]);

    expect(formatted.length).toBeGreaterThan(400);
    expect(formatted).toContain('Nova [running]');
    expect(formatted).toContain('Orion [completed]');
    expect(formatted).toContain('Voice Mode Realtime [needs_you]');
    expect(formatted).toContain('Refactor permisos workspace [running]');
  });

  it('hydrates Look-Around suggestions without N+1 IPC on idle agents and summarizes campaign proposals in Spanish', async () => {
    vi.mocked(ipc.listAgentProfiles).mockResolvedValueOnce([
      { id: 'ag-nova', name: 'Nova', engine: 'claude' } as any,
      { id: 'ag-orion', name: 'Orion', engine: 'codex' } as any,
    ]);
    vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_rail_activity') {
        return [
          { agentId: 'ag-nova', pendingSuggestionsCount: 1 },
          { agentId: 'ag-orion', pendingSuggestionsCount: 0 },
        ];
      }
      return { summaries: [] };
    });
    vi.mocked(ipc.listAgentSuggestions).mockResolvedValueOnce({
      agentId: 'ag-nova',
      suggestions: [
        {
          id: 'sug-1',
          agentId: 'ag-nova',
          title: 'Optimizar caché de radar',
          why: 'Reduce latencia',
          ask: 'Optimiza el caché de radar',
          status: 'pending',
          createdAtUnixMs: Date.now(),
        },
      ],
      dismissedTitles: [],
      pendingCount: 1,
    });
    vi.mocked(ipc.getCampaignReviewDigest).mockResolvedValueOnce({
      readyForReviewCount: 1,
      awaitingApprovalCount: 1,
      needsYouCount: 0,
      debateRejectedCount: 0,
      awaitingApprovalSlices: [
        {
          id: 'slice-await',
          campaignId: 'camp-1',
          focusId: 'f-1',
          title: 'Endurecer validación de voz',
          summary: 'Guardia de confirmación',
          status: 'awaiting_approval',
          createdAtUnixMs: 1,
          updatedAtUnixMs: 2,
        },
      ],
      readySlices: [
        {
          id: 'slice-ready',
          campaignId: 'camp-1',
          focusId: 'f-2',
          title: 'Refactor de badges',
          summary: 'Listo',
          status: 'ready_for_review',
          createdAtUnixMs: 1,
          updatedAtUnixMs: 1,
        },
      ],
      campaignsCount: 1,
    });

    const radar = await buildLiveWorkRadar({ workspaceId: 'ws-kite' });

    expect(ipc.listAgentSuggestions).toHaveBeenCalledTimes(1);
    expect(ipc.listAgentSuggestions).toHaveBeenCalledWith('ag-nova', 'pending');
    expect(radar.suggestions).toHaveLength(1);
    expect(radar.suggestions?.[0].agentName).toBe('Nova');
    expect(radar.campaignProposals).toHaveLength(2);

    const briefing = formatLiveWorkBriefingEs(radar);
    expect(briefing).toContain('Look-Around');
    expect(briefing).toContain('Optimizar caché de radar');
    expect(briefing).toContain('esperando aprobación');
    expect(briefing).toContain('Endurecer validación de voz');
    expect(briefing).toContain('para revisar');
  });
});
