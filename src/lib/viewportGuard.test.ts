import { afterEach, describe, expect, it } from 'vitest';
import {
  isViewportCollapsedOrHidden,
  readStableViewportWidth,
} from './viewportGuard';

describe('viewportGuard', () => {
  const origInnerWidth = window.innerWidth;
  const origInnerHeight = window.innerHeight;
  const origHiddenDesc = Object.getOwnPropertyDescriptor(document, 'hidden');
  const origVisDesc = Object.getOwnPropertyDescriptor(document, 'visibilityState');

  const setViewport = (width: number, height: number) => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: width,
    });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      writable: true,
      value: height,
    });
  };

  const setDocumentVisibility = (hidden: boolean, visibilityState: DocumentVisibilityState) => {
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => hidden,
    });
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibilityState,
    });
  };

  afterEach(() => {
    setViewport(origInnerWidth, origInnerHeight);
    if (origHiddenDesc) {
      Object.defineProperty(document, 'hidden', origHiddenDesc);
    } else {
      delete (document as unknown as Record<string, unknown>).hidden;
    }
    if (origVisDesc) {
      Object.defineProperty(document, 'visibilityState', origVisDesc);
    } else {
      delete (document as unknown as Record<string, unknown>).visibilityState;
    }
    document.documentElement.removeAttribute('data-window-state');
  });

  it('accepts visible normal and compact desktop viewports', () => {
    setDocumentVisibility(false, 'visible');
    document.documentElement.setAttribute('data-window-state', 'focused');

    for (const [w, h] of [
      [1920, 1040],
      [1366, 840],
      [960, 680],
      [820, 768],
      [560, 680],
    ]) {
      setViewport(w, h);
      expect(isViewportCollapsedOrHidden()).toBe(false);
      expect(readStableViewportWidth(1366)).toBe(w);
    }
  });

  it('treats zero, Win32 iconic minimized, hidden document, and minimized window state as transient', () => {
    setDocumentVisibility(false, 'visible');

    setViewport(0, 0);
    expect(isViewportCollapsedOrHidden()).toBe(true);
    expect(readStableViewportWidth(1366)).toBe(1366);

    setViewport(160, 28);
    expect(isViewportCollapsedOrHidden()).toBe(true);
    expect(readStableViewportWidth(1400)).toBe(1400);

    setViewport(1366, 840);
    document.documentElement.setAttribute('data-window-state', 'minimized');
    expect(isViewportCollapsedOrHidden()).toBe(true);
    expect(readStableViewportWidth(1400)).toBe(1400);

    document.documentElement.setAttribute('data-window-state', 'focused');
    setDocumentVisibility(true, 'hidden');
    expect(isViewportCollapsedOrHidden()).toBe(true);
    expect(readStableViewportWidth(1400)).toBe(1400);
  });
});
