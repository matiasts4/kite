import { describe, expect, it } from 'vitest';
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

    expect(instructions.length).toBeLessThanOrEqual(1800);
    expect(instructions).toContain('Kite Code');
    expect(instructions).toContain('feat/agents-platform-v4');
    expect(instructions).toContain('peek_work_status');
    expect(instructions).toContain('search_threads');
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
});
