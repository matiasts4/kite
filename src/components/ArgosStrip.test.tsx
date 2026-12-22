import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { resetAppLocaleForTests } from '../lib/i18n/core';
import { ArgosStripHost, POST_TTS_ECHO_GUARD_MS, type ArgosCallState } from './ArgosStrip';
import { ARGOS_DIRECTOR_SESSION_KEY, voiceSessionStore } from '../lib/operator/voice/voiceSessionStore';
import { ARGOS_PRIMARY_AGENT_ID } from '../lib/operator/argosIdentity';
import { voiceTurnArbitrator } from '../lib/operator/voice/turnArbitrator';
import { DEFAULT_OPERATOR_CONFIG, saveOperatorConfig } from '../lib/operator/operatorConfig';
import { resetWorkspaceSnapshotCacheForTests } from '../lib/operator/context/workspaceSnapshot';
import * as ipc from '../lib/ipc';
import * as voiceContextIpc from '../lib/ipc/voiceContext';
import * as executor from '../lib/operator/executor';
import * as directorActions from '../lib/operator/executor/actions/directorActions';
import * as operatorIndex from '../lib/operator';
import * as zedVoice from '../lib/operator/voice/zedVoice';
import { ttsNarrator } from '../lib/operator/ttsNarrator';
import { sendUiAck, type UiBusRequestPayload } from '../lib/operator/executor/ui-bus';

const eventListeners = new Map<string, Array<(event: { payload: any }) => void>>();

vi.mock('./ZedOrb', () => ({
  ZedOrb: ({ size, state, figure }: { size?: number; state?: string; figure?: string }) => (
    <div data-testid="zed-orb" data-size={size} data-state={state} data-figure={figure} />
  ),
}));

vi.mock('../lib/operator/ttsNarrator', () => ({
  ttsNarrator: {
    isMuted: vi.fn().mockReturnValue(false),
    toggleMute: vi.fn().mockReturnValue(true),
    stop: vi.fn(),
    speak: vi.fn(),
    onStateChange: vi.fn().mockReturnValue(() => {}),
  },
}));

vi.mock('../lib/ipc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/ipc')>();
  return {
    ...actual,
    invokeCommand: vi.fn(async () => null),
    invokeFlatCommand: vi.fn(async () => ({ ok: true })),
    isTauriEnvironment: vi.fn(() => false),
    listChatSummaries: vi.fn(async () => []),
    listLiveChatRuns: vi.fn(async () => []),
    loadChatThread: vi.fn(async () => null),
    getAgentVoiceContext: vi.fn(async () => null),
  };
});

vi.mock('../lib/ipc/voiceContext', () => ({
  syncVoiceTurnToThread: vi.fn(async () => ({
    ok: true,
    threadId: 'thr-rt',
    voiceTurnId: 'vt-1',
    updated: true,
  })),
  getAgentVoiceContext: vi.fn(async () => null),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (eventName: string, handler: (event: { payload: any }) => void) => {
    const existing = eventListeners.get(eventName) || [];
    existing.push(handler);
    eventListeners.set(eventName, existing);
    return () => {
      const list = eventListeners.get(eventName) || [];
      eventListeners.set(
        eventName,
        list.filter((fn) => fn !== handler)
      );
    };
  }),
}));

function emitNativeEvent(eventName: string, payload: unknown): void {
  const handlers = eventListeners.get(eventName) || [];
  for (const handler of [...handlers]) {
    handler({ payload });
  }
}

const activeCall: ArgosCallState = {
  isActive: true,
  status: 'connected',
  toolCalls: [],
};

