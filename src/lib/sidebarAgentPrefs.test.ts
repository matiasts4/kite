import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import {
  SIDEBAR_AGENT_VISIBILITY_STORAGE_KEY,
  SIDEBAR_HIDDEN_AGENTS_STORAGE_KEY,
  readHiddenSidebarAgentIds,
  readSidebarAgentVisibilityMode,
  setSidebarAgentHidden,
  unhideAllSidebarAgents,
  useSidebarAgentPrefs,
  writeHiddenSidebarAgentIds,
  writeSidebarAgentVisibilityMode,
} from './sidebarAgentPrefs';

function PrefsProbe() {
  const { visibilityMode, hiddenIds } = useSidebarAgentPrefs();
  return createElement(
    'div',
    { 'data-testid': 'prefs-probe' },
    createElement('span', { 'data-testid': 'mode' }, visibilityMode),
    createElement('span', { 'data-testid': 'hidden' }, hiddenIds.join(',')),
  );
}

describe('sidebarAgentPrefs', () => {
  beforeEach(() => {
    window.localStorage.removeItem(SIDEBAR_AGENT_VISIBILITY_STORAGE_KEY);
    window.localStorage.removeItem(SIDEBAR_HIDDEN_AGENTS_STORAGE_KEY);
  });

  afterEach(() => {
    cleanup();
    window.localStorage.removeItem(SIDEBAR_AGENT_VISIBILITY_STORAGE_KEY);
    window.localStorage.removeItem(SIDEBAR_HIDDEN_AGENTS_STORAGE_KEY);
  });

  it('defaults to auto visibility mode and empty hidden list', () => {
    expect(readSidebarAgentVisibilityMode()).toBe('auto');
    expect(readHiddenSidebarAgentIds()).toEqual([]);
  });

  it('persists visibility mode and deduplicated hidden agent IDs', () => {
    writeSidebarAgentVisibilityMode('pinned-only');
    expect(readSidebarAgentVisibilityMode()).toBe('pinned-only');

    writeHiddenSidebarAgentIds(['agent-1', ' agent-1 ', 'agent-2', '']);
    expect(readHiddenSidebarAgentIds()).toEqual(['agent-1', 'agent-2']);

    setSidebarAgentHidden('agent-3', true);
    setSidebarAgentHidden('agent-1', false);
    expect(readHiddenSidebarAgentIds()).toEqual(['agent-2', 'agent-3']);

    unhideAllSidebarAgents();
    expect(readHiddenSidebarAgentIds()).toEqual([]);
  });

  it('updates subscribed components reactively with referentially stable snapshots', () => {
    render(createElement(PrefsProbe));

    expect(screen.getByTestId('mode')).toHaveTextContent('auto');
    expect(screen.getByTestId('hidden')).toHaveTextContent('');

    act(() => {
      writeSidebarAgentVisibilityMode('pinned-only');
      setSidebarAgentHidden('orion', true);
    });

    expect(screen.getByTestId('mode')).toHaveTextContent('pinned-only');
    expect(screen.getByTestId('hidden')).toHaveTextContent('orion');

    act(() => {
      unhideAllSidebarAgents();
      writeSidebarAgentVisibilityMode('auto');
    });

    expect(screen.getByTestId('mode')).toHaveTextContent('auto');
    expect(screen.getByTestId('hidden')).toHaveTextContent('');
  });
});
