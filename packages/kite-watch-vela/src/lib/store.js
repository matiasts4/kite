/**
 * Pure deterministic state store for Xiaomi Watch S4 (`M2425W1`) companion UI.
 *
 * Enforces:
 * - Curated roster cap (`<= 6` agents: Argos + pinned)
 * - Canonical Pack figure sprite lookup (`figureId` x `liveState`)
 * - Idempotent outbound `reqId` generation
 * - `onShow` refresh cooldown throttle (`>= 2000ms`)
 * - Slow-turn (`> 12000ms`) async job polling & `/last` recovery without duplicates
 * - Fail-closed approval machine (`CRITICAL` 2-step arm+confirm, BT disconnect reset, dual-resolution clear)
 * - 2-tap `ESTOP` arm+confirm machine (`4000ms` window)
 */

import { lookupSpritePath } from './spriteManifest.js';

export const MAX_ROSTER_SIZE = 6;
export const MAX_RECENT_MESSAGES = 4;
export const MAX_MESSAGE_CHARS = 240;
export const MAX_APPROVAL_SUMMARY_CHARS = 40;
export const ON_SHOW_COOLDOWN_MS = 2000;
export const SLOW_TURN_THRESHOLD_MS = 12000;
export const ESTOP_ARM_WINDOW_MS = 4000;
export const APPROVAL_ARM_WINDOW_MS = 5000;

const URGENCY_RANK = {
  needs_you: 0,
  issue: 1,
  working: 2,
  waiting: 3,
  done: 4,
  special: 5,
  retired: 6,
};

const VALID_RISK_TIERS = new Set(['low', 'high', 'critical']);

let reqCounter = 0;

/**
 * Generates an idempotent outbound action `reqId`.
 */
export function createRequestId(prefix = 'req', nowMs = Date.now()) {
  reqCounter = (reqCounter + 1) % 0xffffff;
  const cleanPrefix =
    typeof prefix === 'string' && prefix.trim() ? prefix.trim() : 'req';
  const ts = Math.max(0, Math.floor(nowMs)).toString(36);
  const seq = reqCounter.toString(36).padStart(3, '0');
  const entropy = Math.floor(Math.random() * 0xffff)
    .toString(36)
    .padStart(3, '0');
  return `${cleanPrefix}-${ts}-${seq}-${entropy}`;
}

/**
 * Throttles `onShow()` refreshes so wrist-raises never storm Bluetooth.
 */
export function shouldTriggerOnShowRefresh(
  lastFetchMs,
  nowMs,
  cooldownMs = ON_SHOW_COOLDOWN_MS
) {
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) return false;
  if (typeof lastFetchMs !== 'number' || !Number.isFinite(lastFetchMs) || lastFetchMs <= 0) {
    return true;
  }
  return nowMs - lastFetchMs >= cooldownMs;
}

/**
 * Resolves a local Pack sprite path for `(figureId, liveState)`.
 */
export function resolveSpritePath(figureId, liveState) {
  return lookupSpritePath(figureId, liveState);
}

/**
 * Truncates approval summary copy to `<= 40` characters for the round wrist UI.
 */
