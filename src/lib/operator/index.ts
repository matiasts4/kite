// Kite Code — Operator Public API & Pipeline Coordinator
// Executes unified operator turns: Trace -> Plan -> Execute & Verify -> Compose Verified Reply -> TTS -> End Trace.

import {
  type OperatorPlan,
  type TurnContext,
  type ActionReceipt,
} from './contract';
import { emitTrace } from './trace/trace';
import {
  hasExplicitImmediateExecutionCue,
  isDirectLocalControlAction,
  planTurnHeuristic,
} from './planner/heuristic';
import { parseDirectorUiIntent } from './planner/directorUiIntent';
import { planTurnLLM } from './planner/llm';
import { normalizeWithWorkspaceEntities } from './planner/voiceNormalizer';
import { analyzeClausePolarity } from './planner/clausePolarity';
import {
  buildPendingDisambiguationState,
  detectPreExecutionDisambiguation,
  isDisambiguationCancellation,
} from './planner/disambiguation';
import { executePlan, composeReplyFromReceipts } from './executor';
import { executeInspectThreadAction, isPeekActionType } from './executor/actions/peekWorkspace';
import type { CompactThreadInspection } from '../ipc/chat';
import { ttsNarrator } from './ttsNarrator';
import { loadOperatorConfig } from './operatorConfig';
import { runLedger } from './runLedger';
import { getActiveAgentTerminals } from '../terminalRegistry';
import type { PlannerProvider, ProviderMessage } from './providers/types';
import { resolveTieredPlannerProviders } from './providers/resolvePlanner';
import {
  extractSafeFailureDetail,
  zedAssistantFailureMessage,
} from './assistantFailureNotice';
import { voiceSessionStore } from './voice/voiceSessionStore';
import { isSpecialistBoundAgent } from './argosIdentity';
import { consumeSpeculativeTurnContext } from './voice/zedVoice';
import {
  buildEnrichedTurnContext,
  filterTerminalsForWorkspace,
  getCachedWorkspaceSnapshot,
  resolveAuthoritativeWorkspace,
} from './context/workspaceSnapshot';
import {
  ensureEpisodicSessionHook,
  loadWorkspaceEpisodicMemory,
  recordDelegationsFromReceipts,
} from './context/episodicMemory';
import { ensureVoiceSessionPrewarmHook } from './voice/sessionPrewarm';
import { ensureVoiceCallReceiptsHook } from './voice/voiceCallReceipts';
import { playVoiceActionCue } from './voice/voiceSoundCues';
import {
  buildSnapshotFromCompactInspection,
  DEFAULT_HYDRATE_MAX_TURNS,
  DEFAULT_HYDRATE_MAX_TURN_CHARS,
  inspectThreadRecentContext,
  isDeicticThreadAlias,
  isRealPersistentThreadId,
  mightReferenceExistingThread,
  resolveActiveScreenThreadId,
  resolveReferencedExistingThread,
} from './context/threadContextHydrator';
import { formatReactObservationBatch } from './context/reactEnvelope';
import { getLiveStageSnapshot } from './context/stageSnapshot';
import { OperatorTurnInterruptedError } from './hooks/useOperatorTurnLogic';

export { resolvePlannerProvider } from './providers/resolvePlanner';
export { OperatorTurnInterruptedError };

export * from './contract';
export * from './trace/types';
export * from './trace/trace';
export * from './planner/heuristic';
export * from './planner/directorUiIntent';
export * from './planner/llm';
export * from './planner/sanitize';
export * from './planner/prompt';
export * from './executor';
export * from './context/ctxClient';
export * from './verify/postconditions';
export * from './providers/types';
export * from './providers/local';
export * from './providers/openaiCompat';
export * from './providers/cli';

export interface RunOperatorTurnOptions {
  source?: 'texto' | 'voz' | 'sugerencia' | 'shortcut';
  provider?: PlannerProvider;
  /** Optional L2 diagnosis provider override used when L1 emits `escalate: true`. */
  diagnosisProvider?: PlannerProvider;
  workspaceId?: string | null;
  mode?: string;
  ttsEnabled?: boolean;
  muted?: boolean;
  turnId?: string;
  /** Timestamp (ms) when STT delivered the final transcript (`t = 0` for voice TTFA). */
  sttFinalizedAt?: number;
  context?: TurnContext;
  /** Prior user and assistant messages from the operator run, oldest first. */
  history?: ProviderMessage[];
  /** Optional streaming callback invoked as each complete conversational sentence arrives from LLM. */
  onStreamSentence?: (sentence: string) => void;
  /** Optional AbortSignal for cancelling an in-flight turn on user barge-in or shutdown. */
  signal?: AbortSignal;
  /** Optional override (ms) for the slow-plan early voice acknowledgement timer (primarily for deterministic tests). */
  earlyAckDelayMs?: number;
}

export const EARLY_VOICE_ACK_THRESHOLD_MS = 1700;

const EARLY_VOICE_ACK_POOLS: Record<'es' | 'en', Record<'peek' | 'slow_plan', readonly string[]>> = {
  es: {
    peek: [
      'Un segundo, estoy revisando eso.',
      'A ver, déjame revisar rápido.',
      'Dame un momento que lo chequeo.',
    ],
    slow_plan: [
      'Un momento, ya lo veo.',
      'Dame un segundo que lo proceso.',
      'Enseguida te respondo.',
    ],
  },
  en: {
    peek: [
      'One second, let me check that.',
      'Let me take a quick look.',
      'Give me a moment to check.',
    ],
    slow_plan: [
      'One moment, looking into it.',
      'Give me a second to process that.',
      'Right with you.',
    ],
  },
};

const earlyVoiceAckCursor: Record<string, number> = {};

/**
 * Picks a non-repetitive, natural early spoken acknowledgement for slow cascaded planning
 * or before read-only ReAct `peek_*` inspection hops.
 */
export function pickEarlyVoiceAck(reason: 'peek' | 'slow_plan', lang: 'es' | 'en' = 'es'): string {
  const normalizedLang: 'es' | 'en' = lang === 'en' ? 'en' : 'es';
  const pool = EARLY_VOICE_ACK_POOLS[normalizedLang][reason];
  const key = `${normalizedLang}:${reason}`;
  const idx = earlyVoiceAckCursor[key] ?? 0;
  earlyVoiceAckCursor[key] = (idx + 1) % pool.length;
  return pool[idx];
}

