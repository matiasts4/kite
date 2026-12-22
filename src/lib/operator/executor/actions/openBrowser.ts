// Kite Code — Execute Open Browser Action
// Defaults to Kite's embedded RightDock BrowserView (`control-dock` / `openBrowserInRightDock`),
// falling back to external browser only when `external: true`. Optionally coordinates live QA subagent
// and atomic voice takeover/resume controls.

import { BROWSER_VOICE_CONTROL_EVENT } from '../../../../components/views/browser/useBrowserStageSync';
import {
  isTauriEnvironment,
  resumeBrowserSurface,
  takeoverBrowserSurface,
} from '../../../ipc';
import { openBrowserInRightDock } from '../../../terminalLinkNav';
import { appOperatorController } from '../../appOperatorController';
import {
  buildScopeRestrictedReceipt,
  isThreadLocalViewAuthorized,
} from '../../capabilities/authority';
import {
  getLiveStageSnapshot,
  publishStageSnapshot,
} from '../../context/stageSnapshot';
import type { ActionReceipt, TurnContext } from '../../contract';
import { voiceSessionStore } from '../../voice/voiceSessionStore';
import { sendUiRequest } from '../ui-bus';
import { normalizeBrowserUrl } from './directorControls';
import { executeSpawnSubagentAction } from './spawnSubagent';

export async function executeOpenBrowserAction(
  args: { url: string; external?: boolean; qaTask?: string },
  actionIdx: number = 0,
  context?: TurnContext
): Promise<ActionReceipt> {
  if (!isThreadLocalViewAuthorized(context)) {
    return buildScopeRestrictedReceipt('open_browser', context, actionIdx);
  }

  const normalizedUrl = normalizeBrowserUrl(args.url || 'https://google.com');

  if (args.external) {
    const res = await appOperatorController.openBrowser(normalizedUrl);
    return {
      actionIdx,
      type: 'open_browser',
      ok: res.success,
      summaryEs: res.success
        ? `Abrí ${normalizedUrl} en el navegador externo.`
        : `No pude abrir el navegador externo: ${res.message}`,
      spokenSummaryEs: res.success
        ? 'Abrí esa página en el navegador externo.'
        : `No pude abrir el navegador externo: ${res.message}`,
      data: { url: normalizedUrl, external: true },
      error: res.success ? undefined : res.message,
    };
  }

  const hasMountedBus =
    typeof window !== 'undefined' &&
    Boolean((window as unknown as { __kiteAppUiBusMounted?: boolean }).__kiteAppUiBusMounted);

  let openedEmbedded = false;
  let ackReason: string | undefined;
  let ackSurfaceId: string | undefined;

  if (typeof window !== 'undefined') {
    const ack = await sendUiRequest(
      'control-dock',
      {
        operation: 'open',
        panel: 'browser',
        region: 'right-dock',
        placement: 'right-dock',
        focusOnNavigation: false,
        url: normalizedUrl,
        ...(context?.boundThreadId ? { threadId: context.boundThreadId } : {}),
      },
      { timeoutMs: hasMountedBus ? 2500 : 120 }
    );
    openedEmbedded = ack.ok;
    ackReason = ack.reason;
    ackSurfaceId = (ack.data as { surfaceId?: string } | undefined)?.surfaceId;

    if (!openedEmbedded && (ack.reason || '').includes('sin-receptor')) {
      openBrowserInRightDock({
        url: normalizedUrl,
        workspaceId: context?.workspaceId ?? null,
        threadId: context?.boundThreadId ?? null,
        placement: 'right-dock',
        focusOnNavigation: false,
      });
      openedEmbedded = true;
    }
  } else {
    const extFallback = await appOperatorController.openBrowser(normalizedUrl);
    openedEmbedded = extFallback.success;
    if (!extFallback.success) ackReason = extFallback.message;
  }

  if (!openedEmbedded) {
    const msg = `No pude abrir el navegador embebido: ${ackReason || 'sin respuesta de UI'}.`;
    return {
      actionIdx,
      type: 'open_browser',
      ok: false,
      summaryEs: msg,
      spokenSummaryEs: msg,
      error: ackReason || 'open_browser_failed',
      data: { url: normalizedUrl },
    };
  }

  const surfaceId =
    ackSurfaceId ||
    getLiveStageSnapshot().browserSurfaceId ||
    context?.stage?.browserSurfaceId ||
    undefined;

  publishStageSnapshot({
    rightDockVisible: true,
    rightDockActiveTab: 'browser',
    browserUrl: normalizedUrl,
    ...(surfaceId ? { browserSurfaceId: surfaceId } : {}),
  });
  voiceSessionStore.setLastDirectorAction({
    label: 'Browser embebido',
    kind: 'open_browser',
    ok: true,
  });

  let qaReceipt: ActionReceipt | undefined;
  const qaTask = args.qaTask?.trim();
  if (qaTask) {
    const bindingLines = [
      `URL objetivo: ${normalizedUrl}`,
      ...(surfaceId ? [`Target surfaceId: ${surfaceId}`] : []),
      ...(context?.boundThreadId ? [`Bound threadId: ${context.boundThreadId}`] : []),
      'Reutilizá esa superficie visible en el RightDock sin abrir pestañas duplicadas y respetá inmediatamente el takeover del usuario si se solicita.',
    ];
    qaReceipt = await executeSpawnSubagentAction(
      {
        role: 'browser',
        via: 'thread',
        mode: 'execute',
        oddMode: false,
        task: `${bindingLines.join('\n')}\n\n${qaTask}`,
      },
      actionIdx + 1,
      context
    );
  }

  const spoken = qaReceipt
    ? qaReceipt.ok
      ? `Desplegué el navegador en ${normalizedUrl} y lancé el subagente de browser para testearlo en vivo.`
      : `Abrí el navegador en ${normalizedUrl}, pero no pude lanzar el testeo: ${qaReceipt.summaryEs}`
    : `Abrí el navegador integrado en ${normalizedUrl}.`;

  return {
    actionIdx,
    type: 'open_browser',
    ok: qaReceipt ? qaReceipt.ok : true,
    summaryEs: spoken,
    spokenSummaryEs: spoken,
    data: {
      url: normalizedUrl,
      embedded: true,
      placement: 'right-dock',
      ...(surfaceId ? { surfaceId } : {}),
      ...(qaReceipt ? { qaSubagent: qaReceipt.data } : {}),
    },
    ...(qaReceipt && !qaReceipt.ok ? { error: qaReceipt.error } : {}),
  };
}

