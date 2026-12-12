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
import { voiceSessionStore, type RealtimeProviderId } from './voiceSessionStore';
import { formatRealtimeToolOutput } from './realtimeContext';

export const ARGOS_DIRECTOR_REALTIME_TOOLS = new Set([
  'peek_work_status',
  'search_threads',
  'inspect_thread',
  'peek_changes',
  'navigate_view',
  'control_dock',
  'control_thread_layout',
  'open_browser',
  'launch_thread',
  'control_subagent',
  'resolve_proactive_item',
  'inspect_capability',
  'run_capability',
  'stay_silent',
]);

export const BOUND_AGENT_REALTIME_TOOLS = new Set([
  'peek_work_status',
  'peek_changes',
  'peek_files',
  'peek_search',
  'read_diff',
  'read_finding',
  'manage_tasks',
  'manage_memory',
  'resolve_proactive_item',
  'propose_task',
  'refine_proposal',
  'confirm_proposal',
  'cancel_proposal',
  'stay_silent',
]);

export interface RealtimeToolSchema {
  type: 'function';
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export const TALKER_THINKER_TOOLS: RealtimeToolSchema[] = [
  {
    type: 'function',
    name: 'call_thinker_agent',
    description:
      'Delegate coding, workspace edits, multi-step analysis, or background tasks asynchronously to the Thinker layer (subagent, thread, or autonomous agent) without blocking spoken dialogue.',
    parameters: {
      type: 'object',
      properties: {
        task: {
          type: 'string',
          description: 'Actionable task instructions for the Thinker worker.',
        },
        targetKind: {
          type: 'string',
          enum: ['subagent', 'thread', 'agent'],
          default: 'subagent',
          description: 'Execution surface: subagent (default), thread, or autonomous agent.',
        },
        role: {
          type: 'string',
          description: 'Optional subagent role label or autonomous agent name.',
        },
        provider: {
          type: 'string',
          enum: ['grok', 'claude', 'codex', 'antigravity', 'opencode'],
          description: 'Optional coding model provider for the Thinker task.',
        },
        oddMode: {
          type: 'boolean',
          description: 'Enable ODD spec-first execution framing.',
        },
        mode: {
          type: 'string',
          enum: ['explore', 'execute', 'odd'],
          description: 'Execution mode: explore (read-only/worker), execute (default), or odd (ODD spec-first).',
        },
        tier: {
          type: 'string',
          enum: ['worker', 'orchestrator'],
          description: 'Target model tier: worker or orchestrator.',
        },
      },
      required: ['task'],
    },
  },
  {
    type: 'function',
    name: 'cancel_thinker_agent',
    description: 'Cancel a running delegated Thinker subagent or worker.',
    parameters: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          description: 'Optional subagent ID, role, or 1-based index to cancel (defaults to latest active).',
        },
      },
    },
  },
  {
    type: 'function',
    name: 'set_progress_updates',
    description: 'Enable or mute spoken background progress updates while Thinker tasks run.',
    parameters: {
      type: 'object',
      properties: {
        enabled: {
          type: 'boolean',
          description: 'Whether to narrate background Thinker progress updates aloud.',
        },
      },
      required: ['enabled'],
    },
  },
  {
    type: 'function',
    name: 'hang_up',
    description: 'End the active voice session cleanly when the user says goodbye or asks to hang up.',
    parameters: {
      type: 'object',
      properties: {
        reason: {
          type: 'string',
          description: 'Optional concise reason for hanging up.',
        },
      },
    },
  },
];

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
  onHangUp?: (reason?: string) => void;
}

export function buildRealtimeToolsPayload(options?: {
  isBoundAgent?: boolean;
}): RealtimeToolSchema[] {
  const isBoundAgent = Boolean(options?.isBoundAgent);
  const allowedSet = isBoundAgent
    ? BOUND_AGENT_REALTIME_TOOLS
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

export class RealtimeVoiceBridge {
  private readonly handlers: RealtimeBridgeHandlers;
  private connected = false;
  private unlisteners: Array<() => void> = [];
  private subscribeGeneration = 0;
  private activeToolCalls = new Set<string>();
  private awaitingPostToolReply = false;

  constructor(handlers: RealtimeBridgeHandlers = {}) {
    this.handlers = handlers;
  }

  public isConnected(): boolean {
    return this.connected;
  }

  public hasPendingToolTurn(): boolean {
    return this.activeToolCalls.size > 0 || this.awaitingPostToolReply;
  }

  public async connect(options: RealtimeConnectOptions = {}): Promise<RealtimeConnectResult> {
    if (!isTauriEnvironment()) {
      const reason = 'tauri_runtime_unavailable';
      this.handlers.onTransportFallback?.('cascaded', reason);
      return { activeTransport: 'cascaded', fallbackReason: reason };
    }

    const realtimeTools = buildRealtimeToolsPayload({
      isBoundAgent: Boolean(options.isBoundAgent),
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
        silenceDurationMs: options.silenceDurationMs ?? 500,
        deviceId: options.deviceId ?? null,
        provider: options.provider,
        apiKey: options.apiKey,
        model: options.model,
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
            void Promise.resolve(contextProvider())
              .catch(() => ({} as TurnContext))
              .then((resolvedCtx) =>
                this.handleToolCallEvent({ callId, name, arguments: args }, resolvedCtx)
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
            if (!ev.payload.interim) {
              this.activeToolCalls.clear();
              this.awaitingPostToolReply = false;
            }
            this.handlers.onUserSpeech?.({
              text: typeof ev.payload.text === 'string' ? ev.payload.text : '',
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

      await register(eventMod.listen, 'voice:realtime-status', (ev) => {
        const payload = ev?.payload;
        if (
          payload &&
          payload.ok === false &&
          typeof payload.error === 'string' &&
          payload.error.trim().length > 0
        ) {
          this.handlers.onStatusError?.(payload.error);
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

  private async executeCancelThinker(
    parsedArgs: Record<string, unknown>,
    context: TurnContext,
    turnId: string
  ): Promise<{ ok: boolean; outputPayload: Record<string, unknown> }> {
    const rawTarget = parsedArgs.target;
    const target =
      typeof rawTarget === 'number'
        ? rawTarget
        : typeof rawTarget === 'string' && rawTarget.trim()
        ? rawTarget.trim()
        : 1;

    const validated = ActionSchema.parse({
      type: 'control_subagent',
      operation: 'cancel',
      target,
    });
    const execRes = await executePlan({ strategy: 'llm', actions: [validated] }, context, turnId);
    return {
      ok: execRes.overallSuccess,
      outputPayload: {
        ok: execRes.overallSuccess,
        reply: execRes.reply,
        receipts: execRes.receipts,
      },
    };
  }

  public async handleToolCallEvent(
    toolCall: RealtimeToolCallPayload,
    context: TurnContext,
    turnId: string = `rt-${Date.now()}`
  ): Promise<{ ok: boolean; outputJson: string }> {
    const parsedArgs = parseToolArguments(toolCall.arguments);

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
        outputPayload = {
          ok: execRes.overallSuccess,
          reply: execRes.reply,
          receipts: execRes.receipts,
        };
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
    if (isTauriEnvironment()) {
      try {
        await invokeFlatCommand('voice_realtime_submit_tool_result', {
          callId: toolCall.callId,
          outputJson,
          toolName: toolCall.name,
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
    this.awaitingPostToolReply = false;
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
