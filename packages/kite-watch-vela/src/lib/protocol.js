/**
 * KWC1 framed + chunked message protocol and TransportAdapter contract.
 *
 * Designed for Xiaomi Watch S4 (`M2425W1`) Bluetooth links where payloads may
 * traverse `@system.interconnect` or a future RFCOMM SPP V2 fallback.
 *
 * Wire format:
 *   KWC1|<msgId>|<seq>|<total>|<payload>
 *
 * Pure ES module; zero platform-specific globals or external dependencies.
 */

export const PROTOCOL_MAGIC = 'KWC1';
export const FRAME_DELIMITER = '|';
export const DEFAULT_MAX_CHUNK_CHARS = 512;
export const DEFAULT_REASSEMBLY_TTL_MS = 15000;

let msgSeqCounter = 0;

/**
 * Generates a short deterministic-format frame group ID.
 */
export function createMessageId(nowMs = Date.now()) {
  msgSeqCounter = (msgSeqCounter + 1) % 0xffffff;
  const ts = Math.max(0, Math.floor(nowMs)).toString(36);
  const seq = msgSeqCounter.toString(36);
  return `m${ts}-${seq}`;
}

/**
 * Encodes one `KWC1` frame string.
 */
export function encodeFrame(msgId, seq, total, payloadChunk = '') {
  if (typeof msgId !== 'string' || !msgId.trim()) {
    throw new TypeError('encodeFrame requires a non-empty string msgId');
  }
  if (msgId.includes(FRAME_DELIMITER)) {
    throw new TypeError(`msgId must not contain "${FRAME_DELIMITER}"`);
  }
  if (!Number.isInteger(seq) || seq < 0) {
    throw new RangeError(`seq must be a non-negative integer, got ${seq}`);
  }
  if (!Number.isInteger(total) || total < 1 || seq >= total) {
    throw new RangeError(
      `total must be >= 1 and > seq (seq=${seq}, total=${total})`
    );
  }
  const chunkStr = typeof payloadChunk === 'string' ? payloadChunk : String(payloadChunk);
  return [PROTOCOL_MAGIC, msgId, String(seq), String(total), chunkStr].join(
    FRAME_DELIMITER
  );
}

/**
 * Decodes one `KWC1` frame string. Preserves `|` inside payload segments.
 */
export function decodeFrame(raw) {
  if (typeof raw !== 'string') {
    throw new TypeError('decodeFrame expects a string frame');
  }
  const i0 = raw.indexOf(FRAME_DELIMITER);
  if (i0 === -1) throw new Error('Malformed KWC1 frame: missing magic delimiter');
  const magic = raw.slice(0, i0);
  if (magic !== PROTOCOL_MAGIC) {
    throw new Error(`Invalid KWC1 magic: expected "${PROTOCOL_MAGIC}", got "${magic}"`);
  }

  const i1 = raw.indexOf(FRAME_DELIMITER, i0 + 1);
  if (i1 === -1) throw new Error('Malformed KWC1 frame: missing msgId delimiter');
  const msgId = raw.slice(i0 + 1, i1);
  if (!msgId) throw new Error('Malformed KWC1 frame: empty msgId');

  const i2 = raw.indexOf(FRAME_DELIMITER, i1 + 1);
  if (i2 === -1) throw new Error('Malformed KWC1 frame: missing seq delimiter');
  const seqRaw = raw.slice(i1 + 1, i2);

  const i3 = raw.indexOf(FRAME_DELIMITER, i2 + 1);
  if (i3 === -1) throw new Error('Malformed KWC1 frame: missing total delimiter');
  const totalRaw = raw.slice(i2 + 1, i3);

  const seq = Number(seqRaw);
  const total = Number(totalRaw);
  if (!Number.isInteger(seq) || seq < 0 || !Number.isInteger(total) || total < 1 || seq >= total) {
    throw new Error(`Malformed KWC1 frame bounds: seq=${seqRaw}, total=${totalRaw}`);
  }

  const payload = raw.slice(i3 + 1);
  return { magic, msgId, seq, total, payload };
}

/**
 * Serializes a plain object or string into one or more `KWC1` frame strings.
 */
export function chunkMessage(payload, options = {}) {
  const maxChunkChars = options.maxChunkChars ?? DEFAULT_MAX_CHUNK_CHARS;
  if (!Number.isInteger(maxChunkChars) || maxChunkChars < 16) {
    throw new RangeError(`maxChunkChars must be an integer >= 16, got ${maxChunkChars}`);
  }
  const msgId = options.msgId || createMessageId(options.nowMs);
  const serialized =
    typeof payload === 'string' ? payload : JSON.stringify(payload ?? {});

  const chunks = [];
  if (serialized.length === 0) {
    chunks.push('');
  } else {
    for (let offset = 0; offset < serialized.length; offset += maxChunkChars) {
      chunks.push(serialized.slice(offset, offset + maxChunkChars));
    }
  }

  const total = chunks.length;
  return chunks.map((chunk, seq) => encodeFrame(msgId, seq, total, chunk));
}

