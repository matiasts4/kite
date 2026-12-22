/**
 * Pure ES module state machine for Android Bluetooth HFP/SCO 16 kHz audio.
 *
 * Lifecycles:
 * - `Hablar` (dictate):
 *     idle -> acquiring_sco -> recording -> transcribing -> sending -> replying -> idle
 * - `Llamar` (call):
 *     idle -> acquiring_sco -> in_call -> ending -> idle
 *
 * Safety invariant: SCO is guaranteed to be released exactly once per acquire
 * on completion, stop/hangup, error, or Bluetooth disconnect.
 */

export const DICTATE_STATES = [
  'idle',
  'acquiring_sco',
  'recording',
  'transcribing',
  'sending',
  'replying',
];

export const CALL_STATES = ['idle', 'acquiring_sco', 'in_call', 'ending'];

/**
 * Creates a deterministic HFP/SCO voice state machine controller.
 */
export function createVoiceScoStateMachine(options = {}) {
  const onAcquireSco = options.onAcquireSco || (async () => true);
  const onReleaseSco = options.onReleaseSco || (async () => {});
  const onStateChange = options.onStateChange || (() => {});

  let mode = 'idle'; // idle | dictate | call
  let state = 'idle';
  let agentId = null;
  let threadId = null;
  let reqId = null;
  let scoActive = false;
  let scoAcquireCount = 0;
  let scoReleaseCount = 0;
  let lastError = null;
  let history = ['idle'];

  function snapshot() {
    return {
      mode,
      state,
      agentId,
      threadId,
      reqId,
      scoActive,
      scoAcquireCount,
      scoReleaseCount,
      lastError,
      sampleRateHz: 16000,
      channels: 1,
      encoding: 'pcm16',
      history: [...history],
    };
  }

  function transition(nextState) {
    state = nextState;
    history.push(nextState);
    onStateChange(snapshot());
  }

  async function releaseScoSafely(reason = 'done') {
    if (!scoActive) return false;
    scoActive = false;
    scoReleaseCount += 1;
    try {
      await onReleaseSco({ reason, mode, agentId, threadId, reqId });
    } catch {
      // Never swallow state reset even if native audio teardown throws.
    }
    return true;
  }

  function resetToIdle() {
    mode = 'idle';
    agentId = null;
    threadId = null;
    reqId = null;
    transition('idle');
  }

  async function startDictate({ agentId: aid, threadId: tid, reqId: rid } = {}) {
    if (state !== 'idle') {
      throw new Error(`Cannot start dictate from state "${state}"`);
    }
    history = ['idle'];
    lastError = null;
    mode = 'dictate';
    agentId = aid || 'argos';
    threadId = tid || null;
    reqId = rid || null;

    transition('acquiring_sco');
    try {
      const ok = await onAcquireSco({
        sampleRateHz: 16000,
        channels: 1,
        mode: 'dictate',
        agentId,
      });
      if (!ok) {
        throw new Error('sco_acquire_failed');
      }
      scoActive = true;
      scoAcquireCount += 1;
      transition('recording');
      return snapshot();
    } catch (err) {
      lastError = err?.message || 'sco_acquire_error';
      await releaseScoSafely('acquire_error');
      resetToIdle();
      return snapshot();
    }
  }

  async function beginTranscribing() {
    if (mode !== 'dictate' || state !== 'recording') {
      throw new Error(`Invalid transition to transcribing from "${mode}:${state}"`);
    }
    // Mic capture is complete — release SCO immediately before network STT upload.
    await releaseScoSafely('capture_complete');
    transition('transcribing');
    return snapshot();
  }

  function beginSending() {
    if (mode !== 'dictate' || state !== 'transcribing') {
      throw new Error(`Invalid transition to sending from "${mode}:${state}"`);
    }
    transition('sending');
    return snapshot();
  }

  function beginReplying() {
    if (mode !== 'dictate' || state !== 'sending') {
      throw new Error(`Invalid transition to replying from "${mode}:${state}"`);
    }
    transition('replying');
    return snapshot();
  }

  async function finishDictate() {
    if (mode !== 'dictate') return snapshot();
    await releaseScoSafely('dictate_finish');
    resetToIdle();
    return snapshot();
  }

  async function startCall({ agentId: aid, threadId: tid, reqId: rid } = {}) {
    if (state !== 'idle') {
      throw new Error(`Cannot start call from state "${state}"`);
    }
    history = ['idle'];
    lastError = null;
    mode = 'call';
    agentId = aid || 'argos';
    threadId = tid || null;
    reqId = rid || null;

    transition('acquiring_sco');
    try {
      const ok = await onAcquireSco({
        sampleRateHz: 16000,
        channels: 1,
        mode: 'call',
        agentId,
      });
      if (!ok) {
        throw new Error('sco_acquire_failed');
      }
      scoActive = true;
      scoAcquireCount += 1;
      transition('in_call');
      return snapshot();
    } catch (err) {
      lastError = err?.message || 'sco_acquire_error';
      await releaseScoSafely('acquire_error');
      resetToIdle();
      return snapshot();
    }
  }

  async function endCall(reason = 'hangup') {
    if (mode !== 'call') return snapshot();
    transition('ending');
    await releaseScoSafely(reason);
    resetToIdle();
    return snapshot();
  }

  async function onError(err) {
    lastError = typeof err === 'string' ? err : err?.message || 'voice_error';
    if (mode === 'call' && state === 'in_call') {
      transition('ending');
    }
    await releaseScoSafely(`error:${lastError}`);
    resetToIdle();
    return snapshot();
  }

  async function onBluetoothDisconnect() {
    lastError = 'bluetooth_disconnected';
    if (mode === 'call' && state === 'in_call') {
      transition('ending');
    }
    await releaseScoSafely('bluetooth_disconnected');
    resetToIdle();
    return snapshot();
  }

  return {
    getSnapshot: snapshot,
    startDictate,
    beginTranscribing,
    beginSending,
    beginReplying,
    finishDictate,
    startCall,
    endCall,
    onError,
    onBluetoothDisconnect,
  };
}
