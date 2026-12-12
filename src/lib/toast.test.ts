import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CantoProvider } from '@canto-ui/primitives';
import { APPROVAL_TOAST_DURATION_MS, Toaster, registerToastNavigator, toast } from './toast';
import type { NotificationRecord } from '../types';

describe('Kite Toast System (Canto IslandToaster)', () => {
  beforeEach(() => {
    vi.useRealTimers();
    toast.clear();
  });

  afterEach(() => {
    cleanup();
    toast.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('mounts Canto IslandToaster in desktop non-gooey mode without rectangular border/shape artifacts', () => {
    const { container, rerender } = render(
      createElement(Toaster, {
        position: 'bottom-right',
        theme: 'dark',
        offset: { bottom: 52, right: 24 },
      })
    );

    const toaster = container.querySelector('[data-slot="island-toaster"]') as HTMLElement;
    expect(toaster).not.toBeNull();
    expect(toaster).toHaveAttribute('data-position', 'bottom-right');
    expect(toaster).toHaveAttribute('data-gooey', 'false');
    expect(toaster).toHaveAttribute('data-runtime', 'desktop');
    expect(toaster).toHaveAttribute('data-mode', 'dark');
    expect(toaster).not.toHaveAttribute('data-border');
    expect(toaster).not.toHaveAttribute('data-shape');
    expect(toaster.querySelector('svg filter')).toBeNull();
    expect(toaster.style.getPropertyValue('--canto-toast-offset-bottom')).toBe('52px');
    expect(toaster.style.getPropertyValue('--canto-toast-offset-right')).toBe('24px');

    rerender(
      createElement(
        CantoProvider,
        { runtime: 'desktop', shape: 'soft', border: 'hairline', mode: 'light' },
        createElement(Toaster, {
          position: 'top-right',
          theme: 'light',
          offset: { top: 16, right: 20 },
        })
      )
    );

    const lightToaster = container.querySelector('[data-slot="island-toaster"]') as HTMLElement;
    expect(lightToaster).toHaveAttribute('data-position', 'top-right');
    expect(lightToaster).toHaveAttribute('data-mode', 'light');
    expect(lightToaster).toHaveAttribute('data-gooey', 'false');
    expect(lightToaster).not.toHaveAttribute('data-border');
    expect(lightToaster).not.toHaveAttribute('data-shape');
  });

  it('queues imperative toasts before Toaster mounts and renders success, error, warning, and info states', () => {
    const preId = toast.success('Pre-mount Ready', 'Queued before mount.');
    expect(preId).toBeTruthy();

    const { container } = render(createElement(Toaster));
    expect(screen.getByText('Pre-mount Ready')).toBeInTheDocument();
    expect(screen.getByText('Queued before mount.')).toBeInTheDocument();

    const preToast = container.querySelector('[data-slot="island-toast"]')!;
    expect(preToast).toHaveAttribute('data-state', 'success');
    expect(preToast).toHaveAttribute('data-palette', 'jade');
    expect(preToast).toHaveAttribute('data-gooey', 'false');
    expect(preToast.querySelector('[data-slot="island-toast-goo"]')).toBeNull();

    act(() => {
      toast.error('Connection Failed', 'Could not reach server.');
      toast.warning('Quota Low', '15% remaining.');
      toast.info('Synced', 'Workspace refreshed.');
    });

    const cards = Array.from(container.querySelectorAll('[data-slot="island-toast"]'));
    expect(cards).toHaveLength(4);
    expect(cards[1]).toHaveAttribute('data-state', 'error');
    expect(cards[1]).toHaveAttribute('data-palette', 'crimson');
    expect(cards[2]).toHaveAttribute('data-state', 'warning');
    expect(cards[2]).toHaveAttribute('data-palette', 'ochre');
    expect(cards[3]).toHaveAttribute('data-state', 'default');
    expect(cards[3]).not.toHaveAttribute('data-palette');
  });

  it('triggers action toast and invokes button callback on click', () => {
    render(createElement(Toaster));
    const onClick = vi.fn();

    act(() => {
      toast.action('Review Changes', { title: 'View Diff', onClick }, '3 files staged.');
    });

    expect(screen.getByText('Review Changes')).toBeInTheDocument();
    expect(screen.getByText('3 files staged.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'View Diff' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('morphs promise toasts in place across loading -> success and loading -> error', async () => {
    const { container } = render(createElement(Toaster));

    let resolveOp!: (val: string) => void;
    const okPromise = new Promise<string>((resolve) => {
      resolveOp = resolve;
    });

    let returnedOk!: Promise<string>;
    act(() => {
      returnedOk = toast.promise(okPromise, {
        loading: 'Indexing workspace',
        success: (branch) => ({
          title: 'Indexed branch',
          description: `Ready on ${branch}.`,
        }),
        error: 'Index failed',
      });
    });

    let nodes = container.querySelectorAll('[data-slot="island-toast"]');
    expect(nodes).toHaveLength(1);
    expect(nodes[0]).toHaveAttribute('data-state', 'loading');
    expect(screen.getByText('Indexing workspace')).toBeInTheDocument();

    await act(async () => {
      resolveOp('main');
      await returnedOk;
    });

    nodes = container.querySelectorAll('[data-slot="island-toast"]');
    expect(nodes).toHaveLength(1);
    expect(nodes[0]).toHaveAttribute('data-state', 'success');
    expect(nodes[0]).toHaveAttribute('data-palette', 'jade');
    expect(screen.getByText('Indexed branch')).toBeInTheDocument();
    expect(screen.getByText('Ready on main.')).toBeInTheDocument();

    act(() => {
      toast.clear();
    });
    await waitFor(() => {
      expect(container.querySelectorAll('[data-slot="island-toast"]')).toHaveLength(0);
    });

    let rejectOp!: (err: Error) => void;
    const failPromise = new Promise<string>((_, reject) => {
      rejectOp = reject;
    });

    let returnedFail!: Promise<string>;
    act(() => {
      returnedFail = toast.promise(() => failPromise, {
        loading: 'Saving config',
        success: 'Saved',
        error: (err) => ({
          title: 'Save failed',
          description: err instanceof Error ? err.message : String(err),
        }),
      });
    });

    nodes = container.querySelectorAll('[data-slot="island-toast"]');
    expect(nodes).toHaveLength(1);
    expect(nodes[0]).toHaveAttribute('data-state', 'loading');

    const caught = returnedFail.catch((err) => err);
    await act(async () => {
      rejectOp(new Error('Disk full'));
      await caught;
    });

    nodes = container.querySelectorAll('[data-slot="island-toast"]');
    expect(nodes).toHaveLength(1);
    expect(nodes[0]).toHaveAttribute('data-state', 'error');
    expect(nodes[0]).toHaveAttribute('data-palette', 'crimson');
    expect(screen.getByText('Save failed')).toBeInTheDocument();
    expect(screen.getByText('Disk full')).toBeInTheDocument();
  });

  it('handles clipboard copy success and failure notifications', async () => {
    const { container } = render(createElement(Toaster));
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    let copied = false;
    await act(async () => {
      copied = await toast.copy('short snippet');
    });
    expect(copied).toBe(true);
    expect(writeText).toHaveBeenCalledWith('short snippet');
    expect(screen.getByText('Copied to clipboard')).toBeInTheDocument();

    act(() => {
      toast.clear();
    });
    await waitFor(() => {
      expect(container.querySelectorAll('[data-slot="island-toast"]')).toHaveLength(0);
    });

    writeText.mockRejectedValueOnce(new Error('Denied'));
    await act(async () => {
      copied = await toast.copy('denied snippet', 'Copy code');
    });
    expect(copied).toBe(false);
    expect(screen.getByText('Failed to copy')).toBeInTheDocument();
    expect(screen.getByText('Clipboard write permission was denied.')).toBeInTheDocument();
  });

  it('renders agentApproval with ShieldLockIcon, ochre palette, 12s lifetime, Review dismiss + navigation', async () => {
    vi.useFakeTimers();
    const onNavigateThread = vi.fn();
    const onNavigateTerminal = vi.fn();
    const unregister = registerToastNavigator({ onNavigateThread, onNavigateTerminal });

    try {
      const { container } = render(createElement(Toaster));

      const threadRecord: NotificationRecord = {
        id: 'notif-1',
        runId: 'run-99',
        target: { source: 'codeThread', id: 'thread-42' },
        kind: { kind: 'needsInput', requestKind: 'toolApproval' },
        createdAtUnixMs: Date.now(),
        isRead: false,
        isWaitingForInput: true,
      };

      let toastId = '';
      act(() => {
        toastId = toast.agentApproval(threadRecord);
      });
      expect(toastId).toBeTruthy();

      const approvalToast = container.querySelector('[data-slot="island-toast"]')!;
      expect(approvalToast).toHaveAttribute('data-state', 'warning');
      expect(approvalToast).toHaveAttribute('data-palette', 'ochre');
      expect(approvalToast.querySelector('.kite-toast-approval__icon')).not.toBeNull();
      expect(screen.getByText('Approval needed')).toBeInTheDocument();
      expect(screen.getByText('Waiting for your approval to proceed.')).toBeInTheDocument();

      // Still visible before APPROVAL_TOAST_DURATION_MS elapses
      await act(async () => {
        await vi.advanceTimersByTimeAsync(APPROVAL_TOAST_DURATION_MS - 500);
      });
      expect(container.querySelectorAll('[data-slot="island-toast"]')).toHaveLength(1);

      // Clicking Review dismisses the toast and navigates to the thread
      fireEvent.click(screen.getByRole('button', { name: 'Review' }));
      expect(onNavigateThread).toHaveBeenCalledWith('thread-42', undefined);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      expect(container.querySelectorAll('[data-slot="island-toast"]')).toHaveLength(0);

      // Terminal approval auto-dismisses after APPROVAL_TOAST_DURATION_MS and navigates to terminal if clicked earlier
      const terminalRecord: NotificationRecord = {
        id: 'notif-term-1',
        target: { source: 'terminal', id: 'term-sess-9' },
        workspaceId: 'ws-kite',
        actorName: 'Orion · Codex',
        body: 'Approve running vitest?',
        kind: { kind: 'needsInput', requestKind: 'question' },
        createdAtUnixMs: Date.now(),
        isRead: false,
        isWaitingForInput: true,
      };

      act(() => {
        toast.agentApproval(terminalRecord);
      });
      expect(screen.getByText('Orion · Codex has a question')).toBeInTheDocument();
      expect(screen.getByText('Approve running vitest?')).toBeInTheDocument();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(APPROVAL_TOAST_DURATION_MS + 200);
      });
      expect(container.querySelectorAll('[data-slot="island-toast"]')).toHaveLength(0);

      // Verify terminal navigation when clicked before expiry
      act(() => {
        toast.agentApproval(terminalRecord);
      });
      fireEvent.click(screen.getByRole('button', { name: 'Review' }));
      expect(onNavigateTerminal).toHaveBeenCalledWith('term-sess-9', 'ws-kite');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      expect(container.querySelectorAll('[data-slot="island-toast"]')).toHaveLength(0);
    } finally {
      unregister();
    }
  });

  it('renders agentSettled for success (Open) and failure (Inspect) with navigation and dismiss', async () => {
    const onNavigateThread = vi.fn();
    const onNavigateMode = vi.fn();
    const unregister = registerToastNavigator({ onNavigateThread, onNavigateMode });

    try {
      const { container } = render(createElement(Toaster));

      const successRecord: NotificationRecord = {
        id: 'notif-2',
        runId: 'run-should-not-win',
        target: { source: 'agentChat', id: 'agent-thread-7' },
        profileId: 'agent-chip',
        threadTitle: 'Refactor auth',
        kind: { kind: 'settled', outcome: 'completed' },
        createdAtUnixMs: Date.now(),
        isRead: false,
      };

      act(() => {
        toast.agentSettled(successRecord, undefined, {
          agents: [{ id: 'agent-chip', name: 'Chip Worker' }],
        });
      });

      const okToast = container.querySelector('[data-slot="island-toast"]')!;
      expect(okToast).toHaveAttribute('data-state', 'success');
      expect(okToast).toHaveAttribute('data-palette', 'jade');
      expect(screen.getByText('Chip Worker finished')).toBeInTheDocument();
      expect(screen.getByText('Refactor auth')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Open' }));
      expect(onNavigateThread).toHaveBeenCalledWith('agent-thread-7', 'agent-chip');
      await waitFor(() => {
        expect(container.querySelectorAll('[data-slot="island-toast"]')).toHaveLength(0);
      });

      const failRecord: NotificationRecord = {
        id: 'notif-3',
        target: { source: 'codeTerminal', id: 'term-1' },
        kind: { kind: 'settled', outcome: 'failed' },
        createdAtUnixMs: Date.now(),
        isRead: false,
      };

      act(() => {
        toast.agentSettled(failRecord);
      });

      const errToast = container.querySelector('[data-slot="island-toast"]')!;
      expect(errToast).toHaveAttribute('data-state', 'error');
      expect(errToast).toHaveAttribute('data-palette', 'crimson');
      expect(screen.getByText('Terminal runner: Attention Required')).toBeInTheDocument();
      expect(screen.getByText('Agent execution stopped with errors.')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Inspect' }));
      expect(onNavigateMode).toHaveBeenCalledWith('code');
      await waitFor(() => {
        expect(container.querySelectorAll('[data-slot="island-toast"]')).toHaveLength(0);
      });
    } finally {
      unregister();
    }
  });

  it('supports dismiss(id), clear(position?), and UI dismiss button without resurrecting dismissed toasts', async () => {
    const { container } = render(createElement(Toaster, { position: 'bottom-right' }));

    let firstId = '';
    let secondId = '';
    act(() => {
      firstId = toast.info('First Toast');
      secondId = toast.info('Second Toast', undefined, { position: 'top-left' });
    });
    expect(container.querySelectorAll('[data-slot="island-toast"]')).toHaveLength(2);

    act(() => {
      toast.dismiss(firstId);
    });
    await waitFor(() => {
      expect(screen.queryByText('First Toast')).not.toBeInTheDocument();
    });
    expect(screen.getByText('Second Toast')).toBeInTheDocument();

    // Dismiss via the UI close button and confirm adding a new toast does not resurrect it
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
    await waitFor(() => {
      expect(container.querySelectorAll('[data-slot="island-toast"]')).toHaveLength(0);
    });
    expect(secondId).toBeTruthy();

    act(() => {
      toast.success('Third Toast');
      toast.info('Fourth Toast', undefined, { position: 'top-left' });
    });
    expect(screen.queryByText('Second Toast')).not.toBeInTheDocument();
    expect(screen.getByText('Third Toast')).toBeInTheDocument();
    expect(screen.getByText('Fourth Toast')).toBeInTheDocument();

    // Position-scoped clear only removes matching position
    act(() => {
      toast.clear('top-left');
    });
    await waitFor(() => {
      expect(screen.queryByText('Fourth Toast')).not.toBeInTheDocument();
    });
    expect(screen.getByText('Third Toast')).toBeInTheDocument();

    act(() => {
      toast.clear();
    });
    await waitFor(() => {
      expect(container.querySelectorAll('[data-slot="island-toast"]')).toHaveLength(0);
    });
    await waitFor(() => {
      expect(container.querySelectorAll('[data-slot="island-toast"]')).toHaveLength(0);
    });
  });

  it('preserves Canto UI toast styles in tailwind content globs and enforces fixed viewport anchoring in toast.css', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const pathSpecifier = ['node', 'path'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const path = (await import(/* @vite-ignore */ pathSpecifier)) as {
      resolve: (...segments: string[]) => string;
    };
    const cwd = (globalThis as unknown as { process: { cwd: () => string } }).process.cwd();

    const tailwindConfigRaw = fs.readFileSync(path.resolve(cwd, 'tailwind.config.js'), 'utf8');
    expect(tailwindConfigRaw).toContain('@canto-ui/ui');

    const toastCss = fs.readFileSync(path.resolve(cwd, 'src/lib/toast.css'), 'utf8');
    expect(toastCss).toMatch(/\[data-slot='island-toaster'\][\s\S]*position:\s*fixed;/);
    expect(toastCss).toMatch(/\[data-slot='island-toaster'\][\s\S]*max-width:\s*min\(94vw,\s*392px\);/);
  });
});
