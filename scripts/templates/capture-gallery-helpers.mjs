import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { prepareFakeDriverSandbox } from '../e2e/fake-driver/setup.mjs';
import { buildTemplateCatalog } from './build-template-catalog.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const REPO_ROOT = path.resolve(__dirname, '..', '..');
export const SEEDED_THREAD_ID = 'show-thread-alpha';
export const SEEDED_WORKSPACE_ID = 'ws-show';

export function resolveNewestDesktopBinary(explicitPath) {
  if (explicitPath) {
    const resolved = path.resolve(REPO_ROOT, explicitPath);
    if (!fsSync.existsSync(resolved)) throw new Error(`Desktop binary not found: ${resolved}`);
    return resolved;
  }
  const exeName = process.platform === 'win32' ? 'kite-code.exe' : 'kite-code';
  const candidates = [
    process.env.KITE_E2E_BIN ? path.resolve(REPO_ROOT, process.env.KITE_E2E_BIN) : null,
    path.join(REPO_ROOT, 'src-tauri', 'target', 'e2e-build', 'debug', exeName),
    path.join(REPO_ROOT, 'src-tauri', 'target', 'debug', exeName),
  ].filter(Boolean);

  let best = null;
  let bestMtime = -1;
  for (const candidate of candidates) {
    if (!fsSync.existsSync(candidate)) continue;
    const mtime = fsSync.statSync(candidate).mtimeMs;
    if (mtime > bestMtime) {
      best = candidate;
      bestMtime = mtime;
    }
  }
  if (!best) throw new Error('No built Kite debug desktop binary found in src-tauri/target/{debug,e2e-build/debug}.');
  return best;
}

function initSeededGitRepo(workspaceDir) {
  const runGit = (args) => execFileSync('git', args, { cwd: workspaceDir, stdio: 'ignore', timeout: 15_000, windowsHide: true });
  const srcDir = path.join(workspaceDir, 'src');
  fsSync.rmSync(path.join(workspaceDir, '.git'), { recursive: true, force: true });
  fsSync.mkdirSync(srcDir, { recursive: true });
  fsSync.writeFileSync(
    path.join(workspaceDir, '.gitignore'),
    'Microsoft/\nAppData/\n*.cache\nnode_modules/\n',
    'utf8'
  );
  fsSync.writeFileSync(path.join(workspaceDir, 'README.md'), '# Quota API\n\nRate limiting and tenant telemetry service.\n', 'utf8');
  fsSync.writeFileSync(
    path.join(workspaceDir, 'package.json'),
    JSON.stringify(
      {
        name: 'quota-api',
        version: '1.2.0',
        private: true,
        scripts: {
          dev: 'vite --port 5173',
          build: 'vite build',
          test: 'vitest run',
          typecheck: 'tsc --noEmit',
          lint: 'eslint src',
          'verify:gate': 'node scripts/verify-gate.mjs',
        },
      },
      null,
      2
    ),
    'utf8'
  );
  fsSync.writeFileSync(
    path.join(srcDir, 'quota.ts'),
    [
      'export interface QuotaDecision {',
      '  ok: boolean;',
      '  remaining: number;',
      '  retryAfterSec: number;',
      '}',
      '',
      'export function evaluateDailyQuota(',
      '  used: number,',
      '  limit: number',
      '): QuotaDecision {',
      '  const remaining = Math.max(0, limit - used);',
      '  return { ok: remaining > 0, remaining, retryAfterSec: 0 };',
      '}',
      '',
    ].join('\n'),
    'utf8'
  );
  fsSync.writeFileSync(
    path.join(srcDir, 'router.ts'),
    [
      "import { evaluateDailyQuota } from './quota';",
      '',
      'export function handleTenantRequest(',
      '  orgId: string,',
      '  used: number,',
      '  limit: number',
      ') {',
      '  const decision = evaluateDailyQuota(used, limit);',
      '  if (!decision.ok) {',
      '    return { status: 429, orgId };',
      '  }',
      '  return { status: 200, orgId, remaining: decision.remaining };',
      '}',
      '',
    ].join('\n'),
    'utf8'
  );
  try {
    runGit(['init', '-b', 'feat/quota-rollout']);
    runGit(['checkout', '-B', 'feat/quota-rollout']);
    runGit(['config', 'user.email', 'preview@kitecode.local']);
    runGit(['config', 'user.name', 'Kite Preview']);
    runGit(['add', '.']);
    runGit(['commit', '-m', 'chore: seed quota service workspace']);

    fsSync.writeFileSync(
      path.join(srcDir, 'quota.ts'),
      [
        'export interface QuotaDecision {',
        '  ok: boolean;',
        '  remaining: number;',
        '  retryAfterSec: number;',
        '  softBurst: boolean;',
        '}',
        '',
        'export function evaluateDailyQuota(',
        '  used: number,',
        '  limit: number,',
        '  burstPct = 0.1',
        '): QuotaDecision {',
        '  const ceiling = Math.round(limit * (1 + burstPct));',
        '  const remaining = Math.max(0, limit - used);',
        '  const softBurst = used >= limit && used < ceiling;',
        '  const retryAfterSec = used >= ceiling ? 3600 : 0;',
        '  return { ok: used < ceiling, remaining, retryAfterSec, softBurst };',
        '}',
        '',
      ].join('\n'),
      'utf8'
    );
    runGit(['add', 'src/quota.ts']);
    runGit(['commit', '-m', 'feat(quota): add 10% soft burst headroom']);

    fsSync.writeFileSync(
      path.join(srcDir, 'router.ts'),
      [
        "import { evaluateDailyQuota } from './quota';",
        '',
        'export function handleTenantRequest(',
        '  orgId: string,',
        '  used: number,',
        '  limit: number',
        ') {',
        '  const d = evaluateDailyQuota(used, limit);',
        '  if (!d.ok) {',
        '    return {',
        '      status: 429,',
        '      orgId,',
        "      headers: { 'Retry-After': String(d.retryAfterSec) },",
        '    };',
        '  }',
        '  return {',
        '    status: 200,',
        '    orgId,',
        '    remaining: d.remaining,',
        '    softBurst: d.softBurst,',
        '  };',
        '}',
        '',
      ].join('\n'),
      'utf8'
    );
    runGit(['add', 'src/router.ts']);
    runGit(['commit', '-m', 'feat(router): emit Retry-After headers on 429']);

    fsSync.writeFileSync(
      path.join(srcDir, 'metrics.ts'),
      [
        'export interface QuotaMetricPoint {',
        '  hour: string;',
        '  allowed: number;',
        '  refused: number;',
        '}',
        '',
        'export function summarizeRefusalRate(',
        '  points: QuotaMetricPoint[]',
        '): number {',
        '  const totals = points.reduce(',
        '    (acc, p) => ({',
        '      a: acc.a + p.allowed,',
        '      r: acc.r + p.refused,',
        '    }),',
        '    { a: 0, r: 0 }',
        '  );',
        '  const sum = totals.a + totals.r;',
        '  return sum === 0 ? 0 : Number(((totals.r / sum) * 100).toFixed(2));',
        '}',
        '',
      ].join('\n'),
      'utf8'
    );
    runGit(['add', 'src/metrics.ts']);
    runGit(['commit', '-m', 'feat(telemetry): add sliding window metrics helper']);
    runGit(['branch', 'perf/growth-burst']);
    runGit(['remote', 'add', 'origin', 'https://example.invalid/kite/quota-api.git']);
    runGit(['update-ref', 'refs/remotes/origin/feat/quota-rollout', 'HEAD~2']);
    runGit(['branch', '--set-upstream-to=origin/feat/quota-rollout', 'feat/quota-rollout']);
    const linkedWtDir = path.join(path.dirname(workspaceDir), 'quota-loadtest-wt');
    fsSync.rmSync(linkedWtDir, { recursive: true, force: true });
    runGit(['worktree', 'add', linkedWtDir, 'perf/growth-burst']);

    // Leave realistic unstaged modifications for Diffs / Review Studio / Git Timeline
    fsSync.writeFileSync(
      path.join(srcDir, 'quota.ts'),
      [
        'export interface QuotaDecision {',
        '  ok: boolean;',
        '  remaining: number;',
        '  retryAfterSec: number;',
        '  softBurst: boolean;',
        '  tier?: "starter" | "growth" | "enterprise";',
        '}',
        '',
        'export function evaluateDailyQuota(',
        '  used: number,',
        '  limit: number,',
        '  burstPct = 0.12',
        '): QuotaDecision {',
        '  const ceiling = Math.round(limit * (1 + burstPct));',
        '  const remaining = Math.max(0, limit - used);',
        '  const softBurst = used >= limit && used < ceiling;',
        '  const retryAfterSec = used >= ceiling ? 1800 : 0;',
        '  return { ok: used < ceiling, remaining, retryAfterSec, softBurst };',
        '}',
        '',
      ].join('\n'),
      'utf8'
    );
    fsSync.writeFileSync(
      path.join(srcDir, 'router.ts'),
      [
        "import { evaluateDailyQuota } from './quota';",
        '',
        'export function handleTenantRequest(',
        '  orgId: string,',
        '  used: number,',
        '  limit: number',
        ') {',
        '  const d = evaluateDailyQuota(used, limit);',
        '  if (!d.ok) {',
        '    return {',
        '      status: 429,',
        '      orgId,',
        '      headers: {',
        "        'Retry-After': String(d.retryAfterSec),",
        "        'X-Quota-Soft-Burst': 'exhausted',",
        '      },',
        '    };',
        '  }',
        '  return {',
        '    status: 200,',
        '    orgId,',
        '    remaining: d.remaining,',
        '    softBurst: d.softBurst,',
        '  };',
        '}',
        '',
      ].join('\n'),
      'utf8'
    );
  } catch {
    // Non-fatal if git is unavailable.
  }
}

