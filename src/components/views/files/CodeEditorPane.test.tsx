import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { CodeEditorPane, type OpenFileTab } from './CodeEditorPane';
import { rebindOpenFileTabAfterRename } from '../FilesView';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';

function makeTextTab(overrides: Partial<OpenFileTab> = {}): OpenFileTab {
  return {
    entryId: 'ent-1',
    name: 'vite.config.ts',
    relativePath: 'src/vite.config.ts',
    revision: 'abcdef1234567890',
    draftText: 'line 1\nline 2\nline 3',
    initialText: 'line 1\nline 2\nline 3',
    encoding: 'utf8',
    lineEnding: 'lf',
    ...overrides,
  };
}

describe('CodeEditorPane unified header & media integration', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('renders a single unified header row with breadcrumbs, metadata, and actions', () => {
    const onReveal = vi.fn();
    const onOpenDefault = vi.fn();
    const onToggleEdit = vi.fn();
    const onDelete = vi.fn();
    const tab = makeTextTab();

    render(
      <CodeEditorPane
        openFiles={[tab]}
        activeFileId={tab.entryId}
        activeTab={tab}
        isModified={false}
        isSaving={false}
        autoSave={false}
        isEditMode={false}
        fileError={null}
        loadingContent={false}
        workspaceName="kite"
        onSelectTab={vi.fn()}
        onCloseTab={vi.fn()}
        onSave={vi.fn()}
        onToggleAutoSave={vi.fn()}
        onToggleEditMode={onToggleEdit}
        onDiscardAndReload={vi.fn()}
        onReloadFromDisk={vi.fn()}
        onDraftChange={vi.fn()}
        onRevealInExplorer={onReveal}
        onOpenInDefaultApp={onOpenDefault}
        onDeleteEntry={onDelete}
      />
    );

    const header = screen.getByTestId('files-unified-header');
    expect(header).toBeInTheDocument();
    // Filename appears once inside the unified header breadcrumbs (not duplicated across two header rows)
    expect(screen.getAllByText('vite.config.ts').length).toBe(1);
    expect(screen.getByTestId('files-header-meta')).toHaveTextContent('3 lines');
    expect(screen.getByTestId('files-status-meta')).toHaveTextContent('3 lines · UTF8 · LF');

    fireEvent.click(screen.getByRole('button', { name: /reveal/i }));
    expect(onReveal).toHaveBeenCalledWith('src/vite.config.ts');

    fireEvent.click(screen.getByRole('button', { name: /^open$/i }));
    expect(onOpenDefault).toHaveBeenCalledWith('src/vite.config.ts');

    fireEvent.click(screen.getByRole('button', { name: /^edit$/i }));
    expect(onToggleEdit).toHaveBeenCalled();

    // Delete requires inline confirmation first
    fireEvent.click(screen.getByRole('button', { name: 'Delete vite.config.ts' }));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(onDelete).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /^delete$/i }));
    expect(onDelete).toHaveBeenCalledWith('ent-1', 'src/vite.config.ts', 'vite.config.ts');
  });

  it('provides an open-files switcher inside the unified header when multiple tabs are open', () => {
    const tab1 = makeTextTab({ entryId: 'e1', name: 'first.ts', relativePath: 'first.ts' });
    const tab2 = makeTextTab({ entryId: 'e2', name: 'second.ts', relativePath: 'second.ts' });
    const onSelectTab = vi.fn();
    const onCloseTab = vi.fn();

    render(
      <CodeEditorPane
        openFiles={[tab1, tab2]}
        activeFileId="e1"
        activeTab={tab1}
        isModified={false}
        isSaving={false}
        autoSave={false}
        isEditMode={false}
        fileError={null}
        loadingContent={false}
        workspaceName="kite"
        onSelectTab={onSelectTab}
        onCloseTab={onCloseTab}
        onSave={vi.fn()}
        onToggleAutoSave={vi.fn()}
        onToggleEditMode={vi.fn()}
        onDiscardAndReload={vi.fn()}
        onReloadFromDisk={vi.fn()}
        onDraftChange={vi.fn()}
      />
    );

    const switcher = screen.getByRole('button', { name: '2 open files' });
    fireEvent.click(switcher);

    expect(screen.getByRole('menu', { name: 'Open files' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: 'second.ts' }));
    expect(onSelectTab).toHaveBeenCalledWith('e2');
  });

  it('displays accurate media metadata instead of 1 line for images and hides Edit button', () => {
    const imgTab: OpenFileTab = {
      entryId: 'img-1',
      name: 'hero.png',
      relativePath: 'public/hero.png',
      revision: '',
      draftText: '',
      initialText: '',
      byteSize: 2048,
      mediaInfo: {
        kind: 'image',
        mime: 'image/png',
        src: 'http://kite-media.localhost/res-1%2Fimg-1%2Fhero.png',
        byteSize: 2048,
      },
    };

    render(
      <CodeEditorPane
        openFiles={[imgTab]}
        activeFileId="img-1"
        activeTab={imgTab}
        isModified={false}
        isSaving={false}
        autoSave={false}
        isEditMode={false}
        fileError={null}
        loadingContent={false}
        workspaceName="kite"
        onSelectTab={vi.fn()}
        onCloseTab={vi.fn()}
        onSave={vi.fn()}
        onToggleAutoSave={vi.fn()}
        onToggleEditMode={vi.fn()}
        onDiscardAndReload={vi.fn()}
        onReloadFromDisk={vi.fn()}
        onDraftChange={vi.fn()}
      />
    );

    expect(screen.getByTestId('files-image-preview')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^edit$/i })).not.toBeInTheDocument();
    expect(screen.getByTestId('files-header-meta')).toHaveTextContent('PNG · 2.0 KB');
    expect(screen.getByTestId('files-status-meta')).toHaveTextContent('PNG · 2.0 KB');
    expect(screen.getByTestId('files-status-meta').textContent).not.toContain('1 line');
  });

  it('renders video preview surface for video media tabs', () => {
    const vidTab: OpenFileTab = {
      entryId: 'vid-1',
      name: 'walkthrough.mp4',
      relativePath: 'video/walkthrough.mp4',
      revision: '',
      draftText: '',
      initialText: '',
      byteSize: 10 * 1024 * 1024,
      mediaInfo: {
        kind: 'video',
        mime: 'video/mp4',
        src: 'http://kite-media.localhost/res-1%2Fvid-1%2Fwalkthrough.mp4',
        byteSize: 10 * 1024 * 1024,
      },
    };

    render(
      <CodeEditorPane
        openFiles={[vidTab]}
        activeFileId="vid-1"
        activeTab={vidTab}
        isModified={false}
        isSaving={false}
        autoSave={false}
        isEditMode={false}
        fileError={null}
        loadingContent={false}
        workspaceName="kite"
        onSelectTab={vi.fn()}
        onCloseTab={vi.fn()}
        onSave={vi.fn()}
        onToggleAutoSave={vi.fn()}
        onToggleEditMode={vi.fn()}
        onDiscardAndReload={vi.fn()}
        onReloadFromDisk={vi.fn()}
        onDraftChange={vi.fn()}
      />
    );

    expect(screen.getByTestId('files-video-preview')).toBeInTheDocument();
    expect(screen.getByTestId('files-header-meta')).toHaveTextContent('MP4 · 10.0 MB');
    expect(screen.getByTestId('files-status-meta')).toHaveTextContent('MP4 · 10.0 MB');
  });

  it('rebinds kite-media src URL when renaming an open media tab or its parent folder', () => {
    const vidTab: OpenFileTab = {
      entryId: 'old-entry',
      name: 'demo.mp4',
      relativePath: 'media/demo.mp4',
      revision: '',
      draftText: '',
      initialText: '',
      byteSize: 4096,
      mediaInfo: {
        kind: 'video',
        mime: 'video/mp4',
        src: 'http://kite-media.localhost/res-1%2Fold-entry%2Fdemo.mp4',
        byteSize: 4096,
      },
    };

    const rebound = rebindOpenFileTabAfterRename(
      vidTab,
      'res-1',
      'new-entry',
      'intro.mp4',
      'clips/intro.mp4'
    );

    expect(rebound.entryId).toBe('new-entry');
    expect(rebound.name).toBe('intro.mp4');
    expect(rebound.relativePath).toBe('clips/intro.mp4');
    expect(rebound.mediaInfo?.src).toContain('new-entry');
    expect(rebound.mediaInfo?.src).toContain('intro.mp4');
    expect(rebound.mediaInfo?.src).not.toContain('old-entry');
  });

  it('updates header metadata, copy path tooltip, and action labels live when switching between en and es', () => {
    const tab = makeTextTab();
    render(
      <CodeEditorPane
        openFiles={[tab]}
        activeFileId={tab.entryId}
        activeTab={tab}
        isModified={false}
        isSaving={false}
        autoSave={false}
        isEditMode={false}
        fileError={null}
        loadingContent={false}
        workspaceName="kite"
        onSelectTab={vi.fn()}
        onCloseTab={vi.fn()}
        onSave={vi.fn()}
        onToggleAutoSave={vi.fn()}
        onToggleEditMode={vi.fn()}
        onDiscardAndReload={vi.fn()}
        onReloadFromDisk={vi.fn()}
        onDraftChange={vi.fn()}
        onRevealInExplorer={vi.fn()}
        onOpenInDefaultApp={vi.fn()}
      />
    );

    expect(screen.getByTestId('files-header-meta')).toHaveTextContent('3 lines');
    expect(screen.getByRole('button', { name: 'Copy relative path' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByTestId('files-header-meta')).toHaveTextContent('3 líneas');
    expect(screen.getByRole('button', { name: 'Copiar ruta relativa' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Editar' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mostrar' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Copiar ruta relativa' }));
    expect(screen.getByRole('button', { name: 'Copiar ruta relativa' })).toHaveAttribute(
      'title',
      'Ruta copiada'
    );

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByTestId('files-header-meta')).toHaveTextContent('3 lines');
    expect(screen.getByRole('button', { name: 'Copy relative path' })).toHaveAttribute(
      'title',
      'Copied path'
    );
  });

  it('renders Back/Forward controls inside the unified header and shows loading bar while loading', () => {
    const onGoBack = vi.fn();
    const onGoForward = vi.fn();
    const tab = makeTextTab();

    const { rerender } = render(
      <CodeEditorPane
        openFiles={[tab]}
        activeFileId={tab.entryId}
        activeTab={tab}
        isModified={false}
        isSaving={false}
        autoSave={false}
        isEditMode={false}
        fileError={null}
        loadingContent={true}
        workspaceName="kite"
        canGoBack={true}
        canGoForward={false}
        backLabel="board.md"
        forwardLabel={null}
        onGoBack={onGoBack}
        onGoForward={onGoForward}
        onSelectTab={vi.fn()}
        onCloseTab={vi.fn()}
        onSave={vi.fn()}
        onToggleAutoSave={vi.fn()}
        onToggleEditMode={vi.fn()}
        onDiscardAndReload={vi.fn()}
        onReloadFromDisk={vi.fn()}
        onDraftChange={vi.fn()}
      />
    );

    const header = screen.getByTestId('files-unified-header');
    const backBtn = screen.getByRole('button', { name: 'Back' });
    const forwardBtn = screen.getByRole('button', { name: 'Forward' });
    expect(header.contains(backBtn)).toBe(true);
    expect(header.contains(forwardBtn)).toBe(true);
    expect(backBtn).toHaveAttribute('title', 'Back to board.md (Alt+Left)');
    expect(forwardBtn).toBeDisabled();
    expect(screen.getByTestId('files-loading-bar')).toBeInTheDocument();

    fireEvent.click(backBtn);
    expect(onGoBack).toHaveBeenCalledTimes(1);

    rerender(
      <CodeEditorPane
        openFiles={[]}
        activeFileId={null}
        activeTab={null}
        isModified={false}
        isSaving={false}
        autoSave={false}
        isEditMode={false}
        fileError={null}
        loadingContent={false}
        workspaceName="kite"
        canGoBack={false}
        canGoForward={true}
        backLabel={null}
        forwardLabel="vite.config.ts"
        onGoBack={onGoBack}
        onGoForward={onGoForward}
        onSelectTab={vi.fn()}
        onCloseTab={vi.fn()}
        onSave={vi.fn()}
        onToggleAutoSave={vi.fn()}
        onToggleEditMode={vi.fn()}
        onDiscardAndReload={vi.fn()}
        onReloadFromDisk={vi.fn()}
        onDraftChange={vi.fn()}
      />
    );

    expect(screen.queryByTestId('files-loading-bar')).not.toBeInTheDocument();
    const emptyHeader = screen.getByTestId('files-unified-header');
    const emptyForward = screen.getByRole('button', { name: 'Forward' });
    expect(emptyHeader.contains(emptyForward)).toBe(true);
    fireEvent.click(emptyForward);
    expect(onGoForward).toHaveBeenCalledTimes(1);
  });

  it('collapses deep external absolute paths in inline breadcrumbs so the filename stays visible', () => {
    const extTab = makeTextTab({
      entryId: 'ext-md',
      name: 'visual-board.md',
      relativePath:
        'C:/Users/dev/.gemini/antigravity-cli/brain/session-demo/visual-board.md',
      draftText: '# Visual Board',
      initialText: '# Visual Board',
    });

    render(
      <CodeEditorPane
        openFiles={[extTab]}
        activeFileId={extTab.entryId}
        activeTab={extTab}
        isModified={false}
        isSaving={false}
        autoSave={false}
        isEditMode={false}
        fileError={null}
        loadingContent={false}
        workspaceName="kite"
        onSelectTab={vi.fn()}
        onCloseTab={vi.fn()}
        onSave={vi.fn()}
        onToggleAutoSave={vi.fn()}
        onToggleEditMode={vi.fn()}
        onDiscardAndReload={vi.fn()}
        onReloadFromDisk={vi.fn()}
        onDraftChange={vi.fn()}
      />
    );

    const nav = screen.getByRole('navigation', { name: 'Breadcrumbs' });
    expect(nav).toHaveTextContent('…');
    expect(nav).toHaveTextContent('visual-board.md');
    expect(nav.textContent).not.toContain('kite');
    expect(nav.textContent).not.toContain('Users');
    expect(nav.textContent).not.toContain('.gemini');
  });

  it('scopes container-query header shell strictly to the toolbar and virtualizes large code files', () => {
    const bigText = Array.from({ length: 2600 }, (_, i) => `export const item_${i + 1} = ${i + 1};`).join('\n');
    const bigTab = makeTextTab({
      entryId: 'big-tsx',
      name: 'App.tsx',
      relativePath: 'src/App.tsx',
      draftText: bigText,
      initialText: bigText,
    });

    const { container } = render(
      <CodeEditorPane
        openFiles={[bigTab]}
        activeFileId={bigTab.entryId}
        activeTab={bigTab}
        isModified={false}
        isSaving={false}
        autoSave={false}
        isEditMode={false}
        fileError={null}
        loadingContent={false}
        workspaceName="kite"
        onSelectTab={vi.fn()}
        onCloseTab={vi.fn()}
        onSave={vi.fn()}
        onToggleAutoSave={vi.fn()}
        onToggleEditMode={vi.fn()}
        onDiscardAndReload={vi.fn()}
        onReloadFromDisk={vi.fn()}
        onDraftChange={vi.fn()}
      />
    );

    const headerShell = container.querySelector('.files-editor-header-shell');
    const header = screen.getByTestId('files-unified-header');
    const codeScroll = container.querySelector('.files-code-scroll');
    expect(headerShell).toBeTruthy();
    expect(headerShell?.contains(header)).toBe(true);
    expect(headerShell?.contains(codeScroll)).toBe(false);

    expect(screen.getByTestId('files-header-meta')).toHaveTextContent('2600 lines');
    const mountedCodeLines = container.querySelectorAll('.files-code-line');
    expect(mountedCodeLines.length).toBeGreaterThan(20);
    expect(mountedCodeLines.length).toBeLessThan(180);
  });

  it('renders HTML files in sandboxed preview mode by default and toggles to source view', () => {
    const htmlTab = makeTextTab({
      entryId: 'html-1',
      name: 'agents-v2.html',
      relativePath: 'designs/agents-v2.html',
      draftText: '<!doctype html><html><body><h1>Agent UI</h1></body></html>',
      initialText: '<!doctype html><html><body><h1>Agent UI</h1></body></html>',
    });

    render(
      <CodeEditorPane
        openFiles={[htmlTab]}
        activeFileId={htmlTab.entryId}
        activeTab={htmlTab}
        isModified={false}
        isSaving={false}
        autoSave={false}
        isEditMode={false}
        fileError={null}
        loadingContent={false}
        workspaceName="kite"
        onSelectTab={vi.fn()}
        onCloseTab={vi.fn()}
        onSave={vi.fn()}
        onToggleAutoSave={vi.fn()}
        onToggleEditMode={vi.fn()}
        onDiscardAndReload={vi.fn()}
        onReloadFromDisk={vi.fn()}
        onDraftChange={vi.fn()}
      />
    );

    expect(screen.getByTestId('html-preview-pane')).toBeInTheDocument();
    expect(screen.getByTestId('html-preview-iframe')).toHaveAttribute('sandbox', 'allow-scripts');

    fireEvent.click(screen.getByTestId('files-view-mode-code'));
    expect(screen.queryByTestId('html-preview-pane')).not.toBeInTheDocument();
    expect(screen.getByTestId('files-header-meta')).toHaveTextContent('Source');
  });

  it('copies the path on left-click and opens a copy/reveal context menu on right-click in status bar, unsupported card, and breadcrumbs', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const onReveal = vi.fn();
    const tab = makeTextTab();

    const { rerender } = render(
      <CodeEditorPane
        openFiles={[tab]}
        activeFileId={tab.entryId}
        activeTab={tab}
        isModified={false}
        isSaving={false}
        autoSave={false}
        isEditMode={false}
        fileError={null}
        loadingContent={false}
        workspaceName="kite"
        onSelectTab={vi.fn()}
        onCloseTab={vi.fn()}
        onSave={vi.fn()}
        onToggleAutoSave={vi.fn()}
        onToggleEditMode={vi.fn()}
        onDiscardAndReload={vi.fn()}
        onReloadFromDisk={vi.fn()}
        onDraftChange={vi.fn()}
        onRevealInExplorer={onReveal}
      />
    );

    const statusPathBtn = screen.getByRole('button', { name: 'Copy path src/vite.config.ts' });
    fireEvent.click(statusPathBtn);
    expect(writeText).toHaveBeenCalledWith('src/vite.config.ts');
    expect(screen.getByRole('button', { name: 'Copied src/vite.config.ts' })).toBeInTheDocument();

    fireEvent.contextMenu(screen.getByRole('button', { name: 'Copied src/vite.config.ts' }));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Copy path' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: /Reveal in File Explorer|Reveal in Finder|Open in File Manager/i }));
    expect(onReveal).toHaveBeenCalledWith('src/vite.config.ts');
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());

    // Right-click a folder breadcrumb segment to copy or reveal that folder
    const srcBreadcrumb = screen.getByRole('button', { name: 'src' });
    fireEvent.contextMenu(srcBreadcrumb);
    expect(screen.getByRole('menu')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy path' }));
    expect(writeText).toHaveBeenCalledWith('src');
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());

    fireEvent.contextMenu(srcBreadcrumb);
    fireEvent.click(screen.getByRole('menuitem', { name: /Reveal in File Explorer|Reveal in Finder|Open in File Manager/i }));
    expect(onReveal).toHaveBeenCalledWith('src');
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());

    // Live es locale check on the context menu
    act(() => {
      setAppLocale('es');
    });
    fireEvent.contextMenu(srcBreadcrumb);
    expect(screen.getByRole('menuitem', { name: 'Copiar ruta' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());

    act(() => {
      setAppLocale('en');
    });

    // Unsupported binary card path also supports click-to-copy and right-click reveal
    const binTab = makeTextTab({
      entryId: 'bin-1',
      name: 'archive.bin',
      relativePath: 'dist/archive.bin',
      isUnsupportedBinary: true,
    });
    rerender(
      <CodeEditorPane
        openFiles={[binTab]}
        activeFileId={binTab.entryId}
        activeTab={binTab}
        isModified={false}
        isSaving={false}
        autoSave={false}
        isEditMode={false}
        fileError={null}
        loadingContent={false}
        workspaceName="kite"
        onSelectTab={vi.fn()}
        onCloseTab={vi.fn()}
        onSave={vi.fn()}
        onToggleAutoSave={vi.fn()}
        onToggleEditMode={vi.fn()}
        onDiscardAndReload={vi.fn()}
        onReloadFromDisk={vi.fn()}
        onDraftChange={vi.fn()}
        onRevealInExplorer={onReveal}
      />
    );
    const binPathButtons = screen.getAllByRole('button', { name: 'Copy path dist/archive.bin' });
    expect(binPathButtons).toHaveLength(2);
    fireEvent.click(binPathButtons[0]);
    expect(writeText).toHaveBeenCalledWith('dist/archive.bin');
  });
});
