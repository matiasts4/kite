import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  getShared,
  resetExtensionSharedBusForTests,
} from '../../lib/extensions/extensionSharedBus';
import { batchPublishModHostSlices } from '../../lib/mods/modHostContext';
import { validateSurfaceTree } from '../../lib/templates/surfaceTreeTypes';
import type { AgentProfile, Workspace } from '../../types';
import type { ChatThreadSummary } from '../sidebar/types';
import {
  ORCHESTRATOR_FOCUS_MODE_KEY,
  OrchestratorDeckBand,
} from './OrchestratorDeckBand';

const fsSpecifier = ['node', 'fs'].join(':');
const pathSpecifier = ['node', 'path'].join(':');
const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
  readFileSync: (filePath: string, encoding: 'utf8') => string;
};
const path = (await import(/* @vite-ignore */ pathSpecifier)) as {
  resolve: (...segments: string[]) => string;
};

const WORKSPACES: Workspace[] = [
  {
    id: 'ws-kite',
    displayName: 'Kite Code',
    createdAtUnixMs: 1,
    lastOpenedAtUnixMs: 1,
    pinned: false,
    available: true,
  },
];

const AGENTS: AgentProfile[] = [
  {
    id: 'ag-coord',
    name: 'Coordinator',
    engine: 'claude',
    avatar: null,
    createdAtUnixMs: 1,
    pinned: false,
    order: 0,
  },
];

function makeThreads(nowMs: number): ChatThreadSummary[] {
  return [
    {
      id: 'coord-1',
      title: 'Ship Orchestrator Deck',
      workspaceId: 'ws-kite',
      status: 'running',
      liveSubagentCount: 2,
      updatedAtUnixMs: nowMs - 48_000,
    },
    {
      id: 'sub-1',
      parentThreadId: 'coord-1',
      subagentRole: 'sentinel',
      title: 'Audit layout contracts',
      workspaceId: 'ws-kite',
      status: 'waiting',
      pendingApproval: { requestId: 'req-sub-1', toolName: 'shell' },
      updatedAtUnixMs: nowMs - 20_000,
    },
    {
      id: 'sub-2',
      parentThreadId: 'coord-1',
      subagentRole: 'tester',
      title: 'Run vitest suite',
      workspaceId: 'ws-kite',
      status: 'running',
      updatedAtUnixMs: nowMs - 15_000,
    },
    {
      id: 'coord-2',
      title: 'Idle documentation sweep',
      workspaceId: 'ws-kite',
      status: 'idle',
      updatedAtUnixMs: nowMs - 400_000,
    },
  ];
}

function resetHostSlices(): void {
  batchPublishModHostSlices({
    asks: [],
    agents: [],
    threads: [],
    context: {
      usedTokens: 0,
      maxTokens: 0,
      occupancyPct: 0,
      savedTokens: 0,
      savedPct: 0,
      activeThreadId: null,
      updatedAtMs: 0,
    },
  });
}

