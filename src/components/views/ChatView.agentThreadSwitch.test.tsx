import React, { useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ChatView } from './ChatView';
import { invokeCommand } from '../../lib/ipc';
import {
  CHAT_SUMMARIES_STORAGE_KEY,
  CHAT_THREAD_STORAGE_PREFIX,
  readLastSelectedAgentThread,
  writeLastSelectedAgentThread,
} from './chat/hooks/useChatGridPersistence';
import type { AgentProfile } from '../../types';

vi.mock('../../lib/ipc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/ipc')>();
  return {
    ...actual,
    invokeCommand: vi.fn(),
    isTauriEnvironment: () => true,
    subscribeEvent: vi.fn().mockResolvedValue(() => {}),
    listConnections: vi.fn().mockResolvedValue([]),
  };
});

vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: vi.fn().mockResolvedValue(() => {}),
  }),
}));

vi.mock('./chat.css', () => ({}));
vi.mock('./chat/ChatHome', () => ({ ChatHome: () => null }));
vi.mock('./chat/EffortPicker', () => ({ EffortPicker: () => null }));
vi.mock('./chat/UnifiedDiffView', () => ({ UnifiedDiffView: () => null }));
vi.mock('./chat/ThreadGrid', () => ({ ThreadGrid: () => null }));
vi.mock('../theme/ThemeHeroFigure', () => ({ ThemeHeroFigure: () => null }));
vi.mock('./chat/ChatComposer', () => ({ ChatComposer: () => null }));
vi.mock('./chat/ChatRail', () => ({ ChatRail: () => null }));

vi.mock('./agents/AgentChatShell', () => ({
  AgentChatSurface: (props: {
    selectedId: string | null;
    activeThread: { id: string; title?: string } | null;
    tabs: Array<{ id: string; title?: string }>;
    onSelect: (id: string) => void;
    onArchive: (id: string) => void;
  }) => (
    <div
      data-testid="agent-chat-surface"
      data-selected-id={props.selectedId ?? ''}
      data-active-thread-id={props.activeThread?.id ?? ''}
    >
      {props.tabs.map((tab) => (
        <div key={tab.id}>
          <button
            type="button"
            data-testid={`tab-select-${tab.id}`}
            onClick={() => props.onSelect(tab.id)}
          >
            {tab.title ?? tab.id}
          </button>
          <button
            type="button"
            data-testid={`tab-archive-${tab.id}`}
            onClick={() => props.onArchive(tab.id)}
          >
            archive-{tab.id}
          </button>
        </div>
      ))}
    </div>
  ),
}));

const ARGOS_AGENT: AgentProfile = {
  id: 'argos',
  name: 'Argos',
  engine: 'antigravity',
  purpose: 'Chief orchestrator',
  avatar: null,
  createdAtUnixMs: 1,
  pinned: true,
  order: 0,
  defaultMode: 'fullAccess',
  defaultModel: 'gemini-3-pro',
};

const ORACLE_AGENT: AgentProfile = {
  id: 'oracle',
  name: 'Oracle',
  engine: 'antigravity',
  purpose: 'Secondary agent',
  avatar: null,
  createdAtUnixMs: 2,
  pinned: false,
  order: 1,
  defaultMode: 'fullAccess',
  defaultModel: 'gemini-3-pro',
};

function makeAgentThread(
  id: string,
  title: string,
  extra?: Record<string, unknown>
) {
  return {
    id,
    title,
    provider: 'antigravity',
    mode: 'fullAccess',
    profileId: 'argos',
    status: 'idle',
    items: [{ id: `u-${id}`, kind: 'user', text: `Prompt for ${id}` }],
    createdAtUnixMs: 100,
    updatedAtUnixMs: 200,
    ...extra,
  };
}

interface HarnessControls {
  setThread: (nextId: string | null) => void;
  setAgent: (nextAgentId: string, nextThreadId: string | null) => void;
}

interface ControlledHarnessProps {
  initialAgentId?: string;
  initialThreadId: string | null;
  onParentChange?: (nextId: string | null) => void;
  externalControlRef: React.MutableRefObject<HarnessControls | null>;
}

const MAX_PARENT_SYNC_CALLS = 20;

