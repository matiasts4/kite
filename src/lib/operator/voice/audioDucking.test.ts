import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as ipc from '../../ipc';
import {
  playZenCue,
  startAudioDucking,
  stopAudioDucking,
  acquireAudioDuckingHold,
  releaseAudioDuckingHold,
  releaseAllAudioDuckingHolds,
  isAudioDuckingActive,
  getActiveAudioDuckingHolds,
  _resetAudioContextForTesting,
} from './audioDucking';

describe('Audio Ducking & Zen Earcon Sound Cues', () => {
  let mockCreateBuffer: any;
  let mockCreateBufferSource: any;
  let mockDestination: any;

  beforeEach(() => {
    vi.useFakeTimers();
    _resetAudioContextForTesting();

    mockDestination = {};
    mockCreateBuffer = vi.fn().mockReturnValue({
      getChannelData: vi.fn().mockReturnValue(new Float32Array(9702)),
    });
    mockCreateBufferSource = vi.fn().mockReturnValue({
      buffer: null,
      connect: vi.fn(),
      start: vi.fn(),
    });

    (window as any).AudioContext = vi.fn().mockImplementation(() => ({
      sampleRate: 44100,
      state: 'running',
      destination: mockDestination,
      createBuffer: mockCreateBuffer,
      createBufferSource: mockCreateBufferSource,
      resume: vi.fn().mockResolvedValue(undefined),
    }));
  });

  afterEach(() => {
    _resetAudioContextForTesting();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('synthesizes Zen start chime (F4 + C5) without throwing', () => {
    expect(() => playZenCue(true)).not.toThrow();
    expect(mockCreateBuffer).toHaveBeenCalledWith(1, expect.any(Number), 44100);
    expect(mockCreateBufferSource).toHaveBeenCalled();
  });

  it('synthesizes Zen stop chime (G4 + D5) without throwing', () => {
    expect(() => playZenCue(false)).not.toThrow();
    expect(mockCreateBuffer).toHaveBeenCalledWith(1, expect.any(Number), 44100);
    expect(mockCreateBufferSource).toHaveBeenCalled();
  });

  it('triggers startAudioDucking and plays start chime', async () => {
    await startAudioDucking();
    expect(mockCreateBufferSource).toHaveBeenCalled();
  });

  it('triggers stopAudioDucking and schedules stop chime after 60ms delay', async () => {
    await startAudioDucking();
    mockCreateBufferSource.mockClear();

    await stopAudioDucking();
    // Before 60ms, stop cue should not have fired yet
    expect(mockCreateBufferSource).not.toHaveBeenCalled();

    // Advance 60ms
    vi.advanceTimersByTime(60);
    expect(mockCreateBufferSource).toHaveBeenCalled();
  });

  it('S5/T5: coordinates independent mic and agent_speaking holds across mute and muted-speech transitions', async () => {
    const tauriSpy = vi.spyOn(ipc, 'isTauriEnvironment').mockReturnValue(true);
    const duckSpy = vi.spyOn(ipc, 'operatorDuckAudio').mockResolvedValue(true);
    const restoreSpy = vi.spyOn(ipc, 'operatorRestoreAudio').mockResolvedValue(true);

    try {
      // 1. Voice mode listening starts -> mic hold ducks external apps
      await acquireAudioDuckingHold('mic', { ratio: 0.2, suppressCue: true });
      expect(isAudioDuckingActive()).toBe(true);
      expect(getActiveAudioDuckingHolds()).toEqual(['mic']);
      expect(duckSpy).toHaveBeenCalledWith(0.2, 'mic');

      // 2. User mutes mic while agent is silent -> restores external apps
      await releaseAudioDuckingHold('mic', { suppressCue: true });
      expect(isAudioDuckingActive()).toBe(false);
      expect(getActiveAudioDuckingHolds()).toEqual([]);
      expect(restoreSpy).toHaveBeenCalledWith('mic');

      duckSpy.mockClear();
      restoreSpy.mockClear();

      // 3. Mic stays muted, but Argos starts speaking -> re-ducks external apps without mic chime
      mockCreateBufferSource.mockClear();
      await acquireAudioDuckingHold('agent_speaking', { ratio: 0.2, suppressCue: true });
      expect(isAudioDuckingActive()).toBe(true);
      expect(getActiveAudioDuckingHolds()).toEqual(['agent_speaking']);
      expect(duckSpy).toHaveBeenCalledWith(0.2, 'agent_speaking');
      expect(mockCreateBufferSource).not.toHaveBeenCalled();

      // 4. Argos finishes speaking while mic is still muted -> restores external apps
      await releaseAudioDuckingHold('agent_speaking', { suppressCue: true });
      expect(isAudioDuckingActive()).toBe(false);
      expect(restoreSpy).toHaveBeenCalledWith('agent_speaking');

      // 5. Overlapping mic + agent_speaking: releasing mic keeps ducking active until agent finishes
      await acquireAudioDuckingHold('mic', { suppressCue: true });
      await acquireAudioDuckingHold('agent_speaking', { suppressCue: true });
      await releaseAudioDuckingHold('mic', { suppressCue: true });
      expect(isAudioDuckingActive()).toBe(true);
      expect(getActiveAudioDuckingHolds()).toEqual(['agent_speaking']);

      await releaseAllAudioDuckingHolds({ suppressCue: true });
      expect(isAudioDuckingActive()).toBe(false);
      expect(restoreSpy).toHaveBeenCalledWith('all');
    } finally {
      tauriSpy.mockRestore();
      duckSpy.mockRestore();
      restoreSpy.mockRestore();
    }
  });

  it('suppresses Web Audio cues under __KITE_TEST_SILENT_AUDIO__ while keeping hold IPC intact', async () => {
    const tauriSpy = vi.spyOn(ipc, 'isTauriEnvironment').mockReturnValue(true);
    const duckSpy = vi.spyOn(ipc, 'operatorDuckAudio').mockResolvedValue(true);
    const restoreSpy = vi.spyOn(ipc, 'operatorRestoreAudio').mockResolvedValue(true);
    (window as unknown as { __KITE_TEST_SILENT_AUDIO__?: boolean }).__KITE_TEST_SILENT_AUDIO__ = true;

    try {
      playZenCue(true);
      await startAudioDucking();
      expect(mockCreateBufferSource).not.toHaveBeenCalled();
      expect(duckSpy).toHaveBeenCalledWith(0.2, 'mic');
      expect(getActiveAudioDuckingHolds()).toEqual(['mic']);

      await stopAudioDucking();
      vi.advanceTimersByTime(60);
      expect(mockCreateBufferSource).not.toHaveBeenCalled();
      expect(restoreSpy).toHaveBeenCalledWith('mic');
    } finally {
      delete (window as unknown as { __KITE_TEST_SILENT_AUDIO__?: boolean }).__KITE_TEST_SILENT_AUDIO__;
      tauriSpy.mockRestore();
      duckSpy.mockRestore();
      restoreSpy.mockRestore();
    }
  });
});
