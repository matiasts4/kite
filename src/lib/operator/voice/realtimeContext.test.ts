import { describe, expect, it } from 'vitest';
import { ARGOS_PRIMARY_AGENT_ID } from '../argosIdentity';
import {
  buildRealtimeSessionInstructions,
  describeRealtimeFallbackReasonEs,
  formatRealtimeToolOutput,
} from './realtimeContext';

describe('realtimeContext — Unified Argos Instructions & Tool Output Compaction (S4)', () => {
  it('builds token-bounded Spanish Realtime instructions with live workspace, agents, threads, and tool guidance', () => {
    const instructions = buildRealtimeSessionInstructions(
      {
        workspaceId: 'ws-kite',
        workspaceName: 'Kite Code',
        gitBranch: 'feat/agents-platform-v4',
        mode: 'thread',
        autonomousAgents: [
          {
            id: 'ag-1',
            name: 'Nova',
            engine: 'claude',
            status: 'running',
            liveLine: 'Revisando permisos de workspace',
          },
        ],
        activeThreads: [
          {
            id: 'th-1',
            title: 'Voice Mode Realtime',
            provider: 'antigravity',
            status: 'needs_you',
            needsYou: true,
            pendingQuestion: 'Aprobar ejecución de pruebas',
            updatedAtUnixMs: Date.now(),
          },
        ],
      },
      null
    );

    expect(instructions.length).toBeLessThanOrEqual(3200);
    expect(instructions).toContain('Kite Code');
    expect(instructions).toContain('feat/agents-platform-v4');
    expect(instructions).toContain('peek_work_status');
    expect(instructions).toContain('search_threads');
    expect(instructions).toContain('<= 150 palabras');
    expect(instructions).toContain('steer_thinker_agent');
    expect(instructions).toContain('cancel_thinker_agent');
    expect(instructions).toContain('VOCABULARIO ASR:');
    expect(instructions).toMatch(/cualitativa/i);
    expect(instructions).toMatch(/nombres de archivos/i);
    expect(instructions).toContain('Nova');
    expect(instructions).toContain('Voice Mode Realtime');
    expect(instructions).toContain('ESPERA CONFIRMACIÓN');
  });

  it('bounds oversized Realtime tool outputs using structured reactEnvelope summaries', () => {
    const hugeReceipt = {
      actionIdx: 0,
      type: 'peek_work_status',
      ok: true,
      summaryEs: 'Hay 3 agentes trabajando.',
      data: {
        agents: Array.from({ length: 12 }, (_, i) => ({
          name: `Agent-${i}`,
          status: 'running',
          provider: 'claude',
          liveLine: `Procesando bloque de análisis detallado número ${i} `.repeat(4),
        })),
      },
    };

    const json = formatRealtimeToolOutput(
      'peek_work_status',
      { ok: true, reply: 'Resumen largo '.repeat(30), receipts: [hugeReceipt] },
      1200
    );

    expect(json.length).toBeLessThanOrEqual(1200);
    const parsed = JSON.parse(json);
    expect(parsed.ok).toBe(true);
    expect(parsed.truncated).toBe(true);
    expect(parsed.summary).toContain('Agent-0');
  });

  it('translates Realtime fallback reasons into honest Spanish notices', () => {
    expect(describeRealtimeFallbackReasonEs('missing_credentials')).toContain('API key');
    expect(describeRealtimeFallbackReasonEs('401 unauthorized')).toContain('rechazadas');
    expect(describeRealtimeFallbackReasonEs('socket_timeout')).toContain('conectar');
    expect(describeRealtimeFallbackReasonEs()).toContain('Cascaded');
  });

  it('keeps Argos Director persona and UI rules when bound to ARGOS_PRIMARY_AGENT_ID, and switches to specialist persona for non-Argos agents', () => {
    const argosInstructions = buildRealtimeSessionInstructions({
      workspaceId: 'ws-kite',
      workspaceName: 'Kite Code',
      boundAgentId: ARGOS_PRIMARY_AGENT_ID,
      boundAgentName: 'Argos',
    });
    expect(argosInstructions).toContain('Director UI (solo Argos)');
    expect(argosInstructions).not.toContain('agente autónomo de Kite Code');

    const specialistInstructions = buildRealtimeSessionInstructions({
      workspaceId: 'ws-kite',
      workspaceName: 'Kite Code',
      boundAgentId: 'agent-sentinel',
      boundAgentName: 'Sentinel',
    });
    expect(specialistInstructions).toContain('Eres Sentinel, agente autónomo de Kite Code');
    expect(specialistInstructions).not.toContain('Director UI (solo Argos)');
  });

  it('S2: documents inspect_thread before existing-thread follow-ups and injects focused thread recent turns within <=3200 chars', () => {
    const instructions = buildRealtimeSessionInstructions({
      workspaceId: 'ws-kite',
      workspaceName: 'Kite Code',
      gitBranch: 'feat/linux-port-and-remote-nodes',
      mode: 'thread',
      activeThreadContext: {
        threadId: 'thr-focus-1',
        title: 'Contexto Argos',
        status: 'idle',
        provider: 'claude',
        needsYou: false,
        recentTurns: [
          { role: 'user', text: '¿Qué opciones ves?' },
          {
            role: 'assistant',
            text: 'Opción A: hidratar al entrar. Opción B: gate antes de inyectar.',
          },
        ],
        source: 'stage',
        inspectedAt: Date.now(),
      },
    });

    expect(instructions.length).toBeLessThanOrEqual(3200);
    expect(instructions).toContain('inspect_thread');
    expect(instructions).toContain('HILO EN FOCO');
    expect(instructions).toContain('Contexto Argos');
    expect(instructions).toContain('Opción A: hidratar al entrar');
  });

  it('S3: tailors Realtime instructions for thread_local authority tier without global Director rules', () => {
    const instructions = buildRealtimeSessionInstructions({
      workspaceId: 'ws-kite',
      workspaceName: 'Kite Code',
      boundThreadId: 'thr-local-7',
      directorMode: false,
      voiceAuthorityTier: 'thread_local',
    });

    expect(instructions.length).toBeLessThanOrEqual(3200);
    expect(instructions).toContain('Alcance Thread Local');
    expect(instructions).toContain('browser.launch_qa_live');
    expect(instructions).toContain('NUNCA cambies, cierres ni congeles otros threads');
    expect(instructions).not.toContain('Director UI (solo Argos)');
  });
});
