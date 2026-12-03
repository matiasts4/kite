// Kite Code — TTS Narrator
// Speech synthesis engine for reading agent outputs, terminal summaries, and operator feedback aloud.
// Supports:
//  1. High-fidelity Neural Streaming via ElevenLabs (eleven_v4_turbo / eleven_flash_v2_5) with zero-latency abort.
//  2. Native Web Speech API fallback with smart speech-cleaning filters, persona voice modulation,
//     and natural neural voice prioritization.
import { sanitizeReply } from './planner/sanitize';
import { loadOperatorConfig, syncNativeCredentialsWithVault } from './operatorConfig';
import { normalizeForVoiceSpeech, SpeechSentenceQueue } from './voice/speechProsody';
import {
  acquireAudioDuckingHold,
  isAudioDuckingHoldActive,
  releaseAudioDuckingHold,
} from './voice/audioDucking';
import { voiceSessionStore } from './voice/voiceSessionStore';
import {
  getAudibleAudioContextTime,
  registerActiveVoiceAudioTimingGetter,
} from './voice/pcm24kPlayer';
import { isTauriEnvironment } from '../ipc/core';
import { proxyOperatorHttpBytes } from '../ipc/operator';
import { emitTrace } from './trace/trace';
import { runLedger } from './runLedger';

const ELEVENLABS_UNSUPPORTED_STREAM_INPUT_WS_RE = /^eleven_v[34](?:$|_|-)/i;
const ELEVENLABS_RETRY_FALLBACK_MODEL = 'eleven_flash_v2_5';

export interface TtsPlaybackProbe {
  engine: 'elevenlabs_ws' | 'elevenlabs_http' | 'elevenlabs_proxy' | 'browser';
  model?: string;
  fallbackReason?: string;
  statusCode?: number;
  byteLength?: number;
  ts: number;
}

let lastTtsPlaybackProbe: TtsPlaybackProbe | null = null;

export function getLastTtsPlaybackProbe(): TtsPlaybackProbe | null {
  return lastTtsPlaybackProbe;
}

export function clearLastTtsPlaybackProbeForTest(): void {
  lastTtsPlaybackProbe = null;
  if (typeof window !== 'undefined') {
    try {
      delete (window as any).__KITE_LAST_TTS_PROBE__;
    } catch {}
  }
}

function recordTtsPlaybackProbe(probe: TtsPlaybackProbe): void {
  lastTtsPlaybackProbe = probe;
  if (typeof window !== 'undefined') {
    try {
      (window as any).__KITE_LAST_TTS_PROBE__ = probe;
    } catch {}
  }
}

class ElevenLabsHttpError extends Error {
  readonly statusCode: number;
  readonly detail: string;
  readonly recoverableModelError: boolean;

  constructor(statusCode: number, detail: string) {
    super(`ElevenLabs API devolvió HTTP ${statusCode}: ${detail || 'Error'}`);
    this.name = 'ElevenLabsHttpError';
    this.statusCode = statusCode;
    this.detail = detail;
    const lower = detail.toLowerCase();
    const authOrQuota =
      statusCode === 401 ||
      statusCode === 402 ||
      statusCode === 403 ||
      statusCode === 429 ||
      /quota_exceeded|insufficient_quota|unauthorized|invalid_api_key|payment_required/.test(lower);
    this.recoverableModelError =
      !authOrQuota &&
      (statusCode === 400 || statusCode === 404 || statusCode === 422 || statusCode >= 500);
  }
}

function resolveElevenLabsBaseUrl(options?: TTSOptions): string {
  const fromOpt = options?.elevenlabsBaseUrl?.trim();
  const fromWindow =
    typeof window !== 'undefined' && typeof (window as any).__KITE_E2E_ELEVENLABS_BASE_URL__ === 'string'
      ? String((window as any).__KITE_E2E_ELEVENLABS_BASE_URL__).trim()
      : '';
  const raw = fromOpt || fromWindow || 'https://api.elevenlabs.io';
  return raw.replace(/\/+$/, '');
}

/**
 * ElevenLabs legacy `/text-to-speech/{voice}/stream-input` WebSockets reject v3/v4 models
 * (such as `eleven_v4_turbo`) at handshake; route those directly to HTTP `/stream`.
 */
export function supportsElevenLabsStreamInputWs(modelId: string): boolean {
  const clean = (modelId || '').trim();
  if (!clean) return true;
  return !ELEVENLABS_UNSUPPORTED_STREAM_INPUT_WS_RE.test(clean);
}

function clampElevenLabsSpeed(rate: number): number {
  if (!Number.isFinite(rate)) return 1.0;
  return Number(Math.min(1.2, Math.max(0.7, rate)).toFixed(2));
}

export interface TtsWebSocketLike {
  readyState: number;
  onopen: ((ev?: any) => void) | null;
  onmessage: ((ev: { data: any }) => void) | null;
  onerror: ((ev?: any) => void) | null;
  onclose: ((ev?: any) => void) | null;
  send: (data: string) => void;
  close: (code?: number, reason?: string) => void;
}

export interface TTSOptions {
  lang?: string; // Default: 'es-ES' or 'en-US'
  rate?: number; // 0.8 - 1.5, default: 1.0
  pitch?: number; // 0.8 - 1.2, default: 1.0
  volume?: number; // 0 - 1.0, default: 1.0
  voiceName?: string; // Persona name ('Ara', 'Rex', 'Eve', 'Leo', 'Sal') or exact system voice name
  engine?: 'browser' | 'elevenlabs';
  elevenlabsApiKey?: string;
  elevenlabsModel?: string;
  elevenlabsVoiceId?: string;
  elevenlabsStability?: number;
  elevenlabsSimilarity?: number;
  /** Optional API base URL override (primarily for localhost E2E mock testing). */
  elevenlabsBaseUrl?: string;
  /** Optional WebSocket factory (primarily for deterministic testing or custom transports). */
  wsFactory?: (url: string) => TtsWebSocketLike;
  /** Optional turnId for emitting `tts.first_audio` latency traces. */
  turnId?: string;
  /** Optional turn start / STT finalized timestamp used to calculate TTFA (`ttfaMs`). */
  turnStartedAt?: number;
  /** Optional STT finalization timestamp (`t = 0`) for Voice SLI reporting. */
  sttFinalizedAt?: number;
  onStart?: () => void;
  onFirstAudio?: () => void;
  onAudioSpan?: (span: {
    startAt: number;
    endAt: number;
    durationSec: number;
    append?: boolean;
    getCurrentTime: () => number;
  }) => void;
  onWordBoundary?: (info: {
    charIndex: number;
    charLength: number;
    spokenLength: number;
  }) => void;
  onEnd?: () => void;
  onError?: (err: any) => void;
}

export interface SentenceStreamChunkerOptions {
  minChars?: number;
  firstSentenceMaxChars?: number;
}

/**
 * Buffers streaming LLM text into natural spoken sentences with a 35-50 char minimum
 * threshold (avoiding choppy micro-requests) and a 180-char first-sentence cap for low TTFA.
 */
export class SentenceStreamChunker {
  private readonly minChars: number;
  private readonly firstSentenceMaxChars: number;
  private buffer = '';
  private emittedFirst = false;

  constructor(options: SentenceStreamChunkerOptions = {}) {
    this.minChars = Math.max(20, options.minChars ?? 35);
    this.firstSentenceMaxChars = Math.max(60, options.firstSentenceMaxChars ?? 180);
  }

  public push(delta: string): string[] {
    if (!delta) return [];
    this.buffer += delta;
    const ready: string[] = [];

    // Enforce low-latency cap on the very first sentence so TTS begins promptly.
    if (!this.emittedFirst && this.buffer.length > this.firstSentenceMaxChars) {
      const slice = this.buffer.slice(0, this.firstSentenceMaxChars);
      const boundaryMatch = /^([\s\S]*?[.!?:;,\n])(?=\s|$)/.exec(slice);
      let cutIdx = boundaryMatch ? boundaryMatch[1].length : slice.lastIndexOf(' ');
      if (cutIdx < this.minChars) {
        cutIdx = this.firstSentenceMaxChars;
      }
      const head = this.buffer.slice(0, cutIdx).trim();
      if (head.length >= 2) {
        ready.push(head);
        this.emittedFirst = true;
      }
      this.buffer = this.buffer.slice(cutIdx).trimStart();
    }

    const boundaryRe = /[^.!?\n]+[.!?\n]+(?=\s|$)/g;
    let lastIndex = 0;
    let pending = '';
    let match: RegExpExecArray | null;

    while ((match = boundaryRe.exec(this.buffer)) !== null) {
      const end = match.index + match[0].length;
      if (end >= this.buffer.length) {
        // Wait for trailing space or flush so abbreviations aren't split prematurely.
        break;
      }
      pending = pending ? `${pending} ${match[0].trim()}` : match[0].trim();
      lastIndex = end;
      if (pending.length >= this.minChars) {
        ready.push(pending);
        this.emittedFirst = true;
        pending = '';
      }
    }

    if (lastIndex > 0) {
      const unconsumed = this.buffer.slice(lastIndex).trimStart();
      this.buffer = pending ? `${pending} ${unconsumed}`.trimStart() : unconsumed;
    }

    return ready;
  }

  public flush(): string[] {
    const rest = this.buffer.trim();
    this.buffer = '';
    if (!rest) return [];
    this.emittedFirst = true;
    return [rest];
  }
}

export interface PersonaVoiceProfile {
  gender: 'female' | 'male' | 'neutral';
  pitchMultiplier: number;
  rateMultiplier: number;
  preferredKeywords: string[];
}

export const PERSONA_VOICE_PROFILES: Record<string, PersonaVoiceProfile> = {
  Ara: {
    gender: 'female',
    pitchMultiplier: 1.05,
    rateMultiplier: 1.02,
    preferredKeywords: ['dalia', 'salome', 'sabina', 'helena', 'monica', 'paulina', 'lucia', 'laura', 'maria', 'elena', 'female'],
  },
  Rex: {
    gender: 'male',
    pitchMultiplier: 0.93,
    rateMultiplier: 1.00,
    preferredKeywords: ['jorge', 'alvaro', 'raul', 'pablo', 'david', 'enrique', 'diego', 'carlos', 'male'],
  },
  Eve: {
    gender: 'female',
    pitchMultiplier: 0.98,
    rateMultiplier: 0.94,
    preferredKeywords: ['helena', 'dalia', 'salome', 'sabina', 'monica', 'female'],
  },
  Leo: {
    gender: 'male',
    pitchMultiplier: 0.88,
    rateMultiplier: 1.06,
    preferredKeywords: ['alvaro', 'jorge', 'raul', 'david', 'enrique', 'male'],
  },
  Sal: {
    gender: 'neutral',
    pitchMultiplier: 1.00,
    rateMultiplier: 1.00,
    preferredKeywords: ['natural', 'neural', 'online', 'google'],
  },
};

