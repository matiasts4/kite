import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AgentTerminalPane } from './AgentTerminalPane';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import * as ipc from '../../../lib/ipc';
import {
  AGENT_AVAILABILITY_CHANGED_EVENT,
  resetAgentUpdatesForTest,
} from '../../../lib/agentUpdates';

vi.mock('../../../lib/ipc', () => ({
  invokeCommand: vi.fn(),
  isTauriEnvironment: () => true,
}));

vi.mock('../TerminalView', () => ({
  TerminalView: () => <div data-testid="mock-terminal-view" />,
}));

vi.mock('./AgentAutoPilot', () => ({
  AgentAutoPilot: () => null,
}));

vi.mock('../../modals/AgentPaneResumeModal', () => ({
  AgentPaneResumeModal: () => null,
}));

describe('AgentTerminalPane engine install recovery', () => {
  beforeEach(() => {
    resetAppLocaleForTests();
    vi.clearAllMocks();
    resetAgentUpdatesForTest();
  });

  afterEach(() => {
    cleanup();
    resetAgentUpdatesForTest();
    resetAppLocaleForTests();
  });

  it('triggers start_agent_tool_job on missing engine, surfaces errors, and unlocks Launch on real install', async () => {
    vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === 'get_agent_availability') {
        return {
          hasProbed: true,
          teammates: [{ engine: 'codex', installed: false }],
        };
      }
      if (cmd === 'start_agent_tool_job') {
        return {
          jobId: 'job-term-1',
          engine: 'codex',
          action: 'install',
          status: 'failed',
          error: 'PowerShell TLS error',
          startedAtUnixMs: 1000,
          finishedAtUnixMs: 1500,
        };
      }
      return null;
    });

    render(
      <AgentTerminalPane
        agentId="agent-codex"
        agentName="Codex Runner"
        engine="codex"
      />,
    );

    const installBtn = await screen.findByRole('button', { name: /^Install$/i });
    expect(screen.getByRole('button', { name: /Copy command/i })).toBeInTheDocument();

    fireEvent.click(installBtn);

    await waitFor(() => {
      expect(ipc.invokeCommand).toHaveBeenCalledWith('start_agent_tool_job', {
        engine: 'codex',
        action: 'install',
      });
    });

    expect(await screen.findByText('PowerShell TLS error')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Retry installation/i })).toBeInTheDocument();

    await act(async () => {
      window.dispatchEvent(
        new CustomEvent(AGENT_AVAILABILITY_CHANGED_EVENT, {
          detail: {
            teammates: [{ engine: 'codex', installed: true }],
          },
        }),
      );
    });

    expect(await screen.findByRole('button', { name: /^Launch$/i })).toBeInTheDocument();
  });

  it('hides Install button for unavailable engines like deep-seek', async () => {
    vi.mocked(ipc.invokeCommand).mockResolvedValueOnce({
      hasProbed: true,
      teammates: [{ engine: 'deep-seek', installed: false }],
    });

    render(
      <AgentTerminalPane
        agentId="agent-ds"
        agentName="DeepSeek"
        engine="deep-seek"
      />,
    );

    await screen.findByText(/isn’t available on this system/i);
    expect(screen.queryByRole('button', { name: /Install/i })).toBeNull();
  });

  it('switches live between en and es locales in unavailable and idle terminal states', async () => {
    vi.mocked(ipc.invokeCommand).mockResolvedValueOnce({
      hasProbed: true,
      teammates: [{ engine: 'codex', installed: false }],
    });

    render(
      <AgentTerminalPane
        agentId="agent-codex-i18n"
        agentName="Codex Runner"
        engine="codex"
      />,
    );

    expect(await screen.findByRole('button', { name: /^Install$/i })).toBeInTheDocument();
    expect(screen.getByText(/Codex isn’t available on this system/i)).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('button', { name: /^Instalar$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Copiar comando/i })).toBeInTheDocument();
    expect(screen.getByText(/Codex no está disponible en este sistema/i)).toBeInTheDocument();

    await act(async () => {
      window.dispatchEvent(
        new CustomEvent(AGENT_AVAILABILITY_CHANGED_EVENT, {
          detail: {
            teammates: [{ engine: 'codex', installed: true }],
          },
        }),
      );
    });

    expect(await screen.findByRole('button', { name: /^Iniciar$/i })).toBeInTheDocument();
    expect(screen.getByText(/Codex Runner no está en ejecución/i)).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByRole('button', { name: /^Launch$/i })).toBeInTheDocument();
  });
});
