import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as ipc from '../../../ipc';
import { ctxClient } from '../../context/ctxClient';
import { appOperatorController } from '../../appOperatorController';
import { buildRealtimeSessionInstructions } from '../../voice/realtimeContext';
import { executeLaunchThreadAction } from './launchThread';
import { executeSpawnSubagentAction } from './spawnSubagent';
import {
  executePeekChangesAction,
  executePeekFilesAction,
  executePeekSearchAction,
  executeSearchThreadsAction,
} from './peekWorkspace';
import { resolveTargetWorkspace } from './resolveWorkspace';
import type { TurnContext } from '../../contract';

vi.mock('../../../ipc', async () => {
  const actual = await vi.importActual<typeof import('../../../ipc')>('../../../ipc');
  return {
    ...actual,
    invokeCommand: vi.fn(),
    invokeFlatCommand: vi.fn(),
    isTauriEnvironment: vi.fn(() => true),
    loadChatThread: vi.fn(async () => ({ items: [] })),
    readWorkspaceChanges: vi.fn(),
    readWorkspaceFileDiff: vi.fn(),
    listChatSummaries: vi.fn(async () => []),
    listLiveChatRuns: vi.fn(async () => []),
  };
});

vi.mock('../../context/ctxClient', () => ({
  ctxClient: {
    sharePut: vi.fn(async () => ({ ok: true })),
    readCompact: vi.fn(async () => ({ path: 'src/index.ts', mode: 'full', content: 'export const ok = 1;', source: 'tauri' })),
    outlineSlices: vi.fn(async () => ({
      text: 'export function demo() {}',
      filesProcessed: 1,
      cacheHits: 0,
      diffDeltas: 0,
      rawBytes: 25,
      deliveredBytes: 25,
      elapsedMs: 12,
      source: 'tauri',
    })),
    getProjectPulse: vi.fn(async () => null),
  },
}));

const BASE_CONTEXT: TurnContext = {
  workspaceId: 'ws-kite',
  workspaceName: 'kite',
  workspacePath: 'C:/Proyectos/kite',
  mode: 'thread',
  voiceSessionActive: true,
  boundThreadId: 'thread-voice-1',
  registeredWorkspaces: [
    { id: 'ws-kite', name: 'kite', path: 'C:/Proyectos/kite', isActive: true },
    { id: 'ws-canto', name: 'canto-ui', path: 'C:/Proyectos/canto-ui', isActive: false },
  ],
};

