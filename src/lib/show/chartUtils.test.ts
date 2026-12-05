import { describe, expect, it } from 'vitest';
import {
  computeNiceTicks,
  computeZoomWindow,
  createUnitFormatter,
  formatCompactNumber,
  prepareChartSeries,
  tableToCsv,
} from './chartUtils';
import {
  blockTypeLabel,
  countPendingQuestions,
  formatRelativeTime,
  hasPendingQuestion,
  isBrowserExportable,
  summarizeBlockTypes,
  type ShowChartBlock,
  type ShowViewSpec,
} from './types';

describe('chartUtils', () => {
  it('formats compact numbers cleanly across magnitudes', () => {
    expect(formatCompactNumber(0)).toBe('0');
    expect(formatCompactNumber(42)).toBe('42');
    expect(formatCompactNumber(1200)).toBe('1.2k');
    expect(formatCompactNumber(-2500000)).toBe('-2.5M');
    expect(formatCompactNumber(1500000000)).toBe('1.5B');
    expect(formatCompactNumber(0.45)).toBe('0.45');
    expect(formatCompactNumber(Number.NaN)).toBe('0');
  });

  it('scales unit formatters for ms, s, bytes, percent, and custom units', () => {
    const msLow = createUnitFormatter('ms', 240);
    expect(msLow.suffix).toBe('ms');
    expect(msLow.format(240)).toBe('240ms');

    const msHigh = createUnitFormatter('ms', 2500);
    expect(msHigh.suffix).toBe('s');
    expect(msHigh.format(1500)).toBe('1.5s');

    const secHigh = createUnitFormatter('s', 7200);
    expect(secHigh.suffix).toBe('h');
    expect(secHigh.format(3600)).toBe('1h');

    const bytesMb = createUnitFormatter('bytes', 5 * 1024 * 1024);
    expect(bytesMb.suffix).toBe('MB');
    expect(bytesMb.format(2 * 1024 * 1024)).toBe('2 MB');

    const pct = createUnitFormatter('%', 100);
    expect(pct.suffix).toBe('%');
    expect(pct.format(42.5)).toBe('42.5%');

    const custom = createUnitFormatter('req/s', 1500);
    expect(custom.suffix).toBe('req/s');
    expect(custom.format(1500)).toBe('1.5k req/s');
  });

  it('computes nice ticks for normal, equal, and inverted bounds', () => {
    const ticks = computeNiceTicks(0, 93, 5);
    expect(ticks[0]).toBe(0);
    expect(ticks[ticks.length - 1]).toBeGreaterThanOrEqual(93);
    expect(ticks.length).toBeGreaterThanOrEqual(4);

    const equalZero = computeNiceTicks(0, 0, 5);
    expect(equalZero[0]).toBe(0);
    expect(equalZero[equalZero.length - 1]).toBe(1);

    const inverted = computeNiceTicks(50, 10, 4);
    expect(inverted[0]).toBeLessThanOrEqual(10);
    expect(inverted[inverted.length - 1]).toBeGreaterThanOrEqual(50);
  });

  it('prepares stacked, percent, hidden series, and window-sliced chart data', () => {
    const block: ShowChartBlock = {
      type: 'chart',
      kind: 'bar',
      x: 'day',
      y: ['api', 'worker', 'cache'],
      stacked: true,
      percent: true,
      horizontal: true,
      showValues: true,
      rows: [
        { day: 'Mon', api: 50, worker: 50, cache: 100 },
        { day: 'Tue', api: 30, worker: 70, cache: 20 },
        { day: 'Wed', api: 20, worker: 80, cache: 40 },
      ],
    };

    const hidden = new Set(['cache']);
    const prepared = prepareChartSeries(block, hidden, [0, 2]);

    expect(prepared.categories).toEqual(['Mon', 'Tue']);
    expect(prepared.horizontal).toBe(true);
    expect(prepared.stacked).toBe(true);
    expect(prepared.percent).toBe(true);
    expect(prepared.yMin).toBe(0);
    expect(prepared.yMax).toBe(100);
    expect(prepared.ticks).toEqual([0, 25, 50, 75, 100]);
    expect(prepared.visibleSeriesKeys).toEqual(['api', 'worker']);
    expect(prepared.series[0].plotValues).toEqual([50, 30]);
    expect(prepared.series[1].plotValues).toEqual([50, 70]);
    expect(prepared.series[2].hidden).toBe(true);
    expect(prepared.series[2].plotValues).toEqual([0, 0]);
  });

  it('folds donut charts with more than 6 slices into Other', () => {
    const block: ShowChartBlock = {
      type: 'chart',
      kind: 'donut',
      x: 'label',
      y: 'count',
      rows: [
        { label: 'A', count: 40 },
        { label: 'B', count: 25 },
        { label: 'C', count: 15 },
        { label: 'D', count: 10 },
        { label: 'E', count: 5 },
        { label: 'F', count: 3 },
        { label: 'G', count: 2 },
      ],
    };

    const prepared = prepareChartSeries(block);
    expect(prepared.donutSlices).toHaveLength(6);
    expect(prepared.donutSlices[0].label).toBe('A');
    expect(prepared.donutSlices[5].label).toBe('Other');
    expect(prepared.donutSlices[5].isOther).toBe(true);
    expect(prepared.donutSlices[5].value).toBe(5);
    const totalPct = prepared.donutSlices.reduce((acc, s) => acc + s.percent, 0);
    expect(totalPct).toBeCloseTo(100, 4);
  });

  it('computes zoom windows cleanly and resets on full range zoom out', () => {
    const z1 = computeZoomWindow(null, 20, true, 0.5);
    expect(z1).not.toBeNull();
    expect(z1![1] - z1![0]).toBe(14);

    const z2 = computeZoomWindow(z1, 20, true, 0.5);
    expect(z2![1] - z2![0]).toBeLessThan(14);

    const reset = computeZoomWindow([2, 18], 20, false, 0.5);
    expect(reset).toBeNull();

    expect(computeZoomWindow(null, 2, true)).toBeNull();
  });

  it('exports RFC 4180 CSV with proper escaping', () => {
    const csv = tableToCsv(
      ['Name', 'Note', 'Count'],
      [
        ['Alice', 'hello, "world"', 3],
        ['Bob', 'line1\nline2', null],
      ]
    );
    expect(csv).toBe('Name,Note,Count\nAlice,"hello, ""world""",3\nBob,"line1\nline2",');
  });
});

