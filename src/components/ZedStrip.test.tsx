import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAppLocaleForTests } from '../lib/i18n/core';
import { ZedStripHost, ArgosStripHost, POST_TTS_ECHO_GUARD_MS, type ZedCallState } from './ZedStrip';
import { ArgosTab } from './views/settings/ArgosTab';
import { voiceSessionStore } from '../lib/operator/voice/voiceSessionStore';
import { getActiveVoiceAudioTime } from '../lib/operator/voice/pcm24kPlayer';
import { saveOperatorConfig } from '../lib/operator/operatorConfig';
import * as operatorBrain from '../lib/operator/operatorBrain';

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

const activeCall: ZedCallState = {
  isActive: true,
  status: 'connected',
  toolCalls: [],
};

describe('ZedStripHost & ZedTab (Clean Native Kite UI)', () => {
  beforeEach(() => {
    voiceSessionStore.stopSession();
    localStorage.clear();
    resetAppLocaleForTests('es');
    vi.clearAllMocks();
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('renders the spherical ZedOrb and the 3 dock buttons [Mic, Speaker, Close]', async () => {
    const onToggleSpeaker = vi.fn();
    render(<ZedStripHost call={activeCall} onToggleSpeaker={onToggleSpeaker} />);

    // 1. Spherical Orb
    expect(screen.getByTestId('zed-orb')).toBeInTheDocument();

    // 2. Microphone toggle button
    expect(screen.getByLabelText(/dictar por voz/i)).toBeInTheDocument();

    // 3. Speaker (Parlante) toggle button
    const speakerBtn = screen.getByLabelText(/voz en altavoz/i);
    expect(speakerBtn).toBeInTheDocument();
    fireEvent.click(speakerBtn);
    expect(onToggleSpeaker).toHaveBeenCalledTimes(1);

    // 4. Close button
    expect(screen.getByLabelText(/cerrar asistente/i)).toBeInTheDocument();
  });

  it('dispatches operator commands from ZedStripHost without rendering floating text or latency pill', async () => {
    vi.spyOn(operatorBrain, 'dispatchOperatorCommand').mockResolvedValueOnce({
      reply: 'Se abrieron 2 terminales con Grok.',
      actions: [
        {
          type: 'open_terminals',
          count: 2,
          engine: 'grok',
        },
      ],
      provider: 'opencode',
      model: 'deepseek-4.1-flash',
      latencyMs: 185,
      usedFallbackLocal: false,
    });

    render(
      <ZedStripHost
        call={activeCall}
        onExecuteCommand={(cmd) => operatorBrain.dispatchOperatorCommand(cmd)}
      />
    );

    const input = screen.getByPlaceholderText(/abre 2 terminales/i);
    fireEvent.change(input, { target: { value: 'Abre 2 terminales con Grok' } });
    fireEvent.submit(input.closest('form')!);

    await waitFor(() => {
      expect(operatorBrain.dispatchOperatorCommand).toHaveBeenCalledWith(
        'Abre 2 terminales con Grok'
      );
    });
    expect(screen.queryByTestId('zed-status')).not.toBeInTheDocument();
    expect(screen.queryByText(/185ms/i)).not.toBeInTheDocument();
  });

  it('renders ZedTab inside Settings with OpenCode Go and zero emojis', () => {
    const { container } = render(<ArgosTab />);

    expect(screen.getByText(/Operador y Asistente de IA/i)).toBeInTheDocument();
    expect(screen.getByText(/Canal y Pasarela de Proveedor IA/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^OpenCode Go/ }));
    expect(screen.getAllByText(/DeepSeek.*4\.1.*Flash/i).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: /^Latencia$/ }));
    expect(screen.getByText(/Rendimiento y Latencia por Proveedor/i)).toBeInTheDocument();

    // Verify no emoji characters exist in rendered text
    const text = container.textContent || '';
    expect(text).not.toMatch(/[\u{1F300}-\u{1F9FF}]/u);
  });

  it('filters the OpenCode model list from the search field', async () => {
    const user = userEvent.setup();
    render(<ArgosTab />);

    await user.click(screen.getByRole('button', { name: /^OpenCode Go/ }));
    await user.click(screen.getByRole('combobox', { name: 'Modelo de OpenCode' }));
    await user.type(screen.getByRole('combobox', { name: 'Buscar modelo' }), 'kimi');

    expect(screen.getAllByRole('option', { name: /kimi/i }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('option', { name: /deepseek/i })).not.toBeInTheDocument();
  });

  it('renders nothing when call.isActive is false (default closed pill state)', () => {
    const { container } = render(
      <ZedStripHost
        call={{
          isActive: false,
          status: 'idle',
          toolCalls: [],
        }}
      />
    );

    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId('zed-orb')).not.toBeInTheDocument();
  });

  it('does not render bottom helper bar when idle (clean spherical widget)', () => {
    render(<ZedStripHost call={activeCall} />);

    // When idle, the bottom text bar is completely omitted as requested
    expect(screen.queryByTestId('zed-status')).not.toBeInTheDocument();
    expect(screen.queryByText(/Mantén para hablar/i)).not.toBeInTheDocument();
  });

  it('triggers onEndCall when clicking the visible ✕ close button', () => {
    const onEndCall = vi.fn();
    render(<ZedStripHost call={activeCall} onEndCall={onEndCall} />);

    const closeBtn = screen.getByLabelText('Cerrar Asistente');
    expect(closeBtn).toBeInTheDocument();
    fireEvent.click(closeBtn);

    expect(onEndCall).toHaveBeenCalledTimes(1);
  });

  it('triggers onEndCall when pressing Escape', () => {
    const onEndCall = vi.fn();
    render(<ZedStripHost call={activeCall} onEndCall={onEndCall} />);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onEndCall).toHaveBeenCalledTimes(1);
  });

  it('does not end the call when Escape is pressed inside the terminal', () => {
    const onEndCall = vi.fn();
    render(<ZedStripHost call={activeCall} onEndCall={onEndCall} />);

    const host = document.createElement('div');
    host.className = 'xterm';
    const textarea = document.createElement('textarea');
    host.appendChild(textarea);
    document.body.appendChild(host);

    fireEvent.keyDown(textarea, { key: 'Escape' });
    expect(onEndCall).not.toHaveBeenCalled();

    document.body.removeChild(host);
  });

  it('provides click-to-speak role and affordance on the sphere handle', () => {
    render(<ZedStripHost call={activeCall} />);

    const handle = screen.getByRole('button', { name: /Iniciar dictado de voz/i });
    expect(handle).toBeInTheDocument();
    expect(handle).toHaveAttribute('title', expect.stringContaining('Ctrl+Shift+V'));
  });

  it('supports dragging and push-to-talk with window pointer events', () => {
    vi.useFakeTimers();
    render(<ZedStripHost call={activeCall} />);

    const handle = screen.getByRole('button', { name: /Iniciar dictado de voz/i });

    // Drag move
    fireEvent.pointerDown(handle, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: 150, clientY: 180 });
    fireEvent.pointerUp(window, { clientX: 150, clientY: 180 });

    vi.useRealTimers();
  });

  it('toggles continuous voice session and keeps one-shot dictation separate (S5)', async () => {
    render(<ZedStripHost call={activeCall} />);

    // Voice mode continuous session button exists
    const sessionBtn = screen.getByLabelText(/iniciar sesión de voz/i);
    expect(sessionBtn).toBeInTheDocument();

    // One-shot dictation button exists
    const dictationBtn = screen.getByLabelText(/dictar por voz/i);
    expect(dictationBtn).toBeInTheDocument();

    // Click to start continuous voice session
    fireEvent.click(sessionBtn);

    await waitFor(() => {
      expect(screen.getByLabelText(/finalizar sesión de voz/i)).toBeInTheDocument();
      expect((window as any).__kiteVoiceSessionActive).toBe(true);
    });

    // Clicking again ends continuous session
    fireEvent.click(screen.getByLabelText(/finalizar sesión de voz/i));

    await waitFor(() => {
      expect(screen.getByLabelText(/iniciar sesión de voz/i)).toBeInTheDocument();
      expect((window as any).__kiteVoiceSessionActive).toBe(false);
    });
  });

  it('barge-in stops TTS playback and keeps the voice session open (S5)', async () => {
    const { ttsNarrator } = await import('../lib/operator/ttsNarrator');
    render(<ZedStripHost call={activeCall} />);

    // Start voice session
    fireEvent.click(screen.getByLabelText(/iniciar sesión de voz/i));
    await waitFor(() => {
      expect((window as any).__kiteVoiceSessionActive).toBe(true);
    });

    // When TTS starts or user triggers speech while speaking, stop is called immediately
    const dictationBtn = screen.getByLabelText(/dictar por voz/i);
    fireEvent.click(dictationBtn);

    expect(ttsNarrator.stop).toHaveBeenCalled();
    // Session remains active
    expect((window as any).__kiteVoiceSessionActive).toBe(true);
  });

  it('does not re-narrate the same turn on subsequent component re-renders (S6)', async () => {
    const { ttsNarrator } = await import('../lib/operator/ttsNarrator');
    vi.mocked(ttsNarrator.speak).mockClear();

    const { rerender } = render(<ZedStripHost call={activeCall} />);

    // Force re-render with unchanged call state
    rerender(<ZedStripHost call={{ ...activeCall }} />);
    rerender(<ZedStripHost call={{ ...activeCall, muted: false }} />);

    // Should never trigger multiple speak calls for the same idle state
    expect(ttsNarrator.speak).not.toHaveBeenCalled();
  });

  it('hides the floating assistant only during an active Thread Voice session and restores visibility after stopSession (S5)', () => {
    render(<ZedStripHost call={activeCall} />);

    // Explicitly opened assistant is visible cleanly when no Thread Voice session is active
    expect(screen.getByTestId('zed-card')).not.toHaveStyle({ display: 'none' });

    act(() => {
      voiceSessionStore.startSession('thread-1', 'thread');
    });
    expect(screen.getByTestId('zed-card')).toHaveStyle({ display: 'none' });

    // Stopping Thread Voice Mode resets activeSurface back to 'orb' so the floating assistant reappears immediately
    act(() => {
      voiceSessionStore.stopSession();
    });
    expect(voiceSessionStore.getSnapshot().activeSurface).toBe('orb');
    expect(screen.getByTestId('zed-card')).not.toHaveStyle({ display: 'none' });
  });

  it('updates the floating assistant figure immediately when changed in operator config', () => {
    render(<ZedStripHost call={activeCall} />);

    expect(screen.getByTestId('zed-orb')).toHaveAttribute('data-figure', 'argos-emblem');

    act(() => {
      saveOperatorConfig({ persona: { figure: 'visor-monolith' } });
    });

    expect(screen.getByTestId('zed-orb')).toHaveAttribute('data-figure', 'visor-monolith');
  });

  it('executes accessible command submission without rendering floating text or latency pills below the Orb', async () => {
    const dispatchSpy = vi.spyOn(operatorBrain, 'dispatchOperatorCommand').mockResolvedValueOnce({
      reply: 'Listo, abrí la terminal.',
      actions: [],
      provider: 'local',
      model: 'local',
      latencyMs: 42,
      usedFallbackLocal: false,
    });

    render(
      <ZedStripHost
        call={activeCall}
        onExecuteCommand={(cmd) => operatorBrain.dispatchOperatorCommand(cmd)}
      />
    );

    const input = screen.getByPlaceholderText(/abre 2 terminales/i);
    fireEvent.change(input, { target: { value: 'hola' } });
    fireEvent.submit(input.closest('form')!);

    await waitFor(() => {
      expect(dispatchSpy).toHaveBeenCalledWith('hola');
    });
    expect(screen.queryByTestId('zed-status')).not.toBeInTheDocument();
    expect(screen.queryByText(/42ms/)).not.toBeInTheDocument();
  });

  it('omits hidden ZedOrb when hideFloatingOrb is true during Thread Voice Mode (S8)', () => {
    act(() => {
      voiceSessionStore.startSession('thread-1', 'thread');
    });

    render(<ZedStripHost call={activeCall} />);

    expect(screen.getByTestId('zed-card')).toHaveStyle({ display: 'none' });
    expect(screen.queryByTestId('zed-orb')).not.toBeInTheDocument();
  });

  it('stops active voiceSessionStore session when closing ZedStrip via ✕ or Escape (S8)', () => {
    const onEndCall = vi.fn();
    act(() => {
      voiceSessionStore.startSession('thread-1', 'orb');
    });
    expect(voiceSessionStore.getSnapshot().phase).toBe('active');

    render(<ZedStripHost call={activeCall} onEndCall={onEndCall} />);
    fireEvent.click(screen.getByLabelText('Cerrar Asistente'));

    expect(voiceSessionStore.getSnapshot().phase).toBe('inactive');
    expect(onEndCall).toHaveBeenCalledTimes(1);

    // Also verify Escape stops an active session
    act(() => {
      voiceSessionStore.startSession('thread-2', 'orb');
    });
    expect(voiceSessionStore.getSnapshot().phase).toBe('active');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(voiceSessionStore.getSnapshot().phase).toBe('inactive');
    expect(onEndCall).toHaveBeenCalledTimes(2);
  });

  it('does not re-arm microphone after TTS onEnd/onError or muted speaker when micMuted or paused (S8)', async () => {
    const zedVoice = await import('../lib/operator/voice/zedVoice');
    const { ttsNarrator } = await import('../lib/operator/ttsNarrator');
    vi.spyOn(zedVoice, 'isVoiceRecognitionSupported').mockReturnValue(true);
    const startSpy = vi.spyOn(zedVoice, 'startOperatorListening').mockImplementation(
      () => new Promise(() => {})
    );

    const operatorIndex = await import('../lib/operator/index');
    const { emitTrace } = await import('../lib/operator/trace/trace');
    vi.spyOn(operatorIndex, 'runOperatorTurn').mockImplementationOnce(async () => {
      emitTrace({
        turnId: 'turn-1',
        ev: 'turn.end',
        overallSuccess: true,
        durationMs: 15,
      });
      return {
        turnId: 'turn-1',
        reply: 'Listo.',
        strategy: 'local',
        providerId: 'local',
        durationMs: 15,
        overallSuccess: true,
        receipts: [],
      } as any;
    });

    act(() => {
      voiceSessionStore.startSession('thread-1', 'thread');
      voiceSessionStore.setMicMuted(true);
    });

    render(<ZedStripHost call={activeCall} />);

    startSpy.mockClear();

    const input = screen.getByPlaceholderText(/abre 2 terminales/i);
    fireEvent.change(input, { target: { value: 'hola' } });
    fireEvent.submit(input.closest('form')!);

    await waitFor(() => {
      expect(ttsNarrator.speak).toHaveBeenCalled();
    });

    const rawSpeakOpts = vi.mocked(ttsNarrator.speak).mock.calls[0]?.[1];
    const speakOpts = typeof rawSpeakOpts === 'object' && rawSpeakOpts !== null ? rawSpeakOpts : undefined;
    act(() => {
      speakOpts?.onEnd?.();
      speakOpts?.onError?.('err');
    });

    expect(startSpy).not.toHaveBeenCalled();

    // Also verify muted-speaker / paused-for-dictation branch does not re-arm
    act(() => {
      voiceSessionStore.pauseForDictation();
      voiceSessionStore.setMicMuted(false);
      speakOpts?.onEnd?.();
    });
    expect(startSpy).not.toHaveBeenCalled();
  });

  it('backs off calmly on consecutive empty captures and stops restarting on fatal STT error (S8)', async () => {
    vi.useFakeTimers();
    const zedVoice = await import('../lib/operator/voice/zedVoice');
    vi.spyOn(zedVoice, 'isVoiceRecognitionSupported').mockReturnValue(true);

    let callCount = 0;
    const startSpy = vi.spyOn(zedVoice, 'startOperatorListening').mockImplementation((opts) => {
      callCount += 1;
      if (callCount === 1) {
        // First capture settles as empty silence
        return Promise.resolve('');
      }
      if (callCount === 2) {
        // Second capture fails with fatal 404 STT endpoint error
        const err = new zedVoice.SttProviderError(
          'ENDPOINT_NOT_FOUND',
          'El endpoint STT de Grok/xAI no está disponible (HTTP 404).',
          404,
          true
        );
        opts?.onError?.(err.message);
        return Promise.reject(err);
      }
      return new Promise(() => {});
    });

    try {
      act(() => {
        voiceSessionStore.startSession('thread-1', 'thread');
      });

      render(<ZedStripHost call={activeCall} />);

      // Initial startListening call settles as ''
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(startSpy).toHaveBeenCalledTimes(1);

      // Should NOT restart after 300ms (no 280ms tight loop!)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(startSpy).toHaveBeenCalledTimes(1);

      // Should restart after >= 1200ms calm backoff
      await act(async () => {
        await vi.advanceTimersByTimeAsync(800);
      });
      expect(startSpy).toHaveBeenCalledTimes(2);

      // Fatal 404 error occurred on call 2 -> should NOT restart even after 5+ seconds
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6000);
      });
      expect(startSpy).toHaveBeenCalledTimes(2);
    } finally {
      startSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('immediately projects user voice bubble before LLM resolves, clears interim, pins boundThreadId, and uses mode:thread (T20)', async () => {
    const zedVoice = await import('../lib/operator/voice/zedVoice');
    const operatorIdx = await import('../lib/operator');
    vi.spyOn(zedVoice, 'isVoiceRecognitionSupported').mockReturnValue(true);

    let resolveSpeech!: (text: string) => void;
    let speechCalls = 0;
    const startSpy = vi.spyOn(zedVoice, 'startOperatorListening').mockImplementation((opts) => {
      speechCalls += 1;
      if (speechCalls === 1) {
        return new Promise<string>((resolve) => {
          resolveSpeech = (txt: string) => {
            opts?.onInterim?.(txt);
            resolve(txt);
          };
        });
      }
      return new Promise<string>(() => {});
    });

    let resolveTurn!: (res: any) => void;
    const runSpy = vi.spyOn(operatorIdx, 'runOperatorTurn').mockImplementation(
      (_input, opts) =>
        new Promise((resolve) => {
          resolveTurn = (replyText: string) =>
            resolve({
              turnId: opts?.turnId || 'turn-t20',
              plan: { strategy: 'llm', actions: [], reply: replyText },
              receipts: [],
              reply: replyText,
              overallSuccess: true,
              durationMs: 1200,
              strategy: 'llm',
              providerId: 'opencode',
            });
        })
    );

    try {
      voiceSessionStore.clearThreadVoiceTurns('thread-t20');
      act(() => {
        voiceSessionStore.startSession('thread-t20', 'thread');
        // Simulate surface drifting to 'orb' while boundThreadId is still 'thread-t20'
        voiceSessionStore.setActiveSurface('orb');
      });

      render(<ZedStripHost call={activeCall} />);

      await waitFor(() => {
        expect(startSpy).toHaveBeenCalledTimes(1);
      });

      // Speech finishes -> user bubble MUST appear immediately BEFORE LLM resolves
      await act(async () => {
        resolveSpeech('Revisemos la orquestación');
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(runSpy).toHaveBeenCalledWith(
          'Revisemos la orquestación',
          expect.objectContaining({
            source: 'voz',
            mode: 'thread',
            turnId: expect.any(String),
          })
        );
      });

      const pendingTurns = voiceSessionStore.getThreadVoiceTurns('thread-t20');
      expect(pendingTurns).toHaveLength(1);
      expect(pendingTurns[0].userPrompt).toBe('Revisemos la orquestación');
      expect(pendingTurns[0].reply).toBeUndefined();
      // Interim transcript cleared from composer once moved to user bubble
      expect(voiceSessionStore.getSnapshot().interimTranscript).toBe('');
      // In-flight optimistic turn must NOT be duplicated into conversation history
      expect(voiceSessionStore.getConversationHistory('thread-t20')).toEqual([]);

      // Even if user stops session while LLM is still thinking, pinned targetThreadId still receives the reply
      act(() => {
        voiceSessionStore.stopSession();
      });

      await act(async () => {
        resolveTurn('Arrancamos armando el ODD de orquestación.');
        await Promise.resolve();
      });

      const finalTurns = voiceSessionStore.getThreadVoiceTurns('thread-t20');
      expect(finalTurns).toHaveLength(1);
      expect(finalTurns[0].reply).toBe('Arrancamos armando el ODD de orquestación.');
      expect(voiceSessionStore.getConversationHistory('thread-t20')).toEqual([
        { role: 'user', content: 'Revisemos la orquestación' },
        { role: 'assistant', content: 'Arrancamos armando el ODD de orquestación.' },
      ]);
    } finally {
      startSpy.mockRestore();
      runSpy.mockRestore();
      voiceSessionStore.clearThreadVoiceTurns('thread-t20');
    }
  });

  it('does NOT stop Thread Voice Mode on Escape when floating orb is hidden (T20)', () => {
    act(() => {
      voiceSessionStore.startSession('thread-esc-1', 'thread');
    });

    const onEndCall = vi.fn();
    render(<ZedStripHost call={activeCall} onEndCall={onEndCall} />);

    fireEvent.keyDown(window, { key: 'Escape' });

    expect(voiceSessionStore.getSnapshot().phase).toBe('active');
    expect(voiceSessionStore.getSnapshot().boundThreadId).toBe('thread-esc-1');
    expect(onEndCall).not.toHaveBeenCalled();
  });

  it('mounts subagentReturnWatcher in Thread Voice Mode and speaks settled child findings with barge-in-safe TTS coordination (S2)', async () => {
    const { ttsNarrator } = await import('../lib/operator/ttsNarrator');
    const watcher = await import('../lib/operator/subagentReturnWatcher');
    const ipc = await import('../lib/ipc');
    const { voiceTurnArbitrator } = await import('../lib/operator/voice/turnArbitrator');

    vi.mocked(ttsNarrator.speak).mockClear();
    const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockResolvedValueOnce({
      status: 'settled',
      text: 'Se verificó que el watcher ya recibe los hallazgos del explorador.',
    } as any);

    vi.useFakeTimers();
    voiceTurnArbitrator.resetForTests();
    act(() => {
      voiceSessionStore.startSession('thread-return-1', 'thread');
    });

    try {
      render(<ZedStripHost call={activeCall} workspaceId="ws-kite" />);

      watcher.trackDelegatedSubagent({
        childThreadId: 'child-ret-1',
        parentThreadId: 'thread-return-1',
        role: 'Explorer',
        provider: 'claude',
        mode: 'explore',
        task: 'Revisar lazo de retorno',
        workspaceId: 'ws-kite',
      });

      await act(async () => {
        await watcher.handleSubagentSettlementEvent({
          kind: 'subagentRunUpdated',
          threadId: 'thread-return-1',
          subagentId: 'child-ret-1',
          run: {
            subagentId: 'child-ret-1',
            childThreadId: 'child-ret-1',
            role: 'Explorer',
            provider: 'claude',
            status: 'completed',
          },
        });
      });

      expect(ttsNarrator.speak).toHaveBeenCalledWith(
        expect.stringMatching(/hallazgos del explorador/i),
        expect.objectContaining({
          onEnd: expect.any(Function),
          onError: expect.any(Function),
        })
      );
      expect(voiceTurnArbitrator.getState()).toBe('speaking');

      const speakCall = vi.mocked(ttsNarrator.speak).mock.calls[0];
      const speakOpts = speakCall?.[1];
      act(() => {
        if (speakOpts && typeof speakOpts !== 'string') {
          speakOpts.onEnd?.();
        }
      });
      expect(voiceTurnArbitrator.getState()).toBe('post_tts_guard');
      act(() => {
        vi.advanceTimersByTime(220);
      });
      expect(voiceTurnArbitrator.getState()).toBe('listening');
    } finally {
      vi.useRealTimers();
      invokeSpy.mockRestore();
      watcher.resetSubagentReturnWatcherForTests();
      voiceSessionStore.clearThreadVoiceTurns('thread-return-1');
      voiceSessionStore.stopSession();
      voiceTurnArbitrator.resetForTests();
    }
  });

  it('enforces 180ms anti-echo settle guard before re-arming mic and opens hands-free reply in Orb mode (S1.3, S3.4)', async () => {
    vi.useFakeTimers();
    const zedVoice = await import('../lib/operator/voice/zedVoice');
    const { ttsNarrator } = await import('../lib/operator/ttsNarrator');
    const operatorIndex = await import('../lib/operator');
    const { emitTrace } = await import('../lib/operator/trace/trace');

    vi.spyOn(zedVoice, 'isVoiceRecognitionSupported').mockReturnValue(true);
    const startSpy = vi.spyOn(zedVoice, 'startOperatorListening').mockImplementation(
      () => new Promise(() => {})
    );
    vi.spyOn(operatorIndex, 'runOperatorTurn').mockImplementationOnce(async () => {
      emitTrace({
        turnId: 'turn-echo-1',
        ev: 'turn.end',
        overallSuccess: true,
        durationMs: 25,
      });
      return {
        turnId: 'turn-echo-1',
        reply: '¿Confirmas lanzar el subagente?',
        strategy: 'llm',
        providerId: 'local',
        durationMs: 25,
        overallSuccess: true,
        receipts: [],
      } as any;
    });

    expect(ArgosStripHost).toBe(ZedStripHost);
    expect(POST_TTS_ECHO_GUARD_MS).toBe(180);

    try {
      act(() => {
        voiceSessionStore.setDraftProposal(null, {
          proposalId: 'prop-orb-1',
          status: 'awaiting_confirmation',
          targetKind: 'subagent',
          title: 'Revisar tests',
          taskBrief: 'Ejecutar vitest en el módulo de voz',
          role: 'QA Runner',
          provider: 'claude',
          oddMode: true,
          revision: 1,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        });
      });

      render(<ArgosStripHost call={activeCall} />);

      // ConsultativeDraftCard is visible in floating Orb mode
      expect(screen.getByTestId('consultative-draft-card')).toBeInTheDocument();
      expect(screen.getByText('Revisar tests')).toBeInTheDocument();

      startSpy.mockClear();
      const input = screen.getByPlaceholderText(/abre 2 terminales/i);
      fireEvent.change(input, { target: { value: 'prepara la tarea' } });
      await act(async () => {
        fireEvent.submit(input.closest('form')!);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(ttsNarrator.speak).toHaveBeenCalled();
      const rawSpeakOpts = vi.mocked(ttsNarrator.speak).mock.calls[0]?.[1];
      const speakOpts =
        typeof rawSpeakOpts === 'object' && rawSpeakOpts !== null ? rawSpeakOpts : undefined;

      // Finish TTS playback -> must NOT immediately re-arm before 180ms guard
      act(() => {
        speakOpts?.onEnd?.();
      });
      expect(startSpy).not.toHaveBeenCalled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(120);
      });
      expect(startSpy).not.toHaveBeenCalled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(80);
      });
      expect(startSpy).toHaveBeenCalledTimes(1);
    } finally {
      startSpy.mockRestore();
      voiceSessionStore.clearDraftProposal(null);
      voiceSessionStore.setHandsFreeReplyWindow(0);
      vi.useRealTimers();
    }
  });

  it('accumulates Realtime delta user speech, filters input_audio_transcription from agent stream, subscribes native audio levels, and clears stale errors (T12)', async () => {
    const realtimeMod = await import('../lib/operator/voice/realtimeBridge');
    const nativeAudioMod = await import('../lib/operator/voice/nativeAudioBridge');

    let capturedHandlers: any = null;
    let audioLevelCb: ((level: number, rms: number, durationMs: number) => void) | undefined;

    const subscribeSpy = vi
      .spyOn(realtimeMod.RealtimeVoiceBridge.prototype, 'subscribeEvents')
      .mockResolvedValue();
    const connectSpy = vi
      .spyOn(realtimeMod.RealtimeVoiceBridge.prototype, 'connect')
      .mockImplementation(async function (this: any) {
        capturedHandlers = this.handlers;
        return { activeTransport: 'realtime' as const };
      });
    const disconnectSpy = vi
      .spyOn(realtimeMod.RealtimeVoiceBridge.prototype, 'disconnect')
      .mockResolvedValue();
    const nativeSubSpy = vi
      .spyOn(nativeAudioMod, 'subscribeNativeAudioEvents')
      .mockImplementation(async (handlers) => {
        audioLevelCb = handlers.onAudioLevel;
        return () => {};
      });

    (window as any).__TAURI_INTERNALS__ = { invoke: vi.fn() };
    saveOperatorConfig({
      activeProvider: 'grok',
      grokApiKey: 'xai-rt-test',
      voiceTransportMode: 'realtime',
      realtimeProvider: 'xai',
      ttsEnabled: false,
    });

    voiceSessionStore.clearThreadVoiceTurns('thread-rt-test');
    act(() => {
      voiceSessionStore.startSession('thread-rt-test', 'thread');
      voiceSessionStore.setVoiceError({
        message: 'Error previo de micrófono',
        at: 1000,
        retryable: true,
      });
    });

    try {
      render(<ArgosStripHost call={activeCall} />);

      await waitFor(() => {
        expect(connectSpy).toHaveBeenCalledTimes(1);
        expect(capturedHandlers).toBeTruthy();
        expect(nativeSubSpy).toHaveBeenCalled();
      });

      // Native audio-level subscription drives live mic meter in Realtime mode
      act(() => {
        audioLevelCb?.(0.42, 0.03, 33);
      });
      expect(voiceSessionStore.getSnapshot().liveAudioLevel).toBeCloseTo(0.42, 2);

      // Incremental user deltas accumulate without overwriting and clear stale errors
      act(() => {
        capturedHandlers.onUserSpeech?.({ text: 'Hola ', interim: true, delta: true });
        capturedHandlers.onUserSpeech?.({ text: 'Argos', interim: true, delta: true });
      });
      expect(voiceSessionStore.getSnapshot().voiceError).toBeNull();
      expect(voiceSessionStore.getSnapshot().interimTranscript).toBe('Hola Argos');
      const liveLinesAfterDelta = voiceSessionStore.getSnapshot().liveTeleprompterLines ?? [];
      expect(liveLinesAfterDelta[liveLinesAfterDelta.length - 1]?.text).toBe('Hola Argos');

      // Cumulative snapshot overwrites cleanly; finalized user speech creates thread turn and clears interim
      act(() => {
        capturedHandlers.onUserSpeech?.({
          text: 'Hola Argos abre diffs',
          interim: true,
          delta: false,
        });
        capturedHandlers.onUserSpeech?.({
          text: 'Hola Argos abre diffs',
          interim: false,
          delta: false,
        });
      });
      expect(voiceSessionStore.getSnapshot().interimTranscript).toBe('');
      const turnsAfterUser = voiceSessionStore.getThreadVoiceTurns('thread-rt-test');
      expect(turnsAfterUser).toHaveLength(1);
      expect(turnsAfterUser[0]?.userPrompt).toBe('Hola Argos abre diffs');

      // User input_audio_transcription events must never pollute assistant agent teleprompter lines
      act(() => {
        capturedHandlers.onTranscript?.({
          type: 'conversation.item.input_audio_transcription.completed',
          transcript: 'texto del usuario duplicado',
        });
      });
      expect(
        (voiceSessionStore.getSnapshot().liveTeleprompterLines ?? []).some(
          (l) => l.kind === 'voice' && l.text.includes('texto del usuario duplicado')
        )
      ).toBe(false);

      // Assistant transcript delta + done settles turn reply
      act(() => {
        capturedHandlers.onTranscript?.({
          type: 'response.audio_transcript.delta',
          delta: 'Abriendo diffs.',
        });
        capturedHandlers.onTranscript?.({
          type: 'response.audio_transcript.done',
        });
      });
      const turnsAfterReply = voiceSessionStore.getThreadVoiceTurns('thread-rt-test');
      expect(turnsAfterReply[0]?.reply).toBe('Abriendo diffs.');
    } finally {
      subscribeSpy.mockRestore();
      connectSpy.mockRestore();
      disconnectSpy.mockRestore();
      nativeSubSpy.mockRestore();
      delete (window as any).__TAURI_INTERNALS__;
      voiceSessionStore.stopSession();
      voiceSessionStore.clearThreadVoiceTurns('thread-rt-test');
    }
  });

  it('S4/S5: surfaces honest Spanish fallback statusHint on Realtime downgrade and syncs VoiceTurnArbitrator during Realtime speech', async () => {
    const realtimeMod = await import('../lib/operator/voice/realtimeBridge');
    const nativeBridge = await import('../lib/operator/voice/nativeAudioBridge');
    const { voiceTurnArbitrator } = await import('../lib/operator/voice/turnArbitrator');
    const opCfg = await import('../lib/operator/operatorConfig');

    (window as any).__TAURI_INTERNALS__ = { invoke: vi.fn() };
    const cfgSpy = vi.spyOn(opCfg, 'loadOperatorConfig').mockReturnValue({
      ...opCfg.loadOperatorConfig(),
      voiceTransportMode: 'realtime',
      realtimeProvider: 'xai',
    });

    let capturedHandlers: any = {};
    let capturedInstructions = '';
    const connectSpy = vi
      .spyOn(realtimeMod.RealtimeVoiceBridge.prototype, 'connect')
      .mockImplementation(async function (this: any, opts: any) {
        capturedHandlers = (this as any).handlers || {};
        capturedInstructions = opts?.instructions || '';
        return {
          activeTransport: 'realtime',
          provider: 'xai',
          inputSampleRate: 24000,
        };
      });
    const subscribeSpy = vi
      .spyOn(realtimeMod.RealtimeVoiceBridge.prototype, 'subscribeEvents')
      .mockResolvedValue(undefined);
    const disconnectSpy = vi
      .spyOn(realtimeMod.RealtimeVoiceBridge.prototype, 'disconnect')
      .mockResolvedValue(undefined);
    const nativeSubSpy = vi
      .spyOn(nativeBridge, 'subscribeNativeAudioEvents')
      .mockResolvedValue(() => {});

    try {
      voiceSessionStore.startSession('thread-rt-s5', 'thread');
      render(<ZedStripHost call={activeCall} workspaceId="ws-kite" />);

      await waitFor(() => {
        expect(connectSpy).toHaveBeenCalledTimes(1);
      });

      // S4: hydrated instructions carry tool guidance instead of hardcoded 1-liner
      expect(capturedInstructions).toContain('peek_work_status');
      expect(capturedInstructions).toContain('search_threads');

      // S5: Realtime audio/speech callbacks keep VoiceTurnArbitrator synchronized
      act(() => {
        capturedHandlers.onUserSpeech?.({ text: 'hola', interim: true });
      });
      expect(voiceTurnArbitrator.getState()).toBe('user_speaking');

      act(() => {
        capturedHandlers.onAudioDelta?.('AAAA', 24000);
      });
      expect(voiceTurnArbitrator.getState()).toBe('speaking');

      act(() => {
        capturedHandlers.onTranscript?.({ type: 'response.audio_transcript.done' });
      });
      expect(voiceTurnArbitrator.getState()).toBe('listening');

      // S5: Realtime fallback populates visible Spanish notice for Teleprompter statusHint
      act(() => {
        capturedHandlers.onTransportFallback?.('cascaded', 'missing_credentials');
      });
      expect(voiceSessionStore.getSnapshot().activeTransport).toBe('cascaded');
      expect(voiceSessionStore.getSnapshot().inactivityNotice).toContain('API key');
    } finally {
      cfgSpy.mockRestore();
      subscribeSpy.mockRestore();
      connectSpy.mockRestore();
      disconnectSpy.mockRestore();
      nativeSubSpy.mockRestore();
      delete (window as any).__TAURI_INTERNALS__;
      voiceSessionStore.stopSession();
      voiceSessionStore.setInactivityNotice(null);
      voiceSessionStore.clearThreadVoiceTurns('thread-rt-s5');
      voiceTurnArbitrator.transition('idle');
    }
  });

  it('S3/T3: narrates error replies aloud in Voice Mode when a voice turn fails instead of staying silent', async () => {
    const operatorMod = await import('../lib/operator');
    const ttsMod = await import('../lib/operator/ttsNarrator');

    const execSpy = vi.spyOn(operatorMod, 'runOperatorTurn').mockResolvedValueOnce({
      turnId: 'turn-err-voice-1',
      input: 'revisa el estado',
      source: 'voz',
      plan: {
        strategy: 'heuristic-fallback',
        actions: [],
        reply: 'El asistente no respondió. La orden no se pudo procesar.',
      },
      actions: [],
      results: [],
      overallSuccess: false,
      reply: 'El asistente no respondió. La orden no se pudo procesar.',
      durationMs: 120,
      error: 'Schema validation failed',
    } as any);

    try {
      voiceSessionStore.startSession('thread-err-voice', 'thread');
      render(<ZedStripHost call={activeCall} workspaceId="ws-kite" />);

      await act(async () => {
        await voiceSessionStore.submitTextTurn('revisa el estado', 'thread-err-voice');
      });

      await waitFor(() => {
        expect(ttsMod.ttsNarrator.speak).toHaveBeenCalledWith(
          expect.stringContaining('El asistente no respondió'),
          expect.objectContaining({
            turnId: 'turn-err-voice-1',
          })
        );
      });
    } finally {
      execSpy.mockRestore();
      voiceSessionStore.stopSession();
      voiceSessionStore.clearThreadVoiceTurns('thread-err-voice');
    }
  });

  it('S5/T5: releases mic duck hold when muted in Realtime mode and re-ducks via agent_speaking when Argos speaks while muted', async () => {
    const realtimeMod = await import('../lib/operator/voice/realtimeBridge');
    const nativeBridge = await import('../lib/operator/voice/nativeAudioBridge');
    const duckMod = await import('../lib/operator/voice/audioDucking');
    const opCfg = await import('../lib/operator/operatorConfig');

    (window as any).__TAURI_INTERNALS__ = { invoke: vi.fn() };
    const cfgSpy = vi.spyOn(opCfg, 'loadOperatorConfig').mockReturnValue({
      ...opCfg.loadOperatorConfig(),
      voiceTransportMode: 'realtime',
      realtimeProvider: 'xai',
    });
    const acqSpy = vi.spyOn(duckMod, 'acquireAudioDuckingHold').mockResolvedValue(undefined);
    const relSpy = vi.spyOn(duckMod, 'releaseAudioDuckingHold').mockResolvedValue(undefined);
    const relAllSpy = vi.spyOn(duckMod, 'releaseAllAudioDuckingHolds').mockResolvedValue(undefined);

    let capturedHandlers: any = {};
    const connectSpy = vi
      .spyOn(realtimeMod.RealtimeVoiceBridge.prototype, 'connect')
      .mockImplementation(async function (this: any) {
        capturedHandlers = (this as any).handlers || {};
        return {
          activeTransport: 'realtime',
          provider: 'xai',
          inputSampleRate: 24000,
        };
      });
    const subscribeSpy = vi
      .spyOn(realtimeMod.RealtimeVoiceBridge.prototype, 'subscribeEvents')
      .mockResolvedValue(undefined);
    const setMutedSpy = vi
      .spyOn(realtimeMod.RealtimeVoiceBridge.prototype, 'setMuted')
      .mockResolvedValue(true);
    const disconnectSpy = vi
      .spyOn(realtimeMod.RealtimeVoiceBridge.prototype, 'disconnect')
      .mockResolvedValue(undefined);
    const nativeSubSpy = vi
      .spyOn(nativeBridge, 'subscribeNativeAudioEvents')
      .mockResolvedValue(() => {});

    try {
      voiceSessionStore.startSession('thread-rt-duck', 'thread');
      render(<ZedStripHost call={activeCall} workspaceId="ws-kite" />);

      await waitFor(() => {
        expect(acqSpy).toHaveBeenCalledWith('mic', { suppressCue: true });
      });

      // Mute microphone -> releases mic hold so external audio restores
      act(() => {
        voiceSessionStore.setMicMuted(true);
      });
      await waitFor(() => {
        expect(relSpy).toHaveBeenCalledWith('mic', { suppressCue: true });
      });

      // While mic is muted, agent starts speaking via Realtime audio -> acquires agent_speaking hold
      act(() => {
        capturedHandlers.onAudioDelta?.('AAAA', 24000);
      });
      expect(acqSpy).toHaveBeenCalledWith('agent_speaking', { suppressCue: true });

      // Agent finishes speaking -> releases agent_speaking hold
      act(() => {
        capturedHandlers.onTranscript?.({ type: 'response.audio_transcript.done' });
      });
      await waitFor(() => {
        expect(relSpy).toHaveBeenCalledWith('agent_speaking', { suppressCue: true });
      });

      // Late audio delta arriving AFTER audio_transcript.done must still auto-release agent_speaking
      relSpy.mockClear();
      act(() => {
        capturedHandlers.onAudioDelta?.('AAAA', 24000);
      });
      await waitFor(
        () => {
          expect(relSpy).toHaveBeenCalledWith('agent_speaking', { suppressCue: true });
        },
        { timeout: 1500 }
      );

      // Stopping session clears all holds
      act(() => {
        voiceSessionStore.stopSession();
      });
      expect(relAllSpy).toHaveBeenCalled();
    } finally {
      cfgSpy.mockRestore();
      acqSpy.mockRestore();
      relSpy.mockRestore();
      relAllSpy.mockRestore();
      connectSpy.mockRestore();
      subscribeSpy.mockRestore();
      setMutedSpy.mockRestore();
      disconnectSpy.mockRestore();
      nativeSubSpy.mockRestore();
      delete (window as any).__TAURI_INTERNALS__;
      voiceSessionStore.stopSession();
      voiceSessionStore.clearThreadVoiceTurns('thread-rt-duck');
    }
  });

  it('S6/T7: does NOT auto-close Cascaded voice sessions for quota inactivity while still guarding Realtime S2S', async () => {
    vi.useFakeTimers();
    const opCfg = await import('../lib/operator/operatorConfig');
    const cfgSpy = vi.spyOn(opCfg, 'loadOperatorConfig').mockReturnValue({
      ...opCfg.loadOperatorConfig(),
      voiceTransportMode: 'cascaded',
      voiceIdleTimeoutSec: 60,
    });

    try {
      voiceSessionStore.startSession('thread-cascaded-idle', 'thread');
      render(<ZedStripHost call={activeCall} workspaceId="ws-kite" />);

      await act(async () => {
        vi.advanceTimersByTime(180_000);
      });

      // Cascaded burns zero idle audio quota -> session must remain active with no quota notice
      expect(voiceSessionStore.getSnapshot().phase).toBe('active');
      expect(voiceSessionStore.getSnapshot().inactivityNotice).toBeNull();
    } finally {
      cfgSpy.mockRestore();
      vi.useRealTimers();
      voiceSessionStore.stopSession();
      voiceSessionStore.setInactivityNotice(null);
      voiceSessionStore.clearThreadVoiceTurns('thread-cascaded-idle');
    }
  });

  it('S7/T8: registers ensureVoiceSessionPrewarmHook on ArgosStrip mount so starting Voice Mode prewarms antigravity before Turn 1', async () => {
    const prewarmMod = await import('../lib/operator/voice/sessionPrewarm');
    const prewarmSpy = vi.spyOn(prewarmMod, 'ensureVoiceSessionPrewarmHook');

    try {
      render(<ZedStripHost call={activeCall} workspaceId="ws-kite" />);
      expect(prewarmSpy).toHaveBeenCalledWith({ triggerIfActive: true });
    } finally {
      prewarmSpy.mockRestore();
      voiceSessionStore.stopSession();
    }
  });

  it('does NOT arm Cascaded continuous listening while ElevenLabs Realtime connect() is still pending', async () => {
    vi.useFakeTimers();
    const realtimeMod = await import('../lib/operator/voice/realtimeBridge');
    const opCfg = await import('../lib/operator/operatorConfig');
    const zedVoice = await import('../lib/operator/voice/zedVoice');

    (window as any).__TAURI_INTERNALS__ = { invoke: vi.fn() };
    vi.spyOn(zedVoice, 'isVoiceRecognitionSupported').mockReturnValue(true);
    const startSpy = vi
      .spyOn(zedVoice, 'startOperatorListening')
      .mockImplementation(() => new Promise(() => {}));
    const cfgSpy = vi.spyOn(opCfg, 'loadOperatorConfig').mockReturnValue({
      ...opCfg.loadOperatorConfig(),
      voiceTransportMode: 'realtime',
      realtimeProvider: 'elevenlabs',
      elevenlabsApiKey: 'sk_test_realtime_key',
      elevenlabsRealtimeModel: 'eleven_realtime_v1_mini',
    });

    let resolveConnect!: (val: any) => void;
    const connectSpy = vi
      .spyOn(realtimeMod.RealtimeVoiceBridge.prototype, 'connect')
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveConnect = resolve;
          })
      );
    const disconnectSpy = vi
      .spyOn(realtimeMod.RealtimeVoiceBridge.prototype, 'disconnect')
      .mockResolvedValue(undefined);

    try {
      voiceSessionStore.startSession('thread-rt-race', 'thread');
      render(<ZedStripHost call={activeCall} workspaceId="ws-kite" />);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });

      expect(startSpy).not.toHaveBeenCalled();
      expect(voiceSessionStore.getSnapshot().activeTransport).toBe('realtime');
      expect(voiceSessionStore.getSnapshot().activeRealtimeProvider).toBe('elevenlabs');

      if (resolveConnect) {
        resolveConnect({
          activeTransport: 'cascaded',
          fallbackReason: 'test_cleanup',
        });
      }
    } finally {
      startSpy.mockRestore();
      cfgSpy.mockRestore();
      connectSpy.mockRestore();
      disconnectSpy.mockRestore();
      vi.useRealTimers();
      delete (window as any).__TAURI_INTERNALS__;
      voiceSessionStore.stopSession();
      voiceSessionStore.setInactivityNotice(null);
      voiceSessionStore.clearThreadVoiceTurns('thread-rt-race');
    }
  });

  it('S7: arms barge-in monitor in thinking mode during busy turns, cancels stale turn on speech, and resumes listening', async () => {
    const zedVoice = await import('../lib/operator/voice/zedVoice');
    const operatorIndex = await import('../lib/operator/index');
    const { ttsNarrator } = await import('../lib/operator/ttsNarrator');

    const supportSpy = vi.spyOn(zedVoice, 'isVoiceRecognitionSupported').mockReturnValue(true);
    let captureCalls = 0;
    let resolveTurn1Transcript!: (t: string) => void;
    const startSpy = vi
      .spyOn(zedVoice, 'startOperatorListening')
      .mockImplementation(() => {
        captureCalls += 1;
        if (captureCalls === 1) {
          return new Promise<string>((resolve) => {
            resolveTurn1Transcript = resolve;
          });
        }
        return new Promise<string>(() => {});
      });

    let armedCallback: (() => void) | null = null;
    const armSpy = vi
      .spyOn(zedVoice, 'armBargeInMonitor')
      .mockImplementation((cb) => {
        armedCallback = cb;
        return true;
      });
    const disarmSpy = vi.spyOn(zedVoice, 'disarmBargeInMonitor').mockImplementation(() => {
      armedCallback = null;
    });

    let resolveSlowTurn!: (res: any) => void;
    const runSpy = vi.spyOn(operatorIndex, 'runOperatorTurn').mockImplementationOnce(
      (_input, opts) =>
        new Promise((resolve) => {
          resolveSlowTurn = () =>
            resolve({
              turnId: opts?.turnId || 'turn-1',
              plan: { strategy: 'llm', actions: [] },
              receipts: [],
              reply: 'Respuesta vieja que no debe hablarse.',
              overallSuccess: true,
              durationMs: 8500,
              strategy: 'llm',
            } as any);
        })
    );

    try {
      voiceSessionStore.setMicMuted(false);
      voiceSessionStore.clearThreadVoiceTurns('thread-barge-think');
      voiceSessionStore.startSession('thread-barge-think', 'thread');
      render(<ZedStripHost call={activeCall} workspaceId="ws-kite" />);

      await waitFor(() => {
        expect(startSpy).toHaveBeenCalledTimes(1);
      });

      // Finish turn 1 user speech so turn.busy enters planning phase
      await act(async () => {
        resolveTurn1Transcript('explorá todo el repositorio');
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(runSpy).toHaveBeenCalledTimes(1);
        expect(armSpy).toHaveBeenCalledWith(expect.any(Function), { mode: 'thinking' });
      });

      expect(armedCallback).not.toBeNull();
      vi.mocked(ttsNarrator.speak).mockClear();

      // User interrupts Argos while it is still thinking
      await act(async () => {
        armedCallback?.();
        await Promise.resolve();
      });

      expect(startSpy).toHaveBeenCalledWith(
        expect.objectContaining({ continuous: true, fromBargeIn: true })
      );

      // Delayed resolution of the cancelled slow turn must NOT trigger TTS or mark failed reply
      await act(async () => {
        resolveSlowTurn(undefined);
        await Promise.resolve();
      });

      expect(ttsNarrator.speak).not.toHaveBeenCalled();
      const recorded = voiceSessionStore.getThreadVoiceTurns('thread-barge-think');
      expect(recorded).toHaveLength(1);
      expect(recorded[0].overallSuccess).not.toBe(false);
    } finally {
      supportSpy.mockRestore();
      startSpy.mockRestore();
      armSpy.mockRestore();
      disarmSpy.mockRestore();
      runSpy.mockRestore();
      voiceSessionStore.stopSession();
      voiceSessionStore.clearThreadVoiceTurns('thread-barge-think');
    }
  });

  it('T17: registers per-sentence audioSegments, holds cumulative audio clock between streamed sentences, and freezes spokenChars on Cascaded barge-in', async () => {
    const zedVoice = await import('../lib/operator/voice/zedVoice');
    const operatorIndex = await import('../lib/operator/index');
    const { ttsNarrator } = await import('../lib/operator/ttsNarrator');

    const supportSpy = vi.spyOn(zedVoice, 'isVoiceRecognitionSupported').mockReturnValue(true);
    let captureCount = 0;
    let resolveTranscript!: (text: string) => void;
    const startSpy = vi
      .spyOn(zedVoice, 'startOperatorListening')
      .mockImplementation(() => {
        captureCount += 1;
        if (captureCount <= 2) {
          return new Promise<string>((resolve) => {
            resolveTranscript = resolve;
          });
        }
        return new Promise<string>(() => {});
      });

    let armedBargeIn: (() => void) | null = null;
    const armSpy = vi
      .spyOn(zedVoice, 'armBargeInMonitor')
      .mockImplementation((cb) => {
        armedBargeIn = cb;
        return true;
      });
    const disarmSpy = vi.spyOn(zedVoice, 'disarmBargeInMonitor').mockImplementation(() => {});

    let streamCallback: ((sentence: string) => void) | undefined;
    let resolveTurn1!: (res: any) => void;
    const runSpy = vi
      .spyOn(operatorIndex, 'runOperatorTurn')
      .mockImplementationOnce(
        (_input, opts) =>
          new Promise((resolve) => {
            streamCallback = opts?.onStreamSentence;
            resolveTurn1 = () =>
              resolve({
                turnId: opts?.turnId || 'turn-stream-1',
                plan: { strategy: 'llm', actions: [] },
                receipts: [],
                reply: 'Primera oración. Segunda oración larga.',
                overallSuccess: true,
                durationMs: 400,
                strategy: 'llm',
              } as any);
          })
      )
      .mockImplementationOnce(
        (_input, opts) =>
          new Promise((resolve) => {
            streamCallback = opts?.onStreamSentence;
            setTimeout(() => {
              resolve({
                turnId: opts?.turnId || 'turn-stream-2',
                plan: { strategy: 'llm', actions: [] },
                receipts: [],
                reply: 'Esta frase larga va a ser interrumpida justo a tiempo.',
                overallSuccess: true,
                durationMs: 200,
                strategy: 'llm',
              } as any);
            }, 0);
          })
      );

    let resolveSentenceSpeak: (() => void) | null = null;
    const speakMock = vi.mocked(ttsNarrator.speak);
    speakMock.mockImplementation((_text, opts: any) => {
      const idx = speakMock.mock.calls.length;
      if (idx === 1) {
        opts?.onAudioSpan?.({
          startAt: 10,
          endAt: 11.8,
          durationSec: 1.8,
          getCurrentTime: () => 11.8,
        });
        return Promise.resolve();
      }
      if (idx === 2) {
        return new Promise<void>((resolve) => {
          resolveSentenceSpeak = () => {
            opts?.onAudioSpan?.({
              startAt: 20,
              endAt: 22.4,
              durationSec: 2.4,
              getCurrentTime: () => 21.2,
            });
            resolve();
          };
        });
      }
      opts?.onAudioSpan?.({
        startAt: 30,
        endAt: 33.0,
        durationSec: 3.0,
        getCurrentTime: () => 31.2,
      });
      return new Promise<void>(() => {});
    });

    try {
      voiceSessionStore.setMicMuted(false);
      voiceSessionStore.clearThreadVoiceTurns('thread-t17-sync');
      voiceSessionStore.startSession('thread-t17-sync', 'thread');
      render(<ZedStripHost call={activeCall} workspaceId="ws-kite" />);

      await waitFor(() => expect(startSpy).toHaveBeenCalledTimes(1));

      await act(async () => {
        resolveTranscript('probalo');
        await Promise.resolve();
      });
      await waitFor(() => expect(runSpy).toHaveBeenCalledTimes(1));

      // Stream sentence 0 and verify first segment + held inter-sentence audio clock
      await act(async () => {
        streamCallback?.('Primera oración.');
        await Promise.resolve();
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(getActiveVoiceAudioTime()).toBeCloseTo(1.8, 3);
      });

      // Stream sentence 1 while turn resolves; segments should accumulate without overwriting seg 0
      await act(async () => {
        streamCallback?.('Segunda oración larga.');
        resolveTurn1(undefined);
        await Promise.resolve();
      });
      await waitFor(() => expect(resolveSentenceSpeak).not.toBeNull());

      await act(async () => {
        resolveSentenceSpeak?.();
        await Promise.resolve();
      });

      await waitFor(() => {
        const lines = voiceSessionStore.getSnapshot().liveTeleprompterLines ?? [];
        const voiceLine = [...lines].reverse().find((l) => l.kind === 'voice');
        expect(voiceLine?.audioSegments).toHaveLength(2);
        expect(voiceLine?.audioSegments?.[0]).toMatchObject({
          charStart: 0,
          charEnd: 'Primera oración.'.length,
          startAt: 0,
          endAt: 1.8,
        });
        expect(voiceLine?.audioSegments?.[1]).toMatchObject({
          charStart: 'Primera oración. '.length,
          charEnd: 'Primera oración. Segunda oración larga.'.length,
          startAt: 1.8,
          endAt: 4.2,
        });
        expect(voiceLine?.spokenChars).toBe('Primera oración. Segunda oración larga.'.length);
      });

      // Turn 2: Cascaded barge-in freezes spokenChars at active audible offset
      await waitFor(() => expect(startSpy).toHaveBeenCalledTimes(2));
      await act(async () => {
        resolveTranscript('otra pregunta');
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(speakMock).toHaveBeenCalledTimes(3);
        expect(armSpy).toHaveBeenLastCalledWith(expect.any(Function), { mode: 'speaking' });
      });

      await act(async () => {
        armedBargeIn?.();
        await Promise.resolve();
      });

      const linesAfterBargeIn = voiceSessionStore.getSnapshot().liveTeleprompterLines ?? [];
      const frozenLine = [...linesAfterBargeIn].reverse().find((l) => l.kind === 'voice');
      expect(frozenLine?.spokenChars).toBeGreaterThan(0);
      expect(frozenLine?.spokenChars).toBeLessThan(frozenLine?.text.length ?? 999);
    } finally {
      supportSpy.mockRestore();
      startSpy.mockRestore();
      armSpy.mockRestore();
      disarmSpy.mockRestore();
      runSpy.mockRestore();
      voiceSessionStore.stopSession();
      voiceSessionStore.clearThreadVoiceTurns('thread-t17-sync');
    }
  });
});