describe('S2 — Cross-project target workspace resolution and delegation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(true);
    vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === 'bootstrap') {
        return {
          workspaces: [
            { id: 'ws-kite', name: 'kite', path: 'C:/Proyectos/kite' },
            { id: 'ws-canto', name: 'canto-ui', path: 'C:/Proyectos/canto-ui' },
          ],
        };
      }
      if (cmd === 'create_general_chat') {
        return { id: 'thread-canto-1' };
      }
      if (cmd === 'dispatch_send') {
        return { status: 'submitted' };
      }
      if (cmd === 'dispatch_run') {
        return { status: 'submitted', threadId: 'sub-canto-1', address: 'thread:sub-canto-1' };
      }
      return {};
    });
  });

  it('resolveTargetWorkspace resolves workspaceQuery to a secondary workspace without switching UI', async () => {
    const selectListener = vi.fn();
    window.addEventListener('kite:select-workspace', selectListener);

    const res = await resolveTargetWorkspace({ workspaceQuery: 'canto' }, BASE_CONTEXT);
    expect(res).toEqual({
      ok: true,
      workspaceId: 'ws-canto',
      workspaceName: 'canto-ui',
      workspacePath: 'C:/Proyectos/canto-ui',
      isCrossProject: true,
    });
    expect(selectListener).not.toHaveBeenCalled();

    window.removeEventListener('kite:select-workspace', selectListener);
  });

  it('resolveTargetWorkspace returns a clear failure listing available workspaces when workspaceQuery matches nothing', async () => {
    const res = await resolveTargetWorkspace({ workspaceQuery: 'nonexistent-proj' }, BASE_CONTEXT);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toBe('workspace_not_found');
      expect(res.summaryEs).toContain('nonexistent-proj');
      expect(res.summaryEs).toContain('kite');
      expect(res.summaryEs).toContain('canto-ui');
      expect(res.availableWorkspaces).toEqual(['kite', 'canto-ui']);
    }
  });

  it('launch_thread delegates to secondary workspace via workspaceQuery without dispatching kite:select-workspace', async () => {
    const selectListener = vi.fn();
    window.addEventListener('kite:select-workspace', selectListener);

    const receipt = await executeLaunchThreadAction(
      {
        type: 'launch_thread',
        workspaceQuery: 'canto-ui',
        provider: 'claude',
        body: 'Inspect shape tokens',
      },
      0,
      BASE_CONTEXT
    );

    expect(receipt.ok).toBe(true);
    const launchData = receipt.data as Record<string, unknown> | undefined;
    expect(launchData?.workspaceId).toBe('ws-canto');
    expect(launchData?.workspaceName).toBe('canto-ui');
    expect(vi.mocked(ipc.invokeCommand)).toHaveBeenCalledWith(
      'create_general_chat',
      expect.objectContaining({ workspaceId: 'ws-canto', provider: 'claude' })
    );
    expect(selectListener).not.toHaveBeenCalled();

    window.removeEventListener('kite:select-workspace', selectListener);
  });

  it('spawn_subagent passes resolved workspaceId and workspacePath to dispatch_run without switching UI', async () => {
    const selectListener = vi.fn();
    window.addEventListener('kite:select-workspace', selectListener);

    const receipt = await executeSpawnSubagentAction(
      {
        type: 'spawn_subagent',
        workspaceQuery: 'canto-ui',
        provider: 'codex',
        mode: 'explore',
        task: 'Check OKLCH palette tests',
      },
      0,
      BASE_CONTEXT
    );

    expect(receipt.ok).toBe(true);
    const spawnData = receipt.data as Record<string, unknown> | undefined;
    expect(spawnData?.workspaceId).toBe('ws-canto');
    expect(spawnData?.workspacePath).toBe('C:/Proyectos/canto-ui');
    expect(vi.mocked(ipc.invokeCommand)).toHaveBeenCalledWith(
      'dispatch_run',
      expect.objectContaining({
        via: 'thread',
        workspaceId: 'ws-canto',
        workspacePath: 'C:/Proyectos/canto-ui',
      })
    );
    expect(selectListener).not.toHaveBeenCalled();

    window.removeEventListener('kite:select-workspace', selectListener);
  });

  it('spawn_subagent via terminal forwards resolved workspaceId to spawnTerminals', async () => {
    const spawnSpy = vi
      .spyOn(appOperatorController, 'spawnTerminals')
      .mockResolvedValue({ success: true, message: 'ok' });

    const receipt = await executeSpawnSubagentAction(
      {
        type: 'spawn_subagent',
        via: 'terminal',
        workspaceQuery: 'canto',
        task: 'Run vitest in canto-ui',
      },
      0,
      BASE_CONTEXT
    );

    expect(receipt.ok).toBe(true);
    expect(spawnSpy).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: 'ws-canto' })
    );
    spawnSpy.mockRestore();
  });

  it('peek_changes, peek_files, peek_search, and search_threads target secondary workspace without switching UI', async () => {
    const selectListener = vi.fn();
    window.addEventListener('kite:select-workspace', selectListener);

    vi.mocked(ipc.readWorkspaceChanges).mockResolvedValue({
      isRepo: true,
      branch: 'main',
      upstream: null,
      workspacePrefix: '',
      files: [],
    });
    vi.mocked(ipc.invokeFlatCommand).mockResolvedValue({
      matches: [{ path: 'packages/tokens/src/index.ts', line: 12, snippet: 'export const obsidian' }],
    });

    const changesReceipt = await executePeekChangesAction(
      { type: 'peek_changes', workspaceQuery: 'canto-ui' },
      0,
      BASE_CONTEXT
    );
    expect(changesReceipt.ok).toBe(true);
    expect(vi.mocked(ipc.readWorkspaceChanges)).toHaveBeenCalledWith('ws-canto');

    const filesReceipt = await executePeekFilesAction(
      { type: 'peek_files', workspaceQuery: 'canto-ui', path: 'packages/tokens/src/index.ts', mode: 'signatures' },
      0,
      BASE_CONTEXT
    );
    expect(filesReceipt.ok).toBe(true);
    expect(vi.mocked(ctxClient.outlineSlices)).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: 'ws-canto' })
    );

    const searchReceipt = await executePeekSearchAction(
      { type: 'peek_search', workspaceQuery: 'canto-ui', query: 'obsidian', kind: 'text' },
      0,
      BASE_CONTEXT
    );
    expect(searchReceipt.ok).toBe(true);
    expect(vi.mocked(ipc.invokeFlatCommand)).toHaveBeenCalledWith(
      'ctx_search',
      expect.objectContaining({ workspaceId: 'ws-canto', query: 'obsidian' })
    );

    const threadsReceipt = await executeSearchThreadsAction(
      { type: 'search_threads', workspaceQuery: 'canto-ui', status: 'all', includePreview: true },
      0,
      BASE_CONTEXT
    );
    expect(threadsReceipt.ok).toBe(true);

    const badSearchReceipt = await executePeekSearchAction(
      { type: 'peek_search', workspaceQuery: 'missing-ws', query: 'obsidian', kind: 'text' },
      0,
      BASE_CONTEXT
    );
    expect(badSearchReceipt.ok).toBe(false);
    expect(badSearchReceipt.error).toBe('workspace_not_found');

    expect(selectListener).not.toHaveBeenCalled();
    window.removeEventListener('kite:select-workspace', selectListener);
  });

  it('buildRealtimeSessionInstructions lists registeredWorkspaces with (active UI) marker', () => {
    const instructions = buildRealtimeSessionInstructions(BASE_CONTEXT, null);
    expect(instructions).toContain('Workspaces registrados:');
    expect(instructions).toContain('kite (active UI) [ws-kite]');
    expect(instructions).toContain('canto-ui [ws-canto]');
    expect(instructions).toContain('workspaceQuery/workspaceId');
  });
});
