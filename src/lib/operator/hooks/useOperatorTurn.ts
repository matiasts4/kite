// Kite Code — useOperatorTurn Hook
// Coordinates operator turn execution, live stage tracking (Pensando -> Ejecutando -> Verificando -> Listo),
// and trace timeline inspection.

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { toast } from '../../toast';
import {
  runOperatorTurn,
  type OperatorTurnResult,
  type RunOperatorTurnOptions,
} from '../index';
import {
  getTurnTraces,
  getTurnTrace,
  clearTurnTraces,
  subscribeTrace,
  revealOperatorTraceDiskFolder,
} from '../trace/trace';
import type { OperatorTurnTrace, TraceEvent } from '../trace/types';
import {
  enqueueTurn,
  takeQueuedTurn,
  withTurnTimeout,
  withPriorTurnHistory,
  OperatorTurnTimeoutError,
  OperatorTurnInterruptedError,
  OPERATOR_TURN_TIMEOUT_MESSAGE,
  type QueuedTurn,
  type TurnStage,
} from './useOperatorTurnLogic';
import { voiceSessionStore } from '../voice/voiceSessionStore';

export type { TurnStage };

export function getStageLabelEs(stage: TurnStage, errorDetail?: string): string {
  switch (stage) {
    case 'planning':
      return 'Pensando…';
    case 'executing':
      return 'Ejecutando acciones…';
    case 'verifying':
      return 'Verificando…';
    case 'speaking':
      return 'Hablando…';
    case 'done':
      return 'Listo.';
    case 'error':
      return errorDetail ? `Falló: ${errorDetail}` : 'Falló la operación.';
    case 'idle':
    default:
      return '';
  }
}

export interface UseOperatorTurnReturn {
  busy: boolean;
  stage: TurnStage;
  stageLabel: string;
  lastTurn: OperatorTurnResult | null;
  turns: OperatorTurnTrace[];
  runTurn: (input: string, opts?: RunOperatorTurnOptions) => Promise<OperatorTurnResult>;
  copyTurnTrace: (turnId: string) => Promise<boolean>;
  openLogsFolder: () => Promise<void>;
  clearLogs: () => void;
  rerunTurn: (turnId: string) => Promise<OperatorTurnResult | undefined>;
  resetStage: () => void;
  cancelActiveTurn: () => void;
}

