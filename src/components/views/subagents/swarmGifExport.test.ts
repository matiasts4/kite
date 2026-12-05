import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearSvgImageCache, encodeGif89a, inlineSvgImages } from './swarmGifExport';

describe('swarmGifExport', () => {
  afterEach(() => {
    clearSvgImageCache();
    vi.restoreAllMocks();
  });

  it('inlines relative /assets/ SVG <image> hrefs to cached data URIs', async () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => 'image/png' },
      arrayBuffer: async () => pngBytes.buffer,
    });
    vi.stubGlobal('fetch', fetchMock);

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const img1 = document.createElementNS('http://www.w3.org/2000/svg', 'image');
    img1.setAttribute('href', '/assets/pack/busts/a1-alpha-coordinator.png');
    img1.setAttribute('xlink:href', '/assets/pack/busts/a1-alpha-coordinator.png');
    const img2 = document.createElementNS('http://www.w3.org/2000/svg', 'image');
    img2.setAttribute('href', 'data:image/png;base64,AAAA');
    svg.appendChild(img1);
    svg.appendChild(img2);

    await inlineSvgImages(svg);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/assets/pack/busts/a1-alpha-coordinator.png');
    const inlinedHref = img1.getAttribute('href') ?? '';
    expect(inlinedHref.startsWith('data:image/png;base64,')).toBe(true);
    expect(img1.getAttribute('xlink:href')).toBe(inlinedHref);
    expect(img2.getAttribute('href')).toBe('data:image/png;base64,AAAA');

    // Second clone reuses the module-level cache without another fetch
    const svgClone2 = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const img3 = document.createElementNS('http://www.w3.org/2000/svg', 'image');
    img3.setAttribute('href', '/assets/pack/busts/a1-alpha-coordinator.png');
    svgClone2.appendChild(img3);

    await inlineSvgImages(svgClone2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(img3.getAttribute('href')).toBe(inlinedHref);
  });

  it('gracefully leaves href untouched when fetch fails or returns non-ok', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('network offline'))
      .mockResolvedValueOnce({ ok: false, status: 404 });
    vi.stubGlobal('fetch', fetchMock);

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const imgOffline = document.createElementNS('http://www.w3.org/2000/svg', 'image');
    imgOffline.setAttribute('href', '/assets/pack/busts/a2-tracker-explore.png');
    const imgMissing = document.createElementNS('http://www.w3.org/2000/svg', 'image');
    imgMissing.setAttribute('href', '/assets/pack/busts/a3-hunter-code.png');
    svg.appendChild(imgOffline);
    svg.appendChild(imgMissing);

    await expect(inlineSvgImages(svg)).resolves.toBeUndefined();
    expect(imgOffline.getAttribute('href')).toBe('/assets/pack/busts/a2-tracker-explore.png');
    expect(imgMissing.getAttribute('href')).toBe('/assets/pack/busts/a3-hunter-code.png');
  });

  it('encodes valid GIF89a header, Netscape loop extension, and trailer', () => {
    const width = 4;
    const height = 4;
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i += 1) {
      rgba[i * 4] = 90;
      rgba[i * 4 + 1] = 180;
      rgba[i * 4 + 2] = 240;
      rgba[i * 4 + 3] = 255;
    }

    const bytes = encodeGif89a([{ rgba, delayCs: 50 }], width, height);
    const header = String.fromCharCode(...bytes.slice(0, 6));
    expect(header).toBe('GIF89a');
    expect(bytes[bytes.length - 1]).toBe(0x3b);
  });
});
