import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ESTOP_ARM_WINDOW_MS,
  MAX_MESSAGE_CHARS,
  MAX_RECENT_MESSAGES,
  MAX_ROSTER_SIZE,
  ON_SHOW_COOLDOWN_MS,
  SLOW_TURN_THRESHOLD_MS,
  createRequestId,
  createWatchStore,
  resolveSpritePath,
  shouldTriggerOnShowRefresh,
  truncateSummary,
} from '../src/lib/store.js';

describe('Watch S4 store: roster, sprites & resilience', () => {
  it('caps curated roster at 6 agents and resolves Pack sprites', () => {
    const store = createWatchStore();
    const rawRoster = Array.from({ length: 10 }, (_, i) => ({
      agentId: i === 0 ? 'argos' : `agent-${i}`,
      name: i === 0 ? 'Argos' : `Agent ${i}`,
      figureId: i === 1 ? 'scout' : 'tracker',
      liveState: i === 2 ? 'needs_you' : 'working',
      order: i,
    }));

    const snap = store.applyDigest({ roster: rawRoster, latestSeq: 1 }, 1000);
    assert.equal(snap.roster.length, MAX_ROSTER_SIZE);
    // needs_you floats to top by urgency
    assert.equal(snap.roster[0].agentId, 'agent-2');
    assert.equal(
      resolveSpritePath('scout', 'working'),
      '/common/sprites/arctic-working.png'
    );
    assert.equal(
      resolveSpritePath('unknown-bot', 'weird-state'),
      '/common/sprites/alpha-waiting.png'
    );
  });

  it('cycles roster via nextAgent/prevAgent cleanly', () => {
    const store = createWatchStore();
    store.applyDigest({
      latestSeq: 1,
      roster: [
        { agentId: 'argos', name: 'Argos', figureId: 'argos', liveState: 'working', order: 0 },
        { agentId: 'scout', name: 'Scout', figureId: 'scout', liveState: 'waiting', order: 1 },
      ],
    });
    assert.equal(store.getSnapshot().currentAgent.agentId, 'argos');
    assert.equal(store.nextAgent().agentId, 'scout');
    assert.equal(store.nextAgent().agentId, 'argos');
    assert.equal(store.prevAgent().agentId, 'scout');
  });

  it('generates unique idempotent reqIds and enforces 2000ms onShow cooldown', () => {
    const ids = new Set(Array.from({ length: 50 }, (_, i) => createRequestId('apr', 1000 + i)));
    assert.equal(ids.size, 50);

    assert.equal(shouldTriggerOnShowRefresh(0, 1000), true);
    assert.equal(shouldTriggerOnShowRefresh(1000, 1000 + ON_SHOW_COOLDOWN_MS - 1), false);
    assert.equal(shouldTriggerOnShowRefresh(1000, 1000 + ON_SHOW_COOLDOWN_MS), true);

    const store = createWatchStore();
    const first = store.requestOnShowRefresh(5000);
    assert.equal(first.shouldFetch, true);
    assert.ok(first.reqId);
    const second = store.requestOnShowRefresh(6500);
    assert.equal(second.shouldFetch, false);
    const third = store.requestOnShowRefresh(7000);
    assert.equal(third.shouldFetch, true);
  });

  it('transitions slow turns (> 12000ms) to /last polling and recovers on reconnect without duplicating prompts', () => {
    const store = createWatchStore();
    store.applyDigest({
      latestSeq: 1,
      roster: [
        { agentId: 'argos', name: 'Argos', figureId: 'argos', liveState: 'waiting', activeThreadId: 't-1' },
      ],
    });

    const start = store.beginVoiceTurn({
      mode: 'dictate',
      agentId: 'argos',
      threadId: 't-1',
      nowMs: 10000,
    });
    assert.equal(start.type, 'voice.dictate');

    // Before 12s -> do not poll /last yet
    assert.equal(store.checkSlowTurn(10000 + SLOW_TURN_THRESHOLD_MS).shouldPollLast, false);

    // Past 12s -> switch to polling_last preserving original reqId
    const slow = store.checkSlowTurn(10000 + SLOW_TURN_THRESHOLD_MS + 1);
    assert.equal(slow.shouldPollLast, true);
    assert.equal(slow.reqId, start.reqId);
    assert.equal(store.getSnapshot().voice.status, 'polling_last');

    // Disconnect & reconnect triggers /last fetch with SAME reqId
    store.onDisconnect(25000);
    const rec = store.onReconnect(26000);
    assert.equal(rec.shouldFetchLast, true);
    assert.equal(rec.reqId, start.reqId);
    assert.equal(rec.threadId, 't-1');

    // Digest containing updated snippet completes recovery
    store.applyDigest({
      latestSeq: 2,
      roster: [
        {
          agentId: 'argos',
          name: 'Argos',
          figureId: 'argos',
          liveState: 'done',
          activeThreadId: 't-1',
          lastSnippet: 'Tests are green!',
        },
      ],
    });
    assert.equal(store.getSnapshot().voice.needsLastRecovery, false);
    assert.equal(store.getSnapshot().voice.snippet, 'Tests are green!');
  });
});

