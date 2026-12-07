import { describe, expect, it, vi } from 'vitest';
import * as ipc from './ipc';
import {
  hasWorkingMarkers,
  isWaitingForUserInput,
  isBlockedOnQuestionOrApproval,
  registerSpawnedTerminal,
  markTerminalExited,
  isTerminalReadyForInput,
  waitForTerminalReady,
  markTerminalPromptInjected,
  markTerminalInputSubmitted,
  markTerminalRead,
  recordTerminalOutput,
  getActiveAgentTerminals,
  resetTerminalExitStatus,
  MAX_TERMINAL_REGISTRY_HISTORY,
  getTerminalRegistryHistoryCounts,
} from './terminalRegistry';

describe('terminalRegistry — Prompt readiness & startup decontamination', () => {
  it('detects OpenCode and modern CLI chevron prompts as waitingForYou', () => {
    expect(isWaitingForUserInput('OpenCode v0.1.1\n❯ ')).toBe(true);
    expect(isWaitingForUserInput('Starting OpenCode...\n❯')).toBe(true);
    expect(isWaitingForUserInput('claude-code\n> ')).toBe(true);
    expect(isWaitingForUserInput('Windows PowerShell\nPS C:\\Users\\Dev> ')).toBe(true);
    expect(isWaitingForUserInput('What would you like to do next?\n')).toBe(true);
  });

  it('does not treat startup banners as active work', () => {
    expect(hasWorkingMarkers('OpenCode v0.1.0 (running on port 3000)')).toBe(false);
    expect(hasWorkingMarkers('Reading configuration from opencode.json')).toBe(false);
    expect(hasWorkingMarkers('Resolving plugins...')).toBe(false);
    expect(hasWorkingMarkers('Welcome to Claude Code')).toBe(false);
    // Real work markers still return true:
    expect(hasWorkingMarkers('Editing src/App.tsx')).toBe(true);
    expect(hasWorkingMarkers('Compiling typescript...')).toBe(true);
    expect(hasWorkingMarkers('Executing git status')).toBe(true);
  });

  it('registers newly spawned terminals with state idle rather than working', () => {
    const term = registerSpawnedTerminal('test-sess-1', {
      engine: 'open-code',
      who: 'OpenCode',
      title: 'OpenCode Terminal',
    });

    expect(term.state).toBe('idle');
    expect(term.latestLine).toContain('Iniciando');

    markTerminalExited('test-sess-1');
  });

  it('transitions to waitingForYou and resolves waitForTerminalReady when prompt appears', async () => {
    registerSpawnedTerminal('test-sess-2', {
      engine: 'open-code',
      who: 'OpenCode',
    });

    expect(isTerminalReadyForInput('test-sess-2')).toBe(false);

    // Simulate startup banner output
    recordTerminalOutput('test-sess-2', 'OpenCode v0.2.0\nReading configuration...\n');
    expect(isTerminalReadyForInput('test-sess-2')).toBe(false);

    // Simulate prompt output arriving
    recordTerminalOutput('test-sess-2', '❯ ');
    expect(isTerminalReadyForInput('test-sess-2')).toBe(true);

    const ready = await waitForTerminalReady('test-sess-2', { timeoutMs: 500 });
    expect(ready).toBe(true);

    // Mark prompt injected
    markTerminalPromptInjected('test-sess-2');
    expect(isTerminalReadyForInput('test-sess-2')).toBe(false);

    markTerminalExited('test-sess-2');
  });

  it('does not falsely classify normal shell terminals running npm or git as codex', () => {
    // A regular terminal running npm run dev or touching files mentioning codex
    recordTerminalOutput('shell-term-npm', '> kite-code@0.1.41 dev\n> vite\n\n  VITE v6.0.7  ready in 324 ms\n  ➜  Local:   http://localhost:1420/\n  ➜  Network: use --host to expose\n', {
      engine: 'powershell',
    });
    // Even if output mentions file path containing codex or codecs
    recordTerminalOutput('shell-term-npm', 'transforming (42) src/quota/codex.rs\ncompiling video codecs module\n', {
      engine: 'powershell',
    });

    // An actual OpenAI Codex CLI banner MUST be required to classify as codex
    recordTerminalOutput('real-codex-cli', '  >_ OpenAI Codex (v0.164.0)\n     loading\n\n› Ask Codex to do anything\n', {
      engine: 'powershell',
    });
  });

  it('differentiates normal ready prompts from genuine question or permission prompts', () => {
    // Normal ready prompts -> NOT blocked
    expect(isBlockedOnQuestionOrApproval('> ')).toBe(false);
    expect(isBlockedOnQuestionOrApproval('❯ ')).toBe(false);
    expect(isBlockedOnQuestionOrApproval('$ ')).toBe(false);
    expect(isBlockedOnQuestionOrApproval('What would you like to build?\n> ')).toBe(false);
    expect(isBlockedOnQuestionOrApproval('What should we work on next?')).toBe(false);

    // Question / confirmation prompts -> BLOCKED
    expect(isBlockedOnQuestionOrApproval('Apply this change? (y/n)')).toBe(true);
    expect(isBlockedOnQuestionOrApproval('Proceed with execution? [y/N]')).toBe(true);
    expect(isBlockedOnQuestionOrApproval('Approval required before running command.')).toBe(true);
    expect(isBlockedOnQuestionOrApproval('Allow once or deny?')).toBe(true);
    expect(isBlockedOnQuestionOrApproval('Do you want to continue?')).toBe(true);
  });

  it('caps exitedSessionIds at 128 entries with FIFO eviction', () => {
    expect(MAX_TERMINAL_REGISTRY_HISTORY).toBe(128);

    const total = 140;
    const prefix = 'fifo-exit-cap-';
    for (let i = 0; i < total; i += 1) {
      markTerminalExited(`${prefix}${i}`);
    }

    const counts = getTerminalRegistryHistoryCounts();
    expect(counts.exitedSessionIds).toBe(128);

    // Oldest entries (0..11) were evicted by FIFO so output for fifo-exit-cap-0 is accepted again.
    recordTerminalOutput(`${prefix}0`, 'OpenCode v0.2.0\n❯ ', { engine: 'open-code' });
    expect(getActiveAgentTerminals().some((t) => t.sessionId === `${prefix}0`)).toBe(true);

    // Most recent entries (12..139) remain marked exited and ignore output.
    recordTerminalOutput(`${prefix}139`, 'OpenCode v0.2.0\n❯ ', { engine: 'open-code' });
    expect(getActiveAgentTerminals().some((t) => t.sessionId === `${prefix}139`)).toBe(false);
    expect(isTerminalReadyForInput(`${prefix}139`)).toBe(false);

    // Clean up resurrected test session
    markTerminalExited(`${prefix}0`);
    resetTerminalExitStatus(`${prefix}0`);
  });

  it('caps lastPublishedPresence at 128 entries with FIFO eviction', () => {
    const prevTauriInternals = (window as any).__TAURI_INTERNALS__;
    (window as any).__TAURI_INTERNALS__ = {};
    const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockResolvedValue(undefined as never);

    try {
      const prefix = 'fifo-pres-cap-';
      for (let i = 0; i < 129; i += 1) {
        registerSpawnedTerminal(`${prefix}${i}`, { engine: 'open-code' });
      }

      const counts = getTerminalRegistryHistoryCounts();
      expect(counts.lastPublishedPresence).toBe(128);

      invokeSpy.mockClear();

      // fifo-pres-cap-1 is still cached with state 'idle', so re-registering 'idle' does not re-publish.
      registerSpawnedTerminal(`${prefix}1`, { engine: 'open-code' });
      const retainedCalls = invokeSpy.mock.calls.filter(
        ([cmd, args]: any[]) => cmd === 'dispatch_publish' && args?.address === `session:${prefix}1`
      );
      expect(retainedCalls).toHaveLength(0);

      // fifo-pres-cap-0 was evicted by FIFO, so publishing 'idle' emits dispatch_publish again.
      registerSpawnedTerminal(`${prefix}0`, { engine: 'open-code' });
      const evictedCalls = invokeSpy.mock.calls.filter(
        ([cmd, args]: any[]) => cmd === 'dispatch_publish' && args?.address === `session:${prefix}0`
      );
      expect(evictedCalls).toHaveLength(1);

      for (let i = 0; i < 129; i += 1) {
        markTerminalExited(`${prefix}${i}`);
      }
    } finally {
      if (prevTauriInternals === undefined) {
        delete (window as any).__TAURI_INTERNALS__;
      } else {
        (window as any).__TAURI_INTERNALS__ = prevTauriInternals;
      }
      invokeSpy.mockRestore();
    }
  });

  it('tracks agent turn submission -> working -> done on closing prompt and clears to idle via markTerminalRead', () => {
    vi.useFakeTimers();
    try {
      const sid = 'agent-turn-done-test';
      registerSpawnedTerminal(sid, { engine: 'claude-code', who: 'Claude Code', workspaceId: 'ws-1' });
      recordTerminalOutput(sid, 'Welcome to Claude Code\n❯ ', { engine: 'claude-code', workspaceId: 'ws-1' });

      // Fresh boot at prompt is idle (not waitingForYou / blocked)
      expect(getActiveAgentTerminals().find((t) => t.sessionId === sid)?.state).toBe('idle');

      // Submitting user input enters working even if output has no magic keywords
      markTerminalInputSubmitted(sid, { engine: 'claude-code', workspaceId: 'ws-1' });
      expect(getActiveAgentTerminals().find((t) => t.sessionId === sid)?.state).toBe('working');

      // Agent replies cleanly and returns to prompt
      recordTerminalOutput(sid, 'Updated auth middleware and fixed the edge case.\n❯ ', {
        engine: 'claude-code',
        workspaceId: 'ws-1',
      });
      vi.advanceTimersByTime(2200);

      // Settles into 'done' (solid green unread dot), NOT 'waitingForYou'
      expect(getActiveAgentTerminals().find((t) => t.sessionId === sid)?.state).toBe('done');

      // Focusing/reading the terminal clears 'done' -> 'idle'
      expect(markTerminalRead(sid)).toBe(true);
      expect(getActiveAgentTerminals().find((t) => t.sessionId === sid)?.state).toBe('idle');
      expect(markTerminalRead(sid)).toBe(false);

      // Real confirmation prompt settles into 'waitingForYou'
      markTerminalInputSubmitted(sid, { engine: 'claude-code', workspaceId: 'ws-1' });
      recordTerminalOutput(sid, 'Apply database migration now? (y/n)', {
        engine: 'claude-code',
        workspaceId: 'ws-1',
      });
      vi.advanceTimersByTime(2200);
      expect(getActiveAgentTerminals().find((t) => t.sessionId === sid)?.state).toBe('waitingForYou');

      // Plain shells stay ignored by markTerminalInputSubmitted
      const shellSid = 'plain-shell-test';
      markTerminalInputSubmitted(shellSid, { engine: 'powershell', workspaceId: 'ws-1' });
      expect(getActiveAgentTerminals().find((t) => t.sessionId === shellSid)).toBeUndefined();

      markTerminalExited(sid);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never promotes plain shells running interactive TUI menus like gentle-ai or emits working/done/waitingForYou states', () => {
    vi.useFakeTimers();
    const updates: Array<{ sessionId: string; engine: string; state: string; latestLine: string | null }> = [];
    const onUpdate = (e: Event) => {
      const d = (e as CustomEvent).detail;
      if (d?.sessionId === 'ps-gentle-ai' || d?.sessionId === 'omitted-engine-shell') {
        updates.push({
          sessionId: d.sessionId,
          engine: d.engine,
          state: d.state,
          latestLine: d.latestLine ?? null,
        });
      }
    };
    window.addEventListener('kite:terminal-agent-update', onUpdate);

    try {
      const sid = 'ps-gentle-ai';
      recordTerminalOutput(
        sid,
        [
          'Gentle AI CLI v1.4.0',
          'Select agents to configure?',
          '  [x] Claude Code',
          '  [ ] OpenCode',
          '  [ ] Google Gemini',
          '  [ ] Cursor Agent',
          '⠋ Installing selected components...',
          '↑/↓ navigate • space toggle • enter confirm',
        ].join('\n'),
        { engine: 'powershell', workspaceId: 'ws-1' },
      );

      markTerminalInputSubmitted(sid, { engine: 'powershell', workspaceId: 'ws-1' });
      recordTerminalOutput(
        sid,
        'Choose installation scope?\n> Global configuration\n  Project configuration\nSelect an option',
        { engine: 'powershell', workspaceId: 'ws-1' },
      );

      vi.advanceTimersByTime(2500);

      const tracked = getActiveAgentTerminals().find((t) => t.sessionId === sid);
      expect(tracked?.engine).toBe('powershell');
      expect(tracked?.state).toBe('idle');
      expect(updates.filter((u) => u.state !== 'idle' && u.state !== 'exited')).toHaveLength(0);

      // Omitted/empty engine on non-agent shell output falls back to 'terminal', never 'antigravity'
      recordTerminalOutput('omitted-engine-shell', 'PS C:\\repo> dir\nAGENTS.md\nClaude Code notes\n');
      vi.advanceTimersByTime(2500);
      const omittedTracked = getActiveAgentTerminals().find((t) => t.sessionId === 'omitted-engine-shell');
      expect(omittedTracked?.engine).toBe('terminal');
      expect(omittedTracked?.state).toBe('idle');
    } finally {
      window.removeEventListener('kite:terminal-agent-update', onUpdate);
      markTerminalExited('ps-gentle-ai');
      markTerminalExited('omitted-engine-shell');
      vi.useRealTimers();
    }
  });

  it('in Tauri runtime, gates plain-shell agent promotion on Rust probe_terminal_child_agent and demotes on exit', async () => {
    const prevTauriInternals = (window as any).__TAURI_INTERNALS__;
    (window as any).__TAURI_INTERNALS__ = {};
    let probeEngine: string | null = null;
    const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd: string) => {
      if (cmd === 'probe_terminal_child_agent') {
        return { found: true, isPlainShell: true, activeEngine: probeEngine } as never;
      }
      return undefined as never;
    });

    const sid = 'tauri-probe-shell';
    try {
      // Even a strict CLI banner string inside powershell does NOT promote when no child agent process exists
      recordTerminalOutput(sid, 'OpenCode v0.2.0\nReading configuration...\n', {
        engine: 'powershell',
        workspaceId: 'ws-1',
      });
      await Promise.resolve();
      await Promise.resolve();

      expect(invokeSpy).toHaveBeenCalledWith('probe_terminal_child_agent', { sessionId: sid });
      expect(getActiveAgentTerminals().find((t) => t.sessionId === sid)?.engine).toBe('powershell');

      // When Rust confirms an actual child agent process is running, it promotes
      probeEngine = 'claude-code';
      recordTerminalOutput(sid, 'Welcome to Claude Code v1.0.0\n❯ ', {
        engine: 'powershell',
        workspaceId: 'ws-1',
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(getActiveAgentTerminals().find((t) => t.sessionId === sid)?.engine).toBe('claude-code');

      // When the child agent exits and PowerShell prompt returns, probe demotes back to powershell idle
      probeEngine = null;
      recordTerminalOutput(sid, 'PS C:\\Users\\Dev> ', {
        engine: 'powershell',
        workspaceId: 'ws-1',
      });
      await Promise.resolve();
      await Promise.resolve();
      const demoted = getActiveAgentTerminals().find((t) => t.sessionId === sid);
      expect(demoted?.engine).toBe('powershell');
      expect(demoted?.state).toBe('idle');
    } finally {
      markTerminalExited(sid);
      if (prevTauriInternals === undefined) {
        delete (window as any).__TAURI_INTERNALS__;
      } else {
        (window as any).__TAURI_INTERNALS__ = prevTauriInternals;
      }
      invokeSpy.mockRestore();
    }
  });
});
