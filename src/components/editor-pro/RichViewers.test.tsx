import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  CsvTableViewer,
  detectDelimiter,
  parseDelimitedText,
} from './CsvTableViewer';
import { ImageDiffViewer } from './ImageDiffViewer';

describe('CsvTableViewer and RFC-4180 parser', () => {
  it('parses quoted fields, escaped quotes, embedded newlines, CRLF, and TSV delimiters', () => {
    const csv = 'name,note,score\r\n"Alice, A.","Says ""hi""\nline2",10\r\nBob,Plain,2\r\n';
    const parsed = parseDelimitedText(csv);
    expect(parsed.delimiter).toBe(',');
    expect(parsed.headers).toEqual(['name', 'note', 'score']);
    expect(parsed.rows).toEqual([
      ['Alice, A.', 'Says "hi"\nline2', '10'],
      ['Bob', 'Plain', '2'],
    ]);

    const tsv = 'id\tlabel\n1\tOne\n2\tTwo';
    expect(detectDelimiter(tsv, 'data/items.tsv')).toBe('\t');
    expect(parseDelimitedText(tsv, { filePath: 'data/items.tsv' }).rows).toEqual([
      ['1', 'One'],
      ['2', 'Two'],
    ]);
  });

  it('filters rows case-insensitively and sorts numerically ascending/descending', () => {
    const csv = ['item,count', 'beta,10', 'alpha,2', 'gamma,30'].join('\n');
    render(<CsvTableViewer content={csv} />);

    const getOrder = () =>
      screen
        .getAllByRole('row')
        .slice(1)
        .map((r) => r.textContent ?? '');

    expect(getOrder()[0]).toContain('beta');

    fireEvent.click(screen.getByRole('button', { name: 'count' }));
    expect(getOrder()[0]).toContain('alpha');
    expect(getOrder()[2]).toContain('gamma');

    fireEvent.click(screen.getByRole('button', { name: 'count' }));
    expect(getOrder()[0]).toContain('gamma');
    expect(getOrder()[2]).toContain('alpha');

    fireEvent.change(screen.getByLabelText('Filter table rows'), { target: { value: 'ALP' } });
    expect(screen.getAllByRole('row').slice(1)).toHaveLength(1);
    expect(screen.getByText('alpha')).toBeInTheDocument();
  });

  it('caps rendered DOM rows using virtual-friendly windowing', () => {
    const rows = Array.from({ length: 250 }, (_, idx) => `row-${idx},${idx}`);
    const csv = ['name,value', ...rows].join('\n');
    render(<CsvTableViewer content={csv} maxVisibleRows={25} />);

    expect(screen.getByText('CSV · 250 / 250 rows')).toBeInTheDocument();
    // header + 25 visible rows + 1 bottom spacer row = 27 tr elements
    const renderedRows = screen.getAllByRole('row');
    expect(renderedRows.length).toBeLessThanOrEqual(27);
  });
});

describe('ImageDiffViewer', () => {
  it('switches between side-by-side, swipe slider, and onion-skin opacity modes', () => {
    render(
      <ImageDiffViewer
        beforeSrc="data:image/png;base64,OLD"
        afterSrc="data:image/png;base64,NEW"
        beforeLabel="Old"
        afterLabel="New"
        alt="Mockup"
      />
    );

    expect(screen.getByAltText('Mockup (Old)')).toBeInTheDocument();
    expect(screen.getByAltText('Mockup (New)')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Swipe' }));
    const swipeSlider = screen.getByLabelText('Swipe comparison position');
    fireEvent.change(swipeSlider, { target: { value: '75' } });
    expect(screen.getByTestId('pro-img-diff-swipe-clip')).toHaveStyle({
      clipPath: 'inset(0 25% 0 0)',
    });

    fireEvent.click(screen.getByRole('button', { name: 'Onion skin' }));
    const opacitySlider = screen.getByLabelText('Onion skin opacity');
    fireEvent.change(opacitySlider, { target: { value: '30' } });
    expect(screen.getByTestId('pro-img-diff-onion-overlay')).toHaveStyle({
      opacity: '0.3',
    });
  });

  it('shows clear placeholders for missing before or after images', () => {
    const { rerender } = render(<ImageDiffViewer afterSrc="data:image/png;base64,NEW" />);
    expect(screen.getByText('No previous image')).toBeInTheDocument();

    rerender(<ImageDiffViewer beforeSrc="data:image/png;base64,OLD" />);
    expect(screen.getByText('Image deleted')).toBeInTheDocument();
  });
});