describe('Watch S4 store: fail-closed approvals & 2-tap ESTOP', () => {
  it('truncates summaries to <= 40 chars and enforces 2-step CRITICAL confirmation', () => {
    const longText = 'Delete production database backup snapshots older than thirty days immediately';
    assert.ok(truncateSummary(longText).length <= 40);

    const store = createWatchStore();
    store.applyDigest({
      latestSeq: 1,
      pendingApprovals: [
        {
          approvalId: 'a-low',
          threadId: 't-1',
          riskTier: 'low',
          summary: 'Run unit test suite',
          createdAtUnixMs: 100,
        },
        {
          approvalId: 'a-crit',
          threadId: 't-2',
          riskTier: 'critical',
          summary: longText,
          createdAtUnixMs: 200,
        },
      ],
    }, 1000);

    // Critical is sorted first
    assert.equal(store.getSnapshot().pendingApprovals[0].approvalId, 'a-crit');
    assert.ok(store.getSnapshot().pendingApprovals[0].summary.length <= 40);

    // LOW approves in 1 tap
    const lowRes = store.tapApprove('a-low', 1000);
    assert.equal(lowRes.action, 'decide');
    assert.equal(lowRes.decision, 'approve');

    // CRITICAL requires 2 explicit taps on same item
    const arm = store.tapApprove('a-crit', 1100);
    assert.equal(arm.action, 'armed');
    assert.equal(store.isApprovalArmed('a-crit', 1100), true);

    const confirm = store.tapApprove('a-crit', 2000);
    assert.equal(confirm.action, 'decide');
    assert.equal(confirm.decision, 'approve');
    assert.equal(confirm.riskTier, 'critical');
    assert.equal(store.isApprovalArmed('a-crit', 2000), false);
  });

  it('never approves on disconnect or screen timeout and resets armed state', () => {
    const store = createWatchStore();
    store.applyDigest({
      latestSeq: 1,
      pendingApprovals: [
        { approvalId: 'a-crit', riskTier: 'critical', summary: 'Drop staging schema' },
      ],
    }, 1000);

    store.tapApprove('a-crit', 1100);
    assert.equal(store.isApprovalArmed('a-crit', 1100), true);

    const timeoutRes = store.onScreenTimeout();
    assert.equal(timeoutRes.approved, false);
    assert.equal(store.isApprovalArmed('a-crit', 1200), false);

    // Re-arm, then disconnect -> must reset AND block approvals
    store.tapApprove('a-crit', 1300);
    assert.equal(store.isApprovalArmed('a-crit', 1300), true);
    const discRes = store.onDisconnect(1400);
    assert.equal(discRes.approved, false);
    assert.equal(store.isApprovalArmed('a-crit', 1400), false);

    const blocked = store.tapApprove('a-crit', 1500);
    assert.equal(blocked.action, 'blocked');
    assert.equal(blocked.reason, 'disconnected');
  });

  it('reconciles dual-resolution when Desktop/Mobile clears an approval via digest', () => {
    const store = createWatchStore();
    store.applyDigest({
      latestSeq: 1,
      pendingApprovals: [
        { approvalId: 'a-1', riskTier: 'critical', summary: 'Push release tag' },
      ],
    }, 1000);
    store.tapApprove('a-1', 1100);
    assert.equal(store.isApprovalArmed('a-1', 1100), true);

    // Resolved elsewhere -> removed in next digest
    store.applyDigest({ latestSeq: 2, pendingApprovals: [] }, 2000);
    assert.equal(store.getSnapshot().pendingApprovals.length, 0);
    assert.equal(store.isApprovalArmed('a-1', 2000), false);
  });

  it('enforces 2-tap ESTOP arm window (4000ms) and resets on timeout/disconnect', () => {
    const store = createWatchStore();
    const first = store.tapEstop(1000);
    assert.equal(first.action, 'armed');
    assert.equal(store.isEstopArmed(1000), true);

    // Expired arm window re-arms instead of activating
    const expired = store.tapEstop(1000 + ESTOP_ARM_WINDOW_MS + 1);
    assert.equal(expired.action, 'armed');

    // Second tap within window activates ESTOP
    const activate = store.tapEstop(1000 + ESTOP_ARM_WINDOW_MS + 1000);
    assert.equal(activate.action, 'activate');
    assert.equal(activate.type, 'estop.activate');
    assert.ok(activate.reqId);

    // Disconnect clears armed ESTOP
    store.tapEstop(9000);
    store.onDisconnect(9500);
    assert.equal(store.isEstopArmed(9600), false);
  });
});

