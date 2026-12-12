import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  acquireBrowserOcclusion,
  getActiveBrowserCutouts,
  isBrowserGloballyOccluded,
  releaseBrowserCutout,
  releaseBrowserOcclusion,
  resetBrowserOcclusionForTests,
  upsertBrowserCutout,
} from './browserOcclusion';

const { mockSetBrowserGlobalOcclusion } = vi.hoisted(() => ({
  mockSetBrowserGlobalOcclusion: vi.fn(async () => ({
    ok: true,
    occluded: false,
    affected: 0,
  })),
}));

vi.mock('./ipc/browser', () => ({
  setBrowserGlobalOcclusion: mockSetBrowserGlobalOcclusion,
}));

describe('browserOcclusion ref-counted store', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetBrowserOcclusionForTests();
  });

  it('transitions native occlusion on 0->1 and 1->0 without redundant IPC calls', () => {
    expect(isBrowserGloballyOccluded()).toBe(false);

    const releaseFirst = acquireBrowserOcclusion('popover-1');
    expect(isBrowserGloballyOccluded()).toBe(true);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenCalledTimes(1);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenLastCalledWith(true);

    acquireBrowserOcclusion('popover-2');
    expect(isBrowserGloballyOccluded()).toBe(true);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenCalledTimes(1);

    releaseFirst();
    expect(isBrowserGloballyOccluded()).toBe(true);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenCalledTimes(1);

    releaseBrowserOcclusion('popover-2');
    expect(isBrowserGloballyOccluded()).toBe(false);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenCalledTimes(2);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenLastCalledWith(false);
  });

  it('syncs rect-aware cutouts without toggling global freeze and dedups identical rects', () => {
    const releaseA = upsertBrowserCutout('menu-a', {
      x: 720.4,
      y: 44.6,
      width: 240.2,
      height: 180.4,
      radius: 12,
    });
    expect(isBrowserGloballyOccluded()).toBe(false);
    expect(getActiveBrowserCutouts()).toEqual([
      { x: 720, y: 45, width: 240, height: 180, radius: 12 },
    ]);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenCalledTimes(1);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenLastCalledWith(false, [
      { x: 720, y: 45, width: 240, height: 180, radius: 12 },
    ]);

    // Identical rounded rect does not re-emit IPC.
    upsertBrowserCutout('menu-a', {
      x: 720.1,
      y: 44.9,
      width: 240.4,
      height: 180.1,
      radius: 12,
    });
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenCalledTimes(1);

    // Zero-sized rect releases the cutout cleanly.
    upsertBrowserCutout('menu-a', { x: 0, y: 0, width: 0, height: 0, radius: 12 });
    expect(getActiveBrowserCutouts()).toEqual([]);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenCalledTimes(2);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenLastCalledWith(false, []);

    releaseA();
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenCalledTimes(2);
  });

  it('gives full-screen occlusion precedence over active cutouts and restores cutouts afterward', () => {
    upsertBrowserCutout('resource-popover', {
      x: 900,
      y: 44,
      width: 320,
      height: 260,
      radius: 14,
    });
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenLastCalledWith(false, [
      { x: 900, y: 44, width: 320, height: 260, radius: 14 },
    ]);

    const releaseModal = acquireBrowserOcclusion('settings-modal');
    expect(isBrowserGloballyOccluded()).toBe(true);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenLastCalledWith(true, []);

    releaseModal();
    expect(isBrowserGloballyOccluded()).toBe(false);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenLastCalledWith(false, [
      { x: 900, y: 44, width: 320, height: 260, radius: 14 },
    ]);

    releaseBrowserCutout('resource-popover');
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenLastCalledWith(false, []);
  });
});
