// Kite Code — Full-Duplex 24 kHz Realtime Speech-to-Speech Bridge
// Connects native Rust `voice_realtime` WebSocket proxy to Argos's `executePlan()` tool loop,
// automatically downgrading to `cascaded` mode if credentials or endpoint are unavailable.

import { invokeCommand, invokeFlatCommand, isTauriEnvironment } from '../../ipc';
import {
  ActionSchema,
  OPERATOR_NATIVE_TOOLS,
  type ActionReceipt,
  type OperatorPlan,
  type TurnContext,
} from '../contract';
import { executePlan } from '../executor';
import { runLedger } from '../runLedger';
import { voiceSessionStore, type RealtimeProviderId } from './voiceSessionStore';
import { formatRealtimeToolOutput } from './realtimeContext';
import {
  buildThreadScopeRestrictedReceipt,
  resolveVoiceAuthorityTier,
  type VoiceAuthorityTier,
} from '../capabilities/authority';
import {
  DEFAULT_REALTIME_SILENCE_MS,
  EXTENDED_TALKER_THINKER_TOOLS,
  THREAD_LOCAL_REALTIME_TOOLS,
  type RealtimeToolSchema,
} from './talkerThinkerProtocol';
import {
  DEFAULT_HYDRATE_MAX_TURNS,
  isDeicticThreadAlias,
  isRealPersistentThreadId,
  resolveActiveScreenThreadId,
} from '../context/threadContextHydrator';

export type { RealtimeToolSchema };
export { THREAD_LOCAL_REALTIME_TOOLS };

export const ARGOS_DIRECTOR_REALTIME_TOOLS = new Set([
  'peek_work_status', 'search_threads', 'inspect_thread', 'peek_changes', 'navigate_view',
  'control_dock', 'control_thread_layout', 'open_browser', 'launch_thread', 'control_subagent',
  'resolve_proactive_item', 'inspect_capability', 'run_capability', 'stay_silent',
]);

export const BOUND_AGENT_REALTIME_TOOLS = new Set([
  'peek_work_status', 'peek_changes', 'peek_files', 'peek_search', 'read_diff', 'read_finding',
  'manage_tasks', 'manage_memory', 'resolve_proactive_item', 'propose_task', 'refine_proposal',
  'confirm_proposal', 'cancel_proposal', 'stay_silent',
]);

export const TALKER_THINKER_TOOLS: RealtimeToolSchema[] = EXTENDED_TALKER_THINKER_TOOLS;

export interface RealtimeConnectOptions {
  provider?: RealtimeProviderId;
  apiKey?: string;
  model?: string;
  endpoint?: string;
  voice?: string;
  instructions?: string;
  prefixPaddingMs?: number;
  silenceDurationMs?: number;
  deviceId?: string | null;
  captureLocalMic?: boolean;
  isBoundAgent?: boolean;
  authorityTier?: VoiceAuthorityTier;
  asrHints?: string[];
  resumptionHandle?: string;
  mediaResolution?: 'MEDIA_RESOLUTION_LOW' | 'MEDIA_RESOLUTION_MEDIUM';
}

export interface RealtimeConnectResult {
  activeTransport: 'realtime' | 'cascaded';
  fallbackReason?: string;
  endpoint?: string;
  provider?: RealtimeProviderId;
  inputSampleRate?: number;
}

export interface RealtimeToolCallPayload {
  callId: string;
  name: string;
  arguments: Record<string, unknown> | string;
}

export interface RealtimeBridgeHandlers {
  onTransportFallback?: (mode: 'cascaded', reason: string) => void;
  onAudioDelta?: (base64Pcm: string, sampleRate?: number) => void;
  onTranscript?: (ev: { text?: string; delta?: string; type?: string; turnComplete?: boolean }) => void;
  onClearAudio?: () => void;
  onUserSpeech?: (ev: { text: string; interim: boolean; delta?: boolean }) => void;
  onToolExecuted?: (ev: {
    toolName: string;
    callId: string;
    ok: boolean;
    receipts?: ActionReceipt[];
  }) => void;
  onStatusError?: (error: string) => void;
  onHealth?: (ev: { status: string; rttMs?: number; reason?: string }) => void;
  onGoAway?: (ev: { timeLeft?: string; resumptionHandle?: string | null }) => void;
  onUsage?: (ev: { provider: string; usage: Record<string, unknown> }) => void;
  onHangUp?: (reason?: string) => void;
}

export function buildRealtimeToolsPayload(options?: {
  isBoundAgent?: boolean;
  authorityTier?: VoiceAuthorityTier;
}): RealtimeToolSchema[] {
  const tier: VoiceAuthorityTier = options?.authorityTier
    ? options.authorityTier
    : options?.isBoundAgent
      ? 'specialist'
      : 'argos_global';
  const allowedSet =
    tier === 'specialist'
      ? BOUND_AGENT_REALTIME_TOOLS
      : tier === 'thread_local'
        ? THREAD_LOCAL_REALTIME_TOOLS
        : ARGOS_DIRECTOR_REALTIME_TOOLS;
  const nativeTools: RealtimeToolSchema[] = OPERATOR_NATIVE_TOOLS.filter((t) =>
    allowedSet.has(t.function.name)
  ).map((t) => ({
    type: 'function',
    name: t.function.name,
    description: t.function.description,
    parameters: t.function.parameters as Record<string, unknown>,
  }));
  return [...nativeTools, ...TALKER_THINKER_TOOLS];
}

