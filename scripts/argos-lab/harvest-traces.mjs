import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';

function redactSecrets(text) {
  if (typeof text !== 'string') return text;
  return text
    .replace(/\b(xi|xai|sk|gsk|cf|AIza)[-_A-Za-z0-9]{10,}\b/g, '[REDACTED_KEY]')
    .replace(/(Bearer\s+)[A-Za-z0-9._\-]{10,}/gi, '$1[REDACTED_TOKEN]');
}

function deepRedact(value) {
  if (typeof value === 'string') return redactSecrets(value);
  if (Array.isArray(value)) return value.map(deepRedact);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (/apiKey|token|secret|authorization|xi-api-key/i.test(k) && typeof v === 'string' && v.trim()) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = deepRedact(v);
      }
    }
    return out;
  }
  return value;
}

function percentile(values, p) {
  if (!values || values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export function resolveDefaultKiteAppDataDir() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'Kite Code');
}

export function harvestTraces({ days = 7, baseDir, outPath } = {}) {
  const rootDir = baseDir || resolveDefaultKiteAppDataDir();
  const tracesDir = path.join(rootDir, 'operator-traces');
  const callsDir = path.join(rootDir, 'voice-calls');
  const cutoffMs = Date.now() - Math.max(1, days) * 24 * 60 * 60 * 1000;

  const summary = {
    generatedAt: new Date().toISOString(),
    days,
    tracesDir,
    callsDir,
    filesScanned: { traceJsonl: 0, voiceCalls: 0 },
    eventsTotal: 0,
    uniqueTurns: 0,
    eventCounts: {},
    plannerByProvider: {},
    ttsFirstAudioByEngine: {},
    ttsErrors: [],
    sttSummary: { events: 0, errors: 0, samples: [] },
    ttfaMs: { count: 0, p50: null, p95: null },
    voiceCalls: { count: 0, avgTurns: 0, recentErrors: [] },
    topFailures: [],
  };

  const turnIds = new Set();
  const ttfaValues = [];
  const failureCounts = new Map();
  const recordFailure = (bucket, sample) => {
    const prev = failureCounts.get(bucket) || { bucket, count: 0, sample: null };
    prev.count += 1;
    if (!prev.sample && sample) prev.sample = deepRedact(sample);
    failureCounts.set(bucket, prev);
  };

  if (fs.existsSync(tracesDir)) {
    const entries = fs.readdirSync(tracesDir).filter((f) => f.endsWith('.jsonl')).sort();
    for (const file of entries) {
      const fullPath = path.join(tracesDir, file);
      const stat = fs.statSync(fullPath);
      if (stat.mtimeMs < cutoffMs) continue;
      summary.filesScanned.traceJsonl += 1;
      const lines = fs.readFileSync(fullPath, 'utf8').split(/\r?\n/).filter(Boolean);
      for (const line of lines) {
        let ev;
        try {
          ev = JSON.parse(line);
        } catch {
          continue;
        }
        summary.eventsTotal += 1;
        if (ev.turnId) turnIds.add(ev.turnId);
        const evName = String(ev.ev || ev.event || 'unknown');
        summary.eventCounts[evName] = (summary.eventCounts[evName] || 0) + 1;

        if (evName === 'tts.first_audio') {
          const eng = String(ev.engine || 'unknown');
          summary.ttsFirstAudioByEngine[eng] = (summary.ttsFirstAudioByEngine[eng] || 0) + 1;
          if (typeof ev.ttfaMs === 'number' && Number.isFinite(ev.ttfaMs)) {
            ttfaValues.push(ev.ttfaMs);
          }
        } else if (evName === 'tts.error') {
          const item = deepRedact({
            ts: ev.ts,
            engine: ev.engine,
            stage: ev.stage,
            fallbackEngine: ev.fallbackEngine,
            error: ev.error,
          });
          if (summary.ttsErrors.length < 25) summary.ttsErrors.push(item);
          recordFailure(`tts:${ev.stage || 'unknown'}:${String(ev.error || '').slice(0, 64)}`, item);
        } else if (evName.startsWith('llm.') || evName === 'planner.result' || evName === 'planner.error') {
          const prov = String(ev.provider || 'unknown');
          if (!summary.plannerByProvider[prov]) {
            summary.plannerByProvider[prov] = { ok: 0, error: 0, timeout: 0 };
          }
          const isErr = Boolean(ev.error || ev.ok === false || evName.includes('error'));
          if (isErr) {
            const errStr = String(ev.error || ev.reason || evName);
            if (/timeout|timed out/i.test(errStr)) {
              summary.plannerByProvider[prov].timeout += 1;
              recordFailure(`planner:${prov}:timeout`, { prov, model: ev.model, errStr });
            } else {
              summary.plannerByProvider[prov].error += 1;
              recordFailure(`planner:${prov}:${errStr.slice(0, 64)}`, { prov, model: ev.model, errStr });
            }
          } else {
            summary.plannerByProvider[prov].ok += 1;
          }
        } else if (evName.startsWith('stt.')) {
          summary.sttSummary.events += 1;
          if (ev.error || evName.includes('error') || ev.ok === false) {
            summary.sttSummary.errors += 1;
            recordFailure(`stt:${String(ev.error || evName).slice(0, 64)}`, ev);
          } else if (summary.sttSummary.samples.length < 10 && ev.text) {
            summary.sttSummary.samples.push(redactSecrets(String(ev.text).slice(0, 120)));
          }
        } else if (ev.error || ev.ok === false) {
          recordFailure(`event:${evName}:${String(ev.error || '').slice(0, 64)}`, ev);
        }
      }
    }
  }

  let totalCallTurns = 0;
  if (fs.existsSync(callsDir)) {
    const entries = fs.readdirSync(callsDir).filter((f) => f.endsWith('.json')).sort();
    for (const file of entries) {
      const fullPath = path.join(callsDir, file);
      const stat = fs.statSync(fullPath);
      if (stat.mtimeMs < cutoffMs) continue;
      summary.filesScanned.voiceCalls += 1;
      try {
        const call = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
        summary.voiceCalls.count += 1;
        const turns = Array.isArray(call.turns) ? call.turns : [];
        totalCallTurns += turns.length;
        for (const t of turns) {
          if (t && (t.error || t.overallSuccess === false)) {
            const item = deepRedact({
              file,
              transcript: t.transcript || t.input,
              provider: t.provider,
              error: t.error || t.fallbackReason,
            });
            if (summary.voiceCalls.recentErrors.length < 15) {
              summary.voiceCalls.recentErrors.push(item);
            }
            recordFailure(`call:${String(t.provider || 'unknown')}:${String(item.error || 'failed').slice(0, 60)}`, item);
          }
        }
      } catch {}
    }
  }

  summary.uniqueTurns = turnIds.size;
  summary.ttfaMs = {
    count: ttfaValues.length,
    p50: percentile(ttfaValues, 50),
    p95: percentile(ttfaValues, 95),
  };
  summary.voiceCalls.avgTurns =
    summary.voiceCalls.count > 0 ? Number((totalCallTurns / summary.voiceCalls.count).toFixed(2)) : 0;
  summary.topFailures = Array.from(failureCounts.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 12);

  const reportFile = outPath || path.resolve(process.cwd(), 'test-results', 'argos-lab', 'trace-report.json');
  fs.mkdirSync(path.dirname(reportFile), { recursive: true });
  fs.writeFileSync(reportFile, JSON.stringify(summary, null, 2));

  return { summary, reportFile };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const daysIdx = process.argv.indexOf('--days');
  const days = daysIdx >= 0 && Number(process.argv[daysIdx + 1]) > 0 ? Number(process.argv[daysIdx + 1]) : 7;
  const asJson = process.argv.includes('--json');
  const { summary, reportFile } = harvestTraces({ days });

  if (asJson) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`[argos-lab] Harvested ${summary.eventsTotal} events across ${summary.uniqueTurns} turns (${summary.filesScanned.traceJsonl} trace files, ${summary.filesScanned.voiceCalls} voice calls).`);
    console.log(`[argos-lab] TTS engines (first_audio): ${JSON.stringify(summary.ttsFirstAudioByEngine)} | TTFA p50=${summary.ttfaMs.p50 ?? 'n/a'}ms p95=${summary.ttfaMs.p95 ?? 'n/a'}ms`);
    console.log(`[argos-lab] Planner providers: ${JSON.stringify(summary.plannerByProvider)}`);
    if (summary.topFailures.length > 0) {
      console.log('[argos-lab] Top failure buckets:');
      for (const f of summary.topFailures.slice(0, 6)) {
        console.log(`  - (${f.count}x) ${f.bucket}`);
      }
    }
    console.log(`[argos-lab] Report saved -> ${reportFile}`);
  }
}