async function seedOddSpecsAndSkills(workspaceDir) {
  const oddDir = path.join(workspaceDir, 'odd', 'tasks');
  const kiteTasksDir = path.join(workspaceDir, '.kite', 'tasks');
  await fs.mkdir(oddDir, { recursive: true });
  await fs.mkdir(kiteTasksDir, { recursive: true });
  const specs = [
    [
      'quota-rollout-guard.md',
      '# Quota Rollout Guard & Soft Burst\n\n> Status: in_progress\n\nObjective: Ship sliding-window rate limits with Retry-After headers.\n\n## Specs\n- **S1 — Soft Burst Window**: Allow 10% transient headroom.\n- **S2 — Retry-After Enforcement**: Return deterministic HTTP 429 headers.\n\n## Tasks\n- [x] **T1** (`S1`, Risk: `none`): Add soft-burst evaluator in src/quota.ts.\n- [x] **T2** (`S1`, Risk: `none`): Wire Retry-After headers in src/router.ts.\n- [x] **T3** (`S2`, Risk: `none`): Publish Show Canvas telemetry view.\n- [ ] **T4** (`S2`, Risk: `item 3`): Add load-test fixtures for Growth tier.\n- [ ] **T5** (`S2`, Risk: `none`): Roll out staging alert rules.\n',
    ],
    [
      'workspace-telemetry-hud.md',
      '# Workspace Telemetry HUD Polish\n\n> Status: pending\n\nObjective: Surface compact branch, dirty counter, and agent latency pills.\n\n## Tasks\n- [ ] **T1** (`S1`, Risk: `none`): Add workspace telemetry selector hook.\n- [ ] **T2** (`S1`, Risk: `none`): Render compact telemetry pills with tabular numerals.\n- [ ] **T3** (`S2`, Risk: `none`): Verify compact viewport alignment.\n',
    ],
    [
      'edge-cache-tuning.md',
      '# Edge Cache Invalidation Baseline\n\n> Status: done\n\nObjective: Keep per-tenant quota lookups under 12 ms p95.\n\n## Tasks\n- [x] **T1** (`S1`, Risk: `none`): Add bounded LRU lookup cache.\n- [x] **T2** (`S1`, Risk: `none`): Verify p95 latency regression check.\n',
    ],
  ];
  for (const [name, content] of specs) {
    await fs.writeFile(path.join(oddDir, name), content, 'utf8');
    await fs.writeFile(path.join(kiteTasksDir, name), content, 'utf8');
  }

  const roadmapContent = [
    '# Quota API Product Roadmap',
    '',
    'WIP Limit: 2',
    'Active Focus: quota-rollout-guard',
    '',
    '## Modules',
    '',
    '### Quota Engine & Soft Burst (`quota-rollout-guard`)',
    '',
    '- Status: active',
    '- Priority: high',
    '- Definition of Done: Ship 10% soft-burst headroom, deterministic HTTP 429 Retry-After headers, and live Show Canvas telemetry.',
    '- ODDs: quota-rollout-guard',
    '- Next Milestone: Complete T4 Growth tier load-test fixtures and T5 staging alert rules.',
    '- Lifecycle: Active (3/5 tasks complete).',
    '',
    '### Workspace Telemetry HUD (`workspace-telemetry-hud`)',
    '',
    '- Status: active',
    '- Priority: medium',
    '- Definition of Done: Surface compact branch, dirty counter, and agent latency pills with tabular numerals.',
    '- ODDs: workspace-telemetry-hud',
    '- Next Milestone: Implement telemetry selector hook and compact viewport alignment.',
    '- Lifecycle: Active (0/3 tasks complete).',
    '',
    '### Edge Cache Baseline (`edge-cache-tuning`)',
    '',
    '- Status: completed',
    '- Priority: medium',
    '- Definition of Done: Keep per-tenant quota lookups under 12 ms p95 with bounded LRU caching.',
    '- ODDs: edge-cache-tuning',
    '- Next Milestone: Maintenance only.',
    '- Lifecycle: Completed (2/2 tasks complete).',
    '',
  ].join('\n');
  await fs.writeFile(path.join(workspaceDir, 'odd', 'roadmap.md'), roadmapContent, 'utf8');

  const skills = [
    ['plan', 'Design a bounded implementation plan before editing files.'],
    ['review', 'Inspect active git diffs for regressions and contract drift.'],
    ['verify-gate', 'Run typecheck, unit tests, and quality checks for the slice.'],
    ['trace-perf', 'Profile p95 request latency and highlight hot paths.'],
    ['refactor-slice', 'Extract focused helpers while preserving all public contracts.'],
  ];
  for (const [slug, desc] of skills) {
    const dir = path.join(workspaceDir, '.agents', 'skills', slug);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'SKILL.md'), `---\nname: ${slug}\ndescription: ${desc}\n---\n\n# /${slug}\n\n${desc}\n`, 'utf8');
  }
}

