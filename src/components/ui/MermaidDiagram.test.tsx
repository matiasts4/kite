import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { MermaidDiagram, sanitizeMermaidSvg } from './MermaidDiagram';

const { initializeMock, renderMock } = vi.hoisted(() => ({
  initializeMock: vi.fn(),
  renderMock: vi.fn(),
}));

vi.mock('mermaid', () => ({
  default: {
    initialize: initializeMock,
    render: renderMock,
  },
}));

describe('MermaidDiagram XSS hardening', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('neutralizes script tags, inline event handlers, and javascript: links in sanitizeMermaidSvg', () => {
    const maliciousSvg = [
      '<svg xmlns="http://www.w3.org/2000/svg">',
      '<script>alert(1)</script>',
      '<g onclick="alert(2)"><rect width="10" height="10" /></g>',
      '<foreignObject><img src="x" onerror="alert(3)" /></foreignObject>',
      '<a href="javascript:alert(4)" xlink:href="javascript:alert(5)"><text>Click</text></a>',
      '<text>Safe node</text>',
      '</svg>',
    ].join('');

    const sanitized = sanitizeMermaidSvg(maliciousSvg);

    expect(sanitized).not.toMatch(/<script/i);
    expect(sanitized).not.toMatch(/onerror\s*=/i);
    expect(sanitized).not.toMatch(/onclick\s*=/i);
    expect(sanitized).not.toMatch(/javascript:/i);
    expect(sanitized).toContain('Safe node');
  });

  it('initializes mermaid with strict securityLevel and htmlLabels disabled, and sanitizes rendered SVG', async () => {
    renderMock.mockResolvedValue({
      svg: '<svg xmlns="http://www.w3.org/2000/svg"><text>Node</text><script>evil()</script><foreignObject><img src="x" onerror="evil()" /></foreignObject><a href="javascript:evil()"><text>Click</text></a></svg>',
    });

    const { container } = render(<MermaidDiagram code="graph TD; A-->B;" />);

    await waitFor(() => {
      expect(container.querySelector('.mermaid-svg-wrapper')).toBeInTheDocument();
    });

    expect(initializeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        securityLevel: 'strict',
        flowchart: expect.objectContaining({
          htmlLabels: false,
        }),
      }),
    );

    const wrapperHtml = container.querySelector('.mermaid-svg-wrapper')?.innerHTML ?? '';
    expect(wrapperHtml).not.toMatch(/<script/i);
    expect(wrapperHtml).not.toMatch(/onerror/i);
    expect(wrapperHtml).not.toMatch(/javascript:/i);
    expect(wrapperHtml).toContain('Node');
  });
});
