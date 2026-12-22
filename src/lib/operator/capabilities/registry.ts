// Kite Code — Progressive-Disclosure Capability Registry (Main Index)
// Keeps Argos's baseline prompt lightweight (~120 tokens) while letting Argos inspect and run
// typed domain operations across 7 modular capability packs without raw MCP schema bloat.

import type { ActionReceipt, TurnContext } from '../contract';
import { voiceSessionStore } from '../voice/voiceSessionStore';
import {
  buildConfirmationRequiredReceipt,
  buildDirectorRestrictedReceipt,
  buildScopeRestrictedReceipt,
  buildThreadScopeRestrictedReceipt,
  isCapabilityScopeAuthorized,
  resolveVoiceAuthorityTier,
  type CapabilityScope,
} from './authority';
import { agentsPack } from './packs/agentsPack';
import { browserPack } from './packs/browserPack';
import { codePanesPack } from './packs/codePanesPack';
import { dockPack } from './packs/dockPack';
import { planningPack } from './packs/planningPack';
import { stagePack } from './packs/stagePack';
import { threadsPack } from './packs/threadsPack';
import { uiDomPack } from './packs/uiDomPack';
import type { CapabilityOperationSpec, CapabilityPackId, CapabilityPackSpec } from './types';

export type { CapabilityPackId, CapabilityPackSpec, CapabilityOperationSpec } from './types';

export const CAPABILITY_PACKS: Record<CapabilityPackId, CapabilityPackSpec> = {
  stage: stagePack,
  dock: dockPack,
  threads: threadsPack,
  browser: browserPack,
  agents: agentsPack,
  code_panes: codePanesPack,
  planning: planningPack,
  ui_dom: uiDomPack,
};

export const CAPABILITY_PACK_IDS = Object.keys(CAPABILITY_PACKS) as CapabilityPackId[];

export function getCapabilityPack(packId: string): CapabilityPackSpec | undefined {
  const key = (packId || '').trim().toLowerCase() as CapabilityPackId;
  return Object.prototype.hasOwnProperty.call(CAPABILITY_PACKS, key)
    ? CAPABILITY_PACKS[key]
    : undefined;
}

function resolveOperationScope(
  pack: CapabilityPackSpec,
  op: CapabilityOperationSpec<any>
): CapabilityScope {
  return op.scope ?? pack.scope ?? 'argos_global';
}

/**
 * Compact progressive-disclosure capability index (`~120` tokens) embedded in Argos's static prefix.
 * Scopes listed packs strictly to the caller's voice authority tier.
 */
export function buildCapabilityIndexPrompt(context?: TurnContext): string {
  const tier = resolveVoiceAuthorityTier(context);
  if (tier === 'specialist') {
    return '';
  }

  const packIds =
    tier === 'thread_local'
      ? CAPABILITY_PACK_IDS.filter((id) => {
          const pack = CAPABILITY_PACKS[id];
          return Object.values(pack.operations).some(
            (op) => resolveOperationScope(pack, op) === 'thread_local'
          );
        })
      : CAPABILITY_PACK_IDS;

  const lines = packIds.map((id) => {
    const pack = CAPABILITY_PACKS[id];
    const compact = pack.indexSummary.length > 72
      ? `${pack.indexSummary.slice(0, 71).trimEnd()}…`
      : pack.indexSummary;
    return `- ${pack.id}: ${compact}`;
  });

  if (tier === 'thread_local') {
    return (
      'PACKS LOCALES DEL THREAD EN VOICE MODE (cambios entre hilos o workspaces bloqueados):\n' +
      `${lines.join('\n')}\n` +
      'Uso: llama "inspect_capability"(pack) para ver operaciones locales y "run_capability"(pack, operation, params).'
    );
  }

  return (
    'PACKS DE DIRECTOR POR DEMANDA (solo Argos en Voice Mode, sin MCP crudo):\n' +
    `${lines.join('\n')}\n` +
    'Uso: llama "inspect_capability"(pack) para ver operaciones/params y "run_capability"(pack, operation, params).'
  );
}

/**
 * Returns the compact operation catalog (`< 300` tokens) for one domain pack,
 * filtered to operations authorized for the caller's voice authority tier.
 */
