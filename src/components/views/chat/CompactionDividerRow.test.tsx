import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import {
  CompactionDividerRow,
  ContextClearFade,
  formatCompactionTokenCount,
} from './CompactionDividerRow';

describe('CompactionDividerRow', () => {
  afterEach(() => {
    cleanup();
  });

  it('formats token counts cleanly with lowercase k and capital M', () => {
    expect(formatCompactionTokenCount(850)).toBe('850');
    expect(formatCompactionTokenCount(9800)).toBe('9.8k');
    expect(formatCompactionTokenCount(152000)).toBe('152k');
    expect(formatCompactionTokenCount(1250000)).toBe('1.3M');
    expect(formatCompactionTokenCount(12000000)).toBe('12M');
  });

  it('renders compacted state with before and after token counts', () => {
    render(<CompactionDividerRow state="compacted" tokensBefore={152000} tokensAfter={9800} />);

    const separator = screen.getByRole('separator');
    expect(separator.textContent).toContain('Context compacted');
    expect(separator.textContent).toContain('152k → 9.8k tokens');
  });

  it('renders idle compaction label and single-sided token counts', () => {
    const { rerender } = render(<CompactionDividerRow idle tokensBefore={210000} />);

    expect(screen.getByRole('separator').textContent).toContain('Compacted while idle');
    expect(screen.getByRole('separator').textContent).toContain('from 210k tokens');

    rerender(<CompactionDividerRow idle tokensAfter={9800} />);
    expect(screen.getByRole('separator').textContent).toContain('now 9.8k tokens');

    rerender(<CompactionDividerRow auto tokensBefore={205000} tokensAfter={41000} />);
    expect(screen.getByRole('separator').textContent).toContain('Auto-compacted');
    expect(screen.getByRole('separator').textContent).toContain('205k → 41k tokens');
  });

  it('renders running state with running data attribute', () => {
    render(<CompactionDividerRow state="running" />);

    const el = screen.getByRole('separator');
    expect(el.getAttribute('data-compaction-state')).toBe('running');
    expect(el.textContent).toContain('Compacting context…');
  });

  it('renders failed state with status role and detail tooltip', () => {
    render(<CompactionDividerRow state="failed" detail="Upstream timeout after 30s" />);

    const status = screen.getByRole('status');
    expect(status.getAttribute('data-compaction-state')).toBe('failed');
    expect(status.textContent).toContain('Compaction failed');
    const pill = status.querySelector('.compaction-divider__pill');
    expect(pill?.getAttribute('title')).toBe('Upstream timeout after 30s');
  });

  it('stays strictly non-expandable even when deterministic checkpoint summary metadata is provided', () => {
    render(
      <CompactionDividerRow
        mode="deterministic"
        tokensBefore={180000}
        tokensAfter={14500}
        summary="Preserved workspace edits and active test target."
        maskedToolOutputs={12}
        droppedReasoningBlocks={4}
      />
    );

    const separator = screen.getByRole('separator');
    expect(separator.textContent).toContain('Context compacted');
    expect(separator.textContent).toContain('180k → 15k tokens');
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText('Preserved workspace edits and active test target.')).toBeNull();
    expect(screen.queryByText(/tool outputs masked/i)).toBeNull();
    expect(screen.queryByText(/reasoning blocks dropped/i)).toBeNull();
  });

  it('applies clearing class and inert attribute in ContextClearFade', () => {
    const { container, rerender } = render(
      <ContextClearFade clearing={false}>
        <span>Transcript content</span>
      </ContextClearFade>
    );

    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.classList.contains('context-clear-fade--clearing')).toBe(false);
    expect(wrapper.hasAttribute('inert')).toBe(false);

    rerender(
      <ContextClearFade clearing={true}>
        <span>Transcript content</span>
      </ContextClearFade>
    );

    expect(wrapper.classList.contains('context-clear-fade--clearing')).toBe(true);
    expect(wrapper.hasAttribute('inert')).toBe(true);
  });

  it('preserves flex column containment in compaction-divider.css so transcripts stay scrollable and never overlap the composer', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const css = fs.readFileSync('src/components/views/chat/compaction-divider.css', 'utf8');
    const fadeBlock = css.match(/\.context-clear-fade\s*\{[^}]*\}/)?.[0] ?? '';

    expect(fadeBlock).toContain('display: flex;');
    expect(fadeBlock).toContain('flex-direction: column;');
    expect(fadeBlock).toMatch(/flex:\s*1 1 0;/);
    expect(fadeBlock).toContain('min-width: 0;');
    expect(fadeBlock).toContain('min-height: 0;');
  });

  it('uses compact subtle editorial density (10px icon, short hairlines, tight vertical rhythm)', async () => {
    const { container } = render(
      <CompactionDividerRow state="compacted" tokensBefore={152000} tokensAfter={9800} />
    );
    const icon = container.querySelector('.compaction-divider__icon');
    expect(icon?.getAttribute('width')).toBe('10');
    expect(icon?.getAttribute('height')).toBe('10');

    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const css = fs.readFileSync('src/components/views/chat/compaction-divider.css', 'utf8');
    const dividerBlock = css.match(/\.compaction-divider\s*\{[^}]*\}/)?.[0] ?? '';
    const ruleBlock = css.match(/\.compaction-divider__rule\s*\{[^}]*\}/)?.[0] ?? '';
    const pillBlock = css.match(/\.compaction-divider__pill\s*\{[^}]*\}/)?.[0] ?? '';

    expect(dividerBlock).toMatch(/margin:\s*-?\d+px\s+auto\s+\d+px/);
    const ruleMaxMatch = ruleBlock.match(/max-width:\s*(\d+)px/);
    expect(Number(ruleMaxMatch?.[1] ?? 999)).toBeLessThanOrEqual(48);
    expect(pillBlock).toMatch(/font-size:\s*10\.5px|font-size:\s*11px|var\(--text-badge/);
  });
});
