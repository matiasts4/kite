// Kite Code — Execute Open Browser Action
// Defaults to Kite's embedded RightDock BrowserView (`control-dock` / `openBrowserInRightDock`),
// falling back to external browser only when `external: true`. Optionally coordinates live QA subagent.

import { openBrowserInRightDock } from '../../../terminalLinkNav';
import { appOperatorController } from '../../appOperatorController';
import {
  buildDirectorRestrictedReceipt,
  isArgosDirectorAuthorized,
} from '../../capabilities/authority';
import { publishStageSnapshot } from '../../context/stageSnapshot';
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
  if (!isArgosDirectorAuthorized(context)) {
    return buildDirectorRestrictedReceipt('open_browser', actionIdx);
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

  if (typeof window !== 'undefined') {
    const ack = await sendUiRequest(
      'control-dock',
      {
        operation: 'open',
        panel: 'browser',
        region: 'right-dock',
        url: normalizedUrl,
        ...(context?.boundThreadId ? { threadId: context.boundThreadId } : {}),
      },
      { timeoutMs: hasMountedBus ? 2500 : 120 }
    );
    openedEmbedded = ack.ok;
    ackReason = ack.reason;

    if (!openedEmbedded && (ack.reason || '').includes('sin-receptor')) {
      openBrowserInRightDock({
        url: normalizedUrl,
        workspaceId: context?.workspaceId ?? null,
        threadId: context?.boundThreadId ?? null,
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

  publishStageSnapshot({
    rightDockVisible: true,
    rightDockActiveTab: 'browser',
    browserUrl: normalizedUrl,
  });
  voiceSessionStore.setLastDirectorAction({
    label: 'Browser embebido',
    kind: 'open_browser',
    ok: true,
  });

  let qaReceipt: ActionReceipt | undefined;
  const qaTask = args.qaTask?.trim();
  if (qaTask) {
    qaReceipt = await executeSpawnSubagentAction(
      {
        role: 'browser',
        via: 'thread',
        mode: 'execute',
        oddMode: false,
        task: `URL objetivo: ${normalizedUrl}\n\n${qaTask}`,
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
      ...(qaReceipt ? { qaSubagent: qaReceipt.data } : {}),
    },
    ...(qaReceipt && !qaReceipt.ok ? { error: qaReceipt.error } : {}),
  };
}
