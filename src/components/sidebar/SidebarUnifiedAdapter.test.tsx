// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { AgentProfile, Workspace } from '../../types';
import type { RemoteNodeInfo } from '../../lib/ipc/remote';
import { createEmptyEntry } from '../../lib/remote/remoteNodeStorePatchers';
import {
  SidebarUnifiedAdapter,
  TOGGLE_UNIFIED_SIDEBAR_EVENT,
  UNIFIED_SIDEBAR_STORAGE_KEY,
  WORKBENCH_OPEN_TERMINAL_EVENT,
  buildUnifiedSidebarHierarchy,
  readUnifiedSidebarPreference,
} from './SidebarUnifiedAdapter';
import type { AgentRailActivity, ChatThreadSummary, WorkspaceSessionTab } from './types';

const mockOpenRemoteThread = vi.fn();
const mockOpenRemoteWorkspace = vi.fn();
const mockUseRemoteNodes = vi.fn(() => ({ nodes: [] as RemoteNodeInfo[], connectedNodes: [] as RemoteNodeInfo[] }));
const mockUseAllRemoteThreads = vi.fn((_nodes: RemoteNodeInfo[]) => []);

vi.mock('../../hooks/useRemoteNodes', () => ({
  useRemoteNodes: () => mockUseRemoteNodes(),
}));

vi.mock('../../lib/remote/remoteNodeStore', () => ({
  useAllRemoteThreads: (nodes: RemoteNodeInfo[]) => mockUseAllRemoteThreads(nodes),
}));

vi.mock('../../lib/remoteNodeNav', () => ({
  openRemoteThread: (detail: unknown) => mockOpenRemoteThread(detail),
  openRemoteWorkspace: (detail: unknown) => mockOpenRemoteWorkspace(detail),
}));

const workspaces: Workspace[] = [
  { id: 'ws-kite', displayName: 'kite', createdAtUnixMs: 1, lastOpenedAtUnixMs: 100, pinned: true, available: true },
];

const agents: AgentProfile[] = [
  { id: 'argos', name: 'Argos', engine: 'antigravity', purpose: 'Primary', avatar: null, createdAtUnixMs: 1, pinned: true, order: 0 },
  { id: 'qa', name: 'QA Runner', engine: 'claude', purpose: 'Verify', avatar: null, createdAtUnixMs: 2, pinned: false, order: 1 },
];

const threads: ChatThreadSummary[] = [
  { id: 't-main-old', title: 'Old main chat', workspaceId: 'ws-kite', status: 'idle', provider: 'codex', updatedAtUnixMs: 1000 },
  { id: 't-main-new', title: 'Active main chat', workspaceId: 'ws-kite', status: 'running', provider: 'claude', updatedAtUnixMs: 3000 },
  { id: 't-wt', title: 'Feature worktree chat', workspaceId: 'ws-kite', worktreePath: '/repos/kite-feat-sidebar', status: 'waiting', provider: 'antigravity', updatedAtUnixMs: 2000 },
  { id: 't-side', title: 'Hidden side chat', workspaceId: 'ws-kite', sideChat: true, updatedAtUnixMs: 4000 },
  { id: 't-sub', title: 'Hidden subagent', workspaceId: 'ws-kite', parentThreadId: 't-main-new', startedByAgent: true, updatedAtUnixMs: 5000 },
  { id: 't-orphan', title: 'Standalone chat', workspaceId: 'missing-ws', status: 'error', updatedAtUnixMs: 1500 },
];

const workspaceSessions: Record<string, WorkspaceSessionTab[]> = {
  'ws-kite': [{ id: 'tab-1', title: 'cargo check', status: 'working' }],
};

const workspaceGitSummaries = {
  'ws-kite': { branch: 'feat/unified', changedCount: 3 },
};

