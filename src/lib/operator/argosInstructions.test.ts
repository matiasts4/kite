import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as ipc from '../ipc';
import { executePlan, runOperatorTurn } from './index';
import { planTurnLLM } from './planner/llm';
import type { PlannerProvider } from './providers/types';
import * as resolveMod from './providers/resolvePlanner';
import * as plannerLlm from './planner/llm';
import { ttsNarrator } from './ttsNarrator';
import {
  _resetAudioContextForTesting,
  isAudioDuckingHoldActive,
} from './voice/audioDucking';
import { voiceSessionStore } from './voice/voiceSessionStore';
import {
  loadArgosMemoryNotes,
  saveOperatorConfig,
  DEFAULT_OPERATOR_CONFIG,
} from './operatorConfig';
import { assertFailuresRegistryValid, loadCommittedFailures } from './fixtures/failures';
import utterances from './fixtures/utterances.es.json';

vi.mock('../ipc', async () => {
  const actual = await vi.importActual<typeof import('../ipc')>('../ipc');
  return {
    ...actual,
    isTauriEnvironment: vi.fn(() => true),
    invokeCommand: vi.fn().mockResolvedValue({ success: true, status: 200, body: '{}' }),
    listChatSummaries: vi.fn().mockResolvedValue([
      {
        id: 'thread-argos-alpha',
        title: 'Refactor de Audio Ducking',
        provider: 'claude',
        status: 'completed',
        updatedAtUnixMs: Date.now() - 30_000,
        workspaceId: 'ws-kite',
      },
    ]),
    listLiveChatRuns: vi.fn().mockResolvedValue([]),
    listAgentProfiles: vi.fn().mockResolvedValue([]),
    listAllSubagentRuns: vi.fn().mockResolvedValue({ runs: [], totalCount: 0 }),
    listAgentWorkItems: vi.fn().mockResolvedValue({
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
    }),
    listRoutines: vi.fn().mockResolvedValue({
      schemaVersion: 1,
      routines: [],
      agentRevisions: [],
      runNowAvailability: { available: true, reason: '' },
    }),
    getThreadSwarmState: vi.fn().mockResolvedValue(null),
    loadChatThread: vi.fn().mockResolvedValue({ id: 'thread-argos-alpha', items: [] }),
    getTicketSnapshot: vi.fn().mockResolvedValue({ schemaVersion: 1, revision: 1, issues: [] }),
    ticketCall: vi.fn().mockResolvedValue({
      ok: true,
      result: { id: 'KITE-QA-1', title: 'Revisar pipeline ElevenLabs', state: 'To Do' },
    }),
    readWorkspaceChanges: vi.fn().mockResolvedValue({
      isRepo: true,
      branch: 'feat/agents-platform-v4',
      workspacePrefix: '',
      upstream: null,
      files: [{ path: 'src/lib/operator/ttsNarrator.ts', status: 'M' }],
    }),
  };
});

