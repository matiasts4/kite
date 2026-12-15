import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../../../lib/i18n/core';
import { ThinkingEffortSelector } from './ThinkingEffortSelector';
import type { DriverChoice } from '../../../../lib/session/types';

describe('ThinkingEffortSelector', () => {
  const fourTiers: DriverChoice[] = [
    { id: 'low', label: 'Low', detail: 'Quick responses with focused reasoning' },
    { id: 'medium', label: 'Medium', detail: 'Balanced reasoning for everyday tasks' },
    { id: 'high', label: 'High', detail: 'Deep reasoning and thorough analysis' },
    { id: 'xhigh', label: 'Very High', detail: 'Intensive multi-step reasoning and verification' },
  ];

  const fiveTiersWithOverthinking: DriverChoice[] = [
    ...fourTiers,
    { id: 'overthinking', label: 'Overthinking', detail: 'Exhaustive deliberation with deep self-critique' },
  ];

  beforeEach(() => {
    resetAppLocaleForTests('en');
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('renders dynamic radio stops, active tone badge, description, no reset button, and updates on click', () => {
    const onChange = vi.fn();
    render(
      <ThinkingEffortSelector
        choices={fourTiers}
        value="medium"
        defaultValue="medium"
        onChange={onChange}
        testId="thinking-selector"
      />,
    );

    const root = screen.getByTestId('thinking-selector');
    expect(root).toHaveAttribute('data-tone', 'medium');
    expect(root).not.toHaveAttribute('data-elevated');
    expect(screen.getByTestId('thinking-selector-elevated-aura')).not.toHaveAttribute('data-elevated');
    expect(screen.queryByTestId('thinking-selector-chroma-aura')).toBeNull();
    expect(screen.queryByTestId('thinking-selector-flow-particles')).toBeNull();
    expect(screen.queryByTestId('thinking-selector-ambient-sheen')).toBeNull();
    expect(screen.queryByTestId('thinking-selector-impact-burst')).toBeNull();
    expect(screen.getByRole('radiogroup', { name: 'Reasoning effort' })).toBeInTheDocument();
    expect(screen.getAllByRole('radio')).toHaveLength(4);
    expect(screen.getByRole('radio', { name: 'Medium' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText('Balanced reasoning for everyday tasks')).toBeInTheDocument();
    expect(screen.getByText('Default')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reset to default effort' })).toBeNull();
    expect(root.querySelector('.kite-thinking-selector__badge')).toBeNull();
    expect(root.querySelector('.kite-thinking-rail__float-tag')).toBeNull();

    fireEvent.click(screen.getByRole('radio', { name: 'Very High' }));
    expect(onChange).toHaveBeenCalledWith('xhigh');
    // Optimistically updates to elevated deep-purple peak tone + activates flowing particles, sheen & shockwave
    expect(root).toHaveAttribute('data-tone', 'peak');
    expect(root).toHaveAttribute('data-elevated', 'true');
    expect(screen.getByTestId('thinking-selector-elevated-aura')).toHaveAttribute('data-elevated', 'true');
    expect(screen.getByTestId('thinking-selector-chroma-aura')).toBeInTheDocument();
    expect(screen.getByTestId('thinking-selector-flow-particles')).toBeInTheDocument();
    expect(screen.getByTestId('thinking-selector-ambient-sheen')).toBeInTheDocument();
    expect(screen.getByTestId('thinking-selector-impact-burst')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Very High' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByRole('button', { name: 'Reset to default effort' })).toBeNull();
  });

  it('commits exactly once on real pointerDown + pointerUp + trailing click on a radio stop', () => {
    const onChange = vi.fn();
    render(
      <ThinkingEffortSelector
        choices={fourTiers}
        value="medium"
        defaultValue="medium"
        onChange={onChange}
        testId="thinking-pointer-click"
      />,
    );

    const veryHighStop = screen.getByRole('radio', { name: 'Very High' });
    fireEvent.pointerDown(veryHighStop, { button: 0, pointerId: 7, clientX: 300 });
    fireEvent.pointerUp(veryHighStop, { button: 0, pointerId: 7, clientX: 300 });
    fireEvent.click(veryHighStop);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('xhigh');
  });

  it('supports pointer drag scrubbing across the rounded rail and smooth halfway release commit', () => {
    const onChange = vi.fn();
    render(
      <ThinkingEffortSelector
        choices={fiveTiersWithOverthinking}
        value="low"
        defaultValue="medium"
        onChange={onChange}
        testId="thinking-drag"
      />,
    );

    const root = screen.getByTestId('thinking-drag');
    const rail = screen.getByTestId('thinking-drag-rail');
    vi.spyOn(rail, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 340,
      bottom: 32,
      width: 340,
      height: 32,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    // Drag from Low halfway toward High (~52% of 320px channel -> index 2 = High) and release
    fireEvent.pointerDown(rail, { button: 0, pointerId: 1, clientX: 20 });
    expect(rail).toHaveAttribute('data-dragging', 'true');

    fireEvent.pointerMove(rail, { pointerId: 1, clientX: 176 });
    expect(root).toHaveAttribute('data-tone', 'high');
    expect(screen.getByText('Deep reasoning and thorough analysis')).toBeInTheDocument();

    fireEvent.pointerUp(rail, { pointerId: 1, clientX: 176 });
    expect(rail).not.toHaveAttribute('data-dragging');
    expect(onChange).toHaveBeenCalledWith('high');
    // Stays optimistically settled on High inside cohesive Low->High gradient (not elevated)
    expect(screen.getByRole('radio', { name: 'High' })).toHaveAttribute('aria-checked', 'true');
    expect(root).toHaveAttribute('data-tone', 'high');
    expect(root).not.toHaveAttribute('data-elevated');

    // Drag all the way to Overthinking -> elevated overdrive tone + chromatic aura shockwave
    fireEvent.pointerDown(rail, { button: 0, pointerId: 2, clientX: 176 });
    fireEvent.pointerMove(rail, { pointerId: 2, clientX: 326 });
    expect(root).toHaveAttribute('data-tone', 'overdrive');
    expect(root).toHaveAttribute('data-elevated', 'true');
    expect(screen.getByTestId('thinking-drag-chroma-aura')).toBeInTheDocument();
    expect(screen.getByTestId('thinking-drag-impact-burst')).toBeInTheDocument();
    expect(screen.getByText('Exhaustive deliberation with deep self-critique')).toBeInTheDocument();
    fireEvent.pointerUp(rail, { pointerId: 2, clientX: 326 });
    expect(onChange).toHaveBeenLastCalledWith('overthinking');
  });

  it('supports keyboard navigation (ArrowRight, ArrowLeft, Home, End) with zero reset button', () => {
    const onChange = vi.fn();
    render(
      <ThinkingEffortSelector
        choices={fiveTiersWithOverthinking}
        value="high"
        defaultValue="medium"
        onChange={onChange}
        testId="thinking-kbd"
      />,
    );

    const group = screen.getByRole('radiogroup', { name: 'Reasoning effort' });
    expect(screen.queryByRole('button', { name: 'Reset to default effort' })).toBeNull();

    fireEvent.keyDown(group, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith('xhigh');

    fireEvent.keyDown(group, { key: 'End' });
    expect(onChange).toHaveBeenLastCalledWith('overthinking');

    fireEvent.keyDown(group, { key: 'Home' });
    expect(onChange).toHaveBeenLastCalledWith('low');

    fireEvent.keyDown(group, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith('medium');
  });

  it('localizes overthinking and very high dynamically when locale switches to es', () => {
    render(
      <ThinkingEffortSelector
        choices={fiveTiersWithOverthinking}
        value="overthinking"
        defaultValue="medium"
        onChange={vi.fn()}
      />,
    );

    expect(screen.getByRole('radio', { name: 'Very High' })).toBeInTheDocument();
    expect(screen.getByText('Exhaustive deliberation with deep self-critique')).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('radio', { name: 'Muy alto' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Overthinking' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText('Deliberación exhaustiva con autocrítica profunda')).toBeInTheDocument();
  });
});