export function inspectCapabilityPack(
  packId: string,
  context?: TurnContext,
  actionIdx: number = 0
): ActionReceipt {
  const pack = getCapabilityPack(packId);
  if (!pack) {
    const msg = `No existe el pack de capacidades "${packId}". Disponibles: ${CAPABILITY_PACK_IDS.join(', ')}.`;
    return {
      actionIdx,
      type: 'inspect_capability',
      ok: false,
      summaryEs: msg,
      spokenSummaryEs: msg,
      error: 'unknown_capability_pack',
      data: { availablePacks: CAPABILITY_PACK_IDS },
    };
  }

  const tier = resolveVoiceAuthorityTier(context);
  if (tier === 'specialist' && pack.directorOnly) {
    return buildDirectorRestrictedReceipt('inspect_capability', actionIdx);
  }

  const allOps = Object.values(pack.operations);
  const allowedOps =
    tier === 'thread_local'
      ? allOps.filter((op) => resolveOperationScope(pack, op) === 'thread_local')
      : tier === 'specialist'
        ? allOps.filter((op) => !(pack.directorOnly || op.directorOnly))
        : allOps;

  if (tier === 'thread_local' && allowedOps.length === 0) {
    return buildThreadScopeRestrictedReceipt('inspect_capability', actionIdx, pack.id);
  }

  const operations = allowedOps.map((op) => ({
    operation: op.name,
    summary: op.summary,
    params: op.paramsHint,
    ...(op.destructive ? { requiresConfirmation: true } : {}),
  }));

  const opsList = operations.map((op) => op.operation).join(', ');
  const summary = `Pack "${pack.id}" (${pack.title}): ${opsList}.`;

  return {
    actionIdx,
    type: 'inspect_capability',
    ok: true,
    summaryEs: summary,
    spokenSummaryEs: `Cargué las herramientas de ${pack.title}.`,
    data: {
      pack: pack.id,
      title: pack.title,
      operations,
    },
  };
}

/**
 * Validates and executes a domain operation from one of the 7 capability packs.
 */
export async function executeCapabilityOperation(
  packId: string,
  operationName: string,
  rawParams: Record<string, unknown> = {},
  context?: TurnContext,
  actionIdx: number = 0,
  confirmed?: boolean
): Promise<ActionReceipt> {
  const pack = getCapabilityPack(packId);
  if (!pack) {
    const msg = `Pack de capacidades desconocido: "${packId}".`;
    return {
      actionIdx,
      type: 'run_capability',
      ok: false,
      summaryEs: msg,
      spokenSummaryEs: msg,
      error: 'unknown_capability_pack',
    };
  }

  const tier = resolveVoiceAuthorityTier(context);
  if (pack.directorOnly && tier === 'specialist') {
    return buildScopeRestrictedReceipt('run_capability', context, actionIdx, pack.id);
  }
  const hasAnyAllowedOp = Object.values(pack.operations).some((candidate) =>
    isCapabilityScopeAuthorized(resolveOperationScope(pack, candidate), context)
  );
  if (tier === 'thread_local' && !hasAnyAllowedOp) {
    return buildThreadScopeRestrictedReceipt('run_capability', actionIdx, pack.id);
  }

  const opKey = (operationName || '').trim();
  const op = Object.prototype.hasOwnProperty.call(pack.operations, opKey)
    ? pack.operations[opKey]
    : undefined;
  if (!op) {
    const visibleOps = Object.values(pack.operations)
      .filter((candidate) =>
        isCapabilityScopeAuthorized(resolveOperationScope(pack, candidate), context)
      )
      .map((candidate) => candidate.name);
    const availableOps = visibleOps.join(', ');
    const msg = `Operación "${operationName}" no existe en "${pack.id}". Disponibles: ${availableOps}.`;
    return {
      actionIdx,
      type: 'run_capability',
      ok: false,
      summaryEs: msg,
      spokenSummaryEs: msg,
      error: 'unknown_capability_operation',
      data: { availableOperations: visibleOps },
    };
  }

  const needsDirector = pack.directorOnly || op.directorOnly;
  const requiredScope = resolveOperationScope(pack, op);
  if (tier === 'thread_local' && requiredScope !== 'thread_local') {
    return buildThreadScopeRestrictedReceipt('run_capability', actionIdx, `${pack.id}.${op.name}`);
  }
  if (needsDirector && !isCapabilityScopeAuthorized(requiredScope, context)) {
    return buildScopeRestrictedReceipt('run_capability', context, actionIdx, `${pack.id}.${op.name}`);
  }

  const isConfirmed = Boolean(confirmed ?? (rawParams as { confirmed?: unknown })?.confirmed);
  if (op.destructive && !isConfirmed) {
    return buildConfirmationRequiredReceipt('run_capability', `${pack.id}.${op.name}`, actionIdx);
  }

  const parsed = op.schema.safeParse(rawParams);
  if (!parsed.success) {
    const issueSummary = parsed.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join('.') || 'params'}: ${i.message}`)
      .join('; ');
    const msg = `Parámetros inválidos para ${pack.id}.${op.name}: ${issueSummary}.`;
    return {
      actionIdx,
      type: 'run_capability',
      ok: false,
      summaryEs: msg,
      spokenSummaryEs: `Faltaron o no coincidieron datos para ${op.name}.`,
      error: 'invalid_capability_params',
      data: { expected: op.paramsHint, issues: parsed.error.issues },
    };
  }

  const prevActionAt = voiceSessionStore.getSnapshot().lastDirectorAction?.at ?? 0;
  const receipt = await op.execute(parsed.data, {
    actionIdx,
    context,
    confirmed: isConfirmed,
  });

  if (receipt.ok && needsDirector && op.name !== 'get_stage') {
    const afterActionAt = voiceSessionStore.getSnapshot().lastDirectorAction?.at ?? 0;
    if (afterActionAt === prevActionAt) {
      voiceSessionStore.setLastDirectorAction({
        label: `${pack.id}: ${op.name}`,
        kind: 'run_capability',
        ok: true,
      });
    }
  }

  return receipt;
}
