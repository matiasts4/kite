import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { invokeCommand } from '../../../lib/ipc/core';
import { listChatProviders, type ChatProviderDescriptor } from '../../../lib/ipc/chat';
import * as settingsNav from '../../../lib/settingsNav';
import {
  CHAT_PROVIDER_IDS,
  PROVIDER_CATALOG,
  engineToChatProvider,
  isChatProvider,
  mergeProviderCatalog,
  type ChatProvider,
} from './types';
import {
  declarationFromCatalog,
  getMergedProviderCatalog,
  refreshLiveChatProviders,
  resetLiveChatProviderRegistry,
} from './driverDeclaration';
import {
  catalogEmptyMessage,
  classifyProviderStatus,
  providerStatusBadgeLabel,
} from './catalogEmptyState';
import { applyDraftPatch, createDraftConfig } from './hooks/useChatDraftConfig';
import { resetRememberedSelections } from './modelPersistence';
import { ModelPickerPopover } from './composer/ModelPickerPopover';
import {
  ENGINE_METADATA,
  TEAMMATE_ENGINE_IDS,
  normalizeEngineKey,
  supportsAgentChat,
} from '../agents/engineMetadata';

vi.mock('../../../lib/ipc/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/ipc/core')>();
  return {
    ...actual,
    invokeCommand: vi.fn(),
  };
});

describe('23-provider registry & engine metadata', () => {
  it('registers all 23 Thread providers in CHAT_PROVIDER_IDS and PROVIDER_CATALOG', () => {
    const expectedIds: ChatProvider[] = [
      'antigravity',
      'grok',
      'codex',
      'claude',
      'cursor',
      'opencode',
      'opencode2',
      'gemini',
      'copilot',
      'kimi',
      'droid',
      'kiro',
      'cline',
      'goose',
      'qwen-code',
      'hermes',
      'aug',
      'devin',
      'omp',
      'kilo',
      'mimo-code',
      'codebuddy',
      'pi',
    ];

    expect(CHAT_PROVIDER_IDS).toHaveLength(23);
    expect(Object.keys(PROVIDER_CATALOG)).toHaveLength(23);
    for (const id of expectedIds) {
      expect(isChatProvider(id)).toBe(true);
      const entry = PROVIDER_CATALOG[id];
      expect(entry).toBeDefined();
      expect(entry.label.trim().length).toBeGreaterThan(0);
      expect(entry.vendor.trim().length).toBeGreaterThan(0);
      expect(entry.isDynamic).toBe(true);
      expect(entry.modes).toEqual(['readOnly', 'acceptEdits', 'fullAccess']);
    }
    expect(isChatProvider('unknown-provider')).toBe(false);
  });

  it('maps every TUI engine ID and alias cleanly via engineToChatProvider', () => {
    const cases: Array<[string | null | undefined, ChatProvider]> = [
      ['antigravity', 'antigravity'],
      ['agy', 'antigravity'],
      ['grok', 'grok'],
      ['codex', 'codex'],
      ['claude', 'claude'],
      ['claude-code', 'claude'],
      ['cursor', 'cursor'],
      ['cursor-agent', 'cursor'],
      ['opencode', 'opencode'],
      ['open-code', 'opencode'],
      ['opencode2', 'opencode2'],
      ['opencode-2', 'opencode2'],
      ['open-code-2', 'opencode2'],
      ['opencode-acp', 'opencode2'],
      ['gemini', 'gemini'],
      ['gemini-cli', 'gemini'],
      ['copilot', 'copilot'],
      ['github-copilot', 'copilot'],
      ['kimi', 'kimi'],
      ['kimi-code', 'kimi'],
      ['droid', 'droid'],
      ['kiro', 'kiro'],
      ['kiro-cli', 'kiro'],
      ['cline', 'cline'],
      ['goose', 'goose'],
      ['qwen-code', 'qwen-code'],
      ['qwen', 'qwen-code'],
      ['hermes', 'hermes'],
      ['hermes-agent', 'hermes'],
      ['aug', 'aug'],
      ['auggie', 'aug'],
      ['augment', 'aug'],
      ['devin', 'devin'],
      ['omp', 'omp'],
      ['oh-my-pi', 'omp'],
      ['kilo', 'kilo'],
      ['kilocode', 'kilo'],
      ['kilo-code', 'kilo'],
      ['mimo-code', 'mimo-code'],
      ['mimo', 'mimo-code'],
      ['mimocode', 'mimo-code'],
      ['codebuddy', 'codebuddy'],
      ['code-buddy', 'codebuddy'],
      ['pi', 'pi'],
      ['pi-cli', 'pi'],
      [null, 'antigravity'],
      ['unknown-engine', 'antigravity'],
    ];

    for (const [engine, expected] of cases) {
      expect(engineToChatProvider(engine)).toBe(expected);
    }
  });

  it('exposes complete ENGINE_METADATA with supportsChat=true for all new and upgraded engines', () => {
    const newlySupported = [
      'github-copilot',
      'copilot',
      'droid',
      'kimi',
      'opencode2',
      'kiro',
      'cline',
      'goose',
      'qwen-code',
      'hermes',
      'aug',
      'devin',
      'omp',
      'kilo',
      'mimo-code',
      'codebuddy',
      'pi',
    ];

    for (const engineId of newlySupported) {
      const meta = ENGINE_METADATA[engineId];
      expect(meta, `${engineId} metadata missing`).toBeDefined();
      expect(meta.displayName.trim().length).toBeGreaterThan(0);
      expect(meta.vendor && meta.vendor.trim().length > 0).toBe(true);
      expect(meta.installHint && meta.installHint.trim().length > 0).toBe(true);
      expect(meta.supportsChat).toBe(true);
      expect(supportsAgentChat(engineId)).toBe(true);
    }

    for (const engineId of [
      'opencode2',
      'kiro',
      'cline',
      'goose',
      'qwen-code',
      'hermes',
      'aug',
      'devin',
      'omp',
      'kilo',
      'mimo-code',
      'codebuddy',
      'pi',
    ] as const) {
      expect(TEAMMATE_ENGINE_IDS).toContain(engineId);
    }

    expect(normalizeEngineKey('kiro-cli')).toBe('kiro');
    expect(normalizeEngineKey('auggie')).toBe('aug');
    expect(normalizeEngineKey('oh-my-pi')).toBe('omp');
    expect(normalizeEngineKey('kilocode')).toBe('kilo');
    expect(normalizeEngineKey('mimo')).toBe('mimo-code');
  });
});