function buildSeededAppState(workspaceDir) {
  const baseTs = Date.now() - 12 * 60_000;
  const nowTs = Date.now();
  const makeThread = (id, title, offsetMs, items, extra = {}) => ({
    schemaVersion: 1,
    id,
    revision: `rev-${id}`,
    title,
    workspaceId: SEEDED_WORKSPACE_ID,
    provider: 'claude',
    model: 'Automatic',
    effort: 'medium',
    mode: 'agent',
    plan: false,
    status: 'idle',
    isSettled: true,
    hasContent: true,
    createdAtUnixMs: baseTs + offsetMs,
    updatedAtUnixMs: baseTs + offsetMs + 25_000,
    items,
    ...extra,
  });

  return {
    workspaces: [
      { id: SEEDED_WORKSPACE_ID, displayName: 'Quota API', createdAtUnixMs: baseTs, lastOpenedAtUnixMs: nowTs, pinned: true, available: true },
    ],
    paths: { [SEEDED_WORKSPACE_ID]: workspaceDir },
    threads: [
      makeThread(
        SEEDED_THREAD_ID,
        'Daily quotas rollout analysis',
        10_000,
        [
          { id: 'u-prev-1', kind: 'user', text: 'Analyze daily quota refusals, update src/quota.ts with 10% soft burst headroom, and plot tenant telemetry in Show.', createdAtUnixMs: baseTs + 10_000 },
          {
            id: 't-prev-1',
            kind: 'tool',
            toolName: 'kite_show',
            title: 'kite_show',
            status: 'completed',
            streaming: false,
            detail: JSON.stringify({
              pane: 'quota-telemetry',
              title: 'Quota rollout telemetry',
              blocks: [
                { type: 'stats', title: 'Rollout KPIs', items: [] },
                { type: 'chart', title: 'API calls per hour', kind: 'area' },
                { type: 'table', title: 'Top tenants' },
              ],
            }),
            text: 'Updated quota-telemetry view in Show Canvas (v2).',
            createdAtUnixMs: baseTs + 20_000,
          },
          { id: 'a-prev-1', kind: 'assistant', text: 'Updated `src/quota.ts` and `src/router.ts` with a 10% soft-burst window and deterministic `Retry-After` headers. Refusals dropped 38% while p95 latency improved to 118 ms. Live charts and tenant headroom are open in Show Canvas.', createdAtUnixMs: baseTs + 35_000 },
          { id: 'u-prev-1b', kind: 'user', text: 'Add edge-case boundary tests at 100% and 112% allowance and confirm the suite passes.', createdAtUnixMs: baseTs + 45_000 },
          {
            id: 't-prev-1b',
            kind: 'tool',
            toolName: 'run_command',
            title: 'npx vitest run src/quota.test.ts',
            status: 'completed',
            streaming: false,
            text: 'PASS  src/quota.test.ts (14 tests, 118 ms) · PASS  src/router.test.ts (9 tests, 64 ms)',
            createdAtUnixMs: baseTs + 52_000,
          },
          { id: 'a-prev-1b', kind: 'assistant', text: 'Added boundary fixtures for soft-burst headroom (`200`) and hard cutoff (`429` with `Retry-After: 1800`). All 23 unit tests pass with zero regressions.', createdAtUnixMs: baseTs + 60_000 },
        ],
        {
          lastTurnAtUnixMs: nowTs - 15_000,
          subagentRuns: [
            {
              subagentId: 'ag-worker-1',
              childThreadId: 'sub-thread-router',
              typeName: 'worker',
              role: 'Router Patch Worker',
              swarmMemberName: 'router-worker',
              provider: 'claude',
              model: 'Sonnet 4.5',
              workspaceMode: 'share',
              branchName: 'feat/quota-rollout',
              status: 'running',
              stepCount: 4,
              latestActivity: 'Updating Retry-After response headers in src/router.ts',
              prompt: 'Harden Retry-After headers and soft-burst warning metadata.',
              startedAtUnixMs: nowTs - 74_000,
              updatedAtUnixMs: nowTs - 1_500,
            },
            {
              subagentId: 'ag-worker-2',
              childThreadId: 'sub-thread-gate',
              typeName: 'verifier',
              role: 'Staging Gate Verifier',
              swarmMemberName: 'gate-verifier',
              provider: 'codex',
              model: 'GPT-5.3',
              workspaceMode: 'inherit',
              branchName: 'feat/quota-rollout',
              status: 'waiting',
              stepCount: 3,
              latestActivity: 'Waiting for approval to run staging 429 dry-run',
              prompt: 'Verify staging 429 cutoff under Growth tier burst traffic.',
              startedAtUnixMs: nowTs - 39_000,
              updatedAtUnixMs: nowTs - 2_000,
            },
            {
              subagentId: 'ag-worker-3',
              childThreadId: 'sub-thread-audit',
              typeName: 'reviewer',
              role: 'Schema Contract Audit',
              swarmMemberName: 'contract-audit',
              provider: 'antigravity',
              model: 'Gemini Pro',
              workspaceMode: 'inherit',
              branchName: 'feat/quota-rollout',
              status: 'completed',
              stepCount: 5,
              latestActivity: 'Verified RFC 9110 header serialization across plans',
              prompt: 'Audit QuotaDecision contract across handlers and tests.',
              startedAtUnixMs: nowTs - 180_000,
              updatedAtUnixMs: nowTs - 90_000,
              completedAtUnixMs: nowTs - 90_000,
            },
          ],
        }
      ),
      makeThread('thread-rate-tests', 'Sliding window edge-case tests', 5_000, [
        { id: 'u-prev-2', kind: 'user', text: 'Verify boundary behavior when requests hit 100% and 110% of daily tenant allowance.', createdAtUnixMs: baseTs + 5_000 },
        { id: 'a-prev-2', kind: 'assistant', text: 'Added boundary fixtures for soft-burst warning headers and exact HTTP 429 cutoff across Enterprise, Growth, and Starter plans.', createdAtUnixMs: baseTs + 18_000 },
      ], {
        status: 'needs_approval',
        isSettled: false,
        pendingApproval: {
          requestId: 'appr-staging-429',
          toolName: 'Approve staging 429 enforcement dry-run',
          kind: 'command',
          reason: 'Runs npm run test:load -- --env=staging against quota-api.',
        },
      }),
      makeThread('thread-telemetry-metrics', 'Sliding window telemetry refactor', 7_000, [
        { id: 'u-prev-5', kind: 'user', text: 'Wire sliding window refusal rate metrics into the telemetry pipeline and update src/metrics.ts.', createdAtUnixMs: baseTs + 7_000 },
        { id: 'a-prev-5', kind: 'assistant', text: 'Streaming histogram buckets into src/metrics.ts and verifying p95 latency regression thresholds.', createdAtUnixMs: baseTs + 16_000 },
      ], {
        status: 'running',
        isSettled: false,
        updatedAtUnixMs: nowTs - 12_000,
        subagentRuns: [
          {
            subagentId: 'ag-worker-metrics',
            childThreadId: 'sub-thread-router',
            typeName: 'worker',
            role: 'Metrics Stream Worker',
            swarmMemberName: 'metrics-worker',
            provider: 'claude',
            model: 'Sonnet 4.5',
            workspaceMode: 'share',
            branchName: 'feat/quota-rollout',
            status: 'running',
            stepCount: 3,
            latestActivity: 'Wiring histogram buckets into src/metrics.ts',
            prompt: 'Stream sliding window histogram buckets into src/metrics.ts.',
            startedAtUnixMs: nowTs - 48_000,
            updatedAtUnixMs: nowTs - 1_200,
          },
        ],
      }),
      makeThread('thread-quota-burst-review', 'Soft burst 10% & Retry-After diff', 4_000, [
        { id: 'u-prev-4', kind: 'user', text: 'Prepare final diff review for soft burst window and metrics telemetry.', createdAtUnixMs: baseTs + 4_000 },
        { id: 'a-prev-4', kind: 'assistant', text: 'Auditing changes in src/quota.ts and src/router.ts for RFC 9110 header parity.', createdAtUnixMs: baseTs + 14_000 },
      ], {
        status: 'running',
        unread: true,
        isSettled: false,
        updatedAtUnixMs: nowTs - 18_000,
      }),
      makeThread('thread-router-review', 'Review Retry-After header patch', 2_000, [
        { id: 'u-prev-3', kind: 'user', text: 'Check src/router.ts for header formatting consistency.', createdAtUnixMs: baseTs + 2_000 },
        { id: 'a-prev-3', kind: 'assistant', text: 'Headers emit integer seconds per RFC 9110 and preserve remaining allowance metadata on 200 responses.', createdAtUnixMs: baseTs + 12_000 },
      ], {
        unread: true,
        isSettled: false,
      }),
      makeThread('sub-thread-router', 'Router Patch Worker', 15_000, [
        { id: 'u-sub-1', kind: 'user', text: 'Harden Retry-After headers in src/router.ts', createdAtUnixMs: nowTs - 70_000 },
      ], { parentThreadId: SEEDED_THREAD_ID, status: 'running', isSettled: false, updatedAtUnixMs: nowTs - 1_000 }),
      makeThread('sub-thread-gate', 'Staging Gate Verifier', 16_000, [
        { id: 'u-sub-2', kind: 'user', text: 'Verify staging 429 dry-run', createdAtUnixMs: nowTs - 38_000 },
      ], {
        parentThreadId: 'thread-rate-tests',
        status: 'waiting',
        isSettled: false,
        updatedAtUnixMs: nowTs - 1_500,
      }),
      makeThread('sub-thread-audit', 'Schema Contract Audit', 17_000, [
        { id: 'u-sub-3', kind: 'user', text: 'Audit QuotaDecision contract', createdAtUnixMs: nowTs - 175_000 },
        { id: 'a-sub-3', kind: 'assistant', text: 'All response schemas match.', createdAtUnixMs: nowTs - 90_000 },
      ], { parentThreadId: SEEDED_THREAD_ID, status: 'idle', isSettled: true, updatedAtUnixMs: nowTs - 90_000 }),
    ],
    lastProvider: 'claude',
    revision: 1,
  };
}

