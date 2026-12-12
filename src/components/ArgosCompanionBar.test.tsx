import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../lib/i18n/core';
import { ArgosCompanionBar } from './ArgosCompanionBar';
import { ArgosStripHost } from './ArgosStrip';
import { voiceSessionStore } from '../lib/operator/voice/voiceSessionStore';
import { ttsNarrator } from '../lib/operator/ttsNarrator';
import * as operatorIndex from '../lib/operator';
import * as ipc from '../lib/ipc';
import { DEFAULT_OPERATOR_CONFIG, saveOperatorConfig } from '../lib/operator/operatorConfig';
import {
  acquireVoiceHostClaim,
  COMPANION_GLOBAL_HOTKEY_EVENT,
  getActiveVoiceHostClaim,
  resetCompanionTransferForTests,
} from '../lib/operator/voice/companionTransfer';
import { ctxClient } from '../lib/operator/context/ctxClient';

vi.mock('./ZedOrb', () => ({
  ZedOrb: () => <div data-testid="zed-orb" />,
}));

vi.mock('../lib/operator/ttsNarrator', () => ({
  ttsNarrator: {
    stop: vi.fn(),
    speak: vi.fn(),
    isMuted: vi.fn().mockReturnValue(false),
    toggleMute: vi.fn().mockReturnValue(true),
    onStateChange: vi.fn().mockReturnValue(() => {}),
  },
}));

