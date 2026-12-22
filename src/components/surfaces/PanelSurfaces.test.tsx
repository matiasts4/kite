// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type {
  ChartSpec,
  ChecklistSpec,
  FormSpec,
  HtmlSpec,
  KanbanSpec,
  ReviewSpec,
  SurfaceKind,
  SurfaceSnapshot,
  TableSpec,
} from '../../lib/surfaces/types';

const submitSurfaceEventMock = vi.fn();
const requestInsertComposerTextMock = vi.fn();
const openFileInRightDockMock = vi.fn();
const openBrowserInRightDockMock = vi.fn();
const openTerminalWebLinkMock = vi.fn();

vi.mock('../../lib/surfaces/surfaceIpc', () => ({
  submitSurfaceEvent: (...args: unknown[]) => submitSurfaceEventMock(...args),
  requestInsertComposerText: (...args: unknown[]) => requestInsertComposerTextMock(...args),
  saveSurfaceExportFile: vi.fn().mockResolvedValue({ savedPath: '/tmp/export.txt' }),
}));

vi.mock('../../lib/filePreviewNav', () => ({
  openFileInRightDock: (...args: unknown[]) => openFileInRightDockMock(...args),
}));

vi.mock('../../lib/terminalLinkNav', () => ({
  openBrowserInRightDock: (...args: unknown[]) => openBrowserInRightDockMock(...args),
  openTerminalWebLink: (...args: unknown[]) => openTerminalWebLinkMock(...args),
}));

import { TableSurface } from './TableSurface';
import { FormSurface } from './FormSurface';
import { ChecklistSurface } from './ChecklistSurface';
import { KanbanSurface } from './KanbanSurface';
import { ChartSurface } from './ChartSurface';
import { ReviewSurface } from './ReviewSurface';
import { HtmlSandboxSurface, buildHtmlCspHeader } from './HtmlSandboxSurface';

function makeSnapshot<K extends SurfaceKind>(
  kind: K,
  spec: SurfaceSnapshot<K>['spec'],
  overrides: Partial<SurfaceSnapshot<K>> = {}
): SurfaceSnapshot<K> {
  return {
    id: `surf-${kind}-1`,
    threadId: 'thread-1',
    kind,
    title: `Test ${kind}`,
    version: 1,
    spec,
    closed: false,
    events: [],
    updatedAt: 1700000000000,
    ...overrides,
  };
}

beforeEach(() => {
  submitSurfaceEventMock.mockReset();
  submitSurfaceEventMock.mockImplementation(async (req: { baseVersion: number; id: string; threadId: string; spec?: unknown }, kind?: SurfaceKind) => ({
    snapshot: {
      id: req.id,
      threadId: req.threadId,
      kind: kind ?? 'table',
      title: `Test ${kind ?? 'table'}`,
      version: req.baseVersion + 1,
      spec: req.spec,
      closed: false,
      events: [],
      updatedAt: Date.now(),
    },
    dispatched: true,
    formattedPrompt: 'ok',
  }));
  requestInsertComposerTextMock.mockReset();
  openFileInRightDockMock.mockReset();
  openBrowserInRightDockMock.mockReset();
  openTerminalWebLinkMock.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('TableSurface', () => {
  const tableSpec: TableSpec = {
    editable: true,
    searchable: true,
    selectable: true,
    columns: [
      { key: 'name', label: 'Service', type: 'text' },
      { key: 'latency', label: 'Latency', type: 'number' },
      { key: 'status', label: 'Status', type: 'status' },
      { key: 'docs', label: 'Docs', type: 'link' },
    ],
    rows: [
      {
        id: 'r1',
        ref: { path: 'src/api.ts', line: 12 },
        cells: {
          name: 'Gateway',
          latency: 45,
          status: 'ok',
          docs: { label: 'API Docs', href: 'https://example.com/docs' },
        },
      },
      {
        id: 'r2',
        cells: {
          name: 'Auth',
          latency: 12,
          status: 'failed',
          docs: { label: 'Auth Docs', href: 'https://example.com/auth' },
        },
      },
    ],
  };

  it('filters, sorts numerically, edits cells with undo, and sends batched changes', async () => {
    render(<TableSurface snapshot={makeSnapshot('table', tableSpec)} workspaceId="ws-1" />);

    // Sort by Latency ascending -> Auth (12) comes before Gateway (45)
    fireEvent.click(screen.getByRole('button', { name: /Latency/i }));
    const rows = screen.getAllByRole('row');
    expect(rows[1].textContent).toContain('Auth');
    expect(rows[2].textContent).toContain('Gateway');

    // Search filter
    const search = screen.getByLabelText('Filter rows…');
    fireEvent.change(search, { target: { value: 'Gate' } });
    expect(screen.getAllByRole('row')).toHaveLength(2); // header + Gateway
    fireEvent.change(search, { target: { value: '' } });

    // CodeRef click
    fireEvent.click(screen.getByText('src/api.ts:12'));
    expect(openFileInRightDockMock).toHaveBeenCalledWith({
      candidate: 'src/api.ts',
      line: 12,
      workspaceId: 'ws-1',
    });

    // External link click
    fireEvent.click(screen.getByRole('button', { name: /API Docs/i }));
    expect(openTerminalWebLinkMock).toHaveBeenCalledWith('https://example.com/docs', 'ws-1');

    // Inline cell edit
    fireEvent.doubleClick(screen.getByText('Gateway'));
    const editInput = screen.getByLabelText('Edit Service for r1');
    fireEvent.change(editInput, { target: { value: 'Edge Gateway' } });
    fireEvent.keyDown(editInput, { key: 'Enter' });
    expect(screen.getByText('Edge Gateway')).toBeTruthy();

    // Undo and Redo
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.getByText('Gateway')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Redo' }));
    expect(screen.getByText('Edge Gateway')).toBeTruthy();

    // Send batched edits
    fireEvent.click(screen.getByTestId('surface-send-btn'));
    await waitFor(() => expect(submitSurfaceEventMock).toHaveBeenCalledTimes(1));
    expect(submitSurfaceEventMock.mock.calls[0][1]).toBe('table');
    expect(submitSurfaceEventMock.mock.calls[0][0].changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ op: 'edit_cell', row: 'r1', column: 'name', to: 'Edge Gateway' }),
      ])
    );
  });
});

