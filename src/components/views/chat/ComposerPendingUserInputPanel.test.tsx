import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import {
  ComposerPendingUserInputPanel,
  type PendingQuestion,
} from './ComposerPendingUserInputPanel';

const SINGLE_QUESTION: PendingQuestion[] = [
  {
    id: 'q1',
    header: 'Select deployment target',
    options: ['Staging', 'Production'],
    allowCustomAnswer: true,
  },
];

const MULTI_QUESTION: PendingQuestion[] = [
  {
    id: 'q1',
    header: 'Pick checks to run',
    options: ['Unit tests', 'Typecheck', 'Design lint'],
    multiSelect: true,
  },
  {
    id: 'q2',
    header: 'Confirm branch',
    options: ['Current branch', 'New worktree'],
  },
];

describe('ComposerPendingUserInputPanel', () => {
  afterEach(() => {
    resetAppLocaleForTests('en');
    vi.useRealTimers();
  });

  it('renders console surface with numbered keycaps and selects via click or digit hotkey', () => {
    const onSubmit = vi.fn();
    render(
      <ComposerPendingUserInputPanel questions={SINGLE_QUESTION} onSubmit={onSubmit} />,
    );

    expect(screen.getByTestId('composer-pending-user-input')).toBeInTheDocument();
    expect(screen.getByText('1 of 1')).toBeInTheDocument();
    expect(screen.getByText('Select deployment target')).toBeInTheDocument();

    const keycaps = screen.getAllByTestId('pending-input-keycap');
    expect(keycaps.map((el) => el.textContent)).toEqual(['1', '2']);

    fireEvent.keyDown(window, { key: '2' });
    expect(onSubmit).toHaveBeenCalledWith({ q1: 'Production' });
  });

  it('submits custom answer via form submit and does not trigger digit hotkeys while typing', () => {
    const onSubmit = vi.fn();
    render(
      <ComposerPendingUserInputPanel questions={SINGLE_QUESTION} onSubmit={onSubmit} />,
    );

    const input = screen.getByLabelText('Custom answer');
    fireEvent.keyDown(input, { key: '1' });
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: 'Canary cluster' } });
    fireEvent.submit(input.closest('form')!);
    expect(onSubmit).toHaveBeenCalledWith({ q1: 'Canary cluster' });
  });

  it('supports multi-select toggling and advances through multi-step questions', () => {
    const onSubmit = vi.fn();
    render(
      <ComposerPendingUserInputPanel questions={MULTI_QUESTION} onSubmit={onSubmit} />,
    );

    const unitBtn = screen.getByRole('button', { name: /Unit tests/i });
    const lintBtn = screen.getByRole('button', { name: /Design lint/i });
    fireEvent.click(unitBtn);
    fireEvent.click(lintBtn);
    expect(unitBtn).toHaveAttribute('aria-pressed', 'true');
    expect(lintBtn).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByText('2 of 2')).toBeInTheDocument();
    expect(screen.getByText('Confirm branch')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /New worktree/i }));
    expect(onSubmit).toHaveBeenCalledWith({
      q1: 'Unit tests, Design lint',
      q2: 'New worktree',
    });
  });

  it('updates labels in Spanish locale', () => {
    render(
      <ComposerPendingUserInputPanel questions={SINGLE_QUESTION} onSubmit={vi.fn()} />,
    );
    act(() => {
      setAppLocale('es');
    });
    expect(screen.getByText('1 de 1')).toBeInTheDocument();
    expect(screen.getByLabelText('Respuesta personalizada')).toBeInTheDocument();
  });
});
