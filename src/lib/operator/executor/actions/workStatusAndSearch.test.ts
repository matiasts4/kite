import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as ipc from '../../../ipc';
import { executePlan } from '../index';
import {
  executePeekAgentsAction,
  executePeekWorkStatusAction,
  isPeekActionType,
} from './peekWorkspace';
import { executeNarrateAction } from './narrate';
import { classifyIntentSuites } from '../../planner/toolSuites';
import { normalizeSpanishVoiceStt } from '../../planner/voiceNormalizer';
import { consultChats } from '../../chatIndex';

vi.mock('../../../ipc', async () => {
  const actual = await vi.importActual<typeof import('../../../ipc')>('../../../ipc');
  return {
    ...actual,
    isTauriEnvironment: vi.fn(() => true),
    invokeCommand: vi.fn(async () => ({ summaries: [] })),
    listChatSummaries: vi.fn(async () => []),
    listLiveChatRuns: vi.fn(async () => []),
    listAgentProfiles: vi.fn(async () => []),
    listAllSubagentRuns: vi.fn(async () => ({ runs: [], totalCount: 0 })),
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
    listRoutines: vi.fn(async () => ({
      schemaVersion: 1,
      routines: [],
      agentRevisions: [],
      runNowAvailability: { available: true, reason: '' },
    })),
    getThreadSwarmState: vi.fn(async () => null),
    loadChatThread: vi.fn(async () => ({ id: '', items: [] })),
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
  };
});

