/**
 * L2 Information Retrieval (IR) Quality Evaluator for `kite-bench`.
 * Evaluates Recall@5, Recall@10, Precision@K, Recall per 1k tokens, and Turn-2
 * epistemic delta against up to 50 real git commits + 8 verified-issue cases.
 */

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  estimateTokens, evaluateNonInferiority, resolveReleaseBinary, summarize,
} from './stats.mjs';

const SOURCE_EXTENSIONS = new Set(['.rs', '.ts', '.tsx', '.js', '.mjs', '.py', '.go']);
const STOP_WORDS = new Set([
  'feat', 'fix', 'docs', 'chore', 'refactor', 'test', 'tests', 'perf', 'style',
  'ci', 'build', 'merge', 'wip', 'add', 'update', 'remove', 'use', 'with',
  'for', 'from', 'into', 'when', 'that', 'this', 'only', 'also', 'and', 'the',
  'src', 'lib', 'mod', 'index', 'main', 'core', 'app', 'kite', 'code', 'ctx',
  'crate', 'crates', 'tauri', 'components', 'scripts', 'views', 'new', 'old',
  'non', 'via', 'all', 'not', 'are', 'but', 'can', 'has', 'was', 'were',
]);

const normalizeRel = (p) => String(p || '').replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
const isSourceFile = (p) => SOURCE_EXTENSIONS.has(path.extname(p).toLowerCase());

function deriveQueryFromCommit(subject, files) {
  const cleaned = String(subject || '')
    .replace(/^[a-z]+(\([^)]+\))?!?:\s*/i, '')
    .replace(/[^a-zA-Z0-9_]+/g, ' ');
  const tokens = [];
  const seen = new Set();
  const push = (raw) => {
    const t = raw.trim().toLowerCase();
    if (t.length < 3 || STOP_WORDS.has(t) || /^\d+$/.test(t) || seen.has(t)) return;
    seen.add(t);
    tokens.push(raw.trim());
  };
  for (const w of cleaned.split(/\s+/)) { push(w); if (tokens.length >= 4) break; }
  for (const file of files) {
    for (const part of path.basename(file, path.extname(file)).split(/[_\-.]+/)) {
      push(part);
      if (tokens.length >= 6) break;
    }
    if (tokens.length >= 6) break;
  }
  return tokens.length > 0 ? tokens.join(' ') : path.basename(files[0] || '', path.extname(files[0] || ''));
}

/**
 * Extract up to `limit` real code commits from the repository git history.
 */
export function extractGitCommitCases(repoRoot, limit = 50) {
  const root = repoRoot ? path.resolve(repoRoot) : process.cwd();
  const proc = spawnSync(
    'git',
    ['-c', 'core.fsmonitor=false', 'log', '-n', '140', '--no-merges', '--name-only', '--pretty=format:COMMIT:%H|%s'],
    { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 60000, maxBuffer: 16 * 1024 * 1024 },
  );
  if (proc.status !== 0 || !proc.stdout) return [];

  const cases = [];
  for (const block of proc.stdout.split(/^COMMIT:/m).slice(1)) {
    if (cases.length >= limit) break;
    const lines = block.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) continue;
    const sepIdx = lines[0].indexOf('|');
    if (sepIdx === -1) continue;
    const hash = lines[0].slice(0, sepIdx).trim();
    const subject = lines[0].slice(sepIdx + 1).trim();
    const groundTruthFiles = [...new Set(lines.slice(1).filter(isSourceFile))];
    if (groundTruthFiles.length === 0 || groundTruthFiles.length > 40) continue;
    const query = deriveQueryFromCommit(subject, groundTruthFiles);
    if (!query) continue;
    cases.push({ id: `commit-${hash.slice(0, 8)}`, kind: 'git_commit', subject, query, groundTruthFiles });
  }
  return cases;
}

/**
 * Deterministic set of 8 verified-issue-style evaluation cases grounded in Kite subsystems.
 */
