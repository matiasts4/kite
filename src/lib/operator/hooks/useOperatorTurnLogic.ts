import type { ProviderMessage } from '../providers/types';
import type { OperatorTurnTrace } from '../trace/types';

export type TurnStage =
  | 'idle'
  | 'planning'
  | 'executing'
  | 'verifying'
  | 'speaking'
  | 'done'
  | 'error';

export type ZedStripOrbState =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'thinking'
  | 'speaking'
  | 'listening'
  | 'error'
  | 'muted';

/** Headless CLI providers allow up to 60s on cold startup; keep a 15s outer margin so the UI does not orphan active turns. */
export const OPERATOR_TURN_TIMEOUT_MS = 75_000;

export const OPERATOR_TURN_TIMEOUT_MESSAGE = 'La orden no terminó a tiempo.';

export class OperatorTurnTimeoutError extends Error {
  constructor() {
    super(OPERATOR_TURN_TIMEOUT_MESSAGE);
    this.name = 'OperatorTurnTimeoutError';
  }
}

export const OPERATOR_TURN_INTERRUPTED_MESSAGE = 'Turno interrumpido por el usuario.';

export class OperatorTurnInterruptedError extends Error {
  constructor() {
    super(OPERATOR_TURN_INTERRUPTED_MESSAGE);
    this.name = 'OperatorTurnInterruptedError';
  }
}

export interface QueuedTurn<T> {
  input: string;
  opts: T | undefined;
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
}

/** Replaces any existing queue slot with the latest turn (single-slot queue). */
export function enqueueTurn<T>(
  queueRef: { current: QueuedTurn<T> | null },
  entry: QueuedTurn<T>
): void {
  if (queueRef.current) {
    queueRef.current.reject(new Error('Orden reemplazada por una más reciente.'));
  }
  queueRef.current = entry;
}

export function takeQueuedTurn<T>(queueRef: { current: QueuedTurn<T> | null }): QueuedTurn<T> | null {
  const next = queueRef.current;
  queueRef.current = null;
  return next;
}

export function resolveZedOrbState(args: {
  callLastError?: string | null;
  turnStage: TurnStage;
  voiceError: string | null;
  turnBusy: boolean;
  isListening: boolean;
  isTranscribing?: boolean;
  speakingTts: boolean;
  callOrbState?: ZedStripOrbState;
  callMuted?: boolean;
}): ZedStripOrbState {
  if (args.voiceError) {
    return 'error';
  }
  if (args.isListening) {
    return 'listening';
  }
  if (args.callLastError || args.turnStage === 'error') {
    return 'error';
  }
  if (
    args.isTranscribing ||
    args.turnBusy ||
    args.turnStage === 'planning' ||
    args.turnStage === 'executing' ||
    args.turnStage === 'verifying'
  ) {
    return 'thinking';
  }
  if (args.speakingTts) {
    return 'speaking';
  }
  if (args.callOrbState) {
    return args.callOrbState;
  }
  if (args.callMuted) {
    return 'muted';
  }
  return 'connected';
}

export function withTurnTimeout<T>(
  promise: Promise<T>,
  ms: number = OPERATOR_TURN_TIMEOUT_MS
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new OperatorTurnTimeoutError());
    }, ms);

    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export interface OperatorTurnGateResult {
  input: string;
  value: string;
}

export interface OperatorTurnGate {
  runTurn: (input: string) => Promise<OperatorTurnGateResult>;
  isBusy: () => boolean;
}

export interface OperatorTurnHistoryOptions {
  history?: ProviderMessage[];
}

/**
 * Builds the prior conversation from completed operator traces, oldest first.
 * Traces arrive newest-first from the trace store; empty turns are omitted and
 * a pending trace for the current input (no reply yet) is skipped.
 */
export function buildPriorTurnMessages(
  input: string,
  traces: readonly OperatorTurnTrace[]
): ProviderMessage[] {
  const chronological = [...traces].sort((a, b) => a.startedAt - b.startedAt);
  const currentInput = input.trim();
  const messages: ProviderMessage[] = [];

  for (const trace of chronological) {
    const turnInput = (trace.input || '').trim();
    if (!turnInput) continue;
    // Skip discarded microphone / STT failure synthetic traces so they never pollute LLM history.
    if (turnInput.startsWith('[captura de voz descartada')) continue;

    const reply = (trace.reply || '').trim();
    if (turnInput === currentInput && !reply) continue;
    if (trace.overallSuccess === false && !reply) continue;

    messages.push({ role: 'user', content: trace.input });
    if (reply) {
      messages.push({ role: 'assistant', content: trace.reply! });
    }
  }

  return messages;
}

/**
 * Adds prior operator turns unless the caller already supplied history.
 * The planner applies its own bound, so this keeps the full ordered buffer.
 */
export function withPriorTurnHistory(
  input: string,
  opts: OperatorTurnHistoryOptions | undefined,
  traces: readonly OperatorTurnTrace[]
): OperatorTurnHistoryOptions {
  if (opts?.history) {
    return { history: opts.history };
  }

  const history = buildPriorTurnMessages(input, traces);
  return history.length > 0 ? { history } : {};
}

/** Pure turn gate: single-slot queue, timeout, generation — for tests and hook parity. */
export function createOperatorTurnGate(options: {
  run: (input: string) => Promise<string>;
  timeoutMs?: number;
  onTimeout?: () => void;
}): OperatorTurnGate {
  let busy = false;
  let generation = 0;
  const pendingRef: { current: QueuedTurn<undefined> | null } = { current: null };

  const execute = async (input: string): Promise<OperatorTurnGateResult> => {
    const turnGeneration = ++generation;
    busy = true;

    try {
      const value = await withTurnTimeout(options.run(input), options.timeoutMs);
      if (generation !== turnGeneration) {
        return { input, value };
      }
      return { input, value };
    } catch (err) {
      if (generation === turnGeneration && err instanceof OperatorTurnTimeoutError) {
        generation += 1;
        options.onTimeout?.();
      }
      throw err instanceof Error ? err : new Error(String(err));
    } finally {
      busy = false;
      const next = takeQueuedTurn(pendingRef);
      if (next) {
        void execute(next.input).then(
          (result) => (next.resolve as (value: OperatorTurnGateResult) => void)(result),
          (error) => next.reject(error instanceof Error ? error : new Error(String(error)))
        );
      }
    }
  };

  return {
    isBusy: () => busy,
    runTurn: (input: string) => {
      const clean = input.trim();
      if (!clean) {
        return Promise.reject(new Error('Entrada vacía'));
      }
      if (busy) {
        return new Promise<OperatorTurnGateResult>((resolve, reject) => {
          enqueueTurn(pendingRef, {
            input: clean,
            opts: undefined,
            resolve: resolve as (value: unknown) => void,
            reject,
          });
        });
      }
      return execute(clean);
    },
  };
}
