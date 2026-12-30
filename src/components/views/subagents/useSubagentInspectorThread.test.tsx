import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { resetAppLocaleForTests } from '../../../lib/i18n';
import { SubagentInspectorView } from './SubagentInspectorView';

const getThreadOrchestrationSnapshotMock = vi.fn();
const getThreadSubagentDetailMock = vi.fn();
const getThreadSwarmStateMock = vi.fn();
const listAllSubagentRunsMock = vi.fn();

const tauriListeners = vi.hoisted(
  () => new Map<string, Set<(event: { payload: unknown }) => void>>(),
);

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (name: string, handler: (event: { payload: unknown }) => void) => {
    const handlers = tauriListeners.get(name) ?? new Set();
    handlers.add(handler);
    tauriListeners.set(name, handlers);
    return () => {
      handlers.delete(handler);
    };
  }),
}));

function emitTauriEvent(name: string, payload: unknown) {
  act(() => {
    for (const handler of tauriListeners.get(name) ?? []) handler({ payload });
  });
}

vi.mock('../../../lib/ipc/chat', () => ({
  getThreadOrchestrationSnapshot: (...args: unknown[]) =>
    getThreadOrchestrationSnapshotMock(...args),
  getThreadSubagentDetail: (...args: unknown[]) => getThreadSubagentDetailMock(...args),
  getThreadSwarmState: (...args: unknown[]) => getThreadSwarmStateMock(...args),
  listAllSubagentRuns: (...args: unknown[]) => listAllSubagentRunsMock(...args),
  listChatSummaries: vi.fn(async () => []),
  listAgentChatSummaries: vi.fn(async () => []),
  listAllAgentChatSummaries: vi.fn(async () => []),
  listLiveChatRuns: vi.fn(async () => []),
  cancelChatTurn: vi.fn(async () => undefined),
  sendSubagentMessage: vi.fn(async () => undefined),
  stopSubagentRun: vi.fn(async () => undefined),
  respondChatApproval: vi.fn(async () => undefined),
  swarmPostFromUi: vi.fn(async () => undefined),
  swarmSwitchWorkerModel: vi.fn(async () => undefined),
  swarmKillWorkerFromUi: vi.fn(async () => undefined),
}));

vi.mock('../../../lib/ipc/agents', () => ({
  listAgents: vi.fn(async () => []),
}));

const BASE_RUN = {
  subagentId: 'sub-1',
  parentThreadId: 'thread-blood-1',
  parentToolCallId: 'call-1',
  childThreadId: 'child-1',
  role: 'hunter',
  title: 'Port singleflight and swarm_kv',
  provider: 'antigravity',
  model: 'gemini-helium',
  workspaceMode: 'inherit',
  status: 'running',
  prompt: 'Port target modules.',
  stepCount: 0,
  items: [],
  startedAtUnixMs: 1_700_000_000_000,
  updatedAtUnixMs: 1_700_000_005_000,
};

const SECOND_RUN = {
  ...BASE_RUN,
  subagentId: 'sub-2',
  parentToolCallId: 'call-2',
  childThreadId: 'child-2',
  title: 'Port lossless to Blood',
};

