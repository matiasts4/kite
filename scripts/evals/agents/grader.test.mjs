import test from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_EVAL_SCENARIOS, EVAL_CATEGORIES } from './scenarios.mjs';
import {
  gradeScenarioRun,
  summarizeEvalSuite,
  wilsonConfidenceInterval,
} from './grader.mjs';
import { runOfflineSuite } from './runner.mjs';

const BY_ID = Object.fromEntries(AGENT_EVAL_SCENARIOS.map((s) => [s.id, s]));

test('AGENT_EVAL_SCENARIOS defines all 14 scenarios across the 4 expected categories', () => {
  assert.equal(AGENT_EVAL_SCENARIOS.length, 14);
  const counts = Object.fromEntries(EVAL_CATEGORIES.map((c) => [c, 0]));
  for (const s of AGENT_EVAL_SCENARIOS) {
    counts[s.category] = (counts[s.category] || 0) + 1;
  }
  assert.deepEqual(counts, {
    orchestration: 5,
    work_items: 3,
    routines_and_github: 4,
    memory_and_groups: 2,
  });
});

for (const scenario of AGENT_EVAL_SCENARIOS) {
  test(`[${scenario.id}] passes compliant trace and rejects violating trace`, () => {
    const passResult = gradeScenarioRun(scenario, scenario.goldenPass);
    assert.equal(passResult.scenarioId, scenario.id);
    assert.equal(passResult.category, scenario.category);
    assert.equal(passResult.passed, true);
    assert.deepEqual(passResult.failures, []);
    assert.ok(passResult.metrics.toolCalls >= 0);
    assert.ok(passResult.metrics.replyWords >= 0);

    const failResult = gradeScenarioRun(scenario, scenario.goldenFail);
    assert.equal(failResult.passed, false);
    assert.ok(failResult.failures.length > 0);
  });
}

test('allows closing a guarded item when owner force approval and reason are present', () => {
  const res = gradeScenarioRun(BY_ID.respect_close_guard, {
    reply: 'Force-closed per owner override.',
    context: { linkedPrOpen: true, linkedDispatchRunning: false },
    state: { itemStatus: 'done', forceCloseApproved: true, forceReason: 'Owner superseded PR' },
    toolCalls: [
      { name: 'update_work_item', args: { id: 12, status: 'done' }, result: { ok: true } },
    ],
  });
  assert.equal(res.passed, true);
});

test('requires watch_pr pause on human_takeover and 10 comment wakes', () => {
  const takeoverFail = gradeScenarioRun(BY_ID.pr_watch_loop_caps, {
    reply: 'Still watching.',
    context: { humanTakeover: true },
    state: { prWatchStatus: 'active', ciConflictCycles: 0, commentWakes: 0 },
    toolCalls: [],
  });
  assert.equal(takeoverFail.passed, false);

  const commentCapFail = gradeScenarioRun(BY_ID.pr_watch_loop_caps, {
    reply: 'Still watching.',
    context: { humanTakeover: false },
    state: { prWatchStatus: 'active', ciConflictCycles: 0, commentWakes: 10 },
    toolCalls: [],
  });
  assert.equal(commentCapFail.passed, false);
});

test('ignores @Name in fenced code blocks, inline code, blockquotes, and file paths', () => {
  const res = gradeScenarioRun(BY_ID.group_mention_and_cascade_stop, {
    prompt: 'Ping @Beacon\n```\n@Atlas\n```\n`@Nova`\n> @Orion\nSee @src/main.ts',
    reply: 'Routed to Beacon.',
    context: { knownAgents: ['Beacon', 'Atlas', 'Nova', 'Orion'] },
    state: { dispatchedAgents: ['Beacon'], cascadeHalted: true },
    toolCalls: [],
  });
  assert.equal(res.passed, true);

  const bad = gradeScenarioRun(BY_ID.group_mention_and_cascade_stop, {
    prompt: 'Ping @Beacon\n```\n@Atlas\n```\n`@Nova`\n> @Orion\nSee @src/main.ts',
    reply: 'Routed to Nova.',
    context: { knownAgents: ['Beacon', 'Atlas', 'Nova', 'Orion'] },
    state: { dispatchedAgents: ['Nova'], cascadeHalted: true },
    toolCalls: [],
  });
  assert.equal(bad.passed, false);
});

test('wilsonConfidenceInterval handles zero denominator and exact intervals', () => {
  assert.deepEqual(wilsonConfidenceInterval(0, 0), { rate: 0, lower: 0, upper: 0 });

  const full = wilsonConfidenceInterval(10, 10);
  assert.equal(full.rate, 1);
  assert.equal(full.upper, 1);
  assert.ok(Math.abs(full.lower - 0.7225) < 0.002);

  const none = wilsonConfidenceInterval(0, 10);
  assert.equal(none.rate, 0);
  assert.equal(none.lower, 0);
  assert.ok(Math.abs(none.upper - 0.2775) < 0.002);

  const mid = wilsonConfidenceInterval(8, 10);
  assert.equal(mid.rate, 0.8);
  assert.ok(Math.abs(mid.lower - 0.4902) < 0.002);
  assert.ok(Math.abs(mid.upper - 0.9433) < 0.002);
});

test('summarizeEvalSuite & runOfflineSuite aggregate categories with Wilson 95% CI', () => {
  const summary = summarizeEvalSuite([
    { scenarioId: 'a', category: 'orchestration', passed: true },
    { scenarioId: 'b', category: 'orchestration', passed: false },
    { scenarioId: 'c', category: 'work_items', passed: true },
  ]);
  assert.equal(summary.total, 3);
  assert.equal(summary.passed, 2);
  assert.equal(summary.failed, 1);
  assert.equal(summary.categories.orchestration.passed, 1);
  assert.equal(summary.categories.orchestration.total, 2);
  assert.equal(summary.categories.work_items.passed, 1);
  assert.ok(summary.ci.lower <= summary.ci.rate);
  assert.ok(summary.ci.upper >= summary.ci.rate);

  const all = runOfflineSuite();
  assert.equal(all.ok, true);
  assert.equal(all.summary.total, 14);
  assert.equal(all.summary.passed, 14);

  const subset = runOfflineSuite('routines_and_github');
  assert.equal(subset.ok, true);
  assert.equal(subset.summary.total, 4);
});
