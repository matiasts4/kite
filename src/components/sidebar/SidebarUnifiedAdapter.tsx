import React, { useEffect, useMemo, useState } from 'react';
import type { AgentProfile, Workspace } from '../../types';
import { useRemoteNodes } from '../../hooks/useRemoteNodes';
import type { RemoteNodeInfo, RemoteThreadSummary, RemoteWorkspaceInfo } from '../../lib/ipc/remote';
import { useAllRemoteThreads } from '../../lib/remote/remoteNodeStore';
import type { RemoteNodeCacheEntry } from '../../lib/remote/remoteNodeStorePatchers';
import { openRemoteThread, openRemoteWorkspace } from '../../lib/remoteNodeNav';
import {
  UnifiedSessionHierarchy,
  type UnifiedAgentItem, type UnifiedHostNode, type UnifiedProjectNode,
  type UnifiedSessionItem, type UnifiedSessionKind, type UnifiedSessionStatus, type UnifiedWorktreeNode,
} from './UnifiedSessionHierarchy';
import { effectiveSidebarThreadStatus, engineDisplayNames, type AgentRailActivity, type ChatThreadSummary, type WorkspaceSessionTab } from './types';

export const UNIFIED_SIDEBAR_STORAGE_KEY = 'kite:sidebar-unified-mode';
export const TOGGLE_UNIFIED_SIDEBAR_EVENT = 'kite:toggle-unified-sidebar';
export const WORKBENCH_OPEN_TERMINAL_EVENT = 'kite:workbench:open-terminal';
export type UnifiedSidebarMode = 'default' | 'unified';

export function readUnifiedSidebarPreference(): UnifiedSidebarMode {
  if (typeof window === 'undefined') return 'default';
  try { return window.localStorage.getItem(UNIFIED_SIDEBAR_STORAGE_KEY) === 'unified' ? 'unified' : 'default'; }
  catch { return 'default'; }
}

export function useUnifiedSidebarPreference(): boolean {
  const [mode, setMode] = useState<UnifiedSidebarMode>(readUnifiedSidebarPreference);
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onToggle = (event: Event) => {
      const requested = (event as CustomEvent<{ mode?: UnifiedSidebarMode } | undefined>).detail?.mode;
      setMode((prev) => {
        const next: UnifiedSidebarMode = requested === 'unified' || requested === 'default' ? requested : prev === 'unified' ? 'default' : 'unified';
        try { window.localStorage.setItem(UNIFIED_SIDEBAR_STORAGE_KEY, next); } catch { /* ignore storage errors */ }
        return next;
      });
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === UNIFIED_SIDEBAR_STORAGE_KEY) setMode(event.newValue === 'unified' ? 'unified' : 'default');
    };
    window.addEventListener(TOGGLE_UNIFIED_SIDEBAR_EVENT, onToggle);
    window.addEventListener('storage', onStorage);
    return () => { window.removeEventListener(TOGGLE_UNIFIED_SIDEBAR_EVENT, onToggle); window.removeEventListener('storage', onStorage); };
  }, []);
  return mode === 'unified';
}

export interface BuildUnifiedSidebarHierarchyInput {
  workspaces: Workspace[];
  threads?: ChatThreadSummary[];
  workspaceSessions?: Record<string, WorkspaceSessionTab[]>;
  workspaceGitSummaries?: Record<string, { branch: string | null; changedCount: number }>;
  remoteNodes?: RemoteNodeInfo[];
  remoteEntries?: Array<{ node: RemoteNodeInfo; entry: RemoteNodeCacheEntry }>;
  agents: AgentProfile[];
  mergedAgentActivity?: Record<string, AgentRailActivity>;
  selectedAgentId?: string | null;
}

export interface BuildUnifiedSidebarHierarchyResult {
  hosts: UnifiedHostNode[];
  agents: UnifiedAgentItem[];
}

function mapThreadStatus(t: ChatThreadSummary): UnifiedSessionStatus {
  const status = effectiveSidebarThreadStatus(t);
  if (t.pendingApproval || t.pendingUserInput || status === 'waiting' || (t.waitingSubagentCount ?? 0) > 0) return 'needs-input';
  if (status === 'running' || (t.liveSubagentCount ?? 0) > 0) return 'running';
  return status === 'error' ? 'error' : t.isSettled ? 'done' : 'idle';
}

