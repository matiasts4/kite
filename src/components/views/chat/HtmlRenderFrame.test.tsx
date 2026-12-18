import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { HtmlRenderFrame } from './HtmlRenderFrame';
import { invokeCommand } from '../../../lib/ipc';

vi.mock('../../../lib/ipc', () => ({
  invokeCommand: vi.fn().mockResolvedValue(undefined),
}));

describe('HtmlRenderFrame security hardening', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('injects a strict CSP meta tag into the sandboxed iframe srcDoc', () => {
    const { container } = render(
      <HtmlRenderFrame html={'<html><head><meta http-equiv="Content-Security-Policy" content="default-src *"><base href="https://evil.test/"></head><body><a href="https://kite.dev">Docs</a></body></html>'} />,
    );

    const iframe = container.querySelector('iframe.html-render-frame__iframe');
    expect(iframe).toBeInTheDocument();
    const srcDoc = iframe?.getAttribute('srcdoc') ?? '';
    expect(srcDoc).toContain('http-equiv="Content-Security-Policy"');
    expect(srcDoc).toContain("default-src 'none'");
    expect(srcDoc).not.toContain('default-src *');
    expect(srcDoc).not.toMatch(/<base\b/i);
    expect(srcDoc).toContain('kite-open-external');
  });

  it('ignores postMessage events from unowned sources and rejects non-http(s) URLs, while allowing valid https:// from the owned iframe', () => {
    const { container } = render(<HtmlRenderFrame html="<p>Hello</p>" />);
    const iframe = container.querySelector('iframe.html-render-frame__iframe') as HTMLIFrameElement;
    const ownedSource = {} as Window;
    const foreignSource = {} as Window;
    Object.defineProperty(iframe, 'contentWindow', {
      value: ownedSource,
      configurable: true,
    });

    // Different source -> ignored
    window.dispatchEvent(
      new MessageEvent('message', {
        source: foreignSource,
        data: { type: 'kite-open-external', href: 'https://kite.dev/from-foreign' },
      }),
    );
    expect(invokeCommand).not.toHaveBeenCalled();

    // Owned source with javascript: -> rejected
    window.dispatchEvent(
      new MessageEvent('message', {
        source: ownedSource,
        data: { type: 'kite-open-external', href: 'javascript:alert(1)' },
      }),
    );
    expect(invokeCommand).not.toHaveBeenCalled();

    // Owned source with file: -> rejected
    window.dispatchEvent(
      new MessageEvent('message', {
        source: ownedSource,
        data: { type: 'kite-open-external', href: 'file:///C:/Windows/System32/cmd.exe' },
      }),
    );
    expect(invokeCommand).not.toHaveBeenCalled();

    // Owned source with valid https:// -> invoked
    window.dispatchEvent(
      new MessageEvent('message', {
        source: ownedSource,
        data: { type: 'kite-open-external', href: 'https://kite.dev/docs' },
      }),
    );
    expect(invokeCommand).toHaveBeenCalledTimes(1);
    expect(invokeCommand).toHaveBeenCalledWith('open_external_link', {
      url: 'https://kite.dev/docs',
    });
  });
});
