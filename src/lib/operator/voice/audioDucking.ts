/**
 * Kite Code — Per-App Audio Ducking Coordinator & Zen Earcon Sound Cues
 *  - Ethereal singing bowl Zen chord on microphone listening start and stop (Web Audio API)
 *  - Coordinates independent named duck holds (`mic`, `agent_speaking`, `dictation`) so external
 *    apps stay ducked while either the microphone is listening OR Argos is speaking (even if mic
 *    is muted), and restore cleanly as soon as the last hold releases.
 */

import * as ipc from '../../ipc';

function isNativeTauri(): boolean {
  try {
    return typeof ipc.isTauriEnvironment === 'function' && ipc.isTauriEnvironment();
  } catch {
    return false;
  }
}

export type AudioDuckingHold = 'mic' | 'agent_speaking' | 'dictation';

export interface AudioDuckingHoldOptions {
  /** Target external-app volume ratio (0.05..=0.95). Defaults to 0.20 (20%). */
  ratio?: number;
  /** Suppress the Zen earcon cue on hold transition. */
  suppressCue?: boolean;
}

const DEFAULT_DUCK_RATIO = 0.20;

let sharedAudioCtx: AudioContext | null = null;
const activeDuckHolds = new Map<AudioDuckingHold, number>();
let nativeIpcQueue: Promise<void> = Promise.resolve();

function enqueueNativeDuckOp(op: () => Promise<void>): Promise<void> {
  const next = nativeIpcQueue.then(op, op);
  nativeIpcQueue = next.catch(() => {});
  return next;
}

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new AudioCtx();
  }
  if (sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

export function _resetAudioContextForTesting(): void {
  sharedAudioCtx = null;
  activeDuckHolds.clear();
  nativeIpcQueue = Promise.resolve();
}

export function isAudioDuckingActive(): boolean {
  return activeDuckHolds.size > 0;
}

export function isAudioDuckingHoldActive(hold: AudioDuckingHold): boolean {
  return activeDuckHolds.has(hold);
}

export function getActiveAudioDuckingHolds(): AudioDuckingHold[] {
  return Array.from(activeDuckHolds.keys());
}

/**
 * Synthesizes and plays the acoustically pleasant "Zen" sound cue
 * using Web Audio API with zero latency and smooth exponential decay.
 *
 * Start: F4 (349.23 Hz) + C5 (523.25 Hz) singing bowl chord
 * Stop:  G4 (392.00 Hz) + D5 (587.33 Hz) resolving cadence
 */
function isSilentAudioTestMode(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean((window as unknown as { __KITE_TEST_SILENT_AUDIO__?: boolean }).__KITE_TEST_SILENT_AUDIO__);
}

export function playZenCue(start: boolean): void {
  if (isSilentAudioTestMode()) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    const sampleRate = ctx.sampleRate || 44100;
    const durationSecs = 0.22;
    const numSamples = Math.floor(sampleRate * durationSecs);
    const buffer = ctx.createBuffer(1, numSamples, sampleRate);
    const channelData = buffer.getChannelData(0);

    const f1 = start ? 349.23 : 392.00;
    const f2 = start ? 523.25 : 587.33;

    for (let i = 0; i < numSamples; i++) {
      const t = i / sampleRate;
      const attack = Math.min(1.0, t / 0.025);
      const decay = Math.exp(-t * 12.0);
      const tone =
        Math.sin(2.0 * Math.PI * f1 * t) +
        0.5 * Math.sin(2.0 * Math.PI * f2 * t);
      const amp = 0.16 * attack * decay * tone;
      channelData[i] = Math.max(-1.0, Math.min(1.0, amp));
    }

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.start();
  } catch (err) {
    console.warn('[AudioDucking] No se pudo reproducir tono Zen web:', err);
  }
}

/**
 * Acquires a named audio ducking hold (`mic`, `agent_speaking`, or `dictation`).
 * Ducks external apps via Windows WASAPI per-session audio ducking while keeping
 * Kite Code and its WebView2 audio processes at full volume.
 */
export async function acquireAudioDuckingHold(
  hold: AudioDuckingHold,
  options?: AudioDuckingHoldOptions
): Promise<void> {
  const ratio =
    typeof options?.ratio === 'number' && Number.isFinite(options.ratio)
      ? Math.max(0.05, Math.min(0.95, options.ratio))
      : DEFAULT_DUCK_RATIO;
  const wasActive = activeDuckHolds.size > 0;
  const prevRatio = activeDuckHolds.get(hold);
  activeDuckHolds.set(hold, ratio);

  // Play the Zen start chime only on initial microphone listening engagement
  if (!wasActive && hold === 'mic' && !options?.suppressCue) {
    playZenCue(true);
  }

  // Trigger native Windows WASAPI per-session ducking in strict FIFO order whenever this hold
  // is newly acquired or updates its target ratio.
  if ((prevRatio === undefined || prevRatio !== ratio) && isNativeTauri()) {
    await enqueueNativeDuckOp(async () => {
      try {
        if (typeof ipc.operatorDuckAudio === 'function') {
          await ipc.operatorDuckAudio(ratio, hold);
        }
      } catch {
        // ignore
      }
    });
  }
}

/**
 * Releases a named audio ducking hold. Restores external applications once no
 * other holds remain active.
 */
export async function releaseAudioDuckingHold(
  hold: AudioDuckingHold,
  options?: { suppressCue?: boolean }
): Promise<void> {
  const hadHold = activeDuckHolds.delete(hold);
  const nowEmpty = activeDuckHolds.size === 0;

  // Always notify native backend in strict FIFO order so a hold is never stranded.
  if (isNativeTauri()) {
    await enqueueNativeDuckOp(async () => {
      try {
        if (typeof ipc.operatorRestoreAudio === 'function') {
          await ipc.operatorRestoreAudio(hold);
        }
      } catch {
        // ignore
      }
    });
  }

  if (!hadHold || !nowEmpty || hold !== 'mic' || options?.suppressCue) return;

  setTimeout(() => {
    playZenCue(false);
  }, 60);
}

/**
 * Releases every active audio ducking hold and restores all ducked external applications.
 */
export async function releaseAllAudioDuckingHolds(
  options?: { suppressCue?: boolean }
): Promise<void> {
  const hadMic = activeDuckHolds.has('mic');
  activeDuckHolds.clear();

  if (isNativeTauri()) {
    await enqueueNativeDuckOp(async () => {
      try {
        if (typeof ipc.operatorRestoreAudio === 'function') {
          await ipc.operatorRestoreAudio('all');
        }
      } catch {
        // ignore
      }
    });
  }

  if (!hadMic || options?.suppressCue) return;

  setTimeout(() => {
    playZenCue(false);
  }, 60);
}

/**
 * Starts microphone audio ducking (`mic` hold) and plays the Zen start chime.
 * Idempotent when already held so persistent continuous sessions never replay chimes in silence.
 */
export async function startAudioDucking(options?: { suppressCue?: boolean }): Promise<void> {
  await acquireAudioDuckingHold('mic', {
    ratio: DEFAULT_DUCK_RATIO,
    suppressCue: options?.suppressCue,
  });
}

/**
 * Stops microphone audio ducking (`mic` hold), restoring external volume if no other
 * hold (such as `agent_speaking`) is active, and plays the Zen stop chime when mic transitions off.
 */
export async function stopAudioDucking(options?: { suppressCue?: boolean }): Promise<void> {
  await releaseAudioDuckingHold('mic', { suppressCue: options?.suppressCue });
}