describe('draft config across all 23 providers', () => {
  beforeEach(() => {
    resetRememberedSelections();
  });

  it('persists and restores newly registered providers without filtering to 7 providers', () => {
    for (const target of ['kiro', 'pi', 'copilot', 'qwen-code', 'opencode2', 'mimo-code'] as ChatProvider[]) {
      applyDraftPatch(
        { provider: 'antigravity', mode: 'fullAccess', model: null, effort: null },
        { provider: target, model: `${target}-model` }
      );
      const restored = createDraftConfig('antigravity');
      expect(restored.provider).toBe(target);
      expect(restored.model).toBe(`${target}-model`);
    }
  });
});

describe('catalogEmptyState with too-old support', () => {
  it('renders clear upgrade guidance for too-old CLIs and preserves existing states', () => {
    expect(
      catalogEmptyMessage('too-old', 'Kiro', { detectedVersion: '0.4.0', minVersion: '0.9.0' })
    ).toBe('Upgrade Kiro (0.4.0 detected; requires 0.9.0+).');
    expect(catalogEmptyMessage('too-old', 'Kiro', { minVersion: '0.9.0' })).toBe(
      'Upgrade Kiro to version 0.9.0 or newer.'
    );
    expect(catalogEmptyMessage('too-old', 'Kiro', { detectedVersion: '0.4.0' })).toBe(
      'Upgrade Kiro (0.4.0 is below the minimum supported version).'
    );
    expect(catalogEmptyMessage('too-old', 'Kiro')).toBe(
      'Upgrade Kiro to a newer CLI version.'
    );
    expect(catalogEmptyMessage('missing-binary', 'Pi')).toBe('Open provider settings.');
    expect(catalogEmptyMessage('signed-out', 'Goose')).toBe('Sign in.');

    expect(classifyProviderStatus('too-old')).toBe('too-old');
    expect(classifyProviderStatus('missing-binary')).toBe('missing-binary');
    expect(classifyProviderStatus('signed-out')).toBe('signed-out');
    expect(classifyProviderStatus('ready')).toBe('ready');
    expect(classifyProviderStatus('unknown')).toBe('empty');

    expect(providerStatusBadgeLabel('missing-binary')).toBe('Not installed');
    expect(providerStatusBadgeLabel('too-old')).toBe('Update CLI');
    expect(providerStatusBadgeLabel('signed-out')).toBe('Sign in');
    expect(providerStatusBadgeLabel('ready')).toBeNull();
  });
});