function buildSeededTicketsDocument() {
  const nowIso = new Date().toISOString();
  const makeIssue = (id, title, state, oddPath, sourceThreadId, delegate) => ({
    id,
    uuid: `uuid-${id.toLowerCase()}`,
    revision: 1,
    title,
    description: `Preview task for ${title}`,
    state,
    priority: 'high',
    assignee: 'Kite Agent',
    delegate,
    projectId: null,
    parentId: null,
    duplicateOf: null,
    labels: ['quota-api'],
    blocks: [],
    relatedTo: [],
    branch: 'feat/quota-rollout',
    dueDate: null,
    oddPath,
    sourceAgent: delegate,
    sourceThreadId,
    createdAt: nowIso,
    updatedAt: nowIso,
    archivedAt: null,
  });

  return {
    schemaVersion: 1,
    revision: 1,
    issues: [
      makeIssue('TKT-101', 'Add Growth tier load-test fixtures', 'In Progress', 'odd/tasks/quota-rollout-guard.md', SEEDED_THREAD_ID, 'Claude Code'),
      makeIssue('TKT-102', 'Configure staging 429 alert rules', 'To Do', 'odd/tasks/quota-rollout-guard.md', 'thread-rate-tests', 'Codex'),
      makeIssue('TKT-103', 'Publish tenant telemetry Show view', 'Done', 'odd/tasks/edge-cache-tuning.md', 'thread-router-review', 'Antigravity'),
    ],
    projects: [],
    labels: [],
    comments: [],
    history: [],
    connections: [],
  };
}

export async function setupPreviewSandbox(sandbox) {
  await prepareFakeDriverSandbox(sandbox, { rules: [] });
  await seedOddSpecsAndSkills(sandbox.workspaceDir);
  initSeededGitRepo(sandbox.workspaceDir);

  const seededState = JSON.stringify(buildSeededAppState(sandbox.workspaceDir));
  const seededTickets = JSON.stringify(buildSeededTicketsDocument(), null, 2);
  for (const folder of ['Kite Code Dev', 'Kite Code']) {
    const dir = path.join(sandbox.appDataDir, folder);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'state.json'), seededState, 'utf8');
    await fs.writeFile(path.join(dir, 'tickets.json'), seededTickets, 'utf8');
    await fs.writeFile(path.join(dir, 'routines.json'), '[]', 'utf8');
  }

  const cleanCatalogDir = path.join(sandbox.rootDir, 'clean-catalog');
  buildTemplateCatalog({ outDir: cleanCatalogDir, previewsDir: null });
  sandbox.cleanCatalogFileUrl = pathToFileURL(path.join(cleanCatalogDir, 'catalog.json')).href;
}

export async function seedLiveModHostAndStores(page, workspaceDir = '') {
  await page.evaluate(async ({ wsId, threadId, wsPath }) => {
    const now = Date.now();
    const { batchPublishModHostSlices } = await import('/src/lib/mods/modHostContext.ts');
    const payload = {
      quotas: {
        lowestRemainingPct: 78, summaryPct: 78, statusTone: 'ok', activeLabel: 'Claude 78%', resetLabel: '2h 15m', resetAtMs: now + 135 * 60_000,
        providers: [
          { providerId: 'claude', label: 'Claude Code', remainingPct: 78, tone: 'ok', resetLabel: '2h 15m' },
          { providerId: 'codex', label: 'Codex', remainingPct: 86, tone: 'ok', resetLabel: '4h 10m' },
          { providerId: 'antigravity', label: 'Antigravity', remainingPct: 92, tone: 'ok', resetLabel: '6h 00m' },
        ],
        updatedAtMs: now,
      },
      oddSpecs: [
        { slug: 'quota-rollout-guard', title: 'Quota Rollout Guard & Soft Burst', relativePath: 'odd/tasks/quota-rollout-guard.md', completedTasks: 3, totalTasks: 5, pendingTasks: 2, progressPct: 60, nextTaskLabel: 'T4: Add load-test fixtures for Growth tier' },
        { slug: 'workspace-telemetry-hud', title: 'Workspace Telemetry HUD Polish', relativePath: 'odd/tasks/workspace-telemetry-hud.md', completedTasks: 1, totalTasks: 3, pendingTasks: 2, progressPct: 33, nextTaskLabel: 'T2: Render compact telemetry pills' },
        { slug: 'edge-cache-tuning', title: 'Edge Cache Invalidation Baseline', relativePath: 'odd/tasks/edge-cache-tuning.md', completedTasks: 2, totalTasks: 2, pendingTasks: 0, progressPct: 100 },
      ],
      tasks: {
        pendingCount: 4, inProgressCount: 2, completedCount: 6, totalCount: 12, activeTaskTitle: 'Add load-test fixtures for Growth tier',
        items: [
          { id: 't-1', title: 'Add load-test fixtures for Growth tier', status: 'in_progress', workspaceId: wsId },
          { id: 't-2', title: 'Roll out staging 429 alert rules', status: 'pending', workspaceId: wsId },
          { id: 't-3', title: 'Render compact telemetry pills', status: 'pending', workspaceId: wsId },
        ],
      },
      skills: [
        { id: 'plan', name: 'plan', trigger: '/plan', description: 'Design bounded implementation plan' },
        { id: 'review', name: 'review', trigger: '/review', description: 'Audit active git diffs' },
        { id: 'verify-gate', name: 'verify-gate', trigger: '/verify-gate', description: 'Run quality gate checks' },
        { id: 'trace-perf', name: 'trace-perf', trigger: '/trace-perf', description: 'Inspect p95 latency traces' },
        { id: 'refactor-slice', name: 'refactor-slice', trigger: '/refactor-slice', description: 'Extract clean modules' },
      ],
      git: {
        workspaceId: wsId, workspaceName: 'Quota API', branch: 'feat/quota-rollout', ahead: 2, behind: 0, changedCount: 4,
        modifiedFiles: [
          { path: 'src/quota.ts', status: 'M', insertions: 14, deletions: 4 },
          { path: 'src/router.ts', status: 'M', insertions: 11, deletions: 3 },
          { path: 'src/metrics.ts', status: 'A', insertions: 42, deletions: 0 },
          { path: 'odd/tasks/quota-rollout-guard.md', status: 'M', insertions: 6, deletions: 2 },
        ],
        worktrees: [
          { path: wsPath || 'Quota API (main)', branch: 'feat/quota-rollout', isMain: true, dirtyCount: 4 },
          { path: 'quota-loadtest-wt', branch: 'perf/growth-burst', isMain: false, dirtyCount: 1 },
        ],
      },
      agents: [
        { id: 'ag-coord', name: 'Quota Rollout Coordinator', role: 'coordinator', provider: 'claude', model: 'Sonnet 4.5', status: 'running', tool: 'kite_show', threadId, elapsedMs: 148_000, workspaceId: wsId },
        { id: 'ag-worker-1', name: 'Router Patch Worker', role: 'worker', provider: 'claude', model: 'Sonnet 4.5', status: 'running', tool: 'edit_file', threadId: 'thread-telemetry-metrics', parentId: 'ag-coord', elapsedMs: 74_000, workspaceId: wsId },
        { id: 'ag-worker-2', name: 'Staging Gate Verifier', role: 'verifier', provider: 'codex', model: 'GPT-5.3', status: 'needs-you', tool: 'run_command', threadId: 'thread-rate-tests', parentId: 'ag-coord', elapsedMs: 39_000, workspaceId: wsId },
        { id: 'ag-worker-3', name: 'Schema Contract Audit', role: 'reviewer', provider: 'antigravity', model: 'Gemini Pro', status: 'completed', threadId: 'thread-router-review', parentId: 'ag-coord', elapsedMs: 52_000, workspaceId: wsId },
      ],
      asks: [
        { id: 'ask-appr-1', kind: 'approval', title: 'Approve staging 429 enforcement dry-run', summary: 'Runs npm run test:load -- --env=staging against quota-api.', threadId, threadTitle: 'Daily quotas rollout analysis', agentId: 'ag-worker-2', workspaceId: wsId, createdAtMs: now - 90_000, urgent: true },
        { id: 'ask-show-2', kind: 'show-question', title: 'Pick Growth tier burst policy', summary: 'Soft burst (10% headroom) vs strict 429 cutoff.', threadId, threadTitle: 'Daily quotas rollout analysis', agentId: 'ag-coord', workspaceId: wsId, createdAtMs: now - 45_000, urgent: false },
      ],
      threads: [
        { id: threadId, title: 'Daily quotas rollout analysis', workspaceId: wsId, status: 'running', isActive: true, contextPct: 42, updatedAtMs: now },
        { id: 'thread-telemetry-metrics', title: 'Sliding window telemetry refactor', workspaceId: wsId, status: 'running', isActive: false, contextPct: 61, updatedAtMs: now - 12_000 },
        { id: 'thread-rate-tests', title: 'Sliding window edge-case tests', workspaceId: wsId, status: 'needs-you', needsYou: true, contextPct: 82, updatedAtMs: now - 60_000 },
        { id: 'thread-quota-burst-review', title: 'Soft burst 10% & Retry-After diff', workspaceId: wsId, status: 'running', isActive: true, contextPct: 54, updatedAtMs: now - 18_000 },
        { id: 'thread-router-review', title: 'Review Retry-After header patch', workspaceId: wsId, status: 'completed', contextPct: 44, updatedAtMs: now - 180_000 },
      ],
      ports: [
        { port: 3000, host: '127.0.0.1', url: 'http://127.0.0.1:3000', processName: 'node', pid: 4820, workspaceId: wsId, label: 'Quota API Gateway', source: 'terminal' },
        { port: 5173, host: '127.0.0.1', url: 'http://127.0.0.1:5173', processName: 'vite', pid: 5104, workspaceId: wsId, label: 'Tenant Dashboard', source: 'terminal' },
        { port: 8080, host: '127.0.0.1', url: 'http://127.0.0.1:8080', processName: 'metrics', pid: 5291, workspaceId: wsId, label: 'Prometheus Exporter', source: 'sidecar' },
      ],
      session: { workspaceId: wsId, workspaceName: 'Quota API', activeThreadId: threadId, activeThreadTitle: 'Daily quotas rollout analysis', effectiveMode: 'chat', elapsedMinutes: 42, elapsedLabel: '42m', startedAtMs: now - 42 * 60_000 },
      mcp: {
        servers: [
          { id: 'github', name: 'github', transport: 'http', status: 'connected', toolCount: 14, providers: ['claude', 'codex'], latencyMs: 42 },
          { id: 'context7', name: 'context7', transport: 'http', status: 'connected', toolCount: 2, providers: ['claude', 'antigravity'], latencyMs: 31 },
          { id: 'filesystem', name: 'filesystem', transport: 'stdio', status: 'connected', toolCount: 11, providers: ['claude'], latencyMs: 12 },
          { id: 'stripe', name: 'stripe', transport: 'http', status: 'needs_config', toolCount: 8, providers: ['claude'], lastError: null, latencyMs: null },
        ],
        totalCount: 4,
        readyCount: 3,
        needsConfigCount: 1,
        errorCount: 0,
        updatedAtMs: now,
      },
      context: {
        usedTokens: 84_000,
        maxTokens: 200_000,
        occupancyPct: 42,
        savedTokens: 37_800,
        savedPct: 31,
        activeThreadId: threadId,
        updatedAtMs: now,
      },
    };
    batchPublishModHostSlices(payload);
    if (window.__kitePreviewSliceTimer) window.clearInterval(window.__kitePreviewSliceTimer);
    window.__kitePreviewSliceTimer = window.setInterval(() => batchPublishModHostSlices(payload), 250);
  }, { wsId: SEEDED_WORKSPACE_ID, threadId: SEEDED_THREAD_ID, wsPath: workspaceDir });
}

