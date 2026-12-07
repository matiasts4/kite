import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as ipc from '../ipc';
import { ExternalWorkStatusWatcher } from './workStatusWatcher';
import { voiceSessionStore } from './voice/voiceSessionStore';
import { voiceTurnArbitrator } from './voice/turnArbitrator';

vi.mock('../ipc', async () => {
  const actual = await vi.importActual<typeof import('../ipc')>('../ipc');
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

describe('ExternalWorkStatusWatcher — Proactive Thread & Agent Alerts in Voice Mode (S5)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(true);
    voiceTurnArbitrator.transition('listening');
    voiceSessionStore.startSession('voice-thread-main', 'thread');
    voiceSessionStore.setProgressUpdatesEnabled(true);
  });

  afterEach(() => {
    voiceSessionStore.stopSession();
    voiceTurnArbitrator.transition('idle');
  });

  it('announces when an external running agent finishes or a thread transitions to needs_you, ignoring bound voice thread', async () => {
    const now = Date.now();
    const spoken: string[] = [];

    // Poll 1 (seed): Nova is running, plus the active voice thread itself (must be ignored)
    vi.mocked(ipc.listAgentProfiles).mockResolvedValue([
      { id: 'ag-nova', name: 'Nova', engine: 'claude' } as any,
    ]);
    vi.mocked(ipc.listLiveChatRuns).mockResolvedValueOnce([
      {
        runId: 'run-nova',
        threadId: 'th-nova',
        profileId: 'ag-nova',
        workspaceId: 'ws-kite',
        provider: 'claude',
        title: 'Nova',
        needsYou: false,
        startedAtUnixMs: now - 3_000,
        nextSequence: 4,
        line: 'Corriendo tests',
      },
    ] as any);
    vi.mocked(ipc.listChatSummaries).mockResolvedValueOnce([
      {
        id: 'voice-thread-main',
        title: 'Sesión de voz',
        workspaceId: 'ws-kite',
        provider: 'antigravity',
        status: 'running',
        updatedAtUnixMs: now,
      },
      {
        id: 'th-deploy',
        title: 'Deploy Check',
        workspaceId: 'ws-kite',
        provider: 'codex',
        status: 'running',
        updatedAtUnixMs: now - 1_000,
      },
    ] as any);

    const watcher = new ExternalWorkStatusWatcher({
      getWorkspaceId: () => 'ws-kite',
      isVoiceSessionOpen: () => true,
      speak: (text) => {
        spoken.push(text);
      },
      readReply: async (tid) =>
        tid === 'th-nova' ? 'Se corrigió la validación y todos los tests pasaron.' : '',
    });

    // Initial poll seeds state silently
    const seedNotices = await watcher.pollOnce();
    expect(seedNotices).toEqual([]);
    expect(spoken).toEqual([]);

    // Poll 2: Nova finished, and Deploy Check entered needs_you
    vi.mocked(ipc.listLiveChatRuns).mockResolvedValueOnce([]);
    vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_chat_summaries') {
        return {
          summaries: [
            {
              id: 'th-nova',
              profileId: 'ag-nova',
              title: 'Nova',
              workspaceId: 'ws-kite',
              provider: 'claude',
              status: 'idle',
              hasContent: true,
              updatedAtUnixMs: now + 5_000,
            },
          ],
        };
      }
      return { summaries: [] };
    });
    vi.mocked(ipc.listChatSummaries).mockResolvedValueOnce([
      {
        id: 'th-deploy',
        title: 'Deploy Check',
        workspaceId: 'ws-kite',
        provider: 'codex',
        status: 'waiting',
        pendingApproval: { toolName: 'git_push', reason: 'subir rama al remoto' },
        updatedAtUnixMs: now + 5_000,
      },
    ] as any);

    const notices = await watcher.pollOnce();
    expect(notices).toHaveLength(2);
    expect(spoken).toHaveLength(1);
    expect(spoken[0]).toContain('Nova terminó');
    expect(spoken[0]).toContain('todos los tests pasaron');
    expect(spoken[0]).toContain('Deploy Check');
    expect(spoken[0]).toContain('espera tu confirmación');

    watcher.stop();
  });

  it('stays completely silent when progressUpdatesEnabled is false', async () => {
    voiceSessionStore.setProgressUpdatesEnabled(false);
    const spoken: string[] = [];
    const watcher = new ExternalWorkStatusWatcher({
      getWorkspaceId: () => 'ws-kite',
      isVoiceSessionOpen: () => true,
      speak: (t) => {
        spoken.push(t);
      },
    });
    const notices = await watcher.pollOnce();
    expect(notices).toEqual([]);
    expect(spoken).toEqual([]);
    watcher.stop();
  });

  it('T7/S5: does NOT emit unsolicited spoken completion alerts for manual sibling chat threads like "hola"', async () => {
    const now = Date.now();
    const spoken: string[] = [];

    // Poll 1 (seed): manual split-pane thread "hola" is running
    vi.mocked(ipc.listAgentProfiles).mockResolvedValue([]);
    vi.mocked(ipc.listLiveChatRuns).mockResolvedValueOnce([
      {
        runId: 'run-hola',
        threadId: 'th-hola',
        workspaceId: 'ws-kite',
        provider: 'antigravity',
        title: 'hola',
        needsYou: false,
        startedAtUnixMs: now - 1_000,
        nextSequence: 2,
        line: 'Escribiendo respuesta',
      },
    ] as any);
    vi.mocked(ipc.listChatSummaries).mockResolvedValueOnce([
      {
        id: 'th-hola',
        title: 'hola',
        workspaceId: 'ws-kite',
        provider: 'antigravity',
        status: 'running',
        updatedAtUnixMs: now,
      },
    ] as any);

    const watcher = new ExternalWorkStatusWatcher({
      getWorkspaceId: () => 'ws-kite',
      isVoiceSessionOpen: () => true,
      speak: (t) => {
        spoken.push(t);
      },
      readReply: async () => '¡Hola! ¿En qué puedo ayudarte hoy?',
    });

    await watcher.pollOnce();

    // Poll 2: manual thread "hola" completes normally (no needs_you approval gate)
    vi.mocked(ipc.listLiveChatRuns).mockResolvedValueOnce([]);
    vi.mocked(ipc.listChatSummaries).mockResolvedValueOnce([
      {
        id: 'th-hola',
        title: 'hola',
        workspaceId: 'ws-kite',
        provider: 'antigravity',
        status: 'idle',
        updatedAtUnixMs: now + 3_000,
      },
    ] as any);

    const notices = await watcher.pollOnce();
    expect(notices).toEqual([]);
    expect(spoken).toEqual([]);
    watcher.stop();
  });

  it('T18: skips per-profile IPC detail queries on routine polls when all profiles are idle', async () => {
    vi.mocked(ipc.listAgentProfiles).mockResolvedValue([
      { id: 'ag-1', name: 'Nova', engine: 'claude' } as any,
      { id: 'ag-2', name: 'Orion', engine: 'codex' } as any,
      { id: 'ag-3', name: 'Vega', engine: 'antigravity' } as any,
    ]);
    vi.mocked(ipc.listLiveChatRuns).mockResolvedValue([]);
    vi.mocked(ipc.listChatSummaries).mockResolvedValue([]);

    const watcher = new ExternalWorkStatusWatcher({
      getWorkspaceId: () => 'ws-kite',
      isVoiceSessionOpen: () => true,
      speak: vi.fn(),
    });

    // Initial seed performs a full sweep
    await watcher.pollOnce();
    vi.mocked(ipc.invokeCommand).mockClear();
    vi.mocked(ipc.listAgentWorkItems).mockClear();

    // Immediate routine poll while all 3 profiles are idle must skip per-profile IPCs
    await watcher.pollOnce();
    expect(vi.mocked(ipc.invokeCommand)).not.toHaveBeenCalledWith(
      'list_agent_chat_summaries',
      expect.anything()
    );
    expect(vi.mocked(ipc.listAgentWorkItems)).not.toHaveBeenCalled();

    watcher.stop();
  });

  it('seeds historical suggestions/proposals silently and announces only newly arriving items once', async () => {
    const spoken: string[] = [];
    vi.mocked(ipc.listAgentProfiles).mockResolvedValue([
      { id: 'ag-nova', name: 'Nova', engine: 'claude' } as any,
    ]);
    vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_rail_activity') {
        return [{ agentId: 'ag-nova', pendingSuggestionsCount: 1 }];
      }
      return { summaries: [] };
    });

    // Poll 1 (seed): 1 historical suggestion + 1 historical proposal (must not spam)
    vi.mocked(ipc.listAgentSuggestions).mockResolvedValueOnce({
      agentId: 'ag-nova',
      suggestions: [
        {
          id: 'sug-old',
          agentId: 'ag-nova',
          title: 'Sugerencia histórica',
          why: 'Old',
          ask: 'Old',
          status: 'pending',
          createdAtUnixMs: 1,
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
          id: 'slice-old',
          campaignId: 'c-1',
          focusId: 'f-1',
          title: 'Propuesta histórica',
          summary: 'Old',
          status: 'awaiting_approval',
          createdAtUnixMs: 1,
          updatedAtUnixMs: 1,
        },
      ],
      campaignsCount: 1,
    });

    const watcher = new ExternalWorkStatusWatcher({
      getWorkspaceId: () => 'ws-kite',
      isVoiceSessionOpen: () => true,
      speak: (text) => {
        spoken.push(text);
      },
    });

    const seedNotices = await watcher.pollOnce();
    expect(seedNotices).toEqual([]);
    expect(spoken).toEqual([]);

    // Poll 2: transient error / empty digest must NOT drop seen IDs
    vi.mocked(ipc.listAgentSuggestions).mockRejectedValueOnce(new Error('timeout'));
    vi.mocked(ipc.getCampaignReviewDigest).mockRejectedValueOnce(new Error('timeout'));
    const errNotices = await watcher.pollOnce();
    expect(errNotices).toEqual([]);

    // Poll 3: historical items reappear + 1 new suggestion + 1 new awaiting_approval proposal
    vi.mocked(ipc.listAgentSuggestions).mockResolvedValueOnce({
      agentId: 'ag-nova',
      suggestions: [
        {
          id: 'sug-old',
          agentId: 'ag-nova',
          title: 'Sugerencia histórica',
          why: 'Old',
          ask: 'Old',
          status: 'pending',
          createdAtUnixMs: 1,
        },
        {
          id: 'sug-new',
          agentId: 'ag-nova',
          title: 'Limpiar imports muertos',
          why: 'Higiene',
          ask: 'Limpia imports muertos',
          status: 'pending',
          createdAtUnixMs: Date.now(),
        },
      ],
      dismissedTitles: [],
      pendingCount: 2,
    });
    vi.mocked(ipc.getCampaignReviewDigest).mockResolvedValueOnce({
      readyForReviewCount: 0,
      awaitingApprovalCount: 2,
      needsYouCount: 0,
      debateRejectedCount: 0,
      readySlices: [],
      awaitingApprovalSlices: [
        {
          id: 'slice-old',
          campaignId: 'c-1',
          focusId: 'f-1',
          title: 'Propuesta histórica',
          summary: 'Old',
          status: 'awaiting_approval',
          createdAtUnixMs: 1,
          updatedAtUnixMs: 1,
        },
        {
          id: 'slice-new',
          campaignId: 'c-1',
          focusId: 'f-2',
          title: 'Mejorar telemetría de voz',
          summary: 'New',
          status: 'awaiting_approval',
          createdAtUnixMs: Date.now(),
          updatedAtUnixMs: Date.now(),
        },
      ],
      campaignsCount: 1,
    });

    const newNotices = await watcher.pollOnce();
    expect(newNotices).toHaveLength(2);
    expect(newNotices.join(' ')).not.toContain('histórica');
    expect(newNotices.join(' ')).toContain('Limpiar imports muertos');
    expect(newNotices.join(' ')).toContain('Mejorar telemetría de voz');
    expect(spoken).toHaveLength(1);
    expect(spoken[0]).toContain('Limpiar imports muertos');
    expect(spoken[0]).toContain('Mejorar telemetría de voz');

    watcher.stop();
  });

  it('announces incoming sensitive Needs You approvals by module name in Spanish', async () => {
    const now = Date.now();
    const spoken: string[] = [];

    vi.mocked(ipc.listAgentProfiles).mockResolvedValue([
      { id: 'ag-nova', name: 'Nova', engine: 'claude' } as any,
    ]);
    vi.mocked(ipc.listLiveChatRuns).mockResolvedValueOnce([
      {
        runId: 'run-nova',
        threadId: 'th-nova',
        profileId: 'ag-nova',
        workspaceId: 'ws-kite',
        provider: 'claude',
        title: 'Nova',
        needsYou: false,
        startedAtUnixMs: now - 2_000,
        nextSequence: 2,
        line: 'Analizando Swarm',
      },
    ] as any);
    vi.mocked(ipc.listChatSummaries).mockResolvedValueOnce([]);

    const watcher = new ExternalWorkStatusWatcher({
      getWorkspaceId: () => 'ws-kite',
      isVoiceSessionOpen: () => true,
      speak: (text) => {
        spoken.push(text);
      },
    });

    await watcher.pollOnce();

    vi.mocked(ipc.listLiveChatRuns).mockResolvedValueOnce([
      {
        runId: 'run-nova',
        threadId: 'th-nova',
        profileId: 'ag-nova',
        workspaceId: 'ws-kite',
        provider: 'claude',
        title: 'Nova',
        needsYou: true,
        startedAtUnixMs: now - 2_000,
        nextSequence: 3,
        line: 'Esperando aprobación',
      },
    ] as any);
    vi.mocked(ipc.listChatSummaries).mockResolvedValueOnce([]);
    vi.mocked(ipc.listAgentWorkItems).mockResolvedValue({
      agentId: 'ag-nova',
      items: [
        {
          id: 'wi-swarm-1',
          agentId: 'ag-nova',
          title: 'Editar state.rs en Swarm',
          status: 'needs_you',
          gateKind: 'live_tool_approval',
          sensitiveModules: ['Swarm'],
          question: '¿Autorizas editar src-tauri/src/chat/swarm/state.rs?',
          options: [
            { id: 'allow_once', label: 'Approve once', recommended: true },
            { id: 'deny', label: 'Deny' },
          ],
          version: 1,
          createdAtUnixMs: now,
          updatedAtUnixMs: now,
        },
      ],
      summary: {
        needsYouCount: 1,
        snoozedCount: 0,
        activeItemCount: 1,
        workingCount: 0,
        waitingCount: 0,
        plannedCount: 0,
        doneCount: 0,
        sensitiveApprovalCount: 1,
        sensitiveModules: ['Swarm'],
      },
    });

    const notices = await watcher.pollOnce();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('El agente Nova pidió aprobación para modificar Swarm');
    expect(spoken).toHaveLength(1);
    expect(spoken[0]).toContain('El agente Nova pidió aprobación para modificar Swarm');

    watcher.stop();
  });
});
