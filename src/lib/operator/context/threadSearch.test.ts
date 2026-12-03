import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as ipc from '../../ipc';
import {
  searchWorkspaceThreads,
  tokenizeSearchQuery,
} from './threadSearch';

vi.mock('../../ipc', async () => {
  const actual = await vi.importActual<typeof import('../../ipc')>('../../ipc');
  return {
    ...actual,
    isTauriEnvironment: vi.fn(() => true),
    invokeCommand: vi.fn(async () => ({ summaries: [] })),
    listChatSummaries: vi.fn(async () => []),
    listLiveChatRuns: vi.fn(async () => []),
    listAgentProfiles: vi.fn(async () => []),
    listAllSubagentRuns: vi.fn(async () => ({ runs: [], totalCount: 0 })),
    listAgentWorkItems: vi.fn(async () => ({
      agentId: '',
      items: [],
      summary: {
        needsYouCount: 0,
        snoozedCount: 0,
        activeItemCount: 0,
        workingCount: 0,
        waitingCount: 0,
        plannedCount: 0,
        doneCount: 0,
      },
    })),
    loadChatThread: vi.fn(async () => ({ id: '', items: [] })),
  };
});

describe('threadSearch — Fast Fuzzy Thread Identification & Status Filtering (S3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(true);
  });

  it('normalizes accents, stop-words, and STT phonetic "triads" cleanly', () => {
    expect(tokenizeSearchQuery('el triads donde estábamos viendo autenticación')).toEqual([
      'autenticacion',
    ]);
    expect(tokenizeSearchQuery('qué threads están corriendo de voice mode')).toEqual([
      'corriendo',
      'voice',
      'mode',
    ]);
  });

  it('ranks running and needs_you threads first when listing active threads without query', async () => {
    const now = Date.now();
    vi.mocked(ipc.listChatSummaries).mockResolvedValueOnce([
      {
        id: 'th-idle',
        title: 'Docs cleanup',
        workspaceId: 'ws-kite',
        provider: 'grok',
        status: 'idle',
        updatedAtUnixMs: now - 1_000,
      },
      {
        id: 'th-running',
        title: 'Refactor auth tokens',
        workspaceId: 'ws-kite',
        provider: 'claude',
        status: 'running',
        updatedAtUnixMs: now - 40_000,
      },
      {
        id: 'th-needs',
        title: 'Deploy migration check',
        workspaceId: 'ws-kite',
        provider: 'codex',
        status: 'running',
        pendingApproval: { toolName: 'run_migration', reason: 'aplicar migración local' },
        updatedAtUnixMs: now - 90_000,
      },
    ] as any);

    vi.mocked(ipc.listLiveChatRuns).mockResolvedValueOnce([
      {
        runId: 'r-1',
        threadId: 'th-running',
        workspaceId: 'ws-kite',
        provider: 'claude',
        title: 'Refactor auth tokens',
        needsYou: false,
        startedAtUnixMs: now - 40_000,
        nextSequence: 7,
        line: 'Verificando rotación de refresh tokens',
      },
    ] as any);

    const res = await searchWorkspaceThreads({
      workspaceId: 'ws-kite',
      status: 'running',
      includePreview: false,
    });

    expect(res.matches).toHaveLength(2);
    expect(res.matches[0].id).toBe('th-needs');
    expect(res.matches[0].needsYou).toBe(true);
    expect(res.matches[1].id).toBe('th-running');
    expect(res.matches[1].liveLine).toContain('refresh tokens');
    expect(res.spokenSummaryEs).toContain('Deploy migration check');
    expect(res.spokenSummaryEs).not.toContain('th-running');
  });

  it('identifies a thread by topic discussed inside recent messages when the title is generic', async () => {
    const now = Date.now();
    vi.mocked(ipc.listChatSummaries).mockResolvedValueOnce([
      {
        id: 'th-generic-1',
        title: 'Investigación rápida',
        workspaceId: 'ws-kite',
        provider: 'claude',
        status: 'idle',
        hasContent: true,
        updatedAtUnixMs: now - 5_000,
      },
      {
        id: 'th-generic-2',
        title: 'Sesión del martes',
        workspaceId: 'ws-kite',
        provider: 'antigravity',
        status: 'idle',
        hasContent: true,
        updatedAtUnixMs: now - 10_000,
      },
    ] as any);

    const res = await searchWorkspaceThreads({
      workspaceId: 'ws-kite',
      query: 'el hilo donde vimos los permisos de WASAPI',
      includePreview: false,
      loadThreadMessages: async (tid) => {
        if (tid === 'th-generic-2') {
          return [
            { role: 'user', text: 'Revisemos permisos de WASAPI en Windows' },
            {
              role: 'assistant',
              text: 'Confirmado: el error 0x80070005 corresponde a privacidad de micrófono en WASAPI.',
            },
          ];
        }
        return [{ role: 'user', text: 'Limpiar imports de CSS' }];
      },
    });

    expect(res.matches).toHaveLength(1);
    expect(res.matches[0].id).toBe('th-generic-2');
    expect(res.matches[0].matchedSnippet).toContain('WASAPI');
    expect(res.matches[0].lastReplyPreview).toContain('privacidad de micrófono');
    expect(res.spokenSummaryEs).toContain('Sesión del martes');
  });
});