const DESTRUCTIVE_ACTION_TYPES = new Set<string>([
  'close_terminals',
  'cancel_proposal',
  'cancel_subagent',
]);

/**
 * Returns a short non-blocking optimistic spoken acknowledgement ONLY for safe async
 * background launches (`spawn_subagent`, `launch_thread` with `focusThread !== true`).
 * Strictly returns null if any destructive action is present.
 */
export function getOptimisticAsyncAck(plan: OperatorPlan): string | null {
  if (!plan || !Array.isArray(plan.actions) || plan.actions.length === 0) {
    return null;
  }
  if (plan.actions.some((a) => DESTRUCTIVE_ACTION_TYPES.has(a.type))) {
    return null;
  }
  const allSafeBackgroundAsync = plan.actions.every((a) => {
    if (a.type === 'spawn_subagent') {
      return a.via !== 'terminal';
    }
    if (a.type === 'launch_thread') {
      return a.focusThread !== true;
    }
    return false;
  });
  if (!allSafeBackgroundAsync) {
    return null;
  }
  if (plan.actions.length === 1 && plan.actions[0].type === 'spawn_subagent') {
    return 'Lanzando el subagente en segundo plano; apenas tenga resultados te aviso.';
  }
  return 'Iniciando el trabajo en segundo plano.';
}

function resolveExistingThreadInjectionTargets(
  actions: OperatorPlan['actions'],
  context?: TurnContext
): string[] {
  const targets: string[] = [];
  const pushIfReal = (rawId?: string | null) => {
    const clean = (rawId || '').trim();
    if (!clean) return;
    let resolved = clean;
    if (isDeicticThreadAlias(clean)) {
      const active =
        resolveActiveScreenThreadId(context?.boundThreadId, context?.stage)?.threadId ||
        context?.activeThreads?.[0]?.id;
      if (!active) return;
      resolved = active;
    }
    if (isRealPersistentThreadId(resolved) && !targets.includes(resolved)) {
      targets.push(resolved);
    }
  };

  for (const action of actions) {
    if (action.type === 'launch_thread' && action.threadId && action.body?.trim()) {
      pushIfReal(action.threadId);
    } else if (
      action.type === 'run_capability' &&
      action.pack === 'threads' &&
      action.operation === 'send_message'
    ) {
      const params = (action.params || {}) as Record<string, unknown>;
      const body = typeof params.body === 'string' ? params.body.trim() : '';
      if (!body) continue;
      if (typeof params.threadId === 'string' && params.threadId.trim()) {
        pushIfReal(params.threadId);
      } else if (!(typeof params.query === 'string' && params.query.trim())) {
        pushIfReal('active');
      }
    }
  }
  return targets;
}

function mergeInspectedSnapshotIntoContext(
  context: TurnContext,
  snapshot: NonNullable<TurnContext['activeThreadContext']>,
  promoteActive: boolean = false
): void {
  context.inspectedThreads = {
    ...(context.inspectedThreads || {}),
    [snapshot.threadId]: snapshot,
  };
  if (promoteActive || !context.activeThreadContext) {
    context.activeThreadContext = snapshot;
  }
}

/**
 * Formats read-only ReAct observations concisely into structured `<= 450`-token envelopes
 * preserving agent/thread status, diffs, matches, and `<<ccr:HASH>>` pointers without raw 400-char slicing.
 */
export function formatReactObservation(receipts: ActionReceipt[]): string {
  return formatReactObservationBatch(receipts);
}

export interface OperatorTurnResult {
  turnId: string;
  plan: OperatorPlan;
  receipts: ActionReceipt[];
  reply: string;
  overallSuccess: boolean;
  durationMs: number;
  strategy: string;
  providerId?: string;
  model?: string;
  fallbackReason?: string;
  /** True when an instant L0 UI action was acknowledged via Web Audio cue only (skipping TTS). */
  fastUiCueOnly?: boolean;
}

export function captureCurrentTurnContext(mode?: string, workspaceId?: string | null): TurnContext {
  const resolved = resolveAuthoritativeWorkspace(workspaceId);
  const resolvedWsId = resolved.workspaceId;
  let workspaceName = resolved.workspaceName;
  const workspacePath = resolved.workspacePath;

  let allTerminals: any[] = [];
  try {
    allTerminals = getActiveAgentTerminals();
  } catch {
    allTerminals = [];
  }

  // S5: Strictly isolate terminals to the active workspace to prevent cross-project confusion.
  const filteredTerminals = filterTerminalsForWorkspace(allTerminals, resolvedWsId);

  if (!workspaceName && filteredTerminals.length > 0) {
    workspaceName = filteredTerminals[0].workspaceName;
  }

  const voiceSnapshot = voiceSessionStore.getSnapshot();
  const isVoiceSessionActive =
    voiceSnapshot.phase === 'active' || voiceSnapshot.phase === 'starting';
  const resolvedMode =
    mode ||
    (isVoiceSessionActive && voiceSnapshot.activeSurface === 'thread' ? 'thread' : 'code');

  return {
    mode: resolvedMode,
    workspaceId: resolvedWsId,
    workspaceName,
    workspacePath,
    gitBranch: resolved.gitBranch,
    boundThreadId: isVoiceSessionActive ? (voiceSnapshot.boundThreadId ?? undefined) : undefined,
    boundAgentId: isVoiceSessionActive ? (voiceSnapshot.boundAgentId ?? null) : null,
    boundAgentName: isVoiceSessionActive ? (voiceSnapshot.boundAgentName ?? null) : null,
    voiceSessionActive: isVoiceSessionActive,
    stage: getLiveStageSnapshot(),
    directorAuthorized: !isVoiceSessionActive || !isSpecialistBoundAgent(voiceSnapshot.boundAgentId),
    activeTerminals: filteredTerminals.map((t, idx) => ({
      sessionId: t.sessionId,
      engine: t.engine,
      title: t.title,
      who: t.who,
      state: t.state,
      latestLine: t.latestLine ? String(t.latestLine).slice(0, 120) : undefined,
      idx: idx + 1,
      workspaceId: t.workspaceId ?? undefined,
    })),
  };
}

/**
 * Synchronous zero-IPC stage context for pre-context L0 fast-path intent routing (S1).
 * Hydrates live UI stage, voice session authority, local terminals, and any warm workspace cache.
 */