export async function executeBrowserControlModeAction(
  action: 'takeover' | 'resume',
  surfaceId?: string,
  actionIdx: number = 0,
  context?: TurnContext
): Promise<ActionReceipt> {
  const actionType = action === 'takeover' ? 'browser_takeover' : 'browser_resume';
  if (!isThreadLocalViewAuthorized(context)) {
    return buildScopeRestrictedReceipt(actionType, context, actionIdx);
  }

  const targetSurfaceId =
    surfaceId?.trim() ||
    getLiveStageSnapshot().browserSurfaceId ||
    context?.stage?.browserSurfaceId ||
    undefined;

  if (!targetSurfaceId) {
    const msg = 'No hay una superficie de navegador activa para cambiar el modo de control.';
    return {
      actionIdx,
      type: actionType,
      ok: false,
      summaryEs: msg,
      spokenSummaryEs: msg,
      error: 'missing_browser_surface',
    };
  }

  try {
    if (isTauriEnvironment()) {
      if (action === 'takeover') {
        await takeoverBrowserSurface(targetSurfaceId);
      } else {
        await resumeBrowserSurface(targetSurfaceId, context?.boundThreadId ?? null);
      }
    } else if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent(BROWSER_VOICE_CONTROL_EVENT, {
          detail: { action, surfaceId: targetSurfaceId },
        })
      );
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const msg =
      action === 'takeover'
        ? `No pude pausar al agente en el navegador: ${reason}`
        : `No pude devolver el control al agente: ${reason}`;
    return {
      actionIdx,
      type: actionType,
      ok: false,
      summaryEs: msg,
      spokenSummaryEs: msg,
      error: reason,
      data: { surfaceId: targetSurfaceId, action, placement: 'right-dock' },
    };
  }

  publishStageSnapshot(
    action === 'takeover'
      ? {
          browserSurfaceId: targetSurfaceId,
          browserAgentControlled: false,
          browserTakeoverRequested: true,
        }
      : {
          browserSurfaceId: targetSurfaceId,
          browserAgentControlled: true,
          browserTakeoverRequested: false,
        }
  );

  const spoken =
    action === 'takeover'
      ? 'Pausé el control del agente en el navegador. Ya podés tomar el control.'
      : 'Devolví el control del navegador al agente.';

  return {
    actionIdx,
    type: actionType,
    ok: true,
    summaryEs: spoken,
    spokenSummaryEs: spoken,
    data: {
      surfaceId: targetSurfaceId,
      action,
      placement: 'right-dock',
    },
  };
}
