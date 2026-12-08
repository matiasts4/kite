import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import * as modCatalogIpc from '../../../lib/ipc/modCatalog';
import {
  batchPublishModHostSlices,
  resetModHostStoreForTests,
} from '../../../lib/mods/modHostContext';
import {
  MOD_INSERT_PROMPT_EVENT,
  MOD_OPEN_FILE_EVENT,
} from '../../../lib/mods/modIntentDispatcher';
import type { ModRuntimeDataContext } from '../DeclarativeModRenderer';
import { FocusTimerMod } from './FocusTimerMod';
import {
  FOCUS_TIMER_STORAGE_KEY,
  rehydrateFocusTimerStoreForTests,
  resetFocusTimerStoreForTests,
} from './focusTimerModStore';
import {
  SCRATCHPAD_STORAGE_KEY,
  ScratchpadMod,
  resetScratchpadStoreForTests,
} from './ScratchpadMod';

const MOCK_DATA: ModRuntimeDataContext = {
  workspaceName: 'kite',
  workspaceChangedCount: 2,
  agentsTotalCount: 3,
  agentsRunningCount: 1,
  agentsNeedsYouCount: 0,
  threadsTotalCount: 2,
  threadsActiveTitle: 'Feature branch',
  quotasSummaryPct: 40,
  quotasStatusTone: 'ok',
  quotasActiveLabel: 'Normal',
  tasksPendingCount: 1,
  tasksInProgressCount: 1,
  tasksCompletedCount: 3,
  sessionElapsedLabel: '10m',
  skillsTotalCount: 5,
};

