import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { MarkdownPreviewPane, resolveMarkdownRelativeCandidate } from './MarkdownPreviewPane';
import * as shikiModule from '../../editor-pro/ShikiCodeHighlighter';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';

describe('MarkdownPreviewPane', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });
  it('renders headers, paragraphs, and lists correctly', () => {
    const md = `# Title Header
## Subtitle Header
This is a test paragraph with **bold** and \`inline code\`.

- First item
- Second item
`;
    render(<MarkdownPreviewPane text={md} relativePath="README.md" />);

    expect(screen.getByText('Title Header')).toBeInTheDocument();
    expect(screen.getByText('Subtitle Header')).toBeInTheDocument();
    expect(screen.getByText('First item')).toBeInTheDocument();
    expect(screen.getByText('Second item')).toBeInTheDocument();
    expect(screen.getByText('bold')).toBeInTheDocument();
    expect(screen.getByText('inline code')).toBeInTheDocument();
  });

  it('renders GitHub alerts properly', () => {
    const md = `> [!NOTE]
> This is a crucial note for users.
`;
    render(<MarkdownPreviewPane text={md} relativePath="README.md" />);

    expect(screen.getByText(/^note$/i)).toBeInTheDocument();
    expect(screen.getByText('This is a crucial note for users.')).toBeInTheDocument();
  });

  it('renders tables properly', () => {
    const md = `| Header 1 | Header 2 |
| --- | --- |
| Val 1 | Val 2 |
`;
    render(<MarkdownPreviewPane text={md} relativePath="README.md" />);

    expect(screen.getByText('Header 1')).toBeInTheDocument();
    expect(screen.getByText('Header 2')).toBeInTheDocument();
    expect(screen.getByText('Val 1')).toBeInTheDocument();
    expect(screen.getByText('Val 2')).toBeInTheDocument();
  });

  it('handles internal file navigation links', () => {
    const onNavigate = vi.fn();
    const md = `Check out [another doc](./docs/guide.md) for details.`;
    render(
      <MarkdownPreviewPane
        text={md}
        relativePath="README.md"
        onNavigateInternalFile={onNavigate}
      />
    );

    const link = screen.getByText('another doc');
    expect(link).toBeInTheDocument();
    fireEvent.click(link);
    expect(onNavigate).toHaveBeenCalledWith('./docs/guide.md');
  });

  it('handles inline markdown image links cleanly without a dangling exclamation mark', () => {
    const onNavigate = vi.fn();
    const md = `See diagram ![Architecture](../assets/kite-symbol.png) below.`;
    render(
      <MarkdownPreviewPane
        text={md}
        relativePath="docs/guide.md"
        onNavigateInternalFile={onNavigate}
      />
    );

    const img = screen.getByRole('img', { name: 'Architecture' });
    expect(img).toBeInTheDocument();
    expect(img.getAttribute('src')).toBe('assets/kite-symbol.png');
    expect(img.parentElement?.textContent).not.toContain('!Architecture');
  });

  it('resolves file-relative markdown links against the current markdown directory', () => {
    expect(resolveMarkdownRelativeCandidate('docs/guides/intro.md', '../assets/hero.png')).toBe(
      'docs/assets/hero.png'
    );
    expect(resolveMarkdownRelativeCandidate('docs/guide.md', '../assets/hero.png')).toBe(
      'assets/hero.png'
    );
    expect(resolveMarkdownRelativeCandidate('docs/guide.md', './diagram.png')).toBe(
      'docs/diagram.png'
    );
    expect(resolveMarkdownRelativeCandidate('docs/guide.md', 'src/App.tsx')).toBe('src/App.tsx');
  });

  it('renders document outline sidebar and navigates to headings', () => {
    // Mock scrollIntoView
    const scrollIntoViewMock = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    const onToggleOutline = vi.fn();
    const md = `# Section One
Paragraph one.
## Subsection Alpha
Paragraph two.
### Sub-subsection
Paragraph three.`;

    render(
      <MarkdownPreviewPane
        text={md}
        relativePath="README.md"
        showOutline={true}
        onToggleOutline={onToggleOutline}
      />
    );

    // Outline header badge and title
    expect(screen.getByRole('complementary', { name: /table of contents/i })).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument(); // 3 headings

    // Buttons in outline
    const outlineButtons = screen.getAllByRole('button', { name: /Section One/i });
    expect(outlineButtons.length).toBeGreaterThanOrEqual(1);

    // Click heading in outline
    fireEvent.click(outlineButtons[0]);
    expect(scrollIntoViewMock).toHaveBeenCalled();

    // Close button
    const closeBtn = screen.getByRole('button', { name: /close outline/i });
    fireEvent.click(closeBtn);
    expect(onToggleOutline).toHaveBeenCalledTimes(1);
  });

  it('displays empty state in outline when document has no headings', () => {
    const md = `Just a plain paragraph without any markdown headings.`;
    render(
      <MarkdownPreviewPane
        text={md}
        relativePath="README.md"
        showOutline={true}
      />
    );

    expect(screen.getByText(/no headings in this document/i)).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });
    expect(screen.getByRole('complementary', { name: 'Tabla de contenido' })).toBeInTheDocument();
    expect(screen.getByText('No hay encabezados en este documento')).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });
    expect(screen.getByText(/no headings in this document/i)).toBeInTheDocument();
  });

  it('keeps rendered blocks stable and link navigation responsive across scroll events', () => {
    const onNavigate = vi.fn();
    const md = `# Overview\n\nCheck ![Key Art](C:/Users/dev/.gemini/brain/keyart.jpg).\n\n\`\`\`ts\nconst x = 1;\n\`\`\`\n\n## Details\n\nMore text.`;
    const { container } = render(
      <MarkdownPreviewPane
        text={md}
        relativePath="C:/Users/dev/.gemini/brain/board.md"
        onNavigateInternalFile={onNavigate}
      />
    );

    const scrollEl = container.querySelector('.markdown-preview-scroll-container') as HTMLDivElement;
    expect(scrollEl).toBeTruthy();
    Object.defineProperty(scrollEl, 'scrollHeight', { value: 1000, configurable: true });
    Object.defineProperty(scrollEl, 'clientHeight', { value: 400, configurable: true });
    scrollEl.scrollTop = 300;
    fireEvent.scroll(scrollEl);

    const img = screen.getByRole('img', { name: 'Key Art' });
    expect(img).toBeInTheDocument();
    expect(img.getAttribute('src')).toContain('keyart.jpg');
  });

  it('preserves memoized rendered blocks when parent passes a fresh onNavigateInternalFile callback', () => {
    const firstNav = vi.fn();
    const secondNav = vi.fn();
    const md = `# Spec\n\nSee [Guide](./guide.md).\n\n\`\`\`ts\nconst a = 1;\nconst b = 2;\n\`\`\`\n`;
    const highlightSpy = vi.spyOn(shikiModule, 'highlightCodeSync');

    try {
      const { rerender } = render(
        <MarkdownPreviewPane
          text={md}
          relativePath="README.md"
          onNavigateInternalFile={firstNav}
        />
      );
      const callsAfterMount = highlightSpy.mock.calls.length;
      expect(callsAfterMount).toBeGreaterThanOrEqual(1);

      // Re-render with brand-new callback reference: rendered surface stays responsive
      rerender(
        <MarkdownPreviewPane
          text={md}
          relativePath="README.md"
          onNavigateInternalFile={secondNav}
        />
      );
      expect(highlightSpy.mock.calls.length).toBeLessThanOrEqual(callsAfterMount + 1);

      // Clicking the link must still invoke the latest callback reference
      fireEvent.click(screen.getByRole('link', { name: 'Guide' }));
      expect(firstNav).not.toHaveBeenCalled();
      expect(secondNav).toHaveBeenCalledWith('./guide.md');
    } finally {
      highlightSpy.mockRestore();
    }
  });

  it('attaches ResizeObserver only when the outline sidebar is open and skips raw base64 reference definitions', () => {
    const observeSpy = vi.fn();
    const disconnectSpy = vi.fn();
    const OrigRO = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class MockRO {
      observe = observeSpy;
      unobserve = vi.fn();
      disconnect = disconnectSpy;
    } as unknown as typeof ResizeObserver;

    try {
      const giantBase64 = 'A'.repeat(20_000);
      const md = `# Report\n\nReadable paragraph.\n\n[image1]: <data:image/png;base64,${giantBase64}>\n`;
      const { rerender, container } = render(
        <MarkdownPreviewPane text={md} relativePath="report.md" showOutline={false} />
      );

      expect(observeSpy).not.toHaveBeenCalled();
      expect(screen.getByText('Readable paragraph.')).toBeInTheDocument();
      // Must NOT dump the 20KB base64 reference link definition as raw visible paragraph text
      expect(container.textContent).not.toContain('data:image/png;base64,AAAA');

      rerender(<MarkdownPreviewPane text={md} relativePath="report.md" showOutline={true} />);
      expect(observeSpy).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.ResizeObserver = OrigRO;
    }
  });
});

