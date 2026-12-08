import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { AgentAutoPilot } from './AgentAutoPilot';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';

type EventHandler = (event: { payload: any }) => void;

const listeners = new Map<string, Set<EventHandler>>();

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (eventName: string, cb: EventHandler) => {
    let set = listeners.get(eventName);
    if (!set) {
      set = new Set();
      listeners.set(eventName, set);
    }
    set.add(cb);
    return () => {
      set?.delete(cb);
    };
  }),
}));

const invokeMock = vi.fn();

vi.mock('../../../lib/ipc', () => ({
  invokeCommand: (...args: any[]) => invokeMock(...args),
  isTauriEnvironment: () => true,
}));

function emitTauriEvent(eventName: string, payload: any) {
  const set = listeners.get(eventName);
  if (!set) return;
  for (const cb of Array.from(set)) {
    cb({ payload });
  }
}

describe('AgentAutoPilot multi-turn continuation', () => {
  beforeEach(() => {
    resetAppLocaleForTests();
    vi.useFakeTimers();
    listeners.clear();
    invokeMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    resetAppLocaleForTests();
  });

  it('captures terminal output into transcript and drives prompt -> settled -> complete loop', async () => {
    const autopilotRequests: any[] = [];
    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === 'autopilot_next') {
        autopilotRequests.push(args.request);
        if (autopilotRequests.length === 1) {
          return { action: 'prompt', prompt: 'Run tests', reason: 'Turn 1' };
        }
        return { action: 'complete', reason: 'All tests passed' };
      }
      if (cmd === 'write_terminal') {
        return null;
      }
      if (cmd === 'read_terminal_transcript') {
        return { transcript: '' };
      }
      if (cmd === 'cancel_autopilot') {
        return null;
      }
      return null;
    });

    render(
      <AgentAutoPilot
        profile={{ id: 'agent-1', name: 'Builder', engine: 'claude' }}
        paneId="pane-1"
        sessionId="sess-1"
        phase="running"
      />
    );

    // Open menu and engage Complete mode
    fireEvent.click(screen.getByRole('button', { name: /auto/i }));
    await act(async () => {
      fireEvent.click(screen.getByText('Complete'));
      await Promise.resolve();
    });

    expect(autopilotRequests).toHaveLength(1);
    expect(invokeMock).toHaveBeenCalledWith('write_terminal', {
      sessionId: 'sess-1',
      data: 'Run tests\r',
    });

    // Stream terminal output for sess-1
    await act(async () => {
      emitTauriEvent('terminal-output', {
        sessionId: 'sess-1',
        paneId: 'pane-1',
        data: 'Running vitest...\nAll tests passed\n',
      });
    });

    // Advance past idle settle debounce
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
    });

    expect(autopilotRequests).toHaveLength(2);
    expect(autopilotRequests[1].turn.transcript).toContain('All tests passed');
    expect(screen.getByText('Done')).toBeInTheDocument();
  });

  it('handles wait re-check without rewriting prompt and advance to continue next turn', async () => {
    const autopilotRequests: any[] = [];
    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === 'autopilot_next') {
        autopilotRequests.push(args.request);
        if (autopilotRequests.length === 1) {
          return { action: 'prompt', prompt: 'Step 1', reason: 'Turn 1' };
        }
        if (autopilotRequests.length === 2) {
          return { action: 'wait', reason: 'Still compiling...' };
        }
        if (autopilotRequests.length === 3) {
          return { action: 'advance', prompt: 'Step 2', reason: 'Advancing' };
        }
        return { action: 'complete', reason: 'Finished' };
      }
      if (cmd === 'read_terminal_transcript') {
        return { transcript: 'Compiling crate...' };
      }
      return null;
    });

    render(
      <AgentAutoPilot
        profile={{ id: 'agent-1', name: 'Builder', engine: 'claude' }}
        paneId="pane-1"
        sessionId="sess-2"
        phase="running"
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /auto/i }));
    await act(async () => {
      fireEvent.click(screen.getByText('Dream'));
      await Promise.resolve();
    });

    // Trigger activity and settle -> turn 2 returns "wait"
    await act(async () => {
      emitTauriEvent('terminal://activity', { sessionId: 'sess-2', seq: 1, exited: false });
      await vi.advanceTimersByTimeAsync(1600);
    });

    expect(autopilotRequests).toHaveLength(2);
    expect(autopilotRequests[1].turn.transcript).toContain('Compiling crate...');
    // Only 1 write_terminal so far (wait must NOT rewrite prompt)
    expect(invokeMock.mock.calls.filter(([c]) => c === 'write_terminal')).toHaveLength(1);

    // Advance past wait re-check timer -> turn 3 returns "advance" with Step 2
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2600);
    });

    expect(autopilotRequests).toHaveLength(3);
    expect(invokeMock).toHaveBeenCalledWith('write_terminal', {
      sessionId: 'sess-2',
      data: 'Step 2\r',
    });
  });

  it('cleans up timers and listeners on stop and unmount', async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'autopilot_next') {
        return { action: 'prompt', prompt: 'Long task', reason: 'Turn 1' };
      }
      return null;
    });

    const { unmount } = render(
      <AgentAutoPilot
        profile={{ id: 'agent-1', name: 'Builder', engine: 'claude' }}
        paneId="pane-1"
        sessionId="sess-3"
        phase="running"
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /auto/i }));
    await act(async () => {
      fireEvent.click(screen.getByText('Complete'));
      await Promise.resolve();
    });

    // Stop AutoPilot
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /stop auto/i }));
    });

    const countBefore = invokeMock.mock.calls.filter(([c]) => c === 'autopilot_next').length;
    await act(async () => {
      emitTauriEvent('terminal-output', { sessionId: 'sess-3', data: 'late output' });
      await vi.advanceTimersByTimeAsync(5000);
    });
    const countAfter = invokeMock.mock.calls.filter(([c]) => c === 'autopilot_next').length;
    expect(countAfter).toBe(countBefore);

    unmount();
  });

  it('drives Agent Chat Thread AutoPilot with verification gates and Argos announcement', async () => {
    const autopilotRequests: any[] = [];
    const submittedPrompts: string[] = [];
    const announceListener = vi.fn();
    window.addEventListener('kite:agent-announce', announceListener);

    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === 'autopilot_next') {
        autopilotRequests.push(args.request);
        if (autopilotRequests.length === 1) {
          return { action: 'prompt', prompt: 'Implement feature X', reason: 'Turn 1' };
        }
        if (autopilotRequests.length === 2) {
          return { action: 'verify', gates: ['npx tsc --noEmit'], reason: 'Running gates' };
        }
        return { action: 'complete', reason: 'Verified and passed' };
      }
      if (cmd === 'run_autopilot_verification_gates') {
        return {
          allPassed: true,
          results: [{ command: 'npx tsc --noEmit', passed: true, output: 'ok' }],
        };
      }
      return null;
    });

    const baseProps = {
      surface: 'thread' as const,
      profile: { id: 'agent-1', name: 'Orion', engine: 'antigravity' },
      threadId: 'thread-99',
      workspaceId: 'ws-1',
      threadItems: [{ kind: 'user', text: 'Start feature X' }],
      onSubmitThreadPrompt: async (prompt: string) => {
        submittedPrompts.push(prompt);
      },
    };

    const { rerender } = render(<AgentAutoPilot {...baseProps} threadRunning={false} />);

    fireEvent.click(screen.getByRole('button', { name: /auto/i }));
    fireEvent.click(screen.getByLabelText(/TypeScript \(tsc\)/i));
    fireEvent.click(screen.getByLabelText(/Announce finish\/stuck via Argos/i));

    await act(async () => {
      fireEvent.click(screen.getByText('Complete'));
      await Promise.resolve();
    });

    expect(submittedPrompts).toEqual(['Implement feature X']);
    expect(autopilotRequests[0].surface).toBe('thread');
    expect(autopilotRequests[0].verificationGates).toEqual(['npx tsc --noEmit']);

    // Simulate thread turn running -> settled
    rerender(<AgentAutoPilot {...baseProps} threadRunning={true} />);
    rerender(
      <AgentAutoPilot
        {...baseProps}
        threadRunning={false}
        threadItems={[
          { kind: 'user', text: 'Start feature X' },
          { kind: 'assistant', text: 'All tests passed' },
        ]}
      />
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(invokeMock).toHaveBeenCalledWith('run_autopilot_verification_gates', {
      request: { workspaceId: 'ws-1', gates: ['npx tsc --noEmit'] },
    });
    expect(autopilotRequests).toHaveLength(3);
    expect(autopilotRequests[2].verificationResults).toEqual([
      { command: 'npx tsc --noEmit', passed: true, output: 'ok' },
    ]);
    expect(screen.getByText('Done')).toBeInTheDocument();
    expect(announceListener).toHaveBeenCalledTimes(1);

    window.removeEventListener('kite:agent-announce', announceListener);
  });

  it('never re-triggers autopilot_next mid-turn across 30s watch window while threadRunning is true, and renders reactive telemetry + gate chips', async () => {
    const autopilotRequests: any[] = [];
    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === 'autopilot_next') {
        autopilotRequests.push(args.request);
        if (autopilotRequests.length === 1) {
          return { action: 'prompt', prompt: 'Step 1', reason: 'Turn 1' };
        }
        if (autopilotRequests.length === 2) {
          return { action: 'verify', gates: ['npm run verify:ipc'], reason: 'Verify IPC' };
        }
        return { action: 'complete', reason: 'Verified' };
      }
      if (cmd === 'run_autopilot_verification_gates') {
        return {
          allPassed: true,
          results: [{ command: 'npm run verify:ipc', passed: true, output: 'ok' }],
        };
      }
      return null;
    });

    const baseProps = {
      surface: 'thread' as const,
      profile: { id: 'agent-1', name: 'Orion', engine: 'antigravity' },
      threadId: 'thread-watch',
      workspaceId: 'ws-1',
      threadItems: [{ kind: 'user', text: 'Run checks' }],
      onSubmitThreadPrompt: async () => {},
    };

    const { rerender } = render(<AgentAutoPilot {...baseProps} threadRunning={false} />);

    fireEvent.click(screen.getByRole('button', { name: /auto/i }));
    await act(async () => {
      fireEvent.click(screen.getByText('Complete'));
      await Promise.resolve();
    });

    // Live reactive telemetry readout visible
    const telemetry = screen.getByLabelText('AutoPilot live telemetry');
    expect(telemetry).toHaveTextContent(/Turn 1\/12 · 00:0\d/);

    // Advance 35s while thread is actively running -> MUST NOT trigger a 2nd autopilot_next mid-turn
    rerender(<AgentAutoPilot {...baseProps} threadRunning={true} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(35_000);
      await Promise.resolve();
    });
    expect(autopilotRequests).toHaveLength(1);
    expect(screen.getByLabelText('AutoPilot live telemetry')).toHaveTextContent(/00:3[56]/);

    // Finish turn and advance past idle settle -> triggers turn 2 verification + gate chip
    rerender(
      <AgentAutoPilot
        {...baseProps}
        threadRunning={false}
        threadItems={[
          { kind: 'user', text: 'Run checks' },
          { kind: 'assistant', text: 'Finished step 1' },
        ]}
      />
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(autopilotRequests.length).toBeGreaterThanOrEqual(2);
    expect(screen.getByLabelText('Verification gate results')).toHaveTextContent('✓ npm run verify:ipc');
  });
});