describe('FocusTimerMod', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    resetAppLocaleForTests();
    resetModHostStoreForTests();
    resetFocusTimerStoreForTests();
  });

  afterEach(() => {
    cleanup();
    act(() => {
      resetAppLocaleForTests();
      resetFocusTimerStoreForTests();
      resetModHostStoreForTests();
    });
    vi.useRealTimers();
  });

  it('renders right-dock Pomodoro view, ticks only while running, and resets cleanly', () => {
    render(
      <FocusTimerMod
        region="right-dock"
        data={MOCK_DATA}
        onAction={vi.fn()}
      />
    );

    expect(screen.getByTestId('mod-focus-timer')).toBeTruthy();
    expect(screen.getByTestId('focus-timer-readout').textContent).toBe('25:00');

    // Idle state must not tick
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByTestId('focus-timer-readout').textContent).toBe('25:00');

    // Start countdown
    fireEvent.click(screen.getByTestId('focus-timer-toggle-btn'));
    expect(screen.getByText('Pause')).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByTestId('focus-timer-readout').textContent).toBe('24:57');

    // Pause stops ticking
    fireEvent.click(screen.getByTestId('focus-timer-toggle-btn'));
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(screen.getByTestId('focus-timer-readout').textContent).toBe('24:57');

    // Reset restores 25:00 and persists state
    fireEvent.click(screen.getByTestId('focus-timer-reset-btn'));
    expect(screen.getByTestId('focus-timer-readout').textContent).toBe('25:00');
    expect(localStorage.getItem(FOCUS_TIMER_STORAGE_KEY)).toContain('"remainingSeconds":1500');
  });

  it('supports Pomodoro presets, minute steppers, and 4-cycle phase progression', () => {
    render(
      <FocusTimerMod
        region="right-dock"
        data={MOCK_DATA}
        onAction={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '50/10' }));
    expect(screen.getByTestId('focus-timer-readout').textContent).toBe('50:00');

    fireEvent.click(screen.getByRole('button', { name: 'Increase Focus minutes' }));
    expect(screen.getByTestId('focus-timer-readout').textContent).toBe('55:00');

    // Reset back to 25/5 for 4-cycle progression check
    fireEvent.click(screen.getByRole('button', { name: '25/5' }));
    const nextPhaseBtn = screen.getByTestId('focus-timer-next-phase-btn');

    // Cycle 1: work -> shortBreak -> work
    fireEvent.click(nextPhaseBtn);
    expect(screen.getByTestId('focus-timer-readout').textContent).toBe('05:00');
    fireEvent.click(nextPhaseBtn);
    expect(screen.getByTestId('focus-timer-readout').textContent).toBe('25:00');

    // Cycle 2 & 3
    fireEvent.click(nextPhaseBtn);
    fireEvent.click(nextPhaseBtn);
    fireEvent.click(nextPhaseBtn);
    fireEvent.click(nextPhaseBtn);

    // Cycle 4: work -> longBreak
    fireEvent.click(nextPhaseBtn);
    expect(screen.getByTestId('focus-timer-readout').textContent).toBe('15:00');
    expect(screen.getByText('Long break')).toBeTruthy();
  });

  it('supports Stopwatch mode with lap delta splits and reset', () => {
    render(
      <FocusTimerMod
        region="right-dock"
        data={MOCK_DATA}
        onAction={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Stopwatch' }));
    expect(screen.getByTestId('focus-timer-readout').textContent).toBe('00:00');

    fireEvent.click(screen.getByTestId('focus-timer-toggle-btn'));
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByTestId('focus-timer-readout').textContent).toBe('00:03');

    fireEvent.click(screen.getByTestId('focus-timer-lap-btn'));
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    fireEvent.click(screen.getByTestId('focus-timer-lap-btn'));

    const lapsList = screen.getByTestId('focus-timer-laps-list');
    expect(lapsList.textContent).toContain('#2');
    expect(lapsList.textContent).toContain('+00:02');
    expect(lapsList.textContent).toContain('00:05');
    expect(lapsList.textContent).toContain('#1');
    expect(lapsList.textContent).toContain('+00:03');

    fireEvent.click(screen.getByTestId('focus-timer-reset-btn'));
    expect(screen.getByTestId('focus-timer-readout').textContent).toBe('00:00');
    expect(screen.queryByTestId('focus-timer-laps-list')).toBeNull();
  });

  it('renders status-bar and sidebar projections with onOpenInDock and quick toggle', () => {
    const onOpenInDock = vi.fn();

    const { rerender } = render(
      <FocusTimerMod
        region="status-bar"
        data={MOCK_DATA}
        onAction={vi.fn()}
        onOpenInDock={onOpenInDock}
      />
    );

    const statusChip = screen.getByTestId('mod-focus-timer-statusbar');
    expect(statusChip.textContent).toContain('Focus');
    expect(statusChip.textContent).toContain('25:00');
    fireEvent.click(statusChip);
    expect(onOpenInDock).toHaveBeenCalledTimes(1);

    rerender(
      <FocusTimerMod
        region="sidebar"
        data={MOCK_DATA}
        onAction={vi.fn()}
        onOpenInDock={onOpenInDock}
      />
    );

    const sidebarCard = screen.getByTestId('mod-focus-timer-sidebar');
    expect(sidebarCard.textContent).toContain('Focus Timer');
    expect(sidebarCard.textContent).toContain('25:00');

    fireEvent.click(screen.getByRole('button', { name: 'Start timer' }));
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(sidebarCard.textContent).toContain('24:58');
    expect(onOpenInDock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Focus Timer/i }));
    expect(onOpenInDock).toHaveBeenCalledTimes(2);
  });

  it('persists anchor timestamps only on state transitions (never every 1s tick) and keeps running across unmounts and rehydration', () => {
    const setItemSpy = vi.spyOn(window.localStorage, 'setItem');

    const first = render(
      <FocusTimerMod region="right-dock" data={MOCK_DATA} onAction={vi.fn()} />
    );
    setItemSpy.mockClear();

    // Start Pomodoro -> single transition write with endsAtMs anchor
    fireEvent.click(screen.getByTestId('focus-timer-toggle-btn'));
    expect(setItemSpy).toHaveBeenCalledTimes(1);
    const persistedAfterStart = JSON.parse(
      localStorage.getItem(FOCUS_TIMER_STORAGE_KEY) ?? '{}'
    ) as { isRunning?: boolean; endsAtMs?: number | null };
    expect(persistedAfterStart.isRunning).toBe(true);
    expect(typeof persistedAfterStart.endsAtMs).toBe('number');

    // Ticking 5 seconds must NOT write to localStorage
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByTestId('focus-timer-readout').textContent).toBe('24:55');
    expect(setItemSpy).toHaveBeenCalledTimes(1);

    // Unmount, advance 5 seconds, and simulate cold rehydration from localStorage
    first.unmount();
    act(() => {
      vi.advanceTimersByTime(5000);
      rehydrateFocusTimerStoreForTests();
    });
    expect(setItemSpy).toHaveBeenCalledTimes(1);

    render(<FocusTimerMod region="right-dock" data={MOCK_DATA} onAction={vi.fn()} />);
    expect(screen.getByTestId('focus-timer-readout').textContent).toBe('24:50');
    expect(screen.getByText('Pause')).toBeTruthy();

    // Pausing writes once with updated remainingSeconds and cleared endsAtMs
    fireEvent.click(screen.getByTestId('focus-timer-toggle-btn'));
    expect(setItemSpy).toHaveBeenCalledTimes(2);
    const persistedAfterPause = JSON.parse(
      localStorage.getItem(FOCUS_TIMER_STORAGE_KEY) ?? '{}'
    ) as { isRunning?: boolean; endsAtMs?: number | null; remainingSeconds?: number };
    expect(persistedAfterPause.isRunning).toBe(false);
    expect(persistedAfterPause.endsAtMs).toBeNull();
    expect(persistedAfterPause.remainingSeconds).toBe(1490);

    setItemSpy.mockRestore();
  });

  it('uses startedAtMs anchor in Stopwatch mode without 1s localStorage writes and survives rehydration', () => {
    const setItemSpy = vi.spyOn(window.localStorage, 'setItem');

    const first = render(<FocusTimerMod region="right-dock" data={MOCK_DATA} onAction={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Stopwatch' }));
    setItemSpy.mockClear();

    fireEvent.click(screen.getByTestId('focus-timer-toggle-btn'));
    expect(setItemSpy).toHaveBeenCalledTimes(1);
    const persisted = JSON.parse(localStorage.getItem(FOCUS_TIMER_STORAGE_KEY) ?? '{}') as {
      isRunning?: boolean;
      startedAtMs?: number | null;
    };
    expect(persisted.isRunning).toBe(true);
    expect(typeof persisted.startedAtMs).toBe('number');

    act(() => {
      vi.advanceTimersByTime(6000);
    });
    expect(screen.getByTestId('focus-timer-readout').textContent).toBe('00:06');
    expect(setItemSpy).toHaveBeenCalledTimes(1);

    first.unmount();
    act(() => {
      vi.advanceTimersByTime(4000);
      rehydrateFocusTimerStoreForTests();
    });
    render(<FocusTimerMod region="right-dock" data={MOCK_DATA} onAction={vi.fn()} />);
    expect(screen.getByTestId('focus-timer-readout').textContent).toBe('00:10');
    expect(screen.getByText('Pause')).toBeTruthy();
    expect(setItemSpy).toHaveBeenCalledTimes(1);

    setItemSpy.mockRestore();
  });

  it('supports Sprint mode (3m/5m/10m/15m, +1m, daily streak, anchor endsAtMs) and phase-complete notification banner', () => {
    const setItemSpy = vi.spyOn(window.localStorage, 'setItem');
    render(<FocusTimerMod region="right-dock" data={MOCK_DATA} onAction={vi.fn()} />);

    fireEvent.click(screen.getByRole('tab', { name: 'Sprint' }));
    expect(screen.getByTestId('focus-timer-readout').textContent).toBe('05:00');
    expect(screen.getByTestId('focus-timer-sprint-streak').textContent).toContain('0');

    // Select 3m preset and start sprint -> single endsAtMs anchor write
    fireEvent.click(screen.getByRole('button', { name: '3m' }));
    expect(screen.getByTestId('focus-timer-readout').textContent).toBe('03:00');
    setItemSpy.mockClear();

    fireEvent.click(screen.getByTestId('focus-timer-toggle-btn'));
    expect(setItemSpy).toHaveBeenCalledTimes(1);

    // Advance 155s into danger zone (<30s) without writing every 1s
    act(() => {
      vi.advanceTimersByTime(155_000);
    });
    expect(screen.getByTestId('focus-timer-readout').textContent).toBe('00:25');
    expect(setItemSpy).toHaveBeenCalledTimes(1);

    // +1 min shifts endsAtMs and restores normal sprint phase
    fireEvent.click(screen.getByTestId('focus-timer-add-min-btn'));
    expect(screen.getByTestId('focus-timer-readout').textContent).toBe('01:25');
    expect(setItemSpy).toHaveBeenCalledTimes(2);

    // Complete sprint -> increments daily streak and displays notification banner
    fireEvent.click(screen.getByTestId('focus-timer-complete-sprint-btn'));
    expect(screen.getByTestId('focus-timer-sprint-streak').textContent).toContain('1');
    expect(screen.getByTestId('focus-timer-notification').textContent).toContain('Daily streak: 1');

    // Dismiss notification
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notice' }));
    expect(screen.queryByTestId('focus-timer-notification')).toBeNull();

    setItemSpy.mockRestore();
  });

  it('tags active FocusTimer session with live ModHostContext thread and open ODD spec label', () => {
    batchPublishModHostSlices({
      session: {
        workspaceId: 'ws-kite',
        workspaceName: 'kite',
        activeThreadId: 'thread-42',
        activeThreadTitle: 'Migración Mods v2',
        effectiveMode: 'chat',
        elapsedMinutes: 5,
        elapsedLabel: '5m',
        startedAtMs: 1000,
      },
      oddSpecs: [
        {
          id: 'layouts-and-mods-v2',
          slug: 'layouts-and-mods-v2',
          title: 'Layouts & Mods v2',
          relativePath: 'odd/tasks/layouts-and-mods-v2.md',
          totalTasks: 14,
          completedTasks: 8,
          pendingTasks: 6,
          progressPct: 57,
          activeTaskId: 'T11',
        },
      ],
    });

    render(<FocusTimerMod region="right-dock" data={MOCK_DATA} onAction={vi.fn()} />);

    const tag = screen.getByTestId('focus-timer-context-tag');
    expect(tag.textContent).toContain('Migración Mods v2');
    expect(tag.textContent).toContain('Layouts & Mods v2');
    expect(tag.textContent).toContain('T11');
  });

  it('switches FocusTimerMod UI labels live between en and es', () => {
    render(<FocusTimerMod region="right-dock" data={MOCK_DATA} onAction={vi.fn()} />);

    expect(screen.getByRole('tab', { name: 'Stopwatch' })).toBeTruthy();
    expect(screen.getByText('Start')).toBeTruthy();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('tab', { name: 'Cronómetro' })).toBeTruthy();
    expect(screen.getByText('Iniciar')).toBeTruthy();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByRole('tab', { name: 'Stopwatch' })).toBeTruthy();
  });
});

