import {
  assertNoHorizontalOverflow,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
} from '../assertions.mjs';
import { switchToSidebarThread } from './thread-helpers.mjs';

export const SEEDED_INLINE_THREAD_ID = 'inline-surfaces-beta';
export const SEEDED_INLINE_THREAD_TITLE = 'Architecture & Rollout Surfaces';

export function buildInlineSurfacesSeededThread(baseTs) {
  const diagramV1 = {
    action: 'show',
    pane: 'arch-flow',
    kind: 'diagram',
    title: 'Request Pipeline Architecture',
    spec: {
      direction: 'LR',
      nodes: [
        { id: 'gw', label: 'API Gateway', kind: 'service', color: 'blue', icon: 'globe' },
        { id: 'auth', label: 'Auth Guard', kind: 'service', color: 'purple', icon: 'shield' },
      ],
      edges: [{ id: 'e1', from: 'gw', to: 'auth', label: 'JWT' }],
    },
  };

  const diagramV2 = {
    action: 'update',
    pane: 'arch-flow',
    kind: 'diagram',
    title: 'Request Pipeline Architecture',
    spec: {
      direction: 'LR',
      groups: [
        { id: 'g-core', label: 'CORE EDGE', color: 'blue' },
        { id: 'g-data', label: 'STORAGE', color: 'green' },
      ],
      nodes: [
        {
          id: 'gw',
          label: 'API Gateway',
          tech: 'HTTP/3 Edge',
          kind: 'service',
          status: 'existing',
          description:
            'Terminates HTTP/3 traffic at the edge, validates JWT signatures, and routes authenticated requests.',
          color: 'blue',
          icon: 'globe',
          group: 'g-core',
          ref: { path: 'src/lib/surfaces/types.ts', line: 1 },
        },
        {
          id: 'auth',
          label: 'Auth Guard',
          tech: 'OIDC + RBAC',
          kind: 'service',
          color: 'purple',
          icon: 'shield',
          group: 'g-core',
        },
        {
          id: 'router',
          label: 'Quota Router',
          tech: 'Token Bucket',
          kind: 'service',
          status: 'existing',
          description:
            'Evaluates per-tenant burst budgets in Redis before forwarding ledger writes to Postgres.',
          color: 'teal',
          icon: 'cpu',
          group: 'g-core',
        },
        {
          id: 'cache',
          label: 'Redis Cache',
          tech: 'Hot Counters',
          kind: 'database',
          color: 'gold',
          icon: 'database',
          group: 'g-data',
        },
        {
          id: 'db',
          label: 'Postgres Primary',
          tech: 'Ledger',
          kind: 'database',
          color: 'green',
          icon: 'database',
          group: 'g-data',
        },
      ],
      edges: [
        { id: 'e1', from: 'gw', to: 'auth', label: 'Verify' },
        { id: 'e2', from: 'auth', to: 'router', label: 'Claims' },
        { id: 'e3', from: 'router', to: 'cache', label: 'Check' },
        { id: 'e4', from: 'router', to: 'db', label: 'Persist', style: 'async' },
      ],
    },
  };

  const chartSpec = {
    action: 'show',
    pane: 'latency-chart',
    kind: 'chart',
    title: 'Edge Latency Distribution (ms)',
    spec: {
      type: 'bar',
      labels: ['US-East', 'EU-West', 'SA-East', 'AP-South'],
      series: [
        { name: 'p50', values: [18, 22, 29, 34], color: 'blue' },
        { name: 'p95', values: [42, 51, 64, 78], color: 'purple' },
      ],
      unit: 'ms',
    },
  };

  const checklistSpec = {
    action: 'show',
    pane: 'rollout-plan',
    kind: 'checklist',
    title: 'Staged Rollout Plan',
    spec: {
      run: 'idle',
      items: [
        { id: 's1', label: 'Run schema validation suite', done: true, status: 'done' },
        {
          id: 's2',
          label: 'Deploy canary to 5% traffic',
          done: false,
          status: 'pending',
          items: [{ id: 's2a', label: 'Verify zero 429 false positives', done: false }],
        },
        { id: 's3', label: 'Promote to 100% production', done: false, status: 'pending' },
      ],
    },
  };

  const reviewSpec = {
    action: 'show',
    pane: 'quota-diff',
    kind: 'review',
    title: 'Review Quota Middleware Patch',
    spec: {
      files: [
        {
          path: 'src/quota/limiter.ts',
          status: 'modified',
          hunks: [
            {
              id: 'h1',
              oldStart: 1,
              newStart: 1,
              lines: [
                '-export function allow(used: number, cap: number) {',
                '-  return used < cap;',
                '+export function allow(used: number, cap: number, burst = 0) {',
                '+  return used < cap + burst;',
                ' }',
              ],
            },
          ],
        },
      ],
    },
  };

  const htmlSpec = {
    action: 'show',
    pane: 'live-probe',
    kind: 'html',
    title: 'Live Quota Headroom Gauge',
    spec: {
      html: [
        '<!doctype html><html><body style="margin:0;padding:16px;font-family:system-ui,sans-serif;background:#0f172a;color:#e2e8f0">',
        '<h3 style="margin:0 0 8px;font-size:14px">Headroom Gauge</h3>',
        '<div style="font-size:24px;font-weight:700;color:#38bdf8">92.4% Available</div>',
        '</body></html>',
      ].join(''),
      height: 132,
    },
  };

  return {
    schemaVersion: 1,
    id: SEEDED_INLINE_THREAD_ID,
    revision: 'rev-inline-1',
    title: SEEDED_INLINE_THREAD_TITLE,
    workspaceId: 'ws-show',
    provider: 'claude',
    model: 'Automatic',
    effort: 'medium',
    mode: 'agent',
    plan: false,
    status: 'idle',
    isSettled: true,
    hasContent: true,
    createdAtUnixMs: baseTs + 30_000,
    updatedAtUnixMs: baseTs + 60_000,
    items: [
      {
        id: 'u-surf-1',
        kind: 'user',
        text: 'Map our request pipeline, edge latency, rollout checklist, middleware patch review, and headroom gauge inline.',
        createdAtUnixMs: baseTs + 30_000,
      },
      {
        id: 't-surf-diag-v1',
        kind: 'tool',
        toolName: 'kite_show',
        title: 'kite_show',
        status: 'completed',
        streaming: false,
        detail: JSON.stringify(diagramV1),
        text: 'Rendered Request Pipeline Architecture v1.',
        createdAtUnixMs: baseTs + 34_000,
      },
      {
        id: 't-surf-diag-v2',
        kind: 'tool',
        toolName: 'kite_show',
        title: 'kite_show',
        status: 'completed',
        streaming: false,
        detail: JSON.stringify(diagramV2),
        text: 'Updated Request Pipeline Architecture to v2.',
        createdAtUnixMs: baseTs + 38_000,
      },
      {
        id: 't-surf-chart',
        kind: 'tool',
        toolName: 'kite_show',
        title: 'kite_show',
        status: 'completed',
        streaming: false,
        detail: JSON.stringify(chartSpec),
        text: 'Rendered Edge Latency Distribution chart.',
        createdAtUnixMs: baseTs + 42_000,
      },
      {
        id: 't-surf-checklist',
        kind: 'tool',
        toolName: 'kite_show',
        title: 'kite_show',
        status: 'completed',
        streaming: false,
        detail: JSON.stringify(checklistSpec),
        text: 'Rendered Staged Rollout Plan checklist.',
        createdAtUnixMs: baseTs + 46_000,
      },
      {
        id: 't-surf-review',
        kind: 'tool',
        toolName: 'kite_show',
        title: 'kite_show',
        status: 'completed',
        streaming: false,
        detail: JSON.stringify(reviewSpec),
        text: 'Rendered Quota Middleware Patch review.',
        createdAtUnixMs: baseTs + 50_000,
      },
      {
        id: 't-surf-html',
        kind: 'tool',
        toolName: 'kite_show',
        title: 'kite_show',
        status: 'completed',
        streaming: false,
        detail: JSON.stringify(htmlSpec),
        text: 'Rendered Live Quota Headroom Gauge.',
        createdAtUnixMs: baseTs + 54_000,
      },
      {
        id: 'a-surf-1',
        kind: 'assistant',
        text: 'All interactive surfaces are now live inline in this conversation.',
        createdAtUnixMs: baseTs + 58_000,
      },
    ],
  };
}

