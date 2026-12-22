/**
 * Xiaomi Vela `@system.interconnect` TransportAdapter.
 *
 * Follows Xiaomi Vela's official `connect.send({ data: Object })` contract by
 * wrapping `KWC1` frames inside `{ f: frame }` objects while accepting both
 * raw `KWC1|...` strings, `{ f: "KWC1|..." }` JSON envelopes, and plain JSON
 * objects on inbound `onmessage`.
 */

import {
  ChunkReassembler,
  DEFAULT_MAX_CHUNK_CHARS,
  chunkMessage,
  createTransportAdapter,
} from './protocol.js';

function defaultResolveInterconnect() {
  try {
    if (typeof globalThis !== 'undefined') {
      if (globalThis.__KITE_VELA_INTERCONNECT__) {
        return globalThis.__KITE_VELA_INTERCONNECT__;
      }
      if (globalThis.system && globalThis.system.interconnect) {
        return globalThis.system.interconnect;
      }
    }
  } catch {
    // Ignore restricted globalThis environments.
  }
  try {
    // aiot-toolkit rewrites `require('@system.interconnect')` to
    // `$app_require$('@app-module/system.interconnect')` at compile time.
    // Do NOT guard with `typeof require === 'function'` because Vela exposes
    // `$app_require$` rather than Node's `require`.
    return require('@system.interconnect');
  } catch {
    return null;
  }
}

const DIAG_STATUS_LABELS = {
  0: 'ok',
  204: 'timeout_204',
  1000: 'error_1000',
  1001: 'phone_app_missing_1001',
  1006: 'disconnected_1006',
};

/**
 * Creates a `@system.interconnect` adapter conforming to `TransportAdapter`.
 */
