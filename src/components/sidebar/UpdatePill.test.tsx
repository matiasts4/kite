import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAppLocaleForTests, setAppLocale } from '../../lib/i18n';
import { UpdateCircularButton, UpdateDetailCard, UpdatePill } from './UpdatePill';
import * as updaterHook from '../../hooks/useAppUpdater';

const { mockInvoke, mockListen } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
  mockListen: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: mockInvoke,
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: mockListen,
}));

vi.mock('../../hooks/useAppUpdater', () => ({
  useAppUpdater: vi.fn(),
  checkSilently: vi.fn(),
}));

describe('Update Components - Desktop Update Experience', () => {
  const mockUpdateAndRestart = vi.fn();
  const mockRestart = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    resetAppLocaleForTests('en');
  });

  afterEach(() => {
    cleanup();
    resetAppLocaleForTests();
  });

  it('renders nothing when status is idle or uptodate', () => {
    vi.mocked(updaterHook.useAppUpdater).mockReturnValue({
      state: { status: 'idle' },
      currentVersion: '0.1.0',
      isAvailable: false,
      isDownloading: false,
      isReady: false,
      check: vi.fn(),
      install: vi.fn(),
      restart: mockRestart,
      updateAndRestart: mockUpdateAndRestart,
      clearError: vi.fn(),
    });

    const { container } = render(
      <>
        <UpdateCircularButton />
        <UpdateDetailCard isOpen={true} onClose={vi.fn()} />
      </>
    );

    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId('update-circular-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('update-detail-card')).not.toBeInTheDocument();
  });

  it('renders circular button and detail card with version and notes when update is available', async () => {
    const user = userEvent.setup();
    const onToggleDetails = vi.fn();

    vi.mocked(updaterHook.useAppUpdater).mockReturnValue({
      state: {
        status: 'available',
        version: '0.1.2',
        notes: 'Fixes terminal render and memory usage.',
      },
      currentVersion: '0.1.0',
      isAvailable: true,
      isDownloading: false,
      isReady: false,
      check: vi.fn(),
      install: vi.fn(),
      restart: mockRestart,
      updateAndRestart: mockUpdateAndRestart,
      clearError: vi.fn(),
    });

    render(
      <>
        <UpdateCircularButton onToggleDetails={onToggleDetails} isDetailsOpen={false} />
        <UpdateDetailCard isOpen={true} onClose={vi.fn()} />
      </>
    );

    // Circular Button
    const circularBtn = screen.getByTestId('update-circular-button');
    expect(circularBtn).toBeInTheDocument();
    expect(circularBtn).toHaveAttribute('title', expect.stringContaining('v0.1.2'));

    // Clicking circular button invokes toggle
    await user.click(circularBtn);
    expect(onToggleDetails).toHaveBeenCalledTimes(1);

    // Detail Card
    expect(screen.getByTestId('update-detail-card')).toBeInTheDocument();
    expect(screen.getByText('New version')).toBeInTheDocument();
    expect(screen.getByText('v0.1.2')).toBeInTheDocument();
    expect(screen.getByText('Fixes terminal render and memory usage.')).toBeInTheDocument();

    const actionBtn = screen.getByRole('button', { name: /Update and restart/i });
    expect(actionBtn).toBeInTheDocument();

    await user.click(actionBtn);
    expect(mockUpdateAndRestart).toHaveBeenCalledTimes(1);
  });

  it('displays percentage progress when downloading', () => {
    vi.mocked(updaterHook.useAppUpdater).mockReturnValue({
      state: { status: 'downloading', percent: 64 },
      currentVersion: '0.1.0',
      isAvailable: false,
      isDownloading: true,
      isReady: false,
      check: vi.fn(),
      install: vi.fn(),
      restart: mockRestart,
      updateAndRestart: mockUpdateAndRestart,
      clearError: vi.fn(),
    });

    render(
      <>
        <UpdateCircularButton />
        <UpdateDetailCard isOpen={true} onClose={vi.fn()} />
      </>
    );

    // Both button and card show percentage
    expect(screen.getByText('64')).toBeInTheDocument();
    expect(screen.getByText(/64% downloaded/i)).toBeInTheDocument();
  });

  it('renders ready state with green restart button and triggers restart on click', async () => {
    const user = userEvent.setup();

    vi.mocked(updaterHook.useAppUpdater).mockReturnValue({
      state: { status: 'ready', version: '0.1.2' },
      currentVersion: '0.1.0',
      isAvailable: false,
      isDownloading: false,
      isReady: true,
      check: vi.fn(),
      install: vi.fn(),
      restart: mockRestart,
      updateAndRestart: mockUpdateAndRestart,
      clearError: vi.fn(),
    });

    render(
      <>
        <UpdateCircularButton isDetailsOpen={false} />
        <UpdateDetailCard isOpen={true} onClose={vi.fn()} />
      </>
    );

    const circularBtn = screen.getByTestId('update-circular-button');
    expect(circularBtn).toHaveClass('update-circular-btn--ready');

    // Clicking circular button in ready state restarts the app
    await user.click(circularBtn);
    expect(mockRestart).toHaveBeenCalledTimes(1);

    // Clicking restart button inside card also calls restart
    const restartBtn = screen.getByRole('button', { name: /Restart to update/i });
    await user.click(restartBtn);
    expect(mockRestart).toHaveBeenCalledTimes(2);
  });

  it('allows dismissing the detail card via close button', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    vi.mocked(updaterHook.useAppUpdater).mockReturnValue({
      state: { status: 'available', version: '0.1.2' },
      currentVersion: '0.1.0',
      isAvailable: true,
      isDownloading: false,
      isReady: false,
      check: vi.fn(),
      install: vi.fn(),
      restart: mockRestart,
      updateAndRestart: mockUpdateAndRestart,
      clearError: vi.fn(),
    });

    render(<UpdateDetailCard isOpen={true} onClose={onClose} />);

    const closeBtn = screen.getByLabelText('Close update panel');
    await user.click(closeBtn);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('UpdatePill standalone wrapper works properly', () => {
    vi.mocked(updaterHook.useAppUpdater).mockReturnValue({
      state: { status: 'available', version: '0.1.2' },
      currentVersion: '0.1.0',
      isAvailable: true,
      isDownloading: false,
      isReady: false,
      check: vi.fn(),
      install: vi.fn(),
      restart: mockRestart,
      updateAndRestart: mockUpdateAndRestart,
      clearError: vi.fn(),
    });

    render(<UpdatePill />);
    expect(screen.getByTestId('update-detail-card')).toBeInTheDocument();
  });

  it('renders resilient error state with retry button when update fails', async () => {
    const user = userEvent.setup();

    vi.mocked(updaterHook.useAppUpdater).mockReturnValue({
      state: {
        status: 'error',
        error: { code: 'net_err', message: 'Could not connect to download server', detail: '10061' },
      },
      currentVersion: '0.1.0',
      isAvailable: false,
      isDownloading: false,
      isReady: false,
      check: vi.fn(),
      install: vi.fn(),
      restart: mockRestart,
      updateAndRestart: mockUpdateAndRestart,
      clearError: vi.fn(),
    });

    render(
      <>
        <UpdateCircularButton />
        <UpdateDetailCard isOpen={true} onClose={vi.fn()} />
      </>
    );

    const circularBtn = screen.getByTestId('update-circular-button');
    expect(circularBtn).toBeInTheDocument();
    expect(circularBtn).toHaveClass('update-circular-btn--error');

    expect(screen.getByText('Update notice')).toBeInTheDocument();
    expect(screen.getByText(/Could not connect to download server/i)).toBeInTheDocument();

    const retryBtn = screen.getByRole('button', { name: /Retry update/i });
    expect(retryBtn).toBeInTheDocument();

    await user.click(retryBtn);
    expect(mockUpdateAndRestart).toHaveBeenCalledTimes(1);
  });

  it('switches update card and circular button copy live between en and es', () => {
    vi.mocked(updaterHook.useAppUpdater).mockReturnValue({
      state: { status: 'available', version: '0.2.0' },
      currentVersion: '0.1.0',
      isAvailable: true,
      isDownloading: false,
      isReady: false,
      check: vi.fn(),
      install: vi.fn(),
      restart: mockRestart,
      updateAndRestart: mockUpdateAndRestart,
      clearError: vi.fn(),
    });

    render(
      <>
        <UpdateCircularButton />
        <UpdateDetailCard isOpen={true} onClose={vi.fn()} />
      </>
    );

    expect(screen.getByText('New version')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Update and restart' })).toBeInTheDocument();
    expect(screen.getByLabelText('Close update panel')).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByText('Nueva versión')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Actualizar y reiniciar' })).toBeInTheDocument();
    expect(screen.getByLabelText('Cerrar panel de actualización')).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByText('New version')).toBeInTheDocument();
  });

  it('renders renewed 3-stage Fetch -> Verify -> Stage pipeline, version progression, and parsed highlights', async () => {
    const user = userEvent.setup();
    vi.mocked(updaterHook.useAppUpdater).mockReturnValue({
      state: {
        status: 'available',
        version: '0.2.0',
        notes: [
          '- feat: Renewed desktop update pipeline',
          '- perf: Differential bundle signature verification',
          '- fix: Preserve version metadata across download',
          '- fix: Eliminate duplicate focus check timers',
        ].join('\n'),
      },
      currentVersion: '0.1.9',
      isAvailable: true,
      isDownloading: false,
      isReady: false,
      check: vi.fn(),
      install: vi.fn(),
      restart: mockRestart,
      updateAndRestart: mockUpdateAndRestart,
      clearError: vi.fn(),
    });

    const { container, rerender } = render(<UpdateDetailCard isOpen={true} onClose={vi.fn()} />);

    const card = screen.getByTestId('update-detail-card');
    expect(card).toHaveAttribute('data-edition', 'renewed');
    expect(card).toHaveAttribute('data-runtime', 'desktop');
    expect(container.querySelector('[data-slot="update-channel-pill"]')).toHaveTextContent('Stable');
    expect(container.querySelector('[data-slot="update-version-progression"]')).toHaveTextContent(
      /v0\.1\.9.*v0\.2\.0/
    );
    expect(container.querySelectorAll('.canto-update-card__highlight-row')).toHaveLength(3);
    await user.click(container.querySelector('[data-slot="update-highlights-toggle"]')!);
    expect(container.querySelectorAll('.canto-update-card__highlight-row')).toHaveLength(4);

    // Stage 1: Fetch active (< 70%)
    vi.mocked(updaterHook.useAppUpdater).mockReturnValue({
      state: { status: 'downloading', percent: 45, version: '0.2.0', notes: 'feat: Test' },
      currentVersion: '0.1.9',
      isAvailable: false,
      isDownloading: true,
      isReady: false,
      check: vi.fn(),
      install: vi.fn(),
      restart: mockRestart,
      updateAndRestart: mockUpdateAndRestart,
      clearError: vi.fn(),
    });
    rerender(<UpdateDetailCard isOpen={true} onClose={vi.fn()} />);
    expect(container.querySelector('[data-step="fetch"]')).toHaveAttribute('data-state', 'active');
    expect(container.querySelector('[data-step="verify"]')).toHaveAttribute('data-state', 'pending');
    expect(container.querySelector('[data-step="stage"]')).toHaveAttribute('data-state', 'pending');
    expect(screen.getByRole('progressbar', { name: 'Update download progress' })).toHaveAttribute(
      'aria-valuenow',
      '45'
    );

    // Stage 2: Verify active (>= 70%)
    vi.mocked(updaterHook.useAppUpdater).mockReturnValue({
      state: { status: 'downloading', percent: 82, version: '0.2.0' },
      currentVersion: '0.1.9',
      isAvailable: false,
      isDownloading: true,
      isReady: false,
      check: vi.fn(),
      install: vi.fn(),
      restart: mockRestart,
      updateAndRestart: mockUpdateAndRestart,
      clearError: vi.fn(),
    });
    rerender(<UpdateDetailCard isOpen={true} onClose={vi.fn()} />);
    expect(container.querySelector('[data-step="fetch"]')).toHaveAttribute('data-state', 'done');
    expect(container.querySelector('[data-step="verify"]')).toHaveAttribute('data-state', 'active');
    expect(container.querySelector('[data-step="stage"]')).toHaveAttribute('data-state', 'pending');

    // Stage 3: Stage active (>= 95%)
    vi.mocked(updaterHook.useAppUpdater).mockReturnValue({
      state: { status: 'downloading', percent: 97, version: '0.2.0' },
      currentVersion: '0.1.9',
      isAvailable: false,
      isDownloading: true,
      isReady: false,
      check: vi.fn(),
      install: vi.fn(),
      restart: mockRestart,
      updateAndRestart: mockUpdateAndRestart,
      clearError: vi.fn(),
    });
    rerender(<UpdateDetailCard isOpen={true} onClose={vi.fn()} />);
    expect(container.querySelector('[data-step="fetch"]')).toHaveAttribute('data-state', 'done');
    expect(container.querySelector('[data-step="verify"]')).toHaveAttribute('data-state', 'done');
    expect(container.querySelector('[data-step="stage"]')).toHaveAttribute('data-state', 'active');

    // Ready verified strip
    vi.mocked(updaterHook.useAppUpdater).mockReturnValue({
      state: { status: 'ready', version: '0.2.0' },
      currentVersion: '0.1.9',
      isAvailable: false,
      isDownloading: false,
      isReady: true,
      check: vi.fn(),
      install: vi.fn(),
      restart: mockRestart,
      updateAndRestart: mockUpdateAndRestart,
      clearError: vi.fn(),
    });
    rerender(<UpdateDetailCard isOpen={true} onClose={vi.fn()} />);
    expect(container.querySelector('[data-slot="update-verified-strip"]')).toBeInTheDocument();
  });

  it('uses Kite high-opacity overlay surface token on Canto update detail cards instead of translucent elevated glass', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const bridgeCss = fs.readFileSync('src/styles/canto-bridge.css', 'utf8');
    const cardRule = bridgeCss.match(/\.canto-kite-scope\.canto-update-card[\s\S]*?\}/)?.[0] ?? '';
    expect(cardRule).toContain('var(--p-glass-overlay');
  });
});