describe('show types helpers', () => {
  const sampleView: ShowViewSpec = {
    pane: 'perf-overview',
    title: 'Performance Overview',
    threadId: 't-1',
    placement: 'right',
    at: 1_000,
    updatedAt: 2_000,
    blocks: [
      { type: 'stats', items: [{ label: 'Latency', value: '18ms' }] },
      { type: 'markdown', body: 'Hello' },
      { type: 'markdown', body: 'World' },
      {
        type: 'choice',
        prompt: 'Pick one',
        options: [{ label: 'A' }, { label: 'B' }],
      },
      {
        type: 'confirm',
        summary: 'Deploy?',
        answered: { confirmed: true, answeredAt: 3_000 },
      },
    ],
  };

  it('detects and counts pending interactive questions accurately', () => {
    expect(hasPendingQuestion(sampleView)).toBe(true);
    expect(countPendingQuestions([sampleView])).toBe(1);

    const answeredView: ShowViewSpec = {
      ...sampleView,
      blocks: sampleView.blocks.map((b) =>
        b.type === 'choice'
          ? { ...b, answered: { label: 'A', answeredAt: 4_000 } }
          : b
      ),
    };
    expect(hasPendingQuestion(answeredView)).toBe(false);
    expect(countPendingQuestions([sampleView, answeredView])).toBe(1);
  });

  it('summarizes block types, browser exportability, and relative time', () => {
    expect(isBrowserExportable(sampleView)).toBe(true);
    expect(
      isBrowserExportable({ ...sampleView, blocks: [], url: undefined })
    ).toBe(false);
    expect(blockTypeLabel('log')).toBe('Log en vivo');
    expect(summarizeBlockTypes(sampleView.blocks)).toEqual([
      { type: 'stats', label: 'Indicadores', count: 1 },
      { type: 'markdown', label: 'Markdown', count: 2 },
      { type: 'choice', label: 'Selección', count: 1 },
      { type: 'confirm', label: 'Confirmación', count: 1 },
    ]);

    expect(formatRelativeTime(10_000, 12_000)).toBe('ahora mismo');
    expect(formatRelativeTime(10_000, 35_000)).toBe('hace 25s');
    expect(formatRelativeTime(0, 100_000)).toBe('ahora mismo');
    expect(formatRelativeTime(0, 0)).toBe('ahora mismo');
    expect(formatRelativeTime(1_000, 121_000)).toBe('hace 2m');
    expect(formatRelativeTime(1_000, 7_201_000)).toBe('hace 2h');
    expect(formatRelativeTime(1_000, 172_801_000)).toBe('hace 2d');
  });
});
