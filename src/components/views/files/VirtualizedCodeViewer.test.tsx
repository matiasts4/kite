import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, fireEvent, act } from '@testing-library/react';
import * as syntaxModule from './syntax';
import {
  VirtualizedCodeViewer,
  VIRTUALIZE_LINE_THRESHOLD,
} from './VirtualizedCodeViewer';

function buildCodeLines(count: number): string {
  const lines: string[] = [];
  for (let i = 1; i <= count; i += 1) {
    lines.push(`const line_${i}: number = ${i}; // marker-${i}`);
  }
  return lines.join('\n');
}

describe('VirtualizedCodeViewer & mega-line syntax guard', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders small files (<= threshold) directly with syntax highlighting and line numbers', () => {
    const text = buildCodeLines(12);
    const { container } = render(<VirtualizedCodeViewer text={text} targetLine={5} />);

    const codeLines = container.querySelectorAll('.files-code-line');
    const gutterLines = container.querySelectorAll('.files-gutter-line');
    expect(codeLines.length).toBe(12);
    expect(gutterLines.length).toBe(12);
    expect(codeLines[4]).toHaveClass('files-code-line--active');
    expect(gutterLines[4]).toHaveClass('files-gutter-line--active');
    expect(container.querySelector('.token-keyword')?.textContent).toBe('const');
    expect(container.querySelector('.token-comment')?.textContent).toContain('// marker-1');
  });

  it('virtualizes large files (> threshold) so DOM stays bounded instead of mounting all 3,000 lines', () => {
    expect(VIRTUALIZE_LINE_THRESHOLD).toBeLessThanOrEqual(200);
    const text = buildCodeLines(3000);
    const tokenizeSpy = vi.spyOn(syntaxModule, 'tokenizeLine');

    const { container, rerender } = render(<VirtualizedCodeViewer text={text} />);

    const codeLines = container.querySelectorAll('.files-code-line');
    const gutterLines = container.querySelectorAll('.files-gutter-line');
    expect(codeLines.length).toBeGreaterThan(20);
    expect(codeLines.length).toBeLessThan(180);
    expect(gutterLines.length).toBe(codeLines.length);
    // Tokenization only ran for the visible window, never all 3,000 lines
    expect(tokenizeSpy.mock.calls.length).toBe(codeLines.length);

    // Re-rendering with identical text reuses cached line tokens without re-tokenizing
    const callsAfterMount = tokenizeSpy.mock.calls.length;
    rerender(<VirtualizedCodeViewer text={text} />);
    expect(tokenizeSpy.mock.calls.length).toBe(callsAfterMount);
  });

  it('updates the visible window when scrolling deep into a large file and when jumping to targetLine', () => {
    const text = buildCodeLines(3000);
    const { container, rerender } = render(<VirtualizedCodeViewer text={text} />);

    const scrollEl = container.querySelector('.files-code-scroll') as HTMLDivElement;
    expect(scrollEl).toBeTruthy();
    Object.defineProperty(scrollEl, 'clientHeight', { value: 480, configurable: true });

    // Scroll deep to around line 1500 (1500 * 16 = 24000px)
    act(() => {
      scrollEl.scrollTop = 24000;
      fireEvent.scroll(scrollEl);
    });

    const mountedAfterScroll = Array.from(container.querySelectorAll('.files-gutter-line')).map(
      (el) => Number(el.textContent)
    );
    expect(mountedAfterScroll.length).toBeLessThan(180);
    expect(mountedAfterScroll).toContain(1500);
    expect(mountedAfterScroll).not.toContain(1);

    // Jumping to targetLine 2400 immediately brings line 2400 into the rendered window & highlights it
    rerender(<VirtualizedCodeViewer text={text} targetLine={2400} />);
    const activeCodeLine = container.querySelector('.files-code-line--active');
    const activeGutterLine = container.querySelector('.files-gutter-line--active');
    expect(activeCodeLine?.textContent).toContain('line_2400');
    expect(activeGutterLine?.textContent).toBe('2400');
  });

  it('skips regex token explosion on mega-long single lines (> MAX_TOKENIZE_LINE_CHARS)', () => {
    const megaLine = `{"a":${'"x",'.repeat(2500)}"end":1}`;
    expect(megaLine.length).toBeGreaterThan(syntaxModule.MAX_TOKENIZE_LINE_CHARS);

    const tokens = syntaxModule.tokenizeLine(megaLine);
    expect(tokens).toHaveLength(1);
    expect(tokens[0].text).toBe(megaLine);
    expect(tokens[0].className).toBeUndefined();
  });
});
