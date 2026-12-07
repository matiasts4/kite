import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

function loadDotEnvIfPresent() {
  const candidates = [
    path.resolve(process.cwd(), '.env.local'),
    path.resolve(process.cwd(), '.env'),
  ];
  const envMap = {};
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const k = trimmed.slice(0, eq).trim();
      let v = trimmed.slice(eq + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      if (!(k in envMap)) envMap[k] = v;
    }
  }
  return envMap;
}

function getArgValue(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1];
  return undefined;
}

function isValidAudioHeader(buf) {
  if (!buf || buf.length < 16) return false;
  const ascii4 = buf.subarray(0, 4).toString('ascii');
  if (ascii4 === 'RIFF' || ascii4 === 'ID3\u0003' || ascii4.startsWith('ID3') || ascii4 === 'OggS' || ascii4 === 'fLaC') {
    return true;
  }
  // MPEG frame sync (0xFF 0xE0+)
  return buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0;
}

async function runDirectNodeCanary({ apiKey, baseUrl, voiceId, model }) {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const endpoint = `${cleanBase}/v1/text-to-speech/${encodeURIComponent(voiceId)}/stream?output_format=mp3_44100_128`;

  const trySynth = async (attemptModel) => {
    const t0 = Date.now();
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'xi-api-key': apiKey,
      },
      body: JSON.stringify({
        text: 'Prueba silenciosa de voz Argos.',
        model_id: attemptModel,
        voice_settings: { stability: 0.5, similarity_boost: 0.8, speed: 1.0 },
      }),
    });
    const bytes = Buffer.from(await res.arrayBuffer());
    return {
      status: res.status,
      ok: res.ok && bytes.length > 256 && isValidAudioHeader(bytes),
      contentType: res.headers.get('content-type') || '',
      byteLength: bytes.length,
      latencyMs: Date.now() - t0,
      model: attemptModel,
      errorBody: res.ok ? null : bytes.toString('utf8').slice(0, 200),
    };
  };

  let eleven = await trySynth(model);
  if (!eleven.ok && [400, 404, 422, 500, 502, 503].includes(eleven.status) && model !== 'eleven_flash_v2_5') {
    eleven = await trySynth('eleven_flash_v2_5');
  }

  let agyVersion = null;
  let agyOk = false;
  try {
    agyVersion = execFileSync('agy', ['--version'], {
      env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
      encoding: 'utf8',
      timeout: 8000,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }).trim();
    agyOk = agyVersion.length > 0;
  } catch (err) {
    agyVersion = err?.message || 'agy not available';
  }

  return {
    source: 'node-direct',
    silentAudioMode: true,
    elevenlabs: eleven,
    planner: {
      ok: agyOk,
      provider: 'antigravity',
      cliVersion: agyVersion,
    },
  };
}

function findCachedTestBinary() {
  const depsDir = path.resolve(process.cwd(), 'src-tauri', 'target', 'debug', 'deps');
  if (!fs.existsSync(depsDir)) return null;
  const watchFiles = [
    path.resolve(process.cwd(), 'src-tauri', 'src', 'operator_runtime.rs'),
    path.resolve(process.cwd(), 'src-tauri', 'src', 'credentials.rs'),
    path.resolve(process.cwd(), 'src-tauri', 'src', 'voice_realtime.rs'),
  ];
  const latestSrcMs = watchFiles.reduce((max, f) => {
    try {
      return Math.max(max, fs.statSync(f).mtimeMs);
    } catch {
      return max;
    }
  }, 0);
  const candidates = fs
    .readdirSync(depsDir)
    .filter((f) => /^kite_code-[a-f0-9]+\.exe$/i.test(f))
    .map((f) => {
      const fullPath = path.join(depsDir, f);
      return { fullPath, mtimeMs: fs.statSync(fullPath).mtimeMs };
    })
    .filter((item) => item.mtimeMs >= latestSrcMs)
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  return candidates[0]?.fullPath || null;
}