describe('AgentAutoPilot portaled popover & viewport clamping (S1)', () => {
  beforeEach(() => {
    resetAppLocaleForTests();
    listeners.clear();
    invokeMock.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetAppLocaleForTests();
  });

  it('portals the popover into .app-frame--scaled outside .agent-auto with ui-popover class and keeps all 5 modes + guardrails accessible', () => {
    const appFrame = document.createElement('div');
    appFrame.className = 'app-frame app-frame--scaled';
    const railHost = document.createElement('div');
    appFrame.appendChild(railHost);
    document.body.appendChild(appFrame);

    const { container, unmount } = render(
      <AgentAutoPilot
        surface="thread"
        profile={{ id: 'agent-1', name: 'Orion', engine: 'claude' }}
        threadId="thread-1"
      />,
      { container: railHost }
    );

    try {
      const trigger = screen.getByRole('button', { name: /auto/i });
      fireEvent.click(trigger);

      const popover = screen.getByRole('dialog', { name: 'Auto' });
      expect(popover).toHaveClass('ui-popover', 'agent-auto__popover');
      // Portaled outside .agent-auto, directly inside .app-frame--scaled
      expect(container.querySelector('.agent-auto')?.contains(popover)).toBe(false);
      expect(popover.parentElement).toBe(appFrame);

      // All 5 modes + Guardrails are accessible inside the portaled popover
      for (const modeLabel of ['Complete', 'Dream', 'Harden', 'Review', 'Custom task']) {
        expect(screen.getByRole('menuitem', { name: `Auto mode: ${modeLabel}` })).toBeInTheDocument();
      }
      expect(screen.getByText(/Guardrails & Verification Gates/i)).toBeInTheDocument();
    } finally {
      unmount();
      appFrame.remove();
    }
  });

  it('falls back to document.body portal, computes clamped fixed coords, flips upward when bottom space is tight, and closes on outside click or Escape', () => {
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(960);
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(680);

    const { container } = render(
      <AgentAutoPilot
        surface="terminal"
        profile={{ id: 'agent-1', name: 'Builder', engine: 'claude' }}
        paneId="pane-1"
        sessionId="sess-1"
        phase="running"
      />
    );

    const trigger = screen.getByRole('button', { name: /auto/i });
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({
      left: 700,
      right: 760,
      top: 560,
      bottom: 586,
      width: 60,
      height: 26,
      x: 700,
      y: 560,
      toJSON: () => ({}),
    });

    fireEvent.click(trigger);

    const popover = screen.getByRole('dialog', { name: 'Auto' });
    expect(popover.parentElement).toBe(document.body);
    expect(container.querySelector('.agent-auto')?.contains(popover)).toBe(false);
    expect(popover.style.top).not.toBe('');
    expect(popover.style.left).not.toBe('');
    expect(popover.style.maxHeight).not.toBe('');

    const leftVal = Number.parseFloat(popover.style.left);
    const topVal = Number.parseFloat(popover.style.top);
    expect(leftVal).toBeGreaterThanOrEqual(12);
    expect(leftVal).toBeLessThanOrEqual(960 - 320 - 12);
    // Space below (680 - 586 - 20 = 74px) is insufficient vs space above (560 - 20 = 540px) -> flips upward
    expect(popover.dataset.placement).toBe('top');
    expect(topVal).toBeLessThan(560);

    // Clicking inside the portaled popover keeps it open
    fireEvent.mouseDown(popover);
    expect(screen.getByRole('dialog', { name: 'Auto' })).toBeInTheDocument();

    // Clicking outside closes it
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('dialog', { name: 'Auto' })).not.toBeInTheDocument();

    // Re-open and test Escape dismissal
    fireEvent.click(trigger);
    expect(screen.getByRole('dialog', { name: 'Auto' })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Auto' })).not.toBeInTheDocument();
  });

  it('opens below trigger aligned to its right edge, clamps within viewport, and repositions on resize/scroll', () => {
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1000);
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(800);

    let triggerRect = {
      left: 100,
      right: 160,
      top: 12,
      bottom: 38,
      width: 60,
      height: 26,
      x: 100,
      y: 12,
      toJSON: () => ({}),
    };

    render(
      <AgentAutoPilot
        surface="thread"
        profile={{ id: 'agent-1', name: 'Orion', engine: 'claude' }}
        threadId="thread-1"
      />
    );

    const trigger = screen.getByRole('button', { name: /auto/i });
    vi.spyOn(trigger, 'getBoundingClientRect').mockImplementation(() => triggerRect);

    fireEvent.click(trigger);

    const popover = screen.getByRole('dialog', { name: 'Auto' });
    // Trigger right=160, popoverWidth=320 -> 160-320=-160, clamped to 12px
    expect(popover.dataset.placement).toBe('bottom');
    expect(popover.style.top).toBe('46px'); // 38 + 8
    expect(popover.style.left).toBe('12px');

    // Move trigger right and scroll -> should realign to rect.right - 320
    triggerRect = {
      ...triggerRect,
      left: 800,
      right: 860,
      top: 50,
      bottom: 76,
      x: 800,
      y: 50,
    };
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });

    expect(popover.style.top).toBe('84px'); // 76 + 8
    expect(popover.style.left).toBe('540px'); // 860 - 320

    // Scroll should also trigger repositioning
    triggerRect = {
      ...triggerRect,
      top: 90,
      bottom: 116,
      y: 90,
    };
    act(() => {
      window.dispatchEvent(new Event('scroll'));
    });
    expect(popover.style.top).toBe('124px'); // 116 + 8
  });

  it('switches live between en and es locales across AutoPilot menu and guardrails', () => {
    render(
      <AgentAutoPilot
        surface="thread"
        profile={{ id: 'agent-1', name: 'Orion', engine: 'claude' }}
        threadId="thread-i18n"
      />
    );

    const trigger = screen.getByRole('button', { name: /auto/i });
    expect(trigger).toHaveAttribute('title', 'Let Auto drive this agent');
    fireEvent.click(trigger);

    expect(screen.getByRole('menuitem', { name: 'Auto mode: Complete' })).toBeInTheDocument();
    expect(screen.getByText('Guardrails & Verification Gates')).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(trigger).toHaveAttribute('title', 'Deja que Auto guíe a este agente');
    expect(screen.getByRole('menuitem', { name: 'Modo de Auto: Completar' })).toBeInTheDocument();
    expect(screen.getByText('Límites y puertas de verificación')).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByRole('menuitem', { name: 'Auto mode: Complete' })).toBeInTheDocument();
  });
});