describe('listChatProviders IPC & dynamic catalog merge', () => {
  beforeEach(() => {
    vi.mocked(invokeCommand).mockReset();
    resetLiveChatProviderRegistry();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetLiveChatProviderRegistry();
  });

  it('normalizes array and wrapped payloads from list_chat_providers', async () => {
    vi.mocked(invokeCommand).mockResolvedValueOnce([
      {
        id: 'pi',
        label: 'Pi',
        transportKind: 'pi-rpc',
        status: 'ready',
        accountHomeVariable: 'PI_CODING_AGENT_DIR',
        supportsMultiplex: false,
        models: [{ id: 'pi-default', name: 'Pi Default', supportsEffort: true }],
      },
      {
        id: 'kiro',
        label: 'Kiro',
        transport_kind: 'acp',
        status: 'too-old',
        min_version: '1.5.0',
        detected_version: '1.0.0',
        supports_multiplex: true,
      },
    ]);

    const rows = await listChatProviders();
    expect(invokeCommand).toHaveBeenCalledWith('list_chat_providers');
    expect(rows).toEqual([
      {
        id: 'pi',
        label: 'Pi',
        transportKind: 'pi-rpc',
        status: 'ready',
        accountHomeVariable: 'PI_CODING_AGENT_DIR',
        supportsMultiplex: false,
        models: [{ id: 'pi-default', name: 'Pi Default', supportsEffort: true }],
      },
      {
        id: 'kiro',
        label: 'Kiro',
        transportKind: 'acp',
        status: 'too-old',
        minVersion: '1.5.0',
        detectedVersion: '1.0.0',
        supportsMultiplex: true,
      },
    ]);

    vi.mocked(invokeCommand).mockResolvedValueOnce({
      providers: [
        {
          id: 'goose',
          label: 'Goose',
          transportKind: 'acp',
          status: 'signed-out',
        },
      ],
    });
    const wrapped = await listChatProviders();
    expect(wrapped).toHaveLength(1);
    expect(wrapped[0]).toMatchObject({ id: 'goose', status: 'signed-out' });
  });

  it('logs a warning and returns [] when list_chat_providers fails in browser preview', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(invokeCommand).mockRejectedValueOnce(new Error('Running in web browser'));

    const rows = await listChatProviders();
    expect(rows).toEqual([]);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('list_chat_providers unavailable'),
      expect.any(Error)
    );
  });

  it('merges live descriptors into all 23 providers and exposes status/models in declarations', async () => {
    const live: ChatProviderDescriptor[] = [
      {
        id: 'pi',
        label: 'Pi RPC',
        transportKind: 'pi-rpc',
        status: 'ready',
        accountHomeVariable: 'PI_CODING_AGENT_DIR',
        models: [{ id: 'pi-sonnet', name: 'Pi Sonnet', supportsEffort: true }],
      },
      {
        id: 'kiro',
        label: 'Kiro',
        transportKind: 'acp',
        status: 'too-old',
        minVersion: '1.5.0',
        detectedVersion: '1.0.0',
      },
      {
        id: 'devin',
        label: 'Devin',
        transportKind: 'acp',
        status: 'missing-binary',
      },
    ];
    vi.mocked(invokeCommand).mockResolvedValueOnce(live);

    await refreshLiveChatProviders(true);
    const merged = getMergedProviderCatalog();
    expect(Object.keys(merged)).toHaveLength(23);
    expect(merged.pi.label).toBe('Pi RPC');
    expect(merged.pi.accountHomeVariable).toBe('PI_CODING_AGENT_DIR');
    expect(merged.pi.models).toEqual([
      { id: 'pi-sonnet', name: 'Pi Sonnet', supportsEffort: true },
    ]);
    expect(merged.kiro.status).toBe('too-old');
    expect(merged.devin.status).toBe('missing-binary');

    const kiroDecl = declarationFromCatalog({ provider: 'kiro' });
    expect(kiroDecl.providers).toHaveLength(23);
    expect(kiroDecl.unlistedReasons?.model).toBe(
      'Upgrade Kiro (1.0.0 detected; requires 1.5.0+).'
    );

    const piDecl = declarationFromCatalog({ provider: 'pi' });
    expect(piDecl.models.some((m) => m.id === 'pi-sonnet')).toBe(true);

    const directMerge = mergeProviderCatalog(live);
    expect(directMerge.kiro.minVersion).toBe('1.5.0');
  });
});

