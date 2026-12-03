import { useState, useCallback, useRef, useEffect } from 'react';
import { toast } from '../../toast';
import { ttsNarrator } from '../ttsNarrator';
import { voiceSessionStore } from '../voice/voiceSessionStore';
import {
  startOperatorListening,
  stopOperatorListening,
  releaseOperatorCapture,
  getCurrentAudioLevel,
  isVoiceRecognitionSupported,
  getVoiceEngineStatus,
  isFatalSttError,
  type VoiceEngineStatus,
} from '../voice/zedVoice';

export interface UseOperatorVoiceOptions {
  onFinalTranscript?: (transcript: string) => void;
  language?: string;
}

export interface StartListeningCallOptions {
  continuous?: boolean;
  fromBargeIn?: boolean;
}

export interface UseOperatorVoiceResult {
  isListening: boolean;
  isTranscribing: boolean;
  transcript: string;
  interimTranscript: string;
  audioLevel: number;
  getAudioLevel: () => number;
  error: string | null;
  isFatalError: boolean;
  engineStatus: VoiceEngineStatus;
  startListening: (callOpts?: StartListeningCallOptions) => Promise<void>;
  stopListening: (opts?: { release?: boolean }) => void;
  toggleListening: () => Promise<void>;
  clearTranscript: () => void;
  clearError: () => void;
}

