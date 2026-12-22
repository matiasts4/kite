// Kite Code — 3-Tier Voice View Authority & Confirmation Guards
// Enforces strict 3-tier scoping:
//   - argos_global: Full cross-thread, cross-workspace, and global view director authority.
//   - thread_local: Thread Voice Mode — full control over panels/views of the CURRENT thread
//     (embedded browser in RightDock, diffs, files, terminal, transcript, visual guide) while
//     strictly blocking switching, creating, closing, or freezing other threads or workspaces.
//   - specialist: Bound autonomous specialist agent — no global layout or dock control.

import type { ActionReceipt, TurnContext } from '../contract';
import { isSpecialistBoundAgent } from '../argosIdentity';

export type VoiceAuthorityTier = 'argos_global' | 'thread_local' | 'specialist';
export type CapabilityScope = 'thread_local' | 'argos_global';

export const DIRECTOR_RESTRICTED_ERROR_CODE = 'director_scope_restricted';
export const THREAD_SCOPE_RESTRICTED_ERROR_CODE = 'thread_scope_restricted';
export const CONFIRMATION_REQUIRED_ERROR_CODE = 'confirmation_required';

const ARGOS_DIRECTOR_SESSION_SENTINEL = '__argos_director__';

/**
 * Resolves the canonical 3-tier voice authority level for the current turn.
 */
export function resolveVoiceAuthorityTier(context?: TurnContext): VoiceAuthorityTier {
  if (!context) return 'argos_global';

  if (isSpecialistBoundAgent(context.boundAgentId)) {
    return 'specialist';
  }
  if (
    context.agentVoiceContext &&
    isSpecialistBoundAgent(context.agentVoiceContext.agentId ?? context.boundAgentId)
  ) {
    return 'specialist';
  }
  if (context.voiceAuthorityTier) {
    return context.voiceAuthorityTier;
  }
  if (context.directorAuthorized === false) {
    return 'specialist';
  }
  if (context.directorAuthorized === true || context.directorMode === true) {
    return 'argos_global';
  }
  const boundThreadId = (context.boundThreadId || '').trim();
  if (
    context.directorMode === false &&
    boundThreadId.length > 0 &&
    boundThreadId !== ARGOS_DIRECTOR_SESSION_SENTINEL
  ) {
    return 'thread_local';
  }
  return 'argos_global';
}

/**
 * Returns true when the active turn is allowed to execute an operation of `requiredScope`.
 * - `argos_global` allows both `argos_global` and `thread_local`.
 * - `thread_local` allows `thread_local` only (blocks cross-thread/global ops).
 * - `specialist` blocks all director/layout scopes.
 */
export function isCapabilityScopeAuthorized(
  requiredScope: CapabilityScope,
  context?: TurnContext
): boolean {
  const tier = resolveVoiceAuthorityTier(context);
  if (tier === 'argos_global') return true;
  if (tier === 'thread_local') return requiredScope === 'thread_local';
  return false;
}

/**
 * Returns true when the active turn has global Argos Director authority
 * (neither a Specialist Autonomous Agent nor restricted to Thread Local scope).
 */
export function isArgosDirectorAuthorized(context?: TurnContext): boolean {
  return resolveVoiceAuthorityTier(context) === 'argos_global';
}

/**
 * Returns true when the active turn may control thread-local views/panels
 * (both `argos_global` and `thread_local`, never `specialist`).
 */
export function isThreadLocalViewAuthorized(context?: TurnContext): boolean {
  return isCapabilityScopeAuthorized('thread_local', context);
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

export function buildThreadScopeRestrictedReceipt(
  actionType: string,
  actionIdx: number = 0,
  detail?: string
): ActionReceipt {
  const spoken =
    'En el modo voz de este thread solo puedo controlar vistas de este hilo (navegador, archivos, diffs o terminal). Para cambiar o gestionar otros threads, usá Argos global.';
  return {
    actionIdx,
    type: actionType,
    ok: false,
    summaryEs: `${detail ? `${detail}: ` : ''}${spoken} (${THREAD_SCOPE_RESTRICTED_ERROR_CODE})`,
    spokenSummaryEs: spoken,
    error: THREAD_SCOPE_RESTRICTED_ERROR_CODE,
    errorCode: THREAD_SCOPE_RESTRICTED_ERROR_CODE,
    data: {
      authorityTier: 'thread_local',
      requiredScope: 'argos_global',
    },
  };
}

/**
 * Returns the exact restriction receipt matching the caller's resolved tier
 * (`thread_scope_restricted` for `thread_local`, `director_scope_restricted` for `specialist`).
 */
export function buildScopeRestrictedReceipt(
  actionType: string,
  context?: TurnContext,
  actionIdx: number = 0,
  detail?: string
): ActionReceipt {
  if (resolveVoiceAuthorityTier(context) === 'thread_local') {
    return buildThreadScopeRestrictedReceipt(actionType, actionIdx, detail);
  }
  return buildDirectorRestrictedReceipt(actionType, actionIdx);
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
