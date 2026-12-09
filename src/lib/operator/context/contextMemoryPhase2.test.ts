import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  buildEnrichedTurnContext,
  filterTerminalsForWorkspace,
  filterThreadsForWorkspace,
  formatWorkspaceRosterForPrompt,
  resetWorkspaceSnapshotCacheForTests,
} from './workspaceSnapshot';
import * as ipc from '../../ipc';
import { ctxClient } from './ctxClient';
import {
  loadWorkspaceEpisodicMemory,
  recordDelegation,
  reconcileDelegationsWithContext,
  formatEpisodicMemoryForPrompt,
  saveSessionClosureSummary,
  resetEpisodicMemoryCacheForTests,
} from './episodicMemory';
import { buildOperatorSystemPrompt } from '../planner/prompt';
import {
  findSubagentFindingInWorkingContext,
  formatWorkingContextForPrompt,
  getSessionWorkingContext,
  GLOBAL_WORKING_CONTEXT_SCOPE,
  MAX_ACTIONABLE_DIGEST_CHARS,
  resetWorkingContextForTests,
  resolveWorkingContextScopeKey,
  upsertSubagentFinding,
} from './workingContext';
import { saveZedMemoryNotes, saveOperatorConfig, DEFAULT_OPERATOR_CONFIG } from '../operatorConfig';
import { consultChats, type ChatIndexEntry } from '../chatIndex';
import { executeNarrateAction } from '../executor/actions/narrate';
import * as terminalRegistry from '../../terminalRegistry';

