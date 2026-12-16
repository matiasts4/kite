// Kite Code — Progressive-Disclosure Capability Registry (Main Index)
// Keeps Argos's baseline prompt lightweight (~120 tokens) while letting Argos inspect and run
// typed domain operations across 7 modular capability packs without raw MCP schema bloat.

import type { ActionReceipt, TurnContext } from '../contract';
import { voiceSessionStore } from '../voice/voiceSessionStore';
import {
  buildConfirmationRequiredReceipt,
  buildDirectorRestrictedReceipt,
  isArgosDirectorAuthorized,
} from './authority';
import { agentsPack } from './packs/agentsPack';
import { browserPack } from './packs/browserPack';
import { codePanesPack } from './packs/codePanesPack';
import { dockPack } from './packs/dockPack';
import { planningPack } from './packs/planningPack';
import { stagePack } from './packs/stagePack';
import { threadsPack } from './packs/threadsPack';
import { uiDomPack } from './packs/uiDomPack';
import type { CapabilityPackId, CapabilityPackSpec } from './types';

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

/**
 * Compact progressive-disclosure capability index (`~120` tokens) embedded in Argos's static prefix.
 */
export function buildCapabilityIndexPrompt(): string {
  const lines = CAPABILITY_PACK_IDS.map((id) => {
    const pack = CAPABILITY_PACKS[id];
    const compact = pack.indexSummary.length > 72
      ? `${pack.indexSummary.slice(0, 71).trimEnd()}…`
      : pack.indexSummary;
    return `- ${pack.id}: ${compact}`;
  });
  return (
    'PACKS DE DIRECTOR POR DEMANDA (solo Argos en Voice Mode, sin MCP crudo):\n' +
    `${lines.join('\n')}\n` +
    'Uso: llama "inspect_capability"(pack) para ver operaciones/params y "run_capability"(pack, operation, params).'
  );
}

/**
 * Returns the compact operation catalog (`< 300` tokens) for one domain pack.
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

  if (pack.directorOnly && !isArgosDirectorAuthorized(context)) {
    return buildDirectorRestrictedReceipt('inspect_capability', actionIdx);
  }

  const operations = Object.values(pack.operations).map((op) => ({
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

  const opKey = (operationName || '').trim();
  const op = Object.prototype.hasOwnProperty.call(pack.operations, opKey)
    ? pack.operations[opKey]
    : undefined;
  if (!op) {
    const availableOps = Object.keys(pack.operations).join(', ');
    const msg = `Operación "${operationName}" no existe en "${pack.id}". Disponibles: ${availableOps}.`;
    return {
      actionIdx,
      type: 'run_capability',
      ok: false,
      summaryEs: msg,
      spokenSummaryEs: msg,
      error: 'unknown_capability_operation',
      data: { availableOperations: Object.keys(pack.operations) },
    };
  }

  const needsDirector = pack.directorOnly || op.directorOnly;
  if (needsDirector && !isArgosDirectorAuthorized(context)) {
    return buildDirectorRestrictedReceipt('run_capability', actionIdx);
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
