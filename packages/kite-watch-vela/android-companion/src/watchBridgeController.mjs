/**
 * Pure ES module watch bridge controller for `../kite-mobile` (Android).
 *
 * Translates `watch.digest` snapshots into `KWC1` framed/chunked deltas and
 * routes watch-originated commands (`ping`, `watch.digest.request`,
 * `voice.dictate`, `voice.call.start`, `voice.stop`, `voice.last`,
 * `approval.decide`, `estop.activate`) to Kite's `kite-remote/v1` gateway.
 *
 * Runnable directly in Node tests and importable in React Native / Expo.
 */

import {
  ChunkReassembler,
  DEFAULT_MAX_CHUNK_CHARS,
  chunkMessage,
} from '../../src/lib/protocol.js';

const MAX_IDEMPOTENCY_CACHE = 256;
const MAX_DIGEST_BYTES = 4096;
const MAX_RECENT_MESSAGES = 4;
const MAX_MESSAGE_CHARS = 240;

function normalizeMessageText(text, maxLen = MAX_MESSAGE_CHARS) {
  if (typeof text !== 'string') return '';
  const clean = text.replace(/\r\n?/g, '\n').trim();
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function normalizeRecentMessagesForWatch(rawMessages, fallbackSnippet) {
  const out = [];
  if (Array.isArray(rawMessages)) {
    for (const item of rawMessages) {
      if (!item || typeof item !== 'object') continue;
      const text = normalizeMessageText(item.text, MAX_MESSAGE_CHARS);
      if (!text) continue;
      const role = String(item.role || '').toLowerCase().trim() === 'user' ? 'user' : 'assistant';
      const entry = { role, text };
      if (Number.isFinite(item.timestampMs)) {
        entry.timestampMs = item.timestampMs;
      }
      out.push(entry);
    }
  }
  if (out.length > 0) {
    return out.slice(-MAX_RECENT_MESSAGES);
  }
  const fallbackText = normalizeMessageText(fallbackSnippet, MAX_MESSAGE_CHARS);
  return fallbackText ? [{ role: 'assistant', text: fallbackText }] : [];
}

function computeDigestSignature(digest) {
  if (!digest || typeof digest !== 'object') return '';
  const rosterKey = Array.isArray(digest.roster)
    ? digest.roster
        .map((a) => {
          const msgs = Array.isArray(a.recentMessages)
            ? a.recentMessages.map((m) => `${m.role}:${m.text}`).join('~')
            : '';
          return `${a.agentId}:${a.figureId}:${a.liveState}:${a.unreadCount || 0}:${a.lastSnippet || ''}:${msgs}`;
        })
        .join('|')
    : '';
  const approvalsKey = Array.isArray(digest.pendingApprovals)
    ? digest.pendingApprovals
        .map((p) => `${p.approvalId}:${p.riskTier}:${p.summary || ''}`)
        .join('|')
    : '';
  return `${digest.latestSeq ?? 0}#${Boolean(digest.estopActive)}#${digest.runningCount ?? 0}#${rosterKey}#${approvalsKey}`;
}

function normalizeDigestForWatch(digest) {
  const roster = Array.isArray(digest.roster)
    ? digest.roster.slice(0, 6).map((agent) => ({
        ...agent,
        recentMessages: normalizeRecentMessagesForWatch(
          agent?.recentMessages,
          agent?.lastSnippet
        ),
      }))
    : [];
  const pendingApprovals = Array.isArray(digest.pendingApprovals)
    ? digest.pendingApprovals.slice(0, 8).map((item) => ({
        ...item,
        summary:
          typeof item.summary === 'string' && item.summary.length > 40
            ? `${item.summary.slice(0, 39).trimEnd()}…`
            : item.summary || 'Pending action',
      }))
    : [];

  return {
    type: 'watch.digest',
    roster,
    pendingApprovals,
    estopActive: Boolean(digest.estopActive),
    runningCount: Number.isFinite(digest.runningCount) ? digest.runningCount : 0,
    latestSeq: Number.isFinite(digest.latestSeq) ? digest.latestSeq : 0,
    generatedAtMs: Number.isFinite(digest.generatedAtMs)
      ? digest.generatedAtMs
      : Date.now(),
  };
}

/**
 * Creates a bidirectional watch bridge controller.
 */
export function createWatchBridgeController(options = {}) {
  const sendFrame = options.sendFrame || (() => {});
  const maxChunkChars = options.maxChunkChars ?? DEFAULT_MAX_CHUNK_CHARS;
  const gatewayBaseUrl = (options.gatewayBaseUrl || '').replace(/\/+$/, '');
  const getAuthToken = options.getAuthToken || (() => null);
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  const onVoiceDictate = options.onVoiceDictate || (async () => ({ ok: true }));
  const onVoiceCallStart = options.onVoiceCallStart || (async () => ({ ok: true }));
  const onVoiceStop = options.onVoiceStop || (async () => ({ ok: true }));
  const onVoiceLast = options.onVoiceLast || (async () => ({ ok: true }));
  const onApprovalDecide = options.onApprovalDecide || null;
  const onEstopActivate = options.onEstopActivate || (async () => ({ ok: true, method: 'system.estop.activate' }));
  const onGetLatestDigest = options.onGetLatestDigest || (() => lastDigest);

  const reassembler = new ChunkReassembler(options.reassemblerOptions);
  const processedRequests = new Map(); // reqId -> result

  let lastDigest = null;
  let lastDigestSignature = '';
  let lastPushedSeq = -1;

  function recordIdempotent(reqId, result) {
    if (!reqId) return;
    if (processedRequests.size >= MAX_IDEMPOTENCY_CACHE) {
      const oldest = processedRequests.keys().next().value;
      if (oldest !== undefined) processedRequests.delete(oldest);
    }
    processedRequests.set(reqId, result);
  }

  function emitPayload(payload, opts = {}) {
    const frames = chunkMessage(payload, {
      maxChunkChars: opts.maxChunkChars ?? maxChunkChars,
      msgId: opts.msgId,
      nowMs: opts.nowMs,
    });
    for (const frame of frames) {
      sendFrame(frame);
    }
    return frames;
  }

  function pushDigest(digest, { force = false, nowMs = Date.now() } = {}) {
    if (!digest || typeof digest !== 'object') {
      return { sent: false, reason: 'invalid_digest', frames: [] };
    }

    const normalized = normalizeDigestForWatch(digest);
    const sig = computeDigestSignature(normalized);

    if (!force && sig === lastDigestSignature) {
      return { sent: false, reason: 'unchanged', frames: [] };
    }

    // Keep watch payloads within the compact 4 KB digest ceiling.
    if (JSON.stringify(normalized).length > MAX_DIGEST_BYTES) {
      normalized.roster = normalized.roster.map((a) => ({
        ...a,
        lastSnippet: typeof a.lastSnippet === 'string' ? a.lastSnippet.slice(0, 48) : '',
        recentMessages: Array.isArray(a.recentMessages)
          ? a.recentMessages.slice(-2).map((m) => ({
              ...m,
              text: normalizeMessageText(m.text, 120),
            }))
          : [],
      }));
    }

    lastDigest = normalized;
    lastDigestSignature = sig;
    lastPushedSeq = normalized.latestSeq;

    const frames = emitPayload(normalized, { nowMs });
    return {
      sent: true,
      latestSeq: normalized.latestSeq,
      frames,
      frameCount: frames.length,
    };
  }

  function pushVoiceState({
    reqId,
    agentId,
    status,
    snippet,
    role,
    text,
    timestampMs,
    nowMs = Date.now(),
  }) {
    const payload = {
      type: 'voice.state',
      reqId: reqId || null,
      agentId: agentId || null,
      status,
      snippet: typeof snippet === 'string' ? snippet.slice(0, 140) : undefined,
      role:
        role !== undefined
          ? String(role).toLowerCase().trim() === 'user'
            ? 'user'
            : 'assistant'
          : undefined,
      text: typeof text === 'string' ? normalizeMessageText(text, MAX_MESSAGE_CHARS) : undefined,
      timestampMs: Number.isFinite(timestampMs) ? timestampMs : undefined,
      atMs: nowMs,
    };
    const frames = emitPayload(payload, { nowMs });
    return { sent: true, frames, payload };
  }

  function pushChatMessage({
    agentId,
    role = 'assistant',
    text,
    timestampMs,
    nowMs = Date.now(),
  }) {
    const cleanText = normalizeMessageText(text, MAX_MESSAGE_CHARS);
    if (!agentId || !cleanText) {
      return { sent: false, reason: 'invalid_chat_message', frames: [], payload: null };
    }
    const payload = {
      type: 'chat.message',
      agentId: String(agentId).trim(),
      role: String(role).toLowerCase().trim() === 'user' ? 'user' : 'assistant',
      text: cleanText,
      timestampMs: Number.isFinite(timestampMs) ? timestampMs : nowMs,
      atMs: nowMs,
    };
    const frames = emitPayload(payload, { nowMs });
    return { sent: true, frames, payload };
  }

  async function dispatchApprovalDecision(msg) {
    const reqId = msg.reqId || '';
    if (reqId && processedRequests.has(reqId)) {
      return {
        ...processedRequests.get(reqId),
        deduplicated: true,
      };
    }

    if (!msg.approvalId || (msg.decision !== 'approve' && msg.decision !== 'deny')) {
      return { ok: false, reason: 'invalid_approval_payload' };
    }

    let outcome;
    if (typeof onApprovalDecide === 'function') {
      outcome = await onApprovalDecide({
        approvalId: msg.approvalId,
        threadId: msg.threadId || null,
        agentId: msg.agentId || null,
        decision: msg.decision,
        riskTier: msg.riskTier || 'high',
        reqId,
      });
    } else if (gatewayBaseUrl && typeof fetchImpl === 'function') {
      const url = `${gatewayBaseUrl}/api/v1/approvals/${encodeURIComponent(
        msg.approvalId
      )}/decide`;
      const token = getAuthToken();
      const headers = {
        'content-type': 'application/json',
        ...(reqId ? { 'x-idempotency-key': reqId } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      };
      const res = await fetchImpl(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          decision: msg.decision,
          threadId: msg.threadId || null,
          reqId,
        }),
      });
      outcome = {
        ok: Boolean(res && res.ok),
        status: res?.status ?? 0,
        endpoint: url,
      };
    } else {
      outcome = { ok: false, reason: 'no_approval_dispatcher' };
    }

    const result = {
      ok: Boolean(outcome?.ok ?? true),
      type: 'approval.decide',
      approvalId: msg.approvalId,
      decision: msg.decision,
      reqId,
      deduplicated: false,
      detail: outcome,
    };
    recordIdempotent(reqId, result);
    return result;
  }

  async function dispatchEstop(msg) {
    const reqId = msg.reqId || '';
    if (reqId && processedRequests.has(reqId)) {
      return {
        ...processedRequests.get(reqId),
        deduplicated: true,
      };
    }

    const outcome = await onEstopActivate({
      method: 'system.estop.activate',
      reqId,
      source: 'watch_s4',
    });

    const result = {
      ok: Boolean(outcome?.ok ?? true),
      type: 'estop.activate',
      method: 'system.estop.activate',
      reqId,
      deduplicated: false,
      detail: outcome,
    };
    recordIdempotent(reqId, result);
    return result;
  }

  async function handleMessage(msg, nowMs = Date.now()) {
    if (!msg || typeof msg !== 'object') {
      return { handled: false, reason: 'invalid_message' };
    }

    switch (msg.type) {
      case 'ping': {
        const pong = {
          type: 'pong',
          reqId: msg.reqId || null,
          sentAtMs: typeof msg.sentAtMs === 'number' ? msg.sentAtMs : nowMs,
          echoAtMs: nowMs,
        };
        const frames = emitPayload(pong, { nowMs });
        return { handled: true, type: 'pong', pong, frames };
      }

      case 'watch.digest.request': {
        const latest = onGetLatestDigest();
        if (!latest) return { handled: true, type: 'watch.digest.request', sent: false };
        const pushRes = pushDigest(latest, { force: true, nowMs });
        return { handled: true, type: 'watch.digest.request', ...pushRes };
      }

      case 'voice.dictate': {
        if (msg.reqId && processedRequests.has(msg.reqId)) {
          return {
            handled: true,
            type: 'voice.dictate',
            deduplicated: true,
            result: processedRequests.get(msg.reqId),
          };
        }
        const res = await onVoiceDictate({
          agentId: msg.agentId || 'argos',
          threadId: msg.threadId || null,
          reqId: msg.reqId || null,
        });
        recordIdempotent(msg.reqId, res);
        return { handled: true, type: 'voice.dictate', deduplicated: false, result: res };
      }

      case 'voice.call.start': {
        if (msg.reqId && processedRequests.has(msg.reqId)) {
          return {
            handled: true,
            type: 'voice.call.start',
            deduplicated: true,
            result: processedRequests.get(msg.reqId),
          };
        }
        const res = await onVoiceCallStart({
          agentId: msg.agentId || 'argos',
          threadId: msg.threadId || null,
          reqId: msg.reqId || null,
        });
        recordIdempotent(msg.reqId, res);
        return {
          handled: true,
          type: 'voice.call.start',
          deduplicated: false,
          result: res,
        };
      }

      case 'voice.stop':
      case 'voice.call.stop': {
        const res = await onVoiceStop({
          agentId: msg.agentId || null,
          threadId: msg.threadId || null,
          reqId: msg.reqId || null,
          targetReqId: msg.targetReqId || null,
        });
        return { handled: true, type: msg.type, result: res };
      }

      case 'voice.last': {
        const res = await onVoiceLast({
          agentId: msg.agentId || null,
          threadId: msg.threadId || null,
          reqId: msg.reqId || null,
        });
        return { handled: true, type: 'voice.last', result: res };
      }

      case 'approval.decide': {
        const result = await dispatchApprovalDecision(msg);
        return { handled: true, ...result };
      }

      case 'estop.activate': {
        const result = await dispatchEstop(msg);
        return { handled: true, ...result };
      }

      default:
        return { handled: false, reason: `unknown_type:${msg.type}` };
    }
  }

  /**
   * Feeds a raw `KWC1` frame string (or JSON string/object) from the transport.
   */
  async function handleIncomingFrame(raw, nowMs = Date.now()) {
    if (typeof raw === 'string' && raw.startsWith('KWC1|')) {
      const assembled = reassembler.push(raw, nowMs);
      if (!assembled.complete) {
        return { handled: false, buffering: true, ...assembled };
      }
      const msg = assembled.json !== null ? assembled.json : null;
      if (!msg) return { handled: false, reason: 'non_json_payload', raw: assembled.raw };
      return handleMessage(msg, nowMs);
    }

    if (typeof raw === 'string') {
      try {
        return handleMessage(JSON.parse(raw), nowMs);
      } catch {
        return { handled: false, reason: 'invalid_json' };
      }
    }

    return handleMessage(raw, nowMs);
  }

  return {
    pushDigest,
    pushVoiceState,
    pushChatMessage,
    handleMessage,
    handleIncomingFrame,
    getState: () => ({
      lastPushedSeq,
      hasDigest: lastDigest !== null,
      processedRequestCount: processedRequests.size,
      pendingReassemblies: reassembler.getPendingCount(),
    }),
    resetCache: () => {
      lastDigestSignature = '';
      lastPushedSeq = -1;
      reassembler.reset();
    },
  };
}
