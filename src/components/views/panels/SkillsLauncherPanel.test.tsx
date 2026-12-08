import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import DefaultSkillsLauncherPanel, {
  SkillsLauncherPanel,
} from './SkillsLauncherPanel';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import { BUILT_IN_QUICK_ACTIONS } from '../../../lib/panels/skillsPanelData';
import {
  listInstalledPlugins,
  type PluginRecordDto,
} from '../../../lib/ipc/pluginRuntime';

vi.mock('../../../lib/ipc/pluginRuntime', () => ({
  listInstalledPlugins: vi.fn(),
}));

function makePlugin(overrides: Partial<PluginRecordDto> = {}): PluginRecordDto {
  return {
    dirId: 'deploy-pack',
    name: 'deploy-pack',
    displayName: 'Deploy Pack',
    description: 'Deployment checks and preview diagnostics',
    keywords: [],
    suggestedPrompts: [],
    source: 'globalKite',
    format: 'native',
    rootPath: '/plugins/deploy-pack',
    enabled: true,
    canUninstall: true,
    hasHooks: false,
    skills: [
      {
        id: 'preview-audit',
        name: 'Preview Audit',
        description: 'Inspect build artifacts and runtime health before promotion.',
      },
    ],
    ruleNames: [],
    agentSlugs: [],
    mcpServers: [],
    sidecars: [],
    ...overrides,
  };
}

