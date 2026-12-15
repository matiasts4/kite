import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EARLY_VOICE_ACK_THRESHOLD_MS,
  OperatorTurnInterruptedError,
  pickEarlyVoiceAck,
  runOperatorTurn,
} from '../index';
import * as llmModule from '../planner/llm';
import * as executorModule from '../executor';
import { runLedger } from '../runLedger';
import { clearTurnTraces, getTurnTrace } from '../trace/trace';
import { ttsNarrator } from '../ttsNarrator';
import type { OperatorPlan, TurnContext } from '../contract';
import type { PlannerProvider } from '../providers/types';
import { RealtimeVoiceBridge } from './realtimeBridge';

const baseContext: TurnContext = {
  mode: 'code',
  workspaceId: 'ws-1',
  workspaceName: 'kite',
  workspacePath: 'C:/repo/kite',
  registeredWorkspaces: [{ id: 'ws-1', name: 'kite', path: 'C:/repo/kite', isActive: true }],
};

const fakeProvider: PlannerProvider = {
  id: 'grok',
  plan: async () => ({ rawText: '{}', latencyMs: 10, model: 'grok-4-fast' }),
};

describe('S1: Early Voice Ack, Preamble & Barge-In Fluency', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    clearTurnTraces();
    vi.spyOn(ttsNarrator, 'speak').mockResolvedValue(undefined as any);
  });

  it('pickEarlyVoiceAck rotates without repeating consecutive phrases in es and en', () => {
    expect(EARLY_VOICE_ACK_THRESHOLD_MS).toBeGreaterThanOrEqual(1500);

    const es1 = pickEarlyVoiceAck('peek', 'es');
    const es2 = pickEarlyVoiceAck('peek', 'es');
    const es3 = pickEarlyVoiceAck('peek', 'es');
    expect(es1).not.toBe(es2);
    expect(es2).not.toBe(es3);

    const slow1 = pickEarlyVoiceAck('slow_plan', 'es');
    const slow2 = pickEarlyVoiceAck('slow_plan', 'es');
    expect(slow1).not.toBe(slow2);

    const en1 = pickEarlyVoiceAck('peek', 'en');
    const en2 = pickEarlyVoiceAck('peek', 'en');
    expect(en1).not.toBe(en2);
  });

  it('emits non-repetitive slow_plan early ack when planning exceeds threshold, records runLedger, and speaks final reply', async () => {
    const turnId = 'turn-slow-plan-1';
    const spoken: string[] = [];

    vi.spyOn(llmModule, 'planTurnLLM').mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 80));
      return {
        strategy: 'llm',
        actions: [],
        answer: 'Todo en orden con el repositorio.',
        reply: 'Todo en orden con el repositorio.',
        streamedAnswer: false,
      } satisfies OperatorPlan;
    });

    const res = await runOperatorTurn('¿Cómo está todo en el repositorio?', {
      turnId,
      source: 'voz',
      provider: fakeProvider,
      context: baseContext,
      ttsEnabled: true,
      earlyAckDelayMs: 20,
      onStreamSentence: (s) => spoken.push(s),
    });

    expect(res.overallSuccess).toBe(true);
    expect(spoken.length).toBe(2);
    expect(spoken[1]).toBe('Todo en orden con el repositorio.');

    const run = runLedger.getRun(turnId);
    expect(run?.timestamps.ttsRequestAt).toBeTypeOf('number');

    const earlyAckTrace = getTurnTrace(turnId)?.events.find(
      (e) => (e as any).ev === 'tts.early_ack'
    ) as any;
    expect(earlyAckTrace).toBeDefined();
    expect(earlyAckTrace.reason).toBe('slow_plan');
    expect(earlyAckTrace.text).toBe(spoken[0]);
  });

  it('emits peek early ack before executing ReAct peek_* hop and then streams final answer', async () => {
    const turnId = 'turn-peek-1';
    const timeline: string[] = [];

    let callIdx = 0;
    vi.spyOn(llmModule, 'planTurnLLM').mockImplementation(async (_in, _p, _c, _t, _h, opts) => {
      callIdx += 1;
      if (callIdx === 1) {
        return {
          strategy: 'llm',
          actions: [{ type: 'peek_work_status', scope: 'all', includeReplies: true }],
        } satisfies OperatorPlan;
      }
      opts?.onStreamSentence?.('No hay tareas bloqueadas.');
      return {
        strategy: 'llm',
        actions: [],
        answer: 'No hay tareas bloqueadas.',
        reply: 'No hay tareas bloqueadas.',
        streamedAnswer: true,
      } satisfies OperatorPlan;
    });

    vi.spyOn(executorModule, 'executePlan').mockImplementation(async (plan) => {
      timeline.push(`exec:${plan.actions[0]?.type ?? 'none'}`);
      return {
        receipts: [{ actionIdx: 0, type: 'peek_work_status', ok: true, summaryEs: 'Sin bloqueos' }],
        reply: 'No hay tareas bloqueadas.',
        overallSuccess: true,
      };
    });

    const res = await runOperatorTurn('¿Por qué falla el login cuando expira el token?', {
      turnId,
      source: 'voz',
      provider: fakeProvider,
      context: baseContext,
      ttsEnabled: true,
      earlyAckDelayMs: 5000,
      onStreamSentence: (s) => timeline.push(`tts:${s}`),
    });

    expect(res.overallSuccess).toBe(true);
    expect(timeline[0]).toMatch(/^tts:/);
    expect(timeline[1]).toBe('exec:peek_work_status');
    expect(timeline[2]).toBe('tts:No hay tareas bloqueadas.');
    // Should not repeat final answer when streamedAnswer is true
    expect(timeline.filter((x) => x.startsWith('tts:'))).toHaveLength(2);
  });

  it('fast streamed preamble suppresses optimistic ack and slow_plan ack, then emits verified post-execution reply', async () => {
    const turnId = 'turn-preamble-1';
    const spoken: string[] = [];

    vi.spyOn(llmModule, 'planTurnLLM').mockImplementation(async (_in, _p, _c, _t, _h, opts) => {
      opts?.onStreamSentence?.('Dale, lanzo ese subagente ahora.');
      return {
        strategy: 'llm',
        actions: [{ type: 'spawn_subagent', via: 'thread', task: 'Revisar auth' }],
        preamble: 'Dale, lanzo ese subagente ahora.',
        streamedPreamble: true,
        streamedAnswer: false,
      } satisfies OperatorPlan;
    });

    vi.spyOn(executorModule, 'executePlan').mockResolvedValue({
      receipts: [{ actionIdx: 0, type: 'spawn_subagent', ok: true, summaryEs: 'Subagente lanzado' }],
      reply: 'Lancé el subagente para revisar auth.',
      overallSuccess: true,
    });

    const res = await runOperatorTurn(
      'Necesito que investigues por qué falla el login y delegues un subagente para corregirlo',
      {
      turnId,
      source: 'voz',
      provider: fakeProvider,
      context: baseContext,
      ttsEnabled: true,
      earlyAckDelayMs: 10,
      onStreamSentence: (s) => spoken.push(s),
    });

    expect(res.overallSuccess).toBe(true);
    expect(spoken).toEqual([
      'Dale, lanzo ese subagente ahora.',
      'Lancé el subagente para revisar auth.',
    ]);
    expect(ttsNarrator.speak).not.toHaveBeenCalled();
  });

  it('cancels early ack timer cleanly on barge-in abort with zero spoken sentences', async () => {
    const turnId = 'turn-barge-in-1';
    const spoken: string[] = [];
    const controller = new AbortController();

    vi.spyOn(llmModule, 'planTurnLLM').mockImplementation(async (_in, _p, _c, _t, _h, opts) => {
      return new Promise((_, reject) => {
        opts?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    });

    setTimeout(() => controller.abort(), 15);

    await expect(
      runOperatorTurn('Analiza toda la arquitectura', {
        turnId,
        source: 'voz',
        provider: fakeProvider,
        context: baseContext,
        ttsEnabled: true,
        earlyAckDelayMs: 50,
        signal: controller.signal,
        onStreamSentence: (s) => spoken.push(s),
      })
    ).rejects.toThrow(OperatorTurnInterruptedError);

    await new Promise((r) => setTimeout(r, 70));
    expect(spoken).toEqual([]);
    expect(ttsNarrator.speak).not.toHaveBeenCalled();
  });

  it('keeps fast stay_silent turns strictly silent', async () => {
    const turnId = 'turn-silent-1';
    const spoken: string[] = [];

    vi.spyOn(llmModule, 'planTurnLLM').mockResolvedValue({
      strategy: 'llm',
      actions: [{ type: 'stay_silent', reason: 'background_noise' }],
      streamedAnswer: false,
    });

    vi.spyOn(executorModule, 'executePlan').mockResolvedValue({
      receipts: [{ actionIdx: 0, type: 'stay_silent', ok: true, summaryEs: '' }],
      reply: '',
      overallSuccess: true,
    });

    const res = await runOperatorTurn('mmh', {
      turnId,
      source: 'voz',
      provider: fakeProvider,
      context: baseContext,
      ttsEnabled: true,
      earlyAckDelayMs: 500,
      onStreamSentence: (s) => spoken.push(s),
    });

    expect(res.reply).toBe('');
    expect(spoken).toEqual([]);
    expect(ttsNarrator.speak).not.toHaveBeenCalled();
  });

  it('never emits early ack on silent text turns without onStreamSentence', async () => {
    const turnId = 'turn-text-silent-1';

    vi.spyOn(llmModule, 'planTurnLLM').mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 50));
      return {
        strategy: 'llm',
        actions: [],
        answer: 'Respuesta en texto.',
        reply: 'Respuesta en texto.',
      } satisfies OperatorPlan;
    });

    const res = await runOperatorTurn('Explicame el flujo', {
      turnId,
      source: 'texto',
      provider: fakeProvider,
      context: baseContext,
      ttsEnabled: false,
      earlyAckDelayMs: 10,
    });

    expect(res.reply).toBe('Respuesta en texto.');
    expect(ttsNarrator.speak).not.toHaveBeenCalled();
    const earlyAckTrace = getTurnTrace(turnId)?.events.find(
      (e) => (e as any).ev === 'tts.early_ack'
    );
    expect(earlyAckTrace).toBeUndefined();
  });

  it('records realtime transport and firstActionStartAt in runLedger on call_thinker_agent', async () => {
    const turnId = 'rt-thinker-ledger-1';
    vi.spyOn(executorModule, 'executePlan').mockResolvedValue({
      receipts: [{ actionIdx: 0, type: 'spawn_subagent', ok: true, summaryEs: 'ok' }],
      reply: 'Subagente lanzado.',
      overallSuccess: true,
    });

    const bridge = new RealtimeVoiceBridge();
    const res = await bridge.handleToolCallEvent(
      {
        callId: 'call-1',
        name: 'call_thinker_agent',
        arguments: JSON.stringify({ task: 'Auditar errores', targetKind: 'subagent' }),
      },
      baseContext,
      turnId
    );

    expect(res.ok).toBe(true);
    const run = runLedger.getRun(turnId);
    expect(run?.transport).toBe('realtime');
    expect(run?.timestamps.firstActionStartAt).toBeTypeOf('number');
  });
});