function parseToolArguments(rawArgs: Record<string, unknown> | string): Record<string, unknown> {
  if (typeof rawArgs === 'string') {
    try {
      const parsed = JSON.parse(rawArgs);
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  if (rawArgs && typeof rawArgs === 'object') {
    return rawArgs;
  }
  return {};
}

const DEFAULT_IDEMPOTENT_DEDUP_TTL_MS = 2500;
const REALTIME_INSPECTED_THREAD_TTL_MS = 60_000;

export function isIdempotentRealtimeUiAction(
  toolName: string,
  args: Record<string, unknown>
): boolean {
  if (toolName === 'navigate_view' || toolName === 'open_browser') {
    return true;
  }
  if (toolName === 'control_dock') {
    const op = typeof args.operation === 'string' ? args.operation : '';
    if (op === 'open' || op === 'close' || op === 'focus') return true;
    if (op === 'toggle_dock') return typeof args.visible === 'boolean';
    return false;
  }
  if (toolName === 'control_thread_layout') {
    const op = typeof args.operation === 'string' ? args.operation : '';
    return op === 'open' || op === 'split_open' || op === 'equalize' || op === 'keep_only';
  }
  return false;
}

function canonicalizeDedupArgs(args: Record<string, unknown>): string {
  const keys = Object.keys(args)
    .filter((k) => k !== 'type' && args[k] !== undefined)
    .sort();
  const normalized: Record<string, unknown> = {};
  for (const key of keys) {
    const val = args[key];
    normalized[key] = typeof val === 'string' ? val.trim().toLowerCase() : val;
  }
  return JSON.stringify(normalized);
}

export class RealtimeVoiceBridge {
  private readonly handlers: RealtimeBridgeHandlers;
  private connected = false;
  private unlisteners: Array<() => void> = [];
  private subscribeGeneration = 0;
  private activeToolCalls = new Set<string>();
  private awaitingPostToolReply = false;
  private activeTurnId: string | null = null;
  private activeTurnAudioRecorded = false;
  private recentLocalIdempotentActions = new Map<string, number>();
  private inspectedThreadsById = new Map<string, number>();
  private lastResumptionHandle: string | null = null;
  private pendingGoAway = false;
  private lastConnectOptions: RealtimeConnectOptions | null = null;

  /**
   * Seeds freshly inspected thread IDs from hydrated TurnContext (e.g., on connect or stage refresh)
   * so Realtime does not redundantly pre-inspect threads whose latest turns are already in instructions.
   */
  public syncInspectedContext(context?: TurnContext): void {
    const now = Date.now();
    if (
      context?.activeThreadContext &&
      isRealPersistentThreadId(context.activeThreadContext.threadId)
    ) {
      this.inspectedThreadsById.set(
        context.activeThreadContext.threadId,
        context.activeThreadContext.inspectedAt || now
      );
    }
    if (context?.inspectedThreads) {
      for (const [tid, snap] of Object.entries(context.inspectedThreads)) {
        if (isRealPersistentThreadId(tid) && snap) {
          this.inspectedThreadsById.set(tid, snap.inspectedAt || now);
        }
      }
    }
  }

  private markThreadInspected(threadId?: string | null): void {
    if (!isRealPersistentThreadId(threadId)) return;
    const now = Date.now();
    this.inspectedThreadsById.set(threadId!.trim(), now);
    for (const [k, ts] of this.inspectedThreadsById.entries()) {
      if (now - ts > REALTIME_INSPECTED_THREAD_TTL_MS) {
        this.inspectedThreadsById.delete(k);
      }
    }
  }

  private isThreadFreshlyInspected(threadId: string, context?: TurnContext): boolean {
    const now = Date.now();
    const cachedAt = this.inspectedThreadsById.get(threadId);
    if (cachedAt !== undefined && now - cachedAt <= REALTIME_INSPECTED_THREAD_TTL_MS) {
      return true;
    }
    const ctxSnap =
      context?.inspectedThreads?.[threadId] ??
      (context?.activeThreadContext?.threadId === threadId ? context.activeThreadContext : undefined);
    if (ctxSnap && now - (ctxSnap.inspectedAt || now) <= REALTIME_INSPECTED_THREAD_TTL_MS) {
      this.inspectedThreadsById.set(threadId, ctxSnap.inspectedAt || now);
      return true;
    }
    return false;
  }

  private resolveExistingThreadTargetForTool(
    toolName: string,
    parsedArgs: Record<string, unknown>,
    context?: TurnContext
  ): string | null {
    const resolveRawId = (rawId?: string | null): string | null => {
      const clean = (rawId || '').trim();
      if (!clean) return null;
      if (isDeicticThreadAlias(clean)) {
        const resolved =
          resolveActiveScreenThreadId(context?.boundThreadId, context?.stage)?.threadId ||
          context?.activeThreads?.[0]?.id;
        return resolved && isRealPersistentThreadId(resolved) ? resolved : null;
      }
      return isRealPersistentThreadId(clean) ? clean : null;
    };

    if (toolName === 'launch_thread') {
      const body = typeof parsedArgs.body === 'string' ? parsedArgs.body.trim() : '';
      const rawId = typeof parsedArgs.threadId === 'string' ? parsedArgs.threadId : '';
      if (!body || !rawId.trim()) return null;
      return resolveRawId(rawId);
    }

    if (
      toolName === 'run_capability' &&
      parsedArgs.pack === 'threads' &&
      parsedArgs.operation === 'send_message'
    ) {
      const params = (parsedArgs.params || {}) as Record<string, unknown>;
      const body = typeof params.body === 'string' ? params.body.trim() : '';
      if (!body) return null;
      if (typeof params.threadId === 'string' && params.threadId.trim()) {
        return resolveRawId(params.threadId);
      }
      if (!(typeof params.query === 'string' && params.query.trim())) {
        return resolveRawId('active');
      }
    }

    return null;
  }

  /**
   * Records a strictly idempotent UI action that was just executed locally (S4)
   * so an overlapping cloud Realtime tool call within `ttlMs` returns `alreadyApplied`
   * without executing twice. Non-idempotent toggles are rejected (`false`).
   */
  public recordLocalIdempotentAction(
    toolName: string,
    args: Record<string, unknown>,
    ttlMs: number = DEFAULT_IDEMPOTENT_DEDUP_TTL_MS
  ): boolean {
    if (!isIdempotentRealtimeUiAction(toolName, args)) {
      return false;
    }
    const key = `${toolName}:${canonicalizeDedupArgs(args)}`;
    this.recentLocalIdempotentActions.set(key, Date.now() + Math.max(250, ttlMs));
    return true;
  }

  private consumeRecentIdempotentAction(
    toolName: string,
    args: Record<string, unknown>
  ): boolean {
    if (this.recentLocalIdempotentActions.size === 0) return false;
    const now = Date.now();
    for (const [k, exp] of this.recentLocalIdempotentActions.entries()) {
      if (exp <= now) {
        this.recentLocalIdempotentActions.delete(k);
      }
    }
    if (!isIdempotentRealtimeUiAction(toolName, args)) {
      return false;
    }
    const key = `${toolName}:${canonicalizeDedupArgs(args)}`;
    const expiry = this.recentLocalIdempotentActions.get(key);
    if (expiry !== undefined && expiry > now) {
      this.recentLocalIdempotentActions.delete(key);
      return true;
    }
    return false;
  }

  private ensureRealtimeRun(turnId: string, promptText: string = 'realtime-voice-turn'): void {
    if (!runLedger.getRun(turnId)) {
      runLedger.startRun(promptText, { runId: turnId, taskType: 'voice_turn' });
    }
    runLedger.recordVoiceClassification(turnId, { transport: 'realtime' });
  }

  constructor(handlers: RealtimeBridgeHandlers = {}) {
    this.handlers = handlers;
  }

  public isConnected(): boolean {
    return this.connected;
  }

  public hasPendingToolTurn(): boolean {
    return this.activeToolCalls.size > 0 || this.awaitingPostToolReply;
  }

  public getResumptionHandle(): string | null {
    return this.lastResumptionHandle;
  }

  public hasPendingGoAway(): boolean {
    return this.pendingGoAway;
  }

  public async connect(options: RealtimeConnectOptions = {}): Promise<RealtimeConnectResult> {
    if (!isTauriEnvironment()) {
      const reason = 'tauri_runtime_unavailable';
      this.handlers.onTransportFallback?.('cascaded', reason);
      return { activeTransport: 'cascaded', fallbackReason: reason };
    }

    this.lastConnectOptions = { ...options };
    this.pendingGoAway = false;

    const realtimeTools = buildRealtimeToolsPayload({
      isBoundAgent: Boolean(options.isBoundAgent),
      authorityTier: options.authorityTier,
    });

    try {
      const res = await invokeFlatCommand<{
        ok?: boolean;
        connected?: boolean;
        fallbackToCascaded?: boolean;
        reason?: string;
        endpoint?: string;
        provider?: RealtimeProviderId;
        inputSampleRate?: number;
      }>('voice_realtime_connect', {
        endpoint: options.endpoint,
        voice: options.voice || 'Ara',
        instructions: options.instructions || '',
        tools: realtimeTools,
        prefixPaddingMs: options.prefixPaddingMs ?? 300,
        silenceDurationMs: options.silenceDurationMs ?? DEFAULT_REALTIME_SILENCE_MS,
        deviceId: options.deviceId ?? null,
        provider: options.provider,
        apiKey: options.apiKey,
        model: options.model,
        ...(options.asrHints && options.asrHints.length > 0
          ? { asrHints: options.asrHints }
          : {}),
        ...(options.resumptionHandle
          ? { resumptionHandle: options.resumptionHandle }
          : {}),
        ...(options.mediaResolution
          ? { mediaResolution: options.mediaResolution }
          : {}),
        ...(options.captureLocalMic !== undefined
          ? { captureLocalMic: Boolean(options.captureLocalMic) }
          : {}),
      });

      if (!res?.ok || res?.fallbackToCascaded) {
        const reason = res?.reason || 'realtime_unavailable';
        this.connected = false;
        this.handlers.onTransportFallback?.('cascaded', reason);
        return { activeTransport: 'cascaded', fallbackReason: reason };
      }

      this.connected = true;
      return {
        activeTransport: 'realtime',
        endpoint: res.endpoint ?? options.endpoint,
        provider: res.provider ?? options.provider,
        inputSampleRate: res.inputSampleRate,
      };
    } catch (err: any) {
      console.warn('[RealtimeVoiceBridge] voice_realtime_connect failed:', err);
      const reason = err?.message || 'realtime_connect_error';
      this.connected = false;
      this.handlers.onTransportFallback?.('cascaded', reason);
      return { activeTransport: 'cascaded', fallbackReason: reason };
    }
  }

  public async setMuted(muted: boolean): Promise<boolean> {
    if (!this.connected || !isTauriEnvironment()) {
      return false;
    }
    try {
      const res = await invokeFlatCommand<{ ok?: boolean }>('voice_realtime_set_muted', {
        muted: Boolean(muted),
      });
      return typeof res === 'boolean' ? res : res?.ok !== false;
    } catch (err) {
      console.warn('[RealtimeVoiceBridge] voice_realtime_set_muted failed:', err);
      return false;
    }
  }

  public async updateInstructions(instructions: string): Promise<void> {
    const trimmed = (instructions || '').trim();
    if (!trimmed || !this.connected || !isTauriEnvironment()) {
      return;
    }
    try {
      await invokeFlatCommand('voice_realtime_update_instructions', {
        instructions: trimmed,
      });
    } catch (err) {
      console.warn('[RealtimeVoiceBridge] voice_realtime_update_instructions failed:', err);
    }
  }

  private clearListeners(): void {
    this.subscribeGeneration += 1;
    for (const unlisten of this.unlisteners) {
      try {
        unlisten();
      } catch (err) {
        console.warn('[RealtimeVoiceBridge] Failed to unlisten realtime event:', err);
      }
    }
    this.unlisteners = [];
  }

  public async subscribeEvents(
    contextProvider: () => TurnContext | Promise<TurnContext>
  ): Promise<void> {
    if (!isTauriEnvironment()) return;
    this.clearListeners();
    const gen = this.subscribeGeneration;

    const register = async (
      listenFn: typeof import('@tauri-apps/api/event').listen,
      eventName: string,
      handler: (ev: { payload: any }) => void
    ): Promise<boolean> => {
      const unlisten = await listenFn<any>(eventName, handler);
      if (this.subscribeGeneration !== gen) {
        try {
          unlisten();
        } catch {}
        return false;
      }
      this.unlisteners.push(unlisten);
      return true;
    };

    try {
      const eventMod = await import('@tauri-apps/api/event');
      if (this.subscribeGeneration !== gen) return;
      if (typeof eventMod?.listen !== 'function') return;

      if (
        !(await register(eventMod.listen, 'voice:realtime-tool-call', (ev) => {
          const payload = ev?.payload;
          if (!payload) return;
          const callId = String(payload.call_id || payload.callId || payload.id || '').trim();
          const name = String(payload.name || '').trim();
          const args = payload.arguments ?? payload.args ?? {};
          if (callId && name) {
            this.activeToolCalls.add(callId);
            this.awaitingPostToolReply = true;
            const toolTurnId = this.activeTurnId || `rt-${Date.now()}`;
            void Promise.resolve(contextProvider())
              .catch(() => ({} as TurnContext))
              .then((resolvedCtx) =>
                this.handleToolCallEvent({ callId, name, arguments: args }, resolvedCtx, toolTurnId)
              )
              .finally(() => {
                this.activeToolCalls.delete(callId);
              });
          }
        }))
      ) {
        return;
      }

      if (
        !(await register(eventMod.listen, 'voice:realtime-audio-delta', (ev) => {
          if (ev?.payload?.delta) {
            if (this.activeToolCalls.size === 0 && this.awaitingPostToolReply) {
              this.awaitingPostToolReply = false;
            }
            if (this.activeTurnId && !this.activeTurnAudioRecorded) {
              this.activeTurnAudioRecorded = true;
              const now = Date.now();
              this.ensureRealtimeRun(this.activeTurnId);
              runLedger.recordVoiceMilestones(this.activeTurnId, {
                ttsRequestAt: now,
                firstAudioAt: now,
              });
            }
            this.handlers.onAudioDelta?.(ev.payload.delta, ev.payload.sampleRate);
          }
        }))
      ) {
        return;
      }

      if (
        !(await register(eventMod.listen, 'voice:realtime-clear-audio', () => {
          this.handlers.onClearAudio?.();
        }))
      ) {
        return;
      }

      if (
        !(await register(eventMod.listen, 'voice:realtime-user-speech', (ev) => {
          if (ev?.payload) {
            const text = typeof ev.payload.text === 'string' ? ev.payload.text : '';
            if (!ev.payload.interim) {
              this.activeToolCalls.clear();
              this.awaitingPostToolReply = false;
              const turnId = `rt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
              this.activeTurnId = turnId;
              this.activeTurnAudioRecorded = false;
              this.ensureRealtimeRun(turnId, text || 'realtime-voice-turn');
              runLedger.recordVoiceMilestones(turnId, { sttFinalizedAt: Date.now() });
            }
            this.handlers.onUserSpeech?.({
              text,
              interim: Boolean(ev.payload.interim),
              ...(ev.payload.delta !== undefined ? { delta: Boolean(ev.payload.delta) } : {}),
            });
          }
        }))
      ) {
        return;
      }

      if (
        !(await register(eventMod.listen, 'voice:realtime-transcript', (ev) => {
          if (ev?.payload) {
            const p = ev.payload;
            const hasChunk =
              typeof p.delta === 'string'
                ? p.delta.length > 0
                : typeof p.text === 'string'
                  ? p.text.length > 0
                  : typeof p.transcript === 'string'
                    ? p.transcript.length > 0
                    : false;
            if (
              hasChunk &&
              typeof p.type === 'string' &&
              !p.type.includes('input_audio_transcription') &&
              this.activeToolCalls.size === 0 &&
              this.awaitingPostToolReply
            ) {
              this.awaitingPostToolReply = false;
            }
            this.handlers.onTranscript?.(p);
          }
        }))
      ) {
        return;
      }

      if (
        !(await register(eventMod.listen, 'voice:realtime-status', (ev) => {
          const payload = ev?.payload;
          if (!payload) return;
          if (payload.resumable === false) {
            this.lastResumptionHandle = null;
          } else if (
            typeof payload.resumptionHandle === 'string' &&
            payload.resumptionHandle.trim().length > 0
          ) {
            this.lastResumptionHandle = payload.resumptionHandle.trim();
          }
          if (payload.goAway === true) {
            this.pendingGoAway = true;
            this.handlers.onGoAway?.({
              timeLeft: typeof payload.timeLeft === 'string' ? payload.timeLeft : undefined,
              resumptionHandle: this.lastResumptionHandle,
            });
          }
          if (
            payload.ok === false &&
            typeof payload.error === 'string' &&
            payload.error.trim().length > 0
          ) {
            this.handlers.onStatusError?.(payload.error);
          }
        }))
      ) {
        return;
      }

      if (
        !(await register(eventMod.listen, 'voice:realtime-usage', (ev) => {
          const payload = ev?.payload;
          if (payload && typeof payload.usage === 'object' && payload.usage) {
            this.handlers.onUsage?.({
              provider: typeof payload.provider === 'string' ? payload.provider : 'realtime',
              usage: payload.usage as Record<string, unknown>,
            });
          }
        }))
      ) {
        return;
      }

      await register(eventMod.listen, 'voice:realtime-health', (ev) => {
        const p = ev?.payload;
        if (p && typeof p.status === 'string') {
          const healthReason = typeof p.detail === 'string' ? p.detail : typeof p.reason === 'string' ? p.reason : undefined;
          this.handlers.onHealth?.({
            status: p.status,
            ...(typeof p.rttMs === 'number' ? { rttMs: p.rttMs } : {}),
            ...(healthReason ? { reason: healthReason } : {}),
          });
        }
      });
    } catch (err) {
      console.warn('[RealtimeVoiceBridge] subscribeEvents failed:', err);
    }
  }

  private async executeThinkerCall(
    parsedArgs: Record<string, unknown>,
    context: TurnContext,
    turnId: string
  ): Promise<{ ok: boolean; outputPayload: Record<string, unknown> }> {
    const task = typeof parsedArgs.task === 'string' ? parsedArgs.task.trim() : '';
    if (!task) {
      return {
        ok: false,
        outputPayload: { ok: false, error: 'call_thinker_agent requires a non-empty task' },
      };
    }

    const rawKind =
      typeof parsedArgs.targetKind === 'string' ? parsedArgs.targetKind.trim().toLowerCase() : '';
    const rawMode =
      typeof parsedArgs.mode === 'string' ? parsedArgs.mode.trim().toLowerCase() : '';
    const parsedMode: 'explore' | 'execute' | 'odd' | undefined =
      rawMode === 'explore' || rawMode === 'execute' || rawMode === 'odd' ? rawMode : undefined;
    const rawTier =
      typeof parsedArgs.tier === 'string' ? parsedArgs.tier.trim().toLowerCase() : '';
    const parsedTier: 'worker' | 'orchestrator' | undefined =
      rawTier === 'worker' || rawTier === 'orchestrator' ? rawTier : undefined;

    const targetKind: 'subagent' | 'thread' | 'agent' =
      rawKind === 'thread' || rawKind === 'agent' || rawKind === 'subagent'
        ? rawKind
        : parsedMode === 'odd' || parsedTier === 'orchestrator'
          ? 'thread'
          : 'subagent';
    if (resolveVoiceAuthorityTier(context) === 'thread_local' && targetKind !== 'subagent') {
      const receipt = buildThreadScopeRestrictedReceipt('call_thinker_agent', 0, `targetKind=${targetKind}`);
      return { ok: false, outputPayload: { ok: false, error: receipt.errorCode, reply: receipt.spokenSummaryEs, receipts: [receipt] } };
    }
    const role = typeof parsedArgs.role === 'string' && parsedArgs.role.trim() ? parsedArgs.role.trim() : undefined;
    const provider =
      typeof parsedArgs.provider === 'string' && parsedArgs.provider.trim()
        ? parsedArgs.provider.trim().toLowerCase()
        : undefined;
    const effectiveOddMode =
      parsedArgs.oddMode !== undefined
        ? Boolean(parsedArgs.oddMode)
        : parsedMode === 'odd'
          ? true
          : undefined;
    const effectiveTier: 'worker' | 'orchestrator' | undefined =
      parsedTier ??
      (parsedMode === 'odd' ? 'orchestrator' : parsedMode === 'explore' ? 'worker' : undefined);

    let rawAction: Record<string, unknown>;
    if (targetKind === 'thread') {
      rawAction = {
        type: 'launch_thread',
        body: task,
        ...(role ? { title: role } : {}),
        ...(provider ? { provider } : {}),
        ...(effectiveTier ? { tier: effectiveTier } : {}),
        ...(effectiveOddMode !== undefined ? { oddMode: effectiveOddMode } : {}),
      };
    } else if (targetKind === 'agent') {
      rawAction = {
        type: 'launch_agent',
        body: task,
        ...(role ? { agentQuery: role } : {}),
        ...(provider ? { provider } : {}),
        ...(effectiveOddMode !== undefined ? { oddMode: effectiveOddMode } : {}),
      };
    } else {
      rawAction = {
        type: 'spawn_subagent',
        via: 'thread',
        task,
        ...(role ? { role } : {}),
        ...(provider ? { provider } : {}),
        ...(parsedMode === 'explore' || parsedMode === 'execute' ? { mode: parsedMode } : {}),
        ...(effectiveTier ? { tier: effectiveTier } : {}),
        ...(effectiveOddMode !== undefined ? { oddMode: effectiveOddMode } : {}),
      };
    }

    const validated = ActionSchema.parse(rawAction);
    const plan: OperatorPlan = {
      strategy: 'llm',
      actions: [validated],
    };
    const execRes = await executePlan(plan, context, turnId);
    const ok = execRes.overallSuccess;
    return {
      ok,
      outputPayload: {
        ok,
        status: ok ? 'dispatched' : 'failed',
        targetKind,
        reply: execRes.reply,
        receipts: execRes.receipts,
      },
    };
  }

  private async executeSteerThinker(
    parsedArgs: Record<string, unknown>,
    context: TurnContext,
    turnId: string
  ): Promise<{ ok: boolean; outputPayload: Record<string, unknown> }> {
    const instruction = typeof parsedArgs.instruction === 'string' ? parsedArgs.instruction.trim() : '';
    if (!instruction) {
      return { ok: false, outputPayload: { ok: false, error: 'steer_thinker_agent requires a non-empty instruction' } };
    }
    const threadId = typeof parsedArgs.threadId === 'string' && parsedArgs.threadId.trim() ? parsedArgs.threadId.trim() : undefined;
    if (
      threadId &&
      resolveVoiceAuthorityTier(context) === 'thread_local' &&
      threadId !== context.boundThreadId
    ) {
      const receipt = buildThreadScopeRestrictedReceipt('steer_thinker_agent', 0, `threadId=${threadId}`);
      return { ok: false, outputPayload: { ok: false, error: receipt.errorCode, reply: receipt.spokenSummaryEs, receipts: [receipt] } };
    }
    const rawTarget = parsedArgs.target;
    const target = typeof rawTarget === 'number' ? rawTarget : typeof rawTarget === 'string' && rawTarget.trim() ? rawTarget.trim() : 1;

    if (threadId && isTauriEnvironment()) {
      try {
        const res = await invokeCommand<{ status?: string; error?: string }>('dispatch_send', {
          id: `steer-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          address: `thread:${threadId}`,
          body: instruction,
          caller: 'human',
        });
        if (!res?.error) {
          const receipt: ActionReceipt = { actionIdx: 0, type: 'steer_thinker_agent', ok: true, summaryEs: 'Instrucción enviada al hilo en curso.', data: { threadId, instruction } };
          return { ok: true, outputPayload: { ok: true, status: 'steered', threadId, receipts: [receipt] } };
        }
      } catch {
        // Fall back cleanly to subagent steering when thread dispatch is unavailable.
      }
    }

    const validated = ActionSchema.parse({ type: 'control_subagent', operation: 'send', target, message: instruction });
    const execRes = await executePlan({ strategy: 'llm', actions: [validated] }, context, turnId);
    const receipt: ActionReceipt = { ...(execRes.receipts?.[0] ?? { actionIdx: 0, ok: execRes.overallSuccess, summaryEs: execRes.reply || 'Instrucción enviada al Thinker.' }), type: 'steer_thinker_agent' };
    return {
      ok: execRes.overallSuccess,
      outputPayload: { ok: execRes.overallSuccess, status: execRes.overallSuccess ? 'steered' : 'failed', reply: execRes.reply, receipts: [receipt] },
    };
  }

  private async executeCancelThinker(
    parsedArgs: Record<string, unknown>,
    context: TurnContext,
    turnId: string
  ): Promise<{ ok: boolean; outputPayload: Record<string, unknown> }> {
    const rawTarget = parsedArgs.target;
    const silent = parsedArgs.silent === true;
    const target = typeof rawTarget === 'number' ? rawTarget : typeof rawTarget === 'string' && rawTarget.trim() ? rawTarget.trim() : 1;

    const validated = ActionSchema.parse({ type: 'control_subagent', operation: 'cancel', target });
    const execRes = await executePlan({ strategy: 'llm', actions: [validated] }, context, turnId);
    if (silent) {
      const receipts = (execRes.receipts || []).map((r) => ({ ...r, silent: true, spokenSummaryEs: '' }));
      return { ok: execRes.overallSuccess, outputPayload: { ok: execRes.overallSuccess, silent: true, spokenSummaryEs: '', receipts } };
    }
    return { ok: execRes.overallSuccess, outputPayload: { ok: execRes.overallSuccess, reply: execRes.reply, receipts: execRes.receipts } };
  }

  public async handleToolCallEvent(
    toolCall: RealtimeToolCallPayload,
    context: TurnContext,
    turnId: string = this.activeTurnId || `rt-${Date.now()}`
  ): Promise<{ ok: boolean; outputJson: string }> {
    const parsedArgs = parseToolArguments(toolCall.arguments);
    this.ensureRealtimeRun(turnId, `realtime-tool:${toolCall.name}`);
    runLedger.recordVoiceMilestones(turnId, { firstActionStartAt: Date.now() });

    let outputPayload: Record<string, unknown>;
    let ok = false;
    let executedReceipts: ActionReceipt[] | undefined;
    let pendingHangUpReason: string | undefined;
    let shouldHangUp = false;

    try {
      if (toolCall.name === 'call_thinker_agent') {
        const res = await this.executeThinkerCall(parsedArgs, context, turnId);
        ok = res.ok;
        outputPayload = res.outputPayload;
        if (Array.isArray(res.outputPayload.receipts)) {
          executedReceipts = res.outputPayload.receipts as ActionReceipt[];
        }
      } else if (toolCall.name === 'steer_thinker_agent') {
        const res = await this.executeSteerThinker(parsedArgs, context, turnId);
        ok = res.ok;
        outputPayload = res.outputPayload;
        if (Array.isArray(res.outputPayload.receipts)) {
          executedReceipts = res.outputPayload.receipts as ActionReceipt[];
        }
      } else if (toolCall.name === 'cancel_thinker_agent') {
        const res = await this.executeCancelThinker(parsedArgs, context, turnId);
        ok = res.ok;
        outputPayload = res.outputPayload;
        if (Array.isArray(res.outputPayload.receipts)) {
          executedReceipts = res.outputPayload.receipts as ActionReceipt[];
        }
      } else if (toolCall.name === 'set_progress_updates') {
        const enabled = Boolean(parsedArgs.enabled);
        voiceSessionStore.setProgressUpdatesEnabled(enabled);
        ok = true;
        outputPayload = { ok: true, enabled };
      } else if (toolCall.name === 'hang_up') {
        pendingHangUpReason =
          typeof parsedArgs.reason === 'string' && parsedArgs.reason.trim()
            ? parsedArgs.reason.trim()
            : undefined;
        shouldHangUp = true;
        ok = true;
        outputPayload = {
          ok: true,
          hangingUp: true,
          ...(pendingHangUpReason ? { reason: pendingHangUpReason } : {}),
        };
      } else if (this.consumeRecentIdempotentAction(toolCall.name, parsedArgs)) {
        ok = true;
        outputPayload = {
          ok: true,
          alreadyApplied: true,
          reply: 'Ya aplicado en pantalla.',
        };
      } else {
        const existingThreadTarget = this.resolveExistingThreadTargetForTool(
          toolCall.name,
          parsedArgs,
          context
        );
        if (
          existingThreadTarget &&
          !this.isThreadFreshlyInspected(existingThreadTarget, context)
        ) {
          const inspectAction = ActionSchema.parse({
            type: 'inspect_thread',
            threadId: existingThreadTarget,
            maxTurns: DEFAULT_HYDRATE_MAX_TURNS,
            includeTools: true,
            includeSubagents: true,
          });
          const inspectExec = await executePlan(
            { strategy: 'llm', actions: [inspectAction] },
            context,
            turnId
          );
          this.markThreadInspected(existingThreadTarget);
          ok = inspectExec.overallSuccess;
          executedReceipts = inspectExec.receipts;
          outputPayload = {
            ok: inspectExec.overallSuccess,
            status: 'pre_inspected_before_send',
            preInspected: true,
            dispatched: false,
            threadId: existingThreadTarget,
            reply:
              'Inspeccioné automáticamente los últimos turnos del hilo antes de enviar. Revisa sus recomendaciones y estado previo, y vuelve a llamar a launch_thread con la instrucción ajustada o avisa al usuario si requiere confirmación.',
            receipts: inspectExec.receipts,
          };
        } else {
          const validated = ActionSchema.parse({
            type: toolCall.name,
            ...parsedArgs,
          });
          const plan: OperatorPlan = {
            strategy: 'llm',
            actions: [validated],
          };
          const execRes = await executePlan(plan, context, turnId);
          ok = execRes.overallSuccess;
          executedReceipts = execRes.receipts;
          if (toolCall.name === 'inspect_thread' && execRes.overallSuccess) {
            const inspectedId = (execRes.receipts?.[0]?.data as { threadId?: string } | undefined)
              ?.threadId;
            this.markThreadInspected(inspectedId);
          }
          outputPayload = {
            ok: execRes.overallSuccess,
            reply: execRes.reply,
            receipts: execRes.receipts,
          };
        }
      }
    } catch (err: any) {
      outputPayload = {
        ok: false,
        error: err?.message || String(err),
      };
    }

    if (executedReceipts && executedReceipts.length > 0) {
      try {
        this.handlers.onToolExecuted?.({
          toolName: toolCall.name,
          callId: toolCall.callId,
          ok,
          receipts: executedReceipts,
        });
      } catch (err) {
        console.warn('[RealtimeVoiceBridge] onToolExecuted handler failed:', err);
      }
    }

    const outputJson = formatRealtimeToolOutput(toolCall.name, outputPayload);
    const firstReceiptData =
      executedReceipts && executedReceipts.length > 0 && executedReceipts[0]?.data && typeof executedReceipts[0].data === 'object'
        ? (executedReceipts[0].data as Record<string, unknown>)
        : null;
    const inlineImageB64 =
      typeof firstReceiptData?.visualFrameJpegBase64 === 'string' &&
      firstReceiptData.visualFrameJpegBase64.trim().length > 0
        ? firstReceiptData.visualFrameJpegBase64.trim()
        : undefined;
    const silentAck =
      firstReceiptData?.silentRealtimeAck === true || outputPayload.silent === true;
    if (isTauriEnvironment()) {
      try {
        await invokeFlatCommand('voice_realtime_submit_tool_result', {
          callId: toolCall.callId,
          outputJson,
          toolName: toolCall.name,
          ...(silentAck ? { silent: true } : {}),
          ...(inlineImageB64 ? { imageJpegBase64: inlineImageB64 } : {}),
        });
      } catch (err) {
        console.warn('[RealtimeVoiceBridge] voice_realtime_submit_tool_result failed:', err);
      }
    }

    if (shouldHangUp) {
      if (this.handlers.onHangUp) {
        this.handlers.onHangUp(pendingHangUpReason);
      } else {
        voiceSessionStore.stopSession();
      }
    }

    return { ok, outputJson };
  }

  /**
   * Sends an on-demand visual frame (JPEG base64) into the active Realtime session.
   * Gemini Live streams via `realtimeInput.video`; OpenAI/xAI/ElevenLabs attach bounded `input_image` items.
   */
  public async sendVisualFrame(
    imageJpegBase64: string,
    note?: string,
    mimeType: string = 'image/jpeg'
  ): Promise<boolean> {
    const clean = (imageJpegBase64 || '').trim();
    if (!clean || !this.connected || !isTauriEnvironment()) return false;
    try {
      const res = await invokeFlatCommand<{ ok?: boolean }>('voice_realtime_send_image', {
        imageJpegBase64: clean,
        ...(note && note.trim() ? { note: note.trim() } : {}),
        mimeType,
      });
      return res?.ok !== false;
    } catch (err) {
      console.warn('[RealtimeVoiceBridge] voice_realtime_send_image failed:', err);
      return false;
    }
  }

  /**
   * Reconnects an idle Realtime session using the latest Gemini Live resumption handle after a `goAway` notice.
   */
  public async renewSessionIfNeeded(latestInstructions?: string): Promise<boolean> {
    if (!this.pendingGoAway || !this.lastConnectOptions || this.hasPendingToolTurn()) {
      return false;
    }
    const handle = this.lastResumptionHandle;
    const opts: RealtimeConnectOptions = {
      ...this.lastConnectOptions,
      ...(latestInstructions && latestInstructions.trim()
        ? { instructions: latestInstructions.trim() }
        : {}),
      ...(handle ? { resumptionHandle: handle } : {}),
    };
    const res = await this.connect(opts);
    return res.activeTransport === 'realtime';
  }

  /**
   * Sends a typed user message directly into the active Realtime voice conversation.
   */
  public async sendUserText(text: string): Promise<boolean> {
    const clean = (text || '').trim();
    if (!clean || !this.connected || !isTauriEnvironment()) return false;
    try {
      const res = await invokeFlatCommand<{ ok?: boolean }>('voice_realtime_send_text', {
        text: clean,
        role: 'user',
        respond: true,
      });
      return res?.ok !== false;
    } catch (err) {
      console.warn('[RealtimeVoiceBridge] voice_realtime_send_text failed:', err);
      return false;
    }
  }

  /**
   * Delivers a concise background update (agent/thread completion or needs_you alert)
   * directly to the active Realtime Talker so it speaks naturally in the same voice
   * without colliding with Cascaded TTS.
   */
  public async sendProactiveUpdate(summary: string, respond: boolean = true): Promise<boolean> {
    const clean = (summary || '').trim();
    if (!clean || !this.connected || !isTauriEnvironment()) return false;
    try {
      const framed = `[Actualización del proyecto en vivo — informa brevemente al usuario en 1 o 2 oraciones naturales]: ${clean}`;
      const res = await invokeFlatCommand<{ ok?: boolean }>('voice_realtime_send_text', {
        text: framed,
        role: 'user',
        respond,
      });
      return res?.ok !== false;
    } catch (err) {
      console.warn('[RealtimeVoiceBridge] sendProactiveUpdate failed:', err);
      return false;
    }
  }

  public async truncateAssistantAudio(itemId: string, audioEndMs: number): Promise<void> {
    if (!isTauriEnvironment() || !itemId) return;
    try {
      await invokeFlatCommand('voice_realtime_truncate', {
        itemId,
        audioEndMs: Math.max(0, Math.round(audioEndMs)),
      });
    } catch (err) {
      console.warn('[RealtimeVoiceBridge] voice_realtime_truncate failed:', err);
    }
  }

  public async disconnect(): Promise<void> {
    this.connected = false;
    this.activeToolCalls.clear();
    this.recentLocalIdempotentActions.clear();
    this.inspectedThreadsById.clear();
    this.awaitingPostToolReply = false;
    this.activeTurnId = null;
    this.activeTurnAudioRecorded = false;
    this.clearListeners();
    if (isTauriEnvironment()) {
      try {
        await invokeCommand('voice_realtime_disconnect');
      } catch (err) {
        console.warn('[RealtimeVoiceBridge] voice_realtime_disconnect failed:', err);
      }
    }
  }
}
