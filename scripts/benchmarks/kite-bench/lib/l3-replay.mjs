/**
 * Level 3 — Four-Topology Zero-USD Deterministic Replay Driver.
 *
 * Wraps the `--release` Rust CLI `kite-ctx bench-replay --v1 --json` and
 * verifies both strict invariants:
 *   1. Grand Ledger additive conservation (`all_residuals_zero === true`).
 *   2. Non-inferiority recall probe (`all_recall_non_inferior === true`).
 */

import { execFileSync } from 'node:child_process';

const EXPECTED_SCHEMA = 'kite-replay-v1';
const MAX_BUFFER_BYTES = 16 * 1024 * 1024;

function validateReplayReport(report) {
  const errors = [];
  if (!report || typeof report !== 'object') {
    errors.push('Replay report is not a JSON object.');
    return errors;
  }
  if (report.schema_version !== EXPECTED_SCHEMA) {
    errors.push(
      `Unexpected replay schema_version: expected "${EXPECTED_SCHEMA}", got "${String(report.schema_version)}".`,
    );
  }
  if (!Array.isArray(report.topologies) || report.topologies.length === 0) {
    errors.push('Replay report contains no topologies.');
    return errors;
  }

  for (const topo of report.topologies) {
    const label = topo?.topology || 'unknown';
    if (topo?.residual_zero !== true) {
      errors.push(`Topology "${label}" violated residual === 0 invariant.`);
    }
    if (topo?.recall_non_inferior !== true) {
      errors.push(`Topology "${label}" violated recall non-inferiority gate.`);
    }
  }

  if (report.all_residuals_zero !== true) {
    errors.push('Replay report flag all_residuals_zero is not true.');
  }
  if (report.all_recall_non_inferior !== true) {
    errors.push('Replay report flag all_recall_non_inferior is not true.');
  }

  return errors;
}

export function runL3Replay({ binaryPath, repoRoot } = {}) {
  const startedAt = Date.now();
  const args = ['bench-replay', '--v1', '--json'];
  const command = binaryPath ? `${binaryPath} ${args.join(' ')}` : `kite-ctx ${args.join(' ')}`;

  if (!binaryPath) {
    return {
      level: 'L3',
      ok: false,
      command,
      durationMs: Date.now() - startedAt,
      report: null,
      errors: ['Release kite-ctx binaryPath is required to execute L3 replay.'],
    };
  }

  let raw = '';
  try {
    raw = execFileSync(binaryPath, args, {
      cwd: repoRoot || process.cwd(),
      windowsHide: true,
      encoding: 'utf8',
      maxBuffer: MAX_BUFFER_BYTES,
    });
  } catch (err) {
    const stderr = err?.stderr ? String(err.stderr).trim() : '';
    return {
      level: 'L3',
      ok: false,
      command,
      durationMs: Date.now() - startedAt,
      report: null,
      errors: [
        `Failed executing L3 replay CLI: ${err?.message || String(err)}${stderr ? ` (${stderr})` : ''}`,
      ],
    };
  }

  let report = null;
  try {
    report = JSON.parse(raw);
  } catch (err) {
    return {
      level: 'L3',
      ok: false,
      command,
      durationMs: Date.now() - startedAt,
      report: null,
      errors: [`Failed to parse L3 replay JSON output: ${err?.message || String(err)}`],
    };
  }

  const errors = validateReplayReport(report);
  return {
    level: 'L3',
    ok: errors.length === 0,
    command,
    durationMs: Date.now() - startedAt,
    report,
    errors,
    invariants: {
      allResidualsZero: report.all_residuals_zero === true,
      allRecallNonInferior: report.all_recall_non_inferior === true,
      topologyCount: Array.isArray(report.topologies) ? report.topologies.length : 0,
    },
  };
}
