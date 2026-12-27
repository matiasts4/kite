/**
 * Pure responsive device frame layout math for RightDock, narrow splits, and Center Workbench.
 * Supports both realistic scaled device bezels and space-maximizing frameless rendering.
 */

import type { MobileFrameMode } from '../../../lib/ipc/mobileEmulator';

export type MobileDeviceFormFactor = 'phone' | 'tablet';

export interface MobileSize {
  width: number;
  height: number;
}

export interface MobileFrameLayout {
  formFactor: MobileDeviceFormFactor;
  frameMode: MobileFrameMode;
  outerWidth: number;
  outerHeight: number;
  shellWidth: number;
  shellHeight: number;
  screenWidth: number;
  screenHeight: number;
  hardwareOutset: number;
  bezel: number;
  outerRadius: number;
  innerRadius: number;
  sideButtonThickness: number;
}

const FIT_SAFETY_MARGIN_PX = 1;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function resolveDeviceFormFactor(
  deviceName: string | undefined,
  aspectRatio: number
): MobileDeviceFormFactor {
  if (deviceName && /tablet|pad|fold/i.test(deviceName)) {
    return 'tablet';
  }
  return aspectRatio > 0.65 && aspectRatio < 1.55 ? 'tablet' : 'phone';
}

function fitAspectToBox(box: MobileSize, aspectRatio: number): MobileSize | null {
  if (box.width <= 0 || box.height <= 0 || aspectRatio <= 0) {
    return null;
  }
  const boxAspect = box.width / box.height;
  if (boxAspect > aspectRatio) {
    return {
      width: Math.max(1, box.height * aspectRatio),
      height: box.height,
    };
  }
  return {
    width: box.width,
    height: Math.max(1, box.width / aspectRatio),
  };
}

function measureChrome(
  screen: MobileSize,
  formFactor: MobileDeviceFormFactor,
  frameMode: MobileFrameMode
): { bezel: number; hardwareOutset: number; sideButtonThickness: number } {
  if (frameMode === 'frameless') {
    return { bezel: 1, hardwareOutset: 0, sideButtonThickness: 0 };
  }
  const shortSide = Math.min(screen.width, screen.height);
  // Compact bezel scaling so narrow splits (260-360px) keep maximum readable pixels.
  const bezel =
    formFactor === 'phone'
      ? clamp(shortSide * 0.024, 5, 13)
      : clamp(shortSide * 0.026, 6, 18);
  const hardwareOutset =
    formFactor === 'phone' ? clamp(shortSide * 0.012, 2, 5) : 0;
  const sideButtonThickness =
    formFactor === 'phone' ? clamp(shortSide * 0.01, 2, 4) : 0;
  return { bezel, hardwareOutset, sideButtonThickness };
}

export function computeMobileFrameLayout(
  paneSize: MobileSize | null,
  streamSize: MobileSize | null,
  frameMode: MobileFrameMode,
  deviceName?: string
): MobileFrameLayout | null {
  if (!paneSize || paneSize.width <= 0 || paneSize.height <= 0) {
    return null;
  }
  const aspectRatio =
    streamSize && streamSize.width > 0 && streamSize.height > 0
      ? streamSize.width / streamSize.height
      : 9 / 19.5;
  const formFactor = resolveDeviceFormFactor(deviceName, aspectRatio);

  let screen = fitAspectToBox(paneSize, aspectRatio);
  for (let i = 0; i < 4; i += 1) {
    if (!screen) return null;
    const chrome = measureChrome(screen, formFactor, frameMode);
    const availW = Math.max(
      1,
      paneSize.width - chrome.hardwareOutset * 2 - chrome.bezel * 2 - FIT_SAFETY_MARGIN_PX
    );
    const availH = Math.max(1, paneSize.height - chrome.bezel * 2 - FIT_SAFETY_MARGIN_PX);
    screen = fitAspectToBox({ width: availW, height: availH }, aspectRatio);
  }
  if (!screen) return null;

  const { bezel, hardwareOutset, sideButtonThickness } = measureChrome(
    screen,
    formFactor,
    frameMode
  );
  const shellWidth = screen.width + bezel * 2;
  const shellHeight = screen.height + bezel * 2;
  const shortSide = Math.min(screen.width, screen.height);

  const outerRadius =
    frameMode === 'frameless'
      ? 12
      : formFactor === 'phone'
        ? clamp(shortSide * 0.125, 22, 52)
        : clamp(shortSide * 0.06, 16, 36);
  const innerRadius =
    frameMode === 'frameless'
      ? 11
      : Math.max(10, outerRadius - bezel);

  return {
    formFactor,
    frameMode,
    outerWidth: shellWidth + hardwareOutset * 2,
    outerHeight: shellHeight,
    shellWidth,
    shellHeight,
    screenWidth: screen.width,
    screenHeight: screen.height,
    hardwareOutset,
    bezel,
    outerRadius,
    innerRadius,
    sideButtonThickness,
  };
}

export interface NormalizedPoint {
  x: number;
  y: number;
}

export interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Maps a pointer client coordinate inside the screen rect into normalized 0..1 device space. */
export function mapClientPointToDevice(
  clientX: number,
  clientY: number,
  rect: RectLike,
  streamSize: MobileSize | null
): NormalizedPoint | null {
  if (rect.width <= 0 || rect.height <= 0) return null;
  let contentLeft = rect.left;
  let contentTop = rect.top;
  let contentWidth = rect.width;
  let contentHeight = rect.height;

  if (streamSize && streamSize.width > 0 && streamSize.height > 0) {
    const frameAspect = rect.width / rect.height;
    const streamAspect = streamSize.width / streamSize.height;
    if (frameAspect > streamAspect) {
      contentWidth = rect.height * streamAspect;
      contentLeft += (rect.width - contentWidth) / 2;
    } else if (frameAspect < streamAspect) {
      contentHeight = rect.width / streamAspect;
      contentTop += (rect.height - contentHeight) / 2;
    }
  }

  const x = (clientX - contentLeft) / contentWidth;
  const y = (clientY - contentTop) / contentHeight;
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) {
    return null;
  }
  return { x, y };
}
