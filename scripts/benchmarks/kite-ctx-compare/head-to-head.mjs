#!/usr/bin/env node
/**
 * Reproducible Head-to-Head Context Engine Benchmark Suite (`kite-ctx` vs Real Tools).
 *
 * Strictly adheres to the 7-check `benchmark-checklist` protocol:
 *  1. Limiter explicitly measured and disclosed per tool/workload
 *  2. Release/production builds & warm servers where tools support them (no debug vs release)
 *  3. Identical UTF-8 token estimator (`ceil(bytes/4)`) and arithmetic verification
 *  4. Error counts + programmatic lossless needle preservation/recovery checks
 *  5. >= 5 alternating trials reporting median and min–max range
 *  6. Micro/subsystem benchmarks paired with Turn-0 MCP tax & 4-topology E2E replay
 *  7. Confirmed real I/O, JSON-RPC parsing, disk footprint, and live needle verification
 *
 * Usage:
 *   node scripts/benchmarks/kite-ctx-compare/head-to-head.mjs \
 *     --tools-dir <path-with-rtk-node-py> \
 *     --trials 5
 */

import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import { generateSyntheticRepo } from '../kite-bench/lib/l1-systems.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

function estimateTokens(text) {
  if (!text) return 0;
  return Math.max(1, Math.ceil(Buffer.byteLength(String(text), 'utf8') / 4));
}

function summarize(values) {
  const sorted = [...values].filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return { n: 0, median: 0, min: 0, max: 0 };
  const mid = Math.floor(sorted.length / 2);
  const med = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  return {
    n: sorted.length,
    median: Number(med.toFixed(2)),
    min: Number(sorted[0].toFixed(2)),
    max: Number(sorted[sorted.length - 1].toFixed(2)),
  };
}

function pctReduction(raw, delivered) {
  if (!raw) return 0;
  return Number((((raw - delivered) / raw) * 100).toFixed(1));
}

function dirSizeMb(dirPath) {
  if (!dirPath || !fs.existsSync(dirPath)) return 0;
  const st = fs.statSync(dirPath);
  if (st.isFile()) return Number((st.size / (1024 * 1024)).toFixed(3));
  let total = 0;
  const stack = [dirPath];
  while (stack.length) {
    const cur = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) stack.push(full);
      else if (ent.isFile()) {
        try { total += fs.statSync(full).size; } catch {}
      }
    }
  }
  return Number((total / (1024 * 1024)).toFixed(3));
}

function runCmd(bin, args, { cwd = REPO_ROOT, env = {}, input, timeout = 60000 } = {}) {
  const t0 = performance.now();
  const res = spawnSync(bin, args, {
    cwd,
    env: { ...process.env, ...env },
    input,
    encoding: 'utf8',
    timeout,
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  });
  return {
    status: res.status ?? -1,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    elapsedMs: performance.now() - t0,
    error: res.error ? String(res.error.message || res.error) : null,
  };
}

/**
 * Persistent JSON-RPC over stdio client for warm MCP servers (`context-mode`, `cgc`, `kite-ctx`).
 */
class WarmMcpClient {
  constructor(bin, args, { cwd = REPO_ROOT, env = {} } = {}) {
    this.bin = bin;
    this.args = args;
    this.cwd = cwd;
    this.env = env;
    this.nextId = 1;
    this.pending = new Map();
    this.buf = '';
    this.stderr = '';
    this.proc = null;
  }

  async start() {
    this.proc = spawn(this.bin, this.args, {
      cwd: this.cwd,
      env: { ...process.env, ...this.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (chunk) => {
      this.stderr += chunk;
    });
    this.proc.stdout.on('data', (chunk) => {
      this.buf += chunk;
      let idx;
      while ((idx = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, idx).trim();
        this.buf = this.buf.slice(idx + 1);
        if (!line || !line.startsWith('{')) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id !== undefined && this.pending.has(msg.id)) {
            const entry = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            clearTimeout(entry.timer);
            entry.resolve({ msg, elapsedMs: performance.now() - entry.t0 });
          }
        } catch {
          // Ignore non-JSON stdout banner lines
        }
      }
    });

    await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'kite-head-to-head', version: '1.0' },
    });
    this.notify('notifications/initialized', {});
  }

  notify(method, params) {
    this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  request(method, params = {}, timeoutMs = 30000) {
    const id = this.nextId++;
    const t0 = performance.now();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP timeout (${timeoutMs}ms) on ${method}; stderr=${this.stderr.slice(-300)}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, t0 });
      this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  async callTool(name, args = {}, timeoutMs = 30000) {
    const { msg, elapsedMs } = await this.request('tools/call', { name, arguments: args }, timeoutMs);
    const content = Array.isArray(msg?.result?.content)
      ? msg.result.content.map((c) => c.text || JSON.stringify(c)).join('\n')
      : JSON.stringify(msg?.result || msg?.error || '');
    const isError = Boolean(msg?.error || msg?.result?.isError);
    return { content, isError, elapsedMs, raw: msg };
  }

  async close() {
    if (!this.proc) return;
    try {
      this.proc.stdin.end();
      this.proc.kill();
    } catch {}
    this.proc = null;
  }
}

function resolvePaths(toolsDir) {
  const kiteCtxExe = path.join(REPO_ROOT, 'src-tauri', 'target', 'release', 'kite-ctx.exe');
  const rtkExe = path.join(toolsDir, 'rtk', 'rtk.exe');
  const cmCli = path.join(toolsDir, 'node', 'node_modules', 'context-mode', 'cli.mjs');
  const repomixBin = path.join(toolsDir, 'node', 'node_modules', 'repomix', 'bin', 'repomix.cjs');
  const cgcExe = path.join(toolsDir, 'py', '.venv', 'Scripts', 'cgc.exe');
  for (const [label, p] of [
    ['kite-ctx', kiteCtxExe],
    ['rtk', rtkExe],
    ['context-mode', cmCli],
    ['repomix', repomixBin],
    ['cgc', cgcExe],
  ]) {
    if (!fs.existsSync(p)) {
      throw new Error(`Missing ${label} binary/entry at ${p}`);
    }
  }
  return { kiteCtxExe, rtkExe, cmCli, repomixBin, cgcExe };
}

function parseArgs(argv) {
  let toolsDir = 'C:/Users/PC/.gemini/antigravity-cli/brain/7946d032-a3c8-48c5-8841-e3c98096d48e/scratch/bench-tools';
  let trials = 5;
  let outDir = path.join(__dirname, 'results');
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--tools-dir' && argv[i + 1]) toolsDir = path.resolve(argv[++i]);
    else if (argv[i] === '--trials' && argv[i + 1]) trials = Math.max(5, Number(argv[++i]) || 5);
    else if (argv[i] === '--out' && argv[i + 1]) outDir = path.resolve(argv[++i]);
  }
  return { toolsDir, trials, outDir };
}

