import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { AgentProfile } from '../../../types';
import type { ChatThreadSummary } from '../../sidebar/types';
import {
  publishShellCatalogCache,
  resetAllThreadsAgentsCacheForTest,
} from './allThreadsAgentsCache';
import { useAllThreadsAgents } from './useAllThreadsAgents';
import {
  resetSessionThreadActivityForTest,
  recordSessionThreadActivity,
} from '../../../lib/sessionThreadActivity';

const listChatSummariesMock = vi.fn();
const listAllAgentChatSummariesMock = vi.fn();
const listLiveChatRunsMock = vi.fn();
const listAgentsMock = vi.fn();

vi.mock('../../../lib/ipc/chat', () => ({
  listChatSummaries: (...args: unknown[]) => listChatSummariesMock(...args),
  listAllAgentChatSummaries: (...args: unknown[]) => listAllAgentChatSummariesMock(...args),
  listAgentChatSummaries: vi.fn().mockResolvedValue([]),
  listLiveChatRuns: (...args: unknown[]) => listLiveChatRunsMock(...args),
  listAllSubagentRuns: vi.fn().mockResolvedValue({ runs: [] }),
}));

vi.mock('../../../lib/ipc/agents', () => ({
  listAgents: (...args: unknown[]) => listAgentsMock(...args),
}));

vi.mock('../../../lib/terminalRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/terminalRegistry')>();
  return {
    ...actual,
    getActiveAgentTerminals: () => [],
  };
});

function makeSummary(id: string, title: string, status: ChatThreadSummary['status'] = 'idle'): ChatThreadSummary {
  return {
    id,
    title,
    provider: 'claude',
    workspaceId: 'ws-1',
    status,
    pinned: false,
    unread: false,
    hasContent: true,
    createdAtUnixMs: 1_760_000_000_000,
    updatedAtUnixMs: Date.now(),
  };
}

const SAMPLE_AGENT: AgentProfile = {
  id: 'agent-1',
  name: 'Architect',
  purpose: 'Review architecture',
  engine: 'claude',
  avatar: null,
  createdAtUnixMs: 1_760_000_000_000,
  pinned: false,
  order: 0,
};

describe('useAllThreadsAgents warm SWR hydration and deferred motion refresh', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAllThreadsAgentsCacheForTest();
    resetSessionThreadActivityForTest();
    listChatSummariesMock.mockResolvedValue([]);
    listAllAgentChatSummariesMock.mockResolvedValue([]);
    listLiveChatRunsMock.mockResolvedValue([]);
    listAgentsMock.mockResolvedValue([SAMPLE_AGENT]);
  });

  afterEach(() => {
    resetAllThreadsAgentsCacheForTest();
    resetSessionThreadActivityForTest();
  });

  it('hydrates frame-0 entries synchronously from shell catalog and defers IPCs while deferRefresh is true', async () => {
    const seededSummary = makeSummary('thread-warm-1', 'Warm Seeded Chat', 'running');
    recordSessionThreadActivity(seededSummary.id);
    publishShellCatalogCache([seededSummary], [SAMPLE_AGENT]);

    listChatSummariesMock.mockResolvedValue([seededSummary]);

    const { result, rerender } = renderHook(
      ({ deferRefresh }) => useAllThreadsAgents({ enabled: true, deferRefresh }),
      { initialProps: { deferRefresh: true } },
    );

    // Frame 0: populated immediately with zero loading spinner and zero mid-animation IPCs.
    expect(result.current.loading).toBe(false);
    expect(result.current.entries.map((e) => e.title)).toContain('Warm Seeded Chat');
    expect(listChatSummariesMock).not.toHaveBeenCalled();
    expect(listAllAgentChatSummariesMock).not.toHaveBeenCalled();
    expect(listLiveChatRunsMock).not.toHaveBeenCalled();
    expect(listAgentsMock).not.toHaveBeenCalled();

    // Once dock open slide finishes (deferRefresh -> false), refresh fires in background.
    rerender({ deferRefresh: false });
    await waitFor(() => {
      expect(listChatSummariesMock).toHaveBeenCalledTimes(1);
      expect(listAllAgentChatSummariesMock).toHaveBeenCalledTimes(1);
      expect(listLiveChatRunsMock).toHaveBeenCalledTimes(1);
      expect(listAgentsMock).toHaveBeenCalledTimes(1);
    });
  });

  it('reuses module SWR snapshot on subsequent mounts and skips redundant updates on identical payloads', async () => {
    const summary = makeSummary('thread-swr-1', 'Cached Conversation', 'running');
    recordSessionThreadActivity(summary.id);
    listChatSummariesMock.mockResolvedValue([summary]);

    const first = renderHook(() => useAllThreadsAgents({ enabled: true, deferRefresh: false }));
    await waitFor(() => {
      expect(first.result.current.entries.map((e) => e.title)).toContain('Cached Conversation');
    });
    first.unmount();

    vi.clearAllMocks();
    listChatSummariesMock.mockResolvedValue([{ ...summary }]);
    listAllAgentChatSummariesMock.mockResolvedValue([]);
    listLiveChatRunsMock.mockResolvedValue([]);
    listAgentsMock.mockResolvedValue([{ ...SAMPLE_AGENT }]);

    let renderCount = 0;
    const second = renderHook(() => {
      renderCount += 1;
      return useAllThreadsAgents({ enabled: true, deferRefresh: false });
    });

    // Immediately hydrated from SWR cache without loading state flash.
    expect(second.result.current.loading).toBe(false);
    expect(second.result.current.entries.map((e) => e.title)).toContain('Cached Conversation');

    await waitFor(() => {
      expect(listChatSummariesMock).toHaveBeenCalledTimes(1);
    });
    const settledRenders = renderCount;

    // Triggering another identical refresh should not cause extra React commits.
    await act(async () => {
      await second.result.current.refresh();
    });
    expect(renderCount).toBe(settledRenders);
  });
});