export function buildVerifiedIssueSubset() {
  return [
    {
      id: 'verified-epistemic-store', kind: 'verified_issue',
      subject: 'EpistemicStore session delivery ledger tracks stubbed symbol hashes',
      query: 'EpistemicStore EpistemicDelivery session_id stubbed',
      groundTruthFiles: ['src-tauri/crates/kite-ctx/src/epistemic.rs'],
    },
    {
      id: 'verified-daemon-server', kind: 'verified_issue',
      subject: 'DaemonServer endpoint resolution and lifecycle locking',
      query: 'DaemonServer resolve_endpoint ensure_daemon_running',
      groundTruthFiles: ['src-tauri/crates/kite-ctx/src/daemon/lifecycle.rs'],
    },
    {
      id: 'verified-swarm-prefix-ledger', kind: 'verified_issue',
      subject: 'Swarm prefix ledger tracks canonical KV cache reuse across workers',
      query: 'SwarmPrefixLedger compile_swarm_worker_prefix prefix_blake3',
      groundTruthFiles: ['src-tauri/crates/kite-ctx/src/swarm_kv.rs'],
    },
    {
      id: 'verified-session-ttl-clock', kind: 'verified_issue',
      subject: 'Session TTL clock detects cold cache boundaries before compaction',
      query: 'SessionTtlClock evaluate_and_apply_free_ride ColdBoundary',
      groundTruthFiles: ['src-tauri/crates/kite-ctx/src/free_ride.rs'],
    },
    {
      id: 'verified-hermetic-check-cache', kind: 'verified_issue',
      subject: 'Hermetic check cache returns cached verification results for unchanged inputs',
      query: 'HermeticCheckCache compute_hermetic_closure HermeticClosure',
      groundTruthFiles: ['src-tauri/crates/kite-ctx/src/hermetic.rs'],
    },
    {
      id: 'verified-singleflight-group', kind: 'verified_issue',
      subject: 'Singleflight coalesces concurrent identical checks across swarm workers',
      query: 'SingleflightGroup SingleflightHub coalesced_followers',
      groundTruthFiles: ['src-tauri/crates/kite-ctx/src/singleflight.rs'],
    },
    {
      id: 'verified-code-graph-query', kind: 'verified_issue',
      subject: 'CodeGraph SymbolHit query ranks focal symbols and call neighbors',
      query: 'SymbolHit rel_path body_blake3 sig_blake3',
      groundTruthFiles: ['src-tauri/crates/kite-graph/src/query.rs'],
    },
    {
      id: 'verified-ccr-store', kind: 'verified_issue',
      subject: 'CcrStore stores and retrieves lossless compressed output blocks by hash',
      query: 'CcrStore retrieve hash lossless store',
      groundTruthFiles: ['src-tauri/crates/kite-ctx/src/ccr_store.rs'],
    },
  ];
}

/**
 * Compute Recall@5, Recall@10, Precision@K, and Recall per 1k delivered tokens.
 */
export function computeIrMetrics(retrievedFiles, groundTruthFiles, deliveredTokens, k = 10) {
  const gtSet = new Set((groundTruthFiles || []).map(normalizeRel));
  const seen = new Set();
  const ranked = [];
  for (const f of retrievedFiles || []) {
    const norm = normalizeRel(f);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    ranked.push(norm);
  }
  const hitsIn = (slice) => slice.reduce((acc, f) => acc + (gtSet.has(f) ? 1 : 0), 0);
  const gtCount = gtSet.size;
  const topK = ranked.slice(0, Math.max(1, k));
  const recallAt5 = gtCount > 0 ? hitsIn(ranked.slice(0, 5)) / gtCount : 0;
  const recallAt10 = gtCount > 0 ? hitsIn(ranked.slice(0, 10)) / gtCount : 0;
  const precisionAtK = topK.length > 0 ? hitsIn(topK) / topK.length : 0;
  const tokens = Math.max(1, Number(deliveredTokens) || 1);
  return {
    recallAt5: Number(recallAt5.toFixed(4)),
    recallAt10: Number(recallAt10.toFixed(4)),
    precisionAtK: Number(precisionAtK.toFixed(4)),
    recallPer1kTokens: Number(((recallAt10 * 1000) / tokens).toFixed(4)),
    deliveredTokens: tokens,
  };
}

