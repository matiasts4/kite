/**
 * Pure-TypeScript GIF89a encoder and SVG-to-Canvas frame exporter for the
 * Swarm Activity Graph replay timeline.
 */

export interface GifFrameInput {
  rgba: Uint8ClampedArray;
  delayCs: number;
}

const ASCII_HEADER = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]; // GIF89a
const NETSCAPE_EXT = [
  0x21, 0xff, 0x0b,
  0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30,
  0x03, 0x01, 0x00, 0x00, 0x00,
];

/**
 * Builds a deterministic 256-color palette: 6x6x6 RGB web-safe cube (216 colors)
 * plus a 40-step grayscale ramp (256 total entries).
 */
function buildGlobalPalette(): Uint8Array {
  const palette = new Uint8Array(256 * 3);
  let idx = 0;
  for (let r = 0; r < 6; r += 1) {
    for (let g = 0; g < 6; g += 1) {
      for (let b = 0; b < 6; b += 1) {
        palette[idx++] = Math.round((r * 255) / 5);
        palette[idx++] = Math.round((g * 255) / 5);
        palette[idx++] = Math.round((b * 255) / 5);
      }
    }
  }
  for (let i = 0; i < 40; i += 1) {
    const v = Math.round((i * 255) / 39);
    palette[idx++] = v;
    palette[idx++] = v;
    palette[idx++] = v;
  }
  return palette;
}

const GLOBAL_PALETTE = buildGlobalPalette();

function quantizeRgbaToIndices(rgba: Uint8ClampedArray, pixelCount: number): Uint8Array {
  const indices = new Uint8Array(pixelCount);
  for (let i = 0; i < pixelCount; i += 1) {
    const off = i * 4;
    const a = rgba[off + 3];
    if (a < 16) {
      // Map near-transparent pixels to dark background entry (index 0)
      indices[i] = 0;
      continue;
    }
    const r = rgba[off];
    const g = rgba[off + 1];
    const b = rgba[off + 2];

    const maxDiff = Math.max(Math.abs(r - g), Math.abs(g - b), Math.abs(r - b));
    if (maxDiff <= 8) {
      const luma = Math.round((r * 299 + g * 587 + b * 114) / 1000);
      indices[i] = 216 + Math.min(39, Math.round((luma * 39) / 255));
    } else {
      const ri = Math.round((r * 5) / 255);
      const gi = Math.round((g * 5) / 255);
      const bi = Math.round((b * 5) / 255);
      indices[i] = ri * 36 + gi * 6 + bi;
    }
  }
  return indices;
}

function lzwEncode(indices: Uint8Array, minCodeSize = 8): Uint8Array {
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  const out: number[] = [minCodeSize];
  const subBlock: number[] = [];

  let bitBuffer = 0;
  let bitCount = 0;

  const flushSubBlock = () => {
    if (subBlock.length === 0) return;
    out.push(subBlock.length);
    for (let i = 0; i < subBlock.length; i += 1) {
      out.push(subBlock[i]);
    }
    subBlock.length = 0;
  };

  const writeCode = (code: number, size: number) => {
    bitBuffer |= code << bitCount;
    bitCount += size;
    while (bitCount >= 8) {
      subBlock.push(bitBuffer & 0xff);
      if (subBlock.length === 255) flushSubBlock();
      bitBuffer >>>= 8;
      bitCount -= 8;
    }
  };

  // Dictionary stored as flat map keyed by (prefix << 8) | suffix
  let codeSize = minCodeSize + 1;
  let nextCode = eoiCode + 1;
  let dict = new Map<number, number>();

  const resetDict = () => {
    dict = new Map<number, number>();
    codeSize = minCodeSize + 1;
    nextCode = eoiCode + 1;
  };

  writeCode(clearCode, codeSize);
  if (indices.length === 0) {
    writeCode(eoiCode, codeSize);
  } else {
    let prefix = indices[0];
    for (let i = 1; i < indices.length; i += 1) {
      const k = indices[i];
      const key = (prefix << 8) | k;
      const hit = dict.get(key);
      if (hit !== undefined) {
        prefix = hit;
      } else {
        writeCode(prefix, codeSize);
        if (nextCode < 4096) {
          dict.set(key, nextCode);
          if (nextCode === 1 << codeSize && codeSize < 12) {
            codeSize += 1;
          }
          nextCode += 1;
        } else {
          writeCode(clearCode, codeSize);
          resetDict();
        }
        prefix = k;
      }
    }
    writeCode(prefix, codeSize);
    writeCode(eoiCode, codeSize);
  }

  if (bitCount > 0) {
    subBlock.push(bitBuffer & 0xff);
  }
  flushSubBlock();
  out.push(0x00); // Block terminator
  return new Uint8Array(out);
}