function invokeRustCanaryProbe(testName, markerPrefix) {
  const env = {
    ...process.env,
    KITE_AUDIO_TEST_MODE: 'virtual',
    KITE_DISABLE_AUDIO_DUCKING: '1',
    KITE_VIRTUAL_MIC: '1',
  };
  let output = '';
  let exitErr = null;
  const cachedExe = findCachedTestBinary();
  const cmd = cachedExe || 'cargo';
  const args = cachedExe
    ? [testName, '--ignored', '--nocapture']
    : [
        'test',
        '--manifest-path',
        'src-tauri/Cargo.toml',
        '--bin',
        'kite-code',
        testName,
        '--',
        '--ignored',
        '--nocapture',
      ];
  try {
    output = execFileSync(cmd, args, {
      env,
      encoding: 'utf8',
      timeout: 120_000,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
  } catch (err) {
    exitErr = err;
    output = `${err?.stdout || ''}\n${err?.stderr || ''}`;
  }

  const markerLine = output
    .split(/\r?\n/)
    .find((line) => line.startsWith(markerPrefix));

  return { markerLine, exitErr };
}

function runRustVaultCanary() {
  const { markerLine, exitErr } = invokeRustCanaryProbe(
    'argos_live_canary_vault_probe',
    'ARGOS_CANARY_JSON:'
  );

  if (markerLine) {
    const parsed = JSON.parse(markerLine.slice('ARGOS_CANARY_JSON:'.length));
    return { report: parsed, failed: Boolean(exitErr) || !parsed.elevenlabs?.ok };
  }

  return {
    report: {
      source: 'rust-vault',
      silentAudioMode: true,
      elevenlabs: {
        ok: false,
        error: exitErr?.message || 'Vault canary did not emit result marker',
      },
      planner: { ok: false },
    },
    failed: true,
  };
}

function runRustRealtimeVaultCanary() {
  const { markerLine, exitErr } = invokeRustCanaryProbe(
    'elevenlabs_realtime_live_canary_probe',
    'ARGOS_REALTIME_CANARY_JSON:'
  );

  if (markerLine) {
    const parsed = JSON.parse(markerLine.slice('ARGOS_REALTIME_CANARY_JSON:'.length));
    return {
      report: {
        source: 'rust-vault',
        ...parsed,
      },
      failed: Boolean(exitErr) || !parsed.ok,
    };
  }

  return {
    report: {
      source: 'rust-vault',
      ok: false,
      model: 'eleven_realtime_v1_mini',
      error: exitErr?.message || 'Realtime vault canary did not emit result marker',
    },
    failed: true,
  };
}

export async function runArgosCanary(options = {}) {
  const dotEnv = loadDotEnvIfPresent();
  const mockUrl = getArgValue('--mock-url');
  const includeRealtime =
    options.realtime !== undefined
      ? Boolean(options.realtime)
      : process.argv.includes('--realtime');
  const apiKey =
    getArgValue('--elevenlabs-key') ||
    process.env.ELEVENLABS_API_KEY ||
    dotEnv.ELEVENLABS_API_KEY ||
    '';
  const model =
    getArgValue('--model') ||
    process.env.ELEVENLABS_MODEL ||
    dotEnv.ELEVENLABS_MODEL ||
    'eleven_flash_v2_5';
  const voiceId =
    getArgValue('--voice-id') ||
    process.env.ELEVENLABS_VOICE_ID ||
    dotEnv.ELEVENLABS_VOICE_ID ||
    '21m00Tcm4TlvDq8ikWAM';

  let result;
  if (mockUrl || apiKey.trim()) {
    const report = await runDirectNodeCanary({
      apiKey: apiKey.trim() || 'xi-mock-canary',
      baseUrl: mockUrl || 'https://api.elevenlabs.io',
      voiceId,
      model,
    });
    const failed = !report.elevenlabs.ok;
    result = { report, failed };
  } else {
    result = runRustVaultCanary();
  }

  if (includeRealtime && !mockUrl) {
    const realtimeResult = runRustRealtimeVaultCanary();
    result.report.elevenlabsRealtime = realtimeResult.report;
    result.failed = result.failed || realtimeResult.failed;
  }

  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const asJson = process.argv.includes('--json');
  const { report, failed } = await runArgosCanary();
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const el = report.elevenlabs || {};
    const pl = report.planner || {};
    const stt = report.stt || {};
    console.log(
      `[argos-canary] ElevenLabs (${report.source}): ${el.ok ? 'PASS' : 'FAIL'} | status=${el.status ?? 'n/a'} model=${el.usedModel || el.model || el.requestedModel || 'n/a'} bytes=${el.byteLength ?? 0} latency=${el.latencyMs ?? 0}ms${el.error || el.errorBody ? ` error=${el.error || el.errorBody}` : ''}`
    );
    console.log(
      `[argos-canary] Planner CLI (${pl.provider || 'unknown'}): ${pl.ok ? 'PASS' : 'FAIL'}${pl.cliVersion ? ` (${pl.cliVersion})` : ''}${pl.validJsonActions !== undefined ? ` validJsonActions=${pl.validJsonActions} prewarmed=${pl.prewarmed} latency=${pl.latencyMs ?? 0}ms` : ''}${pl.error ? ` error=${pl.error}` : ''}`
    );
    if (report.stt) {
      console.log(
        `[argos-canary] STT Handshake (${stt.provider || 'none'}): ${stt.ok ? (stt.skipped ? 'SKIP (no key)' : 'PASS') : 'FAIL'}${stt.latencyMs !== undefined ? ` latency=${stt.latencyMs}ms` : ''}${stt.error ? ` error=${stt.error}` : ''}`
      );
    }
    if (report.elevenlabsRealtime) {
      const rt = report.elevenlabsRealtime;
      const rtModel = rt.model || 'n/a';
      const rtConnect = rt.connectMs ?? rt.connectLatencyMs ?? 'n/a';
      const rtSession = rt.sessionUpdatedMs ?? rt.sessionUpdateMs ?? 'n/a';
      const rtFirstAudio = rt.firstAudioMs ?? rt.firstAudioLatencyMs ?? 'n/a';
      const rtChunks = rt.audioChunks ?? rt.chunks ?? 0;
      console.log(
        `[argos-canary] ElevenLabs Realtime (${rt.source || 'rust-vault'}): ${rt.ok ? 'PASS' : 'FAIL'} | model=${rtModel} connect=${rtConnect}ms sessionUpdated=${rtSession}ms firstAudio=${rtFirstAudio}ms chunks=${rtChunks}${rt.error ? ` error=${rt.error}` : ''}`
      );
    }
  }
  if (failed) {
    process.exitCode = 1;
  }
}
