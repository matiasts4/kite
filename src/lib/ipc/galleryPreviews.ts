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

export type GalleryPreviewKind = 'layout' | 'mod';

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
  });
}
