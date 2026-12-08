import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import DefaultOddTrackerPanel, { OddTrackerPanel } from './OddTrackerPanel';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import { OddTrackerRegionWidget } from '../../mods/OddTrackerRegionWidget';
import * as oddTrackerIpc from '../../../lib/ipc/oddTracker';
import {
  MOD_INSERT_PROMPT_EVENT,
  subscribeModIntents,
} from '../../../lib/mods/modIntentDispatcher';
import { resetRegionModsState, setModConfigValue } from '../../../lib/mods/modRuntime';
import {
  ODD_TRACKER_REFRESH_EVENT,
  useOddTrackerData,
} from '../../../lib/panels/oddTrackerData';
import type {
  OddSpecItemDto,
  OddSpecsSnapshotDto,
} from '../../../lib/ipc/oddTracker';

vi.mock('../../../lib/panels/oddTrackerData', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../lib/panels/oddTrackerData')>();
  return {
    ...actual,
    useOddTrackerData: vi.fn(),
  };
});

const SAMPLE_SPECS: OddSpecItemDto[] = [
  {
    slug: 'voice-pipeline',
    title: 'Voice Pipeline',
    objective: 'Streaming audio orchestration.',
    tier: 'public',
    relativePath: 'odd/tasks/voice-pipeline.md',
    status: 'in-progress',
    specsCount: 2,
    totalTasks: 3,
    completedTasks: 1,
    pendingTasks: 2,
    progressPct: 33,
    modifiedAtUnixMs: 1700000003000,
    tasks: [
      {
        id: 'T1',
        completed: true,
        specs: ['S1'],
        risk: 'none',
        highRisk: false,
        description: 'Capture microphone stream',
      },
      {
        id: 'T2',
        completed: false,
        specs: ['S1', 'S2'],
        risk: 'item 4 (async ordering)',
        highRisk: true,
        description: 'Wire VAD turn boundary',
      },
      {
        id: 'T3',
        completed: false,
        specs: ['S2'],
        risk: 'none',
        highRisk: false,
        description: 'Add ElevenLabs fallback',
      },
    ],
  },
  {
    slug: 'sandbox-guard',
    title: 'Sandbox Guard',
    objective: 'Restrict child processes.',
    tier: 'public',
    relativePath: 'odd/tasks/sandbox-guard.md',
    status: 'pending',
    specsCount: 1,
    totalTasks: 1,
    completedTasks: 0,
    pendingTasks: 1,
    progressPct: 0,
    modifiedAtUnixMs: 1700000002000,
    tasks: [
      {
        id: 'T1',
        completed: false,
        specs: ['S1'],
        risk: 'none',
        highRisk: false,
        description: 'Add process allowlist',
      },
    ],
  },
  {
    slug: 'theme-tokens',
    title: 'Theme Tokens',
    objective: 'Unify 4-tier radii.',
    tier: 'public',
    relativePath: 'odd/tasks/theme-tokens.md',
    status: 'completed',
    specsCount: 1,
    totalTasks: 2,
    completedTasks: 2,
    pendingTasks: 0,
    progressPct: 100,
    modifiedAtUnixMs: 1700000001000,
    tasks: [
      {
        id: 'T1',
        completed: true,
        specs: ['S1'],
        risk: 'none',
        highRisk: false,
        description: 'Define CSS custom properties',
      },
      {
        id: 'T2',
        completed: true,
        specs: ['S1'],
        risk: 'none',
        highRisk: false,
        description: 'Verify strict design lint',
      },
    ],
  },
];

function makeSnapshot(specs: OddSpecItemDto[] = SAMPLE_SPECS): OddSpecsSnapshotDto {
  const openSpecs = specs.filter((s) => s.status !== 'completed');
  const inProgress = specs.filter((s) => s.status === 'in-progress');
  const completed = specs.filter((s) => s.status === 'completed');
  const totalTasks = specs.reduce((acc, s) => acc + s.totalTasks, 0);
  const totalCompletedTasks = specs.reduce((acc, s) => acc + s.completedTasks, 0);
  const totalPendingTasks = specs.reduce((acc, s) => acc + s.pendingTasks, 0);

  return {
    workspacePath: 'C:/repo/kite',
    scannedAtMs: 1700000005000,
    totalOddCount: specs.length,
    openCount: openSpecs.length,
    inProgressCount: inProgress.length,
    completedCount: completed.length,
    totalTasks,
    totalCompletedTasks,
    totalPendingTasks,
    specs,
  };
}