describe('ModelPickerPopover with connected rail filtering and status hints', () => {
  beforeEach(() => {
    localStorage.clear();
    resetLiveChatProviderRegistry();
    vi.restoreAllMocks();
  });

  it('keeps ready providers plus the active provider in the rail and displays missing-binary, too-old, and signed-out hints', () => {
    const openSpy = vi.spyOn(settingsNav, 'openSettingsTab').mockImplementation(() => {});
    const liveProviders: ChatProviderDescriptor[] = [
      {
        id: 'claude',
        label: 'Claude Code',
        transportKind: 'claude-stream-json',
        status: 'ready',
      },
      {
        id: 'antigravity',
        label: 'Antigravity',
        transportKind: 'acp',
        status: 'ready',
      },
      {
        id: 'kiro',
        label: 'Kiro',
        transportKind: 'acp',
        status: 'too-old',
        minVersion: '1.5.0',
        detectedVersion: '1.0.0',
      },
      {
        id: 'devin',
        label: 'Devin',
        transportKind: 'acp',
        status: 'missing-binary',
      },
      {
        id: 'goose',
        label: 'Goose',
        transportKind: 'acp',
        status: 'signed-out',
      },
    ];

    const kiroDecl = declarationFromCatalog({
      provider: 'kiro',
      liveProviders,
    });

    const onSelectProvider = vi.fn();
    const { rerender } = render(
      createElement(ModelPickerPopover, {
        provider: 'kiro',
        model: null,
        declaration: kiroDecl,
        liveProviders,
        onSelectModel: vi.fn(),
        onSelectProvider,
      })
    );

    fireEvent.click(screen.getByRole('combobox', { name: 'Model' }));

    expect(screen.getByRole('button', { name: 'Kiro' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Claude Code' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Antigravity' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Devin' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Goose' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pi' })).toBeNull();

    expect(screen.getByText('Update CLI')).toBeInTheDocument();
    expect(
      screen.getByText('Upgrade Kiro (1.0.0 detected; requires 1.5.0+).')
    ).toBeInTheDocument();

    rerender(
      createElement(ModelPickerPopover, {
        provider: 'devin',
        model: null,
        declaration: declarationFromCatalog({ provider: 'devin', liveProviders }),
        liveProviders,
        onSelectModel: vi.fn(),
        onSelectProvider,
      })
    );

    expect(screen.getByRole('button', { name: 'Devin' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Claude Code' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Kiro' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Goose' })).toBeNull();
    expect(screen.getByText('Not installed')).toBeInTheDocument();
    expect(screen.getByText('Open provider settings.')).toBeInTheDocument();

    rerender(
      createElement(ModelPickerPopover, {
        provider: 'goose',
        model: null,
        declaration: declarationFromCatalog({ provider: 'goose', liveProviders }),
        liveProviders,
        onSelectModel: vi.fn(),
        onSelectProvider,
      })
    );

    expect(screen.getByRole('button', { name: 'Goose' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Kiro' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Devin' })).toBeNull();
    expect(screen.getByText('Sign in')).toBeInTheDocument();
    expect(screen.getByText('Sign in.')).toBeInTheDocument();

    const addBtn = screen.getByRole('button', { name: 'Add provider' });
    fireEvent.click(addBtn);
    expect(openSpy).toHaveBeenCalledWith('quotas');
  });
});
