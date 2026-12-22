// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { formatTokenCount } from '../../lib/contextMonitor';
import { resetAppLocaleForTests } from '../../lib/i18n';
import { StatusBarContextRing } from './StatusBarContextRing';

describe('StatusBarContextRing', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
    resetAppLocaleForTests();
  });

  it('renders occupancy percentage, savings pill, and semantic severity thresholds', () => {
    const { rerender } = render(
      <StatusBarContextRing
        usedTokens={40_000}
        contextWindowTokens={100_000}
        savedTokens={12_000}
        savedPercent={28}
      />
    );

    const trigger = screen.getByTestId('statusbar-context-ring');
    const arc = screen.getByTestId('context-ring-arc');
    expect(trigger).toHaveAttribute('data-severity', 'normal');
    expect(arc).toHaveAttribute('stroke', 'var(--accent)');
    expect(screen.getByTestId('context-ring-pct')).toHaveTextContent('40%');
    expect(screen.getByTestId('context-ring-savings-pill')).toHaveTextContent('-28%');

    rerender(
      <StatusBarContextRing
        usedTokens={75_000}
        contextWindowTokens={100_000}
        savedTokens={5_000}
      />
    );
    expect(screen.getByTestId('statusbar-context-ring')).toHaveAttribute('data-severity', 'warning');
    expect(screen.getByTestId('context-ring-arc')).toHaveAttribute('stroke', 'var(--warning)');
    expect(screen.getByTestId('context-ring-savings-pill')).toHaveTextContent(
      `-${formatTokenCount(5_000)}`
    );

    rerender(
      <StatusBarContextRing
        usedTokens={92_000}
        contextWindowTokens={100_000}
        critical
      />
    );
    expect(screen.getByTestId('statusbar-context-ring')).toHaveAttribute('data-severity', 'danger');
    expect(screen.getByTestId('context-ring-arc')).toHaveAttribute('stroke', 'var(--danger)');
    expect(screen.queryByTestId('context-ring-savings-pill')).toBeNull();
  });

  it('handles zero context window safely without NaN', () => {
    render(<StatusBarContextRing usedTokens={1_000} contextWindowTokens={0} />);
    expect(screen.getByTestId('context-ring-pct')).toHaveTextContent('0%');
    expect(screen.getByTestId('statusbar-context-ring')).toHaveAttribute('data-severity', 'normal');
  });

  it('hides cleanly when known is false unless showWhenUnknown is true', () => {
    const { rerender } = render(
      <StatusBarContextRing
        size="composer"
        known={false}
        usedTokens={0}
        contextWindowTokens={200_000}
      />
    );
    expect(screen.queryByTestId('composer-context-ring')).toBeNull();

    rerender(
      <StatusBarContextRing
        size="composer"
        known={false}
        showWhenUnknown
        usedTokens={0}
        contextWindowTokens={200_000}
      />
    );
    expect(screen.getByTestId('composer-context-ring')).toBeInTheDocument();
  });

  it('opens a 340px focus-safe popover on hover after 150ms, closes after 100ms, and stays open on click', () => {
    vi.useFakeTimers();
    const onOpenChange = vi.fn();

    render(
      <StatusBarContextRing
        size="composer"
        known
        usedTokens={18_600}
        usedTokensExact={18_600}
        contextWindowTokens={200_000}
        windowTokensExact={200_000}
        percentageUnclamped={9.3}
        cachedTokens={6_200}
        source="exact"
        onOpenChange={onOpenChange}
      />
    );

    const trigger = screen.getByTestId('composer-context-ring');
    const mouseDownEvent = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    trigger.dispatchEvent(mouseDownEvent);
    expect(mouseDownEvent.defaultPrevented).toBe(true);

    fireEvent.mouseEnter(trigger);
    act(() => {
      vi.advanceTimersByTime(140);
    });
    expect(screen.queryByTestId('context-ring-popover')).toBeNull();

    act(() => {
      vi.advanceTimersByTime(20);
    });
    const popover = screen.getByTestId('context-ring-popover');
    expect(popover).toBeInTheDocument();
    expect(popover).toHaveStyle({ width: '340px' });
    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(screen.getByTestId('context-ring-hero-pct')).toHaveTextContent('9.3%');
    expect(screen.getByTestId('context-ring-free')).toHaveTextContent('181.4k free');
    expect(screen.getByTestId('context-ring-summary')).toHaveTextContent(
      '18.6k / 200k tokens · 6.2k cached'
    );
    expect(screen.getByTestId('context-ring-provenance')).toHaveTextContent('Exact');

    // Explicit click while open from hover keeps popover open (does not toggle closed)
    fireEvent.click(trigger);
    expect(screen.getByTestId('context-ring-popover')).toBeInTheDocument();

    // Moving from trigger into popover cancels delayed close
    fireEvent.mouseLeave(trigger);
    act(() => {
      vi.advanceTimersByTime(50);
    });
    fireEvent.mouseEnter(popover);
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(screen.getByTestId('context-ring-popover')).toBeInTheDocument();

    // Leaving popover closes after 100ms
    fireEvent.mouseLeave(popover);
    act(() => {
      vi.advanceTimersByTime(90);
    });
    expect(screen.getByTestId('context-ring-popover')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(20);
    });
    expect(screen.queryByTestId('context-ring-popover')).toBeNull();
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it('renders 3-column provider breakdown table, segmented bar, deferred section, 3-column kite-ctx strip, and Escape/outside close', () => {
    const onCompact = vi.fn();
    const onFreshContext = vi.fn();

    render(
      <div>
        <button type="button" data-testid="outside-target">Outside</button>
        <StatusBarContextRing
          size="composer"
          known
          usedTokens={120_000}
          usedTokensExact={120_000}
          contextWindowTokens={200_000}
          windowTokensExact={200_000}
          percentageUnclamped={60}
          autoCompactAtTokens={160_000}
          savedTokens={18_500}
          foldCount={7}
          cacheHitPct={42}
          hasSessionCtxData
          source="exact"
          rows={[
            { name: 'Messages', tokens: 80_000, percentage: 40 },
            { name: 'Tools', tokens: 40_000, percentage: 20 },
            { name: 'MCP schemas', tokens: 12_400, percentage: 6.2, deferred: true },
          ]}
          onCompact={onCompact}
          onFreshContext={onFreshContext}
        />
      </div>
    );

    const trigger = screen.getByTestId('composer-context-ring');
    fireEvent.click(trigger);

    const popover = screen.getByTestId('context-ring-popover');
    expect(popover).toHaveAttribute('data-placement', 'top');
    expect(screen.getByTestId('context-ring-hero-pct')).toHaveTextContent('60%');
    expect(screen.getByTestId('context-ring-free')).toHaveTextContent('80k free');
    expect(screen.getByTestId('context-ring-summary')).toHaveTextContent('120k / 200k tokens');
    expect(screen.getByTestId('context-ring-meter-fill')).toHaveAttribute('data-segmented', 'true');
    expect(screen.getByTestId('context-ring-autocompact-marker')).toHaveStyle({ left: '80%' });
    expect(screen.getByTestId('context-ring-autocompact-caption')).toHaveTextContent('Auto at 160k');

    const messagesRow = screen.getByTestId('context-ring-row-Messages');
    expect(messagesRow).toHaveTextContent('Messages');
    expect(messagesRow).toHaveTextContent('80k');
    expect(messagesRow).toHaveTextContent('40%');

    const toolsRow = screen.getByTestId('context-ring-row-Tools');
    expect(toolsRow).toHaveTextContent('Tools');
    expect(toolsRow).toHaveTextContent('40k');
    expect(toolsRow).toHaveTextContent('20%');

    expect(screen.queryByTestId('context-ring-breakdown-hint')).toBeNull();
    expect(screen.getByTestId('context-ring-deferred')).toHaveTextContent(
      'Loaded on demand. Not counted in the used total.'
    );
    expect(screen.getByTestId('context-ring-deferred-MCP schemas')).toHaveTextContent('12.4k');

    expect(screen.getByTestId('context-ring-metric-saved')).toHaveTextContent('18.5k');
    expect(screen.getByTestId('context-ring-metric-folds')).toHaveTextContent('7');
    expect(screen.getByTestId('context-ring-metric-cache')).toHaveTextContent('42%');

    // Escape closes popover
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('context-ring-popover')).toBeNull();

    // Outside click closes popover
    fireEvent.click(trigger);
    expect(screen.getByTestId('context-ring-popover')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByTestId('outside-target'));
    expect(screen.queryByTestId('context-ring-popover')).toBeNull();

    // Discreet Compact action fires and closes popover
    fireEvent.click(trigger);
    fireEvent.click(screen.getByTestId('context-ring-compact-btn'));
    expect(onCompact).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('context-ring-popover')).toBeNull();
  });

  it('renders honest scaled estimated breakdown table and Spanish labels when provider omits exact categories', () => {
    resetAppLocaleForTests('es');
    const onCompact = vi.fn();
    const onFreshContext = vi.fn();

    render(
      <StatusBarContextRing
        size="composer"
        known
        usedTokens={48_000}
        usedTokensExact={48_000}
        contextWindowTokens={200_000}
        windowTokensExact={200_000}
        percentageUnclamped={24}
        estimated
        source="estimated"
        windowSource="model-fallback"
        rows={[]}
        breakdown={{
          system: 18_000,
          messages: 20_000,
          tools: 10_000,
          memory: 0,
          files: 0,
        }}
        breakdownEstimated
        hasSessionCtxData={false}
        compactSupported
        compactionMode="deterministic"
        freshContextArmed
        onCompact={onCompact}
        onFreshContext={onFreshContext}
      />
    );

    fireEvent.click(screen.getByTestId('composer-context-ring'));
    expect(screen.getByText('Uso de contexto')).toBeInTheDocument();
    expect(screen.getByTestId('context-ring-provenance')).toHaveTextContent('Estimado');
    expect(screen.getByTestId('context-ring-hero-pct')).toHaveTextContent('~24%');
    expect(screen.getByTestId('context-ring-window-fallback')).toHaveTextContent(
      'La ventana usa una estimación conservadora del modelo'
    );
    expect(screen.getByTestId('context-ring-row-messages')).toHaveTextContent('Mensajes');
    expect(screen.getByTestId('context-ring-row-messages')).toHaveTextContent('20k');
    expect(screen.getByTestId('context-ring-row-system')).toHaveTextContent('Sistema y esquemas');
    expect(screen.getByTestId('context-ring-row-tools')).toHaveTextContent('Herramientas');
    expect(screen.getByTestId('context-ring-breakdown-hint')).toHaveTextContent(
      'Desglose estimado localmente desde este hilo'
    );
    expect(screen.getByTestId('context-ring-no-session-data')).toHaveTextContent(
      'Sin registros de kite-ctx en esta sesión'
    );
    expect(screen.queryByTestId('context-ring-session-row')).toBeNull();

    const compactBtn = screen.getByTestId('context-ring-compact-btn');
    expect(compactBtn).toBeEnabled();
    expect(compactBtn).toHaveAttribute(
      'title',
      'Compactar localmente con resumen determinista de 4 capas'
    );

    const freshBtn = screen.getByTestId('context-ring-fresh-context-btn');
    expect(freshBtn).toHaveAttribute('data-armed', 'true');
    expect(freshBtn).toHaveTextContent('Contexto fresco listo');
    fireEvent.click(freshBtn);
    expect(onFreshContext).toHaveBeenCalledTimes(1);
  });

  it('shows estimated note without fabricating categories when both rows and breakdown are empty', () => {
    render(
      <StatusBarContextRing
        size="composer"
        known
        usedTokens={48_000}
        usedTokensExact={48_000}
        contextWindowTokens={200_000}
        windowTokensExact={200_000}
        percentageUnclamped={24}
        estimated
        rows={[]}
      />
    );

    fireEvent.click(screen.getByTestId('composer-context-ring'));
    expect(screen.queryByTestId('context-ring-categories')).toBeNull();
    expect(screen.getByTestId('context-ring-estimated-note')).toHaveTextContent(
      'Estimated from the last response.'
    );
  });

  it('disables Compact button while isCompacting is true', () => {
    const onCompact = vi.fn();
    render(
      <StatusBarContextRing
        usedTokens={20_000}
        contextWindowTokens={100_000}
        isCompacting
        onCompact={onCompact}
      />
    );
    fireEvent.click(screen.getByTestId('statusbar-context-ring'));
    const compactBtn = screen.getByTestId('context-ring-compact-btn');
    expect(compactBtn).toBeDisabled();
    expect(compactBtn).toHaveTextContent('Compacting…');
    fireEvent.click(compactBtn);
    expect(onCompact).not.toHaveBeenCalled();
  });

  it('renders calm Ready and Compacted states when showWhenUnknown is enabled', () => {
    const { rerender } = render(
      <StatusBarContextRing
        size="composer"
        known={false}
        showWhenUnknown
        usedTokens={0}
        contextWindowTokens={1_000_000}
        autoCompactAtTokens={200_000}
      />
    );

    fireEvent.click(screen.getByTestId('composer-context-ring'));
    expect(screen.getByTestId('context-ring-provenance')).toHaveTextContent('Ready');
    expect(screen.getByTestId('context-ring-hero-pct')).toHaveTextContent('0%');
    expect(screen.getByTestId('context-ring-free')).toHaveTextContent('1M free');
    expect(screen.getByTestId('context-ring-summary')).toHaveTextContent('0 / 1M tokens');
    expect(screen.getByTestId('context-ring-autocompact-caption')).toHaveTextContent('Auto at 200k');

    rerender(
      <StatusBarContextRing
        size="composer"
        known={false}
        showWhenUnknown
        postCompaction
        usedTokens={0}
        contextWindowTokens={1_000_000}
        autoCompactAtTokens={200_000}
      />
    );
    expect(screen.getByTestId('context-ring-provenance')).toHaveTextContent('Compacted');
    expect(screen.getByTestId('context-ring-hero-pct')).toHaveTextContent('—');
    expect(screen.queryByTestId('context-ring-free')).toBeNull();
    expect(screen.getByTestId('context-ring-summary')).toHaveTextContent(
      'Context compacted · 1M window'
    );
  });
});
