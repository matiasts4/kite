import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentCalibrationSection } from './AgentCalibrationSection';

const mockGetAgentCalibration = vi.fn();
const mockSaveAgentCalibration = vi.fn();

vi.mock('../../../../lib/ipc/agentHome', () => ({
  getAgentCalibration: (...args: unknown[]) => mockGetAgentCalibration(...args),
  saveAgentCalibration: (...args: unknown[]) => mockSaveAgentCalibration(...args),
}));

describe('AgentCalibrationSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAgentCalibration.mockResolvedValue({
      globalMarkdown: '- Macro consolidated waves',
      agentMarkdown: '- Audit sibling monoliths first',
      effectiveMarkdown: '### Shared Builder Rubric\n- Macro consolidated waves',
      globalChars: 26,
      agentChars: 31,
      maxLayerChars: 1600,
    });
    mockSaveAgentCalibration.mockResolvedValue({
      globalMarkdown: '- Updated global rule',
      agentMarkdown: '- Audit sibling monoliths first',
      effectiveMarkdown: '### Shared Builder Rubric\n- Updated global rule',
      globalChars: 21,
      agentChars: 31,
      maxLayerChars: 1600,
    });
  });

  it('loads global and per-agent calibration and saves both scopes', async () => {
    render(<AgentCalibrationSection agentId="evolution-architect" agentName="Evolution Architect" />);

    await waitFor(() => {
      expect(mockGetAgentCalibration).toHaveBeenCalledWith('evolution-architect');
    });

    const globalEditor = screen.getByLabelText(/global calibration markdown/i) as HTMLTextAreaElement;
    const agentEditor = screen.getByLabelText(/agent calibration markdown/i) as HTMLTextAreaElement;

    expect(globalEditor.value).toBe('- Macro consolidated waves');
    expect(agentEditor.value).toBe('- Audit sibling monoliths first');

    fireEvent.change(globalEditor, { target: { value: '- Updated global rule' } });
    fireEvent.click(screen.getByRole('button', { name: /save global rubric/i }));

    await waitFor(() => {
      expect(mockSaveAgentCalibration).toHaveBeenCalledWith(
        'global',
        '- Updated global rule',
        'evolution-architect',
      );
    });

    fireEvent.change(agentEditor, { target: { value: '- Updated agent rule' } });
    fireEvent.click(screen.getByRole('button', { name: /save agent calibration/i }));

    await waitFor(() => {
      expect(mockSaveAgentCalibration).toHaveBeenCalledWith(
        'agent',
        '- Updated agent rule',
        'evolution-architect',
      );
    });
  });
});
