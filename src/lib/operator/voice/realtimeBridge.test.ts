import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as ipc from '../../ipc';
import * as executor from '../executor';
import { buildRealtimeToolsPayload, RealtimeVoiceBridge } from './realtimeBridge';
import { voiceSessionStore } from './voiceSessionStore';

const eventListeners = new Map<string, Array<(event: { payload: any }) => void>>();

vi.mock('../../ipc', async () => {
  const actual = await vi.importActual<typeof import('../../ipc')>('../../ipc');
  return {
    ...actual,
    invokeCommand: vi.fn(async () => ({})),
    invokeFlatCommand: vi.fn(async () => ({ ok: true })),
    isTauriEnvironment: vi.fn(() => true),
  };
});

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

describe('RealtimeVoiceBridge — Multi-Provider S2S, Talker↔Thinker Bridge & VoiceSessionStore (S2/S5/S6)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    eventListeners.clear();
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(true);
    vi.mocked(ipc.invokeCommand).mockResolvedValue({});
    vi.mocked(ipc.invokeFlatCommand).mockResolvedValue({ ok: true });
    voiceSessionStore.stopSession();
    voiceSessionStore.setVoiceError(null);
    voiceSessionStore.setInactivityNotice(null);
  });

  afterEach(() => {
    voiceSessionStore.stopSession();
    voiceSessionStore.setVoiceError(null);
    voiceSessionStore.setInactivityNotice(null);
    vi.restoreAllMocks();
  });

  it('automatically downgrades to cascaded mode when realtime credentials are missing or proxy rejects', async () => {
    vi.mocked(ipc.invokeFlatCommand).mockResolvedValueOnce({
      ok: false,
      fallbackToCascaded: true,
      reason: 'missing_credentials',
    });

    const onFallback = vi.fn();
    const bridge = new RealtimeVoiceBridge({ onTransportFallback: onFallback });
    const res = await bridge.connect({ voice: 'Ara', endpoint: 'wss://api.x.ai/v1/realtime' });

    expect(res.activeTransport).toBe('cascaded');
    expect(res.fallbackReason).toBe('missing_credentials');
    expect(onFallback).toHaveBeenCalledWith('cascaded', 'missing_credentials');
  });

  it('connects with multi-provider options, exposes Talker↔Thinker schemas, and warns on IPC rejection', async () => {
    vi.mocked(ipc.invokeFlatCommand).mockResolvedValueOnce({
      ok: true,
      connected: true,
      provider: 'gemini_live',
      inputSampleRate: 16000,
      endpoint: 'wss://generativelanguage.googleapis.com/ws/mock',
    });

    const bridge = new RealtimeVoiceBridge();
    const conn = await bridge.connect({
      provider: 'gemini_live',
      apiKey: 'AIza-unit-test',
      model: 'models/gemini-2.5-flash-native-audio-preview-09-2025',
      voice: 'Aoede',
    });

    expect(conn).toEqual({
      activeTransport: 'realtime',
      provider: 'gemini_live',
      inputSampleRate: 16000,
      endpoint: 'wss://generativelanguage.googleapis.com/ws/mock',
    });
    expect(bridge.isConnected()).toBe(true);

    const connectCall = vi.mocked(ipc.invokeFlatCommand).mock.calls[0];
    expect(connectCall[0]).toBe('voice_realtime_connect');
    const connectPayload = connectCall[1] as Record<string, any>;
    expect(connectPayload.provider).toBe('gemini_live');
    expect(connectPayload.apiKey).toBe('AIza-unit-test');
    expect(connectPayload.model).toBe('models/gemini-2.5-flash-native-audio-preview-09-2025');

    const toolNames = (connectPayload.tools as Array<{ name: string }>).map((t) => t.name);
    expect(toolNames).toContain('peek_changes');
    expect(toolNames).toContain('call_thinker_agent');
    expect(toolNames).toContain('cancel_thinker_agent');
    expect(toolNames).toContain('set_progress_updates');
    expect(toolNames).toContain('hang_up');

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const onFallback = vi.fn();
    const errBridge = new RealtimeVoiceBridge({ onTransportFallback: onFallback });
    vi.mocked(ipc.invokeFlatCommand).mockRejectedValueOnce(new Error('socket_boom'));

    const errRes = await errBridge.connect({ provider: 'openai' });
    expect(errRes).toEqual({ activeTransport: 'cascaded', fallbackReason: 'socket_boom' });
    expect(onFallback).toHaveBeenCalledWith('cascaded', 'socket_boom');
    expect(warnSpy).toHaveBeenCalled();
  });

  it('forwards setMuted IPC only when connected inside Tauri and handles errors cleanly', async () => {
    const bridge = new RealtimeVoiceBridge();

    // Disconnected -> returns false without invoking IPC
    await expect(bridge.setMuted(true)).resolves.toBe(false);
    expect(ipc.invokeFlatCommand).not.toHaveBeenCalled();

    // Connect first
    vi.mocked(ipc.invokeFlatCommand).mockResolvedValueOnce({ ok: true, connected: true });
    await bridge.connect({ provider: 'xai' });

    vi.mocked(ipc.invokeFlatCommand).mockResolvedValueOnce({ ok: true, muted: true, flushedMs: 500 });
    await expect(bridge.setMuted(true)).resolves.toBe(true);
    expect(ipc.invokeFlatCommand).toHaveBeenCalledWith('voice_realtime_set_muted', { muted: true });

    // Rejection warns and returns false
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(ipc.invokeFlatCommand).mockRejectedValueOnce(new Error('mute_ipc_fail'));
    await expect(bridge.setMuted(false)).resolves.toBe(false);
    expect(warnSpy).toHaveBeenCalled();

    // Outside Tauri -> returns false
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(false);
    await expect(bridge.setMuted(true)).resolves.toBe(false);
  });

  it('subscribes to clear-audio, user-speech, audio-delta, transcript, status, and tool-call events and cleans up on disconnect', async () => {
    const onClearAudio = vi.fn();
    const onUserSpeech = vi.fn();
    const onAudioDelta = vi.fn();
    const onTranscript = vi.fn();
    const onStatusError = vi.fn();

    const bridge = new RealtimeVoiceBridge({
      onClearAudio,
      onUserSpeech,
      onAudioDelta,
      onTranscript,
      onStatusError,
    });

    await bridge.subscribeEvents(() => ({ workspaceId: 'ws-1', mode: 'thread' }));

    emitNativeEvent('voice:realtime-clear-audio', { reason: 'interrupted' });
    expect(onClearAudio).toHaveBeenCalledTimes(1);

    emitNativeEvent('voice:realtime-user-speech', { text: 'hola argos', interim: true });
    emitNativeEvent('voice:realtime-user-speech', { text: 'hola argos abre tests', interim: false });
    expect(onUserSpeech).toHaveBeenNthCalledWith(1, { text: 'hola argos', interim: true });
    expect(onUserSpeech).toHaveBeenNthCalledWith(2, { text: 'hola argos abre tests', interim: false });

    emitNativeEvent('voice:realtime-audio-delta', { delta: 'AQID', sampleRate: 24000 });
    expect(onAudioDelta).toHaveBeenCalledWith('AQID', 24000);

    emitNativeEvent('voice:realtime-transcript', {
      type: 'response.audio_transcript.delta',
      delta: 'Revisando.',
    });
    expect(onTranscript).toHaveBeenCalledWith({
      type: 'response.audio_transcript.delta',
      delta: 'Revisando.',
    });

    emitNativeEvent('voice:realtime-status', { ok: true, setupComplete: true });
    expect(onStatusError).not.toHaveBeenCalled();

    emitNativeEvent('voice:realtime-status', { ok: false, error: 'quota_exceeded' });
    expect(onStatusError).toHaveBeenCalledWith('quota_exceeded');

    // Gemini-shaped tool-call payload (`id` + `args`)
    emitNativeEvent('voice:realtime-tool-call', {
      id: 'gem-call-1',
      name: 'set_progress_updates',
      args: { enabled: false },
    });
    await vi.waitFor(() => {
      expect(voiceSessionStore.getSnapshot().progressUpdatesEnabled).toBe(false);
    });
    expect(ipc.invokeFlatCommand).toHaveBeenCalledWith(
      'voice_realtime_submit_tool_result',
      expect.objectContaining({
        callId: 'gem-call-1',
        outputJson: JSON.stringify({ ok: true, enabled: false }),
      })
    );

    await bridge.disconnect();
    expect(bridge.isConnected()).toBe(false);
    expect(ipc.invokeCommand).toHaveBeenCalledWith('voice_realtime_disconnect');
    for (const handlers of eventListeners.values()) {
      expect(handlers).toHaveLength(0);
    }
  });

  it('forwards realtime function-call events into executePlan() and submits structured tool output', async () => {
    vi.mocked(ipc.invokeFlatCommand)
      .mockResolvedValueOnce({ ok: true, connected: true })
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: true });

    const execSpy = vi.spyOn(executor, 'executePlan').mockResolvedValueOnce({
      overallSuccess: true,
      reply: 'No hay cambios pendientes.',
      receipts: [
        {
          actionIdx: 0,
          type: 'peek_changes',
          ok: true,
          summaryEs: 'Sin cambios sin commitear.',
          data: { branch: 'feat/response-thread' },
        },
      ],
    });

    const bridge = new RealtimeVoiceBridge();
    const conn = await bridge.connect({ voice: 'Ara' });
    expect(conn.activeTransport).toBe('realtime');

    const handled = await bridge.handleToolCallEvent(
      {
        callId: 'call-123',
        name: 'peek_changes',
        arguments: { includeDiff: false },
      },
      { workspaceId: 'ws-kite', mode: 'thread' }
    );

    expect(handled.ok).toBe(true);
    expect(execSpy).toHaveBeenCalledTimes(1);
    expect(ipc.invokeFlatCommand).toHaveBeenCalledWith(
      'voice_realtime_submit_tool_result',
      expect.objectContaining({
        callId: 'call-123',
        outputJson: expect.stringContaining('Sin cambios sin commitear'),
      })
    );

    await bridge.truncateAssistantAudio('item-99', 1420);
    expect(ipc.invokeFlatCommand).toHaveBeenCalledWith('voice_realtime_truncate', {
      itemId: 'item-99',
      audioEndMs: 1420,
    });
  });

  it('handles call_thinker_agent (subagent, thread, agent), cancel_thinker_agent, set_progress_updates, and hang_up tools', async () => {
    const execSpy = vi.spyOn(executor, 'executePlan').mockResolvedValue({
      overallSuccess: true,
      reply: 'Subagente despachado.',
      receipts: [
        {
          actionIdx: 0,
          type: 'spawn_subagent',
          ok: true,
          summaryEs: 'Subagente despachado.',
        },
      ],
    });

    const onHangUp = vi.fn();
    const bridge = new RealtimeVoiceBridge({ onHangUp });
    const ctx = { workspaceId: 'ws-kite', boundThreadId: 'thr-9', mode: 'thread' };

    // 1a. call_thinker_agent -> default subagent
    const subRes = await bridge.handleToolCallEvent(
      {
        callId: 'ct-1',
        name: 'call_thinker_agent',
        arguments: {
          task: 'Run unit tests in voice module',
          role: 'QA Runner',
          provider: 'claude',
          oddMode: true,
        },
      },
      ctx
    );
    expect(subRes.ok).toBe(true);
    expect(JSON.parse(subRes.outputJson)).toMatchObject({
      ok: true,
      status: 'dispatched',
      reply: 'Subagente despachado.',
    });
    expect(execSpy).toHaveBeenNthCalledWith(
      1,
      {
        strategy: 'llm',
        actions: [
          expect.objectContaining({
            type: 'spawn_subagent',
            via: 'thread',
            task: 'Run unit tests in voice module',
            role: 'QA Runner',
            provider: 'claude',
            oddMode: true,
          }),
        ],
      },
      ctx,
      expect.any(String)
    );

    // 1b. call_thinker_agent -> thread
    await bridge.handleToolCallEvent(
      {
        callId: 'ct-2',
        name: 'call_thinker_agent',
        arguments: {
          task: 'Audit CSS tokens',
          targetKind: 'thread',
          provider: 'codex',
        },
      },
      ctx
    );
    expect(execSpy).toHaveBeenNthCalledWith(
      2,
      {
        strategy: 'llm',
        actions: [
          expect.objectContaining({
            type: 'launch_thread',
            body: 'Audit CSS tokens',
            provider: 'codex',
          }),
        ],
      },
      ctx,
      expect.any(String)
    );

    // 1c. call_thinker_agent -> agent
    await bridge.handleToolCallEvent(
      {
        callId: 'ct-3',
        name: 'call_thinker_agent',
        arguments: {
          task: 'Prepare release notes',
          targetKind: 'agent',
          role: 'Release Bot',
        },
      },
      ctx
    );
    expect(execSpy).toHaveBeenNthCalledWith(
      3,
      {
        strategy: 'llm',
        actions: [
          expect.objectContaining({
            type: 'launch_agent',
            body: 'Prepare release notes',
            agentQuery: 'Release Bot',
          }),
        ],
      },
      ctx,
      expect.any(String)
    );

    // 1d. call_thinker_agent -> empty task fails cleanly without calling executePlan
    const emptyTaskRes = await bridge.handleToolCallEvent(
      {
        callId: 'ct-empty',
        name: 'call_thinker_agent',
        arguments: { task: '   ' },
      },
      ctx
    );
    expect(emptyTaskRes.ok).toBe(false);
    expect(JSON.parse(emptyTaskRes.outputJson).error).toMatch(/non-empty task/i);
    expect(execSpy).toHaveBeenCalledTimes(3);

    // 2. cancel_thinker_agent (named target & omitted default target = 1)
    const cancelRes = await bridge.handleToolCallEvent(
      {
        callId: 'cancel-1',
        name: 'cancel_thinker_agent',
        arguments: { target: 'QA Runner' },
      },
      ctx
    );
    expect(cancelRes.ok).toBe(true);
    expect(execSpy).toHaveBeenNthCalledWith(
      4,
      {
        strategy: 'llm',
        actions: [
          {
            type: 'control_subagent',
            operation: 'cancel',
            target: 'QA Runner',
          },
        ],
      },
      ctx,
      expect.any(String)
    );

    await bridge.handleToolCallEvent(
      {
        callId: 'cancel-2',
        name: 'cancel_thinker_agent',
        arguments: {},
      },
      ctx
    );
    expect(execSpy).toHaveBeenNthCalledWith(
      5,
      {
        strategy: 'llm',
        actions: [
          {
            type: 'control_subagent',
            operation: 'cancel',
            target: 1,
          },
        ],
      },
      ctx,
      expect.any(String)
    );

    // 3. set_progress_updates
    const progressOff = await bridge.handleToolCallEvent(
      {
        callId: 'prog-1',
        name: 'set_progress_updates',
        arguments: { enabled: false },
      },
      ctx
    );
    expect(progressOff.ok).toBe(true);
    expect(JSON.parse(progressOff.outputJson)).toEqual({ ok: true, enabled: false });
    expect(voiceSessionStore.getSnapshot().progressUpdatesEnabled).toBe(false);

    const progressOn = await bridge.handleToolCallEvent(
      {
        callId: 'prog-2',
        name: 'set_progress_updates',
        arguments: { enabled: true },
      },
      ctx
    );
    expect(progressOn.ok).toBe(true);
    expect(voiceSessionStore.getSnapshot().progressUpdatesEnabled).toBe(true);

    // 4a. hang_up with handler
    const hangRes = await bridge.handleToolCallEvent(
      {
        callId: 'hang-1',
        name: 'hang_up',
        arguments: { reason: 'user_said_goodbye' },
      },
      ctx
    );
    expect(hangRes.ok).toBe(true);
    expect(JSON.parse(hangRes.outputJson)).toMatchObject({ ok: true, hangingUp: true });
    expect(onHangUp).toHaveBeenCalledWith('user_said_goodbye');

    // 4b. hang_up without handler stops active voiceSessionStore session
    voiceSessionStore.startSession('thr-9', 'thread');
    expect(voiceSessionStore.getSnapshot().phase).toBe('active');
    const bareBridge = new RealtimeVoiceBridge();
    const hangDefaultRes = await bareBridge.handleToolCallEvent(
      { callId: 'hang-2', name: 'hang_up', arguments: {} },
      ctx
    );
    expect(hangDefaultRes.ok).toBe(true);
    expect(voiceSessionStore.getSnapshot().phase).toBe('inactive');
  });

  it('accumulates incremental user deltas in VoiceSessionStore and forwards explicit delta flags from subscribeEvents', async () => {
    voiceSessionStore.startSession('thr-delta-1', 'thread');

    const acc1 = voiceSessionStore.upsertLiveTeleprompterUser('Hola ', true, { seq: 11, append: true });
    const acc2 = voiceSessionStore.upsertLiveTeleprompterUser('mundo', true, { seq: 11, append: true });
    expect(acc1).toBe('Hola');
    expect(acc2).toBe('Hola mundo');
    const linesAfterDelta = voiceSessionStore.getSnapshot().liveTeleprompterLines ?? [];
    expect(linesAfterDelta[linesAfterDelta.length - 1]?.text).toBe('Hola mundo');

    // Non-append cumulative snapshot replaces the same seq cleanly
    const replaced = voiceSessionStore.upsertLiveTeleprompterUser('Hola mundo final', false, {
      seq: 11,
      append: false,
    });
    expect(replaced).toBe('Hola mundo final');
    const linesAfterReplace = voiceSessionStore.getSnapshot().liveTeleprompterLines ?? [];
    expect(linesAfterReplace[linesAfterReplace.length - 1]).toMatchObject({
      seq: 11,
      text: 'Hola mundo final',
      interim: false,
    });

    const onUserSpeech = vi.fn();
    const bridge = new RealtimeVoiceBridge({ onUserSpeech });
    await bridge.subscribeEvents(() => ({ workspaceId: 'ws-1', mode: 'thread' }));

    emitNativeEvent('voice:realtime-user-speech', { text: 'Abre ', interim: true, delta: true });
    emitNativeEvent('voice:realtime-user-speech', {
      text: 'Abre el panel',
      interim: true,
      delta: false,
    });

    expect(onUserSpeech).toHaveBeenNthCalledWith(1, { text: 'Abre ', interim: true, delta: true });
    expect(onUserSpeech).toHaveBeenNthCalledWith(2, {
      text: 'Abre el panel',
      interim: true,
      delta: false,
    });

    await bridge.disconnect();
  });

  it('manages VoiceSessionStore transport, speaker level, teleprompter karaoke spans, barge-in freeze, and inactivity notice lifecycle', () => {
    voiceSessionStore.setVoiceError({
      message: 'Permiso de micrófono denegado',
      at: 1000,
      retryable: true,
      openPrivacySettings: true,
    });
    voiceSessionStore.setInactivityNotice('Sesión pausada por inactividad para cuidar tu cuota');

    // startSession stamps startedAt and clears stale error / inactivity notice / lines
    voiceSessionStore.startSession('thr-voice', 'thread');
    const started = voiceSessionStore.getSnapshot();
    expect(started.phase).toBe('active');
    expect(typeof started.startedAt).toBe('number');
    expect(started.voiceError).toBeNull();
    expect(started.inactivityNotice).toBeNull();
    expect(started.liveTeleprompterLines).toEqual([]);
    expect(started.progressUpdatesEnabled).toBe(true);
    expect(started.speakerAudioLevel).toBe(0);

    // setActiveTransport & setSpeakerAudioLevel
    voiceSessionStore.setActiveTransport('realtime', 'gemini_live');
    voiceSessionStore.setSpeakerAudioLevel(1.4);
    expect(voiceSessionStore.getSnapshot().activeTransport).toBe('realtime');
    expect(voiceSessionStore.getSnapshot().activeRealtimeProvider).toBe('gemini_live');
    expect(voiceSessionStore.getSnapshot().speakerAudioLevel).toBe(1);

    voiceSessionStore.setSpeakerAudioLevel(-0.5);
    expect(voiceSessionStore.getSnapshot().speakerAudioLevel).toBe(0);

    voiceSessionStore.setActiveTransport('cascaded');
    expect(voiceSessionStore.getSnapshot().activeTransport).toBe('cascaded');
    expect(voiceSessionStore.getSnapshot().activeRealtimeProvider).toBeUndefined();

    // upsertLiveTeleprompterUser: monotonic seq, updates matching seq or active interim, preserves non-empty text
    voiceSessionStore.upsertLiveTeleprompterUser('  hola  ', true);
    voiceSessionStore.upsertLiveTeleprompterUser('hola argos', true);
    voiceSessionStore.upsertLiveTeleprompterUser('   ', false);
    let lines = voiceSessionStore.getSnapshot().liveTeleprompterLines || [];
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      kind: 'user',
      text: 'hola argos',
      interim: false,
    });

    voiceSessionStore.upsertLiveTeleprompterUser('revisar archivo', true, 10);
    voiceSessionStore.upsertLiveTeleprompterUser('revisar archivo auth', false, 10);
    lines = voiceSessionStore.getSnapshot().liveTeleprompterLines || [];
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatchObject({
      seq: 10,
      kind: 'user',
      text: 'revisar archivo auth',
      interim: false,
    });

    // appendLiveTeleprompterVoice + replace + recordLiveVoiceAudioSpan + freezeLiveVoiceSpokenChars
    voiceSessionStore.appendLiveTeleprompterVoice('Borrador temporal');
    voiceSessionStore.appendLiveTeleprompterVoice('Primera parte', { replace: true });
    voiceSessionStore.appendLiveTeleprompterVoice(' segunda parte completa', {
      talkerDuration: 4,
    });
    voiceSessionStore.recordLiveVoiceAudioSpan(10, 12, 1);

    lines = voiceSessionStore.getSnapshot().liveTeleprompterLines || [];
    const voiceLine = lines[2];
    expect(voiceLine.kind).toBe('voice');
    expect(voiceLine.text).toBe('Primera parte segunda parte completa');
    expect(voiceLine.utteranceStart).toBe(10);
    expect(voiceLine.utteranceEnd).toBe(12);
    expect(voiceLine.audioSpans).toEqual([{ startAt: 10, endAt: 12, talkerDur: 2 }]);

    // Freeze at half of talkerDuration (12s -> 2/4 = 0.5 of 36 chars = 18 chars)
    voiceSessionStore.freezeLiveVoiceSpokenChars(12);
    lines = voiceSessionStore.getSnapshot().liveTeleprompterLines || [];
    expect(lines[2].spokenChars).toBe(Math.round(0.5 * voiceLine.text.length));

    // Late audio span must not mutate frozen voice line
    voiceSessionStore.recordLiveVoiceAudioSpan(12, 14, 1);
    lines = voiceSessionStore.getSnapshot().liveTeleprompterLines || [];
    expect(lines[2].audioSpans).toEqual([{ startAt: 10, endAt: 12, talkerDur: 2 }]);

    // Inactivity notice set before stopSession survives stopSession for UI banner visibility
    voiceSessionStore.setInactivityNotice('Sesión pausada por inactividad para cuidar tu cuota');
    voiceSessionStore.stopSession();
    const stopped = voiceSessionStore.getSnapshot();
    expect(stopped.phase).toBe('inactive');
    expect(stopped.startedAt).toBeUndefined();
    expect(stopped.activeTransport).toBeUndefined();
    expect(stopped.activeRealtimeProvider).toBeUndefined();
    expect(stopped.speakerAudioLevel).toBe(0);
    expect(stopped.liveTeleprompterLines).toEqual([]);
    expect(stopped.progressUpdatesEnabled).toBe(true);
    expect(stopped.inactivityNotice).toBe('Sesión pausada por inactividad para cuidar tu cuota');

    // Explicit clear works cleanly
    voiceSessionStore.setInactivityNotice(null);
    expect(voiceSessionStore.getSnapshot().inactivityNotice).toBeNull();
  });

  it('S4: exposes live radar/search tools, hydrates async TurnContext on tool calls, and sends user/proactive text via voice_realtime_send_text', async () => {
    vi.mocked(ipc.invokeFlatCommand).mockResolvedValueOnce({
      ok: true,
      connected: true,
      provider: 'xai',
      inputSampleRate: 24000,
      endpoint: 'wss://api.x.ai/v1/realtime',
    });

    const bridge = new RealtimeVoiceBridge();
    const conn = await bridge.connect({ provider: 'xai', apiKey: 'xai-test' });
    expect(conn.activeTransport).toBe('realtime');

    const connectPayload = vi.mocked(ipc.invokeFlatCommand).mock.calls[0][1] as Record<string, any>;
    const toolNames = (connectPayload.tools as Array<{ name: string }>).map((t) => t.name);
    expect(toolNames).toContain('peek_work_status');
    expect(toolNames).toContain('search_threads');
    expect(toolNames).toContain('control_subagent');
    expect(toolNames).toContain('navigate_view');

    const execSpy = vi.spyOn(executor, 'executePlan').mockResolvedValueOnce({
      overallSuccess: true,
      reply: 'Nova sigue trabajando en permisos.',
      receipts: [
        {
          actionIdx: 0,
          type: 'peek_work_status',
          ok: true,
          summaryEs: 'Nova sigue trabajando en permisos.',
        },
      ],
    });

    await bridge.subscribeEvents(async () => ({
      workspaceId: 'ws-kite',
      mode: 'thread',
      autonomousAgents: [
        { id: 'ag-1', name: 'Nova', engine: 'claude', status: 'running' },
      ],
      activeThreads: [
        { id: 'th-1', title: 'Auth', provider: 'claude', status: 'running', updatedAtUnixMs: 1000 },
      ],
    }));

    emitNativeEvent('voice:realtime-tool-call', {
      call_id: 'call-radar-1',
      name: 'peek_work_status',
      arguments: JSON.stringify({ scope: 'agents', includeReplies: true }),
    });

    await vi.waitFor(() => {
      expect(execSpy).toHaveBeenCalledTimes(1);
    });
    const passedContext = execSpy.mock.calls[0][1];
    expect(passedContext?.workspaceId).toBe('ws-kite');
    expect(passedContext?.autonomousAgents?.[0]?.name).toBe('Nova');
    expect(passedContext?.activeThreads?.[0]?.title).toBe('Auth');

    vi.mocked(ipc.invokeFlatCommand).mockResolvedValueOnce({ ok: true, sentEvents: 2 });
    const sentUser = await bridge.sendUserText('¿Cómo va Nova?');
    expect(sentUser).toBe(true);
    expect(ipc.invokeFlatCommand).toHaveBeenCalledWith('voice_realtime_send_text', {
      text: '¿Cómo va Nova?',
      role: 'user',
      respond: true,
    });

    vi.mocked(ipc.invokeFlatCommand).mockResolvedValueOnce({ ok: true, sentEvents: 2 });
    const sentProactive = await bridge.sendProactiveUpdate('Orion terminó su auditoría.');
    expect(sentProactive).toBe(true);
    const flatCalls = vi.mocked(ipc.invokeFlatCommand).mock.calls;
    const lastCall = flatCalls[flatCalls.length - 1];
    expect(lastCall?.[0]).toBe('voice_realtime_send_text');
    expect((lastCall?.[1] as any).text).toContain('Orion terminó su auditoría.');
  });

  it('T2/S2: connects with provider elevenlabs + elevenlabsRealtimeModel and tracks activeRealtimeProvider in VoiceSessionStore', async () => {
    vi.mocked(ipc.invokeFlatCommand).mockResolvedValueOnce({
      ok: true,
      connected: true,
      provider: 'elevenlabs',
      inputSampleRate: 24000,
      endpoint: 'wss://api.elevenlabs.io/v1/convai/realtime?model=eleven_realtime_v1_mini',
    });

    const bridge = new RealtimeVoiceBridge();
    const conn = await bridge.connect({
      provider: 'elevenlabs',
      apiKey: 'xi-elevenlabs-rt-test',
      endpoint: 'wss://api.elevenlabs.io/v1/convai/realtime?model=eleven_realtime_v1_mini',
      voice: '21m00Tcm4TlvDq8ikWAM',
      model: 'eleven_realtime_v1_mini',
    });

    expect(conn).toEqual({
      activeTransport: 'realtime',
      provider: 'elevenlabs',
      inputSampleRate: 24000,
      endpoint: 'wss://api.elevenlabs.io/v1/convai/realtime?model=eleven_realtime_v1_mini',
    });

    const connectCall = vi.mocked(ipc.invokeFlatCommand).mock.calls[0];
    expect(connectCall[0]).toBe('voice_realtime_connect');
    expect(connectCall[1]).toMatchObject({
      provider: 'elevenlabs',
      apiKey: 'xi-elevenlabs-rt-test',
      voice: '21m00Tcm4TlvDq8ikWAM',
      model: 'eleven_realtime_v1_mini',
    });

    voiceSessionStore.startSession('thr-el-bridge', 'thread');
    voiceSessionStore.setActiveTransport('realtime', 'elevenlabs');
    expect(voiceSessionStore.getSnapshot().activeTransport).toBe('realtime');
    expect(voiceSessionStore.getSnapshot().activeRealtimeProvider).toBe('elevenlabs');
  });

  it('T17: buffers early Realtime audioSpans arriving before the first transcript delta and flushes them onto the voice line', () => {
    voiceSessionStore.startSession('thr-early-span', 'thread');
    voiceSessionStore.upsertLiveTeleprompterUser('Hola', false);

    // Audio chunks arrive before any assistant transcript delta exists
    voiceSessionStore.recordLiveVoiceAudioSpan(2.0, 2.5, 1.0);
    voiceSessionStore.recordLiveVoiceAudioSpan(2.5, 3.0, 1.0);

    voiceSessionStore.appendLiveTeleprompterVoice('Hola, ', { talkerDuration: 2.0 });
    const lines = voiceSessionStore.getSnapshot().liveTeleprompterLines ?? [];
    const voiceLine = lines.find((l) => l.kind === 'voice');
    expect(voiceLine).toBeDefined();
    expect(voiceLine?.utteranceStart).toBeCloseTo(2.0, 4);
    expect(voiceLine?.utteranceEnd).toBeCloseTo(3.0, 4);
    expect(voiceLine?.audioSpans).toEqual([{ startAt: 2.0, endAt: 3.0, talkerDur: 1.0 }]);
  });

  it('T17: preserves active Realtime audioSpans on replace without resetTiming, ignores late spans on frozen lines, and populates audioSegments', () => {
    voiceSessionStore.startSession('thr-rt-preserve', 'thread');
    voiceSessionStore.upsertLiveTeleprompterUser('Hola', false);

    // Realtime delta + audio chunks arrive
    voiceSessionStore.appendLiveTeleprompterVoice('Hola, ', { talkerDuration: 1.2 });
    voiceSessionStore.recordLiveVoiceAudioSpan(5.0, 7.5, 1.0);

    // response.audio_transcript.done sends full text with replace:true (no resetTiming)
    voiceSessionStore.appendLiveTeleprompterVoice('Hola, todo listo por acá.', {
      replace: true,
    });
    voiceSessionStore.appendLiveTeleprompterVoice('', { talkerDuration: null });

    const linesAfterDone = voiceSessionStore.getSnapshot().liveTeleprompterLines ?? [];
    const activeVoice = linesAfterDone.find((l) => l.kind === 'voice');
    expect(activeVoice?.text).toBe('Hola, todo listo por acá.');
    expect(activeVoice?.audioSpans).toEqual([{ startAt: 5.0, endAt: 7.5, talkerDur: 2.5 }]);
    expect(activeVoice?.utteranceStart).toBe(5.0);
    expect(activeVoice?.utteranceEnd).toBe(7.5);
    expect(activeVoice?.talkerDuration).toBeUndefined();

    // Barge-in freezes line; trailing audio span for this frozen turn must NOT poison next turn
    voiceSessionStore.freezeLiveVoiceSpokenChars(6.0);
    voiceSessionStore.recordLiveVoiceAudioSpan(7.5, 9.0, 1.0);
    const frozenBeforeDrain = (voiceSessionStore.getSnapshot().liveTeleprompterLines ?? []).slice(-1)[0]
      ?.spokenChars;
    voiceSessionStore.completeLiveTeleprompterVoice();
    expect(
      (voiceSessionStore.getSnapshot().liveTeleprompterLines ?? []).slice(-1)[0]?.spokenChars
    ).toBe(frozenBeforeDrain);

    // Next turn with resetTiming:true starts clean without inheriting prior spans
    voiceSessionStore.appendLiveTeleprompterVoice('Primera oración.', {
      replace: true,
      resetTiming: true,
    });
    voiceSessionStore.setCascadedAudioSpan(0, 1.8, 1.8, {
      charStart: 0,
      charEnd: 'Primera oración.'.length,
    });
    voiceSessionStore.appendLiveTeleprompterVoice(' Segunda.', { replace: false });
    voiceSessionStore.setCascadedAudioSpan(1.8, 3.1, 1.3, {
      append: true,
      charStart: 'Primera oración. '.length,
      charEnd: 'Primera oración. Segunda.'.length,
    });

    const latestVoice = (voiceSessionStore.getSnapshot().liveTeleprompterLines ?? []).slice(-1)[0];
    expect(latestVoice?.audioSpans).toHaveLength(2);
    expect(latestVoice?.audioSegments).toEqual([
      { charStart: 0, charEnd: 'Primera oración.'.length, startAt: 0, endAt: 1.8 },
      {
        charStart: 'Primera oración. '.length,
        charEnd: 'Primera oración. Segunda.'.length,
        startAt: 1.8,
        endAt: 3.1,
      },
    ]);
  });

  it('T18: notifies subscribeAudioLevels without triggering full VoiceSessionStore React subscriber re-renders', () => {
    voiceSessionStore.startSession('thr-audio-channel', 'thread');
    const storeSub = vi.fn();
    const audioSub = vi.fn();
    const unsubStore = voiceSessionStore.subscribe(storeSub);
    const unsubAudio = voiceSessionStore.subscribeAudioLevels(audioSub);

    try {
      storeSub.mockClear();
      audioSub.mockClear();

      voiceSessionStore.setLiveAudioLevel(0.45);
      voiceSessionStore.setSpeakerAudioLevel(0.6);

      expect(storeSub).not.toHaveBeenCalled();
      expect(audioSub).toHaveBeenCalledTimes(2);
      expect(voiceSessionStore.getAudioLevels()).toEqual({ mic: 0.45, speaker: 0.6 });
      expect(voiceSessionStore.getSnapshot().liveAudioLevel).toBe(0.45);
      expect(voiceSessionStore.getSnapshot().speakerAudioLevel).toBe(0.6);
    } finally {
      unsubStore();
      unsubAudio();
    }
  });

  it('exposes resolve_proactive_item with flat Gemini Live compatible schema and never exposes accept_campaign_slice', async () => {
    vi.mocked(ipc.invokeFlatCommand).mockResolvedValueOnce({
      ok: true,
      connected: true,
      provider: 'gemini_live',
      inputSampleRate: 16000,
    });

    const bridge = new RealtimeVoiceBridge();
    await bridge.connect({ provider: 'gemini_live', apiKey: 'AIza-test' });

    const connectCall = vi.mocked(ipc.invokeFlatCommand).mock.calls[0];
    const tools = (connectCall?.[1] as any)?.tools as Array<{
      name: string;
      parameters?: { properties?: Record<string, { type?: unknown }> };
    }>;

    const resolveTool = tools.find((t) => t.name === 'resolve_proactive_item');
    expect(resolveTool).toBeDefined();
    expect(tools.find((t) => t.name === 'accept_campaign_slice')).toBeUndefined();

    const propValues = Object.values(resolveTool?.parameters?.properties || {});
    expect(propValues.length).toBeGreaterThan(0);
    for (const prop of propValues) {
      expect(Array.isArray(prop.type)).toBe(false);
      expect(['string', 'boolean']).toContain(prop.type);
    }
  });

  it('forwards executed subagent receipts through onToolExecuted for Realtime voice timeline projection (S5)', async () => {
    const onToolExecuted = vi.fn();
    const spawnReceipt = {
      actionIdx: 0,
      type: 'spawn_subagent',
      ok: true,
      summaryEs: 'Subagente «Explorer» iniciado.',
      data: { via: 'thread', role: 'Explorer', provider: 'antigravity', threadId: 'rt-child-99', task: 'Revisar auth' },
    };
    vi.spyOn(executor, 'executePlan').mockResolvedValueOnce({
      overallSuccess: true,
      reply: 'Subagente Explorer lanzado.',
      receipts: [spawnReceipt],
    });

    const bridge = new RealtimeVoiceBridge({ onToolExecuted });
    await bridge.handleToolCallEvent(
      {
        callId: 'rt-call-99',
        name: 'call_thinker_agent',
        arguments: { task: 'Revisar auth', targetKind: 'subagent', role: 'Explorer' },
      },
      { workspaceId: 'ws-1', boundThreadId: 'voice-parent-rt' }
    );

    expect(onToolExecuted).toHaveBeenCalledTimes(1);
    expect(onToolExecuted).toHaveBeenCalledWith({
      toolName: 'call_thinker_agent',
      callId: 'rt-call-99',
      ok: true,
      receipts: [spawnReceipt],
    });
  });

  it('S4: exposes inspect_thread in REALTIME_TOOL_NAMES and propagates mode & tier on call_thinker_agent', async () => {
    vi.mocked(ipc.invokeFlatCommand).mockResolvedValueOnce({
      ok: true,
      connected: true,
      provider: 'gemini_live',
      inputSampleRate: 16000,
    });

    const bridge = new RealtimeVoiceBridge();
    await bridge.connect({ provider: 'gemini_live', apiKey: 'AIza-test' });

    const connectCall = vi.mocked(ipc.invokeFlatCommand).mock.calls[0];
    const tools = (connectCall?.[1] as any)?.tools as Array<{
      name: string;
      parameters?: { properties?: Record<string, any> };
    }>;
    expect(tools.find((t) => t.name === 'inspect_thread')).toBeDefined();
    const thinkerTool = tools.find((t) => t.name === 'call_thinker_agent');
    expect(thinkerTool?.parameters?.properties?.mode?.enum).toEqual(['explore', 'execute', 'odd']);
    expect(thinkerTool?.parameters?.properties?.tier?.enum).toEqual(['worker', 'orchestrator']);

    const execSpy = vi.spyOn(executor, 'executePlan').mockResolvedValue({
      overallSuccess: true,
      reply: 'Despachado.',
      receipts: [],
    });

    await bridge.handleToolCallEvent(
      {
        callId: 'thinker-odd-1',
        name: 'call_thinker_agent',
        arguments: { task: 'Planificar ODD', mode: 'odd', tier: 'orchestrator' },
      },
      { workspaceId: 'ws-1' }
    );
    expect(execSpy).toHaveBeenLastCalledWith(
      {
        strategy: 'llm',
        actions: [
          {
            type: 'launch_thread',
            body: 'Planificar ODD',
            tier: 'orchestrator',
            oddMode: true,
          },
        ],
      },
      { workspaceId: 'ws-1' },
      expect.any(String)
    );

    await bridge.handleToolCallEvent(
      {
        callId: 'thinker-exp-1',
        name: 'call_thinker_agent',
        arguments: { task: 'Explorar archivos', mode: 'explore', tier: 'worker' },
      },
      { workspaceId: 'ws-1' }
    );
    expect(execSpy).toHaveBeenLastCalledWith(
      {
        strategy: 'llm',
        actions: [
          {
            type: 'spawn_subagent',
            via: 'thread',
            task: 'Explorar archivos',
            mode: 'explore',
            tier: 'worker',
          },
        ],
      },
      { workspaceId: 'ws-1' },
      expect.any(String)
    );
  });

  it('S5: keeps Argos Realtime tool payload <= 19 tools with Director primitives, supports thread_local tier, and strips Director tools for Bound Agents', () => {
    const argosTools = buildRealtimeToolsPayload({ isBoundAgent: false });
    expect(argosTools.length).toBeLessThanOrEqual(19);
    const argosNames = argosTools.map((t) => t.name);
    expect(argosNames).toContain('control_dock');
    expect(argosNames).toContain('control_thread_layout');
    expect(argosNames).toContain('open_browser');
    expect(argosNames).toContain('navigate_view');
    expect(argosNames).toContain('inspect_capability');
    expect(argosNames).toContain('run_capability');
    expect(argosNames).toContain('steer_thinker_agent');

    const threadLocalTools = buildRealtimeToolsPayload({ authorityTier: 'thread_local' });
    const threadLocalNames = threadLocalTools.map((t) => t.name);
    expect(threadLocalNames).toContain('open_browser');
    expect(threadLocalNames).toContain('control_dock');
    expect(threadLocalNames).not.toContain('navigate_view');
    expect(threadLocalNames).not.toContain('control_thread_layout');
    expect(threadLocalNames).not.toContain('launch_thread');
    expect(threadLocalNames).not.toContain('search_threads');

    const boundAgentTools = buildRealtimeToolsPayload({ isBoundAgent: true });
    const boundNames = boundAgentTools.map((t) => t.name);
    for (const forbidden of [
      'control_dock',
      'control_thread_layout',
      'open_browser',
      'navigate_view',
      'inspect_capability',
      'run_capability',
    ]) {
      expect(boundNames).not.toContain(forbidden);
    }
    expect(boundNames).toContain('peek_work_status');
    expect(boundNames).toContain('manage_tasks');
  });

  it('S4: deduplicates recently applied idempotent UI tool calls while NEVER deduplicating non-idempotent toggles', async () => {
    const execSpy = vi.spyOn(executor, 'executePlan').mockResolvedValue({
      receipts: [{ actionIdx: 0, type: 'control_dock', ok: true, summaryEs: 'ok' }],
      reply: 'ok',
      overallSuccess: true,
    });

    const bridge = new RealtimeVoiceBridge();
    await bridge.connect({ provider: 'xai' });

    // Record idempotent navigate_view -> duplicate cloud tool call returns alreadyApplied without executePlan
    const recordedNav = bridge.recordLocalIdempotentAction('navigate_view', { view: 'agents' });
    expect(recordedNav).toBe(true);

    const dupRes = await bridge.handleToolCallEvent(
      { callId: 'call-dup-1', name: 'navigate_view', arguments: { view: 'agents' } },
      { workspaceId: 'ws-1' }
    );
    expect(dupRes.ok).toBe(true);
    expect(JSON.parse(dupRes.outputJson)).toMatchObject({ ok: true, alreadyApplied: true });
    expect(execSpy).not.toHaveBeenCalled();

    // Non-idempotent toggle_dock without explicit `visible` MUST NOT be recorded or deduplicated
    const recordedToggle = bridge.recordLocalIdempotentAction('control_dock', {
      operation: 'toggle_dock',
      region: 'left-sidebar',
    });
    expect(recordedToggle).toBe(false);

    const toggleRes = await bridge.handleToolCallEvent(
      {
        callId: 'call-toggle-1',
        name: 'control_dock',
        arguments: { operation: 'toggle_dock', region: 'left-sidebar' },
      },
      { workspaceId: 'ws-1' }
    );
    expect(toggleRes.ok).toBe(true);
    expect(execSpy).toHaveBeenCalledTimes(1);
  });

  it('S3: RealtimeVoiceBridge auto-inspects an uninspected existing thread before launch_thread and allows immediate follow-up dispatch once inspected', async () => {
    const inspectReceipt = {
      actionIdx: 0,
      type: 'inspect_thread',
      ok: true,
      summaryEs: 'El hilo "Auth Refactor" está en estado idle.',
      data: {
        threadId: 'thr-existing-42',
        title: 'Auth Refactor',
        status: 'idle',
        provider: 'claude',
        recentTurns: [
          { role: 'user', text: '¿Cómo migramos?' },
          { role: 'assistant', text: 'Recomiendo mantener compatibilidad dual durante 2 releases.' },
        ],
      },
    };
    const launchReceipt = {
      actionIdx: 0,
      type: 'launch_thread',
      ok: true,
      summaryEs: 'Mensaje enviado al hilo.',
      data: { threadId: 'thr-existing-42' },
    };

    const execSpy = vi
      .spyOn(executor, 'executePlan')
      .mockResolvedValueOnce({
        overallSuccess: true,
        reply: inspectReceipt.summaryEs,
        receipts: [inspectReceipt],
      })
      .mockResolvedValueOnce({
        overallSuccess: true,
        reply: launchReceipt.summaryEs,
        receipts: [launchReceipt],
      });

    const bridge = new RealtimeVoiceBridge();
    const first = await bridge.handleToolCallEvent(
      {
        callId: 'lt-pre-1',
        name: 'launch_thread',
        arguments: {
          threadId: 'thr-existing-42',
          body: 'Sigue con la migración',
        },
      },
      { workspaceId: 'ws-kite' }
    );

    expect(first.ok).toBe(true);
    const firstParsed = JSON.parse(first.outputJson);
    expect(firstParsed.status).toBe('pre_inspected_before_send');
    expect(firstParsed.dispatched).toBe(false);
    expect(firstParsed.preInspected).toBe(true);
    expect(execSpy).toHaveBeenNthCalledWith(
      1,
      {
        strategy: 'llm',
        actions: [
          expect.objectContaining({
            type: 'inspect_thread',
            threadId: 'thr-existing-42',
            maxTurns: 6,
          }),
        ],
      },
      { workspaceId: 'ws-kite' },
      expect.any(String)
    );

    const second = await bridge.handleToolCallEvent(
      {
        callId: 'lt-pre-2',
        name: 'launch_thread',
        arguments: {
          threadId: 'thr-existing-42',
          body: 'Aplica la recomendación de compatibilidad dual durante 2 releases.',
        },
      },
      { workspaceId: 'ws-kite' }
    );

    expect(second.ok).toBe(true);
    expect(execSpy).toHaveBeenNthCalledWith(
      2,
      {
        strategy: 'llm',
        actions: [
          expect.objectContaining({
            type: 'launch_thread',
            threadId: 'thr-existing-42',
          }),
        ],
      },
      { workspaceId: 'ws-kite' },
      expect.any(String)
    );
  });

  it('S3: RealtimeVoiceBridge dispatches immediately when existing thread is already in context.inspectedThreads', async () => {
    const launchReceipt = {
      actionIdx: 0,
      type: 'launch_thread',
      ok: true,
      summaryEs: 'Mensaje enviado al hilo.',
      data: { threadId: 'thr-pre-9' },
    };
    const execSpy = vi.spyOn(executor, 'executePlan').mockResolvedValueOnce({
      overallSuccess: true,
      reply: launchReceipt.summaryEs,
      receipts: [launchReceipt],
    });

    const bridge = new RealtimeVoiceBridge();
    const res = await bridge.handleToolCallEvent(
      {
        callId: 'lt-pre-already',
        name: 'launch_thread',
        arguments: { threadId: 'thr-pre-9', body: 'Aplica opción 1.' },
      },
      {
        workspaceId: 'ws-kite',
        inspectedThreads: {
          'thr-pre-9': {
            threadId: 'thr-pre-9',
            title: 'Pre Inspected',
            status: 'idle',
            needsYou: false,
            recentTurns: [{ role: 'assistant', text: 'Opción 1: usar debounce.' }],
            source: 'stage',
            inspectedAt: Date.now(),
          },
        },
      }
    );

    expect(res.ok).toBe(true);
    expect(execSpy).toHaveBeenCalledTimes(1);
    expect(execSpy).toHaveBeenCalledWith(
      {
        strategy: 'llm',
        actions: [expect.objectContaining({ type: 'launch_thread', threadId: 'thr-pre-9' })],
      },
      expect.anything(),
      expect.any(String)
    );
  });

  it('sends on-demand visual frames via voice_realtime_send_image and forwards silent/inline-image tool results (S1, S4)', async () => {
    vi.mocked(ipc.invokeFlatCommand).mockResolvedValueOnce({
      ok: true,
      connected: true,
      provider: 'gemini_live',
      inputSampleRate: 16000,
    });

    const bridge = new RealtimeVoiceBridge();
    await bridge.connect({
      provider: 'gemini_live',
      apiKey: 'AIza-test',
      resumptionHandle: 'resume-init-1',
      mediaResolution: 'MEDIA_RESOLUTION_LOW',
    });

    expect(vi.mocked(ipc.invokeFlatCommand).mock.calls[0]?.[1]).toMatchObject({
      resumptionHandle: 'resume-init-1',
      mediaResolution: 'MEDIA_RESOLUTION_LOW',
    });

    vi.mocked(ipc.invokeFlatCommand).mockResolvedValueOnce({ ok: true });
    const sent = await bridge.sendVisualFrame('ZmFrZWpwZWc=', 'Browser active');
    expect(sent).toBe(true);
    expect(vi.mocked(ipc.invokeFlatCommand)).toHaveBeenCalledWith('voice_realtime_send_image', {
      imageJpegBase64: 'ZmFrZWpwZWc=',
      note: 'Browser active',
      mimeType: 'image/jpeg',
    });

    vi.spyOn(executor, 'executePlan').mockResolvedValueOnce({
      overallSuccess: true,
      reply: 'Listo.',
      receipts: [
        {
          actionIdx: 0,
          type: 'run_capability',
          ok: true,
          summaryEs: 'Capturé navegador.',
          data: {
            silentRealtimeAck: true,
            visualFrameJpegBase64: 'aW5saW5lLWpwZWc=',
          },
        },
      ],
    });
    vi.mocked(ipc.invokeFlatCommand).mockResolvedValueOnce({ ok: true });

    await bridge.handleToolCallEvent(
      {
        callId: 'cap-sight-1',
        name: 'run_capability',
        arguments: { pack: 'stage', operation: 'capture_visual_sight', params: {} },
      },
      { workspaceId: 'ws-kite' }
    );

    expect(vi.mocked(ipc.invokeFlatCommand)).toHaveBeenCalledWith(
      'voice_realtime_submit_tool_result',
      expect.objectContaining({
        callId: 'cap-sight-1',
        toolName: 'run_capability',
        silent: true,
        imageJpegBase64: 'aW5saW5lLWpwZWc=',
      })
    );
  });

  it('S3: defaults silenceDurationMs to 320, forwards asrHints, handles steer_thinker_agent, silent cancel_thinker_agent, and voice:realtime-health', async () => {
    const onHealth = vi.fn();
    const bridge = new RealtimeVoiceBridge({ onHealth });
    await bridge.connect({
      provider: 'gemini_live',
      apiKey: 'AIza-test',
      authorityTier: 'thread_local',
      asrHints: ['Argos', 'RightDock'],
    });

    expect(vi.mocked(ipc.invokeFlatCommand).mock.calls[0]?.[1]).toMatchObject({
      silenceDurationMs: 320,
      asrHints: ['Argos', 'RightDock'],
    });

    await bridge.subscribeEvents(() => ({ workspaceId: 'ws-kite' }));
    emitNativeEvent('voice:realtime-health', { status: 'healthy', rttMs: 42 });
    expect(onHealth).toHaveBeenCalledWith({ status: 'healthy', rttMs: 42 });

    // steer_thinker_agent -> active thread IPC dispatch_send
    vi.mocked(ipc.invokeCommand).mockResolvedValueOnce({ status: 'submitted' });
    const steerThreadRes = await bridge.handleToolCallEvent(
      {
        callId: 'steer-1',
        name: 'steer_thinker_agent',
        arguments: { threadId: 'thr-42', instruction: 'Prioriza los tests unitarios' },
      },
      { workspaceId: 'ws-kite' }
    );
    expect(steerThreadRes.ok).toBe(true);
    expect(ipc.invokeCommand).toHaveBeenCalledWith(
      'dispatch_send',
      expect.objectContaining({
        address: 'thread:thr-42',
        body: 'Prioriza los tests unitarios',
        caller: 'human',
      })
    );
    expect(JSON.parse(steerThreadRes.outputJson)).toMatchObject({
      ok: true,
      status: 'steered',
      threadId: 'thr-42',
    });

    // steer_thinker_agent fallback to control_subagent send
    const execSpy = vi.spyOn(executor, 'executePlan').mockResolvedValueOnce({
      overallSuccess: true,
      reply: 'Reorientado.',
      receipts: [{ actionIdx: 0, type: 'control_subagent', ok: true, summaryEs: 'ok' }],
    });
    const steerSubRes = await bridge.handleToolCallEvent(
      {
        callId: 'steer-2',
        name: 'steer_thinker_agent',
        arguments: { target: 'Explorer', instruction: 'Enfócate en voice/' },
      },
      { workspaceId: 'ws-kite' }
    );
    expect(steerSubRes.ok).toBe(true);
    expect(execSpy).toHaveBeenCalledWith(
      {
        strategy: 'llm',
        actions: [
          {
            type: 'control_subagent',
            operation: 'send',
            target: 'Explorer',
            message: 'Enfócate en voice/',
          },
        ],
      },
      { workspaceId: 'ws-kite' },
      expect.any(String)
    );

    // cancel_thinker_agent with silent:true suppresses spoken output
    execSpy.mockResolvedValueOnce({
      overallSuccess: true,
      reply: 'Cancelado.',
      receipts: [{ actionIdx: 0, type: 'control_subagent', ok: true, summaryEs: 'Cancelado.' }],
    });
    const cancelSilent = await bridge.handleToolCallEvent(
      {
        callId: 'cancel-silent-1',
        name: 'cancel_thinker_agent',
        arguments: { target: 'Explorer', silent: true },
      },
      { workspaceId: 'ws-kite' }
    );
    expect(cancelSilent.ok).toBe(true);
    expect(JSON.parse(cancelSilent.outputJson)).toMatchObject({
      ok: true,
      silent: true,
      spokenSummaryEs: '',
    });
    expect(ipc.invokeFlatCommand).toHaveBeenCalledWith(
      'voice_realtime_submit_tool_result',
      expect.objectContaining({
        callId: 'cancel-silent-1',
        silent: true,
      })
    );

    emitNativeEvent('voice:realtime-health', { status: 'error', detail: 'ws_read_error' });
    expect(onHealth).toHaveBeenCalledWith({ status: 'error', reason: 'ws_read_error' });

    // thread_local blocks cross-thread call_thinker_agent & steer_thinker_agent
    const localCtx = {
      workspaceId: 'ws-kite',
      boundThreadId: 'thr-local-1',
      directorMode: false,
      voiceAuthorityTier: 'thread_local' as const,
    };
    const blockedThinker = await bridge.handleToolCallEvent(
      { callId: 'blk-1', name: 'call_thinker_agent', arguments: { task: 'Abrir otro hilo', targetKind: 'thread' } },
      localCtx
    );
    expect(blockedThinker.ok).toBe(false);
    expect(JSON.parse(blockedThinker.outputJson).error).toBe('thread_scope_restricted');

    const blockedSteer = await bridge.handleToolCallEvent(
      { callId: 'blk-2', name: 'steer_thinker_agent', arguments: { threadId: 'thr-other-99', instruction: 'Cambiar plan' } },
      localCtx
    );
    expect(blockedSteer.ok).toBe(false);
    expect(JSON.parse(blockedSteer.outputJson).error).toBe('thread_scope_restricted');

    await bridge.disconnect();
  });
});
