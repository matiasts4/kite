import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { act, cleanup, render, screen, fireEvent } from '@testing-library/react';
import { MarkdownMessage, isFileHref, isFilePathCandidate, safeMarkdownUrlTransform } from './MarkdownMessage';
import * as filePreviewNav from '../../../lib/filePreviewNav';
import * as sidecarNav from '../../../lib/sidecarNav';
import * as terminalLinkNav from '../../../lib/terminalLinkNav';
import {
  invalidateWorkspaceEntriesCache,
  seedWorkspaceEntriesCache,
} from '../../../lib/workspaceEntriesCache';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';

describe('MarkdownMessage sidecar:// URI handling', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    sidecarNav.clearKnownSidecars();
    sidecarNav.consumePendingSidecarRequest();
  });

  afterEach(() => {
    cleanup();
    resetAppLocaleForTests();
    invalidateWorkspaceEntriesCache();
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

  it('detects folder links, plain-text folder paths, inline-code folders, bold/heading paths, and bare workspace folders on single click', () => {
    const openFileSpy = vi.spyOn(filePreviewNav, 'openFileInRightDock').mockImplementation(() => {});
    seedWorkspaceEntriesCache('ws-folders', {
      topLevelFolders: ['src-tauri', 'scripts', 'docs', 'odd'],
      folders: ['src-tauri', 'scripts', 'docs', 'odd', 'odd/tasks', 'src/components/views', '.agents/skills'],
      files: ['src/App.tsx'],
    });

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
        text={'### src/components/views\n\nBrowse [Views](src/components/views), check **docs/**, inspect `odd/tasks/`, open `src-tauri/`, and ignore `const` or `server`.'}
      />,
    );

    const folderLink = screen.getByRole('link', { name: 'Views' });
    expect(folderLink).toHaveAttribute('data-path-kind', 'folder');
    fireEvent.click(folderLink);
    expect(openFileSpy).toHaveBeenCalledWith({
      candidate: 'src/components/views',
      workspaceId: 'ws-folders',
      isDirectory: true,
    });

    const plainPaths = container.querySelectorAll('.md-path');
    expect(plainPaths.length).toBe(2);
    expect(plainPaths[0]?.textContent).toBe('src/components/views');
    expect(plainPaths[1]?.textContent).toBe('docs/');
    expect(plainPaths[1]).toHaveAttribute('data-path-kind', 'folder');
    // Direct single click without Ctrl opens folder
    fireEvent.click(plainPaths[1]!, { button: 0 });
    expect(openFileSpy).toHaveBeenCalledWith({
      candidate: 'docs/',
      workspaceId: 'ws-folders',
      isDirectory: true,
    });

    const codePaths = container.querySelectorAll('.md-inline-code--path');
    expect(codePaths.length).toBe(2);
    expect(codePaths[0]?.textContent).toBe('odd/tasks/');
    expect(codePaths[0]).toHaveAttribute('data-path-kind', 'folder');
    fireEvent.click(codePaths[0]!, { button: 0 });
    expect(openFileSpy).toHaveBeenCalledWith({
      candidate: 'odd/tasks/',
      workspaceId: 'ws-folders',
      isDirectory: true,
    });

    // Top-level folder with explicit trailing slash inside inline code is detected & clickable
    expect(codePaths[1]?.textContent).toBe('src-tauri/');
    expect(codePaths[1]).toHaveAttribute('data-path-kind', 'folder');
    fireEvent.click(codePaths[1]!, { button: 0 });
    expect(openFileSpy).toHaveBeenCalledWith({
      candidate: 'src-tauri/',
      workspaceId: 'ws-folders',
      isDirectory: true,
    });

    // Bare single words without slash (even if matching a folder name) stay non-clickable
    const allInlineCodes = Array.from(container.querySelectorAll('.md-inline-code'));
    const constCode = allInlineCodes.find((el) => el.textContent === 'const');
    const serverCode = allInlineCodes.find((el) => el.textContent === 'server');
    expect(constCode).toBeTruthy();
    expect(constCode).not.toHaveClass('md-inline-code--path');
    expect(serverCode).toBeTruthy();
    expect(serverCode).not.toHaveClass('md-inline-code--path');
  });

  it('rejects prose slash pairs, git branches, scoped packages, MIME types, API routes, globs, regexes, and non-existent paths as folders', () => {
    // 1) Fallback mode (no workspace index loaded)
    const nonFolderTokens = [
      'y/o',
      'archivos/carpetas',
      'crear/renombrar/borrar',
      'UI/UX',
      'Ctrl/Cmd',
      'React/TS',
      'Windows/macOS',
      'en/es',
      'on/off',
      'A/B',
      '1/N',
      'T1/T2',
      'S1/S4',
      'feat/linux-port-and-remote-nodes',
      'fix/login-bug',
      'origin/main',
      '@canto-ui/tokens',
      '@tauri-apps/api',
      'application/json',
      'image/png',
      'text/plain',
      '/api/v1/users',
      '/[a-z]+/gi',
      'src/**',
      'odd/tasks/*.md',
      'src/{components,lib}',
      '26/28px',
      '4/6px',
    ];
    for (const token of nonFolderTokens) {
      expect(isFilePathCandidate(token), `Expected fallback isFilePathCandidate(${JSON.stringify(token)}) to be false`).toBe(false);
    }

    const { container: fallbackContainer } = render(
      <MarkdownMessage
        workspaceId={null}
        text="Probamos UI/UX, archivos/carpetas, y/o crear/renombrar/borrar en Ctrl/Cmd, React/TS, `feat/linux-port-and-remote-nodes`, `@canto-ui/tokens`, `application/json`, `/api/v1/users`, `src/**`, `odd/tasks/*.md` y `server`."
      />,
    );
    expect(fallbackContainer.querySelectorAll('.md-path')).toHaveLength(0);
    expect(fallbackContainer.querySelectorAll('.md-inline-code--path')).toHaveLength(0);
    expect(fallbackContainer.querySelectorAll('[data-path-kind="folder"]')).toHaveLength(0);

    // 2) Workspace-indexed mode: ONLY real workspace folders & files match (including custom folder names!)
    seedWorkspaceEntriesCache('ws-strict', {
      topLevelFolders: ['src', 'server', 'clientes'],
      folders: ['src', 'src/components', 'src/components/views', 'server', 'clientes', 'clientes/facturas'],
      files: ['src/App.tsx', 'README.md'],
      rootPath: 'C:/repo/my-app',
      rootName: 'my-app',
    });

    const { container: wsContainer } = render(
      <MarkdownMessage
        workspaceId="ws-strict"
        text="Existe clientes/facturas y `src/components/views` y `server/` y `src/App.tsx`, pero NO existe `src/fake-folder`, ni `docs/missing/`, ni `archivos/carpetas`, ni `server` sin barra."
      />,
    );

    const detectedPaths = Array.from(
      wsContainer.querySelectorAll('.md-path, .md-inline-code--path'),
    ).map((el) => ({
      text: el.textContent,
      kind: el.getAttribute('data-path-kind'),
    }));

    expect(detectedPaths).toEqual([
      { text: 'clientes/facturas', kind: 'folder' },
      { text: 'src/components/views', kind: 'folder' },
      { text: 'server/', kind: 'folder' },
      { text: 'src/App.tsx', kind: 'file' },
    ]);
  });

  it('rejects ambiguous prose slash pairs in fallback and truncated modes while recognizing dotted folders with trailing slash and extra code extensions', () => {
    const prosePairs = [
      'client/server',
      'web/mobile',
      'android/ios',
      'public/private',
      'core/shared',
      'config/env',
      'test/spec',
      'plugins/mods',
      'tools/mcp',
      'app/web',
    ];
    for (const pair of prosePairs) {
      expect(isFilePathCandidate(pair), `Fallback must not treat prose pair ${JSON.stringify(pair)} as path`).toBe(false);
    }

    expect(isFilePathCandidate('scripts/quality/verify-design.mjs')).toBe(true);
    expect(isFilePathCandidate('src/v1.0/')).toBe(true);

    // Truncated workspace: prose pairs starting with a real top-level folder must NOT become fake folders
    seedWorkspaceEntriesCache('ws-trunc', {
      topLevelFolders: ['src', 'server', 'public', 'docs', 'scripts'],
      folders: ['src', 'src/components', 'server', 'public', 'docs', 'scripts', 'scripts/quality'],
      files: ['src/App.tsx', 'scripts/quality/verify-design.mjs'],
      truncated: true,
    });

    const { container } = render(
      <MarkdownMessage
        workspaceId="ws-trunc"
        text="Probamos `server/client`, `public/private`, `docs/guia` (no existen), pero SÍ `scripts/quality/verify-design.mjs`, `src/v1.0/` y `src/components`."
      />,
    );

    const detected = Array.from(
      container.querySelectorAll('.md-path, .md-inline-code--path'),
    ).map((el) => ({
      text: el.textContent,
      kind: el.getAttribute('data-path-kind'),
    }));

    expect(detected).toEqual([
      { text: 'scripts/quality/verify-design.mjs', kind: 'file' },
      { text: 'src/v1.0/', kind: 'folder' },
      { text: 'src/components', kind: 'folder' },
    ]);
  });

  it('skips single-click path navigation when the user has an active text selection', () => {
    const openFileSpy = vi.spyOn(filePreviewNav, 'openFileInRightDock').mockImplementation(() => {});
    const selectionSpy = vi.spyOn(window, 'getSelection').mockReturnValue({
      isCollapsed: false,
      toString: () => 'src/components',
    } as unknown as Selection);

    const { container } = render(
      <MarkdownMessage workspaceId="ws-sel" text="Open `src/components/views` please." />,
    );
    const codePath = container.querySelector('.md-inline-code--path')!;
    fireEvent.click(codePath, { button: 0 });
    expect(openFileSpy).not.toHaveBeenCalled();

    selectionSpy.mockRestore();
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
    expect(container.querySelector('.md-path')).toHaveAttribute('title', 'Click to open in Files');

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('button', { name: 'Copiar' })).toBeInTheDocument();
    expect(container.querySelector('.md-path')).toHaveAttribute('title', 'Clic para abrir en Archivos');
  });

  it('skips markdownCache writes during live streaming so settled messages are never evicted', async () => {
    const { clearMarkdownCache, getMarkdownCacheStats } = await import('./markdownCache');
    clearMarkdownCache();

    const { rerender } = render(
      <MarkdownMessage workspaceId="ws-stream" text="Settled message one" streaming={false} />,
    );
    expect(getMarkdownCacheStats().entries).toBe(1);

    rerender(
      <MarkdownMessage workspaceId="ws-stream" text="Streaming token chunk 1" streaming />,
    );
    rerender(
      <MarkdownMessage workspaceId="ws-stream" text="Streaming token chunk 1 + 2" streaming />,
    );
    expect(getMarkdownCacheStats().entries).toBe(1);

    rerender(
      <MarkdownMessage workspaceId="ws-stream" text="Streaming token chunk 1 + 2" streaming={false} />,
    );
    expect(getMarkdownCacheStats().entries).toBe(2);
  });
});

