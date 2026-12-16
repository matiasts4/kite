// Kite Code — Speculative Pause-Time Local STT Controller
// Starts local Whisper/Parakeet transcription partway into the end-of-speech pause
// on short utterances (<= 3s, max 2 attempts) and cancels immediately if the user resumes speaking.

export const SPECULATIVE_PAUSE_DELAY_MS = 120;
export const SPECULATIVE_MAX_SPEECH_MS = 3000;
export const SPECULATIVE_MAX_ATTEMPTS = 2;

export interface SpeculativeLocalSttResult {
  text: string;
  backend: string;
  latencyMs?: number;
  fromSpeculative: true;
}

export interface SpeculativeLocalSttOptions {
  pauseDelayMs?: number;
  maxSpeechMs?: number;
  maxAttempts?: number;
}

interface PendingAttempt {
  generation: number;
  controller: AbortController;
  promise: Promise<SpeculativeLocalSttResult | null>;
}

export class SpeculativeLocalSttController {
  private readonly pauseDelayMs: number;
  private readonly maxSpeechMs: number;
  private readonly maxAttempts: number;
  private generation = 0;
  private attempts = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pending: PendingAttempt | null = null;
  private resolved: { generation: number; result: SpeculativeLocalSttResult } | null = null;

  constructor(options: SpeculativeLocalSttOptions = {}) {
    this.pauseDelayMs = Math.max(40, options.pauseDelayMs ?? SPECULATIVE_PAUSE_DELAY_MS);
    this.maxSpeechMs = Math.max(500, options.maxSpeechMs ?? SPECULATIVE_MAX_SPEECH_MS);
    this.maxAttempts = Math.max(1, options.maxAttempts ?? SPECULATIVE_MAX_ATTEMPTS);
  }

  public getAttempts(): number {
    return this.attempts;
  }

  public hasInFlightOrReady(): boolean {
    return Boolean(this.pending || this.resolved);
  }

  /**
   * Cancels any scheduled or in-flight speculative transcription when the user keeps speaking.
   */
  public cancelOnResumedSpeech(): void {
    this.generation += 1;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.pending) {
      this.pending.controller.abort();
      this.pending = null;
    }
    this.resolved = null;
  }

  /**
   * Resets all utterance state (attempts counter, timers, pending promises).
   */
  public reset(): void {
    this.cancelOnResumedSpeech();
    this.attempts = 0;
  }

  /**
   * Schedules a single speculative local decode partway through the silence pause.
   */
  public scheduleDuringPause(params: {
    speechDurationMs: number;
    snapshotWavBase64: () => Promise<string | null>;
    transcribe: (
      wavBase64: string,
      signal: AbortSignal
    ) => Promise<{ ok: boolean; text: string; backend?: string; latencyMs?: number } | null>;
  }): boolean {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (
      params.speechDurationMs <= 0 ||
      params.speechDurationMs > this.maxSpeechMs ||
      this.attempts >= this.maxAttempts
    ) {
      return false;
    }

    const gen = this.generation;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (gen !== this.generation || this.attempts >= this.maxAttempts) {
        return;
      }
      this.attempts += 1;
      const controller = new AbortController();
      const promise = (async (): Promise<SpeculativeLocalSttResult | null> => {
        try {
          const wavBase64 = await params.snapshotWavBase64();
          if (controller.signal.aborted || gen !== this.generation || !wavBase64) {
            return null;
          }
          const res = await params.transcribe(wavBase64, controller.signal);
          if (controller.signal.aborted || gen !== this.generation || !res?.ok) {
            return null;
          }
          const cleanText = (res.text || '').trim();
          if (!cleanText) return null;
          const result: SpeculativeLocalSttResult = {
            text: cleanText,
            backend: res.backend || 'whisper-local',
            latencyMs: res.latencyMs,
            fromSpeculative: true,
          };
          this.resolved = { generation: gen, result };
          return result;
        } catch {
          return null;
        } finally {
          if (this.pending?.generation === gen) {
            this.pending = null;
          }
        }
      })();
      this.pending = { generation: gen, controller, promise };
    }, this.pauseDelayMs);
    return true;
  }

  /**
   * Consumes an already-ready or in-flight speculative result at end-of-speech.
   */
  public async consumeOnEndOfSpeech(timeoutMs: number = 350): Promise<SpeculativeLocalSttResult | null> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const gen = this.generation;
    if (this.resolved && this.resolved.generation === gen) {
      const hit = this.resolved.result;
      this.resolved = null;
      return hit;
    }
    const current = this.pending;
    if (!current || current.generation !== gen) {
      return null;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const winner = await Promise.race([
        current.promise,
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), Math.max(50, timeoutMs));
        }),
      ]);
      if (winner && this.generation === gen) {
        this.resolved = null;
        return winner;
      }
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
