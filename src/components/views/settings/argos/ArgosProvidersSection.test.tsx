import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ArgosProvidersSection } from './ArgosProvidersSection';
import {
  DEFAULT_OPERATOR_CONFIG,
  type OperatorConfig,
} from '../../../../lib/operator/operatorConfig';
import { listZedChatConnections } from '../../../../lib/operator/operatorProviders';
import { resetAppLocaleForTests, setAppLocale } from '../../../../lib/i18n';

vi.mock('../../../../lib/operator/operatorProviders', () => ({
  listZedChatConnections: vi.fn().mockResolvedValue([]),
  isVerifiedChatEndpoint: () => true,
}));

vi.mock('./ModelSearchField', () => ({
  ModelSearchField: () => null,
}));

const buildProps = (config: OperatorConfig) => ({
  config,
  onFieldChange: vi.fn(),
  onPersistConfig: vi.fn(),
  showApiKeys: {},
  onToggleApiKey: vi.fn(),
  testingProvider: null,
  onRunProbe: vi.fn(),
  openCodeGoCredential: null,
  effectiveOpenCodeModels: [],
  syncingModels: false,
  openCodeSavedAt: null,
  onSyncModels: vi.fn(),
  effectiveVercelModels: [],
  syncingVercelModels: false,
  vercelSavedAt: null,
  onSyncVercelModels: vi.fn(),
  effectiveCloudflareModels: [],
  syncingCloudflareModels: false,
  cloudflareSavedAt: null,
  onSyncCloudflareModels: vi.fn(),
  effectiveAntigravityModels: [],
  syncingAntigravityModels: false,
  antigravitySavedAt: null,
  onSyncAntigravityModels: vi.fn(),
});

const providerGroup = () => screen.getByRole('group', { name: 'Proveedores del asistente' });

describe('ArgosProvidersSection selector + single panel', () => {
  beforeEach(() => {
    localStorage.clear();
    resetAppLocaleForTests('es');
    vi.mocked(listZedChatConnections).mockResolvedValue([]);
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('renders the provider chips in one selector row and only the active panel', async () => {
    render(
      <ArgosProvidersSection {...buildProps({ ...DEFAULT_OPERATOR_CONFIG, activeProvider: 'opencode' })} />
    );
    await waitFor(() => expect(listZedChatConnections).toHaveBeenCalled());

    const chips = within(providerGroup()).getAllByRole('button');
    expect(chips).toHaveLength(6);
    expect(within(providerGroup()).getByRole('button', { name: /OpenCode Go/ })).toHaveAttribute(
      'aria-current',
      'page'
    );
    expect(within(providerGroup()).getByRole('button', { name: /Vercel AI/ })).not.toHaveAttribute(
      'aria-current'
    );

    expect(screen.getByText('API Key de OpenCode Go (opcional)')).toBeInTheDocument();
    expect(screen.queryByText('Vercel AI Gateway API Key')).not.toBeInTheDocument();
  });

  it('switches the panel to the provider chosen in the selector', async () => {
    const user = userEvent.setup();
    const props = buildProps({ ...DEFAULT_OPERATOR_CONFIG, activeProvider: 'opencode' });
    const { rerender } = render(<ArgosProvidersSection {...props} />);
    await waitFor(() => expect(listZedChatConnections).toHaveBeenCalled());

    await user.click(within(providerGroup()).getByRole('button', { name: /Vercel AI/ }));
    expect(props.onFieldChange).toHaveBeenCalledWith('activeProvider', 'vercel');

    rerender(
      <ArgosProvidersSection
        {...props}
        config={{ ...props.config, activeProvider: 'vercel' }}
      />
    );

    expect(screen.getByText('Vercel AI Gateway API Key')).toBeInTheDocument();
    expect(screen.queryByText('API Key de OpenCode Go (opcional)')).not.toBeInTheDocument();
    expect(within(providerGroup()).getByRole('button', { name: /Vercel AI/ })).toHaveAttribute(
      'aria-current',
      'page'
    );
  });

  it('shows the local provider note without credential fields', async () => {
    render(
      <ArgosProvidersSection {...buildProps({ ...DEFAULT_OPERATOR_CONFIG, activeProvider: 'local' })} />
    );
    await waitFor(() => expect(listZedChatConnections).toHaveBeenCalled());

    expect(screen.getByText(/no usa red ni credenciales/i)).toBeInTheDocument();
    expect(screen.queryByText(/API Key/i)).not.toBeInTheDocument();
  });

  it('switches provider labels and descriptions live between en and es', async () => {
    resetAppLocaleForTests('en');
    render(
      <ArgosProvidersSection {...buildProps({ ...DEFAULT_OPERATOR_CONFIG, activeProvider: 'local' })} />
    );
    await waitFor(() => expect(listZedChatConnections).toHaveBeenCalled());

    expect(screen.getByRole('group', { name: 'Assistant providers' })).toBeInTheDocument();
    expect(screen.getByText(/uses no network or credentials/i)).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('group', { name: 'Proveedores del asistente' })).toBeInTheDocument();
    expect(screen.getByText(/no usa red ni credenciales/i)).toBeInTheDocument();
  });

  it('uses a canonical ui-switch instead of a native checkbox for the Grok CLI subscription toggle', async () => {
    const user = userEvent.setup();
    const props = buildProps({
      ...DEFAULT_OPERATOR_CONFIG,
      activeProvider: 'grok',
      grokApiKey: '',
      grokUseCliSubscription: false,
    });
    const { container } = render(<ArgosProvidersSection {...props} />);
    await waitFor(() => expect(listZedChatConnections).toHaveBeenCalled());

    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
    const cliSwitch = screen.getByTestId('argos-grok-cli-switch');
    expect(cliSwitch).toHaveAttribute('role', 'switch');
    expect(cliSwitch).toHaveClass('ui-switch');
    expect(cliSwitch.querySelector('.ui-switch__knob')).not.toBeNull();
    expect(cliSwitch).toHaveAttribute('aria-checked', 'false');

    await user.click(cliSwitch);
    expect(props.onFieldChange).toHaveBeenCalledWith('grokUseCliSubscription', true);
  });
});
