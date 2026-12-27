export interface OpenRightDockSubagentDetail {
  threadId: string;
  subagentId?: string | null;
  childThreadId?: string | null;
  swarmId?: string | null;
  mode?: 'subagent' | 'swarm';
  workspaceId?: string | null;
  role?: string | null;
  splitBesideThread?: boolean;
}

export const OPEN_RIGHT_DOCK_SUBAGENT_EVENT = 'kite:open-right-dock-subagent';
export const OPEN_SUBAGENT_SHEET_EVENT = 'kite:open-subagent-sheet';
export const WORKBENCH_OPEN_SUBAGENT_EVENT = 'kite:workbench-open-subagent';
export const SUBAGENT_INSPECTION_CHANGE_EVENT = 'kite:subagent-inspection-changed';

let pendingSubagentRequest: OpenRightDockSubagentDetail | null = null;
let activeInspectionTarget: OpenRightDockSubagentDetail | null = null;
let activeSwarmCardItemId: string | null = null;

export function setActiveSwarmCardItemId(itemId: string | null) {
  activeSwarmCardItemId = itemId;
}

export function getActiveSwarmCardItemId(): string | null {
  return activeSwarmCardItemId;
}

export function setActiveSubagentInspection(next: OpenRightDockSubagentDetail | null) {
  const prevSwarmId = activeInspectionTarget?.swarmId ?? null;
  activeInspectionTarget = next ? { ...next } : null;
  if (
    !next ||
    next.mode !== 'swarm' ||
    (prevSwarmId && next.swarmId && prevSwarmId !== next.swarmId)
  ) {
    activeSwarmCardItemId = null;
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<OpenRightDockSubagentDetail | null>(SUBAGENT_INSPECTION_CHANGE_EVENT, {
        detail: activeInspectionTarget,
      })
    );
  }
}

export function getActiveSubagentInspection(): OpenRightDockSubagentDetail | null {
  return activeInspectionTarget;
}

export function openSubagentInRightDock(req: OpenRightDockSubagentDetail) {
  pendingSubagentRequest = { ...req };
  setActiveSubagentInspection(pendingSubagentRequest);
  window.dispatchEvent(
    new CustomEvent<OpenRightDockSubagentDetail>(OPEN_RIGHT_DOCK_SUBAGENT_EVENT, {
      detail: pendingSubagentRequest,
    })
  );
}

/**
 * Opens a subagent inside the Center Workbench companion split beside the main
 * thread when claimed via `WORKBENCH_OPEN_SUBAGENT_EVENT`, falling back to
 * `openSubagentInRightDock` when no workbench listener is mounted or when
 * inspecting a Swarm board (which lives natively in the RightDock sidebar).
 */
export function openSubagentInWorkbench(req: OpenRightDockSubagentDetail): boolean {
  if (typeof window === 'undefined') return false;
  if (req.mode === 'swarm') {
    openSubagentInRightDock(req);
    return false;
  }
  const detail: OpenRightDockSubagentDetail = {
    splitBesideThread: true,
    ...req,
  };
  const event = new CustomEvent<OpenRightDockSubagentDetail>(WORKBENCH_OPEN_SUBAGENT_EVENT, {
    detail,
    cancelable: true,
  });
  const claimed = !window.dispatchEvent(event);
  if (claimed) {
    setActiveSubagentInspection(detail);
    return true;
  }
  openSubagentInRightDock(detail);
  return false;
}

/**
 * Legacy helper routed to the Center Workbench companion split first,
 * falling back to `openSubagentInRightDock` when unclaimed.
 */
export function openSubagentSheet(req: OpenRightDockSubagentDetail): boolean {
  return openSubagentInWorkbench(req);
}

export function consumePendingSubagentRequest(): OpenRightDockSubagentDetail | null {
  const req = pendingSubagentRequest;
  pendingSubagentRequest = null;
  return req;
}

export function peekPendingSubagentRequest(): OpenRightDockSubagentDetail | null {
  return pendingSubagentRequest;
}

import { formatModelDisplayName } from './modelDisplayName';

export function formatShortModelLabel(
  model?: string | null,
  provider?: string | null
): string | null {
  const m = (model ?? '').trim();
  const p = (provider ?? '').trim();
  const formattedModel = m ? formatModelDisplayName(m) : '';
  if (formattedModel && p && !m.toLowerCase().includes(p.toLowerCase())) {
    return `${p} · ${formattedModel}`;
  }
  return formattedModel || p || null;
}

export function formatCompactModelLabel(
  model?: string | null,
  provider?: string | null
): string | null {
  const m = (model ?? '').trim();
  const lower = m.toLowerCase();
  const claudeMatch = lower.match(/claude-(opus|sonnet|haiku)-(\d+)[-.](\d+)/);
  if (claudeMatch) {
    const family = claudeMatch[1].charAt(0).toUpperCase() + claudeMatch[1].slice(1);
    return `${family} ${claudeMatch[2]}.${claudeMatch[3]}`;
  }
  const geminiMatch = lower.match(/^gemini-(\d+(?:\.\d+)?)-([a-z-]+)$/);
  if (geminiMatch) {
    const tier = geminiMatch[2]
      .split('-')
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ');
    return `Gemini ${geminiMatch[1]} ${tier}`;
  }
  if (m) {
    return formatModelDisplayName(m);
  }
  return formatShortModelLabel(model, provider);
}
