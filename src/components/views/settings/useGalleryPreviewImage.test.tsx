import { act, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  pickGalleryPreviewUrl,
  readGalleryPreviewImage,
  type GalleryPreviewImageDto,
  type GalleryPreviewKind,
  type GalleryPreviewVariant,
} from '../../../lib/ipc/galleryPreviews';
import {
  MAX_GALLERY_PREVIEW_CACHE_ENTRIES,
  clearGalleryPreviewImageCacheForTests,
  getGalleryPreviewImageCacheSizeForTests,
  useGalleryPreviewImage,
} from './useGalleryPreviewImage';

function Probe(props: {
  kind: GalleryPreviewKind;
  id: string;
  variant?: GalleryPreviewVariant;
  previewUrl?: string | null;
  eager?: boolean;
}) {
  const { dataUrl, status, loading, containerRef } = useGalleryPreviewImage(props);
  return (
    <div
      ref={containerRef}
      data-testid={`probe-${props.id}-${props.variant ?? 'default'}`}
      data-status={status}
      data-loading={String(loading)}
      data-url={dataUrl ?? ''}
    />
  );
}

const makeDto = (id: string, variant = 'default'): GalleryPreviewImageDto => ({
  dataUrl: `data:image/webp;base64,${id}-${variant}`,
  mimeType: 'image/webp',
  bytes: 128,
  source: 'local-dist',
  variant,
});

function setTauriInvoke(fn: ReturnType<typeof vi.fn>) {
  (window as unknown as { __TAURI_INTERNALS__: { invoke: typeof fn } }).__TAURI_INTERNALS__ = {
    invoke: fn,
  };
}