export function useOperatorVoice({
  onFinalTranscript,
  language = 'es-ES',
}: UseOperatorVoiceOptions = {}): UseOperatorVoiceResult {
  const [isListening, setIsListening] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [interimTranscript, setInterimTranscript] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isFatalError, setIsFatalError] = useState(false);

  const audioLevelRef = useRef(0);
  const lastAudioEmitMsRef = useRef(0);
  const levelRafRef = useRef<number | null>(null);
  const isListeningRef = useRef(false);
  const listenEpochRef = useRef(0);
  const errorTimerRef = useRef<number | null>(null);
  const onFinalTranscriptRef = useRef(onFinalTranscript);
  onFinalTranscriptRef.current = onFinalTranscript;

  const engineStatus = getVoiceEngineStatus();

  const clearError = useCallback(() => {
    if (errorTimerRef.current) {
      window.clearTimeout(errorTimerRef.current);
      errorTimerRef.current = null;
    }
    setError(null);
    setIsFatalError(false);
  }, []);

  const setErrorWithAutoClear = useCallback((msg: string | null, rawErr?: unknown) => {
    if (errorTimerRef.current) {
      window.clearTimeout(errorTimerRef.current);
      errorTimerRef.current = null;
    }
    const fatal = Boolean(msg && (isFatalSttError(rawErr) || isFatalSttError(msg)));
    const inContinuousSession =
      typeof window !== 'undefined' && Boolean((window as any).__kiteVoiceSessionActive);
    setError(msg);
    setIsFatalError(fatal);
    if (msg) {
      if (!inContinuousSession) {
        toast.error('Asistente Argos', msg);
      }
      if (!fatal) {
        errorTimerRef.current = window.setTimeout(() => {
          setError(null);
          errorTimerRef.current = null;
        }, 4000);
      }
    }
  }, []);

  const getAudioLevel = useCallback(() => audioLevelRef.current, []);

  // Throttled imperative audio level monitor (~20 Hz) bypassing React re-renders
  const monitorAudio = useCallback((now?: number) => {
    if (!isListeningRef.current) return;
    const t = typeof now === 'number' ? now : performance.now();
    if (t - lastAudioEmitMsRef.current >= 50) {
      lastAudioEmitMsRef.current = t;
      const current = getCurrentAudioLevel();
      audioLevelRef.current = current;
      voiceSessionStore.setLiveAudioLevel(current);
    }
    levelRafRef.current = requestAnimationFrame(monitorAudio);
  }, []);

  const stopListening = useCallback((opts?: { release?: boolean }) => {
    setIsListening(false);
    isListeningRef.current = false;
    if (levelRafRef.current) {
      cancelAnimationFrame(levelRafRef.current);
      levelRafRef.current = null;
    }
    audioLevelRef.current = 0;
    lastAudioEmitMsRef.current = 0;
    voiceSessionStore.setLiveAudioLevel(0);
    if (opts?.release) {
      void releaseOperatorCapture();
    } else {
      void stopOperatorListening();
    }
  }, []);

  const startListening = useCallback(async (callOpts?: StartListeningCallOptions) => {
    // Unconditionally stop any ongoing TTS speech immediately (barge-in / user interruption)
    ttsNarrator.stop();

    if (!isVoiceRecognitionSupported()) {
      setErrorWithAutoClear('El reconocimiento de voz no está disponible en este entorno.');
      return;
    }

    const epoch = ++listenEpochRef.current;
    clearError();
    setTranscript('');
    setInterimTranscript('');
    setIsTranscribing(false);
    setIsListening(true);
    isListeningRef.current = true;
    lastAudioEmitMsRef.current = 0;

    // Start audio level visual feedback
    levelRafRef.current = requestAnimationFrame(monitorAudio);

    try {
      const finalResult = await startOperatorListening({
        language,
        continuous: callOpts?.continuous,
        fromBargeIn: callOpts?.fromBargeIn,
        onInterim: (partial) => {
          if (epoch !== listenEpochRef.current) return;
          setInterimTranscript(partial);
        },
        onTranscribing: () => {
          if (epoch !== listenEpochRef.current) return;
          setIsListening(false);
          isListeningRef.current = false;
          setIsTranscribing(true);
          if (levelRafRef.current) {
            cancelAnimationFrame(levelRafRef.current);
            levelRafRef.current = null;
          }
          audioLevelRef.current = 0;
          lastAudioEmitMsRef.current = 0;
          voiceSessionStore.setLiveAudioLevel(0);
        },
        onError: (err) => {
          if (epoch !== listenEpochRef.current) return;
          setErrorWithAutoClear(err);
        },
      });

      if (epoch !== listenEpochRef.current) return;

      setTranscript(finalResult);
      // Keep the finished line visible until the next listen cycle. Clearing it here
      // blanks the box for the whole cloud wait and until the turn bubble arrives.
      setInterimTranscript(finalResult?.trim() || '');
      setIsListening(false);
      isListeningRef.current = false;
      setIsTranscribing(false);

      if (levelRafRef.current) {
        cancelAnimationFrame(levelRafRef.current);
        levelRafRef.current = null;
      }
      audioLevelRef.current = 0;
      lastAudioEmitMsRef.current = 0;
      voiceSessionStore.setLiveAudioLevel(0);

      const trimmed = finalResult?.trim() || '';
      if (trimmed.length > 0) {
        try {
          await onFinalTranscriptRef.current?.(trimmed);
        } catch (err: unknown) {
          const message =
            err instanceof Error ? err.message : 'No se pudo ejecutar la orden de voz.';
          setErrorWithAutoClear(message);
        }
      } else if (
        !callOpts?.continuous &&
        !(typeof window !== 'undefined' && (window as any).__kiteVoiceSessionActive)
      ) {
        setErrorWithAutoClear(
          'No te entendí o el audio quedó en silencio. Habla un poco más cerca del micrófono e inténtalo de nuevo.'
        );
      }
    } catch (err: any) {
      if (epoch !== listenEpochRef.current) return;
      console.warn('[useOperatorVoice] Error capturando voz:', err);
      setErrorWithAutoClear(err?.message || 'Error al capturar voz', err);
      setIsListening(false);
      isListeningRef.current = false;
      setIsTranscribing(false);
      if (levelRafRef.current) {
        cancelAnimationFrame(levelRafRef.current);
        levelRafRef.current = null;
      }
      audioLevelRef.current = 0;
      lastAudioEmitMsRef.current = 0;
      voiceSessionStore.setLiveAudioLevel(0);
    }
  }, [clearError, language, monitorAudio, setErrorWithAutoClear]);

  const toggleListening = useCallback(async () => {
    if (isListeningRef.current) {
      stopListening();
    } else {
      await startListening();
    }
  }, [startListening, stopListening]);

  const clearTranscript = useCallback(() => {
    setTranscript('');
    setInterimTranscript('');
  }, []);

  useEffect(() => {
    return () => {
      if (levelRafRef.current) {
        cancelAnimationFrame(levelRafRef.current);
      }
      if (errorTimerRef.current) {
        window.clearTimeout(errorTimerRef.current);
      }
      void releaseOperatorCapture();
    };
  }, []);

  return {
    isListening,
    isTranscribing,
    transcript,
    interimTranscript,
    audioLevel: 0,
    getAudioLevel,
    error,
    isFatalError,
    engineStatus,
    startListening,
    stopListening,
    toggleListening,
    clearTranscript,
    clearError,
  };
}