describe('safeMarkdownUrlTransform XSS protection', () => {
  afterEach(() => {
    cleanup();
  });

  it('blocks javascript:, vbscript:, data:, blob:, and mixed-case/control-char obfuscated URLs', () => {
    expect(safeMarkdownUrlTransform('javascript:alert(1)')).toBe('');
    expect(safeMarkdownUrlTransform('  JaVaScRiPt:alert(1)')).toBe('');
    expect(safeMarkdownUrlTransform('java\tscript:alert(1)')).toBe('');
    expect(safeMarkdownUrlTransform('vbscript:msgbox(1)')).toBe('');
    expect(safeMarkdownUrlTransform('data:text/html,<script>alert(1)</script>')).toBe('');
    expect(safeMarkdownUrlTransform('blob:https://example.com/123')).toBe('');
  });

  it('allows safe web schemes, mailto, sidecar, file, fragments, relative paths, and Windows drive paths', () => {
    expect(safeMarkdownUrlTransform('https://kite.dev/docs')).toBe('https://kite.dev/docs');
    expect(safeMarkdownUrlTransform('http://localhost:3000')).toBe('http://localhost:3000');
    expect(safeMarkdownUrlTransform('mailto:dev@kite.dev')).toBe('mailto:dev@kite.dev');
    expect(safeMarkdownUrlTransform('sidecar://android-cli-plugin/device-hub')).toBe(
      'sidecar://android-cli-plugin/device-hub',
    );
    expect(safeMarkdownUrlTransform('file:///C:/repo/src/App.tsx')).toBe(
      'file:///C:/repo/src/App.tsx',
    );
    expect(safeMarkdownUrlTransform('C:\\repo\\src\\app.ts')).toBe('C:\\repo\\src\\app.ts');
    expect(safeMarkdownUrlTransform('C:/src/app.ts')).toBe('C:/src/app.ts');
    expect(safeMarkdownUrlTransform('./README.md')).toBe('./README.md');
    expect(safeMarkdownUrlTransform('../notes.md')).toBe('../notes.md');
    expect(safeMarkdownUrlTransform('/Users/dev/notes.md')).toBe('/Users/dev/notes.md');
    expect(safeMarkdownUrlTransform('src/App.tsx')).toBe('src/App.tsx');
    expect(safeMarkdownUrlTransform('#section-1')).toBe('#section-1');
  });

  it('neutralizes dangerous markdown links in rendered output', () => {
    render(
      <MarkdownMessage text="[Bad](javascript:alert(1)) and [Good](https://kite.dev)" />,
    );

    expect(screen.queryByRole('link', { name: 'Bad' })).toBeNull();
    const good = screen.getByRole('link', { name: 'Good' });
    expect(good).toHaveAttribute('href', 'https://kite.dev');
  });
});
