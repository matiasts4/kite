import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const {
  mockReadToolVisibility,
  mockWriteToolVisibility,
  mockReadDefaultFollowUp,
  mockWriteDefaultFollowUp,
} = vi.hoisted(() => ({
  mockReadToolVisibility: vi.fn(),
  mockWriteToolVisibility: vi.fn(),
  mockReadDefaultFollowUp: vi.fn(),
  mockWriteDefaultFollowUp: vi.fn(),
}));

vi.mock('../chat/toolVisibility', () => ({
  readToolVisibility: mockReadToolVisibility,
  writeToolVisibility: mockWriteToolVisibility,
}));

vi.mock('../chat/composerPrimaryAction', () => ({
  readDefaultFollowUp: mockReadDefaultFollowUp,
  writeDefaultFollowUp: mockWriteDefaultFollowUp,
}));

import { ChatSettingsTab } from './ChatSettingsTab';

describe('ChatSettingsTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockReadToolVisibility.mockReturnValue('show-all');
    mockReadDefaultFollowUp.mockReturnValue('queue');
  });

  afterEach(() => {
    cleanup();
  });

  it('renders both radiogroups with accessible radio rows and neutral selection state', () => {
    render(<ChatSettingsTab />);

    const groups = screen.getAllByRole('radiogroup');
    expect(groups).toHaveLength(2);

    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(6);

    expect(radios[0].getAttribute('aria-checked')).toBe('true');
    expect(radios[0].classList.contains('settings-choice-row')).toBe(true);
    expect(radios[0].classList.contains('is-selected')).toBe(true);
    expect(radios[0].querySelector('.settings-radio-dot')?.classList.contains('is-selected')).toBe(true);

    expect(radios[1].getAttribute('aria-checked')).toBe('false');
    expect(radios[1].classList.contains('is-selected')).toBe(false);
    expect(radios[1].querySelector('.settings-radio-dot')?.classList.contains('is-selected')).toBe(false);

    expect(radios[4].getAttribute('aria-checked')).toBe('true');
    expect(radios[4].classList.contains('is-selected')).toBe(true);
    expect(radios[5].getAttribute('aria-checked')).toBe('false');
  });

  it('switches tool visibility and follow-up mode when radio rows are clicked', () => {
    render(<ChatSettingsTab />);

    const radios = screen.getAllByRole('radio');
    fireEvent.click(radios[3]);

    expect(mockWriteToolVisibility).toHaveBeenCalledWith('zen');
    expect(radios[3].getAttribute('aria-checked')).toBe('true');
    expect(radios[3].classList.contains('is-selected')).toBe(true);
    expect(radios[3].querySelector('.settings-radio-dot')?.classList.contains('is-selected')).toBe(true);
    expect(radios[0].getAttribute('aria-checked')).toBe('false');
    expect(radios[0].classList.contains('is-selected')).toBe(false);

    fireEvent.click(radios[5]);

    expect(mockWriteDefaultFollowUp).toHaveBeenCalledWith('steer');
    expect(radios[5].getAttribute('aria-checked')).toBe('true');
    expect(radios[5].classList.contains('is-selected')).toBe(true);
    expect(radios[4].getAttribute('aria-checked')).toBe('false');
    expect(radios[4].classList.contains('is-selected')).toBe(false);
  });
});