const ControlledAgentChatHarness: React.FC<ControlledHarnessProps> = ({
  initialAgentId = 'argos',
  initialThreadId,
  onParentChange,
  externalControlRef,
}) => {
  const [selectedAgentId, setSelectedAgentId] = useState<string>(initialAgentId);
  const [selectedAgentThreadId, setSelectedAgentThreadId] = useState<string | null>(
    initialThreadId
  );
  const syncCountRef = useRef(0);

  externalControlRef.current = {
    setThread: (nextId: string | null) => {
      syncCountRef.current = 0;
      setSelectedAgentThreadId(nextId);
    },
    setAgent: (nextAgentId: string, nextThreadId: string | null) => {
      syncCountRef.current = 0;
      setSelectedAgentId(nextAgentId);
      setSelectedAgentThreadId(nextThreadId);
    },
  };

  const renderCountRef = useRef(0);
  renderCountRef.current += 1;
  if (renderCountRef.current > 200) {
    throw new Error(`Harness render loop detected: ${renderCountRef.current}`);
  }

  return (
    <div>
      <div data-testid="parent-agent-id">{selectedAgentId}</div>
      <div data-testid="parent-thread-id">{selectedAgentThreadId ?? ''}</div>
      <ChatView
        workspaceId="ws-1"
        agentId={selectedAgentId}
        agentName={selectedAgentId === 'oracle' ? 'Oracle' : 'Argos'}
        agentEngine="antigravity"
        threadId={selectedAgentThreadId}
        agents={[ARGOS_AGENT, ORACLE_AGENT]}
        onActiveAgentThreadChange={(nextId) => {
          syncCountRef.current += 1;
          onParentChange?.(nextId);
          // Circuit-breaker: prevent an infinite oscillation regression from OOMing Vitest
          if (syncCountRef.current <= MAX_PARENT_SYNC_CALLS) {
            setSelectedAgentThreadId(nextId);
          }
        }}
      />
    </div>
  );
};

