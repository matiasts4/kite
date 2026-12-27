import fsSync from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const LAYOUT_PACK_IDS = [
  'board',
  'plans',
  'threads',
  'workbench',
  'zen',
];

export const CATALOG_MOD_IDS = [
  'browser-annotator',
  'database-explorer',
  'decisions-inbox',
  'git-workbench',
  'interactive-docs',
  'kite-verse',
  'mcp-hub',
  'plan-blueprint-map',
  'quick-notes',
  'services-hub',
  'usage-insights',
];

export const BUILTIN_MOD_SPECS = [
  { id: 'odd-tracker', kind: 'odd-tracker', titleRe: /^ODD Tracker$/i, panelSel: '[data-testid="odd-tracker-summary"]', sideSel: '[data-testid="odd-tracker-sidebar-widget"]', hasStatusBar: true, hasComposer: false },
  { id: 'quotas', kind: 'quotas', titleRe: /Quotas|Cuotas/i, panelSel: '[data-testid="quotas-mode-bars"]', sideSel: '[data-testid="sidebar-mod-strip"]', hasStatusBar: false, hasComposer: false },
  { id: 'skills', kind: 'skills', titleRe: /^Skills$/i, panelSel: '[data-testid="skills-launcher-panel"]', sideSel: '[data-testid="sidebar-mod-strip"]', hasStatusBar: false, hasComposer: true },
  { id: 'project-roadmap', kind: 'project-roadmap', titleRe: /Project Roadmap|Roadmap/i, panelSel: '[data-testid="project-roadmap-panel"], .prm-panel', sideSel: '[data-testid="project-roadmap-sidebar-widget"]', statusChipSel: '[data-testid="project-roadmap-statusbar-pill"]', hasStatusBar: true, hasComposer: false },
];

export const CATALOG_MOD_SPECS = [
  {
    id: 'git-workbench',
    hasRightDock: true,
    sidebarSlot: 'sidebar.mod-dock',
    sidebarWidth: 292,
    statusBarSlot: 'status-bar',
    titleBarSlot: 'titlebar.pill',
    dockTestId: 'git-workbench-dock',
    sideSel: '[data-testid="git-workbench-sidebar"], [data-testid="sidebar-mod-strip"]',
    statusChipSel: '[data-testid="git-workbench-statusbar"]',
  },
  {
    id: 'decisions-inbox',
    hasRightDock: true,
    sidebarSlot: 'sidebar.top-bar',
    statusBarSlot: 'status-bar',
    titleBarSlot: 'titlebar.pill',
    dockTestId: 'decisions-inbox-console',
    sideSel: '[data-testid="decisions-inbox-topbar"], [data-testid="sidebar-top-bar-slot"]',
    statusChipSel: '[data-testid="decisions-inbox-statusbar"]',
  },
  {
    id: 'usage-insights',
    hasRightDock: true,
    sidebarSlot: 'sidebar.mod-dock',
    statusBarSlot: 'status-bar',
    titleBarSlot: 'titlebar.pill',
    dockTestId: 'usage-insights-dock',
    sideSel: '[data-testid="sidebar-mod-strip"]',
  },
  {
    id: 'mcp-hub',
    hasRightDock: true,
    sidebarSlot: null,
    statusBarSlot: 'status-bar',
    titleBarSlot: 'titlebar.pill',
    dockTestId: 'mcp-hub-dock',
    statusChipSel: '[data-testid="mcp-hub-statusbar"]',
    primaryRegion: 'titlebar',
  },
  {
    id: 'quick-notes',
    hasRightDock: true,
    sidebarSlot: 'sidebar.mod-dock',
    statusBarSlot: 'status-bar',
    titleBarSlot: 'titlebar.pill',
    dockTestId: 'mod-quick-notes',
    sideSel: '[data-testid="mod-quick-notes-sidebar"], [data-testid="sidebar-mod-strip"]',
  },
  {
    id: 'services-hub',
    hasRightDock: true,
    sidebarSlot: 'sidebar.mod-dock',
    statusBarSlot: 'status-bar',
    dockTestId: 'services-hub-dock',
    sideSel: '[data-testid="services-hub-sidebar"], [data-testid="sidebar-mod-strip"]',
    statusChipSel: '[data-testid="services-hub-statusbar"]',
  },
  {
    id: 'database-explorer',
    hasRightDock: true,
    sidebarSlot: 'sidebar.mod-dock',
    statusBarSlot: null,
    dockTestId: 'database-explorer-dock',
    sideSel: '[data-testid="database-explorer-sidebar"], [data-testid="sidebar-mod-strip"]',
  },
  {
    id: 'plan-blueprint-map',
    hasRightDock: true,
    sidebarSlot: 'sidebar.mod-dock',
    statusBarSlot: 'status-bar',
    dockTestId: 'plan-blueprint-map-root',
    sideSel: '[data-testid="plan-blueprint-sidebar"], [data-testid="sidebar-mod-strip"]',
    statusChipSel: '[data-testid="plan-blueprint-statusbar"]',
  },
  {
    id: 'interactive-docs',
    hasRightDock: true,
    sidebarSlot: 'sidebar.mod-dock',
    statusBarSlot: null,
    dockTestId: 'interactive-docs-dock',
    sideSel: '[data-testid="sidebar-mod-strip"]',
  },
  {
    id: 'browser-annotator',
    hasRightDock: true,
    sidebarSlot: 'sidebar.mod-dock',
    statusBarSlot: null,
    dockTestId: 'browser-dom-annotator',
    sideSel: '[data-testid="sidebar-mod-strip"]',
  },
  {
    id: 'kite-verse',
    hasRightDock: true,
    sidebarSlot: 'sidebar.mod-dock',
    statusBarSlot: 'status-bar',
    dockTestId: 'mod-kite-verse',
    sideSel: '[data-testid="mod-kite-verse-sidebar"], [data-testid="sidebar-mod-strip"]',
    statusChipSel: '[data-testid="mod-kite-verse-statusbar"]',
  },
];

