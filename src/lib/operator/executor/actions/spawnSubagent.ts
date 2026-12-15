// Kite Code — Execute Spawn Subagent Action
// Defaults to real Kite Thread Subagent dispatch (`dispatch_run --via thread`), anchored to the
// active voice thread (`parent: thread:<boundThreadId>`), distinguishing read-only `explore`
// from `odd` and `execute` modes, and registering the child run with `subagentReturnWatcher`.

import { invokeCommand } from '../../../ipc';
import type { SubagentSettings } from '../../../ipc/chat';
import { appOperatorController } from '../../appOperatorController';
import { ctxClient } from '../../context/ctxClient';
import type { ActionReceipt, ConfiguredTierModel, SubagentDelegationMode, TurnContext } from '../../contract';
import { trackDelegatedSubagent } from '../../subagentReturnWatcher';
import { voiceSessionStore } from '../../voice/voiceSessionStore';
import { createDispatchRequestId } from './dispatchId';
import { formatDelegatedTask, resolveDelegationMode } from './oddBrief';
import { resolveTargetWorkspace } from './resolveWorkspace';

export interface SpawnSubagentActionPayload {
  type?: 'spawn_subagent';
  cli?: string;
  provider?: string;
  model?: string;
  effort?: string;
  tier?: 'orchestrator' | 'worker';
  handoffKey?: string;
  role?: string;
  workspace?: 'inherit' | 'share' | 'branch';
  workspaceId?: string;
  workspaceQuery?: string;
  via?: 'thread' | 'terminal';
  mode?: SubagentDelegationMode;
  oddMode?: boolean;
  task: string;
  alreadyAnnounced?: boolean;
}

function normalizeThreadProvider(raw?: string): string | undefined {
  if (!raw) return undefined;
  const lower = raw.trim().toLowerCase();
  if (!lower || lower === 'powershell') return undefined;
  if (lower === 'open-code') return 'opencode';
  return lower;
}

function extractThreadId(address?: string, fallbackId?: string): string | undefined {
  if (fallbackId && fallbackId.trim()) return fallbackId.trim();
  if (!address) return undefined;
  return address.startsWith('thread:') ? address.slice('thread:'.length) : address;
}

