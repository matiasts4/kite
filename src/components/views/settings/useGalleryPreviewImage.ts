import { useCallback, useEffect, useState } from 'react';
import {
  readGalleryPreviewImage,
  type GalleryPreviewImageDto,
  type GalleryPreviewKind,
  type GalleryPreviewVariant,
  type ReadGalleryPreviewImageParams,
} from '../../../lib/ipc/galleryPreviews';

export const MAX_GALLERY_PREVIEW_CACHE_ENTRIES = 128;
export const GALLERY_PREVIEW_MISS_TTL_MS = 10_000;

export type GalleryPreviewLoadStatus = 'idle' | 'loading' | 'ready' | 'missing' | 'error';

export interface UseGalleryPreviewImageOptions {
  kind: GalleryPreviewKind;
  id: string;
  variant?: GalleryPreviewVariant;
  previewUrl?: string | null;
  expectedSha256?: string | null;
  eager?: boolean;
  enabled?: boolean;
}

export interface UseGalleryPreviewImageResult {
  dataUrl: string | null;
  image: GalleryPreviewImageDto | null;
  status: GalleryPreviewLoadStatus;
  loading: boolean;
  containerRef: (node: Element | null) => void;
}

interface CacheEntry {
  image: GalleryPreviewImageDto | null;
  expiresAt?: number;
}

interface LoadState {
  key: string;
  image: GalleryPreviewImageDto | null;
  status: GalleryPreviewLoadStatus;
}

const previewImageCache = new Map<string, CacheEntry>();
const inFlightRequests = new Map<string, Promise<GalleryPreviewImageDto | null>>();
const cacheClearListeners = new Set<() => void>();
let cacheEpoch = 0;

function readValidCacheEntry(key: string): CacheEntry | undefined {
  const entry = previewImageCache.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt !== undefined && Date.now() >= entry.expiresAt) {
    previewImageCache.delete(key);
    return undefined;
  }
  return entry;
}

function touchCacheEntry(key: string): CacheEntry | undefined {
  const entry = readValidCacheEntry(key);
  if (!entry) return undefined;
  previewImageCache.delete(key);
  previewImageCache.set(key, entry);
  return entry;
}

function writeCacheEntry(key: string, image: GalleryPreviewImageDto | null): void {
  if (previewImageCache.has(key)) previewImageCache.delete(key);
  const entry: CacheEntry =
    image === null
      ? { image: null, expiresAt: Date.now() + GALLERY_PREVIEW_MISS_TTL_MS }
      : { image };
  previewImageCache.set(key, entry);
  while (previewImageCache.size > MAX_GALLERY_PREVIEW_CACHE_ENTRIES) {
    const oldestKey = previewImageCache.keys().next().value;
    if (oldestKey === undefined) break;
    previewImageCache.delete(oldestKey);
  }
}

function fetchPreviewDeduplicated(
  key: string,
  params: ReadGalleryPreviewImageParams
): Promise<GalleryPreviewImageDto | null> {
  const cached = touchCacheEntry(key);
  if (cached !== undefined) return Promise.resolve(cached.image);
  const existing = inFlightRequests.get(key);
  if (existing) return existing;

  const pending = readGalleryPreviewImage(params)
    .then((dto) => {
      writeCacheEntry(key, dto);
      return dto;
    })
    .finally(() => {
      if (inFlightRequests.get(key) === pending) inFlightRequests.delete(key);
    });
  inFlightRequests.set(key, pending);
  return pending;
}

export function clearGalleryPreviewImageCache(): void {
  previewImageCache.clear();
  inFlightRequests.clear();
  cacheEpoch += 1;
  for (const listener of cacheClearListeners) {
    listener();
  }
}

export function clearGalleryPreviewImageCacheForTests(): void {
  clearGalleryPreviewImageCache();
}

export function getGalleryPreviewImageCacheSizeForTests(): number {
  return previewImageCache.size;
}

/**
 * Loads a gallery preview image with module-level bounded LRU caching (max 128,
 * 10s transient TTL for null misses), in-flight IPC deduplication, and optional
 * IntersectionObserver lazy activation.
 */