function mapTabStatus(s?: WorkspaceSessionTab['status']): UnifiedSessionStatus {
  if (s === 'running' || s === 'working') return 'running';
  if (s === 'waiting' || s === 'needsInput') return 'needs-input';
  return s === 'error' || s === 'failed' ? 'error' : s === 'done' ? 'done' : 'idle';
}

function mapAgentStatus(act?: AgentRailActivity): UnifiedSessionStatus {
  if (act?.needsYou || (act?.needsYouCount ?? 0) > 0 || (act?.sensitiveApprovalCount ?? 0) > 0) return 'needs-input';
  return (act?.runningCount ?? 0) > 0 ? 'running' : act?.usageLimited ? 'error' : 'idle';
}

function formatAgentRole(agent: AgentProfile, act?: AgentRailActivity): string {
  const needs = Math.max(act?.needsYouCount ?? 0, act?.sensitiveApprovalCount ?? 0);
  if (act?.needsYou || needs > 0) return needs > 0 ? `${needs} needs input` : 'Needs input';
  if ((act?.runningCount ?? 0) > 0) return `${act?.runningCount} running`;
  if ((act?.unreadCount ?? 0) > 0) return `${act?.unreadCount} unread`;
  return engineDisplayNames[agent.engine] ?? agent.engine;
}

const extractWorktreeLabel = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() ?? p;
const sortByRecency = (list: UnifiedSessionItem[]) =>
  list.slice().sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0) || a.id.localeCompare(b.id));
const encodeScopedId = (prefix: string, scope: string, id: string) => `${prefix}:${scope}:${id}`;
const decodeScopedId = (prefix: string, scope: string, value: string) => {
  const head = `${prefix}:${scope}:`;
  return value.startsWith(head) ? value.slice(head.length) : value;
};

function buildRemoteProjects(
  nodeId: string, workspaces: RemoteWorkspaceInfo[], threads: RemoteThreadSummary[], entry?: RemoteNodeCacheEntry,
): UnifiedProjectNode[] {
  const liveIds = new Set((entry?.liveRuns ?? []).filter((r) => r?.threadId && (r.status === undefined || r.status === 'running')).map((r) => r.threadId!));
  const approvalIds = new Set((entry?.pendingApprovals ?? []).filter((p) => p?.threadId).map((p) => p.threadId!));
  const byWs = new Map<string, RemoteThreadSummary[]>();
  for (const t of threads) {
    const key = t.workspaceId?.trim() || '__general__';
    byWs.set(key, [...(byWs.get(key) ?? []), t]);
  }
  const makeProject = (id: string, name: string, list: RemoteThreadSummary[]): UnifiedProjectNode => ({
    id, name,
    worktrees: [{
      id: `${nodeId}::${id}::default`, name: 'main', branch: 'main', isDefault: true,
      sessions: sortByRecency(list.map((t) => ({
        id: encodeScopedId('remote', nodeId, t.id), kind: 'chat' as const,
        title: t.title?.trim() || 'Untitled thread', updatedAtMs: t.updatedAtUnixMs ?? undefined,
        status: t.pendingApproval || approvalIds.has(t.id) ? 'needs-input'
          : liveIds.has(t.id) || t.status === 'running' ? 'running' : t.status === 'error' ? 'error' : 'idle',
      }))),
    }],
  });
  const consumed = new Set<string>();
  const projects: UnifiedProjectNode[] = [];
  for (const ws of workspaces) {
    const wsId = ws.id.trim();
    if (!wsId) continue;
    consumed.add(wsId);
    projects.push(makeProject(wsId, (ws.displayName || ws.name || wsId).trim(), byWs.get(wsId) ?? []));
  }
  for (const [key, list] of byWs.entries()) {
    if (!consumed.has(key)) projects.push(makeProject(key, key === '__general__' ? 'General' : key, list));
  }
  return projects;
}

