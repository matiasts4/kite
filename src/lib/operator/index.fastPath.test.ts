import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ARGOS_PRIMARY_AGENT_ID } from './argosIdentity';
import { publishStageSnapshot, resetStageSnapshotForTests } from './context/stageSnapshot';
import * as workspaceSnapshotMod from './context/workspaceSnapshot';
import * as episodicMemoryMod from './context/episodicMemory';
import { sendUiAck, type UiBusRequestPayload } from './executor/ui-bus';
import { runOperatorTurn } from './index';
import type { PlannerProvider } from './providers/types';
import { runLedger } from './runLedger';
import { ttsNarrator } from './ttsNarrator';
import { DEFAULT_OPERATOR_CONFIG, saveOperatorConfig } from './operatorConfig';
import * as voiceSoundCues from './voice/voiceSoundCues';
import {
  ARGOS_DIRECTOR_SESSION_KEY,
  shouldPromoteDirectorVoiceSession,
  voiceSessionStore,
} from './voice/voiceSessionStore';
import * as ipc from '../ipc';

vi.mock('../ipc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../ipc')>();
  return {
    ...actual,
    isTauriEnvironment: vi.fn(() => true),
    invokeCommand: vi.fn(async () => ({})),
    listChatSummaries: vi.fn(async () => [
      {
        id: 'thr-pagos-9',
        title: 'Integración de Pagos',
        provider: 'claude',
        status: 'idle',
        updatedAtUnixMs: 2500,
        workspaceId: 'ws-kite',
      },
    ]),
    listLiveChatRuns: vi.fn(async () => []),
  };
});

