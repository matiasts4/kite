import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ChunkReassembler, chunkMessage } from '../src/lib/protocol.js';
import { createWatchBridgeController } from '../android-companion/src/watchBridgeController.mjs';
import { createVoiceScoStateMachine } from '../android-companion/src/voiceScoStateMachine.mjs';

describe('watchBridgeController (Android companion)', () => {
  it('pushes watch.digest as KWC1 frames and skips unchanged digests', () => {
    const outboundFrames = [];
    const bridge = createWatchBridgeController({
      sendFrame: (f) => outboundFrames.push(f),
      maxChunkChars: 64,
    });

    const digest = {
      roster: [
        { agentId: 'argos', name: 'Argos', figureId: 'argos', liveState: 'working', lastSnippet: 'Building' },
        { agentId: 'scout', name: 'Scout', figureId: 'scout', liveState: 'waiting', lastSnippet: 'Idle' },
      ],
      pendingApprovals: [
        { approvalId: 'ap-1', riskTier: 'high', summary: 'x'.repeat(60) },
      ],
      estopActive: false,
      runningCount: 1,
      latestSeq: 7,
      generatedAtMs: 5000,
    };

    const first = bridge.pushDigest(digest);
    assert.equal(first.sent, true);
    assert.ok(first.frameCount > 1);

    // Reassemble on simulated watch side
    const reassembler = new ChunkReassembler();
    let decoded = null;
    for (const f of outboundFrames) {
      const r = reassembler.push(f);
      if (r.complete) decoded = r.json;
    }
    assert.equal(decoded.type, 'watch.digest');
    assert.equal(decoded.latestSeq, 7);
    assert.ok(decoded.pendingApprovals[0].summary.length <= 40);

    // Same digest is deduplicated
    const second = bridge.pushDigest(digest);
    assert.equal(second.sent, false);
    assert.equal(second.reason, 'unchanged');
  });

  it('echoes ping -> pong over KWC1 frames', async () => {
    const outboundFrames = [];
    const bridge = createWatchBridgeController({
      sendFrame: (f) => outboundFrames.push(f),
    });

    const pingFrames = chunkMessage({ type: 'ping', reqId: 'p-42', sentAtMs: 1234 });
    const res = await bridge.handleIncomingFrame(pingFrames[0], 1280);
    assert.equal(res.handled, true);
    assert.equal(res.type, 'pong');
    assert.equal(res.pong.reqId, 'p-42');
    assert.equal(res.pong.sentAtMs, 1234);
    assert.equal(res.pong.echoAtMs, 1280);
    assert.equal(outboundFrames.length, 1);
  });

  it('forwards approval.decide idempotently by reqId to POST /api/v1/approvals/:id/decide', async () => {
    const calls = [];
    const bridge = createWatchBridgeController({
      gatewayBaseUrl: 'http://127.0.0.1:9000',
      getAuthToken: () => 'tok-123',
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return { ok: true, status: 200 };
      },
    });

    const cmd = {
      type: 'approval.decide',
      approvalId: 'apr-99',
      threadId: 'thr-1',
      decision: 'approve',
      reqId: 'req-uniq-99',
    };

    const first = await bridge.handleMessage(cmd);
    const retry = await bridge.handleMessage(cmd);

    assert.equal(first.ok, true);
    assert.equal(first.deduplicated, false);
    assert.equal(retry.ok, true);
    assert.equal(retry.deduplicated, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'http://127.0.0.1:9000/api/v1/approvals/apr-99/decide');
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.headers['x-idempotency-key'], 'req-uniq-99');
  });

  it('dispatches estop.activate idempotently to system.estop.activate', async () => {
    const estopCalls = [];
    const bridge = createWatchBridgeController({
      onEstopActivate: async (args) => {
        estopCalls.push(args);
        return { ok: true };
      },
    });

    const msg = { type: 'estop.activate', reqId: 'estop-1' };
    await bridge.handleMessage(msg);
    const dup = await bridge.handleMessage(msg);

    assert.equal(estopCalls.length, 1);
    assert.equal(estopCalls[0].method, 'system.estop.activate');
    assert.equal(dup.deduplicated, true);
  });

  it('routes voice.dictate, voice.call.start, and voice.last callbacks', async () => {
    const seen = [];
    const bridge = createWatchBridgeController({
      onVoiceDictate: async (p) => { seen.push(['dictate', p]); return { ok: true }; },
      onVoiceCallStart: async (p) => { seen.push(['call', p]); return { ok: true }; },
      onVoiceLast: async (p) => { seen.push(['last', p]); return { ok: true }; },
    });

    await bridge.handleMessage({ type: 'voice.dictate', agentId: 'argos', threadId: 't1', reqId: 'd1' });
    await bridge.handleMessage({ type: 'voice.call.start', agentId: 'scout', threadId: 't2', reqId: 'c1' });
    await bridge.handleMessage({ type: 'voice.last', agentId: 'argos', threadId: 't1', reqId: 'd1' });

    assert.equal(seen.length, 3);
    assert.equal(seen[0][0], 'dictate');
    assert.equal(seen[1][0], 'call');
    assert.equal(seen[2][0], 'last');
  });

  it('forwards recentMessages[] in watch.digest and emits chat.message / voice.state replies', () => {
    const outboundFrames = [];
    const bridge = createWatchBridgeController({
      sendFrame: (f) => outboundFrames.push(f),
      maxChunkChars: 120,
    });

    const digest = {
      roster: [
        {
          agentId: 'argos',
          name: 'Argos',
          figureId: 'argos',
          liveState: 'working',
          lastSnippet: 'Updated',
          recentMessages: [
            { role: 'user', text: 'Check build', timestampMs: 10 },
            { role: 'assistant', text: 'Step 1 ok\nStep 2 running', timestampMs: 20 },
            { role: 'user', text: 'Keep me posted', timestampMs: 30 },
            { role: 'assistant', text: 'Will do', timestampMs: 40 },
            { role: 'assistant', text: 'Final line\n' + 'a'.repeat(260), timestampMs: 50 },
          ],
        },
        {
          agentId: 'scout',
          name: 'Scout',
          figureId: 'scout',
          liveState: 'waiting',
          lastSnippet: 'Fallback snippet',
        },
      ],
      pendingApprovals: [],
      estopActive: false,
      runningCount: 1,
      latestSeq: 9,
      generatedAtMs: 5000,
    };

    const push = bridge.pushDigest(digest);
    assert.equal(push.sent, true);

    const reassembler = new ChunkReassembler();
    let decodedDigest = null;
    for (const f of outboundFrames) {
      const r = reassembler.push(f);
      if (r.complete) decodedDigest = r.json;
    }
    assert.equal(decodedDigest.roster[0].recentMessages.length, 4);
    assert.equal(decodedDigest.roster[0].recentMessages[0].text, 'Step 1 ok\nStep 2 running');
    assert.ok(decodedDigest.roster[0].recentMessages[3].text.includes('\n'));
    assert.ok(decodedDigest.roster[0].recentMessages[3].text.length <= 240);
    assert.equal(decodedDigest.roster[1].recentMessages.length, 1);
    assert.equal(decodedDigest.roster[1].recentMessages[0].text, 'Fallback snippet');

    // Changing only recentMessages triggers a fresh push (not skipped as unchanged)
    const updatedDigest = {
      ...digest,
      roster: [
        {
          ...digest.roster[0],
          recentMessages: [
            ...digest.roster[0].recentMessages,
            { role: 'assistant', text: 'All green', timestampMs: 60 },
          ],
        },
        digest.roster[1],
      ],
    };
    const secondPush = bridge.pushDigest(updatedDigest);
    assert.equal(secondPush.sent, true);

    // Emitting chat.message and enriched voice.state frames
    const chatRes = bridge.pushChatMessage({
      agentId: 'argos',
      role: 'assistant',
      text: 'Reply line 1\nReply line 2',
      timestampMs: 70,
      nowMs: 71,
    });
    assert.equal(chatRes.sent, true);
    assert.equal(chatRes.payload.type, 'chat.message');
    assert.equal(chatRes.payload.text, 'Reply line 1\nReply line 2');

    const voiceRes = bridge.pushVoiceState({
      reqId: 'v-1',
      agentId: 'argos',
      status: 'speaking',
      snippet: 'Summary',
      role: 'assistant',
      text: 'Line 1\nLine 2',
      timestampMs: 80,
      nowMs: 81,
    });
    assert.equal(voiceRes.sent, true);
    assert.equal(voiceRes.payload.type, 'voice.state');
    assert.equal(voiceRes.payload.role, 'assistant');
    assert.equal(voiceRes.payload.text, 'Line 1\nLine 2');
  });
});

