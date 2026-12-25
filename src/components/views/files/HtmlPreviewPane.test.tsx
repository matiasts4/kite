import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HtmlPreviewPane } from './HtmlPreviewPane';
import { resetAppLocaleForTests } from '../../../lib/i18n';

const ipcMocks = vi.hoisted(() => ({
  isTauri: true,
  startLocalHtmlPreview: vi.fn(async () => ({
    sessionId: 'sess-1',
    url: 'http://127.0.0.1:45678/__kite_preview/abc/index.html',
    entryFile: 'C:/proj/index.html',
    rootDir: 'C:/proj',
    port: 45678,
  })),
}));

const navMocks = vi.hoisted(() => ({
  openBrowserInRightDock: vi.fn(),
}));

vi.mock('../../../lib/ipc', () => ({
  isTauriEnvironment: () => ipcMocks.isTauri,
  startLocalHtmlPreview: ipcMocks.startLocalHtmlPreview,
}));

vi.mock('../../../lib/terminalLinkNav', () => ({
  openBrowserInRightDock: navMocks.openBrowserInRightDock,
}));

describe('HtmlPreviewPane', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ipcMocks.isTauri = true;
    resetAppLocaleForTests('en');
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('renders strict sandboxed HTML by default and toggles external CDN allowlist and viewports', () => {
    render(
      <HtmlPreviewPane
        html={'<html><head><base href="https://evil.test/"></head><body><h1>Preview</h1></body></html>'}
        title="index.html"
        relativePath="designs/index.html"
        workspaceId="ws-1"
      />
    );

    const iframe = screen.getByTestId('html-preview-iframe') as HTMLIFrameElement;
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
    expect(iframe.getAttribute('referrerpolicy')).toBe('no-referrer');
    const strictDoc = iframe.getAttribute('srcdoc') ?? '';
    expect(strictDoc).toContain('<meta http-equiv="Content-Security-Policy"');
    expect(strictDoc).toContain("connect-src 'none'");
    expect(strictDoc).not.toContain('https://cdn.tailwindcss.com');
    expect(strictDoc).not.toContain('evil.test');

    fireEvent.click(screen.getByTestId('html-preview-external-cdn-toggle'));
    expect(iframe.getAttribute('srcdoc') ?? '').toContain('https://cdn.tailwindcss.com');

    fireEvent.click(screen.getByTestId('html-preview-vp-mobile'));
    expect(iframe.style.width).toBe('390px');

    fireEvent.click(screen.getByTestId('html-preview-vp-tablet'));
    expect(iframe.style.width).toBe('768px');
  });

  it('starts an ephemeral local preview server and opens the loopback URL in Kite Browser', async () => {
    render(
      <HtmlPreviewPane
        html="<h1>Hello</h1>"
        title="index.html"
        relativePath="designs/index.html"
        workspaceId="ws-1"
      />
    );

    fireEvent.click(screen.getByTestId('html-preview-open-browser'));

    await waitFor(() => {
      expect(ipcMocks.startLocalHtmlPreview).toHaveBeenCalledWith({
        workspaceId: 'ws-1',
        relativePath: 'designs/index.html',
      });
      expect(navMocks.openBrowserInRightDock).toHaveBeenCalledWith({
        url: 'http://127.0.0.1:45678/__kite_preview/abc/index.html',
        workspaceId: 'ws-1',
      });
    });
  });

  it('surfaces an inline alert when starting the local preview server fails', async () => {
    ipcMocks.startLocalHtmlPreview.mockRejectedValueOnce(new Error('Preview port failed'));
    render(
      <HtmlPreviewPane
        html="<h1>Hello</h1>"
        title="index.html"
        relativePath="designs/index.html"
        workspaceId="ws-1"
      />
    );

    fireEvent.click(screen.getByTestId('html-preview-open-browser'));
    const alert = await screen.findByTestId('html-preview-error');
    expect(alert).toHaveTextContent('Preview port failed');
    expect(navMocks.openBrowserInRightDock).not.toHaveBeenCalled();
  });

  it('auto-enables curated CDN origins for Tailwind/Google Fonts prototypes and shows a notice if strict mode is forced', () => {
    const tailwindHtml = `<!doctype html>
<html>
  <head>
    <script src="https://cdn.tailwindcss.com?plugins=forms"></script>
    <link href="https://fonts.googleapis.com/css2?family=Geist&display=swap" rel="stylesheet" />
  </head>
  <body><div class="flex p-4">Styled</div></body>
</html>`;

    const { rerender } = render(
      <HtmlPreviewPane
        html={tailwindHtml}
        title="index.html"
        relativePath="C:/Users/dev/AppData/Roaming/Kite Code/plugin_data/google-stitch/index.html"
        workspaceId="ws-1"
      />
    );

    const iframe = screen.getByTestId('html-preview-iframe') as HTMLIFrameElement;
    expect(iframe.getAttribute('srcdoc') ?? '').toContain('https://cdn.tailwindcss.com');
    expect(screen.getByTestId('html-preview-external-cdn-toggle')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByTestId('html-preview-notice')).toBeNull();

    // User manually disables external CDN -> strict sandbox CSP + actionable notice appears
    fireEvent.click(screen.getByTestId('html-preview-external-cdn-toggle'));
    const strictCspMatch = (iframe.getAttribute('srcdoc') ?? '').match(
      /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/i
    );
    expect(strictCspMatch?.[1] ?? '').toContain("script-src 'unsafe-inline';");
    expect(strictCspMatch?.[1] ?? '').not.toContain('https://cdn.tailwindcss.com');
    expect(screen.getByTestId('html-preview-notice')).toBeInTheDocument();

    // Switching to another plain HTML file resets override cleanly to strict offline sandbox
    rerender(
      <HtmlPreviewPane
        html="<html><body><h1>Offline</h1></body></html>"
        title="offline.html"
        relativePath="designs/offline.html"
        workspaceId="ws-1"
      />
    );
    expect(screen.getByTestId('html-preview-external-cdn-toggle')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByTestId('html-preview-notice')).toBeNull();
  });

  it('shows an inline notice offering Kite Browser when HTML references relative local assets or non-curated CDNs', async () => {
    render(
      <HtmlPreviewPane
        html={'<html><head><link rel="stylesheet" href="./styles.css"></head><body><h1>App</h1></body></html>'}
        title="app.html"
        relativePath="designs/app.html"
        workspaceId="ws-1"
      />
    );

    const notice = screen.getByTestId('html-preview-notice');
    expect(notice).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('html-preview-notice-action'));

    await waitFor(() => {
      expect(ipcMocks.startLocalHtmlPreview).toHaveBeenCalledWith({
        workspaceId: 'ws-1',
        relativePath: 'designs/app.html',
      });
      expect(navMocks.openBrowserInRightDock).toHaveBeenCalledWith({
        url: 'http://127.0.0.1:45678/__kite_preview/abc/index.html',
        workspaceId: 'ws-1',
      });
    });
  });
});
