import { afterEach, describe, expect, it } from 'vitest';
import { voiceSessionStore } from './voiceSessionStore';

describe('voiceSessionStore.rebindThread', () => {
  afterEach(() => {
    voiceSessionStore.stopSession();
    localStorage.clear();
  });

  it('migrates boundThreadId, in-memory voice turns, and localStorage entries from an ephemeral draft to the persisted thread', () => {
    const draftId = 'draft-voice-1';
    const realId = 'real-thread-uuid-1';

    voiceSessionStore.startSession(draftId, 'thread');
    voiceSessionStore.addThreadVoiceTurn(draftId, {
      turnId: 'vt-1',
      userPrompt: 'Hola Argos',
      reply: 'Listo, te escucho',
      source: 'texto',
      createdAt: 1000,
      completedAt: 1200,
    });

    expect(voiceSessionStore.getSnapshot().boundThreadId).toBe(draftId);
    expect(localStorage.getItem(`kite.voiceTurns.${draftId}`)).not.toBeNull();

    voiceSessionStore.rebindThread(draftId, realId);

    expect(voiceSessionStore.getSnapshot().boundThreadId).toBe(realId);
    expect(voiceSessionStore.getThreadVoiceTurns(realId)).toHaveLength(1);
    expect(voiceSessionStore.getThreadVoiceTurns(realId)[0].turnId).toBe('vt-1');
    expect(voiceSessionStore.getThreadVoiceTurns(draftId)).toEqual([]);
    expect(localStorage.getItem(`kite.voiceTurns.${draftId}`)).toBeNull();
    expect(localStorage.getItem(`kite.voiceTurns.${realId}`)).toContain('Hola Argos');
  });
});
