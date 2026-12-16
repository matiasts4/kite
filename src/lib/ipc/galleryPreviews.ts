import { invokeFlatCommand, isTauriEnvironment } from './core';
import {
  GALLERY_PREVIEW_VARIANTS,
  isGalleryPreviewVariant,
  type GalleryPreviewImagesMap,
  type GalleryPreviewVariant,
} from '../templates/templateTypes';

export {
  GALLERY_PREVIEW_VARIANTS,
  isGalleryPreviewVariant,
  type GalleryPreviewImagesMap,
  type GalleryPreviewVariant,
};

export type GalleryPreviewKind = 'layout' | 'mod' | 'character' | 'wallpaper';

export type GalleryPreviewSource = 'local-dist' | 'installed-pack' | 'cache' | 'remote';

export interface GalleryPreviewImageDto {
  dataUrl: string;
  mimeType: string;
  bytes: number;
  source: GalleryPreviewSource | string;
  variant: GalleryPreviewVariant | string;
}

export interface ReadGalleryPreviewImageParams {
  kind: GalleryPreviewKind;
  id: string;
  variant?: GalleryPreviewVariant;
  previewUrl?: string | null;
  expectedSha256?: string | null;
}

const SIDEBAR_PREVIEW_SLOTS = new Set<string>([
  'sidebar',
  'sidebar.top-bar',
  'sidebar.mod-dock',
  'sidebar.footer-slot',
  'thread-row.badge',
  'workspace-row.badge',
  'agent-row.badge',
]);

/**
 * Resolves the primary preview variant for a mod based on its default region/slots
 * and available previewImages map.
 */
export function resolvePrimaryModPreviewVariant(params: {
  defaultRegion?: string | null;
  allowedSlots?: readonly string[] | null;
  defaultSlots?: readonly string[] | null;
  previewImages?: GalleryPreviewImagesMap | null;
}): GalleryPreviewVariant {
  const region = params.defaultRegion?.trim() ?? '';
  if (
    params.defaultSlots?.[0] === 'titlebar.pill' ||
    region === 'titlebar.pill' ||
    region === 'titlebar'
  ) {
    return params.previewImages?.titlebar ? 'titlebar' : 'default';
  }
  if (
    region === 'status-bar' &&
    !params.defaultSlots?.length &&
    params.allowedSlots?.[0] === 'titlebar.pill' &&
    params.previewImages?.titlebar
  ) {
    return 'titlebar';
  }
  if (region === 'composer.toolbar' || region === 'composer') {
    if (!params.previewImages || params.previewImages.composer) {
      return 'composer';
    }
    return 'default';
  }
  if (SIDEBAR_PREVIEW_SLOTS.has(region)) {
    return params.previewImages?.sidebar ? 'sidebar' : 'default';
  }
  if (region === 'status-bar') {
    return params.previewImages?.['status-bar'] ? 'status-bar' : 'default';
  }
  return 'default';
}

/**
 * Returns the expected SHA-256 digest only when verifying the primary preview image,
 * so secondary variant captures never falsely fail against the primary image digest.
 */
export function resolveExpectedPreviewSha256(params: {
  variant?: GalleryPreviewVariant;
  resolvedUrl?: string | null;
  previewImageUrl?: string | null;
  previewImageSha256?: string | null;
}): string | null {
  const sha = params.previewImageSha256?.trim().toLowerCase() ?? '';
  if (!sha) return null;
  const variant = params.variant ?? 'default';
  if (variant === 'default') return sha;
  const resolved = params.resolvedUrl?.trim() ?? '';
  const primary = params.previewImageUrl?.trim() ?? '';
  if (resolved && primary && resolved === primary) return sha;
  return null;
}

/**
 * Selects the preview URL/path for a specific gallery item variant without silently
 * substituting a mismatched region/mode capture for secondary variants.
 */
export function pickGalleryPreviewUrl(params: {
  kind: GalleryPreviewKind;
  variant?: GalleryPreviewVariant;
  previewImages?: GalleryPreviewImagesMap | null;
  previewImageUrl?: string | null;
}): string | null {
  const variant: GalleryPreviewVariant = params.variant ?? 'default';
  const explicit = params.previewImages?.[variant];
  if (typeof explicit === 'string' && explicit.trim().length > 0) {
    return explicit.trim();
  }

  const allowsPrimaryFallback =
    variant === 'default' ||
    (params.kind === 'layout' && variant === 'thread') ||
    (params.kind === 'mod' && variant === 'right-dock');

  if (allowsPrimaryFallback) {
    const defaultVariant = params.previewImages?.default;
    if (typeof defaultVariant === 'string' && defaultVariant.trim().length > 0) {
      return defaultVariant.trim();
    }
    if (typeof params.previewImageUrl === 'string' && params.previewImageUrl.trim().length > 0) {
      return params.previewImageUrl.trim();
    }
  }

  return null;
}

/**
 * Loads a verified WebP/PNG gallery preview image as a data URL via Tauri IPC.
 * Returns `null` cleanly outside desktop Tauri runtime or when no capture exists.
 */
export async function readGalleryPreviewImage(
  params: ReadGalleryPreviewImageParams
): Promise<GalleryPreviewImageDto | null> {
  if (!isTauriEnvironment()) {
    return null;
  }
  return invokeFlatCommand<GalleryPreviewImageDto | null>('read_gallery_preview_image', {
    kind: params.kind,
    id: params.id,
    variant: params.variant ?? 'default',
    previewUrl: params.previewUrl ?? null,
    expectedSha256: params.expectedSha256 ?? null,
  });
}