describe('ArgosStrip — Manual Error Reset, Post-TTS Guard & Realtime Lifecycle (S1, S3)', () => {
  beforeEach(() => {
    vi.useRealTimers();
    localStorage.clear();
    resetAppLocaleForTests('es');
    eventListeners.clear();
    resetWorkspaceSnapshotCacheForTests();
    voiceSessionStore.stopSession();
    voiceSessionStore.setMicMuted(false);
    voiceSessionStore.setSpeakerMuted(false);
    voiceSessionStore.clearDraftProposal();
    voiceTurnArbitrator.resetForTests();
    saveOperatorConfig({
      ...DEFAULT_OPERATOR_CONFIG,
      voiceTransportMode: 'cascaded',
      ttsEnabled: true,
    });
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(false);
    vi.mocked(ipc.invokeCommand).mockResolvedValue(null);
    vi.mocked(ipc.invokeFlatCommand).mockResolvedValue({ ok: true });
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    voiceSessionStore.stopSession();
    voiceSessionStore.clearThreadVoiceTurns('thr-manual-reset');
    voiceSessionStore.clearThreadVoiceTurns('thr-post-tts');
    voiceSessionStore.clearThreadVoiceTurns('thr-rt-open');
    voiceSessionStore.clearThreadVoiceTurns('thr-rt-route');
    voiceSessionStore.clearThreadVoiceTurns('thr-rt-refresh');
    voiceTurnArbitrator.resetForTests();
    resetWorkspaceSnapshotCacheForTests();
    vi.restoreAllMocks();
    localStorage.clear();
    resetAppLocaleForTests();
  });

  it('clears manualCommandResult on new session/turn start so TTS is never silenced after a prior manual command error', async () => {
    const supportSpy = vi.spyOn(zedVoice, 'isVoiceRecognitionSupported').mockReturnValue(true);
    let captureCount = 0;
    let resolveTranscript!: (text: string) => void;
    const startSpy = vi.spyOn(zedVoice, 'startOperatorListening').mockImplementation(() => {
      captureCount += 1;
      if (captureCount <= 2) {
        return new Promise<string>((resolve) => {
          resolveTranscript = resolve;
        });
      }
      return new Promise<string>(() => {});
    });

    const runSpy = vi
      .spyOn(operatorIndex, 'runOperatorTurn')
      .mockRejectedValueOnce(new Error('Fallo de red previo'))
      .mockResolvedValueOnce({
        turnId: 'turn-recovered-2',
        plan: { strategy: 'llm', actions: [] },
        receipts: [],
        reply: 'Todo en orden tras recuperar la sesión.',
        overallSuccess: true,
        durationMs: 120,
        strategy: 'llm',
      } as any);

    const speakMock = vi.mocked(ttsNarrator.speak).mockImplementation((_text, opts) => {
      if (typeof opts === 'object') {
        opts?.onEnd?.();
      }
      return Promise.resolve();
    });

    try {
      voiceSessionStore.startSession('thr-manual-reset', 'thread');
      render(<ArgosStripHost call={activeCall} workspaceId="ws-1" />);

      await waitFor(() => expect(startSpy).toHaveBeenCalledTimes(1));

      // Turn 1 fails -> sets manualCommandResult = { reply: 'Fallo de red previo', ok: false }
      await act(async () => {
        resolveTranscript('revisa el estado');
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(speakMock).toHaveBeenCalledWith('Fallo de red previo', expect.any(Object));
      });
      expect(screen.queryByTestId('zed-status')).not.toBeInTheDocument();

      // Restart session -> manualCommandResult and turn stage reset so new turn TTS speaks the fresh reply
      speakMock.mockClear();
      act(() => {
        voiceSessionStore.stopSession();
        voiceSessionStore.startSession('thr-manual-reset', 'thread');
      });
      await waitFor(() => {
        expect(screen.queryByText(/Fallo de red previo/)).not.toBeInTheDocument();
        expect(startSpy).toHaveBeenCalledTimes(2);
      });

      await act(async () => {
        resolveTranscript('revisa ahora');
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(runSpy).toHaveBeenCalledTimes(2);
        expect(speakMock).toHaveBeenCalledWith(
          'Todo en orden tras recuperar la sesión.',
          expect.any(Object)
        );
      });
      expect(screen.queryByTestId('zed-status')).not.toBeInTheDocument();
    } finally {
      supportSpy.mockRestore();
      startSpy.mockRestore();
      runSpy.mockRestore();
    }
  });

  it('transitions voiceTurnArbitrator through post_tts_guard around POST_TTS_ECHO_GUARD_MS before re-arming mic', async () => {
    vi.useFakeTimers();
    const supportSpy = vi.spyOn(zedVoice, 'isVoiceRecognitionSupported').mockReturnValue(true);
    let captureCount = 0;
    let resolveTranscript!: (text: string) => void;
    const startSpy = vi.spyOn(zedVoice, 'startOperatorListening').mockImplementation(() => {
      captureCount += 1;
      if (captureCount === 1) {
        return new Promise<string>((resolve) => {
          resolveTranscript = resolve;
        });
      }
      return new Promise<string>(() => {});
    });

    const runSpy = vi.spyOn(operatorIndex, 'runOperatorTurn').mockResolvedValueOnce({
      turnId: 'turn-guard-1',
      plan: { strategy: 'llm', actions: [] },
      receipts: [],
      reply: 'Respuesta lista.',
      overallSuccess: true,
      durationMs: 80,
      strategy: 'llm',
    } as any);

    let capturedTtsOnEnd: (() => void) | undefined;
    vi.mocked(ttsNarrator.speak).mockImplementation((_text, opts) => {
      if (typeof opts === 'object') {
        capturedTtsOnEnd = opts?.onEnd;
      }
      return Promise.resolve();
    });

    try {
      voiceSessionStore.startSession('thr-post-tts', 'thread');
      render(<ArgosStripHost call={activeCall} workspaceId="ws-1" />);

      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(startSpy).toHaveBeenCalledTimes(1);

      await act(async () => {
        resolveTranscript('hola argos');
        await Promise.resolve();
        await Promise.resolve();
      });

      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(capturedTtsOnEnd).toBeDefined();
      expect(voiceTurnArbitrator.getState()).toBe('speaking');

      // Ending TTS transitions arbitrator to post_tts_guard and holds mic re-arm for POST_TTS_ECHO_GUARD_MS
      act(() => {
        capturedTtsOnEnd?.();
      });
      expect(voiceTurnArbitrator.getState()).toBe('post_tts_guard');
      expect(startSpy).toHaveBeenCalledTimes(1);

      act(() => {
        vi.advanceTimersByTime(POST_TTS_ECHO_GUARD_MS - 1);
      });
      expect(voiceTurnArbitrator.getState()).toBe('post_tts_guard');
      expect(startSpy).toHaveBeenCalledTimes(1);

      await act(async () => {
        vi.advanceTimersByTime(1);
        await Promise.resolve();
      });
      expect(voiceTurnArbitrator.getState()).toBe('listening');
      expect(startSpy).toHaveBeenCalledTimes(2);
    } finally {
      supportSpy.mockRestore();
      startSpy.mockRestore();
      runSpy.mockRestore();
    }
  });

  it('keeps Realtime active turn open across tool receipts, merges late user STT without splitting, and syncs merged turn', async () => {
    saveOperatorConfig({
      ...DEFAULT_OPERATOR_CONFIG,
      voiceTransportMode: 'realtime',
      realtimeProvider: 'openai',
      openaiRealtimeApiKey: 'sk-test-realtime',
    });
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(true);
    vi.mocked(ipc.invokeFlatCommand).mockImplementation(async (cmd: string) => {
      if (cmd === 'voice_realtime_connect') {
        return { ok: true, connected: true, provider: 'openai', inputSampleRate: 24000 };
      }
      return { ok: true };
    });
    const execSpy = vi.spyOn(executor, 'executePlan').mockResolvedValueOnce({
      overallSuccess: true,
      reply: 'Archivo modificado detectado.',
      receipts: [
        {
          actionIdx: 0,
          type: 'peek_changes',
          ok: true,
          summaryEs: '1 cambio pendiente',
          durationMs: 42,
        },
      ],
    });

    try {
      voiceSessionStore.startSession('thr-rt-open', 'thread');
      render(<ArgosStripHost call={activeCall} workspaceId="ws-1" />);

      await waitFor(() => {
        expect(ipc.invokeFlatCommand).toHaveBeenCalledWith(
          'voice_realtime_connect',
          expect.objectContaining({ provider: 'openai' })
        );
        expect(eventListeners.has('voice:realtime-tool-call')).toBe(true);
      });

      // Tool call fires BEFORE late user STT finalization arrives
      await act(async () => {
        emitNativeEvent('voice:realtime-tool-call', {
          callId: 'rt-call-1',
          name: 'peek_changes',
          arguments: { includeDiff: false },
        });
        await Promise.resolve();
      });
      await waitFor(() => expect(execSpy).toHaveBeenCalledTimes(1));

      // Intermediate transcript done while turn has no reply yet keeps turn open
      await act(async () => {
        emitNativeEvent('voice:realtime-transcript', {
          type: 'response.audio_transcript.done',
          turnComplete: false,
        });
      });

      // Late user STT arrives -> must merge into existing active turn without creating a 2nd turn
      await act(async () => {
        emitNativeEvent('voice:realtime-user-speech', {
          text: 'Revisa los cambios recientes',
          interim: false,
        });
      });

      // Spoken reply completes -> closes the single merged turn and syncs to thread
      await act(async () => {
        emitNativeEvent('voice:realtime-transcript', {
          type: 'response.audio_transcript.delta',
          delta: 'Hay un archivo modificado en tu rama.',
        });
        emitNativeEvent('voice:realtime-transcript', {
          type: 'response.done',
        });
      });

      const turns = voiceSessionStore.getThreadVoiceTurns('thr-rt-open');
      expect(turns).toHaveLength(1);
      expect(turns[0]).toMatchObject({
        userPrompt: 'Revisa los cambios recientes',
        reply: 'Hay un archivo modificado en tu rama.',
        strategy: 'realtime',
      });
      expect(turns[0].receipts).toHaveLength(1);
      expect(turns[0].receipts?.[0].type).toBe('peek_changes');

      // S2: Read-only Talker peek turns remain in voiceSessionStore (teleprompter + post-call card)
      // and do NOT pollute the main thread's persisted Thinker history.
      expect(voiceContextIpc.syncVoiceTurnToThread).not.toHaveBeenCalled();

      // Genuine Thinker dispatches DO sync to the thread history.
      execSpy.mockResolvedValueOnce({
        overallSuccess: true,
        reply: 'Lancé un subagente para auditar auth.',
        receipts: [
          {
            actionIdx: 0,
            type: 'spawn_subagent',
            ok: true,
            summaryEs: 'Subagente Explorer lanzado',
            durationMs: 35,
          },
        ],
      });
      await act(async () => {
        emitNativeEvent('voice:realtime-user-speech', {
          text: 'Lanza un subagente para auditar auth',
          interim: false,
        });
        emitNativeEvent('voice:realtime-tool-call', {
          callId: 'rt-call-2',
          name: 'call_thinker_agent',
          arguments: { task: 'Auditar modulo auth', targetKind: 'subagent' },
        });
        await Promise.resolve();
      });
      await waitFor(() => expect(execSpy).toHaveBeenCalledTimes(2));
      await act(async () => {
        emitNativeEvent('voice:realtime-transcript', {
          type: 'response.audio_transcript.delta',
          delta: 'Listo, lancé el subagente de auditoría.',
        });
        emitNativeEvent('voice:realtime-transcript', {
          type: 'response.done',
        });
      });

      const updatedTurns = voiceSessionStore.getThreadVoiceTurns('thr-rt-open');
      expect(updatedTurns).toHaveLength(2);
      expect(voiceContextIpc.syncVoiceTurnToThread).toHaveBeenCalledWith(
        expect.objectContaining({
          threadId: 'thr-rt-open',
          voiceTurnId: updatedTurns[1].turnId,
          userPrompt: 'Lanza un subagente para auditar auth',
          assistantReply: 'Listo, lancé el subagente de auditoría.',
          strategy: 'realtime',
        })
      );
    } finally {
      execSpy.mockRestore();
    }
  });

  it('routes orb text submit and ConsultativeDraftCard confirm through active Realtime session when live', async () => {
    saveOperatorConfig({
      ...DEFAULT_OPERATOR_CONFIG,
      voiceTransportMode: 'realtime',
      realtimeProvider: 'xai',
      grokApiKey: 'xai-test-key',
    });
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(true);
    vi.mocked(ipc.invokeFlatCommand).mockImplementation(async (cmd: string) => {
      if (cmd === 'voice_realtime_connect') {
        return { ok: true, connected: true, provider: 'xai', inputSampleRate: 24000 };
      }
      return { ok: true };
    });
    const runSpy = vi.spyOn(operatorIndex, 'runOperatorTurn');

    try {
      voiceSessionStore.startSession('thr-rt-route', 'orb');
      render(<ArgosStripHost call={activeCall} workspaceId="ws-1" />);

      await waitFor(() => {
        expect(ipc.invokeFlatCommand).toHaveBeenCalledWith(
          'voice_realtime_connect',
          expect.objectContaining({ provider: 'xai' })
        );
        expect(eventListeners.has('voice:realtime-transcript')).toBe(true);
      });

      // Submit orb text -> goes through voice_realtime_send_text, NOT Cascaded runOperatorTurn
      const input = screen.getByTestId('zed-input');
      fireEvent.change(input, { target: { value: 'Resume el estado del proyecto' } });
      await act(async () => {
        fireEvent.submit(input.closest('form')!);
        await Promise.resolve();
      });

      expect(ipc.invokeFlatCommand).toHaveBeenCalledWith('voice_realtime_send_text', {
        text: 'Resume el estado del proyecto',
        role: 'user',
        respond: true,
      });
      expect(runSpy).not.toHaveBeenCalled();

      // Set draft proposal and click Confirmar on ConsultativeDraftCard -> routes 'confirmar' via Realtime
      act(() => {
        voiceSessionStore.setDraftProposal('thr-rt-route', {
          proposalId: 'prop-rt-confirm',
          status: 'awaiting_confirmation',
          targetKind: 'subagent',
          title: 'Ejecutar verificación',
          taskBrief: 'Run tests',
          revision: 1,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        });
      });

      const confirmBtn = await screen.findByRole('button', { name: 'Confirmar' });
      await act(async () => {
        fireEvent.click(confirmBtn);
        await Promise.resolve();
      });

      expect(ipc.invokeFlatCommand).toHaveBeenCalledWith('voice_realtime_send_text', {
        text: 'confirmar',
        role: 'user',
        respond: true,
      });
      expect(runSpy).not.toHaveBeenCalled();
    } finally {
      runSpy.mockRestore();
    }
  });

  it('refreshes Realtime session instructions when workspaceId or boundAgentId changes mid-call', async () => {
    saveOperatorConfig({
      ...DEFAULT_OPERATOR_CONFIG,
      voiceTransportMode: 'realtime',
      realtimeProvider: 'gemini_live',
      geminiLiveApiKey: 'gem-test-key',
    });
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(true);
    vi.mocked(ipc.invokeFlatCommand).mockImplementation(async (cmd: string) => {
      if (cmd === 'voice_realtime_connect') {
        return { ok: true, connected: true, provider: 'gemini_live', inputSampleRate: 16000 };
      }
      return { ok: true };
    });
    vi.mocked(ipc.getAgentVoiceContext).mockImplementation(async ({ agentId }) => {
      if (agentId === 'agent-beta') {
        return {
          agentId: 'agent-beta',
          agentName: 'Beta Steward',
          engine: 'claude',
          roleBrief: 'Workspace hygiene steward',
          soulSummary: 'Keep commits clean and minimal.',
          compiledSummary: 'Beta Steward active',
        };
      }
      return {
        agentId: agentId || 'agent-alpha',
        agentName: 'Alpha Steward',
        engine: 'claude',
        roleBrief: 'Alpha overview',
        soulSummary: 'Stay concise.',
        compiledSummary: 'Alpha Steward active',
      };
    });

    voiceSessionStore.startSession('thr-rt-refresh', 'thread', {
      agentId: 'agent-alpha',
      agentName: 'Alpha',
    });

    const { rerender } = render(<ArgosStripHost call={activeCall} workspaceId="ws-1" />);

    await waitFor(() => {
      expect(ipc.invokeFlatCommand).toHaveBeenCalledWith(
        'voice_realtime_connect',
        expect.objectContaining({ provider: 'gemini_live' })
      );
      expect(eventListeners.has('voice:realtime-transcript')).toBe(true);
    });

    vi.mocked(ipc.invokeFlatCommand).mockClear();

    // Switch bound autonomous agent & workspace mid-call
    await act(async () => {
      voiceSessionStore.startSession('thr-rt-refresh', 'thread', {
        agentId: 'agent-beta',
        agentName: 'Beta Steward',
      });
      rerender(<ArgosStripHost call={activeCall} workspaceId="ws-2" />);
    });

    await waitFor(() => {
      expect(ipc.invokeFlatCommand).toHaveBeenCalledWith(
        'voice_realtime_update_instructions',
        expect.objectContaining({
          instructions: expect.stringContaining('Beta Steward'),
        })
      );
    });
  });

  it('S6: omits floating text/ms status pills below the Orb and materializes unbound Director call via button click', async () => {
    const materializeSpy = vi
      .spyOn(directorActions, 'executeControlThreadLayoutAction')
      .mockResolvedValueOnce({
        actionIdx: 0,
        type: 'control_thread_layout',
        ok: true,
        summaryEs: 'Abrí el hilo.',
      });

    voiceSessionStore.startSession(null, 'orb');
    expect(voiceSessionStore.getSnapshot().directorMode).toBe(true);

    render(<ArgosStripHost call={activeCall} workspaceId="ws-1" />);

    const materializeBtn = await screen.findByTestId('argos-materialize-thread-btn');
    expect(materializeBtn).toBeInTheDocument();

    act(() => {
      voiceSessionStore.setLastDirectorAction({
        label: 'Vista: Agents',
        kind: 'navigate_view',
        ok: true,
      });
    });

    expect(screen.queryByTestId('argos-director-action-pill')).not.toBeInTheDocument();
    expect(screen.queryByTestId('zed-status')).not.toBeInTheDocument();

    fireEvent.click(materializeBtn);
    await waitFor(() => {
      expect(materializeSpy).toHaveBeenCalledWith(
        { operation: 'materialize_voice', target: 'thread' },
        0,
        expect.anything()
      );
    });
  });

  it('S3: keeps quick UI-only voice commands ephemeral and auto-promotes substantive turns to an Argos chat', async () => {
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(true);
    vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === 'create_agent_chat') return { id: 'thr-argos-auto-1' };
      return {};
    });

    const executeSpy = vi
      .spyOn(operatorIndex, 'runOperatorTurn')
      .mockResolvedValueOnce({
        turnId: 'vt-ui-1',
        plan: { strategy: 'heuristic', actions: [] },
        reply: 'Abrí el dock.',
        strategy: 'heuristic',
        providerId: 'local',
        durationMs: 12,
        overallSuccess: true,
        receipts: [{ actionIdx: 0, type: 'control_dock', ok: true, summaryEs: 'ok' }],
      })
      .mockResolvedValueOnce({
        turnId: 'vt-sub-1',
        plan: { strategy: 'llm', actions: [] },
        reply: 'Lancé el subagente.',
        strategy: 'llm',
        providerId: 'grok',
        durationMs: 45,
        overallSuccess: true,
        receipts: [{ actionIdx: 0, type: 'spawn_subagent', ok: true, summaryEs: 'ok' }],
      });

    voiceSessionStore.startSession(null, 'orb');
    render(<ArgosStripHost call={activeCall} workspaceId="ws-1" />);

    const input = screen.getByTestId('zed-input');

    // Turn 1: quick UI-only command stays ephemeral
    fireEvent.change(input, { target: { value: 'Abrí el dock' } });
    fireEvent.submit(input.closest('form')!);

    await waitFor(() => {
      expect(executeSpy).toHaveBeenCalledTimes(1);
    });
    expect(ipc.invokeCommand).not.toHaveBeenCalledWith('create_agent_chat', expect.anything());
    expect(voiceSessionStore.getSnapshot().boundThreadId).toBeNull();
    expect(voiceSessionStore.getThreadVoiceTurns(ARGOS_DIRECTOR_SESSION_KEY)).toHaveLength(1);

    // Turn 2: substantive action triggers background promotion to an Argos chat
    fireEvent.change(input, { target: { value: 'Lanzá un subagente para revisar auth' } });
    fireEvent.submit(input.closest('form')!);

    await waitFor(() => {
      expect(ipc.invokeCommand).toHaveBeenCalledWith('create_agent_chat', {
        agentId: ARGOS_PRIMARY_AGENT_ID,
        workspaceId: 'ws-1',
      });
    });
    await waitFor(() => {
      expect(voiceSessionStore.getSnapshot().boundThreadId).toBe('thr-argos-auto-1');
    });
    expect(voiceSessionStore.getSnapshot().boundAgentId).toBe(ARGOS_PRIMARY_AGENT_ID);
    expect(voiceSessionStore.getSnapshot().directorMode).toBe(true);
    voiceSessionStore.clearThreadVoiceTurns('thr-argos-auto-1');
  });

  it('S1: streams early ack / preamble and post-execution reply in order without fallback duplication', async () => {
    vi.spyOn(zedVoice, 'isVoiceRecognitionSupported').mockReturnValue(true);
    let captureCount = 0;
    let resolveTranscript!: (text: string) => void;
    vi.spyOn(zedVoice, 'startOperatorListening').mockImplementation(() => {
      captureCount += 1;
      if (captureCount === 1) {
        return new Promise<string>((resolve) => {
          resolveTranscript = resolve;
        });
      }
      return new Promise<string>(() => {});
    });

    const speakSpy = vi
      .spyOn(ttsNarrator, 'speak')
      .mockImplementation(async (_text, opts) => {
        if (typeof opts === 'object') {
          opts?.onStart?.();
          opts?.onEnd?.();
        }
      });

    vi.spyOn(operatorIndex, 'runOperatorTurn').mockImplementation(async (_input, opts) => {
      opts?.onStreamSentence?.('Un segundo, estoy revisando eso.');
      await new Promise((r) => setTimeout(r, 10));
      opts?.onStreamSentence?.('Lancé el subagente para revisar auth.');
      return {
        turnId: opts?.turnId || 'vt-s1-stream-1',
        reply: 'Lancé el subagente para revisar auth.',
        strategy: 'llm',
        providerId: 'grok',
        durationMs: 30,
        overallSuccess: true,
        plan: {
          strategy: 'llm',
          actions: [{ type: 'spawn_subagent', via: 'thread', task: 'Revisar auth' }],
          streamedAnswer: false,
        },
        receipts: [{ actionIdx: 0, type: 'spawn_subagent', ok: true, summaryEs: 'ok' }],
      };
    });

    voiceSessionStore.startSession(null, 'orb');
    render(<ArgosStripHost call={activeCall} workspaceId="ws-1" />);

    await waitFor(() => {
      expect(captureCount).toBe(1);
    });

    await act(async () => {
      resolveTranscript('Revisa auth y lanza un subagente');
    });

    await waitFor(() => {
      expect(speakSpy).toHaveBeenCalledTimes(2);
    });
    // Wait a tick to ensure the fallback useEffect does not speak a 3rd time
    await new Promise((r) => setTimeout(r, 40));
    expect(speakSpy).toHaveBeenCalledTimes(2);
    expect(speakSpy.mock.calls[0]?.[0]).toBe('Un segundo, estoy revisando eso.');
    expect(speakSpy.mock.calls[1]?.[0]).toBe('Lancé el subagente para revisar auth.');
  });

  it('S4: intercepts typed Tier-A Director UI commands during an active Realtime session locally without calling voice_realtime_send_text', async () => {
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(true);
    vi.mocked(ipc.invokeFlatCommand).mockImplementation(async (cmd: string) => {
      if (cmd === 'voice_realtime_connect') {
        return {
          ok: true,
          connected: true,
          provider: 'xai',
          endpoint: 'wss://api.x.ai/v1/realtime',
          inputSampleRate: 24000,
        };
      }
      return { ok: true };
    });
    saveOperatorConfig({
      ...DEFAULT_OPERATOR_CONFIG,
      voiceTransportMode: 'realtime',
      realtimeProvider: 'xai',
      grokApiKey: 'xai-test-key',
    });

    const uiRequests: UiBusRequestPayload[] = [];
    const onReq = (ev: Event) => {
      const detail = (ev as CustomEvent<UiBusRequestPayload>).detail;
      uiRequests.push(detail);
      sendUiAck({ reqId: detail.reqId, ok: true, data: detail.payload });
    };
    window.addEventListener('kite:op-request', onReq);

    try {
      voiceSessionStore.startSession(null, 'orb');
      render(<ArgosStripHost call={activeCall} workspaceId="ws-1" />);

      await waitFor(() => {
        expect(ipc.invokeFlatCommand).toHaveBeenCalledWith(
          'voice_realtime_connect',
          expect.anything()
        );
      });

      const input = screen.getByTestId('zed-input');
      fireEvent.change(input, { target: { value: 'oculta la barra lateral izquierda' } });
      fireEvent.submit(input.closest('form')!);

      await waitFor(() => {
        expect(uiRequests).toHaveLength(1);
      });
      expect(uiRequests[0].kind).toBe('control-dock');
      expect(uiRequests[0].payload).toMatchObject({
        operation: 'toggle_dock',
        region: 'left-sidebar',
        visible: false,
      });
      expect(ipc.invokeFlatCommand).not.toHaveBeenCalledWith(
        'voice_realtime_send_text',
        expect.anything()
      );
    } finally {
      window.removeEventListener('kite:op-request', onReq);
    }
  });
});