export async function installQuotaMockAndSeedScratchpad(page) {
  await page.evaluate(async ({ wsId }) => {
    const nowMs = Date.now();
    const reset2h = new Date(nowMs + 135 * 60_000).toISOString();
    const reset4h = new Date(nowMs + 250 * 60_000).toISOString();
    const reset6h = new Date(nowMs + 360 * 60_000).toISOString();
    const mockAuthBootstrap = {
      user: { id: 'kite-builder', name: 'Kite Builder', email: 'builder@kitecode.local' },
      subscriptionTier: 'pro',
    };
    const mockQuotas = {
      claude: {
        providerId: 'claude', displayName: 'Claude Code', isAvailable: true, isAuth: true,
        primaryUsagePercent: 22, primaryRemainingPercent: 78, primaryResetAt: reset2h, timeUntilResetMs: 135 * 60_000,
        windows: [
          { name: '5h Session', usagePercent: 22, remainingFraction: 0.78, resetsAt: reset2h, timeUntilResetMs: 135 * 60_000, isExhausted: false },
          { name: 'Weekly', usagePercent: 16, remainingFraction: 0.84, resetsAt: reset6h, timeUntilResetMs: 360 * 60_000, isExhausted: false },
        ],
        metadata: { planName: 'Max 5x' }, lastUpdatedMs: nowMs, error: null,
      },
      codex: {
        providerId: 'codex', displayName: 'Codex', isAvailable: true, isAuth: true,
        primaryUsagePercent: 14, primaryRemainingPercent: 86, primaryResetAt: reset4h, timeUntilResetMs: 250 * 60_000,
        windows: [
          { name: '5h Window', usagePercent: 14, remainingFraction: 0.86, resetsAt: reset4h, timeUntilResetMs: 250 * 60_000, isExhausted: false },
        ],
        metadata: { planName: 'Pro' }, lastUpdatedMs: nowMs, error: null,
      },
      antigravity: {
        providerId: 'antigravity', displayName: 'Antigravity', isAvailable: true, isAuth: true,
        primaryUsagePercent: 8, primaryRemainingPercent: 92, primaryResetAt: reset6h, timeUntilResetMs: 360 * 60_000,
        windows: [
          { name: 'Daily', usagePercent: 8, remainingFraction: 0.92, resetsAt: reset6h, timeUntilResetMs: 360 * 60_000, isExhausted: false },
        ],
        metadata: { planName: 'AI Pro' }, lastUpdatedMs: nowMs, error: null,
      },
    };

    const mockSubagentRuns = {
      ok: true,
      totalCount: 3,
      activeCount: 1,
      waitingCount: 1,
      historyCount: 1,
      sessionStartedAtMs: nowMs - 120_000,
      runs: [
        {
          threadId: 'show-thread-alpha',
          threadTitle: 'Daily quotas rollout analysis',
          workspaceId: wsId,
          parentProvider: 'claude',
          parentModel: 'Sonnet 4.5',
          swarmId: 'swarm-quota-rollout',
          hasPendingApproval: false,
          run: {
            subagentId: 'ag-worker-1',
            childThreadId: 'sub-thread-router',
            typeName: 'worker',
            role: 'Router Patch Worker',
            swarmMemberName: 'router-worker',
            provider: 'claude',
            model: 'Sonnet 4.5',
            workspaceMode: 'share',
            branchName: 'feat/quota-rollout',
            status: 'running',
            stepCount: 4,
            latestActivity: 'Updating Retry-After response headers in src/router.ts',
            prompt: 'Harden Retry-After headers and soft-burst warning metadata.',
            startedAtUnixMs: nowMs - 74_000,
            updatedAtUnixMs: nowMs - 1_500,
          },
        },
        {
          threadId: 'thread-rate-tests',
          threadTitle: 'Sliding window edge-case tests',
          workspaceId: wsId,
          parentProvider: 'codex',
          parentModel: 'GPT-5.3',
          swarmId: 'swarm-quota-rollout',
          hasPendingApproval: true,
          run: {
            subagentId: 'ag-worker-2',
            childThreadId: 'sub-thread-gate',
            typeName: 'verifier',
            role: 'Staging Gate Verifier',
            swarmMemberName: 'gate-verifier',
            provider: 'codex',
            model: 'GPT-5.3',
            workspaceMode: 'inherit',
            branchName: 'feat/quota-rollout',
            status: 'waiting',
            stepCount: 3,
            latestActivity: 'Waiting for approval to run staging 429 dry-run',
            prompt: 'Verify staging 429 cutoff under Growth tier burst traffic.',
            startedAtUnixMs: nowMs - 39_000,
            updatedAtUnixMs: nowMs - 2_000,
          },
        },
        {
          threadId: 'thread-router-review',
          threadTitle: 'Review Retry-After header patch',
          workspaceId: wsId,
          parentProvider: 'antigravity',
          parentModel: 'Gemini Pro',
          swarmId: 'swarm-quota-rollout',
          hasPendingApproval: false,
          run: {
            subagentId: 'ag-worker-3',
            childThreadId: 'sub-thread-audit',
            typeName: 'reviewer',
            role: 'Schema Contract Audit',
            swarmMemberName: 'contract-audit',
            provider: 'antigravity',
            model: 'Gemini Pro',
            workspaceMode: 'inherit',
            branchName: 'feat/quota-rollout',
            status: 'completed',
            stepCount: 5,
            latestActivity: 'Verified RFC 9110 header serialization across plans',
            prompt: 'Audit QuotaDecision contract across handlers and tests.',
            startedAtUnixMs: nowMs - 180_000,
            updatedAtUnixMs: nowMs - 90_000,
            completedAtUnixMs: nowMs - 90_000,
          },
        },
      ],
    };

    const mockMcpServers = {
      allServers: [
        { id: 'github', name: 'github', provider: 'claude', transport: 'http', url: 'https://api.githubcopilot.com/mcp/', status: 'connected', enabled: true, toolCount: 14, latencyMs: 42 },
        { id: 'context7', name: 'context7', provider: 'claude', transport: 'http', url: 'https://mcp.context7.com/mcp', status: 'connected', enabled: true, toolCount: 2, latencyMs: 31 },
        { id: 'filesystem', name: 'filesystem', provider: 'claude', transport: 'stdio', command: 'npx @modelcontextprotocol/server-filesystem', status: 'connected', enabled: true, toolCount: 11, latencyMs: 12 },
        { id: 'stripe', name: 'stripe', provider: 'claude', transport: 'http', url: 'https://mcp.stripe.com', status: 'needs_config', enabled: true, toolCount: 8 },
      ],
    };

    const mockContextMonitor = {
      ok: true,
      session: {
        requests: 18,
        raw_tokens: 121_800,
        compressed_tokens: 84_000,
        tokens_saved: 37_800,
        savings_percent: 31,
        cache_hits: 17,
        cache_hit_rate: 94,
        estimated_usd_saved: 0.42,
      },
      lifetime: {
        requests: 142,
        raw_tokens: 980_000,
        compressed_tokens: 676_200,
        tokens_saved: 303_800,
        savings_percent: 31,
        cache_hits: 133,
        cache_hit_rate: 94,
        estimated_usd_saved: 3.18,
      },
      agents: [],
    };

    const mockCtxEconomyConfig = {
      ok: true,
      config: {
        enabled: true,
        shadow: false,
        loop_guard: 'on',
        loop_guard_level: 'default',
        loop_guard_nudges: 0,
        env_facts: 'on',
        env_facts_propose_every: 5,
        env_facts_max_facts: 12,
        env_facts_max_tokens: 400,
        tool_prune: 'auto',
        tool_prune_evidence: 3,
        tool_prune_min_sessions: 2,
        tool_prune_sessions: 5,
        tool_prune_quiet_minutes: 10,
        history_import: true,
      },
    };

    const internals = window.__TAURI_INTERNALS__;
    if (!window.__kitePreviewQuotaHooked) {
      const origFetch = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const rawUrl = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input || '');
        try {
          const u = new URL(rawUrl, window.location.href);
          if (u.hostname === 'ipc.localhost' || u.protocol === 'ipc:') {
            const cmdName = decodeURIComponent(u.pathname.replace(/^\/+/, ''));
            if (cmdName === 'auth_bootstrap') {
              return new Response(JSON.stringify(mockAuthBootstrap), {
                status: 200,
                headers: { 'content-type': 'application/json', 'Tauri-Response': 'ok' },
              });
            }
            if (cmdName === 'get_subscription_quotas') {
              return new Response(JSON.stringify(mockQuotas), {
                status: 200,
                headers: { 'content-type': 'application/json', 'Tauri-Response': 'ok' },
              });
            }
            if (cmdName === 'list_all_subagent_runs') {
              return new Response(JSON.stringify(mockSubagentRuns), {
                status: 200,
                headers: { 'content-type': 'application/json', 'Tauri-Response': 'ok' },
              });
            }
            if (cmdName === 'list_provider_mcp_servers') {
              return new Response(JSON.stringify(mockMcpServers), {
                status: 200,
                headers: { 'content-type': 'application/json', 'Tauri-Response': 'ok' },
              });
            }
            if (cmdName === 'fetch_context_monitor' || cmdName === 'refresh_context_monitor') {
              return new Response(JSON.stringify(mockContextMonitor), {
                status: 200,
                headers: { 'content-type': 'application/json', 'Tauri-Response': 'ok' },
              });
            }
            if (cmdName === 'get_ctx_economy_config') {
              return new Response(JSON.stringify(mockCtxEconomyConfig), {
                status: 200,
                headers: { 'content-type': 'application/json', 'Tauri-Response': 'ok' },
              });
            }
          }
        } catch {}
        return origFetch(input, init);
      };
      if (internals && typeof internals.invoke === 'function') {
        const origInvoke = internals.invoke.bind(internals);
        internals.invoke = (cmd, args, options) => {
          if (cmd === 'auth_bootstrap') return Promise.resolve(mockAuthBootstrap);
          if (cmd === 'get_subscription_quotas') return Promise.resolve(mockQuotas);
          if (cmd === 'list_all_subagent_runs') return Promise.resolve(mockSubagentRuns);
          if (cmd === 'list_provider_mcp_servers') return Promise.resolve(mockMcpServers);
          if (cmd === 'fetch_context_monitor' || cmd === 'refresh_context_monitor') return Promise.resolve(mockContextMonitor);
          if (cmd === 'get_ctx_economy_config') return Promise.resolve(mockCtxEconomyConfig);
          return origInvoke(cmd, args, options);
        };
      }
      window.__kitePreviewQuotaHooked = true;
    }

    localStorage.setItem(
      'kite_quota_preferences',
      JSON.stringify({ enabled: true, pinnedProvider: 'claude', autoDetectActive: true, setupVersion: 2, enabledProviders: ['claude', 'codex', 'antigravity'], providerOrder: ['claude', 'codex', 'antigravity'], displayMode: 'percent_remaining' })
    );
    localStorage.setItem('kite_quota_cache', JSON.stringify(mockQuotas));
    window.dispatchEvent(new CustomEvent('kite:quota-preferences-changed'));
    try {
      const { subscriptionQuotaManager } = await import('/src/lib/quota/quotaManager.ts');
      await subscriptionQuotaManager.fetchAll(true);
    } catch {
      // Non-fatal fallback to cached quotas.
    }

    const scratchpadState = {
      activeNoteId: 'note-rollout',
      notes: [
        {
          id: 'note-rollout',
          title: 'Rollout Checklist',
          content: '## Quota Rollout v2\n- [x] Soft burst 10% in `src/quota.ts`\n- [x] Emit `Retry-After` on HTTP 429\n- [ ] Confirm Growth tier alert threshold\n\nKeep p95 latency below **125 ms** during peak traffic.',
          updatedAt: nowMs,
        },
        { id: 'note-slo', title: 'SLO Targets', content: '- p95 < 125ms\n- 429 false-positives: 0%', updatedAt: nowMs - 120_000 },
      ],
      bookmarks: [
        { id: 'bm-1', path: 'src/quota.ts', line: 8, label: 'evaluateDailyQuota', createdAt: nowMs },
        { id: 'bm-2', path: 'src/router.ts', line: 5, label: 'Retry-After 429', createdAt: nowMs },
      ],
    };
    const serialized = JSON.stringify(scratchpadState);
    localStorage.setItem('kite.mod.scratchpad.v1', serialized);
    localStorage.setItem(`kite.mod.scratchpad.v1:${wsId}`, serialized);
    await internals.invoke('write_mod_state', { modId: 'scratchpad', workspaceId: wsId, values: scratchpadState }).catch(() => {});
    await internals.invoke('write_mod_state', { modId: 'scratchpad', workspaceId: null, values: scratchpadState }).catch(() => {});

    const customMacros = [
      {
        id: 'custom-quota-audit',
        title: 'Audit 10% Burst',
        category: 'review',
        template: 'Review {{branch}} in {{workspace}} and validate edge cases in {{file}}.',
      },
    ];
    await internals.invoke('write_mod_state', { modId: 'prompt-deck', workspaceId: wsId, values: { macros: customMacros } }).catch(() => {});
    await internals.invoke('write_mod_state', { modId: 'prompt-deck', workspaceId: null, values: { macros: customMacros } }).catch(() => {});
    await internals.invoke('write_mod_state', { modId: 'scripts-runner', workspaceId: wsId, values: { favorites: ['npm:verify:gate', 'npm:test'] } }).catch(() => {});
  }, { wsId: SEEDED_WORKSPACE_ID });
}

