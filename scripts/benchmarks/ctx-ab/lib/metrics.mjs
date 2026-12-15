/**
 * Honest token, cache-hit, effective-token, and net-USD accounting for Live A/B trials.
 *
 * Key invariant: `contextInput = freshInput + cacheRead + cacheWrite` so cached prefix
 * reads are never hidden from total context size.
 */

export const DEFAULT_WEIGHTS = Object.freeze({
  fresh: 1.0,
  cacheRead: 0.1,
  cacheWrite: 1.25,
  output: 5.0,
});

export const DEFAULT_RATES_PER_1M = Object.freeze({
  fresh: 3.0,
  cacheRead: 0.3,
  cacheWrite: 3.75,
  output: 15.0,
});

function toNonNegInt(val) {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * Parse JSONL transcript text into normalized step usage events.
 * Supports `step_finish`, `usage`, and `kite-native-agent` event shapes.
 */
export function parseTranscriptJsonl(jsonlText) {
  if (!jsonlText || typeof jsonlText !== 'string') {
    return [];
  }
  const events = [];
  for (const rawLine of jsonlText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !line.startsWith('{')) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }

    const usage = obj.usage ?? obj.tokens ?? obj.part?.tokens ?? obj.data?.usage ?? null;
    const isUsageEvent =
      obj.type === 'step_finish' ||
      obj.type === 'usage' ||
      obj.type === 'kite-native-agent' ||
      usage !== null;

    if (!isUsageEvent && !obj.sessionId && !obj.session_id) {
      continue;
    }

    const freshInput = toNonNegInt(
      usage?.input_tokens ?? usage?.input ?? obj.input_tokens ?? obj.freshInput ?? 0,
    );
    const cacheRead = toNonNegInt(
      usage?.cache_read_input_tokens ??
        usage?.cache_read ??
        usage?.cacheRead ??
        obj.cache_read_input_tokens ??
        0,
    );
    const cacheWrite = toNonNegInt(
      usage?.cache_creation_input_tokens ??
        usage?.cache_creation_5m_input_tokens ??
        usage?.cache_write ??
        usage?.cacheWrite ??
        obj.cache_creation_input_tokens ??
        0,
    );
    const output = toNonNegInt(
      usage?.output_tokens ?? usage?.output ?? obj.output_tokens ?? obj.output ?? 0,
    );
    const mechanismOverhead = toNonNegInt(
      obj.mechanismOverheadTokens ??
        obj.mechanism_overhead_tokens ??
        usage?.mechanism_overhead_tokens ??
        0,
    );

    const hasTokens = freshInput + cacheRead + cacheWrite + output > 0;
    const optimizerActive = Boolean(
      obj.optimizerActive ?? obj.optimizer_active ?? obj.kiteCtxActive ?? false,
    );
    const sessionId = obj.sessionId ?? obj.session_id ?? null;

    if (hasTokens || obj.type === 'step_finish' || sessionId || optimizerActive) {
      events.push({
        type: obj.type ?? 'usage',
        sessionId,
        freshInput,
        cacheRead,
        cacheWrite,
        output,
        mechanismOverhead,
        optimizerActive,
      });
    }
  }
  return events;
}

/**
 * Aggregate normalized transcript events into session-level metrics.
 */
export function computeSessionMetrics(events, opts = {}) {
  const weights = { ...DEFAULT_WEIGHTS, ...(opts.weights ?? {}) };
  const rates = { ...DEFAULT_RATES_PER_1M, ...(opts.ratesPer1M ?? {}) };

  let freshInput = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let output = 0;
  let mechanismOverheadTokens = 0;
  let steps = 0;
  let sessionId = null;
  let optimizerTelemetryCount = 0;

  for (const ev of events) {
    if (ev.sessionId && !sessionId) {
      sessionId = String(ev.sessionId);
    }
    if (ev.optimizerActive) {
      optimizerTelemetryCount += 1;
    }
    const stepTokens = ev.freshInput + ev.cacheRead + ev.cacheWrite + ev.output;
    if (stepTokens > 0 || ev.type === 'step_finish') {
      steps += 1;
    }
    freshInput += ev.freshInput;
    cacheRead += ev.cacheRead;
    cacheWrite += ev.cacheWrite;
    output += ev.output;
    mechanismOverheadTokens += ev.mechanismOverhead;
  }

  // Honest contextInput always includes cacheRead (and cacheWrite).
  const contextInput = freshInput + cacheRead + cacheWrite;
  const cacheHitPct = contextInput > 0 ? (cacheRead / contextInput) * 100 : 0;

  const effectiveTokens =
    freshInput * weights.fresh +
    cacheRead * weights.cacheRead +
    cacheWrite * weights.cacheWrite +
    output * weights.output;

  const estimatedUsd =
    (freshInput * rates.fresh +
      cacheRead * rates.cacheRead +
      cacheWrite * rates.cacheWrite +
      output * rates.output) /
    1_000_000;

  return {
    sessionId,
    steps,
    freshInput,
    cacheRead,
    cacheWrite,
    contextInput,
    cacheHitPct,
    output,
    mechanismOverheadTokens,
    effectiveTokens,
    estimatedUsd,
    optimizerTelemetryCount,
  };
}

/**
 * Compute honest net savings between a baseline and optimized metrics pair,
 * subtracting `mechanismOverheadTokens` from raw token savings.
 */
export function computeNetSavings(baseline, optimized, opts = {}) {
  const weights = { ...DEFAULT_WEIGHTS, ...(opts.weights ?? {}) };
  const rates = { ...DEFAULT_RATES_PER_1M, ...(opts.ratesPer1M ?? {}) };

  const grossEffectiveSaved = baseline.effectiveTokens - optimized.effectiveTokens;
  const overheadEffective = optimized.mechanismOverheadTokens * weights.fresh;
  const netEffectiveSaved = grossEffectiveSaved - overheadEffective;

  const overheadUsd = (optimized.mechanismOverheadTokens * rates.fresh) / 1_000_000;
  const grossUsdSaved = baseline.estimatedUsd - optimized.estimatedUsd;
  const netUsdSaved = grossUsdSaved - overheadUsd;

  return {
    grossEffectiveSaved,
    netEffectiveSaved,
    grossUsdSaved,
    netUsdSaved,
    overheadTokens: optimized.mechanismOverheadTokens,
  };
}