/**
 * Encodes one or more RGBA frames into a looping GIF89a binary buffer.
 */
export function encodeGif89a(
  frames: GifFrameInput[],
  width: number,
  height: number,
): Uint8Array {
  if (width <= 0 || height <= 0 || frames.length === 0) {
    throw new Error('Cannot encode GIF89a with empty dimensions or frames.');
  }

  const chunks: number[] = [...ASCII_HEADER];
  const wLo = width & 0xff;
  const wHi = (width >> 8) & 0xff;
  const hLo = height & 0xff;
  const hHi = (height >> 8) & 0xff;

  // Logical Screen Descriptor: Global Color Table Flag (1), Color Res (7), Sort (0), Size (7 -> 256)
  chunks.push(wLo, wHi, hLo, hHi, 0xf7, 0x00, 0x00);
  for (let i = 0; i < GLOBAL_PALETTE.length; i += 1) {
    chunks.push(GLOBAL_PALETTE[i]);
  }
  chunks.push(...NETSCAPE_EXT);

  const pixelCount = width * height;
  for (const frame of frames) {
    const delayCs = Math.max(2, Math.min(65535, Math.round(frame.delayCs)));
    // Graphics Control Extension (disposal 1 = do not dispose, no transparency)
    chunks.push(0x21, 0xf9, 0x04, 0x04, delayCs & 0xff, (delayCs >> 8) & 0xff, 0x00, 0x00);
    // Image Descriptor
    chunks.push(0x2c, 0x00, 0x00, 0x00, 0x00, wLo, wHi, hLo, hHi, 0x00);
    const indices = quantizeRgbaToIndices(frame.rgba, pixelCount);
    const lzw = lzwEncode(indices, 8);
    for (let i = 0; i < lzw.length; i += 1) {
      chunks.push(lzw[i]);
    }
  }

  chunks.push(0x3b); // GIF Trailer
  return new Uint8Array(chunks);
}

const SVG_STYLE_PROPS = [
  'fill',
  'stroke',
  'stroke-width',
  'stroke-dasharray',
  'stroke-linecap',
  'opacity',
  'font-family',
  'font-size',
  'font-weight',
  'color',
] as const;

const svgImageDataUrlCache = new Map<string, string>();

export function clearSvgImageCache(): void {
  svgImageDataUrlCache.clear();
}

function isInlineableAssetHref(href: string): boolean {
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('blob:') || trimmed.startsWith('//')) {
    return false;
  }
  if (trimmed.startsWith('/')) return true;
  if (typeof window !== 'undefined' && window.location?.origin && trimmed.startsWith(window.location.origin)) {
    return true;
  }
  return !/^[a-z][a-z0-9+.-]*:/i.test(trimmed);
}

function inferImageMime(href: string): string {
  const clean = href.split('?')[0].split('#')[0].toLowerCase();
  if (clean.endsWith('.webp')) return 'image/webp';
  if (clean.endsWith('.svg')) return 'image/svg+xml';
  if (clean.endsWith('.jpg') || clean.endsWith('.jpeg')) return 'image/jpeg';
  return 'image/png';
}