function makeEndpoint() {
  const id = `l2-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\kite-bench-${id}`
    : path.join(os.tmpdir(), `kite-bench-${id}.sock`);
}

function runCli(binaryPath, args, { env, timeoutMs = 45000 } = {}) {
  const proc = spawnSync(binaryPath, args, {
    env: { ...process.env, ...env },
    encoding: 'utf8',
    windowsHide: true,
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
  });
  const stdout = proc.stdout || '';
  let json = null;
  if (stdout.trim().startsWith('{')) {
    try { json = JSON.parse(stdout); } catch { json = null; }
  }
  return { ok: proc.status === 0, status: proc.status ?? -1, stdout, json };
}

function listRepoSourceFiles(repoRoot) {
  const proc = spawnSync('git', ['ls-files'], {
    cwd: repoRoot, encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 16 * 1024 * 1024,
  });
  if (proc.status !== 0 || !proc.stdout) return [];
  return proc.stdout.split(/\r?\n/).map((l) => l.trim()).filter((f) => f && isSourceFile(f));
}

function baselineKeywordRetrieve(repoRoot, allFiles, query, k = 10) {
  const terms = String(query || '').toLowerCase().split(/[^a-z0-9_]+/).filter((t) => t.length >= 3);
  if (terms.length === 0) return { files: [], deliveredTokens: 1 };
  const scored = [];
  for (const rel of allFiles) {
    const lower = rel.toLowerCase();
    let score = 0;
    for (const term of terms) if (lower.includes(term)) score += 2;
    if (score > 0) scored.push({ rel, score });
  }
  scored.sort((a, b) => b.score - a.score || a.rel.localeCompare(b.rel));
  const picked = scored.slice(0, k).map((item) => item.rel);
  let tokens = 0;
  for (const rel of picked) {
    try { tokens += estimateTokens(fs.readFileSync(path.join(repoRoot, rel), 'utf8').slice(0, 12000)); }
    catch { tokens += 200; }
  }
  return { files: picked, deliveredTokens: Math.max(1, tokens) };
}

function extractFilesFromExplore(json) {
  const files = [];
  if (!json || typeof json !== 'object') return files;
  const push = (item) => {
    const f = item && typeof item === 'object' ? (item.rel_path || item.file || item.path) : null;
    if (typeof f === 'string' && f) files.push(f);
  };
  if (Array.isArray(json.symbols)) json.symbols.forEach(push);
  if (Array.isArray(json.neighbors)) json.neighbors.forEach(push);
  return files;
}

/**
 * Execute L2 IR Quality evaluation over historical commits + verified-issue subset.
 */
