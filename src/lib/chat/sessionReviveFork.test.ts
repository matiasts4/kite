import { describe, expect, it } from 'vitest';
import {
  buildForkedConversationSeed,
  buildRevivePrompt,
  detectInterruptedSession,
  dispatchForkConversation,
  subscribeForkConversation,
  type ForkedConversationSeed,
} from './sessionReviveFork';

describe('sessionReviveFork — crash revive', () => {
  it('builds a structured revive prompt with context snapshot and touched files', () => {
    const prompt = buildRevivePrompt({
      title: 'Migrate SQLite pool',
      status: 'running',
      lastPrompt: 'Refactor connection pool to WAL mode',
      lastAssistantSnippet: 'Updated persist.rs and started running unit tests',
      errorMessage: 'Process exited unexpectedly',
      modifiedFiles: ['src-tauri/src/persist.rs', 'src-tauri/src/main.rs'],
    });

    expect(prompt).toContain('Migrate SQLite pool');
    expect(prompt).toContain('Refactor connection pool to WAL mode');
    expect(prompt).toContain('Updated persist.rs');
    expect(prompt).toContain('Process exited unexpectedly');
    expect(prompt).toContain('src-tauri/src/persist.rs');
  });

  it('detects threads left running before app restart or in error state, ignoring active/idle threads', () => {
    const appStartedAtMs = 1_700_000_000_000;

    // Interrupted running thread from before restart
    const interrupted = detectInterruptedSession(
      {
        id: 't-crash',
        title: 'Build gRPC codec',
        status: 'running',
        workspaceId: 'ws-1',
        updatedAtMs: appStartedAtMs - 10_000,
        lastPrompt: 'Implement protobuf varint decoder',
      },
      { appStartedAtMs }
    );
    expect(interrupted).not.toBeNull();
    expect(interrupted?.status).toBe('running');
    expect(interrupted?.revivePrompt).toContain('Implement protobuf varint decoder');

    // Currently running thread in this session -> NOT interrupted
    const live = detectInterruptedSession(
      {
        id: 't-live',
        status: 'running',
        updatedAtMs: appStartedAtMs + 5_000,
      },
      { appStartedAtMs }
    );
    expect(live).toBeNull();

    // Error thread -> revivable
    const errored = detectInterruptedSession({
      id: 't-err',
      title: 'Deploy script',
      status: 'error',
      errorMessage: 'Network timeout',
    });
    expect(errored?.status).toBe('error');
    expect(errored?.reason).toContain('Network timeout');

    // Idle thread -> not revivable
    expect(detectInterruptedSession({ id: 't-ok', status: 'idle' })).toBeNull();
  });
});

describe('sessionReviveFork — conversation fork', () => {
  it('builds a deterministic fork seed up to upToMessageIndex and dispatches kite:fork-conversation', () => {
    const messages = [
      { id: 'm1', role: 'user', content: 'Design OmniSearch modal' },
      { id: 'm2', role: 'assistant', content: 'Drafted filter tabs and keyboard navigation' },
      { id: 'm3', role: 'user', content: 'Now add live file search' },
    ];

    const seed = buildForkedConversationSeed(
      { id: 'thread-1', title: 'Fork · OmniSearch modal', workspaceId: 'ws-kite' },
      1,
      messages,
      123456
    );

    expect(seed.branchLabel).toBe('Fork · OmniSearch modal');
    expect(seed.messageCount).toBe(2);
    expect(seed.upToMessageIndex).toBe(1);
    expect(seed.ancestorSummary).toContain('Design OmniSearch modal');
    expect(seed.ancestorSummary).toContain('Drafted filter tabs');
    expect(seed.ancestorSummary).not.toContain('Now add live file search');
    expect(seed.seedPrompt).toContain('message #2');

    const received: ForkedConversationSeed[] = [];
    const unsubscribe = subscribeForkConversation((payload) => received.push(payload));
    expect(dispatchForkConversation(seed)).toBe(true);
    expect(received).toEqual([seed]);
    unsubscribe();
  });
});