/**
 * Stateful reassembler for chunked `KWC1` frames.
 * Handles out-of-order delivery, duplicate chunk suppression, and TTL eviction.
 */
export class ChunkReassembler {
  constructor(options = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_REASSEMBLY_TTL_MS;
    this.maxPending = options.maxPending ?? 32;
    this._buckets = new Map();
  }

  /**
   * Pushes a raw `KWC1` string or already-decoded frame object.
   * Returns `{ complete: false, ... }` until all chunks arrive, then
   * `{ complete: true, msgId, raw, json }` and frees the bucket.
   */
  push(frameOrRaw, nowMs = Date.now()) {
    this.pruneExpired(nowMs);
    const frame =
      typeof frameOrRaw === 'string' ? decodeFrame(frameOrRaw) : frameOrRaw;

    if (!frame || frame.magic !== PROTOCOL_MAGIC) {
      throw new Error('ChunkReassembler.push requires a valid KWC1 frame');
    }

    if (frame.total === 1) {
      return {
        complete: true,
        msgId: frame.msgId,
        raw: frame.payload,
        json: tryParseJson(frame.payload),
      };
    }

    let bucket = this._buckets.get(frame.msgId);
    if (!bucket) {
      if (this._buckets.size >= this.maxPending) {
        const oldestKey = this._buckets.keys().next().value;
        if (oldestKey !== undefined) this._buckets.delete(oldestKey);
      }
      bucket = {
        total: frame.total,
        chunks: new Map(),
        updatedAtMs: nowMs,
      };
      this._buckets.set(frame.msgId, bucket);
    } else if (bucket.total !== frame.total) {
      throw new Error(
        `Conflicting total chunk count for msgId="${frame.msgId}": ${bucket.total} vs ${frame.total}`
      );
    }

    bucket.chunks.set(frame.seq, frame.payload);
    bucket.updatedAtMs = nowMs;

    if (bucket.chunks.size < bucket.total) {
      return {
        complete: false,
        msgId: frame.msgId,
        received: bucket.chunks.size,
        total: bucket.total,
      };
    }

    const parts = [];
    for (let i = 0; i < bucket.total; i++) {
      parts.push(bucket.chunks.get(i));
    }
    this._buckets.delete(frame.msgId);

    const raw = parts.join('');
    return {
      complete: true,
      msgId: frame.msgId,
      raw,
      json: tryParseJson(raw),
    };
  }

  /**
   * Evicts incomplete message buckets older than `ttlMs`.
   */
  pruneExpired(nowMs = Date.now()) {
    let evicted = 0;
    for (const [msgId, bucket] of this._buckets.entries()) {
      if (nowMs - bucket.updatedAtMs > this.ttlMs) {
        this._buckets.delete(msgId);
        evicted += 1;
      }
    }
    return evicted;
  }

  getPendingCount() {
    return this._buckets.size;
  }

  reset() {
    this._buckets.clear();
  }
}

function tryParseJson(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const first = trimmed[0];
  if (first !== '{' && first !== '[') return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

/**
 * Validates that an adapter satisfies the shared `TransportAdapter` contract:
 * `{ send(payload), onMessage(handler), getReadyState() }`.
 */
export function assertTransportAdapter(adapter) {
  if (!adapter || typeof adapter !== 'object') {
    throw new TypeError('TransportAdapter must be an object');
  }
  for (const method of ['send', 'onMessage', 'getReadyState']) {
    if (typeof adapter[method] !== 'function') {
      throw new TypeError(`TransportAdapter missing required method "${method}()"`);
    }
  }
  return adapter;
}

/**
 * Normalizes a transport implementation into the shared `TransportAdapter` interface
 * usable by both `@system.interconnect` and a future BT RFCOMM SPP V2 adapter.
 */
export function createTransportAdapter(impl) {
  assertTransportAdapter(impl);
  return {
    name: impl.name || 'custom',
    send: (payload, options) => impl.send(payload, options),
    onMessage: (handler) => impl.onMessage(handler),
    getReadyState: () => impl.getReadyState(),
    onStatus: typeof impl.onStatus === 'function' ? (h) => impl.onStatus(h) : () => () => {},
    connect: typeof impl.connect === 'function' ? () => impl.connect() : () => {},
    disconnect: typeof impl.disconnect === 'function' ? () => impl.disconnect() : () => {},
    getDiagnostics:
      typeof impl.getDiagnostics === 'function'
        ? () => impl.getDiagnostics()
        : () => ({ status: impl.getReadyState(), transport: impl.name || 'custom' }),
  };
}
