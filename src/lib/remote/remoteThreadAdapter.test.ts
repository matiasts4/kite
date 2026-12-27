import { describe, expect, it } from 'vitest';
import {
  adaptRemoteThreadToExtended,
  extractRemoteDynamicModels,
} from './remoteThreadAdapter';

describe('remoteThreadAdapter', () => {
  const baseHostMeta = {
    nodeId: 'node-vps-1',
    nodeName: 'Ubuntu VPS',
    hostOs: 'linux',
    remoteWorkspaceId: 'ws-remote-kite',
    remoteWorkspaceName: 'kite',
    branch: 'feat/linux-port-and-remote-nodes',
    syncState: 'synced' as const,
    pendingOutboxCount: 0,
  };

  it('projects remote items, streaming delta, pending approvals, and host metadata into ExtendedChatThread', () => {
    const adapted = adaptRemoteThreadToExtended({
      thread: {
        id: 'rthr-1',
        title: 'Build Linux server',
        workspaceId: 'ws-remote-kite',
        provider: 'antigravity',
        model: 'gemini-neon',
        status: 'running',
        truncated: true,
        totalItems: 18,
        earlierTurnIndex: [
          {
            userItemId: 'u0',
            promptText: 'Earlier remote question',
            assistantPreview: 'Earlier remote answer',
            createdAtUnixMs: 1_762_900_000_000,
          },
        ],
        changedFilesSummary: [
          { path: 'src/earlier.ts', additions: 4, deletions: 1 },
          { path: 'src/tail.ts', additions: 2, deletions: 0 },
        ],
        earlierChangedFilesSummary: [
          { path: 'src/earlier.ts', additions: 4, deletions: 1 },
        ],
        items: [
          { id: 'u1', kind: 'user', text: 'Run release build' },
          { id: 'a1', kind: 'assistant', text: 'Building ', streaming: true },
        ],
      },
      summary: null,
      fallbackThreadId: 'rthr-1',
      fallbackTitle: 'Untitled',
      streamingDelta: 'kite-code...',
      pendingApprovals: [
        {
          threadId: 'rthr-1',
          title: 'Restart systemd service',
          approval: {
            approvalId: 'req-42',
            toolName: 'bash',
            title: 'Restart systemd service',
            risk: 'command',
          },
        },
        {
          threadId: 'rthr-other',
          title: 'Unrelated approval',
          approval: {
            approvalId: 'req-other',
            toolName: 'bash',
          },
        },
      ],
      isRunning: true,
      hostMeta: baseHostMeta,
    });

    expect(adapted.id).toBe('rthr-1');
    expect(adapted.title).toBe('Build Linux server');
    expect(adapted.provider).toBe('antigravity');
    expect(adapted.status).toBe('running');
    expect(adapted.hasEarlierItems).toBe(true);
    expect(adapted.totalItemsCount).toBe(18);
    expect(adapted.earlierTurnIndex).toEqual([
      {
        userItemId: 'u0',
        promptText: 'Earlier remote question',
        assistantPreview: 'Earlier remote answer',
        createdAtUnixMs: 1_762_900_000_000,
      },
    ]);
    expect(adapted.changedFilesSummary).toEqual([
      { path: 'src/earlier.ts', additions: 4, deletions: 1 },
      { path: 'src/tail.ts', additions: 2, deletions: 0 },
    ]);
    expect(adapted.earlierChangedFilesSummary).toEqual([
      { path: 'src/earlier.ts', additions: 4, deletions: 1 },
    ]);
    expect(adapted.items).toHaveLength(2);
    expect(adapted.items[1]?.text).toBe('Building kite-code...');
    expect(adapted.pendingApproval?.id).toBe('req-42');
    expect(adapted.pendingApprovals).toHaveLength(1);
    expect(adapted.remoteHost).toEqual(baseHostMeta);
  });

  it('appends a synthetic streaming assistant item when streamingDelta arrives before an assistant message exists', () => {
    const adapted = adaptRemoteThreadToExtended({
      thread: {
        id: 'rthr-2',
        title: 'Fresh turn',
        items: [{ id: 'u1', kind: 'user', text: 'Hello VPS' }],
      },
      summary: null,
      fallbackThreadId: 'rthr-2',
      fallbackTitle: 'Untitled',
      streamingDelta: 'Working on it...',
      pendingApprovals: [],
      isRunning: true,
      hostMeta: baseHostMeta,
    });

    expect(adapted.items).toHaveLength(2);
    expect(adapted.items[1]).toMatchObject({
      kind: 'assistant',
      text: 'Working on it...',
      streaming: true,
    });
  });

  it('falls back to summary metadata and safe defaults when thread detail is still hydrating', () => {
    const adapted = adaptRemoteThreadToExtended({
      thread: null,
      summary: {
        id: 'rthr-3',
        title: 'Cached Summary',
        workspaceId: 'ws-remote-kite',
        provider: 'unknown-provider',
        status: 'waiting',
      },
      fallbackThreadId: 'rthr-3',
      fallbackTitle: 'Untitled',
      streamingDelta: '',
      pendingApprovals: [],
      isRunning: false,
      hostMeta: { ...baseHostMeta, syncState: 'syncing' },
    });

    expect(adapted.title).toBe('Cached Summary');
    expect(adapted.provider).toBe('antigravity');
    expect(adapted.mode).toBe('acceptEdits');
    expect(adapted.status).toBe('waiting');
    expect(adapted.remoteHost?.syncState).toBe('syncing');
  });

  it('extracts provider model options into ModelOption list', () => {
    const models = extractRemoteDynamicModels(
      {
        antigravity: [
          { id: 'gemini-neon', label: 'Gemini Neon' },
          'gemini-helium',
        ],
      },
      'antigravity'
    );
    expect(models).toEqual([
      { id: 'gemini-neon', name: 'Gemini Neon' },
      { id: 'gemini-helium', name: 'gemini-helium' },
    ]);
  });
});