describe('ChatView agent thread synchronization (no ping-pong loop)', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('does not ping-pong when parent switches between two cached threads of the same agent', async () => {
    const t1 = makeAgentThread('argos-t1', 'Show Thread');
    const t2 = makeAgentThread('argos-t2', 'Second Thread');

    localStorage.setItem(CHAT_SUMMARIES_STORAGE_KEY, JSON.stringify([t2, t1]));
    localStorage.setItem(`${CHAT_THREAD_STORAGE_PREFIX}argos-t1`, JSON.stringify(t1));
    localStorage.setItem(`${CHAT_THREAD_STORAGE_PREFIX}argos-t2`, JSON.stringify(t2));
    writeLastSelectedAgentThread('argos', 'argos-t2');

    let loadCalls = 0;
    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const tid = (args as { threadId?: string } | undefined)?.threadId;
      if (cmd === 'list_agent_chat_summaries') return { summaries: [t2, t1] };
      if (cmd === 'load_agent_chat_thread') {
        loadCalls += 1;
        if (tid === 'argos-t1') return t1;
        if (tid === 'argos-t2') return t2;
        return null;
      }
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      if (cmd === 'reorder_agent_chat_tabs') return null;
      return null;
    });

    const parentChanges: Array<string | null> = [];
    const externalControlRef: React.MutableRefObject<HarnessControls | null> = {
      current: null,
    };

    render(
      <ControlledAgentChatHarness
        initialThreadId="argos-t2"
        onParentChange={(id) => parentChanges.push(id)}
        externalControlRef={externalControlRef}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('agent-chat-surface').getAttribute('data-selected-id')).toBe(
        'argos-t2'
      );
    });

    parentChanges.length = 0;
    loadCalls = 0;

    // Simulate returning from a project thread and clicking Argos's first thread in the sidebar
    act(() => {
      externalControlRef.current?.setThread('argos-t1');
    });

    await new Promise((r) => setTimeout(r, 80));

    expect(screen.getByTestId('parent-thread-id').textContent).toBe('argos-t1');
    expect(screen.getByTestId('agent-chat-surface').getAttribute('data-selected-id')).toBe(
      'argos-t1'
    );
    expect(screen.getByTestId('agent-chat-surface').getAttribute('data-active-thread-id')).toBe(
      'argos-t1'
    );
    expect(parentChanges).toEqual([]);
    expect(loadCalls).toBe(1);

    // Rapidly switching back and forth settles deterministically every time
    act(() => {
      externalControlRef.current?.setThread('argos-t2');
    });
    act(() => {
      externalControlRef.current?.setThread('argos-t1');
    });
    await new Promise((r) => setTimeout(r, 50));

    expect(screen.getByTestId('parent-thread-id').textContent).toBe('argos-t1');
    expect(screen.getByTestId('agent-chat-surface').getAttribute('data-selected-id')).toBe(
      'argos-t1'
    );
    expect(parentChanges).toEqual([]);
  });

  it('does not overwrite parent selection with stale focused thread while uncached target is loading', async () => {
    const t1 = makeAgentThread('argos-t1', 'Uncached Thread');
    const t2 = makeAgentThread('argos-t2', 'Active Thread');

    localStorage.setItem(`${CHAT_THREAD_STORAGE_PREFIX}argos-t2`, JSON.stringify(t2));
    writeLastSelectedAgentThread('argos', 'argos-t2');

    let resolveT1: ((value: unknown) => void) | null = null;
    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const tid = (args as { threadId?: string } | undefined)?.threadId;
      if (cmd === 'list_agent_chat_summaries') return { summaries: [t2, t1] };
      if (cmd === 'load_agent_chat_thread') {
        if (tid === 'argos-t2') return t2;
        if (tid === 'argos-t1') {
          return await new Promise((resolve) => {
            resolveT1 = resolve;
          });
        }
        return null;
      }
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      if (cmd === 'reorder_agent_chat_tabs') return null;
      return null;
    });

    const parentChanges: Array<string | null> = [];
    const externalControlRef: React.MutableRefObject<HarnessControls | null> = {
      current: null,
    };

    render(
      <ControlledAgentChatHarness
        initialThreadId="argos-t2"
        onParentChange={(id) => parentChanges.push(id)}
        externalControlRef={externalControlRef}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('agent-chat-surface').getAttribute('data-selected-id')).toBe(
        'argos-t2'
      );
    });

    parentChanges.length = 0;

    act(() => {
      externalControlRef.current?.setThread('argos-t1');
    });

    await new Promise((r) => setTimeout(r, 25));

    expect(screen.getByTestId('parent-thread-id').textContent).toBe('argos-t1');
    expect(parentChanges).toEqual([]);

    await act(async () => {
      resolveT1?.(t1);
    });

    await waitFor(() => {
      expect(screen.getByTestId('agent-chat-surface').getAttribute('data-selected-id')).toBe(
        'argos-t1'
      );
    });
    expect(screen.getByTestId('parent-thread-id').textContent).toBe('argos-t1');
    expect(parentChanges).not.toContain('argos-t2');
  });

  it('cancels a superseded in-flight switch when parent switches back to the already-focused thread', async () => {
    const t1 = makeAgentThread('argos-t1', 'Slow Uncached Thread');
    const t2 = makeAgentThread('argos-t2', 'Current Thread');

    localStorage.setItem(`${CHAT_THREAD_STORAGE_PREFIX}argos-t2`, JSON.stringify(t2));
    writeLastSelectedAgentThread('argos', 'argos-t2');

    let resolveT1: ((value: unknown) => void) | null = null;
    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const tid = (args as { threadId?: string } | undefined)?.threadId;
      if (cmd === 'list_agent_chat_summaries') return { summaries: [t2, t1] };
      if (cmd === 'load_agent_chat_thread') {
        if (tid === 'argos-t2') return t2;
        if (tid === 'argos-t1') {
          return await new Promise((resolve) => {
            resolveT1 = resolve;
          });
        }
        return null;
      }
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      if (cmd === 'reorder_agent_chat_tabs') return null;
      return null;
    });

    const externalControlRef: React.MutableRefObject<HarnessControls | null> = {
      current: null,
    };

    render(
      <ControlledAgentChatHarness
        initialThreadId="argos-t2"
        externalControlRef={externalControlRef}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('agent-chat-surface').getAttribute('data-selected-id')).toBe(
        'argos-t2'
      );
    });

    act(() => {
      externalControlRef.current?.setThread('argos-t1');
    });
    await waitFor(() => {
      expect(resolveT1).not.toBeNull();
    });
    act(() => {
      externalControlRef.current?.setThread('argos-t2');
    });

    // Late resolution of argos-t1 must NOT hijack focus away from argos-t2
    await act(async () => {
      resolveT1?.(t1);
    });
    await new Promise((r) => setTimeout(r, 30));

    expect(screen.getByTestId('parent-thread-id').textContent).toBe('argos-t2');
    expect(screen.getByTestId('agent-chat-surface').getAttribute('data-selected-id')).toBe(
      'argos-t2'
    );
  });

  it('syncs resolved initial agent thread back to parent when initial threadId is null', async () => {
    const t1 = makeAgentThread('argos-t1', 'First Thread');

    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const tid = (args as { threadId?: string } | undefined)?.threadId;
      if (cmd === 'list_agent_chat_summaries') return { summaries: [t1] };
      if (cmd === 'load_agent_chat_thread') return tid === 'argos-t1' ? t1 : null;
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      if (cmd === 'reorder_agent_chat_tabs') return null;
      return null;
    });

    const externalControlRef: React.MutableRefObject<HarnessControls | null> = {
      current: null,
    };

    render(
      <ControlledAgentChatHarness
        initialThreadId={null}
        externalControlRef={externalControlRef}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('parent-thread-id').textContent).toBe('argos-t1');
      expect(screen.getByTestId('agent-chat-surface').getAttribute('data-selected-id')).toBe(
        'argos-t1'
      );
    });
  });

  it('reconciles parent selection when initial or post-mount threadId does not exist for this agent', async () => {
    const t1 = makeAgentThread('argos-t1', 'Existing Thread');

    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const tid = (args as { threadId?: string } | undefined)?.threadId;
      if (cmd === 'list_agent_chat_summaries') return { summaries: [t1] };
      if (cmd === 'load_agent_chat_thread') return tid === 'argos-t1' ? t1 : null;
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      if (cmd === 'reorder_agent_chat_tabs') return null;
      return null;
    });

    const parentChanges: Array<string | null> = [];
    const externalControlRef: React.MutableRefObject<HarnessControls | null> = {
      current: null,
    };

    render(
      <ControlledAgentChatHarness
        initialThreadId="deleted-stale-thread"
        onParentChange={(id) => parentChanges.push(id)}
        externalControlRef={externalControlRef}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('parent-thread-id').textContent).toBe('argos-t1');
      expect(screen.getByTestId('agent-chat-surface').getAttribute('data-selected-id')).toBe(
        'argos-t1'
      );
    });

    parentChanges.length = 0;

    // Post-mount selection of a non-existent/foreign thread should cleanly settle back to argos-t1 once
    act(() => {
      externalControlRef.current?.setThread('foreign-or-deleted-thread');
    });

    await waitFor(() => {
      expect(screen.getByTestId('parent-thread-id').textContent).toBe('argos-t1');
      expect(screen.getByTestId('agent-chat-surface').getAttribute('data-selected-id')).toBe(
        'argos-t1'
      );
    });
    expect(parentChanges).toEqual(['argos-t1']);
  });

  it('switches cleanly when clicking agent tabs inside AgentChatSurface', async () => {
    const t1 = makeAgentThread('argos-t1', 'First Thread');
    const t2 = makeAgentThread('argos-t2', 'Second Thread');

    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const tid = (args as { threadId?: string } | undefined)?.threadId;
      if (cmd === 'list_agent_chat_summaries') return { summaries: [t2, t1] };
      if (cmd === 'load_agent_chat_thread') {
        if (tid === 'argos-t1') return t1;
        if (tid === 'argos-t2') return t2;
        return null;
      }
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      if (cmd === 'reorder_agent_chat_tabs') return null;
      return null;
    });

    const parentChanges: Array<string | null> = [];
    const externalControlRef: React.MutableRefObject<HarnessControls | null> = {
      current: null,
    };

    render(
      <ControlledAgentChatHarness
        initialThreadId="argos-t2"
        onParentChange={(id) => parentChanges.push(id)}
        externalControlRef={externalControlRef}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('agent-chat-surface').getAttribute('data-selected-id')).toBe(
        'argos-t2'
      );
    });

    parentChanges.length = 0;

    fireEvent.click(screen.getByTestId('tab-select-argos-t1'));
    await waitFor(() => {
      expect(screen.getByTestId('agent-chat-surface').getAttribute('data-selected-id')).toBe(
        'argos-t1'
      );
    });
    await new Promise((r) => setTimeout(r, 40));
    expect(screen.getByTestId('parent-thread-id').textContent).toBe('argos-t1');
    expect(screen.getByTestId('agent-chat-surface').getAttribute('data-selected-id')).toBe(
      'argos-t1'
    );
    expect(parentChanges).toEqual(['argos-t1']);
  });

  it('does not leak previous agent focused thread into target agent when switching agentId', async () => {
    const argosThread = makeAgentThread('argos-t1', 'Argos Thread', { profileId: 'argos' });
    const oracleThread = makeAgentThread('oracle-t1', 'Oracle Thread', { profileId: 'oracle' });

    localStorage.setItem(`${CHAT_THREAD_STORAGE_PREFIX}argos-t1`, JSON.stringify(argosThread));
    writeLastSelectedAgentThread('argos', 'argos-t1');

    let resolveOracleSummaries: ((value: unknown) => void) | null = null;
    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const a = args as { agentId?: string; threadId?: string } | undefined;
      if (cmd === 'list_agent_chat_summaries') {
        if (a?.agentId === 'argos') return { summaries: [argosThread] };
        if (a?.agentId === 'oracle') {
          return await new Promise((resolve) => {
            resolveOracleSummaries = resolve;
          });
        }
        return { summaries: [] };
      }
      if (cmd === 'load_agent_chat_thread') {
        if (a?.threadId === 'argos-t1') return argosThread;
        if (a?.threadId === 'oracle-t1') return oracleThread;
        return null;
      }
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      if (cmd === 'reorder_agent_chat_tabs') return null;
      return null;
    });

    const parentChanges: Array<string | null> = [];
    const externalControlRef: React.MutableRefObject<HarnessControls | null> = {
      current: null,
    };

    render(
      <ControlledAgentChatHarness
        initialAgentId="argos"
        initialThreadId="argos-t1"
        onParentChange={(id) => parentChanges.push(id)}
        externalControlRef={externalControlRef}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('agent-chat-surface').getAttribute('data-selected-id')).toBe(
        'argos-t1'
      );
    });

    parentChanges.length = 0;

    // Switch to Oracle (uncached, threadId=null)
    act(() => {
      externalControlRef.current?.setAgent('oracle', null);
    });

    await new Promise((r) => setTimeout(r, 25));

    // Must never leak argos-t1 into oracle's selected thread or localStorage
    expect(parentChanges).not.toContain('argos-t1');
    expect(readLastSelectedAgentThread('oracle')).toBeNull();

    await act(async () => {
      resolveOracleSummaries?.({ summaries: [oracleThread] });
    });

    await waitFor(() => {
      expect(screen.getByTestId('parent-thread-id').textContent).toBe('oracle-t1');
      expect(screen.getByTestId('agent-chat-surface').getAttribute('data-selected-id')).toBe(
        'oracle-t1'
      );
    });
    expect(parentChanges).not.toContain('argos-t1');
  });

  it('falls back from an unrequested routine thread to manual thread, but honors explicit routine selection', async () => {
    const routineThread = makeAgentThread('argos-routine-1', 'Morning Routine', {
      routineId: 'rtn-1',
    });
    const manualThread = makeAgentThread('argos-manual-1', 'Manual Chat');

    localStorage.setItem(
      `${CHAT_THREAD_STORAGE_PREFIX}argos-routine-1`,
      JSON.stringify(routineThread)
    );
    localStorage.setItem(
      `${CHAT_THREAD_STORAGE_PREFIX}argos-manual-1`,
      JSON.stringify(manualThread)
    );

    vi.mocked(invokeCommand).mockImplementation(async (cmd, args) => {
      const tid = (args as { threadId?: string } | undefined)?.threadId;
      if (cmd === 'list_agent_chat_summaries') {
        return { summaries: [routineThread, manualThread] };
      }
      if (cmd === 'load_agent_chat_thread') {
        if (tid === 'argos-routine-1') return routineThread;
        if (tid === 'argos-manual-1') return manualThread;
        return null;
      }
      if (cmd === 'list_chat_provider_models') return { models: [] };
      if (cmd === 'list_provider_agents') return { agents: [] };
      if (cmd === 'reorder_agent_chat_tabs') return null;
      return null;
    });

    const parentChanges: Array<string | null> = [];
    const externalControlRef: React.MutableRefObject<HarnessControls | null> = {
      current: null,
    };

    render(
      <ControlledAgentChatHarness
        initialThreadId={null}
        onParentChange={(id) => parentChanges.push(id)}
        externalControlRef={externalControlRef}
      />
    );

    // Without explicit routine selection, should prefer manual thread
    await waitFor(() => {
      expect(screen.getByTestId('parent-thread-id').textContent).toBe('argos-manual-1');
      expect(screen.getByTestId('agent-chat-surface').getAttribute('data-selected-id')).toBe(
        'argos-manual-1'
      );
    });

    parentChanges.length = 0;

    // Explicit external selection of routine thread must stick without bouncing to manual
    act(() => {
      externalControlRef.current?.setThread('argos-routine-1');
    });

    await new Promise((r) => setTimeout(r, 60));

    expect(screen.getByTestId('parent-thread-id').textContent).toBe('argos-routine-1');
    expect(screen.getByTestId('agent-chat-surface').getAttribute('data-selected-id')).toBe(
      'argos-routine-1'
    );
    expect(parentChanges).toEqual([]);
  });
});