/**
 * Strips code blocks, markdown symbols, UUIDs, file paths, URLs, CLI flags,
 * template clichés, and noisy syntax so text reads naturally aloud.
 */
export function cleanTextForSpeech(text: string): string {
  return normalizeForVoiceSpeech(text);
}

/**
 * Returns available system synthesis voices, asynchronously awaiting onvoiceschanged if needed.
 */
export function getAvailableVoices(): Promise<SpeechSynthesisVoice[]> {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return Promise.resolve([]);
  }

  const immediate = window.speechSynthesis.getVoices();
  if (immediate && immediate.length > 0) {
    return Promise.resolve(immediate);
  }

  return new Promise((resolve) => {
    let resolved = false;
    const cleanup = () => {
      if (resolved) return;
      resolved = true;
      try {
        window.speechSynthesis.removeEventListener('voiceschanged', onVoices);
      } catch {}
      resolve(window.speechSynthesis.getVoices() || []);
    };

    const onVoices = () => cleanup();

    try {
      window.speechSynthesis.addEventListener('voiceschanged', onVoices);
    } catch {}

    setTimeout(cleanup, 400);
  });
}

/**
 * Selects the optimal SpeechSynthesisVoice given a preferred voice name/persona and language.
 */
export function resolveBestVoice(
  voices: SpeechSynthesisVoice[],
  voiceName?: string,
  targetLang: string = 'es-ES'
): SpeechSynthesisVoice | null {
  if (!voices || voices.length === 0) return null;

  const targetPrefix = targetLang.slice(0, 2).toLowerCase();

  // 1. Direct match with installed system voice name (exact or case-insensitive)
  if (voiceName) {
    const directMatch = voices.find(
      (v) => v.name.toLowerCase() === voiceName.toLowerCase()
    );
    if (directMatch) return directMatch;
  }

  // 2. Persona matching (Ara, Rex, Eve, Leo, Sal)
  const profileKey = Object.keys(PERSONA_VOICE_PROFILES).find(
    (k) => k.toLowerCase() === (voiceName || 'Ara').toLowerCase()
  );
  const profile = profileKey ? PERSONA_VOICE_PROFILES[profileKey] : PERSONA_VOICE_PROFILES.Ara;

  // Filter candidate voices in target language first
  const langVoices = voices.filter((v) => v.lang.toLowerCase().startsWith(targetPrefix));
  const candidatePool = langVoices.length > 0 ? langVoices : voices;

  // Rank candidate voices
  let bestVoice: SpeechSynthesisVoice | null = null;
  let highestScore = -1;

  for (const v of candidatePool) {
    const vNameLower = v.name.toLowerCase();
    let score = 0;

    const isNatural =
      vNameLower.includes('natural') ||
      vNameLower.includes('neural') ||
      vNameLower.includes('online') ||
      vNameLower.includes('google') ||
      vNameLower.includes('enhanced') ||
      vNameLower.includes('premium');

    // Natural/neural voices get significant boost to avoid robotic legacy SAPI
    if (isNatural) score += 10;

    // Matches persona preferred keyword (e.g. name or gender indicator)
    const matchesKeyword = profile.preferredKeywords.some((kw) => vNameLower.includes(kw));
    if (matchesKeyword) score += 6;

    // Prefer exact language match over generic language prefix
    if (v.lang.toLowerCase() === targetLang.toLowerCase()) score += 2;

    // Deprioritize ancient SAPI 16kHz desktop voices if alternatives exist
    if (vNameLower.includes('desktop')) score -= 3;

    if (score > highestScore) {
      highestScore = score;
      bestVoice = v;
    }
  }

  return bestVoice || candidatePool[0] || null;
}

export function splitIntoSpeechSentences(text: string): string[] {
  const sentences = text.match(/[^.!?;\n\r]+[.!?;\n\r]+|[^.!?;\n\r]+$/g);
  if (!sentences) return [text];
  const chunks: string[] = [];
  for (const raw of sentences) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (trimmed.length > 160) {
      const subParts = trimmed.match(/[^,]+,+|[^,]+$/g);
      if (subParts && subParts.length > 1) {
        for (const sp of subParts) {
          const t = sp.trim();
          if (t) chunks.push(t);
        }
        continue;
      }
    }
    chunks.push(trimmed);
  }
  return chunks.length > 0 ? chunks : [text];
}

export interface InterruptedPlaybackInfo {
  playedText: string;
  audioEndMs: number;
}

export function estimateSpeechDurationMs(text: string, rate: number = 1.0): number {
  const clean = (text || '').trim();
  if (!clean) return 0;
  const safeRate = Number.isFinite(rate) && rate > 0 ? Math.min(2.0, Math.max(0.5, rate)) : 1.0;
  // ~14.5 characters per second at 1.0x natural speaking cadence
  return Math.max(350, Math.round((clean.length / (14.5 * safeRate)) * 1000));
}

/**
 * Truncates `text` to the portion proportionally heard in `heardMs` out of `durationMs`,
 * snapping cleanly at a word boundary so partial words are never emitted.
 */
export function truncateTextToHeardMs(
  text: string,
  heardMs: number,
  durationMs?: number
): string {
  const clean = (text || '').trim();
  if (!clean) return '';
  if (!Number.isFinite(heardMs) || heardMs <= 0) return '';

  const totalMs =
    typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0
      ? durationMs
      : estimateSpeechDurationMs(clean);
  if (totalMs <= 0) return '';

  const ratio = Math.min(1, Math.max(0, heardMs / totalMs));
  if (ratio >= 1) return clean;

  const targetChars = Math.floor(clean.length * ratio);
  if (targetChars <= 0) return '';
  if (targetChars >= clean.length) return clean;

  if (/\s/.test(clean[targetChars])) {
    return clean.slice(0, targetChars).trim();
  }

  const prefix = clean.slice(0, targetChars);
  const lastSpaceMatch = /\s(?=\S*$)/.exec(prefix);
  if (lastSpaceMatch && lastSpaceMatch.index > 0) {
    return prefix.slice(0, lastSpaceMatch.index).trim();
  }

  if (!/\s/.test(clean) && ratio >= 0.5) {
    return clean;
  }

  return '';
}

const AUDIBLE_FRAME_SEC = 0.01;
const AUDIBLE_AMPLITUDE_THRESHOLD = 0.008;

/**
 * Scans decoded Web Audio channel 0 in 10 ms frames to detect non-silent speech bounds,
 * trimming codec pre-roll and trailing silence while returning null for silent mock buffers.
 */
export function detectAudibleSpeechBounds(
  buffer: AudioBuffer | null | undefined,
): { leadSec: number; endSec: number } | null {
  if (
    !buffer ||
    typeof buffer.getChannelData !== 'function' ||
    !Number.isFinite(buffer.duration) ||
    buffer.duration <= 0 ||
    !Number.isFinite(buffer.sampleRate) ||
    buffer.sampleRate <= 0
  ) {
    return null;
  }

  let data: Float32Array;
  try {
    data = buffer.getChannelData(0);
  } catch {
    return null;
  }
  if (!data || data.length === 0) {
    return null;
  }

  const frameLen = Math.max(1, Math.floor(buffer.sampleRate * AUDIBLE_FRAME_SEC));
  const totalFrames = Math.ceil(data.length / frameLen);
  let firstFrame = -1;
  let lastFrame = -1;

  for (let frame = 0; frame < totalFrames; frame += 1) {
    const start = frame * frameLen;
    const end = Math.min(data.length, start + frameLen);
    let peak = 0;
    for (let i = start; i < end; i += 1) {
      const abs = Math.abs(data[i]);
      if (abs > peak) peak = abs;
      if (peak >= AUDIBLE_AMPLITUDE_THRESHOLD) break;
    }
    if (peak >= AUDIBLE_AMPLITUDE_THRESHOLD) {
      if (firstFrame === -1) firstFrame = frame;
      lastFrame = frame;
    }
  }

  if (firstFrame === -1) {
    return null;
  }

  const leadSec = Math.min(buffer.duration * 0.25, (firstFrame * frameLen) / buffer.sampleRate);
  const endSec = Math.min(buffer.duration, ((lastFrame + 1) * frameLen) / buffer.sampleRate);
  if (endSec - leadSec < Math.max(0.25, buffer.duration * 0.35)) {
    return null;
  }
  return { leadSec, endSec };
}

class TTSNarrator {
  private speaking = false;
  private activeUtterance: SpeechSynthesisUtterance | null = null;
  private activeAudio: HTMLAudioElement | null = null;
  private activeAudioUrl: string | null = null;
  private activeAudioContext: AudioContext | null = null;
  private activeGainNode: GainNode | null = null;
  private activeBufferSource: AudioBufferSourceNode | null = null;
  private activeBufferStartedAtMs = 0;
  private activeBufferDurationMs = 0;
  private activeSpeakerLevelInterval: ReturnType<typeof setInterval> | null = null;
  private activeAbortController: AbortController | null = null;
  private activeInterruptResolvers = new Set<() => void>();
  private rampStepInterval: ReturnType<typeof setInterval> | null = null;
  private rampFinishTimer: ReturnType<typeof setTimeout> | null = null;
  private rampingAudio: HTMLAudioElement | null = null;
  private rampingAudioUrl: string | null = null;
  private rampingAudioContext: AudioContext | null = null;
  private rampingGainNode: GainNode | null = null;
  private rampingBufferSource: AudioBufferSourceNode | null = null;
  private safetyTimer: any = null;
  private keepAliveInterval: any = null;
  private generation = 0;
  private activeLlmAbortControllers = new Set<AbortController>();
  private persistentWs: TtsWebSocketLike | null = null;
  private persistentWsKey = '';
  private persistentWsKeepAlive: ReturnType<typeof setInterval> | null = null;
  private persistentWsRejectors = new Set<(err: Error) => void>();

  // Heard-audio tracking for exact barge-in truncation
  private activeSpokenText = '';
  private spokenSentenceStartMs = 0;
  private estimatedTotalDurationMs = 0;
  private playedSentences: string[] = [];
  private completedAudioDurationMs = 0;
  private lastInterruptedPrefix = '';
  private lastAudioEndMs = 0;
  private hasInterruptedPlayback = false;

  public isAvailable(): boolean {
    if (typeof window === 'undefined') return false;
    return 'speechSynthesis' in window || typeof Audio !== 'undefined';
  }