export function useOperatorTurn(defaultWorkspaceId?: string | null): UseOperatorTurnReturn {
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<TurnStage>('idle');
  const [stageLabel, setStageLabel] = useState('');
  const [lastTurn, setLastTurn] = useState<OperatorTurnResult | null>(null);
  const [turns, setTurns] = useState<OperatorTurnTrace[]>(() => getTurnTraces());
  const resetTimerRef = useRef<number | null>(null);
  const busyRef = useRef(false);
  const generationRef = useRef(0);
  const pendingRef = useRef<QueuedTurn<RunOperatorTurnOptions> | null>(null);
  const activeRejectRef = useRef<((err: Error) => void) | null>(null);
  const activeTurnIdRef = useRef<string | null>(null);
  const activeAbortControllerRef = useRef<AbortController | null>(null);
  const interruptedTurnIdsRef = useRef<Set<string>>(new Set());
  const defaultWorkspaceIdRef = useRef(defaultWorkspaceId);
  defaultWorkspaceIdRef.current = defaultWorkspaceId;

  const executeTurnRef = useRef<
    (input: string, opts?: RunOperatorTurnOptions) => Promise<OperatorTurnResult>
  >(async () => {
    throw new Error('executeTurn not initialized');
  });

  // Sync traces whenever a trace event is emitted
  useEffect(() => {
    setTurns(getTurnTraces());
    const unsubscribe = subscribeTrace((ev: TraceEvent) => {
      setTurns(getTurnTraces());
      if (ev.turnId && interruptedTurnIdsRef.current.has(ev.turnId)) {
        return;
      }

      // Update stage based on live event stream
      if (ev.ev === 'turn.start') {
        if (resetTimerRef.current) window.clearTimeout(resetTimerRef.current);
        setStage('planning');
        setStageLabel(getStageLabelEs('planning'));
      } else if (ev.ev === 'plan.created') {
        setStage('executing');
        setStageLabel(getStageLabelEs('executing'));
      } else if (ev.ev === 'action.verify') {
        setStage('verifying');
        setStageLabel(getStageLabelEs('verifying'));
      } else if (ev.ev === 'tts.speak') {
        setStage('speaking');
        setStageLabel(getStageLabelEs('speaking'));
      } else if (ev.ev === 'turn.end') {
        if (ev.turnResult) {
          setLastTurn(ev.turnResult);
        } else if (ev.reply) {
          setLastTurn((prev) => ({ ...(prev || {}), turnId: ev.turnId, reply: ev.reply, overallSuccess: ev.overallSuccess } as any));
        }

        if (ev.error) {
          toast.error('Asistente Argos', ev.error);
        }
        if (ev.overallSuccess) {
          setStage('done');
          setStageLabel(getStageLabelEs('done'));
        } else {
          setStage('error');
          setStageLabel(getStageLabelEs('error', ev.error));
        }

        // Return to idle after 4.5 seconds
        if (resetTimerRef.current) window.clearTimeout(resetTimerRef.current);
        resetTimerRef.current = window.setTimeout(() => {
          setStage('idle');
          setStageLabel('');
        }, 4500);
      }
    });

    return () => {
      unsubscribe();
      if (resetTimerRef.current) window.clearTimeout(resetTimerRef.current);
    };
  }, []);

  const executeTurn = useCallback(
    async (input: string, opts?: RunOperatorTurnOptions): Promise<OperatorTurnResult> => {
      const turnGeneration = ++generationRef.current;
      const resolvedTurnId =
        opts?.turnId || `turn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const abortController = new AbortController();
      const externalSignal = opts?.signal;
      const forwardExternalAbort = () => {
        abortController.abort();
      };
      if (externalSignal) {
        if (externalSignal.aborted) {
          abortController.abort();
        } else {
          externalSignal.addEventListener('abort', forwardExternalAbort, { once: true });
        }
      }

      busyRef.current = true;
      setBusy(true);
      setStage('planning');
      setStageLabel(getStageLabelEs('planning'));
      activeTurnIdRef.current = resolvedTurnId;
      activeAbortControllerRef.current = abortController;

      try {
        const vs = voiceSessionStore.getSnapshot();
        const isThreadVoiceSession =
          (vs.phase === 'active' || vs.phase === 'starting') && Boolean(vs.boundThreadId);
        const voiceThreadHistory =
          !opts?.history && isThreadVoiceSession
            ? voiceSessionStore.getConversationHistory(vs.boundThreadId)
            : undefined;
        const historyOptions =
          opts?.history
            ? { history: opts.history }
            : isThreadVoiceSession
              ? voiceThreadHistory && voiceThreadHistory.length > 0
                ? { history: voiceThreadHistory }
                : {}
              : withPriorTurnHistory(input, opts, getTurnTraces());
        const turnPromise = withTurnTimeout(
          runOperatorTurn(input, {
            workspaceId: defaultWorkspaceIdRef.current,
            ttsEnabled: opts?.ttsEnabled ?? false,
            ...opts,
            ...historyOptions,
            turnId: resolvedTurnId,
            signal: abortController.signal,
          })
        );
        turnPromise.catch(() => undefined);
        activeTurnIdRef.current = resolvedTurnId;
        const cancelRacePromise = new Promise<never>((_resolve, reject) => {
          activeRejectRef.current = reject;
        });

        const result = await Promise.race([turnPromise, cancelRacePromise]);

        if (generationRef.current === turnGeneration) {
          activeRejectRef.current = null;
          activeTurnIdRef.current = null;
          activeAbortControllerRef.current = null;
          setLastTurn(result);
          const nextStage: TurnStage = result.overallSuccess ? 'done' : 'error';
          const errDetail = result.overallSuccess
            ? undefined
            : result.receipts?.find((r) => Boolean(r.error))?.error || result.reply;
          setStage(nextStage);
          setStageLabel(getStageLabelEs(nextStage, errDetail));
        }
        return result;
      } catch (err) {
        if (err instanceof OperatorTurnInterruptedError) {
          throw err;
        }
        if (generationRef.current === turnGeneration) {
          if (err instanceof OperatorTurnTimeoutError) {
            generationRef.current += 1;
          }
          const detail =
            err instanceof OperatorTurnTimeoutError
              ? OPERATOR_TURN_TIMEOUT_MESSAGE
              : err instanceof Error
                ? err.message
                : String(err);
          setStage('error');
          setStageLabel(getStageLabelEs('error', detail));
          toast.error('Asistente Argos', detail);
          if (resetTimerRef.current) window.clearTimeout(resetTimerRef.current);
          resetTimerRef.current = window.setTimeout(() => {
            setStage('idle');
            setStageLabel('');
          }, 4500);
        }
        throw err instanceof Error ? err : new Error(String(err));
      } finally {
        if (externalSignal) {
          externalSignal.removeEventListener('abort', forwardExternalAbort);
        }
        if (generationRef.current === turnGeneration) {
          activeRejectRef.current = null;
          activeTurnIdRef.current = null;
          activeAbortControllerRef.current = null;
          busyRef.current = false;
          setBusy(false);

          const next = takeQueuedTurn(pendingRef);
          if (next) {
            void executeTurnRef.current(next.input, next.opts).then(next.resolve, next.reject);
          }
        }
      }
    },
    []
  );

  executeTurnRef.current = executeTurn;

  const runTurn = useCallback(
    async (input: string, opts?: RunOperatorTurnOptions): Promise<OperatorTurnResult> => {
      const clean = input.trim();
      if (!clean) {
        throw new Error('Entrada vacía');
      }

      if (busyRef.current) {
        return new Promise<OperatorTurnResult>((resolve, reject) => {
          enqueueTurn(pendingRef, {
            input: clean,
            opts,
            resolve: resolve as (value: unknown) => void,
            reject,
          });
        });
      }

      return executeTurn(clean, opts);
    },
    [executeTurn]
  );

  const copyTurnTrace = useCallback(async (turnId: string): Promise<boolean> => {
    const trace = getTurnTrace(turnId);
    if (!trace) return false;
    try {
      const jsonStr = JSON.stringify(trace, null, 2);
      await navigator.clipboard.writeText(jsonStr);
      return true;
    } catch {
      return false;
    }
  }, []);

  const openLogsFolder = useCallback(async (): Promise<void> => {
    try {
      await revealOperatorTraceDiskFolder();
    } catch (e) {
      console.warn('[useOperatorTurn] No se pudo abrir carpeta de logs:', e);
    }
  }, []);

  const clearLogs = useCallback((): void => {
    clearTurnTraces();
    setTurns([]);
  }, []);

  const rerunTurn = useCallback(
    async (turnId: string): Promise<OperatorTurnResult | undefined> => {
      const trace = getTurnTrace(turnId);
      if (!trace || !trace.input) return undefined;
      return runTurn(trace.input);
    },
    [runTurn]
  );

  const resetStage = useCallback((): void => {
    generationRef.current += 1;
    busyRef.current = false;
    setBusy(false);
    if (resetTimerRef.current) {
      window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
    setStage('idle');
    setStageLabel('');
  }, []);

  const cancelActiveTurn = useCallback((): void => {
    generationRef.current += 1;
    const abortedTurnId = activeTurnIdRef.current;
    if (abortedTurnId) {
      interruptedTurnIdsRef.current.add(abortedTurnId);
      if (interruptedTurnIdsRef.current.size > 32) {
        const oldest = interruptedTurnIdsRef.current.values().next().value;
        if (oldest !== undefined) interruptedTurnIdsRef.current.delete(oldest);
      }
      activeTurnIdRef.current = null;
    }
    const activeAbort = activeAbortControllerRef.current;
    activeAbortControllerRef.current = null;
    activeAbort?.abort();
    if (pendingRef.current) {
      const queued = takeQueuedTurn(pendingRef);
      queued?.reject(new OperatorTurnInterruptedError());
    }
    busyRef.current = false;
    setBusy(false);
    if (resetTimerRef.current) {
      window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
    setStage('idle');
    setStageLabel('');
    const rejectActive = activeRejectRef.current;
    activeRejectRef.current = null;
    rejectActive?.(new OperatorTurnInterruptedError());
  }, []);

  return useMemo(
    () => ({
      busy,
      stage,
      stageLabel,
      lastTurn,
      turns,
      runTurn,
      copyTurnTrace,
      openLogsFolder,
      clearLogs,
      rerunTurn,
      resetStage,
      cancelActiveTurn,
    }),
    [
      busy,
      stage,
      stageLabel,
      lastTurn,
      turns,
      runTurn,
      copyTurnTrace,
      openLogsFolder,
      clearLogs,
      rerunTurn,
      resetStage,
      cancelActiveTurn,
    ]
  );
}
