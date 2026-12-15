import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PluginDetailsDrawer, getSupportedMcpEngines } from './PluginDetailsDrawer';
import { getMcpHostEngineKeys } from '../../../lib/providers/providerRegistry';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import type { ActivePlugin } from './types';
import type { AgentProfile } from '../../../types';

vi.mock('../../../lib/ipc', () => ({
  invokeCommand: vi.fn().mockResolvedValue(null),
}));

describe('PluginDetailsDrawer - Credentials & Governance Tests', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });
  const mockPlugin: ActivePlugin = {
    id: 'fal',
    name: 'fal',
    vendor: 'fal.ai',
    version: 'v2.0.1',
    category: 'creative',
    summary: 'Generate images and videos with your fal.ai key.',
    description: 'Run blazing-fast diffusion inference.',
    authentication: 'apiKey',
    prefersDarkTile: false,
    logo: { file: 'plugin-fal' },
    fallbackIcon: null,
    initialState: 'disconnected',
    permissions: ['Execute image diffusion pipelines'],
    status: 'available',
  };

  const mockAgents: AgentProfile[] = [
    {
      id: 'agent-1',
      name: 'Claude Assistant',
      engine: 'claude-code',
      purpose: 'Coding agent',
      avatar: null,
      createdAtUnixMs: 12345,
      pinned: false,
      order: 0,
      disabledPluginIds: [],
    },
    {
      id: 'agent-2',
      name: 'Antigravity Architect',
      engine: 'antigravity',
      purpose: 'System design',
      avatar: null,
      createdAtUnixMs: 12346,
      pinned: true,
      order: 1,
      disabledPluginIds: ['fal'],
    },
  ];

  it('prevents connecting without API key and shows validation warning', async () => {
    const user = userEvent.setup();
    const onAction = vi.fn();
    const onSaveConfig = vi.fn();

    render(
      <PluginDetailsDrawer
        plugin={mockPlugin}
        isOpen={true}
        onClose={vi.fn()}
        onAction={onAction}
        onSaveConfig={onSaveConfig}
        agents={mockAgents}
      />
    );

    // Try to connect without entering key
    const connectBtn = screen.getByRole('button', { name: /Connect Service/i });
    await user.click(connectBtn);

    // Should NOT have called onAction
    expect(onAction).not.toHaveBeenCalled();

    // Should display validation error
    expect(screen.getByText(/A valid API key is required/i)).toBeInTheDocument();
  });

  it('connects successfully after typing API key', async () => {
    const user = userEvent.setup();
    const onAction = vi.fn();
    const onSaveConfig = vi.fn();

    render(
      <PluginDetailsDrawer
        plugin={mockPlugin}
        isOpen={true}
        onClose={vi.fn()}
        onAction={onAction}
        onSaveConfig={onSaveConfig}
        agents={mockAgents}
      />
    );

    const input = screen.getByPlaceholderText(/Enter your API key/i);
    await user.type(input, 'fal-secret-key-123');

    const connectBtn = screen.getByRole('button', { name: /Connect Service/i });
    await user.click(connectBtn);

    expect(onAction).toHaveBeenCalledWith('fal', 'connect');
    expect(onSaveConfig).toHaveBeenCalledWith('fal', expect.objectContaining({ apiKey: 'fal-secret-key-123' }));
  });

  it('allows toggling providers in the providers tab and syncs with matching agents', async () => {
    const user = userEvent.setup();
    const onTogglePluginForAgent = vi.fn().mockResolvedValue(undefined);

    render(
      <PluginDetailsDrawer
        plugin={mockPlugin}
        isOpen={true}
        onClose={vi.fn()}
        agents={mockAgents}
        onTogglePluginForAgent={onTogglePluginForAgent}
      />
    );

    // Click on Providers tab
    const providersTab = screen.getByRole('button', { name: /Providers/i });
    expect(getSupportedMcpEngines()).toEqual(getMcpHostEngineKeys());
    await user.click(providersTab);

    expect(screen.getByText('Claude Code')).toBeInTheDocument();
    expect(screen.getByText('Antigravity')).toBeInTheDocument();

    // Toggle switch for Claude Code
    const claudeSwitch = screen.getByRole('switch', { name: /Enable fal for Claude Code/i });
    await user.click(claudeSwitch);

    // Should sync with agent-1 which uses claude-code
    expect(onTogglePluginForAgent).toHaveBeenCalledWith('agent-1', 'fal', expect.any(Boolean));
  });

  it('allows toggling individual agents in the agents tab', async () => {
    const user = userEvent.setup();
    const onTogglePluginForAgent = vi.fn().mockResolvedValue(undefined);

    render(
      <PluginDetailsDrawer
        plugin={mockPlugin}
        isOpen={true}
        onClose={vi.fn()}
        agents={mockAgents}
        onTogglePluginForAgent={onTogglePluginForAgent}
      />
    );

    // Click on Agents tab
    const agentsTab = screen.getByRole('button', { name: /Agents/i });
    await user.click(agentsTab);

    expect(screen.getByText('Claude Assistant')).toBeInTheDocument();
    expect(screen.getByText('Antigravity Architect')).toBeInTheDocument();

    // Toggle switch for Claude Assistant
    const agentSwitch = screen.getByRole('switch', { name: /Enable fal for Claude Assistant/i });
    await user.click(agentSwitch);

    expect(onTogglePluginForAgent).toHaveBeenCalledWith('agent-1', 'fal', false);
  });

  it('updates drawer tabs and labels live when switching between en and es', () => {
    render(
      <PluginDetailsDrawer
        plugin={mockPlugin}
        isOpen={true}
        onClose={vi.fn()}
        agents={mockAgents}
      />
    );

    expect(screen.getByRole('button', { name: /Configuration & Credentials/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Connect Service/i })).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('button', { name: /Configuración y credenciales/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Proveedores/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Agentes/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Conectar servicio/i })).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByRole('button', { name: /Configuration & Credentials/i })).toBeInTheDocument();
  });
});
