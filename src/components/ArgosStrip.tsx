import React, { useCallback, useEffect, useRef, useState } from 'react';
import { translate, useMessages } from '../lib/i18n';
import { modsSecondaryAndArgosUiMessages } from '../lib/i18n/messages/modsSecondaryAndArgosUi';
import { ZedOrb, type ZedOrbState } from './ZedOrb';
import { type OperatorBrainResponse } from '../lib/operator/operatorBrain';
import { ttsNarrator } from '../lib/operator/ttsNarrator';
import {
  loadOperatorConfig,
  sanitizeArgosFigure,
  type ArgosFigureId,
} from '../lib/operator/operatorConfig';
import { useOperatorTurn } from '../lib/operator/hooks/useOperatorTurn';
import {
  resolveZedOrbState,
  OperatorTurnInterruptedError,
} from '../lib/operator/hooks/useOperatorTurnLogic';
import { isBrowserTestLane } from '../lib/browserTestLane';
import { useOperatorVoice } from '../lib/operator/hooks/useOperatorVoice';
import {
  releaseOperatorCapture,
  armBargeInMonitor,
  disarmBargeInMonitor,
} from '../lib/operator/voice/zedVoice';
import {
  acquireAudioDuckingHold,
  releaseAudioDuckingHold,
  releaseAllAudioDuckingHolds,
} from '../lib/operator/voice/audioDucking';
import { subscribeNativeAudioEvents } from '../lib/operator/voice/nativeAudioBridge';
import { voiceTurnArbitrator } from '../lib/operator/voice/turnArbitrator';
import { SpeechSentenceQueue } from '../lib/operator/voice/speechProsody';
import {
  ARGOS_DIRECTOR_SESSION_KEY,
  shallowEqualVoiceSlice,
  shouldPromoteDirectorVoiceSession,
  useVoiceSessionSelector,
  voiceSessionStore,
} from '../lib/operator/voice/voiceSessionStore';
import { isArgosPrimaryAgentId } from '../lib/operator/argosIdentity';
import {
  captureCurrentTurnContext,
  captureFastStageContext,
  executePlan,
  parseDirectorUiIntent,
} from '../lib/operator';
import { executeControlThreadLayoutAction } from '../lib/operator/executor/actions/directorActions';
import { promoteDirectorVoiceSessionInBackground } from '../lib/operator/executor/actions/directorControls';
import {
  playVoiceActionCue,
  playVoiceConnectCue,
  playVoiceDisconnectCue,
  playVoiceErrorCue,
  playVoiceReadyCue,
  startVoiceReconnectPulse,
} from '../lib/operator/voice/voiceSoundCues';
import {
  createPcm24kPlayer,
  getActiveVoiceAudioTime,
  registerActiveVoiceAudioTimingGetter,
  type Pcm24kPlayer,
} from '../lib/operator/voice/pcm24kPlayer';
import { clearStageOverlays, getStageOverlaySnapshot } from '../lib/operator/context/stageOverlayStore';
import { captureInternalVisualSight, isVisualSightCue } from '../lib/operator/voice/visualSight';
import { buildAsrHints } from '../lib/operator/voice/asrHints';
import { classifyVoiceTurnTimelineVisibility } from '../lib/operator/voice/talkerThinkerProtocol';
import { resolveVoiceAuthorityTier } from '../lib/operator/capabilities/authority';
import { RealtimeVoiceBridge } from '../lib/operator/voice/realtimeBridge';
import type { ActionReceipt } from '../lib/operator/contract';
import {
  buildRealtimeSessionInstructions,
  describeRealtimeFallbackReasonEs,
} from '../lib/operator/voice/realtimeContext';
import { buildEnrichedTurnContext } from '../lib/operator/context/workspaceSnapshot';
import {
  getLiveStageSnapshot,
  subscribeStageSnapshot,
} from '../lib/operator/context/stageSnapshot';
import { buildLiveWorkRadar } from '../lib/operator/context/liveWorkRadar';
import { VoiceInactivityAutoSleepGuard } from '../lib/operator/voice/callResilience';
import {
  DEFAULT_REALTIME_ENDPOINTS,
  DEFAULT_VOICE_IDLE_TIMEOUT_SEC,
} from '../lib/operator/config/storage';
import { getVoicePalette } from '../lib/operator/config/voicePalettes';
import { readUnifiedAudioSettings } from '../lib/operator/voice/audioSettingsSync';
import { ensureVoiceCallReceiptsHook } from '../lib/operator/voice/voiceCallReceipts';
import { ensureVoiceSessionPrewarmHook } from '../lib/operator/voice/sessionPrewarm';
import { isTauriEnvironment } from '../lib/ipc';
import { syncVoiceTurnToThread } from '../lib/ipc/voiceContext';
import { isEphemeralDraftId } from '../lib/ephemeralDraft';
import { startProactiveAgentWatcher } from '../lib/operator/proactiveWatcher';
import {
  startSubagentReturnWatcher,
  hasActiveTrackedSubagents,
} from '../lib/operator/subagentReturnWatcher';
import {
  startDelegatedThreadWatcher,
  hasActiveTrackedDelegatedThreads,
} from '../lib/operator/delegatedThreadWatcher';
import { startExternalWorkStatusWatcher } from '../lib/operator/workStatusWatcher';
import { getTurnTrace, type TraceEvent } from '../lib/operator/trace/trace';
import { isTerminalTarget } from '../lib/shortcuts/useGlobalShortcuts';
import { ConsultativeDraftCard } from './views/chat/ConsultativeDraftCard';
import './argosFloat.css';

// ── Types ────────────────────────────────────────────────────────────────────

export interface ArgosToolCallItem {
  id: string;
  name: string;
  summary: string;
  ok: boolean;
  latencyMs?: number;
}

export type ZedToolCallItem = ArgosToolCallItem;

export interface PendingConfirmation {
  id: string;
  summary: string;
  toolName: string;
}

export interface ArgosCallState {
  isActive: boolean;
  status: string;
  orbState?: ZedOrbState;
  statusLine?: string;
  lastError?: string | null;
  muted?: boolean;
  speakerMuted?: boolean;
  toolCalls: ArgosToolCallItem[];
  pendingConfirmation?: PendingConfirmation | null;
}

export type ZedCallState = ArgosCallState;

export interface ArgosStripProps {
  call: ArgosCallState;
  workspaceId?: string | null;
  hideFloatingOrb?: boolean;
  getAudioLevel?: () => number;
  onToggleMute?: () => void;
  onToggleSpeaker?: () => void;
  onEndCall?: () => void;
  onApproveConfirmation?: () => void;
  onCancelConfirmation?: () => void;
  onOpenSettingsZed?: () => void;
  onExecuteCommand?: (input: string) => Promise<OperatorBrainResponse | void>;
}

export type ZedStripProps = ArgosStripProps;

// ── Constants & Helpers ──────────────────────────────────────────────────────

export const POST_TTS_ECHO_GUARD_MS = 180;
const DEFAULT_HANDS_FREE_REPLY_WINDOW_MS = 12_000;
const FLOAT_POS_STORAGE_KEY = 'kite.assistant.floatPos.v5';
const DRAG_THRESHOLD_PX = 4;

interface FloatPoint {
  x: number;
  y: number;
}

function clampPoint(
  x: number,
  y: number,
  boxWidth: number = 148,
  boxHeight: number = 122
): FloatPoint {
  const margin = 16;
  const topMin = 40;
  const width = Math.max(72, Number.isFinite(boxWidth) ? boxWidth : 148);
  const height = Math.max(72, Number.isFinite(boxHeight) ? boxHeight : 122);
  const winW = typeof window !== 'undefined' ? window.innerWidth : 1200;
  const winH = typeof window !== 'undefined' ? window.innerHeight : 800;
  const maxX = Math.max(margin, winW - width - margin);
  const maxY = Math.max(topMin, winH - height - margin);
  return {
    x: Math.min(maxX, Math.max(margin, x)),
    y: Math.min(maxY, Math.max(topMin, y)),
  };
}

function loadSavedPoint(): FloatPoint {
  try {
    const raw = localStorage.getItem(FLOAT_POS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<FloatPoint>;
      if (
        typeof parsed?.x === 'number' &&
        Number.isFinite(parsed.x) &&
        typeof parsed?.y === 'number' &&
        Number.isFinite(parsed.y)
      ) {
        const winW = typeof window !== 'undefined' ? window.innerWidth : 1200;
        const winH = typeof window !== 'undefined' ? window.innerHeight : 800;
        return clampPoint(parsed.x * winW, parsed.y * winH);
      }
    }
  } catch {
    // ignore
  }
  const winW = typeof window !== 'undefined' ? window.innerWidth : 1200;
  return clampPoint(winW - 180, 64);
}

function savePoint(pos: FloatPoint): void {
  try {
    const x = window.innerWidth > 0 ? pos.x / window.innerWidth : 0;
    const y = window.innerHeight > 0 ? pos.y / window.innerHeight : 0;
    localStorage.setItem(FLOAT_POS_STORAGE_KEY, JSON.stringify({ x, y }));
  } catch {
    // ignore
  }
}

function isHandsFreeReplyActive(): boolean {
  const latest = voiceSessionStore.getSnapshot();
  return (
    latest.draftProposal?.status === 'awaiting_confirmation' ||
    voiceSessionStore.isInHandsFreeReplyWindow()
  );
}

interface CascadedStreamSyncState {
  cumulativeOffsetSec: number;
  lastSentenceDurationSec: number;
  publishedChars: number;
  emittedSpanForCurrentSentence: boolean;
}

function buildCascadedTtsSyncCallbacks(
  replyText: string,
  streamState?: {
    state: CascadedStreamSyncState;
    sentenceIdx: number;
    sentenceCharStart: number;
  }
) {
  return {
    onAudioSpan: ({
      startAt,
      endAt,
      durationSec,
      getCurrentTime,
    }: {
      startAt: number;
      endAt: number;
      durationSec: number;
      getCurrentTime: () => number;
    }) => {
      if (!streamState) {
        registerActiveVoiceAudioTimingGetter(getCurrentTime, 'ttsNarrator');
        voiceSessionStore.setCascadedAudioSpan(startAt, endAt, durationSec, {
          charStart: 0,
          charEnd: replyText.length,
        });
        return;
      }
      const { state, sentenceIdx, sentenceCharStart } = streamState;
      const baseSec = state.cumulativeOffsetSec;
      const isUpdate = state.emittedSpanForCurrentSentence;
      state.emittedSpanForCurrentSentence = true;
      state.lastSentenceDurationSec = durationSec;
      registerActiveVoiceAudioTimingGetter(
        () => baseSec + Math.max(0, getCurrentTime() - startAt),
        'ttsNarrator'
      );
      voiceSessionStore.setCascadedAudioSpan(baseSec, baseSec + durationSec, durationSec, {
        append: sentenceIdx > 0 && !isUpdate,
        replaceLast: isUpdate,
        charStart: sentenceCharStart,
        charEnd: sentenceCharStart + replyText.length,
      });
    },
    onWordBoundary: ({
      charIndex,
      charLength,
      spokenLength,
    }: {
      charIndex: number;
      charLength: number;
      spokenLength: number;
    }) => {
      if (spokenLength <= 0 || !replyText) return;
      const ratio = Math.min(1, Math.max(0, (charIndex + charLength) / spokenLength));
      const localMapped = Math.round(ratio * replyText.length);
      const targetChars = streamState
        ? streamState.sentenceCharStart + localMapped
        : localMapped;
      voiceSessionStore.advanceLiveVoiceBoundaryChars(targetChars);
    },
  };
}

function publishCascadedTeleprompterReply(
  reply: string,
  opts: { willSpeakTts: boolean; rate?: number }
): void {
  const trimmed = (reply || '').trim();
  if (!trimmed) return;
  if (opts.willSpeakTts) {
    voiceSessionStore.appendLiveTeleprompterVoice(reply, {
      replace: true,
      resetTiming: true,
    });
    return;
  }
  voiceSessionStore.appendLiveTeleprompterVoice(reply, {
    replace: true,
    resetTiming: true,
    spokenChars: reply.length,
  });
}

// ── ArgosStrip Component ─────────────────────────────────────────────────────