describe('FormSurface', () => {
  const formSpec: FormSpec = {
    description: 'Configure deployment parameters',
    fields: [
      { name: 'env', label: 'Environment', type: 'text', required: true },
      { name: 'notes', label: 'Notes', type: 'textarea' },
      { name: 'replicas', label: 'Replicas', type: 'number', min: 1, max: 10 },
      {
        name: 'region',
        label: 'Region',
        type: 'select',
        options: ['us-east', 'eu-west'],
        custom: true,
      },
      { name: 'features', label: 'Features', type: 'multiselect', options: ['cdn', 'waf'], custom: true },
      { name: 'confirm', label: 'Confirm', type: 'checkbox' },
      { name: 'tier', label: 'Tier', type: 'radio', options: ['standard', 'pro'], custom: true },
      { name: 'cpu', label: 'CPU', type: 'slider', min: 1, max: 8, defaultValue: 4 },
      { name: 'releaseDate', label: 'Release Date', type: 'date' },
    ],
    values: { replicas: 2 },
  };

  it('validates required/min/max, supports custom options, and locks into a read-only receipt after submit', async () => {
    render(<FormSurface snapshot={makeSnapshot('form', formSpec)} />);

    // Live slider readout
    expect(screen.getByTestId('slider-val-cpu').textContent).toBe('4');

    // Submit empty required field -> shows inline validation error
    fireEvent.click(screen.getByTestId('form-submit-btn'));
    expect(screen.getByRole('alert').textContent).toContain('Required');
    expect(submitSurfaceEventMock).not.toHaveBeenCalled();

    // Out of range number
    fireEvent.change(screen.getByLabelText(/^Environment/), { target: { value: 'production' } });
    fireEvent.change(screen.getByLabelText('Replicas'), { target: { value: '50' } });
    fireEvent.click(screen.getByTestId('form-submit-btn'));
    expect(screen.getByRole('alert').textContent).toContain('at most 10');

    // Fix number & select custom region
    fireEvent.change(screen.getByLabelText('Replicas'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('Region'), { target: { value: '__kite_custom__' } });
    fireEvent.change(screen.getByLabelText('Region custom answer'), {
      target: { value: 'ap-south-1' },
    });

    // Submit valid form
    fireEvent.click(screen.getByTestId('form-submit-btn'));
    await waitFor(() => expect(submitSurfaceEventMock).toHaveBeenCalledTimes(1));

    const [req, kind] = submitSurfaceEventMock.mock.calls[0];
    expect(kind).toBe('form');
    expect(req.kind).toBe('form_submit');
    expect(req.spec.submitted).toBe(true);
    expect(req.spec.values.env).toBe('production');
    expect(req.spec.values.region).toBe('ap-south-1');

    // Locks into read-only receipt card
    expect(screen.getByTestId('form-receipt')).toBeTruthy();
    expect(screen.getByTestId('form-submitted-status').textContent).toContain(
      'Submitted · read-only until updated'
    );
  });
});

describe('ChecklistSurface', () => {
  const checklistSpec: ChecklistSpec = {
    runnable: true,
    run: 'idle',
    items: [
      {
        id: 'step-1',
        label: 'Run unit tests',
        done: true,
        status: 'done',
        items: [{ id: 'sub-1', label: 'Check coverage', done: false }],
      },
      {
        id: 'step-2',
        label: 'Build release bundle',
        done: false,
        status: 'pending',
        ref: { path: 'package.json', line: 10 },
      },
    ],
  };

  it('renders nested progress, adds items, and dispatches Run/Run next/Stop commands immediately', async () => {
    render(<ChecklistSurface snapshot={makeSnapshot('checklist', checklistSpec)} />);

    expect(screen.getByTestId('checklist-progress-text').textContent).toContain('1 / 3 done');

    // Run next dispatches immediately with next pending item id
    fireEvent.click(screen.getByRole('button', { name: 'Run next' }));
    await waitFor(() => expect(submitSurfaceEventMock).toHaveBeenCalledTimes(1));
    expect(submitSurfaceEventMock.mock.calls[0][0].changes).toEqual([
      { op: 'run', mode: 'step', item: 'step-2' },
    ]);

    // Run all
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(submitSurfaceEventMock).toHaveBeenCalledTimes(2));
    expect(submitSurfaceEventMock.mock.calls[1][0].changes).toEqual([{ op: 'run', mode: 'all' }]);

    // Stop
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(submitSurfaceEventMock).toHaveBeenCalledTimes(3));
    expect(submitSurfaceEventMock.mock.calls[2][0].changes).toEqual([{ op: 'stop' }]);

    // Add new checklist item
    const input = screen.getByLabelText('Add checklist item…');
    fireEvent.change(input, { target: { value: 'Verify smoke test' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByText('Verify smoke test')).toBeTruthy();
  });
});

describe('KanbanSurface', () => {
  const kanbanSpec: KanbanSpec = {
    columns: [
      { id: 'todo', label: 'To Do', limit: 2, color: 'blue' },
      { id: 'in_progress', label: 'In Progress', starts: true, limit: 1, color: 'green' },
    ],
    cards: [
      {
        id: 'c1',
        column: 'todo',
        title: 'Implement auth',
        tags: ['backend'],
        agentId: 'agent-42',
      },
    ],
  };

  it('shows auto-dispatch & subagent badges and emits dispatch event when moving into starts column', async () => {
    render(<KanbanSurface snapshot={makeSnapshot('kanban', kanbanSpec)} />);

    expect(screen.getByTestId('kanban-dispatch-badge-in_progress').textContent).toContain(
      'Auto-dispatch'
    );
    expect(screen.getByTestId('kanban-agent-c1').textContent).toContain('agent-42');

    // Move card right into In Progress (starts: true)
    fireEvent.click(screen.getByRole('button', { name: 'Move Implement auth right' }));

    // Send batched update -> kind should be kanban_dispatch with op: dispatch
    fireEvent.click(screen.getByTestId('surface-send-btn'));
    await waitFor(() => expect(submitSurfaceEventMock).toHaveBeenCalledTimes(1));
    const [req, kind] = submitSurfaceEventMock.mock.calls[0];
    expect(kind).toBe('kanban');
    expect(req.kind).toBe('kanban_dispatch');
    expect(req.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ op: 'move_card', id: 'c1', from: 'todo', to: 'in_progress' }),
        expect.objectContaining({ op: 'dispatch', card: 'c1', column: 'in_progress' }),
      ])
    );
  });
});