describe('Watch S4 store: multi-line conversation history', () => {
  it('normalizes recentMessages[] with max 4 entries, multi-line text, <= 240 chars, and lastSnippet fallback', () => {
    const store = createWatchStore();
    const longMultiLine = `Line 1\nLine 2\n${'word '.repeat(70)}`;

    const snap = store.applyDigest({
      latestSeq: 1,
      roster: [
        {
          agentId: 'argos',
          name: 'Argos',
          figureId: 'argos',
          liveState: 'working',
          lastSnippet: 'Fallback ignored when messages exist',
          recentMessages: [
            { role: 'user', text: 'First prompt', timestampMs: 100 },
            { role: 'assistant', text: 'Reply 1', timestampMs: 200 },
            { role: 'user', text: 'Check logs', timestampMs: 300 },
            { role: 'assistant', text: 'Line A\nLine B', timestampMs: 400 },
            { role: 'assistant', text: longMultiLine, timestampMs: 500 },
            { role: 'user', text: '   ' }, // empty skipped
          ],
          order: 0,
        },
        {
          agentId: 'scout',
          name: 'Scout',
          figureId: 'scout',
          liveState: 'waiting',
          lastSnippet: 'All checks passed\nReady to ship',
          order: 1,
        },
      ],
    }, 1000);

    const argos = snap.roster.find((a) => a.agentId === 'argos');
    assert.equal(argos.recentMessages.length, MAX_RECENT_MESSAGES);
    assert.equal(argos.recentMessages[0].text, 'Reply 1');
    assert.equal(argos.recentMessages[2].text, 'Line A\nLine B');
    assert.ok(argos.recentMessages[3].text.includes('\n'));
    assert.ok(argos.recentMessages[3].text.length <= MAX_MESSAGE_CHARS);
    assert.equal(argos.recentMessages[3].timestampMs, 500);

    const scout = snap.roster.find((a) => a.agentId === 'scout');
    assert.equal(scout.recentMessages.length, 1);
    assert.equal(scout.recentMessages[0].role, 'assistant');
    assert.equal(scout.recentMessages[0].text, 'All checks passed\nReady to ship');
  });

  it('appends live user and assistant messages via appendConversationMessage without exceeding 4', () => {
    const store = createWatchStore();
    store.applyDigest({
      latestSeq: 1,
      roster: [
        { agentId: 'argos', name: 'Argos', figureId: 'argos', liveState: 'working', lastSnippet: 'Booting' },
      ],
    }, 1000);

    store.appendConversationMessage('argos', { role: 'user', text: 'Run smoke tests', timestampMs: 1100 });
    store.appendConversationMessage('argos', { role: 'assistant', text: 'Running suite.\n12 passing so far.', timestampMs: 1200 });
    store.appendConversationMessage('argos', { role: 'user', text: 'Ship after green', timestampMs: 1300 });
    const snap = store.appendConversationMessage('argos', {
      role: 'assistant',
      text: 'Done.\nAll tests green.',
      timestampMs: 1400,
    });

    const argos = snap.roster[0];
    assert.equal(argos.recentMessages.length, MAX_RECENT_MESSAGES);
    assert.equal(argos.recentMessages[0].role, 'user');
    assert.equal(argos.recentMessages[0].text, 'Run smoke tests');
    assert.equal(argos.recentMessages[3].text, 'Done.\nAll tests green.');
    assert.equal(argos.lastSnippet, 'Done. All tests green.');

    // Deduplicates repeated tail text in updateVoiceState
    store.updateVoiceState({ agentId: 'argos', status: 'speaking', text: 'Done.\nAll tests green.', timestampMs: 1401 }, 1401);
    assert.equal(store.getSnapshot().roster[0].recentMessages.length, MAX_RECENT_MESSAGES);
  });
});
