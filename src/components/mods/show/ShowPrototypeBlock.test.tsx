import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ShowPrototypeBlock } from './ShowPrototypeBlock';
import * as showCanvasIpc from '../../../lib/ipc/showCanvas';
import * as ipc from '../../../lib/ipc';
import { resetAppLocaleForTests } from '../../../lib/i18n';

vi.mock('../../../lib/ipc', () => ({
  isTauriEnvironment: vi.fn(() => true),
  startLocalHtmlPreview: vi.fn(async () => ({
    sessionId: 'proto-sess-1',
    url: 'http://127.0.0.1:43210/__kite_preview/tok/checkout.html',
    entryFile: 'C:/Users/PC/AppData/Roaming/Kite/show/checkout.html',
    rootDir: 'C:/Users/PC/AppData/Roaming/Kite/show',
    port: 43210,
  })),
}));

vi.mock('../../../lib/ipc/showCanvas', () => ({
  readShowLocalHtml: vi.fn(),
  readShowLocalImage: vi.fn(),
}));

describe('ShowPrototypeBlock', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAppLocaleForTests('en');
  });

  afterEach(() => {
    resetAppLocaleForTests();
    vi.restoreAllMocks();
  });

  it('renders inline HTML inside a strict sandbox="allow-scripts" iframe with CSP meta', () => {
    render(
      <ShowPrototypeBlock
        block={{
          type: 'prototype',
          title: 'Login Screen',
          html: '<html><head><base href="https://evil.com/"></head><body><h1>Hello</h1></body></html>',
          variantLabel: 'Option A',
          source: 'stitch',
        }}
      />
    );

    const iframe = screen.getByTestId('show-prototype-iframe') as HTMLIFrameElement;
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
    expect(iframe.getAttribute('referrerpolicy')).toBe('no-referrer');
    const srcDoc = iframe.getAttribute('srcdoc') ?? '';
    expect(srcDoc).toContain('<meta http-equiv="Content-Security-Policy"');
    expect(srcDoc).toContain("connect-src 'none'");
    expect(srcDoc).not.toContain('evil.com');
  });

  it('switches between Live, Screenshot, and HTML modes and viewport presets', async () => {
    vi.mocked(showCanvasIpc.readShowLocalImage).mockResolvedValue('data:image/png;base64,AAA');

    render(
      <ShowPrototypeBlock
        block={{
          type: 'prototype',
          title: 'Dashboard',
          html: '<main>Dashboard</main>',
          screenshotPath: '/tmp/preview.png',
        }}
      />
    );

    // Viewport presets
    fireEvent.click(screen.getByTestId('show-prototype-vp-mobile'));
    const iframe = screen.getByTestId('show-prototype-iframe') as HTMLIFrameElement;
    expect(iframe.style.width).toBe('390px');

    fireEvent.click(screen.getByTestId('show-prototype-vp-tablet'));
    expect(iframe.style.width).toBe('768px');

    // HTML mode
    fireEvent.click(screen.getByTestId('show-prototype-mode-html'));
    expect(screen.getByTestId('show-prototype-html-view').textContent).toContain('<main>Dashboard</main>');

    // Screenshot mode
    fireEvent.click(screen.getByTestId('show-prototype-mode-screenshot'));
    const img = (await screen.findByTestId('show-prototype-screenshot')) as HTMLImageElement;
    expect(img.getAttribute('src')).toBe('data:image/png;base64,AAA');
  });

  it('falls back to Screenshot with error banner when local HTML fails to load', async () => {
    vi.mocked(showCanvasIpc.readShowLocalHtml).mockRejectedValue(new Error('Path denied'));
    vi.mocked(showCanvasIpc.readShowLocalImage).mockResolvedValue('https://example.com/fallback.png');

    render(
      <ShowPrototypeBlock
        block={{
          type: 'prototype',
          htmlPath: 'C:/outside/bad.html',
          screenshotUrl: 'https://example.com/fallback.png',
        }}
      />
    );

    const errorEl = await screen.findByTestId('show-prototype-error');
    expect(errorEl.textContent).toContain('Path denied');

    const img = (await screen.findByTestId('show-prototype-screenshot')) as HTMLImageElement;
    expect(img.getAttribute('src')).toBe('https://example.com/fallback.png');
  });

  it('dispatches implement and feedback round-trip actions and opens Browser URL', async () => {
    const onSubmitAnswer = vi.fn().mockResolvedValue(undefined);
    const onOpenBrowserUrl = vi.fn();

    vi.mocked(showCanvasIpc.readShowLocalHtml).mockResolvedValue('<main>Loaded</main>');

    render(
      <ShowPrototypeBlock
        block={{
          type: 'prototype',
          title: 'Checkout',
          htmlPath: 'C:/Users/PC/AppData/Roaming/Kite/show/checkout.html',
          screenshotPath: 'C:/Users/PC/AppData/Roaming/Kite/show/checkout.png',
          screenId: 'scr-1',
          variantLabel: 'V2',
        }}
        onSubmitAnswer={onSubmitAnswer}
        onOpenBrowserUrl={onOpenBrowserUrl}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('show-prototype-iframe')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('show-prototype-open-browser'));
    await waitFor(() => {
      expect(ipc.startLocalHtmlPreview).toHaveBeenCalledWith({
        path: 'C:/Users/PC/AppData/Roaming/Kite/show/checkout.html',
      });
      expect(onOpenBrowserUrl).toHaveBeenCalledWith(
        'http://127.0.0.1:43210/__kite_preview/tok/checkout.html',
        'Checkout'
      );
    });

    fireEvent.click(screen.getByTestId('show-prototype-implement-btn'));
    expect(onSubmitAnswer).toHaveBeenCalledWith({
      kind: 'prototype',
      prototypeAction: 'implement',
      prototypeLabel: 'V2',
      screenId: 'scr-1',
      variantLabel: 'V2',
      htmlPath: 'C:/Users/PC/AppData/Roaming/Kite/show/checkout.html',
      screenshotPath: 'C:/Users/PC/AppData/Roaming/Kite/show/checkout.png',
    });

    fireEvent.click(screen.getByTestId('show-prototype-feedback-toggle'));
    fireEvent.change(screen.getByTestId('show-prototype-feedback-input'), {
      target: { value: 'Make header tighter' },
    });
    fireEvent.click(screen.getByTestId('show-prototype-feedback-send'));

    expect(onSubmitAnswer).toHaveBeenCalledWith({
      kind: 'prototype',
      prototypeAction: 'feedback',
      prototypeLabel: 'V2',
      note: 'Make header tighter',
      screenId: 'scr-1',
      variantLabel: 'V2',
      htmlPath: 'C:/Users/PC/AppData/Roaming/Kite/show/checkout.html',
      screenshotPath: 'C:/Users/PC/AppData/Roaming/Kite/show/checkout.png',
    });
  });
});
