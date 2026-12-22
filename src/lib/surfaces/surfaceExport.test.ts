import { describe, expect, it } from 'vitest';
import {
  docsFormatForKind,
  formatAddToDocsPrompt,
  formatsForKind,
  rasterizeSvgToPngBase64,
  renderExportText,
  suggestedExportFileName,
} from './surfaceExport';
import {
  defaultSurfaceTitle,
  formatCodeRef,
  formatRelativeElapsed,
  isSurfaceKind,
  normalizeSurfaceColor,
  SURFACE_KINDS,
  type ChartSpec,
  type ChecklistSpec,
  type DiagramSpec,
  type ErdSpec,
  type FormSpec,
  type HtmlSpec,
  type KanbanSpec,
  type ReviewSpec,
  type SequenceSpec,
  type StateSpec,
  type TableSpec,
  type TimelineSpec,
} from './types';

describe('surfaceExport & types helpers', () => {
  it('normalizes surface colors, code refs, kinds, titles, and relative elapsed times', () => {
    expect(normalizeSurfaceColor('blue')).toBe('blue');
    expect(normalizeSurfaceColor('Amber')).toBe('yellow');
    expect(normalizeSurfaceColor('indigo')).toBe('purple');
    expect(normalizeSurfaceColor('cyan')).toBe('teal');
    expect(normalizeSurfaceColor('rose')).toBe('pink');
    expect(normalizeSurfaceColor('slate')).toBe('gray');
    expect(normalizeSurfaceColor('unknown')).toBeUndefined();

    expect(formatCodeRef({ path: 'src/auth.ts', line: 42 })).toBe('src/auth.ts:42');
    expect(formatCodeRef({ path: 'src/auth.ts', line: 42, endLine: 50 })).toBe('src/auth.ts:42-50');
    expect(formatCodeRef({ path: 'src/auth.ts' })).toBe('src/auth.ts');

    expect(SURFACE_KINDS).toHaveLength(12);
    expect(isSurfaceKind('diagram')).toBe(true);
    expect(isSurfaceKind('invalid')).toBe(false);
    expect(defaultSurfaceTitle('diagram', 'en')).toBe('Architecture Diagram');
    expect(defaultSurfaceTitle('diagram', 'es')).toBe('Diagrama de arquitectura');
    expect(formatRelativeElapsed(1500)).toBe('just now');
    expect(formatRelativeElapsed(25_000)).toBe('25s');
    expect(formatRelativeElapsed(180_000)).toBe('3m');
  });

  it('maps export formats and filenames correctly for all 12 kinds', () => {
    expect(formatsForKind('diagram')).toEqual(['mermaid', 'svg']);
    expect(formatsForKind('sequence')).toEqual(['mermaid']);
    expect(formatsForKind('erd')).toEqual(['mermaid']);
    expect(formatsForKind('state')).toEqual(['mermaid']);
    expect(formatsForKind('timeline')).toEqual(['mermaid']);
    expect(formatsForKind('table')).toEqual(['markdown', 'csv']);
    expect(formatsForKind('checklist')).toEqual(['markdown']);
    expect(formatsForKind('kanban')).toEqual(['markdown']);
    expect(formatsForKind('chart')).toEqual(['png', 'csv']);
    expect(formatsForKind('form')).toEqual(['json']);
    expect(formatsForKind('html')).toEqual(['html']);
    expect(formatsForKind('review')).toEqual(['patch']);

    expect(docsFormatForKind('diagram')).toBe('mermaid');
    expect(docsFormatForKind('table')).toBe('markdown');
    expect(docsFormatForKind('review')).toBe('patch');

    expect(suggestedExportFileName('Auth Flow v2!', 'mermaid')).toBe('auth-flow-v2.mmd');
    expect(suggestedExportFileName('Metrics', 'csv')).toBe('metrics.csv');
    expect(suggestedExportFileName('Code Review', 'patch')).toBe('code-review.patch');
  });

  it('renders valid exports for all 12 surface kinds', async () => {
    const diagram: DiagramSpec = {
      direction: 'LR',
      groups: [{ id: 'core', label: 'Core' }],
      nodes: [
        { id: 'api', label: 'API', kind: 'service', tech: 'Rust', group: 'core' },
        { id: 'db', label: 'DB', kind: 'database', group: 'core' },
      ],
      edges: [{ id: 'e1', from: 'api', to: 'db', label: 'queries', style: 'data' }],
    };
    const diagMmd = renderExportText('diagram', 'Arch', diagram, 'mermaid');
    expect(diagMmd).toContain('flowchart LR');
    expect(diagMmd).toContain('subgraph core["Core"]');
    expect(diagMmd).toContain('api -->|"queries"| db');

    const diagSvg = renderExportText('diagram', 'Arch', diagram, 'svg');
    expect(diagSvg).toContain('<svg ');
    expect(diagSvg).toContain('<polyline ');
    expect(diagSvg).toContain('API');

    const seq: SequenceSpec = {
      participants: [
        { id: 'c', label: 'Client' },
        { id: 's', label: 'Server' },
      ],
      messages: [{ id: 'm1', from: 'c', to: 's', label: 'GET /', kind: 'sync' }],
    };
    expect(renderExportText('sequence', 'Seq', seq, 'mermaid')).toContain('sequenceDiagram');

    const erd: ErdSpec = {
      tables: [{ id: 'users', label: 'users', columns: [{ name: 'id', type: 'uuid', pk: true }] }],
      relations: [{ id: 'r1', from: 'users', to: 'users', cardinality: '1-n', label: 'manager' }],
    };
    expect(renderExportText('erd', 'ERD', erd, 'mermaid')).toContain('erDiagram');

    const state: StateSpec = {
      direction: 'LR',
      states: [
        { id: 'init', label: 'Start', kind: 'initial' },
        { id: 'open', label: 'Open', kind: 'normal' },
      ],
      transitions: [{ id: 't1', from: 'init', to: 'open', event: 'open' }],
    };
    expect(renderExportText('state', 'State', state, 'mermaid')).toContain('stateDiagram-v2');

    const timeline: TimelineSpec = {
      tasks: [{ id: 't1', label: 'Ship', start: '2026-03-01', end: '2026-03-10', group: 'Phase 1' }],
    };
    expect(renderExportText('timeline', 'Roadmap', timeline, 'mermaid')).toContain('gantt');

    const table: TableSpec = {
      columns: [
        { key: 'name', label: 'Name' },
        { key: 'note', label: 'Note' },
      ],
      rows: [{ id: '1', cells: { name: 'Alpha', note: 'hello, "world"' } }],
    };
    expect(renderExportText('table', 'Tbl', table, 'markdown')).toContain('| Name | Note |');
    expect(renderExportText('table', 'Tbl', table, 'csv')).toContain('"hello, ""world"""');

    const checklist: ChecklistSpec = {
      items: [{ id: '1', label: 'Verify tests', done: true, items: [{ id: '1a', label: 'Unit', done: false }] }],
    };
    const chkMd = renderExportText('checklist', 'Plan', checklist, 'markdown');
    expect(chkMd).toContain('- [x] Verify tests');
    expect(chkMd).toContain('  - [ ] Unit');

    const kanban: KanbanSpec = {
      columns: [{ id: 'todo', label: 'To Do' }],
      cards: [{ id: 'c1', column: 'todo', title: 'Task A', assignee: 'dev', tags: ['ui'] }],
    };
    expect(renderExportText('kanban', 'Board', kanban, 'markdown')).toContain('**Task A** (@dev · #ui)');

    const chart: ChartSpec = {
      chartType: 'bar',
      categories: ['Q1', 'Q2'],
      series: [{ name: 'Revenue', data: [10, 25] }],
    };
    expect(renderExportText('chart', 'Metrics', chart, 'csv')).toContain('Category,Revenue');
    const chartSvg = renderExportText('chart', 'Metrics', chart, 'png');
    expect(chartSvg).toContain('<svg ');
    const pngBase64 = await rasterizeSvgToPngBase64(chartSvg, 2);
    expect(pngBase64.length).toBeGreaterThan(20);

    const form: FormSpec = {
      fields: [{ name: 'env', label: 'Env', type: 'select', options: ['prod', 'dev'] }],
      values: { env: 'prod' },
    };
    expect(JSON.parse(renderExportText('form', 'Deploy', form, 'json'))).toEqual({ env: 'prod' });

    const html: HtmlSpec = { html: '<div>Hello</div>' };
    expect(renderExportText('html', 'Widget', html, 'html')).toBe('<div>Hello</div>');

    const review: ReviewSpec = {
      files: [
        {
          path: 'src/index.ts',
          hunks: [
            {
              id: 'h1',
              header: '@@ -1,1 +1,2 @@',
              oldStart: 1,
              oldLines: 1,
              newStart: 1,
              newLines: 2,
              lines: [
                { type: 'context', content: 'export {};' },
                { type: 'add', content: 'export const v = 1;' },
              ],
            },
          ],
        },
      ],
    };
    const patch = renderExportText('review', 'Diff', review, 'patch');
    expect(patch).toContain('--- a/src/index.ts');
    expect(patch).toContain('+export const v = 1;');

    const docsPrompt = formatAddToDocsPrompt('diagram', 'Arch', diagram);
    expect(docsPrompt).toContain('```mermaid');
    expect(docsPrompt).toContain('flowchart LR');
  });
});