export async function executeSpawnSubagentAction(
  args: SpawnSubagentActionPayload,
  actionIdx: number = 0,
  context?: TurnContext
): Promise<ActionReceipt> {
  const targetWs = await resolveTargetWorkspace(args, context);
  if (!targetWs.ok) {
    return {
      actionIdx,
      type: 'spawn_subagent',
      ok: false,
      summaryEs: targetWs.summaryEs,
      spokenSummaryEs: targetWs.summaryEs,
      error: targetWs.error,
      data: { availableWorkspaces: targetWs.availableWorkspaces },
    };
  }
  const targetWorkspaceId = targetWs.workspaceId;
  const targetWorkspacePath = targetWs.workspacePath;

  const rawTask = (args.task || '').trim() || 'tarea delegada';
  const effectiveMode = resolveDelegationMode({
    mode: args.mode,
    oddMode: args.oddMode,
    targetKind: 'subagent',
    tier: args.tier,
  });
  const effectiveOddMode =
    effectiveMode === 'odd' || (args.oddMode === true && args.mode !== 'explore');

  let provider = normalizeThreadProvider(args.provider ?? args.cli);
  let model = args.model?.trim() || undefined;
  let effort = args.effort?.trim() || undefined;

  let resolvedWorker: ConfiguredTierModel | null | undefined = targetWs.isCrossProject
    ? undefined
    : context?.configuredWorker;
  const hasTauriBridge =
    typeof window !== 'undefined' && Boolean((window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
  if (resolvedWorker === undefined && !provider && !model && hasTauriBridge && args.via !== 'terminal') {
    try {
      const snap = await invokeCommand<{ settings?: SubagentSettings }>('get_subagent_settings', {
        workspaceId: targetWorkspaceId ?? null,
      });
      const firstStack = snap?.settings?.stack?.find((s) => s.enabled);
      resolvedWorker = snap?.settings?.defaultDelegation ?? firstStack ?? null;
    } catch (err) {
      console.warn('[spawnSubagent] Could not load worker defaults:', err);
    }
  }

  if (resolvedWorker && (args.tier === 'worker' || (!provider && !model))) {
    const workerProvider = normalizeThreadProvider(resolvedWorker.provider);
    if (!provider && workerProvider) {
      provider = workerProvider;
    }
    if (!model && (!provider || (workerProvider && provider === workerProvider))) {
      model = resolvedWorker.model;
      if (!effort && resolvedWorker.effort) {
        effort = resolvedWorker.effort;
      }
    }
  }

  const role =
    (args.role || '').trim() ||
    (effectiveOddMode ? 'ODD Planner' : effectiveMode === 'explore' ? 'Explorer' : 'Subagent');
  const explicitHandoffKey = args.handoffKey?.trim() || undefined;
  const resolvedHandoffKey =
    explicitHandoffKey ||
    (targetWorkspaceId
      ? rawTask.length > 180
        ? `brief:${role}:${createDispatchRequestId('ctx')}`
        : `brief:${role}`
      : undefined);
  const pointerHandoffKey =
    explicitHandoffKey || (targetWorkspaceId && rawTask.length > 180 ? resolvedHandoffKey : undefined);
  const taskBody = formatDelegatedTask(rawTask, {
    mode: effectiveMode,
    oddMode: effectiveOddMode,
    targetKind: 'subagent',
    handoffKey: pointerHandoffKey,
  });
  const workspaceMode = args.workspace || 'inherit';

  if (args.via === 'terminal') {
    const cli = provider || args.cli || 'grok';
    const res = await appOperatorController.spawnTerminals({
      count: 1,
      engine: cli,
      prompts: [taskBody],
      workspaceId: targetWorkspaceId,
      titlePrefix: `[Subagente] ${cli}`,
    });

    const summaryEs = res.success
      ? `Inicié el subagente ${cli} en terminal para la tarea delegada.`
      : `No pude iniciar el subagente en terminal: ${res.message}`;

    return {
      actionIdx,
      type: 'spawn_subagent',
      ok: res.success,
      summaryEs,
      spokenSummaryEs: summaryEs,
      error: res.success ? undefined : res.message,
      data: {
        via: 'terminal',
        cli,
        role,
        mode: effectiveMode,
        oddMode: effectiveOddMode,
        ...(targetWorkspaceId ? { workspaceId: targetWorkspaceId } : {}),
        ...(targetWorkspacePath ? { workspacePath: targetWorkspacePath } : {}),
      },
    };
  }

  // Default: dispatch a genuine Thread Subagent via Kite dispatch (`dispatch_run`)
  const vs = voiceSessionStore.getSnapshot();
  const parentThreadId = context?.boundThreadId || vs.boundThreadId || undefined;

  const payload: Record<string, unknown> = {
    id: createDispatchRequestId('run'),
    via: 'thread',
    role,
    workspaceMode,
    task: taskBody,
    wait: false,
    caller: 'agent',
  };
  if (provider) {
    payload.provider = provider;
  }
  if (model) {
    payload.model = model;
  }
  if (effort) {
    payload.effort = effort;
  }
  if (targetWorkspaceId) {
    payload.workspaceId = targetWorkspaceId;
  }
  if (targetWorkspacePath) {
    payload.workspacePath = targetWorkspacePath;
  }
  if (parentThreadId) {
    payload.from = `thread:${parentThreadId}`;
    payload.parent = `thread:${parentThreadId}`;
  }

  try {
    // S2.3: Persist agreed task brief in SharedContextStore (project scope when available) before dispatching child
    const shareKey = resolvedHandoffKey || `brief:${role}`;
    try {
      await ctxClient.sharePut(
        shareKey,
        taskBody,
        targetWorkspaceId
          ? { scope: 'project', scopeId: targetWorkspaceId, agent: role }
          : undefined
      );
    } catch (err) {
      console.warn('[spawnSubagent] Failed to persist brief handoff:', err);
    }

    const res = await invokeCommand<{
      status?: string;
      address?: string;
      threadId?: string;
      error?: string;
      message?: string;
    }>('dispatch_run', payload);

    if (res?.status === 'rejected' || res?.status === 'failed' || res?.error) {
      const errMsg = res?.error || res?.message || res?.status || 'dispatch_rejected';
      return {
        actionIdx,
        type: 'spawn_subagent',
        ok: false,
        summaryEs: `No pude lanzar el subagente (${role}): ${errMsg}`,
        error: errMsg,
      };
    }

    const threadId = extractThreadId(res?.address, res?.threadId);

    // S2: Register child subagent with the closed-loop return watcher so its findings
    // are read via `dispatch_read`, stored in Working Context, and spoken on completion.
    if (threadId) {
      trackDelegatedSubagent({
        childThreadId: threadId,
        parentThreadId,
        role,
        provider,
        mode: effectiveMode,
        task: rawTask,
        workspaceId: targetWorkspaceId,
      });
    }

    if (typeof window !== 'undefined') {
      try {
        window.dispatchEvent(new CustomEvent('kite:threads-changed'));
      } catch {}
    }

    const providerLabel = provider ? ` con ${provider.charAt(0).toUpperCase() + provider.slice(1)}` : '';
    const oddLabel = effectiveOddMode ? ' con enfoque ODD' : '';
    const modeLabel = effectiveMode === 'explore' ? ' (solo lectura)' : oddLabel;
    const summaryEs = `Subagente «${role}»${providerLabel}${modeLabel} iniciado en segundo plano.`;
    const spokenSummaryEs = args.alreadyAnnounced
      ? ''
      : effectiveMode === 'explore'
        ? `Mandé un subagente explorador${providerLabel} a revisar eso en segundo plano; apenas vuelva te cuento qué encontró.`
        : `Lancé el subagente ${role}${providerLabel}${oddLabel} en segundo plano; apenas termine te aviso con el resultado.`;

    return {
      actionIdx,
      type: 'spawn_subagent',
      ok: true,
      summaryEs,
      spokenSummaryEs,
      data: {
        via: 'thread',
        role,
        mode: effectiveMode,
        workspace: workspaceMode,
        ...(targetWorkspaceId ? { workspaceId: targetWorkspaceId } : {}),
        ...(targetWorkspacePath ? { workspacePath: targetWorkspacePath } : {}),
        task: rawTask.length > 240 ? `${rawTask.slice(0, 239).trimEnd()}…` : rawTask,
        ...(args.alreadyAnnounced ? { alreadyAnnounced: true } : {}),
        ...(provider ? { provider } : {}),
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        ...(args.tier ? { tier: args.tier } : {}),
        ...(pointerHandoffKey ? { handoffKey: pointerHandoffKey } : {}),
        ...(res?.address ? { address: res.address } : {}),
        ...(threadId ? { threadId } : {}),
        ...(parentThreadId ? { parentThreadId } : {}),
        oddMode: effectiveOddMode,
      },
    };
  } catch (err: any) {
    const errMsg = err?.message || String(err);
    return {
      actionIdx,
      type: 'spawn_subagent',
      ok: false,
      summaryEs: `No pude lanzar el subagente (${role}): ${errMsg}`,
      error: errMsg,
    };
  }
}