function arrayBufferToBase64(buffer: ArrayBuffer): string | null {
  if (typeof btoa !== 'function') return null;
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function applyImageDataUrl(img: Element, dataUrl: string): void {
  img.setAttribute('href', dataUrl);
  if (img.hasAttribute('xlink:href')) {
    img.setAttribute('xlink:href', dataUrl);
  }
}

/**
 * Inlines relative / same-origin `<image>` asset hrefs inside a cloned SVG as
 * cached `data:` URIs so Canvas SVG rasterization never drops portraits or taints.
 */
export async function inlineSvgImages(svgClone: SVGSVGElement): Promise<void> {
  const images = Array.from(svgClone.querySelectorAll('image'));
  if (images.length === 0) return;

  await Promise.all(
    images.map(async (img) => {
      const href = img.getAttribute('href') || img.getAttribute('xlink:href') || '';
      if (!isInlineableAssetHref(href)) return;

      const cached = svgImageDataUrlCache.get(href);
      if (cached) {
        applyImageDataUrl(img, cached);
        return;
      }

      if (typeof fetch !== 'function') return;
      try {
        const res = await fetch(href);
        if (!res || !res.ok) return;
        const buf = await res.arrayBuffer();
        const b64 = arrayBufferToBase64(buf);
        if (!b64) return;
        const headerMime = res.headers?.get?.('content-type')?.split(';')[0]?.trim();
        const mime = headerMime && headerMime.startsWith('image/') ? headerMime : inferImageMime(href);
        const dataUrl = `data:${mime};base64,${b64}`;
        svgImageDataUrlCache.set(href, dataUrl);
        applyImageDataUrl(img, dataUrl);
      } catch {
        // Offline or blocked asset fetch: leave href untouched rather than failing GIF export
      }
    }),
  );
}

async function inlineSvgComputedStyles(
  sourceSvg: SVGSVGElement,
  width: number,
  height: number,
): Promise<string> {
  const clone = sourceSvg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));

  const srcEls = [sourceSvg, ...Array.from(sourceSvg.querySelectorAll('*'))];
  const dstEls = [clone, ...Array.from(clone.querySelectorAll('*'))];

  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    for (let i = 0; i < srcEls.length && i < dstEls.length; i += 1) {
      const computed = window.getComputedStyle(srcEls[i]);
      const target = dstEls[i] as SVGElement;
      const inlineRules: string[] = [];
      for (const prop of SVG_STYLE_PROPS) {
        const val = computed.getPropertyValue(prop);
        if (val && val !== 'none' && val !== 'normal') {
          inlineRules.push(`${prop}:${val}`);
        } else if (prop === 'fill' && val === 'none') {
          inlineRules.push('fill:none');
        }
      }
      if (inlineRules.length > 0) {
        target.setAttribute('style', inlineRules.join(';'));
      }
    }
  }

  await inlineSvgImages(clone);
  return new XMLSerializer().serializeToString(clone);
}

async function rasterizeSvgFrame(
  svgMarkup: string,
  width: number,
  height: number,
  bgColor: string,
  ctx: CanvasRenderingContext2D,
): Promise<Uint8ClampedArray> {
  const svgBlob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Failed to rasterize SVG frame for GIF export.'));
      image.src = url;
    });
    ctx.fillStyle = bgColor || 'rgb(18, 18, 22)';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    return ctx.getImageData(0, 0, width, height).data;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export interface ExportSvgTimelineGifOptions {
  svgElement: SVGSVGElement;
  stepCount: number;
  width: number;
  height: number;
  delayCs?: number;
  fileName?: string;
  onSelectStep: (stepIndex: number) => Promise<void> | void;
  onRestoreState: () => Promise<void> | void;
}

/**
 * Steps through a replay timeline, captures each SVG state onto an offscreen canvas,
 * encodes a looping GIF89a blob, and triggers a browser download.
 */
export async function exportSvgTimelineGif(
  options: ExportSvgTimelineGifOptions,
): Promise<Uint8Array> {
  const {
    svgElement,
    stepCount,
    width,
    height,
    delayCs = 75,
    fileName = 'swarm-topology.gif',
    onSelectStep,
    onRestoreState,
  } = options;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('2D canvas context is unavailable for GIF export.');
  }

  const rootBg =
    typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
      ? window.getComputedStyle(document.body).backgroundColor
      : 'rgb(18, 18, 22)';

  const frames: GifFrameInput[] = [];
  const total = Math.max(1, stepCount);

  try {
    for (let i = 0; i < total; i += 1) {
      await onSelectStep(i);
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => resolve());
      });
      const markup = await inlineSvgComputedStyles(svgElement, width, height);
      const rgba = await rasterizeSvgFrame(markup, width, height, rootBg, ctx);
      const isLast = i === total - 1;
      frames.push({
        rgba,
        delayCs: isLast ? Math.max(delayCs, 140) : delayCs,
      });
    }
  } finally {
    await onRestoreState();
  }

  const bytes = encodeGif89a(frames, width, height);
  const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'image/gif' });
  const downloadUrl = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = downloadUrl;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  } finally {
    setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
  }

  return bytes;
}
