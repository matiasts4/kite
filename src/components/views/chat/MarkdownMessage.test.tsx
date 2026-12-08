import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { MarkdownMessage, isFileHref, isFilePathCandidate } from './MarkdownMessage';
import * as filePreviewNav from '../../../lib/filePreviewNav';
import * as sidecarNav from '../../../lib/sidecarNav';
import * as terminalLinkNav from '../../../lib/terminalLinkNav';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';

describe('MarkdownMessage sidecar:// URI handling', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    sidecarNav.clearKnownSidecars();
    sidecarNav.consumePendingSidecarRequest();
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('excludes sidecar:// URIs from isFileHref while keeping real file links', () => {
    expect(isFileHref('sidecar://android-cli-plugin/device-hub')).toBe(false);
    expect(isFileHref('sidecar://device-hub/index.html?view=auxpane')).toBe(false);
    expect(isFileHref('SIDECAR://my-plugin.v1/panel')).toBe(false);
    expect(isFileHref('https://example.com/docs.html')).toBe(false);

    expect(isFileHref('file:///C:/repo/src/App.tsx')).toBe(true);
    expect(isFileHref('./src/App.tsx')).toBe(true);
    expect(isFileHref('/Users/dev/notes.md')).toBe(true);
    expect(isFileHref('src/App.tsx')).toBe(true);
    // Folder hrefs without dots or leading ./
    expect(isFileHref('src/components/views')).toBe(true);
    expect(isFileHref('docs/')).toBe(true);
    expect(isFileHref('odd/tasks/')).toBe(true);
    expect(isFileHref('C:\\repo\\src\\components')).toBe(true);
    // Non-file schemes and hash anchors stay excluded
    expect(isFileHref('mailto:dev@kite.dev')).toBe(false);
    expect(isFileHref('#section-1.2')).toBe(false);
  });

  it('renders sidecar:// links as md-sidecar-pill buttons and opens RightDock without launching a browser', () => {
    const openSidecarSpy = vi.spyOn(sidecarNav, 'openSidecarInRightDock');
    const openFileSpy = vi.spyOn(filePreviewNav, 'openFileInRightDock').mockImplementation(() => {});

    render(
      <MarkdownMessage
        workspaceId="ws-42"
        text="Inspect your device in [Open Device Hub](sidecar://android-cli-plugin/device-hub/?view=auxpane)."
      />,
    );

    const pillBtn = screen.getByRole('button', { name: 'Open Device Hub' });
    expect(pillBtn).toBeInTheDocument();
    expect(pillBtn).toHaveClass('md-sidecar-pill');
    expect(pillBtn).toHaveAttribute(
      'data-sidecar-uri',
      'sidecar://android-cli-plugin/device-hub/?view=auxpane',
    );
    expect(screen.queryByRole('link', { name: 'Open Device Hub' })).toBeNull();

    fireEvent.click(pillBtn);

    expect(openFileSpy).not.toHaveBeenCalled();
    expect(openSidecarSpy).toHaveBeenCalledTimes(1);
    expect(openSidecarSpy).toHaveBeenCalledWith({
      sidecarId: 'android-cli-plugin/device-hub',
      viewPath: '/?view=auxpane',
      title: 'Open Device Hub',
      workspaceId: 'ws-42',
    });
  });

  it('keeps standard anchors for HTTP links and file links', () => {
    const openFileSpy = vi.spyOn(filePreviewNav, 'openFileInRightDock').mockImplementation(() => {});
    const openSidecarSpy = vi.spyOn(sidecarNav, 'openSidecarInRightDock');

    render(
      <MarkdownMessage
        workspaceId="ws-7"
        text="See [Docs](https://kite.dev/docs) or [Source](src/App.tsx)."
      />,
    );

    const httpLink = screen.getByRole('link', { name: 'Docs' });
    expect(httpLink).toHaveAttribute('href', 'https://kite.dev/docs');
    expect(httpLink).toHaveAttribute('target', '_blank');

    const fileLink = screen.getByRole('link', { name: 'Source' });
    expect(fileLink).toHaveAttribute('href', 'src/App.tsx');
    fireEvent.click(fileLink);

    expect(openFileSpy).toHaveBeenCalledWith({
      candidate: 'src/App.tsx',
      workspaceId: 'ws-7',
    });
    expect(openSidecarSpy).not.toHaveBeenCalled();
  });

  it('detects folder links, plain-text folder paths, and inline-code folders and routes them to Files without collapsing tree', () => {
    const openFileSpy = vi.spyOn(filePreviewNav, 'openFileInRightDock').mockImplementation(() => {});

    expect(isFilePathCandidate('src/components/views')).toBe(true);
    expect(isFilePathCandidate('docs/')).toBe(true);
    expect(isFilePathCandidate('.agents/skills/')).toBe(true);
    expect(isFilePathCandidate('/Users/dev/project/src')).toBe(true);
    expect(isFilePathCandidate('6/8')).toBe(false);
    expect(isFilePathCandidate('/compact')).toBe(false);
    expect(isFilePathCandidate('https://example.com/a/b')).toBe(false);

    const { container } = render(
      <MarkdownMessage
        workspaceId="ws-folders"
        text="Browse [Views](src/components/views), check docs/. or inspect `odd/tasks/`."
      />,
    );

    const folderLink = screen.getByRole('link', { name: 'Views' });
    fireEvent.click(folderLink);
    expect(openFileSpy).toHaveBeenCalledWith({
      candidate: 'src/components/views',
      workspaceId: 'ws-folders',
    });

    const plainPath = container.querySelector('.md-path');
    expect(plainPath?.textContent).toBe('docs/');
    fireEvent.click(plainPath!, { ctrlKey: true, button: 0 });
    expect(openFileSpy).toHaveBeenCalledWith({
      candidate: 'docs/',
      workspaceId: 'ws-folders',
    });

    const codePath = container.querySelector('.md-inline-code--path');
    expect(codePath?.textContent).toBe('odd/tasks/');
    fireEvent.click(codePath!, { ctrlKey: true, button: 0 });
    expect(openFileSpy).toHaveBeenCalledWith({
      candidate: 'odd/tasks/',
      workspaceId: 'ws-folders',
    });
  });

  it('routes HTTP links into the built-in RightDock browser when openLinksInBuiltInBrowser is enabled', () => {
    const openBrowserSpy = vi
      .spyOn(terminalLinkNav, 'openBrowserInRightDock')
      .mockImplementation(() => {});
    terminalLinkNav.setOpenLinksInBuiltInBrowser(true);

    render(
      <MarkdownMessage
        workspaceId="ws-9"
        text="Open [Local App](http://localhost:5173/demo) now."
      />,
    );

    fireEvent.click(screen.getByRole('link', { name: 'Local App' }));
    expect(openBrowserSpy).toHaveBeenCalledWith({
      url: 'http://localhost:5173/demo',
      workspaceId: 'ws-9',
    });

    openBrowserSpy.mockClear();
    terminalLinkNav.setOpenLinksInBuiltInBrowser(false);
    fireEvent.click(screen.getByRole('link', { name: 'Local App' }));
    expect(openBrowserSpy).not.toHaveBeenCalled();
    terminalLinkNav.setOpenLinksInBuiltInBrowser(true);
  });

  it('switches code block copy button and file path tooltips live between English and Spanish', () => {
    const { container } = render(
      <MarkdownMessage
        workspaceId="ws-i18n"
        text={'Check src/App.tsx\n\n```ts\nconst x = 1;\n```'}
      />,
    );

    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
    expect(container.querySelector('.md-path')).toHaveAttribute('title', 'Ctrl + Click to open in Files');

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('button', { name: 'Copiar' })).toBeInTheDocument();
    expect(container.querySelector('.md-path')).toHaveAttribute('title', 'Ctrl + clic para abrir en Archivos');
  });
});