export async function seedBrowserAnnotatorPreviewPins(page) {
  await page.evaluate(async () => {
    const { clearBrowserDomPins, addBrowserDomPin } = await import('/src/components/views/browser/browserDomAnnotatorStore.ts');
    clearBrowserDomPins();
    addBrowserDomPin({
      xPct: 24,
      yPct: 38,
      selector: 'aside.sidebar > button.sfe-row',
      tagName: 'button',
      note: 'Round active row corners to match native tree (6px)',
      intent: 'fix',
      priority: 'high',
      url: 'http://localhost:1420/app',
    });
    addBrowserDomPin({
      xPct: 68,
      yPct: 22,
      selector: 'header.cs-header > .cs-tabs',
      tagName: 'div',
      note: 'Verify quiet rounded active tab fill clears caption inset',
      intent: 'style',
      priority: 'normal',
      url: 'http://localhost:1420/app',
    });
  }).catch(() => {});
}

export async function installGitWorkbenchPrMock(page) {
  await page.evaluate(() => {
    const mockPrSummary = {
      available: true,
      unavailableReason: null,
      number: 42,
      title: 'feat(quota): add 10% soft burst headroom & Retry-After headers',
      url: 'https://example.invalid/kite/quota-api/pull/42',
      state: 'OPEN',
      headRefName: 'feat/quota-rollout',
      baseRefName: 'main',
      authorLogin: 'kite-builder',
      body: 'Introduces soft burst headroom for Growth tenants and deterministic RFC 9110 Retry-After headers on 429 responses.',
      commentCount: 2,
      reviewThreadCount: 2,
      unresolvedThreadCount: 1,
      checks: [
        { name: 'vitest-unit', status: 'completed', conclusion: 'success', detailsUrl: null },
        { name: 'verify-design', status: 'completed', conclusion: 'success', detailsUrl: null },
        { name: 'staging-load-guard', status: 'completed', conclusion: 'failure', detailsUrl: 'https://example.invalid/kite/quota-api/runs/42' },
      ],
      files: [
        { path: 'src/quota.ts', additions: 14, deletions: 4 },
        { path: 'src/router.ts', additions: 11, deletions: 3 },
        { path: 'src/metrics.ts', additions: 42, deletions: 0 },
      ],
    };

    if (window.__kitePreviewPrHooked) return;
    const origFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const rawUrl = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input || '');
      try {
        const u = new URL(rawUrl, window.location.href);
        if (u.hostname === 'ipc.localhost' || u.protocol === 'ipc:') {
          const cmdName = decodeURIComponent(u.pathname.replace(/^\/+/, ''));
          if (cmdName === 'git_workbench_pr_summary') {
            return new Response(JSON.stringify(mockPrSummary), {
              status: 200,
              headers: { 'content-type': 'application/json', 'Tauri-Response': 'ok' },
            });
          }
        }
      } catch {}
      return origFetch(input, init);
    };

    const internals = window.__TAURI_INTERNALS__;
    if (internals && typeof internals.invoke === 'function') {
      const origInvoke = internals.invoke.bind(internals);
      internals.invoke = (cmd, args, options) => {
        if (cmd === 'git_workbench_pr_summary') return Promise.resolve(mockPrSummary);
        return origInvoke(cmd, args, options);
      };
    }
    window.__kitePreviewPrHooked = true;
  });
}