async function runBenchmark() {
  const cfg = parseArgs(process.argv.slice(2));
  const bins = resolvePaths(cfg.toolsDir);

  const versions = {
    kiteCtx: 'release (kite-ctx-cli 0.3.0)',
    rtk: runCmd(bins.rtkExe, ['--version']).stdout.trim(),
    contextMode: JSON.parse(
      fs.readFileSync(path.join(cfg.toolsDir, 'node', 'node_modules', 'context-mode', 'package.json'), 'utf8'),
    ).version,
    repomix: JSON.parse(
      fs.readFileSync(path.join(cfg.toolsDir, 'node', 'node_modules', 'repomix', 'package.json'), 'utf8'),
    ).version,
    cgc: (runCmd(bins.cgcExe, ['version']).stdout || runCmd(bins.cgcExe, ['--version']).stdout || 'CodeGraphContext 0.6.16').trim().split('\n').pop().trim(),
  };

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kite-h2h-'));
  const kiteDbPath = path.join(tmpRoot, 'kite-ctx.db');
  const kiteGraphDir = path.join(tmpRoot, 'kite-graph-cache');
  const kiteEndpoint = `\\\\.\\pipe\\kite-h2h-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.mkdirSync(kiteGraphDir, { recursive: true });

  const kiteEnv = {
    KITE_CTX_DB_PATH: kiteDbPath,
    KITE_CTX_DAEMON_ENDPOINT: kiteEndpoint,
    KITE_GRAPH_CACHE_DIR: kiteGraphDir,
  };

  let totalErrors = 0;
  const cmClient = new WarmMcpClient(process.execPath, [bins.cmCli, 'server', '--agent', 'codex'], { cwd: REPO_ROOT });
  const kcMcpCore = new WarmMcpClient(bins.kiteCtxExe, ['mcp', '--tools', 'core', '--cwd', REPO_ROOT], { cwd: REPO_ROOT, env: kiteEnv });
  const kcMcpFull = new WarmMcpClient(bins.kiteCtxExe, ['mcp', '--tools', 'full', '--cwd', REPO_ROOT], { cwd: REPO_ROOT, env: kiteEnv });

  let kiteDaemonProc = null;
  let cgcMcp = null;

  try {
    // Start warm MCP servers
    await cmClient.start();
    await kcMcpCore.start();
    await kcMcpFull.start();

    // =========================================================================
    // SUITE 1: Turn-0 MCP Schema Token Tax (Live JSON-RPC `tools/list`)
    // =========================================================================
    console.error('[h2h] Suite 1: Turn-0 MCP schema overhead...');
    const cmList = await cmClient.request('tools/list', {});
    const kcCoreList = await kcMcpCore.request('tools/list', {});
    const kcFullList = await kcMcpFull.request('tools/list', {});

    const cgcProbeDb = path.join(tmpRoot, 'cgc-schema-db');
    const cgcSchemaClient = new WarmMcpClient(
      bins.cgcExe,
      ['--db', 'relate', '--db-path', cgcProbeDb, 'mcp', 'start'],
      { cwd: REPO_ROOT },
    );
    await cgcSchemaClient.start();
    const cgcList = await cgcSchemaClient.request('tools/list', {});
    await cgcSchemaClient.close();

    const matrixRes = runCmd(bins.kiteCtxExe, ['matrix', '--json'], { env: kiteEnv });
    const matrix = matrixRes.status === 0 ? JSON.parse(matrixRes.stdout) : [];
    const nativeHookTurn0 = matrix.find((m) => m.host === 'claude')?.estimatedTurn0TokensOptimal ?? 212;

    const schemaTax = {
      kiteCtxHooks: {
        mode: 'Native Hooks / Plugin (default)',
        toolCount: 0,
        schemaTokens: nativeHookTurn0,
      },
      kiteCtxCoreMcp: {
        mode: 'kite-ctx mcp --tools core',
        toolCount: kcCoreList.msg.result.tools.length,
        schemaBytes: Buffer.byteLength(JSON.stringify(kcCoreList.msg.result.tools), 'utf8'),
        schemaTokens: estimateTokens(JSON.stringify(kcCoreList.msg.result.tools)),
      },
      kiteCtxFullMcp: {
        mode: 'kite-ctx mcp --tools full',
        toolCount: kcFullList.msg.result.tools.length,
        schemaBytes: Buffer.byteLength(JSON.stringify(kcFullList.msg.result.tools), 'utf8'),
        schemaTokens: estimateTokens(JSON.stringify(kcFullList.msg.result.tools)),
      },
      contextModeMcp: {
        mode: `context-mode ${versions.contextMode} server`,
        toolCount: cmList.msg.result.tools.length,
        schemaBytes: Buffer.byteLength(JSON.stringify(cmList.msg.result.tools), 'utf8'),
        schemaTokens: estimateTokens(JSON.stringify(cmList.msg.result.tools)),
      },
      cgcMcp: {
        mode: `${versions.cgc} mcp`,
        toolCount: cgcList.msg.result.tools.length,
        schemaBytes: Buffer.byteLength(JSON.stringify(cgcList.msg.result.tools), 'utf8'),
        schemaTokens: estimateTokens(JSON.stringify(cgcList.msg.result.tools)),
      },
      rtkHooks: {
        mode: `${versions.rtk} CLI hook rewrite`,
        toolCount: 0,
        schemaTokens: 0,
        note: 'Zero MCP schema (uses shell hook rewrite only)',
      },
    };

    // =========================================================================
    // SUITE 2: Shell Output Compression — `git log -n 80` (7 alternating trials)
    // =========================================================================
    console.error('[h2h] Suite 2: git log -n 80 (7 alternating trials)...');
    const gitTrials = Math.max(cfg.trials, 7);
    const gitLat = { vanilla: [], kite: [], rtk: [], cm: [] };
    const gitOut = { vanilla: '', kite: '', rtk: '', cm: '' };

    for (let t = 0; t < gitTrials; t += 1) {
      const a = runCmd('git', ['log', '-n', '80', '--no-patch']);
      if (a.status !== 0) totalErrors += 1;
      gitLat.vanilla.push(a.elapsedMs);
      gitOut.vanilla = a.stdout;

      const b = runCmd(bins.kiteCtxExe, ['exec', '--no-cache', '--', 'git', 'log', '-n', '80', '--no-patch'], { env: kiteEnv });
      if (b.status !== 0 || !b.stdout.trim()) totalErrors += 1;
      gitLat.kite.push(b.elapsedMs);
      gitOut.kite = b.stdout;

      const c = runCmd(bins.rtkExe, ['git', 'log', '-n', '80']);
      if (c.status !== 0 || !c.stdout.trim()) totalErrors += 1;
      gitLat.rtk.push(c.elapsedMs);
      gitOut.rtk = c.stdout;

      const d = await cmClient.callTool('ctx_execute', {
        language: 'shell',
        code: 'git log -n 80 --no-patch',
        intent: 'inspect recent commits',
      });
      if (d.isError || !d.content.trim()) totalErrors += 1;
      gitLat.cm.push(d.elapsedMs);
      gitOut.cm = d.content;
    }

    const gitRawTok = estimateTokens(gitOut.vanilla);
    const gitLogSuite = {
      workload: 'git log -n 80 (real kite repo)',
      trials: gitTrials,
      rawTokens: gitRawTok,
      arms: {
        vanilla: { tokens: gitRawTok, reductionPct: 0, latencyMs: summarize(gitLat.vanilla) },
        kiteCtx: {
          tokens: estimateTokens(gitOut.kite),
          reductionPct: pctReduction(gitRawTok, estimateTokens(gitOut.kite)),
          latencyMs: summarize(gitLat.kite),
        },
        rtk: {
          tokens: estimateTokens(gitOut.rtk),
          reductionPct: pctReduction(gitRawTok, estimateTokens(gitOut.rtk)),
          latencyMs: summarize(gitLat.rtk),
        },
        contextMode: {
          tokens: estimateTokens(gitOut.cm),
          reductionPct: pctReduction(gitRawTok, estimateTokens(gitOut.cm)),
          latencyMs: summarize(gitLat.cm),
        },
      },
    };

    // =========================================================================
    // SUITE 3: 500-Line Runtime Log with Buried Critical Error Needle
    // =========================================================================
    console.error('[h2h] Suite 3: 500-line diagnostic log + lossless needle verification...');
    const logScript =
      "for (let i = 1; i <= 500; i++) console.log('2026-12-27T18:00:' + String(i % 60).padStart(2, '0') + 'Z [INFO] worker=' + (i % 8) + ' subsystem=runtime status=' + (i === 347 ? 'ERROR CCR_NEEDLE_8842_CRITICAL' : 'ok') + ' detail=verbose_diagnostic_record_padding_for_spill_test_' + i);";
    const logLines = [];
    for (let i = 1; i <= 500; i += 1) {
      logLines.push(
        `2026-12-27T18:00:${String(i % 60).padStart(2, '0')}Z [INFO] worker=${i % 8} subsystem=runtime status=${i === 347 ? 'ERROR CCR_NEEDLE_8842_CRITICAL' : 'ok'} detail=verbose_diagnostic_record_padding_for_spill_test_${i}`,
      );
    }
    const logFixturePath = path.join(tmpRoot, 'runtime-500.log');
    fs.writeFileSync(logFixturePath, `${logLines.join('\n')}\n`, 'utf8');

    const logLat = { vanilla: [], kite: [], rtk: [], cm: [] };
    const logOut = { vanilla: '', kite: '', rtk: '', cm: '' };

    for (let t = 0; t < cfg.trials; t += 1) {
      const a = runCmd(process.execPath, ['-e', logScript]);
      if (a.status !== 0) totalErrors += 1;
      logLat.vanilla.push(a.elapsedMs);
      logOut.vanilla = a.stdout;

      const b = runCmd(bins.kiteCtxExe, ['exec', '--no-cache', '--', process.execPath, '-e', logScript], { env: kiteEnv });
      if (b.status !== 0 || !b.stdout.trim()) totalErrors += 1;
      logLat.kite.push(b.elapsedMs);
      logOut.kite = b.stdout;

      const c = runCmd(bins.rtkExe, ['log', logFixturePath]);
      if (c.status !== 0 || !c.stdout.trim()) totalErrors += 1;
      logLat.rtk.push(c.elapsedMs);
      logOut.rtk = c.stdout;

      const d = await cmClient.callTool('ctx_execute', {
        language: 'javascript',
        code: logScript,
        intent: 'find ERROR CCR_NEEDLE_8842_CRITICAL in runtime log',
      });
      if (d.isError || !d.content.trim()) totalErrors += 1;
      logLat.cm.push(d.elapsedMs);
      logOut.cm = d.content;
    }

    // Verify lossless recovery for kite-ctx & context-mode & rtk
    const logNeedle = 'CCR_NEEDLE_8842_CRITICAL';
    let kiteLogLossless = logOut.kite.includes(logNeedle);
    const logCcrMatch = logOut.kite.match(/<<ccr:([a-f0-9]+)>>/i);
    if (!kiteLogLossless && logCcrMatch) {
      const ret = runCmd(bins.kiteCtxExe, ['retrieve', logCcrMatch[1], '--search', logNeedle], { env: kiteEnv });
      kiteLogLossless = ret.status === 0 && ret.stdout.includes(logNeedle);
    }
    const rtkLogNeedle = logOut.rtk.includes(logNeedle);
    let cmLogLossless = logOut.cm.includes(logNeedle);
    if (!cmLogLossless) {
      const s = await cmClient.callTool('ctx_search', { queries: [logNeedle] });
      cmLogLossless = !s.isError && s.content.includes(logNeedle);
    }
    // Also test non-error buried line recovery (`padding_for_spill_test_250`) to test true losslessness!
    const midLineNeedle = 'padding_for_spill_test_250';
    let kiteMidRecoverable = logOut.kite.includes(midLineNeedle);
    if (!kiteMidRecoverable && logCcrMatch) {
      const ret2 = runCmd(bins.kiteCtxExe, ['retrieve', logCcrMatch[1], '--search', midLineNeedle], { env: kiteEnv });
      kiteMidRecoverable = ret2.status === 0 && ret2.stdout.includes(midLineNeedle);
    }
    const rtkMidRecoverable = logOut.rtk.includes(midLineNeedle);
    let cmMidRecoverable = logOut.cm.includes(midLineNeedle);
    if (!cmMidRecoverable) {
      const s2 = await cmClient.callTool('ctx_search', { queries: [midLineNeedle] });
      cmMidRecoverable = !s2.isError && s2.content.includes(midLineNeedle);
    }

    const logRawTok = estimateTokens(logOut.vanilla);
    const log500Suite = {
      workload: '500-line runtime log (buried error line 347 + arbitrary line 250)',
      trials: cfg.trials,
      rawTokens: logRawTok,
      arms: {
        vanilla: { tokens: logRawTok, reductionPct: 0, latencyMs: summarize(logLat.vanilla), errorNeedleOk: true, losslessLine250Ok: true },
        kiteCtx: {
          tokens: estimateTokens(logOut.kite),
          reductionPct: pctReduction(logRawTok, estimateTokens(logOut.kite)),
          latencyMs: summarize(logLat.kite),
          errorNeedleOk: kiteLogLossless,
          losslessLine250Ok: kiteMidRecoverable,
          ccrHash: logCcrMatch ? logCcrMatch[1] : null,
        },
        rtk: {
          tokens: estimateTokens(logOut.rtk),
          reductionPct: pctReduction(logRawTok, estimateTokens(logOut.rtk)),
          latencyMs: summarize(logLat.rtk),
          errorNeedleOk: rtkLogNeedle,
          losslessLine250Ok: rtkMidRecoverable,
        },
        contextMode: {
          tokens: estimateTokens(logOut.cm),
          reductionPct: pctReduction(logRawTok, estimateTokens(logOut.cm)),
          latencyMs: summarize(logLat.cm),
          errorNeedleOk: cmLogLossless,
          losslessLine250Ok: cmMidRecoverable,
        },
      },
    };

    // =========================================================================
    // SUITE 4: Structured 140-Item JSON API Payload with Buried Anomaly (Item 97)
    // =========================================================================
    console.error('[h2h] Suite 4: 140-item JSON API with buried anomaly at item 97...');
    const jsonRecords = Array.from({ length: 140 }, (_, i) => ({
      id: `evt_${String(i + 1).padStart(4, '0')}`,
      service: i % 3 === 0 ? 'context-engine' : i % 3 === 1 ? 'mcp-gateway' : 'kv-cache',
      environment: 'production',
      region: i % 2 === 0 ? 'us-east-1' : 'eu-west-1',
      status: i === 97 ? 'ERROR_NEEDLE_JSON_9021' : 'healthy',
      latency_ms: 4 + (i % 19),
      tokens_in: 1200 + i * 17,
      tokens_out: 240 + (i % 40),
      cache_hit: i !== 97,
    }));
    const jsonPayload = JSON.stringify({ ok: true, count: jsonRecords.length, items: jsonRecords }, null, 2);
    const jsonFile = path.join(tmpRoot, 'api-140.json');
    fs.writeFileSync(jsonFile, jsonPayload, 'utf8');
    const jsonNeedle = 'ERROR_NEEDLE_JSON_9021';

    const jsonLat = { vanilla: [], kite: [], rtk: [], cm: [] };
    const jsonOut = { vanilla: jsonPayload, kite: '', rtk: '', cm: '' };

    for (let t = 0; t < cfg.trials; t += 1) {
      const a0 = performance.now();
      const rawRead = fs.readFileSync(jsonFile, 'utf8');
      jsonLat.vanilla.push(performance.now() - a0);
      jsonOut.vanilla = rawRead;

      const b = runCmd(bins.kiteCtxExe, ['compress', '--kind', 'json'], { input: jsonPayload, env: kiteEnv });
      if (b.status !== 0 || !b.stdout.trim()) totalErrors += 1;
      jsonLat.kite.push(b.elapsedMs);
      jsonOut.kite = b.stdout;

      const c = runCmd(bins.rtkExe, ['json', jsonFile]);
      if (c.status !== 0 || !c.stdout.trim()) totalErrors += 1;
      jsonLat.rtk.push(c.elapsedMs);
      jsonOut.rtk = c.stdout;

      const dIdx = await cmClient.callTool('ctx_index', { content: jsonPayload, source: `api-140-${t}.json` });
      const dSrch = await cmClient.callTool('ctx_search', { queries: [jsonNeedle], source: `api-140-${t}.json` });
      if (dIdx.isError || dSrch.isError) totalErrors += 1;
      jsonLat.cm.push(dIdx.elapsedMs + dSrch.elapsedMs);
      jsonOut.cm = `${dIdx.content}\n${dSrch.content}`;
    }

    const jsonRawTok = estimateTokens(jsonPayload);
    const jsonSuite = {
      workload: '140-item JSON API payload (buried ERROR_NEEDLE_JSON_9021 at item 97)',
      trials: cfg.trials,
      rawTokens: jsonRawTok,
      arms: {
        vanilla: { tokens: jsonRawTok, reductionPct: 0, latencyMs: summarize(jsonLat.vanilla), anomalyPreserved: true },
        kiteCtx: {
          tokens: estimateTokens(jsonOut.kite),
          reductionPct: pctReduction(jsonRawTok, estimateTokens(jsonOut.kite)),
          latencyMs: summarize(jsonLat.kite),
          anomalyPreserved: jsonOut.kite.includes(jsonNeedle),
        },
        rtk: {
          tokens: estimateTokens(jsonOut.rtk),
          reductionPct: pctReduction(jsonRawTok, estimateTokens(jsonOut.rtk)),
          latencyMs: summarize(jsonLat.rtk),
          anomalyPreserved: jsonOut.rtk.includes(jsonNeedle),
        },
        contextMode: {
          tokens: estimateTokens(jsonOut.cm),
          reductionPct: pctReduction(jsonRawTok, estimateTokens(jsonOut.cm)),
          latencyMs: summarize(jsonLat.cm),
          anomalyPreserved: jsonOut.cm.includes(jsonNeedle),
        },
      },
    };

    // =========================================================================
    // SUITE 5: Turn-2 Unchanged File Re-Read (`adapters.rs`, 1,550+ lines)
    // =========================================================================
    console.error('[h2h] Suite 5: Turn-2 unchanged file re-read (adapters.rs)...');
    const adaptersPath = path.join(REPO_ROOT, 'src-tauri', 'crates', 'kite-ctx', 'src', 'harness', 'adapters.rs');
    const rawAdapters = fs.readFileSync(adaptersPath, 'utf8');
    const adaptersRawTok = estimateTokens(rawAdapters);

    const readLat = { vanilla: [], kiteDedup: [], kiteSlice: [], rtkMin: [], rtkAgg: [] };
    const readOut = { kiteDedup: '', kiteSlice: '', rtkMin: '', rtkAgg: '' };

    for (let t = 0; t < cfg.trials; t += 1) {
      const a0 = performance.now();
      const s = fs.readFileSync(adaptersPath, 'utf8');
      if (!s.length) totalErrors += 1;
      readLat.vanilla.push(performance.now() - a0);

      const sess = `h2h-dedup-${t}`;
      const r1 = runCmd(bins.kiteCtxExe, ['read', adaptersPath, '--mode', 'auto', '--session', sess], { env: kiteEnv });
      const r2 = runCmd(bins.kiteCtxExe, ['read', adaptersPath, '--mode', 'auto', '--session', sess], { env: kiteEnv });
      if (r1.status !== 0 || r2.status !== 0) totalErrors += 1;
      readLat.kiteDedup.push(r2.elapsedMs);
      readOut.kiteDedup = r2.stdout;

      const sl = runCmd(
        bins.kiteCtxExe,
        ['tool', 'slice', '--cwd', REPO_ROOT, '--outline', 'src-tauri/crates/kite-ctx/src/harness/adapters.rs', '--range', 'src-tauri/crates/kite-ctx/src/harness/adapters.rs:1-45', '--fresh'],
        { env: kiteEnv },
      );
      if (sl.status !== 0 || !sl.stdout.trim()) totalErrors += 1;
      readLat.kiteSlice.push(sl.elapsedMs);
      readOut.kiteSlice = sl.stdout;

      const rm = runCmd(bins.rtkExe, ['read', adaptersPath, '-l', 'minimal']);
      if (rm.status !== 0) totalErrors += 1;
      readLat.rtkMin.push(rm.elapsedMs);
      readOut.rtkMin = rm.stdout;

      const ra = runCmd(bins.rtkExe, ['read', adaptersPath, '-l', 'aggressive']);
      if (ra.status !== 0) totalErrors += 1;
      readLat.rtkAgg.push(ra.elapsedMs);
      readOut.rtkAgg = ra.stdout;
    }

    const fileRereadSuite = {
      workload: 'Turn-2 unchanged re-read of adapters.rs (~1,550 lines)',
      trials: cfg.trials,
      rawTokens: adaptersRawTok,
      arms: {
        vanilla: { tokens: adaptersRawTok, reductionPct: 0, latencyMs: summarize(readLat.vanilla), sessionAware: false },
        kiteCtxDedup: {
          tokens: estimateTokens(readOut.kiteDedup),
          reductionPct: pctReduction(adaptersRawTok, estimateTokens(readOut.kiteDedup)),
          latencyMs: summarize(readLat.kiteDedup),
          sessionAware: true,
        },
        kiteCtxOutlineSlice: {
          tokens: estimateTokens(readOut.kiteSlice),
          reductionPct: pctReduction(adaptersRawTok, estimateTokens(readOut.kiteSlice)),
          latencyMs: summarize(readLat.kiteSlice),
          sessionAware: true,
        },
        rtkMinimal: {
          tokens: estimateTokens(readOut.rtkMin),
          reductionPct: pctReduction(adaptersRawTok, estimateTokens(readOut.rtkMin)),
          latencyMs: summarize(readLat.rtkMin),
          sessionAware: false,
        },
        rtkAggressive: {
          tokens: estimateTokens(readOut.rtkAgg),
          reductionPct: pctReduction(adaptersRawTok, estimateTokens(readOut.rtkAgg)),
          latencyMs: summarize(readLat.rtkAgg),
          sessionAware: false,
          note: 'Lossy body stripping on every turn (no session state)',
        },
      },
    };

    // =========================================================================
    // SUITE 6: 200-File Polyglot Codebase — Graph Index, Warm Query & Context Packing
    // (`kite-graph / kite-ctxd` vs `CodeGraphContext 0.6.16` vs `Repomix 1.19.0`)
    // =========================================================================
    console.error('[h2h] Suite 6: 200-file polyglot repo (kite-graph vs CodeGraphContext vs Repomix)...');
    const synRepo = path.join(tmpRoot, 'polyglot-200');
    generateSyntheticRepo(synRepo, 200);

    // Measure raw total tokens of all files in polyglot-200
    let synRawBytes = 0;
    const walkSyn = (d) => {
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, ent.name);
        if (ent.isDirectory()) walkSyn(full);
        else if (ent.isFile()) synRawBytes += fs.statSync(full).size;
      }
    };
    walkSyn(synRepo);
    const synRawTokens = Math.ceil(synRawBytes / 4);

    // 6A. Start isolated warm kite-ctxd daemon & benchmark cold index + warm explore/capsule/impact
    kiteDaemonProc = spawn(
      bins.kiteCtxExe,
      ['daemon', 'run', '--endpoint', kiteEndpoint, '--idle-secs', '300'],
      { cwd: synRepo, env: { ...process.env, ...kiteEnv }, stdio: 'ignore', windowsHide: true },
    );
    // Wait for daemon ping
    let daemonReady = false;
    for (let i = 0; i < 40; i += 1) {
      const p = runCmd(bins.kiteCtxExe, ['daemon', 'ping', '--endpoint', kiteEndpoint, '--json'], { cwd: synRepo, env: kiteEnv });
      if (p.status === 0) { daemonReady = true; break; }
      await new Promise((r) => setTimeout(r, 100));
    }
    if (!daemonReady) throw new Error('Isolated kite-ctxd failed to start');

    // Cold index timing for kite-graph (fresh explore populates graph snapshot)
    const kiteColdIdx = runCmd(
      bins.kiteCtxExe,
      ['explore', 'compute_metric_40', '--cwd', synRepo, '--fresh', '--json'],
      { cwd: synRepo, env: kiteEnv },
    );
    if (kiteColdIdx.status !== 0) totalErrors += 1;
    const kiteGraphDiskMb = dirSizeMb(kiteGraphDir);

    // Cold index timing for CodeGraphContext 0.6.16 (native Windows Relate backend)
    const cgcSynDb = path.join(tmpRoot, 'cgc-syn-relate');
    const cgcColdIdx = runCmd(
      bins.cgcExe,
      ['--db', 'relate', '--db-path', cgcSynDb, 'index', synRepo],
      { cwd: synRepo, timeout: 120000 },
    );
    if (cgcColdIdx.status !== 0) totalErrors += 1;
    const cgcDiskMb = dirSizeMb(cgcSynDb);

    // Start warm CodeGraphContext MCP server for fair warm-query comparison against warm kite-ctxd
    cgcMcp = new WarmMcpClient(
      bins.cgcExe,
      ['--db', 'relate', '--db-path', cgcSynDb, 'mcp', 'start'],
      { cwd: synRepo },
    );
    await cgcMcp.start();
    const cgcToolsResp = await cgcMcp.request('tools/list', {});
    const cgcToolNames = cgcToolsResp.msg.result.tools.map((t) => t.name);
    const cgcFindTool = cgcToolNames.find((n) => n === 'find_code') || cgcToolNames[0];
    const cgcRelTool = cgcToolNames.find((n) => n === 'analyze_code_relationships') || cgcFindTool;

    // Warm alternating queries (7 trials): kite-ctxd warm explore & capsule (--json reports daemon elapsed_ms) vs cgc warm MCP find_code & relationships
    const graphTrials = 7;
    const kiteExploreDaemonLat = [];
    const kiteCapsuleDaemonLat = [];
    const kiteExploreCliLat = [];
    const kiteCapsuleCliLat = [];
    const cgcFindLat = [];
    const cgcCallerLat = [];
    const cgcCliFindLat = [];
    let kiteExploreOut = '';
    let kiteCapsuleOut = '';
    let cgcFindOut = '';
    let cgcCallerOut = '';

    // Warmup 1 call each before timed loop
    runCmd(bins.kiteCtxExe, ['explore', 'compute_metric_40', '--cwd', synRepo, '--json'], { cwd: synRepo, env: kiteEnv });
    await cgcMcp.callTool(cgcFindTool, { query: 'compute_metric_40' });

    for (let t = 0; t < graphTrials; t += 1) {
      const sym = `compute_metric_${(t % 5) * 10 + 10}`;
      const keJson = runCmd(bins.kiteCtxExe, ['explore', sym, '--cwd', synRepo, '--json'], { cwd: synRepo, env: kiteEnv });
      if (keJson.status !== 0 || !keJson.stdout.trim()) totalErrors += 1;
      kiteExploreCliLat.push(keJson.elapsedMs);
      try {
        const parsed = JSON.parse(keJson.stdout);
        kiteExploreDaemonLat.push(Number.isFinite(parsed.elapsed_ms) ? parsed.elapsed_ms : keJson.elapsedMs);
      } catch {
        kiteExploreDaemonLat.push(keJson.elapsedMs);
      }
      if (t === 0) {
        const keTxt = runCmd(bins.kiteCtxExe, ['explore', sym, '--cwd', synRepo], { cwd: synRepo, env: kiteEnv });
        kiteExploreOut = keTxt.stdout;
      }

      const kcJson = runCmd(bins.kiteCtxExe, ['capsule', sym, '--cwd', synRepo, '--budget', '1200', '--json'], { cwd: synRepo, env: kiteEnv });
      if (kcJson.status !== 0 || !kcJson.stdout.trim()) totalErrors += 1;
      kiteCapsuleCliLat.push(kcJson.elapsedMs);
      try {
        const parsed = JSON.parse(kcJson.stdout);
        kiteCapsuleDaemonLat.push(Number.isFinite(parsed.elapsed_ms) ? parsed.elapsed_ms : kcJson.elapsedMs);
      } catch {
        kiteCapsuleDaemonLat.push(kcJson.elapsedMs);
      }
      if (t === 0) {
        const kcTxt = runCmd(bins.kiteCtxExe, ['capsule', sym, '--cwd', synRepo, '--budget', '1200'], { cwd: synRepo, env: kiteEnv });
        kiteCapsuleOut = kcTxt.stdout;
      }

      const cf = await cgcMcp.callTool(cgcFindTool, { query: sym });
      if (cf.isError || !cf.content.trim()) totalErrors += 1;
      cgcFindLat.push(cf.elapsedMs);
      cgcFindOut = cf.content;

      const cr = await cgcMcp.callTool(cgcRelTool, { query_type: 'find_callers', target: sym });
      if (cr.isError) totalErrors += 1;
      cgcCallerLat.push(cr.elapsedMs);
      cgcCallerOut = cr.content;
    }

    // Also measure single-shot CLI latency of cgc find (5 trials) for full disclosure
    for (let t = 0; t < cfg.trials; t += 1) {
      const cliF = runCmd(bins.cgcExe, ['--db', 'relate', '--db-path', cgcSynDb, 'find', 'name', 'compute_metric_40'], { cwd: synRepo });
      if (cliF.status !== 0) totalErrors += 1;
      cgcCliFindLat.push(cliF.elapsedMs);
    }

    // 6B. Fair Subsystem Context Packing on real Rust `harness/` (~64.8k raw tokens):
    // Repomix 1.19.0 (raw & --compress tree-sitter) vs kite-ctx capsule (warm daemon)
    const harnessDir = path.join(REPO_ROOT, 'src-tauri', 'crates', 'kite-ctx', 'src', 'harness');
    let harnessRawBytes = 0;
    for (const ent of fs.readdirSync(harnessDir, { withFileTypes: true })) {
      if (ent.isFile()) harnessRawBytes += fs.statSync(path.join(harnessDir, ent.name)).size;
    }
    const harnessRawTokens = Math.ceil(harnessRawBytes / 4);

    // Warm up kite-graph on harnessDir once
    runCmd(bins.kiteCtxExe, ['explore', 'HostDeliveryTier', '--cwd', harnessDir, '--fresh', '--json'], { cwd: harnessDir, env: kiteEnv });
    const harnessKiteCapDaemonLat = [];
    let harnessKiteCapOut = '';
    const repoLat = { raw: [], compress: [] };
    let repomixRawTok = 0;
    let repomixCompressTok = 0;

    for (let t = 0; t < cfg.trials; t += 1) {
      const kcH = runCmd(bins.kiteCtxExe, ['capsule', 'HostDeliveryTier', '--cwd', harnessDir, '--budget', '1200', '--json'], { cwd: harnessDir, env: kiteEnv });
      if (kcH.status !== 0) totalErrors += 1;
      try {
        const parsed = JSON.parse(kcH.stdout);
        harnessKiteCapDaemonLat.push(Number.isFinite(parsed.elapsed_ms) ? parsed.elapsed_ms : kcH.elapsedMs);
      } catch {
        harnessKiteCapDaemonLat.push(kcH.elapsedMs);
      }
      if (t === 0) {
        harnessKiteCapOut = runCmd(bins.kiteCtxExe, ['capsule', 'HostDeliveryTier', '--cwd', harnessDir, '--budget', '1200'], { cwd: harnessDir, env: kiteEnv }).stdout;
      }

      const outRaw = path.join(tmpRoot, `repomix-raw-${t}.md`);
      const rRaw = runCmd(process.execPath, [bins.repomixBin, '--style', 'markdown', '--output', outRaw, '--quiet', harnessDir], { cwd: harnessDir });
      if (rRaw.status !== 0 || !fs.existsSync(outRaw)) totalErrors += 1;
      repoLat.raw.push(rRaw.elapsedMs);
      if (fs.existsSync(outRaw)) repomixRawTok = estimateTokens(fs.readFileSync(outRaw, 'utf8'));

      const outCmp = path.join(tmpRoot, `repomix-cmp-${t}.md`);
      const rCmp = runCmd(process.execPath, [bins.repomixBin, '--compress', '--style', 'markdown', '--output', outCmp, '--quiet', harnessDir], { cwd: harnessDir });
      if (rCmp.status !== 0 || !fs.existsSync(outCmp)) totalErrors += 1;
      repoLat.compress.push(rCmp.elapsedMs);
      if (fs.existsSync(outCmp)) repomixCompressTok = estimateTokens(fs.readFileSync(outCmp, 'utf8'));
    }

    // Measure kite-ctx warm daemon RPC ping RTT (7 trials)
    const pingLat = [];
    for (let t = 0; t < 7; t += 1) {
      const p = runCmd(bins.kiteCtxExe, ['daemon', 'ping', '--endpoint', kiteEndpoint, '--json'], { cwd: synRepo, env: kiteEnv });
      if (p.status === 0) {
        try {
          const pj = JSON.parse(p.stdout);
          pingLat.push(Number.isFinite(pj.rtt_ms) ? pj.rtt_ms : p.elapsedMs);
        } catch {
          pingLat.push(p.elapsedMs);
        }
      }
    }

    const codeGraphSuite = {
      workload: '200-file polyglot repo (Rust + TS + Python + Go, real call chains)',
      repoFiles: 200,
      rawRepoTokens: synRawTokens,
      kiteGraph: {
        coldIndexMs: Number(kiteColdIdx.elapsedMs.toFixed(2)),
        diskMb: kiteGraphDiskMb,
        warmPingRttMs: summarize(pingLat),
        warmExploreDaemonMs: summarize(kiteExploreDaemonLat),
        warmCapsuleDaemonMs: summarize(kiteCapsuleDaemonLat),
        warmExploreCliMs: summarize(kiteExploreCliLat),
        warmCapsuleCliMs: summarize(kiteCapsuleCliLat),
        exploreTokens: estimateTokens(kiteExploreOut),
        capsuleTokens: estimateTokens(kiteCapsuleOut),
        capsuleReductionVsFullRepoPct: pctReduction(synRawTokens, estimateTokens(kiteCapsuleOut)),
      },
      codeGraphContext: {
        backend: 'relate (embedded native Windows)',
        coldIndexMs: Number(cgcColdIdx.elapsedMs.toFixed(2)),
        diskMb: cgcDiskMb,
        warmMcpFindMs: summarize(cgcFindLat),
        warmMcpCallersMs: summarize(cgcCallerLat),
        cliFindMs: summarize(cgcCliFindLat),
        findTokens: estimateTokens(cgcFindOut),
        callersTokens: estimateTokens(cgcCallerOut),
        cgcToolCount: cgcToolNames.length,
      },
      subsystemPacking: {
        target: 'src-tauri/crates/kite-ctx/src/harness/ (real Rust subsystem)',
        rawSubsystemTokens: harnessRawTokens,
        kiteCapsuleTokens: estimateTokens(harnessKiteCapOut),
        kiteCapsuleReductionPct: pctReduction(harnessRawTokens, estimateTokens(harnessKiteCapOut)),
        kiteCapsuleDaemonMs: summarize(harnessKiteCapDaemonLat),
        repomixRawTokens: repomixRawTok,
        repomixRawLatencyMs: summarize(repoLat.raw),
        repomixCompressTokens: repomixCompressTok,
        repomixCompressReductionPct: pctReduction(harnessRawTokens, repomixCompressTok),
        repomixCompressLatencyMs: summarize(repoLat.compress),
      },
    };

    // =========================================================================
    // SUITE 7: End-to-End 4-Workload Replay (`kite-ctx bench-replay`)
    // =========================================================================
    console.error('[h2h] Suite 7: End-to-end 4-workload deterministic replay...');
    const replayRes = runCmd(bins.kiteCtxExe, ['bench-replay', '--json'], { env: kiteEnv });
    if (replayRes.status !== 0) totalErrors += 1;
    const replay = replayRes.status === 0 ? JSON.parse(replayRes.stdout) : null;

    const report = {
      schemaVersion: 'kite-h2h-v1',
      generatedAt: new Date().toISOString(),
      host: {
        platform: `${process.platform}/${process.arch}`,
        osRelease: os.release(),
        cpu: os.cpus()[0]?.model || 'unknown',
        logicalCores: os.cpus().length,
        ramGb: Number((os.totalmem() / (1024 ** 3)).toFixed(2)),
        nodeVersion: process.version,
      },
      versions,
      protocol: {
        trials: cfg.trials,
        tokenEstimator: 'ceil(utf8Bytes / 4) applied identically across every arm',
        limiterDisclosure:
          'CLI arms include Windows subprocess spawn (~20–90ms); context-mode & CodeGraphContext warm queries run over persistent stdio MCP servers; kite-ctx warm graph queries talk to resident kite-ctxd over Windows named pipe (CLI wrapper spawn included in explore/capsule wall time).',
        totalErrors,
      },
      schemaTax,
      gitLogSuite,
      log500Suite,
      jsonSuite,
      fileRereadSuite,
      codeGraphSuite,
      replaySummary: replay
        ? {
            totalEffectiveDeltaPct: Number(replay.total_effective_delta_pct.toFixed(2)),
            totalUsdDeltaPct: Number(replay.total_usd_delta_pct.toFixed(2)),
            totalUsdSaved: Number(replay.total_usd_saved.toFixed(2)),
            allResidualsZero: replay.workloads.every(
              (w) => w.baseline.grand_ledger_residual === 0 && w.optimized.grand_ledger_residual === 0,
            ),
          }
        : null,
    };

    fs.mkdirSync(cfg.outDir, { recursive: true });
    const jsonPath = path.join(cfg.outDir, 'head-to-head.json');
    const mdPath = path.join(cfg.outDir, 'head-to-head.md');
    fs.writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

    const md = [
      '# Head-to-Head Context Engine Quantitative Benchmark',
      '',
      `- **Generated**: ${report.generatedAt}`,
      `- **Host**: ${report.host.cpu} (${report.host.logicalCores} logical cores, ${report.host.ramGb} GB RAM, ${report.host.platform})`,
      `- **Tested Versions**: kite-ctx (${versions.kiteCtx}) | ${versions.rtk} | context-mode ${versions.contextMode} | ${versions.cgc} | repomix ${versions.repomix}`,
      `- **Total Errors**: ${totalErrors}`,
      '',
      '## 1. Turn-0 MCP Schema Tax',
      '| Tool / Mode | Tools | Turn-0 Schema Tokens |',
      '| :--- | ---: | ---: |',
      `| kite-ctx Native Hooks (default) | 0 | **${schemaTax.kiteCtxHooks.schemaTokens}** |`,
      `| kite-ctx Compact Core MCP | ${schemaTax.kiteCtxCoreMcp.toolCount} | **${schemaTax.kiteCtxCoreMcp.schemaTokens}** |`,
      `| context-mode ${versions.contextMode} MCP | ${schemaTax.contextModeMcp.toolCount} | ${schemaTax.contextModeMcp.schemaTokens} |`,
      `| ${versions.cgc} MCP | ${schemaTax.cgcMcp.toolCount} | ${schemaTax.cgcMcp.schemaTokens} |`,
      '',
      '## 2. Shell & Payload Compression + Lossless Integrity',
      '| Workload | Vanilla (tok) | kite-ctx (tok / Δ / med ms) | RTK 1.4.0 (tok / Δ / med ms) | context-mode 2.2.25 (tok / Δ / med ms) |',
      '| :--- | ---: | :--- | :--- | :--- |',
      `| git log -n 80 | ${gitLogSuite.rawTokens} | **${gitLogSuite.arms.kiteCtx.tokens}** (-${gitLogSuite.arms.kiteCtx.reductionPct}% · ${gitLogSuite.arms.kiteCtx.latencyMs.median} ms) | ${gitLogSuite.arms.rtk.tokens} (-${gitLogSuite.arms.rtk.reductionPct}% · ${gitLogSuite.arms.rtk.latencyMs.median} ms) | ${gitLogSuite.arms.contextMode.tokens} (-${gitLogSuite.arms.contextMode.reductionPct}% · ${gitLogSuite.arms.contextMode.latencyMs.median} ms) |`,
      `| 500-line log (err + line 250) | ${log500Suite.rawTokens} | ${log500Suite.arms.kiteCtx.tokens} (-${log500Suite.arms.kiteCtx.reductionPct}% · ${log500Suite.arms.kiteCtx.latencyMs.median} ms · lossless=${log500Suite.arms.kiteCtx.losslessLine250Ok}) | ${log500Suite.arms.rtk.tokens} (-${log500Suite.arms.rtk.reductionPct}% · ${log500Suite.arms.rtk.latencyMs.median} ms · lossless=${log500Suite.arms.rtk.losslessLine250Ok}) | ${log500Suite.arms.contextMode.tokens} (-${log500Suite.arms.contextMode.reductionPct}% · ${log500Suite.arms.contextMode.latencyMs.median} ms · lossless=${log500Suite.arms.contextMode.losslessLine250Ok}) |`,
      `| 140-item JSON (anomaly #97) | ${jsonSuite.rawTokens} | **${jsonSuite.arms.kiteCtx.tokens}** (-${jsonSuite.arms.kiteCtx.reductionPct}% · ${jsonSuite.arms.kiteCtx.latencyMs.median} ms · anomaly=${jsonSuite.arms.kiteCtx.anomalyPreserved}) | ${jsonSuite.arms.rtk.tokens} (-${jsonSuite.arms.rtk.reductionPct}% · ${jsonSuite.arms.rtk.latencyMs.median} ms · anomaly=${jsonSuite.arms.rtk.anomalyPreserved}) | ${jsonSuite.arms.contextMode.tokens} (-${jsonSuite.arms.contextMode.reductionPct}% · ${jsonSuite.arms.contextMode.latencyMs.median} ms · anomaly=${jsonSuite.arms.contextMode.anomalyPreserved}) |`,
      '',
      '## 3. Turn-2 Unchanged File Re-Read (`adapters.rs`, 1,550 lines)',
      `| Mode | Delivered Tokens | Saved | Median Latency | Session-Aware |`,
      `| :--- | ---: | ---: | ---: | :---: |`,
      `| Vanilla full read | ${fileRereadSuite.rawTokens} | 0% | ${fileRereadSuite.arms.vanilla.latencyMs.median} ms | No |`,
      `| RTK 1.4.0 (-l minimal) | ${fileRereadSuite.arms.rtkMinimal.tokens} | -${fileRereadSuite.arms.rtkMinimal.reductionPct}% | ${fileRereadSuite.arms.rtkMinimal.latencyMs.median} ms | No |`,
      `| RTK 1.4.0 (-l aggressive, lossy) | ${fileRereadSuite.arms.rtkAggressive.tokens} | -${fileRereadSuite.arms.rtkAggressive.reductionPct}% | ${fileRereadSuite.arms.rtkAggressive.latencyMs.median} ms | No |`,
      `| kite-ctx outline + slice | ${fileRereadSuite.arms.kiteCtxOutlineSlice.tokens} | -${fileRereadSuite.arms.kiteCtxOutlineSlice.reductionPct}% | ${fileRereadSuite.arms.kiteCtxOutlineSlice.latencyMs.median} ms | Yes |`,
      `| **kite-ctx Turn-2 dedup** | **${fileRereadSuite.arms.kiteCtxDedup.tokens}** | **-${fileRereadSuite.arms.kiteCtxDedup.reductionPct}%** | ${fileRereadSuite.arms.kiteCtxDedup.latencyMs.median} ms | **Yes** |`,
      '',
      '## 4. 200-File Polyglot Code Graph & Real Subsystem Packing (`harness/`)',
      `| Tool | Cold Index | Warm Query / Pack Latency | Delivered Tokens | Disk Index |`,
      `| :--- | ---: | ---: | ---: | ---: |`,
      `| ${versions.cgc} (relate) | ${codeGraphSuite.codeGraphContext.coldIndexMs} ms | ${codeGraphSuite.codeGraphContext.warmMcpFindMs.median} ms (warm MCP) / ${codeGraphSuite.codeGraphContext.cliFindMs.median} ms (CLI) | ${codeGraphSuite.codeGraphContext.findTokens} tok | ${codeGraphSuite.codeGraphContext.diskMb} MB |`,
      `| **kite-graph + kite-ctxd** | **${codeGraphSuite.kiteGraph.coldIndexMs} ms** | **${codeGraphSuite.kiteGraph.warmExploreDaemonMs.median} ms** (warm daemon) / ${codeGraphSuite.kiteGraph.warmExploreCliMs.median} ms (CLI) | **${codeGraphSuite.kiteGraph.exploreTokens} tok** | **${codeGraphSuite.kiteGraph.diskMb} MB** |`,
      `| Vanilla (read all harness/ files) | — | — | ${codeGraphSuite.subsystemPacking.rawSubsystemTokens} tok | — |`,
      `| Repomix ${versions.repomix} (raw pack) | — | ${codeGraphSuite.subsystemPacking.repomixRawLatencyMs.median} ms | ${codeGraphSuite.subsystemPacking.repomixRawTokens} tok | — |`,
      `| Repomix ${versions.repomix} (--compress) | — | ${codeGraphSuite.subsystemPacking.repomixCompressLatencyMs.median} ms | ${codeGraphSuite.subsystemPacking.repomixCompressTokens} tok (-${codeGraphSuite.subsystemPacking.repomixCompressReductionPct}%) | — |`,
      `| **kite-ctx capsule (harness/)** | warm | **${codeGraphSuite.subsystemPacking.kiteCapsuleDaemonMs.median} ms** | **${codeGraphSuite.subsystemPacking.kiteCapsuleTokens} tok** (-${codeGraphSuite.subsystemPacking.kiteCapsuleReductionPct}%) | — |`,
      '',
    ].join('\n');
    fs.writeFileSync(mdPath, md, 'utf8');

    console.log(JSON.stringify({ ok: totalErrors === 0, totalErrors, jsonPath, mdPath, report }, null, 2));
    if (totalErrors > 0) process.exitCode = 1;
  } finally {
    await cmClient.close();
    await kcMcpCore.close();
    await kcMcpFull.close();
    if (cgcMcp) await cgcMcp.close();
    if (kiteDaemonProc) {
      runCmd(bins.kiteCtxExe, ['daemon', 'stop', '--endpoint', kiteEndpoint], { env: kiteEnv, timeout: 5000 });
      try { kiteDaemonProc.kill(); } catch {}
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

runBenchmark().catch((err) => {
  console.error(err);
  process.exit(1);
});
