import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SpeculativeLocalSttController } from './speculativeLocalStt';

describe('SpeculativeLocalSttController (S3)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts local transcription 120ms into the silence pause and resolves immediately on end-of-speech', async () => {
    const controller = new SpeculativeLocalSttController({ pauseDelayMs: 120 });
    const snapshotWavBase64 = vi.fn(async () => 'UklGRg==');
    const transcribe = vi.fn(async () => ({
      ok: true,
      text: 'abre diffs',
      backend: 'whisper-server',
      latencyMs: 68,
    }));

    const scheduled = controller.scheduleDuringPause({
      speechDurationMs: 1200,
      snapshotWavBase64,
      transcribe,
    });
    expect(scheduled).toBe(true);
    expect(transcribe).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(125);
    expect(snapshotWavBase64).toHaveBeenCalledTimes(1);
    expect(transcribe).toHaveBeenCalledTimes(1);

    const consumed = await controller.consumeOnEndOfSpeech(250);
    expect(consumed).toEqual({
      text: 'abre diffs',
      backend: 'whisper-server',
      latencyMs: 68,
      fromSpeculative: true,
    });
  });

  it('aborts and discards early speculative decode when the user resumes speaking', async () => {
    const controller = new SpeculativeLocalSttController({ pauseDelayMs: 120 });
    let capturedSignal: AbortSignal | null = null;
    let resolveTranscribe: ((v: { ok: boolean; text: string }) => void) | undefined;

    controller.scheduleDuringPause({
      speechDurationMs: 900,
      snapshotWavBase64: async () => 'UklGRg==',
      transcribe: async (_wav, signal) => {
        capturedSignal = signal;
        return new Promise<{ ok: boolean; text: string }>((resolve) => {
          resolveTranscribe = resolve;
        });
      },
    });

    await vi.advanceTimersByTimeAsync(125);
    expect(capturedSignal).not.toBeNull();
    expect(capturedSignal!.aborted).toBe(false);

    controller.cancelOnResumedSpeech();
    expect(capturedSignal!.aborted).toBe(true);

    resolveTranscribe?.({ ok: true, text: 'stale partial' });
    await Promise.resolve();

    const consumed = await controller.consumeOnEndOfSpeech(100);
    expect(consumed).toBeNull();
  });

  it('caps speculative attempts at 2 per utterance and skips clips longer than 3 seconds', async () => {
    const controller = new SpeculativeLocalSttController({
      pauseDelayMs: 100,
      maxSpeechMs: 3000,
      maxAttempts: 2,
    });

    expect(
      controller.scheduleDuringPause({
        speechDurationMs: 3600,
        snapshotWavBase64: async () => 'UklGRg==',
        transcribe: async () => ({ ok: true, text: 'long clip' }),
      })
    ).toBe(false);

    for (let i = 0; i < 2; i += 1) {
      expect(
        controller.scheduleDuringPause({
          speechDurationMs: 800,
          snapshotWavBase64: async () => 'UklGRg==',
          transcribe: async () => ({ ok: true, text: `try ${i}` }),
        })
      ).toBe(true);
      await vi.advanceTimersByTimeAsync(110);
      controller.cancelOnResumedSpeech();
    }

    expect(controller.getAttempts()).toBe(2);
    expect(
      controller.scheduleDuringPause({
        speechDurationMs: 800,
        snapshotWavBase64: async () => 'UklGRg==',
        transcribe: async () => ({ ok: true, text: 'third should not run' }),
      })
    ).toBe(false);

    controller.reset();
    expect(controller.getAttempts()).toBe(0);
  });
});