export async function runInlineSurfacesVerification({ page, artifactsDir }) {
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(160);

  // Close RightDock first to prove default `inline` placement does NOT auto-open RightDock
  const dock = page.locator('[data-testid="app-browser-sidebar"]');
  if (await dock.isVisible().catch(() => false)) {
    const toggleBtn = page.locator('[data-testid="side-panel-toggle"]');
    await assertVisibleAndClickableRect(toggleBtn, 'Close RightDock before inline surfaces check');
    await toggleBtn.click();
    await dock.waitFor({ state: 'hidden', timeout: 8_000 });
    await page.waitForTimeout(180);
  }

  await switchToSidebarThread(page, SEEDED_INLINE_THREAD_TITLE);

  // Upsert diagram v1 -> v2 & Myers-diff review via real Rust IPC with omitted placement (defaults to inline)
  const ipcResult = await page.evaluate(async (tid) => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    await invoke('show_upsert_view', {
      input: {
        threadId: tid,
        action: 'show',
        pane: 'arch-flow',
        kind: 'diagram',
        title: 'Request Pipeline Architecture',
        spec: {
          direction: 'LR',
          nodes: [
            { id: 'gw', label: 'API Gateway', kind: 'service', color: 'blue', icon: 'globe' },
            { id: 'auth', label: 'Auth Guard', kind: 'service', color: 'purple', icon: 'shield' },
          ],
          edges: [{ id: 'e1', from: 'gw', to: 'auth', label: 'JWT' }],
        },
      },
    });
    const diagramRes = await invoke('show_upsert_view', {
      input: {
        threadId: tid,
        action: 'update',
        pane: 'arch-flow',
        kind: 'diagram',
        title: 'Request Pipeline Architecture',
        spec: {
          direction: 'LR',
          groups: [
            { id: 'g-core', label: 'CORE EDGE', color: 'blue' },
            { id: 'g-data', label: 'STORAGE', color: 'green' },
          ],
          nodes: [
            {
              id: 'gw',
              label: 'API Gateway',
              tech: 'HTTP/3 Edge',
              kind: 'service',
              status: 'existing',
              description:
                'Terminates HTTP/3 traffic at the edge, validates JWT signatures, and routes authenticated requests.',
              color: 'blue',
              icon: 'globe',
              group: 'g-core',
              ref: { path: 'src/lib/surfaces/types.ts', line: 1 },
            },
            {
              id: 'auth',
              label: 'Auth Guard',
              tech: 'OIDC + RBAC',
              kind: 'service',
              color: 'purple',
              icon: 'shield',
              group: 'g-core',
            },
            {
              id: 'router',
              label: 'Quota Router',
              tech: 'Token Bucket',
              kind: 'service',
              status: 'existing',
              description:
                'Evaluates per-tenant burst budgets in Redis before forwarding ledger writes to Postgres.',
              color: 'teal',
              icon: 'cpu',
              group: 'g-core',
            },
            {
              id: 'cache',
              label: 'Redis Cache',
              tech: 'Hot Counters',
              kind: 'database',
              color: 'gold',
              icon: 'database',
              group: 'g-data',
            },
            {
              id: 'db',
              label: 'Postgres Primary',
              tech: 'Ledger',
              kind: 'database',
              color: 'green',
              icon: 'database',
              group: 'g-data',
            },
          ],
          edges: [
            { id: 'e1', from: 'gw', to: 'auth', label: 'Verify' },
            { id: 'e2', from: 'auth', to: 'router', label: 'Claims' },
            { id: 'e3', from: 'router', to: 'cache', label: 'Check' },
            { id: 'e4', from: 'router', to: 'db', label: 'Persist', style: 'async' },
          ],
        },
      },
    });
    const reviewRes = await invoke('show_upsert_view', {
      input: {
        threadId: tid,
        action: 'show',
        pane: 'quota-diff',
        kind: 'review',
        title: 'Review Quota Middleware Patch',
        spec: {
          files: [
            {
              path: 'src/quota/limiter.ts',
              before: 'export function allow(used: number, cap: number) {\n  return used < cap;\n}\n',
              after:
                'export function allow(used: number, cap: number, burst = 0) {\n  return used < cap + burst;\n}\n',
            },
          ],
        },
      },
    });
    return {
      diagramPlacement: diagramRes?.view?.placement ?? null,
      reviewHunksCount: reviewRes?.view?.surfaceSpec?.files?.[0]?.hunks?.length ?? 0,
    };
  }, SEEDED_INLINE_THREAD_ID);

  if (ipcResult.diagramPlacement !== 'inline') {
    throw new Error(`Expected default unified surface placement 'inline', got ${JSON.stringify(ipcResult)}`);
  }
  if (ipcResult.reviewHunksCount < 1) {
    throw new Error(`Expected Rust Myers diff to synthesize >=1 review hunk, got ${JSON.stringify(ipcResult)}`);
  }

  await page.waitForTimeout(260);
  if (await dock.isVisible().catch(() => false)) {
    throw new Error('Default inline surface upsert unexpectedly auto-opened RightDock');
  }

  // Verify supersede collapse of v1 + live inline mounting of diagram, chart, checklist, review, and sandboxed html
  const supersededRow = page.locator('[data-testid="surface-superseded-row"]').first();
  await supersededRow.waitFor({ state: 'visible', timeout: 8_000 });

  const diagramCard = page.locator('[data-testid="surface-card-diagram"]').first();
  await diagramCard.waitFor({ state: 'visible', timeout: 8_000 });
  await diagramCard.locator('[data-testid="diagram-viewport"]').waitFor({ state: 'visible', timeout: 6_000 });
  await diagramCard.locator('[data-testid="diagram-node-gw"]').waitFor({ state: 'visible', timeout: 6_000 });

  await page.locator('[data-testid="surface-card-chart"]').first().waitFor({ state: 'attached', timeout: 6_000 });
  await page.locator('[data-testid="surface-card-checklist"]').first().waitFor({ state: 'attached', timeout: 6_000 });
  await page.locator('[data-testid="surface-card-review"]').first().waitFor({ state: 'attached', timeout: 6_000 });
  const htmlIframe = page.locator('[data-testid="html-sandbox-iframe"]').first();
  await htmlIframe.waitFor({ state: 'attached', timeout: 6_000 });
  if ((await htmlIframe.getAttribute('sandbox')) !== 'allow-scripts') {
    throw new Error(`Expected html surface iframe sandbox="allow-scripts"`);
  }
  if ((await htmlIframe.getAttribute('referrerpolicy')) !== 'no-referrer') {
    throw new Error(`Expected html surface iframe referrerpolicy="no-referrer"`);
  }

  // Scroll inline diagram into clean view, verify readable initial zoom (>= 80%), open Read-first inspector, and capture 1366x840 screenshot
  await diagramCard.scrollIntoViewIfNeeded();
  await page.waitForTimeout(220);
  const initialZoomText = (await diagramCard.locator('[data-testid="canvas-zoom-label"]').textContent()) || '';
  const initialZoomPct = Number.parseInt(initialZoomText.replace(/[^0-9]/g, ''), 10);
  if (!Number.isFinite(initialZoomPct) || initialZoomPct < 80) {
    throw new Error(`Expected readable initial diagram zoom >= 80%, got "${initialZoomText}"`);
  }

  await diagramCard.locator('[data-testid="diagram-node-gw"]').click();
  const inlineInspector = diagramCard.locator('[data-testid="diagram-inspector"]');
  await inlineInspector.waitFor({ state: 'visible', timeout: 4_000 });
  if ((await inlineInspector.getAttribute('data-inspector-mode')) !== 'inspect') {
    throw new Error('Expected DiagramInspector to open in read-first "inspect" mode');
  }
  await inlineInspector.locator('[data-testid="inspector-node-desc-text"]').waitFor({ state: 'visible', timeout: 3_000 });
  await page.waitForTimeout(180);
  await assertNoHorizontalOverflow(page, 'Inline interactive surfaces in chat (1366x840)', [
    '.chat-thread-frame',
    '[data-testid="surface-card-diagram"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '06a-inline-surfaces-chat-1366x840');

  // Toggle Edit mode inside inspector, then Escape closes inspector cleanly
  await inlineInspector.locator('[data-testid="inspector-edit-btn"]').click();
  if ((await inlineInspector.getAttribute('data-inspector-mode')) !== 'edit') {
    throw new Error('Expected clicking Edit button to switch DiagramInspector into "edit" mode');
  }
  await page.keyboard.press('Escape');
  await inlineInspector.waitFor({ state: 'hidden', timeout: 4_000 });

  // Verify Fit overview + clickable zoom% 100% reset
  await diagramCard.locator('[data-testid="canvas-fit"]').click();
  await page.waitForTimeout(120);
  await diagramCard.locator('[data-testid="canvas-zoom-label"]').click();
  await page.waitForTimeout(120);
  const resetZoomText = (await diagramCard.locator('[data-testid="canvas-zoom-label"]').textContent()) || '';
  if (resetZoomText.trim() !== '100%') {
    throw new Error(`Expected clicking zoom percentage badge to reset zoom to 100%, got "${resetZoomText}"`);
  }

  // Verify Export dropdown opens and closes cleanly on Esc
  await diagramCard.locator('[data-testid="surface-export-btn"]').click();
  const exportMenu = diagramCard.locator('[data-testid="surface-export-menu"]');
  await exportMenu.waitFor({ state: 'visible', timeout: 4_000 });
  await page.keyboard.press('Escape');
  await exportMenu.waitFor({ state: 'hidden', timeout: 4_000 });

  // Double-click diagram node to edit label -> batched changes footer appears -> Discard resets cleanly
  await diagramCard.locator('[data-testid="diagram-node-gw"]').dblclick();
  const renameInput = diagramCard.locator('[data-testid="diagram-rename-input-gw"]');
  await renameInput.waitFor({ state: 'visible', timeout: 4_000 });
  await renameInput.fill('Edge Gateway');
  await renameInput.press('Enter');
  await diagramCard.locator('[data-testid="surface-pending-count"]').waitFor({ state: 'visible', timeout: 4_000 });
  await diagramCard.locator('[data-testid="surface-discard-btn"]').click();
  await diagramCard.locator('[data-testid="surface-pending-count"]').waitFor({ state: 'hidden', timeout: 4_000 });

  // Expand in conversation overlay, zoom in to verify crisp high-DPI rendering + Esc precedence (inspector first, overlay second)
  await diagramCard.locator('[data-testid="surface-expand-btn"]').click();
  const expandedOverlay = page.locator('[data-testid="expanded-surface-overlay"]');
  await expandedOverlay.waitFor({ state: 'visible', timeout: 5_000 });
  await page.locator('[data-testid="surface-expanded-row"]').first().waitFor({ state: 'attached', timeout: 5_000 });
  await page.waitForTimeout(180);
  await expandedOverlay.locator('[data-testid="canvas-zoom-in"]').click();
  await expandedOverlay.locator('[data-testid="canvas-zoom-in"]').click();
  await page.waitForTimeout(160);
  const zoomedText = (await expandedOverlay.locator('[data-testid="canvas-zoom-label"]').textContent()) || '';
  const zoomedPct = Number.parseInt(zoomedText.replace(/[^0-9]/g, ''), 10);
  if (!Number.isFinite(zoomedPct) || zoomedPct < 110) {
    throw new Error(`Expected zoomed expanded diagram >= 110%, got "${zoomedText}"`);
  }
  await expandedOverlay.locator('[data-testid="diagram-node-router"]').click();
  const expandedInspector = expandedOverlay.locator('[data-testid="diagram-inspector"]');
  await expandedInspector.waitFor({ state: 'visible', timeout: 4_000 });
  await page.waitForTimeout(140);
  await assertNoHorizontalOverflow(page, 'Inline surface expanded overlay (1366x840)', [
    '[data-testid="expanded-surface-overlay"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '06b-inline-surface-expanded-1366x840');
  await page.keyboard.press('Escape');
  await expandedInspector.waitFor({ state: 'hidden', timeout: 4_000 });
  if (!(await expandedOverlay.isVisible())) {
    throw new Error('First Escape closed expanded overlay instead of closing DiagramInspector first');
  }
  await page.keyboard.press('Escape');
  await expandedOverlay.waitFor({ state: 'hidden', timeout: 5_000 });

  // Pin to side panel beside chat transcript + Unpin back inline
  await diagramCard.locator('[data-testid="surface-pin-btn"]').click();
  const pinnedPanel = page.locator('[data-testid="pinned-surface-panel"]');
  await pinnedPanel.waitFor({ state: 'visible', timeout: 5_000 });
  await page.locator('[data-testid="surface-pinned-row"]').first().waitFor({ state: 'visible', timeout: 5_000 });
  await page.waitForTimeout(180);
  await assertNoHorizontalOverflow(page, 'Inline surface pinned side panel (1366x840)', [
    '.chat-thread-frame',
    '[data-testid="pinned-surface-panel"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '06c-inline-surface-pinned-1366x840');
  await page.locator('[data-testid="pinned-tab-unpin-arch-flow"]').click();
  await pinnedPanel.waitFor({ state: 'hidden', timeout: 5_000 });
  await diagramCard.waitFor({ state: 'visible', timeout: 5_000 });

  // Compact 960x680 check for native inline surfaces
  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(220);
  await diagramCard.scrollIntoViewIfNeeded();
  await page.waitForTimeout(160);
  await assertNoHorizontalOverflow(page, 'Inline interactive surfaces compact (960x680)', [
    '[data-testid="center-shell-header"]',
    '.chat-thread-frame',
    '[data-testid="surface-card-diagram"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '06d-inline-surfaces-compact-960x680');

  // Verify Agent UI mode IPC round-trip (proactive -> asked -> proactive)
  const modeCheck = await page.evaluate(async () => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const initial = await invoke('show_get_agent_ui_mode');
    await invoke('show_set_agent_ui_mode', { mode: 'asked' });
    const afterSet = await invoke('show_get_agent_ui_mode');
    await invoke('show_set_agent_ui_mode', { mode: initial || 'proactive' });
    const restored = await invoke('show_get_agent_ui_mode');
    return { initial, afterSet, restored };
  });
  if (modeCheck.afterSet !== 'asked' || modeCheck.restored !== (modeCheck.initial || 'proactive')) {
    throw new Error(`Agent UI mode IPC round-trip failed: ${JSON.stringify(modeCheck)}`);
  }

  // Clean up seeded inline thread views
  await page.evaluate(async (tid) => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    await invoke('show_delete_view', { threadId: tid, pane: 'arch-flow' }).catch(() => {});
    await invoke('show_delete_view', { threadId: tid, pane: 'quota-diff' }).catch(() => {});
  }, SEEDED_INLINE_THREAD_ID);
}
