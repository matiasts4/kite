import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as ipc from '../../../ipc';
import { executePlan } from '../index';
import { executeResolveProactiveAction } from './resolveProactive';
import { classifyIntentSuites } from '../../planner/toolSuites';

vi.mock('../../../ipc', async () => {
  const actual = await vi.importActual<typeof import('../../../ipc')>('../../../ipc');
  return {
    ...actual,
    isTauriEnvironment: vi.fn(() => true),
    listAgentProfiles: vi.fn(async () => []),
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
    answerAgentWorkItem: vi.fn(async () => ({
      answered: true,
      item: {} as any,
      summary: {} as any,
    })),
    listAgentSuggestions: vi.fn(async () => ({
      agentId: '',
      suggestions: [],
      dismissedTitles: [],
      pendingCount: 0,
    })),
    acceptAgentSuggestion: vi.fn(async () => ({
      accepted: true,
      suggestion: {} as any,
      pendingCount: 0,
    })),
    dismissAgentSuggestion: vi.fn(async () => ({
      dismissed: true,
      suggestion: {} as any,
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
    approveCampaignProposal: vi.fn(async () => ({
      slice: {} as any,
      started: true,
    })),
    acceptCampaignSlice: vi.fn(async () => ({
      slice: {} as any,
    })),
    listLiveChatRuns: vi.fn(async () => []),
    loadChatThread: vi.fn(async () => null as any),
    respondChatApproval: vi.fn(async () => ({} as any)),
  };
});

describe('resolve_proactive_item (S2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(true);
  });

  it('routes Spanish proactive intents into the orchestration suite', () => {
    const suite = classifyIntentSuites('aprueba la propuesta de campaña de refactor');
    const names = suite.tools.map((t) => t.function.name);
    expect(names).toContain('resolve_proactive_item');
    expect(names).not.toContain('accept_campaign_slice');
  });

  it('blocks ambiguous matches without executing any mutation and lists top candidates', async () => {
    vi.mocked(ipc.getCampaignReviewDigest).mockResolvedValueOnce({
      readyForReviewCount: 0,
      awaitingApprovalCount: 2,
      needsYouCount: 0,
      debateRejectedCount: 0,
      readySlices: [],
      awaitingApprovalSlices: [
        {
          id: 'slice-1',
          campaignId: 'camp-1',
          focusId: 'f-1',
          title: 'Refactor de permisos IPC',
          summary: 'Endurecer validaciones',
          status: 'awaiting_approval',
          createdAtUnixMs: 1,
          updatedAtUnixMs: 1,
        },
        {
          id: 'slice-2',
          campaignId: 'camp-1',
          focusId: 'f-2',
          title: 'Refactor de cache en sidebar',
          summary: 'Optimizar renders',
          status: 'awaiting_approval',
          createdAtUnixMs: 2,
          updatedAtUnixMs: 2,
        },
      ],
      campaignsCount: 1,
    });

    const receipt = await executeResolveProactiveAction({
      type: 'resolve_proactive_item',
      operation: 'approve_campaign_proposal',
      targetQuery: 'refactor',
      confirmed: true,
    });

    expect(receipt.ok).toBe(false);
    expect(receipt.errorCode).toBe('AMBIGUOUS_MATCH');
    expect(receipt.spokenSummaryEs).toContain('Refactor de permisos IPC');
    expect(receipt.spokenSummaryEs).toContain('Refactor de cache en sidebar');
    expect(ipc.approveCampaignProposal).not.toHaveBeenCalled();
    expect(ipc.acceptCampaignSlice).not.toHaveBeenCalled();
  });

  it('requires confirmed: true before calling approveCampaignProposal (two-step confirmation guard)', async () => {
    const slice = {
      id: 'slice-auth',
      campaignId: 'camp-1',
      focusId: 'f-1',
      title: 'Auditar autenticación OAuth',
      summary: 'Validar tokens',
      status: 'awaiting_approval',
      createdAtUnixMs: 1,
      updatedAtUnixMs: 1,
    };
    vi.mocked(ipc.getCampaignReviewDigest).mockResolvedValue({
      readyForReviewCount: 0,
      awaitingApprovalCount: 1,
      needsYouCount: 0,
      debateRejectedCount: 0,
      readySlices: [],
      awaitingApprovalSlices: [slice],
      campaignsCount: 1,
    });

    const unconfirmed = await executeResolveProactiveAction({
      type: 'resolve_proactive_item',
      operation: 'approve_campaign_proposal',
      targetQuery: 'autenticacion oauth',
      confirmed: false,
    });

    expect(unconfirmed.ok).toBe(true);
    expect((unconfirmed.data as any).needsConfirmation).toBe(true);
    expect(unconfirmed.spokenSummaryEs).toContain('¿Confirmas');
    expect(ipc.approveCampaignProposal).not.toHaveBeenCalled();

    const confirmed = await executePlan({
      strategy: 'llm',
      actions: [
        {
          type: 'resolve_proactive_item',
          operation: 'approve_campaign_proposal',
          targetQuery: 'autenticacion oauth',
          confirmed: true,
        },
      ],
    });

    expect(confirmed.overallSuccess).toBe(true);
    expect(ipc.approveCampaignProposal).toHaveBeenCalledWith('slice-auth', true);
    expect(ipc.acceptCampaignSlice).not.toHaveBeenCalled();
  });

  it('forwards expectedVersion to answerAgentWorkItem and maps option labels accent-insensitively', async () => {
    vi.mocked(ipc.listAgentProfiles).mockResolvedValueOnce([
      { id: 'ag-nova', name: 'Nova', engine: 'claude' } as any,
    ]);
    vi.mocked(ipc.listAgentWorkItems).mockResolvedValue({
      agentId: 'ag-nova',
      items: [
        {
          id: 'wi-1',
          agentId: 'ag-nova',
          title: 'Migración de base de datos',
          status: 'needs_you',
          question: '¿Aplicamos migración ahora?',
          options: [
            { id: 'opt-dry', label: 'Solo validación' },
            { id: 'opt-apply', label: 'Aplicar migración' },
          ],
          version: 7,
          createdAtUnixMs: 1,
          updatedAtUnixMs: 1,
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
      },
    });

    const receipt = await executeResolveProactiveAction({
      type: 'resolve_proactive_item',
      operation: 'answer_needs_you',
      targetQuery: 'migracion',
      answer: 'aplicar migración',
    });

    expect(receipt.ok).toBe(true);
    expect(ipc.answerAgentWorkItem).toHaveBeenCalledWith({
      agentId: 'ag-nova',
      itemId: 'wi-1',
      expectedVersion: 7,
      optionId: 'opt-apply',
      answer: 'aplicar migración',
    });
  });

  it('surfaces version conflict errors gracefully in Spanish without crashing', async () => {
    vi.mocked(ipc.listAgentProfiles).mockResolvedValueOnce([
      { id: 'ag-nova', name: 'Nova', engine: 'claude' } as any,
    ]);
    vi.mocked(ipc.listAgentWorkItems).mockResolvedValue({
      agentId: 'ag-nova',
      items: [
        {
          id: 'wi-2',
          agentId: 'ag-nova',
          title: 'Revisar lint',
          status: 'needs_you',
          options: [],
          version: 3,
          createdAtUnixMs: 1,
          updatedAtUnixMs: 1,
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
      },
    });
    vi.mocked(ipc.answerAgentWorkItem).mockRejectedValueOnce(
      new Error('version conflict: expected 3 got 4')
    );

    const receipt = await executeResolveProactiveAction({
      type: 'resolve_proactive_item',
      operation: 'answer_needs_you',
      targetQuery: 'lint',
      answer: 'sí, procede',
    });

    expect(receipt.ok).toBe(false);
    expect(receipt.errorCode).toBe('VERSION_CONFLICT');
    expect(receipt.spokenSummaryEs).toContain('cambió mientras hablábamos');
  });

  it('accepts and dismisses Look-Around suggestions unambiguously', async () => {
    vi.mocked(ipc.listAgentProfiles).mockResolvedValue([
      { id: 'ag-orion', name: 'Orion', engine: 'codex' } as any,
    ]);
    vi.mocked(ipc.listAgentSuggestions).mockResolvedValue({
      agentId: 'ag-orion',
      suggestions: [
        {
          id: 'sug-1',
          agentId: 'ag-orion',
          title: 'Agregar tests de regresión al router',
          why: 'Falta cobertura',
          ask: 'Agrega tests unitarios al router de Argos',
          status: 'pending',
          createdAtUnixMs: 10,
        },
      ],
      dismissedTitles: [],
      pendingCount: 1,
    });
    vi.mocked(ipc.acceptAgentSuggestion).mockResolvedValueOnce({
      accepted: true,
      suggestion: {
        id: 'sug-1',
        agentId: 'ag-orion',
        title: 'Agregar tests de regresión al router',
        why: 'Falta cobertura',
        ask: 'Agrega tests unitarios al router de Argos',
        status: 'accepted',
        createdAtUnixMs: 10,
      },
      pendingCount: 0,
    });

    const acceptRes = await executeResolveProactiveAction({
      type: 'resolve_proactive_item',
      operation: 'accept_suggestion',
      targetQuery: 'tests router',
    });
    expect(acceptRes.ok).toBe(true);
    expect(ipc.acceptAgentSuggestion).toHaveBeenCalledWith('ag-orion', 'sug-1');
    expect(acceptRes.spokenSummaryEs).toContain('Agrega tests unitarios al router de Argos');

    const dismissRes = await executeResolveProactiveAction({
      type: 'resolve_proactive_item',
      operation: 'dismiss_suggestion',
      targetQuery: 'tests router',
    });
    expect(dismissRes.ok).toBe(true);
    expect(ipc.dismissAgentSuggestion).toHaveBeenCalledWith('ag-orion', 'sug-1');
  });

  it('blocks voice execution of worktree_merge_approval and commit_approval items', async () => {
    vi.mocked(ipc.listAgentProfiles).mockResolvedValue([
      { id: 'ag-nova', name: 'Nova', engine: 'claude' } as any,
    ]);
    vi.mocked(ipc.listAgentWorkItems).mockResolvedValue({
      agentId: 'ag-nova',
      items: [
        {
          id: 'wi-merge',
          agentId: 'ag-nova',
          title: 'Fusionar worktree en Swarm',
          status: 'needs_you',
          gateKind: 'worktree_merge_approval',
          sensitiveModules: ['Swarm'],
          targetPaths: ['src-tauri/src/chat/swarm/state.rs'],
          options: [
            { id: 'approve_and_apply', label: 'Approve & Apply', recommended: true },
            { id: 'discard', label: 'Discard' },
          ],
          version: 2,
          createdAtUnixMs: 1,
          updatedAtUnixMs: 1,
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

    const mergeReceipt = await executeResolveProactiveAction({
      type: 'resolve_proactive_item',
      operation: 'answer_needs_you',
      targetQuery: 'worktree',
      optionId: 'approve_and_apply',
      confirmed: true,
    });

    expect(mergeReceipt.ok).toBe(false);
    expect(mergeReceipt.errorCode).toBe('voice_approval_blocked');
    expect(mergeReceipt.spokenSummaryEs).toContain('punto de aprobación');
    expect(ipc.answerAgentWorkItem).not.toHaveBeenCalled();

    vi.mocked(ipc.listAgentWorkItems).mockResolvedValue({
      agentId: 'ag-nova',
      items: [
        {
          id: 'wi-commit',
          agentId: 'ag-nova',
          title: 'Commit diario en Chat',
          status: 'needs_you',
          gateKind: 'commit_approval',
          sensitiveModules: ['Chat'],
          options: [{ id: 'approve_and_apply', label: 'Approve & Apply' }],
          version: 1,
          createdAtUnixMs: 1,
          updatedAtUnixMs: 1,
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
        sensitiveModules: ['Chat'],
      },
    });

    const commitReceipt = await executeResolveProactiveAction({
      type: 'resolve_proactive_item',
      operation: 'answer_needs_you',
      targetQuery: 'commit diario',
      optionId: 'approve_and_apply',
      confirmed: true,
    });

    expect(commitReceipt.ok).toBe(false);
    expect(commitReceipt.errorCode).toBe('voice_approval_blocked');
    expect(ipc.answerAgentWorkItem).not.toHaveBeenCalled();
  });

  it('requires confirmed: true to approve live_tool_approval items, but allows immediate denial', async () => {
    vi.mocked(ipc.listAgentProfiles).mockResolvedValue([
      { id: 'ag-nova', name: 'Nova', engine: 'claude' } as any,
    ]);
    vi.mocked(ipc.listAgentWorkItems).mockResolvedValue({
      agentId: 'ag-nova',
      items: [
        {
          id: 'wi-live',
          agentId: 'ag-nova',
          title: 'Editar coordinador Swarm',
          status: 'needs_you',
          gateKind: 'live_tool_approval',
          sensitiveModules: ['Swarm'],
          options: [
            { id: 'allow_once', label: 'Approve once', recommended: true },
            { id: 'deny', label: 'Deny' },
          ],
          version: 5,
          createdAtUnixMs: 1,
          updatedAtUnixMs: 1,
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

    const unconfirmed = await executeResolveProactiveAction({
      type: 'resolve_proactive_item',
      operation: 'answer_needs_you',
      targetQuery: 'coordinador swarm',
      optionId: 'allow_once',
      confirmed: false,
    });

    expect(unconfirmed.ok).toBe(true);
    expect((unconfirmed.data as any).needsConfirmation).toBe(true);
    expect(unconfirmed.spokenSummaryEs).toContain('Swarm');
    expect(ipc.answerAgentWorkItem).not.toHaveBeenCalled();

    const denyReceipt = await executeResolveProactiveAction({
      type: 'resolve_proactive_item',
      operation: 'answer_needs_you',
      targetQuery: 'coordinador swarm',
      optionId: 'deny',
      confirmed: false,
    });
    expect(denyReceipt.ok).toBe(true);
    expect(ipc.answerAgentWorkItem).toHaveBeenCalledWith({
      agentId: 'ag-nova',
      itemId: 'wi-live',
      expectedVersion: 5,
      optionId: 'deny',
      answer: 'Deny',
    });

    vi.mocked(ipc.answerAgentWorkItem).mockClear();
    const confirmedReceipt = await executeResolveProactiveAction({
      type: 'resolve_proactive_item',
      operation: 'answer_needs_you',
      targetQuery: 'coordinador swarm',
      optionId: 'allow_once',
      confirmed: true,
    });
    expect(confirmedReceipt.ok).toBe(true);
    expect(ipc.answerAgentWorkItem).toHaveBeenCalledWith({
      agentId: 'ag-nova',
      itemId: 'wi-live',
      expectedVersion: 5,
      optionId: 'allow_once',
      answer: 'Approve once',
    });
  });

  it('bridges answer_needs_you to live runs/threads pendingApproval and calls respondChatApproval ONLY with confirmed: true', async () => {
    vi.mocked(ipc.listLiveChatRuns).mockResolvedValue([
      {
        runId: 'run-live-1',
        threadId: 'thread-live-1',
        profileId: 'ag-nova',
        workspaceId: 'ws-1',
        provider: 'claude',
        title: 'Refinar scheduler',
        needsYou: true,
        startedAtUnixMs: 1000,
        line: 'Waiting approval',
      },
    ]);
    vi.mocked(ipc.listAgentProfiles).mockResolvedValue([
      { id: 'ag-nova', name: 'Nova', engine: 'claude' } as any,
    ]);
    vi.mocked(ipc.loadChatThread).mockResolvedValue({
      id: 'thread-live-1',
      title: 'Refinar scheduler',
      provider: 'claude',
      agent: 'Nova',
      pendingApproval: {
        id: 'req-shell-1',
        toolName: 'bash',
        title: 'Run vitest suite',
        detail: 'npx vitest run',
        risk: 'low',
        impact: 'read-only check',
        sensitiveGate: null,
      },
    } as any);

    // Step 1: Without confirmed: true, must request confirmation and NOT call respondChatApproval
    const unconfirmed = await executeResolveProactiveAction({
      type: 'resolve_proactive_item',
      operation: 'answer_needs_you',
      targetQuery: 'vitest',
      answer: 'apruebo',
    });

    expect(unconfirmed.ok).toBe(true);
    expect((unconfirmed.data as any).needsConfirmation).toBe(true);
    expect((unconfirmed.data as any).source).toBe('live_chat_approval');
    expect((unconfirmed.data as any).threadId).toBe('thread-live-1');
    expect((unconfirmed.data as any).requestId).toBe('req-shell-1');
    expect((unconfirmed.data as any).decision).toBe('allowOnce');
    expect(ipc.respondChatApproval).not.toHaveBeenCalled();

    // Even a denial on a live chat pendingApproval requires confirmed: true
    const unconfirmedDeny = await executeResolveProactiveAction({
      type: 'resolve_proactive_item',
      operation: 'answer_needs_you',
      targetQuery: 'vitest',
      optionId: 'deny',
      confirmed: false,
    });
    expect(unconfirmedDeny.ok).toBe(true);
    expect((unconfirmedDeny.data as any).needsConfirmation).toBe(true);
    expect((unconfirmedDeny.data as any).decision).toBe('deny');
    expect(ipc.respondChatApproval).not.toHaveBeenCalled();

    // Step 2: With confirmed: true, invokes respondChatApproval
    const confirmedAllow = await executeResolveProactiveAction({
      type: 'resolve_proactive_item',
      operation: 'answer_needs_you',
      targetQuery: 'vitest',
      answer: 'apruebo',
      confirmed: true,
    });

    expect(confirmedAllow.ok).toBe(true);
    expect((confirmedAllow.data as any).source).toBe('live_chat_approval');
    expect(ipc.respondChatApproval).toHaveBeenCalledWith(
      'thread-live-1',
      'allowOnce',
      'req-shell-1'
    );

    vi.mocked(ipc.respondChatApproval).mockClear();
    const confirmedDeny = await executeResolveProactiveAction({
      type: 'resolve_proactive_item',
      operation: 'answer_needs_you',
      targetQuery: 'vitest',
      optionId: 'deny',
      confirmed: true,
    });
    expect(confirmedDeny.ok).toBe(true);
    expect(ipc.respondChatApproval).toHaveBeenCalledWith('thread-live-1', 'deny', 'req-shell-1');
  });

  it('inspects boundThreadId pendingApproval and blocks worktree_merge_approval / commit_approval on live chat threads', async () => {
    vi.mocked(ipc.listLiveChatRuns).mockResolvedValue([]);

    // 1. Live thread carrying worktree_merge_approval via boundThreadId
    vi.mocked(ipc.loadChatThread).mockResolvedValue({
      id: 'thread-bound-merge',
      title: 'Swarm merge thread',
      provider: 'claude',
      pendingApproval: {
        id: 'req-merge-1',
        toolName: 'worktree_merge_approval',
        title: 'Merge swarm worktree',
        detail: 'git merge swarm-branch',
        risk: 'high',
        impact: 'modifies repository',
        sensitiveGate: {
          matchedModules: ['Swarm'],
          matchedPaths: ['src-tauri/src/chat/swarm/state.rs'],
        },
      },
    } as any);

    const mergeBlocked = await executeResolveProactiveAction(
      {
        type: 'resolve_proactive_item',
        operation: 'answer_needs_you',
        targetQuery: 'merge swarm',
        confirmed: true,
      },
      0,
      { boundThreadId: 'thread-bound-merge' }
    );

    expect(mergeBlocked.ok).toBe(false);
    expect(mergeBlocked.errorCode).toBe('voice_approval_blocked');
    expect((mergeBlocked.data as any).blockedByVoiceGuard).toBe(true);
    expect((mergeBlocked.data as any).gateKind).toBe('worktree_merge_approval');
    expect(ipc.respondChatApproval).not.toHaveBeenCalled();

    // 2. Live thread carrying commit_approval
    vi.mocked(ipc.loadChatThread).mockResolvedValue({
      id: 'thread-bound-commit',
      title: 'Commit changes',
      provider: 'claude',
      pendingApproval: {
        id: 'req-commit-1',
        toolName: 'commit_approval',
        title: 'Commit local changes',
        detail: 'git commit -m "chore"',
        risk: 'medium',
        impact: 'local commit',
        sensitiveGate: {
          matchedModules: ['Chat'],
          matchedPaths: ['src-tauri/src/chat/mod.rs'],
        },
      },
    } as any);

    const commitBlocked = await executeResolveProactiveAction(
      {
        type: 'resolve_proactive_item',
        operation: 'answer_needs_you',
        targetQuery: 'commit local',
        confirmed: true,
      },
      0,
      { boundThreadId: 'thread-bound-commit' }
    );

    expect(commitBlocked.ok).toBe(false);
    expect(commitBlocked.errorCode).toBe('voice_approval_blocked');
    expect((commitBlocked.data as any).blockedByVoiceGuard).toBe(true);
    expect((commitBlocked.data as any).gateKind).toBe('commit_approval');
    expect(ipc.respondChatApproval).not.toHaveBeenCalled();

    // 3. Stale/already-resolved approval on re-fetch returns NOT_FOUND cleanly
    vi.mocked(ipc.loadChatThread)
      .mockResolvedValueOnce({
        id: 'thread-bound-stale',
        title: 'Run tests',
        provider: 'claude',
        pendingApproval: {
          id: 'req-stale-1',
          toolName: 'bash',
          title: 'Run check',
          detail: null,
          risk: 'low',
          impact: 'test',
        },
      } as any)
      .mockResolvedValueOnce({
        id: 'thread-bound-stale',
        title: 'Run tests',
        provider: 'claude',
        pendingApproval: null,
      } as any);

    const staleReceipt = await executeResolveProactiveAction(
      {
        type: 'resolve_proactive_item',
        operation: 'answer_needs_you',
        targetQuery: 'run check',
        confirmed: true,
      },
      0,
      { boundThreadId: 'thread-bound-stale' }
    );

    expect(staleReceipt.ok).toBe(false);
    expect(staleReceipt.errorCode).toBe('NOT_FOUND');
    expect(ipc.respondChatApproval).not.toHaveBeenCalled();
  });

  it('supports campaign_launch_approval in answer_needs_you with two-step confirmed: true guard', async () => {
    vi.mocked(ipc.listAgentProfiles).mockResolvedValue([
      { id: 'agent-1', name: 'Evolution Architect' } as any,
    ]);
    vi.mocked(ipc.listAgentWorkItems).mockResolvedValue({
      agentId: 'agent-1',
      items: [
        {
          id: 'item-camp-launch',
          agentId: 'agent-1',
          title: 'Campaña Roadmap Auth',
          status: 'needs_you',
          gateKind: 'campaign_launch_approval',
          linkedCampaignId: 'camp-99',
          options: [
            { id: 'approve_and_start', label: 'Aprobar e iniciar', recommended: true },
            { id: 'discard', label: 'Descartar', recommended: false },
          ],
          version: 3,
          createdAtUnixMs: 1,
          updatedAtUnixMs: 2,
        },
      ],
      summary: {} as any,
    });

    const step1 = await executeResolveProactiveAction({
      type: 'resolve_proactive_item',
      operation: 'answer_needs_you',
      targetQuery: 'Campaña Roadmap Auth',
      optionId: 'approve_and_start',
      confirmed: false,
    });

    expect(step1.ok).toBe(true);
    expect((step1.data as any).needsConfirmation).toBe(true);
    expect((step1.data as any).gateKind).toBe('campaign_launch_approval');
    expect((step1.data as any).linkedCampaignId).toBe('camp-99');
    expect(ipc.answerAgentWorkItem).not.toHaveBeenCalled();

    const step2 = await executeResolveProactiveAction({
      type: 'resolve_proactive_item',
      operation: 'answer_needs_you',
      targetQuery: 'Campaña Roadmap Auth',
      optionId: 'approve_and_start',
      confirmed: true,
    });

    expect(step2.ok).toBe(true);
    expect(ipc.answerAgentWorkItem).toHaveBeenCalledWith({
      agentId: 'agent-1',
      itemId: 'item-camp-launch',
      expectedVersion: 3,
      optionId: 'approve_and_start',
      answer: 'Aprobar e iniciar',
    });
  });
});
