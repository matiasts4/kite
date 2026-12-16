import { callRemoteNodeRpc } from './remote';

export interface RemoteTerminalSummary {
  sessionId: string;
  workspaceId?: string | null;
  cwd?: string | null;
  cols: number;
  rows: number;
  controllerDeviceId?: string | null;
  rootPid?: number | null;
  createdAtMs?: number;
}

export interface RemoteTerminalListResult {
  ok: boolean;
  terminals: RemoteTerminalSummary[];
}

export interface RemoteTerminalAttachResult {
  ok: boolean;
  sessionId: string;
  cwd?: string | null;
  cols: number;
  rows: number;
  replay: string;
  snapshotLines: string[];
  controllerDeviceId?: string | null;
}

/**
 * Lists active PTY sessions on a connected remote node (`terminal.list`).
 */
export async function remoteTerminalList(
  nodeId: string
): Promise<RemoteTerminalListResult> {
  const trimmedNodeId = nodeId.trim();
  if (!trimmedNodeId) {
    throw new Error('remoteTerminalList requires a non-empty nodeId.');
  }
  return callRemoteNodeRpc<RemoteTerminalListResult>(trimmedNodeId, 'terminal.list', {});
}

/**
 * Attaches to an existing remote PTY session and retrieves replay/snapshot (`terminal.attach`).
 */
export async function remoteTerminalAttach(
  nodeId: string,
  terminalId: string,
  opts: { force?: boolean } = {}
): Promise<RemoteTerminalAttachResult> {
  const trimmedNodeId = nodeId.trim();
  const trimmedTerminalId = terminalId.trim();
  if (!trimmedNodeId || !trimmedTerminalId) {
    throw new Error('remoteTerminalAttach requires non-empty nodeId and terminalId.');
  }
  return callRemoteNodeRpc<RemoteTerminalAttachResult>(trimmedNodeId, 'terminal.attach', {
    sessionId: trimmedTerminalId,
    terminalId: trimmedTerminalId,
    ...(typeof opts.force === 'boolean' ? { force: opts.force } : {}),
  });
}