export async function installPreviewModMocks(page, workspaceDir = '') {
  await page.evaluate((wsPath) => {
    if (window.__kitePreviewAllModsHooked) return;
    const nowMs = Date.now();
    const resolvedWs = wsPath || 'C:/Users/builder/quota-api';

    const mockDbDiscovery = {
      workspacePath: resolvedWs,
      files: [
        { name: 'kite.sqlite', relativePath: 'data/kite.sqlite', engine: 'sqlite', sizeBytes: 4_820_992, modifiedMs: nowMs - 180_000 },
        { name: 'analytics.duckdb', relativePath: 'data/analytics.duckdb', engine: 'duckdb', sizeBytes: 1_940_480, modifiedMs: nowMs - 3_600_000 },
      ],
      connectionHints: [
        { id: 'pg-prod', envKey: 'DATABASE_URL', sourceFile: '.env.local', engine: 'postgres', redactedTarget: 'postgres://***@db.internal:5432/quota_api' },
      ],
    };

    const mockDbSchema = {
      relativePath: 'data/kite.sqlite',
      tables: [
        {
          name: 'observations', kind: 'table', rowCount: 1420, rowCountCapped: false,
          columns: [
            { name: 'id', colType: 'INTEGER', notNull: true, defaultValue: null, isPrimaryKey: true },
            { name: 'topic_key', colType: 'TEXT', notNull: false, defaultValue: null, isPrimaryKey: false },
            { name: 'status', colType: 'TEXT', notNull: true, defaultValue: "'active'", isPrimaryKey: false },
            { name: 'updated_at', colType: 'TEXT', notNull: true, defaultValue: null, isPrimaryKey: false },
          ],
        },
        { name: 'sessions', kind: 'table', rowCount: 84, rowCountCapped: false, columns: [{ name: 'id', colType: 'TEXT', notNull: true, defaultValue: null, isPrimaryKey: true }] },
        { name: 'tool_events', kind: 'table', rowCount: 9102, rowCountCapped: false, columns: [{ name: 'id', colType: 'INTEGER', notNull: true, defaultValue: null, isPrimaryKey: true }] },
        { name: 'threads', kind: 'table', rowCount: 167, rowCountCapped: false, columns: [{ name: 'id', colType: 'TEXT', notNull: true, defaultValue: null, isPrimaryKey: true }] },
      ],
    };

    const mockDbQuery = {
      columns: ['id', 'topic_key', 'status', 'updated_at'],
      rows: [
        [401, 'odd/mods-layouts-full-redesign', 'active', '19:41:08'],
        [400, 'templates/surface-tree', 'verified', '19:22:14'],
        [399, 'quota/soft-burst-rollout', 'active', '18:54:02'],
        [398, 'mcp/stdio-latency-budget', 'archived', '17:19:45'],
      ],
      elapsedMs: 3,
      truncated: false,
      affectedRows: 0,
      readOnly: true,
    };

    const mockServices = {
      workspacePath: resolvedWs,
      services: [
        { id: 'vite-dev', name: 'vite-dev', command: 'npm run dev', runner: 'npm', sourceFile: 'package.json', category: 'dev', status: 'running', pid: 18420, exitCode: null, detectedPorts: [1420], startedAtMs: nowMs - 1_620_000, logCount: 42 },
        { id: 'kite-api', name: 'kite-api', command: 'cargo run --bin quota-api', runner: 'cargo', sourceFile: 'Cargo.toml', category: 'backend', status: 'running', pid: 18491, exitCode: null, detectedPorts: [8787], startedAtMs: nowMs - 1_540_000, logCount: 28 },
        { id: 'mcp-bridge', name: 'mcp-bridge', command: 'node scripts/mcp-bridge.mjs', runner: 'node', sourceFile: 'package.json', category: 'mcp', status: 'running', pid: 18510, exitCode: null, detectedPorts: [9100], startedAtMs: nowMs - 1_410_000, logCount: 15 },
        { id: 'worker-sync', name: 'worker-sync', command: 'npm run sync:once', runner: 'npm', sourceFile: 'package.json', category: 'jobs', status: 'exited', pid: null, exitCode: 0, detectedPorts: [], startedAtMs: null, logCount: 9 },
      ],
    };

    const mockServiceLogs = {
      serviceId: 'vite-dev',
      status: 'running',
      totalLines: 6,
      lines: [
        { tsMs: nowMs - 34_000, stream: 'stdout', text: 'VITE v6.2.1  ready in 284 ms' },
        { tsMs: nowMs - 32_000, stream: 'stdout', text: '-> Local:   http://localhost:1420/' },
        { tsMs: nowMs - 24_000, stream: 'stdout', text: '[hmr] update /src/components/sidebar/sidebar-files-explorer.css' },
        { tsMs: nowMs - 18_000, stream: 'stdout', text: '[proxy] GET /api/catalog/templates 200 (4ms)' },
        { tsMs: nowMs - 11_000, stream: 'stdout', text: '[hmr] update /src/components/mods/widgets/services-hub-mod.css' },
        { tsMs: nowMs - 3_000, stream: 'stdout', text: '[proxy] GET /api/services/health 200 (2ms)' },
      ],
    };

    const mockQuickNotes = {
      modInstalled: true,
      notes: [
        { id: 'qn-1', title: 'Round inset rows across sidebar tree', text: 'Match native FilesTreePanel 6px inset rows inside padded containers.', workspaceId: 'ws-show', targetAgent: 'evolution-architect', status: 'open', source: 'desktop', createdAtUnixMs: nowMs - 180_000, updatedAtUnixMs: nowMs - 180_000 },
        { id: 'qn-2', title: 'Audit MCP startup latency budget', text: 'Measure stdio handshake time across local plugin servers.', workspaceId: 'ws-show', targetAgent: 'evolution-architect', status: 'investigating', source: 'mobile', createdAtUnixMs: nowMs - 3_600_000, updatedAtUnixMs: nowMs - 1_200_000 },
        { id: 'qn-3', title: 'Voice handoff mute hotkey check', text: 'Confirm push-to-talk mute toggles cleanly during TTS playback.', workspaceId: 'ws-show', targetAgent: 'argos', status: 'open', source: 'voice', createdAtUnixMs: nowMs - 10_800_000, updatedAtUnixMs: nowMs - 10_800_000 },
        { id: 'qn-4', title: 'Tighten hairline contrast in matte theme', text: 'Check 1px separator visibility in light mode Marketplace cards.', workspaceId: null, targetAgent: null, status: 'suggested', source: 'desktop', agentFeedback: 'Recommended token: --vl-stroke', createdAtUnixMs: nowMs - 21_600_000, updatedAtUnixMs: nowMs - 7_200_000 },
      ],
      counts: { open: 2, investigating: 1, suggested: 1, done: 0, archived: 0, total: 4 },
    };

    const heatmapDays = [];
    const days = [];
    for (let i = 370; i >= 0; i -= 1) {
      const dt = new Date(nowMs - i * 86_400_000);
      const dayKey = dt.toISOString().slice(0, 10);
      const wave = ((i * 17 + dt.getDay() * 13) % 19) / 19;
      const totalTokens = i % 7 === 0 ? 18_000 : Math.round(35_000 + wave * 195_000);
      const autonomousTokens = Math.round(totalTokens * 0.42);
      const manualTokens = totalTokens - autonomousTokens;
      heatmapDays.push({ day: dayKey, totalTokens, quotaDeltaPct: Number((wave * 8.4).toFixed(1)), autonomousTokens, manualTokens });
      if (i < 182) {
        days.push({
          day: dayKey,
          totalTokens,
          manualTokens,
          autonomousTokens,
          quotaDeltaPct: Number((wave * 8.4).toFixed(1)),
          turnCount: Math.max(2, Math.round(totalTokens / 16_000)),
          byProvider: {
            claude: Math.round(totalTokens * 0.54),
            antigravity: Math.round(totalTokens * 0.31),
            codex: Math.round(totalTokens * 0.15),
          },
        });
      }
    }

    const mockUsageReport = {
      generatedAtMs: nowMs,
      period: '30d',
      providerFilter: 'all',
      originFilter: 'all',
      availableProviders: ['claude', 'antigravity', 'codex'],
      summary: {
        totalTokens: 1_240_000, inputTokens: 820_000, outputTokens: 420_000, cachedTokens: 694_000,
        estimatedCostUsd: 4.82, totalQuotaDeltaPct: 22.4, turnCount: 164, threadCount: 18,
        totalDurationMs: 14_400_000, autonomousTokens: 520_800, autonomousSharePct: 42,
        manualTokens: 719_200, manualSharePct: 58, exactTurnCount: 152, estimatedTurnCount: 12,
        activeDays: 26, cacheHitPct: 91.4, effectiveTokens: 546_000, avgFreshTokensPerTurn: 3_329,
        peakDay: { day: heatmapDays[heatmapDays.length - 3].day, totalTokens: 214_000, manualTokens: 124_000, autonomousTokens: 90_000, quotaDeltaPct: 8.1, turnCount: 24 },
      },
      providers: [
        { provider: 'claude', totalTokens: 669_600, inputTokens: 440_000, outputTokens: 229_600, cachedTokens: 392_000, sharePct: 54, quotaDeltaPct: 12.1, estimatedCostUsd: 2.94, turnCount: 88, threadCount: 10 },
        { provider: 'antigravity', totalTokens: 384_400, inputTokens: 256_000, outputTokens: 128_400, cachedTokens: 218_000, sharePct: 31, quotaDeltaPct: 6.4, estimatedCostUsd: 1.18, turnCount: 51, threadCount: 5 },
        { provider: 'codex', totalTokens: 186_000, inputTokens: 124_000, outputTokens: 62_000, cachedTokens: 84_000, sharePct: 15, quotaDeltaPct: 3.9, estimatedCostUsd: 0.70, turnCount: 25, threadCount: 3 },
      ],
      agents: [],
      threads: [
        { threadId: 'show-thread-alpha', title: 'Daily quotas rollout analysis', workspaceId: 'ws-show', agentId: null, agentName: 'Coordinator', routineId: null, origin: 'manual', provider: 'claude', model: 'claude-sonnet-4', totalTokens: 312_000, inputTokens: 210_000, outputTokens: 102_000, cachedTokens: 240_000, sharePct: 25.2, quotaDeltaPct: 5.4, estimatedCostUsd: 1.42, turnCount: 38, durationMs: 2_800_000, isEstimated: false, firstActiveAtMs: nowMs - 86_400_000, lastActiveAtMs: nowMs - 15_000, heavyReason: null, cacheHitPct: 91.4 },
        { threadId: 'thread-telemetry-metrics', title: 'Sliding window telemetry refactor', workspaceId: 'ws-show', agentId: null, agentName: 'Frontend', routineId: null, origin: 'subagent', provider: 'antigravity', model: 'gemini-2.5-pro', totalTokens: 204_000, inputTokens: 138_000, outputTokens: 66_000, cachedTokens: 152_000, sharePct: 16.5, quotaDeltaPct: 3.8, estimatedCostUsd: 0.64, turnCount: 26, durationMs: 1_900_000, isEstimated: false, firstActiveAtMs: nowMs - 172_800_000, lastActiveAtMs: nowMs - 12_000, heavyReason: null, cacheHitPct: 88.2 },
      ],
      days,
      heatmapDays,
      efficiencyAlerts: [],
    };

    const resolveMock = (cmd) => {
      if (cmd === 'db_explorer_discover') return mockDbDiscovery;
      if (cmd === 'db_explorer_sqlite_schema') return mockDbSchema;
      if (cmd === 'db_explorer_sqlite_query') return mockDbQuery;
      if (cmd === 'services_hub_list') return mockServices;
      if (cmd === 'services_hub_logs') return mockServiceLogs;
      if (cmd === 'list_quick_notes') return mockQuickNotes;
      if (cmd === 'quota_consumption_report') return mockUsageReport;
      return undefined;
    };

    const origFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const rawUrl = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input || '');
      try {
        const u = new URL(rawUrl, window.location.href);
        if (u.hostname === 'ipc.localhost' || u.protocol === 'ipc:') {
          const cmdName = decodeURIComponent(u.pathname.replace(/^\/+/, ''));
          const hit = resolveMock(cmdName);
          if (hit !== undefined) {
            return new Response(JSON.stringify(hit), {
              status: 200,
              headers: { 'content-type': 'application/json', 'Tauri-Response': 'ok' },
            });
          }
        }
      } catch {}
      return origFetch(input, init);
    };

    const internals = window.__TAURI_INTERNALS__;
    if (internals && typeof internals.invoke === 'function') {
      const origInvoke = internals.invoke.bind(internals);
      internals.invoke = (cmd, args, options) => {
        const hit = resolveMock(cmd);
        if (hit !== undefined) return Promise.resolve(hit);
        return origInvoke(cmd, args, options);
      };
    }
    window.__kitePreviewAllModsHooked = true;
  }, workspaceDir);
}

