import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../lib/i18n';
import { ComposerModToolbar } from './ComposerModToolbar';
import { registerInstalledMod, resetModRegistryForTests } from '../../lib/mods/modRegistry';
import { enableMod, resetRegionModsState } from '../../lib/mods/modRuntime';
import { publishModHostSlice, resetModHostStoreForTests } from '../../lib/mods/modHostContext';
import {
  MOD_INSERT_PROMPT_EVENT,
  MOD_INTENT_EVENT,
  type ModIntentEventDetail,
} from '../../lib/mods/modIntentDispatcher';
import type { KiteModManifest } from '../../lib/mods/modTypes';

const QUALITY_COMPOSER_MOD: KiteModManifest = {
  schemaVersion: 2,
  id: 'quality-composer-pulse',
  name: 'Quality Gate Pulse',
  version: '1.0.0',
  description: 'Sends failing checks directly to the active chat composer.',
  author: 'Kite Code',
  minKiteVersion: '0.1.0',
  category: 'workflow',
  runtimeKind: 'declarative',
  tags: ['quality', 'composer'],
  iconName: 'activity',
  allowedRegions: ['right-dock', 'status-bar'],
  defaultRegion: 'status-bar',
  allowedSlots: ['right-dock', 'status-bar', 'composer.toolbar'],
  defaultSlots: ['composer.toolbar'],
  dataSources: ['tasks'],
  dataSlices: ['tasks'],
  widgets: [
    {
      id: 'send-failure',
      kind: 'action-bar',
      label: 'Quality Failure',
      actionLabel: 'Enviar fallo al thread',
      slots: ['composer.toolbar'],
      showWhen: { key: 'tasks.pendingCount', op: 'gt', value: 0 },
      toneRules: [{ when: { key: 'tasks.pendingCount', op: 'gte', value: 2 }, tone: 'danger' }],
      intent: {
        type: 'prompt.insert',
        text: 'Investiga y corrige los tests fallidos del quality gate.',
      },
    },
  ],
};

const SKILLS_COMPOSER_MOD: KiteModManifest = {
  schemaVersion: 2,
  id: 'pinned-skills-composer',
  name: 'Pinned Skills Bar',
  version: '1.0.0',
  description: 'Quick-trigger pinned skills and modified files inside composer.',
  author: 'Kite Code',
  minKiteVersion: '0.1.0',
  category: 'workflow',
  runtimeKind: 'declarative',
  tags: ['skills', 'git'],
  iconName: 'sparkles',
  allowedRegions: ['sidebar'],
  defaultRegion: 'sidebar',
  allowedSlots: ['sidebar', 'sidebar.mod-dock', 'composer.toolbar'],
  defaultSlots: ['composer.toolbar'],
  dataSources: ['skills', 'diffs'],
  dataSlices: ['skills', 'git'],
  widgets: [
    {
      id: 'pinned-skills',
      kind: 'item-list',
      label: 'Pinned Skills',
      itemsSource: 'skills',
      maxItems: 3,
      slots: ['composer.toolbar'],
      itemAction: { type: 'prompt.insert', params: { text: '{{trigger}} ' } },
    },
    {
      id: 'modified-files',
      kind: 'item-list',
      label: 'Modified Files',
      itemsSource: 'git',
      maxItems: 2,
      slots: ['composer.toolbar'],
      itemAction: { type: 'prompt.insert', params: { text: '@{{path}} ' } },
    },
  ],
};