describe('S2 & S3 — peek_work_status, search_threads, live peek_agents, narrate & toolSuites', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(true);
  });

  it('registers peek_work_status and search_threads as ReAct peek actions and includes them in inspect suite', () => {
    expect(isPeekActionType('peek_work_status')).toBe(true);
    expect(isPeekActionType('search_threads')).toBe(true);

    const statusSuite = classifyIntentSuites('¿qué tal van los agentes que están trabajando?');
    const statusNames = statusSuite.tools.map((t) => t.function.name);
    expect(statusNames).toContain('peek_work_status');
    expect(statusNames).toContain('search_threads');
    expect(statusNames).toContain('peek_search');
    expect(statusNames).toContain('read_finding');

    const normalized = normalizeSpanishVoiceStt('qué triads están corriendo ahora');
    expect(normalized.normalized).toBe('qué threads están corriendo ahora');
  });

  it('executes peek_work_status with concise live running + completed reply briefing', async () => {
    const now = Date.now();
    vi.mocked(ipc.listLiveChatRuns).mockResolvedValueOnce([
      {
        runId: 'run-a',
        threadId: 'th-nova',
        profileId: 'ag-nova',
        workspaceId: 'ws-1',
        provider: 'claude',
        title: 'Nova',
        needsYou: false,
        startedAtUnixMs: now - 4_000,
        nextSequence: 5,
        line: 'Evaluando tests de autorización',
      },
    ] as any);
    vi.mocked(ipc.listAgentProfiles).mockResolvedValueOnce([
      { id: 'ag-nova', name: 'Nova', engine: 'claude' } as any,
      { id: 'ag-orion', name: 'Orion', engine: 'codex' } as any,
    ]);
    vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd: string, payload?: any) => {
      if (cmd === 'list_agent_chat_summaries') {
        return {
          summaries: [
            {
              id: 'th-orion',
              profileId: 'ag-orion',
              title: 'Orion',
              workspaceId: 'ws-1',
              provider: 'codex',
              status: 'idle',
              hasContent: true,
              updatedAtUnixMs: now - 15_000,
            },
          ],
        };
      }
      if (cmd === 'dispatch_read' && payload?.address === 'thread:th-orion') {
        return { status: 'ok', text: 'Orion completó el parche y sugirió activar cache de tokens.' };
      }
      return {};
    });

    const receipt = await executePeekWorkStatusAction(
      { type: 'peek_work_status', scope: 'agents', includeReplies: true },
      0,
      { workspaceId: 'ws-1' }
    );

    expect(receipt.ok).toBe(true);
    expect(receipt.spokenSummaryEs).toContain('Nova sigue trabajando');
    expect(receipt.spokenSummaryEs).toContain('Orion ya respondió');
    expect(receipt.spokenSummaryEs).toContain('cache de tokens');
    expect((receipt.data as any).runningCount).toBe(1);
  });

  it('peek_agents preserves real live running status for autonomous agents instead of overwriting with idle', async () => {
    const now = Date.now();
    vi.mocked(ipc.listLiveChatRuns).mockResolvedValueOnce([
      {
        runId: 'run-1',
        threadId: 'th-a1',
        profileId: 'agent-1',
        workspaceId: 'ws-1',
        provider: 'claude',
        title: 'Nova audit',
        needsYou: false,
        startedAtUnixMs: now - 2_000,
        nextSequence: 3,
        line: 'Inspeccionando dispatch_wire',
      },
    ] as any);
    vi.mocked(ipc.listAgentProfiles).mockResolvedValueOnce([
      // Note: real AgentProfile has NO `.status` field!
      { id: 'agent-1', name: 'Nova', engine: 'claude' } as any,
    ]);

    const receipt = await executePeekAgentsAction(
      { type: 'peek_agents', scope: 'all' },
      0,
      { workspaceId: 'ws-1' }
    );

    expect(receipt.ok).toBe(true);
    const data = receipt.data as any;
    expect(data.autonomousAgents[0].name).toBe('Nova');
    expect(data.autonomousAgents[0].status).toBe('running');
    expect(data.autonomousAgents[0].liveLine).toContain('dispatch wire');
  });

  it('executes search_threads via executePlan and supports collective narrate_summary', async () => {
    const now = Date.now();
    vi.mocked(ipc.listChatSummaries).mockResolvedValue([
      {
        id: 'th-voice',
        title: 'Voice Mode Coupling',
        workspaceId: 'ws-1',
        provider: 'antigravity',
        status: 'running',
        updatedAtUnixMs: now - 1_000,
      },
    ] as any);
    vi.mocked(ipc.listLiveChatRuns).mockResolvedValue([
      {
        runId: 'r-v',
        threadId: 'th-voice',
        workspaceId: 'ws-1',
        provider: 'antigravity',
        title: 'Voice Mode Coupling',
        needsYou: false,
        startedAtUnixMs: now - 1_000,
        nextSequence: 2,
        line: 'Conectando RealtimeVoiceBridge',
      },
    ] as any);

    const execRes = await executePlan(
      {
        strategy: 'llm',
        actions: [{ type: 'search_threads', query: 'voice mode', status: 'all', includePreview: false }],
      },
      { workspaceId: 'ws-1' },
      'turn-search-1'
    );

    expect(execRes.overallSuccess).toBe(true);
    expect(execRes.receipts[0].type).toBe('search_threads');
    expect((execRes.receipts[0].data as any).matches[0].id).toBe('th-voice');

    const narrateRes = await executeNarrateAction({ target: 'todos' }, 0, { workspaceId: 'ws-1' });
    expect(narrateRes.ok).toBe(true);
    expect(narrateRes.spokenSummaryEs).toContain('Voice Mode Coupling');
  });

  it('broadens consultChats for natural Spanish topical thread questions without breaking index mode', async () => {
    const calls: string[] = [];
    const reader = {
      read(id: string) {
        calls.push(id);
        return `Body of ${id}`;
      },
    };
    const catalog = {
      entries: [
        { id: 't-perm', title: 'Revisión de permisos WASAPI', cli: 'claude', lastDecision: 'Ajustar guard' },
        { id: 't-ui', title: 'Sidebar hairline', cli: 'codex', lastDecision: 'Borde 1px' },
      ],
    };

    const res = await consultChats('¿qué pasó en el thread de permisos?', catalog, reader);
    expect(res.kind).toBe('read');
    expect(calls).toEqual(['t-perm']);

    // Stop-words ("de") must not block multi-token Spanish topical matching
    const res2 = await consultChats('el hilo donde vimos permisos de WASAPI', catalog, reader);
    expect(res2.kind).toBe('read');
    expect(calls).toEqual(['t-perm', 't-perm']);
  });

  it('includes pending suggestions and campaign proposals in peek_work_status spoken briefing', async () => {
    vi.mocked(ipc.listAgentProfiles).mockResolvedValueOnce([
      { id: 'ag-nova', name: 'Nova', engine: 'claude' } as any,
    ]);
    vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_rail_activity') {
        return [{ agentId: 'ag-nova', pendingSuggestionsCount: 1 }];
      }
      return { summaries: [] };
    });
    vi.mocked(ipc.listAgentSuggestions).mockResolvedValueOnce({
      agentId: 'ag-nova',
      suggestions: [
        {
          id: 'sug-peek',
          agentId: 'ag-nova',
          title: 'Revisar cobertura E2E',
          why: 'Falta cobertura',
          ask: 'Agrega pruebas E2E',
          status: 'pending',
          createdAtUnixMs: Date.now(),
        },
      ],
      dismissedTitles: [],
      pendingCount: 1,
    });
    vi.mocked(ipc.getCampaignReviewDigest).mockResolvedValueOnce({
      readyForReviewCount: 0,
      awaitingApprovalCount: 1,
      needsYouCount: 0,
      debateRejectedCount: 0,
      readySlices: [],
      awaitingApprovalSlices: [
        {
          id: 'sl-1',
          campaignId: 'c-1',
          focusId: 'f-1',
          title: 'Consolidar métricas de voz',
          summary: 'Propuesta lista',
          status: 'awaiting_approval',
          createdAtUnixMs: 1,
          updatedAtUnixMs: 2,
        },
      ],
      campaignsCount: 1,
    });

    const receipt = await executePeekWorkStatusAction(
      { type: 'peek_work_status', scope: 'all', onlyActive: false, includeReplies: false },
      0,
      { workspaceId: 'ws-1' }
    );

    expect(receipt.ok).toBe(true);
    expect(receipt.spokenSummaryEs).toContain('Revisar cobertura E2E');
    expect(receipt.spokenSummaryEs).toContain('Consolidar métricas de voz');
    expect((receipt.data as any).pendingSuggestionsCount).toBe(1);
    expect((receipt.data as any).campaignProposalsCount).toBe(1);
  });
});