describe('galleryPreviews IPC & useGalleryPreviewImage hook', () => {
  const invokeMock = vi.fn();
  const originalIO = globalThis.IntersectionObserver;

  beforeEach(() => {
    clearGalleryPreviewImageCacheForTests();
    invokeMock.mockReset();
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    (globalThis as unknown as { IntersectionObserver?: unknown }).IntersectionObserver = undefined;
  });

  afterEach(() => {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    (globalThis as unknown as { IntersectionObserver?: unknown }).IntersectionObserver = originalIO;
    vi.restoreAllMocks();
  });

  it('returns null outside Tauri and sends flat params inside Tauri runtime', async () => {
    expect(await readGalleryPreviewImage({ kind: 'layout', id: 'default' })).toBeNull();

    setTauriInvoke(invokeMock);
    const dto = makeDto('focus-studio', 'code');
    invokeMock.mockResolvedValueOnce(dto);

    const res = await readGalleryPreviewImage({
      kind: 'layout',
      id: 'focus-studio',
      variant: 'code',
      previewUrl: 'previews/layouts/focus-studio--code.webp',
    });
    expect(res).toEqual(dto);
    expect(invokeMock).toHaveBeenCalledWith(
      'read_gallery_preview_image',
      {
        kind: 'layout',
        id: 'focus-studio',
        variant: 'code',
        previewUrl: 'previews/layouts/focus-studio--code.webp',
      },
      undefined
    );
  });

  it('pickGalleryPreviewUrl selects exact variants without silent mismatched substitution', () => {
    const layoutImages = { default: 'previews/layouts/focus-studio.webp' };
    expect(pickGalleryPreviewUrl({ kind: 'layout', variant: 'thread', previewImages: layoutImages }))
      .toBe('previews/layouts/focus-studio.webp');
    expect(pickGalleryPreviewUrl({ kind: 'layout', variant: 'code', previewImages: layoutImages }))
      .toBeNull();

    const modImages = {
      default: 'previews/mods/focus-timer.webp',
      sidebar: 'previews/mods/focus-timer--sidebar.webp',
    };
    expect(pickGalleryPreviewUrl({ kind: 'mod', variant: 'right-dock', previewImages: modImages }))
      .toBe('previews/mods/focus-timer.webp');
    expect(pickGalleryPreviewUrl({ kind: 'mod', variant: 'sidebar', previewImages: modImages }))
      .toBe('previews/mods/focus-timer--sidebar.webp');
    expect(pickGalleryPreviewUrl({ kind: 'mod', variant: 'status-bar', previewImages: modImages }))
      .toBeNull();
  });

  it('deduplicates concurrent requests across sibling cards and serves subsequent mounts from LRU cache', async () => {
    setTauriInvoke(invokeMock);
    let resolveIpc!: (value: GalleryPreviewImageDto) => void;
    invokeMock.mockImplementation(
      () => new Promise<GalleryPreviewImageDto>((resolve) => { resolveIpc = resolve; })
    );

    const { getAllByTestId, rerender } = render(
      <>
        <Probe kind="layout" id="focus-studio" variant="thread" />
        <Probe kind="layout" id="focus-studio" variant="thread" />
        <Probe kind="layout" id="focus-studio" variant="thread" />
      </>
    );

    await waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(1));
    act(() => { resolveIpc(makeDto('focus-studio', 'thread')); });

    await waitFor(() => {
      for (const node of getAllByTestId('probe-focus-studio-thread')) {
        expect(node.getAttribute('data-status')).toBe('ready');
        expect(node.getAttribute('data-url')).toBe('data:image/webp;base64,focus-studio-thread');
      }
    });

    rerender(<Probe kind="layout" id="focus-studio" variant="thread" eager />);
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });

  it('defers fetch until IntersectionObserver intersects when eager=false and fetches immediately when eager=true', async () => {
    setTauriInvoke(invokeMock);
    let triggerIntersect!: (isIntersecting: boolean) => void;
    class MockIO {
      private cb: IntersectionObserverCallback;
      constructor(cb: IntersectionObserverCallback) { this.cb = cb; }
      observe(el: Element) {
        triggerIntersect = (isIntersecting: boolean) => {
          this.cb([{ isIntersecting, target: el } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
        };
      }
      disconnect() {}
      unobserve() {}
    }
    (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = MockIO;
    invokeMock.mockImplementation(async (_cmd: string, args: { id: string }) => makeDto(args.id));

    const { getByTestId } = render(
      <>
        <Probe kind="mod" id="lazy-mod" eager={false} />
        <Probe kind="mod" id="eager-mod" eager={true} />
      </>
    );

    await waitFor(() => expect(getByTestId('probe-eager-mod-default').getAttribute('data-status')).toBe('ready'));
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(getByTestId('probe-lazy-mod-default').getAttribute('data-status')).toBe('idle');

    act(() => { triggerIntersect(true); });
    await waitFor(() => expect(getByTestId('probe-lazy-mod-default').getAttribute('data-status')).toBe('ready'));
    expect(invokeMock).toHaveBeenCalledTimes(2);
  });

  it('enforces bounded LRU cache cap (max 64) and handles missing/error states cleanly', async () => {
    setTauriInvoke(invokeMock);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    invokeMock.mockImplementation(async (_cmd: string, args: { id: string }) => {
      if (args.id === 'missing-mod') return null;
      if (args.id === 'broken-mod') throw new Error('IPC error');
      return makeDto(args.id);
    });

    const ids = Array.from({ length: MAX_GALLERY_PREVIEW_CACHE_ENTRIES + 4 }, (_, i) => `item-${i}`);
    const { getByTestId } = render(
      <>
        {ids.map((id) => <Probe key={id} kind="mod" id={id} eager />)}
        <Probe kind="mod" id="missing-mod" eager />
        <Probe kind="mod" id="broken-mod" eager />
      </>
    );

    await waitFor(() => {
      expect(getByTestId('probe-missing-mod-default').getAttribute('data-status')).toBe('missing');
      expect(getByTestId('probe-broken-mod-default').getAttribute('data-status')).toBe('error');
    });
    expect(getGalleryPreviewImageCacheSizeForTests()).toBeLessThanOrEqual(MAX_GALLERY_PREVIEW_CACHE_ENTRIES);
    expect(warnSpy).toHaveBeenCalled();
  });
});