describe('ChartSurface', () => {
  const baseCategories = ['Jan', 'Feb', 'Mar'];

  it.each<ChartSpec['chartType']>(['bar', 'line', 'area', 'pie', 'donut', 'scatter'])(
    'renders %s chart cleanly with interactive points',
    (chartType) => {
      const spec: ChartSpec =
        chartType === 'scatter'
          ? {
              chartType,
              unit: 'ms',
              series: [{ name: 'Latency', data: [{ x: 10, y: 25 }, { x: 20, y: 40 }] }],
            }
          : {
              chartType,
              categories: baseCategories,
              stacked: chartType === 'bar' || chartType === 'area',
              unit: 'req',
              series: [
                { name: 'API', color: 'blue', data: [10, 20, 30] },
                { name: 'Worker', color: 'green', data: [5, 15, 25] },
              ],
            };

      render(<ChartSurface snapshot={makeSnapshot('chart', spec)} />);
      expect(screen.getByRole('img', { name: new RegExp(chartType, 'i') })).toBeTruthy();

      if (chartType === 'donut') {
        expect(screen.getByTestId('chart-donut-total').textContent).toBe('60 req');
      }
    }
  );

  it('shows hover tooltip, toggles legend series, and triggers Ask about this on click', () => {
    const spec: ChartSpec = {
      chartType: 'bar',
      categories: ['Q1', 'Q2'],
      unit: 'ms',
      series: [{ name: 'P95', color: 'blue', data: [120, 95] }],
    };

    render(<ChartSurface snapshot={makeSnapshot('chart', spec)} />);

    const bar = screen.getByTestId('chart-bar-0-0');
    fireEvent.mouseEnter(bar);
    expect(screen.getByTestId('chart-tooltip').textContent).toContain('120 ms');

    fireEvent.click(bar);
    expect(requestInsertComposerTextMock).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: 'thread-1',
        text: expect.stringContaining('120 ms'),
      })
    );

    // Legend toggle hides bars
    fireEvent.click(screen.getByRole('button', { name: 'P95' }));
    expect(screen.queryByTestId('chart-bar-0-0')).toBeNull();
  });
});

