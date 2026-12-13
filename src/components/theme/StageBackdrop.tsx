import React from 'react';
import {
  BACKDROP_PRESETS,
  BACKDROP_WALLPAPER_URLS,
  getActivePaletteForState,
  getThemePackById,
  resolveEffectiveBackdropPreset,
  sanitizeCustomImageUrl,
  type ConcreteBackdropPresetId,
  type KiteThemeCustomizations,
} from '../../lib/themeCustomizations';
import {
  getInstalledWallpaperRuntime,
  resolveInstalledWallpaperUrl,
  useWallpaperRegistryVersion,
} from '../../lib/theme/wallpaperRegistry';

export interface StageBackdropProps {
  customizations: KiteThemeCustomizations;
  variant?: 'stage' | 'miniature';
  overridePreset?: ConcreteBackdropPresetId;
  className?: string;
}

export const MAX_BLURRED_BACKDROP_CACHE_ENTRIES = 3;
const MAX_BLURRED_BACKDROP_WIDTH = 960;

export type BackdropPreBlurRasterizer = (
  imageUrl: string,
  blurPx: number
) => Promise<string | null>;

const blurredBackdropCache = new Map<string, string>();
const inFlightBlurredBackdrops = new Map<string, Promise<string | null>>();
let customBackdropRasterizerForTest: BackdropPreBlurRasterizer | null = null;

function revokeIfBlobUrl(url: string | undefined): void {
  if (
    url &&
    url.startsWith('blob:') &&
    typeof URL !== 'undefined' &&
    typeof URL.revokeObjectURL === 'function'
  ) {
    URL.revokeObjectURL(url);
  }
}

function getBlurredBackdropCacheKey(imageUrl: string, blurPx: number): string {
  return `${imageUrl}|${blurPx}`;
}

function touchBlurredBackdropCache(key: string): string | null {
  const existing = blurredBackdropCache.get(key);
  if (!existing) return null;
  blurredBackdropCache.delete(key);
  blurredBackdropCache.set(key, existing);
  return existing;
}

function setBlurredBackdropCacheEntry(key: string, url: string): void {
  const existing = blurredBackdropCache.get(key);
  if (existing !== undefined) {
    blurredBackdropCache.delete(key);
    if (existing !== url) {
      revokeIfBlobUrl(existing);
    }
  } else if (blurredBackdropCache.size >= MAX_BLURRED_BACKDROP_CACHE_ENTRIES) {
    const oldestKey = blurredBackdropCache.keys().next().value;
    if (oldestKey !== undefined) {
      const evictedUrl = blurredBackdropCache.get(oldestKey);
      blurredBackdropCache.delete(oldestKey);
      revokeIfBlobUrl(evictedUrl);
    }
  }
  blurredBackdropCache.set(key, url);
}

function loadBackdropImage(imageUrl: string): Promise<HTMLImageElement | null> {
  if (typeof Image === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.decoding = 'async';
    if (
      typeof window !== 'undefined' &&
      /^https?:/i.test(imageUrl) &&
      !imageUrl.startsWith(window.location.origin)
    ) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = imageUrl;
  });
}