const remoteNodeOnline: RemoteNodeInfo = {
  id: 'vps-1',
  name: 'build-vps',
  baseUrl: 'http://vps-1:4321',
  deviceId: 'dev-1',
  hostName: 'build-vps',
  protocol: 'v1',
  appVersion: '1.0.0',
  status: 'connected',
  latencyMs: 22,
  lastConnectedAtUnixMs: 100,
  lastError: null,
  hasToken: true,
};

const remoteNodeOffline: RemoteNodeInfo = {
  ...remoteNodeOnline,
  id: 'vps-2',
  name: 'backup-vps',
  status: 'disconnected',
};

const remoteActivity: Record<string, AgentRailActivity> = {
  argos: { runningCount: 2 },
  qa: { needsYouCount: 1, needsYou: true },
};

describe('buildUnifiedSidebarHierarchy', () => {
  it('maps local host, worktrees, unified chat/terminal sessions, remote hosts, and agent activity badges', () => {
    const entry = createEmptyEntry(remoteNodeOnline.id);
    entry.workspaces = [{ id: 'rws-1', name: 'remote-app', displayName: 'remote-app' } as typeof entry.workspaces[number]];
    entry.threads = [
      { id: 'rt-1', workspaceId: 'rws-1', title: 'Remote deploy', status: 'idle', updatedAtUnixMs: 2500 } as typeof entry.threads[number],
      { id: 'rt-2', workspaceId: 'rws-1', title: 'Remote approve', status: 'idle', pendingApproval: { id: 'apr-1' }, updatedAtUnixMs: 3500 } as typeof entry.threads[number],
    ];

    const result = buildUnifiedSidebarHierarchy({
      workspaces,
      threads,
      workspaceSessions,
      workspaceGitSummaries,
      remoteNodes: [remoteNodeOnline, remoteNodeOffline],
      remoteEntries: [{ node: remoteNodeOnline, entry }],
      agents,
      mergedAgentActivity: remoteActivity,
      selectedAgentId: 'argos',
    });

    expect(result.hosts.map((h) => [h.id, h.kind, h.online])).toEqual([
      ['local', 'local', true],
      ['vps-1', 'remote', true],
      ['vps-2', 'remote', false],
    ]);

    const localProjects = result.hosts[0].projects;
    expect(localProjects.map((p) => p.id)).toEqual(['ws-kite', '__general__']);

    const kiteWorktrees = localProjects[0].worktrees;
    expect(kiteWorktrees.map((w) => w.name)).toEqual(['feat/unified', 'kite-feat-sidebar']);

    // Default worktree mixes chat + terminal and sorts by recency (t-main-new 3000 > t-main-old 1000 > terminal without timestamp)
    const defaultSessions = kiteWorktrees[0].sessions;
    expect(defaultSessions.map((s) => [s.kind, s.title, s.status])).toEqual([
      ['chat', 'Active main chat', 'running'],
      ['chat', 'Old main chat', 'idle'],
      ['terminal', 'cargo check', 'running'],
    ]);

    // Hidden sideChat and startedByAgent subagent threads are excluded
    const allLocalTitles = localProjects.flatMap((p) => p.worktrees.flatMap((w) => w.sessions.map((s) => s.title)));
    expect(allLocalTitles).not.toContain('Hidden side chat');
    expect(allLocalTitles).not.toContain('Hidden subagent');

    // Remote threads sorted by recency with approval status elevated
    const remoteSessions = result.hosts[1].projects[0].worktrees[0].sessions;
    expect(remoteSessions.map((s) => [s.title, s.status])).toEqual([
      ['Remote approve', 'needs-input'],
      ['Remote deploy', 'idle'],
    ]);
    expect(result.hosts[2].projects).toEqual([]);

    // Agent activity badges
    expect(result.agents).toEqual([
      { id: 'argos', name: 'Argos', role: '2 running', status: 'running', active: true },
      { id: 'qa', name: 'QA Runner', role: '1 needs input', status: 'needs-input', active: false },
    ]);
  });
});