export function buildUnifiedSidebarHierarchy(input: BuildUnifiedSidebarHierarchyInput): BuildUnifiedSidebarHierarchyResult {
  const {
    workspaces, threads = [], workspaceSessions = {}, workspaceGitSummaries = {},
    remoteNodes = [], remoteEntries = [], agents, mergedAgentActivity = {}, selectedAgentId = null,
  } = input;
  const wsIds = new Set(workspaces.map((ws) => ws.id));
  const threadsByWs = new Map<string, ChatThreadSummary[]>();
  for (const t of threads) {
    if (t.sideChat || (t.parentThreadId && t.startedByAgent)) continue;
    const key = t.workspaceId && wsIds.has(t.workspaceId) ? t.workspaceId : '__general__';
    threadsByWs.set(key, [...(threadsByWs.get(key) ?? []), t]);
  }
  const buildLocalProject = (wsId: string, name: string, wsThreads: ChatThreadSummary[]): UnifiedProjectNode => {
    const branch = workspaceGitSummaries[wsId]?.branch?.trim() || 'main';
    const defaultSessions: UnifiedSessionItem[] = (workspaceSessions[wsId] ?? []).map((tab) => ({
      id: encodeScopedId('terminal', wsId, tab.id), kind: 'terminal',
      title: tab.title?.trim() || 'Terminal', status: mapTabStatus(tab.status), branch,
    }));
    const wtMap = new Map<string, { label: string; path: string; sessions: UnifiedSessionItem[] }>();
    for (const t of wsThreads) {
      const session: UnifiedSessionItem = {
        id: t.id, kind: 'chat', title: t.title?.trim() || 'Untitled thread', status: mapThreadStatus(t),
        branch, model: t.provider || undefined, updatedAtMs: t.updatedAtUnixMs ?? t.createdAtUnixMs ?? undefined,
      };
      const wtPath = t.worktreePath?.trim();
      if (!wtPath) { defaultSessions.push(session); continue; }
      const existing = wtMap.get(wtPath);
      if (existing) existing.sessions.push(session);
      else wtMap.set(wtPath, { label: extractWorktreeLabel(wtPath), path: wtPath, sessions: [session] });
    }
    const worktrees: UnifiedWorktreeNode[] = [
      { id: `${wsId}::default`, name: branch, branch, isDefault: true, sessions: sortByRecency(defaultSessions) },
      ...Array.from(wtMap.entries()).map(([wtPath, g]) => ({
        id: `${wsId}::wt::${wtPath}`, name: g.label, branch: g.label, path: g.path, sessions: sortByRecency(g.sessions),
      })),
    ];
    return { id: wsId, name, worktrees };
  };

  const localProjects = workspaces.map((ws) => buildLocalProject(ws.id, ws.displayName, threadsByWs.get(ws.id) ?? []));
  const orphans = threadsByWs.get('__general__');
  if (orphans?.length) localProjects.push(buildLocalProject('__general__', 'General', orphans));

  const hosts: UnifiedHostNode[] = [{ id: 'local', name: 'Local', kind: 'local', online: true, projects: localProjects }];
  const entryByNodeId = new Map(remoteEntries.map((item) => [item.node.id, item.entry]));
  const seen = new Set<string>();
  for (const node of [...remoteNodes, ...remoteEntries.map((i) => i.node)]) {
    if (seen.has(node.id)) continue;
    seen.add(node.id);
    const cached = entryByNodeId.get(node.id);
    hosts.push({
      id: node.id, name: node.name, kind: 'remote', online: node.status === 'connected',
      projects: cached ? buildRemoteProjects(node.id, cached.workspaces, cached.threads, cached) : [],
    });
  }
  return {
    hosts,
    agents: agents.map((a) => ({
      id: a.id, name: a.name, role: formatAgentRole(a, mergedAgentActivity[a.id]),
      status: mapAgentStatus(mergedAgentActivity[a.id]), active: a.id === selectedAgentId,
    })),
  };
}

export interface SidebarUnifiedAdapterProps extends BuildUnifiedSidebarHierarchyInput {
  selectedThreadId?: string | null;
  routinesOpen?: boolean;
  tasksCount?: number;
  onOpenCommandPalette?: () => void;
  onOpenTasks?: () => void;
  onOpenRoutines?: () => void;
  onSelectAgent?: (agentId: string) => void;
  onNewAgent?: () => void;
  onSelectThread?: (threadId: string) => void;
  onSelectWorkspace?: (workspaceId: string) => void;
  onSelectWorkspaceSpace?: (workspaceId: string, worktreePath: string | null) => void;
  onSelectWorkspaceTab?: (workspaceId: string, tabId: string) => void;
  onNewChat?: () => void;
  onNewChatInWorkspace?: (workspaceId: string) => void;
  onNewWorkspaceSession?: (workspaceId: string) => void;
}

