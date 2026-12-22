import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  filterVoiceTurnsForMainTimeline,
  projectCleanVoiceTimelineItems,
} from './voiceTimelineProjection';
import { syncCompletedVoiceTurnsToThread } from './voiceTranscript';
import type { VoiceTurnRecord } from '../../../lib/operator/voice/voiceSessionStore';
import type { ChatItem } from '../../../types';
import * as ipc from '../../../lib/ipc';

vi.mock('../../../lib/ipc', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc')>('../../../lib/ipc');
  return {
    ...actual,
    isTauriEnvironment: vi.fn(() => true),
    syncVoiceTurnToThread: vi.fn(() => Promise.resolve({ ok: true, threadId: 'th-1', voiceTurnId: 'vt-1', updated: true })),
  };
});

function makeTurn(overrides: Partial<VoiceTurnRecord> = {}): VoiceTurnRecord {
  return {
    turnId: 'vt-1',
    userPrompt: '¿Cómo viene el proyecto?',
    reply: 'Todo verde y listo.',
    source: 'voz',
    strategy: 'realtime',
    overallSuccess: true,
    receipts: [],
    createdAt: 1000,
    completedAt: 1500,
    ...overrides,
  };
}

describe('voiceTimelineProjection (S2 — Zero Main-Chat Pollution)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(true);
    vi.mocked(ipc.syncVoiceTurnToThread).mockResolvedValue({ ok: true, threadId: 'th-1', voiceTurnId: 'vt-1', updated: true });
  });

  it('keeps casual spoken Q&A and quick UI commands out of the main thread timeline', () => {
    const casualTurn = makeTurn({
      turnId: 'vt-casual',
      userPrompt: 'Hola, qué hora es',
      reply: 'Son las diez.',
      receipts: [],
    });
    const quickUiTurn = makeTurn({
      turnId: 'vt-ui',
      userPrompt: 'Abrí los diffs',
      reply: 'Listo.',
      receipts: [
        {
          actionIdx: 0,
          type: 'control_dock',
          ok: true,
          summaryEs: 'Dock abierto en diffs',
        },
      ],
    });

    expect(filterVoiceTurnsForMainTimeline([casualTurn, quickUiTurn])).toEqual([]);

    const projected = projectCleanVoiceTimelineItems({
      threadId: 'thread-abc',
      voiceTurns: [casualTurn, quickUiTurn],
      transcriptItems: [],
      isVoiceActiveHere: false,
      voiceSessionEndedAt: 2500,
      hasPostCallReceipt: false,
    });

    expect(projected.map((item) => item.id)).toEqual([
      'voice-session:thread-abc:started',
      'voice-session:thread-abc:ended',
      'voice-session-summary',
    ]);
    expect(projected.some((item) => item.kind === 'user')).toBe(false);
    expect(projected.some((item) => item.kind === 'assistant')).toBe(false);
  });

  it('omits fallback voice-session-summary when a post-call receipt already exists', () => {
    const casualTurn = makeTurn({ turnId: 'vt-1' });
    const projected = projectCleanVoiceTimelineItems({
      threadId: 'thread-abc',
      voiceTurns: [casualTurn],
      transcriptItems: [],
      isVoiceActiveHere: false,
      voiceSessionEndedAt: 2500,
      hasPostCallReceipt: true,
    });

    expect(projected.map((item) => item.id)).toEqual([
      'voice-session:thread-abc:started',
      'voice-session:thread-abc:ended',
    ]);
  });

  it('projects genuine Thinker dispatches while filtering out casual turns and flashing live stages', () => {
    const casual = makeTurn({ turnId: 'vt-casual', createdAt: 1000, completedAt: 1200 });
    const dispatch = makeTurn({
      turnId: 'vt-dispatch',
      userPrompt: 'Delegá los tests a un subagente',
      reply: 'Lo lancé.',
      createdAt: 2000,
      completedAt: 2400,
      receipts: [
        {
          actionIdx: 0,
          type: 'call_thinker_agent',
          ok: true,
          summaryEs: 'Subagente lanzado',
        },
      ],
    });
    const steer = makeTurn({
      turnId: 'vt-steer',
      userPrompt: 'Pedile que corra solo vitest',
      reply: 'Actualizado.',
      createdAt: 3000,
      completedAt: 3200,
      receipts: [
        {
          actionIdx: 0,
          type: 'steer_thinker_agent',
          ok: true,
          summaryEs: 'Subagente redirigido',
        },
      ],
    });
    const spawn = makeTurn({
      turnId: 'vt-spawn',
      userPrompt: 'Corré un subagente de QA',
      reply: 'En marcha.',
      createdAt: 4000,
      completedAt: 4200,
      receipts: [
        {
          actionIdx: 0,
          type: 'spawn_subagent',
          ok: true,
          summaryEs: 'QA lanzado',
          data: { threadId: 'child-1', role: 'qa' },
        },
      ],
    });
    const propose = makeTurn({
      turnId: 'vt-propose',
      userPrompt: 'Creá una propuesta de tarea',
      reply: 'Propuesta creada.',
      createdAt: 5000,
      completedAt: 5200,
      receipts: [
        {
          actionIdx: 0,
          type: 'propose_task',
          ok: true,
          summaryEs: 'Propuesta lista',
        },
      ],
    });

    const projected = projectCleanVoiceTimelineItems({
      threadId: 'thread-main',
      voiceTurns: [casual, dispatch, steer, spawn, propose],
      transcriptItems: [] as ChatItem[],
      isVoiceActiveHere: true,
      hasPostCallReceipt: false,
    });

    const ids = projected.map((item) => item.id);
    expect(ids).toContain('voice-session:thread-main:started');
    expect(ids).not.toContain('vt-casual:user');
    expect(ids).not.toContain('vt-casual:assistant');
    expect(ids).toContain('vt-dispatch:action:0');
    expect(ids).toContain('vt-steer:action:0');
    expect(ids).toContain('vt-spawn:action:0');
    expect(ids).toContain('vt-propose:action:0');
  });

  it('syncCompletedVoiceTurnsToThread skips teleprompter_only turns and syncs thinker_milestone turns', () => {
    const casual = makeTurn({
      turnId: 'vt-casual',
      userPrompt: 'Hola Argos',
      reply: 'Hola!',
      receipts: [],
    });
    const milestone = makeTurn({
      turnId: 'vt-milestone',
      userPrompt: 'Lanzá el subagente',
      reply: 'Listo.',
      receipts: [
        {
          actionIdx: 0,
          type: 'call_thinker_agent',
          ok: true,
          summaryEs: 'Subagente iniciado',
        },
      ],
    });

    syncCompletedVoiceTurnsToThread('thread-real-123', [casual, milestone], [], new Map());

    expect(ipc.syncVoiceTurnToThread).toHaveBeenCalledTimes(1);
    expect(ipc.syncVoiceTurnToThread).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: 'thread-real-123',
        voiceTurnId: 'vt-milestone',
      }),
    );
  });
});
