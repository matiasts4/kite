// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getActiveBrowserCutouts,
  isBrowserGloballyOccluded,
  resetBrowserOcclusionForTests,
} from './browserOcclusion';
import { createAutoBrowserOverlayCoordinator } from './browserAutoOverlayCutouts';

vi.mock('./ipc/browser', () => ({
  setBrowserGlobalOcclusion: vi.fn(async () => ({ ok: true, occluded: false, affected: 0 })),
}));

function mockRect(el: HTMLElement, rect: { left: number; top: number; width: number; height: number }) {
  el.getBoundingClientRect = () =>
    ({
      x: rect.left,
      y: rect.top,
      left: rect.left,
      top: rect.top,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      width: rect.width,
      height: rect.height,
      toJSON: () => ({}),
    }) as DOMRect;
}

describe('browserAutoOverlayCutouts', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    resetBrowserOcclusionForTests();
  });

  afterEach(() => {
    document.body.innerHTML = '';
    resetBrowserOcclusionForTests();
  });

  it('registers zero cutouts when no browser native stage is mounted', () => {
    const toast = document.createElement('div');
    toast.className = 'kite-toast';
    mockRect(toast, { left: 400, top: 100, width: 220, height: 60 });
    document.body.appendChild(toast);

    const coord = createAutoBrowserOverlayCoordinator();
    expect(getActiveBrowserCutouts()).toHaveLength(0);
    expect(isBrowserGloballyOccluded()).toBe(false);
    coord.dispose();
  });

  it('automatically cuts out floating menus, toasts, and popovers intersecting the browser stage and cleans up on unmount', () => {
    const stage = document.createElement('div');
    stage.setAttribute('data-browser-native-stage', 'true');
    mockRect(stage, { left: 300, top: 80, width: 900, height: 640 });
    document.body.appendChild(stage);

    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    menu.style.borderTopLeftRadius = '12px';
    mockRect(menu, { left: 500, top: 120, width: 200, height: 150 });
    document.body.appendChild(menu);

    // Non-overlapping element on the far left sidebar should NOT create a cutout
    const sidebarTooltip = document.createElement('div');
    sidebarTooltip.setAttribute('role', 'tooltip');
    mockRect(sidebarTooltip, { left: 10, top: 120, width: 120, height: 30 });
    document.body.appendChild(sidebarTooltip);

    const coord = createAutoBrowserOverlayCoordinator();
    const cutouts = getActiveBrowserCutouts();
    expect(cutouts).toHaveLength(1);
    expect(cutouts[0]).toEqual({
      x: 498,
      y: 118,
      width: 204,
      height: 154,
      radius: 12,
    });

    // Unmounting the menu immediately clears its cutout
    menu.remove();
    coord.syncNow();
    expect(getActiveBrowserCutouts()).toHaveLength(0);
    coord.dispose();
  });

  it('acquires full occlusion automatically for large aria-modal dialogs and releases when closed', () => {
    const stage = document.createElement('div');
    stage.setAttribute('data-browser-native-stage', 'true');
    mockRect(stage, { left: 300, top: 80, width: 900, height: 640 });
    document.body.appendChild(stage);

    const modal = document.createElement('div');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    mockRect(modal, { left: 100, top: 50, width: 900, height: 650 });
    document.body.appendChild(modal);

    const coord = createAutoBrowserOverlayCoordinator();
    expect(isBrowserGloballyOccluded()).toBe(true);

    modal.remove();
    coord.syncNow();
    expect(isBrowserGloballyOccluded()).toBe(false);
    coord.dispose();
  });
});
