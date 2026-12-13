import type {
  RemoteAgentInfo,
  RemoteApprovalDecision,
  RemoteBootstrapPayload,
  RemoteCampaignInfo,
  RemoteContextSummaryResult,
  RemoteLiveRunInfo,
  RemoteNodeUpdateResult,
  RemotePendingApprovalInfo,
  RemotePlaybookInfo,
  RemotePlaybookRunInfo,
  RemoteSubagentListResult,
  RemoteThreadDetail,
  RemoteThreadSendResult,
  RemoteThreadSummary,
  RemoteWorkspaceBranchesResult,
  RemoteWorkspaceChangeEntry,
  RemoteWorkspaceChangesResult,
  RemoteWorkspaceFileDiffResult,
  RemoteWorkspaceGitFetchResult,
  RemoteWorkspaceGitPullResult,
  RemoteWorkspaceInfo,
} from '../lib/ipc/remote';

export type RemoteThreadFilter = 'all' | 'agents' | string;

export interface UseRemoteNodeSessionInitial {
  workspaceId?: string;
  threadId?: string;
}

export interface CreateRemoteThreadInput {
  kind: 'general' | 'agent';
  workspaceId?: string;
  provider?: string;
  agentId?: string;
  model?: string;
  mode?: string;
}

export interface UseRemoteNodeSessionResult {
  bootstrap: RemoteBootstrapPayload | null;
  workspaces: RemoteWorkspaceInfo[];
  agents: RemoteAgentInfo[];
  liveRuns: RemoteLiveRunInfo[];
  pendingApprovals: RemotePendingApprovalInfo[];
  selectedWorkspaceId: string;
  threadFilter: RemoteThreadFilter;
  threads: RemoteThreadSummary[];
  selectedThreadId: string | null;
  activeThread: RemoteThreadDetail | null;
  streamingDelta: string;
  branchInfo: RemoteWorkspaceBranchesResult | null;
  changesUpstream?: { ahead: number; behind: number } | null;
  changes: RemoteWorkspaceChangeEntry[];
  selectedDiffPath: string | null;
  activeDiff: string | null;
  diffBinary: boolean;
  diffTruncated: boolean;
  diffLoading: boolean;
  contextSummary?: RemoteContextSummaryResult | null;
  subagentsSnapshot?: RemoteSubagentListResult | null;
  playbooks?: RemotePlaybookInfo[];
  playbookRuns?: RemotePlaybookRunInfo[];
  campaigns?: RemoteCampaignInfo[];
  overviewLoading?: boolean;
  nodeUpdateStatus?: RemoteNodeUpdateResult | null;
  gitActionBusy?: 'fetch' | 'pull' | 'update_status' | 'update_pull' | null;
  loading: boolean;
  threadLoading: boolean;
  loadingOlder: boolean;
  sending: boolean;
  error: string | null;
  actionError: string | null;
  refresh: () => Promise<void>;
  loadOverview?: (workspaceId?: string) => Promise<void>;
  stopSubagent?: (threadId: string, subagentId: string) => Promise<boolean>;
  runPlaybook?: (playbookId: string, workspaceId?: string) => Promise<boolean>;
  controlCampaign?: (campaignId: string, action: 'start' | 'pause' | 'resume') => Promise<boolean>;
  gitFetchWorkspace?: (workspaceId?: string) => Promise<RemoteWorkspaceGitFetchResult | null>;
  gitPullWorkspace?: (workspaceId?: string) => Promise<RemoteWorkspaceGitPullResult | null>;
  checkNodeUpdate?: (workspaceId?: string) => Promise<RemoteNodeUpdateResult | null>;
  runNodeUpdate?: (workspaceId?: string) => Promise<RemoteNodeUpdateResult | null>;
  selectWorkspace: (id: string) => Promise<void>;
  setThreadFilter: (filter: RemoteThreadFilter) => Promise<void>;
  selectThread: (threadId: string) => Promise<void>;
  loadEarlierMessages: () => Promise<RemoteThreadDetail | null>;
  createThread: (input: CreateRemoteThreadInput) => Promise<RemoteThreadDetail | null>;
  configureThread: (patch: {
    provider?: string;
    model?: string;
    mode?: string;
  }) => Promise<RemoteThreadDetail | null>;
  sendPrompt: (prompt: string) => Promise<RemoteThreadSendResult | null>;
  cancelActiveRun: () => Promise<boolean>;
  resolveApproval: (
    threadId: string,
    decision: RemoteApprovalDecision,
    approvalId?: string
  ) => Promise<RemoteThreadDetail | null>;
  loadChanges: (workspaceId?: string) => Promise<RemoteWorkspaceChangeEntry[]>;
  selectDiffFile: (path: string, untracked?: boolean) => Promise<string | null>;
  clearError: () => void;
}