async function defaultRasterizeBlurredBackdrop(
  imageUrl: string,
  blurPx: number
): Promise<string | null> {
  if (typeof document === 'undefined' || blurPx <= 0) {
    return null;
  }

  const img = await loadBackdropImage(imageUrl);
  if (!img) return null;

  const natW = img.naturalWidth || img.width;
  const natH = img.naturalHeight || img.height;
  if (natW <= 0 || natH <= 0) return null;

  const scale = natW > MAX_BLURRED_BACKDROP_WIDTH ? MAX_BLURRED_BACKDROP_WIDTH / natW : 1;
  const targetW = Math.max(1, Math.round(natW * scale));
  const targetH = Math.max(1, Math.round(natH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;

  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext('2d');
  } catch {
    ctx = null;
  }
  if (!ctx) return null;

  const viewportRefW = Math.min(natW, 1920);
  const scaledBlurPx = Math.max(0.5, blurPx * (targetW / viewportRefW));
  const bleed = Math.ceil(scaledBlurPx * 3);

  try {
    ctx.filter = `blur(${scaledBlurPx}px)`;
    ctx.drawImage(img, -bleed, -bleed, targetW + bleed * 2, targetH + bleed * 2);
  } catch {
    return null;
  }

  if (typeof canvas.toBlob === 'function') {
    const blob = await new Promise<Blob | null>((resolve) => {
      try {
        canvas.toBlob((result) => resolve(result), 'image/webp', 0.88);
      } catch {
        resolve(null);
      }
    });
    if (blob && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      return URL.createObjectURL(blob);
    }
  }

  if (typeof canvas.toDataURL === 'function') {
    try {
      const dataUrl = canvas.toDataURL('image/webp', 0.88);
      if (dataUrl && dataUrl !== 'data:,') {
        return dataUrl;
      }
    } catch {
      return null;
    }
  }

  return null;
}

function getOrCreateBlurredBackdrop(
  imageUrl: string,
  blurPx: number,
  cacheKey: string
): Promise<string | null> {
  const cached = touchBlurredBackdropCache(cacheKey);
  if (cached) {
    return Promise.resolve(cached);
  }

  const existingPromise = inFlightBlurredBackdrops.get(cacheKey);
  if (existingPromise) {
    return existingPromise;
  }

  const rasterizer = customBackdropRasterizerForTest ?? defaultRasterizeBlurredBackdrop;
  const promise = Promise.resolve()
    .then(() => rasterizer(imageUrl, blurPx))
    .then((resultUrl) => {
      if (resultUrl) {
        setBlurredBackdropCacheEntry(cacheKey, resultUrl);
      }
      return resultUrl;
    })
    .catch(() => null)
    .finally(() => {
      inFlightBlurredBackdrops.delete(cacheKey);
    });

  inFlightBlurredBackdrops.set(cacheKey, promise);
  return promise;
}

export function setBlurredBackdropRasterizerForTest(
  rasterizer: BackdropPreBlurRasterizer | null
): void {
  customBackdropRasterizerForTest = rasterizer;
}

export function clearBlurredBackdropCacheForTest(): void {
  for (const url of blurredBackdropCache.values()) {
    revokeIfBlobUrl(url);
  }
  blurredBackdropCache.clear();
  inFlightBlurredBackdrops.clear();
  customBackdropRasterizerForTest = null;
}

const StageBackdropInner: React.FC<StageBackdropProps> = ({
  customizations,
  variant = 'stage',
  overridePreset,
  className = '',
}) => {
  useWallpaperRegistryVersion();
  const activePaletteId = getActivePaletteForState(customizations);
  const pack = getThemePackById(activePaletteId);
  const effectivePreset: ConcreteBackdropPresetId =
    overridePreset ?? resolveEffectiveBackdropPreset(customizations, pack);

  const safeCustomImageUrl = sanitizeCustomImageUrl(customizations.backdrop.customImageUrl);
  const presetWallpaperUrl =
    effectivePreset === 'none'
      ? undefined
      : (resolveInstalledWallpaperUrl(effectivePreset) ??
        BACKDROP_WALLPAPER_URLS[effectivePreset]);
  const fallbackGradient =
    effectivePreset === 'none' || effectivePreset === 'custom-image'
      ? undefined
      : (getInstalledWallpaperRuntime(effectivePreset)?.dto.previewGradient ??
        BACKDROP_PRESETS.find((item) => item.id === effectivePreset)?.previewGradient);
  const activeImageUrl =
    effectivePreset === 'none'
      ? null
      : effectivePreset === 'custom-image'
        ? safeCustomImageUrl || null
        : presetWallpaperUrl || null;
  const blurPx = customizations.backdrop.blur;
  const cacheKey =
    activeImageUrl && blurPx > 0 ? getBlurredBackdropCacheKey(activeImageUrl, blurPx) : null;

  const [, setPreBlurRevision] = React.useState(0);

  React.useEffect(() => {
    if (!activeImageUrl || blurPx <= 0 || !cacheKey) {
      return;
    }
    if (touchBlurredBackdropCache(cacheKey)) {
      return;
    }
    let cancelled = false;
    void getOrCreateBlurredBackdrop(activeImageUrl, blurPx, cacheKey).then((url) => {
      if (!cancelled && url) {
        setPreBlurRevision((rev) => rev + 1);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeImageUrl, blurPx, cacheKey]);

  if (effectivePreset === 'none') {
    return null;
  }

  const effectiveGrain =
    customizations.backdrop.grain ||
    (customizations.backdrop.preset === 'theme-default' && pack.defaultGrain);

  const showWatermark = variant === 'stage' && customizations.figure.showWatermark;
  const preBlurredUrl = cacheKey ? (blurredBackdropCache.get(cacheKey) ?? null) : null;
  const isPreBlurredReady = Boolean(preBlurredUrl);

  const displayWallpaperUrl =
    isPreBlurredReady && effectivePreset !== 'custom-image'
      ? preBlurredUrl!
      : presetWallpaperUrl;
  const displayCustomImageUrl =
    isPreBlurredReady && effectivePreset === 'custom-image'
      ? preBlurredUrl!
      : safeCustomImageUrl;

  return (
    <div
      aria-hidden="true"
      className={`stage-backdrop stage-backdrop--${variant} stage-backdrop--${effectivePreset} ${className}`.trim()}
      data-backdrop-preblurred={isPreBlurredReady ? 'true' : undefined}
      data-backdrop-preset={effectivePreset}
      data-grain={effectiveGrain ? 'true' : 'false'}
      data-testid={variant === 'stage' ? 'stage-backdrop' : `stage-backdrop-${variant}`}
    >
      <div
        className="stage-backdrop__canvas"
        data-testid={`stage-backdrop-scene-${effectivePreset}`}
        style={
          blurPx > 0 && !isPreBlurredReady
            ? {
                ...(fallbackGradient && !displayWallpaperUrl ? { background: fallbackGradient } : {}),
                filter: `blur(${blurPx}px)`,
                transform: 'scale(1.04)',
              }
            : fallbackGradient && !displayWallpaperUrl
              ? { background: fallbackGradient }
              : undefined
        }
      >
        {displayWallpaperUrl && (
          <div
            className="stage-backdrop__wallpaper"
            data-testid={`stage-backdrop-wallpaper-${effectivePreset}`}
            style={{
              backgroundImage: `url("${displayWallpaperUrl}")`,
            }}
          />
        )}
        {effectivePreset === 'custom-image' && (
          <div
            className="stage-backdrop__custom-image"
            data-testid="stage-backdrop-custom-image"
            style={
              displayCustomImageUrl
                ? {
                    backgroundImage: `url("${displayCustomImageUrl}")`,
                  }
                : undefined
            }
          />
        )}
      </div>

      <div
        className="stage-backdrop__scrim"
        style={{
          opacity: Math.min(0.95, Math.max(0, customizations.backdrop.dimming / 100)),
        }}
      />

      {effectiveGrain && <div className="stage-backdrop__grain" />}

      {showWatermark && (
        <div
          className="stage-backdrop__watermark"
          data-testid="stage-backdrop-watermark"
          data-watermark-style="architectural-dots"
        >
          <span className="stage-backdrop__watermark-aura" />
          <span className="stage-backdrop__watermark-grid" />
        </div>
      )}
    </div>
  );
};

export const StageBackdrop = React.memo(StageBackdropInner);
