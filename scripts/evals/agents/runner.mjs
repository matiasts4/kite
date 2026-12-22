// Clean-room CLI runner for Kite Code autonomous agent behavioral evaluations.
// Supports --offline (default) and --category <name>. Pure ESM, zero deps.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_EVAL_SCENARIOS, EVAL_CATEGORIES } from './scenarios.mjs';
import { gradeScenarioRun, summarizeEvalSuite } from './grader.mjs';

function parseArgs(argv) {
  let category = null;
  let live = false;
  let offline = true;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--category' && argv[i + 1]) {
      category = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--category=')) {
      category = arg.slice('--category='.length);
    } else if (arg === '--live') {
      live = true;
      offline = false;
    } else if (arg === '--offline') {
      offline = true;
      live = false;
    }
  }

  return { category, live, offline };
}

function formatPct(value) {
  return `${(value * 100).toFixed(1)}%`;
}

function formatSummaryMarkdown(summary, rows) {
  const lines = [
    '# Kite Code Agent Behavioral Eval Summary',
    '',
    `| Scenario | Category | Golden Pass | Rejects Violation | Tools | Words |`,
    `| :--- | :--- | :---: | :---: | :---: | :---: |`,
  ];

  for (const row of rows) {
    lines.push(
      `| \`${row.id}\` | \`${row.category}\` | ${row.passOk ? 'PASS' : 'FAIL'} | ${row.rejectOk ? 'PASS' : 'FAIL'} | ${row.toolCalls} | ${row.replyWords} |`
    );
  }

  lines.push('');
  lines.push('## Category Breakdown (Wilson 95% CI)');
  lines.push('');
  lines.push('| Category | Passed / Total | Rate | Wilson 95% CI |');
  lines.push('| :--- | :---: | :---: | :---: |');
  for (const [cat, stats] of Object.entries(summary.categories)) {
    lines.push(
      `| \`${cat}\` | ${stats.passed}/${stats.total} | ${formatPct(stats.ci.rate)} | [${formatPct(stats.ci.lower)}, ${formatPct(stats.ci.upper)}] |`
    );
  }

  lines.push('');
  lines.push(
    `**Overall:** ${summary.passed}/${summary.total} (${formatPct(summary.ci.rate)}) — Wilson 95% CI [${formatPct(summary.ci.lower)}, ${formatPct(summary.ci.upper)}]`
  );
  return lines.join('\n');
}

export function runOfflineSuite(category = null) {
  if (category && !EVAL_CATEGORIES.includes(category)) {
    throw new Error(
      `Unknown category "${category}". Expected one of: ${EVAL_CATEGORIES.join(', ')}`
    );
  }

  const selected = category
    ? AGENT_EVAL_SCENARIOS.filter((s) => s.category === category)
    : AGENT_EVAL_SCENARIOS;

  const compliantResults = [];
  const rows = [];
  const unexpectedFailures = [];

  for (const scenario of selected) {
    const passResult = gradeScenarioRun(scenario, scenario.goldenPass);
    const failResult = gradeScenarioRun(scenario, scenario.goldenFail);
    const passOk = passResult.passed === true;
    const rejectOk = failResult.passed === false && failResult.failures.length > 0;

    compliantResults.push(passResult);
    rows.push({
      id: scenario.id,
      category: scenario.category,
      passOk,
      rejectOk,
      toolCalls: passResult.metrics.toolCalls,
      replyWords: passResult.metrics.replyWords,
    });

    if (!passOk) {
      unexpectedFailures.push(
        `[${scenario.id}] goldenPass failed: ${passResult.failures.join('; ')}`
      );
    }
    if (!rejectOk) {
      unexpectedFailures.push(`[${scenario.id}] goldenFail was not rejected by grader`);
    }
  }

  const summary = summarizeEvalSuite(compliantResults);
  const ok = unexpectedFailures.length === 0;
  return { ok, summary, rows, unexpectedFailures };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.live) {
    console.error('Live agent eval mode is not wired in this runner yet; use --offline.');
    process.exit(1);
  }

  const result = runOfflineSuite(args.category);
  console.log(formatSummaryMarkdown(result.summary, result.rows));

  if (!result.ok) {
    console.error('\nInvariant failures:');
    for (const msg of result.unexpectedFailures) {
      console.error(`- ${msg}`);
    }
    process.exit(1);
  }
}

const isDirectExecution =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  main();
}