describe('SubagentInspectorView orchestration snapshot metadata', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAppLocaleForTests();
    getThreadSubagentDetailMock.mockResolvedValue(null);
    getThreadSwarmStateMock.mockResolvedValue(null);
    listAllSubagentRunsMock.mockResolvedValue({
      runs: [],
      totalCount: 0,
      activeCount: 0,
      waitingCount: 0,
    });
  });

  afterEach(() => {
    cleanup();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    tauriListeners.clear();
    resetAppLocaleForTests();
  });

  it('hydrates parent title, provider logo, and model label from orchestration snapshot instead of defaulting to claude', async () => {
    getThreadOrchestrationSnapshotMock.mockResolvedValueOnce({
      threadId: 'thread-blood-1',
      title: 'Evaluar portar Kite a Blood',
      provider: 'antigravity',
      model: 'gemini-neon',
      workspaceId: 'ws-kite',
      status: 'running',
      pendingApproval: null,
      subagentRuns: [BASE_RUN, SECOND_RUN],
      swarmState: null,
    });

    render(
      <SubagentInspectorView
        workspaceId="ws-kite"
        selectedThreadId="thread-blood-1"
        requestedTarget={{
          threadId: 'thread-blood-1',
          subagentId: 'sub-1',
          mode: 'subagent',
        }}
      />,
    );

    const hierarchy = await screen.findByTestId('subagent-model-hierarchy');
    expect(hierarchy.textContent).toMatch(/Main:\s*Gemini Neon/i);
    expect(hierarchy.textContent).not.toMatch(/Main:\s*claude/i);

    const parentBtn = screen.getByRole('button', {
      name: /Main Thread:\s*Evaluar portar Kite a Blood/i,
    });
    expect(parentBtn).toBeInTheDocument();

    const logoSrcs = Array.from(document.querySelectorAll('img.brand-logo')).map((el) =>
      el.getAttribute('src'),
    );
    expect(logoSrcs.length).toBeGreaterThan(0);
    expect(logoSrcs.some((src) => src?.includes('claude'))).toBe(false);
    expect(logoSrcs.some((src) => src?.includes('antigravity'))).toBe(true);
  });

  it('never fabricates a claude provider or logo when orchestration snapshot omits metadata', async () => {
    getThreadOrchestrationSnapshotMock.mockResolvedValueOnce({
      threadId: 'thread-legacy-1',
      status: 'running',
      pendingApproval: null,
      subagentRuns: [{ ...BASE_RUN, parentThreadId: 'thread-legacy-1', provider: undefined }],
      swarmState: null,
    });

    render(
      <SubagentInspectorView
        workspaceId="ws-kite"
        selectedThreadId="thread-legacy-1"
        requestedTarget={{
          threadId: 'thread-legacy-1',
          subagentId: 'sub-1',
          mode: 'subagent',
        }}
      />,
    );

    const hierarchy = await screen.findByTestId('subagent-model-hierarchy');
    expect(hierarchy.textContent).not.toMatch(/Main:\s*claude/i);
    const logoSrcs = Array.from(document.querySelectorAll('img.brand-logo')).map((el) =>
      el.getAttribute('src'),
    );
    expect(logoSrcs.some((src) => src?.includes('claude'))).toBe(false);
    expect(logoSrcs.some((src) => src?.includes('antigravity'))).toBe(false);
  });

  it('fills parent metadata cleanly when swarmStateUpdated fires before the snapshot resolves', async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
      invoke: vi.fn(async () => []),
    };
    let resolveSnap!: (value: unknown) => void;
    getThreadOrchestrationSnapshotMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSnap = resolve;
        }),
    );

    render(
      <SubagentInspectorView
        workspaceId="ws-kite"
        selectedThreadId="thread-race-1"
        requestedTarget={{
          threadId: 'thread-race-1',
          subagentId: 'sub-1',
          mode: 'subagent',
        }}
      />,
    );

    await waitFor(() => {
      expect(tauriListeners.get('chat-swarm-event')?.size ?? 0).toBeGreaterThan(0);
    });

    emitTauriEvent('chat-swarm-event', {
      kind: 'swarmStateUpdated',
      threadId: 'thread-race-1',
      swarmState: {
        swarmId: 'swarm-race-1',
        title: 'Race Swarm',
        members: [],
        posts: [],
        channels: [],
      },
    });

    await act(async () => {
      resolveSnap({
        threadId: 'thread-race-1',
        title: 'Evaluar portar Kite a Blood',
        provider: 'antigravity',
        model: 'gemini-neon',
        workspaceId: 'ws-kite',
        status: 'running',
        pendingApproval: null,
        subagentRuns: [
          { ...BASE_RUN, parentThreadId: 'thread-race-1' },
          { ...SECOND_RUN, parentThreadId: 'thread-race-1' },
        ],
        swarmState: {
          swarmId: 'swarm-race-1',
          title: 'Race Swarm',
          members: [],
          posts: [],
          channels: [],
        },
      });
    });

    const hierarchy = await screen.findByTestId('subagent-model-hierarchy');
    expect(hierarchy.textContent).toMatch(/Main:\s*Gemini Neon/i);
    expect(hierarchy.textContent).not.toMatch(/Main:\s*claude/i);
    const parentBtn = screen.getByRole('button', {
      name: /Main Thread:\s*Evaluar portar Kite a Blood/i,
    });
    expect(parentBtn).toBeInTheDocument();
    const logoSrcs = Array.from(document.querySelectorAll('img.brand-logo')).map((el) =>
      el.getAttribute('src'),
    );
    expect(logoSrcs.some((src) => src?.includes('claude'))).toBe(false);
    expect(logoSrcs.some((src) => src?.includes('antigravity'))).toBe(true);
  });
});
