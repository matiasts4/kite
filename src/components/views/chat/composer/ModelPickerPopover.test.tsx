import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, within } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../../../lib/i18n/core';
import { ModelPickerPopover } from './ModelPickerPopover';
import { getAnchoredPopoverCoords } from './anchoredPosition';
import { subscriptionQuotaManager } from '../../../../lib/quota/quotaManager';
import * as settingsNav from '../../../../lib/settingsNav';
import type { ChatProviderDescriptor } from '../../../../lib/ipc/chat';
import { declarationFromCatalog, resetLiveChatProviderRegistry } from '../driverDeclaration';
import type { DriverDeclaration } from '../../../../lib/session/types';

describe('ModelPickerPopover — Multi-Provider Favorites', () => {
  const STORAGE_KEY = 'kite_favorite_models_v1';

  const mockDeclaration: DriverDeclaration = {
    driver: 'antigravity',
    provider: 'antigravity',
    sessionMode: 'persistent',
    providers: [
      { id: 'antigravity', label: 'Antigravity', detail: 'Google DeepMind', engine: 'antigravity' },
      { id: 'grok', label: 'Grok Build', detail: 'xAI Corp.', engine: 'grok' },
    ],
    models: [
      { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', detail: 'Fast reasoning' },
      { id: 'gemini-3.8-pro', label: 'Gemini 3.8 Pro', detail: 'Deep reasoning' },
    ],
  };

  beforeEach(() => {
    localStorage.clear();
    resetLiveChatProviderRegistry();
    vi.restoreAllMocks();
  });

  it('renders trigger with current model name', () => {
    render(
      <ModelPickerPopover
        provider="antigravity"
        model="gemini-3.8-flash"
        declaration={mockDeclaration}
        onSelectModel={vi.fn()}
        onSelectProvider={vi.fn()}
      />
    );
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Gemini 3.8 Flash');
  });

  it('ensures the shown provider catalog every time the picker opens', () => {
    const ensureDynamicModels = vi.fn();
    render(
      <ModelPickerPopover
        provider="antigravity"
        model="gemini-3.8-flash"
        declaration={mockDeclaration}
        ensureDynamicModels={ensureDynamicModels}
        onSelectModel={vi.fn()}
        onSelectProvider={vi.fn()}
      />
    );
    const trigger = screen.getByRole('combobox', { name: 'Model' });

    fireEvent.click(trigger);
    expect(ensureDynamicModels).toHaveBeenCalledWith('antigravity');
    const afterFirstOpen = ensureDynamicModels.mock.calls.length;

    fireEvent.click(trigger);
    fireEvent.click(trigger);
    expect(ensureDynamicModels.mock.calls.length).toBeGreaterThan(afterFirstOpen);
    const calls = ensureDynamicModels.mock.calls;
    expect(calls[calls.length - 1]).toEqual(['antigravity']);
  });

  it('renders a subtle refresh icon that re-syncs the shown provider', () => {
    const onRefreshModels = vi.fn();
    render(
      <ModelPickerPopover
        provider="antigravity"
        model="gemini-3.8-flash"
        declaration={mockDeclaration}
        onRefreshModels={onRefreshModels}
        onSelectModel={vi.fn()}
        onSelectProvider={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('combobox', { name: 'Model' }));

    const refresh = screen.getByRole('button', { name: 'Refresh models' });
    expect(refresh).toHaveClass('kite-model-refresh-btn');
    expect(refresh).not.toHaveTextContent(/\S/);
    fireEvent.click(refresh);
    expect(onRefreshModels).toHaveBeenCalledTimes(1);
    expect(onRefreshModels).toHaveBeenCalledWith('antigravity');
  });

  it('disables and spins the refresh icon while refreshing, and hides it without a handler', () => {
    const { rerender } = render(
      <ModelPickerPopover
        provider="antigravity"
        model="gemini-3.8-flash"
        declaration={mockDeclaration}
        isRefreshingModels
        onRefreshModels={vi.fn()}
        onSelectModel={vi.fn()}
        onSelectProvider={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('combobox', { name: 'Model' }));
    const refresh = screen.getByRole('button', { name: 'Refresh models' });
    expect(refresh).toBeDisabled();
    expect(refresh).toHaveClass('kite-model-refresh-btn--spinning');

    rerender(
      <ModelPickerPopover
        provider="antigravity"
        model="gemini-3.8-flash"
        declaration={mockDeclaration}
        onSelectModel={vi.fn()}
        onSelectProvider={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: 'Refresh models' })).toBeNull();
  });

  it('displays favorite models across multiple providers in the favorites tab', () => {
    // Pre-seed localStorage with favorites from both Antigravity and Grok
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([
        { provider: 'antigravity', modelId: 'gemini-3.8-pro', label: 'Gemini 3.8 Pro' },
        { provider: 'grok', modelId: 'grok-2', label: 'Grok 2' },
      ])
    );

    render(
      <ModelPickerPopover
        provider="antigravity"
        model="gemini-3.8-flash"
        declaration={mockDeclaration}
        onSelectModel={vi.fn()}
        onSelectProvider={vi.fn()}
      />
    );

    // Open popover
    fireEvent.click(screen.getByRole('combobox', { name: 'Model' }));

    // Click Favorites tab on left rail
    const favTab = screen.getByRole('button', { name: 'Favorite Models' });
    fireEvent.click(favTab);

    // Both Antigravity and Grok models must be visible in favorites view
    expect(screen.getByText('Gemini 3.8 Pro')).toBeInTheDocument();
    expect(screen.getByText('Grok 2')).toBeInTheDocument();
  });

  it('switches provider and selects model when clicking a favorite from another provider', () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([
        { provider: 'grok', modelId: 'grok-2', label: 'Grok 2' },
      ])
    );

    const onSelectModel = vi.fn();
    const onSelectProvider = vi.fn();

    render(
      <ModelPickerPopover
        provider="antigravity"
        model="gemini-3.8-flash"
        declaration={mockDeclaration}
        onSelectModel={onSelectModel}
        onSelectProvider={onSelectProvider}
      />
    );

    // Open popover and click favorites tab
    fireEvent.click(screen.getByRole('combobox', { name: 'Model' }));
    fireEvent.click(screen.getByRole('button', { name: 'Favorite Models' }));

    // Click the Grok 2 option
    const grokOption = screen.getByText('Grok 2');
    fireEvent.click(grokOption);

    // Should switch provider to grok and select grok-2
    expect(onSelectProvider).toHaveBeenCalledWith('grok');
    expect(onSelectModel).toHaveBeenCalledWith('grok-2', 'grok');
  });

  it('marks exhausted model rows with a 0% quota badge while omitting quota badges from the trigger pill', () => {
    subscriptionQuotaManager.applyExternalQuotas({
      antigravity: {
        providerId: 'antigravity',
        displayName: 'Antigravity',
        isAvailable: true,
        isAuth: true,
        primaryUsagePercent: 62,
        primaryRemainingPercent: 38,
        primaryResetAt: '2026-11-16T23:07:38Z',
        timeUntilResetMs: 600_000,
        windows: [
          {
            name: 'Gemini Models (Five Hour)',
            usagePercent: 62,
            remainingFraction: 0.38,
            resetsAt: '2026-11-16T23:07:38Z',
            timeUntilResetMs: 600_000,
            isExhausted: false,
          },
          {
            name: 'Gemini 4 Argon (Gemini 4 Argon Weekly Limit)',
            usagePercent: 100,
            remainingFraction: 0,
            resetsAt: '2026-11-22T05:16:50Z',
            timeUntilResetMs: 463_708_020,
            isExhausted: true,
          },
        ],
        metadata: {},
        lastUpdatedMs: Date.now() + 5000,
        error: null,
      },
    });

    const decl: DriverDeclaration = {
      ...mockDeclaration,
      models: [
        { id: 'gemini-4-argon', label: 'Gemini 4 Argon', detail: 'Frontier reasoning' },
        { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', detail: 'Deep reasoning' },
      ],
    };

    render(
      <ModelPickerPopover
        provider="antigravity"
        model="gemini-4-argon"
        declaration={decl}
        onSelectModel={vi.fn()}
        onSelectProvider={vi.fn()}
      />
    );

    const trigger = screen.getByRole('combobox', { name: 'Model' });
    expect(trigger).not.toHaveTextContent('0%');
    expect(trigger.querySelector('.kite-composer-model-quota')).toBeNull();

    fireEvent.click(trigger);
    const options = screen.getAllByRole('option');
    const argonRow = options.find((el) => el.textContent?.includes('Gemini 4 Argon'))!;
    const hydroRow = options.find((el) => el.textContent?.includes('Gemini 4 Hydrogen'))!;
    expect(within(argonRow).getByText('0%')).toBeInTheDocument();
    expect(within(hydroRow).queryByText('0%')).toBeNull();
  });
});

