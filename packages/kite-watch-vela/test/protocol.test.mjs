import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ChunkReassembler,
  PROTOCOL_MAGIC,
  assertTransportAdapter,
  chunkMessage,
  createTransportAdapter,
  decodeFrame,
  encodeFrame,
} from '../src/lib/protocol.js';
import { createInterconnectAdapter } from '../src/lib/interconnect.js';

describe('KWC1 protocol framing & chunk reassembly', () => {
  it('encodes and decodes single KWC1 frames preserving pipe chars in payload', () => {
    const frame = encodeFrame('m1', 0, 1, 'hello|world|kite');
    assert.ok(frame.startsWith(`${PROTOCOL_MAGIC}|m1|0|1|`));

    const decoded = decodeFrame(frame);
    assert.deepEqual(decoded, {
      magic: 'KWC1',
      msgId: 'm1',
      seq: 0,
      total: 1,
      payload: 'hello|world|kite',
    });
  });

  it('rejects malformed frames and invalid bounds', () => {
    assert.throws(() => decodeFrame('BAD|m1|0|1|x'), /Invalid KWC1 magic/);
    assert.throws(() => decodeFrame('KWC1||0|1|x'), /empty msgId/);
    assert.throws(() => decodeFrame('KWC1|m1|2|2|x'), /bounds/);
    assert.throws(() => encodeFrame('bad|id', 0, 1, 'x'), /must not contain/);
  });

  it('chunks plain objects and reassembles out-of-order with duplicate suppression', () => {
    const payload = {
      type: 'watch.digest',
      roster: Array.from({ length: 6 }, (_, i) => ({
        agentId: `agent-${i}`,
        name: `Agent ${i}`,
        lastSnippet: 'Running verification tasks across workspace modules.',
      })),
    };

    const frames = chunkMessage(payload, { msgId: 'dig-1', maxChunkChars: 48 });
    assert.ok(frames.length > 3);

    const reassembler = new ChunkReassembler({ ttlMs: 1000 });
    // Reverse order delivery + duplicate chunk
    const reversed = [...frames].reverse();
    let finalResult = null;
    for (let i = 0; i < reversed.length; i++) {
      const res = reassembler.push(reversed[i], 100 + i);
      if (i === 0) {
        assert.equal(res.complete, false);
        // Duplicate the same chunk; received count must not advance
        const dup = reassembler.push(reversed[i], 100 + i);
        assert.equal(dup.complete, false);
        assert.equal(dup.received, 1);
      }
      if (res.complete) finalResult = res;
    }

    assert.ok(finalResult);
    assert.equal(finalResult.complete, true);
    assert.equal(finalResult.msgId, 'dig-1');
    assert.deepEqual(finalResult.json, payload);
    assert.equal(reassembler.getPendingCount(), 0);
  });

  it('chunks raw string payloads and evicts stale incomplete buckets', () => {
    const frames = chunkMessage('abcdefghijklmnopqrstuvwxyz0123456789', {
      msgId: 'str-1',
      maxChunkChars: 16,
    });
    assert.equal(frames.length, 3);

    const reassembler = new ChunkReassembler({ ttlMs: 500 });
    assert.equal(reassembler.push(frames[0], 1000).complete, false);
    assert.equal(reassembler.getPendingCount(), 1);
    assert.equal(reassembler.pruneExpired(1600), 1);
    assert.equal(reassembler.getPendingCount(), 0);
  });

  it('validates TransportAdapter contract for interconnect and future SPP V2', () => {
    assert.throws(() => assertTransportAdapter({ send() {} }), /onMessage/);
    const adapter = createTransportAdapter({
      name: 'spp-v2',
      send: () => ({ ok: true }),
      onMessage: () => () => {},
      getReadyState: () => 'connected',
    });
    assert.equal(adapter.name, 'spp-v2');
    assert.equal(adapter.getReadyState(), 'connected');
  });
});

describe('@system.interconnect adapter', () => {
  it('emits interconnect_unavailable gracefully when runtime lacks the module', () => {
    const statuses = [];
    const adapter = createInterconnectAdapter({
      resolveApi: () => null,
    });
    adapter.onStatus((s) => statuses.push(s));
    const diag = adapter.connect();

    assert.equal(diag.status, 'interconnect_unavailable');
    assert.equal(diag.reason, 'module_missing');
    assert.equal(adapter.getReadyState(), 'interconnect_unavailable');
    assert.ok(statuses.some((s) => s.status === 'interconnect_unavailable'));

    const sendRes = adapter.send({ type: 'ping' });
    assert.equal(sendRes.ok, false);
    assert.equal(sendRes.reason, 'interconnect_unavailable');
  });

  it('chunks outbound messages and reassembles inbound KWC1 frames', () => {
    const sent = [];
    let mockConn = null;
    const mockApi = {
      instance: () => {
        mockConn = {
          onmessage: null,
          onopen: null,
          onclose: null,
          onerror: null,
          getReadyState: ({ success }) => success({ status: 1 }),
          send: ({ data }) => sent.push(data),
          close: () => {},
        };
        return mockConn;
      },
    };

    const adapter = createInterconnectAdapter({
      interconnectApi: mockApi,
      maxChunkChars: 32,
    });
    const received = [];
    adapter.onMessage((msg) => received.push(msg));
    adapter.connect();

    assert.equal(adapter.getReadyState(), 'connected');
    const out = adapter.send({ type: 'ping', note: 'x'.repeat(80) });
    assert.equal(out.ok, true);
    assert.ok(out.frameCount > 1);
    assert.equal(sent.length, out.frameCount);
    assert.equal(typeof sent[0], 'object');
    assert.ok(typeof sent[0].f === 'string' && sent[0].f.startsWith('KWC1|'));

    // Echo chunked KWC1 message back
    const replyFrames = chunkMessage(
      { type: 'pong', reqId: 'p1', sentAtMs: 42 },
      { msgId: 'reply-1', maxChunkChars: 20 }
    );
    for (const f of replyFrames) {
      mockConn.onmessage({ data: f });
    }
    assert.equal(received.length, 1);
    assert.deepEqual(received[0], { type: 'pong', reqId: 'p1', sentAtMs: 42 });
  });
});