function mockTrackerHook(
  overrides: Partial<ReturnType<typeof useOddTrackerData>> = {}
) {
  const refresh = overrides.refresh ?? vi.fn().mockResolvedValue(undefined);
  vi.mocked(useOddTrackerData).mockReturnValue({
    snapshot: makeSnapshot(),
    loading: false,
    error: null,
    refresh,
    ...overrides,
  });
  return { refresh };
}

describe('OddTrackerPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetAppLocaleForTests('es');
    resetRegionModsState();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
  });

  afterEach(() => {
    resetAppLocaleForTests();
    vi.useRealTimers();
  });

  it('exports named and default references and hides completed ODDs by default', () => {
    expect(DefaultOddTrackerPanel).toBe(OddTrackerPanel);
    mockTrackerHook();

    const { container } = render(<OddTrackerPanel workspaceId="ws-1" />);
    expect(container.querySelector('select')).toBeNull();

    const summary = screen.getByTestId('odd-tracker-summary');
    expect(summary).toHaveTextContent('ODDs abiertos');
    expect(summary).toHaveTextContent('2');
    expect(summary).toHaveTextContent('T pendientes');
    expect(summary).toHaveTextContent('3');
    expect(summary).toHaveTextContent('3/6 T');
    expect(summary).toHaveTextContent('50%');

    expect(screen.getByTestId('odd-card-voice-pipeline')).toBeInTheDocument();
    expect(screen.getByTestId('odd-card-sandbox-guard')).toBeInTheDocument();
    expect(screen.queryByTestId('odd-card-theme-tokens')).not.toBeInTheDocument();

    const strip = screen.getByTestId('odd-card-strip-voice-pipeline');
    expect(within(strip).getByTitle('T1 — Completada')).toBeInTheDocument();
    expect(within(strip).getByTitle('T2 — Pendiente')).toBeInTheDocument();
    expect(within(strip).getByTitle('T3 — Pendiente')).toBeInTheDocument();
  });

  it('switches between Abiertos, Completados, and Todos and filters by search query', () => {
    mockTrackerHook();
    render(<OddTrackerPanel />);

    const openTab = screen.getByRole('tab', { name: /Abiertos/i });
    const tabPanel = screen.getByRole('tabpanel');
    expect(openTab).toHaveAttribute('aria-controls', tabPanel.id);
    expect(tabPanel).toHaveAttribute('aria-labelledby', openTab.id);

    fireEvent.click(screen.getByRole('tab', { name: /Completados/i }));
    expect(screen.getByTestId('odd-card-theme-tokens')).toBeInTheDocument();
    expect(screen.queryByTestId('odd-card-voice-pipeline')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Todos/i }));
    expect(screen.getByTestId('odd-card-voice-pipeline')).toBeInTheDocument();
    expect(screen.getByTestId('odd-card-theme-tokens')).toBeInTheDocument();

    const search = screen.getByRole('searchbox', { name: 'Buscar ODDs o tareas' });
    fireEvent.change(search, { target: { value: 'ElevenLabs' } });
    expect(screen.getByTestId('odd-card-voice-pipeline')).toBeInTheDocument();
    expect(screen.queryByTestId('odd-card-sandbox-guard')).not.toBeInTheDocument();

    fireEvent.keyDown(search, { key: 'Escape' });
    expect(search).toHaveValue('');
    expect(screen.getByTestId('odd-card-sandbox-guard')).toBeInTheDocument();
  });

  it('expands read-only task breakdown (zero checkboxes), opens md, and dispatches Continuar prompt', () => {
    mockTrackerHook();
    const onOpenFile = vi.fn();
    const eventListener = vi.fn();
    window.addEventListener('kite:insert-prompt', eventListener);

    try {
      const { container } = render(<OddTrackerPanel onOpenFile={onOpenFile} />);

      // First open card is expanded by default when openCount <= 3
      const voiceCard = screen.getByTestId('odd-card-voice-pipeline');
      expect(within(voiceCard).getByText('Wire VAD turn boundary')).toBeInTheDocument();
      expect(within(voiceCard).getByText('Risk')).toBeInTheDocument();
      expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);

      fireEvent.click(within(voiceCard).getByRole('button', { name: /Abrir \.md/i }));
      expect(onOpenFile).toHaveBeenCalledWith('odd/tasks/voice-pipeline.md');

      const continueButtons = within(voiceCard).getAllByRole('button', { name: /Continuar/i });
      expect(continueButtons).toHaveLength(2);
      fireEvent.click(continueButtons[0]);

      expect(eventListener).toHaveBeenCalledTimes(1);
      const evt = eventListener.mock.calls[0][0] as CustomEvent<{
        text: string;
        taskId: string;
        handled?: boolean;
      }>;
      expect(evt.detail.taskId).toBe('T2');
      expect(evt.detail.text).toContain('odd/tasks/voice-pipeline.md');
      // No active composer handled the event -> copied to clipboard & shows Copiado
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(evt.detail.text);
      expect(within(voiceCard).getByText('Copiado')).toBeInTheDocument();
      const copiedBtn = within(voiceCard).getByRole('button', {
        name: 'Prompt copiado al portapapeles (sin chat activo)',
      });
      expect(copiedBtn).toHaveAttribute('title', 'Prompt copiado al portapapeles (sin chat activo)');

      // When a composer sets detail.handled = true -> shows Insertado
      const activeComposerListener = (ev: Event) => {
        const detail = (ev as CustomEvent<{ handled?: boolean }>).detail;
        if (detail) detail.handled = true;
      };
      window.addEventListener('kite:insert-prompt', activeComposerListener);
      try {
        fireEvent.click(copiedBtn);
        expect(within(voiceCard).getByText('Insertado')).toBeInTheDocument();
      } finally {
        window.removeEventListener('kite:insert-prompt', activeComposerListener);
      }
    } finally {
      window.removeEventListener('kite:insert-prompt', eventListener);
    }
  });

  it('renders error banner with retry and celebratory state when all ODDs are completed', () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    mockTrackerHook({ error: 'Workspace unreadable', refresh });

    render(<OddTrackerPanel />);
    const alert = screen.getByTestId('odd-tracker-error');
    expect(alert).toHaveTextContent('Workspace unreadable');
    fireEvent.click(within(alert).getByRole('button', { name: 'Reintentar' }));
    expect(refresh).toHaveBeenCalledTimes(1);

    mockTrackerHook({
      snapshot: makeSnapshot([SAMPLE_SPECS[2]]),
      error: null,
    });
    render(<OddTrackerPanel />);
    const celebration = screen.getByTestId('odd-tracker-all-done');
    expect(celebration).toHaveTextContent('Todos los ODDs al día');
    fireEvent.click(within(celebration).getByRole('button', { name: 'Ver completados' }));
    expect(screen.getByTestId('odd-card-theme-tokens')).toBeInTheDocument();
  });

  it('uses flush nested PanelShell without sticky header bar and preserves shell across Completados -> Abiertos empty state', () => {
    mockTrackerHook({
      snapshot: makeSnapshot([SAMPLE_SPECS[2]]),
      error: null,
    });
    const { container } = render(<OddTrackerPanel />);

    const shell = screen.getByTestId('odd-tracker-panel');
    expect(shell).toHaveClass('ui-panel-shell', 'ui-panel-shell--nested', 'odd-panel');
    expect(container.querySelector('.ui-panel-header--sticky')).toBeNull();

    // Switch to Completados and back to Abiertos (empty/all-done state)
    const openTab = screen.getByRole('tab', { name: /Abiertos/i });
    const tabPanel = screen.getByRole('tabpanel');
    expect(openTab).toHaveAttribute('aria-controls', tabPanel.id);
    expect(tabPanel).toHaveAttribute('aria-labelledby', openTab.id);

    fireEvent.click(screen.getByRole('tab', { name: /Completados/i }));
    expect(screen.getByTestId('odd-card-theme-tokens')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Abiertos/i }));
    expect(screen.getByTestId('odd-tracker-all-done')).toBeInTheDocument();
    expect(screen.getByTestId('odd-tracker-panel')).toHaveClass('ui-panel-shell', 'odd-panel');
  });

  it('exposes Archivados tab when superseded or parked specs exist and renders module/lifecycle pills', () => {
    const supersededSpec: OddSpecItemDto = {
      ...SAMPLE_SPECS[0],
      slug: 'legacy-audio',
      title: 'Legacy Audio',
      lifecycleStatus: 'superseded',
      module: 'voice-core',
      supersededBy: ['voice-pipeline'],
    };
    const parkedSpec: OddSpecItemDto = {
      ...SAMPLE_SPECS[1],
      slug: 'paused-experiment',
      title: 'Paused Experiment',
      lifecycleStatus: 'parked',
      module: 'sandbox-lab',
    };
    const activeWithModule: OddSpecItemDto = {
      ...SAMPLE_SPECS[0],
      lifecycleStatus: 'active',
      module: 'voice-core',
    };

    mockTrackerHook({
      snapshot: {
        ...makeSnapshot([activeWithModule, supersededSpec, parkedSpec]),
        openCount: 1,
        supersededCount: 1,
        parkedCount: 1,
      },
    });

    render(<OddTrackerPanel />);

    expect(screen.getByTestId('odd-card-voice-pipeline')).toHaveTextContent('voice-core');
    expect(screen.queryByTestId('odd-card-legacy-audio')).not.toBeInTheDocument();

    const archivedTab = screen.getByRole('tab', { name: /Archivados/i });
    expect(archivedTab).toHaveTextContent('2');
    fireEvent.click(archivedTab);

    const legacyCard = screen.getByTestId('odd-card-legacy-audio');
    expect(legacyCard).toHaveTextContent('Reemplazado');
    expect(legacyCard).toHaveTextContent('voice-core');
    expect(legacyCard).toHaveTextContent('voice-pipeline');

    const parkedCard = screen.getByTestId('odd-card-paused-experiment');
    expect(parkedCard).toHaveTextContent('Pausado');
    expect(parkedCard).toHaveTextContent('sandbox-lab');
  });

  it('switches live between en and es locales', () => {
    mockTrackerHook();
    act(() => {
      resetAppLocaleForTests('en');
    });

    render(<OddTrackerPanel workspaceId="ws-1" />);

    const summary = screen.getByTestId('odd-tracker-summary');
    expect(summary).toHaveTextContent('Open ODDs');
    expect(summary).toHaveTextContent('Pending T');
    expect(screen.getByRole('tab', { name: /Open/i })).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(summary).toHaveTextContent('ODDs abiertos');
    expect(summary).toHaveTextContent('T pendientes');
    expect(screen.getByRole('tab', { name: /Abiertos/i })).toBeInTheDocument();
  });
});

