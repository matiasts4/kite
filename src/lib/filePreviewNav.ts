import { dispatchPanelCommand, runWithLegacyShimEvent } from './panels/panelCommands';

export interface FilePreviewRequest {
  candidate: string;
  workspaceId?: string | null;
  line?: number | null;
  column?: number | null;
  preferRendered?: boolean;
  collapseTree?: boolean;
  baseRelativePath?: string | null;
}

export const OPEN_RIGHT_DOCK_FILE_EVENT = 'kite:open-right-dock-file';

let pendingPreviewRequest: FilePreviewRequest | null = null;

export function openFileInRightDock(req: FilePreviewRequest) {
  // Save pending request in case RightDock or FilesView is not yet mounted
  pendingPreviewRequest = {
    collapseTree: true,
    preferRendered: true,
    ...req,
  };

  dispatchPanelCommand({
    type: 'panel.open',
    panelId: 'files',
    region: 'right-dock',
    source: 'legacy-nav',
    payload: pendingPreviewRequest as unknown as Record<string, unknown>,
  });

  if (typeof window === 'undefined') return;
  runWithLegacyShimEvent(OPEN_RIGHT_DOCK_FILE_EVENT, () => {
    window.dispatchEvent(
      new CustomEvent<FilePreviewRequest>(OPEN_RIGHT_DOCK_FILE_EVENT, {
        detail: pendingPreviewRequest ?? undefined,
      })
    );
  });
}

export function consumePendingFilePreview(): FilePreviewRequest | null {
  const req = pendingPreviewRequest;
  pendingPreviewRequest = null;
  return req;
}

export function peekPendingFilePreview(): FilePreviewRequest | null {
  return pendingPreviewRequest;
}