describe('SidebarUnifiedAdapter', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('defaults preference to default mode and recognizes persisted unified mode', () => {
    expect(readUnifiedSidebarPreference()).toBe('default');
    window.localStorage.setItem(UNIFIED_SIDEBAR_STORAGE_KEY, 'unified');
    expect(readUnifiedSidebarPreference()).toBe('unified');
    expect(TOGGLE_UNIFIED_SIDEBAR_EVENT).toBe('kite:toggle-unified-sidebar');
  });

  it('dispatches quick nav, agent, chat, terminal, and create callbacks cleanly', () => {
    const onOpenCommandPalette = vi.fn();
    const onOpenTasks = vi.fn();
    const onOpenRoutines = vi.fn();
    const onSelectAgent = vi.fn();
    const onNewAgent = vi.fn();
    const onSelectThread = vi.fn();
    const onSelectWorkspaceTab = vi.fn();
    const onNewChatInWorkspace = vi.fn();
    const onNewWorkspaceSession = vi.fn();

    render(
      <SidebarUnifiedAdapter
        workspaces={workspaces}
        threads={threads}
        workspaceSessions={workspaceSessions}
        workspaceGitSummaries={workspaceGitSummaries}
        agents={agents}
        mergedAgentActivity={remoteActivity}
        selectedThreadId="t-main-new"
        selectedAgentId="argos"
        onOpenCommandPalette={onOpenCommandPalette}
        onOpenTasks={onOpenTasks}
        onOpenRoutines={onOpenRoutines}
        onSelectAgent={onSelectAgent}
        onNewAgent={onNewAgent}
        onSelectThread={onSelectThread}
        onSelectWorkspaceTab={onSelectWorkspaceTab}
        onNewChatInWorkspace={onNewChatInWorkspace}
        onNewWorkspaceSession={onNewWorkspaceSession}
      />
    );

    fireEvent.click(screen.getByTestId('ush-search-btn'));
    fireEvent.click(screen.getByTestId('ush-tasks-btn'));
    fireEvent.click(screen.getByTestId('ush-routines-btn'));
    fireEvent.click(screen.getByTestId('ush-agent-qa'));
    fireEvent.click(screen.getByLabelText('Create specialist agent'));
    fireEvent.click(screen.getByTestId('ush-session-t-main-new'));
    fireEvent.click(screen.getByTestId('ush-session-terminal:ws-kite:tab-1'));
    fireEvent.click(screen.getByTestId('ush-worktree-add-chat-ws-kite::default'));
    fireEvent.click(screen.getByTestId('ush-worktree-add-terminal-ws-kite::default'));

    expect(onOpenCommandPalette).toHaveBeenCalledTimes(1);
    expect(onOpenTasks).toHaveBeenCalledTimes(1);
    expect(onOpenRoutines).toHaveBeenCalledTimes(1);
    expect(onSelectAgent).toHaveBeenCalledWith('qa');
    expect(onNewAgent).toHaveBeenCalledTimes(1);
    expect(onSelectThread).toHaveBeenCalledWith('t-main-new');
    expect(onSelectWorkspaceTab).toHaveBeenCalledWith('ws-kite', 'tab-1');
    expect(onNewChatInWorkspace).toHaveBeenCalledWith('ws-kite');
    expect(onNewWorkspaceSession).toHaveBeenCalledWith('ws-kite');
  });

  it('falls back to kite:workbench:open-terminal when terminal callbacks are omitted and routes remote clicks', () => {
    const terminalEvents: Array<CustomEvent> = [];
    const onTerm = (ev: Event) => terminalEvents.push(ev as CustomEvent);
    window.addEventListener(WORKBENCH_OPEN_TERMINAL_EVENT, onTerm);

    const entry = createEmptyEntry(remoteNodeOnline.id);
    entry.workspaces = [{ id: 'rws-1', name: 'remote-app', displayName: 'remote-app' } as typeof entry.workspaces[number]];
    entry.threads = [{ id: 'rt-1', workspaceId: 'rws-1', title: 'Remote task', status: 'idle', updatedAtUnixMs: 2500 } as typeof entry.threads[number]];

    try {
      render(
        <SidebarUnifiedAdapter
          workspaces={workspaces}
          threads={threads}
          workspaceSessions={workspaceSessions}
          agents={agents}
          remoteNodes={[remoteNodeOnline]}
          remoteEntries={[{ node: remoteNodeOnline, entry }]}
        />
      );

      fireEvent.click(screen.getByTestId('ush-session-terminal:ws-kite:tab-1'));
      fireEvent.click(screen.getByTestId('ush-worktree-add-terminal-ws-kite::default'));
      fireEvent.click(screen.getByTestId('ush-session-remote:vps-1:rt-1'));

      expect(terminalEvents.map((e) => e.detail)).toEqual([
        { workspaceId: 'ws-kite', tabId: 'tab-1', action: 'select' },
        { workspaceId: 'ws-kite', worktreePath: undefined, branch: 'main', action: 'create' },
      ]);
      expect(mockOpenRemoteThread).toHaveBeenCalledWith({
        nodeId: 'vps-1',
        workspaceId: 'rws-1',
        threadId: 'rt-1',
      });
    } finally {
      window.removeEventListener(WORKBENCH_OPEN_TERMINAL_EVENT, onTerm);
    }
  });

  it('dispatches cwd and workspaceId when creating a terminal in a non-default worktree', () => {
    const terminalEvents: Array<CustomEvent> = [];
    const onTerm = (ev: Event) => terminalEvents.push(ev as CustomEvent);
    window.addEventListener(WORKBENCH_OPEN_TERMINAL_EVENT, onTerm);
    const onNewWorkspaceSession = vi.fn();

    try {
      render(
        <SidebarUnifiedAdapter
          workspaces={workspaces}
          threads={threads}
          workspaceSessions={workspaceSessions}
          agents={agents}
          onNewWorkspaceSession={onNewWorkspaceSession}
        />
      );

      fireEvent.click(screen.getByTestId('ush-worktree-add-terminal-ws-kite::wt::/repos/kite-feat-sidebar'));

      expect(onNewWorkspaceSession).not.toHaveBeenCalled();
      expect(terminalEvents.map((e) => e.detail)).toEqual([
        {
          workspaceId: 'ws-kite',
          cwd: '/repos/kite-feat-sidebar',
          title: 'Terminal (kite-feat-sidebar)',
          worktreePath: '/repos/kite-feat-sidebar',
          branch: 'kite-feat-sidebar',
          action: 'create',
        },
      ]);
    } finally {
      window.removeEventListener(WORKBENCH_OPEN_TERMINAL_EVENT, onTerm);
    }
  });

  it('switches workspace space before selecting or creating a chat in a worktree', () => {
    const order: string[] = [];
    const onSelectWorkspaceSpace = vi.fn((wsId: string, wtPath: string | null) => {
      order.push(`space:${wsId}:${wtPath ?? 'default'}`);
    });
    const onSelectThread = vi.fn((threadId: string) => {
      order.push(`thread:${threadId}`);
    });
    const onNewChatInWorkspace = vi.fn((wsId: string) => {
      order.push(`newChat:${wsId}`);
    });

    render(
      <SidebarUnifiedAdapter
        workspaces={workspaces}
        threads={threads}
        workspaceSessions={workspaceSessions}
        agents={agents}
        onSelectWorkspaceSpace={onSelectWorkspaceSpace}
        onSelectThread={onSelectThread}
        onNewChatInWorkspace={onNewChatInWorkspace}
      />
    );

    fireEvent.click(screen.getByTestId('ush-session-t-wt'));
    fireEvent.click(screen.getByTestId('ush-worktree-add-chat-ws-kite::wt::/repos/kite-feat-sidebar'));

    expect(order).toEqual([
      'space:ws-kite:/repos/kite-feat-sidebar',
      'thread:t-wt',
      'space:ws-kite:/repos/kite-feat-sidebar',
      'newChat:ws-kite',
    ]);
  });
});
