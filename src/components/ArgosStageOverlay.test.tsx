import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArgosStageOverlay } from './ArgosStageOverlay';
import {
  clearStageOverlays,
  showStageAnnotation,
} from '../lib/operator/context/stageOverlayStore';

describe('ArgosStageOverlay (S2)', () => {
  afterEach(() => {
    act(() => {
      clearStageOverlays();
    });
  });

  it('renders nothing when no annotations are active and shows Guide arrow + label when triggered', () => {
    const { container } = render(<ArgosStageOverlay />);
    expect(container.firstChild).toBeNull();

    act(() => {
      showStageAnnotation({
        style: 'arrow',
        rect: { x: 120, y: 140, width: 110, height: 32 },
        label: 'Activar modo voz',
        ttlMs: null,
      });
    });

    const overlay = screen.getByTestId('argos-stage-overlay');
    expect(overlay.getAttribute('data-argos-overlay')).toBe('true');
    expect(screen.getByTestId('argos-stage-ring-arrow')).toBeTruthy();
    expect(screen.getByTestId('argos-stage-label-pill').textContent).toContain('Activar modo voz');
  });

  it('renders an anchored confirmation pill and invokes confirm/cancel callbacks cleanly', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();

    render(<ArgosStageOverlay />);

    act(() => {
      showStageAnnotation({
        style: 'confirm',
        rect: { x: 200, y: 180, width: 100, height: 32 },
        label: '¿Confirmar "Eliminar"?',
        ttlMs: null,
        onConfirm,
        onCancel,
      });
    });

    fireEvent.click(screen.getByTestId('argos-stage-confirm-accept'));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('argos-stage-overlay')).toBeNull();

    act(() => {
      showStageAnnotation({
        style: 'confirm',
        rect: { x: 200, y: 180, width: 100, height: 32 },
        label: '¿Confirmar "Resetear"?',
        ttlMs: null,
        onConfirm,
        onCancel,
      });
    });

    fireEvent.click(screen.getByTestId('argos-stage-confirm-cancel'));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('argos-stage-overlay')).toBeNull();
  });
});