describe('ComposerModToolbar', () => {
  beforeEach(() => {
    localStorage.clear();
    resetAppLocaleForTests();
    resetModRegistryForTests();
    resetRegionModsState();
    resetModHostStoreForTests();
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('returns null (0 DOM nodes) when no enabled mod projects into composer.toolbar', () => {
    const { container } = render(<ComposerModToolbar workspaceId="ws-1" threadId="t-1" />);
    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId('composer-mod-toolbar')).toBeNull();
  });

  it('respects showWhen rules (collapses to null when false, renders with dynamic tone when true) and dispatches explicitUserGesture intent', () => {
    expect(registerInstalledMod(QUALITY_COMPOSER_MOD).ok).toBe(true);
    enableMod(QUALITY_COMPOSER_MOD.id, 'composer.toolbar');

    const { container } = render(<ComposerModToolbar workspaceId="ws-1" threadId="t-1" />);
    expect(container.firstChild).toBeNull();

    act(() => {
      publishModHostSlice('tasks', {
        pendingCount: 2,
        inProgressCount: 0,
        completedCount: 1,
        totalCount: 3,
        items: [],
      });
    });

    const chip = screen.getByRole('button', { name: /Enviar fallo al thread/i });
    expect(screen.getByTestId('composer-mod-toolbar')).toBeInTheDocument();
    expect(chip).toHaveAttribute('data-tone', 'danger');

    const intentSpy = vi.fn();
    const promptSpy = vi.fn();
    const onIntent = (e: Event) => intentSpy((e as CustomEvent<ModIntentEventDetail>).detail);
    const onPrompt = (e: Event) => promptSpy((e as CustomEvent).detail);
    window.addEventListener(MOD_INTENT_EVENT, onIntent);
    window.addEventListener(MOD_INSERT_PROMPT_EVENT, onPrompt);

    fireEvent.click(chip);

    expect(intentSpy).toHaveBeenCalledTimes(1);
    expect(intentSpy.mock.calls[0][0]).toMatchObject({
      explicitUserGesture: true,
      sourceModId: 'quality-composer-pulse',
      intent: { type: 'prompt.insert', text: 'Investiga y corrige los tests fallidos del quality gate.' },
    });
    expect(promptSpy).toHaveBeenCalledTimes(1);

    window.removeEventListener(MOD_INTENT_EVENT, onIntent);
    window.removeEventListener(MOD_INSERT_PROMPT_EVENT, onPrompt);
  });

  it('renders collection-backed skill trigger and @file chips from ModHostContext slices', () => {
    expect(registerInstalledMod(SKILLS_COMPOSER_MOD).ok).toBe(true);
    enableMod(SKILLS_COMPOSER_MOD.id, 'composer.toolbar');

    publishModHostSlice('skills', [
      { id: 'odd', name: 'ODD Workflow', trigger: '/odd', pinned: true },
      { id: 'qa', name: 'Desktop QA', trigger: '/qa', pinned: false },
    ]);
    publishModHostSlice('git', {
      workspaceId: 'ws-1', workspaceName: 'Kite', branch: 'main',
      ahead: 0, behind: 0, changedCount: 1,
      modifiedFiles: [{ path: 'src/App.tsx', status: 'M' }],
      worktrees: [],
    });

    const promptEvents: Array<{ text?: string; sourceModId?: string }> = [];
    const onPrompt = (e: Event) => promptEvents.push((e as CustomEvent).detail);
    window.addEventListener(MOD_INSERT_PROMPT_EVENT, onPrompt);

    render(<ComposerModToolbar workspaceId="ws-1" threadId="t-1" />);
    fireEvent.click(screen.getByRole('button', { name: '/odd' }));
    fireEvent.click(screen.getByRole('button', { name: '@App.tsx' }));

    expect(promptEvents).toHaveLength(2);
    expect(promptEvents[0]).toMatchObject({ text: '/odd ', sourceModId: 'pinned-skills-composer' });
    expect(promptEvents[1]).toMatchObject({ text: '@src/App.tsx ', sourceModId: 'pinned-skills-composer' });

    window.removeEventListener(MOD_INSERT_PROMPT_EVENT, onPrompt);
  });

  it('switches toolbar aria-label and fallback dock tooltip live between en and es', () => {
    const dockOnlyMod: KiteModManifest = {
      ...QUALITY_COMPOSER_MOD,
      id: 'dock-only-composer',
      name: 'Focus Dock',
      allowedRegions: ['right-dock'],
      defaultRegion: 'right-dock',
      allowedSlots: ['composer.toolbar', 'right-dock'],
      defaultSlots: ['composer.toolbar'],
      widgets: [
        {
          id: 'dock-stat',
          kind: 'metric-row',
          label: 'Dock Metric',
          dataKey: 'workspace.changedCount',
          slots: ['right-dock'],
        },
      ],
    };
    expect(registerInstalledMod(dockOnlyMod).ok).toBe(true);
    enableMod(dockOnlyMod.id, 'composer.toolbar');

    render(<ComposerModToolbar workspaceId="ws-1" threadId="t-1" />);

    expect(screen.getByRole('toolbar', { name: 'Mod quick actions' })).toBeTruthy();
    expect(screen.getByTitle('Open Focus Dock')).toBeTruthy();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('toolbar', { name: 'Acciones rápidas de mods' })).toBeTruthy();
    expect(screen.getByTitle('Abrir Focus Dock')).toBeTruthy();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByRole('toolbar', { name: 'Mod quick actions' })).toBeTruthy();
  });
});
