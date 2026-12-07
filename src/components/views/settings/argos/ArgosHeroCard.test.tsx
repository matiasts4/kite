import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ArgosHeroCard } from './ArgosHeroCard';
import type { ArgosPersonaConfig, OperatorConfig } from '../../../../lib/operator/operatorConfig';

vi.mock('../../../ZedOrb', () => ({
  ZedOrb: ({ state }: { state: string }) => (
    <div data-testid="mock-zed-orb" data-state={state} />
  ),
}));

const basePersona: ArgosPersonaConfig = {
  name: 'Argos',
  figure: 'plasma-orb',
  voice: 'Ara',
  language: 'es',
  style: 'concise',
  autonomy: 'ask',
} as unknown as ArgosPersonaConfig;

const baseConfig: OperatorConfig = {
  activeProvider: 'antigravity',
  antigravityModel: 'gemini-4-hydrogen-low',
} as OperatorConfig;

describe('ArgosHeroCard', () => {
  it('renders persona title, provider badge, and saved toast without blur filters', () => {
    const onRunProbe = vi.fn();
    render(
      <ArgosHeroCard
        persona={basePersona}
        config={baseConfig}
        savedToast={true}
        testingProvider={null}
        onRunProbe={onRunProbe}
      />,
    );

    expect(screen.getByText(/Argos — Operador y Asistente de IA/)).toBeInTheDocument();
    const toast = screen.getByText('Guardado');
    expect(toast).toBeInTheDocument();
    expect(toast.style.filter).toBe('');

    const probeBtn = screen.getByRole('button', { name: /Probar latencia/i });
    fireEvent.click(probeBtn);
    expect(onRunProbe).toHaveBeenCalledWith('antigravity');
  });

  it('switches orb to thinking and disables probe button while testingProvider is active', () => {
    render(
      <ArgosHeroCard
        persona={basePersona}
        config={baseConfig}
        savedToast={false}
        testingProvider="antigravity"
        onRunProbe={vi.fn()}
      />,
    );

    expect(screen.getByTestId('mock-zed-orb')).toHaveAttribute('data-state', 'thinking');
    const probeBtn = screen.getByRole('button', { name: /Midiendo/i });
    expect(probeBtn).toBeDisabled();
  });
});
