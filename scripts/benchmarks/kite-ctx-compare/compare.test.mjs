import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDeterministicFixtures,
  estimateTokens,
  formatReportedBinaryPath,
  median,
  pctReduction,
  range,
} from './run.mjs';

test('statistical helpers compute exact median, range, and reduction percentages', () => {
  assert.equal(median([12, 4, 8, 10, 6]), 8);
  assert.equal(median([10, 20, 30, 40]), 25);
  assert.deepEqual(range([9.4, 2.1, 15.8, 7.2]), { min: 2.1, max: 15.8 });
  assert.equal(pctReduction(1000, 250), 75);
  assert.equal(pctReduction(0, 0), 0);
  assert.ok(estimateTokens('hello world') >= 2);
});

test('deterministic fixtures contain expected lossless needles and non-trivial volume', () => {
  const fx = buildDeterministicFixtures();
  assert.ok(fx.cargoTestLog.includes('NEEDLE_KV_TOKEN_7741'));
  assert.ok(fx.jsonPayload.includes('ERROR_NEEDLE_JSON_9021'));
  assert.ok(fx.gitDiff.includes('DIFF_NEEDLE_14'));
  assert.ok(fx.grepDump.includes('match_12_25'));
  assert.ok(estimateTokens(fx.cargoTestLog) > 1000);
  assert.ok(estimateTokens(fx.jsonPayload) > 3000);
});

test('formatReportedBinaryPath strips machine-local absolute paths', () => {
  const repoRoot = 'C:\\Users\\example\\repo';
  assert.equal(
    formatReportedBinaryPath('C:\\Users\\example\\repo\\src-tauri\\target\\release\\kite-ctx.exe', repoRoot),
    'src-tauri/target/release/kite-ctx.exe',
  );
  assert.equal(
    formatReportedBinaryPath('D:\\external\\bin\\kite-ctx.exe', repoRoot),
    'kite-ctx.exe',
  );
});