export function captureFastStageContext(mode?: string, workspaceId?: string | null): TurnContext {
  const base = captureCurrentTurnContext(mode, workspaceId);
  const cached = getCachedWorkspaceSnapshot(workspaceId);
  if (!cached) {
    return base;
  }
  return {
    ...base,
    workspaceName: base.workspaceName || cached.workspaceName,
    workspacePath: base.workspacePath || cached.workspacePath,
    gitBranch: base.gitBranch || cached.gitBranch,
    ...(cached.registeredWorkspaces && cached.registeredWorkspaces.length > 0
      ? { registeredWorkspaces: cached.registeredWorkspaces }
      : {}),
    activeThreads: cached.activeThreads,
    activeSubagents: cached.activeSubagents,
    autonomousAgents: cached.autonomousAgents,
  };
}

export async function runOperatorTurn(
  input: string,
  options: RunOperatorTurnOptions = {}
): Promise<OperatorTurnResult> {
  ensureEpisodicSessionHook();
  ensureVoiceSessionPrewarmHook();
  ensureVoiceCallReceiptsHook();
  const startTime = Date.now();
  const sttFinalizedAt = options.sttFinalizedAt ?? (options.source === 'voz' ? startTime : undefined);
  const turnId = options.turnId || `turn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const isTurnAborted = (): boolean => Boolean(options.signal?.aborted);
  const throwIfAborted = (): void => {
    if (isTurnAborted()) {
      throw new OperatorTurnInterruptedError();
    }
  };
  throwIfAborted();

  if (!runLedger.getRun(turnId)) {
    runLedger.startRun(input, {
      runId: turnId,
      taskType: options.source === 'voz' ? 'voice_turn' : 'operator_turn',
    });
  }
  const throwIfAbortedPreTry = (): void => {
    if (isTurnAborted()) {
      runLedger.completeRun(turnId, {
        reply: '',
        outcome: 'failure',
        errorCategory: 'interrupted',
      });
      throw new OperatorTurnInterruptedError();
    }
  };
  runLedger.recordVoiceClassification(turnId, {
    transport: 'cascaded',
  });
  if (sttFinalizedAt !== undefined) {
    runLedger.recordVoiceMilestones(turnId, { sttFinalizedAt });
  }

  // S1: Synchronous pre-context L0 evaluation BEFORE heavy 6-IPC buildEnrichedTurnContext()
  const speculativeContext = !options.context ? consumeSpeculativeTurnContext(input) : null;
  const preContext =
    options.context ||
    speculativeContext ||
    captureFastStageContext(options.mode, options.workspaceId);
  const preSttNorm = normalizeWithWorkspaceEntities(input, preContext);
  const preNormalizedInput = preSttNorm.normalized || input;
  const prePolarity = analyzeClausePolarity(preNormalizedInput);
  const preScope = preContext.boundThreadId || preContext.workspaceId || '__default__';
  const preActivePending = voiceSessionStore.getPendingDisambiguation(preScope);
  const preActiveDraft = voiceSessionStore.getDraftProposal(preScope);
  const preDirectorUi = parseDirectorUiIntent(preNormalizedInput, {
    stage: preContext.stage,
    directorAuthorized: preContext.directorAuthorized,
    activeThreads: preContext.activeThreads,
    autonomousAgents: preContext.autonomousAgents,
  });
  const preFastPlan = planTurnHeuristic(preNormalizedInput, {
    scopeKey: preScope,
    stage: preContext.stage,
    directorAuthorized: preContext.directorAuthorized,
    activeThreads: preContext.activeThreads,
    autonomousAgents: preContext.autonomousAgents,
  });
  const preIsAgentHijackedToTerminal =
    (preContext.mode === 'thread' || Boolean(preContext.voiceSessionActive)) &&
    preFastPlan.actions.length === 1 &&
    preFastPlan.actions[0].type === 'open_terminals' &&
    !/\b(?:terminal|terminales|consola|consolas|powershell|pane|panes)\b/i.test(
      preNormalizedInput
    );
  const preIsProposalRefinement =
    Boolean(preActiveDraft) &&
    !preFastPlan.actions.some(
      (a) => a.type === 'confirm_proposal' || a.type === 'cancel_proposal'
    );
  const preIsDirectLocal =
    preFastPlan.strategy === 'heuristic' &&
    preFastPlan.actions.length > 0 &&
    preFastPlan.actions.every((a) => isDirectLocalControlAction(a));
  const preIsDisambiguationCancel =
    Boolean(preActivePending) && isDisambiguationCancellation(preNormalizedInput);
  const canBypassEnrichedContext =
    preIsDisambiguationCancel ||
    (!preActivePending &&
      !preIsProposalRefinement &&
      !preIsAgentHijackedToTerminal &&
      (preIsDirectLocal || prePolarity.isEntireUtteranceNegated));

  const fastIntentBypassedContext = Boolean(
    !options.context && !speculativeContext && canBypassEnrichedContext
  );

  const rawContext =
    options.context ||
    speculativeContext ||
    (canBypassEnrichedContext
      ? preContext
      : await buildEnrichedTurnContext(options.mode, options.workspaceId).catch(() =>
          captureCurrentTurnContext(options.mode, options.workspaceId)
        ));
  const context: TurnContext = {
    ...rawContext,
    ...(rawContext.inspectedThreads ? { inspectedThreads: { ...rawContext.inspectedThreads } } : {}),
  };
  throwIfAbortedPreTry();
  if (!canBypassEnrichedContext && context.workspaceId) {
    await loadWorkspaceEpisodicMemory(context.workspaceId).catch(() => {});
  }
  throwIfAbortedPreTry();
  runLedger.recordVoiceMilestones(turnId, { contextReadyAt: Date.now() });

  emitTrace({
    turnId,
    ev: 'turn.start',
    input,
    source: options.source || 'texto',
    mode: context.mode,
    workspaceId: context.workspaceId,
  });

  const config = loadOperatorConfig();
  const tieredProviders = resolveTieredPlannerProviders(config);
  const provider = options.provider || tieredProviders.l1Provider;
  const l2Provider =
    options.diagnosisProvider || (options.provider ? options.provider : tieredProviders.l2Provider);

  try {
    // 0. Normalize Spanish STT phonetics & active entity names (preserving raw input in trace).
    const sttNorm = canBypassEnrichedContext
      ? preSttNorm
      : normalizeWithWorkspaceEntities(input, context);
    const normalizedInput = sttNorm.normalized || input;
    const polarity = canBypassEnrichedContext ? prePolarity : analyzeClausePolarity(normalizedInput);
    const disambiguationScope = context.boundThreadId || context.workspaceId || '__default__';
    const activePending = voiceSessionStore.getPendingDisambiguation(disambiguationScope);

    // 1. Handle cancellation of a pending disambiguation cleanly
    if (activePending && isDisambiguationCancellation(normalizedInput)) {
      voiceSessionStore.clearPendingDisambiguation(disambiguationScope);
      const cancelPlan: OperatorPlan = {
        strategy: 'heuristic',
        actions: [],
        reply: 'Entendido, dejo esa acción cancelada.',
        answer: 'Entendido, dejo esa acción cancelada.',
      };
      emitTrace({
        turnId,
        ev: 'intent.route',
        route: 'clarification',
        reason: 'disambiguation_cancelled',
        rawInput: input,
        normalizedInput,
      });
      emitTrace({
        turnId,
        ev: 'plan.created',
        strategy: 'heuristic',
        actions: [],
        reply: cancelPlan.reply,
      });
      const durationMs = Date.now() - startTime;
      const cancelResult: OperatorTurnResult = {
        turnId,
        plan: cancelPlan,
        receipts: [],
        reply: cancelPlan.reply!,
        overallSuccess: true,
        durationMs,
        strategy: 'heuristic',
        providerId: provider.id,
      };
      emitTrace({
        turnId,
        ev: 'turn.end',
        overallSuccess: true,
        durationMs,
        reply: cancelPlan.reply,
        turnResult: cancelResult,
      });
      return cancelResult;
    }

    // 2. Plan turn with Confidence-Gated Hybrid Router (Fast-Path Heuristic vs LLM Planner)
    let plan: OperatorPlan;
    let streamedAnyFromLlm = false;
    let earlyAckEmitted = false;
    let earlyAckText: string | null = null;
    const directorUiEval = canBypassEnrichedContext
      ? preDirectorUi
      : parseDirectorUiIntent(normalizedInput, {
          stage: context.stage,
          directorAuthorized: context.directorAuthorized,
          activeThreads: context.activeThreads,
          autonomousAgents: context.autonomousAgents,
        });
    let fastPlan = canBypassEnrichedContext
      ? preFastPlan
      : planTurnHeuristic(normalizedInput, {
          scopeKey: disambiguationScope,
          stage: context.stage,
          directorAuthorized: context.directorAuthorized,
          activeThreads: context.activeThreads,
          autonomousAgents: context.autonomousAgents,
        });
    const activeDraftProposal = voiceSessionStore.getDraftProposal(disambiguationScope);
    const negatedEntireUtterance = polarity.isEntireUtteranceNegated;
    const hasDeterministicActions =
      fastPlan.strategy === 'heuristic' &&
      fastPlan.actions.length > 0;

    // Avoid LLM mis-plans (p. ej. abrir Grok) cuando claramente pidieron narrar/resumir una terminal abierta.
    // Only intercept when terminals actually exist and the user is NOT asking about threads/chats/ODDs/subagents/plans.
    const hasOpenTerminals = (context.activeTerminals?.length ?? 0) > 0;
    const mentionsNonTerminalDomain =
      /\b(?:chat|chats|hilo|hilos|thread|threads|odd|odds|subagente|subagentes|plan|proyecto|conversaci[oó]n|memoria|ayer|anoche)\b/i.test(
        normalizedInput
      );
    if (
      hasOpenTerminals &&
      !mentionsNonTerminalDomain &&
      !negatedEntireUtterance &&
      !hasDeterministicActions &&
      /resum(?:e|ir|en|o|a|i)\b|resumen\b|\bnarr(?:a|ame|ar)\b|com[eé]ntame|cu[eé]ntame|qu[eé]\s+hay|qu[eé]\s+hab[ií]a/i.test(
        normalizedInput
      ) &&
      !/(?:abre|abrir|lanza|crea|inicia|pon|spawn)\s+(?:\d+|un|una|uno|dos|tres|\w+\s+)?(?:terminal|terminales|agente|agentes)\b/i.test(
        normalizedInput.toLowerCase()
      )
    ) {
      fastPlan = {
        strategy: 'heuristic',
        actions: [{ type: 'narrate_summary', target: 'active' }],
        reply: 'Leyendo resumen de la terminal abierta.',
      };
    }

    // In Thread Voice Mode (or with zero open terminals), never let a generic
    // targetless `narrate_summary` heuristic hijack conversational questions before the LLM sees them.
    const isGenericNarrateWithoutTerminals =
      !hasOpenTerminals &&
      fastPlan.actions.length === 1 &&
      fastPlan.actions[0].type === 'narrate_summary' &&
      !fastPlan.actions[0].target;

    // S7: In Thread/Voice Mode, saying "abre/lanza un agente..." WITHOUT explicitly requesting a terminal/console/powershell
    // must be routed to the LLM (with workspace roster) so it chooses between Autonomous Agent, Subagent, or Thread
    // rather than hijacking into a Code PTY terminal!
    const isAgentHijackedToTerminalInThreadMode =
      (context.mode === 'thread' || Boolean(context.voiceSessionActive)) &&
      fastPlan.actions.length === 1 &&
      fastPlan.actions[0].type === 'open_terminals' &&
      !/\b(?:terminal|terminales|consola|consolas|powershell|pane|panes)\b/i.test(normalizedInput);

    // S3.2: In active voice/thread consultative sessions, non-local-control delegations
    // route to the consultative LLM loop (`propose_task` / `refine_proposal`) unless
    // the user explicitly asks for immediate execution ("hazlo directo / sin preguntar").
    const isConsultativeProposalRefinement =
      Boolean(activeDraftProposal) &&
      !fastPlan.actions.some((a) => a.type === 'confirm_proposal' || a.type === 'cancel_proposal');
    const requiresConsultativeDelegation =
      (context.mode === 'thread' || Boolean(context.voiceSessionActive)) &&
      fastPlan.actions.length > 0 &&
      !fastPlan.actions.every((a) => isDirectLocalControlAction(a)) &&
      !hasExplicitImmediateExecutionCue(normalizedInput);

    // S3: Never allow heuristic fast-path to blindly inject into an existing thread without LLM + recent-turn inspection.
    const isHeuristicExistingThreadInjection = fastPlan.actions.some(
      (a) => a.type === 'launch_thread' && Boolean(a.threadId?.trim())
    );

    // S8: If a pending disambiguation is open, route the user's answer to the LLM so it resolves the missing slot.
    const mustDeferToLlm =
      Boolean(activePending) ||
      isGenericNarrateWithoutTerminals ||
      isAgentHijackedToTerminalInThreadMode ||
      isConsultativeProposalRefinement ||
      requiresConsultativeDelegation ||
      isHeuristicExistingThreadInjection;

    const useFastPlan =
      (!mustDeferToLlm &&
        fastPlan.strategy === 'heuristic' &&
        fastPlan.actions.length > 0) ||
      negatedEntireUtterance;

    // S1: Auto-hydrate any referenced existing thread before calling the LLM so prior recommendations/state are present on turn 1.
    // Guarded synchronously by `mightReferenceExistingThread` so non-thread turns incur zero extra microtasks.
    if (
      provider.id !== 'local' &&
      !useFastPlan &&
      !canBypassEnrichedContext &&
      mightReferenceExistingThread(normalizedInput)
    ) {
      const referenced = await resolveReferencedExistingThread(normalizedInput, context).catch(
        () => null
      );
      if (referenced && !context.inspectedThreads?.[referenced.threadId]) {
        const hydrated = await inspectThreadRecentContext(referenced.threadId, {
          source: referenced.source,
          maxTurns: DEFAULT_HYDRATE_MAX_TURNS,
          maxTurnChars: DEFAULT_HYDRATE_MAX_TURN_CHARS,
          includeTools: true,
          includeSubagents: true,
        }).catch(() => null);
        if (hydrated) {
          mergeInspectedSnapshotIntoContext(context, hydrated, referenced.source === 'referenced');
        }
      }
      throwIfAborted();
    }

    const fastTelemetry = {
      ...(directorUiEval.match
        ? {
            fastIntentId: directorUiEval.match.intentId,
            fastIntentTier: directorUiEval.match.tier,
          }
        : {}),
      ...(fastIntentBypassedContext ? { fastIntentBypassedContext: true } : {}),
      ...(!directorUiEval.match && directorUiEval.rejectReason
        ? { fastIntentRejectReason: directorUiEval.rejectReason }
        : {}),
    };

    const effectiveHistory =
      options.history ??
      (context.boundThreadId
        ? voiceSessionStore.getConversationHistory(context.boundThreadId)
        : undefined);

    const accumulatedPeekReceipts: ActionReceipt[] = [];
    let streamedViaQueue = false;

    if (provider.id === 'local' || useFastPlan) {
      plan = fastPlan;
      runLedger.recordVoiceClassification(turnId, {
        tier: 'L0',
        ...fastTelemetry,
      });
      runLedger.recordVoiceMilestones(turnId, { routerDecisionAt: Date.now() });
      emitTrace({
        turnId,
        ev: 'intent.route',
        route: negatedEntireUtterance ? 'negation' : 'heuristic',
        tier: 'L0',
        transport: 'cascaded',
        routerDecisionAt: Date.now(),
        reason: provider.id === 'local' ? 'local_provider' : 'deterministic_fast_path',
        rawInput: input,
        normalizedInput,
        ...fastTelemetry,
      });
      emitTrace({
        turnId,
        ev: 'plan.created',
        strategy: 'heuristic',
        actions: plan.actions,
      });
    } else {
      runLedger.recordVoiceClassification(turnId, {
        tier: 'L1',
        ...fastTelemetry,
      });
      runLedger.recordVoiceMilestones(turnId, { routerDecisionAt: Date.now() });
      emitTrace({
        turnId,
        ev: 'intent.route',
        route: activePending ? 'clarification' : 'llm',
        tier: 'L1',
        transport: 'cascaded',
        routerDecisionAt: Date.now(),
        reason: activePending
          ? 'resolving_pending_disambiguation'
          : isAgentHijackedToTerminalInThreadMode
            ? 'surface_selection_llm'
            : isConsultativeProposalRefinement
              ? 'proposal_refinement'
              : 'planner_required',
        rawInput: input,
        normalizedInput,
        ...fastTelemetry,
      });

      const streamingQueue =
        options.ttsEnabled && !options.muted && !options.onStreamSentence
          ? ttsNarrator.createStreamingQueue({
              voiceName: config.persona?.voice || 'Ara',
              rate: config.ttsRate || 1.0,
              lang: config.persona?.language === 'en' ? 'en-US' : 'es-ES',
              turnId,
              turnStartedAt: startTime,
              sttFinalizedAt,
            })
          : null;

      const llmAbortController = new AbortController();
      const unregisterLlmAbort = ttsNarrator.registerActiveLlmAbort(llmAbortController);
      const externalSignal = options.signal;
      const onExternalAbort = () => {
        llmAbortController.abort();
      };
      if (externalSignal) {
        if (externalSignal.aborted) {
          llmAbortController.abort();
        } else {
          externalSignal.addEventListener('abort', onExternalAbort, { once: true });
        }
      }

      const lang: 'es' | 'en' = config.persona?.language === 'en' ? 'en' : 'es';
      const isVoiceEligibleForEarlyAck =
        (options.source === 'voz' || Boolean(options.onStreamSentence)) &&
        options.ttsEnabled !== false &&
        !options.muted;
      let slowPlanTimer: ReturnType<typeof setTimeout> | null = null;
      const clearSlowPlanTimer = (): void => {
        if (slowPlanTimer !== null) {
          clearTimeout(slowPlanTimer);
          slowPlanTimer = null;
        }
      };
      llmAbortController.signal.addEventListener('abort', clearSlowPlanTimer, { once: true });

      const emitEarlyAck = (reason: 'peek' | 'slow_plan'): void => {
        clearSlowPlanTimer();
        if (
          !isVoiceEligibleForEarlyAck ||
          earlyAckEmitted ||
          streamedAnyFromLlm ||
          llmAbortController.signal.aborted
        ) {
          return;
        }
        const text = pickEarlyVoiceAck(reason, lang);
        earlyAckEmitted = true;
        earlyAckText = text;
        const now = Date.now();
        runLedger.recordVoiceMilestones(turnId, { ttsRequestAt: now });
        emitTrace({
          turnId,
          ev: 'tts.early_ack',
          reason,
          text,
          ttsRequestAt: now,
        } as any);
        if (options.onStreamSentence) {
          streamedViaQueue = true;
          options.onStreamSentence(text);
        } else if (streamingQueue) {
          streamingQueue.enqueue(text);
        } else {
          try {
            void ttsNarrator.speak(text, {
              voiceName: config.persona?.voice || 'Ara',
              rate: config.ttsRate || 1.0,
              lang: lang === 'en' ? 'en-US' : 'es-ES',
              turnId,
              turnStartedAt: startTime,
              sttFinalizedAt,
            });
          } catch {
            // Best-effort early voice acknowledgement
          }
        }
      };

      const streamSentenceHandler =
        options.onStreamSentence || streamingQueue
          ? (sentence: string) => {
              streamedAnyFromLlm = true;
              clearSlowPlanTimer();
              if (options.onStreamSentence) {
                streamedViaQueue = true;
                options.onStreamSentence(sentence);
              } else if (streamingQueue) {
                streamingQueue.enqueue(sentence);
              }
            }
          : undefined;

      const MAX_PEEK_HOPS = 3;
      let workingHistory: ProviderMessage[] = effectiveHistory ? [...effectiveHistory] : [];
      let streamingQueueFinalized = false;
      try {
        throwIfAborted();
        const earlyAckDelayMs =
          typeof options.earlyAckDelayMs === 'number' && Number.isFinite(options.earlyAckDelayMs)
            ? Math.max(0, options.earlyAckDelayMs)
            : EARLY_VOICE_ACK_THRESHOLD_MS;
        if (isVoiceEligibleForEarlyAck && !llmAbortController.signal.aborted) {
          slowPlanTimer = setTimeout(() => {
            slowPlanTimer = null;
            emitEarlyAck('slow_plan');
          }, earlyAckDelayMs);
        }
        let llmPlan = await planTurnLLM(normalizedInput, provider, context, turnId, workingHistory, {
          onStreamSentence: streamSentenceHandler,
          pendingDisambiguation: activePending,
          draftProposal: activeDraftProposal,
          signal: llmAbortController.signal,
        });
        clearSlowPlanTimer();
        throwIfAborted();

        const inspectedThreadIds = new Set<string>(Object.keys(context.inspectedThreads ?? {}));
        if (context.activeThreadContext?.threadId) {
          inspectedThreadIds.add(context.activeThreadContext.threadId);
        }
        const autoPreInspectedIds = new Set<string>();

        const recordInspectReceiptInContext = (receipt: ActionReceipt) => {
          if (receipt.type !== 'inspect_thread' || !receipt.ok || !receipt.data) return;
          const data = receipt.data as CompactThreadInspection;
          const tid = typeof data.threadId === 'string' ? data.threadId.trim() : '';
          if (!tid) return;
          inspectedThreadIds.add(tid);
          const snap = buildSnapshotFromCompactInspection(
            data,
            'inspect_thread',
            DEFAULT_HYDRATE_MAX_TURN_CHARS
          );
          if (snap) {
            mergeInspectedSnapshotIntoContext(context, snap, false);
          }
        };

        // S3.1: Bounded ReAct loop (max 3 read-only peek_* hops before answering or proposing)
        let peekHop = 0;
        while (
          peekHop < MAX_PEEK_HOPS &&
          llmPlan.actions.length > 0 &&
          llmPlan.actions.every((a) => isPeekActionType(a.type))
        ) {
          throwIfAborted();
          if (peekHop === 0 && !streamedAnyFromLlm && !earlyAckEmitted) {
            clearSlowPlanTimer();
            emitEarlyAck('peek');
          }
          const peekExec = await executePlan(llmPlan, context, turnId);
          throwIfAborted();
          accumulatedPeekReceipts.push(...peekExec.receipts);
          for (const r of peekExec.receipts) {
            recordInspectReceiptInContext(r);
          }
          const obsSummary = formatReactObservation(peekExec.receipts);
          workingHistory = [
            ...workingHistory,
            { role: 'assistant', content: JSON.stringify({ actions: llmPlan.actions }) },
            { role: 'user', content: `Resultados de inspección rápida (solo lectura):\n${obsSummary}\nResponde al usuario de forma cualitativa (comportamiento, causas y opciones, sin nombrar archivos ni rutas salvo que lo pida explícitamente) o emite "propose_task" según corresponda.` },
          ];
          peekHop += 1;
          llmPlan = await planTurnLLM(normalizedInput, provider, context, turnId, workingHistory, {
            onStreamSentence: streamSentenceHandler,
            pendingDisambiguation: activePending,
            draftProposal: voiceSessionStore.getDraftProposal(disambiguationScope),
            signal: llmAbortController.signal,
          });
          throwIfAborted();
        }

        // L1 -> L2 Diagnosis Escalation (reusing already-collected peek_* context & cached prefix)
        if (llmPlan.escalate && (options.diagnosisProvider || tieredProviders.canEscalate)) {
          throwIfAborted();
          runLedger.recordVoiceClassification(turnId, { tier: 'L2' });
          emitTrace({
            turnId,
            ev: 'intent.route',
            route: 'llm',
            tier: 'L2',
            transport: 'cascaded',
            routerDecisionAt: Date.now(),
            reason: 'l1_escalate_diagnosis',
            rawInput: input,
            normalizedInput,
          });
          if (accumulatedPeekReceipts.length > 0) {
            workingHistory = [
              ...workingHistory,
              {
                role: 'user',
                content: `Contexto ya inspeccionado en L1:\n${formatReactObservation(accumulatedPeekReceipts)}`,
              },
            ];
          }
          llmPlan = await planTurnLLM(normalizedInput, l2Provider, context, turnId, workingHistory, {
            onStreamSentence: streamSentenceHandler,
            pendingDisambiguation: activePending,
            draftProposal: voiceSessionStore.getDraftProposal(disambiguationScope),
            signal: llmAbortController.signal,
            forceFullToolCatalog: true,
          });
          throwIfAborted();
        }

        // S3: Automatic pre-injection inspection gate (at most ONCE per target thread per turn)
        const uninspectedInjectionTargets = resolveExistingThreadInjectionTargets(
          llmPlan.actions,
          context
        )
          .filter((tid) => !inspectedThreadIds.has(tid) && !autoPreInspectedIds.has(tid))
          .slice(0, 2);
        if (uninspectedInjectionTargets.length > 0) {
          throwIfAborted();
          if (!streamedAnyFromLlm && !earlyAckEmitted) {
            clearSlowPlanTimer();
            emitEarlyAck('peek');
          }
          const preInspectReceipts: ActionReceipt[] = [];
          for (const targetThreadId of uninspectedInjectionTargets) {
            autoPreInspectedIds.add(targetThreadId);
            const inspectReceipt = await executeInspectThreadAction(
              {
                type: 'inspect_thread',
                threadId: targetThreadId,
                maxTurns: DEFAULT_HYDRATE_MAX_TURNS,
                includeTools: true,
                includeSubagents: true,
              },
              0,
              context
            );
            throwIfAborted();
            inspectedThreadIds.add(targetThreadId);
            if (inspectReceipt.ok) {
              recordInspectReceiptInContext(inspectReceipt);
              accumulatedPeekReceipts.push(inspectReceipt);
              preInspectReceipts.push(inspectReceipt);
            }
          }
          if (preInspectReceipts.length > 0) {
            const obsSummary = formatReactObservation(preInspectReceipts);
            workingHistory = [
              ...workingHistory,
              { role: 'assistant', content: JSON.stringify({ actions: llmPlan.actions }) },
              {
                role: 'user',
                content: `Inspección automática previa a inyectar instrucciones en el hilo destino (solo lectura):\n${obsSummary}\nUsa los últimos turnos, recomendaciones y estado previo del hilo para ajustar o confirmar tu respuesta e instrucción final sin perder recomendaciones ni contradecir aprobaciones o preguntas pendientes.`,
              },
            ];
            llmPlan = await planTurnLLM(normalizedInput, provider, context, turnId, workingHistory, {
              onStreamSentence: streamSentenceHandler,
              pendingDisambiguation: activePending,
              draftProposal: voiceSessionStore.getDraftProposal(disambiguationScope),
              signal: llmAbortController.signal,
            });
            throwIfAborted();
          }
        }

        plan = llmPlan;
        if (streamingQueue) {
          streamingQueueFinalized = true;
          if (streamingQueue.hasSpokenAny()) {
            streamedViaQueue = true;
            await streamingQueue.close();
          } else {
            streamingQueue.abort();
          }
        }
      } finally {
        clearSlowPlanTimer();
        llmAbortController.signal.removeEventListener('abort', clearSlowPlanTimer);
        if (externalSignal) {
          externalSignal.removeEventListener('abort', onExternalAbort);
        }
        unregisterLlmAbort();
        if (streamingQueue && !streamingQueueFinalized) {
          streamingQueue.abort();
        }
      }
    }

    // S8: Active Disambiguation Guard (max 1 concrete question before delegating or executing ambiguous actions)
    throwIfAborted();
    const clarification = detectPreExecutionDisambiguation(
      normalizedInput,
      plan,
      context,
      activePending
    );
    if (clarification) {
      voiceSessionStore.setPendingDisambiguation(
        disambiguationScope,
        buildPendingDisambiguationState(normalizedInput, clarification)
      );
      plan = {
        ...plan,
        actions: [],
        reply: clarification.question,
        answer: clarification.question,
        clarification,
      };
      emitTrace({
        turnId,
        ev: 'intent.route',
        route: 'clarification',
        reason: `missing_${clarification.missingSlot}`,
        rawInput: input,
        normalizedInput,
      });
    } else if (activePending) {
      // Pending disambiguation was consumed on this follow-up turn; never linger or loop.
      voiceSessionStore.clearPendingDisambiguation(disambiguationScope);
    }

    // 2. Execute actions and collect verified receipts
    throwIfAborted();
    const isSilentTurn =
      plan.actions.length > 0 && plan.actions.every((a) => a.type === 'stay_silent');
    if (plan.actions.length > 0 && !isSilentTurn) {
      runLedger.recordVoiceMilestones(turnId, { firstActionStartAt: Date.now() });
    }
    const optimisticAck =
      plan.streamedPreamble || earlyAckEmitted || streamedAnyFromLlm
        ? null
        : getOptimisticAsyncAck(plan);
    let optimisticSpoken = false;
    if (
      optimisticAck &&
      options.ttsEnabled &&
      !options.muted &&
      !isSilentTurn &&
      !options.onStreamSentence
    ) {
      optimisticSpoken = true;
      try {
        runLedger.recordVoiceMilestones(turnId, { ttsRequestAt: Date.now() });
        void ttsNarrator.speak(optimisticAck, {
          voiceName: config.persona?.voice || 'Ara',
          rate: config.ttsRate || 1.0,
          lang: config.persona?.language === 'en' ? 'en-US' : 'es-ES',
          turnId,
          turnStartedAt: startTime,
          sttFinalizedAt,
        });
      } catch {
        optimisticSpoken = false;
      }
    }
    const execution = await executePlan(plan, context, turnId);
    throwIfAborted();
    const receipts = [...accumulatedPeekReceipts, ...execution.receipts];
    const durationMs = Date.now() - startTime;
    const providerFailure = zedAssistantFailureMessage({
      strategy: plan.strategy,
      fallbackReason: plan.fallbackReason,
      actionCount: plan.actions.length,
      providerId: provider.id,
    });
    const hasEmptyFallbackFailure =
      plan.strategy === 'heuristic-fallback' &&
      execution.receipts.length === 0 &&
      !plan.answer &&
      !plan.reply;

    let reply = '';
    if (!isSilentTurn) {
      if (hasEmptyFallbackFailure && (providerFailure || plan.fallbackReason?.trim())) {
        const baseNotice =
          providerFailure || 'El asistente no respondió. La orden no se pudo procesar.';
        const safeDetail = extractSafeFailureDetail(plan.fallbackReason);
        const appendDetail =
          Boolean(safeDetail) && !baseNotice.toLowerCase().includes(safeDetail.toLowerCase());
        reply = appendDetail ? `${baseNotice} (${safeDetail})` : baseNotice;
      } else {
        reply = execution.reply || composeReplyFromReceipts(plan, execution.receipts);
      }
    }
    const overallSuccess = hasEmptyFallbackFailure ? false : execution.overallSuccess;

    // S3.3: Automatically open a 12s hands-free reply window when proposing/refining or asking a question
    const hasProposalInteraction = plan.actions.some(
      (a) => a.type === 'propose_task' || a.type === 'refine_proposal'
    );
    if (!isSilentTurn && (hasProposalInteraction || reply.trim().endsWith('?'))) {
      voiceSessionStore.setHandsFreeReplyWindow(12_000);
    }

    // S6: Persist verified delegations into workspace-scoped episodic ledger
    if (receipts.length > 0) {
      void recordDelegationsFromReceipts(context.workspaceId, receipts).catch(() => {});
    }

    // 3. Speak reply via TTS if requested, not muted, not already streamed via queue, and not already optimistically spoken.
    // For instant L0 Director UI hits (S4), play a crisp Web Audio cue immediately and skip TTS by default ('cue' mode),
    // while always speaking failures, clarifications, or opt-in 'brief_tts' confirmations aloud.
    throwIfAborted();
    const isFastDirectorUiHit = Boolean(
      (provider.id === 'local' || useFastPlan) && directorUiEval.match
    );
    const fastFeedbackMode = config.fastUiVoiceFeedback ?? 'cue';
    const fastUiCueOnly = Boolean(
      isFastDirectorUiHit &&
        overallSuccess &&
        !isSilentTurn &&
        !plan.clarification &&
        options.source === 'voz' &&
        fastFeedbackMode === 'cue'
    );
    if (isFastDirectorUiHit && overallSuccess && !isSilentTurn && !options.muted) {
      playVoiceActionCue(config.voiceVolume ?? 100);
      if (fastUiCueOnly) {
        runLedger.recordVoiceMilestones(turnId, { firstAudioAt: Date.now() });
      }
    }

    const trimmedReply = reply.trim();
    const preambleNorm = (plan.preamble || '').trim();
    const earlyAckNorm = (earlyAckText || '').trim();
    const isDistinctVerifiedReply =
      trimmedReply.length > 0 && trimmedReply !== preambleNorm && trimmedReply !== earlyAckNorm;
    const needsPostPreambleReply =
      !plan.streamedAnswer &&
      (Boolean(plan.streamedPreamble) || earlyAckEmitted) &&
      !isSilentTurn &&
      isDistinctVerifiedReply;

    if (fastUiCueOnly) {
      // Cue-only acknowledgement already emitted for this instant UI hit.
    } else if (options.onStreamSentence) {
      if (needsPostPreambleReply && !isTurnAborted()) {
        streamedViaQueue = true;
        options.onStreamSentence(reply);
      }
    } else if (
      options.ttsEnabled &&
      !options.muted &&
      reply &&
      !isSilentTurn &&
      (!streamedViaQueue || needsPostPreambleReply) &&
      (!optimisticSpoken || !overallSuccess)
    ) {
      try {
        runLedger.recordVoiceMilestones(turnId, { ttsRequestAt: Date.now() });
        ttsNarrator.speak(reply, {
          voiceName: config.persona?.voice || 'Ara',
          rate: config.ttsRate || 1.0,
          lang: config.persona?.language === 'en' ? 'en-US' : 'es-ES',
          turnId,
          turnStartedAt: startTime,
          sttFinalizedAt,
        });
        emitTrace({
          turnId,
          ev: 'tts.speak',
          text: reply,
          rate: config.ttsRate || 1.0,
        });
      } catch (ttsErr: any) {
        console.warn('[Operator] TTS speech failed:', ttsErr);
      }
    }

    const turnResult: OperatorTurnResult = {
      turnId,
      plan,
      receipts,
      reply,
      overallSuccess,
      durationMs,
      strategy: plan.strategy,
      providerId: provider.id,
      fallbackReason: plan.fallbackReason,
      ...(fastUiCueOnly ? { fastUiCueOnly: true } : {}),
    };

    emitTrace({
      turnId,
      ev: 'turn.end',
      overallSuccess,
      durationMs,
      reply,
      turnResult,
      ...(providerFailure ? { error: providerFailure } : {}),
    });

    // S1: a run ledger run opened while planning (e.g. `llm_plan`) is closed here.
    runLedger.completeRun(turnId, {
      reply,
      outcome: overallSuccess ? 'success' : 'failure',
    });

    return turnResult;
  } catch (err: any) {
    if (err instanceof OperatorTurnInterruptedError || isTurnAborted()) {
      const interruptedErr =
        err instanceof OperatorTurnInterruptedError ? err : new OperatorTurnInterruptedError();
      emitTrace({
        turnId,
        ev: 'turn.end',
        overallSuccess: false,
        durationMs: Date.now() - startTime,
      });
      runLedger.completeRun(turnId, {
        reply: '',
        outcome: 'failure',
        errorCategory: 'interrupted',
      });
      throw interruptedErr;
    }

    const errorMsg = err?.message || 'Error inesperado durante la ejecución del turno';
    const durationMs = Date.now() - startTime;
    const providerFailure =
      zedAssistantFailureMessage({
        strategy: 'heuristic-fallback',
        fallbackReason: errorMsg,
        actionCount: 1,
      }) ?? errorMsg;

    const fallbackReceipt: ActionReceipt = {
      actionIdx: 0,
      type: 'unknown',
      ok: false,
      error: errorMsg,
      summaryEs: providerFailure,
    };

    const fallbackPlan: OperatorPlan = {
      strategy: 'heuristic-fallback',
      fallbackReason: errorMsg,
      actions: [],
      reply: fallbackReceipt.summaryEs,
    };

    emitTrace({
      turnId,
      ev: 'turn.end',
      overallSuccess: false,
      durationMs,
      error: providerFailure,
    });

    runLedger.completeRun(turnId, {
      reply: fallbackReceipt.summaryEs,
      outcome: 'failure',
      errorCategory: 'operator_turn_error',
    });

    return {
      turnId,
      plan: fallbackPlan,
      receipts: [fallbackReceipt],
      reply: fallbackReceipt.summaryEs,
      overallSuccess: false,
      durationMs,
      strategy: 'heuristic-fallback',
      fallbackReason: errorMsg,
    };
  }
}

/**
 * Backward compatibility adapter for legacy callers of dispatchOperatorCommand.
 */
export async function dispatchOperatorCommand(
  userInput: string,
  workspaceId?: string
): Promise<any> {
  const turn = await runOperatorTurn(userInput, {
    workspaceId,
    source: 'texto',
  });

  return {
    reply: turn.reply,
    actions: turn.plan.actions,
    provider: turn.strategy === 'llm' ? turn.providerId : 'local',
    model: turn.model || 'operator-v2',
    latencyMs: turn.durationMs,
    usedFallbackLocal: turn.strategy.includes('fallback') || turn.strategy === 'heuristic',
    rawContent: JSON.stringify(turn.plan),
    executionResults: turn.receipts.map((r) => ({
      actionType: r.type,
      description: r.summaryEs,
      status: r.ok ? 'success' : 'failed',
      error: r.error,
      data: r.data,
    })),
  };
}