describe('ReviewSurface', () => {
  const reviewSpec: ReviewSpec = {
    summary: 'Refactor auth token validation',
    files: [
      {
        path: 'src/auth.ts',
        status: 'modified',
        hunks: [
          {
            id: 'h1',
            header: '@@ -10,3 +10,4 @@',
            oldStart: 10,
            oldLines: 3,
            newStart: 10,
            newLines: 4,
            applied: true,
            lines: [
              { type: 'context', oldLine: 10, newLine: 10, content: 'export function verify() {' },
              { type: 'del', oldLine: 11, content: '  return false;' },
              { type: 'add', newLine: 11, content: '  return true;' },
            ],
          },
          {
            id: 'h2',
            header: '@@ -30,2 +31,3 @@',
            oldStart: 30,
            oldLines: 2,
            newStart: 31,
            newLines: 3,
            lines: [{ type: 'add', newLine: 31, content: '  console.log("ok");' }],
          },
        ],
      },
    ],
  };

  it('supports Applied badge, j/k/a/r/c keyboard shortcuts, and Send decisions', async () => {
    render(<ReviewSurface snapshot={makeSnapshot('review', reviewSpec)} />);

    expect(screen.getByTestId('hunk-applied-h1').textContent).toContain('Applied');

    const body = screen.getByTestId('review-surface-body');
    body.focus();
    // Accept h1 with 'a', move down to h2 with 'j', reject h2 with 'r'
    fireEvent.keyDown(body, { key: 'a' });
    fireEvent.keyDown(body, { key: 'j' });
    fireEvent.keyDown(body, { key: 'r' });

    expect(screen.getByTestId('review-progress-text').textContent).toContain('2 of 2 hunks decided');

    fireEvent.click(screen.getByTestId('review-send-btn'));
    await waitFor(() => expect(submitSurfaceEventMock).toHaveBeenCalledTimes(1));
    const [req, kind] = submitSurfaceEventMock.mock.calls[0];
    expect(kind).toBe('review');
    expect(req.kind).toBe('review_decide');
    expect(req.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ op: 'decide', hunk: 'h1', decision: 'accept' }),
        expect.objectContaining({ op: 'decide', hunk: 'h2', decision: 'reject' }),
      ])
    );
  });
});

