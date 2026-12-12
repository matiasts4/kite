// Kite Code — Argos App Director Action Executors (`inspect_capability`, `run_capability`, `control_dock`, `control_thread_layout`)

import {
  executeCapabilityOperation,
  inspectCapabilityPack,
} from '../../capabilities/registry';
import type {
  ActionReceipt,
  InspectCapabilityAction,
  RunCapabilityAction,
  TurnContext,
} from '../../contract';
import {
  executeControlDockAction,
  executeControlThreadLayoutAction,
  materializeVoiceSessionToThread,
  normalizeBrowserUrl,
  resolveThreadTargetByQuery,
  type ControlDockInput,
  type ControlThreadLayoutInput,
} from './directorControls';

export {
  executeControlDockAction,
  executeControlThreadLayoutAction,
  materializeVoiceSessionToThread,
  normalizeBrowserUrl,
  resolveThreadTargetByQuery,
  type ControlDockInput,
  type ControlThreadLayoutInput,
};

export async function executeInspectCapabilityAction(
  action: InspectCapabilityAction,
  actionIdx: number = 0,
  context?: TurnContext
): Promise<ActionReceipt> {
  return inspectCapabilityPack(action.pack, context, actionIdx);
}

export async function executeRunCapabilityAction(
  action: RunCapabilityAction,
  actionIdx: number = 0,
  context?: TurnContext
): Promise<ActionReceipt> {
  let parsedParams: Record<string, unknown> = {};

  if (typeof action.params === 'string') {
    const trimmed = action.params.trim();
    if (trimmed) {
      try {
        const parsed = JSON.parse(trimmed);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const msg = `Los parámetros de ${action.pack}.${action.operation} deben formar un objeto JSON.`;
          return {
            actionIdx,
            type: 'run_capability',
            ok: false,
            summaryEs: msg,
            spokenSummaryEs: 'Los parámetros recibidos no tienen un formato válido.',
            error: 'invalid_json_params',
          };
        }
        parsedParams = parsed as Record<string, unknown>;
      } catch {
        const msg = `No pude interpretar los parámetros JSON para ${action.pack}.${action.operation}.`;
        return {
          actionIdx,
          type: 'run_capability',
          ok: false,
          summaryEs: msg,
          spokenSummaryEs: 'No pude leer los parámetros de esa operación.',
          error: 'invalid_json_params',
        };
      }
    }
  } else if (action.params && typeof action.params === 'object') {
    parsedParams = action.params;
  }

  return executeCapabilityOperation(
    action.pack,
    action.operation,
    parsedParams,
    context,
    actionIdx,
    action.confirmed
  );
}