export const ArgosStrip: React.FC<ArgosStripProps> = ({
  call,
  workspaceId,
  hideFloatingOrb = false,
  getAudioLevel,
  onToggleMute,
  onToggleSpeaker,
  onEndCall,
  onApproveConfirmation,
  onCancelConfirmation,
  onExecuteCommand,
}) => {
  const { t } = useMessages(modsSecondaryAndArgosUiMessages);
  const rootRef = useRef<HTMLElement | null>(null);
  const orbContainerRef = useRef<HTMLDivElement | null>(null);
  const voiceSession = useVoiceSessionSelector(
    (s) => ({
      micMuted: s.micMuted,
      speakerMuted: s.speakerMuted,
      draftProposal: s.draftProposal,
      boundThreadId: s.boundThreadId,
      boundAgentId: s.boundAgentId,
      directorMode: s.directorMode,
    }),
    shallowEqualVoiceSlice
  );

  const [point, setPoint] = useState<FloatPoint>(loadSavedPoint);
  const pointRef = useRef<FloatPoint>(point);
  useEffect(() => {
    pointRef.current = point;
  }, [point]);

  const [isDragging, setIsDragging] = useState(false);
  const [hovering, setHovering] = useState(false);
  const [manualInputValue, setManualInputValue] = useState('');
  const [speakingTts, setSpeakingTts] = useState(false);
  const [orbAck, setOrbAck] = useState(false);
  const [orbPulseKey, setOrbPulseKey] = useState(0);
  const [configuredFigure, setConfiguredFigure] = useState<ArgosFigureId>(() =>
    sanitizeArgosFigure(loadOperatorConfig().persona?.figure)
  );

  useEffect(() => {
    const syncFigure = (event?: Event) => {
      const detail = (event as CustomEvent<{ persona?: { figure?: string } }> | undefined)?.detail;
      const next = detail?.persona?.figure ?? loadOperatorConfig().persona?.figure;
      setConfiguredFigure(sanitizeArgosFigure(next));
    };
    window.addEventListener('kite:operator-config-updated', syncFigure);
    window.addEventListener('kite:operator-config-changed', syncFigure);
    return () => {
      window.removeEventListener('kite:operator-config-updated', syncFigure);
      window.removeEventListener('kite:operator-config-changed', syncFigure);
    };
  }, []);

  useEffect(() => {
    let timer = 0;
    const onAck = () => {
      setOrbAck(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setOrbAck(false), 180);
    };
    window.addEventListener('kite:argos-orb-ack', onAck);
    window.addEventListener('kite:zed-orb-ack', onAck);
    return () => {
      window.removeEventListener('kite:argos-orb-ack', onAck);
      window.removeEventListener('kite:zed-orb-ack', onAck);
      window.clearTimeout(timer);
    };
  }, []);

  const [manualCommandResult, setManualCommandResult] = useState<{
    reply: string;
    latencyMs?: number;
    ok?: boolean;
  } | null>(null);

  const browserTestUi = isBrowserTestLane();

  // Hook for unified turn execution & lifecycle (memoized return keeps store subscription stable)
  const turn = useOperatorTurn(workspaceId ?? null);

  // Voice dictation hook (Grok Cloud / Native Speech Engine)
  const [isVoiceSessionActive, setIsVoiceSessionActive] = useState(false);
  const isVoiceSessionActiveRef = useRef(false);
  const lastSpokenTurnKeyRef = useRef<string | null>(null);
  const lastPublishedTurnKeyRef = useRef<string | null>(null);
  const activeSpokenTurnRef = useRef<{ threadId: string | null; turnId?: string } | null>(null);
  const activeSpeechQueueRef = useRef<SpeechSentenceQueue | null>(null);
  const consecutiveEmptyCapturesRef = useRef(0);
  const prevListeningRef = useRef(false);
  const prevMutedOrPausedRef = useRef(false);
  const postSpeechRearmTimerRef = useRef<number | null>(null);

  const cancelPostSpeechRearm = useCallback(() => {
    if (postSpeechRearmTimerRef.current !== null) {
      window.clearTimeout(postSpeechRearmTimerRef.current);
      postSpeechRearmTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      cancelPostSpeechRearm();
    };
  }, [cancelPostSpeechRearm]);

  useEffect(() => {
    isVoiceSessionActiveRef.current = isVoiceSessionActive;
    if (typeof window !== 'undefined') {
      (window as any).__kiteVoiceSessionActive = isVoiceSessionActive;
    }
    return () => {
      if (typeof window !== 'undefined') {
        (window as any).__kiteVoiceSessionActive = false;
      }
    };
  }, [isVoiceSessionActive]);

  const recordThreadVoiceTurn = useCallback(
    (
      targetThreadId: string | null | undefined,
      userPrompt: string,
      source: 'voz' | 'texto',
      res: any,
      createdAt?: number
    ) => {
      if (!targetThreadId || !res) return;
      const trace = getTurnTrace(res.turnId);
      const planEv = trace?.events?.find((e: TraceEvent) => e.ev === 'plan.created') as any;
      const consultChatsInfo =
        planEv?.chatReachKind && planEv.chatReachKind !== 'none'
          ? {
              kind: planEv.chatReachKind,
              text: planEv.chatReachText,
            }
          : undefined;

      const now = Date.now();
      const startedAt = createdAt ?? now;
      const completedAt = Math.max(startedAt + 1, now);

      voiceSessionStore.addThreadVoiceTurn(targetThreadId, {
        turnId: res.turnId,
        userPrompt,
        source,
        strategy: res.strategy,
        providerId: res.providerId,
        modelId: planEv?.model,
        durationMs: res.durationMs,
        overallSuccess: res.overallSuccess,
        receipts: res.receipts,
        consultChatsInfo,
        reply: res.reply,
        createdAt: startedAt,
        completedAt,
      });

      if (
        targetThreadId === ARGOS_DIRECTOR_SESSION_KEY &&
        shouldPromoteDirectorVoiceSession(voiceSessionStore.getDirectorTurns())
      ) {
        void promoteDirectorVoiceSessionInBackground({ workspaceId });
      } else if (
        targetThreadId !== ARGOS_DIRECTOR_SESSION_KEY &&
        !isEphemeralDraftId(targetThreadId) &&
        isTauriEnvironment() &&
        classifyVoiceTurnTimelineVisibility({ receipts: res.receipts, reply: res.reply }) === 'thinker_milestone'
      ) {
        void syncVoiceTurnToThread({ threadId: targetThreadId, voiceTurnId: res.turnId, userPrompt, assistantReply: res.reply, source, strategy: res.strategy, createdAtUnixMs: startedAt, completedAtUnixMs: completedAt }).catch((err) => {
          console.warn('[ArgosStrip] syncVoiceTurnToThread failed:', err);
        });
      }
    },
    [workspaceId]
  );

  const callSpeakerMutedRef = useRef(Boolean(call.speakerMuted));
  callSpeakerMutedRef.current = Boolean(call.speakerMuted);

  const realtimeDuckReleaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearRealtimeDuckTimer = useCallback(() => {
    if (realtimeDuckReleaseTimerRef.current) {
      clearTimeout(realtimeDuckReleaseTimerRef.current);
      realtimeDuckReleaseTimerRef.current = null;
    }
  }, []);

  const scheduleRealtimeSpeechDuckRelease = useCallback(
    (paddingMs: number = 120) => {
      clearRealtimeDuckTimer();
      const player = pcmPlayerRef.current;
      const timing = player?.getTiming();
      const remainingMs =
        timing && Number.isFinite(timing.scheduledEnd) && Number.isFinite(timing.currentTime)
          ? Math.max(0, Math.round((timing.scheduledEnd - timing.currentTime) * 1000))
          : 0;
      const delayMs = remainingMs + Math.max(0, paddingMs);
      if (delayMs <= 0) {
        void releaseAudioDuckingHold('agent_speaking', { suppressCue: true });
        return;
      }
      realtimeDuckReleaseTimerRef.current = setTimeout(() => {
        realtimeDuckReleaseTimerRef.current = null;
        void releaseAudioDuckingHold('agent_speaking', { suppressCue: true });
      }, delayMs);
    },
    [clearRealtimeDuckTimer]
  );

  useEffect(() => {
    return () => {
      clearRealtimeDuckTimer();
      void releaseAllAudioDuckingHolds({ suppressCue: true });
    };
  }, [clearRealtimeDuckTimer]);

  const canRearmVoiceSessionMic = useCallback(() => {
    const latest = voiceSessionStore.getSnapshot();
    if (realtimeActiveRef.current || latest.activeTransport === 'realtime') {
      return false;
    }
    const sessionActive =
      isVoiceSessionActiveRef.current ||
      latest.phase === 'active' ||
      latest.phase === 'starting';
    const handsFree = isHandsFreeReplyActive();
    if (!sessionActive && !handsFree) return false;
    return (
      !latest.micMuted &&
      !latest.isPausedForDictation &&
      !voiceRef.current.isListening &&
      !voiceRef.current.isTranscribing &&
      !voiceRef.current.isFatalError
    );
  }, []);

  const canRearmVoiceSessionMicRef = useRef(canRearmVoiceSessionMic);
  canRearmVoiceSessionMicRef.current = canRearmVoiceSessionMic;

  /**
   * Consolidates all post-TTS microphone re-arming through a single debounced 180 ms
   * anti-echo settle guard so speaker playback never triggers phantom captures or races.
   */
  const schedulePostSpeechRearm = useCallback(
    (delayMs: number = POST_TTS_ECHO_GUARD_MS) => {
      cancelPostSpeechRearm();
      const latestBefore = voiceSessionStore.getSnapshot();
      if (
        latestBefore.draftProposal?.status === 'awaiting_confirmation' &&
        !voiceSessionStore.isInHandsFreeReplyWindow()
      ) {
        voiceSessionStore.setHandsFreeReplyWindow(DEFAULT_HANDS_FREE_REPLY_WINDOW_MS);
      }
      if (!canRearmVoiceSessionMicRef.current()) {
        voiceTurnArbitrator.transition(
          isVoiceSessionActiveRef.current || isHandsFreeReplyActive() ? 'listening' : 'idle'
        );
        return;
      }
      if (isHandsFreeReplyActive()) {
        consecutiveEmptyCapturesRef.current = 0;
      }
      const waitMs = Math.max(0, delayMs);
      const runRearm = () => {
        postSpeechRearmTimerRef.current = null;
        if (!canRearmVoiceSessionMicRef.current()) {
          voiceTurnArbitrator.transition(
            isVoiceSessionActiveRef.current || isHandsFreeReplyActive() ? 'listening' : 'idle'
          );
          return;
        }
        const latestNow = voiceSessionStore.getSnapshot();
        const handsFreeNow = isHandsFreeReplyActive();
        if (handsFreeNow) {
          consecutiveEmptyCapturesRef.current = 0;
          if (!latestNow.speakerMuted && !callSpeakerMutedRef.current) {
            playVoiceReadyCue(loadOperatorConfig().voiceVolume ?? 100);
          }
        }
        voiceTurnArbitrator.transition('listening');
        void voiceRef.current.startListening({
          continuous: isVoiceSessionActiveRef.current,
        });
      };

      if (waitMs === 0) {
        runRearm();
        return;
      }
      voiceTurnArbitrator.transition('post_tts_guard');
      postSpeechRearmTimerRef.current = window.setTimeout(runRearm, waitMs);
    },
    [cancelPostSpeechRearm]
  );

  const schedulePostSpeechRearmRef = useRef(schedulePostSpeechRearm);
  schedulePostSpeechRearmRef.current = schedulePostSpeechRearm;

  const configuredLang =
    loadOperatorConfig().persona?.language === 'en' ? 'en-US' : 'es-ES';

  const pcmPlayerRef = useRef<Pcm24kPlayer | null>(null);
  const realtimeBridgeRef = useRef<RealtimeVoiceBridge | null>(null);
  const lastEscapePressAtRef = useRef<number>(0);
  const realtimeActiveRef = useRef(false);
  const realtimeAudioLevelUnsubRef = useRef<(() => void) | null>(null);
  const realtimeReplyCharsRef = useRef(0);
  const realtimeActiveTurnRef = useRef<{
    turnId: string;
    userPrompt: string;
    source?: 'voz' | 'texto';
    createdAt: number;
    replyAcc: string;
    receipts: ActionReceipt[];
  } | null>(null);
  const prevRealtimeContextKeyRef = useRef<string | null>(null);
  const autoSleepGuardRef = useRef<VoiceInactivityAutoSleepGuard | null>(null);
  const reconnectPulseStopRef = useRef<(() => void) | null>(null);
  const turnBusyRef = useRef(false);
  const speakingTtsRef = useRef(false);
  const activeThinkingTurnRef = useRef<{ threadId: string | null; turnId: string } | null>(null);
  const startVoiceTransportRef = useRef<(mutedNow: boolean) => void>(() => {});

  const touchAutoSleep = useCallback((reason?: string) => {
    autoSleepGuardRef.current?.touch(reason);
  }, []);

  const getOrCreatePcmPlayer = useCallback((): Pcm24kPlayer => {
    if (!pcmPlayerRef.current) {
      const cfg = loadOperatorConfig();
      const player = createPcm24kPlayer((cfg.voiceVolume ?? 100) / 100);
      player.setPlaybackRate(cfg.ttsRate || 1);
      pcmPlayerRef.current = player;
      registerActiveVoiceAudioTimingGetter(
        () => pcmPlayerRef.current?.getTiming().currentTime ?? 0,
        'pcm24k'
      );
    }
    return pcmPlayerRef.current;
  }, []);

  const voice = useOperatorVoice({
    language: configuredLang,
    onFinalTranscript: async (text) => {
      if (!text || text.trim().length === 0) return;
      setManualCommandResult(null);
      consecutiveEmptyCapturesRef.current = 0;
      touchAutoSleep('voice-final');
      voiceSessionStore.setVoiceError(null);
      voiceSessionStore.setInactivityNotice(null);
      voiceSessionStore.upsertLiveTeleprompterUser(text, false);
      if (onExecuteCommand) {
        const res = await onExecuteCommand(text);
        if (res) {
          setManualCommandResult({
            reply: res.reply,
            latencyMs: res.latencyMs,
            ok: true,
          });
        }
      } else {
        const vsBefore = voiceSessionStore.getSnapshot();
        const targetThreadId =
          vsBefore.boundThreadId || voiceSessionStore.getActiveSessionScopeKey();
        const effectiveMode =
          vsBefore.activeSurface === 'thread' || Boolean(vsBefore.boundThreadId) ? 'thread' : 'code';
        const turnId = `turn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const startedAt = Date.now();

        // T20: Immediately project the user's spoken prompt into the thread/director timeline and clear
        // the composer textarea so long LLM turns never look frozen or unsent.
        if (targetThreadId) {
          voiceSessionStore.addThreadVoiceTurn(targetThreadId, {
            turnId,
            userPrompt: text,
            source: 'voz',
            createdAt: startedAt,
          });
          voiceRef.current.clearTranscript();
          voiceSessionStore.setVoiceRuntimeState({ interimTranscript: '' });
        }

        let streamedAnySentence = false;
        try {
          const opConfig = loadOperatorConfig();
          const speakerMutedNow = call.speakerMuted || vsBefore.speakerMuted;
          let streamedQueue: SpeechSentenceQueue | null = null;

          if (opConfig.ttsEnabled !== false && !speakerMutedNow) {
            const streamSyncState: CascadedStreamSyncState = {
              cumulativeOffsetSec: 0,
              lastSentenceDurationSec: 0,
              publishedChars: 0,
              emittedSpanForCurrentSentence: false,
            };
            streamedQueue = new SpeechSentenceQueue({
              onFirstSentence: () => {
                streamedAnySentence = true;
                const streamedKey = `turn-${turnId}`;
                lastSpokenTurnKeyRef.current = streamedKey;
                lastPublishedTurnKeyRef.current = streamedKey;
                activeSpokenTurnRef.current = { threadId: targetThreadId, turnId };
                setSpeakingTts(true);
                voiceTurnArbitrator.transition('speaking');
              },
              speakSentence: async (sentence, idx) => {
                const prefix = idx > 0 && streamSyncState.publishedChars > 0 ? ' ' : '';
                const sentenceCharStart = streamSyncState.publishedChars + prefix.length;
                voiceSessionStore.appendLiveTeleprompterVoice(`${prefix}${sentence}`, {
                  replace: idx === 0,
                  resetTiming: idx === 0,
                });
                streamSyncState.publishedChars += prefix.length + sentence.length;
                streamSyncState.emittedSpanForCurrentSentence = false;
                streamSyncState.lastSentenceDurationSec = 0;

                await ttsNarrator.speak(sentence, {
                  voiceName: opConfig.persona?.voice || 'Ara',
                  rate: opConfig.ttsRate || 1.0,
                  lang: opConfig.persona?.language === 'en' ? 'en-US' : 'es-ES',
                  turnId: idx === 0 ? turnId : undefined,
                  turnStartedAt: idx === 0 ? startedAt : undefined,
                  ...buildCascadedTtsSyncCallbacks(sentence, {
                    state: streamSyncState,
                    sentenceIdx: idx,
                    sentenceCharStart,
                  }),
                });
                streamSyncState.cumulativeOffsetSec += streamSyncState.lastSentenceDurationSec;
                if (activeSpeechQueueRef.current === streamedQueue) {
                  const heldOffsetSec = streamSyncState.cumulativeOffsetSec;
                  registerActiveVoiceAudioTimingGetter(() => heldOffsetSec, 'ttsNarrator');
                }
              },
              onComplete: () => {
                if (activeSpeechQueueRef.current === streamedQueue) {
                  activeSpeechQueueRef.current = null;
                }
                if (streamedAnySentence) {
                  voiceSessionStore.completeLiveTeleprompterVoice();
                  registerActiveVoiceAudioTimingGetter(null, 'ttsNarrator');
                  setSpeakingTts(false);
                  if (isVoiceSessionActiveRef.current || isHandsFreeReplyActive()) {
                    voiceTurnArbitrator.transition('post_tts_guard');
                    schedulePostSpeechRearmRef.current(POST_TTS_ECHO_GUARD_MS);
                  } else {
                    voiceTurnArbitrator.transition('idle');
                  }
                }
              },
            });
            activeSpeechQueueRef.current = streamedQueue;
          }

          activeThinkingTurnRef.current = { threadId: targetThreadId, turnId };
          voiceTurnArbitrator.transition('thinking');
          const res = await turn.runTurn(text, {
            turnId,
            source: 'voz',
            workspaceId,
            mode: effectiveMode,
            onStreamSentence: streamedQueue
              ? (sentence) => {
                  streamedQueue?.enqueue(sentence);
                }
              : undefined,
          });
          if (activeThinkingTurnRef.current?.turnId === turnId) {
            activeThinkingTurnRef.current = null;
          }
          if (streamedQueue) {
            if (streamedAnySentence) {
              const streamedKey = `turn-${res.turnId || res.reply}`;
              lastSpokenTurnKeyRef.current = streamedKey;
              lastPublishedTurnKeyRef.current = streamedKey;
              void streamedQueue.close();
            } else {
              streamedQueue.abort();
              if (activeSpeechQueueRef.current === streamedQueue) {
                activeSpeechQueueRef.current = null;
              }
            }
          }
          const resolvedThreadId =
            voiceSessionStore.getSnapshot().boundThreadId || targetThreadId;
          const expectedTurnKey = res ? `turn-${res.turnId || res.reply}` : null;
          if (
            res?.reply &&
            !realtimeActiveRef.current &&
            !streamedAnySentence &&
            (!expectedTurnKey ||
              (lastPublishedTurnKeyRef.current !== expectedTurnKey &&
                lastSpokenTurnKeyRef.current !== expectedTurnKey))
          ) {
            if (expectedTurnKey) {
              lastPublishedTurnKeyRef.current = expectedTurnKey;
            }
            const opCfg = loadOperatorConfig();
            const willSpeakTts =
              opCfg.ttsEnabled !== false &&
              !callSpeakerMutedRef.current &&
              !voiceSessionStore.getSnapshot().speakerMuted;
            publishCascadedTeleprompterReply(`${res.reply}`, {
              willSpeakTts,
              rate: opCfg.ttsRate || 1.0,
            });
          }
          recordThreadVoiceTurn(resolvedThreadId, text, 'voz', res, startedAt);
        } catch (err) {
          activeSpeechQueueRef.current?.abort();
          activeSpeechQueueRef.current = null;
          if (streamedAnySentence) {
            registerActiveVoiceAudioTimingGetter(null, 'ttsNarrator');
          }
          if (activeThinkingTurnRef.current?.turnId === turnId) {
            activeThinkingTurnRef.current = null;
          }
          if (err instanceof OperatorTurnInterruptedError) {
            return;
          }
          voiceTurnArbitrator.transition('idle');
          const message =
            err instanceof Error
              ? err.message
              : translate(modsSecondaryAndArgosUiMessages, 'argosStripCmdError');
          setManualCommandResult({ reply: message, ok: false });
          const resolvedThreadId =
            voiceSessionStore.getSnapshot().boundThreadId || targetThreadId;
          if (resolvedThreadId) {
            voiceSessionStore.addThreadVoiceTurn(resolvedThreadId, {
              turnId,
              userPrompt: text,
              source: 'voz',
              overallSuccess: false,
              reply: message,
              createdAt: startedAt,
              completedAt: Math.max(startedAt + 1, Date.now()),
            });
          }
        }
      }
    },
  });

  const voiceRef = useRef(voice);
  voiceRef.current = voice;
  turnBusyRef.current = Boolean(turn.busy);
  speakingTtsRef.current = Boolean(speakingTts);

  useEffect(() => {
    ensureVoiceCallReceiptsHook();
    ensureVoiceSessionPrewarmHook({ triggerIfActive: true });
    if (!autoSleepGuardRef.current) {
      autoSleepGuardRef.current = new VoiceInactivityAutoSleepGuard({
        timeoutSec: loadOperatorConfig().voiceIdleTimeoutSec ?? DEFAULT_VOICE_IDLE_TIMEOUT_SEC,
        // Quota auto-sleep applies ONLY to continuous Realtime S2S streams (Cascaded buffers
        // locally and consumes zero audio quota during silence) and defers while subagents work.
        isBusy: () =>
          !realtimeActiveRef.current ||
          Boolean(
            turnBusyRef.current ||
              speakingTtsRef.current ||
              voiceRef.current.isTranscribing ||
              hasActiveTrackedSubagents() ||
              hasActiveTrackedDelegatedThreads()
          ),
        onTimeout: () => {
          if (!realtimeActiveRef.current) return;
          voiceSessionStore.setInactivityNotice(
            translate(modsSecondaryAndArgosUiMessages, 'argosStripRealtimeAutoPause')
          );
          voiceSessionStore.stopSession();
        },
      });
    }
    const syncAudioConfig = () => {
      const cfg = loadOperatorConfig();
      pcmPlayerRef.current?.setVolume((cfg.voiceVolume ?? 100) / 100);
      pcmPlayerRef.current?.setPlaybackRate(cfg.ttsRate || 1);
      autoSleepGuardRef.current?.setTimeoutSec(
        cfg.voiceIdleTimeoutSec ?? DEFAULT_VOICE_IDLE_TIMEOUT_SEC
      );
    };
    window.addEventListener('kite:operator-config-updated', syncAudioConfig);
    return () => {
      window.removeEventListener('kite:operator-config-updated', syncAudioConfig);
      reconnectPulseStopRef.current?.();
      reconnectPulseStopRef.current = null;
      autoSleepGuardRef.current?.stop();
      realtimeActiveRef.current = false;
      realtimeAudioLevelUnsubRef.current?.();
      realtimeAudioLevelUnsubRef.current = null;
      realtimeReplyCharsRef.current = 0;
      realtimeActiveTurnRef.current = null;
      void realtimeBridgeRef.current?.disconnect();
      realtimeBridgeRef.current = null;
      registerActiveVoiceAudioTimingGetter(null, 'pcm24k');
      pcmPlayerRef.current?.close();
      pcmPlayerRef.current = null;
    };
  }, []);

  startVoiceTransportRef.current = (mutedNow: boolean) => {
    const cfg = loadOperatorConfig();
    const shouldTryRealtime = cfg.voiceTransportMode === 'realtime' && isTauriEnvironment();
    if (!shouldTryRealtime) {
      realtimeActiveRef.current = false;
      voiceSessionStore.setActiveTransport('cascaded');
      if (!voiceRef.current.isListening && !voiceRef.current.isFatalError && !mutedNow) {
        void voiceRef.current.startListening({ continuous: true });
      }
      return;
    }

    const provider = cfg.realtimeProvider ?? 'xai';
    const endpoint = cfg.realtimeEndpoint?.trim() || DEFAULT_REALTIME_ENDPOINTS[provider];
    const apiKey =
      provider === 'gemini_live'
        ? cfg.geminiLiveApiKey
        : provider === 'openai'
        ? cfg.openaiRealtimeApiKey
        : provider === 'elevenlabs'
        ? cfg.elevenlabsApiKey
        : cfg.grokApiKey;
    const preset = getVoicePalette(cfg.persona?.voice);
    const providerVoice =
      provider === 'gemini_live'
        ? preset.providerHints.geminiLive
        : provider === 'openai'
        ? preset.providerHints.openai
        : provider === 'elevenlabs'
        ? cfg.elevenlabsVoiceId?.trim() || '21m00Tcm4TlvDq8ikWAM'
        : preset.providerHints.xai;
    const model =
      provider === 'elevenlabs'
        ? cfg.elevenlabsRealtimeModel?.trim() || 'eleven_realtime_v1_mini'
        : undefined;
    const { micDeviceId } = readUnifiedAudioSettings();

    voiceSessionStore.setActiveTransport('realtime', provider);
    reconnectPulseStopRef.current?.();
    reconnectPulseStopRef.current = startVoiceReconnectPulse(
      () => Boolean(voiceSessionStore.getSnapshot().speakerMuted || callSpeakerMutedRef.current),
      cfg.voiceVolume ?? 100
    );

    const bridge = new RealtimeVoiceBridge({
      onTransportFallback: (_mode, reason) => {
        clearRealtimeDuckTimer();
        autoSleepGuardRef.current?.stop();
        void releaseAudioDuckingHold('agent_speaking', { suppressCue: true });
        reconnectPulseStopRef.current?.();
        reconnectPulseStopRef.current = null;
        realtimeAudioLevelUnsubRef.current?.();
        realtimeAudioLevelUnsubRef.current = null;
        realtimeActiveTurnRef.current = null;
        realtimeActiveRef.current = false;
        voiceSessionStore.setActiveTransport('cascaded');
        voiceSessionStore.setInactivityNotice(describeRealtimeFallbackReasonEs(reason));
        const latestNow = voiceSessionStore.getSnapshot();
        if (latestNow.micMuted || latestNow.isPausedForDictation) {
          void releaseAudioDuckingHold('mic', { suppressCue: true });
        }
        if (
          isVoiceSessionActiveRef.current &&
          !latestNow.micMuted &&
          !latestNow.isPausedForDictation &&
          !voiceRef.current.isListening &&
          !voiceRef.current.isFatalError
        ) {
          void voiceRef.current.startListening({ continuous: true });
        }
      },
      onAudioDelta: (delta, sampleRate) => {
        touchAutoSleep('realtime-audio');
        clearRealtimeDuckTimer();
        void acquireAudioDuckingHold('agent_speaking', { suppressCue: true });
        voiceTurnArbitrator.transition('speaking');
        const player = getOrCreatePcmPlayer();
        const span = player.enqueuePcm24k(delta, sampleRate || 24000);
        const latestRate = loadOperatorConfig().ttsRate || 1;
        if (span) {
          voiceSessionStore.recordLiveVoiceAudioSpan(span.startAt, span.endAt, latestRate);
        }
        voiceSessionStore.setVoiceRuntimeState({ isSpeaking: true });
        voiceSessionStore.setSpeakerAudioLevel(player.getSpeakerLevel());
        scheduleRealtimeSpeechDuckRelease(350);
      },
      onTranscript: (ev) => {
        if (typeof ev.type === 'string' && ev.type.includes('input_audio_transcription')) {
          return;
        }
        const rawTranscript = (ev as { transcript?: unknown }).transcript;
        const chunk =
          typeof ev.delta === 'string'
            ? ev.delta
            : typeof ev.text === 'string'
            ? ev.text
            : typeof rawTranscript === 'string'
            ? rawTranscript
            : '';
        const replace = Boolean((ev.text || rawTranscript) && !ev.delta);
        if (chunk) {
          realtimeReplyCharsRef.current = replace
            ? chunk.length
            : realtimeReplyCharsRef.current + chunk.length;
          if (realtimeActiveTurnRef.current) {
            realtimeActiveTurnRef.current.replyAcc = replace
              ? chunk
              : `${realtimeActiveTurnRef.current.replyAcc}${chunk}`;
          }
          const safeRate = Math.max(0.5, loadOperatorConfig().ttsRate || 1);
          const streamedFloorDur = Math.max(0.8, realtimeReplyCharsRef.current / (15.5 * safeRate));
          voiceSessionStore.appendLiveTeleprompterVoice(chunk, {
            replace,
            talkerDuration: streamedFloorDur,
          });
        }
        if (typeof ev.type === 'string' && ev.type.includes('done')) {
          realtimeReplyCharsRef.current = 0;
          voiceSessionStore.appendLiveTeleprompterVoice('', { talkerDuration: null });
          const player = pcmPlayerRef.current;
          const timing = player?.getTiming();
          const hasPendingAudio = Boolean(
            timing &&
              Number.isFinite(timing.scheduledEnd) &&
              timing.scheduledEnd > timing.currentTime + 0.05
          );
          if (!hasPendingAudio) {
            voiceSessionStore.completeLiveTeleprompterVoice();
            voiceSessionStore.setVoiceRuntimeState({ isSpeaking: false });
            voiceTurnArbitrator.transition(isVoiceSessionActiveRef.current ? 'listening' : 'idle');
          }
          scheduleRealtimeSpeechDuckRelease(120);
          const activeRt = realtimeActiveTurnRef.current;
          const boundTid = voiceSessionStore.getActiveSessionScopeKey();
          const trimmedReply = (activeRt?.replyAcc || '').trim();
          const isTurnTerminal =
            ev.type === 'response.done' ||
            ev.type === 'turnComplete' ||
            (ev.type === 'response.audio_transcript.done' &&
              Boolean((ev as { turnComplete?: boolean }).turnComplete));
          const hasPendingTool = Boolean(bridge.hasPendingToolTurn());
          if (activeRt && (trimmedReply.length > 0 || activeRt.receipts.length > 0)) {
            const completedAt = Math.max(activeRt.createdAt + 1, Date.now());
            const turnSource = activeRt.source ?? 'voz';
            if (boundTid) {
              voiceSessionStore.addThreadVoiceTurn(boundTid, {
                turnId: activeRt.turnId,
                userPrompt: activeRt.userPrompt,
                source: turnSource,
                strategy: 'realtime',
                overallSuccess: true,
                ...(activeRt.receipts.length > 0 ? { receipts: activeRt.receipts } : {}),
                ...(trimmedReply ? { reply: trimmedReply } : {}),
                createdAt: activeRt.createdAt,
                completedAt,
              });
              if (
                boundTid === ARGOS_DIRECTOR_SESSION_KEY &&
                shouldPromoteDirectorVoiceSession(voiceSessionStore.getDirectorTurns())
              ) {
                void promoteDirectorVoiceSessionInBackground({ workspaceId });
              } else if (
                trimmedReply &&
                boundTid !== ARGOS_DIRECTOR_SESSION_KEY &&
                !isEphemeralDraftId(boundTid) &&
                isTauriEnvironment() &&
                classifyVoiceTurnTimelineVisibility({ receipts: activeRt.receipts, reply: trimmedReply }) === 'thinker_milestone'
              ) {
                void syncVoiceTurnToThread({ threadId: boundTid, voiceTurnId: activeRt.turnId, userPrompt: activeRt.userPrompt, assistantReply: trimmedReply, source: turnSource, strategy: 'realtime', createdAtUnixMs: activeRt.createdAt, completedAtUnixMs: completedAt }).catch((err) => {
                  console.warn('[ArgosStrip] syncVoiceTurnToThread realtime failed:', err);
                });
              }
            }
            if (isTurnTerminal && !hasPendingTool && trimmedReply.length > 0) {
              realtimeActiveTurnRef.current = null;
            }
          } else if (activeRt && isTurnTerminal && !hasPendingTool && ev.type === 'response.done') {
            realtimeActiveTurnRef.current = null;
          }
        }
      },
      onClearAudio: () => {
        clearRealtimeDuckTimer();
        void releaseAudioDuckingHold('agent_speaking', { suppressCue: true });
        realtimeReplyCharsRef.current = 0;
        const player = pcmPlayerRef.current;
        const currentTime = player ? player.getTiming().currentTime : 0;
        player?.clearWithRamp(20);
        voiceSessionStore.freezeLiveVoiceSpokenChars(currentTime);
        voiceSessionStore.setVoiceRuntimeState({ isSpeaking: false });
        voiceSessionStore.setSpeakerAudioLevel(0);
        voiceTurnArbitrator.transition(isVoiceSessionActiveRef.current ? 'listening' : 'idle');
      },
      onUserSpeech: (ev) => {
        touchAutoSleep('realtime-user-speech');
        if (ev.interim) {
          realtimeReplyCharsRef.current = 0;
        }
        voiceTurnArbitrator.transition(ev.interim ? 'user_speaking' : 'thinking');
        if (ev.text || !ev.interim) {
          const fullText = voiceSessionStore.upsertLiveTeleprompterUser(ev.text, ev.interim, {
            append: Boolean(ev.delta),
          });
          voiceSessionStore.setVoiceRuntimeState({
            interimTranscript: ev.interim ? fullText : '',
          });
          if (fullText) {
            voiceSessionStore.setVoiceError(null);
          }
          if (!ev.interim && fullText) {
            const scopeTid = voiceSessionStore.getActiveSessionScopeKey();
            if (scopeTid) {
              const existingRt = realtimeActiveTurnRef.current;
              if (existingRt && !existingRt.userPrompt.trim()) {
                existingRt.userPrompt = fullText;
                voiceSessionStore.addThreadVoiceTurn(scopeTid, {
                  turnId: existingRt.turnId,
                  userPrompt: fullText,
                  source: existingRt.source ?? 'voz',
                  strategy: 'realtime',
                  ...(existingRt.receipts.length > 0 ? { receipts: existingRt.receipts } : {}),
                  ...(existingRt.replyAcc.trim() ? { reply: existingRt.replyAcc.trim() } : {}),
                  createdAt: existingRt.createdAt,
                });
              } else {
                const turnId = `rt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
                const createdAt = Date.now();
                realtimeActiveTurnRef.current = {
                  turnId,
                  userPrompt: fullText,
                  source: 'voz',
                  createdAt,
                  replyAcc: '',
                  receipts: [],
                };
                voiceSessionStore.addThreadVoiceTurn(scopeTid, {
                  turnId,
                  userPrompt: fullText,
                  source: 'voz',
                  strategy: 'realtime',
                  createdAt,
                });
              }
            }
          }
        }
      },
      onToolExecuted: (ev) => {
        const incoming = ev.receipts ?? [];
        if (incoming.length === 0) return;
        const scopeTid = voiceSessionStore.getActiveSessionScopeKey();
        if (!scopeTid) return;
        const now = Date.now();
        if (!realtimeActiveTurnRef.current) {
          realtimeActiveTurnRef.current = {
            turnId: `rt-tool-${now}-${Math.random().toString(36).slice(2, 6)}`,
            userPrompt: '',
            createdAt: now,
            replyAcc: '',
            receipts: [],
          };
        }
        const activeRt = realtimeActiveTurnRef.current;
        activeRt.receipts = [...activeRt.receipts, ...incoming];
        voiceSessionStore.addThreadVoiceTurn(scopeTid, {
          turnId: activeRt.turnId,
          userPrompt: activeRt.userPrompt,
          source: 'voz',
          strategy: 'realtime',
          overallSuccess: ev.ok,
          receipts: activeRt.receipts,
          ...(activeRt.replyAcc.trim() ? { reply: activeRt.replyAcc.trim() } : {}),
          createdAt: activeRt.createdAt,
        });
      },
      onStatusError: (errMsg) => {
        clearRealtimeDuckTimer();
        void releaseAudioDuckingHold('agent_speaking', { suppressCue: true });
        reconnectPulseStopRef.current?.();
        reconnectPulseStopRef.current = null;
        playVoiceErrorCue(loadOperatorConfig().voiceVolume ?? 100);
        voiceSessionStore.setVoiceError({
          message: errMsg,
          at: Date.now(),
          retryable: true,
          openPrivacySettings: /perm|mic|access|deni/i.test(errMsg),
        });
      },
      onHangUp: () => {
        voiceSessionStore.stopSession();
      },
    });
    realtimeBridgeRef.current = bridge;

    const initialSnap = voiceSessionStore.getSnapshot();
    const initialMode = initialSnap.boundThreadId ? 'thread' : 'code';

    void Promise.all([
      buildEnrichedTurnContext(initialMode, workspaceId).catch(() => ({
        workspaceId: workspaceId ?? undefined,
        mode: initialMode,
        boundThreadId: initialSnap.boundThreadId ?? undefined,
        voiceSessionActive: true,
      })),
      buildLiveWorkRadar({
        workspaceId,
        includeReplies: false,
        timeoutMs: 350,
      }).catch(() => null),
    ])
      .then(([enrichedCtx, radar]) => {
        if (!isVoiceSessionActiveRef.current || realtimeBridgeRef.current !== bridge) {
          return null;
        }
        const instructions = buildRealtimeSessionInstructions(enrichedCtx, radar);
        bridge.syncInspectedContext(enrichedCtx);
        const snap = voiceSessionStore.getSnapshot();
        const tier = resolveVoiceAuthorityTier({ boundAgentId: snap.boundAgentId, boundThreadId: snap.boundThreadId ?? undefined, directorMode: Boolean(snap.directorMode) });
        return bridge.connect({ provider, apiKey, endpoint, voice: providerVoice, ...(model ? { model } : {}), instructions, deviceId: micDeviceId || null, isBoundAgent: tier === 'specialist', authorityTier: tier, asrHints: buildAsrHints(enrichedCtx) });
      })
      .then(async (res) => {
        reconnectPulseStopRef.current?.();
        reconnectPulseStopRef.current = null;
        if (!res || !isVoiceSessionActiveRef.current || realtimeBridgeRef.current !== bridge) {
          void bridge.disconnect();
          return;
        }
        if (res.activeTransport === 'realtime') {
          realtimeActiveRef.current = true;
          const snapAtConnect = voiceSessionStore.getSnapshot();
          const stageAtConnect = getLiveStageSnapshot();
          const stageFocusAtConnect =
            stageAtConnect.focusedThreadId || stageAtConnect.selectedThreadId || '';
          prevRealtimeContextKeyRef.current = `${workspaceId ?? ''}|${
            snapAtConnect.boundAgentId ?? ''
          }|${snapAtConnect.boundThreadId ?? ''}|${stageFocusAtConnect}`;
          autoSleepGuardRef.current?.start();
          voiceSessionStore.setActiveTransport('realtime', res.provider ?? provider);
          voiceTurnArbitrator.transition('listening');
          realtimeAudioLevelUnsubRef.current?.();
          const unsubLevel = await subscribeNativeAudioEvents({
            onAudioLevel: (lvl) => {
              if (!realtimeActiveRef.current) return;
              voiceSessionStore.setLiveAudioLevel(lvl);
            },
          });
          if (!isVoiceSessionActiveRef.current || realtimeBridgeRef.current !== bridge) {
            unsubLevel();
            realtimeAudioLevelUnsubRef.current = null;
            void bridge.disconnect();
            return;
          }
          realtimeAudioLevelUnsubRef.current = unsubLevel;
          void bridge.subscribeEvents(async () => {
            const snap = voiceSessionStore.getSnapshot();
            const mode = snap.boundThreadId ? 'thread' : 'code';
            try {
              const enriched = await buildEnrichedTurnContext(mode, workspaceId);
              return {
                ...enriched,
                mode,
                boundThreadId: snap.boundThreadId ?? enriched.boundThreadId,
                voiceSessionActive: true,
              };
            } catch {
              return {
                workspaceId: workspaceId ?? undefined,
                mode,
                boundThreadId: snap.boundThreadId ?? undefined,
                voiceSessionActive: true,
              };
            }
          });
          const snap = voiceSessionStore.getSnapshot();
          if (snap.micMuted || snap.isPausedForDictation) {
            void bridge.setMuted(true);
            void releaseAudioDuckingHold('mic', { suppressCue: true });
          } else {
            void acquireAudioDuckingHold('mic', { suppressCue: true });
          }
        }
      });
  };

  const [stageFocusThreadId, setStageFocusThreadId] = useState<string>(() => {
    const snap = getLiveStageSnapshot();
    return snap.focusedThreadId || snap.selectedThreadId || '';
  });

  useEffect(() => {
    return subscribeStageSnapshot(() => {
      const snap = getLiveStageSnapshot();
      const nextFocus = snap.focusedThreadId || snap.selectedThreadId || '';
      setStageFocusThreadId((prev) => (prev === nextFocus ? prev : nextFocus));
    });
  }, []);

  // Rebuild and push Realtime instructions when workspace, bound autonomous agent, bound thread, or focused UI thread changes mid-call.
  useEffect(() => {
    const contextKey = `${workspaceId ?? ''}|${voiceSession.boundAgentId ?? ''}|${voiceSession.boundThreadId ?? ''}|${stageFocusThreadId}`;
    if (!realtimeActiveRef.current || !realtimeBridgeRef.current?.isConnected()) {
      prevRealtimeContextKeyRef.current = contextKey;
      return;
    }
    if (prevRealtimeContextKeyRef.current === contextKey) {
      return;
    }
    prevRealtimeContextKeyRef.current = contextKey;

    const bridge = realtimeBridgeRef.current;
    const snap = voiceSessionStore.getSnapshot();
    const mode = snap.boundThreadId ? 'thread' : 'code';
    let cancelled = false;

    void Promise.all([
      buildEnrichedTurnContext(mode, workspaceId).catch(() => ({
        workspaceId: workspaceId ?? undefined,
        mode,
        boundThreadId: snap.boundThreadId ?? undefined,
        voiceSessionActive: true,
      })),
      buildLiveWorkRadar({
        workspaceId,
        includeReplies: false,
        timeoutMs: 350,
      }).catch(() => null),
    ])
      .then(([enrichedCtx, radar]) => {
        if (
          cancelled ||
          !realtimeActiveRef.current ||
          realtimeBridgeRef.current !== bridge ||
          !bridge.isConnected()
        ) {
          return;
        }
        const instructions = buildRealtimeSessionInstructions(enrichedCtx, radar);
        bridge.syncInspectedContext(enrichedCtx);
        return bridge.updateInstructions(instructions);
      })
      .catch((err) => {
        console.warn('[ArgosStrip] Failed to refresh realtime instructions:', err);
      });

    return () => {
      cancelled = true;
    };
  }, [workspaceId, voiceSession.boundAgentId, voiceSession.boundThreadId, stageFocusThreadId]);

  // Register hybrid text turn executor so Thread Voice Mode text inputs share the exact same
  // 14-turn memory, planner, TTS playback, and mic re-arming loop.
  useEffect(() => {
    voiceSessionStore.registerTextTurnExecutor(async (text, threadId, wsId) => {
      setManualCommandResult(null);
      touchAutoSleep('text-turn');
      voiceSessionStore.upsertLiveTeleprompterUser(text, false);
      if (voiceRef.current.isListening) {
        voiceRef.current.stopListening();
      }
      const turnId = `turn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const startedAt = Date.now();
      const scopeThreadId = threadId || voiceSessionStore.getActiveSessionScopeKey();
      if (scopeThreadId) {
        voiceSessionStore.addThreadVoiceTurn(scopeThreadId, {
          turnId,
          userPrompt: text,
          source: 'texto',
          strategy: realtimeActiveRef.current ? 'realtime' : undefined,
          createdAt: startedAt,
        });
      }
      if (realtimeActiveRef.current && realtimeBridgeRef.current?.isConnected()) {
        // S4: Intercept high-confidence Tier-A Director UI typed commands locally before cloud Realtime round-trip.
        const snapFast = voiceSessionStore.getSnapshot();
        const fastDirMode = Boolean(snapFast.directorMode);
        const fastTier = resolveVoiceAuthorityTier({ boundAgentId: snapFast.boundAgentId, boundThreadId: snapFast.boundThreadId ?? undefined, directorMode: fastDirMode });
        const fastAuth = { directorMode: fastDirMode, voiceAuthorityTier: fastTier, directorAuthorized: fastTier === 'argos_global' };
        const fastCtx = { ...captureFastStageContext('thread', wsId ?? workspaceId), ...fastAuth };
        const fastUi = parseDirectorUiIntent(text, {
          stage: fastCtx.stage,
          directorAuthorized: fastCtx.directorAuthorized,
          activeThreads: fastCtx.activeThreads,
          autonomousAgents: fastCtx.autonomousAgents,
        });
        if (fastUi.match && fastUi.match.tier === 'tier_a_zero_ipc') {
          const execRes = await executePlan(
            {
              strategy: 'heuristic',
              actions: fastUi.match.actions,
              reply: fastUi.match.reply,
            },
            fastCtx,
            turnId
          );
          for (const action of fastUi.match.actions) {
            realtimeBridgeRef.current.recordLocalIdempotentAction(
              action.type,
              action as unknown as Record<string, unknown>
            );
          }
          const opCfg = loadOperatorConfig();
          if (execRes.overallSuccess && !callSpeakerMutedRef.current && !voiceSessionStore.getSnapshot().speakerMuted) {
            playVoiceActionCue(opCfg.voiceVolume ?? 100);
          }
          if (scopeThreadId) {
            voiceSessionStore.addThreadVoiceTurn(scopeThreadId, {
              turnId,
              userPrompt: text,
              reply: execRes.reply,
              source: 'texto',
              strategy: 'heuristic',
              overallSuccess: execRes.overallSuccess,
              receipts: execRes.receipts,
              createdAt: startedAt,
              completedAt: Math.max(startedAt + 1, Date.now()),
            });
          }
          const updatedStageCtx = { ...captureFastStageContext('thread', wsId ?? workspaceId), ...fastAuth };
          void realtimeBridgeRef.current.updateInstructions(
            buildRealtimeSessionInstructions(updatedStageCtx, null)
          );
          return;
        }

        realtimeActiveTurnRef.current = {
          turnId,
          userPrompt: text,
          source: 'texto',
          createdAt: startedAt,
          replyAcc: '',
          receipts: [],
        };
        if (
          voiceSessionStore.getSnapshot().visualSightMode !== 'off' &&
          isVisualSightCue(text)
        ) {
          const sight = await captureInternalVisualSight().catch(() => null);
          if (sight?.imageJpegBase64) {
            await realtimeBridgeRef.current.sendVisualFrame(
              sight.imageJpegBase64,
              `Vista actual de Kite (${sight.stageSummary})`
            );
          }
        }
        const sent = await realtimeBridgeRef.current.sendUserText(text);
        if (sent) {
          return;
        }
        if (realtimeActiveTurnRef.current?.turnId === turnId) {
          realtimeActiveTurnRef.current = null;
        }
      }
      try {
        const res = await turn.runTurn(text, {
          turnId,
          source: 'texto',
          workspaceId: wsId ?? workspaceId,
          mode: 'thread',
        });
        if (res?.reply && !realtimeActiveRef.current) {
          const opCfg = loadOperatorConfig();
          const willSpeakTts =
            opCfg.ttsEnabled !== false &&
            !callSpeakerMutedRef.current &&
            !voiceSessionStore.getSnapshot().speakerMuted;
          publishCascadedTeleprompterReply(res.reply, {
            willSpeakTts,
            rate: opCfg.ttsRate || 1.0,
          });
        }
        recordThreadVoiceTurn(
          voiceSessionStore.getSnapshot().boundThreadId || scopeThreadId,
          text,
          'texto',
          res,
          startedAt
        );
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : translate(modsSecondaryAndArgosUiMessages, 'argosStripCmdError');
        const errScopeId = voiceSessionStore.getSnapshot().boundThreadId || scopeThreadId;
        if (errScopeId) {
          voiceSessionStore.addThreadVoiceTurn(errScopeId, {
            turnId,
            userPrompt: text,
            source: 'texto',
            overallSuccess: false,
            reply: message,
            createdAt: startedAt,
            completedAt: Math.max(startedAt + 1, Date.now()),
          });
        }
        throw err;
      }
    });
    return () => {
      voiceSessionStore.registerTextTurnExecutor(null);
    };
  }, [recordThreadVoiceTurn, turn, workspaceId]);

  useEffect(() => {
    const syncFromStore = () => {
      const vs = voiceSessionStore.getSnapshot();
      const shouldBeActive = vs.phase === 'active' || vs.phase === 'starting';
      const nowMutedOrPaused = vs.isPausedForDictation || vs.micMuted;
      const wasMutedOrPaused = prevMutedOrPausedRef.current;
      prevMutedOrPausedRef.current = nowMutedOrPaused;

      if (shouldBeActive && !isVoiceSessionActiveRef.current) {
        setManualCommandResult(null);
        consecutiveEmptyCapturesRef.current = 0;
        setIsVoiceSessionActive(true);
        isVoiceSessionActiveRef.current = true;
        if (typeof window !== 'undefined') {
          (window as any).__kiteVoiceSessionActive = true;
        }
        turn.resetStage();
        if (!vs.speakerMuted && !callSpeakerMutedRef.current) {
          playVoiceConnectCue(loadOperatorConfig().voiceVolume ?? 100);
        }
        startVoiceTransportRef.current(nowMutedOrPaused);
      } else if (!shouldBeActive && isVoiceSessionActiveRef.current) {
        setManualCommandResult(null);
        consecutiveEmptyCapturesRef.current = 0;
        cancelPostSpeechRearm();
        setIsVoiceSessionActive(false);
        isVoiceSessionActiveRef.current = false;
        if (typeof window !== 'undefined') {
          (window as any).__kiteVoiceSessionActive = false;
        }
        autoSleepGuardRef.current?.stop();
        reconnectPulseStopRef.current?.();
        reconnectPulseStopRef.current = null;
        realtimeActiveRef.current = false;
        realtimeAudioLevelUnsubRef.current?.();
        realtimeAudioLevelUnsubRef.current = null;
        realtimeActiveTurnRef.current = null;
        void realtimeBridgeRef.current?.disconnect();
        realtimeBridgeRef.current = null;
        pcmPlayerRef.current?.clearWithRamp(20);
        clearRealtimeDuckTimer();
        void releaseAllAudioDuckingHolds({ suppressCue: true });
        voiceSessionStore.setSpeakerAudioLevel(0);
        if (!vs.speakerMuted && !callSpeakerMutedRef.current) {
          playVoiceDisconnectCue(loadOperatorConfig().voiceVolume ?? 100);
        }
        disarmBargeInMonitor();
        activeSpeechQueueRef.current?.abort();
        activeSpeechQueueRef.current = null;
        voiceRef.current.stopListening({ release: true });
        ttsNarrator.stop();
        setSpeakingTts(false);
        voiceTurnArbitrator.transition('idle');
      } else if (shouldBeActive) {
        if (realtimeActiveRef.current && nowMutedOrPaused !== wasMutedOrPaused) {
          void realtimeBridgeRef.current?.setMuted(nowMutedOrPaused);
          if (nowMutedOrPaused) {
            void releaseAudioDuckingHold('mic', { suppressCue: true });
          } else {
            void acquireAudioDuckingHold('mic', { suppressCue: true });
          }
        }
        if (nowMutedOrPaused) {
          cancelPostSpeechRearm();
          disarmBargeInMonitor();
          if (voiceRef.current.isListening) {
            voiceRef.current.stopListening({ release: true });
          } else if (!realtimeActiveRef.current && !wasMutedOrPaused) {
            void releaseOperatorCapture();
          }
        } else if (
          wasMutedOrPaused &&
          !realtimeActiveRef.current &&
          vs.activeTransport !== 'realtime' &&
          !voiceRef.current.isListening &&
          !voiceRef.current.isTranscribing &&
          !voiceRef.current.isFatalError &&
          !turn.busy &&
          !speakingTts
        ) {
          consecutiveEmptyCapturesRef.current = 0;
          void voiceRef.current.startListening({ continuous: true });
        }
        if (vs.speakerMuted) {
          clearRealtimeDuckTimer();
          void releaseAudioDuckingHold('agent_speaking', { suppressCue: true });
          pcmPlayerRef.current?.clearWithRamp(20);
          voiceSessionStore.setSpeakerAudioLevel(0);
        }
        if (vs.speakerMuted && speakingTts) {
          activeSpeechQueueRef.current?.abort();
          activeSpeechQueueRef.current = null;
          ttsNarrator.stop();
          setSpeakingTts(false);
          voiceTurnArbitrator.transition('listening');
        }
      }
    };

    syncFromStore();
    return voiceSessionStore.subscribe(syncFromStore);
  }, [speakingTts, turn, cancelPostSpeechRearm]);

  // Track consecutive empty silence captures so continuous mode backs off calmly instead of spinning
  useEffect(() => {
    const wasListening = prevListeningRef.current;
    prevListeningRef.current = voice.isListening;
    if (
      wasListening &&
      !voice.isListening &&
      !voice.isTranscribing &&
      !turn.busy &&
      !voice.transcript.trim() &&
      !voice.error
    ) {
      if (isHandsFreeReplyActive()) {
        consecutiveEmptyCapturesRef.current = 0;
      } else {
        consecutiveEmptyCapturesRef.current += 1;
      }
    }
  }, [voice.isListening, voice.isTranscribing, voice.transcript, voice.error, turn.busy]);

  // Continuous listening loop: re-arm microphone with calm backoff on silence and stop on fatal STT errors
  useEffect(() => {
    const vsInit = voiceSessionStore.getSnapshot();
    if (!isVoiceSessionActive || realtimeActiveRef.current || vsInit.activeTransport === 'realtime') {
      return;
    }
    if (postSpeechRearmTimerRef.current !== null) return;
    if (voice.isListening || voice.isTranscribing || turn.busy || speakingTts || voice.error || voice.isFatalError) {
      return;
    }
    if (
      vsInit.micMuted ||
      vsInit.isPausedForDictation ||
      (vsInit.phase !== 'active' && vsInit.phase !== 'starting')
    ) {
      return;
    }

    if (isHandsFreeReplyActive()) {
      consecutiveEmptyCapturesRef.current = 0;
    }

    const delayMs =
      consecutiveEmptyCapturesRef.current > 0
        ? Math.min(3200, 1200 + (consecutiveEmptyCapturesRef.current - 1) * 400)
        : 350;

    const timer = window.setTimeout(() => {
      const latest = voiceSessionStore.getSnapshot();
      if (
        isVoiceSessionActiveRef.current &&
        !realtimeActiveRef.current &&
        latest.activeTransport !== 'realtime' &&
        (latest.phase === 'active' || latest.phase === 'starting') &&
        !latest.micMuted &&
        !latest.isPausedForDictation &&
        !voiceRef.current.isListening &&
        !voiceRef.current.isTranscribing &&
        !voiceRef.current.isFatalError
      ) {
        void voiceRef.current.startListening({ continuous: true });
      }
    }, delayMs);

    return () => window.clearTimeout(timer);
  }, [
    isVoiceSessionActive,
    voice.isListening,
    voice.isTranscribing,
    voice.error,
    voice.isFatalError,
    turn.busy,
    speakingTts,
  ]);

  useEffect(() => {
    const trimmed = voice.interimTranscript.trim();
    if (isVoiceSessionActive && trimmed) {
      touchAutoSleep('interim-transcript');
      voiceSessionStore.setVoiceError(null);
      voiceSessionStore.upsertLiveTeleprompterUser(trimmed, true);
    }
  }, [isVoiceSessionActive, voice.interimTranscript, touchAutoSleep]);

  useEffect(() => {
    if (!voice.error) return;
    const msg = voice.error;
    playVoiceErrorCue(loadOperatorConfig().voiceVolume ?? 100);
    voiceSessionStore.setVoiceError({
      message: msg,
      at: Date.now(),
      retryable: true,
      openPrivacySettings: /perm|mic|access|deni/i.test(msg),
    });
  }, [voice.error]);

  useEffect(() => {
    if (!isVoiceSessionActive) return;
    const player = pcmPlayerRef.current;
    if (!player) return;
    const timer = window.setInterval(() => {
      const level = player.getSpeakerLevel();
      const timing = player.getTiming();
      const isPlaying = timing.scheduledEnd > timing.currentTime + 0.02;
      if (isPlaying || level > 0.005) {
        voiceSessionStore.setSpeakerAudioLevel(level);
      } else if (voiceSessionStore.getSnapshot().speakerAudioLevel) {
        voiceSessionStore.setSpeakerAudioLevel(0);
        if (realtimeActiveRef.current) {
          voiceSessionStore.completeLiveTeleprompterVoice();
          voiceSessionStore.setVoiceRuntimeState({ isSpeaking: false });
          voiceTurnArbitrator.transition(isVoiceSessionActiveRef.current ? 'listening' : 'idle');
        }
      }
    }, 80);
    return () => window.clearInterval(timer);
  }, [isVoiceSessionActive, speakingTts]);

  useEffect(() => {
    voiceSessionStore.setVoiceRuntimeState({
      isListening: voice.isListening,
      isTranscribing: voice.isTranscribing,
      isSpeaking: speakingTts,
      interimTranscript: voice.interimTranscript,
    });
  }, [voice.isListening, voice.isTranscribing, speakingTts, voice.interimTranscript]);

  useEffect(() => {
    voiceSessionStore.setActiveTurnStage(turn.stage, turn.stageLabel);
  }, [turn.stage, turn.stageLabel]);

  // S2 / S5: Proactive speech callback shared by subagent return, terminal & external work watchers.
  // Routes through Realtime `sendProactiveUpdate` when Realtime S2S is active so Cascaded TTS never overlaps it.
  const speakProactiveInSession = useCallback((text: string) => {
    const vs = voiceSessionStore.getSnapshot();
    if (
      callSpeakerMutedRef.current ||
      vs.speakerMuted ||
      vs.progressUpdatesEnabled === false ||
      (vs.phase !== 'active' && vs.phase !== 'starting')
    ) {
      return;
    }
    touchAutoSleep('proactive-tts');
    if (realtimeActiveRef.current || vs.activeTransport === 'realtime') {
      if (realtimeBridgeRef.current?.isConnected()) {
        void realtimeBridgeRef.current.sendProactiveUpdate(text);
      }
      return;
    }
    if (voiceRef.current.isListening) {
      voiceRef.current.stopListening();
    }
    activeSpokenTurnRef.current = { threadId: vs.boundThreadId };
    setSpeakingTts(true);
    voiceTurnArbitrator.transition('speaking');
    const opConfig = loadOperatorConfig();
    publishCascadedTeleprompterReply(text, {
      willSpeakTts: true,
      rate: opConfig.ttsRate || 1.0,
    });
    ttsNarrator.speak(text, {
      voiceName: opConfig.persona?.voice || 'Ara',
      rate: opConfig.ttsRate || 1.0,
      lang: opConfig.persona?.language === 'en' ? 'en-US' : 'es-ES',
      ...buildCascadedTtsSyncCallbacks(text),
      onEnd: () => {
        voiceSessionStore.completeLiveTeleprompterVoice();
        registerActiveVoiceAudioTimingGetter(null, 'ttsNarrator');
        setSpeakingTts(false);
        if (isVoiceSessionActiveRef.current || isHandsFreeReplyActive()) {
          voiceTurnArbitrator.transition('post_tts_guard');
          schedulePostSpeechRearmRef.current(POST_TTS_ECHO_GUARD_MS);
        } else {
          voiceTurnArbitrator.transition('idle');
        }
      },
      onError: () => {
        voiceSessionStore.completeLiveTeleprompterVoice();
        registerActiveVoiceAudioTimingGetter(null, 'ttsNarrator');
        setSpeakingTts(false);
        if (isVoiceSessionActiveRef.current || isHandsFreeReplyActive()) {
          voiceTurnArbitrator.transition('post_tts_guard');
          schedulePostSpeechRearmRef.current(POST_TTS_ECHO_GUARD_MS);
        } else {
          voiceTurnArbitrator.transition('idle');
        }
      },
    });
  }, [touchAutoSleep]);

  // S2 / S5: Mount closed-loop subagent, terminal & external Thread/Agent work status watchers.
  useEffect(() => {
    const isVoiceOpen = () => {
      const vs = voiceSessionStore.getSnapshot();
      return vs.phase === 'active' || vs.phase === 'starting';
    };
    const stopSubagentWatcher = startSubagentReturnWatcher({
      speak: speakProactiveInSession,
      isVoiceSessionOpen: isVoiceOpen,
    });
    const stopDelegatedThreadWatcher = startDelegatedThreadWatcher({
      speak: speakProactiveInSession,
      isVoiceSessionOpen: isVoiceOpen,
    });
    const stopTerminalWatcher = startProactiveAgentWatcher({
      isVoiceSessionOpen: isVoiceOpen,
      sessionSpeak: speakProactiveInSession,
      reportAttention: () => {},
    });
    const stopWorkWatcher = startExternalWorkStatusWatcher({
      getWorkspaceId: () => workspaceId,
      isVoiceSessionOpen: isVoiceOpen,
      speak: speakProactiveInSession,
    });
    return () => {
      stopSubagentWatcher();
      stopDelegatedThreadWatcher();
      stopTerminalWatcher();
      stopWorkWatcher();
    };
  }, [speakProactiveInSession, workspaceId]);

  // S1 / S7: Full-duplex barge-in while Argos is speaking TTS OR thinking between turns.
  useEffect(() => {
    const vs = voiceSessionStore.getSnapshot();
    const isCascadedActive =
      isVoiceSessionActive &&
      !realtimeActiveRef.current &&
      vs.activeTransport !== 'realtime' &&
      !vs.micMuted &&
      !vs.isPausedForDictation &&
      (vs.phase === 'active' || vs.phase === 'starting');
    const canMonitorBargeIn =
      isCascadedActive &&
      (speakingTts || (turn.busy && !voice.isListening && !voice.isTranscribing));

    if (!canMonitorBargeIn) {
      disarmBargeInMonitor();
      return;
    }

    armBargeInMonitor(
      () => {
        cancelPostSpeechRearm();
        const wasThinking = turnBusyRef.current;
        voiceSessionStore.freezeLiveVoiceSpokenChars(getActiveVoiceAudioTime());
        activeSpeechQueueRef.current?.abort();
        activeSpeechQueueRef.current = null;
        ttsNarrator.stop();
        registerActiveVoiceAudioTimingGetter(null, 'ttsNarrator');
        setSpeakingTts(false);

        if (wasThinking) {
          turn.cancelActiveTurn();
        }

        const thinkingTurn = activeThinkingTurnRef.current;
        if (thinkingTurn?.threadId) {
          voiceSessionStore.markTurnInterrupted(thinkingTurn.threadId, thinkingTurn.turnId);
        }
        activeThinkingTurnRef.current = null;

        const spokenTurn = activeSpokenTurnRef.current;
        if (spokenTurn?.threadId && spokenTurn.turnId !== thinkingTurn?.turnId) {
          voiceSessionStore.markTurnInterrupted(spokenTurn.threadId, spokenTurn.turnId);
        }

        const latest = voiceSessionStore.getSnapshot();
        if (
          isVoiceSessionActiveRef.current &&
          (latest.phase === 'active' || latest.phase === 'starting') &&
          !latest.micMuted &&
          !latest.isPausedForDictation
        ) {
          void voiceRef.current.startListening({ continuous: true, fromBargeIn: true });
        }
      },
      { mode: speakingTts ? 'speaking' : 'thinking' }
    );

    return () => {
      disarmBargeInMonitor();
    };
  }, [
    speakingTts,
    turn.busy,
    turn.cancelActiveTurn,
    isVoiceSessionActive,
    voice.isListening,
    voice.isTranscribing,
    cancelPostSpeechRearm,
  ]);

  // When turn finishes with reply, auto-speak if TTS is enabled and not muted
  useEffect(() => {
    const reply = manualCommandResult?.reply || turn.lastTurn?.reply;
    const turnKey = manualCommandResult
      ? `manual-${manualCommandResult.reply}`
      : turn.lastTurn
        ? `turn-${turn.lastTurn.turnId || turn.lastTurn.reply}`
        : null;

    const vs = voiceSessionStore.getSnapshot();
    const shouldSpeakTurnStage = turn.stage === 'done' || turn.stage === 'error';
    if (shouldSpeakTurnStage && reply && !call.speakerMuted && !vs.speakerMuted && !realtimeActiveRef.current) {
      if (turnKey && lastSpokenTurnKeyRef.current === turnKey) {
        return;
      }
      lastSpokenTurnKeyRef.current = turnKey;
      // S4: Cue-only instant L0 UI hit already played Web Audio ack; skip TTS chatter and re-arm immediately.
      if (!manualCommandResult && turn.lastTurn?.fastUiCueOnly) {
        if (!turnKey || lastPublishedTurnKeyRef.current !== turnKey) {
          if (turnKey) {
            lastPublishedTurnKeyRef.current = turnKey;
          }
          publishCascadedTeleprompterReply(reply, {
            willSpeakTts: false,
            rate: loadOperatorConfig().ttsRate || 1.0,
          });
          voiceSessionStore.completeLiveTeleprompterVoice();
        }
        if (isVoiceSessionActiveRef.current || isHandsFreeReplyActive()) {
          schedulePostSpeechRearm(80);
        } else {
          voiceTurnArbitrator.transition('idle');
        }
        return;
      }
      activeSpokenTurnRef.current = {
        threadId: vs.boundThreadId,
        turnId: turn.lastTurn?.turnId,
      };
      setSpeakingTts(true);
      voiceTurnArbitrator.transition('speaking');
      const opConfig = loadOperatorConfig();
      touchAutoSleep('tts-start');
      if (!realtimeActiveRef.current && (!turnKey || lastPublishedTurnKeyRef.current !== turnKey)) {
        if (turnKey) {
          lastPublishedTurnKeyRef.current = turnKey;
        }
        publishCascadedTeleprompterReply(reply, {
          willSpeakTts: opConfig.ttsEnabled !== false,
          rate: opConfig.ttsRate || 1.0,
        });
      }
      ttsNarrator.speak(reply, {
        voiceName: opConfig.persona?.voice || 'Ara',
        rate: opConfig.ttsRate || 1.0,
        lang: opConfig.persona?.language === 'en' ? 'en-US' : 'es-ES',
        turnId: turn.lastTurn?.turnId,
        ...buildCascadedTtsSyncCallbacks(reply),
        onEnd: () => {
          setSpeakingTts(false);
          registerActiveVoiceAudioTimingGetter(null, 'ttsNarrator');
          if (!realtimeActiveRef.current) {
            voiceSessionStore.completeLiveTeleprompterVoice();
          }
          touchAutoSleep('tts-end');
          if (isVoiceSessionActiveRef.current || isHandsFreeReplyActive()) {
            voiceTurnArbitrator.transition('post_tts_guard');
            schedulePostSpeechRearm(POST_TTS_ECHO_GUARD_MS);
          } else {
            voiceTurnArbitrator.transition('idle');
          }
        },
        onError: () => {
          setSpeakingTts(false);
          registerActiveVoiceAudioTimingGetter(null, 'ttsNarrator');
          if (!realtimeActiveRef.current) {
            voiceSessionStore.completeLiveTeleprompterVoice();
          }
          touchAutoSleep('tts-error');
          if (isVoiceSessionActiveRef.current || isHandsFreeReplyActive()) {
            voiceTurnArbitrator.transition('post_tts_guard');
            schedulePostSpeechRearm(POST_TTS_ECHO_GUARD_MS);
          } else {
            voiceTurnArbitrator.transition('idle');
          }
        },
      });
    } else if ((turn.stage === 'done' || turn.stage === 'error') && canRearmVoiceSessionMic()) {
      voiceTurnArbitrator.transition('listening');
      // Re-arm microphone immediately if TTS was muted or had no reply
      schedulePostSpeechRearm(0);
    }
  }, [
    turn.stage,
    turn.lastTurn,
    manualCommandResult,
    call.speakerMuted,
    canRearmVoiceSessionMic,
    schedulePostSpeechRearm,
  ]);

  // Toggle continuous voice session (S5)
  const handleToggleVoiceSession = useCallback(async () => {
    setManualCommandResult(null);
    if (isVoiceSessionActiveRef.current) {
      cancelPostSpeechRearm();
      voiceSessionStore.stopSession();
      setIsVoiceSessionActive(false);
      isVoiceSessionActiveRef.current = false;
      if (typeof window !== 'undefined') {
        (window as any).__kiteVoiceSessionActive = false;
      }
      disarmBargeInMonitor();
      clearRealtimeDuckTimer();
      void releaseAllAudioDuckingHolds({ suppressCue: true });
      activeSpeechQueueRef.current?.abort();
      activeSpeechQueueRef.current = null;
      voice.stopListening({ release: true });
      ttsNarrator.stop();
      registerActiveVoiceAudioTimingGetter(null, 'ttsNarrator');
      setSpeakingTts(false);
      voiceTurnArbitrator.transition('idle');
      return;
    }

    cancelPostSpeechRearm();
    ttsNarrator.stop();
    setSpeakingTts(false);
    if (call.muted && onToggleMute) {
      onToggleMute();
    } else if (voiceSessionStore.getSnapshot().micMuted) {
      voiceSessionStore.setMicMuted(false);
    }
    if (voice.error) {
      voice.clearError();
    }
    turn.resetStage();
    voiceSessionStore.startSession(null, 'orb');
    setIsVoiceSessionActive(true);
    isVoiceSessionActiveRef.current = true;
    if (typeof window !== 'undefined') {
      (window as any).__kiteVoiceSessionActive = true;
    }

    try {
      const cfgNow = loadOperatorConfig();
      if (!(cfgNow.voiceTransportMode === 'realtime' && isTauriEnvironment()) && !voice.isListening) {
        await voice.startListening({ continuous: true });
      }
    } catch {
      voiceSessionStore.stopSession();
      setIsVoiceSessionActive(false);
      isVoiceSessionActiveRef.current = false;
      if (typeof window !== 'undefined') {
        (window as any).__kiteVoiceSessionActive = false;
      }
    }
  }, [call.muted, onToggleMute, turn, voice, cancelPostSpeechRearm]);

  // Toggle one-shot voice dictation
  const handleToggleVoice = useCallback(async () => {
    // Unconditionally stop TTS on user interruption (barge-in)
    cancelPostSpeechRearm();
    activeSpeechQueueRef.current?.abort();
    activeSpeechQueueRef.current = null;
    ttsNarrator.stop();
    registerActiveVoiceAudioTimingGetter(null, 'ttsNarrator');
    setSpeakingTts(false);

    if (call.muted && onToggleMute) {
      onToggleMute();
    } else if (voiceSessionStore.getSnapshot().micMuted) {
      voiceSessionStore.setMicMuted(false);
    }
    if (voice.error) {
      voice.clearError();
    }
    if (voice.isListening) {
      voice.stopListening();
      return;
    }
    setOrbPulseKey((k) => k + 1);
    if (turnBusyRef.current) {
      turn.cancelActiveTurn();
    } else {
      turn.resetStage();
    }
    await voice.startListening();
  }, [voice, call.muted, onToggleMute, turn, cancelPostSpeechRearm]);

  // Handle speaker toggle (TTS aloud narration)
  const handleToggleSpeaker = useCallback(() => {
    if (speakingTts || activeSpeechQueueRef.current) {
      activeSpeechQueueRef.current?.abort();
      activeSpeechQueueRef.current = null;
      ttsNarrator.stop();
      registerActiveVoiceAudioTimingGetter(null, 'ttsNarrator');
      setSpeakingTts(false);
    }
    if (onToggleSpeaker) {
      onToggleSpeaker();
    } else {
      voiceSessionStore.toggleSpeakerMuted();
    }
  }, [speakingTts, onToggleSpeaker]);

  // Universal pointer drag handler with window-level listeners
  const handlePointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    // Don't drag if clicking directly on a button
    if (target.tagName === 'BUTTON' || target.closest('button')) return;

    e.preventDefault();
    e.stopPropagation();

    const startX = e.clientX;
    const startY = e.clientY;
    const initialPos = { ...pointRef.current };
    let hasDragged = false;

    const isOrbHandle =
      target.classList.contains('zed-float__handle') ||
      target.classList.contains('argos-float__handle') ||
      !!target.closest('.zed-float__orb-container');

    let isHoldingToTalk = false;
    let holdTimer: ReturnType<typeof setTimeout> | null = null;
    const pressStartTime = Date.now();

    if (isOrbHandle && !voice.isListening) {
      if (voice.error) {
        voice.clearError();
      }
      turn.resetStage();
      holdTimer = setTimeout(async () => {
        if (!hasDragged) {
          isHoldingToTalk = true;
          activeSpeechQueueRef.current?.abort();
          activeSpeechQueueRef.current = null;
          ttsNarrator.stop();
          registerActiveVoiceAudioTimingGetter(null, 'ttsNarrator');
          setSpeakingTts(false);
          if (call.muted && onToggleMute) {
            onToggleMute();
          }
          await voice.startListening();
        }
      }, 400);
    }

    const onPointerMove = (moveEv: PointerEvent) => {
      const dx = moveEv.clientX - startX;
      const dy = moveEv.clientY - startY;

      if (!hasDragged) {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
        hasDragged = true;
        setIsDragging(true);

        if (holdTimer) {
          clearTimeout(holdTimer);
          holdTimer = null;
        }
        if (isHoldingToTalk) {
          isHoldingToTalk = false;
          voice.stopListening();
        }
      }

      const nextPos = clampPoint(initialPos.x + dx, initialPos.y + dy);
      setPoint(nextPos);
      pointRef.current = nextPos;
    };

    const onPointerUp = async () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);

      if (holdTimer) {
        clearTimeout(holdTimer);
        holdTimer = null;
      }

      if (hasDragged) {
        savePoint(pointRef.current);
      } else if (isHoldingToTalk) {
        isHoldingToTalk = false;
        const elapsed = Date.now() - pressStartTime;
        // A short press starts listening and stays open. Only a real hold sends.
        if (elapsed > 900) {
          voice.stopListening();
        }
      } else if (isOrbHandle) {
        // Clean tap on sphere (< 400ms) -> toggle voice dictation
        await handleToggleVoice();
      }

      setIsDragging(false);
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
  };

  // Global keyboard shortcuts while the floating assistant is visible
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Prevent repeated firing when holding down key
      if (e.repeat) return;

      // Escape:
      // - Double-Escape within 600ms ALWAYS triggers emergency Argos abort (clears visual overlays,
      //   stops TTS, halts active voice capture/turn, even in Thread Voice Mode).
      // - Single-Escape preserves modal/overlay dismissal and only closes the floating orb when visible.
      if (e.key === 'Escape') {
        const now = Date.now();
        const isDoubleEscape = now - lastEscapePressAtRef.current <= 600;
        lastEscapePressAtRef.current = now;

        if (isDoubleEscape) {
          const hadOverlays = getStageOverlaySnapshot().annotations.length > 0;
          const hadVoice =
            isVoiceSessionActiveRef.current ||
            voice.isListening ||
            ttsNarrator.isSpeaking();
          if (hadOverlays || hadVoice) {
            e.preventDefault();
            clearStageOverlays();
            cancelPostSpeechRearm();
            ttsNarrator.stop();
            voice.stopListening();
            void releaseOperatorCapture();
            if (isVoiceSessionActiveRef.current) {
              voiceSessionStore.stopSession();
              onEndCall?.();
            }
            return;
          }
        }

        if (hideFloatingOrb || isTerminalTarget(e.target)) {
          return;
        }
        e.preventDefault();
        clearStageOverlays();
        cancelPostSpeechRearm();
        voiceSessionStore.stopSession();
        ttsNarrator.stop();
        voice.stopListening();
        void releaseOperatorCapture();
        onEndCall?.();
        return;
      }

      // Ctrl+Shift+V or Alt+V: Toggle voice dictation
      const isVoiceShortcut =
        ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'v' || e.key === 'V')) ||
        (e.altKey && (e.key === 'v' || e.key === 'V'));

      if (isVoiceShortcut) {
        e.preventDefault();
        void handleToggleVoice();
      }
    };

    const handleVoiceEvent = () => {
      void handleToggleVoice();
    };
    const handleVoiceSessionEvent = () => {
      void handleToggleVoiceSession();
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('kite:toggle-voice', handleVoiceEvent);
    window.addEventListener('kite:toggle-voice-session', handleVoiceSessionEvent);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('kite:toggle-voice', handleVoiceEvent);
      window.removeEventListener('kite:toggle-voice-session', handleVoiceSessionEvent);
    };
  }, [handleToggleVoice, handleToggleVoiceSession, hideFloatingOrb, onEndCall, voice, cancelPostSpeechRearm]);

  // Keep floating orb + expanded cards/controls within viewport bounds on resize or content growth
  useEffect(() => {
    const reclamp = () => {
      const el = rootRef.current;
      const measuredW = el ? Math.max(148, Math.ceil(el.getBoundingClientRect().width)) : 148;
      const measuredH = el ? Math.max(122, Math.ceil(el.getBoundingClientRect().height)) : 122;
      setPoint((prev) => {
        const next = clampPoint(prev.x, prev.y, measuredW, measuredH);
        return next.x === prev.x && next.y === prev.y ? prev : next;
      });
    };
    reclamp();
    window.addEventListener('resize', reclamp);
    const el = rootRef.current;
    let observer: ResizeObserver | null = null;
    if (el && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => reclamp());
      observer.observe(el);
    }
    return () => {
      window.removeEventListener('resize', reclamp);
      observer?.disconnect();
    };
  }, [voiceSession.draftProposal, voiceSession.directorMode, isVoiceSessionActive]);

  const effectiveMicMuted = Boolean(call.muted || voiceSession.micMuted);
  const effectiveSpeakerMuted = Boolean(call.speakerMuted || voiceSession.speakerMuted);

  // Determine effective Orb visual state (electric cyan 'listening' when recording, violet plasma when thinking!)
  const effectiveOrbState: ZedOrbState = resolveZedOrbState({
    callLastError: call.lastError,
    turnStage: turn.stage,
    voiceError: voice.error,
    turnBusy: turn.busy,
    isListening: voice.isListening,
    isTranscribing: voice.isTranscribing,
    speakingTts,
    callOrbState: call.orbState,
    callMuted: effectiveMicMuted,
  });

  const effectiveAudioLevel = voice.isListening
    ? voice.getAudioLevel
    : getAudioLevel;

  // Active status text note: returns null when idle so NO bottom bar appears!
  const displayedNote: string | null = (() => {
    if (voice.error) {
      return voice.error;
    }
    if (call.lastError) {
      return call.lastError;
    }
    if (turn.stage === 'error') {
      return turn.stageLabel || t('argosStripActionError');
    }
    if (voice.isListening) {
      return voice.interimTranscript
        ? `«${voice.interimTranscript}»`
        : t('argosStripListeningHint');
    }
    if (voice.isTranscribing) {
      return t('argosStripTranscribing');
    }
    if (turn.busy) {
      return turn.stageLabel || t('argosStripProcessing');
    }
    if (manualCommandResult?.reply) {
      return manualCommandResult.reply;
    }
    if (turn.lastTurn?.reply) {
      return turn.lastTurn.reply;
    }
    if (call.statusLine) {
      return call.statusLine;
    }
    return null;
  })();

  // Shared orb text submission helper (routes through active Realtime session when connected).
  const submitOrbText = useCallback(
    async (text: string) => {
      if (onExecuteCommand) {
        const res = await onExecuteCommand(text);
        if (res) {
          setManualCommandResult({
            reply: res.reply,
            latencyMs: res.latencyMs,
            ok: true,
          });
        }
        return;
      }

      setManualCommandResult(null);
      const vsBefore = voiceSessionStore.getSnapshot();
      const startedAt = Date.now();
      if (realtimeActiveRef.current && realtimeBridgeRef.current?.isConnected()) {
        const turnId = `rt-${startedAt}-${Math.random().toString(36).slice(2, 6)}`;
        voiceSessionStore.upsertLiveTeleprompterUser(text, false);

        // S4: Intercept high-confidence Tier-A Director UI typed commands locally before cloud Realtime round-trip.
        const fastMode = vsBefore.activeSurface === 'thread' ? 'thread' : 'code';
        const fastDirMode = Boolean(vsBefore.directorMode);
        const fastTier = resolveVoiceAuthorityTier({ boundAgentId: vsBefore.boundAgentId, boundThreadId: vsBefore.boundThreadId ?? undefined, directorMode: fastDirMode });
        const fastAuth = { directorMode: fastDirMode, voiceAuthorityTier: fastTier, directorAuthorized: fastTier === 'argos_global' };
        const fastCtx = { ...captureFastStageContext(fastMode, workspaceId), ...fastAuth };
        const fastUi = parseDirectorUiIntent(text, {
          stage: fastCtx.stage,
          directorAuthorized: fastCtx.directorAuthorized,
          activeThreads: fastCtx.activeThreads,
          autonomousAgents: fastCtx.autonomousAgents,
        });
        if (fastUi.match && fastUi.match.tier === 'tier_a_zero_ipc') {
          const execRes = await executePlan(
            {
              strategy: 'heuristic',
              actions: fastUi.match.actions,
              reply: fastUi.match.reply,
            },
            fastCtx,
            turnId
          );
          for (const action of fastUi.match.actions) {
            realtimeBridgeRef.current.recordLocalIdempotentAction(
              action.type,
              action as unknown as Record<string, unknown>
            );
          }
          const opCfg = loadOperatorConfig();
          if (execRes.overallSuccess && !callSpeakerMutedRef.current && !voiceSessionStore.getSnapshot().speakerMuted) {
            playVoiceActionCue(opCfg.voiceVolume ?? 100);
          }
          const scopeTid = voiceSessionStore.getActiveSessionScopeKey();
          if (scopeTid) {
            voiceSessionStore.addThreadVoiceTurn(scopeTid, {
              turnId,
              userPrompt: text,
              reply: execRes.reply,
              source: 'texto',
              strategy: 'heuristic',
              overallSuccess: execRes.overallSuccess,
              receipts: execRes.receipts,
              createdAt: startedAt,
              completedAt: Math.max(startedAt + 1, Date.now()),
            });
          }
          const updatedStageCtx = { ...captureFastStageContext(fastMode, workspaceId), ...fastAuth };
          void realtimeBridgeRef.current.updateInstructions(
            buildRealtimeSessionInstructions(updatedStageCtx, null)
          );
          return;
        }

        realtimeActiveTurnRef.current = {
          turnId,
          userPrompt: text,
          source: 'texto',
          createdAt: startedAt,
          replyAcc: '',
          receipts: [],
        };
        if (
          voiceSessionStore.getSnapshot().visualSightMode !== 'off' &&
          isVisualSightCue(text)
        ) {
          const sight = await captureInternalVisualSight().catch(() => null);
          if (sight?.imageJpegBase64) {
            await realtimeBridgeRef.current.sendVisualFrame(
              sight.imageJpegBase64,
              `Vista actual de Kite (${sight.stageSummary})`
            );
          }
        }
        const sent = await realtimeBridgeRef.current.sendUserText(text);
        if (sent) {
          const scopeTid = voiceSessionStore.getActiveSessionScopeKey();
          if (scopeTid) {
            voiceSessionStore.addThreadVoiceTurn(scopeTid, {
              turnId,
              userPrompt: text,
              source: 'texto',
              strategy: 'realtime',
              createdAt: startedAt,
            });
          }
          return;
        }
        if (realtimeActiveTurnRef.current?.turnId === turnId) {
          realtimeActiveTurnRef.current = null;
        }
      }

      const res = await turn.runTurn(text, {
        source: 'texto',
        workspaceId,
        mode: vsBefore.activeSurface === 'thread' ? 'thread' : 'code',
      });
      const scopeAfter =
        voiceSessionStore.getSnapshot().boundThreadId ||
        voiceSessionStore.getActiveSessionScopeKey();
      recordThreadVoiceTurn(scopeAfter, text, 'texto', res, startedAt);
    },
    [onExecuteCommand, recordThreadVoiceTurn, turn, workspaceId]
  );

  // Handle command submission
  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = manualInputValue.trim();
    if (!text) return;
    setManualInputValue('');
    await submitOrbText(text);
  };

  return (
    <aside
      ref={rootRef}
      className={`argos-float zed-float ${isDragging ? 'argos-float--dragging zed-float--dragging' : ''} ${hovering ? 'argos-float--hovering zed-float--hovering' : ''}${browserTestUi ? ' argos-float--browser-test zed-float--browser-test' : ''}`}
      data-testid="zed-card"
      style={{
        left: `${point.x}px`,
        top: `${point.y}px`,
        ...(hideFloatingOrb ? { display: 'none' } : {}),
      }}
      onMouseEnter={() => setHovering(true)}
      onMouseLeave={() => setHovering(false)}
    >
      {/* 1. Pure 72px Spherical Orb Container (Mathematically Centered) */}
      <div ref={orbContainerRef} className="argos-float__orb-container zed-float__orb-container">
        <div className={`argos-float__orb zed-float__orb${orbAck ? ' motion-orb-ack' : ''}`}>
          {!hideFloatingOrb && (
            <ZedOrb
              figure={configuredFigure}
              state={effectiveOrbState}
              size={72}
              getLevel={effectiveAudioLevel}
              pointerTargetRef={orbContainerRef}
              pulseKey={orbPulseKey}
              interactive={false}
            />
          )}
        </div>

        {/* Circular Drag Handle & Push-to-Talk / Click-to-Speak Trigger */}
        <div
          className="argos-float__handle zed-float__handle"
          onPointerDown={handlePointerDown}
          role="button"
          tabIndex={0}
          title={
            voice.error
              ? voice.error
              : voice.isListening
                ? t('argosStripHandleTitleListening')
                : t('argosStripHandleTitleIdle')
          }
          aria-label={
            voice.isListening
              ? t('argosStripHandleAriaListening')
              : t('argosStripHandleAriaIdle')
          }
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              void handleToggleVoice();
            }
          }}
        />

        {/* Microphone Mute Pip */}
        {effectiveMicMuted && !voice.isListening && (
          <span className="argos-float__mute-pip zed-float__mute-pip" title={t('argosStripMicMutedPip')} aria-hidden="true">
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <line x1="2" y1="2" x2="22" y2="22" />
              <path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2" />
              <path d="M5 10v2a7 7 0 0 0 12 5" />
            </svg>
          </span>
        )}
      </div>

      {/* 2. Micro-Controls Dock Directly Below Sphere: [Mic] [VoiceSession] [Speaker] [Close] */}
      <div
        className="argos-float__controls zed-float__controls"
        data-shown="true"
        onPointerDown={handlePointerDown}
        title={t('argosStripDragTitle')}
      >
        {/* Button 1: Micrófono (Voice Dictation Toggle) */}
        <button
          type="button"
          className={`argos-float__control zed-float__control ${voice.isListening ? 'argos-float__control--active zed-float__control--active' : ''} ${effectiveMicMuted && !voice.isListening ? 'argos-float__control--muted zed-float__control--muted' : ''}`}
          onClick={handleToggleVoice}
          title={voice.isListening ? t('argosStripMicTitleListening') : t('argosStripMicTitleIdle')}
          aria-label={voice.isListening ? t('argosStripHandleAriaListening') : t('argosStripMicAriaIdle')}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
            <rect x="9" y="2" width="6" height="12" rx="3" />
            <path d="M5 10v2a7 7 0 0 0 14 0v-2" />
            <line x1="12" y1="19" x2="12" y2="22" />
          </svg>
        </button>

        {/* Button 1b: Modo Voz Continuo / Voice Session (S5) */}
        <button
          type="button"
          className={`argos-float__control zed-float__control ${isVoiceSessionActive ? 'argos-float__control--active zed-float__control--active zed-float__control--live' : ''}`}
          onClick={handleToggleVoiceSession}
          title={
            isVoiceSessionActive
              ? t('argosStripSessionTitleActive')
              : t('argosStripSessionTitleIdle')
          }
          aria-label={
            isVoiceSessionActive
              ? t('argosStripSessionAriaActive')
              : t('argosStripSessionAriaIdle')
          }
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M2 10v3" />
            <path d="M6 6v11" />
            <path d="M10 3v18" />
            <path d="M14 8v7" />
            <path d="M18 5v13" />
            <path d="M22 10v3" />
          </svg>
        </button>

        {/* Button 2: Parlante / Speaker (Toggle Agent Speaking Aloud via TTS) */}
        <button
          type="button"
          className={`argos-float__control zed-float__control ${effectiveSpeakerMuted ? 'argos-float__control--muted zed-float__control--muted' : ''}`}
          onClick={handleToggleSpeaker}
          title={effectiveSpeakerMuted ? t('argosStripSpeakerTitleMuted') : t('argosStripSpeakerTitleActive')}
          aria-label={effectiveSpeakerMuted ? t('argosStripSpeakerAriaMuted') : t('argosStripSpeakerAriaActive')}
        >
          {effectiveSpeakerMuted ? (
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
              <line x1="22" y1="9" x2="16" y2="15" />
              <line x1="16" y1="9" x2="22" y2="15" />
            </svg>
          ) : (
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
              <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
              <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
            </svg>
          )}
        </button>

        {/* Button 2b: Materialize Director Conversation as Persistent Thread */}
        {voiceSession.directorMode &&
          (!voiceSession.boundThreadId || isArgosPrimaryAgentId(voiceSession.boundAgentId)) &&
          isVoiceSessionActive && (
          <button
            type="button"
            data-testid="argos-materialize-thread-btn"
            className="argos-float__control zed-float__control"
            onClick={() => {
              void executeControlThreadLayoutAction(
                { operation: 'materialize_voice', target: 'thread' },
                0,
                captureCurrentTurnContext()
              );
            }}
            title={t('argosStripMaterializeTitle')}
            aria-label={t('argosStripMaterializeAria')}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
              <path d="M12 7v6" />
              <path d="M9 10h6" />
            </svg>
          </button>
        )}

        {/* Button 3: Cerrar (✕ Close Assistant) */}
        <button
          type="button"
          className="argos-float__control zed-float__control argos-float__control--end zed-float__control--end"
          onClick={() => {
            cancelPostSpeechRearm();
            voiceSessionStore.stopSession();
            ttsNarrator.stop();
            voice.stopListening();
            void releaseOperatorCapture();
            onEndCall?.();
          }}
          title={t('argosStripCloseTitle')}
          aria-label={t('argosStripCloseAria')}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </div>

      {/* 3. Browser Test Lane Status Hook (Desktop Orb stays clean without floating text/ms pills) */}
      {browserTestUi && (displayedNote || turn.stageLabel) && (
        <div
          className="argos-float__browser-status zed-float__browser-status"
          data-testid="zed-status"
          role="status"
          aria-live="polite"
        >
          <span className="argos-float__note-text zed-float__note-text">
            {displayedNote || turn.stageLabel}
          </span>
        </div>
      )}

      {/* Consultative Draft Proposal Card when floating in Code mode */}
      {!hideFloatingOrb && voiceSession.draftProposal && (
        <ConsultativeDraftCard
          compact
          threadId={voiceSession.boundThreadId}
          onConfirm={() => submitOrbText('confirmar')}
        />
      )}

      {/* Action Confirmation Buttons (Rendered only when explicit confirmation is required) */}
      {call.pendingConfirmation && (
        <div className="argos-float__answers zed-float__answers">
          <button
            type="button"
            className="argos-float__action-btn zed-float__action-btn argos-float__action-btn--primary zed-float__action-btn--primary"
            onClick={onApproveConfirmation}
          >
            {t('accept')}
          </button>
          <button
            type="button"
            className="argos-float__action-btn zed-float__action-btn argos-float__action-btn--secondary zed-float__action-btn--secondary"
            onClick={onCancelConfirmation}
          >
            {t('cancel')}
          </button>
        </div>
      )}

      {/* Accessible Command Form (Always available for programmatic input, tests, and assistive tech) */}
      <form
        onSubmit={handleFormSubmit}
        className={`argos-float__accessible-form zed-float__accessible-form${browserTestUi ? ' argos-float__accessible-form--visible zed-float__accessible-form--visible' : ''}`}
        aria-hidden={browserTestUi ? undefined : true}
      >
        <input
          type="text"
          className="argos-float__accessible-input zed-float__accessible-input"
          data-testid="zed-input"
          placeholder={t('argosStripAccessiblePlaceholder')}
          value={manualInputValue}
          onChange={(e) => setManualInputValue(e.target.value)}
          aria-label={t('argosStripAccessibleAria')}
          tabIndex={browserTestUi ? 0 : -1}
        />
        <button
          type="submit"
          className="argos-float__accessible-send zed-float__accessible-send"
          data-testid="zed-send"
          aria-label={t('argosStripAccessibleSendAria')}
          tabIndex={browserTestUi ? 0 : -1}
        >
          {t('send')}
        </button>
      </form>
    </aside>
  );
};

export const ZedStrip = ArgosStrip;

// ── ArgosStripHost Component ─────────────────────────────────────────────────

export interface ArgosStripHostProps extends Omit<ArgosStripProps, 'call'> {
  call?: ArgosCallState | null;
  companionOpen?: boolean;
}

export type ZedStripHostProps = ArgosStripHostProps;

export const ArgosStripHost: React.FC<ArgosStripHostProps> = ({
  call,
  companionOpen = false,
  ...rest
}) => {
  const voiceSession = useVoiceSessionSelector(
    (s) => ({
      phase: s.phase,
      activeSurface: s.activeSurface,
    }),
    shallowEqualVoiceSlice
  );
  const isVoiceSessionRunning =
    voiceSession.phase === 'active' || voiceSession.phase === 'starting';

  if ((!call || !call.isActive) && !isVoiceSessionRunning && !companionOpen) return null;

  const effectiveCall: ArgosCallState = call ?? {
    isActive: false,
    status: 'listening',
    toolCalls: [],
  };
  const hideFloatingOrb =
    (isVoiceSessionRunning && voiceSession.activeSurface === 'thread') ||
    ((!call || !call.isActive) && Boolean(companionOpen));

  return <ArgosStrip call={effectiveCall} hideFloatingOrb={hideFloatingOrb} {...rest} />;
};

export const ZedStripHost = ArgosStripHost;

export default ArgosStripHost;
