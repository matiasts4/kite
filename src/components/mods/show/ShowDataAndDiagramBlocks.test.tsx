import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import { ShowBlueprintBlock } from './ShowBlueprintBlock';
import { ShowChartBlock } from './ShowChartBlock';
import { ShowDiagramBlock } from './ShowDiagramBlock';
import { ShowStatsBlock } from './ShowStatsBlock';
import { ShowTableBlock } from './ShowTableBlock';

describe('Show Data & Diagram Blocks (T3 / S4)', () => {
  beforeEach(() => {
    resetAppLocaleForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetAppLocaleForTests();
  });

  describe('ShowStatsBlock', () => {
    it('renders KPI tiles, semantic delta pills, notes, and SVG sparklines', () => {
      render(
        <ShowStatsBlock
          block={{
            type: 'stats',
            title: 'Resumen de rendimiento',
            items: [
              {
                label: 'Latencia p95',
                value: '142 ms',
                delta: '-18%',
                good: true,
                note: 'Últimos 15 min',
                spark: [220, 195, 180, 160, 142],
              },
              {
                label: 'Errores 5xx',
                value: 14,
                delta: '+4',
                good: false,
                spark: [3, 5, 8, 14],
              },
              {
                label: 'Conexiones',
                value: 64,
                delta: '0%',
                spark: [64], // < 2 points -> no sparkline
              },
            ],
          }}
        />
      );

      expect(screen.getByText('Resumen de rendimiento')).toBeTruthy();
      expect(screen.getAllByTestId('show-stat-tile')).toHaveLength(3);
      const tiles = screen.getAllByTestId('show-stat-tile');
      expect(tiles[0].className).toContain('show-stats__tile--good');
      expect(tiles[1].className).toContain('show-stats__tile--bad');
      expect(tiles[2].className).toContain('show-stats__tile--neutral');
      expect(screen.getByText('142 ms')).toBeTruthy();
      expect(screen.getByText('Últimos 15 min')).toBeTruthy();

      const deltas = screen.getAllByTestId('show-stat-delta');
      expect(deltas[0].className).toContain('show-stats__delta--good');
      expect(deltas[1].className).toContain('show-stats__delta--bad');
      expect(deltas[2].className).toContain('show-stats__delta--neutral');

      expect(screen.getAllByTestId('show-stat-sparkline')).toHaveLength(2);
    });
  });

  describe('ShowChartBlock', () => {
    const lineBlock = {
      type: 'chart' as const,
      title: 'Latencia por servicio',
      kind: 'area' as const,
      unit: 'ms',
      x: 'hora',
      y: ['api', 'worker'],
      rows: [
        { hora: '10:00', api: 400, worker: 220 },
        { hora: '10:15', api: 650, worker: 310 },
        { hora: '10:30', api: 1200, worker: 450 },
        { hora: '10:45', api: 900, worker: 380 },
        { hora: '11:00', api: 1500, worker: 510 },
      ],
    };

    it('renders area/line series, toggles legend visibility, shows hover tooltip, and zooms', () => {
      render(<ShowChartBlock block={lineBlock} />);

      expect(screen.getByTestId('show-chart-svg-area')).toBeTruthy();
      expect(screen.getAllByTestId('show-chart-line')).toHaveLength(2);

      // Toggle off 'worker' series
      const workerLegend = screen.getByTestId('show-chart-legend-worker');
      fireEvent.click(workerLegend);
      expect(workerLegend.getAttribute('aria-pressed')).toBe('false');
      expect(screen.getAllByTestId('show-chart-line')).toHaveLength(1);

      // Hover over third data point to reveal crosshair tooltip
      fireEvent.mouseEnter(screen.getByTestId('show-chart-hit-2'));
      const tooltip = screen.getByTestId('show-chart-tooltip');
      expect(tooltip.textContent).toContain('10:30');
      expect(tooltip.textContent).toContain('1.2s');

      // Zoom in and reset
      const zoomIn = screen.getByRole('button', { name: 'Zoom in chart' });
      const reset = screen.getByRole('button', { name: 'Reset' });
      expect((reset as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(zoomIn);
      expect((reset as HTMLButtonElement).disabled).toBe(false);
      fireEvent.click(reset);
      expect((reset as HTMLButtonElement).disabled).toBe(true);
    });

    it('switches cartesian chart modes on the fly and copies underlying CSV', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText },
        configurable: true,
      });

      render(<ShowChartBlock block={lineBlock} />);

      expect(screen.getByTestId('show-chart-svg-area')).toBeTruthy();
      fireEvent.click(screen.getByTestId('show-chart-mode-bar'));
      expect(screen.getByTestId('show-chart-svg-bar')).toBeTruthy();
      expect(screen.getAllByTestId('show-chart-bar').length).toBeGreaterThan(0);

      fireEvent.click(screen.getByTestId('show-chart-mode-line'));
      expect(screen.getByTestId('show-chart-svg-line')).toBeTruthy();

      await act(async () => {
        fireEvent.click(screen.getByTestId('show-chart-copy-csv'));
      });
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(writeText.mock.calls[0][0]).toContain('hora,api,worker');
      expect(writeText.mock.calls[0][0]).toContain('10:00,400,220');
      expect(screen.getByTestId('show-chart-copy-csv').textContent).toContain('Copied');
    });

    it('renders horizontal bar charts with showValues and stacked percent bar charts', () => {
      const { rerender } = render(
        <ShowChartBlock
          block={{
            type: 'chart',
            kind: 'bar',
            horizontal: true,
            showValues: true,
            x: 'modulo',
            y: 'ms',
            unit: 'ms',
            rows: [
              { modulo: 'auth', ms: 120 },
              { modulo: 'search', ms: 340 },
            ],
          }}
        />
      );

      expect(screen.getAllByTestId('show-chart-bar')).toHaveLength(2);
      expect(screen.getByText('340ms')).toBeTruthy();

      rerender(
        <ShowChartBlock
          block={{
            type: 'chart',
            kind: 'bar',
            stacked: true,
            percent: true,
            x: 'day',
            y: ['ok', 'err'],
            rows: [
              { day: 'Lun', ok: 80, err: 20 },
              { day: 'Mar', ok: 50, err: 50 },
            ],
          }}
        />
      );

      expect(screen.getAllByText('100%').length).toBeGreaterThanOrEqual(2);
      expect(screen.getAllByTestId('show-chart-bar')).toHaveLength(4);
    });

    it('renders donut chart folding >6 categories into Other and updates center readout on hover', () => {
      render(
        <ShowChartBlock
          block={{
            type: 'chart',
            kind: 'donut',
            x: 'region',
            y: 'hits',
            rows: [
              { region: 'US', hits: 40 },
              { region: 'EU', hits: 25 },
              { region: 'LATAM', hits: 15 },
              { region: 'APAC', hits: 8 },
              { region: 'CA', hits: 5 },
              { region: 'UK', hits: 4 },
              { region: 'AU', hits: 3 },
            ],
          }}
        />
      );

      expect(screen.getByTestId('show-chart-donut')).toBeTruthy();
      const slices = screen.getAllByTestId('show-donut-slice');
      expect(slices).toHaveLength(6);
      expect(screen.getByText('Other')).toBeTruthy();

      fireEvent.mouseEnter(slices[0]);
      expect(screen.getByTestId('show-donut-center-val').textContent).toBe('40.0%');
    });
  });

  describe('ShowTableBlock', () => {
    it('sorts numerically, filters rows, copies CSV, and paginates large datasets', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText },
        configurable: true,
      });

      const rows = Array.from({ length: 120 }, (_, i) => [`svc-${i + 1}`, (120 - i) * 10]);

      render(
        <ShowTableBlock
          block={{
            type: 'table',
            title: 'Endpoints',
            columns: ['Servicio', 'Latencia'],
            rows,
          }}
        />
      );

      expect(screen.getByTestId('show-table-count').textContent).toBe('120 rows');
      expect(screen.getAllByTestId('show-table-row')).toHaveLength(100);

      // Show more expands windowed slice
      fireEvent.click(screen.getByTestId('show-table-show-more'));
      expect(screen.getAllByTestId('show-table-row')).toHaveLength(120);

      // Numeric sort ascending on column 1 ('Latencia')
      fireEvent.click(screen.getByTestId('show-table-sort-1'));
      const firstRowAsc = screen.getAllByTestId('show-table-row')[0];
      expect(firstRowAsc.textContent).toContain('svc-120');

      // Search filter
      const searchInput = screen.getByLabelText('Filter table');
      fireEvent.change(searchInput, { target: { value: 'svc-120' } });
      expect(screen.getAllByTestId('show-table-row')).toHaveLength(1);
      expect(screen.getByTestId('show-table-count').textContent).toBe('1 / 120');

      // Copy CSV
      await act(async () => {
        fireEvent.click(screen.getByTestId('show-table-copy-csv'));
      });
      expect(writeText).toHaveBeenCalledWith('Servicio,Latencia\nsvc-120,10');
      expect(screen.getByTestId('show-table-copy-csv').textContent).toContain('Copied');
    });
  });

  describe('ShowDiagramBlock', () => {
    it('renders structured flow diagrams, sequence diagrams, and mermaid blocks with fallback', async () => {
      const { rerender } = render(
        <ShowDiagramBlock
          block={{
            type: 'flow',
            title: 'Pipeline',
            direction: 'LR',
            nodes: [
              { id: 'a', label: 'Entrada', shape: 'round' },
              { id: 'b', label: 'Validar', shape: 'decision' },
              { id: 'c', label: 'Guardar', subtitle: 'SQLite' },
            ],
            edges: [
              { from: 'a', to: 'b' },
              { from: 'b', to: 'c', label: 'OK' },
            ],
          }}
        />
      );

      expect(screen.getByTestId('show-diagram-flow-svg')).toBeTruthy();
      expect(screen.getByTestId('show-diagram-node-a')).toBeTruthy();
      expect(screen.getByText('SQLite')).toBeTruthy();
      expect(screen.getByText('OK')).toBeTruthy();

      // Zoom control
      fireEvent.click(screen.getByRole('button', { name: 'Zoom in diagram' }));
      expect(screen.getByText('115%')).toBeTruthy();

      // Ctrl + wheel smooth zoom
      const canvas = screen.getByTestId('show-diagram-block').querySelector('.show-diagram__canvas')!;
      fireEvent.wheel(canvas, { deltaY: -100, ctrlKey: true });
      expect(screen.getByText('125%')).toBeTruthy();

      // Copy SVG
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText },
        configurable: true,
      });
      await act(async () => {
        fireEvent.click(screen.getByTestId('show-diagram-copy-svg'));
      });
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(writeText.mock.calls[0][0]).toContain('<svg');
      expect(screen.getByTestId('show-diagram-copy-svg').textContent).toContain('Copied');

      // Sequence diagram
      rerender(
        <ShowDiagramBlock
          block={{
            type: 'sequence',
            actors: [{ id: 'ui', label: 'UI' }, { id: 'api', label: 'Rust' }],
            messages: [
              { from: 'ui', to: 'api', label: 'show_upsert_view' },
              { from: 'api', to: 'ui', label: 'created', kind: 'reply' },
            ],
            notes: [{ actor: 'api', text: 'Persistido en disco', afterIndex: 0 }],
          }}
        />
      );

      expect(screen.getByTestId('show-diagram-sequence-svg')).toBeTruthy();
      expect(screen.getAllByTestId('show-seq-message')).toHaveLength(2);
      expect(screen.getByText('Persistido en disco')).toBeTruthy();

      // Mermaid sequence & unsupported fallback
      rerender(
        <ShowDiagramBlock
          block={{
            type: 'mermaid',
            code: 'sequenceDiagram\nClient->>Server: Ping\nServer-->>Client: Pong',
          }}
        />
      );
      expect(screen.getByTestId('show-diagram-sequence-svg')).toBeTruthy();

      rerender(
        <ShowDiagramBlock
          block={{
            type: 'mermaid',
            code: 'pie title Distribución\n"A": 60\n"B": 40',
          }}
        />
      );
      expect(screen.getByTestId('show-diagram-fallback')).toBeTruthy();
    });
  });

  describe('ShowBlueprintBlock', () => {
    it('renders progress metrics and submits node change requests inline', async () => {
      const onSubmitNodeRequest = vi.fn().mockResolvedValue(undefined);
      render(
        <ShowBlueprintBlock
          block={{
            type: 'blueprint',
            title: 'Plan de lanzamiento',
            updatedAt: Date.now() - 120_000,
            code: `flowchart TD
              A[Contrato IPC]:::done --> B[UI Bloques]:::active
              B --> C[Tests E2E]:::todo`,
          }}
          onSubmitNodeRequest={onSubmitNodeRequest}
        />
      );

      expect(screen.getByTestId('show-blueprint-meta').textContent).toContain('1 of 3 done');
      expect(screen.getByTestId('show-blueprint-meta').textContent).toContain('now: UI Bloques');
      expect(screen.getByTestId('show-blueprint-pct').textContent).toBe('33%');
      expect(screen.getByText('Completed')).toBeTruthy();
      expect(screen.getByText('In progress')).toBeTruthy();
      expect(screen.getByText('Pending')).toBeTruthy();

      // Drag-to-pan on canvas (>4px delta) should pan scroll position and suppress accidental node click
      const bpCanvas = screen.getByTestId('show-blueprint-block').querySelector('.show-diagram__canvas') as HTMLDivElement;
      bpCanvas.scrollLeft = 20;
      bpCanvas.scrollTop = 20;
      fireEvent.pointerDown(bpCanvas, { button: 0, clientX: 100, clientY: 100 });
      fireEvent.pointerMove(window, { clientX: 80, clientY: 90 });
      expect(bpCanvas.scrollLeft).toBe(40);
      expect(bpCanvas.scrollTop).toBe(30);
      fireEvent.pointerUp(window);
      fireEvent.click(screen.getByTestId('show-blueprint-node-B'));
      expect(screen.queryByTestId('show-blueprint-composer')).toBeNull();
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });

      // Click node B to open inline Change Request Composer
      fireEvent.click(screen.getByTestId('show-blueprint-node-B'));
      const composer = screen.getByTestId('show-blueprint-composer');
      expect(composer.textContent).toContain('What should change in "UI Bloques"?');

      const input = screen.getByPlaceholderText(/Describe the adjustment/i);
      fireEvent.change(input, { target: { value: 'Agregar soporte para tooltips táctiles' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));

      await waitFor(() => {
        expect(onSubmitNodeRequest).toHaveBeenCalledWith(
          'B',
          'UI Bloques',
          'Agregar soporte para tooltips táctiles'
        );
      });
      expect(screen.queryByTestId('show-blueprint-composer')).toBeNull();

      // Copy Blueprint SVG
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText },
        configurable: true,
      });
      await act(async () => {
        fireEvent.click(screen.getByTestId('show-blueprint-copy-svg'));
      });
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(writeText.mock.calls[0][0]).toContain('<svg');
    });

    it('switches ShowData and ShowBlueprint block UI labels live between en and es', () => {
      render(
        <>
          <ShowTableBlock
            block={{
              type: 'table',
              columns: ['Name'],
              rows: [['api']],
            }}
          />
          <ShowBlueprintBlock
            block={{
              type: 'blueprint',
              code: 'flowchart TD\nA[Start]:::done --> B[Next]:::todo',
            }}
          />
        </>
      );

      expect(screen.getByTestId('show-table-count').textContent).toBe('1 row');
      expect(screen.getByText('Completed')).toBeTruthy();

      act(() => {
        setAppLocale('es');
      });

      expect(screen.getByTestId('show-table-count').textContent).toBe('1 fila');
      expect(screen.getByText('Completado')).toBeTruthy();

      act(() => {
        setAppLocale('en');
      });

      expect(screen.getByTestId('show-table-count').textContent).toBe('1 row');
    });
  });
});