describe('OddTrackerRegionWidget', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetAppLocaleForTests('es');
    resetRegionModsState();
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('renders status-bar pill and invokes onOpenFullPanel on click', () => {
    mockTrackerHook();
    const onOpenFullPanel = vi.fn();

    render(
      <OddTrackerRegionWidget
        region="status-bar"
        workspaceId="ws-1"
        onOpenFullPanel={onOpenFullPanel}
      />
    );

    const pill = screen.getByTestId('odd-tracker-statusbar-pill');
    expect(pill).toHaveTextContent('ODDs: 2 abiertos · 3 T');
    fireEvent.click(pill);
    expect(onOpenFullPanel).toHaveBeenCalledTimes(1);
  });

  it('renders sidebar widget with open ODD rows and Todo completo pill when openCount is 0', () => {
    mockTrackerHook();
    const onOpenFullPanel = vi.fn();
    const onOpenFile = vi.fn();

    const { rerender } = render(
      <OddTrackerRegionWidget
        region="sidebar"
        workspaceId="ws-1"
        onOpenFullPanel={onOpenFullPanel}
        onOpenFile={onOpenFile}
      />
    );

    const sidebar = screen.getByTestId('odd-tracker-sidebar-widget');
    expect(sidebar).toHaveTextContent('ODD Tracker');
    expect(sidebar).toHaveTextContent('2 abiertos');
    expect(sidebar).toHaveTextContent('Voice Pipeline');
    expect(sidebar).toHaveTextContent('1/3 T');
    expect(sidebar).toHaveTextContent('Sandbox Guard');
    expect(sidebar).not.toHaveTextContent('Theme Tokens');

    fireEvent.click(screen.getByTitle('Abrir ODD Tracker'));
    expect(onOpenFullPanel).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText('Voice Pipeline'));
    expect(onOpenFile).toHaveBeenCalledWith('odd/tasks/voice-pipeline.md');

    mockTrackerHook({ snapshot: makeSnapshot([SAMPLE_SPECS[2]]) });
    rerender(
      <OddTrackerRegionWidget
        region="sidebar"
        workspaceId="ws-1"
        onOpenFullPanel={onOpenFullPanel}
      />
    );
    expect(screen.getByTestId('odd-tracker-sidebar-widget')).toHaveTextContent('Todo completo');
  });

  it('reads includeInternal config toggle reactively in OddTrackerPanel and OddTrackerRegionWidget', () => {
    mockTrackerHook();

    render(
      <>
        <OddTrackerPanel workspaceId="ws-cfg" />
        <OddTrackerRegionWidget
          region="sidebar"
          workspaceId="ws-cfg"
          onOpenFullPanel={vi.fn()}
        />
      </>
    );

    expect(useOddTrackerData).toHaveBeenCalledWith('ws-cfg', false);

    act(() => {
      setModConfigValue('odd-tracker', 'includeInternal', true, 'ws-cfg');
    });

    expect(useOddTrackerData).toHaveBeenLastCalledWith('ws-cfg', true);
  });

  it('dispatches prompt.insert with explicitUserGesture from compact hover Continuar button and refreshes on ODD_TRACKER_REFRESH_EVENT', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    mockTrackerHook({ refresh });
    const onOpenFile = vi.fn();
    const promptDetails: Array<{ text?: string }> = [];
    const intentDetails: Array<{ type: string; explicitUserGesture: boolean }> = [];
    const onPrompt = (ev: Event) => promptDetails.push((ev as CustomEvent).detail ?? {});
    window.addEventListener(MOD_INSERT_PROMPT_EVENT, onPrompt);
    const unsubIntents = subscribeModIntents((detail) => {
      intentDetails.push({
        type: detail.intent.type,
        explicitUserGesture: detail.explicitUserGesture,
      });
    });

    try {
      const { unmount } = render(
        <OddTrackerRegionWidget
          region="sidebar"
          workspaceId="ws-1"
          onOpenFullPanel={vi.fn()}
          onOpenFile={onOpenFile}
        />
      );

      const continueBtn = screen.getByTestId('odd-widget-continue-voice-pipeline');
      fireEvent.click(continueBtn);

      // Clicking Continuar must NOT trigger file open
      expect(onOpenFile).not.toHaveBeenCalled();
      expect(promptDetails).toHaveLength(1);
      expect(promptDetails[0].text).toContain('odd/tasks/voice-pipeline.md');
      expect(promptDetails[0].text).toContain('T2');
      expect(intentDetails).toEqual([{ type: 'prompt.insert', explicitUserGesture: true }]);
      unmount();

      // Verify real useOddTrackerData refreshes on ODD_TRACKER_REFRESH_EVENT with includeInternal config
      const actualOddData = await vi.importActual<typeof import('../../../lib/panels/oddTrackerData')>(
        '../../../lib/panels/oddTrackerData'
      );
      vi.mocked(useOddTrackerData).mockImplementation(actualOddData.useOddTrackerData);
      const scanSpy = vi.spyOn(oddTrackerIpc, 'scanOddSpecs').mockResolvedValue(makeSnapshot());

      setModConfigValue('odd-tracker', 'includeInternal', true, 'ws-live');
      render(
        <OddTrackerRegionWidget
          region="sidebar"
          workspaceId="ws-live"
          onOpenFullPanel={vi.fn()}
        />
      );

      await waitFor(() => {
        expect(scanSpy).toHaveBeenCalledWith('ws-live', true);
      });
      const beforeCount = scanSpy.mock.calls.length;

      act(() => {
        window.dispatchEvent(new CustomEvent(ODD_TRACKER_REFRESH_EVENT));
      });

      await waitFor(() => {
        expect(scanSpy.mock.calls.length).toBeGreaterThan(beforeCount);
      });
      scanSpy.mockRestore();
    } finally {
      window.removeEventListener(MOD_INSERT_PROMPT_EVENT, onPrompt);
      unsubIntents();
    }
  });
});