export function useGalleryPreviewImage({
  kind,
  id,
  variant = 'default',
  previewUrl = null,
  expectedSha256 = null,
  eager = false,
  enabled = true,
}: UseGalleryPreviewImageOptions): UseGalleryPreviewImageResult {
  const cleanId = id.trim();
  const normalizedPreviewUrl = previewUrl?.trim() ?? '';
  const normalizedExpectedSha256 = expectedSha256?.trim().toLowerCase() ?? '';
  const cacheKey = `${kind}::${cleanId}::${variant}::${normalizedPreviewUrl}::${normalizedExpectedSha256}`;

  const [cacheEpochState, setCacheEpochState] = useState<number>(() => cacheEpoch);
  const [targetNode, setTargetNode] = useState<Element | null>(null);
  const [intersected, setIntersected] = useState<boolean>(
    () => eager || typeof IntersectionObserver === 'undefined'
  );
  const [loadState, setLoadState] = useState<LoadState>(() => {
    const cached = enabled && cleanId ? readValidCacheEntry(cacheKey) : undefined;
    if (cached !== undefined) {
      return { key: cacheKey, image: cached.image, status: cached.image ? 'ready' : 'missing' };
    }
    return { key: cacheKey, image: null, status: 'idle' };
  });

  useEffect(() => {
    const handleCacheCleared = () => {
      setCacheEpochState(cacheEpoch);
    };
    cacheClearListeners.add(handleCacheCleared);
    return () => {
      cacheClearListeners.delete(handleCacheCleared);
    };
  }, []);

  const containerRef = useCallback((node: Element | null) => {
    setTargetNode(node);
  }, []);

  useEffect(() => {
    if (!enabled || eager || intersected || !targetNode || typeof IntersectionObserver === 'undefined') {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setIntersected(true);
          observer.disconnect();
        }
      },
      { rootMargin: '120px' }
    );
    observer.observe(targetNode);
    return () => observer.disconnect();
  }, [enabled, eager, intersected, targetNode]);

  const shouldActivate =
    enabled && Boolean(cleanId) && (eager || intersected || typeof IntersectionObserver === 'undefined');

  useEffect(() => {
    if (!enabled || !cleanId) return;
    const cached = touchCacheEntry(cacheKey);
    if (cached !== undefined) {
      setLoadState({ key: cacheKey, image: cached.image, status: cached.image ? 'ready' : 'missing' });
      return;
    }
    if (!shouldActivate) return;

    let cancelled = false;
    setLoadState({ key: cacheKey, image: null, status: 'loading' });

    fetchPreviewDeduplicated(cacheKey, {
      kind,
      id: cleanId,
      variant,
      previewUrl: normalizedPreviewUrl || null,
      expectedSha256: normalizedExpectedSha256 || null,
    })
      .then((dto) => {
        if (!cancelled) {
          setLoadState({ key: cacheKey, image: dto, status: dto ? 'ready' : 'missing' });
        }
      })
      .catch((err) => {
        console.warn('[GalleryPreview] Failed loading preview image:', { kind, id: cleanId, variant, err });
        if (!cancelled) {
          setLoadState({ key: cacheKey, image: null, status: 'error' });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    cacheEpochState,
    cacheKey,
    cleanId,
    enabled,
    kind,
    normalizedExpectedSha256,
    normalizedPreviewUrl,
    shouldActivate,
    variant,
  ]);

  if (!enabled || !cleanId) {
    return { dataUrl: null, image: null, status: 'idle', loading: false, containerRef };
  }

  const cachedSync = readValidCacheEntry(cacheKey);
  if (cachedSync !== undefined) {
    return {
      dataUrl: cachedSync.image?.dataUrl ?? null,
      image: cachedSync.image,
      status: cachedSync.image ? 'ready' : 'missing',
      loading: false,
      containerRef,
    };
  }

  const status: GalleryPreviewLoadStatus =
    loadState.key === cacheKey ? loadState.status : shouldActivate ? 'loading' : 'idle';
  const image = loadState.key === cacheKey ? loadState.image : null;

  return { dataUrl: image?.dataUrl ?? null, image, status, loading: status === 'loading', containerRef };
}
