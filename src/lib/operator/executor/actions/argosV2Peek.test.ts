import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as ipc from '../../../ipc';
import { ctxClient } from '../../context/ctxClient';
import { upsertSubagentFinding, resetWorkingContextForTests } from '../../context/workingContext';
import {
  executePeekChangesAction,
  executePeekAgentsAction,
  executePeekSearchAction,
  executeReadFindingAction,
  isPeekActionType,
} from './peekWorkspace';
import { executePlan } from '../index';

vi.mock('../../../ipc', () => ({
  isTauriEnvironment: vi.fn(() => true),
  invokeCommand: vi.fn().mockResolvedValue({}),
  invokeFlatCommand: vi.fn().mockResolvedValue({}),
  readWorkspaceChanges: vi.fn(),
  readWorkspaceFileDiff: vi.fn(),
  listAllSubagentRuns: vi.fn(),
  listAgentProfiles: vi.fn(),
  listRoutines: vi.fn(),
  getThreadSwarmState: vi.fn(),
  listChatSummaries: vi.fn(),
  listAgentChatSummaries: vi.fn(),
  searchChatThreads: vi.fn(),
  inspectChatThreadCompact: vi.fn(),
  loadChatThread: vi.fn(),
}));

describe('S1 / T1 — Upgraded peek_changes, peek_agents, peek_search & read_finding', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ctxClient.resetForTests();
    resetWorkingContextForTests();
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(true);
  });

  it('recognizes peek_search and read_finding as ReAct peek action types', () => {
    expect(isPeekActionType('peek_search')).toBe(true);
    expect(isPeekActionType('read_finding')).toBe(true);
  });

  it('peek_changes fetches diff hunks via readWorkspaceFileDiff when includeDiff is true', async () => {
    vi.mocked(ipc.readWorkspaceChanges).mockResolvedValue({
      isRepo: true,
      branch: 'feat/response-thread',
      workspacePrefix: '',
      upstream: null,
      files: [
        {
          path: 'src/lib/operator/contract.ts',
          status: 'modified',
          oldPath: null,
          staged: false,
          unstaged: true,
        },
        {
          path: 'src/App.tsx',
          status: 'modified',
          oldPath: null,
          staged: false,
          unstaged: true,
        },
      ],
    });
    vi.mocked(ipc.readWorkspaceFileDiff).mockResolvedValue({
      truncated: false,
      lines: [
        { kind: 'hunk', oldNumber: null, newNumber: null, text: '@@ -10,2 +10,4 @@' },
        { kind: 'removed', oldNumber: 10, newNumber: null, text: 'const oldFlag = false;' },
        { kind: 'added', oldNumber: null, newNumber: 10, text: 'const newFlag = true;' },
        { kind: 'added', oldNumber: null, newNumber: 11, text: 'export const version = 2;' },
      ],
    });

    const receipt = await executePeekChangesAction(
      { type: 'peek_changes', includeDiff: true, path: 'contract.ts' },
      0,
      { workspaceId: 'ws-1' }
    );

    expect(receipt.ok).toBe(true);
    expect(ipc.readWorkspaceFileDiff).toHaveBeenCalledWith(
      'ws-1',
      'src/lib/operator/contract.ts',
      false
    );
    const data = receipt.data as any;
    expect(data.diffs).toHaveLength(1);
    expect(data.diffs[0]).toMatchObject({
      path: 'src/lib/operator/contract.ts',
      added: 2,
      removed: 1,
    });
    expect(data.diffs[0].hunks).toContain('@@ -10,2 +10,4 @@');
  });

  it('peek_agents refreshes live subagents, autonomous agents, routines, and swarm state via IPC', async () => {
    vi.mocked(ipc.listAllSubagentRuns).mockResolvedValue({
      totalCount: 1,
      activeCount: 1,
      waitingCount: 0,
      runs: [
        {
          threadId: 'thread-parent',
          threadTitle: 'Parent',
          run: {
            subagentId: 'child-1',
            childThreadId: 'child-1',
            parentThreadId: 'thread-parent',
            parentToolCallId: 'tc-1',
            role: 'Explorer',
            provider: 'claude',
            status: 'running',
            prompt: 'Audit files',
            stepCount: 1,
            items: [],
            startedAtUnixMs: 1000,
            updatedAtUnixMs: 2000,
          },
        },
      ],
    });
    vi.mocked(ipc.listAgentProfiles).mockResolvedValue([
      { id: 'agent-1', name: 'Nova', engine: 'claude', status: 'idle' } as any,
    ]);
    vi.mocked(ipc.listRoutines).mockResolvedValue({
      schemaVersion: 1,
      routines: [
        { id: 'rot-1', agentId: 'agent-1', name: 'Nightly Audit', enabled: true } as any,
      ],
      agentRevisions: [{ agentId: 'agent-1', revision: '0'.repeat(64) }],
      runNowAvailability: { available: true, reason: '' },
    });
    vi.mocked(ipc.getThreadSwarmState).mockResolvedValue({
      title: 'Core Swarm',
      members: [{ name: 'worker-1', status: 'working' }],
    } as any);

    const receipt = await executePeekAgentsAction(
      { type: 'peek_agents', scope: 'all' },
      0,
      { workspaceId: 'ws-1', boundThreadId: 'thread-parent' }
    );

    expect(receipt.ok).toBe(true);
    const data = receipt.data as any;
    expect(data.liveRefreshed).toBe(true);
    expect(data.subagents).toHaveLength(1);
    expect(data.subagents[0].role).toBe('Explorer');
    expect(data.autonomousAgents).toHaveLength(1);
    expect(data.autonomousAgents[0].name).toBe('Nova');
    expect(data.routinesCount).toBe(1);
    expect(data.swarmTitle).toBe('Core Swarm');
    expect(receipt.summaryEs).toContain('1 subagentes');
    expect(receipt.summaryEs).toContain('1 rutinas');
  });

  it('peek_search queries ctx_search / fallback files and returns bounded matches', async () => {
    vi.mocked(ipc.invokeFlatCommand).mockImplementation(async (cmd: string) => {
      if (cmd === 'ctx_search') {
        return {
          matches: [
            {
              path: 'src/lib/operator/contract.ts',
              line: 120,
              snippet: 'export const PeekSearchActionSchema = ...',
            },
          ],
        };
      }
      return {};
    });

    const res = await executePlan(
      {
        strategy: 'llm',
        actions: [
          {
            type: 'peek_search',
            query: 'PeekSearchActionSchema',
            kind: 'symbol',
            limit: 5,
          },
        ],
      },
      { workspaceId: 'ws-1' }
    );

    expect(res.overallSuccess).toBe(true);
    expect(res.receipts[0].type).toBe('peek_search');
    const data = res.receipts[0].data as any;
    expect(data.matches).toHaveLength(1);
    expect(data.matches[0].path).toBe('src/lib/operator/contract.ts');
    expect(ipc.invokeFlatCommand).toHaveBeenCalledWith(
      'ctx_search',
      expect.objectContaining({
        query: 'PeekSearchActionSchema',
        kind: 'symbol',
        limit: 5,
        workspaceId: 'ws-1',
      })
    );

    // Fallback search when Tauri is unavailable
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(false);
    ctxClient.registerFallbackFileContent(
      'src/example.ts',
      'export function runSampleCheck() {\n  return true;\n}'
    );
    const fallbackReceipt = await executePeekSearchAction(
      { type: 'peek_search', query: 'runSampleCheck', kind: 'text', limit: 5 },
      0,
      {}
    );
    expect(fallbackReceipt.ok).toBe(true);
    expect((fallbackReceipt.data as any).matches[0].path).toBe('src/example.ts');
  });

  it('read_finding retrieves compressed artifacts from CcrStore, SharedContext, or WorkingContext', async () => {
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(false);
    const hash = ctxClient.ccrStoreLocal('Linea 1 hallazgo\nLinea 2 detalle crítico');

    const ccrRes = await executePlan(
      {
        strategy: 'llm',
        actions: [{ type: 'read_finding', hashOrThreadId: `<<ccr:${hash}>>` }],
      },
      { boundThreadId: 'thread-1' }
    );

    expect(ccrRes.overallSuccess).toBe(true);
    expect(ccrRes.receipts[0].type).toBe('read_finding');
    expect((ccrRes.receipts[0].data as any).content).toContain('Linea 2 detalle crítico');

    upsertSubagentFinding('thread-1', {
      subagentId: 'child-42',
      role: 'Auditor',
      status: 'completed',
      taskSummary: 'Revisar hook.rs',
      findingsSummary: 'El guardia de estado rechazó mensajes tras settled.',
    });

    const wcReceipt = await executeReadFindingAction(
      { type: 'read_finding', hashOrThreadId: 'child-42' },
      0,
      { boundThreadId: 'thread-1' }
    );
    expect(wcReceipt.ok).toBe(true);
    expect((wcReceipt.data as any).content).toContain('guardia de estado');
  });

  it('S8: read_finding dispatch_read fallback passes address and unique read id', async () => {
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(true);
    vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === 'dispatch_read') {
        return { text: 'Salida real desde dispatch_read' };
      }
      return {};
    });

    const receipt = await executeReadFindingAction(
      { type: 'read_finding', hashOrThreadId: 'child-live-9' },
      0,
      { boundThreadId: 'thread-1' }
    );

    expect(receipt.ok).toBe(true);
    expect((receipt.data as any).content).toContain('Salida real desde dispatch_read');
    const readCall = vi.mocked(ipc.invokeCommand).mock.calls.find(([cmd]) => cmd === 'dispatch_read');
    expect(readCall).toBeTruthy();
    expect(readCall![1]).toEqual(
      expect.objectContaining({
        id: expect.stringMatching(/^read-/),
        address: 'thread:child-live-9',
      })
    );
    expect(readCall![1]).not.toHaveProperty('target');

    // Cross-workspace shareGet isolation: ws-beta project finding must NOT leak to ws-alpha read_finding
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(false);
    await ctxClient.sharePut('finding:child-secret', 'Secreto de Beta', {
      scope: 'project',
      scopeId: 'ws-beta',
    });
    const alphaRead = await executeReadFindingAction(
      { type: 'read_finding', hashOrThreadId: 'child-secret' },
      0,
      { workspaceId: 'ws-alpha' }
    );
    expect(alphaRead.ok).toBe(false);
    const betaRead = await executeReadFindingAction(
      { type: 'read_finding', hashOrThreadId: 'child-secret' },
      0,
      { workspaceId: 'ws-beta' }
    );
    expect(betaRead.ok).toBe(true);
    expect((betaRead.data as any).content).toBe('Secreto de Beta');
  });

  it('executeInspectThreadAction resolves by query, stores CCR + sharePut finding, and emits voice-safe summary', async () => {
    const { executeInspectThreadAction, executePeekFilesAction } = await import('./peekWorkspace');

    const rawUuid = '99999999-8888-4777-8666-555555555555';
    vi.mocked(ipc.listChatSummaries).mockResolvedValueOnce([
      {
        id: rawUuid,
        title: 'Webhook Signature Fix',
        status: 'pendingApproval',
        provider: 'claude',
        workspaceId: 'ws-kite',
      } as any,
    ]);
    vi.mocked(ipc.searchChatThreads).mockResolvedValueOnce({
      query: 'Webhook Signature Fix',
      matches: [
        {
          threadId: rawUuid,
          title: 'Webhook Signature Fix',
          status: 'pendingApproval',
          provider: 'claude',
          workspaceId: 'ws-kite',
          score: 100,
        } as any,
      ],
    });
    vi.mocked(ipc.inspectChatThreadCompact).mockResolvedValueOnce({
      ok: true,
      threadId: rawUuid,
      title: 'Webhook Signature Fix',
      status: 'pendingApproval',
      provider: 'claude',
      model: 'claude-sonnet-4',
      workspaceId: 'ws-kite',
      pendingApproval: { title: 'Approve run_command' },
      pendingUserInput: null,
      needsYou: true,
      totalItems: 2,
      recentTurns: [{ role: 'user', text: 'Why did webhook fail?' }],
      failedTools: [{ name: 'run_command', summary: 'cargo test', error: 'exit 1' }],
      activeTools: [],
      subagentRuns: [],
      fullDigest: 'Thread: Webhook Signature Fix (pendingApproval)\nFailed Tools:\n- run_command: exit 1',
    });

    const receipt = await executeInspectThreadAction(
      { type: 'inspect_thread', query: 'Webhook Signature Fix' },
      0,
      { workspaceId: 'ws-kite' }
    );

    expect(receipt.ok).toBe(true);
    expect(receipt.spokenSummaryEs).toContain('Webhook Signature Fix');
    expect(receipt.spokenSummaryEs).not.toContain(rawUuid);
    const data = receipt.data as Record<string, any>;
    expect(data.ccrHash).toBeTruthy();
    expect(data.shareKey).toBe(`finding:${rawUuid}`);
    const shared = await ctxClient.shareGet(`finding:${rawUuid}`, { scope: 'project', scopeId: 'ws-kite' });
    expect(shared).toContain('Webhook Signature Fix');

    const outlineSpy = vi.spyOn(ctxClient, 'outlineSlices').mockResolvedValueOnce({
      text: '=== src/a.ts ===\nexport function a() {}',
      filesProcessed: 2,
      cacheHits: 1,
      diffDeltas: 0,
      rawBytes: 120,
      deliveredBytes: 38,
      elapsedMs: 4,
      source: 'fallback',
    });

    const peekReceipt = await executePeekFilesAction(
      { type: 'peek_files', paths: ['src/a.ts', 'src/b.ts'], mode: 'signatures' },
      0,
      { workspaceId: 'ws-kite' }
    );
    expect(peekReceipt.ok).toBe(true);
    expect(outlineSpy).toHaveBeenCalledTimes(1);
    expect((peekReceipt.data as any).filesProcessed).toBe(2);
    outlineSpy.mockRestore();
  });
});
