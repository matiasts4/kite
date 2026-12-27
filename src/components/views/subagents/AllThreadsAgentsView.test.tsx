import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import {
  SESSION_THREAD_TOUCHED_EVENT,
  resetSessionThreadActivityForTest,
  setSessionStartedAtMsForTest,
} from '../../../lib/sessionThreadActivity';
import { SubagentInspectorView } from './SubagentInspectorView';
import { resetAllThreadsAgentsCacheForTest } from './allThreadsAgentsCache';
import type { ExtendedChatThread, LiveChatRun } from '../chat/types';
import type { ChatThreadSummary } from '../../sidebar/types';
import type { AgentProfile, Workspace } from '../../../types';
import type { ActiveAgentTerminal } from '../../../lib/terminalRegistry';

const loadChatThreadMock = vi.fn();
const getThreadSubagentDetailMock = vi.fn();
const getThreadSwarmStateMock = vi.fn();
const listAllSubagentRunsMock = vi.fn();
const listChatSummariesMock = vi.fn();
const listAgentChatSummariesMock = vi.fn();
const listAllAgentChatSummariesMock = vi.fn();
const listLiveChatRunsMock = vi.fn();
const cancelChatTurnMock = vi.fn();
const stopSubagentRunMock = vi.fn();
const respondChatApprovalMock = vi.fn();
const listAgentsMock = vi.fn();
const getActiveAgentTerminalsMock = vi.fn<() => ActiveAgentTerminal[]>();

vi.mock('../../../lib/ipc/chat', () => ({
  loadChatThread: (...args: unknown[]) => loadChatThreadMock(...args),
  getThreadOrchestrationSnapshot: (...args: unknown[]) => loadChatThreadMock(...args),
  getThreadSubagentDetail: (...args: unknown[]) => getThreadSubagentDetailMock(...args),
  getThreadSwarmState: (...args: unknown[]) => getThreadSwarmStateMock(...args),
  listAllSubagentRuns: (...args: unknown[]) => listAllSubagentRunsMock(...args),
  listChatSummaries: (...args: unknown[]) => listChatSummariesMock(...args),
  listAgentChatSummaries: (...args: unknown[]) => listAgentChatSummariesMock(...args),
  listAllAgentChatSummaries: (...args: unknown[]) => listAllAgentChatSummariesMock(...args),
  listLiveChatRuns: (...args: unknown[]) => listLiveChatRunsMock(...args),
  cancelChatTurn: (...args: unknown[]) => cancelChatTurnMock(...args),
  stopSubagentRun: (...args: unknown[]) => stopSubagentRunMock(...args),
  respondChatApproval: (...args: unknown[]) => respondChatApprovalMock(...args),
  sendSubagentMessage: vi.fn(),
  swarmPostFromUi: vi.fn(),
  swarmSwitchWorkerModel: vi.fn(),
  swarmKillWorkerFromUi: vi.fn(),
}));

vi.mock('../../../lib/ipc/agents', () => ({
  listAgents: (...args: unknown[]) => listAgentsMock(...args),
}));

vi.mock('../../../lib/terminalRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/terminalRegistry')>();
  return {
    ...actual,
    getActiveAgentTerminals: () => getActiveAgentTerminalsMock(),
  };
});

const WORKSPACES: Workspace[] = [
  {
    id: 'ws-kite',
    displayName: 'Kite App',
    createdAtUnixMs: 1,
    lastOpenedAtUnixMs: 1,
    pinned: false,
    available: true,
  },
  {
    id: 'ws-api',
    displayName: 'Billing API',
    createdAtUnixMs: 2,
    lastOpenedAtUnixMs: 2,
    pinned: false,
    available: true,
  },
];

const AGENTS: AgentProfile[] = [
  {
    id: 'agent-seth',
    name: 'Seth',
    purpose: 'Architecture assistant',
    engine: 'claude',
    avatar: null,
    createdAtUnixMs: 1,
    pinned: false,
    order: 0,
  },
];