export async function seedFocusTimerRunning(page) {
  await page.evaluate(async () => {
    const now = new Date();
    const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const remainingSeconds = 18 * 60 + 42;
    const runningState = {
      mode: 'pomodoro',
      phase: 'work',
      cycleIndex: 2,
      completedPomodoros: 2,
      workMinutes: 25,
      shortBreakMinutes: 5,
      longBreakMinutes: 15,
      remainingSeconds,
      sprintPhase: 'idle',
      sprintPresetMinutes: 5,
      sprintTotalSeconds: 300,
      sprintRemainingSeconds: 300,
      sprintObjective: 'Quota rollout validation',
      sprintStreak: 3,
      sprintStreakDate: todayKey,
      stopwatchElapsedSeconds: 0,
      laps: [],
      isRunning: true,
      endsAtMs: Date.now() + remainingSeconds * 1000,
      startedAtMs: null,
      lastNotification: null,
    };
    localStorage.setItem('kite.mod.focusTimer.v1', JSON.stringify(runningState));
    const { rehydrateFocusTimerStoreForTests } = await import('/src/components/mods/apps/focusTimerModStore.ts');
    rehydrateFocusTimerStoreForTests();
  });
}

export async function seedShowCanvasViews(page) {
  await page.evaluate(async (threadIds) => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const richBlocks = [
      {
        type: 'stats', title: 'Rollout KPIs',
        items: [
          { label: 'Calls refused', value: '1.2k', delta: '-38%', good: true, spark: [82, 74, 71, 63, 58, 49, 44] },
          { label: 'p95 latency', value: '118 ms', delta: '-17%', good: true, spark: [142, 138, 134, 129, 125, 121, 118] },
          { label: 'Cache hit', value: '96.4%', delta: '+2.8%', good: true, spark: [91, 92.4, 93.8, 94.9, 95.8, 96.4] },
        ],
      },
      {
        type: 'chart', title: 'API calls per hour', kind: 'area', columns: ['hour', 'allowed', 'refused'],
        rows: [['08h', 1240, 140], ['10h', 1510, 110], ['12h', 1680, 92], ['14h', 1890, 74], ['16h', 1760, 61], ['18h', 1940, 48]],
      },
      {
        type: 'table', title: 'Top tenants', columns: ['Org', 'Plan', 'Usage', 'Status'],
        rows: [['Acme Corp', 'Enterprise', 9420, 'Healthy'], ['Northwind', 'Growth', 8110, 'Soft burst'], ['Fabrikam', 'Starter', 4320, 'Healthy']],
      },
      {
        type: 'choice', title: 'Pick Growth tier burst policy',
        prompt: 'Which rate-limit policy should apply to Growth accounts?',
        options: [
          { label: 'Soft burst (10% headroom)', preview: 'Allows short spikes with Retry-After warning' },
          { label: 'Hard 429 cutoff', preview: 'Immediate 429 once daily quota is reached' },
        ],
      },
    ];
    await invoke('show_upsert_view', {
      input: {
        threadId: threadIds[0], pane: 'quota-telemetry', title: 'Quota rollout telemetry (v1)', placement: 'right',
        blocks: [{ type: 'stats', title: 'Baseline KPIs', items: [{ label: 'Calls refused', value: '1.9k', delta: '+4%', good: false, spark: [72, 76, 80, 84, 88] }] }],
      },
    });
    for (const tid of threadIds) {
      await invoke('show_upsert_view', {
        input: {
          threadId: tid, pane: 'quota-telemetry', title: 'Quota rollout telemetry', placement: 'right',
          blocks: richBlocks,
        },
      }).catch(() => {});
    }
  }, [SEEDED_THREAD_ID, 'thread-rate-tests', 'thread-telemetry-metrics', 'default']);
}

