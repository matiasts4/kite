import { dispatchPanelCommand, runWithLegacyShimEvent } from './panels/panelCommands';
import { parseFileTarget } from './fileTarget';

export interface FilePreviewRequest {
  candidate: string;
  workspaceId?: string | null;
  line?: number | null;
  column?: number | null;
  preferRendered?: boolean;
  collapseTree?: boolean;
  baseRelativePath?: string | null;
  skipActionMenu?: boolean;
  isDirectory?: boolean;
  anchorPoint?: { x: number; y: number } | null;
}

export interface WorkbenchOpenFileRequest {
  path: string;
  line?: number | null;
  column?: number | null;
  preview?: boolean;
  workspaceId?: string | null;
  splitBesideThread?: boolean;
}

export interface WorkbenchOpenDiffRequest {
  path: string;
  staged?: boolean;
  workspaceId?: string | null;
  splitBesideThread?: boolean;
}

export interface WorkbenchActiveFileInfo {
  workspaceId: string | null;
  path: string | null;
}

export const OPEN_RIGHT_DOCK_FILE_EVENT = 'kite:open-right-dock-file';
export const FILE_ACTION_MENU_EVENT = 'kite:file-action-menu';
export const WORKBENCH_OPEN_FILE_EVENT = 'kite:workbench-open-file';
export const WORKBENCH_OPEN_DIFF_EVENT = 'kite:workbench-open-diff';
export const WORKBENCH_ACTIVE_FILE_EVENT = 'kite:workbench-active-file';

let pendingPreviewRequest: FilePreviewRequest | null = null;
let lastActiveWorkbenchFile: WorkbenchActiveFileInfo = { workspaceId: null, path: null };

export function normalizeWorkbenchFilePath(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '').replace(/\/+$/, '');
}

export function publishActiveWorkbenchFile(info: WorkbenchActiveFileInfo): void {
  const normalized = info.path ? normalizeWorkbenchFilePath(info.path) : '';
  const next: WorkbenchActiveFileInfo = {
    workspaceId: info.workspaceId ?? null,
    path: normalized || null,
  };
  if (
    lastActiveWorkbenchFile.workspaceId === next.workspaceId &&
    lastActiveWorkbenchFile.path === next.path
  ) {
    return;
  }
  lastActiveWorkbenchFile = next;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<WorkbenchActiveFileInfo>(WORKBENCH_ACTIVE_FILE_EVENT, { detail: next }),
    );
  }
}

export function getActiveWorkbenchFile(): WorkbenchActiveFileInfo {
  return lastActiveWorkbenchFile;
}

/**
 * Routes a file open request to the Center Workbench when a listener claims
 * `WORKBENCH_OPEN_FILE_EVENT` via `event.preventDefault()`. Falls back to
 * the legacy RightDock file preview dispatch if no workbench listener is mounted.
 * Returns `true` when claimed by the Center Workbench, `false` otherwise.
 */
export function openFileInCenterWorkbench(req: WorkbenchOpenFileRequest): boolean {
  if (typeof window === 'undefined') return false;

  const parsed = parseFileTarget(req.path);
  const detail: WorkbenchOpenFileRequest = {
    preview: true,
    ...req,
    path: parsed.path || req.path,
    line: req.line ?? parsed.line ?? null,
    column: req.column ?? parsed.column ?? null,
  };
  const event = new CustomEvent<WorkbenchOpenFileRequest>(WORKBENCH_OPEN_FILE_EVENT, {
    detail,
    cancelable: true,
  });

  const claimed = !window.dispatchEvent(event);
  if (claimed) return true;

  dispatchLegacyRightDockFileEvent({
    candidate: detail.path,
    workspaceId: detail.workspaceId ?? null,
    line: detail.line ?? null,
    column: detail.column ?? null,
    preferRendered: detail.preview,
  });
  return false;
}

/**
 * Routes a diff open request to the Center Workbench when a listener claims
 * `WORKBENCH_OPEN_DIFF_EVENT` via `event.preventDefault()`. Falls back to
 * opening the RightDock `diffs` panel if no workbench listener is mounted.
 * Returns `true` when claimed by the Center Workbench, `false` otherwise.
 */
export function openDiffInCenterWorkbench(req: WorkbenchOpenDiffRequest): boolean {
  if (typeof window === 'undefined') return false;

  const detail: WorkbenchOpenDiffRequest = {
    staged: false,
    ...req,
  };
  const event = new CustomEvent<WorkbenchOpenDiffRequest>(WORKBENCH_OPEN_DIFF_EVENT, {
    detail,
    cancelable: true,
  });

  const claimed = !window.dispatchEvent(event);
  if (claimed) return true;

  dispatchPanelCommand({
    type: 'panel.open',
    panelId: 'diffs',
    region: 'right-dock',
    source: 'workbench-nav',
    payload: detail as unknown as Record<string, unknown>,
  });
  return false;
}

function dispatchLegacyRightDockFileEvent(req: FilePreviewRequest): void {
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

/**
 * Opens and reveals a folder inside the Files panel tree instead of opening it
 * as a single-file editor tab.
 */
export function openFolderInFiles(req: FilePreviewRequest): void {
  dispatchLegacyRightDockFileEvent({
    ...req,
    isDirectory: true,
    collapseTree: false,
  });
}

export function openFileInRightDock(req: FilePreviewRequest): void {
  const parsed = parseFileTarget(req.candidate);
  const normalizedCandidate = parsed.path || req.candidate.trim();
  const isDirHint = Boolean(req.isDirectory) || /[\\/]$/.test(normalizedCandidate);
  if (typeof window !== 'undefined' && !req.skipActionMenu && normalizedCandidate) {
    const menuEvent = new CustomEvent<FilePreviewRequest>(FILE_ACTION_MENU_EVENT, {
      detail: {
        ...req,
        candidate: normalizedCandidate,
        ...(isDirHint ? { isDirectory: true } : {}),
        line: req.line ?? parsed.line,
        column: req.column ?? parsed.column,
      },
      cancelable: true,
    });
    if (!window.dispatchEvent(menuEvent)) {
      return;
    }
  }

  if (isDirHint) {
    openFolderInFiles({
      ...req,
      candidate: normalizedCandidate,
      isDirectory: true,
      collapseTree: false,
    });
    return;
  }

  if (typeof window !== 'undefined') {
    const detail: WorkbenchOpenFileRequest = {
      path: normalizedCandidate,
      line: req.line ?? parsed.line ?? null,
      column: req.column ?? parsed.column ?? null,
      preview: req.preferRendered ?? true,
      workspaceId: req.workspaceId ?? null,
      splitBesideThread: true,
    };
    const event = new CustomEvent<WorkbenchOpenFileRequest>(WORKBENCH_OPEN_FILE_EVENT, {
      detail,
      cancelable: true,
    });
    const claimed = !window.dispatchEvent(event);
    if (claimed) return;
  }

  dispatchLegacyRightDockFileEvent(req);
}

export function consumePendingFilePreview(): FilePreviewRequest | null {
  const req = pendingPreviewRequest;
  pendingPreviewRequest = null;
  return req;
}

export function peekPendingFilePreview(): FilePreviewRequest | null {
  return pendingPreviewRequest;
}
