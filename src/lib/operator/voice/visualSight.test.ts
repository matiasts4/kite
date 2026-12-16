import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  captureInternalVisualSight,
  FrameDiffGate,
  isVisualSightCue,
  resetVisualSightGateForTests,
} from './visualSight';
import * as ipc from '../../ipc';

vi.mock('../../ipc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../ipc')>();
  return {
    ...actual,
    isTauriEnvironment: vi.fn(() => true),
    invokeFlatCommand: vi.fn(async () => ({ ok: false })),
  };
});

describe('On-Demand Diff-Gated Visual Sight (S4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetVisualSightGateForTests();
  });

  it('matches Spanish and English visual cues while rejecting non-visual UI commands', () => {
    expect(isVisualSightCue('¿Por qué se ve feo este botón en pantalla?')).toBe(true);
    expect(isVisualSightCue('Mira esto, se superpone el modal')).toBe(true);
    expect(isVisualSightCue('¿Qué error muestra el browser?')).toBe(true);
    expect(isVisualSightCue("Look at this, why does it look broken?")).toBe(true);

    expect(isVisualSightCue('abre diffs')).toBe(false);
    expect(isVisualSightCue('oculta el dock')).toBe(false);
    expect(isVisualSightCue('divide este hilo')).toBe(false);
    expect(isVisualSightCue('lanza los tests de rust')).toBe(false);
  });

  it('deduplicates identical frames and enforces active/idle pacing intervals', () => {
    const gate = new FrameDiffGate({ activeIntervalMs: 1000, idleIntervalMs: 3000 });

    expect(gate.evaluate('frame-A-bytes', { now: 1000, active: true }).allow).toBe(true);
    expect(gate.evaluate('frame-A-bytes', { now: 2500, active: true })).toMatchObject({
      allow: false,
      reason: 'duplicate',
    });
    expect(gate.evaluate('frame-B-bytes', { now: 1500, active: true })).toMatchObject({
      allow: false,
      reason: 'throttled',
    });
    expect(gate.evaluate('frame-B-bytes', { now: 2100, active: true }).allow).toBe(true);
    expect(gate.evaluate('frame-C-bytes', { now: 4000, active: false })).toMatchObject({
      allow: false,
      reason: 'throttled',
    });
    expect(gate.evaluate('frame-C-bytes', { now: 5200, active: false }).allow).toBe(true);
  });

  it('captures embedded Browser CDP JPEG on demand and skips duplicate uploads', async () => {
    vi.mocked(ipc.invokeFlatCommand).mockResolvedValueOnce({
      ok: true,
      unchanged: false,
      sha256: 'abc123',
      mimeType: 'image/jpeg',
      dataBase64: 'ZmFrZS1icm93c2VyLWpwZWc=',
      url: 'http://localhost:5173',
    });

    const first = await captureInternalVisualSight({
      stage: {
        workMode: 'chat',
        threadSurface: 'thread',
        activeOverlay: 'none',
        selectedThreadId: 't-1',
        selectedAgentId: null,
        openThreadIds: ['t-1'],
        focusedThreadId: 't-1',
        splitPaneCount: 1,
        rightDockVisible: true,
        rightDockScopeKey: 't-1',
        rightDockTabs: ['browser'],
        rightDockActiveTab: 'browser',
        browserUrl: 'http://localhost:5173',
        updatedAt: Date.now(),
      },
    });

    expect(first.ok).toBe(true);
    expect(first.source).toBe('browser_cdp');
    expect(first.imageJpegBase64).toBe('ZmFrZS1icm93c2VyLWpwZWc=');
    expect(ipc.invokeFlatCommand).toHaveBeenCalledWith(
      'browser_capture_visual_sight',
      expect.objectContaining({ quality: 70, dedup: true })
    );

    vi.mocked(ipc.invokeFlatCommand).mockResolvedValueOnce({
      ok: true,
      unchanged: true,
      sha256: 'abc123',
      url: 'http://localhost:5173',
    });

    const second = await captureInternalVisualSight({
      includeBrowserScreenshot: true,
    });
    expect(second.ok).toBe(true);
    expect(second.unchanged).toBe(true);
    expect(second.skippedByGate).toBe(true);
    expect(second.imageJpegBase64).toBeUndefined();
  });

  it('falls back to zero-pixel stage DOM digest when browser is not active', async () => {
    const res = await captureInternalVisualSight({
      stage: {
        workMode: 'chat',
        threadSurface: 'thread',
        activeOverlay: 'none',
        selectedThreadId: 't-1',
        selectedAgentId: null,
        openThreadIds: ['t-1'],
        focusedThreadId: 't-1',
        splitPaneCount: 1,
        rightDockVisible: false,
        rightDockScopeKey: null,
        rightDockTabs: [],
        rightDockActiveTab: null,
        browserUrl: null,
        updatedAt: Date.now(),
      },
    });

    expect(res.ok).toBe(true);
    expect(res.source).toBe('stage_dom');
    expect(res.imageJpegBase64).toBeUndefined();
    expect(ipc.invokeFlatCommand).not.toHaveBeenCalled();
  });
});