describe('OrchestratorDeckBand (Spec S3)', () => {
  beforeEach(() => {
    resetExtensionSharedBusForTests();
    resetHostSlices();
  });

  afterEach(() => {
    resetExtensionSharedBusForTests();
    resetHostSlices();
  });

  it('groups subagents under their coordinator, rolls up blocked ask counts, and toggles collapse', () => {
    const nowMs = Date.now();
    const onSelectThread = vi.fn();

    batchPublishModHostSlices({
      asks: [
        {
          id: 'ask-sub-1',
          kind: 'approval',
          title: 'Allow shell test run',
          threadId: 'sub-1',
          createdAtMs: nowMs - 5_000,
        },
      ],
      agents: [
        {
          id: 'agent-c1',
          name: 'Coordinator',
          status: 'running',
          tool: 'review-round 2/5',
          threadId: 'coord-1',
        },
      ],
    });

    render(
      <OrchestratorDeckBand
        agents={AGENTS}
        onSelectThread={onSelectThread}
        orientation="top"
        selectedThreadId="coord-1"
        selectedWorkspaceId="ws-kite"
        threads={makeThreads(nowMs)}
        workMode="chat"
        workspaces={WORKSPACES}
      />
    );

    // Coordinator card renders and bubbles up the child subagent's ask count
    const coordCard = screen.getByTestId('orchestrator-card-coord-1');
    expect(coordCard.getAttribute('data-lane')).toBe('needs-you');
    expect(screen.getByTestId('orchestrator-rollup-coord-1').textContent).toContain('1 ask');

    // Monospaced workflow step badge renders from live agent tool
    expect(screen.getByTestId('orchestrator-step-coord-1').textContent).toContain('review-round 2/5');

    // Nested subagent rows render under coordinator and collapse on toggle
    expect(screen.getByTestId('orchestrator-subagent-sub-1')).toBeTruthy();
    expect(screen.getByTestId('orchestrator-subagent-sub-2')).toBeTruthy();

    fireEvent.click(screen.getByTestId('orchestrator-subagent-sub-1'));
    expect(onSelectThread).toHaveBeenCalledWith('sub-1');

    const toggleBtn = screen.getByTestId('orchestrator-toggle-coord-1');
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(toggleBtn);
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('orchestrator-subagents-coord-1')).toBeNull();
  });

  it('toggles Focus (F) dim mode via pill and keyboard shortcut while ignoring inputs', () => {
    const nowMs = Date.now();
    render(
      <OrchestratorDeckBand
        agents={AGENTS}
        onSelectThread={vi.fn()}
        orientation="side"
        selectedThreadId="coord-1"
        selectedWorkspaceId="ws-kite"
        threads={makeThreads(nowMs)}
        workMode="chat"
        workspaces={WORKSPACES}
      />
    );

    const deck = screen.getByTestId('layout-band-orchestrator-deck');
    const idleCard = screen.getByTestId('orchestrator-card-coord-2');
    const urgentCard = screen.getByTestId('orchestrator-card-coord-1');

    expect(deck.getAttribute('data-focus-mode')).toBe('false');
    expect(idleCard.getAttribute('data-dimmed')).toBeNull();

    // Pressing F toggles focus mode and syncs via extensionSharedBus
    fireEvent.keyDown(window, { key: 'f' });
    expect(deck.getAttribute('data-focus-mode')).toBe('true');
    expect(getShared<boolean>(ORCHESTRATOR_FOCUS_MODE_KEY)).toBe(true);
    expect(idleCard.getAttribute('data-dimmed')).toBe('true');
    expect(urgentCard.getAttribute('data-dimmed')).toBeNull();

    // Pressing F inside the filter search input must NOT toggle focus mode off
    const searchInput = screen.getByLabelText('Filter coordinators and subagents');
    fireEvent.keyDown(searchInput, { key: 'f' });
    expect(deck.getAttribute('data-focus-mode')).toBe('true');

    // Clicking the Focus (F) pill toggles it back off
    fireEvent.click(screen.getByTestId('orchestrator-focus-toggle'));
    expect(deck.getAttribute('data-focus-mode')).toBe('false');
    expect(getShared<boolean>(ORCHESTRATOR_FOCUS_MODE_KEY)).toBe(false);
    expect(idleCard.getAttribute('data-dimmed')).toBeNull();
  });

  it('shows ctx % warning/danger tones, prompt-cache expiry countdown, and dispatches Clear + Recap', () => {
    const nowMs = Date.now();
    batchPublishModHostSlices({
      context: {
        usedTokens: 162_000,
        maxTokens: 200_000,
        occupancyPct: 81,
        savedTokens: 12_000,
        savedPct: 7,
        activeThreadId: 'coord-1',
        updatedAtMs: nowMs - 48_000,
      },
    });

    const promptEvents: Array<Record<string, unknown>> = [];
    const listener = (ev: Event) => {
      promptEvents.push((ev as CustomEvent).detail as Record<string, unknown>);
    };
    window.addEventListener('kite:insert-prompt', listener);

    const { rerender } = render(
      <OrchestratorDeckBand
        agents={AGENTS}
        onSelectThread={vi.fn()}
        orientation="top"
        selectedThreadId="coord-1"
        selectedWorkspaceId="ws-kite"
        threads={makeThreads(nowMs)}
        workMode="chat"
        workspaces={WORKSPACES}
      />
    );

    const ctxEl = screen.getByTestId('orchestrator-ctx-telemetry');
    expect(ctxEl.textContent).toContain('81%');
    expect(ctxEl.getAttribute('data-tone')).toBe('warn');

    const expiryEl = screen.getByTestId('orchestrator-cache-expiry');
    expect(expiryEl.textContent).toMatch(/^exp\. 4m \d{2}s$/);

    // Elevate ctx % above 88% -> danger tone
    batchPublishModHostSlices({
      context: {
        usedTokens: 184_000,
        maxTokens: 200_000,
        occupancyPct: 92,
        savedTokens: 12_000,
        savedPct: 6,
        activeThreadId: 'coord-1',
        updatedAtMs: nowMs - 48_000,
      },
    });
    rerender(
      <OrchestratorDeckBand
        agents={AGENTS}
        onSelectThread={vi.fn()}
        orientation="top"
        selectedThreadId="coord-1"
        selectedWorkspaceId="ws-kite"
        threads={makeThreads(nowMs)}
        workMode="chat"
        workspaces={WORKSPACES}
      />
    );
    expect(screen.getByTestId('orchestrator-ctx-telemetry').getAttribute('data-tone')).toBe('danger');

    // Clear + Recap dispatches kite:insert-prompt with /compact
    fireEvent.click(screen.getByTestId('orchestrator-clear-recap-btn'));
    expect(promptEvents).toEqual([
      { text: '/compact', submit: true, source: 'orchestrator-deck' },
    ]);

    window.removeEventListener('kite:insert-prompt', listener);
  });

  it('toggles all subagent trees from the header Tree button and renders side tactical rail variants', () => {
    const nowMs = Date.now();
    render(
      <OrchestratorDeckBand
        agents={AGENTS}
        onSelectThread={vi.fn()}
        orientation="side"
        selectedThreadId="coord-1"
        selectedWorkspaceId="ws-kite"
        threads={makeThreads(nowMs)}
        workMode="chat"
        workspaces={WORKSPACES}
      />
    );

    expect(screen.getByTestId('orchestrator-agent-count').textContent?.trim()).toBe('4');
    expect(screen.getByTestId('orchestrator-card-coord-1').getAttribute('data-variant')).toBe('featured');
    expect(screen.getByTestId('orchestrator-card-coord-2').getAttribute('data-variant')).toBe('compact');

    const treeBtn = screen.getByTestId('orchestrator-tree-toggle');
    expect(treeBtn.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('orchestrator-subagents-coord-1')).toBeTruthy();

    fireEvent.click(treeBtn);
    expect(treeBtn.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByTestId('orchestrator-subagents-coord-1')).toBeNull();

    // Per-card expand still works even when global Tree toggle is off
    fireEvent.click(screen.getByTestId('orchestrator-toggle-coord-1'));
    expect(screen.getByTestId('orchestrator-subagents-coord-1')).toBeTruthy();

    // Turning Tree toggle back on expands all again cleanly
    fireEvent.click(treeBtn);
    expect(treeBtn.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('orchestrator-subagents-coord-1')).toBeTruthy();
  });

  it('validates board/template.json v3.3.0 matte graphite defaults and all deck-position option trees', () => {
    const raw = JSON.parse(
      fs.readFileSync(path.resolve('template-packs', 'packs', 'board', 'template.json'), 'utf8')
    ) as {
      schemaVersion: number;
      version: string;
      name: string;
      preview: { wireframe: { surface: string; muted: string; accent: string; ink: string; palette: string[] } };
      themeDefaults: { darkThemeId: string };
      layout: { surfaceTree: unknown };
      options: Array<{
        id: string;
        choices?: Array<{ value: string; patch?: { surfaceTree?: unknown } }>;
      }>;
    };

    expect(raw.schemaVersion).toBe(3);
    expect(raw.version).toBe('3.3.0');
    expect(raw.name).toBe('Orchestrator Deck');
    expect(raw.themeDefaults.darkThemeId).toBe('kite-dark');
    expect(raw.preview.wireframe.surface).toBe('#111318');
    expect(raw.preview.wireframe.muted).toBe('#171a21');
    expect(raw.preview.wireframe.accent).toBe('#818cf8');
    expect(raw.preview.wireframe.ink).toBe('#e2e8f0');
    expect(raw.preview.wireframe.palette).toEqual(['#111318', '#171a21', '#818cf8', '#e2e8f0']);

    const rootResult = validateSurfaceTree(raw.layout.surfaceTree, 'board.layout.surfaceTree');
    expect(rootResult.ok).toBe(true);

    const deckPos = raw.options.find((o) => o.id === 'deck-position');
    expect(deckPos?.choices?.map((c) => c.value)).toEqual(['top', 'side', 'split-telemetry']);
    for (const choice of deckPos?.choices ?? []) {
      const res = validateSurfaceTree(
        choice.patch?.surfaceTree,
        `board.options.deck-position.${choice.value}`
      );
      expect(res.ok, `choice "${choice.value}" surfaceTree must be valid`).toBe(true);
    }
  });
});