function makeLoadedThread(id: string, title: string): ExtendedChatThread {
  return {
    schemaVersion: 1,
    revision: 'rev-1',
    id,
    profileId: null,
    title,
    workspaceId: 'ws-kite',
    provider: 'claude',
    model: 'claude-opus-4-6',
    mode: 'acceptEdits',
    plan: false,
    status: 'running',
    pinned: false,
    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    createdAtUnixMs: 1_700_000_000_000,
    updatedAtUnixMs: 1_700_000_010_000,
    items: [],
    subagentRuns: [
      {
        subagentId: 'sub-nested-1',
        parentThreadId: id,
        parentToolCallId: 'call-nested-1',
        childThreadId: 'child-nested-1',
        role: 'Schema Auditor',
        typeName: 'research',
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        workspaceMode: 'inherit',
        status: 'running',
        prompt: 'Audit migration schema',
        latestActivity: 'Reading schema.sql',
        stepCount: 2,
        startedAtUnixMs: Date.now() - 8_000,
        updatedAtUnixMs: Date.now() - 1_000,
        items: [],
      },
    ],
  };
}

describe('Unified Agents Dock Panel (All Threads | Sub-agents | This Thread)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAppLocaleForTests();
    resetSessionThreadActivityForTest();
    resetAllThreadsAgentsCacheForTest();
    loadChatThreadMock.mockResolvedValue(null);
    getThreadSubagentDetailMock.mockResolvedValue(null);
    getThreadSwarmStateMock.mockResolvedValue(null);
    cancelChatTurnMock.mockResolvedValue(undefined);
    stopSubagentRunMock.mockResolvedValue({ ok: true });
    listAgentsMock.mockResolvedValue(AGENTS);
    listChatSummariesMock.mockResolvedValue([]);
    listAgentChatSummariesMock.mockResolvedValue([]);
    listAllAgentChatSummariesMock.mockResolvedValue([]);
    listLiveChatRunsMock.mockResolvedValue([]);
    getActiveAgentTerminalsMock.mockReturnValue([]);
    listAllSubagentRunsMock.mockResolvedValue({
      runs: [],
      totalCount: 0,
      activeCount: 0,
      waitingCount: 0,
      historyCount: 0,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetAppLocaleForTests();
  });

  it('defaults to All Threads when opened directly and shows main threads (with & without subagents), unread green dot, agent chats, and code mode agent terminals while excluding plain shells', async () => {
    const now = Date.now();
    setSessionStartedAtMsForTest(now - 60_000);
    const summaries: ChatThreadSummary[] = [
      {
        id: 'thread-running-no-subs',
        title: 'Refactor Auth Middleware',
        workspaceId: 'ws-kite',
        provider: 'claude',
        status: 'running',
        unread: false,
        hasContent: true,
        updatedAtUnixMs: now - 2_000,
      },
      {
        id: 'thread-unread-reply',
        title: 'Fix Notification Chime',
        workspaceId: 'ws-api',
        provider: 'codex',
        status: 'idle',
        unread: true,
        hasContent: true,
        updatedAtUnixMs: now - 5_000,
      },
      {
        id: 'thread-with-subs',
        title: 'Database Migration',
        workspaceId: 'ws-kite',
        provider: 'claude',
        status: 'running',
        unread: false,
        hasContent: true,
        subagentCount: 1,
        liveSubagentCount: 1,
        waitingSubagentCount: 0,
        updatedAtUnixMs: now - 3_000,
      },
      {
        id: 'child-subagent-thread',
        title: 'Hidden Child Thread',
        workspaceId: 'ws-kite',
        provider: 'gemini',
        status: 'running',
        parentThreadId: 'thread-with-subs',
        hasContent: true,
        updatedAtUnixMs: now - 1_000,
      },
    ];
    const agentSummaries: ChatThreadSummary[] = [
      {
        id: 'agent-thread-1',
        profileId: 'agent-seth',
        title: 'Review Release Checklist',
        workspaceId: 'ws-kite',
        provider: 'claude',
        status: 'idle',
        unread: true,
        hasContent: true,
        updatedAtUnixMs: now - 4_000,
      },
    ];
    const liveRuns: LiveChatRun[] = [
      {
        threadId: 'thread-running-no-subs',
        profileId: null,
        workspaceId: 'ws-kite',
        provider: 'claude',
        title: 'Refactor Auth Middleware',
        needsYou: false,
        startedAtUnixMs: now - 12_000,
        line: 'Running cargo test auth::',
      },
      {
        threadId: 'child-subagent-thread',
        profileId: null,
        workspaceId: 'ws-kite',
        provider: 'gemini',
        title: 'Hidden Child Thread',
        needsYou: false,
        startedAtUnixMs: now - 4_000,
        line: 'Inspecting child steps',
      },
      {
        threadId: 'child-live-only-subagent',
        profileId: null,
        workspaceId: 'ws-kite',
        provider: 'claude',
        title: 'Leaked Child Worker',
        needsYou: false,
        parentThreadId: 'thread-with-subs',
        startedByAgent: true,
        sideChat: true,
        startedAtUnixMs: now - 3_000,
        line: 'Working inside child thread',
      },
    ];
    const terminals: ActiveAgentTerminal[] = [
      {
        sessionId: 'term-claude-1',
        engine: 'claude',
        title: 'Claude Code',
        who: 'Claude Code',
        workspaceId: 'ws-api',
        state: 'done',
        latestLine: 'Completed API contract check',
        updatedAt: now - 1_500,
      },
      {
        sessionId: 'term-shell-plain',
        engine: 'powershell',
        title: 'PowerShell',
        who: null,
        workspaceId: 'ws-kite',
        state: 'idle',
        latestLine: null,
        updatedAt: now - 1_000,
      },
    ];

    listChatSummariesMock.mockResolvedValue(summaries);
    listAllAgentChatSummariesMock.mockResolvedValue(agentSummaries);
    listLiveChatRunsMock.mockResolvedValue(liveRuns);
    getActiveAgentTerminalsMock.mockReturnValue(terminals);
    loadChatThreadMock.mockResolvedValue(makeLoadedThread('thread-with-subs', 'Database Migration'));
    listAllSubagentRunsMock.mockResolvedValue({
      totalCount: 1,
      activeCount: 1,
      waitingCount: 0,
      historyCount: 0,
      runs: [
        {
          threadId: 'thread-with-subs',
          threadTitle: 'Database Migration',
          workspaceId: 'ws-kite',
          parentProvider: 'claude',
          parentModel: 'claude-opus-4-6',
          hasPendingApproval: false,
          run: makeLoadedThread('thread-with-subs', 'Database Migration').subagentRuns![0],
        },
      ],
    });

    const dockSummaryEvents: CustomEvent[] = [];
    const onDockSummary = (e: Event) => dockSummaryEvents.push(e as CustomEvent);
    window.addEventListener('kite:agents-dock-summary', onDockSummary);

    render(
      <SubagentInspectorView
        workspaceId="ws-kite"
        workspaces={WORKSPACES}
        selectedThreadId="thread-running-no-subs"
      />,
    );

    // Scope bar exposes all 3 tabs and defaults to All Threads
    const allTab = screen.getByRole('tab', { name: /All Threads/i });
    const subagentsTab = screen.getByRole('tab', { name: /Sub-agents/i });
    const thisThreadTab = screen.getByRole('tab', { name: /This Thread/i });
    expect(allTab).toHaveAttribute('aria-selected', 'true');
    expect(subagentsTab).toHaveAttribute('aria-selected', 'false');
    expect(thisThreadTab).toHaveAttribute('aria-selected', 'false');

    const view = await screen.findByTestId('all-threads-agents-view');
    expect(view).toHaveTextContent('Refactor Auth Middleware');
    expect(view).toHaveTextContent('Fix Notification Chime');
    expect(view).toHaveTextContent('Database Migration');
    expect(view).toHaveTextContent('Review Release Checklist');
    expect(view).toHaveTextContent('Claude Code');
    expect(view).toHaveTextContent('Kite App');
    expect(view).toHaveTextContent('Billing API');
    // Plain shells and child subagent threads (including active liveRuns children) must not pollute top-level cards
    expect(view).not.toHaveTextContent('Hidden Child Thread');
    expect(view).not.toHaveTextContent('Leaked Child Worker');
    expect(view).not.toHaveTextContent('powershell');

    // Batched agent summaries IPC used (no N+1 per-agent calls) and NO eager global subagent scan
    expect(listAllAgentChatSummariesMock).toHaveBeenCalledTimes(1);
    expect(listAgentChatSummariesMock).not.toHaveBeenCalled();
    expect(listAllSubagentRunsMock).not.toHaveBeenCalled();

    // Thread with subagents starts COLLAPSED by default; cards load strictly on demand
    expect(screen.queryByText('Schema Auditor')).toBeNull();
    const expandSubagentsBtn = screen.getByRole('button', {
      name: /Show sub-agents for Database Migration/i,
    });
    expect(expandSubagentsBtn).toHaveAttribute('aria-expanded', 'false');
    expect(expandSubagentsBtn).toHaveTextContent('1 sub-agent');
    expect(expandSubagentsBtn).toHaveTextContent('1 live');

    fireEvent.click(expandSubagentsBtn);
    await waitFor(() => {
      expect(listAllSubagentRunsMock).toHaveBeenCalledWith(
        expect.objectContaining({ threadId: 'thread-with-subs', includeHistory: true, limit: 120 }),
      );
    });
    expect(await screen.findByText('Schema Auditor')).toBeInTheDocument();

    // Unread completed entries show the solid green unread dot
    expect(screen.getAllByTestId('all-threads-unread-dot').length).toBeGreaterThanOrEqual(3);

    // Filter Unread via compact SelectMenu shows only unread entries
    fireEvent.click(screen.getByRole('combobox', { name: /Filter threads/i }));
    fireEvent.click(screen.getByRole('option', { name: /Unread/i }));
    expect(screen.queryByText('Refactor Auth Middleware')).toBeNull();
    expect(screen.getByText('Fix Notification Chime')).toBeInTheDocument();
    expect(screen.getByText('Review Release Checklist')).toBeInTheDocument();

    // Filter Live via compact SelectMenu shows only live running/waiting entries
    fireEvent.click(screen.getByRole('combobox', { name: /Filter threads/i }));
    fireEvent.click(screen.getByRole('option', { name: /Live/i }));
    expect(screen.getByText('Refactor Auth Middleware')).toBeInTheDocument();
    expect(screen.queryByText('Fix Notification Chime')).toBeNull();

    // Stop button cancels a live top-level thread turn
    fireEvent.click(screen.getByRole('button', { name: /Stop Refactor Auth Middleware/i }));
    await waitFor(() => {
      expect(cancelChatTurnMock).toHaveBeenCalledWith('thread-running-no-subs');
    });

    // Return to All and filter by current project (ws-kite) via compact SelectMenu
    fireEvent.click(screen.getByRole('combobox', { name: /Filter threads/i }));
    fireEvent.click(screen.getByRole('option', { name: /^All \(/i }));
    fireEvent.click(screen.getByRole('combobox', { name: /Workspace filter/i }));
    fireEvent.click(screen.getByRole('option', { name: /This project/i }));
    expect(screen.getByText('Refactor Auth Middleware')).toBeInTheDocument();
    expect(screen.queryByText('Fix Notification Chime')).toBeNull();
    fireEvent.click(screen.getByRole('combobox', { name: /Workspace filter/i }));
    fireEvent.click(screen.getByRole('option', { name: /All projects/i }));
    // Zero segmented switch bars live inside AllThreadsAgentsView (all filters use compact SelectMenus)
    expect(view.querySelectorAll('.subagent-inspector__segmented')).toHaveLength(0);

    // Clicking nested subagent card drills into detail stream and Back returns to All Threads
    fireEvent.click(screen.getByRole('button', { name: /Inspect Schema Auditor/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /← All Threads/i })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /← All Threads/i }));
    expect(await screen.findByTestId('all-threads-agents-view')).toBeInTheDocument();

    // Clicking Sub-agents tab lazily loads GlobalSubagentsView with collapsed groups by default
    fireEvent.click(screen.getByRole('tab', { name: /Sub-agents/i }));
    const globalSubagentsView = await screen.findByTestId('global-subagents-view');
    expect(globalSubagentsView).toHaveTextContent('Database Migration');
    expect(screen.queryByText('Schema Auditor')).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: /Expand sub-agents for Database Migration/i }),
    );
    expect(globalSubagentsView).toHaveTextContent('Schema Auditor');

    // Dock summary event emitted with active/unread counts
    expect(dockSummaryEvents.length).toBeGreaterThan(0);
    const lastSummary = dockSummaryEvents[dockSummaryEvents.length - 1].detail;
    expect(lastSummary.runningCount).toBeGreaterThanOrEqual(2);
    expect(lastSummary.unreadCount).toBeGreaterThanOrEqual(3);

    window.removeEventListener('kite:agents-dock-summary', onDockSummary);
  });

  it('navigates cleanly to Agent Chats and Code Mode agent terminals on card click', async () => {
    const now = Date.now();
    setSessionStartedAtMsForTest(now - 60_000);
    listAllAgentChatSummariesMock.mockResolvedValue([
      {
        id: 'agent-thread-99',
        profileId: 'agent-seth',
        title: 'Architecture Review',
        workspaceId: 'ws-kite',
        provider: 'claude',
        status: 'idle',
        unread: true,
        hasContent: true,
        updatedAtUnixMs: now - 1_000,
      },
    ]);
    getActiveAgentTerminalsMock.mockReturnValue([
      {
        sessionId: 'term-codex-7',
        engine: 'codex',
        title: 'Codex',
        who: 'Codex',
        workspaceId: 'ws-api',
        state: 'working',
        latestLine: 'Editing router.ts',
        updatedAt: now - 500,
      },
    ]);

    const selectThreadEvents: CustomEvent[] = [];
    const navModeEvents: CustomEvent[] = [];
    const selectWsEvents: CustomEvent[] = [];
    const focusTermEvents: CustomEvent[] = [];
    const onSelectThread = (e: Event) => selectThreadEvents.push(e as CustomEvent);
    const onNavMode = (e: Event) => navModeEvents.push(e as CustomEvent);
    const onSelectWs = (e: Event) => selectWsEvents.push(e as CustomEvent);
    const onFocusTerm = (e: Event) => focusTermEvents.push(e as CustomEvent);
    window.addEventListener('kite:select-thread', onSelectThread);
    window.addEventListener('kite:navigate-mode', onNavMode);
    window.addEventListener('kite:select-workspace', onSelectWs);
    window.addEventListener('kite:focus-terminal-session', onFocusTerm);

    render(<SubagentInspectorView workspaceId="ws-kite" workspaces={WORKSPACES} />);

    const agentBtn = await screen.findByRole('button', { name: /Architecture Review/i });
    fireEvent.click(agentBtn);
    expect(selectThreadEvents).toHaveLength(1);
    expect(selectThreadEvents[0].detail).toEqual({
      threadId: 'agent-thread-99',
      agentId: 'agent-seth',
      mode: 'agent',
    });

    const termBtn = await screen.findByRole('button', { name: /Codex/i });
    fireEvent.click(termBtn);
    expect(selectWsEvents[0]?.detail).toEqual({ workspaceId: 'ws-api' });
    expect(navModeEvents[0]?.detail).toEqual({ mode: 'code' });
    expect(focusTermEvents[0]?.detail).toEqual({
      sessionId: 'term-codex-7',
      workspaceId: 'ws-api',
    });

    window.removeEventListener('kite:select-thread', onSelectThread);
    window.removeEventListener('kite:navigate-mode', onNavMode);
    window.removeEventListener('kite:select-workspace', onSelectWs);
    window.removeEventListener('kite:focus-terminal-session', onFocusTerm);
  });

  it('auto-selects This Thread when requestedTarget is supplied', async () => {
    loadChatThreadMock.mockResolvedValue(makeLoadedThread('thread-target-1', 'Target Thread'));

    render(
      <SubagentInspectorView
        workspaceId="ws-kite"
        workspaces={WORKSPACES}
        selectedThreadId="thread-target-1"
        requestedTarget={{
          threadId: 'thread-target-1',
          subagentId: 'sub-nested-1',
          mode: 'subagent',
        }}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('subagent-model-hierarchy')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('all-threads-agents-view')).toBeNull();
    expect(listAllSubagentRunsMock).not.toHaveBeenCalled();
  });

  it('caps settled idle threads to 8 when All history is toggled even when they have historical subagent counts', async () => {
    const now = Date.now();
    setSessionStartedAtMsForTest(now);
    const idleThreads: ChatThreadSummary[] = Array.from({ length: 12 }, (_, idx) => ({
      id: `idle-sub-thread-${idx}`,
      title: `Historical Thread ${idx}`,
      workspaceId: 'ws-kite',
      provider: 'claude',
      status: 'idle',
      unread: false,
      hasContent: true,
      subagentCount: 4,
      liveSubagentCount: 0,
      waitingSubagentCount: 0,
      updatedAtUnixMs: now - (idx + 1) * 10_000,
    }));
    listChatSummariesMock.mockResolvedValue(idleThreads);

    render(<SubagentInspectorView workspaceId="ws-kite" workspaces={WORKSPACES} />);
    await screen.findByTestId('all-threads-agents-view');

    expect(await screen.findByTestId('all-threads-agents-empty')).toHaveTextContent(
      'No threads active in this session yet',
    );

    fireEvent.click(screen.getByRole('button', { name: /Show all history \(12\)/i }));

    await waitFor(() => {
      expect(screen.getAllByTestId('all-threads-agent-card')).toHaveLength(8);
    });
    expect(screen.getByRole('button', { name: /Show 4 older threads/i })).toBeInTheDocument();
    expect(listAllSubagentRunsMock).not.toHaveBeenCalled();
  });

  it('starts cleanly empty on fresh boot despite 50 historical DB threads and surfaces an old thread immediately when touched', async () => {
    const now = Date.now();
    setSessionStartedAtMsForTest(now);
    const historicalThreads: ChatThreadSummary[] = Array.from({ length: 50 }, (_, idx) => ({
      id: `hist-thread-${idx}`,
      title: `Old Session Thread ${idx}`,
      workspaceId: 'ws-kite',
      provider: 'claude',
      status: 'idle',
      unread: idx % 5 === 0,
      hasContent: true,
      updatedAtUnixMs: now - (idx + 1) * 3_600_000,
    }));
    listChatSummariesMock.mockResolvedValue(historicalThreads);

    render(<SubagentInspectorView workspaceId="ws-kite" workspaces={WORKSPACES} />);
    await screen.findByTestId('all-threads-agents-view');

    const historyCombo = screen.getByRole('combobox', { name: /Session history scope/i });
    expect(historyCombo).toHaveTextContent(/This session/i);

    expect(await screen.findByTestId('all-threads-agents-empty')).toHaveTextContent(
      'No threads active in this session yet',
    );
    expect(screen.queryAllByTestId('all-threads-agent-card')).toHaveLength(0);

    // Touching/continuing an old thread brings it into This session immediately
    window.dispatchEvent(
      new CustomEvent(SESSION_THREAD_TOUCHED_EVENT, {
        detail: { threadId: 'hist-thread-7' },
      }),
    );

    await waitFor(() => {
      expect(screen.getAllByTestId('all-threads-agent-card')).toHaveLength(1);
    });
    expect(screen.getByText('Old Session Thread 7')).toBeInTheDocument();

    // Toggling All history shows historical threads, and toggling back hides them again
    fireEvent.click(screen.getByRole('combobox', { name: /Session history scope/i }));
    fireEvent.click(screen.getByRole('option', { name: /All history \(49\)/i }));
    await waitFor(() => {
      expect(screen.getAllByTestId('all-threads-agent-card').length).toBeGreaterThan(1);
    });

    fireEvent.click(screen.getByRole('combobox', { name: /Session history scope/i }));
    fireEvent.click(screen.getByRole('option', { name: /This session/i }));
    await waitFor(() => {
      expect(screen.getAllByTestId('all-threads-agent-card')).toHaveLength(1);
    });
    expect(screen.getByText('Old Session Thread 7')).toBeInTheDocument();
  });

  it('keeps a thread observed running in This session visible after it settles to idle', async () => {
    const now = Date.now();
    setSessionStartedAtMsForTest(now + 60_000);

    const runningSummary = {
      id: 'thr-live-settle',
      title: 'Live Then Settled Thread',
      provider: 'claude',
      workspaceId: 'ws-kite',
      status: 'running' as const,
      hasContent: true,
      unread: false,
      createdAtUnixMs: now - 5_000,
      updatedAtUnixMs: now - 5_000,
      lastTurnAtUnixMs: now - 5_000,
      subagentCount: 1,
      liveSubagentCount: 1,
    };

    listChatSummariesMock.mockResolvedValue([runningSummary]);
    listLiveChatRunsMock.mockResolvedValue([
      {
        threadId: 'thr-live-settle',
        runId: 'run-live-1',
        provider: 'claude',
        workspaceId: 'ws-kite',
        title: 'Live Then Settled Thread',
        startedAtUnixMs: now - 5_000,
      },
    ]);

    render(<SubagentInspectorView workspaceId="ws-kite" workspaces={WORKSPACES} />);
    await screen.findByText('Live Then Settled Thread');

    // Now the run finishes and transitions to idle with a timestamp older than sessionStartedAtMs.
    listChatSummariesMock.mockResolvedValue([
      { ...runningSummary, status: 'idle', liveSubagentCount: 0 },
    ]);
    listLiveChatRunsMock.mockResolvedValue([]);

    act(() => {
      window.dispatchEvent(new Event('kite:thread-settled'));
    });
    await waitFor(() => {
      expect(listLiveChatRunsMock).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByText('Live Then Settled Thread')).toBeInTheDocument();
    expect(screen.queryByText('No threads active in this session yet')).not.toBeInTheDocument();
  });

  it('switches All Threads and Global Subagents UI live between English and Spanish', async () => {
    render(<SubagentInspectorView workspaceId="ws-kite" workspaces={WORKSPACES} />);
    await screen.findByTestId('all-threads-agents-view');

    expect(screen.getByRole('tab', { name: /All Threads/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Sub-agents/i })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: /Session history scope/i })).toHaveTextContent(/This session/i);
    expect(screen.getByText('No threads active in this session yet')).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('tab', { name: /Todos los hilos/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Subagentes/i })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: /Alcance del historial de sesión/i })).toHaveTextContent(/Esta sesión/i);
    expect(screen.getByText('Aún no hay hilos activos en esta sesión')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Subagentes/i }));
    expect(await screen.findByText('Aún no hay subagentes en esta sesión')).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });
    expect(screen.getByText('No subagents in this session yet')).toBeInTheDocument();
  });

  it('surfaces standalone Argos subagents in All Threads scope without promoting parented children', async () => {
    const now = Date.now();
    listChatSummariesMock.mockResolvedValue([
      {
        id: 'argos-standalone-1',
        title: 'Inspect CSS Overlap',
        workspaceId: 'ws-kite',
        provider: 'claude',
        status: 'running',
        startedByAgent: true,
        sideChat: true,
        subagentRole: 'Explorer',
        parentThreadId: null,
        hasContent: true,
        createdAtUnixMs: now - 2_000,
        updatedAtUnixMs: now - 500,
      },
      {
        id: 'parent-bound-child-1',
        title: 'Parented Child Worker',
        workspaceId: 'ws-kite',
        provider: 'gemini',
        status: 'running',
        startedByAgent: true,
        sideChat: true,
        subagentRole: 'Worker',
        parentThreadId: 'regular-parent-1',
        hasContent: true,
        createdAtUnixMs: now - 2_000,
        updatedAtUnixMs: now - 500,
      },
    ]);

    render(<SubagentInspectorView workspaceId="ws-kite" workspaces={WORKSPACES} />);
    await screen.findByText(/Explorer: Inspect CSS Overlap/);
    expect(screen.queryByText(/Parented Child Worker/)).not.toBeInTheDocument();
  });
});
