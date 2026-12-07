// Kite Code — Safe Hands-Free Proactive Agent & Campaign Resolution (`resolve_proactive_item`)
// Handles `answer_needs_you`, `accept_suggestion`, `dismiss_suggestion`, and
// `approve_campaign_proposal` with accent/case-insensitive disambiguation,
// optimistic concurrency (`expectedVersion`), two-step confirmation for quota-spending
// campaign approvals, and zero exposure of `accept_campaign_slice` (`git merge`).

import * as ipc from '../../../ipc';
import type { AgentSuggestion } from '../../../ipc/agentSuggestions';
import { isSensitiveApprovalItem, type AgentWorkItem } from '../../../ipc/agentItems';
import type { CampaignSlice } from '../../../ipc/agentCampaigns';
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

function isDenialDecision(
  selection: { optionId?: string; answer?: string },
  item: AgentWorkItem
): boolean {
  const optId = (selection.optionId ?? '').trim().toLowerCase();
  if (
    optId === 'deny' ||
    optId === 'deny_and_stop' ||
    optId === 'discard' ||
    optId === 'reject' ||
    optId === 'cancel' ||
    optId.startsWith('deny')
  ) {
    return true;
  }
  const matchedOpt = selection.optionId
    ? item.options?.find((o) => o.id === selection.optionId)
    : undefined;
  const norm = normalizeText(matchedOpt?.label || selection.answer || '');
  if (!norm) return false;
  const hasApprovalCue = /\b(approv|aprob|allow|permit|acept|apply|aplicar|si|yes|continue|continu)\b/.test(
    norm
  );
  if (hasApprovalCue && !/\b(deny|deneg|rechaz|descart|cancel)\b/.test(norm)) {
    return false;
  }
  return /\b(deny|deneg|rechaz|descart|cancel|deten|stop|no)\b/.test(norm);
}

async function handleAnswerNeedsYou(
  action: ResolveProactiveItemAction,
  actionIdx: number
): Promise<ActionReceipt> {
  const profiles = await ipc.listAgentProfiles().catch(() => []);
  const scopedProfiles = action.agentQuery
    ? profiles.filter((p) => matchesQuery(action.agentQuery!, [p.name, p.id]))
    : profiles;

  const targetProfiles = scopedProfiles.slice(0, 10);
  const workItemLists = await Promise.all(
    targetProfiles.map((p) => ipc.listAgentWorkItems(p.id).catch(() => null))
  );

  const candidates: Array<{ agentId: string; agentName: string; item: AgentWorkItem }> = [];
  for (let i = 0; i < targetProfiles.length; i++) {
    const profile = targetProfiles[i];
    const res = workItemLists[i];
    if (!res || !Array.isArray(res.items)) continue;
    for (const item of res.items) {
      if (item.status !== 'needs_you') continue;
      if (matchesQuery(action.targetQuery, [item.title, item.question, item.description, profile.name])) {
        candidates.push({ agentId: profile.id, agentName: profile.name, item });
      }
    }
  }

  if (candidates.length === 0) {
    return buildNotFoundReceipt(actionIdx, action.targetQuery, 'ningún ítem en Needs You');
  }
  if (candidates.length > 1) {
    return buildAmbiguousReceipt(
      actionIdx,
      candidates.map((c) => `${c.agentName}: ${c.item.title}`),
      'ítems en Needs You'
    );
  }

  const chosen = candidates[0];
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
    const actionLabelEs =
      freshItem.gateKind === 'worktree_merge_approval'
        ? 'fusionar cambios de worktree'
        : 'confirmar un commit local';
    const moduleSuffix =
      sensitiveModules.length > 0 ? ` (${sensitiveModules.join(', ')})` : '';
    const summaryEs = `Por seguridad, no puedo ${actionLabelEs}${moduleSuffix} por voz. Confirma o descarta "${cleanTitle(freshItem.title)}" desde el punto de aprobación en escritorio o móvil.`;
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
        agentId: chosen.agentId,
        itemId: freshItem.id,
        gateKind: freshItem.gateKind,
        sensitiveModules,
        targetPaths: freshItem.targetPaths ?? [],
      },
    };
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
    sensitiveModules.length > 0 ||
    isSensitiveApprovalItem(freshItem);

  if (
    requiresSensitiveConfirmation &&
    !isDenialDecision(selection, freshItem) &&
    action.confirmed !== true
  ) {
    const modList =
      sensitiveModules.length > 0 ? sensitiveModules.join(', ') : 'un módulo sensible';
    const summaryEs = `Esta aprobación modifica ${modList} ("${cleanTitle(freshItem.title)}"). ¿Confirmas que la apruebe?`;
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
  _context?: TurnContext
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
        return await handleAnswerNeedsYou(action, actionIdx);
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