export async function applyRegionFocusOverlay(page, selectors, options = {}) {
  const list = Array.isArray(selectors) ? selectors.filter(Boolean) : [selectors].filter(Boolean);
  if (list.length === 0) return;
  const { scrim = true, padding = 8 } = options;
  await page.evaluate(({ sels, showScrim, padPx }) => {
    const existing = document.getElementById('kite-preview-focus-overlay');
    if (existing) existing.remove();

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const sel of sels) {
      for (const el of document.querySelectorAll(sel)) {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        minX = Math.min(minX, r.left);
        minY = Math.min(minY, r.top);
        maxX = Math.max(maxX, r.right);
        maxY = Math.max(maxY, r.bottom);
      }
    }
    if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return;

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = Math.max(2, Math.round(minX - padPx));
    const top = Math.max(2, Math.round(minY - padPx));
    const right = Math.min(vw - 2, Math.round(maxX + padPx));
    const bottom = Math.min(vh - 2, Math.round(maxY + padPx));

    const overlay = document.createElement('div');
    overlay.id = 'kite-preview-focus-overlay';
    overlay.setAttribute('aria-hidden', 'true');
    const shadow = showScrim
      ? '0 0 0 9999px rgba(9, 10, 12, 0.52)'
      : 'none';
    overlay.style.cssText = [
      'position: fixed',
      `left: ${left}px`,
      `top: ${top}px`,
      `width: ${Math.max(12, right - left)}px`,
      `height: ${Math.max(12, bottom - top)}px`,
      'border-radius: 10px',
      'border: 1px solid rgba(255, 255, 255, 0.22)',
      `box-shadow: ${shadow}`,
      'pointer-events: none',
      'z-index: 99999',
    ].join(';');
    document.body.appendChild(overlay);
  }, { sels: list, showScrim: scrim, padPx: padding });
}

export async function applyCaptureLocaleAndAnonymize(page) {
  await page.evaluate(async () => {
    try {
      localStorage.setItem('kite.locale', 'en');
    } catch {}
    try {
      const { setAppLocale } = await import('/src/lib/i18n/core.ts');
      setAppLocale('en');
    } catch {}

    const scrubAccountIdentity = () => {
      for (const el of document.querySelectorAll('.account-row__name')) {
        if (el.textContent !== 'Kite Builder') el.textContent = 'Kite Builder';
      }
      for (const el of document.querySelectorAll('.account-row__avatar')) {
        if (el.textContent !== 'K') el.textContent = 'K';
      }
      for (const el of document.querySelectorAll('.account-row__identity')) {
        if (el.getAttribute('title') !== 'Account & Settings (Kite Builder)') {
          el.setAttribute('title', 'Account & Settings (Kite Builder)');
        }
      }
    };

    scrubAccountIdentity();
    if (!window.__kitePreviewAnonymizerInstalled && document.body) {
      window.__kitePreviewAnonymizerInstalled = true;
      const observer = new MutationObserver(() => {
        scrubAccountIdentity();
      });
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    }
  });
}

export async function clearRegionFocusOverlay(page) {
  await page.evaluate(() => {
    document.getElementById('kite-preview-focus-overlay')?.remove();
  }).catch(() => {});
}