describe('ArgosCompanionBar — Component Unit Tests', () => {
  beforeEach(() => {
    voiceSessionStore.stopSession();
    voiceSessionStore.setMicMuted(false);
    voiceSessionStore.setSpeakerMuted(false);
    voiceSessionStore.clearDraftProposal();
    voiceSessionStore.registerTextTurnExecutor(null);
    ctxClient.resetForTests();
    resetCompanionTransferForTests();
    localStorage.clear();
    resetAppLocaleForTests('es');
    vi.clearAllMocks();
  });

  afterEach(() => {
    voiceSessionStore.stopSession();
    voiceSessionStore.clearThreadVoiceTurns('thr-companion-fallback');
    voiceSessionStore.clearThreadVoiceTurns('thr-companion-host');
    voiceSessionStore.registerTextTurnExecutor(null);
    vi.restoreAllMocks();
    localStorage.clear();
    resetAppLocaleForTests();
  });

  it('renders floating companion bar with semantic radii/heights when open and hides when closed', () => {
    const { rerender } = render(<ArgosCompanionBar open={false} />);
    expect(screen.queryByTestId('argos-companion-bar')).not.toBeInTheDocument();

    voiceSessionStore.startSession('thread-bar-1', 'orb');
    rerender(<ArgosCompanionBar open={true} threadId="thread-bar-1" />);

    const bar = screen.getByTestId('argos-companion-bar');
    expect(bar).toBeInTheDocument();
    expect(bar).toHaveClass('rounded-dialog');
    expect(screen.getByTestId('argos-companion-status')).toHaveTextContent('Argos · En vivo');
    act(() => {
      setAppLocale('en');
    });
    expect(screen.getByTestId('argos-companion-status')).toHaveTextContent('Argos · Live');
    act(() => {
      setAppLocale('es');
    });
    expect(screen.getByTestId('argos-companion-waveform').children).toHaveLength(5);
    expect(screen.getByTestId('argos-companion-attach-context-btn')).toHaveClass(
      'h-7',
      'rounded-control'
    );
    expect(screen.getByTestId('argos-companion-input')).toHaveClass('h-8', 'rounded-control');
    expect(screen.getByTestId('argos-companion-end-btn')).toHaveClass('h-8', 'rounded-pill');
  });

  it('reflects confirmation and muted states truthfully in status pill', () => {
    voiceSessionStore.startSession('thread-bar-2', 'orb');
    render(<ArgosCompanionBar open={true} threadId="thread-bar-2" />);

    act(() => {
      voiceSessionStore.setDraftProposal('thread-bar-2', {
        proposalId: 'prop-1',
        status: 'awaiting_confirmation',
        targetKind: 'subagent',
        title: 'Ejecutar tests',
        taskBrief: 'Correr vitest',
        revision: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    });
    expect(screen.getByTestId('argos-companion-status')).toHaveTextContent(
      'Esperando tu confirmación…'
    );

    act(() => {
      voiceSessionStore.setMicMuted(true);
    });
    expect(screen.getByTestId('argos-companion-status')).toHaveTextContent('Micrófono en pausa');
  });

  it('toggles mic and speaker mutes and stops TTS on speaker mute', () => {
    voiceSessionStore.startSession('thread-bar-3', 'orb');
    render(<ArgosCompanionBar open={true} threadId="thread-bar-3" />);

    const micBtn = screen.getByTestId('argos-companion-mic-btn');
    fireEvent.click(micBtn);
    expect(voiceSessionStore.getSnapshot().micMuted).toBe(true);
    expect(micBtn).toHaveAttribute('aria-pressed', 'true');

    const speakerBtn = screen.getByTestId('argos-companion-speaker-btn');
    fireEvent.click(speakerBtn);
    expect(voiceSessionStore.getSnapshot().speakerMuted).toBe(true);
    expect(speakerBtn).toHaveAttribute('aria-pressed', 'true');
    expect(ttsNarrator.stop).toHaveBeenCalledTimes(1);
  });

  it('attaches visual context snapshot with 1 click and submits hybrid text input', async () => {
    document.title = 'ArgosWorkspace · Code';
    voiceSessionStore.startSession('thread-bar-4', 'orb');
    const onSendText = vi.fn();

    render(
      <ArgosCompanionBar
        open={true}
        threadId="thread-bar-4"
        onSendText={onSendText}
      />
    );

    fireEvent.click(screen.getByTestId('argos-companion-attach-context-btn'));

    const badge = await screen.findByTestId('argos-companion-context-badge');
    expect(badge).toHaveTextContent('ArgosWorkspace · Code');
    expect(badge).toHaveClass('h-7', 'rounded-control');

    const input = screen.getByTestId('argos-companion-input');
    fireEvent.change(input, { target: { value: 'Revisa este archivo' } });
    fireEvent.submit(input.closest('form')!);

    await waitFor(() => {
      expect(onSendText).toHaveBeenCalledTimes(1);
    });
    expect(onSendText.mock.calls[0][0]).toBe('Revisa este archivo');
    expect(onSendText.mock.calls[0][1]?.activeTitle).toBe('ArgosWorkspace · Code');
    expect(screen.queryByTestId('argos-companion-context-badge')).not.toBeInTheDocument();
  });

  it('transfers live call to Thread and stops session + releases claim on Finalizar', () => {
    voiceSessionStore.startSession('thread-bar-5', 'orb');
    acquireVoiceHostClaim('win-companion-1', 'thread-bar-5', { surface: 'companion' });
    const onTransferToThread = vi.fn();
    const onEndSession = vi.fn();

    render(
      <ArgosCompanionBar
        open={true}
        threadId="thread-bar-5"
        windowId="win-companion-1"
        onTransferToThread={onTransferToThread}
        onEndSession={onEndSession}
      />
    );

    fireEvent.click(screen.getByTestId('argos-companion-transfer-btn'));
    expect(voiceSessionStore.getSnapshot().activeSurface).toBe('thread');
    expect(getActiveVoiceHostClaim()?.surface).toBe('thread');
    expect(onTransferToThread).toHaveBeenCalledWith('thread-bar-5');

    fireEvent.click(screen.getByTestId('argos-companion-end-btn'));
    expect(ttsNarrator.stop).toHaveBeenCalled();
    expect(voiceSessionStore.getSnapshot().phase).toBe('inactive');
    expect(getActiveVoiceHostClaim()).toBeNull();
    expect(onEndSession).toHaveBeenCalledTimes(1);
  });

  it('toggles companion bar on Alt+Space and ignores IME composition events', () => {
    const onOpenChange = vi.fn();
    render(<ArgosCompanionBar defaultOpen={false} onOpenChange={onOpenChange} />);

    expect(screen.queryByTestId('argos-companion-bar')).not.toBeInTheDocument();

    // IME composition should NOT toggle
    fireEvent.keyDown(window, {
      key: ' ',
      code: 'Space',
      altKey: true,
      isComposing: true,
      keyCode: 229,
    });
    expect(screen.queryByTestId('argos-companion-bar')).not.toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();

    // Real Alt+Space opens the bar
    fireEvent.keyDown(window, {
      key: ' ',
      code: 'Space',
      altKey: true,
    });
    expect(screen.getByTestId('argos-companion-bar')).toBeInTheDocument();
    expect(onOpenChange).toHaveBeenCalledWith(true);

    // Second Alt+Space closes the bar
    fireEvent.keyDown(window, {
      key: ' ',
      code: 'Space',
      altKey: true,
    });
    expect(screen.queryByTestId('argos-companion-bar')).not.toBeInTheDocument();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('summons companion bar with enriched context on OS global hotkey event while preserving VoiceHostSingletonClaim', async () => {
    document.title = 'Code · window.rs';
    acquireVoiceHostClaim('win-main', 'thread-os-1', { surface: 'orb' });
    const onOpenChange = vi.fn();

    render(
      <ArgosCompanionBar
        defaultOpen={false}
        onOpenChange={onOpenChange}
        threadId="thread-os-1"
        windowId="win-main"
      />
    );

    act(() => {
      window.dispatchEvent(
        new CustomEvent(COMPANION_GLOBAL_HOTKEY_EVENT, {
          detail: { shortcut: 'Alt+Space', source: 'os-global-hotkey' },
        })
      );
    });

    expect(await screen.findByTestId('argos-companion-bar')).toBeInTheDocument();
    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(await screen.findByTestId('argos-companion-context-badge')).toBeInTheDocument();
    expect(getActiveVoiceHostClaim()?.windowId).toBe('win-main');
  });

  it('S3/T8: provides safe fallback via runOperatorTurn when no textTurnExecutor is registered and recovers cleanly on errors', async () => {
    const runSpy = vi
      .spyOn(operatorIndex, 'runOperatorTurn')
      .mockResolvedValueOnce({
        turnId: 'comp-fb-1',
        plan: { strategy: 'llm', actions: [] },
        receipts: [],
        reply: 'Fallback completado en workspace.',
        overallSuccess: true,
        durationMs: 95,
        strategy: 'llm',
      } as any)
      .mockRejectedValueOnce(new Error('Fallo temporal de red'));

    render(
      <ArgosCompanionBar
        open={true}
        threadId="thr-companion-fallback"
        workspaceId="ws-kite"
      />
    );

    const input = screen.getByTestId('argos-companion-input');
    fireEvent.change(input, { target: { value: 'Revisa el estado' } });
    fireEvent.submit(input.closest('form')!);

    await waitFor(() => {
      expect(runSpy).toHaveBeenCalledWith(
        'Revisa el estado',
        expect.objectContaining({
          source: 'texto',
          workspaceId: 'ws-kite',
          mode: 'thread',
          ttsEnabled: false,
        })
      );
      expect(screen.getByTestId('argos-companion-feedback')).toHaveTextContent(
        'Fallback completado en workspace.'
      );
    });

    const turns = voiceSessionStore.getThreadVoiceTurns('thr-companion-fallback');
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({
      turnId: 'comp-fb-1',
      userPrompt: 'Revisa el estado',
      reply: 'Fallback completado en workspace.',
      source: 'texto',
    });

    // Second submission errors cleanly without throwing or locking submit state
    fireEvent.change(input, { target: { value: 'Otro intento' } });
    fireEvent.submit(input.closest('form')!);

    await waitFor(() => {
      expect(screen.getByTestId('argos-companion-feedback')).toHaveTextContent(
        'Fallo temporal de red'
      );
    });
    expect(screen.getByTestId('argos-companion-send-btn')).toHaveTextContent('Enviar');
  });

  it('S3/T8: mounts ArgosStripHost in background when companionBarOpen is true and routes Companion text through Realtime when live', async () => {
    saveOperatorConfig({
      ...DEFAULT_OPERATOR_CONFIG,
      voiceTransportMode: 'realtime',
      realtimeProvider: 'openai',
      openaiRealtimeApiKey: 'sk-comp-test',
    });
    const tauriSpy = vi.spyOn(ipc, 'isTauriEnvironment').mockReturnValue(true);
    const flatSpy = vi.spyOn(ipc, 'invokeFlatCommand').mockImplementation(async (cmd: string) => {
      if (cmd === 'voice_realtime_connect') {
        return { ok: true, connected: true, provider: 'openai', inputSampleRate: 24000 };
      }
      return { ok: true };
    });
    const runSpy = vi.spyOn(operatorIndex, 'runOperatorTurn');

    try {
      voiceSessionStore.startSession('thr-companion-host', 'orb');
      const companionBarOpen = true;
      render(
        <>
          <ArgosStripHost
            workspaceId="ws-kite"
            companionOpen={companionBarOpen}
            call={{ isActive: false, status: 'connected', toolCalls: [] }}
          />
          <ArgosCompanionBar
            open={companionBarOpen}
            threadId="thr-companion-host"
            workspaceId="ws-kite"
          />
        </>
      );

      // ArgosStripHost mounted ArgosStrip in background and registered textTurnExecutor
      const zedCard = screen.getByTestId('zed-card');
      expect(zedCard).toBeInTheDocument();
      expect(zedCard).toHaveStyle({ display: 'none' });
      expect(voiceSessionStore.hasTextTurnExecutor()).toBe(true);

      await waitFor(() => {
        expect(flatSpy).toHaveBeenCalledWith(
          'voice_realtime_connect',
          expect.objectContaining({ provider: 'openai' })
        );
      });

      const input = screen.getByTestId('argos-companion-input');
      fireEvent.change(input, { target: { value: 'Comprueba la build actual' } });
      await act(async () => {
        fireEvent.submit(input.closest('form')!);
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(flatSpy).toHaveBeenCalledWith('voice_realtime_send_text', {
          text: 'Comprueba la build actual',
          role: 'user',
          respond: true,
        });
      });
      expect(runSpy).not.toHaveBeenCalled();
    } finally {
      tauriSpy.mockRestore();
      flatSpy.mockRestore();
      runSpy.mockRestore();
    }
  });

  it('S8/T9: ships semantic fixed-position CSS above StageBackdrop and applies dialog radius token', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const pathSpecifier = ['node', 'path'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const path = (await import(/* @vite-ignore */ pathSpecifier)) as {
      resolve: (...segments: string[]) => string;
    };
    const cwd = (globalThis as unknown as { process: { cwd: () => string } }).process.cwd();

    const css = fs.readFileSync(path.resolve(cwd, 'src/components/argosCompanionBar.css'), 'utf8');
    expect(css).toMatch(/\.argos-companion-bar\s*\{[\s\S]*?position:\s*fixed;/);
    const zMatch = css.match(/\.argos-companion-bar\s*\{[\s\S]*?z-index:\s*(\d+);/);
    expect(zMatch).not.toBeNull();
    expect(Number(zMatch?.[1])).toBeGreaterThanOrEqual(9000);
    expect(css).toMatch(/\.argos-companion-bar\s*\{[\s\S]*?var\(--dialog-radius/);
  });

  it('S8/T9: closes on Escape (ignoring IME composition), closes non-destructively via Close button, focuses input, and renders initialSnapshot', () => {
    voiceSessionStore.startSession('thread-bar-close', 'orb');
    acquireVoiceHostClaim('win-companion-close', 'thread-bar-close', { surface: 'companion' });
    const onOpenChange = vi.fn();

    const { rerender } = render(
      <ArgosCompanionBar
        defaultOpen={true}
        enableGlobalHotkey={false}
        onOpenChange={onOpenChange}
        threadId="thread-bar-close"
        windowId="win-companion-close"
        initialSnapshot={{
          activeTitle: 'Code · ArgosCompanionBar.tsx',
          activeSurface: 'companion',
          activeView: 'code',
          activeFilePath: 'src/components/ArgosCompanionBar.tsx',
          selectedDiffPath: null,
          activeAgentId: null,
          selectedText: '',
          focusedElementLabel: 'editor',
          boundThreadId: 'thread-bar-close',
          timestamp: Date.now(),
          estimatedTokens: 20,
          summaryText: 'Vista: Code · ArgosCompanionBar.tsx | Superficie: companion | Modo: code',
        }}
      />
    );

    expect(screen.getByTestId('argos-companion-input')).toHaveFocus();
    expect(screen.getByTestId('argos-companion-context-badge')).toHaveTextContent(
      'Code · ArgosCompanionBar.tsx'
    );

    // Clicking non-destructive Close button hides the bar WITHOUT stopping the live voice session
    fireEvent.click(screen.getByTestId('argos-companion-close-btn'));
    expect(screen.queryByTestId('argos-companion-bar')).not.toBeInTheDocument();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(voiceSessionStore.getSnapshot().phase).not.toBe('inactive');
    expect(getActiveVoiceHostClaim()?.windowId).toBe('win-companion-close');
    expect(ttsNarrator.stop).not.toHaveBeenCalled();

    // Controlled mode Escape test: ignores IME composition, closes on real Escape
    const controlledOnOpenChange = vi.fn();
    rerender(
      <ArgosCompanionBar
        open={true}
        enableGlobalHotkey={false}
        onOpenChange={controlledOnOpenChange}
        threadId="thread-bar-close"
        windowId="win-companion-close"
      />
    );
    fireEvent.keyDown(window, {
      key: 'Escape',
      code: 'Escape',
      isComposing: true,
      keyCode: 229,
    });
    expect(controlledOnOpenChange).not.toHaveBeenCalled();

    fireEvent.keyDown(window, {
      key: 'Escape',
      code: 'Escape',
    });
    expect(controlledOnOpenChange).toHaveBeenCalledWith(false);
    expect(voiceSessionStore.getSnapshot().phase).not.toBe('inactive');
  });
});
