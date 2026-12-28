export const STREAMABLE_MEDIA_RE =
  /\.(mp4|m4v|webm|mov|ogv|mkv|avi|mp3|wav|ogg|oga|opus|m4a|aac|flac|png|jpe?g|gif|webp|svg|ico|bmp|pdf|tiff?|avif)$/i;
export const LEGACY_BASE64_PREVIEW_RE = /\.(png|jpe?g|gif|webp|svg|ico|bmp|pdf|tiff?|avif)$/i;
export const UNSUPPORTED_BINARY_RE =
  /\.(flv|wmv|3gp|wma|zip|tar|gz|bz2|xz|7z|rar|iso|dmg|exe|dll|so|dylib|bin|wasm|docx?|xlsx?|pptx?)$/i;

export function resolveMarkdownRelativeCandidate(
  currentRelativePath: string | null | undefined,
  href: string
): string {
  const trimmed = href.trim();
  if (!trimmed) return trimmed;
  if (
    /^(?:https?|mailto|file|sidecar):/i.test(trimmed) ||
    /^[a-zA-Z]:[\\/]/.test(trimmed) ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    trimmed.startsWith('#')
  ) {
    return trimmed;
  }

  const normalizedCurrent = (currentRelativePath || '').replace(/\\/g, '/');
  const lastSlash = normalizedCurrent.lastIndexOf('/');
  const baseSegments =
    lastSlash > 0 ? normalizedCurrent.slice(0, lastSlash).split('/').filter(Boolean) : [];

  if (baseSegments.length === 0) {
    return trimmed;
  }

  if (
    !trimmed.startsWith('./') &&
    !trimmed.startsWith('../') &&
    !trimmed.startsWith('.\\') &&
    !trimmed.startsWith('..\\')
  ) {
    return trimmed;
  }

  const hashIdx = trimmed.indexOf('#');
  const pathPart = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const hashSuffix = hashIdx >= 0 ? trimmed.slice(hashIdx) : '';

  const resolved = [...baseSegments];
  for (const seg of pathPart.replace(/\\/g, '/').split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (resolved.length > 0) resolved.pop();
    } else {
      resolved.push(seg);
    }
  }
  const trailingSlash = /[\\/]$/.test(pathPart) && resolved.length > 0 ? '/' : '';
  return `${resolved.join('/')}${trailingSlash}${hashSuffix}`;
}
