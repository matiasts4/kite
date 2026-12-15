import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ARGOS_DIRECTOR_SESSION_KEY,
  shouldPromoteDirectorVoiceSession,
  voiceSessionStore,
} from './voiceSessionStore';
import { ARGOS_PRIMARY_AGENT_ID } from '../argosIdentity';
import { voiceTurnArbitrator } from './turnArbitrator';
import { POST_TTS_ECHO_GUARD_MS } from '../../../components/ArgosStrip';

describe('voiceSessionStore — Agent Binding, Stop Snapshot Cleanup & Turn Arbitrator (S1, S3)', () => {
  beforeEach(() => {
    vi.useRealTimers();
    localStorage.clear();
    voiceSessionStore.stopSession();
    voiceSessionStore.clearDraftProposal();
    voiceSessionStore.clearPendingDisambiguation();
    voiceTurnArbitrator.resetForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    voiceSessionStore.stopSession();
    voiceSessionStore.clearThreadVoiceTurns('thread-agent-1');
    voiceSessionStore.clearThreadVoiceTurns('thread-agent-2');
    voiceSessionStore.clearThreadVoiceTurns('thread-hist-merge');
    voiceTurnArbitrator.resetForTests();
    localStorage.clear();
  });

  it('binds boundAgentId and boundAgentName on startSession and updates or clears them cleanly on thread switches', () => {
    voiceSessionStore.startSession('thread-agent-1', 'thread', {
      agentId: 'agent-scout',
      agentName: 'Scout',
    });

    let snap = voiceSessionStore.getSnapshot();
    expect(snap.phase).toBe('active');
    expect(snap.boundThreadId).toBe('thread-agent-1');
    expect(snap.activeSurface).toBe('thread');
    expect(snap.boundAgentId).toBe('agent-scout');
    expect(snap.boundAgentName).toBe('Scout');

    // Updating agent identity while active updates the store snapshot
    voiceSessionStore.startSession('thread-agent-1', 'thread', {
      agentId: 'agent-orion',
      agentName: 'Orion',
    });
    snap = voiceSessionStore.getSnapshot();
    expect(snap.boundAgentId).toBe('agent-orion');
    expect(snap.boundAgentName).toBe('Orion');

    // Switching to another thread without agentId clears bound agent identity
    voiceSessionStore.startSession('thread-agent-2', 'thread');
    snap = voiceSessionStore.getSnapshot();
    expect(snap.boundThreadId).toBe('thread-agent-2');
    expect(snap.boundAgentId).toBeNull();
    expect(snap.boundAgentName).toBeNull();
  });

  it('stopSession snapshots activeTransport and activeRealtimeProvider before resetting state and clears proposals, disambiguation, hands-free window, and bound agent', () => {
    const endedPayloads: Array<{
      threadId: string | null;
      turnCount: number;
      activeTransport?: string;
      activeRealtimeProvider?: string;
    }> = [];
    const unsub = voiceSessionStore.onSessionEnded((info) => {
      endedPayloads.push({
        threadId: info.threadId,
        turnCount: info.turns.length,
        activeTransport: info.activeTransport,
        activeRealtimeProvider: info.activeRealtimeProvider,
      });
    });

    voiceSessionStore.startSession('thread-agent-1', 'thread', {
      agentId: 'agent-nova',
      agentName: 'Nova',
    });
    voiceSessionStore.setActiveTransport('realtime', 'gemini_live');
    voiceSessionStore.addThreadVoiceTurn('thread-agent-1', {
      turnId: 'vt-stop-1',
      userPrompt: 'Check status',
      reply: 'Everything looks clean.',
      source: 'voz',
      createdAt: 1000,
      completedAt: 1500,
    });
    voiceSessionStore.setDraftProposal('thread-agent-1', {
      proposalId: 'prop-1',
      status: 'awaiting_confirmation',
      targetKind: 'subagent',
      title: 'Run checks',
      taskBrief: 'Run focused unit tests',
      revision: 1,
      createdAt: 1000,
      updatedAt: 1000,
    });
    voiceSessionStore.setDraftProposal('secondary-scope', {
      proposalId: 'prop-2',
      status: 'drafting',
      targetKind: 'thread',
      title: 'Secondary',
      taskBrief: 'Secondary proposal',
      revision: 1,
      createdAt: 1000,
      updatedAt: 1000,
    });
    voiceSessionStore.setPendingDisambiguation('thread-agent-1', {
      question: 'Which workspace?',
      missingSlot: 'workspace',
      originalInput: 'run tests',
      candidates: ['kite', 'docs'],
      createdAt: Date.now(),
      remainingTurns: 2,
    });
    voiceSessionStore.setPendingDisambiguation('secondary-scope', {
      question: 'Which agent?',
      missingSlot: 'target',
      originalInput: 'launch',
      createdAt: Date.now(),
      remainingTurns: 1,
    });
    voiceSessionStore.setHandsFreeReplyWindow(12_000);
    expect(voiceSessionStore.isInHandsFreeReplyWindow()).toBe(true);

    voiceSessionStore.stopSession();
    unsub();

    // Snapshot captured BEFORE reset was delivered to onSessionEnded listeners
    expect(endedPayloads).toEqual([
      {
        threadId: 'thread-agent-1',
        turnCount: 1,
        activeTransport: 'realtime',
        activeRealtimeProvider: 'gemini_live',
      },
    ]);

    // Store state and scoped maps were reset cleanly
    const after = voiceSessionStore.getSnapshot();
    expect(after.phase).toBe('inactive');
    expect(after.boundThreadId).toBeNull();
    expect(after.boundAgentId).toBeNull();
    expect(after.boundAgentName).toBeNull();
    expect(after.activeTransport).toBeUndefined();
    expect(after.activeRealtimeProvider).toBeUndefined();
    expect(after.draftProposal).toBeNull();
    expect(after.handsFreeReplyUntilMs).toBeUndefined();
    expect(voiceSessionStore.isInHandsFreeReplyWindow()).toBe(false);
    expect(voiceSessionStore.getDraftProposal('thread-agent-1')).toBeNull();
    expect(voiceSessionStore.getDraftProposal('secondary-scope')).toBeNull();
    expect(voiceSessionStore.getPendingDisambiguation('thread-agent-1')).toBeNull();
    expect(voiceSessionStore.getPendingDisambiguation('secondary-scope')).toBeNull();
  });

  it('hydrates seeded thread text history alongside voice turns, deduplicates matches, and preserves strict user/assistant alternation', () => {
    voiceSessionStore.seedThreadTextHistory('thread-hist-merge', [
      { role: 'assistant', content: 'Orphan leading assistant message' },
      { role: 'user', content: 'First text question' },
      { role: 'assistant', content: 'First text reply' },
      { role: 'user', content: 'Voice duplicate prompt' },
      { role: 'assistant', content: 'Voice duplicate reply' },
    ]);

    voiceSessionStore.addThreadVoiceTurn('thread-hist-merge', {
      turnId: 'vt-merge-1',
      userPrompt: 'Voice duplicate prompt',
      reply: 'Voice duplicate reply',
      source: 'voz',
      createdAt: 2000,
      completedAt: 2400,
    });
    voiceSessionStore.addThreadVoiceTurn('thread-hist-merge', {
      turnId: 'vt-merge-2',
      userPrompt: 'Follow-up by voice',
      reply: 'Done.',
      source: 'voz',
      createdAt: 3000,
      completedAt: 3200,
    });

    const history = voiceSessionStore.getConversationHistory('thread-hist-merge', 8);
    expect(history).toEqual([
      { role: 'user', content: 'First text question' },
      { role: 'assistant', content: 'First text reply' },
      { role: 'user', content: 'Voice duplicate prompt' },
      { role: 'assistant', content: 'Voice duplicate reply' },
      { role: 'user', content: 'Follow-up by voice' },
      { role: 'assistant', content: 'Done.' },
    ]);
  });

  it('transitions voiceTurnArbitrator through post_tts_guard for POST_TTS_ECHO_GUARD_MS and flushes queued proactive notices once listening', () => {
    vi.useFakeTimers();
    const observedStates: string[] = [];
    const unsub = voiceTurnArbitrator.subscribe((next) => {
      observedStates.push(next);
    });
    const dispatch = vi.fn();

    voiceTurnArbitrator.transition('speaking');
    expect(voiceTurnArbitrator.isBusyForProactiveSpeech()).toBe(true);

    voiceTurnArbitrator.transition('post_tts_guard');
    expect(voiceTurnArbitrator.getState()).toBe('post_tts_guard');
    expect(voiceTurnArbitrator.isBusyForProactiveSpeech()).toBe(true);

    // Proactive notice arriving during post_tts_guard is queued, not spoken immediately
    const enqueueResult = voiceTurnArbitrator.requestProactiveSpeech(
      'Subagent Explorer finished inspecting auth.',
      dispatch,
      Date.now(),
      { role: 'Explorer', summary: 'Finished auth audit' }
    );
    expect(enqueueResult).toBe('queued');
    expect(dispatch).not.toHaveBeenCalled();

    const timer = setTimeout(() => {
      voiceTurnArbitrator.transition('listening');
    }, POST_TTS_ECHO_GUARD_MS);

    vi.advanceTimersByTime(POST_TTS_ECHO_GUARD_MS - 1);
    expect(voiceTurnArbitrator.getState()).toBe('post_tts_guard');
    expect(dispatch).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    clearTimeout(timer);
    unsub();

    expect(voiceTurnArbitrator.getState()).toBe('listening');
    expect(observedStates).toEqual(['speaking', 'post_tts_guard', 'listening']);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith('Subagent Explorer finished inspecting auth.');
  });

  it('preserves directorMode when binding or rebinding to ARGOS_PRIMARY_AGENT_ID while clearing it for specialists', () => {
    voiceSessionStore.startSession('thread-argos-1', 'thread', {
      agentId: ARGOS_PRIMARY_AGENT_ID,
      agentName: 'Argos',
    });
    expect(voiceSessionStore.getSnapshot().directorMode).toBe(true);

    voiceSessionStore.startSession('thread-agent-1', 'thread', {
      agentId: 'agent-sentinel',
      agentName: 'Sentinel',
    });
    expect(voiceSessionStore.getSnapshot().directorMode).toBe(false);

    voiceSessionStore.stopSession();
    voiceSessionStore.startSession(null, 'orb');
    expect(voiceSessionStore.getSnapshot().directorMode).toBe(true);

    voiceSessionStore.rebindThread(ARGOS_DIRECTOR_SESSION_KEY, 'thread-argos-2', {
      preserveDirectorMode: true,
      boundAgentId: ARGOS_PRIMARY_AGENT_ID,
      boundAgentName: 'Argos',
    });
    const rebound = voiceSessionStore.getSnapshot();
    expect(rebound.boundThreadId).toBe('thread-argos-2');
    expect(rebound.boundAgentId).toBe(ARGOS_PRIMARY_AGENT_ID);
    expect(rebound.boundAgentName).toBe('Argos');
    expect(rebound.directorMode).toBe(true);
    voiceSessionStore.clearThreadVoiceTurns('thread-argos-2');
  });

  it('classifies quick UI-only voice turns as ephemeral and substantive turns as persistent (S3)', () => {
    expect(shouldPromoteDirectorVoiceSession([])).toBe(false);

    // 1 quick UI-only turn -> ephemeral
    expect(
      shouldPromoteDirectorVoiceSession([
        {
          turnId: 't1',
          userPrompt: 'Abrí el dock de diffs',
          source: 'voz',
          createdAt: 1000,
          receipts: [{ actionIdx: 0, type: 'control_dock', ok: true, summaryEs: 'ok' }],
        },
      ])
    ).toBe(false);

    // 2 quick UI-only turns -> still ephemeral
    expect(
      shouldPromoteDirectorVoiceSession([
        {
          turnId: 't1',
          userPrompt: 'Dividí la pantalla',
          source: 'voz',
          createdAt: 1000,
          receipts: [{ actionIdx: 0, type: 'control_thread_layout', ok: true, summaryEs: 'ok', data: { operation: 'split_open' } }],
        },
        {
          turnId: 't2',
          userPrompt: 'Andá a settings',
          source: 'voz',
          createdAt: 2000,
          receipts: [{ actionIdx: 0, type: 'navigate_view', ok: true, summaryEs: 'ok' }],
        },
      ])
    ).toBe(false);

    // stay_silent + 1 Q&A turn -> ephemeral (only 1 non-silent user turn)
    expect(
      shouldPromoteDirectorVoiceSession([
        {
          turnId: 't0',
          userPrompt: 'eh...',
          source: 'voz',
          createdAt: 500,
          receipts: [{ actionIdx: 0, type: 'stay_silent', ok: true, summaryEs: '' }],
        },
        {
          turnId: 't1',
          userPrompt: '¿Cómo está el proyecto?',
          reply: 'Todo limpio.',
          source: 'voz',
          createdAt: 1000,
        },
      ])
    ).toBe(false);

    // 2 Q&A turns -> substantive
    expect(
      shouldPromoteDirectorVoiceSession([
        {
          turnId: 't1',
          userPrompt: '¿Cómo está el proyecto?',
          reply: 'Todo limpio.',
          source: 'voz',
          createdAt: 1000,
        },
        {
          turnId: 't2',
          userPrompt: '¿Qué branch está activa?',
          reply: 'feat/linux-port.',
          source: 'voz',
          createdAt: 2000,
        },
      ])
    ).toBe(true);

    // 1 turn with substantive action -> substantive
    for (const actionType of ['spawn_subagent', 'launch_thread', 'peek_files', 'propose_task', 'call_thinker_agent']) {
      expect(
        shouldPromoteDirectorVoiceSession([
          {
            turnId: `t-${actionType}`,
            userPrompt: 'Hacé algo',
            source: 'voz',
            createdAt: 1000,
            receipts: [{ actionIdx: 0, type: actionType, ok: true, summaryEs: 'ok' }],
          },
        ])
      ).toBe(true);
    }
  });
});