describe('voiceScoStateMachine (Android HFP/SCO 16 kHz)', () => {
  it('runs Hablar dictate lifecycle and releases SCO before transcribing', async () => {
    const events = [];
    const sm = createVoiceScoStateMachine({
      onAcquireSco: async (cfg) => { events.push(['acquire', cfg.sampleRateHz]); return true; },
      onReleaseSco: async (info) => { events.push(['release', info.reason]); },
    });

    await sm.startDictate({ agentId: 'argos', threadId: 't1', reqId: 'd1' });
    assert.equal(sm.getSnapshot().state, 'recording');
    assert.equal(sm.getSnapshot().scoActive, true);

    await sm.beginTranscribing();
    assert.equal(sm.getSnapshot().state, 'transcribing');
    assert.equal(sm.getSnapshot().scoActive, false);

    sm.beginSending();
    assert.equal(sm.getSnapshot().state, 'sending');

    sm.beginReplying();
    assert.equal(sm.getSnapshot().state, 'replying');

    const finalSnap = await sm.finishDictate();
    assert.equal(finalSnap.state, 'idle');
    assert.deepEqual(finalSnap.history, [
      'idle',
      'acquiring_sco',
      'recording',
      'transcribing',
      'sending',
      'replying',
      'idle',
    ]);
    assert.equal(finalSnap.scoAcquireCount, 1);
    assert.equal(finalSnap.scoReleaseCount, 1);
    assert.deepEqual(events, [
      ['acquire', 16000],
      ['release', 'capture_complete'],
    ]);
  });

  it('runs Llamar continuous call lifecycle and releases SCO cleanly on hangup', async () => {
    const sm = createVoiceScoStateMachine();
    await sm.startCall({ agentId: 'scout', threadId: 't2', reqId: 'c1' });
    assert.equal(sm.getSnapshot().state, 'in_call');
    assert.equal(sm.getSnapshot().scoActive, true);

    const ended = await sm.endCall('user_hangup');
    assert.equal(ended.state, 'idle');
    assert.equal(ended.scoActive, false);
    assert.equal(ended.scoReleaseCount, 1);
    assert.deepEqual(ended.history, ['idle', 'acquiring_sco', 'in_call', 'ending', 'idle']);
  });

  it('guarantees SCO release on Bluetooth disconnect or error', async () => {
    const releases = [];
    const sm = createVoiceScoStateMachine({
      onReleaseSco: async ({ reason }) => releases.push(reason),
    });

    await sm.startCall({ agentId: 'argos', threadId: 't1', reqId: 'c-drop' });
    const afterDrop = await sm.onBluetoothDisconnect();
    assert.equal(afterDrop.state, 'idle');
    assert.equal(afterDrop.scoActive, false);
    assert.equal(afterDrop.lastError, 'bluetooth_disconnected');
    assert.deepEqual(releases, ['bluetooth_disconnected']);

    await sm.startDictate({ agentId: 'argos', threadId: 't1', reqId: 'd-err' });
    const afterErr = await sm.onError(new Error('stt_timeout'));
    assert.equal(afterErr.state, 'idle');
    assert.equal(afterErr.scoActive, false);
    assert.equal(afterErr.lastError, 'stt_timeout');
    assert.deepEqual(releases, ['bluetooth_disconnected', 'error:stt_timeout']);
  });
});