describe('ScratchpadMod', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    resetAppLocaleForTests();
    resetScratchpadStoreForTests();
  });

  afterEach(() => {
    cleanup();
    resetAppLocaleForTests();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('persists multi-note CRUD (up to 5), inline rename, delete, and live counters', () => {
    render(
      <ScratchpadMod
        region="right-dock"
        data={MOCK_DATA}
        onAction={vi.fn()}
      />
    );

    expect(screen.getByTestId('mod-scratchpad')).toBeTruthy();
    expect(screen.getByTestId('scratchpad-saved-pill').textContent).toContain('Saved');

    const textarea = screen.getByTestId('scratchpad-textarea') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Hola mundo\nSegunda línea' } });

    expect(screen.getByTestId('scratchpad-counters').textContent).toContain('4 words · 2 lines · 24 chars');
    expect(localStorage.getItem(SCRATCHPAD_STORAGE_KEY)).toContain('Hola mundo');

    // Rename active note
    fireEvent.click(screen.getByRole('button', { name: 'Rename Note 1' }));
    const renameInput = screen.getByLabelText('Rename note');
    fireEvent.change(renameInput, { target: { value: 'Plan QA' } });
    fireEvent.keyDown(renameInput, { key: 'Enter' });
    expect(screen.getByRole('tab', { name: 'Plan QA' })).toBeTruthy();

    // Create up to 5 notes
    const newBtn = screen.getByTestId('scratchpad-new-note-btn') as HTMLButtonElement;
    fireEvent.click(newBtn);
    fireEvent.click(newBtn);
    fireEvent.click(newBtn);
    fireEvent.click(newBtn);
    expect(newBtn.disabled).toBe(true);

    // Delete a note re-enables creation
    fireEvent.click(screen.getByRole('button', { name: 'Delete Note 5' }));
    expect(newBtn.disabled).toBe(false);
  });

  it('renders lightweight markdown preview and toolbar actions (copy, insert-prompt, clear)', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const insertListener = vi.fn();
    window.addEventListener('kite:insert-prompt', insertListener);

    render(
      <ScratchpadMod
        region="right-dock"
        data={MOCK_DATA}
        onAction={vi.fn()}
      />
    );

    const sample = '# Título\n## Sub\n- Elemento\n- [x] Hecho\n- [ ] Pendiente\nUsa `npm test`';
    fireEvent.change(screen.getByTestId('scratchpad-textarea'), {
      target: { value: sample },
    });

    // Switch to preview mode
    fireEvent.click(screen.getByRole('tab', { name: 'Preview' }));
    const preview = screen.getByTestId('scratchpad-preview');
    expect(preview.querySelector('h1')?.textContent).toBe('Título');
    expect(preview.querySelector('h2')?.textContent).toBe('Sub');
    expect(preview.querySelector('code')?.textContent).toBe('npm test');
    expect(preview.textContent).toContain('Elemento');
    expect(preview.textContent).toContain('Hecho');
    expect(preview.textContent).toContain('Pendiente');

    // Copy action
    await act(async () => {
      fireEvent.click(screen.getByTestId('scratchpad-copy-btn'));
    });
    expect(writeText).toHaveBeenCalledWith(sample);
    expect(screen.getByTestId('scratchpad-copy-btn').textContent).toContain('Copied');

    // Send to thread action
    fireEvent.click(screen.getByTestId('scratchpad-send-btn'));
    expect(insertListener).toHaveBeenCalledTimes(1);
    const eventDetail = (insertListener.mock.calls[0][0] as CustomEvent).detail;
    expect(eventDetail.text).toBe(sample);

    // Clear action
    fireEvent.click(screen.getByTestId('scratchpad-clear-btn'));
    expect(screen.getByTestId('scratchpad-preview').textContent).toContain('Nothing to preview.');

    window.removeEventListener('kite:insert-prompt', insertListener);
  });

  it('renders sidebar projection with active note title, snippet, and click-to-dock', () => {
    localStorage.setItem(
      SCRATCHPAD_STORAGE_KEY,
      JSON.stringify({
        activeNoteId: 'n1',
        notes: [
          {
            id: 'n1',
            title: 'Notas Sprint',
            content: 'Revisar anillo SVG y tokens de tema',
            updatedAt: 1,
          },
        ],
      })
    );
    const onOpenInDock = vi.fn();

    render(
      <ScratchpadMod
        region="sidebar"
        data={MOCK_DATA}
        onAction={vi.fn()}
        onOpenInDock={onOpenInDock}
      />
    );

    const card = screen.getByTestId('mod-scratchpad-sidebar');
    expect(card.textContent).toContain('Notas Sprint');
    expect(card.textContent).toContain('Revisar anillo SVG');
    fireEvent.click(card);
    expect(onOpenInDock).toHaveBeenCalledTimes(1);
  });

  it('live-syncs edits between right-dock and sidebar via shared external store without clobbering', () => {
    const { rerender } = render(
      <>
        <ScratchpadMod region="right-dock" data={MOCK_DATA} onAction={vi.fn()} />
        <ScratchpadMod region="sidebar" data={MOCK_DATA} onAction={vi.fn()} />
      </>
    );

    const textarea = screen.getByTestId('scratchpad-textarea');
    fireEvent.change(textarea, { target: { value: 'Sincronizado en vivo' } });

    const sidebarCard = screen.getByTestId('mod-scratchpad-sidebar');
    expect(sidebarCard.textContent).toContain('Sincronizado en vivo');

    // Creating a second note updates sidebar counter immediately
    fireEvent.click(screen.getByTestId('scratchpad-new-note-btn'));
    expect(sidebarCard.textContent).toContain('2/5');

    // Re-rendering sidebar does not clobber localStorage
    rerender(
      <>
        <ScratchpadMod region="right-dock" data={MOCK_DATA} onAction={vi.fn()} />
        <ScratchpadMod region="sidebar" data={MOCK_DATA} onAction={vi.fn()} />
      </>
    );
    expect(localStorage.getItem(SCRATCHPAD_STORAGE_KEY)).toContain('Sincronizado en vivo');
  });

  it('supports Workspace Pinboard file:line bookmarks, @file attach, Workspace/Global scope, interactive checkboxes, fenced code, .md export, and readModState/writeModState persistence', async () => {
    vi.useRealTimers();
    const readSpy = vi.spyOn(modCatalogIpc, 'readModState').mockImplementation(async (_modId, wsId) => {
      if (wsId === 'ws-alpha') {
        return {
          modId: 'scratchpad',
          workspaceId: 'ws-alpha',
          values: {
            activeNoteId: 'ws-note-1',
            notes: [
              {
                id: 'ws-note-1',
                title: 'Notas Alpha',
                content: '- [ ] Revisar router\n```ts\nconst ok = true;\n```',
                updatedAt: 100,
              },
            ],
            bookmarks: [
              { id: 'bm-1', path: 'src/App.tsx', line: 42, createdAt: 100 },
            ],
          },
          updatedAtMs: 100,
        };
      }
      return {
        modId: 'scratchpad',
        workspaceId: wsId ?? null,
        values: {},
        updatedAtMs: 0,
      };
    });
    const writeSpy = vi.spyOn(modCatalogIpc, 'writeModState').mockResolvedValue({
      modId: 'scratchpad',
      workspaceId: 'ws-alpha',
      values: {},
      updatedAtMs: 200,
    });

    const promptEvents: Array<{ text?: string }> = [];
    const fileEvents: Array<{ path?: string; line?: number }> = [];
    const onPrompt = (ev: Event) => promptEvents.push((ev as CustomEvent).detail ?? {});
    const onFile = (ev: Event) => fileEvents.push((ev as CustomEvent).detail ?? {});
    window.addEventListener(MOD_INSERT_PROMPT_EVENT, onPrompt);
    window.addEventListener(MOD_OPEN_FILE_EVENT, onFile);

    const createUrlSpy = vi.fn().mockReturnValue('blob:mock-md');
    const revokeUrlSpy = vi.fn();
    const anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createUrlSpy });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeUrlSpy });

    try {
      render(
        <ScratchpadMod
          region="right-dock"
          data={MOCK_DATA}
          onAction={vi.fn()}
          workspaceId="ws-alpha"
        />
      );

      await waitFor(() => {
        expect(readSpy).toHaveBeenCalledWith('scratchpad', 'ws-alpha');
        expect(screen.getByTestId('pinboard-bookmark-bm-1')).toBeTruthy();
      });

      // Add a new file:line bookmark
      fireEvent.change(screen.getByTestId('pinboard-bookmark-input'), {
        target: { value: 'src/lib/mods/modRuntime.ts:120' },
      });
      fireEvent.click(screen.getByTestId('pinboard-add-bookmark-btn'));
      expect(screen.getByText('src/lib/mods/modRuntime.ts:120')).toBeTruthy();
      expect(writeSpy).toHaveBeenCalled();

      // 1-click file open on bookmark
      fireEvent.click(screen.getByTestId('pinboard-open-bm-1'));
      expect(fileEvents).toEqual([expect.objectContaining({ path: 'src/App.tsx', line: 42 })]);

      // 1-click @file attach
      fireEvent.click(screen.getByTestId('pinboard-attach-bm-1'));
      expect(promptEvents).toEqual([expect.objectContaining({ text: '@src/App.tsx:42 ' })]);

      // Interactive preview checkboxes + fenced code blocks
      fireEvent.click(screen.getByRole('tab', { name: 'Preview' }));
      const preview = screen.getByTestId('scratchpad-preview');
      expect(preview.querySelector('pre code')?.textContent).toContain('const ok = true;');
      const checkboxBtn = screen.getByTestId('sp-preview-checkbox-0');
      expect(checkboxBtn.getAttribute('aria-checked')).toBe('false');
      fireEvent.click(checkboxBtn);
      expect(screen.getByTestId('sp-preview-checkbox-0').getAttribute('aria-checked')).toBe('true');

      // Export as .md
      fireEvent.click(screen.getByTestId('scratchpad-export-md-btn'));
      expect(createUrlSpy).toHaveBeenCalledTimes(1);
      expect(anchorClickSpy).toHaveBeenCalledTimes(1);
      expect(revokeUrlSpy).toHaveBeenCalledWith('blob:mock-md');

      // Switch to Global tab without leaking workspace bookmarks
      await act(async () => {
        fireEvent.click(screen.getByRole('tab', { name: 'Global' }));
      });
      expect(screen.queryByTestId('pinboard-bookmark-bm-1')).toBeNull();
    } finally {
      anchorClickSpy.mockRestore();
      window.removeEventListener(MOD_INSERT_PROMPT_EVENT, onPrompt);
      window.removeEventListener(MOD_OPEN_FILE_EVENT, onFile);
    }
  });

  it('supports 1-line inline quick capture in sidebar without triggering onOpenInDock', () => {
    const onOpenInDock = vi.fn();
    render(
      <ScratchpadMod
        region="sidebar"
        data={MOCK_DATA}
        onAction={vi.fn()}
        onOpenInDock={onOpenInDock}
      />
    );

    const quickInput = screen.getByTestId('scratchpad-sidebar-quick-input') as HTMLInputElement;
    fireEvent.click(quickInput);
    fireEvent.change(quickInput, { target: { value: 'Revisar cuota antes de release' } });
    fireEvent.submit(quickInput.closest('form')!);

    expect(onOpenInDock).not.toHaveBeenCalled();
    expect(quickInput.value).toBe('');
    expect(screen.getByTestId('mod-scratchpad-sidebar').textContent).toContain(
      'Revisar cuota antes de release'
    );
  });

  it('switches ScratchpadMod UI labels live between en and es', () => {
    render(<ScratchpadMod region="right-dock" data={MOCK_DATA} onAction={vi.fn()} />);

    expect(screen.getByText('Workspace Pinboard')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Write' })).toBeTruthy();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByText('Tablero del Workspace')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Escribir' })).toBeTruthy();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByText('Workspace Pinboard')).toBeTruthy();
  });
});