export const SidebarUnifiedAdapter: React.FC<SidebarUnifiedAdapterProps> = ({
  workspaces, threads = [], workspaceSessions, workspaceGitSummaries, agents, mergedAgentActivity,
  selectedThreadId = null, selectedAgentId = null, routinesOpen = false, tasksCount = 0,
  remoteNodes: remoteNodesProp, remoteEntries: remoteEntriesProp,
  onOpenCommandPalette, onOpenTasks, onOpenRoutines, onSelectAgent, onNewAgent,
  onSelectThread, onSelectWorkspace, onSelectWorkspaceSpace, onSelectWorkspaceTab,
  onNewChat, onNewChatInWorkspace, onNewWorkspaceSession,
}) => {
  const { nodes: hookRemoteNodes, connectedNodes } = useRemoteNodes();
  const hookRemoteEntries = useAllRemoteThreads(connectedNodes);
  const remoteNodes = remoteNodesProp ?? hookRemoteNodes;
  const remoteEntries = remoteEntriesProp ?? hookRemoteEntries;

  const { hosts, agents: mappedAgents } = useMemo(
    () => buildUnifiedSidebarHierarchy({ workspaces, threads, workspaceSessions, workspaceGitSummaries, remoteNodes, remoteEntries, agents, mergedAgentActivity, selectedAgentId }),
    [workspaces, threads, workspaceSessions, workspaceGitSummaries, remoteNodes, remoteEntries, agents, mergedAgentActivity, selectedAgentId],
  );

  const handleOpenTasks = () => {
    if (onOpenTasks) onOpenTasks();
    else if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('kite:open-right-dock-tasks', { detail: {} }));
  };

  const handleSelectSession = (session: UnifiedSessionItem, wt: UnifiedWorktreeNode, project: UnifiedProjectNode, host: UnifiedHostNode) => {
    const workspaceId = project.id !== '__general__' ? project.id : undefined;
    if (host.kind === 'remote') {
      if (session.kind === 'terminal') openRemoteWorkspace({ nodeId: host.id, workspaceId, tab: 'terminal', mode: 'node-ops' });
      else openRemoteThread({ nodeId: host.id, workspaceId, threadId: decodeScopedId('remote', host.id, session.id) });
      return;
    }
    if (session.kind === 'terminal') {
      const tabId = decodeScopedId('terminal', project.id, session.id);
      if (onSelectWorkspaceTab) onSelectWorkspaceTab(project.id, tabId);
      else if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(WORKBENCH_OPEN_TERMINAL_EVENT, { detail: { workspaceId: project.id, tabId, action: 'select' } }));
      return;
    }
    if (workspaceId) {
      if (onSelectWorkspaceSpace) onSelectWorkspaceSpace(workspaceId, wt.path ?? null);
      else onSelectWorkspace?.(workspaceId);
    }
    onSelectThread?.(session.id);
  };

  const handleCreateSession = (kind: UnifiedSessionKind, wt: UnifiedWorktreeNode, project: UnifiedProjectNode, host: UnifiedHostNode) => {
    const workspaceId = project.id !== '__general__' ? project.id : undefined;
    if (host.kind === 'remote') {
      openRemoteWorkspace({ nodeId: host.id, workspaceId, tab: kind === 'terminal' ? 'terminal' : 'thread', mode: 'node-ops' });
      return;
    }
    if (kind === 'chat') {
      if (workspaceId) {
        onSelectWorkspaceSpace?.(workspaceId, wt.path ?? null);
        if (onNewChatInWorkspace) onNewChatInWorkspace(workspaceId);
        else onNewChat?.();
      } else {
        onNewChat?.();
      }
      return;
    }
    if (wt.path) {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(WORKBENCH_OPEN_TERMINAL_EVENT, {
          detail: {
            workspaceId,
            cwd: wt.path,
            title: wt.branch ? `Terminal (${wt.branch})` : 'Terminal',
            worktreePath: wt.path,
            branch: wt.branch,
            action: 'create',
          },
        }));
      }
      return;
    }
    if (workspaceId && onNewWorkspaceSession) onNewWorkspaceSession(workspaceId);
    else if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(WORKBENCH_OPEN_TERMINAL_EVENT, { detail: { workspaceId, worktreePath: wt.path, branch: wt.branch, action: 'create' } }));
  };

  return (
    <UnifiedSessionHierarchy
      hosts={hosts} agents={mappedAgents} activeSessionId={selectedThreadId} activeAgentId={selectedAgentId}
      tasksCount={tasksCount} routinesActive={routinesOpen}
      onOpenSearch={onOpenCommandPalette} onOpenTasks={handleOpenTasks} onOpenRoutines={onOpenRoutines}
      onSelectAgent={(agent) => onSelectAgent?.(agent.id)} onCreateAgent={onNewAgent}
      onSelectSession={handleSelectSession} onCreateSession={handleCreateSession}
    />
  );
};

export default SidebarUnifiedAdapter;