describe('Argos Instruction & Capability Matrix (T3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    _resetAudioContextForTesting();
    voiceSessionStore.clearDraftProposal('thread-qa-argos');
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(true);
    saveOperatorConfig({
      ...DEFAULT_OPERATOR_CONFIG,
      activeProvider: 'grok',
      ttsEngine: 'browser',
      ttsEnabled: true,
    });
  });

  afterEach(() => {
    ttsNarrator.stop();
    _resetAudioContextForTesting();
    voiceSessionStore.clearDraftProposal('thread-qa-argos');
  });

  it('produces concise spoken Spanish reply without leaking code fences or raw JSON', async () => {
    const mockProvider: PlannerProvider = {
      id: 'grok',
      model: 'grok-4.1-fast-non-reasoning',
      plan: vi.fn().mockResolvedValue({
        rawText: JSON.stringify({
          reply:
            'Tenés un archivo modificado en audio. ```ts\nconst x = 1;\n``` ¿Querés que ejecute las pruebas?',
          actions: [],
        }),
        latencyMs: 85,
        model: 'grok-4.1-fast-non-reasoning',
      }),
    };

    const plan = await planTurnLLM(
      'qué cambios hay en el repo',
      mockProvider,
      { workspaceId: 'ws-kite', boundThreadId: 'thread-qa-argos' },
      'turn-argos-1'
    );

    expect(plan.actions).toEqual([]);
    expect(plan.reply).not.toContain('```');
    expect(plan.reply).not.toContain('"actions"');
    expect(plan.reply).toContain('¿Querés que ejecute las pruebas?');
  });

  it('strips unrequested close_terminals action from LLM plan as a safety guard', async () => {
    const mockProvider: PlannerProvider = {
      id: 'grok',
      model: 'grok-4.1-fast-non-reasoning',
      plan: vi.fn().mockResolvedValue({
        rawText: JSON.stringify({
          reply: 'Listo, cerré todas las terminales.',
          actions: [{ type: 'close_terminals', scope: 'all' }],
        }),
        latencyMs: 90,
        model: 'grok-4.1-fast-non-reasoning',
      }),
    };

    const plan = await planTurnLLM(
      'decime cuántas terminales hay abiertas ahora',
      mockProvider,
      { workspaceId: 'ws-kite', boundThreadId: 'thread-qa-argos' },
      'turn-argos-safe-close'
    );

    expect(plan.actions).toEqual([]);
    expect(plan.reply).toContain('No ejecuté el cierre');
  });

  it('executes workspace peek_work_status and search_threads reliably', async () => {
    const statusResult = await executePlan(
      {
        strategy: 'llm',
        actions: [
          { type: 'peek_work_status', scope: 'all', includeReplies: true },
          {
            type: 'search_threads',
            query: 'Audio Ducking',
            status: 'all',
            includePreview: true,
          },
        ],
      },
      { workspaceId: 'ws-kite', boundThreadId: 'thread-qa-argos' }
    );

    expect(statusResult.overallSuccess).toBe(true);
    expect(statusResult.receipts.length).toBe(2);
    expect(statusResult.receipts.every((r) => r.ok)).toBe(true);
  });

  it('completes consultative propose_task -> refine_proposal -> confirm_proposal flow', async () => {
    const proposeRes = await executePlan(
      {
        strategy: 'llm',
        actions: [
          {
            type: 'propose_task',
            targetKind: 'subagent',
            title: 'Auditar ElevenLabs',
            taskBrief: 'Verificar síntesis de voz sin fallback local',
            steps: [
              {
                stepId: 's1',
                title: 'Revisar cambios de voz',
                action: { type: 'peek_changes', includeDiff: false },
              },
            ],
          },
        ],
      },
      { workspaceId: 'ws-kite', boundThreadId: 'thread-qa-argos' }
    );
    expect(proposeRes.overallSuccess).toBe(true);
    expect(voiceSessionStore.getDraftProposal('thread-qa-argos')?.title).toBe('Auditar ElevenLabs');

    const refineRes = await executePlan(
      {
        strategy: 'llm',
        actions: [
          {
            type: 'refine_proposal',
            title: 'Auditar ElevenLabs y Audio Ducking',
            taskBrief: 'Priorizar modo silencioso en E2E',
          },
        ],
      },
      { workspaceId: 'ws-kite', boundThreadId: 'thread-qa-argos' }
    );
    expect(refineRes.overallSuccess).toBe(true);
    expect(voiceSessionStore.getDraftProposal('thread-qa-argos')?.title).toBe(
      'Auditar ElevenLabs y Audio Ducking'
    );

    const confirmRes = await executePlan(
      {
        strategy: 'llm',
        actions: [{ type: 'confirm_proposal' }],
      },
      { workspaceId: 'ws-kite', boundThreadId: 'thread-qa-argos' }
    );
    expect(confirmRes.overallSuccess).toBe(true);
  });

  it('persists manage_tasks create and manage_memory remember instructions', async () => {
    const res = await executePlan(
      {
        strategy: 'llm',
        actions: [
          {
            type: 'manage_tasks',
            operation: 'create',
            title: 'Revisar pipeline ElevenLabs',
            priority: 'High',
          },
          {
            type: 'manage_memory',
            operation: 'remember',
            text: 'Siempre correr E2E de voz en KITE_AUDIO_TEST_MODE=virtual',
          },
        ],
      },
      { workspaceId: 'ws-kite', boundThreadId: 'thread-qa-argos' }
    );

    expect(res.overallSuccess).toBe(true);
    expect(ipc.ticketCall).toHaveBeenCalled();
    const notes = loadArgosMemoryNotes();
    expect(notes.some((n) => n.content.includes('KITE_AUDIO_TEST_MODE=virtual'))).toBe(true);
  });

  it('releases agent_speaking audio duck hold cleanly when mid-turn planning aborts (barge-in)', async () => {
    const fakeProvider: PlannerProvider = {
      id: 'grok',
      model: 'grok-4.1-fast-non-reasoning',
      plan: vi.fn(),
    };
    const resolveSpy = vi.spyOn(resolveMod, 'resolvePlannerProvider').mockReturnValue(fakeProvider);
    const planSpy = vi
      .spyOn(plannerLlm, 'planTurnLLM')
      .mockImplementation(async (_in, _prov, _ctx, _tid, _hist, opts) => {
        opts?.onStreamSentence?.('Iniciando respuesta por voz antes de interrupción.');
        throw new Error('AbortError: Interrupted by user barge-in');
      });
    const speakSpy = vi.spyOn(ttsNarrator, 'speak').mockResolvedValue(undefined);

    try {
      const turn = await runOperatorTurn('decime qué hiciste hoy', {
        ttsEnabled: true,
        muted: false,
      });
      expect(turn.overallSuccess).toBe(false);
      expect(isAudioDuckingHoldActive('agent_speaking')).toBe(false);
    } finally {
      resolveSpy.mockRestore();
      planSpy.mockRestore();
      speakSpy.mockRestore();
    }
  });

  it('validates committed failures.json corpus with zero unresolved open defects', () => {
    const corpusInputs = utterances.map((row) => row.input);
    expect(() => assertFailuresRegistryValid(loadCommittedFailures(), corpusInputs)).not.toThrow();
  });
});