describe('useAppUpdater lifecycle & state transitions', () => {
  type EventCb = (e: { payload: unknown }) => void;
  let realUpdater: typeof updaterHook;
  let eventHandlers: Map<string, EventCb>;
  let unlistenSpies: Map<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T12:00:00Z'));
    vi.clearAllMocks();
    (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    eventHandlers = new Map();
    unlistenSpies = new Map();

    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_app_version') return '0.1.10';
      if (cmd === 'updater_check') return { available: false, current_version: '0.1.10' };
      return undefined;
    });

    mockListen.mockImplementation(async (eventName: string, cb: EventCb) => {
      eventHandlers.set(eventName, cb);
      const unlisten = vi.fn();
      unlistenSpies.set(eventName, unlisten);
      return unlisten;
    });

    realUpdater = await vi.importActual<typeof updaterHook>('../../hooks/useAppUpdater');
    realUpdater.resetAppUpdaterForTests();
  });

  afterEach(() => {
    realUpdater.resetAppUpdaterForTests();
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('attaches visibilitychange to document (not window) and cleans up all listeners and unlisten callbacks on unmount', async () => {
    const winAddSpy = vi.spyOn(window, 'addEventListener');
    const winRemoveSpy = vi.spyOn(window, 'removeEventListener');
    const docAddSpy = vi.spyOn(document, 'addEventListener');
    const docRemoveSpy = vi.spyOn(document, 'removeEventListener');

    const { unmount } = renderHook(() => realUpdater.useAppUpdater());

    await act(async () => {
      await Promise.resolve();
    });

    expect(docAddSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
    expect(winAddSpy).not.toHaveBeenCalledWith('visibilitychange', expect.any(Function));
    expect(winAddSpy).toHaveBeenCalledWith('focus', expect.any(Function));
    expect(mockListen).toHaveBeenCalledTimes(4);

    // Visibility becoming visible triggers deferred checkSilently
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await act(async () => {
      vi.advanceTimersByTime(2600);
      await Promise.resolve();
    });
    expect(mockInvoke).toHaveBeenCalledWith('updater_check');

    unmount();

    expect(docRemoveSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
    expect(winRemoveSpy).toHaveBeenCalledWith('focus', expect.any(Function));
    expect(unlistenSpies.get('updater://available')).toHaveBeenCalledTimes(1);
    expect(unlistenSpies.get('updater://uptodate')).toHaveBeenCalledTimes(1);
    expect(unlistenSpies.get('updater://progress')).toHaveBeenCalledTimes(1);
    expect(unlistenSpies.get('updater://ready')).toHaveBeenCalledTimes(1);
  });

  it('preserves version and notes across available -> downloading -> ready and blocks background polls during download', async () => {
    let resolveInstall: () => void = () => {};
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'get_app_version') return Promise.resolve('0.1.10');
      if (cmd === 'updater_install') {
        return new Promise<void>((resolve) => {
          resolveInstall = resolve;
        });
      }
      return Promise.resolve({ available: false, current_version: '0.1.10' });
    });

    const { result, unmount } = renderHook(() => realUpdater.useAppUpdater());

    await act(async () => {
      await Promise.resolve();
    });

    // 1. Update available arrives with version + notes
    act(() => {
      eventHandlers.get('updater://available')?.({
        payload: {
          available: true,
          current_version: '0.1.10',
          version: '0.2.0',
          notes: 'feat: Smooth updater lifecycle',
        },
      });
    });

    expect(result.current.state).toEqual({
      status: 'available',
      version: '0.2.0',
      notes: 'feat: Smooth updater lifecycle',
    });

    // 2. Download starts -> downloading preserves version & notes
    let installPromise!: Promise<void>;
    act(() => {
      installPromise = result.current.install();
    });

    expect(result.current.state).toEqual({
      status: 'downloading',
      percent: null,
      version: '0.2.0',
      notes: 'feat: Smooth updater lifecycle',
    });

    // Progress updates keep version & notes
    act(() => {
      eventHandlers.get('updater://progress')?.({
        payload: { downloaded: 50, total: 100 },
      });
    });
    expect(result.current.state).toEqual({
      status: 'downloading',
      percent: 50,
      version: '0.2.0',
      notes: 'feat: Smooth updater lifecycle',
    });

    // 3. Background 2-minute poll emits updater://available or updater://uptodate during download -> MUST NOT overwrite!
    act(() => {
      eventHandlers.get('updater://available')?.({
        payload: {
          available: true,
          current_version: '0.1.10',
          version: '0.2.0',
          notes: 'stale poll',
        },
      });
      eventHandlers.get('updater://uptodate')?.({
        payload: { available: false, current_version: '0.1.10' },
      });
    });

    expect(result.current.state).toEqual({
      status: 'downloading',
      percent: 50,
      version: '0.2.0',
      notes: 'feat: Smooth updater lifecycle',
    });

    // 4. Download finishes -> updater://ready preserves version & notes!
    act(() => {
      eventHandlers.get('updater://ready')?.({ payload: undefined });
    });
    await act(async () => {
      resolveInstall();
      await installPromise;
    });

    expect(result.current.state).toEqual({
      status: 'ready',
      version: '0.2.0',
      notes: 'feat: Smooth updater lifecycle',
    });

    unmount();
  });
});