describe('HtmlSandboxSurface', () => {
  it('builds strict default zero-network CSP and allows sanitized origins when configured', () => {
    const def = buildHtmlCspHeader(undefined);
    expect(def.header).toContain("default-src 'none'");
    expect(def.header).toContain("connect-src 'none'");
    expect(def.allowedOrigins).toEqual([]);

    const custom = buildHtmlCspHeader({
      connectSrc: ['https://api.example.com/v1', 'javascript:alert(1)'],
    });
    expect(custom.header).toContain('connect-src https://api.example.com');
    expect(custom.header).not.toContain('javascript:');
    expect(custom.allowedOrigins).toEqual(['https://api.example.com']);
  });

  it('handles JSON-RPC ui/initialize, data updates without reload, ui/message, and ui/open-link confirmation', async () => {
    const htmlSpec: HtmlSpec = {
      html: '<div id="app">Hello</div>',
      data: { count: 1 },
    };

    const { rerender } = render(
      <HtmlSandboxSurface snapshot={makeSnapshot('html', htmlSpec)} workspaceId="ws-1" />
    );

    const iframe = screen.getByTestId('html-sandbox-iframe') as HTMLIFrameElement;
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
    expect(iframe.getAttribute('referrerpolicy')).toBe('no-referrer');
    const initialSrcDoc = iframe.getAttribute('srcdoc') ?? '';
    expect(initialSrcDoc).toContain('Content-Security-Policy');
    expect(initialSrcDoc).toContain("connect-src 'none'");
    expect(screen.getByTestId('html-network-badge').textContent).toContain('No network');

    // Mock iframe contentWindow.postMessage
    const postMessageSpy = vi.fn();
    Object.defineProperty(iframe, 'contentWindow', {
      configurable: true,
      value: { postMessage: postMessageSpy },
    });

    // 1. ui/initialize
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: iframe.contentWindow,
          data: { jsonrpc: '2.0', id: 1, method: 'ui/initialize', params: {} },
        })
      );
    });

    expect(postMessageSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        jsonrpc: '2.0',
        id: 1,
        result: expect.objectContaining({
          hostInfo: expect.objectContaining({ name: 'Kite Code' }),
        }),
      }),
      '*'
    );
    expect(postMessageSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        jsonrpc: '2.0',
        method: 'ui/notifications/tool-result',
        params: { structuredContent: { count: 1 } },
      }),
      '*'
    );

    // 2. Updating spec.data delivers tool-result without reloading iframe (srcDoc identical)
    postMessageSpy.mockClear();
    rerender(
      <HtmlSandboxSurface
        snapshot={makeSnapshot('html', { ...htmlSpec, data: { count: 2 } }, { version: 2 })}
        workspaceId="ws-1"
      />
    );
    expect(iframe.getAttribute('srcdoc')).toBe(initialSrcDoc);
    expect(postMessageSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'ui/notifications/tool-result',
        params: { structuredContent: { count: 2 } },
      }),
      '*'
    );

    // 3. ui/update-model-context + ui/message
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: iframe.contentWindow,
          data: { jsonrpc: '2.0', id: 2, method: 'ui/update-model-context', params: { filter: 'open' } },
        })
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          source: iframe.contentWindow,
          data: { jsonrpc: '2.0', id: 3, method: 'ui/message', params: { text: 'Refresh metrics' } },
        })
      );
    });
    await waitFor(() => expect(submitSurfaceEventMock).toHaveBeenCalledTimes(1));
    expect(submitSurfaceEventMock.mock.calls[0][0].kind).toBe('html_message');
    expect(submitSurfaceEventMock.mock.calls[0][0].payload).toEqual({
      context: { filter: 'open' },
    });

    // 4. ui/open-link NEVER opens silently; requires explicit click
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: iframe.contentWindow,
          data: {
            jsonrpc: '2.0',
            id: 4,
            method: 'ui/open-link',
            params: { url: 'https://docs.example.com' },
          },
        })
      );
    });
    expect(openBrowserInRightDockMock).not.toHaveBeenCalled();
    expect(await screen.findByTestId('html-open-link-bar')).toBeTruthy();

    fireEvent.click(screen.getByTestId('html-open-link-allow'));
    expect(openBrowserInRightDockMock).toHaveBeenCalledWith({
      url: 'https://docs.example.com/',
      workspaceId: 'ws-1',
      threadId: 'thread-1',
    });

    // 5. ui/notifications/size-changed clamps height
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: iframe.contentWindow,
          data: { jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height: 2400 } },
        })
      );
    });
    await waitFor(() => expect(iframe.style.height).toBe('1200px'));
  });
});
