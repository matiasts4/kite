import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, fireEvent, act } from '@testing-library/react';
import * as syntaxModule from './syntax';
import * as shikiModule from '../../editor-pro/ShikiCodeHighlighter';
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
    const { container } = render(
      <VirtualizedCodeViewer text={text} targetLine={5} filePath="demo.ts" />
    );

    const codeLines = container.querySelectorAll('.files-code-line');
    const gutterLines = container.querySelectorAll('.files-gutter-line');
    expect(codeLines.length).toBe(12);
    expect(gutterLines.length).toBe(12);
    expect(codeLines[4]).toHaveClass('files-code-line--active');
    expect(gutterLines[4]).toHaveClass('files-gutter-line--active');
    expect(codeLines[0]?.textContent).toContain('const line_1');
    expect(codeLines[0]?.textContent).toContain('// marker-1');
  });

  it('virtualizes large files (> threshold) so DOM stays bounded instead of mounting all 3,000 lines', () => {
    expect(VIRTUALIZE_LINE_THRESHOLD).toBeLessThanOrEqual(200);
    const text = buildCodeLines(3000);
    const highlightSpy = vi.spyOn(shikiModule, 'highlightCodeSync');

    const { container, rerender } = render(<VirtualizedCodeViewer text={text} filePath="large.ts" />);

    const codeLines = container.querySelectorAll('.files-code-line');
    const gutterLines = container.querySelectorAll('.files-gutter-line');
    expect(codeLines.length).toBeGreaterThan(20);
    expect(codeLines.length).toBeLessThan(180);
    expect(gutterLines.length).toBe(codeLines.length);
    // Highlighting only runs for the bounded visible window (never all 3,000 lines at once)
    expect(highlightSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(highlightSpy.mock.calls.length).toBeLessThan(codeLines.length);

    // Re-rendering with identical text reuses memoized window tokens without re-highlighting
    const callsAfterMount = highlightSpy.mock.calls.length;
    rerender(<VirtualizedCodeViewer text={text} filePath="large.ts" />);
    expect(highlightSpy.mock.calls.length).toBe(callsAfterMount);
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

  it('uses direct translate3d window positioning and avoids churning DOM on small intra-step scrolls', () => {
    const text = buildCodeLines(1000);
    const { container } = render(<VirtualizedCodeViewer text={text} filePath="smooth.ts" />);
    const scrollEl = container.querySelector('.files-code-scroll') as HTMLDivElement;
    const codeWindow = container.querySelector('.files-code-window') as HTMLDivElement;
    const codeContainer = container.querySelector('.files-code') as HTMLDivElement;
    Object.defineProperty(scrollEl, 'clientHeight', { value: 480, configurable: true });

    expect(codeContainer.style.getPropertyValue('--files-code-offset-y')).toBe('');
    const initialTransform = codeWindow.style.transform;
    expect(initialTransform).toContain('translate3d');

    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });

    // Small scroll within the same 16-line step (16px * 5 = 80px) coalesces via rAF and keeps the window steady.
    act(() => {
      scrollEl.scrollTop = 80;
      fireEvent.scroll(scrollEl);
      scrollEl.scrollTop = 120;
      fireEvent.scroll(scrollEl);
    });
    expect(rafQueue).toHaveLength(1);
    act(() => {
      rafQueue.shift()?.(16);
    });
    expect(codeWindow.style.transform).toBe(initialTransform);

    // Big jump (> half viewport) flushes immediately and translates the window with translate3d.
    act(() => {
      scrollEl.scrollTop = 8000;
      fireEvent.scroll(scrollEl);
    });
    expect(codeWindow.style.transform).not.toBe(initialTransform);
    expect(codeWindow.style.transform).toContain('translate3d(0,');
  });
});
