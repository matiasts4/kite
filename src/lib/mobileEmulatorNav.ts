import { dispatchPanelCommand } from './panels/panelCommands';

export interface MobileEmulatorRevealRequest {
  deviceSerial?: string | null;
}

let pendingMobileReveal: MobileEmulatorRevealRequest | null = null;

/**
 * Opens Kite's native Mobile Emulator panel in RightDock, buffering the request
 * when RightDock is lazy-mounted on its first open so the Mobile tab activates
 * immediately on mount.
 */
export function openMobileEmulatorInRightDock(req: MobileEmulatorRevealRequest = {}): void {
  pendingMobileReveal = { ...req };
  dispatchPanelCommand({
    type: 'panel.open',
    panelId: 'mobile',
    region: 'right-dock',
    source: 'mobile-nav',
    payload: pendingMobileReveal as Record<string, unknown>,
  });
}

export function consumePendingMobileEmulatorReveal(): MobileEmulatorRevealRequest | null {
  const req = pendingMobileReveal;
  pendingMobileReveal = null;
  return req;
}