describe('ModelPickerPopover — Connected Providers Rail & Add Shortcut', () => {
  const mixedLiveProviders: ChatProviderDescriptor[] = [
    { id: 'antigravity', label: 'Antigravity', transportKind: 'acp', status: 'ready' },
    { id: 'claude', label: 'Claude Code', transportKind: 'claude-stream-json', status: 'ready' },
    { id: 'codex', label: 'Codex', transportKind: 'codex-app-server', status: 'signed-out' },
    { id: 'grok', label: 'Grok Build', transportKind: 'acp', status: 'missing-binary' },
    {
      id: 'kiro',
      label: 'Kiro',
      transportKind: 'acp',
      status: 'too-old',
      minVersion: '1.5.0',
      detectedVersion: '1.0.0',
    },
  ];

  beforeEach(() => {
    localStorage.clear();
    resetLiveChatProviderRegistry();
    vi.restoreAllMocks();
  });

  it('shows only ready providers plus the active thread provider in the rail', () => {
    const decl = declarationFromCatalog({
      provider: 'antigravity',
      liveProviders: mixedLiveProviders,
    });

    render(
      <ModelPickerPopover
        provider="antigravity"
        model={null}
        declaration={decl}
        liveProviders={mixedLiveProviders}
        onSelectModel={vi.fn()}
        onSelectProvider={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('combobox', { name: 'Model' }));

    expect(screen.getByRole('button', { name: 'Antigravity' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Claude Code' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Codex' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Grok Build' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Kiro' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Devin' })).toBeNull();
  });

  it('keeps an unready active provider visible with its status hint while hiding other unready providers', () => {
    const decl = declarationFromCatalog({
      provider: 'grok',
      liveProviders: mixedLiveProviders,
    });

    render(
      <ModelPickerPopover
        provider="grok"
        model={null}
        declaration={decl}
        liveProviders={mixedLiveProviders}
        onSelectModel={vi.fn()}
        onSelectProvider={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('combobox', { name: 'Model' }));

    expect(screen.getByRole('button', { name: 'Grok Build' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Antigravity' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Claude Code' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Codex' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Kiro' })).toBeNull();
    expect(screen.getByText('Not installed')).toBeInTheDocument();
    expect(screen.getByText('Open provider settings.')).toBeInTheDocument();
  });

  it('shows only the active provider when live provider status has not loaded yet', () => {
    const decl: DriverDeclaration = {
      driver: 'antigravity',
      provider: 'antigravity',
      sessionMode: 'persistent',
      providers: [
        { id: 'antigravity', label: 'Antigravity', detail: 'Google DeepMind', engine: 'antigravity' },
        { id: 'grok', label: 'Grok Build', detail: 'xAI Corp.', engine: 'grok' },
      ],
      models: [{ id: 'automatic', label: 'Automatic', detail: 'The connected program chooses.' }],
    };

    render(
      <ModelPickerPopover
        provider="antigravity"
        model={null}
        declaration={decl}
        liveProviders={[]}
        onSelectModel={vi.fn()}
        onSelectProvider={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('combobox', { name: 'Model' }));

    expect(screen.getByRole('button', { name: 'Antigravity' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Grok Build' })).toBeNull();
  });

  it('renders a pinned + button that closes the popover and opens Accounts and Providers settings', () => {
    const openSpy = vi.spyOn(settingsNav, 'openSettingsTab').mockImplementation(() => {});
    const readyOnly: ChatProviderDescriptor[] = [
      { id: 'antigravity', label: 'Antigravity', transportKind: 'acp', status: 'ready' },
    ];
    const decl = declarationFromCatalog({
      provider: 'antigravity',
      liveProviders: readyOnly,
    });

    render(
      <ModelPickerPopover
        provider="antigravity"
        model={null}
        declaration={decl}
        liveProviders={readyOnly}
        onSelectModel={vi.fn()}
        onSelectProvider={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('combobox', { name: 'Model' }));
    expect(screen.getByRole('dialog', { name: 'Select model and provider' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Add provider' }));

    expect(openSpy).toHaveBeenCalledWith('quotas');
    expect(screen.queryByRole('dialog', { name: 'Select model and provider' })).toBeNull();
  });

  it('calls custom onAddProvider instead of openSettingsTab when supplied', () => {
    const openSpy = vi.spyOn(settingsNav, 'openSettingsTab').mockImplementation(() => {});
    const onAddProvider = vi.fn();
    const readyOnly: ChatProviderDescriptor[] = [
      { id: 'antigravity', label: 'Antigravity', transportKind: 'acp', status: 'ready' },
    ];
    const decl = declarationFromCatalog({
      provider: 'antigravity',
      liveProviders: readyOnly,
    });

    render(
      <ModelPickerPopover
        provider="antigravity"
        model={null}
        declaration={decl}
        liveProviders={readyOnly}
        onAddProvider={onAddProvider}
        onSelectModel={vi.fn()}
        onSelectProvider={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('combobox', { name: 'Model' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add provider' }));

    expect(onAddProvider).toHaveBeenCalledTimes(1);
    expect(openSpy).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Select model and provider' })).toBeNull();
  });

  it('lets standard models pick thinking level inside the unified popover and anchors upward with bottom px', () => {
    const onChangeEffort = vi.fn();
    const readyOnly: ChatProviderDescriptor[] = [
      { id: 'antigravity', label: 'Antigravity', transportKind: 'acp', status: 'ready' },
    ];
    const decl = declarationFromCatalog({
      provider: 'antigravity',
      selectedModel: 'gemini-4-neon',
      dynamicModels: [
        {
          id: 'gemini-4-neon',
          name: 'Gemini 4 Neon',
          supportsEffort: true,
          effortLevels: ['low', 'medium', 'high', 'xhigh'],
          defaultEffort: 'medium',
        },
      ],
      liveProviders: readyOnly,
    });

    render(
      <ModelPickerPopover
        provider="antigravity"
        model="gemini-4-neon"
        effort="medium"
        declaration={decl}
        liveProviders={readyOnly}
        onSelectModel={vi.fn()}
        onSelectProvider={vi.fn()}
        onChangeEffort={onChangeEffort}
      />
    );

    const effortBadge = screen.getByTestId('model-effort-badge');
    expect(effortBadge).toHaveTextContent('Medium');
    expect(effortBadge.querySelector('svg.effort-glyph')).not.toBeNull();
    fireEvent.click(screen.getByRole('combobox', { name: 'Model' }));

    const neonRow = screen.getByRole('option', { name: /Gemini 4 Neon/i });
    expect(neonRow).not.toHaveTextContent('Fast');

    const effortSection = screen.getByTestId('model-picker-effort-section');
    expect(effortSection.querySelector('.kite-thinking-caption-row')).toBeNull();
    expect(effortSection).not.toHaveTextContent('Balanced reasoning for everyday tasks');
    fireEvent.click(within(effortSection).getByRole('radio', { name: 'Very High' }));
    expect(onChangeEffort).toHaveBeenCalledWith('xhigh');

    // Bottom anchoring check when trigger sits near bottom of viewport
    const fakeBtn = document.createElement('button');
    vi.spyOn(fakeBtn, 'getBoundingClientRect').mockReturnValue({
      top: 740,
      bottom: 768,
      left: 120,
      right: 260,
      width: 140,
      height: 28,
      x: 120,
      y: 740,
      toJSON: () => ({}),
    });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 840 });
    const coords = getAnchoredPopoverCoords(fakeBtn, 270, 160, 8, 'top', 'center');
    expect(coords.origin).toBe('bottom');
    expect(coords.bottom).toBe(840 - 740 + 8);
    expect(coords.maxHeight).toBe(740 - 8 - 48);
    expect(coords.top).toBeUndefined();
  });

  it('switches model picker labels and effort options live between en and es', () => {
    resetAppLocaleForTests('en');
    const readyOnly: ChatProviderDescriptor[] = [
      { id: 'antigravity', label: 'Antigravity', transportKind: 'acp', status: 'ready' },
    ];
    const decl = declarationFromCatalog({
      provider: 'antigravity',
      selectedModel: 'gemini-4-neon',
      dynamicModels: [
        {
          id: 'gemini-4-neon',
          name: 'Gemini 4 Neon',
          supportsEffort: true,
          effortLevels: ['low', 'medium', 'high', 'xhigh'],
          defaultEffort: 'medium',
        },
      ],
      liveProviders: readyOnly,
    });
    render(
      <ModelPickerPopover
        provider="antigravity"
        model="gemini-4-neon"
        effort="medium"
        declaration={decl}
        liveProviders={readyOnly}
        onSelectModel={vi.fn()}
        onSelectProvider={vi.fn()}
        onChangeEffort={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('combobox', { name: 'Model' }));
    expect(screen.getByRole('option', { name: /Automatic/i })).toBeInTheDocument();
    expect(screen.getByTestId('model-picker-effort-section')).toHaveTextContent('Medium');
    expect(
      screen.getByTestId('model-picker-effort-section').querySelector('.kite-thinking-caption-row'),
    ).toBeNull();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('combobox', { name: 'Modelo' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Automático/i })).toBeInTheDocument();
    expect(screen.getByTestId('model-picker-effort-section')).toHaveTextContent('Medio');
    expect(
      screen.getByTestId('model-picker-effort-section').querySelector('.kite-thinking-caption-row'),
    ).toBeNull();
  });

  it('formats unseen raw model slugs cleanly in trigger, list, and favorites', () => {
    resetAppLocaleForTests('en');
    localStorage.setItem(
      'kite_favorite_models_v1',
      JSON.stringify([{ provider: 'antigravity', modelId: 'gemini-helium' }]),
    );
    const readyOnly: ChatProviderDescriptor[] = [
      { id: 'antigravity', label: 'Antigravity', transportKind: 'acp', status: 'ready' },
    ];
    const decl = declarationFromCatalog({
      provider: 'antigravity',
      selectedModel: 'gemini-helium',
      dynamicModels: [],
      liveProviders: readyOnly,
    });
    render(
      <ModelPickerPopover
        provider="antigravity"
        model="gemini-helium"
        declaration={decl}
        liveProviders={readyOnly}
        onSelectModel={vi.fn()}
        onSelectProvider={vi.fn()}
      />,
    );

    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Gemini Helium');
    fireEvent.click(screen.getByRole('combobox', { name: 'Model' }));
    fireEvent.click(screen.getByRole('button', { name: /favorite models/i }));
    expect(screen.getByRole('option', { name: /Gemini Helium/i })).toBeInTheDocument();
  });

  it('dynamically adapts thinking tiers (including overthinking and provider defaults) across models and providers', () => {
    const onChangeEffort = vi.fn();
    const readyProviders: ChatProviderDescriptor[] = [
      { id: 'antigravity', label: 'Antigravity', transportKind: 'acp', status: 'ready' },
      { id: 'codex', label: 'Codex', transportKind: 'codex-app-server', status: 'ready' },
    ];
    const fiveTierDecl = declarationFromCatalog({
      provider: 'antigravity',
      selectedModel: 'frontier-deep',
      dynamicModels: [
        {
          id: 'frontier-deep',
          name: 'Frontier Deep',
          supportsEffort: true,
          effortLevels: ['low', 'medium', 'high', 'xhigh', 'overthinking'],
          defaultEffort: 'medium',
        },
      ],
      liveProviders: readyProviders,
    });

    const { rerender } = render(
      <ModelPickerPopover
        provider="antigravity"
        model="frontier-deep"
        effort="medium"
        declaration={fiveTierDecl}
        liveProviders={readyProviders}
        onSelectModel={vi.fn()}
        onSelectProvider={vi.fn()}
        onChangeEffort={onChangeEffort}
      />,
    );

    fireEvent.click(screen.getByRole('combobox', { name: 'Model' }));
    const effortSection = screen.getByTestId('model-picker-effort-section');
    expect(within(effortSection).getAllByRole('radio')).toHaveLength(5);
    fireEvent.click(within(effortSection).getByRole('radio', { name: 'Overthinking' }));
    expect(onChangeEffort).toHaveBeenCalledWith('overthinking');

    // Switching to Codex Automatic exposes Codex's 4 provider-level tiers dynamically
    const codexDecl = declarationFromCatalog({
      provider: 'codex',
      selectedModel: null,
      dynamicModels: [],
      liveProviders: readyProviders,
    });

    rerender(
      <ModelPickerPopover
        provider="codex"
        model={null}
        effort="high"
        declaration={codexDecl}
        liveProviders={readyProviders}
        onSelectModel={vi.fn()}
        onSelectProvider={vi.fn()}
        onChangeEffort={onChangeEffort}
      />,
    );

    expect(screen.getByTestId('model-effort-badge')).toHaveTextContent('High');
    const codexEffortSection = screen.getByTestId('model-picker-effort-section');
    expect(within(codexEffortSection).getAllByRole('radio')).toHaveLength(4);
    expect(within(codexEffortSection).getByRole('radio', { name: 'Very High' })).toBeInTheDocument();
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });
});