describe('SkillsLauncherPanel', () => {
  const writeTextMock = vi.fn<(text: string) => Promise<void>>();

  beforeEach(() => {
    resetAppLocaleForTests('es');
    vi.clearAllMocks();
    vi.mocked(listInstalledPlugins).mockResolvedValue([]);
    writeTextMock.mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });
  });

  afterEach(() => {
    resetAppLocaleForTests();
    vi.useRealTimers();
  });

  it('exports both named and default SkillsLauncherPanel and renders built-in actions', async () => {
    expect(DefaultSkillsLauncherPanel).toBe(SkillsLauncherPanel);

    render(<SkillsLauncherPanel workspaceId="ws-alpha" />);

    const panel = screen.getByTestId('skills-launcher-panel');
    expect(panel).toHaveAttribute('data-workspace-id', 'ws-alpha');
    expect(screen.getByText('Habilidades y acciones')).toBeInTheDocument();

    await waitFor(() => {
      expect(listInstalledPlugins).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByTestId('skills-count-pill')).toHaveTextContent(
      `${BUILT_IN_QUICK_ACTIONS.length} disponibles`
    );

    const cards = screen.getAllByRole('listitem');
    expect(cards).toHaveLength(BUILT_IN_QUICK_ACTIONS.length);
    expect(screen.getByText('Diff Review')).toBeInTheDocument();
    expect(screen.getByText('Run Quality Gate')).toBeInTheDocument();
  });

  it('renders plugin skills with Plugin badge and source label alongside built-in actions', async () => {
    vi.mocked(listInstalledPlugins).mockResolvedValueOnce([makePlugin()]);

    render(<SkillsLauncherPanel />);

    await waitFor(() => {
      expect(screen.getByText('Preview Audit')).toBeInTheDocument();
    });

    expect(screen.getByTestId('skills-count-pill')).toHaveTextContent(
      `${BUILT_IN_QUICK_ACTIONS.length + 1} disponibles`
    );
    expect(screen.getByText('Deploy Pack')).toBeInTheDocument();

    const pluginCard = screen.getByText('Preview Audit').closest('[role="listitem"]');
    expect(pluginCard).not.toBeNull();
    expect(within(pluginCard as HTMLElement).getByText('Plugin')).toBeInTheDocument();
    expect(
      within(pluginCard as HTMLElement).getByText(
        'Use the "Preview Audit" skill from Deploy Pack.'
      )
    ).toBeInTheDocument();
  });

  it('filters skills by search query and supports clearing via Escape or Clear button', async () => {
    vi.mocked(listInstalledPlugins).mockResolvedValueOnce([makePlugin()]);

    render(<SkillsLauncherPanel />);

    await waitFor(() => {
      expect(screen.getByText('Preview Audit')).toBeInTheDocument();
    });

    const searchInput = screen.getByRole('searchbox', { name: 'Filtrar habilidades' });
    fireEvent.change(searchInput, { target: { value: 'kite-ctx' } });

    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('Context Audit')).toBeInTheDocument();
    expect(screen.getByTestId('skills-count-pill')).toHaveTextContent(
      `1 de ${BUILT_IN_QUICK_ACTIONS.length + 1}`
    );

    fireEvent.keyDown(searchInput, { key: 'Escape' });
    expect(searchInput).toHaveValue('');
    expect(screen.getAllByRole('listitem')).toHaveLength(
      BUILT_IN_QUICK_ACTIONS.length + 1
    );
  });

  it('filters skills by horizontal category pills without using a raw select', async () => {
    vi.mocked(listInstalledPlugins).mockResolvedValueOnce([makePlugin()]);

    const { container } = render(<SkillsLauncherPanel />);
    expect(container.querySelector('select')).toBeNull();

    await waitFor(() => {
      expect(screen.getByText('Preview Audit')).toBeInTheDocument();
    });

    const pluginPill = screen.getByRole('button', { name: 'Plugin' });
    fireEvent.click(pluginPill);
    expect(pluginPill).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('Preview Audit')).toBeInTheDocument();

    const verificationPill = screen.getByRole('button', { name: 'Verificación' });
    fireEvent.click(verificationPill);
    expect(verificationPill).toHaveAttribute('aria-pressed', 'true');
    expect(pluginPill).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText('Diff Review')).toBeInTheDocument();
    expect(screen.getByText('Run Quality Gate')).toBeInTheDocument();
    expect(screen.queryByText('Preview Audit')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Todos' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(
      BUILT_IN_QUICK_ACTIONS.length + 1
    );
  });

  it('shows clean empty state when filters yield 0 matches and resets on Clear filters', async () => {
    render(<SkillsLauncherPanel />);

    await waitFor(() => {
      expect(listInstalledPlugins).toHaveBeenCalledTimes(1);
    });

    const searchInput = screen.getByRole('searchbox', { name: 'Filtrar habilidades' });
    fireEvent.change(searchInput, { target: { value: 'non-existent-skill-xyz' } });

    expect(screen.getByTestId('skills-empty-state')).toBeInTheDocument();
    expect(screen.getByText('Sin habilidades coincidentes')).toBeInTheDocument();

    const clearButton = screen.getByRole('button', { name: 'Limpiar filtros' });
    fireEvent.click(clearButton);

    expect(searchInput).toHaveValue('');
    expect(screen.queryByTestId('skills-empty-state')).not.toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(BUILT_IN_QUICK_ACTIONS.length);
  });

  it('invokes onInsertTrigger on Use and copies trigger text with Copied feedback on Copy', async () => {
    const onInsertTrigger = vi.fn();

    render(<SkillsLauncherPanel onInsertTrigger={onInsertTrigger} />);

    await waitFor(() => {
      expect(listInstalledPlugins).toHaveBeenCalledTimes(1);
    });

    const targetSkill = BUILT_IN_QUICK_ACTIONS[0];

    const useButton = screen.getByRole('button', { name: `Usar ${targetSkill.name}` });
    fireEvent.click(useButton);

    expect(onInsertTrigger).toHaveBeenCalledTimes(1);
    expect(onInsertTrigger).toHaveBeenCalledWith(targetSkill.triggerText, targetSkill);
    expect(useButton).toHaveTextContent('Insertado');

    const copyButton = screen.getByRole('button', {
      name: `Copiar disparador de ${targetSkill.name}`,
    });
    fireEvent.click(copyButton);

    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith(targetSkill.triggerText);
    });
    expect(copyButton).toHaveTextContent('Copiado');
  });

  it('falls back to clipboard copy with Copiado feedback when Usar is clicked without onInsertTrigger', async () => {
    render(<SkillsLauncherPanel />);

    await waitFor(() => {
      expect(listInstalledPlugins).toHaveBeenCalledTimes(1);
    });

    const targetSkill = BUILT_IN_QUICK_ACTIONS[0];
    const useButton = screen.getByRole('button', { name: `Usar ${targetSkill.name}` });
    fireEvent.click(useButton);

    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith(targetSkill.triggerText);
    });
    expect(useButton).toHaveTextContent('Copiado');
  });

  it('surfaces explicit error notice with Reintentar action when plugin loading fails', async () => {
    vi.mocked(listInstalledPlugins).mockRejectedValueOnce(
      new Error('Plugin runtime unavailable')
    );
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    render(<SkillsLauncherPanel />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Plugin runtime unavailable');
    expect(screen.getAllByRole('listitem')).toHaveLength(BUILT_IN_QUICK_ACTIONS.length);

    vi.mocked(listInstalledPlugins).mockResolvedValueOnce([makePlugin()]);
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));

    await waitFor(() => {
      expect(screen.getByText('Preview Audit')).toBeInTheDocument();
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    warnSpy.mockRestore();
  });

  it('switches live between en and es locales', async () => {
    act(() => {
      resetAppLocaleForTests('en');
    });

    render(<SkillsLauncherPanel workspaceId="ws-alpha" />);

    await waitFor(() => {
      expect(listInstalledPlugins).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByText('Skills & Actions')).toBeInTheDocument();
    expect(screen.getByTestId('skills-count-pill')).toHaveTextContent(
      `${BUILT_IN_QUICK_ACTIONS.length} available`
    );
    expect(screen.getByRole('searchbox', { name: 'Filter skills' })).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByText('Habilidades y acciones')).toBeInTheDocument();
    expect(screen.getByTestId('skills-count-pill')).toHaveTextContent(
      `${BUILT_IN_QUICK_ACTIONS.length} disponibles`
    );
    expect(screen.getByRole('searchbox', { name: 'Filtrar habilidades' })).toBeInTheDocument();
  });
});