export function createInterconnectAdapter(options = {}) {
  const resolveApi = options.resolveApi || defaultResolveInterconnect;
  const maxChunkChars = options.maxChunkChars ?? DEFAULT_MAX_CHUNK_CHARS;
  const reassembler = new ChunkReassembler(options.reassemblerOptions);

  const messageListeners = new Set();
  const statusListeners = new Set();

  let readyState = 'idle'; // idle | connecting | connected | disconnected | interconnect_unavailable
  let lastReason = null;
  let lastDiagnosis = null;
  let conn = null;
  let api = options.interconnectApi || null;
  let framesSent = 0;
  let framesReceived = 0;

  function emitStatus(nextState, reason = null) {
    readyState = nextState;
    lastReason = reason;
    const diag = getDiagnostics();
    for (const listener of statusListeners) {
      try {
        listener(diag);
      } catch {
        // Never allow a UI listener error to corrupt transport state.
      }
    }
    return diag;
  }

  function getDiagnostics() {
    return {
      transport: 'interconnect',
      status: readyState,
      reason: lastReason,
      diagnosis: lastDiagnosis,
      framesSent,
      framesReceived,
      pendingReassemblies: reassembler.getPendingCount(),
    };
  }

  function deliverFrameString(frameStr) {
    try {
      const result = reassembler.push(frameStr);
      if (result.complete) {
        const decoded = result.json !== null ? result.json : result.raw;
        for (const listener of messageListeners) {
          listener(decoded, { msgId: result.msgId, raw: result.raw, framed: true });
        }
      }
    } catch (err) {
      emitStatus(readyState, `frame_error:${err && err.message ? err.message : 'invalid'}`);
    }
  }

  function handleIncomingRaw(raw) {
    framesReceived += 1;
    let payload = null;

    if (raw && typeof raw === 'object' && raw.data !== undefined) {
      if (typeof raw.data === 'string') {
        payload = raw.data;
      } else if (raw.data && typeof raw.data === 'object') {
        if (typeof raw.data.f === 'string' && raw.data.f.startsWith('KWC1|')) {
          deliverFrameString(raw.data.f);
          return;
        }
        for (const listener of messageListeners) {
          listener(raw.data, { raw: JSON.stringify(raw.data), framed: false });
        }
        return;
      }
    } else if (typeof raw === 'string') {
      payload = raw;
    } else if (raw && typeof raw === 'object') {
      if (typeof raw.f === 'string' && raw.f.startsWith('KWC1|')) {
        deliverFrameString(raw.f);
        return;
      }
      for (const listener of messageListeners) {
        listener(raw, { raw: JSON.stringify(raw), framed: false });
      }
      return;
    }

    if (typeof payload !== 'string') return;
    const trimmed = payload.trim();

    if (trimmed.startsWith('KWC1|')) {
      deliverFrameString(trimmed);
      return;
    }

    // Raw JSON string (or `{ f: "KWC1|..." }` envelope)
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && typeof parsed.f === 'string' && parsed.f.startsWith('KWC1|')) {
        deliverFrameString(parsed.f);
        return;
      }
      for (const listener of messageListeners) {
        listener(parsed, { raw: trimmed, framed: false });
      }
    } catch {
      for (const listener of messageListeners) {
        listener(trimmed, { raw: trimmed, framed: false });
      }
    }
  }

  function runDiagnosis() {
    if (!conn || typeof conn.diagnosis !== 'function') {
      return;
    }
    try {
      conn.diagnosis({
        timeout: 6000,
        success: (data) => {
          const code = data && typeof data.status === 'number' ? data.status : -1;
          lastDiagnosis = DIAG_STATUS_LABELS[code] || `code_${code}`;
          if (code === 0) {
            emitStatus('connected', null);
          } else {
            emitStatus('disconnected', lastDiagnosis);
          }
        },
        fail: (data, code) => {
          lastDiagnosis = `diag_fail_${code ?? data ?? 'err'}`;
          emitStatus(readyState, lastDiagnosis);
        },
      });
    } catch {
      // Ignore diagnosis errors on firmwares without connect.diagnosis().
    }
  }

  function connect() {
    if (!api) {
      api = resolveApi();
    }
    if (!api || typeof api.instance !== 'function') {
      return emitStatus('interconnect_unavailable', 'module_missing');
    }

    emitStatus('connecting', null);
    try {
      conn = api.instance();
      if (!conn || typeof conn.send !== 'function') {
        conn = null;
        return emitStatus('interconnect_unavailable', 'instance_invalid');
      }

      conn.onmessage = handleIncomingRaw;
      conn.onopen = () => emitStatus('connected', null);
      conn.onclose = (ev) => {
        reassembler.reset();
        const code = ev && ev.code ? `closed_${ev.code}` : 'closed';
        emitStatus('disconnected', code);
      };
      conn.onerror = (err) => {
        const code = err && (err.code || err.data || err.message)
          ? String(err.code || err.data || err.message)
          : 'error';
        emitStatus('disconnected', `error:${code}`);
      };

      if (typeof conn.getReadyState === 'function') {
        conn.getReadyState({
          success: (data) => {
            if (data && data.status === 1) {
              emitStatus('connected', null);
            } else {
              emitStatus('disconnected', 'open_kite_mobile');
              runDiagnosis();
            }
          },
          fail: (data, code) => {
            emitStatus('interconnect_unavailable', `ready_fail_${code ?? data ?? 'err'}`);
          },
        });
      } else {
        emitStatus('connected', null);
      }
    } catch (err) {
      conn = null;
      return emitStatus(
        'interconnect_unavailable',
        err && err.message ? err.message : 'create_failed'
      );
    }
    return getDiagnostics();
  }

  function send(payload, sendOptions = {}) {
    if (!conn || readyState !== 'connected') {
      return {
        ok: false,
        reason:
          readyState === 'interconnect_unavailable'
            ? 'interconnect_unavailable'
            : 'not_connected',
        frames: [],
      };
    }

    const frames = chunkMessage(payload, {
      maxChunkChars: sendOptions.maxChunkChars ?? maxChunkChars,
      msgId: sendOptions.msgId,
      nowMs: sendOptions.nowMs,
    });

    for (const frame of frames) {
      try {
        // Xiaomi Vela connect.send expects `data` to be an Object.
        conn.send({
          data: { f: frame },
          fail: (data, code) => {
            const errCode =
              code !== undefined
                ? code
                : data && typeof data === 'object' && data.code !== undefined
                ? data.code
                : 'unknown';
            emitStatus('disconnected', `send_fail:${errCode}`);
          },
        });
        framesSent += 1;
      } catch (err) {
        emitStatus('disconnected', `send_throw:${err && err.message ? err.message : 'error'}`);
        return { ok: false, reason: 'send_failed', frames };
      }
    }

    return { ok: true, frames, frameCount: frames.length };
  }

  function disconnect() {
    reassembler.reset();
    if (conn && typeof conn.close === 'function') {
      try {
        conn.close();
      } catch {
        // Ignore teardown errors on firmware shutdown.
      }
    }
    conn = null;
    return emitStatus('disconnected', 'local_close');
  }

  const adapter = createTransportAdapter({
    name: 'interconnect',
    send,
    onMessage: (handler) => {
      messageListeners.add(handler);
      return () => messageListeners.delete(handler);
    },
    onStatus: (handler) => {
      statusListeners.add(handler);
      return () => statusListeners.delete(handler);
    },
    getReadyState: () => readyState,
    connect,
    disconnect,
    getDiagnostics,
  });
  adapter.runDiagnosis = runDiagnosis;
  return adapter;
}
