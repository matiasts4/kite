// Kite Code — Safe Hands-Free Proactive Agent & Campaign Resolution (`resolve_proactive_item`)
// Handles `answer_needs_you`, `accept_suggestion`, `dismiss_suggestion`, and
// `approve_campaign_proposal` with accent/case-insensitive disambiguation,
// optimistic concurrency (`expectedVersion`), two-step confirmation for quota-spending
// campaign approvals, and zero exposure of `accept_campaign_slice` (`git merge`).

import * as ipc from '../../../ipc';
import type { AgentSuggestion } from '../../../ipc/agentSuggestions';
import { isSensitiveApprovalItem, type AgentWorkItem } from '../../../ipc/agentItems';
import type { CampaignSlice } from '../../../ipc/agentCampaigns';
import type {
  ApprovalRequest,
  ExtendedChatThread,
  LiveChatRun,
} from '../../../../components/views/chat/types';
import type { ActionReceipt, ResolveProactiveItemAction, TurnContext } from '../../contract';

function hasTauriRuntime(): boolean {
  try {
    return typeof ipc.isTauriEnvironment === 'function' && ipc.isTauriEnvironment();
  } catch {
    return false;
  }
}

function normalizeText(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(raw: string): string[] {
  const norm = normalizeText(raw);
  if (!norm) return [];
  const tokens = norm.split(' ').filter(Boolean);
  const meaningful = tokens.filter((t) => t.length >= 2);
  return meaningful.length > 0 ? meaningful : tokens;
}

function matchesQuery(query: string, fields: Array<string | null | undefined>): boolean {
  const normQuery = normalizeText(query);
  if (!normQuery) return false;
  const haystack = normalizeText(fields.filter(Boolean).join(' '));
  if (!haystack) return false;
  if (haystack.includes(normQuery)) return true;
  const tokens = tokenize(query);
  return tokens.length > 0 && tokens.every((tok) => haystack.includes(tok));
}

function cleanTitle(raw?: string | null, fallback = 'Elemento pendiente'): string {
  const clean = (raw || fallback).replace(/\s+/g, ' ').trim();
  return clean.length > 72 ? `${clean.slice(0, 69)}…` : clean;
}

function buildNotFoundReceipt(actionIdx: number, query: string, kindLabel: string): ActionReceipt {
  const summaryEs = `No encontré ${kindLabel} que coincida con "${query}".`;
  return {
    actionIdx,
    type: 'resolve_proactive_item',
    ok: false,
    summaryEs,
    spokenSummaryEs: summaryEs,
    errorCode: 'NOT_FOUND',
  };
}

function buildAmbiguousReceipt(
  actionIdx: number,
  titles: string[],
  kindLabel: string
): ActionReceipt {
  const top = titles
    .slice(0, 3)
    .map((t) => `"${cleanTitle(t)}"`)
    .join(', ');
  const summaryEs = `Encontré ${titles.length} ${kindLabel} que coinciden: ${top}. Dime cuál prefieres exactamente.`;
  return {
    actionIdx,
    type: 'resolve_proactive_item',
    ok: false,
    summaryEs,
    spokenSummaryEs: summaryEs,
    errorCode: 'AMBIGUOUS_MATCH',
    data: {
      matchCount: titles.length,
      candidates: titles.slice(0, 3),
    },
  };
}

function resolveOptionSelection(
  item: AgentWorkItem,
  action: ResolveProactiveItemAction
): { optionId?: string; answer?: string } {
  if (action.optionId) {
    const matched = item.options?.find((o) => o.id === action.optionId);
    return {
      optionId: action.optionId,
      answer: action.answer ?? matched?.label,
    };
  }

  const rawAnswer = action.answer?.trim();
  if (!rawAnswer) return {};

  const options = item.options || [];
  if (options.length > 0) {
    const normAnswer = normalizeText(rawAnswer);
    const byExact = options.find(
      (o) => normalizeText(o.id) === normAnswer || normalizeText(o.label) === normAnswer
    );
    if (byExact) {
      return { optionId: byExact.id, answer: rawAnswer };
    }

    const indexMatch = normAnswer.match(/^(?:opcion\s*)?([1-9])$/);
    if (indexMatch) {
      const idx = Number(indexMatch[1]) - 1;
      if (options[idx]) {
        return { optionId: options[idx].id, answer: options[idx].label };
      }
    }

    const byToken = options.filter((o) => matchesQuery(rawAnswer, [o.label, o.description]));
    if (byToken.length === 1) {
      return { optionId: byToken[0].id, answer: rawAnswer };
    }
  }

  return { answer: rawAnswer };
}

function isDenialText(optionId?: string, text?: string): boolean {
  const optId = (optionId ?? '').trim().toLowerCase();
  if (
    optId === 'deny' ||
    optId === 'deny_and_stop' ||
    optId === 'denyandstop' ||
    optId === 'discard' ||
    optId === 'reject' ||
    optId === 'cancel' ||
    optId.startsWith('deny')
  ) {
    return true;
  }
  const norm = normalizeText(text || '');
  if (!norm) return false;
  const hasApprovalCue = /\b(approv|aprob|allow|permit|acept|apply|aplicar|si|yes|continue|continu)\b/.test(
    norm
  );
  if (hasApprovalCue && !/\b(deny|deneg|rechaz|descart|cancel)\b/.test(norm)) {
    return false;
  }
  return /\b(deny|deneg|rechaz|descart|cancel|deten|stop|no)\b/.test(norm);
}

function isDenialDecision(
  selection: { optionId?: string; answer?: string },
  item: AgentWorkItem
): boolean {
  const matchedOpt = selection.optionId
    ? item.options?.find((o) => o.id === selection.optionId)
    : undefined;
  return isDenialText(selection.optionId, matchedOpt?.label || selection.answer);
}

type ResolveProactiveInput = ResolveProactiveItemAction & {
  itemId?: string;
  threadId?: string;
  query?: string;
};

type NeedsYouCandidate =
  | { kind: 'work_item'; agentId: string; agentName: string; item: AgentWorkItem }
  | {
      kind: 'chat_approval';
      thread: ExtendedChatThread;
      runTitle: string;
      profileName?: string;
      approval: ApprovalRequest;
    };

function buildBlockedApprovalReceipt(
  actionIdx: number,
  action: ResolveProactiveItemAction,
  params: {
    gateKind: 'worktree_merge_approval' | 'commit_approval' | string;
    title: string;
    sensitiveModules?: string[];
    targetPaths?: string[];
    agentId?: string;
    itemId?: string;
    threadId?: string;
  }
): ActionReceipt {
  const sensitiveModules = (params.sensitiveModules ?? []).filter(Boolean);
  const actionLabelEs =
    params.gateKind === 'worktree_merge_approval'
      ? 'fusionar cambios de worktree'
      : 'confirmar un commit local';
  const moduleSuffix =
    sensitiveModules.length > 0 ? ` (${sensitiveModules.join(', ')})` : '';
  const summaryEs = `Por seguridad, no puedo ${actionLabelEs}${moduleSuffix} por voz. Confirma o descarta "${cleanTitle(params.title)}" desde el punto de aprobación en escritorio o móvil.`;
  return {
    actionIdx,
    type: 'resolve_proactive_item',
    ok: false,
    summaryEs,
    spokenSummaryEs: summaryEs,
    errorCode: 'voice_approval_blocked',
    data: {
      operation: action.operation,
      needsConfirmation: false,
      blockedByVoiceGuard: true,
      ...(params.agentId ? { agentId: params.agentId } : {}),
      ...(params.itemId ? { itemId: params.itemId } : {}),
      ...(params.threadId ? { threadId: params.threadId } : {}),
      gateKind: params.gateKind,
      sensitiveModules,
      targetPaths: params.targetPaths ?? [],
    },
  };
}

function truncateDetail(raw?: string | null, maxLen = 120): string {
  const clean = (raw || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

async function handleAnswerNeedsYou(
  action: ResolveProactiveItemAction,
  actionIdx: number,
  context?: TurnContext
): Promise<ActionReceipt> {
  const extAction = action as ResolveProactiveInput;
  const targetQuery = (action.targetQuery || extAction.query || '').trim();
  const explicitItemId = extAction.itemId?.trim();
  const explicitThreadId = extAction.threadId?.trim();

  const profiles = await ipc.listAgentProfiles().catch(() => []);
  const profileNameById = new Map(profiles.map((p) => [p.id, p.name]));
  const scopedProfiles = action.agentQuery
    ? profiles.filter((p) => matchesQuery(action.agentQuery!, [p.name, p.id]))
    : profiles;

  const targetProfiles = scopedProfiles.slice(0, 10);
  const [workItemLists, liveRuns] = await Promise.all([
    Promise.all(targetProfiles.map((p) => ipc.listAgentWorkItems(p.id).catch(() => null))),
    typeof ipc.listLiveChatRuns === 'function'
      ? ipc.listLiveChatRuns().catch((): LiveChatRun[] => [])
      : Promise.resolve([] as LiveChatRun[]),
  ]);

  const candidates: NeedsYouCandidate[] = [];
  const coveredThreadApprovalKeys = new Set<string>();

  for (let i = 0; i < targetProfiles.length; i++) {
    const profile = targetProfiles[i];
    const res = workItemLists[i];
    if (!res || !Array.isArray(res.items)) continue;
    for (const item of res.items) {
      if (item.status !== 'needs_you') continue;
      const matchesExplicit =
        (explicitItemId && item.id === explicitItemId) ||
        (explicitThreadId && item.linkedThreadId === explicitThreadId);
      if (
        matchesExplicit ||
        (targetQuery &&
          matchesQuery(targetQuery, [
            item.id,
            item.title,
            item.question,
            item.description,
            item.linkedThreadId,
            profile.name,
          ]))
      ) {
        candidates.push({
          kind: 'work_item',
          agentId: profile.id,
          agentName: profile.name,
          item,
        });
        if (item.linkedThreadId) {
          coveredThreadApprovalKeys.add(
            `${item.linkedThreadId}:${item.approvalRequestId || '*'}`
          );
        }
      }
    }
  }

  // Inspect live chat runs & threads carrying `pendingApproval`
  const orderedRuns = [...(Array.isArray(liveRuns) ? liveRuns : [])].sort(
    (a, b) => Number(Boolean(b.needsYou)) - Number(Boolean(a.needsYou))
  );
  const runByThreadId = new Map<string, LiveChatRun>();
  const threadIdsToInspect: string[] = [];
  if (explicitThreadId) {
    threadIdsToInspect.push(explicitThreadId);
  }
  for (const run of orderedRuns.slice(0, 10)) {
    if (run?.threadId && !runByThreadId.has(run.threadId)) {
      runByThreadId.set(run.threadId, run);
      if (!threadIdsToInspect.includes(run.threadId)) {
        threadIdsToInspect.push(run.threadId);
      }
    }
  }
  if (
    context?.boundThreadId &&
    !threadIdsToInspect.includes(context.boundThreadId)
  ) {
    threadIdsToInspect.push(context.boundThreadId);
  }

  if (typeof ipc.loadChatThread === 'function' && threadIdsToInspect.length > 0) {
    const loadedThreads = await Promise.all(
      threadIdsToInspect.slice(0, 10).map((tid) => ipc.loadChatThread(tid).catch(() => null))
    );
    for (const thread of loadedThreads) {
      if (!thread || !thread.pendingApproval) continue;
      const approval = thread.pendingApproval;
      if (
        coveredThreadApprovalKeys.has(`${thread.id}:${approval.id}`) ||
        coveredThreadApprovalKeys.has(`${thread.id}:*`)
      ) {
        continue;
      }

      const run = runByThreadId.get(thread.id);
      const profileId = run?.profileId || undefined;
      const profileName =
        (profileId ? profileNameById.get(profileId) : undefined) ||
        thread.agent ||
        undefined;

      if (
        action.agentQuery &&
        !matchesQuery(action.agentQuery, [
          profileName,
          profileId,
          thread.agent,
          thread.provider,
          run?.title,
          thread.title,
        ])
      ) {
        continue;
      }

      const matchesExplicit =
        (explicitThreadId && thread.id === explicitThreadId) ||
        (explicitItemId && approval.id === explicitItemId);
      const matchesTarget =
        targetQuery &&
        matchesQuery(targetQuery, [
          approval.id,
          approval.title,
          approval.toolName,
          approval.detail,
          approval.risk,
          approval.impact,
          thread.id,
          thread.title,
          run?.title,
          run?.line,
          thread.provider,
          profileName,
        ]);

      if (matchesExplicit || matchesTarget) {
        candidates.push({
          kind: 'chat_approval',
          thread,
          runTitle: run?.title || thread.title,
          profileName,
          approval,
        });
      }
    }
  }

  if (candidates.length === 0) {
    return buildNotFoundReceipt(actionIdx, targetQuery || explicitItemId || explicitThreadId || '', 'ningún ítem en Needs You');
  }
  if (candidates.length > 1) {
    return buildAmbiguousReceipt(
      actionIdx,
      candidates.map((c) =>
        c.kind === 'work_item'
          ? `${c.agentName}: ${c.item.title}`
          : `${c.profileName || c.runTitle}: ${c.approval.title}`
      ),
      'ítems en Needs You'
    );
  }

  const chosen = candidates[0];
  if (chosen.kind === 'chat_approval') {
    const freshThread =
      typeof ipc.loadChatThread === 'function'
        ? await ipc.loadChatThread(chosen.thread.id).catch(() => null)
        : null;
    if (freshThread && typeof freshThread === 'object' && !freshThread.pendingApproval) {
      const summaryEs = `La aprobación "${cleanTitle(chosen.approval.title)}" en "${cleanTitle(chosen.thread.title || chosen.runTitle)}" ya fue resuelta.`;
      return {
        actionIdx,
        type: 'resolve_proactive_item',
        ok: false,
        summaryEs,
        spokenSummaryEs: summaryEs,
        errorCode: 'NOT_FOUND',
      };
    }

    const approval = freshThread?.pendingApproval ?? chosen.approval;
    const threadLabel = cleanTitle(chosen.thread.title || chosen.runTitle || 'chat en curso');
    const sensitiveModules = (approval.sensitiveGate?.matchedModules ?? []).filter(Boolean);

    if (
      approval.toolName === 'worktree_merge_approval' ||
      approval.toolName === 'commit_approval'
    ) {
      return buildBlockedApprovalReceipt(actionIdx, action, {
        gateKind: approval.toolName,
        title: approval.title,
        sensitiveModules,
        targetPaths: approval.sensitiveGate?.matchedPaths ?? [],
        threadId: chosen.thread.id,
        itemId: approval.id,
      });
    }

    const isDenial = isDenialText(action.optionId, action.answer);
    const decision: 'allowOnce' | 'deny' = isDenial ? 'deny' : 'allowOnce';

    if (action.confirmed !== true) {
      const detailText = truncateDetail(approval.detail);
      const detailPart = detailText ? ` (${detailText})` : '';
      const modPart =
        sensitiveModules.length > 0
          ? ` — afecta ${sensitiveModules.join(', ')}`
          : approval.risk
            ? ` — riesgo ${approval.risk}`
            : '';
      const actionAsk = isDenial ? 'la deniegue' : 'la apruebe';
      const summaryEs = `El hilo "${threadLabel}" pide aprobación para ${approval.toolName}: "${cleanTitle(approval.title)}"${detailPart}${modPart}. ¿Confirmas que ${actionAsk}?`;
      return {
        actionIdx,
        type: 'resolve_proactive_item',
        ok: true,
        summaryEs,
        spokenSummaryEs: summaryEs,
        data: {
          operation: action.operation,
          needsConfirmation: true,
          source: 'live_chat_approval',
          threadId: chosen.thread.id,
          requestId: approval.id,
          toolName: approval.toolName,
          title: approval.title,
          detail: approval.detail ?? null,
          risk: approval.risk,
          sensitiveModules,
          decision,
        },
      };
    }

    await ipc.respondChatApproval(chosen.thread.id, decision, approval.id);
    const verbEs = decision === 'deny' ? 'Denegué' : 'Aprobé';
    const summaryEs = `${verbEs} la solicitud de ${approval.toolName} ("${cleanTitle(approval.title)}") en "${threadLabel}".`;
    return {
      actionIdx,
      type: 'resolve_proactive_item',
      ok: true,
      summaryEs,
      spokenSummaryEs: summaryEs,
      data: {
        operation: action.operation,
        source: 'live_chat_approval',
        threadId: chosen.thread.id,
        requestId: approval.id,
        toolName: approval.toolName,
        decision,
      },
    };
  }

  // Re-fetch current work item right before mutation so expectedVersion is fresh
  const latestRes = await ipc.listAgentWorkItems(chosen.agentId).catch(() => null);
  const freshItem =
    latestRes?.items?.find((it) => it.id === chosen.item.id && it.status === 'needs_you') ??
    chosen.item;

  const sensitiveModules = (freshItem.sensitiveModules ?? []).filter(Boolean);
  if (
    freshItem.gateKind === 'worktree_merge_approval' ||
    freshItem.gateKind === 'commit_approval'
  ) {
    return buildBlockedApprovalReceipt(actionIdx, action, {
      gateKind: freshItem.gateKind,
      title: freshItem.title,
      sensitiveModules,
      targetPaths: freshItem.targetPaths ?? [],
      agentId: chosen.agentId,
      itemId: freshItem.id,
    });
  }

  const selection = resolveOptionSelection(freshItem, action);
  if (!selection.optionId && !selection.answer) {
    const opts = (freshItem.options || [])
      .slice(0, 3)
      .map((o) => o.label)
      .join(', ');
    const summaryEs = opts
      ? `"${cleanTitle(freshItem.title)}" espera respuesta. Opciones: ${opts}. Dime qué opción prefieres.`
      : `"${cleanTitle(freshItem.title)}" espera tu respuesta. Dime qué quieres responderle a ${chosen.agentName}.`;
    return {
      actionIdx,
      type: 'resolve_proactive_item',
      ok: false,
      summaryEs,
      spokenSummaryEs: summaryEs,
      errorCode: 'MISSING_ANSWER',
    };
  }

  const requiresSensitiveConfirmation =
    freshItem.gateKind === 'live_tool_approval' ||
    freshItem.gateKind === 'campaign_launch_approval' ||
    sensitiveModules.length > 0 ||
    isSensitiveApprovalItem(freshItem);

  if (
    requiresSensitiveConfirmation &&
    !isDenialDecision(selection, freshItem) &&
    action.confirmed !== true
  ) {
    const modList =
      sensitiveModules.length > 0 ? sensitiveModules.join(', ') : 'un módulo sensible';
    const summaryEs =
      freshItem.gateKind === 'campaign_launch_approval'
        ? `Iniciar la campaña "${cleanTitle(freshItem.title)}" consumirá cuota de construcción. ¿Confirmas que la apruebe?`
        : `Esta aprobación modifica ${modList} ("${cleanTitle(freshItem.title)}"). ¿Confirmas que la apruebe?`;
    return {
      actionIdx,
      type: 'resolve_proactive_item',
      ok: true,
      summaryEs,
      spokenSummaryEs: summaryEs,
      data: {
        operation: action.operation,
        needsConfirmation: true,
        agentId: chosen.agentId,
        itemId: freshItem.id,
        gateKind: freshItem.gateKind ?? null,
        ...(freshItem.linkedCampaignId ? { linkedCampaignId: freshItem.linkedCampaignId } : {}),
        sensitiveModules,
        targetPaths: freshItem.targetPaths ?? [],
        optionId: selection.optionId ?? null,
      },
    };
  }

  try {
    await ipc.answerAgentWorkItem({
      agentId: chosen.agentId,
      itemId: freshItem.id,
      expectedVersion: freshItem.version,
      ...(selection.optionId !== undefined ? { optionId: selection.optionId } : {}),
      ...(selection.answer !== undefined ? { answer: selection.answer } : {}),
    });
    const summaryEs = `Respondí "${cleanTitle(freshItem.title)}" para ${chosen.agentName}.`;
    return {
      actionIdx,
      type: 'resolve_proactive_item',
      ok: true,
      summaryEs,
      spokenSummaryEs: summaryEs,
      data: {
        operation: action.operation,
        agentId: chosen.agentId,
        itemId: freshItem.id,
        expectedVersion: freshItem.version,
        optionId: selection.optionId ?? null,
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isConflict = /version|conflict|stale|409/i.test(msg);
    const summaryEs = isConflict
      ? `El ítem "${cleanTitle(freshItem.title)}" cambió mientras hablábamos; vuelve a consultarlo para responder con la versión actual.`
      : `No pude responder "${cleanTitle(freshItem.title)}": ${msg}`;
    return {
      actionIdx,
      type: 'resolve_proactive_item',
      ok: false,
      summaryEs,
      spokenSummaryEs: summaryEs,
      errorCode: isConflict ? 'VERSION_CONFLICT' : 'IPC_ERROR',
    };
  }
}

async function handleSuggestionDecision(
  action: ResolveProactiveItemAction,
  actionIdx: number,
  decision: 'accept' | 'dismiss'
): Promise<ActionReceipt> {
  const profiles = await ipc.listAgentProfiles().catch(() => []);
  const scopedProfiles = action.agentQuery
    ? profiles.filter((p) => matchesQuery(action.agentQuery!, [p.name, p.id]))
    : profiles;

  const targetProfiles = scopedProfiles.slice(0, 10);
  const suggestionLists = await Promise.all(
    targetProfiles.map((p) => ipc.listAgentSuggestions(p.id, 'pending').catch(() => null))
  );

  const candidates: Array<{ agentId: string; agentName: string; suggestion: AgentSuggestion }> = [];
  for (let i = 0; i < targetProfiles.length; i++) {
    const profile = targetProfiles[i];
    const res = suggestionLists[i];
    if (!res || !Array.isArray(res.suggestions)) continue;
    for (const s of res.suggestions) {
      if (s.status && s.status !== 'pending') continue;
      if (matchesQuery(action.targetQuery, [s.title, s.why, s.ask, profile.name])) {
        candidates.push({ agentId: s.agentId || profile.id, agentName: profile.name, suggestion: s });
      }
    }
  }

  if (candidates.length === 0) {
    return buildNotFoundReceipt(actionIdx, action.targetQuery, 'ninguna sugerencia pendiente');
  }
  if (candidates.length > 1) {
    return buildAmbiguousReceipt(
      actionIdx,
      candidates.map((c) => `${c.agentName}: ${c.suggestion.title}`),
      'sugerencias pendientes'
    );
  }

  const chosen = candidates[0];
  if (decision === 'accept') {
    const res = await ipc.acceptAgentSuggestion(chosen.agentId, chosen.suggestion.id);
    const askText = cleanTitle(res?.suggestion?.ask || chosen.suggestion.ask || chosen.suggestion.title);
    const summaryEs = `Acepté la sugerencia "${cleanTitle(chosen.suggestion.title)}" de ${chosen.agentName}. Prompt listo para iniciar en chat: ${askText}.`;
    return {
      actionIdx,
      type: 'resolve_proactive_item',
      ok: true,
      summaryEs,
      spokenSummaryEs: summaryEs,
      data: {
        operation: action.operation,
        agentId: chosen.agentId,
        suggestionId: chosen.suggestion.id,
        ask: res?.suggestion?.ask ?? chosen.suggestion.ask,
      },
    };
  }

  await ipc.dismissAgentSuggestion(chosen.agentId, chosen.suggestion.id);
  const summaryEs = `Descarté la sugerencia "${cleanTitle(chosen.suggestion.title)}" de ${chosen.agentName}.`;
  return {
    actionIdx,
    type: 'resolve_proactive_item',
    ok: true,
    summaryEs,
    spokenSummaryEs: summaryEs,
    data: {
      operation: action.operation,
      agentId: chosen.agentId,
      suggestionId: chosen.suggestion.id,
    },
  };
}

async function handleApproveCampaignProposal(
  action: ResolveProactiveItemAction,
  actionIdx: number
): Promise<ActionReceipt> {
  const digest = await ipc.getCampaignReviewDigest().catch(() => null);
  const awaitingSlices: CampaignSlice[] = Array.isArray(digest?.awaitingApprovalSlices)
    ? digest.awaitingApprovalSlices
    : [];

  const matches = awaitingSlices.filter((slice) =>
    matchesQuery(action.targetQuery, [slice.title, slice.summary, slice.oddPath])
  );

  if (matches.length === 0) {
    return buildNotFoundReceipt(
      actionIdx,
      action.targetQuery,
      'ninguna propuesta de campaña esperando aprobación'
    );
  }
  if (matches.length > 1) {
    return buildAmbiguousReceipt(
      actionIdx,
      matches.map((m) => m.title),
      'propuestas de campaña'
    );
  }

  const chosen = matches[0];
  if (action.confirmed !== true) {
    const summaryEs = `La propuesta "${cleanTitle(chosen.title)}" consumirá cuota de construcción. ¿Confirmas que la apruebe?`;
    return {
      actionIdx,
      type: 'resolve_proactive_item',
      ok: true,
      summaryEs,
      spokenSummaryEs: summaryEs,
      data: {
        operation: action.operation,
        needsConfirmation: true,
        sliceId: chosen.id,
        campaignId: chosen.campaignId,
        title: chosen.title,
      },
    };
  }

  const res = await ipc.approveCampaignProposal(chosen.id, true);
  const summaryEs = res?.started
    ? `Aprobé la propuesta "${cleanTitle(chosen.title)}" y ya comenzó a construirse.`
    : `Aprobé la propuesta "${cleanTitle(chosen.title)}".`;

  return {
    actionIdx,
    type: 'resolve_proactive_item',
    ok: true,
    summaryEs,
    spokenSummaryEs: summaryEs,
    data: {
      operation: action.operation,
      sliceId: chosen.id,
      campaignId: chosen.campaignId,
      started: Boolean(res?.started),
    },
  };
}

export async function executeResolveProactiveAction(
  action: ResolveProactiveItemAction,
  actionIdx: number = 0,
  context?: TurnContext
): Promise<ActionReceipt> {
  if (!hasTauriRuntime()) {
    const summaryEs = 'La resolución de ítems proactivos requiere el entorno de escritorio activo.';
    return {
      actionIdx,
      type: 'resolve_proactive_item',
      ok: false,
      summaryEs,
      spokenSummaryEs: summaryEs,
      errorCode: 'TAURI_UNAVAILABLE',
    };
  }

  try {
    switch (action.operation) {
      case 'answer_needs_you':
        return await handleAnswerNeedsYou(action, actionIdx, context);
      case 'accept_suggestion':
        return await handleSuggestionDecision(action, actionIdx, 'accept');
      case 'dismiss_suggestion':
        return await handleSuggestionDecision(action, actionIdx, 'dismiss');
      case 'approve_campaign_proposal':
        return await handleApproveCampaignProposal(action, actionIdx);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const summaryEs = `No pude completar la acción proactiva: ${msg}`;
    return {
      actionIdx,
      type: 'resolve_proactive_item',
      ok: false,
      summaryEs,
      spokenSummaryEs: summaryEs,
      errorCode: 'IPC_ERROR',
    };
  }
}