export function extractErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  return fallback;
}

/**
 * Normalizes heterogeneous `workspace.changes` responses (`files`, `entries`, or bucketed
 * `staged`/`unstaged`/`untracked`) into a deduplicated list of change entries.
 */
export function normalizeWorkspaceChanges(
  result: RemoteWorkspaceChangesResult | null | undefined
): RemoteWorkspaceChangeEntry[] {
  if (!result || typeof result !== 'object') return [];

  const byPath = new Map<string, RemoteWorkspaceChangeEntry>();
  const upsert = (
    entry: RemoteWorkspaceChangeEntry,
    overrides?: Partial<RemoteWorkspaceChangeEntry>
  ) => {
    if (!entry || typeof entry.path !== 'string' || !entry.path.trim()) return;
    const prev = byPath.get(entry.path);
    const merged: RemoteWorkspaceChangeEntry = {
      ...(prev ?? {}),
      ...entry,
      ...(overrides ?? {}),
      status:
        overrides?.status ??
        entry.status ??
        prev?.status ??
        (overrides?.untracked ? 'untracked' : 'modified'),
    };
    if (merged.status === 'untracked' && merged.untracked === undefined) {
      merged.untracked = true;
    }
    byPath.set(entry.path, merged);
  };

  if (Array.isArray(result.entries)) {
    for (const entry of result.entries) upsert(entry);
  }
  if (Array.isArray(result.files)) {
    for (const entry of result.files) upsert(entry);
  }
  if (Array.isArray(result.staged)) {
    for (const entry of result.staged) upsert(entry, { staged: true });
  }
  if (Array.isArray(result.unstaged)) {
    for (const entry of result.unstaged) upsert(entry, { unstaged: true });
  }
  if (Array.isArray(result.untracked)) {
    for (const entry of result.untracked) {
      upsert(entry, {
        untracked: true,
        status: entry.status || 'untracked',
      });
    }
  }

  return Array.from(byPath.values());
}

/**
 * Extracts a displayable unified diff string from `workspace.file_diff` payloads.
 */
export function extractFileDiffText(
  result: RemoteWorkspaceFileDiffResult | null | undefined
): string {
  if (!result || typeof result !== 'object') return '';
  if (result.binary) return '';
  if (typeof result.diff === 'string') return result.diff;
  if (typeof result.patch === 'string') return result.patch;
  if (typeof result.rawPatch === 'string') return result.rawPatch;
  if (Array.isArray(result.lines) && result.lines.length > 0) {
    return result.lines
      .map((line) => {
        if (line.kind === 'added') return `+${line.text}`;
        if (line.kind === 'removed') return `-${line.text}`;
        if (line.kind === 'context') return ` ${line.text}`;
        return line.text;
      })
      .join('\n');
  }
  return '';
}

export function extractDeltaEventInfo(payload: Record<string, unknown>): {
  text: string;
  needsThreadRefresh: boolean;
} {
  let text = '';
  let needsThreadRefresh = false;

  if (typeof payload.delta === 'string') {
    text += payload.delta;
  } else if (typeof payload.text === 'string') {
    text += payload.text;
  }

  if (Array.isArray(payload.events)) {
    for (const item of payload.events) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      if ((rec.kind === 'delta' || rec.type === 'delta') && typeof rec.text === 'string') {
        text += rec.text;
      } else if (typeof rec.delta === 'string') {
        text += rec.delta;
      } else if (rec.kind === 'upsert' || rec.kind === 'remove' || rec.kind === 'finished') {
        needsThreadRefresh = true;
      }
    }
  }

  return { text, needsThreadRefresh };
}

export function buildThreadListParams(
  workspaceId: string,
  filter: RemoteThreadFilter
): { workspaceId?: string; agentId?: string; allAgents?: boolean } {
  const params: { workspaceId?: string; agentId?: string; allAgents?: boolean } = {};
  if (workspaceId && workspaceId !== 'all') {
    params.workspaceId = workspaceId;
  }
  if (filter === 'agents') {
    params.allAgents = true;
  } else if (filter && filter !== 'all') {
    params.agentId = filter;
  }
  return params;
}
