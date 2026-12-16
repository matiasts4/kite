import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAppLocaleForTests, setAppLocale } from '../../lib/i18n';
import {
  batchPublishModHostSlices,
  publishModHostSlice,
  resetModHostStoreForTests,
} from '../../lib/mods/modHostContext';
import {
  MOD_FOCUS_THREAD_EVENT,
  MOD_INSERT_PROMPT_EVENT,
  MOD_OPEN_FILE_EVENT,
  MOD_RESOLVE_APPROVAL_EVENT,
} from '../../lib/mods/modIntentDispatcher';
import type { KiteModManifest, ModDataKey } from '../../lib/mods/modTypes';
import {
  DeclarativeModRenderer,
  resolveModDataValue,
  type ModRuntimeDataContext,
} from './DeclarativeModRenderer';

const SAMPLE_DATA: ModRuntimeDataContext = {
  workspaceName: 'kite',
  workspaceChangedCount: 7,
  agentsTotalCount: 5,
  agentsRunningCount: 2,
  agentsNeedsYouCount: 1,
  threadsTotalCount: 14,
  threadsActiveTitle: 'Shell Layout Polish',
  quotasSummaryPct: 68,
  quotasStatusTone: 'warn',
  quotasActiveLabel: 'Codex 68%',
  tasksPendingCount: 3,
  tasksInProgressCount: 2,
  tasksCompletedCount: 9,
  sessionElapsedLabel: '18m',
  skillsTotalCount: 12,
};

const ALL_WIDGETS_MANIFEST: KiteModManifest = {
  schemaVersion: 1,
  id: 'all-widgets-mod',
  name: 'Workspace Telemetry',
  version: '1.0.0',
  description: 'Full widget test pack',
  author: 'Kite Code',
  minKiteVersion: '0.1.0',
  category: 'telemetry',
  runtimeKind: 'declarative',
  tags: ['telemetry'],
  iconName: 'radar',
  allowedRegions: ['right-dock', 'sidebar', 'status-bar'],
  defaultRegion: 'right-dock',
  dataSources: ['workspace', 'agents', 'quotas', 'tasks', 'skills', 'threads'],
  widgets: [
    {
      id: 'w-metric',
      kind: 'metric-row',
      label: 'Running Agents',
      dataKey: 'agents.runningCount',
      secondaryDataKey: 'workspace.name',
      action: 'panel.open:agents',
    },
    {
      id: 'w-pill',
      kind: 'status-pill',
      label: 'Quota Tone',
      dataKey: 'quotas.statusTone',
      compactInStatusBar: true,
    },
    {
      id: 'w-progress',
      kind: 'progress-meter',
      label: 'Quota Usage',
      dataKey: 'quotas.summaryPct',
      secondaryDataKey: 'quotas.activeLabel',
      tone: 'warn',
      compactInStatusBar: true,
    },
    {
      id: 'w-item',
      kind: 'item-list',
      label: 'Pending Tasks',
      dataKey: 'tasks.pendingCount',
      secondaryDataKey: 'threads.activeTitle',
      compactInStatusBar: true,
    },
    {
      id: 'w-action',
      kind: 'action-bar',
      label: 'Review Diffs',
      action: 'panel.open:diffs',
      actionLabel: 'Open Diffs',
      compactInStatusBar: true,
    },
    {
      id: 'w-callout',
      kind: 'callout',
      label: 'Needs Attention',
      dataKey: 'agents.needsYouCount',
      tone: 'accent',
      action: 'stage.open:command-center',
      actionLabel: 'Command Center',
      compactInStatusBar: false,
    },
  ],
};