export async function runL2IrQuality({ repoRoot, binaryPath, commitLimit = 50, k = 10 } = {}) {
  const root = repoRoot ? path.resolve(repoRoot) : process.cwd();
  const resolvedBin = resolveReleaseBinary(binaryPath, root);
  const commitCases = extractGitCommitCases(root, commitLimit);
  const verifiedCases = buildVerifiedIssueSubset();
  const allCases = [...commitCases, ...verifiedCases];
  const allFiles = listRepoSourceFiles(root);

  const endpoint = makeEndpoint();
  const cacheDir = path.join(os.tmpdir(), `kite-bench-l2-cache-${process.pid}-${crypto.randomBytes(3).toString('hex')}`);
  fs.mkdirSync(cacheDir, { recursive: true });
  const env = { KITE_CTX_DAEMON_ENDPOINT: endpoint, KITE_GRAPH_CACHE_DIR: cacheDir };

  let errors = 0;
  const baseM = { r5: [], r10: [], pK: [], density: [], tokens: [] };
  const t1M = { r5: [], r10: [], pK: [], density: [], tokens: [] };
  const t2M = { tokens: [], stubbed: [], reductionPct: [] };

  try {
    const start = runCli(resolvedBin, ['daemon', 'start', '--endpoint', endpoint, '--idle-secs', '120', '--json'], { env, timeoutMs: 15000 });
    if (!start.ok) errors += 1;
    runCli(resolvedBin, ['explore', 'DaemonServer', '--cwd', root, '--limit', '5', '--json'], { env, timeoutMs: 90000 });

    for (const tc of allCases) {
      const base = baselineKeywordRetrieve(root, allFiles, tc.query, k);
      const bm = computeIrMetrics(base.files, tc.groundTruthFiles, base.deliveredTokens, k);
      baseM.r5.push(bm.recallAt5); baseM.r10.push(bm.recallAt10);
      baseM.pK.push(bm.precisionAtK); baseM.density.push(bm.recallPer1kTokens); baseM.tokens.push(bm.deliveredTokens);

      const exp = runCli(resolvedBin, ['explore', tc.query, '--cwd', root, '--limit', String(k), '--json'], { env, timeoutMs: 45000 });
      if (!exp.ok) {
        errors += 1;
        t1M.r5.push(0); t1M.r10.push(0); t1M.pK.push(0); t1M.density.push(0); t1M.tokens.push(0);
        continue;
      }
      const t1Tokens = Number(exp.json?.delivered_tokens) || estimateTokens(exp.json?.text || exp.stdout);
      const cm = computeIrMetrics(extractFilesFromExplore(exp.json), tc.groundTruthFiles, t1Tokens, k);
      t1M.r5.push(cm.recallAt5); t1M.r10.push(cm.recallAt10);
      t1M.pK.push(cm.precisionAtK); t1M.density.push(cm.recallPer1kTokens); t1M.tokens.push(cm.deliveredTokens);

      const sid = `l2-${tc.id}-${process.pid}`;
      const cap1 = runCli(resolvedBin, ['capsule', tc.query, '--cwd', root, '--budget', '2000', '--session', sid, '--json'], { env, timeoutMs: 45000 });
      const cap2 = runCli(resolvedBin, ['capsule', tc.query, '--cwd', root, '--budget', '2000', '--session', sid, '--json'], { env, timeoutMs: 45000 });
      if (cap1.ok && cap2.ok) {
        const tok1 = Math.max(1, Number(cap1.json?.delivered_tokens) || estimateTokens(cap1.json?.text || ''));
        const tok2 = Math.max(0, Number(cap2.json?.delivered_tokens) || estimateTokens(cap2.json?.text || ''));
        t2M.tokens.push(tok2);
        t2M.stubbed.push(Number(cap2.json?.stubbed_count) || 0);
        t2M.reductionPct.push(Number((((tok1 - tok2) / tok1) * 100).toFixed(2)));
      }
    }
  } finally {
    runCli(resolvedBin, ['daemon', 'stop', '--endpoint', endpoint, '--json'], { env, timeoutMs: 10000 });
    try { fs.rmSync(cacheDir, { recursive: true, force: true }); } catch { /* best-effort */ }
  }

  const baseR10 = summarize(baseM.r10);
  const candR10 = summarize(t1M.r10);
  return {
    level: 'L2',
    cases_total: allCases.length,
    commit_cases: commitCases.length,
    verified_subset_cases: verifiedCases.length,
    baseline: {
      arm: 'grep_keyword',
      recallAt5: summarize(baseM.r5),
      recallAt10: baseR10,
      precisionAtK: summarize(baseM.pK),
      recallPer1kTokens: summarize(baseM.density),
      deliveredTokens: summarize(baseM.tokens),
    },
    candidate_turn1: {
      arm: 'kite_ctx_v1_turn1',
      recallAt5: summarize(t1M.r5),
      recallAt10: candR10,
      precisionAtK: summarize(t1M.pK),
      recallPer1kTokens: summarize(t1M.density),
      deliveredTokens: summarize(t1M.tokens),
    },
    candidate_turn2: {
      arm: 'kite_ctx_v1_turn2_epistemic',
      deliveredTokens: summarize(t2M.tokens),
      stubbedCount: summarize(t2M.stubbed),
      tokenReductionPct: summarize(t2M.reductionPct),
    },
    non_inferiority: evaluateNonInferiority({
      baseline: baseR10.mean,
      candidate: candR10.mean,
      metric: 'Recall@10',
    }),
    errors,
  };
}
