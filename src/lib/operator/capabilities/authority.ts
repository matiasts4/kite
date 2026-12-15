// Kite Code — Argos-Only Director Authorization & Confirmation Guards
// Enforces the security boundary so global UI control powers belong strictly to Argos
// in Voice Mode / Operator mode, never to Autonomous Agents or background MCP agents.

import type { ActionReceipt, TurnContext } from '../contract';
import { isSpecialistBoundAgent } from '../argosIdentity';

export const DIRECTOR_RESTRICTED_ERROR_CODE = 'director_scope_restricted';
export const CONFIRMATION_REQUIRED_ERROR_CODE = 'confirmation_required';

/**
 * Returns true only when the active turn belongs to Argos (not a Bound Autonomous Agent).
 */
export function isArgosDirectorAuthorized(context?: TurnContext): boolean {
  if (!context) return true;
  if (isSpecialistBoundAgent(context.boundAgentId)) {
    return false;
  }
  if (
    context.agentVoiceContext &&
    isSpecialistBoundAgent(context.agentVoiceContext.agentId ?? context.boundAgentId)
  ) {
    return false;
  }
  if (context.directorAuthorized === false) {
    return false;
  }
  return true;
}

export function buildDirectorRestrictedReceipt(
  actionType: string,
  actionIdx: number = 0
): ActionReceipt {
  const spoken =
    'Solo Argos en modo voz puede controlar las vistas, paneles o el navegador de la aplicación.';
  return {
    actionIdx,
    type: actionType,
    ok: false,
    summaryEs: `${spoken} (${DIRECTOR_RESTRICTED_ERROR_CODE})`,
    spokenSummaryEs: spoken,
    error: DIRECTOR_RESTRICTED_ERROR_CODE,
    errorCode: DIRECTOR_RESTRICTED_ERROR_CODE,
  };
}

export function buildConfirmationRequiredReceipt(
  actionType: string,
  operationLabel: string,
  actionIdx: number = 0
): ActionReceipt {
  const spoken = `Confirmame si querés que ejecute "${operationLabel}".`;
  return {
    actionIdx,
    type: actionType,
    ok: false,
    summaryEs: `Acción destructiva "${operationLabel}" requiere confirmación explícita (confirmed: true).`,
    spokenSummaryEs: spoken,
    error: CONFIRMATION_REQUIRED_ERROR_CODE,
    errorCode: CONFIRMATION_REQUIRED_ERROR_CODE,
    data: {
      requiresConfirmation: true,
      operationLabel,
    },
  };
}