describe('DeclarativeModRenderer (S4)', () => {
  beforeEach(() => {
    resetAppLocaleForTests();
    resetModHostStoreForTests();
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('resolves all 15 ModDataKey values deterministically', () => {
    const expected: Record<ModDataKey, string> = {
      'workspace.name': 'kite',
      'workspace.changedCount': '7',
      'agents.totalCount': '5',
      'agents.runningCount': '2',
      'agents.needsYouCount': '1',
      'threads.totalCount': '14',
      'threads.activeTitle': 'Shell Layout Polish',
      'quotas.summaryPct': '68%',
      'quotas.statusTone': 'warn',
      'quotas.activeLabel': 'Codex 68%',
      'tasks.pendingCount': '3',
      'tasks.inProgressCount': '2',
      'tasks.completedCount': '9',
      'session.elapsedLabel': '18m',
      'skills.totalCount': '12',
      'mcp.readyCount': '0',
      'mcp.totalCount': '0',
      'context.occupancyPct': '0%',
      'context.savedPct': '0%',
    };

    for (const [key, val] of Object.entries(expected) as Array<[ModDataKey, string]>) {
      expect(resolveModDataValue(key, SAMPLE_DATA)).toBe(val);
    }

    expect(
      resolveModDataValue('quotas.summaryPct', { ...SAMPLE_DATA, quotasSummaryPct: null })
    ).toBe('N/A');
  });

  it('renders all 6 widget kinds and triggers allowlisted actions in right-dock density', () => {
    const onAction = vi.fn();
    render(
      <DeclarativeModRenderer
        manifest={ALL_WIDGETS_MANIFEST}
        region="right-dock"
        data={SAMPLE_DATA}
        onAction={onAction}
      />
    );

    const card = screen.getByTestId('declarative-mod-all-widgets-mod');
    expect(card.getAttribute('data-mod-region')).toBe('right-dock');

    // Metric row
    fireEvent.click(screen.getByTestId('mod-widget-w-metric'));
    expect(onAction).toHaveBeenCalledWith('panel.open:agents');

    // Progress meter bounds
    const progress = screen.getByRole('progressbar', { name: 'Quota Usage' });
    expect(progress.getAttribute('aria-valuenow')).toBe('68');

    // Action bar & callout actions
    fireEvent.click(screen.getByRole('button', { name: 'Open Diffs' }));
    expect(onAction).toHaveBeenCalledWith('panel.open:diffs');

    fireEvent.click(screen.getByRole('button', { name: 'Command Center' }));
    expect(onAction).toHaveBeenCalledWith('stage.open:command-center');
  });

  it('caps status-bar density to max 3 compactInStatusBar widgets', () => {
    const onAction = vi.fn();
    render(
      <DeclarativeModRenderer
        manifest={ALL_WIDGETS_MANIFEST}
        region="status-bar"
        data={SAMPLE_DATA}
        onAction={onAction}
      />
    );

    const strip = screen.getByTestId('declarative-mod-all-widgets-mod');
    expect(strip.getAttribute('data-mod-region')).toBe('status-bar');
    // w-metric, w-pill, w-progress are the first 3 compactInStatusBar !== false widgets
    expect(screen.getByTestId('mod-widget-w-metric')).toBeTruthy();
    expect(screen.getByTestId('mod-widget-w-pill')).toBeTruthy();
    expect(screen.getByTestId('mod-widget-w-progress')).toBeTruthy();
    expect(screen.queryByTestId('mod-widget-w-item')).toBeNull();
    expect(screen.queryByTestId('mod-widget-w-callout')).toBeNull();
  });

  it('renders isolated Sandboxed capability card for sandboxed-sidecar and sandboxed-mcp mods', () => {
    const onAction = vi.fn();
    const sandboxedManifest: KiteModManifest = {
      ...ALL_WIDGETS_MANIFEST,
      id: 'mcp-bridge-mod',
      name: 'MCP Inspector',
      runtimeKind: 'sandboxed-mcp',
      sandboxRef: {
        mcpServerName: 'kite-dispatch',
        mcpToolName: 'kite_tasks',
      },
      widgets: [
        {
          id: 'open-tasks',
          kind: 'action-bar',
          label: 'Inspect Tasks',
          action: 'panel.open:tasks',
          actionLabel: 'Open Tasks',
        },
      ],
    };

    render(
      <DeclarativeModRenderer
        manifest={sandboxedManifest}
        region="sidebar"
        data={SAMPLE_DATA}
        onAction={onAction}
      />
    );

    expect(screen.getByTestId('mod-sandboxed-badge-mcp-bridge-mod')).toBeTruthy();
    expect(screen.getByTestId('mod-sandbox-card-mcp-bridge-mod')).toBeTruthy();
    expect(screen.getByText('MCP sandbox: kite-dispatch/kite_tasks')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Open Tasks' }));
    expect(onAction).toHaveBeenCalledWith('panel.open:tasks');
  });

  it('wires secondaryDataKey and action click handler on card status-pill widgets', () => {
    const onAction = vi.fn();
    const manifest: KiteModManifest = {
      ...ALL_WIDGETS_MANIFEST,
      id: 'interactive-pill-mod',
      widgets: [
        {
          id: 'tasks-pill',
          kind: 'status-pill',
          label: 'Active Tasks',
          dataKey: 'tasks.inProgressCount',
          secondaryDataKey: 'workspace.name',
          tone: 'ok',
          action: 'panel.open:tasks',
        },
      ],
    };

    render(
      <DeclarativeModRenderer
        manifest={manifest}
        region="sidebar"
        data={SAMPLE_DATA}
        onAction={onAction}
      />
    );

    const pillWidget = screen.getByTestId('mod-widget-tasks-pill');
    expect(pillWidget.tagName).toBe('BUTTON');
    expect(pillWidget.textContent).toContain('Active Tasks');
    expect(pillWidget.textContent).toContain('kite');
    expect(pillWidget.textContent).toContain('2');

    fireEvent.click(pillWidget);
    expect(onAction).toHaveBeenCalledWith('panel.open:tasks');
  });

  it('renders dataKey value cleanly in card action-bar widgets when present', () => {
    const onAction = vi.fn();
    const manifest: KiteModManifest = {
      ...ALL_WIDGETS_MANIFEST,
      id: 'action-bar-data-mod',
      widgets: [
        {
          id: 'files-action',
          kind: 'action-bar',
          label: 'Inspect Files',
          dataKey: 'tasks.completedCount',
          action: 'panel.open:files',
          actionLabel: 'Open Files',
        },
      ],
    };

    render(
      <DeclarativeModRenderer
        manifest={manifest}
        region="right-dock"
        data={SAMPLE_DATA}
        onAction={onAction}
      />
    );

    const actionWidget = screen.getByTestId('mod-widget-files-action');
    expect(actionWidget.textContent).toContain('Inspect Files');
    expect(actionWidget.textContent).toContain('9');
    fireEvent.click(screen.getByRole('button', { name: 'Open Files' }));
    expect(onAction).toHaveBeenCalledWith('panel.open:files');
  });

  it('reads live ModHostContext v2 slices, evaluates showWhen (0px collapse) and dynamic toneRules', () => {
    const v2Manifest: KiteModManifest = {
      ...ALL_WIDGETS_MANIFEST,
      schemaVersion: 2,
      id: 'v2-reactive-mod',
      name: 'Reactive V2',
      widgets: [
        {
          id: 'asks-pill',
          kind: 'status-pill',
          label: 'Pending Asks',
          dataKey: 'agents.needsYouCount',
          tone: 'neutral',
          showWhen: { key: 'asks.length', op: 'gt', value: 0 },
          toneRules: [
            { when: { key: 'asks.length', op: 'gte', value: 2 }, tone: 'danger' },
            { when: { key: 'asks.length', op: 'gt', value: 0 }, tone: 'warn' },
          ],
        },
      ],
    };

    const { container } = render(
      <DeclarativeModRenderer manifest={v2Manifest} region="sidebar" onAction={vi.fn()} />
    );

    // Collapses to null (0px) when all widgets fail showWhen
    expect(container.firstChild).toBeNull();

    act(() => {
      publishModHostSlice('asks', [
        {
          id: 'ask-1',
          kind: 'approval',
          title: 'Run tests',
          threadId: 't-1',
          createdAtMs: 1000,
        },
      ]);
    });

    const pill = screen.getByTestId('mod-widget-asks-pill');
    expect(pill.querySelector('.kite-mod-tone--warn')).not.toBeNull();
    expect(pill.textContent).toContain('1');

    act(() => {
      publishModHostSlice('asks', [
        {
          id: 'ask-1',
          kind: 'approval',
          title: 'Run tests',
          threadId: 't-1',
          createdAtMs: 1000,
        },
        {
          id: 'ask-2',
          kind: 'error',
          title: 'Build error',
          threadId: 't-2',
          createdAtMs: 2000,
        },
      ]);
    });

    expect(screen.getByTestId('mod-widget-asks-pill').querySelector('.kite-mod-tone--danger')).not.toBeNull();
  });

  it('renders collection item-list capped at min(maxItems ?? 6, 8) and dispatches itemAction with explicitUserGesture', () => {
    const fileEvents: Array<{ path?: string }> = [];
    const approvalEvents: Array<{ approvalId?: string; decision?: string }> = [];
    const onFile = (ev: Event) => fileEvents.push((ev as CustomEvent).detail ?? {});
    const onApproval = (ev: Event) => approvalEvents.push((ev as CustomEvent).detail ?? {});
    window.addEventListener(MOD_OPEN_FILE_EVENT, onFile);
    window.addEventListener(MOD_RESOLVE_APPROVAL_EVENT, onApproval);

    try {
      batchPublishModHostSlices({
        oddSpecs: Array.from({ length: 12 }, (_, idx) => ({
          id: `spec-${idx + 1}`,
          slug: `spec-${idx + 1}`,
          title: `Feature Spec ${idx + 1}`,
          relativePath: `odd/tasks/spec-${idx + 1}.md`,
          totalTasks: 4,
          completedTasks: 2,
          pendingTasks: 2,
          progressPct: 50,
        })),
        asks: [
          {
            id: 'req-42',
            kind: 'approval',
            title: 'Approve deploy',
            threadId: 'thread-9',
            createdAtMs: 1234,
          },
        ],
      });

      const listManifest: KiteModManifest = {
        ...ALL_WIDGETS_MANIFEST,
        schemaVersion: 2,
        id: 'collection-list-mod',
        name: 'Collection List',
        widgets: [
          {
            id: 'odd-list',
            kind: 'item-list',
            label: 'ODD Specs',
            itemsSource: 'oddSpecs',
            maxItems: 12,
            itemAction: { type: 'file.open', params: { path: '{{relativePath}}' } },
          },
          {
            id: 'asks-list',
            kind: 'item-list',
            label: 'Approvals',
            itemsSource: 'asks',
            maxItems: 4,
            itemAction: {
              type: 'approval.resolve',
              params: { approvalId: '{{id}}', decision: 'approve', threadId: '{{threadId}}' },
            },
          },
        ],
      };

      render(<DeclarativeModRenderer manifest={listManifest} region="right-dock" onAction={vi.fn()} />);

      // Capped strictly at 8 even though maxItems was 12 and slice has 12 items
      const oddItems = screen.getByTestId('mod-widget-odd-list').querySelectorAll('[data-testid^="mod-list-item-"]');
      expect(oddItems.length).toBe(8);

      fireEvent.click(oddItems[0]);
      expect(fileEvents).toEqual([expect.objectContaining({ path: 'odd/tasks/spec-1.md' })]);

      const askItem = screen.getByTestId('mod-widget-asks-list').querySelector('[data-testid^="mod-list-item-"]');
      expect(askItem).not.toBeNull();
      fireEvent.click(askItem!);
      expect(approvalEvents).toEqual([
        expect.objectContaining({ approvalId: 'req-42', decision: 'approve' }),
      ]);
    } finally {
      window.removeEventListener(MOD_OPEN_FILE_EVENT, onFile);
      window.removeEventListener(MOD_RESOLVE_APPROVAL_EVENT, onApproval);
    }
  });

  it('renders kv-grid, sparkline (CSS-var polyline without hex), and routes widget.intent clicks via dispatchModIntent', () => {
    const promptEvents: Array<{ text?: string }> = [];
    const threadEvents: Array<{ threadId?: string }> = [];
    const onPrompt = (ev: Event) => promptEvents.push((ev as CustomEvent).detail ?? {});
    const onThread = (ev: Event) => threadEvents.push((ev as CustomEvent).detail ?? {});
    window.addEventListener(MOD_INSERT_PROMPT_EVENT, onPrompt);
    window.addEventListener(MOD_FOCUS_THREAD_EVENT, onThread);

    try {
      batchPublishModHostSlices({
        git: {
          workspaceId: 'ws-1',
          workspaceName: 'kite',
          branch: 'feat/mods-v2',
          ahead: 2,
          behind: 1,
          changedCount: 5,
          modifiedFiles: [
            { path: 'src/App.tsx', status: 'modified', insertions: 12, deletions: 4 },
            { path: 'src/lib/a.ts', status: 'added', insertions: 30, deletions: 0 },
          ],
          worktrees: [],
        },
        quotas: {
          lowestRemainingPct: 35,
          summaryPct: 35,
          statusTone: 'warn',
          activeLabel: 'Claude 35%',
          resetLabel: '2h',
          providers: [
            { provider: 'claude', label: 'Claude', remainingPct: 35, tone: 'warn' },
            { provider: 'codex', label: 'Codex', remainingPct: 72, tone: 'ok' },
            { provider: 'gemini', label: 'Gemini', remainingPct: 90, tone: 'ok' },
          ],
          updatedAtMs: 5000,
        },
      });

      const v2WidgetManifest: KiteModManifest = {
        ...ALL_WIDGETS_MANIFEST,
        schemaVersion: 2,
        id: 'kv-spark-mod',
        name: 'Telemetry V2',
        widgets: [
          {
            id: 'git-kv',
            kind: 'kv-grid',
            label: 'Git Summary',
            itemsSource: 'git',
          },
          {
            id: 'quota-spark',
            kind: 'sparkline',
            label: 'Quota Trend',
            seriesKey: 'quotas.providers',
            dataKey: 'quotas.summaryPct',
            tone: 'warn',
          },
          {
            id: 'send-macro',
            kind: 'action-bar',
            label: 'Quick Macro',
            actionLabel: 'Insert Macro',
            intent: { type: 'prompt.insert', text: 'Run full quality gate now' },
          },
          {
            id: 'jump-thread',
            kind: 'metric-row',
            label: 'Jump Thread',
            dataKey: 'workspace.name',
            intent: { type: 'thread.focus', threadId: 'thread-abc' },
          },
        ],
      };

      render(<DeclarativeModRenderer manifest={v2WidgetManifest} region="sidebar" onAction={vi.fn()} />);

      const kvGrid = screen.getByTestId('mod-widget-git-kv');
      expect(kvGrid.textContent).toContain('feat/mods-v2');
      expect(kvGrid.textContent).toContain('5');

      const spark = screen.getByTestId('mod-widget-quota-spark');
      const polyline = spark.querySelector('svg polyline');
      expect(polyline).not.toBeNull();
      expect(polyline?.getAttribute('points')).toMatch(/\d/);
      expect(spark.innerHTML).not.toMatch(/#[0-9a-fA-F]{3,8}/);

      fireEvent.click(screen.getByRole('button', { name: 'Insert Macro' }));
      expect(promptEvents).toEqual([expect.objectContaining({ text: 'Run full quality gate now' })]);

      fireEvent.click(screen.getByTestId('mod-widget-jump-thread'));
      expect(threadEvents).toEqual([expect.objectContaining({ threadId: 'thread-abc' })]);
    } finally {
      window.removeEventListener(MOD_INSERT_PROMPT_EVENT, onPrompt);
      window.removeEventListener(MOD_FOCUS_THREAD_EVENT, onThread);
    }
  });

  it('switches DeclarativeModRenderer kv-grid and empty list labels live between en and es', () => {
    batchPublishModHostSlices({
      git: {
        workspaceId: 'ws-1',
        workspaceName: 'kite',
        branch: 'main',
        ahead: 0,
        behind: 0,
        changedCount: 2,
        modifiedFiles: [],
        worktrees: [],
      },
      asks: [],
    });

    const manifest: KiteModManifest = {
      ...ALL_WIDGETS_MANIFEST,
      schemaVersion: 2,
      id: 'bilingual-renderer-mod',
      widgets: [
        { id: 'git-kv', kind: 'kv-grid', label: 'Git', itemsSource: 'git' },
        { id: 'empty-asks', kind: 'item-list', label: 'Asks', itemsSource: 'asks' },
      ],
    };

    render(<DeclarativeModRenderer manifest={manifest} region="right-dock" onAction={vi.fn()} />);

    expect(screen.getByText('Branch')).toBeTruthy();
    expect(screen.getByText('No active items')).toBeTruthy();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByText('Rama')).toBeTruthy();
    expect(screen.getByText('Sin elementos activos')).toBeTruthy();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByText('Branch')).toBeTruthy();
  });
});
