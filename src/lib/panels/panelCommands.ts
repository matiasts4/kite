import { builtInPanelRegistry } from './builtInPanels';
import {
  VALID_PANEL_REGIONS,
  type PanelDefinition,
  type PanelRegion,
  type PanelRegistry,
} from './panelRegistry';

export const PANEL_COMMAND_EVENT = 'kite:panel-command';

export type PanelCommandType =
  | 'panel.open'
  | 'panel.close'
  | 'panel.focus'
  | 'panel.toggle'
  | 'dock.toggle';

export interface PanelCommandBase {
  region?: PanelRegion;
  source?: string;
}

export interface PanelOpenCommand extends PanelCommandBase {
  type: 'panel.open';
  panelId: string;
  tabId?: string;
  payload?: Record<string, unknown>;
}

export interface PanelCloseCommand extends PanelCommandBase {
  type: 'panel.close';
  panelId: string;
  tabId?: string;
}

export interface PanelFocusCommand extends PanelCommandBase {
  type: 'panel.focus';
  panelId: string;
  tabId?: string;
  payload?: Record<string, unknown>;
}

export interface PanelToggleCommand extends PanelCommandBase {
  type: 'panel.toggle';
  panelId: string;
  tabId?: string;
  payload?: Record<string, unknown>;
}

export interface DockToggleCommand extends PanelCommandBase {
  type: 'dock.toggle';
  visible?: boolean;
}

export type PanelCommand =
  | PanelOpenCommand
  | PanelCloseCommand
  | PanelFocusCommand
  | PanelToggleCommand
  | DockToggleCommand;

export type ResolvedPanelCommand =
  | (Omit<PanelOpenCommand, 'region'> & { region: PanelRegion; definition: PanelDefinition })
  | (Omit<PanelCloseCommand, 'region'> & { region: PanelRegion; definition: PanelDefinition })
  | (Omit<PanelFocusCommand, 'region'> & { region: PanelRegion; definition: PanelDefinition })
  | (Omit<PanelToggleCommand, 'region'> & { region: PanelRegion; definition: PanelDefinition })
  | (Omit<DockToggleCommand, 'region'> & { region: PanelRegion });

export type PanelCommandRejectionReason =
  | 'unknown-panel'
  | 'region-not-allowed'
  | 'panel-pinned'
  | 'invalid-region';

export type PanelCommandValidationResult =
  | {
      ok: true;
      panelId?: string;
      region: PanelRegion;
      command: ResolvedPanelCommand;
    }
  | {
      ok: false;
      reason: PanelCommandRejectionReason;
    };

export type PanelCommandDispatchResult =
  | {
      ok: true;
      command: ResolvedPanelCommand;
    }
  | {
      ok: false;
      reason: PanelCommandRejectionReason;
      command: PanelCommand;
    };

const VALID_REGIONS = new Set<PanelRegion>(VALID_PANEL_REGIONS);

let activeLegacyShimEvent: string | null = null;

/**
 * Marks a synchronous legacy CustomEvent dispatch as already bridged from a `*Nav.ts`
 * shim so subscribers listening to both `PANEL_COMMAND_EVENT` and the legacy event
 * do not execute the same action twice.
 */
export function runWithLegacyShimEvent(eventName: string, fn: () => void): void {
  const prev = activeLegacyShimEvent;
  activeLegacyShimEvent = eventName;
  try {
    fn();
  } finally {
    activeLegacyShimEvent = prev;
  }
}

export function isLegacyShimEventActive(eventName: string): boolean {
  return activeLegacyShimEvent === eventName;
}

export function validatePanelCommand(
  command: PanelCommand,
  registry: PanelRegistry = builtInPanelRegistry
): PanelCommandValidationResult {
  if (command.region !== undefined && !VALID_REGIONS.has(command.region)) {
    return { ok: false, reason: 'invalid-region' };
  }

  if (command.type === 'dock.toggle') {
    const region = command.region ?? 'right-dock';
    return {
      ok: true,
      region,
      command: {
        ...command,
        region,
      },
    };
  }

  const definition = registry.resolveCommandTarget(command.panelId);
  if (!definition) {
    return { ok: false, reason: 'unknown-panel' };
  }

  const region = command.region ?? definition.defaultRegion;
  if (!definition.allowedRegions.includes(region)) {
    return { ok: false, reason: 'region-not-allowed' };
  }

  const isPinnedInRegion = Boolean(definition.pinned) && region === definition.defaultRegion;
  const isNonClosableInRegion =
    definition.closable === false && region === definition.defaultRegion;
  if (command.type === 'panel.close' && (isPinnedInRegion || isNonClosableInRegion)) {
    return { ok: false, reason: 'panel-pinned' };
  }

  const resolvedCommand: ResolvedPanelCommand = {
    ...command,
    panelId: definition.id,
    region,
    definition,
  };

  return {
    ok: true,
    panelId: definition.id,
    region,
    command: resolvedCommand,
  };
}

