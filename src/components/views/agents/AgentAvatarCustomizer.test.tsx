import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import {
  AgentAvatarCustomizer,
  ACCESSORIES,
  AURAS,
  FORMS,
  EYES,
  SWATCHES,
  FORM_NAMES,
  EYE_NAMES,
  getFormPath,
} from './AgentAvatarCustomizer';
import type { AvatarChoice } from '../../AgentAvatar';

describe('AgentAvatarCustomizer (Companion Studio)', () => {
  it('preserves exported geometry constants and helper', () => {
    expect(FORMS.length).toBe(8);
    expect(EYES.length).toBe(5);
    expect(AURAS.length).toBe(5);
    expect(ACCESSORIES.length).toBe(6);
    expect(SWATCHES.length).toBe(12);
    expect(FORM_NAMES.capsule).toBe('Capsule');
    expect(EYE_NAMES.visor).toBe('Visor');
    expect(getFormPath('diamond')).toContain('M ');
  });

  it('renders collapsed summary and expands studio with 84px reactive preview, state pills, and zero Core Preview tabs', () => {
    const onUpdateAvatar = vi.fn();
    const onResetAvatar = vi.fn();

    const { container } = render(
      <AgentAvatarCustomizer
        effectiveId="agent-orion"
        customAvatar={null}
        onUpdateAvatar={onUpdateAvatar}
        onResetAvatar={onResetAvatar}
      />
    );

    expect(screen.getByText('Generated')).toBeInTheDocument();
    const customizeBtn = screen.getByRole('button', { name: 'Customize' });
    fireEvent.click(customizeBtn);

    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Core/i })).not.toBeInTheDocument();

    const previewSvg = container.querySelector('.ap-studio__stage svg.agent-avatar');
    expect(previewSvg).toBeInTheDocument();
    expect(previewSvg).toHaveAttribute('width', '84');
    expect(previewSvg).toHaveAttribute('height', '84');

    fireEvent.click(screen.getByRole('button', { name: 'Working' }));
    expect(previewSvg).toHaveAttribute('data-state', 'running');

    fireEvent.click(screen.getByRole('button', { name: 'Alert' }));
    expect(previewSvg).toHaveAttribute('data-state', 'needsYou');

    fireEvent.click(screen.getByRole('button', { name: 'Idle' }));
    expect(previewSvg).toHaveAttribute('data-state', 'idle');

    fireEvent.click(screen.getByRole('button', { name: 'Poke' }));
    const stageWrap = container.querySelector('.ap-studio__stage [data-interactive="true"]');
    expect(stageWrap).toHaveAttribute('data-poked', 'true');
  });

  it('supports Companion customization (8 shapes, 5 eyes, accessories, redesigned auras, 12 colours, Shuffle & Reset)', () => {
    const onUpdateAvatar = vi.fn();
    const onResetAvatar = vi.fn();
    const initial: AvatarChoice = {
      form: 'squircle',
      swatch: 0,
      eyes: 'oval',
      aura: 'none',
      accessory: 'none',
    };

    render(
      <AgentAvatarCustomizer
        effectiveId="agent-orion"
        customAvatar={initial}
        onUpdateAvatar={onUpdateAvatar}
        onResetAvatar={onResetAvatar}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Customize' }));

    fireEvent.click(screen.getByRole('button', { name: 'Capsule' }));
    expect(onUpdateAvatar).toHaveBeenLastCalledWith(
      expect.objectContaining({ form: 'capsule' })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Visor' }));
    expect(onUpdateAvatar).toHaveBeenLastCalledWith(
      expect.objectContaining({ eyes: 'visor' })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Wizard' }));
    expect(onUpdateAvatar).toHaveBeenLastCalledWith(
      expect.objectContaining({ accessory: 'wizard' })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Orbit' }));
    expect(onUpdateAvatar).toHaveBeenLastCalledWith(
      expect.objectContaining({ aura: 'orbit' })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Colour 6' }));
    expect(onUpdateAvatar).toHaveBeenLastCalledWith(
      expect.objectContaining({ swatch: 5 })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Shuffle' }));
    expect(onUpdateAvatar).toHaveBeenCalled();

    const resetBtn = screen.getByRole('button', { name: 'Reset' });
    expect(resetBtn).not.toBeDisabled();
    fireEvent.click(resetBtn);
    expect(onResetAvatar).toHaveBeenCalledTimes(1);
  });
});