export async function captureWebp(page, outPath, options = {}) {
  const {
    clip,
    clipMode = null,
    clipSelector = null,
    quality = 0.88,
    focusSelectors = null,
    skipScrim = false,
  } = options;
  const isTightPanelClip = clipMode === 'right-dock' || clipMode === 'bottom-drawer';
  const isSidebarClip = clipMode === 'sidebar' || clipMode === 'sidebar-top' || clipMode === 'sidebar-full' || clipMode === 'sidebar-composer';
  if (isSidebarClip && clipSelector) {
    await page.evaluate((rawSel) => {
      const sels = Array.isArray(rawSel) ? rawSel : [rawSel];
      for (const s of sels) {
        if (!s) continue;
        const el = document.querySelector(s);
        if (el instanceof HTMLElement) {
          el.scrollIntoView({ block: 'center', inline: 'nearest' });
          break;
        }
      }
    }, clipSelector).catch(() => {});
    await page.waitForTimeout(120);
  }
  const resolvedClip = clip ?? (clipMode ? await computeRegionClip(page, clipMode, clipSelector) : null);

  if (focusSelectors && !isTightPanelClip) {
    await applyRegionFocusOverlay(page, focusSelectors, { scrim: !skipScrim });
  }
  try {
    await page.evaluate(() => {
      try {
        if (localStorage.getItem('kite.locale') !== 'en') localStorage.setItem('kite.locale', 'en');
      } catch {}
      for (const el of document.querySelectorAll('.account-row__name')) {
        if (el.textContent !== 'Kite Builder') el.textContent = 'Kite Builder';
      }
      for (const el of document.querySelectorAll('.account-row__avatar')) {
        if (el.textContent !== 'K') el.textContent = 'K';
      }
      for (const el of document.querySelectorAll('.account-row__identity')) {
        if (el.getAttribute('title') !== 'Account & Settings (Kite Builder)') {
          el.setAttribute('title', 'Account & Settings (Kite Builder)');
        }
      }
      for (const sel of ['.toast-stack', '.notification-toast', '[data-testid="routine-toast"]', '[data-testid="update-detail-card"]']) {
        for (const el of document.querySelectorAll(sel)) {
          if (el instanceof HTMLElement) el.style.display = 'none';
        }
      }
      return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });

    const pngBuffer = await page.screenshot({
      type: 'png',
      fullPage: false,
      ...(resolvedClip ? { clip: resolvedClip } : {}),
    });
    const encoded = await page.evaluate(
      async ({ b64, q }) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0);
        return { url: canvas.toDataURL('image/webp', q), width: canvas.width, height: canvas.height };
      },
      { b64: pngBuffer.toString('base64'), q: quality }
    );

    const prefix = 'data:image/webp;base64,';
    if (!encoded?.url?.startsWith(prefix)) throw new Error('Chromium canvas failed encoding WebP.');
    const webpBytes = Buffer.from(encoded.url.slice(prefix.length), 'base64');
    if (webpBytes.length < 16 || webpBytes.toString('ascii', 0, 4) !== 'RIFF' || webpBytes.toString('ascii', 8, 12) !== 'WEBP') {
      throw new Error('Encoded WebP buffer failed RIFF/WEBP magic check.');
    }
    await fs.mkdir(path.dirname(outPath), { recursive: true });
    await fs.writeFile(outPath, webpBytes);
    console.log(`[capture-previews] ${path.relative(REPO_ROOT, outPath).replace(/\\/g, '/')} (${encoded.width}x${encoded.height}, ${(webpBytes.length / 1024).toFixed(1)} KB)`);
    return {
      path: outPath,
      bytes: webpBytes.length,
      width: encoded.width,
      height: encoded.height,
      outputWidth: encoded.width,
      outputHeight: encoded.height,
    };
  } finally {
    if (focusSelectors && !isTightPanelClip) {
      await clearRegionFocusOverlay(page);
    }
  }
}

export async function computeRegionClip(page, mode, selector) {
  return page.evaluate(({ m, sel }) => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const clamp = (x, y, w, h) => {
      const cw = Math.max(200, Math.min(Math.round(w), vw));
      const ch = Math.max(160, Math.min(Math.round(h), vh));
      return {
        x: Math.max(0, Math.min(Math.round(x), vw - cw)),
        y: Math.max(0, Math.min(Math.round(y), vh - ch)),
        width: cw,
        height: ch,
      };
    };
    const queryUnionBox = (rawSel) => {
      if (!rawSel) return null;
      const sels = Array.isArray(rawSel) ? rawSel : [rawSel];
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const s of sels) {
        if (!s) continue;
        for (const el of document.querySelectorAll(s)) {
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          minX = Math.min(minX, r.left);
          minY = Math.min(minY, r.top);
          maxX = Math.max(maxX, r.right);
          maxY = Math.max(maxY, r.bottom);
        }
      }
      if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return null;
      return {
        left: minX,
        top: minY,
        right: maxX,
        bottom: maxY,
        width: maxX - minX,
        height: maxY - minY,
      };
    };

    if (m === 'context') {
      return { x: 0, y: 0, width: vw, height: vh };
    }

    if (m === 'right-dock' || m === 'right-dock-tall') {
      const dock =
        (typeof sel === 'string' && document.querySelector(sel)) ||
        document.querySelector('[data-testid="app-browser-sidebar"] .app-browser-sidebar__page') ||
        document.querySelector('[data-testid="app-browser-sidebar"]');
      const dr = dock ? dock.getBoundingClientRect() : null;
      if (dr && dr.width >= 200 && dr.height >= 160) {
        let w = Math.min(640, Math.round(dr.width), vw - Math.max(0, Math.round(dr.left)));
        let h = Math.round((w * 10) / 16);
        if (h > dr.height) {
          h = Math.round(dr.height);
          w = Math.min(640, Math.round(dr.width), Math.round((h * 16) / 10));
        }
        const x = Math.max(Math.round(dr.left), vw - w);
        return clamp(x, dr.top, w, h);
      }
      return { x: 0, y: 0, width: vw, height: vh };
    }

    const computeHorizontalBandClip = (tr, padX, resolveY, fallbackX = vw / 2) => {
      const minW = tr ? Math.ceil(tr.width + padX) : 640;
      const clipW = Math.min(vw, Math.max(640, minW));
      const clipH = Math.min(vh, Math.round((clipW * 10) / 16));
      let x = tr ? tr.left + tr.width / 2 - clipW / 2 : fallbackX - clipW / 2;
      if (tr) {
        if (x > tr.left - 28) x = tr.left - 28;
        if (x + clipW < tr.right + 28) x = tr.right + 28 - clipW;
      }
      return clamp(x, resolveY(clipH), clipW, clipH);
    };

    if (m === 'titlebar') {
      const tr = queryUnionBox(sel || ['.titlebar-mod-popover', '[data-testid="titlebar-mod-pills"]']);
      return computeHorizontalBandClip(tr, 64, () => 0, vw);
    }

    if (m === 'bottom-drawer') {
      const drawer =
        (typeof sel === 'string' && document.querySelector(sel)) ||
        document.querySelector('[data-testid="bottom-drawer"], .bottom-drawer');
      const dr = drawer ? drawer.getBoundingClientRect() : null;
      if (dr && dr.width >= 200 && dr.height >= 160) {
        let w = Math.min(640, Math.round(dr.width));
        let h = Math.round((w * 10) / 16);
        if (h > dr.height) {
          h = Math.round(dr.height);
          w = Math.min(Math.round(dr.width), Math.round((h * 16) / 10));
        }
        const centerX = dr.left + dr.width / 2;
        return clamp(centerX - w / 2, dr.bottom - h, w, h);
      }
      return { x: 0, y: 0, width: vw, height: vh };
    }

    if (m === 'sidebar' || m === 'sidebar-top' || m === 'sidebar-full' || m === 'sidebar-composer') {
      const tr = queryUnionBox(sel || '[data-testid="sidebar-mod-strip"]');
      const clipW = Math.min(560, vw);
      const clipH = Math.min(350, Math.round((clipW * 10) / 16), vh);
      const centerY = tr ? tr.top + tr.height / 2 : vh / 2;
      return clamp(0, centerY - clipH / 2, clipW, clipH);
    }

    if (m === 'status-bar') {
      const tr = queryUnionBox(sel || '[data-testid="workspace-status-bar"]');
      return computeHorizontalBandClip(tr, 72, (clipH) => vh - clipH);
    }

    if (m === 'composer') {
      const tr = queryUnionBox(sel || '[data-testid="composer-mod-toolbar"]');
      const composerBox = queryUnionBox('.chat-composer, [data-testid="chat-composer"]');
      const targetBottom = composerBox ? composerBox.bottom + 24 : vh;
      return computeHorizontalBandClip(tr, 64, (clipH) =>
        Math.min(vh - clipH, Math.round(targetBottom - clipH))
      );
    }

    return { x: 0, y: 0, width: vw, height: vh };
  }, { m: mode, sel: selector || null });
}