describe('runOperatorTurn — Pre-context L0 Fast-Path Bypass & Telemetry (S1, S5)', () => {
  const uiRequests: UiBusRequestPayload[] = [];
  const onUiReq = (ev: Event) => {
    const detail = (ev as CustomEvent<UiBusRequestPayload>).detail;
    uiRequests.push(detail);
    sendUiAck({ reqId: detail.reqId, ok: true, data: detail.payload });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    uiRequests.length = 0;
    localStorage.clear();
    voiceSessionStore.stopSession();
    resetStageSnapshotForTests();
    workspaceSnapshotMod.resetWorkspaceSnapshotCacheForTests();
    episodicMemoryMod.resetEpisodicMemoryCacheForTests();
    publishStageSnapshot({
      workMode: 'chat',
      threadSurface: 'thread',
      activeOverlay: 'none',
      selectedThreadId: 'thr-1',
      selectedThreadTitle: 'Autenticación',
      openThreadIds: ['thr-1', 'thr-2'],
      openThreads: [
        { id: 'thr-1', title: 'Autenticación' },
        { id: 'thr-2', title: 'RightDock UI' },
      ],
      focusedThreadId: 'thr-1',
      splitPaneCount: 2,
      sidebarVisible: true,
      rightDockVisible: false,
    });
    window.addEventListener('kite:op-request', onUiReq);
  });

  afterEach(() => {
    window.removeEventListener('kite:op-request', onUiReq);
    voiceSessionStore.stopSession();
    resetStageSnapshotForTests();
    workspaceSnapshotMod.resetWorkspaceSnapshotCacheForTests();
    episodicMemoryMod.resetEpisodicMemoryCacheForTests();
    vi.restoreAllMocks();
  });

  it('bypasses buildEnrichedTurnContext, episodicMemory, and LLM on Tier-A Director UI hits in Voice Mode', async () => {
    voiceSessionStore.startSession(null, 'orb', {
      agentId: ARGOS_PRIMARY_AGENT_ID,
      agentName: 'Argos',
    });

    const buildCtxSpy = vi.spyOn(workspaceSnapshotMod, 'buildEnrichedTurnContext');
    const episodicSpy = vi.spyOn(episodicMemoryMod, 'loadWorkspaceEpisodicMemory');
    const planSpy = vi.fn();
    const mockProvider: PlannerProvider = { id: 'mock-llm', plan: planSpy };

    const res = await runOperatorTurn('oculta la barra lateral izquierda', {
      source: 'voz',
      provider: mockProvider,
      workspaceId: 'ws-kite',
      ttsEnabled: false,
    });

    expect(res.overallSuccess).toBe(true);
    expect(res.strategy).toBe('heuristic');
    expect(buildCtxSpy).not.toHaveBeenCalled();
    expect(episodicSpy).not.toHaveBeenCalled();
    expect(planSpy).not.toHaveBeenCalled();
    expect(uiRequests).toHaveLength(1);
    expect(uiRequests[0].kind).toBe('control-dock');
    expect(uiRequests[0].payload).toMatchObject({
      operation: 'toggle_dock',
      region: 'left-sidebar',
      visible: false,
    });

    const ledgerRun = runLedger.getRun(res.turnId);
    expect(ledgerRun?.tier).toBe('L0');
    expect(ledgerRun?.fastIntentId).toBe('director.dock_hide_left-sidebar');
    expect(ledgerRun?.fastIntentTier).toBe('tier_a_zero_ipc');
    expect(ledgerRun?.fastIntentBypassedContext).toBe(true);

    // Ephemeral quick UI turn must never promote to a persistent Argos chat
    voiceSessionStore.addThreadVoiceTurn(ARGOS_DIRECTOR_SESSION_KEY, {
      turnId: res.turnId,
      userPrompt: 'oculta la barra lateral izquierda',
      reply: res.reply,
      source: 'voz',
      overallSuccess: true,
      receipts: res.receipts,
      createdAt: Date.now(),
    });
    expect(shouldPromoteDirectorVoiceSession(voiceSessionStore.getDirectorTurns())).toBe(false);
  });

  it('blocks Director UI fast-path for specialist bound agents and falls through to LLM', async () => {
    voiceSessionStore.startSession('thr-spec-1', 'thread', {
      agentId: 'specialist-security-auditor',
      agentName: 'Security Auditor',
    });

    const buildCtxSpy = vi.spyOn(workspaceSnapshotMod, 'buildEnrichedTurnContext');
    const planSpy = vi.fn(async () => ({
      rawText: JSON.stringify({
        actions: [],
        answer: 'Solo puedo ayudarte con la auditoría de seguridad.',
      }),
      model: 'mock-model',
      latencyMs: 5,
    }));
    const mockProvider: PlannerProvider = { id: 'mock-llm', plan: planSpy };

    const res = await runOperatorTurn('ve a agentes', {
      source: 'voz',
      provider: mockProvider,
      workspaceId: 'ws-kite',
      ttsEnabled: false,
    });

    expect(buildCtxSpy).toHaveBeenCalledTimes(1);
    expect(planSpy).toHaveBeenCalledTimes(1);
    expect(uiRequests).toHaveLength(0);
    expect(res.strategy).toBe('llm');

    const ledgerRun = runLedger.getRun(res.turnId);
    expect(ledgerRun?.fastIntentRejectReason).toBe('veto_director_unauthorized');
    expect(ledgerRun?.fastIntentBypassedContext).toBeFalsy();
  });

  it('does NOT hijack compound UI + question or browser QA turns and records fastIntentRejectReason', async () => {
    const buildCtxSpy = vi.spyOn(workspaceSnapshotMod, 'buildEnrichedTurnContext');
    const planSpy = vi.fn(async () => ({
      rawText: JSON.stringify({
        actions: [],
        answer: 'Revisando los agentes en ejecución.',
      }),
      model: 'mock-model',
      latencyMs: 5,
    }));
    const mockProvider: PlannerProvider = { id: 'mock-llm', plan: planSpy };

    const res1 = await runOperatorTurn('ve a agentes y dime cuáles están corriendo', {
      source: 'voz',
      provider: mockProvider,
      workspaceId: 'ws-kite',
      ttsEnabled: false,
    });

    expect(buildCtxSpy).toHaveBeenCalledTimes(1);
    expect(planSpy).toHaveBeenCalledTimes(1);
    expect(uiRequests).toHaveLength(0);
    expect(runLedger.getRun(res1.turnId)?.fastIntentRejectReason).toBe('veto_interrogative');

    const res2 = await runOperatorTurn('abre el browser en localhost:5173 y testea el login', {
      source: 'voz',
      provider: mockProvider,
      workspaceId: 'ws-kite',
      ttsEnabled: false,
    });

    expect(planSpy).toHaveBeenCalledTimes(2);
    expect(uiRequests).toHaveLength(0);
    expect(runLedger.getRun(res2.turnId)?.fastIntentRejectReason).toBe('veto_delegation_or_analysis');
  });

  it('bypasses full 6-IPC snapshot on Tier-B topic thread lookup and resolves cleanly via single bounded search', async () => {
    const buildCtxSpy = vi.spyOn(workspaceSnapshotMod, 'buildEnrichedTurnContext');
    const planSpy = vi.fn();
    const mockProvider: PlannerProvider = { id: 'mock-llm', plan: planSpy };

    const res = await runOperatorTurn('muéstrame el hilo de pagos', {
      source: 'voz',
      provider: mockProvider,
      workspaceId: 'ws-kite',
      ttsEnabled: false,
    });

    expect(res.overallSuccess).toBe(true);
    expect(buildCtxSpy).not.toHaveBeenCalled();
    expect(planSpy).not.toHaveBeenCalled();
    expect(uiRequests).toHaveLength(1);
    expect(uiRequests[0].kind).toBe('control-thread-layout');
    expect(uiRequests[0].payload).toMatchObject({
      operation: 'open',
      threadId: 'thr-pagos-9',
    });

    const ledgerRun = runLedger.getRun(res.turnId);
    expect(ledgerRun?.tier).toBe('L0');
    expect(ledgerRun?.fastIntentTier).toBe('tier_b_cached_lookup');
    expect(ledgerRun?.fastIntentBypassedContext).toBe(true);
    expect(ipc.listChatSummaries).toHaveBeenCalled();
  });

  it('S4: defaults voice L0 UI hits to action cue without TTS, respects brief_tts opt-in, and always speaks failures', async () => {
    saveOperatorConfig({ ...DEFAULT_OPERATOR_CONFIG, fastUiVoiceFeedback: 'cue' });
    const cueSpy = vi.spyOn(voiceSoundCues, 'playVoiceActionCue').mockImplementation(() => {});
    const speakSpy = vi.spyOn(ttsNarrator, 'speak').mockResolvedValue();
    const mockProvider: PlannerProvider = { id: 'mock-llm', plan: vi.fn() };

    const cueHit = await runOperatorTurn('ve a agentes', {
      source: 'voz',
      provider: mockProvider,
      workspaceId: 'ws-kite',
      ttsEnabled: true,
      muted: false,
    });
    expect(cueHit.overallSuccess).toBe(true);
    expect(cueHit.fastUiCueOnly).toBe(true);
    expect(cueSpy).toHaveBeenCalledTimes(1);
    expect(speakSpy).not.toHaveBeenCalled();

    // Opt-in brief_tts still speaks aloud
    saveOperatorConfig({ ...DEFAULT_OPERATOR_CONFIG, fastUiVoiceFeedback: 'brief_tts' });
    const ttsHit = await runOperatorTurn('ve a tareas', {
      source: 'voz',
      provider: mockProvider,
      workspaceId: 'ws-kite',
      ttsEnabled: true,
      muted: false,
    });
    expect(ttsHit.overallSuccess).toBe(true);
    expect(ttsHit.fastUiCueOnly).toBeFalsy();
    expect(speakSpy).toHaveBeenCalledTimes(1);

    // Failures MUST still be spoken aloud even in 'cue' mode
    saveOperatorConfig({ ...DEFAULT_OPERATOR_CONFIG, fastUiVoiceFeedback: 'cue' });
    window.removeEventListener('kite:op-request', onUiReq);
    const failListener = (ev: Event) => {
      const detail = (ev as CustomEvent<UiBusRequestPayload>).detail;
      sendUiAck({ reqId: detail.reqId, ok: false, reason: 'panel_unavailable' });
    };
    window.addEventListener('kite:op-request', failListener);
    try {
      const failHit = await runOperatorTurn('oculta el dock', {
        source: 'voz',
        provider: mockProvider,
        workspaceId: 'ws-kite',
        ttsEnabled: true,
        muted: false,
      });
      expect(failHit.overallSuccess).toBe(false);
      expect(failHit.fastUiCueOnly).toBeFalsy();
      expect(speakSpy).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener('kite:op-request', failListener);
      window.addEventListener('kite:op-request', onUiReq);
    }
  });
});