export function truncateSummary(text, maxLen = MAX_APPROVAL_SUMMARY_CHARS) {
  const clean = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
  if (!clean) return 'Pending action';
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function normalizeRiskTier(tier) {
  const norm = typeof tier === 'string' ? tier.toLowerCase().trim() : '';
  return VALID_RISK_TIERS.has(norm) ? norm : 'high';
}

function normalizeMessageRole(role) {
  return String(role || '').toLowerCase().trim() === 'user' ? 'user' : 'assistant';
}

/**
 * Normalizes multi-line conversation message text up to `MAX_MESSAGE_CHARS`
 * while preserving newline breaks.
 */
export function normalizeMessageText(text, maxLen = MAX_MESSAGE_CHARS) {
  if (typeof text !== 'string') return '';
  const clean = text.replace(/\r\n?/g, '\n').trim();
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function normalizeSingleMessage(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const text = normalizeMessageText(raw.text, MAX_MESSAGE_CHARS);
  if (!text) return null;
  const entry = {
    role: normalizeMessageRole(raw.role),
    text,
  };
  if (Number.isFinite(raw.timestampMs)) {
    entry.timestampMs = raw.timestampMs;
  }
  return entry;
}

function normalizeRecentMessages(rawMessages, fallbackSnippet) {
  const normalized = [];
  if (Array.isArray(rawMessages)) {
    for (const item of rawMessages) {
      const msg = normalizeSingleMessage(item);
      if (msg) normalized.push(msg);
    }
  }
  if (normalized.length > 0) {
    return normalized.slice(-MAX_RECENT_MESSAGES);
  }
  const fallbackText = normalizeMessageText(fallbackSnippet, MAX_MESSAGE_CHARS);
  if (fallbackText) {
    return [{ role: 'assistant', text: fallbackText }];
  }
  return [];
}

function deriveSnippet(rawSnippet, recentMessages) {
  if (typeof rawSnippet === 'string' && rawSnippet.trim()) {
    return rawSnippet.replace(/\r\n?/g, '\n').trim().slice(0, 120);
  }
  if (Array.isArray(recentMessages) && recentMessages.length > 0) {
    const last = recentMessages[recentMessages.length - 1];
    return last.text.replace(/\n+/g, ' ').trim().slice(0, 120);
  }
  return '';
}

function cloneRosterEntry(agent) {
  return {
    ...agent,
    recentMessages: Array.isArray(agent.recentMessages)
      ? agent.recentMessages.map((m) => ({ ...m }))
      : [],
  };
}

function normalizeRoster(rawRoster) {
  if (!Array.isArray(rawRoster)) return [];
  const deduped = [];
  const seen = new Set();

  for (const item of rawRoster) {
    if (!item || typeof item !== 'object') continue;
    const agentId = String(item.agentId || '').trim();
    if (!agentId || seen.has(agentId)) continue;
    seen.add(agentId);

    const figureId = String(item.figureId || (agentId === 'argos' ? 'argos' : 'alpha'))
      .toLowerCase()
      .trim();
    const liveState = String(item.liveState || 'waiting').toLowerCase().trim();
    const recentMessages = normalizeRecentMessages(item.recentMessages, item.lastSnippet);
    const lastSnippet = deriveSnippet(item.lastSnippet, recentMessages);

    deduped.push({
      agentId,
      name: String(item.name || agentId).slice(0, 24),
      figureId,
      liveState,
      spritePath: resolveSpritePath(figureId, liveState),
      activeThreadId: item.activeThreadId ? String(item.activeThreadId) : null,
      machine: item.machine ? String(item.machine).slice(0, 20) : 'local',
      lastSnippet,
      recentMessages,
      unreadCount: Number.isFinite(item.unreadCount) ? Math.max(0, item.unreadCount) : 0,
      pinned: Boolean(item.pinned || agentId === 'argos'),
      order: Number.isFinite(item.order) ? item.order : 999,
    });
  }

  deduped.sort((a, b) => {
    const aIsArgos = a.agentId === 'argos' ? 0 : 1;
    const bIsArgos = b.agentId === 'argos' ? 0 : 1;
    const ua = URGENCY_RANK[a.liveState] ?? 5;
    const ub = URGENCY_RANK[b.liveState] ?? 5;
    if (ua !== ub) return ua - ub;
    if (aIsArgos !== bIsArgos) return aIsArgos - bIsArgos;
    return a.order - b.order;
  });

  return deduped.slice(0, MAX_ROSTER_SIZE);
}

function normalizeApprovals(rawApprovals) {
  if (!Array.isArray(rawApprovals)) return [];
  const out = [];
  const seen = new Set();

  for (const item of rawApprovals) {
    if (!item || typeof item !== 'object') continue;
    const approvalId = String(item.approvalId || '').trim();
    if (!approvalId || seen.has(approvalId)) continue;
    seen.add(approvalId);

    out.push({
      approvalId,
      threadId: item.threadId ? String(item.threadId) : null,
      agentId: item.agentId ? String(item.agentId) : null,
      riskTier: normalizeRiskTier(item.riskTier),
      summary: truncateSummary(item.summary, MAX_APPROVAL_SUMMARY_CHARS),
      machine: item.machine ? String(item.machine).slice(0, 20) : 'local',
      createdAtUnixMs: Number.isFinite(item.createdAtUnixMs) ? item.createdAtUnixMs : 0,
    });
  }

  const tierRank = { critical: 0, high: 1, low: 2 };
  out.sort((a, b) => {
    const ra = tierRank[a.riskTier] ?? 1;
    const rb = tierRank[b.riskTier] ?? 1;
    if (ra !== rb) return ra - rb;
    return b.createdAtUnixMs - a.createdAtUnixMs;
  });

  return out;
}

/**
 * Creates a deterministic Watch S4 companion store.
 */
export function createWatchStore(options = {}) {
  const onShowCooldownMs = options.onShowCooldownMs ?? ON_SHOW_COOLDOWN_MS;
  const slowTurnThresholdMs = options.slowTurnThresholdMs ?? SLOW_TURN_THRESHOLD_MS;
  const estopArmWindowMs = options.estopArmWindowMs ?? ESTOP_ARM_WINDOW_MS;
  const approvalArmWindowMs = options.approvalArmWindowMs ?? APPROVAL_ARM_WINDOW_MS;

  const subscribers = new Set();

  const state = {
    connected: false,
    roster: normalizeRoster(
      options.initialRoster || [
        {
          agentId: 'argos',
          name: 'Argos',
          figureId: 'argos',
          liveState: 'waiting',
          lastSnippet: 'Ready on wrist',
          pinned: true,
          order: 0,
        },
      ]
    ),
    selectedIndex: 0,
    pendingApprovals: [],
    inFlightDecisions: {}, // approvalId -> { reqId, decision, atMs }
    armedApproval: null, // { approvalId, armedAtMs, expiresAtMs }
    estopActive: false,
    estopArmed: null, // { armedAtMs, expiresAtMs }
    latestSeq: 0,
    runningCount: 0,
    lastDigestAtMs: 0,
    lastFetchAtMs: 0,
    voice: {
      mode: 'idle', // idle | dictate | call
      status: 'idle', // idle | listening | thinking | speaking | in_call | polling_last | ended | error
      agentId: null,
      threadId: null,
      reqId: null,
      startedAtMs: 0,
      snippet: '',
      needsLastRecovery: false,
      lastPollAtMs: 0,
    },
    smoke: {
      lastPingAtMs: 0,
      lastPingId: null,
      lastPongRttMs: null,
      pongCount: 0,
      firmwareHint: 'M2425W1',
    },
  };

  function notify() {
    const snap = getSnapshot();
    for (const listener of subscribers) {
      listener(snap);
    }
  }

  function getSnapshot() {
    const currentAgent = state.roster[state.selectedIndex] || state.roster[0] || null;
    return {
      ...state,
      roster: state.roster.map(cloneRosterEntry),
      pendingApprovals: state.pendingApprovals.map((a) => ({ ...a })),
      inFlightDecisions: { ...state.inFlightDecisions },
      armedApproval: state.armedApproval ? { ...state.armedApproval } : null,
      estopArmed: state.estopArmed ? { ...state.estopArmed } : null,
      voice: { ...state.voice },
      smoke: { ...state.smoke },
      currentAgent: currentAgent ? cloneRosterEntry(currentAgent) : null,
      pendingApprovalCount: state.pendingApprovals.length,
    };
  }

  function subscribe(listener) {
    subscribers.add(listener);
    return () => subscribers.delete(listener);
  }

  function requestOnShowRefresh(nowMs = Date.now()) {
    if (!shouldTriggerOnShowRefresh(state.lastFetchAtMs, nowMs, onShowCooldownMs)) {
      return { shouldFetch: false, reqId: null };
    }
    state.lastFetchAtMs = nowMs;
    const reqId = createRequestId('digest', nowMs);
    notify();
    return { shouldFetch: true, reqId };
  }

  function applyDigest(digest, nowMs = Date.now()) {
    if (!digest || typeof digest !== 'object') return getSnapshot();

    // Ignore stale out-of-order sequences when both provide numeric latestSeq.
    if (
      typeof digest.latestSeq === 'number' &&
      state.latestSeq > 0 &&
      digest.latestSeq < state.latestSeq
    ) {
      return getSnapshot();
    }

    const prevSelectedId = state.roster[state.selectedIndex]?.agentId || null;

    if (Array.isArray(digest.roster)) {
      state.roster = normalizeRoster(digest.roster);
    }

    if (prevSelectedId) {
      const idx = state.roster.findIndex((a) => a.agentId === prevSelectedId);
      state.selectedIndex = idx >= 0 ? idx : 0;
    } else {
      state.selectedIndex = 0;
    }

    // Reconcile dual-resolution: clear approvals no longer present in authoritative digest.
    const nextApprovals = normalizeApprovals(digest.pendingApprovals);
    const activeIds = new Set(nextApprovals.map((a) => a.approvalId));
    state.pendingApprovals = nextApprovals;

    if (state.armedApproval && !activeIds.has(state.armedApproval.approvalId)) {
      state.armedApproval = null;
    }
    for (const id of Object.keys(state.inFlightDecisions)) {
      if (!activeIds.has(id)) {
        delete state.inFlightDecisions[id];
      }
    }

    if (typeof digest.estopActive === 'boolean') {
      state.estopActive = digest.estopActive;
    }
    if (typeof digest.runningCount === 'number') {
      state.runningCount = Math.max(0, digest.runningCount);
    }
    if (typeof digest.latestSeq === 'number') {
      state.latestSeq = digest.latestSeq;
    }

    state.lastDigestAtMs = nowMs;
    state.connected = true;

    // Clear recovery flag once fresh reply snippet arrives for the active voice agent.
    if (state.voice.needsLastRecovery && state.voice.agentId) {
      const agent = state.roster.find((a) => a.agentId === state.voice.agentId);
      if (agent && agent.lastSnippet) {
        state.voice.snippet = agent.lastSnippet;
        state.voice.needsLastRecovery = false;
        if (state.voice.status === 'polling_last') {
          state.voice.status = 'idle';
          state.voice.mode = 'idle';
        }
      }
    }

    notify();
    return getSnapshot();
  }

  function nextAgent() {
    if (state.roster.length === 0) return null;
    state.selectedIndex = (state.selectedIndex + 1) % state.roster.length;
    notify();
    return cloneRosterEntry(state.roster[state.selectedIndex]);
  }

  function prevAgent() {
    if (state.roster.length === 0) return null;
    state.selectedIndex =
      (state.selectedIndex - 1 + state.roster.length) % state.roster.length;
    notify();
    return cloneRosterEntry(state.roster[state.selectedIndex]);
  }

  function selectAgent(agentId) {
    const idx = state.roster.findIndex((a) => a.agentId === agentId);
    if (idx === -1) return null;
    state.selectedIndex = idx;
    notify();
    return cloneRosterEntry(state.roster[idx]);
  }

  /**
   * Appends a single message to an agent's bounded chronological conversation
   * history (`<= MAX_RECENT_MESSAGES`, multi-line preserved up to 240 chars).
   */
  function appendConversationMessage(agentId, message = {}) {
    const targetId = String(agentId || '').trim();
    const target = state.roster.find((a) => a.agentId === targetId);
    if (!target) return getSnapshot();

    const normalized = normalizeSingleMessage(message);
    if (!normalized) return getSnapshot();

    const existing = Array.isArray(target.recentMessages) ? target.recentMessages : [];
    const next = [...existing, normalized].slice(-MAX_RECENT_MESSAGES);
    target.recentMessages = next;

    const previewLine = normalized.text.replace(/\n+/g, ' ').trim().slice(0, 120);
    if (normalized.role === 'assistant' || !target.lastSnippet) {
      target.lastSnippet = previewLine;
    }

    if (normalized.role === 'assistant' && state.voice.agentId === target.agentId) {
      state.voice.snippet = normalized.text.slice(0, 140);
      if (state.voice.needsLastRecovery) {
        state.voice.needsLastRecovery = false;
        if (state.voice.status === 'polling_last') {
          state.voice.status = 'idle';
          state.voice.mode = 'idle';
        }
      }
    }

    notify();
    return getSnapshot();
  }

  function beginVoiceTurn({ mode, agentId, threadId, nowMs = Date.now(), reqId }) {
    const resolvedMode = mode === 'call' ? 'call' : 'dictate';
    const actionReqId = reqId || createRequestId(resolvedMode === 'call' ? 'call' : 'dict', nowMs);
    state.voice = {
      mode: resolvedMode,
      status: resolvedMode === 'call' ? 'in_call' : 'listening',
      agentId: agentId || state.roster[state.selectedIndex]?.agentId || 'argos',
      threadId: threadId ?? state.roster[state.selectedIndex]?.activeThreadId ?? null,
      reqId: actionReqId,
      startedAtMs: nowMs,
      snippet: '',
      needsLastRecovery: false,
      lastPollAtMs: 0,
    };
    notify();
    return {
      type: resolvedMode === 'call' ? 'voice.call.start' : 'voice.dictate',
      agentId: state.voice.agentId,
      threadId: state.voice.threadId,
      reqId: actionReqId,
    };
  }

  function updateVoiceState(event, nowMs = Date.now()) {
    if (!event || typeof event !== 'object') return getSnapshot();
    if (event.reqId && state.voice.reqId && event.reqId !== state.voice.reqId) {
      return getSnapshot();
    }
    if (typeof event.status === 'string') {
      state.voice.status = event.status;
    }
    if (typeof event.snippet === 'string') {
      state.voice.snippet = event.snippet.slice(0, 140);
      const target = state.roster.find((a) => a.agentId === (event.agentId || state.voice.agentId));
      if (target) target.lastSnippet = state.voice.snippet;
    }
    if (typeof event.text === 'string' && event.text.trim()) {
      const target = state.roster.find((a) => a.agentId === (event.agentId || state.voice.agentId));
      const msg = normalizeSingleMessage({
        role: event.role || 'assistant',
        text: event.text,
        timestampMs: Number.isFinite(event.timestampMs)
          ? event.timestampMs
          : Number.isFinite(event.atMs)
          ? event.atMs
          : nowMs,
      });
      if (target && msg) {
        const list = Array.isArray(target.recentMessages) ? target.recentMessages : [];
        const tail = list[list.length - 1];
        if (!tail || tail.role !== msg.role || tail.text !== msg.text) {
          target.recentMessages = [...list, msg].slice(-MAX_RECENT_MESSAGES);
        }
        if (msg.role === 'assistant') {
          target.lastSnippet = msg.text.replace(/\n+/g, ' ').trim().slice(0, 120);
          state.voice.snippet = msg.text.slice(0, 140);
        }
      }
    }
    if (event.status === 'idle' || event.status === 'ended' || event.status === 'error') {
      state.voice.mode = 'idle';
      state.voice.needsLastRecovery = false;
      state.voice.startedAtMs = 0;
    }
    state.voice.lastPollAtMs = nowMs;
    notify();
    return getSnapshot();
  }

  function stopVoiceTurn(nowMs = Date.now()) {
    const prev = { ...state.voice };
    state.voice.mode = 'idle';
    state.voice.status = 'idle';
    state.voice.startedAtMs = 0;
    state.voice.needsLastRecovery = false;
    notify();
    return {
      type: prev.mode === 'call' ? 'voice.call.stop' : 'voice.stop',
      agentId: prev.agentId,
      threadId: prev.threadId,
      reqId: createRequestId('vstop', nowMs),
      targetReqId: prev.reqId,
    };
  }

  /**
   * Slow-turn guard: turns running longer than `12000ms` move cleanly to
   * async `/last` polling instead of leaving the watch frozen or re-sending.
   */
  function checkSlowTurn(nowMs = Date.now()) {
    const v = state.voice;
    const activeTurn =
      v.mode === 'dictate' &&
      v.startedAtMs > 0 &&
      (v.status === 'listening' || v.status === 'thinking');

    if (!activeTurn) {
      return { shouldPollLast: false, reqId: null, agentId: null, threadId: null };
    }

    if (nowMs - v.startedAtMs > slowTurnThresholdMs) {
      v.status = 'polling_last';
      v.needsLastRecovery = true;
      v.lastPollAtMs = nowMs;
      notify();
      return {
        shouldPollLast: true,
        reqId: v.reqId,
        agentId: v.agentId,
        threadId: v.threadId,
      };
    }
    return { shouldPollLast: false, reqId: v.reqId, agentId: v.agentId, threadId: v.threadId };
  }

  function tapApprove(approvalId, nowMs = Date.now()) {
    const item = state.pendingApprovals.find((a) => a.approvalId === approvalId);
    if (!item) {
      state.armedApproval = null;
      notify();
      return { action: 'ignored', reason: 'not_found', approvalId };
    }

    // Fail-closed: never issue an approval while disconnected.
    if (!state.connected) {
      state.armedApproval = null;
      notify();
      return { action: 'blocked', reason: 'disconnected', approvalId };
    }

    if (item.riskTier === 'critical') {
      const armed = state.armedApproval;
      const isArmedForSame =
        armed && armed.approvalId === approvalId && nowMs <= armed.expiresAtMs;

      if (!isArmedForSame) {
        state.armedApproval = {
          approvalId,
          armedAtMs: nowMs,
          expiresAtMs: nowMs + approvalArmWindowMs,
        };
        notify();
        return {
          action: 'armed',
          approvalId,
          riskTier: 'critical',
          expiresAtMs: state.armedApproval.expiresAtMs,
        };
      }
      state.armedApproval = null;
    } else {
      state.armedApproval = null;
    }

    const existing = state.inFlightDecisions[approvalId];
    const reqId = existing?.reqId || createRequestId('apr', nowMs);
    state.inFlightDecisions[approvalId] = {
      reqId,
      decision: 'approve',
      atMs: nowMs,
    };
    notify();

    return {
      action: 'decide',
      type: 'approval.decide',
      approvalId: item.approvalId,
      threadId: item.threadId,
      agentId: item.agentId,
      decision: 'approve',
      riskTier: item.riskTier,
      reqId,
    };
  }

  function tapDeny(approvalId, nowMs = Date.now()) {
    const item = state.pendingApprovals.find((a) => a.approvalId === approvalId);
    state.armedApproval = null;
    if (!item) {
      notify();
      return { action: 'ignored', reason: 'not_found', approvalId };
    }

    const existing = state.inFlightDecisions[approvalId];
    const reqId = existing?.reqId || createRequestId('deny', nowMs);
    state.inFlightDecisions[approvalId] = {
      reqId,
      decision: 'deny',
      atMs: nowMs,
    };
    notify();

    return {
      action: 'decide',
      type: 'approval.decide',
      approvalId: item.approvalId,
      threadId: item.threadId,
      agentId: item.agentId,
      decision: 'deny',
      riskTier: item.riskTier,
      reqId,
    };
  }

  function isApprovalArmed(approvalId, nowMs = Date.now()) {
    if (!state.armedApproval) return false;
    if (nowMs > state.armedApproval.expiresAtMs) return false;
    return state.armedApproval.approvalId === approvalId;
  }

  function tapEstop(nowMs = Date.now()) {
    const armed = state.estopArmed;
    if (armed && nowMs <= armed.expiresAtMs) {
      state.estopArmed = null;
      const reqId = createRequestId('estop', nowMs);
      notify();
      return {
        action: 'activate',
        type: 'estop.activate',
        reqId,
      };
    }

    state.estopArmed = {
      armedAtMs: nowMs,
      expiresAtMs: nowMs + estopArmWindowMs,
    };
    notify();
    return {
      action: 'armed',
      expiresAtMs: state.estopArmed.expiresAtMs,
    };
  }

  function isEstopArmed(nowMs = Date.now()) {
    return Boolean(state.estopArmed && nowMs <= state.estopArmed.expiresAtMs);
  }

  /**
   * Fail-closed disconnect handler: NEVER approves anything, clears armed
   * states, and marks in-flight voice turns for `/last` recovery.
   */
  function onDisconnect(nowMs = Date.now()) {
    state.connected = false;
    state.armedApproval = null;
    state.estopArmed = null;
    state.inFlightDecisions = {};
    if (state.voice.mode === 'dictate' && state.voice.reqId) {
      state.voice.needsLastRecovery = true;
      state.voice.status = 'polling_last';
      state.voice.lastPollAtMs = nowMs;
    } else if (state.voice.mode === 'call') {
      state.voice.mode = 'idle';
      state.voice.status = 'ended';
      state.voice.startedAtMs = 0;
    }
    notify();
    return { approved: false, armedReset: true };
  }

  /**
   * Fail-closed screen timeout handler: NEVER approves anything and resets
   * armed critical approval and ESTOP states.
   */
  function onScreenTimeout() {
    state.armedApproval = null;
    state.estopArmed = null;
    notify();
    return { approved: false, armedReset: true };
  }

  function onReconnect(nowMs = Date.now()) {
    state.connected = true;
    state.armedApproval = null;
    state.estopArmed = null;
    state.lastFetchAtMs = nowMs;

    if (state.voice.needsLastRecovery && state.voice.reqId) {
      notify();
      return {
        shouldFetchLast: true,
        reqId: state.voice.reqId,
        agentId: state.voice.agentId,
        threadId: state.voice.threadId,
      };
    }
    notify();
    return { shouldFetchLast: false, reqId: null, agentId: null, threadId: null };
  }

  function recordPingSent(pingId, nowMs = Date.now()) {
    state.smoke.lastPingId = pingId;
    state.smoke.lastPingAtMs = nowMs;
    notify();
    return { type: 'ping', reqId: pingId, sentAtMs: nowMs };
  }

  function recordPong(msg, nowMs = Date.now()) {
    const sentAt =
      typeof msg?.sentAtMs === 'number' ? msg.sentAtMs : state.smoke.lastPingAtMs;
    const rtt = sentAt > 0 ? Math.max(0, nowMs - sentAt) : null;
    state.smoke.lastPongRttMs = rtt;
    state.smoke.pongCount += 1;
    state.connected = true;
    notify();
    return { rttMs: rtt, pongCount: state.smoke.pongCount };
  }

  return {
    getSnapshot,
    subscribe,
    requestOnShowRefresh,
    applyDigest,
    nextAgent,
    prevAgent,
    selectAgent,
    appendConversationMessage,
    beginVoiceTurn,
    updateVoiceState,
    stopVoiceTurn,
    checkSlowTurn,
    tapApprove,
    tapDeny,
    isApprovalArmed,
    tapEstop,
    isEstopArmed,
    onDisconnect,
    onScreenTimeout,
    onReconnect,
    recordPingSent,
    recordPong,
  };
}