describe('SETH Voice Mode — Phase 2 (Workspace Isolation, Unified Inspection, Episodic Memory & Temporal Recall)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetWorkspaceSnapshotCacheForTests();
    resetEpisodicMemoryCacheForTests();
    resetWorkingContextForTests();
    vi.restoreAllMocks();
  });

  it('S5: strictly isolates terminals, threads, and local notes to the active workspace without leaking orphan/foreign items', () => {
    const terminals = [
      { sessionId: 't-a', workspaceId: 'ws-alpha', who: 'Nova' },
      { sessionId: 't-b', workspaceId: 'ws-beta', who: 'Orion' },
      { sessionId: 't-orphan', workspaceId: null, who: 'Ghost' },
    ];
    expect(filterTerminalsForWorkspace(terminals, 'ws-alpha').map((t) => t.who)).toEqual(['Nova']);

    const chats: any[] = [
      { id: 'c-a', title: 'Auth alpha', workspaceId: 'ws-alpha', provider: 'claude', status: 'running', updatedAtUnixMs: 200 },
      { id: 'c-b', title: 'Billing beta', workspaceId: 'ws-beta', provider: 'grok', status: 'idle', updatedAtUnixMs: 300 },
      { id: 'c-null', title: 'Unscoped', workspaceId: null, provider: 'codex', status: 'idle', updatedAtUnixMs: 400 },
    ];
    expect(filterThreadsForWorkspace(chats, 'ws-alpha').map((c) => c.id)).toEqual(['c-a']);

    saveZedMemoryNotes([
      { id: 'n1', content: 'Nota exclusiva de Alpha', createdAt: '2026-11-20', workspace: 'ws-alpha' },
      { id: 'n2', content: 'Nota secreta de Beta', createdAt: '2026-11-20', workspace: 'ws-beta' },
      { id: 'n3', content: 'Nota global compartida', createdAt: '2026-11-20' },
    ]);

    const prompt = buildOperatorSystemPrompt({
      workspaceId: 'ws-alpha',
      workspaceName: 'Alpha',
      mode: 'thread',
      activeTerminals: [{ sessionId: 't-a', who: 'Nova', engine: 'claude', state: 'working' }],
      activeThreads: [{ id: 'c-a', title: 'Auth alpha', provider: 'claude', status: 'running', updatedAtUnixMs: 200 }],
      activeSubagents: [{ id: 's-a', role: 'ODD Planner', provider: 'antigravity', status: 'running', updatedAtUnixMs: 250 }],
      autonomousAgents: [{ id: 'ag-1', name: 'Security Auditor', engine: 'claude', status: 'idle' }],
    });

    expect(prompt).toContain('Nota exclusiva de Alpha');
    expect(prompt).toContain('Nota global compartida');
    expect(prompt).not.toContain('Nota secreta de Beta');
    expect(prompt).toContain('Auth alpha');
    expect(prompt).toContain('ODD Planner');
    expect(prompt).toContain('Security Auditor');
    expect(prompt).not.toContain('Billing beta');
  });

  it('S4/S5: wires configured Argos persona identity and concise roster into buildOperatorSystemPrompt', () => {
    saveOperatorConfig({
      ...DEFAULT_OPERATOR_CONFIG,
      persona: {
        ...DEFAULT_OPERATOR_CONFIG.persona,
        name: 'Argos',
        builderCallMe: 'Alan',
        tone: 'direct',
        standingInstructions: 'Priorizar arquitectura limpia.',
      },
    });

    const prompt = buildOperatorSystemPrompt({
      workspaceId: 'ws-kite',
      workspaceName: 'kite',
      gitBranch: 'feat/response-thread',
      mode: 'thread',
    });

    expect(prompt).toContain('Eres Argos');
    expect(prompt).toContain('Alan');
    expect(prompt).toContain('feat/response-thread');
    expect(prompt).toContain('Priorizar arquitectura limpia.');
  });

  it('S5/S6: executeNarrateAction inspects subagents, autonomous agents, threads, and delegation ledger when target is not a PTY terminal', async () => {
    vi.spyOn(terminalRegistry, 'getActiveAgentTerminals').mockReturnValue([]);

    // 1. Subagent named Nova
    const subReceipt = await executeNarrateAction({ target: 'Nova' }, 0, {
      workspaceId: 'ws-kite',
      activeSubagents: [
        { id: 'sub-1', role: 'Nova', provider: 'antigravity', status: 'running', updatedAtUnixMs: 1000 },
      ],
    });
    expect(subReceipt.ok).toBe(true);
    expect(subReceipt.summaryEs).toMatch(/subagente Nova.*trabajando activamente/i);

    // 2. Autonomous Agent named Security Auditor
    const agentReceipt = await executeNarrateAction({ target: 'Security Auditor' }, 0, {
      workspaceId: 'ws-kite',
      autonomousAgents: [
        { id: 'ag-1', name: 'Security Auditor', engine: 'claude', status: 'waiting' },
      ],
    });
    expect(agentReceipt.ok).toBe(true);
    expect(agentReceipt.summaryEs).toMatch(/agente autónomo Security Auditor.*esperando tu confirmación/i);

    // 3. Reconciled delegation ledger entry
    await recordDelegation('ws-kite', {
      kind: 'thread',
      name: 'Migración Auth',
      provider: 'claude',
      resourceId: 'thr-99',
      taskSummary: 'Migrar tokens OAuth',
      status: 'completed',
      outcomeSummary: 'Tests en verde',
    });
    const ledgerReceipt = await executeNarrateAction({ target: 'Migración Auth' }, 0, {
      workspaceId: 'ws-kite',
    });
    expect(ledgerReceipt.ok).toBe(true);
    expect(ledgerReceipt.summaryEs).toMatch(/Migración Auth.*ya terminó su tarea/i);
  });

  it('S6: persists workspace episodic memory across sessions and reconciles stale delegations with live state', async () => {
    const now = 1_750_000_000_000;
    await recordDelegation('ws-alpha', {
      kind: 'terminal',
      name: 'Nova',
      provider: 'claude',
      resourceId: 'sess-nova',
      taskSummary: 'Correr suite de integración',
      status: 'running',
      createdAt: now - 30 * 60 * 60 * 1000,
      updatedAt: now - 26 * 60 * 60 * 1000,
    });

    await saveSessionClosureSummary('ws-alpha', 'ses-yesterday', [
      {
        turnId: 't1',
        userPrompt: 'Lanza un hilo para refactorizar audio',
        source: 'voz',
        reply: 'Hilo creado.',
        receipts: [{ actionIdx: 0, type: 'launch_thread', ok: true, summaryEs: 'Hilo de refactor de audio creado.' }],
        createdAt: now - 24 * 60 * 60 * 1000,
      },
    ]);

    // Simulate reload (clear in-memory cache; read back from workspace-scoped persistence)
    resetEpisodicMemoryCacheForTests();
    const reloadedAlpha = await loadWorkspaceEpisodicMemory('ws-alpha');
    const reloadedBeta = await loadWorkspaceEpisodicMemory('ws-beta');

    expect(reloadedAlpha.delegations).toHaveLength(1);
    expect(reloadedAlpha.sessions).toHaveLength(1);
    expect(reloadedBeta.delegations).toHaveLength(0);
    expect(reloadedBeta.sessions).toHaveLength(0);

    // Reconcile against live context where terminal Nova already closed -> status transitions to completed!
    const reconciled = reconcileDelegationsWithContext(reloadedAlpha.delegations, {
      workspaceId: 'ws-alpha',
      activeTerminals: [],
    });
    expect(reconciled[0].status).toBe('completed');

    const promptBlock = formatEpisodicMemoryForPrompt(reloadedAlpha, { workspaceId: 'ws-alpha', activeTerminals: [] }, now);
    expect(promptBlock).toContain('MEMORIA EPISÓDICA DEL PROYECTO ACTUAL');
    expect(promptBlock).toContain('Nova (completed, ayer)');
    expect(promptBlock).toContain('Hilo de refactor de audio creado');
  });

  it('S6: consultChats resolves "continúa lo de ayer" to yesterday session without reading other chats', async () => {
    const now = 1_750_000_000_000;
    const HOUR = 60 * 60 * 1000;
    const entries: ChatIndexEntry[] = [
      { id: 'c-old', title: 'Setup inicial', cli: 'claude', updatedAtUnixMs: now - 120 * HOUR },
      { id: 'c-yesterday', title: 'Refactor voz SETH', cli: 'antigravity', updatedAtUnixMs: now - 22 * HOUR },
      { id: 'c-now', title: 'Chat actual', cli: 'grok', updatedAtUnixMs: now - 1 * HOUR },
    ];
    const readIds: string[] = [];
    const reader = {
      read(id: string) {
        readIds.push(id);
        return `Contenido de ${id}`;
      },
    };

    const res = await consultChats('continúa lo de ayer', { entries }, reader, { nowMs: now });
    expect(res.kind).toBe('read');
    expect(readIds).toEqual(['c-yesterday']);
    if (res.kind === 'read') {
      expect(res.entry.id).toBe('c-yesterday');
    }
  });

  it('S5: formatWorkspaceRosterForPrompt keeps output compact and strictly bounded', () => {
    const roster = formatWorkspaceRosterForPrompt({
      workspaceId: 'ws-1',
      activeTerminals: Array.from({ length: 12 }, (_, i) => ({
        sessionId: `s-${i}`,
        who: `Agent${i}`,
        engine: 'claude',
        state: 'working',
      })),
    });
    expect(roster).toContain('Terminales activas en este proyecto (8):');
    expect(roster).not.toContain('Agent9');
  });

  it('S4/S5: scopes project ctxClient shares cleanly and exposes bounded getProjectPulse API', async () => {
    ctxClient.resetForTests();
    await ctxClient.sharePut('brief:1', 'Alpha ctx', { scope: 'project', scopeId: 'ws-alpha' });
    await ctxClient.sharePut('brief:1', 'Beta ctx', { scope: 'project', scopeId: 'ws-beta' });

    const alphaVal = await ctxClient.shareGet('brief:1', { scope: 'project', scopeId: 'ws-alpha' });
    const betaVal = await ctxClient.shareGet('brief:1', { scope: 'project', scopeId: 'ws-beta' });
    expect(alphaVal).toBe('Alpha ctx');
    expect(betaVal).toBe('Beta ctx');
    expect(typeof ctxClient.getProjectPulse).toBe('function');

    // Enriched TurnContext picks up configured orchestrator/worker tiers + projectPulse and invalidates on settings change
    vi.spyOn(ipc, 'isTauriEnvironment').mockReturnValue(true);
    let activeOrchModel = 'orch-v1';
    vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd: string) => {
      if (cmd === 'get_subagent_settings') {
        return {
          settings: {
            stack: [{ provider: 'grok', model: 'worker-stack-1', effort: 'low', enabled: true }],
            defaultDelegation: { provider: 'grok', model: 'worker-stack-1', effort: 'low' },
            defaultOrchestrator: { provider: 'antigravity', model: activeOrchModel, effort: 'high' },
            overridePolicy: 'ask',
          },
        } as any;
      }
      return [] as any;
    });
    const flatSpy = vi.spyOn(ipc, 'invokeFlatCommand').mockImplementation(async (cmd: string) => {
      if (cmd === 'ctx_project_pulse') {
        return {
          summary: 'ODD: demo (1/2) | Commits: abc123 init',
          oddSpecs: [{ slug: 'demo', done: 1, total: 2 }],
          recentCommits: ['abc123 init'],
          dirtyDirs: [],
          sharedKeys: ['brief:1'],
          tokenCount: 14,
        } as any;
      }
      return {} as any;
    });

    const ctx1 = await buildEnrichedTurnContext('thread', 'ws-alpha');
    expect(ctx1.configuredOrchestrator?.model).toBe('orch-v1');
    expect(ctx1.configuredWorker?.model).toBe('worker-stack-1');
    expect(ctx1.projectPulse).toContain('ODD: demo (1/2)');

    activeOrchModel = 'orch-v2';
    window.dispatchEvent(new CustomEvent('kite:subagent-settings-changed'));
    const ctx2 = await buildEnrichedTurnContext('thread', 'ws-alpha');
    expect(ctx2.configuredOrchestrator?.model).toBe('orch-v2');
    expect(flatSpy).toHaveBeenCalledWith(
      'ctx_project_pulse',
      expect.objectContaining({ workspaceId: 'ws-alpha', maxTokens: 200 })
    );
  });

  it('S3: clamps actionableDigest <= 450 chars, preserves existing digest/ccrHash, formats prompt, and resolves companion/global scope keys', () => {
    expect(resolveWorkingContextScopeKey('thr-1', 'ws-1')).toBe('thr-1');
    expect(resolveWorkingContextScopeKey('', 'ws-1')).toBe('companion:ws-1');
    expect(resolveWorkingContextScopeKey(null, null)).toBe(GLOBAL_WORKING_CONTEXT_SCOPE);

    const longDigest = `Error TS2322 in src/lib/operator/voice/zedVoice.ts: ${'detail '.repeat(80)}`;
    upsertSubagentFinding('companion:ws-1', {
      subagentId: 'sub-long-1',
      role: 'Explorer',
      status: 'completed',
      mode: 'explore',
      taskSummary: 'Audit voice reconnect',
      findingsSummary: 'Se encontró un error de tipos en el módulo de voz.',
      actionableDigest: longDigest,
      ccrHash: '<<ccr:deadbeef>>',
      updatedAt: 1000,
    });

    const wc = getSessionWorkingContext('companion:ws-1');
    expect(wc.findings).toHaveLength(1);
    expect(wc.findings[0].actionableDigest!.length).toBeLessThanOrEqual(MAX_ACTIONABLE_DIGEST_CHARS);
    expect(wc.findings[0].ccrHash).toBe('deadbeef');

    // Empty overwrites must preserve existing actionableDigest and ccrHash
    upsertSubagentFinding('companion:ws-1', {
      subagentId: 'sub-long-1',
      role: 'Explorer',
      status: 'completed',
      taskSummary: 'Audit voice reconnect',
      actionableDigest: '   ',
      ccrHash: '',
      updatedAt: 2000,
    });
    const updated = getSessionWorkingContext('companion:ws-1').findings[0];
    expect(updated.actionableDigest).toContain('zedVoice.ts');
    expect(updated.ccrHash).toBe('deadbeef');

    // Global/companion fallback lookup without boundThreadId
    const found = findSubagentFindingInWorkingContext(null, 'sub-long-1', 'ws-1');
    expect(found?.subagentId).toBe('sub-long-1');

    // Prompt rendering includes actionableDigest + <<ccr:HASH>> within MAX_PROMPT_CHARS
    const promptBlock = formatWorkingContextForPrompt(getSessionWorkingContext('companion:ws-1'));
    expect(promptBlock).toContain('zedVoice.ts');
    expect(promptBlock).toContain('<<ccr:deadbeef>>');
    expect(promptBlock.length).toBeLessThanOrEqual(1250);
  });
});