  public isSpeaking(): boolean {
    if (this.speaking) return true;
    if (this.activeBufferSource) return true;
    if (this.activeAudio && !this.activeAudio.paused && !this.activeAudio.ended) return true;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      return window.speechSynthesis.speaking || Boolean(this.activeUtterance);
    }
    return false;
  }

  public async getAvailableVoices(): Promise<SpeechSynthesisVoice[]> {
    return getAvailableVoices();
  }

  public getLastInterruptedPlayback(): InterruptedPlaybackInfo | null {
    if (!this.hasInterruptedPlayback) return null;
    return {
      playedText: this.lastInterruptedPrefix,
      audioEndMs: this.lastAudioEndMs,
    };
  }

  private beginUtteranceTracking(text: string, rate: number = 1.0): void {
    this.activeSpokenText = text.trim();
    this.spokenSentenceStartMs = 0;
    this.estimatedTotalDurationMs = estimateSpeechDurationMs(this.activeSpokenText, rate);
  }

  private markUtterancePlaybackStarted(): void {
    if (!this.spokenSentenceStartMs) {
      this.spokenSentenceStartMs = Date.now();
    }
  }

  private markUtteranceCompleted(text: string): void {
    const clean = text.trim();
    if (clean) {
      this.playedSentences.push(clean);
    }
    const audioCurrentMs =
      this.activeAudio &&
      Number.isFinite(this.activeAudio.currentTime) &&
      this.activeAudio.currentTime > 0
        ? this.activeAudio.currentTime * 1000
        : 0;
    const elapsedMs =
      audioCurrentMs > 0
        ? audioCurrentMs
        : this.spokenSentenceStartMs > 0
          ? Math.max(0, Date.now() - this.spokenSentenceStartMs)
          : this.estimatedTotalDurationMs;
    this.completedAudioDurationMs += Math.max(0, Math.round(elapsedMs));
    this.activeSpokenText = '';
    this.spokenSentenceStartMs = 0;
    this.estimatedTotalDurationMs = 0;
  }

  private resetTurnPlaybackState(clearInterruptedRecord: boolean): void {
    this.activeSpokenText = '';
    this.spokenSentenceStartMs = 0;
    this.estimatedTotalDurationMs = 0;
    this.playedSentences = [];
    this.completedAudioDurationMs = 0;
    if (clearInterruptedRecord) {
      this.lastInterruptedPrefix = '';
      this.lastAudioEndMs = 0;
      this.hasInterruptedPlayback = false;
    }
  }

  private captureInterruptedPlayback(): InterruptedPlaybackInfo {
    const hasTurnContent =
      Boolean(this.activeSpokenText) || this.playedSentences.length > 0;
    if (!hasTurnContent) {
      return this.hasInterruptedPlayback
        ? { playedText: this.lastInterruptedPrefix, audioEndMs: this.lastAudioEndMs }
        : { playedText: '', audioEndMs: 0 };
    }

    const audioCurrentMs =
      this.activeAudio &&
      Number.isFinite(this.activeAudio.currentTime) &&
      this.activeAudio.currentTime > 0
        ? this.activeAudio.currentTime * 1000
        : this.activeBufferSource && this.activeBufferStartedAtMs > 0
          ? Math.max(0, Date.now() - this.activeBufferStartedAtMs)
          : 0;
    const activeHeardMs =
      audioCurrentMs > 0
        ? Math.round(audioCurrentMs)
        : this.spokenSentenceStartMs > 0
          ? Math.max(0, Date.now() - this.spokenSentenceStartMs)
          : 0;

    const audioDurationMs =
      this.activeAudio &&
      Number.isFinite(this.activeAudio.duration) &&
      this.activeAudio.duration > 0
        ? this.activeAudio.duration * 1000
        : this.activeBufferDurationMs > 0
          ? this.activeBufferDurationMs
          : 0;
    const totalEstimatedMs =
      audioDurationMs > 0 ? audioDurationMs : this.estimatedTotalDurationMs;

    const activePrefix =
      this.activeSpokenText && activeHeardMs > 0
        ? truncateTextToHeardMs(this.activeSpokenText, activeHeardMs, totalEstimatedMs)
        : '';

    const combinedParts = [...this.playedSentences];
    if (activePrefix) {
      combinedParts.push(activePrefix);
    }

    const playedText = combinedParts.join(' ').trim();
    const audioEndMs = Math.max(0, this.completedAudioDurationMs + activeHeardMs);

    this.lastInterruptedPrefix = playedText;
    this.lastAudioEndMs = audioEndMs;
    this.hasInterruptedPlayback = true;
    this.resetTurnPlaybackState(false);

    return { playedText, audioEndMs };
  }

  private bindHtmlAudioClockAndSpan(
    audio: HTMLAudioElement,
    textToSpeak: string,
    options: TTSOptions
  ): { emitOnPlay: () => void; cleanupClock: () => void } {
    const getCurrentTime = () => (Number.isFinite(audio.currentTime) ? audio.currentTime : 0);
    const speed = clampElevenLabsSpeed(options.rate ?? 1.0);
    const fallbackDurSec = Math.max(0.4, estimateSpeechDurationMs(textToSpeak, speed) / 1000);
    let playStarted = false;
    let lastEmittedDur = 0;

    const emitSpan = (durSec: number) => {
      if (!Number.isFinite(durSec) || durSec <= 0) return;
      if (Math.abs(durSec - lastEmittedDur) < 0.01) return;
      lastEmittedDur = durSec;
      options.onAudioSpan?.({
        startAt: 0,
        endAt: durSec,
        durationSec: durSec,
        getCurrentTime,
      });
    };

    const handleDurationResolved = () => {
      if (!playStarted) return;
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        emitSpan(audio.duration);
      }
    };

    if (typeof (audio as any).addEventListener === 'function') {
      audio.addEventListener('loadedmetadata', handleDurationResolved);
      audio.addEventListener('durationchange', handleDurationResolved);
    }

    return {
      emitOnPlay: () => {
        playStarted = true;
        registerActiveVoiceAudioTimingGetter(getCurrentTime, 'ttsNarrator');
        const resolvedDur =
          Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : fallbackDurSec;
        emitSpan(resolvedDur);
      },
      cleanupClock: () => {
        if (typeof (audio as any).removeEventListener === 'function') {
          audio.removeEventListener('loadedmetadata', handleDurationResolved);
          audio.removeEventListener('durationchange', handleDurationResolved);
        }
        registerActiveVoiceAudioTimingGetter(null, 'ttsNarrator');
      },
    };
  }

  private clearSpeakerAudioMeter(): void {
    if (this.activeSpeakerLevelInterval) {
      clearInterval(this.activeSpeakerLevelInterval);
      this.activeSpeakerLevelInterval = null;
    }
    try {
      voiceSessionStore.setSpeakerAudioLevel(0);
    } catch {}
  }

  private stopActiveBufferSource(): void {
    this.clearSpeakerAudioMeter();
    if (this.activeBufferSource) {
      try {
        this.activeBufferSource.onended = null;
        this.activeBufferSource.stop();
        this.activeBufferSource.disconnect();
      } catch {}
      this.activeBufferSource = null;
    }
    this.activeBufferStartedAtMs = 0;
    this.activeBufferDurationMs = 0;
  }

  private detachAudioGain(): void {
    this.clearSpeakerAudioMeter();
    if (this.activeGainNode) {
      try {
        this.activeGainNode.disconnect();
      } catch {}
      this.activeGainNode = null;
    }
    if (this.activeAudioContext) {
      try {
        void this.activeAudioContext.close();
      } catch {}
      this.activeAudioContext = null;
    }
  }

  private attachAudioGain(audio: HTMLAudioElement, volume: number): void {
    this.detachAudioGain();
    if (typeof window === 'undefined') return;
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (typeof AudioCtx !== 'function') return;
    try {
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') {
        try {
          void ctx.close();
        } catch {}
        return;
      }
      if (
        typeof ctx.createMediaElementSource !== 'function' ||
        typeof ctx.createGain !== 'function'
      ) {
        try {
          void ctx.close();
        } catch {}
        return;
      }
      const source = ctx.createMediaElementSource(audio);
      const gain = ctx.createGain();
      gain.gain.value = volume;
      source.connect(gain);
      gain.connect(ctx.destination);
      this.activeAudioContext = ctx;
      this.activeGainNode = gain;
    } catch {
      this.detachAudioGain();
    }
  }

  private finalizeRampingAudio(): void {
    if (this.rampStepInterval) {
      clearInterval(this.rampStepInterval);
      this.rampStepInterval = null;
    }
    if (this.rampFinishTimer) {
      clearTimeout(this.rampFinishTimer);
      this.rampFinishTimer = null;
    }
    if (this.rampingAudio) {
      try {
        this.rampingAudio.pause();
        this.rampingAudio.currentTime = 0;
        this.rampingAudio.src = '';
      } catch {}
      this.rampingAudio = null;
    }
    if (this.rampingAudioUrl) {
      try {
        URL.revokeObjectURL(this.rampingAudioUrl);
      } catch {}
      this.rampingAudioUrl = null;
    }
    if (this.rampingBufferSource) {
      try {
        this.rampingBufferSource.onended = null;
        this.rampingBufferSource.stop();
        this.rampingBufferSource.disconnect();
      } catch {}
      this.rampingBufferSource = null;
    }
    if (this.rampingGainNode) {
      try {
        this.rampingGainNode.disconnect();
      } catch {}
      this.rampingGainNode = null;
    }
    if (this.rampingAudioContext) {
      try {
        void this.rampingAudioContext.close();
      } catch {}
      this.rampingAudioContext = null;
    }
  }

  private resolveActiveInterrupts(): void {
    if (this.activeInterruptResolvers.size === 0) return;
    const resolvers = Array.from(this.activeInterruptResolvers);
    this.activeInterruptResolvers.clear();
    for (const resolve of resolvers) {
      try {
        resolve();
      } catch {}
    }
  }

  public registerActiveLlmAbort(controller: AbortController): () => void {
    this.activeLlmAbortControllers.add(controller);
    return () => {
      this.activeLlmAbortControllers.delete(controller);
    };
  }

  private abortActiveLlmStreams(): void {
    if (this.activeLlmAbortControllers.size === 0) return;
    const controllers = Array.from(this.activeLlmAbortControllers);
    this.activeLlmAbortControllers.clear();
    for (const ctrl of controllers) {
      try {
        if (!ctrl.signal.aborted) {
          ctrl.abort(new Error('Barge-in aborted active LLM stream'));
        }
      } catch {}
    }
  }

  public closePersistentTtsSocket(): void {
    if (this.persistentWsKeepAlive) {
      clearInterval(this.persistentWsKeepAlive);
      this.persistentWsKeepAlive = null;
    }
    const rejectors = Array.from(this.persistentWsRejectors);
    this.persistentWsRejectors.clear();
    for (const reject of rejectors) {
      try {
        reject(new Error('Persistent TTS socket closed'));
      } catch {}
    }
    if (this.persistentWs) {
      const ws = this.persistentWs;
      this.persistentWs = null;
      this.persistentWsKey = '';
      try {
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ text: '' }));
        }
      } catch {}
      try {
        ws.close(1000, 'Session closed');
      } catch {}
    }
  }

  private abortPersistentWsTurn(): void {
    if (this.persistentWsRejectors.size > 0) {
      const rejectors = Array.from(this.persistentWsRejectors);
      this.persistentWsRejectors.clear();
      for (const reject of rejectors) {
        try {
          const err = new Error('TTS stream interrupted');
          err.name = 'AbortError';
          reject(err);
        } catch {}
      }
    }
    if (this.persistentWs) {
      // Close and clear so stale trailing audio frames from the aborted generation cannot leak.
      this.closePersistentTtsSocket();
    }
  }

  private ownedAgentDuckHold = false;

  private acquireAgentSpeakingDuck(): void {
    this.ownedAgentDuckHold = true;
    void acquireAudioDuckingHold('agent_speaking', { suppressCue: true });
  }

  private releaseAgentSpeakingDuck(): void {
    if (!this.ownedAgentDuckHold && !isAudioDuckingHoldActive('agent_speaking')) return;
    this.ownedAgentDuckHold = false;
    void releaseAudioDuckingHold('agent_speaking', { suppressCue: true });
  }

  public stop(): void {
    this.stopInternal(true);
  }

  private stopInternal(releaseDuck: boolean): void {
    this.generation++;
    this.abortActiveLlmStreams();
    this.abortPersistentWsTurn();
    this.captureInterruptedPlayback();
    this.finalizeRampingAudio();
    this.stopActiveBufferSource();
    this.detachAudioGain();
    registerActiveVoiceAudioTimingGetter(null, 'ttsNarrator');
    if (releaseDuck) {
      this.releaseAgentSpeakingDuck();
    }
    if (this.activeAbortController) {
      try {
        this.activeAbortController.abort();
      } catch {}
      this.activeAbortController = null;
    }
    if (this.activeAudio) {
      try {
        this.activeAudio.pause();
        this.activeAudio.currentTime = 0;
        this.activeAudio.src = '';
      } catch {}
      this.activeAudio = null;
    }
    if (this.activeAudioUrl) {
      try {
        URL.revokeObjectURL(this.activeAudioUrl);
      } catch {}
      this.activeAudioUrl = null;
    }
    if (this.safetyTimer) {
      clearTimeout(this.safetyTimer);
      this.safetyTimer = null;
    }
    if (this.keepAliveInterval) {
      clearInterval(this.keepAliveInterval);
      this.keepAliveInterval = null;
    }
    this.speaking = false;
    this.activeUtterance = null;
    this.resolveActiveInterrupts();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {}
    }
  }

  /**
   * Interrupts TTS playback immediately logically, applying a smooth `rampMs` (default 20ms)
   * volume/gain fade-out on active audio before pausing, and returns the exact heard prefix
   * (`playedText`) and elapsed audio timestamp (`audioEndMs`).
   */
  public stopWithRamp(rampMs: number = 20): InterruptedPlaybackInfo {
    this.generation++;
    this.abortActiveLlmStreams();
    this.abortPersistentWsTurn();
    const info = this.captureInterruptedPlayback();
    this.finalizeRampingAudio();
    this.releaseAgentSpeakingDuck();
    registerActiveVoiceAudioTimingGetter(null, 'ttsNarrator');

    if (this.activeAbortController) {
      try {
        this.activeAbortController.abort();
      } catch {}
      this.activeAbortController = null;
    }
    if (this.safetyTimer) {
      clearTimeout(this.safetyTimer);
      this.safetyTimer = null;
    }
    if (this.keepAliveInterval) {
      clearInterval(this.keepAliveInterval);
      this.keepAliveInterval = null;
    }
    this.speaking = false;
    this.activeUtterance = null;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {}
    }

    const audio = this.activeAudio;
    const audioUrl = this.activeAudioUrl;
    const gainNode = this.activeGainNode;
    const audioCtx = this.activeAudioContext;
    const bufSource = this.activeBufferSource;
    this.activeAudio = null;
    this.activeAudioUrl = null;
    this.activeGainNode = null;
    this.activeAudioContext = null;
    this.activeBufferSource = null;
    this.activeBufferStartedAtMs = 0;
    this.activeBufferDurationMs = 0;
    this.clearSpeakerAudioMeter();
    this.resolveActiveInterrupts();

    if ((audio || bufSource) && rampMs > 0) {
      const safeRampMs = Math.max(4, Math.min(200, Math.round(rampMs)));
      this.rampingAudio = audio;
      this.rampingAudioUrl = audioUrl;
      this.rampingGainNode = gainNode;
      this.rampingAudioContext = audioCtx;
      this.rampingBufferSource = bufSource;

      if (gainNode && audioCtx) {
        try {
          const now = audioCtx.currentTime ?? 0;
          const gainParam = gainNode.gain;
          if (typeof gainParam.setValueAtTime === 'function') {
            gainParam.setValueAtTime(gainParam.value ?? 1, now);
          }
          if (typeof gainParam.linearRampToValueAtTime === 'function') {
            gainParam.linearRampToValueAtTime(0, now + safeRampMs / 1000);
          } else {
            gainParam.value = 0;
          }
        } catch {}
      }

      if (audio) {
        const startVolume = typeof audio.volume === 'number' ? Math.max(0, Math.min(1, audio.volume)) : 1;
        const steps = 4;
        const stepMs = Math.max(1, Math.floor(safeRampMs / steps));
        let stepIndex = 0;
        this.rampStepInterval = setInterval(() => {
          stepIndex += 1;
          const ratio = Math.max(0, 1 - stepIndex / steps);
          try {
            audio.volume = startVolume * ratio;
          } catch {}
          if (stepIndex >= steps && this.rampStepInterval) {
            clearInterval(this.rampStepInterval);
            this.rampStepInterval = null;
          }
        }, stepMs);
      }

      this.rampFinishTimer = setTimeout(() => {
        this.finalizeRampingAudio();
      }, safeRampMs);
    } else {
      if (bufSource) {
        try {
          bufSource.onended = null;
          bufSource.stop();
          bufSource.disconnect();
        } catch {}
      }
      if (audio) {
        try {
          audio.pause();
          audio.currentTime = 0;
          audio.src = '';
        } catch {}
      }
      if (audioUrl) {
        try {
          URL.revokeObjectURL(audioUrl);
        } catch {}
      }
      this.detachAudioGain();
    }

    return info;
  }

  public pause(): void {
    if (this.activeAudio) {
      try {
        this.activeAudio.pause();
      } catch {}
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.pause();
      } catch {}
    }
  }

  public resume(): void {
    if (this.activeAudio) {
      try {
        this.activeAudio.play();
      } catch {}
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.resume();
      } catch {}
    }
  }

  public createStreamingQueue(optionsOrLang: TTSOptions | string = {}): SpeechSentenceQueue {
    const options: TTSOptions =
      typeof optionsOrLang === 'string' ? { lang: optionsOrLang } : optionsOrLang;
    // Reset any prior audio and release any previous hold; acquire once a sentence actually starts
    this.stopInternal(true);
    this.resetTurnPlaybackState(true);
    const streamGen = this.generation;
    let firstNotified = false;

    return new SpeechSentenceQueue({
      onFirstSentence: () => {
        if (!firstNotified) {
          firstNotified = true;
          this.acquireAgentSpeakingDuck();
          options.onStart?.();
        }
      },
      speakSentence: async (sentence, index) => {
        if (this.generation !== streamGen) return;
        this.acquireAgentSpeakingDuck();
        await this.speakSentenceWithoutReset(sentence, {
          ...options,
          onStart: index === 0 && !firstNotified ? options.onStart : undefined,
          onEnd: undefined,
        }, streamGen);
      },
      onComplete: () => {
        if (this.generation === streamGen) {
          this.resetTurnPlaybackState(true);
          this.releaseAgentSpeakingDuck();
          options.onEnd?.();
        }
      },
      onAbort: () => {
        if (this.generation === streamGen) {
          this.stopInternal(true);
        }
      },
      onError: (err) => {
        if (this.generation === streamGen) {
          this.releaseAgentSpeakingDuck();
        }
        options.onError?.(err);
      },
    });
  }

  private resolveTtsEngineAndKeySync(
    options: TTSOptions,
    overrideConfig?: any
  ): {
    engine: 'browser' | 'elevenlabs';
    apiKey: string;
    config: any;
    needsVaultSync: boolean;
  } {
    let config: any = overrideConfig ?? null;
    if (!config) {
      try {
        config = loadOperatorConfig();
      } catch {}
    }

    const explicitBrowser =
      options.engine === 'browser' ||
      (options.engine === undefined &&
        config?.ttsEngine === 'browser' &&
        config?.ttsEngineExplicit === true);

    const apiKey = (options.elevenlabsApiKey || config?.elevenlabsApiKey || '').trim();
    const isTauri =
      typeof window !== 'undefined' &&
      Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__);

    const needsVaultSync =
      !explicitBrowser &&
      !apiKey &&
      (isTauri || options.engine === 'elevenlabs' || config?.ttsEngine === 'elevenlabs');

    const engine: 'browser' | 'elevenlabs' =
      !explicitBrowser && apiKey.length > 0
        ? 'elevenlabs'
        : options.engine || config?.ttsEngine || 'browser';

    return { engine, apiKey, config, needsVaultSync };
  }

  private emitTtsErrorTrace(
    options: TTSOptions,
    stage: 'ws' | 'http' | 'playback',
    err: unknown,
    fallbackEngine?: string
  ): void {
    try {
      const msg = err instanceof Error ? err.message : String(err || 'TTS error');
      emitTrace({
        turnId: options.turnId || 'tts',
        ev: 'tts.error',
        engine: stage === 'ws' ? 'elevenlabs_ws' : 'elevenlabs_http',
        stage,
        error: msg.slice(0, 320),
        fallbackEngine,
      });
    } catch {}
  }

  private notifyActiveVoiceFallback(err: unknown): { reason: string; statusCode?: number } {
    const reason = err instanceof Error ? err.message : String(err || 'ElevenLabs unavailable');
    const statusCode =
      err instanceof ElevenLabsHttpError
        ? err.statusCode
        : typeof (err as any)?.statusCode === 'number'
          ? (err as any).statusCode
          : undefined;
    try {
      const snap = voiceSessionStore.getSnapshot();
      if (snap.phase === 'active' && !snap.voiceError?.openPrivacySettings) {
        voiceSessionStore.setVoiceError({
          message: `ElevenLabs no disponible (${statusCode ? `HTTP ${statusCode}` : 'conexión'}). Usando voz local temporalmente.`,
          at: Date.now(),
          retryable: true,
        });
      }
    } catch {}
    return { reason, statusCode };
  }

  private async speakSentenceWithoutReset(
    text: string,
    options: TTSOptions,
    myGen: number
  ): Promise<void> {
    if (this.generation !== myGen) return;
    const sanitized = sanitizeReply(text, '', 2000);
    const textToSpeak = cleanTextForSpeech(sanitized);
    if (!textToSpeak) return;

    let resolved = this.resolveTtsEngineAndKeySync(options);
    if (resolved.needsVaultSync) {
      try {
        const hydrated = await syncNativeCredentialsWithVault();
        resolved = this.resolveTtsEngineAndKeySync(options, hydrated);
      } catch {}
      if (this.generation !== myGen) return;
    }

    let fallbackMeta: { reason: string; statusCode?: number } | undefined;
    if (resolved.engine === 'elevenlabs' && resolved.apiKey.length > 0) {
      try {
        await this.speakElevenLabs(
          textToSpeak,
          { ...options, onError: undefined },
          resolved.config,
          myGen
        );
        return;
      } catch (err: any) {
        if (this.generation !== myGen || err?.name === 'AbortError' || err?.code === 20) {
          return;
        }
        this.emitTtsErrorTrace(options, 'http', err, 'browser');
        fallbackMeta = this.notifyActiveVoiceFallback(err);
        console.warn(
          '[TTSNarrator] Error en ElevenLabs TTS streaming (queue), activando fallback a voz nativa:',
          err
        );
      }
    }

    if (this.generation !== myGen) return;
    return this.speakBrowser(textToSpeak, options, myGen, fallbackMeta);
  }

  public async speak(text: string, optionsOrLang: TTSOptions | string = {}): Promise<void> {
    const options: TTSOptions =
      typeof optionsOrLang === 'string' ? { lang: optionsOrLang } : optionsOrLang;

    // Cancel any previous speech and record generation without flickering the audio duck hold
    this.stopInternal(false);
    this.resetTurnPlaybackState(true);
    const myGen = this.generation;

    // Sanitize to prevent prompt echo, code fences or noise from reaching TTS
    const sanitized = sanitizeReply(text, '', 2000);
    const textToSpeak = cleanTextForSpeech(sanitized);
    if (!textToSpeak) {
      this.releaseAgentSpeakingDuck();
      return;
    }

    this.acquireAgentSpeakingDuck();
    try {
      let resolved = this.resolveTtsEngineAndKeySync(options);
      if (resolved.needsVaultSync) {
        try {
          const hydrated = await syncNativeCredentialsWithVault();
          resolved = this.resolveTtsEngineAndKeySync(options, hydrated);
        } catch {}
        if (this.generation !== myGen) return;
      }

      let fallbackMeta: { reason: string; statusCode?: number } | undefined;
      if (resolved.engine === 'elevenlabs' && resolved.apiKey.length > 0) {
        try {
          // Suppress caller onError during ElevenLabs attempt so playback/stream failures
          // fall back cleanly to speakBrowser without prematurely re-arming the mic or calling stop().
          await this.speakElevenLabs(
            textToSpeak,
            { ...options, onError: undefined },
            resolved.config,
            myGen
          );
          if (this.generation === myGen) {
            this.resetTurnPlaybackState(true);
          }
          return;
        } catch (err: any) {
          // If interrupted, stopped by user, or superseded, NEVER fall back to local voice!
          if (
            this.generation !== myGen ||
            err?.name === 'AbortError' ||
            err?.code === 20 ||
            (typeof err?.message === 'string' &&
              (err.message.includes('interrupted') ||
                err.message.includes('abort') ||
                err.message.includes('pause')))
          ) {
            return;
          }
          this.emitTtsErrorTrace(options, 'http', err, 'browser');
          fallbackMeta = this.notifyActiveVoiceFallback(err);
          console.warn(
            '[TTSNarrator] Error en ElevenLabs TTS streaming, activando fallback a voz nativa:',
            err
          );
        }
      }

      // Never fall back to browser voice if user requested to stop or interrupt
      if (this.generation !== myGen) {
        return;
      }

      await this.speakBrowser(textToSpeak, options, myGen, fallbackMeta);
      if (this.generation === myGen) {
        this.resetTurnPlaybackState(true);
      }
    } finally {
      if (this.generation === myGen) {
        this.releaseAgentSpeakingDuck();
      }
    }
  }

  private resolveWsFactory(options: TTSOptions): ((url: string) => TtsWebSocketLike) | null {
    if (options.wsFactory) return options.wsFactory;
    if (typeof window !== 'undefined' && typeof (window as any).WebSocket === 'function') {
      const WsCtor = (window as any).WebSocket;
      return (url: string) => new WsCtor(url);
    }
    return null;
  }

  private decodeBase64ToBytes(b64: string): Uint8Array {
    const clean = (b64 || '').trim();
    if (!clean) return new Uint8Array(0);
    if (typeof atob === 'function') {
      const bin = atob(clean);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        out[i] = bin.charCodeAt(i);
      }
      return out;
    }
    const nodeBuffer = (
      globalThis as unknown as { Buffer?: { from: (s: string, enc: string) => Uint8Array } }
    ).Buffer;
    if (nodeBuffer) {
      return new Uint8Array(nodeBuffer.from(clean, 'base64'));
    }
    return new Uint8Array(0);
  }

  private async speakElevenLabsWs(
    textToSpeak: string,
    options: TTSOptions,
    config: any,
    myGen: number,
    wsFactory: (url: string) => TtsWebSocketLike
  ): Promise<void> {
    if (this.generation !== myGen) return;

    const apiKey = (options.elevenlabsApiKey || config?.elevenlabsApiKey || '').trim();
    const voiceId = options.elevenlabsVoiceId || config?.elevenlabsVoiceId || '21m00Tcm4TlvDq8ikWAM';
    const model = options.elevenlabsModel || config?.elevenlabsModel || 'eleven_flash_v2_5';
    const stability = options.elevenlabsStability ?? config?.elevenlabsStability ?? 0.5;
    const similarity = options.elevenlabsSimilarity ?? config?.elevenlabsSimilarity ?? 0.8;
    const speed = clampElevenLabsSpeed(options.rate ?? config?.ttsRate ?? 1.0);

    const wsKey = `${voiceId}::${model}::${apiKey}`;
    const httpBase = resolveElevenLabsBaseUrl(options);
    const wsBase = httpBase.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
    const wsUrl = `${wsBase}/v1/text-to-speech/${encodeURIComponent(
      voiceId
    )}/stream-input?model_id=${encodeURIComponent(model)}&output_format=mp3_44100_128`;

    if (this.persistentWs && this.persistentWsKey !== wsKey) {
      this.closePersistentTtsSocket();
    }

    const ensureSocketOpen = async (): Promise<TtsWebSocketLike> => {
      if (this.persistentWs && this.persistentWs.readyState === 1) {
        return this.persistentWs;
      }
      if (this.persistentWs) {
        // Never reuse a stalled CONNECTING (0) or CLOSING/CLOSED socket.
        this.closePersistentTtsSocket();
      }

      const ws = wsFactory(wsUrl);
      this.persistentWs = ws;
      this.persistentWsKey = wsKey;

      if (ws.readyState === 1) {
        try {
          ws.send(
            JSON.stringify({
              text: ' ',
              voice_settings: { stability, similarity_boost: similarity, speed },
              xi_api_key: apiKey,
            })
          );
        } catch (err) {
          this.closePersistentTtsSocket();
          throw err;
        }
      } else {
        await new Promise<void>((resolve, reject) => {
          let settled = false;
          const finish = (fn: () => void) => {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            this.persistentWsRejectors.delete(onHandshakeAbort);
            fn();
          };
          const onHandshakeAbort = (err: Error) => {
            finish(() => {
              this.closePersistentTtsSocket();
              reject(err);
            });
          };
          this.persistentWsRejectors.add(onHandshakeAbort);

          const timeout = setTimeout(() => {
            finish(() => {
              this.closePersistentTtsSocket();
              reject(new Error('ElevenLabs WS connect timeout'));
            });
          }, 4000);
          ws.onopen = () => {
            finish(() => {
              try {
                ws.send(
                  JSON.stringify({
                    text: ' ',
                    voice_settings: { stability, similarity_boost: similarity, speed },
                    xi_api_key: apiKey,
                  })
                );
                resolve();
              } catch (err) {
                this.closePersistentTtsSocket();
                reject(err);
              }
            });
          };
          ws.onerror = (err) => {
            finish(() => {
              this.closePersistentTtsSocket();
              reject(err instanceof Error ? err : new Error('ElevenLabs WS connect error'));
            });
          };
          ws.onclose = () => {
            finish(() => {
              if (this.persistentWs === ws) {
                this.persistentWs = null;
                this.persistentWsKey = '';
              }
              reject(new Error('ElevenLabs WS closed before open'));
            });
          };
        });
      }

      if (!this.persistentWsKeepAlive) {
        this.persistentWsKeepAlive = setInterval(() => {
          try {
            if (this.persistentWs && this.persistentWs.readyState === 1 && !this.speaking) {
              this.persistentWs.send(JSON.stringify({ text: ' ' }));
            }
          } catch {}
        }, 15_000);
      }

      return ws;
    };

    const ws = await ensureSocketOpen();
    if (this.generation !== myGen) return;

    this.beginUtteranceTracking(textToSpeak, speed);

    const audioChunks: Uint8Array[] = [];
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let idleFlushTimer: ReturnType<typeof setTimeout> | null = null;
      let firstAudioTimer: ReturnType<typeof setTimeout> | null = null;
      const clearTimers = () => {
        clearTimeout(hardTimeout);
        if (firstAudioTimer) {
          clearTimeout(firstAudioTimer);
          firstAudioTimer = null;
        }
        if (idleFlushTimer) {
          clearTimeout(idleFlushTimer);
          idleFlushTimer = null;
        }
      };

      // Fail fast (6s) only if no first audio chunk ever arrives; once streaming starts,
      // idleFlushTimer completes the turn and hardTimeout provides a generous 30s safety cap.
      firstAudioTimer = setTimeout(() => {
        if (!settled && audioChunks.length === 0) {
          settled = true;
          clearTimers();
          this.persistentWsRejectors.delete(onAbortReject);
          this.closePersistentTtsSocket();
          reject(new Error('ElevenLabs WS synthesis timeout'));
        }
      }, 6_000);

      const hardTimeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          clearTimers();
          this.persistentWsRejectors.delete(onAbortReject);
          this.closePersistentTtsSocket();
          if (audioChunks.length > 0) {
            resolve();
          } else {
            reject(new Error('ElevenLabs WS synthesis timeout'));
          }
        }
      }, 30_000);

      const onAbortReject = (err: Error) => {
        if (!settled) {
          settled = true;
          clearTimers();
          this.persistentWsRejectors.delete(onAbortReject);
          reject(err);
        }
      };
      this.persistentWsRejectors.add(onAbortReject);

      ws.onmessage = (ev) => {
        if (settled || this.generation !== myGen) return;
        try {
          const payload = typeof ev.data === 'string' ? JSON.parse(ev.data) : null;
          if (!payload) return;
          if (payload.error) {
            settled = true;
            clearTimers();
            this.persistentWsRejectors.delete(onAbortReject);
            this.closePersistentTtsSocket();
            reject(new Error(String(payload.error)));
            return;
          }
          if (typeof payload.audio === 'string' && payload.audio.length > 0) {
            const bytes = this.decodeBase64ToBytes(payload.audio);
            if (bytes.length > 0) {
              audioChunks.push(bytes);
              if (firstAudioTimer) {
                clearTimeout(firstAudioTimer);
                firstAudioTimer = null;
              }
              if (idleFlushTimer) clearTimeout(idleFlushTimer);
              idleFlushTimer = setTimeout(() => {
                if (!settled) {
                  settled = true;
                  clearTimers();
                  this.persistentWsRejectors.delete(onAbortReject);
                  resolve();
                }
              }, 650);
            }
          }
          if (payload.isFinal || payload.is_final) {
            settled = true;
            clearTimers();
            this.persistentWsRejectors.delete(onAbortReject);
            resolve();
          }
        } catch {
          // ignore malformed WS frames
        }
      };

      ws.onerror = (err) => {
        if (!settled) {
          settled = true;
          clearTimers();
          this.persistentWsRejectors.delete(onAbortReject);
          this.closePersistentTtsSocket();
          reject(err instanceof Error ? err : new Error('ElevenLabs WS error'));
        }
      };

      ws.onclose = () => {
        if (this.persistentWs === ws) {
          this.persistentWs = null;
          this.persistentWsKey = '';
        }
        if (!settled) {
          settled = true;
          clearTimers();
          this.persistentWsRejectors.delete(onAbortReject);
          if (audioChunks.length > 0) {
            resolve();
          } else {
            reject(new Error('ElevenLabs WS closed prematurely'));
          }
        }
      };

      try {
        ws.send(
          JSON.stringify({
            text: `${textToSpeak} `,
            try_trigger_generation: true,
            flush: true,
          })
        );
      } catch (sendErr) {
        settled = true;
        clearTimers();
        this.persistentWsRejectors.delete(onAbortReject);
        this.closePersistentTtsSocket();
        reject(sendErr instanceof Error ? sendErr : new Error('ElevenLabs WS send error'));
      }
    });

    if (this.generation !== myGen) return;
    if (audioChunks.length === 0) {
      this.closePersistentTtsSocket();
      throw new Error('ElevenLabs WS produced empty audio');
    }

    const totalLen = audioChunks.reduce((sum, c) => sum + c.length, 0);
    const merged = new Uint8Array(totalLen);
    let offset = 0;
    for (const chunk of audioChunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }

    return this.playAudioBlob(
      new Blob([merged as unknown as BlobPart], { type: 'audio/mpeg' }),
      textToSpeak,
      options,
      myGen,
      'elevenlabs_ws',
      model,
      200,
      merged.byteLength
    );
  }

  private emitTtsFirstAudioTelemetry(
    options: TTSOptions,
    engine: 'elevenlabs_ws' | 'elevenlabs_http' | 'elevenlabs_proxy',
    model: string,
    statusCode: number | undefined,
    byteLength: number | undefined
  ): void {
    recordTtsPlaybackProbe({
      engine,
      model,
      statusCode,
      byteLength,
      ts: Date.now(),
    });
    const firstAudioTs = Date.now();
    options.onFirstAudio?.();
    if (options.turnId) {
      try {
        const t0 = options.sttFinalizedAt ?? options.turnStartedAt;
        const ledgerEngine = engine === 'elevenlabs_ws' ? 'elevenlabs_ws' : 'elevenlabs_http';
        runLedger.recordVoiceClassification(options.turnId, {
          ttsEngine: ledgerEngine,
        });
        runLedger.recordVoiceMilestones(options.turnId, {
          firstAudioAt: firstAudioTs,
        });
        emitTrace({
          turnId: options.turnId,
          ev: 'tts.first_audio',
          engine: ledgerEngine,
          firstAudioAt: firstAudioTs,
          ttfaMs: t0 ? Math.max(0, firstAudioTs - t0) : undefined,
        });
      } catch {}
    }
  }

  private async playEncodedAudioBytes(
    bytes: Uint8Array,
    contentType: string,
    textToSpeak: string,
    options: TTSOptions,
    myGen: number,
    engine: 'elevenlabs_http' | 'elevenlabs_proxy',
    model: string,
    statusCode: number,
    controller: AbortController
  ): Promise<void> {
    if (this.generation !== myGen || controller.signal.aborted) return;

    const webAudioOk = await this.playBytesViaWebAudio(
      bytes,
      textToSpeak,
      options,
      myGen,
      engine,
      model,
      statusCode,
      controller
    );
    if (webAudioOk) return;

    if (this.generation !== myGen || controller.signal.aborted) return;
    const blob = new Blob([bytes as unknown as BlobPart], {
      type: contentType || 'audio/mpeg',
    });
    return this.playAudioBlob(
      blob,
      textToSpeak,
      options,
      myGen,
      engine,
      model,
      statusCode,
      bytes.byteLength,
      controller
    );
  }

  private async playBytesViaWebAudio(
    bytes: Uint8Array,
    textToSpeak: string,
    options: TTSOptions,
    myGen: number,
    engine: 'elevenlabs_http' | 'elevenlabs_proxy',
    model: string,
    statusCode: number,
    controller: AbortController
  ): Promise<boolean> {
    if (typeof window === 'undefined') return false;
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (typeof AudioCtx !== 'function') return false;

    let ctx: AudioContext | null = null;
    try {
      ctx = new AudioCtx();
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        await Promise.race([
          ctx.resume().catch(() => {}),
          new Promise<void>((r) => setTimeout(r, 80)),
        ]);
      }
      if (
        ctx.state === 'suspended' ||
        typeof ctx.decodeAudioData !== 'function' ||
        typeof ctx.createBufferSource !== 'function' ||
        typeof ctx.createGain !== 'function'
      ) {
        try {
          void ctx.close();
        } catch {}
        return false;
      }

      const rawCopy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      const decoded = await ctx.decodeAudioData(rawCopy);
      if (this.generation !== myGen || controller.signal.aborted) {
        try {
          void ctx.close();
        } catch {}
        return true;
      }

      const source = ctx.createBufferSource();
      source.buffer = decoded;
      const gain = ctx.createGain();
      gain.gain.value = options.volume ?? 1.0;

      const analyser = typeof ctx.createAnalyser === 'function' ? ctx.createAnalyser() : null;
      if (analyser) {
        analyser.fftSize = 256;
        source.connect(analyser);
        analyser.connect(gain);
      } else {
        source.connect(gain);
      }
      gain.connect(ctx.destination);

      this.detachAudioGain();
      this.stopActiveBufferSource();
      this.activeAudioContext = ctx;
      this.activeGainNode = gain;
      this.activeBufferSource = source;
      this.activeBufferDurationMs = Math.round((decoded.duration || 0) * 1000);
      this.activeBufferStartedAtMs = Date.now();

      if (analyser) {
        const buf = new Uint8Array(analyser.fftSize || 256);
        this.activeSpeakerLevelInterval = setInterval(() => {
          if (this.generation !== myGen || this.activeBufferSource !== source) return;
          try {
            analyser.getByteTimeDomainData(buf);
            let sumSq = 0;
            for (let i = 0; i < buf.length; i++) {
              const centered = (buf[i] - 128) / 128;
              sumSq += centered * centered;
            }
            const rms = Math.min(1, Math.sqrt(sumSq / buf.length) * 2.4);
            voiceSessionStore.setSpeakerAudioLevel(rms);
          } catch {}
        }, 50);
      }

      await new Promise<void>((resolve) => {
        let finished = false;
        let onInterruptResolve: (() => void) | null = null;
        const cleanup = () => {
          if (finished) return;
          finished = true;
          this.speaking = false;
          registerActiveVoiceAudioTimingGetter(null, 'ttsNarrator');
          if (onInterruptResolve) {
            this.activeInterruptResolvers.delete(onInterruptResolve);
            onInterruptResolve = null;
          }
          if (this.activeBufferSource === source) {
            this.stopActiveBufferSource();
            this.detachAudioGain();
          } else {
            this.clearSpeakerAudioMeter();
          }
          if (this.activeAbortController === controller) {
            this.activeAbortController = null;
          }
        };

        onInterruptResolve = () => {
          cleanup();
          resolve();
        };
        this.activeInterruptResolvers.add(onInterruptResolve);

        source.onended = () => {
          if (this.generation === myGen) {
            this.markUtteranceCompleted(textToSpeak);
          }
          cleanup();
          options.onEnd?.();
          resolve();
        };

        const startAt = ctx && Number.isFinite(ctx.currentTime) ? ctx.currentTime : 0;
        const rawDurationSec =
          decoded.duration && Number.isFinite(decoded.duration) && decoded.duration > 0
            ? decoded.duration
            : Math.max(0.4, estimateSpeechDurationMs(textToSpeak, options.rate ?? 1) / 1000);
        const bounds =
          decoded.duration && Number.isFinite(decoded.duration) && decoded.duration > 0
            ? detectAudibleSpeechBounds(decoded)
            : null;
        const spanStartAt = startAt + (bounds ? bounds.leadSec : 0);
        const spanEndAt = startAt + (bounds ? bounds.endSec : rawDurationSec);
        const spanDurationSec = Math.max(0.1, spanEndAt - spanStartAt);
        const getCurrentTime = () => getAudibleAudioContextTime(ctx);
        registerActiveVoiceAudioTimingGetter(getCurrentTime, 'ttsNarrator');

        this.speaking = true;
        this.markUtterancePlaybackStarted();
        this.emitTtsFirstAudioTelemetry(options, engine, model, statusCode, bytes.byteLength);
        options.onStart?.();
        source.start(startAt);
        options.onAudioSpan?.({
          startAt: spanStartAt,
          endAt: spanEndAt,
          durationSec: spanDurationSec,
          getCurrentTime,
        });
      });

      return true;
    } catch {
      if (ctx && this.activeAudioContext !== ctx) {
        try {
          void ctx.close();
        } catch {}
      }
      return false;
    }
  }

  private async playAudioBlob(
    blob: Blob,
    textToSpeak: string,
    options: TTSOptions,
    myGen: number,
    engine: 'elevenlabs_ws' | 'elevenlabs_http' | 'elevenlabs_proxy',
    model: string,
    statusCode?: number,
    byteLength?: number,
    controller?: AbortController
  ): Promise<void> {
    if (this.generation !== myGen || controller?.signal.aborted) return;

    if (typeof Audio === 'undefined') {
      this.emitTtsFirstAudioTelemetry(options, engine, model, statusCode, byteLength ?? blob.size);
      options.onStart?.();
      options.onEnd?.();
      return;
    }

    return new Promise<void>((resolve, reject) => {
      if (this.generation !== myGen || controller?.signal.aborted) {
        resolve();
        return;
      }

      const audioUrl = URL.createObjectURL(blob);
      this.activeAudioUrl = audioUrl;
      const audio = new Audio(audioUrl);
      this.activeAudio = audio;
      audio.volume = options.volume ?? 1.0;
      this.attachAudioGain(audio, audio.volume);
      const clockSync = this.bindHtmlAudioClockAndSpan(audio, textToSpeak, options);

      let finished = false;
      let onInterruptResolve: (() => void) | null = null;
      const cleanup = () => {
        if (finished) return;
        finished = true;
        this.speaking = false;
        clockSync.cleanupClock();
        if (onInterruptResolve) {
          this.activeInterruptResolvers.delete(onInterruptResolve);
          onInterruptResolve = null;
        }
        if (this.activeAudio === audio) {
          this.activeAudio = null;
          this.detachAudioGain();
        }
        if (this.activeAudioUrl === audioUrl) {
          try {
            URL.revokeObjectURL(audioUrl);
          } catch {}
          this.activeAudioUrl = null;
        }
        if (controller && this.activeAbortController === controller) {
          this.activeAbortController = null;
        }
      };

      onInterruptResolve = () => {
        cleanup();
        resolve();
      };
      this.activeInterruptResolvers.add(onInterruptResolve);

      audio.onplay = () => {
        if (this.generation !== myGen || controller?.signal.aborted) {
          cleanup();
          try {
            audio.pause();
          } catch {}
          resolve();
          return;
        }
        this.speaking = true;
        this.markUtterancePlaybackStarted();
        this.emitTtsFirstAudioTelemetry(options, engine, model, statusCode, byteLength ?? blob.size);
        clockSync.emitOnPlay();
        options.onStart?.();
      };

      audio.onended = () => {
        if (this.generation === myGen) {
          this.markUtteranceCompleted(textToSpeak);
        }
        cleanup();
        options.onEnd?.();
        resolve();
      };

      audio.onerror = (e) => {
        cleanup();
        if (this.generation !== myGen || controller?.signal.aborted) {
          resolve();
          return;
        }
        reject(e);
      };

      audio.play().catch((playErr) => {
        cleanup();
        if (this.generation !== myGen || controller?.signal.aborted) {
          resolve();
          return;
        }
        reject(playErr);
      });
    });
  }

  private async speakElevenLabs(
    textToSpeak: string,
    options: TTSOptions,
    config: any,
    myGen: number
  ): Promise<void> {
    if (this.generation !== myGen) return;

    const requestedModel = options.elevenlabsModel || config?.elevenlabsModel || 'eleven_flash_v2_5';
    const wsFactory = this.resolveWsFactory(options);
    const hasClientApiKey = Boolean((options.elevenlabsApiKey || config?.elevenlabsApiKey || '').trim());
    const shouldUseWs =
      Boolean(wsFactory) &&
      (Boolean(options.wsFactory) ||
        (!isTauriEnvironment() &&
          hasClientApiKey &&
          supportsElevenLabsStreamInputWs(requestedModel)));
    if (wsFactory && shouldUseWs) {
      try {
        await this.speakElevenLabsWs(textToSpeak, options, config, myGen, wsFactory);
        return;
      } catch (wsErr: any) {
        this.closePersistentTtsSocket();
        if (this.generation !== myGen || wsErr?.name === 'AbortError') {
          return;
        }
        this.emitTtsErrorTrace(options, 'ws', wsErr, 'elevenlabs_http');
        console.warn('[TTSNarrator] ElevenLabs WS stream-input falló, degradando a HTTP /stream:', wsErr);
      }
    }

    const apiKey = (options.elevenlabsApiKey || config?.elevenlabsApiKey || '').trim();
    const voiceId = options.elevenlabsVoiceId || config?.elevenlabsVoiceId || '21m00Tcm4TlvDq8ikWAM';
    const stability = options.elevenlabsStability ?? config?.elevenlabsStability ?? 0.5;
    const similarity = options.elevenlabsSimilarity ?? config?.elevenlabsSimilarity ?? 0.8;
    const speed = clampElevenLabsSpeed(options.rate ?? config?.ttsRate ?? 1.0);
    const baseUrl = resolveElevenLabsBaseUrl(options);

    this.beginUtteranceTracking(textToSpeak, speed);

    const controller = new AbortController();
    this.activeAbortController = controller;

    const url = `${baseUrl}/v1/text-to-speech/${encodeURIComponent(
      voiceId
    )}/stream?output_format=mp3_44100_128`;

    const synthesizeAttempt = async (attemptModel: string): Promise<void> => {
      if (this.generation !== myGen || controller.signal.aborted) return;

      const payloadJson = JSON.stringify({
        text: textToSpeak,
        model_id: attemptModel,
        voice_settings: {
          stability,
          similarity_boost: similarity,
          speed,
        },
      });

      const forceFetchTts =
        typeof window !== 'undefined' && Boolean((window as any).__KITE_TEST_USE_FETCH_TTS__);

      if (isTauriEnvironment() && !forceFetchTts) {
        let proxyHandled = false;
        let proxyResp: Awaited<ReturnType<typeof proxyOperatorHttpBytes>> | null = null;
        try {
          proxyResp = await proxyOperatorHttpBytes({
            url,
            method: 'POST',
            credentialProvider: 'elevenlabs',
            headers: {
              'Content-Type': 'application/json',
              'xi-api-key': apiKey,
            },
            body: payloadJson,
            timeoutSecs: 30,
          });
          proxyHandled = true;
        } catch (ipcErr: any) {
          const msg = ipcErr instanceof Error ? ipcErr.message : String(ipcErr || '');
          if (!/unknown command|not found/i.test(msg)) {
            throw ipcErr;
          }
        }

        if (this.generation !== myGen || controller.signal.aborted) return;

        if (proxyHandled && proxyResp) {
          if (proxyResp.success && typeof proxyResp.bodyBase64 === 'string') {
            const bytes = this.decodeBase64ToBytes(proxyResp.bodyBase64);
            if (bytes.byteLength === 0) {
              throw new Error('ElevenLabs proxy devolvió audio vacío');
            }
            return this.playEncodedAudioBytes(
              bytes,
              proxyResp.contentType || 'audio/mpeg',
              textToSpeak,
              options,
              myGen,
              'elevenlabs_proxy',
              attemptModel,
              proxyResp.status || 200,
              controller
            );
          }

          if (typeof proxyResp.status === 'number' && proxyResp.status > 0) {
            const detail = String(proxyResp.body || proxyResp.error || 'Error').trim().slice(0, 220);
            throw new ElevenLabsHttpError(proxyResp.status, detail);
          }
          throw new Error(proxyResp.error || 'ElevenLabs proxy request failed');
        }
      }

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'xi-api-key': apiKey,
        },
        body: payloadJson,
        signal: controller.signal,
      });

      if (this.generation !== myGen || controller.signal.aborted) return;

      if (!res.ok) {
        let detail = '';
        try {
          detail = (await res.text()).trim().slice(0, 220);
        } catch {}
        throw new ElevenLabsHttpError(res.status, detail || res.statusText || 'Error');
      }

      const canStream =
        typeof MediaSource !== 'undefined' &&
        typeof MediaSource.isTypeSupported === 'function' &&
        MediaSource.isTypeSupported('audio/mpeg') &&
        Boolean(res.body && typeof res.body.getReader === 'function');

      if (canStream && res.body) {
        return new Promise<void>((resolve, reject) => {
          const mediaSource = new MediaSource();
          const audioUrl = URL.createObjectURL(mediaSource);
          this.activeAudioUrl = audioUrl;
          const audio = new Audio(audioUrl);
          this.activeAudio = audio;
          audio.volume = options.volume ?? 1.0;
          this.attachAudioGain(audio, audio.volume);
          const clockSync = this.bindHtmlAudioClockAndSpan(audio, textToSpeak, options);

          let finished = false;
          let onInterruptResolve: (() => void) | null = null;
          const cleanup = () => {
            if (finished) return;
            finished = true;
            this.speaking = false;
            clockSync.cleanupClock();
            if (onInterruptResolve) {
              this.activeInterruptResolvers.delete(onInterruptResolve);
              onInterruptResolve = null;
            }
            if (this.activeAudio === audio) {
              this.activeAudio = null;
              this.detachAudioGain();
            }
            if (this.activeAudioUrl === audioUrl) {
              try {
                URL.revokeObjectURL(audioUrl);
              } catch {}
              this.activeAudioUrl = null;
            }
            if (this.activeAbortController === controller) {
              this.activeAbortController = null;
            }
          };

          onInterruptResolve = () => {
            cleanup();
            resolve();
          };
          this.activeInterruptResolvers.add(onInterruptResolve);

          audio.onplay = () => {
            if (this.generation !== myGen || controller.signal.aborted) {
              cleanup();
              try {
                audio.pause();
              } catch {}
              resolve();
              return;
            }
            this.speaking = true;
            this.markUtterancePlaybackStarted();
            this.emitTtsFirstAudioTelemetry(options, 'elevenlabs_http', attemptModel, 200, undefined);
            clockSync.emitOnPlay();
            options.onStart?.();
          };

          audio.onended = () => {
            if (this.generation === myGen) {
              this.markUtteranceCompleted(textToSpeak);
            }
            cleanup();
            options.onEnd?.();
            resolve();
          };

          audio.onerror = (e) => {
            cleanup();
            if (this.generation !== myGen || controller.signal.aborted) {
              resolve();
              return;
            }
            reject(e);
          };

          mediaSource.addEventListener('sourceopen', async () => {
            if (this.generation !== myGen || controller.signal.aborted) {
              cleanup();
              resolve();
              return;
            }

            let sourceBuffer: SourceBuffer;
            try {
              sourceBuffer = mediaSource.addSourceBuffer('audio/mpeg');
            } catch (sbErr) {
              cleanup();
              reject(
                sbErr instanceof Error ? sbErr : new Error('MediaSource addSourceBuffer failed')
              );
              return;
            }

            const reader = res.body!.getReader();
            let startedPlayback = false;
            const queue: Uint8Array[] = [];
            let isAppending = false;
            let readerDone = false;

            const pump = () => {
              if (isAppending || queue.length === 0 || !sourceBuffer || mediaSource.readyState !== 'open') return;
              const chunk = queue.shift()!;
              try {
                isAppending = true;
                sourceBuffer.appendBuffer(chunk as unknown as BufferSource);
              } catch {
                isAppending = false;
              }
            };

            sourceBuffer.addEventListener('updateend', () => {
              isAppending = false;
              if (!startedPlayback && audio.paused) {
                startedPlayback = true;
                void audio.play().catch((playErr) => {
                  if (this.generation === myGen && !controller.signal.aborted) {
                    cleanup();
                    reject(playErr);
                  }
                });
              }
              if (queue.length > 0) {
                pump();
              } else if (readerDone && mediaSource.readyState === 'open') {
                try {
                  mediaSource.endOfStream();
                } catch {}
              }
            });

            try {
              while (true) {
                if (finished || this.generation !== myGen || controller.signal.aborted) {
                  try {
                    void reader.cancel();
                  } catch {}
                  cleanup();
                  resolve();
                  return;
                }
                const { done, value } = await reader.read();
                if (done) {
                  readerDone = true;
                  if (!isAppending && queue.length === 0 && mediaSource.readyState === 'open') {
                    try {
                      mediaSource.endOfStream();
                    } catch {}
                  }
                  break;
                }
                if (value && value.length > 0) {
                  queue.push(value);
                  pump();
                }
              }
            } catch (readErr) {
              if (this.generation === myGen && !controller.signal.aborted) {
                cleanup();
                reject(readErr);
              }
            }
          });
        });
      }

      const blob = await res.blob();
      return this.playAudioBlob(
        blob,
        textToSpeak,
        options,
        myGen,
        'elevenlabs_http',
        attemptModel,
        200,
        blob.size,
        controller
      );
    };

    try {
      await synthesizeAttempt(requestedModel);
    } catch (err: any) {
      if (this.generation !== myGen || controller.signal.aborted) return;
      if (
        err instanceof ElevenLabsHttpError &&
        err.recoverableModelError &&
        requestedModel !== ELEVENLABS_RETRY_FALLBACK_MODEL
      ) {
        this.emitTtsErrorTrace(options, 'http', err, ELEVENLABS_RETRY_FALLBACK_MODEL);
        console.warn(
          `[TTSNarrator] Modelo ElevenLabs "${requestedModel}" devolvió HTTP ${err.statusCode}, reintentando con ${ELEVENLABS_RETRY_FALLBACK_MODEL}:`,
          err
        );
        await synthesizeAttempt(ELEVENLABS_RETRY_FALLBACK_MODEL);
        return;
      }
      throw err;
    }
  }

  private async speakBrowser(
    textToSpeak: string,
    options: TTSOptions,
    myGen?: number,
    fallbackMeta?: { reason: string; statusCode?: number }
  ): Promise<void> {
    if (myGen !== undefined && this.generation !== myGen) return;

    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      recordTtsPlaybackProbe({
        engine: 'browser',
        fallbackReason: fallbackMeta?.reason || 'SpeechSynthesis unavailable',
        statusCode: fallbackMeta?.statusCode,
        ts: Date.now(),
      });
      options.onError?.(new Error('SpeechSynthesis no disponible en este entorno'));
      return;
    }

    const voices = await getAvailableVoices();
    if (myGen !== undefined && this.generation !== myGen) return;

    const chunks = splitIntoSpeechSentences(textToSpeak);

    const lang =
      options.lang ||
      (/[áéíóúñ¿¡]|\b(el|la|los|las|de|en|y|o|para|con)\b/i.test(textToSpeak)
        ? 'es-ES'
        : 'en-US');

    const selectedVoice = resolveBestVoice(voices, options.voiceName, lang);

    const profileKey = Object.keys(PERSONA_VOICE_PROFILES).find(
      (k) => k.toLowerCase() === (options.voiceName || 'Ara').toLowerCase()
    );
    const profile = profileKey ? PERSONA_VOICE_PROFILES[profileKey] : PERSONA_VOICE_PROFILES.Ara;

    const baseRate = options.rate ?? 1.0;
    const basePitch = options.pitch ?? 1.0;

    const tunedRate = Math.min(1.45, Math.max(0.75, baseRate * profile.rateMultiplier));
    const tunedPitch = Math.min(1.3, Math.max(0.8, basePitch * profile.pitchMultiplier));

    let chunkOffsetAcc = 0;
    const chunkOffsets = chunks.map((chunk) => {
      const offset = chunkOffsetAcc;
      chunkOffsetAcc += chunk.length + 1;
      return offset;
    });
    const totalSpokenLength = chunks.join(' ').length || textToSpeak.length;

    return new Promise<void>((resolve) => {
      let chunkIdx = 0;
      let hasStarted = false;
      let isDone = false;
      let onInterruptResolve: (() => void) | null = null;

      const finishAll = () => {
        if (isDone) return;
        isDone = true;
        registerActiveVoiceAudioTimingGetter(null, 'ttsNarrator');
        if (onInterruptResolve) {
          this.activeInterruptResolvers.delete(onInterruptResolve);
          onInterruptResolve = null;
        }
        if (this.keepAliveInterval) {
          clearInterval(this.keepAliveInterval);
          this.keepAliveInterval = null;
        }
        if (this.safetyTimer) {
          clearTimeout(this.safetyTimer);
          this.safetyTimer = null;
        }
        this.speaking = false;
        this.activeUtterance = null;
        resolve();
      };

      onInterruptResolve = () => finishAll();
      this.activeInterruptResolvers.add(onInterruptResolve);

      if (this.keepAliveInterval) {
        clearInterval(this.keepAliveInterval);
      }
      this.keepAliveInterval = setInterval(() => {
        if (typeof window !== 'undefined' && 'speechSynthesis' in window && window.speechSynthesis.speaking) {
          window.speechSynthesis.pause();
          window.speechSynthesis.resume();
        }
      }, 8000);

      const speakNextChunk = () => {
        if (myGen !== undefined && this.generation !== myGen) {
          finishAll();
          return;
        }

        if (chunkIdx >= chunks.length) {
          options.onEnd?.();
          finishAll();
          return;
        }

        const currentChunkOffset = chunkOffsets[chunkIdx] ?? 0;
        const chunkText = chunks[chunkIdx];
        chunkIdx++;

        this.beginUtteranceTracking(chunkText, tunedRate);

        const utterance = new SpeechSynthesisUtterance(chunkText);
        this.activeUtterance = utterance;
        utterance.lang = lang;
        if (selectedVoice) {
          utterance.voice = selectedVoice;
        }
        utterance.rate = tunedRate;
        utterance.pitch = tunedPitch;
        utterance.volume = options.volume ?? 1.0;

        let chunkFinished = false;
        let started = false;
        const finishChunk = () => {
          if (chunkFinished) return;
          chunkFinished = true;
          if (this.safetyTimer) {
            clearTimeout(this.safetyTimer);
            this.safetyTimer = null;
          }
        };

        // Dead-utterance stall guard: only advance if the utterance never started
        // and the browser synthesis engine is completely idle.
        this.safetyTimer = setTimeout(() => {
          if (chunkFinished || started) return;
          const synth = typeof window !== 'undefined' ? window.speechSynthesis : undefined;
          if (synth && !synth.speaking && !synth.pending) {
            finishChunk();
            speakNextChunk();
          }
        }, 5000);

        utterance.onstart = () => {
          started = true;
          if (this.safetyTimer) {
            clearTimeout(this.safetyTimer);
            this.safetyTimer = null;
          }
          this.speaking = true;
          this.markUtterancePlaybackStarted();
          if (!hasStarted) {
            hasStarted = true;
            const getCurrentTime = () =>
              (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000;
            const startAt = getCurrentTime();
            const totalDurSec = Math.max(
              0.4,
              estimateSpeechDurationMs(textToSpeak, tunedRate) / 1000
            );
            registerActiveVoiceAudioTimingGetter(getCurrentTime, 'ttsNarrator');
            recordTtsPlaybackProbe({
              engine: 'browser',
              fallbackReason: fallbackMeta?.reason,
              statusCode: fallbackMeta?.statusCode,
              ts: Date.now(),
            });
            const firstAudioTs = Date.now();
            options.onFirstAudio?.();
            if (options.turnId) {
              try {
                const t0 = options.sttFinalizedAt ?? options.turnStartedAt;
                runLedger.recordVoiceClassification(options.turnId, {
                  ttsEngine: 'browser',
                });
                runLedger.recordVoiceMilestones(options.turnId, {
                  firstAudioAt: firstAudioTs,
                });
                emitTrace({
                  turnId: options.turnId,
                  ev: 'tts.first_audio',
                  engine: 'browser',
                  firstAudioAt: firstAudioTs,
                  ttfaMs: t0 ? Math.max(0, firstAudioTs - t0) : undefined,
                });
              } catch {}
            }
            options.onAudioSpan?.({
              startAt,
              endAt: startAt + totalDurSec,
              durationSec: totalDurSec,
              getCurrentTime,
            });
            options.onStart?.();
          }
        };

        utterance.onboundary = (ev: SpeechSynthesisEvent) => {
          if (myGen !== undefined && this.generation !== myGen) return;
          if (!ev || (ev.name !== undefined && ev.name !== 'word' && typeof ev.charIndex !== 'number')) {
            return;
          }
          if (typeof ev.charIndex === 'number' && Number.isFinite(ev.charIndex)) {
            options.onWordBoundary?.({
              charIndex: currentChunkOffset + Math.max(0, Math.floor(ev.charIndex)),
              charLength:
                typeof ev.charLength === 'number' && Number.isFinite(ev.charLength)
                  ? Math.max(0, Math.floor(ev.charLength))
                  : 0,
              spokenLength: totalSpokenLength,
            });
          }
        };

        utterance.onend = () => {
          if (myGen === undefined || this.generation === myGen) {
            this.markUtteranceCompleted(chunkText);
          }
          finishChunk();
          speakNextChunk();
        };

        utterance.onerror = (e) => {
          finishChunk();
          if (chunkIdx >= chunks.length) {
            options.onError?.(e);
            finishAll();
          } else {
            speakNextChunk();
          }
        };

        try {
          window.speechSynthesis.speak(utterance);
        } catch (err) {
          options.onError?.(err);
          finishAll();
        }
      };

      speakNextChunk();
    });
  }
}

export const ttsNarrator = new TTSNarrator();