export function dispatchPanelCommand(
  command: PanelCommand,
  options?: { registry?: PanelRegistry }
): PanelCommandDispatchResult {
  const registry = options?.registry ?? builtInPanelRegistry;
  const validation = validatePanelCommand(command, registry);
  if (!validation.ok) {
    return {
      ok: false,
      reason: validation.reason,
      command,
    };
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<ResolvedPanelCommand>(PANEL_COMMAND_EVENT, {
        detail: validation.command,
      })
    );
  }

  return {
    ok: true,
    command: validation.command,
  };
}

export function subscribePanelCommands(
  handler: (command: ResolvedPanelCommand) => void
): () => void {
  if (typeof window === 'undefined') {
    return () => undefined;
  }

  const listener = (event: Event) => {
    const custom = event as CustomEvent<ResolvedPanelCommand | undefined>;
    if (custom.detail) {
      handler(custom.detail);
    }
  };

  window.addEventListener(PANEL_COMMAND_EVENT, listener);
  return () => {
    window.removeEventListener(PANEL_COMMAND_EVENT, listener);
  };
}

export interface RegionPanelCommandOptions {
  tabId?: string;
  source?: string;
  payload?: Record<string, unknown>;
  registry?: PanelRegistry;
}

export function openPanelInRegion(
  panelId: string,
  region: PanelRegion,
  options?: RegionPanelCommandOptions
): PanelCommandDispatchResult {
  return dispatchPanelCommand(
    {
      type: 'panel.open',
      panelId,
      region,
      tabId: options?.tabId,
      source: options?.source,
      payload: options?.payload,
    },
    { registry: options?.registry }
  );
}

export function closePanelInRegion(
  panelId: string,
  region: PanelRegion,
  options?: Pick<RegionPanelCommandOptions, 'tabId' | 'source' | 'registry'>
): PanelCommandDispatchResult {
  return dispatchPanelCommand(
    {
      type: 'panel.close',
      panelId,
      region,
      tabId: options?.tabId,
      source: options?.source,
    },
    { registry: options?.registry }
  );
}

export function togglePanelInRegion(
  panelId: string,
  region: PanelRegion,
  options?: RegionPanelCommandOptions
): PanelCommandDispatchResult {
  return dispatchPanelCommand(
    {
      type: 'panel.toggle',
      panelId,
      region,
      tabId: options?.tabId,
      source: options?.source,
      payload: options?.payload,
    },
    { registry: options?.registry }
  );
}

export function toggleRegionDock(
  region: Extract<PanelRegion, 'right-dock' | 'bottom-drawer'>,
  options?: { visible?: boolean; source?: string; registry?: PanelRegistry }
): PanelCommandDispatchResult {
  return dispatchPanelCommand(
    {
      type: 'dock.toggle',
      region,
      visible: options?.visible,
      source: options?.source,
    },
    { registry: options?.registry }
  );
}

/**
 * Maps an operator UI Bus `navigate-view` request into a RightDock panel command when applicable.
 * Returns null for top-level views (e.g. `threads`, `agents`, `routines`, `settings`).
 */
export function panelCommandFromUiRequest(
  kind: string,
  payload: Record<string, unknown> = {}
): PanelOpenCommand | null {
  if (kind !== 'navigate-view') return null;
  const view = typeof payload.view === 'string' ? payload.view : '';

  if (view === 'diffs' || view === 'tasks') {
    return {
      type: 'panel.open',
      panelId: view,
      region: 'right-dock',
      source: 'ui-bus',
      payload,
    };
  }

  if (view === 'code' && typeof payload.filePath === 'string' && payload.filePath.trim().length > 0) {
    return {
      type: 'panel.open',
      panelId: 'files',
      region: 'right-dock',
      source: 'ui-bus',
      payload,
    };
  }

  return null;
}

/**
 * Projects a panel command into an operator UI Bus `navigate-view` descriptor when a seam exists.
 */
export function uiNavigateFromPanelCommand(
  command: PanelCommand
): { view: 'code' | 'diffs' | 'tasks' } | null {
  if (command.type === 'dock.toggle') return null;
  if (command.panelId === 'diffs') return { view: 'diffs' };
  if (command.panelId === 'tasks') return { view: 'tasks' };
  if (command.panelId === 'files') return { view: 'code' };
  return null;
}