export function seedMultiBranchPreviewRepo(workspaceDir) {
  const runGit = (args) =>
    execFileSync('git', args, { cwd: workspaceDir, stdio: 'ignore', timeout: 15_000, windowsHide: true });
  const srcDir = path.join(workspaceDir, 'src');
  fsSync.rmSync(path.join(workspaceDir, '.git'), { recursive: true, force: true });
  fsSync.mkdirSync(srcDir, { recursive: true });
  fsSync.writeFileSync(path.join(workspaceDir, '.gitignore'), 'Microsoft/\nAppData/\n*.cache\nnode_modules/\n', 'utf8');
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
      'export function evaluateDailyQuota(used: number, limit: number): QuotaDecision {',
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
      'export function handleTenantRequest(orgId: string, used: number, limit: number) {',
      '  const decision = evaluateDailyQuota(used, limit);',
      '  if (!decision.ok) return { status: 429, orgId };',
      '  return { status: 200, orgId, remaining: decision.remaining };',
      '}',
      '',
    ].join('\n'),
    'utf8'
  );

  try {
    runGit(['init', '-b', 'main']);
    runGit(['config', 'user.email', 'builder@kitecode.local']);
    runGit(['config', 'user.name', 'Kite Builder']);
    runGit(['add', '.']);
    runGit(['commit', '-m', 'chore: seed quota service workspace']);

    // Commit 2 on main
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
        'export function evaluateDailyQuota(used: number, limit: number, burstPct = 0.1): QuotaDecision {',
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

    // Feature branch diverging from main
    runGit(['checkout', '-b', 'feat/quota-rollout']);
    fsSync.writeFileSync(
      path.join(srcDir, 'router.ts'),
      [
        "import { evaluateDailyQuota } from './quota';",
        '',
        'export function handleTenantRequest(orgId: string, used: number, limit: number) {',
        '  const d = evaluateDailyQuota(used, limit);',
        '  if (!d.ok) {',
        "    return { status: 429, orgId, headers: { 'Retry-After': String(d.retryAfterSec) } };",
        '  }',
        '  return { status: 200, orgId, remaining: d.remaining, softBurst: d.softBurst };',
        '}',
        '',
      ].join('\n'),
      'utf8'
    );
    runGit(['add', 'src/router.ts']);
    runGit(['commit', '-m', 'feat(router): emit Retry-After headers on 429']);

    // Side branch perf/growth-burst for genuine 3-lane Bezier merge topology
    runGit(['checkout', '-b', 'perf/growth-burst', 'main']);
    fsSync.writeFileSync(
      path.join(srcDir, 'burst.ts'),
      [
        'export function resolveBurstCeiling(limit: number, burstPct = 0.12): number {',
        '  return Math.round(limit * (1 + burstPct));',
        '}',
        '',
      ].join('\n'),
      'utf8'
    );
    runGit(['add', 'src/burst.ts']);
    runGit(['commit', '-m', 'perf(quota): tune 12% soft-burst ceiling']);

    // Continue feature branch with telemetry commit, then merge perf/growth-burst with --no-ff
    runGit(['checkout', 'feat/quota-rollout']);
    fsSync.writeFileSync(
      path.join(srcDir, 'metrics.ts'),
      [
        'export interface QuotaMetricPoint { hour: string; allowed: number; refused: number }',
        '',
        'export function summarizeRefusalRate(points: QuotaMetricPoint[]): number {',
        '  const totals = points.reduce((acc, p) => ({ a: acc.a + p.allowed, r: acc.r + p.refused }), { a: 0, r: 0 });',
        '  const sum = totals.a + totals.r;',
        '  return sum === 0 ? 0 : Number(((totals.r / sum) * 100).toFixed(2));',
        '}',
        '',
      ].join('\n'),
      'utf8'
    );
    runGit(['add', 'src/metrics.ts']);
    runGit(['commit', '-m', 'feat(telemetry): add sliding window metrics helper']);
    runGit(['merge', '--no-ff', 'perf/growth-burst', '-m', "Merge branch 'perf/growth-burst' into feat/quota-rollout"]);

    runGit(['remote', 'add', 'origin', 'https://example.invalid/kite/quota-api.git']);
    runGit(['update-ref', 'refs/remotes/origin/feat/quota-rollout', 'HEAD~2']);
    runGit(['branch', '--set-upstream-to=origin/feat/quota-rollout', 'feat/quota-rollout']);

    const linkedWtDir = path.join(path.dirname(workspaceDir), 'quota-loadtest-wt');
    fsSync.rmSync(linkedWtDir, { recursive: true, force: true });
    runGit(['worktree', 'add', '--detach', linkedWtDir, 'perf/growth-burst']);

    // Leave realistic unstaged modifications for Working Tree node & Review tab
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
        'export function handleTenantRequest(orgId: string, used: number, limit: number) {',
        '  const d = evaluateDailyQuota(used, limit);',
        '  if (!d.ok) {',
        '    return {',
        '      status: 429,',
        '      orgId,',
        "      headers: { 'Retry-After': String(d.retryAfterSec), 'X-Quota-Soft-Burst': 'exhausted' },",
        '    };',
        '  }',
        '  return { status: 200, orgId, remaining: d.remaining, softBurst: d.softBurst };',
        '}',
        '',
      ].join('\n'),
      'utf8'
    );
  } catch {
    // Non-fatal if git is unavailable.
  }
}
